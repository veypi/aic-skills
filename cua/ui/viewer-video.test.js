import test from 'node:test';
import assert from 'node:assert/strict';
import {CuaViewer} from './viewer.js';

class Node extends EventTarget {
  value = ''; width = 800; height = 600;
  getBoundingClientRect() {return {left: 0, top: 0, width: 800, height: 600};}
  getContext() {return {drawImage() {}, clearRect() {}};}
  focus() {}
  emit(type, properties = {}) {
    const event = new Event(type, {cancelable: true});
    for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, {value});
    this.dispatchEvent(event);
  }
}

const videoFrame = () => ({displayWidth: 800, displayHeight: 600, close() {}});
const frame = frameId => ({video: true, videoFrame: videoFrame(), frameId, epoch: 1,
  previewWidth: 800, previewHeight: 600, sourceWidth: 800, sourceHeight: 600});

test('continuous video frames do not cancel input or add fixed latency', async t => {
  const canvas = new Node(), keyboard = new Node(), actions = [];
  const viewer = new CuaViewer(canvas, keyboard, {
    action: (name, args, bound) => {actions.push({name, args, bound}); return Promise.resolve({});},
  });
  t.after(() => viewer.close());
  viewer.setControl(true);
  viewer.showVideoFrame(frame(1));

  canvas.emit('pointerdown', {clientX: 20, clientY: 30, button: 2, pointerId: 1, isPrimary: true});
  viewer.showVideoFrame(frame(2));
  canvas.emit('pointerup', {clientX: 20, clientY: 30, button: 2, pointerId: 1});
  assert.equal(actions.length, 1, 'the pointer down survives an intermediate video frame');
  assert.equal(actions[0].name, 'click');
  assert.equal(actions[0].bound.frameId, 2, 'the action uses the latest shown frame');

  canvas.emit('wheel', {clientX: 20, clientY: 30, deltaY: 100, deltaX: 0, deltaMode: 0});
  viewer.showVideoFrame(frame(3));
  canvas.emit('wheel', {clientX: 20, clientY: 30, deltaY: 120, deltaX: 5, deltaMode: 0});
  assert.equal(actions.length, 3, 'wheel events dispatch immediately across video frames');
  assert.equal(actions[1].name, 'scroll');
  assert.equal(actions[1].args.delta_y, 100);
  assert.equal(actions[1].bound.frameId, 2);
  assert.equal(actions[2].name, 'scroll');
  assert.equal(actions[2].args.delta_y, 120);
  assert.equal(actions[2].bound.frameId, 3);

  // 未按下按键的 pointermove 产生节流后的 hover move（trailing flush 立即发出最新坐标）。
  canvas.emit('pointermove', {clientX: 40, clientY: 60, pointerId: 9, isPrimary: true});
  viewer.flushHover();
  const moves = actions.filter(a => a.name === 'move');
  assert.ok(moves.length >= 1, 'hover pointermove dispatches move action');
  assert.equal(moves.at(-1).args.x, 40);
  assert.equal(moves.at(-1).args.y, 60);

  canvas.emit('pointerdown', {clientX: 20, clientY: 30, button: 0, pointerId: 2, isPrimary: true});
  canvas.emit('pointerup', {clientX: 20, clientY: 30, button: 0, pointerId: 2});
  canvas.emit('click', {clientX: 20, clientY: 30, button: 0, detail: 1});
  assert.equal(actions.filter(a => a.name === 'click').length, 2, 'left click does not wait 250ms for double-click detection');
  assert.equal(actions.find(a => a.name === 'click' && a.args.button === 'left').args.count, 1);
});

test('native input mode streams direct mouse down/up, physical key codes and IME unicode text', t => {
  const canvas = new Node(), keyboard = new Node(), actions = [];
  const viewer = new CuaViewer(canvas, keyboard, {
    action: (name, args) => {actions.push({name, args}); return Promise.resolve({});},
  });
  t.after(() => viewer.close());
  viewer.setControl(true);
  viewer.setNativeInput(true);
  viewer.showVideoFrame(frame(1));

  // 非主屏判断在 session 层处理；viewer 原生模式直接发 mouse_down / move / mouse_up。
  canvas.emit('pointerdown', {clientX: 100, clientY: 50, button: 0, pointerId: 7, isPrimary: true});
  viewer.showVideoFrame(frame(2));
  canvas.emit('pointermove', {clientX: 140, clientY: 70, pointerId: 7, isPrimary: true});
  viewer.flushHover();
  canvas.emit('pointerup', {clientX: 140, clientY: 70, button: 0, pointerId: 7});
  canvas.emit('click', {clientX: 140, clientY: 70, button: 0});

  const names = actions.map(a => a.name);
  assert.deepEqual(names, ['mouse_down', 'move', 'mouse_up'], 'native mode uses down/move/up without synthetic click event');
  assert.equal(actions[2].args.x, 140);

  actions.length = 0;
  keyboard.emit('keydown', {code: 'MetaLeft', key: 'Meta', metaKey: true});
  keyboard.emit('keydown', {code: 'KeyC', key: 'c', metaKey: true});
  keyboard.emit('keyup', {code: 'KeyC', key: 'c', metaKey: true});
  keyboard.emit('keyup', {code: 'MetaLeft', key: 'Meta'});
  assert.deepEqual(actions.map(a => [a.name, a.args.code]), [
    ['key_down', 'MetaLeft'], ['key_down', 'KeyC'], ['key_up', 'KeyC'], ['key_up', 'MetaLeft'],
  ]);

  actions.length = 0;
  keyboard.emit('compositionstart', {});
  keyboard.emit('compositionend', {data: '你好'});
  assert.deepEqual(actions.map(a => [a.name, a.args.text]), [['type_text', '你好']]);

  actions.length = 0;
  viewer.setNativeInput(false);
  assert.ok(actions.some(a => a.name === 'release_input'), 'switching native mode off releases held input');
});

