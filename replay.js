// A separate, deterministic feed for demonstrating recovery without disrupting
// any live subscribers. Only this connection closes during the exercise.
export function replay(client, resume) {
  const start = Date.UTC(2026, 0, 1, 12) / 1000
  const minute = index => start + index * 60
  const bars = Array.from({ length: 36 }, (_, index) => {
    const value = i => 100 + Math.round(3 * Math.sin(i / 2) + i / 6)
    const open = value(index)
    const close = value(index + 1)
    return { time: minute(index), open, close, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1 }
  })
  const send = message => client.send(JSON.stringify(message))
  if (resume) {
    bars.push(
      { time: minute(36), open: 104, high: 112, low: 104, close: 108 },
      { time: minute(37), open: 108, high: 109, low: 97, close: 98 },
      { time: minute(38), open: 98, high: 106, low: 97, close: 105 },
      { time: minute(39), open: 105, high: 106, low: 102, close: 103 }
    )
    send({ type: 'history', bars, version: 'repaired', simulated: true })
    return
  }
  send({ type: 'history', bars, version: 'start', simulated: true })
  const events = [
    [36, 4, 104], [36, 40, 108], [36, 40, 108], [36, 20, 112], [39, 9, 103]
  ]
  let index = 0
  const timer = setInterval(() => {
    if (index === events.length) {
      clearInterval(timer)
      client.close(1012, 'Simulated restart')
      return
    }
    const [bar, offset, price] = events[index++]
    send({ type: 'tick', tick: { time: minute(bar) + offset, price }, version: 'tick-' + index })
  }, 950)
  client.once('close', () => clearInterval(timer))
}
