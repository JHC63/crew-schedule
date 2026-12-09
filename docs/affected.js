(function () {
  'use strict';

  // ============================================================
  // 受影響列車（主管用獨立頁）——docs/affected.js
  // 規格：affected-plan.md（§5 計算流程、§12 UI）
  // 純邏輯在 docs/affected-core.js（window.AFFECTED_CORE，Node 可測）。
  // 三層模型：
  //   L1 篩選：哪些列車在時段內經過 A–B（timetable.json 停靠序列＋內插）
  //   L2 對人：這些車上，本段哪些車長在車上（staffSchedule 當日 segments）
  //   L3 傳播：延誤＋N 分，車長後續班次受影響嗎（緩衝時間檢查）
  // 此頁不進 LIFF、不從首頁連結，只給書籤。
  // CORS 限制：GAS 只收 text/plain 簡單請求——api() 與 docs/app.js 同模式，
  // 錯誤走 { ok, data | error } envelope，不能只看 response.ok。
  // ============================================================

  var CFG = window.APP_CONFIG || {};
  var CORE = window.AFFECTED_CORE;
  var API_URL = CFG.API_URL || '';
  // timetable.json 的 cache-busting：tools/build-timetable.js 重新產生時，
  // 同步更新 config.js 的 TIMETABLE_VERSION（§9）
  var TT_VERSION = CFG.TIMETABLE_VERSION || '';
  var TT_URL = 'data/timetable.json' + (TT_VERSION ? '?v=' + encodeURIComponent(TT_VERSION) : '');

  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  var DEFAULTS = { buffer: 10, from: '彰化', to: '嘉義' };
  var STAFF_BATCH = 10;          // staffSchedule names[] 一次最多 10 人（§5 Step 1）
  var STAFF_CONCURRENCY = 4;     // 批次並行數
  var SCENARIO_KEY = 'crew-schedule:affected:v1';
  var TDX_QUOTA_KEY = 'crew-schedule:tdx-quota:v1';
  var CREW_CACHE_KEY = 'crew-schedule:affected-crew-cache:v1';
  var CREW_CACHE_TTL_MS = 10 * 60 * 1000;   // 當日班表 sessionStorage 軟快取 10 分鐘（可手動重整）
  var TDX_LIVE_URL = CFG.TDX_LIVE_URL || 'https://tdx.transportdata.tw/api/basic/v3/Rail/TRA/TrainLiveBoard?%24format=JSON';
  var TIME_TOLERANCE = 2;        // 時刻表 vs 班表時間容差（分，§6.4 警告用）

  // 選擇器助手：刻意命名 q／qa，不用 $／$$（AGENTS.md 教訓 1：同名助手折疊會靜默爆炸）
  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ============================================================
  // 狀態
  // ============================================================
  var INIT_TIME_FROM = nowTaipeiHM();
  var state = {
    today: todayIso(),        // 台北時區當日（bootstrap 回來後改以伺服器為準）
    tt: null,                 // timetable.json：{ meta, stations, trains }
    ttError: '',
    index: null,              // { posById, nameToId }（core 站索引）
    mode: 'section',          // 'section' 起訖區間｜'train' 指定車次｜'live' 即時異常
    trainNo: '',              // 指定車次：解析後的車次 key
    trainInput: '',           // 指定車次：使用者輸入原文
    trainDelayInput: 0,       // 指定車次：本車延誤輸入
    trainDelayTouched: false, // 指定車次：使用者是否主動調整過本車延誤
    trainMatchNote: '',       // 指定車次：自動對到 A/B 迴送的提示
    liveMinDelay: 1,          // 即時異常：誤點門檻（分）
    from: '', to: '',
    timeFrom: INIT_TIME_FROM, timeTo: addMinutes24(INIT_TIME_FROM, 60),
    timeToTouched: false,
    direction: 'both',
    buffer: DEFAULTS.buffer,
    includePass: true,
    onlyShort: false,
    chainFilter: 'all',       // 'all' | 'missed' | 'short' | 'manual'
    formCollapsed: false,
    layout: 'split',          // 'split'（寬螢幕雙欄）｜'stack'（上下單欄）
    delays: {},               // 車次 no → 延誤分（L3）
    manualLocks: {},          // 車次 no → true（主管手動設定鎖定，不被 TDX 同步覆蓋）
    dispositions: {},         // Stage 3：車次 no → { type: 'cancel'|'turnback'|'split', ... }
    dispatchActions: [],      // Stage 4：調度動作紀錄（cover / swap_tail / turnback_assign，支援復原與撤銷）
    ledger: null,             // Stage 4：雙帳即時守恆結果（帳 A 漏派 ＋ 帳 B 滯留／斷鏈）
    domino: {
      newIds: [],
      msg: '',
      expandedGapId: ''
    },
    etr: {
      time: '',               // 預計搶通時間 HH:MM
      headway: 8,             // 放行間隔（分）
      perDir: false,          // false=單線輪流、true=雙線分向
      metaByTrain: {}         // { no: { etrMin, queueIdx, earliestPass, delay } }
    },
    notified: {},             // key(group||name||trainNo) → 'HH:MM'（#1 已通知打勾）
    manualStandby: [],        // [{ id, name, group, station, start, end, note }]（當日手動待機人員）
    tdx: {
      intervalMin: 0,         // 0=手動（訪客省額度）｜1/3/5/10/15 分鐘定時同步
      loading: false,
      lastSyncMs: 0,
      srcUpdateTime: '',
      error: '',
      byTrain: {},            // TDX 最新原始解析：{ no: { delay, stationId, stationName, status, updateTime } }
      metaByTrain: {},        // 合併後狀態：{ no: { tdxDelay, stationName, delta, locked, source } }
      quotaCount: 0,          // 今日已呼叫 TDX 次數（訪客模式約 20 次/日參考）
      inboundCollapsed: false
    },
    crew: null,               // { date, segments[], byTrain, byStaff, labels, batchErrors }
    crewLoading: false,
    results: null
  };
  var comboFrom = null, comboTo = null;
  var tdxTimer = null;

  // ============================================================
  // 小工具（轉接 core）
  // ============================================================
  function todayIso() {
    // 只查當日（台灣時間）——頁面在任意時區開啟都以台北日曆日為準
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date());
    } catch (e) {
      var d = new Date();
      return d.getFullYear() + '-' + CORE.pad2(d.getMonth() + 1) + '-' + CORE.pad2(d.getDate());
    }
  }
  // 台北時區現在時間（24 小時制 HH:MM，00:00～23:59）
  function nowTaipeiHM() {
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date());
      var hh = '', mm = '';
      parts.forEach(function (p) {
        if (p.type === 'hour') hh = p.value;
        if (p.type === 'minute') mm = p.value;
      });
      if (hh === '24') hh = '00';
      if (hh && mm) return CORE.pad2(Number(hh)) + ':' + CORE.pad2(Number(mm));
    } catch (e) { /* fallback */ }
    var d = new Date();
    return CORE.pad2(d.getHours()) + ':' + CORE.pad2(d.getMinutes());
  }
  // 24 小時制時間加分鐘（上限 24:00，供時段迄預設＋1 小時與快捷鈕共用）
  function addMinutes24(hm, addMin) {
    var norm = CORE.normalizeTime24(hm, false);
    var baseMin = norm ? parseHM(norm) : parseHM(nowTaipeiHM());
    var endMin = Math.min(1440, (baseMin != null ? baseMin : 0) + (Number(addMin) || 0));
    return endMin === 1440 ? '24:00' : fmtMin(endMin);
  }
  function parseHM(s) { return CORE.parseHM(s); }
  function fmtMin(min) { return CORE.fmtMin(min); }
  function normStn(s) { return CORE.normStn(s); }
  function todayStartMs() {
    return new Date(state.today + 'T00:00:00+08:00').getTime();
  }
  // epoch ms → 營運日 00:00 起算分鐘數（跨夜 >1440）
  function minOfDay(ms) {
    return Math.round((ms - todayStartMs()) / 60000);
  }
  function stopName(id) {
    if (!state.tt) return id;
    var list = state.tt.stations;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i].name;
    }
    return id;
  }

  // ============================================================
  // API（與 docs/app.js 同模式的 text/plain 簡單請求）
  // ============================================================
  function api(action, payload) {
    if (!API_URL) {
      return Promise.reject(new Error('尚未設定 API_URL，請檢查 docs/config.js。'));
    }
    return fetch(API_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, payload: payload || {} })
    }).then(function (res) {
      if (!res.ok) throw new Error('API HTTP ' + res.status);
      return res.text();
    }).then(function (text) {
      var data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error('API 回傳非 JSON，請確認 API_URL 與 GAS 部署權限。');
      }
      if (data && data.ok) return data.data;
      throw new Error((data && data.error) || 'API 回應格式錯誤');
    });
  }

  // ============================================================
  // 時刻表載入（timetable.json 為同源靜態檔，非 GAS envelope）
  // ============================================================
  function loadTimetable() {
    return fetch(TT_URL).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (tt) {
      if (!tt || !tt.meta || !Array.isArray(tt.stations) || !Array.isArray(tt.trains)) {
        throw new Error('timetable.json 格式錯誤（缺 meta／stations／trains）');
      }
      state.tt = tt;
      state.ttError = '';
      state.index = CORE.makeIndex(tt.stations);
    }).catch(function (e) {
      state.tt = null;
      state.ttError = '無法讀取 data/timetable.json（' + e.message + '）。' +
        '時刻表尚未部署或網路異常；本頁需要時刻表才能篩選車次。';
    });
  }

  // 區間下拉：主線基隆(0900)～枋寮(5120)沿線各站（TDX 站碼範圍），
  // 不是只列班表出現過的站（2026/11/26 使用者定案：起訖站要整條營運線，
  // 含員林、台北、台南等沒人上下車的中途站；東部幹線 7000+ 不列）。
  // §9 原規劃「只用 Station 表的站」由此取代；inStationTable 欄位保留在資料裡供日後使用。
  var CORRIDOR_ID_MIN = '0900';
  var CORRIDOR_ID_MAX = '5120';
  function corridorStations() {
    if (!state.tt) return [];
    return state.tt.stations.filter(function (s) {
      return s.id >= CORRIDOR_ID_MIN && s.id <= CORRIDOR_ID_MAX;
    }).slice().sort(function (a, b) { return a.pos - b.pos; });
  }

  // 起訖站自刻 combobox：點一下列全部（131 站）、打字過濾（台北→臺北）、站碼可搜、
  // 鍵盤／ARIA／IME 完整。站名正規化與比對在 core（Node 可測）。
  function highlightStation(name, query) {
    var n = CORE.normStn(name);
    var qtext = CORE.normStn(query);
    if (!qtext) return esc(name);
    var i = n.indexOf(qtext);
    if (i < 0) return esc(name);
    return esc(name.slice(0, i)) + '<mark>' + esc(name.slice(i, i + qtext.length)) + '</mark>' +
      esc(name.slice(i + qtext.length));
  }

  function createCombo(opts) {
    var input = q(opts.input);
    var hidden = q(opts.hidden);
    var listEl = q(opts.list);
    var stations = [];
    var matches = [];
    var active = -1;
    var isOpen = false;
    var composing = false;
    var setting = false;
    var lastValid = null;

    function render() {
      if (!isOpen) return;
      var html = matches.map(function (s, i) {
        var cls = 'combo-opt' + (i === active ? ' active' : '') + (hidden.value === s.id ? ' selected' : '');
        return '<li id="' + esc(listEl.id) + '-opt-' + i + '" class="' + cls + '" role="option"' +
          ' aria-selected="' + (hidden.value === s.id ? 'true' : 'false') + '"' +
          ' data-id="' + esc(s.id) + '" data-index="' + i + '">' +
          '<span class="combo-name">' + highlightStation(s.name, input.value) + '</span>' +
          '<span class="combo-code">' + esc(s.id) + '</span></li>';
      }).join('');
      if (!matches.length) html = '<li class="combo-empty" role="presentation">查無站名</li>';
      listEl.innerHTML = html;
      listEl.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (active >= 0 && matches[active]) {
        input.setAttribute('aria-activedescendant', listEl.id + '-opt-' + active);
        var el = q('#' + listEl.id + '-opt-' + active);
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    // all=true：點一下／聚焦時列出全部（需求）；打字時才依輸入過濾
    function openList(all) {
      if (!stations.length) return;
      matches = CORE.filterStations(stations, all ? '' : input.value);
      active = matches.length ? 0 : -1;
      if (hidden.value) {
        for (var i = 0; i < matches.length; i++) {
          if (matches[i].id === hidden.value) { active = i; break; }
        }
      }
      isOpen = true;
      render();
    }

    function closeList() {
      isOpen = false;
      listEl.hidden = true;
      listEl.innerHTML = '';
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      active = -1;
    }

    function setValue(id) {
      var st = null;
      for (var i = 0; i < stations.length; i++) {
        if (stations[i].id === id) { st = stations[i]; break; }
      }
      if (!st) return false;
      setting = true;
      hidden.value = st.id;
      input.value = st.name;
      lastValid = { id: st.id, name: st.name };
      setting = false;
      closeList();
      return true;
    }

    function resolveTyped() {
      if (hidden.value) return hidden.value;
      var st = CORE.resolveStation(stations, input.value);
      if (st) {
        setValue(st.id);
        if (opts.onSelect) opts.onSelect(st);
        return st.id;
      }
      return '';
    }

    function selectIndex(i) {
      if (i < 0 || i >= matches.length) return;
      var st = matches[i];
      setValue(st.id);
      if (opts.onSelect) opts.onSelect(st);
    }

    function onInput() {
      if (setting) return;
      hidden.value = '';
      openList(false);
    }

    function onFocus() {
      if (!isOpen) openList(true);
    }

    function onKeyDown(e) {
      if (composing) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!isOpen) openList(!!hidden.value);
        else if (matches.length) { active = (active + 1) % matches.length; render(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) openList(!!hidden.value);
        else if (matches.length) { active = (active - 1 + matches.length) % matches.length; render(); }
      } else if (e.key === 'Enter') {
        if (isOpen && active >= 0) {
          e.preventDefault();
          selectIndex(active);
        } else {
          var id = resolveTyped();
          if (id) e.preventDefault();
        }
      } else if (e.key === 'Escape') {
        if (isOpen) {
          e.preventDefault();
          closeList();
          if (lastValid) {
            setting = true;
            input.value = lastValid.name;
            hidden.value = lastValid.id;
            setting = false;
          }
        }
      } else if (e.key === 'Tab') {
        closeList();
        resolveTyped();
      } else if (e.key === 'Home' && isOpen) {
        e.preventDefault(); active = 0; render();
      } else if (e.key === 'End' && isOpen) {
        e.preventDefault(); active = matches.length - 1; render();
      }
    }

    function onBlur() {
      setTimeout(function () {
        if (document.activeElement === input) return;
        closeList();
        if (hidden.value) return;
        var st = CORE.resolveStation(stations, input.value);
        if (st) {
          setValue(st.id);
          if (opts.onSelect) opts.onSelect(st);
        } else if (lastValid) {
          setting = true;
          input.value = lastValid.name;
          hidden.value = lastValid.id;
          setting = false;
        }
      }, 0);
    }

    input.addEventListener('input', onInput);
    input.addEventListener('focus', onFocus);
    input.addEventListener('click', function () { if (!isOpen) openList(true); });
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('blur', onBlur);
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () { composing = false; onInput(); });
    listEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
    listEl.addEventListener('click', function (e) {
      var el = e.target;
      while (el && el !== listEl && !el.getAttribute('data-index')) el = el.parentNode;
      if (!el || el === listEl) return;
      selectIndex(Number(el.getAttribute('data-index')));
    });
    document.addEventListener('mousedown', function (e) {
      if (isOpen && !listEl.contains(e.target) && e.target !== input) closeList();
    });

    return {
      setStations: function (list) { stations = (list || []).slice(); },
      setValue: setValue,
      getValue: function () { return hidden.value; },
      getText: function () { return input.value; },
      resolveTyped: resolveTyped,
      close: closeList
    };
  }

  // 預設起訖：偏好 彰化→嘉義；否則第一站→最後一站
  function defaultStationIds() {
    var list = corridorStations();
    if (!list.length) return null;
    var byName = {};
    list.forEach(function (s) { byName[normStn(s.name)] = s; });
    var dFrom = byName[normStn(DEFAULTS.from)] || list[0];
    var dTo = byName[normStn(DEFAULTS.to)] || list[list.length - 1];
    if (dFrom.id === dTo.id && list.length > 1) dTo = list[list.length - 1];
    return { from: dFrom.id, to: dTo.id };
  }

  function initStationCombos() {
    var list = corridorStations();
    var fromInput = q('#fromStation');
    var toInput = q('#toStation');
    if (!list.length) {
      fromInput.placeholder = '（無站點資料）';
      toInput.placeholder = '（無站點資料）';
      return;
    }
    comboFrom = createCombo({
      input: '#fromStation', hidden: '#fromStationId', list: '#fromList',
      onSelect: function (st) { state.from = st.id; saveScenario(); }
    });
    comboTo = createCombo({
      input: '#toStation', hidden: '#toStationId', list: '#toList',
      onSelect: function (st) { state.to = st.id; saveScenario(); }
    });
    comboFrom.setStations(list);
    comboTo.setStations(list);
    fromInput.disabled = false;
    toInput.disabled = false;
    var d = defaultStationIds();
    comboFrom.setValue(d.from);
    comboTo.setValue(d.to);
    state.from = d.from;
    state.to = d.to;
  }

  // ============================================================
  // 情境（延誤等）存 localStorage（§11：不上傳、無伺服器狀態）
  // ============================================================
  function loadScenario() {
    try {
      var raw = localStorage.getItem(SCENARIO_KEY);
      if (!raw) return;
      var sc = JSON.parse(raw);
      if (!sc || sc.date !== state.today) return;   // 換天＝新情境
      if (sc.delays && typeof sc.delays === 'object') state.delays = sc.delays;
      if (sc.manualLocks && typeof sc.manualLocks === 'object') state.manualLocks = sc.manualLocks;
      if (sc.dispositions && typeof sc.dispositions === 'object') state.dispositions = sc.dispositions;
      if (Array.isArray(sc.dispatchActions)) state.dispatchActions = sc.dispatchActions;
      if (typeof sc.etrTime === 'string') {
        var netr = CORE.normalizeTime24(sc.etrTime, true);
        if (netr) state.etr.time = netr;
      }
      if (sc.etrHeadway != null) {
        var eh = parseInt(sc.etrHeadway, 10);
        if (!isNaN(eh) && eh >= 1 && eh <= 60) state.etr.headway = eh;
      }
      if (sc.etrPerDir != null) state.etr.perDir = !!sc.etrPerDir;
      if (sc.notified && typeof sc.notified === 'object') state.notified = sc.notified;
      if (Array.isArray(sc.manualStandby)) state.manualStandby = sc.manualStandby;
      if (sc.buffer != null) state.buffer = sc.buffer;
      if (sc.from) state.from = sc.from;
      if (sc.to) state.to = sc.to;
      if (typeof sc.timeFrom === 'string') {
        var nf = CORE.normalizeTime24(sc.timeFrom, false);
        if (nf) state.timeFrom = nf;
      }
      if (typeof sc.timeTo === 'string') {
        var nt = CORE.normalizeTime24(sc.timeTo, true);
        if (nt) {
          state.timeTo = nt;
          state.timeToTouched = true;
        } else {
          state.timeTo = addMinutes24(state.timeFrom, 60);
        }
      }
      if (sc.direction === 'south') state.direction = 'reverse';
      else if (sc.direction === 'north') state.direction = 'forward';
      else if (sc.direction) state.direction = sc.direction;
      if (sc.includePass != null) state.includePass = sc.includePass;
      if (sc.onlyShort != null) state.onlyShort = sc.onlyShort;
      if (['all', 'missed', 'short', 'manual', 'unnotified'].indexOf(sc.chainFilter) >= 0) {
        state.chainFilter = sc.chainFilter;
      } else {
        state.chainFilter = state.onlyShort ? 'short' : 'all';
      }
      if (sc.layout === 'split' || sc.layout === 'stack') state.layout = sc.layout;
      if (sc.mode === 'section' || sc.mode === 'train' || sc.mode === 'live') state.mode = sc.mode;
      if (sc.trainInput) state.trainInput = sc.trainInput;
      if (sc.trainNo) state.trainNo = sc.trainNo;
      if (sc.trainDelayInput != null) state.trainDelayInput = sc.trainDelayInput;
      if (sc.liveMinDelay != null) {
        var lm = parseInt(sc.liveMinDelay, 10);
        if (!isNaN(lm) && lm >= 1 && lm <= 120) state.liveMinDelay = lm;
      }
      if (sc.tdxIntervalMin != null) {
        var iv = parseInt(sc.tdxIntervalMin, 10);
        if ([0, 1, 3, 5, 10, 15].indexOf(iv) >= 0) state.tdx.intervalMin = iv;
      }
    } catch (e) { /* 情境壞了就當沒有 */ }
  }
  function saveScenario() {
    try {
      localStorage.setItem(SCENARIO_KEY, JSON.stringify({
        date: state.today,
        delays: state.delays,
        manualLocks: state.manualLocks,
        dispositions: state.dispositions,
        dispatchActions: state.dispatchActions,
        etrTime: state.etr.time,
        etrHeadway: state.etr.headway,
        etrPerDir: state.etr.perDir,
        notified: state.notified,
        manualStandby: state.manualStandby,
        buffer: state.buffer,
        from: state.from, to: state.to,
        timeFrom: state.timeFrom, timeTo: state.timeTo,
        direction: state.direction,
        includePass: state.includePass,
        onlyShort: state.onlyShort,
        chainFilter: state.chainFilter,
        layout: state.layout,
        mode: state.mode,
        trainNo: state.trainNo,
        trainInput: state.trainInput,
        trainDelayInput: state.trainDelayInput,
        liveMinDelay: state.liveMinDelay,
        tdxIntervalMin: state.tdx.intervalMin
      }));
    } catch (e) { /* 隱私模式等：存不進就算了 */ }
  }

  function loadTdxQuota() {
    try {
      var raw = localStorage.getItem(TDX_QUOTA_KEY);
      if (!raw) { state.tdx.quotaCount = 0; return; }
      var obj = JSON.parse(raw);
      state.tdx.quotaCount = (obj && obj.date === state.today) ? (Number(obj.count) || 0) : 0;
    } catch (e) {
      state.tdx.quotaCount = 0;
    }
  }
  function bumpTdxQuota() {
    state.tdx.quotaCount = (Number(state.tdx.quotaCount) || 0) + 1;
    try {
      localStorage.setItem(TDX_QUOTA_KEY, JSON.stringify({
        date: state.today,
        count: state.tdx.quotaCount
      }));
    } catch (e) { /* ignore */ }
  }

  // ============================================================
  // Stage 1：TDX 訪客模式即時動態同步 ＋ 雙軌鎖定 ＋ #7 外段誤點傳入預警
  // ============================================================
  function fetchTdxLiveRaw() {
    if (CFG.TDX_PROXY_ACTION) {
      return api(CFG.TDX_PROXY_ACTION, {});
    }
    return fetch(TDX_LIVE_URL, { method: 'GET' }).then(function (res) {
      if (res.status === 429 || res.status === 401 || res.status === 403) {
        var err = new Error('TDX 訪客模式今日免費次數已達上限或連線受限（HTTP ' + res.status + '），已保留既有誤點，您仍可手動調整延誤。');
        err.rateLimited = true;
        throw err;
      }
      if (!res.ok) throw new Error('TDX HTTP ' + res.status);
      return res.json();
    });
  }

  function syncTdxLive(opts) {
    if (state.tdx.loading) return state.tdx.loading;
    var o = opts || {};
    var p = Promise.all([
      fetchTdxLiveRaw(),
      loadCrewSegments().catch(function () { return null; })
    ]).then(function (pair) {
      var raw = pair[0];
      bumpTdxQuota();
      var parsed = CORE.parseTdxLiveBoard(raw);
      var merged = CORE.mergeTdxDelays({
        prevDelays: state.delays,
        manualLocks: state.manualLocks,
        prevTdxByTrain: state.tdx.byTrain,
        newTdxByTrain: parsed.byTrain
      });
      state.delays = merged.delays;
      state.tdx.byTrain = parsed.byTrain;
      state.tdx.metaByTrain = merged.metaByTrain;
      Object.keys(parsed.byTrain).forEach(function (no) {
        if (!state.manualLocks[no]) delete state.etr.metaByTrain[no];
      });
      state.tdx.srcUpdateTime = parsed.srcUpdateTime || '';
      state.tdx.lastSyncMs = Date.now();
      state.tdx.error = '';
      if (state.mode === 'train' && state.trainNo && !state.manualLocks[state.trainNo]) {
        var nextD = Number(state.delays[state.trainNo]) || 0;
        state.trainDelayInput = nextD;
        var tdEl = q('#trainDelay');
        if (tdEl) tdEl.value = String(nextD);
      }
      saveScenario();
      state.tdx.loading = false;
      renderTdxBar();
      if (!o.skipRender) {
        if (state.results) {
          computeAndRender();
        } else {
          renderInboundAlerts();
          renderWarnings();
        }
      }
      return parsed;
    }, function (err) {
      state.tdx.loading = false;
      state.tdx.error = (err && err.message) || '無法取得 TDX 即時動態';
      if (err && err.rateLimited && state.tdx.intervalMin > 0) {
        setTdxInterval(0);
      }
      renderTdxBar();
      renderWarnings();
      if (!o.silent) throw err;
      return null;
    });
    state.tdx.loading = p;
    renderTdxBar();
    return p;
  }

  function setTdxInterval(min) {
    var iv = parseInt(min, 10);
    if ([0, 1, 3, 5, 10, 15].indexOf(iv) < 0) iv = 0;
    state.tdx.intervalMin = iv;
    var sel = q('#tdxInterval');
    if (sel) sel.value = String(iv);
    scheduleTdxTimer();
    saveScenario();
    renderTdxBar();
  }

  function scheduleTdxTimer() {
    if (tdxTimer) {
      clearInterval(tdxTimer);
      tdxTimer = null;
    }
    if (state.tdx.intervalMin > 0) {
      var ms = state.tdx.intervalMin * 60000;
      tdxTimer = setInterval(function () {
        if (typeof document !== 'undefined' && document.hidden) return;
        syncTdxLive({ silent: true });
      }, ms);
    }
  }

  function fmtTdxTimeShort(isoStr) {
    var m = /(\d{2}:\d{2})(?::\d{2})?/.exec(String(isoStr || ''));
    return m ? m[1] : '';
  }

  function renderTdxBar() {
    var dot = q('#tdxDot');
    var btn = q('#btnTdxSync');
    var btnLbl = q('#tdxBtnLabel');
    var meta = q('#tdxMeta');
    if (!meta) return;
    if (btn) btn.disabled = !!state.tdx.loading;
    if (dot) {
      dot.className = 'tdx-dot' +
        (state.tdx.loading ? ' is-busy' : state.tdx.error ? ' is-warn' : state.tdx.lastSyncMs ? ' is-ok' : '');
    }
    var qText = '今日 ' + (state.tdx.quotaCount || 0) + ' 次';
    if (state.tdx.loading) {
      if (btnLbl) btnLbl.textContent = '同步中…';
      meta.textContent = '連線 TDX 中…（' + qText + '）';
    } else if (state.tdx.error) {
      if (btnLbl) btnLbl.textContent = '同步 TDX';
      meta.textContent = '同步受限（' + qText + '）';
      meta.title = state.tdx.error;
    } else if (state.tdx.lastSyncMs) {
      var srcHM = fmtTdxTimeShort(state.tdx.srcUpdateTime) || nowTaipeiHM();
      if (btnLbl) btnLbl.textContent = 'TDX ' + srcHM;
      meta.textContent = '更新 ' + srcHM + '（' + qText + '）';
      meta.title = 'TDX 資料時間：' + (state.tdx.srcUpdateTime || srcHM);
    } else {
      if (btnLbl) btnLbl.textContent = '同步 TDX';
      meta.textContent = '未同步（' + qText + '）';
      meta.title = '點擊「同步 TDX」取得全線列車即時誤點與位置（訪客模式每日約 20 次）';
    }
  }

  function setManualDelay(no, val) {
    var v = parseInt(val, 10);
    if (isNaN(v) || v < 0) v = 0;
    if (v > 600) v = 600;
    delete state.etr.metaByTrain[no];
    var hasTdxDelay = !!(state.tdx.byTrain[no] && state.tdx.byTrain[no].delay > 0);
    if (v > 0) {
      state.delays[no] = v;
      state.manualLocks[no] = true;
    } else {
      delete state.delays[no];
      if (hasTdxDelay) state.manualLocks[no] = true;
      else delete state.manualLocks[no];
    }
    var curTdx = state.tdx.byTrain[no] || null;
    if (state.manualLocks[no]) {
      state.tdx.metaByTrain[no] = {
        tdxDelay: curTdx ? curTdx.delay : null,
        stationId: curTdx ? curTdx.stationId : '',
        stationName: curTdx ? curTdx.stationName : '',
        status: curTdx ? curTdx.status : null,
        delta: (state.tdx.metaByTrain[no] && state.tdx.metaByTrain[no].delta) || 0,
        locked: true,
        source: 'manual'
      };
    } else if (!curTdx) {
      delete state.tdx.metaByTrain[no];
    }
    return v;
  }

  function unlockTrainDelay(no) {
    delete state.manualLocks[no];
    delete state.etr.metaByTrain[no];
    var cur = state.tdx.byTrain[no] || null;
    if (cur && cur.delay > 0) state.delays[no] = cur.delay;
    else delete state.delays[no];
    if (cur) {
      state.tdx.metaByTrain[no] = {
        tdxDelay: cur.delay,
        stationId: cur.stationId,
        stationName: cur.stationName,
        status: cur.status,
        delta: (state.tdx.metaByTrain[no] && state.tdx.metaByTrain[no].delta) || 0,
        locked: false,
        source: 'tdx'
      };
    } else {
      delete state.tdx.metaByTrain[no];
    }
    if (state.mode === 'train' && no === state.trainNo) {
      var d = Number(state.delays[no]) || 0;
      state.trainDelayInput = d;
      state.trainDelayTouched = false;
      var tdEl = q('#trainDelay');
      if (tdEl) tdEl.value = String(d);
    }
    saveScenario();
    recalcChain();
  }

  // #7 外車班交界／當前畫面外誤點傳入主動預警橫幅
  function renderInboundAlerts() {
    var box = q('#inboundAlertBox');
    if (!box) return;
    if (!state.crew || (!state.tdx.lastSyncMs && !Object.keys(state.delays).length)) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    var visible = {};
    if (state.results) {
      if (state.results.mode === 'live') {
        // 即時異常模式已完整列出全線異常，不重複顯示頂部外段橫幅
        box.hidden = true;
        box.innerHTML = '';
        return;
      }
      if (state.results.mode === 'train' && state.results.trainNo) {
        visible[state.results.trainNo] = true;
      } else if (state.results.trains) {
        state.results.trains.forEach(function (item) { visible[item.train.no] = true; });
      }
    }
    var scan = CORE.scanExternalInboundRisks({
      crew: state.crew,
      delays: state.delays,
      tdxByTrain: state.tdx.byTrain,
      threshold: state.buffer,
      nowMin: null,
      visibleTrains: visible,
      dayStartMs: todayStartMs()
    });
    var ext = scan.external;
    if (!ext.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    var missedExt = ext.filter(function (x) { return x.status === 'missed'; }).length;
    box.className = 'inbound-alert' + (missedExt > 0 ? ' has-missed' : '');
    var itemsHtml = '';
    if (!state.tdx.inboundCollapsed) {
      itemsHtml = '<ul class="inbound-list">' + ext.slice(0, 6).map(function (a) {
        var sevBadge = a.status === 'missed'
          ? '<span class="tag-red">趕不上</span>'
          : '<span class="tag-amber">緩衝 ' + a.buffer + ' 分</span>';
        var loc = a.tdxStation ? '・📍' + esc(a.tdxStation) : '';
        var curRole = a.isDeadhead ? '[便乘]' : '';
        var nextRole = a.nextIsDeadhead ? '[便乘]' : '[值乘]';
        var diffTxt = a.buffer < 0 ? '晚 ' + Math.abs(a.buffer) + ' 分' : '僅餘 ' + a.buffer + ' 分';
        return '<li class="inbound-item">' +
          '<span>' + sevBadge + ' <b>' + esc(a.trainNo + curRole) + '</b>（+' + a.delay + '分' + loc + '）' +
            ' → <b>' + esc(a.name + '（' + a.group + '）') + '</b> ' + esc(a.section) +
            ' 到 ' + esc(fmtMin(a.arrNew)) + '，接 <b>' + esc(a.nextTrainNo + nextRole) + '</b>（' +
            esc(fmtMin(a.nextSeg.dep)) + '開）' + esc(diffTxt) + '</span>' +
          '<button type="button" class="inbound-jump" data-inbound-train="' + esc(a.trainNo) + '">查看 ' + esc(a.trainNo) + ' 次</button>' +
          '</li>';
      }).join('') +
      (ext.length > 6 ? '<li class="inbound-item"><span class="muted">…另有 ' + (ext.length - 6) + ' 筆外段誤點銜接風險，可切至「即時異常」檢視全部。</span></li>' : '') +
      '</ul>';
    }
    box.innerHTML = '<div class="inbound-head">' +
      '<div class="inbound-title">📡 外段／畫面外誤點傳入預警：<b>' + ext.length + '</b> 筆待接乘務面臨失接' +
      (missedExt > 0 ? '（趕不上 ' + missedExt + ' 筆）' : '') + '</div>' +
      '<div class="inbound-actions">' +
        '<button type="button" class="btn small" id="btnInboundToLive">切至即時異常全覽</button>' +
        '<button type="button" class="btn small ghost" id="btnInboundToggle">' + (state.tdx.inboundCollapsed ? '展開明細' : '收合') + '</button>' +
      '</div></div>' + itemsHtml;
    box.hidden = false;

    var btnLive = q('#btnInboundToLive', box);
    if (btnLive) {
      btnLive.addEventListener('click', function () {
        var r = q('input[name="queryMode"][value="live"]');
        if (r) {
          r.checked = true;
          state.mode = 'live';
          applyModeToForm();
          runQuery();
        }
      });
    }
    var btnTog = q('#btnInboundToggle', box);
    if (btnTog) {
      btnTog.addEventListener('click', function () {
        state.tdx.inboundCollapsed = !state.tdx.inboundCollapsed;
        renderInboundAlerts();
      });
    }
    qa('[data-inbound-train]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var no = this.getAttribute('data-inbound-train');
        var r = q('input[name="queryMode"][value="train"]');
        if (r) r.checked = true;
        state.mode = 'train';
        state.trainInput = no;
        state.trainNo = no;
        var d = Number(state.delays[no]) || 0;
        state.trainDelayInput = d;
        state.trainDelayTouched = false;
        q('#trainNo').value = no;
        q('#trainDelay').value = String(d);
        applyModeToForm();
        runQuery();
      });
    });
  }

  // ============================================================
  // 當日＋隔日車長班表（保留報到／中場非值乘／收班／過夜＋自動待機名單＋sessionStorage 軟快取）
  // ============================================================
  function nextDayIso(iso) {
    var d = new Date(iso + 'T12:00:00+08:00');
    if (isNaN(d.getTime())) return iso;
    d.setUTCDate(d.getUTCDate() + 1);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(d);
  }
  function readCrewSessionCache(dateIso) {
    if (API_URL === 'mock://local') return null;
    try {
      var raw = sessionStorage.getItem(CREW_CACHE_KEY);
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (!entry || entry.date !== dateIso || !entry.crew) return null;
      if (Date.now() - (Number(entry.savedAt) || 0) > CREW_CACHE_TTL_MS) return null;
      if (!entry.crew.fullDayByStaff || !Array.isArray(entry.crew.rests)) return null;
      return entry.crew;
    } catch (e) { return null; }
  }
  function writeCrewSessionCache(crew) {
    if (API_URL === 'mock://local' || !crew) return;
    try {
      sessionStorage.setItem(CREW_CACHE_KEY, JSON.stringify({
        date: crew.date,
        savedAt: Date.now(),
        crew: crew
      }));
    } catch (e) { /* 容量滿或無痕模式略過 */ }
  }

  function loadCrewSegments(onProgress, forceReload) {
    if (!forceReload && state.crew && state.crew.date === state.today) return Promise.resolve(state.crew);
    if (!forceReload && !state.crewLoading) {
      var cached = readCrewSessionCache(state.today);
      if (cached) {
        state.crew = cached;
        return Promise.resolve(cached);
      }
    }
    if (state.crewLoading && !forceReload) return state.crewLoading;
    state.crewLoading = (function () {
      var segments = [];
      var rests = [];
      var fullDayByStaff = {};
      var tomorrowByStaff = {};
      var labels = {};
      var staffCatalog = [];
      var dateUsed = state.today;
      return api('bootstrap', {}).then(function (boot) {
        if (boot && boot.today) dateUsed = boot.today;
        var staffList = (boot.staff || []).slice();
        staffCatalog = staffList.filter(function (s) {
          return s && s.name && !CORE.isExcludedDispatchGroup(s.group);
        });
        var names = staffList.map(function (s) { return s.name; });
        if (state.today !== dateUsed) {
          state.today = dateUsed;
          renderDateLine();
        }
        var tomorrowUsed = nextDayIso(dateUsed);
        // 併行拉取今日 allSchedules 擷取自動「待機」人員（失敗不影響主流程）
        var allSchedPromise = api('allSchedules', { date: dateUsed }).then(function (res) {
          return (res && Array.isArray(res.schedules)) ? res.schedules : [];
        }).catch(function () { return []; });

        // 分批（每批 10 人），並行度 4；同一請求帶 [today, tomorrow] 取得隔日首班
        var batches = [];
        for (var i = 0; i < names.length; i += STAFF_BATCH) {
          batches.push(names.slice(i, i + STAFF_BATCH));
        }
        var done = 0;
        var errors = [];
        function runBatch(batch) {
          return api('staffSchedule', {
            names: batch, mode: 'detail', dates: [dateUsed, tomorrowUsed]
          }).then(function (res) {
            (res.days || []).forEach(function (day) {
              var isToday = (!day.date || day.date === dateUsed);
              (day.staffs || []).forEach(function (view) {
                var staff = view.staff || {};
                var key = (staff.group || '') + '\u0000' + (staff.name || '');
                if (!isToday) {
                  if (staff.name && !tomorrowByStaff[key]) {
                    tomorrowByStaff[key] = {
                      date: day.date || tomorrowUsed,
                      label: view.label || view.workName || '',
                      kind: view.kind || '',
                      segments: (view.segments || []).slice()
                    };
                  }
                  return;
                }
                if (staff.name) {
                  labels[key] = view.label || view.workName || '';
                  fullDayByStaff[key] = {
                    name: staff.name,
                    group: staff.group || '',
                    label: view.label || view.workName || '',
                    kind: view.kind || '',
                    summary: view.summary || '',
                    segments: (view.segments || []).slice()
                  };
                }
                (view.segments || []).forEach(function (seg) {
                  if (seg.kind === 'rest' && staff.name) {
                    rests.push({
                      name: staff.name || '',
                      group: staff.group || '',
                      label: view.label || view.workName || '',
                      station: String(seg.station || seg.subtitle || ''),
                      startMs: seg.startMs,
                      endMs: seg.endMs,
                      note: String(seg.note || '')
                    });
                    return;
                  }
                  if (seg.kind !== 'train') return;
                  segments.push({
                    name: staff.name || '',
                    group: staff.group || '',
                    title: String(seg.title || ''),
                    station: String(seg.station || ''),
                    toStation: String(seg.toStation || ''),
                    startMs: seg.startMs,
                    endMs: seg.endMs
                  });
                });
              });
            });
          }).catch(function (e) {
            errors.push(batch.join('、') + '：' + e.message);
          }).then(function () {
            done++;
            if (onProgress) onProgress(done, batches.length, errors);
          });
        }
        // 簡單 promise pool
        var cursor = 0;
        function worker() {
          if (cursor >= batches.length) return Promise.resolve();
          var b = batches[cursor++];
          return runBatch(b).then(worker);
        }
        var pool = [];
        for (var w = 0; w < STAFF_CONCURRENCY; w++) pool.push(worker());
        return Promise.all([Promise.all(pool), allSchedPromise]).then(function (pair) {
          var allSchedules = pair[1] || [];
          if (errors.length && !segments.length) {
            throw new Error('staffSchedule 全部批次失敗：' + errors[0]);
          }
          segments.sort(function (a, b) { return a.startMs - b.startMs || a.endMs - b.endMs; });
          var byTrain = {};
          var byStaff = {};
          segments.forEach(function (seg) {
            var no = CORE.normalizeTrainNo(seg.title);
            (byTrain[no] = byTrain[no] || []).push(seg);
            var key = seg.group + '\u0000' + seg.name;
            (byStaff[key] = byStaff[key] || []).push(seg);
          });
          var autoStandby = CORE.extractAutoStandby(allSchedules);
          state.crew = {
            date: dateUsed,
            tomorrowDate: tomorrowUsed,
            segments: segments,
            byTrain: byTrain,
            byStaff: byStaff,
            fullDayByStaff: fullDayByStaff,
            tomorrowByStaff: tomorrowByStaff,
            rests: rests,
            autoStandby: autoStandby,
            staffCatalog: staffCatalog,
            labels: labels,
            batchErrors: errors
          };
          writeCrewSessionCache(state.crew);
          return state.crew;
        });
      }).then(function (crew) {
        state.crewLoading = false;
        return crew;
      }, function (e) {
        state.crewLoading = false;
        throw e;
      });
    }());
    return state.crewLoading;
  }

  // ============================================================
  // L1：列車在 [fromId, toId] 區間的進入／離開（轉接 core）
  // ============================================================
  function traverseSection(train) {
    return CORE.traverseSection(train, state.from, state.to, state.index.posById, stopName);
  }

  // ============================================================
  // 查詢主流程（bootstrap／staffSchedule 載入後全在本地計算）
  // ============================================================
  // 24 小時制時間欄位正規化（合法時同步回寫 HH:MM，錯誤時保留原文供防呆提示）
  function syncTimeField(sel, allow2400) {
    var el = q(sel);
    if (!el) return '';
    var raw = el.value;
    var norm = CORE.normalizeTime24(raw, allow2400);
    if (norm === '') {
      el.value = '';
      el.classList.remove('input-invalid');
      return '';
    }
    if (norm != null) {
      el.value = norm;
      el.classList.remove('input-invalid');
      return norm;
    }
    el.classList.add('input-invalid');
    return String(raw || '').trim();
  }

  function readForm() {
    state.mode = q('input[name="queryMode"]:checked').value;
    var buf = parseInt(q('#bufferMin').value, 10);
    state.buffer = (isNaN(buf) || buf < 0) ? 0 : (buf > 120 ? 120 : buf);
    if (state.mode === 'live') {
      var lm = parseInt(q('#liveMinDelay').value, 10);
      state.liveMinDelay = (isNaN(lm) || lm < 1) ? 1 : (lm > 120 ? 120 : lm);
      q('#liveMinDelay').value = String(state.liveMinDelay);
      return;
    }
    if (state.mode === 'train') {
      state.trainInput = q('#trainNo').value;
      var td = parseInt(q('#trainDelay').value, 10);
      state.trainDelayInput = (isNaN(td) || td < 0) ? 0 : (td > 600 ? 600 : td);
      return;
    }
    state.from = comboFrom ? comboFrom.resolveTyped() : q('#fromStationId').value;
    state.to = comboTo ? comboTo.resolveTyped() : q('#toStationId').value;
    state.timeFrom = syncTimeField('#timeFrom', false);
    state.timeTo = syncTimeField('#timeTo', true);
    state.direction = q('#direction').value;
  }

  function validateForm() {
    var problems = [];
    var elFrom = q('#timeFrom'), elTo = q('#timeTo');
    if (elFrom) elFrom.classList.remove('input-invalid');
    if (elTo) elTo.classList.remove('input-invalid');
    if (!state.tt) problems.push('時刻表未載入');
    if (state.mode === 'live') return problems;
    if (state.mode === 'train') {
      if (!state.trainInput || !state.trainInput.trim()) problems.push('請輸入車次');
      return problems;
    }
    if (!state.from || !state.to) problems.push('請選擇起站與迄站');
    if (state.from && state.from === state.to) problems.push('起站與迄站不能相同');

    var nFrom = CORE.normalizeTime24(state.timeFrom, false);
    var nTo = CORE.normalizeTime24(state.timeTo, true);
    var t1 = null, t2 = null;
    if (!state.timeFrom) {
      problems.push('請輸入時段起（24 小時制，例 14:00）');
      if (elFrom) elFrom.classList.add('input-invalid');
    } else if (nFrom == null) {
      problems.push('時段起格式錯誤，請輸入 24 小時制 HH:MM（00:00～23:59）');
      if (elFrom) elFrom.classList.add('input-invalid');
    } else {
      t1 = parseHM(nFrom);
    }
    if (!state.timeTo) {
      problems.push('請輸入時段迄（24 小時制，例 16:00）');
      if (elTo) elTo.classList.add('input-invalid');
    } else if (nTo == null) {
      problems.push('時段迄格式錯誤，請輸入 24 小時制 HH:MM（00:00～23:59 或 24:00）');
      if (elTo) elTo.classList.add('input-invalid');
    } else {
      t2 = parseHM(nTo);
    }
    if (t1 != null && t2 != null && t1 >= t2) {
      problems.push('時段起必須早於時段迄');
      if (elFrom) elFrom.classList.add('input-invalid');
      if (elTo) elTo.classList.add('input-invalid');
    }
    return problems;
  }

  // 指定車次：把輸入解析成今日班表的車次 key；查無／ambiguous 回 error
  function resolveTrainForQuery() {
    var keys = Object.keys(state.crew.byTrain);
    var r = CORE.resolveTrainNo(state.trainInput, keys);
    if (r.rule === 'empty') return { error: '請輸入車次。' };
    if (r.rule === 'ambiguous') {
      return { error: '今日有多個相近車次：' + r.candidates.join('、') + '，請輸入完整車次。' };
    }
    if (r.rule === 'notfound') {
      var inTt = state.tt && state.tt.trains.some(function (t) { return t.no === r.query; });
      if (inTt) return { error: '車次 ' + r.query + ' 今日沒有車長值乘或便乘。' };
      return { error: '今日班表查無車次 ' + r.query + '。' };
    }
    var note = '';
    if (r.rule === 'suffix') note = '已自動對到車次 ' + r.key + '（輸入 ' + r.query + '）。';
    return { no: r.key, note: note };
  }

  function populateTrainDatalist() {
    var el = q('#trainNoList');
    if (!el || !state.crew) return;
    el.innerHTML = Object.keys(state.crew.byTrain).sort().map(function (no) {
      return '<option value="' + esc(no) + '"></option>';
    }).join('');
  }

  function runQuery() {
    readForm();
    saveScenario();
    var problems = validateForm();
    if (problems.length) {
      setWarn(['查詢條件有誤：' + problems.join('；')], false);
      var bad = q('.input-invalid');
      if (bad && bad.focus) bad.focus();
      return;
    }
    setWarn([]);
    q('#btnQuery').disabled = true;
    setStatus('載入當日班表中…');
    loadCrewSegments(function (done, total) {
      setStatus('載入當日班表中… ' + done + '/' + total + ' 批');
    }).then(function () {
      setStatus('');
      if (state.mode === 'live' && !state.tdx.lastSyncMs && !Object.keys(state.delays).length) {
        setStatus('連線 TDX 取得即時動態中…');
        return syncTdxLive({ silent: true, skipRender: true }).then(function () {
          setStatus('');
          computeAndRender();
          setFormCollapsed(true);
        });
      }
      if (state.mode === 'train') {
        var r = resolveTrainForQuery();
        if (r.error) { setWarn([r.error], false); return; }
        state.trainNo = r.no;
        state.trainMatchNote = r.note || '';
        if (!state.trainDelayTouched && state.trainDelayInput === 0 && (Number(state.delays[r.no]) || 0) > 0) {
          state.trainDelayInput = Number(state.delays[r.no]) || 0;
          q('#trainDelay').value = String(state.trainDelayInput);
        } else if (state.trainDelayTouched) {
          setManualDelay(r.no, state.trainDelayInput);
        } else {
          if (state.trainDelayInput > 0) state.delays[r.no] = state.trainDelayInput;
          else if (!state.tdx.byTrain[r.no] || !state.tdx.byTrain[r.no].delay) delete state.delays[r.no];
        }
        saveScenario();
      }
      computeAndRender();
      setFormCollapsed(true);
    }).catch(function (e) {
      setStatus('');
      setWarn(['無法取得當日班表：' + e.message], true);
    }).then(function () {
      q('#btnQuery').disabled = false;
    });
  }

  function computeAndRender() {
    state.results = state.mode === 'train'
      ? computeTrainResults()
      : (state.mode === 'live' ? computeLiveResults() : computeResults());
    recomputeLedger();
    renderFormSummary();
    renderTrains();
    renderChains();
    renderStats();
    renderInboundAlerts();
    renderWarnings();
  }

  // 時刻表查詢優先序：定期時刻表（timetable.json，已含 build-time 補列）＞ 即時 Schedule_S 班表合成
  function resolveTrainTimetable(no, trainByNo) {
    if (trainByNo && trainByNo[no]) return trainByNo[no];
    if (!state.crew || !state.crew.byTrain[no] || !state.index) return null;
    return CORE.buildTrainFromSegments(no, state.crew.byTrain[no], state.index, todayStartMs());
  }

  function buildTrainsByNoMap() {
    var map = {};
    if (state.tt && state.tt.trains) {
      state.tt.trains.forEach(function (t) { if (!map[t.no]) map[t.no] = t; });
    }
    if (state.crew && state.crew.byTrain) {
      Object.keys(state.crew.byTrain).forEach(function (no) {
        if (!map[no]) {
          var built = resolveTrainTimetable(no, map);
          if (built) map[no] = built;
        }
      });
    }
    return map;
  }

  // ------------------------------------------------------------
  // 計算：L1 篩選 → L2 對人 → L3 影響鏈（§5）
  // ------------------------------------------------------------
  function computeResults() {
    var tt = state.tt;
    var crew = state.crew;
    var t1 = parseHM(state.timeFrom);
    var t2 = parseHM(state.timeTo);
    var warnings = [];
    var noTimetable = {};    // 定期時刻表與 Schedule_S 皆無法建立站序（§13：不列入，提示）
    var trainsOut = [];

    if (!crew) return { trains: [], chains: [], warnings: warnings, noTimetable: [], stats: { trains: 0, crew: 0, short: 0 } };

    var trainByNo = {};
    tt.trains.forEach(function (t) { if (!trainByNo[t.no]) trainByNo[t.no] = t; });

    // 母體：當日班表出現的車次（正規化後；§2 只算當日 Schedule_S 有值乘／便乘的車次）
    var nosToday = {};
    var resolvedByNo = {};
    Object.keys(crew.byTrain).forEach(function (no) {
      nosToday[no] = true;
      resolvedByNo[no] = resolveTrainTimetable(no, trainByNo);
    });

    Object.keys(nosToday).forEach(function (no) {
      var train = resolvedByNo[no];
      if (!train) return;   // 連 Schedule_S 站碼都無法對應 → 不列入（noTimetable 提示）
      var tv = traverseSection(train);
      if (!tv) return;      // 不經過該區間
      // 方向篩選（§12）：forward＝順向（北上）、reverse＝逆向（南下）
      if (state.direction === 'reverse' && !tv.south) return;
      if (state.direction === 'forward' && tv.south) return;
      // 時段重疊：進入 < 時段迄 && 離開 > 時段起（§5 Step 2.4；恆包含通過未停靠列車）
      if (!(tv.enter < t2 && tv.exit > t1)) return;

      // L2：車長（區分值乘與便乘；值乘排前、便乘排後）
      var riders = [];
      (crew.byTrain[no] || []).forEach(function (seg) {
        var st = CORE.classifyRider(seg, tv, state.index, state.from, state.to);
        riders.push({
          seg: seg,
          isDeadhead: CORE.isDeadheadTrain(seg.title),
          affected: st.affected,
          delayOn: st.delayOn,
          unknownStation: !!st.unknownStation
        });
      });
      riders.sort(function (a, b) {
        return (a.isDeadhead === b.isDeadhead ? 0 : (a.isDeadhead ? 1 : -1)) ||
          (a.seg.startMs - b.seg.startMs);
      });

      // 2026/11/27 使用者定案：全車沒有任何受影響車長（且無需人工確認）→ 整列不列，
      // 不再顯示「（無）」。例：554 的車長只便乘潮州→屏東，彰化–嘉義與他無關且無後續值乘。
      var anyAffected = riders.some(function (r) { return r.affected || r.unknownStation; });
      if (!anyAffected) return;

      // §6.4 時間不一致警告：只對列出的車次檢查
      riders.forEach(function (r) { checkTimeMismatch(train, r.seg, warnings); });

      // 狀態（§6.5、§7.5）：推估＋時段邊界切進區間 → 可能受影響
      var status = 'normal';
      if (!tv.enterStop || !tv.exitStop) {
        status = 'pass';
        var b1 = t1 > tv.enter && t1 < tv.exit;
        var b2 = t2 > tv.enter && t2 < tv.exit;
        if (b1 || b2) status = 'possible';
      }
      trainsOut.push({
        train: train, tv: tv, riders: riders, status: status,
        delay: Number(state.delays[no]) || 0,
        disposition: state.dispositions[no] || null,
        turnbackSource: CORE.findTurnbackSource(no, state.dispositions)
      });
    });

    // 無時刻表車次（定期表與 Schedule_S 皆無法建立有效站序時才提示）
    Object.keys(crew.byTrain).forEach(function (no) {
      if (resolvedByNo[no]) return;
      (crew.byTrain[no] || []).forEach(function (seg) {
        var title = String(seg.title || '').trim() || no;
        noTimetable[title] = true;
      });
    });

    trainsOut.sort(function (a, b) { return a.tv.enter - b.tv.enter || a.train.no.localeCompare(b.train.no); });

    // L3：影響鏈（§5 Step 4 ＋ Stage 3 處置與滯留站人車異地）＋掛回各 rider 供車次表即時顯示連動警訊
    // 2026/12/01：車長為當日最後一班（無下一班）時，左側車次表仍保留並標註「無下一班」，影響鏈不列出
    var trainsByNoMap = buildTrainsByNoMap();
    var chains = [];
    var crewAffected = {};
    var missedCount = 0;
    var locMismatchCount = 0;
    var shortOnlyCount = 0;
    var manualCount = 0;
    trainsOut.forEach(function (item) {
      var worst = 'ok';
      item.riders.forEach(function (rider) {
        if (!rider.affected) return;
        crewAffected[rider.seg.group + '\u0000' + rider.seg.name] = true;
        var ch = buildChain(item, rider, trainsByNoMap);
        rider.chain = ch;
        rider.evalResult = ch.evalResult || null;
        if (!ch.next || ch.next.kind === 'lasttrain') return;
        chains.push(ch);
        if (ch.next.status === 'missed') worst = 'missed';
        else if (ch.next.status === 'short' && worst !== 'missed') worst = 'short';
      });
      item.worstStatus = worst;
    });
    // 風險置頂排序：趕不上／人車異地（值乘優先）→ 緩衝不足 → 需人工確認 → 正常 → 最後一班；同級依緩衝最緊／時間／姓名
    chains.sort(function (a, b) {
      var sa = CORE.chainSeverity(a), sb = CORE.chainSeverity(b);
      if (sa !== sb) return sa - sb;
      if (a.next && b.next && a.next.buffer != null && b.next.buffer != null && a.next.buffer !== b.next.buffer) {
        return a.next.buffer - b.next.buffer;
      }
      return a.enter - b.enter ||
        a.name.localeCompare(b.name, 'zh-Hant') ||
        a.group.localeCompare(b.group);
    });
    chains.forEach(function (c) {
      if (!c.next) return;
      if (c.next.status === 'missed') {
        missedCount++;
        if (c.next.kind === 'locmismatch') locMismatchCount++;
      } else if (c.next.status === 'short') shortOnlyCount++;
      else if (c.next.status === 'manual') manualCount++;
    });

    return {
      trains: trainsOut,
      chains: chains,
      warnings: warnings,
      noTimetable: Object.keys(noTimetable).sort(),
      stats: {
        trains: trainsOut.length,
        crew: Object.keys(crewAffected).length,
        short: missedCount + shortOnlyCount,
        missed: missedCount,
        locMismatch: locMismatchCount,
        shortOnly: shortOnlyCount,
        manual: manualCount
      }
    };
  }

  // 指定車次：整趟車次的乘務區段（值乘區段＋便乘人員）與每位車長的下一個班（完整影響鏈）
  // 支援 Stage 3 單車處置（全停／截短／折返／南北分拆特開：分拆特開側獨立以準點 +0 計算，不誤判趕不上）
  function computeTrainResults() {
    var crew = state.crew;
    var no = state.trainNo;
    var warnings = [];
    var trainsByNoMap = buildTrainsByNoMap();
    var ttTrain = trainsByNoMap[no] || null;
    var ordered = CORE.orderLegs((crew.byTrain[no] || []).slice());
    var dutyCount = ordered.filter(function (o) { return !o.isDeadhead; }).length;
    var deadheadCount = ordered.length - dutyCount;
    var delay = Number(state.delays[no]) || 0;
    var legs = [], chains = [], crewSeen = {};
    var missedCount = 0, locMismatchCount = 0, shortOnlyCount = 0, manualCount = 0;
    ordered.forEach(function (item, i) {
      var seg = item.seg;
      var list = crew.byStaff[seg.group + '\u0000' + seg.name] || [];
      var idx = list.indexOf(seg);
      var nextRaw = idx >= 0 ? list[idx + 1] : null;
      var segMin = segToMin(seg);
      var ev = CORE.evaluateRiderDisposition({
        seg: segMin,
        trainNo: no,
        train: ttTrain,
        delay: delay,
        dispositions: state.dispositions,
        delays: state.delays,
        trainsByNo: trainsByNoMap,
        index: state.index,
        manualLocks: state.manualLocks
      });
      var core = CORE.buildChain({
        seg: segMin, trainNo: no, delay: delay, delayOn: 'alighting',
        next: nextRaw ? segToMin(nextRaw) : null,
        delays: state.delays, threshold: state.buffer,
        evalResult: ev,
        dispositions: state.dispositions,
        trainsByNo: trainsByNoMap,
        index: state.index,
        manualLocks: state.manualLocks
      });
      var label = crew.labels[seg.group + '\u0000' + seg.name] || '';
      var handoverBefore = (!item.isDeadhead && item.dutyIndex > 0) ? ordered[i - 1].handover : null;
      var chain = {
        name: seg.name, group: seg.group, label: label,
        trainNo: no, rawTitle: seg.title, isDeadhead: !!item.isDeadhead,
        dutyIndex: item.dutyIndex, dutyCount: dutyCount,
        delay: delay,
        effectiveDelay: ev.effectiveDelay,
        dispositionType: ev.dispositionType,
        entityLabel: ev.entityLabel,
        exempted: ev.exempted,
        truncated: ev.truncated,
        actualStation: ev.actualStation,
        operatedSection: ev.operatedSection,
        stranded: ev.stranded,
        turnbackHint: ev.turnbackHint,
        evalResult: ev,
        section: seg.station + '→' + seg.toStation,
        station: seg.station, toStation: seg.toStation,
        dep: core.dep, arr: core.arr, delayOn: 'alighting',
        arrNew: core.arrNew, nextSeg: core.nextSeg || null, next: core.next,
        enter: core.dep, legIndex: i, handoverBefore: handoverBefore
      };
      if (chain.next && chain.next.kind !== 'lasttrain') {
        chains.push(chain);
      }
      legs.push({
        seg: seg, train: ttTrain, south: legSouth(seg, ttTrain),
        delay: ev.effectiveDelay, baseDelay: delay, evalResult: ev, label: label,
        isDeadhead: !!item.isDeadhead, dutyIndex: item.dutyIndex, dutyCount: dutyCount,
        handover: item.handover, handoverBefore: handoverBefore, chain: chain
      });
      crewSeen[seg.group + '\u0000' + seg.name] = true;
      if (chain.next) {
        if (chain.next.status === 'missed') {
          missedCount++;
          if (chain.next.kind === 'locmismatch') locMismatchCount++;
        } else if (chain.next.status === 'short') shortOnlyCount++;
        else if (chain.next.status === 'manual') manualCount++;
      }
      if (ttTrain) checkTimeMismatch(ttTrain, seg, warnings);
    });
    return {
      mode: 'train', trainNo: no, train: ttTrain, legs: legs, chains: chains,
      dutyCount: dutyCount, deadheadCount: deadheadCount,
      disposition: state.dispositions[no] || null,
      turnbackSource: CORE.findTurnbackSource(no, state.dispositions),
      warnings: warnings,
      noTimetable: ttTrain ? [] : [no],
      matchNote: state.trainMatchNote || '',
      stats: {
        trains: legs.length,
        crew: Object.keys(crewSeen).length,
        short: missedCount + shortOnlyCount,
        missed: missedCount,
        locMismatch: locMismatchCount,
        shortOnly: shortOnlyCount,
        manual: manualCount
      }
    };
  }

  // 全線即時異常模式：免填起訖站與時段，自動列出目前有誤點（TDX 或手動鎖定）或已設處置且本段有車長在車上的所有列車
  function computeLiveResults() {
    var crew = state.crew;
    var minDelay = Number(state.liveMinDelay) || 1;
    var warnings = [];
    if (!crew) {
      return { mode: 'live', trains: [], chains: [], warnings: [], noTimetable: [], stats: { trains: 0, crew: 0, short: 0, missed: 0, locMismatch: 0, shortOnly: 0, manual: 0 } };
    }
    var trainsByNoMap = buildTrainsByNoMap();
    var trainsOut = [];

    Object.keys(crew.byTrain).forEach(function (no) {
      var delay = Number(state.delays[no]) || 0;
      var disp = state.dispositions[no] || null;
      var tbSrc = CORE.findTurnbackSource(no, state.dispositions);
      var hasDisp = !!(disp && disp.type && disp.type !== 'delay') || !!tbSrc;
      if (delay < minDelay && !hasDisp) return;
      var train = trainsByNoMap[no] || null;
      var segList = (crew.byTrain[no] || []).slice();
      if (!segList.length) return;
      var riders = segList.map(function (seg) {
        return {
          seg: seg,
          isDeadhead: CORE.isDeadheadTrain(seg.title),
          affected: true,
          delayOn: 'alighting',
          unknownStation: false
        };
      });
      riders.sort(function (a, b) {
        return (a.isDeadhead === b.isDeadhead ? 0 : (a.isDeadhead ? 1 : -1)) ||
          (a.seg.startMs - b.seg.startMs);
      });
      var minDep = minOfDay(riders[0].seg.startMs);
      var maxArr = minOfDay(riders[0].seg.endMs);
      riders.forEach(function (r) {
        var d = minOfDay(r.seg.startMs), a = minOfDay(r.seg.endMs);
        if (d < minDep) minDep = d;
        if (a > maxArr) maxArr = a;
      });
      var southVal = legSouth(riders[0].seg, train);
      if (!train) {
        train = {
          no: no,
          type: CORE.inferScheduleSTrainType(no) || '',
          source: 'schedule_s',
          extraTrain: false,
          stops: []
        };
      }
      trainsOut.push({
        train: train,
        tv: {
          enter: minDep,
          exit: maxArr,
          enterStop: true,
          exitStop: true,
          south: !!southVal,
          approx: {}
        },
        liveRun: train.stops && train.stops.length >= 2
          ? stopName(train.stops[0][0]) + '→' + stopName(train.stops[train.stops.length - 1][0])
          : (riders[0].seg.station + '→' + riders[riders.length - 1].seg.toStation),
        riders: riders,
        status: 'normal',
        delay: delay,
        disposition: disp,
        turnbackSource: tbSrc
      });
    });

    var chains = [];
    var crewAffected = {};
    var missedCount = 0, locMismatchCount = 0, shortOnlyCount = 0, manualCount = 0;

    trainsOut.forEach(function (item) {
      var worst = 'ok';
      item.riders.forEach(function (rider) {
        crewAffected[rider.seg.group + '\u0000' + rider.seg.name] = true;
        var ch = buildChain(item, rider, trainsByNoMap);
        rider.chain = ch;
        rider.evalResult = ch.evalResult || null;
        if (!ch.next || ch.next.kind === 'lasttrain') return;
        chains.push(ch);
        if (ch.next.status === 'missed') worst = 'missed';
        else if (ch.next.status === 'short' && worst !== 'missed') worst = 'short';
      });
      item.worstStatus = worst;
    });

    trainsOut.sort(function (a, b) {
      var rank = function (w) { return w === 'missed' ? 0 : (w === 'short' ? 1 : 2); };
      return rank(a.worstStatus) - rank(b.worstStatus) ||
        b.delay - a.delay ||
        a.tv.enter - b.tv.enter ||
        a.train.no.localeCompare(b.train.no);
    });

    chains.sort(function (a, b) {
      var sa = CORE.chainSeverity(a), sb = CORE.chainSeverity(b);
      if (sa !== sb) return sa - sb;
      if (a.next && b.next && a.next.buffer != null && b.next.buffer != null && a.next.buffer !== b.next.buffer) {
        return a.next.buffer - b.next.buffer;
      }
      return a.enter - b.enter || a.name.localeCompare(b.name, 'zh-Hant');
    });

    chains.forEach(function (c) {
      if (!c.next) return;
      if (c.next.status === 'missed') {
        missedCount++;
        if (c.next.kind === 'locmismatch') locMismatchCount++;
      } else if (c.next.status === 'short') shortOnlyCount++;
      else if (c.next.status === 'manual') manualCount++;
    });

    return {
      mode: 'live',
      trains: trainsOut,
      chains: chains,
      warnings: warnings,
      noTimetable: [],
      stats: {
        trains: trainsOut.length,
        crew: Object.keys(crewAffected).length,
        short: missedCount + shortOnlyCount,
        missed: missedCount,
        locMismatch: locMismatchCount,
        shortOnly: shortOnlyCount,
        manual: manualCount
      }
    };
  }

  // §6.4：時刻表與班表時間不一致 → 警告（接駁以班表時間為基準）
  function checkTimeMismatch(train, seg, warnings) {
    var idUp = state.index.nameToId[normStn(seg.station)];
    var idDown = state.index.nameToId[normStn(seg.toStation)];
    var iUp = -1, iDown = -1;
    train.stops.forEach(function (s, i) {
      if (s[0] === idUp && iUp < 0) iUp = i;
      if (s[0] === idDown && iDown < 0) iDown = i;
    });
    if (iUp < 0 || iDown < 0 || iDown <= iUp) {
      warnings.push('車次 ' + train.no + '：' + seg.name + '（' + seg.group + '）的 ' +
        seg.station + '→' + seg.toStation + ' 對不上時刻表停靠序，請人工確認。');
      return;
    }
    var ttDep = train.stops[iUp][2];
    var ttArr = train.stops[iDown][1];
    var segDep = minOfDay(seg.startMs);
    var segArr = minOfDay(seg.endMs);
    if (Math.abs(ttDep - segDep) > TIME_TOLERANCE || Math.abs(ttArr - segArr) > TIME_TOLERANCE) {
      warnings.push('車次 ' + train.no + ' ' + seg.name + '（' + seg.group + '）：班表 ' +
        fmtMin(segDep) + '-' + fmtMin(segArr) + ' vs 時刻表 ' + fmtMin(ttDep) + '-' + fmtMin(ttArr) +
        '，不一致——接駁以班表時間為基準。');
    }
  }

  // segment（ms）→ 營運日分鐘數（core.buildChain 用）
  function segToMin(s) {
    return {
      title: s.title, station: s.station, toStation: s.toStation,
      dep: minOfDay(s.startMs), arr: minOfDay(s.endMs)
    };
  }

  // 指定車次：值乘區段方向用「該段」上下車站序判定（2026/11/27），
  // 並支援跨北端八堵↔暖暖東幹線展開（270 嘉義→花蓮＝順向）；站名對不到 → null（顯示 —）
  function legSouth(seg, ttTrain) {
    var idA = state.index.nameToId[normStn(seg.station)];
    var idB = state.index.nameToId[normStn(seg.toStation)];
    return CORE.segmentSouth(idA, idB, state.index.posById, ttTrain);
  }

  // L3：單一受影響車長的影響鏈（組裝轉接 core.buildChain；§5 Step 4、§13 邊界 ＋ Stage 3 處置與人車異地）
  function buildChain(item, rider, trainsByNoMap) {
    var seg = rider.seg;
    var no = item.train.no;
    var crew = state.crew;
    var list = crew.byStaff[seg.group + '\u0000' + seg.name] || [];
    var idx = list.indexOf(seg);
    var nextRaw = idx >= 0 ? list[idx + 1] : null;
    var segMin = segToMin(seg);
    var ev = CORE.evaluateRiderDisposition({
      seg: segMin,
      trainNo: no,
      train: item.train,
      delay: item.delay,
      dispositions: state.dispositions,
      delays: state.delays,
      trainsByNo: trainsByNoMap || null,
      index: state.index,
      manualLocks: state.manualLocks
    });
    var core = CORE.buildChain({
      seg: segMin,
      trainNo: no,
      delay: item.delay,
      delayOn: rider.delayOn,
      next: nextRaw ? segToMin(nextRaw) : null,
      delays: state.delays,
      threshold: state.buffer,
      evalResult: ev,
      dispositions: state.dispositions,
      trainsByNo: trainsByNoMap || null,
      index: state.index,
      manualLocks: state.manualLocks
    });
    return {
      name: seg.name, group: seg.group,
      label: crew.labels[seg.group + '\u0000' + seg.name] || '',
      trainNo: no, rawTitle: seg.title, isDeadhead: !!rider.isDeadhead,
      delay: item.delay,
      effectiveDelay: ev.effectiveDelay,
      dispositionType: ev.dispositionType,
      entityLabel: ev.entityLabel,
      exempted: ev.exempted,
      truncated: ev.truncated,
      actualStation: ev.actualStation,
      operatedSection: ev.operatedSection,
      stranded: ev.stranded,
      turnbackHint: ev.turnbackHint,
      evalResult: ev,
      section: seg.station + '→' + seg.toStation,
      station: seg.station, toStation: seg.toStation,
      dep: core.dep, arr: core.arr,
      delayOn: rider.delayOn,
      arrNew: core.arrNew,
      nextSeg: core.nextSeg || null,
      next: core.next,
      enter: item.tv.enter
    };
  }

  // ============================================================
  // 渲染（極簡雙色版：唯一重點列 ＋ 4 欄車次表 ＋ 右欄直接一鍵派人）
  // ============================================================
  function renderDateLine() {
    var iso = state.today.replace(/-/g, '/');
    var w = WEEKDAYS[weekdayOf(state.today)];
    q('#dateLine').innerHTML = '<b>' + esc(iso) + '（' + w + '）</b> 今日';
  }
  function weekdayOf(iso) {
    return new Date(iso + 'T12:00:00+08:00').getDay();
  }

  function setWarn(lines, isError) {
    var box = q('#warnBox');
    if (!lines || !lines.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.className = 'warnbox' + (isError ? ' error' : '');
    box.innerHTML = lines.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('');
  }

  function setStatus(text) {
    q('#queryStatus').textContent = text || '';
  }

  // ---------- Stage 4：雙帳守恆計算、異動通知重設與調度動作 ----------
  function buildScopeTrainsMap() {
    var map = {};
    var res = state.results;
    if (res) {
      if (res.mode === 'train' && res.trainNo) map[res.trainNo] = true;
      else if (res.trains) res.trains.forEach(function (it) { if (it && it.train) map[it.train.no] = true; });
    }
    return map;
  }

  function recomputeLedger() {
    if (!state.crew) {
      state.ledger = null;
      return null;
    }
    state.ledger = CORE.computeDispatchLedger({
      crew: state.crew,
      delays: state.delays,
      dispositions: state.dispositions,
      dispatchActions: state.dispatchActions,
      trainsByNo: buildTrainsByNoMap(),
      index: state.index,
      manualLocks: state.manualLocks,
      threshold: state.buffer,
      dayStartMs: todayStartMs(),
      scopeTrains: buildScopeTrainsMap(),
      manualStandby: state.manualStandby || [],
      autoStandby: (state.crew && state.crew.autoStandby) || []
    });
    return state.ledger;
  }

  function coveredSegIdSet() {
    var map = {};
    (state.dispatchActions || []).forEach(function (a) {
      if (a && a.targetSegId) map[a.targetSegId] = a;
    });
    return map;
  }

  function isChainResolvedByAction(c) {
    if (!c || !c.nextSeg) return false;
    var segId = CORE.makeSegId(c.group, c.name, c.nextSeg.title, c.nextSeg.dep, c.nextSeg.station);
    var covered = coveredSegIdSet();
    if (covered[segId]) return true;
    var ledger = state.ledger;
    if (ledger && ledger.segmentsById && ledger.segmentsById[segId]) {
      var rec = ledger.segmentsById[segId];
      if (rec.actionIds && rec.actionIds.length > 0) {
        var stillLeaking = (ledger.ledgerA || []).some(function (g) { return g.segId === segId; });
        if (!stillLeaking) return true;
      }
    }
    return false;
  }

  function resetNotificationsForStaffKeys(keys) {
    if (!keys || !keys.length) return;
    var nameSet = {};
    var prefixSet = {};
    keys.forEach(function (sk) {
      if (!sk) return;
      prefixSet[sk + '||'] = true;
      var parts = String(sk).split('||');
      if (parts[1]) nameSet[parts[1]] = true;
    });
    Object.keys(state.notified).forEach(function (nk) {
      var hit = false;
      Object.keys(prefixSet).forEach(function (p) { if (nk.indexOf(p) === 0) hit = true; });
      if (!hit) {
        var np = nk.split('||');
        if (np[1] && nameSet[np[1]]) hit = true;
      }
      if (hit) delete state.notified[nk];
    });
  }

  function applyDispatchAction(action) {
    if (!action) return;
    var prevLedger = state.ledger || recomputeLedger();
    var prevGapMap = {};
    if (prevLedger && prevLedger.ledgerA) {
      prevLedger.ledgerA.forEach(function (g) { prevGapMap[g.segId] = true; });
    }
    action.id = 'act-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    state.dispatchActions.push(action);

    var touchedKeys = [];
    if (action.origStaffKey) touchedKeys.push(action.origStaffKey);
    if (action.assigneeKey) touchedKeys.push(action.assigneeKey);
    if (action.staffAKey) touchedKeys.push(action.staffAKey);
    if (action.staffBKey) touchedKeys.push(action.staffBKey);
    resetNotificationsForStaffKeys(touchedKeys);

    saveScenario();
    if (state.results) computeAndRender();
    else recomputeLedger();

    // 漏派防線 ③：骨牌效應偵測
    var nextLedger = state.ledger;
    var newGaps = [];
    if (nextLedger && nextLedger.ledgerA) {
      nextLedger.ledgerA.forEach(function (g) {
        if (!prevGapMap[g.segId] && g.segId !== action.targetSegId) newGaps.push(g);
      });
    }
    if (newGaps.length) {
      state.domino.newIds = newGaps.map(function (g) { return g.segId; });
      state.domino.msg = '骨牌提醒：此次調度導致新缺口 — ' + newGaps.map(function (g) {
        return g.trainNo + ' 次（' + g.section + ' ' + fmtMin(g.depNew) + '開：' + g.reason + '）';
      }).join('；');
    } else {
      state.domino.newIds = [];
      state.domino.msg = '';
    }
    state.domino.expandedGapId = '';
    renderChains();
    renderStats();
  }

  function undoDispatchAction() {
    if (!state.dispatchActions.length) return;
    var popped = state.dispatchActions.pop();
    var touchedKeys = [];
    if (popped.origStaffKey) touchedKeys.push(popped.origStaffKey);
    if (popped.assigneeKey) touchedKeys.push(popped.assigneeKey);
    if (popped.staffAKey) touchedKeys.push(popped.staffAKey);
    if (popped.staffBKey) touchedKeys.push(popped.staffBKey);
    resetNotificationsForStaffKeys(touchedKeys);
    state.domino.newIds = [];
    state.domino.msg = '';
    state.domino.expandedGapId = '';
    saveScenario();
    if (state.results) computeAndRender();
  }

  function revokeDispatchAction(actId) {
    var removed = null;
    state.dispatchActions = state.dispatchActions.filter(function (a) {
      if (a.id === actId) { removed = a; return false; }
      return true;
    });
    if (removed) {
      var touchedKeys = [];
      if (removed.origStaffKey) touchedKeys.push(removed.origStaffKey);
      if (removed.assigneeKey) touchedKeys.push(removed.assigneeKey);
      if (removed.staffAKey) touchedKeys.push(removed.staffAKey);
      if (removed.staffBKey) touchedKeys.push(removed.staffBKey);
      resetNotificationsForStaffKeys(touchedKeys);
    }
    state.domino.newIds = [];
    state.domino.msg = '';
    state.domino.expandedGapId = '';
    saveScenario();
    if (state.results) computeAndRender();
  }

  function buildCoverOrTurnbackAction(gap, cand, forceSwap) {
    if (!gap || !cand) return null;
    if (forceSwap && gap.origStaffKey && cand.staffKey && gap.origStaffKey !== cand.staffKey) {
      return {
        type: 'swap_tail',
        staffAKey: gap.origStaffKey,
        staffAName: gap.origName,
        staffAGroup: gap.origGroup,
        staffBKey: cand.staffKey,
        staffBName: cand.name,
        staffBGroup: cand.group,
        pivotMin: gap.dep,
        targetSegId: gap.segId
      };
    }
    if (cand.actionType === 'turnback_assign' && gap.isTurnbackReanchor) {
      return {
        type: 'turnback_assign',
        fromTrainNo: gap.turnbackFromTrainNo,
        returnTrainNo: gap.trainNo,
        turnbackStation: gap.turnbackStation,
        targetSegId: gap.segId,
        targetTrainNo: gap.trainNo,
        targetSection: gap.section,
        targetDep: gap.depNew,
        origStaffKey: gap.origStaffKey,
        origName: gap.origName,
        origGroup: gap.origGroup,
        assigneeKey: cand.staffKey,
        assigneeName: cand.name,
        assigneeGroup: cand.group,
        assigneeSource: cand.category
      };
    }
    return {
      type: 'cover',
      targetSegId: gap.segId,
      targetTrainNo: gap.trainNo,
      targetSection: gap.section,
      targetDep: gap.depNew,
      targetStation: gap.fromStation,
      origStaffKey: gap.assignedStaffKey || gap.origStaffKey,
      origName: gap.assignedName || gap.origName,
      origGroup: gap.assignedGroup || gap.origGroup,
      assigneeKey: cand.staffKey,
      assigneeName: cand.name,
      assigneeGroup: cand.group,
      assigneeSource: cand.category
    };
  }

  // ---------- 唯一重點狀態列與篩選 ----------
  function buildActionItems() {
    var res = state.results;
    var ledger = state.ledger;
    if (!res) return { red: [], amber: [], manual: [], ok: [] };

    // 建立 (origStaffKey + nextTrainNo + nextDep) → chain 對照，方便為帳 A 缺口補上來源車次與折返提示
    var chainByNextSegId = {};
    (res.chains || []).forEach(function (c) {
      if (c && c.nextSeg) {
        var nId = CORE.makeSegId(c.group, c.name, c.nextSeg.title, c.nextSeg.dep, c.nextSeg.station);
        chainByNextSegId[nId] = c;
      }
    });

    var red = [];
    var seenRedSegIds = {};
    var trainModeStaff = null;
    if (res.mode === 'train') {
      trainModeStaff = {};
      (res.legs || []).forEach(function (l) {
        if (l && l.seg) trainModeStaff[CORE.makeStaffKey(l.seg.group, l.seg.name)] = true;
      });
    }
    var gaps = (ledger && ledger.ledgerA) || [];
    gaps.forEach(function (g) {
      if (trainModeStaff && g.trainNo !== res.trainNo &&
        !trainModeStaff[g.origStaffKey] && !trainModeStaff[g.assignedStaffKey] &&
        !(ledger.touchedStaff && (ledger.touchedStaff[g.origStaffKey] || ledger.touchedStaff[g.assignedStaffKey]))) {
        return;
      }
      seenRedSegIds[g.segId] = true;
      var srcChain = chainByNextSegId[g.segId] || null;
      var nKey = srcChain
        ? notifyKey(srcChain.group, srcChain.name, srcChain.trainNo)
        : notifyKey(g.origGroup, g.origName, g.trainNo);
      red.push({
        kind: 'gap',
        gap: g,
        chain: srcChain,
        group: g.origGroup,
        name: g.origName,
        trainNo: srcChain ? srcChain.trainNo : g.trainNo,
        targetTrainNo: g.trainNo,
        legIndex: srcChain ? srcChain.legIndex : '',
        notifyKey: nKey
      });
    });

    var amber = [];
    var manual = [];
    var ok = [];
    (res.chains || []).forEach(function (c) {
      if (!c || !c.next || c.next.kind === 'lasttrain') return;
      var nextSegId = c.nextSeg ? CORE.makeSegId(c.group, c.name, c.nextSeg.title, c.nextSeg.dep, c.nextSeg.station) : '';
      if (nextSegId && seenRedSegIds[nextSegId]) return;  // 已在帳 A 紅卡列出，不重複！
      if (isChainResolvedByAction(c)) return;             // 已透過調度消化，不重複！
      if (c.next.status === 'missed') {
        // 便乘趕不上（不進帳 A，但仍須通知車長）
        red.push({
          kind: 'missed_dh',
          gap: null,
          chain: c,
          group: c.group,
          name: c.name,
          trainNo: c.trainNo,
          targetTrainNo: c.nextSeg ? CORE.normalizeTrainNo(c.nextSeg.title) : c.trainNo,
          legIndex: c.legIndex,
          notifyKey: notifyKey(c.group, c.name, c.trainNo)
        });
      } else if (c.next.status === 'short') {
        amber.push({
          kind: 'short',
          chain: c,
          group: c.group,
          name: c.name,
          trainNo: c.trainNo,
          legIndex: c.legIndex,
          notifyKey: notifyKey(c.group, c.name, c.trainNo)
        });
      } else if (c.next.status === 'manual') {
        manual.push({
          kind: 'manual',
          chain: c,
          group: c.group,
          name: c.name,
          trainNo: c.trainNo,
          legIndex: c.legIndex,
          notifyKey: notifyKey(c.group, c.name, c.trainNo)
        });
      } else {
        ok.push(c);
      }
    });

    return { red: red, amber: amber, manual: manual, ok: ok };
  }

  function setStats(trains, crew, shortOnly, redCount, unnotifiedCount) {
    var label = q('#statTrainsLabel');
    if (label) label.textContent = state.mode === 'train' ? '乘務區段' : '車次';
    q('#statTrains').textContent = trains;
    q('#statCrew').textContent = crew;
    q('#statMissed').textContent = redCount != null ? redCount : '–';
    q('#statShort').textContent = shortOnly != null ? shortOnly : '–';

    var kpiM = q('#kpiMissed');
    var kpiS = q('#kpiShort');
    if (kpiM) kpiM.classList.toggle('has-alert', typeof redCount === 'number' && redCount > 0);
    if (kpiS) kpiS.classList.toggle('has-alert', typeof shortOnly === 'number' && shortOnly > 0);

    var actCnt = state.dispatchActions ? state.dispatchActions.length : 0;
    var actMeta = q('#statActionMeta');
    if (actMeta) actMeta.textContent = actCnt > 0 ? ('· 已調度 ' + actCnt + ' 筆') : '';
    var undoBtn = q('#btnUndoInline');
    if (undoBtn) undoBtn.hidden = actCnt === 0;

    syncFilterButtons(typeof trains === 'number' ? {
      all: (redCount || 0) + (shortOnly || 0),
      missed: redCount || 0,
      short: shortOnly || 0,
      unnotified: unnotifiedCount || 0
    } : null);
  }

  function renderStats() {
    var res = state.results;
    if (!res) { setStats('–', '–', '–', '–', 0); return; }
    var items = buildActionItems();
    var redCnt = items.red.length;
    var shortCnt = items.amber.length;
    var unnotified = 0;
    items.red.concat(items.amber, items.manual).forEach(function (it) {
      if (!state.notified[it.notifyKey]) unnotified++;
    });
    setStats(res.stats.trains, res.stats.crew, shortCnt, redCnt, unnotified);
  }

  function syncFilterButtons(counts) {
    qa('#chainFilters .fbtn').forEach(function (btn) {
      var f = btn.getAttribute('data-filter');
      btn.classList.toggle('active', f === state.chainFilter);
      var base = f === 'all' ? '異常' : f === 'missed' ? '待補派' : f === 'short' ? '偏緊' : '未通知';
      btn.textContent = counts && counts[f] > 0 ? (base + ' ' + counts[f]) : base;
    });
    qa('.focus-pill[data-kpi-filter]').forEach(function (pill) {
      var kf = pill.getAttribute('data-kpi-filter');
      pill.classList.toggle('active', kf === state.chainFilter);
    });
  }

  function setChainFilter(filter) {
    if (['all', 'missed', 'short', 'unnotified'].indexOf(filter) < 0) filter = 'all';
    state.chainFilter = filter;
    state.onlyShort = (filter === 'short');
    saveScenario();
    if (state.results) {
      renderChains();
      renderStats();
    } else {
      syncFilterButtons(null);
    }
  }

  // ---------- 左欄：精簡 4 欄車次表 ----------
  function renderTableHead(mode) {
    var head = q('#trainHead');
    if (!head) return;
    if (mode === 'train') {
      head.innerHTML = '<tr><th>車次</th><th>乘車區間／時間</th><th>延誤(分)</th><th>車長</th></tr>';
    } else if (mode === 'live') {
      head.innerHTML = '<tr><th>車次</th><th>行駛區間／時段</th><th>延誤(分)</th><th>車長</th></tr>';
    } else {
      head.innerHTML = '<tr><th>車次</th><th>行駛區間／進入→離開</th><th>延誤(分)</th><th>車長</th></tr>';
    }
  }

  function timeCell(min, isStop, approx) {
    if (isStop) return fmtMin(min);
    var tip = approx && approx.from && approx.to
      ? '未停靠，推估自 ' + approx.from + ' → ' + approx.to : '未停靠推估';
    return '<span class="approx" title="' + esc('~' + fmtMin(min) + ' ' + tip) + '">~' + fmtMin(min) + '</span>';
  }

  function setActionButtonsEnabled(enabled) {
    q('#btnCsv').disabled = !enabled;
    q('#btnPrint').disabled = !enabled;
    var btnCopy = q('#btnCopyOrder');
    if (btnCopy) btnCopy.disabled = !enabled && !(state.dispatchActions && state.dispatchActions.length);
  }

  function syncClearSimBtn() {
    var btn = q('#btnClearSim');
    if (!btn) return;
    var hasDelay = Object.keys(state.delays).some(function (k) { return Number(state.delays[k]) > 0; }) ||
      Object.keys(state.manualLocks).length > 0 ||
      Object.keys(state.etr.metaByTrain).length > 0;
    var hasDisp = Object.keys(state.dispositions).some(function (k) {
      return state.dispositions[k] && state.dispositions[k].type && state.dispositions[k].type !== 'delay';
    });
    btn.hidden = !(hasDelay || hasDisp);
  }

  function dispButtonHtml(no, extraCls) {
    var disp = state.dispositions[no] || null;
    var tbSrc = (!disp || disp.type === 'delay') ? CORE.findTurnbackSource(no, state.dispositions) : null;
    var cls = 'disp-btn' + (extraCls ? ' ' + extraCls : '');
    var label = '處置';
    if (disp && disp.type === 'cancel') {
      cls += ' is-cancel';
      label = CORE.summarizeDisposition(disp) || '全停';
    } else if (disp && (disp.type === 'turnback' || disp.type === 'split')) {
      cls += ' is-active';
      label = CORE.summarizeDisposition(disp);
    } else if (tbSrc) {
      cls += ' is-active';
      label = '由' + tbSrc.fromTrainNo + '折返';
    }
    return '<button type="button" class="' + cls + '" data-disp-no="' + esc(no) + '" title="設定停駛／截短折返／南北分拆特開">' + esc(label) + '</button>';
  }

  function liveSeverityOfTrain(item) {
    var worst = 'ok';
    var ledger = state.ledger;
    var gaps = (ledger && ledger.ledgerA) || [];
    if (gaps.some(function (g) { return g.trainNo === item.train.no && g.isTurnbackReanchor; })) return 'missed';
    (item.riders || []).forEach(function (r) {
      if (!r.chain || !r.chain.next) return;
      if (isChainResolvedByAction(r.chain)) return;
      if (r.chain.next.status === 'missed') worst = 'missed';
      else if (r.chain.next.status === 'short' && worst !== 'missed') worst = 'short';
    });
    return worst;
  }

  function renderTrains() {
    syncClearSimBtn();
    var res = state.results;
    var body = q('#trainBody');
    var summary = q('#trainSummary');
    if (res && res.mode === 'train') { renderTrainLegs(res); return; }
    var isLive = !!(res && res.mode === 'live');
    renderTableHead(isLive ? 'live' : 'section');
    if (summary) { summary.hidden = true; summary.innerHTML = ''; }
    q('#trainCardTitle').textContent = isLive ? '即時異常車次' : '車次';
    if (!res || !res.trains.length) {
      var emptyText = !res
        ? '請設定條件後按「查詢」。'
        : (isLive ? '目前沒有誤點達 ' + state.liveMinDelay + ' 分以上之本段乘務列車。' : '此條件下沒有受影響的列車。');
      body.innerHTML = '<tr class="placeholder"><td colspan="4">' + esc(emptyText) + '</td></tr>';
      setActionButtonsEnabled(false);
      return;
    }
    var rows = [];
    res.trains.forEach(function (item) {
      var t = item.train;
      var sev = liveSeverityOfTrain(item);
      var clsList = [];
      if (sev === 'missed') clsList.push('row-missed');
      else if (sev === 'short') clsList.push('row-short');
      if (item.disposition && item.disposition.type === 'cancel' && item.disposition.scope !== 'partial') clsList.push('row-cancelled');
      var rowCls = clsList.length ? (' class="' + clsList.join(' ') + '"') : '';
      var dotHtml = sev === 'missed'
        ? '<span class="row-dot red" title="有待補派缺口"></span>'
        : (sev === 'short' ? '<span class="row-dot amber" title="緩衝時間偏緊"></span>' : '');
      var typeText = shortType(t.type) || '—';
      var dirText = item.tv.south ? '逆向' : '順向';
      var runText = item.liveRun
        ? item.liveRun
        : (t.stops && t.stops.length >= 2 ? stopName(t.stops[0][0]) + '→' + stopName(t.stops[t.stops.length - 1][0]) : '—');
      var passNote = item.status === 'possible' ? ' <span class="mono-tag">邊界推估</span>'
        : (item.status === 'pass' ? ' <span class="mono-tag">推估</span>' : '');
      rows.push('<tr' + rowCls + '>' +
        '<td class="c-no"><div class="no-top">' + dotHtml + '<b>' + esc(t.no) + '</b>' +
          (t.extraTrain ? '<span class="mono-tag">加班</span>' : '') +
          (t.source === 'schedule_s' ? '<span class="mono-tag">班表</span>' : '') +
        '</div><div class="no-sub"><span>' + esc(typeText + '・' + dirText) + '</span>' + dispButtonHtml(t.no) + '</div></td>' +
        '<td class="c-time"><div class="time-run">' + esc(runText) + '</div>' +
          '<div class="time-hm">' + timeCell(item.tv.enter, item.tv.enterStop, item.tv.approx.enter) +
          ' → ' + timeCell(item.tv.exit, item.tv.exitStop, item.tv.approx.exit) + passNote + '</div></td>' +
        '<td class="c-delay">' + delayCell(t.no, item.delay) + '</td>' +
        '<td class="c-crew">' + crewCell(item.riders, t.no) + '</td>' +
      '</tr>');
    });
    body.innerHTML = rows.join('');
    bindDelayInputs();
    bindCrewLinks();
    bindDispButtons(body);
    renderEtrPreview();
    setActionButtonsEnabled(true);
  }

  function renderRelayBar(res) {
    if (!res || !res.legs.length) return '';
    var dutyLegs = [], deadheadLegs = [];
    res.legs.forEach(function (leg, i) {
      if (leg.isDeadhead) deadheadLegs.push({ leg: leg, idx: i });
      else dutyLegs.push({ leg: leg, idx: i });
    });
    var html = '<div class="relay-bar">';
    if (dutyLegs.length) {
      html += '<div class="relay-track">';
      dutyLegs.forEach(function (d, k) {
        var leg = d.leg, seg = leg.seg;
        var resolved = isChainResolvedByAction(leg.chain);
        var st = (!resolved && leg.chain && leg.chain.next) ? leg.chain.next.status : 'ok';
        var sevCls = st === 'missed' ? ' sev-missed' : (st === 'short' ? ' sev-short' : '');
        html += '<button type="button" class="relay-seg' + sevCls + '" data-jump-group="' + esc(seg.group) +
          '" data-jump-name="' + esc(seg.name) + '" data-jump-train="' + esc(res.trainNo) +
          '" data-jump-leg="' + d.idx + '">' +
          '<span class="relay-seg-idx">' + (k + 1) + '</span>' +
          '<span class="relay-seg-main">' +
            '<span class="relay-seg-sec">' + esc(seg.station + '→' + seg.toStation) + '</span>' +
            '<span class="relay-seg-crew">' + esc(seg.name + ' ' + fmtMin(leg.chain.dep) + '–' + fmtMin(leg.chain.arr)) + '</span>' +
          '</span></button>';
        if (leg.handover) {
          var h = leg.handover;
          html += '<span class="relay-handover">' + (!h.sameStation ? '┄ 他班 ┄' : (h.sameCrew ? '→ 續乘 →' : ('→ ' + esc(seg.toStation) + '交班 →'))) + '</span>';
        }
      });
      html += '</div>';
    }
    if (deadheadLegs.length) {
      html += '<div class="relay-deadhead">';
      deadheadLegs.forEach(function (d) {
        var leg = d.leg, seg = leg.seg;
        html += '<button type="button" class="relay-dh-pill" data-jump-group="' + esc(seg.group) +
          '" data-jump-name="' + esc(seg.name) + '" data-jump-train="' + esc(res.trainNo) +
          '" data-jump-leg="' + d.idx + '">便乘：' +
          esc(seg.name + ' ' + seg.station + '→' + seg.toStation) + '</button>';
      });
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderTrainLegs(res) {
    var body = q('#trainBody');
    var summary = q('#trainSummary');
    renderTableHead('train');
    q('#trainCardTitle').textContent = '指定車次乘務明細';
    if (!res || !res.legs.length) {
      summary.hidden = true;
      summary.innerHTML = '';
      body.innerHTML = '<tr class="placeholder"><td colspan="4">' +
        (res ? '今日沒有這個車次的乘務資料。' : '請設定條件後按「查詢」。') + '</td></tr>';
      setActionButtonsEnabled(false);
      return;
    }
    var t = res.train;
    var first = res.legs[0].seg;
    var last = res.legs[res.legs.length - 1].seg;
    var type = (t && shortType(t.type)) || CORE.inferScheduleSTrainType(res.trainNo) || '—';
    var dir = legsDirLabel(res.legs);
    var run = t
      ? stopName(t.stops[0][0]) + '→' + stopName(t.stops[t.stops.length - 1][0])
      : first.station + '→' + last.toStation;
    var dutyPart = res.dutyCount > 0 && res.deadheadCount > 0
      ? ('值乘 ' + res.dutyCount + ' 段 · 便乘 ' + res.deadheadCount + ' 人')
      : (res.dutyCount > 0 ? ('值乘 ' + res.dutyCount + ' 段') : ('僅便乘 ' + res.deadheadCount + ' 人'));
    var baseDelay0 = Number(res.legs[0].baseDelay != null ? res.legs[0].baseDelay : (res.legs[0].delay || 0));
    summary.innerHTML = '<div class="train-summary-main"><b>' + esc(res.trainNo) + '</b>' +
      '<span class="mono-tag">' + esc(type + '・' + dir) + '</span>' +
      '<span>' + esc(run) + '</span>' +
      dispButtonHtml(res.trainNo, 'train-summary-disp-btn') + '</div>' +
      '<div class="train-summary-sub">' + esc(dutyPart) + ' · 延誤 +' + baseDelay0 + ' 分' +
      (res.disposition && res.disposition.type !== 'delay' ? ' · 處置：' + esc(CORE.summarizeDisposition(res.disposition)) : '') +
      '</div>' + renderRelayBar(res);
    summary.hidden = false;
    bindDispButtons(summary);
    qa('[data-jump-name]', summary).forEach(function (btn) {
      btn.addEventListener('click', function () {
        jumpToChain(this.getAttribute('data-jump-group'), this.getAttribute('data-jump-name'),
          this.getAttribute('data-jump-train'), this.getAttribute('data-jump-leg'));
      });
    });

    var rows = [];
    var deadheadSepShown = false;
    res.legs.forEach(function (leg, i) {
      var seg = leg.seg;
      if (leg.isDeadhead && res.dutyCount > 0 && !deadheadSepShown) {
        deadheadSepShown = true;
        rows.push('<tr class="deadhead-sep"><td colspan="4">便乘人員（搭車前往他站，不參與交班）</td></tr>');
      }
      var resolved = isChainResolvedByAction(leg.chain);
      var st = (!resolved && leg.chain && leg.chain.next) ? leg.chain.next.status : 'ok';
      var sevRowCls = st === 'missed' ? ' row-missed' : (st === 'short' ? ' row-short' : '');
      var dotHtml = st === 'missed' ? '<span class="row-dot red"></span>' : (st === 'short' ? '<span class="row-dot amber"></span>' : '');
      var segTag = leg.isDeadhead ? '<span class="mono-tag">便乘</span>'
        : (res.dutyCount > 1 ? '<span class="mono-tag">第' + (leg.dutyIndex + 1) + '段</span>' : '');
      var baseD = leg.baseDelay != null ? leg.baseDelay : leg.delay;
      var delayHtml;
      if (i === 0) {
        delayHtml = delayCell(res.trainNo, baseD);
      } else if (leg.evalResult && leg.evalResult.dispositionType === 'split_special') {
        delayHtml = '<span class="mono-tag">特開 +' + leg.delay + '</span>';
      } else if (leg.evalResult && leg.evalResult.exempted) {
        delayHtml = '<span class="muted">免值乘</span>';
      } else {
        delayHtml = leg.delay > 0 ? '+' + leg.delay : '<span class="muted">+0</span>';
      }
      var hasNext = !!(leg.chain && leg.chain.next && leg.chain.next.kind !== 'lasttrain');
      var crewHtml = hasNext
        ? '<button type="button" class="crew-link" data-train="' + esc(res.trainNo) +
            '" data-name="' + esc(seg.name) + '" data-group="' + esc(seg.group) +
            '" data-leg="' + i + '">' + esc(seg.name) + '（' + esc(seg.group) + '）</button>'
        : esc(seg.name) + '（' + esc(seg.group) + '）';
      rows.push('<tr class="leg-row' + sevRowCls + '" data-leg="' + i + '">' +
        '<td class="c-no"><div class="no-top">' + dotHtml + '<b>' + esc(res.trainNo) + '</b>' + segTag + '</div>' +
          '<div class="no-sub">' + esc(type + '・' + dirLabel(leg.south)) + '</div></td>' +
        '<td class="c-time"><div class="time-run">' + esc(seg.station + '→' + seg.toStation) + '</div>' +
          '<div class="time-hm">' + esc(fmtMin(leg.chain.dep) + ' → ' + fmtMin(leg.chain.arr)) + '</div></td>' +
        '<td class="c-delay">' + delayHtml + '</td>' +
        '<td class="c-crew"><div class="crew-row">' + crewHtml + '</div></td>' +
      '</tr>');
      if (!leg.isDeadhead && leg.handover) {
        var h = leg.handover;
        var nextLeg = res.legs[i + 1];
        var hTxt = h.sameCrew ? ('↳ 同一車長續乘（' + seg.name + '）')
          : !h.sameStation ? ('⚠ 交接站未銜接：' + seg.toStation + ' → ' + nextLeg.seg.station)
          : h.gapMin < 0 ? ('⚠ 前後區段重疊 ' + Math.abs(h.gapMin) + ' 分')
          : h.gapMin > 60 ? ('⚠ 前後區段間隔 ' + h.gapMin + ' 分')
          : ('↳ ' + seg.toStation + ' 交班：' + seg.name + ' → ' + nextLeg.seg.name);
        rows.push('<tr class="handover-row"><td colspan="4">' + esc(hTxt) + '</td></tr>');
      }
    });
    body.innerHTML = rows.join('');
    bindDelayInputs();
    bindCrewLinks();
    setActionButtonsEnabled(true);
  }

  function shortType(type) {
    var s = String(type || '');
    var i = s.indexOf('(');
    return i > 0 ? s.slice(0, i) : s;
  }
  function dirLabel(south) { return south == null ? '—' : (south ? '逆向' : '順向'); }
  function legsDirLabel(legs) {
    if (!legs || !legs.length) return '—';
    var first = legs[0].south;
    for (var i = 1; i < legs.length; i++) {
      if (legs[i].south !== first) return '多方向';
    }
    return dirLabel(first);
  }

  function renderDelaySourceHtml(no) {
    var locked = !!state.manualLocks[no];
    var curTdx = state.tdx.byTrain[no] || null;
    var meta = state.tdx.metaByTrain[no] || null;
    var delta = meta ? (Number(meta.delta) || 0) : 0;
    if (locked) {
      var refTxt = curTdx ? ' · TDX +' + curTdx.delay : '';
      var unlockBtn = (curTdx || state.tdx.lastSyncMs)
        ? '<button type="button" class="unlock-btn" data-unlock-no="' + esc(no) + '" title="解除手動鎖定，恢復跟隨 TDX">跟隨TDX</button>'
        : '';
      return '<div class="delay-src"><span>手動' + esc(refTxt) + '</span>' + unlockBtn + '</div>';
    }
    var etrMeta = state.etr && state.etr.metaByTrain && state.etr.metaByTrain[no];
    if (etrMeta && Number(state.delays[no]) > 0) {
      return '<div class="delay-src"><span>ETR #' + (etrMeta.queueIdx + 1) + ' · ' + esc(fmtMin(etrMeta.earliestPass)) + '</span></div>';
    }
    if (curTdx && (curTdx.delay > 0 || delta !== 0)) {
      var loc = curTdx.stationName ? '・' + curTdx.stationName : '';
      var tr = delta !== 0 ? (delta > 0 ? ' ↑+' + delta : ' ↓' + delta) : '';
      return '<div class="delay-src"><span>TDX' + esc(loc + tr) + '</span></div>';
    }
    return '';
  }

  function delayCell(no, delay) {
    var num = Number(delay || 0);
    return '<span class="delay-wrap">' +
      '<input type="number" class="delay-input' + (num > 0 ? ' has-delay' : '') + '" data-no="' + esc(no) + '" min="0" max="600" step="1" value="' + num + '">' +
      '<span class="quick">' +
        '<button type="button" class="qbtn" data-no="' + esc(no) + '" data-add="5">+5</button>' +
        '<button type="button" class="qbtn" data-no="' + esc(no) + '" data-add="10">+10</button>' +
        '<button type="button" class="qbtn" data-no="' + esc(no) + '" data-add="15">+15</button>' +
        '<button type="button" class="qbtn" data-no="' + esc(no) + '" data-add="30">+30</button>' +
      '</span></span>' + renderDelaySourceHtml(no);
  }

  function crewCell(riders, trainNo) {
    if (!riders.length) return '';
    return riders.map(function (r) {
      var tags = [];
      if (r.isDeadhead) tags.push('<span class="mono-tag">便乘</span>');
      if (r.chain && r.chain.dispositionType === 'split_special') tags.push('<span class="mono-tag">特開+' + (r.chain.effectiveDelay || 0) + '</span>');
      else if (r.chain && r.chain.exempted) tags.push('<span class="mono-tag">免值乘</span>');
      if (r.chain && r.chain.next && r.chain.next.kind === 'lasttrain') tags.push('<span class="mono-tag">末班</span>');
      if (r.unknownStation) tags.push('<span class="mono-tag">待確認</span>');

      var hasChain = r.affected && !r.unknownStation && r.chain && r.chain.next && r.chain.next.kind !== 'lasttrain';
      var namePart = hasChain
        ? '<button type="button" class="crew-link" data-train="' + esc(trainNo) +
            '" data-name="' + esc(r.seg.name) + '" data-group="' + esc(r.seg.group) +
            '" title="聚焦右側明細">' + esc(r.seg.name) + '（' + esc(r.seg.group) + '）</button>'
        : '<button type="button" class="crew-link" data-crew-only="1" data-name="' + esc(r.seg.name) +
            '" data-group="' + esc(r.seg.group) + '" data-train="' + esc(trainNo) +
            '" title="查看全天勤務">' + esc(r.seg.name) + '（' + esc(r.seg.group) + '）</button>';
      return '<div class="crew-row">' + namePart + tags.join('') + '</div>';
    }).join('');
  }

  function bindCrewLinks() {
    qa('.crew-link').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (this.getAttribute('data-crew-only') === '1') {
          openCrewDrawer(this.getAttribute('data-group'), this.getAttribute('data-name'), this.getAttribute('data-train'));
          return;
        }
        jumpToChain(this.getAttribute('data-group'), this.getAttribute('data-name'),
          this.getAttribute('data-train'), this.getAttribute('data-leg'));
      });
    });
  }

  function findChainBlock(group, name, trainNo, legIndex) {
    var exact = null, sameTrain = null, first = null;
    var blocks = qa('[data-chain-card]');
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.getAttribute('data-name') !== name || b.getAttribute('data-group') !== group) continue;
      if (!first) first = b;
      if (b.getAttribute('data-train') !== trainNo) continue;
      if (!sameTrain) sameTrain = b;
      if (legIndex != null && b.getAttribute('data-leg') === String(legIndex)) { exact = b; break; }
    }
    return exact || sameTrain || first;
  }

  function jumpToChain(group, name, trainNo, legIndex) {
    var el = findChainBlock(group, name, trainNo, legIndex);
    if (!el && state.chainFilter !== 'all') {
      state.chainFilter = 'all';
      state.onlyShort = false;
      saveScenario();
      renderChains();
      renderStats();
      el = findChainBlock(group, name, trainNo, legIndex);
    }
    if (!el) return;
    var parentDetails = el.closest('details.ok-collapse');
    if (parentDetails) parentDetails.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    el.classList.remove('chain-flash');
    void el.offsetWidth;
    el.classList.add('chain-flash');
    setTimeout(function () { el.classList.remove('chain-flash'); }, 2000);
  }

  function bindDelayInputs() {
    qa('.delay-input').forEach(function (input) {
      input.addEventListener('change', function () {
        var no = this.getAttribute('data-no');
        var v = setManualDelay(no, this.value);
        this.value = v;
        if (state.mode === 'train' && no === state.trainNo) {
          state.trainDelayInput = v;
          state.trainDelayTouched = true;
          q('#trainDelay').value = String(v);
        }
        saveScenario();
        recalcChain();
      });
    });
    qa('.qbtn').forEach(function (btn) {
      btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
      btn.addEventListener('click', function () {
        var no = this.getAttribute('data-no');
        var add = Number(this.getAttribute('data-add')) || 0;
        var cur = Number(state.delays[no]) || 0;
        var v = setManualDelay(no, cur + add);
        var wrap = this.closest('.delay-wrap');
        var input = wrap ? wrap.querySelector('.delay-input') : null;
        if (input) input.value = v;
        if (state.mode === 'train' && no === state.trainNo) {
          state.trainDelayInput = v;
          state.trainDelayTouched = true;
          q('#trainDelay').value = String(v);
        }
        saveScenario();
        recalcChain();
      });
    });
    qa('.unlock-btn[data-unlock-no]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        unlockTrainDelay(this.getAttribute('data-unlock-no'));
      });
    });
  }

  function recalcChain() {
    if (!state.results || !state.crew) return;
    computeAndRender();
  }

  // ---------- #1 通知狀態 ----------
  function notifyKey(group, name, trainNo) {
    return (group || '') + '||' + (name || '') + '||' + (trainNo || '');
  }
  function toggleNotify(key) {
    if (state.notified[key]) delete state.notified[key];
    else state.notified[key] = nowTaipeiHM();
    saveScenario();
    if (state.results) {
      renderChains();
      renderStats();
    }
  }
  function notifyButtonHtml(nKey) {
    var t = state.notified[nKey] || '';
    return '<button type="button" class="notify-btn' + (t ? ' is-done' : '') + '" data-notify-key="' + esc(nKey) + '">' +
      (t ? '☑ 已通知 ' + esc(t) : '☐ 通知') + '</button>';
  }

  // ---------- 右欄：統一待處理與直接一鍵派人清單 ----------
  function renderChains() {
    var res = state.results;
    var box = q('#chainBox');
    var domBox = q('#dominoAlert');
    if (domBox) {
      if (state.domino.msg) { domBox.textContent = state.domino.msg; domBox.hidden = false; }
      else { domBox.hidden = true; domBox.textContent = ''; }
    }
    var isTrain = !!(res && res.mode === 'train');
    var titleEl = q('#chainCardTitle');
    if (titleEl) titleEl.textContent = isTrain ? '乘務銜接與調度' : '待處理與調度';

    if (!res) {
      box.innerHTML = '<p class="placeholder">請設定條件後按「查詢」。</p>';
      return;
    }

    var items = buildActionItems();
    var filter = state.chainFilter || 'all';
    var redList = items.red;
    var amberList = items.amber;
    var manualList = items.manual;
    var okList = items.ok;

    if (filter === 'missed') { amberList = []; manualList = []; okList = []; }
    else if (filter === 'short') { redList = []; manualList = []; okList = []; }
    else if (filter === 'unnotified') {
      redList = redList.filter(function (x) { return !state.notified[x.notifyKey]; });
      amberList = amberList.filter(function (x) { return !state.notified[x.notifyKey]; });
      manualList = manualList.filter(function (x) { return !state.notified[x.notifyKey]; });
      okList = [];
    }

    var dominoMap = {};
    (state.domino.newIds || []).forEach(function (id) { dominoMap[id] = true; });
    var ledger = state.ledger || {};
    var candsByGapId = {};
    var html = [];

    // 1. 紅卡：待補派（帳 A 漏派／人車異地／趕不上）——卡片內直接一鍵派人！
    redList.forEach(function (it) {
      var g = it.gap;
      var c = it.chain;
      var isDom = !!(g && dominoMap[g.segId]);
      var redTagText = '';
      var line1Main = '';
      var line2Text = '';
      var hintHtml = '';

      if (g) {
        line1Main = '<b>' + esc(g.trainNo) + ' 次</b> <span>' + esc(g.section) + '</span> <span class="ac-time">' + esc(fmtMin(g.depNew)) + ' 開</span>';
        if (g.leakType === 'unassigned') redTagText = '缺車長';
        else if (g.leakType === 'locmismatch') redTagText = '人車異地·留' + (g.prevStation || (c && c.actualStation) || '');
        else redTagText = '晚 ' + Math.abs(g.buffer || 0) + ' 分';

        var crewBtn = g.origName
          ? '<button type="button" class="crew-name-btn" data-crew-group="' + esc(g.origGroup) +
              '" data-crew-name="' + esc(g.origName) + '" data-crew-train="' + esc(it.trainNo) + '">' +
              esc(g.origName + (g.origGroup ? '（' + g.origGroup + '）' : '')) + '</button>'
          : '<span>未排定車長</span>';
        var causeDetail = c
          ? (c.exempted ? (c.trainNo + ' 免值乘・留 ' + c.actualStation)
            : c.truncated ? (c.trainNo + ' 截短至 ' + c.actualStation)
            : (c.trainNo + ' +' + (c.effectiveDelay != null ? c.effectiveDelay : c.delay) + '分 到 ' + fmtMin(c.arrNew)))
          : g.reason;
        line2Text = '原車長 ' + crewBtn + ' · ' + esc(causeDetail);
        var tbHint = (c && c.next && c.next.turnbackHint) || (c && c.turnbackHint) || '';
        if (tbHint) hintHtml = '<div class="ac-hint">建議：' + esc(tbHint) + '</div>';

        var cands = CORE.rankDispatchCandidates({
          gap: g,
          ledger: ledger,
          rests: (state.crew && state.crew.rests) || [],
          autoStandby: (state.crew && state.crew.autoStandby) || [],
          manualStandby: state.manualStandby || [],
          dayStartMs: todayStartMs()
        });
        candsByGapId[g.segId] = { gap: g, cands: cands };

        var candBtns = cands.slice(0, 2).map(function (cd, idx) {
          var roleShort = cd.isExactTurnbackPair ? '原車折返' : (cd.category === 'stranded' ? '滯留' : cd.category === 'standby' ? '待機' : '空檔');
          return '<button type="button" class="pick-btn' + (idx === 0 && cd.priority === 1 ? ' is-best' : '') +
            '" draggable="true" data-pick-gap="' + esc(g.segId) + '" data-pick-idx="' + idx + '">' +
            (cd.actionType === 'turnback_assign' ? '折返改開 ' : '派 ') + esc(cd.name) +
            ' <span class="pick-role">' + esc(roleShort) + '</span></button>';
        }).join('');

        var isExpanded = state.domino.expandedGapId === g.segId;
        var moreToggle = cands.length > 0
          ? '<button type="button" class="pick-more-btn" data-toggle-more="' + esc(g.segId) + '">' + (isExpanded ? '收合' : '更多／互換') + '</button>'
          : '<button type="button" class="pick-more-btn" data-add-sb-stn="' + esc(g.fromStation) + '" data-add-sb-min="' + g.depNew + '">＋ 加待機人員</button>';

        var moreBox = '';
        if (isExpanded) {
          moreBox = '<div class="ac-more-box">' + cands.map(function (cd, idx) {
            var canSwap = !!(g.origStaffKey && cd.staffKey && g.origStaffKey !== cd.staffKey && (cd.category === 'stranded' || cd.category === 'resting'));
            return '<div class="ac-more-row">' +
              '<span><b>' + esc(cd.name + (cd.group ? '（' + cd.group + '）' : '')) + '</b> · ' + esc(cd.detail) + '</span>' +
              '<span class="ac-more-acts">' +
                '<button type="button" class="pick-btn" data-pick-gap="' + esc(g.segId) + '" data-pick-idx="' + idx + '">' +
                  (cd.actionType === 'turnback_assign' ? '折返改開' : '指派') + '</button>' +
                (canSwap ? '<button type="button" class="pick-more-btn" data-swap-gap="' + esc(g.segId) + '" data-swap-idx="' + idx + '">後續互換</button>' : '') +
              '</span></div>';
          }).join('') +
          '<div class="ac-more-row"><span class="muted">找不到人選？</span>' +
            '<button type="button" class="pick-more-btn" data-add-sb-stn="' + esc(g.fromStation) + '" data-add-sb-min="' + g.depNew + '">管理待機名單</button></div>' +
          '</div>';
        }

        html.push('<div class="action-card sev-missed' + (isDom ? ' is-domino-new' : '') + '" data-chain-card="1" data-gap-id="' + esc(g.segId) +
          '" data-group="' + esc(it.group) + '" data-name="' + esc(it.name) + '" data-train="' + esc(it.trainNo) + '" data-leg="' + esc(it.legIndex) + '">' +
          '<div class="ac-line1"><span class="ac-title">' + line1Main + '</span><span class="tag-red">' + esc(redTagText) + '</span></div>' +
          '<div class="ac-line2">' + line2Text + '</div>' +
          hintHtml +
          '<div class="ac-line3"><span class="ac-cands">' + candBtns + moreToggle + '</span>' + notifyButtonHtml(it.notifyKey) + moreBox + '</div>' +
        '</div>');
      } else if (c) {
        // 便乘趕不上
        var nextNo = c.nextSeg ? CORE.normalizeTrainNo(c.nextSeg.title) : '';
        html.push('<div class="action-card sev-missed" data-chain-card="1" data-group="' + esc(c.group) + '" data-name="' + esc(c.name) +
          '" data-train="' + esc(c.trainNo) + '" data-leg="' + esc(c.legIndex) + '">' +
          '<div class="ac-line1"><span class="ac-title"><b>' + esc(nextNo) + ' 次</b> <span class="mono-tag">便乘</span> <span>' +
            esc(c.nextSeg.station + '→' + c.nextSeg.toStation) + '</span> <span class="ac-time">' + esc(fmtMin(c.nextSeg.dep)) + ' 開</span></span>' +
            '<span class="tag-red">晚 ' + Math.abs(c.next.buffer) + ' 分</span></div>' +
          '<div class="ac-line2"><button type="button" class="crew-name-btn" data-crew-group="' + esc(c.group) +
            '" data-crew-name="' + esc(c.name) + '" data-crew-train="' + esc(c.trainNo) + '">' + esc(c.name + '（' + c.group + '）') + '</button>' +
            ' · ' + esc(c.trainNo + ' +' + c.delay + '分 到 ' + fmtMin(c.arrNew)) + '</div>' +
          '<div class="ac-line3"><span class="muted" style="font-size:12px">便乘車長搭車延誤</span>' + notifyButtonHtml(it.notifyKey) + '</div>' +
        '</div>');
      }
    });

    // 2. 橘卡：緩衝時間偏緊
    amberList.forEach(function (it) {
      var c = it.chain;
      var nextNo = c.nextSeg ? CORE.normalizeTrainNo(c.nextSeg.title) : '';
      var isDh = c.nextSeg && CORE.isDeadheadTrain(c.nextSeg.title);
      html.push('<div class="action-card sev-short" data-chain-card="1" data-group="' + esc(c.group) + '" data-name="' + esc(c.name) +
        '" data-train="' + esc(c.trainNo) + '" data-leg="' + esc(c.legIndex) + '">' +
        '<div class="ac-line1"><span class="ac-title"><b>' + esc(nextNo) + ' 次</b>' + (isDh ? ' <span class="mono-tag">便乘</span>' : '') +
          ' <span>' + esc(c.nextSeg.station + '→' + c.nextSeg.toStation) + '</span> <span class="ac-time">' + esc(fmtMin(c.next.depNew != null ? c.next.depNew : c.nextSeg.dep)) + ' 開</span></span>' +
          '<span class="tag-amber">緩衝 ' + c.next.buffer + ' 分</span></div>' +
        '<div class="ac-line2"><button type="button" class="crew-name-btn" data-crew-group="' + esc(c.group) +
          '" data-crew-name="' + esc(c.name) + '" data-crew-train="' + esc(c.trainNo) + '">' + esc(c.name + '（' + c.group + '）') + '</button>' +
          ' · ' + esc(c.trainNo + ' +' + (c.effectiveDelay != null ? c.effectiveDelay : c.delay) + '分 到 ' + fmtMin(c.arrNew)) + '</div>' +
        '<div class="ac-line3"><span class="muted" style="font-size:12px">緩衝時間小於門檻 ' + state.buffer + ' 分</span>' + notifyButtonHtml(it.notifyKey) + '</div>' +
      '</div>');
    });

    // 3. 灰卡：跨日／不同站需人工確認
    manualList.forEach(function (it) {
      var c = it.chain;
      var nextNo = c.nextSeg ? CORE.normalizeTrainNo(c.nextSeg.title) : '';
      var mLabel = c.next.kind === 'crossnight' ? '跨日・需確認' : '不同站・需確認';
      html.push('<div class="action-card sev-manual" data-chain-card="1" data-group="' + esc(c.group) + '" data-name="' + esc(c.name) +
        '" data-train="' + esc(c.trainNo) + '" data-leg="' + esc(c.legIndex) + '">' +
        '<div class="ac-line1"><span class="ac-title"><b>' + esc(nextNo) + ' 次</b> <span>' +
          esc(c.nextSeg.station + '→' + c.nextSeg.toStation) + '</span> <span class="ac-time">' + esc(fmtMin(c.nextSeg.dep)) + ' 開</span></span>' +
          '<span class="tag-muted">' + esc(mLabel) + '</span></div>' +
        '<div class="ac-line2"><button type="button" class="crew-name-btn" data-crew-group="' + esc(c.group) +
          '" data-crew-name="' + esc(c.name) + '" data-crew-train="' + esc(c.trainNo) + '">' + esc(c.name + '（' + c.group + '）') + '</button>' +
          ' · ' + esc(c.trainNo + ' ' + c.section) + '</div>' +
        '<div class="ac-line3"><span class="muted" style="font-size:12px">' + esc(c.next.detail || '跨日班次，點姓名查看明日首班') + '</span>' + notifyButtonHtml(it.notifyKey) + '</div>' +
      '</div>');
    });

    if (!html.length && filter !== 'all') {
      var msgMap = { missed: '目前沒有待補派缺口。', short: '目前沒有緩衝偏緊車長。', unnotified: '目前異常車長皆已通知。' };
      html.push('<p class="placeholder">' + (msgMap[filter] || '目前無異常。') + '</p>');
    } else if (!html.length) {
      html.push('<p class="placeholder">目前沒有待處理異常。</p>');
    }

    // 4. 已調度完成（單行綠色確認＋撤銷）
    if (filter === 'all' && state.dispatchActions && state.dispatchActions.length) {
      html.push('<div class="resolved-sec"><div class="sec-mini-title">已調度完成（' + state.dispatchActions.length + '）</div>' +
        state.dispatchActions.map(function (a) {
          var txt = a.type === 'turnback_assign'
            ? ('<b>✓ 折返改開</b> ' + esc(a.assigneeName) + ' 於 ' + esc(a.turnbackStation) + ' 改開 ' + esc(a.returnTrainNo) + ' 次')
            : a.type === 'swap_tail'
              ? ('<b>✓ 後續互換</b> ' + esc(a.staffAName) + ' ↔ ' + esc(a.staffBName) + '（' + esc(fmtMin(a.pivotMin)) + ' 起）')
              : ('<b>✓ 代打</b> ' + esc(a.targetTrainNo) + ' 次改派 ' + esc(a.assigneeName) + (a.origName ? '（代 ' + esc(a.origName) + '）' : ''));
          return '<div class="resolved-row"><span>' + txt + '</span>' +
            '<button type="button" class="revoke-btn" data-revoke-action="' + esc(a.id) + '">撤銷</button></div>';
        }).join('') + '</div>');
    }

    // 5. 正常銜接預設摺疊（大幅降噪）
    if (okList.length) {
      html.push('<details class="ok-collapse"><summary>其餘 ' + okList.length + ' 筆銜接正常 ▾</summary><div class="ok-list">' +
        okList.map(function (c) {
          var n = c.next;
          var curLabel = c.entityLabel || (c.trainNo + (c.isDeadhead ? '[便乘]' : ''));
          var nextNo = c.nextSeg ? CORE.normalizeTrainNo(c.nextSeg.title) : '';
          var bufTxt = n.kind === 'samecontinue' ? '同車續開'
            : (n.kind === 'nextcancelled' || n.kind === 'exempted_ok') ? (n.detail || '正常')
            : ((c.dispositionType === 'split_special' ? '特開+' + (c.effectiveDelay || 0) + ' · ' : '') + '餘裕 ' + n.buffer + ' 分');
          return '<div class="ok-row" data-chain-card="1" data-group="' + esc(c.group) + '" data-name="' + esc(c.name) +
            '" data-train="' + esc(c.trainNo) + '" data-leg="' + esc(c.legIndex) + '">' +
            '<span><button type="button" class="crew-name-btn" data-crew-group="' + esc(c.group) +
              '" data-crew-name="' + esc(c.name) + '" data-crew-train="' + esc(c.trainNo) + '">' + esc(c.name + '（' + c.group + '）') + '</button> · ' +
              esc(curLabel + (nextNo ? ' → ' + nextNo : '')) + '</span>' +
            '<span class="ok-buf">' + esc(bufTxt) + '</span></div>';
        }).join('') + '</div></details>');
    }

    box.innerHTML = html.join('');

    // 綁定右欄互動：車長全天抽屜、通知勾選、一鍵派人、展開更多/互換、拖曳放開、撤銷
    qa('[data-crew-name]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        openCrewDrawer(this.getAttribute('data-crew-group'), this.getAttribute('data-crew-name'), this.getAttribute('data-crew-train'));
      });
    });
    qa('[data-notify-key]', box).forEach(function (btn) {
      btn.addEventListener('click', function () { toggleNotify(this.getAttribute('data-notify-key')); });
    });
    qa('[data-pick-gap]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var entry = candsByGapId[this.getAttribute('data-pick-gap')];
        if (!entry) return;
        var cand = entry.cands[Number(this.getAttribute('data-pick-idx'))];
        applyDispatchAction(buildCoverOrTurnbackAction(entry.gap, cand, false));
      });
    });
    qa('[data-swap-gap]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var entry = candsByGapId[this.getAttribute('data-swap-gap')];
        if (!entry) return;
        var cand = entry.cands[Number(this.getAttribute('data-swap-idx'))];
        applyDispatchAction(buildCoverOrTurnbackAction(entry.gap, cand, true));
      });
    });
    qa('[data-toggle-more]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = this.getAttribute('data-toggle-more');
        state.domino.expandedGapId = state.domino.expandedGapId === id ? '' : id;
        renderChains();
      });
    });
    qa('[data-add-sb-stn]', box).forEach(function (btn) {
      btn.addEventListener('click', function () {
        openResourceDrawer(this.getAttribute('data-add-sb-stn'), Number(this.getAttribute('data-add-sb-min')));
      });
    });
    qa('[data-revoke-action]', box).forEach(function (btn) {
      btn.addEventListener('click', function () { revokeDispatchAction(this.getAttribute('data-revoke-action')); });
    });

    // HTML5 拖曳支援（可直接將推薦車長鈕拖到任意紅卡放開）
    var dragPayload = null;
    qa('.pick-btn[draggable="true"]', box).forEach(function (btn) {
      btn.addEventListener('dragstart', function (e) {
        var entry = candsByGapId[this.getAttribute('data-pick-gap')];
        dragPayload = entry ? entry.cands[Number(this.getAttribute('data-pick-idx'))] : null;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', this.getAttribute('data-pick-gap') + '::' + this.getAttribute('data-pick-idx'));
        }
      });
      btn.addEventListener('dragend', function () {
        dragPayload = null;
        qa('.action-card.is-drag-over', box).forEach(function (el) { el.classList.remove('is-drag-over'); });
      });
    });
    qa('.action-card[data-gap-id]', box).forEach(function (card) {
      card.addEventListener('dragover', function (e) { e.preventDefault(); this.classList.add('is-drag-over'); });
      card.addEventListener('dragleave', function () { this.classList.remove('is-drag-over'); });
      card.addEventListener('drop', function (e) {
        e.preventDefault();
        this.classList.remove('is-drag-over');
        var gId = this.getAttribute('data-gap-id');
        var entry = candsByGapId[gId];
        var cand = dragPayload;
        if (!cand && e.dataTransfer) {
          var raw = e.dataTransfer.getData('text/plain');
          var parts = String(raw || '').split('::');
          if (parts.length === 2 && candsByGapId[parts[0]]) cand = candsByGapId[parts[0]].cands[Number(parts[1])];
        }
        if (entry && cand) applyDispatchAction(buildCoverOrTurnbackAction(entry.gap, cand, false));
      });
    });
  }

  // ============================================================
  // 側邊抽屜（車長全天勤務 / 待機名單 / 單車處置 3 句人話）
  // ============================================================
  var activeDispTrain = null;
  function closeDrawers() {
    activeDispTrain = null;
    var bd = q('#drawerBackdrop');
    if (bd) bd.hidden = true;
    ['#crewDrawer', '#resourceDrawer', '#dispDrawer'].forEach(function (s) {
      var el = q(s);
      if (el) el.hidden = true;
    });
  }

  function openCrewDrawer(group, name, trainNo) {
    if (!state.crew) return;
    closeDrawers();
    var key = (group || '') + '\u0000' + (name || '');
    var full = (state.crew.fullDayByStaff && state.crew.fullDayByStaff[key]) || null;
    var tmr = (state.crew.tomorrowByStaff && state.crew.tomorrowByStaff[key]) || null;
    var segs = full && full.segments && full.segments.length
      ? full.segments
      : ((state.crew.byStaff && state.crew.byStaff[key]) || []).map(function (s) {
          return { kind: 'train', title: s.title, station: s.station, toStation: s.toStation, startMs: s.startMs, endMs: s.endMs };
        });
    var tl = CORE.buildFullDayTimeline({
      segments: segs,
      tomorrowSegments: (tmr && tmr.segments) || [],
      delays: state.delays,
      dispositions: state.dispositions,
      trainsByNo: buildTrainsByNoMap(),
      index: state.index,
      manualLocks: state.manualLocks,
      threshold: state.buffer,
      dayStartMs: todayStartMs()
    });
    var lbl = (full && full.label) || (state.crew.labels && state.crew.labels[key]) || '';
    q('#crewDrawerTitle').textContent = (name || '') + '（' + (group || '') + '）' + (lbl ? ' · ' + lbl : '');
    q('#crewDrawerSub').textContent = (full && full.summary ? '今日勤務 ' + full.summary : state.today.replace(/-/g, '/')) +
      ' · 共 ' + tl.trainCount + ' 班次';

    var html = [];
    if (trainNo) {
      var nKey = notifyKey(group, name, trainNo);
      html.push('<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">' +
        '<span class="muted" style="font-size:12px">車次 ' + esc(trainNo) + ' 聯繫狀態</span>' +
        notifyButtonHtml(nKey) + '</div>');
    }
    html.push('<div class="tl-list">');
    tl.items.forEach(function (it) {
      var timeStr = (it.startMin != null && it.endMin != null) ? (fmtMin(it.startMin) + '–' + fmtMin(it.endMin)) : '';
      if (it.kind === 'train') {
        var cls = it.exempted ? ' is-exempted' : (it.delay > 0 ? ' has-delay' : '');
        var tags = '';
        if (it.dispositionType === 'split_special') tags += '<span class="mono-tag">特開+' + it.delay + '</span>';
        else if (it.exempted) tags += '<span class="mono-tag">免值乘·留' + esc(it.actualStation) + '</span>';
        else if (it.truncated) tags += '<span class="mono-tag">截短至' + esc(it.actualStation) + '</span>';
        if (!it.exempted && it.delay > 0) tags += '<span class="tag-amber">+' + it.delay + ' → ' + esc(fmtMin(it.arrNew)) + '</span>';
        html.push('<div class="tl-item kind-train' + cls + '">' +
          '<div><div class="tl-top"><b>' + esc(it.entityLabel || it.trainNo) + '</b>' +
            (it.isDeadhead ? '<span class="mono-tag">便乘</span>' : '') +
            '<span>' + esc(it.operatedSection || (it.station + '→' + it.toStation)) + '</span>' + tags + '</div></div>' +
          '<span class="tl-time">' + esc(timeStr) + '</span></div>');
        if (it.nextCheck && it.nextCheck.status !== 'ok') {
          var nc = it.nextCheck;
          var gTxt = nc.kind === 'locmismatch'
            ? ('人車異地：滯留 ' + nc.actualStation + ' ≠ 下一班發車站 ' + nc.expectedStation)
            : nc.status === 'missed'
              ? ('晚 ' + Math.abs(nc.buffer) + ' 分（趕不上下一班）')
              : nc.status === 'short'
                ? ('緩衝時間僅 ' + nc.buffer + ' 分')
                : (nc.kind === 'crossnight' ? '跨日接班，請見下方明日首班' : '不同站，需人工確認');
          html.push('<div class="tl-gap ' + esc(nc.status) + '">' + esc(gTxt) + '</div>');
        }
      } else {
        var kindLabel = it.title || (it.kind === 'report' ? '報到' : it.kind === 'rest' ? '非值乘中場' : it.kind === 'overnight' ? '外站過夜' : '收班');
        html.push('<div class="tl-item kind-' + esc(it.kind) + '">' +
          '<div><div class="tl-top"><b>' + esc(kindLabel) + '</b>' + (it.station ? '<span>' + esc(it.station) + '</span>' : '') + '</div>' +
            (it.note ? '<span style="font-size:11.5px">' + esc(it.note) + '</span>' : '') + '</div>' +
          '<span class="tl-time">' + esc(timeStr) + '</span></div>');
      }
    });
    html.push('</div>');

    if (tl.tomorrowFirst) {
      var tf = tl.tomorrowFirst;
      var tmrTime = tf.start || (tf.startMin != null ? fmtMin(tf.startMin % 1440) : '');
      var tmrRoute = tf.kind === 'train'
        ? (tf.title + '（' + tf.station + (tf.toStation ? '→' + tf.toStation : '') + '）')
        : (tf.title + '（' + tf.station + '）');
      html.push('<div class="tl-tmr-box"><div class="tl-tmr-title">隔日首班（' + esc((tmr && tmr.date) || state.crew.tomorrowDate || '明日') +
        (tmr && tmr.label ? ' · ' + esc(tmr.label) : '') + '）</div><div>' + esc(tmrTime + ' ' + tmrRoute) + '</div></div>');
    } else if (tmr) {
      html.push('<div class="tl-tmr-box"><div class="tl-tmr-title">隔日（' + esc(tmr.date || '明日') + '）</div>' +
        '<div>' + esc(tmr.label || (tmr.kind === 'leave' ? '休假' : '查無隔日班次')) + '</div></div>');
    }

    var body = q('#crewDrawerBody');
    body.innerHTML = html.join('');
    qa('[data-notify-key]', body).forEach(function (btn) {
      btn.addEventListener('click', function () {
        toggleNotify(this.getAttribute('data-notify-key'));
        openCrewDrawer(group, name, trainNo);
      });
    });
    q('#drawerBackdrop').hidden = false;
    q('#crewDrawer').hidden = false;
  }

  function updateResourceButtonBadge() {
    var btn = q('#btnResources');
    if (!btn) return;
    var autoCnt = (state.crew && state.crew.autoStandby) ? state.crew.autoStandby.length : 0;
    var cnt = autoCnt + (state.manualStandby ? state.manualStandby.length : 0);
    btn.textContent = cnt > 0 ? ('待機名單 (' + cnt + ')') : '待機名單';
  }

  function populateResourceDatalists() {
    var stfList = q('#standbyStaffList');
    if (stfList && state.crew && state.crew.staffCatalog) {
      stfList.innerHTML = state.crew.staffCatalog.map(function (s) {
        return '<option value="' + esc(s.name) + '"></option>';
      }).join('');
    }
    var stnList = q('#standbyStationList');
    if (stnList && state.tt) {
      stnList.innerHTML = corridorStations().map(function (s) {
        return '<option value="' + esc(s.name) + '"></option>';
      }).join('');
    }
  }

  function renderResourceDrawer() {
    var stnEl = q('#resStation'), timeEl = q('#resTime');
    var stn = stnEl ? stnEl.value.trim() : '';
    var timeNorm = timeEl ? CORE.normalizeTime24(timeEl.value, true) : '';
    var atMin = timeNorm ? parseHM(timeNorm) : null;
    var avail = CORE.findAvailableCrew({
      station: stn, atMin: atMin,
      rests: (state.crew && state.crew.rests) || [],
      autoStandby: (state.crew && state.crew.autoStandby) || [],
      manualStandby: state.manualStandby || [],
      dayStartMs: todayStartMs()
    });
    q('#resStandbyCount').textContent = String(avail.standby.length);
    q('#resRestCount').textContent = String(avail.resting.length);

    var sbBox = q('#resStandbyList');
    if (!avail.standby.length) {
      sbBox.innerHTML = '<div class="res-empty">無符合條件之待機人員（可在下方手動新增）。</div>';
    } else {
      sbBox.innerHTML = avail.standby.map(function (s) {
        var delBtn = s.source === 'manual'
          ? '<button type="button" class="res-del-btn" data-del-standby="' + esc(s.id) + '">移除</button>'
          : '';
        return '<div class="res-card"><div><div class="res-card-top"><b>' + esc(s.name) +
          (s.group ? '（' + esc(s.group) + '）' : '') + '</b><span class="mono-tag">待機</span>' +
          '<span class="mono-tag">' + esc(s.station || '全段') + '</span></div>' +
          '<div class="res-card-sub">' + esc(s.timeLabel + (s.note ? ' · ' + s.note : '')) + '</div></div>' + delBtn + '</div>';
      }).join('');
      qa('[data-del-standby]', sbBox).forEach(function (btn) {
        btn.addEventListener('click', function () { removeManualStandby(this.getAttribute('data-del-standby')); });
      });
    }

    var restBox = q('#resRestList');
    if (!avail.resting.length) {
      restBox.innerHTML = '<div class="res-empty">此時段無中場非值乘車長。</div>';
    } else {
      restBox.innerHTML = avail.resting.map(function (r) {
        return '<div class="res-card"><div><div class="res-card-top"><button type="button" class="crew-name-btn" data-res-crew-group="' + esc(r.group) +
          '" data-res-crew-name="' + esc(r.name) + '">' + esc(r.name + '（' + r.group + '）') + '</button>' +
          '<span class="mono-tag">' + esc(r.station) + '</span><span class="mono-tag">空檔餘 ' + r.remainMin + ' 分</span></div>' +
          '<div class="res-card-sub">' + esc(fmtMin(r.startMin) + '–' + fmtMin(r.endMin) + (r.note ? ' · ' + r.note : '')) + '</div></div></div>';
      }).join('');
      qa('[data-res-crew-name]', restBox).forEach(function (btn) {
        btn.addEventListener('click', function () {
          openCrewDrawer(this.getAttribute('data-res-crew-group'), this.getAttribute('data-res-crew-name'), '');
        });
      });
    }
    updateResourceButtonBadge();
  }

  function openResourceDrawer(presetStation, presetMin) {
    closeDrawers();
    var stnEl = q('#resStation'), timeEl = q('#resTime');
    if (stnEl) {
      if (presetStation != null) stnEl.value = presetStation;
      else if (!stnEl.value && state.from) stnEl.value = stopName(state.from);
    }
    if (timeEl) {
      if (presetMin != null && !isNaN(presetMin)) timeEl.value = fmtMin(presetMin % 1440);
      else if (!timeEl.value) timeEl.value = nowTaipeiHM();
    }
    var sbStn = q('#standbyStation');
    if (sbStn && !sbStn.value && stnEl && stnEl.value) sbStn.value = stnEl.value;
    populateResourceDatalists();
    q('#drawerBackdrop').hidden = false;
    q('#resourceDrawer').hidden = false;
    if (!state.crew) {
      loadCrewSegments().then(function () { populateResourceDatalists(); renderResourceDrawer(); }).catch(function () { renderResourceDrawer(); });
    } else {
      renderResourceDrawer();
    }
  }

  function addManualStandby() {
    var msg = q('#standbyMsg');
    var name = (q('#standbyName').value || '').trim();
    var station = (q('#standbyStation').value || '').trim();
    var startRaw = (q('#standbyStart').value || '').trim() || '00:00';
    var endRaw = (q('#standbyEnd').value || '').trim() || '24:00';
    var note = (q('#standbyNote').value || '').trim();
    if (!name) {
      if (msg) { msg.textContent = '請輸入待機人員姓名'; msg.className = 'res-msg is-err'; }
      return;
    }
    var nStart = CORE.normalizeTime24(startRaw, false);
    var nEnd = CORE.normalizeTime24(endRaw, true);
    if (!nStart || !nEnd) {
      if (msg) { msg.textContent = '可用時段格式錯誤（請填 HH:MM）'; msg.className = 'res-msg is-err'; }
      return;
    }
    var matchedGroup = '';
    if (state.crew && state.crew.staffCatalog) {
      for (var i = 0; i < state.crew.staffCatalog.length; i++) {
        if (state.crew.staffCatalog[i].name === name) { matchedGroup = state.crew.staffCatalog[i].group || ''; break; }
      }
    }
    state.manualStandby.push({
      id: 'm-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      name: name, group: matchedGroup, station: station, start: nStart, end: nEnd, note: note
    });
    q('#standbyName').value = '';
    q('#standbyNote').value = '';
    if (msg) { msg.textContent = '已加入待機名單'; msg.className = 'res-msg'; }
    saveScenario();
    renderResourceDrawer();
    if (state.results) computeAndRender();
  }

  function removeManualStandby(id) {
    state.manualStandby = (state.manualStandby || []).filter(function (x) { return x.id !== id; });
    saveScenario();
    renderResourceDrawer();
    if (state.results) computeAndRender();
  }

  // ---------- 批量模擬（ETR ＋ 統一延誤合一） ----------
  function readEtrInputs() {
    var elTime = q('#etrTime'), elHw = q('#etrHeadway'), elPer = q('#etrPerDir');
    var rawTime = elTime ? elTime.value.trim() : state.etr.time;
    var normTime = CORE.normalizeTime24(rawTime, true);
    var hw = elHw ? parseInt(elHw.value, 10) : state.etr.headway;
    if (isNaN(hw) || hw < 1) hw = 8;
    if (hw > 60) hw = 60;
    return { rawTime: rawTime, normTime: normTime, etrMin: normTime ? parseHM(normTime) : null, headway: hw, perDir: elPer ? !!elPer.checked : !!state.etr.perDir };
  }

  function renderEtrPreview() {
    var box = q('#etrPreview');
    if (!box) return;
    var res = state.results;
    if (!res || res.mode === 'train' || !res.trains || !res.trains.length) {
      box.textContent = '請先查詢起訖區間。';
      return;
    }
    var inp = readEtrInputs();
    if (!inp.rawTime) { box.textContent = '輸入搶通時間（例 ' + (state.timeTo || '15:00') + '）以預覽階梯延誤。'; return; }
    if (inp.etrMin == null) { box.textContent = '格式錯誤，請輸入 24 小時制 HH:MM。'; return; }
    var out = CORE.computeEtrDelays({
      trains: res.trains, etrMin: inp.etrMin, headwayMin: inp.headway,
      manualLocks: state.manualLocks, dispositions: state.dispositions, perDirection: inp.perDir
    });
    var toApply = out.plan.filter(function (p) { return p.applied; });
    if (!toApply.length) {
      box.textContent = out.lockedSkippedCount > 0
        ? ('無新延誤可套用（已保留 ' + out.lockedSkippedCount + ' 班手動鎖定）。')
        : '各車進入時間皆晚於搶通時間。';
      return;
    }
    var brief = toApply.slice(0, 4).map(function (p) { return p.no + '(+' + p.delay + ')'; }).join(' → ') +
      (toApply.length > 4 ? ' …共 ' + toApply.length + ' 班' : '');
    box.textContent = '推演 ' + toApply.length + ' 班：' + brief + (out.lockedSkippedCount > 0 ? '（跳過手動鎖定 ' + out.lockedSkippedCount + ' 班）' : '');
  }

  function applyEtrDelays() {
    var msg = q('#etrMsg');
    var res = state.results;
    if (!res || res.mode === 'train' || !res.trains || !res.trains.length) {
      if (msg) { msg.textContent = '請先查詢'; msg.className = 'sim-msg is-err'; }
      return;
    }
    var inp = readEtrInputs();
    if (!inp.normTime || inp.etrMin == null) {
      if (msg) { msg.textContent = '請填正確 24H 時間'; msg.className = 'sim-msg is-err'; }
      return;
    }
    if (q('#etrTime')) q('#etrTime').value = inp.normTime;
    state.etr.time = inp.normTime;
    state.etr.headway = inp.headway;
    state.etr.perDir = inp.perDir;

    var out = CORE.computeEtrDelays({
      trains: res.trains, etrMin: inp.etrMin, headwayMin: inp.headway,
      manualLocks: state.manualLocks, dispositions: state.dispositions, perDirection: inp.perDir
    });
    out.plan.forEach(function (p) {
      if (p.applied) {
        state.delays[p.no] = p.delay;
        state.etr.metaByTrain[p.no] = { etrMin: inp.etrMin, queueIdx: p.queueIdx, earliestPass: p.earliestPass, delay: p.delay };
      } else if (!p.locked && p.skippedReason === 'after_etr' && state.etr.metaByTrain[p.no]) {
        delete state.delays[p.no];
        delete state.etr.metaByTrain[p.no];
      }
    });
    if (msg) {
      msg.className = 'sim-msg';
      msg.textContent = '已套用 ' + out.appliedCount + ' 班' + (out.lockedSkippedCount > 0 ? '（保留鎖定 ' + out.lockedSkippedCount + ' 班）' : '');
    }
    saveScenario();
    recalcChain();
  }

  // ---------- 單車處置抽屜（精簡 3 句人話） ----------
  function bindDispButtons(root) {
    qa('[data-disp-no]', root || document).forEach(function (btn) {
      btn.addEventListener('click', function () { openDispDrawer(this.getAttribute('data-disp-no')); });
    });
  }

  function syncDispFormVisibility() {
    var modeEl = q('input[name="dispMode"]:checked');
    var mode = modeEl ? modeEl.value : 'normal';
    q('#dispSecCut').hidden = mode !== 'cut';
    q('#dispSecSplit').hidden = mode !== 'split';
    var hasRet = !!(q('#dispReturnTrain') && q('#dispReturnTrain').value.trim());
    q('#dispPrepWrap').hidden = !hasRet;
    q('#dispStartFromWrap').hidden = hasRet;
  }

  function readDispForm() {
    var modeEl = q('input[name="dispMode"]:checked');
    var mode = modeEl ? modeEl.value : 'normal';
    var note = (q('#dispNote') && q('#dispNote').value || '').trim();
    if (mode === 'normal') return { type: 'delay' };
    if (mode === 'cancel') return { type: 'cancel', scope: 'full', note: note };
    if (mode === 'cut') {
      var stn = (q('#dispCutStation').value || '').trim();
      var stnId = (state.index && state.index.nameToId && state.index.nameToId[normStn(stn)]) || '';
      var retNo = CORE.normalizeTrainInput(q('#dispReturnTrain').value || '');
      if (retNo) {
        var prep = parseInt(q('#dispPrepMin').value, 10);
        if (isNaN(prep) || prep < 0) prep = 15;
        if (prep > 180) prep = 180;
        return { type: 'turnback', turnbackStation: stn, turnbackStationId: stnId, returnTrainNo: retNo, prepMin: prep, note: note };
      }
      var keepSide = (q('#dispStartFrom') && q('#dispStartFrom').checked) ? 'after' : 'before';
      return { type: 'cancel', scope: 'partial', truncateStation: stn, truncateStationId: stnId, keepSide: keepSide, note: note };
    }
    if (mode === 'split') {
      var spStn = (q('#dispSplitStation').value || '').trim();
      var spId = (state.index && state.index.nameToId && state.index.nameToId[normStn(spStn)]) || '';
      var sideEl = q('input[name="dispSpecialSide"]:checked');
      var otherCancel = !!(q('#dispOtherCancel') && q('#dispOtherCancel').checked);
      return {
        type: 'split', splitStation: spStn, splitStationId: spId,
        specialSide: sideEl ? sideEl.value : 'north', specialDelay: 0,
        otherSideAction: otherCancel ? 'cancel' : 'delay', note: note
      };
    }
    return { type: 'delay' };
  }

  function renderDispPreview() {
    if (!activeDispTrain) return;
    var no = activeDispTrain;
    var disp = readDispForm();
    var trainsByNoMap = buildTrainsByNoMap();
    var train = trainsByNoMap[no] || null;
    var delay = Number(state.delays[no]) || 0;

    var cutBox = q('#dispCutPreview');
    if (cutBox && q('#dispSecCut') && !q('#dispSecCut').hidden) {
      if (disp.type === 'turnback') {
        if (!disp.turnbackStation) {
          cutBox.textContent = '請填寫折返站。';
        } else {
          var plan = CORE.computeTurnbackPlan({
            fromTrainNo: no, fromTrain: train, fromDelay: delay, disp: disp,
            returnTrain: trainsByNoMap[disp.returnTrainNo] || null, index: state.index
          });
          cutBox.textContent = plan.hint;
        }
      } else if (disp.type === 'cancel' && disp.scope === 'partial') {
        cutBox.textContent = disp.truncateStation
          ? (disp.keepSide === 'after' ? ('改由 ' + disp.truncateStation + ' 始發（該站前停駛）') : ('行駛至 ' + disp.truncateStation + ' 止（該站後停駛）'))
          : '請填寫截短／折返站（回頭車留空即為單純截短）。';
      }
    }

    var splitBox = q('#dispSplitPreview');
    if (splitBox && disp.type === 'split') {
      if (!disp.splitStation) {
        splitBox.textContent = '請填寫分拆特開站以預覽各乘務區段。';
      } else {
        var segs = (state.crew && state.crew.byTrain && state.crew.byTrain[no]) || [];
        var tempDisps = {};
        tempDisps[no] = disp;
        splitBox.innerHTML = segs.length ? segs.map(function (seg) {
          var ev = CORE.evaluateRiderDisposition({
            seg: segToMin(seg), trainNo: no, train: train, delay: delay,
            dispositions: tempDisps, delays: state.delays, trainsByNo: trainsByNoMap, index: state.index
          });
          var tag = ev.dispositionType === 'split_special'
            ? '特開準點 +' + ev.effectiveDelay
            : (ev.exempted ? ('事故側免值乘·留' + ev.actualStation) : ('事故側 +' + ev.effectiveDelay + ' 分'));
          return '<div class="dp-seg"><span><b>' + esc(seg.name) + '</b> ' + esc(seg.station + '→' + seg.toStation) + '</span><span>' + esc(tag) + '</span></div>';
        }).join('') : '<span class="muted">本車今日無乘務區段。</span>';
      }
    }
  }

  function populateDispDatalists(train) {
    var stnList = q('#dispStationList');
    if (stnList) {
      var seen = {}, opts = [];
      if (train && Array.isArray(train.stops)) {
        train.stops.forEach(function (st) {
          var nm = stopName(st[0]);
          if (nm && !seen[nm]) { seen[nm] = true; opts.push('<option value="' + esc(nm) + '"></option>'); }
        });
      }
      corridorStations().forEach(function (s) {
        if (s.name && !seen[s.name]) { seen[s.name] = true; opts.push('<option value="' + esc(s.name) + '"></option>'); }
      });
      stnList.innerHTML = opts.join('');
    }
    var retList = q('#dispReturnTrainList');
    if (retList && state.crew && state.crew.byTrain) {
      retList.innerHTML = Object.keys(state.crew.byTrain).sort().map(function (k) {
        return '<option value="' + esc(k) + '"></option>';
      }).join('');
    }
  }

  function openDispDrawer(trainNo) {
    if (!trainNo) return;
    closeDrawers();
    activeDispTrain = trainNo;
    var trainsByNoMap = buildTrainsByNoMap();
    var train = trainsByNoMap[trainNo] || null;
    populateDispDatalists(train);

    var cur = state.dispositions[trainNo] || null;
    var tbSrc = (!cur || cur.type === 'delay') ? CORE.findTurnbackSource(trainNo, state.dispositions) : null;
    var runStr = (train && train.stops && train.stops.length >= 2)
      ? (stopName(train.stops[0][0]) + '→' + stopName(train.stops[train.stops.length - 1][0])) : '';
    q('#dispDrawerTitle').textContent = '車次 ' + trainNo + ' 處置';
    q('#dispDrawerSub').textContent = (runStr ? runStr + ' · ' : '') + '延誤 +' + (Number(state.delays[trainNo]) || 0) + ' 分' +
      (tbSrc ? '（由 ' + tbSrc.fromTrainNo + ' 於 ' + tbSrc.disp.turnbackStation + ' 折返連動）' : '');

    var mode = 'normal';
    if (cur && cur.type === 'cancel') mode = cur.scope === 'partial' ? 'cut' : 'cancel';
    else if (cur && cur.type === 'turnback') mode = 'cut';
    else if (cur && cur.type === 'split') mode = 'split';
    var r = q('input[name="dispMode"][value="' + mode + '"]');
    if (r) r.checked = true;

    var defStn = (state.from && stopName(state.from)) || (train && train.stops && train.stops.length > 2 ? stopName(train.stops[1][0]) : '');
    q('#dispCutStation').value = (cur && (cur.turnbackStation || cur.truncateStation)) || defStn;
    q('#dispReturnTrain').value = (cur && cur.returnTrainNo) || '';
    q('#dispPrepMin').value = String((cur && cur.prepMin != null) ? cur.prepMin : 15);
    q('#dispStartFrom').checked = !!(cur && cur.type === 'cancel' && cur.keepSide === 'after');

    q('#dispSplitStation').value = (cur && cur.splitStation) || defStn;
    var spSide = (cur && cur.specialSide === 'south') ? 'south' : 'north';
    var sr = q('input[name="dispSpecialSide"][value="' + spSide + '"]');
    if (sr) sr.checked = true;
    q('#dispOtherCancel').checked = !!(cur && cur.type === 'split' && cur.otherSideAction === 'cancel');
    q('#dispNote').value = (cur && cur.note) || '';
    if (q('#dispMsg')) { q('#dispMsg').textContent = ''; q('#dispMsg').className = 'res-msg'; }

    syncDispFormVisibility();
    renderDispPreview();
    q('#drawerBackdrop').hidden = false;
    q('#dispDrawer').hidden = false;
  }

  function saveDispFromDrawer() {
    if (!activeDispTrain) return;
    var no = activeDispTrain;
    var msg = q('#dispMsg');
    var disp = readDispForm();
    if ((disp.type === 'turnback' && !disp.turnbackStation) || (disp.type === 'cancel' && disp.scope === 'partial' && !disp.truncateStation)) {
      if (msg) { msg.textContent = '請填寫截短／折返站'; msg.className = 'res-msg is-err'; }
      return;
    }
    if (disp.type === 'split' && !disp.splitStation) {
      if (msg) { msg.textContent = '請填寫分拆特開站'; msg.className = 'res-msg is-err'; }
      return;
    }
    if (disp.type === 'delay') delete state.dispositions[no];
    else state.dispositions[no] = disp;
    saveScenario();
    closeDrawers();
    recalcChain();
  }

  function clearTrainDisp(no) {
    if (!no) return;
    delete state.dispositions[no];
    var src = CORE.findTurnbackSource(no, state.dispositions);
    if (src && state.dispositions[src.fromTrainNo]) delete state.dispositions[src.fromTrainNo];
    saveScenario();
    closeDrawers();
    recalcChain();
  }

  // ---------- 統一複製派令／通報 ＋ 漏派防線 ④ ----------
  function attemptCopyOrder() {
    var ledger = recomputeLedger();
    var leaks = (ledger && ledger.ledgerA) || [];
    if (leaks.length > 0) {
      var listEl = q('#auditLeakList');
      if (listEl) {
        listEl.innerHTML = leaks.map(function (g) {
          return '<li><b>' + esc(g.trainNo) + ' 次</b> ' + esc(g.section) + '（' + esc(fmtMin(g.depNew)) + '開）— ' + esc(g.reason) + '</li>';
        }).join('');
      }
      q('#modalBackdrop').hidden = false;
      q('#auditModal').hidden = false;
      return;
    }
    executeCopyUnified();
  }

  function closeAuditModal() {
    q('#auditModal').hidden = true;
    q('#modalBackdrop').hidden = true;
  }

  function buildUnifiedText() {
    var res = state.results;
    var ledger = state.ledger || recomputeLedger();
    var hasActions = state.dispatchActions && state.dispatchActions.length > 0;
    var hasDisp = Object.keys(state.dispositions || {}).some(function (k) {
      return state.dispositions[k] && state.dispositions[k].type && state.dispositions[k].type !== 'delay';
    });
    if (hasActions || hasDisp) {
      var unnotified = [];
      if (ledger && ledger.touchedStaff) {
        Object.keys(ledger.touchedStaff).forEach(function (sk) {
          var parts = sk.split('||'), grp = parts[0] || '', nm = parts[1] || '';
          if (!nm) return;
          var hasN = Object.keys(state.notified).some(function (nk) { return nk.indexOf(sk + '||') === 0 || nk.split('||')[1] === nm; });
          if (!hasN) unnotified.push(nm + (grp ? '（' + grp + '）' : ''));
        });
      }
      return CORE.formatDispatchOrder({
        date: state.today, weekday: WEEKDAYS[weekdayOf(state.today)],
        dispositions: state.dispositions, dispatchActions: state.dispatchActions,
        ledger: ledger, unnotifiedCrew: unnotified
      });
    }
    if (!res) return '';
    var dirMap = { both: '雙向', forward: '順向（北上）', reverse: '逆向（南下）' };
    var run = '';
    if (res.mode === 'train') {
      var t = res.train;
      run = t ? (stopName(t.stops[0][0]) + '→' + stopName(t.stops[t.stops.length - 1][0]))
        : (res.legs.length ? res.legs[0].seg.station + '→' + res.legs[res.legs.length - 1].seg.toStation : '');
    }
    return CORE.formatDispatchReport({
      mode: res.mode === 'train' ? 'train' : (res.mode === 'live' ? 'live' : 'section'),
      date: state.today, weekday: WEEKDAYS[weekdayOf(state.today)],
      fromName: stopName(state.from), toName: stopName(state.to),
      timeFrom: state.timeFrom, timeTo: state.timeTo,
      dirText: dirMap[state.direction] || '雙向',
      trainNo: res.trainNo || '', run: run,
      trainDelay: res.legs && res.legs.length ? res.legs[0].delay : 0,
      liveMinDelay: state.liveMinDelay, tdxTime: fmtTdxTimeShort(state.tdx.srcUpdateTime),
      buffer: state.buffer, stats: res.stats, chains: res.chains, dispositions: state.dispositions
    });
  }

  function executeCopyUnified() {
    var text = buildUnifiedText();
    if (!text) return;
    window.__LAST_DISPATCH_TEXT__ = text;
    window.__LAST_DISPATCH_ORDER__ = text;
    var btn = q('#btnCopyOrder');
    function done() {
      if (btn) { btn.textContent = '已複製 ✓'; btn.classList.add('copied'); }
      setTimeout(function () {
        if (btn) { btn.textContent = '複製派令／通報'; btn.classList.remove('copied'); }
      }, 2000);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, cb) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      if (cb) cb();
    } catch (e) {
      setWarn(['無法自動寫入剪貼簿，請改用匯出 CSV 或列印。'], false);
    }
  }

  function renderWarnings() {
    var res = state.results;
    var lines = [];
    if (state.ttError) lines.push(state.ttError);
    if (state.tt && state.tt.meta.expireDate && state.today > state.tt.meta.expireDate) {
      lines.push('時刻表有效期到 ' + state.tt.meta.expireDate + '，已過期——請重新產生 timetable.json。');
    }
    if (res && res.mode === 'train') {
      if (res.matchNote) lines.push(res.matchNote);
      if (res.noTimetable.length) lines.push('時刻表查無車次 ' + res.noTimetable.join('、') + '——已改用班表時間計算。');
    } else if (res && res.noTimetable.length) {
      lines.push('非定期時刻表車次（未列入區間篩選）：' + res.noTimetable.join('、') + '。');
    }
    if (res && res.warnings.length) lines = lines.concat(res.warnings);
    if (state.crew && state.crew.batchErrors && state.crew.batchErrors.length) {
      lines.push('部分班次批次載入失敗（' + state.crew.batchErrors.length + ' 批）：' + state.crew.batchErrors[0]);
    }
    if (state.tdx.error) lines.push(state.tdx.error);
    setWarn(lines, false);
  }

  // ---------- CSV 匯出 ----------
  function exportCsv() {
    var res = state.results;
    if (!res) return;
    if (res.mode === 'train') { exportTrainCsv(res); return; }
    if (!res.trains.length) return;
    var isLive = res.mode === 'live';
    var lines = [];
    lines.push(isLive
      ? ('全線即時異常列車 ' + state.today.replace(/-/g, '/') + '　誤點 ≥ ' + state.liveMinDelay + ' 分　緩衝 ' + state.buffer + ' 分')
      : ('受影響列車 ' + state.today.replace(/-/g, '/') + '　' + stopName(state.from) + '→' + stopName(state.to) + '　' + state.timeFrom + '-' + state.timeTo + '　緩衝 ' + state.buffer + ' 分'));
    lines.push(['車次', '車種', '方向', '起訖', isLive ? '乘務起' : '進入', isLive ? '乘務迄' : '離開', '延誤(分)', '車長', '處置'].join(','));
    res.trains.forEach(function (item) {
      var t = item.train;
      var crewStr = item.riders.map(function (r) { return r.seg.name + '(' + r.seg.group + ')' + (r.isDeadhead ? '[便乘]' : ''); }).join(' ');
      var runStr = item.liveRun || (t.stops && t.stops.length >= 2 ? stopName(t.stops[0][0]) + '→' + stopName(t.stops[t.stops.length - 1][0]) : '');
      lines.push([t.no, t.type, item.tv.south ? '逆向' : '順向', runStr,
        (item.tv.enterStop ? '' : '~') + fmtMin(item.tv.enter),
        (item.tv.exitStop ? '' : '~') + fmtMin(item.tv.exit),
        item.delay, crewStr, CORE.summarizeDisposition(item.disposition)].map(csvCell).join(','));
    });
    lines.push('');
    lines.push('影響鏈');
    appendChainCsv(lines, res);
    downloadCsv(lines, 'affected_' + state.today.replace(/-/g, '') + '.csv');
  }

  function exportTrainCsv(res) {
    if (!res.legs.length) return;
    var t = res.train;
    var run = t ? (stopName(t.stops[0][0]) + '→' + stopName(t.stops[t.stops.length - 1][0])) : (res.legs[0].seg.station + '→' + res.legs[res.legs.length - 1].seg.toStation);
    var lines = ['指定車次 ' + state.today.replace(/-/g, '/') + '　' + res.trainNo + '　' + run + '　延誤 +' + Number(res.legs[0].delay || 0) + ' 分'];
    lines.push(['段序', '車次', '車種', '方向', '乘車區間', '開車', '抵達', '延誤(分)', '車長'].join(','));
    res.legs.forEach(function (leg) {
      var seg = leg.seg;
      lines.push([leg.isDeadhead ? '便乘' : String(leg.dutyIndex + 1), res.trainNo,
        (t && shortType(t.type)) || CORE.inferScheduleSTrainType(res.trainNo) || '', dirLabel(leg.south),
        seg.station + '→' + seg.toStation, fmtMin(leg.chain.dep), fmtMin(leg.chain.arr), leg.delay,
        seg.name + '(' + seg.group + ')'].map(csvCell).join(','));
    });
    lines.push('');
    lines.push('影響鏈');
    appendChainCsv(lines, res);
    downloadCsv(lines, 'affected_train_' + res.trainNo + '_' + state.today.replace(/-/g, '') + '.csv');
  }

  function appendChainCsv(lines, res) {
    (res.chains || []).forEach(function (c) {
      lines.push([c.name + '(' + c.group + ')', c.trainNo, c.section, fmtMin(c.dep) + '-' + fmtMin(c.arr),
        c.delay > 0 ? ('+' + c.delay) : '+0'].map(csvCell).join(','));
      var n = c.next;
      if (n.kind === 'locmismatch') lines.push([, , c.nextSeg.title, '人車異地：滯留 ' + n.actualStation + ' ≠ ' + n.expectedStation].map(csvCell).join(','));
      else if (n.kind === 'buffer') lines.push([, , c.nextSeg.title, c.nextSeg.station + '→' + c.nextSeg.toStation, '緩衝 ' + n.buffer + ' 分'].map(csvCell).join(','));
    });
  }

  function downloadCsv(lines, filename) {
    var blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
  }

  // ---------- 條件收合／版面／重置 ----------
  function renderFormSummary() {
    var bar = q('#formSummaryBar');
    if (!bar) return;
    var dirMap = { both: '雙向', forward: '順向', reverse: '逆向' };
    var text;
    if (state.mode === 'train') {
      text = '指定車次 ' + (state.trainNo || state.trainInput || '未指定') + ' · 延誤 +' + Number(state.trainDelayInput || 0) + ' 分 · 緩衝 ' + state.buffer + ' 分';
    } else if (state.mode === 'live') {
      text = '即時異常 · 誤點 ≥ ' + state.liveMinDelay + ' 分 · 緩衝 ' + state.buffer + ' 分';
    } else {
      text = (state.from ? stopName(state.from) : '起站') + ' ↔ ' + (state.to ? stopName(state.to) : '迄站') +
        ' · ' + (state.timeFrom || '--:--') + '–' + (state.timeTo || '--:--') +
        ' · ' + (dirMap[state.direction] || '雙向') + ' · 緩衝 ' + state.buffer + ' 分';
    }
    bar.textContent = text;
    bar.hidden = !state.formCollapsed;
  }

  function setFormCollapsed(collapsed) {
    state.formCollapsed = !!collapsed;
    var card = q('#formCard'), btn = q('#btnToggleForm');
    if (card) card.classList.toggle('collapsed', state.formCollapsed);
    if (btn) {
      btn.textContent = state.formCollapsed ? '修改' : '收合';
      btn.setAttribute('aria-expanded', state.formCollapsed ? 'false' : 'true');
    }
    renderFormSummary();
  }

  function applyLayout() {
    var ws = q('#workspace'), btn = q('#btnLayout');
    var stacked = state.layout === 'stack';
    if (ws) ws.classList.toggle('stacked', stacked);
    if (btn) btn.textContent = stacked ? '切換為雙欄並列' : '切換為上下單欄';
  }

  function resetForm() {
    var d = defaultStationIds();
    q('input[name="queryMode"][value="section"]').checked = true;
    state.mode = 'section';
    state.trainInput = ''; state.trainNo = ''; state.trainDelayInput = 0; state.trainDelayTouched = false; state.trainMatchNote = '';
    state.liveMinDelay = 1;
    q('#trainNo').value = ''; q('#trainDelay').value = '0';
    if (q('#liveMinDelay')) q('#liveMinDelay').value = '1';
    if (d) {
      if (comboFrom) comboFrom.setValue(d.from);
      if (comboTo) comboTo.setValue(d.to);
      state.from = d.from; state.to = d.to;
    }
    var nowHM = nowTaipeiHM(), endHM = addMinutes24(nowHM, 60);
    q('#timeFrom').value = nowHM; q('#timeTo').value = endHM;
    q('#timeFrom').classList.remove('input-invalid'); q('#timeTo').classList.remove('input-invalid');
    q('#direction').value = 'both'; q('#bufferMin').value = String(DEFAULTS.buffer);
    state.timeFrom = nowHM; state.timeTo = endHM; state.timeToTouched = false;
    state.direction = 'both'; state.buffer = DEFAULTS.buffer;
    state.chainFilter = 'all'; state.onlyShort = false;
    state.delays = {}; state.manualLocks = {}; state.dispositions = {};
    state.dispatchActions = []; state.ledger = null;
    state.domino = { newIds: [], msg: '', expandedGapId: '' };
    state.etr.metaByTrain = {}; state.tdx.metaByTrain = {};
    Object.keys(state.tdx.byTrain).forEach(function (no) {
      var cur = state.tdx.byTrain[no];
      if (cur && cur.delay > 0) state.delays[no] = cur.delay;
    });
    state.results = null;
    setFormCollapsed(false);
    saveScenario();
    applyModeToForm();
    renderInboundAlerts();
    setWarn([]);
    setStats('–', '–', '–', '–', 0);
    q('#trainBody').innerHTML = '<tr class="placeholder"><td colspan="4">請設定條件後按「查詢」。</td></tr>';
    q('#chainBox').innerHTML = '<p class="placeholder">請設定條件後按「查詢」。</p>';
    q('#trainSummary').hidden = true; q('#trainSummary').innerHTML = '';
    renderTableHead('section');
    q('#trainCardTitle').textContent = '車次';
    setActionButtonsEnabled(false);
  }

  function applyAllDelays(presetVal) {
    var v = presetVal != null ? Number(presetVal) : parseInt(q('#bulkDelay').value, 10);
    if (isNaN(v) || v < 0) return;
    if (v > 600) v = 600;
    q('#bulkDelay').value = String(v);
    var res = state.results;
    if (!res || !res.trains || !res.trains.length) return;
    res.trains.forEach(function (item) { setManualDelay(item.train.no, v); });
    saveScenario();
    recalcChain();
  }

  function clearAllSimulation() {
    state.delays = {};
    state.manualLocks = {};
    state.dispositions = {};
    state.dispatchActions = [];
    state.domino = { newIds: [], msg: '', expandedGapId: '' };
    state.etr.metaByTrain = {};
    state.tdx.metaByTrain = {};
    saveScenario();
    recalcChain();
  }

  function applyModeToForm() {
    qa('[data-mode]').forEach(function (el) {
      el.hidden = el.getAttribute('data-mode') !== state.mode;
    });
    if (!state.results) {
      renderTableHead(state.mode);
      var lbl = q('#statTrainsLabel');
      if (lbl) lbl.textContent = state.mode === 'train' ? '乘務區段' : '車次';
      var title = q('#trainCardTitle');
      if (title) title.textContent = state.mode === 'train' ? '指定車次乘務明細' : (state.mode === 'live' ? '即時異常車次' : '車次');
    }
    renderFormSummary();
  }

  function setTrainDelay(v) {
    v = parseInt(v, 10);
    if (isNaN(v) || v < 0) v = 0;
    if (v > 600) v = 600;
    q('#trainDelay').value = String(v);
    state.trainDelayInput = v;
    state.trainDelayTouched = true;
    if (state.trainNo) setManualDelay(state.trainNo, v);
    saveScenario();
    renderFormSummary();
    if (state.mode === 'train' && state.results && state.results.mode === 'train') recalcChain();
  }

  function applyScenarioToForm() {
    if (['both', 'forward', 'reverse'].indexOf(state.direction) < 0) state.direction = 'both';
    var radio = q('input[name="queryMode"][value="' + state.mode + '"]');
    if (radio) radio.checked = true;
    q('#trainNo').value = state.trainInput || '';
    q('#trainDelay').value = String(state.trainDelayInput || 0);
    if (q('#liveMinDelay')) q('#liveMinDelay').value = String(state.liveMinDelay || 1);
    if (q('#tdxInterval')) q('#tdxInterval').value = String(state.tdx.intervalMin || 0);
    if (q('#etrTime')) q('#etrTime').value = state.etr.time || '';
    if (q('#etrHeadway')) q('#etrHeadway').value = String(state.etr.headway || 8);
    if (q('#etrPerDir')) q('#etrPerDir').checked = !!state.etr.perDir;
    q('#timeFrom').value = state.timeFrom;
    q('#timeTo').value = state.timeTo;
    q('#direction').value = state.direction;
    q('#bufferMin').value = String(state.buffer);
    applyLayout();
    applyModeToForm();
    syncFilterButtons(null);
  }

  function bindEvents() {
    q('#btnQuery').addEventListener('click', runQuery);
    q('#btnReset').addEventListener('click', resetForm);
    q('#btnCsv').addEventListener('click', exportCsv);
    q('#btnPrint').addEventListener('click', function () { window.print(); });
    q('#btnCopyOrder').addEventListener('click', attemptCopyOrder);
    q('#btnUndoInline').addEventListener('click', undoDispatchAction);
    q('#btnToggleForm').addEventListener('click', function () { setFormCollapsed(!state.formCollapsed); });
    q('#formSummaryBar').addEventListener('click', function () { setFormCollapsed(false); });

    document.addEventListener('click', function (e) {
      qa('details.gear-pop[open], details.sim-pop[open]').forEach(function (det) {
        if (!det.contains(e.target)) det.removeAttribute('open');
      });
    });

    q('#btnLayout').addEventListener('click', function () {
      state.layout = state.layout === 'stack' ? 'split' : 'stack';
      applyLayout();
      saveScenario();
    });
    q('#btnResources').addEventListener('click', function () { openResourceDrawer(null, null); });
    q('#btnReloadCrew').addEventListener('click', function () {
      setStatus('重新載入班表中…');
      loadCrewSegments(function (d, t) { setStatus('重新載入班表中… ' + d + '/' + t + ' 批'); }, true).then(function () {
        setStatus(''); populateTrainDatalist(); populateResourceDatalists(); updateResourceButtonBadge();
        if (state.results) computeAndRender();
      }).catch(function (e) { setStatus(''); setWarn(['重新載入失敗：' + e.message], true); });
    });

    q('#drawerBackdrop').addEventListener('click', closeDrawers);
    q('#btnCloseCrewDrawer').addEventListener('click', closeDrawers);
    q('#btnCloseResDrawer').addEventListener('click', closeDrawers);
    q('#btnCloseDispDrawer').addEventListener('click', closeDrawers);
    q('#modalBackdrop').addEventListener('click', closeAuditModal);
    q('#btnCloseAudit').addEventListener('click', closeAuditModal);
    q('#btnAuditBack').addEventListener('click', function () {
      closeAuditModal();
      var firstRed = q('#chainBox .action-card.sev-missed');
      if (firstRed) firstRed.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    q('#btnAuditForceCopy').addEventListener('click', function () {
      closeAuditModal();
      executeCopyUnified();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!q('#auditModal').hidden) { closeAuditModal(); return; }
        closeDrawers();
      }
    });

    // 待機抽屜事件
    q('#resStation').addEventListener('input', renderResourceDrawer);
    q('#resTime').addEventListener('change', function () {
      var norm = CORE.normalizeTime24(this.value, true);
      if (norm) this.value = norm;
      renderResourceDrawer();
    });
    q('#btnAddStandby').addEventListener('click', addManualStandby);

    // 單車處置（3 句人話）事件
    qa('input[name="dispMode"], input[name="dispSpecialSide"], #dispStartFrom, #dispOtherCancel').forEach(function (el) {
      el.addEventListener('change', function () { syncDispFormVisibility(); renderDispPreview(); });
    });
    ['#dispCutStation', '#dispReturnTrain', '#dispPrepMin', '#dispSplitStation'].forEach(function (sel) {
      var el = q(sel);
      if (el) {
        el.addEventListener('input', function () { syncDispFormVisibility(); renderDispPreview(); });
        el.addEventListener('change', function () { syncDispFormVisibility(); renderDispPreview(); });
      }
    });
    q('#btnSaveDisp').addEventListener('click', saveDispFromDrawer);
    q('#btnClearDisp').addEventListener('click', function () { clearTrainDisp(activeDispTrain); });

    // 批量模擬（ETR ＋ 統一延誤）事件
    q('#btnClearSim').addEventListener('click', clearAllSimulation);
    q('#simPop').addEventListener('toggle', function () {
      if (this.open) {
        var et = q('#etrTime');
        if (et && !et.value && state.timeTo) et.value = state.timeTo;
        renderEtrPreview();
      }
    });
    ['#etrTime', '#etrHeadway', '#etrPerDir'].forEach(function (sel) {
      var el = q(sel);
      if (el) { el.addEventListener('input', renderEtrPreview); el.addEventListener('change', renderEtrPreview); }
    });
    qa('[data-etr-hw]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        q('#etrHeadway').value = String(Number(this.getAttribute('data-etr-hw')) || 8);
        renderEtrPreview();
      });
    });
    q('#btnApplyEtr').addEventListener('click', applyEtrDelays);
    q('#btnApplyAll').addEventListener('click', function () { applyAllDelays(); });
    qa('.pbtn[data-bulk-set]').forEach(function (btn) {
      btn.addEventListener('click', function () { applyAllDelays(Number(this.getAttribute('data-bulk-set'))); });
    });

    // TDX 同步
    q('#btnTdxSync').addEventListener('click', function () { syncTdxLive({ silent: true }); });
    q('#tdxInterval').addEventListener('change', function () { setTdxInterval(this.value); });
    q('#liveMinDelay').addEventListener('change', function () {
      readForm(); saveScenario(); renderFormSummary();
      if (state.mode === 'live' && state.results && state.crew) computeAndRender();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.tdx.intervalMin > 0 && (Date.now() - (state.tdx.lastSyncMs || 0)) >= state.tdx.intervalMin * 60000) {
        syncTdxLive({ silent: true });
      }
    });

    // 篩選與重點狀態列連動
    qa('#chainFilters .fbtn').forEach(function (btn) {
      btn.addEventListener('click', function () { setChainFilter(this.getAttribute('data-filter')); });
    });
    qa('.focus-pill[data-kpi-filter]').forEach(function (pill) {
      pill.addEventListener('click', function () {
        var f = this.getAttribute('data-kpi-filter');
        setChainFilter(f === state.chainFilter ? 'all' : f);
      });
    });

    q('#bufferMin').addEventListener('change', function () { readForm(); saveScenario(); renderFormSummary(); recalcChain(); });
    q('#direction').addEventListener('change', function () {
      readForm(); saveScenario(); renderFormSummary();
      if (state.results && state.crew) computeAndRender();
    });

    function bindTimeInput(sel, key, allow2400) {
      var el = q(sel);
      if (!el) return;
      el.addEventListener('input', function () { this.classList.remove('input-invalid'); });
      function commit() {
        var val = syncTimeField(sel, allow2400);
        state[key] = val;
        if (key === 'timeTo') state.timeToTouched = true;
        else if (key === 'timeFrom' && !state.timeToTouched && CORE.normalizeTime24(val, false)) {
          var nextEnd = addMinutes24(val, 60);
          state.timeTo = nextEnd; q('#timeTo').value = nextEnd; q('#timeTo').classList.remove('input-invalid');
        }
        saveScenario(); renderFormSummary();
      }
      el.addEventListener('change', commit);
      el.addEventListener('blur', commit);
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); runQuery(); } });
    }
    bindTimeInput('#timeFrom', 'timeFrom', false);
    bindTimeInput('#timeTo', 'timeTo', true);
    qa('.time-qbtn[data-dur-add]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var add = Number(this.getAttribute('data-dur-add')) || 0;
        var baseStr = CORE.normalizeTime24(q('#timeFrom').value, false) || nowTaipeiHM();
        q('#timeFrom').value = baseStr; q('#timeFrom').classList.remove('input-invalid'); state.timeFrom = baseStr;
        var endStr = addMinutes24(baseStr, add);
        q('#timeTo').value = endStr; q('#timeTo').classList.remove('input-invalid'); state.timeTo = endStr;
        state.timeToTouched = true; saveScenario(); renderFormSummary();
      });
    });

    qa('input[name="queryMode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        state.mode = this.value; state.results = null; state.trainDelayTouched = false;
        setFormCollapsed(false); applyModeToForm(); saveScenario(); renderInboundAlerts();
        setWarn([]); setStats('–', '–', '–', '–', 0);
        q('#trainBody').innerHTML = '<tr class="placeholder"><td colspan="4">請設定條件後按「查詢」。</td></tr>';
        q('#chainBox').innerHTML = '<p class="placeholder">請設定條件後按「查詢」。</p>';
        q('#trainSummary').hidden = true; q('#trainSummary').innerHTML = '';
        setActionButtonsEnabled(false);
        if (state.mode === 'train') q('#trainNo').focus();
      });
    });
    q('#trainNo').addEventListener('change', function () {
      state.trainInput = this.value; state.trainDelayTouched = false; saveScenario(); renderFormSummary();
    });
    q('#trainNo').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); runQuery(); } });
    q('#trainDelay').addEventListener('change', function () { setTrainDelay(this.value); });
    qa('.tqbtn').forEach(function (btn) {
      btn.addEventListener('click', function () { setTrainDelay((parseInt(q('#trainDelay').value, 10) || 0) + Number(this.getAttribute('data-train-add'))); });
    });
  }

  function init() {
    renderDateLine();
    bindEvents();
    loadScenario();
    loadTdxQuota();
    applyScenarioToForm();
    renderTdxBar();
    updateResourceButtonBadge();
    scheduleTdxTimer();
    setWarn([]);
    q('#trainBody').innerHTML = '<tr class="placeholder"><td colspan="4">請設定條件後按「查詢」。</td></tr>';
    q('#chainBox').innerHTML = '<p class="placeholder">請設定條件後按「查詢」。</p>';

    loadTimetable().then(function () {
      if (state.ttError) { setWarn([state.ttError], true); return; }
      var scFrom = state.from, scTo = state.to;
      initStationCombos();
      if (scFrom && comboFrom) comboFrom.setValue(scFrom);
      if (scTo && comboTo) comboTo.setValue(scTo);
      state.from = comboFrom ? comboFrom.getValue() : state.from;
      state.to = comboTo ? comboTo.getValue() : state.to;
      renderFormSummary();
      q('#btnQuery').disabled = false;
      loadCrewSegments(function (d, t) { setStatus('預載班表… ' + d + '/' + t + ' 批'); }).then(function () {
        setStatus('');
        populateTrainDatalist();
        populateResourceDatalists();
        updateResourceButtonBadge();
      }).catch(function (e) {
        setStatus('');
        setWarn(['無法預載當日班表（按「查詢」會再試一次）：' + e.message], true);
      });
    });
  }

  init();
  window.__AFFECTED_READY__ = true;
})();
