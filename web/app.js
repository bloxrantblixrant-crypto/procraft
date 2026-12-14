// ProCraft in the browser: paint with a finger or a pen on a sheet of paper, with pressure,
// a soft brush, ink and an eraser, colours, undo and redo, pinch to zoom, and a PNG to save.
// The styles are in web/style.css; what it paints on is a plain canvas.

const stage = document.getElementById('stage')
const art = document.getElementById('artwork')
const ctx = art.getContext('2d', { willReadFrequently: true })

// the stroke being drawn, filled in offscreen and put on the artwork as it ends
const wet = document.createElement('canvas')
const wetCtx = wet.getContext('2d')

const ui = {
  size: document.getElementById('size'),
  sizeValue: document.getElementById('size-value'),
  opacity: document.getElementById('opacity'),
  opacityValue: document.getElementById('opacity-value'),
  swatch: document.getElementById('swatch'),
  panel: document.getElementById('colour-panel'),
  square: document.getElementById('sv'),
  hue: document.getElementById('hue'),
  hex: document.getElementById('hex'),
  swatches: document.getElementById('swatches'),
  hint: document.getElementById('hint'),
}

const PAPER = '#fbf9f5'
const UNDO_STEPS = 8
const PRESETS = [
  '#141216', '#3f3a44', '#8d8781', '#c8c2ba',
  '#ffffff', '#e2572b', '#f3a34d', '#ffd166',
  '#57b56b', '#2f8fd0', '#5b4bd6', '#a83a86',
]

let colour = { h: 18, s: 0.12, v: 0.08 }
let tool = 'soft'
let recents = []

let baseScale = 1
let zoom = 1
let panX = 0
let panY = 0

// every pointer on the sheet: one paints, two pinch and pan
const pointers = new Map()
let stroke = null
let pinch = null
// the sheet's place on screen, read once for each pointer event rather than once for each sample
let artBox = null
const undoStack = []
const redoStack = []

// ——— colour ———

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const mix = (a, b, t) => a + (b - a) * t

