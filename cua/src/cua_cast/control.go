package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"strings"
	"sync"
)

// controlRequest 是 control 流上的管理/流控消息（kind=2 CONTROL 上行）。
type controlRequest struct {
	Type         string `json:"type"`
	ID           uint64 `json:"id,omitempty"`
	Session      string `json:"session,omitempty"`
	Profile      string `json:"profile,omitempty"`
	Codec        string `json:"codec,omitempty"`
	Bitrate      string `json:"bitrate,omitempty"`
	FPS          int    `json:"fps,omitempty"`
	MaxDimension int    `json:"max_dimension,omitempty"`
	DisplayID    string `json:"display_id,omitempty"`
	DisplayIndex *int   `json:"display_index,omitempty"`
}

type controlPeer struct {
	server *streamServer
	conn   net.Conn
	reader *bufio.Reader
	out    chan []byte
	ctx    context.Context

	sessionMu sync.RWMutex
	session   string

	closeOnce sync.Once
}

func (s *streamServer) serveControl(ctx context.Context, ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("cua_cast control accept failed: %v", err)
			return
		}
		peer := &controlPeer{
			server: s, conn: conn, reader: bufio.NewReaderSize(conn, 64<<10),
			out: make(chan []byte, 64), ctx: ctx,
		}
		go peer.run(ctx)
	}
}

func (p *controlPeer) run(ctx context.Context) {
	defer p.close()
	p.server.mu.Lock()
	p.server.controlPeers[p] = true
	p.server.mu.Unlock()
	defer func() {
		p.server.mu.Lock()
		delete(p.server.controlPeers, p)
		p.server.mu.Unlock()
		// 控制连接断开时释放所有按住的按键与鼠标按钮，防卡键。
		if p.server.input != nil {
			p.server.input.releaseAll()
		}
	}()

	go p.writeLoop(ctx)
	p.queueControl(p.server.settingsControl())
	err := p.readLoop()
	if err != nil && ctx.Err() == nil && err.Error() != "EOF" {
		log.Printf("cua_cast control peer read ended: %v", err)
	}
}

func (p *controlPeer) setSession(session string) {
	p.sessionMu.Lock()
	p.session = strings.TrimSpace(session)
	p.sessionMu.Unlock()
}

func (p *controlPeer) getSession() string {
	p.sessionMu.RLock()
	defer p.sessionMu.RUnlock()
	return p.session
}

func (p *controlPeer) close() {
	p.closeOnce.Do(func() {
		_ = p.conn.Close()
	})
}

func (p *controlPeer) writeLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case payload := <-p.out:
			if err := writeEnvelope(p.conn, msgControl, 0, payload); err != nil {
				p.close()
				return
			}
		}
	}
}

func (p *controlPeer) queueControl(control streamControl) {
	payload, err := json.Marshal(control)
	if err != nil {
		return
	}
	select {
	case p.out <- payload:
	default:
		// 满队列时丢最老的一条控制状态，永远保留最新状态且不阻塞生产者。
		select {
		case <-p.out:
		default:
		}
		select {
		case p.out <- payload:
		default:
		}
	}
}

func (p *controlPeer) sendError(scope, message string, id uint64) {
	p.queueControl(streamControl{Type: "error", Scope: scope, Error: boundErrorText(message, 500), ID: id})
}

func (p *controlPeer) readLoop() error {
	for {
		kind, _, payload, err := readEnvelope(p.reader)
		if err != nil {
			return err
		}
		switch kind {
		case msgInput:
			var ev inputEvent
			if err := json.Unmarshal(payload, &ev); err != nil {
				p.sendInputAck(ev, 0, fmt.Errorf("invalid input JSON: %w", err))
				continue
			}
			if err := p.server.validateInput(ev); err != nil {
				p.sendInputAck(ev, 0, err)
				continue
			}
			p.server.input.push(queuedInput{event: ev, session: p.getSession(), peer: p})
		case msgControl:
			var req controlRequest
			if err := json.Unmarshal(payload, &req); err != nil {
				p.sendError("input", "invalid control JSON: "+err.Error(), 0)
				continue
			}
			p.handleControl(req)
		default:
			// 未识别消息忽略（向前兼容）。
		}
	}
}

