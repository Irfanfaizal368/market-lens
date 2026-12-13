import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Series, Viewport, analyze, priceScale, movingAverage, frame, rangeData, measure, replayBucket } from '../public/lens/core.js'
import { parseHistory } from '../feed.js'

const bar = (time, close, revision = 0) => ({ time, open: close, high: close, low: close, close, revision })
const history = n => Array.from({ length: n }, (_, i) => bar(i * 60, i + 1))
const confirmed = { revisedMinutes: 0, gapMinutes: 0, provisionalLast: false }
const provisional = { ...confirmed, provisionalLast: true }

test('replay uses only revealed prices and finishes at the original grouped candle', () => {
  const s = new Series()
  s.setHistory([100, 105, 99, 101, 108, 120].map((close, i) => bar(i * 60, close)))
  s.setInterval(300)
  const detail = s.inspectBucket(0)
  const peak = replayBucket(detail, 2)
  assert.equal(peak.drawdown, null)
  assert.equal(peak.candle.low, 100)
  const trough = replayBucket(detail, 3)
  assert.deepEqual(trough.candle, { time: 0, open: 100, high: 105, low: 99, close: 99 })
  assert.equal(trough.change, -0.01)
  assert.equal(trough.drawdown.change, -6 / 105)
  const final = replayBucket(detail, 5)
  assert.deepEqual({ ...final.candle, revision: 0 }, s.data[0])
  assert.deepEqual(final.drawdown, detail.stats.drawdown)
  assert.equal(replayBucket(detail, 1).candle.high, 100)
  assert.throws(() => replayBucket(detail, 0), RangeError)
  assert.throws(() => replayBucket(detail, 6), RangeError)
})

test('UTC time series strings and descending snapshots normalize in ascending order', () => {
  const series = new Series()
  const values = ['00:01:00', '00:00:00'].map(clock => ({
    datetime: '2026-12-13 ' + clock, open: '71.4', high: '75', low: '70', close: '73'
  }))
  series.setHistory(parseHistory({ values }))
  const t = Date.UTC(2026, 11, 13) / 1000
  assert.deepEqual(series.bars.map(b => b.time), [t, t + 60])
  assert.equal(series.bars[0].open, 71.4)
})

test('late ticks, identical replays and same-second sequences converge', () => {
  const series = new Series()
  const events = [
    { time: 83, price: 13, sequence: 1 },
    { time: 127, price: 99 },
    { time: 80, price: 10 },
    { time: 83, price: 11, sequence: 2 },
    { time: 70, price: 12 },
    { time: 82, price: 14 }
  ]
  for (const event of events) series.push(event)
  for (const event of events) assert.equal(series.push(event), false)
  assert.deepEqual(series.bars[0], { time: 60, open: 12, high: 14, low: 10, close: 11, revision: 5 })
  assert.equal(series.bars[1].close, 99)
})

test('unchanged ticks still advance the ordering clock', () => {
  const s = new Series()
  s.push({ time: 5, price: 12 })
  assert.equal(s.push({ time: 32, price: 12 }), false)
  s.push({ time: 30, price: 15 })
  assert.equal(s.data[0].close, 12)
  assert.equal(s.data[0].high, 15)
})

test('raw tick ties, interior prices and exact duplicates have stable OHLC and revisions', () => {
  const ticks = [104, 100, 103, 102].map(price => ({ time: 21, price }))
  for (const order of [ticks, ticks.toReversed()]) {
    const s = new Series()
    for (const tick of order) s.push(tick)
    for (const tick of ticks) assert.equal(s.push(tick), false)
    assert.deepEqual(s.bars, [{ time: 0, open: 100, high: 104, low: 100, close: 104, revision: 4 }])
  }
})

