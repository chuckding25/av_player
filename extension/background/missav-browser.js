/**
 * MissAV 浏览器兜底：用扩展自己的标签页过 Cloudflare 挑战。
 *
 * 原插件（Node 宿主）的做法是 spawn 一个独立的 Chrome、开远程调试端口、再用 CDP 读 DOM。
 * 浏览器扩展里没有子进程，但**我们本身就在浏览器里**，所以等价能力是：
 *   chrome.tabs.create(...)                开标签页
 *   chrome.scripting.executeScript(...)    在页面里跑探针表达式读 surrit UUID
 *
 * 语义与原来一致：
 *   - 两个版本页（有码 / 无码破解）各开一个标签页并行读；
 *   - 被 Cloudflare 卡住时继续轮询等挑战通过；
 *   - 番号对不上、或后缀不存在跳回原页的，靠 UUID 去重兜掉；
 *   - 读完一定关标签页（原实现 kill 掉子进程）。
 *
 * 两个浏览器特有的坑（都实测过）：
 *   1. **后台标签页会被 Chrome 节流**：`active: false` 的页面里，定时器与脚本执行
 *      会被降频到分钟级，Cloudflare 的挑战脚本因此迟迟跑不完，表现为「一直停在
 *      正在进行安全验证」。所以这里必须把标签页置为前台（active: true）。
 *   2. 挑战通过前 `document.title` 是「请稍候…」，正文只有几十字节；
 *      判断「是否还在挑战」不能只看 UUID 是否为空，否则会把「还没通过」当成
 *      「这一版不存在」而提前放弃。
 */

const MISSAV_BASES = ['https://missav.ai', 'https://missav.ws', 'https://missav.com']

const MISSAV_VARIANTS = [
  { key: 'censored', suffix: '', label: '有码' },
  { key: 'uncensored-leak', suffix: '-uncensored-leak', label: '无码破解' },
]

function missAvPageUrl(base, code, variant) {
  return `${base}/cn/${encodeURIComponent(String(code).toLowerCase())}${variant.suffix}`
}

function missAvVariantFromUrl(value) {
  const path = String(value || '').toLowerCase()
  return path.includes('-uncensored-leak') ? MISSAV_VARIANTS[1] : MISSAV_VARIANTS[0]
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 页面内探针：只回传几十字节的 UUID 与状态，不搬 300KB 的 outerHTML。
function probeFunction() {
  var html = document.documentElement.outerHTML
  var text = html.split('\\/').join('/').replace(/\\u0026/gi, '&')
  var plain = text.match(/https?:\/\/surrit\.com\/([0-9a-f-]{36})\//i)
  var packed = text.match(/surrit\.com\/([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})/i)
  var title = document.title || ''
  var body = document.body ? document.body.innerText.slice(0, 400) : ''
  return {
    url: location.href,
    ready: document.readyState,
    title: title,
    // 挑战页特征：标题「请稍候…」/「Just a moment」，正文含「正在进行安全验证」
    challenge: /Just a moment|challenge-platform|正在进行安全验证|安全验证|请稍候/i.test(title + body),
    // 正文长度也能区分：挑战页只有几十字节
    bodyLength: body.length,
    uuid: plain ? plain[1] : (packed ? [packed[1], packed[2], packed[3], packed[4], packed[5]].join('-') : ''),
  }
}

/**
 * 轮询单个标签页直到拿到 surrit UUID。
 * 返回 { url, uuid, challenge }：challenge=true 表示到超时仍在挑战页。
 */
async function readTab(tabId, timeoutMs) {
  const startedAt = Date.now()
  let lastUrl = ''
  let sawChallenge = false
  let sawContent = false
  let notFoundStreak = 0

  while (Date.now() - startedAt < timeoutMs) {
    let state = null
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId }, func: probeFunction })
      state = results && results[0] ? results[0].result : null
    } catch {
      // 标签页正在导航 / 已被关闭：下一轮再试
      state = null
    }

    if (state) {
      if (state.url) lastUrl = state.url
      if (state.challenge) sawChallenge = true
      // 拿到过非挑战页的实质内容（正文有长度），说明域名本身是通的
      if (!state.challenge && state.bodyLength > 200) sawContent = true

      if (!state.challenge) {
        if (state.uuid) return { url: lastUrl, uuid: state.uuid, challenge: false, reachable: true }
        // 页面已加载完、不是挑战页、连续两次都没有播放地址：这一版确实不存在。
        // 注意：挑战期间不能累计这个计数，否则会把「还没通过」当成「不存在」。
        if (state.ready === 'complete') {
          notFoundStreak += 1
          if (notFoundStreak >= 2) break
        }
      } else {
        notFoundStreak = 0
      }
    }
    await delay(700)
  }
  return { url: lastUrl, uuid: '', challenge: sawChallenge, reachable: sawContent }
}

