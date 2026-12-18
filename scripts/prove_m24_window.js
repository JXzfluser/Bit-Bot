#!/usr/bin/env node
"use strict";

/**
 * M24 §2.1 主窗口结构 proof — the sidebar/window skeleton Grok shows, pinned to
 * things that can actually be observed (DOM order, Host stores, real effects).
 *
 * Why each assertion exists:
 *
 *   GP-116 six entries in the left column — Bot list, group list, Hidden Bots,
 *          Connect apps, Marketplace, Settings — and the Marketplace catalog
 *          comes from the Host's `bot_templates_list` effect, not a hardcoded
 *          array in the renderer.
 *   GP-117 the Bot list is ordered by *real* activity: an old pinned Bot still
 *          wins, a Bot whose turn just ran moves to the top, and an unknown id
 *          never invents a row.
 *   GP-118 Hidden Bots sits in the sidebar-footer at the very BOTTOM of
 *          #agents, after both lists — not wedged between them.
 *   GP-119 #log is the one message stream (group turns land there too) and the
 *          two right rails toggle independently without collapsing the center.
 *
 * Usage: node scripts/prove_m24_window.js   (exit 0 = all green)
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const HTML_PATH = path.join(REPO, "hosts/desktop/index.html");
const MAIN_PATH = path.join(REPO, "hosts/desktop/main.js");
const PRELOAD_PATH = path.join(REPO, "hosts/desktop/preload.js");
const CLI = path.join(REPO, "hosts/cli_host/run_turn.js");
const BOTS = path.join(REPO, "data/desktop/bots.json");
const ROOMS = path.join(REPO, "data/desktop/rooms.json");
const TEMPLATES = path.join(REPO, "data/desktop/bot-templates.json");

let PASS = 0;
let FAIL = 0;
const ok = (n) => {
  PASS++;
  console.log("  ✓ " + n);
};
const bad = (n, d) => {
  FAIL++;
  console.log("  ✗ " + n + (d ? " — " + String(d).slice(0, 240) : ""));
};

const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch (_) {
    return "";
  }
};
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return null;
  }
};
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2));
};

/** One real turn through the same Host the Desktop app uses (no Electron). */
function turn(text) {
  const run = spawnSync(process.execPath, [CLI, "--session-id", "m24-probe", text], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 180000,
    env: Object.assign({}, process.env, { BITBOT_PROBE: "1" }),
  });
  const out = String(run.stdout || "");
  let json = null;
  try {
    json = JSON.parse(out.trim().split("\n").filter(Boolean).pop());
  } catch (_) {
    json = null;
  }
  return { out, json, stderr: String(run.stderr || ""), code: run.status };
}

