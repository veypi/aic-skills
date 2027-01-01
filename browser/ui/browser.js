// browser：设备浏览器的连接目录、画面呈现与人工输入。
//
// 协议 browser/stream-v2：全程二进制。
// 包头 [u8 kind][u32 payloadLen][u64 seq][payload]：
//   kind 1 FRAME   设备→页面，payload 是 JPEG 原始字节
//   kind 2 CONTROL 设备→页面，payload 是 UTF-8 JSON
//   kind 3 INPUT   页面→设备，payload 是 UTF-8 JSON
//   kind 4 ACK     页面→设备，payload 空，seq 是画完的帧号
// 画面不走 base64：拿到字节直接 createImageBitmap。
//
// 坐标用视口归一化值 [0,1]。平台只转发字节，页面侧自己解包头。

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const KIND_FRAME = 1;
const KIND_CONTROL = 2;
const KIND_INPUT = 3;
const KIND_ACK = 4;
const HEADER_BYTES = 13;

// ACK 看门狗：帧画不完也要在窗口期内确认。页面在窗口不可见时可能画不完
// （画布不绘制、解码卡住），不确认的话设备端 30 秒后把这个订阅者当僵尸
// 摘掉 → 流断 → 页面报 Byte stream disconnected（画面闪断 + 报错）。
export const ACK_WATCHDOG_MS = 1500;

// 首帧看门狗：流握手成功但一帧都没画出来时（Chrome 合成器停帧/起停竞态），
// 到点主动重开流，不能让用户永远卡在「连接中」。只盯首帧，静态页出首帧后不受影响。
export const FIRST_FRAME_TIMEOUT_MS = 6000;

// 断流后自己接回来的退避：1s / 2s / 4s，不等下一轮轮询。
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 4000;

const modifiers = event => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0)
  | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

// 坐标钳到 [0,1]：设备端严格校验归一化坐标，越界直接报错。
const clamp01 = value => (value < 0 ? 0 : value > 1 ? 1 : value);

// 设备可连：启用 + 心跳新鲜 + RTC 可用（与 browser/cua 包同口径）。
export const deviceReady = host => host.status === 'enabled'
  && (!host.last_seen || Date.now() - Date.parse(host.last_seen) < 40000)
  && !!host.caps?.transports?.rtc?.enabled
  && (!host.caps?.transports?.rtc?.protocol || host.caps.transports.rtc.protocol === 'aic/1');

// 设备不可用的原因（侧栏右侧的备注）。
export const deviceUnavailable = host => {
  if (host.status && host.status !== 'enabled') return 'disabled';
  if (host.last_seen && Date.now() - Date.parse(host.last_seen) >= 40000) return 'offline';
  return 'unavailable';
};

// browserCall 在设备上跑一个 browser 工具：命令走设备执行通道，参数走 stdin
// （与 browser 包的 browserCall 同一形状）。
export const browserCall = async (connection, tool, args = {}) => {
  if (!/^[a-zA-Z0-9_.-]+$/.test(tool)) throw new Error('Invalid browser command');
  const out = await connection.execCall(`browser ${tool} --input - --json`, {stdin: JSON.stringify(args)});
  if (!out.content) throw new Error(out.attrs?.stderr || 'browser command returned no result');
  const result = JSON.parse(out.content);
  const code = out.attrs?.exit_code;
  const failed = result.isError || (code !== undefined && String(code) !== '0');
  const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (failed) throw new Error(text || out.attrs?.stderr || 'browser command failed');
  return text ? JSON.parse(text) : null;
};

// BrowserDirectory 只持有公共设备连接器交来的当前连接与页面清单。
export class BrowserDirectory {
  constructor(hosts, changed = () => {}) {
    this.hosts = hosts;
    this.changed = changed;
    this.connections = new Map();
    this.rows = [];
    this.hostId = '';
    this.generation = 0;
    this.closed = false;
  }

  clear() {
    this.generation++;
    this.hostId = '';
    const connections = [...this.connections.values()];
    this.connections.clear();
    this.rows = [];
    for (const connection of connections) connection.close().catch(() => {});
    this.changed(this.rows);
  }

  async connect(host, connection) {
    const generation = ++this.generation;
    const previous = [...this.connections.values()];
    this.connections.clear();
    for (const item of previous) {
      if (item !== connection) item.close().catch(() => {});
    }
    if (this.closed || generation !== this.generation) return;
    this.hostId = host.id;
    this.connections.set(host.id, connection);
    const row = {
      id: host.id,
      name: host.name || host.hostname || host.id,
      status: 'connecting',
      error: '',
      pages: [],
    };
    this.rows = [row];
    this.changed(this.rows);
    try {
      row.pages = await this.listPages(host.id);
      if (this.closed || generation !== this.generation) return;
      row.status = 'ready';
      row.error = '';
    } catch (error) {
      if (this.closed || generation !== this.generation) return;
      row.status = 'error';
      row.error = error.message;
    }
    this.changed(this.rows);
  }

  async refresh() {
    if (this.pending) return this.pending;
    this.pending = this.load().finally(() => { this.pending = null; });
    return this.pending;
  }

  async load() {
    const generation = this.generation;
    const row = this.rows[0];
    const connection = this.connections.get(this.hostId);
    if (!row || !connection) return this.rows;
    try {
      if (connection.closed) throw new Error('device_not_ready');
      const pages = await this.listPages(this.hostId);
      if (this.closed || generation !== this.generation) return this.rows;
      row.pages = pages;
      row.status = 'ready';
      row.error = '';
    } catch (error) {
      if (this.closed || generation !== this.generation) return this.rows;
      row.status = 'error';
      row.error = error.message;
    }
    this.changed(this.rows);
    return this.rows;
  }

