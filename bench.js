import { Series, Viewport, frame } from './public/lens/core.js'
import { performance } from 'node:perf_hooks'

const count = 50000
const bars = Array.from({ length: count }, (_, i) => ({
  time: i * 60, open: 100, high: 103, low: 96, close: 100 + Math.sin(i)
}))
const s = new Series()
const start = performance.now()
s.setHistory(bars)
console.log('Load 50k OHLC records (ms)', (performance.now() - start).toFixed(2))
const v = new Viewport(180)
v.sync(s)
const samples = []
for (let i = 0; i < 11000; i++) {
  const t = performance.now()
  s.push({ time: (count - 1) * 60 + i / 1000, price: 100 + Math.cos(i) })
  v.move(s, -0.01)
  frame(s, v, 1440, 600, { precision: 2, averages: [20] })
  if (i >= 1000) samples.push(performance.now() - t)
}
samples.sort((a, b) => a - b)
console.log('Tick + pan + 180-bar layout with SMA20 (ms), excludes paint and network',
  { p50: samples[5000].toFixed(4), p95: samples[9500].toFixed(4), p99: samples[9900].toFixed(4) })