// HSV, each from 0 to 1 but the hue (a turn, 0 to 360), to RGB, each 0 to 255
function hsvRgb(h, s, v) {
  h = ((h % 360) + 360) % 360
  const one = (n) => {
    const k = (n + h / 60) % 6
    return v * 255 - v * s * 255 * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return [one(5), one(3), one(1)]
}

function rgbHsv([r, g, b]) {
  r /= 255
  g /= 255
  b /= 255
  const top = Math.max(r, g, b)
  const low = Math.min(r, g, b)
  const span = top - low
  let h = 0
  if (span > 0) {
    if (top === r) h = 60 * (((g - b) / span + 6) % 6)
    else if (top === g) h = 60 * ((b - r) / span + 2)
    else h = 60 * ((r - g) / span + 4)
  }
  return { h, s: top > 0 ? span / top : 0, v: top }
}

const css = (c) => {
  const [r, g, b] = hsvRgb(c.h, c.s, c.v)
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`
}

const hexOf = (c) => {
  const bytes = hsvRgb(c.h, c.s, c.v)
  return '#' + bytes.map((n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('')
}

// '#f3a' or '#ff33aa' to a colour, or null when it isn't one
function fromHex(text) {
  const bare = String(text).trim().replace(/^#/, '')
  const six = bare.length === 3 ? bare.split('').map((n) => n + n).join('') : bare
  if (!/^[0-9a-f]{6}$/i.test(six)) return null
  return rgbHsv([0, 2, 4].map((at) => parseInt(six.slice(at, at + 2), 16)))
}

// ——— the sheet ———

function sizeSheet() {
  const box = stage.getBoundingClientRect()
  const scale = Math.sqrt(1_700_000 / Math.max(1, box.width * box.height))
  art.width = clamp(Math.round(box.width * scale), 480, 2048)
  art.height = clamp(Math.round(box.height * scale), 480, 3072)
  wet.width = art.width
  wet.height = art.height
  fillPaper()
}

function fillPaper() {
  ctx.save()
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, art.width, art.height)
  ctx.restore()
}

// the sheet on screen, as large as fits the stage and as zoomed in as the fingers left it
function fit() {
  const box = stage.getBoundingClientRect()
  baseScale = Math.max(0.02, Math.min((box.width - 12) / art.width, (box.height - 12) / art.height))
  zoom = 1
  panX = 0
  panY = 0
  art.style.width = art.width * baseScale + 'px'
  art.style.height = art.height * baseScale + 'px'
  show()
}

function show() {
  art.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`
}

// the sheet's own pixels under a pointer, whatever the zoom and pan
function sheetPoint(e) {
  const box = artBox || art.getBoundingClientRect()
  return {
    x: clamp((e.clientX - box.left) * art.width / box.width, 0, art.width),
    y: clamp((e.clientY - box.top) * art.height / box.height, 0, art.height),
  }
}

function onSheet(e) {
  const box = artBox || art.getBoundingClientRect()
  return e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
}

// what a pen presses with (0 to 1); a finger or a mouse presses alike
function pressureOf(e) {
  if (e.pointerType === 'pen') return e.pressure > 0 ? clamp(e.pressure, 0.04, 1) : 0.5
  return 0.55
}

// ——— the brushes ———

// a round tip of one colour only (black, its alpha the tip's shape), so a stroke can wear any
function makeTip(stops) {
  const size = 192
  const tip = document.createElement('canvas')
  tip.width = size
  tip.height = size
  const g = tip.getContext('2d')
  const radius = size / 2
  const gradient = g.createRadialGradient(radius, radius, 0, radius, radius, radius)
  for (const [at, alpha] of stops) gradient.addColorStop(at, `rgba(0,0,0,${alpha})`)
  g.fillStyle = gradient
  g.beginPath()
  g.arc(radius, radius, radius, 0, Math.PI * 2)
  g.fill()
  return tip
}

const TIPS = {
  soft: makeTip([[0, 1], [0.26, 0.74], [0.52, 0.32], [0.78, 0.09], [1, 0]]),
  ink: makeTip([[0, 1], [0.8, 1], [0.9, 0.76], [0.96, 0.3], [1, 0]]),
  eraser: makeTip([[0, 1], [0.4, 0.92], [0.7, 0.46], [0.9, 0.12], [1, 0]]),
}

const sizeOf = () => Number(ui.size.value)
const opacityOf = () => Number(ui.opacity.value) / 100
const radiusOf = (pressure) => Math.max(0.5, sizeOf() / 2 * (0.22 + 0.78 * pressure))

// ——— the stroke ———

function stamp(x, y, radius, pressure) {
  wetCtx.globalAlpha = 0.22 + 0.78 * pressure
  wetCtx.drawImage(stroke.tip, x - radius, y - radius, radius * 2, radius * 2)
}

function begin(e) {
  const point = sheetPoint(e)
  const pressure = pressureOf(e)
  const radius = radiusOf(pressure)
  const source = TIPS[tool] || TIPS.soft

  // the tip wears this stroke's colour; an eraser keeps its shape's own alpha
  const tip = document.createElement('canvas')
  tip.width = source.width
  tip.height = source.height
  const g = tip.getContext('2d')
  g.drawImage(source, 0, 0)
  if (tool !== 'eraser') {
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = css(colour)
    g.fillRect(0, 0, tip.width, tip.height)
  }

  wetCtx.clearRect(0, 0, wet.width, wet.height)
  wetCtx.globalCompositeOperation = 'source-over'
  stroke = { tip, eraser: tool === 'eraser', raw: point, at: point, radius }
  stamp(point.x, point.y, radius, pressure)
  ui.hint?.classList.add('gone')
}

function extend(e) {
  const point = sheetPoint(e)
  const pressure = pressureOf(e)
  const radius = radiusOf(pressure)

  // the raw points come in faster than a hand wants them straight: eased into one another
  const next = { x: mix(stroke.raw.x, point.x, 0.62), y: mix(stroke.raw.y, point.y, 0.62) }
  const distance = Math.hypot(next.x - stroke.at.x, next.y - stroke.at.y)
  const spacing = Math.max(0.8, Math.min(radius, 60) * 0.16)
  const steps = Math.max(1, Math.ceil(distance / spacing))
  for (let at = 1; at <= steps; at += 1) {
    const t = at / steps
    stamp(mix(stroke.at.x, next.x, t), mix(stroke.at.y, next.y, t), mix(stroke.radius, radius, t), pressure)
  }

  stroke.raw = point
  stroke.at = next
  stroke.radius = radius
}

function end() {
  if (!stroke) return
  ctx.save()
  ctx.globalAlpha = opacityOf()
  ctx.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over'
  ctx.drawImage(wet, 0, 0)
  ctx.restore()
  stroke = null
  snapshot()
}

// two fingers on the sheet take over from the stroke: what it had started is let go
function cancel() {
  if (!stroke) return
  stroke = null
  wetCtx.clearRect(0, 0, wet.width, wet.height)
}

// ——— undo and redo ———

function snapshot() {
  undoStack.push(ctx.getImageData(0, 0, art.width, art.height))
  if (undoStack.length > UNDO_STEPS) undoStack.shift()
  redoStack.length = 0
  buttons()
}

function undo() {
  const image = undoStack.pop()
  if (!image) return
  redoStack.push(ctx.getImageData(0, 0, art.width, art.height))
  ctx.putImageData(image, 0, 0)
  buttons()
}

function redo() {
  const image = redoStack.pop()
  if (!image) return
  undoStack.push(ctx.getImageData(0, 0, art.width, art.height))
  ctx.putImageData(image, 0, 0)
  buttons()
}

function buttons() {
  document.querySelector('[data-action="undo"]').disabled = undoStack.length === 0
  document.querySelector('[data-action="redo"]').disabled = redoStack.length === 0
}

// ——— a finger or a pen, and two of them ———

stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  artBox = art.getBoundingClientRect()
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 1) {
    if (onSheet(e)) begin(e)
  } else if (pointers.size === 2) {
    cancel()
    startPinch()
  }
})

