import {CuaCast} from './cast.js';
import {CuaControl} from './control.js';

const ACTIONS = new Set(['move', 'click', 'double_click', 'drag', 'scroll', 'type_text', 'press_key', 'hotkey',
  'mouse_down', 'mouse_up', 'key_down', 'key_up', 'release_input']);
const CONTINUOUS_ACTIONS = new Set(['move', 'scroll']);
const COORDINATE_ACTIONS = new Set(['move', 'click', 'double_click', 'drag', 'scroll', 'mouse_down', 'mouse_up']);
const desktop = () => ({kind: 'desktop', display_id: 'primary'});
const failure = (code, message) => Object.assign(new Error(message), {code});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
};

export function resultData(result) {
  if (result.structuredContent != null) return result.structuredContent;
  for (const item of result.content || []) {
    if (item.type !== 'text') continue;
    try { return JSON.parse(item.text); } catch {}
  }
  return {};
}

// Diagnostic messages may be displayed directly in the UI. Never include an
// execution response or an image payload, and bound even human-readable stderr.
function diagnosticText(value, depth = 0) {
  if (typeof value !== 'string' || depth > 2) return '';
  const text = value.trim();
  if (!text) return '';
  if (text.startsWith('{') || /^\[\s*(?:[\[{"\d-]|true\b|false\b|null\b|\])/.test(text)) {
    if (text.length > 4096) return '';
    try {
      const data = JSON.parse(text);
      return diagnosticText(data?.error?.message || data?.message || data?.screenshot_error
        || (typeof data?.error === 'string' ? data.error : ''), depth + 1);
    } catch { return ''; }
  }
  const safe = text.slice(0, 4096).split('\n')
    .filter(line => !/"(?:data|image|screenshot|base64)"\s*:|data:image\//i.test(line))
    .map(line => line.replace(/\b(?:base64|image|screenshot)\s*[:=]\s*\S+/gi, '[image data omitted]')
      .replace(/[A-Za-z0-9+/_=-]{64,}/g, '[encoded data omitted]'))
    .filter(line => !/^[A-Za-z0-9+/]{16,}={0,2}$/.test(line.trim()))
    .join('\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!safe || /^\[(?:encoded|image) data omitted\]$/.test(safe)) return '';
  return safe.slice(0, 640) + (safe.length > 640 || text.length > 4096 ? '… (diagnostic shortened)' : '');
}

// cuaLabel 命令标签（诊断用）：服务命令 `cua <tool>` 与工具目录命令
// `commands info cua --schema` 各给一个可读名。
function cuaLabel(command) {
  const match = command.match(/^((?:mcp (?:call|describe) )?)cua ([a-zA-Z0-9_]+)/);
  if (match) return `${match[1]}cua ${match[2]}`;
  if (/^commands info cua\b/.test(command)) return 'commands info cua';
  return 'CUA command';
}

// cuaExecRaw 执行设备命令并做传输层校验（截断 / 空输出 / 非法 JSON）；返回解析后
// 的 JSON 值与诊断上下文。MCP 工具结果（对象）与工具目录（数组）共用这段。
async function cuaExecRaw(connection, command, options) {
  const out = await connection.execCall(command, options);
  const content = typeof out.content === 'string' ? out.content : '';
  let bytes;
  const outputBytes = () => bytes ??= new TextEncoder().encode(content).byteLength;
  const label = cuaLabel(command);
  const rawExit = String(out.attrs?.exit_code ?? 'unknown');
  const exitCode = /^-?\d{1,10}$/.test(rawExit) ? rawExit : 'unknown';
  const context = () => `${label} (stdout ${outputBytes()} bytes, exit ${exitCode})`;
  const stderr = diagnosticText(out.attrs?.stderr);
  const details = stderr ? `: ${stderr}` : '';
  if ([true, 1, 'true', '1'].includes(out.attrs?.truncated)) {
    throw failure('output_truncated', `${context()}: device reported truncated command output; the response is incomplete${details}`);
  }
  if (!content) {
    if (exitCode !== '0' && stderr) throw failure('cua_error', `${context()}: ${stderr}`);
    throw failure('invalid_response', `${context()}: command returned no JSON response${details}`);
  }
  let result;
  try { result = JSON.parse(content); }
  catch {
    const hint = outputBytes() === 8 * 1024 * 1024
      ? ' The response is exactly 8 MiB and may have hit an older Pod output limit.'
      : ' The response may be incomplete or truncated.';
    throw failure('invalid_response', `${context()}: command returned invalid JSON${details}.${hint}`);
  }
  return {result, context, details, exitCode, stderr};
}

async function cuaCommand(connection, command, options) {
  const {result, context, details, exitCode, stderr} = await cuaExecRaw(connection, command, options);
  if (!result || typeof result !== 'object' || Array.isArray(result)
      || (result.content != null && !Array.isArray(result.content))) {
    throw failure('invalid_response', `${context()}: expected a valid MCP JSON object${details}`);
  }
  if (result.isError || exitCode !== '0') {
    const data = resultData(result);
    const rawCode = data?.code || data?.error?.code;
    const code = typeof rawCode === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(rawCode) ? rawCode : 'cua_error';
    const message = stderr || diagnosticText(data?.error?.message || data?.message || data?.screenshot_error)
      || (Array.isArray(result.content) ? result.content.filter(item => item.type === 'text')
        .map(item => diagnosticText(item.text)).find(Boolean) : '')
      || `${context()}: command failed`;
    throw failure(code, message);
  }
  return result;
}

// cuaToolSchema 取单个工具的 inputSchema。设备命令面：`commands info cua --schema`
// 返回该服务全部工具的原始描述（数组），按名挑出目标工具。
async function cuaToolSchema(connection, name, options) {
  const {result, context, details, exitCode} = await cuaExecRaw(connection, 'commands info cua --schema', options);
  if (!Array.isArray(result)) {
    throw failure('invalid_response', `${context()}: expected a tool list${details}`);
  }
  if (exitCode !== '0') {
    throw failure('cua_error', `${context()}: command failed${details}`);
  }
  const tool = result.find(item => item && item.name === name);
  if (!tool) throw failure('invalid_response', `${context()}: unknown tool "${name}"${details}`);
  return tool;
}

export async function cuaCall(connection, name, args = {}, options = {}) {
  if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error('Invalid CUA command');
  return cuaCommand(connection, `cua ${name} --input - --json`, {
    ...options, stdin: JSON.stringify(args),
  });
}

// A controller owns one independent CUA session, one persistent device connection
// and the primary desktop H264 stream. There is no state-screenshot fallback.
export class CuaSession {
  constructor({hosts, changed = () => {}, frame = () => {}, error = () => {},
    createCast = options => new CuaCast(options), castSupported = () => CuaCast.supported(),
    createControl = options => new CuaControl(options), hevcProbe = null,
    createSessionId = () => `ui-${globalThis.crypto.randomUUID()}`} = {}) {
    this.hosts = hosts;
    this.changed = changed;
    this.onFrame = frame;
    this.onError = error;
    this.createSessionId = createSessionId;
    this.createCast = createCast;
    this.createControl = createControl;
    this.hevcProbe = hevcProbe;
    this.castSupported = castSupported;
    this.state = {hostId: '', phase: 'idle', connected: false, target: desktop(), control: false,
      busy: false, capturing: false, acting: false, error: '', errorCode: '', permissions: null, epoch: 0,
      streamState: 'idle', streamError: '', streamErrorCode: '', controlStream: 'idle', fps: 0,
      profile: 'balanced', displayId: 'primary', nativeInput: false, codecFamily: 'h264', inputMs: 0, hint: '', hintCode: ''};
    this.active = false;
    this.interacting = false;
    this.paused = false;
    this.closed = false;
    this.hostEpoch = 0;
    this.frameSequence = 0;
    this.requests = new Set();
    this.frameTimes = [];
    this.cast = null;
    this.control = null;
    this.castGeneration = 0;
    this.castStartTimer = null;
    this.lastCastError = null;
    this.lastCastPublish = 0;
    this.lastFrame = null;
    this.lastCastMetrics = null;
  }

  // frameRate 返回近窗口内的实际到达帧率（每帧到达时的时间戳滑窗）。
  // 用相邻帧间隔的中位数而不是首尾跨度：连着两帧落在同一毫秒时跨度会算成 0。
  frameRate() {
    const times = this.frameTimes;
    if (times.length < 2) return 0;
    const gaps = [];
    for (let i = 1; i < times.length; i++) {
      const gap = times[i] - times[i - 1];
      if (gap > 0) gaps.push(gap);
    }
    if (!gaps.length) return 0;
    gaps.sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    return median > 0 ? 1000 / median : 0;
  }

  _recordFrame() {
    const now = Date.now();
    this.frameTimes.push(now);
    if (this.frameTimes.length > 12) this.frameTimes.shift();
  }

  _publish(patch = {}) {
    Object.assign(this.state, patch);
    this.state.connected = !!this.connection && !this.connection.closed;
    this.state.busy = this.state.capturing || this.state.acting || this.state.phase === 'connecting';
    this.state.fps = this.frameRate();
    this.changed({...this.state});
  }

  _current(epoch) { return !this.closed && epoch === this.state.epoch; }

  _stopCast() {
    this.castGeneration++;
    clearTimeout(this.castStartTimer);
    this.castStartTimer = null;
    const cast = this.cast;
    this.cast = null;
    cast?.close();
    this._stopControl();
    this.state.streamState = 'idle';
  }

  _startControl(epoch, generation) {
    this._stopControl();
    if (!this.connection || typeof this.createControl !== 'function') return;
    try {
      this.control = this.createControl({
        connection: this.connection,
        sessionId: this.sessionId,
        onControl: message => {
          if (this._current(epoch) && generation === this.castGeneration) this._onControlMessage(message);
        },
        onState: info => {
          if (this._current(epoch) && generation === this.castGeneration) this._onControlState(info);
        },
      });
      return this.control;
    } catch (error) {
      this._publish({hint: error?.message || 'CUA control stream failed', hintCode: 'control_unavailable'});
      return null;
    }
  }

  _stopControl() {
    const control = this.control;
    this.control = null;
    this.state.controlStream = 'idle';
    try { control?.close(); } catch {}
  }

  _onControlMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'settings' || message.type === 'config') {
      const displayId = message.display_id || this.state.displayId || 'primary';
      const displayChanged = displayId !== this.state.displayId;
      if (displayChanged) this.frameTimes = [];
      this._publish({
        ...(message.profile ? {profile: message.profile} : {}),
        displayId, target: {kind: 'desktop', display_id: displayId},
        ...(message.codec_family ? {codecFamily: message.codec_family} : {}),
        ...(message.type === 'settings' ? {nativeInput: message.native_input === true} : {}),
        ...(displayChanged ? {fps: 0} : {}),
      });
      return;
    }
    if (message.type === 'input_error' || (message.type === 'error' && message.scope === 'input')) {
      // 输入作用域错误只提示，绝不停流或退出控制模式。
      this._publish({hint: message.error || 'CUA input failed', hintCode: message.code || 'input_error'});
    }
  }

  _onControlState(info) {
    const state = info?.state || 'closed';
    if (state === 'open' && this.state.hintCode === 'input_stream_unavailable') {
      this._publish({controlStream: state, hint: '', hintCode: ''});
      return;
    }
    this._publish({controlStream: state});
  }

  _rejectCaptureJob(error) {
    if (!this.captureJob) return;
    this.captureJob.reject(error);
    this.captureJob = null;
  }

  _castFailure(error, epoch, generation) {
    if (!this._current(epoch) || generation !== this.castGeneration) return;
    this._stopCast();
    this._rejectCaptureJob(error);
    this.state.streamState = 'error';
    this._fail(error);
  }

  _castClosed(error, epoch, generation) {
    this._castFailure(error || failure('stream_closed', 'CUA video stream closed'), epoch, generation);
  }

  async _startCast(job) {
    const epoch = job.epoch;
    const capabilityError = typeof this.connection?.openStream !== 'function'
      ? failure('video_stream_unsupported', 'CUA video streams require a current Pod')
      : !this.castSupported() ? failure('video_unsupported', 'CUA video requires browser WebCodecs H264 support') : null;
    if (capabilityError) {
      this._castFailure(capabilityError, epoch, this.castGeneration);
      throw capabilityError;
    }
    this._stopCast();
    const generation = this.castGeneration;
    this._publish({capturing: true, streamState: 'connecting', streamError: ''});
    try {
      this.cast = this.createCast({
        connection: this.connection,
        frame: frame => this._castFrame(frame, epoch, generation),
        closed: error => this._castClosed(error, epoch, generation),
        config: config => {
          if (this._current(epoch) && generation === this.castGeneration) this._onControlMessage({type: 'config', ...config});
        },
        error: error => {
          if (this.cast?.stats) this.lastCastMetrics = this.cast.stats();
          this.lastCastError = error;
          // fatal（会话级失败）才停流；单帧解码错误自己重置并恢复。
          if (error.fatal || error.code === 'cua_cast_session') this._castFailure(error, epoch, generation);
          else if (this._current(epoch) && generation === this.castGeneration) {
            this._publish({streamError: error.message, streamErrorCode: error.code || ''});
          }
        },
      });
      this._startControl(epoch, generation);
      await this.cast.ready();
      if (!this._current(epoch) || generation !== this.castGeneration || !this.active) return null;
      this.castStartTimer = setTimeout(() => {
        if (this.state.streamState !== 'live') {
          const stats = this.cast?.stats?.() || {};
          const detail = `received=${stats.received || 0}, decoded=${stats.decoded || 0}, skipped=${stats.skipped || 0}`;
          const last = this.lastCastError ? `; last error: ${this.lastCastError.message}` : '';
          this._castFailure(failure('no_frames',
            `CUA video stream produced no frames within 8 seconds (${detail})${last}`), epoch, generation);
        }
      }, 8000);
      this._publish({capturing: false, error: ''});
      return this.lastFrame;
    } catch (error) {
      if (this._current(epoch) && generation === this.castGeneration) this._castFailure(error, epoch, generation);
      throw error;
    } finally {
      if (this._current(epoch)) this._publish({capturing: false});
    }
  }

  _castFrame(data, epoch, generation) {
    if (!this._current(epoch) || generation !== this.castGeneration || !this.active) return null;
    if (this.cast?.stats) this.lastCastMetrics = this.cast.stats();
    const sourceWidth = data.sourceWidth || data.width;
    const sourceHeight = data.sourceHeight || data.height;
    const frame = {video: true, videoFrame: data.videoFrame,
      sourceWidth, sourceHeight, previewWidth: data.width, previewHeight: data.height,
      frameId: ++this.frameSequence, width: sourceWidth, height: sourceHeight,
      displayId: data.displayId || this.state.displayId || 'primary',
      captureId: data.captureId || 0,
      target: {kind: 'desktop', display_id: data.displayId || this.state.displayId || 'primary'}, epoch};
    this.lastFrame = frame;
    clearTimeout(this.castStartTimer);
    this.castStartTimer = null;
    this._recordFrame();
    const now = Date.now();
    if (this.state.streamState !== 'live' || now - this.lastCastPublish >= 500) {
      const starting = this.state.streamState !== 'live';
      this.lastCastPublish = now;
      this._publish({...(starting ? {phase: 'ready', error: ''} : {}),
        streamState: 'live', streamError: '', capturing: false});
    }
    return this.onFrame(frame);
  }

  _invalidate() {
    this._stopCast();
    this.state.epoch++;
    this.lastFrame = null;
    this.coordinateFrameConsumed = false;
    this.interacting = false;
    this.frameTimes = [];
    if (this.captureJob) this.captureJob.resolve(null);
    this.captureJob = null;
    this._publish({control: false, capturing: false, acting: false});
  }

  async _call(name, args = {}, {signal, describe = false, ...options} = {}) {
    const connection = this.connection, session = this.sessionId;
    if (!connection || connection.closed) throw failure('disconnected', 'CUA device is not connected');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) controller.abort();
    this.requests.add(controller);
    try {
      if (describe) {
        if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error('Invalid CUA command');
        return await cuaToolSchema(connection, name, {...options, signal: controller.signal});
      }
      return await cuaCall(connection, name, {...args, session}, {...options, signal: controller.signal});
    }
    finally { this.requests.delete(controller); signal?.removeEventListener('abort', abort); }
  }

  async _permissionArguments() {
    const generation = this.hostEpoch;
    if (this.permissionSchema?.generation !== generation) {
      const tool = await this._call('check_permissions', {}, {describe: true});
      if (this.closed || generation !== this.hostEpoch) {
        throw failure('stale_context', 'CUA device changed');
      }
      const properties = tool.inputSchema?.properties;
      if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
        throw new Error('CUA returned an invalid permissions schema');
      }
      this.permissionSchema = {generation, properties};
    }
    return Object.hasOwn(this.permissionSchema.properties, 'prompt') ? {prompt: false} : {};
  }

  async _disconnect() {
    this._stopCast();
    const connection = this.connection, session = this.sessionId;
    this.connection = null;
    this.sessionId = null;
    this.permissionSchema = null;
    this._publish();
    for (const request of this.requests) request.abort();
    if (!connection) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      if (!connection.closed && session) {
        await cuaCall(connection, 'end_session', {session}, {signal: controller.signal, waitMS: 1000});
      }
    } catch {} finally { clearTimeout(timer); await connection.close().catch(() => {}); }
  }

  async connect(hostId, {connection: providedConnection = null} = {}) {
    if (this.closed) throw failure('closed', 'CUA view is closed');
    const hostEpoch = ++this.hostEpoch;
    this._invalidate();
    this.lastCastError = null;
    this.paused = false;
    this.lastFailure = null;
    this._publish({hostId, phase: hostId ? 'connecting' : 'idle', target: desktop(), nativeInput: false,
      error: '', errorCode: '', permissions: null, streamError: '', streamErrorCode: ''});
    await this._disconnect();
    if (this.closed || hostEpoch !== this.hostEpoch || !hostId) return;
    try {
      const connection = providedConnection || await this.hosts.openTools(hostId);
      if (this.closed || hostEpoch !== this.hostEpoch) { await connection.close(); return; }
      this.connection = connection;
      this.sessionId = this.createSessionId();
      await this.checkPermissions();
      if (this.closed || hostEpoch !== this.hostEpoch) return;
      this._publish({phase: 'ready', error: ''});
      if (this.active) await this.capture();
    } catch (error) {
      if (this.closed || hostEpoch !== this.hostEpoch) return;
      this._fail(error);
      throw error;
    }
  }

  checkPermissions() {
    const generation = this.hostEpoch;
    if (this.permissionJob?.generation === generation) return this.permissionJob.promise;
    const job = {generation};
    this.permissionJob = job;
    job.promise = (async () => {
      try {
        const args = await this._permissionArguments();
        const result = await this._call('check_permissions', args);
        const permissions = resultData(result);
        if (!this.closed && generation === this.hostEpoch) this._publish({permissions});
        return permissions;
      } catch (error) {
        if (!this.closed && generation === this.hostEpoch) this._fail(error);
        throw error;
      } finally {
        if (this.permissionJob === job) this.permissionJob = null;
      }
    })();
    return job.promise;
  }

  setActive(active) {
    active = !!active;
    if (this.active === active || this.closed) return;
    this.active = active;
    if (!active) this._invalidate();
    else if (this.connection && !this.paused) this.capture().catch(() => {});
  }

  setControl(control) {
    const enabled = !!control && this.active && !!this.lastFrame && !this.paused && !this.closed;
    this._publish({control: enabled});
    if (!enabled) {
      this._publish({control: false});
    }
  }

  setInteracting(interacting) {
    this.interacting = !!interacting;
  }

  // capture 是手动重试视频的唯一入口；不会请求任何 CUA 状态或图像。
  capture() {
    if (this.closed) return Promise.reject(failure('closed', 'CUA view is closed'));
    this.paused = false;
    this.lastFailure = null;
    this.lastCastError = null;
    this._publish({error: '', errorCode: '', phase: this.connection ? 'ready' : 'idle',
      streamError: '', streamErrorCode: ''});
    if (!this.active || !this.connection) return Promise.resolve(null);
    if (this.captureJob) return this.captureJob.promise;
    if (this.cast) return Promise.resolve(this.lastFrame);
    const job = {...deferred(), epoch: this.state.epoch};
    this.captureJob = job;
    this._startCast(job).then(job.resolve, job.reject).finally(() => {
      if (this.captureJob === job) this.captureJob = null;
    });
    return job.promise;
  }

  _fail(error) {
    if (this.lastFailure === error) return;
    this.lastFailure = error;
    this.paused = true;
    this.lastFrame = null;
    this._publish({phase: 'error', error: error?.message || String(error),
      errorCode: error?.code || '', control: false, capturing: false, acting: false});
    this.onError(error);
  }

  // action 走常驻 control 流直达设备本地 MCP 队列：不经页面 execCall、不串行阻塞在
  // 上一帧上（同一帧可连续点击/双击），单次失败只产生 inputScope 错误与 hint，绝不停流。
  action(name, args = {}, {frameId, epoch = this.state.epoch} = {}) {
    try {
      if (!ACTIONS.has(name)) throw new Error('Unsupported CUA action');
      if (['target', 'session', 'scope', 'capture_id', 'delivery_mode'].some(key => key in args)) {
        throw new Error('CUA target and session are owned by the view');
      }
      if (!this._current(epoch) || !this.active) throw failure('stale_context', 'CUA device or observation changed');
      if (!this.state.control || this.paused) throw failure('control_disabled', 'CUA control is disabled');
      if (!this.control || typeof this.control.canSendInput !== 'function' || !this.control.canSendInput()) {
        throw failure('input_stream_unavailable', 'CUA control stream is not ready');
      }
      const coordinates = COORDINATE_ACTIONS.has(name);
      if (!this.lastFrame) throw failure('stale_capture', 'CUA action requires a displayed video frame');
      if (coordinates && (!Number.isInteger(frameId) || frameId <= 0 || frameId !== this.lastFrame.frameId)) {
        throw failure('stale_capture', 'CUA action requires the latest displayed video frame');
      }
      if (coordinates && !this.state.nativeInput && this.state.displayId !== 'primary') {
        // MCP 回退路径仅支持主屏：悬停/滚动静默忽略，离散点击保留保护拦截。
        if (name === 'move' || name === 'scroll') return Promise.resolve(null);
        throw failure('non_primary_view_only', 'Desktop pointer input is only available on the primary display');
      }
      const continuous = CONTINUOUS_ACTIONS.has(name);
      const event = this._streamEvent(name, args, this.lastFrame);
      return Promise.resolve(this.control.sendInput(event, {ack: !continuous})).then(result => {
        if (this._current(epoch) && !continuous && result?.inputMs !== undefined) {
          this._publish({inputMs: result?.inputMs || 0, ...(this.state.hintCode === 'cua_input_failed' ? {hint: '', hintCode: ''} : {})});
        }
        return result;
      }, error => {
        if (this._current(epoch)) {
          error.inputScope = true;
          this._publish({hint: error?.message || 'CUA input failed', hintCode: error?.code || 'input_error'});
        }
        throw error;
      });
    } catch (error) {
      if (error && error.code === 'input_stream_unavailable') error.inputScope = true;
      return Promise.reject(error);
    }
  }

  _streamEvent(name, args, frame) {
    const base = {action: name, display_id: frame.displayId || this.state.displayId || 'primary',
      capture_id: frame.captureId || 0};
    switch (name) {
      case 'move':
      case 'click':
      case 'double_click':
        return {...base, x: args.x, y: args.y, ...(args.button ? {button: args.button} : {}),
          ...(args.count ? {count: args.count} : {}), ...(args.modifier ? {modifiers: args.modifier} : {}),
          ...(args.modifiers ? {modifiers: args.modifiers} : {})};
      case 'drag':
        return {...base, from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y,
          ...(args.button ? {button: args.button} : {}), duration_ms: args.duration_ms || 150,
          ...(args.modifier ? {modifiers: args.modifier} : {})};
      case 'scroll':
        return {...base, x: args.x, y: args.y,
          ...(args.delta_x !== undefined || args.delta_y !== undefined
            ? {delta_x: args.delta_x || 0, delta_y: args.delta_y || 0}
            : {direction: args.direction, amount: args.amount, by: args.by || 'line'})};
      case 'type_text':
        return {action: 'type_text', text: String(args.text || '')};
      case 'press_key':
        return {action: 'press_key', key: args.key, ...(args.modifiers?.length ? {modifiers: args.modifiers} : {})};
      case 'mouse_down':
      case 'mouse_up':
        return {...base, x: args.x, y: args.y, button: args.button || 'left',
          ...(args.count ? {count: args.count} : {}), ...(args.modifiers?.length ? {modifiers: args.modifiers} : {})};
      case 'key_down':
      case 'key_up':
        return {action: name, code: String(args.code || ''), key: String(args.key || ''),
          ...(args.modifiers?.length ? {modifiers: args.modifiers} : {}), ...(args.repeat ? {repeat: true} : {})};
      case 'release_input':
        return {action: 'release_input'};
      case 'hotkey':
        return {action: 'hotkey', keys: args.keys || []};
      default:
        throw new Error('Unsupported CUA action');
    }
  }

  castStats() {
    return {...(this.cast?.stats?.() || this.lastCastMetrics || {}),
      streamRunning: !!this.cast, controlOpen: !!this.control?.canSendInput?.()};
  }

  // 档位：sharp 档在浏览器支持 HEVC 硬解时下发 hevc，否则自动回落 h264 高清档。
  async setProfile(profile) {
    if (!this.control?.sendControl) throw failure('input_stream_unavailable', 'CUA control stream is not ready');
    let codec = profile === 'sharp' ? 'hevc' : 'h264';
    if (profile === 'sharp') {
      const supported = typeof this.hevcProbe === 'function' ? await this.hevcProbe() : false;
      if (!supported) codec = 'h264';
    }
    this.control.sendControl({type: 'set_profile', profile, codec});
  }

  selectDisplay(displayId, displayIndex) {
    if (!this.control?.sendControl) throw failure('input_stream_unavailable', 'CUA control stream is not ready');
    return this.control.sendControl({type: 'set_display', display_id: String(displayId || 'primary'),
      ...(displayIndex !== undefined ? {display_index: Number(displayIndex)} : {})});
  }

  // listDisplays 合并 cua_cast 显示快照与 agent_display 虚拟屏列表。
  // 虚拟屏查询必须在 UI 自己的 cua 连接（transport A）上执行；已在快照里的虚拟屏
  // 要就地标记 virtual=true，已删除的虚拟屏不能因启动快照缓存而继续残留。
  async listDisplays() {
    const snapshot = this.control?.getDisplays ? await this.control.getDisplays().catch(() => []) : [];
    const virtuals = new Map();
    try {
      const data = resultData(await this._call('agent_display', {action: 'list'}));
      const list = Array.isArray(data?.displays) ? data.displays : (Array.isArray(data) ? data : []);
      for (const item of list) {
        if (item?.display_id === undefined || item.display_id === null) continue;
        virtuals.set(String(item.display_id), item);
      }
    } catch {}
    if (!this.knownVirtualIds) this.knownVirtualIds = new Set();
    for (const id of virtuals.keys()) this.knownVirtualIds.add(id);
    const merged = [];
    for (const item of (Array.isArray(snapshot) ? snapshot : [])) {
      const id = String(item.display_id);
      const v = virtuals.get(id);
      if (v) {
        virtuals.delete(id);
        merged.push({...item, display_id: id, name: v.name || item.name,
          width: Number(v.width) || item.width, height: Number(v.height) || item.height, virtual: true});
      } else if (this.knownVirtualIds.has(id)) {
        continue;
      } else {
        merged.push({...item, display_id: id, virtual: false});
      }
    }
    for (const [id, item] of virtuals) {
      merged.push({
        display_id: id, name: item.name || 'Agent Display',
        width: Number(item.width) || 1920, height: Number(item.height) || 1080,
        index: item.index, virtual: true,
      });
    }
    return merged;
  }

  async createAgentDisplay({width = 1920, height = 1080, name = 'Agent Desktop'} = {}) {
    const result = await this._call('agent_display', {action: 'create', width, height, name});
    return resultData(result);
  }

  async removeAgentDisplay(displayId) {
    const numeric = Number(displayId);
    if (!Number.isInteger(numeric)) throw failure('invalid_display', 'Virtual display id must be an integer');
    return this._call('agent_display', {action: 'remove', display_id: numeric});
  }

  async clipboardRead() {
    const result = await this._call('clipboard_read', {include_text: true});
    const data = resultData(result);
    if (typeof data.text === 'string') return data.text;
    if (Array.isArray(data.types)) return '';
    return typeof result?.content?.find?.(item => item.type === 'text')?.text === 'string'
      ? result.content.find(item => item.type === 'text').text : '';
  }

  async clipboardWrite(text) {
    return this._call('clipboard_write', {text: String(text || '')});
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.hostEpoch++;
    this.active = false;
    this._invalidate();
    this._publish({phase: 'closed'});
    await this._disconnect();
  }
}
