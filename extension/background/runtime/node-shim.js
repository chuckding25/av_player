/**
 * node:fs / node:path / node:os / node:process 垫片。
 *
 * Service Worker 没有文件系统，但 115 模块用它持久化 Cookie、索引和任务（都是同步调用）。
 * 这里提供一个「内存文件系统 + chrome.storage.local 异步落盘」：
 *   - 读：同步命中内存表，语义与 readFileSync 一致；
 *   - 写：先写内存（同步可见），再排队异步落盘，保证同一会话内读写自洽；
 *   - 启动：hydrate() 把上次落盘的内容装回内存，由 sw.js 在 install 时等待完成。
 *
 * 安全性说明：115 的 Cookie 存在 chrome.storage.local（扩展私有、不与其他扩展或网页共享），
 * 与原插件的 .data/ 私有目录等价；不再以文件权限位保护，浏览器扩展本身也没有这个层。
 */

const memory = new Map()
const pendingWrites = new Map()
const STORAGE_PREFIX = 'fs:'
let hydrated = false
let flushScheduled = false

function storageArea() {
  return chrome.storage.local
}

function scheduleFlush() {
  if (flushScheduled) return
  flushScheduled = true
  queueMicrotask(() => {
    flushScheduled = false
    // ⚠️ hydrate 完成前绝不落盘。
    // 宿主模块在求值阶段就会构造 115 服务并读会话；若此时内存 FS 还是空的，
    // 构造函数可能写入「新生成的 token 密钥」这类默认值。一旦落盘，
    // chrome.storage 里真正的那份就会被覆盖 —— 之前签发的播放 token 全失效。
    // 保留在 pendingWrites 里，等 hydrate 结束后再一并刷出。
    if (!hydrated) return
    const entries = {}
    for (const [key, value] of pendingWrites) entries[STORAGE_PREFIX + key] = value
    pendingWrites.clear()
    if (!Object.keys(entries).length) return
    storageArea().set(entries).catch(() => { /* 落盘失败不影响内存语义 */ })
  })
}

let hydratePromise = null

export async function hydrate() {
  if (hydrated) return
  // 并发调用共享同一次装回，避免重复读存储。
  if (hydratePromise) return hydratePromise
  hydratePromise = (async () => {
    let ok = false
    try {
      const all = await storageArea().get(null)
      for (const [key, value] of Object.entries(all)) {
        if (key.startsWith(STORAGE_PREFIX)) {
          const path = key.slice(STORAGE_PREFIX.length)
          // 落盘值优先于构造期写进内存的默认值（磁盘才是真实数据）。
          memory.set(path, value)
          pendingWrites.delete(path)
        }
      }
      ok = true
    } catch {
      // 读失败不置 hydrated：下次请求还会再试一次（首次安装时本来就没有内容）。
      ok = false
    }
    if (!ok) return
    hydrated = true
    // 把构造期攒下的写入补刷出去（此时磁盘内容已装回，覆盖是安全的）。
    if (pendingWrites.size) {
      flushScheduled = false
      scheduleFlush()
    }
  })()
  try {
    await hydratePromise
  } finally {
    // 失败时清掉，允许下一次重试；成功时 hydrated 已为真，后续直接短路。
    if (!hydrated) hydratePromise = null
  }
}

// ===== path =====

function normalizePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '')
}

