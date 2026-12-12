/**
 * 主题令牌桥接层。
 *
 * 原插件的 CSS 大量引用 DSH 宿主的主题令牌（--dsw-alias-*），
 * 这些变量由宿主的主题系统注入。扩展里没有宿主，必须自己给出一套等价定义，
 * 否则 color-mix() / background 等声明会整体失效 —— 表现为详情浮层透明、
 * 卡片底色消失、分隔线不见（实测就是这样）。
 *
 * 提供两套主题：light（默认）与 dark。
 *   - 面板自身的强调色、间距、结构都由 --jv-* 与 .jv-root 决定，两套主题共用；
 *   - 只有这 13 个 --dsw-alias-* 令牌随主题变化；
 *   - 播放器层（.jv-player-layer）自带 color-scheme:dark，视频区域始终保持深色，
 *     这是有意为之：亮色背景下看视频会刺眼。
 *
 * 主题通过 <html data-jv-theme="light|dark"> 切换，选择记在 localStorage。
 */

const THEME_ID = 'jv-theme-tokens'
const STORAGE_KEY = 'dsh-jav:theme'

// 亮色：接近纸感的暖白，层级靠 layer-1/2/3 逐级加深（与深色相反）
const LIGHT = {
  '--dsw-alias-bg-base': '#ffffff',
  '--dsw-alias-bg-layer-1': '#f7f8fa',
  '--dsw-alias-bg-layer-2': '#eef0f4',
  '--dsw-alias-bg-layer-3': '#e3e6ec',
  '--dsw-alias-bg-overlay': 'rgba(255, 255, 255, .86)',

  '--dsw-alias-label-primary': '#1a1d24',
  '--dsw-alias-label-secondary': '#6b7280',

  '--dsw-alias-border-l1': 'rgba(16, 20, 28, .10)',
  '--dsw-alias-border-l2': 'rgba(16, 20, 28, .18)',
  '--dsw-alias-border-l3': 'rgba(16, 20, 28, .28)',

  '--dsw-alias-state-error-primary': '#d92d43',
  '--dsw-alias-state-success-primary': '#0f9d63',
  '--dsw-alias-state-warn-primary': '#c77700',
}

// 深色：与之前一致（深色影院风）
const DARK = {
  '--dsw-alias-bg-base': '#0d0f14',
  '--dsw-alias-bg-layer-1': '#14171f',
  '--dsw-alias-bg-layer-2': '#1b1f2a',
  '--dsw-alias-bg-layer-3': '#242936',
  '--dsw-alias-bg-overlay': 'rgba(9, 11, 16, .82)',

  '--dsw-alias-label-primary': '#eef1f7',
  '--dsw-alias-label-secondary': '#9aa3b6',

  '--dsw-alias-border-l1': 'rgba(255, 255, 255, .09)',
  '--dsw-alias-border-l2': 'rgba(255, 255, 255, .15)',
  '--dsw-alias-border-l3': 'rgba(255, 255, 255, .24)',

  '--dsw-alias-state-error-primary': '#ff6b7d',
  '--dsw-alias-state-success-primary': '#3ecf8e',
  '--dsw-alias-state-warn-primary': '#f5a623',
}

const TOKENS = { light: LIGHT, dark: DARK }

function readTheme() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch { /* 隐私模式等 */ }
  // 未选择时跟随系统
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark'
  } catch { /* ignore */ }
  return 'light'
}

let current = 'light'

function tokenCss(theme) {
  return Object.entries(TOKENS[theme])
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')
}