  // listPages 读当前设备页面标签（CDP 的 Target 域）。
  async listPages(hostId) {
    const connection = this.connections.get(hostId);
    if (!connection) throw new Error('device_not_ready');
    const targets = await browserCall(connection, 'targets', {});
    const infos = (targets && targets.targetInfos) || [];
    return infos
      .filter(t => t.type === 'page')
      .map(t => ({ id: t.targetId, title: t.title || '', url: t.url || '' }));
  }

  connection(hostId) { return this.connections.get(hostId); }

  async close() {
    this.closed = true;
    this.generation++;
    const connections = [...this.connections.values()];
    this.connections.clear();
    await Promise.all(connections.map(c => c.close().catch(() => {})));
  }
}

// BrowserViewer 把设备推来的帧画到画布上，并把人工输入送回设备。
export class BrowserViewer {
  constructor(canvas, keyboard, { connection, changed, firstFrameTimeoutMs = FIRST_FRAME_TIMEOUT_MS }) {
    this.canvas = canvas;
    this.keyboard = keyboard;
    this.changed = changed;
    this.closed = false;
    this.buffer = new Uint8Array(0);
    this.latest = null;
    this.drawing = false;
    this.keys = new Map();
    this.listeners = [];
    this.move = null;
    this.moveTimer = null;
    // 滚轮本地合并：pendingWheel 只保留一份累积值（保留最新坐标/modifiers）。
    this.pendingWheel = null;
    this.wheelTimer = null;
    // 拥塞静默丢弃的连续输入计数（不报 error，只留作诊断参考）。
    this.droppedInput = 0;
    this.profile = 'balanced';
    // 确认看门狗：这一帧还没画完时的兜底确认。
    this.ackTimer = null;
    this.ackSeq = null;
    // 帧率与输入延迟的自测：帧率是端到端收到的帧率，输入延迟是
    // 「发出输入→设备回执」的往返毫秒数（滚动卡不卡就看它）。
    this.frameCount = 0
    this.frameWindowStart = performance.now()
    this.lastFps = -1
    this.inputSeq = 0
    this.inputSentAt = new Map()
    this.stream = connection.openStream({
      command: 'browser',
      name: 'view',
      onData: bytes => this.receive(bytes),
      onClose: error => {
        if (this.closed) return;
        this.close();
        // 流断了不是错误：会话层自己重连（退避），这里只报事实。
        this.changed({ closed: true, reason: error?.message || 'disconnected' });
      },
    });
    // 页面不活跃就放掉流：隐藏的 tab 不用让设备给它推帧（多开 tab 时这是
    // 页面卡顿的主因），页面回来时自己建新的流。
    this.onVisibility = () => {
      if (document.hidden) this.close();
    };
    document.addEventListener('visibilitychange', this.onVisibility);
    this.bind();
    this.fpsTimer = setInterval(() => this.reportFps(), 500);
    this.firstFrameTimer = firstFrameTimeoutMs > 0 ? setTimeout(() => {
      this.firstFrameTimer = null;
      if (this.closed || this.reportedLive) return;
      this.close();
      this.changed({ closed: true, reason: 'first_frame_timeout' });
    }, firstFrameTimeoutMs) : null;
  }

  // reportFps 每 500ms 算一次收到的帧率：画面是停是动、掉不掉帧，一眼可见。
  reportFps() {
    if (this.closed) return
    const now = performance.now()
    const elapsed = (now - this.frameWindowStart) / 1000
    if (elapsed < 0.25) return
    const fps = Math.round(this.frameCount / elapsed)
    this.frameCount = 0
    this.frameWindowStart = now
    if (fps === this.lastFps) return
    this.lastFps = fps
    this.changed({ fps })
  }

  async ready() {
    await this.stream.ready;
    return this;
  }

  // 包一层协议头：[u8 kind][u32 payloadLen][u64 seq][payload]。
  packet(kind, seq, payload) {
    const out = new Uint8Array(HEADER_BYTES + payload.length);
    const view = new DataView(out.buffer);
    view.setUint8(0, kind);
    view.setUint32(1, payload.length);
    view.setBigUint64(5, BigInt(seq));
    out.set(payload, HEADER_BYTES);
    return out;
  }

  // bufferedAmount 读取底层 DataChannel 缓冲字节数：ByteStream 提供则用之，
  // 旧 mock / 旧实现没有该属性时按 0 处理。
  bufferedAmount() {
    const n = Number(this.stream?.bufferedAmount);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  // setProfile 通过 CONTROL 包（不是 INPUT）让设备切换画质档位。
  setProfile(name) {
    if (this.closed) return false;
    const body = encoder.encode(JSON.stringify({ type: 'set_profile', profile: name }));
    return !!this.stream.send(this.packet(KIND_CONTROL, 0, body));
  }

  scheduleWheelFlush() {
    if (this.closed || this.wheelTimer) return;
    const delay = this.bufferedAmount() > 128 * 1024 ? 16 : 8;
    this.wheelTimer = setTimeout(() => {
      this.wheelTimer = null;
      this.flushWheel();
    }, delay);
  }

  flushWheel() {
    if (this.closed || !this.pendingWheel) return;
    // 链路拥塞：推迟发送，16ms 后重试；期间 wheel 事件继续合并进同一份累积值。
    if (this.bufferedAmount() > 128 * 1024) {
      this.scheduleWheelFlush();
      return;
    }
    const pending = this.pendingWheel;
    this.pendingWheel = null;
    this.send(pending);
  }

  send(message) {
    if (this.closed) return false;
    // 每个输入带一个事件号：设备合并连续事件后，回执不再与发送一一对应，
    // 只能按事件号算真实往返。
    const id = ++this.inputSeq;
    const body = encoder.encode(JSON.stringify({ ...message, id }));
    if (!this.stream.send(this.packet(KIND_INPUT, 0, body))) {
      // 拥塞丢弃时 ByteStream 返回 false 但流没关（stream.closed !== true）：
      // 连续事件（移动/滚轮）静默计数丢弃；离散事件只提示 hint，绝不误报 error。
      if (this.stream.closed !== true) {
        const continuous = message.type === 'input_mouse'
          && (message.eventType === 'mouseMoved' || message.eventType === 'mouseWheel');
        if (continuous) this.droppedInput++;
        else this.changed({ hint: 'input_dropped_congested' });
        return false;
      }
      this.changed({ error: 'send_failed' });
      return false;
    }
    this.inputSentAt.set(id, performance.now());
    // 被合并掉的事件不会有回执：表要有界，最老的直接丢。
    if (this.inputSentAt.size > 256) {
      this.inputSentAt.delete(this.inputSentAt.keys().next().value);
    }
    return true;
  }

  // ack 确认这一帧已经画完：设备据此 ack Chrome，Chrome 才会推下一帧。
  // 这是整条链路的背压：一帧在途，页面慢就掉帧，不会堆积。
  ack(seq) {
    if (this.closed) return;
    if (this.ackTimer && this.ackSeq === seq) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
      this.ackSeq = null;
    }
    this.stream.send(this.packet(KIND_ACK, seq, new Uint8Array(0)));
  }

