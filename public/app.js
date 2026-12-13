import { createChart } from './lens/index.js'
import { LIVE_FRACTION, replayBucket } from './lens/core.js'
import { stamp, hhmm, renderBucket } from './lens/render.js'
import { connect } from './stream.js'

const el = id => document.getElementById(id)
const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format
function percent(value) {
  if (value == null) return '—'
  if (value !== 0 && Math.abs(value) < 0.00005) return value > 0 ? '<0.01% up' : '<0.01% down'
  return (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%'
}
const pressed = (button, active) => button.setAttribute('aria-pressed', String(active))
const openDip = new URLSearchParams(location.search).get('lens') === 'dip'
let lens = openDip ? 'dip' : 'trace'
let interval = 900, focusRange, lastTime, connection, clock, currentView
let version
const compact = matchMedia('(max-width: 650px)')
const ranges = document.querySelectorAll('[data-range]')
const countForSpan = span => span / interval / LIVE_FRACTION
const defaultCount = () => compact.matches && !openDip ? 48 : countForSpan(86400)

function activeSpan(view) {
  if (!view?.follow || view.selection || !view.stats.count) return null
  const seconds = (view.to - view.from) * LIVE_FRACTION
  for (const button of ranges) {
    const span = Number(button.dataset.range)
    if (Math.abs(span - seconds) < 0.001) return span
  }
  return view.fullHistory ? 0 : null
}
document.querySelector('dl').classList.add('mobile')

let previewingStrip = false

function endStripPreview() {
  if (!previewingStrip) return
  previewingStrip = false
  const inside = el('inside')
  if (inside.classList.contains('floating')) {
    inside.hidden = true
    inside.classList.remove('floating')
    el('playback').before(inside)
  }
  el('playback').style.visibility = ''
  el('bucketHint').textContent = 'Hover or tap a candle'
  if (lens === 'dip') showBucket(currentView.dip)
}

function inspect(bar, time, strip) {
  if (strip) {
    if (!previewingStrip) {
      previewingStrip = true
      const inside = el('inside')
      // Float a closed X-ray over the plot so the strip stays under the pointer.
      if (inside.hidden) {
        el('plot').append(inside)
        inside.classList.add('floating')
        inside.hidden = false
      }
      if (lens === 'dip') {
        pauseReplay()
        el('playback').style.visibility = 'hidden'
      }
    }
    showBucket(bar, strip)
  } else {
    endStripPreview()
  }
  if (!strip && !el('inside').hidden && lens !== 'dip') {
    showBucket(time == null && lens === 'widest' ? currentView.stats.widest : bar)
  }
  el('when').textContent = time == null ? 'OHLC' : stamp(time) + ' UTC'
  const target = el('ohlc')
  if (!bar) {
    target.textContent = time == null ? '—' : 'No bar at ' + stamp(time) + ' UTC'
    return
  }
  const direction = bar.close >= bar.open ? 'positive' : 'negative'
  if (!target.children.length) {
    target.replaceChildren(...['O', 'H', 'L', 'C'].map(letter => {
      const field = document.createElement('span')
      field.append(letter, document.createElement('b'))
      return field
    }))
  }
  const values = [bar.open, bar.high, bar.low, bar.close]
  values.forEach((value, i) => {
    const field = target.children[i].lastChild
    field.className = direction
    field.textContent = price(value)
  })
}

const minute = el('minute')
const candleChange = document.createElement('b')
const candleDip = document.createElement('b')
let replayTime, replayTimer

function pauseReplay() {
  clearTimeout(replayTimer)
  replayTimer = undefined
  el('play').textContent = minute.value === minute.max ? 'Replay' : 'Resume'
}

function resetReplay() {
  pauseReplay()
  replayTime = undefined
  el('playback').hidden = true
}

function drawReplay(detail) {
  if (detail.bars.length !== Number(minute.max)) return resetReplay()
  const position = minute.valueAsNumber
  const replay = replayBucket(detail, position)
  renderBucket(el('path'), detail, { replay })
  const time = hhmm(replay.bars.at(-1).time)
  const drop = replay.drawdown
  const complete = position === detail.bars.length
  const progress = time + ' UTC · ' + position + '/' + minute.max
  el('progress').textContent = progress
  minute.setAttribute('aria-valuetext', progress)
  el('order').textContent = complete && drop
    ? 'Peak ' + hhmm(drop.from) + ' → Trough ' + hhmm(drop.to)
    : 'Close ' + price(replay.candle.close)
  candleChange.textContent = percent(replay.change)
  candleChange.className = replay.change >= 0 ? 'positive' : 'negative'
  candleDip.textContent = percent(drop?.change ?? 0)
  candleDip.className = drop ? 'negative' : ''
  if (complete) pauseReplay()
}

function advanceReplay() {
  const detail = chart.inspectBucket(replayTime)
  minute.valueAsNumber = minute.value === minute.max ? 1 : minute.valueAsNumber + 1
  drawReplay(detail)
  if (replayTime == null || minute.value === minute.max) return
  el('play').textContent = 'Pause'
  const drop = detail.stats.drawdown
  const time = detail.bars[minute.valueAsNumber - 1].time
  const highlight = time === drop?.from || time === drop?.to
  replayTimer = setTimeout(advanceReplay, highlight ? 1100 : Math.min(800, 6500 / detail.bars.length))
}

el('play').onclick = () => {
  if (replayTimer) pauseReplay()
  else if (replayTime != null) advanceReplay()
}
minute.oninput = () => {
  pauseReplay()
  if (replayTime != null) drawReplay(chart.inspectBucket(replayTime))
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseReplay()
})

