import { clamp, bucket, lowerBound, analyze, priceScale, movingAverage } from './core.js'

const up = '#2ac7a2', down = '#f36b7e', ink = '#a0adbf', grid = '#202831'
const accent = '#849fff', warning = '#f1b65e'
const fonts = 'ui-monospace, "SFMono-Regular", Consolas, monospace'
const steps = [60,120,300,600,900,1800,3600,7200,10800,21600,43200,86400,172800,604800,2592000,31536000]
const date = time => new Date(time * 1000).toISOString()
export const hhmm = time => date(time).slice(11,16)
export const stamp = time => date(time).slice(5,16).replace('T',' ')

export function frame(series, view, width, height, options) {
  const { data, interval } = series
  const right = Math.max(1, width - (options.precision + 9) * 7 - 12)
  const bottom = Math.max(1, height - 32)
  const x = time => right * (time - view.start) / view.span
  const time = pixel => view.start + pixel / right * view.span
  const start = lowerBound(data, view.start - interval / 2)
  const end = lowerBound(data, view.end - interval / 2)
  const visible = data.slice(start, end)
  const stats = analyze(visible)
  const gaps = series.gaps(view.start, view.end)
  const averages = options.averages.map(period => ({
    period, points: movingAverage(data, start, end, period, interval)
  }))
  let low = stats.low, high = stats.high
  if (!visible.length) {
    const near = data[start - 1] ?? data[start]
    low = near?.low ?? 0
    high = near?.high ?? 1
  }
  for (const { points } of averages) {
    for (const p of points) {
      low = Math.min(low, p.close)
      high = Math.max(high, p.close)
    }
  }
  const scale = priceScale(low, high, bottom, options.precision)
  return { ...scale, x, time, right, bottom, width, height, averages, stats, gaps, visible,
    from: view.start, to: view.end, interval, step: series.step, follow: view.follow,
    center: t => x(t + interval / 2), spacing: right / view.count }
}

function line(ctx, x1, y1, x2, y2, color, dash = []) {
  ctx.beginPath()
  ctx.strokeStyle = color
  ctx.setLineDash(dash)
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  ctx.setLineDash([])
}

function tag(ctx, text, x, y, color, foreground = '#080e16') {
  const width = ctx.measureText(text).width + 14
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(x, y - 11, width, 22, 4)
  ctx.fill()
  ctx.fillStyle = foreground
  ctx.fillText(text, x + 7, y)
}

function axes(ctx, f, format) {
  const raw = (f.to - f.from) / Math.max(1, f.right / 106)
  const step = steps.find(s => s >= raw) ?? Math.ceil(raw / 86400) * 86400
  for (let t = Math.ceil(f.from / step) * step; t < f.to; t += step) {
    const x = Math.round(f.x(t)) + 0.5
    if (x < 28 || x > f.right - 28) continue
    line(ctx, x, 0, x, f.bottom, grid)
    const text = t % 86400 && step < 86400 ? hhmm(t) : date(t).slice(5,10)
    ctx.fillStyle = ink
    ctx.fillText(text, x - ctx.measureText(text).width / 2, f.bottom + 17)
  }
  for (const value of f.ticks) {
    const y = Math.round(f.y(value)) + 0.5
    if (y < 9 || y > f.bottom - 9) continue
    line(ctx, 0, y, f.right, y, grid)
    ctx.fillStyle = ink
    ctx.fillText(format(value), f.right + 11, y)
  }
  line(ctx, f.right + 0.5, 0, f.right + 0.5, f.bottom, grid)
  line(ctx, 0, f.bottom + 0.5, f.right, f.bottom + 0.5, grid)
}

function path(ctx, f, points, color, area = false) {
  ctx.strokeStyle = color
  ctx.lineWidth = 1.65
  ctx.beginPath()
  let previous
  for (const p of points) {
    const x = f.center(p.time), y = f.y(p.close)
    if (previous && p.time === previous.time + f.interval) ctx.lineTo(x, y)
    else ctx.moveTo(x, y)
    previous = p
  }
  ctx.stroke()
  ctx.lineWidth = 1
  if (area && points.length > 1) {
    const fade = ctx.createLinearGradient(0, 0, 0, f.bottom)
    fade.addColorStop(0, '#678eff45')
    fade.addColorStop(1, '#678eff00')
    ctx.fillStyle = fade
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i]
      if (a.time + f.interval !== b.time) continue
      ctx.beginPath()
      ctx.moveTo(f.center(a.time), f.bottom)
      ctx.lineTo(f.center(a.time), f.y(a.close))
      ctx.lineTo(f.center(b.time), f.y(b.close))
      ctx.lineTo(f.center(b.time), f.bottom)
      ctx.fill()
    }
  }
}

