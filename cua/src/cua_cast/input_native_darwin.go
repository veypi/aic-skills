//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -mmacosx-version-min=12.3
#cgo LDFLAGS: -framework CoreGraphics -framework CoreFoundation -framework ApplicationServices
#include <stdlib.h>
#include "native_input.h"
*/
import "C"

import (
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unsafe"
)

type darwinNativeInput struct {
	mu       sync.Mutex
	keyCache map[string]int
}

func newNativeInput() nativeInputBackend {
	// Never inject real HID events during go test runs unless explicitly requested.
	if strings.HasSuffix(os.Args[0], ".test") && os.Getenv("CUA_CAST_NATIVE_INPUT") != "1" {
		return nil
	}
	if os.Getenv("CUA_CAST_NATIVE_INPUT") == "0" {
		return nil
	}
	n := &darwinNativeInput{keyCache: make(map[string]int, 128)}
	if C.cua_native_input_trusted() == 0 {
		log.Printf("cua_cast: native input enabled, but AXIsProcessTrusted=false (Accessibility grant required)")
	} else {
		log.Printf("cua_cast: native CGEvent direct input enabled")
	}
	return n
}

func (n *darwinNativeInput) keycode(code, key string) C.int {
	cacheKey := code + "\x00" + key
	if kc, ok := n.keyCache[cacheKey]; ok {
		return C.int(kc)
	}
	cCode := C.CString(code)
	cKey := C.CString(key)
	kc := C.cua_keycode_for(cCode, cKey)
	C.free(unsafe.Pointer(cCode))
	C.free(unsafe.Pointer(cKey))
	n.keyCache[cacheKey] = int(kc)
	return kc
}

func modsBits(mods []string) C.uint64_t {
	var bits uint64
	for _, m := range mods {
		switch strings.ToLower(m) {
		case "shift":
			bits |= 1
		case "ctrl", "control":
			bits |= 2
		case "alt", "option":
			bits |= 4
		case "cmd", "command", "meta", "win":
			bits |= 8
		case "fn":
			bits |= 16
		case "capslock":
			bits |= 32
		}
	}
	return C.uint64_t(bits)
}

func cgButtonIndex(button string) C.int {
	switch button {
	case "right":
		return 1
	case "middle", "center":
		return 2
	default:
		return 0
	}
}

func parseDisplayID(displayID string) uint32 {
	id, err := strconv.ParseUint(displayID, 10, 32)
	if err != nil {
		return 0
	}
	return uint32(id)
}

func (n *darwinNativeInput) point(displayID string, srcW, srcH int, x, y float64) (C.double, C.double, error) {
	var gx, gy C.double
	ok := C.cua_display_point(C.uint32_t(parseDisplayID(displayID)), C.int(srcW), C.int(srcH),
		C.double(x), C.double(y), &gx, &gy)
	if ok == 0 {
		return 0, 0, fmt.Errorf("cannot map coordinates for display %q", displayID)
	}
	return gx, gy, nil
}

