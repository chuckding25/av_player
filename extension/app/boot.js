/**
 * 扩展页面引导：把移植后的 JavPanel 挂到页面上。
 *
 * 对应原插件的 apply(ctx)：
 *   - ctx.locale.register(NS, 'zh'|'en', DICT) → 这里由 panel.js 内部字典直接提供
 *   - ctx.slots.inject('sidebar.panellist' | 'main') → 扩展里没有槽位，直接挂载
 *
 * 常驻层（panel-layer / player-layer）的逻辑在 panel.js 内部，这里只负责
 * 建立「面板层」并把它放进页面，语义与原 JavAnchor 的挂载路径一致。
 */

import { createPanel, mountJavPanel, CSS } from './panel.js'
import { installTheme, setTheme, getTheme, toggleTheme } from './theme.js'

const boot = document.getElementById('jv-boot')

function fail(error) {
  const message = error && error.stack ? error.stack : String(error)
  console.error('[jav-ext] boot failed', error)
  if (boot) {
    boot.innerHTML = ''
    const label = document.createElement('div')
    label.className = 'err'
    label.textContent = '加载失败：\n' + message
    boot.appendChild(label)
  }
}

// 原插件在 apply() 里注入 <style id="dsh-jav-style">；这里等价处理。
function installStyle() {
  let style = document.getElementById('dsh-jav-style')
  if (!style) {
    style = document.createElement('style')
    style.id = 'dsh-jav-style'
    document.head.appendChild(style)
  }
  style.textContent = CSS
}

/**
 * 最小 locale 对象：panel.js 的 makeT 只调用 getSnapshot()，读 active 字段。
 * 原插件由宿主 locale 服务提供，这里按浏览器语言决定。
 */
function createLocale() {
  const lang = (navigator.language || 'zh-CN').toLowerCase()
  const active = lang.startsWith('zh') ? 'zh' : 'en'
  return {
    getSnapshot() { return { active } },
    register() { return () => {} },
    get() { return active },
  }
}

async function main() {
  // 先装主题令牌：插件 CSS 依赖 --dsw-alias-*，缺了会让详情浮层透明、卡片底色消失。
  // preload-theme.js 已在 <head> 同步设好 data-jv-theme，这里只需把令牌表写进页面。
  installTheme()
  installStyle()

  const ctx = {
    locale: createLocale(),
    get(name) { return name === 'locale' ? this.locale : null },
    effect() { return () => {} },
  }

  const Panel = createPanel(ctx)
  const host = document.getElementById('jv-root-host')

  // 关键：**不要**自己建面板层容器，也不要自己 createRoot。
  // panel.js 的 mountJavPanel 复刻了原插件 JavAnchor 的挂载语义：
  // 把常驻面板层 append 进这个锚点、建立 React 根、并置 panelActive=true。
  // 若这里自己建容器 / 自己 render，常驻层会另建一套并挂到 body，
  // 导致播放器层缺失、详情浮层尺寸错乱（实测过）。
  const anchor = document.createElement('div')
  anchor.className = 'jv-anchor'
  host.appendChild(anchor)

  mountJavPanel(anchor, Panel)

  // 暴露主题控制入口：页面控制台可调用 __JAV_THEME__.toggle() 切换亮/暗。
  // 设置面板若接入，直接复用同一组函数即可。
  window.__JAV_THEME__ = {
    get: getTheme,
    set: setTheme,
    toggle: toggleTheme,
  }

  if (boot) boot.remove()
  document.title = 'JAV 影视库'
}

main().catch(fail)
