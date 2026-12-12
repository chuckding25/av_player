/**
 * JAV 影视库 —— DeepSeek Harness 插件（宿主半边）
 *
 * 复刻 AvPlay 2.2.0 的核心数据能力：
 *   - JavDB 移动端 API（jdforrepam.com）的签名、请求、缓存与错误处理
 *   - 同源路由代理：影片列表 / 搜索 / 详情 / 磁力 / 排行 / 标签 / 评论 / 在线播放源检测
 *   - 图片代理（绕过防盗链）与 HLS 流代理（m3u8 重写）
 *
 * 路由前缀：
 *   /plugins/dsh-jav/api      JSON API
 *   /plugins/dsh-jav/image    封面 / 剧照代理
 *   /plugins/dsh-jav/stream   HLS 代理（m3u8 内地址重写）
 *   /plugins/dsh-jav/assets   hls.min.js
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { get115Service, handle115Api, STREAM_PREFIX as STREAM_115_PREFIX } from './115.js'
import { searchSubtitles, fetchSubtitleByToken } from './subtitles.js'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROUTE_PREFIX = '/plugins/dsh-jav'
const API_PREFIX = ROUTE_PREFIX + '/api'
const IMAGE_PREFIX = ROUTE_PREFIX + '/image'
const STREAM_PREFIX = ROUTE_PREFIX + '/stream'
const ASSET_PREFIX = ROUTE_PREFIX + '/assets'

const JAVDB_DEFAULT_BASE = 'https://jdforrepam.com'
const AVDB_API_BASE = 'https://avdbapi.com'
const MEMOJAV_BASE = 'https://memojav.org'
const JAVMENU_BASE = 'https://javmenu.com'
const JABLE_BASE = 'https://jable.tv'
const MISSAV_BASE = 'https://missav.ai'
const MISSAV_BASES = ['https://missav.ai', 'https://missav.ws', 'https://missav.com']
const JAVGG_BASE = 'https://javgg.net'
const JAVGURU_BASE = 'https://jav.guru'
const AV01_BASE = 'https://www.av01.media'
// javdb-cli 的 bootstrap 线路：前两个是 App 动态 API 域名，通常明显快于 jdforrepam.com。
const JAVDB_HOSTS = [
  'https://apidd.spthgb.com',
  'https://apidd.czssdgz.com',
  'https://jdforrepam.com',
  'https://javdb.com',
]
// 2026-11-12 起 App API 的 /api/v2/search 与 /api/v4/movies/{id} 开始强制 JWT 登录。
// 未登录时退回公开网页版详情 / 检索页（javdb581.com 与 javdb580.com 互为镜像）。
// 2026-12-11 实测：javdb580.com 已彻底失效（每个请求都 ECONNRESET，约 80–240ms 即失败），
// 备用站换成 javdb582.com（同一份页面，且往往比 581 更快：实测 335ms vs 1181ms）。
const JAVDB_WEB_HOSTS = ['https://javdb581.com', 'https://javdb582.com']
const JAVDB_SESSION_FILE = path.join(PLUGIN_DIR, '.data', 'javdb-session.json')
// 「我的关注」：订阅源列表 + 每个源上次看到的作品 id 水位。
// 存在插件私有目录（不进客户端），和登录态一样只落本机。
const FOLLOW_STORE_FILE = path.join(PLUGIN_DIR, '.data', 'follow-sources.json')
const PUBLIC_PARAMS = {
  app_channel: 'official',
  // 2026-12-11 核对官方仓库 bdvajstudio/javdb：最新版是 v1.9.44（构建 21，APK 名 jdb_official_v1.9.44.21.apk）。
  // 但**改版本号并不能恢复任何功能**：实测 1.9.28 / 1.9.40 / 1.9.43 / 1.9.44 / 1.9.44|1 / 1.9.45 / 2.0.0
  // 全部拿到同样的 UpgradeRequired，且服务端返回的 settings.VERSION 恒为 "1.9.44|1"。
  // 更关键的是：**用不存在的账号、故意错误的密码，返回的也是 UpgradeRequired** ——
  // 说明服务端在「校验密码之前」就拦下了所有登录请求，这不是版本或账号问题。
  // 签名算法仍然有效（不带 jdsignature 会得到 ParameterInvalid，带上就变成 JWTVerificationError）。
  // 结论：App API 只剩 /api/v1/movies/latest 匿名可用，登录通道已被上游关闭。
  app_version: '1.9.44',
  app_version_number: '21',
  platform: 'android',
  system_version: '13',
  device_model: 'Pixel 6',
  device_name: 'Pixel',
  device_uuid: crypto.randomUUID(),
}

// JavDB App API 登录态只保存在宿主机插件私有目录，token 不下发客户端。
let javdbSession = null

function loadJavdbSession() {
  try {
    const raw = fs.readFileSync(JAVDB_SESSION_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
      javdbSession = {
        username: typeof parsed.username === 'string' ? parsed.username : '',
        token: parsed.token.trim(),
        savedAt: Number(parsed.savedAt) || 0,
      }
    }
  } catch {
    javdbSession = null
  }
}

function persistJavdbSession(session) {
  javdbSession = session
  try {
    fs.mkdirSync(path.dirname(JAVDB_SESSION_FILE), { recursive: true })
    if (session) fs.writeFileSync(JAVDB_SESSION_FILE, JSON.stringify(session, null, 2), 'utf8')
    else if (fs.existsSync(JAVDB_SESSION_FILE)) fs.unlinkSync(JAVDB_SESSION_FILE)
  } catch (error) {
    log('JavDB 登录态写入失败：' + (error?.message || error))
  }
}

function javdbAuthToken() {
  return javdbSession && typeof javdbSession.token === 'string' ? javdbSession.token : ''
}

loadJavdbSession()
const JAVDB_PART1 =
  '71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa'
const JAVDB_PART2 = 'lpw6vgqzsp'

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const UA_API = 'Dart/3.5 (dart:io)'
const MAX_BODY_BYTES = 2 * 1024 * 1024

const CATEGORY_API_TYPES = {
  censored: 0,
  uncensored: 1,
  western: 2,
  fc2: 3,
  anime: 4,
}

// 网页排行榜的分类参数（App API 的 type 与网页 t 不是同一套枚举）。
const RANKING_WEB_TYPES = {
  censored: 'censored',
  uncensored: 'uncensored',
  western: 'western',
  fc2: 'fc2',
  anime: 'anime',
}

function rankingsWebPath(category, period, page) {
  const params = new URLSearchParams()
  params.set('p', period)
  params.set('t', RANKING_WEB_TYPES[category] || 'censored')
  if (page > 1) params.set('page', String(page))
  return '/rankings/movies?' + params.toString()
}

// 网页排行榜只在匿名状态开放「有码 / 欧美」；「无码 / FC2」会 302 到登录页，
// 而 t=anime 这种不存在的参数会静默回落到有码榜。必须按标题核对拿到的到底是哪个榜，
// 否则又会出现「排行榜里全是别的分区」的问题。
const RANKING_WEB_TITLES = {
  censored: /有碼排行/,
  uncensored: /無碼排行/,
  western: /歐美排行/,
  fc2: /fc2.*排行/i,
  anime: /動漫.*排行/,
}

const RANKING_CATEGORY_LABELS = {
  censored: '有码',
  uncensored: '无码',
  western: '欧美',
  fc2: 'FC2',
  anime: '动漫',
}

function rankingWebPage(category, html) {
  const title = htmlToText((/<title>([\s\S]*?)<\/title>/.exec(String(html)) || [])[1] || '').trim()
  if (/^登入/.test(title)) return { ok: false, reason: 'login' }
  const expected = RANKING_WEB_TITLES[category]
  if (expected && !expected.test(title)) return { ok: false, reason: 'mismatch' }
  return { ok: true }
}

let hlsBuffer = null
let artplayerBuffer = null
let activeApiHost = ''
let hostProbeAt = 0
let hostProbePromise = null

// App API 鉴权冷却：详情 / 磁力在匿名态下必然先拿到「請登錄帳號」再退回网页，
// 这一趟白跑实测 550–800ms（DNS + TLS + 一次 200 往返），每个接口都要付一次。
// 一旦确认某个接口在**当前登录态下**会被拒，就记下来冷却一段时间，
// 期间直接走网页，不再空转。登录 / 退出时清空（登录态变了，结论就不成立了）。
// 上游是否已整体关闭第三方登录通道（2026-12-11 起所有版本号都返回 UpgradeRequired）。
// 一旦观察到就记下来，界面可以直接说清「不是你没登录，是通道关了」。
let javdbUpgradeRequired = false
const API_AUTH_COOLDOWN_MS = 5 * 60 * 1000
const apiAuthBlockedAt = new Map()

function apiAuthBlocked(pathname) {
  const at = apiAuthBlockedAt.get(pathname)
  if (!at) return false
  if (Date.now() - at > API_AUTH_COOLDOWN_MS) {
    apiAuthBlockedAt.delete(pathname)
    return false
  }
  return true
}

function markApiAuthBlocked(pathname) {
  apiAuthBlockedAt.set(pathname, Date.now())
}

function clearApiAuthBlocked() {
  apiAuthBlockedAt.clear()
}

/**
 * 「App API 优先、鉴权失败退回网页」的统一入口。
 *
 * 背景：2026-11 起 JavDB 逐批把 App API 收紧到必须登录，而详情 / 磁力 / 检索 /
 * 排行榜 / 标签 / 评论都会在匿名态下先拿到「請登錄帳號」。每个接口原先各自写一段
 * try/catch，导致三件事只在个别接口上做到：
 *   1) 鉴权失败后记冷却，避免每次都先付一趟必失败的往返（实测 360–800ms）；
 *   2) 退回网页时走 cachedWebPage，与其它接口共享同一次抓取；
 *   3) 冷却期内直接走网页，不再空转。
 * 抽成一个函数后，任何新的「API 有网页兜底」接口只要调用它就能拿到全部三条行为。
 *
 * @param apiPath    App API 路径，同时作为冷却的键（例如 '/api/v4/movies'）
 * @param loadApi    调 App API 的 async 函数
 * @param loadWeb    退回网页的 async 函数（可选；不传则鉴权失败时原样抛出）
 * @returns {Promise<{ value: any, source: 'api'|'web', authRejected: boolean }>}
 */
async function withApiOrWeb(apiPath, loadApi, loadWeb) {
  const blocked = apiAuthBlocked(apiPath)
  if (!blocked) {
    try {
      return { value: await loadApi(), source: 'api', authRejected: false }
    } catch (error) {
      if (!isJavdbAuthError(error)) throw error
      markApiAuthBlocked(apiPath)
      // 记下「这个 token 被服务端拒了」，让设置页不再显示成已登录。
      if (javdbAuthToken()) {
        if (isJavdbUpgradeRequired(error)) javdbUpgradeRequired = true
        else markJavdbTokenRejected()
      }
      log(`${apiPath} 要求登录，改走网页兜底`)
      if (!loadWeb) {
        // 没有网页兜底：直接给可操作的提示，别把「請登錄帳號」原文抛给界面。
        const wrapped = new Error('需要登录 JavDB 才能使用该功能（设置 › JavDB 账号）')
        wrapped.javdbAction = 'JWTVerificationError'
        throw wrapped
      }
    }
  } else if (!loadWeb) {
    // 没有网页兜底、且 API 已知不可用：抛出可操作的登录提示（与 fail() 的改写口径一致）。
    const error = new Error('需要登录 JavDB 才能使用该功能（设置 › JavDB 账号）')
    error.javdbAction = 'JWTVerificationError'
    throw error
  }
  return { value: await loadWeb(), source: 'web', authRejected: true }
}

function log(message) {
  try {
    console.log('[dsh-jav] ' + message)
  } catch {
    /* ignore */
  }
}

// 115 的 Cookie / 索引 / 任务数据只写插件私有目录，不进入客户端静态资源。
const drive115 = get115Service({
  dataDir: path.join(PLUGIN_DIR, '.data'),
  log,
})

// ===== JavDB 签名 =====

function makeSignature() {
  const ts = Math.floor(Date.now() / 1000)
  const digest = crypto.createHash('md5').update(String(ts) + JAVDB_PART1).digest('hex')
  return `${ts}.${JAVDB_PART2}.${digest}`
}

function apiHeaders(includeAuth = true) {
  const headers = {
    'user-agent': UA_API,
    'accept-language': 'zh',
    accept: 'application/json',
    jdsignature: makeSignature(),
  }
  if (includeAuth && javdbAuthToken()) headers.authorization = 'Bearer ' + javdbAuthToken()
  return headers
}

// ===== JavDB 官方关注（following_tags）=====
//
// 2026-12-11 用真实账号实测确认：JavDB 的关注**就是一组 filter_by 掩码**，
// 演员 / 片商 / 系列 / 番号 / 标签全都走同一个接口，不存在独立的「关注演员」端点
// （/api/v1/actors/{id}/collect 等一律 404）。
//
//   GET    /api/v1/following_tags               → { following_tags: [{id, name, value, priority}] }
//   POST   /api/v1/following_tags               body: value=<掩码>&name=<显示名>  → 返回新建项
//   DELETE /api/v1/following_tags/{id}          → 删除
//   POST   /api/v1/following_tags/batch_push    body: tags=<JSON 数组字符串>
//   POST   /api/v1/following_tags/batch_destroy
//
// 实测样例（用户真实数据）：0:m:35e:m = Madonna 可下载、0:a:E2Z3M:: = 某演员、
// 0:t:m:212:: = 标签组合、@:t:c::: = 全站字幕。
// 掩码由 buildEntityFilterBy / buildTagFilterBy 生成，与浏览页用的是同一套，
// 所以「关注」与「按该条件浏览」看到的作品完全一致。

// 把关注类型 + id 转成 JavDB 的 filter_by 掩码。
function followMask(kind, id, type, filterKey = 'all') {
  const zone = Math.max(0, Math.min(4, Number(type) || 0))
  if (kind === 'tag') return buildTagFilterBy(zone, [id], filterKey)
  if (kind === 'code') return `${zone}:c:${id}:`
  const letter = ENTITY_FILTER_LETTER[kind]
  if (!letter) return ''
  const mains = filterKey === 'all' ? [] : [MAIN_FILTER_BY_KEY[filterKey]].filter(Boolean)
  return buildEntityFilterBy(kind, id, zone, mains)
}

// 从掩码反推关注类型与 id，用于把 JavDB 的关注列表映射回本地结构。
//
// 两种掩码的字段位置**不同**，不能按同一个下标取 id：
//   实体（演员/片商/系列/导演/番号）：`{zone}:{letter}:{id}[:{mains}::]`  → id 在第 3 段
//   标签：                          `{zone}:t:{main}:{ids}::`          → id 在第 4 段
// 早期版本按第 3 段统一取，导致 `0:t:m:212::` 被解析成 id='m'、
// `0:t::212::` 解析成 id=''（整条被丢弃）—— 26 个关注只剩 18 个就是这个原因。
function parseFollowMask(value) {
  const parts = String(value || '').split(':')
  if (parts.length < 3) return null
  // `@:t:c:::` 这类以 @ 开头的是全站维度关注（如「字幕」「可播放」），没有具体 id。
  if (String(parts[0]) === '@') {
    return { kind: 'special', id: parts.slice(1).filter(Boolean).join(':') || 'all', type: -1, letter: parts[1] || '' }
  }
  const zoneRaw = Number(parts[0])
  const zone = Number.isInteger(zoneRaw) && zoneRaw >= 0 && zoneRaw <= 4 ? zoneRaw : 0
  const letter = parts[1]
  if (!letter) return null
  if (letter === 't') {
    // 标签：id 在第 4 段（第 3 段是主筛选 c/m/p 等）。
    const id = text(parts[3])
    if (!id) return null
    // 主筛选也要带上：`0:t:m:212::`（含磁链）与 `0:t::212::`（全部）是两个不同的关注，
    // 只按 kind+id 去重会把其中一个吃掉（实测 26 个关注少了 3 个就是这个原因）。
    return { kind: 'tag', id, type: zone, filterKey: text(parts[2]) }
  }
  const id = text(parts[2])
  if (!id) return null
  const kind = Object.keys(ENTITY_FILTER_LETTER).find((k) => ENTITY_FILTER_LETTER[k] === letter) || ''
  // 实体掩码第 4 段是主筛选（m=c 含磁链 / c=字幕 / p=可播放）。
  const filterKey = text(parts[3])
  // 出版社（p）等不在六种关注类型里：标成 special 而不是丢掉，
  // 否则用户的关注会在列表里「凭空消失」，看起来像被我们删了。
  if (!kind) return { kind: 'special', id, type: zone, letter, filterKey }
  return { kind, id, type: zone, filterKey }
}

// 关注列表加缓存：它是「收藏页标已关注」「关注管理」「信息流刷新」三处共用的基础数据，
// 不加缓存的话每次都要多打一个请求（实测收藏页因此从 ~1s 变成串行两次往返）。
// 关注关系变化不频繁，5 分钟足够；写操作（关注/取消）会主动清掉它。
//
// 鉴权失败单独短缓存（2 分钟）：`cached()` 不缓存失败结果，否则 token 失效时
// 每次切类型都要白等一个完整往返（实测 1.2s × 每次）。这里把「被拒」也当成
// 一个短期结论缓存起来 —— 登录态一变就会清空，所以不会掩盖真实恢复。
let followingAuthFailedAt = 0
const FOLLOWING_AUTH_FAIL_TTL = 2 * 60 * 1000

async function fetchJavdbFollowing(options = {}) {
  if (!javdbAuthToken()) return []
  if (Date.now() - followingAuthFailedAt < FOLLOWING_AUTH_FAIL_TTL) return []
  const ttl = options.ttl ?? 5 * 60 * 1000
  if (ttl <= 0) return fetchJavdbFollowingUncached()
  return cached('following-tags', ttl, () => fetchJavdbFollowingUncached())
}

async function fetchJavdbFollowingUncached() {
  let data
  try {
    data = await javdbGet('/api/v1/following_tags', {}, { timeoutMs: 30000, retries: 0 })
  } catch (error) {
    if (isJavdbAuthError(error)) followingAuthFailedAt = Date.now()
    throw error
  }
  const list = Array.isArray(data?.following_tags) ? data.following_tags : []
  return list
    .map((item) => {
      const parsed = parseFollowMask(item?.value)
      return {
        remoteId: num(item?.id),
        name: text(item?.name),
        value: text(item?.value),
        priority: num(item?.priority),
        kind: parsed?.kind || '',
        id: parsed?.id || '',
        type: parsed?.type ?? 0,
        filterKey: parsed?.filterKey || '',
      }
    })
    .filter((item) => item.value)
}

async function addJavdbFollowing(mask, name) {
  if (!javdbAuthToken()) {
    const error = new Error('关注需要登录 JavDB（设置 › JavDB 账号）')
    error.javdbAction = 'JWTVerificationError'
    throw error
  }
  const data = await javdbPostForm('/api/v1/following_tags', { value: mask, name }, { timeoutMs: 30000, auth: true })
  return data
}

async function removeJavdbFollowing(remoteId) {
  if (!javdbAuthToken()) {
    const error = new Error('取消关注需要登录 JavDB（设置 › JavDB 账号）')
    error.javdbAction = 'JWTVerificationError'
    throw error
  }
  const host = await getApiHost()
  const target = buildUrl(host, '/api/v1/following_tags/' + encodeURIComponent(String(remoteId)))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30000)
  try {
    const response = await scheduleJavdbRequest(() => fetch(target, {
      method: 'DELETE',
      headers: apiHeaders(true),
      cache: 'no-store',
      signal: controller.signal,
    }))
    const buffer = await readBodyLimited(response, MAX_BODY_BYTES)
    let payload
    try { payload = JSON.parse(buffer.toString('utf8')) } catch { throw new Error('JavDB 取消关注响应格式异常') }
    if (!payload || payload.success !== 1) {
      const error = new Error(String(payload?.message || payload?.action || '取消关注失败'))
      error.javdbAction = payload?.action
      throw error
    }
    return payload.data ?? {}
  } finally {
    clearTimeout(timer)
  }
}

// ===== 我的关注：订阅源存储 =====
//
// 设计目标（用户需求原话）：「每个关注源就像一个订阅源，有更新就显示该源的内容，
// 类似微博/推特那种。早上打开发现桥本有菜更新了 1 部，信息流就显示更新 1 部；
// 下午再打开又更新 1 部，就再显示一条动态；没有更新就不显示。」
//
// 所以这里存两类信息：
//   1) sources[]：关注了谁（类型 + id + 名称 + 头像），以及该源的「水位」seenIds。
//   2) 水位语义：seenIds 是**上次刷新时该源已有的作品 id 集合**。
//      每次刷新拉第一页，凡是 id 不在 seenIds 里的就是「新作品」，
//      然后把 seenIds 更新为「当前第一页的 id ∪ 旧 seenIds」，并把新作品记进 feed[]。
// 这样「两次打开之间新增了哪些」就是天然增量，不需要轮询全量。
const FOLLOW_KINDS = new Set(['actor', 'maker', 'series', 'director', 'tag', 'code'])
// special 只用于承接 JavDB 上那些不属于六类的关注（出版社、全站字幕等），
// 允许展示与取消，但不接受用户新建（没有对应的实体页面）。
const FOLLOW_DISPLAY_KINDS = new Set([...FOLLOW_KINDS, 'special'])
const FOLLOW_SEEN_LIMIT = 400        // 每个源记住多少个已见 id（够覆盖第一页翻动）
const FOLLOW_FEED_LIMIT = 300        // 信息流最多保留多少条动态
let followStore = null

// 允许外部（测试 / 手动编辑文件后）丢弃内存缓存，下次重新读盘。
function reloadFollowStore() {
  followStore = null
  return loadFollowStore()
}

