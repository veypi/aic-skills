package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var errInvalidTestSpec = errors.New("unexpected profile spec")

func TestCastProfilePresets(t *testing.T) {
	cases := []struct {
		name      string
		quality   int
		maxWidth  int
		maxHeight int
	}{
		{castProfileSaver, 40, 960, 540},
		{castProfileBalanced, 60, 1280, 720},
		{castProfileSharp, 85, 1920, 1080},
	}
	for _, tc := range cases {
		s := newService(launchOptions{})
		spec, err := s.setCastProfile(tc.name)
		if err != nil {
			t.Fatalf("setCastProfile(%q): %v", tc.name, err)
		}
		if spec.Quality != tc.quality || spec.MaxWidth != tc.maxWidth || spec.MaxHeight != tc.maxHeight {
			t.Fatalf("%s spec = %+v", tc.name, spec)
		}
		params := s.castProfileParams()
		if params["format"] != castFormatJPEG || params["quality"] != tc.quality ||
			params["maxWidth"] != tc.maxWidth || params["maxHeight"] != tc.maxHeight || params["everyNthFrame"] != 1 {
			t.Fatalf("%s startScreencast params = %v", tc.name, params)
		}
	}
	// 零值 service 默认均衡档（保持旧常量行为）。
	zero := &service{}
	if p := zero.castProfileParams(); p["quality"] != 60 || p["maxWidth"] != 1280 || p["maxHeight"] != 720 {
		t.Fatalf("zero service default params = %v", p)
	}
}

func TestCastProfileEnvOverrides(t *testing.T) {
	t.Setenv("BROWSER_CAST_PROFILE", "saver")
	t.Setenv("BROWSER_CAST_QUALITY", "55")
	t.Setenv("BROWSER_CAST_MAX_WIDTH", "1024")
	t.Setenv("BROWSER_CAST_MAX_HEIGHT", "600")
	s := newService(launchOptions{})
	s.castMu.Lock()
	name, spec := s.castStateLocked()
	s.castMu.Unlock()
	if name != castProfileSaver || spec.Quality != 55 || spec.MaxWidth != 1024 || spec.MaxHeight != 600 {
		t.Fatalf("env initial profile = %s %+v", name, spec)
	}

	// 默认档位 + 非法 env 回退。
	t.Setenv("BROWSER_CAST_PROFILE", "bogus")
	t.Setenv("BROWSER_CAST_QUALITY", "0")
	t.Setenv("BROWSER_CAST_MAX_WIDTH", "-5")
	t.Setenv("BROWSER_CAST_MAX_HEIGHT", "abc")
	s2 := newService(launchOptions{})
	s2.castMu.Lock()
	name2, spec2 := s2.castStateLocked()
	s2.castMu.Unlock()
	if name2 != castProfileBalanced || spec2 != castProfilePresets[castProfileBalanced] {
		t.Fatalf("invalid env should fall back to balanced: %s %+v", name2, spec2)
	}
}

func TestSetCastProfileRejectsInvalid(t *testing.T) {
	s := newService(launchOptions{})
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	peer := &browserStreamPeer{service: s, conn: left}
	s.castPeers = map[*browserStreamPeer]bool{peer: true}

	if _, err := s.setCastProfile("ultra"); err == nil || !strings.Contains(err.Error(), "ultra") {
		t.Fatalf("invalid profile error = %v", err)
	}
	s.castMu.Lock()
	name, _ := s.castStateLocked()
	s.castMu.Unlock()
	if name != castProfileBalanced {
		t.Fatalf("invalid profile mutated current profile to %s", name)
	}
	// 非法档位不应广播：右侧在短窗口内读不到任何数据。
	_ = right.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	if _, _, _, err := readEnvelope(right); err == nil {
		t.Fatal("invalid profile must not broadcast CONTROL")
	}
}

