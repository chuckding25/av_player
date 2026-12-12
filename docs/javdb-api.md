# JavDB 移动端 API 测绘文档

> 适用对象：DSH 插件宿主端实现（数据源适配层）。
> 测绘时间：2026-11-04，基于 AvPlay 2.2.0 客户端常量与真实请求验证。
> 基础地址：`https://jdforrepam.com`
> 精简样例目录：[`docs/javdb-samples/`](javdb-samples/)

---

## 1. 认证与签名

### 1.1 请求头

| Header | 值 | 说明 |
|---|---|---|
| `jdsignature` | `{ts}.lpw6vgqzsp.{md5}` | 必填，见下方算法 |
| `accept-language` | `zh` | 必填，控制标题/标签语言 |
| `User-Agent` | `Dart/3.5 (dart:io)` | 客户端默认 UA |
| `accept` | `application/json` | 可选，建议携带 |

### 1.2 签名算法

```text
part1 = 71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa
ts    = int(time.time())                          # 秒级 Unix 时间戳
sig   = f"{ts}.lpw6vgqzsp.{md5((str(ts) + part1).encode()).hexdigest()}"
```

Python 参考实现：

```python
import hashlib, time

PART1 = "71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa"

def jd_signature() -> str:
    ts = int(time.time())
    md5 = hashlib.md5((str(ts) + PART1).encode()).hexdigest()
    return f"{ts}.lpw6vgqzsp.{md5}"
```

curl 复现：

```bash
SIG=$(python -c "import time,hashlib; t=int(time.time()); p='71cf27bb...'; print(f'{t}.lpw6vgqzsp.'+hashlib.md5((str(t)+p).encode()).hexdigest())")
curl -sS --max-time 120 \
  -H "jdsignature: $SIG" \
  -H "accept-language: zh" \
  -H "User-Agent: Dart/3.5 (dart:io)" \
  "https://jdforrepam.com/api/v1/movies/latest?type=0&page=1&limit=10"
```

> 实测：`jdsignature` 头名大小写不敏感；签名只与时间戳和固定串有关，与 URL、请求体无关。时间偏差过大会失败。

---

### 1.3 登录与 JWT（2026-11-12 起）

`/api/v2/search` 与 `/api/v4/movies/{id}` 开始强制登录，匿名请求仍返回 HTTP 200，但响应为：

```json
{"success":0,"action":"JWTVerificationError","message":"請登錄帳號","data":null}
```

登录接口：

```text
POST /api/v1/sessions
Content-Type: application/x-www-form-urlencoded
body: username=...&password=...
```

成功时 `data.token` 即访问令牌（另有 `data.user` 资料）。之后所有 App API 请求带：

```text
Authorization: Bearer <token>
```

实测：登录后 `/api/v4/movies/EpMYJ` 与 `/api/v2/search?q=SSIS-299` 均恢复 `success:1`；`latest / rankings / tags / magnets / reviews / lists/related / startup` 仍可匿名访问。插件侧 token 只存宿主 `.data/javdb-session.json`，不下发客户端。

## 2. 通用响应包络

所有端点返回统一 JSON 包络（HTTP 状态通常为 200；资源不存在时为 404）：