function loadFollowStore() {
  if (followStore) return followStore
  try {
    const raw = fs.readFileSync(FOLLOW_STORE_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    followStore = {
      sources: Array.isArray(parsed?.sources) ? parsed.sources : [],
      feed: Array.isArray(parsed?.feed) ? parsed.feed : [],
      updatedAt: Number(parsed?.updatedAt) || 0,
    }
  } catch {
    followStore = { sources: [], feed: [], updatedAt: 0 }
  }
  return followStore
}

function saveFollowStore() {
  const store = loadFollowStore()
  store.updatedAt = Date.now()
  try {
    fs.mkdirSync(path.dirname(FOLLOW_STORE_FILE), { recursive: true })
    fs.writeFileSync(FOLLOW_STORE_FILE, JSON.stringify(store, null, 2), 'utf8')
  } catch (error) {
    log('保存关注源失败：' + (error?.message || error))
  }
  return store
}

// 关注源的稳定标识：类型 + id + 主筛选。
// 主筛选必须算进去 —— JavDB 允许「同一演员，一个只看有磁链、一个看全部」两条关注，
// 只按 kind:id 去重会把它们合并成一条。
function followKey(kind, id, filterKey) {
  const base = String(kind || '') + ':' + String(id || '')
  return filterKey ? base + '@' + String(filterKey) : base
}

function normalizeFollowSource(input) {
  const kind = text(input?.kind)
  const id = text(input?.id)
  if (!FOLLOW_KINDS.has(kind) || !id) return null
  return {
    kind,
    id,
    name: text(input?.name) || id,
    avatar: text(input?.avatar),
    // 番号/标签可能带分区，翻页时要用。
    type: Number.isInteger(Number(input?.type)) ? Math.max(0, Math.min(4, Number(input.type))) : 0,
    addedAt: Number(input?.addedAt) || Date.now(),
    seenIds: Array.isArray(input?.seenIds) ? input.seenIds.filter((x) => typeof x === 'string').slice(0, FOLLOW_SEEN_LIMIT) : [],
    lastCheckedAt: Number(input?.lastCheckedAt) || 0,
    lastNewCount: Number(input?.lastNewCount) || 0,
  }
}

function listFollowSources() {
  const store = loadFollowStore()
  return store.sources.map((item) => normalizeFollowSource(item)).filter(Boolean)
}

function findFollowSource(kind, id) {
  return listFollowSources().find((item) => item.kind === kind && item.id === id) || null
}

function addFollowSource(input) {
  const source = normalizeFollowSource(input)
  if (!source) throw new Error('关注类型或 id 无效')
  const store = loadFollowStore()
  const exists = store.sources.findIndex((item) => item.kind === source.kind && item.id === source.id)
  if (exists >= 0) {
    // 已关注：只更新展示用的元信息，不重置水位（否则会把历史当成新更新）。
    store.sources[exists] = { ...store.sources[exists], name: source.name, avatar: source.avatar }
  } else {
    store.sources.push(source)
  }
  saveFollowStore()
  return findFollowSource(source.kind, source.id)
}

function removeFollowSource(kind, id) {
  const store = loadFollowStore()
  const before = store.sources.length
  store.sources = store.sources.filter((item) => !(item.kind === kind && item.id === id))
  // 同时清掉该源产生的信息流条目，避免「取消关注后还在信息流里出现」。
  store.feed = store.feed.filter((item) => !(item.kind === kind && item.sourceId === id))
  saveFollowStore()
  return before !== store.sources.length
}

// ===== 缓存与单飞 =====

const cache = new Map()
const inflight = new Map()
const CACHE_MAX = 240

// JavDB 会对频繁 / 大规模请求做风控与封号检查：所有 App API 请求统一串行限速，
// 正常情况下 500ms 内最多发出 1 个请求，配合下面的缓存避免重复拉取。
const JAVDB_MIN_INTERVAL_MS = 500
let javdbRequestChain = Promise.resolve()
let javdbLastRequestAt = 0

function scheduleJavdbRequest(task) {
  const run = async () => {
    const wait = Math.max(0, javdbLastRequestAt + JAVDB_MIN_INTERVAL_MS - Date.now())
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    javdbLastRequestAt = Date.now()
    return task()
  }
  const result = javdbRequestChain.then(run, run)
  javdbRequestChain = result.then(() => undefined, () => undefined)
  return result
}

function cacheGet(key) {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (entry.expires <= Date.now()) {
    cache.delete(key)
    return undefined
  }
  return entry.value
}

function cacheSet(key, value, ttlMs) {
  if (cache.size >= CACHE_MAX) {
    const first = cache.keys().next().value
    if (first !== undefined) cache.delete(first)
  }
  cache.set(key, { value, expires: Date.now() + ttlMs })
}

function cachedDetailValue(id) {
  const keys = [`detail:${id}:${javdbAuthToken() ? 'auth' : 'anon'}`, `detail:${id}:auth`, `detail:${id}:anon`, `detail:${id}`]
  for (const key of keys) {
    const value = cacheGet(key)
    if (value && typeof value === 'object' && value.id === id) return value
  }
  return null
}

async function cached(key, ttlMs, loader) {
  const hit = cacheGet(key)
  if (hit !== undefined) return hit
  if (inflight.has(key)) return inflight.get(key)
  const promise = (async () => {
    try {
      const value = await loader()
      cacheSet(key, value, ttlMs)
      return value
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, promise)
  return promise
}

// ===== 请求 JavDB API =====

function buildUrl(baseUrl, pathname, params) {
  const url = new URL(pathname, baseUrl)
  for (const [key, value] of Object.entries(PUBLIC_PARAMS)) {
    url.searchParams.set(key, String(value))
  }
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue
      url.searchParams.set(key, String(value))
    }
  }
  return url.toString()
}

function isConnectionError(error) {
  const text = String(error?.message || error)
  return (
    error?.name === 'AbortError' ||
    /fetch failed|network|socket|ECONN|ETIMEDOUT|timeout|连接|超时/i.test(text)
  )
}

async function probeHost(host) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  const startedAt = Date.now()
  try {
    const url = new URL('/api/v1/startup', host)
    for (const [key, value] of Object.entries(PUBLIC_PARAMS)) {
      url.searchParams.set(key, String(value))
    }
    const response = await fetch(url.toString(), {
      headers: apiHeaders(false),
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const buffer = await readBodyLimited(response, 1024 * 1024)
    const payload = JSON.parse(buffer.toString('utf8'))
    if (!payload || payload.success !== 1) throw new Error(payload?.message || 'startup failed')
    return { host, latency: Date.now() - startedAt }
  } finally {
    clearTimeout(timer)
  }
}

async function selectApiHost(force) {
  if (!force && activeApiHost && Date.now() - hostProbeAt < 10 * 60 * 1000) return activeApiHost
  if (hostProbePromise) return hostProbePromise
  hostProbePromise = (async () => {
    // 采用 Promise.any：第一个成功返回的线路立即采用，避免被 javdb.com 等慢线路拖住首屏。
    try {
      const selected = await Promise.any(JAVDB_HOSTS.map((host) => probeHost(host)))
      activeApiHost = selected.host
      hostProbeAt = Date.now()
      log(`API 线路已选择 ${selected.host}（${selected.latency}ms）`)
    } catch {
      activeApiHost = JAVDB_DEFAULT_BASE
      hostProbeAt = Date.now()
      log('API 线路探测全部失败，回退到 ' + JAVDB_DEFAULT_BASE)
    }
    return activeApiHost
  })().finally(() => {
    hostProbePromise = null
  })
  return hostProbePromise
}

async function getApiHost() {
  return activeApiHost || selectApiHost(false)
}

async function readBodyLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > maxBytes) throw new Error('响应体过大')
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = Buffer.from(value)
    size += chunk.length
    if (size > maxBytes) {
      try {
        await reader.cancel()
      } catch {
        /* ignore */
      }
      throw new Error('响应体过大')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// 第三方在线播放站抓取：只用于公开的番号搜索结果/播放页。
async function fetchExternalText(target, options = {}) {
  const controller = new AbortController()
  const timeoutMs = options.timeoutMs ?? 18000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(target, {
      headers: Object.assign(
        {
          'user-agent': UA_DESKTOP,
          accept: options.accept || 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6',
        },
        options.headers || {},
      ),
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    })
    const buffer = await readBodyLimited(response, options.maxBytes ?? 4 * 1024 * 1024)
    return {
      status: response.status,
      ok: response.ok,
      text: buffer.toString('utf8'),
      finalUrl: response.url || String(target),
      contentType: (response.headers.get('content-type') || '').toLowerCase(),
    }
  } finally {
    clearTimeout(timer)
  }
}

// MissAV 的页面服务器会返回 Cloudflare 挑战；普通 fetch 无法执行 JS。
// 这里用本机 Chrome（隐藏窗口）过一次挑战，然后通过 CDP 读取 DOM。
let chromeQueue = Promise.resolve()

function findChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
  return candidates.find((candidate) => {
    try { return fs.existsSync(candidate) } catch { return false }
  }) || ''
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForValue(loader, timeoutMs, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await loader()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await delay(intervalMs)
  }
  throw lastError || new Error('等待超时')
}

// 页面里只出现两种形态的播放地址：明文 surrit.com/<uuid>，或 missav 混淆过的
// m3u8|a|b|c|d|e|com|surrit|https|video（5 段 hex 反序拼成 UUID）。
const SURRIT_PLAIN_RE = /surrit\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
const SURRIT_PACKED_RE = /m3u8\|([a-f0-9]+)\|([a-f0-9]+)\|([a-f0-9]+)\|([a-f0-9]+)\|([a-f0-9]+)\|com\|surrit\|https\|video/i

function surritUuidFromHtml(html) {
  const text = String(html || '').replace(/\\\//g, '/').replace(/\\u0026/gi, '&')
  const direct = text.match(SURRIT_PLAIN_RE)
  if (direct) return direct[1]
  const packed = text.match(SURRIT_PACKED_RE)
  if (packed) return [packed[5], packed[4], packed[3], packed[2], packed[1]].join('-')
  return ''
}

// 同一套正则在页面内跑一遍：只把 UUID（几十字节）传回宿主，
// 不再每轮把 300KB 的 outerHTML 通过 CDP 搬一次（那是检测慢的主因）。
function missAvProbeExpression() {
  return 'JSON.stringify((function(){'
    + 'var html=document.documentElement.outerHTML;'
    + 'var text=html.split("\\\\/").join("/").replace(/\\\\u0026/gi,"&");'
    + 'var plain=text.match(new RegExp(' + JSON.stringify(SURRIT_PLAIN_RE.source) + ',"i"));'
    + 'var packed=text.match(new RegExp(' + JSON.stringify(SURRIT_PACKED_RE.source) + ',"i"));'
    + 'return {url:location.href,ready:document.readyState,'
    + 'challenge:/Just a moment|challenge-platform|正在进行安全验证|安全验证/i.test((document.title||"")+(document.body?document.body.innerText.slice(0,400):"")),'
    + 'uuid:plain?plain[1]:(packed?[packed[5],packed[4],packed[3],packed[2],packed[1]].join("-"):"")};'
    + '})())'
}

// MissAV 同一番号会有多个版本页，后缀不同、播放地址（surrit UUID）也不同：
//   无后缀            = 有码
//   -uncensored-leak  = 无码破解（流出）
// 两个地址并发探测；后缀不存在时站点会跳回无后缀页，靠 UUID 去重兜掉重复线路。
const MISSAV_VARIANTS = [
  { key: 'censored', suffix: '', label: '有码' },
  { key: 'uncensored-leak', suffix: '-uncensored-leak', label: '无码破解' },
]

function missAvPageUrl(base, code, variant) {
  return `${base}/cn/${encodeURIComponent(String(code).toLowerCase())}${variant.suffix}`
}

// 从 HLS master playlist 里读分辨率档位，给详情页线路提示用。
function parseHlsResolutions(text) {
  const heights = new Set()
  for (const match of String(text).matchAll(/#EXT-X-STREAM-INF:([^\r\n]*)/gi)) {
    const resolution = /RESOLUTION=(\d+)x(\d+)/i.exec(match[1])
    if (resolution) heights.add(Number(resolution[2]))
  }
  if (!heights.size) {
    // 有些 playlist 不写 RESOLUTION，退而从子 playlist 路径（/720p/video.m3u8）推断。
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const named = /(?:^|\/)(\d{3,4})p(?:\/|\.m3u8)/i.exec(line)
      if (named) heights.add(Number(named[1]))
    }
  }
  return [...heights]
    .filter((height) => Number.isFinite(height) && height > 0)
    .sort((a, b) => b - a)
    .map((height) => height + 'P')
}

async function surritResolutions(uuid) {
  try {
    const result = await curlFetchSurrit(`https://surrit.com/${uuid}/playlist.m3u8`, '', 6)
    if (result.status >= 400) return []
    const playlist = result.body.toString('utf8')
    if (!playlist.trimStart().startsWith('#EXTM3U')) return []
    return parseHlsResolutions(playlist)
  } catch {
    return []
  }
}

function missAvItem(hit, resolutions) {
  return {
    id: `missav-${hit.variant.key}`,
    label: hit.variant.label,
    detail: resolutions.length ? resolutions.join(' / ') : 'HLS',
    variant: hit.variant.key,
    directUrl: `https://surrit.com/${hit.uuid}/playlist.m3u8`,
    kind: 'hls',
    provider: 'MissAV',
  }
}

function dedupeMissAvHits(hits) {
  const seen = new Set()
  const unique = []
  for (const hit of hits) {
    if (!hit || !hit.uuid || seen.has(hit.uuid)) continue
    seen.add(hit.uuid)
    unique.push(hit)
  }
  return unique
}

async function buildMissAvProvider(hits) {
  const items = await Promise.all(hits.map(async (hit) => missAvItem(hit, await surritResolutions(hit.uuid))))
  return { key: 'missav', name: 'MissAV', items, error: '' }
}

async function probeMissAvVariant(base, code, variant) {
  try {
    const pageUrl = missAvPageUrl(base, code, variant)
    // MissAV 的页面基本都带 Cloudflare 挑战，普通请求拿不到播放地址；
    // 这里只当「万一没挑战」的快速通道，预算给短一些，失败就交给 Chrome。
    const result = await fetchExternalText(pageUrl, {
      timeoutMs: 3000,
      maxBytes: 4 * 1024 * 1024,
      headers: { referer: base + '/' },
    })
    if (!result.ok) return null
    const uuid = surritUuidFromHtml(result.text)
    return uuid ? { variant, uuid, pageUrl: result.finalUrl || pageUrl } : null
  } catch {
    return null
  }
}

// 读单个标签页，轮询直到拿到 surrit UUID（或超时）
async function readMissAvPage(target, timeoutMs) {
  let ws = null
  try {
    ws = new WebSocket(target.webSocketDebuggerUrl)
    let nextId = 0
    const pending = new Map()
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
          pending.get(message.id)(message)
          pending.delete(message.id)
        }
      } catch { /* ignore */ }
    }
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = reject
    })
    const send = (method, params = {}) => new Promise((resolve) => {
      const id = ++nextId
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
    // 页面导航/重定向期间执行上下文会被销毁，Runtime.evaluate 可能永不返回。
    const sendSafe = (method, params = {}, ms = 5000) => Promise.race([
      send(method, params),
      delay(ms).then(() => null),
    ])
    await sendSafe('Runtime.enable', {}, 4000)
    const probeExpr = missAvProbeExpression()
    const startedAt = Date.now()
    let missed = 0
    let lastUrl = target.url || ''
    while (Date.now() - startedAt < timeoutMs) {
      const result = await sendSafe('Runtime.evaluate', { expression: probeExpr, returnByValue: true }, 4000)
      const raw = result?.result?.result?.value
      let state = null
      try { state = typeof raw === 'string' ? JSON.parse(raw) : null } catch { /* ignore */ }
      if (state) {
        if (state.url) lastUrl = state.url
        if (!state.challenge) {
          // UUID 通常在 DOMContentLoaded 之后就有了，不必等 complete。
          if (state.uuid) return { url: lastUrl, uuid: state.uuid }
          // 页面已加载完、不是挑战页、连续两次都没有播放地址：这一版不存在，别死等。
          if (state.ready === 'complete') {
            missed += 1
            if (missed >= 2) break
          }
        }
      }
      await delay(500)
    }
    return { url: lastUrl, uuid: '' }
  } finally {
    try { if (ws) ws.close() } catch { /* ignore */ }
  }
}

// 按版本页的最终地址判断它属于哪一版（后缀不存在时站点会跳回无后缀页）。
function missAvVariantFromUrl(value) {
  const path = String(value || '').toLowerCase()
  return path.includes('-uncensored-leak') ? MISSAV_VARIANTS[1] : MISSAV_VARIANTS[0]
}

// 在已启动的 Chrome 里再开一个标签页（重试被 Cloudflare 卡住的版本页用）。
async function openMissAvTab(port, url) {
  const endpoint = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`
  for (const method of ['PUT', 'GET']) {
    try {
      const response = await fetch(endpoint, { method, signal: AbortSignal.timeout(5000) })
      if (!response.ok) continue
      const target = await response.json()
      if (target && target.webSocketDebuggerUrl) return target
    } catch { /* 换下一个 method */ }
  }
  return null
}

async function fetchMissAvViaChrome(code) {
  const run = async () => {
    const chrome = findChromePath()
    if (!chrome) throw new Error('未找到本机 Chrome，MissAV 无法通过 Cloudflare')
    const profileDir = path.join(os.tmpdir(), 'dsh-jav-missav-chrome')
    try { fs.mkdirSync(profileDir, { recursive: true }) } catch { /* ignore */ }
    const portFile = path.join(profileDir, 'DevToolsActivePort')
    try { fs.rmSync(portFile, { force: true }) } catch { /* ignore */ }
    // 两个版本页一次开成两个标签页，之后再并行读取 —— 不用导航、也不用判断
    // 「是否真的换了页」，从根上避免把上一个版本页的 UUID 当成这一版的结果。
    const pageUrls = MISSAV_VARIANTS.map((variant) => missAvPageUrl(MISSAV_BASE, code, variant))
    const child = spawn(chrome, [
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-blink-features=AutomationControlled',
      '--window-position=-32000,-32000',
      '--window-size=800,600',
      ...pageUrls,
    ], { stdio: 'ignore', windowsHide: true })
    try {
      const port = await waitForValue(async () => {
        if (!fs.existsSync(portFile)) return 0
        const text = fs.readFileSync(portFile, 'utf8').trim()
        const value = Number(text.split(/\r?\n/)[0])
        return Number.isFinite(value) && value > 0 ? value : 0
      }, 15000)
      const targets = await waitForValue(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) })
        if (!response.ok) return null
        const list = await response.json()
        const pages = (list || []).filter((item) => item.type === 'page' && /missav\./i.test(item.url || ''))
        // 同一份 profile 可能残留上一次检测的标签页：优先只读本番号的页面。
        const lowerCode = String(code).toLowerCase()
        const mine = pages.filter((item) => String(item.url || '').toLowerCase().includes(lowerCode))
        const picked = (mine.length ? mine : pages).slice(0, 6)
        return picked.length ? picked : null
      }, 18000)
      // 两个版本页一起读，等齐为止：被 Cloudflare 挡住的版本页往往要过完挑战
      // （实测 10 秒左右）才出播放地址，提前收工就会少一条「无码破解」线路。
      const requested = new Map(targets.map((target) => [target.webSocketDebuggerUrl, missAvVariantFromUrl(target.url)]))
      const settled = await Promise.all(targets.map((target) => readMissAvPage(target, 15000)))
      const lowerCode = String(code).toLowerCase()
      const hits = []
      const stalled = []
      settled.forEach((entry, index) => {
        const target = targets[index]
        const wantVariant = requested.get(target.webSocketDebuggerUrl) || MISSAV_VARIANTS[0]
        // 完全没读到地址，说明这一页被 Cloudflare 卡住了（不是「后缀不存在跳回原页」）。
        if (!entry || !entry.uuid) {
          stalled.push(wantVariant)
          return
        }
        // 同一份 profile 可能残留上一次检测的标签页，番号对不上的一律不要。
        if (!String(entry.url || '').toLowerCase().includes(lowerCode)) return
        hits.push({ variant: missAvVariantFromUrl(entry.url), uuid: entry.uuid, pageUrl: entry.url })
      })
      // 有命中、但某个版本被卡住：复用这个已经放行的会话再开一次标签页。
      // 实测同一 profile 的第二次访问通常一两秒就出地址，比一直干等更划算。
      if (hits.length && stalled.length) {
        const retried = await Promise.all(stalled.map(async (variant) => {
          const target = await openMissAvTab(port, missAvPageUrl(MISSAV_BASE, code, variant))
          if (!target) return null
          const entry = await readMissAvPage(target, 12000)
          return entry && entry.uuid ? { variant: missAvVariantFromUrl(entry.url), uuid: entry.uuid, pageUrl: entry.url } : null
        }))
        for (const item of retried) {
          if (item) hits.push(item)
        }
      }
      return hits
    } finally {
      try { child.kill() } catch { /* ignore */ }
    }
  }
  const queued = chromeQueue.then(run, run)
  chromeQueue = queued.catch(() => {})
  return queued
}

async function detectMissAvSources(code) {
  const startedAt = Date.now()
  // 三个域名 × 三个版本页全部同时发，最慢也就一个超时（原来按域名串行要 3 倍）。
  const perBase = await Promise.all(MISSAV_BASES.map((base) =>
    Promise.all(MISSAV_VARIANTS.map((variant) => probeMissAvVariant(base, code, variant))),
  ))
  // 按 MISSAV_BASES 顺序合并：同一个版本只取第一个命中的域名，同一 UUID 只留一条。
  const takenVariants = new Set()
  const takenUuids = new Set()
  const httpHits = []
  for (const probes of perBase) {
    for (const hit of probes) {
      if (!hit || takenVariants.has(hit.variant.key) || takenUuids.has(hit.uuid)) continue
      takenVariants.add(hit.variant.key)
      takenUuids.add(hit.uuid)
      httpHits.push(hit)
    }
  }
  if (httpHits.length) {
    log(`MissAV ${code} 普通请求命中 ${httpHits.length}/${MISSAV_VARIANTS.length} 个版本（${Date.now() - startedAt}ms）`)
    return buildMissAvProvider(httpHits)
  }
  log(`MissAV ${code} 普通请求无命中，转 Chrome 兜底（${Date.now() - startedAt}ms）`)
  // Cloudflare 挑战页没有 surrit；用本机 Chrome 逐个版本读 DOM。
  const chromeHits = dedupeMissAvHits(await fetchMissAvViaChrome(code))
  log(`MissAV ${code} Chrome 兜底命中 ${chromeHits.length}/${MISSAV_VARIANTS.length} 个版本（${Date.now() - startedAt}ms）`)
  if (!chromeHits.length) throw new Error('MissAV 未找到播放地址')
  return buildMissAvProvider(chromeHits)
}

function shortProviderError(error) {
  const value = String(error?.message || error || '')
  if (/abort|timeout|timed out/i.test(value)) return '连接超时'
  if (/fetch failed|network|ECONN|socket/i.test(value)) return '网络连接失败'
  return value.slice(0, 120) || '检测失败'
}

function avdbTypeLabel(value) {
  const raw = text(value)
  const key = raw.toLowerCase()
  const labels = {
    'english subtitle': '英文字幕',
    'chinese subtitle': '中文字幕',
    'chinese subtitles': '中文字幕',
    'censored': '有码',
    'uncensored': '无码',
    'leaked': '流出',
    'reduction': '无码破坏',
    'fc2': 'FC2',
  }
  return labels[key] || raw || '线路'
}

function avdbEpisodeEntries(video, deriveSlug = false) {
  const entries = []
  const pushEntry = (serverName, name, entry) => {
    if (!entry) return
    const embedUrl = text(entry.link_embed ?? entry.linkEmbed ?? entry.url)
    if (!embedUrl) return
    entries.push({
      serverName: text(serverName) || '线路',
      name: text(name),
      embedUrl,
    })
  }
  const groups = Array.isArray(video?.episodes)
    ? video.episodes
    : video?.episodes && typeof video.episodes === 'object'
      ? [video.episodes]
      : []
  for (const group of groups) {
    const serverName = group?.server_name ?? group?.serverName ?? '线路'
    const data = group?.server_data ?? group?.serverData
    if (Array.isArray(data)) {
      data.forEach((entry, index) => pushEntry(serverName, entry?.name || '线路 ' + (index + 1), entry))
    } else if (data && typeof data === 'object') {
      Object.entries(data).forEach(([name, entry]) => pushEntry(serverName, name, entry))
    }
  }
  // 兼容传统 MacCMS 的 vod_play_url: "名称$链接#名称$链接"
  if (!entries.length) {
    const raw = text(video?.vod_play_url)
    if (raw) {
      raw.split('#').forEach((part, index) => {
        const pieces = part.split('$')
        if (pieces.length < 2) return
        pushEntry('线路', pieces[0] || '线路 ' + (index + 1), { url: pieces.slice(1).join('$') })
      })
    }
  }
  // 列表接口不返回 link_embed，但 slug 与播放页路径一一对应，可据此拼出播放页。
  if (!entries.length && deriveSlug) {
    const slug = text(video?.slug) || text(video?.movie_code).toLowerCase()
    if (slug) {
      const group = Array.isArray(video?.episodes) ? video.episodes[0] : video?.episodes
      entries.push({
        serverName: text(group?.server_name) || 'VIP #1',
        name: 'Full',
        embedUrl: `https://upload18.org/play/index/${encodeURIComponent(slug)}`,
      })
    }
  }
  return entries
}

