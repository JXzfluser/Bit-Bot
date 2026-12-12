"use strict";

/**
 * 运行时客户端 —— 渲染层（preload / 浏览器 / 手机壳）与服务端之间唯一的管线。
 *
 * 存在的意义：界面里 400 多处 `bitbot.*` 调用不该关心「请求是从 IPC 走还是从
 * HTTP 走」。这里把两种运输层包成同一个形状：
 *
 *   const client = createRuntimeClient({ url, token });
 *   await client.call("sessions.list");
 *   const off = client.subscribe((evt) => { ... });
 *
 * - 有 url/token 时走 HTTP：`POST /rpc {method,args}` + `GET /events`（SSE）。
 * - 没有任何配置时 `enabled=false`，调用方自己决定回落到 IPC —— 本模块**不偷偷**
 *   去连一个默认地址，避免「以为在跟本机服务说话，其实连到了别处」。
 * - 不依赖 Electron / DOM：Node 18+ 的 fetch 与浏览器 fetch 都够用；SSE 用
 *   fetch + ReadableStream 手动切帧（EventSource 不能带 Authorization 头，
 *   而这里必须带）。
 */

const DEFAULT_TIMEOUT_MS = 30000;

function normalizeUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.replace(/\/+$/, "");
}

/**
 * @param {{url?:string, token?:string, timeoutMs?:number, fetchImpl?:Function}} [opts]
 */
function createRuntimeClient(opts) {
  const o = opts || {};
  const env = typeof process !== "undefined" && process.env ? process.env : {};
  const baseUrl = normalizeUrl(o.url != null ? o.url : env.BITBOT_RUNTIME_URL);
  const token = String(o.token != null ? o.token : env.BITBOT_RUNTIME_TOKEN || "").trim();
  const timeoutMs = Number(o.timeoutMs || DEFAULT_TIMEOUT_MS);
  const doFetch = o.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const enabled = Boolean(baseUrl && doFetch);

  async function call(method, ...args) {
    if (!enabled) {
      return { ok: false, error: "runtime_not_configured", method: String(method || "") };
    }
    const name = String(method || "").trim();
    if (!name) return { ok: false, error: "method_required" };
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await doFetch(`${baseUrl}/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ method: name, args }),
        signal: ctrl ? ctrl.signal : undefined,
      });
      const text = await res.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch (_) {
        body = null;
      }
      if (!body) {
        /* 服务回了非 JSON：不要把 HTML 错误页当成成功结果往界面塞。 */
        return {
          ok: false,
          error: "bad_response",
          status: res.status,
          detail: text.slice(0, 200),
        };
      }
      if (res.status === 401) {
        return { ok: false, error: "unauthorized", status: 401 };
      }
      return body.result !== undefined ? body.result : body;
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err.message || "")));
      return {
        ok: false,
        error: aborted ? "timeout" : "network_error",
        detail: String((err && err.message) || err),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 订阅服务端事件（SSE）。回一个退订函数。
   * 断线不自动重连：重连策略属于客户端的产品决策，模块只负责把「断了」如实报出来。
   */
  function subscribe(handler, subscribeOpts) {
    const onEvent = typeof handler === "function" ? handler : () => {};
    const so = subscribeOpts || {};
    if (!enabled) {
      onEvent({ type: "client-error", error: "runtime_not_configured" });
      return () => {};
    }
    let stopped = false;
    let controller = null;
    const run = async () => {
      controller = typeof AbortController === "function" ? new AbortController() : null;
      try {
        const res = await doFetch(`${baseUrl}/events`, {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
          signal: controller ? controller.signal : undefined,
        });
        if (!res.ok || !res.body) {
          onEvent({ type: "client-error", error: `events_http_${res.status}` });
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          /* SSE 帧以空行分隔；一帧里可能多行 data:，按规范拼成一条。 */
          let idx;
          while ((idx = buf.indexOf("\n\n")) !== -1) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let type = "message";
            const dataLines = [];
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) type = line.slice(6).trim();
              else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            }
            if (!dataLines.length) continue;
            const raw = dataLines.join("\n");
            let payload = raw;
            try {
              payload = JSON.parse(raw);
            } catch (_) {
              /* 非 JSON 的 data 原样给出，不吞。 */
            }
            onEvent({ type, data: payload });
          }
        }
        if (!stopped) onEvent({ type: "client-closed" });
      } catch (err) {
        if (!stopped) {
          onEvent({ type: "client-error", error: String((err && err.message) || err) });
        }
      }
    };
    run();
    return () => {
      stopped = true;
      if (controller) controller.abort();
    };
  }

  return {
    enabled,
    url: baseUrl || null,
    transport: enabled ? "http" : "none",
    call,
    subscribe,
    health: async () => {
      if (!doFetch || !baseUrl) return { ok: false, error: "runtime_not_configured" };
      try {
        const res = await doFetch(`${baseUrl}/healthz`);
        return await res.json();
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  };
}

module.exports = { createRuntimeClient };
