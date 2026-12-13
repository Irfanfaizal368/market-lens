import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { Series, Viewport, frame, measure } from '../public/lens/core.js'
import { createChart } from '../public/lens/index.js'

function read(series, count = 12) {
  const view = new Viewport(count)
  view.sync(series)
  return frame(series, view, 960, 400, { precision: 2, averages: [] })
}

function prices(values) {
  const s = new Series()
  s.setInterval(300)
  values.forEach((price, i) => {
    if (price != null) s.push({ time: i * 60, price })
  })
  return s
}

test('strip uses internal minute closes for rising, falling, flat and live candles', () => {
  const s = prices([90, 100, 80, 105, 110, 120, 100, 90, 110, 95, 9, 9, 9, 9, 9, 100, 75])
  s.push({ time: 10, price: 200 })
  s.push({ time: 20, price: 90 }) // high of 200 is a wick, not a peak close
  assert.deepEqual(read(s).strip, [
    { time: 0, points: 20, provisional: false },
    { time: 300, points: 25, provisional: false },
    { time: 600, points: 0, provisional: false },
    { time: 900, points: 25, provisional: true }
  ])
  s.push({ time: 990, price: 60 })
  assert.equal(read(s).strip.at(-1).points, 40)
  s.push({ time: 121, price: 50 })
  assert.equal(read(s).strip[0].points, 50)
  s.setInterval(60)
  const base = read(s)
  assert.deepEqual(base.strip, [])
  assert.equal(base.axisTop, base.bottom)
})

test('strip marks missing leading, internal, trailing and live observations until repaired', () => {
  const s = prices([null, 100, 90, 85, 95, 100, 80, null, 70, 90, 100, 90, 80, 70, null, 100, null, 75])
  const values = () => read(s).strip.map(item => item.points)
  assert.deepEqual(values(), [null, null, null, null])
  for (const i of [0, 7, 14, 16]) s.push({ time: i * 60, price: 100 })
  assert.deepEqual(values(), [15, 30, 30, 25])
  s.push({ time: 1200, price: 80 })
  assert.deepEqual(values(), [15, 30, 30, null, 0])
})

test('strip covers only visible candles at 5m, 15m and 1h', () => {
  const s = prices(Array.from({ length: 1200 }, (_, i) => i % 5 === 0 ? 100 : 80))
  for (const interval of [300, 900, 3600]) {
    s.setInterval(interval)
    const f = read(s, 8)
    assert.ok(f.strip.length > 0 && f.strip.length < s.data.length)
    assert.deepEqual(f.strip.map(item => item.time), f.visible.map(bar => bar.time))
    for (const { time, points } of f.strip) {
      assert.equal(points, 20)
      assert.equal(points, measure(s, time, time + interval).hidden * 100)
    }
  }
})

test('destroy removes every registered listener and cancels pending strip work', () => {
  // Real EventTargets and AbortController, with just the layout and RAF hooks
  // needed to mount a chart. Keep detached targets reachable for inspection.
  const registrations = []
  class Target extends EventTarget {
    style = {}
    setAttribute() {}
    append() {}
    remove() {}
    getContext() { return { canvas: this, setTransform() {} } }
    addEventListener(type, listener, options) {
      super.addEventListener(type, listener, options)
      registrations.push([this, type])
    }
  }
  const frames = new Set()
  const win = Object.assign(new Target(), {
    AbortController, clearTimeout,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) { frames.add(fn); return fn },
    cancelAnimationFrame(fn) { frames.delete(fn) }
  })
  const container = Object.assign(new Target(), {
    ownerDocument: { defaultView: win, createElement: () => new Target() },
    clientWidth: 900, clientHeight: 400
  })
  const chart = createChart(container)
  chart.setHistory(prices([100, 105, 80, 95, 110, 90]).bars)
  chart.setTimeframe(300)
  assert.equal(chart.inspect().bars.length, 2)
  chart.push({ time: 362, price: 75 })
  assert.ok(registrations.some(([, type]) => type === 'pointermove'))
  assert.ok(registrations.some(([, type]) => type === 'pointerup'))
  for (const [target, type] of registrations) assert.ok(getEventListeners(target, type).length)
  assert.equal(frames.size, 1)
  chart.destroy()
  chart.destroy()
  for (const [target, type] of registrations) assert.equal(getEventListeners(target, type).length, 0, type)
  assert.equal(frames.size, 0)
})
