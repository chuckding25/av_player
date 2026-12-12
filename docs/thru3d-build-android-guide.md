# Thru3D Media Player（zerochocobo/Thru3D-Media-Player）APK 打包与二次开发指南

> 基于仓库 `main` 分支 0.17.2（Android versionCode 79，commit `f01eb95`）实地核对源码得出。
> 结论先行：**这不是一个普通 Android 工程，而是「Godot 4.7.2 XR 应用 + Kotlin Godot 插件 AAR + C++ JNI 原生层 + 自编译 mpv/FFmpeg」四层拼装的产物**，由 PowerShell 脚本 `tools/Build-Player.ps1` 串起来。

---

## 一、项目结构与语言构成

| 目录 | 作用 | 规模 |
| --- | --- | --- |
| `app/godot/` | Godot 工程：场景、菜单、着色器、i18n、桌面宿主测试 | 1839 文件，其中 781 个 `.gd`，318 个 `test_*.gd` |
| `android/` | Kotlin Godot 插件（`player-plugin`）、内置浏览器（`web-browser`）、Gradle wrapper | 289 个插件 `.kt` + 57 个浏览器 `.kt` |
| `native/` | JNI 媒体桥、渲染、推理后端（mpv / render-bridge / xr-layer / rvm / narration / airplay / usb / tiff / hdr / image） | 169 个 C/C++ 文件 |
| `cloud/openlist` | 内嵌 OpenList（Go，AGPL-3.0）适配层，编译成 `cloudcore.aar` | — |
| `tools/` | 构建、模型转换、打包校验入口（`Build-Player.ps1` 786 行；14 个 `Assert-*.ps1`；122 个 `Test-*.ps1`） | — |
| `third_party/` | 依赖源码 pin、补丁、许可证与 NOTICE | — |
| `models/` | 模型**契约**（尺寸 + SHA-256 + 许可证），**不含权重** | — |

分层关系：

```
Godot 场景 / GDScript / OpenXR
        │  Engine.get_singleton("QuestPlayer")  ← 327 个 @UsedByGodot 方法
Android Kotlin 插件（媒体库、权限、播放会话、浏览器）
        │  JNI
libmpv / FFmpeg → 解码 Surface 或共享纹理 → OpenXR compositor layer / Godot
        └ MNN OpenCL：RVM 抠像 + ZipDepth/Depth Anything 单目深度
```

---

## 二、APK 到底是怎么打出来的

### 2.1 三条产物链

1. **Kotlin 侧 → AAR**：`android/gradlew.bat -p android :player-plugin:assembleDebug :player-plugin:assembleRelease :web-browser:assembleDebug :web-browser:assembleRelease`
   产物被拷到 `app/godot/addons/quest_player/bin/player-plugin-{debug,release}.aar`、`web-browser-*.aar`，加上 `cloudcore.aar`。
2. **C++ 侧 → .so**：由 `player-plugin` 的 `externalNativeBuild`（CMake 3.31.6 + NDK 29）编出 `libquest_rvm.so`、`libquest_mpv.so`、`libquest_render_bridge.so`、`libquest_video_layer.so`、`libquest_narration.so`、`libquest_listening.so`、`libquest_tiff.so`、`libquest_hdr.so`、`libquest_image.so`、`libquest_airplay.so`、`libquest_usb.so`；mpv/FFmpeg 的 8 个 `.so`（`libmpv/libavcodec/libavformat/libavutil/libavdevice/libavfilter/libswresample/libswscale`）是外部准备好放进 `android/player-plugin/src/main/jniLibs/arm64-v8a/`。
3. **Godot 侧 → APK**：`godot --headless --export-debug "Quest 3" build/output/xxx.apk`，走 Gradle 构建（`gradle_build/use_gradle_build=true`），Godot 用官方 `android_source.zip` 模板生成 `app/godot/android/build/` 工程，再由导出插件把上面 3 个 AAR 注入。

### 2.2 注入 AAR 的关键代码

`app/godot/addons/quest_player/export_plugin.gd`（`EditorExportPlugin`）：