function showBucket(bar, strip) {
  const detail = bar ? chart.inspectBucket(bar.time) : null
  if (!detail?.bars.length) {
    resetReplay()
    renderBucket(el('path'), null)
    el('bucketTitle').textContent = lens === 'dip' ? 'No qualifying candle' : 'No observations'
    if (lens === 'dip') el('bucketHint').textContent = 'Try a wider range'
    el('order').textContent = ''
    el('bucketStats').textContent = ''
    return
  }
  const { from, to, highTime, lowTime, stats } = detail
  el('bucketTitle').textContent = hhmm(from) + ' – ' + hhmm(to) + ' UTC'
  if (lens === 'dip' && !strip) {
    const duration = interval === 3600 ? '1h' : interval / 60 + 'm'
    el('bucketHint').textContent = '1m bars → ' + duration + ' candle'
    if (!candleChange.isConnected) el('bucketStats').replaceChildren('Candle ', candleChange, ' · Dip ', candleDip)
    if (replayTime !== from) {
      replayTime = from
      minute.max = detail.bars.length
      minute.value = minute.max
      pauseReplay()
    }
    el('playback').hidden = false
    drawReplay(detail)
    return
  }
  renderBucket(el('path'), detail, { strip })
  if (strip) {
    el('bucketHint').textContent = 'X-ray · ' + stats.count + '/' + interval / 60 + ' min observed'
    el('order').textContent = strip.points === null ? 'Gap · unknown drop' : 'Hidden drop ' + strip.points.toFixed(2) + ' pp'
    const drop = stats.drawdown
    const times = drop && strip.points !== null ? hhmm(drop.from) + ' → ' + hhmm(drop.to) + ' UTC' : ''
    el('bucketStats').textContent = [times, strip.provisional && 'Provisional'].filter(Boolean).join(' · ')
    return
  }
  const high = 'High ' + hhmm(highTime), low = 'Low ' + hhmm(lowTime)
  let order = highTime < lowTime ? high + ' → ' + low : low + ' → ' + high
  if (highTime === lowTime) order = 'High & low in same minute'
  el('order').textContent = order
  el('bucketStats').textContent = stats.count + '/' + interval / 60 +
    ' min observed · Dip ' + percent(stats.drawdown?.change ?? 0)
}

const chart = createChart(el('plot'), {
  capacity: 5000,
  visibleBars: defaultCount(),
  onInspect: inspect,
  onView: updateSummary,
  onSelect: selection => {
    if (selection) activateLens('trace')
    else endMeasure()
  },
  onOverview: miniatures
})

