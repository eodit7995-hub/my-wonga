/* =========================================================
   백년식당 출퇴근 키오스크 ↔ 구글 시트 연동
   - 이 파일은 백년식당_출퇴근기록 스프레드시트에 붙은
     Apps Script 프로젝트의 Code.gs 내용입니다. (참고용 사본)
   - 키오스크가 POST(text/plain JSON)로 보낸 기록을 시트에 반영합니다.
   - 시크릿 키(SECRET)가 맞을 때만 동작합니다.
   ========================================================= */
var SECRET = 'bnsheet-4943-2612-7f3a';
var TZ = 'Asia/Seoul';
var SH_DAY = '일별출퇴근';
var SH_LOG = '원본로그';

function doGet(e) {
  return jsonOut({ ok: true, app: '백년식당 출퇴근 시트', version: 1, now: nowText() });
}

function doPost(e) {
  var b = null;
  try { b = bodyOf(e); } catch (err) { return jsonOut({ ok: false, error: 'bad_json' }); }
  if (!b || String(b.key || '') !== SECRET) return jsonOut({ ok: false, error: 'bad_key' });
  try {
    var a = String(b.action || '');
    if (a === 'ping') return jsonOut({ ok: true, action: 'ping', now: nowText() });
    if (a === 'upsertDay') return jsonOut(upsertDay(b));
    if (a === 'deleteDay') return jsonOut(deleteDay(b));
    if (a === 'syncAll') return jsonOut(syncAll(b));
    if (a === 'clearAll') return jsonOut(clearAll(b));
    return jsonOut({ ok: false, error: 'unknown_action', action: a });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function jsonOut(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function bodyOf(e) {
  if (!e) return null;
  var raw = '';
  if (e.postData && e.postData.contents) raw = e.postData.contents;
  else if (e.parameter && e.parameter.payload) raw = e.parameter.payload;
  if (!raw) return null;
  return JSON.parse(raw);
}

function nowText() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}
function num(v) { var n = Number(v); return isFinite(n) && v !== '' && v !== null ? n : ''; }
function s(v) { return v == null ? '' : String(v); }

function daySheet() { return SpreadsheetApp.getActive().getSheetByName(SH_DAY); }
function logSheet() { return SpreadsheetApp.getActive().getSheetByName(SH_LOG); }

function dayRows() {
  var sh = daySheet();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 9).getValues();
}

function rowOf(b) {
  return [num(b.year), num(b.month), num(b.day), s(b.weekday), s(b.name),
          s(b.inTime), s(b.outTime), s(b.durationText), num(b.decimalHours)];
}

function sameDay(row, b) {
  return String(row[0]) === String(num(b.year)) &&
         String(row[1]) === String(num(b.month)) &&
         String(row[2]) === String(num(b.day)) &&
         String(row[4]) === s(b.name);
}

function cmpRow(a, b) {
  for (var i = 0; i < 3; i++) {
    var x = Number(a[i]) || 0, y = Number(b[i]) || 0;
    if (x !== y) return x - y;
  }
  var na = String(a[4] || ''), nb = String(b[4] || '');
  return na < nb ? -1 : na > nb ? 1 : 0;
}

function rangeText(row) {
  var i = s(row[5]), o = s(row[6]);
  if (i && o) return i + '~' + o;
  return i || o;
}

function writeLog(date, name, type, time, note) {
  var sh = logSheet();
  sh.appendRow([nowText(), s(date), s(name), s(type), s(time), s(note)]);
}

function upsertDay(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = daySheet();
    var rows = dayRows();
    var idx = -1;
    for (var i = 0; i < rows.length; i++) { if (sameDay(rows[i], b)) { idx = i; break; } }
    var row = rowOf(b);
    var updated = false;
    if (idx >= 0) {
      sh.getRange(idx + 2, 1, 1, 9).setValues([row]);
      updated = true;
    } else {
      sh.getRange(rows.length + 2, 1, 1, 9).setValues([row]);
      var n = sh.getLastRow();
      if (n >= 3) {
        var rng = sh.getRange(2, 1, n - 1, 9);
        var vals = rng.getValues();
        vals.sort(cmpRow);
        rng.setValues(vals);
      }
    }
    writeLog(b.date || '', b.name, b.logType || '수정', b.logTime || rangeText(row), b.logNote || '시트 자동 기록');
    return { ok: true, action: 'upsertDay', updated: updated, name: s(b.name), date: s(b.date) };
  } finally {
    lock.releaseLock();
  }
}

function deleteDay(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = daySheet();
    var rows = dayRows();
    var keep = [];
    var removed = 0;
    for (var i = 0; i < rows.length; i++) {
      if (sameDay(rows[i], b)) { removed++; } else { keep.push(rows[i]); }
    }
    if (removed) {
      sh.getRange(2, 1, Math.max(rows.length, 1), 9).clearContent();
      if (keep.length) sh.getRange(2, 1, keep.length, 9).setValues(keep);
      writeLog(b.date || '', b.name, '삭제', b.logTime || '', b.logNote || '기록 삭제');
    }
    return { ok: true, action: 'deleteDay', removed: removed, name: s(b.name), date: s(b.date) };
  } finally {
    lock.releaseLock();
  }
}

function syncAll(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = daySheet();
    var list = (b.rows || []).map(rowOf);
    list.sort(cmpRow);
    var last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, 9).clearContent();
    if (list.length) sh.getRange(2, 1, list.length, 9).setValues(list);
    writeLog('', '', '일괄', '일별 ' + list.length + '행', '기존 기록 전체 업로드');
    return { ok: true, action: 'syncAll', count: list.length };
  } finally {
    lock.releaseLock();
  }
}

function clearAll(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = daySheet();
    var last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, 9).clearContent();
    writeLog('', '', '초기화', '', '키오스크에서 기록 전체 삭제');
    return { ok: true, action: 'clearAll' };
  } finally {
    lock.releaseLock();
  }
}

function setup() {
  var ss = SpreadsheetApp.getActive();
  try { ss.setSpreadsheetTimeZone(TZ); } catch (e) {}
  var d = ss.getSheetByName(SH_DAY);
  if (d) {
    d.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#e8f0fe');
    d.setFrozenRows(1);
    var w1 = [60, 50, 50, 60, 110, 90, 90, 110, 100];
    for (var i = 0; i < w1.length; i++) d.setColumnWidth(i + 1, w1[i]);
  }
  var l = ss.getSheetByName(SH_LOG);
  if (l) {
    l.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#e8f0fe');
    l.setFrozenRows(1);
    var w2 = [150, 100, 110, 70, 100, 220];
    for (var j = 0; j < w2.length; j++) l.setColumnWidth(j + 1, w2[j]);
  }
  return 'setup done';
}
