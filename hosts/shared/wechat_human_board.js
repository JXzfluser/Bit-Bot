"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotHumanBoard = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
/**
 * 人话状态板 adapter：唯一红action / 文案整形 / 可感环（L1→L2→L3）seam。
 * CLI、north_star、工作台 strip、欢迎卡都消费这里的形状。
 */

/* 排序口径单独一份（hosts/shared/wechat_pick.js）：浏览器侧由 index.html 先加载，
   Node 侧 require。两处都拿不到时退回老规则，绝不因为排序模块缺失就把板弄崩。 */
function pickModule() {
  if (typeof module !== "undefined" && module && module.exports) {
    try { return require("./wechat_pick"); } catch (_) { /* 浏览器/打包副本 */ }
  }
  return (typeof globalThis !== "undefined" && globalThis.__bitbotWechatPick) || null;
}

/* 产线闸口径单独一份（hosts/shared/wechat_wip.js），理由同上：拿不到就当作没冻结，
   绝不因为一个新模块缺失就把整块板弄崩。 */
function gateModule() {
  if (typeof module !== "undefined" && module && module.exports) {
    try { return require("./wechat_wip"); } catch (_) { /* 浏览器/打包副本 */ }
  }
  return (typeof globalThis !== "undefined" && globalThis.__bitbotWechatWip) || null;
}

function shortTitle(title, maxLen) {
  const t = String(title || "").trim();
  const n = Math.max(8, Number(maxLen) || 16);
  if (t.length <= n) return t;
  return t.slice(0, n - 1) + "…";
}

function pickWorkbenchArticle(board) {
  const b = board && typeof board === "object" ? board : {};
  const need = Array.isArray(b.need_you) ? b.need_you : [];
  const doing = Array.isArray(b.bot_doing) ? b.bot_doing : [];
  const hit = need[0] || doing[0] || null;
  if (!hit || !hit.id) return null;
  return {
    id: String(hit.id),
    title: String(hit.title || hit.id).trim(),
    who: String(hit.who || ""),
  };
}

/**
 * 这一次交接，点的是哪篇、以及它在哪儿。
 *   · mode "box"   —— 已在微信草稿箱，人去后台搜标题点发表（真审批，最便宜）
 *   · mode "local" —— 本机待发，进不了草稿箱（典型 40164 白名单），走 handoff 手动接力包
 *
 * 为什么要分：`design` 只证明本机排好版。若这时还喊「去草稿箱搜标题」，
 * 人打开后台搜不到任何东西 —— 交接在对人撒谎，最后一格永远过不去。
 */
function publishHandoff(board) {
  const b = board && typeof board === "object" ? board : {};
  if (b.ok === false) return null;
  const need = (Array.isArray(b.need_you) ? b.need_you : []).filter((r) => r && r.id);
  const doing = (Array.isArray(b.bot_doing) ? b.bot_doing : []).filter((r) => r && r.id);
  const titled = (row, fallback) => String((row && (row.title || row.id)) || fallback || "").trim();

  /* 箱里有稿就是第一优先：那是唯一「人点一下就闭环」的动作。
     但在箱里点哪一篇，要按「值得发」排，不是按「最新」：
     第 83 轮真跑 `wx board`，本规则推的是 204 字、0 张表那篇，
     同一故事在箱里还有 1012 字版、箱里另压着 1650 字 8 张表的。
     有 value 数据就按厚度排（本周新稿只加分），没有就退回「本周新稿优先」。 */
  if (need.length) {
    const fresh = b.north && b.north.new_ready_this_week;
    const freshId = fresh && fresh.id ? String(fresh.id) : "";
    const freshHit = freshId ? need.find((r) => String(r.id) === freshId) : null;
    const pick = pickModule();
    let entry = null;
    if (pick && typeof pick.valueOf === "function") {
      const hasValue = need.some((r) => pick.valueOf(r).chars > 0);
      if (hasValue) entry = pick.pickRow(need, { freshId });
    }
    const row = entry ? entry.row : (freshHit || need[0]);
    return {
      id: String(row.id),
      title: titled(row),
      mode: "box",
      fresh: Boolean(freshId && String(row.id) === freshId),
      why: entry ? pick.whyText(entry) : "",
      /* 「这篇讲什么」的一句话（发表时那张小卡片的摘要；没有就退回正文第一句）。
         审批要的是这一句，不是字数/表/图。 */
      brief: String((row && row.brief) || "").trim(),
      briefSrc: String((row && row.brief_src) || "").trim(),
      tier: entry ? entry.tier : 0,
    };
  }
  /* 箱里空了：只有本机排好版、推不进去的那几篇。这时该给手动接力，不该装作没有。 */
  const local = doing.find((r) => /本机已排版|本机待发/.test(String(r.status || "")));
  if (local) {
    return {
      id: String(local.id),
      title: titled(local),
      mode: "local",
      fresh: true,
      brief: String((local && local.brief) || "").trim(),
      briefSrc: String((local && local.brief_src) || "").trim(),
    };
  }
  return null;
}

