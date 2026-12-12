# AvPlay 2.2.0 界面与功能复刻规格

> 目标读者：DSH Web 插件（React + CSS 变量主题）实现者。
>
> 本文不是逐像素还原 Compose Desktop，而是把 AvPlay 的**信息架构、页面结构、组件清单、设计 token、交互与状态**整理成可直接执行的 Web 实现规格。
>
> 证据来源：`AvPlay/app/composeApp-desktop-*.jar` 类与常量池、`AvPlay_strings_zh-CN.txt / en / zh-TW`、官方 README 预览图与预览视频（`github.com/anonymousjav/AvPlayRelease`）、官网 `javrocket.top`。文中「精确值」指从 class 常量/字节码提取，「推断值」指从截图或 Material 3 规则推导。

---

## 0. 产品一句话

AvPlay 是一个聚合 JavDB / JavLibrary / MissAV / JavMenu 等站点的成人影片浏览与在线播放客户端：以「番号 + 封面 + 评分」为核心信息，提供推荐流、最新、排行榜、热评、收藏、关注、演员、磁力与在线播放。2.2.0 另含三条内容支线：**黄果短剧（AI 短剧）**、**小黄书（XChina）**、**水果派（SGPi 图文/资讯）**。

技术栈（实现时可忽略，但决定了设计语言）：

- Kotlin + Compose Multiplatform Desktop（Compose 1.12.x、Material 3 1.12 alpha）
- Navigation 3 + Paging 3（无限滚动）
- Coil 3 图片加载；Haze 毛玻璃；material-kolor 动态配色
- 自绘 WebView 播放器桥（`avplay_player.dll`），支持 HLS/MP4、线路/清晰度/倍速/全屏

---

## 1. 信息架构与导航

### 1.1 顶层导航（2.2.0 实际发布版）

`MainViewModel` 的 `topLevelDestinations` 只注册了 **2 个**目的地：

| 顺序 | 图标 | 标签 | 说明 |
|---|---|---|---|
| 1 | `ic_home` / `ic_home_fill` | **首页** | 主内容区（JavDB 体系） |
| 2 | `ic_movie` | **黄果短剧** | AI 短剧信息流 |

> 代码里另有 `TopLevelDestination.SGPi / XChina / Profile` 三个已定义但**未加入** 2.2.0 顶层列表的入口（属于预留/分支能力）。营销截图与 2.2.0 桌面端都只显示「首页 / 黄果短剧」两个底栏项，复刻时以实际发布版为准。`ProfilePage.kt` 目前为空 Composable，也说明「我的」不是 2.2.0 的主页面。

### 1.2 首页二级 Tab（4 个）

首页用横向 Pager（`HorizontalPager`）承载 4 个 Tab，Tab 行可点击/滑动切换：

| 顺序 | 标签 | 对应实现 | 内容 |
|---|---|---|---|
| 1 | **足迹** | `HistoryPage` | 本地浏览历史（`BrowseHistory` 表） |
| 2 | **推荐** | `RecommendPage` | 关注源聚合流 + 近期更新 + 广告 + 我的关注 |
| 3 | **排行榜** | `CategoryRankingPage` | 左侧分类（Top250 / 有码 / 无码 / 欧美 / FC2 / 动漫 / 演员）+ 排行榜内容 |
| 4 | **热评** | `JavDbHotReviewPage` | JavDB 热门评论（周期：上周 / 月度 / 季度 / 年度 / 全部） |

> 历史版本还包含「最佳评论」Tab（`BestCommentPage`，数据源 JavLibrary，周期：月度 / 全部）。2.2.0 的首页 TabType 中 `BEST_COMMENT` 实际映射到 `home_tab_hot_review`（热评）。复刻时可将「最佳评论」作为隐藏/二级页面保留。

### 1.3 全站路由（代码中的 NavRoutes）

```
Main
├─ Home（含 足迹/推荐/排行榜/热评 四个 Pager 页）
├─ HuangGuo（黄果短剧）
│  ├─ HuangGuoDetail / HuangGuoHistory
│  ├─ HuangGuoTopicDetail / HuangGuoTagDetail
├─ SGPi（水果派，预留）
│  ├─ SGPiArticleDetail / SGPiArticleSearch / SGPiAuthorDetail
├─ XChina（小黄书，预留）
│  ├─ XChinaVideoDetail / XChinaActorDetail / XChinaCategory
├─ Profile（我的，空实现，预留）
├─ Login / AccountManagement / JavDbWebLogin / LoginAutoFillSettings
├─ Search
├─ Favorites / Follow / UserList / UserComments / UserPosts
├─ LatestAvInfo（最新）
├─ Filter（分类筛选）/ Category（分类页）/ Ranking（排行榜总页）
├─ ActorTab / ActorDetail / ActorRanking
├─ AvInfoDetail（影片详情）
├─ Magnet（磁力搜索）
├─ VideoPlayer（播放器）
├─ PhotoGallery / PhotoBrowser（剧照）
├─ WebDavSync / Setting / AdvanceSettings / PlayerDiagnostics
├─ Web / WebViewMediaProbe / OnlinePlaybackDiagnostic（调试/兜底）
└─ App（应用推荐）
```

### 1.4 导航形态

- **Compact（<600dp）**：底部导航栏（`AppSize.navigationBarHeight = 80dp`），只有「首页 / 黄果短剧」两项；选中项用 primaryContainer 胶囊背景 + primary 图标/文字。
- **Medium / Expanded（≥600dp）**：使用 NavigationRail / 侧边导航（`NavigationSuiteScaffold` 自适应），内容区最大宽度受 `maxReadableWidth`（720 / 760 / 840dp）约束并居中；详情页最大宽度 `maxDetailWidth`（960 / 1040 / 1180dp）。
- 全局返回：左上角 `ic_arrow_left`；页面标题栏高 `64dp`；滚动时顶栏可折叠（`CommonTopAppBar` + scroll behavior）。

---

## 2. 响应式与栅格（精确值）

### 2.1 三档响应式 token

`AppResponsiveMetrics.Companion.from(WindowSizeClass)` 的三档常量（单位 dp）：

| Token | Compact (<600) | Medium (600–839) | Expanded (≥840) |
|---|---:|---:|---:|
| screenHorizontalPadding | 16 | 32 | 48 |
| screenVerticalPadding | 16 | 20 | 24 |
| contentHorizontalPadding | 16 | 18 | 24 |
| contentVerticalPadding | 16 | 18 | 20 |
| microGap | 2 | 3 | 4 |
| smallItemGap | 6 | 9 | 12 |
| compactGap | 8 | 12 | 16 |
| sectionGap | 20 | 24 | 32 |
| sectionSmallGap | 12 | 18 | 24 |
| sectionMediumGap | 16 | 24 | 32 |
| sectionLargeGap | 20 | 30 | 40 |
| itemGap | 10 | 14 | 16 |
| paneGap | 20 | 18 | 24 |
| cardContentPadding | 0 | 12 | 16 |
| maxReadableWidth | 720 | 760 | 840 |
| maxDetailWidth | 960 | 1040 | 1180 |

> Web 实现可直接映射为 CSS 变量 `--av-screen-pad`、`--av-section-gap`、`--av-card-gap` 等，并用 `@media (min-width: 600px / 840px / 1200px)` 切换。

### 2.2 列表列数（从 `AppListMetricsKt` 提取）

