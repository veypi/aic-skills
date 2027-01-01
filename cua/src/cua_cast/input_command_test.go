package main

import (
	"os"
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
