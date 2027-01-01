package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"time"
)

// 画面推送用 CDP screencast，不是轮询 Page.captureScreenshot。
//
// Chrome 的 screencast 本身是「拉一下才给一张」：收到 Page.screencastFrame 后
// 必须回 Page.screencastFrameAck，才会推下一帧。把这个 ack 推迟到「页面画完」
// 之后，端到端就只有一帧在途——页面慢就掉帧，绝不会把链路缓冲灌满。
//
// 实测：headless 下动画页面可达 60fps（Chrome 合成器出帧，ack 决定下一帧）。
//
// 帧在链路上是裸 JPEG 字节：CDP 那边给的是 base64（CDP 就是 JSON 协议，改不
// 掉），在设备上解一次就够，页面上不再背 base64。
const (
	castFormatJPEG = "jpeg"
	castQuality    = 60
	castMaxWidth   = 1280
	castMaxHeight  = 720
	// castAckTimeout 是安全阀：页面一直没确认（比如 UI 出错）时也要放行下一帧，
	// 不能让画面彻底停住。正常情况下 ack 只需一个来回。
	castAckTimeout = 3 * time.Second
	// castPeerIdleTimeout 是僵尸订阅者的判定时长：一直给它帧、它却从不确认，
	// 就不再喂它（只留探活帧），连接保留。
	castPeerIdleTimeout = 30 * time.Second
	// castProbeInterval 是探活帧的间隔：饥饿的订阅者每这么久收到一张帧，
	// 页面缓过来（补一个确认）就恢复喂帧。
	castProbeInterval = 10 * time.Second

	castProfileSaver    = "saver"
	castProfileBalanced = "balanced"
	castProfileSharp    = "sharp"
)

// castProfileSpec 是一档画面清晰度参数：maxWidth/maxHeight 是上限，
// 实际帧比例仍由 Chrome 视口决定。
type castProfileSpec struct {
	Quality   int
	MaxWidth  int
	MaxHeight int
}

// castProfilePresets 是三档固定预设：saver 省流、balanced 均衡（默认，保持原行为）、
// sharp 高清（文字更清晰，带宽与解码开销更高）。
var castProfilePresets = map[string]castProfileSpec{
	castProfileSaver:    {Quality: 40, MaxWidth: 960, MaxHeight: 540},
	castProfileBalanced: {Quality: castQuality, MaxWidth: castMaxWidth, MaxHeight: castMaxHeight},
	castProfileSharp:    {Quality: 85, MaxWidth: 1920, MaxHeight: 1080},
}

// initialCastProfile 读取启动时的初始档位与可选参数覆盖：
// BROWSER_CAST_PROFILE（默认 balanced）以及 BROWSER_CAST_QUALITY /
// BROWSER_CAST_MAX_WIDTH / BROWSER_CAST_MAX_HEIGHT。非法 env 值忽略并回退默认。
func initialCastProfile() (string, castProfileSpec) {
	name := firstEnv("BROWSER_CAST_PROFILE")
	if name == "" {
		name = castProfileBalanced
	}
	spec, ok := castProfilePresets[name]
	if !ok {
		log.Printf("browser: unknown BROWSER_CAST_PROFILE %q, fallback to balanced", name)
		name = castProfileBalanced
		spec = castProfilePresets[castProfileBalanced]
	}
	if v, err := strconv.Atoi(firstEnv("BROWSER_CAST_QUALITY")); err == nil && v > 0 && v <= 100 {
		spec.Quality = v
	}
	if v, err := strconv.Atoi(firstEnv("BROWSER_CAST_MAX_WIDTH")); err == nil && v > 0 {
		spec.MaxWidth = v
	}
	if v, err := strconv.Atoi(firstEnv("BROWSER_CAST_MAX_HEIGHT")); err == nil && v > 0 {
		spec.MaxHeight = v
	}
	return name, spec
}

// castStateLocked 返回当前档位名与参数；零值 service（单测直建）按 balanced 处理。
// 调用方必须持有 castMu。
func (s *service) castStateLocked() (string, castProfileSpec) {
	if s.castProfile == "" {
		return castProfileBalanced, castProfilePresets[castProfileBalanced]
	}
	return s.castProfile, s.castSpec
}