| 内容类型 | <600（手机） | 600–839（平板竖） | 840–1199（平板横/小桌面） | ≥1200（桌面） |
|---|---:|---:|---:|---:|
| 影片缩略卡 `avInfoListMetrics` | 3 | 6 | 9 | 12 |
| 演员卡 `actorListMetrics` | 3 | 6 | 9 | 12 |
| 水果派单集 `sgpiEpisodeListMetrics` | 1 | 2 | 3 | 4 |
| 小黄书视频 `xChinaVideoListMetrics` | 2 | 3 | 4 | 5 |
| 黄果短剧 `huangGuoVideoListMetrics` | 2 | 4 | 6 | 8 |
| 黄果专题 `huangGuoTopicListMetrics` | 1 | 2 | 3 | 4 |

> 首页「近期更新」是**横向分页轮播**（每页 6 张，`toLatestPages(list, pageSize)`），不是栅格；`推荐` 信息流使用 `AvInfoScreenshotCard` 的 2 列（手机）/多列（大屏）布局。

### 2.3 卡片比例（`AppImage` 精确尺寸）

| 图片用途 | 请求尺寸 | 宽高比 | 使用位置 |
|---|---:|---:|---|
| `avCover` | 800×538 | 1.49:1 | 详情页封面（横版拼图） |
| `avThumbnail` | 140×200 | 0.70:1（约 2:3） | 影片缩略卡 / 列表行 |
| `avScreenshotWide` | 800×450 | 16:9 | 剧照、横向截图卡 |
| `avScreenshotNarrow` | 800×538 | 1.49:1 | 详情页剧照/缩略图 |
| `sgpiCover` | 285×147 | 1.94:1 | 水果派文章封面 |
| `sgpiVideo` | 702×396 | 1.77:1 | 水果派视频 |
| `xChinaCover` | 800×450 | 16:9 | 小黄书视频卡 |
| `huangGuoCover` | 3×4 | 0.75:1 | 黄果短剧竖版封面 |
| `huangGuoTopicCover` | 16×9 | 1.78:1 | 黄果专题封面 |
| `appAdBanner` | 1920×426 | 4.51:1 | 应用推荐/首页横幅 |
| `adBanner` | 1920×462 | 4.16:1 | 首页广告 Banner |

**Web 实现建议**：缩略卡统一 `aspect-ratio: 2/3; object-fit: cover`；详情封面 `aspect-ratio: 3/2`；剧照 `16/9`；黄果卡 `3/4`；广告横幅 `aspect-ratio: 4.2/1`。图片服务端已按上表尺寸裁剪，前端只需固定容器比例 + cover。

---

## 3. 视觉设计系统

### 3.1 主题机制（关键）

代码中的主题不是固定色板，而是 **Material Kolor 动态主题**：

```kotlin
// Theme.kt（语义还原）
@Composable
fun AppTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    seedColor: Color = Color(0xFFFE628E),   // 默认种子色，精确值
    content: @Composable () -> Unit,
) {
    rememberDynamicMaterialThemeState(
        seedColor = seedColor,
        isDark = darkTheme,
        paletteStyle = PaletteStyle.Rainbow, // 彩虹调色，非单色 M3
        ...
    )
    DynamicMaterialTheme(...) { content() }
}
```

- **默认种子色 `#FE628E`**（从 ThemeKt 常量池精确提取：`0xFFFE628E`）。这是一个高饱和玫红。
- `DynamicAppTheme(url, fallback)` 还支持从远程图片提取主色作为 seed：`Coil` 加载图片 → 取色 → 作为 `seedColor`；`fallback = #FE628E`。因此首页/详情页的主色会随运营图或封面变化。
- `PaletteStyle.Rainbow` 表示主/次/第三色不是同一色相，而是生成彩虹式多色相关系；复刻时若不做完整 material-kolor 算法，建议以种子色 #FE628E 手工定义下面 token 表，并把「详情页背景」按 3.2 的叠色公式处理。
- **详情页背景叠色公式**（`AppColor.detailContent` 精确逻辑）：
  - 若传入基色为浅色：叠加 `#33000000`（黑色 20%）
  - 若传入基色为深色：叠加 `#19FFFFFF`（白色 10%）
  - 截图中的灰玫红详情背景即「玫红基色 + 20% 黑」的结果（约 `#823F46` 系）。

### 3.2 颜色 token（推荐实现值）

> 「精确」列来自 `AppColor` 常量；其余为按截图采样 + Material 3 规则的推荐值。真正运行时由 material-kolor 从 seed 生成，Web 复刻允许 ±5% 色差。

| CSS 变量 | Light | Dark | 用途 |
|---|---|---|---|
| `--av-seed` | `#FE628E` | `#FE628E` | 动态主题种子（精确） |
| `--av-primary` | `#B03A5B` | `#FFB1C6` | 主按钮、选中态、链接强调 |
| `--av-on-primary` | `#FFFFFF` | `#5E1130` | 主色上的文字 |
| `--av-primary-container` | `#FBD2D9` | `#7D2945` | 选中 Chip/底栏胶囊背景（截图采样近似） |
| `--av-on-primary-container` | `#5D1130` | `#FFD9E2` | 容器上的文字 |
| `--av-secondary` | `#7A5761` | `#E5BDC6` | 次级文字/次级按钮 |
| `--av-secondary-container` | `#F4E1E6` | `#5D3F47` | 次级容器 |
| `--av-tertiary` | `#4E5F8A` | `#B7C5F5` | 第三色（Rainbow 风格偏蓝紫） |
| `--av-background` | `#F6F6F6` | `#131213` | 页面底色（截图中首页精确采样 `#F6F6F6`） |
| `--av-surface` | `#FFFFFF` | `#1C1A1B` | 卡片/面板 |
| `--av-surface-container` | `#F0EDEE` | `#242122` | 分组容器、输入框 |
| `--av-surface-container-high` | `#EBE7E8` | `#2E2A2C` | 悬浮/弹层 |
| `--av-surface-bright` | `#FFF8F9` | `#3A3638` | 高亮内容背景 |
| `--av-on-surface` | `#1C1B1C` | `#E9E0E2` | 主文字 |
| `--av-on-surface-variant` | `#524345` | `#D0C2C6` | 次级文字 |
| `--av-outline` | `#85737A` | `#9A8C90` | 边框 |
| `--av-outline-variant` | `#D8C2C8` | `#4F4447` | 分隔线（再乘 0.5 透明度） |
| `--av-error` | `#BA1A1A` | `#FFB4AB` | 错误 |
| `--av-rating-gold` | `#EF9C36` | `#EF9C36` | 评分星/评分徽章（精确 `highlightYellow` 基色） |
| `--av-badge-red` | `#D81B60` | `#D81B60` | 角标/警示（精确 `highlightRed` 基色） |
| `--av-link-blue` | `#2B91AF` | `#2B91AF` | 链接/信息（精确 `highlightBlue` 基色） |
| `--av-success-green` | `#55B16C` | `#55B16C` | 成功/可下载（精确 `highlightGreen` 基色） |

**`AppColor` 精确语义（源码逻辑）**：

