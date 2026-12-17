// player.js — 舞台媒体播放（命令式 DOM）：图片、单路视频、RGB + 灰度 alpha 双轨视频。
// 双轨合成走 WebGL：alpha 轨的灰度当透明度，输出预乘 alpha。WebGL 不可用或跨源受限时退回
// 只播 RGB，并通过 onNotice('alpha') 明确告知，不静默丢透明。
// 资源地址由调用方给（$fs 租约 url 或外链），本模块不碰 $fs。

const FILL = 'width:100%;height:100%;object-fit:contain'
const HIDDEN = 'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none'

const VS =
  'attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x*0.5+0.5, 0.5-p.y*0.5); gl_Position = vec4(p, 0.0, 1.0); }'
const FS =
  'precision mediump float; varying vec2 uv; uniform sampler2D rgb; uniform sampler2D a;' +
  'void main(){ vec4 c = texture2D(rgb, uv); float m = texture2D(a, uv).r; gl_FragColor = vec4(c.rgb * m, m); }'

const node = (tag, style) => {
  const el = document.createElement(tag)
  if (style) el.style.cssText = style
  return el
}

// 示例数据没有真实文件：用带文件名的占位图代替（仅 ?sample= 用）。
export const mockShot = (label) => {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  }[c]))
  let hue = 0
  for (const c of String(label)) hue = (hue * 31 + c.charCodeAt(0)) % 360
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360">` +
    `<rect width="480" height="360" fill="hsl(${hue} 45% 82%)"/>` +
    `<text x="240" y="185" text-anchor="middle" font-family="sans-serif" font-size="18" ` +
    `fill="#222">${esc(label)}</text></svg>`
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg)
}

const makeVideo = (src, style) => {
  const v = node('video', style)
  v.muted = true
  v.playsInline = true
  v.preload = 'auto'
  v.crossOrigin = 'anonymous'
  v.src = src
  return v
}

const setupGL = (canvas) => {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false })
  if (!gl) return null
  const shader = (type, src) => {
    const s = gl.createShader(type)
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed')
    }
    return s
  }
  const prog = gl.createProgram()
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS))
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null
  gl.useProgram(prog)
  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'p')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  const texture = (unit) => {
    const t = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return t
  }
  const tRGB = texture(0)
  const tA = texture(1)
  gl.uniform1i(gl.getUniformLocation(prog, 'rgb'), 0)
  gl.uniform1i(gl.getUniformLocation(prog, 'a'), 1)
  return { gl, tRGB, tA }
}

const drawFrame = (ctx, rgb, alpha) => {
  const { gl, tRGB, tA } = ctx
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tRGB)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rgb)
  gl.activeTexture(gl.TEXTURE1)
  gl.bindTexture(gl.TEXTURE_2D, tA)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, alpha)
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}

