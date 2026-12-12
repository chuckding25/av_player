# 登录相关功能缺口清单

> 2026-12-11 整理。对照官方 App（`bdvajstudio/javdb` v1.9.44）与参考实现
> `FlanChanXwO/javdb-cli`（同日仍在维护）的 `internal/javdb/appapi/endpoint/`，
> 逐项核对本项目 `dsh-jav-plugin/index.js` 的实现情况。
>
> 结论先说：**所有账号态能力（收藏、关注、标记、清单、最近浏览）都还没有接入**。
> 本项目目前只有「登录」本身，登录之后拿到的能力一个都没用上。

---

## 一、现状：登录能成功，但登录态没有被使用

- 登录：已实现（2026-12-11 补齐图形验证码两步协议）
- 登录态用途：**只有「让需要 JWT 的公共接口能用」**（详情 / 磁力 / 检索 / 排行榜 / 标签）
- 账号个人数据：**完全没有**

也就是说，用户登录后，看得到别人也能看的内容，但看不到**自己的**任何东西。

---

## 二、缺失清单（按接口逐项核对）

| # | 功能 | 接口 | 状态 | 说明 |
|---|---|---|---|---|
| 0 | **关注（演员/片商/系列/番号/标签）** | `GET/POST/DELETE /api/v1/following_tags` | ✅ **已实现**（2026-12-11） | 见下方「关注接口的真相」 |
| 1 | 收藏的演员 | `GET /api/v1/users/collected_actors` | ⚠️ 只读已接入 | 写接口全部 404，见下 |
| 2 | 收藏的片商 | `GET /api/v1/users/collected_makers` | ❌ 缺失 | 已实测可用 |
| 3 | 收藏的系列 | `GET /api/v1/users/collected_series` | ❌ 缺失 | 已实测可用 |
| 4 | 收藏的导演 | `GET /api/v1/users/collected_directors` | ❌ 缺失 | 已实测可用 |
| 5 | 收藏的番号 | `GET /api/v1/users/collected_codes` | ❌ 缺失 | 已实测可用 |
| 6 | 最近浏览 | `GET /api/v1/users/recent_viewed` | ❌ 缺失 | 可替代本地足迹（跨设备） |
| 7 | 我的清单 | `GET /api/v1/lists?sort_by=` | ❌ 缺失 | `sort_by` 必填 |
| 8 | 清单简表 | `GET /api/v1/lists/simple` | ❌ 缺失 | 含「影片是否在本清单」状态 |
| 9 | 用户资料 | `GET /api/v1/users` | ❌ 缺失 | 头像 / 昵称 / 统计 |
| 10 | 想看列表 | `GET /api/v1/users/reviews?status=want_watch` | ❌ 缺失 | |
| 11 | 已看列表 | `GET /api/v1/users/reviews?status=watched` | ❌ 缺失 | |
| 12 | 标记看过 / 想看 | `POST /api/v1/movies/{id}/reviews` | ❌ 缺失 | body: `status` / `score` / `content` |
| 13 | 取消标记 | `DELETE /api/v1/movies/{id}/reviews/{reviewId}` | ❌ 缺失 | 需先从详情取 `review.id` |
| 14 | 收藏影片到清单 | `POST /api/v1/lists/{id}/movies` 等 | ❌ 缺失 | 见下方「需实测」 |
| 15 | TOP250 | `GET /api/v1/movies/top` | ❌ 缺失 | 非账号态，但 javdb-cli 有 |
| 16 | 演员榜 / 播放榜 | `GET /api/v1/rankings/actors`、`/playback` | ❌ 缺失 | 非账号态 |

> 第 1–13 项在 javdb-cli 里都有对应命令，接口形态可直接照抄，不需要逆向。

---

## 关注接口的真相（2026-12-11 实测更正）

**JavDB 的关注就是一组 `filter_by` 掩码**，不存在独立的「关注演员」端点。
演员 / 片商 / 系列 / 番号 / 标签全部走同一个 `following_tags` 接口：

| 操作 | 接口 |
|---|---|
| 列表 | `GET /api/v1/following_tags` → `{following_tags:[{id,name,value,priority}]}` |
| 添加 | `POST /api/v1/following_tags`，body `value=<掩码>&name=<显示名>` |
| 删除 | `DELETE /api/v1/following_tags/{id}` |
| 批量添加 | `POST /api/v1/following_tags/batch_push`，body `tags=<JSON数组字符串>` |
| 批量删除 | `POST /api/v1/following_tags/batch_destroy` |

已排除的候选（全部 404）：`/api/v1/actors/{id}/collect`、`/api/v1/actors/collect`、
`/api/v1/users/collected_actors`（POST/PUT）、`/api/v1/actors/batch_collection`、
`/api/v1/collection`、`/api/v1/makers/{id}/collect`、`/api/v1/lists/{id}/collect`。

