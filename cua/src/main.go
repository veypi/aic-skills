// Command cua 启动官方 cua-driver 的 MCP 服务。
//
// 这个包只是官方 CuaDriver 的预装启动器：可执行文件的解析规则全部在本包内，
// pod 不需要知道 cua 是什么（统一 commands 机制按 manifest 拉起本程序）。
//
// 解析顺序严格限定本包：显式 AIC_CUA_DRIVER_PATH（owner 显式配置）→ 本包发行物目录
// （AIC_CUA_BUNDLE_DIR 或 <包根>/aic_cua/）。绝不回退系统 PATH 或 /Applications 应用；
// 缺包内驱动直接报错退出。包内纯二进制使用 embedded 模式；显式 AIC_CUA_DRIVER_PATH 保持 standalone。
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

// hostBundleID 是宿主桌面版的 bundle id：embedded 模式的 macOS TCC 授权归它。
const hostBundleID = "com.ivec.ai"

// driverBinary 是发行物内 cua-driver 的相对路径（按平台，纯二进制）。
func driverBinary() string {
	if runtime.GOOS == "windows" {
		return "cua-driver.exe"
	}
	return "cua-driver"
}

// bundleRoot 找发行物目录：env 优先，否则看包根有没有 aic_cua/ 目录
// （本程序是 <pkg>/bin/cua，发行物在 <pkg>/aic_cua/）。
func bundleRoot() string {
	if v := os.Getenv("AIC_CUA_BUNDLE_DIR"); v != "" {
		return v
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(exe), "..", "aic_cua"))
	if st, err := os.Stat(root); err == nil && st.IsDir() {
		return root
	}
	return ""
}

// resolveDriver 只定位本包自带或 owner 显式指定的 cua-driver；找不到返回 ""（不静默回退系统程序）。
func resolveDriver() string {
	if v := os.Getenv("AIC_CUA_DRIVER_PATH"); v != "" {
		return v
	}
	if root := bundleRoot(); root != "" {
		return filepath.Join(root, driverBinary())
	}
	return ""
}

// expectedDriverPath 仅用于报错信息里告诉用户期望的包内位置。
func expectedDriverPath() string {
	exe, err := os.Executable()
	if err != nil {
		return driverBinary()
	}
	return filepath.Clean(filepath.Join(filepath.Dir(exe), "..", "aic_cua", driverBinary()))
}

// embeddedMode 只有随 MyGo 包释放的纯二进制使用 embedded；CLI 的显式路径、PATH
// 与系统 CuaDriver.app 保持 standalone，不把桌面宿主身份错套到终端进程。
func embeddedMode() bool {
	return os.Getenv("AIC_CUA_DRIVER_PATH") == "" && bundleRoot() != ""
}

// daemonDiscovery 是写给同包 cua_cast 的本地输入派发端点记录：cua_cast 据此
// 用官方 mcp 客户端直连同一个 daemon socket，不用每次点击都走一遍平台 exec。
type daemonDiscovery struct {
	PID      int    `json:"pid"`
	Socket   string `json:"socket"`
	Driver   string `json:"driver"`
	Embedded bool   `json:"embedded"`
}

func daemonDiscoveryPath() string {
	if path := os.Getenv("CUA_DAEMON_DISCOVERY"); path != "" {
		return path
	}
	dir, err := os.UserCacheDir()
	if err != nil || dir == "" {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "aic-cua", "daemon.json")
}

// writeDaemonDiscovery 原子写入端点并返回清理函数；清理时只删自己这一代，
// 避免旧实例退出时误删后来启动的新实例记录。
func writeDaemonDiscovery(socket, driver string) (func(), error) {
	path := daemonDiscoveryPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	record := daemonDiscovery{PID: os.Getpid(), Socket: socket, Driver: driver, Embedded: true}
	data, err := json.Marshal(record)
	if err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".daemon-*.json")
	if err != nil {
		return nil, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return nil, err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return nil, err
	}
	if err := tmp.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return nil, err
	}
	return func() {
		raw, err := os.ReadFile(path)
		if err != nil {
			return
		}
		var current daemonDiscovery
		if json.Unmarshal(raw, &current) == nil && current.PID == record.PID {
			_ = os.Remove(path)
		}
	}, nil
}