window.addEventListener('pointermove', (e) => {
  const held = pointers.get(e.pointerId)
  if (!held) return
  held.x = e.clientX
  held.y = e.clientY
  artBox = art.getBoundingClientRect()

  if (pointers.size >= 2) {
    movePinch()
    return
  }
  if (!stroke) return

  // a pen reports its samples between two moves: all of them are painted
  const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
  for (const sample of samples.length > 0 ? samples : [e]) extend(sample)
})

function release(e) {
  if (!pointers.delete(e.pointerId)) return
  if (pointers.size === 0) {
    end()
    pinch = null
  } else if (pointers.size < 2) {
    pinch = null
  }
}

window.addEventListener('pointerup', release)
window.addEventListener('pointercancel', release)

function twoPointers() {
  return [...pointers.values()].slice(0, 2)
}

function startPinch() {
  const [a, b] = twoPointers()
  const box = stage.getBoundingClientRect()
  pinch = {
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    middle: { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top },
    zoom,
    panX,
    panY,
  }
}

// the sheet turns and moves with the fingers, the point between them staying under them
function movePinch() {
  if (!pinch) return startPinch()
  const [a, b] = twoPointers()
  const box = stage.getBoundingClientRect()
  const middle = { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top }
  const next = clamp(pinch.zoom * Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance, 0.5, 8)
  const ratio = next / pinch.zoom
  const cx = box.width / 2
  const cy = box.height / 2
  panX = middle.x - cx - (pinch.middle.x - cx - pinch.panX) * ratio
  panY = middle.y - cy - (pinch.middle.y - cy - pinch.panY) * ratio
  zoom = next
  show()
}

// a trackpad or a mouse wheel zooms the same way, about where it points
stage.addEventListener('wheel', (e) => {
  e.preventDefault()
  const box = stage.getBoundingClientRect()
  const middle = { x: e.clientX - box.left, y: e.clientY - box.top }
  const cx = box.width / 2
  const cy = box.height / 2
  const next = clamp(zoom * Math.exp(-e.deltaY * 0.0016), 0.5, 8)
  const ratio = next / zoom
  panX = middle.x - cx - (middle.x - cx - panX) * ratio
  panY = middle.y - cy - (middle.y - cy - panY) * ratio
  zoom = next
  show()
}, { passive: false })

// ——— the tools ———

function selectTool(name) {
  tool = name
  for (const button of document.querySelectorAll('[data-tool]')) {
    button.setAttribute('aria-pressed', String(button.dataset.tool === name))
  }
}

function setSize(value) {
  ui.size.value = String(clamp(Math.round(value), 1, 160))
  ui.sizeValue.textContent = ui.size.value
}

function setColour(next, remember = false) {
  colour = { h: ((next.h % 360) + 360) % 360, s: clamp(next.s, 0, 1), v: clamp(next.v, 0, 1) }
  ui.swatch.style.background = css(colour)
  ui.hex.value = hexOf(colour)
  ui.hue.value = String(Math.round(colour.h))
  drawSquare(remember)
}

function rememberColour() {
  const hex = hexOf(colour)
  recents = [hex, ...recents.filter((one) => one !== hex)].slice(0, 8)
  drawSwatches()
}

function drawSwatches() {
  ui.swatches.replaceChildren()
  for (const hex of [...PRESETS, ...recents]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'swatch-choice'
    button.style.background = hex
    button.title = hex
    button.setAttribute('aria-label', `Paint with ${hex}`)
    button.dataset.hex = hex
    ui.swatches.append(button)
  }
}