function miniatures(bars) {
  const { from, to, gaps, stats } = currentView
  const x = time => 240 * (time - from) / (to - from)
  const spark = el('spark').getContext('2d')
  spark.clearRect(0, 0, 240, 68)
  spark.strokeStyle = '#bc9bff'
  spark.lineWidth = 2.6
  spark.beginPath()
  let previous
  for (const bar of bars) {
    const y = 62 - 56 * (bar.close - stats.low) / (stats.high - stats.low || 1)
    if (previous !== undefined && !gaps.some(g => g.from > previous && g.to <= bar.time)) spark.lineTo(x(bar.time), y)
    else spark.moveTo(x(bar.time), y)
    previous = bar.time
  }
  spark.stroke()
  const ranges = el('spreads').getContext('2d')
  ranges.clearRect(0, 0, 240, 68)
  const peak = Math.max(1e-10, ...bars.map(b => b.spread))
  const highlight = stats.widest ? x(stats.widest.time + interval / 2) : -10
  for (const bar of bars) {
    const center = x(bar.time + interval / 2)
    const height = Math.max(2, 62 * bar.spread / peak)
    ranges.fillStyle = Math.abs(center - highlight) < 2 ? '#89d6ff' : '#49708e'
    ranges.fillRect(center - 1, 65 - height, 2, height)
  }
  const cover = el('coverage').getContext('2d')
  cover.clearRect(0, 0, 240, 68)
  for (let i = 0; i < 40; i++) {
    const missing = gaps.some(gap => x(gap.from) < i * 6 + 6 && x(gap.to) > i * 6)
    cover.fillStyle = missing ? '#efb866' : '#485569'
    cover.fillRect(i * 6, missing ? 6 : 16, 3, missing ? 56 : 36)
  }
}

function duration(seconds) {
  const minutes = seconds / 60
  return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
}

function selectionTime({ from, to }) {
  const format = Math.floor(from / 86400) === Math.floor(to / 86400) ? hhmm : stamp
  return format(from) + ' – ' + format(to) + ' UTC'
}

function showRisk({ risk, selection }) {
  el('risk').hidden = !risk && !selection
  el('clear').hidden = !selection
  el('groupRow').hidden = el('difference').hidden = interval === 60
  el('scope').textContent = selection ? selectionTime(selection) : 'Drawdown in view'
  el('groupLabel').textContent = (interval === 3600 ? '1h' : interval / 60 + 'm') + ' drop'
  const observed = risk ? risk.observed.toLocaleString('en-US') + ' min observed' : 'No observations'
  el('observations').textContent = observed + (risk?.missing ? ' · ' + risk.missing + ' missing' : '')
  const drop = risk?.drawdown
  const depth = Math.abs(drop?.change ?? 0)
  const grouped = Math.abs(risk?.grouped?.change ?? 0)
  el('baseBar').style.setProperty('--depth', depth ? '100%' : '0%')
  el('groupBar').style.setProperty('--depth', depth ? grouped / depth * 100 + '%' : '0%')
  el('baseDrop').textContent = risk ? percent(-depth) : '—'
  el('groupDrop').textContent = risk ? percent(-grouped) : '—'
  el('hiddenDrop').textContent = risk ? (risk.hidden * 100).toFixed(2) + ' pp' : '—'
  el('recovery').textContent = !drop ? '—' : risk.recoveredAt == null ? 'No recovery' : duration(risk.recoveredAt - drop.to)
  el('focus').hidden = !drop
  if (!drop) {
    el('explain').textContent = risk ? 'No decline between observed one-minute closes.' : 'No minutes observed here.'
    return
  }
  const times = stamp(drop.from) + ' → ' + stamp(drop.to) + ' UTC'
  let explanation = '1m closes · ' + price(drop.start) + ' → ' + price(drop.end) + ' · ' + times
  if (risk.missing) explanation += ' · Gaps may hide a larger move.'
  el('explain').textContent = explanation
  const pad = Math.max(240, (drop.to - drop.from) * 0.2)
  focusRange = [drop.from - pad, drop.to + pad + 60]
}