| 名称 | 定义 |
|---|---|
| `highlightYellow` | `harmonizeWithPrimary(#EF9C36)` |
| `highlightBlue` | `harmonizeWithPrimary(#2B91AF)` |
| `highlightGreen` | `harmonizeWithPrimary(#55B16C)` |
| `highlightRed` | `harmonizeWithPrimary(#D81B60)` |
| `divider` | `outlineVariant.copy(alpha = 0.5)` |
| `lowContrastContainer` | `onSurface.copy(alpha = 0.10).compositeOver(surface)` |
| `windowsBackgroundVariant` | `surfaceContainerHigh.copy(alpha = 0.70).compositeOver(surface)` |
| `onWindowsBackgroundVariant` | `onSurface` |
| `contentBackgroundBright` | `surfaceBright` |
| `onPlaceholder` | `onSurfaceVariant` × 0.6 透明度 |
| `onInverseSurfaceFixed` | `Color.White` |
| `onInverseSurfaceSecondaryFixed` | `White` × 0.6 |
| `onInverseSurfaceTertiaryFixed` | `White` × 0.38 |
| `onInverseOutlineFixed` | `White` × 0.2 |
| `mediaScrim` | `Black` × 0.45 |

> `AppThemeKt` 还定义 `Color.secondaryLevel`（alpha 0.6）与 `Color.tertiaryLevel`（alpha 0.38），用于次级文字层级。

### 3.3 圆角（`AppRadius` 精确值）

| Token | dp | 用途 |
|---|---:|---|
| none | 0 | 直角容器 |
| extraSmall | 4 | 小 Chip、角标 |
| small | 8 | 输入框、小卡片 |
| medium | 12 | 常规卡片、列表项 |
| large | 16 | 大卡片、弹层 |
| extraLarge | 24 | Bottom Sheet、剧照卡 |
| pill | 999 | 胶囊按钮、筛选 Chip |

### 3.4 间距（`AppSpacing` 精确值）

`none=0 / extraSmall=2 / small=4 / medium=8 / mediumLarge=10 / large=12 / extraLarge=16 / section=20 / spacious=24`（dp）。

推荐用法：
- 组件内部：2/4/8
- 卡片内容：12/16
- 区块之间：20/24（移动端）；桌面端 32/40
- 列表项之间：6/10/14/16（根据断点）

### 3.5 尺寸（`AppSize` 精确值）

| Token | dp |
|---|---:|
| iconSmall | 18 |
| icon | 24 |
| iconLarge | 32 |
| iconButton | 40 |
| minTouchTarget | 48 |
| topBarHeight | 64 |
| navigationBarHeight | 80 |
| tabBarHeight | 48 |
| bottomSheetPeekHeight | 64 |

### 3.6 其他 token

| Token | 精确值 |
|---|---|
| AppElevation | 2 / 4 / 6 / 8 / 10 dp |
| AppStroke | hairline 0.5dp、thin 1dp、medium 2dp、focus 2dp、linkEntrance 0.3dp |
| AppOpacity | disabled 0.38、secondary 0.6、medium 0.5、scrim 0.45、overlay 0.1、outlineSubtle 0.2、prominentContainer 0.7 |
| AppMotion | fast 150ms、normal 300ms、slow 500ms |
| AppBlur | imageBackgroundRadius 16dp |

### 3.7 字体与排版

- 字体：Roboto（资源 `font/roboto_black.ttf` 为品牌标题字重；正文使用 Material 3 默认 Typography，Compose 默认 Roboto/系统中文字体回退）。
- 默认 Material 3 字阶（sp）：

| 层级 | 字号 | 行高 | 字重 | 使用 |
|---|---:|---:|---:|---|
| Display Small | 36 | 44 | 400 | 空态大标题（可选） |
| Headline Small | 24 | 32 | 400 | 页面大标题（详情标题用 20–22 加粗更接近截图） |
| Title Large | 22 | 28 | 500 | 页面标题、区块标题 |
| Title Medium | 16 | 24 | 500 | 卡片标题、列表主文字 |
| Body Large | 16 | 24 | 400 | 正文 |
| Body Medium | 14 | 20 | 400 | 卡片副文字、元信息 |
| Body Small | 12 | 16 | 400 | 日期、番号、辅助信息 |
| Label Large | 14 | 20 | 500 | 按钮、Tab |
| Label Small | 11 | 16 | 500 | 角标、Chip |

> 截图中的实际层级：页面标题 `AvPlay` 约 22sp 加粗；区块标题「近期更新 / 我的关注」约 16–18sp 加粗；卡片标题 13–14sp（2 行截断）；番号/日期 11–12sp；评分星星 12sp。

---

## 4. 页面规格

### 4.1 首页 · 推荐（P0，最重要）

#### 线框（手机竖屏）

```
┌──────────────────────────────────────────────┐
│ AvPlay                              [🔍] [⚙] │  ← 64dp 顶栏；标题左，搜索/设置右
│ 足迹   推荐   排行榜   热评                  │  ← 48dp Tab 行，选中项粉色下划线
│ ───────                                      │
│ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ │  ← 5 个入口卡（白底圆角12，图标+文字）
│ │ 全部 │ │ 女优 │ │ 磁力 │ │ 收藏 │ │ 应用 │ │
│ └──────┘ └──────┘ └──────┘ └──────┘ └──────┘ │
│ 近期更新                              全部 > │  ← 区块标题 + 右侧「全部」链接
│ [有码] 无码  欧美  动漫  FC2                  │  ← 分类 Chip 行（选中=粉底深字）
│ ┌────┐┌────┐┌────┐┌────┐┌────┐┌────┐        │  ← 横向分页卡片（每页6张，2:3 封面）
│ │封面││封面││封面││封面││封面││封面│        │
│ │标题││标题││标题││标题││标题││标题│        │
│ │番号││番号││番号││番号││番号││番号│        │
│ └────┘└────┘└────┘└────┘└────┘└────┘        │
│              ● ○ ○ ○ ○                      │  ← 分页圆点
│ ┌─────────────────────┐┌──────────────────┐ │  ← 广告 Banner 并排（4.2:1）
│ │   广告图 1           ││   广告图 2       │ │
│ └─────────────────────┘└──────────────────┘ │
│ 我的关注                              管理 > │  ← FollowHeaderCard
│ [字幕] [最新]                                │  ← 关注源筛选 Chip
│ ┌────────┐┌────────┐┌────────┐              │  ← 关注源横向卡片
│ 推荐信息流（AvInfoScreenshotCard 双列）       │
│ ┌──────────────┐ ┌──────────────┐           │
│ │ 封面 + 截图   │ │ 封面 + 截图   │           │
│ │ 标题          │ │ 标题          │           │
│ │ ★8.9 976人   │ │ ★8.1 364人   │           │
│ │ ABW-013 / 日期│ │ ABW-022 / 日期│           │
│ └──────────────┘ └──────────────┘           │
└──────────────────────────────────────────────┘
```

#### 区块与组件（自上而下）

1. **TopBar**（`AppTopBarKt`）
   - 左：品牌字 `AvPlay`（22sp，粗体）。
   - 右：`SearchBox`（图标按钮，点击进入搜索页）+ `SettingIconButton`（齿轮，进入设置页）。
   - 背景透明/与页面同色，滚动时用 Haze 毛玻璃（`HazeMaterials.thick(surface)`）。

2. **HomeTabRow**（`TabRow` / `AppTabRow`）
   - 4 个等宽 Tab，`tabBarHeight=48dp`。
   - 选中：文字 primary、底部 2–3dp 圆角指示条（primary），带弹簧动画（`AppMotion`）。
   - 支持横向 Pager 手势；切换时内容横向滑入。

