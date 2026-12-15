"use strict";

/**
 * 「这篇稿在后台长什么样」的唯一判据。
 *
 * 为什么单独抽出来：这套判据原来是 `scripts/publish_readiness.js` 的内部函数，
 * 只能在终端里跑（还得有凭证读后台）。结果第 82 轮核出一件更糟的事——
 * **箱里有 1 篇正文 0 图的纯文字稿，看板却把它算进「9 篇等你发」**。人
 * 在后台点开它，只会看到一屏纯文字长文，然后回问「你说能发，图呢」。
 *
 * 判据必须长在被界面和终端都读得到的地方，否则「待发」这个数一定会在某一侧撒谎。
 * 这个模块只做纯函数：给一份「后台字段」（标题/正文 html/摘要/封面 id），
 * 回它能不能发、哪儿不能发。读盘、读后台、写盘都不在这里。
 *
 * 判 ready 的条件全部是读者真能看见的东西：
 *   正文至少 1 张图、封面在、摘要成句且不是在念文件名、标题没被砍断、字数够。
 */

/* 正文字数下限：这个号的样子是「一张图 + 极短引导」，wechat-writer 的 card 体
   本来就是 80–420 字。设 200 会把合规的短稿判成「先修」，那是假警报——所以取 120。 */
const MIN_CHARS = 120;
/* 摘要上限：超过这个长度还没收句号，读者在列表页看到的就是半句话。 */
const DIGEST_MAX = 40;
/* 标题末字落在这些虚词上，几乎只能是被截到上限砍断的（真标题不会以「一」结尾）。 */
const CUT_TAIL = "的了和与或而被把给向对在是就都也个一";

/* 只用来做「这行字是不是把标题又念了一遍」的比较：空格、标点不参与。 */
function normText(s) {
  return String(s || "").replace(/[\s\u3000]+/g, "").replace(/[。！？；，、：…—「」『』（）()【】]/g, "");
}

/**
 * 摘要毛病：后台的摘要才是读者在列表页真正看到的那一行。
 * 先 trim 再判，所以「前后带空格」单独算一条——列表页上它会顶格/缩进，很扎眼。
 */
function digestIssue(digest, opts) {
  const o = opts || {};
  const raw = String(digest == null ? "" : digest);
  const t = raw.trim();
  if (!t) return "没有摘要";
  if (/^数据来源\s*[：:]/.test(t)) return "摘要在念文件名（「数据来源：…」），读者只会看到一个路径";
  const open = (t.match(/（/g) || []).length;
  const close = (t.match(/）/g) || []).length;
  if (open !== close) return "摘要括号没闭合（被截断在半句）";
  if (/[，、：；]$/.test(t) || /（$/.test(t)) return "摘要在半句上断了";
  if (o.title && normText(t) === normText(o.title)) return "摘要只是把标题重了一遍，读者看两遍同一句话";
  if (t.length < 12) return "摘要太短（不到 12 字）";
  if (t.length >= DIGEST_MAX && !/[。！？；…]$/.test(t)) return "摘要被截断在半句";
  if (raw !== t) return "摘要前后有多余空白（列表页会顶格或缩进）";
  return "";
}

/**
 * 标题毛病：公众号列表和转发卡片上只有标题。砍到上限却停在虚词上，
 * 读者看到的是「…给做 Agent 的人一」——这是自动化留下的伤口，不是作者写的标题。
 */
function titleIssue(title) {
  const t = String(title == null ? "" : title).trim();
  if (!t) return "没有标题";
  if (/[，、：；]$/.test(t)) return "标题在逗号上断了";
  const last = t.slice(-1);
  if (t.length >= 18 && CUT_TAIL.indexOf(last) >= 0) {
    return "标题像被砍断（末字是「" + last + "」，多半是长标题截到上限）";
  }
  return "";
}

function plainText(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, "");
}

/**
 * 数「粘得过去」的图，不是数标签。
 * `<img data-local="/abs/x.png">` 没有 src —— 公众号编辑器里就是一块空白，
 * 人点开只会看到图位，而且当场发现不了。干跑/没挂客户端时推箱不会把
 * data-local 换成 mmbiz 地址（inlineContentImages 直接原样返回），
 * 这时「有 <img> 就算有图」就是假绿。
 * @returns {{total:number, ok:number, nosrc:number}}
 */
function imgAudit(html) {
  const tags = String(html || "").match(/<img\b[^>]*>/gi) || [];
  let ok = 0;
  let nosrc = 0;
  tags.forEach((tag) => {
    const m = tag.match(/\bsrc\s*=\s*["']([^"']*)["']/i);
    const src = m ? String(m[1]).trim() : "";
    if (src && !/^data-local:/i.test(src)) ok += 1;
    else nosrc += 1;
  });
  return { total: tags.length, ok, nosrc };
}

/**
 * 判一篇草稿的门面。纯函数，方便门禁用 fixture 打。
 * @param {{title?:string, content?:string, digest?:string, thumb_media_id?:string}} ni
 */
function judgeNewsItem(ni, opts) {
  const o = opts || {};
  const n = ni || {};
  const content = String(n.content || "");
  const bodyImgs = (content.match(/<img\b/gi) || []).length;
  const imgs = imgAudit(content);
  const chars = plainText(content).length;
  const hasThumb = Boolean(String(n.thumb_media_id || "").trim());
  const digest = String(n.digest || "");
  const title = String(n.title || "");
  const issues = [];
  const ti = titleIssue(title);
  if (ti) issues.push(ti);
  if (!bodyImgs) issues.push("正文一张图都没有（人点开是纯文字）");
  else if (imgs.nosrc) {
    issues.push(
      imgs.nosrc + " 张图只有本地路径、没有可直接显示的地址（粘进公众号是空图）"
    );
  }
  if (!hasThumb) issues.push("没有封面（点发表会报 no_thumb）");
  const di = digestIssue(digest, { title });
  if (di) issues.push(di);
  if (chars < (o.minChars || MIN_CHARS)) issues.push("正文太短（" + chars + " 字）");
  return {
    title,
    verdict: issues.length ? "needs_fix" : "ready",
    issues,
    body_imgs: bodyImgs,
    img_ok: imgs.ok,
    img_nosrc: imgs.nosrc,
    has_thumb: hasThumb,
    digest_len: digest.trim().length,
    digest,
    chars,
  };
}

module.exports = {
  MIN_CHARS,
  DIGEST_MAX,
  CUT_TAIL,
  normText,
  digestIssue,
  titleIssue,
  plainText,
  imgAudit,
  judgeNewsItem,
};