function showConfidence(result) {
  const badge = el('confidence')
  const parts = []
  const { revisedMinutes, gapMinutes, provisionalLast } = result?.confidence ?? {}
  if (revisedMinutes) parts.push(revisedMinutes + ' revised min')
  if (gapMinutes) parts.push(gapMinutes + ' missing min')
  if (provisionalLast) parts.push('Latest price provisional')
  badge.textContent = parts.join(' · ')
  badge.hidden = parts.length === 0
}

function updateSummary(view) {
  currentView = view
  const { stats, gaps, follow } = view
  const { change, drawdown, widest, high, low, count } = stats
  el('high').textContent = count ? price(high) : '—'
  el('low').textContent = count ? price(low) : '—'
  el('change').textContent = percent(change)
  el('change').className = change >= 0 ? 'positive' : 'negative'
  el('count').textContent = count + ' bars in view'
  const span = activeSpan(view)
  for (const button of ranges) pressed(button, Number(button.dataset.range) === span)
  el('jump').hidden = follow
  el('drop').textContent = drawdown ? percent(drawdown.change) : count ? 'No decline' : '—'
  el('spread').textContent = widest ? '$' + price(widest.spread) : '—'
  const missing = gaps.reduce((sum, gap) => sum + gap.missing, 0)
  const unit = compact.matches ? ' min' : ' min missing'
  el('missing').textContent = !count && !missing ? '—' : missing ? missing + unit : 'No gaps'
  el('detail').hidden = !lens
  el('risk').hidden = lens !== 'trace'
  showConfidence({ trace: view.risk?.drawdown, widest, dip: view.dip }[lens])
  if (!lens) return
  if (lens === 'trace') return showRisk(view)
  if (lens === 'widest' || lens === 'dip') {
    const target = lens === 'dip' ? view.dip : widest
    if (lens === 'dip' && !previewingStrip) showBucket(target)
    el('focus').hidden = !target
    if (!target) {
      el('explain').textContent = lens === 'dip'
        ? 'No dip found in complete rising candles. Try a wider time range.'
        : 'No confirmed closed candle in view.'
      return
    }
    if (lens === 'dip') {
      const drop = target.drawdown
      el('explain').textContent = stamp(target.time) + ' UTC · Candle closed ' + percent(target.change) +
        ' · 1m dip ' + percent(drop.change) + ' · ' + price(drop.start) + ' → ' + price(drop.end)
    } else {
      const observed = chart.inspectBucket(widest.time).bars.length
      el('explain').textContent = 'Widest closed candle · ' + stamp(widest.time) + ' UTC · High ' +
        price(widest.high) + ' · Low ' + price(widest.low) + ' · ' + observed + '/' + interval / 60 + ' min observed'
    }
    focusRange = [target.time - 5 * interval, target.time + 6 * interval]
    return
  }
  const range = gaps.reduce((max, gap) => !max || gap.missing > max.missing ? gap : max, null)
  let explanation = 'No missing minutes between observations in view.'
  if (range) {
    const times = stamp(range.from) + ' → ' + stamp(range.to) + ' UTC'
    explanation = 'Longest gap · ' + range.missing + ' missing minutes · ' + times + ' · Prices inside this interval are unknown.'
    const space = Math.max(4 * interval, (range.to - range.from) * 0.3)
    focusRange = [range.from - space, range.to + space + interval]
  }
  el('explain').textContent = explanation
  el('focus').hidden = !range
}

function chooseInterval(value) {
  endStripPreview()
  if (interval !== value) resetReplay()
  el('dip').hidden = value === 60
  if (value === 60) {
    if (lens === 'dip') activateLens('trace')
    el('inside').hidden = true
    pressed(el('xray'), false)
  }
  interval = value
  chart.setTimeframe(value)
  for (const b of document.querySelectorAll('[data-step]')) pressed(b, Number(b.dataset.step) === value)
}
function showXray(show) {
  endStripPreview()
  el('inside').hidden = !show
  pressed(el('xray'), show)
  if (show && interval === 60) chooseInterval(900)
  chart.resize()
}
el('xray').onclick = () => {
  endStripPreview()
  if (lens === 'dip') return activateLens('trace')
  const show = el('inside').hidden
  if (show && lens === 'trace') activateLens('widest')
  showXray(show)
}