3. **LinkEntranceCard（快捷入口）**
   - 5 个卡片等宽横向排列，间距 `smallItemGap`。
   - 卡片：白底 `surface`、圆角 12、`elevation 0–2`、高约 64–72dp、图标在上文字在下。
   - 顺序：**全部**（filter 图标）→ **女优**（person 图标）→ **磁力**（magnet 图标）→ **收藏**（heart 图标）→ **应用**（app 图标）。
   - 点击：全部 → 分类筛选页；女优 → 演员列表/搜索；磁力 → 磁力搜索页；收藏 → 收藏页；应用 → 应用推荐页。

4. **LatestAvInfoCard（近期更新）**
   - 标题行：左「近期更新」，右「全部 >」。
   - 分类 Chip 行：有码（默认选中）/ 无码 / 欧美 / 动漫 / FC2。
   - 横向 Pager，每页 6 张缩略卡；卡片由 `AvInfoThumbnailCard` 渲染：
     - 封面 2:3，圆角 8，`ContentScale.Crop`。
     - 标题 2 行，13sp；副行 `番号 + 字幕/有资源徽标`，日期 11sp。
     - 左上可选「HD/字幕」角标；右上可选排名徽章。
   - 底部页点（粉色 active，灰色 inactive）。
   - 「全部 >」→ `LatestAvInfoScreen`（最新页）。

5. **AdImageBanner（广告位）**
   - `homeRecommend` 展示 2 张并排广告卡，比例 4.2:1，圆角 8。
   - 点击走 `onAdClick`（WebView/外部浏览器）。

6. **FollowHeaderCard（我的关注）**
   - 标题「我的关注」+「管理 >」（→ FollowScreen）。
   - 筛选 Chip：`字幕` / `最新`（对应 Follow.segments）。
   - 横向关注源卡片：显示关注标题 + 来源平台图标/色条；点击切换当前关注源（影响下方推荐流）。
   - 空态：`这里空空的` + 「去关注」引导。

7. **推荐信息流（核心）**
   - 使用 `AvInfoScreenshotCard`：左侧封面 + 右侧剧照（双图拼接），标题、评分星、`番号 / 日期 / 字幕`。
   - 栅格：手机 2 列，桌面 3–4 列（不是 12 列缩略卡栅格；它是「截图卡」特殊布局）。
   - 无限滚动：`RefreshPagingGrid`；下拉刷新；到底显示「全部加载完成」。

#### 数据/交互

- 关注源来自 `FollowRepository`（`Follow` 表：platform/title/link/order/key/segments）。
- 推荐流由 `RecommendViewModel` 依据当前 `Follow` 拉取 JavDB 分类/搜索页并分页。
- 点击卡片 → `NavRoutes.AvInfoDetail`（带 `AvInfo` 或 avid + relativeUrl）。
- Cloudflare/登录失败：区块内显示 `ErrorStateView`（重试 / 验证 / 登录按钮），不阻塞整页。

### 4.2 首页 · 足迹（HistoryPage）

- 顶部标题「我的足迹」，右上「清空」按钮（`a11y_clear_huangguo_history` / `a11y_clear_search_history` 同理）。
- 内容：按日期分组的浏览历史卡片（`BrowseHistory`）：封面（2:3）、标题、描述、分类、评分、集数/看到第几集、浏览时间。
- 空态：`这里空空的` + 插画（`img_cone.xml`/`img_gears.xml` 风格）。
- 点击续看 → 详情或播放器（`lastEpisode` 恢复进度）。

### 4.3 最新页（LatestAvInfoScreen）

- 顶栏：返回 + 标题「最新」+ 筛选/显示模式按钮。
- 一级分类 Tab：有码 / 无码 / 欧美 / 动漫 / FC2。
- `FilterHeader`：排序「发布日期 / 磁链更新 / 内容相关」+ 筛选项「全部 / 可下载 / 含字幕」+ 显示模式切换（网格/列表）。
- 列表：`AvInfoThumbnailCard` 或 `AvInfoScreenshotCard`（取决于显示模式），分页/无限滚动。
- 空态/错误：同全局状态组件。

### 4.4 排行榜（Ranking）

- **首页排行榜 Tab**：左侧分类列表（Top250 / 有码 / 无码 / 欧美 / FC2 / 动漫 / 演员），右侧内容；选中分类高亮（primary 背景 / 文字）。
- **独立 Ranking 页**：周期 Tab「日榜 / 周榜 / 月榜 / 全部」+ 类别（有码等）。
- 行/卡片：排名徽章（前三名金银铜，`RankingBadge`）、封面、标题、评分、番号。
- Top250 额外筛选项（`Top250FilterOption`）：全部 / 可下载 / 含字幕 等；Top250 最多 10 页。

### 4.5 影片详情页（P0，核心）

#### 线框（手机）

```
┌──────────────────────────────────────────────┐
│ ←                                        🔍 ⋮ │  ← 透明顶栏（叠在主题色上）
│ 标题（原文，最多2行）                  [翻译] │
│ ┌──────────────┐ ┌─────────────────────────┐ │
│ │  封面大图     │ │ 番号: ADN-802            │ │
│ │  ▶ 预告片     │ │ 发行日期: 2026-09-01     │ │
│ │              │ │ 长度: 120 分钟           │ │
│ │              │ │ 导演: 前田文豪           │ │
│ │              │ │ 制作商: Attackers        │ │
│ │              │ │ 评分: 共297人评分        │ │
│ └──────────────┘ └─────────────────────────┘ │
│ 相关分类  出轨> 巨乳> 单体作品> 白天出轨> ...  │
│ 演员                                          │
│ ┌────┐ ┌────┐                                │
│ │头像│ │头像│  名字                           │
│ └────┘ └────┘                                │
│ 剧照                                  全部 11 >│
│ ┌───────┐┌───────┐┌───────┐                  │
│ │预告片▶││剧照   ││剧照   │                  │
│ └───────┘└───────┘└───────┘                  │
│ 你可能也喜欢 / 她们还演出过（横向卡片）        │
│ ┌──────────────────────────────────────────┐ │
│ │ 评论 | 相关清单 | 在线播放   ← BottomSheet │ │
│ └──────────────────────────────────────────┘ │
└──────────────────────────────────────────────┘
```

#### 组件细节

1. **TopBar**：透明/渐变，返回、搜索、更多（`⋮`）。详情页背景用 `detailContent(primary)` 叠色，顶部继续延伸。
2. **标题区**：原文标题（可换行），右侧金色 `[翻译]` 按钮；点击展开中文标题（`detail_title_translated_label`）。
3. **CoverSection（封面 + 摘要）**
   - 左侧封面：`avCover` 1.49:1 或裁切为近方形；圆角 12；右上角 `JavDB 8.4` 金色飘带评分徽章；中心播放按钮（预告片）。
   - 右侧摘要行（`SummarySection`）：
     - `番号: <avid>`（可点击复制）
     - `发行日期: <date>`
     - `长度: <duration> 分钟`
     - `导演: <director>`（可点击跳导演页）
     - `制作商: <maker>`（可点击）
     - `评分: 共 N 人评分`（无评分时「暂无评分」）
   - 可选行：系列、发行商（`detail_summary_series / label`）。
   - 封面点击 → 进入剧照/图片浏览器；播放按钮 → 内嵌预告片（替换封面区域，显示关闭 X、时间、暂停、倍速、放大）。
