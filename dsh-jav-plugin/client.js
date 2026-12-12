/**
 * JAV 影视库 —— DeepSeek Harness 客户端半边
 *
 * 侧边栏注册【JAV】入口（sidebar.panellist.id = 'jav'），
 * 主面板 main['jav'] 渲染仿 AvPlay 2.2.0 的影视库：
 * 首页 / 排行榜 / 搜索 / 详情 / 磁力 / 评论 / 收藏 / 历史 / 设置 / 预告片播放器。
 */

window.__ModuleLoader__.load({
  id: 'dsh-jav',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useRef = React.useRef
    const useMemo = React.useMemo
    const useCallback = React.useCallback
    const useLayoutEffect = React.useLayoutEffect
    // 常驻层需要自己建 React 根；宿主模块表里有 react-dom 与 react-dom/client。
    // 拿不到就退回旧行为（跟着槽位卸载），面板照常工作，只是不再存活。
    const DOM = (() => {
      try { return require('react-dom') } catch { return null }
    })()
    const DOM_CLIENT = (() => {
      try { return require('react-dom/client') } catch { return null }
    })()
    const createPortal = DOM && DOM.createPortal
    const KEEPALIVE_READY = Boolean(createPortal && DOM_CLIENT && DOM_CLIENT.createRoot && typeof document !== 'undefined')

    // 滚动到底部自动翻页。
    //
    // 原来每页底部一个「加载更多」按钮，长列表要一直点。改成滚到底部附近就自动加载，
    // 同时保留按钮作为兜底（自动加载失败或浏览器不支持 IntersectionObserver 时仍可点）。
    //
    // 关键细节：
    //  · root 用页面滚动容器（[data-jv-scroll]），不是 window —— 面板是内部滚动的；
    //  · rootMargin 提前 300px 触发，避免用户看到「到底了」才转圈；
    //  · 用 ref 保存最新的 onLoadMore/loading/hasMore，避免 observer 闭包读到旧值反复触发；
    //  · 监听器挂在哨兵节点上，节点卸载（切页 / 关浮层）时自动断开。
    // 翻页追加时按 id 去重。
    //
    // 上游分页不保证「每页互不重叠」：实测翻页时同一部片会出现在相邻两页
    // （排序字段相同时尤其明显），直接 concat 会产生重复 key，
    // React 报 "Encountered two children with the same key"，
    // 且列表里会真的出现两张一样的卡片。自动翻页后这个问题更容易撞上。
    function appendUnique(prev, incoming) {
      const seen = new Set(prev.map((item) => (item && item.id) || ''))
      const next = prev.slice()
      for (const item of incoming || []) {
        const id = item && item.id
        if (id && seen.has(id)) continue
        if (id) seen.add(id)
        next.push(item)
      }
      return next
    }

    function useInfiniteScroll({ onLoadMore, loading, hasMore, rootSelector = '[data-jv-scroll]' }) {
      const sentinelRef = useRef(null)
      const stateRef = useRef({ onLoadMore, loading, hasMore })
      stateRef.current = { onLoadMore, loading, hasMore }
      // 记录哨兵当前是否在视区内。IntersectionObserver 只在「进出视区」时回调：
      // 如果哨兵一开始就在视区里（内容不足一屏），首次回调可能正好赶上 loading=true
      // 而被忽略，之后元素再没进出过，就永远不会再触发 —— 表现为「滚到底也不加载」。
      // 所以额外在 loading / hasMore 变化后主动补一次检查。
      const visibleRef = useRef(false)
      // 注意依赖里必须有 hasMore：哨兵节点是 `hasMore ? <div ref=...> : null` 渲染的，
      // 首次渲染时 hasMore=false → 没有节点 → ref.current 为 null，effect 直接返回。
      // 等数据回来 hasMore 变 true、哨兵真正挂载后，必须重建 observer 才能观察到它。
      useEffect(() => {
        const node = sentinelRef.current
        if (!node) return undefined
        if (typeof IntersectionObserver !== 'function') return undefined
        const root = rootSelector ? node.closest(rootSelector) : null
        const observer = new IntersectionObserver((entries) => {
          visibleRef.current = entries.some((entry) => entry.isIntersecting)
          const { onLoadMore: load, loading: busy, hasMore: more } = stateRef.current
          if (!visibleRef.current) return
          if (busy || !more) return
          load()
        }, { root: root || null, rootMargin: '300px 0px', threshold: 0 })
        observer.observe(node)
        return () => observer.disconnect()
      }, [rootSelector, hasMore])
      // loading 结束（true → false）且哨兵仍在视区内时，补一次加载。
      // 这是「内容不足一屏」场景能继续翻页的关键。
      useEffect(() => {
        if (loading || !hasMore) return
        if (!visibleRef.current) return
        const timer = setTimeout(() => {
          const { onLoadMore: load, loading: busy, hasMore: more } = stateRef.current
          if (!busy && more && visibleRef.current) load()
        }, 0)
        return () => clearTimeout(timer)
      }, [loading, hasMore])
      return sentinelRef
    }

    const NS = 'dshJav'
    // 「我的关注」自动刷新阈值：距上次刷新超过这个时长，进首页时自动刷一次。
    const FOLLOW_AUTO_REFRESH_MS = 3 * 60 * 60 * 1000
    const API = '/plugins/dsh-jav'
    const IMAGE = '/plugins/dsh-jav/image'
    const STREAM = '/plugins/dsh-jav/stream'
    const ASSETS = '/plugins/dsh-jav/assets'

    const DICT = {
      zh: {
        panel: 'JAV',
        brandSub: '个人媒体库',
        homeSub: '每日更新 · 数据来自 JavDB',
        shortcutLatestHint: '按分类翻完整列表',
        shortcutRankingHint: '日榜 / 周榜 / 月榜',
        shortcutHotHint: 'JavDB 热门影评',
        shortcutFavoritesHint: '本地收藏夹',
        shortcutHistoryHint: '最近看过',
        shortcut115Hint: '网盘视频与云下载',
        home: '首页',
        ranking: '排行榜',
        hotReview: '热评',
        search: '搜索',
        favorites: '收藏',
        history: '足迹',
        settings: '设置',
        searchPlaceholder: '搜索番号、影片、演员…',
        searchAction: '搜索',
        searchHistory: '搜索历史',
        searchFilterLabel: '筛选',
        searchSortLabel: '排序',
        searchTypeLabel: '分类',
        sortRelevance: '相关度',
        sortScore: '评分',
        sortHit: '热度',
        sortWatch: '想看',
        sortWatched: '看过',
        filterPlayable: '可播放',
        searchTypeAll: '全部',
        clear: '清空',
        latest: '最新上架',
        rankingTitle: '热门排行',
        daily: '日榜',
        weekly: '周榜',
        monthly: '月榜',
        lastWeek: '上周',
        quarterly: '季度',
        yearly: '年度',
        hotReviewTitle: '热门评论',
        hotReviewEmpty: '暂无热评',
        hotReviewHint: 'JavDB 用户的影评。「最新」取当天时间窗口内的评论。',
        reviewLatest: '最新',
        myFollow: '我的关注',
        followSubCount: '关注了 {n} 个源，有更新才会出现在下面',
        followSubEmpty: '还没有关注任何演员 / 片商 / 系列 / 标签',
        followRefresh: '刷新更新',
        followRefreshing: '刷新中…',
        followManage: '管理关注',
        followEmptyTitle: '还没有关注',
        followEmptyHint: '在演员、片商、系列、标签或番号的页面点「关注」，这里就会按订阅源显示他们的更新。',
        followQuietTitle: '暂无新更新',
        followQuietHint: '关注源暂时没有新作品。有新作时会自动出现在这里。',
        followNewCount: '更新 {n} 部',
        followPending: '{n} 个源刷新失败',
        followNotChecked: '未检查',
        followRemoved: '已取消关注',
        followSaved: '已保存关注',
        followKind_actor: '演员',
        followKind_maker: '片商',
        followKind_series: '系列',
        followKind_director: '导演',
        followKind_tag: '标签',
        followKind_code: '番号',
        followKind_special: '其他',
        followSourceJavdb: '来自 JavDB 账号',
        followSourceLocal: '仅本机',
        followingTitle: '关注管理',
        followingSub: '在这里增删关注源；每个源在首页都是一条订阅。',
        followAdd: '关注',
        followAdded: '已关注',
        followRemove: '取消关注',
        followNeedLogin: '关注功能需要登录 JavDB（设置 › JavDB 账号）。',
        favoritesLists: '收藏的清单',
        favoritesCollected: '我收藏的',
        listMoviesCount: '{n} 部',
        all: '全部',
        censored: '有码',
        uncensored: '无码',
        western: '欧美',
        fc2: 'FC2',
        anime: '动漫',
        loading: '正在加载…',
        retry: '重试',
        loadMore: '加载更多',
        noMore: '没有更多了',
        resumeHint: '上次看到 {time}',
        dialogCancel: '取消',
        dialogConfirm: '确定',
        drive115DeleteTitle: '移入回收站',
        drive115DeleteDesc: '「{name}」将移入 115 回收站，空间不会立即释放。',
        drive115PurgeTitle: '彻底删除',
        drive115PurgeDesc: '该操作不可撤销，请输入 115 安全码确认。',
        drive115SecurityKeyPlaceholder: '115 安全码',
        drive115LogoutTitle: '退出 115 登录',
        drive115LogoutDesc: '退出后需要重新扫码才能播放网盘视频。',
        drive115TaskDeleteTitle: '删除下载任务',
        drive115TaskDeleteDesc: '「{name}」的下载任务将被移除，已下载的文件不受影响。',
        drive115ManualHint: '把磁力链接粘贴到上方输入框，即可提交云下载。',
        drive115NoFilesHint: '换个关键词，或从根目录重新进入。',
        drive115RecycleEmptyHint: '回收站是空的，删除的文件会先出现在这里。',
        errorTitle: '加载失败',
        emptyTitle: '暂无内容',
        emptyHint: '换个分类，或搜索番号 / 演员',
        searchEmpty: '输入关键词开始搜索',
        searchEmptyHint: '支持番号、标题、演员名，例如 SSIS-299。',
        total: '共 {n} 部',
        magnetsCount: '{n} 个磁力',
        minutes: '{n} 分钟',
        score: '评分',
        releaseDate: '发行日期',
        duration: '时长',
        category: '分类',
        basicInfo: '基本信息',
        maker: '制作商',
        director: '导演',
        series: '系列',
        anonymous: '匿名',
        filter: '筛选',
        detailBack: '返回',
        playTrailer: '播放预告',
        onlinePlay: '在线播放',
        onlineDetect: '检测播放源',
        onlineDetecting: '正在检测播放源…',
        onlineEmpty: '未检测到可用播放源',
        onlineError: '播放源检测失败',
        onlineLines: '{n} 个线路',
        onlinePlayAction: '播放',
        onlineAdFree: '内置播放器 · 只加载解析出的视频地址，不打开源站广告页',
        onlineOpenExternal: '在浏览器打开',
        onlinePlayerHint: '若播放器无法加载，请返回详情页换一条线路。',
        missavAutoTitle: 'MissAV 自动检测',
        missavAutoDesc: '开启后打开详情页会自动检测 MissAV（需启动本机 Chrome 处理 Cloudflare，约 5–7 秒）。默认关闭，改为手动点「检测播放源」。',
        missavAutoOn: '已开启',
        missavAutoOff: '已关闭',
        missavAutoEnable: '开启自动检测',
        missavAutoDisable: '关闭自动检测',
        sourceLine: '线路 {n}',
        quality: '清晰度',
        qualityAuto: '自动',
        prevImage: '上一张',
        nextImage: '下一张',
        imageCounter: '{current} / {total}',
        favorite: '收藏',
        unfavorite: '已收藏',
        copyCode: '复制番号',
        copied: '已复制',
        openJavdb: 'JavDB 页面',
        onlineSearch: '在线搜索',
        summary: '剧情简介',
        tags: '分类标签',
        actors: '演员',
        latestPageSub: '按发布时间倒序，可继续加载更早的作品',
        filterAll: '全部',
        filterMagnets: '有磁力',
        filterSubtitle: '有字幕',
        sortRelease: '发布时间',
        sortUpdate: '更新时间',
        sortRelevance: '相关度',
        sortScore: '评分',
        viewAll: '查看全部',
        codeLabel: '番号',
        browseEmpty: '没有找到相关作品',
        browseExact: '按标签精确筛选',
        browseIndex: '按类型索引（完整列表）',
        browseCodeIndex: '同番号前缀的全部影片',
        browseListIndex: '合集内全部影片',
        lists: '合集',
        browseSearch: '按名称检索（可能不全）',
        browseWorks: '作品数 {n}',
        previews: '剧照预览',
        magnets: '磁力链接',
        reviews: '影评',
        related: '相关影片',
        noMagnets: '暂无磁力链接',
        noReviews: '暂无影评',
        noPreview: '暂无剧照',
        hot: '热门',
        new: '新',
        subtitleBadge: '中字',
        magnetSize: '{n} MB',
        magnetFiles: '{n} 个文件',
        magnetCopy: '复制磁力',
        magnetCopied: '磁力链接已复制',
        pikpak: 'PikPak',
        reviewLikes: '{n} 赞',
        playerTitle: '预告片',
        playerClose: '关闭',
        playerDock: '小窗播放',
        playerDockHint: '按住可拖动，双击恢复全屏',
        playerExpand: '恢复全屏',
        playerBackToPanel: '回到 JAV 面板',
        playerKeeping: '视频在后台继续播放',
        playerError: '视频加载失败',
        playerHint: '预告片地址可能已过期，请返回详情页重试。',
        playerLoading: '正在加载播放器…',
        pipButton: '画中画',
        pipAddHint: '新增画中画窗口（最多 3 个）',
        pipLimit: '最多只能开 3 个画中画窗口',
        pipTitle: '画中画 {n}',
        pipRegion: '选区',
        pipRegionActive: '重新框选放大区域',
        pipRegionSelecting: '拖拽框选区域 · Esc 取消',
        pipRegionFull: '全帧',
        pipZoom: '放大倍数 1–4×',
        pipShape: '窗口形状',
        pipShapeHint: '窗口形状：{name}（点击选择）',
        pipShapeRect: '矩形',
        pipShapeRounded: '圆角',
        pipShapeCircle: '圆形',
        pipShapePortrait: '竖屏',
        pipClose: '关闭此窗口',
        pipEmpty: '等待视频画面…',
        pipHint: '拖动标题移动窗口 · 放大后可拖动画面平移',
        pipResize: '拖动调整窗口大小',
        subtitle: '字幕',
        loadSubtitle: '加载字幕',
        subtitleOn: '字幕开',
        subtitleOff: '字幕关',
        subtitleLoadError: '字幕加载失败',
        subtitleHint: '支持 .srt / .vtt，加载后自动显示',
        subtitleSettings: '字幕设置',
        subtitleFontSize: '字号',
        subtitleBottom: '距底部',
        subtitlePreview: '字幕预览 Aa',
        subtitleReset: '恢复默认',
        subtitleSettingsHint: '调整后立即生效，设置会记住',
        onlineSubtitle: '在线字幕',
        onlineSubtitleTitle: '在线字幕搜索',
        onlineSubtitlePlaceholder: '输入番号，如 SSIS-469',
        onlineSubtitleSearch: '搜索',
        onlineSubtitleSearching: '正在搜索…',
        onlineSubtitleEmpty: '未找到匹配的字幕',
        onlineSubtitleError: '字幕搜索失败',
        onlineSubtitleLoad: '加载',
        onlineSubtitleLoading: '加载中…',
        onlineSubtitleHint: '按番号从迅雷字幕库 / SubtitleCat 搜索中文字幕',
        onlineSubtitleNoCode: '当前视频没有识别到番号，可手动输入',
        onlineSubtitleSourceXunlei: '迅雷',
        onlineSubtitleSourceSubtitleCat: 'SubtitleCat',
        subtitleSave115AutoHint: '加载后会自动保存到 115 视频同目录，文件名与视频一致',
        subtitleSavingTo115: '正在保存字幕到 115…',
        subtitleSavedTo115: '字幕已保存到 115 同目录',
        subtitleSavedTo115Name: '字幕已保存到 115：{name}',
        subtitleSave115Skipped: '115 已有同名字幕，未重复上传',
        subtitleSave115Failed: '保存字幕到 115 失败',
        subtitleSave115Retry: '重试保存',
        resumeFrom: '已续播 {time}',
        favoritesTitle: '我的收藏',
        favoritesEmpty: '还没有收藏',
        favoritesEmptyHint: '在影片详情页点击「收藏」，就会出现在这里。',
        historyTitle: '我的足迹',
        historyEmpty: '还没有观看记录',
        historyEmptyHint: '打开过的影片会自动记录在这里。',
        clearHistory: '清空历史',
        clearFavorites: '清空收藏',
        removeFavorite: '取消收藏',
        settingsTitle: '设置',
        settingsProvider: '数据源',
        settingsStatus: '连接状态',
        settingsConnected: '本地服务已启动',
        settingsDisconnected: '本地服务异常',
        settingsCache: '缓存条目',
        settingsRefresh: '重新检测',
        settingsData: '数据管理',
        settingsExport: '导出收藏与历史',
        settingsExportDone: '已导出',
        settingsClearHistory: '清空观看历史',
        settingsClearFavorites: '清空收藏',
        settingsAbout: '关于',
        settingsAboutText: 'JAV 影视库 · DSH Web 插件，复刻 AvPlay 2.2.0 的浏览体验。数据来自 JavDB 公开移动端接口，在线播放源聚合 AVDB / JavMenu / AV01 / MemoJav / MissAV / Jable / JavGG / Jav.Guru；115 网盘源通过本机宿主代理访问，仅供个人研究学习使用。',
        settingsDisclaimer: '18+ 成人内容。请确认你已达到所在地区的法定年龄并遵守当地法律。',
        settingsVersion: '版本 1.12.3',
        settingsJavdbAccount: 'JavDB 账号',
        javdbAccountDesc: 'JavDB App API 的详情与搜索接口需要登录。登录后可恢复完整详情（简介、相关影片、预告片）与搜索结果。',
        javdbLoggedIn: '已登录',
        javdbLoggedOut: '未登录',
        javdbAccountUser: '当前账号',
        javdbUsername: '用户名 / 邮箱',
        javdbPassword: '密码',
        javdbLogin: '登录',
        javdbLoggingIn: '正在登录…',
        javdbLogout: '退出登录',
        javdbLoginOk: '登录成功',
        javdbLoginFailed: '登录失败',
        javdbTokenHint: '登录态只保存在本机插件数据目录，token 不会发送到前端。',
        javdbCaptcha: '验证码',
        javdbCaptchaFetch: '获取验证码',
        javdbCaptchaPlaceholder: '输入图中字符',
        javdbCaptchaRefresh: '换一张',
        javdbCaptchaPrompt: '请输入验证码',
        javdbCaptchaRequired: '验证码已过期，请点击图片重新获取',
        javdbCaptchaFailed: '验证码获取失败',
        javdbRegisterHint: '还没有账号？可先在浏览器打开 JavDB 注册。',
        javdbRegisterAction: '打开 JavDB',
        confirmClearHistory: '确定清空全部观看历史吗？',
        confirmClearFavorites: '确定清空全部收藏吗？',
        unknownError: '未知错误',
        networkError: '网络请求失败',
        openExternal: '在浏览器打开',
        actorWorks: '相关作品',
        year: '年份',
        source: '数据来源',
        backTop: '回到顶部',
        drive115: '115',
        drive115Title: '115 网盘',
        drive115Sub: '云下载 · 视频库 · 回收站',
        drive115Wall: '封面墙',
        drive115WallStat: '已匹配 {matched} / {total} 个视频',
        drive115WallScanning: '正在扫描视频库并匹配番号…',
        drive115WallScan: '扫描网盘',
        drive115WallScanningShort: '扫描中…',
    drive115WallScanningHint: '正在逐个读取 115 目录，目录多时需要几十秒，请稍候…',
        drive115WallScanningHint: '正在逐个读取 115 目录，目录多时需要几十秒，请稍候…',
        drive115WallNoSnapshot: '还没扫描过，点右侧「扫描网盘」开始',
        drive115WallNoSnapshotTitle: '还没扫描过网盘',
        drive115WallNoSnapshotHint: '点右上角「扫描网盘」扫描一次，之后进入这里都会直接显示结果，不会重复扫描。',
        drive115WallSnapshotAt: '扫描于 {time}',
        drive115WallEmptyTitle: '还没有可展示的封面',
        drive115WallEmptyHint: '封面墙用「本地足迹」里的番号去匹配视频库文件名。先从详情页云下载几部片，看过之后它们就会出现在这里。',
        drive115WallOpenDetail: '打开详情页',
        drive115WallPlay: '播放 115 视频',
        drive115WallUnmatched: '另有 {n} 个视频文件在足迹里找不到对应番号，未显示。',
        drive115Overview: '概览',
        drive115Files: '视频库',
        drive115Tasks: '云下载任务',
        drive115Recycle: '回收站',
        drive115Settings: '115 设置',
        drive115Login: '扫码登录 115',
        drive115Logout: '退出登录',
        drive115LoggedOut: '未登录 115 网盘',
        drive115LoggedOutHint: '扫码登录后，可在详情页直接播放网盘视频，也可把磁力云下载到网盘。',
        drive115LoginTitle: '登录 115 网盘',
        drive115LoginHint: '使用 115 App 扫码登录。登录态只保存在本机插件数据目录，不会发送到前端。',
        drive115QrWaiting: '等待扫码…',
        drive115QrScanned: '已扫码，请在手机上确认',
        drive115QrSuccess: '登录成功',
        drive115QrExpired: '二维码已过期，请刷新',
        drive115QrFailed: '登录失败',
        drive115RefreshQr: '刷新二维码',
        drive115CookieImport: '手动粘贴 Cookie',
        drive115CookiePlaceholder: 'UID=...; CID=...; SEID=...; KID=...',
        drive115CookieImportBtn: '导入 Cookie',
        drive115CookieImported: 'Cookie 已导入',
        drive115AuthExpired: '115 登录已失效，请重新扫码',
        drive115Refresh: '刷新',
        drive115Space: '空间',
        drive115Used: '已用',
        drive115Remain: '剩余',
        drive115Vip: '会员',
        drive115Matches: '网盘视频源',
        drive115NoMatch: '115 未找到该番号',
        drive115NoMatchHint: '可从下方磁力选择云下载，或手动粘贴磁链。',
        drive115Play: '播放',
        drive115Delete: '删除',
        drive115DeleteConfirm: '确定把这个视频从 115 移入回收站吗？空间不会立即释放。',
        drive115Deleted: '已移入 115 回收站',
        drive115Cloud: '云下载',
        drive115CloudHint: '提交后由 115 云端下载，完成后自动刷新网盘源。',
        drive115Manual: '手动粘贴磁链',
        drive115ManualPlaceholder: 'magnet:?xt=urn:btih:... 或 ed2k://...',
        drive115Submit: '提交云下载',
        drive115TaskAdded: '已提交到 115 云下载',
        drive115TaskExists: '任务已存在，已刷新',
        drive115TaskEmpty: '暂无云下载任务',
        drive115TaskWaiting: '排队中',
        drive115TaskRunning: '下载中',
        drive115TaskDone: '已完成',
        drive115TaskFailed: '失败',
        drive115TaskDelete: '删除任务',
        drive115TaskProgress: '进度',
        drive115RecycleEmpty: '回收站为空',
        drive115Restore: '还原',
        drive115Purge: '彻底删除',
        drive115PurgeConfirm: '彻底删除后不可恢复，并会释放 115 空间。确定继续？',
        drive115SecurityKey: '安全密钥',
        drive115SecurityKeyHint: '如账号设置了安全密钥，请输入；未设置默认 000000。',
        drive115FileSearch: '搜索文件名 / 番号',
        drive115NoFiles: '没有找到视频文件',
        drive115FolderUp: '返回上级',
        drive115Root: '根目录',
        drive115BackToFolder: '返回目录',
        drive115ClearSearch: '清除搜索',
        drive115NoSearchResult: '没有匹配的文件',
        drive115ManualAdd: '手动添加磁力',
        drive115ManualClose: '收起',
        drive115ActiveTasks: '云下载中',
        drive115Playing: '播放中',
        drive115LastPlayed: '上次播放',
        drive115NoActiveTask: '没有进行中的下载',
        playPrev: '上一集',
        playNext: '下一集',
        drive115Folder: '文件夹',
        drive115SettingsRootCid: '视频索引根目录 cid',
        drive115SettingsSaveCid: '默认云下载目录 cid',
        drive115SettingsSaved: '已保存',
        drive115Save: '保存',
        drive115FileCount: '{n} 个视频',
        drive115TaskCount: '{n} 个任务',
        drive115Quota: '云下载配额',
        drive115Loading: '加载中…',
        drive115Open: '打开 115',
        drive115OpenFolder: '打开',
        drive115ViewAll: '查看全部',
        drive115Status: '115 状态',
        drive115NoCode: '当前影片没有番号，无法自动匹配',
        drive115AutoSubtitleWaiting: '完成后自动匹配字幕',
        drive115AutoSubtitleProcessing: '正在匹配字幕…',
        drive115AutoSubtitleDone: '已自动加载字幕',
        drive115AutoSubtitleSkipped: '未找到可用字幕',
        drive115AutoSubtitleFailed: '自动匹配字幕失败',
        drive115AutoSubtitleCancelled: '已取消自动字幕',
        drive115AutoSubtitleSetting: '云下载完成后自动匹配字幕',
        drive115AutoSubtitleSettingHint: '默认开启：下载完成后自动搜索字幕，取第一条保存到视频同目录（与视频同名 .srt）。',
      },
      en: {
        panel: 'JAV',
        brandSub: 'Personal library',
        homeSub: 'Updated daily · powered by JavDB',
        shortcutLatestHint: 'Full list by category',
        shortcutRankingHint: 'Daily / weekly / monthly',
        shortcutHotHint: 'Popular reviews on JavDB',
        shortcutFavoritesHint: 'Saved locally',
        shortcutHistoryHint: 'Recently viewed',
        shortcut115Hint: 'Cloud videos & downloads',
        home: 'Home',
        ranking: 'Rankings',
        hotReview: 'Reviews',
        search: 'Search',
        favorites: 'Favorites',
        history: 'History',
        settings: 'Settings',
        searchPlaceholder: 'Search code, title, actress…',
        searchAction: 'Search',
        searchHistory: 'Recent searches',
        searchFilterLabel: 'Filter',
        searchSortLabel: 'Sort',
        searchTypeLabel: 'Category',
        sortRelevance: 'Relevance',
        sortScore: 'Score',
        sortHit: 'Popularity',
        sortWatch: 'Want to watch',
        sortWatched: 'Watched',
        filterPlayable: 'Playable',
        searchTypeAll: 'All',
        clear: 'Clear',
        latest: 'Latest releases',
        rankingTitle: 'Popular rankings',
        daily: 'Daily',
        weekly: 'Weekly',
        monthly: 'Monthly',
        lastWeek: 'Last week',
        quarterly: 'Quarterly',
        yearly: 'Yearly',
        hotReviewTitle: 'Hot reviews',
        reviewLatest: 'Latest',
        myFollow: 'Following',
        followSubCount: 'Following {n} sources. Only updates show up below.',
        followSubEmpty: 'Not following any actor / maker / series / tag yet',
        followRefresh: 'Check updates',
        followRefreshing: 'Checking…',
        followManage: 'Manage',
        followEmptyTitle: 'Nothing followed yet',
        followEmptyHint: 'Tap Follow on an actor, maker, series, tag or code page — their updates will show up here as a feed.',
        followQuietTitle: 'No new updates',
        followQuietHint: 'Your sources have no new releases. New ones will appear here automatically.',
        followNewCount: '{n} new',
        followPending: '{n} sources failed to refresh',
        followNotChecked: 'Not checked',
        followRemoved: 'Unfollowed',
        followSaved: 'Following saved',
        followKind_actor: 'Actor',
        followKind_maker: 'Maker',
        followKind_series: 'Series',
        followKind_director: 'Director',
        followKind_tag: 'Tag',
        followKind_code: 'Code',
        followKind_special: 'Other',
        followSourceJavdb: 'From JavDB account',
        followSourceLocal: 'This device',
        followingTitle: 'Manage following',
        followingSub: 'Add or remove sources here; each one is a subscription on the home feed.',
        followAdd: 'Follow',
        followAdded: 'Following',
        followRemove: 'Unfollow',
        followNeedLogin: 'Following requires a JavDB login (Settings › JavDB account).',
        favoritesLists: 'Saved lists',
        favoritesCollected: 'Saved',
        listMoviesCount: '{n} movies',
        hotReviewEmpty: 'No reviews yet',
        hotReviewHint: 'Popular reviews from JavDB users.',
        all: 'All',
        censored: 'Censored',
        uncensored: 'Uncensored',
        western: 'Western',
        fc2: 'FC2',
        anime: 'Anime',
        loading: 'Loading…',
        retry: 'Retry',
        loadMore: 'Load more',
        noMore: 'No more results',
        resumeHint: 'Resume at {time}',
        dialogCancel: 'Cancel',
        dialogConfirm: 'Confirm',
        drive115DeleteTitle: 'Move to recycle bin',
        drive115DeleteDesc: '"{name}" will be moved to the 115 recycle bin. Space is not freed immediately.',
        drive115PurgeTitle: 'Delete permanently',
        drive115PurgeDesc: 'This cannot be undone. Enter your 115 security code to confirm.',
        drive115SecurityKeyPlaceholder: '115 security code',
        drive115LogoutTitle: 'Sign out of 115',
        drive115LogoutDesc: 'You will need to scan the QR code again to play cloud videos.',
        drive115TaskDeleteTitle: 'Remove download task',
        drive115TaskDeleteDesc: 'The task for "{name}" will be removed. Downloaded files are kept.',
        drive115ManualHint: 'Paste a magnet link above to start a cloud download.',
        drive115NoFilesHint: 'Try another keyword, or go back to the root folder.',
        drive115RecycleEmptyHint: 'The recycle bin is empty. Deleted files appear here first.',
        errorTitle: 'Failed to load',
        emptyTitle: 'Nothing here',
        emptyHint: 'Try another category, or search a code or actress.',
        searchEmpty: 'Type a keyword to start',
        searchEmptyHint: 'Code, title or actress. For example: SSIS-299.',
        total: '{n} movies',
        magnetsCount: '{n} magnets',
        minutes: '{n} min',
        score: 'Score',
        releaseDate: 'Released',
        duration: 'Duration',
        category: 'Category',
        basicInfo: 'Details',
        maker: 'Maker',
        director: 'Director',
        series: 'Series',
        anonymous: 'Anonymous',
        filter: 'Filter',
        detailBack: 'Back',
        playTrailer: 'Play trailer',
        onlinePlay: 'Watch online',
        onlineDetect: 'Detect sources',
        onlineDetecting: 'Detecting sources…',
        onlineEmpty: 'No playable source found',
        onlineError: 'Source detection failed',
        onlineLines: '{n} lines',
        onlinePlayAction: 'Play',
        onlineAdFree: 'Built-in player · only the resolved media URL is loaded, no provider ad page',
        onlineOpenExternal: 'Open in browser',
        onlinePlayerHint: 'If the player does not load, go back and try another line.',
        missavAutoTitle: 'Auto-detect MissAV',
        missavAutoDesc: 'When on, opening a detail page also detects MissAV (starts a local Chrome to pass Cloudflare, about 5–7s). Off by default — use the “Detect sources” button instead.',
        missavAutoOn: 'On',
        missavAutoOff: 'Off',
        missavAutoEnable: 'Enable auto-detect',
        missavAutoDisable: 'Disable auto-detect',
        sourceLine: 'Line {n}',
        quality: 'Quality',
        qualityAuto: 'Auto',
        prevImage: 'Previous',
        nextImage: 'Next',
        imageCounter: '{current} / {total}',
        favorite: 'Favorite',
        unfavorite: 'Favorited',
        copyCode: 'Copy code',
        copied: 'Copied',
        openJavdb: 'JavDB page',
        onlineSearch: 'Search online',
        summary: 'Summary',
        tags: 'Tags',
        actors: 'Actors',
        latestPageSub: 'Newest first — keep loading for earlier releases',
        filterAll: 'All',
        filterMagnets: 'With magnets',
        filterSubtitle: 'With subtitles',
        sortRelease: 'Release date',
        sortUpdate: 'Update date',
        sortRelevance: 'Relevance',
        sortScore: 'Rating',
        viewAll: 'View all',
        codeLabel: 'Code',
        browseEmpty: 'No related works found',
        browseExact: 'Filtered by tag',
        browseIndex: 'Indexed by type (full list)',
        browseCodeIndex: 'All movies with the same code prefix',
        browseListIndex: 'All movies in this collection',
        lists: 'Collections',
        browseSearch: 'Name search (may be incomplete)',
        browseWorks: '{n} videos',
        previews: 'Gallery',
        magnets: 'Magnets',
        reviews: 'Reviews',
        related: 'Related movies',
        noMagnets: 'No magnets yet',
        noReviews: 'No reviews yet',
        noPreview: 'No gallery yet',
        hot: 'Hot',
        new: 'New',
        subtitleBadge: 'SUB',
        magnetSize: '{n} MB',
        magnetFiles: '{n} files',
        magnetCopy: 'Copy magnet',
        magnetCopied: 'Magnet copied',
        pikpak: 'PikPak',
        reviewLikes: '{n} likes',
        playerTitle: 'Trailer',
        playerClose: 'Close',
        playerDock: 'Mini player',
        playerDockHint: 'Drag to move · double-click to restore',
        playerExpand: 'Restore',
        playerBackToPanel: 'Back to JAV panel',
        playerKeeping: 'Video keeps playing in the background',
        playerError: 'Video failed to load',
        playerHint: 'The trailer URL may have expired. Go back and retry.',
        playerLoading: 'Loading player…',
        pipButton: 'PiP',
        pipAddHint: 'Add a picture-in-picture window (max 3)',
        pipLimit: 'Up to 3 picture-in-picture windows',
        pipTitle: 'PiP {n}',
        pipRegion: 'Region',
        pipRegionActive: 'Select a new magnified region',
        pipRegionSelecting: 'Drag to select a region · Esc to cancel',
        pipRegionFull: 'Full frame',
        pipZoom: 'Zoom 1–4×',
        pipShape: 'Window shape',
        pipShapeHint: 'Window shape: {name} (click to choose)',
        pipShapeRect: 'Rectangle',
        pipShapeRounded: 'Rounded',
        pipShapeCircle: 'Circle',
        pipShapePortrait: 'Portrait',
        pipClose: 'Close this window',
        pipEmpty: 'Waiting for video frame…',
        pipHint: 'Drag the title bar to move · drag the picture to pan when zoomed',
        pipResize: 'Drag to resize',
        subtitle: 'Subtitles',
        loadSubtitle: 'Load subtitles',
        subtitleOn: 'Subtitles on',
        subtitleOff: 'Subtitles off',
        subtitleLoadError: 'Failed to load subtitles',
        subtitleHint: 'Supports .srt / .vtt; shown automatically after loading',
        subtitleSettings: 'Subtitle settings',
        subtitleFontSize: 'Font size',
        subtitleBottom: 'Bottom distance',
        subtitlePreview: 'Subtitle preview Aa',
        subtitleReset: 'Reset',
        subtitleSettingsHint: 'Changes apply immediately and are remembered',
        onlineSubtitle: 'Online subtitles',
        onlineSubtitleTitle: 'Search online subtitles',
        onlineSubtitlePlaceholder: 'Enter a code, e.g. SSIS-469',
        onlineSubtitleSearch: 'Search',
        onlineSubtitleSearching: 'Searching…',
        onlineSubtitleEmpty: 'No matching subtitles',
        onlineSubtitleError: 'Subtitle search failed',
        onlineSubtitleLoad: 'Load',
        onlineSubtitleLoading: 'Loading…',
        onlineSubtitleHint: 'Search Chinese subtitles by code on Xunlei / SubtitleCat',
        onlineSubtitleNoCode: 'No code detected; enter one manually',
        onlineSubtitleSourceXunlei: 'Xunlei',
        onlineSubtitleSourceSubtitleCat: 'SubtitleCat',
        subtitleSave115AutoHint: 'Loaded subtitles are saved next to the 115 video with the same file name',
        subtitleSavingTo115: 'Saving subtitle to 115…',
        subtitleSavedTo115: 'Subtitle saved next to the 115 video',
        subtitleSavedTo115Name: 'Subtitle saved to 115: {name}',
        subtitleSave115Skipped: 'A same-name subtitle already exists on 115; skipped',
        subtitleSave115Failed: 'Failed to save subtitle to 115',
        subtitleSave115Retry: 'Retry',
        resumeFrom: 'Resumed at {time}',
        favoritesTitle: 'My favorites',
        favoritesEmpty: 'No favorites yet',
        favoritesEmptyHint: 'Click “Favorite” on a movie detail page.',
        historyTitle: 'Watch history',
        historyEmpty: 'No history yet',
        historyEmptyHint: 'Movies you open will appear here.',
        clearHistory: 'Clear history',
        clearFavorites: 'Clear favorites',
        removeFavorite: 'Remove from favorites',
        settingsTitle: 'Settings',
        settingsProvider: 'Data source',
        settingsStatus: 'Status',
        settingsConnected: 'Local service ready',
        settingsDisconnected: 'Local service error',
        settingsCache: 'Cache entries',
        settingsRefresh: 'Re-check',
        settingsData: 'Data',
        settingsExport: 'Export favorites & history',
        settingsExportDone: 'Exported',
        settingsClearHistory: 'Clear watch history',
        settingsClearFavorites: 'Clear favorites',
        settingsAbout: 'About',
        settingsAboutText: 'JAV Library · a DSH web plugin re-creating the AvPlay 2.2.0 browsing experience. Data comes from the public JavDB mobile API; online sources aggregate AVDB / JavMenu / AV01 / MemoJav / MissAV / Jable / JavGG / Jav.Guru. 115 Drive is proxied through the local host, for personal research and learning only.',
        settingsDisclaimer: '18+ adult content. Make sure you are of legal age in your jurisdiction and comply with local laws.',
        settingsVersion: 'Version 1.12.3',
        settingsJavdbAccount: 'JavDB account',
        javdbAccountDesc: 'JavDB App API requires sign-in for movie details and search. Signing in restores full details (summary, related movies, trailer) and search results.',
        javdbLoggedIn: 'Signed in',
        javdbLoggedOut: 'Not signed in',
        javdbAccountUser: 'Account',
        javdbUsername: 'Username / email',
        javdbPassword: 'Password',
        javdbLogin: 'Sign in',
        javdbLoggingIn: 'Signing in…',
        javdbLogout: 'Sign out',
        javdbLoginOk: 'Signed in',
        javdbLoginFailed: 'Sign-in failed',
        javdbTokenHint: 'The session is stored only in the local plugin data directory; the token is never sent to the client.',
        javdbCaptcha: 'Verification code',
        javdbCaptchaFetch: 'Get code',
        javdbCaptchaPlaceholder: 'Enter the characters',
        javdbCaptchaRefresh: 'Refresh',
        javdbCaptchaPrompt: 'Please enter the verification code',
        javdbCaptchaRequired: 'The code expired. Click the image to get a new one.',
        javdbCaptchaFailed: 'Could not load the verification code',
        javdbRegisterHint: 'No account yet? Open JavDB in a browser to register.',
        javdbRegisterAction: 'Open JavDB',
        confirmClearHistory: 'Clear all watch history?',
        confirmClearFavorites: 'Clear all favorites?',
        unknownError: 'Unknown error',
        networkError: 'Network request failed',
        openExternal: 'Open in browser',
        actorWorks: 'Works',
        year: 'Year',
        source: 'Source',
        backTop: 'Back to top',
        drive115: '115',
        drive115Title: '115 Drive',
        drive115Sub: 'Cloud download · Library · Recycle bin',
        drive115Wall: 'Cover wall',
        drive115WallStat: '{matched} of {total} videos matched',
        drive115WallScanning: 'Scanning the library and matching codes…',
        drive115WallScan: 'Scan library',
        drive115WallScanningShort: 'Scanning…',
    drive115WallScanningHint: 'Reading 115 folders one by one — this can take tens of seconds.',
        drive115WallScanningHint: 'Reading 115 folders one by one — this can take tens of seconds.',
        drive115WallNoSnapshot: 'Not scanned yet — use "Scan library"',
        drive115WallNoSnapshotTitle: 'Library not scanned yet',
        drive115WallNoSnapshotHint: 'Use "Scan library" once. After that this page shows the saved result instantly and will not rescan automatically.',
        drive115WallSnapshotAt: 'Scanned {time}',
        drive115WallEmptyTitle: 'No covers to show yet',
        drive115WallEmptyHint: 'The wall matches library filenames against codes in your local history. Save a few videos from a detail page and watch them — they will show up here.',
        drive115WallOpenDetail: 'Open detail page',
        drive115WallPlay: 'Play 115 video',
        drive115WallUnmatched: '{n} more files have no matching code in your history and are hidden.',
        drive115Overview: 'Overview',
        drive115Files: 'Video library',
        drive115Tasks: 'Cloud tasks',
        drive115Recycle: 'Recycle bin',
        drive115Settings: '115 settings',
        drive115Login: 'Sign in to 115',
        drive115Logout: 'Sign out',
        drive115LoggedOut: '115 Drive is not signed in',
        drive115LoggedOutHint: 'Scan the QR code to play matched drive videos and send magnets to 115 Cloud Download.',
        drive115LoginTitle: 'Sign in to 115 Drive',
        drive115LoginHint: 'Scan with the 115 app. The session stays on this host and is never sent to the browser.',
        drive115QrWaiting: 'Waiting for scan…',
        drive115QrScanned: 'Scanned. Confirm on your phone.',
        drive115QrSuccess: 'Signed in',
        drive115QrExpired: 'QR code expired. Refresh to try again.',
        drive115QrFailed: 'Sign-in failed',
        drive115RefreshQr: 'Refresh QR',
        drive115CookieImport: 'Paste Cookie manually',
        drive115CookiePlaceholder: 'UID=...; CID=...; SEID=...; KID=...',
        drive115CookieImportBtn: 'Import Cookie',
        drive115CookieImported: 'Cookie imported',
        drive115AuthExpired: '115 session expired. Sign in again.',
        drive115Refresh: 'Refresh',
        drive115Space: 'Space',
        drive115Used: 'Used',
        drive115Remain: 'Free',
        drive115Vip: 'VIP',
        drive115Matches: 'Drive video sources',
        drive115NoMatch: 'No matching file on 115',
        drive115NoMatchHint: 'Pick a magnet below to cloud-download, or paste a magnet manually.',
        drive115Play: 'Play',
        drive115Delete: 'Delete',
        drive115DeleteConfirm: 'Move this video to the 115 recycle bin? Space is not freed immediately.',
        drive115Deleted: 'Moved to 115 recycle bin',
        drive115Cloud: 'Cloud download',
        drive115CloudHint: '115 downloads it server-side and the source list refreshes when ready.',
        drive115Manual: 'Paste a magnet',
        drive115ManualPlaceholder: 'magnet:?xt=urn:btih:... or ed2k://...',
        drive115Submit: 'Send to 115',
        drive115TaskAdded: 'Sent to 115 Cloud Download',
        drive115TaskExists: 'Task already exists; refreshed',
        drive115TaskEmpty: 'No cloud tasks',
        drive115TaskWaiting: 'Queued',
        drive115TaskRunning: 'Downloading',
        drive115TaskDone: 'Done',
        drive115TaskFailed: 'Failed',
        drive115TaskDelete: 'Delete task',
        drive115TaskProgress: 'Progress',
        drive115RecycleEmpty: 'Recycle bin is empty',
        drive115Restore: 'Restore',
        drive115Purge: 'Delete permanently',
        drive115PurgeConfirm: 'Permanent deletion cannot be undone and will free 115 space. Continue?',
        drive115SecurityKey: 'Security key',
        drive115SecurityKeyHint: 'Enter your 6-digit security key if set; default is 000000.',
        drive115FileSearch: 'Search filename / code',
        drive115NoFiles: 'No video files found',
        drive115FolderUp: 'Up',
        drive115Root: 'Root',
        drive115BackToFolder: 'Back to folder',
        drive115ClearSearch: 'Clear search',
        drive115NoSearchResult: 'No matching files',
        drive115ManualAdd: 'Add magnet manually',
        drive115ManualClose: 'Hide',
        drive115ActiveTasks: 'Downloading',
        drive115Playing: 'Playing',
        drive115LastPlayed: 'Last played',
        drive115NoActiveTask: 'No active downloads',
        playPrev: 'Previous',
        playNext: 'Next',
        drive115Folder: 'Folder',
        drive115SettingsRootCid: 'Video index root cid',
        drive115SettingsSaveCid: 'Default cloud-download cid',
        drive115SettingsSaved: 'Saved',
        drive115Save: 'Save',
        drive115FileCount: '{n} videos',
        drive115TaskCount: '{n} tasks',
        drive115Quota: 'Cloud quota',
        drive115Loading: 'Loading…',
        drive115Open: 'Open 115',
        drive115OpenFolder: 'Open',
        drive115ViewAll: 'View all',
        drive115Status: '115 status',
        drive115NoCode: 'This movie has no code, so automatic matching is unavailable',
        drive115AutoSubtitleWaiting: 'Auto-match subtitles when done',
        drive115AutoSubtitleProcessing: 'Matching subtitles…',
        drive115AutoSubtitleDone: 'Subtitle added automatically',
        drive115AutoSubtitleSkipped: 'No subtitle found',
        drive115AutoSubtitleFailed: 'Auto subtitle failed',
        drive115AutoSubtitleCancelled: 'Auto subtitle cancelled',
        drive115AutoSubtitleSetting: 'Auto-match subtitles after cloud download',
        drive115AutoSubtitleSettingHint: 'On by default: after download completes, search subtitles and save the first result next to the video with the same name (.srt).',
      },
    }

    const CSS = `
.jv-root{--jv-accent:#fe628e;--jv-accent-strong:#b03a5b;--jv-accent-soft:rgba(254,98,142,.12);position:relative;display:flex;height:100%;min-height:0;background:
  radial-gradient(900px 420px at 8% -10%, rgba(254,98,142,.09), transparent 60%),
  radial-gradient(800px 420px at 100% 0%, rgba(245,166,35,.07), transparent 55%),
  var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:13px;overflow:hidden}
.jv-root *{box-sizing:border-box}
.jv-root button,.jv-root input,.jv-root select{font-family:inherit}
.jv-rail{width:172px;flex-shrink:0;display:flex;flex-direction:column;padding:16px 10px 12px;border-right:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 72%,transparent);backdrop-filter:blur(12px)}
.jv-brand{display:flex;align-items:center;gap:10px;padding:2px 8px 18px}
.jv-logo{width:38px;height:38px;border-radius:11px;background:linear-gradient(140deg,#2a0d10,#170a06);display:flex;align-items:center;justify-content:center;box-shadow:0 6px 18px rgba(0,0,0,.35),inset 0 0 0 1px rgba(255,255,255,.06);flex-shrink:0}
.jv-brand-text{min-width:0}
.jv-brand-title{font-size:17px;font-weight:800;letter-spacing:.06em;line-height:1.1;background:linear-gradient(90deg,#f04438 0%,#f04438 38%,#ffd166 62%,#f59e0b 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
.jv-brand-sub{font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-nav{display:flex;flex-direction:column;gap:2px}
.jv-nav-item{display:flex;align-items:center;gap:10px;width:100%;height:38px;padding:0 11px;border:0;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;cursor:pointer;text-align:left;transition:background .15s,color .15s}
.jv-nav-item svg{flex-shrink:0;opacity:.85}
.jv-nav-item:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.jv-nav-item.active{background:linear-gradient(90deg,var(--jv-accent-soft),rgba(232,131,157,.04));color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:inset 2px 0 0 var(--jv-accent)}
.jv-nav-item.active svg{color:var(--jv-accent);opacity:1}
.jv-rail-spacer{flex:1}
.jv-rail-foot{padding:10px 8px 2px;border-top:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:8px}
.jv-adult{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,transparent);color:var(--dsw-alias-state-warn-primary);font-size:10px;font-weight:700;letter-spacing:.08em}
.jv-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.jv-topbar{height:58px;flex-shrink:0;display:flex;align-items:center;gap:14px;padding:0 22px;border-bottom:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 65%,transparent);backdrop-filter:blur(12px)}
.jv-topsearch{position:relative;flex:1;max-width:520px}
.jv-topsearch svg{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--dsw-alias-label-secondary);pointer-events:none}
.jv-topsearch input{width:100%;height:34px;padding:0 12px 0 34px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12.5px;outline:none;transition:border-color .15s,box-shadow .15s}
.jv-topsearch input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 3px var(--jv-accent-soft)}
.jv-top-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex-shrink:0}
.jv-status{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary);padding:4px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2)}
.jv-status-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary);box-shadow:0 0 6px var(--dsw-alias-state-success-primary)}
.jv-status-dot.off{background:var(--dsw-alias-state-error-primary);box-shadow:none}
.jv-content{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scroll-behavior:smooth}
.jv-content::-webkit-scrollbar,.jv-modal-scroll::-webkit-scrollbar{width:9px}
.jv-content::-webkit-scrollbar-thumb,.jv-modal-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:999px;border:2px solid transparent;background-clip:content-box}
.jv-page{padding:20px 24px 42px;max-width:1500px;margin:0 auto}
.jv-page-head{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;margin-bottom:14px}
.jv-page-title{font-size:21px;font-weight:700;letter-spacing:-.01em;margin:0}
.jv-page-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:4px}
.jv-section{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:22px 0 12px}
.jv-section h2{font-size:15px;font-weight:650;margin:0;display:flex;align-items:center;gap:8px}
.jv-section h2:before{content:"";width:3px;height:14px;border-radius:2px;background:linear-gradient(var(--jv-accent),#f5a623)}
.jv-section .jv-more{font-size:11.5px;color:var(--dsw-alias-label-secondary);background:none;border:0;cursor:pointer}
.jv-section .jv-more:hover{color:#f59e0b}
.jv-chips{display:flex;gap:6px;flex-wrap:wrap}
.jv-chip{height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11.5px;cursor:pointer;transition:all .15s}
.jv-chip:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.jv-chip.active{background:color-mix(in srgb,var(--jv-accent) 20%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--jv-accent) 45%,var(--dsw-alias-border-l1));color:var(--dsw-alias-label-primary);font-weight:700;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--jv-accent) 18%,transparent)}
.jv-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(164px,1fr));gap:16px 14px}
.jv-card{position:relative;display:flex;flex-direction:column;min-width:0;cursor:pointer;border-radius:12px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);overflow:hidden;transition:transform .18s,border-color .18s,box-shadow .18s}
.jv-card:hover{transform:translateY(-3px);border-color:color-mix(in srgb,var(--jv-accent) 55%,var(--dsw-alias-border-l1));box-shadow:0 14px 36px rgba(0,0,0,.18)}
.jv-cover{position:relative;aspect-ratio:3/2;background:#120c0b;overflow:hidden}
.jv-card .jv-cover{aspect-ratio:147/200}
.jv-cover img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .35s}
.jv-card .jv-cover img{object-position:center 18%}
.jv-card:hover .jv-cover img{transform:scale(1.045)}
.jv-cover-fallback{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:rgba(255,255,255,.42);background:linear-gradient(135deg,#241012,#160a08 55%,#2a1608);font-size:11px;text-align:center;padding:8px}
.jv-cover-fallback strong{font-size:14px;color:rgba(255,255,255,.62);letter-spacing:.05em}
.jv-cover-shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.34) 0%,transparent 34%,transparent 62%,rgba(0,0,0,.72) 100%);pointer-events:none}
.jv-badge{position:absolute;padding:2px 6px;border-radius:5px;font-size:10px;font-weight:700;line-height:1.4;letter-spacing:.03em;backdrop-filter:blur(4px)}
.jv-badge.code{left:8px;top:8px;background:rgba(10,6,4,.72);color:#ffd166;border:1px solid rgba(255,209,102,.22)}
.jv-badge.cn{right:8px;top:8px;background:rgba(254,98,142,.92);color:#fff}
.jv-badge.hot{left:8px;bottom:8px;background:rgba(245,158,11,.92);color:#1a0b06}
.jv-fav-btn{position:absolute;right:8px;bottom:8px;width:30px;height:30px;display:flex;align-items:center;justify-content:center;border:0;border-radius:999px;background:rgba(8,6,5,.55);color:#fff;cursor:pointer;opacity:0;transition:opacity .15s,background .15s,color .15s;backdrop-filter:blur(4px)}
.jv-card:hover .jv-fav-btn{opacity:1}
.jv-fav-btn.active{opacity:1;color:#ffd166;background:rgba(30,18,4,.72)}
.jv-fav-btn:hover{background:rgba(0,0,0,.75)}
.jv-card-body{padding:9px 10px 10px;display:flex;flex-direction:column;gap:5px}
.jv-card-title{font-size:12.5px;font-weight:500;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:36px}
.jv-card-meta{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden}
.jv-dot{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.5;flex-shrink:0}
.jv-card-meta .jv-push{margin-left:auto;color:#f59e0b;font-weight:600}
.jv-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:33px;padding:0 13px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;transition:all .15s;white-space:nowrap}
.jv-btn:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.jv-btn.primary{background:linear-gradient(135deg,var(--jv-accent),var(--jv-accent-strong));border-color:transparent;color:#fff;font-weight:700;box-shadow:0 4px 14px rgba(232,131,157,.22)}
.jv-btn.primary:hover{filter:brightness(1.06)}
.jv-btn.ghost{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.14);color:#f4ece1}
.jv-btn.ghost:hover{background:rgba(255,255,255,.13)}
.jv-btn:disabled{opacity:.5;cursor:default}
.jv-btn.icon{width:33px;padding:0}
.jv-rail-list{display:flex;flex-direction:column;gap:8px}
.jv-rank-row{display:flex;align-items:center;gap:12px;padding:9px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);cursor:pointer;transition:border-color .15s,transform .15s}
.jv-rank-row:hover{border-color:color-mix(in srgb,var(--jv-accent) 45%,var(--dsw-alias-border-l2));transform:translateX(2px)}
.jv-rank-no{width:26px;flex-shrink:0;text-align:center;font-size:14px;font-weight:800;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.jv-rank-no.top1{color:#f04438}.jv-rank-no.top2{color:#f59e0b}.jv-rank-no.top3{color:#d4a373}
.jv-rank-thumb{width:86px;flex-shrink:0;aspect-ratio:800/438;border-radius:7px;overflow:hidden;background:#150d0b}
.jv-rank-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.jv-rank-body{min-width:0;flex:1}
.jv-rank-title{font-size:12.5px;font-weight:500;line-height:1.4;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.jv-rank-meta{display:flex;gap:8px;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:4px;white-space:nowrap;overflow:hidden}
.jv-searchbar{display:flex;gap:8px;margin:6px 0 18px;max-width:700px}
.jv-searchbar .jv-input-wrap{position:relative;flex:1}
.jv-searchbar .jv-input-wrap svg{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:var(--dsw-alias-label-secondary);pointer-events:none}
.jv-searchbar input{width:100%;height:40px;padding:0 14px 0 38px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.jv-searchbar input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 3px var(--jv-accent-soft)}
.jv-searchbar .jv-btn{height:40px;padding:0 20px}
.jv-history-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:18px}
.jv-history-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:11.5px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.jv-history-chip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.jv-history-chip button{border:0;background:none;color:inherit;cursor:pointer;padding:0;font-size:13px;line-height:1;opacity:.6}
.jv-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:66px 20px;color:var(--dsw-alias-label-secondary)}
.jv-empty-icon{width:58px;height:58px;border-radius:16px;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);margin-bottom:14px;color:var(--dsw-alias-label-secondary)}
.jv-empty h3{margin:0 0 6px;font-size:15px;color:var(--dsw-alias-label-primary)}
.jv-empty p{margin:0;font-size:12px;line-height:1.6;max-width:380px}
.jv-error-banner{margin:0 0 14px;padding:10px 13px;border-radius:9px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 36%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent);color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;align-items:center;gap:10px}
.jv-error-banner .jv-btn{margin-left:auto;height:28px}
.jv-skeleton-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(164px,1fr));gap:16px 14px}
.jv-skeleton{border-radius:12px;overflow:hidden;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.jv-skeleton .sk-cover{aspect-ratio:147/200;background:linear-gradient(100deg,var(--dsw-alias-bg-layer-1) 30%,var(--dsw-alias-bg-layer-2) 50%,var(--dsw-alias-bg-layer-1) 70%);background-size:200% 100%;animation:jv-shimmer 1.5s infinite}
.jv-skeleton .sk-line{height:10px;border-radius:4px;margin:9px 10px;background:var(--dsw-alias-bg-layer-2)}
.jv-skeleton .sk-line.short{width:56%;margin-bottom:12px}
@keyframes jv-shimmer{0%{background-position:180% 0}100%{background-position:-40% 0}}
/* 详情页首屏：列表 seed 已经有封面/番号/标题，先把头部画出来，
   细节（演员/标签/剧照）等接口回来再补。避免点开先看到一片灰骨架。 */
.jv-seed-loading{display:flex;align-items:center;gap:8px;margin-top:14px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.jv-seed-loading .jv-spinner{width:14px;height:14px;border-width:2px}
.jv-seed-skeleton .sk-line{height:10px;border-radius:4px;margin:10px 0;background:var(--dsw-alias-bg-layer-2);opacity:.7}
.jv-seed-skeleton .sk-line.short{width:48%}
/* ===== 我的关注：订阅式信息流 ===== */
.jv-feed{display:flex;flex-direction:column;gap:18px}
.jv-feed-item{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px}
.jv-feed-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}
.jv-feed-source{display:flex;align-items:center;gap:8px;border:0;background:transparent;cursor:pointer;padding:0;color:var(--dsw-alias-label-primary);font-size:13.5px}
.jv-feed-source:hover b{color:var(--jv-accent)}
.jv-feed-avatar{width:26px;height:26px;border-radius:50%;object-fit:cover;flex-shrink:0;background:var(--dsw-alias-bg-layer-2)}
.jv-feed-avatar-text{display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--dsw-alias-label-secondary)}
.jv-feed-kind{font-size:11px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:1px 5px}
.jv-feed-count{margin-left:auto;font-size:12px;font-weight:600;color:var(--jv-accent)}
.jv-feed-time{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.jv-feed-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:12px}
.jv-feed-grid .jv-card .jv-cover{aspect-ratio:2/3}
.jv-follow-quiet{display:flex;flex-direction:column;align-items:center;gap:8px;padding:52px 20px;text-align:center;color:var(--dsw-alias-label-secondary)}
.jv-follow-quiet-icon{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);color:var(--jv-accent)}
.jv-follow-quiet b{font-size:14px;color:var(--dsw-alias-label-primary)}
.jv-follow-quiet span{font-size:12.5px;max-width:420px;line-height:1.6}
.jv-follow-pending{font-size:12px;color:var(--dsw-alias-state-warn-primary);padding:6px 0}
/* 关注按钮（详情 / 浏览页） */
.jv-follow-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:12.5px;cursor:pointer}
.jv-follow-btn:hover{border-color:var(--jv-accent);color:var(--dsw-alias-label-primary)}
.jv-follow-btn.active{border-color:var(--jv-accent);background:var(--jv-accent-soft);color:var(--jv-accent);font-weight:600}
.jv-follow-list{display:flex;flex-direction:column;gap:8px}
.jv-follow-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.jv-follow-row .jv-feed-avatar{width:30px;height:30px}
.jv-follow-row b{font-size:13px}
/* ===== 115 封面墙 ===== */
.jv-drive-wall{display:flex;flex-direction:column;gap:14px}
.jv-drive-wall-head{display:flex;align-items:center;gap:12px}
.jv-drive-wall-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.jv-drive-wall-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin-left:8px}
.jv-drive-wall-head .jv-btn{margin-left:auto}
.jv-drive-wall-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:14px}
.jv-drive-wall-card{display:flex;flex-direction:column;gap:7px;min-width:0}
.jv-drive-wall-cover{position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);cursor:pointer;border:1px solid var(--dsw-alias-border-l1)}
.jv-drive-wall-cover img{width:100%;height:100%;object-fit:cover;display:block}
.jv-drive-wall-cover:hover{border-color:var(--jv-accent)}
.jv-drive-wall-nocover{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--dsw-alias-label-secondary)}
.jv-drive-wall-play{position:absolute;right:7px;bottom:7px;width:28px;height:28px;border-radius:50%;border:0;background:rgba(0,0,0,.62);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;transition:opacity .15s}
.jv-drive-wall-cover:hover .jv-drive-wall-play{opacity:1}
.jv-drive-wall-play:hover{background:var(--jv-accent)}
.jv-drive-wall-badge{position:absolute;left:7px;top:7px;font-size:10.5px;font-weight:600;color:#fff;background:rgba(0,0,0,.62);padding:1px 5px;border-radius:4px}
.jv-drive-wall-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.jv-drive-wall-meta b{font-size:12px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-drive-wall-meta span{font-size:11px;color:var(--dsw-alias-label-secondary)}
.jv-drive-wall-skeleton{aspect-ratio:2/3;border-radius:10px;background:var(--dsw-alias-bg-layer-2);animation:jv-pulse 1.4s ease-in-out infinite}
.jv-drive-wall-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary);padding-top:4px}
.jv-drive-wall-progress{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.jv-drive-wall-spinner{width:13px;height:13px;border:2px solid var(--dsw-alias-border-l1);border-top-color:var(--jv-accent);border-radius:50%;animation:jv-wall-spin .8s linear infinite;flex-shrink:0}
@keyframes jv-wall-spin{to{transform:rotate(360deg)}}
/* 收藏的清单：卡片式横向条目 */
.jv-fav-lists{margin-bottom:22px}
.jv-list-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.jv-list-card{display:flex;align-items:center;gap:10px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);cursor:pointer;text-align:left}
.jv-list-card:hover{border-color:var(--jv-accent)}
.jv-list-cover{width:34px;height:46px;border-radius:6px;object-fit:cover;flex-shrink:0;background:var(--dsw-alias-bg-layer-2)}
.jv-list-cover-empty{display:block}
.jv-list-body{display:flex;flex-direction:column;gap:3px;min-width:0}
.jv-list-body b{font-size:13px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-list-body span{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
/* 收藏的演员用圆形头像，片商/系列没有头像则显示首字 */
.jv-list-avatar{border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:13px;color:var(--dsw-alias-label-secondary);width:34px;height:34px}
.jv-list-card .jv-follow-btn{margin-left:auto;flex-shrink:0;height:26px;padding:0 9px;font-size:11.5px}
.jv-follow-row .jv-feed-kind{font-size:11px}
.jv-overlay{position:absolute;inset:0;z-index:50;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);animation:jv-fade .18s ease-out}
@keyframes jv-fade{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}
.jv-detail-scroll{flex:1;overflow-y:auto;min-height:0}
.jv-detail-topbar{position:sticky;top:0;z-index:8;display:flex;align-items:center;gap:10px;height:52px;padding:0 18px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 82%,transparent);backdrop-filter:blur(16px);border-bottom:1px solid var(--dsw-alias-border-l1)}
.jv-detail-topbar .jv-back{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}
.jv-detail-topbar .jv-back:hover{background:var(--dsw-alias-bg-layer-2)}
.jv-detail-topbar .jv-crumb{font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-detail-hero{position:relative;padding:26px 26px 22px;overflow:hidden;border-bottom:1px solid var(--dsw-alias-border-l1)}
.jv-detail-bg{position:absolute;inset:-40px;background-size:cover;background-position:center 28%;filter:blur(42px) saturate(.9);opacity:.55;transform:scale(1.14)}
.jv-detail-mask{position:absolute;inset:0;background:linear-gradient(90deg,rgba(124,56,76,.96),rgba(150,76,96,.72) 48%,rgba(150,76,96,.30)),linear-gradient(0deg,var(--dsw-alias-bg-base),transparent 42%)}
.jv-detail-hero-inner{position:relative;display:flex;gap:24px;align-items:flex-end;max-width:1280px;margin:0 auto}
.jv-detail-poster{width:206px;flex-shrink:0;aspect-ratio:800/438;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.18);box-shadow:0 18px 50px rgba(0,0,0,.5);background:#160c0a}
.jv-detail-poster img{width:100%;height:100%;object-fit:cover;display:block}
.jv-detail-info{flex:1;min-width:0;color:#f6efe6;padding-bottom:4px}
.jv-detail-code{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#ffd166;background:rgba(0,0,0,.38);border:1px solid rgba(255,209,102,.28);padding:3px 8px;border-radius:6px;margin-bottom:9px}
.jv-detail-title{font-size:27px;line-height:1.24;font-weight:750;margin:0 0 6px;max-width:900px}
.jv-detail-origin{font-size:12px;color:rgba(255,255,255,.5);margin:0 0 12px;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.jv-detail-stats{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:12px;color:rgba(255,255,255,.75)}
.jv-stat{display:flex;flex-direction:column;gap:1px;min-width:52px}
.jv-stat b{font-size:17px;font-weight:750;color:#fff;line-height:1.2}
.jv-stat span{font-size:10px;color:rgba(255,255,255,.5);letter-spacing:.02em}
.jv-detail-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.jv-detail-body{max-width:1280px;margin:0 auto;padding:22px 26px 60px;display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:28px;align-items:start}
.jv-detail-main{min-width:0;display:flex;flex-direction:column;gap:22px}
.jv-detail-side{min-width:0;display:flex;flex-direction:column;gap:18px;position:sticky;top:14px}
.jv-panel{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:15px 16px}
.jv-panel h3{margin:0 0 11px;font-size:13px;font-weight:650;display:flex;align-items:center;gap:7px}
.jv-panel h3:before{content:"";width:3px;height:12px;border-radius:2px;background:linear-gradient(#e23b2e,#f59e0b)}
.jv-summary{font-size:12.5px;line-height:1.85;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}
.jv-tag-list{display:flex;flex-wrap:wrap;gap:6px}
.jv-tag{display:inline-flex;align-items:center;height:25px;padding:0 9px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px}
.jv-tag:hover{color:var(--dsw-alias-label-primary)}
/* 详情页里的可跳转文本（番号 / 演员 / 制作商 / 系列 / 标签） */
.jv-link{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer;border-bottom:1px dashed var(--dsw-alias-border-l3)}
.jv-link:hover{color:var(--dsw-alias-label-primary);border-bottom-color:currentColor}
.jv-link-sep{opacity:.5;margin:0 2px}
.jv-tag.is-link{cursor:pointer;border:0;font:inherit}
.jv-tag.is-link:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary)}
.jv-detail-code.is-link{cursor:pointer;border:0;font:inherit}
.jv-detail-code.is-link:hover{filter:brightness(1.12)}
/* 演员 / 片商 等「按条件浏览」浮层 */
/* 浮层层级由组件按导航栈深度内联给出（见 navDepthStyle），这里不再写死。 */
.jv-browse-scroll{flex:1;overflow-y:auto;padding-bottom:26px}
.jv-browse-head{display:flex;align-items:center;gap:12px;padding:12px 20px 4px;flex-wrap:wrap}
.jv-browse-avatar{width:44px;height:44px;border-radius:50%;object-fit:cover;background:var(--dsw-alias-bg-layer-2)}
.jv-browse-titles{display:flex;flex-direction:column;gap:2px;min-width:0}
.jv-browse-kind{font-size:11px;letter-spacing:.06em;color:var(--dsw-alias-label-secondary)}
.jv-browse-name{font-size:16px;font-weight:700;color:var(--dsw-alias-label-primary)}
.jv-browse-source{font-size:11px;color:var(--dsw-alias-label-secondary);opacity:.85}
.jv-browse-filters{display:flex;gap:10px;padding:6px 20px 0;flex-wrap:wrap}
.jv-browse-body{padding:10px 20px 28px}
.jv-actor-list{display:flex;flex-wrap:wrap;gap:8px}
.jv-actor{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 10px 0 4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);border:1px solid transparent;font-size:11.5px}
.jv-actor img{width:26px;height:26px;border-radius:50%;object-fit:cover;background:#1a100d}
.jv-actor-fallback{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#4a1a16,#2a1608);color:#ffd166;font-size:11px;font-weight:700}
.jv-gallery{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;padding:0 0 5px;scroll-snap-type:x proximity;scrollbar-width:thin;overscroll-behavior-x:contain}
.jv-gallery::-webkit-scrollbar{height:6px}
.jv-gallery::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:999px}
.jv-gallery button{position:relative;flex:0 0 124px;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;background:#160d0b;cursor:zoom-in;aspect-ratio:2/3;scroll-snap-align:start}
.jv-gallery img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s}
.jv-gallery button:hover img{transform:scale(1.05)}
.jv-magnet-list{display:flex;flex-direction:column;gap:7px}
.jv-magnet-row{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);border:1px solid transparent;transition:border-color .15s}
.jv-magnet-row:hover{border-color:var(--dsw-alias-border-l2)}
.jv-magnet-icon{width:30px;height:30px;flex-shrink:0;border-radius:8px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,rgba(226,59,46,.22),rgba(245,166,35,.18));color:#f59e0b}
.jv-magnet-body{min-width:0;flex:1}
.jv-magnet-name{font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-magnet-meta{display:flex;gap:6px;align-items:center;font-size:10px;color:var(--dsw-alias-label-secondary);margin-top:3px}
.jv-mini-badge{font-size:9.5px;padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1)}
.jv-mini-badge.cn{color:#ff8a80;border-color:rgba(226,59,46,.3)}
.jv-mini-badge.hd{color:#ffd166;border-color:rgba(245,166,35,.3)}
.jv-magnet-actions{display:flex;gap:4px;flex-shrink:0}
.jv-icon-btn{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.jv-icon-btn:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.jv-review-list{display:flex;flex-direction:column;gap:10px}
.jv-review{padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
.jv-review-head{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:5px}
.jv-review-user{font-weight:600;color:var(--dsw-alias-label-primary)}
.jv-stars{display:inline-flex;gap:1px;color:#f59e0b}
.jv-stars .off{color:var(--dsw-alias-border-l2)}
.jv-review-content{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}
.jv-review-foot{display:flex;justify-content:space-between;margin-top:6px;font-size:10px;color:var(--dsw-alias-label-secondary)}
.jv-side-list{display:flex;flex-direction:column;gap:7px}
.jv-side-movie{display:flex;gap:8px;align-items:center;padding:5px;border-radius:8px;cursor:pointer}
.jv-side-movie:hover{background:var(--dsw-alias-bg-layer-2)}
.jv-side-movie img{width:68px;aspect-ratio:147/200;border-radius:6px;object-fit:cover;background:#150d0b;flex-shrink:0}
.jv-side-movie span{font-size:11px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.jv-anchor{display:flex;flex:1;min-width:0;min-height:0;height:100%}
.jv-panel-layer{display:flex;flex:1;min-width:0;min-height:0}
.jv-hold{position:fixed;left:-30000px;top:0;display:flex;width:1200px;height:800px;overflow:hidden;pointer-events:none;z-index:-1}
.jv-player-layer{--jv-accent:#fe628e;--jv-accent-strong:#b03a5b;--jv-accent-soft:rgba(254,98,142,.12);position:fixed;top:0;left:0;right:0;bottom:0;z-index:1400;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:13px;color-scheme:dark}
.jv-player-layer *{box-sizing:border-box}
.jv-player-layer button,.jv-player-layer input,.jv-player-layer select{font-family:inherit}
.jv-player-layer :where(button,a,input,[tabindex]):focus-visible{outline:2px solid var(--jv-accent);outline-offset:2px}
.jv-player-layer:empty{display:none}
.jv-player-layer[data-mode=dock]{border:1px solid rgba(255,255,255,.14);border-radius:12px;overflow:hidden;box-shadow:0 20px 48px rgba(0,0,0,.5)}
.jv-player{pointer-events:auto}
.jv-dock-handles{position:absolute;inset:0;z-index:7;pointer-events:none}
.jv-dock-handle{position:absolute;pointer-events:auto;touch-action:none}
.jv-dock-handle[data-dir=nw]{left:0;top:0;width:14px;height:14px;cursor:nwse-resize}
.jv-dock-handle[data-dir=ne]{right:0;top:0;width:14px;height:14px;cursor:nesw-resize}
.jv-dock-handle[data-dir=sw]{left:0;bottom:0;width:14px;height:14px;cursor:nesw-resize}
.jv-dock-handle[data-dir=se]{right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize}
.jv-dock-handle[data-dir=n]{left:14px;right:14px;top:0;height:7px;cursor:ns-resize}
.jv-dock-handle[data-dir=s]{left:14px;right:14px;bottom:0;height:7px;cursor:ns-resize}
.jv-dock-handle[data-dir=w]{top:14px;bottom:14px;left:0;width:7px;cursor:ew-resize}
.jv-dock-handle[data-dir=e]{top:14px;bottom:14px;right:0;width:7px;cursor:ew-resize}
.jv-dock-handle[data-dir=se]::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid rgba(255,255,255,.4);border-bottom:2px solid rgba(255,255,255,.4);border-radius:0 0 3px 0}
.jv-player.is-dock .jv-player-bar{cursor:move;touch-action:none;user-select:none}
.jv-player.is-dock .jv-player-bar button{cursor:pointer}
.jv-player-layer.jv-dock-gesturing,.jv-player-layer.jv-dock-gesturing *{user-select:none !important}
.jv-player-layer.jv-dock-gesturing .jv-player-bar{cursor:move}
.jv-player.is-dock .jv-player-bar{height:36px;padding:0 8px;gap:6px}
.jv-player.is-dock .jv-player-title{font-size:11.5px}
.jv-player.is-dock .jv-player-sub,.jv-player.is-dock .jv-player-optional,.jv-player.is-dock .jv-sub-search{display:none}
.jv-player.is-dock .jv-player-stage{padding:0}
.jv-player.is-dock .jv-player-resume{left:8px;top:8px;font-size:10px;padding:4px 7px}
.jv-player.is-dock .jv-player-loading{font-size:11px}
.jv-player.is-dock .jv-player-error{padding:12px}
.jv-player.is-dock .jv-player-error h3{font-size:12.5px;margin-bottom:4px}
.jv-player.is-dock .jv-player-error p{font-size:11px}
.jv-player{position:absolute;inset:0;z-index:80;background:#050403;display:flex;flex-direction:column;color:#e9e2d8}
.jv-player-bar{display:flex;align-items:center;gap:10px;height:54px;flex-shrink:0;padding:0 14px;background:rgba(10,8,7,.9);border-bottom:1px solid rgba(255,255,255,.08)}
.jv-player-heading{min-width:0;flex:1}
.jv-player-heading .jv-player-title{flex:none}
.jv-player-title{font-size:13px;font-weight:600;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-player-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#000;padding:8px}
.jv-player-stage video{max-width:100%;max-height:100%;width:100%;height:100%;outline:none;border-radius:6px;background:#000}
.jv-player-stage.artplayer-stage{padding:0}
/* Artplayer 自带的 .art-bottom{opacity:0} 会被它后面那条
   .art-bottom,.art-video-player.art-hover .art-bottom{opacity:1} 覆盖，
   结果底部渐变 + 进度槽永远可见（关掉 miniProgressBar 也没用）。
   这里把「非 hover 时不可见」重新立起来：进度条只在鼠标移到画面上时出现。 */
.jv-artplayer .art-bottom{opacity:0!important}
.jv-artplayer .art-video-player.art-hover .art-bottom{opacity:1!important}
.jv-artplayer{--jv-subtitle-size:30px;--jv-subtitle-bottom:96px;position:relative;width:100%;height:100%;min-height:0;background:#000;overflow:hidden}
.jv-artplayer .art-subtitle{font-size:var(--jv-subtitle-size,30px)!important;bottom:var(--jv-subtitle-bottom,96px)!important;line-height:1.45!important;color:#fff!important;text-shadow:0 0 2px #000,0 0 3px #000,0 1px 2px #000,1px 0 1px #000,-1px 0 1px #000,0 1px 1px #000,0 -1px 1px #000;background:none!important;padding:0!important;border-radius:0!important}
.jv-artplayer .art-subtitle-line{background:none!important}
/* 停靠小窗只有 230px 高：字幕再按大字号/大位移会顶到画面中间，这里单独收一档 */
.jv-player.is-dock .jv-artplayer .art-subtitle{font-size:min(var(--jv-subtitle-size,30px),20px)!important;bottom:min(var(--jv-subtitle-bottom,96px),42px)!important}
.jv-player-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
.jv-player-sub{font-size:10.5px;color:#94a3b8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-pill{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#cbd5e1;font-size:11.5px;text-decoration:none;cursor:pointer}
.jv-pill:hover{background:rgba(255,255,255,.13);color:#fff}
.jv-pill.active{border-color:rgba(250,204,21,.5);color:#facc15}
.jv-pill:disabled{opacity:.45;cursor:default;background:rgba(255,255,255,.04)}
.jv-subtitle-input{display:none}
.jv-sub-settings{position:absolute;top:62px;right:14px;z-index:75;width:280px;max-width:calc(100% - 24px);padding:13px 14px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:rgba(14,11,10,.97);box-shadow:0 18px 48px rgba(0,0,0,.55);backdrop-filter:blur(8px);color:#e9e2d8}
.jv-sub-settings-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.jv-sub-settings-title{font-size:13px;font-weight:700}
.jv-sub-settings-row{display:flex;flex-direction:column;gap:5px;margin-top:11px}
.jv-sub-settings-label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:#cbd5e1}
.jv-sub-settings-label b{font-size:10.5px;font-weight:600;color:#facc15;font-variant-numeric:tabular-nums}
.jv-sub-settings-row input[type=range]{width:100%;height:16px;margin:0;accent-color:#fe628e;cursor:pointer}
.jv-sub-settings-preview{display:flex;align-items:center;justify-content:center;min-height:64px;max-height:110px;margin-top:11px;padding:8px 10px;border-radius:8px;background:#000;overflow:hidden}
.jv-sub-settings-preview span{display:-webkit-box;color:#fff;line-height:1.45;text-align:center;overflow:hidden;-webkit-line-clamp:2;-webkit-box-orient:vertical;text-shadow:0 0 2px #000,0 0 3px #000,0 1px 2px #000,1px 0 1px #000,-1px 0 1px #000,0 1px 1px #000,0 -1px 1px #000}
.jv-sub-settings-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:11px}
.jv-sub-settings-hint{flex:1;min-width:0;font-size:9.5px;line-height:1.45;color:#94a3b8}
.jv-sub-settings .jv-pill{height:26px;padding:0 9px;font-size:10.5px;flex-shrink:0}
.jv-sub-search{position:absolute;inset:0;z-index:80;display:flex;flex-direction:column;gap:10px;padding:14px 16px;background:rgba(8,6,5,.94);backdrop-filter:blur(5px)}
.jv-sub-search-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0}
.jv-sub-search-head b{font-size:14px}
.jv-sub-search-row{display:flex;gap:8px;flex-shrink:0}
.jv-sub-search-input{flex:1;min-width:0;height:34px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;padding:0 10px;font-size:12px;outline:none}
.jv-sub-search-input:focus{border-color:rgba(254,98,142,.65)}
.jv-sub-search-input::placeholder{color:#7d8590}
.jv-sub-search-hint{flex-shrink:0;font-size:10.5px;color:#94a3b8}
.jv-sub-search-error{flex-shrink:0;color:#fca5a5;font-size:12px}
.jv-sub-search-empty{display:flex;align-items:center;justify-content:center;gap:8px;padding:24px 12px;color:#94a3b8;font-size:12px}
.jv-sub-search-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:6px;padding-right:4px}
.jv-sub-result{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);color:#e9e2d8;border-radius:9px;padding:8px 10px;cursor:pointer;font:inherit}
.jv-sub-result:hover{border-color:rgba(254,98,142,.5);background:rgba(255,255,255,.09)}
.jv-sub-result.loading{opacity:.55;pointer-events:none}
.jv-sub-result-main{flex:1;min-width:0}
.jv-sub-result-title{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-sub-result-meta{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.jv-sub-result-action{flex-shrink:0;font-size:11px;color:#fe628e}
.jv-player-resume{position:absolute;left:14px;top:14px;z-index:5;padding:6px 10px;border-radius:7px;background:rgba(0,0,0,.66);color:#facc15;font-size:11px;pointer-events:none}
.jv-player-error{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:20px;background:rgba(8,6,5,.8)}
.jv-player-error h3{color:#ff8a80;margin:0 0 6px;font-size:15px}
.jv-player-error p{margin:0;color:#b8aca1;font-size:12px;max-width:420px;line-height:1.6}
.jv-player-loading{position:absolute;left:50%;top:50%;z-index:30;transform:translate(-50%,-50%);color:#b8aca1;font-size:12px;display:flex;flex-direction:column;align-items:center;gap:10px}
/* ===== 多画中画放大窗 ===== */
/* host 挂在 .art-video-player 内，原生全屏 / 网页全屏时窗口仍在全屏元素里。 */
.jv-pip-host{position:absolute;inset:0;z-index:30;pointer-events:none;overflow:hidden}
.jv-pip-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.jv-pip-window{position:absolute;display:flex;flex-direction:column;gap:4px;min-width:150px;min-height:96px;pointer-events:auto;touch-action:none}
.jv-pip-head{display:flex;align-items:center;gap:4px;height:28px;flex-shrink:0;padding:0 5px 0 8px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(12,9,8,.9);box-shadow:0 6px 18px rgba(0,0,0,.42);cursor:move;user-select:none;overflow:hidden}
.jv-pip-title{flex:1;min-width:0;font-size:10.5px;font-weight:600;color:#e9e2d8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.02em}
.jv-pip-zoom{display:flex;align-items:center;gap:3px;flex-shrink:0}
.jv-pip-zoom input{width:48px;height:14px;margin:0;accent-color:#fe628e;cursor:pointer}
.jv-pip-zoom span{width:25px;text-align:right;font-size:9.5px;color:#facc15;font-variant-numeric:tabular-nums}
.jv-pip-btn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;padding:0;border:0;border-radius:5px;background:transparent;color:#cbd5e1;cursor:pointer;transition:background .12s,color .12s}
.jv-pip-btn:hover{background:rgba(255,255,255,.14);color:#fff}
.jv-pip-btn.active{color:#fe628e}
.jv-pip-btn:disabled{opacity:.4;cursor:default}
.jv-pip-viewport{position:relative;flex:1;min-height:0;overflow:hidden;background:#000;border:1px solid rgba(255,255,255,.16);box-shadow:0 14px 40px rgba(0,0,0,.55)}
.jv-pip-window.shape-rect .jv-pip-viewport{border-radius:6px}
.jv-pip-window.shape-rounded .jv-pip-viewport{border-radius:20px}
.jv-pip-window.shape-circle .jv-pip-viewport{border-radius:50%}
.jv-pip-window.shape-portrait .jv-pip-viewport{border-radius:8px}
.jv-pip-window.can-pan .jv-pip-viewport{cursor:grab}
.jv-pip-window.is-panning .jv-pip-viewport{cursor:grabbing}
.jv-pip-canvas{display:block;width:100%;height:100%}
.jv-pip-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:8px;color:#94a3b8;font-size:10px;text-align:center;background:rgba(0,0,0,.5);pointer-events:none}
.jv-pip-resize{position:absolute;right:-4px;bottom:-4px;width:16px;height:16px;cursor:nwse-resize;opacity:0;transition:opacity .12s}
.jv-pip-resize:before{content:"";position:absolute;right:5px;bottom:5px;width:7px;height:7px;border-right:2px solid rgba(255,255,255,.72);border-bottom:2px solid rgba(255,255,255,.72)}
.jv-pip-window:hover .jv-pip-resize{opacity:1}
.jv-pip-window.shape-circle .jv-pip-title,.jv-pip-window.shape-portrait .jv-pip-title{display:none}
.jv-pip-window.shape-circle .jv-pip-zoom input,.jv-pip-window.shape-portrait .jv-pip-zoom input{width:32px}
.jv-pip-shape-menu{position:absolute;top:32px;right:4px;z-index:8;min-width:106px;padding:4px;display:flex;flex-direction:column;gap:2px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:rgba(16,12,10,.96);box-shadow:0 12px 30px rgba(0,0,0,.5)}
.jv-pip-shape-item{display:flex;align-items:center;gap:7px;height:26px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:#cbd5e1;font:inherit;font-size:11px;text-align:left;cursor:pointer}
.jv-pip-shape-item:hover{background:rgba(255,255,255,.12);color:#fff}
.jv-pip-shape-item.active{color:#fe628e;background:rgba(254,98,142,.12)}
.jv-pip-shape-dot{width:11px;height:9px;flex-shrink:0;border:1.5px solid currentColor;border-radius:1px}
.jv-pip-shape-dot.rounded{border-radius:4px}
.jv-pip-shape-dot.circle{width:9px;height:9px;border-radius:50%}
.jv-pip-shape-dot.portrait{width:7px;height:11px;border-radius:1.5px}
.jv-pip-select{position:absolute;inset:0;z-index:22;cursor:crosshair;background:rgba(0,0,0,.06);pointer-events:auto}
.jv-pip-select-box{position:absolute;border:1.5px solid #fe628e;border-radius:3px;background:rgba(254,98,142,.1);box-shadow:0 0 0 9999px rgba(0,0,0,.56);pointer-events:none}
.jv-pip-select-hint{position:absolute;left:50%;top:14px;z-index:2;transform:translateX(-50%);padding:6px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(10,7,6,.86);color:#f8d7e2;font-size:11.5px;white-space:nowrap;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.35)}
.jv-pip-select-size{position:absolute;padding:3px 7px;border-radius:5px;background:rgba(10,7,6,.82);color:#facc15;font-size:10px;font-variant-numeric:tabular-nums;pointer-events:none}
.jv-player.is-dock .jv-pip-layer{display:none}
.jv-spinner{width:26px;height:26px;border-radius:50%;border:2px solid rgba(255,255,255,.15);border-top-color:#f59e0b;animation:jv-spin .8s linear infinite}
@keyframes jv-spin{to{transform:rotate(360deg)}}
.jv-lightbox{position:absolute;inset:0;z-index:90;background:rgba(4,3,2,.92);display:flex;align-items:center;justify-content:center;padding:28px;cursor:zoom-out}
.jv-lightbox img{max-width:100%;max-height:100%;border-radius:8px;box-shadow:0 20px 60px rgba(0,0,0,.6)}
.jv-lightbox-close{position:absolute;right:18px;top:16px;width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.4);color:#fff;font-size:20px;cursor:pointer}
.jv-toast{position:absolute;left:50%;bottom:26px;transform:translateX(-50%);z-index:100;padding:9px 16px;border-radius:9px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);box-shadow:0 12px 34px rgba(0,0,0,.28);font-size:12.5px;color:var(--dsw-alias-label-primary);max-width:70%;animation:jv-toast-in .2s ease-out}
@keyframes jv-toast-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}
.jv-hot-review-list{display:flex;flex-direction:column;gap:10px;max-width:980px}
.jv-hot-review{display:flex;gap:14px;padding:12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);cursor:pointer;transition:border-color .15s,transform .15s}
.jv-hot-review:hover{border-color:color-mix(in srgb,var(--jv-accent) 45%,var(--dsw-alias-border-l1));transform:translateY(-1px)}
.jv-hot-cover{width:96px;flex-shrink:0;aspect-ratio:147/200;border-radius:8px;overflow:hidden;background:#160d0b}
.jv-hot-cover img{width:100%;height:100%;object-fit:cover;display:block}
.jv-hot-body{min-width:0;flex:1;display:flex;flex-direction:column;gap:5px}
.jv-hot-head{display:flex;align-items:center;gap:8px;min-width:0;font-size:11.5px}
.jv-hot-head b{color:var(--jv-accent);flex-shrink:0}
.jv-hot-head span{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-hot-content{font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap}
.jv-hot-foot{display:flex;align-items:center;gap:10px;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:auto}
.jv-hot-foot .jv-stars{margin-right:2px}
.jv-settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;max-width:900px}
.jv-setting-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px}
.jv-setting-card h3{margin:0 0 4px;font-size:13.5px}
.jv-setting-card p{margin:0 0 12px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.jv-kv{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed var(--dsw-alias-border-l1);font-size:11.5px}
.jv-kv:last-child{border-bottom:0}
.jv-kv span{color:var(--dsw-alias-label-secondary)}
.jv-kv b{font-weight:600}
.jv-setting-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}
.jv-account-form{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.jv-account-form input{height:32px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:0 10px;font-size:12px;outline:none}
.jv-account-form input:focus{border-color:var(--jv-accent)}
/* 图形验证码：图片可点击换一张，右侧一个刷新按钮 */
.jv-captcha-row{display:flex;align-items:center;gap:8px}
.jv-captcha-row input{flex:1;min-width:0}
.jv-captcha-img{height:32px;width:auto;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:#fff;cursor:pointer;flex-shrink:0}
.jv-captcha-fetch{height:32px;flex-shrink:0}
.jv-icon-btn{width:32px;height:32px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);cursor:pointer}
.jv-icon-btn:hover{color:var(--dsw-alias-label-primary);border-color:var(--jv-accent)}
.jv-icon-btn:disabled{opacity:.5;cursor:default}
.jv-account-note{font-size:10.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);margin-top:2px!important}
.jv-account-error{font-size:11px;color:var(--dsw-alias-state-error-primary);margin-top:2px!important}
.jv-account-ok{color:var(--dsw-alias-state-success-primary)}
@media (max-width:1080px){.jv-detail-body{grid-template-columns:1fr}.jv-detail-side{position:static}.jv-detail-poster{width:160px}}
@media (max-width:780px){.jv-rail{width:62px;padding:12px 6px}.jv-brand-text,.jv-nav-item span,.jv-adult{display:none}.jv-brand{justify-content:center;padding-bottom:12px}.jv-nav-item{justify-content:center;padding:0}.jv-topbar{padding:0 12px}.jv-page{padding:14px}.jv-grid,.jv-skeleton-grid{grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:10px}.jv-detail-hero-inner{flex-direction:column;align-items:flex-start}.jv-detail-title{font-size:20px}}

/* ===== 顶部导航 ===== */
.jv-root{display:flex;flex-direction:column}
.jv-header{min-height:62px;flex-shrink:0;display:flex;align-items:center;gap:16px;padding:8px 20px;border-bottom:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 78%,transparent);backdrop-filter:blur(14px);position:relative;z-index:12}
.jv-header .jv-brand{padding:0;flex-shrink:0}
.jv-header .jv-logo{width:36px;height:36px;border-radius:10px}
.jv-header .jv-brand-title{font-size:16px}
.jv-header .jv-brand-sub{margin-top:2px;font-size:10px}
.jv-header .jv-nav{display:flex;flex-direction:row;align-items:center;gap:2px;min-width:0;overflow-x:auto;scrollbar-width:none;flex:1}
.jv-header .jv-nav::-webkit-scrollbar{display:none}
.jv-header .jv-nav-item{width:auto;height:40px;padding:0 11px;white-space:nowrap;border-radius:8px;font-size:12.5px;gap:7px;justify-content:center}
.jv-header .jv-nav-item.active{background:linear-gradient(180deg,rgba(255,255,255,.01),var(--jv-accent-soft));box-shadow:inset 0 -2px 0 var(--jv-accent)}
.jv-header .jv-nav-item.active svg{color:var(--jv-accent);opacity:1}
.jv-header-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;margin-left:auto}
.jv-header .jv-topsearch{width:220px;flex:0 1 220px;max-width:none}
.jv-header .jv-topsearch input{height:32px;font-size:12px}
.jv-header .jv-adult{flex-shrink:0}
.jv-online-list{display:flex;flex-direction:column;gap:9px}
.jv-online-provider{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 10px;background:var(--dsw-alias-bg-layer-2)}
.jv-online-provider-head{display:flex;align-items:center;gap:7px;margin-bottom:5px;font-size:11px;font-weight:700;color:var(--dsw-alias-label-secondary)}
.jv-online-provider-head .jv-online-count{margin-left:auto;font-weight:500;color:var(--dsw-alias-label-secondary);opacity:.8;font-size:10px}
.jv-online-line{display:flex;align-items:center;gap:8px;padding:6px 7px;border-radius:7px;background:var(--dsw-alias-bg-layer-1);border:1px solid transparent;transition:border-color .15s}
.jv-online-line:hover{border-color:color-mix(in srgb,var(--jv-accent) 36%,var(--dsw-alias-border-l1))}
.jv-online-line-body{min-width:0;flex:1;display:flex;flex-direction:column;gap:1px}
.jv-online-line-name{font-size:11.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-online-line-meta{font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-online-line .jv-btn{height:28px;padding:0 10px;font-size:11px;flex-shrink:0}
.jv-online-line .jv-icon-btn{flex-shrink:0}
.jv-online-status{display:flex;align-items:center;gap:8px;padding:7px 2px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.jv-online-hint{font-size:10.5px;color:var(--dsw-alias-label-secondary);opacity:.78;margin:-3px 0 8px;line-height:1.5}
/* ===== 115 网盘 ===== */
.jv-drive-panel{border-color:color-mix(in srgb,var(--jv-accent) 30%,var(--dsw-alias-border-l1));background:linear-gradient(180deg,color-mix(in srgb,var(--jv-accent-soft) 45%,var(--dsw-alias-bg-layer-1)),var(--dsw-alias-bg-layer-1))}
.jv-drive-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.jv-drive-head h3{display:flex;align-items:center;gap:6px;margin:0;font-size:13px}
.jv-drive-account{margin-left:auto;display:flex;align-items:center;gap:6px}
.jv-drive-chip{display:inline-flex;align-items:center;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:999px;background:var(--jv-accent-soft);color:var(--jv-accent-strong);font-size:10px;font-weight:700}
.jv-drive-chip.muted{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.jv-drive-empty{display:flex;flex-direction:column;align-items:flex-start;gap:7px;padding:14px 12px;border:1px dashed var(--dsw-alias-border-l1);border-radius:9px;color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.55}
.jv-drive-empty b{color:var(--dsw-alias-label-primary);font-size:12.5px}
.jv-drive-file-list{display:flex;flex-direction:column;gap:6px}
.jv-drive-file{display:flex;align-items:center;gap:9px;padding:7px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.jv-drive-file:hover{border-color:color-mix(in srgb,var(--jv-accent) 36%,var(--dsw-alias-border-l1))}
.jv-drive-file.folder{cursor:pointer}
.jv-drive-file-ico{width:26px;height:26px;border-radius:7px;display:flex;align-items:center;justify-content:center;background:var(--jv-accent-soft);color:var(--jv-accent);flex-shrink:0}
.jv-drive-file-body{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.jv-drive-file-name{font-size:11.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-drive-file-meta{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jv-drive-file-actions{display:flex;align-items:center;gap:5px;flex-shrink:0}
.jv-drive-file-actions .jv-btn{height:27px;padding:0 9px;font-size:10.5px}
.jv-drive-file-actions .jv-icon-btn{width:27px;height:27px}
.jv-icon-btn.danger{color:var(--dsw-alias-state-error-primary)}
.jv-drive-manual-box{display:flex;gap:6px;margin:7px 0 0}
.jv-drive-manual-box input{flex:1;min-width:0;height:32px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:0 9px;font-size:11px;outline:none}
.jv-drive-manual-box input:focus{border-color:var(--jv-accent)}
.jv-drive-manual-box .jv-btn{height:32px;flex-shrink:0}
.jv-drive-task-mini{display:flex;flex-direction:column;gap:4px;margin-top:8px}
.jv-drive-task-mini-row{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--dsw-alias-label-secondary);padding:4px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2)}
.jv-drive-task-mini-name{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-drive-task-mini-pct{color:var(--jv-accent);font-weight:700}
.jv-drive-notice{font-size:10.5px;color:var(--jv-accent-strong);margin-top:7px}
.jv-drive-error{font-size:11px;color:var(--dsw-alias-state-error-primary);margin:8px 0;line-height:1.5}
.jv-drive-modal-mask{position:fixed;inset:0;z-index:120;background:rgba(8,5,10,.58);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;padding:20px}
.jv-drive-modal{width:min(420px,calc(100vw - 28px));border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);box-shadow:0 30px 90px rgba(0,0,0,.45);padding:16px}
.jv-drive-modal-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:12px}
.jv-drive-modal-head>div{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.jv-drive-modal-head b{font-size:15px}
.jv-drive-modal-head span{font-size:10.5px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.jv-drive-qr-wrap{display:flex;flex-direction:column;align-items:center;gap:9px;padding:8px 0 4px}
.jv-drive-qr-wrap img{width:196px;height:196px;border-radius:9px;background:#fff;padding:6px;object-fit:contain}
.jv-drive-qr-placeholder{width:196px;height:196px;border-radius:9px;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px}
.jv-drive-qr-status{display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.jv-drive-qr-status.scanned{color:var(--jv-accent-strong);font-weight:650}
.jv-drive-qr-state.success{display:flex;align-items:center;justify-content:center;gap:8px;padding:28px 0;color:var(--dsw-alias-state-success-primary);font-size:15px}
.jv-drive-modal-actions{display:flex;align-items:center;gap:7px;margin-top:12px;flex-wrap:wrap}
.jv-drive-manual{display:flex;flex-direction:column;gap:7px;margin-top:10px}
.jv-drive-manual textarea{width:100%;box-sizing:border-box;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:8px;font-size:11px;resize:vertical;outline:none}
.jv-drive-login-card{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:34px 20px}
.jv-drive-login-icon{width:64px;height:64px;border-radius:20px;display:flex;align-items:center;justify-content:center;background:var(--jv-accent-soft);color:var(--jv-accent)}
.jv-drive-login-card h2{margin:2px 0 0;font-size:19px}
.jv-drive-login-card p{max-width:440px;margin:0 0 5px;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary)}
.jv-drive-page .jv-page-head{align-items:flex-start}
.jv-drive-head-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.jv-drive-tabs{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 14px;border-bottom:1px solid var(--dsw-alias-border-l1);padding-bottom:8px}
.jv-drive-tab{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);padding:6px 11px;border-radius:7px;font-size:11.5px;cursor:pointer}
.jv-drive-tab:hover{background:var(--dsw-alias-bg-layer-2)}
.jv-drive-tab.active{background:var(--jv-accent-soft);color:var(--jv-accent-strong);border-color:color-mix(in srgb,var(--jv-accent) 22%,transparent);font-weight:700}
.jv-drive-overview{display:flex;flex-direction:column;gap:12px}
.jv-drive-space-meta{display:flex;gap:12px;flex-wrap:wrap;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin:6px 0 6px}
.jv-drive-space-meta span:last-child{margin-left:auto}
.jv-drive-space-bar{height:8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.jv-drive-space-bar span{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--jv-accent),#f5a623)}
.jv-drive-toolbar{display:flex;align-items:center;gap:7px;margin-bottom:10px;flex-wrap:wrap}
.jv-drive-toolbar .jv-input-wrap{max-width:420px;flex:1}
.jv-drive-toolbar-title{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-right:auto}
.jv-drive-task-list{display:flex;flex-direction:column;gap:7px}
.jv-drive-task{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2);padding:8px 10px}
.jv-drive-task-head{display:flex;align-items:center;gap:8px;font-size:11.5px}
.jv-drive-task-head b{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:650}
.jv-drive-task-head span{font-size:10px;color:var(--dsw-alias-label-secondary);flex-shrink:0}
.jv-drive-progress{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;margin:7px 0}
.jv-drive-progress span{display:block;height:100%;background:var(--jv-accent);border-radius:inherit}
.jv-drive-task-foot{display:flex;align-items:center;gap:9px;font-size:10px;color:var(--dsw-alias-label-secondary);flex-wrap:wrap}
.jv-drive-task-foot .error{color:var(--dsw-alias-state-error-primary)}
.jv-drive-task-foot .jv-btn{margin-left:auto;height:25px;font-size:10px;padding:0 8px}
.jv-drive-field{display:flex;flex-direction:column;gap:5px;margin:10px 0}
.jv-drive-field span{font-size:11px;color:var(--dsw-alias-label-secondary)}
.jv-drive-field input{height:32px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:0 9px;font-size:11px;outline:none}
.jv-drive-field input:focus{border-color:var(--jv-accent)}
.jv-drive-check{flex-direction:row;align-items:flex-start;gap:8px;margin:12px 0}
.jv-drive-check input{width:14px;height:14px;margin-top:2px;flex-shrink:0;padding:0;accent-color:var(--jv-accent)}
.jv-drive-check>div{display:flex;flex-direction:column;gap:3px;min-width:0}
.jv-drive-check b{font-size:11.5px;font-weight:500;color:var(--dsw-alias-label-primary)}
.jv-drive-check span{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.jv-drive-auto-chip{display:inline-block;flex-shrink:0;padding:2px 7px;border-radius:9px;background:var(--jv-accent-soft);color:var(--jv-accent-strong);font-size:10px;line-height:1.35;white-space:nowrap}
.jv-drive-auto-chip.done{background:rgba(0,168,67,.12);color:#00a843}
.jv-drive-auto-chip.failed{background:rgba(241,62,58,.12);color:#f13e3a}
.jv-drive-task-head .jv-drive-auto-chip{color:var(--jv-accent-strong);font-size:10px}
.jv-drive-task-head .jv-drive-auto-chip.done{color:#00a843}
.jv-drive-task-head .jv-drive-auto-chip.failed{color:#f13e3a}
.jv-magnet-actions .jv-btn{height:26px;padding:0 8px;font-size:10px;flex-shrink:0}
.jv-lightbox{position:fixed;inset:0;z-index:90;background:rgba(4,3,2,.93);display:flex;align-items:center;justify-content:center;padding:38px 74px;cursor:default}
.jv-lightbox-stage{max-width:100%;max-height:100%;display:flex;align-items:center;justify-content:center}
.jv-lightbox img{max-width:100%;max-height:calc(100vh - 100px);border-radius:8px;box-shadow:0 20px 60px rgba(0,0,0,.6);cursor:default;object-fit:contain}
/* 大图就位前先顶一张缩略图，轻微模糊提示「还在取清晰版」 */
.jv-lightbox-shot{transition:filter .18s,opacity .18s}
.jv-lightbox-shot.is-soft{filter:blur(2px);opacity:.9}
.jv-lightbox-close{position:absolute;right:18px;top:16px;width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.4);color:#fff;font-size:20px;cursor:pointer;z-index:2}
.jv-lightbox-nav{position:absolute;top:50%;transform:translateY(-50%);width:42px;height:58px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.42);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:2;transition:background .15s}
.jv-lightbox-nav:hover{background:rgba(0,0,0,.72)}
.jv-lightbox-nav.prev{left:16px}.jv-lightbox-nav.next{right:16px}
.jv-lightbox-counter{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);padding:4px 10px;border-radius:999px;background:rgba(0,0,0,.52);color:rgba(255,255,255,.82);font-size:11px;letter-spacing:.04em}
@media (max-width:1200px){.jv-header .jv-topsearch{display:none}.jv-header .jv-brand-sub{display:none}}
@media (max-width:900px){.jv-header .jv-nav-item{padding:0 7px;font-size:11px}}
@media (max-width:780px){.jv-header{min-height:0;flex-wrap:wrap;padding:8px 10px;gap:8px}.jv-header .jv-brand-text{display:block}.jv-header .jv-brand-title{font-size:15px}.jv-header .jv-brand-sub{display:none}.jv-header .jv-nav{order:3;width:100%;flex:none;gap:1px}.jv-header .jv-nav-item{height:34px;padding:0 7px;font-size:11px;flex:0 0 auto}.jv-header .jv-nav-item span{display:inline}.jv-header .jv-adult{display:none}.jv-header-actions{margin-left:auto}.jv-lightbox{padding:44px 14px 48px}.jv-lightbox-nav{width:34px;height:46px}.jv-lightbox-nav.prev{left:6px}.jv-lightbox-nav.next{right:6px}}

/* ===== 细节精修层（覆盖上面的旧规则，保持结构与数据不变） ===== */
.jv-root{
  --jv-accent:#C8374B;
  --jv-accent-hover:#AD2C3F;
  --jv-line:var(--dsw-alias-border-l1);
  --jv-line-strong:var(--dsw-alias-border-l2);
  --jv-ink:var(--dsw-alias-label-primary);
  --jv-dim:var(--dsw-alias-label-secondary);
  --jv-fill:color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
  background:var(--dsw-alias-bg-base);
  font-size:13px;
  -webkit-font-smoothing:antialiased;
}
body:not([data-ds-dark-theme]) .jv-content{background:color-mix(in srgb, var(--dsw-alias-label-primary) 3%, var(--dsw-alias-bg-base))}

/* 顶栏 */
.jv-header{min-height:56px;height:56px;padding:0 20px;gap:20px;background:var(--dsw-alias-bg-base);backdrop-filter:none;border-bottom:.5px solid var(--jv-line-strong)}
.jv-header .jv-logo{width:28px;height:28px;border-radius:6px;background:var(--dsw-alias-label-primary);box-shadow:none}
.jv-header .jv-logo svg path{fill:#fff}
.jv-header .jv-logo svg path:nth-child(3){fill:var(--jv-accent)}
.jv-brand-title{font-size:15px;font-weight:600;letter-spacing:0;background:none;-webkit-text-fill-color:currentColor;color:var(--jv-ink)}
.jv-header .jv-brand-sub{font-size:11px;margin-top:2px;color:var(--jv-dim)}
.jv-header .jv-nav{gap:2px}
.jv-header .jv-nav-item{height:32px;padding:0 10px;border-radius:6px;font-size:13px;gap:6px;color:var(--jv-dim);transition:background .12s,color .12s}
.jv-header .jv-nav-item:hover{background:var(--jv-fill);color:var(--jv-ink)}
.jv-header .jv-nav-item.active{background:var(--jv-fill);color:var(--jv-ink);font-weight:500;box-shadow:none}
.jv-header .jv-nav-item.active svg{color:var(--jv-ink);opacity:.9}
.jv-header .jv-nav-item svg{width:15px;height:15px;opacity:.8}
.jv-header .jv-topsearch input{height:32px;border-radius:6px;font-size:13px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);transition:border-color .12s,box-shadow .12s}
.jv-header .jv-topsearch input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 2px color-mix(in srgb, var(--jv-accent) 16%, transparent)}
.jv-status{padding:0;background:none;font-size:12px;color:var(--jv-dim);gap:6px}
.jv-status-dot{width:6px;height:6px;box-shadow:none}
/* 顶栏齿轮：设置是低频入口，用图标按钮占一个 28px 位，不再吃掉一级导航 */
.jv-header-actions .jv-icon-btn{width:28px;height:28px;border-radius:6px;color:var(--jv-dim);border:.5px solid transparent}
.jv-header-actions .jv-icon-btn:hover{background:var(--jv-fill);color:var(--jv-ink)}
.jv-header-actions .jv-icon-btn.is-on{background:var(--jv-fill);color:var(--jv-ink);border-color:var(--jv-line-strong)}
.jv-adult{height:20px;border-radius:4px;font-size:10.5px;font-weight:500;letter-spacing:.02em;border:.5px solid var(--jv-line-strong);color:var(--jv-dim)}

/* 页面 */
.jv-page{padding:20px 24px 40px;max-width:none}
.jv-page-head{margin-bottom:16px;align-items:center}
.jv-page-title{font-size:20px;font-weight:600;letter-spacing:-.01em}
.jv-page-sub{font-size:12px;margin-top:6px;color:var(--jv-dim)}
.jv-chips{gap:8px}
.jv-chip{height:28px;padding:0 12px;border-radius:6px;font-size:12px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);color:var(--jv-dim);transition:background .12s,color .12s,border-color .12s}
.jv-chip:hover{color:var(--jv-ink);border-color:var(--dsw-alias-border-l3)}
.jv-chip.active{background:var(--jv-fill);border-color:transparent;color:var(--jv-ink);font-weight:500;box-shadow:none}

/* 搜索筛选区：三行 chips（排序 / 筛选 / 分类），每行前面带一个小标签 */
.jv-search-filters{display:flex;flex-direction:column;gap:8px;margin:0 0 16px;padding:12px 14px;border:.5px solid var(--jv-line);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.jv-filter-row{display:flex;align-items:center;gap:10px;min-width:0}
.jv-filter-label{flex-shrink:0;width:34px;font-size:11.5px;color:var(--jv-dim)}
.jv-filter-row .jv-chips{flex-wrap:wrap;gap:6px}
.jv-filter-row .jv-chip{height:26px;padding:0 10px;font-size:11.5px}
/* 卡片上的评分：仅在按评分排序补拉后出现。flex-shrink:0 保证它不被 meta 行的
   overflow:hidden 截成「4.」——日期那一段可以先缩。 */
.jv-card-score{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;font-size:11.5px;color:var(--jv-dim);font-variant-numeric:tabular-nums}
.jv-card-score svg{color:#f5a623;flex-shrink:0}
/* 有评分时日期让位：压缩到省略号不如直接不显示，避免出现「20…」这种残字。
   日期本身在详情页仍完整可见。 */
.jv-card-meta:has(.jv-card-score) .jv-card-date{display:none}
@media (max-width:640px){.jv-filter-row{align-items:flex-start;flex-direction:column;gap:6px}.jv-filter-label{width:auto}}

/* 快捷入口：把一级目的地摆到首页，替掉原来只复述最新一条的大 banner。
   6 个卡片固定 3 列 = 两行整齐排满，不随宽度变成 4+2 那种残行。 */
.jv-shortcuts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:8px}
.jv-shortcut{display:flex;align-items:center;gap:10px;padding:12px 14px;border:.5px solid var(--jv-line);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);cursor:pointer;text-align:left;transition:background .12s,border-color .12s}
.jv-shortcut:hover{background:var(--jv-fill);border-color:var(--dsw-alias-border-l3)}
.jv-shortcut-icon{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;flex-shrink:0;border-radius:8px;background:var(--jv-fill);color:var(--jv-accent)}
.jv-shortcut-body{display:flex;flex-direction:column;gap:2px;min-width:0}
.jv-shortcut-body b{font-size:13px;font-weight:600;line-height:1.3}
.jv-shortcut-body span{font-size:11px;line-height:1.4;color:var(--jv-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (max-width:900px){.jv-shortcuts{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:520px){.jv-shortcuts{grid-template-columns:1fr}}

/* 区块标题 */
.jv-section{margin:28px 0 12px}
.jv-section h2{font-size:14px;font-weight:600;gap:0;color:var(--jv-ink)}
.jv-section h2:before{display:none}
.jv-section .jv-more{font-size:12px;color:var(--jv-dim)}
.jv-section .jv-more:hover{color:var(--jv-ink)}

/* 卡片 */
.jv-grid{grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:20px 16px}
.jv-card{border:.5px solid var(--jv-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1);transition:border-color .15s,box-shadow .15s}
.jv-card:hover{transform:none;border-color:var(--dsw-alias-border-l3);box-shadow:0 2px 10px rgba(0,0,0,.06)}
.jv-card:hover .jv-cover img{transform:none}
.jv-card:hover .jv-fav-btn{opacity:1}
.jv-card .jv-cover{aspect-ratio:2/3;background:var(--jv-fill)}
.jv-card .jv-cover img{object-position:center 20%}
.jv-cover-shade{background:linear-gradient(0deg,rgba(0,0,0,.45),transparent 38%)}
.jv-card-body{padding:10px 12px 12px;gap:6px}
.jv-card-title{font-size:13px;font-weight:500;line-height:1.5;min-height:39px;color:var(--jv-ink)}
.jv-card-meta{font-size:12px;gap:6px;color:var(--jv-dim)}
.jv-card-meta .jv-push{margin-left:auto;color:var(--jv-dim);font-weight:400}
.jv-badge{font-size:10.5px;font-weight:500;line-height:1.4;letter-spacing:.02em;padding:2px 6px;border-radius:4px;backdrop-filter:none;border:0}
.jv-badge.code{left:8px;top:8px;background:rgba(0,0,0,.6);color:#fff}
.jv-badge.cn{display:none}
.jv-badge.hot{display:none}
.jv-fav-btn{opacity:.9;right:8px;bottom:8px;width:28px;height:28px;background:rgba(0,0,0,.42);color:#fff;backdrop-filter:none;transition:background .12s,color .12s,opacity .12s}
.jv-fav-btn:hover{background:rgba(0,0,0,.66)}
.jv-fav-btn.active{opacity:1;background:#fff;color:var(--jv-accent)}
.jv-tag-cn{display:inline-flex;align-items:center;height:16px;padding:0 4px;border-radius:3px;font-size:10.5px;color:var(--jv-dim);background:var(--jv-fill)}

/* 排行行 */
.jv-rank-row{border:.5px solid var(--jv-line);border-radius:8px;padding:8px 12px;transition:background .12s,border-color .12s}
.jv-rank-row:hover{transform:none;border-color:var(--dsw-alias-border-l3);background:var(--jv-fill)}
.jv-rank-no{width:20px;font-size:13px;font-weight:600;color:var(--jv-dim);font-variant-numeric:tabular-nums}
.jv-rank-no.top1,.jv-rank-no.top2,.jv-rank-no.top3{color:var(--jv-ink)}
.jv-rank-thumb{width:78px;border-radius:6px;aspect-ratio:16/9}
.jv-rank-title{font-size:13px;font-weight:500;color:var(--jv-ink)}
.jv-rank-meta{font-size:12px;gap:8px;color:var(--jv-dim)}

/* 按钮与焦点 */
.jv-btn{height:32px;padding:0 14px;border-radius:6px;font-size:13px;font-weight:500;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);transition:background .12s,border-color .12s}
.jv-btn:hover{background:var(--jv-fill);border-color:var(--dsw-alias-border-l3)}
.jv-btn.primary{background:var(--jv-accent);border-color:var(--jv-accent);color:#fff;box-shadow:none;font-weight:500}
.jv-btn.primary:hover{background:var(--jv-accent-hover);border-color:var(--jv-accent-hover);filter:none}
.jv-btn.ghost{background:transparent;color:var(--jv-ink);border-color:var(--jv-line-strong)}
.jv-btn.ghost:hover{background:var(--jv-fill)}
.jv-root :where(button,a,input,[tabindex]):focus-visible{outline:2px solid var(--jv-accent);outline-offset:2px}

@media (max-width:1100px){.jv-header .jv-nav-item{padding:0 8px;font-size:12px}}
@media (max-width:780px){
  .jv-header{height:auto;min-height:0;padding:8px 12px;gap:10px}
  .jv-page{padding:14px 14px 32px}
}
@media (prefers-reduced-motion: reduce){.jv-root *{transition:none !important;animation:none !important}}
@media (prefers-reduced-motion: reduce){.jv-player-layer *{transition:none !important;animation:none !important}}

/* 详情页：与首页同一套浅色表面，去掉紫褐色遮罩 */
.jv-detail-hero{background:var(--dsw-alias-bg-base);border-bottom:.5px solid var(--jv-line-strong)}
.jv-detail-bg{opacity:.05;filter:blur(36px) saturate(.7)}
.jv-detail-mask{background:linear-gradient(0deg,var(--dsw-alias-bg-base),transparent 60%)}
.jv-detail-poster{box-shadow:0 6px 24px rgba(0,0,0,.14);border:.5px solid var(--jv-line-strong);border-radius:10px}
@media (min-width:1081px){.jv-detail-hero .jv-detail-poster{width:260px}}
.jv-detail-info{color:var(--jv-ink)}
.jv-detail-code{color:var(--jv-accent);background:var(--jv-fill);border:0;font-weight:600;letter-spacing:.04em;padding:2px 7px;border-radius:4px}
.jv-detail-title{font-size:24px;font-weight:600;letter-spacing:-.01em;color:var(--jv-ink)}
.jv-detail-origin{color:var(--jv-dim)}
.jv-detail-stats{color:var(--jv-dim)}
.jv-stat b{color:var(--jv-ink);font-size:16px;font-weight:600}
.jv-stat span{color:var(--jv-dim)}
.jv-detail-topbar{height:48px;background:var(--dsw-alias-bg-base);backdrop-filter:none;border-bottom:.5px solid var(--jv-line)}
.jv-detail-topbar .jv-back{height:28px;border-radius:6px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);font-size:12px}
.jv-detail-topbar .jv-back:hover{background:var(--jv-fill)}
.jv-panel{border:.5px solid var(--jv-line);border-radius:8px}
.jv-panel h3{font-size:13px;font-weight:600}
.jv-panel h3:before{display:none}
.jv-tag{border-radius:4px;font-size:11.5px}
.jv-magnet-row{border-radius:6px}
.jv-magnet-icon{background:var(--jv-fill);color:var(--jv-dim)}
.jv-actor-fallback{background:var(--jv-fill);color:var(--jv-dim)}
.jv-review{border-radius:6px}
.jv-cover-fallback{color:var(--jv-dim);background:var(--jv-fill)}
.jv-cover-fallback strong{color:var(--jv-dim)}
.jv-empty-icon{border-radius:10px}
.jv-hot-review{border-radius:8px;border:.5px solid var(--jv-line)}
.jv-hot-review:hover{transform:none;border-color:var(--dsw-alias-border-l3)}
.jv-setting-card{border-radius:8px;border:.5px solid var(--jv-line)}
.jv-drive-panel{border-color:var(--jv-line);background:var(--dsw-alias-bg-layer-1)}
.jv-drive-chip{background:var(--jv-fill);color:var(--jv-dim);font-weight:500}
.jv-drive-file{border-radius:6px;border:.5px solid var(--jv-line)}
.jv-gallery button{border-radius:6px}

/* ===== 详情页：操作区 / 播放源 / 弹层可访问性 ===== */
.jv-overlay[role="dialog"]{outline:none}
.jv-detail-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.jv-btn.is-on{color:var(--jv-accent);border-color:color-mix(in srgb,var(--jv-accent) 38%,var(--jv-line-strong));background:color-mix(in srgb,var(--jv-accent) 8%,transparent)}
.jv-btn.plain{background:transparent;border-color:transparent;color:var(--jv-dim);padding:0 10px}
.jv-btn.plain:hover{background:var(--jv-fill);color:var(--jv-ink);border-color:transparent}
.jv-detail-block{margin-top:22px}
.jv-detail-block:first-child{margin-top:0}
.jv-detail-anchor{scroll-margin-top:60px}
.jv-resume-chip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:4px;background:var(--jv-fill);color:var(--jv-dim);font-size:11.5px}
.jv-detail-nav{display:flex;gap:6px;margin-left:auto;flex-wrap:wrap}
.jv-detail-nav button{height:26px;padding:0 9px;border-radius:5px;border:.5px solid transparent;background:transparent;color:var(--jv-dim);font-size:12px;cursor:pointer}
.jv-detail-nav button:hover{background:var(--jv-fill);color:var(--jv-ink)}

/* ===== 115 页：分段控件 / 概览 / 列表 / 弹窗 ===== */
.jv-drive-tabs{display:inline-flex;gap:2px;padding:3px;border:.5px solid var(--jv-line-strong);border-radius:8px;background:var(--dsw-alias-bg-layer-1);margin:0 0 16px;border-bottom:.5px solid var(--jv-line-strong)}
.jv-drive-tab{height:30px;padding:0 12px;border-radius:6px;font-size:12.5px;color:var(--jv-dim);display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;transition:background .12s,color .12s}
.jv-drive-tab:hover{background:var(--jv-fill);color:var(--jv-ink)}
.jv-drive-tab.active{background:var(--jv-fill);color:var(--jv-ink);font-weight:500;box-shadow:none;border:0}
.jv-drive-tab-count{font-size:11px;color:var(--jv-dim);font-variant-numeric:tabular-nums}
.jv-drive-tab.active .jv-drive-tab-count{color:var(--jv-ink)}
.jv-drive-summary{padding:18px}
.jv-drive-summary-top{display:flex;align-items:center;gap:12px}
.jv-drive-avatar{width:40px;height:40px;border-radius:50%;background:var(--jv-fill);color:var(--jv-ink);display:grid;place-items:center;font-size:15px;font-weight:600;flex-shrink:0}
.jv-drive-summary-id{min-width:0;flex:1;display:flex;flex-direction:column;gap:3px}
.jv-drive-summary-id b{font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-drive-summary-id span{font-size:12px;color:var(--jv-dim)}
.jv-drive-space-bar{height:4px;border-radius:999px;background:var(--jv-fill);overflow:hidden;margin:14px 0 10px}
.jv-drive-space-bar span{display:block;height:100%;border-radius:inherit;background:var(--jv-accent)}
.jv-drive-summary-stats{display:flex;gap:28px;flex-wrap:wrap}
.jv-drive-summary-stats div{display:flex;flex-direction:column;gap:2px}
.jv-drive-summary-stats b{font-size:15px;font-weight:600;font-variant-numeric:tabular-nums}
.jv-drive-summary-stats span{font-size:11.5px;color:var(--jv-dim)}
.jv-drive-file{padding:9px 12px;border:.5px solid var(--jv-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.jv-drive-file:hover{border-color:var(--dsw-alias-border-l3);background:var(--jv-fill)}
.jv-drive-file-ico{width:28px;height:28px;border-radius:6px;background:var(--jv-fill);color:var(--jv-dim)}
.jv-drive-file-name{font-size:13px;font-weight:500}
.jv-drive-file-meta{font-size:12px;gap:8px}
.jv-drive-file-actions .jv-btn{height:28px;padding:0 10px;font-size:12px}
.jv-drive-file-actions .jv-icon-btn{width:28px;height:28px}
.jv-drive-task{padding:12px 14px;border:.5px solid var(--jv-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.jv-drive-task-head b{font-weight:500;font-size:12.5px}
.jv-drive-progress{height:4px;background:var(--jv-fill);margin:9px 0 7px}
.jv-drive-progress span{background:var(--jv-accent)}
.jv-drive-task-foot{font-size:11.5px;gap:10px}
.jv-drive-toolbar{gap:8px;margin-bottom:12px}
.jv-drive-toolbar-title{font-size:12.5px}
.jv-drive-empty{padding:26px 16px;align-items:center;text-align:center;border:0;border-radius:8px;background:var(--jv-fill);font-size:12.5px;gap:6px;color:var(--jv-dim)}
.jv-drive-empty b{font-size:13px;font-weight:600;color:var(--jv-ink)}
.jv-drive-skeleton{display:flex;flex-direction:column;gap:8px}
.jv-drive-skeleton i{display:block;height:54px;border-radius:8px;background:linear-gradient(100deg,var(--jv-fill) 30%,var(--dsw-alias-bg-layer-2) 50%,var(--jv-fill) 70%);background-size:200% 100%;animation:jv-shimmer 1.5s infinite}
.jv-dialog-mask{position:fixed;inset:0;z-index:130;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;padding:24px;animation:jv-fade .12s ease-out}
.jv-dialog{width:min(400px,100%);border-radius:12px;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--jv-line-strong);box-shadow:0 20px 60px rgba(0,0,0,.24);padding:22px 22px 18px;display:flex;flex-direction:column;gap:6px}
.jv-dialog h2{margin:0;font-size:16px;font-weight:600;color:var(--jv-ink)}
.jv-dialog p{margin:0;font-size:13px;line-height:1.6;color:var(--jv-dim)}
.jv-dialog input{margin-top:8px;height:34px;border-radius:6px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);padding:0 10px;font-size:13px;outline:none}
.jv-dialog input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--jv-accent) 16%,transparent)}
.jv-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.jv-btn.danger{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:#fff}
.jv-btn.danger:hover{filter:brightness(.95);background:var(--dsw-alias-state-error-primary)}

/* ===== 详情页 / 115 页：布局与交互修订 ===== */

/* 顶部区块：封面 + 标题 + 剧照，其余信息进侧栏 */
.jv-detail-hero{padding:20px 26px 18px}
.jv-detail-hero-inner{align-items:flex-start}
.jv-detail-info{padding-bottom:0}
.jv-detail-shots{position:relative;max-width:1280px;margin:16px auto 0}
.jv-shots-strip{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;padding-bottom:2px;scrollbar-width:thin;overscroll-behavior-x:contain;scroll-snap-type:x proximity}
.jv-shots-strip::-webkit-scrollbar{height:5px}
.jv-shots-strip::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:999px}
.jv-shot{flex:0 0 116px;position:relative;padding:0;border:0;border-radius:6px;overflow:hidden;background:var(--jv-fill);cursor:zoom-in;aspect-ratio:16/9;scroll-snap-align:start}
.jv-shot img{width:100%;height:100%;object-fit:cover;display:block;transition:opacity .15s}
.jv-shot:hover img{opacity:.85}

/* 侧栏基本信息 */
.jv-kv-wrap{text-align:right;font-weight:500;line-height:1.6;word-break:break-word}
.jv-side-tags{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding-top:10px;border-top:.5px solid var(--jv-line)}
.jv-side-tags-label{font-size:11.5px;color:var(--jv-dim)}
.jv-side-tags .jv-tag{height:22px;padding:0 8px;font-size:11px;background:var(--jv-fill)}

/* 在线播放：所有源压成一行 */
.jv-online-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px}
.jv-online-group{display:inline-flex;align-items:center;gap:6px;min-width:0}
.jv-online-provider-name{flex-shrink:0;font-size:11.5px;color:var(--jv-dim)}
.jv-online-group-chips{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.jv-online-chip{display:inline-flex;align-items:center;gap:6px;height:28px;max-width:240px;padding:0 10px;border:.5px solid var(--jv-line-strong);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);font-size:12px;cursor:pointer;transition:border-color .12s,background .12s}
.jv-online-chip:hover{border-color:var(--jv-accent);background:var(--jv-fill)}
.jv-online-chip:disabled{opacity:.55;cursor:default}
.jv-online-chip svg{flex-shrink:0;opacity:.7}
.jv-online-chip-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-online-chip.is-muted{color:var(--jv-dim);border-style:dashed}

/* 115 面板：精简 + 整行可点 */
.jv-drive-panel{padding:14px 16px 15px}
.jv-drive-head h3{font-size:13.5px;font-weight:600}
.jv-drive-file{cursor:pointer;transition:border-color .12s,background .12s}
.jv-drive-file.is-playing{border-color:var(--jv-accent);background:var(--jv-fill)}
.jv-drive-file.is-recent{background:var(--jv-fill)}
.jv-drive-file.is-busy{opacity:.72;cursor:progress}
.jv-drive-file-chev{display:inline-flex;flex-shrink:0;color:var(--jv-dim);opacity:.55}
.jv-drive-file:hover .jv-drive-file-chev{opacity:1;color:var(--jv-ink)}
.jv-drive-file-actions .jv-icon-btn{opacity:0;transition:opacity .12s}
.jv-drive-file:hover .jv-drive-file-actions .jv-icon-btn,.jv-drive-file:focus-within .jv-drive-file-actions .jv-icon-btn{opacity:1}
.jv-drive-manual-toggle{display:flex;align-items:center;gap:8px;margin-top:10px}
.jv-drive-manual-form{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding-top:10px;border-top:.5px solid var(--jv-line)}
.jv-drive-manual-form .jv-online-hint{margin:0}
.jv-drive-manual-row{display:flex;gap:6px}
.jv-drive-manual-row input{flex:1;min-width:0;height:32px;border-radius:6px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);padding:0 10px;font-size:12.5px;outline:none}
.jv-drive-manual-row input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--jv-accent) 16%,transparent)}
.jv-drive-active{display:flex;flex-direction:column;gap:6px;margin-top:10px}
.jv-drive-active-head{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--jv-dim)}
.jv-drive-active-row{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--jv-dim)}
.jv-drive-active-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-drive-active-bar{flex:0 0 90px;height:4px;border-radius:999px;background:var(--jv-fill);overflow:hidden}
.jv-drive-active-bar span{display:block;height:100%;background:var(--jv-accent);border-radius:inherit}
.jv-drive-active-pct{color:var(--jv-ink);font-variant-numeric:tabular-nums}

/* 115 页：面包屑 + 整行交互 */
.jv-drive-crumbs{display:flex;align-items:center;gap:1px;flex:1;min-width:0;flex-wrap:wrap}
.jv-drive-crumb{height:26px;max-width:220px;padding:0 7px;border:0;border-radius:5px;background:transparent;color:var(--jv-dim);font-size:12.5px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-drive-crumb:hover{background:var(--jv-fill);color:var(--jv-ink)}
.jv-drive-crumb[aria-current="page"]{color:var(--jv-ink);font-weight:500;cursor:default}
.jv-drive-crumb-sep{flex-shrink:0;color:var(--jv-dim);opacity:.45;font-size:11px}
.jv-drive-toolbar .jv-input-wrap{max-width:260px}

/* 播放器：上一集 / 下一集 */
.jv-player-nav{display:inline-flex;align-items:center;gap:4px;flex-shrink:0}

/* 115 工具栏搜索框：此前没有样式，原生输入框与图标是错位的 */
.jv-drive-toolbar .jv-input-wrap{position:relative;display:flex;align-items:center}
.jv-drive-toolbar .jv-input-wrap>svg{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--jv-dim);pointer-events:none}
.jv-drive-toolbar .jv-input-wrap input{width:100%;height:32px;padding:0 30px 0 32px;border-radius:6px;border:.5px solid var(--jv-line-strong);background:var(--dsw-alias-bg-layer-1);color:var(--jv-ink);font-size:12.5px;outline:none;transition:border-color .12s,box-shadow .12s}
.jv-drive-toolbar .jv-input-wrap input:focus{border-color:var(--jv-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--jv-accent) 16%,transparent)}
.jv-drive-toolbar .jv-input-wrap .jv-icon-btn{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:26px;height:26px}

@media (max-width:1080px){.jv-shot{flex-basis:96px}}
@media (max-width:780px){.jv-detail-hero{padding:16px 14px 14px}.jv-shot{flex-basis:96px}}
`

    // ===== 工具 =====

    function makeT(locale) {
      return function t(key, vars) {
        let lang = 'zh'
        try {
          const snapshot = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : null
          if (snapshot && typeof snapshot.active === 'string') lang = snapshot.active.toLowerCase()
        } catch {
          /* ignore */
        }
        const dict = lang.indexOf('zh') === 0 ? DICT.zh : DICT.en
        let value = dict[key] ?? DICT.zh[key] ?? key
        if (vars && typeof vars === 'object') {
          Object.keys(vars).forEach((name) => {
            value = value.split('{' + name + '}').join(String(vars[name]))
          })
        }
        return value
      }
    }

    function api(path, options) {
      const opts = options || {}
      return fetch(API + path, {
        cache: 'no-store',
        headers: Object.assign({}, opts.body ? { 'content-type': 'application/json' } : {}, opts.headers || {}),
        ...opts,
      }).then(async (res) => {
        let payload = null
        try {
          payload = await res.json()
        } catch {
          /* ignore */
        }
        if (!res.ok || !payload || payload.ok !== true) {
          throw new Error((payload && payload.error) || 'HTTP ' + res.status)
        }
        return payload.data
      })
    }

    function imageUrl(url) {
      if (!url) return ''
      return IMAGE + '?url=' + encodeURIComponent(url)
    }

    // DSH Desktop renders the app under dsh-app://app/. HTML media elements
    // cannot play that custom scheme, so media URLs must use the real HTTP
    // stream origin supplied by the desktop transport.
    function mediaBaseUrl() {
      try {
        const transport = window.__DSH_TRANSPORT__
        return transport && typeof transport.streamBaseUrl === 'string' ? transport.streamBaseUrl : ''
      } catch {
        return ''
      }
    }

    function absoluteMediaUrl(url) {
      if (!url) return ''
      if (/^https?:\/\//i.test(url) || /^blob:|^data:/i.test(url)) return url
      const base = mediaBaseUrl()
      if (!base) return url
      try {
        return new URL(url, base).toString()
      } catch {
        return url
      }
    }

    function streamUrl(url) {
      if (!url) return ''
      return absoluteMediaUrl(STREAM + '?url=' + encodeURIComponent(url))
    }

    function formatDuration(minutes) {
      const total = Math.max(0, Math.round(Number(minutes) || 0))
      if (!total) return ''
      const hours = Math.floor(total / 60)
      const mins = total % 60
      return hours > 0 ? hours + ' 小时 ' + mins + ' 分' : mins + ' 分钟'
    }

    function formatDate(value) {
      if (!value) return ''
      const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/)
      if (match) return match[1] + '.' + match[2] + '.' + match[3]
      return String(value)
    }

    // 时间戳 → 「2026.12.11 19:30」。封面墙显示「上次扫描时间」用。
    function formatDateTime(value) {
      const ms = Number(value) || 0
      if (!ms) return ''
      const d = new Date(ms)
      const pad = (n) => String(n).padStart(2, '0')
      return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate())
        + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    }

    function formatSizeMB(size) {
      const value = Number(size) || 0
      if (value >= 1024) return (value / 1024).toFixed(2) + ' GB'
      return Math.round(value) + ' MB'
    }

    function formatBytes(size) {
      const value = Number(size) || 0
      if (!value) return '—'
      if (value >= 1024 ** 4) return (value / 1024 ** 4).toFixed(2) + ' TB'
      if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(2) + ' GB'
      if (value >= 1024 ** 2) return (value / 1024 ** 2).toFixed(1) + ' MB'
      return Math.round(value / 1024) + ' KB'
    }

    function driveTaskLabel(task, t) {
      const status = Number(task?.status)
      if (status === 2) return t('drive115TaskDone')
      if (status === -1) return t('drive115TaskFailed')
      if (status === 1) return t('drive115TaskRunning')
      return t('drive115TaskWaiting')
    }

    function autoSubtitleLabel(job, t) {
      if (!job) return ''
      if (job.status === 'done') return t('drive115AutoSubtitleDone')
      if (job.status === 'processing') return t('drive115AutoSubtitleProcessing')
      if (job.status === 'skipped') return t('drive115AutoSubtitleSkipped')
      if (job.status === 'failed') return t('drive115AutoSubtitleFailed')
      if (job.status === 'cancelled') return t('drive115AutoSubtitleCancelled')
      return t('drive115AutoSubtitleWaiting')
    }

    // JavDB 的 thumb_url 是竖版小封面，cover_url 是横向 DVD 封套；
    // 竖版卡片必须用 thumb，否则会把横向封套裁成中间一条。
    function moviePoster(movie) {
      return (movie && (movie.thumb || movie.cover)) || ''
    }

    function movieBackdrop(movie) {
      return (movie && (movie.cover || movie.thumb)) || ''
    }

    function safeStorageGet(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key)
        if (!raw) return fallback
        return JSON.parse(raw)
      } catch {
        return fallback
      }
    }

    function safeStorageSet(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
        return true
      } catch {
        return false
      }
    }

    function safeStorageArray(key) {
      const value = safeStorageGet(key, [])
      if (!Array.isArray(value)) return []
      return value.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id)
    }

    function safeStorageStringArray(key) {
      const value = safeStorageGet(key, [])
      if (!Array.isArray(value)) return []
      return value.filter((item) => typeof item === 'string' && item.trim()).slice(0, 50)
    }

    // ===== 在线播放源偏好 =====
    // MissAV 的自动检测默认关闭：它要起本机 Chrome 过 Cloudflare（5–7 秒 / 每部片子
    // 一个隐藏窗口），代价太高，所以默认只保留「检测播放源」按钮，由用户主动触发。
    // 想在详情页自动探测 MissAV 的用户可以在设置页把它打开。
    const MISSAV_AUTO_KEY = 'dsh-jav:missav-auto-detect:v1'

    function readMissavAutoDetect() {
      return safeStorageGet(MISSAV_AUTO_KEY, false) === true
    }

    function writeMissavAutoDetect(value) {
      return safeStorageSet(MISSAV_AUTO_KEY, value === true)
    }

    // ===== 播放进度 / 字幕持久化 =====
    const PROGRESS_STORE_KEY = 'dsh-jav:media-progress:v1'
    const SUBTITLE_STORE_KEY = 'dsh-jav:media-subtitles:v1'
    const MAX_PROGRESS_ENTRIES = 500
    const MAX_SUBTITLE_CHARS = 2.5 * 1024 * 1024

    function readMediaStore(key) {
      const value = safeStorageGet(key, {})
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }

    function writeMediaStore(key, value) {
      return safeStorageSet(key, value)
    }

    function getMediaProgress(key) {
      if (!key) return null
      const record = readMediaStore(PROGRESS_STORE_KEY)[key]
      if (!record || typeof record !== 'object') return null
      const time = Number(record.time)
      const duration = Number(record.duration)
      if (!Number.isFinite(time) || !Number.isFinite(duration) || time <= 0 || duration <= 0) return null
      return { time, duration, updatedAt: Number(record.updatedAt) || 0 }
    }

    function saveMediaProgress(key, time, duration) {
      if (!key) return
      const t = Number(time)
      const d = Number(duration)
      if (!Number.isFinite(t) || !Number.isFinite(d) || t <= 0 || d <= 0 || d > 24 * 60 * 60) return
      const store = readMediaStore(PROGRESS_STORE_KEY)
      store[key] = { time: Math.floor(t), duration: Math.floor(d), updatedAt: Date.now() }
      const entries = Object.entries(store)
        .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
        .slice(0, MAX_PROGRESS_ENTRIES)
      writeMediaStore(PROGRESS_STORE_KEY, Object.fromEntries(entries))
    }

    function clearMediaProgress(key) {
      if (!key) return
      const store = readMediaStore(PROGRESS_STORE_KEY)
      if (!(key in store)) return
      delete store[key]
      writeMediaStore(PROGRESS_STORE_KEY, store)
    }

    // ===== 字幕外观（全局偏好，不按影片区分） =====
    // 字幕默认位置/字号由 CSS 变量控制；这里只存两个用户可调项。
    const SUBTITLE_STYLE_KEY = 'dsh-jav:subtitle-style:v1'
    const SUBTITLE_FONT_RANGE = [16, 48]
    const SUBTITLE_BOTTOM_RANGE = [24, 240]
    const SUBTITLE_STYLE_DEFAULT = { fontSize: 30, bottom: 96 }

    function clampSubtitleStyle(value) {
      const input = value && typeof value === 'object' ? value : {}
      const fontSize = Number(input.fontSize)
      const bottom = Number(input.bottom)
      return {
        fontSize: Number.isFinite(fontSize)
          ? Math.round(Math.min(SUBTITLE_FONT_RANGE[1], Math.max(SUBTITLE_FONT_RANGE[0], fontSize)))
          : SUBTITLE_STYLE_DEFAULT.fontSize,
        bottom: Number.isFinite(bottom)
          ? Math.round(Math.min(SUBTITLE_BOTTOM_RANGE[1], Math.max(SUBTITLE_BOTTOM_RANGE[0], bottom)))
          : SUBTITLE_STYLE_DEFAULT.bottom,
      }
    }

    function readSubtitleStyle() {
      return clampSubtitleStyle(safeStorageGet(SUBTITLE_STYLE_KEY, SUBTITLE_STYLE_DEFAULT))
    }

    function writeSubtitleStyle(value) {
      return safeStorageSet(SUBTITLE_STYLE_KEY, clampSubtitleStyle(value))
    }

    function getMediaSubtitle(key) {
      if (!key) return null
      const record = readMediaStore(SUBTITLE_STORE_KEY)[key]
      if (!record || typeof record !== 'object' || typeof record.text !== 'string' || !record.text) return null
      return {
        text: record.text,
        name: typeof record.name === 'string' && record.name ? record.name : 'subtitle.srt',
        source: typeof record.source === 'string' ? record.source : '',
        savedAt: Number(record.savedAt) || 0,
      }
    }

    function saveMediaSubtitle(key, text, name, source) {
      if (!key || typeof text !== 'string' || !text.trim()) return false
      if (text.length > MAX_SUBTITLE_CHARS) return false
      const store = readMediaStore(SUBTITLE_STORE_KEY)
      store[key] = {
        text,
        name: typeof name === 'string' && name ? name : 'subtitle.srt',
        source: typeof source === 'string' ? source : '',
        savedAt: Date.now(),
      }
      // 字幕全文可能较大，按总字符数淘汰最旧的记录，避免 localStorage 配额爆炸。
      const prune = () => {
        const entries = Object.entries(store).sort((a, b) => (Number(a[1]?.savedAt) || 0) - (Number(b[1]?.savedAt) || 0))
        let total = entries.reduce((sum, [, value]) => sum + (typeof value?.text === 'string' ? value.text.length : 0), 0)
        while (entries.length && total > MAX_SUBTITLE_CHARS) {
          const [oldKey, oldValue] = entries.shift()
          total -= typeof oldValue?.text === 'string' ? oldValue.text.length : 0
          delete store[oldKey]
        }
      }
      prune()
      let ok = writeMediaStore(SUBTITLE_STORE_KEY, store)
      while (!ok && Object.keys(store).length) {
        const oldest = Object.entries(store).sort((a, b) => (Number(a[1]?.savedAt) || 0) - (Number(b[1]?.savedAt) || 0))[0]
        if (!oldest) break
        delete store[oldest[0]]
        ok = writeMediaStore(SUBTITLE_STORE_KEY, store)
      }
      return ok
    }

    function clearMediaSubtitle(key) {
      if (!key) return
      const store = readMediaStore(SUBTITLE_STORE_KEY)
      if (!(key in store)) return
      delete store[key]
      writeMediaStore(SUBTITLE_STORE_KEY, store)
    }

    function safeOpenExternal(url) {
      try {
        const parsed = new URL(String(url), window.location.href)
        if (!/^https?:$/.test(parsed.protocol)) return false
        window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
        return true
      } catch {
        return false
      }
    }

    async function copyText(value) {
      try {
        await navigator.clipboard.writeText(value)
        return true
      } catch {
        try {
          const textarea = document.createElement('textarea')
          textarea.value = value
          textarea.style.position = 'fixed'
          textarea.style.opacity = '0'
          document.body.appendChild(textarea)
          textarea.select()
          document.execCommand('copy')
          textarea.remove()
          return true
        } catch {
          return false
        }
      }
    }

    function useDelayedFlag(delay) {
      const [flag, setFlag] = useState(false)
      useEffect(() => {
        const timer = setTimeout(() => setFlag(true), delay)
        return () => clearTimeout(timer)
      }, [delay])
      return flag
    }

    function useApi(path, deps) {
      const [state, setState] = useState({ loading: true, data: null, error: '' })
      const [tick, setTick] = useState(0)
      useEffect(() => {
        let alive = true
        if (!path) {
          setState({ loading: false, data: null, error: '' })
          return () => {
            alive = false
          }
        }
        setState((prev) => ({ loading: !prev.data, data: prev.data, error: '' }))
        api(path)
          .then((data) => {
            if (alive) setState({ loading: false, data, error: '' })
          })
          .catch((error) => {
            if (alive) setState({ loading: false, data: null, error: error?.message || '加载失败' })
          })
        return () => {
          alive = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, deps ? deps.concat([tick]) : [path, tick])
      return [state, () => setTick((value) => value + 1), (data) => setState({ loading: false, data, error: '' })]
    }

    function loadHlsScript() {
      if (typeof window !== 'undefined' && window.Hls) return Promise.resolve(window.Hls)
      if (window.__dshJavHlsPromise) return window.__dshJavHlsPromise
      window.__dshJavHlsPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = ASSETS + '/hls.min.js'
        script.async = true
        const fail = (message) => {
          window.__dshJavHlsPromise = null
          try {
            script.remove()
          } catch {
            /* ignore */
          }
          reject(new Error(message))
        }
        const timer = setTimeout(() => fail('HLS player load timeout'), 15000)
        script.onload = () => {
          clearTimeout(timer)
          if (window.Hls) resolve(window.Hls)
          else fail('HLS player load failed')
        }
        script.onerror = () => {
          clearTimeout(timer)
          fail('HLS player load failed')
        }
        document.head.appendChild(script)
      })
      return window.__dshJavHlsPromise
    }

    function loadArtplayerScript() {
      if (typeof window !== 'undefined' && (window.Artplayer || window.ArtPlayer)) {
        return Promise.resolve(window.Artplayer || window.ArtPlayer)
      }
      if (window.__dshJavArtPromise) return window.__dshJavArtPromise
      window.__dshJavArtPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = ASSETS + '/artplayer.min.js'
        script.async = true
        const fail = (message) => {
          window.__dshJavArtPromise = null
          try {
            script.remove()
          } catch {
            /* ignore */
          }
          reject(new Error(message))
        }
        const timer = setTimeout(() => fail('Artplayer load timeout'), 15000)
        script.onload = () => {
          clearTimeout(timer)
          const ctor = window.Artplayer || window.ArtPlayer
          if (typeof ctor === 'function') resolve(ctor)
          else fail('Artplayer load failed')
        }
        script.onerror = () => {
          clearTimeout(timer)
          fail('Artplayer load failed')
        }
        document.head.appendChild(script)
      })
      return window.__dshJavArtPromise
    }

    function subtitleToVtt(text) {
      const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      if (/^\s*WEBVTT/i.test(clean)) return clean
      return 'WEBVTT\n\n' + clean.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    }

    // 115 的视频播放器只认 .srt；本地加载的 .vtt 在上传前转成 SRT。
    function subtitleToSrt(text) {
      const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      if (!/^\s*WEBVTT/i.test(clean)) return clean
      const convertTime = (value) => {
        const match = String(value).trim().match(/^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/)
        if (!match) return String(value).trim()
        const hours = String(Number(match[1] || 0)).padStart(2, '0')
        return `${hours}:${match[2]}:${match[3]},${match[4]}`
      }
      const convertTiming = (line) => line.split('-->').map((part) => {
        const settings = new Set(['align', 'line', 'position', 'size', 'region', 'vertical'])
        const tokens = part.trim().split(/\s+/).filter((token) => !settings.has(token.split(':')[0]))
        const time = convertTime(tokens.shift() || '')
        return [time, ...tokens].filter(Boolean).join(' ')
      }).join(' --> ')
      const blocks = clean.replace(/^\s*WEBVTT[^\n]*\n+/, '').split(/\n{2,}/)
      const cues = []
      blocks.forEach((block) => {
        const lines = block.split('\n').map((line) => line.trimEnd())
        if (!lines.length) return
        if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) return
        const timingIndex = lines.findIndex((line) => line.includes('-->'))
        if (timingIndex < 0) return
        const timing = convertTiming(lines[timingIndex])
        const content = lines.slice(timingIndex + 1)
        if (!content.length) return
        cues.push(`${cues.length + 1}\n${timing}\n${content.join('\n')}`)
      })
      return cues.join('\n\n')
    }

    function subtitleFormatFromName(name) {
      const match = String(name || '').match(/\.([a-z0-9]{1,8})$/i)
      return match ? match[1].toLowerCase() : 'srt'
    }

    function detectMovieCode(value) {
      const title = String(value || '')
      if (!title) return ''
      const excludeWords = /^(HD|FULL|FULLHD|UNCENSORED|CENSORED|LEAK|CHINESE|JAPANESE|SUBTITLE|SUB|MP4|WEB|DL|RIP|HDRIP|DVD|BLURAY|1080P|720P|480P|360P|4K|2K|K|HD)$/i
      const patterns = [/[A-Za-z]{2,6}[-_]\d{2,5}/g, /\b([A-Za-z]{2,6})(\d{3,5})\b/g]
      for (const pattern of patterns) {
        let match
        while ((match = pattern.exec(title)) !== null) {
          const code = match[0]
          const letterPart = (code.match(/^[A-Za-z]+/) || [''])[0]
          const numberPart = (code.match(/\d+$/) || [''])[0]
          if (!letterPart || letterPart.length < 2 || !numberPart || numberPart.length < 3) continue
          if (excludeWords.test(letterPart)) continue
          return letterPart.toUpperCase() + '-' + numberPart
        }
      }
      return ''
    }

    function formatClock(ms) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      if (!total) return ''
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      return hours
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${minutes}:${String(seconds).padStart(2, '0')}`
    }

    function mergeSubResults(current, incoming) {
      const seen = new Set((current || []).map((item) => item.token).filter(Boolean))
      const merged = (current || []).slice()
      for (const item of incoming || []) {
        if (!item?.token || seen.has(item.token)) continue
        seen.add(item.token)
        merged.push(item)
      }
      return merged
    }

    // ===== 图标 =====

    function svg(children, props) {
      return h(
        'svg',
        Object.assign(
          {
            viewBox: '0 0 24 24',
            width: 16,
            height: 16,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.9,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
          },
          props || {},
        ),
        children,
      )
    }

    function IconHome(props) {
      return svg([
        h('path', { key: 'a', d: 'm3 10.8 9-7.4 9 7.4' }),
        h('path', { key: 'b', d: 'M5.5 9.4V20h13V9.4' }),
        h('path', { key: 'c', d: 'M9.5 20v-6h5v6' }),
      ], props)
    }
    function IconRank(props) {
      return svg([
        h('path', { key: 'a', d: 'M4 20V11' }),
        h('path', { key: 'b', d: 'M10 20V5' }),
        h('path', { key: 'c', d: 'M16 20v-9' }),
        h('path', { key: 'd', d: 'M22 20V8' }),
      ], props)
    }
    function IconSearch(props) {
      return svg([h('circle', { key: 'a', cx: 11, cy: 11, r: 7 }), h('path', { key: 'b', d: 'm20 20-3.6-3.6' })], props)
    }
    function IconComment(props) {
      return svg([
        h('path', { key: 'a', d: 'M21 11.5a8.4 8.4 0 0 1-8.4 8.4H6.7L3 22v-5.7A8.4 8.4 0 1 1 21 11.5z' }),
        h('path', { key: 'b', d: 'M8 10h8M8 14h5' }),
      ], props)
    }
    function IconStar(props) {
      const filled = props && props.filled
      return h('svg', {
        viewBox: '0 0 24 24', width: (props && props.size) || 15, height: (props && props.size) || 15,
        fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', 'aria-hidden': true,
      }, [h('path', { key: 's', d: 'm12 3.4 2.7 5.5 6 .9-4.4 4.3 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.8l6-.9z' })])
    }
    function IconClock(props) {
      return svg([h('circle', { key: 'a', cx: 12, cy: 12, r: 8.6 }), h('path', { key: 'b', d: 'M12 7.4V12l3.2 2' })], props)
    }
    function IconSettings(props) {
      return svg([
        h('circle', { key: 'a', cx: 12, cy: 12, r: 3 }),
        h('path', { key: 'b', d: 'M19.4 15a1.7 1.7 0 0 0 .34 1.9l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.9l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.51 1.7 1.7 0 0 0 1.9-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.26.6.83 1 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z' }),
      ], props)
    }
    function IconPlay(props) {
      return h('svg', Object.assign({ viewBox: '0 0 24 24', width: 18, height: 18, fill: 'currentColor', 'aria-hidden': true }, props || {}), [
        h('path', { key: 'p', d: 'M8 5.2v13.6L19 12z' }),
      ])
    }
    function IconMagnet(props) {
      return svg([
        h('path', { key: 'a', d: 'M6 4v8a6 6 0 0 0 12 0V4' }),
        h('path', { key: 'b', d: 'M6 4h4v8a2 2 0 0 0 4 0V4h4' }),
      ], props)
    }
    function IconCopy(props) {
      return svg([
        h('rect', { key: 'a', x: 9, y: 9, width: 11, height: 11, rx: 2 }),
        h('path', { key: 'b', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }),
      ], props)
    }
    function IconArrowLeft(props) {
      return svg([h('path', { key: 'a', d: 'M19 12H5' }), h('path', { key: 'b', d: 'm12 19-7-7 7-7' })], props)
    }
    function IconArrowRight(props) {
      return svg([h('path', { key: 'a', d: 'M5 12h14' }), h('path', { key: 'b', d: 'm12 5 7 7-7 7' })], props)
    }
    function IconClose(props) {
      return svg([h('path', { key: 'a', d: 'M18 6 6 18' }), h('path', { key: 'b', d: 'm6 6 12 12' })], props)
    }
    function IconRefresh(props) {
      return svg([
        h('path', { key: 'a', d: 'M20 11a8 8 0 1 0-2.3 5.7' }),
        h('path', { key: 'b', d: 'M20 4v7h-7' }),
      ], props)
    }
    function IconExternal(props) {
      return svg([
        h('path', { key: 'a', d: 'M14 4h6v6' }),
        h('path', { key: 'b', d: 'M20 4 10 14' }),
        h('path', { key: 'c', d: 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5' }),
      ], props)
    }
    function IconSubtitle(props) {
      return svg([
        h('rect', { key: 'a', x: 3, y: 5, width: 18, height: 14, rx: 2 }),
        h('path', { key: 'b', d: 'M7 15h4M13 15h4M7 11h2M11 11h6' }),
      ], props)
    }
    function IconUpload(props) {
      return svg([
        h('path', { key: 'a', d: 'M12 16V4' }),
        h('path', { key: 'b', d: 'm7 9 5-5 5 5' }),
        h('path', { key: 'c', d: 'M5 20h14' }),
      ], props)
    }
    function IconFilm(props) {
      return svg([
        h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 16, rx: 2 }),
        h('path', { key: 'b', d: 'M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4' }),
      ], props)
    }
    function IconPip(props) {
      return svg([
        h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 14, rx: 2 }),
        h('rect', { key: 'b', x: 11.5, y: 10.5, width: 7.5, height: 5.5, rx: 1, fill: 'currentColor', stroke: 'none' }),
      ], props)
    }
    function IconTarget(props) {
      return svg([
        h('path', { key: 'a', d: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4' }),
        h('circle', { key: 'b', cx: 12, cy: 12, r: 3 }),
      ], props)
    }
    function IconShapes(props) {
      return svg([
        h('rect', { key: 'a', x: 3.5, y: 3.5, width: 8, height: 8, rx: 1.2 }),
        h('circle', { key: 'b', cx: 16.5, cy: 8, r: 4 }),
        h('path', { key: 'c', d: 'M12 20.5 7.5 13h9z' }),
      ], props)
    }
    function IconHeart(props) {
      return h('svg', { viewBox: '0 0 24 24', width: (props && props.size) || 16, height: (props && props.size) || 16, fill: props && props.filled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round', 'aria-hidden': true }, [
        h('path', { key: 'h', d: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z' }),
      ])
    }
    function IconHistory(props) {
      return svg([
        h('path', { key: 'a', d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }),
        h('path', { key: 'b', d: 'M3 3v5h5' }),
        h('path', { key: 'c', d: 'M12 7v5l3 2' }),
      ], props)
    }
    function IconGrid(props) {
      return svg([
        h('rect', { key: 'a', x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { key: 'b', x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { key: 'c', x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
        h('rect', { key: 'd', x: 14, y: 14, width: 7, height: 7, rx: 1.5 }),
      ], props)
    }
    function IconCloud(props) {
      return svg([
        h('path', { key: 'a', d: 'M7.5 18.5a4 4 0 0 1-.4-8 5.8 5.8 0 0 1 11.1 1.7 3.4 3.4 0 0 1-.8 6.3H7.5z' }),
        h('path', { key: 'b', d: 'M12 12v6M9.5 15.5 12 18l2.5-2.5' }),
      ], props)
    }
    function IconTrash(props) {
      return svg([
        h('path', { key: 'a', d: 'M4 7h16' }),
        h('path', { key: 'b', d: 'M9 7V4h6v3' }),
        h('path', { key: 'c', d: 'm6.5 7 1 13h9l1-13' }),
        h('path', { key: 'd', d: 'M10 11v5M14 11v5' }),
      ], props)
    }
    function IconFolder(props) {
      return svg([
        h('path', { key: 'a', d: 'M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z' }),
      ], props)
    }
    function IconQr(props) {
      return svg([
        h('rect', { key: 'a', x: 3, y: 3, width: 7, height: 7, rx: 1 }),
        h('rect', { key: 'b', x: 14, y: 3, width: 7, height: 7, rx: 1 }),
        h('rect', { key: 'c', x: 3, y: 14, width: 7, height: 7, rx: 1 }),
        h('path', { key: 'd', d: 'M14 14h2v2h-2zM18 14h3M14 18h2M18 18h3M20 20v1' }),
      ], props)
    }

    // ===== 通用组件 =====

    function Spinner() {
      return h('span', { className: 'jv-spinner', 'aria-label': 'loading' })
    }

    function SkeletonGrid({ count }) {
      const cards = []
      for (let i = 0; i < (count || 12); i += 1) {
        cards.push(
          h('div', { className: 'jv-skeleton', key: i }, [
            h('div', { className: 'sk-cover', key: 'c' }),
            h('div', { className: 'sk-line', key: 'a' }),
            h('div', { className: 'sk-line short', key: 'b' }),
          ]),
        )
      }
      return h('div', { className: 'jv-skeleton-grid' }, cards)
    }

    function EmptyState({ icon, title, hint }) {
      return h('div', { className: 'jv-empty' }, [
        h('div', { className: 'jv-empty-icon', key: 'i' }, icon || h(IconFilm, { width: 26, height: 26 })),
        h('h3', { key: 't' }, title),
        hint ? h('p', { key: 'p' }, hint) : null,
      ])
    }

    function ErrorBanner({ message, onRetry, t }) {
      return h('div', { className: 'jv-error-banner' }, [
        h('span', { key: 'm' }, (t ? t('errorTitle') + '：' : '') + message),
        onRetry ? h('button', { key: 'r', className: 'jv-btn', onClick: onRetry }, t ? t('retry') : 'Retry') : null,
      ])
    }

    // ===== 剧照预取 =====
    //
    // 灯箱是「点开才发请求」，而剧照大图有 50–170KB，用户点开那一刻才开始下载，
    // 观感就是「小图早就齐了，点大图才转圈」。
    // 详情页数据到手、缩略图条渲染出来之后，就在空闲时段把大图逐张拉进浏览器缓存，
    // 点开 / 上下一张时请求直接命中本地缓存，不再走一趟宿主代理。
    const imageWarmCache = new Map()

    function warmImage(url) {
      if (!url || typeof Image === 'undefined') return null
      const existing = imageWarmCache.get(url)
      if (existing) return existing
      const img = new Image()
      imageWarmCache.set(url, img)
      img.decoding = 'async'
      img.src = url
      // 预热失败不影响任何界面：真点开时灯箱自己还会再请求一次。
      img.onerror = () => { imageWarmCache.delete(url) }
      return img
    }

    // 灯箱里的那张图：先立刻显示条上已有的缩略图（浏览器缓存里，0 往返、模糊但秒出），
    // 大图在后台解码完成后再换上去。这样点开/切换的瞬间画面就有东西，
    // 不会出现「黑底 + 什么都没有」的转圈等待。
    // 用同一个 <img> 换 src（而不是叠两层）是为了不出现两个不同宽高比的图层互相压扁。
    function LightboxImage({ image, index, t }) {
      const thumb = image.thumb || image.large
      const large = image.large || image.thumb
      const [src, setSrc] = useState(() => imageUrl(thumb))
      const [sharp, setSharp] = useState(false)

      useEffect(() => {
        let cancelled = false
        setSrc(imageUrl(thumb))
        setSharp(false)
        if (!large || large === thumb) {
          setSharp(true)
          return () => { cancelled = true }
        }
        const url = imageUrl(large)
        // 已经预热过 / 之前看过时直接换，不闪一下模糊图。
        const pre = warmImage(url)
        const apply = () => {
          if (cancelled) return
          setSrc(url)
          setSharp(true)
        }
        if (pre && pre.complete && pre.naturalWidth > 0) {
          apply()
          return () => { cancelled = true }
        }
        const probe = new Image()
        probe.decoding = 'async'
        probe.onload = apply
        // 大图取不到就留在缩略图上，比整块黑屏好。
        probe.onerror = () => { if (!cancelled) setSharp(true) }
        probe.src = url
        return () => { cancelled = true; probe.onload = null; probe.onerror = null }
      }, [large, thumb])

      return h('img', {
        className: sharp ? 'jv-lightbox-shot' : 'jv-lightbox-shot is-soft',
        src,
        alt: 'preview ' + (index + 1),
        draggable: false,
      })
    }

    // ===== 常驻层：切换面板 tab 不卸载 =====
    //
    // 框架的 main 槽是 keyed：renderSlot('main', {}, { entryKey: activePanelId })
    // （dsh-client-ui-layout）。切到别的面板时我们的住户被真卸载，整棵 React 树
    // 连同 <video> 一起销毁 —— 这就是「回不来」和「一换 tab 就停播」的根因。
    // 所以面板与播放器各自挂一个常驻 DOM 元素，React 根由我们自己建、只建一次：
    // 槽位里只留一个空锚点，锚点挂载时把面板层搬进去，卸载时（layout effect 的
    // destroy 早于 DOM 移除）搬回隐藏处。播放器层永不移动、永不隐藏，
    // 媒体元素身份不变，播放与画中画因此都能活过面板切换。
    const PANEL_LAYER_ID = 'dsh-jav-panel-layer'
    const PLAYER_LAYER_ID = 'dsh-jav-player-layer'
    const HOLD_ID = 'dsh-jav-hold'
    const SCROLL_ATTR = 'data-jv-scroll'
    const GLOBAL_KEY = '__DSH_JAV_KEEPALIVE__'

    const LAYERS = { hold: null, panel: null, player: null }
    const scrollMemory = new Map()
    const activeSubs = new Set()
    const modeSubs = new Set()
    let panelActive = false
    let playerMode = 'full'
    let playerAlive = 0
    let panelRoot = null
    let layoutService = null
    // 导航栈深度：哪一层是栈顶，决定谁响应 Esc / 谁在被覆盖时让路。
    let navDepth = 0
    const setNavDepth = (next) => { navDepth = Number.isInteger(next) ? next : 0 }
    const isNavTop = (depth) => (Number.isInteger(depth) ? depth : 0) >= navDepth - 1
    let resolveLayout = null

    function obtain(id, className, parent) {
      let el = document.getElementById(id)
      if (!el) {
        el = document.createElement('div')
        el.id = id
        el.className = className
        ;(parent || document.body).appendChild(el)
      }
      return el
    }

    let viewportHooked = false
    function ensureLayers() {
      if (!LAYERS.hold) LAYERS.hold = obtain(HOLD_ID, 'jv-hold')
      if (!LAYERS.player) LAYERS.player = obtain(PLAYER_LAYER_ID, 'jv-player-layer')
      // 面板层可能已经存在于任意父节点里（热重载、或上一次搬运后没回来）：按 id 认，不重建。
      LAYERS.panel = obtain(PANEL_LAYER_ID, 'jv-panel-layer', LAYERS.hold)
      LAYERS.player.setAttribute('data-mode', playerMode)
      if (!viewportHooked) {
        viewportHooked = true
        window.addEventListener('resize', clampDockToViewport)
      }
      return LAYERS
    }

    // 隐藏期间保持这一层的尺寸，否则 flex 容器塌成 1px，重挂时整页会重新布局、
    // 滚动位置和虚拟列表都会跳。
    function rememberRect() {
      if (!LAYERS.panel || !LAYERS.hold) return
      const rect = LAYERS.panel.getBoundingClientRect()
      const width = Math.max(320, Math.round(rect.width) || 1200)
      const height = Math.max(240, Math.round(rect.height) || 800)
      LAYERS.hold.style.width = width + 'px'
      LAYERS.hold.style.height = height + 'px'
    }

    function saveScroll() {
      if (!LAYERS.panel) return
      // Map 拿的是 DOM 强引用：先丢掉已经不在文档里的旧节点，避免浮层关掉后一直握着。
      scrollMemory.forEach((top, node) => { if (!node.isConnected) scrollMemory.delete(node) })
      const nodes = LAYERS.panel.querySelectorAll('[' + SCROLL_ATTR + ']')
      for (let i = 0; i < nodes.length; i += 1) scrollMemory.set(nodes[i], nodes[i].scrollTop)
    }

    function restoreScroll() {
      scrollMemory.forEach((top, node) => {
        if (LAYERS.panel && LAYERS.panel.contains(node)) node.scrollTop = top
        else scrollMemory.delete(node)
      })
    }

    const DOCK_WIDTH = 360
    const DOCK_HEIGHT = 230
    const DOCK_MARGIN = 16
    const DOCK_MIN_WIDTH = 240
    const DOCK_MIN_HEIGHT = 150
    const DOCK_EDGE = 12
    const DOCK_KEY = 'dsh-jav:dock-rect'
    const DOCK_DIRS = [
      ['nw', [-1, -1]], ['ne', [1, -1]], ['sw', [-1, 1]], ['se', [1, 1]],
      ['n', [0, -1]], ['s', [0, 1]], ['w', [-1, 0]], ['e', [1, 0]],
    ]

    let dockRect = null
    let dockGesture = null
    let dockGestureFrame = 0
    let dockGestureDelta = null
    let dockDraggedOnce = false

    function clampDockRect(rect, fallbackWidth, fallbackHeight) {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const w = Math.min(
        Math.max(Math.round(rect.width) || fallbackWidth || DOCK_WIDTH, DOCK_MIN_WIDTH),
        Math.max(DOCK_MIN_WIDTH, vw - DOCK_EDGE * 2),
      )
      const hgt = Math.min(
        Math.max(Math.round(rect.height) || fallbackHeight || DOCK_HEIGHT, DOCK_MIN_HEIGHT),
        Math.max(DOCK_MIN_HEIGHT, vh - DOCK_EDGE * 2),
      )
      const left = Math.min(Math.max(Math.round(rect.left) || 0, DOCK_EDGE), Math.max(DOCK_EDGE, vw - w - DOCK_EDGE))
      const top = Math.min(Math.max(Math.round(rect.top) || 0, DOCK_EDGE), Math.max(DOCK_EDGE, vh - hgt - DOCK_EDGE))
      return { left, top, width: w, height: hgt }
    }

    function defaultDockRect() {
      return {
        left: window.innerWidth - DOCK_WIDTH - DOCK_MARGIN,
        top: window.innerHeight - DOCK_HEIGHT - DOCK_MARGIN,
        width: DOCK_WIDTH,
        height: DOCK_HEIGHT,
      }
    }

    // 停靠窗位置属于用户偏好（不是页面路由），所以落 localStorage。
    // 读回来逐项校验：脏数据或窗口变小都可能把它甩到屏幕外。
    function loadDockRect() {
      try {
        const raw = window.localStorage.getItem(DOCK_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') return null
        const numbers = ['left', 'top', 'width', 'height'].map((key) => parsed[key])
        if (numbers.some((n) => typeof n !== 'number' || !isFinite(n) || n < 0)) return null
        return clampDockRect(parsed)
      } catch {
        return null
      }
    }

    function saveDockRect() {
      if (!dockRect) return
      try { window.localStorage.setItem(DOCK_KEY, JSON.stringify(dockRect)) } catch { /* ignore */ }
    }

    function currentDockRect() {
      return clampDockRect(dockRect || loadDockRect() || defaultDockRect())
    }

    function writeDockRect(rect) {
      dockRect = rect
      applyPlayerGeometry()
    }

    // 拖拽 / 缩放只改这个固定盒子的 left/top/width/height，元素本身一动不动 ——
    // 保住「video 祖先链恒定」这条不变量，播放与画中画才不会被打断。
    function beginDockGesture(event, mode, dir) {
      if (playerMode !== 'dock' || !LAYERS.player) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const rect = currentDockRect()
      dockRect = rect
      dockDraggedOnce = false
      dockGesture = { mode, dir: dir || [0, 0], startX: event.clientX, startY: event.clientY, startRect: rect }
      dockGestureDelta = { dx: 0, dy: 0 }
      try { LAYERS.player.classList.add('jv-dock-gesturing') } catch { /* ignore */ }
      if (event.preventDefault) event.preventDefault()
      window.addEventListener('pointermove', moveDockGesture)
      window.addEventListener('pointerup', endDockGesture)
      window.addEventListener('pointercancel', endDockGesture)
    }

    function moveDockGesture(event) {
      if (!dockGesture) return
      const dx = event.clientX - dockGesture.startX
      const dy = event.clientY - dockGesture.startY
      // 3px 死区：手抖不算拖动，否则点标题会被当成拖拽而吞掉「跳回面板」
      if (!dockDraggedOnce && Math.abs(dx) + Math.abs(dy) < 3) return
      dockDraggedOnce = true
      dockGestureDelta = { dx, dy }
      if (!dockGestureFrame) dockGestureFrame = window.requestAnimationFrame(applyDockGesture)
    }

    function applyDockGesture() {
      dockGestureFrame = 0
      if (!dockGesture || !dockGestureDelta) return
      const { mode, dir, startRect } = dockGesture
      const { dx, dy } = dockGestureDelta
      if (mode === 'move') {
        writeDockRect(clampDockRect({
          left: startRect.left + dx,
          top: startRect.top + dy,
          width: startRect.width,
          height: startRect.height,
        }))
        return
      }
      const sx = dir[0]
      const sy = dir[1]
      let left = startRect.left
      let top = startRect.top
      let width = startRect.width
      let height = startRect.height
      if (sx > 0) width = startRect.width + dx
      else if (sx < 0) { width = startRect.width - dx; left = startRect.left + dx }
      if (sy > 0) height = startRect.height + dy
      else if (sy < 0) { height = startRect.height - dy; top = startRect.top + dy }
      // 顶到最小尺寸时把对边顶回去，否则 nw / 上边缘会穿过原点继续跑
      if (sx < 0 && width < DOCK_MIN_WIDTH) left = startRect.left + startRect.width - DOCK_MIN_WIDTH
      if (sy < 0 && height < DOCK_MIN_HEIGHT) top = startRect.top + startRect.height - DOCK_MIN_HEIGHT
      // 夹到视口时保住对边：左边/上边被夹住就把宽高反推回来，
      // 否则 nw 手柄在左上角会变成「左上角不动、右下角反而被推远」。
      const vw = window.innerWidth
      const vh = window.innerHeight
      if (sx < 0) {
        const maxLeft = startRect.left + startRect.width - DOCK_MIN_WIDTH
        if (left > maxLeft) left = maxLeft
        if (left < DOCK_EDGE) { left = DOCK_EDGE; width = startRect.left + startRect.width - left }
      }
      if (sy < 0) {
        const maxTop = startRect.top + startRect.height - DOCK_MIN_HEIGHT
        if (top > maxTop) top = maxTop
        if (top < DOCK_EDGE) { top = DOCK_EDGE; height = startRect.top + startRect.height - top }
      }
      if (sx > 0 && left + width > vw - DOCK_EDGE) width = vw - DOCK_EDGE - left
      if (sy > 0 && top + height > vh - DOCK_EDGE) height = vh - DOCK_EDGE - top
      writeDockRect(clampDockRect({ left, top, width, height }))
    }

    function endDockGesture() {
      if (!dockGesture) return
      window.removeEventListener('pointermove', moveDockGesture)
      window.removeEventListener('pointerup', endDockGesture)
      window.removeEventListener('pointercancel', endDockGesture)
      if (dockGestureFrame) { window.cancelAnimationFrame(dockGestureFrame); dockGestureFrame = 0 }
      dockGesture = null
      dockGestureDelta = null
      try { if (LAYERS.player) LAYERS.player.classList.remove('jv-dock-gesturing') } catch { /* ignore */ }
      if (dockDraggedOnce) saveDockRect()
    }

    // 拖完紧跟着会派发一次 click（起点就在标题上），不能让它误触发「跳回面板」。
    const dockWasDragged = () => dockDraggedOnce

    function onDockPointerDown(event, mode, dir) {
      if (playerMode !== 'dock') return
      // 条上的按钮、字幕输入不归拖拽管
      if (mode === 'move' && event.target && typeof event.target.closest === 'function'
        && event.target.closest('button,input,.jv-sub-search')) return
      beginDockGesture(event, mode, dir)
    }

    function resetDockRect() {
      dockRect = defaultDockRect()
      saveDockRect()
      applyPlayerGeometry()
    }

    // 视口变了（缩窗口 / 拖侧栏）时把停靠窗拉回可见范围
    function clampDockToViewport() {
      if (playerMode !== 'dock') return
      const next = currentDockRect()
      if (dockRect && (next.left !== dockRect.left || next.top !== dockRect.top
        || next.width !== dockRect.width || next.height !== dockRect.height)) dockRect = next
      applyPlayerGeometry()
    }

    // 播放器层的几何完全由 JS 给：元素永不搬动、永不隐藏，只改这个盒子的位置和尺寸。
    // 因此视频元素自始至终没离开过文档 —— 停播和画中画被杀的那个动作我们根本不做。
    function applyPlayerGeometry() {
      const player = LAYERS.player
      if (!player) return
      const style = player.style
      // 停靠态，以及「名义全屏但面板已经不在槽位里」的兜底，都走停靠几何：
      // 隐藏的面板绝不会用黑幕盖住别的面板，这条是结构保证、不依赖时序。
      if (playerMode === 'dock' || (playerMode === 'full' && !panelActive)) {
        const dock = currentDockRect()
        style.top = dock.top + 'px'
        style.left = dock.left + 'px'
        style.right = 'auto'
        style.bottom = 'auto'
        style.width = dock.width + 'px'
        style.height = dock.height + 'px'
        return
      }
      const panel = LAYERS.panel
      const rect = panelActive && panel && panel.offsetWidth > 8 ? panel.getBoundingClientRect() : null
      if (!rect) {
        style.top = '0px'
        style.left = '0px'
        style.right = '0px'
        style.bottom = '0px'
        style.width = 'auto'
        style.height = 'auto'
        return
      }
      style.right = 'auto'
      style.bottom = 'auto'
      style.top = Math.round(rect.top) + 'px'
      style.left = Math.round(rect.left) + 'px'
      style.width = Math.round(rect.width) + 'px'
      style.height = Math.round(rect.height) + 'px'
    }

    let followFrame = 0
    const shouldFollow = () => playerAlive > 0 && playerMode === 'full' && panelActive
    function followStep() {
      followFrame = 0
      if (!shouldFollow()) return
      applyPlayerGeometry()
      followFrame = window.requestAnimationFrame(followStep)
    }
    function syncFollow() {
      applyPlayerGeometry()
      if (shouldFollow()) {
        if (!followFrame) followFrame = window.requestAnimationFrame(followStep)
      } else if (followFrame) {
        window.cancelAnimationFrame(followFrame)
        followFrame = 0
      }
    }

    function setPlayerMode(next) {
      if (playerMode === next) return
      playerMode = next
      if (LAYERS.player) LAYERS.player.setAttribute('data-mode', next)
      syncFollow()
      modeSubs.forEach((fn) => { try { fn() } catch { /* ignore */ } })
    }

    function setPanelActive(next) {
      if (panelActive === next) return
      panelActive = next
      activeSubs.forEach((fn) => { try { fn(next) } catch { /* ignore */ } })
      // 人走开了但视频还在放：收成右下角停靠，全窗口遮罩会挡住别的面板。
      if (!next && isPlayerAlive() && playerMode === 'full') setPlayerMode('dock')
    }

    const isPanelActive = () => panelActive
    const isPlayerAlive = () => playerAlive > 0

    // 面板隐藏后我们的 window 级监听仍在，不能抢走宿主（聊天输入框）的按键。
    function ownsEvent(event) {
      if (panelActive) return true
      const path = typeof event.composedPath === 'function' ? event.composedPath() : null
      const target = path && path.length ? path[0] : event && event.target
      if (!target || target.nodeType !== 1) return false
      return Boolean(
        (LAYERS.panel && LAYERS.panel.contains(target))
        || (LAYERS.player && LAYERS.player.contains(target)),
      )
    }

    function focusPanel() {
      // 不在 apply 时取：layout 服务缺席也不能影响面板注册，只在真要跳的时候取。
      try {
        const layout = layoutService || (resolveLayout ? (layoutService = resolveLayout()) : null)
        if (layout && typeof layout.selectPanel === 'function') layout.selectPanel('jav')
      } catch { /* ignore */ }
    }

    function usePanelActive() {
      const [active, setActive] = useState(panelActive)
      useEffect(() => {
        const fn = (next) => setActive(next)
        activeSubs.add(fn)
        setActive(panelActive)
        return () => { activeSubs.delete(fn) }
      }, [])
      return active
    }

    function usePlayerMode() {
      const [mode, setMode] = useState(playerMode)
      useEffect(() => {
        const fn = () => setMode(playerMode)
        modeSubs.add(fn)
        setMode(playerMode)
        return () => { modeSubs.delete(fn) }
      }, [])
      return mode
    }

    // 面板树只挂载一次；已存在旧实例（插件热重载）的先卸载再接管。
    function mountPanelRoot(Panel) {
      const host = ensureLayers().panel
      const previous = window[GLOBAL_KEY]
      if (previous && previous.root && previous.root !== panelRoot) {
        try { previous.root.unmount() } catch { /* ignore */ }
      }
      if (panelRoot) return panelRoot
      panelRoot = DOM_CLIENT.createRoot(host)
      panelRoot.render(React.createElement(Panel))
      window[GLOBAL_KEY] = { root: panelRoot }
      return panelRoot
    }

    function teardownLayers() {
      const root = panelRoot
      panelRoot = null
      if (followFrame) { window.cancelAnimationFrame(followFrame); followFrame = 0 }
      if (window[GLOBAL_KEY] && window[GLOBAL_KEY].root === root) delete window[GLOBAL_KEY]
      try { if (root) root.unmount() } catch { /* ignore */ }
      scrollMemory.clear()
      ;[LAYERS.panel, LAYERS.player, LAYERS.hold].forEach((el) => {
        try { if (el) el.remove() } catch { /* ignore */ }
      })
      LAYERS.panel = null
      LAYERS.player = null
      LAYERS.hold = null
      panelActive = false
      playerMode = 'full'
      playerAlive = 0
      layoutService = null
      resolveLayout = null
      endDockGesture()
      if (viewportHooked) {
        viewportHooked = false
        window.removeEventListener('resize', clampDockToViewport)
      }
    }

    // 应用内确认框：替代 window.confirm / window.prompt，支持危险操作与一次输入。
    function ConfirmDialog({ title, description, confirmLabel, cancelLabel, danger, input, onConfirm, onCancel }) {
      const [value, setValue] = useState(input ? (input.defaultValue || '') : '')
      const confirmRef = useRef(null)
      useEffect(() => {
        const timer = setTimeout(() => {
          try { if (confirmRef.current) confirmRef.current.focus() } catch { /* ignore */ }
        }, 30)
        return () => clearTimeout(timer)
      }, [])
      useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape' && ownsEvent(event)) onCancel() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onCancel])
      const submit = () => onConfirm(input ? value : undefined)
      return h('div', { className: 'jv-dialog-mask', role: 'presentation', onClick: onCancel }, [
        h('div', {
          className: 'jv-dialog', key: 'd', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title,
          onClick: (event) => event.stopPropagation(),
        }, [
          h('h2', { key: 't' }, title),
          description ? h('p', { key: 'p' }, description) : null,
          input ? h('input', {
            key: 'i',
            value,
            placeholder: input.placeholder || '',
            onChange: (event) => setValue(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') submit() },
          }) : null,
          h('div', { className: 'jv-dialog-actions', key: 'a' }, [
            h('button', { className: 'jv-btn', key: 'c', type: 'button', onClick: onCancel }, cancelLabel || '取消'),
            h('button', {
              className: 'jv-btn ' + (danger ? 'danger' : 'primary'),
              key: 'ok',
              type: 'button',
              ref: confirmRef,
              onClick: submit,
            }, confirmLabel || '确定'),
          ]),
        ]),
      ])
    }

    function DriveSkeleton({ rows }) {
      const items = []
      for (let i = 0; i < (rows || 5); i += 1) items.push(h('i', { key: i }))
      return h('div', { className: 'jv-drive-skeleton' }, items)
    }

    function MovieCover({ movie, className }) {
      const [failed, setFailed] = useState(false)
      const poster = moviePoster(movie)
      return h('div', { className: className || 'jv-cover' }, [
        !failed && poster
          ? h('img', {
              key: 'img',
              src: imageUrl(poster),
              alt: movie.code || movie.title,
              loading: 'lazy',
              onError: () => setFailed(true),
            })
          : h('div', { className: 'jv-cover-fallback', key: 'fb' }, [
              h('strong', { key: 's' }, movie.code || 'JAV'),
              h('span', { key: 't' }, movie.title ? String(movie.title).slice(0, 30) : ''),
            ]),
        h('div', { className: 'jv-cover-shade', key: 'shade' }),
      ])
    }

    function MovieCard({ movie, onOpen, onFavorite, isFavorite, t, rank }) {
      const [coverFailed, setCoverFailed] = useState(false)
      // 脏数据兜底：接口偶尔会混进空条目，整卡渲染会直接抛错。
      if (!movie || typeof movie !== 'object') return null
      const poster = moviePoster(movie)
      return h('article', { className: 'jv-card', onClick: () => onOpen(movie), role: 'button', tabIndex: 0, onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') onOpen(movie) } }, [
        h('div', { className: 'jv-cover', key: 'cover' }, [
          !coverFailed && poster
            ? h('img', {
                key: 'img',
                src: imageUrl(poster),
                alt: movie.code || movie.title,
                loading: 'lazy',
                onError: () => setCoverFailed(true),
              })
            : h('div', { className: 'jv-cover-fallback', key: 'fb' }, [
                h('strong', { key: 's' }, movie.code || 'JAV'),
                h('span', { key: 't' }, movie.title ? String(movie.title).slice(0, 30) : ''),
              ]),
          h('div', { className: 'jv-cover-shade', key: 'shade' }),
          movie.code ? h('span', { className: 'jv-badge code', key: 'code' }, movie.code) : null,
          rank && rank <= 3 ? h('span', { className: 'jv-badge hot', key: 'rank' }, 'TOP ' + rank) : null,
          h('button', {
            className: 'jv-fav-btn' + (isFavorite ? ' active' : ''),
            key: 'fav',
            type: 'button',
            title: isFavorite ? t('unfavorite') : t('favorite'),
            onClick: (event) => {
              event.stopPropagation()
              onFavorite(movie)
            },
          }, h(IconHeart, { size: 15, filled: isFavorite })),
        ]),
        h('div', { className: 'jv-card-body', key: 'body' }, [
          h('div', { className: 'jv-card-title', key: 'title' }, movie.title || movie.code || movie.id),
          h('div', { className: 'jv-card-meta', key: 'meta' }, [
            movie.releaseDate ? h('span', { className: 'jv-card-date', key: 'date' }, formatDate(movie.releaseDate)) : null,
            movie.duration ? h('span', { key: 'dur' }, movie.duration + ' min') : null,
          movie.hasCnsub ? h('span', { className: 'jv-tag-cn', key: 'cn' }, t('subtitleBadge')) : null,
            // 评分只在按评分排序时补拉出来（搜索结果默认不带 score）。
            Number(movie.score) > 0 ? h('span', { className: 'jv-card-score', key: 'score', title: t('sortScore') }, [h(IconStar, { key: 'i', size: 10, filled: true }), h('span', { key: 'v' }, Number(movie.score).toFixed(1))]) : null,
            movie.magnetsCount ? h('span', { className: 'jv-push', key: 'mag' }, h(IconMagnet, { width: 11, height: 11, style: { marginRight: 2, verticalAlign: '-2px' } }), String(movie.magnetsCount)) : null,
          ]),
        ]),
      ])
    }

    function MovieGrid({ items, onOpen, onFavorite, favorites, t, loading, error, onRetry, emptyTitle, emptyHint }) {
      if (loading && (!items || !items.length)) return h(SkeletonGrid, { count: 12 })
      if (error && (!items || !items.length)) return h(ErrorBanner, { message: error, onRetry, t })
      if (!items || !items.length) return h(EmptyState, { title: emptyTitle || t('emptyTitle'), hint: emptyHint || t('emptyHint') })
      // key 兜底：接口偶尔会给出没有 id 的条目（缺字段 / 脏数据），
      // 直接拿 movie.id 当 key 会让 React 抛 "unique key" 警告并退化成索引复用。
      return h('div', { className: 'jv-grid' }, items.map((movie, index) =>
        h(MovieCard, {
          key: movie && movie.id ? movie.id : 'movie-' + index,
          movie,
          onOpen,
          onFavorite,
          isFavorite: favorites.some((item) => item.id === (movie && movie.id)),
          t,
        }),
      ))
    }

    // 关注按钮：详情页的演员 / 片商 / 系列 / 导演 / 标签，以及浏览页头部都用它。
    // 关注状态由 /api/follow 提供，点击后立即写入本地关注库（不依赖 JavDB 账号）。
    function FollowButton({ kind, id, name, avatar, type, followed, onChange, t }) {
      const [busy, setBusy] = useState(false)
      if (!kind || !id) return null
      const active = Boolean(followed)
      const toggle = async () => {
        if (busy) return
        setBusy(true)
        try {
          const data = await api(active ? '/api/follow/remove' : '/api/follow/add', {
            method: 'POST',
            body: JSON.stringify({ kind, id, name, avatar, type }),
          })
          if (onChange) onChange(data)
        } catch (error) {
          // 关注是本地操作，失败基本只会是参数问题，直接把原因抛给调用方展示。
          if (onChange) onChange(null, error)
        } finally {
          setBusy(false)
        }
      }
      return h('button', {
        className: 'jv-follow-btn' + (active ? ' active' : ''),
        type: 'button',
        disabled: busy,
        title: active ? t('followRemove') : t('followAdd'),
        onClick: toggle,
      }, active ? t('followAdded') : t('followAdd'))
    }

    function SectionHead({ title, extra }) {
      return h('div', { className: 'jv-section' }, [
        h('h2', { key: 't' }, title),
        extra ? h('div', { key: 'e' }, extra) : null,
      ])
    }

    // ===== 最新上架（独立页） =====
    // 数据源就是首页那块：GET /api/v1/movies/latest，支持 page / limit / type / filter_by / sort_by，
    // 所以首页只放 18 条预览，完整列表在这里翻页。
    function LatestPage({ t, category, setCategory, categories, onOpen, favorites, onFavorite }) {
      const [filterBy, setFilterBy] = useState('all')
      const [sortBy, setSortBy] = useState('release')
      const [items, setItems] = useState([])
      const [page, setPage] = useState(1)
      const [hasMore, setHasMore] = useState(false)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [tick, setTick] = useState(0)
      const generationRef = useRef(0)

      const buildUrl = (nextPage) => `/api/latest?page=${nextPage}&limit=24&category=${encodeURIComponent(category)}&filter=${filterBy}&sort=${sortBy}`

      useEffect(() => {
        const token = ++generationRef.current
        setLoading(true)
        setError('')
        setItems([])
        api(buildUrl(1))
          .then((data) => {
            if (generationRef.current !== token) return
            setItems(data.items || [])
            setPage(data.page || 1)
            setHasMore(data.hasMore === true)
          })
          .catch((err) => {
            if (generationRef.current === token) setError(err?.message || t('networkError'))
          })
          .finally(() => {
            if (generationRef.current === token) setLoading(false)
          })
      }, [category, filterBy, sortBy, tick])

      const loadMore = () => {
        if (loading || !hasMore) return
        const token = generationRef.current
        const nextPage = page + 1
        setLoading(true)
        api(buildUrl(nextPage))
          .then((data) => {
            if (generationRef.current !== token) return
            setItems((prev) => appendUnique(prev, data.items))
            setPage(data.page || nextPage)
            setHasMore(data.hasMore === true)
          })
          .catch((err) => {
            if (generationRef.current === token) setError(err?.message || t('networkError'))
          })
          .finally(() => {
            if (generationRef.current === token) setLoading(false)
          })
      }

      const sentinelRef = useInfiniteScroll({ onLoadMore: loadMore, loading, hasMore })

      return h('div', { className: 'jv-page' }, [
        h('div', { className: 'jv-page-head', key: 'head' }, [
          h('div', { key: 'l' }, [
            h('h1', { className: 'jv-page-title', key: 't' }, t('latest')),
            h('div', { className: 'jv-page-sub', key: 's' }, t('latestPageSub')),
          ]),
          h('div', { key: 'r', style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' } }, [
            h('div', { className: 'jv-chips', key: 'cat' }, categories.map(([value, label]) =>
              h('button', { key: value, className: 'jv-chip' + (category === value ? ' active' : ''), onClick: () => setCategory(value) }, label),
            )),
            h('div', { className: 'jv-chips', key: 'filter' }, [['all', t('filterAll')], ['magnets', t('filterMagnets')], ['subtitle', t('filterSubtitle')]].map(([value, label]) =>
              h('button', { key: value, className: 'jv-chip' + (filterBy === value ? ' active' : ''), onClick: () => setFilterBy(value) }, label),
            )),
            h('div', { className: 'jv-chips', key: 'sort' }, [['release', t('sortRelease')], ['update', t('sortUpdate')]].map(([value, label]) =>
              h('button', { key: value, className: 'jv-chip' + (sortBy === value ? ' active' : ''), onClick: () => setSortBy(value) }, label),
            )),
          ]),
        ]),
        error ? h(ErrorBanner, { key: 'err', message: error, onRetry: () => setTick((value) => value + 1), t }) : null,
        h(MovieGrid, {
          key: 'grid',
          items,
          onOpen,
          onFavorite,
          favorites,
          t,
          loading,
          error: '',
        }),
        // 滚到这里就自动翻页；按钮保留作兜底（自动加载失败时仍可手动点）。
        hasMore ? h('div', { key: 'more', ref: sentinelRef, className: 'jv-load-more', style: { display: 'flex', justifyContent: 'center', paddingTop: 20 } },
          h('button', { className: 'jv-btn', onClick: loadMore, disabled: loading }, loading ? t('loading') : t('loadMore')),
        ) : null,
      ])
    }

    // ===== 按条件浏览（演员 / 制作商 / 系列 / 分类标签 / 番号） =====
    // JavDB App API 没有「某演员的作品列表」端点（/api/v1/actors/{id} 只返回演员资料），
    // 所以统一用 /api/v2/search?q=<名称>：演员/片商/系列/标签名都能搜到对应作品；
    // 用 movie_sort_by=release 按发布时间倒序，比默认的相关性排序更适合「翻作品」。
    // 番号 → 前缀：SSIS-299 → SSIS，parathd-04570 → parathd，FC2-40997742 → FC2。
    // 数字开头（110626_01、100203-MISA）没有可比对的前缀，返回空串。
    function codePrefix(code) {
      const matched = String(code || '').match(/^([A-Za-z][A-Za-z0-9]*)[-_]/)
      return matched ? matched[1] : ''
    }

    // 浮层层级按栈深度递增：同一层里「后打开的」压在上面，
    // 返回只弹栈顶，所以无论来回跳多少次都不会盖错层。
    const NAV_BASE_Z = 50
    const navDepthStyle = (depth) => {
      const d = Number.isInteger(depth) ? depth : 0
      return { zIndex: NAV_BASE_Z + d * 4 }
    }
    const detailDepthStyle = navDepthStyle

    function BrowseOverlay({ target, onClose, t, onOpen, favorites, onFavorite, depth, followedKeys, onFollowChange }) {
      const kind = target?.kind || 'tag'
      const name = target?.name || ''
      const entityId = target?.id || ''
      const movieType = Number.isInteger(target?.type) ? target.type : 0
      // 标签和「演员/厂商/系列/导演」走同一个接口，只是 filter_by 的字母不同：
      //   标签 {zone}:t:{main}:{tagId}... ，实体 {zone}:{a|m|s|d}:{id}[:{main}::]
      // 所以这两类都能翻页、排序、加「有磁力/有字幕」筛选；番号是精确匹配，用检索。
      const isEntity = !!entityId && ['actor', 'maker', 'series', 'director', 'code', 'list'].indexOf(kind) >= 0
      const isFilter = kind === 'tag' && !!entityId
      const isMasked = isFilter || isEntity
      const [sortBy, setSortBy] = useState(isMasked ? 'release' : '')
      const [filterBy, setFilterBy] = useState('all')
      const [items, setItems] = useState([])
      const [page, setPage] = useState(1)
      const [hasMore, setHasMore] = useState(false)
      const [info, setInfo] = useState(null)
      const [mode, setMode] = useState('')
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [tick, setTick] = useState(0)
      const generationRef = useRef(0)

      const kindLabel = {
        actor: t('actors'),
        maker: t('maker'),
        director: t('director'),
        series: t('series'),
        tag: t('tags'),
        code: t('codeLabel'),
        list: t('lists'),
      }[kind] || t('tags')

      const buildUrl = (nextPage) => {
        const params = new URLSearchParams({
          kind,
          page: String(nextPage),
          limit: '24',
          type: String(movieType),
        })
        if (entityId) params.set('id', entityId)
        if (name) params.set('name', name)
        if (sortBy) params.set('sort', sortBy)
        if (isMasked && filterBy !== 'all') params.set('filter', filterBy)
        return '/api/collection?' + params.toString()
      }

      const applyList = (data, nextPage) => {
        setItems(data.items || [])
        setPage(data.page || nextPage)
        setHasMore(data.hasMore === true)
        setInfo(data.info || null)
        setMode(data.mode || '')
      }

      useEffect(() => {
        const token = ++generationRef.current
        setLoading(true)
        setError('')
        setItems([])
        setInfo(null)
        setMode('')
        api(buildUrl(1))
          .then((data) => {
            if (generationRef.current !== token) return
            applyList(data, 1)
          })
          .catch((err) => {
            if (generationRef.current === token) setError(err?.message || t('networkError'))
          })
          .finally(() => {
            if (generationRef.current === token) setLoading(false)
          })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [kind, name, entityId, movieType, sortBy, filterBy, tick])

      useEffect(() => {
        // 捕获阶段拦下 Esc 并阻止冒泡：详情页也在 window 上监听 Esc，
        // 不拦的话按一次会把浏览层和详情一起关掉。
        // 只有栈顶那层才响应 Esc；下面被压着的层让路，否则会「退过头」。
        const onKey = (event) => {
          if (event.key !== 'Escape' || !ownsEvent(event)) return
          if (!isNavTop(depth)) return
          event.stopPropagation()
          event.preventDefault()
          onClose()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [onClose])

      const loadMore = () => {
        if (loading || !hasMore) return
        const token = generationRef.current
        const nextPage = page + 1
        setLoading(true)
        api(buildUrl(nextPage))
          .then((data) => {
            if (generationRef.current !== token) return
            setItems((prev) => appendUnique(prev, data.items))
            setPage(data.page || nextPage)
            setHasMore(data.hasMore === true)
          })
          .catch((err) => {
            if (generationRef.current === token) setError(err?.message || t('networkError'))
          })
          .finally(() => {
            if (generationRef.current === token) setLoading(false)
          })
      }

      const sentinelRef = useInfiniteScroll({ onLoadMore: loadMore, loading, hasMore })

      return h('div', { className: 'jv-overlay jv-browse', style: navDepthStyle(depth), role: 'dialog', 'aria-modal': 'true', 'aria-label': kindLabel + ' · ' + name }, [
        h('div', { className: 'jv-detail-topbar', key: 'bar' }, [
          h('button', { className: 'jv-back', key: 'back', onClick: onClose }, [h(IconArrowLeft, { key: 'i', width: 14, height: 14 }), t('detailBack')]),
          h('span', { className: 'jv-crumb', key: 'crumb' }, kindLabel + ' · ' + name),
        ]),
        h('div', { className: 'jv-browse-scroll', 'data-jv-scroll': '', key: 'scroll' }, [
          h('div', { className: 'jv-browse-head', key: 'head' }, [
            (info && info.avatar) || target?.avatar
              ? h('img', { className: 'jv-browse-avatar', key: 'av', src: imageUrl((info && info.avatar) || target.avatar), alt: name, loading: 'lazy' })
              : null,
            h('div', { className: 'jv-browse-titles', key: 'tt' }, [
              h('span', { className: 'jv-browse-kind', key: 'k' }, kindLabel),
              h('span', { className: 'jv-browse-name', key: 'n' }, name),
              // 关注按钮：演员 / 片商 / 系列 / 导演 / 标签 / 番号 都能关注。
              // 番号用前缀作为关注源（0:c:SSIS = 该前缀的全部作品），所以这里传 codePrefix。
              h('span', { key: 'follow', style: { marginLeft: 8 } }, h(FollowButton, {
                kind,
                id: kind === 'code' ? codePrefix(name) : entityId,
                name: kind === 'code' ? codePrefix(name) : name,
                avatar: (info && info.avatar) || target?.avatar || '',
                type: movieType,
                followed: (followedKeys || []).includes(kind + ':' + (kind === 'code' ? codePrefix(name) : entityId)),
                onChange: onFollowChange,
                t,
              })),
              h('span', { className: 'jv-browse-source', key: 's' }, [
                mode === 'filter'
  ? t('browseExact')
  : mode === 'entity'
    ? kind === 'code'
      ? t('browseCodeIndex')
      : kind === 'list'
        ? t('browseListIndex')
        : t('browseIndex')
    : t('browseSearch'),
                info && info.videosCount ? ' · ' + t('browseWorks', { n: info.videosCount }) : '',
              ].join('')),
            ]),
            // 番号是精确匹配，不需要排序；标签与实体都支持发布时间 / 评分
            isMasked ? h('div', { className: 'jv-chips', key: 'sort', style: { marginLeft: 'auto' } },
              [['release', t('sortRelease')], ['score', t('sortScore')]].map(([value, label]) =>
                h('button', { key: value, className: 'jv-chip' + (sortBy === value ? ' active' : ''), onClick: () => setSortBy(value) }, label),
              )) : null,
          ]),
          isMasked
            ? h('div', { className: 'jv-browse-filters', key: 'filters' },
              h('div', { className: 'jv-chips' },
                [['all', t('filterAll')], ['magnets', t('filterMagnets')], ['subtitle', t('filterSubtitle')]].map(([value, label]) =>
                  h('button', { key: value, className: 'jv-chip' + (filterBy === value ? ' active' : ''), onClick: () => setFilterBy(value) }, label),
                )))
            : null,
          h('div', { className: 'jv-browse-body', key: 'body' }, [
            error ? h(ErrorBanner, { key: 'err', message: error, onRetry: () => setTick((value) => value + 1), t }) : null,
            h(MovieGrid, {
              key: 'grid',
              items,
              onOpen,
              onFavorite,
              favorites,
              t,
              loading,
              error: '',
              emptyTitle: t('browseEmpty'),
            }),
            // 滚到这里就自动翻页；按钮保留作兜底。
            hasMore ? h('div', { key: 'more', ref: sentinelRef, className: 'jv-load-more', style: { display: 'flex', justifyContent: 'center', paddingTop: 20 } },
              h('button', { className: 'jv-btn', onClick: loadMore, disabled: loading }, loading ? t('loading') : t('loadMore')),
            ) : null,
          ]),
        ]),
      ])
    }

    // ===== 多画中画放大窗 =====
    // 最多三扇窗，全部直接从同一个 <video> 的当前帧取画面（canvas.drawImage），
    // 因此暂停/拖动进度/切换清晰度时所有窗口天然共享同一帧，不需要额外的播放器实例。
    const PIP_MAX = 3
    const PIP_CHROME = 34 // 标题条 28 + 间距 4 + 视口上下边框 2
    const PIP_MIN_WIDTH = 150
    const PIP_MIN_HEIGHT = 96
    const PIP_SHAPES = [
      { id: 'rect', labelKey: 'pipShapeRect', ratio: 16 / 9 },
      { id: 'rounded', labelKey: 'pipShapeRounded', ratio: 16 / 9 },
      { id: 'circle', labelKey: 'pipShapeCircle', ratio: 1 },
      { id: 'portrait', labelKey: 'pipShapePortrait', ratio: 9 / 16 },
    ]
    const pipShapeById = (id) => PIP_SHAPES.find((item) => item.id === id) || PIP_SHAPES[0]
    const clampPip = (value, min, max) => Math.min(Math.max(value, min), max)

    function PipCanvas({ getVideo, region, zoom, panX, panY, fit, t }) {
      const canvasRef = useRef(null)
      const inputsRef = useRef({ region, zoom, panX, panY, fit })
      inputsRef.current = { region, zoom, panX, panY, fit }
      const [ready, setReady] = useState(false)
      const readyRef = useRef(false)
      const hasFrameRef = useRef(false)
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas) return undefined
        const ctx = canvas.getContext('2d')
        let stopped = false
        let raf = 0
        let last = 0
        const draw = () => {
          if (stopped || !ctx) return
          const rect = canvas.getBoundingClientRect()
          if (!rect.width || !rect.height) return
          const dpr = Math.min(2, window.devicePixelRatio || 1)
          const pixelWidth = Math.max(1, Math.round(rect.width * dpr))
          const pixelHeight = Math.max(1, Math.round(rect.height * dpr))
          if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
            canvas.width = pixelWidth
            canvas.height = pixelHeight
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const video = typeof getVideo === 'function' ? getVideo() : null
          const ok = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)
          if (ok) {
            ctx.clearRect(0, 0, rect.width, rect.height)
            hasFrameRef.current = true
            const state = inputsRef.current || {}
            const reg = state.region || { x: 0, y: 0, w: 1, h: 1 }
            const zoomValue = clampPip(Number(state.zoom) || 1, 1, 4)
            const cropW = Math.max(0.001, reg.w / zoomValue)
            const cropH = Math.max(0.001, reg.h / zoomValue)
            const maxPanX = Math.max(0, (reg.w - cropW) / 2)
            const maxPanY = Math.max(0, (reg.h - cropH) / 2)
            const cx = reg.x + reg.w / 2 + clampPip(Number(state.panX) || 0, -1, 1) * maxPanX
            const cy = reg.y + reg.h / 2 + clampPip(Number(state.panY) || 0, -1, 1) * maxPanY
            const sw = Math.max(1, cropW * video.videoWidth)
            const sh = Math.max(1, cropH * video.videoHeight)
            const sx = clampPip((cx - cropW / 2) * video.videoWidth, 0, Math.max(0, video.videoWidth - sw))
            const sy = clampPip((cy - cropH / 2) * video.videoHeight, 0, Math.max(0, video.videoHeight - sh))
            ctx.fillStyle = '#000'
            ctx.fillRect(0, 0, rect.width, rect.height)
            const srcAspect = sw / sh
            const destAspect = rect.width / rect.height
            let dw = rect.width
            let dh = rect.height
            if (state.fit === 'cover') {
              // 圆形 / 竖屏窗：铺满形状，裁掉多余边（圆形不会出现上下黑弓）
              if (srcAspect > destAspect) {
                dh = rect.height
                dw = dh * srcAspect
              } else {
                dw = rect.width
                dh = dw / srcAspect
              }
            } else if (srcAspect > destAspect) {
              dh = dw / srcAspect
            } else {
              dw = dh * srcAspect
            }
            const dx = (rect.width - dw) / 2
            const dy = (rect.height - dh) / 2
            try { ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh) } catch { /* ignore */ }
          }
          const showFrame = ok || hasFrameRef.current
          if (readyRef.current !== showFrame) {
            readyRef.current = showFrame
            setReady(showFrame)
          }
        }
        const loop = (now) => {
          if (stopped) return
          if (!last || now - last >= 32) {
            last = now
            draw()
          }
          raf = window.requestAnimationFrame(loop)
        }
        draw()
        raf = window.requestAnimationFrame(loop)
        return () => {
          stopped = true
          if (raf) window.cancelAnimationFrame(raf)
        }
      }, [])
      return h(React.Fragment, null, [
        h('canvas', { key: 'canvas', ref: canvasRef, className: 'jv-pip-canvas' }),
        ready ? null : h('div', { key: 'empty', className: 'jv-pip-empty' }, t('pipEmpty')),
      ])
    }

    function PipWindow({ win, index, stageRef, getVideo, onChange, onClose, onSelectRegion, onFocus, t }) {
      const gestureRef = useRef(null)
      const windowRef = useRef(null)
      const [shapeMenuOpen, setShapeMenuOpen] = useState(false)
      const shape = pipShapeById(win.shape)
      const shapeLabel = t(shape.labelKey)
      const stageHeight = stageRef.current ? stageRef.current.clientHeight : 0
      const menuAbove = stageHeight > 0 && win.top + win.height + 132 > stageHeight
      const zoomValue = clampPip(Number(win.zoom) || 1, 1, 4)
      useEffect(() => {
        if (!shapeMenuOpen) return undefined
        const onDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.jv-pip-shape-menu') || target.closest('[data-pip-shape-toggle]'))) return
          setShapeMenuOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          setShapeMenuOpen(false)
        }
        window.addEventListener('pointerdown', onDown, true)
        window.addEventListener('keydown', onKey, true)
        return () => {
          window.removeEventListener('pointerdown', onDown, true)
          window.removeEventListener('keydown', onKey, true)
        }
      }, [shapeMenuOpen])
      const beginGesture = (event, kind) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        if (event.target && typeof event.target.closest === 'function'
          && event.target.closest('button,input')) return
        const stage = stageRef.current
        if (!stage) return
        event.preventDefault()
        event.stopPropagation()
        onFocus()
        const host = event.currentTarget && typeof event.currentTarget.closest === 'function'
          ? event.currentTarget.closest('.jv-pip-host')
          : null
        const rect = (host || stage).getBoundingClientRect()
        const start = { x: event.clientX, y: event.clientY, left: win.left, top: win.top, width: win.width, height: win.height }
        gestureRef.current = { kind, start, rect, next: null, frame: 0 }
        const apply = () => {
          const gesture = gestureRef.current
          if (!gesture || !gesture.next) return
          gesture.frame = 0
          const dx = gesture.next.dx
          const dy = gesture.next.dy
          if (gesture.kind === 'move') {
            const left = clampPip(start.left + dx, 0, Math.max(0, gesture.rect.width - start.width))
            const top = clampPip(start.top + dy, 0, Math.max(0, gesture.rect.height - start.height))
            onChange({ left: Math.round(left), top: Math.round(top) })
            return
          }
          let width = Math.max(PIP_MIN_WIDTH, start.width + dx)
          let height = Math.max(PIP_MIN_HEIGHT, start.height + dy)
          width = Math.min(width, Math.max(PIP_MIN_WIDTH, gesture.rect.width - start.left))
          height = Math.min(height, Math.max(PIP_MIN_HEIGHT, gesture.rect.height - start.top))
          if (shape.id === 'circle') {
            const side = Math.max(PIP_MIN_WIDTH, Math.min(width, height - PIP_CHROME))
            width = side
            height = side + PIP_CHROME
          }
          onChange({ width: Math.round(width), height: Math.round(height) })
        }
        const onMove = (eventMove) => {
          const gesture = gestureRef.current
          if (!gesture) return
          gesture.next = { dx: eventMove.clientX - gesture.start.x, dy: eventMove.clientY - gesture.start.y }
          if (!gesture.frame) gesture.frame = window.requestAnimationFrame(apply)
        }
        const onUp = () => {
          const gesture = gestureRef.current
          if (!gesture) return
          if (gesture.frame) window.cancelAnimationFrame(gesture.frame)
          if (gesture.next) apply()
          gestureRef.current = null
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
      }
      const beginPan = (event) => {
        if (zoomValue <= 1 || (event.pointerType === 'mouse' && event.button !== 0)) return
        if (event.target && typeof event.target.closest === 'function'
          && event.target.closest('button,input')) return
        event.preventDefault()
        event.stopPropagation()
        onFocus()
        const rect = event.currentTarget.getBoundingClientRect()
        const start = { x: event.clientX, y: event.clientY, panX: Number(win.panX) || 0, panY: Number(win.panY) || 0 }
        const onMove = (eventMove) => {
          const factor = 2 / Math.max(0.001, zoomValue - 1)
          const panX = clampPip(start.panX - ((eventMove.clientX - start.x) / Math.max(1, rect.width)) * factor, -1, 1)
          const panY = clampPip(start.panY - ((eventMove.clientY - start.y) / Math.max(1, rect.height)) * factor, -1, 1)
          onChange({ panX, panY })
        }
        const onUp = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
      }
      const applyShape = (next) => {
        const stage = stageRef.current
        const host = windowRef.current && windowRef.current.closest('.jv-pip-host')
        const maxW = host ? host.clientWidth : stage ? stage.clientWidth : 1920
        const maxH = host ? host.clientHeight : stage ? stage.clientHeight : 1080
        const area = Math.max(160 * 90, Math.max(60, win.width - 2) * Math.max(45, win.height - PIP_CHROME))
        let viewportW = Math.sqrt(area * next.ratio)
        let viewportH = viewportW / next.ratio
        const maxViewportW = Math.max(80, maxW - win.left - 2)
        const maxViewportH = Math.max(60, maxH - win.top - PIP_CHROME)
        if (viewportW > maxViewportW) {
          viewportW = maxViewportW
          viewportH = viewportW / next.ratio
        }
        if (viewportH > maxViewportH) {
          viewportH = maxViewportH
          viewportW = viewportH * next.ratio
        }
        viewportW = Math.max(80, viewportW)
        viewportH = Math.max(60, viewportH)
        onChange({
          shape: next.id,
          width: Math.round(viewportW + 2),
          height: Math.round(viewportH + PIP_CHROME),
          panX: 0,
          panY: 0,
        })
      }
      return h('div', {
        ref: windowRef,
        className: 'jv-pip-window shape-' + shape.id + (zoomValue > 1 ? ' can-pan' : ''),
        style: {
          left: win.left + 'px',
          top: win.top + 'px',
          width: win.width + 'px',
          height: win.height + 'px',
          zIndex: win.z || 1,
        },
        onPointerDown: onFocus,
      }, [
        h('div', {
          className: 'jv-pip-head',
          key: 'head',
          title: t('pipHint'),
          onPointerDown: (event) => beginGesture(event, 'move'),
        }, [
          h('span', { className: 'jv-pip-title', key: 'title' }, t('pipTitle', { n: index + 1 })),
          h('div', { className: 'jv-pip-zoom', key: 'zoom' }, [
            h('input', {
              key: 'range',
              type: 'range', min: 1, max: 4, step: 0.1, value: zoomValue,
              title: t('pipZoom'),
              onChange: (event) => onChange({ zoom: Number(event.target.value) }),
            }),
            h('span', { key: 'value' }, zoomValue.toFixed(1) + '×'),
          ]),
          h('button', {
            className: 'jv-pip-btn' + (win.region ? ' active' : ''),
            key: 'region', type: 'button',
            title: win.region ? t('pipRegionActive') : t('pipRegion'),
            onClick: () => onSelectRegion(win.id),
          }, h(IconTarget, { width: 12, height: 12 })),
          h('button', {
            className: 'jv-pip-btn' + (shapeMenuOpen ? ' active' : ''), key: 'shape', type: 'button',
            title: t('pipShapeHint', { name: shapeLabel }),
            'aria-label': t('pipShape'),
            'data-pip-shape-toggle': '1',
            onClick: () => setShapeMenuOpen((open) => !open),
          }, h(IconShapes, { width: 12, height: 12 })),
          h('button', {
            className: 'jv-pip-btn', key: 'close', type: 'button',
            title: t('pipClose'),
            onClick: () => onClose(win.id),
          }, h(IconClose, { width: 12, height: 12 })),
        ]),
        shapeMenuOpen ? h('div', {
          className: 'jv-pip-shape-menu', key: 'shape-menu',
          style: menuAbove ? { top: 'auto', bottom: '32px' } : undefined,
        }, PIP_SHAPES.map((item) => (
          h('button', {
            key: item.id, type: 'button',
            className: 'jv-pip-shape-item' + (item.id === shape.id ? ' active' : ''),
            onClick: () => {
              applyShape(item)
              setShapeMenuOpen(false)
            },
          }, [
            h('span', { className: 'jv-pip-shape-dot ' + item.id, key: 'dot' }),
            h('span', { key: 'label' }, t(item.labelKey)),
          ])
        ))) : null,
        h('div', {
          className: 'jv-pip-viewport',
          key: 'viewport',
          onPointerDown: beginPan,
          onDoubleClick: () => onChange({ panX: 0, panY: 0 }),
        }, h(PipCanvas, {
          getVideo,
          region: win.region,
          zoom: win.zoom,
          panX: win.panX,
          panY: win.panY,
          fit: shape.id === 'circle' || shape.id === 'portrait' ? 'cover' : 'contain',
          t,
        })),
        h('div', {
          className: 'jv-pip-resize', key: 'resize', title: t('pipResize'),
          onPointerDown: (event) => beginGesture(event, 'resize'),
        }),
      ])
    }

    function PipRegionPicker({ stageRef, getVideo, onDone, onCancel, t }) {
      const [box, setBox] = useState(null)
      const [sizeLabel, setSizeLabel] = useState('')
      const cleanupRef = useRef(null)
      const overlayRef = useRef(null)
      const stagePoint = (event) => {
        const stage = overlayRef.current || stageRef.current
        const video = typeof getVideo === 'function' ? getVideo() : null
        if (!stage || !video) return null
        const sr = stage.getBoundingClientRect()
        const vr = video.getBoundingClientRect()
        if (!vr.width || !vr.height) return null
        const clientX = clampPip(event.clientX, vr.left, vr.right)
        const clientY = clampPip(event.clientY, vr.top, vr.bottom)
        return {
          x: clientX - sr.left,
          y: clientY - sr.top,
          videoLeft: vr.left - sr.left,
          videoTop: vr.top - sr.top,
          vw: vr.width,
          vh: vr.height,
        }
      }
      const down = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const start = stagePoint(event)
        if (!start) return
        setBox({ left: start.x, top: start.y, width: 0, height: 0 })
        setSizeLabel('')
        const move = (eventMove) => {
          const point = stagePoint(eventMove)
          if (!point) return
          if (eventMove.cancelable) eventMove.preventDefault()
          const left = Math.min(start.x, point.x)
          const top = Math.min(start.y, point.y)
          const width = Math.abs(point.x - start.x)
          const height = Math.abs(point.y - start.y)
          setBox({ left, top, width, height })
          setSizeLabel(Math.round((width / start.vw) * 100) + '% × ' + Math.round((height / start.vh) * 100) + '%')
        }
        const finish = (eventEnd) => {
          cleanup()
          const hasPoint = eventEnd && typeof eventEnd.clientX === 'number' && typeof eventEnd.clientY === 'number'
          const point = (hasPoint && stagePoint(eventEnd)) || start
          const left = Math.min(start.x, point.x)
          const top = Math.min(start.y, point.y)
          const width = Math.abs(point.x - start.x)
          const height = Math.abs(point.y - start.y)
          if (width < 8 || height < 8) {
            setBox(null)
            setSizeLabel('')
            return
          }
          const region = {
            x: clampPip((left - start.videoLeft) / start.vw, 0, 1),
            y: clampPip((top - start.videoTop) / start.vh, 0, 1),
            w: clampPip(width / start.vw, 0.02, 1),
            h: clampPip(height / start.vh, 0.02, 1),
          }
          region.w = Math.min(region.w, 1 - region.x)
          region.h = Math.min(region.h, 1 - region.y)
          onDone(region)
        }
        const cleanup = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          cleanupRef.current = null
        }
        cleanupRef.current = cleanup
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
      }
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            if (cleanupRef.current) cleanupRef.current()
            onCancel()
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => {
          window.removeEventListener('keydown', onKey, true)
          if (cleanupRef.current) cleanupRef.current()
        }
      }, [onCancel])
      return h('div', {
        className: 'jv-pip-select',
        ref: overlayRef,
        onPointerDown: down,
        onContextMenu: (event) => { event.preventDefault(); if (cleanupRef.current) cleanupRef.current(); onCancel() },
      }, [
        box ? h('div', {
          className: 'jv-pip-select-box', key: 'box',
          style: { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' },
        }, sizeLabel ? h('span', {
          className: 'jv-pip-select-size', key: 'size',
          style: { right: '4px', bottom: '4px' },
        }, sizeLabel) : null) : null,
        h('div', { className: 'jv-pip-select-hint', key: 'hint' }, t('pipRegionSelecting')),
      ])
    }

    function PipLayer({ stageRef, getVideo, windows, setWindows, docked, t }) {
      const [selectingId, setSelectingId] = useState('')
      const zRef = useRef(10)
      const focusWindow = (id) => {
        zRef.current += 1
        const z = zRef.current
        setWindows((prev) => prev.map((win) => (win.id === id && win.z !== z ? { ...win, z } : win)))
      }
      const updateWindow = (id, patch) => {
        setWindows((prev) => prev.map((win) => (win.id === id ? { ...win, ...patch } : win)))
      }
      useEffect(() => {
        const stage = stageRef.current
        if (docked || !stage || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(() => {
          const maxW = stage.clientWidth
          const maxH = stage.clientHeight
          if (!maxW || !maxH) return
          setWindows((prev) => {
            let changed = false
            const next = prev.map((win) => {
              const width = Math.min(win.width, Math.max(PIP_MIN_WIDTH, maxW))
              const height = Math.min(win.height, Math.max(PIP_MIN_HEIGHT, maxH))
              const left = clampPip(win.left, 0, Math.max(0, maxW - width))
              const top = clampPip(win.top, 0, Math.max(0, maxH - height))
              if (left !== win.left || top !== win.top || width !== win.width || height !== win.height) changed = true
              return { ...win, left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) }
            })
            return changed ? next : prev
          })
        })
        observer.observe(stage)
        return () => observer.disconnect()
      }, [docked])
      return h('div', { className: 'jv-pip-layer' }, [
        windows.map((win, index) => h(PipWindow, {
          key: win.id,
          win,
          index,
          stageRef,
          getVideo,
          onChange: (patch) => updateWindow(win.id, patch),
          onClose: (id) => setWindows((prev) => prev.filter((item) => item.id !== id)),
          onSelectRegion: (id) => setSelectingId(id),
          onFocus: () => focusWindow(win.id),
          t,
        })),
        selectingId ? h(PipRegionPicker, {
          key: 'region-picker',
          stageRef,
          getVideo,
          t,
          onCancel: () => setSelectingId(''),
          onDone: (region) => {
            updateWindow(selectingId, { region, panX: 0, panY: 0 })
            setSelectingId('')
          },
        }) : null,
      ])
    }

    // ===== 播放器 =====

    function PlayerOverlay({ url, kind, title, poster, onClose, t, proxy, code, persistKey, driveFile, hasPrev, hasNext, onPrev, onNext }) {
      const containerRef = useRef(null)
      const stageRef = useRef(null)
      const artRef = useRef(null)
      const pipHostRef = useRef(null)
      const hlsRef = useRef(null)
      const subtitleInputRef = useRef(null)
      const subtitleObjectRef = useRef('')
      const subtitleNameRef = useRef('')
      const subtitleOnRef = useRef(false)
      const pendingSubtitleRef = useRef(null)
      const lastSubtitleRef = useRef(null)
      const driveUploadSeq = useRef(0)
      const resumeAppliedRef = useRef(false)
      const autoSubtitleAppliedRef = useRef(false)
      const lastProgressSaveRef = useRef(0)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [subtitleName, setSubtitleName] = useState('')
      const [subtitleError, setSubtitleError] = useState('')
      const [subtitleOn, setSubtitleOn] = useState(false)
      const [subtitleStyle, setSubtitleStyle] = useState(() => readSubtitleStyle())
      const [subSettingsOpen, setSubSettingsOpen] = useState(false)
      const [driveSubtitle, setDriveSubtitle] = useState({ status: '', name: '', error: '' })
      const [subSearchOpen, setSubSearchOpen] = useState(false)
      const [subQuery, setSubQuery] = useState('')
      const [subResults, setSubResults] = useState([])
      const [subSearching, setSubSearching] = useState(false)
      const [subSearchError, setSubSearchError] = useState('')
      const [subLoadingToken, setSubLoadingToken] = useState('')
      const [resumeNotice, setResumeNotice] = useState('')
      const [pipWindows, setPipWindows] = useState([])
      const [pipHost, setPipHost] = useState(null)
      const pipSeqRef = useRef(0)
      const subSearchSeq = useRef(0)
      const searchCode = code || detectMovieCode(title)
      const mediaKey = persistKey || (code ? 'movie:' + code : title ? 'media:' + title : '')
      const persistEnabled = Boolean(mediaKey && !mediaKey.startsWith('preview:'))
      // 播放器层是独立常驻容器：面板切走时只换几何，元素本身一动不动。
      const mode = usePlayerMode()
      const docked = KEEPALIVE_READY && mode === 'dock'

      useEffect(() => {
        playerAlive += 1
        if (isPanelActive()) setPlayerMode('full')
        syncFollow()
        return () => {
          playerAlive -= 1
          if (playerAlive <= 0) {
            playerAlive = 0
            setPlayerMode('full')
          }
          syncFollow()
        }
      }, [])

      // 几何必须在绘制前给好：否则首帧会按 CSS 兜底的 inset:0 铺满视口闪一下。
      useLayoutEffect(() => { syncFollow() })

      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape' || !ownsEvent(event)) return
          if (subSettingsOpen && !docked) {
            setSubSettingsOpen(false)
            return
          }
          if (subSearchOpen && !docked) {
            setSubSearchOpen(false)
            return
          }
          if (docked) {
            setPlayerMode('full')
            focusPanel()
            return
          }
          onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose, subSearchOpen, subSettingsOpen, docked])

      useEffect(() => {
        if (docked) setSubSettingsOpen(false)
      }, [docked])

      useEffect(() => {
        if (!subSettingsOpen) return undefined
        const onDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.jv-sub-settings') || target.closest('[data-jv-sub-settings-toggle]'))) return
          setSubSettingsOpen(false)
        }
        window.addEventListener('pointerdown', onDown, true)
        return () => window.removeEventListener('pointerdown', onDown, true)
      }, [subSettingsOpen])

      useEffect(() => {
        const container = containerRef.current
        if (!container || !url) return undefined
        let cancelled = false
        setPipHost(null)
        let art = null
        let hls = null
        setError('')
        setSubtitleError('')
        setSubtitleName('')
        setSubtitleOn(false)
        setDriveSubtitle({ status: '', name: '', error: '' })
        setSubSearchOpen(false)
        setSubResults([])
        setSubSearchError('')
        setSubSearching(false)
        setSubLoadingToken('')
        setResumeNotice('')
        resumeAppliedRef.current = false
        autoSubtitleAppliedRef.current = false
        lastProgressSaveRef.current = 0
        subSearchSeq.current += 1
        const savedSubtitle = persistEnabled ? getMediaSubtitle(mediaKey) : null
        const savedProgress = persistEnabled ? getMediaProgress(mediaKey) : null
        subtitleNameRef.current = ''
        subtitleOnRef.current = false
        pendingSubtitleRef.current = null
        lastSubtitleRef.current = null
        driveUploadSeq.current += 1
        setLoading(true)
        if (subtitleObjectRef.current) {
          try { URL.revokeObjectURL(subtitleObjectRef.current) } catch { /* ignore */ }
          subtitleObjectRef.current = ''
        }
        const isHls = kind === 'hls' || /\.m3u8(?:$|\?)/i.test(url)
        const isDirectProxy = proxy === 'none' || String(url || '').startsWith('/plugins/dsh-jav/')
        const source = isHls ? (isDirectProxy ? url : streamUrl(url)) : url
        const resolvedSource = absoluteMediaUrl(source)
        const playerType = isHls ? 'm3u8' : (kind === 'mp4' ? 'mp4' : '')
        let qualityMounted = false
        const init = async () => {
          try {
            const [ArtplayerCtor, Hls] = await Promise.all([
              loadArtplayerScript(),
              isHls ? loadHlsScript() : Promise.resolve(null),
            ])
            if (cancelled) return
            const controls = [{
              name: 'jv-subtitle',
              position: 'right',
              index: 10,
              html: '<span style="font-size:12px;font-weight:700;letter-spacing:.02em">CC</span>',
              tooltip: t('loadSubtitle'),
              click: () => {
                if (subtitleNameRef.current && artRef.current && artRef.current.subtitle) {
                  const next = !subtitleOnRef.current
                  artRef.current.subtitle.show = next
                  subtitleOnRef.current = next
                  setSubtitleOn(next)
                } else if (subtitleInputRef.current) {
                  subtitleInputRef.current.click()
                }
              },
            }]
            // 清晰度选择：hls.js 解析出多档后，往控制条挂一个原生 selector。
            // 不用 Artplayer 自带的 quality/switchQuality —— 它们由 defineProperty
            // 定义（writable/configurable 均为 false），改不动，且默认会整段重载视频。
            const mountQualityControl = () => {
              const instance = hlsRef.current
              const player = artRef.current
              if (cancelled || !instance || !player || !player.controls) return
              const levels = Array.isArray(instance.levels) ? instance.levels : []
              if (levels.length < 2) return
              const labelOf = (level, index) => {
                const height = Number(level?.height) || 0
                if (height) return height + 'P'
                // surrit 等源的 master playlist 不一定写 RESOLUTION，退而从
                // 子 playlist 路径（.../720p/video.m3u8）推断档位。
                const uri = String((level?.url && level.url[0]) || '')
                const named = uri.match(/(\d{3,4})p/i)
                if (named) return named[1] + 'P'
                const kbps = Math.round((Number(level?.bitrate) || 0) / 1000)
                return kbps ? kbps + 'K' : t('sourceLine', { n: index + 1 })
              }
              // 同一档位可能有多条 variant（只差码率），只留码率最高的一条。
              const unique = new Map()
              levels.forEach((level, index) => {
                const label = labelOf(level, index)
                const bitrate = Number(level?.bitrate) || 0
                const height = Number(level?.height) || 0
                const current = unique.get(label)
                if (!current || bitrate > current.bitrate) unique.set(label, { label, index, bitrate, height })
              })
              const options = [...unique.values()]
                .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate))
                .map((item) => ({ html: item.label, url: String(item.index) }))
              if (options.length < 2) return
              const selector = [{ html: t('qualityAuto'), url: 'auto', default: true }, ...options]
              if (qualityMounted) {
                try { player.controls.update({ name: 'jv-quality', html: t('qualityAuto'), selector }) } catch { /* ignore */ }
                return
              }
              try {
                player.controls.add({
                  name: 'jv-quality',
                  position: 'right',
                  index: 9,
                  html: t('qualityAuto'),
                  tooltip: t('quality'),
                  selector,
                  onSelect: (item) => {
                    const target = hlsRef.current
                    if (target) {
                      if (item.url === 'auto') target.currentLevel = -1
                      else {
                        const level = Number(item.url)
                        if (Number.isFinite(level)) target.currentLevel = level
                      }
                    }
                    return item.html
                  },
                })
                qualityMounted = true
              } catch { /* 播放器不支持自定义控件时静默降级为自动码率 */ }
            }
            art = new ArtplayerCtor({
              container,
              url: resolvedSource,
              type: playerType,
              poster: poster ? imageUrl(poster) : '',
              title: title || t('playerTitle'),
              volume: 0.8,
              autoplay: true,
              pip: true,
              fullscreen: true,
              fullscreenWeb: true,
              setting: true,
              playbackRate: true,
              // 关掉常驻的迷你进度条：它会在画面最底部一直压一条灰槽，
              // 不随控制条淡出，看着像多出来的一道横线。进度条回到控制条内。
              miniProgressBar: false,
              mutex: true,
              backdrop: true,
              playsInline: true,
              airplay: true,
              theme: '#fe628e',
              lang: 'zh-cn',
              controls,
              customType: isHls ? {
                m3u8: (video, src) => {
                  // 不要先看 canPlayType：桌面 Chrome/Electron 对
                  // application/vnd.apple.mpegurl 会返回 "maybe"，但它没有原生
                  // HLS 解码器，直接 video.src 会报 MEDIA_ERR_SRC_NOT_SUPPORTED
                  // （大文件走 HLS 时就是这里黑屏/加载失败）。有 MSE 时优先 hls.js，
                  // 只有 Safari/iOS 这类没有 MSE 的浏览器才回退原生 HLS。
                  if (Hls && Hls.isSupported()) {
                    try { if (hls) hls.destroy() } catch { /* ignore */ }
                    hls = new Hls({
                      enableWorker: true,
                      lowLatencyMode: false,
                      capLevelToPlayerSize: true,
                      maxBufferLength: 30,
                    })
                    hlsRef.current = hls
                    hls.loadSource(absoluteMediaUrl(src))
                    hls.attachMedia(video)
                    hls.on(Hls.Events.MANIFEST_PARSED, () => {
                      if (!cancelled) setLoading(false)
                      mountQualityControl()
                    })
                    hls.on(Hls.Events.ERROR, (_event, data) => {
                      if (data && data.fatal && !cancelled) {
                        setLoading(false)
                        setError(t('playerError') + (data.details ? '：' + data.details : ''))
                      }
                    })
                    return
                  }
                  if (video.canPlayType('application/vnd.apple.mpegurl')) {
                    video.src = src
                    return
                  }
                  setError('HLS is not supported in this browser')
                  setLoading(false)
                },
              } : {},
            })
            artRef.current = art
            // 画中画窗口的 DOM 宿主挂在 Artplayer 根节点内：原生全屏时整个
            // .art-video-player 进入全屏，窗口跟着进；平时也保持相同坐标系。
            try {
              const playerRoot = (art.template && art.template.$player) || container
              const host = document.createElement('div')
              host.className = 'jv-pip-host'
              playerRoot.appendChild(host)
              pipHostRef.current = host
              setPipHost(host)
            } catch { /* ignore */ }
            const persistProgress = () => {
              if (!persistEnabled) return
              const video = art?.video
              if (!video) return
              const duration = Number(video.duration)
              const current = Number(video.currentTime)
              if (!Number.isFinite(duration) || !Number.isFinite(current) || duration <= 0 || video.ended) return
              saveMediaProgress(mediaKey, current, duration)
              lastProgressSaveRef.current = Date.now()
            }
            art.on('video:timeupdate', () => {
              if (!persistEnabled) return
              if (Date.now() - lastProgressSaveRef.current < 5000) return
              persistProgress()
            })
            art.on('video:pause', persistProgress)
            art.on('video:ended', () => {
              if (persistEnabled) clearMediaProgress(mediaKey)
            })
            const ready = () => {
              if (cancelled) return
              setLoading(false)
              if (!resumeAppliedRef.current) {
                resumeAppliedRef.current = true
                const video = art?.video
                const duration = Number(video?.duration)
                if (
                  savedProgress &&
                  Number.isFinite(duration) &&
                  duration > 0 &&
                  savedProgress.time > 5 &&
                  savedProgress.time < duration - 10
                ) {
                  try {
                    video.currentTime = savedProgress.time
                    setResumeNotice(t('resumeFrom', { time: formatClock(savedProgress.time * 1000) }))
                    setTimeout(() => {
                      if (!cancelled) setResumeNotice('')
                    }, 4000)
                  } catch {
                    /* ignore */
                  }
                }
              }
              if (!autoSubtitleAppliedRef.current) {
                autoSubtitleAppliedRef.current = true
                // 115 视频优先读取同目录同名 .srt：云下载完成后自动保存的字幕就在这里。
                // 读不到再回退到本机 localStorage 里上次手动加载的字幕。
                const loadInitialSubtitle = async () => {
                  if (cancelled) return
                  if (driveFile?.fileId) {
                    try {
                      const data = await api('/api/115/subtitles/file?fileId=' + encodeURIComponent(driveFile.fileId))
                      const remote = data?.subtitle
                      if (!cancelled && remote?.content) {
                        await applySubtitleText(remote.content, remote.name || 'subtitle.srt', '115-file', true, remote.format)
                        return
                      }
                    } catch { /* 115 字幕不存在/读取失败时继续用本地缓存 */ }
                  }
                  if (!cancelled && savedSubtitle) {
                    await applySubtitleText(savedSubtitle.text, savedSubtitle.name, savedSubtitle.source || 'saved', false)
                  }
                }
                loadInitialSubtitle().catch(() => { /* ignore */ })
              }
              const pending = pendingSubtitleRef.current
              if (pending && art && art.subtitle && typeof art.subtitle.switch === 'function') {
                art.subtitle.switch(pending.url, { name: pending.name, type: 'vtt' })
                  .then(() => {
                    if (!cancelled) {
                      art.subtitle.show = true
                      pendingSubtitleRef.current = null
                    }
                  })
                  .catch(() => { /* ignore */ })
              }
            }
            art.on('ready', ready)
            art.on('video:canplay', ready)
            art.on('video:error', () => {
              if (!cancelled) {
                setLoading(false)
                setError(t('playerError'))
              }
            })
          } catch (err) {
            if (!cancelled) {
              setLoading(false)
              setError(err?.message || t('playerError'))
            }
          }
        }
        init()
        return () => {
          cancelled = true
          try {
            const video = art?.video
            const duration = Number(video?.duration)
            const current = Number(video?.currentTime)
            if (persistEnabled && Number.isFinite(duration) && Number.isFinite(current) && duration > 0 && current > 0 && !video?.ended) {
              saveMediaProgress(mediaKey, current, duration)
            }
          } catch {
            /* ignore */
          }
          try {
            const host = pipHostRef.current
            if (host && host.parentNode) host.parentNode.removeChild(host)
            pipHostRef.current = null
          } catch { /* ignore */ }
          try { if (art) art.destroy() } catch { /* ignore */ }
          try { if (hls) hls.destroy() } catch { /* ignore */ }
          try { if (hlsRef.current) hlsRef.current.destroy() } catch { /* ignore */ }
          hlsRef.current = null
          artRef.current = null
          if (subtitleObjectRef.current) {
            try { URL.revokeObjectURL(subtitleObjectRef.current) } catch { /* ignore */ }
            subtitleObjectRef.current = ''
          }
        }
      }, [url, kind, poster, proxy, t])

      const saveSubtitleTo115 = async (payload) => {
        if (!driveFile?.fileId || !payload?.text) return
        const seq = ++driveUploadSeq.current
        setDriveSubtitle({ status: 'saving', name: '', error: '' })
        try {
          const sourceFormat = String(payload.format || 'srt').toLowerCase()
          const format = sourceFormat === 'vtt' ? 'srt' : sourceFormat
          const content = sourceFormat === 'vtt' ? subtitleToSrt(payload.text) : payload.text
          const data = await api('/api/115/subtitles/save', {
            method: 'POST',
            body: JSON.stringify({ fileId: driveFile.fileId, parentId: driveFile.parentId, content, format }),
          })
          if (seq !== driveUploadSeq.current) return
          setDriveSubtitle({
            status: data?.skipped ? 'skipped' : 'saved',
            name: data?.name || '',
            error: '',
          })
        } catch (err) {
          if (seq !== driveUploadSeq.current) return
          setDriveSubtitle({ status: 'error', name: '', error: err?.message || String(err) })
        }
      }

      const applySubtitleText = async (text, name, source = 'local', persist = true, format = '') => {
        const raw = String(text || '')
        if (/<html|<!doctype/i.test(raw)) throw new Error('invalid subtitle')
        const vtt = subtitleToVtt(raw)
        if (!/^\s*WEBVTT/i.test(vtt) || !vtt.includes('-->')) throw new Error('invalid subtitle')
        const objectUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
        if (subtitleObjectRef.current) {
          try { URL.revokeObjectURL(subtitleObjectRef.current) } catch { /* ignore */ }
        }
        subtitleObjectRef.current = objectUrl
        const art = artRef.current
        if (art && art.subtitle && typeof art.subtitle.switch === 'function') {
          await art.subtitle.switch(objectUrl, { name, type: 'vtt' })
          art.subtitle.show = true
        } else {
          pendingSubtitleRef.current = { url: objectUrl, name }
        }
        setSubtitleName(name)
        setSubtitleOn(true)
        subtitleNameRef.current = name
        subtitleOnRef.current = true
        if (persist && persistEnabled) saveMediaSubtitle(mediaKey, raw, name, source)
        if (persist) {
          autoSubtitleAppliedRef.current = true
          const resolvedFormat = String(format || subtitleFormatFromName(name)).toLowerCase()
          lastSubtitleRef.current = { text: raw, name, format: resolvedFormat }
          if (driveFile?.fileId && source !== '115-file') saveSubtitleTo115(lastSubtitleRef.current)
        }
      }

      const handleSubtitleFile = async (event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        setSubtitleError('')
        try {
          await applySubtitleText(await file.text(), file.name, 'local', true, subtitleFormatFromName(file.name))
        } catch (err) {
          setSubtitleError(t('subtitleLoadError') + (err?.message ? '：' + err.message : ''))
        }
      }

      const searchOnlineSubtitles = async (value) => {
        const query = String(value || '').trim()
        if (!query) {
          setSubSearchError(t('onlineSubtitleNoCode'))
          return
        }
        const seq = ++subSearchSeq.current
        setSubSearching(true)
        setSubSearchError('')
        setSubResults([])
        let total = 0
        const errors = []
        const run = (source) => api(
          '/api/subtitles/search?code=' + encodeURIComponent(query) + '&source=' + source,
        ).then((data) => {
          if (seq !== subSearchSeq.current) return []
          const items = Array.isArray(data?.items) ? data.items : []
          total += items.length
          if (items.length) setSubResults((prev) => mergeSubResults(prev, items))
          if (data?.errors && data.errors.length) errors.push(...data.errors)
          return items
        }).catch((err) => {
          errors.push(err?.message || String(err))
          return []
        })
        const first = run('xunlei')
        const second = run('subtitlecat')
        await Promise.allSettled([first, second])
        if (seq !== subSearchSeq.current) return
        setSubSearching(false)
        setSubSearchError(total ? '' : errors.join('；'))
      }

      const openSubtitleSearch = () => {
        const initial = searchCode || title || ''
        setSubSearchOpen(true)
        setSubQuery(initial)
        setSubSearchError('')
        setSubResults([])
        if (initial) searchOnlineSubtitles(initial)
      }

      const loadOnlineSubtitle = async (item) => {
        if (!item?.token || subLoadingToken) return
        setSubLoadingToken(item.token)
        setSubtitleError('')
        try {
          const data = await api('/api/subtitles/fetch?token=' + encodeURIComponent(item.token))
          await applySubtitleText(
            data.content,
            data.filename || item.title || 'subtitle.srt',
            item.source || 'online',
            true,
            item.format || data.format || 'srt',
          )
          setSubSearchOpen(false)
        } catch (err) {
          setSubtitleError(t('subtitleLoadError') + (err?.message ? '：' + err.message : ''))
        } finally {
          setSubLoadingToken('')
        }
      }

      const toggleSubtitle = () => {
        if (!subtitleName) {
          if (subtitleInputRef.current) subtitleInputRef.current.click()
          return
        }
        const art = artRef.current
        const next = !subtitleOn
        if (art && art.subtitle) art.subtitle.show = next
        subtitleOnRef.current = next
        setSubtitleOn(next)
      }

      const updateSubtitleStyle = (patch) => {
        setSubtitleStyle((prev) => {
          const next = clampSubtitleStyle({ ...prev, ...patch })
          writeSubtitleStyle(next)
          return next
        })
      }

      const addPipWindow = () => {
        setPipWindows((prev) => {
          if (prev.length >= PIP_MAX) return prev
          const stage = stageRef.current
          const stageW = stage ? stage.clientWidth : 960
          const stageH = stage ? stage.clientHeight : 540
          const width = Math.max(PIP_MIN_WIDTH, Math.min(300, stageW - 24))
          let height = Math.round(Math.max(PIP_MIN_HEIGHT, (width - 2) * 9 / 16 + PIP_CHROME))
          height = Math.min(height, Math.max(PIP_MIN_HEIGHT, stageH - 24))
          const index = prev.length
          const columns = stageW >= 760 ? 2 : 1
          let left = 16 + (index % columns) * (width + 14)
          let top = 16 + Math.floor(index / columns) * (height + 14)
          left = clampPip(left, 8, Math.max(8, stageW - width - 8))
          top = clampPip(top, 8, Math.max(8, stageH - height - 8))
          pipSeqRef.current += 1
          return [...prev, {
            id: 'pip-' + pipSeqRef.current,
            region: null,
            zoom: 1,
            panX: 0,
            panY: 0,
            shape: 'rect',
            left: Math.round(left),
            top: Math.round(top),
            width: Math.round(width),
            height: Math.round(height),
            z: 10 + index,
          }]
        })
      }

      // 停靠态的条就是拖拽把手：按住可移动窗口，双击恢复全屏。
      // 拖过之后紧跟的那次 click 会被吞掉，否则「点标题跳回面板」会在拖完时误触发。
      const bar = h('div', {
        className: 'jv-player-bar',
        key: 'bar',
        onPointerDown: docked ? (event) => onDockPointerDown(event, 'move') : undefined,
        onDoubleClick: docked ? () => { setPlayerMode('full'); focusPanel() } : undefined,
        title: docked ? t('playerDockHint') : undefined,
      }, [
        h('button', {
          className: 'jv-icon-btn', key: 'back',
          onClick: () => { if (docked) { setPlayerMode('full'); focusPanel() } else onClose() },
          title: docked ? t('playerBackToPanel') : t('playerClose'),
        }, h(IconArrowLeft, { width: 17, height: 17 })),
        h('div', {
          className: 'jv-player-heading', key: 'heading',
          onClick: docked
            ? () => { if (dockWasDragged()) return; setPlayerMode('full'); focusPanel() }
            : undefined,
          style: docked ? { cursor: 'pointer' } : undefined,
          title: docked ? t('playerKeeping') : undefined,
        }, [
          h('div', { className: 'jv-player-title', key: 'title' }, title || t('playerTitle')),
          subtitleName
            ? h('div', { className: 'jv-player-sub', key: 'sub' }, subtitleName)
            : subtitleError
              ? h('div', { className: 'jv-player-sub', key: 'err', style: { color: '#fca5a5' } }, subtitleError)
              : null,
          driveFile && driveSubtitle.status
            ? h('div', {
                className: 'jv-player-sub',
                key: 'driveSub',
                style: {
                  color: driveSubtitle.status === 'error' ? '#fca5a5' : driveSubtitle.status === 'saved' ? '#86efac' : '#94a3b8',
                },
              }, [
                h('span', { key: 't' },
                  driveSubtitle.status === 'saving'
                    ? t('subtitleSavingTo115')
                    : driveSubtitle.status === 'saved'
                      ? (driveSubtitle.name ? t('subtitleSavedTo115Name', { name: driveSubtitle.name }) : t('subtitleSavedTo115'))
                      : driveSubtitle.status === 'skipped'
                        ? t('subtitleSave115Skipped')
                        : t('subtitleSave115Failed') + (driveSubtitle.error ? '：' + driveSubtitle.error : '')),
                driveSubtitle.status === 'error' && lastSubtitleRef.current
                  ? h('button', {
                      className: 'jv-link-btn', key: 'retry', type: 'button',
                      style: { marginLeft: 6, padding: 0, border: 0, background: 'none', color: '#93c5fd', cursor: 'pointer', fontSize: 'inherit' },
                      onClick: () => saveSubtitleTo115(lastSubtitleRef.current),
                    }, t('subtitleSave115Retry'))
                  : null,
              ])
            : null,
        ]),
        h('div', { className: 'jv-player-actions', key: 'actions' }, [
          hasPrev || hasNext ? h('div', { className: 'jv-player-nav jv-player-optional', key: 'nav' }, [
            hasPrev ? h('button', { className: 'jv-pill', key: 'prev', type: 'button', title: t('playPrev'), onClick: onPrev }, t('playPrev')) : null,
            hasNext ? h('button', { className: 'jv-pill', key: 'next', type: 'button', title: t('playNext'), onClick: onNext }, t('playNext')) : null,
          ]) : null,
          h('button', {
            className: 'jv-pill jv-player-optional', key: 'onlineSub', title: t('onlineSubtitleHint'),
            onClick: openSubtitleSearch,
          }, [h(IconSearch, { key: 'i', width: 12, height: 12 }), t('onlineSubtitle')]),
          h('button', {
            className: 'jv-pill jv-player-optional', key: 'loadSub', title: t('loadSubtitle'),
            onClick: () => { if (subtitleInputRef.current) subtitleInputRef.current.click() },
          }, [h(IconUpload, { key: 'i', width: 12, height: 12 }), t('subtitle')]),
          subtitleName ? h('button', {
            className: 'jv-pill jv-player-optional' + (subtitleOn ? ' active' : ''), key: 'toggleSub',
            onClick: toggleSubtitle,
          }, [h(IconSubtitle, { key: 'i', width: 12, height: 12 }), subtitleOn ? t('subtitleOn') : t('subtitleOff')]) : null,
          h('button', {
            className: 'jv-pill jv-player-optional' + (subSettingsOpen ? ' active' : ''), key: 'subSettings',
            type: 'button', title: t('subtitleSettings'),
            'data-jv-sub-settings-toggle': '1',
            onClick: () => setSubSettingsOpen((open) => !open),
          }, [h(IconSettings, { key: 'i', width: 12, height: 12 }), t('subtitleSettings')]),
          createPortal ? h('button', {
            className: 'jv-pill jv-player-optional' + (pipWindows.length ? ' active' : ''), key: 'pip',
            type: 'button',
            title: pipWindows.length >= PIP_MAX ? t('pipLimit') : t('pipAddHint'),
            disabled: pipWindows.length >= PIP_MAX,
            onClick: addPipWindow,
          }, [
            h(IconPip, { key: 'i', width: 12, height: 12 }),
            t('pipButton') + (pipWindows.length ? ' ' + pipWindows.length + '/' + PIP_MAX : ''),
          ]) : null,
          KEEPALIVE_READY ? h('button', {
            className: 'jv-icon-btn', key: 'dock', type: 'button',
            title: docked ? t('playerExpand') : t('playerDock'),
            'aria-label': docked ? t('playerExpand') : t('playerDock'),
            onClick: () => setPlayerMode(docked ? 'full' : 'dock'),
          }, h('svg', {
            viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true, fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
          }, docked
            ? [h('path', { key: 'a', d: 'M2 6.5V2.5h4' }), h('path', { key: 'b', d: 'M14 9.5v4H10' }), h('path', { key: 'c', d: 'M2.5 2.5 6 6' }), h('path', { key: 'd', d: 'M13.5 13.5 10 10' })]
            : [h('rect', { key: 'a', x: 1.4, y: 2.4, width: 13.2, height: 11.2, rx: 1.8 }), h('rect', { key: 'b', x: 7.4, y: 8, width: 6.2, height: 4.6, rx: 1, fill: 'currentColor', stroke: 'none' })])) : null,
          h('button', { className: 'jv-icon-btn', key: 'close', onClick: onClose, title: t('playerClose') }, h(IconClose, { width: 17, height: 17 })),
        ]),
        h('input', {
          key: 'subtitleInput',
          ref: subtitleInputRef,
          className: 'jv-subtitle-input',
          type: 'file',
          accept: '.srt,.vtt,text/vtt,application/x-subrip',
          onChange: handleSubtitleFile,
        }),
      ])
      const overlay = h('div', { className: 'jv-player' + (docked ? ' is-dock' : ''), key: 'player' }, [
        bar,
        subSettingsOpen && !docked ? h('div', { className: 'jv-sub-settings', key: 'subSettings' }, [
          h('div', { className: 'jv-sub-settings-head', key: 'head' }, [
            h('b', { className: 'jv-sub-settings-title', key: 'title' }, t('subtitleSettings')),
            h('button', {
              className: 'jv-icon-btn', key: 'close', type: 'button',
              title: t('playerClose'), onClick: () => setSubSettingsOpen(false),
            }, h(IconClose, { width: 15, height: 15 })),
          ]),
          h('div', { className: 'jv-sub-settings-row', key: 'size' }, [
            h('div', { className: 'jv-sub-settings-label', key: 'label' }, [
              h('span', { key: 'l' }, t('subtitleFontSize')),
              h('b', { key: 'v' }, subtitleStyle.fontSize + 'px'),
            ]),
            h('input', {
              key: 'range', type: 'range',
              min: SUBTITLE_FONT_RANGE[0], max: SUBTITLE_FONT_RANGE[1], step: 1,
              value: subtitleStyle.fontSize,
              onChange: (event) => updateSubtitleStyle({ fontSize: Number(event.target.value) }),
            }),
          ]),
          h('div', { className: 'jv-sub-settings-row', key: 'bottom' }, [
            h('div', { className: 'jv-sub-settings-label', key: 'label' }, [
              h('span', { key: 'l' }, t('subtitleBottom')),
              h('b', { key: 'v' }, subtitleStyle.bottom + 'px'),
            ]),
            h('input', {
              key: 'range', type: 'range',
              min: SUBTITLE_BOTTOM_RANGE[0], max: SUBTITLE_BOTTOM_RANGE[1], step: 2,
              value: subtitleStyle.bottom,
              onChange: (event) => updateSubtitleStyle({ bottom: Number(event.target.value) }),
            }),
          ]),
          h('div', { className: 'jv-sub-settings-preview', key: 'preview' }, [
            h('span', { key: 'text', style: { fontSize: subtitleStyle.fontSize + 'px' } }, t('subtitlePreview')),
          ]),
          h('div', { className: 'jv-sub-settings-foot', key: 'foot' }, [
            h('span', { className: 'jv-sub-settings-hint', key: 'hint' }, t('subtitleSettingsHint')),
            h('button', {
              className: 'jv-pill', key: 'reset', type: 'button',
              onClick: () => updateSubtitleStyle(SUBTITLE_STYLE_DEFAULT),
            }, t('subtitleReset')),
          ]),
        ]) : null,
        h('div', { className: 'jv-player-stage artplayer-stage', key: 'stage', ref: stageRef }, [
          h('div', {
            className: 'jv-artplayer', key: 'artplayer', ref: containerRef,
            style: {
              '--jv-subtitle-size': subtitleStyle.fontSize + 'px',
              '--jv-subtitle-bottom': subtitleStyle.bottom + 'px',
            },
          }),
          resumeNotice ? h('div', { className: 'jv-player-resume', key: 'resume' }, resumeNotice) : null,
          loading ? h('div', { className: 'jv-player-loading', key: 'load' }, [h(Spinner, { key: 's' }), h('span', { key: 't' }, t('playerLoading'))]) : null,
          error ? h('div', { className: 'jv-player-error', key: 'err' }, [
            h('h3', { key: 't' }, t('playerError')),
            h('p', { key: 'p' }, String(error)),
            h('p', { key: 'h', style: { marginTop: 6, color: '#8d837a' } }, kind ? t('onlinePlayerHint') : t('playerHint')),
          ]) : null,
          subSearchOpen ? h('div', { className: 'jv-sub-search', key: 'subSearch' }, [
            h('div', { className: 'jv-sub-search-head', key: 'head' }, [
              h('b', { key: 't' }, t('onlineSubtitleTitle')),
              h('button', {
                className: 'jv-icon-btn', key: 'close', type: 'button',
                title: t('playerClose'), onClick: () => setSubSearchOpen(false),
              }, h(IconClose, { width: 16, height: 16 })),
            ]),
            h('div', { className: 'jv-sub-search-row', key: 'row' }, [
              h('input', {
                className: 'jv-sub-search-input', key: 'input', value: subQuery,
                placeholder: t('onlineSubtitlePlaceholder'),
                onChange: (event) => setSubQuery(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') searchOnlineSubtitles(subQuery) },
              }),
              h('button', {
                className: 'jv-btn primary', key: 'go', type: 'button',
                disabled: subSearching || !subQuery.trim(),
                onClick: () => searchOnlineSubtitles(subQuery),
              }, subSearching ? t('onlineSubtitleSearching') : t('onlineSubtitleSearch')),
            ]),
            h('div', { className: 'jv-sub-search-hint', key: 'hint' }, [
              h('span', { key: 'base' }, t('onlineSubtitleHint')),
              driveFile ? h('span', { key: 'drive', style: { display: 'block', marginTop: 2, color: '#86efac' } }, t('subtitleSave115AutoHint')) : null,
            ].filter(Boolean)),
            subSearchError ? h('div', { className: 'jv-sub-search-error', key: 'searchError' }, subSearchError) : null,
            subSearching ? h('div', { className: 'jv-sub-search-empty', key: 'searching' }, [
              h(Spinner, { key: 's' }),
              h('span', { key: 't' }, t('onlineSubtitleSearching')),
            ]) : null,
            !subSearching && !subSearchError && !subResults.length
              ? h('div', { className: 'jv-sub-search-empty', key: 'empty' }, t('onlineSubtitleEmpty'))
              : null,
            subResults.length ? h('div', { className: 'jv-sub-search-list', key: 'list' }, subResults.map((item, index) =>
              h('button', {
                className: 'jv-sub-result' + (subLoadingToken === item.token ? ' loading' : ''),
                key: item.token || index, type: 'button',
                onClick: () => loadOnlineSubtitle(item),
              }, [
                h('div', { className: 'jv-sub-result-main', key: 'main' }, [
                  h('div', { className: 'jv-sub-result-title', key: 'title' }, item.title || item.name || 'subtitle'),
                  h('div', { className: 'jv-sub-result-meta', key: 'meta' }, [
                    h('span', { className: 'jv-mini-badge cn', key: 'lang' }, item.language || '中文'),
                    h('span', { className: 'jv-mini-badge', key: 'source' }, item.source === 'xunlei' ? t('onlineSubtitleSourceXunlei') : t('onlineSubtitleSourceSubtitleCat')),
                    item.format ? h('span', { className: 'jv-mini-badge', key: 'format' }, String(item.format).toUpperCase()) : null,
                    item.duration ? h('span', { className: 'jv-mini-badge', key: 'duration' }, formatClock(item.duration)) : null,
                    item.size ? h('span', { className: 'jv-mini-badge', key: 'size' }, item.size) : null,
                  ].filter(Boolean)),
                ]),
                h('span', { className: 'jv-sub-result-action', key: 'action' }, subLoadingToken === item.token ? t('onlineSubtitleLoading') : t('onlineSubtitleLoad')),
              ]),
            )) : null,
          ]) : null,
        ]),
        pipHost && createPortal ? createPortal(h(PipLayer, {
          key: 'pip-layer',
          stageRef,
          getVideo: () => (artRef.current && artRef.current.video) || null,
          windows: pipWindows,
          setWindows: setPipWindows,
          docked,
          t,
        }), pipHost, 'pip-layer') : null,
        docked ? h('div', { className: 'jv-dock-handles', key: 'handles' }, DOCK_DIRS.map(([dir, vec]) =>
          h('div', {
            key: dir,
            className: 'jv-dock-handle',
            'data-dir': dir,
            'aria-hidden': true,
            onPointerDown: (event) => onDockPointerDown(event, 'resize', vec),
          }),
        )) : null,
      ])
      if (!KEEPALIVE_READY) return overlay
      // 挂进常驻播放器层：面板层被搬走时这个元素不受影响，视频与画中画都不会断。
      return createPortal(overlay, ensureLayers().player)
    }

    // ===== 详情 =====

    function Stars({ score }) {
      const value = Math.max(0, Math.min(5, Math.round(Number(score) || 0)))
      const nodes = []
      for (let i = 1; i <= 5; i += 1) {
        nodes.push(h('span', { key: i, className: i <= value ? '' : 'off' }, h(IconStar, { size: 12, filled: true })))
      }
      return h('span', { className: 'jv-stars' }, nodes)
    }

    function DetailView({ movieId, seed, onClose, onOpen, onBrowse, favorites, onFavorite, history, pushHistory, t, depth }) {
      const seedType = seed && Number.isInteger(Number(seed.type)) ? Math.max(0, Math.min(4, Number(seed.type))) : ''
      const [detailState, reloadDetail, setDetailData] = useApi(`/api/detail?id=${encodeURIComponent(movieId)}${seedType === '' ? '' : '&type=' + seedType}`, [movieId, seedType])
      const [magnetState, reloadMagnets] = useApi(`/api/magnets?id=${encodeURIComponent(movieId)}`, [movieId])
      const [reviewState, reloadReviews] = useApi(`/api/reviews?id=${encodeURIComponent(movieId)}&limit=6&sort=hotly`, [movieId])
      const [player, setPlayer] = useState(null)
      const [lightbox, setLightbox] = useState(null)
      const [toast, setToast] = useState('')
      const [trailerLoading, setTrailerLoading] = useState(false)
      const [onlineState, setOnlineState] = useState({ loading: true, data: null, error: '' })
      const [onlineTick, setOnlineTick] = useState(0)
      const [resolvingId, setResolvingId] = useState('')
      const [loadingProvider, setLoadingProvider] = useState('')
      const [relatedTitles, setRelatedTitles] = useState({})
      const [relatedLists, setRelatedLists] = useState([])
      const [driveTick, setDriveTick] = useState(0)
      const [cloudBusyHash, setCloudBusyHash] = useState('')
      const [cloudTaskByHash, setCloudTaskByHash] = useState({})
      // 仅当用户开启「自动检测 MissAV」时才会用到：结果可能先于主列表返回，先存这里。
      const missavAutoRef = useRef(null)
      const detail = detailState.data || null
      const detailCode = detail?.code || ''
      // 合集（JavDB 的清单）：详情接口里没有，单独拉一次；失败就当没有，不影响其它区块。
      useEffect(() => {
        const targetId = detail?.id
        if (!targetId) {
          setRelatedLists([])
          return undefined
        }
        let alive = true
        api(`/api/related-lists?movieId=${encodeURIComponent(targetId)}`)
          .then((data) => { if (alive) setRelatedLists((data && data.items) || []) })
          .catch(() => { if (alive) setRelatedLists([]) })
        return () => { alive = false }
      }, [detail?.id])
      const isFav = detail ? favorites.some((item) => item.id === detail.id) : false
      const resume = useMemo(() => {
        if (!detail || !detail.code) return null
        const record = getMediaProgress('movie:' + detail.code)
        if (!record) return null
        const percent = record.duration ? Math.min(100, Math.round(record.time / record.duration * 100)) : 0
        if (percent < 3 || percent > 95) return null
        return { percent, label: formatClock(record.time * 1000) }
      }, [detail])

      useEffect(() => {
        if (detail) pushHistory(detail)
      }, [detail])

      useEffect(() => {
        const timer = setTimeout(() => setToast(''), 2200)
        return () => clearTimeout(timer)
      }, [toast])

      // 详情一打开就在后台探测在线播放源；不阻塞详情自身加载。
      // 批量请求里只含 auto 平台（AVDB / MemoJav），MissAV 的自动检测**默认关闭**：
      // 它要起本机 Chrome 过 Cloudflare（约 5–7 秒，每部片子一个隐藏窗口），
      // 只有用户在设置里显式打开时，才在详情页并发补一条 provider=missav 的请求。
      useEffect(() => {
        if (!detailCode) {
          setOnlineState({ loading: false, data: null, error: '' })
          return undefined
        }
        let alive = true
        let missavTimer = 0
        missavAutoRef.current = null
        const autoMissav = readMissavAutoDetect()
        setOnlineState({ loading: true, data: null, error: '' })
        // 仅当自动检测开启时才把 MissAV 标成「检测中」，否则保持可点的「检测播放源」。
        if (autoMissav) setLoadingProvider('missav')

        const mergeProvider = (prev, fresh) => {
          const base = prev?.data || { providers: [] }
          const providers = base.providers || []
          const exists = providers.some((item) => item.key === fresh.key)
          return {
            loading: prev?.loading || false,
            error: prev?.error || '',
            data: {
              ...base,
              providers: exists
                ? providers.map((item) => (item.key === fresh.key ? fresh : item))
                : [...providers, fresh],
            },
          }
        }

        api(`/api/play-sources?code=${encodeURIComponent(detailCode)}${onlineTick ? '&refresh=1' : ''}`)
          .then((data) => {
            if (!alive) return
            const detected = missavAutoRef.current
            setOnlineState((prev) => {
              const next = { loading: false, data, error: '' }
              return detected ? mergeProvider(next, detected) : next
            })
          })
          .catch((error) => {
            if (alive) setOnlineState({ loading: false, data: null, error: error?.message || t('onlineError') })
          })

        // 默认关闭：不排队、不拉起隐藏 Chrome。开启后同样延迟 600ms，
        // 只是快速翻看详情页的话离开时就取消，不会为每部片子都开窗口。
        if (autoMissav) {
          missavTimer = setTimeout(() => {
            if (!alive) return
            api(`/api/play-sources?provider=missav&code=${encodeURIComponent(detailCode)}${onlineTick ? '&refresh=1' : ''}`)
              .then((data) => {
                const fresh = data.providers && data.providers[0]
                if (!alive || !fresh) return
                missavAutoRef.current = fresh
                setOnlineState((prev) => mergeProvider(prev, fresh))
              })
              .catch(() => { /* 自动检测失败时保留「检测播放源」按钮，用户可手动重试 */ })
              .finally(() => { if (alive) setLoadingProvider('') })
          }, 600)
        }

        return () => {
          alive = false
          if (missavTimer) clearTimeout(missavTimer)
        }
      }, [detailCode, onlineTick, t])

      // 相关影片/演员作品接口只返回番号，标题按需从详情接口补齐。
      useEffect(() => {
        if (!detail) return undefined
        const movies = [...(detail.relatedMovies || []), ...(detail.actorMovies || [])]
        const ids = [...new Set(movies
          .filter((movie) => movie.needsTitle || !movie.title || movie.title === movie.code)
          .map((movie) => movie.id)
          .filter(Boolean))]
        if (!ids.length) return undefined
        let alive = true
        api(`/api/movie-summaries?ids=${encodeURIComponent(ids.join(','))}`)
          .then((data) => {
            if (!alive) return
            const next = {}
            ;(data.items || []).forEach((movie) => {
              if (movie.title && movie.title !== movie.code) next[movie.id] = movie.title
            })
            setRelatedTitles(next)
          })
          .catch(() => { /* keep code-only labels */ })
        return () => { alive = false }
      }, [detail])

      // 剧照大图预取：详情数据到手后，在空闲时段按顺序把大图拉进浏览器缓存。
      // 缩略图条只有 116px 宽，用户真正想看的是点开的大图；
      // 等用户点开才开始下载 50–170KB，就会看到「小图全出来了、大图还在转」。
      // 只预取前 N 张（默认整组，上限 24）避免一口气打满并发；
      // requestIdleCallback 不可用时退回 setTimeout，不阻塞详情首屏渲染。
      useEffect(() => {
        const images = detail?.previewImages
        if (!Array.isArray(images) || !images.length) return undefined
        const urls = images.slice(0, 24).map((image) => imageUrl(image.large || image.thumb)).filter(Boolean)
        if (!urls.length) return undefined
        let cancelled = false
        let cursor = 0
        let handle = 0
        const idle = typeof requestIdleCallback === 'function'
          ? (fn) => requestIdleCallback(fn, { timeout: 1200 })
          : (fn) => setTimeout(fn, 120)
        const cancelIdle = typeof cancelIdleCallback === 'function'
          ? (id) => cancelIdleCallback(id)
          : (id) => clearTimeout(id)
        const pump = () => {
          if (cancelled || cursor >= urls.length) return
          warmImage(urls[cursor])
          cursor += 1
          handle = idle(pump)
        }
        handle = idle(pump)
        return () => {
          cancelled = true
          if (handle) cancelIdle(handle)
        }
      }, [detail])

      // 预览图灯箱：← / → 切换，Esc 关闭。
      useEffect(() => {
        if (lightbox == null) return undefined
        const total = detail?.previewImages?.length || 0
        const onKey = (event) => {
          if (!ownsEvent(event)) return
          if (event.key === 'Escape') setLightbox(null)
          else if (event.key === 'ArrowLeft') setLightbox((prev) => prev == null ? prev : (prev - 1 + total) % total)
          else if (event.key === 'ArrowRight') setLightbox((prev) => prev == null ? prev : (prev + 1) % total)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [lightbox, detail])

      // 灯箱打开时，把上一张 / 下一张的大图也预热好：
      // 用户点「‹ / ›」的节奏通常比单张下载快，提前一步就不会卡在等待上。
      useEffect(() => {
        if (lightbox == null) return
        const images = detail?.previewImages
        if (!Array.isArray(images) || images.length < 2) return
        for (const delta of [1, -1]) {
          const next = images[(lightbox + delta + images.length) % images.length]
          if (next) warmImage(imageUrl(next.large || next.thumb))
        }
      }, [lightbox, detail])

      // 详情页 Esc 关闭（灯箱/播放器打开时交给它们处理）。
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape' || !ownsEvent(event) || lightbox != null || player || !isNavTop(depth)) return
          onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [lightbox, player, onClose])

      const notify = (message) => setToast(message)
      const doCopy = async (value, message) => {
        const success = await copyText(value)
        notify(success ? message || t('copied') : t('unknownError'))
      }
      const openExternal = (url) => {
        safeOpenExternal(url)
      }
      const openTrailer = async () => {
        if (!detail || trailerLoading) return
        setTrailerLoading(true)
        try {
          const fresh = await api(`/api/preview?id=${encodeURIComponent(detail.id)}`)
          const url = fresh.url || detail.previewVideoUrl
          if (url) {
            setPlayer({ url, title: detail.code + ' · ' + t('playerTitle'), poster: detail.cover, code: detail.code, persistKey: 'preview:' + detail.id })
          } else {
            notify(t('playerError'))
          }
        } catch {
          if (detail.previewVideoUrl) {
            setPlayer({ url: detail.previewVideoUrl, title: detail.code + ' · ' + t('playerTitle'), poster: detail.cover, code: detail.code, persistKey: 'preview:' + detail.id })
          } else {
            notify(t('playerError'))
          }
        } finally {
          setTrailerLoading(false)
        }
      }
      const displayMovieTitle = (movie) => {
        if (!movie) return ''
        return relatedTitles[movie.id] || (movie.title && movie.title !== movie.code ? movie.title : '')
      }
      const openLightbox = (index) => setLightbox(index)
      const stepLightbox = (delta) => {
        const total = detail?.previewImages?.length || 0
        if (!total) return
        setLightbox((prev) => {
          if (prev == null) return 0
          return (prev + delta + total) % total
        })
      }
      const detectOnlineProvider = async (provider) => {
        if (!detail || !provider?.key || loadingProvider) return
        setLoadingProvider(provider.key)
        try {
          const data = await api(`/api/play-sources?provider=${encodeURIComponent(provider.key)}&code=${encodeURIComponent(detail.code)}&refresh=1`)
          const fresh = data.providers && data.providers[0]
          if (!fresh) throw new Error(t('onlineError'))
          setOnlineState((prev) => {
            const base = prev.data || { providers: [] }
            const providers = (base.providers || []).map((item) => item.key === provider.key ? fresh : item)
            return { loading: false, data: { ...base, providers }, error: '' }
          })
        } catch (error) {
          notify(t('onlineError') + '：' + (error?.message || t('unknownError')))
        } finally {
          setLoadingProvider('')
        }
      }
      const playOnlineSource = async (provider, source) => {
        if (!detail || !source || resolvingId) return
        setResolvingId(source.id)
        try {
          let url = source.directUrl || ''
          let kind = source.kind || 'hls'
          if (!url) {
            const params = new URLSearchParams({ provider: provider.key, code: detail.code })
            if (source.pageUrl) params.set('url', source.pageUrl)
            const resolved = await api('/api/play-resolve?' + params.toString())
            url = resolved.url || ''
            kind = resolved.kind || 'hls'
          }
          if (!url) throw new Error(t('onlineEmpty'))
          setPlayer({
            url,
            kind,
            title: [detail.code, provider?.name, source.label].filter(Boolean).join(' · '),
            poster: detail.cover,
            code: detail.code,
            persistKey: 'movie:' + (detail.code || detail.id),
          })
        } catch (error) {
          notify(t('playerError') + '：' + (error?.message || t('unknownError')))
        } finally {
          setResolvingId('')
        }
      }

      const cloudDownloadMagnet = async (magnet) => {
        if (!detail || !magnet?.link || cloudBusyHash) return
        const hash = magnet.hash || magnet.link
        setCloudBusyHash(hash)
        try {
          const data = await api('/api/115/tasks', {
            method: 'POST',
            body: JSON.stringify({
              url: magnet.link,
              code: detail.code,
              name: magnet.name,
            }),
          })
          setCloudTaskByHash((prev) => ({ ...prev, [hash]: data }))
          notify(data.duplicate ? t('drive115TaskExists') : t('drive115TaskAdded'))
          setDriveTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        } finally {
          setCloudBusyHash('')
        }
      }

      if (detailState.loading && !detail) {
        // 列表卡片点进来时，seed 里已经有封面 / 番号 / 标题 / 评分 / 时长 / 日期，
        // 足够把详情页的「头部」先画出来。等接口返回的只是演员、标签、剧照、简介这些细节。
        // 这样点开的瞬间看到的是这部片本身，而不是一片灰色骨架 ——
        // 首屏观感从「等 1–4 秒」变成「立刻出现」。
        const seedMovie = seed && typeof seed === 'object' ? seed : null
        const seedPoster = seedMovie ? moviePoster(seedMovie) : ''
        return h('div', { className: 'jv-overlay jv-detail', style: detailDepthStyle(depth) }, [
          h('div', { className: 'jv-detail-topbar', key: 'bar' }, [
            h('button', { className: 'jv-back', key: 'back', onClick: onClose }, [h(IconArrowLeft, { key: 'i', width: 14, height: 14 }), t('detailBack')]),
            seedMovie ? h('span', { className: 'jv-crumb', key: 'crumb' }, [seedMovie.code, seedMovie.title].filter(Boolean).join(' · ')) : null,
          ]),
          h('div', { className: 'jv-detail-scroll', 'data-jv-scroll': '', key: 'scroll' }, [
            seedMovie
              ? h('section', { className: 'jv-detail-hero jv-detail-hero-seed', key: 'hero' },
                  h('div', { className: 'jv-detail-hero-inner' }, [
                    h('div', { className: 'jv-detail-poster', key: 'poster' },
                      seedPoster ? h('img', { key: 'img', src: imageUrl(seedPoster), alt: seedMovie.code, loading: 'eager' }) : null),
                    h('div', { className: 'jv-detail-info', key: 'info' }, [
                      h('div', { className: 'jv-detail-code', key: 'code' }, seedMovie.code || ''),
                      h('h1', { className: 'jv-detail-title', key: 'title' }, displayMovieTitle(seedMovie) || seedMovie.title || ''),
                      h('div', { className: 'jv-seed-loading', key: 'hint' }, [h(Spinner, { key: 's' }), h('span', { key: 't' }, t('loading'))]),
                    ]),
                  ]))
              : h('div', { key: 'skeleton', style: { padding: '24px' } }, h(SkeletonGrid, { count: 6 })),
            h('div', { key: 'body', style: { padding: '0 26px 24px' } },
              h('div', { className: 'jv-seed-skeleton' }, [
                h('div', { className: 'sk-line', key: 'a' }),
                h('div', { className: 'sk-line short', key: 'b' }),
              ])),
          ]),
        ])
      }
      if (detailState.error && !detail) {
        return h('div', { className: 'jv-overlay jv-detail', style: detailDepthStyle(depth) }, [
          h('div', { className: 'jv-detail-topbar', key: 'bar' }, [
            h('button', { className: 'jv-back', key: 'back', onClick: onClose }, [h(IconArrowLeft, { key: 'i', width: 14, height: 14 }), t('detailBack')]),
          ]),
          h('div', { key: 'body', style: { padding: 24 } }, h(ErrorBanner, { message: detailState.error, onRetry: reloadDetail, t })),
        ])
      }

      const magnets = magnetState.data?.items || []
      const reviews = reviewState.data?.items || []
      const onlineSearchUrl = detail.code ? 'https://missav.ws/search/' + encodeURIComponent(detail.code) : ''
      const onlineProviders = onlineState.data?.providers || []
      const onlineTotal = onlineProviders.reduce((sum, provider) => sum + (provider.items?.length || 0), 0)
      const previewImages = Array.isArray(detail.previewImages) ? detail.previewImages : []
      const actorList = Array.isArray(detail.actors) ? detail.actors.filter((actor) => actor && actor.name) : []
      // 演员名做成可点：点了打开「按演员浏览」。用平铺数组 + 分隔符，避免嵌套数组的 key 警告。
      const actorLinkNodes = []
      actorList.forEach((actor, index) => {
        if (index) actorLinkNodes.push(h('span', { key: 'sep' + index, className: 'jv-link-sep' }, '、'))
        actorLinkNodes.push(h('button', {
          className: 'jv-link', key: actor.id || actor.name, type: 'button',
          onClick: () => { if (onBrowse) onBrowse({ kind: 'actor', name: actor.name, id: actor.id, avatar: actor.avatar, type: detail.type }) },
        }, actor.name))
      })

      return h('div', {
        className: 'jv-overlay jv-detail',
        style: detailDepthStyle(depth),
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': (detail && (detail.code || detail.title)) || t('panel'),
      }, [
        h('div', { className: 'jv-detail-scroll', 'data-jv-scroll': '', key: 'scroll' }, [
          h('div', { className: 'jv-detail-topbar', key: 'top' }, [
            h('button', { className: 'jv-back', key: 'back', onClick: onClose }, [h(IconArrowLeft, { key: 'i', width: 14, height: 14 }), t('detailBack')]),
            h('span', { className: 'jv-crumb', key: 'crumb' }, [detail.code, detail.title].filter(Boolean).join(' · ')),
          ]),
          h('div', { className: 'jv-detail-hero', key: 'hero' }, [
            h('div', { className: 'jv-detail-bg', key: 'bg', style: movieBackdrop(detail) ? { backgroundImage: `url("${imageUrl(movieBackdrop(detail))}")` } : undefined }),
            h('div', { className: 'jv-detail-mask', key: 'mask' }),
            h('div', { className: 'jv-detail-hero-inner', key: 'inner' }, [
              h('div', { className: 'jv-detail-poster', key: 'poster' }, [
                movieBackdrop(detail) ? h('img', { key: 'img', src: imageUrl(movieBackdrop(detail)), alt: detail.code } ) : h('div', { key: 'img', className: 'jv-cover-fallback' }, detail.code || 'JAV'),
              ]),
              h('div', { className: 'jv-detail-info', key: 'info' }, [
                detail.code ? h('button', {
                  className: 'jv-detail-code is-link', key: 'code', type: 'button',
                  title: t('codeLabel') + ' · ' + t('viewAll'),
                                    onClick: () => {
                    if (!onBrowse) return
                    const prefix = codePrefix(detail.code)
                    onBrowse({
                      kind: 'code',
                      name: prefix || detail.code,
                      id: prefix || undefined,
                      type: detail.type,
                    })
                  },
                }, detail.code) : null,
                h('h1', { className: 'jv-detail-title', key: 'title' }, detail.title || detail.code || detail.id),
                detail.originTitle && detail.originTitle !== detail.title
                  ? h('p', { className: 'jv-detail-origin', key: 'origin' }, detail.originTitle)
                  : null,
                h('div', { className: 'jv-detail-stats', key: 'stats' }, [
                  detail.score ? h('div', { className: 'jv-stat', key: 'score' }, [h('b', { key: 'b' }, detail.score), h('span', { key: 's' }, t('score'))]) : null,
                  detail.duration ? h('div', { className: 'jv-stat', key: 'dur' }, [h('b', { key: 'b' }, String(detail.duration) + '′'), h('span', { key: 's' }, t('duration'))]) : null,
                  detail.magnetsCount ? h('div', { className: 'jv-stat', key: 'mag' }, [h('b', { key: 'b' }, String(detail.magnetsCount)), h('span', { key: 's' }, t('magnets'))]) : null,
                  detail.reviewsCount ? h('div', { className: 'jv-stat', key: 'rev' }, [h('b', { key: 'b' }, String(detail.reviewsCount)), h('span', { key: 's' }, t('reviews'))]) : null,
                  detail.releaseDate ? h('div', { className: 'jv-stat', key: 'date' }, [h('b', { key: 'b', style: { fontSize: 13, paddingTop: 3 } }, formatDate(detail.releaseDate)), h('span', { key: 's' }, t('releaseDate'))]) : null,
                ]),
                h('div', { className: 'jv-detail-actions', key: 'actions' }, [
                  detail.hasPreviewVideo || detail.previewVideoUrl ? h('button', {
                    className: 'jv-btn primary', key: 'play',
                    disabled: trailerLoading,
                    onClick: openTrailer,
                  }, [h(IconPlay, { key: 'i', width: 15, height: 15 }), trailerLoading ? t('loading') : t('playTrailer')]) : null,
                  h('button', {
                    className: 'jv-btn ghost' + (isFav ? ' is-on' : ''), key: 'fav',
                    onClick: () => onFavorite(detail),
                  }, [h(IconHeart, { key: 'i', size: 14, filled: isFav }), isFav ? t('unfavorite') : t('favorite')]),
                  h('button', { className: 'jv-btn plain', key: 'copy', onClick: () => doCopy(detail.code || detail.id, t('copied')) }, [h(IconCopy, { key: 'i', width: 14, height: 14 }), t('copyCode')]),
                  detail.id ? h('button', {
                    className: 'jv-btn plain', key: 'javdb',
                    onClick: () => openExternal('https://javdb580.com/v/' + encodeURIComponent(detail.id)),
                  }, [h(IconExternal, { key: 'i', width: 14, height: 14 }), 'JavDB']) : null,
                  onlineSearchUrl ? h('button', {
                    className: 'jv-btn plain', key: 'online',
                    onClick: () => openExternal(onlineSearchUrl),
                  }, [h(IconSearch, { key: 'i', width: 14, height: 14 }), t('onlineSearch')]) : null,
                  resume ? h('span', { className: 'jv-resume-chip', key: 'resume', title: t('resumeHint', { time: resume.label }) }, [
                    h(IconClock, { key: 'i', width: 12, height: 12 }),
                    t('resumeHint', { time: resume.label }),
                  ]) : null,
                ]),
              ]),
            ]),
            previewImages.length ? h('div', { className: 'jv-detail-shots', key: 'shots' },
              h('div', { className: 'jv-shots-strip', key: 'strip' }, previewImages.map((image, index) =>
                h('button', {
                  className: 'jv-shot', key: index, type: 'button',
                  title: t('imageCounter', { current: index + 1, total: previewImages.length }),
                  onClick: () => openLightbox(index),
                }, h('img', { src: imageUrl(image.thumb || image.large), alt: 'preview ' + (index + 1), loading: 'lazy' })),
              )),
            ) : null,
          ]),
          h('div', { className: 'jv-detail-body', key: 'body' }, [
            h('div', { className: 'jv-detail-main', key: 'main' }, [
              h(Drive115Panel, {
                key: 'drive115',
                code: detail.code,
                t,
                onPlay: (payload) => setPlayer(payload),
                onToast: notify,
                refreshToken: driveTick,
              }),
              h('section', { className: 'jv-panel', key: 'online' }, [
                h('h3', { key: 'h' }, [
                  h('span', { key: 't' }, t('onlinePlay') + (onlineTotal ? ' · ' + t('onlineLines', { n: onlineTotal }) : '')),
                  h('button', {
                    className: 'jv-icon-btn', key: 'refresh', type: 'button',
                    title: t('onlineDetect'), onClick: () => setOnlineTick((value) => value + 1),
                    style: { marginLeft: 'auto' },
                  }, h(IconRefresh, { width: 13, height: 13 })),
                ]),
                onlineState.loading && !onlineProviders.length
                  ? h('div', { className: 'jv-online-status', key: 'loading' }, [h(Spinner, { key: 's' }), h('span', { key: 't' }, t('onlineDetecting'))])
                  : onlineState.error && !onlineProviders.length
                    ? h(ErrorBanner, { key: 'err', message: onlineState.error, onRetry: () => setOnlineTick((value) => value + 1), t })
                    : onlineProviders.length
                      ? h('div', { className: 'jv-online-row', key: 'row' }, onlineProviders.map((provider) => {
                          const items = provider.items || []
                          return h('div', { className: 'jv-online-group', key: provider.key || provider.name }, [
                            h('span', { className: 'jv-online-provider-name', key: 'name' }, provider.name),
                            items.length
                              ? h('span', { className: 'jv-online-group-chips', key: 'chips' }, items.map((source, index) =>
                                  h('button', {
                                    className: 'jv-online-chip', key: source.id || provider.key + '-' + index, type: 'button',
                                    disabled: resolvingId === source.id,
                                    title: [source.label || t('sourceLine', { n: index + 1 }), source.detail].filter(Boolean).join(' · '),
                                    onClick: () => playOnlineSource(provider, source),
                                  }, [
                                    h(IconPlay, { key: 'i', width: 11, height: 11 }),
                                    h('span', { className: 'jv-online-chip-label', key: 'l' }, resolvingId === source.id ? t('loading') : (source.label || t('sourceLine', { n: index + 1 }))),
                                  ]),
                                ))
                              : h('button', {
                                  className: 'jv-online-chip is-muted', key: 'detect', type: 'button',
                                  disabled: loadingProvider === provider.key,
                                  title: provider.error || t('onlineDetect'),
                                  onClick: () => detectOnlineProvider(provider),
                                }, [
                                  h('span', { className: 'jv-online-chip-label', key: 'l' }, loadingProvider === provider.key ? t('loading') : (provider.error ? t('onlineError') : t('onlineDetect'))),
                                ]),
                          ])
                        }))
                      : h('div', { className: 'jv-online-status', key: 'empty' }, [
                          h('span', { key: 's' }, t('onlineEmpty')),
                          h('button', { className: 'jv-btn', key: 'retry', type: 'button', onClick: () => setOnlineTick((value) => value + 1) }, t('onlineDetect')),
                        ]),
              ]),
              h('section', { className: 'jv-panel', key: 'magnets' }, [
                h('h3', { key: 'h' }, t('magnets') + ' · ' + magnets.length),
                magnetState.loading && !magnets.length
                  ? h('div', { style: { padding: '6px 0' } }, h(SkeletonGrid, { count: 3 }))
                  : magnetState.error && !magnets.length
                    ? h(ErrorBanner, { message: magnetState.error, onRetry: reloadMagnets, t })
                    : !magnets.length
                      ? h('div', { className: 'jv-summary', key: 'empty' }, t('noMagnets'))
                      : h('div', { className: 'jv-magnet-list', key: 'list' }, magnets.map((magnet, index) =>
                          h('div', { className: 'jv-magnet-row', key: magnet.hash || index }, [
                            h('span', { className: 'jv-magnet-icon', key: 'icon' }, h(IconMagnet, { width: 16, height: 16 })),
                            h('div', { className: 'jv-magnet-body', key: 'body' }, [
                              h('div', { className: 'jv-magnet-name', key: 'name', title: magnet.name }, magnet.name),
                              h('div', { className: 'jv-magnet-meta', key: 'meta' }, [
                                h('span', { className: 'jv-mini-badge', key: 'size' }, formatSizeMB(magnet.sizeMB)),
                                magnet.hd ? h('span', { className: 'jv-mini-badge hd', key: 'hd' }, 'HD') : null,
                                magnet.cnsub ? h('span', { className: 'jv-mini-badge cn', key: 'cn' }, t('subtitleBadge')) : null,
                                magnet.filesCount ? h('span', { key: 'files' }, t('magnetFiles', { n: magnet.filesCount })) : null,
                                magnet.createdAt ? h('span', { key: 'date' }, formatDate(magnet.createdAt)) : null,
                              ]),
                            ]),
                            h('div', { className: 'jv-magnet-actions', key: 'actions' }, [
                              h('button', {
                                className: 'jv-btn' + (cloudTaskByHash[magnet.hash || magnet.link] ? ' primary' : ''),
                                key: 'cloud',
                                type: 'button',
                                disabled: cloudBusyHash === (magnet.hash || magnet.link),
                                title: t('drive115Cloud'),
                                onClick: () => cloudDownloadMagnet(magnet),
                              }, cloudBusyHash === (magnet.hash || magnet.link) ? t('loading') : (cloudTaskByHash[magnet.hash || magnet.link] ? t('drive115TaskAdded') : t('drive115Cloud'))),
                              magnet.pikpakUrl ? h('button', { className: 'jv-icon-btn', key: 'pik', title: t('pikpak'), onClick: () => openExternal(magnet.pikpakUrl) }, h(IconExternal, { width: 14, height: 14 })) : null,
                              h('button', { className: 'jv-icon-btn', key: 'copy', title: t('magnetCopy'), onClick: () => doCopy(magnet.link, t('magnetCopied')) }, h(IconCopy, { width: 14, height: 14 })),
                            ]),
                          ]),
                        )),
              ]),
              detail.summary ? h('section', { className: 'jv-panel', key: 'summary' }, [
                h('h3', { key: 'h' }, t('summary')),
                h('div', { className: 'jv-summary', key: 'p' }, detail.summary),
              ]) : null,
              h('section', { className: 'jv-panel', key: 'reviews' }, [
                h('h3', { key: 'h' }, t('reviews') + ' · ' + (detail.reviewsCount || reviews.length)),
                reviewState.loading && !reviews.length
                  ? h('div', { style: { padding: '6px 0' } }, h(SkeletonGrid, { count: 2 }))
                  : reviewState.error && !reviews.length
                    ? h(ErrorBanner, { message: reviewState.error, onRetry: reloadReviews, t })
                    : !reviews.length
                      ? h('div', { className: 'jv-summary', key: 'empty' }, t('noReviews'))
                      : h('div', { className: 'jv-review-list', key: 'list' }, reviews.map((review) =>
                          h('div', { className: 'jv-review', key: review.id }, [
                            h('div', { className: 'jv-review-head', key: 'head' }, [
                              h('span', { className: 'jv-review-user', key: 'u' }, review.username || t('anonymous')),
                              h(Stars, { key: 's', score: review.score }),
                              h('span', { key: 'status' }, review.status),
                            ]),
                            h('div', { className: 'jv-review-content', key: 'c' }, review.content),
                            h('div', { className: 'jv-review-foot', key: 'f' }, [
                              h('span', { key: 'date' }, formatDate(review.createdAt)),
                              h('span', { key: 'like' }, t('reviewLikes', { n: review.likes })),
                            ]),
                          ]),
                        )),
              ]),
            ]),
            h('aside', { className: 'jv-detail-side', key: 'side' }, [
              h('section', { className: 'jv-panel', key: 'info' }, [
                h('h3', { key: 'h' }, t('basicInfo')),
                actorList.length ? h('div', { className: 'jv-kv', key: 'actors' }, [
                  h('span', { key: 'k' }, t('actors')),
                  h('b', { key: 'v', className: 'jv-kv-wrap' }, actorLinkNodes),
                ]) : null,
                h('div', { className: 'jv-kv', key: 'maker' }, [
                  h('span', { key: 'k' }, t('maker')),
                  detail.maker
                    ? h('b', { key: 'v' }, h('button', {
                        className: 'jv-link', type: 'button',
                        onClick: () => { if (onBrowse) onBrowse({ kind: 'maker', name: detail.maker, id: detail.makerId, type: detail.type }) },
                      }, detail.maker))
                    : h('b', { key: 'v' }, '—'),
                ]),
                h('div', { className: 'jv-kv', key: 'director' }, [
                  h('span', { key: 'k' }, t('director')),
                  detail.director
                    ? h('b', { key: 'v' }, h('button', {
                        className: 'jv-link', type: 'button',
                        onClick: () => { if (onBrowse) onBrowse({ kind: 'director', name: detail.director, id: detail.directorId, type: detail.type }) },
                      }, detail.director))
                    : h('b', { key: 'v' }, '—'),
                ]),
                h('div', { className: 'jv-kv', key: 'series' }, [
                  h('span', { key: 'k' }, t('series')),
                  detail.series
                    ? h('b', { key: 'v' }, h('button', {
                        className: 'jv-link', type: 'button',
                        onClick: () => { if (onBrowse) onBrowse({ kind: 'series', name: detail.series, id: detail.seriesId, type: detail.type }) },
                      }, detail.series))
                    : h('b', { key: 'v' }, '—'),
                ]),
                h('div', { className: 'jv-kv', key: 'year' }, [h('span', { key: 'k' }, t('year')), h('b', { key: 'v' }, detail.releaseDate ? String(detail.releaseDate).slice(0, 4) : '—')]),
                detail.tags && detail.tags.length ? h('div', { className: 'jv-side-tags', key: 'tags' }, [
                  h('span', { className: 'jv-side-tags-label', key: 'l' }, t('tags')),
                  h('div', { className: 'jv-tag-list', key: 'list' }, detail.tags.map((tag) => h('button', {
                    className: 'jv-tag is-link', key: tag.id || tag.name, type: 'button',
                    onClick: () => { if (onBrowse) onBrowse({ kind: 'tag', name: tag.name, id: tag.id, type: detail.type }) },
                  }, tag.name))),
                ]) : null,
              ]),
              relatedLists.length ? h('section', { className: 'jv-panel', key: 'lists' }, [
                h('h3', { key: 'h' }, t('lists')),
                h('div', { className: 'jv-tag-list', key: 'list' }, relatedLists.map((item) => h('button', {
                  key: item.id,
                  className: 'jv-tag is-link',
                  type: 'button',
                  title: item.moviesCount ? t('browseWorks', { n: item.moviesCount }) : item.name,
                  onClick: () => { if (onBrowse) onBrowse({ kind: 'list', name: item.name, id: item.id, type: detail.type }) },
                }, item.name))),
              ]) : null,
              detail.actorMovies && detail.actorMovies.length ? h('section', { className: 'jv-panel', key: 'actorMovies' }, [
                h('h3', { key: 'h' }, t('actorWorks')),
                h('div', { className: 'jv-side-list', key: 'list' }, detail.actorMovies.slice(0, 6).map((movie) =>
                  h('div', { className: 'jv-side-movie', key: movie.id, onClick: () => onOpen(movie) }, [
                    h('img', { key: 'img', src: imageUrl(moviePoster(movie)), alt: movie.code, loading: 'lazy' }),
                    h('span', { key: 't' }, [movie.code, displayMovieTitle(movie) ? ' · ' + displayMovieTitle(movie) : ''].join('')),
                  ]),
                )),
              ]) : null,
              detail.relatedMovies && detail.relatedMovies.length ? h('section', { className: 'jv-panel', key: 'related' }, [
                h('h3', { key: 'h' }, t('related')),
                h('div', { className: 'jv-side-list', key: 'list' }, detail.relatedMovies.slice(0, 8).map((movie) =>
                  h('div', { className: 'jv-side-movie', key: movie.id, onClick: () => onOpen(movie) }, [
                    h('img', { key: 'img', src: imageUrl(moviePoster(movie)), alt: movie.code, loading: 'lazy' }),
                    h('span', { key: 't' }, [movie.code, displayMovieTitle(movie) ? ' · ' + displayMovieTitle(movie) : ''].join('')),
                  ]),
                )),
              ]) : null,
            ]),
          ]),
        ]),
        player ? h(PlayerOverlay, { key: 'player', url: player.url, kind: player.kind, title: player.title, poster: player.poster, proxy: player.proxy, code: player.code, driveFile: player.driveFile, persistKey: player.persistKey, onClose: () => setPlayer(null), t }) : null,
        lightbox != null && detail.previewImages && detail.previewImages[lightbox]
          ? h('div', { className: 'jv-lightbox', key: 'lightbox', onClick: () => setLightbox(null) }, [
              h('button', {
                className: 'jv-lightbox-close', key: 'close', type: 'button', title: t('playerClose'),
                onClick: (event) => { event.stopPropagation(); setLightbox(null) },
              }, '×'),
              detail.previewImages.length > 1 ? h('button', {
                className: 'jv-lightbox-nav prev', key: 'prev', type: 'button', title: t('prevImage'),
                onClick: (event) => { event.stopPropagation(); stepLightbox(-1) },
              }, h(IconArrowLeft, { width: 22, height: 22 })) : null,
              h('div', { className: 'jv-lightbox-stage', key: 'stage', onClick: (event) => event.stopPropagation() }, [
                h(LightboxImage, {
                  key: 'img',
                  image: detail.previewImages[lightbox],
                  index: lightbox,
                  t,
                }),
              ]),
              detail.previewImages.length > 1 ? h('button', {
                className: 'jv-lightbox-nav next', key: 'next', type: 'button', title: t('nextImage'),
                onClick: (event) => { event.stopPropagation(); stepLightbox(1) },
              }, h(IconArrowRight, { width: 22, height: 22 })) : null,
              h('div', { className: 'jv-lightbox-counter', key: 'counter' }, t('imageCounter', { current: lightbox + 1, total: detail.previewImages.length })),
            ]) : null,
        toast ? h('div', { className: 'jv-toast', key: 'toast' }, toast) : null,
      ])
    }

    // ===== 设置页 =====

    function SettingsPage({ favorites, history, setFavorites, setHistory, t }) {
      const [health, setHealth] = useState(null)
      const [healthError, setHealthError] = useState('')
      const [toast, setToast] = useState('')
      const [javdbAccount, setJavdbAccount] = useState({ loading: true, data: null, error: '' })
      const [javdbForm, setJavdbForm] = useState({ username: '', password: '' })
      const [javdbBusy, setJavdbBusy] = useState(false)
      const [javdbError, setJavdbError] = useState('')
      // 2026-12 起 App 登录必须带图形验证码（两步：先取图，再连同 key 一起提交）。
      const [captcha, setCaptcha] = useState({ key: '', image: '', answer: '', loading: false })
      // MissAV 自动检测默认关闭；这里只是把偏好读出来，改完立刻落盘。
      const [missavAuto, setMissavAuto] = useState(() => readMissavAutoDetect())
      const toggleMissavAuto = () => {
        setMissavAuto((prev) => {
          const next = !prev
          writeMissavAutoDetect(next)
          setToast(next ? t('missavAutoOn') : t('missavAutoOff'))
          return next
        })
      }
      const reloadHealth = useCallback(() => {
        setHealthError('')
        api('/api/health')
          .then((data) => setHealth(data))
          .catch((error) => setHealthError(error?.message || t('networkError')))
      }, [t])
      useEffect(() => {
        reloadHealth()
      }, [reloadHealth])
      const reloadJavdbAccount = useCallback(() => {
        setJavdbError('')
        api('/api/javdb/status')
          .then((data) => setJavdbAccount({ loading: false, data, error: '' }))
          .catch((error) => setJavdbAccount({ loading: false, data: null, error: error?.message || t('networkError') }))
      }, [t])
      useEffect(() => {
        reloadJavdbAccount()
      }, [reloadJavdbAccount])
      useEffect(() => {
        const timer = setTimeout(() => setToast(''), 2200)
        return () => clearTimeout(timer)
      }, [toast])
      const reloadCaptcha = useCallback(async () => {
        setCaptcha((prev) => ({ ...prev, loading: true }))
        try {
          const data = await api('/api/javdb/captcha')
          setCaptcha({ key: data.captchaKey, image: data.image, answer: '', loading: false })
        } catch (error) {
          setCaptcha({ key: '', image: '', answer: '', loading: false })
          setJavdbError(error?.message || t('javdbCaptchaFailed'))
        }
      }, [t])
      const loginJavdb = async () => {
        if (javdbBusy) return
        const username = javdbForm.username.trim()
        if (!username || !javdbForm.password) {
          setJavdbError(t('javdbUsername') + ' / ' + t('javdbPassword'))
          return
        }
        if (!captcha.key) {
          setJavdbError(t('javdbCaptchaRequired'))
          reloadCaptcha()
          return
        }
        if (!captcha.answer.trim()) {
          setJavdbError(t('javdbCaptchaPrompt'))
          return
        }
        setJavdbBusy(true)
        setJavdbError('')
        try {
          const data = await api('/api/javdb/login', {
            method: 'POST',
            body: JSON.stringify({
              username,
              password: javdbForm.password,
              captchaKey: captcha.key,
              captcha: captcha.answer.trim(),
            }),
          })
          setJavdbAccount({ loading: false, data, error: '' })
          setJavdbForm({ username: '', password: '' })
          setCaptcha({ key: '', image: '', answer: '', loading: false })
          setToast(t('javdbLoginOk'))
        } catch (error) {
          setJavdbError(error?.message || t('javdbLoginFailed'))
          // 验证码一次性：失败后立刻换一张，用户不用手动点刷新。
          reloadCaptcha()
        } finally {
          setJavdbBusy(false)
        }
      }
      const logoutJavdb = async () => {
        if (javdbBusy) return
        setJavdbBusy(true)
        setJavdbError('')
        try {
          const data = await api('/api/javdb/logout', { method: 'POST' })
          setJavdbAccount({ loading: false, data, error: '' })
          setToast(t('javdbLoggedOut'))
        } catch (error) {
          setJavdbError(error?.message || t('javdbLoginFailed'))
        } finally {
          setJavdbBusy(false)
        }
      }
      const exportData = () => {
        try {
          const payload = { exportedAt: new Date().toISOString(), favorites, history }
          const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url
          link.download = 'jav-library-backup.json'
          document.body.appendChild(link)
          link.click()
          link.remove()
          setTimeout(() => URL.revokeObjectURL(url), 2000)
          setToast(t('settingsExportDone'))
        } catch {
          setToast(t('unknownError'))
        }
      }
      const clearHistory = () => {
        if (!window.confirm(t('confirmClearHistory'))) return
        setHistory([])
        setToast(t('clearHistory'))
      }
      const clearFavorites = () => {
        if (!window.confirm(t('confirmClearFavorites'))) return
        setFavorites([])
        setToast(t('clearFavorites'))
      }
      return h('div', { className: 'jv-page' }, [
        h('div', { className: 'jv-page-head', key: 'head' }, [
          h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('settingsTitle')), h('div', { className: 'jv-page-sub', key: 's' }, t('brandSub'))]),
        ]),
        h('div', { className: 'jv-settings-grid', key: 'grid' }, [
          h('section', { className: 'jv-setting-card', key: 'javdb' }, [
            h('h3', { key: 'h' }, t('settingsJavdbAccount')),
            h('p', { key: 'p' }, t('javdbAccountDesc')),
            h('div', { className: 'jv-kv', key: 'status' }, [
              h('span', { key: 'k' }, t('javdbAccountUser')),
              h('b', {
                key: 'v',
                className: javdbAccount.data?.loggedIn ? 'jv-account-ok' : '',
              }, javdbAccount.loading ? t('loading') : javdbAccount.data?.loggedIn ? (javdbAccount.data.username || t('javdbLoggedIn')) : t('javdbLoggedOut')),
            ]),
            javdbAccount.data?.loggedIn
              ? h('div', { className: 'jv-setting-actions', key: 'actions' }, [
                  h('button', { className: 'jv-btn', key: 'logout', type: 'button', disabled: javdbBusy, onClick: logoutJavdb }, t('javdbLogout')),
                ])
              : h('div', { className: 'jv-account-form', key: 'form' }, [
                  h('input', {
                    key: 'username', type: 'text', autoComplete: 'username', value: javdbForm.username,
                    placeholder: t('javdbUsername'),
                    onChange: (event) => setJavdbForm((prev) => ({ ...prev, username: event.target.value })),
                  }),
                  h('input', {
                    key: 'password', type: 'password', autoComplete: 'current-password', value: javdbForm.password,
                    placeholder: t('javdbPassword'),
                    onChange: (event) => setJavdbForm((prev) => ({ ...prev, password: event.target.value })),
                    onKeyDown: (event) => { if (event.key === 'Enter') loginJavdb() },
                  }),
                  // 图形验证码：App 登录协议要求（2026-12 起）。点图片可换一张。
                  h('div', { className: 'jv-captcha-row', key: 'captcha' }, [
                    captcha.image
                      ? h('img', {
                          key: 'img',
                          className: 'jv-captcha-img',
                          src: 'data:image/gif;base64,' + captcha.image,
                          alt: t('javdbCaptcha'),
                          title: t('javdbCaptchaRefresh'),
                          onClick: () => { if (!captcha.loading) reloadCaptcha() },
                        })
                      : h('button', {
                          key: 'fetch',
                          type: 'button',
                          className: 'jv-btn ghost jv-captcha-fetch',
                          disabled: captcha.loading,
                          onClick: reloadCaptcha,
                        }, captcha.loading ? t('loading') : t('javdbCaptchaFetch')),
                    h('input', {
                      key: 'answer', type: 'text', autoComplete: 'off', value: captcha.answer,
                      placeholder: t('javdbCaptchaPlaceholder'),
                      onChange: (event) => setCaptcha((prev) => ({ ...prev, answer: event.target.value })),
                      onKeyDown: (event) => { if (event.key === 'Enter') loginJavdb() },
                    }),
                    h('button', {
                      key: 'refresh', type: 'button', className: 'jv-icon-btn',
                      title: t('javdbCaptchaRefresh'),
                      disabled: captcha.loading,
                      onClick: reloadCaptcha,
                    }, h(IconRefresh, { width: 13, height: 13 })),
                  ]),
                  h('div', { className: 'jv-setting-actions', key: 'actions' }, [
                    h('button', { className: 'jv-btn primary', key: 'login', type: 'button', disabled: javdbBusy || !javdbForm.username.trim() || !javdbForm.password || !captcha.answer.trim(), onClick: loginJavdb }, javdbBusy ? t('javdbLoggingIn') : t('javdbLogin')),
                    h('button', { className: 'jv-btn ghost', key: 'open', type: 'button', onClick: () => safeOpenExternal('https://javdb581.com/users/new') }, t('javdbRegisterAction')),
                  ]),
                ]),
            javdbError || javdbAccount.error ? h('p', { className: 'jv-account-error', key: 'err' }, javdbError || javdbAccount.error) : null,
            h('p', { className: 'jv-account-note', key: 'note' }, t('javdbTokenHint')),
          ]),
          h('section', { className: 'jv-setting-card', key: 'provider' }, [
            h('h3', { key: 'h' }, t('settingsProvider')),
            h('p', { key: 'p' }, 'JavDB · ' + (health && health.base ? health.base : '自动选线中…')),
            h('div', { className: 'jv-kv', key: 'status' }, [h('span', { key: 'k' }, t('settingsStatus')), h('b', { key: 'v', style: { color: health ? 'var(--dsw-alias-state-success-primary)' : healthError ? 'var(--dsw-alias-state-error-primary)' : 'inherit' } }, health ? t('settingsConnected') : healthError ? t('settingsDisconnected') : t('loading'))]),
            h('div', { className: 'jv-kv', key: 'cache' }, [h('span', { key: 'k' }, t('settingsCache')), h('b', { key: 'v' }, health ? String(health.cacheEntries || 0) : '—')]),
            healthError ? h('p', { key: 'err', style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 8 } }, healthError) : null,
            h('div', { className: 'jv-setting-actions', key: 'a' }, [
              h('button', { className: 'jv-btn', key: 'r', onClick: reloadHealth }, [h(IconRefresh, { key: 'i', width: 14, height: 14 }), t('settingsRefresh')]),
            ]),
          ]),
          h('section', { className: 'jv-setting-card', key: 'online' }, [
            h('h3', { key: 'h' }, t('onlinePlay')),
            h('p', { key: 'p' }, t('missavAutoDesc')),
            h('div', { className: 'jv-kv', key: 'kv' }, [
              h('span', { key: 'k' }, t('missavAutoTitle')),
              h('b', { key: 'v' }, missavAuto ? t('missavAutoOn') : t('missavAutoOff')),
            ]),
            h('div', { className: 'jv-setting-actions', key: 'a' }, [
              h('button', {
                className: 'jv-btn' + (missavAuto ? '' : ' primary'),
                key: 'm', type: 'button',
                'aria-pressed': missavAuto ? 'true' : 'false',
                onClick: toggleMissavAuto,
              }, missavAuto ? t('missavAutoDisable') : t('missavAutoEnable')),
            ]),
          ]),
          h('section', { className: 'jv-setting-card', key: 'data' }, [
            h('h3', { key: 'h' }, t('settingsData')),
            h('p', { key: 'p' }, t('favorites') + ' ' + favorites.length + ' · ' + t('history') + ' ' + history.length),
            h('div', { className: 'jv-setting-actions', key: 'a' }, [
              h('button', { className: 'jv-btn', key: 'e', onClick: exportData }, [h(IconExternal, { key: 'i', width: 14, height: 14 }), t('settingsExport')]),
              h('button', { className: 'jv-btn', key: 'h', onClick: clearHistory }, t('settingsClearHistory')),
              h('button', { className: 'jv-btn', key: 'f', onClick: clearFavorites }, t('settingsClearFavorites')),
            ]),
          ]),
          h('section', { className: 'jv-setting-card', key: 'about' }, [
            h('h3', { key: 'h' }, t('settingsAbout')),
            h('p', { key: 'p' }, t('settingsAboutText')),
            h('div', { className: 'jv-kv', key: 'v' }, [h('span', { key: 'k' }, t('source')), h('b', { key: 'v' }, 'JavDB')]),
            h('p', { key: 'd', style: { marginTop: 10, color: 'var(--dsw-alias-state-warn-primary)' } }, t('settingsDisclaimer')),
            h('p', { key: 'ver', style: { marginTop: 8, opacity: .7 } }, t('settingsVersion')),
          ]),
        ]),
        toast ? h('div', { className: 'jv-toast', key: 'toast' }, toast) : null,
      ])
    }

    // ===== 115 网盘 =====

    function Drive115LoginModal({ t, onClose, onSuccess }) {
      const [qr, setQr] = useState(null)
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState('')
      const [manualOpen, setManualOpen] = useState(false)
      const [cookie, setCookie] = useState('')
      const [busy, setBusy] = useState(false)

      const start = useCallback(async () => {
        setStatus('loading')
        setError('')
        try {
          const data = await api('/api/115/auth/qr', { method: 'POST' })
          setQr(data)
          setStatus('waiting')
        } catch (err) {
          setStatus('error')
          setError(err?.message || t('drive115QrFailed'))
        }
      }, [t])

      useEffect(() => {
        start()
      }, [start])

      useEffect(() => {
        if (!qr?.sessionId || status === 'success') return undefined
        let alive = true
        let timer = null
        const poll = async () => {
          try {
            const data = await api('/api/115/auth/qr/' + encodeURIComponent(qr.sessionId))
            if (!alive) return
            if (data.status === 'waiting' || data.status === 'scanned') {
              setStatus(data.status)
              timer = setTimeout(poll, 1800)
            } else if (data.status === 'success') {
              setStatus('success')
              // 这里不要依赖 effect 的 alive：status 变化会触发上一轮 effect cleanup，
              // 但登录成功回调仍必须执行，否则父组件永远不会刷新登录态。
              setTimeout(() => {
                onSuccess?.(data)
                onClose?.()
              }, 650)
            } else if (data.status === 'expired' || data.status === 'canceled') {
              setStatus('expired')
            }
          } catch (err) {
            if (alive) {
              setStatus('error')
              setError(err?.message || t('drive115QrFailed'))
            }
          }
        }
        timer = setTimeout(poll, 800)
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
        }
      }, [qr, status, onClose, onSuccess, t])

      const importCookie = async () => {
        if (!cookie.trim() || busy) return
        setBusy(true)
        setError('')
        try {
          const data = await api('/api/115/auth/cookie', {
            method: 'POST',
            body: JSON.stringify({ cookie: cookie.trim() }),
          })
          onSuccess?.(data)
          onClose?.()
        } catch (err) {
          setError(err?.message || t('drive115QrFailed'))
        } finally {
          setBusy(false)
        }
      }

      const statusText =
        status === 'scanned' ? t('drive115QrScanned')
          : status === 'success' ? t('drive115QrSuccess')
            : status === 'expired' ? t('drive115QrExpired')
              : status === 'error' ? t('drive115QrFailed')
                : t('drive115QrWaiting')

      return h('div', { className: 'jv-drive-modal-mask', onClick: onClose }, [
        h('div', { className: 'jv-drive-modal', key: 'modal', onClick: (event) => event.stopPropagation() }, [
          h('div', { className: 'jv-drive-modal-head', key: 'head' }, [
            h('div', { key: 'title' }, [
              h('b', { key: 't' }, t('drive115LoginTitle')),
              h('span', { key: 's' }, t('drive115LoginHint')),
            ]),
            h('button', { className: 'jv-icon-btn', key: 'close', type: 'button', title: t('playerClose'), onClick: onClose }, h(IconClose, { width: 15, height: 15 })),
          ]),
          status === 'success'
            ? h('div', { className: 'jv-drive-qr-state success', key: 'state' }, [h(IconCloud, { width: 24, height: 24 }), h('b', { key: 'b' }, t('drive115QrSuccess'))])
            : h('div', { className: 'jv-drive-qr-wrap', key: 'qr' }, [
                qr?.qrDataUrl
                  ? h('img', { key: 'img', src: qr.qrDataUrl, alt: '115 QR' })
                  : h('div', { className: 'jv-drive-qr-placeholder', key: 'ph' }, status === 'loading' ? h(Spinner, {}) : t('drive115QrFailed')),
                h('div', { className: 'jv-drive-qr-status' + (status === 'scanned' ? ' scanned' : ''), key: 's' }, [
                  status === 'loading' ? h(Spinner, { key: 'sp' }) : null,
                  h('span', { key: 'txt' }, statusText),
                ]),
              ]),
          error ? h('div', { className: 'jv-drive-error', key: 'err' }, error) : null,
          h('div', { className: 'jv-drive-modal-actions', key: 'actions' }, [
            h('button', { className: 'jv-btn', key: 'refresh', type: 'button', onClick: start, disabled: status === 'loading' }, [h(IconRefresh, { key: 'i', width: 13, height: 13 }), t('drive115RefreshQr')]),
            h('button', { className: 'jv-btn ghost', key: 'manual', type: 'button', onClick: () => setManualOpen((value) => !value) }, t('drive115CookieImport')),
          ]),
          manualOpen ? h('div', { className: 'jv-drive-manual', key: 'manual' }, [
            h('textarea', {
              key: 'input',
              value: cookie,
              placeholder: t('drive115CookiePlaceholder'),
              onChange: (event) => setCookie(event.target.value),
              rows: 3,
            }),
            h('button', { className: 'jv-btn primary', key: 'go', type: 'button', disabled: busy || !cookie.trim(), onClick: importCookie }, busy ? t('drive115Loading') : t('drive115CookieImportBtn')),
          ]) : null,
        ]),
      ])
    }

    function Drive115Panel({ code, t, onPlay, onToast, refreshToken }) {
      const panelVisible = usePanelActive()
      const [statusState, reloadStatus] = useApi('/api/115/status', [])
      const [matchState, reloadMatch] = useApi(code ? `/api/115/matches?code=${encodeURIComponent(code)}` : null, [code, refreshToken])
      const [taskState, reloadTasks] = useApi('/api/115/tasks?limit=20', [refreshToken])
      const [loginOpen, setLoginOpen] = useState(false)
      const [manual, setManual] = useState('')
      const [manualOpen, setManualOpen] = useState(false)
      const [dialog, setDialog] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState('')
      const status = statusState.data || {}
      const loggedIn = Boolean(status.loggedIn)
      const matches = matchState.data?.items || []
      const activeTasks = (taskState.data?.items || []).filter((item) => item.status === 0 || item.status === 1).slice(0, 2)
      const autoSubs = taskState.data?.autoSubtitles || {}

      useEffect(() => {
        if (!notice) return undefined
        const timer = setTimeout(() => setNotice(''), 2600)
        return () => clearTimeout(timer)
      }, [notice])

      useEffect(() => {
        if (!panelVisible) return undefined
        const active = (taskState.data?.items || []).some((item) => item.status === 0 || item.status === 1)
        if (!active) return undefined
        const timer = setInterval(() => {
          reloadMatch()
          reloadTasks()
        }, 6000)
        return () => clearInterval(timer)
      }, [panelVisible, taskState.data, reloadMatch, reloadTasks])

      const reloadAll = () => {
        reloadStatus()
        reloadMatch()
        reloadTasks()
      }

      const playFile = async (item) => {
        if (busy || !item?.fileId) return
        setBusy(item.fileId)
        try {
          const data = await api('/api/115/play?fileId=' + encodeURIComponent(item.fileId))
          onPlay({
            url: data.url,
            kind: data.kind,
            title: data.title || item.name,
            poster: null,
            proxy: 'none',
            code,
            driveFile: { fileId: item.fileId, name: item.name, parentId: item.parentId },
            persistKey: code ? 'movie:' + code : '115:' + item.fileId,
          })
        } catch (error) {
          setNotice(error?.message || t('playerError'))
        } finally {
          setBusy('')
        }
      }

      const deleteFile = async (item) => {
        if (!item?.fileId || busy) return
        setBusy(item.fileId)
        try {
          await api('/api/115/files/' + encodeURIComponent(item.fileId), { method: 'DELETE' })
          setNotice(t('drive115Deleted'))
          reloadAll()
        } catch (error) {
          setNotice(error?.message || t('unknownError'))
        } finally {
          setBusy('')
        }
      }

      const submitManual = async () => {
        if (!manual.trim() || busy) return
        setBusy('manual')
        try {
          const data = await api('/api/115/tasks', {
            method: 'POST',
            body: JSON.stringify({ url: manual.trim(), code }),
          })
          setManual('')
          setNotice(data.duplicate ? t('drive115TaskExists') : t('drive115TaskAdded'))
          reloadTasks()
          onToast?.(data.duplicate ? t('drive115TaskExists') : t('drive115TaskAdded'))
        } catch (error) {
          setNotice(error?.message || t('unknownError'))
        } finally {
          setBusy('')
        }
      }

      const onLoginSuccess = () => {
        reloadAll()
        setNotice(t('drive115QrSuccess'))
        onToast?.(t('drive115QrSuccess'))
      }

      return h('section', { className: 'jv-panel jv-drive-panel' }, [
        h('div', { className: 'jv-drive-head', key: 'head' }, [
          h('h3', { key: 'title' }, [h(IconCloud, { key: 'i', width: 15, height: 15 }), h('span', { key: 's' }, t('drive115Title'))]),
          loggedIn
            ? h('div', { className: 'jv-drive-account', key: 'account' }, [
                h('span', {
                  className: 'jv-drive-chip', key: 'n',
                  title: status.space ? t('drive115Space') + ' ' + formatBytes(status.space.remain) + ' ' + t('drive115Remain') : '',
                }, [status.account?.nickname || '115', status.space ? ' · ' + formatBytes(status.space.remain) : ''].join('')),
                h('button', { className: 'jv-icon-btn', key: 'refresh', type: 'button', title: t('drive115Refresh'), onClick: reloadAll }, h(IconRefresh, { width: 13, height: 13 })),
              ])
            : h('button', { className: 'jv-btn', key: 'login', type: 'button', onClick: () => setLoginOpen(true) }, [h(IconQr, { key: 'i', width: 13, height: 13 }), t('drive115Login')]),
        ]),
        !loggedIn
          ? h('div', { className: 'jv-drive-empty', key: 'login' }, [
              h('b', { key: 't' }, t('drive115LoggedOut')),
              h('span', { key: 's' }, status.expired ? t('drive115AuthExpired') : (statusState.error || t('drive115LoggedOutHint'))),
              h('button', { className: 'jv-btn', key: 'b', type: 'button', onClick: () => setLoginOpen(true) }, t('drive115Login')),
            ])
          : h('div', { key: 'body' }, [
              !code
                ? h('div', { className: 'jv-drive-empty', key: 'nocode' }, t('drive115NoCode'))
                : matchState.loading && !matches.length
                  ? h('div', { className: 'jv-drive-empty', key: 'loading' }, [h(Spinner, { key: 's' }), t('drive115Loading')])
                  : matches.length
                    ? h('div', { className: 'jv-drive-file-list', key: 'matches' }, matches.map((item) => h('div', {
                        className: 'jv-drive-file' + (busy === item.fileId ? ' is-busy' : ''),
                        key: item.fileId,
                        role: 'button',
                        tabIndex: 0,
                        title: t('drive115Play'),
                        onClick: () => playFile(item),
                        onKeyDown: (event) => {
                          if (event.target !== event.currentTarget) return
                          if (event.key !== 'Enter' && event.key !== ' ') return
                          event.preventDefault()
                          playFile(item)
                        },
                      }, [
                        h('div', { className: 'jv-drive-file-ico', key: 'ico' }, h(IconFilm, { width: 16, height: 16 })),
                        h('div', { className: 'jv-drive-file-body', key: 'body' }, [
                          h('div', { className: 'jv-drive-file-name', key: 'name', title: item.name }, item.name),
                          h('div', { className: 'jv-drive-file-meta', key: 'meta' }, [
                            item.quality ? h('span', { className: 'jv-mini-badge hd', key: 'q' }, item.quality) : null,
                            h('span', { key: 's' }, formatBytes(item.size)),
                          ]),
                        ]),
                        h('div', { className: 'jv-drive-file-actions', key: 'actions' }, [
                          h('button', {
                            className: 'jv-btn', key: 'play', type: 'button',
                            disabled: busy === item.fileId,
                            onClick: (event) => { event.stopPropagation(); playFile(item) },
                          }, [
                            h(IconPlay, { key: 'i', width: 12, height: 12 }),
                            busy === item.fileId ? t('drive115Loading') : t('drive115Play'),
                          ]),
                          h('button', {
                            className: 'jv-icon-btn danger', key: 'del', type: 'button', title: t('drive115Delete'),
                            disabled: busy === item.fileId,
                            onClick: (event) => { event.stopPropagation(); setDialog({ kind: 'delete-file', file: item }) },
                          }, h(IconTrash, { width: 14, height: 14 })),
                        ]),
                      ])))
                    : h('div', { className: 'jv-drive-empty', key: 'empty' }, [
                        h('b', { key: 't' }, t('drive115NoMatch')),
                        h('span', { key: 's' }, matchState.error || t('drive115NoMatchHint')),
                        h('button', { className: 'jv-btn', key: 'refresh', type: 'button', onClick: reloadMatch }, t('drive115Refresh')),
                      ]),
              h('div', { className: 'jv-drive-manual-toggle', key: 'manual-toggle' }, [
                h('button', {
                  className: 'jv-btn plain', key: 'b', type: 'button',
                  onClick: () => setManualOpen((value) => !value),
                }, [h(IconUpload, { key: 'i', width: 13, height: 13 }), manualOpen ? t('drive115ManualClose') : t('drive115ManualAdd')]),
              ]),
              manualOpen ? h('div', { className: 'jv-drive-manual-form', key: 'manual' }, [
                h('div', { className: 'jv-online-hint', key: 'hint' }, t('drive115CloudHint')),
                h('div', { className: 'jv-drive-manual-row', key: 'row' }, [
                  h('input', {
                    key: 'input',
                    value: manual,
                    placeholder: t('drive115ManualPlaceholder'),
                    onChange: (event) => setManual(event.target.value),
                    onKeyDown: (event) => { if (event.key === 'Enter') submitManual() },
                  }),
                  h('button', { className: 'jv-btn', key: 'go', type: 'button', disabled: busy === 'manual' || !manual.trim(), onClick: submitManual }, busy === 'manual' ? t('drive115Loading') : t('drive115Submit')),
                ]),
              ]) : null,
              activeTasks.length ? h('div', { className: 'jv-drive-active', key: 'tasks' }, [
                h('div', { className: 'jv-drive-active-head', key: 'h' }, [h(IconCloud, { key: 'i', width: 12, height: 12 }), t('drive115ActiveTasks') + ' · ' + activeTasks.length]),
                ...activeTasks.map((task) => h('div', { className: 'jv-drive-active-row', key: task.infoHash || task.name }, [
                  h('span', { className: 'jv-drive-active-name', key: 'n', title: task.name || task.url }, task.name || task.url || task.infoHash),
                  autoSubs[task.infoHash] ? h('span', { className: 'jv-drive-auto-chip' + (autoSubs[task.infoHash].status === 'done' ? ' done' : ''), key: 'a', title: autoSubs[task.infoHash].message || '' }, autoSubtitleLabel(autoSubs[task.infoHash], t)) : null,
                  h('span', { className: 'jv-drive-active-bar', key: 'b' }, h('span', { style: { width: Math.max(0, Math.min(100, task.percent || 0)) + '%' } })),
                  h('span', { className: 'jv-drive-active-pct', key: 'p' }, Math.round(task.percent || 0) + '%'),
                ])),
              ]) : null,
              notice ? h('div', { className: 'jv-drive-notice', key: 'notice' }, notice) : null,
            ]),
        dialog ? h(ConfirmDialog, {
          key: 'dialog',
          title: t('drive115DeleteTitle'),
          description: t('drive115DeleteDesc', { name: (dialog.file && dialog.file.name) || '' }),
          confirmLabel: t('dialogConfirm'),
          cancelLabel: t('dialogCancel'),
          danger: true,
          onCancel: () => setDialog(null),
          onConfirm: () => {
            const file = dialog.file
            setDialog(null)
            if (file) deleteFile(file)
          },
        }) : null,
        loginOpen ? h(Drive115LoginModal, { t, onClose: () => setLoginOpen(false), onSuccess: onLoginSuccess }) : null,
      ])
    }

    function Drive115Page({ t, onToast, onOpenDetail }) {
      const panelVisible = usePanelActive()
      // 默认进「封面墙」：视频库只有文件名，看不出是什么片；封面墙能直接看图。
      const [tab, setTab] = useState('wall')
      const [statusTick, setStatusTick] = useState(0)
      const [statusState, reloadStatus] = useApi('/api/115/status', [statusTick])
      const [crumbs, setCrumbs] = useState([{ cid: '0', name: '' }])
      const cid = crumbs[crumbs.length - 1].cid
      const [fileSearchInput, setFileSearchInput] = useState('')
      const [fileSearch, setFileSearch] = useState('')
      const [fileTick, setFileTick] = useState(0)
      const [fileState, reloadFiles] = useApi(
        tab === 'files' ? `/api/115/files?cid=${encodeURIComponent(cid)}&limit=100${fileSearch ? '&search=' + encodeURIComponent(fileSearch) : ''}` : null,
        [tab, cid, fileSearch, fileTick],
      )
      const [taskTick, setTaskTick] = useState(0)
      const [taskState, reloadTasks] = useApi('/api/115/tasks?limit=50', [tab, taskTick])
      const [recycleTick, setRecycleTick] = useState(0)
      const [recycleState, reloadRecycle] = useApi(tab === 'recycle' ? '/api/115/recycle?limit=100' : null, [tab, recycleTick])
      const [settingsState, reloadSettings] = useApi(tab === 'settings' ? '/api/115/settings' : null, [tab])
      const [settingsForm, setSettingsForm] = useState({ rootCid: '0', defaultSaveCid: '0', autoSubtitle: true })
      const [loginOpen, setLoginOpen] = useState(false)
      const [dialog, setDialog] = useState(null)
      const [player, setPlayer] = useState(null)
      const [lastPlayed, setLastPlayed] = useState('')
      const [toast, setToast] = useState('')
      const [manual, setManual] = useState('')
      const [busy, setBusy] = useState('')
      const status = statusState.data || {}
      const loggedIn = Boolean(status.loggedIn)
      // 封面墙：把本地足迹传给后端做番号匹配（不调外部接口，防封杀）。
      // 足迹从 localStorage 读，切到封面墙时重新取一次，看完新片回来就能看到新封面。
      const wallLibrary = useMemo(() => safeStorageArray('dsh-jav:history'), [tab])
      // 只有「扫描」时才带 scan=1（真去打 115 列目录）；平时读后端落盘的快照。
      // 足迹变化不影响快照（匹配是后端实时算的），所以依赖里不需要 wallLibrary。
      const [wallScanTick, setWallScanTick] = useState(0)
      // 扫描中的独立标记：useApi 在「已有数据」时重新请求会把 loading 保持 false
      // （避免列表闪烁），所以不能拿它当扫描进度。这里自己记。
      const [wallScanning, setWallScanning] = useState(false)
      const wallState = useApi(
        tab === 'wall' && loggedIn
          ? `/api/115/wall?cid=0&limit=1200${wallScanTick ? '&scan=1' : ''}&library=${encodeURIComponent(JSON.stringify(wallLibrary))}`
          : '',
        [tab, loggedIn, wallScanTick],
      )
      // 扫描中的独立标记：useApi 在「已有数据」时重新请求会把 loading 保持 false
      // （避免列表闪烁），所以不能拿它当扫描进度。这里自己记。
      useEffect(() => {
        if (!wallScanning) return undefined
        if (wallState[0].loading) return undefined
        const timer = setTimeout(() => setWallScanning(false), 400)
        return () => clearTimeout(timer)
      }, [wallScanning, wallState])

      useEffect(() => {
        if (!toast) return undefined
        const timer = setTimeout(() => setToast(''), 2500)
        return () => clearTimeout(timer)
      }, [toast])

      useEffect(() => {
        if (!settingsState.data) return
        setSettingsForm({
          rootCid: settingsState.data.rootCid || '0',
          defaultSaveCid: settingsState.data.defaultSaveCid || '0',
          autoSubtitle: settingsState.data.autoSubtitle !== false,
        })
      }, [settingsState.data])

      useEffect(() => {
        if (!panelVisible || !loggedIn || (tab !== 'overview' && tab !== 'tasks')) return undefined
        const items = taskState.data?.items || []
        if (!items.some((item) => item.status === 0 || item.status === 1)) return undefined
        const timer = setInterval(() => setTaskTick((value) => value + 1), 5000)
        return () => clearInterval(timer)
      }, [panelVisible, loggedIn, tab, taskState.data])

      const notify = (message) => {
        setToast(message)
      }

      const loginSuccess = () => {
        reloadStatus()
        setStatusTick((value) => value + 1)
        notify(t('drive115QrSuccess'))
      }

      const logout = async () => {
        try {
          await api('/api/115/logout', { method: 'POST' })
          setStatusTick((value) => value + 1)
          notify(t('drive115LoggedOut'))
        } catch (error) {
          notify(error?.message || t('unknownError'))
        }
      }

      const playFile = async (file) => {
        if (!file?.fileId || busy) return
        setBusy(file.fileId)
        try {
          const data = await api('/api/115/play?fileId=' + encodeURIComponent(file.fileId))
          const title = data.title || file.name
          const fileCode = detectMovieCode(title)
          setLastPlayed(file.fileId)
          setPlayer({
            url: data.url,
            kind: data.kind,
            fileId: file.fileId,
            title,
            poster: null,
            proxy: 'none',
            code: fileCode,
            driveFile: { fileId: file.fileId, name: file.name || title, parentId: file.parentId },
            persistKey: fileCode ? 'movie:' + fileCode : '115:' + file.fileId,
          })
        } catch (error) {
          notify(error?.message || t('playerError'))
        } finally {
          setBusy('')
        }
      }

      const deleteFile = async (file) => {
        if (!file?.fileId || busy) return
        setBusy(file.fileId)
        try {
          await api('/api/115/files/' + encodeURIComponent(file.fileId), { method: 'DELETE' })
          notify(t('drive115Deleted'))
          reloadFiles()
          setFileTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        } finally {
          setBusy('')
        }
      }

      const openFolder = (item) => {
        if (!item?.fileId) return
        setCrumbs((list) => [...list, { cid: item.fileId, name: item.name }])
        setFileSearchInput('')
        setFileSearch('')
      }

      const goCrumb = (index) => {
        setCrumbs((list) => list.slice(0, Math.max(1, index + 1)))
        setFileSearchInput('')
        setFileSearch('')
      }

      const clearSearch = () => {
        setFileSearchInput('')
        setFileSearch('')
      }

      const playable = (fileState.data?.items || []).filter((item) => !item.isDir && item.fileId)
      const playIndex = player && player.fileId ? playable.findIndex((item) => item.fileId === player.fileId) : -1
      const playStep = (delta) => {
        const next = playable[playIndex + delta]
        if (next) playFile(next)
      }

      const submitManual = async () => {
        if (!manual.trim() || busy) return
        setBusy('manual')
        try {
          const data = await api('/api/115/tasks', { method: 'POST', body: JSON.stringify({ url: manual.trim() }) })
          setManual('')
          notify(data.duplicate ? t('drive115TaskExists') : t('drive115TaskAdded'))
          setTaskTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        } finally {
          setBusy('')
        }
      }

      const deleteTask = async (task) => {
        if (!task?.infoHash) return
        try {
          await api('/api/115/tasks/' + encodeURIComponent(task.infoHash), { method: 'DELETE' })
          notify(t('drive115TaskDelete'))
          setTaskTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        }
      }

      const restoreRecycle = async (item) => {
        try {
          await api('/api/115/recycle/restore', { method: 'POST', body: JSON.stringify({ ids: [item.rid] }) })
          notify(t('drive115Restore'))
          setRecycleTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        }
      }

      const purgeRecycle = async (item, password) => {
        try {
          await api('/api/115/recycle/clean', { method: 'POST', body: JSON.stringify({ ids: [item.rid], password }) })
          notify(t('drive115Purge'))
          setRecycleTick((value) => value + 1)
        } catch (error) {
          notify(error?.message || t('unknownError'))
        }
      }

      const saveSettings = async () => {
        try {
          await api('/api/115/settings', {
            method: 'PUT',
            body: JSON.stringify(settingsForm),
          })
          notify(t('drive115SettingsSaved'))
        } catch (error) {
          notify(error?.message || t('unknownError'))
        }
      }

      const tabs = [
        // 封面墙放在最前：视频库里只有文件名，看不出是什么片；
        // 这里按番号与本地足迹匹配出封面，点封面进详情、点播放直接播 115 文件。
        ['wall', t('drive115Wall'), null],
        ['overview', t('drive115Overview'), null],
        ['files', t('drive115Files'), null],
        ['tasks', t('drive115Tasks'), (taskState.data?.items || []).length || null],
        ['recycle', t('drive115Recycle'), null],
        ['settings', t('drive115Settings'), null],
      ]

      let body = null
      if (statusState.loading && !statusState.data) {
        body = h(DriveSkeleton, { key: 'loading', rows: 4 })
      } else if (!loggedIn) {
        body = h('section', { className: 'jv-panel jv-drive-login-card', key: 'login' }, [
          h('div', { className: 'jv-drive-login-icon', key: 'i' }, h(IconCloud, { width: 34, height: 34 })),
          h('h2', { key: 't' }, t('drive115LoggedOut')),
          h('p', { key: 's' }, statusState.error || t('drive115LoggedOutHint')),
          h('button', { className: 'jv-btn primary', key: 'b', type: 'button', onClick: () => setLoginOpen(true) }, [h(IconQr, { key: 'i', width: 14, height: 14 }), t('drive115Login')]),
        ])
      } else if (tab === 'wall') {
        // ===== 封面墙 =====
        // 视频库里只有文件名（基本只有番号），看不出是什么片。
        // 这里用「番号 ↔ 本地足迹」匹配出封面、标题，点封面进详情、点播放直接播 115 文件。
        const wall = wallState[0]
        const items = (wall.data && wall.data.items) || []
        body = h('div', { className: 'jv-drive-wall', key: 'wall' }, [
          h('div', { className: 'jv-drive-wall-head', key: 'head' }, [
            h('div', { key: 'l' }, [
              h('span', { className: 'jv-drive-wall-title', key: 't' }, t('drive115Wall')),
              h('span', { className: 'jv-drive-wall-sub', key: 's' },
                wallScanning
                  ? t('drive115WallScanning')
                  : wall.data && wall.data.hasSnapshot
                    ? t('drive115WallStat', { matched: wall.data.matched || 0, total: wall.data.total || 0 })
                    : t('drive115WallNoSnapshot')),
              wall.data && wall.data.snapshotAt
                ? h('span', { className: 'jv-drive-wall-sub', key: 'at' },
                    t('drive115WallSnapshotAt', { time: formatDateTime(wall.data.snapshotAt) }))
                : null,
            ]),
            h('button', {
              className: 'jv-btn primary', key: 'r', type: 'button',
              disabled: wallScanning,
              onClick: () => { setWallScanning(true); setWallScanTick((v) => v + 1) },
            }, wallScanning ? t('drive115WallScanningShort') : t('drive115WallScan')),
          ]),
          wall.error ? h(ErrorBanner, { key: 'err', message: wall.error, onRetry: () => setWallScanTick((v) => v + 1), t }) : null,
        // 扫描要逐个列 115 目录（每次至少 400ms 间隔），几十个目录就是几十秒。
        // 必须给出明确的进行中反馈，否则用户会以为「点了没反应」。
        wallScanning
          ? h('div', { className: 'jv-drive-wall-progress', key: 'prog' }, [
              h('span', { className: 'jv-drive-wall-spinner', key: 'sp' }),
              h('span', { key: 't' }, t('drive115WallScanningHint')),
            ])
          : null,
          wall.loading && !items.length
            ? h('div', { className: 'jv-drive-wall-grid', key: 'sk' }, Array.from({ length: 12 }, (_, i) =>
                h('div', { className: 'jv-drive-wall-card jv-drive-wall-skeleton', key: i })))
            : !items.length
              ? h(EmptyState, {
                  key: 'empty',
                  title: wall.data && wall.data.hasSnapshot ? t('drive115WallEmptyTitle') : t('drive115WallNoSnapshotTitle'),
                  hint: wall.data && wall.data.hasSnapshot ? t('drive115WallEmptyHint') : t('drive115WallNoSnapshotHint'),
                })
              : h('div', { className: 'jv-drive-wall-grid', key: 'grid' }, items.map((item) =>
                  h('div', { className: 'jv-drive-wall-card', key: item.fileId || item.code }, [
                    h('div', {
                      className: 'jv-drive-wall-cover', key: 'c', role: 'button', tabIndex: 0,
                      title: t('drive115WallOpenDetail'),
                      onClick: () => { if (item.movieId && onOpenDetail) onOpenDetail({ id: item.movieId, code: item.code, title: item.title, thumb: item.thumb, cover: item.cover }) },
                    }, [
                      item.thumb || item.cover
                        ? h('img', { key: 'i', src: imageUrl(item.thumb || item.cover), alt: item.code, loading: 'lazy' })
                        : h('span', { className: 'jv-drive-wall-nocover', key: 'i' }, item.code || '?'),
                      h('button', {
                        className: 'jv-drive-wall-play', key: 'p', type: 'button',
                        title: t('drive115WallPlay'),
                        onClick: async (event) => {
                          event.stopPropagation()
                          if (!item.fileId) return
                          // 和详情页里的 115 面板用同一套播放流程：
                          // 先换直链（/115/play），再交给播放器。
                          try {
                            const data = await api('/api/115/play?fileId=' + encodeURIComponent(item.fileId))
                            setPlayer({
                              url: data.url,
                              kind: data.kind,
                              title: data.title || item.fileName,
                              poster: item.thumb || null,
                              proxy: 'none',
                              code: item.code,
                              driveFile: { fileId: item.fileId, name: item.fileName },
                              persistKey: item.code ? 'movie:' + item.code : '115:' + item.fileId,
                            })
                          } catch (error) {
                            setToast(error?.message || t('playerError'))
                          }
                        },
                      }, h(IconPlay, { width: 16, height: 16 })),
                      h('span', { className: 'jv-drive-wall-badge', key: 'b' }, item.code),
                    ]),
                    h('div', { className: 'jv-drive-wall-meta', key: 'm' }, [
                      h('b', { key: 't', title: item.title }, item.title || item.fileName),
                      h('span', { key: 's' }, formatBytes(item.size)),
                    ]),
                  ]),
                )),
          wall.data && wall.data.unmatched
            ? h('div', { className: 'jv-drive-wall-hint', key: 'hint' }, t('drive115WallUnmatched', { n: wall.data.unmatched }))
            : null,
        ])
      } else if (tab === 'overview') {
        const tasks = taskState.data?.items || []
        const activeTasks = tasks.filter((task) => task.status === 0 || task.status === 1)
        const autoSubs = taskState.data?.autoSubtitles || {}
        const spacePercent = status.space && status.space.total ? Math.min(100, Math.round(status.space.used / status.space.total * 100)) : 0
        const nickname = (status.account && status.account.nickname) || t('drive115Title')
        body = h('div', { className: 'jv-drive-overview', key: 'overview' }, [
          h('section', { className: 'jv-panel jv-drive-summary', key: 'account' }, [
            h('div', { className: 'jv-drive-summary-top', key: 'top' }, [
              h('div', { className: 'jv-drive-avatar', key: 'a' }, String(nickname).slice(0, 1).toUpperCase()),
              h('div', { className: 'jv-drive-summary-id', key: 'id' }, [
                h('b', { key: 'n', title: nickname }, nickname),
                h('span', { key: 's' }, [
                  status.account?.vip || t('drive115Vip'),
                  status.space ? t('drive115Space') + ' ' + formatBytes(status.space.total) : null,
                ].filter(Boolean).join(' · ')),
              ]),
              h('button', {
                className: 'jv-btn', key: 'r', type: 'button',
                onClick: () => reloadStatus(),
              }, [h(IconRefresh, { key: 'i', width: 13, height: 13 }), t('drive115Refresh')]),
            ]),
            status.space
              ? h('div', { className: 'jv-drive-space-bar', key: 'bar', title: spacePercent + '%' }, h('span', { style: { width: spacePercent + '%' } }))
              : null,
            h('div', { className: 'jv-drive-summary-stats', key: 'stats' }, [
              status.space ? h('div', { key: 'used' }, [h('b', { key: 'b' }, formatBytes(status.space.used)), h('span', { key: 's' }, t('drive115Used'))]) : null,
              status.space ? h('div', { key: 'remain' }, [h('b', { key: 'b' }, formatBytes(status.space.remain)), h('span', { key: 's' }, t('drive115Remain'))]) : null,
              h('div', { key: 'tasks' }, [h('b', { key: 'b' }, String(activeTasks.length)), h('span', { key: 's' }, t('drive115Tasks'))]),
            ]),
          ]),
          h('section', { className: 'jv-panel', key: 'manual' }, [
            h('h3', { key: 'h' }, t('drive115Manual')),
            h('div', { className: 'jv-drive-manual-box', key: 'box' }, [
              h('input', { key: 'i', value: manual, placeholder: t('drive115ManualPlaceholder'), onChange: (event) => setManual(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter') submitManual() } }),
              h('button', { className: 'jv-btn primary', key: 'b', type: 'button', disabled: busy === 'manual' || !manual.trim(), onClick: submitManual }, busy === 'manual' ? t('drive115Loading') : t('drive115Submit')),
            ]),
          ]),
          h('section', { className: 'jv-panel', key: 'tasks' }, [
            h('div', { className: 'jv-drive-head', key: 'h' }, [
              h('h3', { key: 't' }, t('drive115Tasks')),
              h('button', { className: 'jv-more', key: 'more', type: 'button', onClick: () => setTab('tasks') }, t('drive115ViewAll') + ' →'),
            ]),
            activeTasks.length
              ? h('div', { className: 'jv-drive-task-list', key: 'list' }, activeTasks.slice(0, 3).map((task) => h('div', { className: 'jv-drive-task', key: task.infoHash || task.name }, [
                  h('div', { className: 'jv-drive-task-head', key: 'h' }, [h('b', { key: 'n' }, task.name || task.url || task.infoHash), h('span', { key: 's' }, driveTaskLabel(task, t) + (task.percent ? ' · ' + Math.round(task.percent) + '%' : '')), autoSubs[task.infoHash] ? h('span', { className: 'jv-drive-auto-chip' + (autoSubs[task.infoHash].status === 'done' ? ' done' : autoSubs[task.infoHash].status === 'failed' ? ' failed' : ''), key: 'a', title: autoSubs[task.infoHash].message || '' }, autoSubtitleLabel(autoSubs[task.infoHash], t)) : null]),
                  h('div', { className: 'jv-drive-progress', key: 'p' }, h('span', { style: { width: Math.max(0, Math.min(100, task.percent || 0)) + '%' } })),
                ])))
              : h('div', { className: 'jv-drive-empty', key: 'empty' }, [
                  h('b', { key: 'b' }, t('drive115NoActiveTask')),
                  h('span', { key: 's' }, t('drive115ManualHint')),
                ]),
          ]),
        ])
      } else if (tab === 'files') {
        const items = fileState.data?.items || []
        body = h('div', { className: 'jv-drive-files-page', key: 'files' }, [
          h('div', { className: 'jv-drive-toolbar', key: 'bar' }, [
            fileSearch
              ? h('div', { className: 'jv-drive-crumbs', key: 'crumbs' }, [
                  h('button', { className: 'jv-drive-crumb', key: 'back', type: 'button', onClick: clearSearch }, [
                    h(IconArrowLeft, { key: 'i', width: 12, height: 12 }),
                    t('drive115BackToFolder'),
                  ]),
                  h('span', { className: 'jv-drive-crumb-sep', key: 'sep' }, '/'),
                  h('span', { className: 'jv-drive-crumb', key: 'q', 'aria-current': 'page' }, '“' + fileSearch + '”'),
                ])
              : h('div', { className: 'jv-drive-crumbs', key: 'crumbs' }, crumbs.map((crumb, index) => [
                  index ? h('span', { className: 'jv-drive-crumb-sep', key: 'sep-' + index }, '/') : null,
                  h('button', {
                    className: 'jv-drive-crumb', key: crumb.cid + '-' + index, type: 'button',
                    'aria-current': index === crumbs.length - 1 ? 'page' : undefined,
                    onClick: () => goCrumb(index),
                  }, index === 0 ? t('drive115Root') : crumb.name),
                ])),
            h('div', { className: 'jv-input-wrap', key: 'search' }, [
              h(IconSearch, { key: 'i', width: 15, height: 15 }),
              h('input', {
                key: 'in', value: fileSearchInput, placeholder: t('drive115FileSearch'),
                onChange: (event) => setFileSearchInput(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') { setFileSearch(fileSearchInput.trim()); setFileTick((v) => v + 1) }
                },
              }),
              fileSearchInput ? h('button', {
                className: 'jv-icon-btn', key: 'clear', type: 'button', title: t('drive115ClearSearch'),
                onClick: clearSearch,
              }, h(IconClose, { width: 12, height: 12 })) : null,
            ]),
            h('button', { className: 'jv-btn', key: 'refresh', type: 'button', onClick: () => setFileTick((v) => v + 1) }, [h(IconRefresh, { key: 'i', width: 13, height: 13 }), t('drive115Refresh')]),
          ]),
          fileState.loading && !items.length
            ? h(DriveSkeleton, { key: 'loading', rows: 6 })
            : fileState.error && !items.length
              ? h(ErrorBanner, { key: 'err', message: fileState.error, onRetry: () => setFileTick((v) => v + 1), t })
              : !items.length
                ? h('div', { className: 'jv-drive-empty', key: 'empty' }, [
                    h('b', { key: 'b' }, fileSearch ? t('drive115NoSearchResult') : t('drive115NoFiles')),
                    h('span', { key: 's' }, t('drive115NoFilesHint')),
                  ])
                : h('div', { className: 'jv-drive-file-list', key: 'list' }, items.map((item) => h('div', {
                    className: 'jv-drive-file' + (item.isDir ? ' is-folder' : '') + (lastPlayed === item.fileId ? ' is-recent' : '') + (busy === item.fileId ? ' is-busy' : ''),
                    key: item.fileId,
                    role: 'button',
                    tabIndex: 0,
                    title: item.isDir ? t('drive115OpenFolder') : t('drive115Play'),
                    onClick: () => (item.isDir ? openFolder(item) : playFile(item)),
                    onKeyDown: (event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      if (item.isDir) openFolder(item)
                      else playFile(item)
                    },
                  }, [
                    h('div', { className: 'jv-drive-file-ico', key: 'ico' }, item.isDir ? h(IconFolder, { width: 16, height: 16 }) : h(IconPlay, { width: 14, height: 14 })),
                    h('div', { className: 'jv-drive-file-body', key: 'body' }, [
                      h('div', { className: 'jv-drive-file-name', key: 'n', title: item.name }, item.name),
                      h('div', { className: 'jv-drive-file-meta', key: 'm' }, [
                        item.quality ? h('span', { className: 'jv-mini-badge hd', key: 'q' }, item.quality) : null,
                        !item.isDir ? h('span', { key: 's' }, formatBytes(item.size)) : h('span', { key: 's' }, t('drive115Folder')),
                      ]),
                    ]),
                    item.isDir
                      ? h('span', { className: 'jv-drive-file-chev', key: 'chev' }, h(IconArrowRight, { width: 14, height: 14 }))
                      : h('div', { className: 'jv-drive-file-actions', key: 'a' }, [
                          lastPlayed === item.fileId ? h('span', { className: 'jv-mini-badge', key: 'p' }, t('drive115LastPlayed')) : null,
                          h('button', {
                            className: 'jv-icon-btn danger', key: 'del', type: 'button', title: t('drive115Delete'),
                            disabled: busy === item.fileId,
                            onClick: (event) => { event.stopPropagation(); setDialog({ kind: 'delete-file', file: item }) },
                          }, h(IconTrash, { width: 14, height: 14 })),
                        ]),
                  ]))),
        ])
      } else if (tab === 'tasks') {
        const tasks = taskState.data?.items || []
        const autoSubs = taskState.data?.autoSubtitles || {}
        body = h('div', { className: 'jv-drive-tasks-page', key: 'tasks' }, [
          h('div', { className: 'jv-drive-toolbar', key: 'bar' }, [
            h('div', { className: 'jv-drive-toolbar-title', key: 't' }, t('drive115TaskCount', { n: tasks.length })),
            h('button', { className: 'jv-btn', key: 'r', type: 'button', onClick: () => setTaskTick((v) => v + 1) }, [h(IconRefresh, { key: 'i', width: 13, height: 13 }), t('drive115Refresh')]),
          ]),
          taskState.loading && !tasks.length
            ? h(DriveSkeleton, { key: 'loading', rows: 5 })
            : tasks.length
            ? h('div', { className: 'jv-drive-task-list', key: 'list' }, tasks.map((task) => h('div', { className: 'jv-drive-task', key: task.infoHash || task.name }, [
                h('div', { className: 'jv-drive-task-head', key: 'h' }, [
                  h('b', { key: 'n', title: task.name || task.url }, task.name || task.url || task.infoHash),
                  h('span', { className: 'jv-drive-chip', key: 's' }, driveTaskLabel(task, t)),
                  autoSubs[task.infoHash] ? h('span', { className: 'jv-drive-auto-chip' + (autoSubs[task.infoHash].status === 'done' ? ' done' : autoSubs[task.infoHash].status === 'failed' ? ' failed' : ''), key: 'a', title: autoSubs[task.infoHash].message || '' }, autoSubtitleLabel(autoSubs[task.infoHash], t)) : null,
                ]),
                h('div', { className: 'jv-drive-progress', key: 'p' }, h('span', { style: { width: Math.max(0, Math.min(100, task.percent || 0)) + '%' } })),
                h('div', { className: 'jv-drive-task-foot', key: 'f' }, [
                  h('span', { key: 'p' }, Math.round(task.percent || 0) + '%'),
                  task.size ? h('span', { key: 's' }, formatBytes(task.size)) : null,
                  task.error ? h('span', { className: 'error', key: 'e' }, task.error) : null,
                  h('button', { className: 'jv-btn', key: 'd', type: 'button', onClick: () => setDialog({ kind: 'delete-task', task }) }, t('drive115TaskDelete')),
                ]),
              ])))
            : h('div', { className: 'jv-drive-empty', key: 'empty' }, [
                h('b', { key: 'b' }, t('drive115TaskEmpty')),
                h('span', { key: 's' }, t('drive115ManualHint')),
              ]),
        ])
      } else if (tab === 'recycle') {
        const items = recycleState.data?.items || []
        body = h('div', { className: 'jv-drive-recycle-page', key: 'recycle' }, [
          h('div', { className: 'jv-drive-toolbar', key: 'bar' }, [
            h('div', { className: 'jv-drive-toolbar-title', key: 't' }, t('drive115Recycle')),
            h('button', { className: 'jv-btn', key: 'r', type: 'button', onClick: () => setRecycleTick((v) => v + 1) }, [h(IconRefresh, { key: 'i', width: 13, height: 13 }), t('drive115Refresh')]),
          ]),
          recycleState.loading && !items.length
            ? h(DriveSkeleton, { key: 'loading', rows: 4 })
            : items.length
            ? h('div', { className: 'jv-drive-file-list', key: 'list' }, items.map((item) => h('div', { className: 'jv-drive-file', key: item.rid }, [
                h('div', { className: 'jv-drive-file-ico', key: 'i' }, h(IconTrash, { width: 16, height: 16 })),
                h('div', { className: 'jv-drive-file-body', key: 'b' }, [
                  h('div', { className: 'jv-drive-file-name', key: 'n', title: item.name }, item.name),
                  h('div', { className: 'jv-drive-file-meta', key: 'm' }, [h('span', { key: 's' }, formatBytes(item.size)), item.parentName ? h('span', { key: 'p' }, item.parentName) : null]),
                ]),
                h('div', { className: 'jv-drive-file-actions', key: 'a' }, [
                  h('button', { className: 'jv-btn', key: 'r', type: 'button', onClick: () => restoreRecycle(item) }, t('drive115Restore')),
                  h('button', { className: 'jv-btn danger', key: 'p', type: 'button', onClick: () => setDialog({ kind: 'purge', item }) }, t('drive115Purge')),
                ]),
              ])))
            : h('div', { className: 'jv-drive-empty', key: 'empty' }, [
                h('b', { key: 'b' }, t('drive115RecycleEmpty')),
                h('span', { key: 's' }, t('drive115RecycleEmptyHint')),
              ]),
        ])
      } else if (tab === 'settings') {
        body = h('div', { className: 'jv-drive-settings-page', key: 'settings' }, [
          h('section', { className: 'jv-panel', key: 'panel' }, [
            h('h3', { key: 'h' }, t('drive115Settings')),
            h('label', { className: 'jv-drive-field', key: 'root' }, [h('span', { key: 'l' }, t('drive115SettingsRootCid')), h('input', { key: 'i', value: settingsForm.rootCid, onChange: (event) => setSettingsForm({ ...settingsForm, rootCid: event.target.value }) })]),
            h('label', { className: 'jv-drive-field', key: 'save' }, [h('span', { key: 'l' }, t('drive115SettingsSaveCid')), h('input', { key: 'i', value: settingsForm.defaultSaveCid, onChange: (event) => setSettingsForm({ ...settingsForm, defaultSaveCid: event.target.value }) })]),
            h('label', { className: 'jv-drive-field jv-drive-check', key: 'auto-subtitle' }, [
              h('input', { key: 'i', type: 'checkbox', checked: settingsForm.autoSubtitle !== false, onChange: (event) => setSettingsForm({ ...settingsForm, autoSubtitle: event.target.checked }) }),
              h('div', { key: 'body' }, [
                h('b', { key: 't' }, t('drive115AutoSubtitleSetting')),
                h('span', { key: 'h' }, t('drive115AutoSubtitleSettingHint')),
              ]),
            ]),
            h('div', { className: 'jv-setting-actions', key: 'a' }, [h('button', { className: 'jv-btn primary', key: 's', type: 'button', onClick: saveSettings }, t('drive115Save'))]),
          ]),
          h('section', { className: 'jv-panel', key: 'status' }, [
            h('h3', { key: 'h' }, t('drive115Status')),
            h('div', { className: 'jv-kv', key: 'a' }, [h('span', { key: 'k' }, t('drive115Vip')), h('b', { key: 'v' }, status.account?.vip || '—')]),
            h('div', { className: 'jv-kv', key: 'b' }, [h('span', { key: 'k' }, t('settingsStatus')), h('b', { key: 'v' }, loggedIn ? t('settingsConnected') : t('drive115LoggedOut'))]),
            h('button', { className: 'jv-btn danger', key: 'logout', type: 'button', onClick: () => setDialog({ kind: 'logout' }) }, t('drive115Logout')),
          ]),
        ])
      }

      return h('div', { className: 'jv-page jv-drive-page' }, [
        h('div', { className: 'jv-page-head', key: 'head' }, [
          h('div', { key: 'l' }, [
            h('h1', { className: 'jv-page-title', key: 't' }, t('drive115Title')),
            h('div', { className: 'jv-page-sub', key: 's' }, t('drive115Sub')),
          ]),
          h('div', { className: 'jv-drive-head-actions', key: 'a' }, [
            loggedIn ? h('span', { className: 'jv-drive-chip', key: 'n' }, status.account?.nickname || '115') : null,
            loggedIn
              ? h('button', { className: 'jv-btn', key: 'logout', type: 'button', onClick: () => setDialog({ kind: 'logout' }) }, t('drive115Logout'))
              : h('button', { className: 'jv-btn primary', key: 'login', type: 'button', onClick: () => setLoginOpen(true) }, [h(IconQr, { key: 'i', width: 14, height: 14 }), t('drive115Login')]),
          ]),
        ]),
        loggedIn ? h('div', { className: 'jv-drive-tabs', key: 'tabs', role: 'tablist', 'aria-label': t('drive115Title') }, tabs.map(([value, label, count], index) => h('button', {
          key: value,
          role: 'tab',
          'aria-selected': tab === value,
          tabIndex: tab === value ? 0 : -1,
          className: 'jv-drive-tab' + (tab === value ? ' active' : ''),
          type: 'button',
          onClick: () => setTab(value),
          onKeyDown: (event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
            event.preventDefault()
            const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
            setTab(tabs[next][0])
          },
        }, [
          h('span', { key: 'l' }, label),
          count ? h('span', { className: 'jv-drive-tab-count', key: 'c' }, String(count)) : null,
        ]))) : null,
        body,
        toast ? h('div', { className: 'jv-toast', key: 'toast' }, toast) : null,
        dialog ? h(ConfirmDialog, {
          key: 'dialog',
          title: dialog.kind === 'logout' ? t('drive115LogoutTitle')
            : dialog.kind === 'delete-file' ? t('drive115DeleteTitle')
              : dialog.kind === 'purge' ? t('drive115PurgeTitle')
                : t('drive115TaskDeleteTitle'),
          description: dialog.kind === 'logout' ? t('drive115LogoutDesc')
            : dialog.kind === 'delete-file' ? t('drive115DeleteDesc', { name: (dialog.file && dialog.file.name) || '' })
              : dialog.kind === 'purge' ? t('drive115PurgeDesc')
                : t('drive115TaskDeleteDesc', { name: (dialog.task && (dialog.task.name || dialog.task.url)) || '' }),
          confirmLabel: t('dialogConfirm'),
          cancelLabel: t('dialogCancel'),
          danger: true,
          input: dialog.kind === 'purge' ? { placeholder: t('drive115SecurityKeyPlaceholder'), defaultValue: '000000' } : null,
          onCancel: () => setDialog(null),
          onConfirm: (value) => {
            const current = dialog
            setDialog(null)
            if (!current) return
            if (current.kind === 'logout') logout()
            else if (current.kind === 'delete-file') deleteFile(current.file)
            else if (current.kind === 'purge') purgeRecycle(current.item, value)
            else if (current.kind === 'delete-task') deleteTask(current.task)
          },
        }) : null,
        player ? h(PlayerOverlay, {
          key: 'drive-player',
          url: player.url,
          kind: player.kind,
          title: player.title,
          poster: player.poster,
          proxy: 'none',
          code: player.code,
          driveFile: player.driveFile,
          persistKey: player.persistKey,
          hasPrev: playIndex > 0,
          hasNext: playIndex >= 0 && playIndex < playable.length - 1,
          onPrev: () => playStep(-1),
          onNext: () => playStep(1),
          onClose: () => setPlayer(null),
          t,
        }) : null,
        loginOpen ? h(Drive115LoginModal, { t, onClose: () => setLoginOpen(false), onSuccess: loginSuccess }) : null,
      ])
    }

    // ===== 主面板 =====

    function createPanel(ctx) {
      return function JavPanel() {
        const t = useMemo(() => makeT(ctx.locale || ctx.get('locale')), [])
        const [tab, setTab] = useState('home')
        const [category, setCategory] = useState('censored')
        const [period, setPeriod] = useState('daily')
        // 默认「最新」（period=day）：老版本默认 all，首屏永远是 2019 年的老热评。
        const [hotPeriod, setHotPeriod] = useState('day')
        // 浮层导航栈：首页 → 详情 → 演员页 → 详情 … 每一层都记在栈里，
        // 返回永远弹栈顶，才能回到「上一层」而不是一路退回首页。
        // 栈里同时只有两类节点：detail（id + seed）与 browse（kind/id/name）。
        const [navStack, setNavStack] = useState([])
        const pushNav = useCallback((node) => { setNavStack((prev) => prev.concat([node])) }, [])
        const popNav = useCallback(() => { setNavStack((prev) => (prev.length ? prev.slice(0, -1) : prev)) }, [])
        const [toast, setToast] = useState('')
        const [favorites, setFavoritesState] = useState(() => safeStorageArray('dsh-jav:favorites'))
        const [history, setHistoryState] = useState(() => safeStorageArray('dsh-jav:history'))
        const [searchHistory, setSearchHistory] = useState(() => safeStorageStringArray('dsh-jav:search-history'))
        const [searchInput, setSearchInput] = useState('')
        const [searchQuery, setSearchQuery] = useState('')
        const [searchResults, setSearchResults] = useState([])
        const [searchPage, setSearchPage] = useState(1)
        const [searchHasMore, setSearchHasMore] = useState(false)
        const [searchLoading, setSearchLoading] = useState(false)
        const [searchError, setSearchError] = useState('')
        // 搜索的排序 / 筛选 / 分类（宿主端已实测这几个参数在 /api/v2/search 上真实生效）。
        const [searchSort, setSearchSort] = useState('relevance')
        const [searchFilter, setSearchFilter] = useState('all')
        const [searchType, setSearchType] = useState('all')
        // 搜索结果不带 score，按评分排序时逐条补拉（id -> score）。换关键词/换页不清空，
        // 同一部片重复出现时直接命中缓存。
        const [scoreById, setScoreById] = useState({})
        const contentRef = useRef(null)
        const searchGenerationRef = useRef(0)

        const persistedFavorites = useCallback((next) => {
          setFavoritesState(next)
          safeStorageSet('dsh-jav:favorites', next)
        }, [])
        const persistedHistory = useCallback((next) => {
          setHistoryState(next)
          safeStorageSet('dsh-jav:history', next)
        }, [])
        const toggleFavorite = useCallback((movie) => {
          if (!movie || !movie.id) return
          const exists = favorites.some((item) => item.id === movie.id)
          const normalized = {
            id: movie.id,
            code: movie.code,
            title: movie.title,
            cover: movie.cover,
            thumb: movie.thumb,
            duration: movie.duration,
            releaseDate: movie.releaseDate,
            magnetsCount: movie.magnetsCount,
            score: movie.score,
            savedAt: Date.now(),
          }
          const next = exists ? favorites.filter((item) => item.id !== movie.id) : [normalized, ...favorites]
          persistedFavorites(next)
          setToast(exists ? t('unfavorite') : t('favorite'))
        }, [favorites, persistedFavorites, t])
        const pushHistory = useCallback((movie) => {
          if (!movie || !movie.id) return
          const normalized = {
            id: movie.id,
            code: movie.code,
            title: movie.title,
            cover: movie.cover,
            thumb: movie.thumb,
            duration: movie.duration,
            releaseDate: movie.releaseDate,
            magnetsCount: movie.magnetsCount,
            score: movie.score,
            viewedAt: Date.now(),
          }
          const next = [normalized, ...history.filter((item) => item.id !== movie.id)].slice(0, 300)
          persistedHistory(next)
        }, [history, persistedHistory])
        useEffect(() => {
          if (!toast) return undefined
          const timer = setTimeout(() => setToast(''), 2000)
          return () => clearTimeout(timer)
        }, [toast])
        useEffect(() => {
          if (contentRef.current) contentRef.current.scrollTop = 0
        }, [tab])
        // 搜索请求串：排序 / 筛选 / 分类三个参数一起拼，改动任一都会重新拉第一页。
        const searchParams = useCallback((page) => {
          const params = new URLSearchParams({
            q: searchQuery,
            page: String(page),
            limit: '24',
            sort: searchSort,
            filter: searchFilter,
          })
          if (searchType !== 'all') params.set('type', searchType)
          return params.toString()
        }, [searchQuery, searchSort, searchFilter, searchType])

        useEffect(() => {
          if (!searchQuery) {
            setSearchResults([])
            setSearchPage(1)
            setSearchHasMore(false)
            setSearchError('')
            setSearchLoading(false)
            return undefined
          }
          let alive = true
          const generation = searchGenerationRef.current + 1
          searchGenerationRef.current = generation
          setSearchLoading(true)
          setSearchError('')
          api(`/api/search?${searchParams(1)}`)
            .then((data) => {
              if (!alive || generation !== searchGenerationRef.current) return
              setSearchResults(data.items || [])
              setSearchPage(data.page || 1)
              setSearchHasMore(data.hasMore === true)
            })
            .catch((error) => {
              if (alive) setSearchError(error?.message || t('networkError'))
            })
            .finally(() => {
              if (alive) setSearchLoading(false)
            })
          return () => {
            alive = false
          }
        }, [searchQuery, searchParams, t])

        // 按评分排序时补拉当前页的分数：搜索结果本身没有 score 字段，
        // 不补的话「按评分排」在界面上看不出依据。
        useEffect(() => {
          if (searchSort !== 'score') return undefined
          const ids = searchResults.map((item) => item && item.id).filter(Boolean)
          const missing = ids.filter((id) => scoreById[id] === undefined)
          if (!missing.length) return undefined
          let alive = true
          api(`/api/search-scores?ids=${encodeURIComponent(missing.join(','))}`)
            .then((data) => {
              if (!alive) return
              const patch = {}
              ;(data.items || []).forEach((item) => {
                if (item && item.id) patch[item.id] = Number(item.score) || 0
              })
              // 拉不到的也记成 0，避免同一条反复重试。
              missing.forEach((id) => { if (patch[id] === undefined) patch[id] = 0 })
              setScoreById((prev) => ({ ...prev, ...patch }))
            })
            .catch(() => { /* 补分失败不影响列表本身 */ })
          return () => { alive = false }
        }, [searchSort, searchResults, scoreById])

        const latestState = useApi(
          tab === 'home' ? `/api/latest?page=1&limit=18&category=${encodeURIComponent(category)}` : '',
          [tab, category],
        )
        // 「我的关注」信息流。
        // 进入首页只读缓存（/api/follow），不自动 refresh —— 否则每次切 tab
        // 都会把全部关注源打一遍，既慢又容易触发风控。刷新由用户点按钮触发，
        // 也可以在这里接一个「距上次刷新超过 N 分钟才自动刷」的策略。
        const followState = useApi(tab === 'home' || tab === 'following' ? '/api/follow' : '', [tab])
        // 收藏的清单（JavDB 账号里的）。未登录时接口会 401，这里静默忽略。
        const collectedLists = useApi(tab === 'favorites' ? '/api/collected-lists?page=1&limit=12' : '', [tab])
        const collectedListsState = collectedLists[0]
        // 收藏的演员 / 片商 / 系列。三类分开请求（接口按 kind 区分），
        // 切到收藏 tab 时只拉当前选中的那一类，避免一次打三个请求。
        const [collectedKind, setCollectedKind] = useState('actor')
        const collectedEntities = useApi(
          tab === 'favorites' ? `/api/collected-entities?kind=${collectedKind}&page=1&limit=18` : '',
          [tab, collectedKind],
        )
        const collectedEntitiesState = collectedEntities[0]
        const [followBusy, setFollowBusy] = useState(false)
        const [followError, setFollowError] = useState('')
        // 已关注集合（'kind:id'），给关注按钮判断高亮用。
        const followedKeys = useMemo(
          () => ((followState[0].data && followState[0].data.sources) || []).map((item) => item.kind + ':' + item.id),
          [followState[0].data],
        )
        const onFollowChange = useCallback((data, error) => {
          if (error) {
            setToast(error?.message || t('networkError'))
            return
          }
          if (data) followState[2](data)
          setToast(t('followSaved'))
        }, [followState, t])
        const refreshFollow = useCallback(async () => {
          if (followBusy) return
          setFollowBusy(true)
          setFollowError('')
          try {
            const data = await api('/api/follow/refresh')
            followState[2](data)
          } catch (error) {
            setFollowError(error?.message || t('networkError'))
          } finally {
            setFollowBusy(false)
          }
        }, [followBusy, followState, t])
        // 自动刷新：距上次刷新超过 3 小时就在进入首页时刷一次。
        //
        // 为什么不是「每次进首页都刷」：一次刷新要按关注源数量打 N 个请求
        // （26 个源 ≈ 26 次往返），每次切 tab 都打既慢又容易触发风控。
        // 3 小时是需求指定的阈值，也刚好覆盖「早上一次、下午一次」的使用节奏。
        //
        // 用 ref 记录「本次会话是否已检查过」，避免 followState 更新后再次触发形成循环。
        const autoRefreshCheckedRef = useRef(false)
        useEffect(() => {
          if (tab !== 'home') return
          if (autoRefreshCheckedRef.current) return
          const state = followState[0]
          if (state.loading || !state.data) return
          autoRefreshCheckedRef.current = true
          const sources = state.data.sources || []
          if (!sources.length) return
          const last = Number(state.data.lastRefreshedAt) || 0
          const elapsed = Date.now() - last
          if (last && elapsed < FOLLOW_AUTO_REFRESH_MS) return
          // 交给下一轮事件循环，避免和首屏渲染抢带宽。
          const timer = setTimeout(() => { refreshFollow() }, 400)
          return () => clearTimeout(timer)
        }, [tab, followState, refreshFollow])
        const rankingHomeState = useApi(
          tab === 'home' ? `/api/rankings?page=1&limit=10&period=daily&category=${encodeURIComponent(category)}` : '',
          [tab, category],
        )
        const rankingState = useApi(
          tab === 'ranking' ? `/api/rankings?page=1&limit=36&period=${period}&category=${encodeURIComponent(category)}` : '',
          [tab, category, period],
        )
        const hotState = useApi(
          tab === 'hot' ? `/api/hot-reviews?page=1&limit=18&period=${hotPeriod}` : '',
          [tab, hotPeriod],
        )

        const openDetail = useCallback((movie) => {
          if (!movie || !movie.id) return
          // 同层换片（相关影片、侧栏、上/下一条）只替换栈顶，不叠新层，
          // 否则连看几部片子后要按好几次返回。
          setNavStack((prev) => {
            const node = { type: 'detail', id: movie.id, seed: movie }
            if (prev.length && prev[prev.length - 1].type === 'detail') return prev.slice(0, -1).concat([node])
            return prev.concat([node])
          })
        }, [])
        const closeDetail = useCallback(() => { popNav() }, [popNav])

        // 栈深同步到模块状态：浏览层/详情的 Esc 守卫据此判断「我是不是栈顶」。
        useEffect(() => { setNavDepth(navStack.length) }, [navStack.length])
        const submitSearch = useCallback((value) => {
          const keyword = String(value == null ? searchInput : value).trim()
          if (!keyword) return
          setSearchInput(keyword)
          setSearchQuery(keyword)
          setTab('search')
          setSearchHistory((prev) => {
            const next = [keyword, ...prev.filter((item) => item !== keyword)].slice(0, 12)
            safeStorageSet('dsh-jav:search-history', next)
            return next
          })
        }, [searchInput])
        const loadMoreSearch = useCallback(() => {
          if (searchLoading || !searchQuery) return
          const nextPage = searchPage + 1
          const generation = searchGenerationRef.current
          setSearchLoading(true)
          api(`/api/search?${searchParams(nextPage)}`)
            .then((data) => {
              if (generation !== searchGenerationRef.current) return
              setSearchResults((prev) => appendUnique(prev, data.items))
              setSearchPage(data.page || nextPage)
              setSearchHasMore(data.hasMore === true)
            })
            .catch((error) => setSearchError(error?.message || t('networkError')))
            .finally(() => setSearchLoading(false))
        }, [searchLoading, searchQuery, searchPage, searchParams, t])
        const searchSentinelRef = useInfiniteScroll({ onLoadMore: loadMoreSearch, loading: searchLoading, hasMore: searchHasMore })

        const categories = [
          ['censored', t('censored')],
          ['uncensored', t('uncensored')],
          ['western', t('western')],
          ['fc2', t('fc2')],
          ['anime', t('anime')],
        ]
        // 顶栏只放高频一级目的地。排行榜 / 热评属于「浏览型」入口，放到首页做成
        // 快捷卡 + 区块；搜索由顶栏搜索框承担；设置是低频项，收进顶栏齿轮图标。
        const navItems = [
          ['home', t('home'), IconHome],
          ['latest', t('latest'), IconClock],
          // 排行榜与热门评论原先只能从首页快捷卡进入，顶栏没有入口，用户找不到。
          ['ranking', t('ranking'), IconRank],
          ['hot', t('hotReview'), IconComment],
          ['favorites', t('favorites'), IconHeart],
          ['history', t('history'), IconHistory],
          ['115', t('drive115'), IconCloud],
        ]

        let pageContent = null
        if (tab === 'home') {
          // ===== 我的关注：订阅式信息流 =====
          //
          // 每个关注源 = 一个订阅源。刷新时把每个源的最新一页和上次的水位比对，
          // 只有出现新作品才产出一条动态（「桥本有菜 更新 1 部」），
          // 没有更新就不显示 —— 这是需求里明确要求的。
          const follow = followState[0]
          const sources = follow.data?.sources || []
          const feed = follow.data?.feed || []
          const pending = sources.filter((item) => item.lastError)
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [
                h('h1', { className: 'jv-page-title', key: 't' }, t('myFollow')),
                h('div', { className: 'jv-page-sub', key: 's' }, sources.length
                  ? t('followSubCount', { n: sources.length })
                  : t('followSubEmpty')),
              ]),
              h('div', { className: 'jv-setting-actions', key: 'a', style: { marginLeft: 'auto' } }, [
                h('button', {
                  className: 'jv-btn primary', key: 'refresh', type: 'button',
                  disabled: followBusy || !sources.length,
                  onClick: refreshFollow,
                }, followBusy ? t('followRefreshing') : t('followRefresh')),
                h('button', {
                  className: 'jv-btn ghost', key: 'manage', type: 'button',
                  onClick: () => setTab('following'),
                }, t('followManage')),
              ]),
            ]),
            followError ? h(ErrorBanner, { key: 'err', message: followError, onRetry: refreshFollow, t }) : null,
            pending.length ? h('div', { className: 'jv-follow-pending', key: 'pending' },
              t('followPending', { n: pending.length }) + '：' + pending.slice(0, 3).map((x) => x.name).join('、')) : null,
            // 空状态：还没关注任何人
            !sources.length
              ? h(EmptyState, { key: 'empty', title: t('followEmptyTitle'), hint: t('followEmptyHint') })
              : !feed.length
                // 已关注但还没有「新更新」：说清楚这是正常的，不是出错
                ? h('div', { className: 'jv-follow-quiet', key: 'quiet' }, [
                    h('div', { className: 'jv-follow-quiet-icon', key: 'i' }, h(IconClock, { width: 22, height: 22 })),
                    h('b', { key: 't' }, t('followQuietTitle')),
                    h('span', { key: 'h' }, t('followQuietHint')),
                  ])
                : h('div', { className: 'jv-feed', key: 'feed' }, feed.map((entry) =>
                    h('article', { className: 'jv-feed-item', key: entry.id }, [
                      h('header', { className: 'jv-feed-head', key: 'h' }, [
                        h('button', {
                          className: 'jv-feed-source', key: 'src', type: 'button',
                          onClick: () => pushNav({ type: 'browse', target: { kind: entry.kind, id: entry.sourceId, name: entry.sourceName, avatar: entry.avatar, type: entry.type } }),
                        }, [
                          entry.avatar
                            ? h('img', { className: 'jv-feed-avatar', key: 'a', src: imageUrl(entry.avatar), alt: entry.sourceName, loading: 'lazy' })
                            : h('span', { className: 'jv-feed-avatar jv-feed-avatar-text', key: 'a' }, String(entry.sourceName || '?').slice(0, 1)),
                          h('b', { key: 'n' }, entry.sourceName),
                          h('span', { className: 'jv-feed-kind', key: 'k' }, t('followKind_' + entry.kind)),
                        ]),
                        h('span', { className: 'jv-feed-count', key: 'c' }, t('followNewCount', { n: entry.count })),
                        h('time', { className: 'jv-feed-time', key: 't' }, formatDate(new Date(entry.at).toISOString().slice(0, 10))),
                      ]),
                      h('div', { className: 'jv-feed-grid', key: 'g' }, entry.items.slice(0, 6).map((movie) =>
                        h(MovieCard, {
                          key: movie.id,
                          movie,
                          onOpen: openDetail,
                          onFavorite: toggleFavorite,
                          isFavorite: favorites.some((item) => item.id === movie.id),
                          t,
                        }),
                      )),
                      entry.count > 6
                        ? h('button', {
                            className: 'jv-more', key: 'more', type: 'button',
                            onClick: () => pushNav({ type: 'browse', target: { kind: entry.kind, id: entry.sourceId, name: entry.sourceName, avatar: entry.avatar, type: entry.type } }),
                          }, t('viewAll') + ' →')
                        : null,
                    ]),
                  )),
          ])
        } else if (tab === 'latest') {
          pageContent = h(LatestPage, {
            t,
            category,
            setCategory,
            categories,
            onOpen: openDetail,
            favorites,
            onFavorite: toggleFavorite,
          })
        } else if (tab === 'ranking') {
          const ranking = rankingState[0]
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('ranking')), h('div', { className: 'jv-page-sub', key: 's' }, t('rankingTitle'))]),
              h('div', { key: 'filters', style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' } }, [
                h('div', { className: 'jv-chips', key: 'period' }, [['daily', t('daily')], ['weekly', t('weekly')], ['monthly', t('monthly')]].map(([value, label]) =>
                  h('button', { key: value, className: 'jv-chip' + (period === value ? ' active' : ''), onClick: () => setPeriod(value) }, label),
                )),
                h('div', { className: 'jv-chips', key: 'cat' }, categories.map(([value, label]) =>
                  h('button', { key: value, className: 'jv-chip' + (category === value ? ' active' : ''), onClick: () => setCategory(value) }, label),
                )),
              ]),
            ]),
            ranking.error ? h(ErrorBanner, { key: 'err', message: ranking.error, onRetry: rankingState[1], t }) : null,
            h(MovieGrid, {
              key: 'rankingGrid',
              items: ranking.data?.items || [],
              onOpen: openDetail,
              onFavorite: toggleFavorite,
              favorites,
              t,
              loading: ranking.loading,
              error: ranking.error,
              onRetry: rankingState[1],
            }),
          ])
        } else if (tab === 'hot') {
          const hot = hotState[0]
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('hotReviewTitle')), h('div', { className: 'jv-page-sub', key: 's' }, t('hotReviewHint'))]),
              h('div', { className: 'jv-chips', key: 'period' }, [['day', t('reviewLatest')], ['week', t('lastWeek')], ['month', t('monthly')], ['year', t('yearly')], ['all', t('all')]].map(([value, label]) =>
                h('button', { key: value, className: 'jv-chip' + (hotPeriod === value ? ' active' : ''), onClick: () => setHotPeriod(value) }, label),
              )),
            ]),
            hot.error ? h(ErrorBanner, { key: 'err', message: hot.error, onRetry: hotState[1], t }) : null,
            hot.loading && (!hot.data || !hot.data.items)
              ? h(SkeletonGrid, { key: 'sk', count: 6 })
              : !(hot.data && hot.data.items && hot.data.items.length)
                ? h(EmptyState, { key: 'empty', title: t('hotReviewEmpty'), hint: t('hotReviewHint') })
                : h('div', { className: 'jv-hot-review-list', key: 'list' }, hot.data.items.map((review) => {
                    const movie = review.movie || {}
                    return h('article', { className: 'jv-hot-review', key: review.id, onClick: () => movie.id && openDetail(movie) }, [
                      h('div', { className: 'jv-hot-cover', key: 'cover' }, moviePoster(movie) ? h('img', { src: imageUrl(moviePoster(movie)), alt: movie.code, loading: 'lazy' }) : null),
                      h('div', { className: 'jv-hot-body', key: 'body' }, [
                        h('div', { className: 'jv-hot-head', key: 'head' }, [h('b', { key: 'code' }, movie.code || 'JAV'), h('span', { key: 'title' }, movie.title || '')]),
                        h('div', { className: 'jv-hot-content', key: 'content' }, review.content),
                        h('div', { className: 'jv-hot-foot', key: 'foot' }, [
                          h('span', { key: 'user' }, '@' + (review.username || t('anonymous'))),
                          h(Stars, { key: 'stars', score: review.score }),
                          h('span', { key: 'likes' }, t('reviewLikes', { n: review.likes })),
                          h('span', { key: 'date', style: { marginLeft: 'auto' } }, formatDate(review.createdAt)),
                        ]),
                      ]),
                    ])
                  })),
          ])
        } else if (tab === 'search') {
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('search')), h('div', { className: 'jv-page-sub', key: 's' }, t('searchEmptyHint'))]),
            ]),
            h('form', {
              className: 'jv-searchbar', key: 'bar',
              onSubmit: (event) => { event.preventDefault(); submitSearch() },
            }, [
              h('div', { className: 'jv-input-wrap', key: 'w' }, [
                h(IconSearch, { key: 'i', width: 16, height: 16 }),
                h('input', { key: 'in', value: searchInput, placeholder: t('searchPlaceholder'), onChange: (event) => setSearchInput(event.target.value), autoFocus: true }),
              ]),
              h('button', { className: 'jv-btn primary', key: 'b', type: 'submit' }, t('searchAction')),
            ]),
            searchHistory.length ? h('div', { key: 'hist' }, [
              h('div', { className: 'jv-section', key: 'h', style: { marginTop: 0 } }, [
                h('h2', { key: 't' }, t('searchHistory')),
                h('button', { className: 'jv-more', key: 'c', onClick: () => { setSearchHistory([]); safeStorageSet('dsh-jav:search-history', []) } }, t('clear')),
              ]),
              h('div', { className: 'jv-history-chips', key: 'chips' }, searchHistory.map((keyword) =>
                h('span', { className: 'jv-history-chip', key: keyword, onClick: () => submitSearch(keyword) }, [
                  keyword,
                  h('button', { key: 'x', onClick: (event) => { event.stopPropagation(); setSearchHistory((prev) => { const next = prev.filter((item) => item !== keyword); safeStorageSet('dsh-jav:search-history', next); return next }) } }, '×'),
                ]),
              )),
            ]) : null,
            !searchQuery
              ? h(EmptyState, { key: 'empty', icon: h(IconSearch, { width: 26, height: 26 }), title: t('searchEmpty'), hint: t('searchEmptyHint') })
              : h('div', { key: 'results' }, [
                  // 排序 / 筛选 / 分类：三组 chips，与最新上架页同一套交互。
                  // 参数都已在宿主端实测生效（见 index.js 的 SEARCH_SORTS / SEARCH_FILTERS 注释）。
                  h('div', { className: 'jv-search-filters', key: 'filters' }, [
                    h('div', { className: 'jv-filter-row', key: 'sort' }, [
                      h('span', { className: 'jv-filter-label', key: 'l' }, t('searchSortLabel')),
                      h('div', { className: 'jv-chips', key: 'c' }, [
                        ['relevance', t('sortRelevance')],
                        ['release', t('sortRelease')],
                        ['score', t('sortScore')],
                        ['update', t('sortUpdate')],
                        ['hit', t('sortHit')],
                        ['want_watch_count', t('sortWatch')],
                        ['watched_count', t('sortWatched')],
                      ].map(([value, label]) =>
                        h('button', {
                          key: value, type: 'button',
                          className: 'jv-chip' + (searchSort === value ? ' active' : ''),
                          onClick: () => setSearchSort(value),
                        }, label),
                      )),
                    ]),
                    h('div', { className: 'jv-filter-row', key: 'filter' }, [
                      h('span', { className: 'jv-filter-label', key: 'l' }, t('searchFilterLabel')),
                      h('div', { className: 'jv-chips', key: 'c' }, [
                        ['all', t('filterAll')],
                        ['magnets', t('filterMagnets')],
                        ['subtitle', t('filterSubtitle')],
                        ['playable', t('filterPlayable')],
                      ].map(([value, label]) =>
                        h('button', {
                          key: value, type: 'button',
                          className: 'jv-chip' + (searchFilter === value ? ' active' : ''),
                          onClick: () => setSearchFilter(value),
                        }, label),
                      )),
                    ]),
                    h('div', { className: 'jv-filter-row', key: 'type' }, [
                      h('span', { className: 'jv-filter-label', key: 'l' }, t('searchTypeLabel')),
                      h('div', { className: 'jv-chips', key: 'c' }, [
                        ['all', t('searchTypeAll')],
                        ['0', t('censored')],
                        ['1', t('uncensored')],
                        ['2', t('western')],
                        ['3', t('fc2')],
                        ['4', t('anime')],
                      ].map(([value, label]) =>
                        h('button', {
                          key: value, type: 'button',
                          className: 'jv-chip' + (searchType === value ? ' active' : ''),
                          onClick: () => setSearchType(value),
                        }, label),
                      )),
                    ]),
                  ]),
                  searchError ? h(ErrorBanner, { key: 'err', message: searchError, onRetry: () => submitSearch(searchQuery), t }) : null,
                  h(MovieGrid, {
                    key: 'searchGrid',
                    // 补拉到的评分并进条目；没补到的不加字段，卡片自己判断要不要显示。
                    items: searchSort === 'score'
                      ? searchResults.map((item) => (item && scoreById[item.id] > 0 ? { ...item, score: scoreById[item.id] } : item))
                      : searchResults,
                    onOpen: openDetail,
                    onFavorite: toggleFavorite,
                    favorites,
                    t,
                    loading: searchLoading && !searchResults.length,
                    error: searchError,
                    onRetry: () => submitSearch(searchQuery),
                    emptyTitle: t('emptyTitle'),
                  }),
                  // 滚到这里就自动翻页；按钮保留作兜底。
                  searchHasMore ? h('div', { key: 'more', ref: searchSentinelRef, className: 'jv-load-more', style: { display: 'flex', justifyContent: 'center', paddingTop: 20 } }, h('button', { className: 'jv-btn', onClick: loadMoreSearch, disabled: searchLoading }, searchLoading ? t('loading') : t('loadMore'))) : null,
                ]),
          ])
        } else if (tab === 'following') {
          // 关注管理：列出全部关注源，可取消关注；没有「手动添加」入口 ——
          // 关注动作都发生在具体页面（演员/片商/系列/标签/番号）上，避免在这里手填 id。
          const follow = followState[0]
          const sources = follow.data?.sources || []
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [
                h('h1', { className: 'jv-page-title', key: 't' }, t('followingTitle')),
                h('div', { className: 'jv-page-sub', key: 's' }, t('followingSub')),
              ]),
              h('div', { className: 'jv-setting-actions', key: 'a', style: { marginLeft: 'auto' } }, [
                h('button', { className: 'jv-btn', key: 'back', type: 'button', onClick: () => setTab('home') }, t('myFollow')),
              ]),
            ]),
            !sources.length
              ? h(EmptyState, { key: 'empty', title: t('followEmptyTitle'), hint: t('followEmptyHint') })
              : h('div', { className: 'jv-follow-list', key: 'list' }, sources.map((item) =>
                  h('div', { className: 'jv-follow-row', key: item.kind + ':' + item.id }, [
                    item.avatar
                      ? h('img', { className: 'jv-feed-avatar', key: 'a', src: imageUrl(item.avatar), alt: item.name, loading: 'lazy' })
                      : h('span', { className: 'jv-feed-avatar jv-feed-avatar-text', key: 'a' }, String(item.name || '?').slice(0, 1)),
                    h('b', { key: 'n' }, item.name),
                    h('span', { className: 'jv-feed-kind', key: 'k' }, t('followKind_' + item.kind)),
                    // 来源标记：来自 JavDB 账号的关注会跨设备同步；本地的只在当前设备。
                    h('span', { className: 'jv-feed-kind', key: 'src', title: item.source === 'javdb' ? t('followSourceJavdb') : t('followSourceLocal') },
                      item.source === 'javdb' ? 'JavDB' : t('followSourceLocal')),
                    h('span', { key: 's', style: { marginLeft: 'auto', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
                      item.lastCheckedAt ? t('followNewCount', { n: item.lastNewCount || 0 }) : t('followNotChecked')),
                    h('button', {
                      className: 'jv-btn ghost', key: 'rm', type: 'button',
                      onClick: async () => {
                        try {
                          const data = await api('/api/follow/remove', {
                            method: 'POST',
                            body: JSON.stringify({ kind: item.kind, id: item.id, type: item.type }),
                          })
                          followState[2](data)
                          setToast(t('followRemoved'))
                        } catch (error) {
                          setToast(error?.message || t('networkError'))
                        }
                      },
                    }, t('followRemove')),
                  ]),
                )),
          ])
        } else if (tab === 'favorites') {
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('favoritesTitle')), h('div', { className: 'jv-page-sub', key: 's' }, t('total', { n: favorites.length }))]),
              favorites.length ? h('button', { className: 'jv-btn', key: 'clear', onClick: () => { if (window.confirm(t('confirmClearFavorites'))) { setFavoritesState([]); safeStorageSet('dsh-jav:favorites', []) } } }, t('clearFavorites')) : null,
            ]),
            // 收藏的演员 / 片商 / 系列（JavDB 账号里的）。
            // 这三类只有读接口，写操作不存在 —— 想让它进「我的关注」信息流，
            // 需要点条目上的「关注」把它转成关注源。
            collectedEntitiesState.data && collectedEntitiesState.data.items && collectedEntitiesState.data.items.length
              ? h('section', { className: 'jv-fav-lists', key: 'entities' }, [
                  h(SectionHead, {
                    key: 'h',
                    title: t('favoritesCollected') + ' · ' + t('followKind_' + collectedKind),
                    extra: h('div', { className: 'jv-chips', key: 'kinds' }, ['actor', 'maker', 'series'].map((kind) =>
                      h('button', {
                        key: kind, type: 'button',
                        className: 'jv-chip' + (collectedKind === kind ? ' active' : ''),
                        onClick: () => setCollectedKind(kind),
                      }, t('followKind_' + kind)),
                    )),
                  }),
                  h('div', { className: 'jv-list-cards', key: 'c' }, collectedEntitiesState.data.items.map((item) =>
                    h('div', { className: 'jv-list-card', key: item.kind + ':' + item.id, role: 'button', tabIndex: 0,
                      onClick: () => pushNav({ type: 'browse', target: { kind: item.kind, id: item.id, name: item.name, avatar: item.avatar, type: item.type } }),
                    }, [
                      item.avatar
                        ? h('img', { className: 'jv-list-cover jv-list-avatar', key: 'i', src: imageUrl(item.avatar), alt: item.name, loading: 'lazy' })
                        : h('span', { className: 'jv-list-cover jv-list-avatar jv-list-cover-empty', key: 'i' }, String(item.name || '?').slice(0, 1)),
                      h('span', { className: 'jv-list-body', key: 'b' }, [
                        h('b', { key: 'n' }, item.name),
                        h('span', { key: 'm' }, t('listMoviesCount', { n: item.videosCount || 0 })),
                      ]),
                      h('span', { key: 'f', onClick: (e) => e.stopPropagation() }, h(FollowButton, {
                        kind: item.kind,
                        id: item.id,
                        name: item.name,
                        avatar: item.avatar,
                        type: item.type,
                        // 后端不再为「是否已关注」多打一个请求（限速 500ms/个，
                        // 那是收藏页 4–5 秒的主因）；这里直接用 /api/follow 的
                        // followedKeys 在本地比对，那份数据首页已经在用且有缓存。
                        followed: followedKeys.includes(item.kind + ':' + item.id) || item.followed,
                        onChange: onFollowChange,
                        t,
                      })),
                    ]),
                  )),
                ])
              : null,
            // 收藏的清单（JavDB 账号里的），排在本地收藏影片之后。
            // 未登录 / 拉取失败时整块不显示，不打扰「本地收藏」这个主用途。
            collectedListsState.data && collectedListsState.data.items && collectedListsState.data.items.length
              ? h('section', { className: 'jv-fav-lists', key: 'lists' }, [
                  h(SectionHead, {
                    key: 'h',
                    title: t('favoritesLists'),
                    extra: h('button', {
                      className: 'jv-more', type: 'button',
                      onClick: () => pushNav({ type: 'browse', target: { kind: 'list', name: t('favoritesLists') } }),
                    }, t('viewAll') + ' →'),
                  }),
                  h('div', { className: 'jv-list-cards', key: 'c' }, collectedListsState.data.items.map((item) =>
                    h('button', {
                      className: 'jv-list-card', key: item.id, type: 'button',
                      onClick: () => pushNav({ type: 'browse', target: { kind: 'list', id: item.id, name: item.name } }),
                    }, [
                      item.thumb
                        ? h('img', { className: 'jv-list-cover', key: 'i', src: imageUrl(item.thumb), alt: item.name, loading: 'lazy' })
                        : h('span', { className: 'jv-list-cover jv-list-cover-empty', key: 'i' }),
                      h('span', { className: 'jv-list-body', key: 'b' }, [
                        h('b', { key: 'n' }, item.name),
                        h('span', { key: 'm' }, t('listMoviesCount', { n: item.moviesCount || 0 })),
                      ]),
                    ]),
                  )),
                ])
              : null,
            h(MovieGrid, {
              key: 'favoritesGrid',
              items: favorites,
              onOpen: openDetail,
              onFavorite: toggleFavorite,
              favorites,
              t,
              loading: false,
              error: '',
              emptyTitle: t('favoritesEmpty'),
              emptyHint: t('favoritesEmptyHint'),
            }),
          ])
        } else if (tab === 'history') {
          pageContent = h('div', { className: 'jv-page' }, [
            h('div', { className: 'jv-page-head', key: 'head' }, [
              h('div', { key: 'l' }, [h('h1', { className: 'jv-page-title', key: 't' }, t('historyTitle')), h('div', { className: 'jv-page-sub', key: 's' }, t('total', { n: history.length }))]),
              history.length ? h('button', { className: 'jv-btn', key: 'clear', onClick: () => { if (window.confirm(t('confirmClearHistory'))) { setHistoryState([]); safeStorageSet('dsh-jav:history', []) } } }, t('clearHistory')) : null,
            ]),
            h(MovieGrid, {
              key: 'historyGrid',
              items: history,
              onOpen: openDetail,
              onFavorite: toggleFavorite,
              favorites,
              t,
              loading: false,
              error: '',
              emptyTitle: t('historyEmpty'),
              emptyHint: t('historyEmptyHint'),
            }),
          ])
        } else if (tab === '115') {
          pageContent = h(Drive115Page, { t, onToast: setToast, onOpenDetail: openDetail })
        } else if (tab === 'settings') {
          pageContent = h(SettingsPage, {
            favorites,
            history,
            setFavorites: (next) => { setFavoritesState(next); safeStorageSet('dsh-jav:favorites', next) },
            setHistory: (next) => { setHistoryState(next); safeStorageSet('dsh-jav:history', next) },
            t,
          })
        }

        return h('div', { className: 'jv-root' }, [
          h('header', { className: 'jv-header', key: 'header' }, [
            h('div', { className: 'jv-brand', key: 'brand' }, [
              h('div', { className: 'jv-logo', key: 'logo' }, h('svg', { viewBox: '0 0 64 64', width: 29, height: 29, 'aria-hidden': true }, [
                h('path', { key: 'a', d: 'M9 52 24 12h7L16 52z', fill: '#e23b2e' }),
                h('path', { key: 'a2', d: 'M20 52 35 12h7L27 52z', fill: '#c81e1e', opacity: .92 }),
                h('path', { key: 'v', d: 'M31 12h8l10 27 10-27h7L49 52h-8z', fill: '#f5a623' }),
              ])),
              h('div', { className: 'jv-brand-text', key: 'text' }, [
                h('div', { className: 'jv-brand-title', key: 't' }, 'JAV'),
                h('div', { className: 'jv-brand-sub', key: 's' }, t('brandSub')),
              ]),
            ]),
            h('nav', { className: 'jv-nav', key: 'nav' }, navItems.map(([value, label, Icon]) =>
              h('button', {
                key: value,
                className: 'jv-nav-item' + (tab === value ? ' active' : ''),
                onClick: () => setTab(value),
              }, [h(Icon, { key: 'i', width: 16, height: 16 }), h('span', { key: 's' }, label)]),
            )),
            h('div', { className: 'jv-header-actions', key: 'actions' }, [
              h('form', {
                className: 'jv-topsearch', key: 'search',
                onSubmit: (event) => { event.preventDefault(); submitSearch(searchInput) },
              }, [
                h(IconSearch, { key: 'i', width: 15, height: 15 }),
                h('input', { key: 'input', value: searchInput, placeholder: t('searchPlaceholder'), onChange: (event) => setSearchInput(event.target.value) }),
              ]),
              h('div', { className: 'jv-status', key: 'status' }, [
                h('span', { className: 'jv-status-dot' + (latestState[0].error ? ' off' : ''), key: 'dot' }),
                h('span', { key: 'label' }, latestState[0].error ? t('settingsDisconnected') : 'JavDB'),
              ]),
              // 设置从顶栏导航移到这里：低频入口不占一级导航位。
              h('button', {
                className: 'jv-icon-btn' + (tab === 'settings' ? ' is-on' : ''),
                key: 'settings', type: 'button', title: t('settings'),
                'aria-label': t('settings'),
                'aria-current': tab === 'settings' ? 'page' : undefined,
                onClick: () => setTab('settings'),
              }, h(IconSettings, { width: 15, height: 15 })),
              h('div', { className: 'jv-adult', key: 'adult' }, '18+'),
            ]),
          ]),
          h('div', { className: 'jv-content', 'data-jv-scroll': '', key: 'content', ref: contentRef }, pageContent),
          // 整条栈都渲染：下层留着（返回时直接露出来），层级按栈深度递增，
          // 所以「详情 → 演员页 → 详情」这种来回跳也永远只弹栈顶。
          navStack.map((node, index) => (node.type === 'detail'
            ? h(DetailView, {
                key: 'nav' + index + '-detail-' + node.id,
                movieId: node.id,
                seed: node.seed,
                depth: index,
                onClose: popNav,
                onOpen: openDetail,
                onBrowse: (target) => pushNav({ type: 'browse', target }),
                favorites,
                onFavorite: toggleFavorite,
                history,
                pushHistory,
                t,
              })
            : h(BrowseOverlay, {
                key: 'nav' + index + '-browse-' + node.target.kind + '-' + (node.target.name || ''),
                target: node.target,
                depth: index,
                onClose: popNav,
                onOpen: openDetail,
                favorites,
                onFavorite: toggleFavorite,
                followedKeys,
                onFollowChange: onFollowChange,
                t,
              })),
          ),
          toast ? h('div', { className: 'jv-toast', key: 'toast' }, toast) : null,
        ])
      }
    }

    // ===== 侧边栏图标 =====

    function SidebarIcon(props) {
      const size = (props && props.size) || 18
      return h('svg', {
        viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block', flexShrink: 0 },
      }, [
        h('path', { key: 'a', d: 'M9 52 24 12h7L16 52z', fill: 'currentColor', opacity: props && props.active ? 1 : .72 }),
        h('path', { key: 'a2', d: 'M20 52 35 12h7L27 52z', fill: 'currentColor', opacity: props && props.active ? .9 : .55 }),
        h('path', { key: 'v', d: 'M31 12h8l10 27 10-27h7L49 52h-8z', fill: '#f5a623' }),
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        let disposeStyle = null
        try {
          // 复用已有 <style> 但一定刷新内容：热重载时若旧节点先于新 apply 存在，
          // 只判断「存不存在」会让新增的 CSS（比如常驻层规则）永远进不了页面。
          let style = document.getElementById('dsh-jav-style')
          if (!style) {
            style = document.createElement('style')
            style.id = 'dsh-jav-style'
            document.head.appendChild(style)
            disposeStyle = () => { try { style.remove() } catch { /* ignore */ } }
          }
          style.textContent = CSS
        } catch {
          /* ignore */
        }
        ctx.effect(() => disposeStyle || (() => {}), 'dsh-jav: 样式')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICT.zh), 'dsh-jav: 中文字典')
        ctx.effect(() => ctx.locale.register(NS, 'en', DICT.en), 'dsh-jav: 英文字典')

        const Panel = createPanel(ctx)
        const tPanel = () => makeT(ctx.get('locale'))('panel')
        // layout 服务用来做「从停靠窗跳回 JAV 面板」。不写进 inject：缺席时插件照常注册，
        // 只是少一个跳转；也不在 apply 时取，等到真要跳的那一下再取。
        resolveLayout = () => {
          try { return (ctx.get && ctx.get('layout')) || null } catch { return null }
        }

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'jav', order: 22, label: tPanel },
            SidebarIcon,
          ),
        )

        if (!KEEPALIVE_READY) {
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: 'jav' }, Panel),
          )
          return
        }

        // 槽位住户退化成一个空锚点：它只负责「面板被选中」这件事。
        // 卸载时在 layout effect 的 destroy 里（React 移除 DOM 之前）把常驻层搬回隐藏处，
        // 于是这一层从来没有真正脱离过文档，React 树、图片、滚动、播放状态全都留着。
        function JavAnchor() {
          const ref = useRef(null)
          useLayoutEffect(() => {
            const anchor = ref.current
            if (!anchor) return undefined
            const host = ensureLayers()
            if (host.panel.parentNode !== anchor) anchor.appendChild(host.panel)
            mountPanelRoot(Panel)
            setPanelActive(true)
            restoreScroll()
            syncFollow()
            return () => {
              setPanelActive(false)
              saveScroll()
              rememberRect()
              if (host.panel.parentNode === anchor) host.hold.appendChild(host.panel)
            }
          }, [])
          return h('div', { className: 'jv-anchor', ref })
        }

        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'jav' }, JavAnchor))
        ctx.effect(() => () => { teardownLayers() }, 'dsh-jav: 常驻层')
      },
    }
  },
})