// createPlayer(host) → { show(spec), clear(), pause(), resume(), dispose() }
// spec: { kind:'image'|'video', url, alpha?, fallbackUrl?, loop?, mock?, label?, onEnded?, onError?, onNotice?, onSize? }
export function createPlayer(host) {
  let nodes = []
  let videos = []
  let raf = 0
  let gl = null
  let disposed = false
  let paused = false
  let generation = 0

  const clear = () => {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
    for (const v of videos) {
      try { v.pause() } catch { /* 已停 */ }
    }
    videos = []
    for (const n of nodes) {
      try { n.remove() } catch { /* 已移除 */ }
    }
    nodes = []
    gl = null
  }

  const attach = (el) => {
    host.appendChild(el)
    nodes.push(el)
    return el
  }

  const showMock = (spec) => {
    spec.onSize?.(480, 360)
    if (spec.kind === 'image') {
      const img = attach(node('img', FILL))
      img.alt = spec.label || ''
      img.src = mockShot(spec.label || '')
      return
    }
    const box = attach(node(
      'div',
      'display:flex;flex-direction:column;align-items:center;gap:8px;padding:16px;' +
      'text-align:center;word-break:break-all;color:var(--text-color-secondary);font-size:var(--font-size-sm)',
    ))
    box.innerHTML =
      '<svg width="40" height="40" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M8 5v14l11-7z" fill="currentColor"></path></svg><span></span>'
    box.lastChild.textContent = spec.label || ''
  }

  const showImage = (spec) => {
    const img = attach(node('img', FILL))
    img.alt = spec.label || ''
    img.onerror = () => spec.onError?.(new Error('image load failed'))
    img.onload = () => spec.onSize?.(img.naturalWidth, img.naturalHeight)
    img.src = spec.url
  }

  const fallbackToRGB = (spec, rgb, alpha, canvas) => {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
    try { alpha.pause(); alpha.remove() } catch { /* 已移除 */ }
    try { canvas.remove() } catch { /* 已移除 */ }
    nodes = nodes.filter((n) => n !== alpha && n !== canvas)
    videos = videos.filter((v) => v !== alpha)
    rgb.style.cssText = FILL
    gl = null
    spec.onNotice?.('alpha')
    if (rgb.paused) rgb.play().catch(() => {})
  }

  const showVideo = async (spec, mine) => {
    const rgb = makeVideo(spec.url, spec.alpha ? HIDDEN : FILL)
    // fallbackUrl：首选地址加载失败时换它（如同路径 .mov 不存在 / 放不了时回退 .webm）
    let triedFallback = !spec.fallbackUrl || !!spec.alpha
    rgb.loop = !!spec.loop
    rgb.onerror = () => {
      if (!triedFallback) {
        triedFallback = true
        rgb.src = spec.fallbackUrl
        rgb.play().catch(() => {})
        return
      }
      spec.onError?.(new Error('video load failed'))
    }
    rgb.onended = () => { if (!spec.loop) spec.onEnded?.() }
    rgb.addEventListener('loadedmetadata', () => {
      spec.onSize?.(rgb.videoWidth, rgb.videoHeight)
    })
    attach(rgb)
    videos.push(rgb)
    if (!spec.alpha) {
      await rgb.play().catch((error) => spec.onError?.(error))
      return
    }
    const alpha = makeVideo(spec.alpha, HIDDEN)
    alpha.loop = !!spec.loop
    alpha.onerror = () => spec.onError?.(new Error('alpha track load failed'))
    attach(alpha)
    videos.push(alpha)
    const canvas = attach(node('canvas', FILL))
    try {
      gl = setupGL(canvas)
    } catch {
      gl = null
    }
    if (!gl) {
      fallbackToRGB(spec, rgb, alpha, canvas)
      await rgb.play().catch((error) => spec.onError?.(error))
      return
    }
    rgb.addEventListener('loadedmetadata', () => {
      canvas.width = rgb.videoWidth || 1
      canvas.height = rgb.videoHeight || 1
    })
    alpha.addEventListener('loadedmetadata', () => {
      try { alpha.currentTime = rgb.currentTime } catch { /* 尚不可寻址 */ }
    })
    await Promise.all([rgb.play(), alpha.play()]).catch((error) => spec.onError?.(error))
    if (mine !== generation) return
    let failed = false
    const frame = () => {
      if (disposed || failed) return
      raf = requestAnimationFrame(frame)
      if (paused || rgb.paused || rgb.readyState < 2 || alpha.readyState < 2) return
      if (Math.abs(alpha.currentTime - rgb.currentTime) > 0.08) {
        try { alpha.currentTime = rgb.currentTime } catch { /* 保持 */ }
      }
      try {
        drawFrame(gl, rgb, alpha)
      } catch {
        failed = true
        fallbackToRGB(spec, rgb, alpha, canvas)
      }
    }
    raf = requestAnimationFrame(frame)
  }

  return {
    async show(spec) {
      const mine = ++generation
      clear()
      if (disposed || !host || !spec) return
      paused = false
      if (spec.mock) return showMock(spec)
      if (spec.kind === 'image') return showImage(spec)
      return showVideo(spec, mine)
    },
    clear,
    pause() {
      paused = true
      for (const v of videos) {
        try { v.pause() } catch { /* 已停 */ }
      }
    },
    resume() {
      paused = false
      for (const v of videos) {
        if (!v.ended) v.play().catch(() => {})
      }
    },
    dispose() {
      disposed = true
      clear()
    },
  }
}