4. **GenreSection（相关分类）**
   - 左标签「相关分类」，右侧横向滚动 Chip：`出轨 >`、`巨乳 >`…（每个 Chip 带 chevron 表示可跳转分类）。
   - Chip：`surfaceContainer` 底、圆角 pill、14sp；点击 → Category/Filter 页。
5. **ActorsSection（演员）**
   - 标题「演员」；横向列表，每项头像圆形/圆角方形（64–72dp）+ 名字（12sp，2 行）。
   - 男女演员混排（`Actor.isMale` 区分）；点击 → ActorDetail。
   - 「她们还演出过」区块：同一演员的其他影片横向卡。
6. **ScreenshotSection（剧照）**
   - 标题「剧照」，右侧「全部 N >」。
   - 横向缩略图：16:9，圆角 12；第一张为预告片（左上「预告片」橙标签 + 中央播放按钮）。
   - 点击单张 → PhotoBrowser（左右滑动、双指缩放、保存/分享/复制）。
7. **MagnetSection（磁力链接）**
   - 标题「磁力链接」+ 数量；列表项显示名称、大小、日期、HD/字幕徽标。
   - 操作：复制磁力（`magnet_snackbar_copied`）、PikPak（`magnet_action_pikpak`）、截图（`magnet_action_screenshot`）、搜索更多（`detail_action_search_magnet`）。
   - 空态：「没有磁力链接」。
8. **RelatedSection（你可能也喜欢）**：横向 `AvInfoThumbnailCard` 列表。
9. **BottomSheet（详情页最主要交互）**
   - 常驻底部，`peekHeight=64dp`，顶部拖拽把手（40×4dp，圆角，`onSurfaceVariant` 40%）。
   - 三个 Tab：**评论 / 相关清单 / 在线播放**；选中项 primary 下划线。
   - 支持上拉全屏、下拉收起；滚动联动（`LinkageContainer`）。
   - **评论 Tab**：排序「热门 / 最新」；评论项：头像、用户名、看过 N 部、发布日期、正文（可折叠/展开）、点赞/踩数、引用内容；广告/无意义内容折叠为「此为广告或无意义内容，已折叠」；空态「该影片暂没有评论」；加载「影片评论加载中…」。
   - **相关清单 Tab**：包含该影片的用户清单（`UserList`），点击进清单详情。
   - **在线播放 Tab**：平台列表（见下）：
     ```
     AVDB        [线路1]
     JavMenu     [线路1]
     AV01        adn-802  [线路1]  adn-802-lada  [线路1]
     MemoJav     [线路1]
     MissAV      [点击查询]
     Jable       [点击查询]
     ```
     每行：平台 logo + 名称 + 线路 Chip；点击线路 → 播放器；`点击查询` 触发 WebView 探测；Cloudflare 时显示「正在通过 Cloudflare 验证」。
10. **宽屏（≥840dp）**：`AdaptiveDetailLayout` 两栏：左栏详情内容，右栏评论面板；BottomSheet 退化为右侧固定面板。

#### 详情页交互状态

| 状态 | 表现 |
|---|---|
| 加载 | 封面/标题骨架屏，摘要行 shimmer |
| 解析失败 | `解析详情失败: <reason>` + 重试 |
| 无播放链接 | `未找到播放链接` |
| Cloudflare | 覆盖层标题「Cloudflare 验证」+ 说明 + 验证按钮 |
| 需要登录/会员 | 「请先登录」/「暂无法查看该内容」+ 登录按钮 |
| 预告片 | 内嵌播放器，关闭恢复封面 |

### 4.6 演员页（ActorDetailScreen）

- 顶部：演员大头像/背景（可使用主题图），返回、搜索、更多。
- `ActorInfo`：头像、姓名、性别（女/男图标）、关注按钮（`follow_action_follow / unfollow`）、作品数。
- `SocialInfo`：社交链接列表（Twitter/X、Instagram 等），图标 + 文本。
- Tab：推荐 / 有码 / 无码 / 欧美（`ActorTab`），或作品网格。
- 作品区：`AvInfoThumbnailCard` 网格（列数见 2.2），点击进详情。
- 空态：「这里空空的」；关注失败 Snackbar「关注失败: reason」。

### 4.7 搜索页（SearchScreen）

#### 结构

```
┌──────────────────────────────────────────┐
│ ← [🔍 搜索 番号、影片、演员        ] 搜索 │
│ 影片  番号  女优  导演  片商  系列  清单  │  ← 横向滚动 Tab
│ 可下载  字幕  单体作品  黄果  小黄书  磁力│
├──────────────────────────────────────────┤
│ 搜索历史                          清空   │
│  [关键词1] [关键词2] ...                 │
│ 热门搜索 / 搜索建议                       │
└──────────────────────────────────────────┘
```

- 搜索框：圆角 pill / 8dp，左侧放大镜，占位「搜索 番号、影片、演员」；输入 ≥2 字才可搜索（`search_error_keyword_min_length`）。
- 搜索历史：本地 `SearchHistory` 表（keyword + type），可单条删除/全部清空；空态不显示或「暂无搜索历史」。
- Tab 由 `SearchType` 驱动：`all`（影片）/ `code`（番号）/ `actor`（女优）/ `director`（导演）/ `maker`（片商）/ `series`（系列）/ `list`（清单）/ `download`（可下载）/ `cnsub`（字幕）/ `huangguo`（黄果）/ `xchina`（小黄书）/ `magnet`（磁力）。「单体作品」作为筛选词（`FilterType.SINGLE`）追加。
- 结果页：
  - 影片：`AvInfoThumbnailCard` 栅格（12/9/6/3 列）。
  - 演员/片商/导演/系列：`ActorTitleCard` / `LinkTextCard` 网格。
  - 清单：清单卡片。
  - 磁力：`MagnetCard` 列表（名称、大小、日期、复制/PikPak/截图）。
  - 黄果：黄果竖版卡；小黄书：16:9 视频卡。
- 结果头：`"<关键词>" 的搜索结果` + 排序（内容相关/发布日期）。
- 错误：`请输入至少2个关键词`、`无法获取磁力链接详情`、`未找到匹配的内容`。

### 4.8 收藏页（FavoritesScreen）

- 顶栏：返回 + 「收藏」+ 分享/编辑/删除（`common_action_share/edit/delete`）。
- Tab（`FavoriteTabType`）：
  - **想看** / **看过**（JavDB 账号的 review 状态，`JavDbReviewStatus.WANT/WATCHED`）
  - **影片** / **演员** / **系列** / **片商** / **导演** / **番号** / **清单**（本地收藏）
- 内容：
  - 影片：`AvInfoThumbnailCard` 网格，卡片右上收藏 icon（已收藏实心）。
  - 演员/片商/导演：`ActorTitleCard` / 文本卡。
  - 清单：`UserList` 卡片（标题 + 数量 + 默认标记），支持新建/重命名/删除。
- 交互：
  - 收藏/取消收藏：Snackbar「已收藏「title」」/「已取消收藏「title」」。
  - 分享清单：`favorites_share_list_title = 分享收藏清单: <name>`。
  - 删除失败：`删除「title」失败`。
- 空态：`这里空空的` + 去收藏引导。

### 4.9 设置页（SettingsScreen / AdvanceSettingsScreen）

#### 主设置页区块（按代码顺序）

