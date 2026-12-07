"use strict";

/**
 * 数据根的写锁 —— 两个进程写同一份 data/ 时的唯一仲裁。
 *
 * 为什么需要：`product_surface` / `sessions` 的原子写（tmp + rename）只保证
 * 「一次写不会写出半截文件」，不保证「两次读-改-写不会互相覆盖」。今天桌面宿主
 * 和运行时服务都可能碰同一份 sessions.json / rooms.json，后写的赢，且没有任何
 * 痕迹 —— 之前那些「群列表突然少了一个群」「一次点击建出两个群」都属于这一类
 * 症状的家族。
 *
 * 做法是 `O_EXCL` 建锁文件，不是 advisory lock：跨进程、跨语言、崩溃后能看出来。
 * 抢不到就退避重试；持有者进程已经死掉（pid 不在）或锁太久没动，允许夺锁并把
 * 这件事打到 stderr —— 静默夺锁等于把问题藏起来。
 *
 * 边界：这是**合作锁**。绕开它直接写盘的代码不受保护；所以运行时这边所有写
 * 方法（sessions 增删改、settings、落库）都必须走 withDataLock。
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_TIMEOUT_MS = Number(process.env.BITBOT_DATA_LOCK_TIMEOUT_MS || 20000);
const STALE_MS = Number(process.env.BITBOT_DATA_LOCK_STALE_MS || 120000);

function sleepSync(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(25, ms));
    } catch (_) {
      /* 退化成忙等，最多 25ms */
    }
  }
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function readLock(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function trySteal(file, holder) {
  const age = Date.now() - Number((holder && holder.at) || 0);
  const alive = pidAlive(Number(holder && holder.pid));
  if (alive && age < STALE_MS) return false;
  try {
    fs.unlinkSync(file);
    process.stderr.write(
      `[data-lock] 夺锁：pid=${holder && holder.pid} 存活=${alive} 持有时长=${age}ms` +
        `（持有者已死或太久没动，不是正常路径）\n`,
    );
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 在锁内同步执行 fn。
 * @param {string} dataRoot
 * @param {() => any} fn
 * @param {{timeoutMs?:number}} [opts]
 */
function withDataLock(dataRoot, fn, opts = {}) {
  const file = path.join(String(dataRoot || "."), ".data.lock");
  const timeoutMs = Number(opts.timeoutMs || DEFAULT_TIMEOUT_MS);
  const deadline = Date.now() + timeoutMs;
  let fd = null;

  while (fd == null) {
    try {
      fd = fs.openSync(file, "wx");
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
      const holder = readLock(file);
      if (trySteal(file, holder)) continue;
      if (Date.now() > deadline) {
        const e = new Error("data_lock_timeout");
        e.holder = holder;
        throw e;
      }
      sleepSync(25);
    }
  }

  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), host: require("os").hostname() }));
  } catch (_) {
    /* 写不进持有者信息不影响互斥本身 */
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch (_) {
      /* ignore */
    }
    try {
      fs.unlinkSync(file);
    } catch (_) {
      /* 已被夺锁时可能已经不在了 */
    }
  }
}

module.exports = { withDataLock };