```gdscript
func _get_android_libraries(_platform, debug: bool) -> PackedStringArray:
    return PackedStringArray([
        "res://addons/quest_player/bin/player-plugin-%s.aar" % ("debug" if debug else "release"),
        "res://addons/quest_player/bin/web-browser-%s.aar" % ("debug" if debug else "release"),
        "res://addons/quest_player/bin/cloudcore.aar"])
```

`_get_android_dependencies()` 另外追加 maven 依赖（media3、okhttp、slf4j、bcprov、youtubedl-android、geckoview-arm64-v8a）。

Kotlin 插件通过 manifest 挂到引擎：

```xml
<meta-data android:name="org.godotengine.plugin.v2.QuestPlayer"
           android:value="org.vrpassthroughplayer.plugin.QuestPlayerPlugin" />
```

`QuestPlayerPlugin` 用 `override fun getPluginName() = "QuestPlayer"`，GDScript 侧就是 `Engine.get_singleton("QuestPlayer")`。

### 2.3 导出预设（`app/godot/export_presets.cfg`）

| 预设 | vendor | minSdk / targetSdk | 包名 |
| --- | --- | --- | --- |
| `Quest 3` | meta plugin + passthrough + hand tracking | 32 / 34 | `com.wapok.thru3d` |
| `PICO 4` | pico plugin | 29 / 36 | `com.wapok.thru3d` |
| `OpenXR (Experimental)` | khronos plugin | 29 / 36 | `com.wapok.thru3d` |

- ABI 只有 `arm64-v8a`；`version/code=79`、`version/name="0.17.2"`。
- Meta 商店版是独立 target：`com.thru3d.quest`，渠道 `quest_store`，归档名带 `QUEST-META-STORE`。

### 2.4 构建流水线（`tools/Build-Player.ps1` 顺序）

1. 校验中文键盘词典 `Build-ChineseLexicon.py --check`（用仓库 `.venv`）。
2. 预检：`Assert-NarrationPackaged` / `Assert-VideoDepthModels` / `Assert-TextProtectionModel`。
3. 取全局命名互斥量 `Local\VRPassthroughPlayer-Build`，防止并发构建互踩。
4. `Activate-QuestEnvironment.ps1` 设置 `JAVA_HOME / ANDROID_HOME / ANDROID_NDK_HOME / QUEST_NCNN_ROOT / QUEST_MNN_SOURCE / QUEST_MNN_LIB`。
5. 签名：`Prepare-DebugSigning.ps1` 或 `Prepare-ReleaseSigning.ps1` → 校验 keystore 与 `signing-identities.json` 的 SHA-256，然后设 `GODOT_ANDROID_KEYSTORE_*` 环境变量。
6. 临时改写 `project.godot` 的 `config/distribution_channel`（standard / quest_store / pico_cn_store），必要时改 `export_presets.cfg` 的 versionCode、包名；`finally` 里还原。
7. 准备依赖：`Import-ModelAssets -VerifyOnly`、`Prepare-MpvAndroid`、`Prepare-Airplay`（WSL 编 OpenSSL）、`Prepare-Narration/NarrationModels/Listening/WebVideo/WebBrowserToolchain`。
8. 从 Godot 模板里抽 `godot-lib.template_debug.aar` 作为 `-PgodotAarPath`；`Prepare-OpenList.ps1` 编 Go 核心。
9. Gradle 编 AAR + JVM 单测（`-SkipUnitTests` 可跳过）→ 拷入 `addons/quest_player/bin/`。
10. 用 MSVC 编一个 Windows 空壳 DLL 给 `layer_extensions.gdextension`（编辑器导入用），从 AAR 抽 `libquest_video_layer.so` 给 Android。
11. Godot `--editor --quit-after 600` 做资源导入；`Prepare-GodotAndroidTemplate` 铺 `app/godot/android/build`。
12. `prepare_android_host.py` 给 `GodotApp.java` 打「外部启动 Intent 白名单」补丁；`Prepare-WebBrowserToolchain -ForExport` 把模板的 compileSdk/AGP/Kotlin 改成 37.2 / 9.3.3 / 2.4.21。
13. 正式导出：`godot --headless --xr-mode off --path app/godot --export-debug|--export-release "Quest 3" build/output/<name>.apk`，日志里会把签名口令替换成 `<redacted>`。
14. **导出后校验（这一步才是这个项目的特色）**：
    - `apksigner verify` + `--print-certs`
    - `zipalign -c -P 16 -v 4`（16 KB 页对齐，Android 15 要求）
    - `aapt2 dump xmltree/badging`：包名、versionCode/Name、display name、minSdk/targetSdk、`extractNativeLibs=true`、`requestLegacyExternalStorage=true`、6DoF 头显 feature、vendor 专属 key（Quest 不能有 `pvr.app.type`，PICO 不能有 Meta 手部追踪权限）
    - `apkanalyzer dex packages`：逐类检查 `QuestPlayerPlugin`、`LocalVideoBridge`、`ExternalPlaybackActivity`、`GodotLaunchIntentGuard`、kuromoji、ICU、jcifs（且**不允许**出现 jcifs 的 HTTP NTLM 适配器）
    - `apkanalyzer dex code --class ... --method ...`：逐个核对关键方法的签名、`@UsedByGodot` 注解、内部转调目标
    - `llvm-readelf/nm`：ELF 必须是 AArch64、LOAD 段 16 KB 对齐、JNI 符号齐全
    - `Assert-*.ps1` 系列：模型 SHA-256、字幕/朗读模型、影院场景、沙滩场景、图片解码器、分发渠道字段、原生库压缩策略
