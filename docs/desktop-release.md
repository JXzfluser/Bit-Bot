# Desktop release / 备案 / OTA（P4 · Desktop-first）

iOS/Android 本阶段暂缓（用户确认可先不考虑）。本文件只覆盖 Desktop（Windows + macOS Electron；Linux 作 CI 打包证明）。

## 本阶段验收（Desktop only）

| 项 | 判定 | 阻塞 |
|----|------|------|
| 真窗口 | Electron 可见窗 + Grok 式会话 UI | 无（Xvfb/本机可证） |
| 真模型 | `llm_chat` → DeepSeek；缺/错 key 诚实失败 | `BITBOT_LLM_API_KEY` |
| 真渠道 | 钉钉/飞书/企微 `BITBOT_*_POST=1` + 凭证 → live | 渠道 webhook/token |
| 签名/公证 | electron-builder + notarize.js | Apple / Win 证书 |
| 移动端 | **暂缓** | — |

## 签名与公证

| 平台 | 工具 | 环境变量 | 诚实失败 |
|------|------|----------|----------|
| macOS | electron-builder + `build/notarize.js` | `APPLE_ID` · `APPLE_APP_SPECIFIC_PASSWORD` · `APPLE_TEAM_ID` · `CSC_LINK` / `CSC_KEY_PASSWORD` | 缺凭证则跳过公证；`BITBOT_REQUIRE_NOTARIZE=1` 时硬失败 |
| Windows | electron-builder (nsis) | `CSC_LINK` / `CSC_KEY_PASSWORD`（或 Windows 证书） | 默认 `signAndEditExecutable` 可关；无证书不假装已签 |

```bash
cd hosts/desktop
npm run dist          # 按当前 OS 打安装包
# macOS 公证强制：
BITBOT_REQUIRE_NOTARIZE=1 APPLE_ID=… APPLE_APP_SPECIFIC_PASSWORD=… APPLE_TEAM_ID=… npm run dist
```

## CI 打包（GitHub Actions · macOS）

`.github/workflows/desktop-macos.yml`：Actions → **Desktop macOS** → Run workflow。
push tag `desktop-v*` 也会触发（默认 arm64 + release）。

它做四件事，顺序不能换：

1. 装 MoonBit 工具链、`moon check`；
2. 编译内核（默认 release）并冒烟；
3. stage 到 `hosts/desktop/resources/kernel/bin/desktop_turn`；
4. `electron-builder --mac` 出 `dmg` + `zip` + `latest-mac.yml`，上传 artifact。

第 3、4 步都在 `scripts/pack-desktop.sh` 里，CI 不另写一遍 —— 「包里有大脑」靠的就是这个顺序。

**产物**：`bitbot-desktop-macos-<arch>-<profile>`，含 dmg / zip / `latest-mac.yml` / `desktop-pack-evidence.json`。保留 14 天。

**默认只打 arm64**；勾 `intel` 才多跑一行 `macos-15-intel` 出 x64。这样不会因为某个 Intel runner 标签变动把整条 workflow 带红。

**签名/公证**（可选，缺了不假装）：

| Secret | 作用 | 缺少时 |
|---|---|---|
| `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` | Developer ID 证书（base64 .p12） | 不签名，显式设 `CSC_IDENTITY_AUTO_DISCOVERY=false`；Gatekeeper 会拦 |
| `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | 公证 | `build/notarize.js` 打印 skipped 并继续 |

**这条 workflow 不做**：发布（不上 Release）、OTA feed 更新、商店提交。这三件仍是发布面残留。

打本地同款可分发物：

```bash
BITBOT_PACK_TARGET=dist BITBOT_PACK_ARCH=arm64 BITBOT_PACK_PLATFORM=mac \
  CSC_IDENTITY_AUTO_DISCOVERY=false bash scripts/pack-desktop.sh
