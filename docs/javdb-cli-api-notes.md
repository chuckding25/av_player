# javdb-cli 接口调研与线路优化

参考项目：https://github.com/FlanChanXwO/javdb-cli （Unofficial JavDB App API CLI / Go SDK，MIT）

## 1. 它使用的接口

`javdb-cli` 明确声明自己是 **JavDB App JSON API** 客户端，不是网页爬虫。核心请求与 AvPlay/本插件相同：

| 用途 | 方法 + 路径 |
|---|---|
| 启动 / 线路发现 | `GET /api/v1/startup` |
| 登录 | `POST /api/v1/sessions` |
| 搜索 | `GET /api/v2/search?q=...&page=...` |
| 影片详情 | `GET /api/v4/movies/{id}` |
| 磁力 | `GET /api/v1/movies/{id}/magnets` |
| 排行 | `GET /api/v1/rankings?type=...&period=day|week|month` |
| 标签 | `GET /api/v2/tags?type=...` |
| 评论 | `GET /api/v1/movies/{id}/reviews` |
| 热门评论 | `GET /api/v1/reviews/hotly` |
| 演员 / 系列 | `/api/v1/actors/{id}`、`/api/v1/series/{id}` |

请求头同样是 `jdsignature` + `accept-language` + App 公共参数（`app_channel`、`app_version`、`platform=android`、`device_uuid` 等）；签名算法与本插件一致。

## 2. 它的关键优化：动态 API 线路选择

`javdb-cli` 的 `--host auto`（默认）不是固定用一个域名：

- 固定 bootstrap 候选：
  - `https://jdforrepam.com`（mirror）
  - `https://apidd.spthgb.com`
  - `https://apidd.czssdgz.com`
  - `https://javdb.com`（main）
- 并发请求各候选的 `/api/v1/startup`，按单次请求耗时选最快线路
- `/startup` 返回的 `backup_domains_data` 是 AES-CBC 加密的线路配置，解密后取 `apiDomains` 作为动态候选（本插件直接使用已验证的 `apidd.*` 固定候选）
- 选线结果缓存；线路失败后重新探测

## 3. 本插件的改造

- Host 端新增 `/api/v1/startup` 并发测速选线，候选：
  `apidd.spthgb.com`、`apidd.czssdgz.com`、`jdforrepam.com`、`javdb.com`
- 选线结果缓存 10 分钟，连接错误自动清空缓存并重选
- 所有 API 请求统一携带 App 公共参数
- 实测（同一时刻）：

| 线路 | `/startup` | `/api/v4/movies/EpMYJ` |
|---|---:|---:|
| `jdforrepam.com` | 2.5s | 4.63s（磁力请求还会超时） |
| `apidd.spthgb.com` | 0.54s | 0.81s |
| `apidd.czssdgz.com` | 2.07s | 1.04s |

选线后详情页只需约 0.7s（同一进程内实测），首页首屏因为包含选线探测约 1–3s，后续请求命中缓存。

## 4. javdb580.com 测试结论

- `https://javdb580.com/`、`https://javdb580.com/api/v1/...` 从宿主机请求均返回 **Cloudflare 403 / “Just a moment...”** 挑战页
- 它是网页镜像，不是 App JSON API；浏览器能打开是因为浏览器执行了 Cloudflare JS 验证，Node 宿主没有该会话
- 因此它不能作为插件的 API 基址；详情页「JavDB」外链已使用 `javdb580.com`，但 API 使用 `apidd.*` / `jdforrepam.com` 自动选线
