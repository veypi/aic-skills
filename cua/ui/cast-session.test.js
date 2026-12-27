import test from 'node:test';
import assert from 'node:assert/strict';
import {CuaSession} from './cua.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise, resolve};
};
const observation = frame => ({frameId: frame.frameId, epoch: frame.epoch});
const result = data => ({structuredContent: data, content: []});
const encode = data => ({content: JSON.stringify(data), attrs: {exit_code: '0'}});

function fixture(t, options = {}) {
  const calls = [], frames = [], errors = [], casts = [], controls = [];
  let sessionSequence = 0;
  const connection = {
    closed: false,
    openStream: () => {throw new Error('the fake CuaCast owns streams');},
    execCall: async (command, execOptions) => {
      if (command.startsWith('cua agent_display ')) {
        return encode(result({displays: [{display_id: 99, name: 'Agent Virtual', width: 1920, height: 1080}]}));
      }
      if (command === 'commands info cua --schema') {
        return encode([
          {name: 'check_permissions', inputSchema: {properties: {session: {}, prompt: {}}}},
        ]);
      }
      const match = command.match(/^cua ([a-z_]+) --input - --json$/);
      assert.ok(match, command);
      const name = match[1], args = JSON.parse(execOptions.stdin);
      calls.push({name, args});
      if (name === 'click' && options.holdClick) await options.holdClick.promise;
      return encode(result(name === 'check_permissions'
        ? {accessibility: true, screen_recording: true} : {effect: 'confirmed'}));
    },
    close: async () => {connection.closed = true;},
  };
  const session = new CuaSession({
    hosts: {openTools: async () => connection},
    castSupported: options.castSupported || (() => true),
    createSessionId: () => `view-${++sessionSequence}`,
    hevcProbe: options.hevcProbe,
    createControl: controlOptions => {
      const ctrl = {options: controlOptions, closed: false, readyState: 'open', sent: [], controlMsgs: [], inputError: null,
        canSendInput() { return !this.closed && this.readyState === 'open'; },
        sendInput(ev, opts) {
          this.sent.push({ev, opts});
          if (this.inputError) return Promise.reject(this.inputError);
          return Promise.resolve({ok: true, id: ev.id || 1, inputMs: opts?.ack === false ? 0 : 7});
        },
        sendControl(m) { this.controlMsgs.push(m); return true; },
        getDisplays() { return Promise.resolve([{display_id: 'primary', name: 'Primary', width: 1920, height: 1080, primary: true}]); },
        close() { this.closed = true; }};
      controls.push(ctrl);
      return ctrl;
    },
    createCast: castOptions => {
      const cast = {options: castOptions, closed: false,
        ready: async () => {}, close: () => {cast.closed = true;},
        stats: () => ({received: 0, decoded: 0, skipped: 0})};
      casts.push(cast);
      return cast;
    },
    changed: () => {},
    frame: frame => frames.push(frame),
    error: error => errors.push(error),
  });
  t.after(() => session.close());
  return {session, calls, frames, errors, casts, controls, connection};
}

function pushVideo(cast, fields = {}) {
  const videoFrame = {displayWidth: 800, displayHeight: 600, close() {}};
  return cast.options.frame({videoFrame, width: 800, height: 600,
    sourceWidth: 800, sourceHeight: 600, codec: 'avc1.640028', ...fields});
}

function assertNoStateCapture(calls) {
  assert.equal(calls.some(call => call.name === 'get_desktop_state' || call.name === 'get_window_state'), false);
}

test('connect starts only primary desktop video after read-only permission diagnostics', async t => {
  const {session, calls, casts} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  assert.equal(casts.length, 1);
  assert.deepEqual(session.state.target, {kind: 'desktop', display_id: 'primary'});
  assert.deepEqual(calls.map(call => call.name), ['check_permissions']);
  assert.deepEqual(calls[0].args, {prompt: false, session: 'view-1'});
  assert.equal(session.state.streamState, 'connecting');
  assert.equal(session.listWindows, undefined);
  assert.equal(session.selectTarget, undefined);
  assert.equal('windows' in session.state, false);
  assert.equal('desktopCapture' in session, false);
  assertNoStateCapture(calls);
});