```

`scripts/pack-desktop.sh` 的三个开关：`BITBOT_PACK_TARGET=dir|dist`（默认 `dir`，只够冒烟）、`BITBOT_PACK_ARCH`、`BITBOT_PACK_PLATFORM`。

**已知坑（踩过，已修）**：把 secret 直接写进 `env:`（`CSC_LINK: ${{ secrets.MAC_CSC_LINK }}`）时，secret 不存在 → 变量仍然**被定义为空串**。electron-builder 判的是 `cscLink != null`，空串算「已设置」，于是 `importCertificate("")` → `path.resolve(dir, "")` 得到工程目录 → 抛
`InvalidConfigurationError: <repo>/hosts/desktop not a file`。
报错指向「工程目录不是文件」，跟真正的因（没配证书）毫无关系。`pack-desktop.sh` 现在会先把空的 `CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_*` unset，让它走「无身份 → 跳过签名」的正常分支。

## 自动更新（OTA）

- Host `check_updates` 在设置 `BITBOT_UPDATE_FEED_URL`（目录下提供 `latest.yml`）时**真 HTTP 探测**
- 未配置 feed → 打开 Updates 面板，**不假装已有新版本**（`pretend_update_available=false`）
- Desktop 运行时也可通过 `check updates` 产品话术触发
- 通路证明：见 `scripts/dev_stubs/README.md`（本地 feed ≠ 已上架 OTA）

## AI 备案与内容审核

| 项 | 说明 |
|----|------|
| 备案号展示 | `BITBOT_ICP_FILING` / `BITBOT_ALGORITHM_FILING` 写入 Host 交付与 About |
| 内容审核 | `BITBOT_CONTENT_MODERATION=1` 时 Host `llm_chat` 对输出跑本地违禁词门；拒绝时 `ok=false`、不假装通过 |
| 不冒充 | 未配置审核/备案 env 时，状态里写明 residual，不伪造「已备案/已过审」 |

## 国内安卓渠道包（同仓 · 真机暂缓）

`hosts/android/BitBotHost/app/build.gradle.kts` productFlavors：`universal` / `huawei` / `xiaomi` / `honor` / `oppo` / `vivo`。  
签名：`BITBOT_ANDROID_STORE_*`；`bash scripts/pack-mobile.sh` 暂存 unsigned 树。

## 打包产物

- `hosts/desktop/dist/`（gitignore）
- mac：`dmg` + `zip`（公证后）
- win：`nsis`
- linux：`AppImage` / `dir`（本 CI 环境默认）

## 通路 stub vs 产品验收

本地 stub（`scripts/dev_stubs/`）可证明 Host 管道与 live 门控；**产品验收仍要**：

1. 真实 DeepSeek（或配置的国产）`BITBOT_LLM_API_KEY`
2. 真实钉钉/飞书/企微 webhook 或 token
3. Apple / Windows / 安卓签名证书

## 安装包分发：2026-12-05 的实际状态

**先说结论：现在这台桌面挂出来的 `app-universal-release.apk` 是 Android Debug 密钥签的。**
Gradle 在 `BITBOT_ANDROID_STORE_FILE` 没配时会**静默退回 debug signingConfig**，
产物路径里却带着 `release` —— 这正是「装完才发现换正式包要卸载」的来源。

这次把三处改成说真话：

1. **安装包解析**：`resolveApk(repoRoot)` 先找 release 变体、再退回 debug，
   版本/versionCode 从该变体自己的 `output-metadata.json` 读（缺了才退回 `build.gradle.kts`），
   字节数来自 `statSync`。
2. **签名核对**：`apkSigning(apk)` 用 `apksigner verify --print-certs` 读真证书 DN
   （找 `BITBOT_APKSIGNER`、`ANDROID_HOME` / `ANDROID_SDK_ROOT` / `~/Library/Android/sdk`）；
   `CN=Android Debug` ⇒ `signed: "debug"`，其它证书 ⇒ `"release"`，本机没有 apksigner ⇒ `"unknown"`。
   页面与清单都用这个字段，不再按目录名猜。
3. **安装页如实说**：签名类型、体积、Android 版本，
   以及「**安装包由这台桌面托管：桌面关掉或隧道断开，这个链接就下载不了**」。

新增 `GET /app/update.json`（公开、不含凭证）：

```json
{ "ok": true, "platform": "android", "channel": "release", "signed": "debug",
  "signer_dn": "C=US, O=Android, CN=Android Debug",
  "version": "0.2.1", "version_code": 6, "size": 9374941,
  "sha256": "da07fe…", "built_at": "2026-11-29T13:46:24.544Z",
  "url": "/app.apk", "hosted_by": "desktop",
  "note": "签名是 Android Debug 密钥；换正式签名包前必须先卸载。" }
