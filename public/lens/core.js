// All timestamps are Unix seconds. A candle occupies [time, time + interval).
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
export const bucket = (time, step) => Math.floor(time / step) * step

export function lowerBound(bars, time) {
  let left = 0
  let right = bars.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (bars[mid].time < time) left = mid + 1
    else right = mid
  }
  return left
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0
}

function validateTime(time) {
  if (!Number.isFinite(time) || time < 0 || time > 8640000000000)
    throw new RangeError('Expected a UTC timestamp in seconds')
}

function candle(input, step) {
  const { time, open, high, low, close, revision = 0 } = input
  validateTime(time)
  if (time % step || ![open, high, low, close].every(Number.isFinite) ||
      high < Math.max(open, close) || low > Math.min(open, close) ||
      !Number.isSafeInteger(revision) || revision < 0)
    throw new RangeError('Invalid OHLC, alignment or revision')
  return { time, open, high, low, close, revision }
}

function samePrices(a, b) {
  return a.open === b.open && a.close === b.close && a.high === b.high && a.low === b.low
}

// Price is a deterministic last tie-breaker when the source provides no unique order.
function before(a, b) {
  return a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))
}

function normalize(history, step) {
  const byTime = new Map()
  const revised = new Set()
  for (const input of history) {
    const bar = candle(input, step)
    const previous = byTime.get(bar.time)
    if (previous && previous.revision > bar.revision) continue
    byTime.set(bar.time, bar)
    if (input.revised) revised.add(bar.time)
  }
  return { byTime, revised }
}

export class Series {
  constructor(step = 60, capacity = 50000) {
    if (!positiveInt(step) || !positiveInt(capacity)) throw new RangeError('Invalid series size')
    this.step = step
    this.capacity = capacity
    this.bars = []
    this.clocks = new Map()
    this.revised = new Set()
    this.interval = step
    this.grouped = []
  }

  setHistory(history) {
    this.replace(normalize(history, this.step))
  }

  replace({ byTime, revised }) {
    this.bars = Array.from(byTime.values()).sort((a, b) => a.time - b.time).slice(-this.capacity)
    this.revised = new Set([...revised].filter(time => time >= this.bars[0]?.time))
    // The final snapshot candle may still receive closing trades, even if a
    // later minute's raw tick arrives first.
    this.formingSnapshot = this.bars.at(-1)?.time
    this.updatedBar = null
    this.clocks.clear()
    this.grouped = this.aggregate(this.interval)
  }

  // History is authoritative before cutoff. Merge a partial snapshot with ticks
  // observed during the round trip, retaining their ordering clocks.
  reconcile(history, cutoff = -Infinity) {
    const merged = new Map(this.bars.map(bar => [bar.time, bar]))
    const active = new Map(this.clocks)
    const { byTime, revised } = normalize(history, this.step)
    const latest = this.bars.at(-1)?.time
    for (const fresh of byTime.values()) {
      const current = merged.get(fresh.time)
      const clock = active.get(fresh.time)
      if (cutoff === -Infinity && current && fresh.revision && fresh.revision <= current.revision) continue
      if (fresh.time >= cutoff && clock && !fresh.revision) {
        fresh.high = Math.max(fresh.high, current.high)
        fresh.low = Math.min(fresh.low, current.low)
        fresh.close = current.close
        fresh.revision = samePrices(fresh, current) ? current.revision : current.revision + 1
        active.set(fresh.time, { ...clock, first: [fresh.time, -Infinity] })
      } else {
        active.delete(fresh.time)
      }
      if (current && fresh.time < latest && !samePrices(current, fresh)) revised.add(fresh.time)
      merged.set(fresh.time, fresh)
    }
    this.replace({ byTime: merged, revised: new Set([...this.revised, ...revised]) })
    for (const [time, clock] of active) {
      if (time >= this.bars[0]?.time) this.clocks.set(time, clock)
    }
  }

  get data() {
    return this.interval === this.step ? this.bars : this.grouped
  }

