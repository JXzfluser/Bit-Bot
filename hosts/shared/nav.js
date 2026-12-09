"use strict";

/**
 * 导航单源：运行时薄壳（网页 / 手机）共用这一份目的地清单。
 *
 * 为什么要有这个文件：网页壳一度只有会话，手机壳有五个 tab，两边的文案、
 * 顺序、图标各写一遍——加一个目的地就要改两处，漏一处就是「网页上没有」。
 * 这里只描述「有哪几个地方可去」，不描述怎么渲染：手机排成底栏，网页排成左栏，
 * 各自按自己的布局长，但顺序、文案、图标、id 是同一份。
 *
 * 边界：桌面的左轨是**应用域**导航（对话 / 自动化 / 应用 / 设置），不是这套
 * 目的地集合——桌面里的群、产物、内容活在各个域里面。硬把两套 taxonomy 合成
 * 一份只会造出一个谁都不像的菜单，所以桌面不消费本文件，这一点写在
 * docs/runtime-server-deploy.md 里，别当成遗漏。
 */

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BitBotNav = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /* icon 存 SVG 内部标记（viewBox 24×24、stroke 由壳统一给），
     和以前写死在 HTML 里的那几段完全一致，换壳不改图形。 */
  const DESTINATIONS = [
    {
      id: "sessions",
      label: "会话",
      hint: "和 Bot 一来一回",
      icon: '<path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-5.5A8 8 0 1 1 21 12z"/>',
    },
    {
      id: "rooms",
      label: "群",
      hint: "多 Bot 协作的房间",
      icon: '<circle cx="9" cy="9" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17.5" cy="10" r="2.4"/><path d="M17 14.6c2.3.3 4 2.1 4 4.4"/>',
    },
    {
      id: "approvals",
      label: "待批",
      hint: "等你点头才会发生的事",
      badge: true,
      icon: '<path d="M5 4h14v16l-7-4-7 4z"/><path d="M9.5 9.5l2 2 3.5-3.5"/>',
    },
    {
      id: "artifacts",
      label: "产物",
      hint: "群交付出来的东西",
      icon: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/>',
    },
    {
      id: "content",
      label: "内容",
      hint: "公众号稿子与对标",
      icon: '<path d="M4 5h10l3 3v11H4z"/><path d="M7 10h7M7 14h5"/><path d="M17 8h3v11H7v-2"/>',
    },
  ];

  const byId = {};
  for (const d of DESTINATIONS) byId[d.id] = d;

  return {
    version: 1,
    destinations: DESTINATIONS,
    byId,
    ids: DESTINATIONS.map((d) => d.id),
  };
});