**收藏演员/片商/系列/导演/番号只有读接口**（`collected_*`），写操作在 App API 里不存在 ——
所以「收藏某演员」这件事在 JavDB 的模型里就是「关注一个 `0:a:<id>::` 掩码」。

### 掩码两种格式，字段位置不同（易错）

```
实体：{zone}:{letter}:{id}[:{mains}::]     id 在第 3 段
标签：{zone}:t:{main}:{ids}::             id 在第 4 段
```

`mains` / `main` 是主筛选（`m`=含磁链、`c`=含字幕、`p`=可播放）。
**同一 id 配不同主筛选是两条独立关注**（`0:t:m:212::` ≠ `0:t::212::`），
去重时必须把主筛选算进 key。

---

## 三、需要实测确认的（javdb-cli 未覆盖，或形态不明）

这几项我没能在 javdb-cli 里找到明确的写操作实现，需要登录后用真实账号探测：

1. **收藏演员 / 片商 / 系列 / 导演 / 番号** —— 只找到「读取」接口，
   没找到「添加/取消收藏」的写接口。可能复用某个通用的 `POST`（如 `follow` / `collect`），
   需要抓官方 App 的请求确认。
2. **清单的增删改** —— `/api/v1/lists` 只找到列表读取；
   往清单里加片、建清单、删清单的路径未确认。
3. **评论点赞 / 回复** —— 详情页评论有「有用」计数，但写接口未确认。
4. **评分** —— `Mark` 接口带 `score`，但「只评分不标记状态」是否可行未知。

---

## 四、实现建议（按投入产出排序）

### 第一优先级：把「收藏」从本地搬到云端

现在 `收藏` 和 `足迹` 存在 `localStorage`（`dsh-jav:favorites` / `dsh-jav:history`），
换浏览器 / 换设备就没了，而且和 JavDB 官方账号的收藏是两套数据。

- 读：`collected_actors` / `collected_makers` / `collected_series` / `collected_directors` / `collected_codes`
- 写：**待确认接口**（见第三节）
- 收益：跨设备同步；和网页版 / App 的收藏打通
- 风险：写接口未确认，可能要抓包；本地数据需要一次性迁移

### 第二优先级：想看 / 已看标记

- 读：`users/reviews?status=want_watch|watched`
- 写：`POST /movies/{id}/reviews`（body `status`/`score`/`content`）、`DELETE /movies/{id}/reviews/{rid}`
- 收益：接口明确、可立即实现；详情页可以加「想看 / 看过 / 评分」按钮
- 这是**投入产出最高的一项**：读写接口都确认了，照 javdb-cli 抄即可

### 第三优先级：我的清单

- 读：`/api/v1/lists`、`/api/v1/lists/simple`
- 写：待确认
- 收益：清单是 JavDB 的核心组织方式，比标签更「个人」
- 备注：`lists/simple` 的「影片是否在本清单」字段很适合做「加入清单」的勾选态

### 第四优先级：最近浏览（云端足迹）

- `GET /api/v1/users/recent_viewed`
- 收益：跨设备；可作为本地足迹的补充或替代
- 备注：纯读，零风险

---

## 五、和现有本地功能的关系

| 现有本地功能 | 存储 | 登录后可否被云端替代 |
|---|---|---|
| 收藏（`dsh-jav:favorites`） | localStorage | ✅ 可，但写接口待确认 |
| 足迹（`dsh-jav:history`） | localStorage | ✅ 可（`recent_viewed`），建议**并存**：本地即时、云端跨设备 |
| 字幕偏好（`dsh-jav:media-subtitles:v1`） | localStorage | ❌ 无对应接口 |
| 播放进度 | localStorage | ❌ 无对应接口 |
| MissAV 自动检测开关 | localStorage | ❌ 无对应接口 |

建议：**收藏与足迹改成「本地优先 + 云端同步」**，而不是直接替换 ——
本地保证未登录也能用、且响应即时；登录后在后台与云端合并。

---

## 六、登录态本身还缺的东西

除了业务功能，登录体验上也有缺口：

1. **登录态过期检测** —— 已修（`tokenRejected` / `upgradeRequired`），但只在请求失败时被动发现。
   可以考虑启动时主动校验一次。
2. **多账号** —— javdb-cli 有 `auth list` / `auth use` 支持多账号，本项目只有单账号。
3. **登录态持久化位置** —— 目前写在插件私有目录（`dsh-jav-plugin/.data/javdb-session.json`），
   扩展端在 `chrome.storage.local`，两边独立。**同一用户要在两处各登录一次**。
4. **验证码错误次数限制** —— 未处理「连续错误后需要等一会」的情况。

---

## 七、下一步

如果要动手，建议顺序：

1. 先用真实账号把 **第二节 1–13 项**的读接口全部接进来（接口形态确定，风险低）
2. 同时抓包确认 **第三节** 的写接口
3. 先做「想看 / 已看」（读写都明确），再做「收藏同步」（写接口待确认）
4. 最后处理本地数据与云端数据的合并策略

需要我从哪一项开始，告诉我。