/**
 * 打开 MissAV 页面读 surrit UUID。
 *
 * 关键：标签页必须是前台（active: true）。后台标签页会被 Chrome 节流，
 * Cloudflare 挑战脚本跑不完，会一直停在验证页（实测 25 秒都不通过）。
 * 读完立即关闭，用户只会看到标签页闪一下。
 */
export async function fetchMissAvViaChromeBrowser(code, log = () => {}) {
  const lowerCode = String(code).toLowerCase()
  const opened = []
  try {
    // 依次尝试域名，直到有一个域名真的开出页面。
    let base = MISSAV_BASES[0]
    let openedOk = false
    for (const candidate of MISSAV_BASES) {
      try {
        const url = missAvPageUrl(candidate, code, MISSAV_VARIANTS[0])
        const tab = await chrome.tabs.create({ url, active: true })
        opened.push(tab.id)
        base = candidate
        openedOk = true
        // 第二个版本页（无码破解）。也放前台，保证不被节流。
        const tab2 = await chrome.tabs.create({
          url: missAvPageUrl(candidate, code, MISSAV_VARIANTS[1]),
          active: true,
        })
        opened.push(tab2.id)
        break
      } catch {
        continue
      }
    }
    if (!openedOk || !opened.length) throw new Error('无法打开 MissAV 标签页')

    log(`MissAV ${code} 已开 ${opened.length} 个标签页（${base}），等待 Cloudflare 挑战通过`)

    // 两个版本页并行读；Cloudflare 通过通常需要 5–15 秒，预算给 20 秒。
    const settled = await Promise.all(opened.map((tabId) => readTab(tabId, 20000)))

    const hits = []
    let challengeStuck = false
    let anyReachable = false
    settled.forEach((entry) => {
      if (entry && entry.reachable) anyReachable = true
      if (entry && entry.challenge && !entry.uuid) challengeStuck = true
      if (!entry || !entry.uuid) return
      // 同一份会话可能残留上一次检测的标签页，番号对不上的不要。
      if (!String(entry.url || '').toLowerCase().includes(lowerCode)) return
      hits.push({ variant: missAvVariantFromUrl(entry.url), uuid: entry.uuid, pageUrl: entry.url })
    })

    if (!hits.length && challengeStuck && anyReachable) {
      // 页面确实打开了但停在验证页：这是 Cloudflare 拦截，与「没有播放源」不同。
      throw new Error('MissAV 被 Cloudflare 安全验证拦截，请稍后重试或换用其它源')
    }
    if (!hits.length && !anyReachable) {
      // 一个页面都没能真正打开：域名不可达（网络 / DNS / 被墙），不是验证问题。
      throw new Error('MissAV 域名无法访问（网络不可达），请检查网络或换用其它源')
    }
    return hits
  } finally {
    for (const tabId of opened) {
      try { await chrome.tabs.remove(tabId) } catch { /* 已关闭 */ }
    }
  }
}
