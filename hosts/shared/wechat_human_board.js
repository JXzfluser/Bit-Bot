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

function publishHandoffTitle(board) {
  const art = pickWorkbenchArticle(board);
  if (!art) return "";
  const need = board && Array.isArray(board.need_you) ? board.need_you : [];
  if (!need.length) return "";
  /* 箱里可能压着十几篇：先推「这一周刚推到待发」的那一篇。
     Bot 这周交了什么，人就该先审什么；旧稿留在噪声里，别抢这次审批。 */
  const fresh = board && board.north && board.north.new_ready_this_week;
  const freshId = fresh && fresh.id ? String(fresh.id) : "";
  if (freshId) {
    const hit = need.find((r) => r && String(r.id) === freshId);
    if (hit) return String(hit.title || hit.id).trim();
  }
  return String(art.title || "").trim();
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
     缺 north 时永远判不到 L3 —— 人发完点一下，界面还停在 L2。 */
  const n = north && typeof north === "object"
    ? north
    : (b && b.north && typeof b.north === "object" ? b.north : {});
  const published = Number(n.published_this_week) || 0;
  const reads = Number(n.reads_n) || 0;
  const need = b && Array.isArray(b.need_you) ? b.need_you : [];
  const doing = b && Array.isArray(b.bot_doing) ? b.bot_doing : [];
  const boardOk = Boolean(b && b.ok !== false);
  const copyTitle = boardOk ? publishHandoffTitle(b) : "";
  const waiting = need.length;
  const others = Math.max(0, waiting - (copyTitle ? 1 : 0));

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
  } else if (boardOk && waiting > 0 && copyTitle) {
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
    stripHeadline = readVal > 0
      ? "本周闭环 " + published + " 篇 · 阅读 " + readVal + (waiting > 0 ? "，箱里还有 " + waiting + " 篇" : "")
      : (waiting > 0
        ? "本周已闭环 " + published + " 篇；箱里还有 " + waiting + " 篇"
        : "本周已有阅读回填；可发下一篇或复盘");
    stripDetail = (published ? "本周已发 " + published + " 篇" : "已有阅读样本")
      + (noiseLine ? " · " + noiseLine : "");
    youDo = waiting > 0 ? "公众号后台 → 草稿箱 → 搜下一标题 → 发表，发完点「我已在后台发表」。" : "";
    welcomeCta = "进入内容工作台 · 看回填";
    primaryCta = welcomeCta;
  } else if (level === 3) {
    /* 人已经做完他那一步，机器也记上了；现在缺的是「读了多少」这一个人话数字。
       条子只说这件事，不再重复喊「去发表」—— 那已经完成了。 */
    const latest = (b && b.north && b.north.latest_published) || null;
    stripHeadline = "本周已发 " + published + " 篇，还差一次阅读回填";
    /* 箱里还有几篇已就绪是另一条事实，别让它消失：回填完就能接着发下一篇。 */
    stripDetail = (latest && latest.title ? "「" + latest.title + "」已发出" : "")
      + (noiseLine ? (latest && latest.title ? " · " : "") + noiseLine : "");
    youDo = "公众号后台 → 内容管理 → 看这篇的阅读数，填进下面这一栏。";
    welcomeCta = "进入内容工作台 · 回填阅读";
    primaryCta = welcomeCta;
  } else if (level === 2) {
    stripHeadline = "本周北极星卡在人发：先发这一篇";
    stripDetail = "「" + copyTitle + "」" + (noiseLine ? " · " + noiseLine : "");
    /* you_do 只写「这一步你要做什么」。箱里还有几篇是另一条事实，
       由 noise_line 单独承载 —— 两边都拼一遍，界面上就会出现同一句「另有 N 篇在箱」两次。 */
    youDo = "公众号后台 → 草稿箱 → 搜优先标题 → 核对 → 发表。";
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

  return {
    level: level,
    level_label: levelLabel,
    next_unlock: nextUnlock,
    primary_cta: primaryCta,
    welcome_cta: welcomeCta,
    copy_title: copyTitle,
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

function workbenchStripCopy(board, north) {
  const felt = feltLoopView(board, north);
  /* 「这篇」是谁，取决于这一步要人做什么：
     · 要回填阅读 → 刚发出去的那篇（此时 need_you 里那 8 篇不是这一步的对象）
     · 已经回填完 → 箱里的下一篇（主键「复制正文」要带走的正是它） */
  const nextUp = pickWorkbenchArticle(board && typeof board === "object" ? board : {});
  const article = felt.needs_reads && felt.latest_published && felt.latest_published.id
    ? { id: String(felt.latest_published.id), title: String(felt.latest_published.title || ""), who: "done" }
    : nextUp;
  if (!felt.board_ok) {
    return {
      headline: felt.strip_headline,
      detail: "",
      youDo: "",
      article: null,
      copyTitle: "",
      level: felt.level,
      levelLabel: felt.level_label,
      noiseLine: "",
      welcomeCta: felt.welcome_cta,
      primaryCta: felt.primary_cta,
      needsReads: Boolean(felt.needs_reads),
      canAttest: Boolean(felt.can_attest),
      readsN: felt.reads_n || 0,
    };
  }
  return {
    headline: felt.strip_headline,
    detail: felt.strip_detail,
    youDo: felt.you_do,
    article: felt.level === 2 || (article && article.id) ? article : article,
    copyTitle: felt.copy_title,
    level: felt.level,
    levelLabel: felt.level_label,
    noiseLine: felt.noise_line,
    welcomeCta: felt.welcome_cta,
    primaryCta: felt.primary_cta,
    needsReads: Boolean(felt.needs_reads),
    canAttest: Boolean(felt.can_attest),
    readsN: felt.reads_n || 0,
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
  const need = Array.isArray(b.need_you) ? b.need_you : [];
  const doing = Array.isArray(b.bot_doing) ? b.bot_doing : [];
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
  if (felt.you_do) {
    lines.push("");
    lines.push("你要做的：");
    lines.push(felt.you_do);
  }
  if (felt.copy_title) {
    lines.push("");
    lines.push("优先标题（可复制搜草稿箱）：");
    lines.push(felt.copy_title);
  }
  if (felt.noise_line) {
    lines.push("");
    lines.push(felt.noise_line + "：");
    for (let i = 1; i < needSlim.length; i += 1) {
      lines.push("- 「" + (needSlim[i].title || needSlim[i].id) + "」");
    }
  } else if (needSlim.length > 1) {
    lines.push("");
    lines.push("等你发表的稿：");
    for (let i = 0; i < needSlim.length; i += 1) {
      lines.push("- 「" + (needSlim[i].title || needSlim[i].id) + "」");
    }
  }
  if (doingSlim.length) {
    lines.push("");
    lines.push("机器还在做的：");
    for (let j = 0; j < Math.min(5, doingSlim.length); j += 1) {
      const row = doingSlim[j];
      lines.push("- 「" + (row.title || row.id) + "」" + (row.status ? " · " + row.status : ""));
    }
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

return {
  shortTitle: shortTitle,
  pickWorkbenchArticle: pickWorkbenchArticle,
  publishHandoffTitle: publishHandoffTitle,
  feltLoopView: feltLoopView,
  workbenchStripCopy: workbenchStripCopy,
  boardSafeRow: boardSafeRow,
  rendererSafeListRow: rendererSafeListRow,
  humanBoardView: humanBoardView,
};
});
