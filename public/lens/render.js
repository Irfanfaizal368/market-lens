import { clamp, bucket, lowerBound } from './core.js'

const up = '#2ac7a2', down = '#f36b7e', ink = '#a0adbf', grid = '#202831'
const accent = '#849fff', warning = '#f1b65e'
const fonts = 'ui-monospace, "SFMono-Regular", Consolas, monospace'
const steps = [60,120,300,600,900,1800,3600,7200,10800,21600,43200,86400,172800,604800,2592000,31536000]
const date = time => new Date(time * 1000).toISOString()
export const hhmm = time => date(time).slice(11,16)
export const stamp = time => date(time).slice(5,16).replace('T',' ')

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

function axes(ctx, f, format, lastY) {
  const raw = (f.to - f.from) / Math.max(1, f.right / 106)
  const step = steps.find(s => s >= raw) ?? Math.ceil(raw / 86400) * 86400
  for (let t = Math.ceil(f.from / step) * step; t < f.to; t += step) {
    const x = Math.round(f.x(t)) + 0.5
    if (x < 28 || x > f.right - 28) continue
    line(ctx, x, 0, x, f.bottom, grid)
    const text = t % 86400 && step < 86400 ? hhmm(t) : date(t).slice(5,10)
    ctx.fillStyle = ink
    ctx.fillText(text, x - ctx.measureText(text).width / 2, f.axisTop + 17)
  }
  for (const value of f.ticks) {
    const y = Math.round(f.y(value)) + 0.5
    if (y < 9 || y > f.bottom - 9) continue
    line(ctx, 0, y, f.right, y, grid)
    if (lastY == null || Math.abs(y - lastY) >= 20) {
      ctx.fillStyle = ink
      ctx.fillText(format(value), f.right + 11, y)
    }
  }
  line(ctx, f.right + 0.5, 0, f.right + 0.5, f.bottom, grid)
  line(ctx, 0, f.bottom + 0.5, f.right, f.bottom + 0.5, grid)
}

function path(ctx, f, points, color, area = false) {
  ctx.strokeStyle = color
  ctx.lineWidth = 1.65
  ctx.beginPath()
  if (area) {
    const fade = ctx.createLinearGradient(0, 0, 0, f.bottom)
    fade.addColorStop(0, '#678eff45')
    fade.addColorStop(1, '#678eff00')
    ctx.fillStyle = fade
  }
  for (let i = 0; i < points.length; i++) {
    const first = points[i]
    ctx.beginPath()
    ctx.moveTo(f.center(first.time), f.y(first.close))
    while (points[i + 1]?.time === points[i].time + f.interval) {
      const next = points[++i]
      ctx.lineTo(f.center(next.time), f.y(next.close))
    }
    if (first === points[i]) {
      ctx.lineTo(f.center(first.time) + 1, f.y(first.close))
    }
    ctx.stroke()
    if (area) {
      ctx.lineTo(f.center(points[i].time), f.bottom)
      ctx.lineTo(f.center(first.time), f.bottom)
      ctx.fill()
    }
  }
  ctx.lineWidth = 1
}

function bodyWidth(spacing) {
  return Math.max(1, Math.min(46, Math.floor(spacing * 0.72)))
}

