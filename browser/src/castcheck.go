package main

import (
	"context"
	"encoding/json"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// cast_stats 是画面链路的只读自检：报告绑定会话、screencast 会话、订阅者数、
// 从 Chrome 收到的帧数与写给订阅者的帧数，以及当前画质档位与排障建议。
//
// 只读：不启停 screencast、不切换档位、不重置计数，诊断时可以直接调用。
func (s *service) toolCastStats(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
	b := s.currentBrowser()
	session := ""
	if b != nil {
		session = b.Session()
	}
	s.castMu.Lock()
	profile, spec := s.castStateLocked()
	received := s.castStatFrames
	bytes := s.castStatBytes
	castSession := s.castSession
	peers := len(s.castPeers)
	sent := s.castStatSent
	written := s.castStatWritten
	writtenBytes := s.castStatWrittenBytes
	acks := s.castStatAcks
	ackFailed := s.castStatAckFailed
	dropped := s.castStatDropped
	starved := s.castStatStarved
	ackRTT := s.castStatAckRTT
	ackRTTSamples := s.castStatAckRTTSamples
	s.castMu.Unlock()
	avgAckRTT := float64(0)
	if ackRTTSamples > 0 {
		avgAckRTT = float64(ackRTT) / float64(ackRTTSamples) / float64(time.Millisecond)
	}
	// hints 永远是数组（健康时为空数组而非 null），给 AI/调用方可直接执行的建议。
	hints := make([]string, 0, 3)
	if starved > 0 {
		hints = append(hints, "starved>0: subscriber stopped being fed frames; the window may be hidden or the tab frozen—make the view visible/active again")
	}
	if ackFailed > 0 {
		hints = append(hints, "ack_failed>0: screencast ack to Chrome failed; check the Chrome CDP connection (browser may have crashed or disconnected)")
	}
	droppedRatio := float64(0)
	if received > 0 {
		droppedRatio = float64(dropped) / float64(received)
	}
	if droppedRatio >= 0.2 || (ackRTTSamples > 0 && avgAckRTT >= 200) {
		hints = append(hints, "high frame drop or ack RTT: link/page is congested—switch to the saver profile via stream CONTROL {type:\"set_profile\", profile:\"saver\"}")
	}
	payload, _ := json.Marshal(map[string]any{
		"session": session, "castSession": castSession,
		"peers": peers, "framesReceived": received,
		"framesSent": sent, "framesWritten": written,
		"writtenBytes": writtenBytes, "bytes": bytes,
		"pageAcks": acks, "ackFailed": ackFailed,
		"dropped": dropped, "starved": starved,
		"ackRttMs": avgAckRTT, "ackRttSamples": ackRTTSamples,
		"profile": profile, "quality": spec.Quality,
		"max_width": spec.MaxWidth, "max_height": spec.MaxHeight,
		"avg_ack_rtt_ms": avgAckRTT, "hints": hints,
	})
	return textResult(json.RawMessage(payload)), nil, nil
}
