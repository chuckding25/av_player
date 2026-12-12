/**
 * 在线字幕搜索 / 下载（宿主侧）
 *
 * 数据源：
 * - 迅雷字幕库：公开检索接口，按番号/片名返回 SRT 列表；
 * - SubtitleCat：网页检索 + 详情页解析，优先中文字幕（参考 VideoM 的实现）。
 *
 * 浏览器只拿短期 token，不直接接触第三方 URL；下载统一走宿主代理。
 */

import crypto from '../runtime/crypto.js'
import { Buffer } from '../runtime/buffer.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const XUNLEI_API = 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle'
const SUBTITLECAT_BASE = 'https://www.subtitlecat.com'
const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024
const TOKEN_TTL_MS = 30 * 60 * 1000
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000
const SEARCH_CACHE_MAX = 40
const SECRET = crypto.randomBytes(32)
const searchCache = new Map()

function text(value) {
  return value === undefined || value === null ? '' : String(value).trim()
}

function makeError(message, status = 400) {
  const error = new Error(message)
  error.status = status
  return error
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(makeError(`${label}搜索超时`, 504)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

function normalizeQuery(value) {
  const raw = text(value)
  if (!raw) return ''
  const match = raw.match(/[A-Za-z]{2,6}[-_\s]?\d{2,5}/)
  if (!match) return raw
  const letters = match[0].match(/^[A-Za-z]+/)?.[0] || ''
  const digits = match[0].match(/\d+$/)?.[0] || ''
  return letters && digits ? `${letters.toUpperCase()}-${digits}` : raw
}

function isAllowedSubtitleHost(hostname) {
  const host = text(hostname).toLowerCase()
  return (
    host === 'api-shoulei-ssl.xunlei.com' ||
    host === 'subtitle.v.geilijiasu.com' ||
    host.endsWith('.geilijiasu.com') ||
    host === 'www.subtitlecat.com' ||
    host === 'subtitlecat.com'
  )
}

function decodeHtml(value) {
  return text(value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code) || 0))
}

async function fetchWithTimeout(url, options = {}) {
  // AbortSignal.timeout 会一直有效到响应体读完；只在 fetch 返回后清 timer 会让
  // 慢速/挂起的字幕详情页把整个搜索拖住。
  const signal = AbortSignal.timeout(Math.max(3000, options.timeoutMs || 15000))
  return await fetch(url, {
    ...options,
    redirect: 'manual',
    signal,
    headers: {
      'user-agent': UA,
      'accept-language': 'zh-CN,zh;q=0.9',
      referer: 'https://www.xunlei.com/',
      accept: '*/*',
      ...(options.headers || {}),
    },
  })
}

async function readLimited(response, limit = MAX_SUBTITLE_BYTES) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.length
      if (total > limit) throw makeError('字幕文件过大', 413)
      chunks.push(Buffer.from(value))
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function fetchAllowedText(target, options = {}) {
  let current = String(target || '')
  for (let hop = 0; hop <= 4; hop += 1) {
    let parsed
    try {
      parsed = new URL(current)
    } catch {
      throw makeError('非法字幕地址', 400)
    }
    if (!/^https?:$/.test(parsed.protocol) || !isAllowedSubtitleHost(parsed.hostname)) {
      throw makeError('字幕地址不在白名单', 403)
    }
    const response = await fetchWithTimeout(parsed.toString(), options)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (!location) throw makeError(`字幕请求失败 HTTP ${response.status}`, 502)
      current = new URL(location, parsed).toString()
      continue
    }
    if (!response.ok) throw makeError(`字幕请求失败 HTTP ${response.status}`, 502)
    return { text: await readLimited(response), url: response.url || parsed.toString() }
  }
  throw makeError('字幕重定向次数过多', 502)
}

function signToken(payload) {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS }),
    'utf8',
  ).toString('base64url')
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifyToken(token) {
  const raw = text(token)
  const dot = raw.lastIndexOf('.')
  if (dot <= 0) throw makeError('字幕令牌无效', 403)
  const body = raw.slice(0, dot)
  const sig = raw.slice(dot + 1)
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw makeError('字幕令牌校验失败', 403)
  let payload
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    throw makeError('字幕令牌解析失败', 403)
  }
  if (!payload || Number(payload.exp) < Date.now()) throw makeError('字幕令牌已过期', 403)
  return payload
}