function candles(ctx, f) {
  const body = bodyWidth(f.spacing)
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

export function renderBucket(canvas, detail, { replay, strip } = {}) {
  const { clientWidth, clientHeight: height } = canvas
  if (!clientWidth || !height) return
  if (canvas.width !== clientWidth * 2 || canvas.height !== height * 2) {
    canvas.width = clientWidth * 2
    canvas.height = height * 2
  }
  const ctx = canvas.getContext('2d')
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, clientWidth, height)
  if (!detail?.bars.length) return
  const { stats, from, to, step } = detail
  // Keep the full bucket scale fixed as the observed minutes are revealed.
  const bars = replay?.bars ?? detail.bars
  const dip = strip?.points > 0 ? stats.drawdown : replay?.drawdown
  const width = replay ? Math.max(1, clientWidth - 50) : clientWidth
  const spacing = width * step / (to - from)
  const center = time => spacing * ((time - from) / step + 0.5)
  const y = value => stats.high === stats.low ? height / 2
    : 9 + (height - 18) * (stats.high - value) / (stats.high - stats.low)
  line(ctx, 0, y(bars[0].open), clientWidth, y(bars[0].open), '#43516a', [3, 4])
  if (replay) {
    const centerX = width + 27
    line(ctx, width + 4, 0, width + 4, height, '#354053')
    candles(ctx, { visible: [replay.candle], center: () => centerX, spacing: 24, y })
    if (bars.length < detail.bars.length) {
      const edge = spacing * bars.length
      line(ctx, edge, 0, edge, height, '#9db3fd', [2, 3])
    }
  }
  if (dip) {
    ctx.fillStyle = '#f36b7e1f'
    ctx.fillRect(center(dip.from) - spacing / 2, 0, center(dip.to) - center(dip.from) + spacing, height)
  }
  for (let i = 1; i < bars.length; i++) {
    const gapStart = bars[i - 1].time + step
    if (bars[i].time === gapStart) continue
    ctx.fillStyle = '#f6b7542a'
    ctx.fillRect(center(gapStart) - spacing / 2, 0, center(bars[i].time) - center(gapStart), height)
  }
  candles(ctx, { visible: bars, center, spacing, y })
  if ((replay || strip) && !dip) return
  const points = dip ? [[dip.from, dip.start, up], [dip.to, dip.end, down]]
    : [[detail.highTime, stats.high, up], [detail.lowTime, stats.low, down]]
  if (dip) line(ctx, center(dip.from), y(dip.start), center(dip.to), y(dip.end), '#ff96a4', [3, 3])
  for (const [time, value, color] of points) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(center(time), y(value), 3.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#10151e'
    ctx.stroke()
  }
}

function highlightCandle(ctx, f, bar, format) {
  if (!bar) return
  const x = f.center(bar.time)
  const high = f.y(bar.high), low = f.y(bar.low)
  const halfWidth = Math.min(28, Math.max(7, f.spacing / 2))
  ctx.fillStyle = bar.drawdown ? '#ff9eaa24' : '#82c9ff1e'
  ctx.fillRect(x - halfWidth, 0, halfWidth * 2, f.bottom)
  const tint = bar.drawdown ? '#ff9eaa' : '#89d6ff'
  const value = bar.drawdown ? 'Dip ' + (bar.drawdown.change * 100).toFixed(2) + '%' : 'Δ ' + format(bar.spread)
  const label = hhmm(bar.time) + ' · ' + value
  const w = ctx.measureText(label).width + 14
  const left = clamp(x - w / 2, 0, Math.max(0, f.right - w))
  const above = high > 39 || f.bottom - low < 39
  const y = above ? Math.max(12, high - 24) : low + 24
  line(ctx, x, y, x, above ? high : low, tint, [2, 3])
  for (const level of [high, low]) {
    line(ctx, x - halfWidth, level, x + halfWidth, level, tint)
    ctx.fillStyle = tint
    ctx.beginPath()
    ctx.arc(x, level, 3, 0, Math.PI * 2)
    ctx.fill()
  }
  tag(ctx, label, left, y, tint)
}

export function selectionBand(ctx, f, selection) {
  const left = clamp(f.x(selection.from), 0, f.right)
  const right = clamp(f.x(selection.to), 0, f.right)
  if (right <= left) return
  ctx.fillStyle = '#ae88ff19'
  ctx.fillRect(left, 0, right - left, f.bottom)
  for (const x of [left, right]) {
    line(ctx, x, 0, x, f.bottom, '#c6acff', [4, 4])
    ctx.fillStyle = '#c6acff'
    ctx.fillRect(x - 1.5, f.bottom / 2 - 9, 3, 18)
  }
}

