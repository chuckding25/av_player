#!/usr/bin/env node
/**
 * JAV 影视库 —— 独立宿主（PWA 模式）
 *
 * 目的
 * ----
 * 让 iPhone / iPad 的 Safari 直接访问，不需要任何 iOS 打包、签名或 Xcode。
 * 复用**原始 Node 插件**（dsh-jav-plugin），而不是浏览器移植版，因此：
 *   - curl 走 surrit（TLS 指纹）可用
 *   - spawn 本机 Chrome 过 MissAV 的 Cloudflare 可用
 *   - 真实文件系统保存 115 Cookie / 任务 / 关注源可用
 * 这三点是浏览器扩展做不到、而 iPhone 端又必须保留的能力。
 *
 * 架构
 * ----
 *   浏览器 ──HTTP──▶ 本进程
 *                     ├─ /plugins/dsh-jav/{api,image,stream,115/stream,assets} → 插件 handler（零改动）
 *                     └─ 其余路径 → extension/ 下的静态文件
 *
 * 为什么不改插件代码
 * ------------------
 * 插件的 apply(ctx) 只用到 ctx.inject / ctx.get / ctx.logger 三个能力，
 * 5 条路由通过 webServer.register({kind:'prefix', path, handler}) 挂载。
 * 这里提供一个 20 行的假 ctx 把它跑起来，插件本体一行都不动 ——
 * 上游更新时直接覆盖 dsh-jav-plugin/ 即可，不会有移植漂移。
 *
 * 用法
 * ----
 *   node server.mjs                 # 监听 0.0.0.0:7788
 *   PORT=8080 node server.mjs       # 换端口
 *   node server.mjs --host          # 只允许本机（调试用）
 */

import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const STATIC_ROOT = path.join(ROOT, 'extension')
const PLUGIN_ENTRY = path.join(ROOT, 'dsh-jav-plugin', 'index.js')

const PORT = Number(process.env.PORT || 7788)
const LOOPBACK_ONLY = process.argv.includes('--host')

// ===== 1. 用假 ctx 启动原始插件 =====

const routes = [] // [{ path, handler }]

function createPluginContext() {
  return {
    // 插件的 rejected() 会查 connection.requestRejection；返回 null 即「不做连接层校验」，
    // 与 DSH 宿主里未启用该能力时行为一致。
    get: (name) => (name === 'connection' ? null : null),
    logger: {
      info: (...args) => console.log('[plugin]', ...args),
      warn: (...args) => console.warn('[plugin]', ...args),
      error: (...args) => console.error('[plugin]', ...args),
      debug: () => {},
    },
    inject: (deps, fn) => {
      const webCtx = {
        webServer: {
          register: (spec) => {
            routes.push({ path: spec.path, handler: spec.handler })
            return () => {
              const index = routes.findIndex((item) => item.handler === spec.handler)
              if (index >= 0) routes.splice(index, 1)
            }
          },
        },
        // effect 在 DSH 里负责生命周期清理；这里直接执行并忽略返回值。
        effect: (factory) => {
          const dispose = factory()
          return typeof dispose === 'function' ? dispose : () => {}
        },
      }
      fn(webCtx)
    },
  }
}

const plugin = await import(pathToFileURL(PLUGIN_ENTRY).href)
plugin.apply(createPluginContext())

// 路由按 path 长度倒序匹配：/plugins/dsh-jav/115/stream 必须先于 /plugins/dsh-jav/stream 命中，
// 否则 115 的流会被通用流代理接走（前缀相同但语义完全不同）。
routes.sort((a, b) => b.path.length - a.path.length)

console.log(`[boot] 插件路由 ${routes.length} 条:`)
for (const route of routes) console.log(`         ${route.path}`)

// ===== 2. 静态文件 =====

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

async function serveStatic(req, res, pathname) {
  // 防目录穿越：解析后必须仍在 STATIC_ROOT 内。
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '')
  const resolved = path.resolve(STATIC_ROOT, rel)
  if (!resolved.startsWith(STATIC_ROOT)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('forbidden')
  }

  let stat
  try {
    stat = await fsp.stat(resolved)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('not found')
  }

  const filePath = stat.isDirectory() ? path.join(resolved, 'index.html') : resolved
  let data
  try {
    data = await fsp.readFile(filePath)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('not found')
  }

  const ext = path.extname(filePath).toLowerCase()
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': data.length,
    // 应用代码迭代频繁，禁缓存避免 iPhone 上拿到旧 panel.js。
    // vendor 里的第三方库体积大且不变，单独放长缓存。
    'cache-control': filePath.includes(`${path.sep}vendor${path.sep}`)
      ? 'public, max-age=86400'
      : 'no-store',
  }
  // Service Worker / 清单类文件需要允许被页面控制，这里不做额外限制。
  res.writeHead(200, headers)
  res.end(req.method === 'HEAD' ? undefined : data)
}

// ===== 3. 请求分发 =====

const server = http.createServer(async (req, res) => {
  let url
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('bad request')
  }

  // 根路径跳转到应用页；iOS 加到主屏后从 / 进入也能直接落到影视库。
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(302, { location: '/app/index.html' })
    return res.end()
  }

  // 静态资源与 API 都补 CORS：
  // 正常情况下页面与 API 同源，不需要这个头；但 iOS App 里若把前端改为
  // 本地 bundle（file:// 或自定义 scheme）加载、只把 API 指向这里，
  // 就变成跨域请求。提前放开可以省掉一轮排查。
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-headers', 'range,accept,content-type,authorization')
  res.setHeader('access-control-allow-methods', 'GET,HEAD,POST,PUT,DELETE,OPTIONS')
  res.setHeader('access-control-expose-headers', 'content-length,content-range,accept-ranges')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }

  for (const route of routes) {
    if (!url.pathname.startsWith(route.path)) continue
    try {
      await route.handler(req, res)
    } catch (error) {
      console.error('[route]', url.pathname, error && (error.stack || error.message))
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: String((error && error.message) || error) }))
      } else {
        try { res.end() } catch { /* 已结束 */ }
      }
    }
    return
  }

  await serveStatic(req, res, url.pathname)
})

// ===== 4. 启动 =====

function lanAddresses() {
  const out = []
  const interfaces = os.networkInterfaces()
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) out.push({ name, address: item.address })
    }
  }
  return out
}

const bindHost = LOOPBACK_ONLY ? '127.0.0.1' : '0.0.0.0'

server.listen(PORT, bindHost, () => {
  console.log('')
  console.log(`  JAV 影视库宿主已启动（端口 ${PORT}）`)
  console.log('')
  console.log(`  本机     http://127.0.0.1:${PORT}/app/index.html`)
  if (!LOOPBACK_ONLY) {
    for (const { name, address } of lanAddresses()) {
      console.log(`  局域网   http://${address}:${PORT}/app/index.html   (${name})`)
    }
    console.log('')
    console.log('  iPhone 用上面的「局域网」地址访问，建议「添加到主屏幕」。')
  } else {
    console.log('')
    console.log('  仅本机模式：iPhone 无法访问（去掉 --host 重新启动）。')
  }
  console.log('')
  console.log('  注意：首次运行 Windows 会弹防火墙授权，必须允许「专用网络」。')
  console.log('')
})