| 区块 | 行 | 说明 |
|---|---|---|
| **账号管理** | 账号管理 | 未登录：`添加账号使用更完整的功能`；已登录：`当前账号: xxx`；点击进 AccountManagement（多账号、网页登录、API 登录、删除账号） |
| **高级设置** | 高级设置 | 进入子页：网址设置、JavDB API 增强、显示 FC2、播放器环境信息 |
| **数据迁移** | 导入或导出数据 | 包含「账号信息（加密）」「我的关注」；导出/导入成功/失败 Snackbar |
| **云备份** | 使用 WebDAV 云备份 | 进入 WebDavSync：地址/用户名/密码、测试连接、立即备份、从云端恢复（合并/覆盖）、自动备份、清空云端备份 |
| **外观** | 沉浸式标题栏 | 开：隐藏系统标题栏，内容延伸到窗口顶部；关：系统原生标题栏；重启生效 |
| **社区** | 加入 Telegram | 显示 `@JavRocket`，打开链接 |
| **关于** | 版本 x.y.z (code) / 更新信息 | 检查新版本（`有新版本 x`）、下载、稍后提醒；开源/官网链接 |

#### 高级设置子页

- **网址设置**：JavDB / JavLibrary / JavMenu / MemoJav / MissAV / JavGG / Jav.Guru / XChina / 黄果短剧 域名编辑行（点击弹 Dialog；留空使用默认域名；默认域名可能需要代理）。
- **JavDB API 增强**：开关 + 说明「启用可补充更多功能，例如 FC2、TOP250、评论等」。
- **显示 FC2 内容**：开关 + 说明（仅 API 关闭的网页模式；API 模式始终显示 FC2）。
- **播放器环境信息**：进入 PlayerDiagnostics（设备环境、播放引擎、渲染后端、导出日志、复制设备信息）。

#### 设置页视觉

- 列表分组：圆角 16 卡片，组间距 `sectionGap`；每行高 56–64dp，左侧标题 16sp，右侧摘要/当前值 13sp（onSurfaceVariant），末尾 chevron。
- 开关：Material 3 Switch，选中 primary。
- 危险操作（清空云端备份）用红色文字 + 二次确认 Dialog。

### 4.10 黄果短剧（HuangGuo，二级主页面）

- 顶栏：返回/首页 + 标题「黄果短剧」+ 搜索。
- 一级 Tab：足迹 / AI短剧 / AI漫剧 / AI换脸 / AI魔改 / 专题 / 排行榜。
- 筛选 Chip：近期更新（默认）/ 热播 / 原创 / 随机。
- 广告位：横向 Banner + 竖版广告并排。
- 内容网格：`huangGuoVideoListMetrics`（2/4/6/8 列），竖版 3:4 封面；卡片信息：
  - 左上角热度角标 `99.4热度`（橙黄渐变）
  - 标题 2 行加粗
  - 描述 2 行灰色
  - 状态 `更新至N集` / `全N集` / `已完结`
- 详情：`HuangGuoDetailScreen`，剧集列表 + 播放器（横屏模式、快进手势、倍速）。
- 空态：`暂无浏览记录`；错误「加载失败」。

### 4.11 小黄书（XChina）与水果派（SGPi）

- **小黄书**：分类 Tab 中文AV / 模特私拍 / 业余拍摄 / 其他影片；排序（最新/最热/随机）；16:9 视频卡；演员页（作品数）；详情播放地址获取（`正在获取播放地址...`）。
- **水果派**：分类 Tab AV资讯 / 漫画 / 图文 / 解说；文章卡（285×147 封面 + 标题 + 作者/文章数）；文章详情支持「提到的原片」（番号、发行日期、标题）与「下载原片」。

---

## 5. 组件清单（实现对照）

| 组件 | 对应 Compose | 规格要点 | 优先级 |
|---|---|---|---|
| `AppTopBar` | `AppTopBarKt` | 64dp；标题 22sp；搜索/设置图标 24dp；滚动毛玻璃 | P0 |
| `TabRow` | `AppTabRow` / `TabRowKt` | 48dp；可滚动；选中下划线 2–3dp；动画 150–300ms | P0 |
| `LinkEntranceCard` | `LinkEntranceCardKt` | 5 个等宽入口卡，白底 12 圆角，图标+12sp 文字 | P0 |
| `LatestAvInfoCard` | `LatestAvInfoCardKt` | 标题+分类 chips+横向 pager（6/页）+页点 | P0 |
| `AvInfoThumbnailCard` | `AvInfoThumbnailCardKt` | 2:3 封面；标题 2 行；番号/日期/字幕角标 | P0 |
| `AvInfoScreenshotCard` | `AvInfoScreenshotCardKt` | 封面+剧照双图；标题/评分/番号/日期；双列信息流 | P0 |
| `ActorCard` / `ActorTitleCard` | `ActorCardKt` | 圆形头像 + 名称；可选关注按钮 | P0 |
| `RankingBadge` | `RankingBadgeKt` | 前三名金/银/铜；数字徽章 | P1 |
| `MagnetCard` | `MagnetCardKt` | 名称、大小、日期、复制/PikPak/截图操作 | P1 |
| `FollowHeaderCard` | `FollowHeaderCardKt` | 我的关注 + 筛选 chips + 横向关注源 | P0 |
| `AdImageBanner` | `AdImageBannerKt` | 4.2:1 图片，2 张并排，圆角 8 | P1 |
| `FilterChip` / `SelectChip` | `FilterChipKt` / `SelectChipKt` | pill；选中 primaryContainer；高度 32–36dp | P0 |
| `BottomSheet` | `LinkageContainer` | peek 64dp；拖拽把手；三 Tab；上拉全屏 | P0 |
| `CommentItem` | `CommentItemKt` | 头像/用户名/时间/正文/点赞踩/引用/折叠 | P0 |
| `PagingGrid` | `RefreshPagingGrid` | 下拉刷新 + 触底加载 + 失败重试 + 加载完成 | P0 |
| `StateView` | `StateViewKt` | loading / empty / error / loginRequired / cloudflare 五种 | P0 |
| `PhotoViewer` | `PhotoGallery` / `PhotoBrowser` | 横向滑动、缩放、保存/分享、页码 | P1 |
| `Player` | `VideoPlayerScreen` | 播放/暂停、进度、全屏、倍速、线路、清晰度、选集 | P1 |

---

## 6. 核心交互规格

### 6.1 收藏 / 想看 / 看过

| 操作 | 触发 | 结果 |
|---|---|---|
| 收藏影片 | 卡片心形 / 详情操作 | 写入本地收藏；Snackbar「已收藏「title」」；再次点击取消 |
| 想看 | 详情/评论操作 | JavDB 账号状态 `WANT`；Snackbar「已添加到「想看」」 |
| 看过 | 详情/评论操作 | `WATCHED`；Snackbar「已添加到「看过」」 |
| 收藏演员/系列/片商/导演/番号 | 对应实体卡片 | 进入 `FavoriteTabType` 对应 Tab |
| 清单 | 「存入清单」 | 打开 UserList 选择器；可新建清单（名称≥4 字符） |

### 6.2 关注（Follow）

- 入口：首页「我的关注」管理、演员页「关注」、设置/关注页。
- 字段：`platform`、`title`、`link`、`order`、`key`、`segments`。
- 交互：
  - 关注：`已关注「name」`；
  - 自定义标题：BottomSheet「设置关注标题」+ 「保存并关注」；
  - 拖拽排序（`a11y_drag_sort`）；
  - 取消关注：`取消关注`；失败 `关注失败: reason`。
- 关注源是首页推荐流的输入；支持字幕/最新等 segment 切换。

