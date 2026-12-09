#!/usr/bin/env node
// ============================================================
// test/run-affected.js——受影響列車「純邏輯」測試（affected-plan.md §14）
// 測 docs/affected-core.js（無 DOM、無 fetch），Node 直接 require。
// 跑法：node test\run-affected.js　（全過 → 輸出 AFF CORE ALL PASSED）
// ============================================================
'use strict';

const path = require('path');
const CORE = require(path.join(__dirname, '..', 'docs', 'affected-core.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (detail ? '　→ ' + detail : '')); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, '實際 ' + JSON.stringify(actual) + '，預期 ' + JSON.stringify(expected));
}

// ============================================================
// 假站序（pos 沿線遞增＝南下；站碼排序）
// ============================================================
const STATIONS = [
  { id: '0900', name: '基隆', pos: 0, inStationTable: true },
  { id: '1000', name: '台北', pos: 1, inStationTable: true },
  { id: '1210', name: '新竹', pos: 2, inStationTable: true },
  { id: '3300', name: '臺中', pos: 3, inStationTable: true },
  { id: '3360', name: '彰化', pos: 4, inStationTable: true },
  { id: '3410', name: '員林', pos: 5, inStationTable: true },
  { id: '3470', name: '斗六', pos: 6, inStationTable: true },
  { id: '4060', name: '民雄', pos: 7, inStationTable: true },
  { id: '4080', name: '嘉義', pos: 8, inStationTable: true },
  { id: '4400', name: '高雄', pos: 9, inStationTable: true }
];
const IDX = CORE.makeIndex(STATIONS);
const nameOf = (id) => { const s = STATIONS.find((x) => x.id === id); return s ? s.name : id; };
const idOf = (name) => IDX.nameToId[CORE.normStn(name)];

// 南下車次：台北 8:00 → 臺中 9:00 → 彰化 10:00 → 嘉義 11:00
const T_SOUTH = {
  no: '101', type: '自強', typeCode: '11', headsign: '往嘉義', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['1000', 480, 480], ['3300', 540, 542], ['3360', 600, 602], ['4080', 660, 660]
  ]
};
// 北上車次：高雄 8:20 → 嘉義 9:20 → 彰化 10:20 → 台北 11:20
const T_NORTH = {
  no: '102', type: '自強', typeCode: '11', headsign: '往台北', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['4400', 500, 500], ['4080', 560, 562], ['3360', 620, 622], ['1000', 680, 680]
  ]
};
// 通過彰化（不停靠）：臺中 8:20 → 員林 9:40 → 嘉義 11:00
const T_PASS_CH = {
  no: '201', type: '區間', typeCode: '6', headsign: '往嘉義', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['3300', 500, 500], ['3410', 580, 582], ['4080', 660, 660]
  ]
};
// 通過員林＋民雄：臺中 8:00 → 彰化 9:30 → 嘉義 11:40
const T_PASS_BOTH = {
  no: '202', type: '區間', typeCode: '6', headsign: '往嘉義', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['3300', 480, 480], ['3360', 570, 572], ['4080', 700, 700]
  ]
};
// 跨夜車次：高雄 23:00 → 嘉義 23:57→(隔日)00:17 → 彰化 01:20 → 台北 02:30
const T_CROSS = {
  no: '501', type: '區間', typeCode: '6', headsign: '往台北', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '在嘉義跨日。', stops: [
    ['4400', 1380, 1380], ['4080', 1437, 1457], ['3360', 1520, 1522], ['1000', 1590, 1590]
  ]
};

// ============================================================
// §14 案例 14：車次後綴正規化
// ============================================================
eq('14a 1288便 → 1288', CORE.normalizeTrainNo('1288便'), '1288');
eq('14b 3148(3146) → 3148', CORE.normalizeTrainNo('3148(3146)'), '3148');
eq('14c 115A 的 A 保留', CORE.normalizeTrainNo('115A'), '115A');
eq('14d 3292B便 → 3292B', CORE.normalizeTrainNo('3292B便'), '3292B');
eq('14e 純數字原樣', CORE.normalizeTrainNo('2204'), '2204');
ok('14f 車次比對：1288 不等於 12885（數字邊界）', CORE.normalizeTrainNo('1288') !== CORE.normalizeTrainNo('12885'));

// ============================================================
// §14 案例 1／2：端點有停靠，時段重疊／不重疊（L1）
// ============================================================
const tvS = CORE.traverseSection(T_SOUTH, idOf('彰化'), idOf('嘉義'), IDX.posById, nameOf);
ok('1a 南下車 traverse 成功', !!tvS);
eq('1b 進入＝彰化開車 602（進入端開車時間，§5 Step 2.3）', tvS && tvS.enter, 602);
eq('1c 離開＝嘉義到達 660', tvS && tvS.exit, 660);
eq('1d 方向＝南下', tvS && tvS.south, true);
ok('1e 時段 10:30–11:30 重疊 → 入選（進入 600 < 690 且 離開 660 > 630）',
  tvS && tvS.enter < 690 && tvS.exit > 630);
ok('2a 時段 11:00–12:00 不重疊（進入 600 < 720 但 離開 660 ≮ 660 → 排除）',
  tvS && !(tvS.enter < 720 && tvS.exit > 660));
const tvN = CORE.traverseSection(T_NORTH, idOf('彰化'), idOf('嘉義'), IDX.posById, nameOf);
eq('2b 北上車進入端＝嘉義（先遇到，開車 562）', tvN && tvN.enter, 562);
eq('2c 北上車離開端＝彰化（到達 620）', tvN && tvN.exit, 620);
eq('2d 方向＝北上', tvN && tvN.south, false);

// ============================================================
// §14 案例 3／4：一端／兩端不停靠 → 內插推估（§7）
// ============================================================
const tvP1 = CORE.traverseSection(T_PASS_CH, idOf('彰化'), idOf('嘉義'), IDX.posById, nameOf);
ok('3a 一端不停靠（彰化）→ 內插入選', !!tvP1 && !tvP1.enterStop && tvP1.exitStop);
// 內插：臺中(pos3) 8:20 dep 500 → 員林(pos5) 9:40 arr 580；彰化 pos4 剛好中點 → 540（9:00）
eq('3b 彰化通過時間＝500 + (4-3)/(5-3)×(580-500) = 540', tvP1 && tvP1.enter, 540);
ok('3c 推估來源 tooltip 有前後站', !!(tvP1 && tvP1.approx.enter && tvP1.approx.enter.from && tvP1.approx.enter.to));
const tvP2 = CORE.traverseSection(T_PASS_BOTH, idOf('員林'), idOf('民雄'), IDX.posById, nameOf);
ok('4a 兩端都不停靠 → 推估範圍', !!tvP2 && !tvP2.enterStop && !tvP2.exitStop);
// 員林 pos5：彰化(pos4) 開車 572 → 嘉義(pos8) 到達 700 → 572 + (5-4)/(8-4)×128 = 604
eq('4b 員林通過時間 ≈ 604', tvP2 && tvP2.enter, 604);
// 民雄 pos7：572 + (7-4)/(8-4)×128 = 668
eq('4c 民雄通過時間 ≈ 668', tvP2 && tvP2.exit, 668);
// 站序位置在行駛範圍外 → 不經過（null）
const tvOut = CORE.traverseSection(T_PASS_CH, idOf('基隆'), idOf('台北'), IDX.posById, nameOf);
eq('4d 端點在行駛範圍外 → null', tvOut, null);
// 邊界切到（時段邊界在進入/離開之間）→「可能受影響」判定輸入
const possible = tvP2 && ((590 > tvP2.enter && 590 < tvP2.exit) || (620 > tvP2.enter && 620 < tvP2.exit));
ok('4e 時段邊界 9:50/10:20 切進推估範圍 → 可能受影響', possible === true);