// socketPath 返回本启动器实例的私有 daemon socket（带 pid，多实例不冲突）：
// unix 为 socket 文件，Windows 为 named pipe。
func socketPath() string {
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`\\.\pipe\aic_cua-%d`, os.Getpid())
	}
	return filepath.Join(os.TempDir(), fmt.Sprintf("aic_cua-%d.sock", os.Getpid()))
}

// socketReady 报告 daemon socket 是否就绪：unix 看 socket 文件是否存在，
// Windows 试开 named pipe（有 listening instance 即就绪）。
func socketReady(path string) bool {
	if runtime.GOOS == "windows" {
		f, err := os.Open(path)
		if err != nil {
			return false
		}
		_ = f.Close()
		return true
	}
	_, err := os.Stat(path)
	return err == nil
}

// waitSocket 等 daemon socket 就绪（带超时）。
func waitSocket(path string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if socketReady(path) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("daemon socket %s not ready within %s", path, timeout)
}

func driverEnv(embedded bool) []string {
	env := append(os.Environ(),
		"CUA_DRIVER_RS_UPDATE_CHECK=false",
		"CUA_DRIVER_RS_TELEMETRY_ENABLED=false",
	)
	if embedded {
		env = append(env,
			"CUA_DRIVER_EMBEDDED=1",
			"CUA_DRIVER_HOST_BUNDLE_ID="+hostBundleID,
		)
	}
	return env
}

// commandResult 透传子进程退出码；启动/退出本身失败时归一为 1。
func commandResult(label string, err error) int {
	if err == nil {
		return 0
	}
	if exit, ok := err.(*exec.ExitError); ok {
		code := exit.ExitCode()
		if code < 0 {
			return 1
		}
		return code
	}
	fmt.Fprintf(os.Stderr, "%s: %v\n", label, err)
	return 1
}

func run() int {
	driver := resolveDriver()
	if driver == "" {
		fmt.Fprintf(os.Stderr, "cua: bundled driver missing (expected %s); reinstall or release the cua package with bundled driver resources, or set AIC_CUA_DRIVER_PATH explicitly (no system fallback)\n", expectedDriverPath())
		return 1
	}
	embedded := embeddedMode()
	if !embedded {
		cmd := exec.Command(driver, "mcp")
		cmd.Env = driverEnv(false)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		return commandResult("cua-driver", cmd.Run())
	}

	socket := socketPath()
	_ = os.Remove(socket) // 清掉上次异常残留的 socket
	defer os.Remove(socket)

	// 1. embedded daemon：随启动器存活；所有输出走 stderr，绝不占 MCP stdout。
	daemon := exec.Command(driver, "serve", "--embedded", "--socket", socket)
	daemon.Env = driverEnv(true)
	daemon.Stdout = os.Stderr
	daemon.Stderr = os.Stderr
	if err := daemon.Start(); err != nil {
		fmt.Fprintf(os.Stderr, "cua-driver serve: %v\n", err)
		return 1
	}
	defer func() {
		_ = daemon.Process.Kill()
		_ = daemon.Wait()
	}()
	if err := waitSocket(socket, 20*time.Second); err != nil {
		fmt.Fprintf(os.Stderr, "cua-driver daemon: %v\n", err)
		return 1
	}
	cleanupDiscovery, err := writeDaemonDiscovery(socket, driver)
	if err != nil {
		fmt.Fprintf(os.Stderr, "cua: write daemon discovery: %v\n", err)
	} else {
		defer cleanupDiscovery()
	}

	// 2. mcp 代理：stdio 原样直通；返回前由 defer 回收 daemon 与 socket。
	proxy := exec.Command(driver, "mcp", "--embedded", "--socket", socket)
	proxy.Env = driverEnv(true)
	proxy.Stdin, proxy.Stdout, proxy.Stderr = os.Stdin, os.Stdout, os.Stderr
	return commandResult("cua-driver mcp", proxy.Run())
}

func main() {
	os.Exit(run())
}