  // armAck 给这一帧上确认看门狗：画完照旧确认，画不完到点也确认。
  //
  // 页面在窗口不可见时可能画不完（画布不绘制、解码卡住）；不确认的话设备端
  // 30 秒后把这个订阅者当僵尸摘掉 → 流断 → 画面闪断 + 报错。
  armAck(seq) {
    if (this.ackTimer) { clearTimeout(this.ackTimer); this.ackTimer = null; }
    this.ackSeq = seq;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      const pending = this.ackSeq;
      this.ackSeq = null;
      if (pending !== null && pending !== undefined) this.ack(pending);
    }, ACK_WATCHDOG_MS);
  }

  // 设备→页面：拆包头，按 kind 分发。
  receive(bytes) {
    const joined = new Uint8Array(this.buffer.length + bytes.length);
    joined.set(this.buffer, 0);
    joined.set(bytes, this.buffer.length);
    this.buffer = joined;
    while (this.buffer.length >= HEADER_BYTES) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, HEADER_BYTES);
      const kind = view.getUint8(0);
      const size = view.getUint32(1);
      const seq = view.getBigUint64(5);
      if (!size || size > 8 * 1024 * 1024) {
        this.changed({ error: 'invalid_frame' });
        this.close();
        return;
      }
      if (this.buffer.length < HEADER_BYTES + size) return;
      const payload = this.buffer.slice(HEADER_BYTES, HEADER_BYTES + size);
      this.buffer = this.buffer.slice(HEADER_BYTES + size);
      if (kind === KIND_FRAME) this.onFrame(seq, payload);
      else if (kind === KIND_CONTROL) this.onControl(payload);
    }
  }

  onFrame(seq, jpeg) {
    // 帧可能比绘制快：只保留最新的一帧，旧的直接丢，画面不滞后。
    this.latest = { seq, jpeg };
    // 先上确认看门狗：这一帧就算画不完，也会在窗口期内确认。
    this.armAck(seq);
    this.pump();
  }

  onControl(payload) {
    let message;
    try {
      message = JSON.parse(decoder.decode(payload));
    } catch (error) {
      this.changed({ error: 'invalid_frame' });
      return;
    }
    if (message.type === 'profile') {
      // 设备确认/广播当前画质档位：同步回显（多开页面也能保持一致）。
      if (typeof message.profile === 'string' && message.profile) {
        this.profile = message.profile;
        this.changed({ profile: message.profile });
      }
    } else if (message.type === 'input') {
      const id = message.id || 0;
      const sent = id ? this.inputSentAt.get(id) : 0;
      const inputMs = sent ? Math.round(performance.now() - sent) : 0;
      // 比它早的事件要么已回执、要么被合并掉了，都不用再留。
      if (id) {
        for (const key of this.inputSentAt.keys()) {
          if (key > id) break;
          this.inputSentAt.delete(key);
        }
      }
      this.changed({ ack: message, inputMs });
    } else if (message.type === 'error') {
      // 输入类错误只是这一次输入没派发出去（坐标越界、输入类型不认识），
      // 画面链路本身还活着：提示一句就放过，不能拆流——拆流就是画面闪一下
      // 加一个报错，用户看到的是「浏览器坏了」。
      if (message.scope === 'input') {
        this.changed({ hint: message.error || 'input_failed' });
        return;
      }
      this.changed({ error: message.error || 'device_error' });
    }
  }

  async pump() {
    if (this.drawing || this.closed) return;
    this.drawing = true;
    try {
      while (this.latest && !this.closed) {
        const frame = this.latest;
        this.latest = null;
        await this.draw(frame);
      }
    } finally {
      this.drawing = false;
    }
  }

  async draw(frame) {
    if (!frame) return;
    // 拿到的是裸 JPEG 字节：直接进 Blob，不用 base64 也不用 JSON。
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([frame.jpeg], { type: 'image/jpeg' }));
    } catch (error) {
      // 解码失败也要确认：否则这一帧一直挂着，设备侧要等超时才放行下一帧，
      // 整条画面链路会卡成 0.2fps（2026-10-30 实测）。
      // 这一帧是坏的，不是链路坏了：只提示，不拆流。
      this.changed({ hint: `decode_failed: ${error?.message || error}` });
      this.ack(frame.seq);
      return;
    }
    try {
      if (this.closed) return;
      // 尺寸不变就不要重设：重设 canvas.width/height 会清空并重新分配
      // 画布，每帧都做会把页面拖卡。
      if (this.canvas.width !== bitmap.width) this.canvas.width = bitmap.width;
      if (this.canvas.height !== bitmap.height) this.canvas.height = bitmap.height;
      this.canvas.getContext('2d').drawImage(bitmap, 0, 0);
      // fps 读数的数据源：只数真正画出来的帧（解码失败的不算）。
      this.frameCount++;
      // live 只报一次：每帧都报会把整页拉进响应式重渲染（渲染开销比解码还大）。
      if (!this.reportedLive) {
        if (this.firstFrameTimer) { clearTimeout(this.firstFrameTimer); this.firstFrameTimer = null; }
        this.reportedLive = true;
        this.changed({ live: true });
      }
    } finally {
      bitmap.close();
      // 画完才 ack：设备→Chrome 的节奏由页面消费速度决定。
      this.ack(frame.seq);
    }
  }

  mouse(event, eventType) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const button = ['left', 'middle', 'right'][event.button] || 'none';
    return {
      type: 'input_mouse',
      eventType,
      // 坐标钳到 [0,1]：按下了鼠标（指针被捕获）再拖出画布时，事件仍然发到
      // 画布上，坐标会越界；设备端严格校验，越界就报错并打断画面。
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
      button,
      buttons: event.buttons || 0,
      clickCount: eventType === 'mouseMoved' ? 0 : (event.detail || 1),
      modifiers: modifiers(event),
    };
  }

  bind() {
    const canvas = this.canvas;
    const keyboard = this.keyboard;
    const on = (node, name, fn, options) => {
      node.addEventListener(name, fn, options);
      this.listeners.push(() => node.removeEventListener(name, fn, options));
    };
    on(canvas, 'pointerdown', event => {
      event.preventDefault();
      keyboard.focus({ preventScroll: true });
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
      const message = this.mouse(event, 'mousePressed');
      if (message) this.send(message);
    });
    on(canvas, 'pointerup', event => {
      event.preventDefault();
      const message = this.mouse(event, 'mouseReleased');
      if (message) this.send(message);
    });
    on(canvas, 'pointermove', event => {
      this.move = this.mouse(event, 'mouseMoved');
      if (this.moveTimer) return;
      this.moveTimer = setTimeout(() => {
        this.moveTimer = null;
        if (this.move) {
          // 悬停移动可丢：缓冲积压超过 64KB 时跳过本次发送。
          if (this.bufferedAmount() > 64 * 1024) this.droppedInput++;
          else this.send(this.move);
          this.move = null;
        }
      }, 30);
    });
    on(canvas, 'contextmenu', event => event.preventDefault());
    on(canvas, 'wheel', event => {
      event.preventDefault();
      const message = this.mouse(event, 'mouseWheel');
      if (!message) return;
      const step = event.deltaMode === 1 ? 16 : 1;
      const dx = event.deltaX * step;
      const dy = event.deltaY * step;
      if (this.pendingWheel) {
        this.pendingWheel = {
          ...message,
          button: 'none',
          deltaX: this.pendingWheel.deltaX + dx,
          deltaY: this.pendingWheel.deltaY + dy,
        };
      } else {
        this.pendingWheel = { ...message, button: 'none', deltaX: dx, deltaY: dy };
      }
      this.scheduleWheelFlush();
    }, { passive: false });
    on(keyboard, 'keydown', event => {
      if (event.isComposing || event.key === 'Process' || event.key === 'Dead') return;
      // 可打印字符走 text 通道（insertText）：中文与粘贴不丢字。
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
      event.preventDefault();
      const message = {
        type: 'input_keyboard',
        eventType: 'keyDown',
        key: event.key,
        code: event.code,
        modifiers: modifiers(event),
        windowsVirtualKeyCode: event.keyCode,
      };
      this.keys.set(event.code, message);
      this.send(message);
    });
    on(keyboard, 'keyup', event => {
      const message = this.keys.get(event.code);
      if (!message) return;
      event.preventDefault();
      this.keys.delete(event.code);
      this.send({ ...message, eventType: 'keyUp', modifiers: modifiers(event) });
    });
    on(keyboard, 'input', event => {
      if (event.isComposing) return;
      const value = keyboard.value;
      if (!value) return;
      keyboard.value = '';
      this.send({ type: 'text', text: value });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.moveTimer) clearTimeout(this.moveTimer);
    if (this.wheelTimer) { clearTimeout(this.wheelTimer); this.wheelTimer = null; }
    this.pendingWheel = null;
    if (this.ackTimer) { clearTimeout(this.ackTimer); this.ackTimer = null; }
    if (this.firstFrameTimer) { clearTimeout(this.firstFrameTimer); this.firstFrameTimer = null; }
    if (this.fpsTimer) { clearInterval(this.fpsTimer); this.fpsTimer = null; }
    if (this.onVisibility) {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = null;
    }
    for (const remove of this.listeners) remove();
    this.listeners = [];
    this.stream.close();
    this.keyboard.value = '';
  }
}