test('late trades in the forming history candle converge across a minute rollover', () => {
  const ticks = [{ time: 93, price: 12 }, { time: 129, price: 19 }]
  for (const order of [ticks, ticks.toReversed()]) {
    const series = new Series()
    series.setHistory([bar(0, 15), bar(60, 10)])
    for (const tick of order) series.push(tick)
    series.push({ time: 20, price: 25 })
    assert.deepEqual(series.bars.map(b => [b.high, b.close]), [[25, 15], [12, 12], [19, 19]])
  }
})

test('client reconnect fills skipped minutes, keeps live clocks and rejects stale repairs', () => {
  const s = new Series(60, 4)
  s.setInterval(300)
  s.push({ time: 2, price: 10 })
  s.push({ time: 153, price: 14 })
  s.push({ time: 205, price: 17 })
  assert.deepEqual(s.gaps(0, 240), [{ from: 60, to: 120, missing: 1 }])
  const repair = [bar(120, 11), bar(60, 13, 3), bar(60, 7, 1)]
  s.reconcile(repair)
  assert.deepEqual(s.gaps(0, 240), [])
  assert.deepEqual(s.bars.map(b => b.close), [10, 13, 14, 17])
  const first = structuredClone(s.bars)
  s.reconcile(repair)
  s.reconcile([bar(60, 9, 2)])
  assert.deepEqual(s.bars, first)
  assert.equal(s.push({ time: 153, price: 14 }), false)
  s.push({ time: 129, price: 22 })
  assert.equal(s.bars[2].open, 11)
  assert.equal(s.bars[2].close, 14)
  assert.equal(s.data[0].high, 22)
  assert.equal(s.data[0].close, 17)
  s.push({ time: 241, price: 20 })
  assert.equal(s.clocks.has(0), false)
})

test('revision corrections shrink highs and replayed stale snapshots are ignored', () => {
  const series = new Series()
  series.setHistory([bar(0, 20, 3), bar(0, 34, 1), bar(60, 8)])
  series.setInterval(300)
  assert.equal(series.data[0].high, 20)
  assert.equal(series.push(bar(0, 44, 2)), false)
  assert.equal(series.push(bar(0, 19, 4)), true)
  assert.equal(series.data[0].high, 19)
  assert.equal(series.data[0].close, 8)
  assert.equal(series.push(bar(0, 19, 4)), false)
})

test('invalid history replacement is atomic', () => {
  const series = new Series()
  series.setHistory([bar(60, 1)])
  for (const bad of [bar(22, 5), bar(60, NaN), { ...bar(60, 30), high: 2 }]) {
    assert.throws(() => series.setHistory([bar(0, 3), bad]), RangeError)
    assert.deepEqual(series.bars, [bar(60, 1)])
  }
  assert.throws(() => series.setInterval(90), RangeError)
})

test('candle X-ray keeps chronology and isolation even with a missing minute', () => {
  const series = new Series()
  series.setHistory([bar(0, 7), bar(60, 10), bar(180, 5), bar(240, 8), bar(300, 1)])
  series.setInterval(300)
  const detail = series.inspectBucket(231)
  assert.equal(detail.highTime, 60)
  assert.equal(detail.lowTime, 180)
  assert.equal(detail.stats.drawdown.change, -0.5)
  assert.equal(detail.bars.length, 4)
  detail.bars[0].open = 100
  assert.equal(series.bars[0].open, 7)
})

test('ticks arriving across a REST response preserve the forming bar and clock', () => {
  const s = new Series()
  s.push({ time: 80, price: 6 })
  s.push({ time: 101, price: 9 })
  s.reconcile([bar(0, 3), bar(60, 4)], 60)
  s.push({ time: 70, price: 1 })
  assert.deepEqual(s.data[1], { time: 60, open: 4, high: 9, low: 1, close: 9, revision: 4 })
  s.push({ time: 30, price: 11 })
  assert.equal(s.data[0].close, 3)
  assert.equal(s.data[0].high, 11)
})

