package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

type streamConfig struct {
	codec        string
	width        int
	height       int
	sourceWidth  int
	sourceHeight int
	fps          int
}

type captureSink struct {
	config func(streamConfig)
	frame  func(accessUnit)
}

type captureRunner func(context.Context, config, captureSink) error

// runFFmpeg 使用 FFmpeg 采集并硬编/软编 H.264 或 HEVC；Windows 默认 DXGI
// ddagrab，若 ddagrab 失败（如部分会话/驱动拒绝）自动回退一次 gdigrab。
func runFFmpeg(ctx context.Context, cfg config, sink captureSink) error {
	err := runFFmpegMode(ctx, cfg, "", sink)
	if err != nil && ctx.Err() == nil && cfg.goos == "windows" && envBool("CUA_CAST_GDI_FALLBACK", true) {
		return runFFmpegMode(ctx, cfg, "gdigrab", sink)
	}
	return err
}

func runFFmpegMode(ctx context.Context, cfg config, mode string, sink captureSink) error {
	args, err := ffmpegArgsForMode(ctx, cfg, mode)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, cfg.ffmpegPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("open FFmpeg stdout: %w", err)
	}
	stderr := newFFmpegStderr()
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start FFmpeg with %s: %w", cfg.encoder, err)
	}

	family := cfg.codecFamily
	if family == "" {
		family = codecFamilyForEncoder(cfg.encoder, "h264")
	}
	decoder := &annexBDecoder{hevc: family == "hevc"}
	current := streamConfig{fps: cfg.fps}
	emit := func(au accessUnit) error {
		if au.sps != nil {
			var sps h264SPS
			var parseErr error
			if family == "hevc" {
				sps, parseErr = parseHEVCSPS(au.sps)
			} else {
				sps, parseErr = parseH264SPS(au.sps)
			}
			if parseErr != nil {
				_ = cmd.Process.Kill()
				return fmt.Errorf("parse video SPS: %w", parseErr)
			}
			next := streamConfig{
				codec: sps.codec, width: sps.width, height: sps.height, fps: cfg.fps,
				sourceWidth: stderr.SourceWidth(), sourceHeight: stderr.SourceHeight(),
			}
			if next.sourceWidth == 0 || next.sourceHeight == 0 {
				next.sourceWidth, next.sourceHeight = next.width, next.height
			}
			if next != current {
				current = next
				sink.config(current)
			}
		}
		if current.width == 0 || current.height == 0 {
			_ = cmd.Process.Kill()
			return fmt.Errorf("video access unit arrived before a valid SPS")
		}
		sink.frame(au)
		return nil
	}

	readErr := error(nil)
	buffer := make([]byte, 64<<10)
	for {
		n, err := stdout.Read(buffer)
		if n > 0 {
			if decodeErr := decoder.Write(buffer[:n], emit); decodeErr != nil {
				readErr = decodeErr
			}
		}
		if readErr != nil || err != nil {
			if err != nil && err != io.EOF && readErr == nil {
				readErr = err
			}
			break
		}
	}
	if readErr == nil {
		readErr = decoder.Flush(emit)
	}
	if readErr != nil {
		_ = cmd.Process.Kill()
	}
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return nil
	}
	if readErr != nil {
		return fmt.Errorf("decode FFmpeg video output: %w", readErr)
	}
	if waitErr != nil {
		detail := strings.TrimSpace(stderr.String())
		if detail != "" {
			return fmt.Errorf("FFmpeg %s exited: %w: %s", cfg.encoder, waitErr, detail)
		}
		return fmt.Errorf("FFmpeg %s exited: %w", cfg.encoder, waitErr)
	}
	return fmt.Errorf("FFmpeg %s stopped while subscribers are connected", cfg.encoder)
}

func ffmpegArgs(ctx context.Context, cfg config) ([]string, error) {
	return ffmpegArgsForMode(ctx, cfg, "")
}

func ffmpegArgsForMode(ctx context.Context, cfg config, mode string) ([]string, error) {
	inputFormat, input := "", ""
	if cfg.linuxInputFmt != "" && mode == "" {
		mode = cfg.linuxInputFmt
	}
	switch cfg.goos {
	case "darwin":
		device, err := findMacScreenDeviceIndex(ctx, cfg.ffmpegPath, cfg.displayIndex)
		if err != nil {
			return nil, err
		}
		inputFormat, input = "avfoundation", device
	case "windows":
		if mode == "gdigrab" {
			inputFormat, input = "gdigrab", "desktop"
		} else {
			inputFormat = "lavfi"
			input = fmt.Sprintf("ddagrab=framerate=%d:output_idx=%d:draw_mouse=1", cfg.fps, cfg.displayIndex)
		}
	case "linux":
		switch mode {
		case "pipewire":
			inputFormat = "pipewire"
			input = cfg.linuxInput
			if input == "" {
				input = envOrDefault("CUA_PIPEWIRE_NODE", "0")
			}
		case "x11grab":
			inputFormat = "x11grab"
			input = cfg.linuxInput
			if input == "" {
				input = envOrDefault("DISPLAY", ":0.0")
			}
		default:
			// 自动选择：Wayland 会话优先 pipewire（需 ffmpeg 编译带 libpipewire），
			// 否则在有 DISPLAY 时走 x11grab。
			if os.Getenv("WAYLAND_DISPLAY") != "" {
				inputFormat = "pipewire"
				input = cfg.linuxInput
				if input == "" {
					input = envOrDefault("CUA_PIPEWIRE_NODE", "0")
				}
			} else if os.Getenv("DISPLAY") != "" {
				inputFormat = "x11grab"
				input = envOrDefault("DISPLAY", ":0.0")
			} else {
				return nil, fmt.Errorf("no Linux display session found (neither WAYLAND_DISPLAY nor DISPLAY is set); set CUA_LINUX_INPUT_FORMAT and CUA_LINUX_INPUT explicitly")
			}
		}
	default:
		return nil, fmt.Errorf("cua_cast does not support desktop capture on %s", cfg.goos)
	}
	return buildFFmpegArgs(cfg, inputFormat, input), nil
}

