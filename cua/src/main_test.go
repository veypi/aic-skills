package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// 显式路径优先于一切解析。
func TestResolveDriverFromEnv(t *testing.T) {
	t.Setenv("AIC_CUA_DRIVER_PATH", "/opt/cua/cua-driver")
	if got := resolveDriver(); got != "/opt/cua/cua-driver" {
		t.Fatalf("driver = %q", got)
	}
}

// 发行物目录按平台布局拼接。
func TestResolveDriverFromBundle(t *testing.T) {
	t.Setenv("AIC_CUA_DRIVER_PATH", "")
	root := t.TempDir()
	t.Setenv("AIC_CUA_BUNDLE_DIR", root)
	want := filepath.Join(root, filepath.FromSlash(driverBinary()))
	if got := resolveDriver(); got != want {
		t.Fatalf("driver = %q, want %q", got, want)
	}
}

func TestEmbeddedModeOnlyForBundle(t *testing.T) {
	root := t.TempDir()
	t.Setenv("AIC_CUA_BUNDLE_DIR", root)
	t.Setenv("AIC_CUA_DRIVER_PATH", "/opt/cua/cua-driver")
	if embeddedMode() {
		t.Fatal("an explicit CLI driver path must stay standalone")
	}
	t.Setenv("AIC_CUA_DRIVER_PATH", "")
	if !embeddedMode() {
		t.Fatal("the packaged binary must use embedded mode")
	}
}

func TestDaemonDiscoveryWriteAndGenerationSafeCleanup(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "daemon.json")
	t.Setenv("CUA_DAEMON_DISCOVERY", path)
	cleanup, err := writeDaemonDiscovery("/tmp/test-cua.sock", "/opt/cua-driver")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var record daemonDiscovery
	if err := json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	if record.Socket != "/tmp/test-cua.sock" || record.Driver != "/opt/cua-driver" || !record.Embedded || record.PID != os.Getpid() {
		t.Fatalf("discovery record = %#v", record)
	}
	// 文件已被新一代实例覆盖时，旧实例的 cleanup 不能删除它。
	if err := os.WriteFile(path, []byte(`{"pid":999999,"socket":"new"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cleanup()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("old cleanup removed newer discovery: %v", err)
	}
	// 恢复本代内容后 cleanup 正常删除。
	cleanup2, err := writeDaemonDiscovery("/tmp/test-cua-2.sock", "/opt/cua-driver")
	if err != nil {
		t.Fatal(err)
	}
	cleanup2()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected discovery removed, stat err = %v", err)
	}
}

func TestDriverBinaryIsNotEmpty(t *testing.T) {
	if driverBinary() == "" {
		t.Fatal("driver binary must be defined for this platform")
	}
}
