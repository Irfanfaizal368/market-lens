import { Series, Viewport, clamp, frame, measure, bucket } from './core.js'
import { render, crosshair, selectionBand } from './render.js'

function snapshot(f) {
  return { from: f.from, to: f.to, interval: f.interval, follow: f.follow,
    fullHistory: f.fullHistory, selection: f.selection && { ...f.selection },
    dip: structuredClone(f.dip),
    stats: structuredClone(f.stats), gaps: structuredClone(f.gaps), risk: structuredClone(f.risk) }
}

export function createChart(container, config = {}) {
  const series = new Series(config.baseInterval, config.capacity)
  let view = new Viewport(config.visibleBars ?? 110)
  if (!Number.isFinite(view.count) || view.count <= 0) throw new RangeError('Invalid visible bar count')
  view.sync(series)
  const precision = config.precision ?? 2
  if (!Number.isInteger(precision) || precision < 0 || precision > 20) throw new RangeError('Invalid price precision')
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
  let selecting = false, brush = null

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
    if (brush) selectionBand(overlay, f, brush.range)
    const bar = hover ? hover.bar : f.visible.at(-1)
    if (hover?.strip) config.onInspect?.(hover.bar, hover.time, hover.strip)
    else config.onInspect?.(bar ? { ...bar } : null, hover?.time ?? null)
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
    if (![w, h].every(n => Number.isFinite(n) && n >= 0)) throw new RangeError('Invalid chart dimensions')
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
    // A live correction can resize the surrounding details. Keep a tapped
    // candle anchored by its timestamp while the strip changes position.
    if (cursor?.stripTime == null) cursor = null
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

  function snappedTime(point) {
    const f = getFrame()
    const time = bucket(f.time(clamp(point.x, 0, f.right)), f.interval)
    return clamp(time, f.visible[0].time, f.visible.at(-1).time)
  }

  function inStrip(point, f) {
    return point.x >= 0 && point.x <= f.right && point.y > f.bottom && point.y <= f.axisTop
  }

  function extendSelection(start, end) {
    return { from: Math.min(start, end), to: Math.max(start, end) + series.interval }
  }

  function setSelecting(enabled) {
    if (destroyed) return
    selecting = enabled
    brush = null
    surface.style.cursor = selecting ? 'col-resize' : 'crosshair'
    schedule(false)
  }

  function select(range) {
    if (destroyed) return
    setSelecting(false)
    options.selection = range
    if (range) options.lens = 'trace'
    cursor = null
    schedule()
    config.onSelect?.(range && { ...range })
  }

  function on(target, type, fn) {
    target.addEventListener(type, fn, { signal: events.signal, passive: false })
  }

  if (config.autoSize !== false) on(win, 'resize', () => resize())
  on(surface, 'wheel', event => {
    event.preventDefault()
    if (brush) return
    const right = getFrame().right
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) pan(event.deltaX / right)
    else zoom(Math.exp(clamp(event.deltaY * (event.deltaMode ? 0.045 : 0.002), -0.55, 0.55)), position(event).x / right)
  })
  on(surface, 'dblclick', () => {
    if (options.selection) select(null)
    follow(config.visibleBars ?? 110)
  })
  on(host, 'keydown', event => {
    if (event.key === 'Escape' && (brush || selecting || options.selection)) {
      event.preventDefault()
      select(null)
      return
    }
    if (config.onSelect && event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault()
      const bars = getFrame().visible
      if (!bars.length) return
      const prior = options.selection
      const end = prior?.to ?? bars.at(-1).time + series.interval
      const delta = (event.key === 'ArrowLeft' ? -1 : 1) * series.interval
      const from = clamp((prior?.from ?? end - series.interval) + delta, bars[0].time, end - series.interval)
      if (from < end && from >= 0) select({ from, to: end })
      return
    }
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
    const f = getFrame()
    cursor = null
    if (touches.size > 1) brush = null
    else if (inStrip(point, f)) {
      cursor = point
      inspecting = true
      schedule(false)
      return
    } else if ((selecting || (event.shiftKey && config.onSelect)) && f.visible.length) {
      const start = snappedTime(point)
      brush = { start, range: extendSelection(start, start) }
      surface.style.cursor = 'col-resize'
      schedule(false)
      return
    }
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
    if (brush && prev && getFrame().visible.length) {
      brush.range = extendSelection(brush.start, snappedTime(point))
      schedule(false)
      return
    }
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
    if (brush && event.type === 'pointerup' && getFrame().visible.length) {
      select(extendSelection(brush.start, snappedTime(position(event))))
      return
    }
    brush = null
    if (event.type === 'pointerup' && (!dragged || inspecting)) {
      cursor = position(event)
      const f = getFrame()
      if (event.pointerType === 'touch' && inStrip(cursor, f)) {
        cursor = { stripTime: bucket(f.time(cursor.x), f.interval) }
      }
    }
    inspecting = false
    surface.style.cursor = selecting ? 'col-resize' : 'crosshair'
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
    resize, zoom, pan, follow, setSelecting,
    clearSelection() { select(null) },
    setHistory(history, { preserveView = false } = {}) {
      if (destroyed) return
      // Raw tick hosts can backfill around locally observed prices. Candle-only
      // hosts (including the relay) send complete authoritative snapshots.
      if (preserveView && series.clocks.size) series.reconcile(history)
      else series.setHistory(history)
      if (!preserveView) {
        view = new Viewport(config.visibleBars ?? 110)
        options.selection = null
        cursor = null
        setSelecting(false)
      }
      view.sync(series)
      schedule(true, preserveView && current?.to === view.end)
    },
    setSeries({ type, averages, lens }) {
      if (type !== undefined && !['line', 'candles'].includes(type)) throw new RangeError('Invalid type')
      if (lens !== undefined && ![null, 'trace', 'gaps', 'widest', 'dip'].includes(lens)) throw new RangeError('Invalid lens')
      if (averages && !averages.every(n => Number.isInteger(n) && n > 0)) throw new RangeError('Invalid period')
      if (type) options.type = type
      if (averages) options.averages = [...averages]
      if (lens !== undefined) {
        options.lens = lens
        if (cursor?.stripTime != null) cursor = null
      }
      if (options.lens !== 'trace') options.selection = null
      schedule()
    },
    setTimeframe(seconds) {
      const center = (view.start + view.end) / 2
      series.setInterval(seconds)
      brush = null
      if (options.selection) {
        const { from, to } = options.selection
        const margin = Math.max((to - from) * 0.12, seconds)
        view.focus(series, from - margin, to + margin)
      } else {
        view.sync(series)
        if (!view.follow) view.focus(series, center - view.span / 2, center + view.span / 2)
      }
      cursor = null
      schedule()
    },
    setRange(from, to) {
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new RangeError('Invalid range')
      view.focus(series, from, to)
      schedule()
    },
    push(input) {
      if (destroyed) return false
      const changed = series.push(input)
      if (!series.updatedBar) return false
      const previousEnd = view.end
      view.sync(series)
      schedule(true, previousEnd === view.end)
      return changed
    },
    inspectBucket(time) { return series.inspectBucket(time) },
    measure(from, to) { return measure(series, from, to) },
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
