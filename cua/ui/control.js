// CuaControl：cua_cast 第二条独立控制流（name: 'control'）客户端。
//
// 与视频流（cua/stream-v1 的 view）分离，避免输入/ACK 与视频字节在同一条有序流上排队。
// 外层包仍为 [u8 kind][u32 payloadLen BE][u64 seq BE][payload]：
//   kind 2 CONTROL 双向 UTF-8 JSON（hello / settings / set_profile / set_display /
//         get_displays / displays / input_ack / error）
//   kind 3 INPUT   页面→设备输入 JSON（设备执行后回 input_ack，带 scope=input 错误隔离）

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const KIND_CONTROL = 2;
const KIND_INPUT = 3;
const HEADER_BYTES = 13;
const MAX_PACKET_BYTES = 8 * 1024 * 1024;
const INPUT_TIMEOUT_MS = 10000;

const scopedError = (code, message, extra = {}) =>
  Object.assign(new Error(message), {code, inputScope: true, ...extra});

export class CuaControl {
  constructor({
    connection,
    sessionId = '',
    onControl = () => {},
    onState = () => {},
    reconnect = true,
  }) {
    if (!connection?.openStream) throw new Error('CuaControl requires a connection');
    this.connection = connection;
    this.sessionId = sessionId;
    this.onControl = onControl;
    this.onState = onState;
    this.reconnect = reconnect;
    this.closed = false;
    this.stream = null;
    this.buffer = new Uint8Array(0);
    this.state = 'connecting';
    this.reconnectDelay = 1000;
    this.reconnectTimer = null;
    this.nextId = 1;
    this.nextRequestId = 1;
    this.pendingInputs = new Map();
    this.pendingDisplays = new Map();
    this.metrics = {sent: 0, dropped: 0, acked: 0, errors: 0};
    this._open();
  }

  _open() {
    if (this.closed) return;
    this.state = 'connecting';
    let stream;
    try {
      stream = this.connection.openStream({
        command: 'cua_cast',
        name: 'control',
        onData: bytes => this.receive(bytes),
        onClose: error => this._onTransportClose(stream, error),
      });
    } catch (error) {
      this._scheduleReconnect(error);
      return;
    }
    this.stream = stream;
    this.buffer = new Uint8Array(0);
    Promise.resolve(stream.ready).then(() => {
      if (this.closed || this.stream !== stream) return;
      this.state = 'open';
      this.reconnectDelay = 1000;
      this._send(KIND_CONTROL, {type: 'hello', session: this.sessionId});
      this.onState({state: 'open'});
    }, error => {
      if (this.closed || this.stream !== stream) return;
      try { stream.close(); } catch {}
      this.stream = null;
      this._scheduleReconnect(error);
    });
  }

  _onTransportClose(stream, error) {
    if (this.closed || this.stream !== stream) return;
    this.stream = null;
    this.buffer = new Uint8Array(0);
    this._failPending(scopedError('input_stream_closed', error?.message || 'CUA control stream closed'));
    this._scheduleReconnect(error);
  }