for (const button of document.querySelectorAll('[data-step]')) {
  button.onclick = () => {
    const span = activeSpan(currentView)
    chooseInterval(Number(button.dataset.step))
    if (span === 0) chart.follow(Number.MAX_SAFE_INTEGER)
    else if (span && span / interval >= 8) chart.follow(countForSpan(span))
  }
}
for (const button of ranges) {
  button.onclick = () => {
    if (currentView?.selection) chart.clearSelection()
    const span = Number(button.dataset.range)
    if (span && span / interval < 8) chooseInterval(span === 3600 ? 300 : 900)
    chart.follow(span ? countForSpan(span) : Number.MAX_SAFE_INTEGER)
  }
}
for (const type of ['candles', 'line']) {
  el(type).onclick = () => {
    chart.setSeries({ type })
    pressed(el('candles'), type === 'candles')
    pressed(el('line'), type === 'line')
  }
}
const lenses = ['trace', 'widest', 'gaps', 'dip']
function endMeasure() {
  pressed(el('measure'), false)
  el('hint').hidden = true
  chart.setSelecting(false)
}
function activateLens(key) {
  endStripPreview()
  endMeasure()
  resetReplay()
  lens = key
  if (lens !== 'widest') showXray(lens === 'dip')
  chart.setSeries({ lens })
  el('dip').textContent = lens === 'dip' ? 'Back to trace' : 'Find hidden dip'
  el('bucketHint').textContent = lens === 'dip' ? '' : 'Hover or tap a candle'
  for (const button of lenses) pressed(el(button), lens === button)
}
el('measure').onclick = () => {
  if (!el('hint').hidden) return endMeasure()
  activateLens('trace')
  chart.setSelecting(true)
  el('hint').hidden = false
  pressed(el('measure'), true)
}
el('clear').onclick = () => chart.clearSelection()
for (const key of lenses) {
  el(key).onclick = () => {
    if (lens === key) activateLens(key === 'dip' ? 'trace' : null)
    else activateLens(key)
  }
}
el('focus').onclick = () => {
  if (lens === 'gaps' || lens === 'trace') chooseInterval(60)
  chart.setRange(...focusRange)
}
el('sma').onclick = () => {
  const show = el('sma').getAttribute('aria-pressed') !== 'true'
  pressed(el('sma'), show)
  chart.setSeries({ averages: show ? [20] : [] })
}
el('out').onclick = () => chart.zoom(1.4)
el('in').onclick = () => chart.zoom(1 / 1.4)
el('reset').onclick = () => {
  chart.clearSelection()
  chart.follow(defaultCount())
}
el('jump').onclick = () => {
  chart.clearSelection()
  chart.follow()
}
el('expand').onclick = () => pressed(el('expand'), el('panel').classList.toggle('expanded'))
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.key !== 'Escape' || el('modal').open) return
  if (currentView?.selection || !el('hint').hidden) chart.clearSelection()
  else if (el('panel').classList.contains('expanded')) el('expand').click()
})

let verification
async function compareView(endpoint, view) {
  verification?.abort()
  verification = new AbortController()
  const { signal } = verification
  const label = el('verified')
  label.className = ''
  label.textContent = 'Comparing chart and API…'
  try {
    const response = await fetch(endpoint, { signal })
    if (!response.ok) throw new Error('Snapshot unavailable')
    const data = await response.json()
    if (signal.aborted) return
    const equal = ['interval', 'from', 'to', 'bars', 'stats', 'gaps', 'risk', 'dip', 'xray', 'averages'].every(
      key => JSON.stringify(data[key]) === JSON.stringify(view[key]))
    label.className = equal ? 'positive' : 'negative'
    label.textContent = equal
      ? 'Chart and API match · ' + data.bars.length + ' candles · ' + data.status
      : 'Chart and API differ. Reopen to check the latest data.'
  } catch {
    if (!signal.aborted) label.textContent = 'Snapshot unavailable. Reopen to retry.'
  }
}
el('modal').onclose = () => verification?.abort()
el('copyUrl').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('endpoint').href)
    el('copyUrl').textContent = 'Copied'
  } catch {
    el('copyUrl').textContent = 'Use the link to copy'
  }
}

