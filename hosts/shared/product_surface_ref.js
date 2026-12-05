"use strict";

/**
 * The product surface — located the same way the Host FFI locates it.
 *
 * 开发态:hosts/shared/ → ../desktop/product_surface
 * 另一种开发布局:../../hosts/desktop/product_surface
 * 打包态(平铺):shared/ → ../product_surface
 *
 * 为什么不直接在 host_ffi.js 里再抄一份:三路查找已经在那里了。
 * 这里单开一个模块,是为了**入站服务**(cn_inbound_server.js)也能拿到 surface
 * —— 跨端审批队列就住在 surface 里(pending-approvals.jsonl)。
 */

/* 每个 (repoRoot, dataRoot) 一台 surface。
   旧版只有一个 _cached/_looked：同一个进程里第二次用**别的根**要 surface
   （门禁的临时 dataRoot、多仓并跑的宿主）拿到的是第一台的 store ——
   读到的会话/群全是另一份数据，通过 surface 读比直接读盘更容易误判成
   「桌面根本没这条会话」。根相同才复用。 */
const _cache = new Map();

function createProductSurfaceRef(repoRoot, dataRoot) {
  const key = String(repoRoot || "") + "\u0000" + String(dataRoot || "");
  if (_cache.has(key)) return _cache.get(key);
  const mod = (() => {
    try {
      return require("../desktop/product_surface");
    } catch {
      try {
        return require("../../hosts/desktop/product_surface");
      } catch {
        try {
          return require("../product_surface");
        } catch {
          return null;
        }
      }
    }
  })();
  if (!mod || typeof mod.createProductSurface !== "function") {
    _cache.set(key, null);
    return null;
  }
  let made = null;
  try {
    made = mod.createProductSurface(repoRoot, dataRoot ? { dataRoot } : undefined);
  } catch (err) {
    /* 这里以前是 `catch (_) { _cached = null; }`：整台 Box 的 surface 没起来，
       日志里一个字都没有，用户侧只剩一句 503 approval_queue_unavailable。
       降级本身保留（入站服务还要跑），但原因必须说出口。 */
    _cache.set(key, null);
    process.stderr.write(
      `[product-surface] 构造失败，跨端审批队列不可用：${(err && err.message) || err}\n`,
    );
    return null;
  }
  _cache.set(key, made);
  return made;
}

module.exports = { createProductSurfaceRef };