```json
{
  "success": 1,
  "action": null,
  "message": null,
  "data": { }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `success` | int | `1` 成功，`0` 失败 |
| `action` | string \| null | 失败时的错误类别，如 `ParameterInvalid`、`ResourceNotFound` |
| `message` | string \| null | 失败时的中文/繁体提示，如 `參數不能爲空: type` |
| `data` | object \| null | 业务数据；失败时为 `null` |

失败样例：

```json
{"success": 0, "action": "ParameterInvalid", "message": "參數不能爲空: type", "data": null}
{"success": 0, "action": "ParameterInvalid", "message": "參數不能爲空: period", "data": null}
{"success": 0, "action": "ResourceNotFound", "message": "資源未找到", "data": null}
```

完整样例见 [`00_envelope.json`](javdb-samples/00_envelope.json)。

> 注意：逻辑参数错误仍返回 HTTP 200，必须检查 `success`；只有资源不存在（如无效影片 ID）返回 HTTP 404，body 仍是同一包络。

---

## 3. 通用约定

### 3.1 影片分类 `type` 映射（重要）

`type` 为整数，取值为 `0~4`，与 AvPlay `VideoCategory` 枚举顺序一致，已通过各分类 `latest` 返回的番号特征验证：

| type | 分类 | 英文 | 实测特征 |
|---:|---|---|---|
| 0 | 有码 | censored | 3DSVR / ATID / SSIS 等日本有码番号 |
| 1 | 无码 | uncensored | `103126_01`、`110326-001` 等无码番号 |
| 2 | 欧美 | western | RKPrime / DigitalPlayground 等欧美片商 |
| 3 | FC2 | fc2 | `FC2-4962215` 等 FC2 番号 |
| 4 | 动画 | anime | GLOD / KNB-M / ACRN 等动画番号 |

多个端点共用该映射：`/movies/latest`、`/rankings`、`/tags`。

### 3.2 筛选/排序枚举

`/api/v1/movies/latest` 与分类列表使用字符串枚举（来自 AvPlay `JavDbApiServiceKt` 的映射）：

| 参数 | 可选值 | 含义 |
|---|---|---|
| `filter_by` | `all` | 全部 |
| | `magnets` | 可下载/有磁力 |
| | `subtitle` | 含字幕 |
| `sort_by` | `release` | 按发行时间 |
| | `update` | 按更新时间/磁力更新 |
| `order_by` | `desc` | 降序（客户端固定附加） |

### 3.3 分页

- 页码从 `1` 开始，参数名为 `page`；每页数量为 `limit`（默认 10，实测 3/5/10 均正常）。
- 列表响应通常带 `data.current_page` 回显当前页；**没有 total / pagecount 字段**，需要靠返回条数 `< limit` 判断结束。
- `/api/v1/rankings` 为固定榜单，响应 60 条且无分页字段。

### 3.4 图片 URL 规则

图片均为绝对 URL，无需签名；`rhe951l4q` 为 CDN 存储桶路径，可能轮换，实际以响应返回值为准。
2026-12 起 App API 返回的封面域名已从 `tp.spfcas.com` 陆续切到 `tp.mllsh.com`（两者都返回「首字节 XOR key + 逐字节异或」的混淆图，旧域名暂时仍可用）。代理白名单必须同时覆盖两个域名及其子域。

| 类型 | 规则 | 示例 |
|---|---|---|
| 小封面 | `https://{host}/{bucket}/small_covers/{id前2位小写}/{id}.jpg` | `.../small_covers/ep/EpMYJ.jpg` |
| 大封面 | `https://{host}/{bucket}/covers/{id前2位小写}/{id}.jpg` | `.../covers/ep/EpMYJ.jpg` |
| 预览图 | `.../samples/{id前2位小写}/{id}_s_{n}.jpg`（小图）<br>`.../{id}_l_{n}.jpg`（大图） | `.../samples/ep/EpMYJ_s_0.jpg` |
| 演员头像 | `.../avatars/{actorId前2位小写}/{actorId}.jpg` | `.../avatars/e2/E2Z3M.jpg` |

> `preview_video_url` 是带 `sign` 和 `t`（Unix 秒）参数的临时 m3u8 地址，会过期，不要长期缓存或转存。

---

## 4. 端点详情

### 4.1 `GET /api/v1/movies/latest` — 最新影片

**请求参数**

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---:|---|---|
| `type` | int | 否 | 0 | 影片分类，见 3.1 |
| `filter_by` | string | 否 | `all` | `all` / `magnets` / `subtitle` |
| `sort_by` | string | 否 | `release` | `release` / `update` |
| `order_by` | string | 否 | `desc` | 客户端固定传 `desc` |
| `page` | int | 否 | 1 | 页码 |
| `limit` | int | 否 | 10 | 每页数量 |