```

`sha256` 按 path+size+mtime 缓存，换包自动重算；手机上可以拿它核对下载有没有被中间层替换。
门禁 `prove_app_distribution`（10 项）钉住：页面/清单/字节数/sha 一致、HEAD 不回正文、
文件名带版本与渠道、没构建过时 `/app.apk` 与清单都 404 `android_apk_not_built`、
签名没核对就写 `unknown`。

## 要变成能长期装，还差两步

**一、正式签名（桌面侧，需要一次性密钥）**

```bash
keytool -genkeypair -v -keystore ~/.bitbot/bitbot-release.jks \
  -alias bitbot -keyalg RSA -keysize 4096 -validity 10000
export BITBOT_ANDROID_STORE_FILE=$HOME/.bitbot/bitbot-release.jks
export BITBOT_ANDROID_STORE_PASSWORD=…
export BITBOT_ANDROID_KEY_ALIAS=bitbot
export BITBOT_ANDROID_KEY_PASSWORD=…
cd hosts/android/BitBotHost && ./gradlew :app:assembleUniversalRelease
```

密钥不进仓库、不进 `data/`；丢了就再也无法给已装用户发更新（只能让所有人卸载重装）。
打包完 `curl -s https://<公网入口>/app/update.json` 应显示 `signed: "release"`。

**二、静态托管（把「桌面活着才能装」这条去掉）**

APK 现在由桌面进程 `fs.createReadStream` 直发。桌面关机、隧道断、换网，链接就死。
长期做法（任一）：

- GitHub Releases（或任意对象存储）上传 `BitBot-<version>-release.apk` + `update.json`；
  安装页把按钮指向它，桌面只在没有外链时兜底；
- 或者 Cloudflare R2 / 阿里云 OSS + 自定义域名，`/app/update.json` 改读远端清单。

清单字段已经按这个方向给好（`version/version_code/size/sha256/url/channel/signed`），
换成远端源时安装页与手机端逻辑不用改，只换 `url` 与 `hosted_by`。

## 更新源放阿里云（第 248 轮决定，先规划不假装已上线）

**结论：更新包分发走阿里云 OSS + CDN / 自定义域名（如 `https://releases.ai-bot.cc/desktop/`），不要塞进控制面 ECS 的 `bitbot-control`。**
现有 ECS（`120.79.221.113`）实测 1.87GiB 内存仅约 204MiB 可用、40G 磁盘已用 70%（余 12G），而桌面安装包每个平台约 100–200MB、每次发版还要保留历史版本；控制面只该管账号/设备/配置，不能兼当大文件下载站。小规模过渡可在 ECS 上放一个静态目录经 Cloudflare 暴露 `/updates/`，但必须等完成磁盘清理与容量上限告警，不能当长期方案。

落地步骤（待用户创建 OSS Bucket 与域名记录后执行）：

1. **OSS Bucket**：私有写、公共读（或 CDN 回源），目录 `desktop/`；开启 HTTPS，绑定自定义域名（建议 `releases.ai-bot.cc`，走阿里云 CDN 直连，不走 Cloudflare 代理大文件）。
2. **产物布局**（electron-updater `generic` provider）：
   - `desktop/latest-mac.yml` + `BitBot-<version>-arm64.dmg` / `.zip` + `latest-mac.yml` 内 sha512/size；
   - `desktop/latest.yml` + Windows NSIS `.exe` + `.blockmap`；
   - 历史版本按 `desktop/<version>/` 归档，`latest*.yml` 永远指向最新；禁止覆盖旧版本号。
3. **应用侧**：已支持 `BITBOT_UPDATE_FEED_URL`（设置 → 更新 → 更新源，generic feed，见 `hosts/desktop/ipc/ota.js`）；feed 就绪后把 `hosts/desktop/package.json` 的 `build.publish` 从 GitHub provider 换成 `{ "provider": "generic", "url": "https://releases.ai-bot.cc/desktop" }` 并重新打包，让新安装包默认走阿里云；旧包仍可用环境变量/设置覆盖。
4. **验收**：`curl -I https://releases.ai-bot.cc/desktop/latest-mac.yml` 200 + 内容类型 `text/yaml`；打包版点「检查更新」能真实发现新版本并下载；未打包/dev 仍诚实报 `OTA check only in packaged app`，不伪造。
5. **边界**：更新源不放用户对话/令牌/配置；只放公开安装包与校验文件；签名/公证仍是独立门禁（缺证书不假装已签）。

