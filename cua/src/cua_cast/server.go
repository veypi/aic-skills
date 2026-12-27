package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

const (
	castPeerIdleTimeout = 30 * time.Second
	castProbeInterval   = 10 * time.Second
	castWriteTimeout    = 10 * time.Second
)

type castFrame struct {
	seq    uint64
	au     []byte
	width  int
	height int
	ptsMS  uint32
	idr    bool
}

type streamServer struct {
	cfg    config
	runner captureRunner
	power  powerKeeper

	mu             sync.Mutex
	peers          map[*streamPeer]bool
	controlPeers   map[*controlPeer]bool
	captureCancel  context.CancelFunc
	captureID      uint64
	captureStart   time.Time
	currentConfig  streamConfig
	powerActive    bool
	lastKeyRestart time.Time
	seq            atomic.Uint64

	input       *inputDispatcher
	inputCaller toolCaller
}

func newStreamServer(cfg config, runner captureRunner) *streamServer {
	return &streamServer{
		cfg:          cfg,
		runner:       runner,
		power:        newPowerKeeper(cfg.keepAwake),
		peers:        make(map[*streamPeer]bool),
		controlPeers: make(map[*controlPeer]bool),
	}
}

func (s *streamServer) serve(ctx context.Context) error {
	if err := validateLoopbackAddress(s.cfg.address); err != nil {
		return err
	}
	listener, err := net.Listen("tcp", s.cfg.address)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", s.cfg.address, err)
	}
	defer listener.Close()
	defer s.closeAll()

	var controlLn net.Listener
	if s.cfg.controlAddress != "" {
		if err := validateLoopbackAddress(s.cfg.controlAddress); err != nil {
			return err
		}
		controlLn, err = net.Listen("tcp", s.cfg.controlAddress)
		if err != nil {
			return fmt.Errorf("listen control on %s: %w", s.cfg.controlAddress, err)
		}
		defer controlLn.Close()
	}

	// 输入队列常驻内存 goroutine，但 MCP 子进程懒启动（首个动作才连接 CuaDriver）。
	caller := s.inputCaller
	if caller == nil {
		caller = &lazyToolCaller{}
	}
	s.input = newInputDispatcher(caller)
	if s.inputCaller == nil {
		// 仅真实运行且未注入测试 toolCaller 时启用进程内原生 CGEvent 直投。
		s.input.native = newNativeInput()
	}
	s.input.stateFn = func() (string, int, int) {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.cfg.displayID, s.currentConfig.sourceWidth, s.currentConfig.sourceHeight
	}
	s.input.onDone = s.onInputResult
	s.input.start(ctx)

	go func() {
		<-ctx.Done()
		_ = listener.Close()
		if controlLn != nil {
			_ = controlLn.Close()
		}
	}()

	if controlLn != nil {
		go s.serveControl(ctx, controlLn)
	}
	log.Printf("cua_cast listening on %s (control: %s)", listener.Addr(), s.cfg.controlAddress)
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("accept stream peer: %w", err)
		}
		peer := newStreamPeer(s, conn)
		go peer.run(ctx)
	}
}

func (s *streamServer) addPeer(peer *streamPeer) {
	s.mu.Lock()
	s.peers[peer] = true
	if s.captureCancel == nil {
		s.startCaptureLocked()
	}
	cfg := s.currentConfig
	captureID := s.captureID
	s.mu.Unlock()
	peer.markAcked()
	if cfg.width > 0 {
		peer.queueControl(s.configControl(cfg, captureID))
	}
	log.Printf("cua_cast peer connected (%d active)", s.peerCount())
}

func (s *streamServer) configControl(cfg streamConfig, captureID uint64) streamControl {
	s.mu.Lock()
	defer s.mu.Unlock()
	return streamControl{
		Type: "config", Codec: cfg.codec, CodecFamily: s.cfg.codecFamily,
		Width: cfg.width, Height: cfg.height, SourceWidth: cfg.sourceWidth, SourceHeight: cfg.sourceHeight,
		FPS: cfg.fps, Bitrate: s.cfg.bitrate, MaxDimension: s.cfg.maxDimension,
		Profile: s.cfg.profile, DisplayID: s.cfg.displayID, CaptureID: captureID,
		NativeInput: s.nativeInputEnabled(),
	}
}