**响应 data**

```text
data: { movies: MovieListItem[], current_page: int }
```

**精简样例**：[`01_latest.json`](javdb-samples/01_latest.json)

**实测**：`type=0&page=1&limit=10` → 200，约 3.1s，10 条；`type=2` 偶发 50.4s；`page=2` 正常回显 `current_page=2`。

---

### 4.2 `GET /api/v2/search` — 搜索影片

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `q` | string | 是 | 关键词（番号、标题、演员等） |
| `type` | int | 否 | 搜索类型；基础影片搜索传 `0`。**注意**：它不是分类筛选，实测 `0`/`1` 对结果无差异 |
| `movie` | int | 否 | App 端附带，固定 `1`（限定影片结果）。带任一高级参数时建议一起带上 |
| `movie_type` | int | 否 | **分类过滤**，取值同 3.1（0 有码 / 1 无码 / 2 欧美 / 3 FC2 / 4 动画）。已实测生效 |
| `movie_sort_by` | string | 否 | 结果排序，枚举见下。已实测生效 |
| `movie_filter_by` | string | 否 | 结果过滤，枚举见下。已实测生效 |
| `filter_by_tags` | string | 否 | 标签 id 逗号列表，可叠加在关键词上 |
| `from_recent` | bool | 否 | 是否来自最近搜索（App 内部使用，无实际过滤效果） |
| `page` | int | 否 | 页码，默认 1 |
| `limit` | int | 否 | 每页数量，默认 10 |

**排序枚举 `movie_sort_by`（2026-11-08 逐项实测）**

| 值 | 实测结论 |
|---|---|
| `relevance` | 默认；与不传该参数结果一致 |
| `release` | 按 `release_date` 严格倒序（SSIS-960→997→971…） |
| `update` | 与 release/relevance 都不同，按更新排序 |
| `score` | **经详情接口核对为真实降序**（4.63→4.60） |
| `hit` | 实测与 `relevance` 结果一致 |
| `want_watch_count` / `watched_count` | 各自返回不同结果集，可用 |

**过滤枚举 `movie_filter_by`**

| 值 | 实测结论 |
|---|---|
| `all` | 全部 |
| `magnets` | 生效：`magnets_count>0` 比例 0/20 → 20/20 |
| `subtitle` | 生效：`has_cnsub` 比例 0/20 → 20/20 |
| `playable` | 生效（与 `all` 集合相同，因为该关键词下几乎都可播） |

> ⚠️ **未知值会被静默忽略**：传 `download` / `cnsub` / `hd` / 任意乱码，返回结果与不传该参数完全一致，**不报错**。所以调用方必须自己用白名单收敛，不能直接透传用户输入（宿主端见 `SEARCH_SORTS` / `SEARCH_FILTERS`）。

**响应 data**

```text
data: { movies: MovieListItem[], current_page: int }
```

**精简样例**：[`02_search.json`](javdb-samples/02_search.json)

**实测**：`q=SSIS-299&page=1` → 200，约 1.8~6.4s，10 条；带 `type=0&movie=1&movie_type=0&movie_sort_by=relevance&movie_filter_by=all` 返回一致。

> ⚠️ 搜索结果的 `MovieListItem` **不含 `score` 字段**（只有 id/number/title/封面/时长/`magnets_count`/`has_cnsub`/`can_play`/`release_date` 等）。按评分排序后列表里看不到分数，需要另行调 `/api/v4/movies/{id}` 补拉（插件里由 `/api/search-scores?ids=` 批量带缓存实现）。

> ⚠️ **同参数重复请求的顺序不稳定**：`release_date` 并列的条目（如一批同为 `2023-12-26` 的片子）服务端每次返回的相对顺序会变。前几条通常稳定，尾部会漂移。判断「某参数是否生效」时要看**特征**（日期是否降序、字幕比例），不要只比对集合是否相同。

