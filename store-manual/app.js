/* =========================================================
   우리 가게 매뉴얼 (백년식당 · 디에스 안산) — 앱 로직 (읽기 전용)
   노션형 토글 문서: 세로 목록 + 그 자리에서 펼쳐지는 본문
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

  var PLACEHOLDER = "확인·입력 필요";
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var state = { part: "pack", q: "" };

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
  function needCount(obj) {
    var m = JSON.stringify(obj).match(/확인·입력 필요/g);
    return m ? m.length : 0;
  }
  function partOf(id) {
    for (var i = 0; i < MANUAL.parts.length; i++) if (MANUAL.parts[i].id === id) return MANUAL.parts[i];
    return MANUAL.parts[0];
  }
  function sectionsOf(part) {
    return SECTIONS.filter(function (s) { return s.part === part; });
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function partIndex(partId) {
    for (var i = 0; i < MANUAL.parts.length; i++) if (MANUAL.parts[i].id === partId) return i;
    return 0;
  }
  function partNo(partId) { return String(partIndex(partId) + 1); }
  function codeOf(s) {
    if (s.code) return String(s.code);
    var seq = sectionsOf(s.part).indexOf(s) + 1;
    return partNo(s.part) + "-" + seq;
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function docEl(id) {
    var all = $$(".doc");
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute("data-id") === id) return all[i];
    return null;
  }

  /* ---------- 체크리스트(이 기기에만 저장, 매뉴얼 내용은 바뀌지 않음) ---------- */
  var CK = "bm.chk.";
  function getChecks(key) {
    try {
      var o = JSON.parse(localStorage.getItem(CK + key) || "null");
      if (!o || o.d !== today()) return {};
      return o.v || {};
    } catch (e) { return {}; }
  }
  function setChecks(key, v) {
    try { localStorage.setItem(CK + key, JSON.stringify({ d: today(), v: v })); } catch (e) {}
  }

  /* ---------- 블록 렌더 ---------- */
  function renderBlock(b) {
    switch (b.t) {
      case "h":
        return '<h3 class="b-h">' + fmt(b.text) + "</h3>";

      case "p":
        return '<div class="b"><p class="b-p">' + fmt(b.text) + "</p></div>";

      case "note":
        return '<div class="b"><div class="b-note"><div>' + fmt(b.text) + "</div></div></div>";

      case "ul":
        return '<div class="b"><ul class="b-ul">' +
          b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") +
          "</ul></div>";

      case "ol":
        return '<div class="b"><ol class="b-ol">' +
          b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") +
          "</ol></div>";

      case "warn":
        return '<div class="b"><div class="b-warn">' +
          (b.title ? '<div class="b-warn-title">' + fmt(b.title) + "</div>" : "") +
          "<ul>" + b.items.map(function (t) { return "<li>" + fmt(t) + "</li>"; }).join("") + "</ul>" +
          "</div></div>";

      case "table":
        return '<div class="b' + (b.title ? " b-sec" : "") + '">' +
          (b.title ? '<div class="b-table-title">' + fmt(b.title) + "</div>" : "") +
          renderTable(b) + "</div>";

      case "fields":
        return '<div class="b">' + renderFields(b) + "</div>";

      case "check":
        return '<div class="b">' + renderCheck(b) + "</div>";

      case "recipes":
        return '<div class="b"><div class="b-recipes">' +
          b.items.map(function (r) {
            return '<details class="recipe"><summary><span>' + fmt(r.name) + "</span>" +
              '<span class="chev">▾</span></summary>' +
              renderFields({ rows: r.rows }) + "</details>";
          }).join("") + "</div></div>";

      default:
        return "";
    }
  }

  function renderTable(b) {
    var head = b.head ? "<thead><tr>" +
      b.head.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") +
      "</tr></thead>" : "";
    var body = "<tbody>" + b.rows.map(function (row) {
      return "<tr>" + row.map(function (cell) {
        var cls = "";
        if (cell === "●") { cls = ' class="c"'; }
        else if (cell === "—") { cls = ' class="c off"'; }
        return "<td" + cls + ">" + fmt(cell) + "</td>";
      }).join("") + "</tr>";
    }).join("") + "</tbody>";
    return '<div class="b-table-wrap"><table class="b-table' +
      (b.num ? " num" : "") + (b.compact ? " compact" : "") + '">' + head + body + "</table></div>" +
      (b.note ? '<p class="b-table-note">' + fmt(b.note) + "</p>" : "");
  }

  function renderFields(b) {
    return '<div class="b-fields">' +
      (b.title ? '<div class="b-fields-title">' + esc(b.title) + "</div>" : "") +
      b.rows.map(function (r) {
        return '<div class="fld"><span class="fk">' + fmt(r[0]) + '</span><span class="fv">' + fmt(r[1]) + "</span></div>";
      }).join("") + "</div>";
  }

  function renderCheck(b) {
    var v = getChecks(b.key);
    var done = b.items.filter(function (_, i) { return v[i]; }).length;
    return '<div class="b-check" data-key="' + esc(b.key) + '">' +
      '<div class="b-check-head"><span class="b-check-info">오늘 체크 ' + done + " / " + b.items.length +
      ' · 매일 자동 초기화</span><button type="button" class="chk-reset">초기화</button></div>' +
      '<div class="chk-list">' +
      b.items.map(function (t, i) {
        return '<button type="button" class="chk' + (v[i] ? " on" : "") + '" data-i="' + i + '">' +
          '<span class="chk-box">✓</span><span class="chk-text">' + fmt(t) + "</span></button>";
      }).join("") + "</div></div>";
  }

  /* ---------- 문서 한 장 (토글) ----------
     누르면 그 자리에서 펼쳐지고, 소제목(h)·번호 목록·콜아웃·표가 한 문서처럼 이어집니다. */
  function renderDoc(s, forceOpen) {
    var code = codeOf(s);
    var open = !!(forceOpen || s.open);
    var bid = "db-" + esc(s.id);
    var body = (s.blocks || []).map(renderBlock).join("");

    return '<article class="doc' + (open ? " is-open" : "") + '" data-id="' + esc(s.id) + '" data-code="' + esc(code) + '">' +
      '<div class="doc-row">' +
      '<button type="button" class="doc-toggle" aria-expanded="' + (open ? "true" : "false") + '"' +
      ' aria-controls="' + bid + '">' +
      '<span class="doc-chev" aria-hidden="true">▸</span>' +
      '<span class="doc-code" aria-label="식별 번호 ' + esc(code) + '">' + esc(code) + "</span>" +
      '<span class="doc-main">' +
      '<span class="doc-title">' + esc(s.title) + "</span>" +
      (s.lead ? '<span class="doc-lead">' + esc(s.lead) + "</span>" : "") +
      "</span></button></div>" +
      '<div class="doc-body" id="' + bid + '" aria-hidden="' + (open ? "false" : "true") + '">' +
      '<div class="doc-inner">' + body + "</div></div></article>";
  }

  function partHeadHTML(p, extraRight) {
    return '<section class="part-head">' +
      '<h1 class="part-title"><span class="part-no" style="background:' + p.color + '" aria-label="탭 번호 ' +
      partNo(p.id) + '">' + partNo(p.id) + "</span>" + esc(p.label) + "</h1>" +
      (extraRight || "") + "</section>";
  }

  /* ---------- 파트 화면 ---------- */
  function renderPart() {
    var p = partOf(state.part);
    var all = sectionsOf(p.id);

    document.documentElement.style.setProperty("--part", p.color);
    document.documentElement.style.setProperty("--part-soft", p.soft);

    var html = partHeadHTML(p,
      all.length ? '<button type="button" class="expand-all" id="expandAll" aria-pressed="false">모두 펼치기</button>' : "");

    if (!all.length) {
      html += '<div class="empty-state">' +
        '<div class="empty-state-ico" aria-hidden="true">' + p.icon + "</div>" +
        '<strong class="empty-state-title">아직 등록된 매뉴얼이 없어요.</strong>' +
        '<p class="empty-state-sub">추가할 내용을 알려주시면 이곳에 정리됩니다.</p>' +
        '<p class="empty-state-hint">문서를 추가하면 <b>' + partNo(p.id) + "-1</b>, <b>" +
        partNo(p.id) + "-2</b>처럼 번호가 자동으로 붙습니다.<br>수정은 “<b>" +
        partNo(p.id) + '-1 수정해줘</b>”처럼 번호로 말씀해 주세요.</p>' +
        "</div>";
    } else {
      html += '<div class="docs">' + all.map(function (s) { return renderDoc(s, false); }).join("") + "</div>";
    }

    $("#content").innerHTML = html;
    $("#brandSub").textContent = p.icon + " " + p.label;
    setTabActive(p.id);
    updateExpandLabel();
  }

  /* ---------- 검색 화면 (일치하는 문서는 자동으로 펼쳐서 보여줌) ---------- */
  function renderSearch() {
    var q = state.q.trim().toLowerCase();
    var qCode = q.replace(/\s+/g, "");
    var hits = SECTIONS.filter(function (s) {
      var code = codeOf(s).toLowerCase();
      var hay = (code + " " + s.title + " " + (s.lead || "") + " " + (s.category || "") + " " +
        (s.keywords || []).join(" ") + " " + JSON.stringify(s.blocks || [])).toLowerCase();
      return hay.indexOf(q) >= 0 || code.indexOf(qCode) >= 0;
    });

    hits.sort(function (a, b) {
      var ca = codeOf(a).toLowerCase(), cb = codeOf(b).toLowerCase();
      var ra = ca === qCode ? 0 : ca.indexOf(qCode) === 0 ? 1 : 2;
      var rb = cb === qCode ? 0 : cb.indexOf(qCode) === 0 ? 1 : 2;
      return ra - rb;
    });

    document.documentElement.style.setProperty("--part", "#4B4F55");
    document.documentElement.style.setProperty("--part-soft", "#F2F0EA");

    var html = '<section class="part-head"><div>' +
      '<span class="part-eyebrow">🔍 검색</span>' +
      '<h1 class="part-title">검색 결과 ' + hits.length + "개</h1>" +
      '<p class="part-intro">“' + esc(state.q.trim()) + '” — 포장 · 주방 · 공통 전체에서 찾았습니다</p>' +
      "</div></section>";

    if (!hits.length) {
      html += SECTIONS.length === 0
        ? '<div class="empty"><strong>아직 등록된 매뉴얼이 없어요.</strong>추가할 내용을 알려주시면 이곳에 정리됩니다.</div>'
        : '<div class="empty"><strong>찾는 내용이 없습니다</strong>짧은 단어로 다시 검색해 보세요.</div>';
    } else {
      MANUAL.parts.forEach(function (p) {
        var list = hits.filter(function (s) { return s.part === p.id; });
        if (!list.length) return;
        html += '<section class="result-group"><h2>' + p.icon + " " + esc(p.label) + " · " + list.length + "개</h2>" +
          '<div class="docs">' + list.map(function (s) { return renderDoc(s, true); }).join("") + "</div></section>";
      });
    }

    $("#content").innerHTML = html;
    $("#brandSub").textContent = "🔍 “" + state.q.trim() + "” 검색 중";
    setTabActive(state.part);
  }

  /* ---------- 접기/펼치기 ---------- */
  function setOpen(el, open, animate) {
    if (!el) return;
    var body = el.querySelector(".doc-body");
    var btn = el.querySelector(".doc-toggle");
    if (!body || !btn) return;

    el.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    body.setAttribute("aria-hidden", open ? "false" : "true");

    if (!animate) {
      body.style.maxHeight = open ? "none" : "0px";
      return;
    }

    if (open) {
      body.style.maxHeight = body.scrollHeight + "px";
      var done = function () {
        if (!el.classList.contains("is-open")) return;
        body.style.maxHeight = "none";
        body.removeEventListener("transitionend", done);
      };
      body.addEventListener("transitionend", done);
      setTimeout(done, 340);
    } else {
      if (!body.style.maxHeight || body.style.maxHeight === "none") {
        body.style.maxHeight = body.scrollHeight + "px";
        void body.offsetHeight;                 /* reflow → 0 으로 줄일 수 있게 */
      }
      body.style.maxHeight = "0px";
    }
  }

  function toggleDoc(el) {
    if (!el) return;
    setOpen(el, !el.classList.contains("is-open"), true);
    updateExpandLabel();
  }

  function updateExpandLabel() {
    var btn = $("#expandAll");
    if (!btn) return;
    var docs = $$(".doc");
    var allOpen = docs.length > 0 && docs.every(function (d) { return d.classList.contains("is-open"); });
    btn.textContent = allOpen ? "모두 접기" : "모두 펼치기";
    btn.setAttribute("aria-pressed", allOpen ? "true" : "false");
  }

  /* ---------- 탭 ---------- */
  function buildTabs() {
    var bar = $("#tabbar");
    bar.innerHTML = MANUAL.parts.map(function (p) {
      return '<button type="button" class="tab' + (p.id === state.part ? " active" : "") + '" data-part="' + p.id + '" ' +
        'aria-pressed="' + (p.id === state.part ? "true" : "false") + '" ' +
        'style="--tab-color:' + p.color + '">' +
        '<span class="tab-ico" aria-hidden="true">' + p.icon + "</span>" +
        "<span>" + esc(p.label) + "</span></button>";
    }).join("");
  }
  function setTabActive(id) {
    $$(".tab").forEach(function (b) {
      var on = b.getAttribute("data-part") === id;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }
  function setPart(id) {
    state.part = id;
    state.q = "";
    var q = $("#q"); if (q) q.value = "";
    var clear = $("#clearQ"); if (clear) clear.hidden = true;
    try { history.replaceState(null, "", "#" + id); } catch (e) {}
    render();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function partFromHash() {
    var h = (location.hash || "").replace(/^#/, "");
    for (var i = 0; i < MANUAL.parts.length; i++) if (MANUAL.parts[i].id === h) return h;
    return null;
  }

  /* ---------- 이벤트 ---------- */
  function bind() {
    $("#tabbar").addEventListener("click", function (e) {
      var btn = e.target.closest(".tab");
      if (btn) setPart(btn.getAttribute("data-part"));
    });

    $("#q").addEventListener("input", function (e) {
      state.q = e.target.value;
      $("#clearQ").hidden = !state.q;
      render();
    });

    $("#clearQ").addEventListener("click", function () {
      state.q = "";
      $("#q").value = "";
      $("#clearQ").hidden = true;
      $("#q").focus();
      render();
    });

    $("#content").addEventListener("click", function (e) {
      var all = e.target.closest("#expandAll");
      if (all) {
        var docs = $$(".doc");
        var open = !docs.every(function (d) { return d.classList.contains("is-open"); });
        docs.forEach(function (d) { setOpen(d, open, true); });
        updateExpandLabel();
        return;
      }

      var tog = e.target.closest(".doc-toggle");
      if (tog) {
        toggleDoc(tog.closest(".doc"));
        return;
      }

      handleChecks(e);
    });

    /* 체크리스트(쓰는 문서가 있으면 동작) */
    function handleChecks(e) {
      var reset = e.target.closest(".chk-reset");
      if (reset) {
        var box = reset.closest(".b-check");
        try { localStorage.removeItem(CK + box.getAttribute("data-key")); } catch (err) {}
        $$(".chk", box).forEach(function (b) { b.classList.remove("on"); });
        $(".b-check-info", box).textContent =
          "오늘 체크 0 / " + $$(".chk", box).length + " · 매일 자동 초기화";
        return true;
      }
      var chk = e.target.closest(".chk");
      if (chk) {
        var wrap = chk.closest(".b-check");
        var k = wrap.getAttribute("data-key");
        var v = getChecks(k);
        var i = chk.getAttribute("data-i");
        if (v[i]) delete v[i]; else v[i] = true;
        setChecks(k, v);
        chk.classList.toggle("on", !!v[i]);
        $(".b-check-info", wrap).textContent =
          "오늘 체크 " + Object.keys(v).length + " / " + $$(".chk", wrap).length + " · 매일 자동 초기화";
        return true;
      }
      return false;
    }

    /* 주소 해시(#pack/#kitchen/#common)가 바뀌면 그 탭으로 */
    window.addEventListener("hashchange", function () {
      var h = partFromHash();
      if (!h || h === state.part) return;
      state.part = h;
      state.q = "";
      var q = $("#q"); if (q) q.value = "";
      var clear = $("#clearQ"); if (clear) clear.hidden = true;
      render();
      window.scrollTo({ top: 0, behavior: "auto" });
    });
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
  function render() {
    if (state.q.trim()) { renderSearch(); } else { renderPart(); }
    highlightIn($("#content"), state.q);
  }

  /* ---------- 검색어 하이라이트 ---------- */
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

  function init() {
    var hp = partFromHash();
    if (hp) state.part = hp;
    $("#brandTitle").textContent = CONFIG.TITLE || MANUAL.title || MANUAL.store;
    buildTabs();
    bind();
    initLock();
    render();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
