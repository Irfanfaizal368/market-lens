import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import { createFeed, symbols } from './feed.js'
import { replay } from './replay.js'
import { Series, rangeData, hiddenDip } from './public/lens/core.js'
import library from './public/lens/package.json' with { type: 'json' }

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.ts': 'text/plain' }
const files = new Map()
const archive = library.name + '-' + library.version + '.tgz'
const bundle = await readFile(new URL(archive, import.meta.url)).catch(error => {
  if (error.code !== 'ENOENT') throw error
  console.warn('Run npm run build to enable the library download.')
})
for (const path of ['/index.html', '/style.css', '/inter.woff2', '/OFL.txt', '/mark.svg',
  '/app.js', '/stream.js', '/bench.html', '/lab.html', '/lab.js', '/embed.html', '/embed.js',
  '/lens/index.js', '/lens/core.js', '/lens/render.js', '/lens/index.d.ts']) {
  files.set(path, await readFile(new URL('./public' + path, import.meta.url)))
}

const wsServer = new WebSocketServer({ noServer: true, maxPayload: 1024 })
const key = process.env.TWELVE_DATA_API_KEY?.trim()
const feed = createFeed(key, (symbol, message) => {
  const data = JSON.stringify(message)
  for (const client of wsServer.clients) {
    if (client.symbol !== symbol || client.readyState !== WebSocket.OPEN) continue
    if (client.bufferedAmount > 2e6) client.terminate()
    else client.send(data)
  }
})

function range(params, res) {
  const symbol = params.get('symbol') ?? symbols[0]
  const interval = Number(params.get('interval') ?? 60)
  const sma = Number(params.get('sma') ?? 0)
  const from = Number(params.get('from') ?? 0)
  const to = Number(params.get('to') ?? Date.now() / 1000 + 3600)
  const trace = params.get('trace') === '1'
  let selection = trace ? null : undefined
  if (params.has('riskFrom') || params.has('riskTo')) {
    const start = Number(params.get('riskFrom'))
    const end = Number(params.get('riskTo'))
    if (!trace || !params.get('riskFrom') || !params.get('riskTo') ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end > 8640000000000 || start >= end || start % 60 || end % 60) {
      res.writeHead(400).end('Invalid measurement range')
      return
    }
    selection = { from: start, to: end }
  }
  if (!symbols.includes(symbol) || ![60, 300, 900, 3600].includes(interval) || ![0, 20].includes(sma) ||
      !Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    res.writeHead(400).end('Invalid market, interval or range')
    return
  }
  const snapshot = feed.snapshot(symbol, params.get('version'))
  if (!snapshot) {
    res.writeHead(410, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: 'View expired. Open Developer API again to capture a new view.' }))
    return
  }
  const { bars, simulated, status, version, capturedAt, lastQuoteAt, receivedAt } = snapshot
  const store = new Series()
  store.setHistory(bars)
  store.setInterval(interval)
  const { visible, stats, gaps, averages, risk } = rangeData(store, from, to, sma ? [sma] : [], selection)
  const mode = params.get('xray')
  const dip = mode === 'dip' ? hiddenDip(store, visible) : null
  const target = mode === 'widest' ? stats.widest : dip
  const xray = target ? store.inspectBucket(target.time) : undefined
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ symbol, interval, from, to, version, capturedAt, simulated, status,
    lastQuoteAt, receivedAt, stats, gaps, risk, dip, xray, averages, bars: visible }))
}

const server = createServer((req, res) => {
  const url = URL.parse(req.url, 'http://localhost')
  if (!url) return res.writeHead(400).end()
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  if (path === '/health') return res.end('ok')
  if (path === '/market-lens.tgz' && bundle) {
    res.writeHead(200, { 'Content-Type': 'application/gzip', 'Cache-Control': 'no-cache',
      'Content-Disposition': 'attachment; filename="' + archive + '"' })
    return res.end(bundle)
  }
  if (path === '/api/chart') return range(url.searchParams, res)
  if (!files.has(path)) return res.writeHead(404).end()
  if (path.startsWith('/lens/')) res.setHeader('Access-Control-Allow-Origin', '*')
  res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control': 'no-cache' })
  res.end(files.get(path))
})
server.on('upgrade', (req, socket, head) => {
  const url = URL.parse(req.url, 'http://localhost')
  if (!url) return socket.destroy()
  const symbol = url.searchParams.get('symbol')
  const lab = url.pathname === '/lab-feed'
  if (!lab && (url.pathname !== '/feed' || !symbols.includes(symbol))) return socket.destroy()
  wsServer.handleUpgrade(req, socket, head, client => {
    client.alive = true
    client.on('pong', () => { client.alive = true })
    client.on('error', () => client.terminate())
    if (lab) return replay(client, url.searchParams.has('resume'))
    client.symbol = symbol
    client.send(JSON.stringify(feed.snapshot(symbol)))
  })
})
const pulse = setInterval(() => {
  for (const client of wsServer.clients) {
    if (!client.alive) {
      client.terminate()
      continue
    }
    client.alive = false
    client.ping()
    client.send('{"type":"ping"}')
  }
}, 15000)
server.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('MarketLens ready:', key ? 'Twelve Data' : 'simulation'))
function shutdown() {
  clearInterval(pulse)
  feed.close()
  for (const client of wsServer.clients) client.terminate()
  wsServer.close()
  server.close()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