// ============================================================
// §14 案例 5／6／9：車長分類（L2）
// ============================================================
// 南下 101：彰化(pos4) 進入、嘉義(pos8) 離開
// 5. 車長在事故前下車：台北→臺中（下車站在進入端之前）→ 未受影響
const r5 = CORE.classifyRider(
  { title: '101', station: '台北', toStation: '臺中' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('5a 事故前下車 → 未受影響', r5.affected, false);
// 5b. 下車站＝進入端（台北→彰化）→ 受影響（2026/11/26 起，見案例 18）
const r5b = CORE.classifyRider(
  { title: '101', station: '台北', toStation: '彰化' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('5b 下車站＝進入端 → 受影響', r5b.affected, true);
eq('5c 下車站＝進入端 → 延誤落在 alighting', r5b.delayOn, 'alighting');
// 6. 車長在事故後上車：彰化→高雄（上車站＝進入端？不行——上車站序 ≥ 離開端才算 boarding）
//    嘉義→高雄：上車站＝離開端（嘉義）→ boarding
const r6 = CORE.classifyRider(
  { title: '101', station: '嘉義', toStation: '高雄' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('6a 事故後上車 → 受影響', r6.affected, true);
eq('6b 延誤落在 boarding', r6.delayOn, 'boarding');
// 區間內乘車：台北→高雄（全程在車上）→ alighting
const r6b = CORE.classifyRider(
  { title: '101', station: '台北', toStation: '高雄' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('6c 區間內乘車 → 延誤落在 alighting', r6b.delayOn, 'alighting');
// 9. 同車次多車長：各自用自己的區間
const r9a = CORE.classifyRider(
  { title: '101', station: '台北', toStation: '臺中' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
const r9b = CORE.classifyRider(
  { title: '101', station: '員林', toStation: '嘉義' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
ok('9a 車長 A 未受影響、車長 B 受影響（同車次各自獨立；B 在員林上車＝區間內 → alighting）',
  r9a.affected === false && r9b.affected === true && r9b.delayOn === 'alighting');
// 邊界：下車站序剛好＝進入端（台北→彰化，彰化＝進入端）→ 受影響（2026/11/26 起，案例 18）
ok('9b 下車站＝進入端 → 受影響（原嚴格 ≤，2026/11/26 使用者回饋改）', r5b.affected === true);
// 站名對不到 → 需人工確認
const rBad = CORE.classifyRider(
  { title: '101', station: '鳳鳴', toStation: '嘉義' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('9c 班表站名對不到 → unknownStation', rBad.unknownStation, true);
// 臺/台正規化：班表寫「台中」、時刻表寫「臺中」
const rTai = CORE.classifyRider(
  { title: '101', station: '台北', toStation: '高雄' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
ok('9d 台/臺 正規化正常分類', rTai.affected === true && rTai.unknownStation !== true);
// 北上車的對稱檢查：102 嘉義→彰化（南下方向區間查詢 彰化→嘉義）
// 北上 102：嘉義(pos8) 先遇到＝進入端 560；車長 高雄→嘉義（下車站＝進入端）→ 受影響（2026/11/26 起）
const rN = CORE.classifyRider(
  { title: '102', station: '高雄', toStation: '嘉義' },
  tvN, IDX, idOf('彰化'), idOf('嘉義'));
eq('9e 北上車：下車站＝進入端 → 受影響（對稱）', rN.affected, true);
eq('9e2 北上車：下車站＝進入端 → alighting', rN.delayOn, 'alighting');
const rN2 = CORE.classifyRider(
  { title: '102', station: '彰化', toStation: '台北' },
  tvN, IDX, idOf('彰化'), idOf('嘉義'));
eq('9f 北上車：上車站＝離開端（彰化）→ boarding', rN2.delayOn, 'boarding');

// ============================================================
// §14 案例 7／8／10／11／12／13：影響鏈（L3）
// ============================================================
// 7. 緩衝剛好門檻 → 正常；9 → 不足；−6 → 趕不上
const c7a = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 0, delayOn: 'alighting',
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: {}, threshold: 10
});
eq('7a 原定餘裕 54 分 → 正常', c7a.next.status, 'ok');
const c7b = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 50, delayOn: 'alighting',       // +50 → 16:10 到，緩衝 4 分
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: {}, threshold: 10
});
eq('7b +50 → 緩衝 4 分 → 不足', c7b.next.status, 'short');
eq('7c +50 → 抵達 16:10（970）', c7b.arrNew, 970);
const c7d = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 60, delayOn: 'alighting',       // +60 → 緩衝 −6
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: {}, threshold: 10
});
eq('7d +60 → 緩衝 −6 → 趕不上', c7d.next.status, 'missed');
eq('7e 緩衝值 −6', c7d.next.buffer, -6);
// 緩衝剛好等於門檻 → 不篩（嚴格 <，§13）
const c7f = CORE.buildChain({
  seg: { title: 'X', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: 'X', delay: 44, delayOn: 'alighting',          // 緩衝剛好 10
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: {}, threshold: 10
});
eq('7f 緩衝剛好等於門檻 → 正常（嚴格 <）', c7f.next.status, 'ok');
// 下一班自身也有延誤 → 用調整後出發時間算緩衝（§13）
const c7g = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 50, delayOn: 'alighting',
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: { '3029': 5 }, threshold: 10
});
eq('7g 下一班自身 +5 → 緩衝 4+5=9 → 不足', c7g.next.status, 'short');

// 8. 同一車次續開（兩天班）→ 延誤直接帶入
const c8 = CORE.buildChain({
  seg: { title: '501', station: '嘉義', toStation: '彰化', dep: 880, arr: 920 },
  trainNo: '501', delay: 30, delayOn: 'alighting',
  next: { title: '501', station: '彰化', toStation: '台北', dep: 925, arr: 1050 },
  delays: {}, threshold: 10
});
eq('8a 同一車次續開 → samecontinue', c8.next.kind, 'samecontinue');
ok('8b 不做緩衝檢查（無 buffer 值）', c8.next.buffer === undefined);

// 10. 跨夜（>1440 分鐘）：fmtMin 與鏈
eq('10a fmtMin(1457)＝+1 00:17', CORE.fmtMin(1457), '+1 00:17');
eq('10b fmtMin(600)＝10:00', CORE.fmtMin(600), '10:00');
const tvCross = CORE.traverseSection(T_CROSS, idOf('嘉義'), idOf('彰化'), IDX.posById, nameOf);
ok('10c 跨夜車 traverse：進入 1457（隔日 00:17 開車）', tvCross && tvCross.enter === 1457);
eq('10d 跨夜車離開 1520（隔日 01:20）', tvCross && tvCross.exit, 1520);
const c10 = CORE.buildChain({
  seg: { title: '501', station: '高雄', toStation: '嘉義', dep: 1380, arr: 1457 },
  trainNo: '501', delay: 0, delayOn: 'alighting',
  next: { title: '502', station: '嘉義', toStation: '彰化', dep: 1450, arr: 1510 },
  delays: {}, threshold: 10
});
eq('10e 下一班在隔日（dep≥1440）→ crossnight', c10.next.kind, 'crossnight');

// 11. 下一班不同站 → 需人工確認
const c11 = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 30, delayOn: 'alighting',
  next: { title: '111', station: '員林', toStation: '台北', dep: 980, arr: 1100 },
  delays: {}, threshold: 10
});
eq('11a 不同站接駁 → difstation', c11.next.kind, 'difstation');
eq('11b 狀態 manual', c11.next.status, 'manual');

// 12. 當日最後一班
const c12 = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: 40, delayOn: 'alighting',
  next: null, delays: {}, threshold: 10
});
eq('12a 無下一班 → lasttrain', c12.next.kind, 'lasttrain');
ok('12b 有延誤時 arrNew 供「收班延後」顯示', c12.arrNew === 960);

// 13. 多筆延誤取 max 不取 sum：同車次延誤為單一值（覆蓋），鏈上各班只用自己的延誤
const delays13 = { '3010': 30 };
delays13['3010'] = 50;   // 同車次再輸入 → 覆蓋（不是 30+50）
delays13['3029'] = 5;
const c13 = CORE.buildChain({
  seg: { title: '3010', station: '嘉義', toStation: '彰化', dep: 831, arr: 920 },
  trainNo: '3010', delay: delays13['3010'], delayOn: 'alighting',
  next: { title: '3029', station: '彰化', toStation: '嘉義', dep: 974, arr: 1043 },
  delays: delays13, threshold: 10
});
eq('13a 同車次延誤覆蓋不累加（50，非 80）', c13.arrNew - c13.arr, 50);
// 本班 +50、下一班自身 +5 → 緩衝以兩班各自的延誤計算（不把 +50 加到下一班）
eq('13b 緩衝＝974+5−(920+50)＝9', c13.next.buffer, 9);

// ============================================================
// 補充：內插極值／防禦
// ============================================================
eq('A1 站序位置不在任何兩停靠站之間 → null',
  CORE.interpolateAt(T_PASS_CH.stops, T_PASS_CH.stops.map((s) => IDX.posById[s[0]]), IDX.posById['0900']), null);
eq('A2 兩停靠站同站序（防除零）→ null',
  CORE.interpolateAt([['3360', 600, 600], ['3410', 660, 660]], [4, 4], 4.5), null);
const tvSame = CORE.traverseSection(T_SOUTH, idOf('彰化'), idOf('彰化'), IDX.posById, nameOf);
eq('A3 起迄相同站 → null（表單已擋，函式防禦）', tvSame, null);
eq('A4 站碼查無 pos → null',
  CORE.traverseSection(T_SOUTH, '9999', idOf('嘉義'), IDX.posById, nameOf), null);

// ============================================================
// 15. 指定車次：輸入正規化／比對（2026/11/26 新增）
// ============================================================
eq('15a 全形 １１５Ａ → 115A', CORE.normalizeTrainInput('１１５Ａ'), '115A');
eq('15b 115 a → 115A', CORE.normalizeTrainInput('115 a'), '115A');
eq('15c 3292B便 → 3292B', CORE.normalizeTrainInput('3292B便'), '3292B');
eq('15d 全形括號 ３１４８（３１４６）→ 3148', CORE.normalizeTrainInput('３１４８（３１４６）'), '3148');
const r15a = CORE.resolveTrainNo('115', ['115A']);
eq('15e 115 只有 115A → 自動對到', r15a.key, '115A');
eq('15f 自動對到規則 suffix', r15a.rule, 'suffix');
const r15b = CORE.resolveTrainNo('115', ['115', '115A']);
eq('15g 115 完全符合優先', r15b.key, '115');
eq('15h 完全符合規則 exact', r15b.rule, 'exact');
const r15c = CORE.resolveTrainNo('115', ['115A', '115B']);
eq('15i 115A/115B 並存 → ambiguous', r15c.rule, 'ambiguous');
eq('15j ambiguous 候選 2 筆', r15c.candidates.length, 2);
const r15d = CORE.resolveTrainNo('270', ['2705']);
eq('15k 270 不誤中 2705', r15d.rule, 'notfound');
const r15e = CORE.resolveTrainNo('115A', ['115']);
eq('15l 115A 不退回 115', r15e.rule, 'notfound');
const r15f = CORE.resolveTrainNo('３１４８（３１４６）', ['3148']);
eq('15m 全形括號 → 3148', r15f.key, '3148');
eq('15n 空輸入 → empty', CORE.resolveTrainNo('  ', ['115']).rule, 'empty');

// ============================================================
// 16. 起訖站搜尋（2026/11/26 新增）
// ============================================================
const ST16 = [
  { id: '1000', name: '臺北', pos: 1 },
  { id: '0900', name: '基隆', pos: 0 },
  { id: '3300', name: '臺中', pos: 3 },
  { id: '3360', name: '彰化', pos: 4 }
];
eq('16a 空查詢 → 全部', CORE.filterStations(ST16, '').length, 4);
eq('16b 空查詢依 pos 排序（基隆第一）', CORE.filterStations(ST16, '')[0].id, '0900');
eq('16c 台北 → 臺北', CORE.filterStations(ST16, '台北')[0].id, '1000');
eq('16d 臺北 → 臺北', CORE.filterStations(ST16, '臺北')[0].id, '1000');
eq('16e 台北站 → 臺北', CORE.filterStations(ST16, '台北站')[0].id, '1000');
eq('16f 站碼 1000 → 臺北', CORE.filterStations(ST16, '1000')[0].id, '1000');
eq('16g 站碼前綴 33 → 臺中/彰化', CORE.filterStations(ST16, '33').length, 2);
eq('16h 查無 → 0', CORE.filterStations(ST16, '火星').length, 0);
eq('16i resolveStation 台北 → 臺北', CORE.resolveStation(ST16, '台北').id, '1000');
eq('16j resolveStation 1000 → 臺北', CORE.resolveStation(ST16, '1000').id, '1000');
eq('16k resolveStation 台北市 → null', CORE.resolveStation(ST16, '台北市'), null);

// ============================================================
// 17. 指定車次：值乘腿排序／交接（2026/11/26 新增）
// ============================================================
const M17 = 60000;
const LEGS17 = [
  { title: '114', station: '彰化', toStation: '新竹', startMs: 630 * M17, endMs: 709 * M17, group: 'A', name: '甲' },
  { title: '114', station: '潮州', toStation: '嘉義', startMs: 450 * M17, endMs: 564 * M17, group: 'A', name: '乙' },
  { title: '114', station: '嘉義', toStation: '彰化', startMs: 566 * M17, endMs: 628 * M17, group: 'A', name: '丙' }
];
const ORD17 = CORE.orderLegs(LEGS17);
eq('17a 依 startMs 排序（潮州→嘉義第一）', ORD17[0].seg.station, '潮州');
eq('17b 第二腿 嘉義→彰化', ORD17[1].seg.station, '嘉義');
eq('17c 第三腿 彰化→新竹', ORD17[2].seg.station, '彰化');
eq('17d 嘉義交接站相同', ORD17[0].handover.sameStation, true);
eq('17e 嘉義交接不同車長', ORD17[0].handover.sameCrew, false);
eq('17f 嘉義交接間隔 2 分', ORD17[0].handover.gapMin, 2);
eq('17g 最後一腿無 handover', ORD17[2].handover, null);
const ORD17B = CORE.orderLegs([
  { title: 'X', station: 'A', toStation: 'B', startMs: 0, endMs: 10 * M17, group: 'A', name: '甲' },
  { title: 'X', station: 'C', toStation: 'D', startMs: 20 * M17, endMs: 30 * M17, group: 'A', name: '乙' }
]);
eq('17h 不同站 → sameStation false', ORD17B[0].handover.sameStation, false);
eq('17i 間隔 10 分', ORD17B[0].handover.gapMin, 10);
const ORD17C = CORE.orderLegs([
  { title: '501', station: '嘉義', toStation: '彰化', startMs: 0, endMs: 10 * M17, group: 'A', name: '甲' },
  { title: '501', station: '彰化', toStation: '台北', startMs: 10 * M17, endMs: 20 * M17, group: 'A', name: '甲' }
]);
eq('17j 同一車長續乘 → sameCrew true', ORD17C[0].handover.sameCrew, true);

// ============================================================
// 18. 2026/11/26 使用者回饋：3207（后里→彰化 11:09–12:20）延誤 90 分
//     A 車長在進入端（彰化）下車 → 抵達也延後 90（13:50）→ 接不上 2173（彰化 13:46 開）
//     原規則「下車站序 ≤ 進入端 → 未受影響」會漏掉這條鏈，改為 < 進入端才算未受影響。
// ============================================================
const r18 = CORE.classifyRider(
  { title: '3207', station: '臺中', toStation: '彰化' },
  tvS, IDX, idOf('彰化'), idOf('嘉義'));
eq('18a 3207 在進入端（彰化）下車 → 受影響', r18.affected, true);
eq('18b 延誤落在 alighting', r18.delayOn, 'alighting');
const ch18 = CORE.buildChain({
  seg: { title: '3207', station: '后里', toStation: '彰化', dep: 669, arr: 740 },   // 11:09–12:20
  trainNo: '3207', delay: 90, delayOn: 'alighting',
  next: { title: '2173', station: '彰化', toStation: '嘉義', dep: 826, arr: 910 },  // 13:46–15:10
  delays: {}, threshold: 10
});
eq('18c 3207＋90 → 彰化 13:50 到（arrNew＝830）', ch18.arrNew, 830);
eq('18d 2173 13:46 開 → 緩衝 −4 分', ch18.next.buffer, -4);
eq('18e 狀態＝趕不上（missed）', ch18.next.status, 'missed');
eq('18f 未延誤時緩衝 86 分（正常）',
  CORE.buildChain({
    seg: { title: '3207', station: '后里', toStation: '彰化', dep: 669, arr: 740 },
    trainNo: '3207', delay: 0, delayOn: 'alighting',
    next: { title: '2173', station: '彰化', toStation: '嘉義', dep: 826, arr: 910 },
    delays: {}, threshold: 10
  }).next.status, 'ok');

// ============================================================
// 19. 2026/11/27 使用者回饋：路線折返車（554 潮州→花蓮）——
//     全車首末站 45→70 是「南下」，但彰化–嘉義這一段是北上（順向）。
//     方向必須用「區間進入端→離開端」的站序判定，不能用全車首末站。
// ============================================================
const STATIONS_554 = [
  { id: '0900', name: '七堵', pos: 0 },
  { id: '1000', name: '臺北', pos: 5 },
  { id: '3360', name: '彰化', pos: 20 },
  { id: '3410', name: '員林', pos: 25 },
  { id: '4080', name: '嘉義', pos: 30 },
  { id: '5000', name: '屏東', pos: 40 },
  { id: '5050', name: '潮州', pos: 45 },
  { id: '7360', name: '瑞芳', pos: 60 },
  { id: '7000', name: '花蓮', pos: 70 }
];
const IDX_554 = CORE.makeIndex(STATIONS_554);
const nameOf554 = (id) => { const s = STATIONS_554.find((x) => x.id === id); return s ? s.name : id; };
const idOf554 = (name) => IDX_554.nameToId[CORE.normStn(name)];
// 554：潮州 11:40/11:50 → 屏東 12:00/12:02 → 嘉義 13:00/13:10 → 彰化 13:50/14:00
//      → 七堵 15:00/15:05 → 瑞芳 15:30/15:32 → 花蓮 16:00
const T_554 = {
  no: '554', type: '莒光', typeCode: '8', headsign: '往花蓮', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['5050', 700, 710], ['5000', 720, 722], ['4080', 780, 790],
    ['3360', 830, 840], ['0900', 900, 905], ['7360', 930, 932], ['7000', 960, 960]
  ]
};
const tv554 = CORE.traverseSection(T_554, idOf554('彰化'), idOf554('嘉義'), IDX_554.posById, nameOf554);
ok('19a 554 traverse 成功', !!tv554);
eq('19b 方向＝順向（北上；全車首末站是「南下」，不可用）', tv554 && tv554.south, false);
eq('19c 進入＝嘉義開車 790', tv554 && tv554.enter, 790);
eq('19d 離開＝彰化到達 830', tv554 && tv554.exit, 830);
eq('19e 進入端站序＝嘉義 30', tv554 && tv554.enterPos, 30);
eq('19f 離開端站序＝彰化 20', tv554 && tv554.exitPos, 20);
const r554a = CORE.classifyRider(
  { title: '554', station: '潮州', toStation: '屏東' },
  tv554, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('19g 潮州→屏東（事故前下車）→ 未受影響', r554a.affected, false);
eq('19h 潮州→屏東 無延誤落點', r554a.delayOn, null);
const r554b = CORE.classifyRider(
  { title: '554', station: '屏東', toStation: '嘉義' },
  tv554, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('19i 屏東→嘉義（進入端下車）→ 受影響', r554b.affected, true);
eq('19j 延誤落在 alighting', r554b.delayOn, 'alighting');
const r554c = CORE.classifyRider(
  { title: '554', station: '彰化', toStation: '七堵' },
  tv554, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('19k 彰化→七堵（離開端上車）→ boarding', r554c.delayOn, 'boarding');
const r554d = CORE.classifyRider(
  { title: '554', station: '潮州', toStation: '彰化' },
  tv554, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('19l 潮州→彰化（貫穿區間）→ alighting', r554d.delayOn, 'alighting');

// ============================================================
// 20. 折返車「一端不停靠」：誰先到用時間比（不用全車方向）
//     員林(25) 不停靠，內插自 嘉義 dep 790 → 彰化 arr 830 的中點 ＝ 810
// ============================================================
const tv554p = CORE.traverseSection(T_554, idOf554('員林'), idOf554('嘉義'), IDX_554.posById, nameOf554);
ok('20a 員林–嘉義 traverse 成功（員林不停靠＝離開端推估）', !!tv554p && tv554p.enterStop && !tv554p.exitStop);
eq('20b 進入＝嘉義開車 790（不是員林）', tv554p && tv554p.enter, 790);
eq('20c 離開＝員林內插 810', tv554p && tv554p.exit, 810);
eq('20d 方向＝順向', tv554p && tv554p.south, false);

// ============================================================
// 21. 起迄相同站（折返車也一樣）→ null
// ============================================================
eq('21a 嘉義→嘉義 → null',
  CORE.traverseSection(T_554, idOf554('嘉義'), idOf554('嘉義'), IDX_554.posById, nameOf554), null);

// ============================================================
// 22. 反向折返鏡像：花蓮→潮州。全車首末站 70→45 是「北上」，
//     但彰化–嘉義這一段是南下（逆向）
// ============================================================
const T_554_REV = {
  no: '555', type: '莒光', typeCode: '8', headsign: '往潮州', extraTrain: false,
  serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
  note: '', stops: [
    ['7000', 700, 700], ['7360', 730, 732], ['0900', 800, 805],
    ['3360', 850, 860], ['4080', 890, 900], ['5000', 930, 932], ['5050', 950, 950]
  ]
};
const tvRev = CORE.traverseSection(T_554_REV, idOf554('彰化'), idOf554('嘉義'), IDX_554.posById, nameOf554);
eq('22a 方向＝逆向（南下）', tvRev && tvRev.south, true);
eq('22b 進入＝彰化開車 860', tvRev && tvRev.enter, 860);
eq('22c 離開＝嘉義到達 890', tvRev && tvRev.exit, 890);
eq('22d 進入端站序＝彰化 20', tvRev && tvRev.enterPos, 20);
eq('22e 離開端站序＝嘉義 30', tvRev && tvRev.exitPos, 30);
const rRevA = CORE.classifyRider(
  { title: '555', station: '花蓮', toStation: '七堵' },
  tvRev, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('22f 花蓮→七堵（事故前下車）→ 未受影響', rRevA.affected, false);
const rRevB = CORE.classifyRider(
  { title: '555', station: '屏東', toStation: '潮州' },
  tvRev, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('22g 屏東→潮州（事故後上車）→ boarding', rRevB.delayOn, 'boarding');
const rRevC = CORE.classifyRider(
  { title: '555', station: '彰化', toStation: '嘉義' },
  tvRev, IDX_554, idOf554('彰化'), idOf554('嘉義'));
eq('22h 彰化→嘉義（區間內）→ alighting', rRevC.delayOn, 'alighting');

// ============================================================
// 23. 2026/11/30：便乘（車次＋便）判斷與指定車次分離交班
// ============================================================
eq('23a isDeadheadTrain 1288便 → true', CORE.isDeadheadTrain('1288便'), true);
eq('23b isDeadheadTrain 3292B便 → true', CORE.isDeadheadTrain('3292B便'), true);
eq('23c isDeadheadTrain 3217 → false', CORE.isDeadheadTrain('3217'), false);
eq('23d isDeadheadTrain 115A → false', CORE.isDeadheadTrain('115A'), false);
// 2274：同起站同時開車，2274便（嘉義→民雄 19:56–20:05）與 2274（嘉義→彰化 19:56–21:20）
// 便乘不得排在值乘前面、不得產生「交接站不一致」
const ORD23A = CORE.orderLegs([
  { title: '2274便', station: '嘉義', toStation: '民雄', startMs: 1196 * M17, endMs: 1205 * M17, group: 'A', name: '甲' },
  { title: '2274', station: '嘉義', toStation: '彰化', startMs: 1196 * M17, endMs: 1280 * M17, group: 'A', name: '乙' }
]);
eq('23e 2274 值乘排第一', ORD23A[0].seg.title, '2274');
eq('23f 2274 值乘 isDeadhead=false, dutyIndex=0', ORD23A[0].isDeadhead === false && ORD23A[0].dutyIndex === 0, true);
eq('23g 2274 值乘無交班（不與便乘交接）', ORD23A[0].handover, null);
eq('23h 2274便 排第二且 isDeadhead=true', ORD23A[1].seg.title === '2274便' && ORD23A[1].isDeadhead === true, true);
eq('23i 2274便 無交班', ORD23A[1].handover, null);
// 3217：兩段值乘（彰化→嘉義、嘉義→潮州）＋ 一位便乘（屏東→潮州）
const ORD23B = CORE.orderLegs([
  { title: '3217', station: '嘉義', toStation: '潮州', startMs: 883 * M17, endMs: 1072 * M17, group: 'A', name: '甲' },
  { title: '3217便', station: '屏東', toStation: '潮州', startMs: 1053 * M17, endMs: 1072 * M17, group: 'B', name: '乙' },
  { title: '3217', station: '彰化', toStation: '嘉義', startMs: 790 * M17, endMs: 881 * M17, group: 'C', name: '丙' }
]);
eq('23j 3217 第 1 段彰化→嘉義', ORD23B[0].seg.station === '彰化' && ORD23B[0].dutyIndex === 0, true);
eq('23k 3217 第 1→2 段正常嘉義交班', ORD23B[0].handover && ORD23B[0].handover.sameStation === true && ORD23B[0].handover.gapMin === 2, true);
eq('23l 3217 第 2 段無交班（不接給便乘）', ORD23B[1].handover, null);
eq('23m 3217便 排第 3 且 isDeadhead=true', ORD23B[2].isDeadhead === true && ORD23B[2].handover === null, true);
// 純便乘（如 3251便 兩位）：皆無 handover
const ORD23C = CORE.orderLegs([
  { title: '3251便', station: '嘉義', toStation: '新營', startMs: 1097 * M17, endMs: 1118 * M17, group: 'B', name: '甲' },
  { title: '3251便', station: '屏東', toStation: '潮州', startMs: 1278 * M17, endMs: 1297 * M17, group: 'A', name: '乙' }
]);
eq('23n 純便乘皆 isDeadhead=true 且無 handover', ORD23C.every((x) => x.isDeadhead && x.handover === null), true);

// ============================================================
// 24. 2026/11/30：Schedule_S 備援時刻表合成（迴送車 +A/B、貨車 7xxx）
// ============================================================
eq('24a inferScheduleSTrainType 270A → 迴送', CORE.inferScheduleSTrainType('270A'), '迴送');
eq('24b inferScheduleSTrainType 3292B便 → 迴送', CORE.inferScheduleSTrainType('3292B便'), '迴送');
eq('24c inferScheduleSTrainType 7801 → 貨車', CORE.inferScheduleSTrainType('7801'), '貨車');
eq('24d inferScheduleSTrainType 7202 → 貨車', CORE.inferScheduleSTrainType('7202'), '貨車');
eq('24e inferScheduleSTrainType 114 → 空字串', CORE.inferScheduleSTrainType('114'), '');
// 單段貨車 7801：彰化 05:03 → 嘉義 07:44
const T7801 = CORE.buildTrainFromSegments('7801', [
  { station: '彰化', toStation: '嘉義', dep: 303, arr: 464 }
], IDX);
ok('24f 7801 合成成功且 source=schedule_s、type=貨車', !!T7801 && T7801.source === 'schedule_s' && T7801.type === '貨車');
eq('24g 7801 stops 長度 2', T7801 && T7801.stops.length, 2);
const tv7801 = T7801 && CORE.traverseSection(T7801, idOf('彰化'), idOf('嘉義'), IDX.posById, nameOf);
eq('24h 7801 逆向 303→464', tv7801 && tv7801.south === true && tv7801.enter === 303 && tv7801.exit === 464, true);
// 多段合併 7202（刻意亂序傳入）：高雄 11:00 → 嘉義 14:56；嘉義 15:18 → 彰化 18:30
const T7202 = CORE.buildTrainFromSegments('7202', [
  { station: '嘉義', toStation: '彰化', dep: 918, arr: 1110 },
  { station: '高雄', toStation: '嘉義', dep: 660, arr: 896 }
], IDX);
ok('24i 7202 合併 3 站成功', !!T7202 && T7202.stops.length === 3);
eq('24j 7202 中繼站嘉義保留到/開（896/918）', T7202 && T7202.stops[1][0] === '4080' && T7202.stops[1][1] === 896 && T7202.stops[1][2] === 918, true);
// 跨夜＋重複區段 3292B（ms 模式）
const DAY0 = 1700000000000;
const T3292B = CORE.buildTrainFromSegments('3292B便', [
  { station: '高雄', toStation: '嘉義', startMs: DAY0 + 1429 * 60000, endMs: DAY0 + 1459 * 60000 },
  { station: '嘉義', toStation: '民雄', startMs: DAY0 + 1465 * 60000, endMs: DAY0 + 1475 * 60000 },
  { station: '嘉義', toStation: '民雄', startMs: DAY0 + 1465 * 60000, endMs: DAY0 + 1475 * 60000 }
], IDX, DAY0);
ok('24k 3292B ms 模式去重合併成功且 type=迴送', !!T3292B && T3292B.no === '3292B' && T3292B.type === '迴送' && T3292B.stops.length === 3);
// 站名無法對應 → null
eq('24l 未知站名 → null', CORE.buildTrainFromSegments('115A', [
  { station: '七堵', toStation: '火星', dep: 462, arr: 474 }
], IDX), null);

// ============================================================
// 25. 2026/12/01：風險分級 chainSeverity 與 LINE 通報文字 formatDispatchReport
// ============================================================
eq('25a 趕不上（值乘）嚴重度＝0（最高）', CORE.chainSeverity({ next: { kind: 'buffer', status: 'missed' }, nextSeg: { title: '303' } }), 0);
eq('25b 趕不上（便乘）嚴重度＝1', CORE.chainSeverity({ next: { kind: 'buffer', status: 'missed' }, nextSeg: { title: '303便' } }), 1);
eq('25c 緩衝不足（值乘）嚴重度＝2', CORE.chainSeverity({ next: { kind: 'buffer', status: 'short' }, nextSeg: { title: '303' } }), 2);
eq('25d 緩衝不足（便乘）嚴重度＝3', CORE.chainSeverity({ next: { kind: 'buffer', status: 'short' }, nextSeg: { title: '303便' } }), 3);
eq('25e 需人工確認嚴重度＝4', CORE.chainSeverity({ next: { kind: 'crossnight', status: 'manual' }, nextSeg: { title: '321' } }), 4);
eq('25f 正常嚴重度＝5', CORE.chainSeverity({ next: { kind: 'buffer', status: 'ok' }, nextSeg: { title: '303' } }), 5);
eq('25g 最後一班嚴重度＝6', CORE.chainSeverity({ next: { kind: 'lasttrain', status: 'ok' } }), 6);

const repSec = CORE.formatDispatchReport({
  mode: 'section', date: '2026-12-01', weekday: '二',
  fromName: '彰化', toName: '嘉義', timeFrom: '14:00', timeTo: '16:00', dirText: '雙向', buffer: 10,
  stats: { trains: 2, crew: 2, missed: 1, shortOnly: 1, manual: 0 },
  chains: [
    { name: '小林', group: 'A', label: '067-1', trainNo: '301', isDeadhead: false, section: '彰化→嘉義',
      dep: 840, arr: 900, delay: 15, arrNew: 915,
      nextSeg: { title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 },
      next: { kind: 'buffer', status: 'missed', buffer: -1 } },
    { name: '大華', group: 'B', label: '068-2', trainNo: '102', isDeadhead: true, section: '嘉義→彰化',
      dep: 860, arr: 920, delay: 10, arrNew: 930,
      nextSeg: { title: '305便', station: '彰化', toStation: '臺中', dep: 936, arr: 960 },
      next: { kind: 'buffer', status: 'short', buffer: 6 } }
  ]
});
ok('25h 通報含標題與區間', repSec.indexOf('【受影響列車通報】2026/12/01（二）') >= 0 && repSec.indexOf('彰化 ↔ 嘉義') >= 0);
ok('25i 通報含趕不上與值乘標註', repSec.indexOf('🔴 趕不上') >= 0 && repSec.indexOf('303[值乘]') >= 0 && repSec.indexOf('晚 1 分') >= 0);
ok('25j 通報含緩衝不足與便乘標註', repSec.indexOf('🟠 緩衝不足') >= 0 && repSec.indexOf('102[便乘]') >= 0 && repSec.indexOf('305[便乘]') >= 0);

const repOk = CORE.formatDispatchReport({
  mode: 'train', date: '2026-12-01', weekday: '二', trainNo: '114', run: '高雄→臺中', trainDelay: 0, buffer: 10,
  stats: { trains: 1, crew: 1, missed: 0, shortOnly: 0, manual: 0 },
  chains: [{ name: '小葉', group: 'A', label: '114-1', trainNo: '114', isDeadhead: false, section: '高雄→嘉義',
    dep: 450, arr: 564, delay: 0, arrNew: 564, next: { kind: 'lasttrain', status: 'ok' } }]
});
ok('25k 指定車次皆為當日最後一班時顯示無後續影響班次且不列末班人員明細',
  repOk.indexOf('【指定車次影響通報】') >= 0 &&
  repOk.indexOf('無後續影響班次') >= 0 &&
  repOk.indexOf('小葉') < 0);

// ============================================================
// 26. 2026/12/01：山線／海線分離與支線內插修正
// ============================================================
const STATIONS_MC = [
  { id: '1250', name: '竹南', pos: 0 },
  { id: '2200', name: '大甲', pos: 1 },
  { id: '2230', name: '沙鹿', pos: 2 },
  { id: '3160', name: '苗栗', pos: 3 },
  { id: '3230', name: '豐原', pos: 4 },
  { id: '3300', name: '臺中', pos: 5 },
  { id: '3360', name: '彰化', pos: 6 },
  { id: '3410', name: '員林', pos: 7 }
];
const IDX_MC = CORE.makeIndex(STATIONS_MC);
const nameOfMC = (id) => { const s = STATIONS_MC.find((x) => x.id === id); return s ? s.name : id; };
// 山線車：竹南 10:00 → 苗栗 10:15 → 臺中 10:45 → 彰化 11:00
const T_MTN = {
  no: '114', line: 1, stops: [
    ['1250', 600, 600], ['3160', 615, 615], ['3300', 645, 645], ['3360', 660, 660]
  ]
};
// 海線車：員林 16:40 → 沙鹿 17:20 → 竹南 18:00（不停彰化，彰化在 員林 與 沙鹿 之間）
const T_COAST = {
  no: '554', line: 2, stops: [
    ['3410', 1000, 1000], ['2230', 1040, 1040], ['1250', 1080, 1080]
  ]
};
eq('26a stationLine 2200(大甲)＝2(海線)', CORE.stationLine('2200'), 2);
eq('26b stationLine 3300(臺中)＝1(山線)', CORE.stationLine('3300'), 1);
eq('26c stationLine 3360(彰化)＝0(交會站)', CORE.stationLine('3360'), 0);
eq('26d 山線車 114 查海線大甲–沙鹿 → null（不誤判通過）',
  CORE.traverseSection(T_MTN, '2200', '2230', IDX_MC.posById, nameOfMC), null);
eq('26e 海線車 554 查山線苗栗–臺中 → null（不誤判通過）',
  CORE.traverseSection(T_COAST, '3160', '3300', IDX_MC.posById, nameOfMC), null);
const tvCoastCH = CORE.traverseSection(T_COAST, '3410', '3360', IDX_MC.posById, nameOfMC);
// 排除山線 3 站後：沙鹿 effPos=2、彰化 effPos=3、員林 effPos=4 → 彰化正好在 員林(1000) 與 沙鹿(1040) 中點＝1020！
eq('26f 海線車 554 員林→彰化內插排除山線站數後為中點 1020（非扭曲值）', tvCoastCH && tvCoastCH.exit, 1020);
const tvMtnFY = CORE.traverseSection(T_MTN, '3160', '3230', IDX_MC.posById, nameOfMC);
// 山線 苗栗(eff 1) 615 → 臺中(eff 3) 645，豐原(eff 2) 正好中點＝630
eq('26g 山線車 114 苗栗→豐原內插正確＝630', tvMtnFY && tvMtnFY.exit, 630);

// ============================================================
// 27. 2026/12/01：24 小時制時間輸入正規化與防呆驗證
// ============================================================
eq('27a normalizeTime24 14:00 → 14:00', CORE.normalizeTime24('14:00', false), '14:00');
eq('27b normalizeTime24 9:05 → 09:05', CORE.normalizeTime24('9:05', false), '09:05');
eq('27c normalizeTime24 1430 → 14:30', CORE.normalizeTime24('1430', false), '14:30');
eq('27d normalizeTime24 930 → 09:30', CORE.normalizeTime24('930', false), '09:30');
eq('27e 全形 １６：０５ → 16:05', CORE.normalizeTime24('１６：０５', false), '16:05');
eq('27f 空字串 → 空字串', CORE.normalizeTime24('  ', true), '');
eq('27g 24:00 時段起不允許 → null', CORE.normalizeTime24('24:00', false), null);
eq('27h 24:00 時段迄允許 → 24:00', CORE.normalizeTime24('24:00', true), '24:00');
eq('27i 25:00 → null', CORE.normalizeTime24('25:00', true), null);
eq('27j 14:60 → null', CORE.normalizeTime24('14:60', true), null);
eq('27k abc → null', CORE.normalizeTime24('abc', true), null);
eq('27l parseHM 拒絕 25:00 與 14:60', CORE.parseHM('25:00') === null && CORE.parseHM('14:60') === null, true);

// ============================================================
// 28. 2026/12/07：車次 270（嘉義→花蓮）跨北端八堵↔暖暖東幹線順逆向與內插修正
// ============================================================
const STATIONS_270 = [
  { id: '0900', name: '基隆', pos: 0 },
  { id: '0920', name: '八堵', pos: 2 },
  { id: '0930', name: '七堵', pos: 3 },
  { id: '1000', name: '臺北', pos: 10 },
  { id: '3360', name: '彰化', pos: 65 },
  { id: '4080', name: '嘉義', pos: 81 },
  { id: '4120', name: '新營', pos: 85 },
  { id: '4220', name: '臺南', pos: 95 },
  { id: '4400', name: '高雄', pos: 110 },
  { id: '6000', name: '臺東', pos: 134 },
  { id: '7000', name: '花蓮', pos: 135 },
  { id: '7190', name: '宜蘭', pos: 142 },
  { id: '7230', name: '頭城', pos: 144 },
  { id: '7360', name: '瑞芳', pos: 147 },
  { id: '7390', name: '暖暖', pos: 149 }
];
const IDX_270 = CORE.makeIndex(STATIONS_270);
const nameOf270 = (id) => { const s = STATIONS_270.find((x) => x.id === id); return s ? s.name : id; };
const T_270 = {
  no: '270', type: '自強', line: 1, headsign: '往花蓮',
  stops: [
    ['4080', 352, 352], ['3360', 423, 425], ['1000', 596, 599],
    ['0930', 622, 624], ['7230', 674, 676], ['7190', 691, 693], ['7000', 773, 773]
  ]
};
eq('28a 270 查 彰化↔新營 → null（不因七堵→頭城跨線誤內插嘉義以南並誤判逆向）',
  CORE.traverseSection(T_270, '3360', '4120', IDX_270.posById, nameOf270), null);
eq('28b 270 查 新營↔臺南 → null',
  CORE.traverseSection(T_270, '4120', '4220', IDX_270.posById, nameOf270), null);
eq('28c 270 查 基隆↔七堵 → null（八堵轉東線不經基隆支線）',
  CORE.traverseSection(T_270, '0900', '0930', IDX_270.posById, nameOf270), null);
const tv270_BR = CORE.traverseSection(T_270, '0920', '7360', IDX_270.posById, nameOf270);
ok('28d 270 查 八堵↔瑞芳（兩端皆未停靠但真實通過北端交界）→ 內插成功且為順向',
  !!tv270_BR && tv270_BR.south === false && tv270_BR.enter < tv270_BR.exit);
const tv270_CH = CORE.traverseSection(T_270, '4080', '7000', IDX_270.posById, nameOf270);
eq('28e 270 嘉義→花蓮 全程方向＝順向（south=false）', tv270_CH && tv270_CH.south, false);
eq('28f segmentSouth 嘉義→花蓮＝false（順向）', CORE.segmentSouth('4080', '7000', IDX_270.posById, T_270), false);
eq('28g segmentSouth 七堵→花蓮＝false（順向）', CORE.segmentSouth('0930', '7000', IDX_270.posById, T_270), false);
eq('28h segmentSouth 花蓮→嘉義＝true（逆向）', CORE.segmentSouth('7000', '4080', IDX_270.posById), true);
const tv270_CC = CORE.traverseSection(T_270, '3360', '4080', IDX_270.posById, nameOf270);
const r270_full = CORE.classifyRider({ title: '270', station: '嘉義', toStation: '花蓮' }, tv270_CC, IDX_270, '3360', '4080');
eq('28i 270 車長值乘嘉義→花蓮 於彰化↔嘉義查詢為受影響(alighting)',
  r270_full.affected === true && r270_full.delayOn === 'alighting', true);

// ============================================================
// 29. 2026/12/07：Stage 1 TDX 即時看板解析、手動鎖定雙軌合併與 #7 外段誤點傳入預警
// ============================================================
const tdxSnap1 = CORE.parseTdxLiveBoard({
  UpdateTime: '2026-12-07T14:20:10+08:00',
  SrcUpdateTime: '2026-12-07T14:20:00+08:00',
  TrainLiveBoards: [
    { TrainNo: '301', StationID: '3410', StationName: { Zh_tw: '員林' }, TrainStationStatus: 1, DelayTime: 16, UpdateTime: '2026-12-07T14:19:50+08:00' },
    { TrainNo: '301', StationID: '3360', StationName: { Zh_tw: '彰化' }, TrainStationStatus: 1, DelayTime: 5, UpdateTime: '2026-12-07T14:05:00+08:00' },
    { TrainNo: '114', StationID: '4400', StationName: { Zh_tw: '高雄' }, TrainStationStatus: 0, DelayTime: 20, UpdateTime: '2026-12-07T14:19:55+08:00' },
    { TrainNo: '102', StationID: '4080', StationName: { Zh_tw: '嘉義' }, TrainStationStatus: 1, DelayTime: 0, UpdateTime: '2026-12-07T14:19:40+08:00' }
  ]
});
eq('29a parseTdxLiveBoard 去重後車次數＝3', tdxSnap1.count, 3);
eq('29b 301 保留較新時間之誤點 16 與站名員林',
  tdxSnap1.byTrain['301'].delay === 16 && tdxSnap1.byTrain['301'].stationName === '員林', true);

const m1 = CORE.mergeTdxDelays({
  prevDelays: { '102': 45, '303': 8 },
  manualLocks: { '102': true },
  prevTdxByTrain: { '301': { delay: 10 }, '303': { delay: 8 } },
  newTdxByTrain: {
    '301': tdxSnap1.byTrain['301'],
    '114': tdxSnap1.byTrain['114'],
    '102': { no: '102', delay: 6, stationName: '嘉義' },
    '303': { no: '303', delay: 0, stationName: '彰化' }
  }
});
eq('29c 未鎖定 301 自動更新為 TDX 16 且趨勢 delta=+6',
  m1.delays['301'] === 16 && m1.metaByTrain['301'].delta === 6, true);
eq('29d 手動鎖定 102 維持 45 不被 TDX(6) 洗掉，且保留 tdxDelay=6 供對照',
  m1.delays['102'] === 45 && m1.metaByTrain['102'].locked === true && m1.metaByTrain['102'].tdxDelay === 6, true);
eq('29e 未鎖定 303 趕點回 0 分時自動清除延誤且 delta=-8',
  m1.delays['303'] === undefined && m1.metaByTrain['303'].delta === -8, true);

const mockCrew29 = {
  byStaff: {
    'A\u0000小林': [
      { name: '小林', group: 'A', title: '301', station: '彰化', toStation: '嘉義', dep: 840, arr: 900 },
      { name: '小林', group: 'A', title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 }
    ],
    'A\u0000小葉': [
      { name: '小葉', group: 'A', title: '114', station: '高雄', toStation: '嘉義', dep: 450, arr: 564 },
      { name: '小葉', group: 'A', title: '121', station: '嘉義', toStation: '彰化', dep: 575, arr: 620 }
    ]
  },
  labels: { 'A\u0000小林': '067-1', 'A\u0000小葉': '114-1' }
};
const inbound29 = CORE.scanExternalInboundRisks({
  crew: mockCrew29,
  delays: m1.delays,
  tdxByTrain: tdxSnap1.byTrain,
  threshold: 10,
  visibleTrains: { '301': true }   // 301 已在當前畫面，114 在畫面外（高雄外段）
});
eq('29f 全段風險共 2 筆，畫面外外段預警 external 僅列 114（1 筆）',
  inbound29.all.length === 2 && inbound29.external.length === 1 && inbound29.external[0].trainNo === '114', true);
eq('29g 外段 114 +20 導致小葉接 121 緩衝 -9 標為 missed 且帶所在站高雄',
  inbound29.external[0].status === 'missed' && inbound29.external[0].buffer === -9 && inbound29.external[0].tdxStation === '高雄', true);
const repLive = CORE.formatDispatchReport({
  mode: 'live', date: '2026-12-07', weekday: '一', liveMinDelay: 5, tdxTime: '14:20', buffer: 10,
  stats: { trains: 1, crew: 1, missed: 1, shortOnly: 0, manual: 0 },
  chains: []
});
ok('29h 即時異常模式通報標題正確', repLive.indexOf('【全線即時異常通報】2026/12/07（一）') >= 0 && repLive.indexOf('TDX 更新 14:20') >= 0);

// ============================================================
// 30. 2026/12/08：Stage 2 在途／待發判定、待機人力（排除日管／日內）與全天時間軸
// ============================================================
eq('30a 日管／日內／副座／助理／機班一律排除於調度池',
  CORE.isExcludedDispatchGroup('日管') && CORE.isExcludedDispatchGroup('日內') &&
  CORE.isExcludedDispatchGroup('副座') && CORE.isExcludedDispatchGroup('助理') &&
  CORE.isExcludedDispatchGroup('機班') && !CORE.isExcludedDispatchGroup('A'), true);
eq('30b 預備／待命／待機皆歸類為待機',
  CORE.isStandbyLabel('預備班') && CORE.isStandbyLabel('站內待命') &&
  CORE.isStandbyLabel('嘉義待機') && !CORE.isStandbyLabel('506-1'), true);

const autoSb30 = CORE.extractAutoStandby([
  { group: '日管', number: '內勤1', train: '預備', on: '08:00', off: '17:00', staff: { name: '王內勤', group: '日管' } },
  { group: '日內', number: '內勤2', train: '待命', on: '08:00', off: '17:00', staff: { name: '林內勤', group: '日內' } },
  { group: 'A', number: '預備1', train: '預備班', on: '07:00', off: '19:00', staff: { name: '張待機', group: 'A' } },
  { group: 'B', number: '501-1', train: '501-1', on: '08:00', off: '16:00', staff: { name: '李正常', group: 'B' } }
]);
eq('30c extractAutoStandby 嚴格排除日管／日內，僅保留車長張待機並統一標為待機',
  autoSb30.length === 1 && autoSb30[0].name === '張待機' && autoSb30[0].roleLabel === '待機', true);

const avail30 = CORE.findAvailableCrew({
  station: '彰化',
  atMin: 870,   // 14:30
  autoStandby: autoSb30,
  manualStandby: [
    { id: 'm1', name: '趙手動', group: 'A', station: '彰化', start: '12:00', end: '18:00', note: '機動' },
    { id: 'm2', name: '錢嘉義', group: 'B', station: '嘉義', start: '12:00', end: '18:00', note: '' }
  ],
  rests: [
    { name: '孫中場', group: 'A', station: '彰化', startMin: 800, endMin: 950, note: '下一班 2224' },
    { name: '周內勤', group: '日內', station: '彰化', startMin: 800, endMin: 950, note: '' },
    { name: '吳他站', group: 'C', station: '嘉義', startMin: 800, endMin: 950, note: '' }
  ]
});
eq('30d 彰化 14:30 待機池含手動趙手動＋未指定站之張待機（排除嘉義錢手動）',
  avail30.standby.length === 2 && avail30.standby[0].name === '趙手動' && avail30.standby[1].name === '張待機', true);
eq('30e 彰化 14:30 中場非值乘僅列孫中場（餘 80 分，排除日內周內勤與嘉義吳他站）',
  avail30.resting.length === 1 && avail30.resting[0].name === '孫中場' && avail30.resting[0].remainMin === 80, true);

eq('30f classifyDutyPhase：未開車＝upcoming（待發可攔）',
  CORE.classifyDutyPhase({ dep: 840, arr: 900, delay: 15, nowMin: 820 }), 'upcoming');
eq('30g classifyDutyPhase：已上車未抵達＝onboard（在途受困）',
  CORE.classifyDutyPhase({ dep: 840, arr: 900, delay: 15, nowMin: 905 }), 'onboard');
eq('30h classifyDutyPhase：已過延後抵達＝done',
  CORE.classifyDutyPhase({ dep: 840, arr: 900, delay: 15, nowMin: 920 }), 'done');

const tl30 = CORE.buildFullDayTimeline({
  segments: [
    { kind: 'report', title: '報到', station: '嘉義', dep: 810, arr: 840 },
    { kind: 'train', title: '301', station: '嘉義', toStation: '彰化', dep: 840, arr: 900 },
    { kind: 'rest', title: '非值乘', station: '彰化', dep: 900, arr: 914 },
    { kind: 'train', title: '303', station: '彰化', toStation: '嘉義', dep: 914, arr: 990 }
  ],
  tomorrowSegments: [
    { kind: 'train', title: '102', station: '斗六', toStation: '彰化', start: '04:57', end: '05:38', dep: 297, arr: 338 }
  ],
  delays: { '301': 15 },
  threshold: 10
});
eq('30i buildFullDayTimeline 偵測 301 +15 趕不上 303 且帶出明日首班 102',
  tl30.trainCount === 2 && tl30.items[1].nextCheck && tl30.items[1].nextCheck.status === 'missed' &&
  tl30.tomorrowFirst && tl30.tomorrowFirst.title === '102', true);

// ============================================================
// 31. 2026/12/08：Stage 3 #2 ETR 階梯推演、停駛／截短、折返、#3 南北分拆特開與 🔴 人車異地
// ============================================================
const idx31 = CORE.makeIndex([
  { id: '1000', name: '台北', pos: 0 },
  { id: '3300', name: '臺中', pos: 1 },
  { id: '3360', name: '彰化', pos: 2 },
  { id: '3410', name: '員林', pos: 3 },
  { id: '4080', name: '嘉義', pos: 4 },
  { id: '4400', name: '高雄', pos: 5 }
]);
const tt31 = {
  '301': { no: '301', stops: [['3360', 840, 840], ['3410', 865, 867], ['4080', 900, 900]] },
  '102': { no: '102', stops: [['4080', 860, 860], ['3410', 892, 894], ['3360', 920, 920], ['1000', 980, 980]] },
  '114': { no: '114', stops: [['4400', 450, 450], ['4080', 564, 566], ['3360', 628, 630], ['3300', 709, 709]] }
};

// 31a–31e：#2 ETR 預計搶通階梯推演
const etrTrains31 = [
  { no: '301', enter: 840, south: true },
  { no: '201', enter: 845, south: true },
  { no: '101', enter: 850, south: true },
  { no: '102', enter: 860, south: false },
  { no: '303', enter: 914, south: false },
  { no: '399', enter: 960, south: true }
];
const etr1 = CORE.computeEtrDelays({
  trains: etrTrains31,
  etrMin: 900,     // 15:00
  headwayMin: 8,
  manualLocks: { '101': true },
  dispositions: {}
});
const etrMap1 = {};
etr1.plan.forEach((p) => { etrMap1[p.no] = p; });
eq('31a ETR 單線階梯推演：301(14:00)→+60、201(14:05)→+63、102(14:20)→+64、303(15:14)→+18',
  etrMap1['301'].delay === 60 && etrMap1['201'].delay === 63 &&
  etrMap1['102'].delay === 64 && etrMap1['303'].delay === 18, true);
eq('31b ETR 尊重手動鎖定：101 不覆蓋且計入 lockedSkippedCount=1，但保留排隊序號',
  etrMap1['101'].applied === false && etrMap1['101'].skippedReason === 'locked' &&
  etrMap1['101'].queueIdx === 2 && etr1.lockedSkippedCount === 1, true);
eq('31c ETR 晚於搶通且排隊已消化之 399(16:00) 不延誤（delay=0, after_etr）',
  etrMap1['399'].delay === 0 && etrMap1['399'].applied === false && etrMap1['399'].skippedReason === 'after_etr', true);

const etrCancel31 = CORE.computeEtrDelays({
  trains: etrTrains31,
  etrMin: 900,
  headwayMin: 8,
  dispositions: { '201': { type: 'cancel', scope: 'full' } }
});
const etrMapC = {};
etrCancel31.plan.forEach((p) => { etrMapC[p.no] = p; });
eq('31d ETR 跳過全停車次 201 不佔放行序號，後續 101 提前補位為 queueIdx=1（+58 分）',
  etrMapC['201'].skippedReason === 'cancelled' && etrMapC['101'].queueIdx === 1 && etrMapC['101'].delay === 58, true);

const etrDual31 = CORE.computeEtrDelays({
  trains: etrTrains31,
  etrMin: 900,
  headwayMin: 8,
  perDirection: true
});
const etrMapD = {};
etrDual31.plan.forEach((p) => { etrMapD[p.no] = p; });
eq('31e ETR 雙向分別放行（雙線）：逆向首車 301 與順向首車 102 皆為 queueIdx=0（準時 15:00 放行）',
  etrMapD['301'].queueIdx === 0 && etrMapD['301'].delay === 60 &&
  etrMapD['102'].queueIdx === 0 && etrMapD['102'].delay === 40, true);

// 31f–31h：全停／區間截短 ＋ 滯留站 ＋ 🔴 人車異地
const seg301 = { title: '301', station: '彰化', toStation: '嘉義', dep: 840, arr: 900 };
const seg303 = { title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 };
const chFullCancel = CORE.buildChain({
  seg: seg301, trainNo: '301', delay: 30, delayOn: 'alighting', next: seg303,
  delays: { '301': 30 }, threshold: 10,
  dispositions: { '301': { type: 'cancel', scope: 'full' } },
  trainsByNo: tt31, index: idx31
});
eq('31f 301 全停：車長免值乘留彰化，下班 303 於嘉義開 → 🔴 人車異地（locmismatch, severity 0）',
  chFullCancel.exempted === true && chFullCancel.actualStation === '彰化' &&
  chFullCancel.next.kind === 'locmismatch' && chFullCancel.next.status === 'missed' &&
  chFullCancel.next.expectedStation === '嘉義' && CORE.chainSeverity(chFullCancel) === 0, true);

const chCancelSameStn = CORE.buildChain({
  seg: seg301, trainNo: '301', delay: 30, delayOn: 'alighting',
  next: { title: '305', station: '彰化', toStation: '臺中', dep: 920, arr: 950 },
  delays: { '301': 30 }, threshold: 10,
  dispositions: { '301': { type: 'cancel', scope: 'full' } },
  trainsByNo: tt31, index: idx31
});
eq('31g 301 全停但下班 305 同在彰化發車 → exempted_ok（不製造假紅警示）',
  chCancelSameStn.next.kind === 'exempted_ok' && chCancelSameStn.next.status === 'ok', true);

const chBothCancelled = CORE.buildChain({
  seg: seg301, trainNo: '301', delay: 30, delayOn: 'alighting', next: seg303,
  delays: {}, threshold: 10,
  dispositions: { '301': { type: 'cancel', scope: 'full' }, '303': { type: 'cancel', scope: 'full' } },
  trainsByNo: tt31, index: idx31
});
eq('31g2 301 與 303 雙雙全停 → nextcancelled（不誤報人車異地）',
  chBothCancelled.next.kind === 'nextcancelled' && chBothCancelled.next.status === 'ok', true);

const chPartial = CORE.buildChain({
  seg: seg301, trainNo: '301', delay: 10, delayOn: 'alighting', next: seg303,
  delays: { '301': 10 }, threshold: 10,
  dispositions: { '301': { type: 'cancel', scope: 'partial', truncateStation: '員林', keepSide: 'before' } },
  trainsByNo: tt31, index: idx31
});
eq('31h 301 截短於員林止：車長實際僅值乘至員林（到 875）並滯留員林 → 🔴 人車異地',
  chPartial.truncated === true && chPartial.actualStation === '員林' &&
  chPartial.arrNew === 875 && chPartial.next.kind === 'locmismatch' &&
  chPartial.next.actualStation === '員林', true);

const evPartialAfter = CORE.evaluateRiderDisposition({
  seg: { title: '301', station: '員林', toStation: '嘉義', dep: 867, arr: 900 },
  trainNo: '301', train: tt31['301'], delay: 10,
  dispositions: { '301': { type: 'cancel', scope: 'partial', truncateStation: '員林', keepSide: 'after' } },
  index: idx31
});
eq('31h2 301 改由員林始發（keepSide=after）：員林上車之車長照常開行不免值乘',
  evPartialAfter.exempted === false && evPartialAfter.actualStation === '嘉義' && evPartialAfter.effectiveDelay === 10, true);

// 31i–31k：折返改開回頭車（turnback）＋ 回頭車配對連動
const tbDisps = {
  '301': { type: 'turnback', turnbackStation: '員林', returnTrainNo: '102', prepMin: 15 }
};
const tbPlan31 = CORE.computeTurnbackPlan({
  fromTrainNo: '301', fromTrain: tt31['301'], fromDelay: 20,
  disp: tbDisps['301'], returnTrain: tt31['102'], index: idx31
});
// 301 員林表定到 865 + 延誤 20 = 885；+ 整備 15 = 900；102 員林表定開 894 → 預估 900 開（延誤 +6 分）
eq('31i computeTurnbackPlan：301(+20) 抵員林 885＋整備 15＝900，回頭車 102 原 894 開 → 延誤 +6 分並附就地改開提示',
  tbPlan31.arrAtTurnback === 885 && tbPlan31.earliestReturnDep === 900 &&
  tbPlan31.estReturnDep === 900 && tbPlan31.estReturnDelay === 6 &&
  tbPlan31.hint.indexOf('原車滯留車長可就地改開回頭車 102') >= 0, true);

const chTurnbackOut = CORE.buildChain({
  seg: seg301, trainNo: '301', delay: 20, delayOn: 'alighting', next: seg303,
  delays: { '301': 20 }, threshold: 10,
  dispositions: tbDisps, trainsByNo: tt31, index: idx31
});
eq('31j 301 折返員林改開 102：車長滯留員林報人車異地且帶回頭車改開提示',
  chTurnbackOut.actualStation === '員林' && chTurnbackOut.next.kind === 'locmismatch' &&
  chTurnbackOut.next.turnbackHint.indexOf('102') >= 0, true);

const evRetBefore = CORE.evaluateRiderDisposition({
  seg: { title: '102', station: '嘉義', toStation: '彰化', dep: 860, arr: 920 },
  trainNo: '102', train: tt31['102'], delay: 0,
  dispositions: tbDisps, delays: { '301': 20 }, trainsByNo: tt31, index: idx31
});
const evRetAfter = CORE.evaluateRiderDisposition({
  seg: { title: '102', station: '彰化', toStation: '台北', dep: 920, arr: 980 },
  trainNo: '102', train: tt31['102'], delay: 0,
  dispositions: tbDisps, delays: { '301': 20 }, trainsByNo: tt31, index: idx31
});
eq('31k 回頭車 102 連動：嘉義上車（員林以南停駛側）免值乘留嘉義；彰化上車（員林以北開行側）自動帶入折返延誤 +6 分',
  evRetBefore.dispositionType === 'turnback_return' && evRetBefore.exempted === true && evRetBefore.actualStation === '嘉義' &&
  evRetAfter.dispositionType === 'turnback_return' && evRetAfter.exempted === false && evRetAfter.effectiveDelay === 6, true);

// 31l–31o：#3 同車次南北分拆特開（split）
const splitDisps = {
  '114': { type: 'split', splitStation: '彰化', specialSide: 'north', specialDelay: 0, otherSideAction: 'delay' }
};
const ch114South1 = CORE.buildChain({
  seg: { title: '114', station: '高雄', toStation: '嘉義', dep: 450, arr: 564 },
  trainNo: '114', delay: 40, delayOn: 'alighting',
  next: { title: '121', station: '嘉義', toStation: '彰化', dep: 575, arr: 620 },
  delays: { '114': 40 }, threshold: 10, dispositions: splitDisps, trainsByNo: tt31, index: idx31
});
const ch114North = CORE.buildChain({
  seg: { title: '114', station: '彰化', toStation: '臺中', dep: 630, arr: 709 },
  trainNo: '114', delay: 40, delayOn: 'alighting',
  next: { title: '125', station: '臺中', toStation: '台北', dep: 735, arr: 810 },
  delays: { '114': 40 }, threshold: 10, dispositions: splitDisps, trainsByNo: tt31, index: idx31
});
eq('31l #3 114 彰化北段特開：南段小葉（高雄→嘉義）套用 +40 延誤趕不上 121（緩衝 -29）',
  ch114South1.dispositionType === 'split_other' && ch114South1.effectiveDelay === 40 &&
  ch114South1.next.status === 'missed' && ch114South1.next.buffer === -29, true);
eq('31m #3 114 彰化北段特開：北段小周（彰化→臺中）獨立實體準點 +0、接 125 緩衝 +26 正常（絕不誤判趕不上）',
  ch114North.dispositionType === 'split_special' && ch114North.entityLabel === '114(北段特開)' &&
  ch114North.effectiveDelay === 0 && ch114North.next.status === 'ok' && ch114North.next.buffer === 26, true);

const splitCancelDisps = {
  '114': { type: 'split', splitStation: '彰化', specialSide: 'north', specialDelay: 0, otherSideAction: 'cancel' }
};
const ch114SouthCancel = CORE.buildChain({
  seg: { title: '114', station: '高雄', toStation: '嘉義', dep: 450, arr: 564 },
  trainNo: '114', delay: 40, delayOn: 'alighting',
  next: { title: '121', station: '嘉義', toStation: '彰化', dep: 575, arr: 620 },
  delays: { '114': 40 }, threshold: 10, dispositions: splitCancelDisps, trainsByNo: tt31, index: idx31
});
eq('31n #3 114 南段停駛＋北段特開：南段車長免值乘滯留高雄 → 接嘉義 121 觸發 🔴 人車異地',
  ch114SouthCancel.exempted === true && ch114SouthCancel.actualStation === '高雄' &&
  ch114SouthCancel.next.kind === 'locmismatch', true);

const evSplitCross = CORE.evaluateRiderDisposition({
  seg: { title: '114', station: '嘉義', toStation: '臺中', dep: 566, arr: 709 },
  trainNo: '114', train: tt31['114'], delay: 40,
  dispositions: splitDisps, trainsByNo: tt31, index: idx31
});
eq('31o #3 橫跨分拆站（嘉義→臺中跨彰化）自動截斷於彰化並標記滯留',
  evSplitCross.truncated === true && evSplitCross.actualStation === '彰化' && evSplitCross.stranded === true, true);

// 31p–31q：全天時間軸與 LINE 通報整合處置與人車異地
const tl31 = CORE.buildFullDayTimeline({
  segments: [
    { kind: 'report', title: '報到', station: '彰化', dep: 810, arr: 840 },
    { kind: 'train', title: '301', station: '彰化', toStation: '嘉義', dep: 840, arr: 900 },
    { kind: 'train', title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 }
  ],
  delays: {},
  dispositions: { '301': { type: 'cancel', scope: 'full' } },
  trainsByNo: tt31,
  index: idx31,
  threshold: 10
});
eq('31p buildFullDayTimeline 整合全停處置並於時間軸標記 locmismatch',
  tl31.items[1].exempted === true && tl31.items[1].nextCheck && tl31.items[1].nextCheck.kind === 'locmismatch', true);

const rep31 = CORE.formatDispatchReport({
  mode: 'section', date: '2026-12-08', weekday: '二',
  fromName: '彰化', toName: '嘉義', timeFrom: '14:00', timeTo: '16:00', dirText: '雙向', buffer: 10,
  stats: { trains: 5, crew: 5, missed: 1, locMismatch: 1, shortOnly: 0, manual: 0 },
  dispositions: { '301': { type: 'cancel', scope: 'full' } },
  chains: [Object.assign({ name: '小林', group: 'A', label: '067-1', trainNo: '301', section: '彰化→嘉義', delay: 0 }, chFullCancel)]
});
ok('31q formatDispatchReport 含處置摘要、含人車異地計數與 🔴 人車異地明細',
  rep31.indexOf('處置：301 全停') >= 0 &&
  rep31.indexOf('含人車異地 1') >= 0 &&
  rep31.indexOf('🔴 人車異地（滯留 彰化') >= 0);

// ============================================================
// 32. 2026/12/09：Stage 4 雙帳連動守恆、代打／互換／折返改開、骨牌效應、人力優先排序與 LINE 派令
// ============================================================
const crew32 = {
  byStaff: {
    'A\u0000小林': [
      { name: '小林', group: 'A', title: '301', station: '彰化', toStation: '嘉義', dep: 840, arr: 900 },
      { name: '小林', group: 'A', title: '303', station: '嘉義', toStation: '彰化', dep: 914, arr: 990 }
    ],
    'B\u0000大華': [
      { name: '大華', group: 'B', title: '102', station: '嘉義', toStation: '彰化', dep: 860, arr: 920 }
    ],
    'D\u0000阿忠': [
      { name: '阿忠', group: 'D', title: '101', station: '彰化', toStation: '嘉義', dep: 850, arr: 910 },
      { name: '阿忠', group: 'D', title: '109', station: '嘉義', toStation: '高雄', dep: 930, arr: 1020 }
    ],
    'A\u0000小王': [
      { name: '小王', group: 'A', title: '401', station: '彰化', toStation: '嘉義', dep: 600, arr: 660 },
      { name: '小王', group: 'A', title: '402', station: '嘉義', toStation: '彰化', dep: 690, arr: 750 },
      { name: '小王', group: 'A', title: '403', station: '彰化', toStation: '高雄', dep: 780, arr: 900 }
    ],
    'B\u0000小趙': [
      { name: '小趙', group: 'B', title: '105', station: '彰化', toStation: '嘉義', dep: 810, arr: 870 },
      { name: '小趙', group: 'B', title: '305', station: '嘉義', toStation: '高雄', dep: 950, arr: 1040 }
    ],
    'A\u0000小葉': [
      { name: '小葉', group: 'A', title: '114', station: '高雄', toStation: '嘉義', dep: 450, arr: 564 },
      { name: '小葉', group: 'A', title: '121', station: '嘉義', toStation: '彰化', dep: 575, arr: 620 }
    ],
    'A\u0000小周': [
      { name: '小周', group: 'A', title: '114', station: '彰化', toStation: '臺中', dep: 630, arr: 709 },
      { name: '小周', group: 'A', title: '125', station: '臺中', toStation: '台北', dep: 735, arr: 810 }
    ]
  },
  labels: { 'A\u0000小林': '067-1', 'B\u0000大華': '068-2', 'D\u0000阿忠': '073-1' }
};

// 32a：301 +15 造成小林趕不上 303 → 進帳 A 與帳 B
const led32a = CORE.computeDispatchLedger({
  crew: crew32, delays: { '301': 15 }, dispositions: {}, dispatchActions: [],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '303': true }
});
eq('32a 301 +15：帳 A 檢出 303 趕不上（leakCount=1），帳 B 列出小林斷鏈',
  led32a.summary.leakCount === 1 && led32a.ledgerA[0].trainNo === '303' &&
  led32a.ledgerA[0].leakType === 'missed' && led32a.summary.strandedCount === 1, true);

// 32b：指派待機阿備代打 303 → 雙帳漏派歸零
const seg303Id = led32a.ledgerA[0].segId;
const led32b = CORE.computeDispatchLedger({
  crew: crew32, delays: { '301': 15 }, dispositions: {},
  dispatchActions: [{
    id: 'a1', type: 'cover', targetSegId: seg303Id, targetTrainNo: '303',
    targetSection: '嘉義→彰化', targetDep: 914, origStaffKey: 'A||小林', origName: '小林', origGroup: 'A',
    assigneeKey: 'A||阿備', assigneeName: '阿備', assigneeGroup: 'A'
  }],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '303': true },
  autoStandby: [{ name: '阿備', group: 'A', station: '', startMin: 480, endMin: 1200 }]
});
eq('32b 待機阿備代打 303 後帳 A 漏派歸零（leakCount=0）且記錄雙方為異動車長',
  led32b.summary.leakCount === 0 && !!led32b.touchedStaff['A||小林'] && !!led32b.touchedStaff['A||阿備'], true);

// 32c：三班守恆（全停留彰化 → 第 2 趟 402 代打 → 第 3 趟 403 彰化開自動歸隊無誤警）
const led32c1 = CORE.computeDispatchLedger({
  crew: crew32, delays: {}, dispositions: { '401': { type: 'cancel', scope: 'full' } }, dispatchActions: [],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '401': true }
});
const seg402Gap = led32c1.ledgerA.find((g) => g.trainNo === '402');
const led32c2 = CORE.computeDispatchLedger({
  crew: crew32, delays: {}, dispositions: { '401': { type: 'cancel', scope: 'full' } },
  dispatchActions: [{
    id: 'a2', type: 'cover', targetSegId: seg402Gap.segId, targetTrainNo: '402',
    targetSection: '嘉義→彰化', targetDep: 690, origStaffKey: 'A||小王', origName: '小王', origGroup: 'A',
    assigneeKey: 'A||阿備', assigneeName: '阿備', assigneeGroup: 'A'
  }],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '401': true },
  autoStandby: [{ name: '阿備', group: 'A', station: '', startMin: 480, endMin: 1200 }]
});
eq('32c 全停留彰化→第 2 趟 402 報人車異地；代打 402 後第 3 趟 403（彰化開）自動歸隊，漏派歸零',
  !!seg402Gap && seg402Gap.leakType === 'locmismatch' && led32c2.summary.leakCount === 0 && led32c2.summary.strandedCount === 0, true);

// 32d：折返重錨段（301 折返員林改開 102）＋ 原車長改開回頭車後原 303 仍留帳 A 守恆
const led32d1 = CORE.computeDispatchLedger({
  crew: crew32, delays: {}, dispositions: { '301': { type: 'turnback', turnbackStation: '員林', returnTrainNo: '102', prepMin: 15 } },
  dispatchActions: [], trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '102': true }
});
const tb102Gap = led32d1.ledgerA.find((g) => g.trainNo === '102' && g.isTurnbackReanchor);
const led32d2 = CORE.computeDispatchLedger({
  crew: crew32, delays: {}, dispositions: { '301': { type: 'turnback', turnbackStation: '員林', returnTrainNo: '102', prepMin: 15 } },
  dispatchActions: [{
    id: 'a3', type: 'turnback_assign', fromTrainNo: '301', returnTrainNo: '102', turnbackStation: '員林',
    targetSegId: tb102Gap.segId, targetTrainNo: '102', targetSection: '員林→彰化', targetDep: tb102Gap.depNew,
    origStaffKey: 'B||大華', origName: '大華', origGroup: 'B',
    assigneeKey: 'A||小林', assigneeName: '小林', assigneeGroup: 'A'
  }],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '102': true }
});
eq('32d 折返重錨：102 員林→彰化缺車長由小林折返改開後消除，原放棄之 303 仍自動留在帳 A',
  !!tb102Gap && tb102Gap.leakType === 'unassigned' &&
  !led32d2.ledgerA.some((g) => g.trainNo === '102') &&
  led32d2.ledgerA.some((g) => g.trainNo === '303'), true);

// 32e：骨牌效應偵測（調走阿忠代打 303，導致阿忠原本 109 嘉義→高雄開天窗浮上帳 A）
const led32e = CORE.computeDispatchLedger({
  crew: crew32, delays: { '301': 15 }, dispositions: {},
  dispatchActions: [{
    id: 'a4', type: 'cover', targetSegId: seg303Id, targetTrainNo: '303',
    targetSection: '嘉義→彰化', targetDep: 914, origStaffKey: 'A||小林', origName: '小林', origGroup: 'A',
    assigneeKey: 'D||阿忠', assigneeName: '阿忠', assigneeGroup: 'D'
  }],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '303': true }
});
eq('32e 骨牌防線：拉走阿忠代打 303 導致其原班 109（嘉義→高雄）自動冒出帳 A 新缺口',
  !led32e.ledgerA.some((g) => g.trainNo === '303') &&
  led32e.ledgerA.some((g) => g.trainNo === '109'), true);

// 32f：兩人後續班表互換（swap_tail）一次解雙鏈
const led32f1 = CORE.computeDispatchLedger({
  crew: crew32, delays: { '301': 25 }, dispositions: {}, dispatchActions: [],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '303': true, '305': true }
});
const led32f2 = CORE.computeDispatchLedger({
  crew: crew32, delays: { '301': 25 }, dispositions: {},
  dispatchActions: [{
    id: 'a5', type: 'swap_tail',
    staffAKey: 'A||小林', staffAName: '小林', staffAGroup: 'A',
    staffBKey: 'B||小趙', staffBName: '小趙', staffBGroup: 'B',
    pivotMin: 914, targetSegId: seg303Id
  }],
  trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '301': true, '303': true, '305': true }
});
eq('32f 後續互換 swap_tail：小林(301+25)與小趙(105準點)自 15:14 互換 303↔305 後雙帳漏派歸零',
  led32f1.summary.leakCount === 1 && led32f2.summary.leakCount === 0, true);

// 32g：南北分拆特開雙帳守恆（不誤傷準點北段 125）
const led32g = CORE.computeDispatchLedger({
  crew: crew32, delays: { '114': 40 },
  dispositions: { '114': { type: 'split', splitStation: '彰化', specialSide: 'north', specialDelay: 0, otherSideAction: 'delay' } },
  dispatchActions: [], trainsByNo: tt31, index: idx31, threshold: 10, scopeTrains: { '114': true }
});
eq('32g 114 彰化北段特開：帳 A 僅列南段受影響之 121，絕不誤報北段準點特開側之 125',
  led32g.ledgerA.some((g) => g.trainNo === '121') && !led32g.ledgerA.some((g) => g.trainNo === '125'), true);

// 32h：人力池三級排序（①折返滯留 → ②同站待機 → ③中場空檔）且嚴格排除日管／日內
const cands32 = CORE.rankDispatchCandidates({
  gap: tb102Gap,
  ledger: led32d1,
  autoStandby: [
    { name: '王內勤', group: '日管', station: '員林', startMin: 480, endMin: 1200 },
    { name: '林內勤', group: '日內', station: '員林', startMin: 480, endMin: 1200 }
  ],
  manualStandby: [
    { id: 'ms1', name: '陳待機', group: 'A', station: '員林', start: '08:00', end: '20:00' }
  ],
  rests: [
    { name: '孫中場', group: 'B', station: '員林', startMin: 840, endMin: 960, note: '休息中' },
    { name: '周內勤', group: '日內', station: '員林', startMin: 840, endMin: 960, note: '' }
  ]
});
eq('32h 人力池優先序：①小林(原車折返) → ②陳待機(待機) → ③孫中場(中場空檔)，嚴格排除日管／日內',
  cands32.length === 3 &&
  cands32[0].name === '小林' && cands32[0].priority === 1 && cands32[0].actionType === 'turnback_assign' &&
  cands32[1].name === '陳待機' && cands32[1].priority === 2 &&
  cands32[2].name === '孫中場' && cands32[2].priority === 3, true);

// 32i：LINE 調度派令格式化
const order32 = CORE.formatDispatchOrder({
  date: '2026-12-09', weekday: '三',
  dispositions: { '301': { type: 'turnback', turnbackStation: '員林', returnTrainNo: '102', prepMin: 15 } },
  dispatchActions: [{
    type: 'turnback_assign', assigneeName: '小林', assigneeGroup: 'A',
    turnbackStation: '員林', returnTrainNo: '102', targetSection: '員林→彰化', targetDep: 894, origName: '大華'
  }],
  ledger: led32d2,
  unnotifiedCrew: ['小林（A）', '大華（B）']
});
ok('32i formatDispatchOrder 產出完整 LINE 派令（處置、折返改開、尚有缺口警示與待聯繫名單）',
  order32.indexOf('【車長調度派令】2026/12/09（三）') >= 0 &&
  order32.indexOf('📋 列車處置：') >= 0 &&
  order32.indexOf('【折返改開】小林（A）') >= 0 &&
  order32.indexOf('⚠️ 尚有未補派缺口（1 趟') >= 0 &&
  order32.indexOf('📣 待聯繫異動車長：小林（A）、大華（B）') >= 0);

// ============================================================
// 結果
// ============================================================
console.log('PASS ' + pass + ' / FAIL ' + fail);
if (fail) {
  console.log('--- failures ---');
  failures.forEach((f) => console.log('FAIL  ' + f));
  process.exit(1);
}
console.log('AFF CORE ALL PASSED');