test('missing bars remain absent and inspectable inside aggregates', () => {
  const s = new Series()
  s.setHistory([bar(0, 8), bar(180, 10), bar(240, 2)])
  s.setInterval(300)
  assert.equal(s.data.length, 1)
  assert.deepEqual(s.gaps(100, 150), [{ from: 60, to: 180, missing: 2 }])
  assert.deepEqual(s.gaps(180, 300), [])
  assert.deepEqual(s.gaps(0, 60), [])
  s.push(bar(60, 12))
  s.push(bar(120, 5))
  assert.deepEqual(s.gaps(0, 10000), [])
  assert.equal(s.data[0].high, 12)
})

test('retention bounds storage and incremental regrouping matches a rebuild', () => {
  const s = new Series(60, 100)
  s.setInterval(900)
  for (let i = 0; i < 5000; i++) {
    const time = Math.max(0, i - (i % 7 === 1 ? 3 : 0)) * 60
    s.push({ time, price: i })
    if (i % 53 === 0) assert.deepEqual(s.data, s.aggregate(900))
  }
  assert.equal(s.bars.length, 100)
  assert.ok(s.clocks.size <= 100)
  assert.equal(s.push(bar(0, 6)), false)
})

test('drawdown respects chronological order even when net return is positive', () => {
  const stats = analyze([100, 150, 120, 180, 90, 200].map((p, i) => bar(i * 60, p)))
  assert.equal(stats.change, 1)
  assert.deepEqual(stats.drawdown, { change: -0.5, from: 180, to: 240, start: 180, end: 90, confidence: provisional })
  assert.equal(analyze([]).drawdown, null)
  assert.equal(analyze(history(5)).drawdown, null)
})

test('a rally between grouped closes can hide a decline and a full recovery', () => {
  const series = new Series()
  series.setHistory([99, 100, 125, 75, 101, 125, 130].map((value, i) => bar(i * 60, value)))
  series.setInterval(300)
  const risk = rangeData(series, 0, 600, [], null).risk
  assert.equal(risk.grouped, null)
  assert.equal(risk.hidden, 0.4)
  assert.deepEqual(risk.drawdown, { from: 120, to: 180, change: -0.4, start: 125, end: 75, confidence: provisional })
  assert.equal(risk.recoveredAt, 300)
  assert.equal(risk.provisional, true)
  assert.equal(risk.observed, 7)
  assert.equal(measure(series, 60, 300).recoveredAt, null)
  series.setInterval(60)
  assert.equal(measure(series, 0, 420).hidden, 0)
})

test('fixed measurements exclude outside prices, track missing minutes and update after repairs', () => {
  const series = new Series()
  series.setHistory([bar(0, 1000), bar(60, 50), bar(180, 30), bar(300, 45), bar(360, 1)])
  series.setInterval(300)
  const selection = { from: 60, to: 360 }
  const read = () => rangeData(series, 0, 600, [], selection).risk
  assert.equal(read().missing, 2)
  assert.equal(read().drawdown.change, -0.4)
  assert.equal(read().provisional, false)
  assert.equal(read().grouped, null)
  series.push(bar(240, 60))
  assert.equal(read().recoveredAt, 240)
  assert.equal(read().grouped.change, -0.25)
  assert.equal(read().missing, 1)
  assert.equal(measure(series, 120, 180), null)
  assert.throws(() => measure(series, 55, 120), RangeError)
  assert.throws(() => measure(series, 120, 120), RangeError)
})

test('SMA warms up from the left of the viewport and resets after a gap', () => {
  const data = history(10).filter(b => b.time !== 300)
  assert.deepEqual(movingAverage(data, 4, data.length, 3, 60).map(p => p.close), [4, 8, 9])
})