function main() {
  console.log("M24 §2.1 主窗口结构 proof");
  /* ADR 0016 P1（第 149 轮）：三语词典外移到 hosts/desktop/i18n_dict.js，i18n 键断言读外置词典。 */
  /* 第 151 轮：index.html 的主脚本外移到 app_main.js —— 断言按界面源文本扫，
     扫描面 = index.html 本体 + i18n_dict.js + app_main.js + ui_components.css（顺序不变）。 */
  const html = readText(HTML_PATH) + "\n" + readText(path.join(REPO, "hosts/desktop/i18n_dict.js")) + "\n" + readText(path.join(REPO, "hosts/desktop/app_main.js")) + "\n" + readText(path.join(REPO, "hosts/desktop/ui_components.css"));
  if (!html) {
    bad("index.html", "missing");
    return finish();
  }

  /* ---------- GP-116/118: sidebar DOM order ---------- */
  const agentsStart = html.indexOf('<aside id="agents">');
  const agentsEnd = html.indexOf("</aside>", agentsStart);
  agentsStart >= 0 && agentsEnd > agentsStart
    ? ok("#agents 是真实侧边栏容器（<aside> 可定位）")
    : bad("#agents", "aside not found");
  const agents = html.slice(agentsStart, agentsEnd);

  /* GP-116/118 + G-28：Grok 布局把「会话列表」收进账户条弹层（点 #ab-sessions-btn 才展开），
     侧栏主体只剩 Bot → 群组两块，尾部区块压底。顺序合同因此是 bot → room → footer。
     【布局 v15 · 并栏】账户条（含 #sessions-popup / #account-popup）现在挂在最左那条
     导航列的底部簇里 ⇒ 它不再属于 #agents。这里拆成两段断言：
       · #agents 内仍然是 bot → room → footer；
       · #app-rail 内仍然是 .rail-scroll → account-bar（会话弹层在账户条里、会话列表在弹层里）。
     两边都不许把会话列表放回侧栏主体当第三个常驻块。 */
  const orderIdx = {
    bot: agents.indexOf('id="bot-list"'),
    room: agents.indexOf('id="room-list"'),
    footer: agents.indexOf('id="sidebar-footer"'),
  };
  orderIdx.bot >= 0 && orderIdx.room > orderIdx.bot && orderIdx.footer > orderIdx.room
    ? ok("侧边栏顺序 = Bot 列表 → 群组列表 → 尾部区块（会话列表不在主体里常住，GP-116/118）")
    : bad("sidebar order", JSON.stringify(orderIdx));

  /* 并栏后账户/会话都在 #app-rail 的底部簇里：滚动区（.rail-scroll）在前，
     账户条在后；两个弹层都挂在账户条内部，会话列表又在会话弹层里。 */
  const fnStart = html.indexOf('<nav id="app-rail"');
  const fnEnd = html.indexOf("</nav>", fnStart);
  const fnrail = fnStart >= 0 && fnEnd > fnStart ? html.slice(fnStart, fnEnd) : "";
  const fnIdx = {
    scroll: fnrail.indexOf('class="rail-scroll"'),
    bar: fnrail.indexOf('id="account-bar"'),
    popup: fnrail.indexOf('id="sessions-popup"'),
    sessions: fnrail.indexOf('id="session-list"'),
    acct: fnrail.indexOf('id="account-popup"'),
  };
  fnIdx.scroll >= 0 && fnIdx.bar > fnIdx.scroll &&
    fnIdx.popup > fnIdx.bar && fnIdx.sessions > fnIdx.popup && fnIdx.acct > fnIdx.popup
    ? ok("侧栏顺序 = 滚动区（域组 + 工具组）→ 账户条（会话弹层、账户弹层都在条内，会话列表在弹层里）—— 布局 v15 并栏")
    : bad("app-rail order", JSON.stringify(fnIdx));


  // GP-118: the footer block must be the LAST thing in #agents. Walk the div
  // depth starting *inside* the footer's own opening tag, so inner wrappers
  // don't look like the end of the block.
  const footerAt = agents.indexOf('<div id="sidebar-footer"');
  let depth = 0;
  let i = footerAt >= 0 ? agents.indexOf(">", footerAt) + 1 : agents.length;
  let footerEnd = -1;
  depth = 1;
  while (i < agents.length) {
    const open = agents.indexOf("<div", i);
    const close = agents.indexOf("</div>", i);
    if (close < 0) break;
    if (open >= 0 && open < close) {
      depth++;
      i = open + 4;
    } else {
      depth--;
      i = close + 6;
      if (depth === 0) {
        footerEnd = i;
        break;
      }
    }
  }
  const afterFooter = footerEnd > 0 ? agents.slice(footerEnd) : "";
  footerAt >= 0 && footerEnd > 0 && !/id="/.test(afterFooter)
    ? ok("#sidebar-footer 位于侧边栏最末尾（其后没有别的块）")
    : bad("sidebar footer position", "another block follows the footer");

  /* 布局 v15：连接应用 / 模板市场 从尾部折叠块搬到右功能栏的底部资源组
     （它们默认在隐藏名单里，等于不存在）。尾部顺序因此只剩
     Hidden Bots → Settings；这两颗改为在 #app-rail 里做顺序断言 —— 不是把它们
     从门禁里删掉，是跟着它们的**新位置**继续钉顺序。 */
  const footerIds = ["hidden-bots-lab", "sidebar-settings-btn"];
  const fidx = footerIds.map((id) => agents.indexOf('id="' + id + '"'));
  fidx.every((i) => i >= 0) && fidx.every((v, i) => i === 0 || v > fidx[i - 1])
    ? ok("尾部区块顺序 = Hidden Bots → Settings（账号弹层内）")
    : bad("footer order", JSON.stringify(footerIds.map((id, i) => [id, fidx[i]])));

  /* 布局 v15：右栏分成两簇 —— 上组「对这台机器能做什么」（模型 / 会话详情 /
     电脑 / 能力 / 模板市场 / 连接应用），底部簇只留身份级的「会话 + 账户」。
     连接应用与模板市场原来是侧栏 #sb-more 里默认不可见的两个真功能，现在归上组。 */
  const fnResIdx = (id) => {
    const nav = html.indexOf('id="app-rail"');
    return nav < 0 ? -1 : html.indexOf('id="' + id + '"', nav);
  };
  const fnIds = ["tools-toggle-btn", "marketplace-btn", "connect-apps-btn", "account-bar"];
  const fnPos = fnIds.map(fnResIdx);
  fnPos.every((i) => i >= 0) && fnPos.every((v, i) => i === 0 || v > fnPos[i - 1])
    ? ok("右功能栏分组 = 上组（…能力 → 模板市场 → 连接应用）→ 底部账户簇（v15 .window-rail）")
    : bad("app-rail resource order", JSON.stringify(fnIds.map((id, i) => [id, fnPos[i]])));

  /id="hidden-bots-count"/.test(agents) && /hiddenCount\.textContent = String\(hidden\.length\)/.test(html)
    ? ok("隐藏数量徽标由 bots.list() 的 hidden 长度驱动（不是常量）")
    : bad("hidden badge", "count not driven by hidden list");

  // The six entries must all exist: no "Marketplace" text without a control.
  ["#bot-list", "#room-list", "#hidden-bots-lab", "#connect-apps-btn", "#marketplace-btn", "#sidebar-settings-btn"]
    .every((sel) => html.includes('id="' + sel.slice(1) + '"'))
    ? ok("六类入口都在 DOM 中（Bot / 群组 / Hidden / Connect apps / Marketplace / Settings）")
    : bad("six entries", "one of them is missing");

  /* ---------- i18n coverage for the new entries ---------- */
  const localeStarts = ["zh-CN", "zh-TW", "en"].map((k) => {
    const quoted = html.indexOf('"' + k + '": {');
    return quoted >= 0 ? quoted : html.indexOf("\n      " + k + ": {");
  });
  const keys = ["rooms", "marketplace", "mkTitle", "mkHint", "mkEmpty", "mkCreate", "roomEmpty", "roomMembers"];
  const spans = localeStarts.map((s, i) => {
    const next = i + 1 < localeStarts.length ? localeStarts[i + 1] : html.length;
    return html.slice(s, next);
  });
  const missing = [];
  keys.forEach((k) => {
    spans.forEach((sp, i) => {
      if (!new RegExp("\\n\\s*" + k + ":\\s*\"").test(sp)) missing.push(["zh-CN", "zh-TW", "en"][i] + ":" + k);
    });
  });
  missing.length === 0
    ? ok("新增侧边栏文案在 zh-CN / zh-TW / en 三套 i18n 里齐全（不会渲染成原始 key）")
    : bad("i18n keys", missing.join(", "));

  /* ---------- GP-116: Marketplace reads the Host catalog ---------- */
  /async function refreshMarketplace\(\)/.test(html) && /window\.bitbot\.templates\.list\(\)/.test(html)
    ? ok("Marketplace 面板调用 Host templates.list()（真目录）")
    : bad("marketplace source", "templates.list not used");
  // GP-116 只禁止渲染层写死“模板目录本身”——即后端模板对象结构（default_name /
  // description / 英文 job 文案）。模板市场现在允许保留一张“按 id 键”的显示层
  // 本地化映射（TPL_COPY，值为 name/job/desc，且不含后端字段或英文原句），
  // 真实卡片仍来自 templates.list()。因此这里断言的是：不得出现后端模板结构，
  // 也不得嵌入后端英文元数据，而不是禁止 id 字符串本身。
  const tplFileForGuard = readJson(TEMPLATES) || {};
  const tplGuardRows = Array.isArray(tplFileForGuard) ? tplFileForGuard : tplFileForGuard.templates || [];
  const englishMeta = tplGuardRows.map((t) => String((t && (t.job || t.description)) || "")).filter(Boolean);
  const embedsBackendSchema = /"default_name"\s*:/.test(html) || /\bid\s*:\s*"sales-outbound"[\s\S]{0,80}default_name\b/.test(html);
  const embedsEnglishMeta = englishMeta.some((s) => s.length > 6 && html.includes(s));
  !embedsBackendSchema && !embedsEnglishMeta
    ? ok("渲染层没有写死模板数组（模板卡片只来自 Host templates.list()；本地化仅为按 id 的显示映射，不含后端字段或英文元数据）")
    : bad("hardcoded templates", embedsBackendSchema ? "renderer embeds backend template schema" : "renderer embeds backend English metadata");


  const tplFile = readJson(TEMPLATES) || {};
  const tplRows = Array.isArray(tplFile) ? tplFile : tplFile.templates || [];
  const tplOut = turn("list bot templates");
  const tplPayload = (() => {
    const hr = ((tplOut.json && tplOut.json.host_results) || []).find(
      (h) => h && h.kind === "bot_templates_list" && h.ok,
    );
    if (!hr) return null;
    try {
      return JSON.parse(hr.stdout || "{}");
    } catch (_) {
      return null;
    }
  })();
  const hostTpls = (tplPayload && Array.isArray(tplPayload.templates) && tplPayload.templates) || [];
  hostTpls.length >= 6
    ? ok("Host bot_templates_list 返回真实目录（" + hostTpls.length + " 个模板）")
    : bad("host templates", JSON.stringify(tplPayload).slice(0, 200));
  /* 判据演进（2026-12）：Host 的 bot_templates_list 不是「原样返回文件」，
     而是「文件里的全给 + 内置 seed 缺哪条补哪条」（host_ffi.js loadBotTemplates：
     存量用户库里没有新加的内置模板 ⇒ 市场上永远看不到，所以内存里补齐）。
     旧断言要求两边**条数相等**，等于把这条产品行为当成漂移来报 —— 尺子过期。
     现在的判据是真正要防的两件事：
       a) 不许丢：文件里每一条都必须出现在 Host 目录里；
       b) 不许凭空多：Host 多出来的每一条都必须是内置 seed（有出处，不是第二份真相）。 */
  const seedSrc = readText(path.join(REPO, "hosts/shared/host_ffi.js"));
  const seedAt = seedSrc.indexOf("const BOT_TEMPLATE_SEED = [");
  const seedIds = new Set();
  if (seedAt >= 0) {
    const block = seedSrc.slice(seedAt, seedSrc.indexOf("\n  ];", seedAt));
    for (const m of block.matchAll(/\bid:\s*"([^"]+)"/g)) seedIds.add(m[1]);
  }
  const hostIds = new Set(hostTpls.map((t) => t && t.id));
  const lost = tplRows.map((r) => r && r.id).filter((id) => id && !hostIds.has(id));
  const extra = [...hostIds].filter((id) => !tplRows.some((r) => r && r.id === id));
  const unexplained = extra.filter((id) => !seedIds.has(id));
  lost.length === 0 && unexplained.length === 0
    ? ok(
        "Marketplace 模板目录：文件里的 " + tplRows.length + " 条全在（无丢失），" +
          (extra.length ? "多出的 " + extra.length + " 条全部来自内置 seed（" + extra.join(", ") + "）" : "无额外条目"),
      )
    : bad(
        "template drift",
        (lost.length ? "文件里有、Host 没给：" + lost.join(",") : "") +
          (unexplained.length ? " Host 多出且无 seed 出处：" + unexplained.join(",") : ""),
      );

  /* ---------- one-click create from a template really creates a Bot ---------- */
  const botsSnap = readText(BOTS);
  try {
    const created = turn("create bot from template bug-reproduction name=ProbeRepro");
    const hr = ((created.json && created.json.host_results) || []).find(
      (h) => h && h.kind === "bot_create_from_template",
    );
    let p = {};
    try {
      p = JSON.parse((hr && hr.stdout) || "{}");
    } catch (_) {
      p = {};
    }
    const bot = p.bot || null;
    bot && bot.name === "ProbeRepro" && /bug/i.test(String(bot.job || ""))
      ? ok("Marketplace 一键创建 → Host 真建 Bot，job/description 来自模板")
      : bad("create from template", JSON.stringify(p).slice(0, 200));
    const onDisk = (readJson(BOTS) || {}).bots || [];
    onDisk.some((b) => b && b.name === "ProbeRepro")
      ? ok("新建的 Bot 真的落进 data/desktop/bots.json")
      : bad("template bot persist", "not in bots.json");
  } finally {
    if (botsSnap) fs.writeFileSync(BOTS, botsSnap);
  }

  /* ---------- GP-117: activity ordering is real ---------- */
  const botsForSurface = readJson(BOTS) || { version: 1, primary_id: "agent-bit", bots: [] };
  const surfaceSrc = readText(path.join(REPO, "hosts/desktop/product_surface.js"));
  /function touchBotActivity\(botId\)/.test(surfaceSrc) &&
  /bot\.updated_at = nowIso\(\)/.test(surfaceSrc)
    ? ok("product_surface 提供 touchBotActivity，写入真实 updated_at")
    : bad("touchBotActivity", "missing");

  const { createProductSurface } = require(path.join(REPO, "hosts/desktop/product_surface.js"));
  const surface = createProductSurface(REPO);
  const mkBot = (name, ts) => {
    const r = surface.createBot({ name, job: "probe", description: "m24 ordering probe" });
    if (!r || !r.ok) return null;
    const data = readJson(BOTS) || { bots: [] };
    const row = (data.bots || []).find((b) => b.id === r.bot.id);
    row.updated_at = ts;
    row.pinned = false;
    writeJson(BOTS, data);
    return r.bot.id;
  };
  const idsToDrop = [];
  try {
    const oldId = mkBot("ProbeOld", "2020-01-01T00:00:00.000Z");
    const newId = mkBot("ProbeNew", "2020-01-02T00:00:00.000Z");
    idsToDrop.push(oldId, newId);
    const before = surface.listViews().bots.map((b) => b.id);
    before.indexOf(newId) < before.indexOf(oldId)
      ? ok("默认排序 = updated_at 降序（较新的 Bot 在前）")
      : bad("default order", before.slice(0, 6).join(","));

    surface.touchBotActivity(oldId);
    const after = surface.listViews().bots.map((b) => b.id);
    after.indexOf(oldId) < after.indexOf(newId)
      ? ok("给旧 Bot 跑一轮 → 它跳到新 Bot 之前（活动排序是真数据）")
      : bad("activity reorder", after.slice(0, 6).join(","));

    surface.botsPin(oldId, true);
    const pinned = surface.listViews().bots;
    pinned[0] && pinned[0].id === oldId && pinned[0].pinned === true
      ? ok("置顶 Bot 固定在第一位，即使刚刚它被排序挤下去过")
      : bad("pinned first", JSON.stringify(pinned[0] || {}).slice(0, 160));

    // A really old pinned Bot still wins over a hot one.
    const data = readJson(BOTS) || { bots: [] };
    (data.bots || []).forEach((b) => {
      if (b.id === oldId) b.updated_at = "2019-01-01T00:00:00.000Z";
    });
    writeJson(BOTS, data);
    surface.touchBotActivity(newId);
    const stillPinned = surface.listViews().bots;
    const pinnedCount = stillPinned.filter((b) => b.pinned).length;
    const blockIsPinned = stillPinned.slice(0, pinnedCount).every((b) => b.pinned);
    const oldPos = stillPinned.findIndex((b) => b.id === oldId);
    const newPos = stillPinned.findIndex((b) => b.id === newId);
    blockIsPinned && oldPos >= 0 && oldPos < pinnedCount && newPos >= pinnedCount
      ? ok("很旧但置顶的 Bot 仍然排在所有未置顶 Bot 之前（pinned 优先于 updated_at）")
      : bad(
          "pinned beats activity",
          "pinned=" + pinnedCount + " oldPos=" + oldPos + " newPos=" + newPos +
            " order=" + stillPinned.slice(0, 5).map((b) => b.id).join(","),
        );

    const countBefore = (readJson(BOTS) || {}).bots.length;
    const unknown = surface.touchBotActivity("bot-does-not-exist");
    const countAfter = (readJson(BOTS) || {}).bots.length;
    unknown && unknown.ok === false && unknown.error === "bot_not_found" && countAfter === countBefore
      ? ok("未知 bot id 被拒绝且不会凭空造行（bot_not_found）")
      : bad("unknown bot", JSON.stringify(unknown));
  } finally {
    // drop probe bots through the real delete path, then restore the store.
    for (const id of idsToDrop) {
      try {
        if (id) surface.botsDelete(id);
      } catch (_) {
        /* ignore */
      }
    }
    if (botsSnap) fs.writeFileSync(BOTS, botsSnap);
    else writeJson(BOTS, botsForSurface);
  }

  /surface\.touchBotActivity\(touchedId\)/.test(readText(MAIN_PATH))
    ? ok("main.js 在 bitbot:turn 里记录活动（不是只靠 UI 点击）")
    : bad("turn wiring", "touchBotActivity not called from the turn handler");
  // KP-07：广播调用点改成 broadcastSurface("bots", …)，通道名集中在
  // broadcast_diff.js 的表里登记；两头都在才算这条链路接通。
  /broadcastSurface\("bots"/.test(readText(MAIN_PATH)) &&
  /channel:\s*"bitbot:bots-changed"/.test(readText(path.join(REPO, "hosts/desktop/broadcast_diff.js"))) &&
  /onBotsChanged: \(cb\)/.test(readText(PRELOAD_PATH)) &&
  /window\.bitbot\.onBotsChanged/.test(html)
    ? ok("回合结束后 Host 广播 bots-changed，渲染层重排侧栏（无需手动刷新）")
    : bad("bots-changed broadcast", "main/preload/renderer not wired end to end");

  /* ---------- GP-116: group list comes from rooms.json ---------- */
  const roomsSnap = readText(ROOMS);
  try {
    const data = readJson(BOTS) || { bots: [] };
    const visible = (data.bots || []).filter((b) => b && !b.hidden).map((b) => b.id).slice(0, 2);
    if (visible.length < 2) {
      // 这是**数据前置条件**，不是代码断言：本地 store 里少于两个可见 Bot 时
      // 根本没法建群（surface.roomCreate 会拒绝）。旧写法把它记成 FAIL，会让
      // 单人开发机上这条门禁永远是红的，掩盖真正的回归。显式 SKIP 并说清原因。
      console.log("  ⊘ group list — SKIP：本地 data/desktop/bots.json 只有 " + visible.length + " 个可见 Bot，建群需要 ≥2 个");
    } else {
      const created = surface.roomCreate(visible.join(","), "Probe group");
      created && created.ok ? ok("Host 真实创建群组（返回 room id）") : bad("room create", JSON.stringify(created));
      const rooms = (surface.loadRooms().rooms || []).filter((r) => r.title === "Probe group");
      rooms.length === 1 && (rooms[0].members || []).length === 2
        ? ok("群组落进 data/desktop/rooms.json 且成员 = 2 个真实 Bot（侧栏 #room-list 的数据源）")
        : bad("room persist", JSON.stringify(rooms).slice(0, 160));
      const t = surface.roomTurn(rooms[0].id, "@everyone probe ping", new Date().toISOString());
      t && t.ok && t.transcript_entry && t.transcript_entry.responder_policy === "all"
        ? ok("群组回合按 @everyone 路由（transcript 由 Host 生成）")
        : bad("room turn", JSON.stringify(t).slice(0, 160));
      /function refreshSidebarRooms\(\)/.test(html) && /window\.bitbot\.rooms\.list\(\)/.test(html)
        ? ok("侧栏群组列表读 rooms.list()（不在渲染层自建第二份状态）")
        : bad("sidebar rooms source", "rooms.list not used");
      /dataset\.roomId = rm\.id/.test(html)
        ? ok("群组行带 data-room-id，可点开进入该群聊回合")
        : bad("room row id", "missing dataset.roomId");
    }
  } finally {
    if (roomsSnap) fs.writeFileSync(ROOMS, roomsSnap);
    else writeJson(ROOMS, { version: 1, rooms: [] });
  }

  /* ---------- GP-119: one message stream, independent rails ---------- */
  /function sendRoomMessage\(\)[\s\S]{0,600}runUserTurn\("room "/.test(html)
    ? ok("群聊消息走同一条 runUserTurn → #log，不另开窗口")
    : bad("room stream", "room message bypasses the shared transcript");
  (html.match(/id="log"/g) || []).length === 1
    ? ok("只有一个消息流容器 #log")
    : bad("single stream", (html.match(/id="log"/g) || []).length + " #log containers");
  const chrome = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_chrome.css"), "utf8");
  // Layout contract v4 (布局 v15 · 并栏): 单 grid **四列**
  // appbar|sidebar|main|rail —— appbar 52px（窄屏 44px）是最左一列，纵跨三行，
  // 它现在承载**整条侧栏导航**（域组 + 工具组 + 底部身份簇）；
  // rail 宽由 body[data-panel] 单值切换（280/340），右侧不再有恒在的图标列。
  // ⚠️ v1（无 appbar 的三列）、v2（四列无 appbar）、v3（五列带 fnav）都必须退役 ——
  //    还写着就会有人以为右边还有一条栏可以去挂东西。
  // ⚠️ grid-template-areas 有**两份**：index.html 的 body 规则与
  //    ui_chrome.css 的 body.grok-ui 规则。body 永远带 .grok-ui ⇒ ui_chrome 那份
  //    才是真正生效的；两份写着不一样的东西时，门禁照哪份量都会量错。
  //    ⇒ 这里把**两份都要一致**钉住。
  const areasOk = (s) =>
    /"appbar agents header\s+header"/.test(s) &&
    /"appbar agents main\s+rail"/.test(s) &&
    /"appbar agents composer\s+rail"/.test(s);
  /--sidebar-w:\s*280px/.test(chrome) &&
  /--rail-w:\s*340px/.test(chrome) &&
  /* 并栏后这条 token 的**声明**必须消失（注释里提到它可以，那是历史说明）：
     留着声明就会有人再把右栏拼回来 */
  !/--fnrail-w\s*:/.test(chrome) &&
  !/--fnrail-w\s*:/.test(html) &&
  /--appbar-w:\s*52px/.test(html) &&
  /grid-template-columns:\s*var\(--appbar-w\) var\(--sidebar-w\) minmax\(0, 1fr\) var\(--panel-w\)/.test(html) &&
  areasOk(html) &&
  areasOk(chrome) &&
  /* 并栏的实证：右栏 nav 不存在，工具组搬进了 #app-rail 的 .rail-scroll */
  !/id="fn-rail"/.test(html) &&
  /class="rail-scroll"/.test(html) &&
  /body\[data-panel="tools"\]/.test(html) &&
  !/grid-template-columns:\s*var\(--sidebar-w\) minmax\(0, 1fr\) var\(--panel-w\)/.test(html) &&
  !/grid-template-columns:\s*var\(--sidebar-w\) 1fr 0fr 0fr/.test(html) &&
  !/fnav/.test(html)
    ? ok("并栏独立：单 grid appbar|sidebar|main|rail 四列，最左 52px 一条栏承载全部导航（域组 + 工具组 + 底部身份簇），rail 宽仍由 data-panel 单值切换（280/340）；两份 grid-template-areas 一致，--fnrail-w 与 fnav 全部退役")
    : bad("rails", "contract-v4 四列单 grid 缺失 / 两份 grid-template-areas 不一致 / 旧五列未退役");


  finish();
}

function finish() {
  console.log("\nprove_m24_window: PASS=" + PASS + " FAIL=" + FAIL);
  process.exit(FAIL === 0 ? 0 : 1);
}

main();