  inspectBucket(time) {
    validateTime(time)
    const from = bucket(time, this.interval)
    const to = from + this.interval
    const bars = this.bars.slice(lowerBound(this.bars, from), lowerBound(this.bars, to))
    const stats = analyze(bars, this.bars.at(-1)?.time, this)
    const highTime = bars.find(b => b.high === stats.high)?.time ?? null
    const lowTime = bars.find(b => b.low === stats.low)?.time ?? null
    return { from, to, step: this.step, highTime, lowTime, stats, bars: bars.map(b => ({ ...b })) }
  }

  setInterval(interval) {
    if (!positiveInt(interval) || interval % this.step) throw new RangeError('Expected a multiple of the base interval')
    if (this.interval === interval) return
    this.interval = interval
    this.grouped = this.aggregate(interval)
  }

  aggregate(interval) {
    if (this.step === interval) return []
    const result = []
    for (const bar of this.bars) {
      const time = bucket(bar.time, interval)
      const last = result.at(-1)
      if (last?.time === time) merge(last, bar)
      else result.push({ ...bar, time })
    }
    return result
  }

  refreshGroup(time) {
    if (this.interval === this.step) return
    const start = bucket(time, this.interval)
    const at = lowerBound(this.grouped, start)
    let pos = lowerBound(this.bars, start)
    let result
    while (pos < this.bars.length && this.bars[pos].time < start + this.interval) {
      const bar = this.bars[pos++]
      if (result) merge(result, bar)
      else result = { ...bar, time: start }
    }
    const replace = this.grouped[at]?.time === start ? 1 : 0
    if (result) this.grouped.splice(at, replace, result)
    else if (replace) this.grouped.splice(at, 1)
  }

  push(input) {
    this.updatedBar = null
    validateTime(input.time)
    const time = bucket(input.time, this.step)
    if (this.bars.length === this.capacity && time < this.bars[0].time) return false
    const at = lowerBound(this.bars, time)
    const old = this.bars[at]?.time === time ? this.bars[at] : null
    let next
    if ('price' in input) {
      const { price, sequence = 0 } = input
      if (!Number.isFinite(price) || !Number.isSafeInteger(sequence)) throw new RangeError('Invalid tick')
      const stamp = [input.time, sequence, price]
      const historical = old && !this.clocks.has(time) && time !== this.formingSnapshot
      const clock = this.clocks.get(time) ?? {
        first: old ? [time, -Infinity] : stamp,
        last: historical ? [time + this.step, Infinity] : stamp,
        seen: new Set()
      }
      // Count unique inputs, not intermediate OHLC changes, so revisions also
      // converge. Identity sets expire with their minute or an authoritative repair.
      const identity = stamp.join(':')
      if (clock.seen.has(identity)) return false
      clock.seen.add(identity)
      const earlier = before(stamp, clock.first)
      const later = (!this.clocks.has(time) && !historical) || before(clock.last, stamp)
      next = {
        time, open: !old || earlier ? price : old.open,
        high: Math.max(old?.high ?? price, price), low: Math.min(old?.low ?? price, price),
        close: later ? price : old.close, revision: (old?.revision ?? 0) + 1
      }
      if (earlier) clock.first = stamp
      if (later) clock.last = stamp
      this.clocks.set(time, clock)
    } else {
      next = candle(input, this.step)
      if (old && (next.revision < old.revision ||
        (next.revision === old.revision && (next.revision > 0 || samePrices(old, next))))) return false
      this.clocks.delete(time)
      if (time >= (this.bars.at(-1)?.time ?? 0)) this.formingSnapshot = time
    }
    // Revision numbers also advance on live updates. Only changed, previously
    // closed prices count as corrections, and only once per base interval.
    const changed = !old || !samePrices(old, next)
    if (input.revised || (old && changed && at < this.bars.length - 1)) this.revised.add(time)
    this.bars.splice(at, old ? 1 : 0, next)
    if (this.bars.length > this.capacity) {
      const dropped = this.bars.shift()
      this.clocks.delete(dropped.time)
      this.revised.delete(dropped.time)
      this.refreshGroup(dropped.time)
    }
    this.refreshGroup(time)
    this.updatedBar = next
    return changed || !('price' in input)
  }