function candles(ctx, f) {
  const body = Math.max(1, Math.min(46, Math.floor(f.spacing * 0.72)))
  for (let i = 0; i < f.visible.length; i++) {
    const first = f.visible[i]
    let { high, low, close } = first
    const x = Math.floor(f.center(first.time))
    // Subpixel bars in the same column retain the full observed envelope.
    while (i + 1 < f.visible.length && Math.floor(f.center(f.visible[i + 1].time)) === x) {
      const next = f.visible[++i]
      high = Math.max(high, next.high)
      low = Math.min(low, next.low)
      close = next.close
    }
    ctx.fillStyle = close >= first.open ? up : down
    ctx.fillRect(x, f.y(high), 1, Math.max(1, f.y(low) - f.y(high)))
    const a = f.y(first.open), b = f.y(close)
    ctx.fillRect(x - Math.floor(body / 2), Math.min(a, b), body, Math.max(1, Math.abs(a - b)))
  }
}

function drawTrace(ctx, f) {
  const d = f.stats.drawdown
  if (!d) return
  const x1 = f.center(d.from), x2 = f.center(d.to), y1 = f.y(d.start), y2 = f.y(d.end)
  const shade = ctx.createLinearGradient(0, y1, 0, y2)
  shade.addColorStop(0, '#b392ff12')
  shade.addColorStop(1, '#aa86ff47')
  ctx.fillStyle = shade
  ctx.fillRect(x1, y1, x2 - x1, y2 - y1)
  line(ctx, x1, y1, x2, y2, '#d7c5ff', [4, 3])
  for (const [x, y] of [[x1, y1], [x2, y2]]) {
    ctx.fillStyle = '#cfb6ff'
    ctx.beginPath()
    ctx.arc(x, y, 4, 0, Math.PI * 2)
    ctx.fill()
  }
  const label = (d.change * 100).toFixed(2) + '%  ·  ' + ((d.to - d.from) / f.interval) + ' intervals'
  tag(ctx, label, clamp((x1 + x2) / 2 - 70, 0, Math.max(0, f.right - ctx.measureText(label).width - 14)),
    clamp(y2 + 19, 13, f.bottom - 13), '#cbb5ff')
}

function drawGaps(ctx, f, inspect) {
  let lastLabel = -Infinity
  for (const gap of f.gaps) {
    const start = f.x(gap.from), end = f.x(gap.to)
    ctx.fillStyle = inspect ? '#f6b75422' : '#f6b7540b'
    ctx.fillRect(start, 0, Math.max(2, end - start), f.bottom)
    ctx.fillStyle = warning
    ctx.fillRect(Math.max(0, start), f.bottom - 3, Math.max(3, end - Math.max(0, start)), 3)
    if (!inspect) continue
    for (const x of [start, end]) line(ctx, x, 0, x, f.bottom, warning, [3, 5])
    const label = gap.missing + ' missing · ' + hhmm(gap.from)
    const x = clamp((start + end - ctx.measureText(label).width) / 2, 0, Math.max(0, f.right - ctx.measureText(label).width - 14))
    if (x > lastLabel) {
      tag(ctx, label, x, 18, warning)
      lastLabel = x + ctx.measureText(label).width + 20
    }
  }
}

export function render(ctx, f, options) {
  ctx.clearRect(0, 0, f.width, f.height)
  ctx.font = '11px ' + fonts
  ctx.textBaseline = 'middle'
  axes(ctx, f, options.format)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, f.right, f.bottom)
  ctx.clip()
  drawGaps(ctx, f, options.lens === 'gaps')
  if (options.type === 'line') path(ctx, f, f.visible, accent, true)
  else candles(ctx, f)
  f.averages.forEach(({ points }, i) => path(ctx, f, points, i ? '#ffbd74' : '#81aaff'))
  if (options.lens === 'trace') drawTrace(ctx, f)
  ctx.restore()
  const last = f.visible.at(-1)
  if (last) {
    const color = last.close >= last.open ? up : down
    const y = f.y(last.close)
    line(ctx, 0, y, f.right, y, color + 'aa', [3, 4])
    tag(ctx, options.format(last.close), f.right + 3, clamp(y, 11, f.bottom - 11), color)
  } else {
    ctx.fillStyle = ink
    ctx.fillText('No bars in view', Math.max(4, f.right / 2 - 52), f.bottom / 2)
  }
}

export function crosshair(ctx, f, cursor, format) {
  ctx.clearRect(0, 0, f.width, f.height)
  if (!cursor || cursor.x < 0 || cursor.x > f.right || cursor.y < 0 || cursor.y > f.bottom) return null
  const time = bucket(f.time(cursor.x), f.interval)
  const bar = f.visible[lowerBound(f.visible, time)]
  const x = clamp(f.center(time), 0, f.right)
  const y = cursor.y
  ctx.font = '11px ' + fonts
  ctx.textBaseline = 'middle'
  line(ctx, x, 0, x, f.bottom, '#99a8be', [4, 4])
  line(ctx, 0, y, f.right, y, '#99a8be', [4, 4])
  tag(ctx, stamp(time), clamp(x - 45, 0, Math.max(0, f.right - 90)), f.bottom + 15, '#3b485e', '#fff')
  tag(ctx, format(f.price(y)), f.right + 3, clamp(y, 11, f.bottom - 11), '#3b485e', '#fff')
  return { time, bar: bar?.time === time ? { ...bar } : null }
}
