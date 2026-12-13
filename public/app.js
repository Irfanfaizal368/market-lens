import { createChart } from './lens/index.js'
import { stamp, hhmm, renderBucket } from './lens/render.js'
import { connect } from './stream.js'

const el = id => document.getElementById(id)
const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format
const percent = value => value == null ? '—' : (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%'
const pressed = (button, active) => button.setAttribute('aria-pressed', String(active))
let lens = null, interval = 60, focusRange, lastTime, connection, clock, currentView
let version
const compact = matchMedia('(max-width: 650px)')
document.querySelector('dl').classList.add('mobile')

function inspect(bar, time) {
  if (!el('inside').hidden) {
    const selected = time == null && lens === 'widest' ? currentView.stats.widest : null
    showBucket(selected ?? bar)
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

function showBucket(bar) {
  const detail = bar ? chart.inspectBucket(bar.time) : null
  renderBucket(el('path'), detail)
  if (!detail?.bars.length) {
    el('bucketTitle').textContent = 'No observations'
    el('order').textContent = ''
    el('bucketStats').textContent = ''
    return
  }
  const { from, to, highTime, lowTime, stats } = detail
  el('bucketTitle').textContent = hhmm(from) + ' – ' + hhmm(to) + ' UTC'
  const high = 'High ' + hhmm(highTime), low = 'Low ' + hhmm(lowTime)
  let order = highTime < lowTime ? high + ' → ' + low : low + ' → ' + high
  if (highTime === lowTime) order = 'High & low in same minute'
  el('order').textContent = order
  el('bucketStats').textContent = stats.count + '/' + interval / 60 +
    ' min observed · Dip ' + percent(stats.drawdown?.change ?? 0)
}

const chart = createChart(el('plot'), {
  capacity: 5000,
  visibleBars: compact.matches ? 48 : 112,
  onInspect: inspect,
  onView: updateSummary,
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

function updateSummary(view) {
  currentView = view
  const { stats, gaps, follow } = view
  const { change, drawdown, widest, high, low, count } = stats
  el('high').textContent = count ? price(high) : '—'
  el('low').textContent = count ? price(low) : '—'
  el('change').textContent = percent(change)
  el('change').className = change >= 0 ? 'positive' : 'negative'
  el('count').textContent = count + ' bars in view'
  el('jump').hidden = follow
  el('drop').textContent = drawdown ? percent(drawdown.change) : count ? 'No decline' : '—'
  el('spread').textContent = widest ? '$' + price(widest.spread) : '—'
  const missing = gaps.reduce((sum, gap) => sum + gap.missing, 0)
  const unit = compact.matches ? ' min' : ' min missing'
  el('missing').textContent = !count && !missing ? '—' : missing ? missing + unit : 'No gaps'
  el('detail').hidden = !lens
  if (!lens) return
  if (lens === 'widest') {
    el('focus').hidden = !widest
    if (!widest) {
      el('explain').textContent = 'No confirmed closed candle in view.'
      return
    }
    const observed = chart.inspectBucket(widest.time).bars.length
    el('explain').textContent = 'Widest closed candle · ' + stamp(widest.time) + ' UTC · High ' +
      price(widest.high) + ' · Low ' + price(widest.low) + ' · ' + observed + '/' + interval / 60 + ' min observed'
    focusRange = [widest.time - 5 * interval, widest.time + 6 * interval]
    return
  }
  const tracing = lens === 'trace'
  const range = tracing ? drawdown : gaps.reduce((max, gap) => !max || gap.missing > max.missing ? gap : max, null)
  let explanation = tracing ? 'No decline between observed closes in view.' : 'No missing minutes between observations in view.'
  if (range) {
    const times = stamp(range.from) + ' → ' + stamp(range.to) + ' UTC'
    explanation = tracing
      ? 'Deepest drop between closes · ' + price(range.start) + ' → ' + price(range.end) + ' · ' + times
      : 'Longest gap · ' + range.missing + ' missing minutes · ' + times + ' · Prices inside this interval are unknown.'
    if (tracing && missing) explanation += ' · Gaps may hide a larger drop.'
    const space = Math.max(4 * interval, (range.to - range.from) * 0.3)
    focusRange = [range.from - space, range.to + space + interval]
  }
  el('explain').textContent = explanation
  el('focus').hidden = !range
}

function chooseInterval(value) {
  if (value === 60) {
    el('inside').hidden = true
    pressed(el('xray'), false)
  }
  interval = value
  chart.setTimeframe(value)
  for (const b of document.querySelectorAll('[data-step]')) pressed(b, Number(b.dataset.step) === value)
}
el('xray').onclick = () => {
  const show = el('inside').hidden
  el('inside').hidden = !show
  pressed(el('xray'), show)
  if (show && interval === 60) chooseInterval(900)
  chart.resize()
}

for (const button of document.querySelectorAll('[data-step]')) {
  button.onclick = () => chooseInterval(Number(button.dataset.step))
}
for (const button of document.querySelectorAll('[data-range]')) {
  button.onclick = () => {
    const span = Number(button.dataset.range)
    if (span && span / interval < 8) chooseInterval(60)
    chart.follow(span ? span / interval / 0.92 : Number.MAX_SAFE_INTEGER)
  }
}
for (const type of ['candles', 'line']) {
  el(type).onclick = () => {
    chart.setSeries({ type })
    pressed(el('candles'), type === 'candles')
    pressed(el('line'), type === 'line')
  }
}
const lenses = ['trace', 'widest', 'gaps']
for (const key of lenses) {
  el(key).onclick = () => {
    lens = lens === key ? null : key
    chart.setSeries({ lens })
    for (const button of lenses) pressed(el(button), lens === button)
  }
}
el('focus').onclick = () => {
  if (lens === 'gaps') chooseInterval(60)
  chart.setRange(...focusRange)
}
el('sma').onclick = () => {
  const show = el('sma').getAttribute('aria-pressed') !== 'true'
  pressed(el('sma'), show)
  chart.setSeries({ averages: show ? [20] : [] })
}
el('out').onclick = () => chart.zoom(1.4)
el('in').onclick = () => chart.zoom(1 / 1.4)
el('reset').onclick = () => chart.follow(compact.matches ? 48 : 112)
el('jump').onclick = () => chart.follow()
el('expand').onclick = () => pressed(el('expand'), el('panel').classList.toggle('expanded'))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && el('panel').classList.contains('expanded')) el('expand').click()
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
    const equal = ['interval', 'from', 'to', 'bars', 'stats', 'gaps', 'averages'].every(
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
  el('controls').hidden = api
  el('developer').hidden = !api
  if (api) {
    const view = chart.inspect()
    const { from, to, stats, gaps, averages } = view
    const symbol = el('symbol').value
    const query = new URLSearchParams({ symbol, interval, from, to, version })
    if (averages.length) query.set('sma', averages[0].period)
    el('endpoint').href = '/api/chart?' + query
    el('copyUrl').textContent = 'Copy API link'
    compareView(el('endpoint').href, view)
    const preferred = { trace: 'drawdown', widest: 'widest', gaps: 'count' }[lens] ?? 'widest'
    el('sample').textContent = JSON.stringify({
      symbol, interval, stats: { [preferred]: stats[preferred], ...stats }, gaps,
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
  connection?.()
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
      if (bootstrap) chart.follow(compact.matches ? 48 : 112)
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
  verification?.abort()
  clearInterval(clock)
  connection?.()
  if (!event.persisted) chart.destroy()
})
window.addEventListener('pageshow', event => { if (event.persisted) resume() })
resume()