  // Empty leading/trailing space outside known history isn't a gap.
  gaps(from, to) {
    const result = []
    let index = Math.max(1, lowerBound(this.bars, from))
    while (index < this.bars.length) {
      const start = this.bars[index - 1].time + this.step
      const end = this.bars[index++].time
      if (start >= to) break
      if (end > start && end > from) result.push({ from: start, to: end, missing: (end - start) / this.step })
      if (end >= to) break
    }
    return result
  }
}

function merge(group, bar) {
  group.high = Math.max(group.high, bar.high)
  group.low = Math.min(group.low, bar.low)
  group.close = bar.close
}

// Count underlying observations, even when a grouped candle hides an internal gap.
// Clip to known history so empty space beyond its edges never becomes missing data.
function confidence({ bars, step, revised }, from, to, provisionalLast) {
  const start = Math.max(from, bars[0].time)
  const end = Math.min(to, bars.at(-1).time + step)
  const left = lowerBound(bars, start)
  const right = lowerBound(bars, end)
  let corrected = 0
  if (revised?.size) {
    for (let i = left; i < right; i++) {
      if (revised.has(bars[i].time)) corrected++
    }
  }
  return {
    revisedMinutes: corrected * step / 60,
    gapMinutes: (end - start - (right - left) * step) / 60,
    provisionalLast
  }
}

// Measure on consecutive observed closes, never infer a high/low ordering within a bar.
export function analyze(bars, provisionalTime = bars.at(-1)?.time, source = { bars, step: 60 }, width = source.step) {
  let peak, drawdown = null, widest = null, high = -Infinity, low = Infinity
  for (const bar of bars) {
    high = Math.max(high, bar.high)
    low = Math.min(low, bar.low)
    // A later bucket confirms closure. On equal spreads prefer the earliest.
    const spread = bar.high - bar.low
    if (bar.time < provisionalTime && (!widest || spread > widest.spread)) {
      widest = { time: bar.time, high: bar.high, low: bar.low, spread }
    }
    if (!peak || bar.close >= peak.close) peak = bar
    if (peak.close <= 0) continue
    const drop = (bar.close - peak.close) / peak.close
    if (drop < (drawdown?.change ?? 0)) {
      drawdown = { change: drop, from: peak.time, to: bar.time, start: peak.close, end: bar.close }
    }
  }
  const open = bars[0]?.open
  const change = open ? (bars.at(-1).close - open) / Math.abs(open) : null
  if (drawdown) {
    const last = bars.at(-1).time
    drawdown.confidence = confidence(source, bars[0].time, last + width, last === provisionalTime)
  }
  if (widest) widest.confidence = confidence(source, widest.time, widest.time + width, false)
  return { count: bars.length, high: bars.length ? high : null, low: bars.length ? low : null,
    change, drawdown, widest }
}

// Reconstruct the candle using only the observations revealed so far.
export function replayBucket(detail, count) {
  if (!positiveInt(count) || count > detail.bars.length) throw new RangeError('Invalid replay position')
  const bars = detail.bars.slice(0, count)
  const { high, low, change, drawdown } = analyze(bars, bars.at(-1).time, { bars, step: detail.step })
  if (drawdown && count === detail.bars.length) drawdown.confidence = { ...detail.stats.drawdown.confidence }
  const candle = { time: detail.from, open: bars[0].open, high, low, close: bars.at(-1).close }
  return { bars, candle, change, drawdown }
}

// Rank only complete, closed, rising candles. A missing minute could change
// either the measured loss or the direction of the candle.
export function hiddenDip(series, visible) {
  const { interval, step, bars } = series
  if (interval === step || !visible.length) return null
  const latest = series.data.at(-1).time
  const count = interval / step
  let best = null
  for (const bar of visible) {
    if (bar.time >= latest || bar.close <= bar.open || bar.open <= 0) continue
    const start = lowerBound(bars, bar.time)
    const end = start + count
    // Timestamps are unique and aligned, so a full bucket has exactly count slots.
    if (bars[end - 1]?.time !== bar.time + interval - step) continue
    const { drawdown, change } = analyze(bars.slice(start, end), latest, series)
    if (drawdown && (!best || drawdown.change < best.drawdown.change)) {
      best = { time: bar.time, high: bar.high, low: bar.low, change, drawdown, confidence: drawdown.confidence }
    }
  }
  return best
}

