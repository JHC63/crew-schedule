#!/usr/bin/env node
// ============================================================
// test/run-affected-page.js——受影響列車「頁面測試」（affected-plan.md §14 頁面測試）
// 比照 test/build-preview.ps1 模式（fetch mock 攔 API＋固定資料），但用 Node 組頁與執行：
//   1. 讀 docs/affected.html 本體，內嵌合成 fixture（日期依執行當天的「台北今天」動態算，
//      車長姓名為虛構，不含真實個資）
//   2. fetch mock：bootstrap／staffSchedule 由 fixture 即時組回應（不依賴批次切分）
//   3. 自動按「查詢」，跑 self-test（查詢結果／延誤快速鍵／緩衝即時重算／推估開關／
//      只看不足／localStorage 情境／無時刻表警告／CSV・列印按鈕）
//   4. headless Chrome --dump-dom → 檢查 <title>AFF PAGE ALL PASSED</title>
// 跑法：node test\run-affected-page.js
// 產物：test/_affected-test.html（.gitignore 排除）
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT_HTML = path.join(__dirname, '_affected-test.html');
const DOM_OUT = process.env.TEMP + '/opencode/affected-test-dom.html';

// ---------- 合成資料（站序 pos 沿線遞增；姓名虛構） ----------
const STATIONS = [
  { id: '1000', name: '台北', pos: 0, inStationTable: true },
  { id: '3300', name: '臺中', pos: 1, inStationTable: true },
  { id: '3360', name: '彰化', pos: 2, inStationTable: true },
  { id: '3410', name: '員林', pos: 3, inStationTable: true },
  { id: '4080', name: '嘉義', pos: 4, inStationTable: true },
  { id: '4400', name: '高雄', pos: 5, inStationTable: true },
  { id: '7000', name: '花蓮', pos: 6, inStationTable: false },
  { id: '7230', name: '頭城', pos: 7, inStationTable: false }
];
function stopsMin(arr) { return arr; }
// 車次（分鐘數在頁面內依「今天」轉 ms；這裡直接存分鐘）
const TRAINS = [
  // 101 南下：臺中 13:10 → 彰化 14:10 → 嘉義 15:10
  { no: '101', type: '自強', typeCode: '11', headsign: '往嘉義', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3300', 790, 790], ['3360', 850, 850], ['4080', 910, 910]] },
  // 201 南下：臺中 13:30 → 員林 14:40 → 嘉義 15:50（彰化不停靠 → 推估 ≈14:05）
  { no: '201', type: '區間', typeCode: '6', headsign: '往嘉義', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3300', 810, 810], ['3410', 880, 882], ['4080', 950, 950]] },
  // 102 北上：嘉義 14:20 → 彰化 15:20 → 台北 16:20
  { no: '102', type: '自強', typeCode: '11', headsign: '往台北', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4080', 860, 860], ['3360', 920, 920], ['1000', 980, 980]] },
  // 301 南下：彰化 14:00 → 嘉義 15:00
  { no: '301', type: '區間', typeCode: '6', headsign: '往嘉義', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3360', 840, 840], ['4080', 900, 900]] },
  // 303 北上：嘉義 15:14 → 彰化 16:30 → 台北 17:40
  { no: '303', type: '區間', typeCode: '6', headsign: '往台北', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4080', 914, 914], ['3360', 990, 990], ['1000', 1060, 1060]] },
  // 401 南下：台北 13:00 → 臺中 14:00 → 彰化 15:00 → 嘉義 16:00
  // 唯一車長阿明在臺中（進入端前）下車 → 全車未受影響 → 整列不列（2026/11/27 使用者定案）
  { no: '401', type: '區間', typeCode: '6', headsign: '往嘉義', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['1000', 780, 780], ['3300', 840, 840], ['3360', 900, 900], ['4080', 960, 960]] },
  // 501 跨夜：高雄 23:00 → 嘉義 23:57(+1 00:17) → 彰化(+1 01:20)——時段外，不會入選
  { no: '501', type: '區間', typeCode: '6', headsign: '往台北', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '在嘉義跨日。',
    stops: [['4400', 1380, 1380], ['4080', 1437, 1457], ['3360', 1520, 1522]] },
  // 114 順向：高雄 07:30 → 嘉義 09:24/09:26 → 彰化 10:28/10:30 → 臺中 11:49
  // 指定車次三段交接（A/11→A/23→A/9）；時段外，不影響起訖統計
  { no: '114', type: '自強', typeCode: '11', headsign: '往臺中', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4400', 450, 450], ['4080', 564, 566], ['3360', 628, 630], ['3300', 709, 709]] },
  // 114 三位車長的下一班（時段外；用來驗證「完整影響鏈」）
  { no: '121', type: '區間', typeCode: '6', headsign: '往彰化', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4080', 575, 575], ['3360', 620, 620]] },
  { no: '123', type: '區間', typeCode: '6', headsign: '往臺中', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3360', 645, 645], ['3300', 690, 690]] },
  { no: '125', type: '區間', typeCode: '6', headsign: '往臺北', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3300', 735, 735], ['1000', 810, 810]] },
  // 2274 順向（時段外）：嘉義 19:56 → 員林 20:40 → 彰化 21:20（測值乘＋便乘混合）
  { no: '2274', type: '區間', typeCode: '6', headsign: '往彰化', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4080', 1196, 1196], ['3410', 1240, 1241], ['3360', 1280, 1280]] },
  // 191 逆向（時段外）：彰化 07:55 → 嘉義 08:43（測純便乘）
  { no: '191', type: '自強', typeCode: '11', headsign: '往嘉義', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['3360', 475, 475], ['4080', 523, 523]] },
  // 270 順向跨東線（時段外）：嘉義 05:52 → 彰化 07:03/07:05 → 台北 09:59 → 頭城 11:14 → 花蓮 12:53
  { no: '270', type: '自強', typeCode: '3', headsign: '往花蓮', extraTrain: false,
    serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 }, note: '',
    stops: [['4080', 352, 352], ['3360', 423, 425], ['1000', 596, 599], ['7230', 674, 676], ['7000', 773, 773]] }
];
// 車長值乘（name 虛構；title 為班表原始車次字串）
const CREW = [
  { name: '小林', group: 'A', label: '067-1', segs: [
    { title: '301', station: '彰化', toStation: '嘉義', dep: 840, arr: 900 },
    { title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 }
  ] },
  { name: '大華', group: 'B', label: '068-2', segs: [
    { title: '102', station: '嘉義', toStation: '彰化', dep: 860, arr: 920 }
  ] },
  { name: '阿美', group: 'C', label: '069-1', segs: [
    { title: '201', station: '員林', toStation: '嘉義', dep: 880, arr: 950 }
  ] },
  { name: '陳強', group: 'B', label: '070-1', segs: [
    { title: '303', station: '彰化', toStation: '台北', dep: 990, arr: 1060 },
    { title: '321', station: '台北', toStation: '高雄', dep: 1440 + 360, arr: 1440 + 520 }   // 隔日 → crossnight
  ] },
  { name: '阿國', group: 'A', label: '071-1', segs: [
    { title: '501', station: '高雄', toStation: '嘉義', dep: 1380, arr: 1457 },
    { title: '501', station: '嘉義', toStation: '彰化', dep: 1460, arr: 1520 }
  ] },
  { name: '志明', group: 'A', label: '072-1', segs: [
    { title: '115A', station: '七堵', toStation: '基隆', dep: 462, arr: 474 }   // 時刻表查不到 → 警告
  ] },
  { name: '阿忠', group: 'D', label: '073-1', segs: [
    { title: '101', station: '彰化', toStation: '嘉義', dep: 850, arr: 910 }
  ] },
  // 401 的唯一車長：臺中下車（進入端彰化之前）→ 未受影響 → 401 整列不列
  { name: '阿明', group: 'D', label: '074-1', segs: [
    { title: '401', station: '台北', toStation: '臺中', dep: 780, arr: 840 }
  ] },
  // 114 三段交接：小葉→小陳→小周，各自再追下一個班（指定車次完整影響鏈）
  { name: '小葉', group: 'A', label: '114-1', segs: [
    { title: '114', station: '高雄', toStation: '嘉義', dep: 450, arr: 564 },
    { title: '121', station: '嘉義', toStation: '彰化', dep: 575, arr: 620 }
  ] },
  { name: '小陳', group: 'A', label: '114-2', segs: [
    { title: '114', station: '嘉義', toStation: '彰化', dep: 566, arr: 628 },
    { title: '123', station: '彰化', toStation: '臺中', dep: 645, arr: 690 }
  ] },
  { name: '小周', group: 'A', label: '114-3', segs: [
    { title: '114', station: '彰化', toStation: '臺中', dep: 630, arr: 709 },
    { title: '125', station: '臺中', toStation: '臺北', dep: 735, arr: 810 }
  ] },
  // 2274 值乘＋便乘混合（便乘早下車但不可誤判為第 1 段或交接不一致）
  { name: '阿德', group: 'A', label: '010-1', segs: [
    { title: '2274', station: '嘉義', toStation: '彰化', dep: 1196, arr: 1280 }
  ] },
  { name: '阿哲', group: 'A', label: '007-1', segs: [
    { title: '2274便', station: '嘉義', toStation: '員林', dep: 1196, arr: 1240 }
  ] },
  // 191 純便乘＋7801 貨車（不在 TRAINS，測 Schedule_S 即時補列）
  { name: '阿豪', group: 'B', label: '031-2', segs: [
    { title: '7801', station: '彰化', toStation: '嘉義', dep: 303, arr: 464 }
  ] },
  { name: '阿傑', group: 'A', label: '007-2', segs: [
    { title: '191便', station: '彰化', toStation: '嘉義', dep: 475, arr: 523 },
    { title: '125', station: '嘉義', toStation: '彰化', dep: 560, arr: 620 }
  ] },
  { name: '阿欣', group: 'A', label: '007-3', segs: [
    { title: '270', station: '嘉義', toStation: '花蓮', dep: 352, arr: 773 }
  ] }
];
const STAFF = CREW.map(function (c) { return { name: c.name, group: c.group }; });

// ---------- 組頁（CSS／core／affected 全部內嵌，避免相對路徑問題） ----------
const html = fs.readFileSync(path.join(ROOT, 'docs', 'affected.html'), 'utf8');
let body = html.replace(/^[\s\S]*?<body>/, '<body>').replace(/<\/body>[\s\S]*$/, '');
body = body.split('<script src="config.js"></script>').join('');
body = body.split('<script src="affected-core.js"></script>').join('');
body = body.split('<script src="affected.js"></script>').join('');
const cssText = fs.readFileSync(path.join(ROOT, 'docs', 'affected.css'), 'utf8');
const coreText = fs.readFileSync(path.join(ROOT, 'docs', 'affected-core.js'), 'utf8');
const appText = fs.readFileSync(path.join(ROOT, 'docs', 'affected.js'), 'utf8');
const inlineCss = '<style>\n' + cssText + '\n</style>';
const inlineScripts = '<script>\n' + coreText + '\n</script>\n<script>\n' + appText + '\n</script>';

const fixtureScript = `<script>
window.__FIX__ = {
  stations: ${JSON.stringify(STATIONS)},
  trains: ${JSON.stringify(TRAINS)},
  crew: ${JSON.stringify(CREW)},
  staff: ${JSON.stringify(STAFF)}
};
</script>`;

const mockScript = `<script>
window.APP_CONFIG = { API_URL: 'mock://local', TIMETABLE_VERSION: 'test' };
window.__ERRORS__ = [];
window.onerror = function (msg, src, line) {
  window.__ERRORS__.push(msg + ' @' + line);
  var box = document.querySelector('#preview-errors');
  if (box) { box.hidden = false; box.textContent = window.__ERRORS__.join('\\n'); }
  return false;
};
(function () {
  var realFetch = window.fetch.bind(window);
  function taipeiTodayIso() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function todayStartMs() { return new Date(taipeiTodayIso() + 'T00:00:00+08:00').getTime(); }
  function resp(obj) { return new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'text/plain' } }); }
  window.__TDX_PAYLOAD__ = {
    UpdateTime: '2026-12-07T14:25:10+08:00',
    SrcUpdateTime: '2026-12-07T14:25:00+08:00',
    TrainLiveBoards: []
  };
  window.fetch = function (url, opts) {
    if (/TrainLiveBoard/.test(String(url))) {
      return new Promise(function (r) {
        setTimeout(function () { r(resp(window.__TDX_PAYLOAD__)); }, 5);
      });
    }
    if (/timetable\\.json/.test(String(url))) {
      // timetable 由測試頁內嵌（見下方 __TT__），攔下來不走網路
      return Promise.resolve(resp(window.__TT__ENVELOPE__));
    }
    var body;
    try { body = JSON.parse(opts && opts.body || '{}'); } catch (e) { body = {}; }
    if (body.action === 'bootstrap') {
      return new Promise(function (r) {
        setTimeout(function () {
          r(resp({ ok: true, data: {
            today: taipeiTodayIso(), nowMs: Date.now(), baseDate: '2026-07-01', maxDays: 14,
            staff: window.__FIX__.staff, stations: [], stationKms: {}, groups: ['A', 'B', 'C']
          } }));
        }, 5);
      });
    }
    if (body.action === 'allSchedules') {
      return Promise.resolve(resp({ ok: true, data: {
        date: taipeiTodayIso(), weekday: '三', count: 2,
        schedules: [
          { group: 'A', index: 40, number: '預備1', train: '預備班', on: '08:00', off: '20:00', onMin: 480, offMin: 1200, staff: { name: '阿備', group: 'A' } },
          { group: '日管', index: 1, number: '日管1', train: '待命內勤', on: '08:00', off: '17:00', onMin: 480, offMin: 1020, staff: { name: '王內勤', group: '日管' } }
        ]
      } }));
    }
    if (body.action === 'staffSchedule') {
      var names = (body.payload && body.payload.names) || [];
      var reqDates = (body.payload && body.payload.dates) || [taipeiTodayIso()];
      var staffsToday = [];
      var staffsTmr = [];
      names.forEach(function (n) {
        var c = window.__FIX__.crew.find(function (x) { return x.name === n; });
        if (!c) return;
        var t0 = todayStartMs();
        var segs = c.segs.map(function (s) {
          return {
            kind: 'train', title: s.title, subtitle: s.station + ' → ' + s.toStation,
            station: s.station, toStation: s.toStation,
            startMs: t0 + s.dep * 60000, endMs: t0 + s.arr * 60000,
            start: '', end: '', endDayOffset: s.arr >= 1440 ? 1 : 0
          };
        });
        if (c.name === '小林') {
          segs.unshift({ kind: 'report', title: '報到', subtitle: '彰化', station: '彰化', startMs: t0 + 810 * 60000, endMs: t0 + 840 * 60000, start: '13:30', end: '14:00', endDayOffset: 0, note: '' });
          segs.push({ kind: 'rest', title: '非值乘', subtitle: '彰化', station: '彰化', startMs: t0 + 720 * 60000, endMs: t0 + 835 * 60000, start: '12:00', end: '13:55', endDayOffset: 0, note: '下一班 301' });
          segs.sort(function (a, b) { return a.startMs - b.startMs; });
        }
        staffsToday.push({
          staff: { name: c.name, group: c.group },
          label: c.label, kind: 'work', workName: '',
          summary: c.segs.length ? (Math.floor(c.segs[0].dep / 60) + ':00') : '',
          segments: segs
        });
        if (c.name === '小林') {
          staffsTmr.push({
            staff: { name: c.name, group: c.group },
            label: '067-2', kind: 'work', workName: '',
            segments: [{
              kind: 'train', title: '102', subtitle: '斗六 → 彰化',
              station: '斗六', toStation: '彰化',
              startMs: t0 + (1440 + 297) * 60000, endMs: t0 + (1440 + 338) * 60000,
              start: '04:57', end: '05:38', endDayOffset: 0
            }]
          });
        }
      });
      var daysOut = [{ date: reqDates[0] || taipeiTodayIso(), weekday: '三', staffs: staffsToday }];
      if (reqDates.length > 1) {
        daysOut.push({ date: reqDates[1], weekday: '四', staffs: staffsTmr });
      }
      return new Promise(function (r) {
        setTimeout(function () {
          r(resp({ ok: true, data: {
            mode: 'detail',
            days: daysOut,
            missing: [],
            staffs: staffsToday.map(function (s) { return { name: s.staff.name, group: s.staff.group }; })
          } }));
        }, 8);
      });
    }
    return Promise.resolve(resp({ ok: false, error: 'page-test mock：未知 action ' + body.action }));
  };
})();
</script>`;

const ttScript = `<script>
// 內嵌時刻表（不走網路；分鐘數直接用）
window.__TT__ENVELOPE__ = {
  meta: {
    generatedAt: new Date().toISOString(),
    srcUpdateTime: '2026-11-24T13:51:48+08:00',
    effectiveDate: '2026-07-01', expireDate: '2026-12-31'
  },
  stations: window.__FIX__.stations,
  trains: window.__FIX__.trains
};
</script>`;

const selftestScript = `<script>
(function () {
  'use strict';
  // 自動按「查詢」（不自動填時段迄——先測預設空值與防呆，再由測試步驟填入 14:00–16:00 查詢）
  var R = [];
  function q(s) { return document.querySelector(s); }
  function T(name, cond, detail) { R.push({ name: name, ok: !!cond, detail: detail || '' }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function stats() {
    return { t: q('#statTrains').textContent, c: q('#statCrew').textContent, s: q('#statShort').textContent };
  }
  function chainText() { return (q('#chainBox').textContent || '').replace(/\\s+/g, ''); }
  function trainRows() { return document.querySelectorAll('#trainBody tr:not(.placeholder)').length; }
  function findRow(no) {
    var rows = document.querySelectorAll('#trainBody tr');
    for (var i = 0; i < rows.length; i++) {
      var b = rows[i].querySelector('.c-no b');
      if (b && b.textContent === no) return rows[i];
    }
    return null;
  }
  function clickQuick(no, add) {
    var row = findRow(no);
    if (!row) throw new Error('找不到車次列 ' + no);
    row.querySelector('.qbtn[data-add="' + add + '"]').click();
  }
  function setVal(sel, v) {
    var el = q(sel);
    el.value = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function setChecked(sel, v) {
    var el = q(sel);
    el.checked = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function setMode(m) {
    var r = q('input[name="queryMode"][value="' + m + '"]');
    r.checked = true;
    r.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function comboPick(sel, text) {
    var el = q(sel);
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    var list = q(sel === '#fromStation' ? '#fromList' : '#toList');
    var opt = list.querySelector('[role="option"]');
    if (opt) opt.click();
    return !!opt;
  }
  function chainBlockText(name) {
    var blocks = document.querySelectorAll('.chain-block');
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].getAttribute('data-name') === name) {
        return (blocks[i].textContent || '').replace(/\\s+/g, '');
      }
    }
    return '';
  }

  function run(done) {
    var steps = [];
    function step(name, fn) { steps.push({ name: name, fn: fn }); }

    step('頁面就緒', function () {
      T('S01 __AFFECTED_READY__', window.__AFFECTED_READY__ === true);
      T('S02 零 JS 錯誤', window.__ERRORS__.length === 0, window.__ERRORS__.join('；'));
      T('S03 精簡介面已移除推估／只看不足勾選框與時刻表 meta 列',
        !q('#includePass') && !q('#onlyShort') && !q('#ttMeta'));
      T('S04 起站 combobox 未鎖定、點一下列 6 站', (function () {
        var el = q('#fromStation');
        el.click();
        var n = document.querySelectorAll('#fromList [role="option"]').length;
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return el.disabled === false && el.getAttribute('role') === 'combobox' && n === 6;
      })());
      T('S05 預設 彰化→嘉義（combobox＋hidden 站碼）',
        q('#fromStation').value === '彰化' && q('#toStation').value === '嘉義' &&
        q('#fromStationId').value === '3360' && q('#toStationId').value === '4080');
      T('S05b 時段採 24H 文字欄：時段起預設現在時間、時段迄自動＋1 小時', (function () {
        var f = q('#timeFrom').value, t = q('#timeTo').value;
        var mF = /^([01]\\d|2[0-3]):([0-5]\\d)$/.exec(f);
        var mT = /^(?:([01]\\d|2[0-3]):([0-5]\\d)|(24):(00))$/.exec(t);
        if (!mF || !mT) return false;
        var minF = Number(mF[1]) * 60 + Number(mF[2]);
        var minT = mT[3] ? 1440 : (Number(mT[1]) * 60 + Number(mT[2]));
        return q('#timeFrom').type === 'text' && q('#timeTo').type === 'text' &&
          minT === Math.min(1440, minF + 60);
      })(), 'from=' + q('#timeFrom').value + ' to=' + q('#timeTo').value);
      // 尚未手動改時段迄前，改時段起（1400）→ 自動補 14:00 且時段迄自動跟進＋1 小時＝15:00
      setVal('#timeFrom', '1400');
      T('S05c 改時段起 1400 自動補成 14:00 並聯動時段迄為 15:00',
        q('#timeFrom').value === '14:00' && q('#timeTo').value === '15:00',
        q('#timeFrom').value + '-' + q('#timeTo').value);
      // 防呆 1：手動清空時段迄按查詢 → 阻擋＋提示＋紅框
      setVal('#timeTo', '');
      q('#btnQuery').click();
      T('S05d 清空時段迄按查詢觸發防呆提示與紅框',
        (q('#warnBox').textContent || '').indexOf('請輸入時段迄') >= 0 &&
        q('#timeTo').classList.contains('input-invalid'),
        q('#warnBox').textContent);
      // 防呆 2：輸入錯誤格式 25:99 → 阻擋提示
      setVal('#timeTo', '25:99');
      q('#btnQuery').click();
      T('S05e 非法 24H 格式（25:99）觸發防呆提示',
        (q('#warnBox').textContent || '').indexOf('時段迄格式錯誤') >= 0 &&
        q('#timeTo').classList.contains('input-invalid'),
        q('#warnBox').textContent);
      // 快捷鈕：點 +2時 → 16:00，之後改時段起 17:00 不蓋掉手動時段迄並觸發起>=迄防呆
      q('.time-qbtn[data-dur-add="120"]').click();
      setVal('#timeFrom', '17:00');
      q('#btnQuery').click();
      T('S05f 點 +2時 填 16:00，手動改時段起 17:00 不覆蓋時段迄且觸發起>=迄防呆',
        q('#timeTo').value === '16:00' &&
        (q('#warnBox').textContent || '').indexOf('時段起必須早於時段迄') >= 0,
        q('#timeFrom').value + '-' + q('#timeTo').value + ' ' + q('#warnBox').textContent);
      // 設回 14:00–16:00 進行後續正式查詢測試
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });
    step('自動查詢結果', function () {
      var s = stats();
      T('S06 受影響車次＝5（101/102/201/301/303）', s.t === '5', '實際 ' + s.t);
      T('S06b 401 全車未受影響 → 整列不列（不出現「（無）」）',
        !findRow('401') && q('#trainBody').textContent.indexOf('（無）') < 0,
        findRow('401') ? '401 仍列出' : '');
      T('S07 受影響車長＝5（小林/大華/阿美/陳強/阿忠）', s.c === '5', '實際 ' + s.c);
      T('S08 緩衝不足＝0', s.s === '0', '實際 ' + s.s);
      T('S09 301 列存在且逆向（彰化→嘉義 14:00→15:00）', (function () {
        var row = findRow('301');
        return row && row.textContent.indexOf('逆向') >= 0 &&
          row.textContent.indexOf('14:00') >= 0 && row.textContent.indexOf('15:00') >= 0;
      })());
      T('S10 201 進入為推估（~14:05）', (function () {
        var row = findRow('201');
        return row && /~14:05/.test(row.innerHTML);
      })());
      T('S11 102 為順向（進入＝嘉義 14:20）', (function () {
        var row = findRow('102');
        return row && row.textContent.indexOf('順向') >= 0 && row.textContent.indexOf('14:20') >= 0;
      })());
      T('S12 無時刻表警告含 115A', (q('#warnBox').textContent || '').indexOf('115A') >= 0);
      T('S13 無時刻表警告不含 501（有時刻表）', (q('#warnBox').textContent || '').indexOf('501') < 0);
      T('S14 影響鏈僅列有下一班者＝2 塊（小林 301→303、陳強 303→跨日；末班大華／阿美／阿忠不列）',
        document.querySelectorAll('.chain-block').length === 2,
        '實際 ' + document.querySelectorAll('.chain-block').length);
      T('S15 小林鏈顯示班別 067-1', chainText().indexOf('067-1') >= 0);
      T('S16 末班車長大華保留於左側車次表並標「無下一班」，且不出現於影響鏈',
        findRow('102').textContent.indexOf('大華') >= 0 &&
        findRow('102').textContent.indexOf('無下一班') >= 0 &&
        chainText().indexOf('大華') < 0);
      T('S17 陳強鏈＝跨日需人工確認', chainText().indexOf('跨日，需人工確認') >= 0);
      T('S18 CSV／列印按鈕解鎖', q('#btnCsv').disabled === false && q('#btnPrint').disabled === false);
    });
    step('延誤快速鍵＋緩衝重算', function () {
      clickQuick('301', 5);          // 小林鏈：緩衝 14−5 = 9 → 不足
      T('S19 +5 後 statShort＝1', stats().s === '1', '實際 ' + stats().s);
      T('S20 小林鏈顯示緩衝 9 分（不足）', chainText().indexOf('緩衝時間9分') >= 0 && chainText().indexOf('不足') >= 0);
      T('S21 301 列延誤欄同步為 5', findRow('301').querySelector('.delay-input').value === '5');
      clickQuick('301', 10);         // 累計 15 → 緩衝 −1 → 趕不上
      T('S22 +10（累計15）後鏈顯示趕不上', chainText().indexOf('趕不上') >= 0);
      T('S23 statShort 仍＝1（不足＋趕上都計入）', stats().s === '1', '實際 ' + stats().s);
      setVal('#bufferMin', '60');    // 緩衝改了即時重算（§12）
      T('S24 緩衝 60 後 301 延誤 15 仍趕不上', chainText().indexOf('趕不上') >= 0);
      setVal('#bufferMin', '10');
      // 清除所有延誤
      q('#btnClearDelays').click();
      T('S25 清除後 statShort＝0', stats().s === '0', '實際 ' + stats().s);
      T('S26 清除後 301 延誤欄歸零', findRow('301').querySelector('.delay-input').value === '0');
      // 套用到所有篩選車次
      setVal('#bulkDelay', '20');
      q('#btnApplyAll').click();
      T('S27 全部套用 20 後 301/303 延誤欄皆 20', findRow('301').querySelector('.delay-input').value === '20' &&
        findRow('303').querySelector('.delay-input').value === '20');
      q('#btnClearDelays').click();
    });
    step('影響狀態欄對齊與膠囊篩選', function () {
      var r301 = findRow('301');
      var r201 = findRow('201');
      T('S28 車長欄只放車長、影響狀態欄放「受影響／上車延誤」（不再出現矛盾的「正常」）',
        !!r301 &&
        r301.querySelector('.c-crew').textContent.indexOf('受影響') < 0 &&
        r301.querySelector('.c-status').textContent.indexOf('受影響') >= 0 &&
        r301.querySelector('.c-status').textContent.indexOf('正常') < 0);
      T('S29 通過列車 201 在時間欄顯示「通過推估」而非擠在狀態欄',
        !!r201 && r201.querySelector('.c-time').textContent.indexOf('通過推估') >= 0);
      clickQuick('301', 10);               // 只延誤 301 → 小林鏈：緩衝 14−10=4 → 不足
      q('#chainFilters .fbtn[data-filter="short"]').click();
      T('S30 點「不足」篩選膠囊 → 影響鏈 1 個區塊（小林）', document.querySelectorAll('.chain-block').length === 1 &&
        chainText().indexOf('小林') >= 0,
        '實際 ' + document.querySelectorAll('.chain-block').length);
      T('S31 表內影響狀態欄顯示緩衝不足警訊',
        findRow('301').querySelector('.c-status').textContent.indexOf('緩衝 4分') >= 0);
      q('#chainFilters .fbtn[data-filter="all"]').click();
      q('#btnClearDelays').click();
    });
    step('車長姓名點選跳影響鏈', function () {
      var link = findRow('301').querySelector('.crew-link');
      T('S35 受影響車長是可點按鈕（小林/301）', !!link &&
        link.getAttribute('data-name') === '小林' && link.getAttribute('data-train') === '301' &&
        link.getAttribute('data-group') === 'A');
      link.click();
      var blk = document.querySelector('.chain-block.chain-flash');
      T('S36 點按後對應影響鏈區塊顯目顯示', !!blk &&
        blk.getAttribute('data-name') === '小林' && blk.getAttribute('data-train') === '301');
      q('#chainFilters .fbtn[data-filter="short"]').click();   // 無延誤 → 全部被過濾
      T('S36b 篩選不足開啟後區塊被過濾', document.querySelectorAll('.chain-block').length === 0);
      findRow('301').querySelector('.crew-link').click();   // 點按 → 自動解除過濾
      T('S37 過濾時點按車長會自動解除過濾並顯示', !!document.querySelector('.chain-block.chain-flash') &&
        q('#chainFilters .fbtn[data-filter="all"]').classList.contains('active'));
    });
    step('localStorage 情境', function () {
      var raw = null;
      try { raw = localStorage.getItem('crew-schedule:affected:v1'); } catch (e) {}
      T('S32 情境已存 localStorage', !!raw);
      var sc = null;
      try { sc = JSON.parse(raw); } catch (e) {}
      T('S33 情境含 buffer/delays/from/to', !!(sc && sc.buffer != null && sc.delays && sc.from && sc.to));
      T('S34 情境日期＝今天', !!(sc && sc.date === q('#dateLine').textContent.match(/(\\d{4})\\/(\\d{2})\\/(\\d{2})/)[0].split('/').join('-')));
    });
    step('起訖站 combobox（2026/11/26：自刻、台北→臺北）', function () {
      T('S38 起站／迄站 combobox 未鎖定', q('#fromStation').disabled === false && q('#toStation').disabled === false);
      T('S38b 輸入「台北」可選到「臺北」', comboPick('#fromStation', '台北') && q('#fromStationId').value === '1000',
        'hidden=' + q('#fromStationId').value);
      var sc2 = null;
      try { sc2 = JSON.parse(localStorage.getItem('crew-schedule:affected:v1')); } catch (e) {}
      T('S39 換站後情境同步（from＝1000）', !!sc2 && sc2.from === '1000', sc2 && sc2.from);
      comboPick('#fromStation', '彰化');   // 還原
    });
    step('指定車次：切換模式', function () {
      setMode('train');
      T('S40 切到指定車次：起訖欄隱藏、車次欄顯示',
        q('#fromStation').closest('.field').hidden === true &&
        q('#trainNo').closest('.field').hidden === false);
      setVal('#trainNo', '114');
      q('#btnQuery').click();
    });
    step('指定車次 114：乘務區段', function () {
      var s = stats();
      T('S41 乘務區段＝3／車長＝3／不足＝0', s.t === '3' && s.c === '3' && s.s === '0',
        '實際 ' + s.t + '/' + s.c + '/' + s.s);
      T('S42 統計標籤改「乘務區段」', q('#statTrainsLabel').textContent === '乘務區段');
      T('S42b 標題與表頭不含「腿」字且表頭切為「開車／抵達」', (function () {
        var allTxt = q('#trainCardTitle').textContent + q('#trainSummary').textContent +
          q('#trainTable').textContent + q('#chainBox').textContent + q('#statTrainsLabel').textContent;
        var headTxt = q('#trainHead').textContent;
        return allTxt.indexOf('腿') < 0 && headTxt.indexOf('開車') >= 0 && headTxt.indexOf('抵達') >= 0;
      })());
      T('S43 摘要 114／順向／高雄→臺中', (function () {
        var t = q('#trainSummary').textContent;
        return t.indexOf('114') >= 0 && t.indexOf('順向') >= 0 && t.indexOf('高雄→臺中') >= 0;
      })(), q('#trainSummary').textContent);
      T('S44 值乘區段 3 列＋交班 2 列',
        document.querySelectorAll('#trainBody tr.leg-row').length === 3 &&
        document.querySelectorAll('#trainBody tr.handover-row').length === 2,
        '實際 ' + document.querySelectorAll('#trainBody tr.leg-row').length + '／' +
        document.querySelectorAll('#trainBody tr.handover-row').length);
      T('S45 影響鏈 3 塊＋2 個交班提示',
        document.querySelectorAll('.chain-block').length === 3 &&
        document.querySelectorAll('.chain-handover').length === 2,
        '實際 ' + document.querySelectorAll('.chain-block').length + '／' +
        document.querySelectorAll('.chain-handover').length);
      T('S46 交班文字＝嘉義 小葉→小陳', (function () {
        var t = q('#chainBox').textContent.replace(/\\s+/g, '');
        return t.indexOf('嘉義09:24／09:26交班：A/小葉→A/小陳（接班）') >= 0;
      })(), q('#chainBox').textContent);
      T('S47 三段各自追到下一班', chainBlockText('小葉').indexOf('121') >= 0 &&
        chainBlockText('小陳').indexOf('123') >= 0 && chainBlockText('小周').indexOf('125') >= 0);
    });
    step('指定車次：延誤快速鍵＋影響鏈', function () {
      q('.tqbtn[data-train-add="15"]').click();
      T('S48 +15 後本車延誤＝15', q('#trainDelay').value === '15');
      T('S49 乘務區段延誤同步 15', findRow('114').querySelector('.delay-input').value === '15');
      T('S50 不足＝2（小葉趕不上、小陳不足、小周正常）', stats().s === '2', '實際 ' + stats().s);
      T('S51 小葉鏈趕不上', chainBlockText('小葉').indexOf('趕不上') >= 0, chainBlockText('小葉'));
      T('S52 小陳鏈不足', chainBlockText('小陳').indexOf('不足') >= 0, chainBlockText('小陳'));
      T('S53 小周鏈正常', chainBlockText('小周').indexOf('正常') >= 0, chainBlockText('小周'));
    });
    step('指定車次：2274 值乘＋便乘分離', function () {
      setVal('#trainNo', '2274');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('2274 結果（便乘不誤判交班）', function () {
      var sumTxt = q('#trainSummary').textContent;
      var tblTxt = q('#trainTable').textContent;
      T('S53b 2274 摘要顯示值乘 1 段｜便乘 1 人',
        sumTxt.indexOf('值乘 1 段') >= 0 && sumTxt.indexOf('便乘 1 人') >= 0, sumTxt);
      T('S53c 2274 有便乘分隔列且零交班錯誤警告',
        document.querySelectorAll('#trainBody tr.deadhead-sep').length === 1 &&
        document.querySelectorAll('#trainBody tr.handover-row').length === 0 &&
        tblTxt.indexOf('交接站') < 0, tblTxt);
      T('S53d 2274 值乘（阿德）排第一、便乘（阿哲）排第二且標「便乘（搭車）」', (function () {
        var rows = document.querySelectorAll('#trainBody tr.leg-row');
        return rows.length === 2 && rows[0].textContent.indexOf('阿德') >= 0 &&
          rows[1].textContent.indexOf('阿哲') >= 0 && rows[1].textContent.indexOf('便乘（搭車）') >= 0;
      })());
    });
    step('指定車次：191 純便乘', function () {
      setVal('#trainNo', '191');
      q('#btnQuery').click();
    });
    step('191 純便乘結果', function () {
      var sumTxt = q('#trainSummary').textContent;
      T('S53e 191 摘要顯示本班無值乘（僅便乘 1 人）', sumTxt.indexOf('本班無值乘（僅便乘 1 人）') >= 0, sumTxt);
      T('S53f 191 第一列便乘仍可輸入延誤', !!findRow('191').querySelector('.delay-input'));
    });
    step('指定車次：7801 貨車（Schedule_S 即時備援）', function () {
      setVal('#trainNo', '7801');
      q('#btnQuery').click();
    });
    step('7801 貨車結果', function () {
      var sumTxt = q('#trainSummary').textContent;
      var warnTxt = q('#warnBox').textContent || '';
      T('S53g 7801 摘要辨識為貨車且採 Schedule_S 班表時刻',
        sumTxt.indexOf('貨車') >= 0 && sumTxt.indexOf('Schedule_S 班表') >= 0, sumTxt);
      T('S53h 7801 不出現無時刻表警告', warnTxt.indexOf('7801') < 0, warnTxt);
    });
    step('指定車次：115 自動對到 115A', function () {
      setVal('#trainNo', '115');
      q('#btnQuery').click();
    });
    step('115A 結果（站碼未列→無時刻表備援）', function () {
      var w = q('#warnBox').textContent;
      T('S54 提示自動對到 115A', w.indexOf('已自動對到車次 115A') >= 0, w);
      T('S55 無時刻表改用班表時間', w.indexOf('已改用班表時間計算') >= 0, w);
      T('S56 乘務區段＝1／車長＝1', stats().t === '1' && stats().c === '1', '實際 ' + stats().t + '/' + stats().c);
      T('S57 單段末班車長左側標「無下一班」、影響鏈不列出並提示無後續影響班次',
        findRow('115A').textContent.indexOf('無下一班') >= 0 &&
        document.querySelectorAll('.chain-block').length === 0 &&
        chainText().indexOf('無後續影響班次') >= 0);
    });
    step('指定車次：查無車次', function () {
      setVal('#trainNo', '999');
      q('#btnQuery').click();
    });
    step('999 錯誤提示', function () {
      T('S58 查無車次 999 提示', q('#warnBox').textContent.indexOf('今日班表查無車次 999') >= 0,
        q('#warnBox').textContent);
    });
    step('切回起訖區間（測 05:00–09:00 貨車 7801＋便乘 191）', function () {
      setMode('section');
      T('S59 切回後起訖欄恢復', q('#fromStation').closest('.field').hidden === false &&
        q('#trainNo').closest('.field').hidden === true);
      setVal('#timeFrom', '05:00');
      setVal('#timeTo', '09:00');
      q('#btnQuery').click();
    });
    step('05:00–09:00 起訖結果（7801 貨車＋191 便乘）', function () {
      var r7801 = findRow('7801');
      var r191 = findRow('191');
      T('S59b 7801 貨車由 Schedule_S 補列進入起訖篩選', !!r7801 &&
        r7801.textContent.indexOf('貨車') >= 0 && r7801.textContent.indexOf('班表') >= 0);
      T('S59c 191 便乘於起訖表與影響鏈皆標示「便乘」', !!r191 &&
        r191.textContent.indexOf('便乘') >= 0 && chainBlockText('阿傑').indexOf('便乘') >= 0);
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });
    step('切回後結果', function () {
      T('S60 起訖查詢仍正常（5 車次／5 車長）', stats().t === '5' && stats().c === '5',
        '實際 ' + stats().t + '/' + stats().c);
      T('S61 切回後標籤恢復「受影響車次」且表頭恢復「進入／離開」',
        q('#statTrainsLabel').textContent === '受影響車次' &&
        q('#trainHead').textContent.indexOf('進入') >= 0 &&
        q('#trainHead').textContent.indexOf('離開') >= 0);
    });
    step('調度儀表板新功能（KPI 篩選／風險置頂／接力軸／緩衝條／複製通報／收合／雙欄）', function () {
      // 1. 風險置頂＋表內連動警訊＋緩衝條＋KPI 趕不上卡片
      clickQuick('301', 15);
      var firstBlock = document.querySelector('.chain-block');
      T('S62 301 +15 後 statMissed＝1 且 KPI 亮紅燈',
        q('#statMissed').textContent === '1' && q('#kpiMissed').classList.contains('has-alert'));
      T('S63 風險置頂：趕不上的小林排在影響鏈第一張且帶 sev-missed',
        !!firstBlock && firstBlock.getAttribute('data-name') === '小林' && firstBlock.classList.contains('sev-missed'));
      T('S64 視覺緩衝條顯示晚了 1 分',
        !!firstBlock.querySelector('.chain-meter.missed') && firstBlock.textContent.indexOf('晚了 1 分') >= 0);
      T('S65 車次表 301 列帶 row-missed 與表內接不上警訊',
        findRow('301').classList.contains('row-missed') &&
        !!findRow('301').querySelector('.crew-impact.miss'));
      // 2. 點 KPI 趕不上卡片篩選
      q('#kpiMissed').click();
      T('S66 點趕不上 KPI 卡後只剩 1 張影響鏈', document.querySelectorAll('.chain-block').length === 1);
      q('#kpiMissed').click();   // 再點一次還原全部
      T('S67 再點一次恢復全部影響鏈（2 張）', document.querySelectorAll('.chain-block').length === 2);
      // 3. 複製通報文字（此時 301 延誤 +15、小林趕不上 303）
      q('#btnCopyReport').click();
      T('S68 複製通報產出 LINE 摘要含標題與趕不上',
        typeof window.__LAST_DISPATCH_TEXT__ === 'string' &&
        window.__LAST_DISPATCH_TEXT__.indexOf('【受影響列車通報】') >= 0 &&
        window.__LAST_DISPATCH_TEXT__.indexOf('🔴 趕不上') >= 0);
      // 4. 批次延誤快速鍵
      q('.pbtn[data-bulk-set="30"]').click();
      T('S69 一鍵全+30 同步套用到 301 與 303',
        findRow('301').querySelector('.delay-input').value === '30' &&
        findRow('303').querySelector('.delay-input').value === '30');
      // 5. 查詢後自動收合為單行條件摘要條，點選摘要條或按鈕可展開
      T('S70 查詢後自動收合並顯示單行條件摘要條',
        q('#formCard').classList.contains('collapsed') &&
        q('#formSummaryBar').hidden === false &&
        q('#formSummaryBar').textContent.indexOf('彰化 ↔ 嘉義') >= 0);
      q('#formSummaryBar').click();
      T('S71 點選單行條件條展開修改表單', !q('#formCard').classList.contains('collapsed') && q('#formSummaryBar').hidden === true);
      // 6. 雙欄／上下版面切換
      q('#btnLayout').click();
      T('S72 版面切換至上下單欄', q('#workspace').classList.contains('stacked'));
      q('#btnLayout').click();
      T('S73 版面切回雙欄並列', !q('#workspace').classList.contains('stacked'));
      q('#btnClearDelays').click();
      T('S87 降噪檢核：零延誤時左表無假紅底徽章、正常影響鏈改單行無緩衝條',
        document.querySelectorAll('#trainBody .c-status .badge.hot').length === 0 &&
        document.querySelectorAll('.chain-block.sev-ok .chain-meter').length === 0 &&
        document.querySelectorAll('.chain-block.sev-ok .chain-compact-line').length > 0);
      T('S88 降噪檢核：表格延誤快捷鍵預設隱藏不攤開按鈕海',
        window.getComputedStyle(findRow('301').querySelector('.quick')).display === 'none');
      // 7. 指定車次接力軸＋表格延誤同步上方輸入框（Bug 1 回歸測試）
      setMode('train');
      setVal('#trainNo', '114');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('指定車次 114 接力軸與延誤雙向同步', function () {
      T('S74 指定車次 114 渲染橫向接力軸（3 段＋2 交班）',
        document.querySelectorAll('#trainSummary .relay-seg').length === 3 &&
        document.querySelectorAll('#trainSummary .relay-handover').length === 2);
      clickQuick('114', 15);
      T('S75 表格點 +15 同步更新上方 #trainDelay＝15（Bug 1 修正驗證）',
        q('#trainDelay').value === '15', '實際 ' + q('#trainDelay').value);
      setVal('#trainNo', '2274');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('指定車次 2274 接力軸含便乘膠囊', function () {
      T('S76 2274 接力軸顯示 1 值乘段＋1 便乘膠囊',
        document.querySelectorAll('#trainSummary .relay-seg').length === 1 &&
        document.querySelectorAll('#trainSummary .relay-dh-pill').length === 1);
      setVal('#trainNo', '270');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('車次 270（嘉義→花蓮）順向判定與跨線不誤篩驗證', function () {
      var sum270 = (q('#trainSummary').textContent || '');
      var row270 = findRow('270');
      T('S77 指定車次 270（嘉義→花蓮）摘要與乘務列皆判定為順向（非逆向）',
        sum270.indexOf('順向') >= 0 && sum270.indexOf('逆向') < 0 &&
        !!row270 && row270.textContent.indexOf('順向') >= 0, sum270);
      setMode('section');
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '高雄');
      setVal('#timeFrom', '07:00');
      setVal('#timeTo', '11:30');
      q('#btnQuery').click();
    });
    step('彰化→高雄 07:00–11:30 不誤篩入 270（嘉義→花蓮）', function () {
      T('S78 彰化→高雄查詢不誤把北上跨東線 270 當逆向篩入', !findRow('270'));
      // 切回彰化→嘉義 14:00–16:00 準備測試 Stage 1 TDX 即時同步
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '嘉義');
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });
    step('Stage 1：啟動第一次 TDX 訪客同步（含外段 114 誤點傳入）', function () {
      q('#btnClearDelays').click();
      window.__TDX_PAYLOAD__ = {
        UpdateTime: '2026-12-07T14:25:10+08:00',
        SrcUpdateTime: '2026-12-07T14:25:00+08:00',
        TrainLiveBoards: [
          { TrainNo: '301', StationID: '3410', StationName: { Zh_tw: '員林' }, TrainStationStatus: 1, DelayTime: 16, UpdateTime: '2026-12-07T14:24:50+08:00' },
          { TrainNo: '114', StationID: '4400', StationName: { Zh_tw: '高雄' }, TrainStationStatus: 1, DelayTime: 20, UpdateTime: '2026-12-07T14:24:55+08:00' }
        ]
      };
      q('#btnTdxSync').click();
    });
    step('驗證第一次 TDX 同步結果與 #7 外段誤點傳入預警', function () {
      var r301 = findRow('301');
      var metaTxt = (q('#tdxMeta').textContent || '');
      var inb = q('#inboundAlertBox');
      T('S79 TDX 同步狀態列更新時間與今日呼叫次數（14:25／今日 1 次）',
        metaTxt.indexOf('14:25') >= 0 && metaTxt.indexOf('今日 1 次') >= 0, metaTxt);
      T('S80 301 自動帶入 TDX 誤點 16 分並顯示 📡 TDX 與 📍員林',
        !!r301 && r301.querySelector('.delay-input').value === '16' &&
        r301.textContent.indexOf('TDX') >= 0 && r301.textContent.indexOf('員林') >= 0);
      T('S81 #7 外段預警橫幅自動浮現：偵測畫面外 114（+20分・高雄）導致小葉接 121 趕不上',
        !!inb && inb.hidden === false &&
        inb.textContent.indexOf('114') >= 0 && inb.textContent.indexOf('小葉') >= 0 &&
        inb.textContent.indexOf('121') >= 0 && inb.textContent.indexOf('高雄') >= 0);
      // 對 102 手動輸入 45 分鎖定，再觸發第二次 TDX 同步（301 惡化為 +22、102 TDX 為 +8）
      var r102 = findRow('102');
      var inp102 = r102.querySelector('.delay-input');
      inp102.value = '45';
      inp102.dispatchEvent(new Event('change', { bubbles: true }));
      window.__TDX_PAYLOAD__ = {
        UpdateTime: '2026-12-07T14:30:10+08:00',
        SrcUpdateTime: '2026-12-07T14:30:00+08:00',
        TrainLiveBoards: [
          { TrainNo: '301', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 0, DelayTime: 22, UpdateTime: '2026-12-07T14:29:50+08:00' },
          { TrainNo: '102', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 1, DelayTime: 8, UpdateTime: '2026-12-07T14:29:52+08:00' },
          { TrainNo: '114', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 1, DelayTime: 20, UpdateTime: '2026-12-07T14:29:55+08:00' }
        ]
      };
      q('#btnTdxSync').click();
    });
    step('驗證第二次 TDX 同步：手動鎖定防覆蓋、趨勢箭頭與一鍵解鎖跟隨 TDX', function () {
      var r301 = findRow('301');
      var r102 = findRow('102');
      T('S82 未鎖定 301 更新為 22 分並顯示惡化趨勢 ↑+6',
        r301.querySelector('.delay-input').value === '22' && r301.textContent.indexOf('↑+6') >= 0);
      T('S83 手動鎖定 102 維持 45 分不被 TDX 洗掉，且並排顯示 🔒 手動 與 TDX +8',
        r102.querySelector('.delay-input').value === '45' &&
        r102.textContent.indexOf('手動') >= 0 && r102.textContent.indexOf('TDX +8') >= 0);
      // 點擊「跟隨TDX」解除手動鎖定
      r102.querySelector('.unlock-btn').click();
      var r102After = findRow('102');
      T('S84 點擊跟隨TDX後 102 解鎖恢復為 TDX 即時值 8 分',
        r102After.querySelector('.delay-input').value === '8' && r102After.textContent.indexOf('📡 TDX') >= 0);
      // 點擊外段預警橫幅「切至即時異常全覽」
      q('#btnInboundToLive').click();
    });
    step('驗證全線即時異常模式（mode=live）與通報複製', function () {
      T('S85 切至即時異常模式後自動列出全線誤點車次（301/114/102 共 3 車）且隱藏頂部外段重複橫幅',
        stats().t === '3' && !!findRow('114') && !!findRow('301') && !!findRow('102') &&
        q('#inboundAlertBox').hidden === true, '實際車次=' + stats().t);
      q('#btnCopyReport').click();
      T('S86 即時異常模式複製通報產出【全線即時異常通報】與 TDX 更新時間',
        window.__LAST_DISPATCH_TEXT__.indexOf('【全線即時異常通報】') >= 0 &&
        window.__LAST_DISPATCH_TEXT__.indexOf('14:30') >= 0);

      // Stage 2：#1 通知勾選與未通知篩選
      var notifyBtn = document.querySelector('#chainBox .notify-btn');
      T('S89 異常影響鏈顯示未通知勾選鈕且未通知篩選計數 > 0',
        !!notifyBtn && notifyBtn.textContent.indexOf('未通知') >= 0);
      notifyBtn.click();
      var notifyBtnAfter = document.querySelector('#chainBox .notify-btn.is-done');
      T('S90 點選通知鈕轉為已通知狀態',
        !!notifyBtnAfter && notifyBtnAfter.textContent.indexOf('已通知') >= 0);

      // Stage 2：點擊車長開啟全天勤務抽屜（含報到、多跳車次與隔日首班 102）
      var xlBtn = document.querySelector('#chainBox [data-crew-name="小林"]');
      if (xlBtn) xlBtn.click();
      var cdTxt = (q('#crewDrawer').textContent || '');
      T('S91 車長全天勤務抽屜顯示小林報到、301/303 與隔日首班 102（04:57 斗六→彰化）',
        q('#crewDrawer').hidden === false &&
        cdTxt.indexOf('報到') >= 0 && cdTxt.indexOf('301') >= 0 &&
        cdTxt.indexOf('102') >= 0 && cdTxt.indexOf('04:57') >= 0, cdTxt);
      q('#btnCloseCrewDrawer').click();

      // Stage 2：開啟車站可用人力與待機管理抽屜（排除日管王內勤、統一顯示待機、支援手動新增與移除）
      q('#btnResources').click();
      setVal('#resStation', '彰化');
      q('#resStation').dispatchEvent(new Event('input', { bubbles: true }));
      setVal('#resTime', '13:00');
      var resTxt = (q('#resourceDrawer').textContent || '');
      T('S92 可用人力抽屜顯示自動待機阿備（統一命名待機）且嚴格排除日管王內勤',
        q('#resourceDrawer').hidden === false &&
        resTxt.indexOf('阿備') >= 0 && resTxt.indexOf('待機') >= 0 &&
        resTxt.indexOf('王內勤') < 0, resTxt);
      T('S93 彰化 13:00 偵測中場非值乘車長小林（空檔餘 55 分）',
        q('#resRestList').textContent.indexOf('小林') >= 0 &&
        q('#resRestList').textContent.indexOf('55') >= 0, q('#resRestList').textContent);

      // 手動新增一名待機人員並驗證即時出現與移除
      q('#standbyName').value = '陳機動';
      q('#standbyStation').value = '彰化';
      q('#standbyStart').value = '10:00';
      q('#standbyEnd').value = '18:00';
      q('#standbyNote').value = '現場待機';
      q('#btnAddStandby').click();
      T('S94 手動新增待機人員陳機動後即時出現於待機名單並更新按鈕計數',
        q('#resStandbyList').textContent.indexOf('陳機動') >= 0 &&
        q('#btnResources').textContent.indexOf('(2)') >= 0, q('#resStandbyList').textContent);
      q('#resStandbyList .res-del-btn').click();
      T('S95 移除手動待機人員後名單立即移除',
        q('#resStandbyList').textContent.indexOf('陳機動') < 0);
      q('#btnCloseResDrawer').click();

      // Stage 3 測試前置：切回起訖區間（彰化→嘉義 14:00–16:00）
      setMode('section');
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '嘉義');
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });
    step('Stage 3：#2 ETR 搶通階梯推演（尊重手動鎖定）', function () {
      q('#btnClearDelays').click();
      // 先手動鎖定 101 為 25 分，再跑 ETR 15:00 / 間隔 8 分
      var inp101 = findRow('101').querySelector('.delay-input');
      inp101.value = '25';
      inp101.dispatchEvent(new Event('change', { bubbles: true }));

      q('#etrTime').value = '15:00';
      q('#etrHeadway').value = '8';
      q('#etrPerDir').checked = false;
      q('#btnApplyEtr').click();

      var r301 = findRow('301');
      var r201 = findRow('201');
      var r101 = findRow('101');
      var r102 = findRow('102');
      // 依進入序：301(14:00→+60)、201(~14:05→+63)、101(14:10→保留手動25)、102(14:20→+64)
      T('S96 #2 ETR 階梯推演套用：301(+60, ETR#1)、201(+63, ETR#2)、102(+64, ETR#4)',
        r301.querySelector('.delay-input').value === '60' &&
        r301.textContent.indexOf('ETR #1') >= 0 &&
        r201.querySelector('.delay-input').value === '63' &&
        r102.querySelector('.delay-input').value === '64',
        '301=' + r301.querySelector('.delay-input').value + ' 201=' + r201.querySelector('.delay-input').value + ' 102=' + r102.querySelector('.delay-input').value);
      T('S97 #2 ETR 尊重手動鎖定：101 維持手動 25 分不被覆蓋',
        r101.querySelector('.delay-input').value === '25' &&
        r101.textContent.indexOf('手動') >= 0,
        '101=' + r101.querySelector('.delay-input').value);

      // 清除延誤後測試全停與 🔴 人車異地
      q('#btnClearDelays').click();
      findRow('301').querySelector('.disp-btn').click();
      q('input[name="dispType"][value="cancel"]').checked = true;
      q('input[name="dispType"][value="cancel"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('input[name="dispCancelScope"][value="full"]').checked = true;
      q('input[name="dispCancelScope"][value="full"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#btnSaveDisp').click();

      var r301c = findRow('301');
      var xlChain = chainBlockText('小林');
      T('S98 301 全停後顯示 🛑 全停，小林滯留彰化 ≠ 下班 303 嘉義開 → 🔴 人車異地且 KPI 顯示含人車異地 1',
        r301c.textContent.indexOf('全停') >= 0 &&
        xlChain.indexOf('人車異地') >= 0 && xlChain.indexOf('滯留彰化') >= 0 &&
        q('#statMissed').textContent === '1' &&
        q('#statMissedSub').textContent.indexOf('含人車異地 1') >= 0,
        'sub=' + q('#statMissedSub').textContent + ' chain=' + xlChain);

      // 開啟小林全天抽屜驗證全停與人車異地同步反映
      var xlCrewBtn = document.querySelector('#chainBox [data-crew-name="小林"]');
      if (xlCrewBtn) xlCrewBtn.click();
      var cdTxt3 = (q('#crewDrawer').textContent || '');
      T('S99 全天勤務抽屜同步反映 301 免值乘與 🔴 人車異地',
        q('#crewDrawer').hidden === false &&
        cdTxt3.indexOf('免值乘') >= 0 && cdTxt3.indexOf('人車異地') >= 0, cdTxt3);
      q('#btnCloseCrewDrawer').click();

      // 改設 301 於員林折返改開回頭車 102（整備 15 分）
      findRow('301').querySelector('.disp-btn').click();
      q('input[name="dispType"][value="turnback"]').checked = true;
      q('input[name="dispType"][value="turnback"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#dispTurnStation').value = '員林';
      q('#dispReturnTrain').value = '102';
      q('#dispPrepMin').value = '15';
      q('#dispTurnStation').dispatchEvent(new Event('input', { bubbles: true }));
      q('#btnSaveDisp').click();

      var r301tb = findRow('301');
      var r102tb = findRow('102');
      var xlChainTb = chainBlockText('小林');
      T('S100 301 折返員林→102：301 顯示折返徽章、對向 102 自動顯示連動「由301折返」',
        r301tb.textContent.indexOf('折返·員林→102') >= 0 &&
        r102tb.textContent.indexOf('由301折返') >= 0,
        r301tb.querySelector('.disp-btn').textContent + ' / ' + r102tb.querySelector('.disp-btn').textContent);
      T('S101 折返影響鏈標示滯留員林、🔴 人車異地與「原車滯留車長可就地改開回頭車 102」提示',
        xlChainTb.indexOf('滯留員林') >= 0 && xlChainTb.indexOf('人車異地') >= 0 &&
        xlChainTb.indexOf('原車滯留車長可就地改開回頭車102') >= 0, xlChainTb);

      // 清除區間處置，切至指定車次 114 驗證 #3 南北分拆特開
      q('#btnClearDisps').click();
      setMode('train');
      setVal('#trainNo', '114');
      setVal('#trainDelay', '40');
      q('#btnQuery').click();
    });
    step('Stage 3：#3 指定車次 114 南北分拆特開（北段準點 +0 不誤判）', function () {
      T('S102 114 延誤 +40 未分拆前 3 位車長全趕不上（statMissed=3）',
        q('#statMissed').textContent === '3', '實際 ' + q('#statMissed').textContent);

      // 從列車摘要開啟處置抽屜：彰化分拆、北段準點特開 +0、南段照常延誤
      q('#trainSummary .disp-btn').click();
      q('input[name="dispType"][value="split"]').checked = true;
      q('input[name="dispType"][value="split"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#dispSplitStation').value = '彰化';
      q('input[name="dispSpecialSide"][value="north"]').checked = true;
      q('input[name="dispOtherAction"][value="delay"]').checked = true;
      q('#dispSplitStation').dispatchEvent(new Event('input', { bubbles: true }));
      var spPrev = (q('#dispSplitPreview').textContent || '');
      T('S103 分拆預覽即時區分小周（特開準點 +0）與小葉／小陳（事故側 +40 分）',
        spPrev.indexOf('小周') >= 0 && spPrev.indexOf('特開準點 +0') >= 0 &&
        spPrev.indexOf('小葉') >= 0 && spPrev.indexOf('事故側 +40 分') >= 0, spPrev);
      q('#btnSaveDisp').click();

      var xzBlock = document.querySelector('.chain-block[data-name="小周"]');
      T('S104 114 彰化北段特開套用後：趕不上由 3 降至 2，小周（彰化→臺中）轉為 sev-ok 特開 +0 正常不誤判',
        q('#statMissed').textContent === '2' &&
        !!xzBlock && xzBlock.classList.contains('sev-ok') &&
        xzBlock.textContent.indexOf('北段特開') >= 0 && xzBlock.textContent.indexOf('特開 +0') >= 0,
        'missed=' + q('#statMissed').textContent + ' xz=' + (xzBlock ? xzBlock.className + ' ' + xzBlock.textContent : 'null'));

      q('#btnCopyReport').click();
      T('S105 複製通報含處置摘要「114 分拆·彰化北段特開」',
        typeof window.__LAST_DISPATCH_TEXT__ === 'string' &&
        window.__LAST_DISPATCH_TEXT__.indexOf('處置：114 分拆·彰化北段特開') >= 0,
        window.__LAST_DISPATCH_TEXT__);

      // 恢復正常後 statMissed 回到 3
      q('#trainSummary .disp-btn').click();
      q('#btnClearDisp').click();
      T('S106 清除 114 分拆處置後恢復整趟延誤（statMissed=3）',
        q('#statMissed').textContent === '3', '實際 ' + q('#statMissed').textContent);

      // Stage 4 測試前置：切回起訖區間（彰化→嘉義 14:00–16:00）
      setMode('section');
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '嘉義');
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });
    step('Stage 4：雙帳守恆、調度工作台（點擊＋拖曳）、四道漏派防線與 LINE 派令', function () {
      q('#btnClearDelays').click();
      q('#btnClearDisps').click();
      // 製造 301 +15（小林趕不上 303），並先把小林標為已通知，驗證後續調度自動重設為未通知
      clickQuick('301', 15);
      var xlNotify = document.querySelector('#chainBox .chain-block[data-name="小林"] .notify-btn');
      if (xlNotify && xlNotify.textContent.indexOf('未通知') >= 0) xlNotify.click();

      T('S107 漏派防線 ②：頂部雙帳條浮現並顯示 🚨 漏派 1 趟、🟡 滯留／斷鏈 1 人與工作台計數',
        q('#ledgerStrip').hidden === false &&
        q('#kpiLeak').textContent.indexOf('漏派 1 趟') >= 0 &&
        q('#kpiStranded').textContent.indexOf('滯留／斷鏈 1 人') >= 0 &&
        q('#btnWorkbench').textContent.indexOf('1 漏派') >= 0,
        q('#kpiLeak').textContent + ' / ' + q('#kpiStranded').textContent);

      // 漏派防線 ④：有漏派時按複製調度派令 → 彈出總檢核攔截確認視窗
      q('#btnCopyOrder').click();
      T('S108 漏派防線 ④：尚有漏派時按複製派令彈出攔截確認視窗列出 303 次',
        q('#auditModal').hidden === false &&
        q('#auditLeakList').textContent.indexOf('303 次') >= 0,
        q('#auditLeakList').textContent);

      // 點「返回工作台補齊」→ 關閉攔截視窗並開啟調度工作台
      q('#btnAuditBack').click();
      T('S109 調度工作台開啟：左側列 303 缺口、右側人力池含待機阿備且嚴格排除日管王內勤',
        q('#auditModal').hidden === true &&
        q('#workbenchModal').hidden === false &&
        q('#wbGapsList').textContent.indexOf('303 次') >= 0 &&
        q('#wbPoolList').textContent.indexOf('阿備') >= 0 &&
        q('#wbPoolList').textContent.indexOf('王內勤') < 0,
        q('#wbPoolList').textContent);

      // 點擊「指派代打」讓阿備代打 303 → 漏派歸零、#1 小林自動重設為未通知
      q('#wbPoolList .wb-assign-btn').click();
      var xlNotifyAfter = document.querySelector('#chainBox .chain-block[data-name="小林"] .notify-btn');
      T('S110 點擊指派代打後帳 A 漏派即時歸零（✅ 無漏派）且異動車長小林重設為 ☐ 未通知',
        q('#wbGapCnt').textContent === '0' &&
        q('#wbLogCnt').textContent === '1' &&
        q('#kpiLeak').textContent.indexOf('無漏派') >= 0 &&
        !!xlNotifyAfter && xlNotifyAfter.textContent.indexOf('未通知') >= 0,
        'gaps=' + q('#wbGapCnt').textContent + ' notify=' + (xlNotifyAfter ? xlNotifyAfter.textContent : 'null'));

      // 無漏派時按複製調度派令 → 不攔截直接產出 LINE 調度派令
      q('#wbBtnCopyOrder').click();
      T('S111 無漏派時直接複製 LINE 調度派令（含代打明細與待聯繫名單）',
        q('#auditModal').hidden === true &&
        typeof window.__LAST_DISPATCH_ORDER__ === 'string' &&
        window.__LAST_DISPATCH_ORDER__.indexOf('【車長調度派令】') >= 0 &&
        window.__LAST_DISPATCH_ORDER__.indexOf('【代打指派】303 次') >= 0 &&
        window.__LAST_DISPATCH_ORDER__.indexOf('阿備') >= 0 &&
        window.__LAST_DISPATCH_ORDER__.indexOf('小林') >= 0,
        window.__LAST_DISPATCH_ORDER__);

      // 復原（Undo）→ 303 缺口回復
      q('#wbBtnUndo').click();
      T('S112 點擊復原 Undo 後 303 缺口立即恢復且已調度歸零',
        q('#wbGapCnt').textContent === '1' && q('#wbLogCnt').textContent === '0',
        'gaps=' + q('#wbGapCnt').textContent + ' log=' + q('#wbLogCnt').textContent);

      // HTML5 拖曳放開指派（dragstart → drop）並測試單筆撤銷
      var candCard = q('#wbPoolList .wb-cand-card');
      var gapCard = q('#wbGapsList .wb-gap-card');
      var dt = new DataTransfer();
      candCard.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      gapCard.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      gapCard.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      candCard.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      T('S113 HTML5 拖曳指派成功將阿備放進 303 缺口並使漏派歸零',
        q('#wbGapCnt').textContent === '0' && q('#wbLogCnt').textContent === '1',
        'gaps=' + q('#wbGapCnt').textContent);

      // 切到「已調度」頁籤單筆撤銷
      q('.wb-tab[data-wb-tab="log"]').click();
      q('#wbLogList [data-revoke-action]').click();
      T('S114 已調度清單單筆撤銷後恢復為 1 筆漏派缺口',
        q('#wbGapCnt').textContent === '1' && q('#wbLogCnt').textContent === '0');
      q('#btnCloseWorkbench').click();

      // 折返重錨＋優先度 ① 原車折返滯留車長置頂＋主管強制複製
      q('#btnClearDelays').click();
      findRow('301').querySelector('.disp-btn').click();
      q('input[name="dispType"][value="turnback"]').checked = true;
      q('input[name="dispType"][value="turnback"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#dispTurnStation').value = '員林';
      q('#dispReturnTrain').value = '102';
      q('#dispPrepMin').value = '15';
      q('#btnSaveDisp').click();

      q('#btnOpenWorkbench').click();
      // 點選 102 折返重錨缺口卡
      var gap102 = null;
      document.querySelectorAll('#wbGapsList .wb-gap-card').forEach(function (el) {
        if (el.textContent.indexOf('102 次') >= 0) gap102 = el;
      });
      if (gap102) gap102.click();
      var firstCand = q('#wbPoolList .wb-cand-card');
      T('S115 301 折返員林→102：雙帳檢出 2 缺口（102 折返重錨＋303 人車異地），102 人力池首位為「① 原車折返」小林',
        q('#wbGapCnt').textContent === '2' &&
        !!firstCand && firstCand.textContent.indexOf('小林') >= 0 &&
        firstCand.textContent.indexOf('原車折返') >= 0,
        'gaps=' + q('#wbGapCnt').textContent + ' first=' + (firstCand ? firstCand.textContent : 'null'));

      // 點「折返改開」→ 102 缺口消化、303 保留在帳 A
      firstCand.querySelector('.wb-assign-btn').click();
      T('S116 執行折返改開後 102 缺口消除，小林原放棄之 303 仍留帳 A 守恆（漏派 2→1）',
        q('#wbGapCnt').textContent === '1' &&
        q('#wbGapsList').textContent.indexOf('303 次') >= 0 &&
        q('#wbGapsList').textContent.indexOf('102 次') < 0,
        'gaps=' + q('#wbGapCnt').textContent);

      // 主管強制複製（尚有 303 缺口）
      q('#wbBtnCopyOrder').click();
      q('#btnAuditForceCopy').click();
      T('S117 漏派防線 ④ 主管確認強制複製：產出派令含【折返改開】小林與 ⚠️ 尚有未補派缺口（1 趟）',
        q('#auditModal').hidden === true &&
        window.__LAST_DISPATCH_ORDER__.indexOf('【折返改開】小林') >= 0 &&
        window.__LAST_DISPATCH_ORDER__.indexOf('⚠️ 尚有未補派缺口（1 趟') >= 0,
        window.__LAST_DISPATCH_ORDER__);
      q('#btnCloseWorkbench').click();
    });

    var i = 0;
    function next() {
      if (i >= steps.length) { finish(); return; }
      var st = steps[i++];
      try { st.fn(); } catch (e) { T(st.name + '（步驟執行）', false, e.message); }
      setTimeout(next, 30);
    }
    function finish() {
      var pass = 0, fail = 0, lines = [];
      R.forEach(function (r) {
        if (r.ok) { pass++; lines.push('PASS  ' + r.name); }
        else { fail++; lines.push('FAIL  ' + r.name + (r.detail ? '　→ ' + r.detail : '')); }
      });
      var box = document.createElement('div');
      box.id = 'selftest';
      box.innerHTML = '<div id="selftest-summary">' + pass + ' PASS / ' + fail + ' FAIL</div><pre>' +
        lines.map(function (l) { return l.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }).join('\\n') + '</pre>';
      document.body.appendChild(box);
      document.title = fail === 0 && window.__ERRORS__.length === 0 ? 'AFF PAGE ALL PASSED' : 'AFF PAGE FAILED';
      if (done) done();
    }
    setTimeout(next, 1600);   // 等 fetch mock 的自動查詢完成
  }
  run();
})();
</script>`;

const out = '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
  '<title>受影響列車 PAGE TEST</title>\n' + inlineCss + '\n</head>\n' +
  body + '\n' + fixtureScript + '\n' + ttScript + '\n' + mockScript + '\n' + selftestScript + '\n' +
  inlineScripts + '\n</body>\n</html>\n';
fs.writeFileSync(OUT_HTML, out, 'utf8');
console.log('built ' + OUT_HTML + ' (' + out.length + ' bytes)');

// ---------- headless Chrome ----------
if (process.argv.indexOf('--build-only') >= 0) { console.log('--build-only，不跑 Chrome'); process.exit(0); }
let dom = '';
try {
  dom = execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--in-process-gpu', '--allow-file-access-from-files',
    '--window-size=1440,900', '--virtual-time-budget=45000', '--dump-dom',
    'file:///' + OUT_HTML.split('\\').join('/')
  ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(DOM_OUT, dom, 'utf8');
} catch (e) {
  console.error('Chrome 執行失敗：' + e.message);
  process.exit(1);
}

// ---------- 檢查 ----------
// 注意：selftest 的原始碼也在 dump 裡，summary 只認「數字 PASS / 數字 FAIL」的渲染版
const title = (/<title>([^<]*)<\/title>/.exec(dom) || [])[1] || '';
const summary = (/<div id="selftest-summary">(\d+ PASS \/ \d+ FAIL)<\/div>/.exec(dom) || [])[1] || '';
const fails = (dom.match(/FAIL  /g) || []).length;
console.log('title=' + title);
console.log('summary=' + summary);
const preAll = dom.match(/<pre>([\s\S]*?)<\/pre>/g) || [];
const selftestBlock = preAll.length ? preAll[preAll.length - 1] : '';
if (fails > 0) {
  console.log('--- failures ---');
  selftestBlock.split('\n').forEach(function (l) { if (l.indexOf('FAIL') === 0) console.log(l); });
}
const okAll = title === 'AFF PAGE ALL PASSED';
console.log(okAll ? 'AFF PAGE ALL PASSED' : 'AFF PAGE NOT PASSED');
process.exit(okAll ? 0 : 1);