function parseAvdbPayload(payload, code, deriveSlug) {
  const list = Array.isArray(payload?.list) ? payload.list : []
  const upperCode = code.toUpperCase()
  const items = []
  const seen = new Set()
  for (const video of list) {
    const movieCode = text(video?.movie_code).toUpperCase()
    if (movieCode && movieCode !== upperCode && !movieCode.startsWith(upperCode + '-') && !movieCode.startsWith(upperCode + '_')) continue
    const typeLabel = avdbTypeLabel(video?.type_name)
    const quality = text(video?.quality)
    const duration = text(video?.time)
    const entries = avdbEpisodeEntries(video, deriveSlug)
    entries.forEach((entry, index) => {
      if (seen.has(entry.embedUrl)) return
      seen.add(entry.embedUrl)
      items.push({
        id: `avdb-${video?.id || movieCode || code}-${index}`,
        label: typeLabel,
        detail: [entry.serverName, quality, duration].filter(Boolean).join(' · '),
        pageUrl: entry.embedUrl,
        provider: 'AVDB',
      })
    })
  }
  return items
}

async function fetchAvdbPayload(ac, code, timeoutMs) {
  const query = new URLSearchParams({ ac, wd: code })
  const target = `${AVDB_API_BASE}/api.php/provide/vod/?${query.toString()}`
  const result = await fetchExternalText(target, {
    timeoutMs,
    maxBytes: 8 * 1024 * 1024,
    accept: 'application/json,text/plain,*/*',
    headers: { referer: AVDB_API_BASE + '/' },
  })
  if (!result.ok) throw new Error(`AVDB HTTP ${result.status}`)
  try {
    return JSON.parse(result.text)
  } catch {
    throw new Error('AVDB 返回格式异常')
  }
}