15. 写 `build/output/build_manifest.json`（APK 的 SHA-256、ABI、SDK、渠道、模型清单……）；Release 额外归档到 `releases/<version>/<yyyyMMdd>/<sha12>/`。

### 2.5 输出位置

- APK：`build/output/Thru3D-QUEST-debug.apk` 等
- 日志：`build/output/logs/`（`plugin-build.log`、`godot-import.log`、`godot-export.log`、`apk-*.log`）
- Release 归档：`releases/0.17.2/20261108/<sha12>/Thru3D-QUEST-0.17.2-release-20261108.apk`

### 2.6 工具链锁定（`tools/environment/toolchain.lock.json`）

| 项 | 版本 |
| --- | --- |
| Godot | `4.7.2.stable.official.ed1daf0bf`（GL Compatibility） |
| OpenXR Vendors | `5.1.0` |
| JDK | `17.0.20.1+1` |
| compileSdk | `android-37.2`，build-tools `36.1.0` |
| NDK | `29.0.14206865`，CMake `3.31.6` |
| Gradle / AGP / Kotlin | `9.5.0` / `9.3.3` / `2.4.21` |
| ncnn / MNN | `20260526`（Vulkan）/ `3.6.1` + `tools/mnn/patch_mnn_vrpp.py` |
| mpv 依赖 | 独立 Linux NDK `30.0.16248370` |

Godot 版本是**硬校验**：`Build-Player.ps1` 里 `--version` 不等于 `4.7.2.stable.official.ed1daf0bf` 直接 throw。

### 2.7 签名

- 目录：`keystore/signing/`（被 `.gitignore` 忽略）
- 元数据：`signing-identities.json`（`schema_version: 1`，`debug` / `release` 两个条目，含 `keystore`、`alias`、`certificate_sha256`、`keystore_sha256`）
- keystore 文件名必须严格是 `thru3d-debug.keystore` / `thru3d-release.keystore`
- 口令：`THRU3D_SIGNING_PASSWORD` 环境变量，或脚本交互提示
- **不会自动生成密钥**：缺失/损坏/不匹配直接终止

---

## 三、为什么「克隆下来也编不出 APK」

`docs/BUILD.md` 与 `docs/MODELS.md` 明说：**干净 clone 无法复现官方 APK**。Git 里只有源码、契约、补丁和许可证，以下全部要你自己准备：