### 6.3 磁力

- 详情「磁力链接」区块 / 搜索结果 / 磁力搜索页。
- 每条：名称、大小、日期、HD/字幕徽标。
- 操作菜单：复制（`磁力链接已被复制`）、PikPak（未安装提示 `请先安装「PikPak」`）、截图（`磁链截图（N）`，可保存/分享）、搜索更多。
- 磁力搜索：关键词 + 来源（BTDigg / XCili），结果分页。

### 6.4 在线播放

- 平台选择：AVDB / JavMenu / AV01 / MemoJav / MissAV / Jable / JavGG / Jav.Guru。
- 平台状态：`线路 1..N` / `点击查询` / `正在通过 Cloudflare 验证` / `需要处理 Cloudflare 验证` / `该服务商需要浏览器会话认证` / `未找到播放链接`。
- 播放版本选择：`选择播放版本`（如 `adn-802`、`adn-802-lada`）。
- 播放器能力：
  - 全屏/退出全屏；播放/暂停；进度条；倍速（`player_speed_normal`、`%sX 倍速中`）；
  - 线路切换（`线路 N`）；清晰度（自动 / 1080p / 720p 等）；
  - 选集（黄果/短剧）；手势快进/音量/亮度（短剧横向模式）；
  - 错误码文案（网络失败/解码失败/HTTP N/超时/不支持格式）。
- 播放记录：写入足迹；续播从上次进度恢复。

### 6.5 筛选与分页

- 筛选页：标签分组（类别/演员/片商/导演/系列/番号/清单/可下载/字幕/单体），多选最多 5 个（API 模式提示 `最多只能选择5个标签`）。
- 排序：发布日期 / 磁链更新 / 内容相关 / 最新 / 随机。
- 分页：Paging 3 无限滚动；下拉刷新；底部状态：
  - 加载中 skeleton；
  - `滚动加载更多`；
  - `加载失败，点击重试`；
  - `全部加载完成`。
- 搜索历史：本地存储，支持清空；搜索参数（type）区分来源。

### 6.6 分享 / 图片

- 分享：清单分享（`分享收藏清单: name`）；部分分享功能仍在建设中（`分享功能正在建设中，敬请期待`）。
- 剧照：长按/菜单保存图片、复制图片、分享图片；错误：网络/权限/存储/过大。
- 打开外部浏览器失败：`无法打开浏览器`。

---

## 7. 数据源与后端关系

### 7.1 数据源分工

| 数据源 | 角色 | 代码证据/地址 | 备注 |
|---|---|---|---|
| **JavDB** | 主数据源：影片、演员、标签、分类、排行榜、评论、用户清单、收藏、想看/看过、磁力 | `JavDbService`（HTML 解析）、`JavDbApiService`（API 增强，`https://jdforrepam.com`） | 默认网页模式；开启 API 后支持 FC2、TOP250、评论等 |
| **JavLibrary** | 「最佳评论」/用户文章/影片评论 | `JavLibraryService.bestReviews / userPosts / videoComments / mostFavStar` | 设置中域名后缀标注 `(最佳评论)` |
| **JavMenu** | 在线播放线路 | `JavMenuService` / `OnlinePlaybackPlatformKey.JAV_MENU` | 域名可配置，后缀 `(在线播放)` |
| **MemoJav** | 在线播放 | `MemoJavService`（`https://memojav.org`） | 后缀 `(在线播放)` |
| **MissAV** | 在线播放 | `MissAvService` | 后缀 `(在线播放)`，需 WebView 探测/Cloudflare |
| **AV01** | 在线播放 | `Av01Service`（`https://www.av01.media`，CDN `customers.iw01.xyz`） | 直连/CDN 鉴权 |
| **AVDB** | 在线播放/备用数据 | `AvdbService`（`https://avdbapi.com`） | 详情接口返回 `link_embed`，见 `avdb.json` 样本 |
| **Jable / JavGG / Jav.Guru** | 在线播放线路 | 对应 `service/aggregator` / `OnlinePlaybackPlatformKey` | 统一走 `PlaybackAggregatorService` |
| **BTDigg / XCili** | 磁力搜索 | `BTDiggService` / `XCiliMagnetDialog` | 磁力页与详情磁力操作 |
| **XChina（小黄书）** | 独立内容源 | `XChinaService` | 分类/演员/视频详情/播放地址 |
| **黄果短剧（HuangGuo）** | AI 短剧内容源 | `HuangGuoService`（`https://huangguoai.com`） | 首页/分类/榜单/专题/评论/播放 |
| **SGPi（水果派）** | 图文/资讯/漫画 | `SGPiService`（图片域名 `https://jmtp731.zbx999.com`） | 文章/作者/分类/原片信息 |
| **JavRocket** | 官网/更新/应用推荐 | `AppConst.URL_JAVROCKET = https://javrocket.top` | 版本检查、Telegram、GitHub Release |

### 7.2 数据模型（`AvInfo`，UI 展示核心）

```kotlin
AvInfo(
  platform, avId, title, chineseTitle, date, duration,
  rating, ratingPeople,
  director/maker/label/series: ValueLink,
  genreList: List<Genre>,
  thumbnail, cover, screenshotList, originalScreenshotList: List<Screenshot>,
  magnetList: List<Magnet>,
  actorList, actorVideoList, relativeList: List<...>,
  canDownload: Boolean, hd: Boolean, sub: Boolean,
  magnetDate, videoCode: ValueLink, videoId,
  previewVideoUrl, previewVideoMimeType, isCompatMode,
  ranking: Int, extraData: HashMap, hasChineseTitle: Boolean
)
```

详情 API 样本（`detail.json`）关键字段：`number`（番号）、`title` / `origin_title`、`summary`、`cover_url` / `thumb_url`、`duration`、`score`、`reviews_count`、`comments_count`、`want_watch_count`、`watched_count`、`magnets_count`、`release_date`、`maker_name`、`director_name`、`series_name`、`tags[]`、`actors[]`、`preview_video_url`、`preview_images[]`。

### 7.3 与 JavDB / JavLibrary 的关系（复刻重点）

- **JavDB 是主站**：页面结构（列表、详情、演员、分类、排行、评论）几乎 1:1 对应 JavDB 网页/接口。复刻插件时应保留 JavDB 的字段映射与 URL 语义（番号、`/v/<id>`、演员、片商、系列、标签）。
- **JavLibrary 是补充**：只用于「最佳评论」和部分用户文章/评论页；UI 与 JavDB 评论体系类似，但数据源独立。
- **在线播放平台是聚合层**：详情页的「在线播放」不是 JavDB 自带，而是播放聚合器（JavMenu/MemoJav/MissAV/AV01/AVDB/Jable/JavGG/Jav.Guru）按番号搜索线路；各平台使用 WebView 探测、API、CDN 鉴权等不同策略。
- **磁力来自 BTDigg/XCili**：详情页磁力列表与磁力搜索页均从磁力源抓取；PikPak 作为外链播放器。

---

## 8. 空态 / 加载态 / 错误态

