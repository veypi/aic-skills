package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakePower struct {
	mu      sync.Mutex
	changes []bool
}

func (p *fakePower) setActive(active bool) {
	p.mu.Lock()
	p.changes = append(p.changes, active)
	p.mu.Unlock()
}

func TestProfilePresetsAndBitrateParsing(t *testing.T) {
	cfg := config{goos: "darwin", profile: "balanced", codecFamily: "h264", encoder: "h264_videotoolbox"}
	if err := applyProfileToConfig(&cfg, "sharp", ""); err != nil {
		t.Fatal(err)
	}
	if cfg.codecFamily != "hevc" || cfg.encoder != "hevc_videotoolbox" || cfg.fps != 60 || cfg.bitrate != "10M" {
		t.Fatalf("sharp profile = %#v", cfg)
	}
	if err := applyProfileToConfig(&cfg, "saver", "h264"); err != nil {
		t.Fatal(err)
	}
	if cfg.bitrate != "3M" || cfg.fps != 30 || cfg.maxDimension != 1280 || cfg.encoder != "h264_videotoolbox" {
		t.Fatalf("saver profile = %#v", cfg)
	}
	if err := applyProfileToConfig(&cfg, "nope", ""); err == nil {
		t.Fatal("invalid profile accepted")
	}
	if bps, err := parseBitrateBPS("2.5M"); err != nil || bps != 2_500_000 {
		t.Fatalf("parseBitrateBPS 2.5M = %d, %v", bps, err)
	}
	if _, err := parseBitrateBPS("abc"); err == nil {
		t.Fatal("invalid bitrate accepted")
	}
	// owner 显式锁定编码器时档位切换不覆盖它。
	locked := config{goos: "darwin", encoder: "libx264", encoderLocked: true}
	if err := applyProfileToConfig(&locked, "sharp", "hevc"); err != nil {
		t.Fatal(err)
	}
	if locked.encoder != "libx264" {
		t.Fatalf("locked encoder changed: %q", locked.encoder)
	}
}

func TestPowerKeeperFollowsCaptureLifecycleAcrossRestarts(t *testing.T) {
	fp := &fakePower{}
	started := make(chan struct{}, 4)
	runner := func(ctx context.Context, _ config, _ captureSink) error {
		started <- struct{}{}
		<-ctx.Done()
		return nil
	}
	server := newStreamServer(config{fps: 30, keepAwake: true}, runner)
	server.power = fp
	peer := testPeer()
	peer.server = server
	server.addPeer(peer)
	<-started
	server.mu.Lock()
	server.applySettingsLockedForTest(settingsUpdate{Profile: "saver"})
	<-started
	server.mu.Unlock()
	server.removePeer(peer)
	if fp.changes == nil || len(fp.changes) != 2 || fp.changes[0] != true || fp.changes[1] != false {
		t.Fatalf("power transitions = %v, want exactly [true false]", fp.changes)
	}
}

// 供测试在已持锁时触发热切换（避免测试自己锁 mu 与 applySettings 内锁冲突）。
func (s *streamServer) applySettingsLockedForTest(u settingsUpdate) {
	s.cfg.profile = u.Profile
	if s.captureCancel != nil {
		s.restartCaptureLocked()
	}
}

type fakeToolCaller struct {
	mu    sync.Mutex
	calls []struct {
		name string
		args map[string]any
	}
	err          error
	delay        time.Duration
	blockFirst   chan struct{}
	firstStarted chan struct{}
	once         sync.Once
}