// castProfileParams 返回 Page.startScreencast 的参数（每次新建 map，可安全异步使用）。
func (s *service) castProfileParams() map[string]any {
	s.castMu.Lock()
	_, spec := s.castStateLocked()
	s.castMu.Unlock()
	return map[string]any{
		"format":        castFormatJPEG,
		"quality":       spec.Quality,
		"maxWidth":      spec.MaxWidth,
		"maxHeight":     spec.MaxHeight,
		"everyNthFrame": 1,
	}
}

// setCastProfile 切换画质档位：更新内存参数，若 screencast 正在跑则异步
// （带超时 ctx，绝不在 CDP 读循环里同步 b.Call）重新 startScreencast 应用新参数，
// 并给所有订阅者广播 CONTROL {type:"profile", profile:name}。
func (s *service) setCastProfile(name string) (castProfileSpec, error) {
	spec, ok := castProfilePresets[name]
	if !ok {
		return castProfileSpec{}, fmt.Errorf("invalid cast profile %q: want saver, balanced or sharp", name)
	}
	s.castMu.Lock()
	s.castProfile = name
	s.castSpec = spec
	session := s.castSession
	running := s.castRunning
	s.castMu.Unlock()

	if b := s.currentBrowser(); session != "" && running && b != nil && !b.IsClosed() {
		go func() {
			// 切档重启也要与 stop/start 串行，避免与 removePeer 的 stopScreencast 交错。
			s.castOpMu.Lock()
			defer s.castOpMu.Unlock()
			s.castMu.Lock()
			stillRunning := s.castRunning && s.castSession == session
			s.castMu.Unlock()
			if !stillRunning {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := b.Call(ctx, "Page.startScreencast", s.castProfileParams(), session); err != nil {
				log.Printf("browser: apply cast profile %s failed: %v", name, err)
			}
		}()
	}
	s.broadcastControl(browserStreamControl{Type: "profile", Profile: name})
	return spec, nil
}

// castPending 是一帧在途的确认状态。
type castPending struct {
	chromeID    int64  // Chrome 的 screencast session id
	pageSession string // 产生这一帧的页面会话
	acked       map[*browserStreamPeer]bool
	sentAt      time.Time // 写出这一帧的时刻（算确认往返用）
	ackedAt     time.Time // 首个确认先于发送记账到达时的确认时刻（补 RTT 样本用）
}

// castFrame 是待发给某个订阅者的一帧。
type castFrame struct {
	seq   uint64
	image []byte
}

// addPeer 登记一个流订阅者。
func (s *service) addPeer(p *browserStreamPeer) {
	s.castMu.Lock()
	defer s.castMu.Unlock()
	if s.castPeers == nil {
		s.castPeers = map[*browserStreamPeer]bool{}
	}
	s.castPeers[p] = true
}

// removePeer 注销订阅者：没人看时停掉 screencast。
//
// 必须停：screencast 会让 Chrome 持续合成 + 设备持续解码，60fps 下能把设备
// CPU 打满，进而把 MCP 调用饿死（界面表现为一直“连接中”）。
func (s *service) removePeer(p *browserStreamPeer) {
	s.castMu.Lock()
	delete(s.castPeers, p)
	s.castMu.Unlock()

	// 串行化 stop 与并发 switchCast：持锁后复查是否已有新 peer 接入，避免
	// 「新 peer 以为已在播跳过 start，旧 removePeer 随后把 Chrome 停掉」的交错。
	s.castOpMu.Lock()
	defer s.castOpMu.Unlock()
	s.castMu.Lock()
	remaining := len(s.castPeers)
	session := s.castSession
	running := s.castRunning
	s.castMu.Unlock()
	if remaining > 0 {
		return
	}
	if session != "" && running {
		log.Printf("browser: no stream peers; stop screencast on %s", session)
		b := s.currentBrowser()
		if b != nil {
			opCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			s.stopCast(opCtx, b, session)
			cancel()
		}
	} else {
		log.Printf("browser: no stream peers on %s", session)
	}
	s.castMu.Lock()
	if s.castSession == session {
		s.castSession = ""
		s.castRunning = false
		s.castPending = map[uint64]*castPending{}
	}
	s.castMu.Unlock()
}

// peerAcked 页面确认画完了这一帧。
//
// 任一订阅者确认就 ack Chrome 推下一帧：不等所有订阅者——否则一个不确认的
// 订阅者（比如页面没打开）会把整条画面链路饿死。
//
// live 表示这是页面真的确认了（而不是设备侧替它记账）：页面补了确认就把
// 饥饿状态解除，恢复喂帧。
func (s *service) peerAcked(p *browserStreamPeer, seq uint64, live bool) {
	// 任何确认都算这个订阅者活着：哪怕这一帧已经被别的订阅者确认过、pending
	// 已经被删掉，也要更新它的活跃时间。否则多订阅者（多开 tab）时先确认的那个
	// 把 pending 删了，后确认的永远不更新活跃时间 → 被误判成僵尸，每帧被摘
	// 一次（2026-10-30 实测：5 秒摘了 251 次，页面反复断流、滚不动）。
	p.markAcked()
	if live && p.starved.Swap(false) {
		log.Printf("browser: stream peer acked again, resume frames")
	}
	s.castMu.Lock()
	pending, ok := s.castPending[seq]
	if !ok {
		s.castMu.Unlock()
		return
	}
	if pending.acked[p] {
		s.castMu.Unlock()
		return
	}
	pending.acked[p] = true
	s.castStatAcks++
	if !pending.sentAt.IsZero() {
		s.castStatAckRTT += int64(time.Since(pending.sentAt))
		s.castStatAckRTTSamples++
		delete(s.castPending, seq)
	} else {
		// 与 markFrameSent 竞争：确认先到时先记下确认时刻，pending 留给
		// 发送侧补 RTT 样本后摘除（先删会让这一帧丢一个样本）。
		pending.ackedAt = time.Now()
	}
	s.castMu.Unlock()
	s.ackCastFrame(pending)
}

// markFrameSent 记下这一帧写给订阅者的时刻：页面确认回来时就能算出
// 「设备→页面→设备」这一圈的真实耗时（滚动卡不卡就看它）。
func (s *service) markFrameSent(seq uint64) {
	s.castMu.Lock()
	defer s.castMu.Unlock()
	pending, ok := s.castPending[seq]
	if !ok || !pending.sentAt.IsZero() {
		return
	}
	pending.sentAt = time.Now()
	if !pending.ackedAt.IsZero() {
		// 确认先于发送记账到达：现在补齐这一帧的 RTT 样本再摘除。
		rtt := pending.sentAt.Sub(pending.ackedAt)
		if rtt < 0 {
			rtt = 0
		}
		s.castStatAckRTT += int64(rtt)
		s.castStatAckRTTSamples++
		delete(s.castPending, seq)
	}
}

// ackCastFrame 告诉 Chrome「这帧已经处理完」，它才会推下一帧。
//
// 必须异步发：b.Call 等的是 CDP 响应，而响应只能由 CDP 读循环读出来。
// 在读循环里同步等就是自锁——每帧卡满 5 秒超时，画面从 60fps 掉到 0.2fps
// （2026-10-30 实测）。这里起后台 goroutine 发，读循环继续跑。
func (s *service) ackCastFrame(pending *castPending) {
	b := s.currentBrowser()
	if b == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := b.Call(ctx, "Page.screencastFrameAck", map[string]any{
			"sessionId": pending.chromeID,
		}, pending.pageSession); err != nil {
			s.castMu.Lock()
			s.castStatAckFailed++
			s.castMu.Unlock()
			log.Printf("browser: screencast ack failed: %v", err)
		}
	}()
}

