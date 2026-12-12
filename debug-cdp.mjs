const endpoint = process.argv[2] || 'http://127.0.0.1:9230'
const expression = process.argv[3] || '1+1'
const list = await (await fetch(`${endpoint}/json/list`)).json()
const target = list.find((item) => item.type === 'page') || list[0]
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 1
const pending = new Map()
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
}
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
function send(method, params = {}) {
  return new Promise((resolve) => {
    const next = id++
    pending.set(next, resolve)
    ws.send(JSON.stringify({ id: next, method, params }))
  })
}
const out = await send('Runtime.evaluate', {
  expression,
  returnByValue: true,
  awaitPromise: true,
  userGesture: true,
})
console.log(JSON.stringify(out, null, 2))
ws.close()
