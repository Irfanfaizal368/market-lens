import { createChart } from './lens/index.js'
import { connect } from './stream.js'

const stage = document.querySelector('#stage')
const run = document.querySelector('#run')
const summary = document.querySelector('#summary')
const checks = [...document.querySelectorAll('li')]
const descriptions = checks.map(item => item.querySelector('small').textContent)
const progress = document.querySelector('#progress')
let chart, stop, deadline

function check(index, passed, detail) {
  checks[index].dataset.pass = String(passed)
  checks[index].querySelector('small').textContent = detail
  const count = checks.filter(item => item.dataset.pass === 'true').length
  progress.textContent = count + ' / ' + checks.length + ' passed'
}

function finish(message) {
  clearTimeout(deadline)
  stop?.()
  stop = null
  run.disabled = false
  run.textContent = 'Run again'
  summary.textContent = message
}

function replay() {
  chart?.destroy()
  chart = createChart(stage, { visibleBars: 45, precision: 0 })
  chart.setSeries({ lens: 'gaps' })
  run.disabled = true
  run.textContent = 'Replaying…'
  checks.forEach((item, index) => {
    delete item.dataset.pass
    item.querySelector('small').textContent = descriptions[index]
  })
  progress.textContent = '0 / ' + checks.length + ' passed'
  summary.textContent = 'Opening test connection…'
  let lastClose, gapSeen = false, disconnectedAt
  function status(label) {
    if (label === 'Reconnecting' && !disconnectedAt) {
      disconnectedAt = performance.now()
      summary.textContent = 'Socket closed. The chart keeps the last observed prices while the client reconnects.'
    }
  }
  function receive(message) {
    if (message.type === 'history') {
      chart.setHistory(message.bars)
      chart.follow(45)
      const { bars, gaps } = chart.inspect()
      if (message.version === 'start') {
        check(0, bars.length === 36, bars.length + ' candles loaded')
        summary.textContent = 'History loaded. The next two prices build the 12:36 candle.'
        return
      }
      const elapsed = Math.round(performance.now() - disconnectedAt)
      check(4, !!disconnectedAt, disconnectedAt ? 'New snapshot in ' + elapsed + ' ms' : 'Unexpected snapshot')
      const repaired = gapSeen && bars.length === 40 && !gaps.length &&
        bars[37].close === 98 && bars[38].close === 105 && bars[39].close === lastClose
      check(5, repaired, bars.length + ' bars · ' + gaps.length + ' gaps')
      const passed = checks.every(item => item.dataset.pass === 'true')
      finish(passed ? 'Back online. The missing 12:37 candle revealed a fall to 97. The latest close stayed at 103.'
        : 'A check failed. Review the event results and run the replay again.')
      return
    }
    const { tick } = message
    const before = chart.inspectBucket(tick.time).bars[0]
    const changed = chart.push(tick)
    const bar = chart.inspectBucket(tick.time).bars[0]
    if (message.version === 'tick-3') {
      check(1, !changed && before.revision === bar.revision, 'Revision ' + before.revision + ' → ' + bar.revision)
      summary.textContent = 'The same 12:36:40 price arrived again. The candle revision tells us whether the chart changed.'
    } else if (message.version === 'tick-4') {
      check(2, changed && bar.open === 104 && bar.high === 112 && bar.close === 108,
        'High ' + bar.high + ' · close ' + bar.close)
      summary.textContent = 'A price from 12:36:20 arrived after 12:36:40. Watch the upper wick grow while the close holds.'
    } else if (message.version === 'tick-5') {
      lastClose = bar.close
      const gaps = chart.inspect().gaps
      gapSeen = gaps.length === 1 && gaps[0].missing === 2
      check(3, gapSeen, (gaps[0]?.missing ?? 0) + ' missing minutes')
      summary.textContent = 'The feed jumped to 12:39. Amber marks the two minutes with unknown prices.'
    } else {
      summary.textContent = '12:36 candle · open ' + bar.open + ' · high ' + bar.high + ' · close ' + bar.close
    }
  }
  stop = connect('TEST', status, receive, '/lab-feed')
  deadline = setTimeout(() => finish('Replay timed out. Check your connection and try again.'), 20000)
}

function copyButton(button, code) {
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.textContent = 'Copied'
    } catch {
      button.textContent = 'Select the code to copy'
    }
  }
}

const snippet = document.querySelector('#snippet')
snippet.textContent = snippet.textContent.replace('./lens/index.js', new URL('/lens/index.js', location.href).href)
copyButton(document.querySelector('#copy'), snippet)
const install = document.querySelector('#install')
install.textContent = 'npm install ' + new URL('/market-lens.tgz', location.href).href
copyButton(document.querySelector('#copyInstall'), install)

const embed = document.querySelector('#embed')
const preview = document.querySelector('#preview')
const code = document.querySelector('#frameCode')
const copyFrame = document.querySelector('#copyFrame')
copyButton(copyFrame, code)
function updatePreview() {
  if (!embed.open) {
    preview.removeAttribute('src')
    return
  }
  const url = new URL('/embed.html', location.href)
  const symbol = document.querySelector('#pair').value
  url.search = new URLSearchParams({ symbol, interval: document.querySelector('#period').value,
    type: document.querySelector('#style').value })
  preview.title = symbol + ' price chart'
  preview.src = url.href
  document.querySelector('#openFrame').href = url.href
  code.textContent = '<iframe title="' + preview.title + '"\n  src="' + url.href.replaceAll('&', '&amp;') +
    '"\n  style="width:100%; height:340px; border:0">\n</iframe>'
  copyFrame.textContent = 'Copy iframe'
}
embed.addEventListener('toggle', updatePreview)
embed.addEventListener('change', updatePreview)
function openSection() {
  const target = document.getElementById(location.hash.slice(1))
  if (target?.tagName === 'DETAILS') {
    target.open = true
    target.scrollIntoView()
  }
}
window.addEventListener('hashchange', openSection)
openSection()
run.onclick = replay
window.addEventListener('pagehide', () => {
  stop?.()
  clearTimeout(deadline)
  chart.destroy()
})
window.addEventListener('pageshow', event => { if (event.persisted) replay() })
replay()
