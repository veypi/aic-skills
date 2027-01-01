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

// 包内缺 aic_cua 时绝不回退 PATH 上的 cua-driver 或 /Applications 应用。
func TestNoSystemFallbackWhenBundleMissing(t *testing.T) {
	dir := t.TempDir()
	fake := filepath.Join(dir, driverBinary())
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("AIC_CUA_DRIVER_PATH", "")
	t.Setenv("AIC_CUA_BUNDLE_DIR", "")
	// 测试可执行文件所在临时构建目录没有兄弟 aic_cua 目录（若环境异常存在则跳过）。
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pkgBundle := filepath.Clean(filepath.Join(filepath.Dir(exe), "..", "aic_cua"))
	if _, err := os.Stat(pkgBundle); err == nil {
		t.Skipf("test binary unexpectedly has sibling bundle %s", pkgBundle)
	}
	if got := resolveDriver(); got != "" {
		t.Fatalf("expected empty driver without package bundle, got %q (must not fall back to PATH/system app)", got)
	}
}