test('hidden dip ranks observed closes in complete rising candles and follows repairs', () => {
  const series = new Series()
  series.setInterval(300)
  const prices = [
    90, 100, 80, 100, 105,   // 20% loss, then a gain
    80, 100, 60, 90, 110,    // 40% loss, initially missing a minute
    100, 200, 10, 50, 90,    // red candle
    90, 100, 80, 100, 105,   // tie, later in time
    30, 100, 9, 40, 60       // forming until the next bucket appears
  ]
  const bars = prices.map((price, i) => bar(i * 60, price))
  bars[2].low = 1
  series.setHistory(bars.filter((_, i) => i !== 8))
  const viewport = new Viewport(10)
  function result() {
    viewport.sync(series)
    return frame(series, viewport, 800, 400, { precision: 2, averages: [], lens: 'dip' }).dip
  }
  assert.equal(result().time, 0)
  assert.equal(result().drawdown.change, -0.2)
  series.push(bars[8])
  assert.equal(result().time, 300)
  assert.equal(result().drawdown.change, -0.4)
  series.push(bar(1500, 99))
  assert.equal(result().time, 1200)
  series.setInterval(60)
  assert.equal(result(), null)
})

test('hidden dip stays inside the visible candles and skips incomplete history edges', () => {
  const series = new Series()
  const bars = history(100)
  bars[1] = bar(60, 100)
  bars[6] = bar(360, 90)
  series.setHistory(bars.slice(1))
  series.setInterval(300)
  const v = new Viewport(8)
  v.sync(series)
  const read = () => frame(series, v, 600, 400, { precision: 2, averages: [], lens: 'dip' }).dip
  assert.equal(read(), null)
  v.move(series, -2)
  assert.equal(read().time, 300)
  series.push(bars[0])
  assert.equal(read().time, 0)
})

test('widest closed candle excludes the live bucket but includes a historical right edge', () => {
  const s = new Series()
  s.setHistory([bar(0, 1), { ...bar(60, 2), high: 8 }, { ...bar(120, 3), high: 20 }])
  const widest = (from, to) => rangeData(s, from, to).stats.widest
  assert.deepEqual(widest(0, 180), { time: 60, low: 2, high: 8, spread: 6, confidence: confirmed })
  assert.deepEqual(widest(0, 120), widest(0, 180))
  assert.equal(widest(120, 180), null)
  s.push(bar(180, 2))
  assert.equal(widest(0, 180).time, 120)
  s.setInterval(300)
  assert.equal(widest(0, 300), null)
  s.push(bar(300, 50))
  assert.deepEqual(widest(0, 600), { time: 0, high: 20, low: 1, spread: 19, confidence: { ...confirmed, gapMinutes: 1 } })
})

test('price transforms are invertible on flat, negative and tiny values', () => {
  for (const value of [0, -30, 1e-6, 100000]) {
    const { ticks, y, price } = priceScale(value, value, 520, 8)
    assert.ok(ticks.length > 0 && ticks.length < 20)
    assert.ok(Math.abs(value - price(y(value))) < 1e-9)
  }
})

test('zoom anchor, historical pan, live rollover and resize preserve world coordinates', () => {
  const s = new Series()
  s.setHistory(history(2000))
  const v = new Viewport(120)
  v.sync(s)
  v.move(s, -3)
  const pivot = v.start + 0.33 * v.span
  v.zoom(s, 0.5, 0.33)
  assert.ok(Math.abs(v.start + 0.33 * v.span - pivot) < 1e-8)
  const end = v.end
  s.push(bar(2000 * 60, 31))
  v.sync(s)
  assert.equal(v.end, end)
  for (const width of [320, 1920]) {
    const f = frame(s, v, width, 320, { precision: 2, averages: [20] })
    assert.equal(f.visible.length, 60)
    assert.ok(Math.abs(f.x(pivot) / f.right - 0.33) < 1e-8)
    assert.ok(Math.abs(f.time(f.x(pivot)) - pivot) < 1e-8)
  }
  v.follow = true
  v.sync(s)
  assert.ok(v.end > 2000 * 60)
})