// BrowserSession 只有一份选中状态。所有动作按点击顺序串行，页面级调用
// 显式携带 host/target；后台列表刷新不得在动作期间抢走选择。
export class BrowserSession {
  constructor(hosts, changed = () => {}) {
    this.hosts = hosts;
    this.changed = changed;
    this.state = {
      devices: [], selectedHostId: '', selectedPageId: '', pageUrl: '',
      live: false, dialog: null, dialogText: '', busy: false, refreshing: false, status: '',
      hint: '', fps: 0, inputMs: 0, profile: 'balanced', streamOpen: false, lastError: '',
    };
    this.directory = new BrowserDirectory(hosts, rows => this.onRows(rows));
    this.pageByHost = new Map();
    this.queue = Promise.resolve();
    this.viewer = null;
    this.viewerConnection = null;
    this.closed = false;
    // 路由激活状态：页面被缓存停用（route deactive）时，轮询、重连与画面流
    // 都要停下来，恢复时再按当前状态接回来。默认 true：不接页面生命周期的
    // 调用方保持旧行为（页面会显式驱动 setActive）。
    this.active = true;
    this.timer = null;
    this.pollInterval = 3000;
    // 可见性：null = 还没探过（不拦流），true/false = 平台窗口当前可见。
    this.visible = null;
    this.viewObserver = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.firstFrameTimeoutMs = FIRST_FRAME_TIMEOUT_MS;
  }

