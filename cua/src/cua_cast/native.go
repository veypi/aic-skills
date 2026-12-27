package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"
)

// 原生采集小助手 cua_sck 与 cua_cast 的 stdout 协议（纯记录，无流重组歧义）：
//
//	[u8 recordType][u32 payloadLen BE][payload]
//
// recordType 1 CONFIG:  JSON streamConfig 同形字段（snake_case）
// recordType 2 FRAME:   9 字节帧头（与线上 framePayload 完全一致）+ Annex B AU
// recordType 3 DISPLAYS: 启动时物理显示器 JSON 数组快照
const (
	nativeRecordConfig   byte = 1
	nativeRecordFrame    byte = 2
	nativeRecordDisplays byte = 3
	nativeRecordHeader        = 5
	maxNativeRecord           = 32 << 20
)

type displayInfo struct {
	DisplayID     string `json:"display_id"`
	Name          string `json:"name"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
	LogicalWidth  int    `json:"logical_width"`
	LogicalHeight int    `json:"logical_height"`
	Index         int    `json:"index"`
	Primary       bool   `json:"primary"`
	Virtual       bool   `json:"virtual,omitempty"`
}

type nativeStdinHub struct {
	mu    sync.Mutex
	stdin io.WriteCloser
}

var activeNativeStdin nativeStdinHub

func (h *nativeStdinHub) set(w io.WriteCloser) {
	h.mu.Lock()
	h.stdin = w
	h.mu.Unlock()
}

func (h *nativeStdinHub) active() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.stdin != nil
}

func (h *nativeStdinHub) writeLine(line []byte) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.stdin == nil {
		return false
	}
	_, err := h.stdin.Write(line)
	return err == nil
}

func nativeBinaryPath(cfg config) (string, bool) {
	if !cfg.nativeEnabled || cfg.goos != "darwin" {
		return "", false
	}
	candidates := []string{}
	if cfg.sckPath != "" {
		candidates = append(candidates, cfg.sckPath)
	} else if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "cua_sck"))
	}
	for _, path := range candidates {
		if info, err := os.Stat(path); err == nil && !info.IsDir() && info.Mode().Perm()&0o111 != 0 {
			return path, true
		}
	}
	return "", false
}

func nativeCodecFamily(cfg config) string {
	if cfg.codecFamily != "" {
		return cfg.codecFamily
	}
	return codecFamilyForEncoder(cfg.encoder, "h264")
}

func nativeArgs(cfg config) []string {
	bitrateBPS, _ := parseBitrateBPS(cfg.bitrate)
	if bitrateBPS <= 0 {
		bitrateBPS = 4_000_000
	}
	args := []string{
		"--display-id", cfg.displayID,
		"--display-index", fmt.Sprint(cfg.displayIndex),
		"--fps", fmt.Sprint(cfg.fps),
		"--bitrate-bps", fmt.Sprint(bitrateBPS),
		"--max-dim", fmt.Sprint(cfg.maxDimension),
		"--codec", nativeCodecFamily(cfg),
	}
	return args
}

func runNativeSCK(ctx context.Context, cfg config, sink captureSink) error {
	binaryPath, ok := nativeBinaryPath(cfg)
	if !ok {
		return fmt.Errorf("native helper cua_sck is not available")
	}
	cmd := exec.CommandContext(ctx, binaryPath, nativeArgs(cfg)...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("open cua_sck stdin: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("open cua_sck stdout: %w", err)
	}
	stderr := &lockedTailBuffer{}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start cua_sck: %w", err)
	}
	activeNativeStdin.set(stdin)
	defer func() {
		// 只清理自己这一代 stdin（防止旧进程退出时摘掉新进程的管道）。
		activeNativeStdin.mu.Lock()
		if activeNativeStdin.stdin == stdin {
			activeNativeStdin.stdin = nil
		}
		activeNativeStdin.mu.Unlock()
		_ = stdin.Close()
	}()

	var current streamConfig
	header := make([]byte, nativeRecordHeader)
	for {
		if _, err := io.ReadFull(stdout, header); err != nil {
			if err != io.EOF && err != io.ErrUnexpectedEOF && ctx.Err() == nil {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
				return fmt.Errorf("read cua_sck record header: %w (%s)", err, stderr.String())
			}
			break
		}
		size := binary.BigEndian.Uint32(header[1:5])
		if size == 0 || size > maxNativeRecord {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return fmt.Errorf("invalid cua_sck record size %d", size)
		}
		payload := make([]byte, int(size))
		if _, err := io.ReadFull(stdout, payload); err != nil {
			if ctx.Err() == nil {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
				return fmt.Errorf("read cua_sck record body: %w", err)
			}
			break
		}
		switch header[0] {
		case nativeRecordDisplays:
			var displays []displayInfo
			if json.Unmarshal(payload, &displays) == nil && len(displays) > 0 {
				setCachedNativeDisplays(displays)
			}
		case nativeRecordConfig:
			var body struct {
				Codec        string `json:"codec"`
				Width        int    `json:"width"`
				Height       int    `json:"height"`
				SourceWidth  int    `json:"source_width"`
				SourceHeight int    `json:"source_height"`
				FPS          int    `json:"fps"`
			}
			if err := json.Unmarshal(payload, &body); err != nil {
				continue
			}
			current = streamConfig{
				codec: body.Codec, width: body.Width, height: body.Height,
				sourceWidth: body.SourceWidth, sourceHeight: body.SourceHeight, fps: cfg.fps,
			}
			if body.FPS > 0 {
				current.fps = body.FPS
			}
			sink.config(current)
		case nativeRecordFrame:
			if len(payload) < frameHeader || current.width == 0 {
				continue
			}
			au := append([]byte(nil), payload[frameHeader:]...)
			if current.codec == "" || current.width == 0 {
				continue
			}
			sink.frame(accessUnit{data: au, idr: payload[0]&1 != 0})
		}
	}
	_ = stdin.Close()
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return nil
	}
	detail := stderr.String()
	if waitErr != nil {
		return fmt.Errorf("cua_sck exited: %w (%s)", waitErr, detail)
	}
	return fmt.Errorf("cua_sck stopped unexpectedly (%s)", detail)
}

// defaultRunner 选择原生 ScreenCaptureKit 采集器（macOS 且二进制存在）或 FFmpeg。
func defaultRunner(cfg config) captureRunner {
	if _, ok := nativeBinaryPath(cfg); ok {
		return runNativeSCK
	}
	return runFFmpeg
}

// nativeDisplaysCache 缓存当前/最近一轮原生采集在启动阶段上报的物理显示器快照。
// 采集运行期间绝不能再起一个同名短生命周期 cua_sck 进程调 getShareableContent：
// 实测会让 replayd 中断正在跑的 SCStream（didStopWithError 连接中断）。
var nativeDisplaysCache struct {
	mu   sync.Mutex
	list []displayInfo
}

func setCachedNativeDisplays(list []displayInfo) {
	nativeDisplaysCache.mu.Lock()
	nativeDisplaysCache.list = append([]displayInfo(nil), list...)
	nativeDisplaysCache.mu.Unlock()
}

func cachedNativeDisplays() []displayInfo {
	nativeDisplaysCache.mu.Lock()
	defer nativeDisplaysCache.mu.Unlock()
	return append([]displayInfo(nil), nativeDisplaysCache.list...)
}

func listNativeDisplays(ctx context.Context, cfg config) ([]displayInfo, error) {
	if cached := cachedNativeDisplays(); len(cached) > 0 {
		return cached, nil
	}
	// 只在原生采集未运行且尚无缓存时才允许跑一次性 --list-displays；采集活跃期间
	// 宁可短暂报错也绝不并发拉起第二个 helper 进程调用 getShareableContent。
	if activeNativeStdin.active() {
		return nil, fmt.Errorf("native display snapshot is not ready yet")
	}
	binaryPath, ok := nativeBinaryPath(cfg)
	if !ok {
		return nil, fmt.Errorf("native helper unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, binaryPath, "--list-displays").CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("list displays via cua_sck: %w (%s)", err, string(bytes.TrimSpace(out)))
	}
	var displays []displayInfo
	if err := json.Unmarshal(out, &displays); err != nil {
		return nil, fmt.Errorf("parse cua_sck display list: %w", err)
	}
	setCachedNativeDisplays(displays)
	return displays, nil
}

type lockedTailBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedTailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len() > 64<<10 {
		b.buf.Reset()
	}
	return b.buf.Write(p)
}

func (b *lockedTailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	text := b.buf.String()
	if len(text) > 4096 {
		return text[len(text)-4096:]
	}
	return text
}
