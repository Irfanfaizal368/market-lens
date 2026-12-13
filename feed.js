import WebSocket from 'ws'
import { bucket, lowerBound, Series } from './public/lens/core.js'

const now = () => Math.floor(Date.now() / 1000)
const capacity = 5000
export const symbols = ['BTC/USD', 'ETH/USD']

function simulation(symbol) {
  const bitcoin = symbol === 'BTC/USD'
  let seed = bitcoin ? 4782 : 89410
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const unit = bitcoin ? 35 : 1.8
  let close = bitcoin ? 84710 : 3152
  const bars = []
  const end = bucket(now(), 60)
  let drift = 0
  for (let i = capacity - 1; i >= 0; i--) {
    if ([1701, 1700, 260, 73, 72, 27].includes(i)) continue
    if (i % 9 === 0) drift = random() - 0.46
    const open = close
    close += (random() + random() - 1 + drift) * unit * 1.9
    const high = Math.max(open, close) + random() * unit * 0.86
    const low = Math.min(open, close) - random() * unit * 0.86
    bars.push({ time: end - i * 60, open, high, low, close })
  }
  return { bars, next: () => (close += (random() - 0.5) * unit * 0.6) }
}

export function parseHistory(payload) {
  if (!Array.isArray(payload.values) || !payload.values.length) throw new Error('History unavailable')
  return payload.values.map(bar => ({
    time: Date.parse(bar.datetime.replace(' ', 'T') + 'Z') / 1000,
    open: Number(bar.open), high: Number(bar.high), low: Number(bar.low), close: Number(bar.close)
  }))
}

async function history(key, symbol) {
  const url = new URL('https://api.twelvedata.com/time_series')
  url.search = new URLSearchParams({ symbol, interval: '1min', timezone: 'UTC', outputsize: capacity, order: 'asc' })
  const response = await fetch(url, {
    headers: { Authorization: 'apikey ' + key },
    signal: AbortSignal.timeout(12000)
  })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return parseHistory(await response.json())
}

export function createFeed(key, publish) {
  const feeds = new Map()
  let socket, retry, refresh, heartbeat, failures = 0, closed = false, generation = 0
  for (const symbol of symbols) {
    const store = new Series(60, capacity)
    const demo = key ? null : simulation(symbol)
    if (demo) store.setHistory(demo.bars)
    feeds.set(symbol, {
      store, demo, seen: new Set(), latest: 0, sequence: 0, lastReceived: 0,
      status: key ? 'Loading feed' : 'Simulation'
    })
  }

  function snapshot(symbol) {
    const feed = feeds.get(symbol)
    return { type: 'history', bars: feed.store.bars, status: feed.status, simulated: Boolean(feed.demo) }
  }

  function setStatus(symbol, status) {
    const feed = feeds.get(symbol)
    if (feed.status === status) return
    feed.status = status
    publish(symbol, { type: 'status', status })
  }

  function tick(symbol, time, price) {
    const feed = feeds.get(symbol)
    if (!feed || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(time) || time > now() + 60) return
    const id = time + ':' + price
    if (feed.seen.has(id)) return
    feed.seen.add(id)
    if (feed.seen.size > 4096) feed.seen.delete(feed.seen.values().next().value)
    feed.latest = Math.max(feed.latest, time)
    feed.lastReceived = now()
    if (!feed.demo) setStatus(symbol, feed.latest < now() - 30 ? 'Delayed' : 'Live')
    if (feed.store.push({ time, price, sequence: ++feed.sequence })) {
      const bars = feed.store.bars
      const bar = bars[lowerBound(bars, bucket(time, 60))]
      publish(symbol, { type: 'bar', bar, status: feed.status })
    }
  }

  // Fetch on each upstream connection and periodically repair holes. Keep newer
  // stream bars that arrived during the request, including the forming candle.
  async function reconcile(symbol, epoch) {
    const feed = feeds.get(symbol)
    const cutoff = bucket(now(), 60)
    try {
      const fresh = await history(key, symbol)
      if (epoch !== generation || closed) return
      const merged = new Map(feed.store.bars.map(bar => [bar.time, bar]))
      for (const bar of fresh) {
        const streaming = merged.get(bar.time)
        if (streaming && bar.time >= cutoff) {
          bar.high = Math.max(bar.high, streaming.high)
          bar.low = Math.min(bar.low, streaming.low)
          bar.close = streaming.close
        }
        merged.set(bar.time, bar)
      }
      feed.store.setHistory(merged.values())
      if (feed.status === 'Loading feed') setStatus(symbol, 'Awaiting ticks')
      publish(symbol, snapshot(symbol))
    } catch {
      if (epoch !== generation || closed) return
      console.warn('History unavailable for', symbol)
      if (!feed.store.bars.length) setStatus(symbol, 'Feed error')
    }
  }

  function connect() {
    const epoch = ++generation
    let lastPacket = now()
    const ws = new WebSocket('wss://ws.twelvedata.com/v1/quotes/price?apikey=' + encodeURIComponent(key), {
      handshakeTimeout: 10000, maxPayload: 1024 * 1024
    })
    socket = ws
    const reload = () => symbols.forEach(symbol => reconcile(symbol, epoch))
    reload()
    refresh = setInterval(reload, 180000)
    ws.on('open', () => {
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }))
      heartbeat = setInterval(() => {
        if (now() - lastPacket > 40) return ws.terminate()
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'heartbeat' }))
        for (const [symbol, feed] of feeds) {
          if (feed.status === 'Live' && now() - feed.lastReceived > 30) setStatus(symbol, 'Stale')
        }
      }, 10000)
    })
    ws.on('message', data => {
      lastPacket = now()
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.event === 'price') {
        failures = 0
        tick(msg.symbol, Number(msg.timestamp), Number(msg.price))
      }
      if (msg.event === 'subscribe-status') {
        for (const symbol of symbols) {
          if (msg.status === 'error' || msg.fails?.some(entry => entry.symbol === symbol)) setStatus(symbol, 'Feed error')
        }
      }
    })
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearInterval(heartbeat)
      clearInterval(refresh)
      if (closed) return
      for (const symbol of symbols) setStatus(symbol, 'Reconnecting')
      retry = setTimeout(connect, Math.min(60000, 2000 * 2 ** failures++) + Math.random() * 800)
    })
  }

  if (key) connect()
  else heartbeat = setInterval(() => {
    for (const [symbol, feed] of feeds) tick(symbol, now(), feed.demo.next())
  }, 1000)

  return {
    snapshot,
    close() {
      closed = true
      clearInterval(heartbeat)
      clearInterval(refresh)
      clearTimeout(retry)
      socket?.terminate()
    }
  }
}