async function detectAvdbSources(code) {
  // 轻量 list 接口拿版本列表；AVDB 的播放页路径由 movie_code 小写直接映射。
  let items = []
  try {
    const listPayload = await fetchAvdbPayload('list', code.toLowerCase(), 7000)
    items = parseAvdbPayload(listPayload, code, true)
  } catch {
    /* 用下面的自动线路兜底 */
  }
  if (!items.length && /^[A-Z0-9][A-Z0-9._-]{1,40}$/i.test(code)) {
    // AVDB 不可达或详情接口抖动时，仍给一条可尝试的直接线路。
    items = [{
      id: `avdb-fallback-${code}`,
      label: '线路 1',
      detail: '自动线路',
      pageUrl: `https://upload18.org/play/index/${encodeURIComponent(code.toLowerCase())}`,
      provider: 'AVDB',
    }]
  }
  return { key: 'avdb', name: 'AVDB', items, error: '' }
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function stripHtml(value) {
  return decodeHtml(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function absoluteHttpUrl(value, baseUrl) {
  try {
    const decoded = decodeHtml(String(value || '').trim()).replace(/\\\//g, '/').replace(/\\u0026/gi, '&')
    const parsed = new URL(decoded, baseUrl)
    if (!/^https?:$/.test(parsed.protocol)) return ''
    return parsed.toString()
  } catch {
    return ''
  }
}

function collectPageLinks(html, pageUrl, predicate, limit = 6) {
  const links = []
  const seen = new Set()
  const anchor = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match
  while ((match = anchor.exec(html))) {
    const url = absoluteHttpUrl(match[1], pageUrl)
    if (!url || seen.has(url)) continue
    let parsed
    try { parsed = new URL(url) } catch { continue }
    if (predicate && !predicate(parsed, stripHtml(match[2]))) continue
    seen.add(url)
    links.push({ url, label: stripHtml(match[2]).slice(0, 80) })
    if (links.length >= limit) break
  }
  return links
}

function extractMediaUrls(html, pageUrl) {
  const text = decodeHtml(html).replace(/\\\//g, '/').replace(/\\u0026/gi, '&')
  const found = []
  const seen = new Set()
  const patterns = [
    /https?:\/\/[^"'\\\s<>]+?\.m3u8[^"'\\\s<>]*/gi,
    /https?:\/\/[^"'\\\s<>]+?\.mp4[^"'\\\s<>]*/gi,
    /(?:hlsUrl|hls_url|play_url|video_url|m3u8)\s*[:=]\s*["']([^"']+)["']/gi,
    /data-m3u8\s*=\s*["']([^"']+)["']/gi,
    /["'](?:m3u8|url)["']\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/gi,
  ]
  for (const pattern of patterns) {
    let match
    while ((match = pattern.exec(text))) {
      const raw = match[1] || match[0]
      const url = absoluteHttpUrl(raw, pageUrl)
      if (!url || seen.has(url)) continue
      seen.add(url)
      const pathname = (() => { try { return new URL(url).pathname.toLowerCase() } catch { return '' } })()
      found.push({ url, kind: pathname.endsWith('.mp4') || /\.mp4(?:$|\?)/i.test(url) ? 'mp4' : 'hls' })
    }
  }
  return found
}

function providerReferer(provider) {
  const map = {
    avdb: 'https://upload18.org/',
    javmenu: JAVMENU_BASE + '/',
    av01: AV01_BASE + '/',
    memojav: MEMOJAV_BASE + '/',
    missav: MISSAV_BASE + '/',
    jable: JABLE_BASE + '/',
    javgg: JAVGG_BASE + '/',
    javguru: JAVGURU_BASE + '/',
  }
  return map[provider] || ''
}

function providerPageHostAllowed(provider, hostname) {
  const host = String(hostname || '').toLowerCase()
  const allowed = {
    avdb: ['upload18.org', 'upload18.cc'],
    javmenu: ['javmenu.com', 'javmenu.link'],
    av01: ['av01.media', 'www.av01.media'],
    memojav: ['memojav.org'],
    missav: ['missav.ai', 'missav.ws', 'missav.com'],
    jable: ['jable.tv'],
    javgg: ['javgg.net'],
    javguru: ['jav.guru'],
  }
  return (allowed[provider] || []).some((domain) => host === domain || host.endsWith('.' + domain))
}

async function detectSearchProvider(code, provider, name, base, searchPath, hostSuffixes, pathNeedles) {
  const searchUrl = new URL(searchPath, base).toString()
  const result = await fetchExternalText(searchUrl, {
    timeoutMs: 7000,
    maxBytes: 3 * 1024 * 1024,
    headers: { referer: base + '/' },
  })
  if (!result.ok) throw new Error(`${name} HTTP ${result.status}`)
  const links = collectPageLinks(result.text, result.finalUrl || searchUrl, (parsed, label) => {
    const host = parsed.hostname.toLowerCase()
    if (!hostSuffixes.some((domain) => host === domain || host.endsWith('.' + domain))) return false
    const haystack = (parsed.pathname + ' ' + label).toLowerCase()
    return pathNeedles.some((needle) => haystack.includes(needle.toLowerCase()))
  })
  if (links.length) {
    return {
      key: provider, name, error: '',
      items: links.map((link, index) => ({
        id: `${provider}-${index}`,
        label: link.label || `线路 ${index + 1}`,
        detail: '待解析',
        pageUrl: link.url,
        provider: name,
      })),
    }
  }
  const media = extractMediaUrls(result.text, result.finalUrl || searchUrl)
  if (media.length) {
    return {
      key: provider, name, error: '',
      items: [{ id: `${provider}-1`, label: '线路 1', detail: '直接地址', directUrl: media[0].url, kind: media[0].kind, provider: name }],
    }
  }
  return { key: provider, name, items: [], error: '' }
}

async function detectJavMenuSources(code) {
  const pageUrl = `${JAVMENU_BASE}/zh/${encodeURIComponent(code.toLowerCase())}`
  const result = await fetchExternalText(pageUrl, {
    timeoutMs: 7000,
    maxBytes: 3 * 1024 * 1024,
    headers: { referer: JAVMENU_BASE + '/' },
  })
  if (!result.ok) throw new Error(`JavMenu HTTP ${result.status}`)
  const media = extractMediaUrls(result.text, result.finalUrl || pageUrl)
  if (media.length) {
    return {
      key: 'javmenu', name: 'JavMenu', error: '',
      items: media.slice(0, 4).map((item, index) => ({
        id: `javmenu-${index}`, label: `线路 ${index + 1}`, detail: '直接地址',
        directUrl: item.url, kind: item.kind, provider: 'JavMenu',
      })),
    }
  }
  const links = collectPageLinks(result.text, result.finalUrl || pageUrl, (parsed, label) => {
    const haystack = (parsed.pathname + ' ' + label).toLowerCase()
    return haystack.includes(code.toLowerCase()) || haystack.includes('/zh/')
  })
  return {
    key: 'javmenu', name: 'JavMenu', error: '',
    items: links.map((link, index) => ({
      id: `javmenu-${index}`, label: link.label || `线路 ${index + 1}`, detail: '待解析',
      pageUrl: link.url, provider: 'JavMenu',
    })),
  }
}

async function detectMemoJavSource(code) {
  const pageUrl = `${MEMOJAV_BASE}/video/${encodeURIComponent(code)}`
  const result = await fetchExternalText(pageUrl, {
    timeoutMs: 12000,
    maxBytes: 3 * 1024 * 1024,
    headers: { referer: MEMOJAV_BASE + '/' },
  })
  if (result.status === 404) return { key: 'memojav', name: 'MemoJav', items: [], error: '' }
  if (!result.ok) throw new Error(`MemoJav HTTP ${result.status}`)
  const hasEmbed = /\/embed\//i.test(result.text) && result.text.toUpperCase().includes(code.toUpperCase())
  if (!hasEmbed) return { key: 'memojav', name: 'MemoJav', items: [], error: '' }
  return {
    key: 'memojav', name: 'MemoJav', error: '',
    items: [{ id: 'memojav-1', label: '线路 1', detail: '1080P / 720P / 360P', pageUrl: `${MEMOJAV_BASE}/embed/${encodeURIComponent(code)}`, provider: 'MemoJav' }],
  }
}

async function detectAv01Sources(code) {
  return detectSearchProvider(code, 'av01', 'AV01', AV01_BASE, `/search?q=${encodeURIComponent(code)}`, ['av01.media'], ['/video/', code.toLowerCase()])
}

async function detectJableSources(code) {
  return detectSearchProvider(code, 'jable', 'Jable', JABLE_BASE, `/search/${encodeURIComponent(code)}/`, ['jable.tv'], ['/videos/', code.toLowerCase()])
}

async function detectJavGgSources(code) {
  return detectSearchProvider(code, 'javgg', 'JavGG', JAVGG_BASE, `/?s=${encodeURIComponent(code)}`, ['javgg.net'], [code.toLowerCase(), '/video/'])
}

async function detectJavGuruSources(code) {
  return detectSearchProvider(code, 'javguru', 'Jav.Guru', JAVGURU_BASE, `/searcho/${encodeURIComponent(code)}`, ['jav.guru'], [code.toLowerCase(), '/video/'])
}

function playSourceDefinitions(code) {
  return [
    { key: 'avdb', name: 'AVDB', auto: true, load: () => detectAvdbSources(code) },
    { key: 'javmenu', name: 'JavMenu', auto: false, load: () => detectJavMenuSources(code) },
    { key: 'av01', name: 'AV01', auto: false, load: () => detectAv01Sources(code) },
    { key: 'memojav', name: 'MemoJav', auto: true, load: () => detectMemoJavSource(code) },
    // MissAV 要起本机 Chrome 过 Cloudflare（约 5–7 秒），不进批量：默认关闭自动检测，
    // 详情页只显示「检测播放源」按钮，用户点了才发 provider=missav 请求。
    // （设置页可开启自动检测，那时详情页会并发补一条 provider=missav 并自动并入列表。）
    { key: 'missav', name: 'MissAV', auto: false, load: () => detectMissAvSources(code) },
    { key: 'jable', name: 'Jable', auto: false, load: () => detectJableSources(code) },
    { key: 'javgg', name: 'JavGG', auto: false, load: () => detectJavGgSources(code) },
    { key: 'javguru', name: 'Jav.Guru', auto: false, load: () => detectJavGuruSources(code) },
  ]
}

async function handlePlaySources(query) {
  const code = text(query.get('code')).toUpperCase()
  if (!code) throw new Error('缺少影片番号')
  const definitions = playSourceDefinitions(code)
  const only = text(query.get('provider')).toLowerCase()
  if (text(query.get('refresh')) === '1') {
    for (const key of [...cache.keys()]) {
      if (key === `play-sources:${code}` || key.startsWith(`play-sources:${code}:`)) cache.delete(key)
    }
  }
  if (only) {
    const definition = definitions.find((item) => item.key === only)
    if (!definition) throw new Error('未知播放平台')
    return cached(`play-sources:${code}:${only}`, 10 * 60 * 1000, async () => {
      try {
        const provider = await definition.load()
        return { code, providers: [provider], checkedAt: Date.now() }
      } catch (error) {
        return {
          code,
          providers: [{ key: definition.key, name: definition.name, items: [], error: shortProviderError(error), lazy: true }],
          checkedAt: Date.now(),
        }
      }
    })
  }
  return cached(`play-sources:${code}`, 3 * 60 * 1000, async () => {
    const autoDefinitions = definitions.filter((item) => item.auto)
    const settled = await Promise.allSettled(autoDefinitions.map((item) => item.load()))
    const results = new Map(autoDefinitions.map((item, index) => [item.key, settled[index]]))
    const providers = definitions.map((definition) => {
      if (!definition.auto) {
        return { key: definition.key, name: definition.name, items: [], error: '', lazy: true }
      }
      const entry = results.get(definition.key)
      if (entry.status === 'fulfilled') return entry.value
      return { key: definition.key, name: definition.name, items: [], error: shortProviderError(entry.reason) }
    })
    return { code, providers, checkedAt: Date.now() }
  })
}

// 只读缓存，不为了补标题批量请求详情。JavDB 对频繁调用有风控/封号检查，
// 相关影片标题宁可用「番号」显示，也不拿账号去换几十个详情请求。
async function handleMovieSummaries(query) {
  const ids = text(query.get('ids'))
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 12)
  if (!ids.length) return { items: [] }
  const items = []
  for (const id of ids) {
    const detail = cachedDetailValue(id)
    if (!detail) continue
    items.push({
      id: detail.id,
      code: detail.code,
      title: detail.title,
      needsTitle: detail.needsTitle,
      cover: detail.cover,
      thumb: detail.thumb,
    })
  }
  return { items }
}

function memoJavSignature() {
  const timestamp = Date.now()
  const encoded = Buffer.from(String(timestamp), 'utf8').toString('base64')
  const sig = encoded.slice(-10)
  let sts = 1
  for (let i = 0; i < sig.length; i += 1) sts += sig.charCodeAt(i) * i * 1743
  return `&sig=${sig}&sts=${sts}`
}

function parsePlayerConfig(html) {
  const match = String(html || '').match(/PLAYER_CONFIG\s*=\s*(\{[\s\S]*?\})\s*;/)
  if (!match) return null
  try {
    return JSON.parse(match[1])
  } catch {
    return null
  }
}

async function resolveAvdbPlayback(pageUrl) {
  let parsed
  try { parsed = new URL(pageUrl) } catch { throw new Error('非法 AVDB 播放页') }
  if (!providerPageHostAllowed('avdb', parsed.hostname)) throw new Error('AVDB 播放页域名不在白名单')
  const result = await fetchExternalText(parsed.toString(), {
    timeoutMs: 12000,
    maxBytes: 3 * 1024 * 1024,
    headers: { referer: AVDB_API_BASE + '/' },
  })
  if (!result.ok) throw new Error(`AVDB 播放页 HTTP ${result.status}`)
  const config = parsePlayerConfig(result.text)
  const fallback = config?.m3u8 ? null : extractMediaUrls(result.text, result.finalUrl || parsed.toString())[0]
  const url = config?.m3u8 || fallback?.url
  if (!url) throw new Error('AVDB 未找到 m3u8')
  return { url: String(url), kind: 'hls', referer: 'https://upload18.org/' }
}

async function resolveMemoJavPlayback(code) {
  const infoUrl = `${MEMOJAV_BASE}/hls/get_video_info.php?id=${encodeURIComponent(code)}${memoJavSignature()}`
  const result = await fetchExternalText(infoUrl, {
    timeoutMs: 15000,
    maxBytes: 1024 * 1024,
    accept: 'text/plain,application/json,*/*',
    headers: { referer: `${MEMOJAV_BASE}/embed/${encodeURIComponent(code)}` },
  })
  if (!result.ok) throw new Error(`MemoJav 播放接口 HTTP ${result.status}`)
  const text = result.text.replace(/^[\s\S]*?for \(;;\);/, '')
  let payload
  try { payload = JSON.parse(text) } catch { throw new Error('MemoJav 播放接口返回格式异常') }
  if (!payload?.success || !payload?.url) throw new Error(payload?.reason || 'MemoJav 未找到播放地址')
  const mediaUrl = decodeURIComponent(String(payload.url))
  if (payload.type === 'mp4') return { url: mediaUrl + '=m37', kind: 'mp4', referer: MEMOJAV_BASE + '/' }
  return { url: mediaUrl, kind: 'hls', referer: MEMOJAV_BASE + '/' }
}

async function resolveGenericPlayback(provider, pageUrl) {
  let parsed
  try { parsed = new URL(pageUrl) } catch { throw new Error('非法播放页') }
  if (!providerPageHostAllowed(provider, parsed.hostname)) throw new Error('播放页域名不在白名单')
  if (/\.m3u8(?:$|\?)/i.test(parsed.pathname + parsed.search)) {
    return { url: parsed.toString(), kind: 'hls', referer: providerReferer(provider) }
  }
  const base = providerReferer(provider)
  const result = await fetchExternalText(parsed.toString(), {
    timeoutMs: 12000,
    maxBytes: 4 * 1024 * 1024,
    headers: { referer: base },
  })
  if (!result.ok) throw new Error(`播放页 HTTP ${result.status}`)
  let media = extractMediaUrls(result.text, result.finalUrl || parsed.toString())
  if (media.length) return { url: media[0].url, kind: media[0].kind, referer: base }
  // Jav.Guru 等聚合站会把播放器地址放在 data-localize 的 Base64 中。
  const localize = result.text.match(/data-localize=["']([^"']+)["']/i)
  if (localize) {
    try {
      const decoded = Buffer.from(decodeHtml(localize[1]), 'base64').toString('utf8')
      media = extractMediaUrls(decoded, result.finalUrl || parsed.toString())
      if (media.length) return { url: media[0].url, kind: media[0].kind, referer: base }
    } catch {
      /* ignore */
    }
  }
  // 某些聚合站把播放器放在二级 iframe 中；最多再进一层。
  const iframes = []
  const frameRe = /<iframe\b[^>]*src=["']([^"']+)["']/gi
  let frameMatch
  while ((frameMatch = frameRe.exec(result.text)) && iframes.length < 3) {
    const frameUrl = absoluteHttpUrl(frameMatch[1], result.finalUrl || parsed.toString())
    if (frameUrl) iframes.push(frameUrl)
  }
  for (const frameUrl of iframes) {
    try {
      const frame = await fetchExternalText(frameUrl, {
        timeoutMs: 8000,
        maxBytes: 4 * 1024 * 1024,
        headers: { referer: base },
      })
      if (!frame.ok) continue
      media = extractMediaUrls(frame.text, frame.finalUrl || frameUrl)
      if (media.length) return { url: media[0].url, kind: media[0].kind, referer: base }
    } catch {
      /* try next iframe */
    }
  }
  throw new Error('未找到播放地址')
}

async function handlePlayResolve(query) {
  const provider = text(query.get('provider')).toLowerCase()
  const code = text(query.get('code')).toUpperCase()
  const pageUrl = text(query.get('url'))
  if (provider === 'avdb') {
    if (!pageUrl) throw new Error('缺少 AVDB 播放页')
    return resolveAvdbPlayback(pageUrl)
  }
  if (provider === 'memojav') {
    if (!code) throw new Error('缺少影片番号')
    return resolveMemoJavPlayback(code)
  }
  if (!pageUrl) throw new Error('缺少播放页')
  return resolveGenericPlayback(provider, pageUrl)
}

async function fetchJsonOnce(target, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(target, {
      headers: apiHeaders(),
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`JavDB HTTP ${response.status}`)
    }
    const buffer = await readBodyLimited(response, MAX_BODY_BYTES)
    const text = buffer.toString('utf8')
    let payload
    try {
      payload = JSON.parse(text)
    } catch {
      throw new Error('JavDB 响应不完整（可能超时截断）')
    }
    if (!payload || payload.success !== 1) {
      const message = payload?.message || payload?.action || 'JavDB 返回失败'
      const error = new Error(String(message))
      error.javdbAction = payload?.action
      throw error
    }
    return payload.data ?? {}
  } finally {
    clearTimeout(timer)
  }
}

async function javdbGet(pathname, params, options = {}) {
  const timeoutMs = options.timeoutMs ?? 120000
  const retries = options.retries ?? 1
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const host = await getApiHost()
      const target = buildUrl(host, pathname, params)
      return await scheduleJavdbRequest(() => fetchJsonOnce(target, timeoutMs))
    } catch (error) {
      lastError = error
      if (error?.name === 'AbortError') lastError = new Error('JavDB 请求超时')
      log(`请求失败（第 ${attempt + 1} 次）：${pathname} — ${lastError?.message || lastError}`)
      // 登录态问题重试没有意义，直接交给上层（详情 / 检索）决定是否退回网页。
      if (isJavdbAuthError(lastError)) throw lastError
      if (isConnectionError(lastError)) {
        // 线路级失败：换一条线路再试（如果是内容错误则保留原线路）。
        activeApiHost = ''
        hostProbeAt = 0
      }
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 2000 + attempt * 2000))
    }
  }
  throw lastError || new Error('JavDB 请求失败')
}

// ===== JavDB 账号（App API 登录）=====

// 鉴权 / 权限类失败：这些都是「再试也没用、必须改变账号状态或等上游放开」的情况，
// 应当给用户一条可操作的提示，而不是抛成 500。
function isJavdbAuthError(error) {
  // 网页侧的登录墙（/login 重定向）与 App API 的鉴权失败是同一类问题。
  if (error?.javdbLoginWall) return true
  const action = String(error?.javdbAction || '')
  const message = String(error?.message || error || '')
  // 2026-12-11：JavDB 关闭了 App API 的登录通道，任何版本号登录都返回 UpgradeRequired。
  // 这不是「用户没登录」，而是「上游不再允许第三方登录」，必须单独提示，否则用户会一直去重试登录。
  if (/^UpgradeRequired$/i.test(action) || /請更新 App|请更新 App|UpgradeRequired/i.test(message)) return true
  return (
    /^(JWTVerificationError|Unauthorized|LoginRequired|TokenInvalid|TokenExpired)$/i.test(action) ||
    /請登錄帳號|请登录|請先登錄|JWTVerificationError|登录已失效|token.*(?:invalid|expired)/i.test(message)
  )
}

// 上游是否已经整体关闭了 App API 的登录通道（UpgradeRequired）。
function isJavdbUpgradeRequired(error) {
  const action = String(error?.javdbAction || '')
  const message = String(error?.message || error || '')
  return /^UpgradeRequired$/i.test(action) || /請更新 App|请更新 App|UpgradeRequired/i.test(message)
}

async function javdbPostForm(pathname, form, options = {}) {
  const host = await getApiHost()
  const target = buildUrl(host, pathname)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20000)
  try {
    const response = await scheduleJavdbRequest(() => fetch(target, {
      method: 'POST',
      headers: Object.assign(apiHeaders(options.auth !== false), {
        'content-type': 'application/x-www-form-urlencoded',
      }),
      body: new URLSearchParams(form).toString(),
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
    }))
    const buffer = await readBodyLimited(response, MAX_BODY_BYTES)
    let payload
    try {
      payload = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new Error('JavDB 登录响应格式异常')
    }
    if (!payload || payload.success !== 1) {
      const error = new Error(String(payload?.message || payload?.action || 'JavDB 登录失败'))
      error.javdbAction = payload?.action
      throw error
    }
    return payload.data ?? {}
  } finally {
    clearTimeout(timer)
  }
}

// ===== App 登录：2026-12 起改为「图形验证码 + 两步」=====
//
// 直接 POST /api/v1/sessions（username+password）现在恒返回 UpgradeRequired
// 「請更新 App 到最新版本後再試」—— 这句话会把人引向「去升级版本」，但实测：
//   · 版本号改成 1.9.44 / 1.9.44|1 / 1.9.45 / 2.0.0 全部一样；
//   · 用不存在的账号、故意写错的密码，返回的也还是 UpgradeRequired；
//   · 而空密码返回 ParameterInvalid（说明参数校验在前）。
// 真正的协议变化来自 javdb-cli（FlanChanXwO）的 internal/javdb/appapi/endpoint/auth/auth.go：
//   1) POST /api/v1/auth/captcha  取图形验证码，得到 captcha_key + base64 图片（GIF）；
//   2) POST /api/v1/sessions 用 **multipart/form-data** 提交
//      username / password / captcha_key / captcha，
//      并且要额外带 app_version='official'、app_version_number='1.9.43'
//      （新协议的这两个字段含义与旧的公共参数不同，只在本请求覆盖）。
// 实测：不带 captcha → UpgradeRequired；带错误 captcha → InvalidCaptcha「驗證碼錯誤」。
// 也就是说**登录通道没有关闭，只是多了验证码**。
const CAPTCHA_PATH = '/api/v1/auth/captcha'
// 新登录协议要求的版本字段（与 PUBLIC_PARAMS 里的语义不同，仅用于本次登录请求）。
const LOGIN_PROTOCOL_FIELDS = { app_version: 'official', app_version_number: '1.9.43' }

async function javdbFetchCaptcha() {
  const host = await getApiHost()
  const target = buildUrl(host, CAPTCHA_PATH)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await scheduleJavdbRequest(() => fetch(target, {
      method: 'POST',
      headers: apiHeaders(false),
      cache: 'no-store',
      signal: controller.signal,
    }))
    const buffer = await readBodyLimited(response, MAX_BODY_BYTES)
    let payload
    try {
      payload = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new Error('JavDB 验证码响应格式异常')
    }
    if (!payload || payload.success !== 1) {
      const error = new Error(String(payload?.message || payload?.action || 'JavDB 验证码获取失败'))
      error.javdbAction = payload?.action
      throw error
    }
    const data = payload.data ?? {}
    if (data.captcha_type && data.captcha_type !== 'image') {
      throw new Error('JavDB 返回了不支持的验证码类型：' + data.captcha_type)
    }
    if (!data.captcha_key || !data.image) throw new Error('JavDB 验证码响应缺少 key 或图片')
    // 图片是 base64 的 GIF，直接交给前端渲染。
    return {
      captchaKey: String(data.captcha_key),
      image: String(data.image),
      expiresIn: Number(data.expires_in) || 300,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function javdbLoginWithCaptcha(form) {
  const username = text(form?.username)
  const password = typeof form?.password === 'string' ? form.password : ''
  const captchaKey = text(form?.captchaKey)
  const captcha = text(form?.captcha)
  if (!username || !password) {
    const error = new Error('请输入 JavDB 用户名和密码')
    error.javdbBadRequest = true
    throw error
  }
  if (!captchaKey) {
    const error = new Error('验证码已过期，请点击「刷新验证码」后重试')
    error.javdbBadRequest = true
    throw error
  }
  if (!captcha) {
    const error = new Error('请输入验证码')
    error.javdbBadRequest = true
    throw error
  }

  const host = await getApiHost()
  const target = buildUrl(host, '/api/v1/sessions')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    // 必须用 multipart：新协议按 multipart 解析 captcha 字段。
    const body = new FormData()
    body.append('username', username)
    body.append('password', password)
    body.append('captcha_key', captchaKey)
    body.append('captcha', captcha)
    for (const [key, value] of Object.entries(LOGIN_PROTOCOL_FIELDS)) body.append(key, value)

    const response = await scheduleJavdbRequest(() => fetch(target, {
      method: 'POST',
      // 不要手写 content-type：FormData 需要浏览器/运行时自己带 boundary。
      headers: apiHeaders(false),
      body,
      cache: 'no-store',
      signal: controller.signal,
    }))
    const buffer = await readBodyLimited(response, MAX_BODY_BYTES)
    let payload
    try {
      payload = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new Error('JavDB 登录响应格式异常')
    }
    if (!payload || payload.success !== 1) {
      const action = String(payload?.action || '')
      let message = String(payload?.message || action || 'JavDB 登录失败')
      if (action === 'InvalidCaptcha') message = '验证码错误，请重新输入'
      else if (action === 'UpgradeRequired') {
        message = 'JavDB 要求先完成验证码校验（登录协议已更新），请点击「刷新验证码」后重试'
      }
      const error = new Error(message)
      error.javdbAction = action
      // 验证码错误是「用户输入问题」，不是服务端故障 —— 标成 400。
      if (action === 'InvalidCaptcha' || action === 'UpgradeRequired') error.javdbBadRequest = true
      throw error
    }
    const data = payload.data ?? {}
    const token = text(data.token) || text(data.access_token)
    if (!token) throw new Error('JavDB 登录响应中没有 token')
    const resolvedName = text(data?.user?.username) || username
    persistJavdbSession({ username: resolvedName, token, savedAt: Date.now() })
    cache.clear()
    clearApiAuthBlocked()
    javdbTokenRejected = false
    javdbUpgradeRequired = false
    return javdbAccountStatus()
  } finally {
    clearTimeout(timer)
  }
}

// 登录态的真实状态。
//
// 之前这里只判断「本地有没有 token」，从不验证它是否还有效 ——
// 于是 token 被服务端作废后（实测存了 29 天的 token 早已失效），
// 设置页仍然显示「已登录」，用户看着是登录状态却处处报错，非常难排查。
// 现在把「有 token」与「token 被服务端接受」分开记录：
//   - loggedIn：本地有 token 且最近一次真实请求没有被判鉴权失败
//   - tokenRejected：服务端明确拒绝过这个 token（收到 JWTVerificationError 时置位）
let javdbTokenRejected = false

function markJavdbTokenRejected() {
  javdbTokenRejected = true
}

function javdbAccountStatus() {
  const hasToken = Boolean(javdbAuthToken())
  return {
    loggedIn: hasToken && !javdbTokenRejected,
    hasToken,
    tokenRejected: hasToken && javdbTokenRejected,
    upgradeRequired: javdbUpgradeRequired,
    username: javdbSession?.username || '',
    tokenSavedAt: javdbSession?.savedAt || 0,
  }
}

async function handleJavdbLogin(body) {
  // 2026-12 起登录必须带图形验证码（见 javdbLoginWithCaptcha 的说明）。
  // 不带 captchaKey/captcha 时给出明确的下一步，而不是把 UpgradeRequired 原文抛出去。
  return javdbLoginWithCaptcha(body)
}

function handleJavdbLogout() {
  persistJavdbSession(null)
  cache.clear()
  clearApiAuthBlocked()
  javdbTokenRejected = false
  javdbUpgradeRequired = false
  followingAuthFailedAt = 0
  return javdbAccountStatus()
}

// ===== JavDB 网页兜底（App API 强制登录时使用）=====

function decodeHtmlEntities(value = '') {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return _ }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(Number(dec)) } catch { return _ }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

function htmlToText(value = '') {
  return decodeHtmlEntities(String(value).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

// ===== JavDB 网页详情页抓取 =====
//
// 匿名态下「详情」「磁力」两个接口都要退回同一个 /v/<id> 网页。
// 原先两边各抓一遍：同一份 72KB HTML 下载两次，而这条线路的长尾能到 15–19s
// （实测 6 次：1.7s / 1.2s / 2.1s / 1.2s / 1.9s / 18.8s），于是点开详情页要等两轮。
// 这里按 pathname 做 30 秒的「抓取结果共享」：详情抓完，磁力直接命中，
// 并发进来时也只发一次请求（同一 pathname 的后续调用挂在同一个 Promise 上）。
const WEB_PAGE_TTL_MS = 30 * 1000
const webPageCache = new Map()

function cachedWebPage(pathname, timeoutMs) {
  const now = Date.now()
  const hit = webPageCache.get(pathname)
  if (hit && hit.expires > now) return hit.promise
  if (hit && hit.inflight) return hit.promise
  const entry = { expires: now + WEB_PAGE_TTL_MS, inflight: true, promise: null }
  entry.promise = (async () => {
    try {
      const html = await fetchJavdbWebPage(pathname, timeoutMs)
      entry.inflight = false
      entry.expires = Date.now() + WEB_PAGE_TTL_MS
      return html
    } catch (error) {
      // 失败不缓存：下次调用应当真的重试，而不是把错误钉 30 秒。
      webPageCache.delete(pathname)
      throw error
    }
  })()
  webPageCache.set(pathname, entry)
  // 只留最近若干条，避免长期占用内存。
  if (webPageCache.size > 24) {
    const oldest = webPageCache.keys().next().value
    if (oldest !== undefined && oldest !== pathname) webPageCache.delete(oldest)
  }
  return entry.promise
}

// 网页抓取的超时与线路策略。
//
// 实测（2026-12-11）：javdb581.com 正常 0.3–2.1s，但会随机出现 8–19s 的长挂；
// javdb580.com 已**彻底失效**（每个请求都 ECONNRESET，约 80–240ms 即失败），
// 备用站换成 javdb582.com（同一份页面，实测往往比 581 更快：335ms vs 1181ms）。
//
// 原先串行「主机 A 试 2 次 → 主机 B 试 2 次」，最坏要等 80s，而用户点开详情页等的就是这一屏。
// 现在的策略是两层：
//   1) **两站竞速**：同时发，谁先返回有效页面就用谁；失效站会立刻 ECONNRESET 出局。
//   2) **对冲补发**：单台主机偶尔会卡在长尾（实测同一 URL 一次 1.2s、下一次 15s）。
//      首请求 HEDGE_AFTER_MS 内没回来，就再补发一次（带上区分查询串，避免被边缘缓存当成同一请求），
//      两个里谁先回来用谁。实测 6/6 成功、p50 866ms、max 3.8s（不做对冲时同样 6 个有 2 个卡到 12s）。
//      代价是最坏情况对同一站点多发一个请求，且只在「本来就慢」时发生。
const WEB_FETCH_TIMEOUT_MS = 12000
const WEB_HEDGE_AFTER_MS = 2500

function isJavdbWebLoginWall(response) {
  if (!response || !response.ok) return false
  const html = String(response.text || '')
  if (!html) return false
  return /<title>[^<]*登[入錄][^<]*<\/title>/i.test(html.slice(0, 2000))
}

function webPageLooksValid(response) {
  if (!response || !response.ok) return false
  const html = String(response.text || '')
  if (html.length <= 5000) return false
  const head = html.slice(0, 4000)
  if (/Just a moment|challenge-platform|正在进行安全验证/i.test(head)) return false
  // 2026-12 起网页侧也开始把匿名请求重定向到 /login（标题「登入 | JavDB 成人影片數據庫」）。
  // 这种页面同样是 30–40KB 的合法 HTML，只按长度判断会把它当成正常页面，
  // 解析出 0 条结果 —— 表现为「搜索永远没有结果」而不是报错，比直接失败更难查。
  if (/<title>[^<]*登[入錄][^<]*<\/title>/i.test(html.slice(0, 2000))) return false
  return true
}

function webPageAttempt(host, pathname, timeoutMs, tag) {
  const target = host + pathname + (tag ? (pathname.includes('?') ? '&' : '?') + tag : '')
  return fetchExternalText(target, {
    timeoutMs,
    headers: { referer: host + '/' },
    maxBytes: 4 * 1024 * 1024,
  }).then((response) => {
    if (!webPageLooksValid(response)) {
      // 登录墙要单独标出来：它是「上游对这个页面关了匿名访问」，
      // 重试 / 换线路 / 对冲都不会好，只有登录能解决 —— 与网络抖动必须区分。
      if (isJavdbWebLoginWall(response)) {
        const error = new Error('JavDB 网页要求登录（设置 › JavDB 账号）')
        error.javdbLoginWall = true
        throw error
      }
      throw new Error(`JavDB 网页 HTTP ${response?.status ?? '?'}`)
    }
    return String(response.text)
  })
}

async function fetchJavdbWebPage(pathname, timeoutMs = WEB_FETCH_TIMEOUT_MS) {
  // 注意这里**不经过** scheduleJavdbRequest 的 500ms 串行限速：
  // 那条限速是为 App API 的风控准备的（同一 host 连续打会被封），
  // 而网页抓取是两台**不同**的主机，串行排队只会让竞速退化成「先等 A 超时再等 B」。
  const started = Date.now()
  const pending = []
  // 登录墙一旦出现就立刻拒绝整体 —— 它不需要再试。
  let rejectLoginWall = null
  const loginWallSignal = new Promise((_, reject) => { rejectLoginWall = reject })

  const launch = (host, tag) => {
    const promise = webPageAttempt(host, pathname, timeoutMs, tag)
    pending.push(promise)
    // 登录墙：立刻短路，别让「搜索需要登录」等到 12s 才告诉用户。
    promise.catch((error) => {
      if (error?.javdbLoginWall) rejectLoginWall(error)
    })
    // 没人 await 的失败尝试会变成 unhandledRejection，这里先挂一个吞掉。
    promise.catch(() => {})
    return promise
  }

  // 第一层：两站竞速。任一站点出现登录墙，整体立刻失败。
  for (const host of JAVDB_WEB_HOSTS) launch(host, '')

  let early = null
  try {
    early = await Promise.race([
      Promise.any(pending),
      loginWallSignal,
      new Promise((resolve) => setTimeout(() => resolve(null), WEB_HEDGE_AFTER_MS)),
    ])
  } catch (error) {
    // Promise.any 全失败（或登录墙）都会走到这里。
    if (error?.javdbLoginWall) throw error
    early = null
  }
  if (typeof early === 'string' && early) return early

  // 第二层：HEDGE_AFTER_MS 内还没拿到有效页面，对两台主机各补发一次。
  // （失败的主机会立刻 ECONNRESET，多补一次的代价远小于把用户的等待拖到 12s。）
  for (const host of JAVDB_WEB_HOSTS) launch(host, 'hedge=' + started)

  try {
    const html = await Promise.race([Promise.any(pending), loginWallSignal])
    if (typeof html === 'string' && html) return html
    throw new Error('JavDB 网页暂不可用')
  } catch (error) {
    if (error?.javdbLoginWall) throw error
    const reasons = Array.isArray(error?.errors) ? error.errors : []
    const first = reasons.find((item) => item && item.message) || error
    throw new Error(first?.message ? String(first.message) : 'JavDB 网页暂不可用')
  }
}

// 详情页同页还有「TA(們)還出演過」「你可能也喜歡」两个区块，用的也是 tile-item，
// 但它们的大图指向 /v/xxx 影片页、缩略图是别的片的封面。剧照只认 samples/ 下的样图，
// 或带相册标记（data-fancybox）的切片，否则会把别人的封面混进剧照条。
function isJavdbPreviewImage(image) {
  if (!image || !image.large || !image.thumb) return false
  if (!/^https?:\/\/[^\s"']+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"']*)?$/i.test(image.thumb)) return false
  if (/data-fancybox=/i.test(String(image.attrs || ''))) return true
  return /\/samples\/[^\s"']+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"']*)?$/i.test(image.large)
}

function parseJavdbWebDetail(html, id, typeHint = 0) {
  const panelBlocks = [...String(html).matchAll(/<div class="panel-block[^"]*">\s*<strong>([^<]+)<\/strong>([\s\S]*?)<\/div>/g)]
    .map((match) => ({ label: htmlToText(match[1]).replace(/[:：]\s*$/, ''), body: match[2] }))
  const findBlock = (label) => panelBlocks.find((block) => block.label.includes(label))
  const blockText = (label) => (findBlock(label) ? htmlToText(findBlock(label).body) : '')
  const blockHtml = (label) => (findBlock(label) ? findBlock(label).body : '')

  const titleMatch = /<h2 class="title is-4">\s*<strong[^>]*>([\s\S]*?)<\/strong>\s*<strong class="current-title">([\s\S]*?)<\/strong>/.exec(html)
  const code = (blockText('番號').replace(/^[:：\s]+/, '').replace(/\s+/g, '') || (titleMatch ? htmlToText(titleMatch[1]) : '')).trim()
  const title = titleMatch ? htmlToText(titleMatch[2]) : ''
  const coverMatch = /<img class="video-cover"[^>]*src="([^"]+)"/.exec(html)
  const cover = coverMatch ? decodeHtmlEntities(coverMatch[1]) : ''
  const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(blockText('日期'))
  const durationMatch = /(\d+)\s*分/.exec(blockText('時長'))
  const scoreMatch = /([\d.]+)\s*分,\s*由\s*(\d+)\s*人評價/.exec(htmlToText(html))
  const tags = [...blockHtml('類別').matchAll(/<a href="\/tags\?c\d+=(\d+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map((match) => ({ id: match[1], name: htmlToText(match[2]) }))
    .filter((tag) => tag.id && tag.name)
  const actors = [...blockHtml('演員').matchAll(/<a class="actor-[^"]*" href="\/actors\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map((match) => ({ id: match[1], name: htmlToText(match[2]), gender: -1, avatar: '' }))
    .filter((actor) => actor.id && actor.name)
  const makerMatch = /<a href="\/makers\/([^"?]+)(?:\?[^"]*)?">([\s\S]*?)<\/a>/.exec(blockHtml('片商'))
  const directorMatch = /<a href="\/directors\/([^"?]+)(?:\?[^"]*)?">([\s\S]*?)<\/a>/.exec(blockHtml('導演'))
  const seriesMatch = /<a href="\/series\/([^"?]+)(?:\?[^"]*)?">([\s\S]*?)<\/a>/.exec(blockHtml('系列'))
  const previewImages = [...html.matchAll(/<a class="tile-item" href="([^"]+)"([^>]*)>\s*<img src="([^"]+)"/g)]
    .map((match) => ({
      large: decodeHtmlEntities(match[1]),
      thumb: decodeHtmlEntities(match[3]),
      attrs: match[2],
    }))
    .filter(isJavdbPreviewImage)
    .map((image) => ({ large: image.large, thumb: image.thumb }))
    .slice(0, 60)
  const wantMatch = /(\d[\d,]*)\s*人想看/.exec(htmlToText(html))
  const watchedMatch = /(\d[\d,]*)\s*人看過/.exec(htmlToText(html))
  const safeNumber = (raw) => Number(String(raw || '').replace(/,/g, '')) || 0

  return {
    id,
    type: Number.isInteger(typeHint) && typeHint >= 0 && typeHint <= 4 ? typeHint : 0,
    code: code || id,
    title: title || code || id,
    needsTitle: !title,
    originTitle: '',
    cover,
    thumb: cover,
    duration: durationMatch ? Number(durationMatch[1]) : 0,
    score: scoreMatch ? scoreMatch[1] : '',
    releaseDate: dateMatch ? dateMatch[1] : '',
    magnetsCount: parseJavdbWebMagnets(html).length,
    canPlay: false,
    playSubtitle: 0,
    hasCnsub: false,
    hasPreviewVideo: false,
    hasPreviewImages: previewImages.length > 0,
    tags,
    previewImages,
    summary: '',
    reviewsCount: scoreMatch ? Number(scoreMatch[2]) : 0,
    commentsCount: 0,
    wantCount: wantMatch ? safeNumber(wantMatch[1]) : 0,
    watchedCount: watchedMatch ? safeNumber(watchedMatch[1]) : 0,
    maker: makerMatch ? htmlToText(makerMatch[2]) : '',
    makerId: makerMatch ? makerMatch[1] : '',
    director: directorMatch ? htmlToText(directorMatch[2]) : '',
    directorId: directorMatch ? directorMatch[1] : '',
    publisher: '',
    series: seriesMatch ? htmlToText(seriesMatch[2]) : '',
    seriesId: seriesMatch ? seriesMatch[1] : '',
    actors,
    previewVideoUrl: '',
    playSources: [],
    relatedMovies: [],
    actorMovies: [],
    source: 'web',
  }
}

// 网页详情页（登录兜底）里的磁力条目：容器 #magnets-content 内的 div.item，
// 带 data-size（MB）/data-files/data-date，链接在 .magnet-name a 里（magnet: 或 ed2k:）。
function parseJavdbWebMagnets(html) {
  const source = String(html)
  const start = source.indexOf('id="magnets-content"')
  if (start < 0) return []
  const section = source.slice(start, start + 400000)
  const blocks = section.split(/<div class="item[^"]*"/).slice(1)
  const items = []
  for (const block of blocks) {
    const anchor = /<div class="magnet-name">[\s\S]*?<a href="([^"]+)"[\s\S]*?<span class="name">([\s\S]*?)<\/span>/.exec(block)
    if (!anchor) continue
    const link = decodeHtmlEntities(anchor[1])
    if (!/^(?:magnet:|ed2k:)/i.test(link)) continue
    const name = htmlToText(anchor[2])
    const sizeRaw = /data-size="([^"]*)"/.exec(block)
    const filesRaw = /data-files="([^"]*)"/.exec(block)
    const dateRaw = /data-date="([^"]*)"/.exec(block)
    const hashMatch = /urn:btih:([0-9a-z]+)/i.exec(link)
    const badges = [...block.matchAll(/<span class="tag[^"]*">([\s\S]*?)<\/span>/g)].map((match) => htmlToText(match[1]))
    items.push({
      name: name || (hashMatch ? hashMatch[1] : link),
      hash: hashMatch ? hashMatch[1].toLowerCase() : '',
      link,
      sizeMB: sizeRaw ? Number(sizeRaw[1]) || 0 : 0,
      cnsub: badges.some((badge) => /字幕|中字/i.test(badge)) || /字幕|中字/.test(name),
      hd: badges.some((badge) => /高清|1080|720|4k/i.test(badge)) || /1080|720|hd|4k/i.test(name),
      filesCount: filesRaw ? Number(filesRaw[1]) || 0 : 0,
      createdAt: dateRaw ? dateRaw[1] : '',
      pikpakUrl: '',
    })
  }
  return items
}

function parseJavdbWebSearch(html, typeHint = null) {
  const items = []
  const boxRe = /<a href="\/v\/([^"]+)" class="box" title="([^"]*)">([\s\S]*?)<\/a>/g
  let match
  while ((match = boxRe.exec(html))) {
    const id = match[1]
    const titleAttr = decodeHtmlEntities(match[2])
    const body = match[3]
    const titleBlock = /<div class="video-title"><strong>([\s\S]*?)<\/strong>([\s\S]*?)<\/div>/.exec(body)
    const code = titleBlock ? htmlToText(titleBlock[1]) : ''
    const title = titleBlock ? htmlToText(titleBlock[2]) : titleAttr
    if (!id || !code) continue
    const coverMatch = /<img[^>]+src="([^"]+)"/.exec(body)
    const scoreMatch = /([\d.]+)\s*分,\s*由\s*(\d+)\s*人評價/.exec(htmlToText(body))
    const dateMatch = /<div class="meta">\s*([^<]*?)\s*<\/div>/.exec(body)
    const tagTexts = [...body.matchAll(/<span class="tag[^"]*">([\s\S]*?)<\/span>/g)].map((tag) => htmlToText(tag[1]))
    items.push({
      id,
      type: Number.isInteger(typeHint) && typeHint >= 0 && typeHint <= 4 ? typeHint : 0,
      code,
      title: title && title !== code ? title : titleAttr || code,
      needsTitle: false,
      originTitle: '',
      cover: coverMatch ? decodeHtmlEntities(coverMatch[1]) : '',
      thumb: coverMatch ? decodeHtmlEntities(coverMatch[1]) : '',
      duration: 0,
      score: scoreMatch ? scoreMatch[1] : '',
      releaseDate: dateMatch ? dateMatch[1] : '',
      magnetsCount: tagTexts.some((tag) => /磁/.test(tag)) ? 1 : 0,
      canPlay: tagTexts.some((tag) => /可播放/.test(tag)),
      playSubtitle: 0,
      hasCnsub: tagTexts.some((tag) => /中字|字幕/.test(tag)),
      hasPreviewVideo: false,
      hasPreviewImages: false,
      tags: tagTexts.filter((tag) => !/^中字|^含|^可播放/.test(tag)),
      previewImages: [],
    })
  }
  return { items, hasMore: /class="pagination-next"/.test(html) }
}

