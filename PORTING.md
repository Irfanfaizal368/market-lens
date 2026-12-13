# Porting the core

The core is framework-free ES modules. **`dart/market_lens_core` ports the calculation
layer to Dart and reproduces every golden field. No Flutter drawing layer exists yet.**
The golden vectors in `test/fixtures/golden.json` are the language-neutral replay
contract.

## State and time

- A candle is `{time, open, high, low, close, revision}`. `time` is the UTC Unix-second
  start of its bucket; bars are sorted and unique by that bucket.
- `Series` holds `bars` (base candles), `step` (base interval), `interval` (aggregation
  interval), `grouped` (aggregated candles), `clocks` (per-bucket tick-order/dedup state),
  and `revised` (base candle times corrected after closure). `data` is `bars` when
  `interval === step`, otherwise `grouped`.
- A clock has `first` and `last` ordering tuples plus a `seen` set. A `Viewport` holds
  `count`, `end`, `follow`, `span`, `limit`, and `start`; its span is `count * interval`.
- Timestamps are UTC Unix seconds. Candles occupy half-open buckets `[time, time +
  interval)`. Raw ticks are bucketed by `bucket(time, step)`, where:

  ```text
  bucket(time, step) = floor(time / step) * step
  ```

- Tick order is ascending lexicographic `[input.time, sequence, price]`; omitted
  `sequence` is `0`. Exact tick identity is the colon-joined tuple
  `input.time:sequence:price`; repeated identities are ignored.
- Every accepted tick advances that candle's `revision`. A changed price on a candle
  older than the latest candle adds its time to `revised`; an explicit `revised` input
  flag does too. Changing only the latest candle does not. The opening and closing
  prices follow the earliest and latest ordering tuples, and high/low include every
  accepted tick.

## Coordinates

`frame` uses these time mappings exactly (`right` is the plot width):

```text
x = time => right * (time - view.start) / view.span
time = pixel => view.start + pixel / right * view.span
```

`priceScale(low, high, height, precision)` returns `min`, `max`, and `ticks`, plus:

```text
y = price => height * (max - price) / (max - min)
price = y => max - y / height * (max - min)
```

`frame` passes its plot-bottom coordinate as `priceScale`'s `height`.

## Export map

| Core export | Suggested Dart equivalent |
| --- | --- |
| `clamp`, `bucket`, `lowerBound` | Top-level scalar / binary-search functions |
| `Series` | `Series` class with sorted candles and tick clock state |
| `analyze`, `replayBucket` | Pure functions over candle lists |
| `hiddenDip`, `measure`, `movingAverage` | Pure analysis functions |
| `priceScale` | Scale value object with `y(price)` and `price(y)` |
| `LIVE_FRACTION` | Constant |
| `Viewport` | `Viewport` class |
| `rangeData`, `frame` | View-model / frame-building functions |
| `render.js`: `render`, `renderBucket`, `selectionBand`, `crosshair`, `hhmm`, `stamp` | `CustomPainter` and small formatting / interaction helpers |

## Conformance

A port is conformant when it replays `test/fixtures/golden.json` ticks in the given
order and reproduces every field at all four intervals; compare floats with ≤1e-9
relative tolerance.

## Run the Dart check

```sh
cd dart/market_lens_core && dart run bin/golden_check.dart
```

Verified with Dart SDK 3.14.3 (stable): `TOTAL 1688/1688 fields match`.
