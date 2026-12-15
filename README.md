# MarketLens

**A rising candle can hide a steep drop.** MarketLens compares minute closes with grouped candles, exposes missing observations and lets you replay the move. The chart is a dependency-free JavaScript library. The Node.js demo uses `ws` for its feed.

[Run the demo](#run-the-demo) · [Embed a chart](#embed-the-library) · [Browser measurements](BENCHMARKS.md) · [Dart calculation core](dart/market_lens_core/README.md)

![Simulated BTC/USD data with a selected 15-minute candle and its underlying minute bars](docs/simulation.webp)

**Measured trade-off:** in one Chrome run with 100,000 synthetic candles stored and 180 visible, the median frame interval was **16.9 ms** and p95 was **28.5 ms**. That misses a 60 Hz frame budget. [See the workload, baseline and limitations](BENCHMARKS.md).

## Run the demo

Use Node.js 22 or later. From the repository root:

```sh
npm ci
npm test
npm start
```

Open `http://localhost:3000/?lens=dip` to replay a hidden decline. `npm start` packages the standalone chart before serving it. Set `PORT` to change the default.

With no credentials the server generates BTC/USD and ETH/USD prices with deliberate gaps and displays **Simulation**. Set the server environment variable `TWELVE_DATA_API_KEY` and restart to request one-minute history and subscribe to Twelve Data quotes. A green **Live** requires a recent tick. A working `/health` only confirms that the HTTP server is responding.

### Try it in two minutes

1. On **15m**, choose **Measure** and drag across a move. The comparison shows how much of the decline is hidden by sampling closes every 15 minutes. Switch to **1h** to compare again over the same timestamps. **View JSON** checks the selection against a versioned server snapshot.
2. On **15m**, hover or tap a bar in the strip under the candles. Each bar is the drop between one-minute closes that the candle hides, in percentage points. X-ray jumps to that candle. Amber hatching marks candles with missing minutes, where the drop is unknown.
3. Click **Find hidden dip** below the chart or open `/?lens=dip` to start with a day of 15-minute candles. Choose **Replay** or drag the slider. The bar on the right rebuilds the selected candle minute by minute. X-ray shades the worst decline between closes so far. The main chart and JSON keep showing the full result. Click **Back to trace**, then **Widest candle** and **X-ray** to see the first observed high and low. Order within one minute is unknown.
4. Open **Engine lab**. A separate WebSocket delivers a generated sequence with a duplicate, a late trade and a two-minute gap. It closes with code 1012. The same client transport used for live quotes reconnects and receives repaired history. The six checks use the public chart interface. The lab does not interrupt the market subscription.

## Embed the library

For a hosted chart, open **Engine lab → Embed a live chart**. Choose a symbol, interval and style, then copy the iframe. The chart connects to the host's relay. Closing the preview releases its connection.

For your own data, run `npm run build` in this repo. Install the resulting archive in your app with `npm install ./market-lens-1.0.0.tgz`. The demo also serves that archive at `/market-lens.tgz`. It contains the three ES modules, declarations, package metadata and a usage guide. It has no runtime dependencies. Import `createChart` from `market-lens` or import the headless JavaScript logic from `market-lens/core`.

For a quick trial, open **Engine lab → Embed a chart in plain HTML** and copy the runnable example. It imports the public modules from the server that opened the lab. Only static library assets allow cross-origin requests.

To self-host, copy `public/lens/` into your web root as `lens/`. Serve the following page over HTTP. The library works independently of the demo server.

```html
<div id="chart" style="height:360px"></div>
<script type="module">
  import { createChart } from './lens/index.js'
  const chart = createChart(document.querySelector('#chart'), {
    baseInterval: 60, capacity: 5000, visibleBars: 80,
    onInspect: (bar, time) => console.log(time, bar?.close)
  })
  chart.setHistory([
    { time: 0, open: 10, high: 12, low: 9, close: 11 },
    { time: 60, open: 11, high: 13, low: 10, close: 12 }
  ])
  chart.setSeries({ type: 'candles', averages: [20], lens: 'trace' })
  chart.push({ time: 122, price: 11.5, sequence: 1 })
  chart.resize()
  chart.setTimeframe(300)
  console.log(chart.inspect(), chart.inspectBucket(120))
  window.addEventListener('pagehide', () => chart.destroy(), { once: true })
</script>
```

The [TypeScript interface](public/lens/index.d.ts) lists the options and return types. Containers auto-resize by default. For manual control use `autoSize: false` and `resize(width, height)`. Call `destroy()` on unmount. The caller owns any external stream.

Times are Unix seconds in UTC. Bar starts align to the base interval. A tick belongs to the interval starting at or before its timestamp. The earliest and latest tick determine open and close, with an optional sequence to order ties. A historical bar keeps its open. A late tick can widen an older historical bar while preserving its close. Supply increasing positive revisions for authoritative candle corrections. Unversioned snapshots use arrival order.

Drag to pan, pinch or scroll to zoom, and hover or tap to inspect. Use **Jump to latest** to resume following. The JS equivalents are `pan(-0.5)` for half a screen back, `zoom(0.5, 0.5)` to halve the span at the center, and `follow()`.

### How the drawdown comparison works

Use `chart.measure(from, to)` with base-aligned Unix seconds. The half-open range includes the start and excludes the end. It returns null for an empty range. To select on the chart, call `chart.setSelecting(true)` before a drag, or supply `onSelect` to enable Shift + drag and Shift + arrow keys. The selection activates the trace lens. Read `chart.inspect().risk` and call `chart.clearSelection()` to restore the visible range.

Both calculations use the same observations, including partial edge candles. The base path uses every observed close. The grouped path takes the last observed close in each UTC bucket. Each path measures the largest percentage loss from a positive running peak. A rise from 100 to 125, fall to 75 and recovery to 130 can leave a single green candle with a 40% decline inside it. Multiply `hidden` by 100 for the difference in percentage points. Recovery is the first observed close at or above the earlier peak, timed from the trough.

The newest price can change. Gaps count missing base bars between observed endpoints. A gap may hide a deeper loss or an earlier recovery. The trace breaks at missing minutes. A pinned selection fixes time boundaries while corrections and new observations can still change its values.

For a different question, use `chart.setSeries({ lens: 'dip' })` at a grouped interval. `chart.inspect().dip` identifies the rising candle with the deepest decline between base closes in view. Eligible candles have a positive open, a higher close, every base bar present and a later bucket to confirm closure. Earliest wins ties. The result is null if nothing qualifies. Call `chart.inspectBucket(dip.time)` to inspect that path. Use `xray=dip` on the snapshot API to get the matching result and underlying bars.

## Product choices

| Reference interaction | Decision |
| --- | --- |
| Measuring between two chosen points in [TradingView](https://www.tradingview.com/support/solutions/43000516996-date-and-price-range-drawing-tools/) | **Drawdown trace** finds the biggest decline from an earlier positive close to a later close in view, including the forming candle. A positive net change can mask a deep fall. |
| [Highcharts Stock](https://www.highcharts.com/docs/stock/data-grouping) and [amCharts](https://www.amcharts.com/docs/v5/charts/xy-chart/axes/date-axis/) group dense data | **Candle X-ray** keeps the larger timeframe visible while showing the underlying minutes. First observed high and low times reveal their order only when they fall in different minutes. |
| [Lightweight Charts](https://tradingview.github.io/lightweight-charts/examples/data/whitespace) supports explicit whitespace | **Gap inspector** counts absent base bars between observations and focuses the longest gap, even inside a grouped candle. It assumes continuous trading for the demo crypto markets. Session-based markets need a calendar. |
| [ECharts data zoom](https://echarts.apache.org/en/option.html#dataZoom-inside) and [D3 zoom](https://d3js.org/d3-zoom) support direct manipulation | A common viewport model handles drag, wheel and pinch. Historical inspection stays anchored as ticks arrive, within retention limits. |
| [TradingView](https://www.tradingview.com/support/solutions/43000516996-date-and-price-range-drawing-tools/) range tools measure one chosen span at a time | **Hidden drawdown strip** shows the drop hidden inside every visible candle at once, so the reader can find the candle worth inspecting. It reuses the trace calculation and never estimates a candle with missing minutes. |
| [uPlot](https://github.com/leeoniya/uPlot) publishes Canvas streaming benchmarks | Keep static candles and the moving crosshair on separate layers. Measure the engine and browser frame intervals separately. |

## Decisions and what didn't work

- **The first browser reducer depended on arrival order.** One tick set produced revision 4 in one order and 3 in another. Two same-second prices without a sequence produced different opens. Ticks now order by timestamp, then sequence, then price, and repeated identities are ignored. The 1,000-seed test in `test/convergence.test.js` checks this. Price only breaks ties deterministically. Real trade order needs a source sequence.
- **Duplicate filtering started on the server.** We moved every ordering, duplicate, revision and backfill rule into `public/lens/core.js` so the library works with raw ticks and no relay. The relay still filters to save bandwidth.
- **Candles with missing minutes are skipped, not filled.** A missing minute can hold the peak or the trough. Hidden dip excludes those candles, and the strip hatches them. We rejected interpolation because it would invent a value.
- **A first-time user could not find the 15-minute, one-day view.** `1h` candles and `1H` of history looked alike. We labelled the rows **Interval** and **Range** and added `/?lens=dip` to open the result directly.
- **Hovering replaced the hidden-dip result mid-explanation.** X-ray now stays pinned to the dip. Strip inspection previews another candle and returns to the dip when the pointer leaves.
- **The strip shares the chart's two canvases and listeners.** A separate panel would add layout and teardown paths. Our first mobile check caught a live correction showing a badge, resizing the plot and dropping the tapped candle. The tap now anchors to a timestamp, and the detail row reserves its height.
- **Outliers stay on the price axis.** Clipping would hide a real print. A spike compresses other candles until it leaves the view. The edge test covers this.
- **Confidence counts describe delivery history.** Two streams can end with identical candles but different revision counts. We report the counts instead of hiding them.
- **Left out:** chat assistant, watchlist, extra symbols and indicators. Each would dilute the question the demo answers. We also did not attempt WebGL. Measurements in [BENCHMARKS.md](BENCHMARKS.md) show the 60 Hz misses occur outside our JavaScript callback, so a GPU renderer might help. That is untested.
- **Not verified:** a physical phone (touch used Chrome emulation) and a Flutter drawing layer. The Dart port in `dart/market_lens_core` replays the golden vectors in `test/fixtures/golden.json` and matches all 1,688 fields. See [PORTING.md](PORTING.md).

## Architecture and checks

```mermaid
flowchart TD
    Sim[Simulated history and quotes] --> Feed[Node.js relay]
    Provider[Twelve Data REST and WebSocket] -->|Optional| Feed
    Feed -->|History and live updates| Core[Browser time series core]
    Feed -->|Versioned snapshots| JSON[Chart JSON endpoint]
    Core --> View[Canvas chart and minute replay]
    View -->|Compare selected range| JSON
```

The browser and snapshot endpoint reuse the same calculations. Agreement tests whether they saw the same data, not whether the algorithm is correct. The [golden fixtures](test/fixtures/golden.json) also exercise the [Dart port](PORTING.md).

- [Core](public/lens/core.js) owns ordered history, incremental aggregation, viewport, range analysis and invertible coordinate mapping. A Flutter port can translate these pure calculations and replay the test fixtures against them.
- [Rendering](public/lens/render.js) paints a frame. Candle centers select visible bars. Subpixel candles in a single pixel column preserve the high and low. The [browser adapter](public/lens/index.js) owns gestures, animation scheduling and teardown.
- [Relay](feed.js) shares one upstream connection across clients. It keeps 5,000 minutes per symbol at most, merges REST repairs with forming bars and filters the latest 4,096 timestamp/price pairs per symbol. Identical quotes in the same second are indistinguishable without an upstream event ID.
- **Widest candle → View JSON** compares the chart with a server calculation using the same core. The `stats.widest` field selects the largest high minus low among visible candles with a later bucket in the series. Ties favor the earliest candle. Add `xray=widest` to include underlying minutes and the first observed times of both extremes when a closed candle exists.
- **Open snapshot JSON** uses the version received on the WebSocket. The single-process relay retains the most recent 120 versions per symbol in memory. Older versions return HTTP 410, including after restart. Each update copies an array of references and shares unchanged candles. The feed key stays server-side. Anyone receiving market data can inspect it in network traffic or memory.
- Request the latest data with `GET /api/chart?symbol=BTC%2FUSD&interval=900&sma=20&trace=1`. Optional `from` and `to` select bar centers in a half-open range. Supply `version` to read a particular snapshot. With `trace=1`, optional paired `riskFrom` and `riskTo` pin the measurement to minute-aligned boundaries. `lastQuoteAt` records the latest source timestamp and `receivedAt` records relay receipt in UTC seconds. Distinct prices can share a minute timestamp.
- `npm run bench` measures 50,000 records in Node. **Developer API → Run browser benchmark** measures frame intervals with 100,000 bars and times hidden-dip scans. [Browser measurements](BENCHMARKS.md) include a separate post-GC heap check for 100 loaded chart lifecycles. See the [library guide](public/lens/README.md) for raw tick identity, repair semantics and analytic confidence.