function installTheme(theme) {
  current = theme === 'dark' || theme === 'light' ? theme : readTheme()

  let style = document.getElementById(THEME_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = THEME_ID
    document.head.appendChild(style)
  }

  // 同时按属性选择器输出，保证 <html data-jv-theme> 一改就立刻生效，
  // 不需要重建 style 节点。
  style.textContent = [
    `:root,\nhtml[data-jv-theme="light"] {\n${tokenCss('light')}\n}`,
    `html[data-jv-theme="dark"] {\n${tokenCss('dark')}\n}`,
    // 原生控件（滚动条、输入框、select）跟随主题
    `html[data-jv-theme="light"] { color-scheme: light; }`,
    `html[data-jv-theme="dark"] { color-scheme: dark; }`,
    // 滚动容器统一主题化。
    // 插件的 ::-webkit-scrollbar-thumb 用 var(--dsw-alias-border-l2) 上色，特异性更高，
    // 所以这里用 !important 明确覆盖滑块颜色；同时给所有纵向滚动容器补 scrollbar-color，
    // 否则 .jv-detail-scroll / .jv-browse-scroll 会走浏览器原生深色滚动条（亮色下很突兀）。
    `html[data-jv-theme="light"] .jv-gallery::-webkit-scrollbar-thumb,
     html[data-jv-theme="light"] .jv-shots-strip::-webkit-scrollbar-thumb,
     html[data-jv-theme="light"] .jv-content::-webkit-scrollbar-thumb,
     html[data-jv-theme="light"] .jv-detail-scroll::-webkit-scrollbar-thumb,
     html[data-jv-theme="light"] .jv-browse-scroll::-webkit-scrollbar-thumb,
     html[data-jv-theme="light"] .jv-modal-scroll::-webkit-scrollbar-thumb {
       background: rgba(16, 20, 28, .26) !important;
     }`,
    `html[data-jv-theme="light"] .jv-gallery::-webkit-scrollbar-track,
     html[data-jv-theme="light"] .jv-shots-strip::-webkit-scrollbar-track,
     html[data-jv-theme="light"] .jv-content::-webkit-scrollbar-track,
     html[data-jv-theme="light"] .jv-detail-scroll::-webkit-scrollbar-track,
     html[data-jv-theme="light"] .jv-browse-scroll::-webkit-scrollbar-track,
     html[data-jv-theme="light"] .jv-modal-scroll::-webkit-scrollbar-track {
       background: transparent !important;
     }`,
    `html[data-jv-theme="light"] .jv-gallery,
     html[data-jv-theme="light"] .jv-shots-strip,
     html[data-jv-theme="light"] .jv-content,
     html[data-jv-theme="light"] .jv-detail-scroll,
     html[data-jv-theme="light"] .jv-browse-scroll,
     html[data-jv-theme="light"] .jv-modal-scroll { scrollbar-color: rgba(16,20,28,.26) transparent; }`,
    `html[data-jv-theme="dark"] .jv-gallery,
     html[data-jv-theme="dark"] .jv-shots-strip,
     html[data-jv-theme="dark"] .jv-content,
     html[data-jv-theme="dark"] .jv-detail-scroll,
     html[data-jv-theme="dark"] .jv-browse-scroll,
     html[data-jv-theme="dark"] .jv-modal-scroll { scrollbar-color: rgba(255,255,255,.24) transparent; }`,
    // 封面/缩略图加载前的占位底色：插件里写死成近黑的暖色（#120c0b 等），
    // 在亮色主题下会变成一块块暗斑。这里统一换成主题化的中性底色。
    // 注意只改「占位背景」，不动叠在图片上的遮罩与徽标（那些必须保持深色）。
    `html[data-jv-theme="light"] .jv-cover,
     html[data-jv-theme="light"] .jv-rank-thumb,
     html[data-jv-theme="light"] .jv-gallery button,
     html[data-jv-theme="light"] .jv-side-movie img,
     html[data-jv-theme="light"] .jv-hot-cover,
     html[data-jv-theme="light"] .jv-detail-poster,
     html[data-jv-theme="light"] .jv-actor img { background: var(--dsw-alias-bg-layer-2); }`,
    // 演员头像的文字兜底色块：深色渐变在亮色下太抢眼，换成柔和中性色
    `html[data-jv-theme="light"] .jv-actor-fallback { background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-secondary); }`,
    // 品牌 Logo 底：深色渐变在亮色顶栏上显得脏，改为浅色描边块
    `html[data-jv-theme="light"] .jv-header .jv-logo { background: var(--dsw-alias-bg-layer-2); }`,
    // 封面加载失败时的兜底文字：插件用白色，亮色下看不见
    `html[data-jv-theme="light"] .jv-cover-fallback { color: var(--dsw-alias-label-secondary); }`,
  ].join('\n')

  document.documentElement.setAttribute('data-jv-theme', current)
  return current
}

function setTheme(theme) {
  if (theme !== 'light' && theme !== 'dark') return current
  current = theme
  document.documentElement.setAttribute('data-jv-theme', theme)
  try { localStorage.setItem(STORAGE_KEY, theme) } catch { /* ignore */ }
  // 通知应用内其它监听者（设置页的开关）
  try {
    window.dispatchEvent(new CustomEvent('jv-theme-change', { detail: { theme } }))
  } catch { /* ignore */ }
  return current
}

function getTheme() {
  return current
}

function toggleTheme() {
  return setTheme(current === 'light' ? 'dark' : 'light')
}

export { installTheme, setTheme, getTheme, toggleTheme, TOKENS }