func (s *streamServer) settingsControl() streamControl {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settingsControlLocked()
}

func (s *streamServer) settingsControlLocked() streamControl {
	family := s.cfg.codecFamily
	if family == "" {
		family = codecFamilyForEncoder(s.cfg.encoder, "h264")
	}
	return streamControl{
		Type: "settings", Profile: s.cfg.profile, CodecFamily: family,
		Bitrate: s.cfg.bitrate, FPS: s.cfg.fps, MaxDimension: s.cfg.maxDimension,
		DisplayID: s.cfg.displayID, CaptureID: s.captureID,
		NativeInput: s.nativeInputEnabled(),
		Width:       s.currentConfig.width, Height: s.currentConfig.height,
		SourceWidth: s.currentConfig.sourceWidth, SourceHeight: s.currentConfig.sourceHeight,
		Codec: s.currentConfig.codec,
	}
}

// startCaptureLocked 由首个视频订阅者启动采集；调用方持有 s.mu。
func (s *streamServer) startCaptureLocked() {
	ctx, cancel := context.WithCancel(context.Background())
	s.captureID++
	id := s.captureID
	s.captureCancel = cancel
	s.captureStart = time.Now()
	if !s.powerActive {
		s.power.setActive(true)
		s.powerActive = true
	}
	cfgSnapshot := s.cfg
	runner := s.selectRunner(cfgSnapshot)
	go s.runCapture(ctx, id, cfgSnapshot, runner)
}

func (s *streamServer) selectRunner(cfgSnapshot config) captureRunner {
	if s.runner != nil {
		return s.runner
	}
	return defaultRunner(cfgSnapshot)
}

// restartCaptureLocked 在档位/编码器/显示器变更时切换采集代次，不关闭已有订阅者。
func (s *streamServer) restartCaptureLocked() {
	if s.captureCancel == nil {
		return
	}
	oldCancel := s.captureCancel
	oldCancel()
	s.currentConfig = streamConfig{}
	for peer := range s.peers {
		peer.resetForNextCapture()
	}
	s.captureID++
	id := s.captureID
	ctx, cancel := context.WithCancel(context.Background())
	s.captureCancel = cancel
	s.captureStart = time.Now()
	cfgSnapshot := s.cfg
	runner := s.selectRunner(cfgSnapshot)
	go s.runCapture(ctx, id, cfgSnapshot, runner)
}

func (s *streamServer) runCapture(ctx context.Context, id uint64, cfgSnapshot config, runner captureRunner) {
	err := runner(ctx, cfgSnapshot, captureSink{
		config: func(cfg streamConfig) { s.publishConfig(id, cfg) },
		frame:  func(au accessUnit) { s.publishAU(id, au) },
	})
	if ctx.Err() != nil {
		return
	}
	if err == nil {
		err = fmt.Errorf("capture stopped without an error")
	}
	s.captureFailed(id, err)
}

func (s *streamServer) captureFailed(id uint64, cause error) {
	s.mu.Lock()
	if s.captureID != id || s.captureCancel == nil {
		s.mu.Unlock()
		return
	}
	cancel := s.captureCancel
	s.captureCancel = nil
	s.currentConfig = streamConfig{}
	peers := s.peerSnapshotLocked()
	for _, peer := range peers {
		peer.resetForNextCapture()
	}
	s.mu.Unlock()
	cancel()
	control := streamControl{Type: "error", Scope: "session", Error: cause.Error()}
	for _, peer := range peers {
		peer.queueControl(control)
	}
	log.Printf("cua_cast capture failed: %v", cause)
}

