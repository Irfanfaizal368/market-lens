import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Series } from '../public/lens/core.js'
import { buildGolden } from '../scripts/golden.mjs'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/golden.json', import.meta.url), 'utf8'))

function firstDifference(actual, expected, path = '$') {
  if (Object.is(actual, expected)) return null
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') {
    return path
  }
  if (Array.isArray(actual) !== Array.isArray(expected)) return path
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)])
  for (const key of keys) {
    if (!(key in actual) || !(key in expected)) return `${path}.${key}`
    const difference = firstDifference(actual[key], expected[key], `${path}.${key}`)
    if (difference) return difference
  }
  return null
}

test('generated golden vectors match the committed fixture', () => {
  const actual = buildGolden()
  const difference = firstDifference(actual, fixture)
  assert.equal(difference, null, `Golden vectors differ at ${difference}`)
  assert.deepEqual(actual, fixture)
})

test('golden ticks include duplicate, ordered-tie, out-of-order, revision and gap cases', () => {
  const { ticks } = fixture
  assert.equal(ticks.length, 201)
  const identities = new Set()
  assert.ok(ticks.some(({ time, sequence = 0, price }) => {
    const identity = `${time}:${sequence}:${price}`
    if (identities.has(identity)) return true
    identities.add(identity)
    return false
  }), 'expected an exact duplicate tick')

  const tied = ticks.filter(tick => tick.time === 12 * 60 + 10)
  assert.deepEqual(tied.map(tick => tick.sequence), [1, 3, 2])
  assert.ok(ticks.some((tick, index) => index > 0 &&
    Math.floor(ticks[index - 1].time / 60) === Math.floor(tick.time / 60) &&
    ticks[index - 1].time > tick.time), 'expected an out-of-order pair within a minute')

  const beforeLate = new Series(60, 1000)
  for (const tick of ticks.slice(0, -1)) beforeLate.push(tick)
  const minute = 42 * 60
  const oldCandle = beforeLate.bars.find(bar => bar.time === minute)
  beforeLate.push(ticks.at(-1))
  const revised = beforeLate.bars.find(bar => bar.time === minute)
  assert.ok(revised.revision > 0, 'expected a revised closed minute')
  assert.ok(revised.high > oldCandle.high || revised.low < oldCandle.low)
  assert.equal(revised.close, oldCandle.close)

  const minuteCandles = fixture.intervals['60'].candles
  assert.ok(minuteCandles.some((bar, index) =>
    index > 0 && bar.time - minuteCandles[index - 1].time === 180),
  'expected a two-minute gap')
  assert.deepEqual(
    minuteCandles.flatMap((bar, index) => index > 0 &&
      bar.time - minuteCandles[index - 1].time === 180
      ? [minuteCandles[index - 1].time + 60, minuteCandles[index - 1].time + 120]
      : []),
    [4020, 4080]
  )
  const strips = Object.values(fixture.intervals).flatMap(interval => interval.strip ?? [])
  assert.ok(strips.some(entry => entry.points === null), 'expected an incomplete strip entry')
  assert.ok(strips.some(entry => entry.points > 0), 'expected a positive strip entry')
})
