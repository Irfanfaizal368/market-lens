# MarketLens browser measurements

One local run in Chrome 156.0.8078.47 on an Ubuntu 22.04.5 LTS x86-64 KVM guest. The VM exposed 8 Intel Xeon vCPUs, 33,655,373,824 bytes of memory and no attached GPU. The visible tab had a 1440 × 1000 CSS pixel viewport, a 1100 × 450 chart and device pixel ratio 1. The harness used Node 22.24.0 and Playwright Core 1.55.0.

| Workload | p50 | p95 |
| --- | ---: | ---: |
| Frame interval, 100,000 stored one-minute candles, 180 visible | 16.900 ms | 28.500 ms |
| Update plus Canvas animation callback | 0.400 ms | 0.900 ms |
| Hidden-dip scan, 96 visible 15-minute candles, per-scan batch means | 0.012 ms | 0.015 ms |

Loading the 100,000 synthetic candles took 23.1 ms. The harness explicitly sets capacity to 100,000. It applies one raw tick and pans back 1.2% of the viewport per frame, with candles, SMA 20 and Drawdown Trace enabled. After 30 warm-up frames, it records 300 frames and reports nearest-rank percentiles.

Frame interval measures elapsed time between consecutive animation callback completions. It includes browser scheduling, tab load and refresh timing. The second row adds synchronous tick and pan time to the time around the chart's animation callback. It excludes the wait for the next frame and asynchronous display work. The measured p95 frame interval exceeded the 16.67 ms budget for 60 Hz.

The scan uses the last 96 grouped candles from the same generated history. It skips the forming bucket and checks complete rising candles. Each batch times 100 calls to `hiddenDip` with the visible slice already selected. After 10 warm-up batches the harness records 100 batch means, each in milliseconds per scan. Batching reduces clock quantization. These percentiles describe batch means. They exclude aggregation, drawing and network time.

## Heap after 100 loaded charts

| Chrome DevTools Protocol measurement | JS heap used |
| --- | ---: |
| After 5 warm-up cycles and garbage collection | 5,819,160 bytes |
| After 100 more create/destroy cycles and garbage collection | 5,917,420 bytes |
| Change | +98,260 bytes |

Each cycle mounts a chart, loads a shared 100,000-bar fixture, pushes a tick, waits for a paint, queues a pan and destroys the chart. The fixture remains reachable at both readings. Chrome runs `HeapProfiler.collectGarbage` before each `Runtime.getHeapUsage` reading. The measured loop produced 100 view callbacks, zero callbacks after destruction and zero children left in the container after two more animation frames. The separate benchmark page also checks 100 immediate mount/destroy cycles.

The heap delta covers the page's JavaScript heap, including harness and browser runtime allocations. Native Canvas and process memory are outside this measurement. One run cannot establish long-term leak freedom.

## Reproduce

1. With Node 22 or later, run `npm ci` and `npm start`. The benchmark generates its data locally.
2. Open `/bench.html` in a foreground Chrome tab for the timing measurements.
3. For the timing and loaded heap checks together, use a Chrome test instance with local DevTools access. From the repository root run the following in a separate terminal. The optional automation dependency stays outside the chart package.

```sh
npm install --no-save --package-lock=false playwright-core@1.55.0
CDP_URL=http://localhost:9222 node scripts/measure.mjs http://localhost:3000
```

Adjust the Chrome debugging port and local app URL to match the machine. The script opens and closes its own tab. Repeated runs will vary.

## Correctness checks

Run `npm test` or isolate the property test with `node --test --test-reporter=spec test/convergence.test.js`. The property test reorders one 750-tick fixture, delays deliveries and replays duplicates with seeds 1 through 1,000. For each seed it compares all candle fields, including revision, at 60, 300, 900 and 3,600 seconds against a chronological build. It prints every failing seed. The measured run passed all 1,000 seeds. The reference uses the same reducer, so this checks order independence on this fixture. The edge tests separately assert numeric examples.

The Y-axis keeps the previous scale for intrabar updates inside its 4% margins. Otherwise it includes visible extremes and moving averages, adding the largest of 12% of the span, 0.005% of the absolute high or three minimum price increments to each side. A visible outlier can compress the other candles. In the edge fixture the upper bound went from 103.36 to 1,119,988 with a price of 1,000,000, then back to 103.36 after panning away.