func (s *streamServer) publishConfig(id uint64, cfg streamConfig) {
	s.mu.Lock()
	if s.captureID != id || s.captureCancel == nil {
		s.mu.Unlock()
		return
	}
	s.currentConfig = cfg
	captureID := s.captureID
	peers := s.peerSnapshotLocked()
	control := streamControl{
		Type: "config", Codec: cfg.codec, CodecFamily: s.cfg.codecFamily,
		Width: cfg.width, Height: cfg.height, SourceWidth: cfg.sourceWidth, SourceHeight: cfg.sourceHeight,
		FPS: cfg.fps, Bitrate: s.cfg.bitrate, MaxDimension: s.cfg.maxDimension,
		Profile: s.cfg.profile, DisplayID: s.cfg.displayID, CaptureID: captureID,
		NativeInput: s.nativeInputEnabled(),
	}
	s.mu.Unlock()
	for _, peer := range peers {
		peer.queueControl(control)
	}
}

func (s *streamServer) publishAU(id uint64, au accessUnit) {
	s.mu.Lock()
	if s.captureID != id || s.captureCancel == nil {
		s.mu.Unlock()
		return
	}
	cfg := s.currentConfig
	started := s.captureStart
	peers := s.peerSnapshotLocked()
	s.mu.Unlock()
	if cfg.width == 0 || cfg.height == 0 {
		return
	}
	frame := castFrame{
		seq: s.seq.Add(1), au: au.data, idr: au.idr,
		width: cfg.width, height: cfg.height,
		ptsMS: uint32(time.Since(started) / time.Millisecond),
	}
	for _, peer := range peers {
		peer.offerFrame(frame)
	}
}

func (s *streamServer) removePeer(peer *streamPeer) {
	s.mu.Lock()
	delete(s.peers, peer)
	if len(s.peers) == 0 && s.captureCancel != nil {
		cancel := s.captureCancel
		s.captureCancel = nil
		s.currentConfig = streamConfig{}
		cancel()
	}
	if len(s.peers) == 0 && s.powerActive {
		s.power.setActive(false)
		s.powerActive = false
	}
	remaining := len(s.peers)
	s.mu.Unlock()
	log.Printf("cua_cast peer disconnected (%d active)", remaining)
}

func (s *streamServer) peerSnapshotLocked() []*streamPeer {
	peers := make([]*streamPeer, 0, len(s.peers))
	for peer := range s.peers {
		peers = append(peers, peer)
	}
	return peers
}

func (s *streamServer) peerCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.peers)
}

// requestKeyframe 优先让原生编码器立即产 IDR；FFmpeg 路径则限速重启采集换关键帧。
func (s *streamServer) requestKeyframe() {
	if activeNativeStdin.writeLine([]byte("{\"cmd\":\"keyframe\"}\n")) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.captureCancel == nil {
		return
	}
	if time.Since(s.lastKeyRestart) < 2*time.Second {
		return
	}
	s.lastKeyRestart = time.Now()
	s.restartCaptureLocked()
}

type settingsUpdate struct {
	Profile      string
	CodecFamily  string
	Bitrate      string
	FPS          *int
	MaxDimension *int
	DisplayID    *string
	DisplayIndex *int
}

func (s *streamServer) applySettings(u settingsUpdate) (streamControl, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.cfg
	if u.Profile != "" {
		if err := applyProfileToConfig(&next, u.Profile, u.CodecFamily); err != nil {
			return streamControl{}, err
		}
	} else if u.CodecFamily != "" {
		if u.CodecFamily != "h264" && u.CodecFamily != "hevc" {
			return streamControl{}, fmt.Errorf("invalid codec family %q", u.CodecFamily)
		}
		next.codecFamily = u.CodecFamily
		if !next.encoderLocked {
			next.encoder = defaultEncoder(next.goos, u.CodecFamily)
		}
	}
	if u.Bitrate != "" {
		if _, err := parseBitrateBPS(u.Bitrate); err != nil {
			return streamControl{}, err
		}
		next.bitrate = u.Bitrate
	}
	if u.FPS != nil {
		if *u.FPS < 1 || *u.FPS > 120 {
			return streamControl{}, fmt.Errorf("fps must be in [1,120], got %d", *u.FPS)
		}
		next.fps = *u.FPS
	}
	if u.MaxDimension != nil {
		if *u.MaxDimension < 64 || *u.MaxDimension > 16384 {
			return streamControl{}, fmt.Errorf("max_dimension must be in [64,16384], got %d", *u.MaxDimension)
		}
		next.maxDimension = *u.MaxDimension
	}
	if u.DisplayID != nil && *u.DisplayID != "" {
		next.displayID = *u.DisplayID
	}
	if u.DisplayIndex != nil {
		if *u.DisplayIndex < 0 {
			return streamControl{}, fmt.Errorf("display_index must be >= 0")
		}
		next.displayIndex = *u.DisplayIndex
	}
	if next.displayID != s.cfg.displayID {
		if s.input != nil {
			s.input.releaseAll()
		}
	}
	s.cfg = next
	if s.captureCancel != nil {
		s.restartCaptureLocked()
	}
	return s.settingsControlLocked(), nil
}

