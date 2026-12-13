import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createFeed } from '../feed.js'
import { Series, measure } from '../public/lens/core.js'

function mockSockets() {
  const sockets = []
  class Socket extends EventEmitter {
    constructor() {
      super()
      sockets.push(this)
    }
    send(data) { this.sent = JSON.parse(data) }
    terminate() { this.emit('close') }
  }
  return { Socket, sockets }
}

test('relay recovers after a disconnect, repairs missing history and deduplicates replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { Socket, sockets } = mockSockets()
  const now = Math.floor(Date.now() / 60000) * 60
  const item = time => ({ time, open: 9, high: 10, low: 7, close: 8 })
  const load = async () => sockets.length === 1
    ? [item(now - 120), item(now)]
    : [item(now - 120), item(now - 60), item(now)]
  const events = []
  const relay = createFeed('fixture', (_, message) => events.push(message), { Socket, load })
  const symbol = 'BTC/USD'
  const packet = JSON.stringify({ event: 'price', symbol, timestamp: now + 1, price: 17 })
  sockets[0].emit('open')
  sockets[0].emit('message', packet)
  await Promise.resolve()
  assert.equal(sockets[0].sent.action, 'subscribe')
  assert.equal(relay.snapshot(symbol).bars.length, 2)
  assert.equal(relay.snapshot(symbol).bars.at(-1).high, 17)
  sockets[0].terminate()
  assert.equal(relay.snapshot(symbol).status, 'Reconnecting')
  t.mock.timers.tick(3000)
  sockets[1].emit('open')
  await Promise.resolve()
  sockets[1].emit('message', packet)
  assert.equal(relay.snapshot(symbol).bars.length, 3)
  assert.equal(relay.snapshot(symbol).bars.at(-1).close, 17)
  assert.equal(events.filter(e => e.type === 'bar').length, 1)
  relay.close()
  t.mock.timers.tick(90000)
  assert.equal(sockets.length, 2)
})

test('confidence survives JSON snapshots and late updates without mutating older versions', async t => {
  const minute = 1800000000
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: (minute + 20) * 1000 })
  const { Socket, sockets } = mockSockets()
  const client = new Series()
  const symbol = 'BTC/USD'
  const relay = createFeed('fixture', (_, message) => {
    if (message.type === 'bar') client.push(JSON.parse(JSON.stringify(message.bar)))
  }, { Socket, load: async () => [] })
  t.after(() => relay.close())
  sockets[0].emit('open')
  await Promise.resolve()
  const send = (timestamp, price) => sockets[0].emit('message', JSON.stringify({ event: 'price', symbol, timestamp, price }))
  send(minute - 120, 10)
  send(minute - 60, 8)
  send(minute, 9)
  const old = relay.snapshot(symbol)
  send(minute - 59, 4)
  const read = series => measure(series, minute - 120, minute + 60).drawdown.confidence
  const restored = new Series()
  restored.setHistory(JSON.parse(JSON.stringify(relay.snapshot(symbol).bars)))
  assert.deepEqual(read(restored), { revisedMinutes: 1, gapMinutes: 0, provisionalLast: true })
  assert.deepEqual(read(client), read(restored))
  restored.setHistory(old.bars)
  assert.equal(read(restored).revisedMinutes, 0)
})

test('minute-stamped price changes remain live while old, replayed or silent quotes do not', async t => {
  const minute = 1800000000
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: (minute + 20) * 1000 })
  const { Socket, sockets } = mockSockets()
  const relay = createFeed('fixture', () => {}, { Socket, load: async () => [] })
  const [socket] = sockets
  t.after(() => relay.close())
  const symbol = 'BTC/USD'
  const send = (timestamp, price) => socket.emit('message', JSON.stringify({ event: 'price', symbol, timestamp, price }))
  const current = () => relay.snapshot(symbol)
  socket.emit('open')
  await Promise.resolve()
  send(minute, 8)
  t.mock.timers.tick(25000)
  send(minute, 9)
  assert.equal(current().status, 'Live')
  assert.equal(current().lastQuoteAt, minute)
  assert.equal(current().receivedAt, minute + 45)
  t.mock.timers.tick(20000)
  send(minute, 9)
  send(minute - 60, 6)
  assert.equal(current().receivedAt, minute + 45)
  t.mock.timers.tick(15000)
  assert.equal(current().status, 'Stale')
  send(minute, 10)
  assert.equal(current().status, 'Delayed')
  send(minute + 60, 11)
  assert.equal(current().status, 'Live')
})

test('agent snapshots stay fixed across ticks, are symbol scoped and expire within a bounded window', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1800000000000 })
  const relay = createFeed(null, () => {})
  t.after(() => relay.close())
  const first = relay.snapshot('BTC/USD')
  const expected = structuredClone(first.bars.at(-1))
  t.mock.timers.tick(1000)
  assert.notEqual(relay.snapshot('BTC/USD').version, first.version)
  assert.deepEqual(relay.snapshot('BTC/USD', first.version).bars.at(-1), expected)
  assert.equal(relay.snapshot('ETH/USD', first.version), undefined)
  t.mock.timers.tick(125000)
  assert.equal(relay.snapshot('BTC/USD', first.version), undefined)
})
