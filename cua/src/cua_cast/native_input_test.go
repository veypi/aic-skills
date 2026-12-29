package main

import (
	"context"
	"encoding/json"
	"testing"
)

type fakeNativeInput struct {
	events   []inputEvent
	released int
}

func (f *fakeNativeInput) handle(ev inputEvent, _ string, _, _ int) (bool, error) {
	f.events = append(f.events, ev)
	return true, nil
}

func (f *fakeNativeInput) releaseAll() { f.released++ }

func TestNativeInputBypassesMCPAndAllowsNonPrimaryCoordinates(t *testing.T) {
	server := newStreamServer(config{displayID: "4"}, nil)
	caller := &fakeToolCaller{}
	server.input = newInputDispatcher(caller)
	server.captureID = 3
	server.currentConfig = streamConfig{sourceWidth: 3840, sourceHeight: 2560}
	server.input.stateFn = func() (string, int, int) { return "4", 3840, 2560 }

	// MCP 回退模式下非主屏坐标点击仍被保护拦截。
	if err := server.validateInput(inputEvent{Action: "mouse_down", X: 10, Y: 10, DisplayID: "4", CaptureID: 3}); err == nil {
		t.Fatal("MCP fallback must keep non-primary pointer guard")
	}

	native := &fakeNativeInput{}
	server.input.native = native
	if !server.nativeInputEnabled() {
		t.Fatal("nativeInputEnabled should be true")
	}
	if ctrl := server.settingsControl(); !ctrl.NativeInput {
		t.Fatal("settingsControl must advertise native_input=true")
	}
	for _, ev := range []inputEvent{
		{Action: "mouse_down", X: 100, Y: 50, DisplayID: "4", CaptureID: 3},
		{Action: "mouse_up", X: 100, Y: 50, DisplayID: "4", CaptureID: 3},
		{Action: "key_down", Code: "KeyA", Key: "a"},
		{Action: "release_input"},
	} {
		if err := server.validateInput(ev); err != nil {
			t.Fatalf("validateInput(%s) with native input failed: %v", ev.Action, err)
		}
		if err := server.input.execute(context.Background(), ev, ""); err != nil {
			t.Fatalf("native execute failed: %v", err)
		}
	}
	if len(caller.calls) != 0 {
		t.Fatalf("MCP tool caller must not be used when native input handles actions, got %d", len(caller.calls))
	}
	if len(native.events) != 4 {
		t.Fatalf("native received %d events, want 4", len(native.events))
	}
	server.input.releaseAll()
	if native.released != 1 {
		t.Fatalf("releaseAll not forwarded, got %d", native.released)
	}
}

type schemaFilterCaller struct {
	fakeToolCaller
	schemas map[string]map[string]bool
}

func (c *schemaFilterCaller) toolSchemas(context.Context) (map[string]map[string]bool, error) {
	return c.schemas, nil
}

func TestMCPFallbackFiltersArgsByDriverSchema(t *testing.T) {
	props := func(keys ...string) map[string]bool {
		m := make(map[string]bool, len(keys))
		for _, k := range keys {
			m[k] = true
		}
		return m
	}
	caller := &schemaFilterCaller{schemas: map[string]map[string]bool{
		// 模拟精简 schema：不支持的 post_action_wait / delivery_mode 应被过滤。
		"hover":     props("x", "y", "target"),
		"click":     props("x", "y", "button", "count", "target", "delivery_mode"),
		"type_text": props("text", "target", "delivery_mode"),
		"press_key": props("key", "modifiers", "target", "delivery_mode"),
	}}
	d := newInputDispatcher(caller)
	for _, ev := range []inputEvent{
		{Action: "move", X: 5, Y: 6},
		{Action: "click", X: 5, Y: 6, Button: "left", Count: 1},
		{Action: "type_text", Text: "hi"},
		{Action: "hotkey", Keys: []string{"ctrl", "c"}},
		{Action: "release_input"},
	} {
		if err := d.execute(context.Background(), ev, ""); err != nil {
			t.Fatalf("execute(%s): %v", ev.Action, err)
		}
	}
	if len(caller.calls) != 4 {
		t.Fatalf("expected 4 MCP calls (release_input is local no-op), got %d", len(caller.calls))
	}
	for _, call := range caller.calls {
		if _, ok := call.args["post_action_wait"]; ok {
			t.Fatalf("%s kept post_action_wait unsupported by driver schema: %#v", call.name, call.args)
		}
	}
	if caller.calls[0].name != "hover" {
		t.Fatalf("move fallback tool = %s, want hover", caller.calls[0].name)
	}
	if _, ok := caller.calls[0].args["delivery_mode"]; ok {
		t.Fatalf("hover kept delivery_mode unsupported by schema: %#v", caller.calls[0].args)
	}
	if caller.calls[3].name != "press_key" || caller.calls[3].args["key"] != "c" {
		t.Fatalf("hotkey fallback call = %#v, want press_key key=c", caller.calls[3])
	}

	// native_input=false 必须显式出现在 JSON 中（omitempty 会让 Windows 省略 false）。
	b, err := json.Marshal(streamControl{Type: "settings", NativeInput: false})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	if v, exists := m["native_input"]; !exists || v != false {
		t.Fatalf("native_input must be serialized as explicit false: %s", string(b))
	}
}