function publishHandoffTitle(board) {
  const h = publishHandoff(board);
  return h ? h.title : "";
}

/**
 * 可感生产力环（对照麦田体感）：
 * L1 看见板 / 机器推进 → L2 人发一篇（单 CTA）→ L3 阅读回填。
 * 多稿在箱时只推一篇，其余标噪声。
 *
 * @param {object} board statusBoard 形状
 * @param {{ published_this_week?: number, reads_n?: number }} [north]
 */
function feltLoopView(board, north) {
  const b = board && typeof board === "object" ? board : null;
  /* north 优先认显式入参；没给就用板上自带的那份（statusBoard 已经把
     「本周发了几篇 / 有几篇阅读样本」算进 north 一起带出来）。
     这条回落是必需的：条子和欢迎卡都是只拿 board 调的，
     缺 north 时永远判不到 L3 —— 人发完点一下，界面还停在 L2。
     两处字段**合并**而不是二选一：调用方（`scripts/north_star.js`）只带
     published_this_week / reads_n 两个数，`reads_value` 与窗口信息在板里，
     旧写法让 CLI 那条路永远说不出「阅读 1」，同一个账本出现两个读数。 */
  const boardNorth = b && b.north && typeof b.north === "object" ? b.north : {};
  const n = Object.assign({}, boardNorth, north && typeof north === "object" ? north : {});
  const published = Number(n.published_this_week) || 0;
  const reads = Number(n.reads_n) || 0;
  const need = b && Array.isArray(b.need_you) ? b.need_you : [];
  const doing = b && Array.isArray(b.bot_doing) ? b.bot_doing : [];
  const boardOk = Boolean(b && b.ok !== false);
  const handoff = boardOk ? publishHandoff(b) : null;
  const handoffMode = handoff ? handoff.mode : "";
  const copyTitle = handoff ? handoff.title : "";
  const waiting = need.length;
  /* 只数「箱里还剩几篇」：点在手上的那篇若在箱里要扣掉，若在本机（还没进箱）就不扣。 */
  const others = Math.max(0, waiting - (handoffMode === "box" ? 1 : 0));
  /* 箱里另有稿、而本机还压着排好版推不进去的：这是两件事，各说一句，别合成含糊的「待发 N 篇」。 */
  const namedId = handoff ? handoff.id : "";
  const localOnly = doing.filter((r) => r && r.id && String(r.id) !== namedId
    && /本机已排版|本机待发/.test(String(r.status || "")));
  /* 「箱里有稿」和「箱里那版能发」不是一回事。缺图/缺封面的稿不进 need_you（不占名额），
     但也不能从板上消失——否则人以为箱里只躺着 8 篇，哪天自己翻到第 9 篇会更困惑。 */
  const broken = doing.filter((r) => r && /箱里那版缺件/.test(String(r.status || "")));

  /* 数据窗口：这篇是哪一刻真出去的、48 小时到了没有。
     条子要说出来，否则「阅读 1」会被当成这篇的成绩 —— 它其实是发出 7 小时的噪声。
     窗口在 pipeline 里算一份（`northCounts.latest_published`），这里只负责说人话。 */
  const lp = (b && b.north && b.north.latest_published) || null;
  const winState = lp && lp.window_state ? String(lp.window_state) : "";
  const winH = Number(lp && lp.remain_h) || 0;
  const winOver = Number(lp && lp.over_h) || 0;
  const winSpan = Number(lp && lp.window_h) || 48;
  const windowChip = winState === "waiting"
    ? "数据窗口 " + winH + "h"
    : (winState === "due" ? "该回填了" : "");
  const windowLine = winState === "waiting"
    ? "数据窗口 · 还有 " + winH + " 小时（发出不满 " + winSpan + " 小时，阅读数还会长，别当成绩）"
    : (winState === "due"
      ? "数据窗口已到 · 发出约 " + (winSpan + winOver) + " 小时，现在回填的就是这篇的成绩"
      : "");


  let level = 1;
  let levelLabel = "L1 · 看见板";
  let nextUnlock = "进箱后催人发一篇";
  /* 「已发出」和「读过数」是两件事：发出去只证明人做了他那一步，
     真正的价值回填要有阅读样本。合成一个 L3 会说出「本周已有回填」这种假话，
     所以同一个层级里分两种说法，等 reads 到了才换「价值回填」。 */
  const hasReads = reads >= 1;
  const hasPublished = published >= 1;

  if (hasReads) {
    level = 3;
    levelLabel = "L3 · 价值回填";
    nextUnlock = "发下一篇或复盘阅读";
  } else if (hasPublished) {
    level = 3;
    levelLabel = "L3 · 已发出待回填";
    nextUnlock = "回填一次阅读数";
  } else if (boardOk && handoff) {
    level = 2;
    levelLabel = "L2 · 人发一篇";
    nextUnlock = "发表后 track 回填阅读";
  } else if (boardOk && doing.length > 0) {
    level = 1;
    levelLabel = "L1 · 机器推进中";
    nextUnlock = "等稿进草稿箱";
  } else if (!boardOk) {
    level = 1;
    levelLabel = "L1 · 板未就绪";
    nextUnlock = "打开 Desktop / 跑 wx board";
  }

  /* 「在箱」是个会被别处打脸的说法：insight 数的是「所有等发表」（含没配图的裸稿），
     这里数的是「已经能发、只等你点发表」的那几篇。两个数并排出现（6 vs 9）就互相矛盾。
     ⇒ 这里只说它自己数得清的那件事：还有几篇已就绪。 */
  const noiseLine = others > 0 ? "另有 " + others + " 篇已就绪，先别动" : "";
  /* 闭环闭上（阅读数已填）之后「先别动」就成了假话：那时下一步正是发下一篇。
     同一句在两种状态下必须换口气，否则条子上「去发下一篇」与「先别动」并排。 */
  const noiseNext = others > 0 ? "另有 " + others + " 篇已就绪" : "";
  let youDo = "";
  let stripHeadline = "";
  let stripDetail = "";
  let welcomeCta = "进入内容工作台";
  let primaryCta = welcomeCta;

  if (level === 3 && hasReads) {
    /* 闭环已经闭上，但箱里还有稿：条子该指向**下一篇**，
       而不是让「复制正文」继续复制那篇已经发出去的。
       阅读数要是一个真数字：「本周已闭环 1 篇」读者不知道值多大，
       北极星问的是「有人看了吗」，那就把 320 这种数说出来。 */
    const readVal = Number(n.reads_value) || 0;
    /* 「阅读 1」在发出 7 小时时不是成绩，是还没长开：同一个数后面要跟一句「还在长」，
       否则人拿它去和「阅读 320」比，会以为这篇写废了。 */
    const growing = winState === "waiting" ? "（还在长）" : "";
    stripHeadline = readVal > 0
      ? "本周闭环 " + published + " 篇 · 阅读 " + readVal + growing + (waiting > 0 ? "，箱里还有 " + waiting + " 篇" : "")
      : (waiting > 0
        ? "本周已闭环 " + published + " 篇；箱里还有 " + waiting + " 篇"
        : "本周已有阅读回填；可发下一篇或复盘");
    stripDetail = (published ? "本周已发 " + published + " 篇" : "已有阅读样本")
      + (noiseNext ? " · " + noiseNext : "");
    youDo = waiting > 0 ? "公众号后台 → 草稿箱 → 搜下一标题 → 发表，发完点「我已在后台发表」。" : "";
    welcomeCta = "进入内容工作台 · 看回填";
    primaryCta = welcomeCta;
  } else if (level === 3) {
    /* 人已经做完他那一步，机器也记上了；现在缺的是「读了多少」这一个人话数字。
       条子只说这件事，不再重复喊「去发表」—— 那已经完成了。 */
    const latest = (b && b.north && b.north.latest_published) || null;
    /* 窗口没到就别催：这时候回填的数字只会让人误判这篇。说清「什么时候填才有意义」，
       同时保留「现在也能填」的入口（人可能正好在后台）。 */
    stripHeadline = winState === "waiting"
      ? "本周已发 " + published + " 篇 · 数据还在长（" + winH + " 小时后回填才算数）"
      : "本周已发 " + published + " 篇，还差一次阅读回填";
    /* 箱里还有几篇已就绪是另一条事实，别让它消失：回填完就能接着发下一篇。 */
    stripDetail = (latest && latest.title ? "「" + latest.title + "」已发出" : "")
      + (noiseLine ? (latest && latest.title ? " · " : "") + noiseLine : "");
    youDo = winState === "waiting"
      ? "现在想填也行（后台那一行粘进来）；" + winSpan + " 小时后填的才是这篇的成绩。"
      : "公众号后台 → 内容管理 → 看这篇的阅读数，填进下面这一栏。";
    welcomeCta = "进入内容工作台 · 回填阅读";
    primaryCta = welcomeCta;
  } else if (level === 2) {
    const localMode = handoffMode === "local";
    /* 同一句「先发这一篇」在两种模式下要走两条完全不同的路：
       在箱里 → 后台搜标题点发表（真审批）；在本机 → 那条路搜不到，
       先出接力包再粘。混着说一次，人就白跑一趟后台。 */
    stripHeadline = localMode
      ? "这一篇在箱外：先出接力包，再手动粘一篇"
      : "本周北极星卡在人发：先发这一篇";
    stripDetail = "「" + copyTitle + "」"
      + (localMode ? " · 本机待发，未进草稿箱" : "")
      + (noiseLine ? " · " + noiseLine : "");
    youDo = localMode
      ? "跑 wx.js handoff 出接力包 → 双击 paste.html 全选复制 → 后台新建图文粘贴 → 传封面 → 发表。"
      : "公众号后台 → 草稿箱 → 搜优先标题 → 核对 → 发表。";
    welcomeCta = "发这一篇 · " + shortTitle(copyTitle, 14);
    primaryCta = "发这一篇 · " + shortTitle(copyTitle, 16);
  } else if (doing.length > 0) {
    stripHeadline = String((b && b.headline) || "机器还在推进").trim();
    stripDetail = "";
    youDo = "";
    welcomeCta = "进入内容工作台";
    primaryCta = welcomeCta;
  } else if (boardOk) {
    stripHeadline = String((b && b.headline) || "还没有稿；在群里说一句要写什么").trim();
    stripDetail = "";
    youDo = "";
    welcomeCta = "进入内容工作台";
    primaryCta = welcomeCta;
  } else {
    stripHeadline = "暂时读不到稿件进度";
    stripDetail = "";
    youDo = "";
    welcomeCta = "进入内容工作台";
    primaryCta = welcomeCta;
  }

  /* 箱里那 8 篇和「本机推不进去的 1 篇」是两条事实。合成一句「待发 9 篇」就把
     最容易的一步和最麻烦的一步混成一个数，人没法照着做。 */
  const manualLine = localOnly.length
    ? "另有 " + localOnly.length + " 篇本机待发（未进箱），要手动接力：跑 wx.js handoff 出包"
    : "";
  const brokenLine = broken.length
    ? "箱里另有 " + broken.length + " 篇缺件（纯文字 / 没封面），别点它发表"
    : "";

  /* 通道这一格：「这一篇」此刻从哪条路进公众号。
     box = 已在草稿箱，人去后台点发表；paste = 本机没进箱，得先出包再粘。
     这句存在的理由不是解释机制，是拆掉一个误解：多轮报告把「加出口 IP 白名单」
     写成了前置条件，可 12-14 到 12-15 那个 IP 已经自己变过一次——发表这一步
     从来不需要 API，说清楚人今天就能发。 */
  const channel = !boardOk || !handoff ? "" : (handoffMode === "local" ? "paste" : "box");
  const channelLine = channel === "box"
    ? "发表这一步不用 API：箱里那篇直接去后台点发表（Bot 推不推得进箱不影响这一步）"
    : (channel === "paste"
      ? "发表这一步不用 API：这篇没进箱，先 node scripts/wx.js handoff 出包，再手动粘一篇"
      : "");

  /* 产线这一格：积压到上限、本周一篇没发时，Bot 自己停手。
     它和「先发这一篇」说的是同一件事的两个面：一个催人，一个认账——
     稿子已经够多了，再产新的只是把要挑的名单变长。 */
  const wip = gateModule();
  const wipGate = wip && boardOk
    ? wip.gateOf({ needYou: waiting, publishedThisWeek: published })
    : null;
  const wipFrozen = Boolean(wipGate && wipGate.frozen);
  const wipLine = wipGate ? wip.lineOf(wipGate, { title: copyTitle }) : "";

  return {
    level: level,
    level_label: levelLabel,
    next_unlock: nextUnlock,
    primary_cta: primaryCta,
    welcome_cta: welcomeCta,
    copy_title: copyTitle,
    /* 「先发这一篇」凭什么？字数/表/图/人味。说不出理由的主推，人没法否决它。 */
    handoff_why: handoff && handoff.why ? handoff.why : "",
    /* 「这篇讲什么」：一句人话。缺摘要时 board 里标 `brief_desc = draft`，界面照实说。 */
    handoff_brief: handoff && handoff.brief ? handoff.brief : "",
    handoff_brief_src: handoff && handoff.briefSrc ? handoff.briefSrc : "",
    handoff_id: handoff ? handoff.id : "",
    handoff_mode: handoffMode,
    /* 这一篇走哪条路进公众号（box=后台点发表 / paste=出包再粘），以及一句「不用 API」。
       只进 CLI 文本板与字段：用户对侧栏行数敏感，GUI 条子暂不外露（同 manual_line）。 */
    channel: channel,
    channel_line: channelLine,
    /* 产线是否冻结（第 87 轮）：同样只进 CLI 文本板，GUI 条子不外露。 */
    wip_frozen: wipFrozen,
    wip_line: wipLine,
    manual_line: manualLine,
    broken_line: brokenLine,
    /* 数据窗口：条子上靠右那颗小胶囊（「数据窗口 47h」/「该回填了」）+ 一句完整说法。
       只放 hover 里等于没有（P2 的老毛病），所以 chip 是真文本。 */
    window_state: winState,
    window_h: winState === "waiting" ? winH : (winState === "due" ? winOver : null),
    window_span_h: winSpan,
    window_chip: windowChip,
    window_line: windowLine,
    waiting: waiting,
    others_waiting: others,
    noise_line: noiseLine,
    you_do: youDo,
    strip_headline: stripHeadline,
    strip_detail: stripDetail,
    board_ok: boardOk,
    /* 界面据此决定「回填阅读数」那一栏要不要出现：已发但没样本。 */
    published_this_week: published,
    reads_n: reads,
    /* 最新一条阅读样本的原值（没样本时是 null，别用 0 冒充「没人看」）。 */
    reads_value: reads > 0 ? (Number(n.reads_value) || null) : null,
    needs_reads: level === 3 && !hasReads,
    /* 这颗键的前提是「有一篇在草稿箱等人点发表」，不是「环停在 L2」。
       按层级藏键会让第二次发表没有入口：本周发过一篇后环到 L3，
       箱里那 8 篇就再也记不上账了。 */
    can_attest: Boolean(copyTitle && waiting > 0 && !(level === 3 && !hasReads)),
    latest_published: (b && b.north && b.north.latest_published) || null,
  };
}