// listDisplays 只返回物理显示器列表（来自原生采集启动快照缓存或回退主屏）。
// agent_display 创建的虚拟屏归调用方 session 租约所有，必须由 UI 在它自己的
// cua MCP 连接上查询合并，cua_cast 不跨连接代查。
func (s *streamServer) listDisplays(_ context.Context) []displayInfo {
	if displays, err := listNativeDisplays(context.Background(), s.cfg); err == nil && len(displays) > 0 {
		return displays
	}
	s.mu.Lock()
	w, h := s.currentConfig.sourceWidth, s.currentConfig.sourceHeight
	s.mu.Unlock()
	if w <= 0 {
		w, h = 1920, 1080
	}
	return []displayInfo{{
		DisplayID: "primary", Name: "Primary Display", Width: w, Height: h,
		LogicalWidth: w, LogicalHeight: h, Index: 0, Primary: true,
	}}
}

func (s *streamServer) closeAll() {
	s.mu.Lock()
	if s.captureCancel != nil {
		s.captureCancel()
		s.captureCancel = nil
	}
	if s.powerActive {
		s.power.setActive(false)
		s.powerActive = false
	}
	peers := s.peerSnapshotLocked()
	controls := make([]*controlPeer, 0, len(s.controlPeers))
	for cp := range s.controlPeers {
		controls = append(controls, cp)
	}
	s.mu.Unlock()
	for _, peer := range peers {
		peer.close()
	}
	for _, cp := range controls {
		cp.close()
	}
	if s.input != nil {
		s.input.releaseAll()
		if s.input.caller != nil {
			s.input.caller.close()
		}
	}
}

type streamPeer struct {
	server  *streamServer
	conn    net.Conn
	reader  *bufio.Reader
	frames  chan castFrame
	control chan []byte

	closeOnce  sync.Once
	stateMu    sync.Mutex
	needIDR    bool
	ackStarved bool
	lastAck    atomic.Int64
	lastFit    atomic.Int64
	lastProbe  atomic.Int64
}

func newStreamPeer(server *streamServer, conn net.Conn) *streamPeer {
	return &streamPeer{
		server: server, conn: conn, reader: bufio.NewReaderSize(conn, 64<<10),
		frames: make(chan castFrame, 1), control: make(chan []byte, 8), needIDR: true,
	}
}

func (p *streamPeer) run(ctx context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer p.close()
	p.server.addPeer(p)
	defer p.server.removePeer(p)
	go func() {
		<-ctx.Done()
		_ = p.conn.Close()
	}()
	go p.writeLoop(ctx)
	err := p.readLoop()
	if err != nil && err != io.EOF && ctx.Err() == nil {
		log.Printf("cua_cast peer read failed: %v", err)
	}
}

func (p *streamPeer) close() {
	p.closeOnce.Do(func() {
		if p.conn != nil {
			_ = p.conn.Close()
		}
	})
}