function subtitleLanguageLabel(item) {
  const langs = Array.isArray(item.languages)
    ? item.languages.map((value) => {
        const label = text(value)
        return label === '默认' ? '中文' : label
      }).filter(Boolean)
    : []
  if (langs.length) return langs.join(' / ')
  const name = `${text(item.name)} ${text(item.simple_name)}`.toLowerCase()
  if (/zh-cn|简体|chs|\bsc\b/.test(name)) return '简体'
  if (/zh-tw|繁体|cht|\btc\b/.test(name)) return '繁体'
  return '中文'
}

function formatSize(bytes) {
  const value = Number(bytes) || 0
  if (!value) return ''
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`
  return `${value} B`
}

async function searchXunlei(query) {
  const target = `${XUNLEI_API}?gcid=&cid=&name=${encodeURIComponent(query)}`
  // 迅雷接口有时会在负载均衡节点上返回空 data（同一请求重试就恢复），
  // 这里做几次短重试，避免一次空响应就把整条字幕源丢掉。
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const { text: body } = await fetchAllowedText(target, { timeoutMs: 12000 })
      let payload
      try {
        payload = JSON.parse(body)
      } catch {
        payload = null
      }
      const list = Array.isArray(payload?.data) ? payload.data : []
      if (list.length) {
        return list
          .filter((item) => item && item.url && /^srt$/i.test(text(item.ext) || 'srt'))
          .slice(0, 24)
          .map((item) => {
            const name = text(item.name) || `${query}.srt`
            return {
              source: 'xunlei',
              title: text(item.simple_name) || name,
              name,
              language: subtitleLanguageLabel(item),
              format: 'srt',
              duration: Number(item.duration) || 0,
              size: formatSize(item.size),
              downloads: Number(item.downloads) || 0,
              token: signToken({ u: item.url, name, format: 'srt' }),
            }
          })
      }
    } catch (error) {
      if (attempt >= 5) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return []
}

function parseSubtitleCatSearch(html) {
  const results = []
  const seen = new Set()
  const linkRegex = /href="\/?subs\/(\d+)\/([^"]+?)\.html"[^>]*>([^<]+)</g
  let match
  while ((match = linkRegex.exec(html)) !== null) {
    const id = match[1]
    if (seen.has(id)) continue
    seen.add(id)
    const slug = match[2]
    const title = decodeHtml(match[3])
    const after = html.slice(match.index, match.index + 900)
    const sizeMatch = after.match(/(\d+(?:\.\d+)?)\s*(KB|MB)/i)
    const downloadsMatch = after.match(/(\d+)\s*downloads/i)
    const translatedMatch = after.match(/translated from\s+(\w+)/i)
    results.push({
      title,
      detailUrl: `${SUBTITLECAT_BASE}/subs/${id}/${slug}.html`,
      size: sizeMatch ? `${sizeMatch[1]} ${sizeMatch[2]}` : '',
      downloads: downloadsMatch ? Number(downloadsMatch[1]) : 0,
      translatedFrom: translatedMatch ? translatedMatch[1] : '',
    })
  }
  return results
}

function parseSubtitleCatDetail(html) {
  const candidates = []
  const downloadRegex = /<a\s+id="download_([a-zA-Z\-]+)"[^>]*href="(\/subs\/\d+\/[^"]+\.srt)"[^>]*>Download<\/a>/g
  let match
  while ((match = downloadRegex.exec(html)) !== null) {
    const lang = match[1].toLowerCase()
    if (lang.startsWith('zh')) candidates.push({ lang, url: `${SUBTITLECAT_BASE}${match[2]}` })
  }
  if (!candidates.length) {
    const fallbackRegex = /href="(\/subs\/\d+\/[^"]+\.srt)"/g
    while ((match = fallbackRegex.exec(html)) !== null) {
      if (/zh|chs|cht/i.test(match[1])) candidates.push({ lang: 'zh', url: `${SUBTITLECAT_BASE}${match[1]}` })
    }
  }
  const priority = [/^zh-cn$/, /^zh-tw$/, /^zh-hk$/, /^zh/]
  for (const rule of priority) {
    const hit = candidates.find((item) => rule.test(item.lang))
    if (hit) return hit
  }
  return null
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let index = 0
  async function run() {
    while (true) {
      const current = index++
      if (current >= items.length) return
      try {
        results[current] = await worker(items[current], current)
      } catch {
        results[current] = null
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

async function searchSubtitleCat(query) {
  const searchUrl = `${SUBTITLECAT_BASE}/index.php?search=${encodeURIComponent(query)}`
  const { text: html } = await fetchAllowedText(searchUrl, {
    timeoutMs: 8000,
    headers: { referer: `${SUBTITLECAT_BASE}/` },
  })
  const results = parseSubtitleCatSearch(html).slice(0, 8)
  if (!results.length) return []
  const detailed = await mapLimit(results, 6, async (item) => {
    const { text: detailHtml } = await fetchAllowedText(item.detailUrl, {
      timeoutMs: 7000,
      headers: { referer: `${SUBTITLECAT_BASE}/` },
    })
    const detail = parseSubtitleCatDetail(detailHtml)
    if (!detail) return null
    const language = detail.lang === 'zh-cn' ? '简体' : detail.lang === 'zh-tw' ? '繁体' : '中文'
    const name = `${item.title || query}.srt`
    return {
      source: 'subtitlecat',
      title: item.title || query,
      name,
      language,
      format: 'srt',
      duration: 0,
      size: item.size || '',
      downloads: item.downloads || 0,
      translatedFrom: item.translatedFrom || '',
      token: signToken({ u: detail.url, name, format: 'srt' }),
    }
  })
  return detailed.filter(Boolean).slice(0, 12)
}

function sourceScore(item) {
  let score = 0
  if (item.source === 'xunlei') score += 20
  if (/简体|繁体|中文/.test(item.language || '')) score += 10
  if (item.downloads) score += Math.min(9, Math.log10(item.downloads + 1) * 3)
  return score
}

async function runSource(source, query) {
  if (source === 'xunlei') {
    try {
      return { source, items: await withTimeout(searchXunlei(query), 12000, '迅雷'), error: '' }
    } catch (error) {
      return { source, items: [], error: `迅雷：${error?.message || error}` }
    }
  }
  try {
    return { source: 'subtitlecat', items: await withTimeout(searchSubtitleCat(query), 11000, 'SubtitleCat'), error: '' }
  } catch (error) {
    return { source: 'subtitlecat', items: [], error: `SubtitleCat：${error?.message || error}` }
  }
}

function combineResults(results) {
  const items = []
  const seen = new Set()
  for (const result of results) {
    for (const item of result.items || []) {
      if (!item?.token || seen.has(item.token)) continue
      seen.add(item.token)
      items.push(item)
    }
  }
  items.sort((a, b) => sourceScore(b) - sourceScore(a))
  return items.slice(0, 30)
}

export async function searchSubtitles(input = {}) {
  const query = normalizeQuery(input.code || input.keyword || input.q)
  if (!query) throw makeError('缺少番号或关键词', 400)
  const requested = text(input.source).toLowerCase()
  const sources = requested === 'xunlei' || requested === 'subtitlecat'
    ? [requested]
    : ['xunlei', 'subtitlecat']
  const cacheKey = `${query}:${sources.join('+')}`
  const cached = searchCache.get(cacheKey)
  if (cached && cached.expires > Date.now()) return cached.value

  const results = await Promise.all(sources.map((source) => runSource(source, query)))
  const value = {
    query,
    items: combineResults(results),
    errors: results.map((result) => result.error).filter(Boolean),
    sources: Object.fromEntries(results.map((result) => [result.source, result.items.length])),
  }
  searchCache.set(cacheKey, { value, expires: Date.now() + SEARCH_CACHE_TTL_MS })
  if (searchCache.size > SEARCH_CACHE_MAX) {
    const first = searchCache.keys().next().value
    if (first !== undefined) searchCache.delete(first)
  }
  return value
}

export async function fetchSubtitleByToken(token) {
  const payload = verifyToken(token)
  if (!payload.u) throw makeError('字幕令牌缺少地址', 403)
  const { text: content } = await fetchAllowedText(payload.u, { timeoutMs: 25000 })
  return {
    content,
    filename: text(payload.name) || 'subtitle.srt',
    format: text(payload.format) || 'srt',
  }
}

export const __test = {
  normalizeQuery,
  parseSubtitleCatSearch,
  parseSubtitleCatDetail,
  isAllowedSubtitleHost,
  signToken,
  verifyToken,
}