// onCastFrame 处理 Page.screencastFrame 事件：base64 解成裸 JPEG，转给订阅者。
//
// 帧事件的 sessionId 参数（帧会话 id）只用于 ack 的参数，不当作 CDP 会话用。
func (s *service) onCastFrame(frameSessionID string, params json.RawMessage) {
	var payload struct {
		Data      string `json:"data"`
		SessionID int64  `json:"sessionId"`
		Metadata  struct {
			DeviceWidth  float64 `json:"deviceWidth"`
			DeviceHeight float64 `json:"deviceHeight"`
		} `json:"metadata"`
	}
	if err := json.Unmarshal(params, &payload); err != nil {
		return
	}
	image, err := base64.StdEncoding.DecodeString(payload.Data)
	if err != nil {
		return
	}

	s.castMu.Lock()
	s.castStatFrames++
	s.castStatBytes += len(image)
	// metadata 带视口尺寸（CSS 像素）：鼠标坐标换算不用再问 CDP。
	if payload.Metadata.DeviceWidth > 0 && payload.Metadata.DeviceHeight > 0 {
		s.castViewportW = payload.Metadata.DeviceWidth
		s.castViewportH = payload.Metadata.DeviceHeight
	}

	s.castSeq++
	seq := s.castSeq
	peers := make([]*browserStreamPeer, 0, len(s.castPeers))
	for p := range s.castPeers {
		peers = append(peers, p)
	}
	// ack 必须发回「起 screencast 的那个页面会话」：帧事件自己的 sessionId
	// 是帧会话 id（整数），不是 CDP 会话；拿它 ack 会让 Chrome 收不到，
	// 于是推几帧就停住。
	pageSession := s.castSession
	if pageSession == "" {
		if b := s.currentBrowser(); b != nil {
			pageSession = b.Session()
		}
	}
	pending := &castPending{
		chromeID:    payload.SessionID,
		pageSession: pageSession,
		acked:       map[*browserStreamPeer]bool{},
	}
	if len(peers) > 0 {
		if s.castPending == nil {
			s.castPending = map[uint64]*castPending{}
		}
		s.castPending[seq] = pending
	}
	s.castMu.Unlock()

	if len(peers) == 0 {
		// 没有订阅者也要 ack，否则 Chrome 卡住不再推帧。
		s.ackCastFrame(pending)
		return
	}
	for _, p := range peers {
		// 饥饿的订阅者不再喂帧（只留探活帧）：连接留着，页面缓过来自己回来。
		if p.starved.Load() && !p.probeDue() {
			continue
		}
		if !p.offerFrame(castFrame{seq: seq, image: image}) {
			// 订阅者不消费：算它看过了（否则 Chrome 停推），并记账。
			s.castMu.Lock()
			s.castStatDropped++
			s.castMu.Unlock()
			s.peerAcked(p, seq, false)
			continue
		}
		s.castMu.Lock()
		s.castStatSent++
		s.castMu.Unlock()
	}
	// 饥饿订阅者：有帧在推却一直不确认的，停止喂帧（不断连）。
	s.starveIdlePeers()
	// 安全阀：页面迟迟不确认也要放行下一帧。
	time.AfterFunc(castAckTimeout, func() { s.expireCast(seq) })
}