| 外部依赖 | 用途 | 获取方式 |
| --- | --- | --- |
| `rvm-mnn/rvm.mnn`（14,878,420 B） | AI 抠像（蒸馏学生模型） | **仓库不提供下载**，只能自行复现训练/蒸馏 |
| `depth-mnn/depth.mnn`、`depth_compat.mnn` | 视频 2D→3D（ZipDepth） | 用 `tools/models/prepare_zipdepth_mnn.py` + 自备 checkpoint/图片 |
| `depth-mnn/photo_depth.mnn` | 照片深度（Depth Anything V2 Small） | 同上，需自备授权样图 |
| 朗读 11 文件 INT8 bundle + 2 文件声纹编码 + Silero VAD | 字幕朗读/自定义音色 | `Prepare-NarrationModels.ps1 -SourceDirectory <bundle>` |
| Moonshine Tiny Streaming ×3 语言（24 文件） | 实时字幕识别 | `Prepare-Listening.ps1`（可从 moonshine.ai 下载） |
| PP-OCRv6 Small ×2 + manga det | 漫画 OCR | `docs/COMIC_READING.md` 给了 ModelScope/HF 直链 |
| PP-OCRv6 Tiny det | 3D 文字保护（已关闭） | `Prepare-TextProtection.ps1`（可下载） |
| mpv/FFmpeg 8 个 `.so`（含 `quest_source_frame` 私有扩展） | 主播放内核 | **必须在 Linux 上按 `tools/environment/mpv-linux/` 重编**，`source-build.json` 要重新导出收据 |
| ncnn / MNN 静态库 | 推理 | ncnn 官方 Android Vulkan 包；MNN 需打补丁后自编 |
| 影院场景 `cinema.glb` + 10 张烘焙贴图 | 默认背景 | Blender 5.2 跑 `tools/cinema/*.py` |
| 私人沙滩模型/贴图/音效 | 0.17.2 新背景 | **公开仓库完全不提供**，所有构建类型都强制要求 |
| GeckoView AAR、kuromoji、icu4j、jcifs | 浏览器/SMB/日文分词 | Gradle 自动拉（maven.mozilla.org 等） |
| OpenList `cloudcore.aar` | 云盘 | `Prepare-OpenList.ps1` 自动下 Go + gomobile 编 |

⚠️ `Assert-PrivateBeachPackaged.ps1` 在 0.17.2 是**硬门槛**：缺沙滩资源就 throw（`-ExpectExcluded` 只是历史兼容参数）。

---

## 四、自己新增功能：改哪一层

### 4.1 纯 UI / 逻辑（GDScript，最省事）

1. 在 `app/godot/scripts/` 新建脚本，或改现有脚本。
2. 菜单项：`player_menu.gd`（`TABS := ["Playback", "Settings", "Info"]`）里加控件。
3. 文案：`app/godot/i18n/translations.json`，key 用英文原文，`zh/zh_Hant/ja/en` 各一份。
4. 持久化：`main.gd` 里 `const SETTINGS_PATH := "user://player_settings.cfg"`，用 `settings.set_value("组","键",值); settings.save(settings_path)`。
5. 加测试：`app/godot/tests/test_xxx.gd`，然后 `./tools/Test-Source.ps1`。

### 4.2 需要 Android 能力（Kotlin 插件）

1. 在 `android/player-plugin/src/main/java/org/vrpassthroughplayer/plugin/` 加实现类。
2. 在 `QuestPlayerPlugin.kt` 里加：

```kotlin
@UsedByGodot fun my_feature(arg: String): String { ... }
```

3. 若需要回调 Godot，在 `getPluginSignals()` 里加 `SignalInfo("my_event", Int::class.javaObjectType, String::class.java)` 并 `emitSignal(...)`。
4. GDScript 侧用能力探测（插件方法不在 Object 方法表里，不能直接 `has_method`）：

```gdscript
const PlatformMethods := preload("res://scripts/platform_methods.gd")
if Engine.has_singleton("QuestPlayer"):
    var plugin := Engine.get_singleton("QuestPlayer")
    if PlatformMethods.supports(plugin, "my_feature"):
        var result := str(plugin.my_feature("x"))
```

5. 需要新的权限/Activity/Service：改 `android/player-plugin/src/main/AndroidManifest.xml`（注意 Build-Player 会校验 manifest，比如不允许 `ACCESS_MEDIA_LOCATION`）。
6. 需要 R8 保留：`android/player-plugin/consumer-rules.pro`。
7. 只编插件不跑全流程：