/* 条子的主键只有一个位置，放「这一步真正要做的那件事」：
   · 箱里那篇（mode=box）→ 人下一步是去后台搜到它 → 复制标题
   · 本机待发（mode=local）→ 人下一步是把正文粘进编辑器 → 复制正文
   · 等回填阅读数 → 这一步没有发表动作，两颗都不给（只留回填栏）
   旧版不分通道，永远把「复制正文」做成最大最黑的键：箱里那篇正文早在后台，
   复制一遍没有去处，反而把「我已在后台发表」挤成最右的次键。 */
function stripPrimaryOf(felt) {
  if (felt.needs_reads) return "none";
  const mode = String(felt.handoff_mode || "");
  if (mode === "box") return "title";
  if (mode === "local") return "body";
  return felt.can_attest ? "title" : "body";
}

function workbenchStripCopy(board, north) {
  const felt = feltLoopView(board, north);
  /* 「这篇」是谁，取决于这一步要人做什么：
     · 要回填阅读 → 刚发出去的那篇（此时 need_you 里那 8 篇不是这一步的对象）
     · 已经回填完 → 箱里的下一篇（主键「复制正文」要带走的正是它） */
  const nextUp = pickWorkbenchArticle(board && typeof board === "object" ? board : {});
  /* 条子只能认一篇：标题、缩略图、复制正文、打开成稿必须打的是同一篇。
     第 88 轮真机暴露：`pickWorkbenchArticle` 取 `need_you[0]`（未排序第一条），
     `publishHandoff` 取厚度排序第一名 —— 屏幕上写《一张图看懂…》，
     「打开成稿」打开的却是 182 字那篇六步稿。和第 87 轮 D-062 同一类：
     一个界面里不许有两个「这一篇」。所以有交接就以交接为准。
     这一篇进了箱才有「人点一下发表」这回事，它有 id 就该由它当主角。 */
  const handoffArt = felt.handoff_id
    ? { id: String(felt.handoff_id), title: String(felt.copy_title || "").trim(), who: "you" }
    : null;
  /* 「已发出待回填」这一步，人要交代的是**发出去的那一篇**读了多少：
     卡片、缩略图、打开成稿都得打在它身上，标题与理由也必须是它。
     第 89 轮真机：卡片图是《一张图看懂…》的封面、标题却是《我的 Bot 卡在
     0 条选题…》+「1507 字 · 1 张表」—— 同一张卡上两个对象，人不知道该抄哪篇的数。
     D-063 定的规矩是「一个界面里只能有一个这一篇」，这里把自己也算了进去。 */
  const publishedArt = felt.needs_reads && felt.latest_published && felt.latest_published.id
    ? { id: String(felt.latest_published.id), title: String(felt.latest_published.title || "").trim(), who: "done" }
    : null;
  const article = publishedArt || handoffArt || nextUp;
  /* 已发那篇的「为什么」不再是厚度（那是挑稿的依据），而是这一步要人做的事。 */
  const pieceTitle = publishedArt
    ? publishedArt.title
    : String(felt.copy_title || "").trim();
  const pieceWhy = publishedArt
    ? "已发出 · 阅读数待回填"
    : String(felt.handoff_why || "").trim();
  if (!felt.board_ok) {
    return {
      headline: felt.strip_headline,
      detail: "",
      youDo: "",
      article: null,
      copyTitle: "",
      /* 「先发这一篇」必须当场说是哪一篇：标题 + 为什么是这篇都进条子，
         只留在「复制标题」按钮后面等于让人先点一下才知道自己在审批什么。 */
      title: "",
      why: "",
      pieceDone: false,
      primary: "none",
      level: felt.level,
      levelLabel: felt.level_label,
      noiseLine: "",
      manualLine: "",
      brokenLine: felt.broken_line || "",
      handoffMode: felt.handoff_mode || "",
      welcomeCta: felt.welcome_cta,
      primaryCta: felt.primary_cta,
      needsReads: Boolean(felt.needs_reads),
      canAttest: Boolean(felt.can_attest),
      readsN: felt.reads_n || 0,
      windowState: felt.window_state || "",
      windowChip: felt.window_chip || "",
      windowLine: felt.window_line || "",
      brief: "",
      briefSrc: "",
    };
  }
  return {
    headline: felt.strip_headline,
    detail: felt.strip_detail,
    youDo: felt.you_do,
    article: article,
    copyTitle: publishedArt ? "" : felt.copy_title,
    title: pieceTitle,
    why: pieceWhy,
    /* 「这张卡说的是已发的那篇」——界面据此把理由行换成「已发出」的颜色，
       不再用正文厚度那种挑稿口径。 */
    pieceDone: Boolean(publishedArt),
    primary: stripPrimaryOf(felt),
    level: felt.level,
    levelLabel: felt.level_label,
    noiseLine: felt.noise_line,
    manualLine: felt.manual_line || "",
    brokenLine: felt.broken_line || "",
    handoffMode: felt.handoff_mode || "",
    welcomeCta: felt.welcome_cta,
    primaryCta: felt.primary_cta,
    needsReads: Boolean(felt.needs_reads),
    canAttest: Boolean(felt.can_attest),
    readsN: felt.reads_n || 0,
    windowState: felt.window_state || "",
    windowChip: felt.window_chip || "",
    windowLine: felt.window_line || "",
    /* 这一格只在「待审批」时出现：卡片上此刻要人做的是「这篇发不发」，
       所以给一句话。等这一步变成「回填阅读数」，卡片的主角是已发那篇的成绩，
       再摆一句摘要只是挤占 —— 那时给空。 */
    brief: publishedArt ? "" : String(felt.handoff_brief || "").trim(),
    briefSrc: publishedArt ? "" : String(felt.handoff_brief_src || "").trim(),
  };
}