async function searchJavdbWeb(keyword, page = 1, options = {}) {
  const params = new URLSearchParams()
  params.set('q', keyword)
  params.set('f', options.filter === 'magnets' ? 'download' : options.filter === 'subtitle' ? 'cnsub' : 'all')
  if (options.sort === 'release') params.set('sb', '1')
  if (page > 1) params.set('page', String(page))
  const html = await cachedWebPage('/search?' + params.toString())
  return parseJavdbWebSearch(html, options.type)
}

// App API 检索在 2026-11 起需要登录；未登录自动退回网页检索。
async function searchMoviesSecure(params) {
  const page = Math.max(1, parseInt(params?.page || '1', 10) || 1)
  const limit = Math.max(1, parseInt(params?.limit || '24', 10) || 24)
  const result = await withApiOrWeb(
    '/api/v2/search',
    async () => {
      const data = await javdbGet('/api/v2/search', params)
      const items = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
      return { items, page: num(data.current_page, page), hasMore: items.length >= Math.min(limit, 60), source: 'api' }
    },
    async () => {
      const web = await searchJavdbWeb(text(params?.q), page, {
        sort: text(params?.movie_sort_by) || 'relevance',
        filter: text(params?.movie_filter_by) || 'all',
        type: params?.movie_type !== undefined ? Number(params.movie_type) : null,
      })
      return { items: web.items, page, hasMore: web.hasMore, source: 'web' }
    },
  )
  return result.value
}

// ===== 数据归一化 =====

function text(value, fallback = '') {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') return String(value)
  return fallback
}

