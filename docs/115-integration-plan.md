# 115 网盘集成方案（MVP）

> 当前实现版本：dsh-jav 1.2.0
>
> 结论：115 官方 Open API 自 2026-08-09 起暂停/调整，当前使用网页版 Cookie 接口，并通过宿主代理隐藏 Cookie 和真实播放地址。

## 1. 功能范围

- 详情页“115 网盘”卡片：按 JavDB 番号匹配视频文件；播放、删除。
- 磁力列表每行支持“云下载到 115”；详情页支持手动粘贴 magnet / ed2k。
- 顶部导航新增【115】：概览、视频库、云下载任务、回收站、设置。
- 删除默认移入回收站；回收站内提供还原与彻底删除。
- 云下载任务完成后默认自动搜索字幕：按番号取第一条精确匹配结果，保存到视频同目录并改为视频同名 `.srt`；可在 115 设置关闭。

## 2. 架构

```text
JavDB 详情页 / 顶部 115 页
        │ /api/115/*
        ▼
Node 宿主
  ├─ 115.js：登录、Cookie、文件/搜索、播放、回收站、云下载
  ├─ /plugins/dsh-jav/115/stream：HLS 改写 + Range 流式代理
  └─ .data/：115-session.json / 115-settings.json / 115-task-links.json / 115-auto-subtitle.json
        │ 固定 UA + Cookie
        ▼
115 Web API / 115 视频网关 / 云下载
```

## 3. 本地接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/115/status` | 登录状态、账号、空间 |
| POST | `/api/115/auth/qr` | 创建扫码会话，返回二维码 data URL |
| GET | `/api/115/auth/qr/:id` | 轮询扫码状态 |
| POST | `/api/115/auth/cookie` | 手动粘贴 Cookie |
| POST | `/api/115/logout` | 退出 |
| GET | `/api/115/matches?code=` | 按番号匹配 |
| GET | `/api/115/files?cid=&search=` | 视频库 / 文件夹 |
| GET | `/api/115/play?fileId=` | 返回短期 token 代理地址 |
| POST | `/api/115/subtitles/save` | 将字幕按视频同名保存到视频所在目录（uplb 4.0 上传） |
| GET | `/api/115/subtitles/file?fileId=` | 读取 115 视频同目录的同名 `.srt` / `.vtt`，供播放器自动加载 |
| GET | `/plugins/dsh-jav/115/stream?token=` | HLS / MP4 Range 代理 |
| GET/POST | `/api/115/tasks` | 云下载任务列表 / 提交（`lixian.115.com/lixianssp` 的 m115 加密载荷）；GET 同时返回 `autoSubtitles` 状态 |
| DELETE | `/api/115/tasks/:hash` | 删除云下载任务 |
| DELETE | `/api/115/files/:fileId` | 移入回收站 |
| GET | `/api/115/recycle` | 回收站列表 |
| POST | `/api/115/recycle/restore` | 还原 |
| POST | `/api/115/recycle/clean` | 彻底删除（安全密钥） |
| GET/PUT | `/api/115/settings` | 根目录 / 默认保存目录 / 云下载自动字幕开关 |

## 4. 关键限制

- 115 官方 Open API 暂停中，当前接口属于网页版非官方接口。
- m3u8 仅认 web Cookie；m3u8 内链绑定请求 UA，宿主代理全程使用固定 115Browser UA。
- 大 MP4 必须流式 Range 转发，不能整块读入内存。
- 删除到回收站不立即释放 5T 空间；需要彻底删除。
- 云下载受会员等级、月配额和单任务大小限制。
- 非官方接口可能导致风控、限流、冻结或封号；仅个人自用，不要公网暴露。
