# iOS 版构建与安装指南

> 面向：没有 Mac、iPhone 运行 iOS 16.5、自用、需要完整功能的场景。
>
> 结论先行：**用 GitHub Actions 的 macOS runner 构建未签名 IPA，再用 TrollStore 永久安装。**
> 你不需要买 Mac，不需要 $99 开发者账号，也不需要每 7 天续签。

---

## 一、这套方案能给你什么

| 能力 | 状态 | 说明 |
|---|---|---|
| 装到手机上、有独立图标 | ✅ | 不是书签，是真正的 App |
| 浏览 / 搜索 / 排行 / 详情 | ✅ | 走 PC 上的宿主 |
| 封面 / 剧照 | ✅ | 含 JavDB 图片解密 |
| 115 网盘全部功能 | ✅ | 登录态、视频库、云下载 |
| 在线播放 | ⚠️ | 见下方「已知限制」 |
| 磁力 / 字幕 / 收藏 / 足迹 | ✅ | |
| **不需要 PC 常开** | ❌ | 当前版本必须连 PC |

### 已知限制（必须了解）

1. **必须连 PC**。当前是第一阶段的「瘦客户端」：App 内是 WKWebView，
   加载 PC 上 `server.mjs` 提供的页面与 API。PC 关机或不在同一 Wi-Fi 就用不了。
   要彻底摆脱 PC，需要把宿主搬进 App（见文末「第二阶段」），那是数周级的工作量。

2. **iOS 16.5 没有 MSE，清晰度选择会失效**。
   iPhone 的 Safari 内核直到 iOS 17.1 才有 ManagedMediaSource。
   在 16.5 上，hls.js 的 `isSupported()` 返回 false，播放会走 Safari 原生 HLS。
   原生 HLS 能正常播放，但前端把「清晰度选择器」挂在 hls.js 的 `levels` 上，
   原生分支不会触发，所以**不能切清晰度**（会自动选码率）。

3. **MissAV 过 Cloudflare 需要 PC 上的 Chrome**。这个能力在宿主里，
   不在 App 里，所以只要 PC 在跑就没问题。

---

## 二、前置条件

| 项 | 要求 |
|---|---|
| GitHub 账号 | 免费即可（Actions 对公开仓库免费，私有仓库每月 2000 分钟，一次构建约 5–8 分钟） |
| 手机 iOS 版本 | **15.5 – 16.6.1**（你的 16.5 在范围内）→ 可用 TrollStore |
| 电脑 | Windows 即可，用来跑宿主 + 推代码 |
| 网络 | 手机与电脑同一 Wi-Fi |

> 如果你的 iOS 不在 TrollStore 范围，仍可构建成功，只是安装要改用
> AltStore / Sideloadly（免费 Apple ID 重签，7 天有效期）。

---

## 三、第一步：把代码推到 GitHub

### 3.1 确认敏感文件没被提交

仓库里 `dsh-jav-plugin/.data/` 存着**真实的 115 Cookie 和 JavDB token**。
`.gitignore` 已经排除了它，但推送前务必亲自确认一次：

```bash
git init
git add -A
git status --short | grep -i "\.data" || echo "OK：没有 .data 文件被暂存"
```

如果上面命令输出了 `.data` 相关文件，**停下来**，先检查 `.gitignore` 是否生效。

### 3.2 推送到 GitHub

