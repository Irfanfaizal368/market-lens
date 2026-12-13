import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Series, Viewport, frame, measure, rangeData, hiddenDip } from '../public/lens/core.js'

const options = { precision: 2, averages: [] }

test('confidence counts unique corrected minutes, skips ordinary live updates and scopes gaps to the result', () => {
  const s = new Series(60, 12)
  s.setInterval(300)
  for (const [i, price] of [100, 120, 105, 110, 115, 101, 90, null, 93, 97, 83].entries()) {
    if (price == null) continue
    s.push({ time: i * 60, price })
    s.push({ time: i * 60 + 2, price: price + 1 })
  }
  const dip = () => hiddenDip(s, s.data)
  const clean = { revisedMinutes: 0, gapMinutes: 0, provisionalLast: false }
  assert.deepEqual(dip().confidence, clean)
  s.push({ time: 125, price: 70 })
  s.push({ time: 126, price: 68 })
  s.push({ time: 126, price: 68 })
  s.push({ time: 482, price: 72, sequence: 1 })
  const { risk, stats } = rangeData(s, 0, 900, [], null)
  const full = { revisedMinutes: 2, gapMinutes: 1, provisionalLast: true }
  assert.deepEqual(risk.drawdown.confidence, full)
  assert.deepEqual(risk.grouped.confidence, full)
  assert.deepEqual(stats.drawdown.confidence, full)
  assert.deepEqual(dip().confidence, { ...clean, revisedMinutes: 1 })
  assert.deepEqual(dip().drawdown.confidence, dip().confidence)
  assert.deepEqual(stats.widest.confidence, dip().confidence)
  assert.deepEqual(measure(s, 300, 600).drawdown.confidence, { ...full, revisedMinutes: 1, provisionalLast: false })
  assert.deepEqual(rangeData(s, 300, 600).stats.widest.confidence, { ...full, revisedMinutes: 1, provisionalLast: false })
  s.push({ time: 420, price: 90 })
  assert.equal(measure(s, 0, 660).drawdown.confidence.gapMinutes, 0)
  s.setHistory([])
  assert.equal(s.revised.size, 0)
})

test('switching timeframe mid-stream keeps live open, extrema and close', () => {
  const s = new Series()
  s.push({ time: 3599, price: 90 })
  s.push({ time: 3601, price: 100 })
  s.setInterval(900)
  s.push({ time: 3640, price: 112 })
  s.setInterval(3600)
  s.push({ time: 3630, price: 87 })
  s.setInterval(300)
  s.push({ time: 3665, price: 105 })
  for (const interval of [300, 900, 3600]) {
    s.setInterval(interval)
    const { time, open, high, low, close } = s.data.at(-1)
    assert.deepEqual([time, open, high, low, close], [3600, 100, 112, 87, 105])
    assert.equal(s.data.at(-2).close, 90)
  }
  s.setInterval(60)
  assert.deepEqual(s.data.slice(-2).map(b => [b.time, b.close]), [[3600, 112], [3660, 105]])
  s.push({ time: 3670, price: 106 })
  assert.equal(s.data.at(-1).close, 106)
})

test('a late closed-minute close recomputes hidden dip, trace path and widest', () => {
  const ticks = [100, 110, 105, 108, 112, 100, 120, 96, 110, 121, 120]
    .map((price, i) => ({ time: i * 60 + 1, price }))
  const late = { time: 159, price: 60 }
  function read(series) {
    const v = new Viewport(12)
    v.sync(series)
    const dip = frame(series, v, 800, 400, { ...options, lens: 'dip' }).dip
    const trace = frame(series, v, 800, 400, { ...options, lens: 'trace' })
    const { widest } = trace.stats
    const { drawdown } = trace.risk
    return {
      dip: [dip.time, dip.drawdown.change],
      trace: [drawdown.from, drawdown.to, drawdown.change],
      path: trace.riskPath.map(b => b.close),
      widest: [widest.time, widest.spread]
    }
  }
  const s = new Series()
  s.setInterval(300)
  for (const tick of ticks) s.push(tick)
  const before = read(s)
  assert.deepEqual(before, {
    dip: [300, -0.2], trace: [360, 420, -0.2], path: [120, 96, 110, 121], widest: [300, 25]
  })
  assert.equal(s.push(late), true)
  const after = read(s)
  assert.deepEqual(after, {
    dip: [0, -50 / 110], trace: [60, 120, -50 / 110], path: [110, 60, 108, 112], widest: [0, 52]
  })
  assert.equal(s.push(late), false)
  assert.deepEqual(read(s), after)
  const clean = new Series()
  for (const tick of [...ticks, late].sort((a, b) => a.time - b.time)) clean.push(tick)
  clean.setInterval(300)
  assert.deepEqual(read(clean), after)
  console.log('Before:', JSON.stringify(before))
  console.log('After:', JSON.stringify(after))
})

test('one live outlier expands the scale and leaves closed candles unchanged', () => {
  const s = new Series()
  for (let i = 0; i < 20; i++) s.push({ time: i * 60, price: 100 + (i % 4) })
  const closed = structuredClone(s.bars.slice(0, -1))
  const v = new Viewport(10)
  v.sync(s)
  const initial = frame(s, v, 800, 400, options)
  s.push({ time: 19 * 60 + 1, price: 1000000 })
  s.push({ time: 19 * 60 + 2, price: 101 })
  assert.deepEqual(s.bars.slice(0, -1), closed)
  const shown = frame(s, v, 800, 400, options, initial.scale)
  assert.ok(shown.max > 1000000 && shown.min < 100)
  assert.equal(shown.stats.high, 1000000)
  assert.equal(shown.visible.at(-1).close, 101)
  assert.ok(shown.ticks.every(Number.isFinite))
  v.move(s, -1)
  const earlier = frame(s, v, 800, 400, options)
  assert.equal(earlier.max, initial.max)
  assert.equal(earlier.min, initial.min)
  console.log('Y max (initial / visible spike / panned away):', initial.max, shown.max, earlier.max)
})
