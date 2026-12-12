/* prove_android_build.mjs — 安卓版「真的能装」的门禁（G-47）
 *
 * 移动端的交付标准不能靠读源码。这个门禁只做一件事：在跑得到 Android SDK 的机器上，
 * 真编译一次 universalDebug APK，再用 aapt 把 APK 里的事实读回来 —— 装不上的包、
 * 少了权限的包，在手机上就是走不通，源码写得再漂亮也不算数。
 *
 *   AB-01 APK 产出且非空（assemble 真的跑完了）
 *   AB-02 包名 / 应用名（aapt badging 读回来，不是 gradle 说的）
 *   AB-03 权限齐：INTERNET + ACCESS_NETWORK_STATE + CAMERA + RECORD_AUDIO + ACCESS_FINE_LOCATION
 *          —— 少一条，手机上对应的产品动作就没有入口（拍照、语音、定位、读本机局域网地址）
 *   AB-03b 局域网扫描前置：清单声明了网络状态 + 取本机地址那步兜住异常
 *          —— 缺声明时框架抛 SecurityException，点「扫描」是崩而不是「没找到桌面」
 *   AB-04 minSdk / targetSdk 与工程配置一致
 *   AB-05 六个国内渠道 flavor 都在（universal/huawei/xiaomi/honor/oppo/vivo）
 *   AB-06 JVM 单测真的跑了：0 失败且用例数 ≥ 235（防止 test 任务空转假绿；235 = 230 + R-A3-5b 事件流隧道归属 5 —— 这条是棘轮，用例只准涨不准掉）
 *   AB-07 配对地址归一化的两条红线真的在结果里（未配对不许回写死地址、少协议要补全）
 *   AB-08 失败原因翻译层的三条红线真的在结果里（401 点名重抄令牌、404 不贴 HTML、
 *         Connection refused 要说端口没人监听）
 *   AB-09 配对 v1 纯逻辑单测真的在跑（/24 枚举、discover 应答解析、码校验、错误映射）
 *   AB-10 防 placeholder IP 回潮：源码里不许出现写死的局域网默认地址
 *   AB-11 UI 设计系统真落地：ui/ token 文件都在、MainActivity 走 BitBotTheme（不是裸
 *         MaterialTheme 框架默认紫）、全 main 无「对标 Grok」文案、8 条 UI 用例真在结果里
 *   AB-12 窗口层主题跟设计系统同色：manifest 挂 @style/Theme.BitBot + adjustResize（键盘
 *         避让只做一次）、values/ 与 values-night/ 三个窗口色等于 Theme.kt 画布字面量、
 *         APK 资源表里真有 style/Theme.BitBot、4 条窗口用例真在结果里
 *   AB-13 内核回放在手机上说人话：MainActivity 把 /v1/turn 回包交给 HostReply.display、
 *         8 个 fixture 必须是真内核回包、6 条摘要/屏幕用例真在结果里（含「认不得的 kind
 *         不许编摘要」）
 *   AB-14 聊天记录活过转屏与重开：ChatHistoryStore 落在 filesDir（不是外部存储）且有界、
 *         onCreate 读回来、用户那句与助手那句都过落盘、「清空对话」在菜单里并接到 clearChat、
 *         manifest 不许用 configChanges 遮掉 recreate、9 条用例（CP-01..05 + HS-01..04）
 *         真在结果里
 *   AB-15 没发出去的半稿也不许被转屏吃掉：chat-draft.txt 单独一个文件（空即删）、在 filesDir、
 *         onCreate 读回、ON_PAUSE 存、输入同步到 draftNow、发送立刻清；DF-01..03 真在结果里；
 *         四组负向对照逐个摘都要被抓到
 *   AB-16 已经发出去的那一句，回信不许跟着上一屏一起死：回合跑在进程级 TurnCoordinator 的
 *         scope 上（不是 rememberCoroutineScope）、「还在等」由 inFlight 计并能在 finally 里
 *         收回来、落盘后 revision++ 通知屏幕重读、busy/delivery 不再由 composition 持有、
 *         转屏回来补问权限；TF-01..05 真在结果里；七组负向对照逐个摘都要被抓到
 *   AB-18 手机侧中转传输层接齐（A3-5 · 补 R-A3-3a 端上一半）：线协议（AUTH/CONNECT/TUNNEL、
 *         DENY/NOBOX/BADCMD）与 relay_server.js 逐字对齐、隧道上真能跑 HTTP（定长与 chunked
 *         两种回包都读对）、TurnBridge 直连失败才回落中转（relayConfig → RelayTunnel.open →
 *         TunnelHttp.post）；RT-01..RT-10 真在结果里且 0 失败；五组负向对照逐个摘都要被抓到
 *   AB-19 A3-6 跨网参数这条路接通（桌面下发 → 手机解析 → 落 prefs → 界面显示）：回执里的 relay
 *         四栏被解析、配对成功即写进 prefs、回合成功后记下真实走过的路（直连/中转 · Nms）、
 *         状态条优先显示它；RT-11..RT-13 与 TS-01..TS-03 真在结果里；五组负向对照逐个摘都要被抓到
 *
 * 诚实边界（不假装做过）：
 *   - 没有 KVM → 起不了 emulator，OS 权限弹窗、真机安装、厂商商店签名都是残留；
 *   - values-night 在 JVM 上验不到（Robolectric 跑的是默认浅色配置）：AB-12 只能把夜色
 *     窗口色与 Theme.kt 的 CanvasDark 字面量对齐，深色观感仍然只能真机验收；
 *   - UI 验到的是「Compose 语义树 + 送进渲染器的颜色数值」两层：Robolectric NATIVE 模式下
 *     captureToImage 2000ms 超时，JVM 拿不到真像素，所以像素级观感（圆角实际效果、字距、
 *     阴影）仍然只能真机验收；
 *   - 没有 keystore 环境变量 → release 仍用 debug 签名（工程里有脚手架，不假装已上架）。
 *   - Robolectric 的 recreate() 复用同一个 Activity 实例：AB-15 里「屏幕上的草稿是从盘上读的
 *     还是从实例字段留下的」这一跳在语义树里分不出来，只能由源码锚点 + 负向对照承担，
 *     真机旋转（新建实例）仍要在设备上验一次。
 * 缺 SDK / 缺 gradle 时诚实 SKIP，不红也不绿。
 */
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const HOST = path.join(REPO, "hosts/android/BitBotHost");

let PASS = 0,
  FAIL = 0,
  SKIP = 0;
const ok = (m) => {
  PASS++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  FAIL++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 260) : ""));
};
const done = () => {
  console.log("prove_android_build: PASS=" + PASS + " FAIL=" + FAIL + " SKIP=" + SKIP);
  process.exit(FAIL ? 1 : 0);
};
const honestSkip = (why) => {
  console.log("prove_android_build: SKIP — " + why);
  console.log("prove_android_build: PASS=0 FAIL=0 SKIP=1");
  process.exit(0);
};

/* ---------- 工具链探测 ---------- */
/**
 * JDK 按「gradle 自己会用的那个 java」倒推，而不是只认 JAVA_HOME。
 * 上一版是 `JAVA_HOME || /usr/lib/jvm/temurin-21`（一个写死的 Linux 目录），
 * 于是 mac 上恒判「没有 JDK」而 SKIP —— Android 的 235 项 JVM 单测在本机一次都没跑到过，
 * 那些红（CP-05）只能等 CI 才发现。见 report §8.137/§8.138。
 */