```bash
git init
git add -A
git commit -m "iOS 版：GitHub Actions 构建未签名 IPA"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

> 建议用**私有仓库**。虽然 `.gitignore` 已排除凭据，但私有仓库能减少意外暴露面。

---

## 四、第二步：触发构建

推送后会自动触发（工作流监听 `ios/**` 的改动）。
也可以手动触发：

1. 打开仓库 → **Actions** 标签
2. 左侧选 **Build iOS IPA**
3. 右上 **Run workflow** → 选分支 → **Run workflow**

构建过程约 5–8 分钟，包含：

```
Checkout → 装 XcodeGen → 生成 .xcodeproj → xcodebuild（未签名）
        → 打包 Payload/*.app 成 IPA → 上传 artifact
```

### 拿到产物

构建完成后，在该次运行页面底部 **Artifacts** 里下载 `JAVLibrary-ipa`，
解压得到 `JAVLibrary-unsigned.ipa`。

> Artifacts 保留 30 天，过期需要重新跑一次构建。

---

## 五、第三步：装到 iPhone（TrollStore）

### 5.1 确认 TrollStore 可用

你的 iOS 16.5 属于 TrollStore 支持范围（15.5 – 16.6.1）。
如果还没装，按官方指引安装（不同设备型号对应的安装器不同，
A12 及更新设备在 16.2–16.5 用 Misaka，A8–A11 用 TrollHelper）。

> 这一步涉及第三方工具，请自行确认来源可信。本仓库不附带 TrollStore。

### 5.2 安装 IPA

1. 把 `JAVLibrary-unsigned.ipa` 传到手机（AirDrop / 文件 App / 局域网）
2. 在 TrollStore 里点开这个 IPA → **Install**
3. 回主屏，出现「影视库」图标

装好后**永久有效**，不用续签，重启也不掉。

### 5.3 如果不用 TrollStore

用 **AltStore** 或 **Sideloadly**：

1. 电脑装 AltServer（或 Sideloadly）
2. 用你的免费 Apple ID 重签这个未签名 IPA
3. 安装后 7 天有效；AltStore 在电脑与手机同一 Wi-Fi 时会自动续签

---

## 六、第四步：首次启动配置

### 6.1 启动宿主

电脑上：

```bash
node server.mjs
```

会打印类似：

```
  本机     http://127.0.0.1:7788/app/index.html
  局域网   http://192.168.0.111:7788/app/index.html   (以太网)
```

**首次运行 Windows 会弹防火墙授权，必须允许「专用网络」**，
否则手机连不上（这是最常见的失败原因）。

### 6.2 配置 App

1. 打开 App → 右上角齿轮
2. 填入局域网地址，例如 `192.168.0.111:7788`（协议和端口可省略，会自动补）
3. 点「测试连接」→ 显示「连接正常」
4. 点「保存并重新加载」

页面加载出来即可正常使用。

---

## 七、排错

| 现象 | 原因 | 解决 |
|---|---|---|
| 构建 0 秒被取消，日志为空，`runner: (none)` | **runner 标签已退役** | 见下方「macos-14 已退役」 |
| App 里一片空白 / 显示占位提示 | 地址没配或配错 | 检查设置页地址，点「测试连接」 |
| 测试连接失败：连不上 | 防火墙拦了 / 不同 Wi-Fi | 允许专用网络；确认手机与电脑同一网段 |
| 能打开但没图片 | 图片代理失败 | 看 PC 终端有无 502；多为上游站点不可达 |
| 视频黑屏 | 片源失效 | 换线路；PC 上直接用浏览器打开同一地址对照 |
| 点「清空收藏」没反应 | confirm 未接管 | 已在 `WebAppView` 用 `WKUIDelegate` 处理，若仍异常请提 issue |
| 构建失败：scheme not found | XcodeGen 没生成 scheme | 已修（`project.yml` 顶层显式声明 `schemes`） |
| 构建失败：Multiple commands produce Info.plist | Info.plist 被当资源复制 | 已修（`sources.excludes` 排除） |

### macos-14 已退役（2026-11-02）

这是本项目实际踩到并修复的坑，症状极具误导性：

```
任务状态: completed / cancelled
runner:   (none)
steps:    0
计费:     0ms
日志:     空
```

看起来像配额不足或权限问题，实际是 **GitHub 在 2026-11-02 退役了
`macos-14` / `macos-14-large` / `macos-14-xlarge` 三个标签**，请求它们的任务
被立即终止，根本不会分配机器。

官方推荐替代：`macos-15`（pinned）或 `macos-latest`（浮动，当前指向 macOS 26）。
本项目用 `macos-15`（Xcode 16.x，对 iOS 16 部署目标完全够用）。

> 排查方法：在同一仓库放一个 `runs-on: ubuntu-latest` 的最小工作流。
> 如果 ubuntu 能跑而 macOS 秒取消，就是标签或账户层面的问题，不是你的代码。

---

## 八、文件说明

```
.github/workflows/ios.yml    GitHub Actions 工作流
ios/project.yml              XcodeGen 工程描述（替代体积大的 pbxproj）
ios/Sources/
  App.swift                  App 入口 + 音频会话
  RootView.swift             根视图（WebView + 设置入口）
  WebAppView.swift           WKWebView 封装（confirm 接管 / 内联播放 / 自签证书）
  SettingsView.swift         宿主地址设置与连通性测试
  ServerSettings.swift       地址持久化与探测
  Info.plist                 ATS 例外、方向、后台音频
ios/Resources/               图标资源
ios/web-bridge/platform.js   ← 第二阶段用，当前未接入
server.mjs                   PC 端宿主（静态托管 + 插件 5 条路由）
```

> `ios/web-bridge/platform.js` 是给「把宿主搬进 App」准备的适配层，
> 当前瘦客户端架构下**不会被加载**。保留它是为了让第二阶段可以直接接上。

---

## 九、第二阶段（要摆脱 PC 才需要）

当前架构的瓶颈是「必须连 PC」。要彻底解决，需要：

1. 把 `extension/background`（约 7000 行，已移植成纯浏览器 JS）打进 App
2. 用 `platform.js` 把 `chrome.storage` / DNR 注头 / `chrome.tabs` 换成原生能力
3. 在 App 内起一个本地 HTTP 服务，处理 `/stream` 的 Range 请求
4. 用 `WKURLSchemeHandler` 或本地端口把前端与宿主接起来

难点排序（从难到易）：

- **surrit 的 TLS 指纹**：原实现用系统 `curl` 绕过，iOS 上要换 URLSession 的
  TLS 配置，可能仍需调指纹
- **MissAV 过 Cloudflare**：需要隐藏 WKWebView + JS 探针（`missav-browser.js` 已有逻辑）
- **本地 HTTP + Range**：中等难度，但必须做对，否则视频拖不动进度
- **文件系统**：115 的 Cookie / 任务 / 关注源要落盘，用 `Application Support` 即可

预估 3–6 周。如果第一阶段够用，不建议急着做。

---

## 十、安全提醒

- `server.mjs` **没有鉴权**，同一局域网内任何人都能访问。
  家里 Wi-Fi 有其他人时，建议加一层口令（可以让我加）。
- 不要把这套东西部署到公网。
- `dsh-jav-plugin/.data/` 里的凭据等价于你的 115 账号，**永远不要提交**。
