# JAV 影视库 · Chrome 扩展

把 `dsh-jav-plugin`（DeepSeek Harness 的 Web 插件）完整复刻成标准浏览器扩展，
可直接在 Chrome / Edge 中「加载已解压的扩展程序」安装使用。

界面、数据源、播放器、115 网盘、字幕能力与原插件一致 —— 移植时**没有重写业务逻辑**，
而是把 Node 宿主的能力逐项映射到浏览器扩展的等价 API（详见「移植原理」）。

---

## 安装

1. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）
2. 右上角开启「**开发者模式**」
3. 点「**加载已解压的扩展程序**」，选择本 `extension` 文件夹
4. 点工具栏的 JAV 图标，或在新标签页打开影视库

> 要求 Chrome / Edge 116 或更高（用到 MV3 的 `declarativeNetRequest` 会话规则）。

### 关于「未在商店发布」提示

以开发者模式加载的扩展，Chrome 每次启动可能提示「停用开发者模式扩展」。
点「保留」即可；这是 Chrome 对非商店扩展的通用策略，不影响功能。

---

## 功能

与原插件一一对应：

- **主题**：亮色 / 深色可切换，默认亮色（未选择时跟随系统偏好）。在「设置 → 外观主题」里切换，选择会记住；播放器区域始终保持深色
- **首页**：快捷入口、最新上架网格、每日热门排行、分类切换（有码 / 无码 / 欧美 / FC2 / 动漫）
- **最新上架**：分类 + 筛选（全部 / 有磁力 / 有字幕）+ 排序（发布时间 / 更新时间），继续加载
- **排行榜**：日榜 / 周榜 / 月榜
- **搜索**：番号 / 标题 / 演员，带搜索历史与三组筛选（排序 / 筛选 / 分类），可叠加
- **影片详情**：封面、评分、演员、标签、剧照灯箱、剧情简介；番号 / 演员 / 制作商 / 系列 / 导演可点击进入「按条件浏览」
- **逐层返回**：导航栈，`Esc` / 返回只弹栈顶
- **在线播放**：AVDB / JavMenu / AV01 / MemoJav / MissAV / Jable / JavGG / Jav.Guru 多源检测
- **播放器**：Artplayer 5.2.5 + hls.js，倍速 / 画中画 / 网页全屏 / 清晰度切换 / 小窗停靠
- **多画中画**：最多 3 个实时放大窗共享当前视频帧，支持区域框选、1–4× 缩放、移动/缩放窗口、矩形 / 圆角 / 圆形 / 竖屏四种形状和独立关闭
- **字幕**：本地 `.srt` / `.vtt`，或按番号在线搜索（迅雷字幕库 + SubtitleCat）；播放 115 网盘视频时，先自动读取视频同目录同名 `.srt`（没有才回退本机缓存），加载字幕后会自动按视频文件名重命名并上传到视频同目录
- **字幕设置**：字号 16–48px、距底部 24–240px，实时预览并记住设置；默认 30px / 96px
- **播放进度**：按番号记录，下次自动续播
- **磁力**：复制、PikPak 打开、一键云下载到 115
- **115 网盘**：扫码登录、视频库浏览与搜索、云下载任务、回收站
- **云下载自动字幕**：提交云下载后自动等待任务完成，按番号搜索并取第一条精确匹配的字幕，保存为视频同目录、同文件名的 `.srt`；无匹配时跳过，115 设置页可关闭（扩展用 `chrome.alarms` 后台定时检查）
- **收藏 / 足迹**：本地持久化，可导出 JSON
- **JavDB 账号**：设置页登录后恢复 App API 详情 / 搜索（2026-11 起接口需要登录）；未登录自动退回网页版解析

---

## 目录结构

```
extension/
├── manifest.json            扩展清单（MV3）
├── background/
│   ├── sw.js                Service Worker 入口：路由 /plugins/dsh-jav/*
│   ├── header-inject.js     DNR 请求头注入（Referer / Cookie / UA）
│   ├── missav-browser.js    MissAV 兜底：chrome.tabs + scripting 过 Cloudflare
│   ├── runtime/
│   │   ├── buffer.js        Buffer 垫片（Uint8Array 派生）
│   │   ├── crypto.js        md5 / sha256 / hmac / RSA 公钥加密
│   │   └── node-shim.js     fs（内存 + storage 落盘）/ path / os / process
│   └── host/
│       ├── index.js         ← 移植自 dsh-jav-plugin/index.js
│       ├── 115.js           ← 移植自 dsh-jav-plugin/115.js
│       ├── subtitles.js     ← 移植自 dsh-jav-plugin/subtitles.js
│       └── http-adapter.js  Node req/res → Fetch Response
├── app/
│   ├── index.html           应用页面
│   ├── preload-theme.js     首帧前定主题（避免闪色）
│   ├── boot.js              挂载引导（替代原 apply(ctx)）
│   ├── panel.js             ← 移植自 dsh-jav-plugin/client.js（UI 逐字保留）
│   └── theme.js             亮 / 深两套主题令牌（原由宿主注入的 --dsw-alias-*）
├── vendor/                  React 18.3.1 / hls.js 1.5.17 / Artplayer 5.2.5
├── icons/                   扩展图标
└── rules/referer.json       静态 DNR 规则（按站点固定 Referer）
```

