#!/usr/bin/env node
/**
 * 两端对齐检查（plugin client.js ↔ extension panel.js，plugin index.js ↔ extension host/index.js）
 *
 * 为什么需要它：本项目的扩展端是插件端的**手工移植副本**，同步靠脚本批量替换。
 * 脚本里只要有一处断言失败，那段代码就静默不写入 —— 而 `node --check`（语法）
 * 和 `verify.mjs`（顶层函数完整性）都发现不了，于是出现：
 *   · 样式裸奔（CSS 类没搬过去）
 *   · 文案显示成原始 key（字典键没搬过去）
 *   · 点按钮没反应（事件回调引用了不存在的变量）
 *   · 页面空白（tab 分支整段缺失）
 * 这个脚本用「差集」把这四类一次性查出来。
 *
 * 用法: node extension/tools/check-parity.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const PLUGIN = path.join(ROOT, 'dsh-jav-plugin')
const EXT = path.join(ROOT, 'extension')

const read = (p) => fs.readFileSync(p, 'utf8')

let failed = 0
const section = (title) => console.log('\n=== ' + title + ' ===')
const check = (label, missing, extra) => {
  if (missing.length || (extra && extra.length)) {
    failed += 1
    console.log('  ✗ ' + label)
    if (missing.length) console.log('      client 有 / panel 缺: ' + missing.join(', '))
    if (extra && extra.length) console.log('      panel 有 / client 缺: ' + extra.join(', '))
  } else {
    console.log('  ✓ ' + label)
  }
}

// ---------- 1. 前端：CSS 类 ----------
section('CSS 类对齐（client.js ↔ panel.js）')
{
  const c = read(path.join(PLUGIN, 'client.js'))
  const e = read(path.join(EXT, 'app/panel.js'))
  const grab = (s) => new Set([...s.matchAll(/\.(jv-[a-z0-9-]+)/g)].map((m) => m[1]))
  const cs = grab(c)
  const es = grab(e)
  check('CSS 类', [...cs].filter((x) => !es.has(x)).sort(), [...es].filter((x) => !cs.has(x)).sort())
}

// ---------- 2. 前端：文案 key ----------
section('文案 key 对齐（client.js ↔ panel.js）')
{
  const c = read(path.join(PLUGIN, 'client.js'))
  const e = read(path.join(EXT, 'app/panel.js'))
  const grab = (s) => new Set([...s.matchAll(/^\s{4,10}([a-zA-Z][A-Za-z0-9_]*):\s*['"]/gm)].map((m) => m[1]))
  const cs = grab(c)
  const es = grab(e)
  // 合理差异：扩展有独立的主题切换 UI（panel.js 里 themeDark 等），插件端没有这块；
  // 反向的 fill/method/stroke 等是 SVG 属性被正则误抓，不是文案 key。
  const KNOWN_EXTRA = new Set(['themeDark','themeDarkOn','themeLight','themeLightOn','themeDesc','themeTitle','fill','method','persistKey','stroke','strokeLinecap','strokeLinejoin'])
  const missing = [...cs].filter((x) => !es.has(x)).sort()
  const extra = [...es].filter((x) => !cs.has(x) && !KNOWN_EXTRA.has(x)).sort()
  check('文案 key', missing, extra)
}

// ---------- 3. 前端：tab 分支覆盖 ----------
section('tab 分支覆盖（有入口必须有渲染分支）')
for (const [name, file] of [['client.js', path.join(PLUGIN, 'client.js')], ['panel.js', path.join(EXT, 'app/panel.js')]]) {
  const s = read(file)
  const targets = new Set([...s.matchAll(/setTab\('([a-z0-9]+)'\)/g)].map((m) => m[1]))
  const branches = new Set([...s.matchAll(/tab === '([a-z0-9]+)'/g)].map((m) => m[1]))
  const missing = [...targets].filter((x) => !branches.has(x)).sort()
  if (missing.length) {
    failed += 1
    console.log('  ✗ ' + name + ' 缺少渲染分支: ' + missing.join(', '))
  } else {
    console.log('  ✓ ' + name + '（' + branches.size + ' 个分支）')
  }
}

// ---------- 4. 后端：顶层函数 / 常量对齐 ----------
section('后端符号对齐（index.js ↔ host/index.js）')
{
  const c = read(path.join(PLUGIN, 'index.js'))
  const e = read(path.join(EXT, 'background/host/index.js'))
  const grab = (s) => new Set([
    ...[...s.matchAll(/^(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1]),
    ...[...s.matchAll(/^const\s+([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]),
  ])
  const cs = grab(c)
  const es = grab(e)
  // 合理差异：MissAV 的 Cloudflare 绕过方式不同 ——
  // 插件端用 missAvProbeExpression 起本机 Chrome 探测；扩展端用
  // fetchMissAvViaChromeBrowser（chrome.tabs + scripting），函数名不同。
  const KNOWN_DIFF = new Set(['missAvProbeExpression','openMissAvTab','readMissAvPage'])
  check('顶层函数/常量', [...cs].filter((x) => !es.has(x) && !KNOWN_DIFF.has(x)).sort())
}

// ---------- 5. 前端：事件回调里引用的裸标识符 ----------
section('事件回调标识符（onClick/onChange 里引用了未定义变量）')
for (const [name, file] of [['client.js', path.join(PLUGIN, 'client.js')], ['panel.js', path.join(EXT, 'app/panel.js')]]) {
  const s = read(file)
  // 收集全文定义过的标识符（粗粒度：任何 const/let/var/function/解构/prop）
  const defined = new Set()
  for (const m of s.matchAll(/(?:const|let|var)\s+(\w+)/g)) defined.add(m[1])
  for (const m of s.matchAll(/(?:const|let|var)\s+\[([^\]]+)\]/g)) m[1].split(',').forEach((x) => defined.add(x.trim().split(/[=:]/)[0].trim()))
  for (const m of s.matchAll(/(?:const|let|var)\s+\{([^}]+)\}/g)) m[1].split(',').forEach((x) => defined.add(x.trim().split(/[=:]/)[0].trim()))
  for (const m of s.matchAll(/(?:async\s+)?function\s+(\w+)/g)) defined.add(m[1])
  // 函数参数解构：function Foo({ a, b, c }) —— 这些也是作用域内的合法变量
  for (const m of s.matchAll(/function\s+\w+\s*\(\s*\{([^}]+)\}/g)) {
    m[1].split(',').forEach((x) => defined.add(x.trim().split(/[=:]/)[0].trim()))
  }
  // 箭头函数参数解构：({ a, b }) => ...
  for (const m of s.matchAll(/\(\s*\{([^}]+)\}\s*\)\s*=>/g)) {
    m[1].split(',').forEach((x) => defined.add(x.trim().split(/[=:]/)[0].trim()))
  }
  for (const m of s.matchAll(/(\w+)\s*[,:]\s*(?:async\s*)?\([^)]*\)\s*=>/g)) defined.add(m[1])
  for (const m of s.matchAll(/(\w+)\s*[,:]\s*(?:async\s*)?function/g)) defined.add(m[1])
  for (const m of s.matchAll(/(?:async\s*)?\(([^)]*)\)\s*=>/g)) m[1].split(',').forEach((x) => defined.add(x.trim().split('=')[0].trim()))
  for (const m of s.matchAll(/(?:async\s+)?(\w+)\s*=>/g)) defined.add(m[1])
  const GLOBALS = new Set(['h','React','window','document','console','Math','JSON','Object','Array','String','Number','Boolean','Date','Promise','Set','Map','WeakMap','fetch','setTimeout','clearTimeout','setInterval','clearInterval','undefined','null','true','false','NaN','Infinity','parseInt','parseFloat','isNaN','encodeURIComponent','decodeURIComponent','encodeURI','decodeURI','localStorage','navigator','location','alert','confirm','requestAnimationFrame','cancelAnimationFrame','IntersectionObserver','ResizeObserver','MutationObserver','URL','URLSearchParams','FormData','Blob','File','FileReader','Image','Audio','Event','CustomEvent','Error','TypeError','RegExp','Symbol','Uint8Array','Buffer','chrome','structuredClone','queueMicrotask','performance','crypto','btoa','atob','arguments','this','super','require','module','exports','process','globalThis','eval','isFinite','escape','unescape'])
  const KW = new Set(['if','for','while','switch','catch','return','typeof','function','new','delete','void','in','of','do','else','try','finally','throw','case','break','continue','instanceof','yield','await','async'])
  // 只看事件回调体内调用的裸函数
  const bad = new Set()
  for (const m of s.matchAll(/on(?:Click|Change|KeyDown|Submit|Input|Error|Load)\s*:\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*([\s\S]{0,400}?)(?=\n\s{2,}\w|\n\s*\}\))/g)) {
    for (const call of m[1].matchAll(/(?<![.\w$])([a-zA-Z_$][\w$]*)\s*\(/g)) {
      const id = call[1]
      if (!defined.has(id) && !GLOBALS.has(id) && !KW.has(id)) bad.add(id)
    }
  }
  if (bad.size) {
    failed += 1
    console.log('  ✗ ' + name + ' 事件回调里可能未定义: ' + [...bad].sort().join(', '))
  } else {
    console.log('  ✓ ' + name)
  }
}

console.log(failed ? '\nFAILED=' + failed : '\nPARITY OK')
process.exit(failed ? 1 : 0)
