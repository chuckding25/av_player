/**
 * Service Worker 入口：把扩展 URL 空间里的 /plugins/dsh-jav/* 路由到移植后的宿主逻辑。
 *
 * 设计要点
 * --------
 * 1. 客户端代码（原 client.js）原封不动地请求 `/plugins/dsh-jav/api/...`。
 *    扩展页面的 origin 是 chrome-extension://<id>，所以这些请求天然落在 SW 的 fetch 监听里，
 *    不需要改客户端任何一行 URL。
 * 2. 移植后的宿主代码是 Node 风格（req/res），由 host/http-adapter.js 包成 Fetch Response。
 * 3. 浏览器禁止 fetch 设置 Referer / Cookie，而 JavDB 与 115 都依赖它们：
 *    用 declarativeNetRequest 规则按 URL 前缀注入（见 rules/referer.json）。
 * 4. 跨域 fetch 需要 host_permissions：manifest 里已声明 <all_urls>。
 *
 * ⚠️ 启动顺序（2026-11-19 修复「登录态一会就掉」）
 * -------------------------------------------------
 * 问题：ES 模块的静态 import 在模块体之前求值，而 host/index.js 在求值阶段就
 * 读 `.data/115-session.json` 与 `.data/javdb-session.json`；node-shim 的内存 FS
 * 要等 hydrate() 才装回 chrome.storage。MV3 的 SW 被回收重启时 install/activate
 * **不会**再触发，若把 hydrate 只放在那两个事件里，内存 FS 恒为空 ——
 * 115 Cookie 与 JavDB token 永远读不到，表现就是「登录一会儿就自动掉线」。
 *
 * 为什么不用动态 import 修复：
 *   Service Worker 全局作用域按规范禁止 import()
 *   （HTML spec / w3c/ServiceWorker#1356），Chrome 直接报
 *   「import() is disallowed on ServiceWorkerGlobalScope」。
 * 为什么不用顶层 await：
 *   兼容性不够稳，且这里不需要 —— 用一个 ready Promise 就够了。
 *
 * 实际方案（三层配合）：
 *   a) 本文件静态 import 宿主，但导出/监听之前先建好 `ready = hydrate()`；
 *      每个 fetch / install / activate 都先 await ready，保证处理请求时
 *      存储已经装回内存；
 *   b) node-shim 在 hydrate 完成前**只写内存、不落盘**，避免宿主在构造期
 *      生成的默认值（如新 token 密钥）覆盖 chrome.storage 里的真实数据；
 *   c) 115 与 JavDB 的持久状态再做一层惰性补读作为兜底
 *      （见 Drive115Service.ensureSession / ensureJavdbSession）。
 */

import { hydrate } from './runtime/node-shim.js'
import { dispatch } from './host/http-adapter.js'
import {
  handleApi,
  handleImage,
  handleStream,
  handleAsset,
  handle115Api,
  drive115,
  ROUTE_PREFIX,
  API_PREFIX,
  IMAGE_PREFIX,
  STREAM_PREFIX,
  ASSET_PREFIX,
  STREAM_115_PREFIX,
} from './host/index.js'
import { clearInjectedRules } from './header-inject.js'

const LOG_PREFIX = '[jav-ext]'

function log(...args) {
  try { console.log(LOG_PREFIX, ...args) } catch { /* ignore */ }
}

// ===== 启动：任何请求之前必须先装回存储 =====
// 注意这行在模块体里同步执行：此时宿主模块已经求值（静态 import 先跑），
// 但宿主只把默认值写进了内存，并没有落盘（见 node-shim 的 hydrated 判断），
// 所以随后 hydrate 用磁盘内容覆盖内存是安全的。
const ready = hydrate()
  .then(() => { log('storage hydrated') })
  .catch((error) => { log('hydrate failed', error && error.message) })

// ===== 云下载自动字幕：MV3 后台定时唤醒 =====
const AUTO_SUBTITLE_ALARM = 'dsh-jav-auto-subtitle'