test('video clicks stream over control channel, allow rapid clicks on one frame, and reject old frame replay', async t => {
  const {session, calls, frames, casts, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  await pushVideo(casts[0]);
  session.setControl(true);
  const firstFrame = frames.at(-1);
  const first = session.action('click', {x: 20, y: 30}, observation(firstFrame));
  // 同一视频帧内的第二次快速点击/双击不再被 coordinateFrameConsumed 误杀。
  const secondSameFrame = session.action('click', {x: 22, y: 31}, observation(firstFrame));
  const ctrl = controls[0];
  assert.equal(ctrl.sent.length, 2);
  assert.equal(ctrl.sent[0].ev.action, 'click');
  assert.equal(ctrl.sent[0].ev.x, 20);
  assert.equal(ctrl.sent[0].ev.display_id, 'primary');
  assert.equal(ctrl.sent[0].opts.ack, true);

  await pushVideo(casts[0]);
  const secondFrame = frames.at(-1);
  const third = session.action('click', {x: 40, y: 50}, observation(secondFrame));
  await Promise.all([first, secondSameFrame, third]);
  assert.equal(session.state.inputMs, 7);
  assert.equal(ctrl.sent.length, 3);
  // 输入走 control 流，不再产生任何 cua click 的 execCall。
  assert.equal(calls.filter(call => call.name === 'click').length, 0);
  assert.equal(Object.hasOwn(secondFrame, 'captureId'), true);
  assertNoStateCapture(calls);
  assert.equal(session.state.streamState, 'live');

  await pushVideo(casts[0]);
  await assert.rejects(session.action('click', {x: 20, y: 30}, observation(secondFrame)),
    error => error.code === 'stale_capture');
  assert.equal(ctrl.sent.length, 3, 'an explicitly replayed old video observation is rejected');
});

test('single input failure is scoped and never kills video session or control mode', async t => {
  const {session, frames, casts, controls, errors} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  await pushVideo(casts[0]);
  session.setControl(true);
  const ctrl = controls[0];
  ctrl.inputError = Object.assign(new Error('driver refused click'), {code: 'cua_input_failed'});
  await assert.rejects(session.action('click', {x: 10, y: 12}, observation(frames.at(-1))), error => {
    assert.equal(error.inputScope, true);
    return true;
  });
  assert.equal(session.state.streamState, 'live');
  assert.equal(session.state.control, true);
  assert.equal(session.paused, false);
  assert.equal(errors.length, 0, 'input failure must not call session fatal onError');
  assert.ok(session.state.hint.includes('driver refused click'));
});

test('non-primary display blocks pointer click while allowing keyboard, and sharp profile probes HEVC', async t => {
  let hevcSupported = true;
  const {session, frames, casts, controls} = fixture(t, {hevcProbe: async () => hevcSupported});
  session.setActive(true);
  await session.connect('device-a');
  await pushVideo(casts[0]);
  session.setControl(true);
  const ctrl = controls[0];
  ctrl.options.onControl({type: 'settings', profile: 'balanced', display_id: '4', codec_family: 'h264'});
  await assert.rejects(session.action('click', {x: 10, y: 10}, observation(frames.at(-1))),
    error => error.code === 'non_primary_view_only');
  // 非主屏键盘输入仍走流（服务端只给 type_text/press_key 等非坐标动作放行）。
  await session.action('press_key', {key: 'Enter'}, observation(frames.at(-1)));
  assert.equal(ctrl.sent.at(-1).ev.action, 'press_key');

  await session.setProfile('sharp');
  assert.deepEqual(ctrl.controlMsgs.at(-1), {type: 'set_profile', profile: 'sharp', codec: 'hevc'});
  hevcSupported = false;
  await session.setProfile('sharp');
  assert.deepEqual(ctrl.controlMsgs.at(-1), {type: 'set_profile', profile: 'sharp', codec: 'h264'});
});

test('listDisplays merges virtual displays on the owning MCP connection with string display ids', async t => {
  const {session} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  const displays = await session.listDisplays();
  assert.equal(displays.length, 2);
  assert.equal(displays[0].display_id, 'primary');
  assert.equal(displays[1].display_id, '99');
  assert.equal(displays[1].virtual, true);
});

test('listDisplays tags in-snapshot virtual displays and drops deleted ones from stale snapshots', async t => {
  const {session, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  const ctrl = controls[0];
  ctrl.getDisplays = () => Promise.resolve([
    {display_id: 'primary', name: 'Built-in', width: 3456, height: 2234, primary: true},
    {display_id: '99', name: 'Display 99', width: 1920, height: 1080},
    {display_id: '4', name: 'MateView', width: 3840, height: 2560},
  ]);
  session._call = async (name, args) => {
    assert.equal(name, 'agent_display');
    if (args.action === 'list') return result({displays: [{display_id: 99, name: 'Agent Desktop', width: 1920, height: 1080}]});
    return result({});
  };
  const first = await session.listDisplays();
  assert.deepEqual(first.map(d => [d.display_id, d.virtual, d.name]), [
    ['primary', false, 'Built-in'], ['99', true, 'Agent Desktop'], ['4', false, 'MateView'],
  ]);
  session._call = async () => result({displays: []});
  const afterRemove = await session.listDisplays();
  assert.deepEqual(afterRemove.map(d => d.display_id), ['primary', '4']);
});

test('nativeInput resets on host switch and on settings omitting native_input', async t => {
  const {session, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-mac');
  const ctrl = controls[0];
  session._onControlMessage({type: 'settings', native_input: true, display_id: 'primary'});
  assert.equal(session.state.nativeInput, true);
  // config 消息不覆盖 nativeInput
  session._onControlMessage({type: 'config', native_input: false, display_id: 'primary'});
  assert.equal(session.state.nativeInput, true);
  // 服务端显式/省略 false 均归位 false
  session._onControlMessage({type: 'settings', display_id: 'primary'});
  assert.equal(session.state.nativeInput, false);
  session._onControlMessage({type: 'settings', native_input: true, display_id: 'primary'});
  assert.equal(session.state.nativeInput, true);
  session.connect('device-win').catch(() => {});
  assert.equal(session.state.nativeInput, false, 'switching host must clear previous host nativeInput');
});

test('control stream state is published and reset so UI can refresh displays on open', async t => {
  const {session, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  const ctrl = controls[0];
  ctrl.options.onState({state: 'reconnecting'});
  assert.equal(session.state.controlStream, 'reconnecting');
  ctrl.options.onState({state: 'open'});
  assert.equal(session.state.controlStream, 'open');
  session._stopControl();
  assert.equal(session.state.controlStream, 'idle');
});

test('non-primary hover and scroll are silent no-ops while discrete clicks stay guarded', async t => {
  const {session, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  const sessionState = session.state;
  sessionState.control = true;
  session.state = sessionState;
  session.lastFrame = {frameId: 5, displayId: '4', captureId: 1};
  session.state.displayId = '4';
  assert.equal(await session.action('move', {x: 10, y: 10}, {frameId: 5}), null);
  assert.equal(await session.action('scroll', {delta_y: 3}, {frameId: 5}), null);
  assert.equal(controls[0].sent.length, 0);
  await assert.rejects(session.action('click', {x: 10, y: 10}, {frameId: 5}), error => error.code === 'non_primary_view_only');
});

test('native input mode allows non-primary pointer and keyboard ignores stale frame ids', async t => {
  const {session, controls} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  session.state.control = true;
  session.lastFrame = {frameId: 5, displayId: '4', captureId: 1};
  session.state.displayId = '4';
  session.state.nativeInput = true;
  await session.action('mouse_down', {x: 20, y: 30, button: 'left'}, {frameId: 5});
  await session.action('key_down', {code: 'KeyA', key: 'a'}, {frameId: 1});
  await session.action('release_input', {}, {});
  const sent = controls[0].sent.map(s => s.ev);
  assert.deepEqual(sent.map(e => e.action), ['mouse_down', 'key_down', 'release_input']);
  assert.equal(sent[0].display_id, '4');
  assert.equal(sent[1].code, 'KeyA');
  assert.equal(sent[0].capture_id, 1);
});

test('a stream session error has no state-capture fallback and capture manually retries video', async t => {
  const {session, calls, frames, errors, casts} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  casts[0].options.error(Object.assign(new Error('ffmpeg is unavailable'), {code: 'cua_cast_session'}));
  await tick();
  assert.equal(casts[0].closed, true);
  assert.equal(session.state.streamState, 'error');
  assert.equal(session.state.phase, 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /ffmpeg/);
  assert.equal(frames.length, 0);
  assertNoStateCapture(calls);

  await session.capture();
  assert.equal(casts.length, 2);
  assert.equal(session.state.streamState, 'connecting');
  assertNoStateCapture(calls);
});

test('missing video capability fails directly without any state capture', async t => {
  const {session, calls, errors, casts} = fixture(t, {castSupported: () => false});
  session.setActive(true);
  await assert.rejects(session.connect('device-a'), /WebCodecs H264/);
  assert.equal(casts.length, 0);
  assert.equal(session.state.streamState, 'error');
  assert.equal(session.state.phase, 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'video_unsupported');
  assert.equal(session.state.errorCode, 'video_unsupported');
  assert.deepEqual(calls.map(call => call.name), ['check_permissions']);
  assertNoStateCapture(calls);
});

// 8 秒没有画面：稳定 code + 统计诊断（页据此给本地化文案）。
test('a stream that produces no frames reports a stable no_frames code', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {session, errors, casts} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  t.mock.timers.tick(8000);
  await tick();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'no_frames');
  assert.match(errors[0].message, /received=0/);
  assert.equal(session.state.errorCode, 'no_frames');
  assert.equal(casts[0].closed, true);
});

test('video frame arrivals drive the reported frame rate', async t => {
  const {session, casts} = fixture(t);
  session.setActive(true);
  await session.connect('device-a');
  let now = 1_000_000;
  const realNow = Date.now;
  Date.now = () => now;
  t.after(() => {Date.now = realNow;});
  await pushVideo(casts[0]);
  now += 200;
  await pushVideo(casts[0]);
  now += 200;
  await pushVideo(casts[0]);
  now += 200;
  await pushVideo(casts[0]);
  assert.ok(session.state.fps > 4 && session.state.fps < 6);
});
