/**
 * 主题预置：在样式表生效前把 data-jv-theme 打到 <html> 上。
 *
 * 为什么需要单独一个同步脚本：
 *   boot.js 是 ES module（默认 defer），要等 DOM 解析完才执行。
 *   如果等它再设主题，首帧会用 index.html 里写死的默认值渲染一次，
 *   用户会看到一闪而过的错误配色。这个脚本用普通 <script> 同步执行，
 *   在 <head> 里就把主题定下来，避免闪色（FOUC）。
 *
 * 与 theme.js 的 STORAGE_KEY 必须一致。
 */
;(function () {
  var KEY = 'dsh-jav:theme'
  var theme = null
  try {
    var saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') theme = saved
  } catch (e) { /* 隐私模式 */ }
  if (!theme) {
    try {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    } catch (e) { theme = 'light' }
  }
  document.documentElement.setAttribute('data-jv-theme', theme)
})()
