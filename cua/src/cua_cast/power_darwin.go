//go:build darwin

package main

import (
	"log"
	"os/exec"
	"sync"
)

type darwinPowerKeeper struct {
	enabled bool
	mu      sync.Mutex
	active  bool
	cmd     *exec.Cmd
}

func newPowerKeeper(enabled bool) powerKeeper {
	if !enabled {
		return noopPowerKeeper{}
	}
	return &darwinPowerKeeper{enabled: true}
}

func (k *darwinPowerKeeper) setActive(active bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if active == k.active {
		return
	}
	if active {
		// -u 立即唤醒暗屏，常驻 -dims 防止显示器/系统空闲睡眠。
		_ = exec.Command("/usr/bin/caffeinate", "-u", "-t", "1").Run()
		cmd := exec.Command("/usr/bin/caffeinate", "-dims")
		if err := cmd.Start(); err != nil {
			log.Printf("cua_cast keep-awake caffeinate failed: %v", err)
			return
		}
		k.cmd = cmd
		k.active = true
		return
	}
	if k.cmd != nil {
		_ = k.cmd.Process.Kill()
		_, _ = k.cmd.Process.Wait()
		k.cmd = nil
	}
	k.active = false
}
