package main

import (
	"fmt"
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
)

type config struct {
	address        string
	controlAddress string
	ffmpegPath     string
	fps            int
	bitrate        string
	maxDimension   int
	encoder        string
	encoderLocked  bool
	codecFamily    string
	profile        string
	displayID      string
	displayIndex   int
	nativeEnabled  bool
	sckPath        string
	keepAwake      bool
	goos           string
	linuxInputFmt  string
	linuxInput     string
}

type profilePreset struct {
	maxDimension int
	bitrate      string
	fps          int
	codecFamily  string
}

var castProfilePresets = map[string]profilePreset{
	"saver":    {maxDimension: 1280, bitrate: "3M", fps: 30, codecFamily: "h264"},
	"balanced": {maxDimension: 1920, bitrate: "6M", fps: 60, codecFamily: "h264"},
	"sharp":    {maxDimension: 2560, bitrate: "10M", fps: 60, codecFamily: "hevc"},
}

func validCastProfile(name string) bool {
	_, ok := castProfilePresets[name]
	return ok
}

func defaultEncoder(goos, family string) string {
	if family == "hevc" {
		switch goos {
		case "darwin":
			return "hevc_videotoolbox"
		case "windows":
			return "hevc_mf"
		default:
			return "libx265"
		}
	}
	switch goos {
	case "darwin":
		return "h264_videotoolbox"
	case "windows":
		return "h264_mf"
	default:
		return "libx264"
	}
}

func isHEVCEncoder(encoder string) bool {
	name := strings.ToLower(encoder)
	return strings.Contains(name, "hevc") || strings.Contains(name, "265") || strings.Contains(name, "x265")
}

func codecFamilyForEncoder(encoder, fallback string) string {
	if encoder == "" {
		return fallback
	}
	if isHEVCEncoder(encoder) {
		return "hevc"
	}
	return "h264"
}

// applyProfileToConfig 应用档位预设；显式指定的 codecFamily 覆盖档位默认编码族。
// encoderLocked（owner 显式 CUA_CAST_ENCODER）时保留 owner 编码器。
func applyProfileToConfig(cfg *config, profileName, codecFamily string) error {
	preset, ok := castProfilePresets[profileName]
	if !ok {
		return fmt.Errorf("unknown profile %q (want saver, balanced or sharp)", profileName)
	}
	cfg.profile = profileName
	cfg.maxDimension = preset.maxDimension
	cfg.bitrate = preset.bitrate
	cfg.fps = preset.fps
	family := preset.codecFamily
	if codecFamily != "" {
		if codecFamily != "h264" && codecFamily != "hevc" {
			return fmt.Errorf("invalid codec family %q (want h264 or hevc)", codecFamily)
		}
		family = codecFamily
	}
	if cfg.encoderLocked {
		family = codecFamilyForEncoder(cfg.encoder, family)
	} else {
		cfg.encoder = defaultEncoder(cfg.goos, family)
	}
	cfg.codecFamily = family
	return nil
}

func parseBitrateBPS(value string) (int, error) {
	s := strings.TrimSpace(value)
	multiplier := 1
	if len(s) >= 2 {
		switch s[len(s)-1] {
		case 'k', 'K':
			multiplier = 1000
			s = s[:len(s)-1]
		case 'm', 'M':
			multiplier = 1000 * 1000
			s = s[:len(s)-1]
		}
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	bps := n * float64(multiplier)
	if err != nil || bps < 10000 || bps > 200*1000*1000 || bps != float64(int64(bps)) {
		return 0, fmt.Errorf("invalid bitrate %q (use digits with optional k/M, e.g. 4M or 4000000)", value)
	}
	return int(bps), nil
}

func envBool(name string, fallback bool) bool {
	value := strings.TrimSpace(strings.ToLower(os.Getenv(name)))
	switch value {
	case "":
		return fallback
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

func envNonNegativeInt(name string, fallback int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("%s must be a non-negative integer, got %q", name, value)
	}
	return n, nil
}

func loadConfig() (config, error) {
	cfg := config{
		address:        envOrDefault("CUA_STREAM_ADDR", "127.0.0.1:0"),
		controlAddress: os.Getenv("CUA_CONTROL_STREAM_ADDR"),
		ffmpegPath:     envOrDefault("CUA_FFMPEG_PATH", "ffmpeg"),
		encoder:        os.Getenv("CUA_CAST_ENCODER"),
		encoderLocked:  os.Getenv("CUA_CAST_ENCODER") != "",
		displayID:      envOrDefault("CUA_CAST_DISPLAY_ID", "primary"),
		nativeEnabled:  envBool("CUA_CAST_NATIVE", true),
		sckPath:        os.Getenv("CUA_SCK_PATH"),
		keepAwake:      envBool("CUA_CAST_KEEP_AWAKE", true),
		goos:           runtime.GOOS,
		linuxInputFmt:  os.Getenv("CUA_LINUX_INPUT_FORMAT"),
		linuxInput:     os.Getenv("CUA_LINUX_INPUT"),
	}
	if cfg.goos != "darwin" && cfg.goos != "windows" && cfg.goos != "linux" {
		return config{}, fmt.Errorf("cua_cast does not support desktop capture on %s", cfg.goos)
	}
	profileName := envOrDefault("CUA_CAST_PROFILE", "balanced")
	codecFamily := os.Getenv("CUA_CAST_CODEC")
	if err := applyProfileToConfig(&cfg, profileName, codecFamily); err != nil {
		return config{}, err
	}
	// 兼容既有单项环境覆盖：显式设置时优先于档位预设。
	var err error
	if os.Getenv("CUA_CAST_FPS") != "" {
		if cfg.fps, err = envPositiveInt("CUA_CAST_FPS", 30, 120); err != nil {
			return config{}, err
		}
	}
	if os.Getenv("CUA_CAST_MAX_DIMENSION") != "" {
		if cfg.maxDimension, err = envPositiveInt("CUA_CAST_MAX_DIMENSION", 1920, 16384); err != nil {
			return config{}, err
		}
	}
	if os.Getenv("CUA_CAST_BITRATE") != "" {
		cfg.bitrate = os.Getenv("CUA_CAST_BITRATE")
	}
	if strings.TrimSpace(cfg.bitrate) == "" {
		return config{}, fmt.Errorf("CUA_CAST_BITRATE must not be empty")
	}
	if _, err := parseBitrateBPS(cfg.bitrate); err != nil {
		return config{}, err
	}
	if cfg.displayIndex, err = envNonNegativeInt("CUA_CAST_DISPLAY_INDEX", 0); err != nil {
		return config{}, err
	}
	if strings.TrimSpace(cfg.address) == "" {
		return config{}, fmt.Errorf("CUA_STREAM_ADDR must not be empty")
	}
	if cfg.controlAddress != "" {
		if err := validateLoopbackAddress(cfg.controlAddress); err != nil {
			return config{}, err
		}
	}
	if err := validateLoopbackAddress(cfg.address); err != nil {
		return config{}, err
	}
	return cfg, nil
}

func envOrDefault(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func envPositiveInt(name string, fallback, maximum int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil || n <= 0 || n > maximum {
		return 0, fmt.Errorf("%s must be an integer in [1,%d], got %q", name, maximum, value)
	}
	return n, nil
}

func validateLoopbackAddress(address string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("invalid loopback address %q: %w", address, err)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("stream address must be a loopback address, got %q", address)
	}
	return nil
}
