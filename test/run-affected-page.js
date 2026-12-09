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
    var blocks = document.querySelectorAll('[data-chain-card]');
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

    step('頁面就緒與表單防呆', function () {
      T('S01 __AFFECTED_READY__', window.__AFFECTED_READY__ === true);
      T('S02 零 JS 錯誤', window.__ERRORS__.length === 0, window.__ERRORS__.join('；'));
      T('S03 極簡介面：無舊版重複大 KPI／獨立工作台大彈窗，僅 1 條重點列',
        !q('#ledgerStrip') && !q('#workbenchModal') && !!q('#focusBar') && !!q('#btnCopyOrder'));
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
      setVal('#timeFrom', '1400');
      T('S05c 改時段起 1400 自動補成 14:00 並聯動時段迄為 15:00',
        q('#timeFrom').value === '14:00' && q('#timeTo').value === '15:00');
      setVal('#timeTo', '');
      q('#btnQuery').click();
      T('S05d 清空時段迄按查詢觸發防呆提示與紅框',
        (q('#warnBox').textContent || '').indexOf('請輸入時段迄') >= 0 &&
        q('#timeTo').classList.contains('input-invalid'));
      setVal('#timeTo', '25:99');
      q('#btnQuery').click();
      T('S05e 非法 24H 格式（25:99）觸發防呆提示',
        (q('#warnBox').textContent || '').indexOf('時段迄格式錯誤') >= 0);
      q('.time-qbtn[data-dur-add="120"]').click();
      setVal('#timeFrom', '17:00');
      q('#btnQuery').click();
      T('S05f 點 +2時 填 16:00，手動改時段起 17:00 觸發起>=迄防呆',
        q('#timeTo').value === '16:00' &&
        (q('#warnBox').textContent || '').indexOf('時段起必須早於時段迄') >= 0);
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });

    step('自動查詢結果與 4 欄極簡降噪檢核', function () {
      var s = stats();
      T('S06 受影響車次＝5（101/102/201/301/303）', s.t === '5', '實際 ' + s.t);
      T('S06b 401 全車未受影響 → 整列不列', !findRow('401'));
      T('S07 受影響車長＝5（小林/大華/阿美/陳強/阿忠）', s.c === '5', '實際 ' + s.c);
      T('S08 零延誤時待處理＝0、緩衝偏緊＝0', q('#statMissed').textContent === '0' && s.s === '0');
      T('S09 301 逆向（14:00 → 15:00）且左表精簡為 4 欄',
        findRow('301').textContent.indexOf('逆向') >= 0 &&
        findRow('301').textContent.indexOf('14:00') >= 0 &&
        document.querySelectorAll('#trainHead th').length === 4);
      T('S10 201 進入為推估（~14:05）', /~14:05/.test(findRow('201').innerHTML));
      T('S11 102 順向（嘉義 14:20）', findRow('102').textContent.indexOf('順向') >= 0 && findRow('102').textContent.indexOf('14:20') >= 0);
      T('S12 無時刻表警告含 115A、不含 501',
        (q('#warnBox').textContent || '').indexOf('115A') >= 0 &&
        (q('#warnBox').textContent || '').indexOf('501') < 0);
      T('S13 降噪檢核：零延誤時正常銜接（小林）預設收合於 ok-collapse，陳強跨日列為需確認',
        !!q('#chainBox details.ok-collapse') && q('#chainBox details.ok-collapse').open === false &&
        chainText().indexOf('跨日・需確認') >= 0);
      T('S14 末班車長大華於左表標「末班」，不佔右側異常清單',
        findRow('102').textContent.indexOf('大華') >= 0 && findRow('102').textContent.indexOf('末班') >= 0 &&
        chainText().indexOf('大華') < 0);
      T('S15 降噪檢核：表格延誤快捷鍵預設隱藏、查詢後表單自動收合單行',
        window.getComputedStyle(findRow('301').querySelector('.quick')).display === 'none' &&
        q('#formCard').classList.contains('collapsed') && q('#formSummaryBar').hidden === false);
      T('S16 CSV／列印／統一複製鈕已解鎖',
        !q('#btnCsv').disabled && !q('#btnPrint').disabled && !q('#btnCopyOrder').disabled);
    });

    step('延誤操作、2 色紀律、跳轉聚焦與批量延誤', function () {
      clickQuick('301', 5); // 小林緩衝 14-5=9 → 偏緊（橘）
      T('S17 +5 後 statShort＝1、statMissed＝0，左表 301 出現橘點、右欄出現橘卡「緩衝 9 分」',
        stats().s === '1' && q('#statMissed').textContent === '0' &&
        !!findRow('301').querySelector('.row-dot.amber') &&
        chainBlockText('小林').indexOf('緩衝9分') >= 0);
      clickQuick('301', 10); // 累計 15 → 晚 1 分 → 待補派（紅）
      T('S18 +15 後 statMissed＝1、statShort＝0（不重複計數），左表 301 出現紅點、右欄 303 出現紅卡「晚 1 分」',
        q('#statMissed').textContent === '1' && stats().s === '0' &&
        !!findRow('301').querySelector('.row-dot.red') &&
        chainBlockText('小林').indexOf('晚1分') >= 0);

      // 點擊重點狀態列篩選
      q('#kpiMissed').click();
      T('S19 點「待處理」膠囊只留 1 張紅卡', document.querySelectorAll('#chainBox .action-card').length === 1);
      q('#kpiMissed').click();

      // 重設模擬
      q('#btnClearSim').click();
      T('S20 點「重設模擬」後延誤歸零、待處理＝0',
        q('#statMissed').textContent === '0' && findRow('301').querySelector('.delay-input').value === '0');

      // 批量模擬：統一延誤
      q('.pbtn[data-bulk-set="30"]').click();
      T('S21 批量全+30 同步套用到 301 與 303',
        findRow('301').querySelector('.delay-input').value === '30' &&
        findRow('303').querySelector('.delay-input').value === '30');
      q('#btnClearSim').click();

      // 點左表小林自動展開正常摺疊並閃爍
      findRow('301').querySelector('.crew-link').click();
      T('S22 點正常車長自動展開 ok-collapse 並閃爍定位',
        q('#chainBox details.ok-collapse').open === true && !!q('#chainBox .chain-flash'));

      // localStorage & combobox & 單欄切換
      var sc = JSON.parse(localStorage.getItem('crew-schedule:affected:v1') || '{}');
      T('S23 情境存入 localStorage 且台北→臺北站名解析正確',
        !!sc.date && comboPick('#fromStation', '台北') && q('#fromStationId').value === '1000');
      comboPick('#fromStation', '彰化');
      q('#btnLayout').click();
      T('S24 齒輪內版面切換至上下單欄再切回雙欄', q('#workspace').classList.contains('stacked'));
      q('#btnLayout').click();
    });

    step('指定車次 114（乘務區段／接力軸／延誤雙向同步）', function () {
      setMode('train');
      setVal('#trainNo', '114');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('驗證 114 乘務明細與 2274／191／7801／115A／270', function () {
      var allTxt = q('#trainCardTitle').textContent + q('#trainSummary').textContent + q('#trainTable').textContent + q('#chainBox').textContent;
      T('S25 指定車次 114：3 值乘段＋2 交班、不含「腿」字、接力軸完整',
        stats().t === '3' && stats().c === '3' && allTxt.indexOf('腿') < 0 &&
        document.querySelectorAll('#trainSummary .relay-seg').length === 3 &&
        document.querySelectorAll('#trainBody tr.handover-row').length === 2);
      clickQuick('114', 15);
      T('S26 114 延誤 +15：上方 #trainDelay 同步為 15，小葉紅卡（待處理 1）、小陳橘卡（偏緊 1）、小周正常收合',
        q('#trainDelay').value === '15' && q('#statMissed').textContent === '1' && stats().s === '1' &&
        !!q('#chainBox details.ok-collapse'),
        'missed=' + q('#statMissed').textContent + ' short=' + stats().s);

      // 2274 便乘分離
      setVal('#trainNo', '2274');
      setVal('#trainDelay', '0');
      q('#btnQuery').click();
    });
    step('驗證 2274 便乘分離與 270 跨東線順向判定', function () {
      T('S27 2274 值乘 1 段・便乘 1 人且零交班誤報',
        q('#trainSummary').textContent.indexOf('值乘 1 段') >= 0 &&
        q('#trainSummary').textContent.indexOf('便乘 1 人') >= 0 &&
        document.querySelectorAll('#trainBody tr.deadhead-sep').length === 1 &&
        document.querySelectorAll('#trainBody tr.handover-row').length === 0);
      setVal('#trainNo', '270');
      q('#btnQuery').click();
    });
    step('驗證 270（嘉義→花蓮）順向判定與 7801 貨車備援', function () {
      var sum270 = q('#trainSummary').textContent || '';
      T('S28 車次 270（嘉義→花蓮）判定為順向（非逆向）',
        sum270.indexOf('順向') >= 0 && sum270.indexOf('逆向') < 0, sum270);
      setVal('#trainNo', '7801');
      q('#btnQuery').click();
    });
    step('驗證 7801 貨車並切回彰化→嘉義起訖區間', function () {
      T('S29 7801 貨車由 Schedule_S 備援辨識且無時刻表警告',
        q('#trainSummary').textContent.indexOf('貨車') >= 0 && (q('#warnBox').textContent || '').indexOf('7801') < 0);
      setMode('section');
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '高雄');
      setVal('#timeFrom', '07:00');
      setVal('#timeTo', '11:30');
      q('#btnQuery').click();
    });
    step('驗證彰化→高雄不誤篩 270，再切回 14:00–16:00 測 Stage 1–4', function () {
      T('S30 彰化→高雄不誤篩入北上跨東線 270', !findRow('270'));
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '嘉義');
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });

    step('Stage 1：TDX 訪客同步、手動鎖定防覆蓋與 #7 外段預警', function () {
      q('#btnClearSim').click();
      window.__TDX_PAYLOAD__ = {
        UpdateTime: '2026-12-09T14:25:10+08:00',
        SrcUpdateTime: '2026-12-09T14:25:00+08:00',
        TrainLiveBoards: [
          { TrainNo: '301', StationID: '3410', StationName: { Zh_tw: '員林' }, TrainStationStatus: 1, DelayTime: 16, UpdateTime: '2026-12-09T14:24:50+08:00' },
          { TrainNo: '114', StationID: '4400', StationName: { Zh_tw: '高雄' }, TrainStationStatus: 1, DelayTime: 20, UpdateTime: '2026-12-09T14:24:55+08:00' }
        ]
      };
      q('#btnTdxSync').click();
    });
    step('驗證第一次 TDX 同步、手動鎖定與第二次同步', function () {
      var r301 = findRow('301');
      var inb = q('#inboundAlertBox');
      T('S31 TDX 同步帶入 301 +16（TDX・員林）且更新今日 1 次',
        r301.querySelector('.delay-input').value === '16' &&
        r301.textContent.indexOf('TDX・員林') >= 0 &&
        q('#tdxMeta').textContent.indexOf('今日 1 次') >= 0);
      T('S32 #7 外段預警橫幅自動偵測畫面外 114（+20分・高雄）導致小葉失接',
        inb.hidden === false && inb.textContent.indexOf('114') >= 0 && inb.textContent.indexOf('小葉') >= 0);

      // 手動鎖定 102=45 再做第二次 TDX 同步
      var inp102 = findRow('102').querySelector('.delay-input');
      inp102.value = '45';
      inp102.dispatchEvent(new Event('change', { bubbles: true }));
      window.__TDX_PAYLOAD__ = {
        UpdateTime: '2026-12-09T14:30:10+08:00',
        SrcUpdateTime: '2026-12-09T14:30:00+08:00',
        TrainLiveBoards: [
          { TrainNo: '301', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 0, DelayTime: 22, UpdateTime: '2026-12-09T14:29:50+08:00' },
          { TrainNo: '102', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 1, DelayTime: 8, UpdateTime: '2026-12-09T14:29:52+08:00' },
          { TrainNo: '114', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 1, DelayTime: 20, UpdateTime: '2026-12-09T14:29:55+08:00' }
        ]
      };
      q('#btnTdxSync').click();
    });
    step('驗證手動鎖定保留、解鎖跟隨 TDX 與即時異常模式', function () {
      T('S33 301 更新為 22（↑+6），手動鎖定 102 維持 45（TDX +8）不被洗掉',
        findRow('301').querySelector('.delay-input').value === '22' &&
        findRow('301').textContent.indexOf('↑+6') >= 0 &&
        findRow('102').querySelector('.delay-input').value === '45' &&
        findRow('102').textContent.indexOf('手動') >= 0);
      findRow('102').querySelector('.unlock-btn').click();
      T('S34 點「跟隨TDX」解鎖 102 恢復 TDX 即時值 8 分',
        findRow('102').querySelector('.delay-input').value === '8');

      // 切即時異常模式
      q('#btnInboundToLive').click();
    });
    step('Stage 2：即時異常、全天勤務抽屜（含隔日首班）與待機名單管理', function () {
      T('S35 即時異常模式自動列出 301/114/102 共 3 車並隱藏重複外段橫幅',
        stats().t === '3' && !!findRow('114') && q('#inboundAlertBox').hidden === true);

      // 點車長姓名開啟全天勤務抽屜（含報到、301/303、隔日首班 102）
      var xlBtn = document.querySelector('#chainBox [data-crew-name="小林"]');
      if (xlBtn) xlBtn.click();
      var cdTxt = q('#crewDrawer').textContent || '';
      T('S36 全天勤務抽屜顯示小林報到、301/303 與隔日首班 102（04:57）',
        q('#crewDrawer').hidden === false && cdTxt.indexOf('報到') >= 0 && cdTxt.indexOf('102') >= 0 && cdTxt.indexOf('04:57') >= 0);
      q('#btnCloseCrewDrawer').click();

      // 開啟待機名單抽屜（嚴格排除日管王內勤、偵測中場空檔、支援手動新增與移除）
      q('#btnResources').click();
      setVal('#resStation', '彰化');
      q('#resStation').dispatchEvent(new Event('input', { bubbles: true }));
      setVal('#resTime', '13:00');
      var resTxt = q('#resourceDrawer').textContent || '';
      T('S37 待機抽屜列阿備（統一稱待機）、中場空檔小林（餘 55 分）且嚴格排除日管王內勤',
        q('#resourceDrawer').hidden === false && resTxt.indexOf('阿備') >= 0 &&
        resTxt.indexOf('王內勤') < 0 && q('#resRestList').textContent.indexOf('55') >= 0);
      q('#standbyName').value = '陳機動';
      q('#standbyStation').value = '彰化';
      q('#standbyStart').value = '10:00';
      q('#standbyEnd').value = '18:00';
      q('#btnAddStandby').click();
      T('S38 手動新增待機人員陳機動立即生效且可移除',
        q('#resStandbyList').textContent.indexOf('陳機動') >= 0 && q('#btnResources').textContent.indexOf('(2)') >= 0);
      q('#resStandbyList .res-del-btn').click();
      T('S39 移除手動待機人員後名單即時移除', q('#resStandbyList').textContent.indexOf('陳機動') < 0);
      q('#btnCloseResDrawer').click();

      // 切回起訖區間準備測試 Stage 3 & Stage 4
      setMode('section');
      comboPick('#fromStation', '彰化');
      comboPick('#toStation', '嘉義');
      setVal('#timeFrom', '14:00');
      setVal('#timeTo', '16:00');
      q('#btnQuery').click();
    });

    step('Stage 3：#2 ETR 推演、3 句人話處置（全停／截短折返）與 🔴 人車異地', function () {
      q('#btnClearSim').click();
      // 手動鎖定 101=25，套用 ETR 15:00 / 間隔 8 分
      var inp101 = findRow('101').querySelector('.delay-input');
      inp101.value = '25';
      inp101.dispatchEvent(new Event('change', { bubbles: true }));
      q('#etrTime').value = '15:00';
      q('#etrHeadway').value = '8';
      q('#etrPerDir').checked = false;
      q('#btnApplyEtr').click();
      T('S40 #2 ETR 階梯推演：301(+60, ETR#1)、201(+63)、102(+64)，並保留手動鎖定 101=25',
        findRow('301').querySelector('.delay-input').value === '60' &&
        findRow('301').textContent.indexOf('ETR #1') >= 0 &&
        findRow('201').querySelector('.delay-input').value === '63' &&
        findRow('102').querySelector('.delay-input').value === '64' &&
        findRow('101').querySelector('.delay-input').value === '25');

      // 301 整班停駛 → 人車異地（留彰化 ≠ 303 嘉義開）
      q('#btnClearSim').click();
      findRow('301').querySelector('.disp-btn').click();
      q('input[name="dispMode"][value="cancel"]').checked = true;
      q('input[name="dispMode"][value="cancel"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#btnSaveDisp').click();
      T('S41 301 整班停駛：右欄紅卡顯示「人車異地·留彰化」、待處理＝1',
        findRow('301').textContent.indexOf('全停') >= 0 &&
        q('#statMissed').textContent === '1' &&
        chainBlockText('小林').indexOf('人車異地·留彰化') >= 0);

      // 301 截短於員林折返改開 102（整備 15 分）
      findRow('301').querySelector('.disp-btn').click();
      q('input[name="dispMode"][value="cut"]').checked = true;
      q('input[name="dispMode"][value="cut"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#dispCutStation').value = '員林';
      q('#dispReturnTrain').value = '102';
      q('#dispPrepMin').value = '15';
      q('#dispReturnTrain').dispatchEvent(new Event('input', { bubbles: true }));
      q('#btnSaveDisp').click();
      T('S42 301 員林折返→102：102 顯示連動「由301折返」、右欄同時出現 102 缺車長與 303 人車異地（待處理＝2）',
        findRow('301').textContent.indexOf('折返·員林→102') >= 0 &&
        findRow('102').textContent.indexOf('由301折返') >= 0 &&
        q('#statMissed').textContent === '2',
        'missed=' + q('#statMissed').textContent);

      // Stage 4：右欄卡片內「直接一鍵折返改開」（不開獨立工作台彈窗！）
      var card102 = null;
      document.querySelectorAll('#chainBox .action-card.sev-missed').forEach(function (el) {
        if (el.textContent.indexOf('102 次') >= 0) card102 = el;
      });
      var firstPick = card102 ? card102.querySelector('.pick-btn') : null;
      T('S43 右欄 102 缺口卡內直接推薦首位「折返改開 小林（原車折返）」且排除日管王內勤',
        !!firstPick && firstPick.textContent.indexOf('折返改開 小林') >= 0 &&
        card102.textContent.indexOf('王內勤') < 0,
        firstPick ? firstPick.textContent : 'null');

      // 先把小林標為已通知，再點一鍵「折返改開 小林」→ 驗證 102 消化、303 留帳守恆、小林重設未通知
      var xlNotifyBtn = document.querySelector('#chainBox .action-card[data-name="小林"] .notify-btn');
      if (xlNotifyBtn && xlNotifyBtn.textContent.indexOf('通知') >= 0 && xlNotifyBtn.textContent.indexOf('已通知') < 0) xlNotifyBtn.click();
      firstPick.click();
      var xlNotifyAfter = document.querySelector('#chainBox .action-card[data-name="小林"] .notify-btn');
      T('S44 一鍵折返改開後：待處理 2→1（102 消化移入已調度、303 留帳守恆）且異動車長小林重設為未通知',
        q('#statMissed').textContent === '1' &&
        q('#chainBox').textContent.indexOf('已調度完成（1）') >= 0 &&
        q('#chainBox').textContent.indexOf('✓ 折返改開') >= 0 &&
        !!xlNotifyAfter && xlNotifyAfter.textContent.indexOf('已通知') < 0,
        'missed=' + q('#statMissed').textContent);

      // 漏派防線 ④：尚有 303 缺口時按統一「複製派令／通報」→ 彈出總檢核攔截視窗
      q('#btnCopyOrder').click();
      T('S45 漏派防線 ④：仍有 303 缺口時按複製彈出總檢核攔截視窗',
        q('#auditModal').hidden === false && q('#auditLeakList').textContent.indexOf('303 次') >= 0);

      // 主管點「仍複製通報／派令」→ 產出含折返改開＋未補缺口明細之 LINE 派令
      q('#btnAuditForceCopy').click();
      T('S46 強制複製產出 LINE 派令（含【折返改開】小林與尚有未補派缺口 1 趟）',
        q('#auditModal').hidden === true &&
        window.__LAST_DISPATCH_ORDER__.indexOf('【折返改開】小林') >= 0 &&
        window.__LAST_DISPATCH_ORDER__.indexOf('⚠️ 尚有未補派缺口（1 趟') >= 0);

      // 再一鍵派同站滯留車長「大華（滯留）」補齊 303（優先度 ① 排在 ② 待機阿備前）→ 待處理歸零！
      var card303 = q('#chainBox .action-card.sev-missed');
      var pickBtns303 = card303 ? card303.querySelectorAll('.pick-btn') : [];
      T('S47 右欄 303 缺口卡依優先序直接提供「派 大華（滯留）」與「派 阿備（待機）」',
        pickBtns303.length >= 2 &&
        pickBtns303[0].textContent.indexOf('大華') >= 0 &&
        pickBtns303[1].textContent.indexOf('阿備') >= 0,
        card303 ? card303.textContent : 'null');
      pickBtns303[0].click();
      T('S48 一鍵補齊 303 後待處理歸零（0）、無任何紅卡且已調度完成顯示 2 筆',
        q('#statMissed').textContent === '0' &&
        document.querySelectorAll('#chainBox .action-card.sev-missed').length === 0 &&
        q('#chainBox').textContent.indexOf('已調度完成（2）') >= 0);

      q('#btnCopyOrder').click();
      T('S49 無漏派時按複製派令直接放行（不彈攔截視窗）且含 2 筆調度明細',
        q('#auditModal').hidden === true &&
        window.__LAST_DISPATCH_ORDER__.indexOf('共 2 筆') >= 0);

      // 頂部「↩ 復原」回復 303 缺口
      q('#btnUndoInline').click();
      T('S50 點「↩ 復原」立即還原 303 缺口（待處理＝1）',
        q('#statMissed').textContent === '1' && q('#chainBox').textContent.indexOf('已調度完成（1）') >= 0);

      // 切到指定車次 114 測 #3 南北分拆特開
      q('#btnClearSim').click();
      setMode('train');
      setVal('#trainNo', '114');
      setVal('#trainDelay', '40');
      q('#btnQuery').click();
    });

    step('Stage 3：#3 指定車次 114 南北分拆特開（北段準點 +0 不誤判）', function () {
      T('S51 114 延誤 +40 未分拆前 3 位車長全待處理（statMissed=3）',
        q('#statMissed').textContent === '3', '實際 ' + q('#statMissed').textContent);
      q('#trainSummary .disp-btn').click();
      q('input[name="dispMode"][value="split"]').checked = true;
      q('input[name="dispMode"][value="split"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('#dispSplitStation').value = '彰化';
      q('input[name="dispSpecialSide"][value="north"]').checked = true;
      q('#dispOtherCancel').checked = false;
      q('#dispSplitStation').dispatchEvent(new Event('input', { bubbles: true }));
      var spPrev = q('#dispSplitPreview').textContent || '';
      T('S52 分拆預覽即時區分小周（特開準點 +0）與小葉／小陳（事故側 +40 分）',
        spPrev.indexOf('小周') >= 0 && spPrev.indexOf('特開準點 +0') >= 0 &&
        spPrev.indexOf('小葉') >= 0 && spPrev.indexOf('事故側 +40 分') >= 0);
      q('#btnSaveDisp').click();
      T('S53 114 彰化北段特開套用後：待處理 3→2，小周收進正常摺疊並標「特開+0」絕不誤判',
        q('#statMissed').textContent === '2' &&
        q('#chainBox details.ok-collapse').textContent.indexOf('小周') >= 0 &&
        q('#chainBox details.ok-collapse').textContent.indexOf('特開+0') >= 0,
        'missed=' + q('#statMissed').textContent);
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
    setTimeout(next, 1600);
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