| 场景 | 文案（中文） | UI |
|---|---|---|
| 通用空 | 这里空空的 | 居中插画 + 说明 + 可选按钮 |
| 加载 | 加载中 | 骨架屏：卡片 2:3 灰块 + 标题条 + 两行元信息；列表 6–12 个占位 |
| 分页触底 | 滚动加载更多 | 底部 20dp spinner |
| 分页完成 | 全部加载完成 | 底部灰色小字 |
| 分页失败 | 加载失败，点击重试 | 底部按钮 |
| 网络超时 | 网络连接超时，请检查网络状态后重试 | ErrorStateView + 重试 |
| 请求异常 | 请求异常 / 未知错误 | ErrorStateView |
| 无权限 | 暂无法查看该内容 | ErrorStateView |
| 需要登录 | 请先登录 | 登录按钮 |
| 评论空 | 该影片暂没有评论 | 评论 Tab 空态 |
| 磁力空 | 没有磁力链接 | 区块空态 |
| 无播放链接 | 未找到播放链接 / 未捕获到可播放地址 | 播放器错误页 + 重试 |
| Cloudflare | 人机验证 / 正在通过验证，需要一点时间… | 全屏 WebView 验证页 |
| 建设中 | 「X」建设中 | PlaceholderScreen |
| 搜索过短 | 请输入至少2个关键词 | 输入框下方提示 |

**骨架屏规范**：使用 `surfaceContainer` 20% 透明度作底色，圆角 8–12，shimmer 从左到右 1.2s 循环；卡片骨架高度与真实卡片一致（2:3 图 + 2 行标题 + 1 行 meta）。

---

## 9. Web 插件实现映射建议

### 9.1 CSS 变量（根节点）

```css
:root {
  --av-seed: #FE628E;
  --av-background: #F6F6F6;
  --av-surface: #FFFFFF;
  --av-surface-container: #F0EDEE;
  --av-surface-container-high: #EBE7E8;
  --av-on-surface: #1C1B1C;
  --av-on-surface-variant: #524345;
  --av-primary: #B03A5B;
  --av-on-primary: #FFFFFF;
  --av-primary-container: #FBD2D9;
  --av-on-primary-container: #5D1130;
  --av-secondary: #7A5761;
  --av-outline: #85737A;
  --av-outline-variant: #D8C2C8;
  --av-error: #BA1A1A;
  --av-rating-gold: #EF9C36;
  --av-radius-xs: 4px; --av-radius-sm: 8px; --av-radius-md: 12px;
  --av-radius-lg: 16px; --av-radius-xl: 24px; --av-radius-pill: 999px;
  --av-space-1: 2px; --av-space-2: 4px; --av-space-3: 8px;
  --av-space-4: 12px; --av-space-5: 16px; --av-space-6: 20px; --av-space-7: 24px;
  --av-topbar-h: 64px; --av-tab-h: 48px; --av-nav-h: 80px;
  --av-shadow-1: 0 1px 2px rgba(0,0,0,.08);
  --av-shadow-2: 0 2px 6px rgba(0,0,0,.10);
}
[data-theme="dark"] { /* 对应 3.2 表 Dark 列 */ }
```

### 9.2 路由与页面组件

```
src/
  pages/
    HomePage.tsx          // Tabs: footprint/recommend/ranking/hotReview
    LatestPage.tsx
    DetailPage.tsx        // + DetailBottomSheet
    ActorPage.tsx
    SearchPage.tsx
    FavoritesPage.tsx
    SettingsPage.tsx
    FollowPage.tsx
    RankingPage.tsx
    HuangGuoPage.tsx
    PhotoPage.tsx
  components/
    AppTopBar / TabRow / LinkEntranceCard / LatestAvInfoCard /
    AvInfoThumbnailCard / AvInfoScreenshotCard / ActorCard /
    CommentItem / MagnetCard / FilterChip / EmptyState / ErrorState /
    Skeleton / PaginationFooter / BottomSheet
  theme/tokens.css
```

### 9.3 页面优先级

- **P0（首版必须）**：首页推荐、详情页、搜索、收藏、设置、最新、演员、足迹、热评、评论/在线播放 Tab。
- **P1**：排行榜、关注管理、磁力、播放器、剧照浏览器、WebDAV/账号。
- **P2**：黄果短剧、小黄书、水果派、应用推荐、播放器诊断。

---

## 10. 验收清单（可直接对照）

- [ ] 首页 4 Tab（足迹/推荐/排行榜/热评）可切换，Pager 滑动与 Tab 指示同步。
- [ ] 快捷入口 5 卡：全部/女优/磁力/收藏/应用，点击到对应页。
- [ ] 「近期更新」6 张/页横向分页、分类 chips、页点、全部入口。
- [ ] 推荐信息流双列截图卡，标题/评分/番号/日期/字幕完整。
- [ ] 详情页：封面 + 摘要行完整（番号/日期/时长/导演/制作商/评分），翻译按钮，评分飘带。
- [ ] 详情页：相关分类 chips、演员横滑、剧照横滑 + 全部、磁力区块。
- [ ] 详情 BottomSheet：peek 64dp，三 Tab，上拉全屏，在线平台线路列表与「点击查询」状态。
- [ ] 搜索页：搜索框、历史、12 类 Tab、结果栅格、空/错/加载态。
- [ ] 收藏页：想看/看过 + 7 类本地收藏 + 清单管理。
- [ ] 设置页：账号、高级设置（域名/API/FC2/播放器诊断）、数据迁移、WebDAV、沉浸式标题栏、关于。
- [ ] 响应式：<600 / 600–839 / ≥840 / ≥1200 四档下栅格列数与 padding 符合 2.1/2.2。
- [ ] 主题：默认 #FE628E；浅/深色切换；详情页背景使用 20% 黑/10% 白叠色。
- [ ] 空态/加载/错误：骨架屏、加载更多、重试、Cloudflare、登录提示全部覆盖。

---

## 附录 A：截图索引

| 文件 | 说明 |
|---|---|
| [home_phone.png](assets/home_phone.png) | 首页（手机竖屏，推荐 Tab） |
| [home_landscape.png](assets/home_landscape.png) | 首页（横屏/大屏，推荐 Tab） |
| [home_feed_grid.png](assets/home_feed_grid.png) | 首页推荐信息流（截图卡双列） |
| [detail.png](assets/detail.png) | 影片详情页（封面+摘要+演员+剧照+底部 Sheet） |
| [detail_online_tab.png](assets/detail_online_tab.png) | 详情页「在线播放」Tab 展开 |
| [huangguo.png](assets/huangguo.png) | 黄果短剧首页（4 列竖版卡） |

![首页 · 推荐（手机）](assets/home_phone.png)

![影片详情页](assets/detail.png)

![详情页 · 在线播放 Tab](assets/detail_online_tab.png)

![黄果短剧首页](assets/huangguo.png)

## 附录 B：关键常量速查

```
seedColor          #FE628E
highlightYellow    #EF9C36 (harmonize with primary)
highlightBlue      #2B91AF
highlightGreen     #55B16C
highlightRed       #D81B60
background(light)  #F6F6F6 (screenshot sample)
radius             0/4/8/12/16/24/999 dp
spacing            0/2/4/8/10/12/16/20/24 dp
topBar             64dp
navigationBar      80dp
tabBar             48dp
bottomSheetPeek    64dp
icon               18/24/32/40/48 dp
motion             150/300/500 ms
image sizes        avCover 800×538; avThumbnail 140×200; screenshot 800×450/538; huangGuo 3:4
```

---

*文档生成：AvPlay 2.2.0 逆向分析（2026-11-04）。只读分析对象：`AvPlay/app/composeApp-desktop-*.jar`；所有页面结构以 2.2.0 类与字符串为准，截图用于颜色/比例校核。*