> TODO：`q` 缺失时本次测试连接挂起超时（非明确参数错误），宿主端应先本地校验非空。

---

### 4.3 `GET /api/v4/movies/{id}` — 影片详情

**路径参数**

| 参数 | 类型 | 说明 |
|---|---|---|
| `id` | string | 影片 ID（列表中的 `id`，如 `EpMYJ`） |

**查询参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `from_rankings` | bool/int | 否 | 从排行榜进入时附带；普通详情可省略 |

**响应 data**

```text
data: {
  share_info: string,       // "番号\nhttps://javdb580.com/v/{id}"
  show_vip_banner: bool,
  movie: MovieDetail
}
```

**精简样例**：[`03_detail.json`](javdb-samples/03_detail.json)

**实测**：`EpMYJ` → 200，约 6.7s，5.2KB；首次请求遇到 TLS 握手失败（62s），重试成功。无效 ID `ZZZZZZZ` → HTTP 404 + `ResourceNotFound`。

> 注意：实际响应比 AvPlay 模型多出 `summary`、`want_watch_count`、`play_subtitle`、`play_sources`、`top_rankings`、`has_preview_video` 等字段，以本文章段表为准。

---

### 4.4 `GET /api/v1/movies/{id}/magnets` — 磁力列表

**路径参数**：`id`（影片 ID）

**请求参数**：无

**响应 data**

```text
data: { magnets: Magnet[] }
```

**精简样例**：[`04_magnets.json`](javdb-samples/04_magnets.json)

**实测**：`EpMYJ` → 200，约 2.3s，19 条，5.2KB。

---

### 4.5 `GET /api/v1/rankings` — 排行榜

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `type` | int | 是 | 影片分类，见 3.1；缺失返回 `ParameterInvalid: type` |
| `period` | string | 是 | `daily` / `weekly` / `monthly`；缺失返回 `ParameterInvalid: period` |
| `page` | int | 否 | 实测可带，但响应固定 60 条且无 `current_page`，分页效果待确认 |

**响应 data**

```text
data: { movies: MovieListItem[] }   // 固定 60 条
```

**精简样例**：[`05_rankings.json`](javdb-samples/05_rankings.json)

**实测**：`type=0&period=daily&page=1` → 200，约 3.3s，60 条。

---

### 4.6 `GET /api/v2/tags` — 筛选标签树

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `type` | int | 是 | 影片分类，见 3.1；缺失返回 `ParameterInvalid: type` |

**响应 data**

```text
data: { tags: TagGroup[] }
```

**精简样例**：[`06_tags.json`](javdb-samples/06_tags.json)

**实测**：`type=0` → 200，约 24.6s，11 个分类组；`type=1` → 200，约 2.1s，8 个分类组。不同 `type` 的组数量/标签数量不同（例如 type=1 多 `other` 组、少 `body`/`behavior`/`play_method`/`category`）。

`category_id` 常见值：`main`（基本）、`year`（年份）、`month`（月份）、`subject`（主题）、`role`（角色）、`cloth`（服装）、`body`（体型）、`behavior`（行为）、`play_method`（玩法）、`category`（类别）、`duration`（时长）、`other`（其他，部分分类专属）。

---

### 4.7 `GET /api/v1/reviews/hotly` — 热门评论

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `period` | string | 是 | `weekly` / `monthly` / `quarterly` / `yearly` / `all`（来自 AvPlay `JavDbHotReviewPeriod`） |
| `page` | int | 否 | 页码，默认 1 |
| `limit` | int | 否 | 每页数量，默认 10 |

**响应 data**

```text
data: { reviews: Review[] }   // 每条带 movie 摘要对象
```

**精简样例**：[`07_reviews_hotly.json`](javdb-samples/07_reviews_hotly.json)

