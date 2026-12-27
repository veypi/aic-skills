import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserSession, BrowserViewer, buildDiagnosticReport, safeOrigin } from './browser.js';

const KIND_CONTROL = 2;
const KIND_INPUT = 3;

function decodePacket(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = view.getUint8(0);
  const size = view.getUint32(1);
  const payload = bytes.slice(13, 13 + size);
  return { kind, size, json: kind === KIND_INPUT || kind === KIND_CONTROL ? JSON.parse(new TextDecoder().decode(payload)) : null };
}

function makeViewer(t, { bufferedAmount = 0, sendImpl } = {}) {
  const oldDocument = globalThis.document;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const listeners = {};
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage() {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
    removeEventListener() {},
  };
  const keyboard = { value: '', addEventListener() {}, removeEventListener() {}, focus() {} };
  const sent = [];
  const stream = {
    closed: false,
    bufferedAmount,
    ready: Promise.resolve(),
    send(bytes) {
      if (sendImpl) return sendImpl(bytes, stream);
      sent.push(bytes);
      return true;
    },
    close() { this.closed = true; },
  };
  const events = [];
  const connection = { openStream: () => stream };
  const viewer = new BrowserViewer(canvas, keyboard, { connection, changed: e => events.push(e) });
  t.after(() => {
    globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    viewer.close();
    if (oldDocument) globalThis.document = oldDocument;
    else delete globalThis.document;
  });
  const fire = (name, event) => {
    for (const fn of listeners[name] || []) fn({ preventDefault() {}, ...event });
  };
  return { viewer, stream, sent, events, fire };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('setProfile sends KIND_CONTROL set_profile and profile CONTROL syncs back both ways', t => {
  const { viewer, sent, events } = makeViewer(t);
  assert.equal(viewer.setProfile('sharp'), true);
  assert.equal(sent.length, 1);
  const pkt = decodePacket(sent[0]);
  assert.equal(pkt.kind, KIND_CONTROL);
  assert.deepEqual(pkt.json, { type: 'set_profile', profile: 'sharp' });

  // 设备广播/回执 {type:'profile', profile, request_id}：回显给上层，不触发 error。
  viewer.receive(viewer.packet(KIND_CONTROL, 0, new TextEncoder().encode(
    JSON.stringify({ type: 'profile', profile: 'saver', request_id: 7 }),
  )));
  assert.equal(viewer.profile, 'saver');
  assert.ok(events.some(e => e.profile === 'saver'));
  assert.ok(!events.some(e => e.error));

  const session = new BrowserSession({ query: () => ({ load: async () => [], dispose() {} }) });
  t.after(() => session.dispose());
  session.state.selectedPageId = 'page-1';
  session.viewer = viewer;
  assert.equal(session.setProfile('saver'), true);
  assert.equal(session.setProfile('bogus'), false, '非法档位不应下发');
  viewer.onControl(new TextEncoder().encode(JSON.stringify({ type: 'profile', profile: 'balanced' })));
  assert.equal(session.state.profile, 'balanced', '多页面同步：收到 profile CONTROL 后 session 档位更新');

  session.state.selectedPageId = '';
  assert.equal(session.setProfile('sharp'), false, '未选中标签时禁止切档');
  session.state.selectedPageId = 'page-1';
  viewer.close();
  session.viewer = viewer;
  assert.equal(session.setProfile('sharp'), false, '画面流关闭后禁止切档');
});

test('wheel coalesces deltas within 8ms and keeps latest coordinates/modifiers', async t => {
  const { viewer, sent, fire } = makeViewer(t);
  const base = { clientX: 20, clientY: 30, button: 0, buttons: 0, detail: 0, deltaMode: 0, altKey: false };
  fire('wheel', { ...base, deltaX: 5, deltaY: 40 });
  fire('wheel', { ...base, deltaX: 10, deltaY: 60, clientX: 80, clientY: 90, shiftKey: true });
  assert.equal(sent.length, 0, '8ms 窗口内不应立即逐条发送');
  await sleep(40);
  const inputs = sent.map(decodePacket).filter(p => p.kind === KIND_INPUT);
  assert.equal(inputs.length, 1, '窗口内滚轮必须合并成一个包');
  const m = inputs[0].json;
  assert.equal(m.type, 'input_mouse');
  assert.equal(m.eventType, 'mouseWheel');
  assert.equal(m.deltaX, 15);
  assert.equal(m.deltaY, 100);
  assert.equal(m.x, 0.4, '使用最新坐标 x');
  assert.equal(m.y, 0.9, '使用最新坐标 y');
  assert.equal(m.modifiers, 8, '使用最新 modifiers（shift=8）');
  assert.ok(!viewer.closed);
});

test('wheel defers while bufferedAmount > 128KB and keeps one accumulated value', async t => {
  const { stream, sent, fire } = makeViewer(t, { bufferedAmount: 200 * 1024 });
  const base = { clientX: 10, clientY: 20, button: 0, buttons: 0, detail: 0, deltaMode: 0 };
  fire('wheel', { ...base, deltaY: 100 });
  fire('wheel', { ...base, deltaY: 50 });
  await sleep(30); // 已过第一次 16ms 重试点，缓冲仍拥塞 → 仍未发出
  assert.equal(sent.length, 0, '拥塞时 wheel 应推迟发送');
  fire('wheel', { ...base, deltaY: 25 }); // 积压期间继续累加进唯一 pendingWheel
  stream.bufferedAmount = 0;
  await sleep(40);
  const inputs = sent.map(decodePacket).filter(p => p.kind === KIND_INPUT);
  assert.equal(inputs.length, 1, '拥塞恢复后只发出一份合并累积值');
  assert.equal(inputs[0].json.deltaY, 175);
});

test('close clears pending wheel/move timers so nothing sends afterwards', async t => {
  const { viewer, sent, fire } = makeViewer(t);
  fire('wheel', { clientX: 10, clientY: 10, deltaY: 100, deltaMode: 0 });
  fire('pointermove', { clientX: 30, clientY: 40 });
  viewer.close();
  await sleep(50);
  assert.equal(sent.length, 0, '关闭后不得有残留定时器继续发包');
});

test('congestion drop (send=false, stream not closed) does not raise error', t => {
  const { viewer, stream, events } = makeViewer(t, { sendImpl: () => false });
  stream.closed = false; // ByteStream 拥塞丢弃但流仍开着
  const move = { type: 'input_mouse', eventType: 'mouseMoved', x: 0.5, y: 0.5 };
  const wheel = { type: 'input_mouse', eventType: 'mouseWheel', x: 0.5, y: 0.5, deltaY: 10 };
  const click = { type: 'input_mouse', eventType: 'mousePressed', x: 0.5, y: 0.5, button: 'left' };

  assert.equal(viewer.send(move), false);
  assert.equal(viewer.send(wheel), false);
  assert.equal(viewer.droppedInput, 2, '连续事件静默计数丢弃');
  assert.deepEqual(events, [], '连续事件拥塞丢弃不得报 error 或 hint');

  assert.equal(viewer.send(click), false);
  assert.deepEqual(events, [{ hint: 'input_dropped_congested' }], '离散事件只报 hint');

  events.length = 0;
  stream.closed = true; // 流真关了仍是 send_failed
  assert.equal(viewer.send(click), false);
  assert.deepEqual(events, [{ error: 'send_failed' }]);
});

test('pointermove skips sending when bufferedAmount > 64KB', async t => {
  const { stream, sent, fire } = makeViewer(t, { bufferedAmount: 100 * 1024 });
  fire('pointermove', { clientX: 20, clientY: 20, button: -1, buttons: 0 });
  await sleep(45);
  assert.equal(sent.filter(b => decodePacket(b).json?.eventType === 'mouseMoved').length, 0, '高 bufferedAmount 时悬停移动可跳过');
  stream.bufferedAmount = 0;
  fire('pointermove', { clientX: 40, clientY: 20, button: -1, buttons: 0 });
  await sleep(45);
  assert.equal(sent.filter(b => decodePacket(b).json?.eventType === 'mouseMoved').length, 1, '恢复后悬停移动正常发送');
});

test('diagnostic report strips URL query/hash and includes state, cast_stats and troubleshooting', async t => {
  const secretUrl = 'https://example.test/private/path?token=TOPSECRET123&auth=abc#fragSECRET';
  assert.equal(safeOrigin(secretUrl), 'https://example.test');
  assert.equal(safeOrigin('about:blank'), 'about:blank');
  assert.ok(!safeOrigin('not a url?token=TOPSECRET123').includes('TOPSECRET123'), '解析失败也不能回含 token 原文');

  const session = new BrowserSession({ query: () => ({ load: async () => [], dispose() {} }) });
  t.after(() => session.dispose());
  const mockConnection = {
    closed: false,
    async execCall(script, { stdin }) {
      assert.ok(script.includes('browser cast_stats'));
      assert.equal(JSON.parse(stdin || '{}') && typeof JSON.parse(stdin || '{}'), 'object');
      return {
        content: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ profile: 'sharp', avg_ack_rtt_ms: 12.5, hints: [] }) }] }),
        attrs: { exit_code: '0' },
      };
    },
    async close() { this.closed = true; },
  };
  session.directory.connections.set('mbp', mockConnection);
  session.state.devices = [{
    id: 'mbp', name: 'mbp', status: 'ready',
    pages: [{ id: 'p1', title: 'My Secret Tab', url: secretUrl }],
  }];
  session.state.selectedHostId = 'mbp';
  session.state.selectedPageId = 'p1';
  session.state.pageUrl = secretUrl;
  session.state.fps = 24;
  session.state.inputMs = 31;
  session.state.profile = 'sharp';
  session.state.lastError = 'previous session error';
  session.state.hint = 'input_dropped_congested';

  const text = await session.diagnosticReport();
  assert.ok(text.includes('origin=https://example.test'), text);
  assert.ok(text.includes('My Secret Tab'));
  assert.ok(text.includes('fps=24') && text.includes('inputMs=31ms') && text.includes('profile=sharp'));
  assert.ok(text.includes('previous session error') && text.includes('input_dropped_congested'));
  assert.ok(text.includes('"avg_ack_rtt_ms": 12.5'), '包含 cast_stats 返回');
  assert.ok(text.includes('Troubleshooting'), '含排障提示');
  assert.ok(text.includes('Hardware concurrency:'));
  for (const leaked of ['TOPSECRET123', 'token=', 'fragSECRET', '/private/path', 'auth=abc']) {
    assert.ok(!text.includes(leaked), `诊断文本泄漏了敏感片段 ${leaked}:\n${text}`);
  }
});

test('buildDiagnosticReport handles cast_stats failure without dropping the report', () => {
  const text = buildDiagnosticReport({
    ua: 'TestUA', hardwareConcurrency: 8, hostId: 'h1', deviceStatus: 'ready', connected: true,
    selectedPageId: 'p1', title: 'T', origin: 'https://a.test', live: true, fps: 30, inputMs: 5,
    profile: 'saver', lastError: '', hint: '', castStats: null, castError: 'device_not_ready',
  });
  assert.ok(text.includes('(unavailable: device_not_ready)'));
  assert.ok(text.includes('profile=saver'));
});