  device(hostId = this.state.selectedHostId) {
    return this.state.devices.find(row => row.id === hostId);
  }

  page(hostId = this.state.selectedHostId, pageId = this.state.selectedPageId) {
    return this.device(hostId)?.pages.find(item => item.id === pageId);
  }

  connection(hostId = this.state.selectedHostId) {
    return this.directory.connection(hostId);
  }

  onRows(rows) {
    const prevRow = this.device();
    const prevIds = prevRow && prevRow.status === 'ready' ? new Set(prevRow.pages.map(p => p.id)) : null;
    this.state.devices = rows.map(row => ({ ...row, pages: [...row.pages] }));
    if (!this.device()) {
      this.state.selectedPageId = '';
      this.state.pageUrl = '';
    }
    // 人在画面里点了 target=_blank 链接时浏览器会新开并切到新标签；若不及时跟过去，
    // viewer 会死盯着被切到后台的旧标签（隐藏标签不出帧）。只跟随恰好新增 1 页的轮询，
    // 首次载入/批量新增/动作进行中不抢选择。
    const nextRow = this.device();
    let openedId = '';
    if (prevIds && nextRow && prevRow.id === nextRow.id && !this.state.busy && !this.closed) {
      const added = nextRow.pages.filter(p => !prevIds.has(p.id));
      if (added.length === 1 && added[0].id !== this.state.selectedPageId) openedId = added[0].id;
    }
    this.ensureSelection();
    this.syncViewer();
    this.changed(this.state);
    if (openedId) this.selectWindow(nextRow.id, openedId).catch(() => {});
  }

  // 只有空闲列表刷新才能修复外部关闭造成的失效选择。动作期间的旧列表
  // 只更新展示，不把新建/刚选择的 target 换回第一页。
  ensureSelection() {
    if (this.closed || this.state.busy) return;
    const device = this.device();
    if (!device || device.status !== 'ready') return;
    const selected = this.page();
    if (selected) {
      this.state.pageUrl = selected.url || '';
      return;
    }
    // 已有选择突然不在列表里，可能是动作前后返回的旧快照。重新拉最新
    // targets 确认，不能直接回退到第一页。
    if (this.state.selectedPageId) {
      this.confirmSelection(device.id, this.state.selectedPageId);
      return;
    }
    const next = this.pageByHost.get(device.id);
    const page = device.pages.find(item => item.id === next) || device.pages[0];
    if (page) this.selectWindow(device.id, page.id);
  }

  confirmSelection(hostId, pageId) {
    return this.act(async () => {
      await this.refreshPages(hostId);
      if (this.state.selectedHostId !== hostId || this.state.selectedPageId !== pageId) return;
      const selected = this.page(hostId, pageId);
      if (selected) {
        this.state.pageUrl = selected.url || '';
        this.changed(this.state);
        return;
      }
      const preferred = this.pageByHost.get(hostId);
      const next = this.device(hostId)?.pages.find(item => item.id === preferred) || this.device(hostId)?.pages[0];
      if (next) {
        await this.call('attach', { target_id: next.id }, hostId);
        this.state.selectedPageId = next.id;
        this.pageByHost.set(hostId, next.id);
        this.state.pageUrl = next.url || '';
      } else {
        this.state.selectedPageId = '';
        this.state.pageUrl = '';
      }
      this.syncViewer();
      this.changed(this.state);
    });
  }

  selectHost(hostId) {
    if (this.closed || hostId === this.state.selectedHostId) return;
    this.state.selectedHostId = hostId || '';
    this.state.selectedPageId = '';
    this.state.pageUrl = '';
    this.state.dialog = null;
    this.state.status = '';
    this.stopViewer();
    this.directory.clear();
    this.changed(this.state);
  }

  async connectDevice(host, connection) {
    if (this.closed || !host || !connection) return;
    this.state.selectedHostId = host.id;
    this.state.selectedPageId = '';
    this.state.pageUrl = '';
    this.state.dialog = null;
    this.state.status = '';
    this.stopViewer();
    await this.directory.connect(host, connection);
    if (this.closed || this.state.selectedHostId !== host.id) return;
    await this.queue;
    await this.updateDialog();
  }

  async refresh({ retryFailed = false } = {}) {
    if (this.state.refreshing || this.closed) return;
    this.state.refreshing = true;
    this.changed(this.state);
    try {
      await this.directory.refresh({ retryFailed });
      if (this.closed) return;
      await this.updateDialog();
    } catch (error) {
      this.state.status = String(error?.message || error);
    } finally {
      this.state.refreshing = false;
      this.changed(this.state);
    }
  }

