export interface Candle {
  /** Start of bucket in UTC Unix seconds */
  time: number
  open: number
  high: number
  low: number
  close: number
  revision?: number
}
export interface Tick { time: number; price: number; sequence?: number }
interface Confidence { revisedMinutes: number; gapMinutes: number; provisionalLast: boolean }
export interface Drawdown { change: number; from: number; to: number; start: number; end: number; confidence: Confidence }
export interface Selection { from: number; to: number }
export interface Measurement {
  from: number
  to: number
  first: number
  last: number
  step: number
  observed: number
  missing: number
  provisional: boolean
  change: number | null
  drawdown: Drawdown | null
  grouped: Drawdown | null
  hidden: number
  recoveredAt: number | null
}
export interface View {
  from: number
  to: number
  interval: number
  follow: boolean
  /** True when all retained candles are visible. */
  fullHistory: boolean
  stats: {
    count: number
    high: number | null
    low: number | null
    change: number | null
    drawdown: Drawdown | null
    widest: null | { time: number; high: number; low: number; spread: number; confidence: Confidence }
  }
  gaps: { from: number; to: number; missing: number }[]
  risk: Measurement | null
  /** Deepest base close decline in a complete rising candle when the dip lens is active. */
  dip: { time: number; high: number; low: number; change: number; drawdown: Drawdown; confidence: Confidence } | null
  selection: Selection | null
}
export interface Config {
  baseInterval?: number
  capacity?: number
  visibleBars?: number
  precision?: number
  autoSize?: boolean
  label?: string
  onView?: (view: View) => void
  onSelect?: (selection: Selection | null) => void
  onOverview?: (points: { time: number; close: number; spread: number }[]) => void
  onInspect?: (bar: Candle | null, time: number | null,
    strip?: { time: number; points: number | null; provisional: boolean }) => void
}
export interface Chart {
  setHistory(history: Candle[], options?: { preserveView?: boolean }): void
  setSeries(options: { type?: 'candles' | 'line'; averages?: number[]; lens?: 'trace' | 'gaps' | 'widest' | 'dip' | null }): void
  push(input: Tick | Candle): boolean
  /** Compare base and grouped closes on the step-aligned range [from, to). */
  measure(from: number, to: number): Measurement | null
  setSelecting(enabled: boolean): void
  clearSelection(): void
  inspectBucket(time: number): {
    from: number; to: number; step: number; bars: Candle[]; stats: View['stats']
    highTime: number | null; lowTime: number | null
  }
  setTimeframe(seconds: number): void
  setRange(from: number, to: number): void
  pan(fraction: number): void
  zoom(factor: number, anchor?: number): void
  follow(count?: number): void
  resize(width?: number, height?: number): void
  inspect(): View & { bars: Candle[]; averages: { period: number; points: { time: number; close: number }[] }[] }
  destroy(): void
}
export function createChart(container: HTMLElement, config?: Config): Chart
