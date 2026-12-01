// ============================================================
// docs/affected-core.js——受影響列車「純邏輯」（無 DOM、無 fetch）
// ------------------------------------------------------------
// 瀏覽器：掛 window.AFFECTED_CORE（affected.html 先載本檔再載 affected.js）
// Node：  module.exports（test/run-affected.js 純函式測試用，§14）
// 規格：affected-plan.md §5 計算流程、§7 內插、§13 邊界情況
// 時間一律用「營運日 00:00 起算分鐘數」，跨夜 >1440（timetable.json 的慣例）
// ============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AFFECTED_CORE = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- 基礎 ----------
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function parseHM(s) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    var h = Number(m[1]), min = Number(m[2]);
    if (min < 0 || min > 59) return null;
    if (h === 24 && min === 0) return 1440;
    if (h < 0 || h > 23) return null;
    return h * 60 + min;
  }
  // 24 小時制時間輸入正規化與驗證（支援 HH:MM、H:MM、HHMM、HMM 與全形數字）
  // 空字串回 ''；格式或範圍不合法回 null；allow2400=true 時接受 24:00（供時段迄用）
  function normalizeTime24(input, allow2400) {
    var raw = toHalfWidth(String(input == null ? '' : input)).trim().replace(/\s+/g, '');
    if (!raw) return '';
    var h, min, m;
    if ((m = /^(\d{1,2}):(\d{2})$/.exec(raw))) {
      h = Number(m[1]); min = Number(m[2]);
    } else if ((m = /^(\d{2})(\d{2})$/.exec(raw))) {
      h = Number(m[1]); min = Number(m[2]);
    } else if ((m = /^(\d)(\d{2})$/.exec(raw))) {
      h = Number(m[1]); min = Number(m[2]);
    } else {
      return null;
    }
    if (min < 0 || min > 59) return null;
    if (h === 24 && min === 0 && allow2400) return '24:00';
    if (h < 0 || h > 23) return null;
    return pad2(h) + ':' + pad2(min);
  }
  // 分鐘數 → 'HH:MM'；>1440 為隔日，顯示 '+1 HH:MM'
  function fmtMin(min) {
    var plus1 = min >= 1440 ? '+1 ' : '';
    var m = ((min % 1440) + 1440) % 1440;
    return plus1 + pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
  }
  // 車次正規化：去括號附註＋去「便」後綴（與 tools/build-timetable.js 同規則；A/B 保留）
  // 例：'1288便'→'1288'、'3148(3146)'→'3148'、'115A'→'115A'、'270A'→'270A'
  function normalizeTrainNo(train) {
    var t = String(train || '').trim();
    if (/^\d/.test(t)) {
      t = t.replace(/\([^)]*\)/g, '').trim();
      t = t.replace(/便$/, '');
    }
    return t;
  }
  // 是否為便乘（車次後綴「便」，代表該車長搭乘本列車前往他站，而非值乘）
  function isDeadheadTrain(train) {
    return /便$/.test(String(train || '').trim());
  }
  // 由車次號碼推估非定期列車車種（Schedule_S 補列用：A/B 後綴＝迴送、7xxx 四碼＝貨車）
  function inferScheduleSTrainType(trainNo) {
    var no = normalizeTrainNo(trainNo);
    if (/[AB]$/i.test(no)) return '迴送';
    if (/^7\d{3}$/.test(no)) return '貨車';
    return '';
  }
  // 站名正規化（與 Code.gs normalizeStationName 同規則：臺→台、去車站/站尾綴）
  function normStn(name) {
    return String(name || '')
      .replace(/\s+/g, '')
      .replace(/臺/g, '台')
      .replace(/火車站$/, '')
      .replace(/車站$/, '')
      .replace(/站$/, '')
      .trim();
  }

  // ---------- 輸入正規化（指定車次／站名搜尋用） ----------
  // 全形英數（含全形括號）→ 半形；全形空格 → 半形空格
  function toHalfWidth(s) {
    return String(s || '')
      .replace(/[\uFF01-\uFF5E]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
      })
      .replace(/\u3000/g, ' ');
  }
  // 車次輸入：全形→半形、去空白、去括號附註、去「便」、A/B 轉大寫
  // 例：'１１５Ａ'→'115A'、'115 a'→'115A'、'3292B便'→'3292B'
  function normalizeTrainInput(input) {
    var t = toHalfWidth(input).trim().replace(/\s+/g, '');
    if (/^\d/.test(t)) {
      t = t.replace(/\([^)]*\)/g, '').replace(/（[^）]*）/g, '').replace(/便$/, '');
    }
    return t.toUpperCase();
  }
  // 車次比對：完全符合優先；輸入無 A/B 後綴且今日只有一個 A/B 腿 → 自動對到；
  // 多個 A/B 腿 → ambiguous；有 A/B 後綴但查無 → 不退回基數（避免對到反方向／另一班）。
  // keys = 今日班表車次字串（crew.byTrain 的 key）
  function resolveTrainNo(input, keys) {
    var query = normalizeTrainInput(input);
    var list = (keys || []).map(function (k) { return String(k); });
    if (!query) return { query: query, key: null, rule: 'empty', candidates: [] };
    var exact = list.filter(function (k) { return k === query; });
    if (exact.length) return { query: query, key: exact[0], rule: 'exact', candidates: exact };
    if (!/[AB]$/.test(query)) {
      var escQ = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('^' + escQ + '[AB]$');
      var vars = list.filter(function (k) { return re.test(k); }).sort();
      if (vars.length === 1) return { query: query, key: vars[0], rule: 'suffix', candidates: vars };
      if (vars.length > 1) return { query: query, key: null, rule: 'ambiguous', candidates: vars };
    }
    return { query: query, key: null, rule: 'notfound', candidates: [] };
  }

  // ---------- 站名搜尋（起訖站自刻 combobox） ----------
  // 空查詢 → 全部（依 pos 排序）；否則站名正規化子字串或站碼前綴
  function filterStations(stations, query) {
    var q = normStn(toHalfWidth(query));
    var out = [];
    (stations || []).forEach(function (s) {
      if (!q || normStn(s.name).indexOf(q) >= 0 || String(s.id).indexOf(q) === 0) out.push(s);
    });
    out.sort(function (a, b) {
      return (Number(a.pos) || 0) - (Number(b.pos) || 0) || String(a.id).localeCompare(String(b.id));
    });
    return out;
  }
  // 只接受「完全符合」的站名或站碼（給 blur／查詢前解析用）
  function resolveStation(stations, text) {
    var q = normStn(toHalfWidth(text));
    if (!q) return null;
    var list = stations || [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === q || normStn(list[i].name) === q) return list[i];
    }
    return null;
  }

  // ---------- 指定車次：乘務區段排序／交接資訊 ----------
  // 值乘區段（非「便」後綴）與便乘（車次含「便」，僅搭車而非值乘）分開處理：
  //   - 值乘區段依 startMs 排序，並計算相鄰兩值乘區段的 handover（交班／續乘）
  //   - 便乘區段不參與交班判定（handover: null，isDeadhead: true），排於值乘區段之後
  // 回傳 [{ seg, isDeadhead, dutyIndex, handover }]；handover 描述「本段→下一段」：
  //   sameCrew：同一車長續乘；sameStation：下車站＝下一段上車站；gapMin：兩段間隔（分，可負）
  function orderLegs(segments) {
    var duty = [];
    var deadhead = [];
    (segments || []).forEach(function (seg) {
      if (isDeadheadTrain(seg && seg.title)) deadhead.push(seg);
      else duty.push(seg);
    });
    function cmpSeg(a, b) {
      return (Number(a.startMs) || 0) - (Number(b.startMs) || 0) ||
        (Number(a.endMs) || 0) - (Number(b.endMs) || 0) ||
        String(a.title || '').localeCompare(String(b.title || '')) ||
        String(a.name || '').localeCompare(String(b.name || ''));
    }
    duty.sort(cmpSeg);
    deadhead.sort(cmpSeg);
    var out = duty.map(function (seg, i) {
      var next = duty[i + 1] || null;
      var handover = null;
      if (next) {
        handover = {
          sameCrew: seg.group === next.group && seg.name === next.name,
          sameStation: normStn(seg.toStation) === normStn(next.station),
          gapMin: Math.round((Number(next.startMs) - Number(seg.endMs)) / 60000)
        };
      }
      return { seg: seg, isDeadhead: false, dutyIndex: i, handover: handover };
    });
    deadhead.forEach(function (seg) {
      out.push({ seg: seg, isDeadhead: true, dutyIndex: -1, handover: null });
    });
    return out;
  }

  // ---------- 由 Schedule_S 班表區段合成時刻表（定期時刻表查無時的備援） ----------
  // 適用於迴送車（+A/B）、貨車（7801/7802 等）等未列於台鐵定期時刻表的車次。
  // segments 每筆支援 { station, toStation, dep, arr }（分鐘數）或 { station, toStation, startMs, endMs }（搭配 dayStartMs）。
  // 依各站到／開時間合併並排序，驗證至少 2 站且時間遞增；無法對應站碼或時間矛盾時回 null。
  function buildTrainFromSegments(trainNo, segments, index, dayStartMs) {
    var no = normalizeTrainNo(trainNo);
    if (!no || !segments || !segments.length || !index || !index.nameToId) return null;
    var nameToId = index.nameToId;
    var anchors = {};
    var validLegs = 0;
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (!seg) continue;
      var idS = nameToId[normStn(seg.station)];
      var idA = nameToId[normStn(seg.toStation)];
      if (idS == null || idA == null || idS === idA) continue;
      var dep = seg.dep != null ? Number(seg.dep)
        : (seg.startMs != null && dayStartMs != null ? Math.round((Number(seg.startMs) - dayStartMs) / 60000) : null);
      var arr = seg.arr != null ? Number(seg.arr)
        : (seg.endMs != null && dayStartMs != null ? Math.round((Number(seg.endMs) - dayStartMs) / 60000) : null);
      if (dep == null || arr == null || isNaN(dep) || isNaN(arr)) continue;
      if (arr < dep) arr += 1440;
      validLegs++;
      if (!anchors[idS]) anchors[idS] = { arrMin: Infinity, arrMax: -Infinity, depMin: Infinity, depMax: -Infinity, hasArr: false, hasDep: false };
      if (!anchors[idA]) anchors[idA] = { arrMin: Infinity, arrMax: -Infinity, depMin: Infinity, depMax: -Infinity, hasArr: false, hasDep: false };
      anchors[idS].hasDep = true;
      if (dep < anchors[idS].depMin) anchors[idS].depMin = dep;
      if (dep > anchors[idS].depMax) anchors[idS].depMax = dep;
      anchors[idA].hasArr = true;
      if (arr < anchors[idA].arrMin) anchors[idA].arrMin = arr;
      if (arr > anchors[idA].arrMax) anchors[idA].arrMax = arr;
    }
    if (!validLegs) return null;
    var stops = Object.keys(anchors).map(function (id) {
      var a = anchors[id];
      var arrT = a.hasArr ? a.arrMin : a.depMin;
      var depT = a.hasDep ? a.depMax : a.arrMax;
      return [id, arrT, depT];
    });
    if (stops.length < 2) return null;
    stops.sort(function (x, y) { return x[1] - y[1] || x[2] - y[2]; });
    for (var j = 0; j < stops.length; j++) {
      if (stops[j][1] > stops[j][2]) return null;
      if (j > 0 && stops[j][1] < stops[j - 1][2]) return null;
    }
    return {
      no: no,
      type: inferScheduleSTrainType(no),
      typeCode: '',
      headsign: '',
      extraTrain: false,
      source: 'schedule_s',
      serviceDay: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1, holiday: 1 },
      note: '時刻來源：Schedule_S 班表（僅含班表起訖與交接站）',
      stops: stops
    };
  }

  // ---------- 站索引 ----------
  // stations = [{ id, name, pos, inStationTable }]
  // posById：站碼 → 沿線站序；nameToId：正規化站名 → 站碼（班表站名對照用）
  function makeIndex(stations) {
    var posById = {}, nameToId = {};
    (stations || []).forEach(function (s) {
      posById[s.id] = s.pos;
      var n = normStn(s.name);
      if (nameToId[n] == null) nameToId[n] = s.id;
    });
    return { posById: posById, nameToId: nameToId };
  }

  // ---------- 內插（§7：通過未停靠的列車） ----------
  // 在車次停靠序列中，找 targetPos（沿線站序位置）前後兩個停靠站 P、Q：
  //   通過時間 ≈ P 開車 ＋ (pos(站)−pos(P)) / (pos(Q)−pos(P)) × (Q 到達 − P 開車)
  // targetPos 落在該車行駛範圍外 → null（該車不經過）
  function interpolateAt(stops, stopPos, targetPos) {
    for (var i = 0; i < stops.length - 1; i++) {
      var a = stopPos[i], b = stopPos[i + 1];
      var lo = Math.min(a, b), hi = Math.max(a, b);
      if (targetPos > lo && targetPos < hi) {
        var span = b - a;
        if (span === 0) return null;
        var ratio = (targetPos - a) / span;
        return Math.round(stops[i][2] + ratio * (stops[i + 1][1] - stops[i][2]));
      }
    }
    return null;
  }
  // tooltip 用：內插來源的前後停靠站（站名＋時間）
  function passInfo(stops, stopPos, targetPos, nameOf) {
    for (var i = 0; i < stops.length - 1; i++) {
      var a = stopPos[i], b = stopPos[i + 1];
      var lo = Math.min(a, b), hi = Math.max(a, b);
      if (targetPos > lo && targetPos < hi) {
        return {
          from: nameOf(stops[i][0]) + ' ' + fmtMin(stops[i][2]),
          to: nameOf(stops[i + 1][0]) + ' ' + fmtMin(stops[i + 1][1])
        };
      }
    }
    return null;
  }

  // ---------- 山線／海線判別（避免山線車誤中海線區間、海線車誤中山線區間，並消除內插分母灌水） ----------
  // TDX 站碼：海線 2110(談文)～2260(追分)；山線 3140(造橋)～3350(成功)；竹南(1250)與彰化(3360)為兩線交會站（歸 0）
  function stationLine(id) {
    var s = String(id || '');
    if (s >= '2110' && s <= '2260') return 2;
    if (s >= '3140' && s <= '3350') return 1;
    return 0;
  }
  function trainLineOf(train) {
    if (train && (train.line === 1 || train.line === 2 || train.line === 3)) return train.line;
    var has1 = false, has2 = false;
    var stops = (train && train.stops) || [];
    for (var i = 0; i < stops.length; i++) {
      var l = stationLine(stops[i][0]);
      if (l === 1) has1 = true;
      else if (l === 2) has2 = true;
    }
    if (has1 && has2) return 3;
    if (has1) return 1;
    if (has2) return 2;
    return 0;
  }
  // 排除「另一支線」站數後的有效沿線位置（只用於內插比例，不影響原本 posById 的站序比較）
  function makeEffPos(posById, excludeLine) {
    if (excludeLine !== 1 && excludeLine !== 2) {
      return function (id) { return posById[id]; };
    }
    var exCount = 0, exMax = -Infinity;
    var keys = Object.keys(posById);
    for (var i = 0; i < keys.length; i++) {
      if (stationLine(keys[i]) === excludeLine) {
        exCount++;
        if (posById[keys[i]] > exMax) exMax = posById[keys[i]];
      }
    }
    if (!exCount) return function (id) { return posById[id]; };
    return function (id) {
      var p = posById[id];
      if (p == null) return null;
      return p > exMax ? (p - exCount) : p;
    };
  }

  // ---------- L1：列車在 [fromId, toId] 區間的進入／離開 ----------
  // 進入端／離開端依列車行進方向決定（停靠序列先遇到誰），不固定表單左右（§5 Step 2.2）。
  // 端點不停靠 → 內插推估，標 enterStop/exitStop = false（§7）。
  // 方向（2026/11/27）：以「區間進入端→離開端」的站序判定（enterPos < exitPos ＝ 站序遞增＝南下），
  // **不用全車首末站**——554 潮州→花蓮，但彰化–嘉義這一段是北上（順向）。
  // 山海線（2026/12/01）：山線車不經海線站、海線車不經山線站，內插時並排除另一支線站數。
  // 回傳 { enter, exit, enterStop, exitStop, south, enterPos, exitPos, approx: { enter?, exit? } } 或 null（不經過）。
  function traverseSection(train, fromId, toId, posById, nameOf) {
    var stops = train.stops;
    var pFrom = posById[fromId], pTo = posById[toId];
    if (pFrom == null || pTo == null) return null;
    if (fromId === toId) return null;
    var n = stops.length;
    if (n < 2) return null;
    var tLine = trainLineOf(train);
    var fLine = stationLine(fromId);
    var eLine = stationLine(toId);
    if (tLine === 1 && (fLine === 2 || eLine === 2)) return null;
    if (tLine === 2 && (fLine === 1 || eLine === 1)) return null;
    if (tLine === 0 && fLine !== 0 && eLine !== 0 && fLine !== eLine) return null;
    var effPosOf = makeEffPos(posById, tLine === 1 ? 2 : (tLine === 2 ? 1 : 0));
    var stopPos = new Array(n);
    for (var i = 0; i < n; i++) {
      var p = effPosOf(stops[i][0]);
      if (p == null) return null;
      stopPos[i] = p;
    }
    var epFrom = effPosOf(fromId), epTo = effPosOf(toId);
    var iFrom = -1, iTo = -1;
    for (var j = 0; j < n; j++) {
      if (stops[j][0] === fromId && iFrom < 0) iFrom = j;
      if (stops[j][0] === toId && iTo < 0) iTo = j;
    }
    var enter, exit, enterStop, exitStop, approx = {}, fromIsEnter;
    if (iFrom >= 0 && iTo >= 0) {
      // 兩端都停靠：行進順序＝index 小者先遇到
      if (iFrom === iTo) return null;
      fromIsEnter = iFrom < iTo;
      enter = fromIsEnter ? stops[iFrom][2] : stops[iTo][2];   // 進入端開車時間
      exit = fromIsEnter ? stops[iTo][1] : stops[iFrom][1];    // 離開端到達時間
      enterStop = true;
      exitStop = true;
    } else {
      // 一端（或兩端）不停靠 → 內插（§7）。誰先到＝進入端：路線可能折返
      // （554 彰化–嘉義是北上、七堵之後轉東線），站序不可靠，用時間比——
      // 停靠端比「開車時間」，非停靠端用內插通過時間。
      var depFrom = iFrom >= 0 ? stops[iFrom][2] : interpolateAt(stops, stopPos, epFrom);
      var depTo = iTo >= 0 ? stops[iTo][2] : interpolateAt(stops, stopPos, epTo);
      if (iFrom < 0 && depFrom == null) return null;
      if (iTo < 0 && depTo == null) return null;
      fromIsEnter = depFrom <= depTo;
      enter = fromIsEnter ? depFrom : depTo;
      exit = fromIsEnter ? (iTo >= 0 ? stops[iTo][1] : depTo)
                         : (iFrom >= 0 ? stops[iFrom][1] : depFrom);
      enterStop = fromIsEnter ? iFrom >= 0 : iTo >= 0;
      exitStop = fromIsEnter ? iTo >= 0 : iFrom >= 0;
      if (!enterStop) approx.enter = passInfo(stops, stopPos, fromIsEnter ? epFrom : epTo, nameOf);
      if (!exitStop) approx.exit = passInfo(stops, stopPos, fromIsEnter ? epTo : epFrom, nameOf);
    }
    var enterPos = fromIsEnter ? pFrom : pTo;
    var exitPos = fromIsEnter ? pTo : pFrom;
    return {
      enter: enter, exit: exit, enterStop: enterStop, exitStop: exitStop,
      south: enterPos < exitPos, enterPos: enterPos, exitPos: exitPos, approx: approx
    };
  }

  // ---------- L2：車長與事故區間的關係（§5 Step 3） ----------
  // seg = staffSchedule 的 train segment（station=上車、toStation=下車，班表站名）
  // 回傳 { affected, delayOn: 'alighting'|'boarding'|null, unknownStation? }
  //   - 下車站序 < 進入端 → 未受影響（2026/11/27 起：全車都沒人受影響 → 整列不列，前端處理）
  //   - 下車站序 ＝ 進入端 → 受影響（延誤落在 alighting）
  //     （2026/11/26 使用者回饋改：3207 延誤 90 時，在彰化（進入端）下車的車長
  //      抵達也延後 90 → 接不上下一班。延誤回堵會漫延到進入端之前，寧可多提醒。）
  //   - 上車站序 ≥ 離開端 → 受影響（延誤落在 boarding）
  //   - 其他 → 受影響（延誤落在 alighting）
  // 進入／離開端直接用 tv.enterPos/exitPos（traverseSection 2026/11/27 起回傳）；
  // 舊呼叫端沒有這兩個欄位時才用 tv.south ＋起訖站序回推（相容）。
  function classifyRider(seg, tv, index, fromId, toId) {
    var posById = index.posById, nameToId = index.nameToId;
    var idUp = nameToId[normStn(seg.station)];
    var idDown = nameToId[normStn(seg.toStation)];
    if (idUp == null || idDown == null) return { affected: false, unknownStation: true };
    var pUp = posById[idUp], pDown = posById[idDown];
    if (pUp == null || pDown == null) return { affected: false, unknownStation: true };
    var enterPos = tv.enterPos, exitPos = tv.exitPos;
    if (enterPos == null || exitPos == null) {
      var pFrom = posById[fromId], pTo = posById[toId];
      if (pFrom == null || pTo == null) return { affected: false, unknownStation: true };
      enterPos = tv.south ? Math.min(pFrom, pTo) : Math.max(pFrom, pTo);
      exitPos = tv.south ? Math.max(pFrom, pTo) : Math.min(pFrom, pTo);
    }
    var south = tv.south;
    var offBefore = south ? (pDown < enterPos) : (pDown > enterPos);
    if (offBefore) return { affected: false, delayOn: null };
    var boardAfter = south ? (pUp >= exitPos) : (pUp <= exitPos);
    if (boardAfter) return { affected: true, delayOn: 'boarding' };
    return { affected: true, delayOn: 'alighting' };
  }

  // ---------- L3：緩衝時間檢查（§4、§5 Step 4） ----------
  // buffer = 下一班出發（含該班自己的延誤）− 本班抵達（含延誤）
  // 狀態：buffer<0 趕不上（missed）；0≤buffer<門檻 不足（short，嚴格 <）；其餘正常（ok）
  function bufferCheck(curArr, delay, nextDep, nextDelay, threshold) {
    var buffer = (nextDep + nextDelay) - (curArr + delay);
    var status;
    if (buffer < 0) status = 'missed';
    else if (buffer < threshold) status = 'short';
    else status = 'ok';
    return { buffer: buffer, status: status };
  }

  // ---------- L3：影響鏈組裝（§5 Step 4、§13 邊界） ----------
  // opt = {
  //   seg:      本班 segment { title, station, toStation, dep, arr }（dep/arr 為營運日分鐘數，跨夜 >1440）
  //   trainNo:  本班在時刻表的車次 no
  //   delay:    本班延誤（分）
  //   delayOn:  'alighting' | 'boarding'
  //   next:     下一班 segment（同形）或 null（當日最後一班）
  //   delays:   { 正規化車次 → 延誤分 }（下一班自身的延誤在這裡查）
  //   threshold: 緩衝門檻（分）
  // }
  // 回傳 { dep, arr, arrNew, next: {kind, status, buffer?, delayNext?, depNew?, detail?} }
  // kind: 'buffer'｜'lasttrain'｜'samecontinue'（同一車次續開）｜'crossnight'（下一班跨日）｜'difstation'（不同站接駁）
  // 多筆延誤取 max 不取 sum（§5 Step 4）：每班的延誤是單一值（同車次重複輸入即覆蓋），
  // 鏈上各班只套用「本班延誤」與「下一班自身延誤」，不疊加其他班的延誤。
  function buildChain(opt) {
    var seg = opt.seg, next = opt.next;
    var delay = opt.delay || 0;
    var out = {
      dep: seg.dep, arr: seg.arr,
      arrNew: seg.arr + delay,
      depNew: seg.dep + delay
    };
    if (!next) {
      out.next = { kind: 'lasttrain', status: 'ok' };
      return out;
    }
    var nextNo = normalizeTrainNo(next.title);
    var curNo = normalizeTrainNo(opt.trainNo);
    var nextDelay = Number(opt.delays && opt.delays[nextNo]) || 0;
    out.nextSeg = next;
    // 同一車次續開（兩天班）→ 延誤直接帶入，不做緩衝檢查（§13）
    if (nextNo && nextNo === curNo) {
      out.next = { kind: 'samecontinue', status: 'ok', delayNext: nextDelay };
      return out;
    }
    // 下一班在隔日 → 跨夜，需人工確認（v1 只查當日，§13）
    if (next.dep >= 1440) {
      out.next = { kind: 'crossnight', status: 'manual', delayNext: nextDelay };
      return out;
    }
    // 不同站接駁 → 需人工確認，不算數值（§13）
    if (normStn(next.station) !== normStn(seg.toStation)) {
      out.next = {
        kind: 'difstation', status: 'manual', delayNext: nextDelay,
        detail: '下一班於 ' + next.station + ' 上車（本班 ' + seg.toStation + ' 下車）'
      };
      return out;
    }
    var chk = bufferCheck(seg.arr, delay, next.dep, nextDelay, opt.threshold);
    out.next = {
      kind: 'buffer', status: chk.status, buffer: chk.buffer,
      delayNext: nextDelay, depNew: next.dep + nextDelay
    };
    return out;
  }

  // ---------- 影響鏈嚴重度分級（供 UI 風險置頂排序與 KPI 統計） ----------
  // 數字越小越緊急：
  //   0 = 趕不上（下一班為值乘，缺車長風險最高）
  //   1 = 趕不上（下一班為便乘）
  //   2 = 緩衝不足（下一班為值乘）
  //   3 = 緩衝不足（下一班為便乘）
  //   4 = 需人工確認（跨日／不同站接駁）
  //   5 = 正常銜接（buffer ok／同一車次續開）
  //   6 = 當日最後一班
  function chainSeverity(c) {
    var n = c && c.next;
    if (!n || n.kind === 'lasttrain') return 6;
    var nextDh = !!(c.nextSeg && isDeadheadTrain(c.nextSeg.title));
    if (n.status === 'missed') return nextDh ? 1 : 0;
    if (n.status === 'short') return nextDh ? 3 : 2;
    if (n.status === 'manual') return 4;
    return 5;
  }

  // ---------- 產生 LINE 友善通報摘要純文字 ----------
  function formatDispatchReport(opt) {
    var lines = [];
    var dateStr = String(opt.date || '').replace(/-/g, '/');
    var weekday = opt.weekday ? '（' + opt.weekday + '）' : '';
    if (opt.mode === 'train') {
      lines.push('【指定車次影響通報】' + dateStr + weekday);
      lines.push('車次：' + opt.trainNo + (opt.run ? '（' + opt.run + '）' : '') +
        '｜整趟延誤 +' + Number(opt.trainDelay || 0) + ' 分｜緩衝門檻 ' + opt.buffer + ' 分');
    } else {
      lines.push('【受影響列車通報】' + dateStr + weekday);
      lines.push('區間：' + opt.fromName + ' ↔ ' + opt.toName +
        '｜時段 ' + opt.timeFrom + '–' + opt.timeTo +
        '｜' + (opt.dirText || '雙向') + '｜緩衝門檻 ' + opt.buffer + ' 分');
    }
    var st = opt.stats || {};
    lines.push('統計：' + (opt.mode === 'train' ? '乘務區段 ' : '車次 ') + (st.trains || 0) +
      '｜車長 ' + (st.crew || 0) +
      '｜趕不上 ' + (st.missed || 0) +
      '｜緩衝不足 ' + (st.shortOnly || 0) +
      ((st.manual || 0) > 0 ? '｜需確認 ' + st.manual : ''));

    var chains = (opt.chains || []).filter(function (c) {
      return c && c.next && c.next.kind !== 'lasttrain';
    });
    var missed = chains.filter(function (c) { return c.next && c.next.status === 'missed'; });
    var shortOnly = chains.filter(function (c) { return c.next && c.next.status === 'short'; });
    var manual = chains.filter(function (c) { return c.next && c.next.status === 'manual'; });

    function fmtLine(c) {
      var curTag = c.isDeadhead ? '[便乘]' : '';
      var n = c.next;
      var head = '・' + c.name + '（' + c.group + (c.label ? ' ' + c.label : '') + '）' +
        c.trainNo + curTag + ' ' + c.section +
        (c.delay > 0 ? ' +' + c.delay + '分(到' + fmtMin(c.arrNew) + ')' : ' (到' + fmtMin(c.arr) + ')');
      if (!n || n.kind === 'lasttrain') {
        return head + ' → 當日最後一班' + (c.delay > 0 ? '（收班延後 ' + c.delay + ' 分）' : '');
      }
      var nextNo = c.nextSeg ? normalizeTrainNo(c.nextSeg.title) : '';
      var nextTag = c.nextSeg && isDeadheadTrain(c.nextSeg.title) ? '[便乘]' : '[值乘]';
      if (n.kind === 'crossnight') {
        return head + ' → 次日 ' + nextNo + nextTag + ' ' + c.nextSeg.station + '→' + c.nextSeg.toStation + '（需人工確認）';
      }
      if (n.kind === 'difstation') {
        return head + ' → ' + nextNo + nextTag + '（不同站：' + c.nextSeg.station + '上車，需人工確認）';
      }
      if (n.kind === 'samecontinue') {
        return head + ' → ' + nextNo + ' 同一車次續開';
      }
      var diffText = n.buffer < 0
        ? '晚 ' + Math.abs(n.buffer) + ' 分（趕不上）'
        : '緩衝僅 ' + n.buffer + ' 分';
      return head + ' → 接 ' + nextNo + nextTag + ' ' + fmtMin(c.nextSeg.dep) + '開｜' + diffText;
    }

    if (missed.length) {
      lines.push('');
      lines.push('🔴 趕不上（需立即調度）：');
      missed.forEach(function (c) { lines.push(fmtLine(c)); });
    }
    if (shortOnly.length) {
      lines.push('');
      lines.push('🟠 緩衝不足（請留意）：');
      shortOnly.forEach(function (c) { lines.push(fmtLine(c)); });
    }
    if (manual.length) {
      lines.push('');
      lines.push('🟣 需人工確認：');
      manual.forEach(function (c) { lines.push(fmtLine(c)); });
    }
    if (!missed.length && !shortOnly.length && !manual.length) {
      lines.push('');
      if (chains.length) {
        lines.push('🟢 目前無緩衝不足或趕不上情形（共 ' + chains.length + ' 筆乘務受影響）：');
        chains.slice(0, 12).forEach(function (c) { lines.push(fmtLine(c)); });
        if (chains.length > 12) lines.push('…其餘 ' + (chains.length - 12) + ' 筆詳見系統畫面');
      } else {
        lines.push('🟢 受影響車長皆為當日最後一班，無後續影響班次。');
      }
    }
    return lines.join('\n');
  }

  return {
    pad2: pad2,
    parseHM: parseHM,
    normalizeTime24: normalizeTime24,
    fmtMin: fmtMin,
    normalizeTrainNo: normalizeTrainNo,
    isDeadheadTrain: isDeadheadTrain,
    inferScheduleSTrainType: inferScheduleSTrainType,
    normalizeTrainInput: normalizeTrainInput,
    resolveTrainNo: resolveTrainNo,
    normStn: normStn,
    toHalfWidth: toHalfWidth,
    filterStations: filterStations,
    resolveStation: resolveStation,
    orderLegs: orderLegs,
    buildTrainFromSegments: buildTrainFromSegments,
    makeIndex: makeIndex,
    stationLine: stationLine,
    trainLineOf: trainLineOf,
    interpolateAt: interpolateAt,
    passInfo: passInfo,
    traverseSection: traverseSection,
    classifyRider: classifyRider,
    bufferCheck: bufferCheck,
    buildChain: buildChain,
    chainSeverity: chainSeverity,
    formatDispatchReport: formatDispatchReport
  };
});
