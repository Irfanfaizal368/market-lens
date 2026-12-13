import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
const base = process.argv[2] || 'http://localhost:3000'
const browser = await chromium.connectOverCDP(process.env.CDP_URL || 'http://localhost:29229')
const page = await browser.contexts()[0].newPage()
try {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.bringToFront()
  await page.goto(base + '/bench.html')
  await page.waitForFunction(() => !document.querySelector('#run').disabled)
  const output = await page.locator('#result').innerText()
  assert.match(output, /Frame interval/)
  console.log('Chrome', browser.version(), await page.evaluate(() => ({
    dpr: devicePixelRatio, width: stage.clientWidth, height: stage.clientHeight
  })))
  console.log(output)
  await page.goto(base + '/health')
  const cdp = await page.context().newCDPSession(page)
  async function heap() {
    await cdp.send('HeapProfiler.collectGarbage')
    return (await cdp.send('Runtime.getHeapUsage')).usedSize
  }
  await page.evaluate(async () => {
    const { createChart } = await import('/lens/index.js')
    const el = document.createElement('div')
    el.style.cssText = 'width:1100px;height:450px'
    document.body.replaceChildren(el)
    const bars = Array.from({ length: 100000 }, (_, i) => ({
      time: i * 60, open: 10, high: 12, low: 9, close: 10 + Math.sin(i / 6)
    }))
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    window.cycles = async count => {
      let paints = 0
      let late = 0
      for (let i = 0; i < count; i++) {
        let destroyed = false
        const chart = createChart(el, { capacity: bars.length, visibleBars: 180,
          onView() { if (destroyed) late++; else paints++ }
        })
        chart.setHistory(bars)
        chart.push({ time: bars.length * 60, price: 11 })
        await frame()
        chart.pan(-0.5)
        chart.destroy()
        destroyed = true
      }
      await frame()
      await frame()
      return { paints, late, elements: el.childElementCount }
    }
  })
  await page.evaluate(() => window.cycles(5))
  const before = await heap()
  const counts = await page.evaluate(() => window.cycles(100))
  const after = await heap()
  console.log('100 loaded charts:', counts)
  console.log('JS heap bytes:', { before, after, delta: after - before })
  assert.deepEqual(counts, { paints: 100, late: 0, elements: 0 })
} finally {
  await page.close()
  await browser.close()
}
