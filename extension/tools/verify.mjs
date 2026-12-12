// Static integrity check for the extension package (no browser needed).
import fs from 'node:fs'
import path from 'node:path'

const ROOT = 'D:/chrome下载/AvPlay-2.2.0/extension'
const problems = []
const info = []

function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8') }
function exists(p) { return fs.existsSync(path.join(ROOT, p)) }

// 1) manifest references all resolve
const manifest = JSON.parse(read('manifest.json'))
const refs = [
  manifest.background.service_worker,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.declarative_net_request.rule_resources.map((r) => r.path),
  'app/index.html',
]
for (const ref of refs) {
  if (!exists(ref)) problems.push(`manifest 引用缺失: ${ref}`)
}
info.push(`manifest 引用 ${refs.length} 项全部存在`)

// 2) DNR rule file validity
const rules = JSON.parse(read('rules/referer.json'))
const ids = new Set()
for (const rule of rules) {
  if (typeof rule.id !== 'number') problems.push(`规则缺 id: ${JSON.stringify(rule).slice(0, 60)}`)
  if (ids.has(rule.id)) problems.push(`规则 id 重复: ${rule.id}`)
  ids.add(rule.id)
  if (!rule.action || rule.action.type !== 'modifyHeaders') problems.push(`规则 ${rule.id} action 非 modifyHeaders`)
  if (!rule.condition || !rule.condition.urlFilter) problems.push(`规则 ${rule.id} 缺 urlFilter`)
  const allowed = new Set(['modifyHeaders'])
  if (!allowed.has(rule.action.type)) problems.push(`规则 ${rule.id} 类型不支持`)
}
info.push(`DNR 静态规则 ${rules.length} 条，id 无重复`)

// 3) every JS file parses (use node --check via child process is overkill; do light checks)
const jsFiles = []
function walk(dir) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir ? dir + '/' + entry.name : entry.name
    if (entry.isDirectory()) walk(rel)
    else if (entry.name.endsWith('.js')) jsFiles.push(rel)
  }
}
walk('')
info.push(`JS 文件 ${jsFiles.length} 个`)

