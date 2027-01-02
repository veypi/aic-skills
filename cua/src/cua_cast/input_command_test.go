package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// 无 socket、无发现文件、无显式 env 时，resolveMCPCommand 绝不返回全局 PATH 上的 cua/cua-driver。
func TestResolveMCPCommandUsesOnlyOwnPackage(t *testing.T) {
	dir := t.TempDir()
	fake := dir + string(os.PathSeparator) + "cua"
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("CUA_DAEMON_SOCKET", "")
	t.Setenv("CUA_DAEMON_DISCOVERY", dir+"/nonexistent-daemon.json")
	t.Setenv("CUA_LAUNCHER_PATH", "")

	cmds := resolveMCPCommand()
	for _, arg := range cmds {
		if arg == fake {
			t.Fatalf("resolveMCPCommand fell back to PATH fake launcher: %v", cmds)
		}
	}
}

func TestResolveMCPCommandUsesConfiguredBundleDir(t *testing.T) {
	name := "cua-driver"
	if runtime.GOOS == "windows" {
		name = "cua-driver.exe"
	}
	bundle := t.TempDir()
	driver := filepath.Join(bundle, name)
	if err := os.WriteFile(driver, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AIC_CUA_BUNDLE_DIR", bundle)
	t.Setenv("AIC_CUA_DRIVER_PATH", "")
	t.Setenv("CUA_DAEMON_SOCKET", "/tmp/cua-test.sock")

	cmds := resolveMCPCommand()
	want := []string{driver, "mcp", "--embedded", "--socket", "/tmp/cua-test.sock"}
	if len(cmds) != len(want) {
		t.Fatalf("resolveMCPCommand = %v, want %v", cmds, want)
	}
	for i := range want {
		if cmds[i] != want[i] {
			t.Fatalf("resolveMCPCommand = %v, want %v", cmds, want)
		}
	}

	// bundle 目录下缺驱动时不得返回不存在的驱动路径，也不得回退系统 PATH。
	t.Setenv("AIC_CUA_BUNDLE_DIR", t.TempDir())
	t.Setenv("CUA_DAEMON_DISCOVERY", filepath.Join(t.TempDir(), "missing.json"))
	t.Setenv("CUA_LAUNCHER_PATH", "")
	for _, arg := range resolveMCPCommand() {
		if filepath.Base(arg) == name {
			t.Fatalf("missing bundled driver must not be used: %v", resolveMCPCommand())
		}
	}
}