async function ensureAutoSubtitleAlarm() {
  if (!chrome.alarms) return
  try {
    const existing = await chrome.alarms.get(AUTO_SUBTITLE_ALARM)
    if (!existing) {
      await chrome.alarms.create(AUTO_SUBTITLE_ALARM, { periodInMinutes: 1 })
      log('auto-subtitle alarm created')
    }
  } catch (error) {
    log('auto-subtitle alarm failed', error && error.message)
  }
}

// ===== 生命周期 =====

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await ready
    await ensureAutoSubtitleAlarm()
    await self.skipWaiting()
    log('installed')
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await ready
    await ensureAutoSubtitleAlarm()
    await self.clients.claim()
    // 清掉上次会话残留的临时头注入规则
    await clearInjectedRules().catch(() => {})
    log('activated')
  })())
})

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ready.then(ensureAutoSubtitleAlarm).catch((error) => log('startup alarm failed', error && error.message))
  })
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== AUTO_SUBTITLE_ALARM) return
    Promise.resolve().then(async () => {
      await ready
      await drive115.processAutoSubtitleJobs()
    }).catch((error) => log('auto-subtitle alarm task failed', error && error.message))
  })
}

// 点击工具栏图标：打开（或聚焦）影视库页面
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('app/index.html')
  const existing = await chrome.tabs.query({ url: chrome.runtime.getURL('app/*') })
  if (existing.length) {
    await chrome.tabs.update(existing[0].id, { active: true })
    await chrome.windows.update(existing[0].windowId, { focused: true })
  } else {
    await chrome.tabs.create({ url })
  }
})

// ===== 路由分发 =====

function matchRoute(pathname) {
  // 115 的 API 路由挂在 /api/115/* 下，由 handle115Api 自己再按 pathname 二次分发
  // （签名是 handle115Api(req, res, url, pathname)），所以这里必须把子路径传进去。
  if (pathname.startsWith(API_PREFIX)) {
    const sub = pathname.slice(API_PREFIX.length) || '/'
    if (sub === '/115' || sub.startsWith('/115/')) {
      return {
        kind: 'api',
        handler: (req, res, url) => handle115Api(req, res, url, sub),
      }
    }
    return { kind: 'api', handler: handleApi }
  }
  if (pathname.startsWith(IMAGE_PREFIX)) return { kind: 'image', handler: handleImage }
  if (pathname.startsWith(STREAM_115_PREFIX)) {
    return { kind: 'stream115', handler: (req, res, url) => drive115.handleStream(req, res, url) }
  }
  if (pathname.startsWith(STREAM_PREFIX)) return { kind: 'stream', handler: handleStream }
  if (pathname.startsWith(ASSET_PREFIX)) return { kind: 'asset', handler: handleAsset }
  return null
}

self.addEventListener('fetch', (event) => {
  let url
  try {
    url = new URL(event.request.url)
  } catch {
    return
  }

  // 只接管本扩展页面发起的插件路由请求；其它 origin 的同名路径不动。
  if (url.origin !== self.location.origin) return
  if (!url.pathname.startsWith(ROUTE_PREFIX)) return

  const route = matchRoute(url.pathname)
  if (!route) return

  // 视频分片的 CORS 预检
  if (event.request.method === 'OPTIONS') {
    event.respondWith(new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,HEAD,OPTIONS',
        'access-control-allow-headers': 'range,accept,content-type',
        'access-control-max-age': '86400',
      },
    }))
    return
  }

  event.respondWith((async () => {
    try {
      // 关键：等存储装回内存后再处理请求。
      await ready
      const response = await dispatch(route.handler, event.request)
      // 媒体响应补上 CORS，供 <video>/hls.js 读取
      if (route.kind === 'stream' || route.kind === 'stream115' || route.kind === 'image') {
        const headers = new Headers(response.headers)
        if (!headers.has('access-control-allow-origin')) headers.set('access-control-allow-origin', '*')
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
      }
      return response
    } catch (error) {
      log('route failed', url.pathname, error && error.message)
      return new Response(JSON.stringify({ ok: false, error: String((error && error.message) || error) }), {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })
    }
  })())
})