`←` 标记的文件是移植产物，与原文件业务逻辑一致，差异只在「宿主能力替换」，每处都有注释说明。

---

## 移植原理

原插件是 DeepSeek Harness 的**服务端插件**：Node 宿主提供 HTTP 路由、文件系统、子进程、加密。
浏览器扩展没有这些，逐项映射如下。

### 1. HTTP 路由 → Service Worker

原插件用 `webServer.register({ kind: 'prefix', path, handler })` 挂载四类路由。
扩展里由 `background/sw.js` 的 `fetch` 监听接管同一批 URL 前缀：

| 路由 | 用途 |
|---|---|
| `/plugins/dsh-jav/api` | JSON 数据接口 |
| `/plugins/dsh-jav/image` | 封面 / 剧照代理（含 JavDB 图片解密） |
| `/plugins/dsh-jav/stream` | HLS 流代理（m3u8 地址重写） |
| `/plugins/dsh-jav/115/stream` | 115 网盘播放代理 |
| `/plugins/dsh-jav/assets` | 静态资源 |

**客户端代码一行 URL 都没改** —— 扩展页面的 origin 是 `chrome-extension://<id>`，
相对路径 `/plugins/dsh-jav/...` 天然落在 Service Worker 的监听范围内。

### 2. Node `req`/`res` → Fetch API

原 handler 全部按 Node HTTP 写（`req.headers`、`res.writeHead()`、`res.write()`、`res.end()`）。
`background/host/http-adapter.js` 提供了一个行为等价的 `res`：

- `writeHead(status, headers)` / `write()` / `end()` 支持流式追加（115 的 `pipeUpstream` 依赖）
- `once('drain')` 立即回调（浏览器没有背压，永远不会「写满」）
- `req.on('data'/'end')` 由已读好的请求体一次性派发

因此 5700 行宿主代码**原样运行**，不需要改写。

### 3. 请求头注入 → declarativeNetRequest

浏览器安全模型禁止 JS 设置 `Referer`、`Cookie`、`User-Agent`、`Origin`
（实测：`fetch` 里显式设置会被静默剥离）。而这三者在本项目里都是**功能必需**：

- JavDB API 要求 `user-agent: Dart/3.5 (dart:io)` + `jdsignature` 签名
- 封面 / 流代理需要 `Referer` 才能绕过防盗链
- 115 网盘需要登录后的 `Cookie`

解决方式分两层：

- **静态规则**（`rules/referer.json`）：按站点固定 Referer 的场景，声明式、零开销
- **动态会话规则**（`header-inject.js`）：每次带自定义头的请求前注册一条只作用于该 URL 的
  `updateSessionRules` 规则，请求结束立即删除。这是 MV3 里注入 `Cookie` 的唯一官方途径

### 4. 文件系统 → 内存 FS + chrome.storage

115 模块用 `fs.readFileSync/writeFileSync` 持久化登录态、索引和任务，且是**同步调用**。
`runtime/node-shim.js` 提供内存文件系统：读同步命中，写先落内存（同步可见）再异步写入
`chrome.storage.local`，`hydrate()` 在 SW 启动时把上次内容装回。

### 5. 子进程 → chrome.tabs

MissAV 的页面有 Cloudflare 挑战，原插件 spawn 一个独立 Chrome 走 CDP 读 DOM。
扩展里**本身就在浏览器中**，等价能力是 `chrome.tabs.create()` 开标签页，
再用 `chrome.scripting.executeScript` 在页面内跑探针读取 surrit UUID，读完关闭标签页。
语义一致：两个版本页（有码 / 无码破解）并行读、等挑战通过、按番号校验、UUID 去重。

两个浏览器特有的坑（实测）：

