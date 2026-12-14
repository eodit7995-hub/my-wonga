/* =========================================================
   우리 가게 매뉴얼 (백년식당 · 디에스 안산) — 앱 로직 (읽기 전용)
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
  var state = { part: "pack", q: "", cat: "전체", needOnly: false };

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
  function categoriesOf(part) {
    var out = [];
    sectionsOf(part).forEach(function (s) {
      if (out.indexOf(s.category) < 0) out.push(s.category);
    });
    return out;
  }
  function pad(n) { return String(n).padStart(2, "0"); }

  /* ---------- 식별 번호 (탭 번호-항목 순번, 예: 1-1 / 2-3 / 3-1) ----------
     카드에 code 가 적혀 있으면 그 값을, 없으면 탭 순서와 그 탭 안의 순번으로 붙입니다.
     사장님이 "1-1 수정해줘" 처럼 부를 수 있게 하는 번호입니다. */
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
      case "p":
        return '<div class="b"><p class="b-p">' + fmt(b.text) + "</p></div>";

      case "note":
        return '<div class="b"><div class="b-note">' + fmt(b.text) + "</div></div>";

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
          (b.title ? '<div class="b-warn-title">⚠️ ' + fmt(b.title) + "</div>" : "") +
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

  /* ---------- 타일 (3열 바둑판) ----------
     blocks 가 있는 항목은 단추 타일(누르면 상세 팝업), 없는 단답 항목은 값만 보이는 정적 타일. */
  function renderTile(s) {
    var code = codeOf(s);
    var hasBody = !!(s.blocks && s.blocks.length);
    var n = needCount(s);
    var dot = hasBody || n > 0
      ? '<span class="tile-more' + (n > 0 && !hasBody ? " need" : "") + '" aria-hidden="true"></span>'
      : "";
    var inner =
      '<span class="tile-code" aria-label="식별 번호 ' + esc(code) + '">' + esc(code) + "</span>" +
      dot +
      '<span class="tile-title">' + esc(s.title) + "</span>" +
      (s.lead ? '<span class="tile-value">' + fmt(s.lead) + "</span>" : "");

    if (!hasBody) {
      return '<div class="tile tile-static" data-id="' + esc(s.id) + '">' + inner + "</div>";
    }

    return '<button type="button" class="tile tile-btn" data-id="' + esc(s.id) + '" ' +
      'aria-haspopup="dialog" aria-label="' + esc(code + " " + s.title + " 상세 보기") + '">' +
      inner + "</button>";
  }

  /* ---------- 상세 팝업 (바텀시트/모달) ---------- */
  var lastTile = null;
  function sheetEl() { return $("#sheet"); }

  function openSheet(s) {
    var p = partOf(s.part);
    var n = needCount(s);
    var el = sheetEl();
    el.style.setProperty("--part", p.color);
    el.style.setProperty("--part-soft", p.soft);
    $("#sheetCode").textContent = codeOf(s);
    $("#sheetCat").textContent = s.category;
    $("#sheetMeta").textContent = n > 0 ? n + "곳 입력 필요" : "확정";
    $("#sheetMeta").className = "tag " + (n > 0 ? "need-tag" : "ok-tag");
    $("#sheetTitle").textContent = s.title;
    $("#sheetLead").textContent = s.lead || "";
    $("#sheetLead").hidden = !s.lead;
    $("#sheetBody").innerHTML = (s.blocks || []).map(renderBlock).join("");
    el.hidden = false;
    document.body.style.overflow = "hidden";
    $("#sheetBody").scrollTop = 0;
    $("#sheetClose").focus();
  }

  function closeSheet() {
    var el = sheetEl();
    if (el.hidden) return;
    el.hidden = true;
    document.body.style.overflow = "";
    if (lastTile && document.body.contains(lastTile)) lastTile.focus();
  }

  /* ---------- 파트 화면 ---------- */
  function renderPart() {
    var p = partOf(state.part);
    var all = sectionsOf(p.id);
    var isEmpty = all.length === 0;
    var needTotal = all.reduce(function (a, s) { return a + needCount(s); }, 0);
    var doneCount = all.filter(function (s) { return needCount(s) === 0; }).length;

    var html = '<section class="part-head">' +
      '<h1 class="part-title"><span class="part-no" style="background:' + p.color + '" aria-label="탭 번호 ' +
      partNo(p.id) + '">' + partNo(p.id) + "</span>" +
      esc(p.label) + "</h1>" +
      '<p class="part-intro">' + esc(p.intro) + "</p>";

    /* 카드가 한 장도 없으면 통계·칩 없이 깨끗한 빈 상태만 보여 줍니다 */
    if (!isEmpty) {
      html += '<div class="part-stats">' +
        '<span class="stat">카드 <b>' + all.length + "</b></span>" +
        '<span class="stat">확정 <b>' + doneCount + "</b></span>" +
        '<span class="stat need">입력 대기 <b>' + needTotal + "</b>곳</span>" +
        "</div>";
    }
    html += "</section>";

    if (isEmpty) {
      html += '<div class="empty-state">' +
        '<div class="empty-state-ico" aria-hidden="true">' + p.icon + "</div>" +
        "<strong class=\"empty-state-title\">아직 등록된 매뉴얼이 없어요.</strong>" +
        '<p class="empty-state-sub">추가할 내용을 알려주시면 이곳에 정리됩니다.</p>' +
        '<p class="empty-state-hint">항목을 추가하면 <b>' + partNo(p.id) + "-1</b>, <b>" +
        partNo(p.id) + "-2</b>처럼 번호가 자동으로 붙습니다.<br>수정은 “<b>" +
        partNo(p.id) + '-1 수정해줘</b>”처럼 번호로 말씀해 주세요.</p>' +
        "</div>";

      $("#content").innerHTML = html;
      $("#brandSub").textContent = p.icon + " " + p.label + " · " + p.intro;
      document.documentElement.style.setProperty("--part", p.color);
      document.documentElement.style.setProperty("--part-soft", p.soft);
      setTabActive(p.id);
      return;
    }

    /* 필터 칩 */
    var cats = categoriesOf(p.id);
    html += '<div class="chips">';
    html += '<button class="chip' + (state.cat === "전체" && !state.needOnly ? " active" : "") +
      '" data-cat="전체">전체 ' + all.length + "</button>";
    cats.forEach(function (c) {
      var cnt = all.filter(function (s) { return s.category === c; }).length;
      html += '<button class="chip' + (state.cat === c && !state.needOnly ? " active" : "") +
        '" data-cat="' + esc(c) + '">' + esc(c) + " " + cnt + "</button>";
    });
    html += '<button class="chip need-chip' + (state.needOnly ? " active" : "") +
      '" data-need="1">❗ 입력 필요</button>';
    html += "</div>";

    var list = all.filter(function (s) {
      if (state.needOnly) return needCount(s) > 0;
      if (state.cat !== "전체" && s.category !== state.cat) return false;
      return true;
    });

    if (!list.length) {
      html += '<div class="empty"><strong>조건에 맞는 카드가 없습니다</strong>다른 분류를 눌러 보세요.</div>';
    } else {
      html += '<div class="tiles">' + list.map(renderTile).join("") + "</div>";
    }

    $("#content").innerHTML = html;
    $("#brandSub").textContent = p.icon + " " + p.label + " · " + p.intro;
    document.documentElement.style.setProperty("--part", p.color);
    document.documentElement.style.setProperty("--part-soft", p.soft);
    setTabActive(p.id);
  }

  /* ---------- 검색 화면 ---------- */
  function renderSearch() {
    var q = state.q.trim().toLowerCase();
    var qCode = q.replace(/\s+/g, "");          /* 1-1 / 1–1 / 1 - 1 로 쳐도 찾아지게 */
    var hits = SECTIONS.filter(function (s) {
      var code = codeOf(s).toLowerCase();
      var hay = (code + " " + s.title + " " + (s.lead || "") + " " + s.category + " " +
        JSON.stringify(s.blocks)).toLowerCase();
      return hay.indexOf(q) >= 0 || code.indexOf(qCode) >= 0;
    });

    /* 번호로 찾은 카드는 맨 위로 */
    hits.sort(function (a, b) {
      var ca = codeOf(a).toLowerCase(), cb = codeOf(b).toLowerCase();
      var ra = ca === qCode ? 0 : ca.indexOf(qCode) === 0 ? 1 : 2;
      var rb = cb === qCode ? 0 : cb.indexOf(qCode) === 0 ? 1 : 2;
      return ra - rb;
    });

    var html = '<section class="part-head">' +
      '<span class="part-eyebrow">🔍 검색</span>' +
      '<h1 class="part-title">검색 결과 ' + hits.length + "개</h1>" +
      '<p class="part-intro">“' + esc(state.q.trim()) + '” — 포장 · 주방 · 공통 전체에서 찾았습니다</p>' +
      "</section>";

    if (!hits.length) {
      html += SECTIONS.length === 0
        ? '<div class="empty"><strong>아직 등록된 매뉴얼이 없어요.</strong>' +
          "추가할 내용을 알려주시면 이곳에 정리됩니다.</div>"
        : '<div class="empty"><strong>찾는 내용이 없습니다</strong>' +
          "짧은 단어로 다시 검색해 보세요.</div>";
    } else {
      MANUAL.parts.forEach(function (p) {
        var list = hits.filter(function (s) { return s.part === p.id; });
        if (!list.length) return;
        html += '<section class="result-group"><h2>' + p.icon + " " + esc(p.label) + " · " + list.length + "개</h2>" +
          '<div class="tiles">' + list.map(renderTile).join("") + "</div></section>";
      });
    }

    $("#content").innerHTML = html;
    $("#brandSub").textContent = "🔍 “" + state.q.trim() + "” 검색 중";
    document.documentElement.style.setProperty("--part", "#4B4F55");
    document.documentElement.style.setProperty("--part-soft", "#F2F0EA");
    setTabActive(state.part);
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
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (b) {
      var on = b.getAttribute("data-part") === id;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }
  function setPart(id) {
    state.part = id;
    state.cat = "전체";
    state.needOnly = false;
    state.q = "";
    var q = $("#q"); q.value = "";
    $("#clearQ").hidden = true;
    try { history.replaceState(null, "", "#" + id); } catch (e) {}
    render();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  /* 주소 뒤 #pack / #kitchen / #common 으로 바로 그 파트를 열 수 있습니다 (직원에게 링크로 보낼 때) */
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

    /* 체크리스트 동작 — 본문(#content)과 팝업(#sheetBody) 양쪽에서 둘 다 사용 */
    function handleChecks(e) {
      var reset = e.target.closest(".chk-reset");
      if (reset) {
        var box = reset.closest(".b-check");
        var key = box.getAttribute("data-key");
        try { localStorage.removeItem(CK + key); } catch (err) {}
        Array.prototype.forEach.call(box.querySelectorAll(".chk"), function (b) { b.classList.remove("on"); });
        box.querySelector(".b-check-info").textContent =
          "오늘 체크 0 / " + box.querySelectorAll(".chk").length + " · 매일 자동 초기화";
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
        var cnt = Object.keys(v).length;
        wrap.querySelector(".b-check-info").textContent =
          "오늘 체크 " + cnt + " / " + wrap.querySelectorAll(".chk").length + " · 매일 자동 초기화";
        return true;
      }
      return false;
    }

    $("#content").addEventListener("click", function (e) {
      var tile = e.target.closest(".tile-btn");
      if (tile) {
        var id = tile.getAttribute("data-id");
        for (var j = 0; j < SECTIONS.length; j++) {
          if (SECTIONS[j].id === id) { lastTile = tile; openSheet(SECTIONS[j]); break; }
        }
        return;
      }

      var chip = e.target.closest(".chip");
      if (chip) {
        if (chip.hasAttribute("data-need")) {
          state.needOnly = !state.needOnly;
          state.cat = "전체";
        } else {
          state.cat = chip.getAttribute("data-cat");
          state.needOnly = false;
        }
        renderPart();
        return;
      }

      if (handleChecks(e)) return;
    });

    /* 상세 팝업: 닫기 버튼·배경 터치·ESC 로 닫기 */
    $("#sheet").addEventListener("click", function (e) {
      if (e.target.closest("[data-close]")) closeSheet();
    });
    $("#sheetBody").addEventListener("click", handleChecks);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" || e.key === "Esc") closeSheet();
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

    function open() {
      screen.hidden = true;
      document.body.style.overflow = "";
    }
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
    if (state.q.trim()) renderSearch(); else renderPart();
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