// 4) no node: imports left in ported files
for (const f of jsFiles) {
  if (f.includes('vendor/')) continue
  const code = read(f)
  if (/from\s+['"]node:/.test(code)) problems.push(`${f} 仍有 node: 导入`)
  if (/require\(['"]node:/.test(code)) problems.push(`${f} 仍有 node: require`)
}

// 5) imports inside our modules resolve to real files
const importRe = /(?:from|import)\s+['"](\.{1,2}\/[^'"]+)['"]/g
for (const f of jsFiles) {
  if (f.includes('vendor/')) continue
  const code = read(f)
  let m
  while ((m = importRe.exec(code)) !== null) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
    if (!exists(target)) problems.push(`${f} 引用不存在的模块: ${m[1]} -> ${target}`)
  }
}
info.push('模块相对导入全部可解析')

// 6) app/index.html references exist
const html = read('app/index.html')
const srcRe = /(?:src|href)="([^"]+)"/g
let h
while ((h = srcRe.exec(html)) !== null) {
  const ref = h[1]
  if (ref.startsWith('http') || ref.startsWith('data:') || ref.startsWith('#')) continue
  const target = path.posix.normalize(path.posix.join('app', ref))
  if (!exists(target)) problems.push(`index.html 引用缺失: ${ref} -> ${target}`)
}
info.push('index.html 引用全部存在')

// 7) panel.js is the full port (should be ~285KB, contains the UI)
const panel = read('app/panel.js')
if (panel.length < 200000) problems.push(`panel.js 过小 (${panel.length}B)，可能移植不完整`)
if (!panel.includes('function createPanel(ctx)')) problems.push('panel.js 缺 createPanel')
if (!panel.includes('mountJavPanel')) problems.push('panel.js 缺 mountJavPanel')
info.push(`panel.js ${(panel.length / 1024).toFixed(0)}KB，含 createPanel / mountJavPanel`)

// 8) host files are full ports
const idx = read('background/host/index.js')
for (const fn of ['handleApi', 'handleImage', 'handleStream', 'fetchWithHeaders', 'javdbGet', 'handlePlaySources']) {
  if (!idx.includes(fn)) problems.push(`host/index.js 缺 ${fn}`)
}
info.push(`host/index.js ${(idx.length / 1024).toFixed(0)}KB`)

const d115 = read('background/host/115.js')
if (!d115.includes('class Drive115Service')) problems.push('host/115.js 缺 Drive115Service')
info.push(`host/115.js ${(d115.length / 1024).toFixed(0)}KB`)

// 9) theme tokens cover all --dsw- vars used
const used = new Set([...panel.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]))
const theme = read('app/theme.js')
const defined = new Set([...theme.matchAll(/'(--dsw-[a-z0-9-]+)'/g)].map((m) => m[1]))
const missing = [...used].filter((v) => !defined.has(v))
if (missing.length) problems.push(`主题变量未定义: ${missing.join(', ')}`)
info.push(`主题变量 使用 ${used.size} 个 / 定义 ${defined.size} 个`)

// 10) 移植完整性：原插件里的每个顶层函数，移植后必须仍然存在（或显式注明已移除）。
//     这一项直接针对实际踩过的坑：移植脚本替换 MissAV 段时漏保留了
//     probeMissAvVariant 等 6 个辅助函数，运行时才报 "is not defined"。
//     比对原始源码是最精确的判据，比通用静态分析可靠（后者会把方法定义/回调参数误报）。
const ORIGINAL = 'D:/chrome下载/AvPlay-2.2.0/dsh-jav-plugin'
const PAIRS = [
  { src: 'index.js', out: 'background/host/index.js' },
  { src: '115.js', out: 'background/host/115.js' },
  { src: 'subtitles.js', out: 'background/host/subtitles.js' },
]

function topLevelNames(code) {
  const names = new Set()
  for (const m of code.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1])
  for (const m of code.matchAll(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm)) names.add(m[1])
  for (const m of code.matchAll(/^(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1])
  return names
}

// 移植时有意移除的符号（附原因），不算缺失
const INTENTIONALLY_REMOVED = new Set([
  'apply',      // 插件入口，扩展由 sw.js 路由
  '__test',     // 仅本机自检用
  // 以下 4 个属于「spawn 独立 Chrome + CDP」的实现，扩展里被
  // background/missav-browser.js 的 chrome.tabs + chrome.scripting 版本取代：
  'missAvProbeExpression', // 探针改为在页面内执行的函数（missav-browser.js）
  'readMissAvPage',        // 读标签页改为 chrome.scripting.executeScript
  'openMissAvTab',         // 开标签页改为 chrome.tabs.create
  'chromeQueue',           // 串行队列不再需要（标签页天然隔离）
])

if (fs.existsSync(ORIGINAL)) {
  for (const { src, out } of PAIRS) {
    const srcPath = path.join(ORIGINAL, src)
    if (!fs.existsSync(srcPath)) continue
    const srcNames = topLevelNames(fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n'))
    const outNames = topLevelNames(read(out))
    const lost = [...srcNames].filter((n) => !outNames.has(n) && !INTENTIONALLY_REMOVED.has(n))
    if (lost.length) problems.push(`${out} 缺少原文件的函数: ${lost.join(', ')}`)
  }
  info.push('移植完整性：原插件顶层函数全部保留')
} else {
  info.push('移植完整性：跳过（找不到原始插件目录）')
}

console.log('=== 完整性自检 ===')
info.forEach((line) => console.log('  ✓ ' + line))
if (problems.length) {
  console.log('\n=== 问题 ===')
  problems.forEach((p) => console.log('  ✗ ' + p))
  process.exitCode = 1
} else {
  console.log('\n全部通过，无问题。')
}