// the saturation and brightness square: this hue at every saturation and brightness, and
// where this colour lies on it
function drawSquare(mark = false) {
  const square = ui.square
  const g = square.getContext('2d')
  const [r, green, b] = hsvRgb(colour.h, 1, 1)
  g.fillStyle = `rgb(${r} ${green} ${b})`
  g.fillRect(0, 0, square.width, square.height)

  const white = g.createLinearGradient(0, 0, square.width, 0)
  white.addColorStop(0, 'rgba(255,255,255,1)')
  white.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = white
  g.fillRect(0, 0, square.width, square.height)

  const black = g.createLinearGradient(0, 0, 0, square.height)
  black.addColorStop(0, 'rgba(0,0,0,0)')
  black.addColorStop(1, 'rgba(0,0,0,1)')
  g.fillStyle = black
  g.fillRect(0, 0, square.width, square.height)

  const x = colour.s * square.width
  const y = (1 - colour.v) * square.height
  g.beginPath()
  g.arc(clamp(x, 2, square.width - 2), clamp(y, 2, square.height - 2), 7, 0, Math.PI * 2)
  g.strokeStyle = '#fff'
  g.lineWidth = 3
  g.stroke()
  g.strokeStyle = 'rgba(0,0,0,.55)'
  g.lineWidth = 1
  g.stroke()

  if (mark) rememberColour()
}

function pickSquare(e) {
  const box = ui.square.getBoundingClientRect()
  setColour({
    h: colour.h,
    s: clamp((e.clientX - box.left) / box.width, 0, 1),
    v: 1 - clamp((e.clientY - box.top) / box.height, 0, 1),
  })
}

// ——— save, clear and fit ———

async function save() {
  const blob = await new Promise((resolve) => art.toBlob(resolve, 'image/png'))
  if (!blob) return
  const name = `procraft-${new Date().toISOString().slice(0, 10)}.png`
  const file = new File([blob], name, { type: 'image/png' })

  // the share sheet where it takes a picture (Safari on iOS, and the desktop browsers)
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch {
      // dismissed, or refused: the download is there instead
    }
  }

  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}

function clear() {
  if (!window.confirm('Clear the canvas?')) return
  undoStack.push(ctx.getImageData(0, 0, art.width, art.height))
  if (undoStack.length > UNDO_STEPS) undoStack.shift()
  redoStack.length = 0
  fillPaper()
  buttons()
}

// ——— what the bars do ———

for (const button of document.querySelectorAll('[data-tool]')) {
  button.addEventListener('click', () => selectTool(button.dataset.tool))
}

for (const button of document.querySelectorAll('[data-action]')) {
  button.addEventListener('click', () => {
    switch (button.dataset.action) {
      case 'undo': undo(); break
      case 'redo': redo(); break
      case 'save': save(); break
      case 'clear': clear(); break
      case 'fit': fit(); break
      case 'colour': drawSquare(); ui.panel.showModal(); break
      case 'close-colour': ui.panel.close(); break
      default: break
    }
  })
}

ui.size.addEventListener('input', () => { ui.sizeValue.textContent = ui.size.value })
ui.opacity.addEventListener('input', () => { ui.opacityValue.textContent = ui.opacity.value + '%' })

ui.hue.addEventListener('input', () => {
  setColour({ h: Number(ui.hue.value), s: colour.s, v: colour.v })
})

ui.hex.addEventListener('change', () => {
  const next = fromHex(ui.hex.value)
  if (next) setColour(next, true)
  else ui.hex.value = hexOf(colour)
})

ui.square.addEventListener('pointerdown', (e) => {
  ui.square.setPointerCapture(e.pointerId)
  pickSquare(e)
})

ui.square.addEventListener('pointerup', () => rememberColour())

ui.square.addEventListener('pointermove', (e) => {
  if (e.buttons > 0 || (e.pointerType !== 'mouse' && ui.square.hasPointerCapture(e.pointerId))) pickSquare(e)
})

ui.swatches.addEventListener('click', (e) => {
  const button = e.target.closest('[data-hex]')
  const next = button ? fromHex(button.dataset.hex) : null
  if (next) setColour(next, true)
})

window.addEventListener('keydown', (e) => {
  const meta = e.metaKey || e.ctrlKey
  const typing = e.target instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)
  const key = e.key.toLowerCase()

  if (meta && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (typing) return
  if (key === 'b') selectTool('soft')
  else if (key === 'i') selectTool('ink')
  else if (key === 'e') selectTool('eraser')
  else if (key === '[') setSize(sizeOf() / 1.2)
  else if (key === ']') setSize(sizeOf() * 1.2)
  else if (key === 's') { e.preventDefault(); save() }
  else if (key === 'f') fit()
})

// Safari's own pinch on the page would zoom the whole app: the sheet takes it instead
document.addEventListener('gesturestart', (e) => e.preventDefault())

window.addEventListener('resize', () => fit())

// ——— start ———

sizeSheet()
fit()
setColour(colour)
drawSwatches()
selectTool('soft')
buttons()
