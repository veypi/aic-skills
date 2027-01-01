package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// 多订阅者时每个订阅者的确认都要记账：先确认的那个把 pending 删了，
// 后确认的那个不能因此被当成僵尸（2026-10-30 实测：多开 tab 时后确认的
// 每帧被摘一次，页面反复断流、滚不动）。
func TestMultiPeerAckKeepsPeersAlive(t *testing.T) {
	s := &service{}
	first := &browserStreamPeer{service: s}
	second := &browserStreamPeer{service: s}
	s.castPeers = map[*browserStreamPeer]bool{first: true, second: true}
	s.castPending = map[uint64]*castPending{
		1: {acked: map[*browserStreamPeer]bool{}},
	}

	s.peerAcked(first, 1, true)
	s.peerAcked(second, 1, true)

	if second.lastAck.Load() == 0 {
		t.Fatal("后确认的订阅者没有记账：会被误判成僵尸")
	}
	if second.notAckingFor(castPeerIdleTimeout) {
		t.Fatal("后确认的订阅者被误判成僵尸")
	}
}

// 不确认的订阅者停止喂帧，但不断连。
//
// 断连是重手段：页面只是暂时画不出来（窗口不可见、解码卡住）时断流，用户
// 看到的是画面闪断 + 报错（Byte stream disconnected）。
func TestNotAckingPeerStarvedNotDropped(t *testing.T) {
	s := &service{}
	peer := &browserStreamPeer{service: s}
	left, right := net.Pipe()
	peer.conn = left
	defer right.Close()
	s.castPeers = map[*browserStreamPeer]bool{peer: true}

	peer.markFitted() // 刚给过它帧
	peer.lastAck.Store(time.Now().Add(-2 * castPeerIdleTimeout).UnixNano())

	s.starveIdlePeers()
	if s.castStatStarved != 1 {
		t.Fatalf("starved = %d, want 1", s.castStatStarved)
	}
	if !peer.starved.Load() {
		t.Fatal("不确认的订阅者没有被标记为饥饿")
	}
	// 连接必须还在：断连就是「画面闪断 + 报错」。
	peer.conn.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	if _, err := peer.conn.Read(make([]byte, 1)); err == nil {
		t.Fatal("饥饿的订阅者被断连了")
	} else if !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("饥饿的订阅者被断连了：%v", err)
	}
	s.starveIdlePeers() // 同一个订阅者只记一次
	if s.castStatStarved != 1 {
		t.Fatalf("重复标记后 starved = %d, want 1", s.castStatStarved)
	}

	// 正常确认的订阅者不能被饥饿。
	peer.lastAck.Store(time.Now().UnixNano())
	peer.starved.Store(false)
	s.starveIdlePeers()
	if s.castStatStarved != 1 {
		t.Fatalf("正常订阅者被饥饿了：starved = %d, want 1", s.castStatStarved)
	}
}

// 页面补一个确认就恢复喂帧：饥饿只是降速，不是断连。
func TestStarvedPeerResumesOnAck(t *testing.T) {
	s := &service{}
	peer := &browserStreamPeer{service: s}
	s.castPeers = map[*browserStreamPeer]bool{peer: true}
	peer.starved.Store(true)

	s.peerAcked(peer, 1, true)

	if peer.starved.Load() {
		t.Fatal("页面确认后仍然饥饿：画面不会恢复")
	}
}

// startFakeCastCDP 起一个最小假 CDP WebSocket 服务，fn 处理请求并决定响应与记录。
func startFakeCastCDP(t *testing.T, onMethod func(method string, reply func(error))) (*Browser, *[]string, *sync.Mutex) {
	t.Helper()
	var mu sync.Mutex
	var methods []string
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var writeMu sync.Mutex
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var msg struct {
				ID     int64  `json:"id"`
				Method string `json:"method"`
			}
			if err := json.Unmarshal(data, &msg); err != nil {
				continue
			}
			mu.Lock()
			methods = append(methods, msg.Method)
			mu.Unlock()
			writeResult := func(callErr error) {
				resp := map[string]any{"id": msg.ID}
				if callErr != nil {
					resp["error"] = map[string]any{"code": -32000, "message": callErr.Error()}
				} else {
					resp["result"] = map[string]any{}
				}
				out, _ := json.Marshal(resp)
				writeMu.Lock()
				_ = conn.WriteMessage(websocket.TextMessage, out)
				writeMu.Unlock()
			}
			onMethod(msg.Method, writeResult)
		}
	}))
	t.Cleanup(srv.Close)

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	b := &Browser{conn: conn, pending: map[int64]chan cdpResponse{}, pendingSession: map[int64]string{}}
	go b.readLoop(conn, "")
	t.Cleanup(func() { _ = b.Close() })
	return b, &methods, &mu
}