/** 剥掉 media_id / 凭证串；工具侧仍可用 describeArticle 取 evidence。 */
function boardSafeRow(row) {
  if (!row || typeof row !== "object") return row;
  const out = Object.assign({}, row);
  if (out.evidence && typeof out.evidence === "object") {
    const ev = Object.assign({}, out.evidence);
    const had = Boolean(ev.media_id);
    delete ev.media_id;
    if (had) ev.in_draft_box = true;
    out.evidence = ev;
  }
  if (typeof out.receipt === "string" && /凭证|media_id/i.test(out.receipt)) {
    out.receipt = "凭证：已进草稿箱（用标题搜索，不展示 media_id）";
  }
  if (out.reality_check && Array.isArray(out.reality_check.checks)) {
    out.reality_check = Object.assign({}, out.reality_check, {
      checks: out.reality_check.checks.map((c) => {
        if (!c || typeof c !== "object") return c;
        const label = String(c.label || "").replace(/media_id/gi, "待发稿");
        return Object.assign({}, c, { label: label });
      }),
    });
  }
  return out;
}

/** 渲染进程列表行：不带 media_id / publish_id。 */
function rendererSafeListRow(row) {
  const r = row && typeof row === "object" ? row : {};
  return {
    id: r.id || "",
    title: r.title || "",
    stage: r.stage || "",
    kind: r.kind || "",
    created_at: r.created_at || "",
    review_ok: r.review_ok,
    blockers: r.blockers || 0,
    warns: r.warns || 0,
    has_html: Boolean(r.has_html),
    status: r.status || "",
    detail: r.detail || "",
    who: r.who || "",
    you_do: r.you_do || "",
    tone: r.tone || "",
    in_draft_box: Boolean(r.in_draft_box),
    machine_ready: Boolean(r.machine_ready),
  };
}