  // 等被关闭的 target 从 targets 列表消失（至多 ~2s；beforeunload 拖住时
  // 按现状继续，不阻塞后续操作）。
  async waitTargetGone(hostId, pageId) {
    for (let i = 0; i < 20; i++) {
      await this.refreshPages(hostId);
      if (!this.device(hostId)?.pages.some(p => p.id === pageId)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  async refreshPages(hostId) {
    const pages = await this.directory.listPages(hostId);
    this.state.devices = this.state.devices.map(row => row.id === hostId ? { ...row, pages } : row);
    const selected = this.page(hostId);
    if (selected && hostId === this.state.selectedHostId) this.state.pageUrl = selected.url || '';
  }

  attachViewer(canvas, keyboard) {
    this.canvas = canvas;
    this.keyboard = keyboard;
    this.observeVisibility();
    this.syncViewer();
  }

  // setActive 跟随页面路由的 active/deactive：
  // 停用（缓存路由被切走、标签页隐藏）时不再轮询设备、不再重连、不再占着设备
  // 的画面流；恢复时按当前 document 与 [data-view-visible] 状态接回来。
  //
  // 设备连接的所有权在公共连接器（<widgets-host-connector>）上：连接器停用时
  // 自己关连接，恢复时重新交付一条新连接。这里只管自己的轮询、流与重连。
  setActive(active) {
    if (this.closed) return;
    this.active = !!active;
    if (this.active) this.resumeActive();
    else this.suspendActive();
  }

  resumeActive() {
    if (this.closed || !this.active) return;
    this.startPolling(this.pollInterval);
    // 连接器交付新连接后会重新走 connectDevice → 刷新 targets → 同步画面；
    // 这里先同步一次：连接还活着时（例如只是文档重新可见）画面立刻回来。
    this.syncViewer();
  }

  suspendActive() {
    this.stopPolling();
    this.cancelReconnect();
    this.stopViewer();
  }

  cancelReconnect() {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.reconnectAttempt = 0;
  }

  // 可见性：标签页隐藏（document.hidden）或平台窗口被隐藏/最小化
  // （窗口盒子上的 data-view-visible=false）时，都不该占着设备的画面流。
  //
  // 看不见还占着流有两个坏处：设备一直合成帧（费 CPU）；页面也可能因为画布
  // 不绘制而不确认，30 秒后被设备判成僵尸断流（画面闪断 + 报错）。
  observeVisibility() {
    const win = this.canvas?.closest?.('[data-view-visible]');
    const update = () => {
      const visible = !document.hidden && (!win || win.dataset.viewVisible !== 'false');
      if (visible === this.visible) return;
      this.visible = visible;
      if (visible) this.syncViewer();
      else this.stopViewer();
    };
    if (win && typeof MutationObserver !== 'undefined') {
      this.viewObserver = new MutationObserver(update);
      this.viewObserver.observe(win, { attributes: true, attributeFilter: ['data-view-visible'] });
    }
    document.addEventListener('visibilitychange', update);
    this.onVisibility = update;
    update();
  }

  syncViewer() {
    const connection = this.connection();
    // 路由停用时不占着设备的画面流；连接已被连接器释放（closed）也不开新流。
    if (!this.active || !this.canvas || !keyboardReady(this) || !connection || connection.closed) { this.stopViewer(); return; }
    // 看不见就不占着设备的画面流（可见性恢复时自己接回来）。
    if (this.visible === false) { this.stopViewer(); return; }
    // 没有选中页（全部标签已关）不开流：设备不该对着死页面推帧。
    if (!this.state.selectedPageId) { this.stopViewer(); return; }
    if (this.viewer && !this.viewer.closed && this.viewerConnection === connection) return;
    this.stopViewer();
    this.viewerConnection = connection;
    // 流断过之后重新建流（页面活着就自己建）：上一次的错误提示先清掉。
    this.state.status = '';
    this.viewer = new BrowserViewer(this.canvas, this.keyboard, {
      connection, changed: event => this.onStream(event),
      firstFrameTimeoutMs: this.firstFrameTimeoutMs,
    });
    this.state.streamOpen = true;
  }

  // setProfile 让当前画面流切到指定档位；页面未选中或流未打开时不发。
  setProfile(name) {
    if (this.closed || !this.state.selectedPageId || !this.viewer || this.viewer.closed) return false;
    if (!['saver', 'balanced', 'sharp'].includes(name)) return false;
    return this.viewer.setProfile(name);
  }

  // diagnosticReport 汇总脱敏诊断（URL 只保留 origin，去掉 query/hash 防 token 泄漏）。
  async diagnosticReport() {
    const connection = this.connection();
    const device = this.device();
    const page = this.page();
    let castStats = null;
    let castError = '';
    if (connection && !connection.closed) {
      try { castStats = await browserCall(connection, 'cast_stats', {}); }
      catch (error) { castError = String(error?.message || error); }
    }
    return buildDiagnosticReport({
      ua: globalThis.navigator?.userAgent || 'unknown',
      hardwareConcurrency: globalThis.navigator?.hardwareConcurrency || 0,
      hostId: this.state.selectedHostId,
      deviceStatus: device?.status || 'unknown',
      connected: !!(connection && !connection.closed),
      selectedPageId: this.state.selectedPageId,
      title: page?.title || '',
      origin: safeOrigin(page?.url || this.state.pageUrl),
      live: this.state.live,
      fps: this.state.fps,
      inputMs: this.state.inputMs,
      profile: this.state.profile,
      lastError: this.state.lastError || '',
      hint: this.state.hint || '',
      castStats, castError,
    });
  }

  // scheduleReconnect 流断了自己接回来：退避 1s / 2s / 4s，不等下一轮轮询。
  scheduleReconnect() {
    // 路由停用期间不安排重连：恢复时由 resumeActive 重新建流。
    if (this.closed || !this.active || this.reconnectTimer) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.syncViewer();
    }, delay);
  }

  stopViewer() {
    if (this.viewer) { this.viewer.close(); this.viewer = null; }
    this.viewerConnection = null;
    this.state.streamOpen = false;
    this.state.live = false;
    this.state.fps = 0;
    this.state.inputMs = 0;
  }

  // reopenStream 主动重开当前流（手动刷新或恢复时流未出画）；连接死了仍由连接器换连接后驱动。
  reopenStream() {
    if (this.closed || !this.active) return;
    this.cancelReconnect();
    this.stopViewer();
    this.syncViewer();
  }

  onStream(event) {
    // 帧率与输入延迟：header 上的自测读数。
    let dirty = false;
    if (event.fps !== undefined && event.fps !== this.state.fps) {
      this.state.fps = event.fps;
      dirty = true;
    }
    if (event.inputMs !== undefined && event.inputMs !== this.state.inputMs) {
      this.state.inputMs = event.inputMs;
      dirty = true;
    }
    if (event.profile && event.profile !== this.state.profile) {
      this.state.profile = event.profile;
      dirty = true;
    }
    if (event.live) { this.state.live = true; this.reconnectAttempt = 0; this.changed(this.state); return; }
    // 输入类错误只提示：画面链路还活着，拆流就是画面闪一下加一个报错。
    if (event.hint) {
      this.state.hint = String(event.hint);
      this.changed(this.state);
      return;
    }
    // 流断了：自己接回来（退避重连），不当错误报。
    if (event.closed) {
      // 断流的原因不弹窗（会自己恢复），但要留痕：控制台可查。
      console.warn('browser: stream closed, reconnecting:', event.reason || 'disconnected');
      this.state.live = false;
      this.state.status = '';
      this.stopViewer();
      this.scheduleReconnect();
      this.changed(this.state);
      return;
    }
    if (event.error) {
      this.state.live = false;
      this.state.status = String(event.error);
      this.state.lastError = this.state.status;
      this.stopViewer();
      // 会话级/起流错误同样退避重试：一次失败不该让画面永久停摆。
      this.scheduleReconnect();
      this.changed(this.state);
      return;
    }
    if (dirty) this.changed(this.state);
  }

  // 动作不丢弃：快速 A→B 会依次完成，最终一定是 B。异常进入统一状态，
  // 不产生未处理 rejection，也不留下半更新的选中项。
  act(fn) {
    if (this.closed) return this.queue;
    let queued;
    const run = async () => {
      if (this.closed) return;
      this.state.busy = true;
      this.state.status = '';
      this.changed(this.state);
      try {
        return await fn();
      } catch (error) {
        this.state.status = String(error?.message || error);
        this.state.lastError = this.state.status;
        this.changed(this.state);
        return undefined;
      } finally {
        if (this.queue === queued) {
          this.state.busy = false;
          this.changed(this.state);
        }
      }
    };
    queued = this.queue.then(run, run);
    this.queue = queued;
    return queued;
  }

  async call(tool, args, hostId = this.state.selectedHostId) {
    const connection = this.connection(hostId);
    if (!connection) throw new Error('device_not_ready');
    return browserCall(connection, tool, args);
  }

  async cdp(method, params, targetId = '', hostId = this.state.selectedHostId) {
    const args = { method, params };
    if (targetId) args.target_id = targetId;
    return this.call('cdp', args, hostId);
  }

  async selectWindow(hostId, pageId) {
    return this.act(async () => {
      await this.call('attach', { target_id: pageId }, hostId);
      this.state.selectedHostId = hostId;
      this.state.selectedPageId = pageId;
      this.pageByHost.set(hostId, pageId);
      await this.refreshPages(hostId);
      this.state.pageUrl = this.page(hostId, pageId)?.url || '';
      this.syncViewer();
      this.changed(this.state);
    });
  }

  selectPage(pageId) {
    return this.selectWindow(this.state.selectedHostId, pageId);
  }

  selectDevice(hostId) {
    const preferred = this.pageByHost.get(hostId);
    const device = this.device(hostId);
    const page = device?.pages.find(item => item.id === preferred) || device?.pages[0];
    if (!page) {
      return this.act(async () => {
        this.state.selectedHostId = hostId;
        this.state.selectedPageId = '';
        this.state.pageUrl = '';
        this.syncViewer();
        this.changed(this.state);
      });
    }
    return this.selectWindow(hostId, page.id);
  }

  createPage(hostId = this.state.selectedHostId, url = 'about:blank') {
    return this.act(async () => {
      const result = await this.cdp('Target.createTarget', { url, background: true }, '', hostId);
      if (!result?.targetId) throw new Error('Target.createTarget returned no targetId');
      await this.call('attach', { target_id: result.targetId }, hostId);
      this.state.selectedHostId = hostId;
      this.state.selectedPageId = result.targetId;
      this.pageByHost.set(hostId, result.targetId);
      await this.refreshPages(hostId);
      this.state.pageUrl = this.page(hostId, result.targetId)?.url || '';
      this.syncViewer();
      this.changed(this.state);
    });
  }

  closePage(hostId, pageId) {
    return this.act(async () => {
      await this.cdp('Target.closeTarget', { targetId: pageId }, '', hostId);
      // closeTarget 异步生效：getTargets 可能还返回正在关闭的页面，立刻拿
      // 旧列表去 attach 会报 No target with given id found。先等它从列表消失。
      await this.waitTargetGone(hostId, pageId);
      if (hostId === this.state.selectedHostId && pageId === this.state.selectedPageId) {
        const next = this.device(hostId)?.pages[0];
        if (next) {
          await this.call('attach', { target_id: next.id }, hostId);
          this.state.selectedPageId = next.id;
          this.pageByHost.set(hostId, next.id);
        } else {
          this.state.selectedPageId = '';
        }
      }
      if (hostId === this.state.selectedHostId) {
        this.state.pageUrl = this.page(hostId)?.url || '';
      }
      this.syncViewer();
      this.changed(this.state);
    });
  }

  navigate(url) {
    const raw = String(url ?? '').trim();
    if (!raw) return this.queue;
    const target = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : 'https://' + raw;
    const hostId = this.state.selectedHostId;
    const pageId = this.state.selectedPageId;
    if (!pageId) return this.createPage(hostId, target);
    return this.act(async () => {
      await this.call('navigate', { url: target, target_id: pageId }, hostId);
      await this.refreshPages(hostId);
      this.state.pageUrl = this.page(hostId, pageId)?.url || '';
      this.changed(this.state);
    });
  }

  reload() {
    const hostId = this.state.selectedHostId;
    const pageId = this.state.selectedPageId;
    return this.act(async () => {
      await this.cdp('Page.reload', {}, pageId, hostId);
      await this.refreshPages(hostId);
      this.changed(this.state);
    });
  }

  goBack() { return this.history(-1); }
  goForward() { return this.history(1); }

  history(step) {
    const hostId = this.state.selectedHostId;
    const pageId = this.state.selectedPageId;
    return this.act(async () => {
      const history = await this.cdp('Page.getNavigationHistory', {}, pageId, hostId);
      const entries = history?.entries || [];
      const index = Number(history?.currentIndex || 0) + step;
      if (index < 0 || index >= entries.length) return;
      await this.cdp('Page.navigateToHistoryEntry', { entryId: entries[index].id }, pageId, hostId);
      await this.refreshPages(hostId);
      this.state.pageUrl = this.page(hostId, pageId)?.url || '';
      this.changed(this.state);
    });
  }

  async updateDialog() {
    const connection = this.connection();
    if (!connection) return;
    try {
      const status = await browserCall(connection, 'dialog_status', {});
      if (status?.hasDialog) {
        if (!this.state.dialog || this.state.dialog.message !== status.message) {
          this.state.dialogText = status.defaultPrompt || '';
        }
        this.state.dialog = { type: status.type, message: status.message };
      } else this.state.dialog = null;
    } catch (error) {
      // 下一轮轮询重试。
    }
  }

  answerDialog(accept) {
    const hostId = this.state.selectedHostId;
    const pageId = this.state.selectedPageId;
    return this.act(async () => {
      await this.call('dialog_answer', { accept, text: this.state.dialogText, target_id: pageId }, hostId);
      this.state.dialog = null;
      this.changed(this.state);
    });
  }

  // startPolling 定时刷新设备页面清单与对话框状态。轮询只在路由激活时跑：
  // 停用后连设备都不碰，恢复后重新开始。
  startPolling(interval = 3000) {
    this.pollInterval = interval;
    if (this.closed || !this.active || this.timer) return;
    const tick = async () => {
      this.timer = null;
      if (this.closed || !this.active) return;
      await this.refresh().catch(() => {});
      if (this.closed || !this.active) return;
      this.timer = setTimeout(tick, interval);
    };
    this.timer = setTimeout(tick, interval);
  }

  stopPolling() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  dispose() {
    this.closed = true;
    this.stopPolling();
    this.cancelReconnect();
    if (this.viewObserver) { this.viewObserver.disconnect(); this.viewObserver = null; }
    if (this.onVisibility) {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = null;
    }
    this.stopViewer();
    this.directory.close();
  }
}

// keyboardReady 画布与键盘输入框都在才挂画面。
const keyboardReady = session => !!(session.canvas && session.keyboard);

// safeOrigin 只保留 URL 的 origin（协议+主机+端口），绝不带 query/hash/path：
// 诊断报告可能被贴进公开 issue，query 里的 token 不能泄漏。解析失败也不回原文。
export const safeOrigin = raw => {
  const value = String(raw || '').trim();
  if (!value || value === 'about:blank') return value || '(none)';
  try {
    const url = new URL(value);
    return url.origin && url.origin !== 'null' ? url.origin : url.protocol;
  } catch {
    return '(invalid URL)';
  }
};

// buildDiagnosticReport 拼简洁的 Markdown 诊断文本（纯函数，方便脱敏测试）。
export const buildDiagnosticReport = info => {
  const statsText = info.castStats ? JSON.stringify(info.castStats, null, 2)
    : `(unavailable${info.castError ? ': ' + info.castError : ''})`;
  return [
    '## Browser Diagnostics',
    `- UA: ${info.ua}`,
    `- Hardware concurrency: ${info.hardwareConcurrency}`,
    `- Device: id=${info.hostId || '(none)'} status=${info.deviceStatus} connected=${info.connected} pageId=${info.selectedPageId || '(none)'}`,
    `- Page: title=${JSON.stringify(info.title || '')} origin=${info.origin}`,
    `- Stream: live=${info.live} fps=${info.fps} inputMs=${info.inputMs}ms profile=${info.profile}`,
    `- Last error: ${info.lastError || '(none)'}`,
    `- Last hint: ${info.hint || '(none)'}`,
    '',
    '### cast_stats',
    '```json',
    statsText,
    '```',
    '',
    '### Troubleshooting',
    '- `starved > 0`: the viewer window may be hidden or the browser tab frozen; bring the view back to the foreground and check its ack state.',
    '- `ackFailed > 0` or missing `cast_stats`: Chrome CDP connection is failing or the browser crashed; check the device browser service.',
    '- Low fps, high `dropped` ratio or high `avg_ack_rtt_ms`: the link/page is congested; switch quality to `saver` in the top bar to reduce bandwidth and decode load.',
  ].join('\n');
};
