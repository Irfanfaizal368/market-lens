import { createChart } from './lens/index.js'
import { connect } from './stream.js'

const params = new URLSearchParams(location.search)
const symbol = params.get('symbol') === 'ETH/USD' ? 'ETH/USD' : 'BTC/USD'
const intervals = new Map([[60, '1m'], [300, '5m'], [900, '15m'], [3600, '1h']])
const requested = Number(params.get('interval'))
const interval = intervals.has(requested) ? requested : 900
const type = params.get('type') === 'line' ? 'line' : 'candles'
const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const status = document.querySelector('#status')
const time = document.querySelector('#time')
const value = document.querySelector('#value')
const latest = document.querySelector('#latest')
document.querySelector('#market').textContent = symbol
document.querySelector('#interval').textContent = intervals.get(interval)
document.title = symbol + ' · ' + intervals.get(interval) + ' · MarketLens'

let chart, disconnect
function mount() {
  chart = createChart(document.querySelector('#chart'), {
    capacity: 5000, visibleBars: innerWidth < 520 ? 36 : 80,
    onView(view) { latest.hidden = view.follow },
    onInspect(bar, cursor) {
      value.textContent = bar ? price.format(bar.close) : '—'
      const date = cursor ?? bar?.time
      if (date == null) time.textContent = 'No bars in view'
      else time.textContent = (bar ? 'Close ' : 'No bar ') +
        new Date(date * 1000).toISOString().slice(5, 16).replace('T', ' ') + ' UTC'
    }
  })
  chart.setTimeframe(interval)
  chart.setSeries({ type })
  latest.onclick = () => chart.follow()
  let initialized = false
  disconnect = connect(symbol, label => {
    status.textContent = label
    status.className = label === 'Live' ? 'live' : ''
  }, message => {
    if (message.type === 'history') {
      chart.setHistory(message.bars, { preserveView: initialized })
      initialized ||= message.bars.length > 0
    } else if (message.type === 'bar') chart.push(message.bar)
  })
}

window.addEventListener('pagehide', () => {
  disconnect()
  chart.destroy()
})
window.addEventListener('pageshow', event => { if (event.persisted) mount() })
mount()