function humanBoardView(board, north) {
  const b = board && typeof board === "object" ? board : null;
  const felt = feltLoopView(b, north);
  if (!felt.board_ok) {
    return {
      ok: false,
      headline: felt.strip_headline,
      text: felt.strip_headline,
      need_you: [],
      bot_doing: [],
      copy_title: "",
      you_do: "",
      felt_loop: felt,
      human_draft_box_count: 0,
      machine_ready_count: 0,
    };
  }
  const needRaw = Array.isArray(b.need_you) ? b.need_you : [];
  const doing = Array.isArray(b.bot_doing) ? b.bot_doing : [];
  /* 「先别动」那 7 篇也按同一个口径排：人真要多发一篇时，看到的第一个就是下一篇最值的。 */
  const pickMod = pickModule();
  const need = pickMod && needRaw.some((r) => pickMod.valueOf(r).chars > 0)
    ? pickMod.rankRows(needRaw, { freshId: (b.north && b.north.new_ready_this_week && b.north.new_ready_this_week.id) || "" }).map((e) => e.row)
    : needRaw;
  function slim(row) {
    if (!row || typeof row !== "object") return null;
    return {
      id: String(row.id || ""),
      title: String(row.title || "").trim(),
      who: String(row.who || ""),
      status: String(row.status || ""),
    };
  }
  const needSlim = need.map(slim).filter(Boolean);
  const doingSlim = doing.map(slim).filter(Boolean);
  const lines = [];
  lines.push(felt.level_label);
  if (felt.strip_headline) lines.push(felt.strip_headline);
  /* 数据窗口在终端板上也要能读：「阅读 1」离开「发出 7 小时」这个前提就没人看得懂。 */
  if (felt.window_line) lines.push(felt.window_line);
  if (felt.you_do) {
    lines.push("");
    lines.push("你要做的：");
    lines.push(felt.you_do);
  }
  if (felt.manual_line) {
    lines.push("");
    lines.push(felt.manual_line);
  }
  const brokenRows = doingSlim.filter((row) => /箱里那版缺件/.test(String(row.status || "")));
  const restDoing = doingSlim.filter((row) => !/箱里那版缺件/.test(String(row.status || "")));
  if (felt.copy_title) {
    lines.push("");
    lines.push(felt.handoff_mode === "local" ? "这一篇（本机待发，未进草稿箱）：" : "优先标题（可复制搜草稿箱）：");
    lines.push(felt.copy_title);
    if (felt.handoff_why) lines.push("为什么是这篇：" + felt.handoff_why);
    /* 一句话摘要：终端板也要能回答「这篇讲什么」。缺摘要时说清是正文第一句。 */
    if (felt.handoff_brief) {
      lines.push((felt.handoff_brief_src === "draft" ? "一句话（正文第一句，这篇没填摘要）：" : "一句话：")
        + felt.handoff_brief);
    }
    if (felt.channel_line) lines.push(felt.channel_line);
  }
  /* 点在手的那篇若在箱里，从噪声里扣掉；若在本机（没进箱），箱里 9 篇全是噪声，不能白跳一篇。 */
  /* 扣掉点在手的那篇要按 id 扣，不能按「跳第一条」扣：
     排序把主推换成第 5 条以后，「跳第一条」就会把它自己又列一遍。
     箱外那篇不在 need_you 里，按 id 扣自然不会误删箱里的稿。 */
  const namedId = felt.handoff_id || "";
  const restNeed = needSlim.filter((row) => !namedId || row.id !== namedId);
  if (felt.noise_line) {
    lines.push("");
    lines.push(felt.noise_line + "：");
    for (const row of restNeed) lines.push("- 「" + (row.title || row.id) + "」");
  } else if (restNeed.length) {
    lines.push("");
    lines.push("等你发表的稿：");
    for (const row of restNeed) lines.push("- 「" + (row.title || row.id) + "」");
  }
  /* 缺件的稿已经点了名，不再混进「机器还在做」里数第二遍。 */
  if (brokenRows.length) {
    lines.push("");
    lines.push(felt.broken_line + "：");
    for (const row of brokenRows) lines.push("- 「" + (row.title || row.id) + "」");
  }
  if (restDoing.length) {
    lines.push("");
    lines.push("机器还在做的：");
    for (let j = 0; j < Math.min(5, restDoing.length); j += 1) {
      const row = restDoing[j];
      lines.push("- 「" + (row.title || row.id) + "」" + (row.status ? " · " + row.status : ""));
    }
  }
  if (felt.wip_line) {
    lines.push("");
    lines.push(felt.wip_line);
  }
  if (felt.next_unlock) {
    lines.push("");
    lines.push("下一解锁：" + felt.next_unlock);
  }
  return {
    ok: true,
    headline: felt.strip_headline,
    you_do: felt.you_do,
    copy_title: felt.copy_title,
    need_you: needSlim,
    bot_doing: doingSlim,
    human_draft_box_count: needSlim.length,
    machine_ready_count: Number(b.machine_ready_count || 0),
    felt_loop: felt,
    text: lines.join("\n").trim(),
  };
}

