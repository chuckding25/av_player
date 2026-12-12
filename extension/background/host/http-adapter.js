/**
 * Host 适配层：把 Node 的 IncomingMessage / ServerResponse 语义映射到 Fetch API。
 *
 * 原插件（index.js / 115.js）全部按 Node HTTP 写：`req.headers`、`req.on('data')`、
 * `res.writeHead(status, headers)`、`res.write()`、`res.end()`。移植时不重写这些逻辑，
 * 而是提供一个行为等价的 res 对象，让 5700 行宿主代码原样跑在 Service Worker 里。
 *
 * 关键点：
 *   1. `res.write()` 支持流式追加（115 的 pipeUpstream 靠它边读边写）；
 *   2. `res.once('drain')` 立即回调（浏览器没有背压概念，永远不会「写满」）；
 *   3. `req.on('data'/'end'/'error')` 由已读好的请求体一次性派发；
 *   4. `res.headersSent` 在 writeHead 后为真，避免重复写头。
 */

class HostResponse {
  constructor() {
    this.statusCode = 200
    this.headers = {}
    this.headersSent = false
    this.finished = false
    this.chunks = []
    this._resolve = null
    this._promise = new Promise((resolve) => { this._resolve = resolve })
  }

  writeHead(status, headers) {
    if (this.headersSent) return this
    this.statusCode = status || 200
    if (headers && typeof headers === 'object') {
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined || value === null) continue
        this.headers[String(key).toLowerCase()] = String(value)
      }
    }
    this.headersSent = true
    return this
  }

  setHeader(name, value) {
    if (value === undefined || value === null) return
    this.headers[String(name).toLowerCase()] = String(value)
  }

  getHeader(name) {
    return this.headers[String(name).toLowerCase()]
  }

  removeHeader(name) {
    delete this.headers[String(name).toLowerCase()]
  }

  // 浏览器没有背压：写入立即成功，返回值恒为 true（不会触发 'drain'）。
  write(chunk) {
    if (!this.headersSent) this.writeHead(this.statusCode)
    if (chunk !== undefined && chunk !== null) {
      this.chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    }
    return true
  }

  once() { /* 永远不会 'drain'，注册即忽略 */ }

  on() { /* 同上 */ }

  end(chunk) {
    if (this.finished) return
    if (chunk !== undefined && chunk !== null) {
      this.chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    }
    if (!this.headersSent) this.writeHead(this.statusCode)
    this.finished = true
    this._resolve(this._build())
  }

  destroy() {
    if (!this.finished) this.end()
  }

  _build() {
    const total = this.chunks.reduce((sum, part) => sum + part.length, 0)
    const body = new Uint8Array(total)
    let offset = 0
    for (const part of this.chunks) {
      body.set(part, offset)
      offset += part.length
    }
    const headers = new Headers()
    for (const [key, value] of Object.entries(this.headers)) {
      try { headers.set(key, value) } catch { /* 忽略非法头 */ }
    }
    // HEAD 请求不能带 body
    const noBody = this.statusCode === 204 || this.statusCode === 304
    return new Response(noBody ? null : body, { status: this.statusCode, headers })
  }

  // 由调用方 await 拿到最终 Response
  toResponse() {
    return this._promise
  }
}

/**
 * 构造一个 Node 风格的 req：请求体已经读好，事件一次性派发。
 * 保留 req.method / req.url / req.headers / req.on / req.destroy。
 */
function createHostRequest({ method, url, headers, body }) {
  const listeners = new Map()
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(0)
  let dispatched = false

  const req = {
    method: String(method || 'GET').toUpperCase(),
    url,
    headers: headers || {},
    destroyed: false,
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(handler)
      // 请求体在创建时已完整读到：立刻按 data → end 派发一次。
      if (!dispatched) {
        queueMicrotask(() => {
          if (dispatched) return
          dispatched = true
          const fire = (name, arg) => {
            for (const fn of listeners.get(name) || []) {
              try { fn(arg) } catch { /* 隔离单个监听器异常 */ }
            }
          }
          if (bytes.length) fire('data', bytes)
          fire('end')
        })
      }
      return req
    },
    once(event, handler) { return req.on(event, handler) },
    removeListener() { return req },
    destroy() { req.destroyed = true; return req },
    resume() { return req },
    pause() { return req },
  }
  return req
}

/**
 * 把一次 Service Worker fetch 事件转成 (req, res, url) 并等待处理完成。
 * handler 就是原插件里 `webServer.register({ handler })` 传的那个函数。
 *
 * 注意第三个参数：原插件由宿主把解析好的 URL 作为第三个实参传入
 * （`handleApi(req, res, url)`），所以这里必须补上，否则 handler 里读 url.pathname 会崩。
 */
async function dispatch(handler, request) {
  const url = new URL(request.url)
  let body = new Uint8Array(0)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    try { body = new Uint8Array(await request.arrayBuffer()) } catch { /* 无请求体 */ }
  }
  const headers = {}
  for (const [key, value] of request.headers.entries()) headers[key.toLowerCase()] = value

  const req = createHostRequest({ method: request.method, url: url.pathname + url.search, headers, body })
  const res = new HostResponse()
  try {
    await handler(req, res, url)
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('handler error: ' + (error && error.message ? error.message : String(error)))
    } else {
      res.end()
    }
  }
  if (!res.finished) res.end()
  return res.toResponse()
}

export { HostResponse, createHostRequest, dispatch }