function drawTrace(ctx, f) {
  const d = f.risk?.drawdown
  if (!d) return
  const center = t => f.x(t + f.step / 2)
  const x1 = center(d.from), x2 = center(d.to), y1 = f.y(d.start), y2 = f.y(d.end)
  const finish = center(f.risk.recoveredAt ?? f.risk.last)
  if (finish < 0 || x1 > f.right) return
  const shade = ctx.createLinearGradient(0, y1, 0, y2)
  shade.addColorStop(0, '#b392ff12')
  shade.addColorStop(1, '#aa86ff47')
  ctx.fillStyle = shade
  ctx.fillRect(x1, y1, x2 - x1, y2 - y1)
  line(ctx, x1, y1, finish, y1, '#c7aaff', [4, 4])
  // Trace actual close observations and break at every missing base bar.
  path(ctx, { center, y: f.y, interval: f.step }, f.riskPath, '#d4bdff')
  const markers = [[x1, y1, '#cfb6ff'], [x2, y2, '#cfb6ff']]
  const recovery = f.riskPath.at(-1)
  if (recovery && recovery.time === f.risk.recoveredAt) {
    markers.push([finish, f.y(recovery.close), up])
  }
  for (const [x, y, color] of markers) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(x, y, 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#171529'
    ctx.stroke()
  }
  if (x2 < 0 || x2 > f.right) return
  const label = (d.change * 100).toFixed(2) + '%  ·  ' + hhmm(d.to)
  tag(ctx, label, clamp(x2 - 55, 0, Math.max(0, f.right - ctx.measureText(label).width - 14)),
    clamp(y2 + 19, 13, f.bottom - 13), '#cbb5ff')
}

function drawGaps(ctx, f, inspect) {
  for (const gap of f.gaps) {
    const start = f.x(gap.from), end = f.x(gap.to)
    ctx.fillStyle = inspect ? '#f6b75422' : '#f6b7540b'
    ctx.fillRect(start, 0, Math.max(2, end - start), f.bottom)
    ctx.fillStyle = warning
    ctx.fillRect(Math.max(0, start), f.bottom - 3, Math.max(3, end - Math.max(0, start)), 3)
    if (!inspect) continue
    for (const x of [start, end]) line(ctx, x, 0, x, f.bottom, warning, [3, 5])
  }
}

function gapLabels(ctx, f) {
  let lastLabel = -Infinity
  for (const gap of f.gaps) {
    const start = f.x(gap.from), end = f.x(gap.to)
    const label = gap.missing + ' missing · ' + hhmm(gap.from)
    const x = clamp((start + end - ctx.measureText(label).width) / 2, 0, Math.max(0, f.right - ctx.measureText(label).width - 14))
    if (x > lastLabel) {
      tag(ctx, label, x, 18, warning)
      lastLabel = x + ctx.measureText(label).width + 20
    }
  }
}

function drawStrip(ctx, f) {
  const width = bodyWidth(f.spacing)
  const base = f.axisTop - 3
  const height = base - f.bottom - 4
  if (height <= 0) return
  let max = null
  for (const item of f.strip) {
    if (item.points !== null) max = Math.max(max ?? 0, item.points)
  }
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, f.bottom, f.right, f.axisTop - f.bottom)
  ctx.clip()
  ctx.fillStyle = '#171929'
  ctx.fillRect(0, f.bottom + 1, f.right, f.axisTop - f.bottom - 1)
  for (const item of f.strip) {
    const left = Math.floor(f.center(item.time)) - Math.floor(width / 2)
    if (item.points === null) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(left, base - height, width, height)
      ctx.clip()
      ctx.fillStyle = '#f1b65e26'
      ctx.fillRect(left, base - height, width, height)
      for (let x = left - height; x < left + width; x += 5) {
        line(ctx, x, base, x + height, base - height, warning)
      }
      ctx.restore()
      continue
    }
    const size = item.points ? Math.max(1, height * item.points / max) : 1
    ctx.fillStyle = item.points === 0 ? '#565978' : item.provisional ? '#869eff' : '#ba9aff'
    ctx.fillRect(left, base - size, width, size)
  }
  ctx.restore()
  ctx.fillStyle = '#c9b4fd'
  ctx.fillText('Hidden drop', f.right + 7, f.bottom + 10)
  ctx.fillStyle = ink
  ctx.fillText(max === null ? 'Gaps' : '≤ ' + max.toFixed(2) + ' pp', f.right + 7, f.bottom + 23)
}

