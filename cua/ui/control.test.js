import test from 'node:test';
import assert from 'node:assert/strict';
import {CuaControl} from './control.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function packet(kind, payload = new Uint8Array(0)) {
  const out = new Uint8Array(13 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, payload.length);
  out.set(payload, 13);
  return out;
}

const controlPacket = obj => packet(2, encoder.encode(JSON.stringify(obj)));

function fixture(t, {sendOk = true} = {}) {
  const streams = [];
  const connection = {
    openStream(options) {
      const stream = {options, sent: [], closed: false, ready: Promise.resolve(),
        send(bytes) {stream.sent.push(bytes); return sendOk;},
        close() {stream.closed = true;}};
      streams.push(stream);
      return stream;
    },
  };
  const messages = [], states = [];
  const ctrl = new CuaControl({connection, sessionId: 'ui-1',
    onControl: m => messages.push(m), onState: s => states.push(s)});
  t.after(() => ctrl.close());
  return {ctrl, streams, messages, states,
    server: obj => streams[0].options.onData(controlPacket(obj))};
}

function decodePacket(bytes) {
  const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
  return {kind: bytes[0], payload: JSON.parse(decoder.decode(bytes.slice(13, 13 + len)))};
}

test('control opens cua_cast:control stream and greets with session hello', async t => {
  const f = fixture(t);
  assert.equal(f.streams[0].options.name, 'control');
  assert.equal(f.streams[0].options.command, 'cua_cast');
  await tick();
  assert.equal(f.ctrl.state, 'open');
  const hello = decodePacket(f.streams[0].sent[0]);
  assert.equal(hello.kind, 2);
  assert.deepEqual(hello.payload, {type: 'hello', session: 'ui-1'});
});

test('discrete input correlates input_ack RTT, input failure rejects with inputScope without closing', async t => {
  const f = fixture(t);
  await tick();
  f.streams[0].sent.length = 0;

  const okPromise = f.ctrl.sendInput({action: 'click', x: 10, y: 20});
  const sentClick = decodePacket(f.streams[0].sent[0]);
  assert.equal(sentClick.kind, 3);
  assert.equal(sentClick.payload.action, 'click');
  const id = sentClick.payload.id;
  f.server({type: 'input_ack', id, ok: true});
  const okRes = await okPromise;
  assert.equal(typeof okRes.inputMs, 'number');
  assert.equal(f.ctrl.pendingInputs.size, 0);

  const badPromise = f.ctrl.sendInput({action: 'click', x: -1, y: 2});
  const badId = decodePacket(f.streams[0].sent[1]).payload.id;
  f.server({type: 'input_ack', id: badId, ok: false, error: 'out of bounds'});
  await assert.rejects(badPromise, err => err.inputScope === true && /out of bounds/.test(err.message));
  assert.equal(f.ctrl.closed, false);
  assert.equal(f.ctrl.state, 'open');
  assert.equal(f.ctrl.pendingInputs.size, 0);
});

test('fire-and-forget move does not accumulate pending promises; congestion drop cleans state', async t => {
  const f = fixture(t);
  await tick();
  const res = await f.ctrl.sendInput({action: 'move', x: 5, y: 6}, {ack: false});
  assert.equal(res.sent, true);
  assert.equal(f.ctrl.pendingInputs.size, 0);

  const congested = fixture(t, {sendOk: false});
  await tick();
  await assert.rejects(congested.ctrl.sendInput({action: 'click', x: 1, y: 1}),
    err => err.code === 'input_congested' && err.inputScope === true);
  assert.equal(congested.ctrl.pendingInputs.size, 0);
});

test('getDisplays resolves matching request id and setSession greets again', async t => {
  const f = fixture(t);
  await tick();
  f.streams[0].sent.length = 0;
  const promise = f.ctrl.getDisplays();
  const req = decodePacket(f.streams[0].sent[0]).payload;
  assert.equal(req.type, 'get_displays');
  f.server({type: 'displays', id: req.id, displays: [{display_id: '1', primary: true}]});
  assert.deepEqual(await promise, [{display_id: '1', primary: true}]);

  f.ctrl.setSession('ui-2');
  assert.deepEqual(decodePacket(f.streams[0].sent.at(-1)).payload, {type: 'hello', session: 'ui-2'});
});