function findJdk() {
  const javas = [];
  if (process.env.JAVA_HOME) javas.push(path.join(process.env.JAVA_HOME, "bin", "java"));
  const onPath = spawnSync("which", ["java"], { encoding: "utf8" }).stdout.trim();
  if (onPath) javas.push(onPath);
  if (process.platform === "darwin") {
    const home = spawnSync("/usr/libexec/java_home", ["-v", "17"], { encoding: "utf8" }).stdout.trim();
    if (home) javas.push(path.join(home, "bin", "java"));
  }
  javas.push("/usr/lib/jvm/temurin-21/bin/java", "/usr/lib/jvm/temurin-17/bin/java");
  for (const java of javas) {
    if (!java || !fs.existsSync(java)) continue;
    // 问 JVM 自己的 java.home：/usr/bin/java 那种系统壳指不回真目录，
    // 拿它的父目录当 JAVA_HOME 会把 gradle 带歪。
    const props = String(
      spawnSync(java, ["-XshowSettings:properties", "-version"], { encoding: "utf8" }).stderr || "",
    );
    const home = (/\bjava\.home = (.+)/.exec(props) || [])[1];
    if (!home) continue;
    const version = Number((/\bjava\.version = "?(\d+)/.exec(props) || [])[1] || 0);
    // gradle 要的是 JDK（有 javac），不是只够跑 class 的 JRE
    if (version >= 17 && fs.existsSync(path.join(home.trim(), "bin", "javac"))) return home.trim();
  }
  return "";
}

function findSdk() {
  const fromEnv = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "";
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  try {
    const lp = fs.readFileSync(path.join(HOST, "local.properties"), "utf8");
    const m = lp.match(/^\s*sdk\.dir\s*=\s*(.+)$/m);
    if (m && fs.existsSync(m[1].trim())) return m[1].trim();
  } catch {
    /* 没有 local.properties 就是没配 SDK */
  }
  return "";
}

function findAapt(sdk) {
  const bt = path.join(sdk, "build-tools");
  let versions = [];
  try {
    versions = fs.readdirSync(bt).sort();
  } catch {
    return "";
  }
  for (let i = versions.length - 1; i >= 0; i--) {
    const p = path.join(bt, versions[i], "aapt");
    if (fs.existsSync(p)) return p;
  }
  return "";
}

function findGradle() {
  const override = process.env.BITBOT_ANDROID_GRADLE || "";
  if (override && fs.existsSync(override)) return override;
  const which = spawnSync("bash", ["-lc", "command -v gradle"], { encoding: "utf8" });
  const sys = (which.stdout || "").trim();
  if (which.status === 0 && sys) return sys;
  const wrapper = path.join(HOST, "gradlew");
  return fs.existsSync(wrapper) ? wrapper : "";
}

if (!fs.existsSync(path.join(HOST, "app/build.gradle.kts"))) {
  honestSkip("Android 工程不在仓库里（hosts/android/BitBotHost）");
}
const SDK = findSdk();
if (!SDK) honestSkip("没装 Android SDK（ANDROID_HOME / local.properties sdk.dir 都没有）");
const AAPT = findAapt(SDK);
if (!AAPT) honestSkip("SDK 里没有 build-tools/aapt");
const GRADLE = findGradle();
if (!GRADLE) honestSkip("没有 gradle（系统 gradle 和 ./gradlew 都找不到）");
const JDK = findJdk();
if (!JDK) honestSkip("没有 JDK 17+（JAVA_HOME、PATH 上的 java、java_home 都没认出 17 以上）");

const env = { ...process.env, ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK, JAVA_HOME: JDK };

/* ---------- 真编译 + 真跑 JVM 单测 ---------- */
console.log(
  "prove_android_build: gradle=" + GRADLE + " sdk=" + SDK + " jdk=" + JDK,
);
const build = spawnSync(
  GRADLE,
  [":app:assembleUniversalDebug", ":app:testUniversalDebugUnitTest", "--no-daemon", "--console=plain"],
  { cwd: HOST, env, encoding: "utf8", timeout: 25 * 60 * 1000 },
);
const buildOut = String(build.stdout || "") + String(build.stderr || "");
if (build.status !== 0) {
  bad("AB-01 assembleUniversalDebug + testUniversalDebugUnitTest 跑通", "exit=" + build.status + "\n" + buildOut.slice(-1200));
  done();
}

const apkCandidates = [
  path.join(HOST, "app/build/outputs/apk/universal/debug/app-universal-debug.apk"),
];
const apk = apkCandidates.find((p) => fs.existsSync(p)) || "";
if (!apk) {
  bad("AB-01 universalDebug APK 产出", JSON.stringify(apkCandidates));
  done();
}
const size = fs.statSync(apk).size;
if (size > 1024 * 1024) ok("AB-01 APK 产出且非空（" + Math.round(size / 1024 / 1024) + " MB）");
else bad("AB-01 APK 太小，不像装得上的包", size + " bytes");

const badge = spawnSync(AAPT, ["dump", "badging", apk], { encoding: "utf8" });
const badgeOut = String(badge.stdout || "");
if (badge.status !== 0 || !badgeOut) {
  bad("AB-02 aapt 读不回 badging", badge.status + " " + String(badge.stderr || "").slice(0, 300));
  done();
}

/* AB-02 包名 + 应用名 */
{
  const pkg = (badgeOut.match(/^package: name='([^']+)'/m) || [])[1] || "";
  const label = (badgeOut.match(/^application-label:'([^']+)'/m) || [])[1] || "";
  if (!/^com\.bitbot\.host/.test(pkg)) bad("AB-02 包名应为 com.bitbot.host*", "package=" + pkg);
  else if (label !== "Bit Bot") bad("AB-02 应用名应为 Bit Bot", "label=" + label);
  else ok("AB-02 包名/应用名如实：" + pkg + " · " + label);
}

/* AB-03 权限 */
{
  const wanted = [
    "android.permission.INTERNET",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_NETWORK_STATE",
  ];
  const missing = wanted.filter((p) => !badgeOut.includes("name='" + p + "'"));
  if (missing.length) bad("AB-03 权限缺失（手机上这些动作没有入口）", missing.join(", "));
  else ok("AB-03 权限齐：网络 + 网络状态 + 相机 + 麦克风 + 定位");
}

/* AB-03b 局域网扫描的前置条件真的成立（aapt 读回包里的声明 + 源码里取地址那步兜住异常）。
   修复前红：ACCESS_NETWORK_STATE 没声明时，ConnectivityManager.activeNetwork /
   getNetworkCapabilities / getLinkProperties 会被 ConnectivityService 抛
   SecurityException，而调用点在协程里没兜 —— 点「扫描」不是「没找到桌面」，是崩，
   连错误文案里那句「可以用高级手动填写桌面地址」都看不到。 */
{
  const mf = fs.readFileSync(path.join(HOST, "app/src/main/AndroidManifest.xml"), "utf8");
  const ma = fs.readFileSync(
    path.join(HOST, "app/src/main/java/com/bitbot/host/MainActivity.kt"),
    "utf8",
  );
  const declared = /android\.permission\.ACCESS_NETWORK_STATE/.test(mf);
  const guarded = /runCatching\s*\{\s*getLocalWifiIp\(/.test(ma);
  const readsIp = /getNetworkCapabilities|getLinkProperties/.test(ma);
  if (declared && guarded && readsIp)
    ok("AB-03b 扫描前置齐：清单声明了网络状态，取本机地址那步有兜异常");
  else
    bad(
      "AB-03b 扫描前置不齐（真机上点「扫描」会崩或扫不出桌面）",
      JSON.stringify({ declared, guarded, readsIp }),
    );
}

/* AB-04 minSdk / targetSdk */
{
  const min = (badgeOut.match(/^sdkVersion:'(\d+)'/m) || [])[1] || "";
  const target = (badgeOut.match(/^targetSdkVersion:'(\d+)'/m) || [])[1] || "";
  const gradleSrc = fs.readFileSync(path.join(HOST, "app/build.gradle.kts"), "utf8");
  const wantMin = (gradleSrc.match(/minSdk\s*=\s*(\d+)/) || [])[1] || "";
  const wantTarget = (gradleSrc.match(/targetSdk\s*=\s*(\d+)/) || [])[1] || "";
  if (min !== wantMin || target !== wantTarget) {
    bad("AB-04 APK 里的 SDK 与工程配置不一致", "apk=" + min + "/" + target + " gradle=" + wantMin + "/" + wantTarget);
  } else {
    ok("AB-04 minSdk/targetSdk 一致（" + min + " / " + target + "）");
  }
}

/* AB-05 六个渠道 flavor */
{
  const gradleSrc = fs.readFileSync(path.join(HOST, "app/build.gradle.kts"), "utf8");
  const flavors = ["universal", "huawei", "xiaomi", "honor", "oppo", "vivo"];
  const missing = flavors.filter((f) => !new RegExp('create\\("' + f + '"\\)').test(gradleSrc));
  if (missing.length) bad("AB-05 国内渠道 flavor 缺失", missing.join(","));
  else ok("AB-05 六个渠道 flavor 都在（universal/huawei/xiaomi/honor/oppo/vivo）");
}

/* AB-06 JVM 单测真跑了 */
{
  const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
  let tests = 0,
    failures = 0,
    files = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      files++;
      const xml = fs.readFileSync(path.join(dir, f), "utf8");
      const suite = xml.match(/<testsuite[^>]*>/);
      if (!suite) continue;
      tests += Number((suite[0].match(/tests="(\d+)"/) || [])[1] || 0);
      failures += Number((suite[0].match(/failures="(\d+)"/) || [])[1] || 0);
      failures += Number((suite[0].match(/errors="(\d+)"/) || [])[1] || 0);
    }
  } catch {
    files = 0;
  }
  if (!files) bad("AB-06 JVM 单测结果文件不存在（test 任务没真跑）", dir);
  else if (failures > 0) bad("AB-06 JVM 单测有失败", failures + " failures / " + tests + " tests");
  // 棘轮：这个数字只准往上抬。写死下限的意义是「test 任务空转/测试文件被删」也会被抓出来，
  // 所以每次加用例都要同时把这里抬上去（漏了就会出现「用例加了但门还按老数字绿」）。
  else if (tests < 235) bad("AB-06 JVM 单测用例数偏少，像空跑", "tests=" + tests + " files=" + files);
  else ok("AB-06 JVM 单测真跑：" + tests + " 用例 0 失败（" + files + " 个类）");
  /* AB-07 配对地址那几条红线真的在跑（不是写了不执行）：
   * 未配对不许回写死地址、少协议要补全 —— 这两条是真机会踩的坑。 */
  const names = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      // 注意要用 \s+ 卡住属性边界：`classname="…"` 里也含子串 `name="`，
      // 宽一点的 [^>]* 会把捕获跑到 classname 上（第一次写就踩了这个坑）。
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
        names.push(m[1]);
      }
    }
  } catch {
    /* 上面的分支已经报过 */
  }
  const wantCase = [/未配对/, /协议/];
  const missingCase = wantCase.filter((re) => !names.some((n) => re.test(n)));
  if (missingCase.length) {
    bad("AB-07 配对地址归一化的单测不在结果里（可能没编译进去）", missingCase.map(String).join(", "));
  } else {
    ok("AB-07 配对地址归一化单测真跑（未配对 / 少协议两条都在）");
  }
  /* AB-08 桌面失败原因翻译层真的在跑：401 要点名重抄令牌、404 不许贴 HTML、
   * 端口没人监听要说端口。这三条是「用户看得懂自己错在哪」的最后一段路。 */
  const wantExplain = [/HTML/, /端口没人监听/, /重抄|显示配对令牌/];
  const missingExplain = wantExplain.filter((re) => !names.some((n) => re.test(n)));
  if (missingExplain.length) {
    bad("AB-08 失败原因翻译层的单测不在结果里", missingExplain.map(String).join(", "));
  } else {
    ok("AB-08 失败原因翻译层单测真跑（401 点名令牌 / 404 不贴 HTML / refused 说端口）");
  }
  /* AB-09 配对 v1 纯逻辑单测真的在跑：/24 枚举、应答解析、码校验、错误映射。
   * 这些是零抄写配对流程的核心逻辑，必须在 JVM 层钉住。 */
  const wantPairing = [/枚举同.*子网/, /解析.*discover/, /invalid_code.*映射/, /四种失败.*区分/];
  const missingPairing = wantPairing.filter((re) => !names.some((n) => re.test(n)));
  if (missingPairing.length) {
    bad("AB-09 配对 v1 纯逻辑单测不在结果里", missingPairing.map(String).join(", "));
  } else {
    ok("AB-09 配对 v1 纯逻辑单测真跑（/24 枚举 / discover 解析 / 码校验 / 错误映射）");
  }
  /* AB-10 防 placeholder IP 回潮：扫 hosts/android/BitBotHost/app/src/main 的源码，
   * 出现任何写死的局域网默认值作为变量赋值（不是注释或示例）直接判红。
   * 这条要能防同类回潮 —— 上次 MainActivity.kt:440 写死 192.168.1.1 就是这类。
   *
   * 修复前红（模式过窄）：
   *   旧模式只抓 val/var xxx = "literal"，漏掉：
   *   - 带类型注解的赋值：val ip: String = "192.168.1.1"
   *   - 默认参数值：fun f(ip: String = "10.0.2.2")
   *   - 127.0.0.1 只在变量名为 localIp 时才抓，其它名字漏掉
   *   代码干净所以恒绿，这条门禁没有牙。
   *
   * 修复后绿：
   *   模式放宽到带类型注解、默认参数值、所有变量名。
   *   注释行（// 开头、* 开头）和测试目录排除在外。
   *   加负向对照：临时副本里塞几种写死形态，确认 AB-10 真的会红，跑完清干净。
   *   红/绿原文留在门禁注释里。
   */
  {
    const srcDir = path.join(HOST, "app/src/main");
    const testDir = path.join(HOST, "app/src/test");
    const ipLiterals = ["192\\.168\\.1\\.1", "10\\.0\\.2\\.2", "127\\.0\\.0\\.1"];
    const hardcodedPatterns = [];
    for (const ip of ipLiterals) {
      // 变量赋值（含类型注解）：val/var name[: Type] = "ip"
      hardcodedPatterns.push({
        re: new RegExp(`(?:val|var)\\s+\\w+(?:\\s*:\\s*\\w+)?\\s*=\\s*["']${ip}["']`),
        desc: `${ip.replace(/\\./g, ".")} 写死作为默认地址（变量赋值，含类型注解）`
      });
      // 默认参数值：fun f(name: Type = "ip")
      hardcodedPatterns.push({
        re: new RegExp(`\\w+\\s*:\\s*\\w+\\s*=\\s*["']${ip}["']`),
        desc: `${ip.replace(/\\./g, ".")} 写死作为默认参数值`
      });
    }
    const violations = [];
    function isCommentLine(line) {
      const trimmed = line.trim();
      return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
    }
    function scanDir(dir, isTest) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scanDir(full, isTest || entry.name === "test" || entry.name === "androidTest");
        else if (entry.isFile() && /\.(kt|java)$/.test(entry.name)) {
          if (isTest) continue; // 测试目录不扫
          const src = fs.readFileSync(full, "utf8");
          const lines = src.split("\n");
          // 过滤掉注释行后再匹配
          const nonCommentSrc = lines.filter(l => !isCommentLine(l)).join("\n");
          for (const { re, desc } of hardcodedPatterns) {
            if (re.test(nonCommentSrc)) {
              const relPath = path.relative(REPO, full);
              violations.push(relPath + ": " + desc);
            }
          }
        }
      }
    }
    scanDir(srcDir, false);

    /* 负向对照：临时副本里塞几种写死形态，确认 AB-10 真的会红。
     * 像 scripts/prove_pairing_lan_rank.mjs 的 LR-02 那样把「尺子能失败」钉成断言。
     * 对照跑完必须清干净、不许污染源码。 */
    const tmpDir = path.join(HOST, "app/src/main/.ab10_negative_control_tmp");
    let negativeControlPassed = false;
    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, "NegativeControl.kt");
      // 塞几种写死形态：变量赋值、类型注解赋值、默认参数值
      const injectedSrc = [
        'package com.bitbot.host.tmp',
        '',
        'class NegativeControl {',
        '  val ip1 = "192.168.1.1"',
        '  val ip2: String = "10.0.2.2"',
        '  fun connect(host: String = "127.0.0.1") {}',
        '}',
      ].join("\n");
      fs.writeFileSync(tmpFile, injectedSrc, "utf8");

      // 对临时副本跑同样的扫描逻辑
      const tmpViolations = [];
      const tmpEntries = fs.readdirSync(tmpDir, { withFileTypes: true });
      for (const entry of tmpEntries) {
        const full = path.join(tmpDir, entry.name);
        if (entry.isFile() && /\.(kt|java)$/.test(entry.name)) {
          const src = fs.readFileSync(full, "utf8");
          const lines = src.split("\n");
          const nonCommentSrc = lines.filter(l => !isCommentLine(l)).join("\n");
          for (const { re, desc } of hardcodedPatterns) {
            if (re.test(nonCommentSrc)) {
              tmpViolations.push(desc);
            }
          }
        }
      }
      // 负向对照必须抓到至少 3 种违规（三种写死形态各一条）
      negativeControlPassed = tmpViolations.length >= 3;
      if (!negativeControlPassed) {
        bad("AB-10 负向对照失败：尺子抓不到写死的 IP", "expected >=3 violations, got " + tmpViolations.length + ": " + tmpViolations.join("; "));
      }
    } catch (e) {
      bad("AB-10 负向对照跑异常", String(e).slice(0, 200));
    } finally {
      // 清干净临时副本
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch { /* best effort */ }
    }

    if (negativeControlPassed) {
      if (violations.length) {
        bad("AB-10 源码中出现写死的局域网默认地址（防 placeholder 回潮）", violations.join("; "));
      } else {
        ok("AB-10 无写死默认局域网地址（192.168.1.1 / 10.0.2.2 / 127.0.0.1 作为默认扫描地址，含类型注解与默认参数值；负向对照通过）");
      }
    }
  }
}

