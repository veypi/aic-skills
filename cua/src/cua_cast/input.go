package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// inputEvent 是页面经 control 流发来的桌面输入（坐标为当前画面 source 像素）。
type inputEvent struct {
	ID         uint64   `json:"id,omitempty"`
	Action     string   `json:"action"`
	X          float64  `json:"x,omitempty"`
	Y          float64  `json:"y,omitempty"`
	FromX      float64  `json:"from_x,omitempty"`
	FromY      float64  `json:"from_y,omitempty"`
	ToX        float64  `json:"to_x,omitempty"`
	ToY        float64  `json:"to_y,omitempty"`
	DeltaX     float64  `json:"delta_x,omitempty"`
	DeltaY     float64  `json:"delta_y,omitempty"`
	Amount     int      `json:"amount,omitempty"`
	Direction  string   `json:"direction,omitempty"`
	By         string   `json:"by,omitempty"`
	Button     string   `json:"button,omitempty"`
	Count      int      `json:"count,omitempty"`
	Key        string   `json:"key,omitempty"`
	Code       string   `json:"code,omitempty"`
	Repeat     bool     `json:"repeat,omitempty"`
	Keys       []string `json:"keys,omitempty"`
	Modifiers  []string `json:"modifiers,omitempty"`
	Text       string   `json:"text,omitempty"`
	DurationMS int      `json:"duration_ms,omitempty"`
	DisplayID  string   `json:"display_id,omitempty"`
	CaptureID  uint64   `json:"capture_id,omitempty"`
}

type toolCaller interface {
	callTool(ctx context.Context, name string, args map[string]any) (map[string]any, error)
	close()
}

// --- 本地常驻 MCP stdio 客户端（连接 CuaDriver 官方 mcp 代理，不经过平台 exec） ---

type mcpToolResult struct {
	IsError           bool           `json:"isError"`
	StructuredContent map[string]any `json:"structuredContent"`
	Content           []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

type mcpStdioClient struct {
	command  []string
	extraEnv []string

	writeMu sync.Mutex
	mu      sync.Mutex
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	pending map[uint64]chan mcpResponse
	nextID  uint64
	done    chan struct{}
	started bool
	closed  bool
}

type mcpResponse struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func newMCPStdioClient(command, extraEnv []string) *mcpStdioClient {
	return &mcpStdioClient{
		command: command, extraEnv: extraEnv,
		pending: map[uint64]chan mcpResponse{},
	}
}

func (c *mcpStdioClient) start(ctx context.Context) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return fmt.Errorf("mcp client closed")
	}
	if c.started {
		c.mu.Unlock()
		return nil
	}
	if c.cmd != nil || len(c.command) == 0 {
		// 进程已退出过的 client 不复用；上层 lazyToolCaller 会新建实例。
		c.mu.Unlock()
		if len(c.command) == 0 {
			return fmt.Errorf("no CUA MCP command available (install cua service or set CUA_DAEMON_DISCOVERY)")
		}
		return errors.New("MCP bridge exited")
	}
	cmd := exec.Command(c.command[0], c.command[1:]...)
	if len(c.extraEnv) > 0 {
		cmd.Env = append(os.Environ(), c.extraEnv...)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		c.mu.Unlock()
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		c.mu.Unlock()
		return err
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		c.mu.Unlock()
		return fmt.Errorf("start MCP bridge %v: %w", c.command, err)
	}
	done := make(chan struct{})
	c.cmd, c.stdin, c.done, c.started = cmd, stdin, done, true
	c.mu.Unlock()

	go c.readLoop(stdout, done)
	go func() {
		err := cmd.Wait()
		c.mu.Lock()
		if c.done == done {
			c.started = false
			for id, ch := range c.pending {
				close(ch)
				delete(c.pending, id)
			}
			close(done)
		}
		c.mu.Unlock()
		if err != nil {
			log.Printf("cua_cast MCP bridge exited: %v", err)
		}
	}()

	initCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	_, err = c.callRaw(initCtx, "initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "aic-cua-cast", "version": "1"},
	})
	if err != nil {
		c.close()
		return fmt.Errorf("MCP initialize failed: %w", err)
	}
	notify := map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"}
	c.writeMu.Lock()
	_ = writeJSONLine(stdin, notify)
	c.writeMu.Unlock()
	return nil
}