func (p *controlPeer) handleControl(req controlRequest) {
	s := p.server
	switch req.Type {
	case "hello":
		if req.Session != "" {
			p.setSession(req.Session)
		}
	case "request_idr":
		s.requestKeyframe()
	case "set_profile", "settings", "set_display":
		u := settingsUpdate{Profile: req.Profile}
		if req.Type == "set_profile" && u.Profile == "" {
			u.Profile = "balanced"
		}
		if req.Codec != "" {
			u.CodecFamily = req.Codec
		}
		if req.Bitrate != "" {
			u.Bitrate = req.Bitrate
		}
		if req.FPS > 0 {
			fps := req.FPS
			u.FPS = &fps
		}
		if req.MaxDimension > 0 {
			dim := req.MaxDimension
			u.MaxDimension = &dim
		}
		if req.DisplayID != "" {
			displayID := req.DisplayID
			u.DisplayID = &displayID
		}
		if req.DisplayIndex != nil {
			u.DisplayIndex = req.DisplayIndex
		}
		control, err := s.applySettings(u)
		if err != nil {
			p.sendError("input", err.Error(), req.ID)
			return
		}
		s.broadcastSettings(control)
	case "get_displays":
		// 查询可能涉及 helper 子进程/agent_display MCP，放 goroutine 避免堵住输入读取。
		go func() {
			displays := s.listDisplays(p.ctx)
			p.queueControl(streamControl{Type: "displays", ID: req.ID, Displays: displays})
		}()
	case "get_settings", "stats":
		control := s.settingsControl()
		control.ID = req.ID
		control.Peers = s.peerCount()
		if s.input != nil {
			control.InputQueue = s.input.len()
			control.InputDone = s.input.done.Load()
			control.InputErrors = s.input.errors.Load()
		}
		p.queueControl(control)
	default:
		p.sendError("input", fmt.Sprintf("unknown control type %q", req.Type), req.ID)
	}
}

func (s *streamServer) broadcastSettings(control streamControl) {
	s.mu.Lock()
	peers := make([]*controlPeer, 0, len(s.controlPeers))
	for p := range s.controlPeers {
		peers = append(peers, p)
	}
	s.mu.Unlock()
	for _, p := range peers {
		p.queueControl(control)
	}
}

func (s *streamServer) nativeInputEnabled() bool {
	return s.input != nil && s.input.native != nil
}

func (s *streamServer) validateInput(ev inputEvent) error {
	if s.input == nil {
		return fmt.Errorf("input dispatcher unavailable")
	}
	isCoordinate := false
	needsPosition := false
	switch ev.Action {
	case "move", "click", "double_click", "drag", "mouse_down", "mouse_up":
		isCoordinate = true
		needsPosition = true
	case "scroll":
		// scroll 带显式像素坐标也属坐标动作。
		isCoordinate = true
	case "type_text", "press_key", "hotkey", "key_down", "key_up", "release_input":
	default:
		return fmt.Errorf("unsupported input action %q", ev.Action)
	}

	s.mu.Lock()
	currentDisplay := s.cfg.displayID
	captureID := s.captureID
	sourceW, sourceH := s.currentConfig.sourceWidth, s.currentConfig.sourceHeight
	s.mu.Unlock()

	if isCoordinate {
		// 原生 CGEvent 直投支持全部屏幕；仅 MCP 回退路径受 CuaDriver primary 限制。
		if !s.nativeInputEnabled() && ((currentDisplay != "" && currentDisplay != "primary") || (ev.DisplayID != "" && ev.DisplayID != "primary")) {
			return fmt.Errorf("non-primary display is view-only for desktop pointer input; use window tools or switch back to primary")
		}
		if ev.CaptureID != 0 && captureID != 0 && ev.CaptureID != captureID {
			return fmt.Errorf("stale_capture: capture changed (have %d, current %d)", ev.CaptureID, captureID)
		}
		if sourceW > 0 && sourceH > 0 {
			inBounds := func(x, y float64) bool {
				return x >= -1 && y >= -1 && x <= float64(sourceW) && y <= float64(sourceH)
			}
			if ev.Action == "drag" {
				if !inBounds(ev.FromX, ev.FromY) || !inBounds(ev.ToX, ev.ToY) {
					return fmt.Errorf("drag coordinates out of source bounds %dx%d", sourceW, sourceH)
				}
			} else if needsPosition && !inBounds(ev.X, ev.Y) {
				return fmt.Errorf("coordinates out of source bounds %dx%d", sourceW, sourceH)
			}
		}
	}
	return nil
}

func (p *controlPeer) sendInputAck(ev inputEvent, durationMS int64, err error) {
	ok := err == nil
	control := streamControl{
		Type: "input_ack", ID: ev.ID, Action: ev.Action, OK: &ok, DurationMS: durationMS,
	}
	if err != nil {
		control.Scope = "input"
		control.Error = boundErrorText(err.Error(), 500)
	}
	p.queueControl(control)
}

func (s *streamServer) onInputResult(peer *controlPeer, ev inputEvent, durationMS int64, err error) {
	if peer != nil {
		peer.sendInputAck(ev, durationMS, err)
	}
}
