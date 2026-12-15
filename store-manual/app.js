/* =========================================================
   우리 가게 매뉴얼 (백년식당 · 디에스 안산) — 앱 로직 (읽기 전용)
   한 화면 통구조: 상단 고정 검색·점프 바 + 전부 펼쳐진 `번호+항목 | 내용` 표
   CONFIG 는 index.html 상단에 있습니다.
   ========================================================= */

(function () {
  "use strict";

  /* 오류 수집(검증용, 화면에는 나오지 않음): 주소 뒤에 #debug 를 붙이면 window.__errs 에 쌓입니다 */
  if (location.hash === "#debug") {
    window.__errs = [];
    window.addEventListener("error", function (e) { window.__errs.push(String(e.message)); });
    window.addEventListener("unhandledrejection", function (e) { window.__errs.push("promise: " + e.reason); });
  }

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var state = { q: "" };
  var TEXT = {}, KW = {};

  /* ---------- 유틸 ---------- */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function fmt(s) {
    return esc(s)
      .replace(/\[확인·입력 필요\]/g, '<span class="need">확인·입력 필요</span>')
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  }
  function sections() { return MANUAL.sections || []; }

  /* ---------- 검색 색인 ----------
     화면에 보이는 글자 전부 + 화면에 안 보이는 kw(검색어)를 한 문자열로 모읍니다. */
  function buildIndex() {
    TEXT = {}; KW = {};
    sections().forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        var parts = [it.code, it.title, it.value || ""];
        (it.blocks || []).forEach(function (b) {
          if (b.t === "table") {
            if (b.title) parts.push(b.title);
            if (b.head) parts.push(b.head.join(" "));
            (b.rows || []).forEach(function (r) { parts.push(r.join(" ")); });
            if (b.note) parts.push(b.note);
          } else if (b.items) {
            if (b.title) parts.push(b.title);
            parts.push(b.items.join(" "));
          } else if (b.text) {
            parts.push(b.text);
          }
        });
        TEXT[it.code] = parts.join(" ").replace(/\*\*/g, "").toLowerCase();
        KW[it.code] = (it.kw || []).join(" ").toLowerCase();
      });
    });
  }

  /* 어느 항목이 걸렸는가.
     화면 글자에 걸린 게 하나라도 있으면 그것만 (정확), 하나도 없을 때만 숨은 검색어(kw)로 넓혀 찾기 */
  function matched(q, qc) {
    var byText = {}, byKw = {}, anyText = false;
    sections().forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        if (!q) { byText[it.code] = 1; anyText = true; return; }
        if ((qc && it.code.indexOf(qc) === 0) || (TEXT[it.code] || "").indexOf(q) >= 0) {
          byText[it.code] = 1; anyText = true;
        } else if ((KW[it.code] || "").indexOf(q) >= 0) {
          byKw[it.code] = 1;
        }
      });
    });
    return anyText ? byText : byKw;
  }

  /* ---------- 블록 렌더 ---------- */
  function renderBlock(b) {
    switch (b.t) {
      case "h":
        return '<h3 class="b-h">' + fmt(b.text) + "</h3>";

      case "p":
        return '<p class="b-p">' + fmt(b.text) + "</p>";

      case "note":
        return '<div class="b-note">' + fmt(b.text) + "</div>";

      case "ul":
        return '<ul class="b-ul">' +
          b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") +
          "</ul>";

      case "ol":
        return '<ol class="b-ol">' +
          b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") +
          "</ol>";

      case "warn":
        return '<div class="b-warn">' +
          (b.title ? '<div class="b-warn-title">' + fmt(b.title) + "</div>" : "") +
          "<ul>" + b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") + "</ul>" +
          "</div>";

      case "table":
        return '<div class="b-tbl' + (b.title ? " b-tbl--sec" : "") + '">' +
          (b.title ? '<div class="b-tbl-title">' + fmt(b.title) + "</div>" : "") +
          renderTable(b) + "</div>";

      default:
        return "";
    }
  }

  function renderTable(b) {
    var head = b.head && b.head.length ? "<thead><tr>" +
      b.head.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") +
      "</tr></thead>" : "";
    var body = "<tbody>" + b.rows.map(function (row) {
      return "<tr>" + row.map(function (cell, i) {
        var cls = [];
        if (cell === "●") cls.push("c");
        else if (cell === "—") cls.push("c", "off");
        /* 첫 열의 짧은 값(날짜·품목)은 줄바꿈 없이 한 줄로 */
        if (i === 0 && String(cell).replace(/\*\*/g, "").length <= 10) cls.push("nw");
        return "<td" + (cls.length ? ' class="' + cls.join(" ") + '"' : "") + ">" + fmt(cell) + "</td>";
      }).join("") + "</tr>";
    }).join("") + "</tbody>";
    return '<div class="b-tbl-wrap"><table class="b-table' +
      (b.num ? " num" : "") + (b.compact ? " compact" : "") + '">' + head + body + "</table></div>" +
      (b.note ? '<p class="b-tbl-note">' + fmt(b.note) + "</p>" : "");
  }

  /* ---------- 항목 한 줄 : `번호 + 항목명 | 내용` ---------- */
  function renderItem(it) {
    var cls = "item" + (it.wide ? " item--wide" : "") + (it.value ? " item--value" : "");
    var inner = it.value
      ? '<span class="val">' + esc(it.value) + "</span>"
      : (it.blocks || []).map(renderBlock).join("");

    return '<article class="' + cls + '" data-code="' + esc(it.code) + '" id="i-' + esc(it.code) + '">' +
      '<div class="item-k">' +
        '<span class="k-code">' + esc(it.code) + "</span>" +
        '<span class="k-title">' + esc(it.title) + "</span>" +
      "</div>" +
      '<div class="item-v">' + inner + "</div>" +
      "</article>";
  }

  /* ---------- 본문 (섹션 5개 · 전부 펼침) ---------- */
  function renderAll() {
    var q = state.q.trim().toLowerCase();
    var qc = q.replace(/\s+/g, "");
    var picked = matched(q, qc);
    var html = "", total = 0, hit = {};

    sections().forEach(function (sec) {
      var items = (sec.items || []).filter(function (it) { return !!picked[it.code]; });
      hit[sec.id] = items.length;
      if (!items.length) return;
      total += items.length;

      html += '<section class="sec" id="s-' + esc(sec.id) + '" data-sec="' + esc(sec.id) + '"' +
        ' style="--sec:' + esc(sec.color) + ';--sec-soft:' + esc(sec.soft) + '">' +
        '<h2 class="sec-h"><span class="sec-no">' + esc(sec.no) + "</span>" +
        '<span class="sec-label">' + esc(sec.label) + "</span></h2>" +
        '<div class="rows">' + items.map(renderItem).join("") + "</div>" +
        "</section>";
    });

    if (!total) {
      html = '<div class="noresult"><strong>찾는 내용이 없습니다</strong>' +
        "<span>짧은 단어로 다시 검색해 보세요. (예: 비번 · 온장고 · 랩 · 2-3)</span></div>";
    }

    $("#content").innerHTML = html;
    highlightIn($("#content"), state.q);
    markJump(hit);
    updateSpy(true);
  }

  /* ---------- 검색어 하이라이트 (노란색) ---------- */
  function highlightIn(root, q) {
    var needle = (q || "").trim().toLowerCase();
    if (!root || !needle) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var hits = [], n;
    while ((n = walker.nextNode())) {
      var txt = n.nodeValue;
      if (!txt || txt.toLowerCase().indexOf(needle) < 0) continue;
      var tag = n.parentNode && n.parentNode.nodeName;
      if (tag === "MARK" || tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA") continue;
      hits.push(n);
    }
    hits.forEach(function (node) {
      var txt = node.nodeValue, low = txt.toLowerCase(), frag = document.createDocumentFragment();
      var at = 0, i;
      while ((i = low.indexOf(needle, at)) >= 0) {
        if (i > at) frag.appendChild(document.createTextNode(txt.slice(at, i)));
        var m = document.createElement("mark");
        m.textContent = txt.slice(i, i + needle.length);
        frag.appendChild(m);
        at = i + needle.length;
      }
      if (at < txt.length) frag.appendChild(document.createTextNode(txt.slice(at)));
      node.parentNode.replaceChild(frag, node);
    });
  }

  /* ---------- 상단 점프 바 ---------- */
  function buildJump() {
    $("#jump").innerHTML = sections().map(function (sec) {
      return '<button type="button" class="j" data-go="' + esc(sec.id) + '"' +
        ' style="--sec:' + esc(sec.color) + '">' + esc(sec.label) + "</button>";
    }).join("");
  }

  /* 검색 중: 걸린 항목이 없는 섹션 버튼은 흐리게 (눌러도 갈 곳이 없으므로) */
  function markJump(hit) {
    $$(".j").forEach(function (b) {
      var off = hit ? (hit[b.getAttribute("data-go")] === 0) : false;
      b.classList.toggle("off", !!off);
      b.setAttribute("aria-disabled", off ? "true" : "false");
    });
  }

  function hdrH() {
    var h = $("#hdr").offsetHeight;
    return h || 136;
  }

  /* 고정 바 높이를 CSS 변수에도 넣어 scroll-margin-top 이 실제 높이와 맞게 */
  function syncHdrVar() {
    document.documentElement.style.setProperty("--hdr-h", hdrH() + "px");
  }

  function jumpTo(id) {
    var el = document.getElementById("s-" + id);
    if (!el) return;
    var y = Math.max(0, el.getBoundingClientRect().top + window.pageYOffset - hdrH() - 8);
    if (document.activeElement === $("#q")) { try { $("#q").blur(); } catch (e) {} }
    var dist = Math.abs(y - window.pageYOffset);
    scrollToY(y, Math.min(700, Math.max(280, dist * 0.12)));
    setActiveJump(id);
  }

  /* 부드럽게 이동 — 거리가 멀어도 너무 오래 끌지 않게 시간을 묶어 둡니다 */
  function scrollToY(y, dur) {
    var startY = window.pageYOffset;
    var dist = y - startY;
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (Math.abs(dist) < 2) return;
    if (!dur || reduce) { window.scrollTo(0, y); return; }
    var t0 = null;
    function step(ts) {
      if (t0 === null) t0 = ts;
      var p = Math.min(1, (ts - t0) / dur);
      var e = 1 - Math.pow(1 - p, 3);
      window.scrollTo(0, Math.round(startY + dist * e));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function setActiveJump(id) {
    $$(".j").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-go") === id);
    });
  }

  /* 지금 보고 있는 섹션 표시 */
  function updateSpy(force) {
    var y = window.pageYOffset + hdrH() + 14;
    var cur = null;
    $$(".sec").forEach(function (s) {
      if (s.offsetTop <= y) cur = s.getAttribute("data-sec");
    });
    if (!cur && $$(".sec").length) cur = $$(".sec")[0].getAttribute("data-sec");
    setActiveJump(cur);
    if (force) return;
  }

  /* ---------- 이벤트 ---------- */
  var t = null;
  function onQuery(v) {
    state.q = v;
    $("#clearQ").hidden = !state.q;
    clearTimeout(t);
    t = setTimeout(function () {
      renderAll();
      var top = $("#content").getBoundingClientRect().top + window.pageYOffset - hdrH();
      if (window.pageYOffset > top) window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
    }, 60);
  }

  function bind() {
    $("#q").addEventListener("input", function (e) { onQuery(e.target.value); });

    $("#q").addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.target.value = ""; onQuery(""); }
    });

    $("#clearQ").addEventListener("click", function () {
      $("#q").value = "";
      onQuery("");
      $("#q").focus();
    });

    $("#jump").addEventListener("click", function (e) {
      var b = e.target.closest(".j");
      if (!b) return;
      jumpTo(b.getAttribute("data-go"));
    });

    var ticking = false;
    window.addEventListener("scroll", function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () { ticking = false; updateSpy(); });
    }, { passive: true });

    window.addEventListener("resize", function () { syncHdrVar(); updateSpy(); });
  }

  /* ---------- 잠금 ---------- */
  var UNLOCK = "bm.unlocked";
  function initLock() {
    if (!CONFIG.PIN) return;
    $("#lockBtn").hidden = false;
    var screen = $("#lockScreen");
    var input = $("#pinInput");
    var err = $("#pinErr");

    function open() { screen.hidden = true; document.body.style.overflow = ""; }
    function close() {
      screen.hidden = false;
      document.body.style.overflow = "hidden";
      input.value = "";
      setTimeout(function () { input.focus(); }, 60);
    }
    function tryPin() {
      if (input.value === CONFIG.PIN) {
        try { sessionStorage.setItem(UNLOCK, "1"); } catch (e) {}
        err.hidden = true;
        open();
      } else {
        err.hidden = false;
        input.value = "";
        input.focus();
      }
    }

    $("#pinBtn").addEventListener("click", tryPin);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") tryPin(); });
    $("#lockBtn").addEventListener("click", function () {
      try { sessionStorage.removeItem(UNLOCK); } catch (e) {}
      close();
    });

    var unlocked = false;
    try { unlocked = sessionStorage.getItem(UNLOCK) === "1"; } catch (e) {}
    if (unlocked) open(); else close();
  }

  /* ---------- 시작 ---------- */
  function init() {
    document.title = MANUAL.title || "우리 가게 매뉴얼";
    buildIndex();
    buildJump();
    bind();
    initLock();
    syncHdrVar();
    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
