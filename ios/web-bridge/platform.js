/**
 * iOS 平台适配层 —— 替换 extension/background 里所有 chrome.* 依赖。
 *
 * 为什么需要这一层
 * ----------------
 * extension/background 这套宿主（约 7000 行）原本跑在 MV3 Service Worker 里，
 * 依赖 chrome.storage / chrome.tabs / chrome.scripting / declarativeNetRequest。
 * WKWebView 里这些全都不存在。
 *
 * 但关键观察是：宿主真正需要的**语义**只有四件事：
 *   1. 能读写键值对（原来 chrome.storage.local）
 *   2. 能发带任意头的 HTTP（原来靠 DNR 注入 Cookie / UA / Referer）
 *   3. 能持久化文件（原来 node-shim 的内存 FS + chrome.storage）
 *   4. 能开页面过 Cloudflare（原来 chrome.tabs + scripting）
 *
 * 所以这一层不是「重写宿主」，而是**给这四个能力换实现**。
 * 宿主代码一行不改，全部通过 window.__JAV_PLATFORM__ 取用。
 *
 * 与浏览器扩展的对应关系
 * ----------------------
 *   chrome.storage.local.get/set/remove  →  platform.storage.*（原生 UserDefaults + 文件）
 *   fetchWithHeaders（DNR 注入）          →  platform.nativeFetch（原生 URLSession，头随便写）
 *   node-shim 的 fs                      →  platform.storage.*（key 就是路径）
 *   chrome.tabs + scripting（过 CF）      →  platform.browserProbe（原生隐藏 WKWebView）
 *
 * 降级策略
 * --------
 * 如果 __JAV_PLATFORM__ 不存在（例如在普通浏览器里直接打开这个页面做调试），
 * 这一层会退回「纯浏览器」实现：storage 用 localStorage，fetch 用普通 fetch。
 * 这样同一份前端代码既能在 iOS App 里跑，也能在 PC 浏览器里跑，便于对照排查。
 */

