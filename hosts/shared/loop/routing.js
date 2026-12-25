"use strict";

/**
 * 条件路由（第 348 轮）—— 让流程能按「刚跑完那一步的结果」分岔，而不是只会一条道走到黑。
 *
 * 为什么需要它：前七轮里 LOOP 只有两种走法——顺序往前、失败回退/人打回。真实交付经常是
 * 「稿子够长就直接给人看，偏短先去补稿清单」「这一步挑出了 A 类问题就走 A 流程」。LoopForge 用
 * conditional routing 表达这件事；这里做成声明式、可校验、可解释的最小版本：
 *
 *   next: [
 *     { when: { node: "$self", field: "output.verdict", op: "eq", value: "ok" }, goto: "accept" },
 *     { goto: "fallback" }     // 省掉 when = 默认分支
 *   ]
 *
 * 三条约束（宁可拒绝，也不猜）：
 *   1. 只看**已经跑过**的节点状态（status / attempts / decisions / text / output.<key>）与本次输入（input.<key>），
 *      不执行任意表达式、不 eval；
 *   2. 逐条匹配，第一条命中就走；全都不命中就按原来的顺序往下走；
 *   3. 一个都没跑过的节点、没写过的 output 字段，一律当「没有」——eq 不成立、exists 为假，不抛错。
 */

const ROUTE_OPS = Object.freeze(["eq", "ne", "in", "gt", "lt", "contains", "exists"]);
const SCALAR_FIELDS = Object.freeze(["status", "attempts", "decisions", "text", "title"]);

function isScalar(v) {
  return v === null || ["string", "number", "boolean"].includes(typeof v);
}

function asArray(v) {
  return Array.isArray(v) ? v : null;
}

/** 取 when 指向的那个值（跑过的节点状态 / 本次输入）。 */
function fieldValue(state, selfId, when) {
  const w = when || {};
  const field = String(w.field || "");
  const st8 = state || {};
  if (field.startsWith("input.")) {
    const inp = st8.input && typeof st8.input === "object" ? st8.input : {};
    return inp[field.slice(6)];
  }
  const id = String(w.node || "") === "$self" ? String(selfId || "") : String(w.node || "");
  const st = st8.nodes && typeof st8.nodes === "object" ? st8.nodes[id] : null;
  if (!st) return undefined;
  if (SCALAR_FIELDS.includes(field)) return st[field];
  if (field === "error") return st.error;
  if (field.startsWith("output.")) {
    const key = field.slice(7);
    return st.output && typeof st.output === "object" ? st.output[key] : undefined;
  }
  return undefined;
}

/** 单条条件是否成立。未知 op / 无法比较 → false（不抛错、不猜）。 */
function matchWhen(when, state, selfId) {
  const w = when || {};
  const op = String(w.op || "").trim();
  const v = fieldValue(state, selfId, w);
  const target = w.value;
  if (op === "exists") return v !== undefined && v !== null && v !== "";
  if (op === "eq") return v === target || (isScalar(v) && isScalar(target) && String(v) === String(target));
  if (op === "ne") return !(v === target || (isScalar(v) && isScalar(target) && String(v) === String(target)));
  if (op === "in") {
    const list = asArray(target);
    return Boolean(list) && list.some((x) => (isScalar(v) && isScalar(x) ? String(v) === String(x) : v === x));
  }
  if (op === "gt" || op === "lt") {
    const a = Number(v);
    const b = Number(target);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return op === "gt" ? a > b : a < b;
  }
  if (op === "contains") return String(v === undefined || v === null ? "" : v).includes(String(target === undefined ? "" : target));
  return false;
}

/**
 * 算出节点之后该去哪：`{goto, index}`（命中第 index+1 条）或 null（不命中，按顺序往下走）。
 * @param {object} node  定义里的节点（含 next）
 * @param {object} state run 状态
 */
function pickRoute(node, state) {
  const routes = node && Array.isArray(node.next) ? node.next : [];
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i] || {};
    if (!r.goto) continue;
    const matched = r.when === undefined ? true : matchWhen(r.when, state, node.id);
    if (matched) return { goto: String(r.goto), index: i };
  }
  return null;
}

/** 人话描述一条条件（写日志、界面提示用）。 */
function describeWhen(when, selfId) {
  if (!when) return "默认";
  const node = String(when.node || "") === "$self" ? String(selfId || "") : String(when.node || "");
  const opText = {
    eq: "=", ne: "≠", in: "属于", gt: ">", lt: "<", contains: "包含", exists: "有值",
  }[String(when.op || "")] || String(when.op || "");
  return node + "." + String(when.field || "") + " " + opText + (when.value === undefined ? "" : " " + JSON.stringify(when.value));
}

/** 定义里有没有 sub_loop 节点（决定要不要给这次 run 挂子流程执行者）。 */
function definitionHasSubLoop(def) {
  return Boolean(def && Array.isArray(def.nodes) && def.nodes.some((n) => n && n.type === "sub_loop"));
}

module.exports = { ROUTE_OPS, SCALAR_FIELDS, matchWhen, pickRoute, describeWhen, definitionHasSubLoop, fieldValue };