**实测**：`period=weekly&page=1&limit=10` → 200，约 27.3s，10 条。

---

### 4.8 `GET /api/v1/movies/{id}/reviews` — 影片评论

**路径参数**：`id`（影片 ID）

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `page` | int | 否 | 页码，默认 1 |
| `limit` | int | 否 | 每页数量，默认 10 |
| `sort_by` | string | 否 | `hotly`（热门）/ `recently`（最新）；实测 `hotly` |

**响应 data**

```text
data: { reviews: MovieReview[] }   // 每条带 status/status_title，不带 movie
```

**精简样例**：[`08_movie_reviews.json`](javdb-samples/08_movie_reviews.json)

**实测**：`EpMYJ?page=1&limit=5&sort_by=hotly` → 200，约 23.0s，5 条。

---

### 4.9 `GET /api/v1/lists/related` — 相关片单

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `movie_id` | string | 是 | 影片 ID（不是番号） |
| `page` | int | 否 | 页码，默认 1 |
| `limit` | int | 否 | 每页数量，默认 10 |

**响应 data**

```text
data: { lists: RelatedList[], current_page: int }
```

**精简样例**：[`09_related_lists.json`](javdb-samples/09_related_lists.json)

**实测**：`movie_id=EpMYJ&page=1&limit=5` → 200，约 16.8s（前两次连接超时），5 条。

---

## 5. 字段字典

### 5.1 `MovieListItem`（列表项，latest/search/rankings 共用）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 影片 ID，详情/磁力/评论端点使用 |
| `number` | string | 番号 |
| `title` | string | 标题（`accept-language: zh` 时为中文） |
| `origin_title` | string | 原始标题（多为日文） |
| `thumb_url` | string | 小封面 URL |
| `cover_url` | string | 大封面 URL |
| `duration` | int | 时长，分钟 |
| `magnets_count` | int | 磁力数量 |
| `can_play` | bool | 是否可在线播放 |
| `play_subtitle` | int | 在线字幕标识/数量（0/1） |
| `has_preview_video` | bool | 是否有预览视频 |
| `has_cnsub` | bool | 是否有中文字幕 |
| `has_preview_images` | bool | 是否有预览图 |
| `release_date` | string | 发行日期 `YYYY-MM-DD` |
| `new_magnets` | bool | 是否有新磁力 |
| `first_magnets` | string \| null | 首次磁力时间标记，如 `today` |
| `preview_images` | PreviewImage[] | 预览图数组，列表页可能为空 |
| `score` | string | 评分（部分端点返回，如热门评论内嵌 movie） |
| `ranking` | any \| null | 排名信息（部分列表返回） |

`PreviewImage`：`{ thumb_url: string, large_url: string }`

### 5.2 `MovieDetail`（`/api/v4/movies/{id}` 的 `data.movie`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 影片 ID |
| `type` | int | 分类，见 3.1 |
| `number` | string | 番号 |
| `number_letter` | string | 番号字母前缀，如 `SSIS` |
| `title` | string | 标题 |
| `origin_title` | string | 原始标题 |
| `summary` | string | 简介 |
| `thumb_url` / `cover_url` | string | 小/大封面 |
| `has_cnsub` | bool | 有中文字幕 |
| `has_preview_images` | bool | 有预览图 |
| `duration` | int | 时长（分钟） |
| `score` | string | 评分（字符串，如 `"3.56"`） |
| `reviews_count` | int | 评论数 |
| `comments_count` | int | 短评数 |
| `want_watch_count` | int | 想看人数 |
| `watched_count` | int | 看过人数 |
| `magnets_count` | int | 磁力数 |
| `has_preview_video` | bool | 有预览视频 |
| `can_play` | bool | 可播放 |
| `play_subtitle` | int | 在线字幕标识 |
| `play_sources` | `{id:int,name:string}[]` | 播放源列表 |
| `release_date` | string | 发行日期 |
| `top_rankings` | array | 榜单排名信息（可为空） |
| `maker_id` / `maker_name` | string \| null | 片商 |
| `director_id` / `director_name` | string \| null | 导演 |
| `publisher_id` / `publisher_name` | string \| null | 发行商（可空） |
| `series_id` / `series_name` | string \| null | 系列 |
| `tags` | Tag[] | 标签，`{id,name}` |
| `actors` | Actor[] | 演员，`{id,name,gender,avatar_url}`；`gender` 0=女/1=男（观测） |
| `review` | object \| null | 当前用户评论（未登录为 null） |
| `preview_video_url` | string \| null | 临时 m3u8 预览地址（带签名，会过期） |
| `preview_images` | PreviewImage[] | 预览图 |
| `relative_movies` | `{id,number,thumb_url}[]` | 相关影片 |
| `actor_movies` | `{id,number,thumb_url}[]` | 同演员影片 |