export function render(ctx, f, options) {
  ctx.clearRect(0, 0, f.width, f.height)
  ctx.font = '11px ' + fonts
  ctx.textBaseline = 'middle'
  const last = f.visible.at(-1)
  const lastY = last && clamp(f.y(last.close), 11, f.bottom - 11)
  axes(ctx, f, options.format, lastY)
  if (f.strip.length) drawStrip(ctx, f)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, f.right, f.bottom)
  ctx.clip()
  if (f.selection) selectionBand(ctx, f, f.selection)
  drawGaps(ctx, f, options.lens === 'gaps')
  if (options.type === 'line') path(ctx, f, f.visible, accent, true)
  else candles(ctx, f)
  f.averages.forEach(({ points }, i) => path(ctx, f, points, i ? '#ffbd74' : '#81aaff'))
  if (options.lens === 'trace') drawTrace(ctx, f)
  if (options.lens === 'widest') highlightCandle(ctx, f, f.stats.widest, options.format)
  if (options.lens === 'dip') highlightCandle(ctx, f, f.dip, options.format)
  if (options.lens === 'gaps') gapLabels(ctx, f)
  ctx.restore()
  if (last) {
    const color = last.close >= last.open ? up : down
    const y = f.y(last.close)
    line(ctx, 0, y, f.right, y, color + 'aa', [3, 4])
    tag(ctx, options.format(last.close), f.right + 3, lastY, color)
  } else {
    ctx.fillStyle = ink
    ctx.fillText('No bars in view', Math.max(4, f.right / 2 - 52), f.bottom / 2)
  }
}

export function crosshair(ctx, f, cursor, format) {
  ctx.clearRect(0, 0, f.width, f.height)
  if (!cursor) return null
  const pinned = cursor.stripTime != null
  if (!pinned && (cursor.x < 0 || cursor.x > f.right || cursor.y < 0 || cursor.y > f.axisTop)) return null
  const time = cursor.stripTime ?? bucket(f.time(cursor.x), f.interval)
  const index = lowerBound(f.visible, time)
  const bar = f.visible[index]
  const overStrip = pinned || cursor.y > f.bottom
  const strip = overStrip ? f.strip[index] : null
  if (overStrip && strip?.time !== time) return null
  const x = clamp(f.center(time), 0, f.right)
  const y = cursor.y
  ctx.font = '11px ' + fonts
  ctx.textBaseline = 'middle'
  line(ctx, x, 0, x, f.axisTop, '#99a8be', [4, 4])
  tag(ctx, stamp(time), clamp(x - 45, 0, Math.max(0, f.right - 90)), f.axisTop + 15, '#3b485e', '#fff')
  if (strip) {
    const width = bodyWidth(f.spacing)
    ctx.fillStyle = '#dac6ff42'
    ctx.fillRect(x - width / 2, f.bottom, width, f.axisTop - f.bottom)
    const value = strip.points === null ? 'Gap' : strip.points.toFixed(2) + ' pp'
    ctx.fillStyle = '#10151e'
    ctx.fillRect(f.right, f.bottom, f.width - f.right, f.axisTop - f.bottom)
    tag(ctx, value, f.right + 3, f.bottom + 16, strip.points === null ? warning : '#d4bfff')
    return { time, bar: { ...bar }, strip: { ...strip } }
  }
  line(ctx, 0, y, f.right, y, '#99a8be', [4, 4])
  tag(ctx, format(f.price(y)), f.right + 3, clamp(y, 11, f.bottom - 11), '#3b485e', '#fff')
  return { time, bar: bar?.time === time ? { ...bar } : null }
}