function num(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

// 把 covers/ 的大图地址换成 small_covers/ 的竖版缩略图地址。
//
// JavDB 的两套图路径结构相同、只差目录名（文件名一致），所以可以直接替换：
//   small_covers/ → 147x200 竖版（卡片 / 收藏 / 足迹用）
//   covers/       → 800x538 横版（详情头图 / 灯箱用）
// 注意：c0.jdbstatic.com 上的 small_covers/ 直连会 403（只有 covers/ 放行），
// 因此换完路径后如果还是 jdbstatic 域名，要顺带改写成可用的镜像域名。
function portraitThumb(url) {
  const value = text(url)
  if (!value) return ''
  let next = value
  if (/\/covers\//.test(next)) next = next.replace('/covers/', '/small_covers/')
  else if (!/\/small_covers\//.test(next)) return ''
  // jdbstatic 的 small_covers 会被 403，换成镜像（镜像上同一路径可直接取）。
  if (/^https?:\/\/[^/]*jdbstatic\.com\//i.test(next)) {
    next = next.replace(/^https?:\/\/[^/]+\//i, `https://${IMAGE_MIRROR_HOSTS[0]}/${IMAGE_MIRROR_TOKEN}/`)
  }
  return next
}

function normalizeMovie(movie) {
  if (!movie || typeof movie !== 'object') return null
  const id = text(movie.id)
  if (!id) return null
  const rawTitle = text(movie.title) || text(movie.origin_title)
  return {
    id,
    // 0 有码 / 1 无码 / 2 欧美 / 3 FC2 / 4 动画。标签筛选接口的 filter_by 必须带它，
    // 否则同一 tag id 在别的分区下会拿到完全不同的结果。
    type: num(movie.type, 0),
    code: text(movie.number),
    title: rawTitle || text(movie.number) || id,
    needsTitle: !rawTitle,
    originTitle: text(movie.origin_title),
    // 竖版 / 横版是**两个不同的文件**，不能混用：
    //   small_covers/  → 147x200 竖版缩略图（卡片、收藏、足迹都要它）
    //   covers/        → 800x538 横版大图（详情页头图、灯箱用）
    // 详情接口（/api/v4/movies/{id}）的 thumb_url 与 cover_url 都指向 covers/，
    // 直接取 thumb_url 会把横版图存进收藏，卡片里被 2:3 的框裁成一条。
    // 这里统一推导：cover 用大图，thumb 优先竖版；拿不到竖版时保留原值由前端兜底。
    cover: text(movie.cover_url) || text(movie.thumb_url),
    thumb: portraitThumb(movie.thumb_url) || portraitThumb(movie.cover_url) || text(movie.thumb_url) || text(movie.cover_url),
    duration: num(movie.duration),
    score: movie.score != null ? text(movie.score) : '',
    releaseDate: text(movie.release_date),
    magnetsCount: num(movie.magnets_count),
    canPlay: movie.can_play === true,
    playSubtitle: num(movie.play_subtitle),
    hasCnsub: movie.has_cnsub === true,
    hasPreviewVideo: movie.has_preview_video === true,
    hasPreviewImages: movie.has_preview_images === true,
    tags: Array.isArray(movie.tags) ? movie.tags.slice(0, 12).map((tag) => text(tag?.name ?? tag)) : [],
    previewImages: Array.isArray(movie.preview_images)
      ? movie.preview_images.slice(0, 12).map((image) => ({
          thumb: text(image?.thumb_url),
          large: text(image?.large_url),
        }))
      : [],
  }
}

function normalizeDetail(movie) {
  const base = normalizeMovie(movie) || {}
  return {
    ...base,
    summary: text(movie.summary),
    reviewsCount: num(movie.reviews_count),
    commentsCount: num(movie.comments_count),
    wantCount: num(movie.want_watch_count),
    watchedCount: num(movie.watched_count),
    maker: text(movie.maker_name),
    makerId: text(movie.maker_id),
    director: text(movie.director_name),
    directorId: text(movie.director_id),
    publisher: text(movie.publisher_name),
    series: text(movie.series_name),
    seriesId: text(movie.series_id),
    tags: Array.isArray(movie.tags)
      ? movie.tags.map((tag) => ({ id: text(tag?.id), name: text(tag?.name) })).filter((tag) => tag.name)
      : [],
    actors: Array.isArray(movie.actors)
      ? movie.actors.map((actor) => ({
          id: text(actor?.id),
          name: text(actor?.name),
          gender: num(actor?.gender, -1),
          avatar: text(actor?.avatar_url),
        }))
      : [],
    previewVideoUrl: text(movie.preview_video_url),
    previewImages: Array.isArray(movie.preview_images)
      ? movie.preview_images.map((image) => ({
          thumb: text(image?.thumb_url),
          large: text(image?.large_url),
        }))
      : [],
    playSources: Array.isArray(movie.play_sources)
      ? movie.play_sources.map((source) => ({ id: num(source?.id), name: text(source?.name) }))
      : [],
    relatedMovies: Array.isArray(movie.relative_movies)
      ? movie.relative_movies.map(normalizeMovie).filter(Boolean)
      : [],
    actorMovies: Array.isArray(movie.actor_movies)
      ? movie.actor_movies.map(normalizeMovie).filter(Boolean)
      : [],
  }
}

function normalizeMagnet(magnet) {
  const hash = text(magnet?.hash)
  return {
    name: text(magnet?.name) || hash,
    hash,
    link: hash ? `magnet:?xt=urn:btih:${hash}` : '',
    sizeMB: Math.round(num(magnet?.size) * 10) / 10,
    cnsub: magnet?.cnsub === true,
    hd: magnet?.hd === true,
    filesCount: num(magnet?.files_count),
    createdAt: text(magnet?.created_at),
    pikpakUrl: text(magnet?.pikpak_url),
  }
}

function normalizeReview(review) {
  return {
    id: num(review?.id),
    username: text(review?.username),
    score: num(review?.score),
    content: text(review?.content),
    likes: num(review?.likes_count),
    status: text(review?.status_title),
    createdAt: text(review?.created_at),
  }
}

function parsePage(query) {
  const page = Math.max(1, Math.min(9999, parseInt(query.get('page') || '1', 10) || 1))
  const limit = Math.max(1, Math.min(60, parseInt(query.get('limit') || '24', 10) || 24))
  return { page, limit }
}

// ===== 业务路由 =====

async function handleLatest(query) {
  const { page, limit } = parsePage(query)
  const category = text(query.get('category')) || 'all'
  const filterBy = text(query.get('filter')) || 'all'
  const sortBy = text(query.get('sort')) || 'release'
  const params = {
    page,
    limit,
    filter_by: filterBy === 'all' ? undefined : filterBy,
    sort_by: sortBy === 'release' ? undefined : sortBy,
    order_by: 'desc',
    type: category === 'all' ? undefined : CATEGORY_API_TYPES[category],
  }
  return cached(`latest:${category}:${filterBy}:${sortBy}:${page}:${limit}`, 3 * 60 * 1000, async () => {
    const data = await javdbGet('/api/v1/movies/latest', params)
    const items = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
    return { items, page, hasMore: items.length >= limit }
  })
}

// 搜索结果的排序 / 筛选枚举。
// 实测（2026-11-08，真实 JavDB App API）：/api/v2/search 的 movie_sort_by 与 movie_filter_by
// 都真实生效，且**未知值会被静默忽略**（返回结果与不带该参数完全一致，不报错）——
// 所以这里必须用白名单收敛，不能把前端传来的任意字符串直接透传，否则拼错会静默退化成默认排序。
//
// 排序实测依据（q=SSIS）：release 按 release_date 严格倒序；score 经详情接口核对
// 为 4.63→4.60 严格降序；relevance / hit 与不带排序一致；update 与以上都不同。
// 筛选实测依据（q=FC2&movie_type=3）：subtitle 让 has_cnsub 比例 0/20 → 20/20；
// magnets 让 magnets_count>0 比例 0/20 → 20/20；playable 与 all 同集合。
// 传 download / cnsub / hd / 任意乱码值都会被静默忽略，因此不在白名单里。
const SEARCH_SORTS = new Set(['relevance', 'release', 'update', 'score', 'hit', 'want_watch_count', 'watched_count'])
const SEARCH_FILTERS = new Set(['all', 'magnets', 'subtitle', 'playable'])

function normalizeSearchSort(value) {
  const sort = text(value)
  return SEARCH_SORTS.has(sort) ? sort : 'relevance'
}

function normalizeSearchFilter(value) {
  const filter = text(value)
  return SEARCH_FILTERS.has(filter) ? filter : 'all'
}

// 搜索结果本身**不含 score 字段**（只有 id/number/title/封面/时长/magnets_count/has_cnsub/...），
// 所以按评分排序时列表里看不到分数。客户端选中「评分」排序后会调 /api/search-scores
// 对当前页逐条补拉（带缓存），这里就是那个接口的实现。
// 搜索结果补分同样只读详情缓存，不批量请求详情接口（避免触发 JavDB 风控/封号）。
async function handleSearchScores(query) {
  const ids = text(query.get('ids'))
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 40)
  if (!ids.length) return { items: [] }
  const items = []
  for (const id of ids) {
    const detail = cachedDetailValue(id)
    const score = num(detail?.score)
    if (score > 0) items.push({ id, score })
  }
  return { items }
}

async function handleSearch(query) {
  const keyword = text(query.get('q'))
  if (!keyword) return { items: [], page: 1, hasMore: false, keyword }
  const { page, limit } = parsePage(query)
  // sort=release：按发布时间倒序。演员/片商/系列/标签的「作品列表」用它，
  // 比默认的相关性排序更适合一直往下翻。
  const sortBy = normalizeSearchSort(query.get('sort'))
  const filterBy = normalizeSearchFilter(query.get('filter'))
  // 分类（有码/无码/欧美/FC2/动画）。对跨类型关键词（FC2、麻豆、RKPrime）才有意义，
  // 实测 q=FC2&movie_type=3 → 20 条、q=RKPrime&movie_type=2 → 20 条。
  const typeRaw = text(query.get('type'))
  const type = typeRaw === '' ? null : Math.max(0, Math.min(4, parseInt(typeRaw, 10) || 0))
  // 标签 id 逗号列表，可叠加在关键词上。
  const tags = text(query.get('tags'))
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 5)

  const cacheKey = `search:${keyword}:${page}:${limit}:${sortBy}:${filterBy}:${type === null ? 'x' : type}:${tags.join('+')}`
  return cached(cacheKey, 2 * 60 * 1000, async () => {
    const params = { q: keyword, page, limit }
    // 带任一高级参数时才补 App 端的固定字段（movie=1 限定影片结果），
    // 纯关键词搜索保持原样，避免改变既有默认结果。
    const advanced = sortBy !== 'relevance' || filterBy !== 'all' || type !== null || tags.length
    if (advanced) {
      params.movie = 1
      params.movie_sort_by = sortBy
      params.movie_filter_by = filterBy
      if (type !== null) params.movie_type = type
      if (tags.length) params.filter_by_tags = tags.join(',')
    }
    const result = await searchMoviesSecure(params)
    return {
      items: result.items,
      page: result.page || page,
      hasMore: result.hasMore,
      keyword,
      sort: sortBy,
      filter: filterBy,
      type,
      tags,
      source: result.source,
    }
  })
}

// ===== 落地页（按条件浏览）=====
//
// 列表接口只有一个：GET /api/v1/movies/tags，靠 filter_by 的「字母」区分维度：
//
//   标签浏览：{分区}:t:{主筛选}:{标签id逗号列表}:{年}:{月}:
//   实体作品：{分区}:{字母}:{实体 id}[:{主筛选}::]
//             字母 a=演员 s=系列 m=厂商 d=导演 c=番号前缀 t=标签 l=合集
//
// 分区：0 有码 / 1 无码 / 2 欧美 / 3 FC2 / 4 动画；主筛选 p 可播放 m 有磁力 c 有字幕 s 单体 i 剧照 v 预告。
// 内容标签另走独立参数 filter_by_tags（逗号分隔），可以叠在实体掩码上。
// 类型必须带对：同一个 tag id 在 0/1/4 分区下是不同结果集。
const MAIN_FILTER_BY_KEY = { magnets: 'm', subtitle: 'c', playable: 'p' }
const ENTITY_API_SEGMENT = { actor: 'actors', maker: 'makers', series: 'series', director: 'directors', code: 'codes', list: 'lists' }
// 之前误判「只有标签可用」，是因为把实体 id 塞进了标签字母 t 的槽位（0:t::E2Z3M::）。
// 来源：javdb-cli（FlanChanXwO）internal/javdb/appapi/endpoint/browse/masks.go + model/types.go。
const ENTITY_FILTER_LETTER = { actor: 'a', series: 's', maker: 'm', director: 'd', code: 'c', list: 'l' }
// 网页落地页的路径段（App API 没有「某实体的作品列表」，只能抓网页）。
// 番号 / 合集没有对应的实体落地页，走检索兜底。
const ENTITY_WEB_SEGMENT = { actor: 'actors', maker: 'makers', series: 'series', director: 'directors' }
const COLLECTION_SORTS = new Set(['release', 'score', 'update', 'hit', 'want_watch_count', 'watched_count'])

function buildEntityFilterBy(kind, id, type, mainFlags) {
  const letter = ENTITY_FILTER_LETTER[kind]
  if (!letter) return ''
  const zone = Number.isInteger(type) && type >= 0 && type <= 4 ? type : 0
  const base = `${zone}:${letter}:${text(id)}`
  const mains = (Array.isArray(mainFlags) ? mainFlags : [mainFlags]).map((m) => text(m)).filter(Boolean)
  return mains.length ? `${base}:${mains.join(',')}::` : base
}

function normalizeCollectionSort(value) {
  const sort = text(value)
  return COLLECTION_SORTS.has(sort) ? sort : 'release'
}

function buildTagFilterBy(type, tagIds, filterKey) {
  const safeType = Number.isInteger(type) && type >= 0 && type <= 4 ? type : 0
  const main = MAIN_FILTER_BY_KEY[filterKey] || ''
  const ids = (Array.isArray(tagIds) ? tagIds : [tagIds]).map((id) => text(id)).filter(Boolean)
  return `${safeType}:t:${main}:${ids.join(',')}::`
}

// 演员/厂商/系列的资料接口（只有资料 + 作品数，没有作品列表）。
async function fetchEntityInfo(kind, id) {
  const segment = ENTITY_API_SEGMENT[kind]
  if (!segment || !id) return null
  try {
    return await cached(`entity:${kind}:${id}`, 30 * 60 * 1000, async () => {
      const data = await javdbGet(`/api/v1/${segment}/${encodeURIComponent(id)}`, undefined, {
        timeoutMs: 20000,
        retries: 0,
      })
      const entity = data?.[kind] || data?.actor || data?.maker || data?.series || data?.director || null
      if (!entity) return null
      return {
        id: text(entity.id),
        name: text(entity.name),
        videosCount: num(entity.videos_count ?? entity.movies_count),
        avatar: text(entity.avatar_url),
      }
    })
  } catch {
    return null
  }
}

// 演员 / 厂商 / 系列 / 导演 的公开网页落地页（匿名可访问，结构与检索页一致）。
function entityWebPath(kind, id, page) {
  const segment = ENTITY_WEB_SEGMENT[kind]
  if (!segment || !id) return ''
  const suffix = page > 1 ? `?page=${page}` : ''
  return `/${segment}/${encodeURIComponent(id)}${suffix}`
}

function normalizeCode(value) {
  return text(value).toUpperCase().replace(/[\s_-]/g, '')
}

async function handleCollection(query) {
  const kind = text(query.get('kind')) || 'tag'
  const id = text(query.get('id'))
  const name = text(query.get('name')) || id
  const { page, limit } = parsePage(query)
  const filterBy = text(query.get('filter')) || 'all'
  // 标签筛选默认按发布时间；检索类默认相关度（按发布时间会把 FC2 这类无演员元数据的合集顶到前面）。
  const sortBy = text(query.get('sort')) || (kind === 'tag' ? 'release' : '')
  const type = Math.max(0, Math.min(4, parseInt(query.get('type') || '0', 10) || 0))

  if (!id && !name) return { items: [], page, hasMore: false, mode: 'search', kind, id, name, sort: sortBy }

  // 标签：走真正的筛选接口，按标签精确命中，支持分页 / 主筛选 / 排序。
  if (kind === 'tag' && id) {
    const result = await cached(
      `collection:tag:${type}:${id}:${filterBy}:${sortBy}:${page}:${limit}:${javdbAuthToken() ? 'auth' : 'anon'}`,
      2 * 60 * 1000,
      async () => {
        // 与其它接口一致：App API 被拒时退回网页的标签落地页。
        // 网页 /tags?c1=<tagId> 是同一份结果（匿名可用的部分），排序/筛选参数在网页侧不生效，
        // 因此退回时只保证「标签命中」，排序与筛选由调用方按 source 提示。
        const outcome = await withApiOrWeb(
          '/api/v1/movies/tags',
          async () => {
            const data = await javdbGet('/api/v1/movies/tags', {
              filter_by: buildTagFilterBy(type, [id], filterBy),
              page,
              limit,
              sort_by: sortBy === 'score' ? 'score' : 'release',
              order_by: 'desc',
            })
            const list = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
            return { list, currentPage: num(data.current_page, page), source: 'api' }
          },
          async () => {
            const html = await cachedWebPage(`/tags?c1=${encodeURIComponent(id)}${page > 1 ? '&page=' + page : ''}`)
            const web = parseJavdbWebSearch(html, type)
            return { list: web.items, currentPage: page, source: 'web', hasMore: web.hasMore }
          },
        )
        return outcome.value
      },
    )
    return {
      items: result.list,
      page: result.currentPage || page,
      hasMore: result.hasMore ?? result.list.length >= limit,
      mode: 'filter',
      kind,
      id,
      name,
      type,
      filter: filterBy,
      sort: sortBy,
      info: null,
      source: result.source,
    }
  }

  // 厂商 / 系列 / 演员 / 导演 / 番号前缀 / 合集：同一个接口的实体掩码，
  // 例如 0:m:35e（Madonna）、0:d:z8E（导演）、0:c:SSIS（SSIS 前缀全部）、0:l:qbZBP（合集）。
  // 注意番号前缀区分大小写（0:c:SSIS 有结果，0:c:ssis 为空），由客户端传原样前缀。
  if (ENTITY_FILTER_LETTER[kind] && id) {
    const mains = filterBy === 'all' ? [] : [MAIN_FILTER_BY_KEY[filterBy]].filter(Boolean)
    const maskedSort = normalizeCollectionSort(sortBy)
    const cacheKey = `collection:${kind}:${id}:${type}:${filterBy}:${maskedSort}:${page}:${limit}:${javdbAuthToken() ? 'auth' : 'anon'}`
    return cached(cacheKey, 3 * 60 * 1000, async () => {
      // 资料（名称 / 作品数）是锦上添花，失败就当没有，不能拖垮整个列表。
      const infoPromise = fetchEntityInfo(kind, id).catch(() => null)
      const outcome = await withApiOrWeb(
        '/api/v1/movies/tags',
        async () => {
          const data = await javdbGet('/api/v1/movies/tags', {
            filter_by: buildEntityFilterBy(kind, id, type, mains),
            page,
            limit,
            sort_by: maskedSort,
            order_by: 'desc',
          })
          const list = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
          return { list, currentPage: num(data.current_page, page), source: 'api' }
        },
        async () => {
          // 网页落地页：演员 / 厂商 / 系列 / 导演 都有公开列表页，结构与检索页一致。
          const webPath = entityWebPath(kind, id, page)
          if (!webPath) throw new Error('该类型没有可用的网页落地页')
          const html = await cachedWebPage(webPath)
          const web = parseJavdbWebSearch(html, type)
          return { list: web.items, currentPage: page, source: 'web', hasMore: web.hasMore }
        },
      )
      const info = await infoPromise
      return {
        items: outcome.value.list,
        page: outcome.value.currentPage || page,
        hasMore: outcome.value.hasMore ?? outcome.value.list.length >= limit,
        mode: 'entity',
        exact: true,
        kind,
        id,
        name: info?.name || name,
        type,
        filter: filterBy,
        sort: maskedSort,
        info,
        source: outcome.value.source,
      }
    })
  }

  // 番号：App API 没有「按番号直取」的接口（原项目 detailByNumber 也是先搜索再比对番号），
  // 这里做关键词检索 + 番号精确匹配。
  return cached(`collection:search:${kind}:${name}:${page}:${limit}:${sortBy}`, 2 * 60 * 1000, async () => {
    const byRelease = sortBy === 'release'
    const params = { q: name, page, limit }
    if (byRelease) {
      params.movie_sort_by = 'release'
      params.movie_filter_by = 'all'
      params.movie = 1
    }
    const result = await searchMoviesSecure(params)
    let items = result.items
    // 番号是精确值：先只留同一番号，匹配不到再回退到整页搜索结果。
    let exact = false
    if (kind === 'code' && items.length) {
      const wanted = normalizeCode(name)
      const hit = items.filter((item) => normalizeCode(item.code) === wanted)
      if (hit.length) {
        items = hit
        exact = true
      }
    }
    return {
      items,
      page: result.page || page,
      hasMore: exact ? false : result.hasMore,
      mode: 'search',
      exact,
      kind,
      id,
      name,
      type,
      sort: byRelease ? 'release' : 'relevance',
      info: null,
      source: result.source,
    }
  })
}

// 一部影片所属的合集（JavDB 的「清单」）：GET /api/v1/lists/related?movie_id=
async function handleRelatedLists(query) {
  const movieId = text(query.get('movieId')) || text(query.get('movie_id'))
  if (!movieId) return { items: [] }
  const { page, limit } = parsePage(query)
  return cached(`related-lists:${movieId}:${page}:${limit}`, 10 * 60 * 1000, async () => {
    const data = await javdbGet('/api/v1/lists/related', { movie_id: movieId, page, limit }, { timeoutMs: 30000, retries: 0 })
    const items = Array.isArray(data.lists)
      ? data.lists
          .map((item) => ({
            id: text(item?.id),
            name: text(item?.name),
            moviesCount: num(item?.movies_count),
            viewsCount: num(item?.views_count),
          }))
          .filter((item) => item.id && item.name)
      : []
    return { items, page: num(data.current_page, page) }
  })
}

// 我收藏的演员 / 片商 / 系列 / 导演 / 番号。
//
// 这五类只有**读**接口（写操作在 App API 里不存在，已实测 7 种候选路径全部 404）——
// 也就是说「收藏某演员」在 JavDB 里只能通过「关注一个 0:a:<id>:: 掩码」来表达。
// 所以这里只做展示，并在条目上标出「是否已关注」，方便用户把收藏转成关注（才会进信息流）。
const COLLECTED_ENTITY_SPEC = {
  actor: { path: '/api/v1/users/collected_actors', key: 'actors' },
  maker: { path: '/api/v1/users/collected_makers', key: 'makers' },
  series: { path: '/api/v1/users/collected_series', key: 'series' },
  director: { path: '/api/v1/users/collected_directors', key: 'directors' },
  code: { path: '/api/v1/users/collected_codes', key: 'codes' },
}

function normalizeCollectedEntity(kind, item) {
  const id = text(item?.id)
  if (!id) return null
  const name = text(item?.name) || text(item?.name_zht) || id
  return {
    kind,
    id,
    name,
    // 演员有头像，其他类型没有。
    avatar: text(item?.avatar_url),
    otherName: text(item?.other_name),
    type: Math.max(0, Math.min(4, Number(item?.type) || 0)),
    videosCount: num(item?.videos_count),
    uncensored: item?.uncensored === true,
  }
}

async function handleCollectedEntities(query) {
  const kind = text(query.get('kind'))
  const spec = COLLECTED_ENTITY_SPEC[kind]
  if (!spec) {
    const error = new Error('不支持的收藏类型：' + (kind || '(空)'))
    error.javdbBadRequest = true
    throw error
  }
  if (!javdbAuthToken()) {
    const error = new Error('查看收藏需要登录 JavDB（设置 › JavDB 账号）')
    error.javdbAction = 'JWTVerificationError'
    throw error
  }
  const { page, limit } = parsePage(query)
  return cached(`collected-entity:${kind}:${page}:${limit}`, 5 * 60 * 1000, async () => {
    // 只打收藏列表这一个请求，**不**在这里拉关注列表。
    //
    // 原因：所有 App API 请求全局串行限速 500ms（JAVDB_MIN_INTERVAL_MS），
    // 多打一个请求就是实打实多等 0.5–1.5 秒。收藏页进入时前端本来就并发两个请求
    // （清单 + 演员），再各自拖一个关注列表 → 4 个请求排队 ≈ 2–4 秒，就是用户
    // 感知到的「每次都要等 4–5 秒」。
    // 「是否已关注」改由前端拿 /api/follow 的结果在本地比对（那份数据首页已经在用，
    // 且有缓存），后端不再重复请求。
    const data = await javdbGet(spec.path, { page, limit }, { timeoutMs: 30000, retries: 0 })
    const raw = Array.isArray(data?.[spec.key]) ? data[spec.key] : []
    const items = raw.map((item) => normalizeCollectedEntity(kind, item)).filter(Boolean)
    return {
      items,
      kind,
      page: num(data.current_page, page),
      hasMore: items.length >= Math.min(limit, 20),
    }
  })
}

// 我收藏的清单：GET /api/v1/users/collected_lists
//
// JavDB 的「清单」是用户自建的片单（不同于标签/合集）。收藏一个清单后，
// 它会出现在这里，可以像订阅源一样浏览里面的影片。
async function handleCollectedLists(query) {
  const { page, limit } = parsePage(query)
  if (!javdbAuthToken()) {
    const error = new Error('查看收藏的清单需要登录 JavDB（设置 › JavDB 账号）')
    error.javdbAction = 'JWTVerificationError'
    throw error
  }
  return cached(`collected-lists:${page}:${limit}`, 5 * 60 * 1000, async () => {
    const data = await javdbGet('/api/v1/users/collected_lists', { page, limit }, { timeoutMs: 30000, retries: 0 })
    const raw = Array.isArray(data.lists) ? data.lists : Array.isArray(data.items) ? data.items : []
    const items = raw
      .map((item) => ({
        id: text(item?.id),
        name: text(item?.name),
        moviesCount: num(item?.movies_count),
        viewsCount: num(item?.views_count),
        // 清单也有封面（首部影片的封面），列表里用竖版。
        thumb: portraitThumb(text(item?.cover_url) || text(item?.thumb_url)) || '',
        cover: text(item?.cover_url) || text(item?.thumb_url) || '',
        summary: text(item?.summary),
      }))
      .filter((item) => item.id && item.name)
    return {
      items,
      page: num(data.current_page, page),
      hasMore: items.length >= Math.min(limit, 20),
    }
  })
}

async function handleDetail(query) {
  const id = text(query.get('id'))
  if (!id) throw new Error('缺少影片 id')
  const typeHint = Math.max(0, Math.min(4, parseInt(text(query.get('type')), 10) || 0))
  return cached(`detail:${id}:${javdbAuthToken() ? 'auth' : 'anon'}`, 10 * 60 * 1000, async () => {
    const result = await withApiOrWeb(
      '/api/v4/movies',
      async () => {
        const data = await javdbGet(`/api/v4/movies/${encodeURIComponent(id)}`, undefined, { timeoutMs: 120000, retries: 1 })
        if (!data.movie) throw new Error('影片详情为空')
        const normalized = normalizeDetail(data.movie)
        // 预告片地址带临时签名，不进入 10 分钟详情缓存；播放时由 /preview 现取。
        normalized.previewVideoUrl = ''
        normalized.source = 'api'
        return normalized
      },
      async () => {
        const html = await cachedWebPage(`/v/${encodeURIComponent(id)}`)
        return parseJavdbWebDetail(html, id, typeHint)
      },
    )
    return result.value
  })
}

// 预告片地址带临时签名：每次播放前现取，不进入详情缓存。
async function handlePreview(query) {
  const id = text(query.get('id'))
  if (!id) throw new Error('缺少影片 id')
  // 未登录时预告片不可取（详情已用网页兜底），返回空地址让客户端按无预告处理。
  // 走 withApiOrWeb 的冷却逻辑：知道当前登录态会被拒时不再每次都空转一趟。
  if (apiAuthBlocked('/api/v4/movies')) return { url: '' }
  try {
    const data = await javdbGet(`/api/v4/movies/${encodeURIComponent(id)}`, undefined, {
      timeoutMs: 120000,
      retries: 1,
    })
    return { url: text(data.movie?.preview_video_url) }
  } catch (error) {
    if (isJavdbAuthError(error)) {
      markApiAuthBlocked('/api/v4/movies')
      return { url: '' }
    }
    throw error
  }
}

async function handleMagnets(query) {
  const id = text(query.get('id'))
  if (!id) throw new Error('缺少影片 id')
  // 磁力接口也开始强制 JWT（匿名返回 請登錄帳號）；缓存键带上登录态，避免登录后仍读到匿名结果。
  return cached(`magnets:${id}:${javdbAuthToken() ? 'auth' : 'anon'}`, 10 * 60 * 1000, async () => {
    const result = await withApiOrWeb(
      '/api/v1/movies/magnets',
      async () => {
        const data = await javdbGet(`/api/v1/movies/${encodeURIComponent(id)}/magnets`, undefined, {
          timeoutMs: 120000,
          retries: 1,
        })
        return {
          items: Array.isArray(data.magnets) ? data.magnets.map(normalizeMagnet).filter((m) => m.hash) : [],
          source: 'api',
        }
      },
      async () => {
        // 这里和详情共用同一次网页抓取（详情通常已经在抓或刚抓完），磁力几乎立刻返回。
        const html = await cachedWebPage(`/v/${encodeURIComponent(id)}`)
        const items = parseJavdbWebMagnets(html)
        if (!items.length) throw new Error('磁力链接需要登录 JavDB 才能获取，请在「设置 › JavDB 账号」登录后重试')
        return { items, source: 'web' }
      },
    )
    return result.value
  })
}

async function handleRankings(query) {
  const { page, limit } = parsePage(query)
  const category = text(query.get('category')) || 'censored'
  const period = ['daily', 'weekly', 'monthly'].includes(text(query.get('period')))
    ? text(query.get('period'))
    : 'daily'
  const type = CATEGORY_API_TYPES[category] ?? 0
  // 排行榜接口也收紧了登录；匿名时退回公开网页 /rankings/movies，网页卡片结构与检索页一致。
  return cached(`rank:${category}:${period}:${page}:${limit}:${javdbAuthToken() ? 'auth' : 'anon'}`, 5 * 60 * 1000, async () => {
    const result = await withApiOrWeb(
      '/api/v1/rankings',
      async () => {
        const data = await javdbGet('/api/v1/rankings', { type, period, page, limit }, { timeoutMs: 120000, retries: 1 })
        const items = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
        return { items, page, period, category, hasMore: items.length >= Math.min(limit, 60), source: 'api' }
      },
      async () => {
        const html = await cachedWebPage(rankingsWebPath(category, period, page))
        if (!rankingWebPage(category, html).ok) {
          throw new Error(`「${RANKING_CATEGORY_LABELS[category] || category}」排行榜需要登录 JavDB 才能查看（设置 › JavDB 账号）`)
        }
        const web = parseJavdbWebSearch(html, type)
        return { items: web.items, page, period, category, hasMore: web.hasMore, source: 'web' }
      },
    )
    return result.value
  })
}

async function handleTags(query) {
  const category = text(query.get('category')) || 'censored'
  const type = CATEGORY_API_TYPES[category] ?? 0
  return cached(`tags:${category}`, 30 * 60 * 1000, async () => {
    // 标签接口没有网页兜底；但同样值得记冷却 ——
    // 匿名态下它必然返回「請登錄帳號」，冷却期内直接抛可读错误，省掉一趟 360ms 的空转。
    const result = await withApiOrWeb('/api/v2/tags', async () => {
      const data = await javdbGet('/api/v2/tags', { type }, { timeoutMs: 60000, retries: 1 })
      return data
    })
    const data = result.value
    const groups = Array.isArray(data.tags)
      ? data.tags.map((group) => ({
          category: text(group?.category),
          categoryId: text(group?.category_id),
          tags: Array.isArray(group?.tags)
            ? group.tags.map((tag) => ({ id: text(tag?.id), name: text(tag?.name) })).filter((tag) => tag.name)
            : [],
        }))
      : []
    return { groups }
  })
}

async function handleReviews(query) {
  const id = text(query.get('id'))
  if (!id) throw new Error('缺少影片 id')
  const { page, limit } = parsePage(query)
  const sort = text(query.get('sort')) || 'hotly'
  return cached(`reviews:${id}:${page}:${limit}:${sort}`, 5 * 60 * 1000, async () => {
    const data = await javdbGet(`/api/v1/movies/${encodeURIComponent(id)}/reviews`, {
      page,
      limit,
      sort_by: sort,
    }, { timeoutMs: 120000, retries: 1 })
    return {
      items: Array.isArray(data.reviews) ? data.reviews.map(normalizeReview) : [],
      page,
      hasMore: Array.isArray(data.reviews) && data.reviews.length >= Math.min(limit, 20),
    }
  })
}

// 评论列表。
//
// JavDB 没有「全站最新评论」的独立端点（/api/v1/reviews 必须带 movie_id，
// 网页侧 /reviews 也没有列表页）。但 /api/v1/reviews/hotly 的 period 参数
// 实际决定的是**时间窗口**，可用值实测为 day / week / month / year / all
// （不带 -ly 后缀的是窗口式：day 返回当天、all 返回 2019 年至今的“最热”）。
// 所以「最新」= period=day（当天窗口里按热度），这是当前上游能拿到的最接近“最新”的语义，
// 比 all（会被 2019 年的老热评长期占位）明显更“新”。
const REVIEW_PERIODS = ['day', 'week', 'month', 'year', 'all']

async function handleHotReviews(query) {
  const { page, limit } = parsePage(query)
  const raw = text(query.get('period'))
  // 默认改成 day（最新）：老版本默认 all，首屏永远是几年前的帖子，观感像“不更新”。
  const period = REVIEW_PERIODS.includes(raw) ? raw : 'day'
  return cached(`hot-reviews:${period}:${page}:${limit}`, 8 * 60 * 1000, async () => {
    const data = await javdbGet('/api/v1/reviews/hotly', { period, page, limit }, { timeoutMs: 120000, retries: 1 })
    const items = Array.isArray(data.reviews)
      ? data.reviews.map((review) => ({
          ...normalizeReview(review),
          movie: normalizeMovie(review?.movie),
        }))
      : []
    return { items, page, period, hasMore: items.length >= Math.min(limit, 20) }
  })
}

// ===== 我的关注：信息流刷新 =====
//
// 每个源拉「第一页」（按发布时间倒序），与上次的水位 seenIds 求差集 → 就是这段时间的新作品。
// 一次刷新产出两类东西：
//   · feed 里新增若干条动态（一条动态 = 某个源这次新增的作品集合）；
//   · 源上记录 lastNewCount（这次新增几部），前端可以直接显示「更新 N 部」。
// 没有更新的源不产出动态 —— 对应需求里「没有就不显示」。
const FOLLOW_REFRESH_PAGE_SIZE = 24
const FOLLOW_REFRESH_CONCURRENCY = 2

function followSourcePath(source) {
  const page = 1
  if (source.kind === 'tag') return `/tags?c1=${encodeURIComponent(source.id)}`
  const segment = ENTITY_WEB_SEGMENT[source.kind]
  if (!segment) return ''
  return `/${segment}/${encodeURIComponent(source.id)}${page > 1 ? '?page=' + page : ''}`
}

// 拉某个源的最新一页作品。优先走 App API（快、字段全），失败退回网页。
async function fetchFollowSourcePage(source) {
  const pageSize = FOLLOW_REFRESH_PAGE_SIZE
  // 番号前缀：App API 的实体掩码 c 就是「该前缀的全部作品」。
  if (source.kind === 'code') {
    const outcome = await withApiOrWeb(
      '/api/v1/movies/tags',
      async () => {
        const data = await javdbGet('/api/v1/movies/tags', {
          filter_by: buildEntityFilterBy('code', source.id, source.type, []),
          page: 1,
          limit: pageSize,
          sort_by: 'release',
          order_by: 'desc',
        })
        const list = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
        return { items: list, source: 'api' }
      },
      async () => {
        const webPath = followSourcePath({ ...source, kind: 'code' })
        if (!webPath) throw new Error('番号没有可用的网页落地页')
        const html = await cachedWebPage(webPath)
        return { items: parseJavdbWebSearch(html, source.type).items, source: 'web' }
      },
    )
    return outcome.value
  }
  if (source.kind === 'tag') {
    const outcome = await withApiOrWeb(
      '/api/v1/movies/tags',
      async () => {
        const data = await javdbGet('/api/v1/movies/tags', {
          filter_by: buildTagFilterBy(source.type, [source.id], 'all'),
          page: 1,
          limit: pageSize,
          sort_by: 'release',
          order_by: 'desc',
        })
        const list = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
        return { items: list, source: 'api' }
      },
      async () => {
        const html = await cachedWebPage(followSourcePath(source))
        return { items: parseJavdbWebSearch(html, source.type).items, source: 'web' }
      },
    )
    return outcome.value
  }
  // 演员 / 片商 / 系列 / 导演
  const outcome = await withApiOrWeb(
    '/api/v1/movies/tags',
    async () => {
      const data = await javdbGet('/api/v1/movies/tags', {
        filter_by: buildEntityFilterBy(source.kind, source.id, source.type, []),
        page: 1,
        limit: pageSize,
        sort_by: 'release',
        order_by: 'desc',
      })
      const list = Array.isArray(data.movies) ? data.movies.map(normalizeMovie).filter(Boolean) : []
      return { items: list, source: 'api' }
    },
    async () => {
      const webPath = followSourcePath(source)
      if (!webPath) throw new Error('该类型没有可用的网页落地页')
      const html = await cachedWebPage(webPath)
      return { items: parseJavdbWebSearch(html, source.type).items, source: 'web' }
    },
  )
  return outcome.value
}

// 刷新全部关注源，产出增量动态。
//
// 并发控制在 2：JavDB 对高频请求有风控，串行又太慢（20 个源要等很久）。
async function refreshFollowFeed(options = {}) {
  const store = loadFollowStore()
  // 关注列表以 JavDB 账号为准（登录时）：直接用 handleFollowList 的结果，
  // 否则「刷新」只会看到本地那几条，账号里已有的关注一条都不刷。
  const merged = await handleFollowList()
  // special（出版社 / 全站字幕等）没有可用的作品列表落地页，刷新也拿不到数据，
  // 只会白白占一次请求配额，这里跳过；它们仍在「关注管理」里可见可取消。
  const sources = merged.sources.filter((item) => FOLLOW_KINDS.has(item.kind) && item.id)
  if (!sources.length) return { sources: [], feed: store.feed.slice(0, FOLLOW_FEED_LIMIT), refreshed: 0, newSources: 0, loggedIn: merged.loggedIn }

  const results = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(FOLLOW_REFRESH_CONCURRENCY, sources.length) }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= sources.length) return
      const source = sources[index]
      try {
        const page = await fetchFollowSourcePage(source)
        results.push({ source, page, error: null })
      } catch (error) {
        results.push({ source, page: null, error: error?.message || String(error) })
      }
    }
  })
  await Promise.all(workers)

  const now = Date.now()
  const newEntries = []
  let newSources = 0
  for (const { source, page, error } of results) {
    // 本地水位记录按 kind:id@filterKey 定位；没有就建一条（这样账号里已有的关注
    // 第一次刷新就能建立水位，之后才开始产生增量动态）。
    const key = followKey(source.kind, source.id, source.filterKey)
    let current = store.sources.find((item) => followKey(item.kind, item.id, item.filterKey) === key)
    if (!current) {
      current = normalizeFollowSource({
        kind: source.kind,
        id: source.id,
        filterKey: source.filterKey,
        name: source.name,
        avatar: source.avatar,
        type: source.type,
      })
      if (!current) continue
      store.sources.push(current)
    }
    // 远端名字比本地新（用户可能在 JavDB 上改过），顺手同步过来。
    if (source.name && source.name !== current.name) current.name = source.name
    if (error || !page) {
      // 拉取失败：不改水位，避免把失败当成「全部都是新的」。
      current.lastError = String(error || 'unknown')
      continue
    }
    delete current.lastError
    const items = Array.isArray(page.items) ? page.items.filter((item) => item && item.id) : []
    const seen = new Set(current.seenIds || [])
    const isFirstTime = seen.size === 0
    // 第一次刷新只建立水位，不把整个历史都当成「新更新」—— 否则刚关注一个演员
    // 就会刷出 24 条动态，信息流立刻被淹掉。
    const fresh = isFirstTime ? [] : items.filter((item) => !seen.has(item.id))
    // 水位 = 本次第一页 ∪ 旧水位（保留旧 id，防止第一页翻动后老作品被当成新的）。
    const nextSeen = []
    const pushSeen = (id) => { if (id && nextSeen.length < FOLLOW_SEEN_LIMIT && !nextSeen.includes(id)) nextSeen.push(id) }
    items.forEach((item) => pushSeen(item.id))
    ;(current.seenIds || []).forEach(pushSeen)
    current.seenIds = nextSeen
    current.lastCheckedAt = now
    current.lastNewCount = fresh.length
    if (fresh.length) {
      newSources += 1
      newEntries.push({
        id: `${source.kind}:${source.id}:${now}:${fresh.length}`,
        kind: source.kind,
        sourceId: source.id,
        sourceName: current.name || source.name,
        avatar: current.avatar || source.avatar || '',
        type: source.type,
        at: now,
        count: fresh.length,
        // 一条动态最多带 24 部；前端折叠显示前几部 + 「查看全部」。
        items: fresh.map((item) => ({
          id: item.id,
          code: item.code,
          title: item.title,
          cover: item.cover,
          thumb: item.thumb,
          releaseDate: item.releaseDate,
          duration: item.duration,
          score: item.score,
        })),
        origin: page.source,
      })
    }
  }

  if (newEntries.length) {
    // 新的在前；同一次刷新的多条按源名排一下，观感稳定。
    store.feed = newEntries.concat(store.feed).slice(0, FOLLOW_FEED_LIMIT)
  }
  saveFollowStore()
  return {
    loggedIn: merged.loggedIn,
    sources: listFollowSources().map((item) => ({
      kind: item.kind,
      id: item.id,
      name: item.name,
      avatar: item.avatar,
      type: item.type,
      addedAt: item.addedAt,
      lastCheckedAt: item.lastCheckedAt,
      lastNewCount: item.lastNewCount,
      lastError: item.lastError || '',
      initialized: (item.seenIds || []).length > 0,
    })),
    feed: store.feed.slice(0, FOLLOW_FEED_LIMIT),
    refreshed: results.length,
    newSources,
  }
}

