"use strict";

/**
 * 对话里的需求卡：**识别**与**呈形**的口径就这一个文件。
 *
 * 为什么要抽出来：卡片最容易变成「一个页面缩成一小块」—— 那就还是页面。
 * 这里只留三件事，且都是纯函数（门禁能直接测，不看 UI）：
 *   1) looksLikeRequest：这句话像不像一条需求（宁可多认，卡片可忽略）；
 *   2) draftFromText：这句话怎么变成卡片里的标题 + 正文（只搬字，不编造）；
 *   3) summary：一张单现在到哪一步（**只读标签/施工单/证据**，不做推断）。
 *
 * 桌面壳与 prove 脚本共用这一份：改口径只改这里。
 */

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotIssueCard = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  /* 「像一条需求」的词。带疑问的（吗/？/怎么）不算：那是在问，不是在要。
     否定式先摘掉再匹配，避免「不报错」这类把功能说成 bug。 */
  const REQ_SIGNALS = [
    "帮我", "给我", "加一个", "加个", "做一个", "做个", "改成", "换成", "补一个",
    "支持", "希望", "需求", "要能", "能不能做", "修一下", "坏了", "不生效",
    "点了没反应", "跑不起来", "报错", "优化一下", "整理成",
  ];
  const NEGATED = ["不报错", "不会失败", "不抛异常"];

  function stripNegated(text) {
    let s = String(text || "");
    for (const n of NEGATED) s = s.split(n).join(" ");
    return s;
  }

  function looksLikeRequest(text) {
    const raw = String(text || "").trim();
    if (raw.length < 8) return false;
    if (raw.length > 4000) return false;
    const s = stripNegated(raw);
    /* 纯提问不算需求：末尾问号 / 「吗」「怎么」开头且没有要求词。 */
    const asks = /[?？]\s*$/.test(s) || /^(怎么|为什么|为啥|是不是|能不能|可以吗)/.test(s);
    const hit = REQ_SIGNALS.some((w) => s.indexOf(w) !== -1);
    if (!hit) return false;
    if (asks && !/(帮我|给我|加一个|做一个|改成|补一个|修一下)/.test(s)) return false;
    return true;
  }

  /* 对话里还有真正的 Bot 在接活：用户说「帮我做一个公众号贴图」「帮我写篇稿」是
     给当前 Bot 的任务，不该被识别成产品需求再弹一张需求卡。只有在话里明确指向
     BitBot 自身的页面 / 功能 / 体验，或用户显式说「提需求 / 需求：」时，才自动挂卡；
     其余情况仍可走输入框 ＋ →「提需求」显式入口。 */
  const PRODUCT_SIGNALS = /(页面|界面|按钮|入口|卡片|工作台|对话框|对话界面|设置|菜单|侧栏|侧边栏|导航|弹窗|输入框|列表|筛选|搜索|功能|体验|布局|样式|排版|显示|不生效|点了没反应|报错|崩溃|bug|修复|需求|建单|提需求)/i;

  function looksLikeProductRequest(text) {
    const raw = String(text || "").trim();
    if (!raw || !looksLikeRequest(raw)) return false;
    return PRODUCT_SIGNALS.test(raw);
  }

  /* 只搬用户原话：标题取第一个非空行（去掉列表符号，压成一句短标题 ≤24 字），正文是全文（≤4000）。
     大段提问直接当标题会被 GitHub / 侧栏截成半句话；标题只留首句，细节留在正文里。
     不替人扩写验收标准 —— 那是分工那一棒的事。 */
  function draftFromText(text) {
    const body = String(text || "").trim().slice(0, 4000);
    const firstLine = body.split("\n").map((l) => l.trim()).filter(Boolean)[0] || "";
    let first = firstLine.replace(/^[-*+·\d.、)\s]+/, "").trim();
    first = first.split(/[。！？!?]/)[0].trim();
    const title = first.length > 24 ? first.slice(0, 24).trim() : first;
    return { title, body };
  }

  /* 内容侧需求：标题/正文说的是文章、成稿、公众号这类事时，分工不该沿用研发四棒
     （产品/架构/实现/验证），也不该把用户往 GitHub 上带。纯函数，两处界面共用。 */
  function isContentIssue(issue) {
    const it = issue || {};
    const text = String(it.title || "") + " " + String(it.body || "");
    return /文章|成稿|稿子|稿件|公众号|推文|选题|排版|封面|审校|主笔|写作|内容|草稿|发布|推文|长文|文案/.test(text);
  }
  function contentRoster() { return "选题 · 主笔 · 审校 · 排版"; }

  const BOT_STATE = {
    queued: "待接",
    planned: "已分工",
    building: "施工中",
    /* 第 104 轮：待验收（对标 todos.dev「待确认」）—— 证据已交、等验收，验收与关单分开。 */
    review: "待验收",
    "needs-info": "等你补",
    done: "已关",
  };
  const ROLE_CN = { product: "产品", arch: "架构", eng: "实现", qa: "验证" };

  function botLabel(labels) {
    const arr = (labels || []).map((l) => (typeof l === "string" ? l : l && l.name));
    return arr.find((n) => typeof n === "string" && n.indexOf("bot:") === 0) || "";
  }

  function stateOf(issue) {
    /* 兼容两种入参：labels 数组（老调用）或 issue 对象（带 state/labels）。
       已关以 GitHub 状态为准：CLOSED 时标签残留（building/queued）不代表还在办，
       否则对话卡会把已关单标成「开发中」还留着开工/关单按钮。 */
    const labels = Array.isArray(issue) ? issue : (issue && issue.labels) || [];
    if (!Array.isArray(issue) && String((issue && issue.state) || "").toUpperCase() === "CLOSED") {
      return { key: "done", text: BOT_STATE.done };
    }
    const bot = botLabel(labels);
    const key = bot ? bot.slice(4) : "";
    return { key, text: BOT_STATE[key] || (key ? key : "已建") };
  }

  function rosterOf(labels, issue) {
    if (issue && isContentIssue(issue)) return contentRoster();
    const arr = (labels || []).map((l) => (typeof l === "string" ? l : l && l.name));
    const roles = arr.filter((n) => typeof n === "string" && n.indexOf("role/") === 0).map((n) => n.slice(5));
    if (!roles.length) return "";
    return roles.map((r) => ROLE_CN[r] || r).join(" · ");
  }

  function evidenceBits(evidence) {
    const s = String(evidence || "");
    if (!s) return { commit: "", gates: 0, changed: 0 };
    const commit = (/\"commit\"\s*:\s*\"([0-9a-f]{7,40})\"/.exec(s) || [])[1] || "";
    const gates = (s.match(/\"(pass|fail)\"\s*:/g) || []).length;
    const changed = (/\"changed\"\s*:\s*\[([\s\S]*?)\]/.exec(s) || ["", ""])[1].split(",").filter((x) => x.trim()).length;
    return { commit, gates: gates ? Math.round(gates / 2) : 0, changed };
  }

  /* 卡片详情区的几行话 —— 每一行都必须能在数据里找到出处。
     workorder 只有「有/没有 + 路径」，不把整张施工单塞进对话。 */
  function summary(issue) {
    const it = issue || {};
    const lines = [];
    const st = stateOf(it);
    lines.push("状态：" + st.text);
    const roster = rosterOf(it.labels, it);
    if (roster) lines.push("分工：" + roster);
    if (it.workorder) {
      lines.push("施工单：已有（harness/reports/issue-queue/" + it.number + ".md）");
    } else if (st.key !== "done" && it.labels && botLabel(it.labels) === "bot:queued") {
      /* 已关单不再挂「巡检扫到才会落」这种待办承诺：#52/#51 是 CLOSED 但标签残留
         queued、且从未落施工单，照 queued 口径会在已关卡上写一句还在排队。 */
      lines.push("施工单：还没出（巡检扫到才会落）");
    }
    const bits = evidenceBits(it.evidence);
    if (bits.commit) {
      lines.push("证据：" + bits.commit + (bits.gates ? " · 门禁 " + bits.gates + " 组" : "") + (bits.changed ? " · 改动 " + bits.changed + " 个文件" : ""));
    }
    return lines;
  }

  const GROUPS = [
    { key: "todo", text: "待接" },
    { key: "doing", text: "施工中" },
    { key: "review", text: "待验收" },
    { key: "blocked", text: "等你补" },
    { key: "done", text: "已关" },
  ];

  /* 五态分组（对标 todos.dev 看板：待开始 / 执行中 / 待确认 / 已完成；第 104 轮补「待验收」）。
     只做归类，不推断：口径与 stateOf 同源；返回四个桶，保持输入顺序。
     planned/building 都算「施工中」；review 单独「待验收」（第 104 轮，对标 todos「待确认」）；
     needs-info 单独「等你补」；未知开放态落待接。CLOSED 优先 done。 */
  function groupsOf(issues) {
    const buckets = { todo: [], doing: [], review: [], blocked: [], done: [] };
    for (const it of issues || []) {
      const st = stateOf(it);
      let key = "todo";
      if (st.key === "done") key = "done";
      else if (st.key === "planned" || st.key === "building") key = "doing";
      else if (st.key === "review") key = "review";
      else if (st.key === "needs-info") key = "blocked";
      buckets[key].push(it);
    }
    return buckets;
  }

  return {
    REQ_SIGNALS,
    PRODUCT_SIGNALS,
    BOT_STATE,
    ROLE_CN,
    GROUPS,
    looksLikeRequest,
    looksLikeProductRequest,
    draftFromText,
    stateOf,
    groupsOf,
    rosterOf,
    isContentIssue,
    contentRoster,
    summary,
    evidenceBits,
    botLabel,
  };
});