```powershell
.\android\gradlew.bat -p android `
  -PgodotAarPath=<ToolRoot>\godot-android-api\4.7.2\godot-lib.template_debug.aar `
  -PncnnDir=$env:QUEST_NCNN_ROOT `
  :player-plugin:assembleDebug :player-plugin:testDebugUnitTest --console=plain
Copy-Item android\player-plugin\build\outputs\aar\player-plugin-debug.aar `
          app\godot\addons\quest_player\bin\player-plugin-debug.aar -Force
```

（`QUEST_MNN_SOURCE` / `QUEST_MNN_LIB` 也要设，否则 build.gradle 直接 throw。）

### 4.3 需要原生能力（C++ / JNI）

1. 源文件加到对应 `native/<模块>/CMakeLists.txt` 的 `add_library(...)`；新模块则在 `native/rvm/CMakeLists.txt` 里 `add_subdirectory`。
2. JNI 命名必须是 `Java_org_vrpassthroughplayer_plugin_<类>_<方法>`。
3. Kotlin 侧 `System.loadLibrary("quest_xxx")` + `external fun`。
4. 链接选项必须保留 `-Wl,-z,max-page-size=16384`（16 KB 页），否则 `zipalign -P 16` 与 ELF 检查会失败。
5. ABI 只有 `arm64-v8a`。
6. 编译警告是 `-Werror`，Debug 也开 `-O2`。

### 4.4 新增了「必需资源」的话

如果新功能带了必须打包的模型/场景，要同步改：
- `tools/Build-Player.ps1` 里的校验段（否则 APK 里缺东西没人发现）
- 或新增一个 `tools/Assert-XXXPackaged.ps1` 并在 `Build-Player.ps1` 调用
- `app/godot/i18n/licenses.json`（About 页许可证索引，`validateLicenseCatalog` 会校验每个 entry 的 assets 文件存在）

### 4.5 版本号

改 `app/godot/project.godot` 的 `config/version` 与 `export_presets.cfg` 的 `version/name`、`version/code`；PICO 上传码用 `-AndroidVersionCode <新码>`（必须大于预设里的 code）。

---

## 五、想「轻量地」做出自己的 APK：三条现实路线

### 路线 A：完整复刻（最忠于原项目，成本最高）

```powershell
$env:THRU3D_TOOL_ROOT = "$HOME\.cache\thru3d-toolchain"
$env:GODOT_EXE = (Get-Command godot).Source

# 1) 按 docs/BUILD.md 在 ToolRoot 下铺 jdk / android-sdk / godot-templates /
#    openxr-vendors / ncnn / mnn / mpv 八库
# 2) Linux 上编 mpv 并导出 source-build.json 收据
bash tools/environment/mpv-linux/build_source.sh
python3 tools/environment/mpv-linux/export_candidate.py

# 3) 导入模型（自备）
./tools/Import-ModelAssets.ps1 -FromDirectory ./external-model-assets

# 4) 建自己的签名身份
#    keystore/signing/thru3d-release.keystore + signing-identities.json

# 5) 构建
./tools/Build-Player.ps1 -ToolRoot $env:THRU3D_TOOL_ROOT -UsePreparedModelAssets `
    -XrVendor Quest -BuildType Debug