// 关注列表 = JavDB 官方关注 ∪ 本地水位。
//
// 关注关系以 JavDB 为准（登录后能跨设备同步、和网页/App 共用）；
// 本地只保存每个源的「水位」seenIds（用于算增量），以及头像这类远端不返回的展示字段。
// 未登录时退化成纯本地关注（仍可用，只是不跨设备）。
// 添加关注：先写 JavDB 官方关注（登录时），再落本地水位记录。
//
// 为什么要两边都写：
//   · JavDB 侧是「关注关系」的唯一真相，跨设备/跨客户端同步；
//   · 本地侧存的是 seenIds 水位，远端不提供，必须自己维护才能算增量。
async function handleFollowAdd(body) {
  const kind = text(body?.kind)
  const id = text(body?.id)
  const name = text(body?.name) || id
  const type = Math.max(0, Math.min(4, Number(body?.type) || 0))
  if (!FOLLOW_KINDS.has(kind) || !id) {
    const error = new Error('关注类型或 id 无效')
    error.javdbBadRequest = true
    throw error
  }
  const mask = followMask(kind, id, type)
  if (!mask) {
    const error = new Error('无法为该类型生成关注条件')
    error.javdbBadRequest = true
    throw error
  }
  let remoteAdded = null
  if (javdbAuthToken()) {
    // 已关注时服务端返回「標簽已存在」，不算失败。
    try {
      remoteAdded = await addJavdbFollowing(mask, name)
    } catch (error) {
      if (!/已存在|already/i.test(String(error?.message || ''))) throw error
    }
  }
  addFollowSource({ kind, id, name, avatar: text(body?.avatar), type })
  return handleFollowList()
}

async function handleFollowRemove(body) {
  const kind = text(body?.kind)
  const id = text(body?.id)
  if (!FOLLOW_KINDS.has(kind) || !id) {
    const error = new Error('关注类型或 id 无效')
    error.javdbBadRequest = true
    throw error
  }
  if (javdbAuthToken()) {
    // 先按掩码找到远端那条关注，再删。
    try {
      const remote = await fetchJavdbFollowing()
      const mask = followMask(kind, id, Math.max(0, Math.min(4, Number(body?.type) || 0)))
      const hit = remote.find((item) => item.value === mask)
        || remote.find((item) => item.kind === kind && item.id === id)
      if (hit && hit.remoteId) await removeJavdbFollowing(hit.remoteId)
    } catch (error) {
      log('删除 JavDB 关注失败：' + (error?.message || error))
    }
  }
  removeFollowSource(kind, id)
  return handleFollowList()
}

async function handleFollowList() {
  const local = listFollowSources()
  const localByKey = new Map(local.map((item) => [followKey(item.kind, item.id, item.filterKey), item]))
  let remote = []
  let remoteError = ''
  if (javdbAuthToken()) {
    try {
      remote = await fetchJavdbFollowing()
    } catch (error) {
      remoteError = error?.message || String(error)
    }
  }
  const sources = []
  const seenKeys = new Set()
  for (const item of remote) {
    if (!item.kind || !item.id || !FOLLOW_DISPLAY_KINDS.has(item.kind)) continue
    const key = followKey(item.kind, item.id, item.filterKey)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    const localItem = localByKey.get(key)
    sources.push({
      kind: item.kind,
      id: item.id,
      filterKey: item.filterKey || '',
      name: item.name || localItem?.name || item.id,
      avatar: localItem?.avatar || '',
      type: item.type,
      remoteId: item.remoteId,
      mask: item.value,
      source: 'javdb',
      addedAt: localItem?.addedAt || 0,
      lastCheckedAt: localItem?.lastCheckedAt || 0,
      lastNewCount: localItem?.lastNewCount || 0,
      lastError: localItem?.lastError || '',
      initialized: (localItem?.seenIds || []).length > 0,
    })
  }
  // 未登录 / 远端拉取失败时，把本地关注也带上，保证功能不空。
  for (const item of local) {
    const key = followKey(item.kind, item.id, item.filterKey)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    sources.push({
      kind: item.kind,
      id: item.id,
      filterKey: item.filterKey || '',
      name: item.name,
      avatar: item.avatar,
      type: item.type,
      remoteId: 0,
      mask: followMask(item.kind, item.id, item.type),
      source: 'local',
      addedAt: item.addedAt,
      lastCheckedAt: item.lastCheckedAt,
      lastNewCount: item.lastNewCount,
      lastError: item.lastError || '',
      initialized: (item.seenIds || []).length > 0,
    })
  }
  return {
    sources,
    feed: loadFollowStore().feed.slice(0, FOLLOW_FEED_LIMIT),
    loggedIn: Boolean(javdbAuthToken()),
    remoteError,
    // 上次刷新时间：前端用它判断「距上次是否超过 3 小时」，决定要不要自动刷。
    lastRefreshedAt: loadFollowStore().updatedAt || 0,
  }
}

async function handleHome(query) {
  const category = text(query.get('category')) || 'all'
  const [latest, ranking] = await Promise.allSettled([
    handleLatest(new URLSearchParams({ page: '1', limit: '18', category: category === 'all' ? '' : category })),
    handleRankings(new URLSearchParams({ page: '1', limit: '12', period: 'daily', category })),
  ])
  return {
    latest: latest.status === 'fulfilled' ? latest.value.items : [],
    ranking: ranking.status === 'fulfilled' ? ranking.value.items : [],
    errors: [latest, ranking].filter((item) => item.status === 'rejected').map((item) => String(item.reason)),
  }
}

// ===== HTTP 工具 =====

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload ?? null)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function ok(res, data) {
  sendJson(res, 200, { ok: true, data })
}

function fail(res, status, error) {
  // JavDB 2026-11 起逐批把 App API 收紧到必须登录；把原始「請登錄帳號」换成能照着做的提示，
  // 免得每个模块都弹同一句看不懂的报错。
  const upgrade = isJavdbUpgradeRequired(error)
  const authRequired = isJavdbAuthError(error)
  let message
  if (upgrade) {
    // 上游已经关闭了第三方登录通道：这时候叫用户去「登录」是误导 ——
    // 实测连不存在的账号都返回 UpgradeRequired，登录根本走不通。
    message = 'JavDB 已关闭 App 登录通道（返回 UpgradeRequired），该功能暂时不可用；' +
      '详情、磁力、排行榜、厂商/演员作品列表仍可通过网页读取。'
  } else if (authRequired) {
    message = '需要登录 JavDB 才能使用该功能（设置 › JavDB 账号）'
  } else {
    message = error?.message ? String(error.message) : String(error)
  }
  const payload = { ok: false, error: message }
  // 鉴权类错误不该是 500：它不是服务端故障，而是「当前账号状态做不到」。
  // 统一用 401，让客户端能按类型提示而不是当成崩溃。
  const finalStatus = authRequired ? 401 : (error?.javdbBadRequest ? 400 : status)
  if (authRequired) payload.requiresLogin = true
  if (upgrade) payload.requiresUpgrade = true
  sendJson(res, finalStatus, payload)
}

function rejected(ctx, req, res) {
  const connection = ctx.get('connection')
  if (!connection || typeof connection.requestRejection !== 'function') return false
  const rejection = connection.requestRejection({ headers: req.headers })
  if (rejection === undefined) return false
  res.writeHead(rejection)
  res.end()
  return true
}

function isAllowedImageHost(hostname) {
  const host = hostname.toLowerCase()
  return (
    host === 'tp.spfcas.com' ||
    host.endsWith('.spfcas.com') ||
    // 2026-12 起 App API 的封面 CDN 陆续切到 tp.mllsh.com（直接返回异或混淆图，
    // 仍是老的 JavDbImageDecryptor 格式），旧域名 tp.spfcas.com 暂时仍可用。
    host === 'tp.mllsh.com' ||
    host.endsWith('.mllsh.com') ||
    host === 'c0.jdbstatic.com' ||
    host.endsWith('.jdbstatic.com') ||
    host === 'pics.dmm.co.jp' ||
    host.endsWith('.dmm.co.jp') ||
    host.endsWith('.upload18.cc') ||
    host.endsWith('.upload18.org') ||
    host === 'javdb.com' ||
    host.endsWith('.javdb.com') ||
    host.endsWith('.javdb580.com') ||
    host === 'apidd.spthgb.com' ||
    host.endsWith('.spthgb.com') ||
    host === 'apidd.czssdgz.com' ||
    host.endsWith('.czssdgz.com')
  )
}

// ===== 剧照 / 封面取图线路 =====
//
// c0.jdbstatic.com 走 Cloudflare：TLS 握手就要 1.2–1.8s，且大图（剧照 _l_ 80–110KB）
// 经常长挂 —— 实测同批 20 张里 p50 293ms，但会夹着 20s 以上直接超时的请求。
// 缩略图（_s_，4–6KB）因为体积小，同样的长挂不容易触发超时，所以「小图秒开、大图转圈」。
//
// JavDB 自己的图片镜像 tp.spfcas.com/<token>/<原路径> 上是**同一批文件**：
// 实测 4 部片 × 各 3 组小图/大图共 24 组，23 组解密后 md5 完全一致，剩下 1 组像素尺寸也相同；
// 20 张大图 p50 从 293ms 降到 71ms、p90 121ms、无长挂。
// 所以按「镜像优先、原地址兜底」取图：镜像取不到（token 轮换、路径未覆盖）就退回原地址。
const IMAGE_MIRROR_HOSTS = ['tp.spfcas.com', 'tp.mllsh.com']
const IMAGE_MIRROR_TOKEN = 'rhe951l4q'
const IMAGE_MIRROR_ROOTS = ['covers/', 'small_covers/', 'samples/', 'images/']
const IMAGE_ATTEMPT_TIMEOUT_MS = 8000
const IMAGE_TOTAL_TIMEOUT_MS = 20000

function imageMirrorUrl(parsed, host) {
  const hostname = parsed.hostname.toLowerCase()
  // 本来就是镜像域名（或别的 CDN）就不改写。
  if (!hostname.endsWith('jdbstatic.com')) return null
  const pathname = parsed.pathname.replace(/^\/+/, '')
  if (!IMAGE_MIRROR_ROOTS.some((root) => pathname.startsWith(root))) return null
  return new URL(`https://${host}/${IMAGE_MIRROR_TOKEN}/${pathname}${parsed.search}`)
}

// 解密后的图片按「原地址」缓存：灯箱来回切、关闭再打开同一张都是零往返。
const IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024
const imageCache = new Map()
let imageCacheBytes = 0

// 镜像熔断：镜像整体不可用（域名解析失败 / token 轮换 / 被墙）时，
// 不要每张图都先白等一趟再回退 —— 那样反而比原来更慢。
// 连续失败 IMAGE_MIRROR_FAIL_LIMIT 次就停用一段时间，期间直接走原地址。
// 404 也算失败：token 一换，镜像会对**每一张**图都返回 404，
// 若把 404 当成「这张图它没有」而不计数，就会每张图都多绕一趟白等。
// 计数在成功时归零，所以「个别图缺失、其余正常」不会误触发熔断。
const IMAGE_MIRROR_FAIL_LIMIT = 4
const IMAGE_MIRROR_COOLDOWN_MS = 5 * 60 * 1000
let imageMirrorFailures = 0
let imageMirrorBlockedUntil = 0

function imageMirrorAvailable() {
  if (Date.now() < imageMirrorBlockedUntil) return false
  return true
}

function noteImageMirrorResult(ok) {
  if (ok) {
    imageMirrorFailures = 0
    return
  }
  imageMirrorFailures += 1
  if (imageMirrorFailures >= IMAGE_MIRROR_FAIL_LIMIT) {
    imageMirrorBlockedUntil = Date.now() + IMAGE_MIRROR_COOLDOWN_MS
    imageMirrorFailures = 0
  }
}

// 镜像明确拒绝（404/403）＝「这套路径 / token 上没有这张图」，
// 与网络层失败（超时、连不上）区分开：前者立刻换原地址，后者才值得熔断。
function isMirrorMiss(error) {
  return /HTTP (?:403|404)\b/.test(String((error && error.message) || ''))
}

function imageCacheGet(key) {
  const hit = imageCache.get(key)
  if (!hit) return null
  imageCache.delete(key)
  imageCache.set(key, hit)
  return hit
}

function imageCacheSet(key, entry) {
  if (!entry || !entry.buffer) return
  const size = entry.buffer.length
  if (size > IMAGE_CACHE_MAX_BYTES / 4) return
  const prev = imageCache.get(key)
  if (prev) {
    imageCacheBytes -= prev.buffer.length
    imageCache.delete(key)
  }
  imageCache.set(key, entry)
  imageCacheBytes += size
  while (imageCacheBytes > IMAGE_CACHE_MAX_BYTES && imageCache.size > 1) {
    const oldest = imageCache.keys().next().value
    const dropped = imageCache.get(oldest)
    imageCache.delete(oldest)
    if (dropped) imageCacheBytes -= dropped.buffer.length
  }
}