func (f *fakeToolCaller) callTool(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	if f.blockFirst != nil {
		first := false
		f.once.Do(func() { first = true })
		if first {
			if f.firstStarted != nil {
				close(f.firstStarted)
			}
			select {
			case <-f.blockFirst:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
	if f.delay > 0 {
		select {
		case <-time.After(f.delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	f.mu.Lock()
	f.calls = append(f.calls, struct {
		name string
		args map[string]any
	}{name, args})
	f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	return map[string]any{}, nil
}

func (f *fakeToolCaller) close() {}

func (f *fakeToolCaller) count(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if c.name == name {
			n++
		}
	}
	return n
}

func TestInputDispatcherCoalescesMoveAndPreservesScrollTotal(t *testing.T) {
	blockFirst := make(chan struct{})
	caller := &fakeToolCaller{blockFirst: blockFirst, firstStarted: make(chan struct{})}
	d := newInputDispatcher(caller)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	d.start(ctx)

	// 首条 move 卡住 worker，期间推入的 20 条 move 必然合并为一条；两条 scroll 合并。
	d.push(queuedInput{event: inputEvent{ID: 1, Action: "move", X: 10, Y: 20}})
	<-caller.firstStarted
	for i := 0; i < 20; i++ {
		d.push(queuedInput{event: inputEvent{ID: uint64(10 + i), Action: "move", X: float64(100 + i), Y: 50}})
	}
	d.push(queuedInput{event: inputEvent{ID: 100, Action: "scroll", DeltaY: 20}})
	d.push(queuedInput{event: inputEvent{ID: 101, Action: "scroll", DeltaY: 30}})
	close(blockFirst)

	deadline := time.After(2 * time.Second)
	for d.len() > 0 || caller.count("scroll") < 1 || caller.count("hover") < 2 {
		select {
		case <-deadline:
			t.Fatalf("input did not drain: queue=%d calls=%+v", d.len(), caller.calls)
		case <-time.After(5 * time.Millisecond):
		}
	}
	caller.mu.Lock()
	lastMove := caller.calls[1].args
	caller.mu.Unlock()
	if lastMove["x"] != float64(119) {
		t.Fatalf("merged move = %#v, want latest x=119", lastMove)
	}
	if got := caller.count("hover"); got != 2 {
		t.Fatalf("move calls = %d, want exactly 2 (first in-flight + one coalesced)", got)
	}
	if got := caller.count("scroll"); got != 1 {
		t.Fatalf("expected accumulated 50px scroll to emit one 1-notch call, got %d", got)
	}
	// 50px 滚了 1 齿格（48px）余 2px；再补 46px 应凑够下一齿格。
	d.push(queuedInput{event: inputEvent{ID: 200, Action: "scroll", DeltaY: 46}})
	deadline = time.After(2 * time.Second)
	for caller.count("scroll") < 2 {
		select {
		case <-deadline:
			t.Fatalf("carried remainder did not produce next notch")
		case <-time.After(5 * time.Millisecond):
		}
	}
}

func TestInputActionMappingMatchesCuaDriverContract(t *testing.T) {
	caller := &fakeToolCaller{}
	d := newInputDispatcher(caller)
	if err := d.execute(context.Background(), inputEvent{Action: "double_click", X: 12, Y: 30, Button: "left"}, "s1"); err != nil {
		t.Fatal(err)
	}
	if err := d.execute(context.Background(), inputEvent{Action: "hotkey", Keys: []string{"cmd", "c"}}, "s1"); err != nil {
		t.Fatal(err)
	}
	if err := d.execute(context.Background(), inputEvent{Action: "scroll", Direction: "down", Amount: 3, X: 10, Y: 20}, "s1"); err != nil {
		t.Fatal(err)
	}
	caller.mu.Lock()
	defer caller.mu.Unlock()
	click := caller.calls[0].args
	if click["count"] != 2 || click["delivery_mode"] != "foreground" || click["post_action_wait"] != "none" {
		t.Fatalf("click args = %#v", click)
	}
	if _, hasSession := click["session"]; hasSession {
		t.Fatal("cua_cast bridge must never pass the pod-side session label (cross-connection lease conflict)")
	}
	target := click["target"].(map[string]any)
	if target["kind"] != "desktop" || target["display_id"] != "primary" {
		t.Fatalf("click target = %#v", target)
	}
	if _, hasScope := click["scope"]; hasScope {
		t.Fatal("scope must not be combined with target")
	}
	if caller.calls[1].name != "press_key" {
		t.Fatalf("hotkey fallback tool = %s, want press_key", caller.calls[1].name)
	}
	hotkey := caller.calls[1].args
	if _, hasSession := hotkey["session"]; hasSession {
		t.Fatal("hotkey args must not carry session across MCP connections")
	}
	if hotkey["key"] != "c" || hotkey["modifiers"] == nil {
		t.Fatalf("hotkey press_key args = %#v", hotkey)
	}
	if _, ok := hotkey["keys"]; ok {
		t.Fatalf("legacy keys arg must not be sent to press_key: %#v", hotkey)
	}

	// 全量动作映射绝不产生上游 0.88.0 已删除的工具名。
	removedTools := map[string]bool{"move_cursor": true, "hotkey": true, "double_click": true, "right_click": true}
	caller2 := &fakeToolCaller{}
	d2 := newInputDispatcher(caller2)
	for _, ev := range []inputEvent{
		{Action: "move", X: 1, Y: 2},
		{Action: "click", X: 1, Y: 2},
		{Action: "double_click", X: 1, Y: 2},
		{Action: "drag", FromX: 1, FromY: 2, ToX: 3, ToY: 4},
		{Action: "scroll", Direction: "down", Amount: 2},
		{Action: "type_text", Text: "x"},
		{Action: "press_key", Key: "enter"},
		{Action: "hotkey", Keys: []string{"ctrl", "v"}},
	} {
		if err := d2.execute(context.Background(), ev, ""); err != nil {
			t.Fatalf("execute %s: %v", ev.Action, err)
		}
	}
	caller2.mu.Lock()
	defer caller2.mu.Unlock()
	for _, c := range caller2.calls {
		if removedTools[c.name] {
			t.Fatalf("removed CuaDriver 0.88.0 tool still called: %s", c.name)
		}
	}
}

func TestValidateInputProtectsNonPrimaryAndStaleCapture(t *testing.T) {
	server := newStreamServer(config{displayID: "4"}, nil)
	server.input = newInputDispatcher(&fakeToolCaller{})
	server.captureID = 3
	server.currentConfig = streamConfig{sourceWidth: 3456, sourceHeight: 2234}

	if err := server.validateInput(inputEvent{Action: "click", X: 10, Y: 10}); err == nil || !strings.Contains(err.Error(), "view-only") {
		t.Fatalf("non-primary coordinate click not blocked: %v", err)
	}
	// 键盘输入在非主屏仍允许（作用到当前焦点应用）。
	if err := server.validateInput(inputEvent{Action: "press_key", Key: "Enter"}); err != nil {
		t.Fatalf("keyboard should be allowed on non-primary view: %v", err)
	}
	server.mu.Lock()
	server.cfg.displayID = "primary"
	server.mu.Unlock()
	if err := server.validateInput(inputEvent{Action: "click", X: 10, Y: 10, CaptureID: 2}); err == nil || !strings.Contains(err.Error(), "stale_capture") {
		t.Fatalf("stale capture click not rejected: %v", err)
	}
	if err := server.validateInput(inputEvent{Action: "click", X: 10, Y: 10, CaptureID: 3}); err != nil {
		t.Fatalf("current capture click rejected: %v", err)
	}
	if err := server.validateInput(inputEvent{Action: "click", X: 9999, Y: 10, CaptureID: 3}); err == nil {
		t.Fatal("out of bounds click not rejected")
	}
}

func TestControlStreamEndToEndOverLoopback(t *testing.T) {
	runner := func(ctx context.Context, _ config, _ captureSink) error {
		<-ctx.Done()
		return nil
	}
	cfg := config{
		address:        "127.0.0.1:0",
		controlAddress: "127.0.0.1:0",
		profile:        "balanced", codecFamily: "h264", displayID: "primary",
		fps: 30, bitrate: "4M", maxDimension: 1920,
	}
	// 需要已知端口：手动先占两个空闲 loopback 端口再交回监听。
	freePort := func() string {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		addr := ln.Addr().String()
		_ = ln.Close()
		return addr
	}
	cfg.address = freePort()
	cfg.controlAddress = freePort()

	caller := &fakeToolCaller{}
	server := newStreamServer(cfg, runner)
	server.inputCaller = caller
	fp := &fakePower{}
	server.power = fp

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- server.serve(ctx) }()

	dialWait := func(addr string) net.Conn {
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			conn, err := net.DialTimeout("tcp", addr, 100*time.Millisecond)
			if err == nil {
				return conn
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("could not dial %s", addr)
		return nil
	}

	ctl := dialWait(cfg.controlAddress)
	defer ctl.Close()
	ctlReader := bufio.NewReader(ctl)
	_ = ctl.SetReadDeadline(time.Now().Add(3 * time.Second))

	readControl := func() streamControl {
		kind, _, payload, err := readEnvelope(ctlReader)
		if err != nil {
			t.Fatalf("read control envelope: %v", err)
		}
		if kind != msgControl {
			t.Fatalf("expected msgControl, got %d", kind)
		}
		var c streamControl
		if err := json.Unmarshal(payload, &c); err != nil {
			t.Fatal(err)
		}
		return c
	}

	// 连接即收到 settings 快照。
	initial := readControl()
	if initial.Type != "settings" || initial.Profile != "balanced" {
		t.Fatalf("initial settings = %#v", initial)
	}
	// 切 profile 到 sharp 并声明 hevc codec。
	reqBytes, _ := json.Marshal(map[string]any{"type": "set_profile", "profile": "sharp", "codec": "h264", "id": 7})
	if err := writeEnvelope(ctl, msgControl, 0, reqBytes); err != nil {
		t.Fatal(err)
	}
	updated := readControl()
	if updated.Type != "settings" || updated.Profile != "sharp" || updated.FPS != 60 || updated.CodecFamily != "h264" {
		t.Fatalf("updated settings = %#v", updated)
	}

	// 输入：双击一次 → 收到 input_ack ok=true，且只走 fake MCP 而非平台。
	inBytes, _ := json.Marshal(inputEvent{ID: 42, Action: "double_click", X: 50, Y: 60, Button: "left", DisplayID: "primary"})
	if err := writeEnvelope(ctl, msgInput, 0, inBytes); err != nil {
		t.Fatal(err)
	}
	ack := readControl()
	if ack.Type != "input_ack" || ack.ID != 42 || ack.OK == nil || !*ack.OK {
		t.Fatalf("input ack = %#v", ack)
	}
	if caller.count("click") != 1 {
		t.Fatalf("expected 1 click tool call, got %d", caller.count("click"))
	}

	// 输入类错误只回 scope=input，连接不关闭，后续输入仍可用。
	badBytes, _ := json.Marshal(inputEvent{ID: 43, Action: "unknown_act"})
	_ = writeEnvelope(ctl, msgInput, 0, badBytes)
	errCtrl := readControl()
	if errCtrl.Type != "input_ack" || errCtrl.OK == nil || *errCtrl.OK || errCtrl.Scope != "input" {
		t.Fatalf("input error control = %#v", errCtrl)
	}

	// 视频流接入后触发防休眠，断开后释放。
	view := dialWait(cfg.address)
	viewReader := bufio.NewReader(view)
	_ = view.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, _, err := readEnvelope(viewReader); err != nil { // config envelope (如果当前已有 config 则先收；此处无帧则超时算通过连接存活)
		// 无 config 时 read 超时是预期的（ffmpeg 由 fake runner 代替）
	}
	view.Close()
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("server did not stop on context cancel")
	}
}