test('non-native Windows target receives foreground-compatible key names, Cmd-as-Ctrl and paste text', t => {
  const canvas = new Node(), keyboard = new Node(), actions = [];
  const viewer = new CuaViewer(canvas, keyboard, {
    action: (name, args) => {actions.push({name, args}); return Promise.resolve({});},
  });
  t.after(() => viewer.close());
  viewer.setControl(true);
  viewer.setPlatform('windows');
  viewer.localMac = true;
  viewer.showVideoFrame(frame(1));

  keyboard.emit('keydown', {code: 'MetaLeft', key: 'Meta', metaKey: true});
  keyboard.emit('keydown', {code: 'KeyC', key: 'c', metaKey: true});
  keyboard.emit('keydown', {code: 'Escape', key: 'Escape'});
  keyboard.emit('keydown', {code: 'Delete', key: 'Delete'});
  keyboard.emit('paste', {clipboardData: {getData: () => '来自 Mac 的文本'}});

  const names = actions.map(a => a.name);
  assert.ok(!names.includes('key_down') && !names.includes('key_up'), 'non-native mode never sends native key_down/up');
  assert.deepEqual(actions[0], {name: 'hotkey', args: {keys: ['ctrl', 'c']}});
  assert.deepEqual(actions[1], {name: 'press_key', args: {key: 'escape'}});
  assert.deepEqual(actions[2], {name: 'press_key', args: {key: 'delete'}});
  assert.deepEqual(actions[3], {name: 'type_text', args: {text: '来自 Mac 的文本'}});
});

test('non-native printable keys pass through to remote keys without local textarea insertion', t => {
  const canvas = new Node(), keyboard = new Node(), actions = [];
  const viewer = new CuaViewer(canvas, keyboard, {
    action: (name, args) => {actions.push({name, args}); return Promise.resolve({});},
  });
  t.after(() => viewer.close());
  viewer.setControl(true);
  viewer.setPlatform('windows');
  viewer.localMac = true;
  viewer.showVideoFrame(frame(1));

  const keydown = (props) => {
    const ev = new Event('keydown', {cancelable: true});
    for (const [k, v] of Object.entries(props)) Object.defineProperty(ev, k, {value: v});
    keyboard.dispatchEvent(ev);
    return ev;
  };

  // 普通 ASCII 字母：拦截默认行为，直发远端 press_key，不进本地 textarea。
  assert.equal(keydown({key: 'a', code: 'KeyA'}).defaultPrevented, true);
  assert.equal(keydown({key: 'b', code: 'KeyB'}).defaultPrevented, true);
  assert.equal(keyboard.value, '');
  // Shift+1（远端符号 !）：带 shift 修饰键发 hotkey。
  keydown({key: '!', code: 'Digit1', shiftKey: true});
  // 按住普通字母允许远端连发；按住组合键不重复触发。
  keydown({key: 'a', code: 'KeyA', repeat: true});
  keydown({key: 'c', code: 'KeyC', metaKey: true, repeat: true});

  // 远端 Windows 输入法收到 a/s/d 等按键后若本地 IME 仍组合了输入，compositionend 兜底发中文。
  keyboard.emit('compositionstart', {});
  keyboard.value = '你好';
  keyboard.emit('compositionend', {data: '你好'});

  const nonText = actions.filter(a => a.name !== 'type_text');
  assert.deepEqual(nonText, [
    {name: 'press_key', args: {key: 'a'}},
    {name: 'press_key', args: {key: 'b'}},
    {name: 'hotkey', args: {keys: ['shift', '!']}},
    {name: 'press_key', args: {key: 'a'}},
  ]);
  assert.deepEqual(actions.at(-1), {name: 'type_text', args: {text: '你好'}});
  assert.equal(keyboard.value, '');
});

