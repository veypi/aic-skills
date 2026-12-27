import test from 'node:test';
import assert from 'node:assert/strict';
import {CuaCast, DECODE_STALL_MS, DECODE_STALL_MIN_PENDING} from './cast.js';

function packet(kind, seq, payload = new Uint8Array(0)) {
  const out = new Uint8Array(13 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, payload.length);
  view.setBigUint64(5, BigInt(seq));
  out.set(payload, 13);
  return out;
}

function framePacket(seq, {idr = true, width = 1280, height = 720, pts = 100} = {}) {
  const au = new Uint8Array([0, 0, 0, 1, idr ? 0x26 : 0x02, 0x80, 1, 2]);
  const payload = new Uint8Array(9 + au.length);
  payload[0] = idr ? 1 : 0;
  const view = new DataView(payload.buffer);
  view.setUint16(1, width);
  view.setUint16(3, height);
  view.setUint32(5, pts);
  payload.set(au, 9);
  return packet(1, seq, payload);
}

class FakeDecoder {
  constructor(callbacks) {this.callbacks = callbacks; this.decodeQueueSize = 0; this.closed = false; FakeDecoder.all.push(this);}
  configure(config) {this.config = config;}
  decode(chunk) {this.lastChunk = chunk;}
  close() {this.closed = true;}
  flush() {return Promise.resolve();}
}
FakeDecoder.all = [];

test('HEVC config codec feeds VideoDecoder and checkStall requests keyframe before failing', t => {
  FakeDecoder.all = [];
  const OriginalDecoder = globalThis.VideoDecoder, OriginalChunk = globalThis.EncodedVideoChunk;
  globalThis.VideoDecoder = FakeDecoder;
  globalThis.EncodedVideoChunk = class {constructor(init) {Object.assign(this, init);}};
  t.after(() => {
    if (OriginalDecoder) globalThis.VideoDecoder = OriginalDecoder; else delete globalThis.VideoDecoder;
    if (OriginalChunk) globalThis.EncodedVideoChunk = OriginalChunk; else delete globalThis.EncodedVideoChunk;
  });

  const sent = [], errors = [];
  const stream = {ready: Promise.resolve(), send(b) {sent.push(b); return true;}, close() {}};
  const connection = {openStream: () => stream};
  const cast = new CuaCast({connection, error: e => errors.push(e)});
  t.after(() => cast.close());
  cast.receive(packet(2, 0, new TextEncoder().encode(JSON.stringify({
    type: 'config', codec: 'hev1.1.6.L93.B0', width: 1280, height: 720, source_width: 3456, source_height: 2234, fps: 30,
  }))));
  cast.receive(framePacket(1, {idr: true}));
  assert.equal(FakeDecoder.all.length, 1);
  assert.equal(FakeDecoder.all[0].config.codec, 'hev1.1.6.L93.B0');
  assert.equal(cast.stats().decodeQueueSize, 0);
  assert.equal(cast.config.source_width, 3456);

  // 模拟连续在途帧超过驻留配额仍零输出：checkStall 第 1 阶段重置解码器并发 request_idr。
  for (let seq = 2; seq <= DECODE_STALL_MIN_PENDING + 3; seq++) {
    cast.receive(framePacket(seq, {idr: false, pts: 100 + seq}));
  }
  const now = performance.now();
  cast.checkStall(now + DECODE_STALL_MS + 10);
  assert.equal(cast.metrics.keyframeRequests >= 1, true);
  const kfPacket = sent.find(b => b[0] === 2);
  assert.ok(kfPacket, 'keyframe request CONTROL packet sent on view stream');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(kfPacket.slice(13))), {type: 'request_idr'});

  // 新代解码器恢复后仍不产出，第二阶段报 fatal cast_decode_stalled。
  cast.receive(framePacket(100, {idr: true, pts: 500}));
  for (let seq = 101; seq <= 101 + DECODE_STALL_MIN_PENDING; seq++) cast.receive(framePacket(seq, {idr: false, pts: 500 + seq}));
  cast.checkStall(now + DECODE_STALL_MS * 3 + 20);
  assert.equal(errors.some(e => e.code === 'cast_decode_stalled' && e.fatal === true), true);
});