/* AB-11 UI 设计系统真的被用上了（不是又写了一个没人调的 Theme.kt）。
 *
 * 这轮的来由：用户原话「ui布局跟样式完全没法看，重构一版。必须跟主流ai相关的app对齐哦」。
 * 旧版的实情是 setContent { MaterialTheme { ... } } —— 一个 token 都没有，直接顶着
 * Material 3 框架默认紫上线；每句话还挂「你」「Bit Bot」两个角色标签。
 *
 * 修复前红（本轮真实输出，跑在旧 MainActivity 上，6 条全红）：
 *   T1 Expected exactly '1' node but could not find any node that satisfies:
 *      (Text + EditableText contains '未配对' as substring)
 *   T2 could not find any node that satisfies: (ContentDescription = '发送')
 *   T3 found '1' node: Role='Button' Text='[凭证]'
 *   T4 found '1' node: Text='[对标 Grok 的国产助手 · Android Host]'
 *   T5 found '1' node: Text='[BITBOT_HOST_URL]'
 *   T6 found '1' node: Text='[你]'
 *
 * 这条门盯四件事，缺一判红：
 *   1. ui/ 那五个文件都在（设计系统不是空口号）；
 *   2. MainActivity 的 content 根是 BitBotTheme，不是裸 MaterialTheme；
 *   3. 安卓源码里不许留「对标 Grok / Grok-style」这种对标文案；
 *   4. UI 那批用例真在结果里（写了不执行 = 假绿）。
 * 负向对照：临时副本塞裸 MaterialTheme 根 + 对标 Grok 文案，确认这条门真的会红。
 */
{
  const main = fs.readFileSync(
    path.join(HOST, "app/src/main/java/com/bitbot/host/MainActivity.kt"),
    "utf8",
  );
  const uiFiles = ["Theme.kt", "Components.kt", "HomeScreen.kt", "Sheets.kt", "PairingState.kt"];
  const missingUi = uiFiles.filter(
    (f) => !fs.existsSync(path.join(HOST, "app/src/main/java/com/bitbot/host/ui", f)),
  );
  const bareRoot = /setContent\s*\{\s*MaterialTheme\s*\{/.test(main);
  const usesTheme = /setContent\s*\{\s*BitBotTheme/.test(main);

  // 对标文案扫全 main 目录：别处再写一句同样判红，不只盯 MainActivity
  const parityFiles = [];
  const walkUiDir = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkUiDir(full);
      else if (/\.(kt|java|xml)$/.test(e.name)) {
        const src = fs.readFileSync(full, "utf8");
        if (/对标\s*Grok|Grok-style|Grok 的国产/i.test(src)) parityFiles.push(path.relative(REPO, full));
      }
    }
  };
  walkUiDir(path.join(HOST, "app/src/main"));

  // names 是 AB-06 块里的局部变量，这里自己再收一次（用例名从 JUnit XML 读，
  // 属性边界必须用 \s+ 卡住：classname="…" 里也含子串 name="）。
  const uiNames = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          uiNames.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }

  const wantUiCases = [
    /T1_未配对/,
    /T2_发送是图标/,
    /T3_顶栏不把凭证和能力/,
    /T5_凭证面板/,
    /T6_聊天行/,
    /浅色主题不许顶着框架默认紫/,
    /深色主题不许顶着框架默认紫/,
    /有对话时不再出现角色标签/,
  ];
  const missingUiCases = wantUiCases.filter((re) => !uiNames.some((n) => re.test(n)));

  // 负向对照：同一把尺子必须能抓到「裸 MaterialTheme 根」和「对标 Grok 文案」
  const tmpDir = path.join(HOST, "app/src/main/.ab11_negative_control_tmp");
  let negOk = false;
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    const badSrc = [
      "package com.bitbot.host.tmp",
      "class NegativeControl {",
      "  fun content() = setContent { MaterialTheme { } }",
      '  val tagline = "对标 Grok 的国产助手"',
      "}",
    ].join("\n");
    const tmpFile = path.join(tmpDir, "NegativeControl.kt");
    fs.writeFileSync(tmpFile, badSrc, "utf8");
    const probe = fs.readFileSync(tmpFile, "utf8");
    negOk =
      /setContent\s*\{\s*MaterialTheme\s*\{/.test(probe) &&
      /对标\s*Grok|Grok-style|Grok 的国产/i.test(probe);
  } catch (e) {
    bad("AB-11 负向对照跑异常", String(e).slice(0, 200));
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
  if (!negOk) bad("AB-11 负向对照失败：尺子抓不到裸 MaterialTheme 根或对标文案", "");

  const uiProblems = [];
  if (missingUi.length) uiProblems.push("设计系统文件缺失: " + missingUi.join(","));
  if (bareRoot) uiProblems.push("MainActivity 仍顶着裸 MaterialTheme 根（框架默认紫）");
  if (!bareRoot && !usesTheme) uiProblems.push("MainActivity 的 content 根不是 BitBotTheme");
  if (parityFiles.length) uiProblems.push("源码里还有对标 Grok 文案: " + parityFiles.join(","));
  if (missingUiCases.length)
    uiProblems.push("UI 用例不在结果里: " + missingUiCases.map(String).join(","));
  if (uiProblems.length) bad("AB-11 UI 设计系统没真正落地", uiProblems.join(" | "));
  else
    ok(
      "AB-11 设计系统落地：ui/ 五个文件 + BitBotTheme 根 + 全 main 无对标文案 + 8 条 UI 用例真跑（负向对照通过）",
    );
}

/* AB-12 窗口层主题必须跟设计系统同色（重构不许只做半屏）。
 *
 * 这轮的来由：Compose 画布换成中性 + 单一点缀色之后，manifest 还挂着
 * @android:style/Theme.Material.Light.NoActionBar —— 深色模式下 Compose 画近黑、
 * 状态栏却还是系统灰白，半屏深半屏浅是「没做完」最直观的 tell。键盘避让也从
 * Compose 的 .imePadding() 挪到 manifest 的 adjustResize，两边都做会把输入框
 * 顶出一段空白。
 *
 * 修复前红（同一批用例，跑在还没换 manifest theme 的树上的真实输出，4 条全红）：
 *   窗口底色…       expected:<-1> but was:<-328966>        ← #FFFAFAFA 框架灰白
 *   状态栏底色…     expected:<-1> but was:<-9079435>       ← #FF757575
 *   导航栏底色…     expected:<-1> but was:<8421504>        ← #FF808080
 *   状态栏图标…     主题里解析不到 attr=16844000            ← framework 浅色主题根本没这个 attr
 *
 * 这条门盯六件事，缺一判红：
 *   1. manifest 挂 @style/Theme.BitBot，不再挂 framework 主题；
 *   2. activity 有 windowSoftInputMode="adjustResize"，HomeScreen 不再叠 .imePadding()；
 *   3. values/themes.xml 三个窗口色都定成浅色画布，且 windowLightStatusBar=true；
 *   4. values-night/themes.xml 三个窗口色等于 Theme.kt 里的 CanvasDark 字面量，
 *      windowLightStatusBar=false —— 两层颜色从同一处取值，不许各写各的然后漂移；
 *   5. APK 资源表里真有 style/Theme.BitBot（aapt 读回来，不是源码说了算）；
 *   6. 四条窗口用例真在结果里（写了不执行 = 假绿）。
 * 负向对照：同一把尺子过一遍坏样本（framework 主题 / 夜色写成浅色画布 / imePadding 回潮），
 * 确认它真的会红；坏样本只在内存里，不落到 res/ 免得把正在跑的构建搞脏。
 */
{
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(HOST, rel), "utf8");
    } catch {
      return "";
    }
  };
  const manifest = read("app/src/main/AndroidManifest.xml");
  const lightXml = read("app/src/main/res/values/themes.xml");
  const nightXml = read("app/src/main/res/values-night/themes.xml");
  const themeKt = read("app/src/main/java/com/bitbot/host/ui/Theme.kt");
  const homeKt = read("app/src/main/java/com/bitbot/host/ui/HomeScreen.kt");

  const canvasOf = (name) => {
    // Theme.kt 里写的是 Color(0xFF0C0D10) —— 前缀是小写 x，别按大写去找
    const m = themeKt.match(new RegExp(name + "\\s*=\\s*Color\\(0[xX]([0-9A-Fa-f]{8})\\)"));
    return m ? "#" + m[1].toUpperCase() : "";
  };
  const WIN_COLORS = ["android:windowBackground", "android:statusBarColor", "android:navigationBarColor"];
  const colorItem = (xml, attr) => {
    const m = xml.match(new RegExp('name="' + attr + '"[^>]*>(#[0-9A-Fa-f]{8})<'));
    return m ? m[1].toUpperCase() : "";
  };
  const boolItem = (xml, attr) => {
    const m = xml.match(new RegExp('name="' + attr + '"[^>]*>(true|false)<'));
    return m ? m[1] : "";
  };
  const usesCustomTheme = (m) => /android:theme="@style\/Theme\.BitBot"/.test(m);
  const stillFramework = (m) => /@android:style\/Theme\./.test(m);
  const imeDouble = (src) => /\n\s*\.imePadding\(\)/.test(src) || /import androidx\.compose\.foundation\.layout\.imePadding/.test(src);

  // 负向对照：尺子必须能抓到这三种回潮形态
  const badManifest = manifest.replace('android:theme="@style/Theme.BitBot"', 'android:theme="@android:style/Theme.Material.Light.NoActionBar"');
  const badNight = nightXml.replace(/(android:windowBackground">#)([0-9A-Fa-f]{8})</, "$1FFFFFFFF<");
  const badIme = homeKt + "\n  .imePadding()\n";
  const negOk =
    !usesCustomTheme(badManifest) &&
    stillFramework(badManifest) &&
    colorItem(badNight, "android:windowBackground") !== canvasOf("CanvasDark") &&
    imeDouble(badIme);
  if (!negOk) bad("AB-12 负向对照失败：尺子抓不到窗口层回潮", "");

  const canvasLight = canvasOf("CanvasLight");
  const canvasDark = canvasOf("CanvasDark");
  const problems = [];
  if (!manifest) problems.push("读不到 AndroidManifest.xml");
  if (!usesCustomTheme(manifest)) problems.push('manifest 没挂 @style/Theme.BitBot');
  if (stillFramework(manifest)) problems.push("manifest 还挂着 framework 主题（半屏深半屏浅的根）");
  if (!/android:windowSoftInputMode="adjustResize"/.test(manifest)) problems.push('activity 缺 windowSoftInputMode="adjustResize"');
  if (imeDouble(homeKt)) problems.push("HomeScreen 还叠着 .imePadding()：与 adjustResize 双重补偿，键盘弹起时输入框被顶出空白");
  if (!lightXml) problems.push("缺 app/src/main/res/values/themes.xml");
  if (!nightXml) problems.push("缺 app/src/main/res/values-night/themes.xml（深色下窗口层还是浅色）");
  for (const xml of [lightXml, nightXml]) {
    if (xml && !/<style name="Theme\.BitBot"/.test(xml)) problems.push("theme xml 里没有 <style name=\"Theme.BitBot\">");
  }
  for (const attr of WIN_COLORS) {
    const l = colorItem(lightXml, attr);
    const n = colorItem(nightXml, attr);
    if (l !== canvasLight) problems.push("values/ " + attr + " = " + (l || "缺") + " 应等于 CanvasLight " + canvasLight);
    if (n !== canvasDark) problems.push("values-night/ " + attr + " = " + (n || "缺") + " 应等于 CanvasDark " + canvasDark);
  }
  if (boolItem(lightXml, "android:windowLightStatusBar") !== "true") problems.push("浅色画布上 windowLightStatusBar 不是 true（状态栏图标看不见）");
  if (boolItem(nightXml, "android:windowLightStatusBar") !== "false") problems.push("深色画布上 windowLightStatusBar 不是 false");

  // APK 资源表里真有这个 style：源码写了没链进包，手机上照样是 framework 主题
  const resDump = spawnSync(AAPT, ["dump", "resources", apk], { encoding: "utf8" });
  const resOut = String(resDump.stdout || "");
  if (!/style\/Theme\.BitBot/.test(resOut)) problems.push("APK 资源表里找不到 style/Theme.BitBot");

  const winNames = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          winNames.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }
  const wantWindowCases = [
    /窗口底色必须是设计系统的画布/,
    /状态栏底色与画布同色/,
    /导航栏底色也与画布同色/,
    /浅色画布上状态栏图标必须是深色/,
  ];
  const missingWindow = wantWindowCases.filter((re) => !winNames.some((n) => re.test(n)));
  if (missingWindow.length) problems.push("窗口用例不在结果里: " + missingWindow.map(String).join(","));

  if (problems.length) bad("AB-12 窗口层主题没跟设计系统同色", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-12 窗口层落地：manifest 挂 Theme.BitBot + adjustResize（无双重补偿）+ 浅色/深色窗口色与 Theme.kt 画布一致 + APK 资源表有 style + 4 条窗口用例真跑（负向对照通过）",
    );
}