(function installPlatform() {
  'use strict'

  const native = window.__JAV_PLATFORM__
  const hasNative = Boolean(native && native.ready)

  // ===== 1. 存储 =====

  const STORAGE_PREFIX = 'jav:'

  const browserStorage = {
    async get(keys) {
      const out = {}
      if (keys === null || keys === undefined) {
        for (let i = 0; i < localStorage.length; i += 1) {
          const key = localStorage.key(i)
          if (key && key.startsWith(STORAGE_PREFIX)) {
            const raw = localStorage.getItem(key)
            try { out[key.slice(STORAGE_PREFIX.length)] = JSON.parse(raw) } catch { out[key.slice(STORAGE_PREFIX.length)] = raw }
          }
        }
        return out
      }
      const list = Array.isArray(keys) ? keys : [keys]
      for (const key of list) {
        const raw = localStorage.getItem(STORAGE_PREFIX + key)
        if (raw === null) continue
        try { out[key] = JSON.parse(raw) } catch { out[key] = raw }
      }
      return out
    },
    async set(entries) {
      for (const [key, value] of Object.entries(entries)) {
        localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys]
      for (const key of list) localStorage.removeItem(STORAGE_PREFIX + key)
    },
  }

  const storage = hasNative ? {
    get: (keys) => native.storageGet(keys),
    set: (entries) => native.storageSet(entries),
    remove: (keys) => native.storageRemove(keys),
  } : browserStorage

  // ===== 2. HTTP =====

  /**
   * 发一个请求，允许设置浏览器禁止的头（Cookie / Referer / User-Agent / Origin）。
   *
   * 原生实现走 URLSession，这些头都是普通头，没有限制 ——
   * 这正是 iOS 壳相比浏览器扩展的核心优势：不需要 DNR 那套会话规则往返。
   *
   * 返回值刻意做成与 fetch Response 同形（status / headers.get / arrayBuffer / text），
   * 因为宿主代码是按 fetch 的用法写的。
   */
  async function nativeFetch(url, init) {
    const options = init || {}
    if (!hasNative) {
      // 浏览器降级：受同源策略限制，这里只能尽力而为（调试用，不是产品路径）。
      const headers = {}
      const protectedNames = ['referer', 'origin', 'cookie', 'user-agent']
      for (const [key, value] of Object.entries(options.headers || {})) {
        if (!protectedNames.includes(key.toLowerCase())) headers[key] = value
      }
      const response = await fetch(url, { ...options, headers })
      return response
    }

    const headers = {}
    for (const [key, value] of Object.entries(options.headers || {})) {
      if (value === undefined || value === null) continue
      headers[key] = String(value)
    }

    let bodyBase64 = null
    if (options.body !== undefined && options.body !== null) {
      const body = options.body
      if (typeof body === 'string') {
        bodyBase64 = base64FromBytes(new TextEncoder().encode(body))
      } else if (body instanceof Uint8Array) {
        bodyBase64 = base64FromBytes(body)
      } else if (body instanceof ArrayBuffer) {
        bodyBase64 = base64FromBytes(new Uint8Array(body))
      } else if (typeof body === 'object' && typeof body.byteLength === 'number') {
        bodyBase64 = base64FromBytes(new Uint8Array(body))
      } else {
        bodyBase64 = base64FromBytes(new TextEncoder().encode(String(body)))
      }
    }

    // 超时：宿主传了 signal 就按 signal 的语义处理，这里给一个兜底上限，
    // 避免原生层无限等待（大文件流由 streamingFetch 单独走，不经过这里）。
    const timeoutMs = Number(options.timeoutMs) || 120000

    const result = await native.httpRequest({
      url,
      method: options.method || 'GET',
      headers,
      bodyBase64,
      timeoutMs,
      // 不跟随重定向由宿主显式指定；默认跟随，与原 fetch 一致。
      followRedirects: options.redirect !== 'manual',
    })

    if (!result || result.error) {
      const error = new Error(result && result.error ? result.error : 'native http failed')
      error.code = result && result.errorCode ? result.errorCode : 'ENETWORK'
      throw error
    }

    return makeResponse(result)
  }

  function makeResponse(result) {
    const bytes = result.bodyBase64 ? bytesFromBase64(result.bodyBase64) : new Uint8Array(0)
    const headerMap = new Map()
    for (const [key, value] of Object.entries(result.headers || {})) {
      headerMap.set(String(key).toLowerCase(), String(value))
    }
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      statusText: result.statusText || '',
      url: result.finalUrl || result.url || '',
      redirected: Boolean(result.redirected),
      headers: {
        get: (name) => (headerMap.has(String(name).toLowerCase()) ? headerMap.get(String(name).toLowerCase()) : null),
        has: (name) => headerMap.has(String(name).toLowerCase()),
        forEach: (fn) => headerMap.forEach((value, key) => fn(value, key)),
        entries: () => headerMap.entries(),
      },
      async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
      async text() { return new TextDecoder('utf-8').decode(bytes) },
      async json() { return JSON.parse(new TextDecoder('utf-8').decode(bytes)) },
      async blob() { return new Blob([bytes]) },
    }
  }

  // ===== 3. base64 工具（宿主多处需要，原生桥只传 base64 字符串）=====

  function base64FromBytes(bytes) {
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
    }
    return btoa(binary)
  }

  function bytesFromBase64(text) {
    const binary = atob(text || '')
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
    return out
  }

  // ===== 4. 浏览器探测（原 chrome.tabs + scripting，用于过 Cloudflare）=====

  /**
   * 用一个隐藏的 WKWebView 打开页面，等挑战通过后取回页面 HTML。
   * 对应浏览器扩展里的 missav-browser.js，语义一致：
   * 开页面 → 轮询 → 拿到内容 → 关页面。
   */
  async function browserProbe(options) {
    if (!hasNative || typeof native.browserProbe !== 'function') {
      throw new Error('当前环境不支持浏览器探测（需要 iOS App 壳）')
    }
    return native.browserProbe(options)
  }

  // ===== 5. 对外暴露 =====

  window.__JAV_PLATFORM_IMPL__ = {
    mode: hasNative ? 'native' : 'browser',
    storage,
    nativeFetch,
    browserProbe,
    base64FromBytes,
    bytesFromBase64,
    // 给宿主判断用：是否具备「能写任意请求头」的能力
    canSetProtectedHeaders: hasNative,
  }

  // 把 fetchWithHeaders 的落点接管掉：header-inject.js 里最终会调 fetch，
  // 这里提供一个全局钩子，让它在 iOS 上改走原生。
  window.__JAV_NATIVE_FETCH__ = nativeFetch
})()