func (p *streamPeer) readLoop() error {
	for {
		kind, _, payload, err := readEnvelope(p.reader)
		if err != nil {
			return err
		}
		switch kind {
		case msgAck:
			if len(payload) != 0 {
				return fmt.Errorf("ACK payload must be empty")
			}
			p.markAcked()
		case msgControl:
			var cmd struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(payload, &cmd) == nil && cmd.Type == "request_idr" {
				p.server.requestKeyframe()
			}
		default:
			// 未知类型忽略（协议向前兼容）。
		}
	}
}

func (p *streamPeer) writeLoop(ctx context.Context) {
	for {
		select {
		case payload := <-p.control:
			if err := p.writePacket(msgControl, 0, payload); err != nil {
				p.close()
				return
			}
			continue
		default:
		}
		select {
		case <-ctx.Done():
			return
		case payload := <-p.control:
			if err := p.writePacket(msgControl, 0, payload); err != nil {
				p.close()
				return
			}
		case frame := <-p.frames:
			payload, err := framePayload(frame)
			if err == nil {
				err = p.writePacket(msgFrame, frame.seq, payload)
			}
			if err != nil {
				p.close()
				return
			}
		}
	}
}

func (p *streamPeer) writePacket(kind byte, seq uint64, payload []byte) error {
	if p.conn == nil {
		return nil
	}
	_ = p.conn.SetWriteDeadline(time.Now().Add(castWriteTimeout))
	return writeEnvelope(p.conn, kind, seq, payload)
}

func (p *streamPeer) queueControl(control streamControl) {
	payload, err := json.Marshal(control)
	if err != nil {
		return
	}
	select {
	case p.control <- payload:
		return
	default:
	}
	select {
	case <-p.control:
	default:
	}
	select {
	case p.control <- payload:
	default:
	}
}

func (p *streamPeer) markAcked() {
	p.lastAck.Store(time.Now().UnixNano())
	p.stateMu.Lock()
	if p.ackStarved {
		p.ackStarved = false
		p.needIDR = true
	}
	p.stateMu.Unlock()
}

func (p *streamPeer) notAckingFor(timeout time.Duration) bool {
	fitted := p.lastFit.Load()
	if fitted == 0 || time.Since(time.Unix(0, fitted)) > 5*time.Second {
		return false
	}
	acked := p.lastAck.Load()
	return acked != 0 && time.Since(time.Unix(0, acked)) > timeout
}

func (p *streamPeer) probeDue() bool {
	last := p.lastProbe.Load()
	now := time.Now().UnixNano()
	if last != 0 && time.Since(time.Unix(0, last)) < castProbeInterval {
		return false
	}
	p.lastProbe.Store(now)
	return true
}

func (p *streamPeer) drainFrames() {
	select {
	case <-p.frames:
	default:
	}
}

func (p *streamPeer) offerFrame(frame castFrame) bool {
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	if !p.ackStarved && p.notAckingFor(castPeerIdleTimeout) {
		p.ackStarved = true
		p.needIDR = true
		p.drainFrames()
	}
	if p.ackStarved {
		if !frame.idr || !p.probeDue() {
			return false
		}
		if !p.tryFrame(frame) {
			p.drainFrames()
			if !p.tryFrame(frame) {
				return false
			}
		}
		p.lastFit.Store(time.Now().UnixNano())
		return true
	}
	if p.needIDR && !frame.idr {
		return false
	}
	if !p.tryFrame(frame) {
		p.drainFrames()
		p.needIDR = true
		if !frame.idr || !p.tryFrame(frame) {
			return false
		}
	}
	if frame.idr {
		p.needIDR = false
	}
	p.lastFit.Store(time.Now().UnixNano())
	return true
}

func (p *streamPeer) tryFrame(frame castFrame) bool {
	select {
	case p.frames <- frame:
		return true
	default:
		return false
	}
}

func (p *streamPeer) resetForNextCapture() {
	p.stateMu.Lock()
	p.needIDR = true
	p.ackStarved = false
	p.drainFrames()
	p.stateMu.Unlock()
	p.lastFit.Store(0)
	p.lastProbe.Store(0)
	p.lastAck.Store(time.Now().UnixNano())
}