/* AB-13 内核回放在手机上必须说人话（且不许为了好看藏事实）。
 *
 * 这轮的来由：画布/顶栏/输入框重构完之后，手机上「看不懂」还剩一条真凶 ——
 * 能力面板九个动作打出去，`/v1/turn` 最后一条 assistant 消息是
 * `Host FFI results applied … - ok kind=… ```{绝对路径、BITBOT_* 变量名、pretend_*}``` `，
 * 旧代码把它原样贴进聊天。主流 AI app 不会把内核转储当回复读给用户。
 *
 * 修复前红（HostReplySummaryTest 12 条里 11 条红，实现换成当天 App 的真实行为后真跑）：
 *   [machines_list] 还在往聊天里贴代码围栏：Host FFI results applied (MoonBit kernel / ADR 0002):…
 *   unavailable 就是不可用：Host FFI results applied … - ok kind=device_permission cmd=`desk-1|camera|u…
 *   feed 还没接上、备案还是空的 —— 这两条残留必须看得见：Host FFI results applied … - ok kind=check_updates…
 *   展开必须还能看到内核原文：null
 *   认不得的 kind 必须原样给出来，不猜 expected:<[unknown]> but was:<[normal]>
 *   …（共 12 tests completed, 11 failed）
 *
 * 这条门盯四件事：
 *   1. ui/HostReply.kt 在，MainActivity 真调 HostReply.display（不是又一个没人接的模块）；
 *   2. 八个 fixture 是真抓的内核回包（每个都含 Host FFI results applied），不是手写的漂亮样例；
 *   3. 摘要用例 + 屏幕用例真在结果里；
 *   4. 「认不得的 kind 不许编摘要」这条测试在 —— 呈现层只能翻译能确认的，不能猜。
 * 负向对照：把 MainActivity 换成当天的旧路径（直接贴 assistantText），门必须判红。
 */
{
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(HOST, rel), "utf8");
    } catch {
      return "";
    }
  };
  const main = read("app/src/main/java/com/bitbot/host/MainActivity.kt");
  const hostReply = read("app/src/main/java/com/bitbot/host/ui/HostReply.kt");
  const fixtureDir = path.join(HOST, "app/src/test/resources/hostfix");
  const wantFixtures = [
    "machines_list",
    "llm_list_models",
    "device_tools_list",
    "routine_list",
    "routine_tick",
    "check_updates",
    "device_permission",
    "approval_card",
  ];
  const fixtureProblems = [];
  for (const k of wantFixtures) {
    const p = path.join(fixtureDir, k + ".json");
    if (!fs.existsSync(p)) {
      fixtureProblems.push("缺 fixture: " + k);
      continue;
    }
    const body = fs.readFileSync(p, "utf8");
    if (!body.includes("Host FFI results applied")) fixtureProblems.push("fixture 不是真内核回包: " + k);
    if (!new RegExp('kind=' + k).test(body)) fixtureProblems.push("fixture 里的 kind 对不上: " + k);
  }

  const rpNames = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          rpNames.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }
  const wantRpCases = [
    /九个能力回执没有一个还在贴原始倾倒/,
    /认不得的 kind 不许编摘要/,
    /原始回执仍然给得出来/,
    /屏幕上读得出人话 默认看不到内核原文/,
    /点一下看原始回执/,
    /相机这条不许在屏幕上说成已授权/,
  ];
  const missingRp = wantRpCases.filter((re) => !rpNames.some((n) => re.test(n)));

  const usesSummary = /HostReply\.display\(/.test(main) && hostReply.includes("object HostReply");
  // 负向对照：同一把尺子过一遍「当天真实的老路径」
  const oldPath = main.replace(/HostReply\.display\(/, "TurnBridge.legacyAssistant(");
  const negOk = !/HostReply\.display\(/.test(oldPath);
  if (!negOk) bad("AB-13 负向对照失败：尺子抓不到退回原样贴回落的写法", "");

  const problems = [];
  if (!hostReply) problems.push("缺 ui/HostReply.kt");
  if (!usesSummary) problems.push("MainActivity 没把回包交给 HostReply.display（还是在贴内核原文）");
  if (fixtureProblems.length) problems.push(fixtureProblems.join(", "));
  if (missingRp.length) problems.push("摘要/屏幕用例不在结果里: " + missingRp.map(String).join(","));
  if (problems.length) bad("AB-13 内核回执在手机上还没说人话", problems.slice(0, 5).join(" | "));
  else
    ok(
      "AB-13 回执呈现落地：HostReply.display 接在 MainActivity 上 + 8 个真抓 fixture 校验 + 6 条摘要/屏幕用例真跑（含「认不得的 kind 不许编摘要」，负向对照通过）",
    );
}

/* 只看真正承载对话的 MainActivity：扫码页 CaptureActivity 合法地自己锁方向，
   拿整份 manifest 一刀切会把 ZXing 的 configChanges 误判成主界面遮 recreate。 */
function mainActivityMasksConfig(mf) {
  const tag = mf.match(/<activity\b[^>]*android:name="(?:\.|com\.bitbot[\w.]*\.)MainActivity"[^>]*>/);
  return !!tag && /android:configChanges="[^"]*(?:orientation|screenSize)/.test(tag[0]);
}

/* AB-14 聊天记录得活过「转个身」和「重新打开」（且清得掉）。
 *
 * 来由：HomeShell 的 lines 是 remember { mutableStateListOf() } —— 组合一散就没。
 * 用户实际踩到的是：打一句话、屏幕一旋（或系统把后台杀掉重开），刚才那轮对话全没了，
 * 首屏回到空态。主流 AI app 没有把这个行为留给用户的。
 *
 * 修复前红（ChatThreadPersistenceTest 在 HEAD 产品代码上真跑，Robolectric 真渲染）：
 *   CP01 转屏后那句话还在屏幕上 -> 红：assertExists 找不到节点（屏幕上 0 个）
 *   CP02 转屏后两条都还在且首屏不是空态 -> 红：同一条消息节点找不到
 *   CP03 对话落在 filesDir 下的一个文件里 -> 红：filesDir 里 0 个条目，历史只在内存
 *   CP04 存下来的对话不含凭证 -> 红：连「有没有文件」都过不去，断不了任何内容
 *   CP05 清空对话后屏幕与盘都干净且转屏不回来 -> 红：菜单里根本没有「清空对话」这一行
 *
 * 这条门盯五件事：
 *   1. ChatHistoryStore 在，写的是 filesDir（不是外部存储 —— 聊天记录不该让别的 app 读到），
 *      而且有界；
 *   2. 两条消息都真的过落盘那一步：§8.29 之后用户那句写在 TurnCoordinator（回合不再属于
 *      某一屏），助手那句仍由 MainActivity 交回来 —— 两边都要盯，少一边就是「上屏与落盘分叉」；
 *   3. 「清空对话」在菜单里，而且真接到 clearChat（只加持久化不给出口 = 把这台机器上的
 *      聊天变成删不掉的东西）；
 *   4. 不许用 android:configChanges="orientation|…" 把 recreate 遮掉 —— 那是 display:none
 *      式的掩盖：转屏确实不重建了，进程被杀重开照样全没；
 *   5. 9 条用例（CP-01..05 真渲染 + HS-01..04 那一层的边界）真在结果里。
 * 负向对照：五个方向逐个摘（不读历史 / 用户那句只进内存 / 助手那句只进内存 /
 * 菜单那行没接出去 / 落盘那一步整个删掉），同一把尺子必须每个都抓到。
 */
{
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(HOST, rel), "utf8");
    } catch {
      return "";
    }
  };
  const store = read("app/src/main/java/com/bitbot/host/ChatHistoryStore.kt");
  const main = read("app/src/main/java/com/bitbot/host/MainActivity.kt");
  const coord = read("app/src/main/java/com/bitbot/host/TurnCoordinator.kt");
  const sheets = read("app/src/main/java/com/bitbot/host/ui/Sheets.kt");
  const manifest = read("app/src/main/AndroidManifest.xml");

  const names = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          names.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }
  const wantCases = [
    /CP01_转屏后那句话还在屏幕上/,
    /CP02_转屏后两条都还在且首屏不是空态/,
    /CP03_对话落在filesDir下的一个文件里/,
    /CP04_存下来的对话不含凭证/,
    /CP05_清空对话后屏幕与盘都干净且转屏不回来/,
    /HS01_存进去的按原顺序读得回来/,
    /HS02_只留最近这么多条/,
    /HS03_半截文件当没有历史而不是把首屏炸掉/,
    /HS04_写不进去就老实回false不许抛也不许说成功/,
  ];
  const missingCases = wantCases.filter((re) => !names.some((n) => re.test(n)));

  const historyProblems = (s, m, c, sh, mf, miss) => {
    const p = [];
    if (!s) p.push("缺 ChatHistoryStore.kt");
    if (!c) p.push("缺 TurnCoordinator.kt（用户那句现在由它落盘）");
    if (s && !/File\(appContext\.filesDir,/.test(s)) {
      p.push("对话没写在 filesDir 里（外部存储上的文件别的 app 也读得到）");
    }
    if (s && /getExternalFilesDir|EXTERNAL_STORAGE/.test(s)) p.push("对话写到了外部存储");
    if (s && !/maxLines/.test(s)) p.push("落盘没有上界（这台机器上的对话会被无限留着）");
    if (m && !/startupLines = runCatching \{ chatStore\.load\(\) \}/.test(m)) {
      p.push("没在 onCreate 读回历史（转屏仍会空态）");
    }
    if (m && !/addAll\(startupLines\)/.test(m)) p.push("onCreate 读回来的历史没喂进首屏（读了又丢掉）");
    if (c && !/appendLine\(ChatLine\("user", text\b/.test(c)) {
      p.push("用户那句没有过落盘（回合搬到进程级之后这句写在 TurnCoordinator 里）");
    }
    if (m && !/TurnCoordinator\.appendLine\(ChatLine\("assistant"/.test(m)) {
      p.push("助手那句没有过落盘（上屏与落盘会分叉）");
    }
    if (c && !/s\.save\(s\.load\(\) \+ line\)/.test(c)) p.push("落盘那一步被摘掉了（只改内存里的列表）");
    if (m && !/clearChat\(\)/.test(m)) p.push("clearChat 没接上（盘上的历史清不掉）");
    if (sh && !sh.includes("清空对话")) p.push("菜单里没有「清空对话」这一行");
    if (m && !/onClearChat\s*=/.test(m)) p.push("菜单那行没接到 clearChat");
    if (mainActivityMasksConfig(mf)) {
      p.push("manifest 用 configChanges 遮掉了 recreate（掩盖问题，不是解决）");
    }
    if (miss.length) p.push("用例不在结果里: " + miss.map(String).join(","));
    return p;
  };

  const problems = historyProblems(store, main, coord, sheets, manifest, missingCases);

  // 负向对照：五个方向各摘一刀，同一把尺子必须每个都抓到
  const muts = [
    [
      "1 onCreate 不读回历史",
      (s, m, c, sh, mf, miss) => historyProblems(s, m.replace('startupLines = runCatching { chatStore.load() }.getOrDefault(emptyList())', "/* 旧版：没有这一步 */"), c, sh, mf, miss),
    ],
    [
      "2 用户那句只进内存",
      (s, m, c, sh, mf, miss) => historyProblems(s, m, c.replace(/appendLine\(ChatLine\("user"/g, 'lines.add(ChatLine("user"'), sh, mf, miss),
    ],
    [
      "3 助手那句只进内存",
      (s, m, c, sh, mf, miss) => historyProblems(s, m.replace('TurnCoordinator.appendLine(ChatLine("assistant", assistant, shown.raw))', "lines.add(ChatLine(\"assistant\", assistant, shown.raw))"), c, sh, mf, miss),
    ],
    [
      "4 「清空对话」那行没接出去",
      (s, m, c, sh, mf, miss) => historyProblems(s, m.replace(/onClearChat\s*=\s*\{[^}]*\},?/g, ""), c, sh, mf, miss),
    ],
    [
      "5 落盘那一步整个删掉",
      (s, m, c, sh, mf, miss) => historyProblems(s, m, c.replace("s.save(s.load() + line)", "Unit"), sh, mf, miss),
    ],
    [
      "6 manifest 用 configChanges 遮 recreate",
      (s, m, c, sh, mf, miss) => historyProblems(s, m, c, sh, mf.replace("<activity", '<activity android:configChanges="orientation|screenSize"'), miss),
    ],
  ];
  const undetected = [];
  for (const [label, mutate] of muts) {
    const got = mutate(store, main, coord, sheets, manifest, missingCases);
    if (!got.length) undetected.push(label);
  }
  if (undetected.length) {
    bad("AB-14 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));
  }

  if (problems.length) bad("AB-14 聊天记录还没活过转屏/重开", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-14 对话落盘落地：filesDir 有界 JSON + onCreate 读回 + 用户那句（TurnCoordinator）与助手那句（MainActivity）都过落盘 + 「清空对话」接上 clearChat + manifest 没用 configChanges 遮 + 9 条用例真跑（六组负向对照全抓到）",
    );
}

/* AB-15 没发出去的那半稿也不许被转屏吃掉。
 *
 * 来由：AB-14 把对话历史接住了，剩下同一种病的另一半在输入框 —— `var input by remember {
 * mutableStateOf("") }`。这个 app 的场景就是用户在手机上写稿：打了三分钟的一段话，
 * 屏幕一旋全没了。
 *
 * 修复前红（ChatDraftPersistenceTest 在 HEAD 产品代码上真渲染，最终这版断言跑出来的原文）：
 *   DF01 AssertionError: 转个身，打了半篇的稿子从输入框里消失了（读到「」）
 *   DF02 AssertionError: filesDir 下找不到含这半稿的文件 —— 转屏靠的是实例复用，
 *        真机旋转（新建实例）照样丢（filesDir 条目数 0）
 *   3 tests completed, 2 failed
 *   （DF03 断的是本轮新加的「发送即清草稿」那条链，修复前没有草稿落盘，不参与红；
 *     它的牙齿在下面的负向对照 3。第一轮 DF01/DF03 用 assertTextEquals 写，输入框空时它会连
 *     placeholder 一起比，DF03 在未实现代码上「红」了 —— 原因不对，改成读 EditableText 后重测）
 *
 * 一条必须写明白的诚实边界：Robolectric 的 recreate() **复用同一个 Activity 实例**，
 * 所以「屏幕上的草稿是从盘上读的还是从实例字段留下的」这一跳，在语义树里分不出来 ——
 * 只把草稿挂在字段上，DF01 与 DF02 也可能绿（字段活着，而 DF02 只需要写盘发生过）。
 * 真机旋转是新建实例，那种写法照样丢。因此这一跳由本条门的源码锚点承担
 * （onCreate 必须真的调 loadDraft），并用下面的负向对照 1 证伪；真机旋转仍是残留。
 */
{
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(HOST, rel), "utf8");
    } catch {
      return "";
    }
  };
  const storeSrc = read("app/src/main/java/com/bitbot/host/ChatHistoryStore.kt");
  const mainSrc = read("app/src/main/java/com/bitbot/host/MainActivity.kt");

  const draftProblems = (store, main) => {
    const p = [];
    if (!store.includes("chat-draft.txt")) p.push("草稿没有单独的文件（跟历史混在一个文件里必然互相误伤）");
    if (!/File\(appContext\.filesDir, "chat-draft\.txt"\)/.test(store)) p.push("草稿不在 filesDir 里");
    if (/getExternalFilesDir/.test(store)) p.push("草稿写到外部存储");
    if (!store.includes("fun saveDraft")) p.push("store 没有 saveDraft");
    if (!store.includes("fun loadDraft")) p.push("store 没有 loadDraft");
    if (!store.includes("draftFile.delete()")) p.push("空草稿没有把文件清掉（留下零长度文件让读侧分情况）");
    if (!/chatStore\.loadDraft\(\)/.test(main)) p.push("onCreate 没从盘上读回草稿（只靠实例字段 = 真机旋转照样丢）");
    if (!/ON_PAUSE\) chatStore\.saveDraft\(draftNow\)/.test(main)) p.push("离开前台没存草稿（旋转/切后台/被回收前那一刻会丢）");
    if (!/draftNow = it/.test(main)) p.push("输入没同步到 draftNow（存的是旧值）");
    if (!/chatStore\.saveDraft\(""\)/.test(main)) p.push("发送后没立刻清草稿（已发出去的那句会当草稿摆回来，用户再按一次）");
    if (!/var input by remember \{ mutableStateOf\(draftNow\) \}/.test(main)) p.push("输入框初始值没接草稿");
    return p;
  };

  const problems = draftProblems(storeSrc, mainSrc);

  const names = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          names.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }
  const wantCases = [
    /DF01_转屏后输入框里还是那半稿/,
    /DF02_那半稿落在filesDir的文件里/,
    /DF03_发出去之后转屏输入框仍然是空的/,
  ];
  const missingCases = wantCases.filter((re) => !names.some((n) => re.test(n)));
  if (missingCases.length) problems.push("用例不在结果里: " + missingCases.map(String).join(","));

  // 负向对照：四个方向逐个摘，同一把尺子必须每个都抓到
  const muts = [
    ["1 去掉 onCreate 的 loadDraft", mainSrc.replace("draftNow = runCatching { chatStore.loadDraft() }.getOrDefault(\"\")", "")],
    ["2 去掉 ON_PAUSE 的存盘", mainSrc.replace("if (event == Lifecycle.Event.ON_PAUSE) chatStore.saveDraft(draftNow)", "")],
    ["3 去掉发送后的清草稿", mainSrc.replace("chatStore.saveDraft(\"\")", "")],
    ["4 草稿改放外部存储", storeSrc.replace('File(appContext.filesDir, "chat-draft.txt")', 'File(appContext.getExternalFilesDir(null), "chat-draft.txt")')],
  ];
  const undetected = [];
  for (const [label, mutated] of muts) {
    const isStore = label.startsWith("4");
    const got = draftProblems(isStore ? mutated : storeSrc, isStore ? mainSrc : mutated);
    if (!got.length) undetected.push(label);
  }
  if (undetected.length) bad("AB-15 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-15 没发出去的草稿还会被转屏吃掉", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-15 草稿落地：chat-draft.txt 在 filesDir（空即删文件）+ onCreate 读回 + ON_PAUSE 存 + 输入同步 + 发送即清，3 条用例真跑（四组负向对照全抓到；「读文件还是读字段」这一跳由源码锚点承担，真机旋转仍是残留）",
    );
}

/* AB-16 已经发出去的那一句，回信不许跟着上一屏一起死。
 *
 * 来由：AB-14/AB-15 修的都是「屏幕上已有的东西」，剩下最难看的一条在**回合还在路上**的时候：
 * 整段协程跑在 `rememberCoroutineScope()` 上，那是 composition 的 scope，转屏（recreate）
 * 取消组合就取消它 —— 请求已经发给桌面大脑了，回信却永远回不来；连「正在等」这个状态都
 * 跟着死了，发送键重新亮起，用户再按一次，对「发文 / 推群」这类有副作用的动作就是办两遍。
 *
 * 修复前红（TurnInFlightRecreationTest 在 HEAD 产品代码上真渲染 + 真 socket 假桌面，
 * 与终版同一份断言；下面是**摘句**，每条后面的取证串 `假桌面=…` / `屏幕=…` / `盘上=…`
 * 按位置省掉了，JUnit XML 原文逐字见 docs/design/desktop-target/report.md §8.29②）：
 *   转个身正在等回信这件事还得看得见：转个身之后屏幕上没有「正在想」（忙状态跟着上一屏死了）
 *   转个身之后那封回信仍然要上屏：假桌面 收到=1 已放信=是，屏幕上四个取证点只剩用户那句
 *   转个身之后那封回信还要留在盘上：盘上只有 [{"role":"user",…}] 那一条
 *   等回信的时候转个身再按发送不许把同一件事发两遍：假桌面收到 2 封（只该收到 1 封）
 *   消息留住了证据条也得不跟着丢：转个身之后回信要上屏这一条先红，证据条根本等不到
 *   5 tests completed, 5 failed（复测时只把 MainActivity 换成 HEAD 那一版，TurnCoordinator
 *   留在原地不调用 —— 连着它一起删，测试类编译不过，那种红不算产品行为的红）
 *
 * 三个门禁自己也要防的坑（都写进这条门了）：
 *   - 假桌面的请求体必须按**字节**读满：句子是中文时 Content-Length（字节）≠ 字符数，
 *     按字符读会把假桌面自己卡死，四条全红看起来像「产品没修好」。所以每条断言都带
 *     `server.describe()`，把「假桌面没放信」和「产品没接住」分开。
 *   - `compose.waitUntil` 用的是虚拟时钟，跨真 socket + 真文件这一跳它看不见（30s 不绿，
 *     当场 dump 两行都在）；等待换成墙钟轮询 + `compose.waitForIdle()` 才量得到。
 *   - 第一版「再按发送不许把同一件事发两遍」写的是 `发送键 assertIsNotEnabled`，在 HEAD 上是
 *     **绿的**（那个键还兼着「输入框空就关着」这条规则）；换成「数假桌面收到几封」才量到红。
 *     恒真断言宁可不写。
 *
 * 诚实边界：Robolectric 的 recreate() 复用同一个 Activity 实例，但这条门盯的是**协程归属**
 * —— HEAD 在同一个 JVM 里也会被取消，所以那五条红不是靠实例复用蒙出来的。真机旋转是
 * 新建实例，「回合归进程管、屏幕只是文件的一个视图」这条归属仍要在设备上验一次；
 * 进程被系统杀掉时没回完的回合就是没回完（本轮不假装能续上），投递证据条也只活在进程里。
 */
{
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(HOST, rel), "utf8");
    } catch {
      return "";
    }
  };
  const coord = read("app/src/main/java/com/bitbot/host/TurnCoordinator.kt");
  const main = read("app/src/main/java/com/bitbot/host/MainActivity.kt");
  const manifest = read("app/src/main/AndroidManifest.xml");

  const names = [];
  {
    const resDir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    try {
      for (const f of fs.readdirSync(resDir)) {
        if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
        for (const m of fs.readFileSync(path.join(resDir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
          names.push(m[1]);
        }
      }
    } catch {
      /* 下面按「不在结果里」判红 */
    }
  }
  const wantCases = [
    /转个身正在等回信这件事还得看得见/,
    /转个身之后那封回信仍然要上屏/,
    /转个身之后那封回信还要留在盘上/,
    /等回信的时候转个身再按发送不许把同一件事发两遍/,
    /消息留住了证据条也得不跟着丢/,
  ];
  const missingCases = wantCases.filter((re) => !names.some((n) => re.test(n)));

  const turnProblems = (c, m, mf, miss) => {
    const p = [];
    if (!c) p.push("缺 TurnCoordinator.kt（回合已经不归某一屏管了）");
    if (!/CoroutineScope\(SupervisorJob\(\) \+ Dispatchers\.Main\.immediate\)/.test(c)) {
      p.push("回合没有跑在进程级 scope 上（composition 一取消，回信就永远回不来）");
    }
    // 注释里引用旧写法是允许的（这一层的来由就得写在文件里），所以只剥掉注释再查代码。
    const coordCode = c.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/rememberCoroutineScope/.test(coordCode)) p.push("进程级那一层又去拿 composition 的 scope");
    if (!/inFlight\+\+/.test(c) || !/finally \{\s*inFlight--/.test(c)) {
      p.push("「还在等回信」不是由那一层管的（异常或提前返回就永久卡在等）");
    }
    if (!/save\(s\.load\(\) \+ line\)[\s\S]{0,120}revision\+\+/.test(c)) {
      p.push("落盘之后没有通知屏幕重读（屏幕与盘会分叉）");
    }
    if (m && !/TurnCoordinator\.bind\(this\)/.test(m)) p.push("onCreate 没把落盘那一层接上");
    if (m && !/TurnCoordinator\.submitTurn\(/.test(m)) p.push("发送还是走 composition 的 scope.launch");
    if (m && /var busy by remember \{ mutableStateOf\(false\) \}/.test(m)) {
      p.push("busy 又回到 composition 里（转屏后「正在等」消失，用户会再按一次）");
    }
    if (m && !/val busy = TurnCoordinator\.busy/.test(m)) p.push("屏幕读的忙状态不是进程级那一份");
    if (m && /var delivery by remember \{ mutableStateOf\(SendToUserSurface\.Summary\(\)\) \}/.test(m)) {
      p.push("证据条又回到 composition 里（消息留着、证据条没了是自相矛盾）");
    }
    if (m && !/val delivery = TurnCoordinator\.delivery/.test(m)) p.push("屏幕读的证据不是进程级那一份");
    if (m && !/LaunchedEffect\(revision\)/.test(m)) p.push("屏幕不再按版本号从文件重读");
    if (m && !/TurnCoordinator\.askPermissions\(/.test(m)) p.push("桌面要问的权限没有在回合里收下");
    if (m && !/takePendingPermissions\(\)/.test(m)) p.push("转屏回来没人补问权限（等于静默吞掉）");
    if (m && !/TurnCoordinator\.clearAll\(\)/.test(m)) p.push("「清空对话」没接到那一层（只清这一屏的列表）");
    if (mainActivityMasksConfig(mf)) {
      p.push("manifest 用 configChanges 遮掉了 recreate（掩盖问题，不是解决）");
    }
    if (miss.length) p.push("用例不在结果里: " + miss.map(String).join(","));
    return p;
  };

  const problems = turnProblems(coord, main, manifest, missingCases);

  // 负向对照：七个方向逐个摘，同一把尺子必须每个都抓到
  const muts = [
    [
      "1 回合换回 composition 的 scope",
      (c, m, mf, miss) =>
        turnProblems(c.replace("CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)", "rememberCoroutineScope()"), m, mf, miss),
    ],
    [
      "2 落盘后不通知屏幕重读",
      (c, m, mf, miss) => turnProblems(c.replace("    revision++", "    // 不通知"), m, mf, miss),
    ],
    [
      "3 busy 退回 composition",
      (c, m, mf, miss) => turnProblems(c, m.replace("val busy = TurnCoordinator.busy", "var busy by remember { mutableStateOf(false) }"), mf, miss),
    ],
    [
      "4 证据条退回 composition",
      (c, m, mf, miss) =>
        turnProblems(c, m.replace("val delivery = TurnCoordinator.delivery", "var delivery by remember { mutableStateOf(SendToUserSurface.Summary()) }"), mf, miss),
    ],
    [
      "5 屏幕不再按 revision 重读",
      (c, m, mf, miss) => turnProblems(c, m.replace("LaunchedEffect(revision)", "LaunchedEffect(Unit /* 只看一次 */)"), mf, miss),
    ],
    [
      "6 发送换回 scope.launch",
      (c, m, mf, miss) =>
        turnProblems(c, m.replace(/TurnCoordinator\.submitTurn\(/, "scope.launch {"), mf, miss),
    ],
    [
      "7 权限不补问（静默吞掉）",
      (c, m, mf, miss) => turnProblems(c, m.replace("val need = TurnCoordinator.takePendingPermissions()", "val need = emptyList<String>()"), mf, miss),
    ],
  ];
  const undetected = [];
  for (const [label, mutate] of muts) {
    const got = mutate(coord, main, manifest, missingCases);
    if (!got.length) undetected.push(label);
  }
  if (undetected.length) bad("AB-16 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-16 还在路上的回信仍然会被转屏吃掉", problems.slice(0, 8).join(" | "));
  else
    ok(
      "AB-16 回合不再归某一屏管：进程级 scope + inFlight/delivery 存在那一层 + 落盘后按 revision 重读 + 转屏回来补问权限 + 5 条用例真跑（七组负向对照全抓到；真机旋转与进程被杀仍是残留）",
    );
}

/* AB-17 A2-3 端上真会签名：金标文件在、DI/DT 那 16 条真跑、接线没断。
 *
 * 为什么这条要单独钉：DeviceIdentity 这个类写得再对，只要 TurnBridge / EventStreamClient /
 * DesktopPairing 少挂一处，真机上就是「配对成功、发消息一路 401」—— 而这正是最容易「测试还全绿」的走偏。
 * AB-17 不重做运行时证据（那是 DT 那 7 条 + WD-10/11 + 注入对照的事），它钉的是**这层东西还在仓里、还在跑**：
 *   · 金标文件在（端上删了它，DI-02 就失去跨语言基线）；
 *   · DI/DT 的用例名真的出现在结果里（删测试文件会让 AB-06 的 183 掉，但这里点名到条）；
 *   · 三处生产接线（回合签名、事件流签名、配对上行公钥）的源码锚点还在。
 * 带三组负向对照：尺子抓不到走偏就是摆设。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const TEST_DIR = "hosts/android/BitBotHost/app/src/test/java/com/bitbot/host";
  const read = (rel) => {
    try { return fs.readFileSync(path.join(REPO, rel), "utf8"); } catch { return ""; }
  };
  const identity = read(ANDROID + "/DeviceIdentity.kt");
  const golden = read(TEST_DIR + "/DeviceSignatureVectors.kt");
  const turn = read(ANDROID + "/TurnBridge.kt");
  const sse = read(ANDROID + "/EventStreamClient.kt");
  const pair = read(ANDROID + "/DesktopPairing.kt");

  // 用例名自己从结果 XML 里捞（AB-06/07 那个 names 是块内作用域，这里够不着；
  // 而且点名到条本来就该看**这一层**跑出来的东西，不是复用别处的清单）。
  const names = [];
  try {
    const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      const xml = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of xml.matchAll(/<testcase\s+name="([^"]+)"/g)) names.push(m[1]);
    }
  } catch {
    /* 上面 AB-06 已经因为结果目录不在报过了，这里不重复报 */
  }

  // 结果里必须出现的用例（点名到条，不只看总数）
  const wantNames = [
    /DI-01/, /DI-02/, /DI-03/, /DI-04/, /DI-07/, /DI-08/,
    /DT-01/, /DT-02b?/, /DT-03/, /DT-04b?/, /DT-05/,
  ];

  /** 尺子本身：喂进（可能被改坏的）源码与结果里的用例名，返回这一版有什么问题。 */
  const measure = (src) => {
    const got = [];
    const missing = wantNames.filter((re) => !src.names.some((n) => re.test(n)));
    if (!src.identity.includes("fun requestHeaders(")) got.push("DeviceIdentity.requestHeaders 没了（端上没人签了）");
    if (!src.identity.includes("signingPayload")) got.push("端上没有 signingPayload 了（跨语言约定失锚）");
    if (!src.golden.includes("SEED_HEX") || !src.golden.includes("signatureBase64"))
      got.push("金标文件不完整（DI-02 没有可比对的基线）");
    if (!src.turn.includes("DeviceIdentity.requestHeaders(")) got.push("回合不再尝试签名（POST 这条路断了）");
    if (!src.turn.includes("DeviceIdentity.applyHeaders(")) got.push("回合签了但不挂头（真机必 401）");
    if (!src.sse.includes("DeviceIdentity.requestHeaders(")) got.push("事件流不再尝试签名（GET 这条路断了）");
    if (!src.pair.includes("device_public_key")) got.push("配对不再上行公钥（登记这一步永远做不成）");
    if (missing.length) got.push("用例不在结果里：" + missing.map(String).join(", "));
    return got;
  };

  const base = { identity, golden, turn, sse, pair, names };
  const problems = measure(base);

  // 负向对照：每一处锚点单独拿掉，尺子必须抓到。抓不到 = 那条断言是装饰。
  const muts = [
    ["1 回合不签", (s) => ({ ...s, turn: s.turn.replace("DeviceIdentity.requestHeaders(", "// (injected) 不签了") })],
    ["2 签了不挂头", (s) => ({ ...s, turn: s.turn.replace("DeviceIdentity.applyHeaders(", "// (injected) 不挂头") })],
    ["3 事件流不签", (s) => ({ ...s, sse: s.sse.replace("DeviceIdentity.requestHeaders(", "// (injected) 不签了") })],
    ["4 配对不上行公钥", (s) => ({ ...s, pair: s.pair.replace(/device_public_key/g, "public_key") })],
    // 「测试文件被删」这类走偏必须也抓到 —— 否则 AB-17 就只剩源码锚点这一条腿。
    ["5 用例名不在结果里", (s) => ({ ...s, names: s.names.filter((n) => !/^DI-02/.test(n)) })],
  ];
  const undetected = muts.filter(([label, mutate]) => mutate(base) === base || !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-17 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-17 端上设备签名这一层没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-17 A2-3 端上真会签名：金标在、DI/DT 11 条点名用例真跑、三处生产接线（回合 / 事件流 / 配对上行公钥）锚点在（五组负向对照全抓到；无 KVM ⇒ 真机仍属残留）",
    );
}

/* AB-18 A3-5 手机侧中转传输层接齐（补 R-A3-3a 的端上一半）。
 *
 * 为什么必须有这一条：中继服务端 A3-1/A3-2 早已交付并有门禁（G-80 内容不可见 / G-81 连接策略），
 * 但手机侧**一直没有客户端** —— `scanForDesktops` 只扫同 /24、`redeemCode` 只 POST 局域网地址。
 * 于是「离开同一个 Wi-Fi 就连不上」是产品缺口，不是用户设置错，而且**局域网下永远复现不出来**。
 *
 * AB-18 钉三层，缺一层跨网就是坏的：
 *   1. 线协议与 relay 逐字对齐（三行命令 + 三种拒绝），对不上就是「握手成功但一个字都发不出去」；
 *   2. 隧道上真能跑 HTTP（请求行/头/体、Content-Length 与 chunked 两种回包）；
 *   3. 生产接线没断：TurnBridge 里直连失败**才**回落中转（中转是退路，不是并行候选）。
 * RT-01..RT-10 真跑且 0 失败；五组负向对照逐个摘都要被抓到 —— 抓不到就是摆设。
 *
 * 诚实边界：事件流（GET /v1/events 的 SSE 长连接）走隧道是 A3-6，本片没做；
 * 所以跨网时进度会按 EventStreamClient 既有的「诚实回退」退回整轮模式，不假装有实时进度。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      return "";
    }
  };
  const relaySrc = read(ANDROID + "/RelayTunnel.kt");
  const httpSrc = read(ANDROID + "/TunnelHttp.kt");
  const strategySrc = read(ANDROID + "/ConnectionStrategy.kt");
  const turnSrc = read(ANDROID + "/TurnBridge.kt");
  // A3-18 之后「开隧道」这个动作搬进了 RelayTunnelPool，TurnBridge 里不再有 `RelayTunnel.open(`。
  // 所以这条判据要认两条路：直接开，或者从池里借（池内部开）。
  const poolSrc = read(ANDROID + "/RelayTunnelPool.kt");

  const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
  const names = [];
  let rtFailures = 0;
  let rtFound = false;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      const xml = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of xml.matchAll(/<testcase\s+name="([^"]+)"/g)) names.push(m[1]);
      if (f.includes("RelayTransportTest")) {
        rtFound = true;
        const suite = xml.match(/<testsuite[^>]*>/);
        if (suite) {
          rtFailures += Number((suite[0].match(/failures="(\d+)"/) || [])[1] || 0);
          rtFailures += Number((suite[0].match(/errors="(\d+)"/) || [])[1] || 0);
        }
      }
    }
  } catch {
    /* 结果目录不在这件事 AB-06 已经报过，这里不重复报 */
  }

  const wantRt = [
    /RT-01/, /RT-02/, /RT-03/, /RT-04/, /RT-05/,
    /RT-06/, /RT-07/, /RT-08/, /RT-09/, /RT-10/,
  ];

  /** 尺子：喂进（可能被改坏的）源码与用例名，返回这一版有什么问题。 */
  const measure = (src) => {
    const got = [];
    if (!rtFound) got.push("RelayTransportTest 的结果文件不在（用例没编译进去）");
    if (rtFailures > 0) got.push("RT 用例有 " + rtFailures + " 条失败（中转这条路没真通）");
    const missing = wantRt.filter((re) => !src.names.some((n) => re.test(n)));
    if (missing.length) got.push("RT 用例不在结果里：" + missing.map(String).join(", "));
    // 锚点必须卡在**代码字面量**上：`includes("CONNECT ")` 会被 KDoc 里
    // 「→ CONNECT <boxId>」那行注释撑绿，负向对照就抓不到「代码里不发 CONNECT」——
    // 这把尺子第一版正是栽在这里（CI 41653386901 的 AB-18 负向对照真红过）。
    if (!src.relaySrc.includes('"CONNECT " +')) got.push("RelayTunnel 不再发 CONNECT（永远拿不到隧道）");
    if (!src.relaySrc.includes('startsWith("TUNNEL ")')) got.push("RelayTunnel 不再认 TUNNEL 应答（握手必然判错）");
    if (!src.httpSrc.includes("transfer-encoding"))
      got.push("TunnelHttp 不再看 Transfer-Encoding（chunked 回包会读成空）");
    if (!src.httpSrc.includes("content-length"))
      got.push("TunnelHttp 不再看 Content-Length（定长回包会读成空）");
    if (!src.turnSrc.includes("relayConfig()")) got.push("TurnBridge 不再读中转配置（回落这条路是空的）");
    // 只钉字面量 `RelayTunnel.open(` 是钉形状（RS-09 的老坑）：A3-18 把它挪进池子后这里会假红。
    // 改钉**这件事**：回合要么直接开、要么借池子而池子会开。
    const opensTunnel =
      src.turnSrc.includes("RelayTunnel.open(") ||
      (src.turnSrc.includes("RelayTunnelPool.borrow(") && src.poolSrc.includes("RelayTunnel.open("));
    if (!opensTunnel) got.push("TurnBridge 不再开隧道（跨网永远走不通）");
    if (!src.turnSrc.includes("TunnelHttp.post(")) got.push("TurnBridge 开了隧道却没在上面发请求");
    if (!src.strategySrc.includes("Mode.RELAY")) got.push("ConnectionStrategy 里没有中转态（界面没法显示「中转」）");
    return got;
  };

  const base = { relaySrc, httpSrc, strategySrc, turnSrc, poolSrc, names };
  const problems = measure(base);

  // 负向对照：每一处锚点单独拿掉，尺子必须抓到。
  const muts = [
    ["1 不发 CONNECT", (s) => ({ ...s, relaySrc: s.relaySrc.replace('"CONNECT " +', '"CONNECTX " +') })],
    ["2 不认 TUNNEL", (s) => ({ ...s, relaySrc: s.relaySrc.replace('startsWith("TUNNEL ")', 'startsWith("TUNNELX ")') })],
    ["3 不读 chunked", (s) => ({ ...s, httpSrc: s.httpSrc.replace(/transfer-encoding/g, "x-te") })],
    [
      "4 不回落中转",
      (s) => ({
        ...s,
        // 两条路都要摘：只摘一条的话另一条会让门继续绿（正是这次要防的「走偏抓不到」）。
        turnSrc: s.turnSrc.replace(/RelayTunnel\.open\(/g, "// (injected)").replace(/RelayTunnelPool\.borrow\(/g, "// (injected)"),
        poolSrc: s.poolSrc.replace(/RelayTunnel\.open\(/g, "// (injected)"),
      }),
    ],
    ["5 用例不在结果里", (s) => ({ ...s, names: s.names.filter((n) => !/^RT-04/.test(n)) })],
  ];
  const undetected = muts.filter(([, mutate]) => !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-18 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-18 手机侧中转这条路没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-18 A3-5 手机侧中转传输层接齐：线协议三行与 relay 逐字对齐（含 DENY/NOBOX/BADCMD 各自说人话）、隧道上 HTTP 定长与 chunked 都读对、TurnBridge 直连失败才回落中转，RT-01..RT-10 十条真跑 0 失败（五组负向对照全抓到；SSE 走隧道属 A3-6，跨网进度仍走诚实回退）",
    );
}

/* AB-19 A3-6 跨网参数这条路接通：桌面下发 → 手机解析 → 落 prefs → 界面显示。
 *
 * 为什么单独一条：A3-5 把手机侧传输层做出来了，但**参数没有来源**（没有界面、回执也不下发），
 * 用户侧仍然是零。A3-6 接通的是这条路：桌面在 `redeem` 成功回执里给四栏（PH-01..PH-05 管这一半），
 * 手机解析（RT-11..RT-13）、配对成功即落 prefs、回合成功后记下**真实走过的那条路**并由状态条显示
 * （TS-01..TS-03 管文案）。
 *
 * AB-19 钉的是「这四段还在、还连着」；行为本身由 RT/TS 那六条用例与 PH 那五条断言承担。
 * 五组负向对照逐个摘都要被抓到 —— 抓不到就是装饰。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      return "";
    }
  };
  const pairSrc = read(ANDROID + "/DesktopPairing.kt");
  const turnSrc = read(ANDROID + "/TurnBridge.kt");
  const statusSrc = read(ANDROID + "/TransportStatus.kt");
  const compSrc = read(ANDROID + "/ui/Components.kt");
  const actSrc = read(ANDROID + "/MainActivity.kt");

  const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
  const names = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
        names.push(m[1]);
      }
    }
  } catch {
    /* 结果目录不在时 AB-06 已报 */
  }

  const wantNames = [/RT-11/, /RT-12/, /RT-13/, /TS-01/, /TS-02/, /TS-03/];

  const measure = (src) => {
    const got = [];
    const missing = wantNames.filter((re) => !src.names.some((n) => re.test(n)));
    if (missing.length) got.push("用例不在结果里：" + missing.map(String).join(", "));
    if (!src.pairSrc.includes("RelayTunnel.parseRelayHandoff(")) got.push("配对回执不再解析中转四栏（参数永远到不了手机）");
    if (!src.pairSrc.includes("TurnBridge.setRelayConfig(")) got.push("解析到了却不落 prefs（下次跨网还是没参数）");
    if (!src.statusSrc.includes("fun labelOrNull(")) got.push("TransportStatus 不再给界面文案（状态条只能显示地址）");
    if (!src.turnSrc.includes("TransportStatus.record(")) got.push("回合不再记录真实走过的那条路（界面会显示上一次的）");
    if (!src.compSrc.includes("transportLabel")) got.push("状态条不再接连接方式（AC-T4-5 的「显示直连」没人做）");
    if (!src.actSrc.includes("TransportStatus.labelOrNull(")) got.push("MainActivity 没把连接方式传下去（组件加了也没人喂）");
    return got;
  };

  const base = { pairSrc, turnSrc, statusSrc, compSrc, actSrc, names };
  const problems = measure(base);

  const muts = [
    ["1 不解析四栏", (s) => ({ ...s, pairSrc: s.pairSrc.replace("RelayTunnel.parseRelayHandoff(", "// (injected) 不解析") })],
    // 注意用 /g：调用点有两处（给四栏 / 清空），只替换第一处的话锚点还在，尺子抓不到。
    ["2 不落 prefs", (s) => ({ ...s, pairSrc: s.pairSrc.replace(/TurnBridge\.setRelayConfig\(/g, "// (injected) 不落盘") })],
    // 同上：DIRECT / RELAY / NONE 三处都记，必须 /g 才算真摘掉。
    ["3 不记录实际路径", (s) => ({ ...s, turnSrc: s.turnSrc.replace(/TransportStatus\.record\(/g, "// (injected) 不记") })],
    ["4 状态条不接文案", (s) => ({ ...s, compSrc: s.compSrc.replace(/transportLabel/g, "hostLabelOnly") })],
    ["5 用例不在结果里", (s) => ({ ...s, names: s.names.filter((n) => !/^TS-02/.test(n)) })],
  ];
  const undetected = muts.filter(([, mutate]) => !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-19 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-19 跨网参数这条路没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-19 A3-6 跨网参数接通：回执四栏被解析（RT-11..13）、配对成功即落 prefs、回合后记真实路径（直连/中转 · Nms，TS-01..03）、状态条优先显示它（五组负向对照全抓到；Compose 渲染这一跳只有源码锚点，没跑渲染用例）",
    );
}

/* AB-20 A3-17 / R-A3-6c：**探活与凭证是两个维度**，外加真机统计。
 *
 * 为什么单独一条：用户报的「连不上」在上一版界面里只有两种显示 ——
 * 「已配对」（历史事实）和一片沉默。于是三种完全不同的现场长得一模一样：
 *   ① 桌面关了机；② 桌面在线但手机不在同一网络；③ 桌面在线、网络也对，但凭证被拒。
 * 三者要做的事完全不同（开机 / 换网 / 重新配对），分不清就只能瞎试。
 *
 * AB-20 钉的：
 *  - 探活结论与凭证结论**分开存**（LS-04/05：401 证明桌面在线，不是掉线）；
 *  - 探活是**回到前台时**跑的，不是定时轮询（手机上后台轮询纯耗电）；
 *  - 文案真的接到了状态条（写了 LinkStatus 但界面不读 ＝ 用户看不到）；
 *  - 统计**带分母**：一次没试过就说「还没有样本」，绝不允许只记成功凑出 100%。
 *
 * 六组负向对照逐个摘都要被抓到 —— 抓不到就是装饰。
 * 诚实边界：Compose 渲染这一跳只有源码锚点与 LS/TC 用例，没有像素级渲染用例。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      return "";
    }
  };
  const linkSrc = read(ANDROID + "/LinkStatus.kt");
  const probeSrc = read(ANDROID + "/LinkProbe.kt");
  const statsSrc = read(ANDROID + "/ConnectionStats.kt");
  const turnSrc = read(ANDROID + "/TurnBridge.kt");
  const actSrc = read(ANDROID + "/MainActivity.kt");
  const compSrc = read(ANDROID + "/ui/Components.kt");
  const homeSrc = read(ANDROID + "/ui/HomeScreen.kt");
  const sheetsSrc = read(ANDROID + "/ui/Sheets.kt");

  const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
  const names = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
        names.push(m[1]);
      }
    }
  } catch {
    /* 结果目录不在时 AB-06 已报 */
  }

  const want = [
    /LS-01/, /LS-02/, /LS-03/, /LS-04/, /LS-05/, /LS-06/, /LS-07/, /LS-08/, /LS-09/, /LS-10/, /LS-11/,
    /TC-01/, /TC-02/, /TC-03/, /TC-04/,
  ];

  const measure = (src) => {
    const got = [];
    const missing = want.filter((re) => !src.names.some((n) => re.test(n)));
    if (missing.length) got.push("用例不在结果里：" + missing.map(String).join(", "));
    // 探活与凭证必须是两个结论：合成一个字段，401 就必然被写成「掉线」。
    if (!src.linkSrc.includes("enum class Presence")) got.push("LinkStatus 没有「在线/离线」这个维度");
    if (!src.linkSrc.includes("enum class Auth")) got.push("LinkStatus 没有「凭证认不认」这个维度（两件事被合成了一个）");
    if (!/STALE_AFTER_MS\s*[:=]/.test(src.linkSrc)) got.push("探活结论不会过期（「已配对」这种历史事实会被当成现在）");
    if (!src.probeSrc.includes("healthz")) got.push("LinkProbe 不打 /healthz（探的不是活）");
    if (!/fun probe\(/.test(src.probeSrc)) got.push("LinkProbe 没有可注入的 probe（门禁与单测没法替身）");
    // 探活必须由「回到前台」驱动，不是定时器。
    if (!src.actSrc.includes("linkEpoch++")) got.push("MainActivity 没有在回到前台时重新探活（「已配对」会被当成现在）");
    if (!src.actSrc.includes("LinkProbe.probe(")) got.push("MainActivity 定义了探活却没人跑（界面永远是 UNKNOWN）");
    // 文案真的接到状态条上。
    if (!src.compSrc.includes("linkLabel")) got.push("状态条不显示探活结论（分不清「关机」与「凭证被拒」）");
    if (!src.homeSrc.includes("linkLabel")) got.push("HomeScreen 没把探活结论传下去");
    if (!src.actSrc.includes("LinkStatus.label(")) got.push("MainActivity 没把结论交给界面");
    // 401/403 要记「凭证被拒」，且**不进失败率**。
    if (!src.turnSrc.includes("LinkStatus.authRejected(")) got.push("回合 401 时不改凭证结论（界面还会说「一切正常」）");
    if (!src.turnSrc.includes("ConnectionStats.recordAuthRejected()")) got.push("凭证被拒没有单独计数（会被混进失败率）");
    // 统计必须有「失败也记」的那一半，否则成功率恒为 100%。
    if (!/ConnectionStats\.recordDirect\(false/.test(src.turnSrc)) got.push("直连失败不记账（成功率永远 100%）");
    if (!/ConnectionStats\.recordRelay\(false/.test(src.turnSrc)) got.push("中转失败不记账（成功率永远 100%）");
    if (!src.statsSrc.includes("还没有连接样本")) got.push("0 样本时不说话（会显示一个凭空的成功率）");
    // 统计真的出现在界面上，否则用户与我们都读不到。
    if (!src.sheetsSrc.includes("statsLine")) got.push("凭证面板不显示统计（记了没人看）");
    if (!src.actSrc.includes("ConnectionStats.describe()")) got.push("MainActivity 没把统计传给面板");
    if (!src.actSrc.includes("ConnectionStats.load()")) got.push("重启后统计会清零（load 没接）");
    return got;
  };

  const base = { linkSrc, probeSrc, statsSrc, turnSrc, actSrc, compSrc, homeSrc, sheetsSrc, names };
  const problems = measure(base);

  const muts = [
    // 注意：上一版写成 `enum class Auth` → `enum class AuthRemoved`，而判据是 includes("enum class Auth")，
    // 改完**仍然命中**，于是对照恒绿。名字要整段换掉，判据才可能翻红。
    ["1 摘掉凭证那个维度", (s) => ({ ...s, linkSrc: s.linkSrc.replace("enum class Auth", "enum class CredMode") })],
    ["2 不再重新探活", (s) => ({ ...s, actSrc: s.actSrc.replace(/linkEpoch\+\+/g, "linkEpochUnused()") })],
    ["3 状态条不接结论", (s) => ({ ...s, compSrc: s.compSrc.replace(/linkLabel/g, "hostLabelOnly") })],
    ["4 401 不改凭证结论", (s) => ({ ...s, turnSrc: s.turnSrc.replace(/LinkStatus\.authRejected\(/g, "// (injected) 不改") })],
    [
      "5 失败也记成成功",
      (s) => ({
        ...s,
        turnSrc: s.turnSrc
          .replace(/ConnectionStats\.recordDirect\(false, /g, "ConnectionStats.recordDirect(true, ")
          .replace(/ConnectionStats\.recordRelay\(false, /g, "ConnectionStats.recordRelay(true, "),
      }),
    ],
    ["6 面板不显示统计", (s) => ({ ...s, sheetsSrc: s.sheetsSrc.replace(/statsLine/g, "unusedStatsLine") })],
  ];
  const undetected = muts.filter(([, mutate]) => !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-20 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-20 探活/凭证/统计没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-20 A3-17 探活与凭证分开：Presence/Auth 两个维度、结论会过期、回到前台才探、401 记「在线但被拒」、状态条显示结论；R-A3-6c 统计带分母（失败也记、0 样本说「还没有样本」）并显示在凭证面板（六组负向对照全抓到；像素级渲染仍属真机残留）",
    );
}

/* AB-21 R-A3-5b / R-A3-6b / A3-18：跨网这条路上三处「后端已通、端上没接」。
 *
 * 为什么三条合成一条：它们的失败形态是同一个 —— 功能「在」但用户感觉不到：
 *  · R-A3-5b 进度帧不走隧道 ⇒ 跨网时整轮没有进度，看着像卡死；
 *  · R-A3-6b 每回合重开隧道 ⇒ 建立成本全摊在「发出去」那一下，连发三条付三次；
 *  · A3-18 没有跨网配对串 ⇒ 手机必须先回同一个 Wi-Fi 配一次才拿到中转四栏（R-A3-6a 的死结）。
 *
 * AB-21 钉七件事：SSE 真在隧道上、chunked 惰性解码、池子真被借/还/废、配置变整池作废、
 * 配对串在手机上真被解析并真的走隧道 redeem、且串里没有桌面那把 box token。
 * 六组负向对照逐个摘都要被抓到。
 * 诚实边界：没有真 relay + 真蜂窝样本，「粘过去能用」仍属 R-A3-6a 残留。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      return "";
    }
  };
  const httpSrc = read(ANDROID + "/TunnelHttp.kt");
  const poolSrc = read(ANDROID + "/RelayTunnelPool.kt");
  const sseSrc = read(ANDROID + "/EventStreamClient.kt");
  const turnSrc = read(ANDROID + "/TurnBridge.kt");
  const bootSrc = read(ANDROID + "/RelayBootstrap.kt");
  const pairSrc = read(ANDROID + "/DesktopPairing.kt");
  const actSrc = read(ANDROID + "/MainActivity.kt");
  const sheetsSrc = read(ANDROID + "/ui/Sheets.kt");
  /**
   * 剥掉注释再判。理由和解不掉的那一课（AE-06）：RelayBootstrap 的 KDoc 里有一句
   * 「只带 client_token，绝不带 box_token」—— 直接对源码跑 `/box_token/` 会命中这句注释，
   * 于是「手机端出现了 box token」这条判据**被自己的说明文字撑绿**，负向对照也抓不到。
   * 过时的一句注释同样能把真 bug 撑绿，所以这里统一剥注释，而不是给它加例外。
   */
  const stripComments = (t) =>
    t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

  const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
  const names = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/<testcase\s+name="([^"]+)"/g)) {
        names.push(m[1]);
      }
    }
  } catch {
    /* 结果目录不在时 AB-06 已报 */
  }

  const want = [
    /TP-01/, /TP-02/, /TP-03/, /TP-04/, /TP-05/, /TP-06/,
    /SX-01/, /SX-02/, /SX-03/,
    /RB-01/, /RB-02/, /RB-03/, /RB-04/, /RB-05/, /RB-06/,
  ];

  const measure = (src) => {
    const got = [];
    const missing = want.filter((re) => !src.names.some((n) => re.test(n)));
    if (missing.length) got.push("用例不在结果里：" + missing.map(String).join(", "));
    // R-A3-5b：SSE 必须真的有一条「走隧道」的路径。
    if (!src.httpSrc.includes("fun openEventStream(")) got.push("TunnelHttp 没有 openEventStream（跨网拿不到帧）");
    if (!src.httpSrc.includes("ChunkedInputStream")) got.push("TunnelHttp 不认识 chunked（SSE 回包读成空）");
    if (!src.sseSrc.includes("readViaRelay")) got.push("EventStreamClient 没有走隧道那条路径");
    if (!/relayTunnel/.test(src.sseSrc)) got.push("EventStreamClient 不持有隧道（开了也没人用）");
    // R-A3-6b：借/还/废三处都要在 —— 只借不还等于每回合都在中继上攒连接。
    if (!src.turnSrc.includes("RelayTunnelPool.borrow(")) got.push("回合不借池子里的隧道（每回合重开）");
    if (!src.turnSrc.includes("RelayTunnelPool.release(")) got.push("用完不还（中继上会攒连接）");
    if (!src.turnSrc.includes("RelayTunnelPool.invalidate(")) got.push("坏隧道不废弃（下一回合会再撞一次）");
    if (!src.poolSrc.includes("StaleTunnelException")) got.push("池子没把「隧道过期」与「网络抖动」分开");
    if (!/fingerprint/.test(src.poolSrc)) got.push("配置变了不整池作废（改了地址还连老地方）");
    // A3-18：配对串要真被用上，不是只定义了一个 parser。
    if (!src.bootSrc.includes('"bitbot-relay://v1"')) got.push("配对串的协议前缀不见了（两端对不上）");
    if (!src.sheetsSrc.includes("bootstrapInput")) got.push("配对面板没有粘配对串的入口");
    if (!src.actSrc.includes("RelayBootstrap.parse(")) got.push("MainActivity 没解析配对串");
    if (!src.actSrc.includes("completePairingViaRelay(")) got.push("解析了却不走跨网配对（还是得回同网）");
    if (!/fun redeemCodeViaRelay\(/.test(src.pairSrc)) got.push("DesktopPairing 没有跨网 redeem");
    // 手机端绝不接受 box token：串里只有 client token，桌面那把不出门。
    // 判之前先剥注释 —— 这条注释本身写着「绝不带 box_token」，不剥就是自己把自己撑绿。
    if (/box_token|boxToken/.test(stripComments(src.bootSrc))) got.push("手机端配对串里出现了 box token（等于把「冒充桌面」交出去）");
    return got;
  };

  const base = { httpSrc, poolSrc, sseSrc, turnSrc, bootSrc, pairSrc, actSrc, sheetsSrc, names };
  const problems = measure(base);

  const muts = [
    ["1 SSE 不走隧道", (s) => ({ ...s, sseSrc: s.sseSrc.replace(/readViaRelay/g, "readViaDirectOnly") })],
    ["2 回合不借池子", (s) => ({ ...s, turnSrc: s.turnSrc.replace(/RelayTunnelPool\.borrow\(/g, "RelayTunnelPool.openDirect(") })],
    ["3 用完不还", (s) => ({ ...s, turnSrc: s.turnSrc.replace(/RelayTunnelPool\.release\(/g, "RelayTunnelPool.keepForever(") })],
    ["4 配置变了不作废", (s) => ({ ...s, poolSrc: s.poolSrc.replace(/fingerprint/g, "fpDisabled") })],
    ["5 配对串不解析", (s) => ({ ...s, actSrc: s.actSrc.replace(/RelayBootstrap\.parse\(/g, "RelayBootstrap.ignore(") })],
    ["6 解析了不走隧道", (s) => ({ ...s, actSrc: s.actSrc.replace(/completePairingViaRelay\(/g, "completePairingLanOnly(") })],
  ];
  const undetected = muts.filter(([, mutate]) => !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-21 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  const poolFailures = (() => {
    try {
      const p = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
      for (const f of fs.readdirSync(p)) {
        if (!f.includes("RelayResilienceTest")) continue;
        const xml = fs.readFileSync(path.join(p, f), "utf8");
        const suite = xml.match(/<testsuite[^>]*>/);
        if (!suite) continue;
        const fail = Number((suite[0].match(/failures="(\d+)"/) || [])[1] || 0);
        const err = Number((suite[0].match(/errors="(\d+)"/) || [])[1] || 0);
        if (fail + err > 0) return fail + err;
      }
    } catch {
      /* 结果目录不在时 AB-06 已报 */
    }
    return 0;
  })();
  if (poolFailures > 0) bad("AB-21 隧道池/统计用例有 " + poolFailures + " 条失败（池子真行为不对）");

  if (problems.length) bad("AB-21 跨网三处没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-21 跨网补齐：SSE 真走隧道且 chunked 惰性解码（SX-01..03）、隧道借/还/废与配置指纹作废（TP-01..06）、配对串在手机上被解析并走隧道 redeem（RB-01..06），且串里只有 client token（六组负向对照全抓到；真蜂窝零样本仍属 R-A3-6a 残留）",
    );
}

/* AB-22 R-A3-5b 残留：**事件流那条隧道断线重连时会漏，一条都没关**。
 *
 * 现场：手机在蜂窝网下看进度，流断了 → 重试循环 sleep 后重连（1s/2s/4s/8s/10s…）
 * → 每次 `RelayTunnel.open` 一条新的，而旧的那条只是被字段覆盖，既没还池（它本来
 * 就不还池）也没关。中继上于是躺着一条永远不会有数据的连接，**每重连一次多一条**。
 *
 * 为什么以前所有门都绿：这条路径只在「走了中转 + 流断了」时触发；本机门禁里事件流
 * 要么走直连、要么一次跑完不断线。**只有把「重连 N 次」显式造出来才看得见。**
 *
 * AB-22 钉三件事：
 *  1. 归属原语存在且真的是 try/finally 关（`Tunnel.withOwnership`）；
 *  2. `readViaRelay` 的读流**在**原语的花括号作用域内（按配平算，不是看有没有这个词）；
 *  3. RL-01..RL-05 真在 JVM 结果里且 0 失败；其中 RL-01 是**反真空**：
 *     同一场景用旧写法跑必须漏，否则「都关掉了」可能只是因为压根没开。
 * 四组负向对照逐个摘都要被抓到。
 * 诚实边界：本门不跑真 relay，也不跑真蜂窝；「中继侧连接数真的不涨」仍属 R-A3-8a 残留。 */
{
  const ANDROID = "hosts/android/BitBotHost/app/src/main/java/com/bitbot/host";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      return "";
    }
  };
  const sseSrc = read(ANDROID + "/EventStreamClient.kt");
  const tunnelSrc = read(ANDROID + "/RelayTunnel.kt");
  const turnSrc = read(ANDROID + "/TurnBridge.kt");

  /** readViaRelay 的函数体（从签名到下一个同级成员）。 */
  const bodyOf = (src, sig) => {
    const i = src.indexOf(sig);
    if (i < 0) return "";
    const rest = src.slice(i + sig.length);
    /* 注意这里**必须是** ` {4}(?:private |internal |public |protected )?`，
     * 不能写成 ` {4}(...)?\s*`：`\s*` 会把 6 空格缩进的 `val headers` 也吃成
     * 「同级成员」，于是函数体在第 108 个字符就被截断，判据在空壳上白跑一遍
     * （第一版就是这么假红的）。同类错今天第四次：正则要锚「形状」，不要锚「差不多」。 */
    const j = rest.search(/\n {4}(?:private |internal |public |protected )?(?:fun|val|var|class) /);
    return j < 0 ? rest : rest.slice(0, j);
  };

  /** 从 `{` 开始按花括号配平，返回花括号内的内容。 */
  const braceScope = (text, openIdx) => {
    let d = 0;
    for (let k = openIdx; k < text.length; k++) {
      const c = text[k];
      if (c === "{") d++;
      else if (c === "}") {
        d--;
        if (d === 0) return text.slice(openIdx + 1, k);
      }
    }
    return "";
  };

  const measure = (src) => {
    const got = [];
    const body = bodyOf(src.sseSrc, "private fun readViaRelay(");
    if (!body) return ["找不到 readViaRelay（事件流不走隧道了？）"];

    // ① 读流必须在 withOwnership 的**花括号作用域**里。
    //    不能只看 includes("withOwnership")（写了但把读流挪到外面正是旧 bug 的形状），
    //    也不能只比缩进（缩进更深的也可能已经在闭括号之后）。按花括号配平才算数。
    const ownIdx = body.indexOf("withOwnership");
    if (ownIdx < 0) {
      got.push("readViaRelay 没有用归属原语包住（还是裸开裸读）");
    } else {
      const braceIdx = body.indexOf("{", ownIdx);
      const scope = braceIdx < 0 ? "" : braceScope(body, braceIdx);
      if (!scope) got.push("withOwnership 没有函数体（写错了？）");
      else if (!scope.includes("parseSseStream("))
        got.push("读流不在 withOwnership 作用域内（开了就漏 —— 这正是修复前的形状）");
    }

    // ② 旧的四处分散 close 不该再回来 —— 那种写法正是「漏了一条路径」的来源。
    if (body.includes("closeQuietly(tunnel.socket)")) got.push("readViaRelay 里又出现了分散的 close（容易漏路径）");

    // ③ 原语本身必须是 try/finally 关，不能是「正常路径关一下」。
    if (!/fun <T> withOwnership\(/.test(src.tunnelSrc)) got.push("Tunnel 没有 withOwnership 原语");
    else {
      const w = bodyOf(src.tunnelSrc, "fun <T> withOwnership(");
      if (!/finally\s*\{/.test(w)) got.push("withOwnership 没有 finally（异常就漏）");
      if (!/finally\s*\{[^}]*close\(\)/s.test(w)) got.push("withOwnership 的 finally 里没有 close()");
    }

    // ④ 回合那条路别被这次改动搅坏：它本来就是对的（finally + healthy）。
    if (!/finally\s*\{[^}]*RelayTunnelPool\.(release|invalidate)/s.test(src.turnSrc))
      got.push("回合的借还保护被破坏了（原来 finally 里 release/invalidate）");

    // ⑤ 用例真在结果里
    const want = [/RL-01/, /RL-02/, /RL-03/, /RL-04/, /RL-05/];
    const missing = want.filter((re) => !src.names.some((n) => re.test(n)));
    if (missing.length) got.push("用例不在结果里：" + missing.map(String).join(", "));
    return got;
  };

  // 结果集（AB-21 已扫过同一个目录，这里重扫一次：AB-22 单独红也能自己说清楚）
  const names = [];
  let rlFailures = 0;
  try {
    const dir = path.join(HOST, "app/build/test-results/testUniversalDebugUnitTest");
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith("TEST-") || !f.endsWith(".xml")) continue;
      const xml = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of xml.matchAll(/<testcase\s+name="([^"]+)"/g)) names.push(m[1]);
      if (f.includes("TunnelOwnershipTest")) {
        const suite = xml.match(/<testsuite[^>]*>/);
        if (suite) {
          rlFailures +=
            Number((suite[0].match(/failures="(\d+)"/) || [])[1] || 0) +
            Number((suite[0].match(/errors="(\d+)"/) || [])[1] || 0);
        }
      }
    }
  } catch {
    /* 结果目录不在时 AB-06 已报 */
  }

  const base = { sseSrc, tunnelSrc, turnSrc, names };
  const problems = measure(base);
  if (rlFailures > 0) bad("AB-22 隧道归属用例有 " + rlFailures + " 条失败（泄漏没修好）");

  const muts = [
    ["1 不用归属原语", (s) => ({ ...s, sseSrc: s.sseSrc.replace(/tunnel\.withOwnership \{/g, "run {") })],
    [
      "2 读流挪出作用域",
      (s) => ({
        ...s,
        sseSrc: s.sseSrc.replace(
          /( *)parseSseStream\(resp\.reader\)\n( *)\}/,
          "$2}\n$1parseSseStream(resp.reader)",
        ),
      }),
    ],
    ["3 finally 不关", (s) => ({ ...s, tunnelSrc: s.tunnelSrc.replace(/finally\s*\{\s*close\(\)/s, "finally {") })],
    ["4 用例不在结果里", (s) => ({ ...s, names: s.names.filter((n) => !/^RL-0/.test(n)) })],
  ];
  const undetected = muts.filter(([, mutate]) => !measure(mutate(base)).length).map(([label]) => label);
  if (undetected.length) bad("AB-22 负向对照失败：这些走偏尺子抓不到", undetected.join("；"));

  if (problems.length) bad("AB-22 隧道归属没接齐", problems.slice(0, 6).join(" | "));
  else
    ok(
      "AB-22 事件流隧道不再漏：读流被 withOwnership 的 try/finally 包住（正常结束/异常/并发 close 三个出口都关）、重连 5 次零残留（RL-04）、且 RL-01 反真空证明旧写法确实会漏；四组负向对照全抓到（真中继侧连接数不涨仍属 R-A3-8a 残留）",
    );
}

done();