```

### 路线 B：裁剪改造（把「编不出来」变成「能编」）

需要动的地方（按顺序）：

1. **关掉朗读/听写**：`build.gradle` 的 `NARRATION_ENABLED` 改 `false`，`narration_settings.gd` 的 `FEATURE_ENABLED` 改 `false`，CMake 参数 `-DQUEST_NARRATION_ENABLED=OFF`，删掉 `Build-Player.ps1` 里 `Assert-NarrationPackaged` / `Assert-ListeningPackaged` 调用。
2. **关掉影院/沙滩**：`cinema_feature.gd` 的 `enabled()` 返回 `false`，删 `main.gd` 里对应初始化块，删 `Assert-CinemaPackaged` / `Assert-PrivateBeachPackaged` 调用。
3. **处理 mpv**：这是最硬的依赖。`mpv_video_display.gd` 开头就有 `if not platform.mpv_supported(): "MPV playback backend unavailable"`。要么老老实实在 Linux 上编 mpv，要么把播放主路径换成仓库里已有的 `LocalVideoBridge`（Media3 ExoPlayer + SurfaceTexture，`@UsedByGodot fun open_local_video(textureId, uri, startMs)`），代价是失去 PGS 字幕、Dolby Vision、直播截取、蓝光、MVC 等一大票功能。
4. **关掉 AI**：删 `quest_rvm` 目标的模型校验，`Import-ModelAssets -VerifyOnly` 那一步跳过，同时 GDScript 里抠像/深度入口要兜底（`PlatformMethods.supports` 已经做了能力探测，相对好改）。
5. **关掉浏览器**：从 `settings.gradle` 去掉 `:web-browser`，导出插件里去掉 `web-browser-*.aar`，删 geckoview 依赖（能省 ~90 MB）。

### 路线 C：另起炉灶（多数人实际该选的路）

如果你只是想要「VR 播放器 + 自己加的功能」，直接用 **Godot 4.7.2 + Godot OpenXR Vendors 5.1.0** 新建工程：

```powershell
godot --headless --install-android-build-template --path .
godot --headless --export-debug "Quest 3" build/output/myplayer.apk
```

参考仓库里 `tools/environment/smoke_project/`（一个最小可导出的 Godot Android XR 工程样例），再按需把 Thru3D 的某个 `.gd`（比如曲面/立体投影、菜单布局）搬过去。这条路 1~2 小时能出第一个 APK，而路线 A 是「按天算」。

---

## 六、授权与合规（必须知道）

- 项目自有代码：**GPL-3.0-only**；内嵌 OpenList：**AGPL-3.0**（`docs/LICENSING.md`）。
- 你分发的 APK 属于「covered binary」，GPL v3 要求提供**对应源码**（含修改、构建脚本、依赖源码、安装信息）。只在仓库放个 LICENSE 文件不够。
- 模型权重各有自己的许可：RVM 代码 GPL-3.0、蒸馏权重记为 GPL 衍生；Depth Anything V2 **Small** 是 Apache-2.0（Base/Large 不是）；ZipDepth 是 MIT。
- 用你自己的签名 = 无法覆盖安装官方版（包名相同、签名不同会冲突，只能卸载重装）。

---

## 七、常见失败与定位

| 现象 | 原因 / 处理 |
| --- | --- |
| `Godot differs from the locked version` | 必须 `4.7.2.stable.official.ed1daf0bf` |
| `Chinese keyboard lexicon is missing or stale` | 用仓库 `.venv` 跑 `python tools/Build-ChineseLexicon.py` |
| `Pass -PncnnDir=... or activate the Quest environment` | 没 `Activate-QuestEnvironment.ps1` |
| `Missing model: rvm-mnn/rvm.mnn` | 没导入模型，见 `docs/MODELS.md` |
| `Source-frame candidate inputs differ...` | mpv 补丁/头文件/source-lock 与收据不一致，需重编重导 |
| `Cinema package is missing: ...` | 没生成影院场景（Blender 5.2） |
| `Package is missing the beach ...` | 0.17.2 起沙滩是硬要求 |
| `APK alignment validation failed` | 原生库不是 16 KB 对齐 |
| `Signing identity metadata missing` | 自己建 keystore + `signing-identities.json` |
| Gradle 报 SDK XML warning | 冷启动 daemon 的 stderr，脚本只看退出码，可忽略 |

---

## 八、一句话总结

Thru3D 的 APK = **Godot 导出壳**（Gradle 构建、arm64-v8a、Quest/PICO/OpenXR 三套预设）
＋ **3 个自建 AAR**（Kotlin 插件 / GeckoView 浏览器 / Go 云盘核心）
＋ **8 个自编 mpv 库 + 十余个 JNI `.so`**
＋ **4 个 MNN 模型 + 多套 ONNX 语音/OCR 权重 + 两套 3D 场景**
＋ **一套几乎把 APK 拆开逐项核对的 PowerShell 校验链**。

加功能时按「GDScript → Kotlin `@UsedByGodot` → C++ JNI」自内向外改，改完 `tools/Build-Player.ps1` 一条命令重打包；但**先想清楚你要不要复刻那套外部资源**，否则从零做一个 Godot XR 工程会快得多。