### 5.3 `Magnet`（`/api/v1/movies/{id}/magnets`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | string | 磁力名称/种子文件名 |
| `hash` | string | BT infohash（40 位十六进制） |
| `size` | int | 大小，单位 MB |
| `cnsub` | bool | 是否中文字幕 |
| `hd` | bool | 是否高清 |
| `files_count` | int | 文件数 |
| `created_at` | string | 创建日期 `YYYY-MM-DD` |
| `pikpak_url` | string | PikPak 转存链接（keepshare.org） |

> 组装磁力链：`magnet:?xt=urn:btih:{hash}`。

### 5.4 `TagGroup` / `Tag`（`/api/v2/tags`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `category` | string | 分类显示名（简体/繁体随语言） |
| `category_id` | string | 分类稳定 ID（`main`/`year`/`month`/`subject`/`role`/`cloth`/`body`/`behavior`/`play_method`/`category`/`duration`/`other`） |
| `tags` | Tag[] | 标签数组 |

`Tag`：`{ id: string, name: string }`。`id` 可直接用于筛选参数（`main` 组中 `p`=可播放、`m`=可下载、`c`=含字幕、`s`=单体影片、`i`=含预览图、`v`=含预览视频）。

### 5.5 `Review`（`/api/v1/reviews/hotly`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | int | 评论 ID |
| `user_id` | int | 用户 ID |
| `username` | string | 用户名 |
| `watched_count` | int | 用户看过数量 |
| `content` | string | 评论正文 |
| `score` | int | 评分 1~5 |
| `likes_count` | int | 点赞数 |
| `liked` | bool | 当前用户是否已赞 |
| `created_at` | string | ISO8601 UTC，如 `2026-10-29T17:59:50.000Z` |
| `movie` | MovieListItem 摘要 | 关联影片（id/number/title/origin_title/score/thumb_url/release_date） |

### 5.6 `MovieReview`（`/api/v1/movies/{id}/reviews`）

在 `Review` 字段基础上：

- 增加 `status`（string，如 `watched`）、`status_title`（string，如 `看過`）；
- **不包含** `movie` 对象。

### 5.7 `RelatedList`（`/api/v1/lists/related`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 片单 ID |
| `name` | string | 片单名称 |
| `description` | string \| null | 描述 |
| `movies_count` | int | 影片数 |
| `views_count` | int | 浏览数 |
| `collections_count` | int | 收藏数 |
| `is_default` | bool | 是否默认片单 |
| `share_info` | string | `名称\nhttps://javdb580.com/lists/{id}` |
| `created_at` | string | ISO8601 UTC |

---

## 6. 分页约定汇总

| 端点 | 分页参数 | 响应分页字段 | 备注 |
|---|---|---|---|
| `/api/v1/movies/latest` | `page`, `limit` | `current_page` | 默认 limit=10 |
| `/api/v2/search` | `page`, `limit` | `current_page` | 默认 limit=10 |
| `/api/v1/rankings` | 无（`page` 可传但无效） | 无 | 固定 60 条 |
| `/api/v1/reviews/hotly` | `page`, `limit` | 无 | 按返回条数判断 |
| `/api/v1/movies/{id}/reviews` | `page`, `limit` | 无 | 按返回条数判断 |
| `/api/v1/lists/related` | `page`, `limit` | `current_page` | 默认 limit=10 |
| `/api/v2/tags` | 无 | 无 | 全量标签树 |