// 回归：最后一个订阅者断开并卡在慢 stopScreencast 上时新 peer 接入，
// 必须串行成「先 stop 完成、再 start」，不能在旧状态未清时跳过 start。
func TestRemovePeerAndSwitchCastSerialized(t *testing.T) {
	stopReceived := make(chan struct{}, 1)
	b, methods, mu := startFakeCastCDP(t, func(method string, reply func(error)) {
		switch method {
		case "Page.stopScreencast":
			stopReceived <- struct{}{}
			// 服务端延迟回包：模拟 removePeer 阻塞在 stopCast 中的窗口。
			go func() {
				time.Sleep(150 * time.Millisecond)
				reply(nil)
			}()
		default:
			reply(nil)
		}
	})
	s := newService(launchOptions{})
	s.browser = b
	p1 := &browserStreamPeer{service: s}
	s.castPeers = map[*browserStreamPeer]bool{p1: true}
	s.castSession = "sess-1"
	s.castRunning = true

	removeDone := make(chan struct{})
	go func() {
		s.removePeer(p1)
		close(removeDone)
	}()
	select {
	case <-stopReceived:
	case <-time.After(2 * time.Second):
		t.Fatal("stopScreencast was not sent")
	}

	// stop 尚未返回时，新 peer 接入并调用 switchCast（同 session）。
	p2 := &browserStreamPeer{service: s}
	s.addPeer(p2)
	switchDone := make(chan struct{})
	go func() {
		s.switchCast(context.Background(), b, "sess-1")
		close(switchDone)
	}()
	<-removeDone
	select {
	case <-switchDone:
	case <-time.After(2 * time.Second):
		t.Fatal("switchCast did not finish after stopScreencast")
	}

	mu.Lock()
	got := append([]string(nil), (*methods)...)
	mu.Unlock()
	var castOps []string
	for _, m := range got {
		if m == "Page.stopScreencast" || m == "Page.startScreencast" {
			castOps = append(castOps, m)
		}
	}
	if len(castOps) != 2 || castOps[0] != "Page.stopScreencast" || castOps[1] != "Page.startScreencast" {
		t.Fatalf("cast CDP sequence = %v, want [Page.stopScreencast Page.startScreencast]", castOps)
	}
	s.castMu.Lock()
	defer s.castMu.Unlock()
	if !s.castRunning || s.castSession != "sess-1" {
		t.Fatalf("cast state after switch = session:%q running:%v", s.castSession, s.castRunning)
	}
}

// 回归：startScreencast 失败后 castRunning 必须为 false，
// 同一 session 再次 switchCast 必须重试 startCast，不能被 session 相等挡住。
func TestSwitchCastRetriesAfterFailedStart(t *testing.T) {
	attempts := 0
	var mu sync.Mutex
	b, _, _ := startFakeCastCDP(t, func(method string, reply func(error)) {
		if method == "Page.startScreencast" {
			mu.Lock()
			attempts++
			cur := attempts
			mu.Unlock()
			if cur == 1 {
				reply(errors.New("screencast start boom"))
				return
			}
		}
		reply(nil)
	})
	s := newService(launchOptions{})
	s.browser = b
	s.castSession = "sess-1"

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	s.switchCast(ctx, b, "sess-1")
	s.castMu.Lock()
	if s.castRunning {
		t.Fatal("failed startScreencast must not mark castRunning=true")
	}
	s.castMu.Unlock()

	s.switchCast(ctx, b, "sess-1")
	mu.Lock()
	defer mu.Unlock()
	if attempts != 2 {
		t.Fatalf("startScreencast attempts = %d, want 2 (retry on same session)", attempts)
	}
	s.castMu.Lock()
	if !s.castRunning {
		t.Fatal("successful retry must mark castRunning=true")
	}
	s.castMu.Unlock()
}

// startCast 仅在 headless 且 activate=true（切到另一个 target）时先激活再 startScreencast；
// 同 target 重起流（activate=false）或非 headless（可见窗口）均不激活。
func TestStartCastActivatesOnlyOnHeadlessTargetSwitch(t *testing.T) {
	b, methods, mu := startFakeCastCDP(t, func(_ string, reply func(error)) { reply(nil) })
	b.rememberTargetSession("target-abc", "sess-1")

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	call := func(opts launchOptions, activate bool) []string {
		s := newService(opts)
		if err := s.startCast(ctx, b, "sess-1", activate); err != nil {
			t.Fatal(err)
		}
		mu.Lock()
		defer mu.Unlock()
		got := append([]string(nil), (*methods)...)
		*methods = nil
		return got
	}

	got := call(launchOptions{Headless: true}, true)
	if len(got) != 2 || got[0] != "Target.activateTarget" || got[1] != "Page.startScreencast" {
		t.Fatalf("headless switch startCast methods = %v, want [Target.activateTarget Page.startScreencast]", got)
	}
	if got = call(launchOptions{Headless: true}, false); len(got) != 1 || got[0] != "Page.startScreencast" {
		t.Fatalf("headless same-target restart methods = %v, want only Page.startScreencast", got)
	}
	if got = call(launchOptions{Headless: false}, true); len(got) != 1 || got[0] != "Page.startScreencast" {
		t.Fatalf("visible startCast methods = %v, want only Page.startScreencast", got)
	}
}
