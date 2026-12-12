/**
 * 动态请求头注入（Referer / Cookie）。
 *
 * 背景
 * ----
 * 浏览器安全模型禁止 JS 设置 Referer 和 Cookie 这两个请求头：
 *   - Referer 由浏览器按同源/跨域策略自动生成；
 *   - Cookie 由 Cookie 存储（document.cookie / chrome.cookies）管理，fetch 头会被剥离。
 * 原插件是 Node 宿主，这两者都是普通头，直接写就行。移植到扩展必须换一条路。
 *
 * 方案
 * ----
 * 静态规则（rules/referer.json，DNR）覆盖「按站点固定 referer」的情况 ——
 * 播放源、封面图这些每个站点一个固定值，静态规则足够，且性能最好。
 *
 * 但 115 的 Cookie 是**用户登录后动态获得**的，而且每个请求可能不同（云下载还要额外 cookie），
 * 静态规则无法表达。这里用 DNR 的动态会话规则（updateSessionRules）：
 *   - 每次带自定义头的请求前，先注册一条只作用于「这一次请求的唯一 URL」的规则；
 *   - 请求结束后立即删除该规则。
 *
 * 代价是每请求一次 DNR 往返（本地，通常 <1ms），但换来的是**与原实现完全等价的头注入能力**。
 * 这也是唯一能在 MV3 里注入 Cookie 的官方途径（chrome.declarativeNetRequest 明确支持 set cookie）。
 */

const SESSION_RULE_BASE = 900000
let nextRuleId = SESSION_RULE_BASE
const activeRules = new Map()

// 单条请求的临时规则 TTL：防止异常路径下规则泄漏
const RULE_TTL_MS = 30000

function pickRuleId() {
  const id = nextRuleId
  nextRuleId += 1
  if (nextRuleId > SESSION_RULE_BASE + 20000) nextRuleId = SESSION_RULE_BASE
  return id
}

/**
 * 注册一条只命中「某个精确 URL」的请求头注入规则。
 * 返回 ruleId，调用方负责在请求结束后 releaseRule(ruleId)。
 */
async function injectHeaders(targetUrl, headers) {
  const entries = Object.entries(headers).filter(([, value]) => value !== undefined && value !== null && value !== '')
  if (!entries.length) return null

  let parsed
  try { parsed = new URL(targetUrl) } catch { return null }
  if (!/^https?:$/.test(parsed.protocol)) return null

  const ruleId = pickRuleId()
  // urlFilter 只锚定开头、不锚定结尾：播放地址常带查询串（?e=...&h=...&sign=...），
  // 若用 |...| 双锚点会永远匹配不上（实测 helvid 的带签名地址就因此注入失败）。
  // 前缀锚定 + 精确 origin/path 已经足够唯一，且能覆盖任意查询串变体。
  const filterUrl = parsed.origin + parsed.pathname

  const rule = {
    id: ruleId,
    priority: 100,
    action: {
      type: 'modifyHeaders',
      requestHeaders: entries.map(([header, value]) => ({
        header: header.toLowerCase(),
        operation: 'set',
        value: String(value),
      })),
    },
    condition: {
      urlFilter: '|' + filterUrl,
      resourceTypes: ['xmlhttprequest', 'media', 'other'],
    },
  }

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [rule],
    })
    activeRules.set(ruleId, Date.now())
    setTimeout(() => { releaseRule(ruleId) }, RULE_TTL_MS)
    return ruleId
  } catch (error) {
    console.warn('[jav-ext] DNR 注入失败', error && error.message)
    return null
  }
}

async function releaseRule(ruleId) {
  if (!ruleId || !activeRules.has(ruleId)) return
  activeRules.delete(ruleId)
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] })
  } catch { /* 已被清理 */ }
}

/**
 * 带自定义头的 fetch：注册临时 DNR 规则 → fetch → 释放规则。
 * headers 里允许 referer / origin / cookie / user-agent 这类浏览器禁改的头。
 */
async function fetchWithHeaders(target, init = {}) {
  const { headers: customHeaders, ...rest } = init
  const injectable = {}
  const passthrough = {}
  // user-agent 同样是 forbidden header name：fetch 里设置会被浏览器**静默丢弃**，
  // 服务端只会看到浏览器自己的 UA。115 的 lixianssp 接口正是按 UA 选择密钥体系的
  // （带 115disk 的 UA 走 App 的 m115 密钥，普通 Chrome UA 走网页版密钥），
  // UA 一旦被剥离，我们加密的载荷服务端就解不开，返回纯文本 "decode fail!"。
  // 所以 UA 必须和 cookie / referer / origin 一样交给 DNR 注入。
  const PROTECTED = new Set(['referer', 'origin', 'cookie', 'user-agent'])

  for (const [key, value] of Object.entries(customHeaders || {})) {
    if (value === undefined || value === null) continue
    if (PROTECTED.has(key.toLowerCase())) injectable[key] = value
    else passthrough[key] = value
  }

  const ruleId = Object.keys(injectable).length ? await injectHeaders(target, injectable) : null
  try {
    return await fetch(target, { ...rest, headers: passthrough })
  } finally {
    if (ruleId) releaseRule(ruleId)
  }
}

// 清理所有残留规则（扩展启动时调用）
async function clearInjectedRules() {
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules()
    const ids = existing.map((rule) => rule.id).filter((id) => id >= SESSION_RULE_BASE)
    if (ids.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids })
    activeRules.clear()
  } catch { /* 首次启动无规则 */ }
}

export { injectHeaders, releaseRule, fetchWithHeaders, clearInjectedRules }