---

## 7. 缓存、超时与重试建议

### 7.1 实测响应时间

| 端点 | 正常耗时 | 异常情况 |
|---|---|---|
| `/api/v1/movies/latest` | 1.8~12s（个别 50s） | TLS 握手失败需重试 |
| `/api/v2/search` | 1.8~24s | 缺 `q` 时连接挂起 |
| `/api/v4/movies/{id}` | 6.7s | 首次 TLS 失败（62s） |
| `/api/v1/movies/{id}/magnets` | 2.3s | — |
| `/api/v1/rankings` | 3.3s | 连续 2 次 TLS 失败（各约 66s） |
| `/api/v2/tags` | 2~25s | type=0 较慢（24.6s） |
| `/api/v1/reviews/hotly` | 27s | — |
| `/api/v1/movies/{id}/reviews` | 23s | 前两次 TLS 失败 |
| `/api/v1/lists/related` | 16.8s | 一次 120s 超时 |

### 7.2 建议配置

- **连接/读超时**：`120s`（不要低于 60s，慢响应常见 20~50s）。
- **重试次数**：2~3 次，指数退避 2s / 4s；对 TLS 握手失败（Windows `schannel: failed to receive handshake`、`SSL/TLS connection failed`）必须重试。
- **截断检测**：服务端偶尔 `Content-Length` 大于实际收到字节，导致 `JSONDecodeError`。保存原始 body 后 `json.loads`，失败则重试 1~2 次。
- **空响应**：curl 退出码 28（超时）或 35（TLS）时 body 可能为 0 字节，直接判定本次失败并重试。
- **缓存建议**：
  - 标签树 `/api/v2/tags`：按 `type` 缓存 24h；
  - 详情 `/api/v4/movies/{id}`：缓存 6~24h；
  - 列表/搜索/榜单：缓存 5~15 分钟；
  - 磁力列表：缓存 10~30 分钟；
  - `preview_video_url` **不缓存**（签名会过期）。
- **并发**：端点慢且易触发 TLS 失败，建议单域名并发 ≤2，串行探测更稳定。

---

## 8. 错误码

| HTTP | `action` | `message` 示例 | 触发条件 |
|---:|---|---|---|
| 200 | `ParameterInvalid` | `參數不能爲空: type` | 缺少必填参数（tags/rankings 等） |
| 200 | `ParameterInvalid` | `參數不能爲空: period` | rankings 缺 period |
| 404 | `ResourceNotFound` | `資源未找到` | 影片/资源 ID 不存在 |
| 200 | `null` | `null` + `success=1` | 成功 |

> 未观测到 401/403/429 的本 API 响应；如遇 HTTP 非 200/404，按网络错误处理并重试。

---

## 9. 已实现端点之外（App 内常量，未逐一验证）

以下端点在 AvPlay `JavDbApiService` 中存在，但不在本次任务范围，供后续扩展参考：

| 端点 | 主要参数 | 说明 |
|---|---|---|
| `GET /api/v1/movies/tags` | `type`, `filter_by`, `sort_by`, `page`, `limit` | 分类筛选影片列表 |
| `GET /api/v2/users/review_movies` | `type`, `sort_by`, `page`, `limit` | 我的评论影片 |
| `POST /api/v1/movies/{id}/reviews` | body | 发表评论（需登录 token） |
| `DELETE /api/v1/movies/{id}/reviews/{reviewId}` | — | 删除评论（需登录） |
| `GET /api/v4/movies/{id}` + `from_rankings` | `from_rankings` | 排行榜进入详情 |
| Top250 | `filter`, `page`, `limit` | 客户端另有 Top250 请求器 |