const pathApi = {
  sep: '/',
  join(...parts) {
    const joined = parts
      .filter((part) => part !== undefined && part !== null && part !== '')
      .map((part) => String(part).replace(/\\/g, '/'))
      .join('/')
    const absolute = joined.startsWith('/')
    const stack = []
    for (const segment of joined.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (stack.length && stack[stack.length - 1] !== '..') stack.pop()
        else if (!absolute) stack.push('..')
        continue
      }
      stack.push(segment)
    }
    return (absolute ? '/' : '') + stack.join('/')
  },
  dirname(value) {
    const normalized = normalizePath(value)
    const at = normalized.lastIndexOf('/')
    if (at < 0) return '.'
    if (at === 0) return '/'
    return normalized.slice(0, at)
  },
  basename(value, ext) {
    const normalized = normalizePath(value)
    const name = normalized.slice(normalized.lastIndexOf('/') + 1)
    if (ext && name.endsWith(ext)) return name.slice(0, -ext.length)
    return name
  },
  extname(value) {
    const name = pathApi.basename(value)
    const at = name.lastIndexOf('.')
    return at <= 0 ? '' : name.slice(at)
  },
  resolve(...parts) {
    let resolved = ''
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const part = parts[i]
      if (!part) continue
      resolved = resolved ? part + '/' + resolved : part
      if (String(part).startsWith('/')) break
    }
    return pathApi.join(resolved || '.')
  },
  isAbsolute(value) {
    return String(value).startsWith('/') || /^[A-Za-z]:[\\/]/.test(String(value))
  },
}

// ===== fs（内存 + 异步落盘）=====

function toKey(file) {
  return normalizePath(file)
}

const fsApi = {
  existsSync(file) {
    return memory.has(toKey(file))
  },
  readFileSync(file, encoding) {
    const key = toKey(file)
    if (!memory.has(key)) {
      const error = new Error(`ENOENT: no such file or directory, open '${file}'`)
      error.code = 'ENOENT'
      throw error
    }
    const value = memory.get(key)
    if (encoding === 'utf8' || encoding === 'utf-8' || (encoding && encoding.encoding === 'utf8')) return String(value)
    return new Uint8Array(new TextEncoder().encode(String(value)))
  },
  writeFileSync(file, data, options) {
    const key = toKey(file)
    const value = typeof data === 'string' ? data : new TextDecoder().decode(data)
    memory.set(key, value)
    pendingWrites.set(key, value)
    scheduleFlush()
  },
  mkdirSync() { /* 内存文件系统没有目录概念，路径隐含存在 */ },
  renameSync(from, to) {
    const fromKey = toKey(from)
    const toKeyValue = toKey(to)
    if (!memory.has(fromKey)) return
    const value = memory.get(fromKey)
    memory.delete(fromKey)
    memory.set(toKeyValue, value)
    pendingWrites.set(toKeyValue, value)
    scheduleFlush()
    // 同步删除远端键，避免旧路径在下次 hydrate 时复活
    storageArea().remove(STORAGE_PREFIX + fromKey).catch(() => {})
  },
  rmSync(file, options) {
    const key = toKey(file)
    const existed = memory.delete(key)
    pendingWrites.delete(key)
    storageArea().remove(STORAGE_PREFIX + key).catch(() => {})
    if (!existed && options && options.force !== true) {
      const error = new Error(`ENOENT: no such file or directory, unlink '${file}'`)
      error.code = 'ENOENT'
      throw error
    }
  },
  unlinkSync(file) { fsApi.rmSync(file, { force: true }) },
  chmodSync() { /* 浏览器扩展无文件权限位，保留调用点语义 */ },
  readdirSync() { return [] },
  statSync(file) {
    const key = toKey(file)
    if (!memory.has(key)) {
      const error = new Error(`ENOENT: no such file or directory, stat '${file}'`)
      error.code = 'ENOENT'
      throw error
    }
    return { size: String(memory.get(key)).length, isFile: () => true, isDirectory: () => false }
  },
}

// ===== os / process =====

const osApi = {
  // 用扩展私有域下的虚拟目录代替系统临时目录（仅用于拼接路径，不真的落盘）
  tmpdir() {
    return '/tmp'
  },
  homedir() {
    return '/'
  },
  platform() {
    return 'browser'
  },
}

const processApi = {
  // 浏览器环境没有进程：platform 用来选择 curl 分支，这里显式标成非 win32，
  // 让 surrit 走 fetch 而不是不存在的 curl 可执行文件。
  platform: 'browser',
  env: {},
  cwd() {
    return '/'
  },
  nextTick(fn) {
    queueMicrotask(fn)
  },
  version: 'v0.0.0-browser',
  versions: {},
}

export { pathApi as path, fsApi as fs, osApi as os, processApi as process }