- **标签页必须前台（`active: true`）**：后台标签页会被 Chrome 节流，定时器与脚本降频，
  Cloudflare 的挑战脚本跑不完，会一直停在「正在进行安全验证」
- **挑战期间不能判「这一版不存在」**：挑战页正文只有几十字节、标题是「请稍候…」，
  若只看「UUID 为空 + readyState=complete」就提前放弃，会把「还没通过」误判成「没有源」

错误提示也做了区分：页面能打开但停在验证页 → 提示「被 Cloudflare 拦截」；
一个页面都打不开 → 提示「域名无法访问」。两者对用户意味着完全不同的处理方式。

### 6. 加密 → 纯 JS 实现

原插件用 `node:crypto` 的**同步**接口（`createHash().update().digest()`），
而 WebCrypto 是异步的，无法直接替换。因此：

- MD5 / SHA-256 / HMAC-SHA256：纯 JS 实现（`runtime/crypto.js`）
- RSA PKCS#1 v1.5 公钥加密（115 云下载用）：BigInt 实现，只需公钥运算

已用已知向量校验：`md5("abc") = 900150983cd24fb0d6963f7d28e17f72`，
`md5("") = d41d8cd98f00b204e9800998ecf8427e`。

### 7. 插件槽位 → 直接挂载

原插件的 `client.js` 是 DSH 客户端模块（`window.__ModuleLoader__.load` + `apply(ctx)` 注册槽位）。
移植保留全部 UI / 播放器 / 数据层代码，只替换外壳：

- `require('react')` → `window.React`（vendor 里的 UMD 构建）
- 槽位注册 → `mountJavPanel(anchor, Panel)`，复刻原 `JavAnchor` 的挂载语义
  （常驻面板层 append 进锚点、`panelActive = true`、恢复滚动）

**常驻层为什么重要**：面板层与播放器层永不搬动、永不隐藏，几何由 JS 给，
因此 `<video>` 的祖先链始终不变 —— 这是播放与画中画能活过面板切换的前提。

### 8. 主题令牌 → 自带两套

原插件 CSS 大量引用宿主主题变量（`--dsw-alias-bg-base` 等 13 个）。
扩展里没有宿主，`app/theme.js` 给出亮色与深色两套等价定义。

**这一步是必须的**：缺了这些变量，`color-mix()` 与背景声明会整体失效，
表现为详情浮层透明、卡片底色消失。

主题通过 `<html data-jv-theme="light|dark">` 切换：

- `app/preload-theme.js` 在 `<head>` 里同步执行，首帧前就定好主题，避免闪色
- `app/theme.js` 输出两套令牌 + 滚动条与封面占位底色的主题化覆盖
- 选择记在 `localStorage` 的 `dsh-jav:theme`，刷新与重启都保留
- 播放器层（`.jv-player-layer`）自带 `color-scheme: dark`，视频区域不受主题影响

面板自身的强调色与结构（`--jv-*`）两套主题共用，只有 13 个 `--dsw-alias-*` 令牌随主题变化。

---

## 已知限制

以下限制来自**上游站点**，原 Node 插件同样存在（已用原插件做过对照测试）：

- **MissAV** 依赖 Cloudflare 挑战通过，首次检测需 5–20 秒（会短暂开一个标签页）；
  挑战失败提示「被 Cloudflare 拦截」，域名不可达提示「网络不可达」
- **helvid / upload18** 等播放源会按 IP 与签名做限制，可能返回 403；此时换一条线路
- **MemoJav** 的播放接口可能返回「未找到播放地址」（上游按番号/地区限制）
- **Jable / JavMenu / JavGG / Jav.Guru / AV01** 在部分网络下不可达
- **115 网盘**使用网页版非官方接口，可能触发风控或限流

另有两点是浏览器扩展本身的约束：

- 加载已解压扩展时 Chrome 可能提示「停用开发者模式扩展」，点保留即可
- 关闭所有扩展页面后 Service Worker 会被回收（下次打开自动重启，登录态在 storage 里不丢）

---

## 安全说明

- 115 的登录 Cookie 只存在 `chrome.storage.local`（扩展私有，不与其他扩展或网页共享）
- 图片 / 流代理有**域名白名单**，非白名单地址直接 403（已实测生效）
- 流代理只接受媒体类型，HTML 响应直接 502（避免同源内容注入）
- 所有数据请求都在扩展的 Service Worker 内发起，页面不接触 Cookie

---

## 声明

仅供研究与学习交流使用。应用展示 18+ 成人内容，请确认你已达到所在地区的法定年龄并遵守当地法律。
