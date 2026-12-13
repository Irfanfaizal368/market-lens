# MarketLens

Import the chart from `market-lens` in a JavaScript or TypeScript app. For plain HTML, serve the extracted package over HTTP and import from `./package/index.js` in a module script. Give the container a height.

```js
import { createChart } from 'market-lens'

const chart = createChart(document.querySelector('#chart'), {
  baseInterval: 60, capacity: 5000, visibleBars: 80, precision: 2
})
chart.setHistory([
  { time: 0, open: 100, high: 105, low: 99, close: 104 },
  { time: 60, open: 104, high: 107, low: 96, close: 98 }
])
chart.setSeries({ type: 'candles', lens: 'trace' })
chart.push({ time: 124, price: 105 })
chart.setTimeframe(300)
console.log(chart.measure(0, 180), chart.inspectBucket(60))
// On unmount, unsubscribe from your data source and call chart.destroy().
```

Use UTC Unix seconds. Bar starts align to the base interval. History is sorted and copied. Use `setHistory(bars, { preserveView: true })` for a repaired snapshot. Push ticks with a sequence number to order same-time trades, or push complete candles with increasing positive revisions to correct history. The host owns the stream.

The container resizes automatically. For manual sizing set `autoSize: false` and call `resize(width, height)`. Use `chart.inspect()` to read the visible candles, `chart.setRange(from, to)` to focus the viewport, and `chart.follow()` to resume following. Measurements use half-open, base-aligned time ranges. Multiply fractional changes by 100 for percentages.

To locate a fall inside a rising candle, set a grouped timeframe and call `chart.setSeries({ lens: 'dip' })`. Read `chart.inspect().dip` for the largest base close decline among complete, closed, positive-opening rising candles in view. If it exists, pass its `time` to `chart.inspectBucket(time)` for the underlying bars.

See the bundled TypeScript declarations for the public interface. The JavaScript entry point `market-lens/core` also works in Node for calculations without a browser.