func buildFFmpegArgs(cfg config, inputFormat, input string) []string {
	args := []string{"-hide_banner", "-loglevel", "info"}
	switch inputFormat {
	case "lavfi":
		// ddagrab 是 D3D11 source filter，不是 gdigrab 那样的输入设备。
		args = append(args, "-init_hw_device", "d3d11va", "-f", "lavfi", "-i", input)
	case "x11grab":
		args = append(args, "-f", "x11grab", "-framerate", strconv.Itoa(cfg.fps), "-draw_mouse", "1", "-i", input)
	default:
		args = append(args, "-f", inputFormat, "-framerate", strconv.Itoa(cfg.fps), "-i", input)
	}
	scale := fmt.Sprintf("scale=w=min(iw\\,%d):h=min(ih\\,%d):force_original_aspect_ratio=decrease:force_divisible_by=2", cfg.maxDimension, cfg.maxDimension)
	if inputFormat == "lavfi" {
		scale = "hwdownload,format=bgra," + scale
	}
	family := cfg.codecFamily
	if family == "" {
		family = codecFamilyForEncoder(cfg.encoder, "h264")
	}
	args = append(args,
		"-an", "-vf", scale,
		"-c:v", cfg.encoder,
		"-b:v", cfg.bitrate,
		"-g", "15",
		"-bf", "0",
		"-flags", "low_delay",
		"-pix_fmt", "yuv420p",
		"-r", strconv.Itoa(cfg.fps),
		"-flush_packets", "1",
	)
	switch cfg.encoder {
	case "h264_mf":
		args = append(args, "-scenario", "display_remoting", "-rate_control", "gld_vbr")
	case "h264_nvenc", "hevc_nvenc":
		args = append(args, "-preset", "p1", "-tune", "ull", "-zerolatency", "1",
			"-rc-lookahead", "0", "-delay", "0", "-no-scenecut", "1", "-forced-idr", "1")
	case "h264_videotoolbox", "hevc_videotoolbox":
		args = append(args, "-realtime", "1", "-allow_sw", "0")
	case "libx264", "libx265":
		args = append(args, "-preset", "ultrafast", "-tune", "zerolatency", "-threads", "4")
	}
	if family == "hevc" {
		return append(args, "-bsf:v", "dump_extra=freq=keyframe", "-f", "hevc", "pipe:1")
	}
	return append(args,
		"-bsf:v", "dump_extra=freq=keyframe,h264_metadata=aud=insert",
		"-f", "h264", "pipe:1",
	)
}

var avfoundationDevicePattern = regexp.MustCompile(`\[AVFoundation indev[^\]]*\] \[([0-9]+)\] (.+)$`)

func findMacScreenDeviceIndex(ctx context.Context, ffmpegPath string, displayIndex int) (string, error) {
	cmd := exec.CommandContext(ctx, ffmpegPath, "-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", "")
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	devices := parseAVFoundationDevices(string(output))
	var screens []string
	for _, device := range devices {
		if strings.HasPrefix(device, "Capture screen ") {
			screens = append(screens, device)
		}
	}
	if displayIndex >= 0 && displayIndex < len(screens) {
		return screens[displayIndex], nil
	}
	detail := strings.TrimSpace(string(output))
	if len(screens) == 0 {
		return "", fmt.Errorf("no avfoundation Capture screen device found; grant Screen Recording permission to FFmpeg/cua_cast (err: %v, devices: %s)", err, detail)
	}
	return "", fmt.Errorf("display index %d out of range (%d capture screens available)", displayIndex, len(screens))
}

func parseAVFoundationDevices(output string) []string {
	var devices []string
	inVideo := false
	scanner := bufio.NewScanner(strings.NewReader(output))
	for scanner.Scan() {
		line := scanner.Text()
		if strings.Contains(line, "AVFoundation video devices:") {
			inVideo = true
			continue
		}
		if strings.Contains(line, "AVFoundation audio devices:") {
			break
		}
		if !inVideo {
			continue
		}
		matches := avfoundationDevicePattern.FindStringSubmatch(line)
		if len(matches) == 3 {
			devices = append(devices, matches[2])
		}
	}
	return devices
}

var ffmpegVideoDimensions = regexp.MustCompile(`Stream #[^\r\n]*: Video: [^\r\n]*? ([0-9]{2,6})x([0-9]{2,6})[ ,]`)

type ffmpegStderr struct {
	mu     sync.Mutex
	tail   bytes.Buffer
	width  int
	height int
}

func newFFmpegStderr() *ffmpegStderr {
	return &ffmpegStderr{}
}

func (w *ffmpegStderr) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.tail.Len() > 64<<10 {
		w.tail.Reset()
	}
	_, _ = w.tail.Write(p)
	if w.width == 0 {
		matches := ffmpegVideoDimensions.FindStringSubmatch(w.tail.String())
		if len(matches) == 3 {
			w.width, _ = strconv.Atoi(matches[1])
			w.height, _ = strconv.Atoi(matches[2])
		}
	}
	return len(p), nil
}

func (w *ffmpegStderr) SourceWidth() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.width
}

func (w *ffmpegStderr) SourceHeight() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.height
}

func (w *ffmpegStderr) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	text := w.tail.String()
	if len(text) > 64<<10 {
		return text[len(text)-64<<10:]
	}
	return text
}