/** 第 137 轮（第八轮走查 G-06）：「待发」全站唯一定义 + 逐篇状态清单。
 * 待发 = 可发但未发：draft_box（已进微信草稿箱）+ local_ready（本机已排版/本机待发）。
 * 其余状态照样列出来（缺件 / 还在写 / 已发布 / 已从草稿箱移除），但绝不计进「待发」数。
 * 看板、欢迎页主按钮、指挥台、今日卡都消费同一个函数 —— 全站只有一个数。 */
function pendingStateOf(r) {
  const row = r && typeof r === "object" ? r : {};
  const who = String(row.who || "");
  const st = String(row.status || "");
  if (/已从草稿箱移除/.test(st)) return { state: "removed", label: "已从草稿箱移除", bucket: "done" };
  if (/已发布/.test(st) || who === "done") return { state: "published", label: "已发布", bucket: "done" };
  if (/已在微信草稿箱/.test(st)) return { state: "draft_box", label: "已进微信草稿箱", bucket: "pending" };
  if (/本机已排版|本机待发/.test(st)) return { state: "local_ready", label: "本机已排版", bucket: "pending" };
  if (/缺件|审稿没过/.test(st)) return { state: "broken", label: "缺件", bucket: "blocked" };
  if (who === "you") return { state: "draft_box", label: "已进微信草稿箱", bucket: "pending" };
  return { state: "writing", label: "还在写", bucket: "writing" };
}