// starveIdlePeers 把「有帧在推却一直不确认」的订阅者标记为饥饿：不再喂帧，
// 但不断连。
//
// 断连是重手段：页面只是暂时画不出来（窗口不可见、解码卡住、标签页被冻结）
// 时断流，用户看到的是画面闪断 + 报错（Byte stream disconnected）。饥饿只
// 降速（探活帧 10 秒一张），页面补一个确认就恢复；真的走了（页面关闭）连接
// 自己会断。
func (s *service) starveIdlePeers() {
	s.castMu.Lock()
	stale := make([]*browserStreamPeer, 0, len(s.castPeers))
	for p := range s.castPeers {
		if p.starved.Load() {
			continue // 已经饥饿：等它自己确认回来，不重复计数
		}
		if p.notAckingFor(castPeerIdleTimeout) {
			p.starved.Store(true)
			stale = append(stale, p)
		}
	}
	s.castStatStarved += len(stale)
	s.castMu.Unlock()
	for range stale {
		log.Printf("browser: stream peer not acking, stop feeding frames")
	}
}

// expireCast 帧超时未确认：放行它，别让画面停住。
func (s *service) expireCast(seq uint64) {
	s.castMu.Lock()
	pending, ok := s.castPending[seq]
	if !ok {
		s.castMu.Unlock()
		return
	}
	delete(s.castPending, seq)
	s.castMu.Unlock()
	s.ackCastFrame(pending)
}

// startCast 在给定页面会话上起一路 screencast。
//
// 不调 Page.enable：实测在扁平会话下调它会让 Chrome 直接断连（1006），
// 而 screencast 本身并不需要它。
// activate 只在画面切换到另一个 target 时为 true：headless Chrome 对 document.hidden=true
// 的后台标签不推 screencast 帧（实测切走即 0 帧，activate 后恢复），窄例外仅限 headless 切 target。
// 同 target 重起流（导航/重试）与可见窗口模式一律不激活，不干扰 AI 的页面绑定。
func (s *service) startCast(ctx context.Context, b *Browser, session string, activate bool) error {
	if activate && s.opts.Headless {
		if targetID := b.TargetIDForSession(session); targetID != "" {
			if _, err := b.Call(ctx, "Target.activateTarget", map[string]any{"targetId": targetID}, ""); err != nil {
				log.Printf("browser: activate cast target %s failed: %v", targetID, err)
			}
		}
	}
	_, err := b.Call(ctx, "Page.startScreencast", s.castProfileParams(), session)
	if err != nil {
		log.Printf("browser: startScreencast failed: %v", err)
	}
	return err
}