func (n *darwinNativeInput) handle(ev inputEvent, displayID string, srcW, srcH int) (bool, error) {
	n.mu.Lock()
	defer n.mu.Unlock()

	m := modsBits(ev.Modifiers)
	dispID := ev.DisplayID
	if dispID == "" {
		dispID = displayID
	}

	switch ev.Action {
	case "move":
		gx, gy, err := n.point(dispID, srcW, srcH, ev.X, ev.Y)
		if err != nil {
			return true, err
		}
		C.cua_mouse(0, gx, gy, 0, 0, m)
		return true, nil

	case "mouse_down", "mouse_up":
		gx, gy, err := n.point(dispID, srcW, srcH, ev.X, ev.Y)
		if err != nil {
			return true, err
		}
		b := cgButtonIndex(ev.Button)
		if ev.Action == "mouse_down" {
			C.cua_mouse(1, gx, gy, b, C.int(ev.Count), m)
		} else {
			C.cua_mouse(2, gx, gy, b, 0, m)
		}
		return true, nil

	case "click", "double_click":
		gx, gy, err := n.point(dispID, srcW, srcH, ev.X, ev.Y)
		if err != nil {
			return true, err
		}
		b := cgButtonIndex(ev.Button)
		if ev.Action == "double_click" {
			C.cua_mouse(1, gx, gy, b, 1, m)
			C.cua_mouse(2, gx, gy, b, 0, m)
			time.Sleep(8 * time.Millisecond)
			C.cua_mouse(1, gx, gy, b, 2, m)
			C.cua_mouse(2, gx, gy, b, 0, m)
			return true, nil
		}
		// Single click relies on C-side 0.48s click-count tracking for double clicks.
		C.cua_mouse(1, gx, gy, b, 0, m)
		C.cua_mouse(2, gx, gy, b, 0, m)
		return true, nil

	case "drag":
		fx, fy, err := n.point(dispID, srcW, srcH, ev.FromX, ev.FromY)
		if err != nil {
			return true, err
		}
		tx, ty, err := n.point(dispID, srcW, srcH, ev.ToX, ev.ToY)
		if err != nil {
			return true, err
		}
		b := cgButtonIndex(ev.Button)
		C.cua_mouse(0, fx, fy, 0, 0, m)
		C.cua_mouse(1, fx, fy, b, 0, m)
		steps := 10
		dur := ev.DurationMS
		if dur <= 0 {
			dur = 150
		}
		stepSleep := time.Duration(dur/steps) * time.Millisecond
		for i := 1; i <= steps; i++ {
			px := float64(fx) + (float64(tx)-float64(fx))*float64(i)/float64(steps)
			py := float64(fy) + (float64(ty)-float64(fy))*float64(i)/float64(steps)
			C.cua_mouse(0, C.double(px), C.double(py), b, 0, m)
			time.Sleep(stepSleep)
		}
		C.cua_mouse(2, tx, ty, b, 0, m)
		return true, nil

	case "scroll":
		dx, dy := ev.DeltaX, ev.DeltaY
		if dx == 0 && dy == 0 {
			amount := ev.Amount
			if amount < 1 {
				amount = 1
			}
			pixels := float64(amount * 40)
			switch ev.Direction {
			case "up":
				dy = -pixels
			case "down":
				dy = pixels
			case "left":
				dx = -pixels
			case "right":
				dx = pixels
			}
		}
		if ev.X != 0 || ev.Y != 0 {
			if gx, gy, err := n.point(dispID, srcW, srcH, ev.X, ev.Y); err == nil {
				C.cua_mouse(0, gx, gy, 0, 0, m)
			}
		}
		C.cua_scroll(C.double(dx), C.double(dy), 1, m)
		return true, nil

	case "key_down", "key_up":
		kc := n.keycode(ev.Code, ev.Key)
		if kc < 0 {
			if ev.Action == "key_down" && ev.Key != "" {
				n.postText(ev.Key)
				return true, nil
			}
			return true, fmt.Errorf("unsupported key code=%q key=%q", ev.Code, ev.Key)
		}
		if ev.Action == "key_down" {
			rep := 0
			if ev.Repeat {
				rep = 1
			}
			C.cua_key(kc, 1, C.int(rep), m)
		} else {
			C.cua_key(kc, 0, 0, m)
		}
		return true, nil

	case "press_key":
		kc := n.keycode("", ev.Key)
		if kc < 0 {
			if ev.Key != "" {
				n.postText(ev.Key)
				return true, nil
			}
			return true, fmt.Errorf("empty press_key")
		}
		C.cua_key(kc, 1, 0, m)
		C.cua_key(kc, 0, 0, m)
		return true, nil

	case "hotkey":
		if len(ev.Keys) == 0 {
			return true, fmt.Errorf("empty hotkey keys")
		}
		mods := make([]C.int, 0, len(ev.Keys)-1)
		for _, k := range ev.Keys[:len(ev.Keys)-1] {
			kc := n.keycode("", k)
			if kc >= 0 {
				mods = append(mods, kc)
				C.cua_key(kc, 1, 0, m)
			}
		}
		last := n.keycode("", ev.Keys[len(ev.Keys)-1])
		if last >= 0 {
			C.cua_key(last, 1, 0, m)
			C.cua_key(last, 0, 0, m)
		}
		for i := len(mods) - 1; i >= 0; i-- {
			C.cua_key(mods[i], 0, 0, m)
		}
		return true, nil

	case "type_text":
		if ev.Text != "" {
			n.postText(ev.Text)
		}
		return true, nil

	case "release_input":
		C.cua_release_all()
		return true, nil
	}
	return false, nil
}

func (n *darwinNativeInput) postText(text string) {
	cText := C.CString(text)
	C.cua_text(cText)
	C.free(unsafe.Pointer(cText))
}

func (n *darwinNativeInput) releaseAll() {
	n.mu.Lock()
	defer n.mu.Unlock()
	C.cua_release_all()
}
