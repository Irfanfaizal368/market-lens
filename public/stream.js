// The transport owns its retry timers. Each connection starts with a fresh snapshot.
export function connect(symbol, status, receive, endpoint = '/feed') {
  let socket, retry, watchdog, stopped = false, attempts = 0
  let lastVersion
  function open() {
    if (stopped) return
    status(attempts ? 'Reconnecting' : 'Connecting')
    const url = new URL(endpoint, location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('symbol', symbol)
    if (lastVersion) url.searchParams.set('resume', lastVersion)
    socket = new WebSocket(url)
    const reset = () => {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => socket.close(), 35000)
    }
    reset()
    socket.onmessage = event => {
      if (stopped) return
      reset()
      const message = JSON.parse(event.data)
      if (message.status) status(message.status)
      if (message.type === 'history') attempts = 0
      if (message.version) {
        lastVersion = message.version
        receive(message)
      }
    }
    socket.onclose = () => {
      clearTimeout(watchdog)
      if (stopped) return
      status('Reconnecting')
      retry = setTimeout(open, Math.min(15000, 500 * 2 ** attempts++) + Math.random() * 300)
    }
  }
  open()
  return () => {
    stopped = true
    clearTimeout(retry)
    clearTimeout(watchdog)
    socket.close()
  }
}
