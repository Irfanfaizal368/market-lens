import { Series, Viewport, clamp, frame } from './core.js'
import { render, crosshair } from './render.js'

function snapshot(f) {
  return { from: f.from, to: f.to, interval: f.interval, follow: f.follow,
    stats: structuredClone(f.stats), gaps: structuredClone(f.gaps) }
}

export function createChart(container, config = {}) {
  const series = new Series(config.baseInterval, config.capacity)
  let view = new Viewport(config.visibleBars ?? 110)
  view.sync(series)
  const precision = config.precision ?? 2
  const format = new Intl.NumberFormat('en-US', { minimumFractionDigits: precision, maximumFractionDigits: precision }).format
  const options = { type: 'candles', lens: null, averages: [], precision, format }
  const doc = container.ownerDocument
  const win = doc.defaultView
  const host = doc.createElement('div')
  host.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#10151e'
  host.tabIndex = 0
  host.setAttribute('role','application')
  host.setAttribute('aria-label', config.label || 'Price chart. Arrows to pan, plus or minus to zoom, End to follow.')
  function layer() {
    const canvas = doc.createElement('canvas')
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair'
    host.append(canvas)
    return canvas.getContext('2d')
  }
  const base = layer(), overlay = layer()
  const surface = overlay.canvas
  container.append(host)
  const events = new win.AbortController()
  let width = 1, height = 1, ratio = 0, pending = 0, destroyed = false
  let current, cursor, holdTimer, previousScale
  const touches = new Map()
  let inspecting = false, dragged = false

  function getFrame() {
    return current ??= frame(series, view, width, height, options, previousScale)
  }

  let dirty = true
  function paint() {
    pending = 0
    const f = getFrame()
    if (dirty) {
      dirty = false
      render(base, f, options)
      config.onView?.(snapshot(f))
      if (destroyed) return
      if (config.onOverview) {
        const slots = new Map()
        for (const bar of f.visible) {
          const column = Math.floor(120 * (bar.time + f.interval / 2 - f.from) / (f.to - f.from))
          const spread = bar.high - bar.low
          const previous = slots.get(column)
          slots.set(column, { time: bar.time, close: bar.close, spread: Math.max(previous?.spread ?? 0, spread) })
        }
        config.onOverview([...slots.values()])
      }
    }
    if (destroyed) return
    const hover = crosshair(overlay, f, cursor, format)
    const bar = hover ? hover.bar : f.visible.at(-1)
    config.onInspect?.(bar ? { ...bar } : null, hover?.time ?? null)
  }

  function schedule(redraw = true, preserveScale = false) {
    if (destroyed) return
    if (redraw) {
      if (!preserveScale) previousScale = null
      else if (current) previousScale = current.scale
      current = null
      dirty = true
    }
    if (!pending) pending = win.requestAnimationFrame(paint)
  }

  function resize(w = container.clientWidth, h = container.clientHeight) {
    if (destroyed) return
    const dpr = Math.min(3, win.devicePixelRatio || 1)
    if (width === w && height === h && dpr === ratio) return
    width = Math.max(1, w)
    height = Math.max(1, h)
    ratio = dpr
    host.style.width = width + 'px'
    host.style.height = height + 'px'
    for (const ctx of [base, overlay]) {
      ctx.canvas.width = Math.round(width * ratio)
      ctx.canvas.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    cursor = null
    schedule()
  }

  const observer = new win.ResizeObserver(() => resize())
  if (config.autoSize !== false) observer.observe(container)
  resize()

  function zoom(factor, anchor = 0.5) {
    if (!(factor > 0 && Number.isFinite(factor) && Number.isFinite(anchor))) throw new RangeError('Invalid zoom')
    view.zoom(series, factor, clamp(anchor, 0, 1))
    schedule()
  }

  function pan(fraction) {
    if (!Number.isFinite(fraction)) throw new RangeError('Invalid pan')
    view.move(series, fraction)
    schedule()
  }

  function follow(count = view.count) {
    if (!Number.isFinite(count) || count <= 0) throw new RangeError('Invalid bar count')
    view.count = count
    view.follow = true
    view.sync(series)
    cursor = null
    schedule()
  }

  function position(event) {
    const box = surface.getBoundingClientRect()
    return { x: (event.clientX - box.left) * width / box.width, y: (event.clientY - box.top) * height / box.height }
  }

  function on(target, type, fn) {
    target.addEventListener(type, fn, { signal: events.signal, passive: false })
  }

  if (config.autoSize !== false) on(win, 'resize', () => resize())
  on(surface, 'wheel', event => {
    event.preventDefault()
    const right = getFrame().right
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) pan(event.deltaX / right)
    else zoom(Math.exp(clamp(event.deltaY * (event.deltaMode ? 0.045 : 0.002), -0.55, 0.55)), position(event).x / right)
  })
  on(surface, 'dblclick', () => follow(config.visibleBars ?? 110))
  on(host, 'keydown', event => {
    const keys = {
      ArrowLeft: () => pan(-0.15), ArrowRight: () => pan(0.15),
      '+': () => zoom(0.75), '=': () => zoom(0.75), '-': () => zoom(1.33),
      End: () => follow(), Escape: () => { cursor = null; schedule(false) }
    }
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault()
      keys[event.key]()
    }
  })
  on(surface, 'pointerdown', event => {
    if (event.button !== 0) return
    surface.setPointerCapture(event.pointerId)
    const point = position(event)
    touches.set(event.pointerId, point)
    win.clearTimeout(holdTimer)
    inspecting = false
    dragged = touches.size > 1
    cursor = null
    if (event.pointerType === 'touch' && touches.size === 1) {
      holdTimer = win.setTimeout(() => {
        inspecting = true
        cursor = point
        schedule(false)
      }, 320)
    }
    surface.style.cursor = 'grabbing'
    schedule(false)
  })

  on(surface, 'pointermove', event => {
    const point = position(event)
    const prev = touches.get(event.pointerId)
    if (!prev || inspecting) {
      if (touches.size === 0 || inspecting) {
        cursor = point
        schedule(false)
      }
      return
    }
    if (!dragged && Math.hypot(point.x - prev.x, point.y - prev.y) < 3) return
    win.clearTimeout(holdTimer)
    dragged = true
    const right = getFrame().right
    touches.set(event.pointerId, point)
    if (touches.size === 1) pan((prev.x - point.x) / right)
    if (touches.size === 2) {
      const other = [...touches.values()].find(p => p !== point)
      const distance = p => Math.max(10, Math.hypot(p.x - other.x, p.y - other.y))
      zoom(distance(prev) / distance(point), (prev.x + other.x) / 2 / right)
      pan((prev.x - point.x) / 2 / right)
    }
  })
  function release(event) {
    if (!touches.delete(event.pointerId)) return
    win.clearTimeout(holdTimer)
    if (touches.size) return
    if (event.type === 'pointerup' && (!dragged || inspecting)) cursor = position(event)
    inspecting = false
    surface.style.cursor = 'crosshair'
    schedule(false)
  }
  for (const type of ['pointerup','pointercancel','lostpointercapture']) on(surface, type, release)
  on(surface, 'pointerleave', event => {
    if (!touches.size && event.pointerType !== 'touch') {
      cursor = null
      schedule(false)
    }
  })

  const api = {
    resize, zoom, pan, follow,
    setHistory(history, { preserveView = false } = {}) {
      if (destroyed) return
      series.setHistory(history)
      if (!preserveView) view = new Viewport(config.visibleBars ?? 110)
      view.sync(series)
      cursor = null
      schedule()
    },
    setSeries({ type, averages, lens }) {
      if (type !== undefined && !['line', 'candles'].includes(type)) throw new RangeError('Invalid type')
      if (lens !== undefined && ![null, 'trace', 'gaps', 'widest'].includes(lens)) throw new RangeError('Invalid lens')
      if (averages && !averages.every(n => Number.isInteger(n) && n > 0)) throw new RangeError('Invalid period')
      if (type) options.type = type
      if (averages) options.averages = [...averages]
      if (lens !== undefined) options.lens = lens
      schedule()
    },
    setTimeframe(seconds) {
      const center = (view.start + view.end) / 2
      series.setInterval(seconds)
      view.sync(series)
      if (!view.follow) view.focus(series, center - view.span / 2, center + view.span / 2)
      cursor = null
      schedule()
    },
    setRange(from, to) {
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new RangeError('Invalid range')
      view.focus(series, from, to)
      schedule()
    },
    push(input) {
      if (destroyed || !series.push(input)) return false
      const previousEnd = view.end
      view.sync(series)
      schedule(true, previousEnd === view.end)
      return true
    },
    inspectBucket(time) { return series.inspectBucket(time) },
    inspect() {
      const f = getFrame()
      return { ...snapshot(f), bars: structuredClone(f.visible), averages: structuredClone(f.averages) }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      events.abort()
      observer.disconnect()
      win.clearTimeout(holdTimer)
      win.cancelAnimationFrame(pending)
      touches.clear()
      current = null
      series.setHistory([])
      host.remove()
      for (const ctx of [base, overlay]) ctx.canvas.width = ctx.canvas.height = 0
    }
  }
  return api
}
