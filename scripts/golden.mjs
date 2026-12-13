import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Series, Viewport, frame, hiddenDip, measure, priceScale } from '../public/lens/core.js'

const fixturePath = resolve(dirname(fileURLToPath(import.meta.url)), '../test/fixtures/golden.json')
const intervals = [60, 300, 900, 3600]
const skippedMinutes = new Set([67, 68])
const extraMinutes = [3, 14, 21, 37, 55, 74, 83, 96, 107, 119, 128, 136, 145, 153, 161, 170, 177]
const priceAt = minute => 100 + Math.sin(minute / 7) * 8 + Math.cos(minute / 13) * 3 + minute * 0.015

function makeTicks() {
  const ticks = []
  const baseline = new Map()
  for (let minute = 0; minute < 180; minute++) {
    if (skippedMinutes.has(minute)) continue
    const price = priceAt(minute)
    const time = minute * 60 + (minute === 12 ? 10 : minute === 30 ? 40 : 20)
    const tick = { time, sequence: minute === 12 ? 1 : 0, price }
    ticks.push(tick)
    baseline.set(minute, tick)

    if (minute === 8) ticks.push({ ...tick })
    if (minute === 12) {
      ticks.push({ time, sequence: 3, price: price + 0.75 })
      ticks.push({ time, sequence: 2, price: price - 0.5 })
    }
    if (minute === 30) ticks.push({ time: minute * 60 + 10, sequence: 0, price: price + 1.25 })
    if (minute === 42) ticks.push({ time: minute * 60 + 40, sequence: 0, price: price + 1 })
    if (extraMinutes.includes(minute)) {
      ticks.push({ time: minute * 60 + 45, sequence: 1, price: price + (minute % 2 ? 0.75 : -0.75) })
    }
  }

  const revisedMinute = 42
  const revisedBase = baseline.get(revisedMinute)
  ticks.push({ time: revisedMinute * 60 + 30, sequence: 0, price: revisedBase.price + 40 })
  return ticks
}

function measurementFields(value) {
  if (!value) return null
  const { change, drawdown, grouped, hidden, missing, observed, recoveredAt } = value
  return { change, drawdown, grouped, hidden, missing, observed, recoveredAt }
}

export function buildGolden() {
  const ticks = makeTicks()
  const series = new Series(60, 1000)
  for (const tick of ticks) series.push(tick)

  const firstAlignedTime = series.bars[0].time
  const lastBarTime = series.bars.at(-1).time
  const intervalsOutput = {}

  for (const interval of intervals) {
    series.setInterval(interval)
    const data = series.data
    const range = measure(series, firstAlignedTime, lastBarTime + 60)
    const low = Math.min(...data.map(bar => bar.low))
    const high = Math.max(...data.map(bar => bar.high))
    const view = new Viewport(((data.at(-1).time - data[0].time) / interval + 1) / 0.92)
    view.sync(series)
    const rendered = frame(series, view, 960, 400, { precision: 2, averages: [] })
    if (rendered.visible.length !== data.length) {
      throw new Error(`Viewport did not include every ${interval}s candle`)
    }
    if (interval > 60 && rendered.strip.length !== data.length) {
      throw new Error(`Expected a full ${interval}s strip`)
    }

    const scale = priceScale(low, high, 400, 2)
    intervalsOutput[interval] = {
      candles: data.map(({ time, open, high, low, close, revision }) =>
        ({ time, open, high, low, close, revision })),
      ...(interval > 60 ? {
        hiddenDip: hiddenDip(series, data),
        strip: rendered.strip
      } : {}),
      measure: measurementFields(range),
      scale: { min: scale.min, max: scale.max, ticks: scale.ticks }
    }
  }

  return {
    version: 1,
    description: '201 deterministic ticks over minutes 0–179; duplicate at 500, sequence tie at 730, out-of-order pair at 1810/1840, late high revision at 2550, and missing minutes 67–68 (4020/4080).',
    ticks,
    intervals: intervalsOutput
  }
}

const entryPath = process.argv[1] && resolve(process.argv[1])
if (entryPath === fileURLToPath(import.meta.url)) {
  mkdirSync(dirname(fixturePath), { recursive: true })
  writeFileSync(fixturePath, `${JSON.stringify(buildGolden(), null, 1)}\n`)
}