function pendingInventory(board) {
  const b = board && typeof board === "object" ? board : {};
  let rows = Array.isArray(b.articles) ? b.articles.slice() : [];
  if (!rows.length) {
    const push = (list) => { if (Array.isArray(list)) rows = rows.concat(list); };
    push(b.need_you); push(b.bot_doing); push(b.done);
  }
  const items = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const st = pendingStateOf(r);
    const id = String(r.id || "");
    if (!id && !r.title) continue;
    items.push({
      id: id,
      title: String(r.title || id || "未命名").trim(),
      state: st.state,
      label: st.label,
      bucket: st.bucket,
      raw_status: String(r.status || ""),
      detail: String(r.detail || ""),
      you_do: String(r.you_do || ""),
    });
  }
  const order = { pending: 0, blocked: 1, writing: 2, done: 3 };
  items.sort((a, b2) => (order[a.bucket] - order[b2.bucket]));
  const pending = items.filter((x) => x.bucket === "pending");
  const count = (st) => items.filter((x) => x.state === st).length;
  const inv = {
    ok: true,
    total: pending.length,
    pending: pending,
    items: items,
    draft_box: count("draft_box"),
    local_ready: count("local_ready"),
    broken: count("broken"),
    writing: count("writing"),
    published: count("published"),
    removed: count("removed"),
  };
  inv.summary = "可发但未发：已进微信草稿箱 " + inv.draft_box + " · 本机已排版 " + inv.local_ready;
  return inv;
}

return {
  shortTitle: shortTitle,
  pickWorkbenchArticle: pickWorkbenchArticle,
  pendingInventory: pendingInventory,
  pendingStateOf: pendingStateOf,
  publishHandoff: publishHandoff,
  publishHandoffTitle: publishHandoffTitle,
  feltLoopView: feltLoopView,
  workbenchStripCopy: workbenchStripCopy,
  boardSafeRow: boardSafeRow,
  rendererSafeListRow: rendererSafeListRow,
  humanBoardView: humanBoardView,
};
});