async function fetchImageEntry(parsed, signal) {
  const response = await fetchWithHostRedirects(parsed, {
    headers: {
      'user-agent': UA_DESKTOP,
      referer: 'https://javdb.com/',
      accept: 'image/avif,image/webp,image/jpeg,image/png,image/*,*/*;q=0.8',
    },
    allowedHost: isAllowedImageHost,
    signal,
  })
  if (!response.ok) {
    try {
      await response.body?.cancel?.()
    } catch {
      /* ignore */
    }
    throw new Error(`图片 HTTP ${response.status}`)
  }
  const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase()
  const isImageHeader = type.startsWith('image/') && type !== 'image/svg+xml'
  const isOctetStream = type === '' || type === 'application/octet-stream' || type === 'binary/octet-stream'
  if (!isImageHeader && !isOctetStream) {
    throw new Error('上游返回的不是受支持的图片类型')
  }
  const rawBuffer = await readBodyLimited(response, 20 * 1024 * 1024)
  const buffer = decryptJavdbImage(rawBuffer)
  const detected = imageMimeType(buffer)
  if (!detected) {
    throw new Error('图片解密后仍不是受支持的图片格式')
  }
  return { buffer, type: detected }
}

function sendImage(res, entry) {
  res.writeHead(200, {
    'content-type': entry.type,
    'content-length': entry.buffer.length,
    // 剧照地址带 hash 语义（同一 URL 内容不变），可以放心长缓存，
    // 减少灯箱来回切换时的重复往返。
    'cache-control': 'public, max-age=604800',
    'x-content-type-options': 'nosniff',
  })
  res.end(entry.buffer)
}

async function fetchWithHostRedirects(target, options) {
  const { headers, signal, allowedHost, maxRedirects = 3 } = options
  let current = target instanceof URL ? target : new URL(target)
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(current.toString(), {
      headers,
      redirect: 'manual',
      signal,
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (!location) return response
      const next = new URL(location, current)
      if (!/^https?:$/.test(next.protocol) || !allowedHost(next.hostname)) {
        throw new Error('重定向目标不在白名单')
      }
      current = next
      continue
    }
    return response
  }
  throw new Error('重定向次数过多')
}

function imageMimeType(buffer) {
  if (!buffer || buffer.length < 12) return ''
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png'
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'image/gif'
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return ''
}

/**
 * JavDB 封面图接口返回的是「首字节 XOR key + 逐字节异或」的轻量混淆图。
 * 这里复刻 AvPlay 的 JavDbImageDecryptor：第一字节是 key，其余字节 XOR key。
 */
function decryptJavdbImage(buffer) {
  if (!buffer || buffer.length <= 1) return buffer
  if (imageMimeType(buffer)) return buffer
  const key = buffer[0]
  const out = Buffer.allocUnsafe(buffer.length - 1)
  for (let i = 0; i < out.length; i += 1) out[i] = buffer[i + 1] ^ key
  return out
}

async function handleImage(req, res, url) {
  const target = url.searchParams.get('url')
  if (!target) return fail(res, 400, '缺少 url')
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    return fail(res, 400, '非法图片地址')
  }
  if (!/^https?:$/.test(parsed.protocol) || !isAllowedImageHost(parsed.hostname)) {
    return fail(res, 403, '图片域名不在白名单')
  }
  const cacheKey = parsed.toString()
  const cached = imageCacheGet(cacheKey)
  if (cached) return sendImage(res, cached)

  // 单张总预算 20s：每一条线路各自 8s，超时就换下一条，
  // 不再让一次长挂把整张图拖到 20s 才失败（那正是「大图转圈」的直接观感）。
  const deadline = Date.now() + IMAGE_TOTAL_TIMEOUT_MS
  const candidates = []
  if (imageMirrorAvailable()) {
    for (const host of IMAGE_MIRROR_HOSTS) {
      const mirror = imageMirrorUrl(parsed, host)
      if (mirror) candidates.push({ url: mirror, mirror: true })
    }
  }
  candidates.push({ url: parsed, mirror: false })

  let lastError = null
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]
    const budget = Math.min(IMAGE_ATTEMPT_TIMEOUT_MS, deadline - Date.now())
    if (budget <= 0) break
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), budget)
    try {
      const entry = await fetchImageEntry(candidate.url, controller.signal)
      if (candidate.mirror) noteImageMirrorResult(true)
      imageCacheSet(cacheKey, entry)
      return sendImage(res, entry)
    } catch (error) {
      lastError = error
      if (candidate.mirror) {
        noteImageMirrorResult(false)
        // 镜像明确说「没有这张图」（404/403）时，别再去试下一个镜像 ——
        // 两个镜像用的是同一套路径与 token，一起 404 只会白等一趟。
        // 直接跳到原地址兜底。
        if (isMirrorMiss(error)) {
          const fallbackIndex = candidates.findIndex((item) => !item.mirror)
          if (fallbackIndex > i) i = fallbackIndex - 1
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }
  if (lastError) {
    return fail(res, 502, lastError.message ? String(lastError.message) : String(lastError))
  }
  return fail(res, 504, '图片取图超时')
}

function isAllowedStreamHost(hostname) {
  const host = hostname.toLowerCase()
  const domains = [
    'jdforrepam.com', 'hnhr01.com', 'spfcas.com', 'jdbstatic.com', 'dmm.co.jp',
    'surrit.com', 'spthgb.com', 'czssdgz.com', 'helvid.com', 'upload18.org',
    'upload18.cc', 'memojav.org', 'jable.tv', 'javmenu.com', 'javmenu.link',
    'javgg.net', 'jav.guru', 'av01.media', 'iw01.xyz', 'earnvidjavgg.xyz',
    'googleusercontent.com', 'googlevideo.com',
  ]
  return domains.some((domain) => host === domain || host.endsWith('.' + domain))
}

function streamRefererFor(hostname) {
  const host = hostname.toLowerCase()
  const matches = (domain) => host === domain || host.endsWith('.' + domain)
  if (matches('helvid.com') || matches('upload18.org') || matches('upload18.cc')) return 'https://upload18.org/'
  if (matches('memojav.org')) return 'https://memojav.org/'
  if (matches('surrit.com') || matches('missav.ai') || matches('missav.ws') || matches('missav.com')) return 'https://missav.ai/'
  if (matches('jable.tv')) return 'https://jable.tv/'
  if (matches('javmenu.com') || matches('javmenu.link')) return 'https://javmenu.com/'
  if (matches('javgg.net') || matches('earnvidjavgg.xyz')) return 'https://javgg.net/'
  if (matches('jav.guru')) return 'https://jav.guru/'
  if (matches('av01.media') || matches('iw01.xyz')) return 'https://www.av01.media/'
  return 'https://javdb.com/'
}

function isSurritHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return host === 'surrit.com' || host.endsWith('.surrit.com')
}

// surrit.com 会对 Node/OpenSSL 的 TLS 指纹返回 403，但系统 curl（Schannel）可以正常访问。
// 只在 surrit 这条链路用 curl 作为传输层，避免为整个插件引入 TLS 依赖。
async function curlFetchSurrit(target, range, maxTimeSec = 60) {
  const curl = process.platform === 'win32' ? 'curl.exe' : 'curl'
  const marker = '\n__DSH_JAV_CURL__'
  const rangeValue = range ? String(range).replace(/^bytes=/i, '') : ''
  const budget = Math.max(5, Number(maxTimeSec) || 60)
  const args = [
    '-sS', '-L', '--max-time', String(budget), '--connect-timeout', '15',
    '-A', UA_DESKTOP,
    '-e', 'https://missav.ai/',
  ]
  if (rangeValue) args.push('-r', rangeValue)
  args.push('-w', marker + '%{http_code}__%{content_type}__%{size_download}', target)
  const stdout = await new Promise((resolve, reject) => {
    execFile(curl, args, { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024, timeout: budget * 1000 + 15000 }, (error, out) => {
      if (error) reject(error)
      else resolve(out)
    })
  })
  const markerBuffer = Buffer.from(marker, 'utf8')
  const markerAt = stdout.lastIndexOf(markerBuffer)
  if (markerAt < 0) throw new Error('surrit curl 返回格式异常')
  const body = stdout.subarray(0, markerAt)
  const meta = stdout.subarray(markerAt + markerBuffer.length).toString('utf8')
  const [statusText, contentType, sizeText] = meta.split('__')
  const status = Number(statusText) || 502
  return {
    status,
    body,
    contentType: (contentType || '').split(';')[0].toLowerCase(),
    size: Number(sizeText) || body.length,
  }
}

async function handleSurritStream(req, res, parsed) {
  const range = req.headers && req.headers.range
  const result = await curlFetchSurrit(parsed.toString(), range)
  if (result.status >= 400) {
    res.writeHead(result.status, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end(`stream upstream ${result.status}`)
  }
  const pathname = parsed.pathname.toLowerCase()
  if (pathname.endsWith('.m3u8') || result.contentType.includes('mpegurl')) {
    const text = result.body.toString('utf8')
    if (!text.trimStart().startsWith('#EXTM3U')) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('invalid HLS playlist')
    }
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed) return line
        if (trimmed.startsWith('#')) {
          return trimmed.replace(/URI="([^"]+)"/g, (_match, inner) => `URI="${proxiedSegment(parsed, inner)}"`)
        }
        return proxiedSegment(parsed, trimmed)
      })
      .join('\n')
    res.writeHead(200, {
      'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
    })
    return res.end(rewritten)
  }
  const contentType = result.body.length && result.body[0] === 0x47 ? 'video/mp2t' : (result.contentType || 'video/mp2t')
  const headers = {
    'content-type': contentType,
    'content-length': result.body.length,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=3600',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'content-length, content-range, accept-ranges',
  }
  res.writeHead(range ? 206 : 200, headers)
  res.end(result.body)
}

function proxiedSegment(baseUrl, raw) {
  if (/^(data|blob|urn|mailto):/i.test(String(raw).trim())) return raw
  try {
    const absolute = new URL(raw, baseUrl).toString()
    return `${STREAM_PREFIX}?url=${encodeURIComponent(absolute)}`
  } catch {
    return raw
  }
}

async function handleStream(req, res, url) {
  const target = url.searchParams.get('url')
  if (!target) return fail(res, 400, '缺少 url')
  // 兼容旧版客户端：它会把 115 的本地代理地址再次塞进通用 /stream?url=。
  try {
    const internal = new URL(target, 'http://dsh.invalid')
    if (internal.pathname === STREAM_115_PREFIX) {
      return drive115.handleStream(req, res, internal)
    }
  } catch {
    /* continue as normal external stream */
  }
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    return fail(res, 400, '非法流地址')
  }
  if (!/^https?:$/.test(parsed.protocol) || !isAllowedStreamHost(parsed.hostname)) {
    return fail(res, 403, '不支持的协议或流地址')
  }
  if (isSurritHost(parsed.hostname)) {
    try {
      return await handleSurritStream(req, res, parsed)
    } catch (error) {
      return fail(res, 502, error)
    }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90000)
  try {
    const referer = streamRefererFor(parsed.hostname)
    const headers = {
      'user-agent': UA_DESKTOP,
      referer,
      origin: referer.replace(/\/$/, ''),
      accept: '*/*',
    }
    if (req.headers.range) headers.range = req.headers.range
    const response = await fetchWithHostRedirects(parsed, {
      headers,
      allowedHost: isAllowedStreamHost,
      signal: controller.signal,
    })
    if (!response.ok) {
      res.writeHead(response.status, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end(`stream upstream ${response.status}`)
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType.includes('text/html')) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('stream upstream returned HTML')
    }
    let finalUrl = parsed
    try {
      finalUrl = new URL(response.url || parsed.toString())
    } catch {
      /* ignore */
    }
    const pathname = finalUrl.pathname.toLowerCase()
    if (pathname.endsWith('.m3u8') || contentType.includes('mpegurl')) {
      const textBody = (await readBodyLimited(response, 2 * 1024 * 1024)).toString('utf8')
      if (!textBody.trimStart().startsWith('#EXTM3U')) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('invalid HLS playlist')
      }
      const rewritten = textBody
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim()
          if (!trimmed) return line
          if (trimmed.startsWith('#')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_match, inner) => `URI="${proxiedSegment(finalUrl, inner)}"`)
          }
          return proxiedSegment(finalUrl, trimmed)
        })
        .join('\n')
      res.writeHead(200, {
        'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
      })
      return res.end(rewritten)
    }
    const buffer = await readBodyLimited(response, 128 * 1024 * 1024)
    const headersOut = {
      'content-type': contentType || 'application/octet-stream',
      'content-length': buffer.length,
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-length, content-range, accept-ranges',
    }
    const contentRange = response.headers.get('content-range')
    if (contentRange) headersOut['content-range'] = contentRange
    res.writeHead(response.status === 206 ? 206 : 200, headersOut)
    res.end(buffer)
  } finally {
    clearTimeout(timer)
  }
}

// ===== 静态资源 =====

function handleAsset(req, res, url) {
  const rel = url.pathname.slice(ASSET_PREFIX.length).replace(/^\/+/, '')
  const assets = {
    'hls.min.js': () => {
      if (!hlsBuffer) hlsBuffer = fs.readFileSync(path.join(PLUGIN_DIR, 'assets', 'hls.min.js'))
      return hlsBuffer
    },
    'artplayer.min.js': () => {
      if (!artplayerBuffer) artplayerBuffer = fs.readFileSync(path.join(PLUGIN_DIR, 'assets', 'artplayer.min.js'))
      return artplayerBuffer
    },
  }
  const load = assets[rel]
  if (!load) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('not found')
  }
  try {
    const buffer = load()
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'public, max-age=86400',
      'content-length': buffer.length,
    })
    res.end(buffer)
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('asset missing: ' + (error?.message ?? String(error)))
  }
}

// ===== API 分发 =====

function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        try { req.destroy() } catch { /* ignore */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!size) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

async function handleApi(req, res, url) {
  const pathname = url.pathname.slice(API_PREFIX.length) || '/'
  const query = url.searchParams
  if (pathname === '/115' || pathname.startsWith('/115/')) {
    return handle115Api(req, res, url, pathname)
  }
  switch (pathname) {
    case '/health':
      return ok(res, {
        provider: 'JavDB',
        base: activeApiHost || JAVDB_DEFAULT_BASE,
        candidates: JAVDB_HOSTS,
        time: new Date().toISOString(),
        cacheEntries: cache.size,
        drive115: { loggedIn: drive115.loggedIn },
        javdbAccount: javdbAccountStatus(),
      })
    case '/javdb/status':
      return ok(res, javdbAccountStatus())
    case '/javdb/captcha':
      return ok(res, await javdbFetchCaptcha())
    case '/javdb/login':
      return ok(res, await handleJavdbLogin(await readJsonBody(req)))
    case '/javdb/logout':
      return ok(res, handleJavdbLogout())
    case '/follow':
      return ok(res, await handleFollowList())
    case '/follow/refresh':
      return ok(res, await refreshFollowFeed())
    case '/follow/add': {
      const body = await readJsonBody(req)
      return ok(res, await handleFollowAdd(body))
    }
    case '/follow/remove': {
      const body = await readJsonBody(req)
      return ok(res, await handleFollowRemove(body))
    }
    case '/home':
      return ok(res, await handleHome(query))
    case '/latest':
      return ok(res, await handleLatest(query))
    case '/search':
      return ok(res, await handleSearch(query))
    case '/search-scores':
      return ok(res, await handleSearchScores(query))
    case '/collection':
      return ok(res, await handleCollection(query))
    case '/collected-entities':
      return ok(res, await handleCollectedEntities(query))
    case '/collected-lists':
      return ok(res, await handleCollectedLists(query))
    case '/related-lists':
      return ok(res, await handleRelatedLists(query))
    case '/detail':
      return ok(res, await handleDetail(query))
    case '/preview':
      return ok(res, await handlePreview(query))
    case '/magnets':
      return ok(res, await handleMagnets(query))
    case '/rankings':
      return ok(res, await handleRankings(query))
    case '/tags':
      return ok(res, await handleTags(query))
    case '/reviews':
      return ok(res, await handleReviews(query))
    case '/hot-reviews':
      return ok(res, await handleHotReviews(query))
    case '/play-sources':
      return ok(res, await handlePlaySources(query))
    case '/play-resolve':
      return ok(res, await handlePlayResolve(query))
    case '/subtitles/search':
      return ok(res, await searchSubtitles({
        code: query.get('code'),
        keyword: query.get('q') || query.get('keyword'),
        source: query.get('source'),
      }))
    case '/subtitles/fetch':
      return ok(res, await fetchSubtitleByToken(query.get('token')))
    case '/movie-summaries':
      return ok(res, await handleMovieSummaries(query))
    default:
      return fail(res, 404, `未知接口 ${pathname}`)
  }
}

// ===== 插件入口 =====

export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: API_PREFIX,
          handler: async (req, res) => {
            if (rejected(ctx, req, res)) return
            const url = new URL(req.url ?? '/', 'http://dsh.invalid')
            try {
              await handleApi(req, res, url)
            } catch (error) {
              ctx.logger?.warn?.(`dsh-jav: API ${url.pathname} 失败 — ${error?.message ?? error}`)
              // 状态码交给 fail() 决定：鉴权类错误应当是 401 而不是 500。
              // 这里写死 500 会让「需要登录」在界面上显示成「加载失败：HTTP 500」，
              // 把可操作的账号问题伪装成服务端崩溃。
              if (!res.headersSent) fail(res, 500, error)
              else res.end()
            }
          },
        }),
      'dsh-jav: 数据 API 路由',
    )

    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: IMAGE_PREFIX,
          handler: async (req, res) => {
            // 图片是 <img> 资源请求，不能像 fetch 一样附带 Connection 的自定义头；
            // 该路由只读、只允许白名单图片域名，因此不做 Connection 拒绝检查。
            const url = new URL(req.url ?? '/', 'http://dsh.invalid')
            try {
              await handleImage(req, res, url)
            } catch (error) {
              if (!res.headersSent) fail(res, 502, error)
              else res.end()
            }
          },
        }),
      'dsh-jav: 图片代理路由',
    )

    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: STREAM_PREFIX,
          handler: async (req, res) => {
            // 视频分片由 hls.js / video 原生请求，同样无法附加自定义认证头；
            // 该路由只读、只允许白名单流媒体域名，因此不做 Connection 拒绝检查。
            if (req.method === 'OPTIONS') {
              res.writeHead(204, {
                'access-control-allow-origin': '*',
                'access-control-allow-methods': 'GET,HEAD,OPTIONS',
                'access-control-allow-headers': 'range,accept,content-type',
                'access-control-max-age': '86400',
              })
              return res.end()
            }
            const url = new URL(req.url ?? '/', 'http://dsh.invalid')
            try {
              await handleStream(req, res, url)
            } catch (error) {
              if (!res.headersSent) fail(res, 502, error)
              else res.end()
            }
          },
        }),
      'dsh-jav: HLS 流代理路由',
    )

    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: STREAM_115_PREFIX,
          handler: async (req, res) => {
            if (req.method === 'OPTIONS') {
              res.writeHead(204, {
                'access-control-allow-origin': '*',
                'access-control-allow-methods': 'GET,HEAD,OPTIONS',
                'access-control-allow-headers': 'range,accept,content-type',
                'access-control-max-age': '86400',
              })
              return res.end()
            }
            const url = new URL(req.url ?? '/', 'http://dsh.invalid')
            try {
              await drive115.handleStream(req, res, url)
            } catch (error) {
              if (!res.headersSent) fail(res, 502, error)
              else res.end()
            }
          },
        }),
      'dsh-jav: 115 流代理路由',
    )

    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: ASSET_PREFIX,
          handler: async (req, res) => {
            const url = new URL(req.url ?? '/', 'http://dsh.invalid')
            handleAsset(req, res, url)
          },
        }),
      'dsh-jav: 静态资源路由',
    )
  })
}

// 仅用于本机自检（不参与插件运行时）
export const __test = {
  handleLatest,
  handleSearch,
  handleSearchScores,
  normalizeSearchSort,
  normalizeSearchFilter,
  SEARCH_SORTS,
  SEARCH_FILTERS,
  handleCollection,
  handleRelatedLists,
  buildTagFilterBy,
  buildEntityFilterBy,
  normalizeCollectionSort,
  normalizeCode,
  handleDetail,
  handlePreview,
  handleJavdbLogin,
  handleJavdbLogout,
  javdbFetchCaptcha,
  javdbLoginWithCaptcha,
  apiHeaders,
  javdbGet,
  javdbPostForm,
  portraitThumb,
  normalizeMovie,
  refreshFollowFeed,
  handleFollowList,
  handleFollowAdd,
  handleFollowRemove,
  followMask,
  parseFollowMask,
  fetchJavdbFollowing,
  handleCollectedEntities,
  reloadFollowStore,
  addFollowSource,
  removeFollowSource,
  listFollowSources,
  handleApi,
  readJsonBody,
  javdbAccountStatus,
  parseJavdbWebDetail,
  parseJavdbWebSearch,
  parseJavdbWebMagnets,
  isJavdbPreviewImage,
  searchJavdbWeb,
  fetchJavdbWebPage,
  searchMoviesSecure,
  handleMagnets,
  handleRankings,
  handleTags,
  handleReviews,
  handleHotReviews,
  handlePlaySources,
  handlePlayResolve,
  handleMovieSummaries,
  handleStream,
  handleImage,
  normalizeMovie,
  normalizeDetail,
  makeSignature,
  javdbGet,
  // MissAV 多版本探测 / 分辨率解析（单元测试用）
  MISSAV_VARIANTS,
  missAvPageUrl,
  parseHlsResolutions,
  dedupeMissAvHits,
  detectMissAvSources,
}
