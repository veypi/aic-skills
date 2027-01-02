// Render decoded H.264 frames and translate local gestures into MCP actions.
// The desktop has exactly one observation path: cua_cast. No screenshots.
const TEXT_ACTIONS = new Set(['type_text', 'press_key', 'hotkey', 'key_down', 'key_up', 'release_input']);
const sameVideoContext = (a, b) => a?.video === true && b?.video === true && a.epoch === b.epoch;

export class CuaViewer {
  constructor(canvas, keyboard, {action, gesture = () => {}, error = () => {}}) {
    this.canvas = canvas;
    this.keyboard = keyboard;
    this.action = action;
    this.gesture = gesture;
    this.error = error;
    this.platform = '';
    this.control = false;
    this.nativeInput = false;
    this.localMac = /mac/i.test(globalThis.navigator?.userAgent || globalThis.navigator?.platform || '');
    this.nativePointer = null;
    this.pressedKeys = new Set();
    this.closed = false;
    this.listeners = [];
    const on = (node, name, fn, options) => {
      node.addEventListener(name, fn, options);
      this.listeners.push(() => node.removeEventListener(name, fn, options));
    };
    on(canvas, 'pointerdown', event => {
      if (this.nativeInput) {
        if (!this.control || !this.frame || event.isPrimary === false) return;
        const point = this.point(event);
        if (!point) return;
        event.preventDefault();
        this.keyboard.focus({preventScroll: true});
        if (this.nativePointer && this.nativePointer.id !== event.pointerId) return;
        const button = ['left', 'middle', 'right'][event.button] || 'left';
        this.nativePointer = {id: event.pointerId, button, point};
        this.gesture(true);
        try { canvas.setPointerCapture?.(event.pointerId); } catch {}
        this.dispatch('mouse_down', {...point, button, modifiers: this.modifiers(event)}, this.frame);
        return;
      }
      if (!this.control || !this.frame || event.isPrimary === false) return;
      const point = this.point(event);
      if (!point) return;
      event.preventDefault();
      this.keyboard.focus({preventScroll:true});
      this.cancelPointer();
      this.pointer = {point, clientX:event.clientX, clientY:event.clientY, frame:this.frame, id:event.pointerId, button:event.button,
        started:Date.now(), modifier:this.modifiers(event), moved:false};
      this.gesture(true);
      canvas.setPointerCapture?.(event.pointerId);
    });
    on(canvas, 'pointermove', event => {
      if (event.isPrimary === false) return;
      this.updateLocalCursor(event);
      // 原生模式下按住移动也持续发送 move，由 C 侧按已按住按钮发 Dragged 事件。
      if (this.nativeInput) { this.queueHover(event); return; }
      if (this.pointer && event.pointerId === this.pointer.id) {
        const point = this.point(event);
        if (point && Math.hypot(event.clientX - this.pointer.clientX, event.clientY - this.pointer.clientY) >= 5)
          this.pointer.moved = true;
        return;
      }
      // 悬停移动（未按下按键）：实时节流发送，触控菜单/tooltip 可用。
      this.queueHover(event);
    });
    on(canvas, 'pointerleave', () => {
      this.localCursor = null;
    });
    on(canvas, 'pointerup', event => {
      if (this.nativeInput) {
        if (!this.nativePointer || this.nativePointer.id !== event.pointerId) return;
        event.preventDefault();
        const point = this.point(event) || this.nativePointer.point;
        const button = ['left', 'middle', 'right'][event.button] || this.nativePointer.button;
        this.nativePointer = null;
        this.dispatch('mouse_up', {...point, button, modifiers: this.modifiers(event)}, this.frame);
        this.gesture(false);
        try { if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId); } catch {}
        return;
      }
      const pointer = this.pointer;
      if (!pointer || pointer.id !== event.pointerId) return;
      event.preventDefault();
      const point = this.point(event);
      this.pointer = null;
      if (point && (pointer.frame === this.frame || sameVideoContext(pointer.frame, this.frame))) {
        const frame = sameVideoContext(pointer.frame, this.frame) ? this.frame : pointer.frame;
        const button = ['left', 'middle', 'right'][pointer.button];
        if (pointer.moved) {
          this.suppressClick = true;
          this.dispatch('drag', {from_x:pointer.point.x, from_y:pointer.point.y, to_x:point.x, to_y:point.y,
            button, duration_ms:Math.min(2000, Math.max(50, Date.now() - pointer.started)), modifier:pointer.modifier}, frame);
        } else if (pointer.button !== 0) {
          this.dispatch('click', {...point, button, count:1, modifier:pointer.modifier}, frame);
        }
      }
      this.gesture(false);
      if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    });
    on(canvas, 'click', event => {
      event.preventDefault();
      if (this.nativeInput) return;
      if (this.suppressClick) {this.suppressClick = false; return;}
      const point = this.point(event);
      if (!this.control || !point || !this.frame) return;
      const frame = this.frame, modifier = this.modifiers(event);
      // 单击绝不为双击识别等待 250ms；两次原生单击本身就是一次双击。
      this.dispatch('click', {...point, button:'left', count:1, modifier}, frame);
    });
    on(canvas, 'contextmenu', event => event.preventDefault());
    on(canvas, 'auxclick', event => event.preventDefault());
    on(canvas, 'pointercancel', () => {
      if (this.nativeInput) { this.releaseNativeInput(); return; }
      this.cancelPointer();
    });
    on(canvas, 'lostpointercapture', () => this.cancelPointer());
    on(canvas, 'wheel', event => {
      const point = this.point(event);
      if (!this.control || !this.frame || !point) return;
      event.preventDefault();
      if (event.deltaMode === 0) {
        // 触控板像素级滚动：把原始 dx/dy 交给设备侧累加余数与合并，不粗化成整行。
        if (!event.deltaX && !event.deltaY) return;
        this.dispatch('scroll', {...point, delta_x:event.deltaX, delta_y:event.deltaY}, this.frame);
        return;
      }
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = horizontal ? event.deltaX : event.deltaY;
      if (!delta) return;
      const direction = horizontal ? (delta > 0 ? 'right' : 'left') : (delta > 0 ? 'down' : 'up');
      const divisor = event.deltaMode === 2 ? 1 : 3;
      const amount = Math.min(10, Math.max(1, Math.ceil(Math.abs(delta) / divisor)));
      this.dispatch('scroll', {...point, direction, amount, by:event.deltaMode === 2 ? 'page' : 'line'}, this.frame);
    }, {passive:false});
    on(keyboard, 'keydown', event => {
      if (this.nativeInput) {
        if (!this.control || !this.frame) return;
        if (event.isComposing || this.composing || event.key === 'Process' || event.key === 'Dead') return;
        // Cmd/Ctrl+V 交给浏览器 paste 事件读取剪贴板文本直投。
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v' && !event.altKey) return;
        event.preventDefault();
        const code = event.code || '';
        // 非 ASCII 单字符（非修饰组合）直接走 Unicode 文本注入，避免布局差异产生乱码。
        if (event.key && Array.from(event.key).length === 1 && event.key.codePointAt(0) >= 128
            && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (!event.repeat) this.dispatch('type_text', {text: event.key});
          return;
        }
        if (!code && !event.key) return;
        const keyTag = code || event.key;
        if (!event.repeat && this.pressedKeys.has(keyTag)) return;
        this.pressedKeys.add(keyTag);
        this.dispatch('key_down', {code, key: event.key, modifiers: this.modifiers(event), repeat: !!event.repeat});
        return;
      }
      if (!this.control || !this.frame || event.isComposing || event.key === 'Process' || event.key === 'Dead') return;
      if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v' && !event.altKey) return;
      // 远端按键直通：普通 ASCII 字母也在 keydown 拦截并 preventDefault 后发到远端，
      // 由 Windows 自己的输入法在远端画面里弹候选框处理中文；本地 textarea 不收字母，
      // 避免本地候选框弹出且裸字母先漏进远端。未被拦截的 IME 组合仍由 compositionend 兜底。
      const modifiers = this.modifiers(event);
      const key = keyName(event.key, this.platform);
      if (!key) return;
      event.preventDefault();
      if (event.repeat && modifiers.length) return;
      if (modifiers.length) this.dispatch('hotkey', {keys:[...modifiers, key]});
      else this.dispatch('press_key', {key});
    });
    on(keyboard, 'keyup', event => {
      if (!this.nativeInput || !this.control || !this.frame) return;
      event.preventDefault();
      const code = event.code || '', keyTag = code || event.key;
      this.pressedKeys.delete(keyTag);
      this.dispatch('key_up', {code, key: event.key, modifiers: this.modifiers(event)});
    });
    on(keyboard, 'paste', event => {
      if (!this.control || !this.frame) return;
      const text = event.clipboardData?.getData('text/plain');
      if (!text) return;
      event.preventDefault();
      this.keyboard.value = '';
      this.dispatch('type_text', {text});
    });
    on(keyboard, 'compositionstart', () => {
      if (!this.control || !this.frame) return;
      this.composing = true;
      this.gesture(true);
    });
    on(keyboard, 'compositionend', event => {
      this.composing = false;
      if (this.nativeInput && event?.data) {
        const text = event.data;
        this.keyboard.value = '';
        this.dispatch('type_text', {text});
      } else {
        this.commitText();
      }
      this.gesture(false);
    });
    on(keyboard, 'input', event => {if (!event.isComposing) this.commitText();});
    on(keyboard, 'blur', () => this.cancelCoordinates());
  }

  setPlatform(platform) {this.platform = String(platform || '').toLowerCase();}
  setNativeInput(value) {
    value = Boolean(value);
    if (value === this.nativeInput) return;
    this.cancelInput();
    this.nativeInput = value;
  }
  setControl(value) {
    this.control = Boolean(value);
    if (!this.control) this.cancelInput();
  }
  modifiers(event) {
    const mac = /darwin|mac/.test(this.platform);
    // Mac 键盘操控 Windows/Linux 时，Command 键映射为 Ctrl（Cmd+C/V → Ctrl+C/V），与主流远控一致。
    const cmdAsCtrl = !mac && this.localMac;
    const list = [event.ctrlKey && 'ctrl',
      event.metaKey && (mac ? 'cmd' : (cmdAsCtrl ? 'ctrl' : 'win')),
      event.altKey && (mac ? 'option' : 'alt'), event.shiftKey && 'shift'].filter(Boolean);
    return Array.from(new Set(list));
  }
  // updateLocalCursor 在 canvas 上即时画一个轻量指针环，不等下一帧画面回传也有跟手反馈。
  updateLocalCursor(event) {
    if (!this.control || !this.frame || !this.canvas.width) { this.localCursor = null; return; }
    const rect = this.canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / this.canvas.width, rect.height / this.canvas.height);
    if (!Number.isFinite(scale) || scale <= 0) return;
    const x = (event.clientX - rect.left - (rect.width - this.canvas.width * scale) / 2) / scale;
    const y = (event.clientY - rect.top - (rect.height - this.canvas.height * scale) / 2) / scale;
    this.localCursor = x >= 0 && y >= 0 && x < this.canvas.width && y < this.canvas.height ? {x, y} : null;
  }

  queueHover(event) {
    if (!this.control || !this.frame) return;
    const point = this.point(event);
    if (!point) return;
    this.pendingHover = {point, frame: this.frame};
    const now = performance.now();
    const elapsed = now - (this.lastHoverAt || 0);
    if (elapsed >= 25) {
      this.flushHover();
      return;
    }
    if (!this.hoverTimer) {
      this.hoverTimer = setTimeout(() => {
        this.hoverTimer = null;
        this.flushHover();
      }, Math.max(1, 25 - elapsed));
    }
  }

  flushHover() {
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
    const pending = this.pendingHover;
    this.pendingHover = null;
    if (!pending || !this.control || this.closed || !this.frame) return;
    this.lastHoverAt = performance.now();
    this.dispatch('move', {...pending.point}, pending.frame);
  }

  drawLocalCursor(ctx) {
    const cursor = this.localCursor;
    if (!cursor || !this.control || typeof ctx.save !== 'function') return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  point(event) {
    if (!this.frame || !this.canvas.width || !this.canvas.height) return null;
    const rect = this.canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / this.canvas.width, rect.height / this.canvas.height);
    if (!Number.isFinite(scale) || scale <= 0) return null;
    const x = (event.clientX - rect.left - (rect.width - this.canvas.width * scale) / 2) / scale;
    const y = (event.clientY - rect.top - (rect.height - this.canvas.height * scale) / 2) / scale;
    if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) return null;
    const sourceWidth = this.frame.sourceWidth || this.canvas.width;
    const sourceHeight = this.frame.sourceHeight || this.canvas.height;
    return {x:Math.min(sourceWidth - 1, Math.floor(x * sourceWidth / this.canvas.width)),
      y:Math.min(sourceHeight - 1, Math.floor(y * sourceHeight / this.canvas.height))};
  }

  // Continuous frames never cancel an in-progress pointer, IME composition or wheel batch.
  showVideoFrame(frame) {
    if (this.closed) return null;
    const width = frame.previewWidth || frame.videoFrame.displayWidth || frame.videoFrame.codedWidth;
    const height = frame.previewHeight || frame.videoFrame.displayHeight || frame.videoFrame.codedHeight;
    const sourceWidth = frame.sourceWidth || width, sourceHeight = frame.sourceHeight || height;
    if (![width, height, sourceWidth, sourceHeight].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new Error('Invalid CUA video coordinate dimensions');
    }
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const ctx = this.canvas.getContext('2d');
    ctx.drawImage(frame.videoFrame, 0, 0);
    this.drawLocalCursor(ctx);
    this.frame = {...frame, width, height, sourceWidth, sourceHeight};
    return this.frame;
  }

  run(name, args, frame = this.frame) {
    const current = this.frame, text = TEXT_ACTIONS.has(name);
    const continuousVideo = sameVideoContext(frame, current);
    if (this.closed || !this.control || !frame || !current
        || (text ? frame.epoch !== current.epoch : frame !== current && !continuousVideo)) {
      throw new Error('A current video frame and control mode are required');
    }
    return this.action(name, {...args}, text ? current : continuousVideo ? current : frame);
  }
  dispatch(name, args, frame = this.frame) {
    this.run(name, args, frame).catch(error => {if (!this.closed) this.error(error);});
  }
  typeText(text) {
    if (!String(text).length) return Promise.resolve();
    return this.run('type_text', {text:String(text)});
  }
  pressKey(key) {
    key = keyName(key);
    return key ? this.run('press_key', {key}) : Promise.resolve();
  }
  hotkey(keys) {
    keys = keys.map(keyName);
    return keys.length >= 2 && keys.every(Boolean) ? this.run('hotkey', {keys}) : Promise.resolve();
  }
  commitText() {
    if (this.composing || !this.keyboard.value) return;
    const text = this.keyboard.value;
    this.keyboard.value = '';
    this.dispatch('type_text', {text});
  }
  releaseNativeInput() {
    const hadHeld = this.pressedKeys.size > 0 || !!this.nativePointer;
    this.pressedKeys.clear();
    if (this.nativePointer && this.control && this.frame && !this.closed) {
      const p = this.nativePointer.point, button = this.nativePointer.button;
      this.nativePointer = null;
      this.dispatch('mouse_up', {...p, button, modifiers: []}, this.frame);
    }
    this.nativePointer = null;
    if (this.nativeInput && this.control && this.frame && !this.closed) {
      this.dispatch('release_input', {}, this.frame);
    }
  }
  cancelPointer() {
    if (this.nativePointer) {
      const id = this.nativePointer.id;
      this.nativePointer = null;
      try { if (this.canvas.hasPointerCapture?.(id)) this.canvas.releasePointerCapture(id); } catch {}
      this.gesture(!!this.composing);
    }
    if (this.pointer) {
      const id = this.pointer.id;
      this.pointer = null;
      if (this.canvas.hasPointerCapture?.(id)) this.canvas.releasePointerCapture(id);
      this.gesture(!!this.composing);
    }
  }
  cancelCoordinates() {
    this.cancelPointer();
    this.suppressClick = false;
    this.gesture(!!this.composing);
  }
  cancelInput() {
    if (this.nativeInput) this.releaseNativeInput();
    this.composing = false;
    this.localCursor = null;
    this.pendingHover = null;
    if (this.hoverTimer) { clearTimeout(this.hoverTimer); this.hoverTimer = null; }
    this.cancelCoordinates();
    this.keyboard.value = '';
    this.gesture(false);
  }
  clear() {
    this.frame = null;
    this.cancelInput();
    this.canvas.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.clear();
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
  }
}

