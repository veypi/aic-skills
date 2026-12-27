//go:build windows

package main

import (
	"fmt"
	"log"
	"runtime"
	"sync"
	"syscall"
)

type windowsPowerKeeper struct {
	enabled bool
	mu      sync.Mutex
	active  bool
	stop    func()
}

func newPowerKeeper(enabled bool) powerKeeper {
	if !enabled {
		return noopPowerKeeper{}
	}
	return &windowsPowerKeeper{enabled: true}
}

func (k *windowsPowerKeeper) setActive(active bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if active == k.active {
		return
	}
	if active {
		stop, err := startWindowsExecutionState()
		if err != nil {
			log.Printf("cua_cast keep-awake failed: %v", err)
			return
		}
		k.stop = stop
		k.active = true
		return
	}
	if k.stop != nil {
		k.stop()
		k.stop = nil
	}
	k.active = false
}

const (
	esContinuous      = 0x80000000
	esSystemRequired  = 0x00000001
	esDisplayRequired = 0x00000002
)

var setThreadExecutionStateProc = syscall.NewLazyDLL("kernel32.dll").NewProc("SetThreadExecutionState")

func startWindowsExecutionState() (func(), error) {
	stopCh := make(chan struct{})
	doneCh := make(chan struct{})
	readyCh := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		defer close(doneCh)
		r, _, _ := setThreadExecutionStateProc.Call(esContinuous | esSystemRequired | esDisplayRequired)
		if r == 0 {
			readyCh <- fmt.Errorf("SetThreadExecutionState returned 0")
			return
		}
		readyCh <- nil
		<-stopCh
		_, _, _ = setThreadExecutionStateProc.Call(esContinuous)
	}()
	if err := <-readyCh; err != nil {
		<-doneCh
		return nil, err
	}
	return func() {
		close(stopCh)
		<-doneCh
	}, nil
}