  _scheduleReconnect(error) {
    if (this.closed || this.reconnectTimer) return;
    this.state = 'closed';
    this._failPending(scopedError('input_stream_unavailable', error?.message || 'CUA control stream unavailable'));
    if (!this.reconnect) {
      this.onState({state: 'closed', error: error?.message || ''});
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(5000, this.reconnectDelay * 2);
    this.onState({state: 'reconnecting', delay, error: error?.message || ''});
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._open();
    }, delay);
  }

  _failPending(error) {
    for (const entry of this.pendingInputs.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pendingInputs.clear();
    for (const entry of this.pendingDisplays.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pendingDisplays.clear();
  }

  canSendInput() {
    return !this.closed && this.state === 'open' && !!this.stream;
  }

  setSession(sessionId) {
    const next = String(sessionId || '');
    if (next === this.sessionId) return;
    this.sessionId = next;
    if (this.canSendInput()) this._send(KIND_CONTROL, {type: 'hello', session: this.sessionId});
  }

  packet(kind, payload = new Uint8Array(0)) {
    const out = new Uint8Array(HEADER_BYTES + payload.length);
    const view = new DataView(out.buffer);
    view.setUint8(0, kind);
    view.setUint32(1, payload.length);
    view.setBigUint64(5, 0n);
    out.set(payload, HEADER_BYTES);
    return out;
  }

  _send(kind, obj) {
    if (this.closed || !this.stream) return false;
    let ok = false;
    try {
      ok = this.stream.send(this.packet(kind, textEncoder.encode(JSON.stringify(obj))));
    } catch {
      ok = false;
    }
    if (!ok) this.metrics.dropped++;
    return ok;
  }

  // sendInput 离散动作（click/type_text/...）默认等 input_ack 回执以计算真实输入往返；
  // 连续动作（move/scroll）传 {ack:false} 立即完成，合并与节流经设备侧队列处理。
  sendInput(event, {ack = true} = {}) {
    if (!this.canSendInput()) {
      return Promise.reject(scopedError('input_stream_unavailable', 'CUA control stream is not ready'));
    }
    const id = event.id || this.nextId++;
    const message = {...event, id};
    if (!ack) {
      const sent = this._send(KIND_INPUT, message);
      if (sent) {
        this.metrics.sent++;
        return Promise.resolve({sent: true, id});
      }
      return Promise.reject(scopedError('input_congested', 'CUA control stream congested; input dropped'));
    }

    let timer = null;
    const promise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        this.pendingInputs.delete(id);
        reject(scopedError('input_timeout', 'CUA input acknowledgement timed out; action was not replayed'));
      }, INPUT_TIMEOUT_MS);
      this.pendingInputs.set(id, {resolve, reject, timer, sentAt: performance.now()});
      if (this.pendingInputs.size > 256) {
        const oldestKey = this.pendingInputs.keys().next().value;
        if (oldestKey !== id) {
          const oldest = this.pendingInputs.get(oldestKey);
          clearTimeout(oldest.timer);
          this.pendingInputs.delete(oldestKey);
          oldest.reject(scopedError('input_queue_full', 'Too many pending CUA inputs'));
        }
      }
    });
    if (!this._send(KIND_INPUT, message)) {
      const entry = this.pendingInputs.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingInputs.delete(id);
      }
      return Promise.reject(scopedError('input_congested', 'CUA control stream congested; input dropped'));
    }
    this.metrics.sent++;
    return promise;
  }

  sendControl(message) {
    return this._send(KIND_CONTROL, message);
  }

  getDisplays(timeoutMs = 6000) {
    if (!this.canSendInput()) {
      return Promise.reject(scopedError('input_stream_unavailable', 'CUA control stream is not ready'));
    }
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingDisplays.delete(id);
        reject(scopedError('displays_timeout', 'CUA display list request timed out'));
      }, timeoutMs);
      this.pendingDisplays.set(id, {resolve, reject, timer});
      if (!this._send(KIND_CONTROL, {type: 'get_displays', id})) {
        clearTimeout(timer);
        this.pendingDisplays.delete(id);
        reject(scopedError('input_congested', 'CUA control stream congested'));
      }
    });
  }

  receive(bytes) {
    if (this.closed) return;
    const chunk = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer);
    joined.set(chunk, this.buffer.length);
    this.buffer = joined;
    while (!this.closed && this.buffer.length >= HEADER_BYTES) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, HEADER_BYTES);
      const kind = view.getUint8(0);
      const size = view.getUint32(1);
      if (size > MAX_PACKET_BYTES) {
        this.buffer = new Uint8Array(0);
        this.onControl({type: 'error', scope: 'input', error: `Invalid control packet size ${size}`});
        return;
      }
      if (this.buffer.length < HEADER_BYTES + size) return;
      const payload = this.buffer.slice(HEADER_BYTES, HEADER_BYTES + size);
      this.buffer = this.buffer.slice(HEADER_BYTES + size);
      if (kind === KIND_CONTROL) this._onControlPayload(payload);
    }
  }

  _onControlPayload(payload) {
    let message;
    try {
      message = JSON.parse(textDecoder.decode(payload));
    } catch (error) {
      this.metrics.errors++;
      this.onControl({type: 'error', scope: 'input', error: `Invalid control JSON: ${error.message}`});
      return;
    }
    if (message.type === 'input_ack') {
      const entry = this.pendingInputs.get(message.id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingInputs.delete(message.id);
        if (message.ok === false) {
          this.metrics.errors++;
          entry.reject(scopedError('cua_input_failed', message.error || 'CUA input failed'));
        } else {
          this.metrics.acked++;
          entry.resolve({...message, inputMs: Math.round(performance.now() - entry.sentAt)});
        }
      }
      if (message.ok === false) {
        // 错误详情同时交给上层做非阻塞提示。
        this.onControl({...message, type: 'input_error', error: message.error || 'CUA input failed'});
      }
      return;
    }
    if (message.type === 'displays') {
      const entry = this.pendingDisplays.get(message.id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingDisplays.delete(message.id);
        entry.resolve(message.displays || []);
      }
    }
    this.onControl(message);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._failPending(scopedError('closed', 'CUA control closed'));
    const stream = this.stream;
    this.stream = null;
    this.buffer = new Uint8Array(0);
    try { stream?.close(); } catch {}
  }
}
