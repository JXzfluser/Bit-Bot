/*
 * task_view.js — P1 批 3:指挥台「任务视图」的**唯一一份**实现。
 *
 * 为什么单独一个文件(而不是继续住在渲染层里):
 *   方案 docs/design/p1-task-axis-and-mobile-command.md §3.2.2 定死了「聚合逻辑只留一份」。
 *   桌面指挥台要出清单,手机的 GET /v1/tasks 也要出清单 —— 两边必须是**同一批**任务,
 *   否则用户看到「桌面上在跑、手机上没有」这种分叉,而分叉一旦出现就没人知道该信谁。
 *
 * 一条红线(**不许平行数据源**):
 *   · Task 实体只有 data/desktop/tasks.json 一份(product_surface.js 的 loadTasks/listTasks);
 *   · 转录只有 data/desktop/rooms.json 一份(product_surface.js 的 roomsStoreStatus);
 *   · 聚合逻辑只有本文件这一份(index.html 的渲染层已改成委派,门禁盯着不许出现第二份)。
 *   本文件**不读盘、不写盘、不碰 Electron** —— 它只把「已经读出来的 rooms + task 记录」
 *   算成一张清单。读盘是调用方的事(Node 侧走 surface,浏览器侧走 IPC)。
 *
 * 形态:UMD(照抄 hosts/shared/client_core/reducer.js 的写法)——
 *   浏览器端 <script src="../shared/task_view.js">  ⇒ window.__bitbotTaskView
 *   Node 端   require("./task_view")               ⇒ module.exports
 *   两条路拿到的是**同一个对象** ⇒ 桌面与手机不可能算出两份不同的清单。
 *
 * 里面搬过来的两个函数是**原样搬**的(hosts/desktop/index.html 的 B-8 指挥台脚本块):
 *   cmdMergeTaskRecords / aggregateCommandTasks
 * 它们只依赖彼此 + JS 内建(Array/String/Number/localeCompare)⇒ 没有隐式闭包依赖,
 * 搬走不会丢任何东西。
 */