// Use one time window, even when it cuts through a larger candle.
export function measure(series, from, to) {
  const { bars, step, interval } = series
  validateTime(from)
  validateTime(to)
  if (to <= from || from % step || to % step) throw new RangeError('Expected an aligned measurement range')
  const start = lowerBound(bars, from)
  const end = lowerBound(bars, to)
  if (start === end) return null
  const samples = bars.slice(start, end)
  const base = analyze(samples, bars.at(-1).time, series)
  let grouped = base.drawdown
  if (interval !== step) {
    const closes = samples.filter((bar, i) => i === samples.length - 1 ||
      bucket(bar.time, interval) !== bucket(samples[i + 1].time, interval))
    grouped = analyze(closes, bars.at(-1).time, series).drawdown
    if (grouped) grouped.confidence = base.drawdown.confidence
  }
  const drop = base.drawdown
  const recovered = drop && samples.find(bar => bar.time > drop.to && bar.close >= drop.start)
  const first = samples[0].time
  const last = samples.at(-1).time
  return {
    from, to, first, last, step, observed: samples.length,
    missing: (last - first) / step + 1 - samples.length,
    provisional: end === bars.length,
    change: base.change, drawdown: drop, grouped,
    hidden: (grouped?.change ?? 0) - (drop?.change ?? 0),
    recoveredAt: recovered?.time ?? null
  }
}

// A single grouped close hides the entire within-bucket close drawdown.
// Only elapsed slots in the forming candle are expected to have observations.
function drawdownStrip(series, visible) {
  const { bars, interval, step } = series
  const latest = bars.at(-1)?.time
  return visible.map(({ time }) => {
    const provisional = latest < time + interval
    const lastExpected = provisional ? latest : time + interval - step
    const start = lowerBound(bars, time)
    const end = start + (lastExpected - time) / step + 1
    // As in hiddenDip, unique aligned timestamps make this a coverage check.
    if (bars[end - 1]?.time !== lastExpected) return { time, points: null, provisional }
    const { drawdown } = analyze(bars.slice(start, end), latest, series)
    return { time, points: drawdown ? -100 * drawdown.change : 0, provisional }
  })
}

export function movingAverage(data, start, end, period, step) {
  const points = []
  let total = 0, streak = 0
  for (let i = Math.max(0, start - period + 1); i < end; i++) {
    if (i && data[i].time - data[i - 1].time !== step) {
      total = 0
      streak = 0
    }
    total += data[i].close
    if (++streak > period) total -= data[i - period].close
    if (streak >= period) points.push({ time: data[i].time, close: total / period })
  }
  return points
}

export function priceScale(low, high, height, precision) {
  const minTick = 10 ** -precision
  const padding = Math.max((high - low) * 0.12, Math.abs(high) * 0.00005, minTick * 3)
  const raw = (high - low + 2 * padding) / Math.max(2, Math.floor(height / 62))
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = Math.max(minTick, [1, 2, 2.5, 5, 10].find(n => n * power >= raw) * power)
  const min = low - padding, max = high + padding
  const ticks = []
  const start = Math.ceil(min / step)
  for (let i = 0; i < 100 && (start + i) * step <= max; i++) ticks.push((start + i) * step)
  return { min, max, ticks, y: price => height * (max - price) / (max - min),
    price: y => max - y / height * (max - min) }
}

// Leave space after the newest candle for the current price marker.
export const LIVE_FRACTION = 0.92

export class Viewport {
  constructor(count = 100) {
    this.count = count
    this.end = 0
    this.follow = true
  }