func writeJSONLine(w io.Writer, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	_, err = w.Write(data)
	return err
}

func (c *mcpStdioClient) readLoop(stdout io.Reader, done chan struct{}) {
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var head struct {
			ID uint64 `json:"id"`
		}
		if json.Unmarshal(line, &head) != nil || head.ID == 0 {
			continue
		}
		var resp mcpResponse
		if json.Unmarshal(line, &resp) != nil {
			continue
		}
		c.mu.Lock()
		ch, ok := c.pending[head.ID]
		delete(c.pending, head.ID)
		c.mu.Unlock()
		if ok {
			ch <- resp
		}
	}
	// stdout 结束：唤醒所有等待者（进程退出 goroutine 也会清理，幂等保护）。
	c.mu.Lock()
	for id, ch := range c.pending {
		close(ch)
		delete(c.pending, id)
	}
	c.mu.Unlock()
}

func (c *mcpStdioClient) callRaw(ctx context.Context, method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	if !c.started || c.cmd == nil || c.stdin == nil {
		c.mu.Unlock()
		return nil, errors.New("MCP bridge is not running")
	}
	c.nextID++
	id := c.nextID
	ch := make(chan mcpResponse, 1)
	c.pending[id] = ch
	stdin := c.stdin
	done := c.done
	c.mu.Unlock()

	req := map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}
	c.writeMu.Lock()
	err := writeJSONLine(stdin, req)
	c.writeMu.Unlock()
	if err != nil {
		c.mu.Lock()
		if _, exists := c.pending[id]; exists {
			delete(c.pending, id)
		}
		c.mu.Unlock()
		return nil, fmt.Errorf("MCP write failed: %w", err)
	}
	select {
	case resp, ok := <-ch:
		if !ok {
			return nil, errors.New("MCP bridge closed before response")
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("MCP error %d: %s", resp.Error.Code, resp.Error.Message)
		}
		return resp.Result, nil
	case <-ctx.Done():
		// 单次超时只删除本次 pending，绝不杀共享 MCP 连接；也绝不重放已发出的动作。
		c.mu.Lock()
		if _, exists := c.pending[id]; exists {
			delete(c.pending, id)
		}
		c.mu.Unlock()
		return nil, ctx.Err()
	case <-done:
		return nil, errors.New("MCP bridge exited")
	}
}

func (c *mcpStdioClient) callTool(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	if err := c.start(ctx); err != nil {
		return nil, err
	}
	raw, err := c.callRaw(ctx, "tools/call", map[string]any{"name": name, "arguments": args})
	if err != nil {
		return nil, err
	}
	var result mcpToolResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, fmt.Errorf("parse MCP tool result: %w", err)
	}
	if result.IsError {
		msg := "tool returned isError"
		for _, item := range result.Content {
			if item.Type == "text" && item.Text != "" {
				msg = item.Text
				break
			}
		}
		return nil, errors.New(boundErrorText(msg, 500))
	}
	if result.StructuredContent != nil {
		return result.StructuredContent, nil
	}
	for _, item := range result.Content {
		if item.Type == "text" && strings.HasPrefix(strings.TrimSpace(item.Text), "{") {
			var obj map[string]any
			if json.Unmarshal([]byte(item.Text), &obj) == nil {
				return obj, nil
			}
		}
	}
	return map[string]any{}, nil
}

func (c *mcpStdioClient) close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	cmd := c.cmd
	stdin := c.stdin
	c.started = false
	for id, ch := range c.pending {
		close(ch)
		delete(c.pending, id)
	}
	c.mu.Unlock()
	if stdin != nil {
		_ = stdin.Close()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
		// cmd.Wait 由上方专属 goroutine 唯一执行；这里只等其结束信号，不重复 Wait。
		c.mu.Lock()
		done := c.done
		c.mu.Unlock()
		if done != nil {
			select {
			case <-done:
			case <-time.After(3 * time.Second):
			}
		}
	}
}