---

## 10. 复现与样例清单

所有样例均为**从真实响应裁剪**的精简 JSON（保留 1~2 条记录与全部字段名），位于 [`docs/javdb-samples/`](javdb-samples/)：

| 文件 | 对应端点 |
|---|---|
| [`00_envelope.json`](javdb-samples/00_envelope.json) | 通用成功/参数错误/404 包络 |
| [`01_latest.json`](javdb-samples/01_latest.json) | `/api/v1/movies/latest` |
| [`02_search.json`](javdb-samples/02_search.json) | `/api/v2/search` |
| [`03_detail.json`](javdb-samples/03_detail.json) | `/api/v4/movies/{id}` |
| [`04_magnets.json`](javdb-samples/04_magnets.json) | `/api/v1/movies/{id}/magnets` |
| [`05_rankings.json`](javdb-samples/05_rankings.json) | `/api/v1/rankings` |
| [`06_tags.json`](javdb-samples/06_tags.json) | `/api/v2/tags` |
| [`07_reviews_hotly.json`](javdb-samples/07_reviews_hotly.json) | `/api/v1/reviews/hotly` |
| [`08_movie_reviews.json`](javdb-samples/08_movie_reviews.json) | `/api/v1/movies/{id}/reviews` |
| [`09_related_lists.json`](javdb-samples/09_related_lists.json) | `/api/v1/lists/related` |
| [`10_errors.json`](javdb-samples/10_errors.json) | 参数错误样例 |

复现脚本（Python + curl，避免 Windows 控制台 UTF-8 乱码）：

```python
import hashlib, subprocess, time, json, urllib.parse

PART1 = "71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa"
BASE = "https://jdforrepam.com"

def get(path, params=None, out="resp.json", timeout=120):
    url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
    ts = int(time.time())
    sig = f"{ts}.lpw6vgqzsp." + hashlib.md5((str(ts)+PART1).encode()).hexdigest()
    subprocess.run(["curl", "-sS", "--max-time", str(timeout),
        "-H", "jdsignature: " + sig,
        "-H", "accept-language: zh",
        "-H", "User-Agent: Dart/3.5 (dart:io)",
        "-o", out, url], check=True)
    return json.load(open(out, encoding="utf-8"))

print(json.dumps(get("/api/v1/movies/latest", {"type": 0, "page": 1, "limit": 3}), ensure_ascii=True)[:300])
```

> 提示：Windows 控制台默认 GBK，直接 `print` 日文/中文会乱码；调试时请 `ensure_ascii=True` 或写入文件后用 UTF-8 读取。

---

## 11. 已知问题 / TODO

1. ~~`/api/v2/search` 的 `movie`、`movie_type`、`movie_sort_by`、`movie_filter_by`、`from_recent` 参数仅从客户端常量推断，未逐项对照响应差异。~~ **已于 2026-11-08 逐项实测**：`movie_sort_by`（7 个值）、`movie_filter_by`（4 个值）、`movie_type`（5 个分区）均真实生效，`from_recent` 无过滤效果，未知值静默忽略。详见 4.2 节的枚举表与告警。
2. `/api/v1/rankings` 的 `page` 是否真正分页未验证（响应固定 60 条且无 `current_page`）。
3. `/api/v1/reviews/hotly` 的 `period=monthly/quarterly/yearly/all` 未全部实测（枚举值来自 AvPlay `JavDbHotReviewPeriod`）。
4. `/api/v1/movies/{id}/reviews` 的 `sort_by=recently` 未实测（枚举值来自 `JavDbReviewSort`）。
5. `/api/v2/tags` 的 `type=2/3/4` 分类组差异未逐一记录（type=0/1 已验证）。
6. 所有端点在网络不稳定时均可能 TLS 握手失败或响应截断，宿主端务必实现重试与 `success` 校验。