function keyName(key, platform = '') {
  const mac = /darwin|mac/.test(String(platform || ''));
  const named = mac
    ? {Enter:'return', Escape:'esc', Backspace:'backspace', Delete:'del', delete:'del', Tab:'tab', ' ':'space',
      ArrowUp:'up', ArrowDown:'down', ArrowLeft:'left', ArrowRight:'right', Home:'home', End:'end',
      PageUp:'pageup', PageDown:'pagedown'}
    : {Enter:'return', Escape:'escape', Backspace:'backspace', Delete:'delete', delete:'delete', Tab:'tab', ' ':'space',
      ArrowUp:'up', ArrowDown:'down', ArrowLeft:'left', ArrowRight:'right', Home:'home', End:'end',
      PageUp:'pageup', PageDown:'pagedown'};
  if (named[key]) return named[key];
  if (typeof key !== 'string') return null;
  if (/^(?:[!-~]|f(?:[1-9]|1[0-2]))$/i.test(key)) return key.toLowerCase();
  const vocab = mac
    ? ['return', 'esc', 'backspace', 'del', 'tab', 'space', 'up', 'down', 'left', 'right',
      'home', 'end', 'pageup', 'pagedown', 'ctrl', 'cmd', 'win', 'alt', 'option', 'shift']
    : ['return', 'escape', 'backspace', 'delete', 'tab', 'space', 'up', 'down', 'left', 'right',
      'home', 'end', 'pageup', 'pagedown', 'ctrl', 'win', 'alt', 'shift'];
  return vocab.includes(key) ? key : null;
}
