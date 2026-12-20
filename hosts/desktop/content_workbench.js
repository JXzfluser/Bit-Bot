/**
 * 内容工作台选房（pure）+ 人话 board 再导出。
 * board 整形真源：hosts/shared/wechat_human_board.js
 * 规则见 docs/superpowers/specs/2026-12-12-product-spine-surface-design.md
 */
(function () {
  "use strict";

  var PREFERRED_TITLES = ["自媒体内容团队", "公众号内容工厂", "公众号内容运营"];

  function roomTitle(room) {
    if (!room || typeof room !== "object") return "";
    return String(room.title || room.name || "").trim();
  }

  function memberCount(room) {
    if (!room || typeof room !== "object") return 0;
    if (Array.isArray(room.members)) return room.members.length;
    if (Array.isArray(room.bots)) return room.bots.length;
    var n = Number(room.member_count || room.memberCount || 0);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeRooms(rooms) {
    if (Array.isArray(rooms)) return rooms.filter(Boolean);
    if (rooms && typeof rooms === "object") {
      if (Array.isArray(rooms.rooms)) return rooms.rooms.filter(Boolean);
      if (Array.isArray(rooms.items)) return rooms.items.filter(Boolean);
      return Object.keys(rooms)
        .map(function (k) {
          return rooms[k];
        })
        .filter(Boolean);
    }
    return [];
  }

  /**
   * @param {object[]|object} rooms
   * @returns {{ roomId: string, title: string, reason: string }|null}
   */
  function pickLiveContentRoom(rooms) {
    var list = normalizeRooms(rooms).filter(function (r) {
      var t = roomTitle(r);
      if (!t) return false;
      if (/^归档/.test(t)) return false;
      return Boolean(r.id);
    });
    if (!list.length) return null;

    var i;
    var r;
    for (i = 0; i < PREFERRED_TITLES.length; i += 1) {
      var want = PREFERRED_TITLES[i];
      for (var j = 0; j < list.length; j += 1) {
        r = list[j];
        if (roomTitle(r) === want) {
          return { roomId: String(r.id), title: roomTitle(r), reason: "preferred:" + want };
        }
      }
    }

    for (i = 0; i < list.length; i += 1) {
      r = list[i];
      if (/内容/.test(roomTitle(r)) && memberCount(r) >= 3) {
        return {
          roomId: String(r.id),
          title: roomTitle(r),
          reason: "content_title_ge3_members",
        };
      }
    }

    return null;
  }

  function humanBoardApi() {
    if (typeof require === "function") {
      try {
        return require("../shared/wechat_human_board");
      } catch (_) {
        /* fall through */
      }
    }
    if (typeof window !== "undefined" && window.__bitbotHumanBoard) return window.__bitbotHumanBoard;
    return null;
  }

  var hb = humanBoardApi() || {};

  var api = {
    PREFERRED_TITLES: PREFERRED_TITLES,
    pickLiveContentRoom: pickLiveContentRoom,
    pickWorkbenchArticle: hb.pickWorkbenchArticle,
    workbenchStripCopy: hb.workbenchStripCopy,
    publishHandoffTitle: hb.publishHandoffTitle,
    feltLoopView: hb.feltLoopView,
    humanBoardView: hb.humanBoardView,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.__bitbotWorkbench = api;
})();
