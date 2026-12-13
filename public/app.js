import { createChart } from './lens/index.js'
import { stamp, hhmm, renderBucket } from './lens/render.js'
import { connect } from './stream.js'

const el = id => document.getElementById(id)
const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format
const percent = value => value == null ? '—' : (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%'
const pressed = (button, active) => button.setAttribute('aria-pressed', String(active))
let lens = null, interval = 60, focusRange, lastTime, connection, clock, currentView
const compact = matchMedia('(max-width: 650px)')
document.querySelector('dl').classList.add('mobile')

function inspect(bar, time) {
  if (!el('inside').hidden) showBucket(bar)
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
  const { change, drawdown, high, low, count } = stats
  el('high').textContent = count ? price(high) : '—'
  el('low').textContent = count ? price(low) : '—'
  el('change').textContent = percent(change)
  el('change').className = change >= 0 ? 'positive' : 'negative'
  el('count').textContent = count + ' bars in view'
  el('jump').hidden = follow
  el('drop').textContent = drawdown ? percent(drawdown.change) : count ? 'No decline' : '—'
  const missing = gaps.reduce((sum, gap) => sum + gap.missing, 0)
  el('missing').textContent = !count && !missing ? '—' : missing ? missing + ' min missing' : 'No gaps'
  el('detail').hidden = !lens
  if (!lens) return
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
for (const key of ['trace', 'gaps']) {
  el(key).onclick = () => {
    lens = lens === key ? null : key
    chart.setSeries({ lens })
    for (const button of ['trace', 'gaps']) pressed(el(button), lens === button)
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

function showDialog(api) {
  el('controls').hidden = api
  el('developer').hidden = !api
  if (api) {
    const { from, to, stats, gaps, averages } = chart.inspect()
    const symbol = el('symbol').value
    const query = new URLSearchParams({ symbol, interval, from, to })
    if (averages.length) query.set('sma', averages[0].period)
    el('endpoint').href = '/api/chart?' + query
    el('sample').textContent = JSON.stringify({
      symbol, interval, from, to, status: el('status').textContent, stats, gaps,
      averages: averages.map(a => ({ period: a.period, last: a.points.at(-1) ?? null }))
    }, null, 2)
  }
  el('modal').showModal()
}
el('help').onclick = () => showDialog(false)
el('api').onclick = () => showDialog(true)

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
  chart.setHistory([])
  connection = connect(symbol, status, message => {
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
  clearInterval(clock)
  connection?.()
  if (!event.persisted) chart.destroy()
})
window.addEventListener('pageshow', event => { if (event.persisted) resume() })
resume()