(function () {
"use strict";

/**
 * 把 Task 实体(B-8 批 4)合并进聚合结果。
 * 为什么需要它:转录只留**最后 200 条** ⇒ 长任务会被滚出视野;
 * Task 实体单独记着「这批是什么、什么状态」⇒ 跨会话还认得。
 * 规则:
 *   ① 状态**以 Task 实体为准**(它是显式的,不是从转录推的);
 *   ② Task 里有、聚合里没有的 ⇒ 补一张「仅记录」卡(转录已滚出)。
 *
 * 【P1 批 3.5 修掉的真缺陷 —— 调用顺序】
 *   本函数**必须**在「从转录建卡」**之后**调用。
 *   之前的写法是 `tasks = cmdMergeTaskRecords([], taskRecords)` —— 也就是
 *   **拿一张空表去合并**:
 *     · 第一个循环(把 record 的 state/task/title 盖到卡上)遍历的是空表
 *       ⇒ 一次都没生效 ⇒ 从转录建出来的卡 state 永远是空串;
 *     · 第二个循环(补「仅记录」卡)也因此认为「这张 task_sig 没人认领」
 *       ⇒ **每一条 Task 记录都被 push 成一张额外的卡**。
 *   ⇒ 结果:同一个 task_sig 在指挥台出现**两张卡**(一张从转录推导、
 *     一张「仅记录」),而且用户真正操作的那张卡 state 是空的。
 *   修法:把合并挪到建卡之后(见 aggregateCommandTasks)。
 *   —— 这条是**聚合端**的顺序问题,不是写端少写了 task_sig:
 *     写端(orchestrateRoom 的两条 bot_reply)本来就带 task_sig,
 *     补写端也补不出「合并」这一步 ⇒ 只补写端,两张卡照样在。
 */
function cmdMergeTaskRecords(tasks, records, roomById) {
  var list = Array.isArray(records) ? records : [];
  var rooms = roomById || {};
  if (!list.length) return tasks;
  var byId = {};
  for (var i = 0; i < list.length; i++) {
    var r = list[i] || {};
    if (r.id) byId[r.id] = r;
  }
  for (var j = 0; j < tasks.length; j++) {
    var t = tasks[j];
    var rec = byId[t.task_sig];
    if (!rec) continue;
    t.persisted = true;
    if (rec.state) t.state = rec.state;
    if (rec.task && !t.task) t.task = rec.task;
    if (rec.title && !t.task_title) t.task_title = rec.title;
    /* 第 134 轮（第七轮走查 P0-2）：终态判「成功 / 没跑通」要看 stages 与交回数 ——
       实体里的这几项必须并进卡，否则转录滚出后失败原因就丢了。 */
    if (Array.isArray(rec.stages) && rec.stages.length && !(t.stages && t.stages.length)) t.stages = rec.stages;
    if (rec.deliverable && !t.deliverable) t.deliverable = rec.deliverable;
    if (rec.reason && !t.reason) t.reason = rec.reason;
  }
  for (var k = 0; k < list.length; k++) {
    var rec2 = list[k] || {};
    if (!rec2.id) continue;
    var seen = false;
    for (var m = 0; m < tasks.length; m++) {
      if (tasks[m].task_sig === rec2.id) { seen = true; break; }
    }
    if (seen) continue;
    tasks.push({
      room_id: String(rec2.room_id || ""), room_exists: !!rooms[String(rec2.room_id || "")], room_title: "",
      steps: [], members: [], member_refs: [], needs_you: null, report: null,
      deliverables: [], task: String(rec2.task || ""),
      task_title: String(rec2.title || rec2.task || ""),
      task_sig: rec2.id, partial: false,
      total: Number(rec2.total || 0), returned: Number(rec2.returned || 0),
      stages: Array.isArray(rec2.stages) ? rec2.stages : [],
      deliverable: rec2.deliverable || null,
      reason: String(rec2.reason || ""),
      at: String(rec2.updated_at || ""), persisted: true, archived: true,
      state: String(rec2.state || ""),
    });
  }
  return tasks;
}

/* ---------------------------------------------------------------------------
 * 第 134 轮（第七轮价值走查 P0-2）：任务终态统一口径 —— **唯一一份**。
 *
 *   成功   success  —— state=done 且真交回了可用产出（条数够：returned >= total；
 *                       没写条数的老记录按 state 为准）
 *   没跑通 failed   —— state=done 但没交够 / cancelled / 已答未出产物
 *   在跑   running  —— 桶 working
 *   等你   waiting_for_you —— 桶 needs_you（等你拍板）
 *   （waiting 桶 = queued，「等待」）
 *
 * 之前的问题：Task 实体只要 final_report 就写 state=done ⇒ 0/1 份的失败批次也
 * 被算进「已完」；指挥台顶部说「2 件已完」、任务行却写「未完成 · 已交回 0/1」，
 * 群头部胶囊又按 state=done 数出「2 件已完成」—— 三处各算各的。
 * 现在三处都读 taskOutcomeOf()：顶部、任务行、胶囊不可能再各说各话。
 * ------------------------------------------------------------------------- */
function taskDelivered(t) {
  if (!t) return false;
  var total = Number(t.total || 0);
  if (total > 0) {
    var returned = Number(t.returned || 0);
    return returned > 0 && returned >= total;
  }
  return true; /* 老数据/非配额任务没写条数 ⇒ 以 state=done 为准，不冤枉 */
}

function taskOutcomeOf(t) {
  if (!t) return "queued";
  var st = String(t.state || "");
  var bucket = String(t.bucket || "");
  if (bucket === "closed" || st === "done" || st === "cancelled" || st === "answered") {
    if (st === "cancelled" || st === "answered") return "failed";
    /* 有 Task 实体看 state=done；转录直接推导出来的收口卡没有 state，但有 final_report。 */
    if ((st === "done" || (!st && t.report)) && taskDelivered(t)) return "success";
    return "failed";
  }
  if (bucket === "working" || st === "running") return "running";
  if (bucket === "needs_you" || st === "waiting" || t.needs_you) return "waiting_for_you";
  return "queued";
}

/** 失败的一句话原因：取第一根没过闸的棒（人名 + 原因），把内部协议词换成人话。 */
function cleanOutcomeReason(raw) {
  return String(raw || "")
    .replace(/【交接】\s*四行/g, "结尾说明")
    .replace(/——\s*下一棒只看这四行开工/g, "")
    .replace(/下一棒/g, "下一步")
    .replace(/本棒/g, "这一步")
    .replace(/【交接】/g, "")
    .replace(/坏链接/g, "链接打不开")
    .replace(/收尾说明/g, "结尾说明")
    .replace(/交付内容/g, "交回的内容")
    .replace(/交付物/g, "交回的内容")
    .replace(/\s+/g, " ")
    .trim();
}

function plainStageReason(s) {
  var code = String((s && s.code) || "");
  var reason = cleanOutcomeReason((s && s.reason) || code);
  if (code === "too_many_items") return "交回的条目超出了上限";
  if (code === "missing_handoff") return "末尾缺结尾说明";
  if (code === "claimed_items_mismatch") return "说交回的数量和实际数量对不上";
  if (code === "broken_urls") return "有链接打不开";
  return reason;
}

function taskOutcomeReason(t) {
  if (taskOutcomeOf(t) !== "failed") return "";
  var st = String((t && t.state) || "");
  if (st === "cancelled") return cleanOutcomeReason(t && t.reason) || "你停掉了这一步";
  if (st === "answered") return "你答了，但还没收到可用产物";
  var stages = Array.isArray(t && t.stages) ? t.stages : [];
  for (var i = 0; i < stages.length; i++) {
    var s = stages[i] || {};
    if (s.pass === false || s.ok === false) {
      var r = plainStageReason(s)
        .replace(/（[^（）]*）/g, "")
        .replace(/\([^()]*\)/g, "")
        .trim();
      /* 一句话：在第一个破折号 / 句号处收住，别把半截括号解释贴给用户。 */
      var cut = r.split(/——|。|；|（/)[0].trim();
      if (cut) r = cut;
      if (r) return (s.name ? String(s.name) + "：" : "") + (r.length > 48 ? r.slice(0, 48) + "…" : r);
    }
  }
  var total = Number((t && t.total) || 0), returned = Number((t && t.returned) || 0);
  if (total > 0) return "只交回 " + returned + "/" + total + " 份，没有可用产物";
  return "没交出可用产物";
}

/** 一组任务的终态统计（顶部口径 / 胶囊共用的同一把尺子）。 */
function outcomeStats(tasks) {
  var list = Array.isArray(tasks) ? tasks : [];
  var out = { total: list.length, success: 0, failed: 0, running: 0, waiting_for_you: 0, queued: 0 };
  for (var i = 0; i < list.length; i++) {
    var o = taskOutcomeOf(list[i]);
    if (Object.prototype.hasOwnProperty.call(out, o)) out[o] += 1;
    else out.queued += 1;
  }
  return out;
}

function aggregateCommandTasks(rooms, taskRecords) {
  var tasks = [];
  var list = Array.isArray(rooms) ? rooms : [];
  var roomById = {};
  for (var bi = 0; bi < list.length; bi++) {
    if (list[bi] && list[bi].id) roomById[String(list[bi].id)] = list[bi];
  }
  /* 【P1 批 3.5】task_sig ⇒ 卡片。
     task_sig 是这批任务的**幂等键**(product_surface 的 taskSig = <room_id>|<message_id>)
     ⇒ 同一个号永远是**同一批任务** ⇒ 只能有一张卡。
     之前的写法是「每来一行就新开一张卡」⇒ 同一个号在指挥台出现两张卡:
       · 改向(force 重跑)会写**第二批同号**的行(同号、同一批,不是新任务);
       · 交接回执带着同号的行落在 final_report 之后(那一批已经收口了)。
     现在:有号的行落到**同号那张卡**上;没号的行接着当前那张(旧行为)。 */
  var bySig = {};
  for (var i = 0; i < list.length; i++) {
    var room = list[i] || {};
    var tr = Array.isArray(room.transcript) ? room.transcript : [];
    var cur = null;
    function fresh(row) {
      return {
        room_id: String((row && row.room_id) || room.id || ""),
        room_exists: true,
        room_title: String(room.title || ""),
        steps: [], members: [], member_refs: [], needs_you: null, report: null,
        deliverables: [], task: "", task_title: "", task_sig: "",
        partial: false, total: 0, returned: 0, at: "",
      };
    }
    /* 这一行该落到哪张卡上:
       · 有号 ⇒ 同号就是同一张卡(还没有就现开一张);
       · 没号 ⇒ 接着当前这张(连续几行没号 ⇒ 同一批,旧行为不变)。 */
    function cardFor(sig, row) {
      if (sig) {
        var hit = bySig[sig];
        if (hit) { cur = hit; return hit; }
        if (!cur || (cur.task_sig && cur.task_sig !== sig)) {
          cur = fresh(row);
          tasks.push(cur);
        }
        cur.task_sig = sig;
        bySig[sig] = cur;
        return cur;
      }
      if (!cur) { cur = fresh(row); tasks.push(cur); }
      return cur;
    }
    for (var j = 0; j < tr.length; j++) {
      var row = tr[j];
      if (!row || !row.kind) continue;
      var k = row.kind;
      if (k === "bot_reply" || k === "bot_reply_error") {
        // 换了 task_sig ⇒ 那是**另一批**任务 ⇒ 收尾上一批,另起一组。
        // (批 3 之后 bot_reply 带 task_sig ⇒ 分组可以精确到批次,
        //  不用再靠"同一个群就算同一批"这种粗判。)
        var rsig = String(row.task_sig || "");
        if (cur && rsig && cur.task_sig && cur.task_sig !== rsig) cur = null;
        cur = cardFor(rsig, row);
        var nm = String(row.name || row.bot_id || row.speaker || "");
        cur.steps.push({
          name: nm,
          bot_id: String(row.bot_id || row.speaker || ""),
          ok: k === "bot_reply",
          text: String(row.text || ""),
          error: String(row.error || ""),
          at: String(row.at || ""),
        });
        if (nm && cur.members.indexOf(nm) < 0) cur.members.push(nm);
        /* 【批次 15】members 只装**名字** ⇒ 名字不是身份：两个同名 bot 会塌成一个，
           而且下游拿名字当键去查 id 就会查不到（成员区「在跑」状态算不出来）。
           ⇒ 另存一份带 id 的引用（member_refs），**按 id 去重**（同名不同人算两个人）。
           members 保持原样（向后兼容：老的消费者 join("、") 还在用）。 */
        var bid2 = String(row.bot_id || row.speaker || "");
        if (bid2) {
          var seenRef = false;
          for (var mr = 0; mr < cur.member_refs.length; mr++) {
            if (String(cur.member_refs[mr].id) === bid2) { seenRef = true; break; }
          }
          if (!seenRef) cur.member_refs.push({ id: bid2, name: nm || bid2 });
        }
        if (!cur.at) cur.at = String(row.at || "");
        continue;
      }
      if (k === "confirm_request") {
        var csig = String(row.task_sig || "");
        if (cur && csig && cur.task_sig && cur.task_sig !== csig) cur = null;
        cur = cardFor(csig, row);
        cur.needs_you = {
          question: String(row.question || ""),
          candidates: Array.isArray(row.candidates) ? row.candidates : [],
          at: String(row.at || ""),
          /* 谁在等：群里真正停下来问人的是这一位。指挥台要用它把「等你拍板」
             只标在当事人身上，而不是把同一批任务里的 6 个成员全标红。 */
          bot_id: String(row.bot_id || ""),
          name: String(row.name || ""),
        };
        cur.task = String(row.task || "");
        // 空号**不许**把已有的号擦掉(批 3.5):擦掉 ⇒ 这张卡与 Task 实体对不上
        // ⇒ 实体又被当成新卡 push 一份 ⇒ 同一个号两张卡。
        if (csig) cur.task_sig = csig;
        cur.at = String(row.at || cur.at);
        continue;
      }
      if (k === "final_report") {
        var fsig = String(row.task_sig || "");
        if (cur && fsig && cur.task_sig && cur.task_sig !== fsig) cur = null;
        cur = cardFor(fsig, row);
        cur.report = row;
        cur.task = String(row.task || "");
        cur.task_title = String(row.task_title || "");
        if (fsig) cur.task_sig = fsig;
        cur.responders = Array.isArray(row.responders) ? row.responders : [];
        cur.partial = row.partial === true;
        cur.total = Number(row.total || 0);
        cur.returned = Number(row.returned || 0);
        var arts = Array.isArray(row.artifacts) ? row.artifacts.slice() : [];
        if (row.deliverable) arts.push(row.deliverable);
        cur.deliverables = arts;
        cur.at = String(row.at || cur.at);
        cur = null;
      }
    }
  }
  /* 【P1 批 3.5】合并 Task 实体 —— **必须在建卡之后**。
     放在建卡之前(旧写法)⇒ 合并作用在一张空表上:
       · record 的 state/task/title 一次都没盖到卡上 ⇒ 卡 state 永远是空串;
       · 「这张 task_sig 没人认领」⇒ 每条 Task 记录都被当成新卡 push 进去
       ⇒ 同一个 task_sig 出现两张卡(一张从转录推导、一张「仅记录」)。
     放在建卡之后 ⇒ 有 task_sig 的卡**就地**被 Task 实体盖上状态,
     只有「转录真的滚出去了」的记录才补一张「仅记录」卡(这才是它的本意)。 */
  tasks = cmdMergeTaskRecords(tasks, taskRecords, roomById);
  /* 答复判定只在这里做**一次**（2026-12-05）。
     以前它在桌面渲染层（command_center 的 cmdSettleAnsweredNeeds），
     Node/手机侧没有 ⇒ 同一份数据算出两份清单：桌面 0 件待你、task_view 7 件。
     判据也简单：这一问之后，这个群里有人发过言 ⇒ 已经答过。
     （Task 实体有了 answered 之后这条是兜底：处理「有转录、没记录」的老卡。） */
  var userRowsByRoom = {};
  for (var ur = 0; ur < rooms.length; ur++) {
    var uro = rooms[ur] || {};
    var utr = Array.isArray(uro.transcript) ? uro.transcript : [];
    var arr = [];
    for (var uj = 0; uj < utr.length; uj++) {
      var urow = utr[uj] || {};
      if (String(urow.kind || "") !== "user") continue;
      var uat = Date.parse(String(urow.at || ""));
      if (!isFinite(uat)) continue;
      arr.push({ at: uat, text: String(urow.text || "") });
    }
    if (arr.length) userRowsByRoom[String(uro.id || "")] = arr;
  }
  for (var t = 0; t < tasks.length; t++) {
    var x = tasks[t];
    var st0 = String(x.state || "");
    if ((st0 === "" || st0 === "waiting") && x.needs_you) {
      var qAt = Date.parse(String((x.needs_you && x.needs_you.at) || ""));
      var rows2 = userRowsByRoom[String(x.room_id || "")] || [];
      var hit = null;
      for (var ri3 = 0; ri3 < rows2.length; ri3++) {
        if (isFinite(qAt) && rows2[ri3].at > qAt && (!hit || rows2[ri3].at < hit.at)) hit = rows2[ri3];
      }
      if (hit) {
        x.state = "answered";
        x.answered_at = new Date(hit.at).toISOString();
        x.answer = String(hit.text || "").slice(0, 500);
      }
    }
    // Task 实体的状态**优先**于从转录推出来的 —— 它是显式写下的。
    var st = String(x.state || "");
    /* answered = 「当时答过了、但那一轮没收口」（历史遗留：state 从没被写回来）。
       它属于已结案：不该再占「要你拍板」的位置，但也**不是** done（没有产物）。
       卡片上另挂一个「已答未出产物」的标签，别让「已完」冒充「做成了」。 */
    if (st === "done" || st === "cancelled" || st === "answered") x.bucket = "closed";
    else if (st === "waiting") x.bucket = "needs_you";
    else if (st === "running") x.bucket = "working";
    else if (x.needs_you) x.bucket = "needs_you";
    else if (x.report) x.bucket = "closed";
    else if (x.steps.length) x.bucket = "working";
    else x.bucket = "waiting";
    /* 第 134 轮：终态口径唯一来源（成功 / 没跑通 / 在跑 / 等你 / 等待）。 */
    x.outcome = taskOutcomeOf(x);
    x.outcome_reason = taskOutcomeReason(x);
  }
  tasks.sort(function (a, b) { return String(b.at || "").localeCompare(String(a.at || "")); });
  return tasks;
}

/* ---------------------------------------------------------------------------
 * 下面这些是 P1 批 3 新增的**投影**与**寻址契约**。
 * 它们不是第二份聚合 —— 聚合仍然只有上面那一个函数;这里只做
 *   「把一张聚合结果里的任务,投影成手机端要的那份 JSON」以及
 *   「task_sig 怎么在 URL 里寻址」(批 4 的四条路由直接用它,不许再抄一遍)。
 * ------------------------------------------------------------------------- */

/**
 * 一条聚合结果 → 手机端清单里的一项(方案 §3.2.1 写死的形状)。
 *
 * 字段口径(每一条都对着产品的既有规则来,不许端上自己猜):
 *   · title     —— 与桌面卡片标题**同一套**取值顺序(task_title → task → 首步文本 → 群名)。
 *   · bucket    —— 聚合里算好的四桶(needs_you / working / waiting / closed)。
 *   · state     —— Task 实体的状态;没有实体记录就是空串(**不编**一个状态出来)。
 *   · running   —— 「在跑」= 桶是 working。**不是**看 state:"running"
 *                   (Task 实体至今没有 running 态的写入方,见方案 R-12)。
 *   · can.*     —— 服务端算的能不能点,依据与桌面按钮**同一套**规则:
 *                   cancel 只在「桶=working 且有 task_sig」时给(桌面 index.html 同规则);
 *                   swap 只在**有成员的 bot_id** 时给(换人按钮挂在成员行上);
 *                   steer / replan 需要 task_sig(没有 sig 时 product_surface 会回
 *                   task_sig_required,与其给一个必然失败的动作,不如如实说不能)。
 */
function toTaskListItem(task, opts) {
  var t = task || {};
  var o = opts || {};
  var steps = Array.isArray(t.steps) ? t.steps : [];
  var members = Array.isArray(t.members) ? t.members : [];
  /* 【批次 15】带 id 的成员引用（同名不同人算两个人）。老字段 members 保留不动。 */
  var memberRefs = Array.isArray(t.member_refs) ? t.member_refs : [];
  var bucket = String(t.bucket || "");
  var sig = String(t.task_sig || "");
  var firstText = steps.length ? String((steps[0] || {}).text || "") : "";
  var title = String(t.task_title || t.task || firstText || t.room_title || "");
  var hasBotId = false;
  for (var i = 0; i < steps.length; i++) {
    if (String((steps[i] || {}).bot_id || "")) { hasBotId = true; break; }
  }
  var needs = t.needs_you
    ? {
        question: String(t.needs_you.question || ""),
        candidates: Array.isArray(t.needs_you.candidates) ? t.needs_you.candidates : [],
        at: String(t.needs_you.at || ""),
      }
    : null;
  return {
    task_sig: sig,
    room_id: String(t.room_id || ""),
    room_title: String(t.room_title || ""),
    bucket: bucket,
    outcome: taskOutcomeOf(t),
    outcome_reason: taskOutcomeReason(t),
    state: String(t.state || ""),
    title: title,
    task: String(t.task || ""),
    members: members.slice(),
    member_refs: memberRefs.map(function (r) {
      var row = r || {};
      return { id: String(row.id || ""), name: String(row.name || "") };
    }),
    steps: steps.map(function (s) {
      var row = s || {};
      return {
        name: String(row.name || ""),
        bot_id: String(row.bot_id || ""),
        ok: row.ok === true,
        text: String(row.text || ""),
        error: String(row.error || ""),
        at: String(row.at || ""),
      };
    }),
    needs_you: needs,
    total: Number(t.total || 0),
    returned: Number(t.returned || 0),
    partial: t.partial === true,
    running: bucket === "working",
    at: String(t.at || ""),
    updated_at: String(o.updated_at || ""),
    can: {
      steer: Boolean(sig),
      replan: Boolean(sig),
      swap: hasBotId,
      cancel: bucket === "working" && Boolean(sig),
    },
  };
}

/* --- task_sig 的寻址契约(批 3 定死,批 4 的四条路由直接用) ----------------
 * task_sig 的形状是 `<room_id>|<message_id>`(data/desktop/tasks.json 实测),
 * 里面带 `|` ⇒ 放进 URL 路径段必须 encodeURIComponent。
 * 服务端取回来时 decodeURIComponent 还原 —— 与已有的 approvals 路由同一套写法
 * (cn_inbound_server.js 的 /v1/approvals/<id>/decide)。
 */
var TASK_SIG_ROUTE_RE = /^\/v1\/tasks\/([^/]+)\/(steer|replan|cancel|swap)$/;

/** task_sig → URL 路径段(客户端侧)。 */
function encodeTaskSig(sig) {
  return encodeURIComponent(String(sig == null ? "" : sig));
}

/** URL 路径段 → task_sig(服务端侧)。解不开就回空串,不抛。 */
function decodeTaskSig(segment) {
  try {
    return decodeURIComponent(String(segment == null ? "" : segment));
  } catch (_) {
    return "";
  }
}

/**
 * 路由匹配:`/v1/tasks/<encodeURIComponent(task_sig)>/<action>` → { sig, action }。
 * 没匹配上就是 null(**不猜**)。批 4 的四条路由用它,免得又抄一份正则。
 */
function matchTaskSigRoute(pathname) {
  var m = TASK_SIG_ROUTE_RE.exec(String(pathname || ""));
  if (!m) return null;
  return { sig: decodeTaskSig(m[1]), action: String(m[2] || "") };
}

const API = {
  mergeTaskRecords: cmdMergeTaskRecords,
  aggregate: aggregateCommandTasks,
  toTaskListItem: toTaskListItem,
  encodeTaskSig: encodeTaskSig,
  decodeTaskSig: decodeTaskSig,
  matchTaskSigRoute: matchTaskSigRoute,
  outcomeOf: taskOutcomeOf,
  outcomeReason: taskOutcomeReason,
  outcomeStats: outcomeStats,
  delivered: taskDelivered,
};

/* Node 侧(cn_inbound_server.js require("./task_view"))。 */
if (typeof module !== "undefined" && module.exports) module.exports = API;
/* 浏览器侧(渲染层委派 window.__bitbotTaskView.aggregate)。 */
if (typeof globalThis !== "undefined") globalThis.__bitbotTaskView = API;
})();