// stopCast 停掉某会话上的 screencast。
func (s *service) stopCast(ctx context.Context, b *Browser, session string) {
	if b == nil || session == "" {
		return
	}
	_, _ = b.Call(ctx, "Page.stopScreencast", nil, session)
}

// switchCast 让画面跟随绑定会话：换页（attach）或新订阅者接入后画面要跟着换。
func (s *service) switchCast(ctx context.Context, b *Browser, session string) {
	if session == "" {
		return
	}
	s.castOpMu.Lock()
	defer s.castOpMu.Unlock()
	s.switchCastOp(ctx, b, session)
}

// switchCastOp 是 switchCast 的主体，调用方必须持有 castOpMu。
func (s *service) switchCastOp(ctx context.Context, b *Browser, session string) {
	s.castMu.Lock()
	if s.castSession == session && s.castRunning {
		s.castMu.Unlock()
		return
	}
	previous := s.castSession
	s.castSession = session
	s.castRunning = false
	s.castPending = map[uint64]*castPending{}
	s.castMu.Unlock()
	log.Printf("browser: switch screencast %s -> %s", previous, session)

	// 起停共享画面不随单个订阅者断连取消：独立有界超时保证状态最终一致。
	opCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if previous != "" && previous != session {
		s.stopCast(opCtx, b, previous)
	}
	if err := s.startCast(opCtx, b, session, previous != session); err != nil {
		s.broadcastControl(browserStreamControl{Type: "error", Scope: "session", Error: err.Error()})
		return
	}
	s.castMu.Lock()
	if s.castSession == session {
		s.castRunning = true
	}
	s.castMu.Unlock()
}

// restartCast 导航之后重启 screencast：换文档会让旧的画面通路失效。
func (s *service) restartCast(ctx context.Context, b *Browser, session string) {
	if b == nil || session == "" {
		return
	}
	s.castOpMu.Lock()
	defer s.castOpMu.Unlock()

	s.castMu.Lock()
	same := s.castSession == session
	s.castMu.Unlock()
	if !same {
		s.switchCastOp(ctx, b, session)
		return
	}
	s.castMu.Lock()
	s.castRunning = false
	s.castMu.Unlock()
	opCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	s.stopCast(opCtx, b, session)
	if err := s.startCast(opCtx, b, session, false); err != nil {
		s.broadcastControl(browserStreamControl{Type: "error", Scope: "session", Error: err.Error()})
		return
	}
	s.castMu.Lock()
	if s.castSession == session {
		s.castRunning = true
	}
	s.castMu.Unlock()
}

// countWritten 记一帧已写到 socket。
func (s *service) countWritten(n int) {
	s.castMu.Lock()
	defer s.castMu.Unlock()
	s.castStatWritten++
	s.castStatWrittenBytes += n
}

// onTargetDestroyed 页面销毁时清掉挂在它上面的画面状态。session 已死，不必
// 再发 stopScreencast；订阅者由 UI 在没有选中页时自行关闭。
func (s *service) onTargetDestroyed(session string) {
	s.castMu.Lock()
	defer s.castMu.Unlock()
	if s.castSession != session {
		return
	}
	s.castSession = ""
	s.castRunning = false
	s.castPending = map[uint64]*castPending{}
}

// resetCast 浏览器重启后清掉旧的画面状态。
func (s *service) resetCast() {
	s.castOpMu.Lock()
	defer s.castOpMu.Unlock()
	s.castMu.Lock()
	defer s.castMu.Unlock()
	s.castSession = ""
	s.castRunning = false
	s.castPending = map[uint64]*castPending{}
}

// broadcastControl 给所有订阅者发一条控制消息。
func (s *service) broadcastControl(control browserStreamControl) {
	s.castMu.Lock()
	peers := make([]*browserStreamPeer, 0, len(s.castPeers))
	for p := range s.castPeers {
		peers = append(peers, p)
	}
	s.castMu.Unlock()
	for _, p := range peers {
		_ = p.sendControl(control)
	}
}
