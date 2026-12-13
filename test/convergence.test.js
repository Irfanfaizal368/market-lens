import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Series } from '../public/lens/core.js'

// One reproducible input spans three hours, retained gaps and both kinds of ties.
const ticks = []
for (let minute = 0; minute < 127; minute++) {
  if (minute === 9 || minute === 61) continue
  const time = minute * 60
  const price = 100 + (minute * 37) % 23
  ticks.push(
    { time, price },
    { time: time + 11, price: price + 2 },
    { time: time + 11, price: price + 3 },
    { time: time + 24, price: price - 3 },
    { time: time + 59, price, sequence: 1 },
    { time: time + 59, price: minute % 2 ? price : price - 1, sequence: 2 }
  )
}

function deliveries(seed) {
  // Numerical Recipes LCG, unsigned 32-bit state.
  let state = seed
  function random(limit) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 2 ** 32 * limit)
  }
  const events = ticks.slice()
  for (let i = events.length - 1; i > 0; i--) {
    const j = random(i + 1)
    const temp = events[i]
    events[i] = events[j]
    events[j] = temp
  }
  const queue = []
  for (const [slot, tick] of events.entries()) {
    const arrival = slot + random(120)
    queue.push({ tick, arrival })
    if (random(3) === 0) queue.push({ tick: { ...tick }, arrival: arrival + random(900) })
  }
  return queue.sort((a, b) => a.arrival - b.arrival)
}

test('1,000 seeds converge to clean candles under permutation, replay and delayed delivery', () => {
  const intervals = [60, 300, 900, 3600]
  const clean = new Series()
  for (const tick of ticks) clean.push(tick)
  const reference = intervals.map(interval => {
    clean.setInterval(interval)
    return structuredClone(clean.data)
  })
  let passed = 0
  const failures = []
  for (let seed = 1; seed <= 1000; seed++) {
    const events = deliveries(seed)
    try {
      for (const [index, interval] of intervals.entries()) {
        const actual = new Series()
        actual.setInterval(interval)
        for (const { tick } of events) actual.push(tick)
        assert.deepStrictEqual(actual.data, reference[index], 'seed ' + seed + ', interval ' + interval)
      }
      passed++
    } catch (error) {
      console.error('Failing seed:', seed)
      failures.push(error)
    }
  }
  console.log('Convergence: ' + passed + '/1000 seeds passed, ' + failures.length + ' failed')
  console.log(ticks.length + ' raw ticks per seed before duplicates. Intervals: ' + intervals.join(', ') + ' seconds.')
  if (failures.length) throw failures[0]
})
