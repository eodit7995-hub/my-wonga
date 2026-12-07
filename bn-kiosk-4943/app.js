/* =========================================================
   백년식당 출퇴근 키오스크
   - 얼굴 등록(특징점 저장) / 출근·퇴근 인식 / 월별 조회·엑셀(.xlsx)
   - 데이터: 브라우저 localStorage (기기 안에만 저장)
   ========================================================= */
(function () {
  'use strict';

  /* ---------------------------------------------------------
     0. 저장소 · 상태
     --------------------------------------------------------- */
  var K = {
    members: 'bnck_members_v1',
    records: 'bnck_records_v1',
    settings: 'bnck_settings_v1',
    lock: 'bnck_lock_v1',
    auth: 'bnck_auth_v1',
    tg: 'bnck_telegram_v1',
    sheet: 'bnck_sheet_v1'
  };
  var DOW = ['일', '월', '화', '수', '목', '금', '토'];
  var SCAN_MS = 220;          // 인식 주기
  var SCAN_TIMEOUT = 22000;   // 인식 제한 시간

  /* 인식 정밀도·엄격도 기준 (오인식 차단) */
  var TH_DEFAULT = 0.40;        // 기본 임계값 — 유클리드 거리, 낮을수록 엄격
  var TH_MIN = 0.25;            // 민감도 조절 최소(가장 엄격)
  var TH_MAX = 0.60;            // 민감도 조절 최대(가장 관대)
  var TH_VER = 2;               // 설정 마이그레이션 버전(옛 기본값 0.50 → 0.40)
  var PRE_INPUT_SIZE = 416;     // 사전 인식 검출 해상도(예전 320)
  var PRE_CONFIRM_FRAMES = 2;   // 연속 N프레임 같은 사람일 때만 확정
  var MISS_CLEAR_FRAMES = 2;    // 등록 안 된 얼굴로 바뀌면 N프레임 뒤 배지 해제

  function readJSON(key, fb) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fb; } catch (e) { return fb; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) {
      console.error(e);
      toast('저장 공간이 부족해요. 전체 백업 후 오래된 기록을 정리해 주세요.', 'bad');
      return false;
    }
  }

  var savedSettings = Object.assign({ threshold: TH_DEFAULT, sound: true, inputSize: 416, thv: 0 }, readJSON(K.settings, {}) || {});

  var state = {
    members: (readJSON(K.members, []) || []).filter(function (m) {
      return m && m.name && Array.isArray(m.descriptor) && m.descriptor.length === 128;
    }),
    records: (readJSON(K.records, []) || []).filter(function (r) {
      return r && r.name && r.date && (r.type === 'in' || r.type === 'out');
    }),
    settings: savedSettings,
    modelReady: false,
    modelLoading: false,
    cameraReady: false,
    stream: null,
    mode: 'idle',
    scanType: null,
    scanToken: 0,
    recognized: null,
    streak: null,          // 사전 인식 연속 일치 추적 { id, n }
    missStreak: 0,         // 연속 미일치 프레임 수
    thMigratedFrom: null,  // 옛 기준(0.50)에서 자동 조정된 경우 안내용
    rview: 'person',
    reg: { descriptor: null, thumb: null, name: '', busy: false, editing: null },
    tg: loadTg()
  };

  function saveMembers() { writeJSON(K.members, state.members); }
  function saveRecords() { writeJSON(K.records, state.records); }
  function saveSettings() { writeJSON(K.settings, state.settings); }

  /* 옛 기기(localStorage)의 기본값 0.50 → 새 기준 0.40 자동 적용 + 범위 보정 */
  function migrateSettings() {
    var s = state.settings;
    var ver = Number(s.thv) || 1;
    var legacyDefault = Math.abs(Number(s.threshold) - 0.5) < 1e-9;
    var changed = false;
    if (ver < TH_VER && legacyDefault) {
      s.threshold = TH_DEFAULT;
      state.thMigratedFrom = 0.5;
      changed = true;
    }
    s.thv = TH_VER;
    // 효과음은 항상 켜짐으로 고정 (옛 버전에서 꺼 둔 값도 저장소에서 true로 교정)
    if (s.sound !== true) { s.sound = true; changed = true; }
    var th = Number(s.threshold);
    if (!isFinite(th)) th = TH_DEFAULT;
    th = Math.round(Math.min(TH_MAX, Math.max(TH_MIN, th)) * 100) / 100;
    if (th !== Number(s.threshold)) changed = true;
    s.threshold = th;
    if (changed) saveSettings();
  }

  /* ---------------------------------------------------------
     1. 잡동사니
     --------------------------------------------------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function nowParts() {
    var d = new Date();
    return {
      y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(),
      hh: d.getHours(), mm: d.getMinutes(), dow: d.getDay(), ts: d.getTime(),
      date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
      time: pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    };
  }
  function area(b) { return b ? b.width * b.height : 0; }
  function fmtMinutes(min) {
    if (min == null) return null;
    var h = Math.floor(min / 60), m = min % 60;
    return m ? h + '시간 ' + m + '분' : h + '시간';
  }
  function fmtMinutesShort(min) {
    if (min == null) return '';
    return Math.floor(min / 60) + ':' + pad2(min % 60);
  }
  /* 분 → HH:MM (오늘 기록 표시용) */
  function fmtHm(min) {
    if (min == null) return '';
    return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
  }

  var toastWrap = $('#toastWrap');
  function toast(msg, kind) {
    if (!toastWrap) return;
    var t = document.createElement('div');
    t.className = 'toast' + (kind === 'bad' ? ' bad' : '');
    t.textContent = msg;
    toastWrap.appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .25s, transform .25s';
      t.style.opacity = '0';
      t.style.transform = 'translateY(6px)';
      setTimeout(function () { t.remove(); }, 260);
    }, 2600);
  }

  /* 확인 모달 */
  var confirmCb = null;
  function askConfirm(title, msg, onYes, yesLabel) {
    $('#confirmTitle').textContent = title;
    $('#confirmMsg').textContent = msg;
    $('#confirmYes').textContent = yesLabel || '확인';
    confirmCb = onYes;
    $('#confirmOverlay').hidden = false;
  }
  $('#confirmNo').addEventListener('click', function () { $('#confirmOverlay').hidden = true; confirmCb = null; });
  $('#confirmYes').addEventListener('click', function () {
    $('#confirmOverlay').hidden = true;
    var cb = confirmCb; confirmCb = null;
    if (cb) cb();
  });

  /* ---------------------------------------------------------
     2. 시계 · 화면 전환
     --------------------------------------------------------- */
  function tickClock() {
    var p = nowParts();
    $('#clockTime').textContent = p.time;
    $('#clockDate').textContent = p.y + '년 ' + p.m + '월 ' + p.d + '일 (' + DOW[p.dow] + ')';
    $('#todayDate').textContent = p.m + '월 ' + p.d + '일 (' + DOW[p.dow] + ')';
  }

  function switchView(name) {
    if (state.mode === 'scan') stopScan(true);
    if (name !== 'members') membersUnlocked = false;   // 구성원 탭을 나가면 다시 잠금
    if (name !== 'kiosk') { stopPreLoop(); }
    document.querySelectorAll('.tab').forEach(function (t) {
      var on = t.dataset.view === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('is-active', v.id === 'view-' + name);
    });
    if (name === 'records') renderRecords();
    if (name === 'members') { renderMembers(); renderStorageInfo(); }
    if (name === 'kiosk') { renderToday(); startCamera(); preLoopKick(); }
  }
  /* 구성원 탭은 관리자 비밀번호를 통과해야 열린다(설정·구성원 변경 보호) */
  var membersUnlocked = false;
  function openMembersTab() {
    if (membersUnlocked) {
      switchView('members');
      setTimeout(function () { if ($('#inpName')) $('#inpName').focus(); }, 120);
      return;
    }
    askPin({
      title: '구성원 · 설정 잠금',
      msg: '구성원 등록과 설정은 관리자만 바꿀 수 있어요. 접근 비밀번호를 입력하세요.',
      yesLabel: '열기',
      brand: true
    }, function () {
      membersUnlocked = true;
      switchView('members');
    });
  }

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      if (t.dataset.view === 'members') { openMembersTab(); return; }
      switchView(t.dataset.view);
    });
  });
  $('#btnGoMembers').addEventListener('click', openMembersTab);

  /* ---------------------------------------------------------
     3. AI 모델
     --------------------------------------------------------- */
  function setChip(kind, text) {
    var chip = $('#modelChip');
    chip.className = 'status-chip' + (kind ? ' is-' + kind : '');
    $('#modelChipTxt').textContent = text;
  }
  $('#modelChip').addEventListener('click', function () {
    if ($('#modelChip').classList.contains('is-error')) initModels();
  });

  async function initModels() {
    if (state.modelLoading || state.modelReady) return;
    state.modelLoading = true;
    setChip('loading', 'AI 모델 준비 중…');
    try {
      if (!window.faceapi) throw new Error('face-api 스크립트를 불러오지 못했어요 (vendor/face-api.js)');

      if (faceapi.tf) {
        var backendOk = false;
        try { backendOk = await faceapi.tf.setBackend('webgl'); } catch (e) { console.warn('webgl backend', e); }
        if (!backendOk) {
          try { await faceapi.tf.setBackend('cpu'); } catch (e) { console.warn('cpu backend', e); }
        }
        try { await faceapi.tf.ready(); } catch (e) { console.warn('tf.ready', e); }
      }

      var base = new URL('models/', document.baseURI).href;
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(base),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(base),
        faceapi.nets.faceRecognitionNet.loadFromUri(base)
      ]);

      // 워밍업(첫 인식 지연 방지)
      try {
        var warm = document.createElement('canvas');
        warm.width = 128; warm.height = 128;
        var g = warm.getContext('2d');
        g.fillStyle = '#8a8a8a'; g.fillRect(0, 0, 128, 128);
        await faceapi.detectAllFaces(warm, new faceapi.TinyFaceDetectorOptions({ inputSize: 160 }))
          .withFaceLandmarks(true).withFaceDescriptors();
      } catch (e) { console.warn('warmup', e); }

      state.modelReady = true;
      setChip('ready', 'AI 인식 준비 완료');
      preLoopKick();
    } catch (e) {
      console.error('[model]', e);
      setChip('error', '모델 로딩 실패 · 눌러서 재시도');
      toast('얼굴 인식 모델을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.', 'bad');
    } finally {
      state.modelLoading = false;
      renderToday();
    }
  }

  function detOptions(inputSize, scoreThreshold) {
    return new faceapi.TinyFaceDetectorOptions({
      inputSize: inputSize || state.settings.inputSize,
      scoreThreshold: scoreThreshold || 0.45
    });
  }

  /* 얼굴 검출 + 랜드마크 + 128차원 특징 벡터 */
  async function detectFaces(input, inputSize, scoreThreshold) {
    return faceapi.detectAllFaces(input, detOptions(inputSize, scoreThreshold))
      .withFaceLandmarks(true)
      .withFaceDescriptors();
  }

  function normalizeDescriptor(arr) {
    var n = 0, i;
    for (i = 0; i < arr.length; i++) n += arr[i] * arr[i];
    n = Math.sqrt(n) || 1;
    var out = new Array(arr.length);
    for (i = 0; i < arr.length; i++) out[i] = arr[i] / n;
    return out;
  }
  function avgDescriptor(list) {
    var out = new Array(128).fill(0), i, j;
    for (i = 0; i < list.length; i++) for (j = 0; j < 128; j++) out[j] += list[i][j];
    for (j = 0; j < 128; j++) out[j] /= list.length;
    return normalizeDescriptor(out);
  }

  /* 등록된 구성원 중 가장 가까운 사람 */
  function bestMatch(faces) {
    var best = null;
    for (var i = 0; i < faces.length; i++) {
      var d = normalizeDescriptor(Array.prototype.slice.call(faces[i].descriptor));
      for (var j = 0; j < state.members.length; j++) {
        var m = state.members[j];
        var dist = faceapi.euclideanDistance(d, m.descriptor);
        if (!best || dist < best.distance) best = { member: m, distance: dist, face: faces[i] };
      }
    }
    return best;
  }

  /* ---------------------------------------------------------
     4. 카메라
     --------------------------------------------------------- */
  var video = $('#video');

  function showCamProblem(title, msg) {
    var ph = $('#camPlaceholder');
    ph.hidden = false;
    ph.querySelector('.ph-title').textContent = title;
    $('#camPlaceholderMsg').textContent = msg;
    $('#btnCamRetry').hidden = false;
    state.cameraReady = false;
  }
  function hideCamPlaceholder() {
    $('#camPlaceholder').hidden = true;
    $('#btnCamRetry').hidden = true;
  }
  $('#btnCamRetry').addEventListener('click', function () {
    $('#camPlaceholderMsg').textContent = '카메라를 다시 켜는 중이에요…';
    $('#btnCamRetry').hidden = true;
    startCamera();
  });

  async function startCamera() {
    if (state.cameraReady && state.stream && state.stream.active) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCamProblem('카메라를 사용할 수 없어요', '안드로이드 크롬(Chrome)에서 이 주소를 다시 열어 주세요.');
      return false;
    }
    $('#camPlaceholderMsg').textContent = '잠시만 기다려 주세요.';
    try {
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }
      });
      state.stream = stream;
      video.srcObject = stream;
      try { await video.play(); } catch (e) { /* 자동재생 차단 시 아래 안내 */ }
      state.cameraReady = true;
      hideCamPlaceholder();
      setHint('얼굴을 카메라에 비춰 주세요');
      preLoopKick();
      var regVideo = $('#regVideo');
      if (!$('#regOverlay').hidden && !state.reg.thumb) {
        regVideo.srcObject = stream;
        regVideo.play().catch(function () {});
        $('#regPlaceholder').hidden = true;
      }
      return true;
    } catch (err) {
      console.warn('[camera]', err);
      var n = err && err.name;
      if (n === 'NotAllowedError' || n === 'SecurityError') {
        showCamProblem('카메라 권한이 꺼져 있어요', '주소창 오른쪽 ⋮ → 설정 → 카메라 → 허용으로 바꾼 뒤 [카메라 다시 켜고] 눌러 주세요.');
      } else if (n === 'NotFoundError' || n === 'OverconstrainedError') {
        showCamProblem('카메라를 찾지 못했어요', '이 기기에 전면 카메라가 있는지 확인해 주세요.');
      } else if (n === 'NotReadableError') {
        showCamProblem('카메라가 다른 앱에서 사용 중이에요', '다른 앱을 닫고 [카메라 다시 켜기]를 눌러 주세요.');
      } else {
        showCamProblem('카메라를 켜지 못했어요', String((err && err.message) || err));
      }
      return false;
    }
  }

  function stopCamera() {
    try {
      if (state.stream) state.stream.getTracks().forEach(function (t) { t.stop(); });
    } catch (e) { /* noop */ }
    state.stream = null;
    state.cameraReady = false;
    try { video.srcObject = null; } catch (e) { /* noop */ }
    var rv = $('#regVideo');
    try { rv.pause(); rv.srcObject = null; } catch (e) { /* noop */ }
  }

  function setHint(text, warn) {
    var h = $('#camHint');
    h.textContent = text;
    h.classList.toggle('warn', !!warn);
  }

  /* ---------------------------------------------------------
     5. 소리
     --------------------------------------------------------- */
  var actx = null;
  function audioCtx() {
    if (!actx) {
      try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
    }
    if (actx.state === 'suspended') actx.resume().catch(function () {});
    return actx;
  }
  function tone(ctx, freq, start, dur, type, vol) {
    var o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + start;
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.18, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.03);
  }
  function playDing() {
    var ctx = audioCtx(); if (!ctx) return;
    tone(ctx, 1046.5, 0, 0.55, 'sine', 0.22);
    tone(ctx, 1568.0, 0.005, 0.35, 'sine', 0.08);
    tone(ctx, 784.0, 0.17, 0.7, 'sine', 0.2);
  }
  function playBuzz() {
    var ctx = audioCtx(); if (!ctx) return;
    tone(ctx, 320, 0, 0.14, 'square', 0.09);
    tone(ctx, 240, 0.16, 0.22, 'square', 0.09);
  }

  /* ---------------------------------------------------------
     6. 기록
     --------------------------------------------------------- */
  /* 그 날짜·구성원의 같은 구분(출근/퇴근) 기록 찾기 — 없으면 null */
  function sameTypeRecord(dateStr, member, type) {
    var found = null;
    state.records.forEach(function (r) {
      if (r.date !== dateStr || r.type !== type) return;
      if (!((member.id && r.memberId === member.id) || r.name === member.name)) return;
      if (!found) { found = r; return; }
      // 출근은 가장 이른 시각, 퇴근은 가장 늦은 시각을 안내한다(표에 보이는 값과 같게)
      if (type === 'in' ? (r.ts || 0) < (found.ts || 0) : (r.ts || 0) > (found.ts || 0)) found = r;
    });
    return found;
  }

  function addRecord(member, type) {
    var p = nowParts();
    // 하루 1출근·1퇴근 — 오늘 같은 구분을 이미 찍었으면 새로 저장하지 않는다
    var today = sameTypeRecord(p.date, member, type);
    if (today) {
      return { dup: true, sameDay: true, record: today };
    }
    var rec = {
      id: uid(), memberId: member.id, name: member.name, type: type,
      y: p.y, m: p.m, d: p.d, date: p.date, time: p.time,
      hh: p.hh, mm: p.mm, dow: p.dow, ts: p.ts
    };
    state.records.push(rec);
    saveRecords();
    return { dup: false, record: rec };
  }

  /* ---------------------------------------------------------
     7. 출퇴근 인식 흐름
     --------------------------------------------------------- */
  function setActionEnabled(on) {
    $('#btnIn').disabled = !on;
    $('#btnOut').disabled = !on;
  }

  async function startScan(type) {
    if (state.mode !== 'idle') return;
    if (state.members.length === 0) {
      toast('먼저 구성원에서 이름과 얼굴을 등록해 주세요.', 'bad');
      return;
    }
    if (!state.modelReady) {
      toast(state.modelLoading ? 'AI 모델을 불러오는 중이에요. 10초만 기다려 주세요.' : 'AI 모델이 준비되지 않았어요. 위쪽 상태를 눌러 다시 시도해 주세요.', 'bad');
      return;
    }
    if (!state.cameraReady) {
      var ok = await startCamera();
      if (!ok) { toast('카메라를 켤 수 없어요. 화면의 안내를 확인해 주세요.', 'bad'); return; }
    }

    state.mode = 'scan';
    state.scanType = type;
    state.streak = null;
    var token = ++state.scanToken;
    var typeLbl = type === 'in' ? '출근' : '퇴근';

    $('#scanBadgeTxt').textContent = typeLbl + ' 얼굴을 확인하는 중…';
    $('#scanBadge').hidden = false;
    showFaceScore(null, false);
    $('#camStage').classList.add('scanning');
    setHint('얼굴을 화면 가운데에 맞춰 주세요');
    setActionEnabled(false);
    audioCtx(); // 사용자 제스처에서 오디오 활성화

    var deadline = Date.now() + SCAN_TIMEOUT;
    var unmatched = 0;

    while (Date.now() < deadline && token === state.scanToken) {
      var faces = [];
      try {
        faces = await detectFaces(video, state.settings.inputSize, 0.45);
      } catch (e) {
        console.warn('[scan]', e);
      }
      if (token !== state.scanToken) return;

      if (!faces.length) {
        unmatched = 0;
        state.streak = null;
        $('#scanBadgeTxt').textContent = typeLbl + ' 얼굴을 확인하는 중…';
        setHint('얼굴을 화면 가운데에 맞춰 주세요');
      } else {
        var best = bestMatch(faces);
        var ok = !!(best && best.distance <= state.settings.threshold);
        if (best) {
          $('#scanBadgeTxt').textContent = typeLbl + ' 얼굴 확인 중 · ' +
            (ok ? '오차 ' : '가장 가까운 오차 ') + best.distance.toFixed(2);
        }
        if (ok) {
          // 연속 2프레임 같은 사람일 때만 기록 (한 프레임 우연한 오인식 차단)
          if (state.streak && state.streak.id === best.member.id) state.streak.n++;
          else state.streak = { id: best.member.id, n: 1 };
          if (state.streak.n >= PRE_CONFIRM_FRAMES) {
            finishScan(best.member, best.distance);
            return;
          }
          setHint('한 번 더 확인하는 중…');
        } else {
          state.streak = null;
          unmatched++;
          if (unmatched >= 4) {
            setHint('등록된 얼굴이 아니에요 · 구성원에서 등록하세요', true);
          } else {
            setHint('조금 더 가까이, 정면으로 봐 주세요');
          }
        }
      }
      await sleep(SCAN_MS);
    }

    if (token === state.scanToken) {
      stopScan(true);
      playBuzz();
      showResultBox({
        kind: 'bad', icon: '!', name: '다시 한 번',
        type: '얼굴을 알아보지 못했어요',
        time: '밝은 곳에서 정면을 바라보고 다시 눌러 주세요'
      });
    }
  }

  function stopScan(keepHint) {
    state.scanToken++;
    state.mode = 'idle';
    state.scanType = null;
    state.streak = null;
    $('#scanBadge').hidden = true;
    showFaceScore(null, false);
    $('#camStage').classList.remove('scanning');
    setActionEnabled(true);
    if (!keepHint) setHint('얼굴을 카메라에 비춰 주세요');
    preLoopKick();
  }

  function finishScan(member, distance) {
    var type = state.scanType;
    stopScan(true);
    commitRecord(member, type, distance);
  }

  /* 실제 저장 + 성공 오버레이 */
  function commitRecord(member, type, distance) {
    var res = addRecord(member, type);
    var rec = res.record;
    clearRecognized();

    var lbl = type === 'in' ? '출근' : '퇴근';
    if (res.dup) {
      toast(res.sameDay
        ? member.name + '님은 오늘 이미 ' + lbl + '했어요 (' + rec.time + ')'
        : member.name + '님 ' + lbl + '은 ' + rec.time + '에 이미 기록했어요');
    } else {
      playDing();
      // 저장은 위에서 이미 끝났다 — 텔레그램은 기다리지 않고 뒤에서 보낸다
      tgNotifyRecord(rec);
      // 구글 시트도 마찬가지로 저장이 끝난 뒤 뒤에서 보낸다 (실패해도 화면은 그대로)
      shSyncPair(rec.date, rec.name, rec.memberId, { type: lbl, time: rec.time, note: '얼굴 인식' });
    }
    showResultBox({
      kind: res.dup ? 'info' : (type === 'in' ? 'ok' : 'out'),
      icon: res.dup ? 'i' : '✓',
      name: member.name + '님',
      type: res.dup
        ? (res.sameDay ? '오늘 이미 ' + lbl + '했어요' : lbl + '은 이미 기록됨')
        : (lbl + ' 완료!'),
      time: res.sameDay ? '기록 시각 ' + rec.time : rec.date + ' ' + rec.time
    });
    renderToday();
    renderRecordsIfVisible();
    if (navigator.vibrate) { try { navigator.vibrate(res.dup ? 30 : [40, 60, 40]); } catch (e) {} }
    if (typeof distance === 'number') console.log('[match]', member.name, distance.toFixed(3));
  }

  /* 결과 오버레이 */
  var resultTimer = null;
  function showResultBox(o) {
    var overlay = $('#resultOverlay');
    $('#resultIco').className = 'result-ico ' + (o.kind || 'ok');
    $('#resultIco').textContent = o.icon || '✓';
    $('#resultName').textContent = o.name;
    $('#resultType').textContent = o.type;
    $('#resultTime').textContent = o.time;
    overlay.hidden = false;
    clearTimeout(resultTimer);
    resultTimer = setTimeout(closeResult, o.kind === 'bad' ? 4200 : 3400);
  }
  function closeResult() {
    clearTimeout(resultTimer);
    $('#resultOverlay').hidden = true;
    if (state.mode === 'idle') setHint('얼굴을 카메라에 비춰 주세요');
    preLoopKick();
  }
  $('#resultClose').addEventListener('click', closeResult);
  $('#resultOverlay').addEventListener('click', function (e) {
    if (e.target === $('#resultOverlay')) closeResult();
  });
  $('#btnScanCancel').addEventListener('click', function () {
    stopScan();
    setHint('취소했어요');
  });
  $('#btnIn').addEventListener('click', function () { onActionClick('in'); });
  $('#btnOut').addEventListener('click', function () { onActionClick('out'); });

  /* =========================================================
     상시 얼굴 사전 인식 (얼굴 먼저 → 버튼)
     ========================================================= */
  var PRE_MS = 380;            // 사전 인식 주기(416 검출 + 2프레임 확인 고려)
  var RECOGNIZED_TTL = 3000;   // 버튼을 눌렀을 때 "방금 인식"으로 인정하는 시간
  var FACE_GONE_MS = 2000;     // 얼굴이 사라진 뒤 해제까지
  var preRunning = false;
  var preStop = false;

  function preLoopActive() {
    return state.modelReady && state.cameraReady && !!state.stream && state.stream.active &&
      state.mode === 'idle' &&
      $('#lockScreen').hidden === true &&
      $('#resultOverlay').hidden === true &&
      $('#regOverlay').hidden === true &&
      $('#pinOverlay').hidden === true &&
      $('#delPinOverlay').hidden === true &&
      $('#editOverlay').hidden === true &&
      $('#addOverlay').hidden === true &&
      $('#view-kiosk').classList.contains('is-active') &&
      document.visibilityState === 'visible';
  }

  function preLoopKick() {
    if (preRunning || !preLoopActive()) return;
    preLoopRun();
  }

  async function preLoopRun() {
    preRunning = true;
    preStop = false;
    while (!preStop) {
      if (!preLoopActive()) break;
      try { await preStep(); } catch (e) { console.warn('[pre]', e); }
      await sleep(PRE_MS);
    }
    preRunning = false;
    // 조건이 다시 갖춰지면 다음 호출에서 재시작
  }
  function stopPreLoop() { preStop = true; }

  async function preStep() {
    if (!preLoopActive()) return;
    var faces = [];
    try {
      faces = await detectFaces(video, PRE_INPUT_SIZE, 0.5);
    } catch (e) {
      return;
    }
    if (!preLoopActive()) return;
    if (!faces.length) {
      resetPreStreak();
      showFaceScore(null, false);
      ageRecognized();
      return;
    }

    var best = bestMatch(faces);
    var matched = !!(best && best.distance <= state.settings.threshold);

    if (matched) {
      state.missStreak = 0;
      if (state.streak && state.streak.id === best.member.id) state.streak.n++;
      else state.streak = { id: best.member.id, n: 1 };

      var confirmed = state.streak.n >= PRE_CONFIRM_FRAMES;
      var samePerson = state.recognized && state.recognized.member.id === best.member.id;

      if (confirmed) {
        state.recognized = { member: best.member, distance: best.distance, at: Date.now(), lastSeen: Date.now() };
        if (samePerson && !$('#recBadge').hidden) paintRecognizedScore(best.distance);
        else paintRecognized();
        showFaceScore(null, false);   // 점수는 인식 배지 안에 표시
      } else {
        // 첫 프레임: 아직 확정 전 — 다른 사람 배지가 떠 있으면 즉시 내린다
        if (state.recognized && !samePerson) clearRecognized();
        showFaceScore(best.distance, false);
      }
    } else {
      resetPreStreak();
      state.missStreak++;
      showFaceScore(best ? best.distance : null, true);
      // 얼굴은 있는데 등록된 사람이 아님 → 잠시 뒤 배지 해제(다른 사람이 등록자로 기록되는 것 방지)
      if (state.recognized && state.missStreak >= MISS_CLEAR_FRAMES) clearRecognized();
      else if (!state.recognized) ageRecognized();
    }
  }

  function resetPreStreak() {
    state.streak = null;
  }

  function ageRecognized() {
    if (!state.recognized) return;
    if (Date.now() - state.recognized.lastSeen > FACE_GONE_MS) {
      clearRecognized();
    }
  }

  function clearRecognized() {
    var had = !!state.recognized;
    state.recognized = null;
    state.missStreak = 0;
    if (had) paintRecognized();
  }

  /* 카메라 위 작은 점수 표시 — 관리자가 현장에서 임계값을 판단할 수 있게 */
  function showFaceScore(distance, unmatched) {
    var el = $('#faceScore');
    if (!el) return;
    if (distance == null || !isFinite(distance)) { el.hidden = true; return; }
    var d = Number(distance).toFixed(2);
    el.hidden = false;
    el.classList.toggle('warn', !!unmatched);
    $('#faceScoreTxt').textContent = unmatched
      ? '미등록 얼굴 · 가장 가까운 오차 ' + d
      : '오차 ' + d + (state.streak && state.streak.n < PRE_CONFIRM_FRAMES ? ' · 확인 중' : '');
  }

  function paintRecognizedScore(distance) {
    var sub = $('#recSub');
    if (sub && isFinite(distance)) sub.textContent = '오차 ' + Number(distance).toFixed(2) + ' · 출근·퇴근 버튼을 누르세요';
  }

  function paintRecognized() {
    var badge = $('#recBadge');
    var rec = state.recognized;
    var fresh = rec && (Date.now() - rec.at) <= RECOGNIZED_TTL;
    if (rec) {
      $('#recTxt').textContent = rec.member.name + '님 인식됨';
      paintRecognizedScore(rec.distance);
      if (!isFinite(rec.distance)) $('#recSub').textContent = '출근·퇴근 버튼을 누르세요';
      badge.hidden = false;
      $('#btnIn').classList.add('is-ready');
      $('#btnOut').classList.add('is-ready');
      setHint('버튼을 눌러 주세요');
      if (fresh) { /* 최근 인식 */ }
    } else {
      badge.hidden = true;
      $('#btnIn').classList.remove('is-ready');
      $('#btnOut').classList.remove('is-ready');
      if (state.mode === 'idle') setHint('얼굴을 카메라에 비춰 주세요');
    }
  }

  function onActionClick(type) {
    if (state.mode !== 'idle') return;
    var rec = state.recognized;
    if (rec && (Date.now() - rec.at) <= RECOGNIZED_TTL) {
      commitRecord(rec.member, type, rec.distance);   // 추가 스캔 없이 바로 기록
      return;
    }
    if (rec) {
      toast('얼굴을 다시 한 번 확인할게요');
    } else {
      setHint('얼굴을 카메라에 비춰 주세요', true);
      toast('먼저 카메라에 얼굴을 비춰 주세요. 잠시 확인한 뒤 기록할게요.');
    }
    startScan(type);
  }

  /* 오늘 기록 — 구성원별 한 줄: [출] 이름 시각 · [퇴] 이름 시각 */
  function renderToday() {
    var strip = $('#todayStrip');
    var p = nowParts();
    var list = state.members.map(function (m) {
      return { memberId: m.id, name: m.name, inT: null, outT: null };
    });
    state.records.forEach(function (r) {
      if (r.date !== p.date) return;
      var slot = null;
      for (var i = 0; i < list.length; i++) {
        var x = list[i];
        if ((r.memberId && x.memberId === r.memberId) || x.name === r.name) { slot = x; break; }
      }
      // 구성원에서 지운 사람의 오늘 기록도 한 줄로 보여 준다
      if (!slot) {
        slot = { memberId: r.memberId || null, name: r.name, inT: null, outT: null };
        list.push(slot);
      }
      var tp = (typeof r.hh === 'number' && typeof r.mm === 'number') ? { hh: r.hh, mm: r.mm } : parseHM(r.time);
      if (!tp) return;
      var t = tp.hh * 60 + tp.mm;
      if (r.type === 'in') { if (slot.inT === null || t < slot.inT) slot.inT = t; }
      else if (slot.outT === null || t > slot.outT) slot.outT = t;
    });

    if (!list.length) {
      strip.innerHTML = '<span class="empty-mini">아직 오늘 기록이 없어요</span>';
    } else {
      strip.innerHTML = list.map(function (s) {
        var inT = s.inT === null ? '—' : fmtHm(s.inT);
        var outT = s.outT === null ? '—' : fmtHm(s.outT);
        return '<div class="today-line">' +
          '<span class="chip in' + (s.inT === null ? ' is-none' : '') + '"><span class="k">출</span>' +
            '<b>' + esc(s.name) + '</b><span class="t">' + inT + '</span></span>' +
          '<span class="chip out' + (s.outT === null ? ' is-none' : '') + '"><span class="k">퇴</span>' +
            '<b>' + esc(s.name) + '</b><span class="t">' + outT + '</span></span>' +
          '</div>';
      }).join('');
    }
    $('#setupBanner').hidden = state.members.length > 0;
  }

  /* ---------------------------------------------------------
     8. 기록 보기
     --------------------------------------------------------- */
  function monthRecords(y, m) {
    return state.records.filter(function (r) { return r.y === y && r.m === m; })
      .sort(function (a, b) { return a.ts - b.ts; });
  }

  /* 날짜+사람 단위로 출근/퇴근 묶기 (날짜 오름차순, 같은 날 이름순) */
  function groupDayRows(recs) {
    var map = new Map();
    recs.forEach(function (r) {
      var key = r.date + '|' + (r.memberId || r.name);
      var row = map.get(key);
      if (!row) {
        row = { key: key, y: r.y, m: r.m, d: r.d, date: r.date, dow: r.dow, name: r.name, memberId: r.memberId, inRec: null, outRec: null, inT: null, outT: null, ts: r.ts };
        map.set(key, row);
      }
      var t = r.hh * 60 + r.mm;
      if (r.type === 'in') {
        if (row.inT === null || t < row.inT) { row.inT = t; row.inRec = r; }
      } else {
        if (row.outT === null || t > row.outT) { row.outT = t; row.outRec = r; }
      }
    });
    return Array.from(map.values()).sort(function (a, b) {
      return (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.name.localeCompare(b.name, 'ko');
    });
  }
  function dayRows(y, m) { return groupDayRows(monthRecords(y, m)); }
  /* 전체 기간(엑셀 내보내기용) */
  function allDayRows() { return groupDayRows(state.records.slice()); }

  function workMinutes(row) {
    if (row.inT === null || row.outT === null) return null;
    var d = row.outT - row.inT;
    if (d < 0) d += 1440;
    return d;
  }

  function memberThumb(memberId, name) {
    var m = state.members.find(function (x) { return x.id === memberId || x.name === name; });
    return m && m.thumb ? m.thumb : '';
  }
  function avatarHtml(memberId, name) {
    var th = memberThumb(memberId, name);
    if (th) return '<span class="avatar"><img src="' + th + '" alt=""></span>';
    return '<span class="avatar">' + esc(String(name).slice(0, 1)) + '</span>';
  }

  function fillSelects() {
    var selY = $('#selYear'), selM = $('#selMonth');
    var years = {};
    state.records.forEach(function (r) { years[r.y] = 1; });
    years[nowParts().y] = 1;
    var ys = Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
    var keepY = selY.value ? Number(selY.value) : nowParts().y;
    var keepM = selM.value ? Number(selM.value) : nowParts().m;
    selY.innerHTML = ys.map(function (y) { return '<option value="' + y + '">' + y + '년</option>'; }).join('');
    selM.innerHTML = Array.from({ length: 12 }, function (_, i) {
      return '<option value="' + (i + 1) + '">' + (i + 1) + '월</option>';
    }).join('');
    selY.value = ys.indexOf(keepY) >= 0 ? keepY : ys[0];
    selM.value = keepM;
  }

  function renderRecords() {
    fillSelects();
    var y = Number($('#selYear').value) || nowParts().y;
    var m = Number($('#selMonth').value) || nowParts().m;
    var rows = dayRows(y, m);

    var people = {};
    var totalMin = 0, workedDays = 0, minSum = 0, cntMin = 0;
    rows.forEach(function (r) {
      people[r.memberId || r.name] = 1;
      if (r.inT !== null) workedDays++;
      var w = workMinutes(r);
      if (w != null) { totalMin += w; minSum += w; cntMin++; }
    });
    var peopleCount = Object.keys(people).length;

    var avgMin = cntMin ? Math.round(minSum / cntMin) : 0;
    $('#statRow').innerHTML = [
      stat('근무 인원', peopleCount, '명'),
      stat('출근 일수', workedDays, '일'),
      stat('총 근무시간', Math.floor(totalMin / 60), '시간 ' + pad2(totalMin % 60) + '분'),
      stat('일 평균 근무', Math.floor(avgMin / 60), '시간 ' + pad2(avgMin % 60) + '분')
    ].join('');

    var body = $('#recordsBody');
    if (!rows.length) {
      body.innerHTML = '<div class="empty-state"><div class="ico">🗓️</div><p>' + y + '년 ' + m + '월에는 아직 출퇴근 기록이 없어요.</p></div>';
      return;
    }

    if (state.rview === 'all') {
      body.innerHTML = '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>일자</th><th>요일</th><th>이름</th><th>구분</th><th>시각</th><th></th></tr></thead><tbody>' +
        monthRecords(y, m).map(function (r) {
          var desc = r.name + ' · ' + r.m + '월 ' + r.d + '일 ' + (r.type === 'in' ? '출근' : '퇴근') + ' ' + r.time;
          return '<tr><td class="num">' + pad2(r.m) + '/' + pad2(r.d) + '</td>' +
            '<td>' + DOW[r.dow] + '</td>' +
            '<td>' + esc(r.name) + '</td>' +
            '<td class="' + (r.type === 'in' ? 't-in' : 't-out') + '">' + (r.type === 'in' ? '출근' : '퇴근') + '</td>' +
            '<td class="num">' + r.time + '</td>' +
            actCell({ ids: [r.id], desc: desc, recId: r.id }) + '</tr>';
        }).join('') +
        '</tbody></table></div>';
    } else if (state.rview === 'day') {
      var byDate = {};
      rows.forEach(function (r) { (byDate[r.date] = byDate[r.date] || []).push(r); });
      body.innerHTML = Object.keys(byDate).map(function (date) {
        var list = byDate[date];
        var d = list[0];
        return '<div class="person-block">' +
          '<div class="person-head"><div class="nm">' + d.m + '월 ' + d.d + '일</div>' +
          '<div class="meta">' + DOW[d.dow] + '요일 · ' + list.length + '명</div></div>' +
          '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>이름</th><th>출근</th><th>퇴근</th><th>근무</th><th></th></tr></thead><tbody>' +
          list.map(function (r) {
            var w = workMinutes(r);
            return '<tr><td>' + esc(r.name) + '</td>' +
              '<td class="num ' + (r.inT === null ? 't-none' : 't-in') + '">' + (r.inT === null ? '—' : r.inRec.time) + '</td>' +
              '<td class="num ' + (r.outT === null ? 't-none' : 't-out') + '">' + (r.outT === null ? '—' : r.outRec.time) + '</td>' +
              '<td class="num">' + (w == null ? '—' : fmtMinutes(w)) + '</td>' +
              actCell({ ids: rowIds(r), desc: rowDesc(r), key: r.key }) + '</tr>';
          }).join('') +
          '</tbody></table></div></div>';
      }).join('');
    } else {
      var groups = {};
      rows.forEach(function (r) {
        var k = r.memberId || r.name;
        (groups[k] = groups[k] || { name: r.name, memberId: r.memberId, rows: [] }).rows.push(r);
      });
      var keys = Object.keys(groups).sort(function (a, b) { return groups[a].name.localeCompare(groups[b].name, 'ko'); });
      body.innerHTML = keys.map(function (k) {
        var g = groups[k];
        var days = g.rows.filter(function (r) { return r.inT !== null; }).length;
        var tot = g.rows.reduce(function (s, r) { var w = workMinutes(r); return s + (w || 0); }, 0);
        return '<div class="person-block">' +
          '<div class="person-head">' + avatarHtml(g.memberId, g.name) +
          '<div class="nm">' + esc(g.name) + '</div>' +
          '<div class="meta">출근 <b>' + days + '일</b> · 합계 <b>' + (tot ? fmtMinutes(tot) : '0시간') + '</b></div></div>' +
          '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>일자</th><th>요일</th><th>출근</th><th>퇴근</th><th>근무</th><th></th></tr></thead><tbody>' +
          g.rows.map(function (r) {
            var w = workMinutes(r);
            return '<tr><td class="num">' + pad2(r.m) + '/' + pad2(r.d) + '</td>' +
              '<td>' + DOW[r.dow] + '</td>' +
              '<td class="num ' + (r.inT === null ? 't-none' : 't-in') + '">' + (r.inT === null ? '—' : r.inRec.time) + '</td>' +
              '<td class="num ' + (r.outT === null ? 't-none' : 't-out') + '">' + (r.outT === null ? '미퇴근' : r.outRec.time) + '</td>' +
              '<td class="num">' + (w == null ? '—' : fmtMinutes(w)) + '</td>' +
              actCell({ ids: rowIds(r), desc: rowDesc(r), key: r.key }) + '</tr>';
          }).join('') +
          '</tbody></table></div></div>';
      }).join('');
    }
  }

  /* 행(사람+날짜) 삭제용 id·설명 */
  function rowIds(r) {
    return [r.inRec && r.inRec.id, r.outRec && r.outRec.id].filter(Boolean);
  }
  function rowDesc(r) {
    var d = r.name + ' · ' + r.m + '월 ' + r.d + '일';
    if (r.inRec) d += ' 출근 ' + r.inRec.time;
    if (r.outRec) d += ' / 퇴근 ' + r.outRec.time;
    return d;
  }
  /* 행 오른쪽 버튼 묶음([수정][삭제]) */
  function actCell(o) {
    o = o || {};
    var h = '';
    if (o.recId || o.key) {
      h += '<button class="edit-btn" type="button" data-edit-rec="' + esc(o.recId || '') +
        '" data-edit-key="' + esc(o.key || '') + '" data-desc="' + esc(o.desc || '') + '">수정</button>';
    }
    if (o.ids && o.ids.length) {
      h += '<button class="del-btn" type="button" data-del="' + esc(o.ids.join(' ')) +
        '" data-desc="' + esc(o.desc || '') + '">삭제</button>';
    }
    return '<td class="num act-cell">' + h + '</td>';
  }

  /* 수정 버튼 → 비밀번호 확인 → 수정 모달 */
  $('#recordsBody').addEventListener('click', function (e) {
    var eb = e.target.closest('[data-edit-key],[data-edit-rec]');
    if (eb) {
      askEdit(eb.getAttribute('data-edit-rec') || '', eb.getAttribute('data-edit-key') || '',
        eb.getAttribute('data-desc') || '이 기록');
      return;
    }
    var b = e.target.closest('[data-del]');
    if (!b) return;
    var ids = String(b.dataset.del || '').split(' ').filter(Boolean);
    if (!ids.length) return;
    askDelete(ids, b.dataset.desc || '이 기록');
  });

  function askDelete(ids, desc) {
    askPin({
      title: '기록 삭제',
      msg: desc + ' — 이 기록을 지우려면 접근 비밀번호를 입력하세요.'
    }, function () {
      var before = state.records.length;
      state.records.forEach(function (r) {
        if (ids.indexOf(r.id) !== -1) shMark(r.date, r.name, r.memberId);
      });
      state.records = state.records.filter(function (r) { return ids.indexOf(r.id) === -1; });
      saveRecords();
      shPushDirty();
      renderToday(); renderRecords(); renderStorageInfo();
      toast((before - state.records.length) + '건을 삭제했어요');
    });
  }

  /* ---------------------------------------------------------
     8-1. 출퇴근 시간 수정 (관리자 비밀번호 확인 후)
     --------------------------------------------------------- */
  var editCtx = null;

  function askEdit(recId, key, desc) {
    askPin({
      title: '기록 수정',
      msg: desc + ' — 시간을 고치려면 접근 비밀번호를 입력하세요.',
      yesLabel: '수정',
      brand: true
    }, function () {
      if (recId) openEditRecord(recId);
      else openEditRow(key);
    });
  }

  function findRec(id) {
    for (var i = 0; i < state.records.length; i++) {
      if (state.records[i].id === id) return state.records[i];
    }
    return null;
  }

  function currentYM() {
    return {
      y: Number($('#selYear').value) || nowParts().y,
      m: Number($('#selMonth').value) || nowParts().m
    };
  }

  /* 직원별·일자별: 그 날짜/직원의 출근·퇴근 시각 */
  function openEditRow(key) {
    var ym = currentYM();
    var row = dayRows(ym.y, ym.m).filter(function (r) { return r.key === key; })[0];
    if (!row) { toast('수정할 기록을 찾지 못했어요', 'bad'); return; }
    editCtx = { mode: 'row', row: row };
    $('#editTitle').textContent = '출근·퇴근 시간 수정';
    $('#editDesc').textContent = rowDesc(row);
    $('#editFields').innerHTML =
      '<div class="field"><span>출근 시각</span><div class="time-row">' +
        '<input class="input" id="editIn" type="time" step="60" value="' + (row.inRec ? esc(row.inRec.time) : '') + '">' +
        '<button class="btn btn-ghost btn-sm" type="button" data-clear="editIn">비우기</button></div></div>' +
      '<div class="field"><span>퇴근 시각</span><div class="time-row">' +
        '<input class="input" id="editOut" type="time" step="60" value="' + (row.outRec ? esc(row.outRec.time) : '') + '">' +
        '<button class="btn btn-ghost btn-sm" type="button" data-clear="editOut">비우기</button></div></div>' +
      '<p class="reg-msg">비어 있던 칸에 시각을 넣으면 새로 기록되고, 칸을 비우면 그 기록은 지워져요.</p>';
    showEditModal();
  }

  /* 건별 전체: 그 건의 구분(출근/퇴근)과 시각 */
  function openEditRecord(id) {
    var rec = findRec(id);
    if (!rec) { toast('수정할 기록을 찾지 못했어요', 'bad'); return; }
    editCtx = { mode: 'rec', recId: id };
    $('#editTitle').textContent = '출퇴근 기록 수정';
    $('#editDesc').textContent = rec.name + ' · ' + rec.m + '월 ' + rec.d + '일 ' +
      (rec.type === 'in' ? '출근' : '퇴근') + ' ' + rec.time;
    $('#editFields').innerHTML =
      '<div class="field"><span>구분</span><select class="select" id="editType">' +
        '<option value="in"' + (rec.type === 'in' ? ' selected' : '') + '>출근</option>' +
        '<option value="out"' + (rec.type === 'out' ? ' selected' : '') + '>퇴근</option></select></div>' +
      '<div class="field"><span>시각</span><div class="time-row">' +
        '<input class="input" id="editTime" type="time" step="60" value="' + esc(rec.time) + '">' +
        '<button class="btn btn-ghost btn-sm" type="button" data-clear="editTime">비우기</button></div></div>' +
      '<p class="reg-msg">구분이나 시각을 고칠 수 있고, 시각을 비우면 이 기록이 지워져요.</p>';
    showEditModal();
  }

  function showEditModal() {
    var msg = $('#editMsg');
    msg.innerHTML = '&nbsp;';
    msg.className = 'reg-msg';
    $('#editOverlay').hidden = false;
    stopPreLoop();
    setTimeout(function () {
      var f = $('#editFields').querySelector('input, select');
      if (f) f.focus();
    }, 120);
  }

  function closeEditModal() {
    $('#editOverlay').hidden = true;
    editCtx = null;
    preLoopKick();
  }

  function editError(t) {
    var msg = $('#editMsg');
    msg.textContent = t;
    msg.className = 'reg-msg bad';
  }

  function parseHM(v) {
    var m = /^([0-9]{1,2}):([0-9]{2})/.exec(String(v == null ? '' : v).trim());
    if (!m) return null;
    var hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return { hh: hh, mm: mm, time: pad2(hh) + ':' + pad2(mm) };
  }
  function recTs(base, p) {
    return new Date(base.y, base.m - 1, base.d, p.hh, p.mm, 0, 0).getTime();
  }

  /* 기록 하나의 시각/구분을 바뀄거나(없으면) 새로 만든다 */
  function applyTimeToRecord(rec, type, p, base) {
    shMark(base.date, base.name, base.memberId);
    if (rec) {
      rec.type = type;
      rec.hh = p.hh; rec.mm = p.mm; rec.time = p.time;
      rec.ts = recTs(base, p);
      return rec;
    }
    var nr = {
      id: uid(), name: base.name, memberId: base.memberId || null,
      date: base.date, y: base.y, m: base.m, d: base.d, dow: base.dow,
      hh: p.hh, mm: p.mm, time: p.time, type: type,
      ts: recTs(base, p)
    };
    state.records.push(nr);
    return nr;
  }
  function removeRecordById(id) {
    if (!id) return false;
    var target = null;
    for (var i = 0; i < state.records.length; i++) {
      if (state.records[i].id === id) { target = state.records[i]; break; }
    }
    var before = state.records.length;
    state.records = state.records.filter(function (r) { return r.id !== id; });
    var removed = state.records.length < before;
    if (removed && target) shMark(target.date, target.name, target.memberId);
    return removed;
  }

  function afterEditSave(msg) {
    saveRecords();
    shPushDirty();
    renderToday();
    renderRecords();
    renderStorageInfo();
    closeEditModal();
    toast(msg);
  }

  function saveEdit() {
    if (!editCtx) return;
    var msg = $('#editMsg');
    msg.className = 'reg-msg';

    if (editCtx.mode === 'row') {
      var row = editCtx.row;
      var elIn = $('#editIn'), elOut = $('#editOut');
      if (!elIn || !elOut) return editError('입력칸을 찾지 못했어요. 다시 열어 주세요.');
      var inV = String(elIn.value || '').trim();
      var outV = String(elOut.value || '').trim();
      var inP = inV ? parseHM(inV) : null;
      var outP = outV ? parseHM(outV) : null;
      if (inV && !inP) return editError('출근 시각을 HH:MM 형식으로 입력해 주세요. (예: 09:30)');
      if (outV && !outP) return editError('퇴근 시각을 HH:MM 형식으로 입력해 주세요. (예: 18:00)');

      var base = { y: row.y, m: row.m, d: row.d, dow: row.dow, name: row.name, memberId: row.memberId, date: row.date };
      var changed = 0, removed = 0;

      var inRec = row.inRec ? findRec(row.inRec.id) : null;
      if (inP) {
        if (!inRec || inRec.type !== 'in' || inRec.time !== inP.time) {
          applyTimeToRecord(inRec, 'in', inP, base); changed++;
        }
      } else if (inRec && removeRecordById(inRec.id)) { removed++; }

      var outRec = row.outRec ? findRec(row.outRec.id) : null;
      if (outP) {
        if (!outRec || outRec.type !== 'out' || outRec.time !== outP.time) {
          applyTimeToRecord(outRec, 'out', outP, base); changed++;
        }
      } else if (outRec && removeRecordById(outRec.id)) { removed++; }

      if (!changed && !removed) return editError('바뀐 내용이 없어요.');
      var parts = [];
      if (changed) parts.push(changed + '건 수정');
      if (removed) parts.push(removed + '건 삭제');
      afterEditSave(parts.join(' · ') + '했어요');
      return;
    }

    var rec = findRec(editCtx.recId);
    if (!rec) return editError('이 기록을 찾지 못했어요. 창을 닫고 다시 열어 주세요.');
    var selType = $('#editType');
    var elT = $('#editTime');
    if (!selType || !elT) return editError('입력칸을 찾지 못했어요. 다시 열어 주세요.');
    var type = selType.value === 'out' ? 'out' : 'in';
    var tV = String(elT.value || '').trim();
    if (!tV) {
      removeRecordById(rec.id);
      afterEditSave('기록을 지웠어요');
      return;
    }
    var p = parseHM(tV);
    if (!p) return editError('시각을 HH:MM 형식으로 입력해 주세요. (예: 09:30)');
    if (rec.type === type && rec.time === p.time) return editError('바뀐 내용이 없어요.');
    applyTimeToRecord(rec, type, p, { y: rec.y, m: rec.m, d: rec.d, dow: rec.dow, name: rec.name, memberId: rec.memberId, date: rec.date });
    afterEditSave('기록을 수정했어요');
  }

  $('#editFields').addEventListener('click', function (e) {
    var b = e.target.closest('[data-clear]');
    if (!b) return;
    var inp = $('#' + b.getAttribute('data-clear'));
    if (!inp) return;
    inp.value = '';
    inp.focus();
    var msg = $('#editMsg');
    msg.innerHTML = '&nbsp;';
    msg.className = 'reg-msg';
  });
  $('#editFields').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
  });
  $('#editSave').addEventListener('click', saveEdit);
  $('#editCancel').addEventListener('click', closeEditModal);
  $('#editClose').addEventListener('click', closeEditModal);
  $('#editOverlay').addEventListener('click', function (e) {
    if (e.target === $('#editOverlay')) closeEditModal();
  });

  /* ---------------------------------------------------------
     8-2. 기록 직접 등록 (관리자가 빠뜨린 출퇴근을 새로 넣기)
     --------------------------------------------------------- */
  function openAddRecordModal() {
    if (!state.members.length) {
      toast('먼저 구성원에서 이름과 얼굴을 등록해 주세요.', 'bad');
      return;
    }
    var p = nowParts();
    var sel = $('#addMember');
    var keep = sel.value;
    sel.innerHTML = state.members.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>';
    }).join('');
    if (keep && state.members.some(function (m) { return m.id === keep; })) sel.value = keep;
    $('#addDate').value = p.date;
    $('#addIn').value = '';
    $('#addOut').value = '';
    var msg = $('#addMsg');
    msg.textContent = '출근·퇴근 중 하나만 넣어도 됩니다. 같은 날 같은 구분 기록이 있으면 그 시각으로 바뀩니다.';
    msg.className = 'reg-msg';
    $('#addOverlay').hidden = false;
    stopPreLoop();
    setTimeout(function () { sel.focus(); }, 120);
  }

  function closeAddRecordModal() {
    $('#addOverlay').hidden = true;
    preLoopKick();
  }

  function addError(t) {
    var msg = $('#addMsg');
    msg.textContent = t;
    msg.className = 'reg-msg bad';
  }

  /* YYYY-MM-DD → { y, m, d, dow, date } (없거나 잘못된 날짜면 null) */
  function dateParts(s) {
    var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(s == null ? '' : s).trim());
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { y: y, m: mo, d: d, dow: dt.getDay(), date: y + '-' + pad2(mo) + '-' + pad2(d) };
  }

  /* 그 날짜·구성원의 같은 구분 기록이 있으면 시각을 갱신하고, 없으면 새로 만든다 */
  function upsertRecord(member, base, type, p) {
    var rec = null;
    for (var i = 0; i < state.records.length; i++) {
      var r = state.records[i];
      if (r.date !== base.date || r.type !== type) continue;
      if (!((member.id && r.memberId === member.id) || r.name === member.name)) continue;
      rec = r;
      break;
    }
    if (rec) {
      rec.memberId = member.id;
      rec.name = member.name;
      rec.hh = p.hh; rec.mm = p.mm; rec.time = p.time;
      rec.ts = recTs(base, p);
      return { rec: rec, created: false };
    }
    var nr = {
      id: uid(), memberId: member.id, name: member.name, type: type,
      y: base.y, m: base.m, d: base.d, date: base.date, dow: base.dow,
      hh: p.hh, mm: p.mm, time: p.time, ts: recTs(base, p)
    };
    state.records.push(nr);
    return { rec: nr, created: true };
  }

  function saveAddRecord() {
    var sel = $('#addMember');
    var member = sel ? state.members.filter(function (m) { return m.id === sel.value; })[0] : null;
    if (!member) return addError('구성원을 선택해 주세요.');
    var base = dateParts($('#addDate').value);
    if (!base) return addError('날짜를 선택해 주세요.');

    var inV = String($('#addIn').value || '').trim();
    var outV = String($('#addOut').value || '').trim();
    if (!inV && !outV) return addError('출근 시각과 퇴근 시각 중 하나 이상 넣어 주세요.');
    var inP = inV ? parseHM(inV) : null;
    var outP = outV ? parseHM(outV) : null;
    if (inV && !inP) return addError('출근 시각을 HH:MM 형식으로 입력해 주세요. (예: 09:30)');
    if (outV && !outP) return addError('퇴근 시각을 HH:MM 형식으로 입력해 주세요. (예: 18:00)');

    var created = 0, updated = 0;
    if (inP) { var a = upsertRecord(member, base, 'in', inP); if (a.created) created++; else updated++; }
    if (outP) { var b = upsertRecord(member, base, 'out', outP); if (b.created) created++; else updated++; }
    saveRecords();
    shMark(base.date, member.name, member.id);
    shPushDirty({ type: '등록', time: [inP ? inP.time : '', outP ? outP.time : ''].filter(Boolean).join('~'), note: '관리자 직접 등록' });
    renderToday();
    renderStorageInfo();
    closeAddRecordModal();

    /* 저장한 달을 바로 보여 준다 */
    renderRecords();
    var selY = $('#selYear'), selM = $('#selMonth');
    if (selY && selM) {
      selY.value = String(base.y);
      selM.value = String(base.m);
      renderRecords();
    }

    var parts = [];
    if (created) parts.push(created + '건 등록');
    if (updated) parts.push(updated + '건 수정');
    toast(member.name + '님 ' + base.m + '월 ' + base.d + '일 기록 ' + parts.join(' · ') + '했어요');
  }

  $('#btnAddRecord').addEventListener('click', function () {
    if (!state.members.length) {
      toast('먼저 구성원에서 이름과 얼굴을 등록해 주세요.', 'bad');
      return;
    }
    askPin({
      title: '기록 직접 등록',
      msg: '빠뜨린 출퇴근을 관리자가 직접 넣으려면 접근 비밀번호를 입력하세요.',
      yesLabel: '등록',
      brand: true
    }, openAddRecordModal);
  });

  $('#addOverlay').addEventListener('click', function (e) {
    var b = e.target.closest('[data-addclear]');
    if (b) {
      var inp = $('#' + b.getAttribute('data-addclear'));
      if (inp) { inp.value = ''; inp.focus(); }
      var msg = $('#addMsg');
      msg.textContent = '출근·퇴근 중 하나만 넣어도 됩니다.';
      msg.className = 'reg-msg';
      return;
    }
    if (e.target === $('#addOverlay')) closeAddRecordModal();
  });
  $('#addOverlay').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); saveAddRecord(); }
  });
  $('#addSave').addEventListener('click', saveAddRecord);
  $('#addCancel').addEventListener('click', closeAddRecordModal);
  $('#addClose').addEventListener('click', closeAddRecordModal);

  function stat(label, val, unit) {
    return '<div class="stat"><div class="lbl">' + label + '</div><div class="val">' + val + '<small>' + unit + '</small></div></div>';
  }

  function renderRecordsIfVisible() {
    if ($('#view-records').classList.contains('is-active')) renderRecords();
  }

  $('#selYear').addEventListener('change', renderRecords);
  $('#selMonth').addEventListener('change', renderRecords);
  document.querySelectorAll('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.seg-btn').forEach(function (x) { x.classList.remove('is-active'); });
      b.classList.add('is-active');
      state.rview = b.dataset.rview;
      renderRecords();
    });
  });

  /* ---------------------------------------------------------
     엑셀(.xlsx) 내보내기 — 일별 근무시간 자동 계산
     - 라이브러리: vendor/xlsx.mini.min.js (SheetJS 0.20.3, 로컬 보관)
     - 시트 1장 '일별 출퇴근 내역' (엑셀에서 직원별 필터로 보면 되므로 합계 시트는 만들지 않음)
     --------------------------------------------------------- */
  var XL_HEAD = ['년', '월', '일', '요일', '직원이름', '출근시간', '퇴근시간', '근무시간', '시급용(시간)'];

  /* 분 → 시급 계산용 시간(소수점 둘째 자리) */
  function rateHours(min) { return Math.round((min / 60) * 100) / 100; }

  function xlsxFileName() {
    var p = nowParts();
    return '백년식당_출퇴근기록_' + p.y + pad2(p.m) + pad2(p.d) + '.xlsx';
  }

  /* 시트1: 날짜+직원 한 줄, 날짜 오름차순(같은 날 이름순) */
  function dailySheetAOA(rows) {
    var aoa = [XL_HEAD.slice()];
    rows.forEach(function (r) {
      var dp = dateParts(r.date) || { y: r.y, m: r.m, d: r.d, dow: r.dow };
      var w = workMinutes(r);
      aoa.push([
        dp.y, dp.m, dp.d, DOW[dp.dow], r.name,
        r.inT === null ? null : r.inRec.time,
        r.outT === null ? null : r.outRec.time,
        w != null ? fmtMinutes(w) : (r.inT === null ? '미출근' : '미퇴근'),
        w != null ? rateHours(w) : null
      ]);
    });
    return aoa;
  }

  function buildXlsx(rows) {
    if (typeof XLSX === 'undefined') return null;
    var wb = XLSX.utils.book_new();
    var ws1 = XLSX.utils.aoa_to_sheet(dailySheetAOA(rows));
    ws1['!cols'] = [{ wch: 7 }, { wch: 6 }, { wch: 6 }, { wch: 6 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, ws1, '일별 출퇴근 내역');
    return wb;
  }

  function saveXlsx(rows) {
    var wb = buildXlsx(rows);
    if (!wb) { toast('엑셀 기능을 불러오지 못했어요. 화면을 새로 고쳐 주세요.', 'bad'); return false; }
    var out = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
    var blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = xlsxFileName();
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
    return true;
  }

  function downloadXlsx(rows, label) {
    if (!rows.length) { toast('내보낼 기록이 없어요.', 'bad'); return; }
    if (!saveXlsx(rows)) return;
    toast(label + ' 기록 ' + rows.length + '줄을 엑셀(.xlsx)로 내려받았어요');
  }

  /* ---------------------------------------------------------
     공유 시트(Web Share API) — 엑셀 파일을 구글 드라이브·카톡 등으로 바로 보내기
     - 파일 공유 지원 기기: navigator.share({ files })로 안드로이드 공유 창
     - 미지원 기기(PC 브라우저 등): 일반 다운로드로 대체
     --------------------------------------------------------- */
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  /* 엑셀 생성 로직 재사용 → 공유용 File 객체 */
  function buildXlsxFile(rows) {
    var wb = buildXlsx(rows);
    if (!wb) return null;
    var out = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
    var name = xlsxFileName();
    try {
      return new File([out], name, { type: XLSX_MIME });
    } catch (e) {
      return null;
    }
  }

  function canShareFile(file) {
    try {
      return !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch (e) { return false; }
  }

  /* 파일 공유를 못 하는 기기: 같은 파일을 일반 다운로드로 저장 */
  function fallbackDownloadXlsx(rows) {
    if (!saveXlsx(rows)) return;
    toast('이 기기에서는 공유 창을 지원하지 않아 엑셀 파일로 저장했어요.');
  }

  function shareXlsx(rows, label) {
    if (!rows.length) { toast('내보낼 기록이 없어요.', 'bad'); return; }
    var file = buildXlsxFile(rows);
    if (!file) { toast('엑셀 기능을 불러오지 못했어요. 화면을 새로 고쳐 주세요.', 'bad'); return; }
    if (typeof navigator.share !== 'function' || !canShareFile(file)) {
      fallbackDownloadXlsx(rows);
      return;
    }
    navigator.share({ files: [file], title: file.name }).then(function () {
      toast(label + ' 엑셀 파일을 공유 창으로 보냈어요');
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return; /* 사용자가 공유 창을 닫음 */
      fallbackDownloadXlsx(rows);
    });
  }

  /* 기록 보기: 지금 보고 있는 연·월 */
  $('#btnXlsx').addEventListener('click', function () {
    var y = Number($('#selYear').value) || nowParts().y;
    var m = Number($('#selMonth').value) || nowParts().m;
    downloadXlsx(dayRows(y, m), y + '년 ' + m + '월');
  });

  /* 구성원 탭: 전체 기간 */
  $('#btnXlsxAll').addEventListener('click', function () {
    downloadXlsx(allDayRows(), '전체 기간');
  });

  /* 드라이브로 보내기: 기록 보기(선택한 연·월) / 구성원(전체 기간) */
  $('#btnShare').addEventListener('click', function () {
    var y = Number($('#selYear').value) || nowParts().y;
    var m = Number($('#selMonth').value) || nowParts().m;
    shareXlsx(dayRows(y, m), y + '년 ' + m + '월');
  });

  $('#btnShareAll').addEventListener('click', function () {
    shareXlsx(allDayRows(), '전체 기간');
  });

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  /* ---------------------------------------------------------
     9. 구성원
     --------------------------------------------------------- */
  function renderMembers() {
    $('#memberCount').textContent = state.members.length + '명';
    var grid = $('#memberGrid');
    if (!state.members.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1"><div class="ico">🙂</div><p>등록된 구성원이 없어요. 위에서 이름과 얼굴을 등록해 주세요.</p></div>';
      return;
    }
    grid.innerHTML = state.members.slice().sort(function (a, b) {
      return a.name.localeCompare(b.name, 'ko');
    }).map(function (m) {
      var dt = m.updated || m.created;
      var d = dt ? new Date(dt) : null;
      var dstr = d ? (d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate())) : '';
      return '<div class="member" data-id="' + m.id + '">' +
        (m.thumb ? '<span class="avatar"><img src="' + m.thumb + '" alt=""></span>' : '<span class="avatar">' + esc(m.name.slice(0, 1)) + '</span>') +
        '<div class="info"><div class="nm">' + esc(m.name) + '</div><div class="dt">등록 ' + dstr + '</div></div>' +
        '<div class="mini-actions">' +
        '<button class="mini-btn" data-act="retake" title="얼굴 다시 등록">🔄</button>' +
        '<button class="mini-btn" data-act="del" title="삭제">🗑️</button>' +
        '</div></div>';
    }).join('');
  }

  $('#memberGrid').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var card = btn.closest('.member');
    var m = state.members.find(function (x) { return x.id === card.dataset.id; });
    if (!m) return;
    if (btn.dataset.act === 'retake') {
      regOpen(m);
    } else if (btn.dataset.act === 'del') {
      askConfirm('구성원 삭제', m.name + '님을 목록에서 삭제할까요?\n지금까지의 출퇴근 기록은 그대로 남습니다.', function () {
        state.members = state.members.filter(function (x) { return x.id !== m.id; });
        saveMembers(); renderMembers(); renderToday(); renderStorageInfo();
        toast(m.name + '님을 삭제했어요');
      }, '삭제');
    }
  });

  function renderStorageInfo() {
    var bytes = 0;
    try {
      bytes = (localStorage.getItem(K.members) || '').length + (localStorage.getItem(K.records) || '').length;
    } catch (e) {}
    $('#storageInfo').textContent = '구성원 ' + state.members.length + '명 · 기록 ' + state.records.length + '건 · 약 ' + Math.round(bytes / 1024) + 'KB';
  }

  /* ---------------- 얼굴 등록 모달 ---------------- */
  var regVideo = $('#regVideo');

  function setRegMsg(html, kind) {
    var el = $('#regMsg');
    el.innerHTML = html;
    el.className = 'reg-msg' + (kind ? ' ' + kind : '');
  }
  function show(el, on) { el.hidden = !on; }

  function regOpen(member) {
    state.reg = { descriptor: null, thumb: null, name: member ? member.name : '', busy: false, editing: member || null };
    $('#regTitle').textContent = member ? member.name + '님 얼굴 다시 등록' : '얼굴 등록';
    $('#regName').value = state.reg.name;
    $('#regShot').hidden = true;
    $('#regShot').removeAttribute('src');
    regVideo.style.display = '';
    $('#countdown').hidden = true;
    show($('#regShoot'), true);
    show($('#regSave'), false);
    show($('#regRetake'), false);
    $('#regShoot').disabled = false;
    setRegMsg('얼굴을 타원 안에 맞추고 <b>촬영</b>을 눌러 주세요.');
    $('#regOverlay').hidden = false;

    if (state.stream && state.stream.active) {
      regVideo.srcObject = state.stream;
      regVideo.play().catch(function () {});
      $('#regPlaceholder').hidden = true;
    } else {
      $('#regPlaceholder').hidden = false;
      $('#regPlaceholderMsg').textContent = '잠시만 기다려 주세요.';
      startCamera().then(function (ok) {
        if (ok) {
          regVideo.srcObject = state.stream;
          regVideo.play().catch(function () {});
          $('#regPlaceholder').hidden = true;
        } else {
          $('#regPlaceholderMsg').textContent = '카메라를 켜지 못했어요. [사진 파일로 등록]을 사용해 주세요.';
        }
      });
    }
    setTimeout(function () { $('#regName').focus(); }, 120);
  }
  function regClose() {
    $('#regOverlay').hidden = true;
    preLoopKick();
    regVideo.pause();
    regVideo.srcObject = null;
    state.reg.descriptor = null;
    state.reg.thumb = null;
  }

  $('#btnRegister').addEventListener('click', function () {
    var name = $('#inpName').value.trim();
    regOpen(null);
    if (name) $('#regName').value = name;
  });
  $('#regClose').addEventListener('click', regClose);
  $('#regCancel').addEventListener('click', regClose);
  $('#regOverlay').addEventListener('click', function (e) { if (e.target === $('#regOverlay')) regClose(); });

  $('#regRetake').addEventListener('click', function () {
    state.reg.descriptor = null;
    state.reg.thumb = null;
    $('#regShot').hidden = true;
    regVideo.style.display = '';
    if (state.stream) { regVideo.srcObject = state.stream; regVideo.play().catch(function () {}); $('#regPlaceholder').hidden = true; }
    show($('#regShoot'), true); show($('#regSave'), false); show($('#regRetake'), false);
    setRegMsg('다시 찍어 볼게요. 얼굴을 타원 안에 맞추고 <b>촬영</b>을 눌러 주세요.');
  });

  async function regShootFace() {
    if (state.reg.busy) return;
    var name = $('#regName').value.trim();
    if (!name) { setRegMsg('이름을 먼저 입력해 주세요.', 'bad'); $('#regName').focus(); return; }
    if (!state.modelReady) { setRegMsg('AI 모델을 아직 불러오는 중이에요. 잠시 후 다시 시도해 주세요.', 'bad'); return; }
    if (!state.cameraReady) {
      var ok = await startCamera();
      if (!ok) { setRegMsg('카메라를 켜지 못했어요. [사진 파일로 등록]을 사용해 주세요.', 'bad'); return; }
    }

    state.reg.busy = true;
    $('#regShoot').disabled = true;
    try {
      var cd = $('#countdown');
      cd.hidden = false;
      for (var i = 3; i > 0; i--) {
        cd.textContent = String(i);
        await sleep(620);
      }
      cd.hidden = true;
      setRegMsg('얼굴을 확인하는 중…');

      var samples = [], best = null;
      for (var s = 0; s < 3; s++) {
        var faces = await detectFaces(regVideo, 512, 0.5);
        if (faces.length) {
          faces.sort(function (a, b) { return area(b.detection.box) - area(a.detection.box); });
          var f = faces[0];
          samples.push(Array.prototype.slice.call(f.descriptor));
          if (!best || f.detection.score > best.score) best = { score: f.detection.score, box: f.detection.box };
        }
        await sleep(240);
      }
      if (!samples.length) {
        setRegMsg('얼굴을 찾지 못했어요. 밝은 곳에서 얼굴을 타원 안에 맞춰 주세요.', 'bad');
        return;
      }
      state.reg.descriptor = samples.length > 1 ? avgDescriptor(samples) : normalizeDescriptor(samples[0]);
      state.reg.thumb = makeThumb(regVideo, best.box);
      state.reg.name = name;

      var shot = $('#regShot');
      shot.src = state.reg.thumb;
      shot.hidden = false;
      regVideo.style.display = 'none';
      show($('#regShoot'), false);
      show($('#regSave'), true);
      show($('#regRetake'), true);
      setRegMsg((samples.length > 1 ? samples.length + '장 중 얼굴을 확인했어요. ' : '') + '이 얼굴로 등록할까요?', 'ok');
    } catch (e) {
      console.error('[reg]', e);
      setRegMsg('사진을 처리하지 못했어요: ' + esc((e && e.message) || e), 'bad');
    } finally {
      state.reg.busy = false;
      $('#regShoot').disabled = false;
      $('#countdown').hidden = true;
    }
  }
  $('#regShoot').addEventListener('click', regShootFace);

  function makeThumb(input, box) {
    var vw = input.videoWidth || input.naturalWidth || input.width || 0;
    var vh = input.videoHeight || input.naturalHeight || input.height || 0;
    var size = 200;
    var c = document.createElement('canvas');
    c.width = size; c.height = size;
    var g = c.getContext('2d');
    if (!vw || !vh || !box) return '';
    var side = Math.min(Math.max(box.width, box.height) * 1.6, vw, vh);
    var cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    var sx = Math.min(Math.max(cx - side / 2, 0), Math.max(vw - side, 0));
    var sy = Math.min(Math.max(cy - side / 2, 0), Math.max(vh - side, 0));
    try { g.drawImage(input, sx, sy, side, side, 0, 0, size, size); } catch (e) { return ''; }
    return c.toDataURL('image/jpeg', 0.82);
  }

  function regSave() {
    var name = ($('#regName').value.trim() || state.reg.name || '').trim();
    if (!name) { setRegMsg('이름을 입력해 주세요.', 'bad'); return; }
    if (!state.reg.descriptor || state.reg.descriptor.length !== 128) {
      setRegMsg('얼굴 정보가 없어요. 다시 촬영해 주세요.', 'bad'); return;
    }
    var existing = state.members.find(function (m) { return m.name === name; });
    var normalized = state.reg.descriptor.map(function (v) { return Math.round(v * 1e6) / 1e6; });
    if (existing) {
      existing.descriptor = normalized;
      existing.thumb = state.reg.thumb;
      existing.updated = Date.now();
      toast(name + '님 얼굴을 새로 등록했어요');
    } else {
      state.members.push({
        id: uid(), name: name, descriptor: normalized,
        thumb: state.reg.thumb, created: Date.now()
      });
      toast(name + '님을 등록했어요');
    }
    saveMembers();
    $('#inpName').value = '';
    regClose();
    renderMembers(); renderToday(); renderStorageInfo(); renderRecordsIfVisible();
  }
  $('#regSave').addEventListener('click', regSave);

  /* 사진 파일로 등록 */
  $('#btnRegFile').addEventListener('click', function () { $('#regFile').click(); });
  $('#regFile').addEventListener('change', async function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!state.modelReady) { setRegMsg('AI 모델을 아직 불러오는 중이에요. 잠시 후 다시 시도해 주세요.', 'bad'); return; }
    var name = $('#regName').value.trim();
    if (!name) { setRegMsg('이름을 먼저 입력해 주세요.', 'bad'); return; }
    setRegMsg('사진에서 얼굴을 찾는 중…');
    try {
      var img = await loadImageFile(file);
      var faces = await detectFaces(img, 640, 0.5);
      if (!faces.length) { setRegMsg('사진에서 얼굴을 찾지 못했어요. 얼굴이 크게 나온 사진을 골라 주세요.', 'bad'); return; }
      faces.sort(function (a, b) { return area(b.detection.box) - area(a.detection.box); });
      var f = faces[0];
      state.reg.descriptor = normalizeDescriptor(Array.prototype.slice.call(f.descriptor));
      state.reg.thumb = makeThumb(img, f.detection.box);
      state.reg.name = name;
      var shot = $('#regShot');
      shot.src = state.reg.thumb || img.src;
      shot.hidden = false;
      regVideo.style.display = 'none';
      show($('#regShoot'), false); show($('#regSave'), true); show($('#regRetake'), true);
      setRegMsg('사진에서 얼굴을 찾았어요. 이 얼굴로 등록할까요?', 'ok');
    } catch (err) {
      console.error(err);
      setRegMsg('사진을 열지 못했어요: ' + esc((err && err.message) || err), 'bad');
    }
  });

  function loadImageFile(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('이미지를 읽을 수 없어요')); };
      img.src = url;
    });
  }

  /* ---------------------------------------------------------
     10. 설정 · 백업
     --------------------------------------------------------- */
  function syncSettingsUI() {
    var th = Number(state.settings.threshold);
    if (!isFinite(th)) th = TH_DEFAULT;
    $('#thRange').min = TH_MIN;
    $('#thRange').max = TH_MAX;
    $('#thRange').step = '0.01';
    $('#thRange').value = th;
    $('#thVal').textContent = th.toFixed(2);
    var note = $('#thNote');
    if (note) {
      if (state.thMigratedFrom != null) {
        note.hidden = false;
        note.textContent = '예전 기준 ' + Number(state.thMigratedFrom).toFixed(2) + ' → 새 기준 ' + th.toFixed(2) +
          ' 로 자동으로 엄격하게 바꿨어요. 다른 사람이 자꾸 인식되면 0.02씩 더 낮춰 보세요.';
      } else {
        note.hidden = true;
        note.textContent = '';
      }
    }
  }
  $('#thRange').addEventListener('input', function () {
    state.settings.threshold = Number(this.value);
    state.settings.thv = TH_VER;
    state.thMigratedFrom = null;
    $('#thVal').textContent = state.settings.threshold.toFixed(2);
    saveSettings(); syncSettingsUI();
  });
  $('#btnFull').addEventListener('click', function () {
    if (!document.fullscreenElement) {
      (document.documentElement.requestFullscreen || function () {}).call(document.documentElement);
    } else {
      document.exitFullscreen().catch(function () {});
    }
  });

  $('#btnBackup').addEventListener('click', function () {
    var data = {
      app: 'baeknyeon-checkin', version: 1, exportedAt: new Date().toISOString(),
      members: state.members, records: state.records, settings: state.settings
    };
    var p = nowParts();
    download('백년식당_출퇴근_백업_' + p.date + '.json', JSON.stringify(data), 'application/json');
    toast('백업 파일을 내려받았어요. 잘 보관해 주세요.');
  });

  $('#btnRestore').addEventListener('click', function () { $('#fileRestore').click(); });
  $('#fileRestore').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result));
        if (!data || !Array.isArray(data.members)) throw new Error('백업 파일 형식이 아니에요');
        askConfirm('백업 복원', '지금 기기에 있는 구성원·기록을 백업 파일 내용으로 바꿉니다.\n(' +
          '구성원 ' + data.members.length + '명 · 기록 ' + ((data.records || []).length) + '건)\n계속할까요?', function () {
          applyRestore(data);
        }, '복원');
      } catch (err) {
        toast('백업 파일을 읽지 못했어요: ' + (err.message || err), 'bad');
      }
    };
    reader.readAsText(file);
  });

  $('#btnClearRecords').addEventListener('click', function () {
    if (!state.records.length) { toast('지울 기록이 없어요.'); return; }
    askConfirm('기록 전체 삭제', '출퇴근 기록 ' + state.records.length + '건을 모두 지웁니다.\n되돌릴 수 없으니 먼저 백업해 두세요. 계속할까요?', function () {
      state.records = [];
      saveRecords(); renderToday(); renderRecords(); renderStorageInfo();
      if (shReady()) shQueue({ action: 'clearAll' });
      toast('출퇴근 기록을 모두 지웠어요');
    }, '모두 지우기');
  });

  /* 공통 복원 처리 */
  function applyRestore(data) {
    state.members = (data.members || []).filter(function (m) { return m && m.name && Array.isArray(m.descriptor); });
    state.records = (data.records || []).filter(function (r) { return r && r.name && r.date; });
    if (data.settings) {
      var rs = Object.assign({}, data.settings);
      if (rs.thv == null) delete state.settings.thv;   // 예전 백업: 0.50은 옛 기본값으로 보고 새 기준 적용
      state.settings = Object.assign(state.settings, rs);
      migrateSettings();
    }

    // 새 기기(기본 비밀번호 상태)에서 복원할 때만 백업 시점 비밀번호를 가져옵니다.
    if (data.lock && data.lock.h && lockCfg.isDefault) {
      lockCfg = { h: data.lock.h, len: data.lock.len || 4, isDefault: !!data.lock.isDefault };
      writeJSON(K.lock, lockCfg);
      renderPinDots();
      updatePinStatus();
    }

    saveMembers(); saveRecords(); saveSettings(); syncSettingsUI();
    renderMembers(); renderToday(); renderRecords(); renderStorageInfo();
    shSyncAllRows(allDayRows());
    toast('백업을 복원했어요');
  }

  /* ---------------------------------------------------------
     10. 텔레그램 실시간 알림
     - 기록은 addRecord()에서 이미 저장이 끝난 뒤, 전송만 던지고 기다리지 않는다.
     - 문구: YYMMDD 출근 홍길동 09:00  (요청받은 형식 그대로)
     - 설정은 기기 localStorage에만 둔다 → 매장·기기마다 독립
     --------------------------------------------------------- */
  var TG_API = 'https://api.telegram.org/bot';
  var tgBusy = false;
  var tgChats = [];

  function loadTg() {
    var s = readJSON(K.tg, null) || {};
    return {
      on: s.on === true,
      token: typeof s.token === 'string' ? s.token : '',
      chat: s.chat == null ? '' : String(s.chat),
      lastAt: typeof s.lastAt === 'string' ? s.lastAt : '',
      lastOk: s.lastOk === true
    };
  }
  function saveTg() { writeJSON(K.tg, state.tg); }
  function tgReady() { return !!(state.tg && state.tg.on && state.tg.token && state.tg.chat); }

  /* 붙여넣은 값 정리: 주소·bot 접두어까지 붙여 넣어도 토큰만 남긴다 */
  function tgNormToken(v) {
    return String(v || '').trim()
      .replace(/^https?:\/\/api\.telegram\.org\/bot/i, '')
      .replace(/^bot(?=\d)/i, '')
      .replace(/\/+$/, '')
      .replace(/\s+/g, '');
  }
  function tgBadToken(t) { return !/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(t); }
  function tgBadChat(c) { return !(/^-?\d{4,}$/.test(c) || /^@[A-Za-z0-9_]{4,}$/.test(c)); }

  /* 2026-12-07 → 261207 */
  function tgYmd(dateStr) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    if (m) return m[1].slice(2) + m[2] + m[3];
    var p = nowParts();
    return String(p.y).slice(2) + pad2(p.m) + pad2(p.d);
  }
  /* 알림 문구: 261207 출근 홍길동 09:00 */
  function tgText(type, name, dateStr, timeStr) {
    var lbl = type === 'in' ? '출근' : (type === 'out' ? '퇴근' : String(type == null ? '' : type));
    return tgYmd(dateStr) + ' ' + lbl + ' ' + (name || '') + ' ' + (timeStr || '');
  }

  /* 텔레그램 오류를 사장님이 바로 알 수 있는 한국어로 */
  function tgErrorText(j, status) {
    var desc = (j && j.description) || '';
    var code = (j && j.error_code) || status || 0;
    if (code === 401 || code === 404 || /unauthorized/i.test(desc)) {
      return '봇 토큰이 맞지 않는 것 같아요. BotFather가 준 토큰을 빠짐없이 붙여넣어 주세요.';
    }
    if (/chat not found/i.test(desc)) {
      return '채팅 ID를 찾을 수 없어요. 알림 받을 텔레그램에서 봇에게 /start 를 보낸 뒤 [채팅 ID 자동 찾기]를 다시 눌러 주세요.';
    }
    if (/bot was blocked|bot was kicked|user is deactivated/i.test(desc)) {
      return '봇이 차단되어 있어요. 텔레그램에서 봇 차단을 풀어 주세요.';
    }
    if (/chat_id/i.test(desc)) return '채팅 ID 형식이 맞지 않아요. 예: 123456789';
    if (/too many requests|retry after/i.test(desc)) return '텔레그램이 잠시 제한했어요. 1~2분 뒤 다시 보내 주세요.';
    return desc ? ('텔레그램이 거절했어요: ' + desc) : ('전송에 실패했어요 (' + code + ')');
  }

  /* 실제 전송 — 성공하면 resolve, 실패하면 한국어 메시지를 담은 Error */
  async function tgPost(token, chat, text) {
    var res, j = null;
    try {
      res = await fetch(TG_API + token + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: text, disable_web_page_preview: true })
      });
    } catch (e) {
      var ne = new Error('인터넷에 연결하지 못했어요. 태블릿의 Wi-Fi를 확인해 주세요.');
      ne.network = true;
      throw ne;
    }
    try { j = await res.json(); } catch (e) {}
    if (!j || j.ok !== true) throw new Error(tgErrorText(j, res.status));
    return j;
  }

  /* 출퇴근 저장 직후 호출 — 기다리지 않고 던지기만 한다(등록은 이미 저장됨) */
  function tgNotifyRecord(rec) {
    try {
      if (!tgReady() || !rec || !rec.name) return;
      var text = tgText(rec.type, rec.name, rec.date, rec.time);
      tgPost(state.tg.token, state.tg.chat, text).then(function () {
        state.tg.lastAt = tgYmd(rec.date) + ' ' + rec.time;
        state.tg.lastOk = true;
        saveTg();
      }).catch(function (e) {
        var p = nowParts();
        state.tg.lastAt = String(p.y).slice(2) + pad2(p.m) + pad2(p.d) + ' ' + p.time;
        state.tg.lastOk = false;
        saveTg();
        console.warn('[telegram]', (e && e.message) || e);
      });
    } catch (e) {
      console.warn('[telegram]', e);
    }
  }

  function tgMsg(text, kind) {
    var el = $('#tgMsg');
    if (!el) return;
    el.textContent = text;
    el.className = 'reg-msg' + (kind ? ' ' + kind : '');
  }
  function tgStatusText() {
    var t = state.tg;
    if (!t.on) {
      return (t.token && t.chat)
        ? '알림이 꺼져 있어요. 스위치를 켜면 출퇴근을 찍을 때마다 텔레그램으로 갑니다.'
        : '아직 설정하지 않았어요. 토큰과 채팅 ID를 넣고 [저장]한 뒤 알림을 켜 주세요.';
    }
    if (!t.token || !t.chat) return '알림이 켜져 있지만 토큰·채팅 ID가 비어 있어 전송되지 않아요.';
    var s = '알림 켜짐 · 출근·퇴근을 찍으면 바로 전송합니다.';
    if (t.lastAt) s += ' (마지막 전송 ' + t.lastAt + (t.lastOk ? '' : ' 실패') + ')';
    return s;
  }

  function tgRenderChats(list, selectedId) {
    tgChats = list || [];
    var box = $('#tgChatList');
    if (!box) return;
    if (!tgChats.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = tgChats.map(function (c) {
      var sel = String(c.id) === String(selectedId) ? ' is-sel' : '';
      return '<button class="tg-chat-btn' + sel + '" type="button" data-tgchat="' + esc(String(c.id)) + '">' +
        '<span class="tg-cname">' + esc(c.title) + '</span>' +
        '<span class="tg-cid">' + esc(String(c.id)) + '</span></button>';
    }).join('');
    box.hidden = false;
  }

  /* getUpdates 결과 → 채팅 목록(최근 순, 중복 제거) */
  function tgCollectChats(updates) {
    var byId = {};
    (updates || []).forEach(function (u) {
      var chat = (u.message && u.message.chat) || (u.edited_message && u.edited_message.chat) ||
        (u.channel_post && u.channel_post.chat) || (u.my_chat_member && u.my_chat_member.chat) ||
        (u.chat_member && u.chat_member.chat);
      if (!chat || chat.id == null) return;
      var id = String(chat.id);
      var title = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') ||
        (chat.username ? '@' + chat.username : '') || ('채팅 ' + id);
      var upd = Number(u.update_id) || 0;
      if (byId[id] && byId[id].upd > upd) return;
      byId[id] = { id: chat.id, title: title, type: chat.type || '', upd: upd };
    });
    return Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return b.upd - a.upd; });
  }

  /* 입력값 검증 — 문제가 있으면 { err } */
  function tgReadInputs() {
    var token = tgNormToken($('#tgToken').value);
    var chat = String($('#tgChat').value || '').trim();
    if (tgBadToken(token)) return { err: '봇 토큰이 비었거나 형식이 달라요. BotFather가 준 "숫자:영문" 토큰을 그대로 넣어 주세요.' };
    if (tgBadChat(chat)) return { err: '채팅 ID는 숫자(예: 123456789) 또는 @채널아이디 로 넣어 주세요.' };
    return { token: token, chat: chat };
  }

  function tgSetupUI() {
    if (!$('#tgOn')) return;
    $('#tgOn').checked = !!state.tg.on;
    $('#tgToken').value = state.tg.token || '';
    $('#tgChat').value = state.tg.chat || '';
    tgMsg(tgStatusText());
  }

  $('#tgOn').addEventListener('change', function () {
    state.tg.on = !!this.checked;
    saveTg();
    tgPollKick();
    if (state.tg.on && (!state.tg.token || !state.tg.chat)) {
      tgMsg('알림을 켰지만 토큰·채팅 ID가 비어 있어요. 두 칸을 채우고 [저장]해 주세요.', 'bad');
    } else {
      tgMsg(tgStatusText(), state.tg.on ? 'ok' : '');
    }
  });
  $('#tgToken').addEventListener('blur', function () { this.value = tgNormToken(this.value); });

  $('#tgChatList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-tgchat]');
    if (!b) return;
    $('#tgChat').value = b.dataset.tgchat;
    tgRenderChats(tgChats, b.dataset.tgchat);
    tgMsg('채팅 ID를 넣었어요. [저장]을 누르면 이 기기에 저장됩니다.', 'ok');
  });

  $('#btnTgSave').addEventListener('click', function () {
    var v = tgReadInputs();
    if (v.err) { tgMsg(v.err, 'bad'); return; }
    $('#tgToken').value = v.token;
    if (v.token !== state.tg.token || String(v.chat) !== String(state.tg.chat)) tgResetOffset();
    state.tg.token = v.token;
    state.tg.chat = v.chat;
    saveTg();
    tgPollKick();
    tgMsg('저장했어요. [✈️ 테스트 보내기]로 실제 전송을 확인해 보세요. ' +
      (state.tg.on ? '알림은 켜져 있습니다.' : '알림을 켜려면 위 스위치를 켜 주세요.'), 'ok');
    toast('텔레그램 설정을 저장했어요');
  });

  $('#btnTgFind').addEventListener('click', async function () {
    if (tgBusy) return;
    var token = tgNormToken($('#tgToken').value);
    if (!token) { tgMsg('봇 토큰을 먼저 넣어 주세요.', 'bad'); $('#tgToken').focus(); return; }
    if (tgBadToken(token)) { tgMsg('봇 토큰 형식이 맞지 않아요. BotFather가 준 "숫자:영문" 토큰을 그대로 붙여넣어 주세요.', 'bad'); return; }
    $('#tgToken').value = token;
    tgBusy = true;
    var btn = this, old = btn.textContent;
    btn.disabled = true; btn.textContent = '🔎 찾는 중…';
    tgMsg('텔레그램에 최근 대화를 물어보는 중이에요…');
    try {
      var res = await fetch(TG_API + token + '/getUpdates?limit=50&timeout=0');
      var j = null;
      try { j = await res.json(); } catch (e) {}
      if (!j || j.ok !== true) throw new Error(tgErrorText(j, res.status));
      var list = tgCollectChats(j.result);
      if (!list.length) {
        tgRenderChats([]);
        tgMsg('아직 봇에게 온 메시지가 없어요. 알림 받을 텔레그램에서 봇을 열고 /start 를 보낸 뒤 다시 눌러 주세요.', 'bad');
      } else {
        var pick = list[0];
        $('#tgChat').value = String(pick.id);
        tgRenderChats(list, pick.id);
        tgMsg('채팅 ' + list.length + '개를 찾았어요. 가장 최근 "' + pick.title + '"(ID ' + pick.id + ')를 넣었어요.' +
          (list.length > 1 ? ' 다른 곳으로 받으려면 아래에서 고르세요.' : ''), 'ok');
      }
    } catch (err) {
      console.error('[telegram]', err);
      tgMsg('채팅 ID를 찾지 못했어요. ' + ((err && err.message) || err), 'bad');
    } finally {
      tgBusy = false; btn.disabled = false; btn.textContent = old;
    }
  });

  $('#btnTgTest').addEventListener('click', async function () {
    if (tgBusy) return;
    var v = tgReadInputs();
    if (v.err) { tgMsg(v.err, 'bad'); return; }
    tgBusy = true;
    var btn = this, old = btn.textContent;
    btn.disabled = true; btn.textContent = '✈️ 보내는 중…';
    var p = nowParts();
    var text = tgText('테스트', '홍길동', p.date, p.time);
    tgMsg('테스트 메시지를 보내는 중이에요…');
    try {
      await tgPost(v.token, v.chat, text);
      $('#tgToken').value = v.token;
      state.tg.token = v.token;
      state.tg.chat = v.chat;
      state.tg.lastAt = tgYmd(p.date) + ' ' + p.time;
      state.tg.lastOk = true;
      saveTg();
      tgMsg('테스트 전송 성공! 텔레그램에 "' + text + '" 가 왔는지 확인해 주세요. 설정도 함께 저장했어요.', 'ok');
      toast('텔레그램 테스트 메시지를 보냈어요');
    } catch (err) {
      console.error('[telegram]', err);
      state.tg.lastOk = false;
      saveTg();
      tgMsg('테스트 전송 실패: ' + ((err && err.message) || err), 'bad');
      toast('텔레그램 테스트 전송에 실패했어요', 'bad');
    } finally {
      tgBusy = false; btn.disabled = false; btn.textContent = old;
    }
  });

  /* ---------------------------------------------------------
     10-1. 텔레그램 원격 조회 — 봇에게 '기록'/'엑셀'을 보내면 요약 + 엑셀
     - 가게 패드 화면이 켜져 있는 동안 15초마다 getUpdates로 새 명령 확인
     - 설정된 채팅 ID에서 온 메시지만 처리 (다른 사람 메시지는 무시)
     - 처음 켤 때는 쌓여 있던 과거 메시지를 건너뛰고 새 메시지만 응답
     --------------------------------------------------------- */
  var TG_OFFSET_KEY = 'bnck_tg_offset_v1';
  var TG_POLL_MS = 15000;
  var tgPollTimer = null;
  var tgPollBusy = false;        // 중복 요청 방지 락
  var tgOffset = null;           // null = 아직 맞추지 않음

  function tgLoadOffset() {
    try {
      var v = localStorage.getItem(TG_OFFSET_KEY);
      if (v == null || v === '') return null;
      var n = Number(v);
      return isFinite(n) && n >= 0 ? n : null;
    } catch (e) { return null; }
  }
  function tgSaveOffset(n) {
    tgOffset = n;
    try { localStorage.setItem(TG_OFFSET_KEY, String(n)); } catch (e) {}
  }
  /* 토큰·채팅이 바뀌면 오프셋을 버리고 다시 맞춘다 */
  function tgResetOffset() {
    tgOffset = null;
    try { localStorage.removeItem(TG_OFFSET_KEY); } catch (e) {}
  }

  function tgHelpText() {
    return '📖 사용할 수 있는 명령어\n' +
      '• 기록 · 엑셀 · 이번달 — 이번 달 누적 요약과 엑셀 파일\n' +
      '• 전체 — 전체 기간 누적 요약과 엑셀 파일\n' +
      '• 11월 · 2611 · 2026-11 — 그 달 누적 요약과 엑셀 파일';
  }

  /* 월만 줄 때: 기록이 있는 가장 최근 연도, 없으면 올해(아직 오지 않은 달이면 작년) */
  function tgMonthPeriod(y, m) {
    if (!(m >= 1 && m <= 12)) return null;
    if (y != null) {
      if (!(y >= 2000 && y <= 2100)) return null;
      return { y: y, m: m };
    }
    var best = null;
    state.records.forEach(function (r) {
      if (r.m !== m) return;
      if (best === null || r.y > best) best = r.y;
    });
    if (best !== null) return { y: best, m: m };
    var p = nowParts();
    return { y: m > p.m ? p.y - 1 : p.y, m: m };
  }

  /* 명령어 → { y, m } (해당 월) | { all:true } (전체) | { help:true } | null */
  function tgParseCommand(text) {
    var t = String(text == null ? '' : text).trim().toLowerCase();
    if (!t) return null;
    t = t.replace(/@[a-z0-9_]+$/i, '');       // 그룹에서 /기록@봇이름 으로 와도 처리
    t = t.replace(/^\/+/, '').replace(/\s+/g, '');
    if (!t) return null;
    if (t === '도움' || t === 'help' || t === '명령어' || t === '?') return { help: true };
    if (t === '전체') return { all: true };
    if (t === '기록' || t === '엑셀' || t === '이번달') {
      var p = nowParts();
      return { y: p.y, m: p.m };
    }
    var mm;
    if ((mm = /^(\d{4})-(\d{1,2})월?$/.exec(t))) return tgMonthPeriod(Number(mm[1]), Number(mm[2]));
    if ((mm = /^(\d{4})(\d{2})$/.exec(t))) return tgMonthPeriod(Number(mm[1]), Number(mm[2]));
    if ((mm = /^(\d{2})(\d{2})$/.exec(t))) return tgMonthPeriod(2000 + Number(mm[1]), Number(mm[2]));
    if ((mm = /^(\d{1,2})월$/.exec(t))) return tgMonthPeriod(null, Number(mm[1]));
    return null;
  }

  function tgPeriodLabel(p) {
    return p.all ? '전체' : (p.y + '년 ' + p.m + '월');
  }
  function tgPeriodRows(p) {
    return p.all ? allDayRows() : dayRows(p.y, p.m);
  }
  function tgXlsxName(p) {
    return p.all
      ? '백년식당_출퇴근기록_전체.xlsx'
      : '백년식당_출퇴근기록_' + p.y + pad2(p.m) + '.xlsx';
  }

  /* 직원별 누적 요약 텍스트 */
  function tgSummaryText(p, rows) {
    if (!rows.length) return '📊 해당 기간 출퇴근 기록이 아직 없어요.';
    var now = nowParts();
    var stamp = pad2(now.m) + '/' + pad2(now.d) + ' ' + now.time;
    var groups = {};
    rows.forEach(function (r) {
      var k = r.memberId || r.name;
      if (!groups[k]) groups[k] = { name: r.name, days: 0, min: 0 };
      if (r.inT !== null) groups[k].days++;
      var w = workMinutes(r);
      if (w != null) groups[k].min += w;
    });
    var keys = Object.keys(groups).sort(function (a, b) {
      return groups[a].name.localeCompare(groups[b].name, 'ko');
    });
    var lines = ['📊 백년식당 ' + tgPeriodLabel(p) + ' 누적 (' + stamp + ' 기준)'];
    keys.forEach(function (k) {
      var g = groups[k];
      lines.push('• ' + g.name + ': 출근 ' + g.days + '일 · ' + fmtMinutes(g.min || 0) + ' (' + rateHours(g.min || 0) + 'h)');
    });
    return lines.join('\n');
  }

  /* 해당 기간 엑셀 파일(File) — 기록이 있을 때만 */
  function tgPeriodFile(p, rows) {
    if (!rows.length) return null;
    var wb = buildXlsx(rows);
    if (!wb) return null;
    var out = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
    try {
      return new File([out], tgXlsxName(p), { type: XLSX_MIME });
    } catch (e) { return null; }
  }

  /* sendDocument (multipart/form-data) */
  async function tgPostDocument(token, chat, file) {
    var res;
    try {
      var fd = new FormData();
      fd.append('chat_id', String(chat));
      fd.append('document', file);
      res = await fetch(TG_API + token + '/sendDocument', { method: 'POST', body: fd });
    } catch (e) {
      throw new Error('인터넷에 연결하지 못했어요. 태블릿의 Wi-Fi를 확인해 주세요.');
    }
    var j = null;
    try { j = await res.json(); } catch (e) {}
    if (!j || j.ok !== true) throw new Error(tgErrorText(j, res.status));
    return j;
  }

  /* 실패해도 직원 출퇴근 화면에 영향 없이 조용히 넘어간다 */
  function tgSendText(text) {
    return tgPost(state.tg.token, state.tg.chat, text).catch(function (e) {
      console.warn('[telegram]', (e && e.message) || e);
    });
  }

  /* 요약 텍스트 + (기록이 있으면) 엑셀 파일 */
  async function tgReplyPeriod(p) {
    var rows = tgPeriodRows(p);
    await tgSendText(tgSummaryText(p, rows));
    if (!rows.length) return;
    var file = tgPeriodFile(p, rows);
    if (!file) return;
    try {
      await tgPostDocument(state.tg.token, state.tg.chat, file);
      var np = nowParts();
      state.tg.lastAt = String(np.y).slice(2) + pad2(np.m) + pad2(np.d) + ' ' + np.time;
      state.tg.lastOk = true;
      saveTg();
    } catch (e) {
      console.warn('[telegram]', (e && e.message) || e);
    }
  }

  /* getUpdates 한 번 — sync=true 면 지금까지의 최신 1건만 받아 오프셋을 맞춘다 */
  async function tgFetchUpdates(token, sync) {
    var url = TG_API + token + '/getUpdates?timeout=0' +
      (sync ? '&offset=-1&limit=1' : '&offset=' + encodeURIComponent(String(tgOffset == null ? 0 : tgOffset)) + '&limit=20');
    var res = await fetch(url);
    var j = null;
    try { j = await res.json(); } catch (e) {}
    if (!j || j.ok !== true) throw new Error(tgErrorText(j, res.status));
    return j;
  }

  async function tgHandleUpdate(u) {
    var msg = u && u.message;
    if (!msg || !msg.chat || msg.chat.id == null) return;
    // 보안: 설정된 채팅에서 온 메시지만 처리
    if (String(msg.chat.id) !== String(state.tg.chat)) return;
    var cmd = tgParseCommand(msg.text);
    if (cmd && cmd.help) { await tgSendText(tgHelpText()); return; }
    if (!cmd) {
      await tgSendText("'기록' · '전체' · '11월' 중 하나를 보내 주세요.\n'도움'을 보내면 안내를 드려요.");
      return;
    }
    await tgReplyPeriod(cmd);
  }

  async function tgPollOnce() {
    if (tgPollBusy) return;
    if (!tgReady() || document.visibilityState !== 'visible') return;
    tgPollBusy = true;
    try {
      if (tgOffset == null) {
        // 처음: 쌓여 있던 과거 메시지는 무시하고 지금 이후 것만 처리
        var j0 = await tgFetchUpdates(state.tg.token, true);
        var latest = 0;
        (j0.result || []).forEach(function (u) {
          var n = Number(u.update_id) || 0;
          if (n > latest) latest = n;
        });
        tgSaveOffset(latest ? latest + 1 : 0);
        return;
      }
      var j = await tgFetchUpdates(state.tg.token, false);
      var ups = (j.result || []).slice().sort(function (a, b) {
        return (Number(a.update_id) || 0) - (Number(b.update_id) || 0);
      });
      for (var i = 0; i < ups.length; i++) {
        var next = (Number(ups[i].update_id) || 0) + 1;
        if (tgOffset == null || next > tgOffset) tgSaveOffset(next);
        await tgHandleUpdate(ups[i]);
      }
    } catch (e) {
      console.warn('[telegram]', (e && e.message) || e);   // 실패는 조용히 무시
    } finally {
      tgPollBusy = false;
    }
  }

  function tgPollStart() {
    if (tgOffset == null) tgOffset = tgLoadOffset();
    if (tgPollTimer == null) tgPollTimer = setInterval(tgPollOnce, TG_POLL_MS);
    tgPollOnce();
  }
  function tgPollKick() { tgPollOnce(); }

  /* ---------------------------------------------------------
     10-2. 구글 시트 실시간 연동 (Apps Script 웹 앱)
     - 출근·퇴근·수정·삭제가 생기면 기기 저장이 끝난 뒤 조용히 시트로 보낸다.
       (전송을 기다리지 않으므로 인터넷이 느리거나 끊겨도 화면은 멈추지 않음)
     - 실패·오프라인이면 대기열에 쌓아 두고 1분마다 / 연결이 돌아올 때 다시 보낸다.
     - 보내는 본문: Content-Type text/plain → 브라우저 CORS 사전요청 없이 전송
     --------------------------------------------------------- */
  var SH_URL = 'https://script.google.com/macros/s/AKfycbzm2YwOF5Bo6zdBIfyDFHZxW8gYfPfZQLwYou5eEwEUj1kbrHRP3z9unf5cN76031ihng/exec';
  var SH_KEY = 'bnsheet-4943-2612-7f3a';
  var SH_RETRY_MS = 60000;
  var SH_MAX_QUEUE = 300;
  var shBusy = false;
  var shDirty = [];

  function loadSheet() {
    var s = readJSON(K.sheet, null) || {};
    return {
      url: typeof s.url === 'string' && s.url ? s.url : SH_URL,
      on: s.on !== false,
      lastAt: typeof s.lastAt === 'string' ? s.lastAt : '',
      lastOk: s.lastOk === true,
      lastErr: typeof s.lastErr === 'string' ? s.lastErr : '',
      queue: Array.isArray(s.queue) ? s.queue.slice(0, SH_MAX_QUEUE) : []
    };
  }
  function saveSheet() { writeJSON(K.sheet, state.sheet); }
  function shReady() { return !!(state.sheet && state.sheet.on && state.sheet.url); }

  /* 시트에 그대로 보내는 1건 (응답은 읽지 않는다 — no-cors) */
  function shPost(payload) {
    payload.key = SH_KEY;
    return fetch(state.sheet.url, {
      method: 'POST',
      mode: 'no-cors',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
  }

  function shQueue(payload) {
    if (!shReady()) return;
    state.sheet.queue.push(payload);
    if (state.sheet.queue.length > SH_MAX_QUEUE) {
      state.sheet.queue = state.sheet.queue.slice(-SH_MAX_QUEUE);
    }
    saveSheet();
    shStatusRender();
    shFlush();
  }

  async function shFlush() {
    if (shBusy || !shReady() || !state.sheet.queue.length) return;
    shBusy = true;
    try {
      while (state.sheet.queue.length) {
        await shPost(state.sheet.queue[0]);
        state.sheet.queue.shift();
        var p = nowParts();
        state.sheet.lastAt = p.date + ' ' + p.time;
        state.sheet.lastOk = true;
        state.sheet.lastErr = '';
        saveSheet();
        shStatusRender();
      }
    } catch (e) {
      state.sheet.lastOk = false;
      state.sheet.lastErr = (e && e.message) ? e.message : '연결하지 못했어요';
      saveSheet();
      shStatusRender();
    } finally {
      shBusy = false;
    }
  }

  /* 그 날짜·직원의 출퇴근을 지금 기기 기록에서 다시 계산 (없으면 null) */
  function shDayOf(dateStr, name, memberId) {
    var inT = null, outT = null, inS = '', outS = '';
    state.records.forEach(function (r) {
      if (r.date !== dateStr) return;
      if (!((memberId && r.memberId === memberId) || r.name === name)) return;
      var t = (typeof r.hh === 'number' && typeof r.mm === 'number') ? r.hh * 60 + r.mm : null;
      if (t == null) return;
      if (r.type === 'in') {
        if (inT === null || t < inT) { inT = t; inS = r.time; }
      } else if (outT === null || t > outT) { outT = t; outS = r.time; }
    });
    if (inT === null && outT === null) return null;
    var dp = dateParts(dateStr) || { y: 0, m: 0, d: 0, dow: 0 };
    var w = (inT !== null && outT !== null) ? ((outT - inT + 1440) % 1440) : null;
    return {
      action: 'upsertDay',
      year: dp.y, month: dp.m, day: dp.d, weekday: DOW[dp.dow], name: name,
      inTime: inS, outTime: outS,
      durationText: w == null ? (inT !== null ? '미퇴근' : '미출근') : (fmtMinutes(w) || ''),
      decimalHours: w == null ? '' : rateHours(w),
      date: dateStr
    };
  }

  /* 날짜+직원 한 칸을 시트에 맞춘다 (기록이 하나도 없으면 그 줄 삭제) */
  function shSyncPair(dateStr, name, memberId, log) {
    if (!shReady() || !dateStr || !name) return;
    var dp = dateParts(dateStr);
    if (!dp) return;
    var day = shDayOf(dateStr, name, memberId);
    if (!day) {
      shQueue({ action: 'deleteDay', year: dp.y, month: dp.m, day: dp.d, date: dateStr, name: name });
      return;
    }
    day.logType = (log && log.type) || '수정';
    day.logTime = (log && log.time) || '';
    day.logNote = (log && log.note) || '';
    shQueue(day);
  }

  /* 바뀐 기록 표시 → 모아서 한 번에 시트로 */
  function shMark(dateStr, name, memberId) {
    if (!dateStr || !name) return;
    for (var i = 0; i < shDirty.length; i++) {
      var d = shDirty[i];
      if (d.date === dateStr && d.name === name) return;
    }
    shDirty.push({ date: dateStr, name: name, memberId: memberId || null });
  }
  function shPushDirty(log) {
    if (!shDirty.length) return;
    var list = shDirty;
    shDirty = [];
    list.forEach(function (d) { shSyncPair(d.date, d.name, d.memberId, log); });
  }

  /* 기기 전체 기록(일별)을 시트로 한 번에 올리기 */
  function shSyncAllRows(rows) {
    if (!shReady()) return 0;
    var list = rows.map(function (r) {
      var dp = dateParts(r.date) || { y: r.y, m: r.m, d: r.d, dow: r.dow };
      var w = workMinutes(r);
      return {
        year: dp.y, month: dp.m, day: dp.d, weekday: DOW[dp.dow], name: r.name,
        inTime: r.inT === null ? '' : r.inRec.time,
        outTime: r.outT === null ? '' : r.outRec.time,
        durationText: w == null ? (r.inT === null ? '미출근' : '미퇴근') : (fmtMinutes(w) || ''),
        decimalHours: w == null ? '' : rateHours(w)
      };
    });
    shQueue({ action: 'syncAll', rows: list });
    return list.length;
  }

  function shStatusRender() {
    var el = $('#shStatus');
    if (!el || !state.sheet) return;
    var q = state.sheet.queue.length;
    var t;
    if (!shReady()) t = '연동이 꺼져 있어요';
    else if (state.sheet.lastAt) {
      t = (state.sheet.lastOk ? '마지막 전송 ' : '전송 실패 ') + state.sheet.lastAt +
        (q ? ' · 대기 ' + q + '건' : ' · 모두 전송됨');
    } else t = q ? '보내는 중 · 대기 ' + q + '건' : '아직 보낸 기록이 없어요';
    el.textContent = t;
    var msg = $('#shMsg');
    if (msg) {
      if (state.sheet.lastErr && !state.sheet.lastOk) {
        msg.textContent = '시트로 보내지 못했어요. 인터넷 연결을 확인하면 자동으로 다시 보냅니다.';
        msg.className = 'reg-msg bad';
      } else {
        msg.innerHTML = '&nbsp;';
        msg.className = 'reg-msg';
      }
    }
  }

  var SH_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1COP7PjftVBMO8p9wRanbOL5MRljjJz4wT5UosuHWEUQ/edit';

  function shSetupUI() {
    var open = $('#shOpen');
    if (open) open.setAttribute('href', SH_SHEET_URL);
    var b = $('#btnSheetSyncAll');
    if (b) b.addEventListener('click', function () {
      if (!shReady()) { toast('구글 시트 연동이 꺼져 있어요.', 'bad'); return; }
      var rows = allDayRows();
      if (!rows.length) { toast('기기에 보낼 출퇴근 기록이 없어요.', 'bad'); return; }
      askConfirm('시트로 보내기', '기기에 있는 출퇴근 기록 ' + rows.length + '일치를 구글 시트 <일별출퇴근>에 올립니다.\n시트의 기존 내용은 이 기록으로 바뀝니다. 계속할까요?', function () {
        shSyncAllRows(rows);
        toast('시트로 보내는 중이에요. 잠시 뒤 시트를 확인해 보세요.');
      }, '보내기');
    });
    shStatusRender();
  }

  function shInit() {
    state.sheet = loadSheet();
    shSetupUI();
    shStatusRender();
    if (!shReady()) return;
    setInterval(shFlush, SH_RETRY_MS);
    window.addEventListener('online', function () { shFlush(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') shFlush();
    });
    shFlush();
  }


  /* ---------------------------------------------------------
     11. 접근 잠금 (관리자 비밀번호)
     --------------------------------------------------------- */
  /* 초기 비밀번호 값은 이 줄에만 두고, 화면·문서·주석에는 숫자를 적지 않습니다. */
  var DEFAULT_PIN = '4943';
  var lockCfg = { h: '', len: 4, isDefault: true };
  var pinBuf = '';
  var failCount = 0;
  var lockUntil = 0;
  var lockTimerId = null;

  async function hashPin(pin) {
    var text = 'bnck::' + pin;
    try {
      var d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      var b = new Uint8Array(d), out = '', i;
      for (i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
      return out;
    } catch (e) {
      // HTTPS/crypto가 없는 환경을 위한 최소 처리
      var h = 0;
      for (var j = 0; j < text.length; j++) h = ((h << 5) - h + text.charCodeAt(j)) | 0;
      return 'x' + (h >>> 0).toString(16);
    }
  }

  function renderPinDots() {
    var html = '', i;
    for (i = 0; i < lockCfg.len; i++) html += '<i class="' + (i < pinBuf.length ? 'on' : '') + '"></i>';
    $('#pinDots').innerHTML = html;
  }
  function lockMsg(text, bad) {
    var el = $('#lockMsg');
    el.textContent = text || '\u00a0';
    el.className = 'lock-msg' + (bad ? ' bad' : '');
  }
  function updatePinStatus() {
    var el = $('#pinStatus');
    if (!el) return;
    el.innerHTML = lockCfg.isDefault
      ? '기본 비밀번호 사용 중 · 보안을 위해 꼭 변경해 주세요'
      : '설정한 비밀번호 사용 중 (' + lockCfg.len + '자리)';
  }

  async function initLock() {
    var saved = readJSON(K.lock, null);
    if (!saved || !saved.h) {
      saved = { h: await hashPin(DEFAULT_PIN), len: DEFAULT_PIN.length, isDefault: true };
      writeJSON(K.lock, saved);
    }
    lockCfg = saved;
    renderPinDots();
    updatePinStatus();
    var authed = false;
    try { authed = localStorage.getItem(K.auth) === '1'; } catch (e) { authed = false; }
    if (authed) return true;
    showLock();
    return false;
  }

  function showLock() {
    try { stopPreLoop(); } catch (e) {}
    clearRecognized();
    try { stopScan(true); } catch (e) {}
    try { closeResult(); } catch (e) {}
    if (!$('#regOverlay').hidden) regClose();
    if (!$('#pinOverlay').hidden) $('#pinOverlay').hidden = true;
    if (!$('#editOverlay').hidden) $('#editOverlay').hidden = true;
    editCtx = null;
    if (!$('#addOverlay').hidden) $('#addOverlay').hidden = true;
    membersUnlocked = false;
    stopCamera();
    pinBuf = '';
    renderPinDots();
    $('#lockSub').textContent = '관리자 비밀번호 ' + lockCfg.len + '자리를 입력하세요';
    lockMsg(lockCfg.isDefault ? '기본 비밀번호를 입력하면 열립니다' : '관리자 비밀번호를 입력하세요');
    $('#lockScreen').hidden = false;
  }

  function hideLock(startCam) {
    $('#lockScreen').hidden = true;
    if (startCam && $('#view-kiosk').classList.contains('is-active')) startCamera();
  }

  async function submitPin() {
    if (Date.now() < lockUntil || pinBuf.length !== lockCfg.len) return;
    var h = await hashPin(pinBuf);
    if (h === lockCfg.h) {
      failCount = 0;
      pinBuf = '';
      renderPinDots();
      lockMsg('\u00a0');
      try { localStorage.setItem(K.auth, '1'); } catch (e) {}
      hideLock(true);
      playDing();
      toast('열렸어요. 오늘도 잘 부탁합니다.');
      return;
    }
    failCount++;
    pinBuf = '';
    renderPinDots();
    playBuzz();
    var dots = $('#pinDots');
    dots.classList.add('shake');
    setTimeout(function () { dots.classList.remove('shake'); }, 460);
    if (failCount >= 5) {
      failCount = 0;
      lockUntil = Date.now() + 30000;
      countdownLock();
    } else {
      lockMsg('비밀번호가 맞지 않아요 (' + failCount + '/5)', true);
    }
  }

  function countdownLock() {
    clearInterval(lockTimerId);
    lockTimerId = setInterval(function () {
      var left = Math.ceil((lockUntil - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(lockTimerId);
        lockMsg('비밀번호를 입력하세요');
        return;
      }
      lockMsg('잠시 후 다시 시도하세요 · ' + left + '초', true);
    }, 250);
  }

  $('#keypad').addEventListener('click', function (e) {
    var b = e.target.closest('[data-key]');
    if (!b) return;
    if (Date.now() < lockUntil) { countdownLock(); return; }
    var k = b.dataset.key;
    if (k === 'back') pinBuf = pinBuf.slice(0, -1);
    else if (k === 'clear') pinBuf = '';
    else if (pinBuf.length < lockCfg.len) pinBuf += k;
    renderPinDots();
    lockMsg('\u00a0');
    if (pinBuf.length === lockCfg.len) submitPin();
  });

  function lockNow() {
    try { localStorage.removeItem(K.auth); } catch (e) {}
    showLock();
    toast('잠갔어요');
  }
  var btnLockNow = $('#btnLockNow');
  if (btnLockNow) btnLockNow.addEventListener('click', lockNow);

  /* 비밀번호 변경 */
  $('#btnChangePin').addEventListener('click', function () {
    $('#pinCur').value = '';
    $('#pinNew').value = '';
    $('#pinNew2').value = '';
    var msg = $('#pinMsg');
    msg.textContent = '잊으면 들어올 수 없으니, 매장에서 정한 숫자로 바꿔 두세요.';
    msg.className = 'reg-msg';
    $('#pinOverlay').hidden = false;
    setTimeout(function () { $('#pinCur').focus(); }, 120);
  });
  function closePinModal() { $('#pinOverlay').hidden = true; }
  $('#pinClose').addEventListener('click', closePinModal);
  $('#pinCancel').addEventListener('click', closePinModal);
  ['#pinCur', '#pinNew', '#pinNew2'].forEach(function (sel) {
    $(sel).addEventListener('input', function () { this.value = this.value.replace(/[^0-9]/g, ''); });
  });
  $('#pinSave').addEventListener('click', async function () {
    var msg = $('#pinMsg');
    function bad(t) { msg.textContent = t; msg.className = 'reg-msg bad'; }
    var cur = $('#pinCur').value.trim();
    var n1 = $('#pinNew').value.trim();
    var n2 = $('#pinNew2').value.trim();
    if (!/^[0-9]{4,6}$/.test(cur)) return bad('현재 비밀번호를 숫자로 입력해 주세요.');
    if ((await hashPin(cur)) !== lockCfg.h) return bad('현재 비밀번호가 맞지 않아요.');
    if (!/^[0-9]{4,6}$/.test(n1)) return bad('새 비밀번호는 숫자 4~6자리로 정해 주세요.');
    if (n1 !== n2) return bad('새 비밀번호가 서로 달라요.');
    lockCfg = { h: await hashPin(n1), len: n1.length, isDefault: false };
    writeJSON(K.lock, lockCfg);
    renderPinDots();
    updatePinStatus();
    msg.textContent = '비밀번호를 바꿨어요. 잊지 않게 적어 두세요.';
    msg.className = 'reg-msg ok';
    toast('접근 비밀번호를 바꿨어요');
    setTimeout(closePinModal, 900);
  });

  /* 기록 삭제 같은 위험한 동작 전에 쓰는 비밀번호 확인 */
  var pinCb = null;
  function askPin(opts, onOk) {
    pinCb = onOk;
    $('#delPinTitle').textContent = opts.title || '비밀번호 확인';
    $('#delPinMsg').textContent = opts.msg || '계속하려면 접근 비밀번호를 입력하세요.';
    $('#delPinInput').value = '';
    var yes = $('#delPinYes');
    yes.textContent = opts.yesLabel || '삭제';
    yes.className = 'btn ' + (opts.brand ? 'btn-brand' : 'btn-danger');
    var err = $('#delPinError');
    err.innerHTML = '&nbsp;';
    err.className = 'reg-msg';
    $('#delPinOverlay').hidden = false;
    stopPreLoop();
    setTimeout(function () { $('#delPinInput').focus(); }, 120);
  }
  function closeDelPin() {
    $('#delPinOverlay').hidden = true;
    $('#delPinInput').value = '';
    pinCb = null;
    preLoopKick();
  }
  async function tryDelPin() {
    var v = $('#delPinInput').value.trim();
    var err = $('#delPinError');
    if (!/^[0-9]{4,6}$/.test(v)) {
      err.textContent = '숫자 비밀번호를 입력해 주세요.';
      err.className = 'reg-msg bad';
      return;
    }
    if ((await hashPin(v)) !== lockCfg.h) {
      err.textContent = '비밀번호가 맞지 않아요.';
      err.className = 'reg-msg bad';
      $('#delPinInput').value = '';
      $('#delPinInput').focus();
      playBuzz();
      return;
    }
    var cb = pinCb;
    $('#delPinOverlay').hidden = true;
    $('#delPinInput').value = '';
    pinCb = null;
    preLoopKick();
    if (cb) cb();
  }
  $('#delPinNo').addEventListener('click', closeDelPin);
  $('#delPinYes').addEventListener('click', tryDelPin);
  $('#delPinInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); tryDelPin(); }
  });
  $('#delPinInput').addEventListener('input', function () {
    this.value = this.value.replace(/[^0-9]/g, '');
  });
  $('#delPinOverlay').addEventListener('click', function (e) {
    if (e.target === $('#delPinOverlay')) closeDelPin();
  });

  /* ---------------------------------------------------------
     12. 화면 유지 · 초기화
     --------------------------------------------------------- */
  var wakeLock = null;
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* 미지원/거부 무시 */ }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      keepAwake();
      tgPollKick();   // 탭으로 돌아오면 텔레그램 명령을 바로 확인
      if (!$('#lockScreen').hidden) return;   // 잠금 중에는 카메라를 켜지 않음
      if (!state.cameraReady || !state.stream || !state.stream.active) {
        if ($('#view-kiosk').classList.contains('is-active')) startCamera();
      } else {
        preLoopKick();
      }
    }
  });
  window.addEventListener('focus', function () {
    if (!$('#lockScreen').hidden) return;
    if (!state.stream || !state.stream.active) {
      if ($('#view-kiosk').classList.contains('is-active')) startCamera();
    }
  });
  document.addEventListener('contextmenu', function (e) {
    if (e.target.closest('video')) e.preventDefault();
  });

  function init() {
    migrateSettings();
    tickClock();
    setInterval(tickClock, 1000);
    syncSettingsUI();
    renderToday();
    renderMembers();
    renderStorageInfo();
    tgSetupUI();
    tgPollStart();
    shInit();
    fillSelects();
    renderRecords();
    keepAwake();
    initModels();
    initLock().then(function (authed) {
      if (authed) startCamera();
    });
  }

  /* 디버그: ?debug=1 일 때만 내부 함수 노출 (검증용) */
  if (/[?&]debug=1/.test(location.search)) {
    window.__kiosk = {
      state: state,
      detectFaces: detectFaces,
      bestMatch: bestMatch,
      preStep: preStep,
      showFaceScore: showFaceScore,
      normalize: normalizeDescriptor,
      addRecord: addRecord,
      sameTypeRecord: sameTypeRecord,
      upsertRecord: upsertRecord,
      renderRecords: renderRecords,
      saveAddRecord: saveAddRecord,
      openAddRecord: openAddRecordModal,
      dayRows: dayRows,
      allDayRows: allDayRows,
      dailySheetAOA: dailySheetAOA,
      buildXlsx: buildXlsx,
      shDayOf: shDayOf,
      shSyncPair: shSyncPair,
      shSyncAllRows: shSyncAllRows,
      shFlush: shFlush,
      shQueue: shQueue,
      shStatusRender: shStatusRender,
      makeThumb: makeThumb,
      tgText: tgText,
      tgPost: tgPost,
      tgPollOnce: tgPollOnce,
      tgPollKick: tgPollKick,
      tgParseCommand: tgParseCommand,
      tgSummaryText: tgSummaryText,
      tgPeriodRows: tgPeriodRows,
      tgHandleUpdate: tgHandleUpdate,
      tgReplyPeriod: tgReplyPeriod,
      tgNotifyRecord: tgNotifyRecord,
      tgStatusText: tgStatusText,
      addMemberFromImage: async function (img, name) {
        var faces = await detectFaces(img, 640, 0.5);
        if (!faces.length) return null;
        faces.sort(function (a, b) { return area(b.detection.box) - area(a.detection.box); });
        var f = faces[0];
        var m = { id: uid(), name: name, descriptor: normalizeDescriptor(Array.prototype.slice.call(f.descriptor)).map(function (v) { return Math.round(v * 1e6) / 1e6; }), thumb: makeThumb(img, f.detection.box), created: Date.now() };
        state.members.push(m); saveMembers(); renderMembers(); renderToday();
        return m;
      },
      exportAll: function () { return { members: state.members, records: state.records, settings: state.settings }; },
      paintRecognized: paintRecognized,
      commitRecord: commitRecord,
      preLoopActive: preLoopActive,
      ui: { toast: toast, switchView: switchView, regOpen: regOpen, regShootFace: regShootFace, regSave: regSave, showResultBox: showResultBox }
    };
  }

  init();
})();