  sync(series) {
    const { data, interval } = series
    const last = data.at(-1)?.time ?? 0
    const first = data[0]?.time ?? 0
    if (data.length) this.count = clamp(this.count, 8, Math.max(8, (last - first) / interval + 1) / LIVE_FRACTION)
    this.span = this.count * interval
    this.limit = last + interval + this.span * (1 - LIVE_FRACTION)
    this.end = this.follow ? this.limit : clamp(this.end, Math.min(this.limit, first + this.span), this.limit)
    this.start = this.end - this.span
  }

  move(series, fraction) {
    this.end += fraction * this.span
    this.follow = this.end >= this.limit - 1e-6
    this.sync(series)
  }

  zoom(series, factor, anchor = 0.5) {
    const pivot = this.start + this.span * anchor
    this.count *= factor
    this.sync(series)
    const end = pivot + this.span * (1 - anchor)
    if (!this.follow || anchor < 0.9) {
      this.follow = end >= this.limit - 1e-6
      this.end = end
      this.sync(series)
    }
  }

  focus(series, from, to) {
    this.count = (to - from) / series.interval
    this.follow = false
    this.sync(series)
    this.end = (from + to + this.span) / 2
    this.sync(series)
  }
}

// Include candles whose centers fall in [from, to), on both Canvas and HTTP.
export function rangeData(series, from, to, periods = [], selection) {
  const { data, interval } = series
  const start = lowerBound(data, from - interval / 2)
  const end = lowerBound(data, to - interval / 2)
  const visible = data.slice(start, end)
  const averages = periods.map(period => ({
    period, points: movingAverage(data, start, end, period, interval)
  }))
  let risk = null
  if (selection) risk = measure(series, selection.from, selection.to)
  else if (selection === null && visible.length) {
    risk = measure(series, visible[0].time, visible.at(-1).time + interval)
  }
  const stats = analyze(visible, data.at(-1)?.time, series, interval)
  return { visible, averages, risk, stats, gaps: series.gaps(from, to) }
}

export function frame(series, view, width, height, options, previousScale = null) {
  const { data, interval } = series
  const right = Math.max(1, width - (options.precision + 9) * 7 - 12)
  const axisTop = Math.max(1, height - 32)
  const x = time => right * (time - view.start) / view.span
  const time = pixel => view.start + pixel / right * view.span
  const selection = options.lens === 'trace' ? options.selection ?? null : undefined
  const { visible, averages, stats, gaps, risk } = rangeData(series, view.start, view.end, options.averages, selection)
  const showStrip = series.step === 60 && interval > 60
  const strip = showStrip ? drawdownStrip(series, visible) : []
  const bottom = showStrip ? Math.max(1, axisTop - 32) : axisTop
  const dip = options.lens === 'dip' ? hiddenDip(series, visible) : null
  let low = stats.low, high = stats.high
  if (!visible.length) {
    const start = lowerBound(data, view.start)
    const near = data[start - 1] ?? data[start]
    low = near?.low ?? 0
    high = near?.high ?? 1
  }
  for (const { points } of averages) {
    for (const p of points) {
      low = Math.min(low, p.close)
      high = Math.max(high, p.close)
    }
  }
  // Keep the axes still on intrabar updates until a price approaches the edge.
  const margin = previousScale ? (previousScale.max - previousScale.min) * 0.04 : 0
  const stable = previousScale && low >= previousScale.min + margin && high <= previousScale.max - margin
  const scale = stable ? previousScale : priceScale(low, high, bottom, options.precision)
  const riskPath = risk?.drawdown ? series.bars.slice(
    lowerBound(series.bars, Math.max(view.start - series.step, risk.drawdown.from)),
    lowerBound(series.bars, Math.min(view.end, (risk.recoveredAt ?? risk.last) + series.step))
  ) : []
  return { ...scale, scale, x, time, right, bottom, axisTop, strip, width, height, averages, stats, gaps, visible, risk, riskPath, dip,
    selection: selection ?? null,
    fullHistory: data.length > 0 && visible.length === data.length,
    from: view.start, to: view.end, interval, step: series.step, follow: view.follow,
    center: t => x(t + interval / 2), spacing: right / view.count }
}