func boundErrorText(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

// --- 带 daemon 发现与故障重建的懒加载 toolCaller（失败不重放已发动作） ---

type daemonDiscoveryRecord struct {
	PID      int    `json:"pid"`
	Socket   string `json:"socket"`
	Driver   string `json:"driver"`
	Embedded bool   `json:"embedded"`
}

type lazyToolCaller struct {
	mu            sync.Mutex
	client        *mcpStdioClient
	schemas       map[string]map[string]bool
	schemasClient *mcpStdioClient
}

// toolSchemaProvider 可选接口：提供驱动当前真实暴露的工具参数名集合，用于跨平台过滤参数。
type toolSchemaProvider interface {
	toolSchemas(ctx context.Context) (map[string]map[string]bool, error)
}

// toolSchemas 查询并缓存当前 MCP 连接上的 tools/list 参数键名。
// macOS 与 Windows 的 CuaDriver 0.88.0 schema 可能存在平台参数差异，
// 按驱动 tools/list 返回的真实 schema 过滤后同一份参数映射两端都能执行。
func (l *lazyToolCaller) toolSchemas(ctx context.Context) (map[string]map[string]bool, error) {
	l.mu.Lock()
	if l.client == nil {
		l.client = newMCPStdioClient(resolveMCPCommand(), mcpBridgeEnv())
	}
	client := l.client
	if l.schemas != nil && l.schemasClient == client {
		cached := l.schemas
		l.mu.Unlock()
		return cached, nil
	}
	l.mu.Unlock()

	if err := client.start(ctx); err != nil {
		return nil, err
	}
	raw, err := client.callRaw(ctx, "tools/list", map[string]any{})
	if err != nil {
		return nil, err
	}
	var payload struct {
		Tools []struct {
			Name        string `json:"name"`
			InputSchema struct {
				Properties map[string]json.RawMessage `json:"properties"`
			} `json:"inputSchema"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("parse tools/list: %w", err)
	}
	schemas := make(map[string]map[string]bool, len(payload.Tools))
	for _, tool := range payload.Tools {
		props := make(map[string]bool, len(tool.InputSchema.Properties))
		for key := range tool.InputSchema.Properties {
			props[key] = true
		}
		schemas[tool.Name] = props
	}
	l.mu.Lock()
	if l.client == client {
		l.schemas = schemas
		l.schemasClient = client
	}
	l.mu.Unlock()
	return schemas, nil
}

func (l *lazyToolCaller) callTool(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	l.mu.Lock()
	if l.client == nil {
		l.client = newMCPStdioClient(resolveMCPCommand(), mcpBridgeEnv())
	}
	client := l.client
	l.mu.Unlock()
	result, err := client.callTool(ctx, name, args)
	if err != nil {
		// 传输层错误（连接断开/进程退出/初始化失败）丢弃旧连接，下次显式输入再重建；
		// 不重放当前这次动作（它可能已在设备上执行过）。
		if ctx.Err() == nil && !isToolResultError(err) {
			l.mu.Lock()
			if l.client == client {
				l.client = nil
				l.schemas = nil
				l.schemasClient = nil
				go client.close()
			}
			l.mu.Unlock()
		}
	}
	return result, err
}

func isToolResultError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.HasPrefix(msg, "MCP error ") || strings.HasPrefix(msg, "parse MCP tool result:")
}

func (l *lazyToolCaller) close() {
	l.mu.Lock()
	client := l.client
	l.client = nil
	l.schemas = nil
	l.schemasClient = nil
	l.mu.Unlock()
	if client != nil {
		client.close()
	}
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

func mcpBridgeEnv() []string {
	return []string{
		"CUA_DRIVER_EMBEDDED=1",
		"CUA_DRIVER_HOST_BUNDLE_ID=" + envOrDefault("CUA_DRIVER_HOST_BUNDLE_ID", "com.ivec.ai"),
		"CUA_DRIVER_RS_UPDATE_CHECK=false",
		"CUA_DRIVER_RS_TELEMETRY_ENABLED=false",
	}
}

// packageDriverBinary 只查本包发行物目录（AIC_CUA_BUNDLE_DIR 或 <pkg>/aic_cua/）下的驱动二进制，
// 与启动器 bundleRoot 同口径，不回退系统 PATH。
func packageDriverBinary() string {
	root := os.Getenv("AIC_CUA_BUNDLE_DIR")
	if root == "" {
		exe, err := os.Executable()
		if err != nil {
			return ""
		}
		root = filepath.Join(filepath.Dir(exe), "..", "aic_cua")
	}
	name := "cua-driver"
	if runtime.GOOS == "windows" {
		name = "cua-driver.exe"
	}
	p := filepath.Join(root, name)
	if st, err := os.Stat(p); err == nil && !st.IsDir() {
		return p
	}
	return ""
}

func resolveMCPCommand() []string {
	if socket := os.Getenv("CUA_DAEMON_SOCKET"); socket != "" {
		driver := os.Getenv("AIC_CUA_DRIVER_PATH")
		if driver == "" {
			driver = packageDriverBinary()
		}
		if driver != "" {
			return []string{driver, "mcp", "--embedded", "--socket", socket}
		}
	}
	if raw, err := os.ReadFile(daemonDiscoveryPath()); err == nil {
		var rec daemonDiscoveryRecord
		if json.Unmarshal(raw, &rec) == nil && rec.Socket != "" && rec.Driver != "" {
			if _, err := os.Stat(rec.Driver); err == nil {
				return []string{rec.Driver, "mcp", "--embedded", "--socket", rec.Socket}
			}
		}
	}
	if launcher := os.Getenv("CUA_LAUNCHER_PATH"); launcher != "" {
		return []string{launcher}
	}
	// 只回退到同包 bin/ 目录里的启动器，不全局 LookPath("cua")。
	exe, err := os.Executable()
	if err == nil {
		name := "cua"
		if runtime.GOOS == "windows" {
			name = "cua.exe"
		}
		candidate := filepath.Join(filepath.Dir(exe), name)
		if _, err := os.Stat(candidate); err == nil {
			return []string{candidate}
		}
	}
	return nil
}

// --- 输入合并队列与串行派发 ---

type queuedInput struct {
	event   inputEvent
	session string
	peer    *controlPeer
}

type nativeInputBackend interface {
	handle(ev inputEvent, displayID string, srcW, srcH int) (bool, error)
	releaseAll()
}

type inputDispatcher struct {
	caller  toolCaller
	native  nativeInputBackend
	stateFn func() (displayID string, srcW, srcH int)

	mu    sync.Mutex
	items []queuedInput
	wake  chan struct{}

	// 由单个 worker goroutine 使用（滚轮像素余数跨批次结转，不丢滚动总量）。
	scrollRemX float64
	scrollRemY float64

	done    atomic.Uint64
	errors  atomic.Uint64
	started sync.Once
	onDone  func(peer *controlPeer, in inputEvent, durationMS int64, err error)
}

const inputQueueLimit = 64
const scrollPixelsPerNotch = 48.0

func newInputDispatcher(caller toolCaller) *inputDispatcher {
	return &inputDispatcher{caller: caller, wake: make(chan struct{}, 1)}
}

func (d *inputDispatcher) start(ctx context.Context) {
	d.started.Do(func() {
		go d.run(ctx)
	})
}

func (d *inputDispatcher) len() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.items)
}

func continuousInputAction(action string) bool {
	return action == "move" || action == "scroll"
}

func (d *inputDispatcher) push(item queuedInput) {
	d.mu.Lock()
	n := len(d.items)
	if n > 0 {
		last := &d.items[n-1]
		if last.event.Action == item.event.Action && continuousInputAction(item.event.Action) {
			if item.event.Action == "move" {
				*last = item
			} else {
				last.event.DeltaX += item.event.DeltaX
				last.event.DeltaY += item.event.DeltaY
				last.event.ID = item.event.ID
				last.event.X, last.event.Y = item.event.X, item.event.Y
				last.peer = item.peer
			}
			d.mu.Unlock()
			d.signal()
			return
		}
	}
	d.items = append(d.items, item)
	if len(d.items) > inputQueueLimit {
		dropIndex := 0
		for i, existing := range d.items {
			if continuousInputAction(existing.event.Action) {
				dropIndex = i
				break
			}
		}
		d.items = append(d.items[:dropIndex], d.items[dropIndex+1:]...)
	}
	d.mu.Unlock()
	d.signal()
}

func (d *inputDispatcher) signal() {
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

func (d *inputDispatcher) pop(ctx context.Context) (queuedInput, bool) {
	for {
		d.mu.Lock()
		if len(d.items) > 0 {
			item := d.items[0]
			d.items[0] = queuedInput{}
			d.items = d.items[1:]
			d.mu.Unlock()
			return item, true
		}
		d.mu.Unlock()
		select {
		case <-ctx.Done():
			return queuedInput{}, false
		case <-d.wake:
		}
	}
}

func (d *inputDispatcher) releaseAll() {
	if d != nil && d.native != nil {
		d.native.releaseAll()
	}
}

func (d *inputDispatcher) run(ctx context.Context) {
	defer d.releaseAll()
	for {
		item, ok := d.pop(ctx)
		if !ok {
			return
		}
		started := time.Now()
		ctxTimeout, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := d.execute(ctxTimeout, item.event, item.session)
		cancel()
		dur := time.Since(started).Milliseconds()
		if err != nil {
			d.errors.Add(1)
		} else {
			d.done.Add(1)
		}
		if d.onDone != nil {
			d.onDone(item.peer, item.event, dur, err)
		}
	}
}

// filterToolArgs 按驱动真实 inputSchema 剔除当前平台不支持的参数键（只过滤本次请求，绝不重放）。
func (d *inputDispatcher) filterToolArgs(ctx context.Context, tool string, args map[string]any) map[string]any {
	if provider, ok := d.caller.(toolSchemaProvider); ok {
		if schemas, err := provider.toolSchemas(ctx); err == nil {
			if allowed := schemas[tool]; len(allowed) > 0 {
				for key := range args {
					if !allowed[key] {
						delete(args, key)
					}
				}
				return args
			}
		}
	}
	if runtime.GOOS == "windows" {
		delete(args, "post_action_wait")
	}
	return args
}

// execute 映射到 CuaDriver 工具调用。绝不传 session 参数：CuaDriver 的命名 session
// 严格绑定创建它的那条 MCP 连接租约（is live on another connection），而本桥接器
// 与 pod 的 cua MCP 服务是两条不同的连接。无 session 时桌面 target 动作用真实指针/焦点执行。
func (d *inputDispatcher) execute(ctx context.Context, ev inputEvent, _ string) error {
	if d.native != nil {
		displayID, sw, sh := "", 0, 0
		if d.stateFn != nil {
			displayID, sw, sh = d.stateFn()
		}
		if handled, err := d.native.handle(ev, displayID, sw, sh); handled {
			return err
		}
	}
	switch ev.Action {
	case "release_input":
		return nil
	case "move", "click", "double_click", "drag", "scroll", "type_text", "press_key", "hotkey":
	default:
		return fmt.Errorf("unknown input action %q", ev.Action)
	}

	// CuaDriver 0.88.0 桌面 target 用 display_id="primary"，且 target 不与 scope 同传。
	desktopTarget := map[string]any{"kind": "desktop", "display_id": "primary"}

	switch ev.Action {
	case "move":
		if math.IsNaN(ev.X) || math.IsNaN(ev.Y) {
			return fmt.Errorf("invalid move coordinates")
		}
		args := map[string]any{
			"x": ev.X, "y": ev.Y, "target": desktopTarget,
			"delivery_mode": "foreground",
		}
		_, err := d.caller.callTool(ctx, "hover", d.filterToolArgs(ctx, "hover", args))
		return err

	case "click", "double_click":
		button := ev.Button
		if button == "" {
			button = "left"
		}
		count := ev.Count
		if ev.Action == "double_click" {
			count = 2
		} else if count < 1 {
			count = 1
		}
		args := map[string]any{
			"x": ev.X, "y": ev.Y, "button": button, "count": count,
			"target": desktopTarget, "delivery_mode": "foreground", "post_action_wait": "none",
		}
		if len(ev.Modifiers) > 0 {
			args["modifier"] = ev.Modifiers
		}
		_, err := d.caller.callTool(ctx, "click", d.filterToolArgs(ctx, "click", args))
		return err

	case "drag":
		duration := ev.DurationMS
		if duration < 30 {
			duration = 30
		} else if duration > 2000 {
			duration = 2000
		}
		button := ev.Button
		if button == "" {
			button = "left"
		}
		args := map[string]any{
			"from_x": ev.FromX, "from_y": ev.FromY, "to_x": ev.ToX, "to_y": ev.ToY,
			"duration_ms": duration, "button": button, "target": desktopTarget,
			"delivery_mode": "foreground", "post_action_wait": "none",
		}
		if len(ev.Modifiers) > 0 {
			args["modifier"] = ev.Modifiers
		}
		_, err := d.caller.callTool(ctx, "drag", d.filterToolArgs(ctx, "drag", args))
		return err

	case "scroll":
		direction, amount := ev.Direction, ev.Amount
		if direction == "" {
			// 像素余数结转：小于一个齿格的部分留到下一次，绝不因合并丢滚动距离。
			d.scrollRemX += ev.DeltaX
			d.scrollRemY += ev.DeltaY
			dx, dy := d.scrollRemX, d.scrollRemY
			if math.Abs(dx) >= math.Abs(dy) {
				direction = axisDirection("left", "right", dx)
				notches := int(math.Abs(dx) / scrollPixelsPerNotch)
				d.scrollRemX -= float64(notches) * scrollPixelsPerNotch * signOf(dx)
				d.scrollRemY = clampFloat(d.scrollRemY, -scrollPixelsPerNotch, scrollPixelsPerNotch)
				amount = notches
			} else {
				direction = axisDirection("up", "down", dy)
				notches := int(math.Abs(dy) / scrollPixelsPerNotch)
				d.scrollRemY -= float64(notches) * scrollPixelsPerNotch * signOf(dy)
				d.scrollRemX = clampFloat(d.scrollRemX, -scrollPixelsPerNotch, scrollPixelsPerNotch)
				amount = notches
			}
			if amount <= 0 {
				// 尚未攒够一个齿格：本次不调用驱动，后续合并后统一发送。
				return nil
			}
			if amount > 50 {
				amount = 50
			}
		} else if amount < 1 {
			amount = 1
		}
		args := map[string]any{
			"x": ev.X, "y": ev.Y, "direction": direction, "amount": amount,
			"by": "line", "target": desktopTarget, "delivery_mode": "foreground", "post_action_wait": "none",
		}
		_, err := d.caller.callTool(ctx, "scroll", d.filterToolArgs(ctx, "scroll", args))
		return err

	case "type_text":
		if ev.Text == "" {
			return nil
		}
		args := map[string]any{"text": ev.Text, "target": desktopTarget, "delivery_mode": "foreground", "post_action_wait": "none"}
		_, err := d.caller.callTool(ctx, "type_text", d.filterToolArgs(ctx, "type_text", args))
		return err

	case "press_key":
		if ev.Key == "" {
			return fmt.Errorf("press_key requires key")
		}
		args := map[string]any{"key": ev.Key, "target": desktopTarget, "delivery_mode": "foreground", "post_action_wait": "none"}
		if len(ev.Modifiers) > 0 {
			args["modifiers"] = ev.Modifiers
		}
		_, err := d.caller.callTool(ctx, "press_key", d.filterToolArgs(ctx, "press_key", args))
		return err

	case "hotkey":
		// 上游独立 hotkey 工具已移除：UI keys 为 [...修饰键, 主键]，映射到 press_key(key+modifiers)。
		if len(ev.Keys) < 2 {
			return fmt.Errorf("hotkey requires at least two keys")
		}
		mods := append([]string{}, ev.Keys[:len(ev.Keys)-1]...)
		if len(ev.Modifiers) > 0 {
			mods = append(mods, ev.Modifiers...)
		}
		args := map[string]any{
			"key": ev.Keys[len(ev.Keys)-1], "modifiers": mods,
			"target": desktopTarget, "delivery_mode": "foreground", "post_action_wait": "none",
		}
		_, err := d.caller.callTool(ctx, "press_key", d.filterToolArgs(ctx, "press_key", args))
		return err
	}
	return nil
}

func axisDirection(neg, pos string, value float64) string {
	if value < 0 {
		return neg
	}
	return pos
}

func signOf(v float64) float64 {
	if v < 0 {
		return -1
	}
	return 1
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