function showDialog(api) {
  if (api && !version) return
  pauseReplay()
  el('controls').hidden = api
  el('developer').hidden = !api
  if (api) {
    const view = chart.inspect()
    const { from, to, stats, gaps, averages } = view
    const symbol = el('symbol').value
    const query = new URLSearchParams({ symbol, interval, from, to, version })
    let xray
    if (lens === 'widest' || lens === 'dip') query.set('xray', lens)
    const target = lens === 'widest' ? stats.widest : view.dip
    if (target) {
      view.xray = chart.inspectBucket(target.time)
      const { from, to, highTime, lowTime, stats: minuteStats } = view.xray
      xray = { from, to, highTime, lowTime, observed: minuteStats.count }
    }
    if (lens === 'trace') query.set('trace', '1')
    if (view.selection) {
      query.set('riskFrom', view.selection.from)
      query.set('riskTo', view.selection.to)
    }
    if (averages.length) query.set('sma', averages[0].period)
    el('endpoint').href = '/api/chart?' + query
    el('copyUrl').textContent = 'Copy API link'
    compareView(el('endpoint').href, view)
    const preferred = { trace: 'drawdown', widest: 'widest', gaps: 'count' }[lens] ?? 'widest'
    el('sample').textContent = JSON.stringify({
      symbol, interval, risk: view.risk ?? undefined, dip: view.dip ?? undefined, xray,
      stats: { [preferred]: stats[preferred], ...stats }, gaps,
      from, to, version, status: el('status').textContent,
      averages: averages.map(a => ({ period: a.period, last: a.points.at(-1) ?? null }))
    }, null, 2)
    el('sample').scrollTop = 0
  }
  el('modal').showModal()
}
el('help').onclick = () => showDialog(false)
el('api').onclick = () => showDialog(true)
el('viewData').onclick = () => showDialog(true)

function status(label) {
  el('status').textContent = label
  el('status').className = label === 'Live' ? 'live' : label === 'Feed error' ? 'error' : ''
}

function start() {
  endStripPreview()
  connection?.()
  resetReplay()
  endMeasure()
  const symbol = el('symbol').value
  const bitcoin = symbol === 'BTC/USD'
  el('coin').textContent = bitcoin ? '₿' : '♦'
  el('coin').classList.toggle('eth', !bitcoin)
  el('description').textContent = bitcoin ? 'Bitcoin / US Dollar' : 'Ether / US Dollar'
  el('price').textContent = '—'
  lastTime = undefined
  version = undefined
  el('api').disabled = el('viewData').disabled = true
  chart.setHistory([])
  connection = connect(symbol, status, message => {
    version = message.version
    el('api').disabled = el('viewData').disabled = false
    if (message.type === 'history') {
      const bootstrap = lastTime == null || (currentView?.stats.count < 4 && currentView?.follow && message.bars.length > 40)
      chart.setHistory(message.bars, { preserveView: !bootstrap })
      if (bootstrap) chart.follow(defaultCount())
      el('source').textContent = message.simulated
        ? 'Simulation · Generated prices and intentional gaps for practice. No live feed is connected.'
        : 'Source · Twelve Data. Ticks build provisional bars until history is reconciled.'
    } else if (message.type === 'bar') chart.push(message.bar)
    const bar = message.bar ?? message.bars?.at(-1)
    if (bar && (lastTime == null || lastTime <= bar.time)) {
      el('price').textContent = price(bar.close)
      lastTime = bar.time
    }
  })
}
function tick() { el('clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC' }
function resume() {
  start()
  tick()
  clock = setInterval(tick, 1000)
}
el('symbol').onchange = start
window.addEventListener('pagehide', event => {
  endStripPreview()
  resetReplay()
  verification?.abort()
  clearInterval(clock)
  connection?.()
  if (!event.persisted) chart.destroy()
})
window.addEventListener('pageshow', event => { if (event.persisted) resume() })
chooseInterval(interval)
activateLens(lens)
resume()