func TestSetCastProfileBroadcastsAndAppliesCDP(t *testing.T) {
	var mu sync.Mutex
	var calls []map[string]any
	var sessions []string

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var msg struct {
				ID     int64          `json:"id"`
				Method string         `json:"method"`
				Params map[string]any `json:"params"`
				Sess   string         `json:"sessionId"`
			}
			if err := json.Unmarshal(data, &msg); err != nil {
				continue
			}
			if msg.Method == "Page.startScreencast" {
				mu.Lock()
				calls = append(calls, msg.Params)
				sessions = append(sessions, msg.Sess)
				mu.Unlock()
			}
			out, _ := json.Marshal(map[string]any{"id": msg.ID, "result": map[string]any{}})
			_ = conn.WriteMessage(websocket.TextMessage, out)
		}
	}))
	defer srv.Close()

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	b := &Browser{conn: conn, pending: map[int64]chan cdpResponse{}, pendingSession: map[int64]string{}}
	go b.readLoop(conn, "")
	defer b.Close()

	s := newService(launchOptions{})
	s.browser = b
	s.castSession = "page-session-9"
	s.castRunning = true
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	peer := &browserStreamPeer{service: s, conn: left}
	s.castPeers = map[*browserStreamPeer]bool{peer: true}

	// net.Pipe 无缓冲：setCastProfile 广播会等订阅者读取，放到 goroutine 里执行，
	// 顺便验证调用方（比如 readInputs）确实不被 CDP 往返阻塞。
	done := make(chan error, 1)
	go func() {
		spec, err := s.setCastProfile("sharp")
		if err == nil && (spec.Quality != 85 || spec.MaxWidth != 1920 || spec.MaxHeight != 1080) {
			err = errInvalidTestSpec
		}
		done <- err
	}()

	// 订阅者收到 CONTROL {type:"profile", profile:"sharp"}。
	_ = right.SetReadDeadline(time.Now().Add(2 * time.Second))
	kind, _, raw, err := readEnvelope(right)
	if err != nil {
		t.Fatalf("read profile broadcast: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("setCastProfile: %v", err)
	}
	var ctrl browserStreamControl
	if err := json.Unmarshal(raw, &ctrl); err != nil || kind != msgControl {
		t.Fatalf("control envelope kind=%d err=%v raw=%s", kind, err, raw)
	}
	if ctrl.Type != "profile" || ctrl.Profile != "sharp" {
		t.Fatalf("unexpected profile control: %+v", ctrl)
	}

	// 异步 Page.startScreencast 应用新参数（不在调用方同步阻塞 CDP）。
	deadline := time.Now().Add(2 * time.Second)
	for {
		mu.Lock()
		n := len(calls)
		mu.Unlock()
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for async Page.startScreencast")
		}
		time.Sleep(10 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	if sessions[0] != "page-session-9" {
		t.Fatalf("startScreencast session = %q", sessions[0])
	}
	got := calls[0]
	if got["quality"] != float64(85) || got["maxWidth"] != float64(1920) || got["maxHeight"] != float64(1080) {
		t.Fatalf("async startScreencast params = %v", got)
	}
}

func TestReadLoopHandlesSetProfileControlWithoutDroppingStream(t *testing.T) {
	s := newService(launchOptions{})
	left, right := net.Pipe()
	defer right.Close()
	peer := &browserStreamPeer{
		service: s, conn: left, reader: bufio.NewReader(left),
		inputs: newBrowserInputQueue(), frames: make(chan castFrame, 1),
	}
	s.addPeer(peer)
	defer s.removePeer(peer)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- peer.readInputs(ctx) }()

	writeCtrl := func(payload string) {
		t.Helper()
		_ = right.SetWriteDeadline(time.Now().Add(2 * time.Second))
		if err := writeEnvelope(right, msgControl, 0, []byte(payload)); err != nil {
			t.Fatalf("write control %s: %v", payload, err)
		}
	}
	readCtrl := func() browserStreamControl {
		t.Helper()
		_ = right.SetReadDeadline(time.Now().Add(2 * time.Second))
		kind, _, raw, err := readEnvelope(right)
		if err != nil {
			t.Fatalf("read control reply: %v", err)
		}
		if kind != msgControl {
			t.Fatalf("reply kind = %d, want msgControl", kind)
		}
		var ctrl browserStreamControl
		if err := json.Unmarshal(raw, &ctrl); err != nil {
			t.Fatalf("unmarshal control %s: %v", raw, err)
		}
		return ctrl
	}

	// 1. 合法 set_profile：广播 profile + 回执 request_id，连接不断。
	writeCtrl(`{"type":"set_profile","profile":"sharp","id":42}`)
	if got := readCtrl(); got.Type != "profile" || got.Profile != "sharp" || got.RequestID != 0 {
		t.Fatalf("broadcast control = %+v", got)
	}
	if got := readCtrl(); got.Type != "profile" || got.Profile != "sharp" || got.RequestID != 42 {
		t.Fatalf("reply control = %+v", got)
	}
	s.castMu.Lock()
	name := s.castProfile
	s.castMu.Unlock()
	if name != castProfileSharp {
		t.Fatalf("profile after set_profile = %s", name)
	}

	// 2. 未知 CONTROL type：忽略，不拆流、不回包。
	writeCtrl(`{"type":"future_extension","x":1}`)

	// 3. 非法档位：只回 scope=input 错误（不广播 session 错误、不断流、不改档位）。
	writeCtrl(`{"type":"set_profile","profile":"ultra","id":43}`)
	bad := readCtrl()
	if bad.Type != "error" || bad.Scope != "input" || bad.Error == "" {
		t.Fatalf("invalid profile must reply scope=input error, got %+v", bad)
	}
	s.castMu.Lock()
	name = s.castProfile
	s.castMu.Unlock()
	if name != castProfileSharp {
		t.Fatalf("invalid set_profile changed profile to %s", name)
	}

	// 4. 流仍在工作：再切到 saver 成功，且随后能正常收 msgAck。
	writeCtrl(`{"type":"set_profile","profile":"saver","id":44}`)
	_ = readCtrl() // broadcast
	if got := readCtrl(); got.Type != "profile" || got.Profile != "saver" || got.RequestID != 44 {
		t.Fatalf("second reply control = %+v", got)
	}
	_ = right.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if err := writeEnvelope(right, msgAck, 123, nil); err != nil {
		t.Fatalf("stream stopped accepting envelopes after set_profile: %v", err)
	}
	// writeEnvelope 在 readInputs 读完字节后即返回，peerAcked 可能晚一拍执行。
	acked := false
	for i := 0; i < 50; i++ {
		if peer.lastAck.Load() != 0 {
			acked = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !acked {
		t.Fatal("peer was not marked acked after msgAck")
	}

	_ = right.Close()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("readInputs should return close error after conn closed")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("readInputs did not exit after conn closed")
	}
}

func TestToolCastStatsProfileFieldsAndHints(t *testing.T) {
	s := newService(launchOptions{})
	stats := func() map[string]any {
		t.Helper()
		res, _, err := s.toolCastStats(context.Background(), &mcp.CallToolRequest{}, struct{}{})
		if err != nil {
			t.Fatalf("toolCastStats: %v", err)
		}
		text := res.Content[0].(*mcp.TextContent).Text
		var out map[string]any
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatalf("unmarshal stats %s: %v", text, err)
		}
		return out
	}

	healthy := stats()
	if healthy["profile"] != "balanced" || healthy["quality"] != float64(60) ||
		healthy["max_width"] != float64(1280) || healthy["max_height"] != float64(720) {
		t.Fatalf("default profile fields missing: %v", healthy)
	}
	if _, ok := healthy["avg_ack_rtt_ms"]; !ok {
		t.Fatal("avg_ack_rtt_ms missing")
	}
	hints, ok := healthy["hints"].([]any)
	if !ok || hints == nil || len(hints) != 0 {
		t.Fatalf("healthy hints must be an empty array, got %T %v", healthy["hints"], healthy["hints"])
	}

	// 切到 sharp 后只读 stats 反映新档位，且自身不修改档位。
	if _, err := s.setCastProfile("sharp"); err != nil {
		t.Fatal(err)
	}
	s.castMu.Lock()
	s.castStatAckRTT = int64(300*time.Millisecond) * 4
	s.castStatAckRTTSamples = 4
	s.castMu.Unlock()
	sharp := stats()
	if sharp["profile"] != "sharp" || sharp["quality"] != float64(85) ||
		sharp["max_width"] != float64(1920) || sharp["max_height"] != float64(1080) {
		t.Fatalf("sharp profile fields wrong: %v", sharp)
	}
	if sharp["avg_ack_rtt_ms"].(float64) != 300 {
		t.Fatalf("avg_ack_rtt_ms = %v, want 300", sharp["avg_ack_rtt_ms"])
	}
	joined, _ := json.Marshal(sharp["hints"])
	if !strings.Contains(string(joined), "saver") {
		t.Fatalf("high ack RTT hint should suggest saver, got %s", joined)
	}

	// 丢弃帧占比高（dropped/received >= 20%）同样建议切 saver。
	s.castMu.Lock()
	s.castStatAckRTTSamples = 0
	s.castStatFrames = 100
	s.castStatDropped = 30
	s.castMu.Unlock()
	joined, _ = json.Marshal(stats()["hints"])
	if !strings.Contains(string(joined), "saver") {
		t.Fatalf("high drop ratio hint should suggest saver, got %s", joined)
	}

	s.castMu.Lock()
	s.castStatStarved = 2
	s.castStatAckFailed = 1
	s.castMu.Unlock()
	joined, _ = json.Marshal(stats()["hints"])
	for _, want := range []string{"hidden", "CDP"} {
		if !strings.Contains(string(joined), want) {
			t.Fatalf("hints %s missing %q", joined, want)
		}
	}
}
