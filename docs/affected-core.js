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

  // ---------- 東幹線北端交界（八堵 0920 ↔ 暖暖 7390）展開與區間判別 ----------
  // TDX 站碼在西幹線由北往南遞增（0900 基隆 → 0920 八堵 → 0930 七堵 → … → 4080 嘉義 → 5120 枋寮），
  // 但東幹線宜蘭／北迴段（7000 花蓮 ～ 7390 暖暖）是由花蓮往北遞增至暖暖後接回北端八堵(0920)。
  // 若直接以扁平 pos 線性內插或比較大小，跨北端東線列車（如 270 嘉義→花蓮、554 潮州→花蓮、2174 嘉義→瑞芳）
  // 在「七堵(0930) → 頭城/瑞芳(7xxx)」停靠站間會誤把全西南部車站(0940~5120)內插進區間並誤判為逆向，
  // 且跨交界乘務區段（如 嘉義→花蓮、七堵→花蓮）也會把順向北上誤判成逆向南下。
  function isEast7Station(id) {
    var s = String(id || '');
    return s >= '7000' && s <= '7999';
  }
  function isWestCorridorStation(id) {
    var s = String(id || '');
    return s >= '0900' && s <= '5120';
  }
  function isNorthJunctionHop(idA, idB) {
    return (isWestCorridorStation(idA) && isEast7Station(idB)) ||
      (isEast7Station(idA) && isWestCorridorStation(idB));
  }
  function hasNorthJunction(train) {
    var stops = (train && train.stops) || [];
    for (var i = 0; i < stops.length - 1; i++) {
      if (isNorthJunctionHop(stops[i][0], stops[i + 1][0])) return true;
    }
    return false;
  }
  function hasSouthLinkOnly(train) {
    var stops = (train && train.stops) || [];
    var hasSouthLink = false, hasNorthWest = false;
    for (var i = 0; i < stops.length; i++) {
      var s = String(stops[i][0] || '');
      if (s >= '5130' && s < '7000') hasSouthLink = true;
      if (s >= '0900' && s <= '1250') hasNorthWest = true;
    }
    return hasSouthLink && !hasNorthWest;
  }
  // 以八堵(0920)為北端樞紐展開：西線往南遞增，東線 7xxx 自暖暖(7390)往花蓮(7000)向負值遞減，
  // 使順向列車「枋寮→嘉義→彰化→七堵→八堵→暖暖→宜蘭→花蓮」全程座標單調遞減（south = false）。
  function northUnwrapPos(id, posOf) {
    var s = String(id || '');
    if (isEast7Station(s)) {
      var pBadu = posOf('0920');
      if (pBadu == null) pBadu = 0;
      var num = parseInt(s.slice(0, 4), 10);
      var steps = isNaN(num) ? 0 : Math.max(0, (7390 - num) / 10);
      return pBadu - 1 - steps;
    }
    return posOf(s);
  }
  // targetId 是否真的位於跨北端交界（idA ↔ idB）的物理路徑上（排除基隆/三坑支線及 idW 以南所有車站）
  function isBetweenNorthJunction(idA, idB, targetId) {
    if (!targetId) return false;
    var t = String(targetId);
    if (t === String(idA) || t === String(idB)) return false;
    var idW = isWestCorridorStation(idA) ? String(idA) : String(idB);
    var idE = isEast7Station(idA) ? String(idA) : String(idB);
    if (isWestCorridorStation(t)) {
      return t >= '0920' && t < idW;
    }
    if (isEast7Station(t)) {
      return t > idE && t <= '7390';
    }
    return false;
  }
  // 單一區段（如乘務區段 seg 起訖站）順逆向判定：true＝逆向（南下／往西線南端）、false＝順向（北上／經八堵往花蓮）、null＝無法判定
  function segmentSouth(fromId, toId, posById, train) {
    if (!fromId || !toId || !posById || fromId === toId) return null;
    if (posById[fromId] == null || posById[toId] == null) return null;
    var viaNorth = !hasSouthLinkOnly(train) && (hasNorthJunction(train) || isEast7Station(fromId) || isEast7Station(toId));
    var posOf = function (x) { return posById[x]; };
    var pa = viaNorth ? northUnwrapPos(fromId, posOf) : posById[fromId];
    var pb = viaNorth ? northUnwrapPos(toId, posOf) : posById[toId];
    if (pa == null || pb == null || pa === pb) return null;
    return pb > pa;
  }

  // ---------- 內插（§7：通過未停靠的列車） ----------
  // 在車次停靠序列中，找 targetPos（沿線站序位置）前後兩個停靠站 P、Q：
  //   通過時間 ≈ P 開車 ＋ (pos(站)−pos(P)) / (pos(Q)−pos(P)) × (Q 到達 − P 開車)
  // 跨北端交界（如 七堵↔頭城）時，僅允許八堵～西端停靠站或暖暖～東端停靠站之間的真實中途站內插。
  // targetPos 落在該車行駛範圍外 → null（該車不經過）
  function interpolateAt(stops, stopPos, targetPos, targetId, effPosOf) {
    for (var i = 0; i < stops.length - 1; i++) {
      var idA = stops[i][0], idB = stops[i + 1][0];
      if (isNorthJunctionHop(idA, idB)) {
        if (!isBetweenNorthJunction(idA, idB, targetId) || !effPosOf) continue;
        var cA = northUnwrapPos(idA, effPosOf);
        var cB = northUnwrapPos(idB, effPosOf);
        var cT = northUnwrapPos(targetId, effPosOf);
        if (cA == null || cB == null || cT == null || cA === cB) continue;
        var jRatio = (cT - cA) / (cB - cA);
        if (jRatio > 0 && jRatio < 1) {
          return Math.round(stops[i][2] + jRatio * (stops[i + 1][1] - stops[i][2]));
        }
        continue;
      }
      if (isEast7Station(idA) && isEast7Station(idB) && targetId && isEast7Station(targetId) && effPosOf) {
        var eA = northUnwrapPos(idA, effPosOf);
        var eB = northUnwrapPos(idB, effPosOf);
        var eT = northUnwrapPos(targetId, effPosOf);
        var eLo = Math.min(eA, eB), eHi = Math.max(eA, eB);
        if (eT > eLo && eT < eHi && eB !== eA) {
          var eRatio = (eT - eA) / (eB - eA);
          return Math.round(stops[i][2] + eRatio * (stops[i + 1][1] - stops[i][2]));
        }
        continue;
      }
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
  function passInfo(stops, stopPos, targetPos, nameOf, targetId, effPosOf) {
    for (var i = 0; i < stops.length - 1; i++) {
      var idA = stops[i][0], idB = stops[i + 1][0];
      if (isNorthJunctionHop(idA, idB)) {
        if (!isBetweenNorthJunction(idA, idB, targetId)) continue;
        return {
          from: nameOf(idA) + ' ' + fmtMin(stops[i][2]),
          to: nameOf(idB) + ' ' + fmtMin(stops[i + 1][1])
        };
      }
      if (isEast7Station(idA) && isEast7Station(idB) && targetId && isEast7Station(targetId) && effPosOf) {
        var eA = northUnwrapPos(idA, effPosOf);
        var eB = northUnwrapPos(idB, effPosOf);
        var eT = northUnwrapPos(targetId, effPosOf);
        if (eT > Math.min(eA, eB) && eT < Math.max(eA, eB)) {
          return {
            from: nameOf(idA) + ' ' + fmtMin(stops[i][2]),
            to: nameOf(idB) + ' ' + fmtMin(stops[i + 1][1])
          };
        }
        continue;
      }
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
      var depFrom = iFrom >= 0 ? stops[iFrom][2] : interpolateAt(stops, stopPos, epFrom, fromId, effPosOf);
      var depTo = iTo >= 0 ? stops[iTo][2] : interpolateAt(stops, stopPos, epTo, toId, effPosOf);
      if (iFrom < 0 && depFrom == null) return null;
      if (iTo < 0 && depTo == null) return null;
      fromIsEnter = depFrom <= depTo;
      enter = fromIsEnter ? depFrom : depTo;
      exit = fromIsEnter ? (iTo >= 0 ? stops[iTo][1] : depTo)
                         : (iFrom >= 0 ? stops[iFrom][1] : depFrom);
      enterStop = fromIsEnter ? iFrom >= 0 : iTo >= 0;
      exitStop = fromIsEnter ? iTo >= 0 : iFrom >= 0;
      if (!enterStop) approx.enter = passInfo(stops, stopPos, fromIsEnter ? epFrom : epTo, nameOf, fromIsEnter ? fromId : toId, effPosOf);
      if (!exitStop) approx.exit = passInfo(stops, stopPos, fromIsEnter ? epTo : epFrom, nameOf, fromIsEnter ? toId : fromId, effPosOf);
    }
    var enterId = fromIsEnter ? fromId : toId;
    var exitId = fromIsEnter ? toId : fromId;
    var enterPos = fromIsEnter ? pFrom : pTo;
    var exitPos = fromIsEnter ? pTo : pFrom;
    var viaNorth = !hasSouthLinkOnly(train) && (hasNorthJunction(train) || isEast7Station(enterId) || isEast7Station(exitId));
    var rawPosOf = function (x) { return posById[x]; };
    var uEnter = viaNorth ? northUnwrapPos(enterId, rawPosOf) : enterPos;
    var uExit = viaNorth ? northUnwrapPos(exitId, rawPosOf) : exitPos;
    return {
      enter: enter, exit: exit, enterStop: enterStop, exitStop: exitStop,
      south: uEnter < uExit, enterPos: enterPos, exitPos: exitPos,
      enterId: enterId, exitId: exitId, viaNorth: viaNorth, approx: approx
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
  // 跨北端東線（如 270 嘉義→花蓮、555 花蓮→潮州）以 northUnwrapPos 展開，避免 7xxx 東線站序誤判為嘉義以南。
  function classifyRider(seg, tv, index, fromId, toId) {
    var posById = index.posById, nameToId = index.nameToId;
    var idUp = nameToId[normStn(seg.station)];
    var idDown = nameToId[normStn(seg.toStation)];
    if (idUp == null || idDown == null) return { affected: false, unknownStation: true };
    if (posById[idUp] == null || posById[idDown] == null) return { affected: false, unknownStation: true };
    var useNorth = !!(tv && tv.viaNorth) || isEast7Station(idUp) || isEast7Station(idDown) ||
      isEast7Station(fromId) || isEast7Station(toId);
    var rawPosOf = function (x) { return posById[x]; };
    var pUp = useNorth ? northUnwrapPos(idUp, rawPosOf) : posById[idUp];
    var pDown = useNorth ? northUnwrapPos(idDown, rawPosOf) : posById[idDown];
    var enterPos = tv.enterPos, exitPos = tv.exitPos;
    if (useNorth && tv.enterId && tv.exitId) {
      enterPos = northUnwrapPos(tv.enterId, rawPosOf);
      exitPos = northUnwrapPos(tv.exitId, rawPosOf);
    } else if (enterPos == null || exitPos == null) {
      var pFrom = useNorth ? northUnwrapPos(fromId, rawPosOf) : posById[fromId];
      var pTo = useNorth ? northUnwrapPos(toId, rawPosOf) : posById[toId];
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

  // ---------- L3：影響鏈組裝（§5 Step 4、§13 邊界 ＋ Stage 3 處置與人車異地） ----------
  // opt = {
  //   seg:          本班 segment { title, station, toStation, dep, arr }（dep/arr 為營運日分鐘數，跨夜 >1440）
  //   trainNo:      本班在時刻表的車次 no
  //   delay:        本班延誤（分）
  //   delayOn:      'alighting' | 'boarding'
  //   next:         下一班 segment（同形）或 null（當日最後一班）
  //   delays:       { 正規化車次 → 延誤分 }（下一班自身的延誤在這裡查）
  //   threshold:    緩衝門檻（分）
  //   evalResult?:  Stage 3 evaluateRiderDisposition 結果（選填；或傳 dispositions/train/trainsByNo/index 自動計算）
  //   dispositions?: { 車次 → disposition }
  //   trainsByNo?:  { 車次 → timetable train }
  //   train?:       本班 timetable train
  //   index?:       makeIndex 站索引
  //   manualLocks?: { 車次 → true }
  // }
  // 回傳 { dep, arr, arrNew, depNew, next: {kind, status, buffer?, delayNext?, depNew?, detail?, ...} }
  // kind: 'buffer'｜'lasttrain'｜'samecontinue'｜'crossnight'｜'difstation'｜'locmismatch'｜'nextcancelled'｜'exempted_ok'
  // 多筆延誤取 max 不取 sum（§5 Step 4）：每班的延誤是單一值（同車次重複輸入即覆蓋），
  // 鏈上各班只套用「本班延誤」與「下一班自身延誤」，不疊加其他班的延誤。
  function buildChain(opt) {
    var seg = opt.seg, next = opt.next;
    var delay = opt.delay || 0;
    var curNo = normalizeTrainNo(opt.trainNo);
    var ev = opt.evalResult || null;
    if (!ev && opt.dispositions && (opt.dispositions[curNo] || findTurnbackSource(curNo, opt.dispositions))) {
      ev = evaluateRiderDisposition({
        seg: seg,
        trainNo: curNo,
        train: opt.train || (opt.trainsByNo && opt.trainsByNo[curNo]) || null,
        delay: delay,
        dispositions: opt.dispositions,
        delays: opt.delays,
        trainsByNo: opt.trainsByNo,
        index: opt.index,
        manualLocks: opt.manualLocks
      });
    }
    var effDelay = ev ? ev.effectiveDelay : delay;
    var effArr = ev ? ev.effectiveArr : seg.arr;
    var effDep = ev ? ev.effectiveDep : seg.dep;
    var actualStn = ev ? ev.actualStation : seg.toStation;
    var out = {
      dep: seg.dep, arr: seg.arr,
      arrNew: ev ? ev.effectiveArrNew : (seg.arr + delay),
      depNew: effDep + effDelay,
      actualStation: actualStn
    };
    if (ev && ev.dispositionType !== 'delay') {
      out.dispositionType = ev.dispositionType;
      out.entityLabel = ev.entityLabel;
      out.exempted = ev.exempted;
      out.truncated = ev.truncated;
      out.operatedSection = ev.operatedSection;
      out.stranded = ev.stranded;
      out.turnbackHint = ev.turnbackHint || '';
      out.turnbackPlan = ev.turnbackPlan || null;
      out.effectiveDelay = effDelay;
    }
    if (!next) {
      out.next = {
        kind: 'lasttrain',
        status: 'ok',
        stranded: !!(ev && ev.stranded),
        actualStation: actualStn,
        turnbackHint: (ev && ev.turnbackHint) || ''
      };
      return out;
    }
    var nextNo = normalizeTrainNo(next.title);
    var nextDelay = Number(opt.delays && opt.delays[nextNo]) || 0;
    out.nextSeg = next;

    // Stage 3：若下一班本身已有處置，調整下一班有效狀態與延誤
    if (opt.dispositions && nextNo) {
      var nextDisp = opt.dispositions[nextNo];
      if (nextDisp && nextDisp.type === 'cancel' && nextDisp.scope !== 'partial') {
        out.next = {
          kind: 'nextcancelled',
          status: 'ok',
          delayNext: 0,
          actualStation: actualStn,
          detail: '下一班 ' + nextNo + ' 已全停（免值乘）'
        };
        return out;
      }
      if (nextDisp || findTurnbackSource(nextNo, opt.dispositions)) {
        var nextEv = evaluateRiderDisposition({
          seg: next,
          trainNo: nextNo,
          train: (opt.trainsByNo && opt.trainsByNo[nextNo]) || null,
          delay: nextDelay,
          dispositions: opt.dispositions,
          delays: opt.delays,
          trainsByNo: opt.trainsByNo,
          index: opt.index,
          manualLocks: opt.manualLocks
        });
        if (nextEv.exempted) {
          out.next = {
            kind: 'nextcancelled',
            status: 'ok',
            delayNext: 0,
            actualStation: actualStn,
            detail: '下一班 ' + nextNo + ' 此乘務區段免值乘'
          };
          return out;
        }
        nextDelay = nextEv.effectiveDelay;
      }
    }

    // Stage 3：滯留站 ≠ 下一班發車站 → 🔴 人車異地（優先於一般緩衝與同車次判定）
    if (ev && (ev.stranded || ev.exempted || ev.truncated) && normStn(actualStn) !== normStn(next.station)) {
      out.next = {
        kind: 'locmismatch',
        status: 'missed',
        isLocMismatch: true,
        actualStation: actualStn,
        expectedStation: next.station,
        delayNext: nextDelay,
        depNew: next.dep + nextDelay,
        detail: '車長滯留 ' + actualStn + '，下一班 ' + nextNo + ' 於 ' + next.station + ' 發車',
        turnbackHint: ev.turnbackHint || ''
      };
      return out;
    }

    // 同一車次續開（兩天班）→ 延誤直接帶入，不做緩衝檢查（§13）
    if (nextNo && nextNo === curNo && !(ev && ev.exempted)) {
      out.next = { kind: 'samecontinue', status: 'ok', delayNext: nextDelay };
      return out;
    }
    // 下一班在隔日 → 跨夜，需人工確認（v1 只查當日，§13）
    if (next.dep >= 1440) {
      out.next = { kind: 'crossnight', status: 'manual', delayNext: nextDelay };
      return out;
    }
    // 不同站（原定班表即不同站）→ 需人工確認，不算數值（§13）
    if (normStn(next.station) !== normStn(actualStn)) {
      out.next = {
        kind: 'difstation', status: 'manual', delayNext: nextDelay,
        detail: '下一班於 ' + next.station + ' 上車（本班 ' + actualStn + ' 下車）'
      };
      return out;
    }
    // 本班免值乘且車長已在下一班發車站 → 不傳導延誤、無異地問題
    if (ev && ev.exempted) {
      out.next = {
        kind: 'exempted_ok',
        status: 'ok',
        actualStation: actualStn,
        delayNext: nextDelay,
        depNew: next.dep + nextDelay,
        detail: '本班免值乘，車長已在 ' + actualStn + '，可接 ' + nextNo
      };
      return out;
    }
    var chk = bufferCheck(effArr, effDelay, next.dep, nextDelay, opt.threshold);
    out.next = {
      kind: 'buffer', status: chk.status, buffer: chk.buffer,
      delayNext: nextDelay, depNew: next.dep + nextDelay,
      turnbackHint: (ev && ev.turnbackHint) || ''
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
    } else if (opt.mode === 'live') {
      lines.push('【全線即時異常通報】' + dateStr + weekday);
      lines.push('範圍：全線誤點 ≥ ' + Number(opt.liveMinDelay || 1) + ' 分之本段乘務車次' +
        (opt.tdxTime ? '｜TDX 更新 ' + opt.tdxTime : '') + '｜緩衝門檻 ' + opt.buffer + ' 分');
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
      ((st.locMismatch || 0) > 0 ? '（含人車異地 ' + st.locMismatch + '）' : '') +
      '｜緩衝不足 ' + (st.shortOnly || 0) +
      ((st.manual || 0) > 0 ? '｜需確認 ' + st.manual : ''));

    if (opt.dispositions && typeof opt.dispositions === 'object') {
      var dispKeys = Object.keys(opt.dispositions).filter(function (k) {
        return opt.dispositions[k] && opt.dispositions[k].type && opt.dispositions[k].type !== 'delay';
      }).sort();
      if (dispKeys.length) {
        lines.push('處置：' + dispKeys.map(function (no) {
          return no + ' ' + summarizeDisposition(opt.dispositions[no]);
        }).join('；'));
      }
    }

    var chains = (opt.chains || []).filter(function (c) {
      return c && c.next && c.next.kind !== 'lasttrain';
    });
    var missed = chains.filter(function (c) { return c.next && c.next.status === 'missed'; });
    var shortOnly = chains.filter(function (c) { return c.next && c.next.status === 'short'; });
    var manual = chains.filter(function (c) { return c.next && c.next.status === 'manual'; });

    function fmtLine(c) {
      var curTag = c.isDeadhead ? '[便乘]' : '';
      var n = c.next;
      var trainLabel = c.entityLabel ? c.entityLabel : (c.trainNo + curTag);
      var effD = c.effectiveDelay != null ? c.effectiveDelay : (c.delay || 0);
      var secText = c.operatedSection ? c.operatedSection : c.section;
      var timePart = c.exempted
        ? '（免值乘・滯留' + (c.actualStation || c.station || '') + '）'
        : (effD > 0 ? ' +' + effD + '分(到' + fmtMin(c.arrNew) + ')' : ' (到' + fmtMin(c.arrNew != null ? c.arrNew : c.arr) + ')');
      var head = '・' + c.name + '（' + c.group + (c.label ? ' ' + c.label : '') + '）' +
        trainLabel + ' ' + secText + timePart;
      if (!n || n.kind === 'lasttrain') {
        return head + ' → 當日最後一班' + (effD > 0 ? '（收班延後 ' + effD + ' 分）' : '');
      }
      var nextNo = c.nextSeg ? normalizeTrainNo(c.nextSeg.title) : '';
      var nextTag = c.nextSeg && isDeadheadTrain(c.nextSeg.title) ? '[便乘]' : '[值乘]';
      if (n.kind === 'locmismatch') {
        return head + ' → 🔴 人車異地（滯留 ' + n.actualStation + ' ≠ 下一班 ' + nextNo + nextTag + ' ' +
          c.nextSeg.station + ' ' + fmtMin(c.nextSeg.dep) + '開）' +
          (n.turnbackHint ? '｜' + n.turnbackHint : '');
      }
      if (n.kind === 'nextcancelled') {
        return head + ' → ' + (n.detail || ('下一班 ' + nextNo + ' 免值乘'));
      }
      if (n.kind === 'exempted_ok') {
        return head + ' → ' + (n.detail || ('本班免值乘，可正常接 ' + nextNo));
      }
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

  // ---------- Stage 1：TDX TrainLiveBoard 解析、手動鎖定雙軌合併與 #7 外段誤點傳入掃描 ----------
  // 支援 TDX v3 TrainLiveBoard ({ UpdateTime, SrcUpdateTime, TrainLiveBoards: [...] }) 與陣列格式
  function parseTdxLiveBoard(payload) {
    var list = [];
    var srcUpdateTime = '';
    var updateTime = '';
    if (Array.isArray(payload)) {
      list = payload;
    } else if (payload && typeof payload === 'object') {
      srcUpdateTime = String(payload.SrcUpdateTime || payload.srcUpdateTime || '');
      updateTime = String(payload.UpdateTime || payload.updateTime || '');
      if (Array.isArray(payload.TrainLiveBoards)) list = payload.TrainLiveBoards;
      else if (Array.isArray(payload.LiveTrainDelays)) list = payload.LiveTrainDelays;
      else if (Array.isArray(payload.data)) list = payload.data;
    }
    var byTrain = {};
    var count = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item) continue;
      var no = normalizeTrainNo(item.TrainNo || item.trainNo);
      if (!no) continue;
      var rawDelay = Number(item.DelayTime != null ? item.DelayTime : item.delay);
      var delay = (!isNaN(rawDelay) && rawDelay > 0) ? Math.min(600, Math.round(rawDelay)) : 0;
      var stId = String(item.StationID || item.stationId || '').trim();
      var stObj = item.StationName || item.stationName;
      var stName = '';
      if (typeof stObj === 'string') stName = stObj.trim();
      else if (stObj && typeof stObj === 'object') stName = String(stObj.Zh_tw || stObj.zh_tw || '').trim();
      var stStatus = item.TrainStationStatus != null ? Number(item.TrainStationStatus) : null;
      var itemTime = String(item.UpdateTime || item.updateTime || '');
      var prev = byTrain[no];
      if (prev) {
        // 同一車次若有多筆回報，保留更新時間較新者（時間相同則取延誤較大者）
        if (prev.updateTime && itemTime && itemTime < prev.updateTime) continue;
        if (prev.updateTime === itemTime && delay < prev.delay) continue;
      } else {
        count++;
      }
      byTrain[no] = {
        no: no,
        delay: delay,
        stationId: stId,
        stationName: stName,
        status: (stStatus != null && !isNaN(stStatus)) ? stStatus : null,
        updateTime: itemTime
      };
    }
    return {
      srcUpdateTime: srcUpdateTime || updateTime,
      updateTime: updateTime || srcUpdateTime,
      count: count,
      byTrain: byTrain
    };
  }

  // 合併 TDX 即時誤點與主管手動鎖定（manualLocks[no] === true 時保留手動值，不被輪詢洗掉）
  // 回傳 { delays, metaByTrain }；metaByTrain[no] 記錄 tdxDelay、目前所在站、趨勢 delta 與是否鎖定
  function mergeTdxDelays(opt) {
    var o = opt || {};
    var prevDelays = o.prevDelays || {};
    var locks = o.manualLocks || {};
    var prevTdx = o.prevTdxByTrain || {};
    var nextTdx = o.newTdxByTrain || {};
    var delays = {};
    Object.keys(prevDelays).forEach(function (k) {
      var v = Number(prevDelays[k]) || 0;
      if (v > 0) delays[k] = v;
    });
    var metaByTrain = {};
    var allKeys = {};
    Object.keys(nextTdx).forEach(function (k) { allKeys[k] = true; });
    Object.keys(locks).forEach(function (k) { if (locks[k]) allKeys[k] = true; });
    Object.keys(prevTdx).forEach(function (k) { allKeys[k] = true; });

    Object.keys(allKeys).forEach(function (no) {
      var cur = nextTdx[no] || null;
      var old = prevTdx[no] || null;
      var locked = !!locks[no];
      var delta = (cur && old && typeof old.delay === 'number') ? (cur.delay - old.delay) : 0;
      if (!locked) {
        if (cur && cur.delay > 0) {
          delays[no] = cur.delay;
        } else if (cur && cur.delay === 0) {
          delete delays[no];
        } else if (!cur && old) {
          // 車次已到終點從動態看板消失且未手動鎖定 → 維持最後已知或若原本無鎖定且原為 0 則不留
        }
      }
      if (cur || locked) {
        metaByTrain[no] = {
          tdxDelay: cur ? cur.delay : null,
          stationId: cur ? cur.stationId : '',
          stationName: cur ? cur.stationName : '',
          status: cur ? cur.status : null,
          delta: delta,
          locked: locked,
          source: locked ? 'manual' : 'tdx'
        };
      }
    });
    return { delays: delays, metaByTrain: metaByTrain };
  }

  // #7 外車班交界誤點傳入主動預警：掃描本段全體車長今日所有待接／進行中班次，
  // 即使事故發生在外段（不在當前起訖區間查詢結果 visibleTrains 內），
  // 只要誤點會導致本段車長下一班緩衝不足或趕不上，即主動列出預警。
  function scanExternalInboundRisks(opt) {
    var o = opt || {};
    var crew = o.crew;
    if (!crew || !crew.byStaff) return { all: [], external: [] };
    var delays = o.delays || {};
    var tdxByTrain = o.tdxByTrain || {};
    var threshold = o.threshold != null ? Number(o.threshold) : 10;
    var nowMin = o.nowMin != null ? Number(o.nowMin) : null;
    var visible = o.visibleTrains || {};
    var dayStartMs = o.dayStartMs != null ? Number(o.dayStartMs) : null;

    function toMinSeg(s) {
      var dep = s.dep != null ? Number(s.dep)
        : (s.startMs != null && dayStartMs != null ? Math.round((Number(s.startMs) - dayStartMs) / 60000) : null);
      var arr = s.arr != null ? Number(s.arr)
        : (s.endMs != null && dayStartMs != null ? Math.round((Number(s.endMs) - dayStartMs) / 60000) : null);
      return {
        title: s.title,
        station: s.station,
        toStation: s.toStation,
        dep: dep,
        arr: arr
      };
    }

    var effectiveDelays = {};
    Object.keys(tdxByTrain).forEach(function (no) {
      if (tdxByTrain[no] && tdxByTrain[no].delay > 0) effectiveDelays[no] = tdxByTrain[no].delay;
    });
    Object.keys(delays).forEach(function (no) {
      var v = Number(delays[no]) || 0;
      if (v > 0) effectiveDelays[no] = v;
      else if (delays[no] === 0) delete effectiveDelays[no];
    });

    var alerts = [];
    Object.keys(crew.byStaff).forEach(function (staffKey) {
      var list = crew.byStaff[staffKey] || [];
      for (var i = 0; i < list.length - 1; i++) {
        var seg = list[i];
        var nextRaw = list[i + 1];
        var no = normalizeTrainNo(seg.title);
        var d = Number(effectiveDelays[no]) || 0;
        if (d <= 0) continue;
        var segMin = toMinSeg(seg);
        var nextMin = toMinSeg(nextRaw);
        if (segMin.dep == null || segMin.arr == null || nextMin.dep == null || nextMin.arr == null) continue;
        if (nowMin != null && !isNaN(nowMin) && (segMin.arr + d) < nowMin) continue;

        var ch = buildChain({
          seg: segMin,
          trainNo: no,
          delay: d,
          delayOn: 'alighting',
          next: nextMin,
          delays: effectiveDelays,
          threshold: threshold
        });
        if (!ch.next || (ch.next.status !== 'missed' && ch.next.status !== 'short')) continue;
        var tdx = tdxByTrain[no] || null;
        alerts.push({
          trainNo: no,
          rawTitle: seg.title,
          isDeadhead: isDeadheadTrain(seg.title),
          delay: d,
          tdxDelay: tdx ? tdx.delay : null,
          tdxStation: tdx ? (tdx.stationName || '') : '',
          name: seg.name,
          group: seg.group,
          label: (crew.labels && crew.labels[staffKey]) || '',
          section: seg.station + '→' + seg.toStation,
          station: seg.station,
          toStation: seg.toStation,
          dep: segMin.dep,
          arr: segMin.arr,
          arrNew: ch.arrNew,
          nextSeg: ch.nextSeg,
          next: ch.next,
          nextTrainNo: normalizeTrainNo(nextRaw.title),
          nextIsDeadhead: isDeadheadTrain(nextRaw.title),
          buffer: ch.next.buffer,
          status: ch.next.status,
          inCurrentView: !!visible[no]
        });
      }
    });

    alerts.sort(function (a, b) {
      if (a.inCurrentView !== b.inCurrentView) return a.inCurrentView ? 1 : -1;
      var sa = chainSeverity(a), sb = chainSeverity(b);
      if (sa !== sb) return sa - sb;
      if (a.buffer !== b.buffer) return a.buffer - b.buffer;
      return a.dep - b.dep || String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });

    return {
      all: alerts,
      external: alerts.filter(function (x) { return !x.inCurrentView; })
    };
  }

  // ---------- Stage 2：#1 在途受困／待發可攔、待機人力池（排除日管／日內）與全天勤務時間軸 ----------
  // 嚴格排除內勤（日管／日內／舊稱副座／助理）與非車長群組（機班）
  var EXCLUDED_DISPATCH_GROUPS = { '日管': true, '日內': true, '副座': true, '助理': true, '機班': true };
  function isExcludedDispatchGroup(group) {
    var g = String(group || '').trim().toUpperCase();
    return !!EXCLUDED_DISPATCH_GROUPS[g];
  }
  // 班表名稱或班號含 待機／預備／待命 → 統一歸類並命名為「待機」
  function isStandbyLabel(text) {
    return /待機|預備|待命/.test(String(text || ''));
  }

  // 從 allSchedules 擷取當日自動「待機」人員（排除日管／日內）
  function extractAutoStandby(allSchedules) {
    var out = [];
    var seen = {};
    (allSchedules || []).forEach(function (row) {
      if (!row || !row.staff || !row.staff.name) return;
      var grp = String(row.staff.group || row.group || '').trim();
      if (isExcludedDispatchGroup(grp) || isExcludedDispatchGroup(row.group)) return;
      if (!isStandbyLabel(row.train) && !isStandbyLabel(row.number)) return;
      var key = grp + '\u0000' + row.staff.name;
      if (seen[key]) return;
      seen[key] = true;
      var sMin = (row.onMin != null && !isNaN(Number(row.onMin))) ? Number(row.onMin) : parseHM(row.on);
      var eMin = (row.offMin != null && !isNaN(Number(row.offMin))) ? Number(row.offMin) : parseHM(row.off);
      if (sMin != null && eMin != null && eMin <= sMin) eMin += 1440;
      out.push({
        id: 'auto:' + key,
        name: row.staff.name,
        group: grp,
        station: '',
        startMin: sMin,
        endMin: eMin,
        timeLabel: (sMin != null && eMin != null) ? (fmtMin(sMin) + '–' + fmtMin(eMin)) : '全天',
        shiftLabel: String(row.number || row.train || '待機').trim(),
        source: 'auto',
        roleLabel: '待機',
        note: ''
      });
    });
    out.sort(function (a, b) {
      return String(a.group).localeCompare(String(b.group)) ||
        String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });
    return out;
  }

  // 車站即時可用人力查詢：回傳 { standby: 待機人員（手動＋自動）, resting: 本站中場非值乘車長 }
  function findAvailableCrew(opt) {
    var o = opt || {};
    var targetStn = normStn(o.station || '');
    var atMin = (o.atMin != null && !isNaN(Number(o.atMin))) ? Number(o.atMin) : null;
    var dayStartMs = o.dayStartMs != null ? Number(o.dayStartMs) : null;

    function inWindow(sMin, eMin) {
      if (atMin == null) return true;
      if (sMin == null || eMin == null) return true;
      return atMin >= sMin && atMin <= eMin;
    }

    var standby = [];
    // 1. 手動輸入之待機人員（優先置頂）
    (o.manualStandby || []).forEach(function (m) {
      if (!m || !m.name) return;
      if (isExcludedDispatchGroup(m.group)) return;
      var stnNorm = normStn(m.station || '');
      if (targetStn && stnNorm && stnNorm !== targetStn) return;
      var sMin = m.startMin != null ? Number(m.startMin) : parseHM(m.start);
      var eMin = m.endMin != null ? Number(m.endMin) : parseHM(m.end);
      if (sMin != null && eMin != null && eMin <= sMin) eMin += 1440;
      if (!inWindow(sMin, eMin)) return;
      standby.push({
        id: m.id || ('manual:' + m.name),
        name: m.name,
        group: m.group || '',
        station: m.station || '',
        startMin: sMin,
        endMin: eMin,
        timeLabel: (sMin != null && eMin != null) ? (fmtMin(sMin) + '–' + fmtMin(eMin)) : '全天',
        shiftLabel: '手動待機',
        source: 'manual',
        roleLabel: '待機',
        note: m.note || ''
      });
    });

    // 2. 班表自動偵測之待機人員（避免與手動同姓名重複）
    var manualNames = {};
    standby.forEach(function (x) { manualNames[x.name] = true; });
    (o.autoStandby || []).forEach(function (a) {
      if (!a || !a.name || manualNames[a.name]) return;
      if (isExcludedDispatchGroup(a.group)) return;
      var stnNorm = normStn(a.station || '');
      if (targetStn && stnNorm && stnNorm !== targetStn) return;
      if (!inWindow(a.startMin, a.endMin)) return;
      standby.push(a);
    });

    // 3. 本站中場非值乘休息中車長（排除日管／日內）
    var resting = [];
    (o.rests || []).forEach(function (r) {
      if (!r || !r.name) return;
      if (isExcludedDispatchGroup(r.group)) return;
      var stnNorm = normStn(r.station || '');
      if (targetStn && stnNorm !== targetStn) return;
      var sMin = r.startMin != null ? Number(r.startMin)
        : (r.startMs != null && dayStartMs != null ? Math.round((Number(r.startMs) - dayStartMs) / 60000) : null);
      var eMin = r.endMin != null ? Number(r.endMin)
        : (r.endMs != null && dayStartMs != null ? Math.round((Number(r.endMs) - dayStartMs) / 60000) : null);
      if (sMin == null || eMin == null) return;
      if (atMin != null && !(atMin >= sMin && atMin < eMin)) return;
      var remainMin = atMin != null ? Math.max(0, eMin - atMin) : Math.max(0, eMin - sMin);
      resting.push({
        name: r.name,
        group: r.group || '',
        label: r.label || '',
        station: r.station || '',
        startMin: sMin,
        endMin: eMin,
        remainMin: remainMin,
        note: r.note || ''
      });
    });
    resting.sort(function (a, b) {
      return b.remainMin - a.remainMin || a.startMin - b.startMin ||
        String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });

    return { standby: standby, resting: resting };
  }

  // #1 乘務階段判定：'upcoming'（待發可攔）｜'onboard'（在途受困）｜'done'（已完成）｜null
  function classifyDutyPhase(opt) {
    if (!opt) return null;
    var dep = opt.dep != null ? Number(opt.dep) : null;
    var arr = opt.arr != null ? Number(opt.arr) : null;
    var nowMin = opt.nowMin != null ? Number(opt.nowMin) : null;
    var delay = Math.max(0, Number(opt.delay) || 0);
    if (dep == null || arr == null || nowMin == null || isNaN(dep) || isNaN(arr) || isNaN(nowMin)) return null;
    if (nowMin < dep) return 'upcoming';
    if (nowMin < arr + delay) return 'onboard';
    return 'done';
  }

  // 全天勤務時間軸分析（供「車長全天勤務抽屜」使用：含報到、全天多跳車次緩衝、處置滯留與隔日首班）
  function buildFullDayTimeline(opt) {
    var o = opt || {};
    var segs = (o.segments || []).slice();
    var delays = o.delays || {};
    var dispositions = o.dispositions || null;
    var trainsByNo = o.trainsByNo || null;
    var index = o.index || null;
    var manualLocks = o.manualLocks || null;
    var threshold = o.threshold != null ? Number(o.threshold) : 10;
    var dayStartMs = o.dayStartMs != null ? Number(o.dayStartMs) : null;

    function toMin(ms, fallbackMin) {
      if (fallbackMin != null && !isNaN(Number(fallbackMin))) return Number(fallbackMin);
      if (ms != null && dayStartMs != null) return Math.round((Number(ms) - dayStartMs) / 60000);
      return null;
    }

    var items = segs.map(function (s) {
      var sMin = toMin(s.startMs, s.dep != null ? s.dep : s.startMin);
      var eMin = toMin(s.endMs, s.arr != null ? s.arr : s.endMin);
      var isTrain = s.kind === 'train';
      var no = isTrain ? normalizeTrainNo(s.title) : '';
      var d = isTrain ? (Number(delays[no]) || 0) : 0;
      var ev = null;
      if (isTrain && dispositions && sMin != null && eMin != null && (dispositions[no] || findTurnbackSource(no, dispositions))) {
        ev = evaluateRiderDisposition({
          seg: { title: s.title, station: s.station, toStation: s.toStation, dep: sMin, arr: eMin },
          trainNo: no,
          train: trainsByNo && trainsByNo[no],
          delay: d,
          dispositions: dispositions,
          delays: delays,
          trainsByNo: trainsByNo,
          index: index,
          manualLocks: manualLocks
        });
      }
      var effD = ev ? ev.effectiveDelay : d;
      var arrNew = ev ? ev.effectiveArrNew : (eMin != null ? eMin + d : null);
      return {
        kind: s.kind || 'train',
        title: String(s.title || ''),
        trainNo: no,
        isDeadhead: isTrain && isDeadheadTrain(s.title),
        station: String(s.station || ''),
        toStation: String(s.toStation || ''),
        startMin: sMin,
        endMin: eMin,
        delay: effD,
        arrNew: arrNew,
        dispositionType: ev ? ev.dispositionType : 'delay',
        entityLabel: ev ? ev.entityLabel : '',
        exempted: !!(ev && ev.exempted),
        truncated: !!(ev && ev.truncated),
        actualStation: ev ? ev.actualStation : String(s.toStation || ''),
        operatedSection: ev ? ev.operatedSection : '',
        stranded: !!(ev && ev.stranded),
        turnbackHint: (ev && ev.turnbackHint) || '',
        evalResult: ev,
        note: String(s.note || ''),
        nextCheck: null
      };
    });

    var trainIndices = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'train') trainIndices.push(i);
    }
    for (var k = 0; k < trainIndices.length - 1; k++) {
      var cur = items[trainIndices[k]];
      var nxt = items[trainIndices[k + 1]];
      if (cur.startMin == null || cur.endMin == null || nxt.startMin == null || nxt.endMin == null) continue;
      var ch = buildChain({
        seg: { title: cur.title, station: cur.station, toStation: cur.toStation, dep: cur.startMin, arr: cur.endMin },
        trainNo: cur.trainNo,
        delay: cur.delay,
        delayOn: 'alighting',
        next: { title: nxt.title, station: nxt.station, toStation: nxt.toStation, dep: nxt.startMin, arr: nxt.endMin },
        delays: delays,
        threshold: threshold,
        evalResult: cur.evalResult || null,
        dispositions: dispositions,
        trainsByNo: trainsByNo,
        index: index,
        manualLocks: manualLocks
      });
      cur.nextCheck = ch.next;
    }

    var tomorrowFirst = null;
    var tmr = o.tomorrowSegments || [];
    for (var j = 0; j < tmr.length; j++) {
      if (tmr[j] && (tmr[j].kind === 'train' || tmr[j].kind === 'report')) {
        tomorrowFirst = {
          kind: tmr[j].kind,
          title: String(tmr[j].title || ''),
          station: String(tmr[j].station || ''),
          toStation: String(tmr[j].toStation || ''),
          start: String(tmr[j].start || ''),
          end: String(tmr[j].end || ''),
          startMin: toMin(tmr[j].startMs, tmr[j].dep != null ? tmr[j].dep : tmr[j].startMin),
          endMin: toMin(tmr[j].endMs, tmr[j].arr != null ? tmr[j].arr : tmr[j].endMin)
        };
        if (tmr[j].kind === 'train') break;
      }
    }

    return {
      items: items,
      trainCount: trainIndices.length,
      tomorrowFirst: tomorrowFirst
    };
  }

  // ---------- Stage 3：#2 ETR 階梯推演 ＋ 停駛／截短／折返 ＋ #3 南北分拆特開 ＋ 滯留站追蹤 ----------
  function stationPosForTrain(stationId, index, train) {
    if (!stationId || !index || !index.posById) return null;
    var rawPos = index.posById[stationId];
    if (rawPos == null) return null;
    var viaNorth = !hasSouthLinkOnly(train) && (hasNorthJunction(train) || isEast7Station(stationId));
    if (!viaNorth) return rawPos;
    return northUnwrapPos(stationId, function (x) { return index.posById[x]; });
  }

  // 推算列車在指定車站的到站(kind='arr')或開車(kind='dep')時間（分鐘數）；未停靠時自動線性內插
  function estimateStationTime(train, stationId, index, kind) {
    if (!train || !Array.isArray(train.stops) || train.stops.length < 2 || !stationId) return null;
    var stops = train.stops;
    for (var i = 0; i < stops.length; i++) {
      if (stops[i][0] === stationId) {
        return kind === 'dep' ? stops[i][2] : stops[i][1];
      }
    }
    if (!index || !index.posById || index.posById[stationId] == null) return null;
    var tLine = trainLineOf(train);
    var stLine = stationLine(stationId);
    if (tLine === 1 && stLine === 2) return null;
    if (tLine === 2 && stLine === 1) return null;
    var effPosOf = makeEffPos(index.posById, tLine === 1 ? 2 : (tLine === 2 ? 1 : 0));
    var stopPos = new Array(stops.length);
    for (var j = 0; j < stops.length; j++) {
      var p = effPosOf(stops[j][0]);
      if (p == null) return null;
      stopPos[j] = p;
    }
    var targetPos = effPosOf(stationId);
    if (targetPos == null) return null;
    return interpolateAt(stops, stopPos, targetPos, stationId, effPosOf);
  }

  // #2 ETR（預計搶通時間）與放行間隔階梯推演：
  // 依進入事故區間先後順序，逐班計算：最早可通過時間 ＝ max(原通過時間, ETR + 排隊序號 × 間隔)
  // 尊重 manualLocks（不覆蓋主管手動鎖定車次），並跳過已全停／折返／分拆事故側停駛之車次（不佔用放行序號）。
  function computeEtrDelays(opt) {
    var o = opt || {};
    var etrMin = Number(o.etrMin);
    if (isNaN(etrMin)) {
      return { etrMin: null, headwayMin: 8, perDirection: false, plan: [], appliedCount: 0, lockedSkippedCount: 0 };
    }
    var headway = Math.max(1, Math.min(60, Math.round(Number(o.headwayMin != null ? o.headwayMin : 8) || 8)));
    var perDirection = !!o.perDirection;
    var locks = o.manualLocks || {};
    var disps = o.dispositions || {};
    var list = (o.trains || []).map(function (t) {
      var no = normalizeTrainNo(t.no || (t.train && t.train.no));
      var enter = t.enter != null ? Number(t.enter) : (t.tv ? Number(t.tv.enter) : null);
      var south = t.south != null ? !!t.south : (t.tv ? !!t.tv.south : false);
      return { no: no, enter: enter, south: south };
    }).filter(function (t) {
      return t.no && t.enter != null && !isNaN(t.enter);
    });
    list.sort(function (a, b) {
      return a.enter - b.enter || String(a.no).localeCompare(String(b.no));
    });

    var qAll = 0, qSouth = 0, qNorth = 0;
    var appliedCount = 0, lockedSkippedCount = 0;
    var plan = [];

    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var disp = disps[item.no];
      if (disp && disp.type === 'cancel' && disp.scope !== 'partial') {
        plan.push({ no: item.no, enter: item.enter, south: item.south, earliestPass: item.enter, delay: 0, queueIdx: -1, locked: !!locks[item.no], applied: false, skippedReason: 'cancelled' });
        continue;
      }
      if (disp && disp.type === 'turnback') {
        plan.push({ no: item.no, enter: item.enter, south: item.south, earliestPass: item.enter, delay: 0, queueIdx: -1, locked: !!locks[item.no], applied: false, skippedReason: 'turnback' });
        continue;
      }
      if (disp && disp.type === 'split' && disp.otherSideAction === 'cancel') {
        plan.push({ no: item.no, enter: item.enter, south: item.south, earliestPass: item.enter, delay: 0, queueIdx: -1, locked: !!locks[item.no], applied: false, skippedReason: 'split_cancel' });
        continue;
      }
      var qIdx = perDirection ? (item.south ? qSouth : qNorth) : qAll;
      var slotTime = etrMin + qIdx * headway;
      var earliestPass = Math.max(item.enter, slotTime);
      var estDelay = Math.max(0, Math.round(earliestPass - item.enter));
      var locked = !!locks[item.no];
      var queued = item.enter < slotTime;
      if (queued) {
        if (perDirection) {
          if (item.south) qSouth++;
          else qNorth++;
        } else {
          qAll++;
        }
      }
      var applied = false;
      var skippedReason = '';
      if (locked) {
        lockedSkippedCount++;
        skippedReason = 'locked';
      } else if (estDelay > 0) {
        applied = true;
        appliedCount++;
      } else {
        skippedReason = 'after_etr';
      }
      plan.push({
        no: item.no,
        enter: item.enter,
        south: item.south,
        earliestPass: earliestPass,
        delay: estDelay,
        queueIdx: queued ? qIdx : -1,
        locked: locked,
        applied: applied,
        skippedReason: skippedReason
      });
    }
    return {
      etrMin: etrMin,
      headwayMin: headway,
      perDirection: perDirection,
      plan: plan,
      appliedCount: appliedCount,
      lockedSkippedCount: lockedSkippedCount
    };
  }

  // 反查是否有其他車次設定為「折返改開本車次」
  function findTurnbackSource(returnTrainNo, dispositions) {
    var target = normalizeTrainNo(returnTrainNo);
    if (!target || !dispositions) return null;
    var keys = Object.keys(dispositions);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var d = dispositions[k];
      if (d && d.type === 'turnback' && normalizeTrainNo(d.returnTrainNo) === target && k !== target) {
        return { fromTrainNo: k, disp: d };
      }
    }
    return null;
  }

  // 計算「原車截短折返作回頭車」的抵達／整備／發車時間與提示文字
  function computeTurnbackPlan(opt) {
    var o = opt || {};
    var disp = o.disp || {};
    var tbStn = String(disp.turnbackStation || '').trim();
    var prepMin = Math.max(0, Math.min(180, Math.round(Number(disp.prepMin != null ? disp.prepMin : 15) || 0)));
    var stnId = disp.turnbackStationId || (o.index && o.index.nameToId && o.index.nameToId[normStn(tbStn)]) || '';
    var fromDelay = Math.max(0, Number(o.fromDelay) || 0);
    var schedArr = (o.fromTrain && stnId) ? estimateStationTime(o.fromTrain, stnId, o.index, 'arr') : null;
    if (schedArr == null && o.fallbackArr != null && !isNaN(Number(o.fallbackArr))) {
      schedArr = Number(o.fallbackArr);
    }
    var arrAtTurnback = schedArr != null ? (schedArr + fromDelay) : null;
    var earliestReturnDep = arrAtTurnback != null ? (arrAtTurnback + prepMin) : null;
    var returnNo = normalizeTrainNo(disp.returnTrainNo || '');
    var schedReturnDep = (o.returnTrain && stnId) ? estimateStationTime(o.returnTrain, stnId, o.index, 'dep') : null;
    var estReturnDep = earliestReturnDep != null
      ? (schedReturnDep != null ? Math.max(schedReturnDep, earliestReturnDep) : earliestReturnDep)
      : schedReturnDep;
    var estReturnDelay = (earliestReturnDep != null && schedReturnDep != null)
      ? Math.max(0, earliestReturnDep - schedReturnDep)
      : 0;
    var hint = '';
    if (returnNo) {
      hint = '原車滯留車長可就地改開回頭車 ' + returnNo +
        (estReturnDep != null
          ? '（預估 ' + fmtMin(estReturnDep) + ' 由 ' + tbStn + ' 發車，整備 ' + prepMin + ' 分' +
            (estReturnDelay > 0 ? '，延誤 +' + estReturnDelay + ' 分' : '，可準點') + '）'
          : '（於 ' + tbStn + ' 折返，整備 ' + prepMin + ' 分）');
    } else if (tbStn) {
      hint = '原車於 ' + tbStn + ' 折返（整備 ' + prepMin + ' 分），原車車長滯留 ' + tbStn;
    }
    return {
      fromTrainNo: normalizeTrainNo(o.fromTrainNo || ''),
      returnTrainNo: returnNo,
      turnbackStation: tbStn,
      turnbackStationId: stnId,
      prepMin: prepMin,
      schedArr: schedArr,
      arrAtTurnback: arrAtTurnback,
      earliestReturnDep: earliestReturnDep,
      schedReturnDep: schedReturnDep,
      estReturnDep: estReturnDep,
      estReturnDelay: estReturnDelay,
      hint: hint
    };
  }

  // 輔助：推估乘務區段在中途截短／分拆站的定表抵達時間
  function estimateCutArr(seg, train, cutId, pUp, pDown, pCut, index) {
    var t = estimateStationTime(train, cutId, index, 'arr');
    if (t != null) return t;
    if (pUp != null && pDown != null && pCut != null && pDown !== pUp) {
      var ratio = Math.max(0, Math.min(1, (pCut - pUp) / (pDown - pUp)));
      return Math.round(seg.dep + ratio * (seg.arr - seg.dep));
    }
    return seg.arr;
  }

  // 統一評估單一車長乘務區段在當前處置（全停／區間截短／折返／南北分拆特開）下的實際營運、延誤與滯留站
  function evaluateRiderDisposition(opt) {
    var o = opt || {};
    var seg = o.seg || {};
    var no = normalizeTrainNo(o.trainNo || seg.title);
    var baseDelay = Math.max(0, Number(o.delay != null ? o.delay : (o.delays && o.delays[no])) || 0);
    var disps = o.dispositions || {};
    var disp = o.disposition || disps[no] || null;
    var index = o.index || null;
    var nameToId = (index && index.nameToId) || {};
    var train = o.train || (o.trainsByNo && o.trainsByNo[no]) || null;

    var base = {
      dispositionType: 'delay',
      entityLabel: '',
      exempted: false,
      truncated: false,
      effectiveDep: seg.dep,
      effectiveArr: seg.arr,
      effectiveDelay: baseDelay,
      effectiveArrNew: seg.arr + baseDelay,
      actualStation: seg.toStation,
      operatedSection: seg.station + '→' + seg.toStation,
      stranded: false,
      turnbackHint: '',
      turnbackPlan: null,
      note: ''
    };

    var tbSource = (!disp || disp.type === 'delay') ? (o.turnbackSource || findTurnbackSource(no, disps)) : null;

    // 1. 被他車折返連動改開的「回頭車」
    if ((!disp || disp.type === 'delay') && tbSource) {
      var fromNo = tbSource.fromTrainNo;
      var fromDisp = tbSource.disp;
      var fromTrain = o.fromTrain || (o.trainsByNo && o.trainsByNo[fromNo]) || null;
      var fromDelay = o.fromDelay != null ? Number(o.fromDelay) : (Number(o.delays && o.delays[fromNo]) || 0);
      var tbPlanRet = computeTurnbackPlan({
        fromTrainNo: fromNo,
        fromTrain: fromTrain,
        fromDelay: fromDelay,
        disp: fromDisp,
        returnTrain: train,
        index: index
      });
      var lockedRet = !!(o.manualLocks && o.manualLocks[no]);
      var retDelay = lockedRet ? baseDelay : (tbPlanRet.estReturnDelay != null ? tbPlanRet.estReturnDelay : baseDelay);
      var idUpR = nameToId[normStn(seg.station)];
      var idDownR = nameToId[normStn(seg.toStation)];
      var idCutR = tbPlanRet.turnbackStationId || nameToId[normStn(tbPlanRet.turnbackStation)];
      var pUpR = stationPosForTrain(idUpR, index, train);
      var pDownR = stationPosForTrain(idDownR, index, train);
      var pCutR = stationPosForTrain(idCutR, index, train);
      if (pUpR != null && pDownR != null && pCutR != null && pUpR !== pDownR) {
        var southR = pDownR > pUpR;
        var beforeCutR = southR ? (pUpR < pCutR) : (pUpR > pCutR);
        if (beforeCutR) {
          return {
            dispositionType: 'turnback_return',
            entityLabel: no + '(由' + fromNo + '折返)',
            exempted: true,
            truncated: false,
            effectiveDep: seg.dep,
            effectiveArr: seg.dep,
            effectiveDelay: 0,
            effectiveArrNew: seg.dep,
            actualStation: seg.station,
            operatedSection: '免值乘（改由' + tbPlanRet.turnbackStation + '折返始發）',
            stranded: normStn(seg.station) !== normStn(seg.toStation),
            turnbackHint: '',
            turnbackPlan: tbPlanRet,
            note: '原起站區間由 ' + fromNo + ' 於 ' + tbPlanRet.turnbackStation + ' 折返改開'
          };
        }
      }
      return {
        dispositionType: 'turnback_return',
        entityLabel: no + '(由' + fromNo + '折返)',
        exempted: false,
        truncated: false,
        effectiveDep: seg.dep,
        effectiveArr: seg.arr,
        effectiveDelay: retDelay,
        effectiveArrNew: seg.arr + retDelay,
        actualStation: seg.toStation,
        operatedSection: seg.station + '→' + seg.toStation,
        stranded: false,
        turnbackHint: '',
        turnbackPlan: tbPlanRet,
        note: '由 ' + fromNo + ' 於 ' + tbPlanRet.turnbackStation + ' 折返改開'
      };
    }

    if (!disp || !disp.type || disp.type === 'delay') return base;

    // 2. 全線停駛
    if (disp.type === 'cancel' && disp.scope !== 'partial') {
      return {
        dispositionType: 'cancel_full',
        entityLabel: no + '(全停)',
        exempted: true,
        truncated: false,
        effectiveDep: seg.dep,
        effectiveArr: seg.dep,
        effectiveDelay: 0,
        effectiveArrNew: seg.dep,
        actualStation: seg.station,
        operatedSection: '免值乘（全停）',
        stranded: normStn(seg.station) !== normStn(seg.toStation),
        turnbackHint: '',
        turnbackPlan: null,
        note: disp.note || '全線停駛'
      };
    }

    var idUp = nameToId[normStn(seg.station)];
    var idDown = nameToId[normStn(seg.toStation)];
    var pUp = stationPosForTrain(idUp, index, train);
    var pDown = stationPosForTrain(idDown, index, train);

    // 3. 區間截短（cancel partial）或 折返（turnback）
    if ((disp.type === 'cancel' && disp.scope === 'partial') || disp.type === 'turnback') {
      var isTb = disp.type === 'turnback';
      var cutName = String(isTb ? (disp.turnbackStation || '') : (disp.truncateStation || '')).trim();
      var cutId = (isTb ? disp.turnbackStationId : disp.truncateStationId) || nameToId[normStn(cutName)] || '';
      var keepSide = (!isTb && disp.keepSide === 'after') ? 'after' : 'before';
      var pCut = stationPosForTrain(cutId, index, train);
      var tbPlan = isTb ? computeTurnbackPlan({
        fromTrainNo: no,
        fromTrain: train,
        fromDelay: baseDelay,
        disp: disp,
        returnTrain: disp.returnTrainNo && o.trainsByNo ? o.trainsByNo[normalizeTrainNo(disp.returnTrainNo)] : null,
        index: index,
        fallbackArr: estimateCutArr(seg, train, cutId, pUp, pDown, pCut, index)
      }) : null;
      var dispType = isTb ? 'turnback' : 'cancel_partial';
      var entityTag = isTb
        ? (no + '(' + cutName + '折返' + (disp.returnTrainNo ? '→' + normalizeTrainNo(disp.returnTrainNo) : '') + ')')
        : (no + '(截短·' + cutName + ')');

      if (!cutName || pUp == null || pDown == null || pCut == null || pUp === pDown) {
        // 站序無法對應時保守視為截短於目標站（若有站名）
        if (cutName && keepSide === 'before' && normStn(seg.toStation) !== normStn(cutName)) {
          return {
            dispositionType: dispType,
            entityLabel: entityTag,
            exempted: false,
            truncated: true,
            effectiveDep: seg.dep,
            effectiveArr: seg.arr,
            effectiveDelay: baseDelay,
            effectiveArrNew: seg.arr + baseDelay,
            actualStation: cutName,
            operatedSection: seg.station + '→' + cutName + (isTb ? '（折返）' : '（截短）'),
            stranded: true,
            turnbackHint: tbPlan ? tbPlan.hint : '',
            turnbackPlan: tbPlan,
            note: disp.note || ''
          };
        }
        return base;
      }

      var goingSouth = pDown > pUp;
      if (keepSide === 'before') {
        var endsBeforeOrAt = goingSouth ? (pDown <= pCut) : (pDown >= pCut);
        var startsAtOrAfter = goingSouth ? (pUp >= pCut) : (pUp <= pCut);
        if (endsBeforeOrAt) {
          var atTurnback = isTb && normStn(seg.toStation) === normStn(cutName);
          return {
            dispositionType: dispType,
            entityLabel: entityTag,
            exempted: false,
            truncated: false,
            effectiveDep: seg.dep,
            effectiveArr: seg.arr,
            effectiveDelay: baseDelay,
            effectiveArrNew: seg.arr + baseDelay,
            actualStation: seg.toStation,
            operatedSection: seg.station + '→' + seg.toStation,
            stranded: false,
            turnbackHint: atTurnback && tbPlan ? tbPlan.hint : '',
            turnbackPlan: tbPlan,
            note: disp.note || ''
          };
        }
        if (startsAtOrAfter) {
          return {
            dispositionType: dispType,
            entityLabel: entityTag,
            exempted: true,
            truncated: false,
            effectiveDep: seg.dep,
            effectiveArr: seg.dep,
            effectiveDelay: 0,
            effectiveArrNew: seg.dep,
            actualStation: seg.station,
            operatedSection: '免值乘（' + cutName + (isTb ? '折返' : '後停駛') + '）',
            stranded: normStn(seg.station) !== normStn(seg.toStation),
            turnbackHint: '',
            turnbackPlan: tbPlan,
            note: disp.note || ''
          };
        }
        // 中途被截短於 cutName
        var cutArr = estimateCutArr(seg, train, cutId, pUp, pDown, pCut, index);
        return {
          dispositionType: dispType,
          entityLabel: entityTag,
          exempted: false,
          truncated: true,
          effectiveDep: seg.dep,
          effectiveArr: cutArr,
          effectiveDelay: baseDelay,
          effectiveArrNew: cutArr + baseDelay,
          actualStation: cutName,
          operatedSection: seg.station + '→' + cutName + (isTb ? '（折返）' : '（截短）'),
          stranded: normStn(cutName) !== normStn(seg.toStation),
          turnbackHint: tbPlan ? tbPlan.hint : '',
          turnbackPlan: tbPlan,
          note: disp.note || ''
        };
      } else {
        // keepSide === 'after'（改由 cutName 始發，之前停駛）
        var startsAfterOrAt = goingSouth ? (pUp >= pCut) : (pUp <= pCut);
        if (startsAfterOrAt) {
          return {
            dispositionType: dispType,
            entityLabel: entityTag,
            exempted: false,
            truncated: false,
            effectiveDep: seg.dep,
            effectiveArr: seg.arr,
            effectiveDelay: baseDelay,
            effectiveArrNew: seg.arr + baseDelay,
            actualStation: seg.toStation,
            operatedSection: seg.station + '→' + seg.toStation,
            stranded: false,
            turnbackHint: '',
            turnbackPlan: null,
            note: disp.note || ''
          };
        }
        return {
          dispositionType: dispType,
          entityLabel: entityTag,
          exempted: true,
          truncated: false,
          effectiveDep: seg.dep,
          effectiveArr: seg.dep,
          effectiveDelay: 0,
          effectiveArrNew: seg.dep,
          actualStation: seg.station,
          operatedSection: '免值乘（改由' + cutName + '始發）',
          stranded: normStn(seg.station) !== normStn(seg.toStation),
          turnbackHint: '',
          turnbackPlan: null,
          note: disp.note || ''
        };
      }
    }

    // 4. #3 同車次南北分拆特開（split）
    if (disp.type === 'split') {
      var splitName = String(disp.splitStation || '').trim();
      var splitId = disp.splitStationId || nameToId[normStn(splitName)] || '';
      var pSplit = stationPosForTrain(splitId, index, train);
      var specialSide = disp.specialSide === 'south' ? 'south' : 'north';
      var specialDelay = Math.max(0, Number(disp.specialDelay != null ? disp.specialDelay : 0) || 0);
      var otherAction = disp.otherSideAction === 'cancel' ? 'cancel' : 'delay';
      var otherDelay = disp.otherSideDelay != null ? Math.max(0, Number(disp.otherSideDelay) || 0) : baseDelay;
      var specialLabel = specialSide === 'north' ? '北段特開' : '南段特開';
      var otherLabel = specialSide === 'north' ? '南段' : '北段';

      if (!splitName || pUp == null || pDown == null || pSplit == null) {
        return base;
      }
      var inNorth = pUp <= pSplit && pDown <= pSplit;
      var inSouth = pUp >= pSplit && pDown >= pSplit;
      var isSpecial = (specialSide === 'north' && inNorth) || (specialSide === 'south' && inSouth);
      var isOther = (specialSide === 'north' && inSouth) || (specialSide === 'south' && inNorth);

      if (isSpecial) {
        return {
          dispositionType: 'split_special',
          entityLabel: no + '(' + specialLabel + ')',
          exempted: false,
          truncated: false,
          effectiveDep: seg.dep,
          effectiveArr: seg.arr,
          effectiveDelay: specialDelay,
          effectiveArrNew: seg.arr + specialDelay,
          actualStation: seg.toStation,
          operatedSection: seg.station + '→' + seg.toStation,
          stranded: false,
          turnbackHint: '',
          turnbackPlan: null,
          note: disp.note || (specialLabel + '準點 +' + specialDelay)
        };
      }
      if (isOther) {
        if (otherAction === 'cancel') {
          return {
            dispositionType: 'split_other',
            entityLabel: no + '(' + otherLabel + '停駛)',
            exempted: true,
            truncated: false,
            effectiveDep: seg.dep,
            effectiveArr: seg.dep,
            effectiveDelay: 0,
            effectiveArrNew: seg.dep,
            actualStation: seg.station,
            operatedSection: '免值乘（' + otherLabel + '停駛）',
            stranded: normStn(seg.station) !== normStn(seg.toStation),
            turnbackHint: '',
            turnbackPlan: null,
            note: disp.note || (otherLabel + '停駛')
          };
        }
        return {
          dispositionType: 'split_other',
          entityLabel: no + '(' + otherLabel + ')',
          exempted: false,
          truncated: false,
          effectiveDep: seg.dep,
          effectiveArr: seg.arr,
          effectiveDelay: otherDelay,
          effectiveArrNew: seg.arr + otherDelay,
          actualStation: seg.toStation,
          operatedSection: seg.station + '→' + seg.toStation,
          stranded: false,
          turnbackHint: '',
          turnbackPlan: null,
          note: disp.note || (otherLabel + '延誤')
        };
      }
      // 跨過分拆站的乘務區段：依上車站屬於哪側決定截斷點於 splitName
      var startsOnSpecial = (specialSide === 'north' && pUp < pSplit) || (specialSide === 'south' && pUp > pSplit);
      var splitArr = estimateCutArr(seg, train, splitId, pUp, pDown, pSplit, index);
      if (startsOnSpecial) {
        return {
          dispositionType: 'split_special',
          entityLabel: no + '(' + specialLabel + ')',
          exempted: false,
          truncated: true,
          effectiveDep: seg.dep,
          effectiveArr: splitArr,
          effectiveDelay: specialDelay,
          effectiveArrNew: splitArr + specialDelay,
          actualStation: splitName,
          operatedSection: seg.station + '→' + splitName + '（分拆止）',
          stranded: normStn(splitName) !== normStn(seg.toStation),
          turnbackHint: '',
          turnbackPlan: null,
          note: disp.note || (specialLabel + '至' + splitName + '止')
        };
      }
      if (otherAction === 'cancel') {
        return {
          dispositionType: 'split_other',
          entityLabel: no + '(' + otherLabel + '停駛)',
          exempted: true,
          truncated: false,
          effectiveDep: seg.dep,
          effectiveArr: seg.dep,
          effectiveDelay: 0,
          effectiveArrNew: seg.dep,
          actualStation: seg.station,
          operatedSection: '免值乘（' + otherLabel + '停駛）',
          stranded: normStn(seg.station) !== normStn(seg.toStation),
          turnbackHint: '',
          turnbackPlan: null,
          note: disp.note || (otherLabel + '停駛')
        };
      }
      return {
        dispositionType: 'split_other',
        entityLabel: no + '(' + otherLabel + ')',
        exempted: false,
        truncated: true,
        effectiveDep: seg.dep,
        effectiveArr: splitArr,
        effectiveDelay: otherDelay,
        effectiveArrNew: splitArr + otherDelay,
        actualStation: splitName,
        operatedSection: seg.station + '→' + splitName + '（分拆止）',
        stranded: normStn(splitName) !== normStn(seg.toStation),
        turnbackHint: '',
        turnbackPlan: null,
        note: disp.note || (otherLabel + '至' + splitName + '止')
      };
    }

    return base;
  }

  // 簡短處置標籤（表格徽章與 LINE 通報共用）
  function summarizeDisposition(disp) {
    if (!disp || !disp.type || disp.type === 'delay') return '';
    if (disp.type === 'cancel') {
      if (disp.scope === 'partial' && disp.truncateStation) {
        return disp.keepSide === 'after'
          ? ('改由' + disp.truncateStation + '始發')
          : ('截短·' + disp.truncateStation + '止');
      }
      return '全停';
    }
    if (disp.type === 'turnback') {
      var ret = normalizeTrainNo(disp.returnTrainNo || '');
      return '折返·' + (disp.turnbackStation || '') + (ret ? '→' + ret : '');
    }
    if (disp.type === 'split') {
      var sideTxt = disp.specialSide === 'south' ? '南段特開' : '北段特開';
      var othTxt = disp.otherSideAction === 'cancel' ? '/事故側停駛' : '';
      return '分拆·' + (disp.splitStation || '') + sideTxt + othTxt;
    }
    return '';
  }

  // ---------- Stage 4：車長調度工作台 ＋ 雙帳連動守恆總帳 ＋ 可調派人力優先排序 ＋ LINE 派令 ----------
  function makeStaffKey(group, name) {
    return String(group || '').trim() + '||' + String(name || '').trim();
  }
  function makeSegId(group, name, trainNo, depMin, station) {
    return makeStaffKey(group, name) + '||' + normalizeTrainNo(trainNo) + '||' +
      String(Math.round(Number(depMin) || 0)) + '||' + normStn(station || '');
  }

  // 當日應派值乘守恆總帳（雙帳連動核心演算法）
  // opt = {
  //   crew, delays, dispositions, dispatchActions, trainsByNo, index, manualLocks,
  //   threshold, dayStartMs, scopeTrains?: { [no]: true }, manualStandby?: [], autoStandby?: []
  // }
  // 回傳 {
  //   ledgerA: [...],        // 帳 A 🚨 車次漏派帳（實際開行、非便乘、不符三條件任一）
  //   ledgerB: [...],        // 帳 B 🟡 車長滯留／斷鏈帳（受處置／改派後多跳後續班表異常或滯留）
  //   strandedPool: [...],   // 可供優先度 ① 調派之同站折返／停駛滯留車長
  //   segmentsById: {...},   // 全部乘務區段明細（含最新指派狀態）
  //   staffTimelines: {...}, // 每位受影響車長重算後之全天後續乘務狀態
  //   touchedStaff: {...},   // 班表曾因調度異動之車長 key 集合
  //   summary: { leakCount, strandedCount, resolvedActionCount }
  // }
  function computeDispatchLedger(opt) {
    var o = opt || {};
    var crew = o.crew || {};
    var byStaff = crew.byStaff || {};
    var delays = o.delays || {};
    var disps = o.dispositions || {};
    var actions = Array.isArray(o.dispatchActions) ? o.dispatchActions : [];
    var trainsByNo = o.trainsByNo || {};
    var index = o.index || null;
    var locks = o.manualLocks || {};
    var threshold = o.threshold != null ? Number(o.threshold) : 10;
    var dayStartMs = o.dayStartMs != null ? Number(o.dayStartMs) : null;
    var scopeTrains = o.scopeTrains || null;

    function toMin(ms, fallbackMin) {
      if (fallbackMin != null && !isNaN(Number(fallbackMin))) return Number(fallbackMin);
      if (ms != null && dayStartMs != null) return Math.round((Number(ms) - dayStartMs) / 60000);
      return null;
    }

    // 待機人員初始站對照表（若手動指定待機站，跨站派班可檢核人車異地）
    var standbyHomeStation = {};
    var standbyInfoByKey = {};
    (o.manualStandby || []).forEach(function (m) {
      if (!m || !m.name || isExcludedDispatchGroup(m.group)) return;
      var k = makeStaffKey(m.group || '', m.name);
      if (m.station) standbyHomeStation[k] = m.station;
      standbyInfoByKey[k] = { name: m.name, group: m.group || '', station: m.station || '', source: 'standby' };
    });
    (o.autoStandby || []).forEach(function (a) {
      if (!a || !a.name || isExcludedDispatchGroup(a.group)) return;
      var k = makeStaffKey(a.group || '', a.name);
      if (a.station && !standbyHomeStation[k]) standbyHomeStation[k] = a.station;
      if (!standbyInfoByKey[k]) standbyInfoByKey[k] = { name: a.name, group: a.group || '', station: a.station || '', source: 'standby' };
    });

    // 1. 建立當日所有（非排除群組）乘務區段母體並套用 Stage 3 處置評估
    var allSegs = [];
    var segmentsById = {};
    var staffMeta = {};
    var activeScopeTrains = {};
    Object.keys(delays).forEach(function (no) { if (Number(delays[no]) > 0) activeScopeTrains[no] = true; });
    Object.keys(disps).forEach(function (no) {
      var d = disps[no];
      if (d && d.type && d.type !== 'delay') {
        activeScopeTrains[no] = true;
        if (d.type === 'turnback' && d.returnTrainNo) activeScopeTrains[normalizeTrainNo(d.returnTrainNo)] = true;
      }
    });
    if (scopeTrains) {
      Object.keys(scopeTrains).forEach(function (no) { if (scopeTrains[no]) activeScopeTrains[no] = true; });
    }

    var touchedStaff = {};
    var activeStaff = {};

    Object.keys(byStaff).forEach(function (rawKey) {
      var list = byStaff[rawKey] || [];
      for (var i = 0; i < list.length; i++) {
        var s = list[i];
        if (!s || isExcludedDispatchGroup(s.group)) continue;
        var sk = makeStaffKey(s.group, s.name);
        if (!staffMeta[sk]) {
          staffMeta[sk] = {
            staffKey: sk,
            name: s.name,
            group: s.group || '',
            label: (crew.labels && crew.labels[rawKey]) || ''
          };
        }
        var dep = toMin(s.startMs, s.dep);
        var arr = toMin(s.endMs, s.arr);
        if (dep == null || arr == null) continue;
        var no = normalizeTrainNo(s.title);
        var baseDelay = Number(delays[no]) || 0;
        var train = trainsByNo[no] || null;
        var segMin = { title: s.title, station: s.station, toStation: s.toStation, dep: dep, arr: arr };
        var ev = evaluateRiderDisposition({
          seg: segMin,
          trainNo: no,
          train: train,
          delay: baseDelay,
          dispositions: disps,
          delays: delays,
          trainsByNo: trainsByNo,
          index: index,
          manualLocks: locks
        });
        var segId = makeSegId(s.group, s.name, no, dep, s.station);
        // 避免同一車長同時間同車次極端重複 key
        if (segmentsById[segId]) segId = segId + '#' + i;
        var rec = {
          segId: segId,
          trainNo: no,
          rawTitle: s.title,
          isDeadhead: isDeadheadTrain(s.title),
          origStaffKey: sk,
          origName: s.name,
          origGroup: s.group || '',
          assignedStaffKey: ev.exempted ? '' : sk,
          assignedName: ev.exempted ? '' : s.name,
          assignedGroup: ev.exempted ? '' : (s.group || ''),
          fromStation: s.station,
          origToStation: s.toStation,
          toStation: ev.actualStation,
          dep: ev.effectiveDep,
          arr: ev.effectiveArr,
          delay: ev.effectiveDelay,
          depNew: ev.effectiveDep + ev.effectiveDelay,
          arrNew: ev.effectiveArrNew,
          operates: !ev.exempted,
          exempted: !!ev.exempted,
          truncated: !!ev.truncated,
          dispositionType: ev.dispositionType,
          entityLabel: ev.entityLabel || '',
          operatedSection: ev.operatedSection || (s.station + '→' + s.toStation),
          turnbackHint: ev.turnbackHint || '',
          turnbackPlan: ev.turnbackPlan || null,
          isTurnbackReanchor: false,
          evalResult: ev,
          actionIds: []
        };
        allSegs.push(rec);
        segmentsById[segId] = rec;
        if (activeScopeTrains[no]) activeStaff[sk] = true;
      }
    });

    // 1b. 折返改開回頭車之「折返重錨實際開行段」合成
    // 例：301 截短於員林折返改開 102；若 102 原定車長從嘉義上車（嘉義→彰化跨過員林）而被免值乘，
    // 則 102 實際仍須由「員林→彰化」開行，須納入帳 A 守恆檢查（預設缺車長待派，可一鍵指派 301 滯留車長！）
    Object.keys(disps).forEach(function (fromNo) {
      var d = disps[fromNo];
      if (!d || d.type !== 'turnback' || !d.turnbackStation || !d.returnTrainNo) return;
      var retNo = normalizeTrainNo(d.returnTrainNo);
      if (!retNo || retNo === fromNo) return;
      var tbStn = String(d.turnbackStation).trim();
      var tbId = d.turnbackStationId || (index && index.nameToId && index.nameToId[normStn(tbStn)]) || '';
      var fromTrain = trainsByNo[fromNo] || null;
      var retTrain = trainsByNo[retNo] || null;
      var tbPlan = computeTurnbackPlan({
        fromTrainNo: fromNo,
        fromTrain: fromTrain,
        fromDelay: Number(delays[fromNo]) || 0,
        disp: d,
        returnTrain: retTrain,
        index: index
      });
      // 檢查 retNo 是否有「原起站在折返站前、迄站在折返站後」而被免值乘的非便乘段
      var retSegs = allSegs.filter(function (x) { return x.trainNo === retNo && !x.isDeadhead; });
      var hasBoardAtTb = retSegs.some(function (x) { return x.operates && normStn(x.fromStation) === normStn(tbStn); });
      if (hasBoardAtTb) return;
      var crossed = retSegs.filter(function (x) {
        if (!x.exempted) return false;
        if (!index || !tbId) return normStn(x.origToStation) !== normStn(tbStn);
        var idUp = index.nameToId[normStn(x.fromStation)];
        var idDown = index.nameToId[normStn(x.origToStation)];
        var pUp = stationPosForTrain(idUp, index, retTrain);
        var pDown = stationPosForTrain(idDown, index, retTrain);
        var pCut = stationPosForTrain(tbId, index, retTrain);
        if (pUp == null || pDown == null || pCut == null || pUp === pDown) return normStn(x.origToStation) !== normStn(tbStn);
        return (pDown > pUp) ? (pUp < pCut && pDown > pCut) : (pUp > pCut && pDown < pCut);
      });
      if (crossed.length) {
        crossed.forEach(function (cSeg) {
          var rId = 'tb||' + fromNo + '||' + retNo + '||' + normStn(tbStn) + '||' + normStn(cSeg.origToStation);
          if (segmentsById[rId]) return;
          var rDep = tbPlan.schedReturnDep != null ? tbPlan.schedReturnDep : (tbPlan.earliestReturnDep != null ? tbPlan.earliestReturnDep : cSeg.dep);
          var rDelay = locks[retNo] ? (Number(delays[retNo]) || 0) : (tbPlan.estReturnDelay || 0);
          var rDepNew = tbPlan.estReturnDep != null ? tbPlan.estReturnDep : (rDep + rDelay);
          var rRec = {
            segId: rId,
            trainNo: retNo,
            rawTitle: retNo,
            isDeadhead: false,
            origStaffKey: cSeg.origStaffKey,
            origName: cSeg.origName,
            origGroup: cSeg.origGroup,
            assignedStaffKey: '',   // 原車長滯留於嘉義，員林始發段初始缺車長 → 進帳 A
            assignedName: '',
            assignedGroup: '',
            fromStation: tbStn,
            origToStation: cSeg.origToStation,
            toStation: cSeg.origToStation,
            dep: rDep,
            arr: cSeg.arr,
            delay: rDelay,
            depNew: rDepNew,
            arrNew: cSeg.arr + rDelay,
            operates: true,
            exempted: false,
            truncated: false,
            dispositionType: 'turnback_return',
            entityLabel: retNo + '(由' + fromNo + '於' + tbStn + '折返始發)',
            operatedSection: tbStn + '→' + cSeg.origToStation + '（折返重錨）',
            turnbackHint: tbPlan.hint,
            turnbackPlan: tbPlan,
            isTurnbackReanchor: true,
            turnbackFromTrainNo: fromNo,
            turnbackStation: tbStn,
            evalResult: null,
            actionIds: []
          };
          allSegs.push(rRec);
          segmentsById[rId] = rRec;
          activeScopeTrains[retNo] = true;
        });
      }
    });

    // 2. 依序套用主管調度動作（cover / turnback_assign / swap_tail）
    function ensureStaffMeta(sk, name, group) {
      if (!sk) return;
      if (!staffMeta[sk]) {
        staffMeta[sk] = { staffKey: sk, name: name || '', group: group || '', label: '' };
      }
    }

    actions.forEach(function (act) {
      if (!act || !act.type) return;
      if (act.type === 'cover' || act.type === 'turnback_assign') {
        var seg = segmentsById[act.targetSegId];
        if (!seg || !seg.operates) return;
        if (isExcludedDispatchGroup(act.assigneeGroup)) return;
        var prevKey = seg.assignedStaffKey || seg.origStaffKey;
        if (prevKey) {
          touchedStaff[prevKey] = true;
          activeStaff[prevKey] = true;
        }
        var newKey = act.assigneeKey || makeStaffKey(act.assigneeGroup, act.assigneeName);
        ensureStaffMeta(newKey, act.assigneeName, act.assigneeGroup);
        seg.assignedStaffKey = newKey;
        seg.assignedName = act.assigneeName || staffMeta[newKey].name;
        seg.assignedGroup = act.assigneeGroup != null ? act.assigneeGroup : staffMeta[newKey].group;
        seg.actionIds.push(act.id);
        touchedStaff[newKey] = true;
        activeStaff[newKey] = true;
      } else if (act.type === 'swap_tail') {
        var keyA = act.staffAKey;
        var keyB = act.staffBKey;
        var pivot = Number(act.pivotMin);
        if (!keyA || !keyB || keyA === keyB || isNaN(pivot)) return;
        if (isExcludedDispatchGroup(act.staffAGroup) || isExcludedDispatchGroup(act.staffBGroup)) return;
        ensureStaffMeta(keyA, act.staffAName, act.staffAGroup);
        ensureStaffMeta(keyB, act.staffBName, act.staffBGroup);
        touchedStaff[keyA] = true;
        touchedStaff[keyB] = true;
        activeStaff[keyA] = true;
        activeStaff[keyB] = true;
        allSegs.forEach(function (seg) {
          if (!seg.operates) return;
          if (seg.dep < pivot && seg.segId !== act.targetSegId) return;
          if (seg.assignedStaffKey === keyA) {
            seg.assignedStaffKey = keyB;
            seg.assignedName = staffMeta[keyB].name;
            seg.assignedGroup = staffMeta[keyB].group;
            seg.actionIds.push(act.id);
          } else if (seg.assignedStaffKey === keyB) {
            seg.assignedStaffKey = keyA;
            seg.assignedName = staffMeta[keyA].name;
            seg.assignedGroup = staffMeta[keyA].group;
            seg.actionIds.push(act.id);
          }
        });
      }
    });

    // 3. 逐人多跳順向重算（第 1、2、3…末班）建立帳 B 與各段狀態
    var assignedByStaff = {};
    var origByStaff = {};
    allSegs.forEach(function (seg) {
      if (seg.origStaffKey) (origByStaff[seg.origStaffKey] = origByStaff[seg.origStaffKey] || []).push(seg);
      if (seg.operates && seg.assignedStaffKey) {
        (assignedByStaff[seg.assignedStaffKey] = assignedByStaff[seg.assignedStaffKey] || []).push(seg);
      }
    });

    var staffTimelines = {};
    var segCheckById = {};
    var ledgerB = [];
    var strandedPool = [];

    var allStaffKeys = {};
    Object.keys(staffMeta).forEach(function (k) { allStaffKeys[k] = true; });
    Object.keys(assignedByStaff).forEach(function (k) { allStaffKeys[k] = true; });

    Object.keys(allStaffKeys).forEach(function (sk) {
      var meta = staffMeta[sk] || { staffKey: sk, name: '', group: '', label: '' };
      if (isExcludedDispatchGroup(meta.group)) return;
      var assigned = (assignedByStaff[sk] || []).slice().sort(function (a, b) {
        return a.dep - b.dep || a.arr - b.arr || String(a.segId).localeCompare(String(b.segId));
      });
      var origs = (origByStaff[sk] || []).slice().sort(function (a, b) {
        return a.dep - b.dep || a.arr - b.arr;
      });

      // 判斷此車長是否進入「主動追蹤範圍」（受延誤／處置／調度影響）
      var hadDispOrAction = !!touchedStaff[sk] || origs.some(function (x) {
        return x.exempted || x.truncated || x.dispositionType !== 'delay' || x.delay > 0 || x.actionIds.length > 0;
      }) || assigned.some(function (x) {
        return x.dispositionType !== 'delay' || x.delay > 0 || x.actionIds.length > 0;
      });

      // 追蹤此車長物理位置：若有早於首個實際開行段的「免值乘」原段，車長停留在該免值乘段的起站（例如 301 全停留彰化）
      var curStation = standbyHomeStation[sk] || null;
      var curAvailMin = -Infinity;
      var prevSeg = null;
      var prevDisrupted = false;

      // 檢查是否有在首個開行段之前的免值乘段（使車長停在起站）
      var firstOpDep = assigned.length ? assigned[0].dep : Infinity;
      var earlyExempt = null;
      for (var ei = 0; ei < origs.length; ei++) {
        if (origs[ei].exempted && origs[ei].dep <= firstOpDep) {
          earlyExempt = origs[ei];
          break;
        }
      }
      if (earlyExempt && !curStation) {
        curStation = earlyExempt.fromStation;
        curAvailMin = earlyExempt.dep;
        prevDisrupted = true;
      }

      var hops = [];
      var brokenCount = 0;
      var strandedInfo = null;

      for (var i = 0; i < assigned.length; i++) {
        var seg = assigned[i];
        var isReassignedHere = seg.actionIds.length > 0 || seg.origStaffKey !== sk;
        var hasPriorState = curStation != null;
        var locMismatch = false;
        var timeMissed = false;
        var buffer = null;
        var reason = '';

        // 檢核站別銜接（條件 2）
        if (hasPriorState && normStn(curStation) !== normStn(seg.fromStation)) {
          // 只有當異地係由處置／調度造成，或指派了異站待機人員時才計為人車異地；
          // 排除原本無處置無調度的既有班表跨站（difstation）與隔日跨夜（dep >= 1440）
          var isScheduledDifstation = !prevDisrupted && !isReassignedHere && prevSeg &&
            prevSeg.origStaffKey === sk && seg.origStaffKey === sk &&
            normStn(prevSeg.origToStation) !== normStn(seg.fromStation);
          if (!isScheduledDifstation && (seg.dep < 1440 || isReassignedHere)) {
            locMismatch = true;
            reason = '人車異地（車長在 ' + curStation + '，本班於 ' + seg.fromStation + ' 發車）';
          }
        }
        // 檢核時間銜接（條件 3：抵達須早於開車，buffer >= 0；同車次續開除外）
        var isSameContinue = prevSeg && prevSeg.trainNo === seg.trainNo && !prevSeg.truncated && !isReassignedHere;
        if (curAvailMin > -Infinity && !isSameContinue && (seg.dep < 1440 || isReassignedHere)) {
          buffer = seg.depNew - curAvailMin;
          if (buffer < 0) {
            timeMissed = true;
            if (!reason) reason = '趕不上（晚 ' + Math.abs(buffer) + ' 分）';
          }
        }

        var okSeg = !locMismatch && !timeMissed;
        var status = locMismatch ? 'locmismatch' : (timeMissed ? 'missed' : (buffer != null && buffer < threshold ? 'short' : 'ok'));
        if (!okSeg) brokenCount++;

        var chk = {
          segId: seg.segId,
          ok: okSeg,
          status: status,
          locMismatch: locMismatch,
          timeMissed: timeMissed,
          buffer: buffer,
          prevStation: curStation,
          prevAvailMin: curAvailMin > -Infinity ? curAvailMin : null,
          reason: reason
        };
        segCheckById[seg.segId] = chk;
        hops.push({ seg: seg, check: chk });

        // 推進車長物理位置：
        // 若此段無法值乘（人車異地），車長仍停在 curStation（不會瞬間移動到 seg.toStation！）
        if (!locMismatch) {
          curStation = seg.toStation;
          curAvailMin = seg.arrNew;
          prevSeg = seg;
          prevDisrupted = seg.truncated || seg.dispositionType === 'turnback' || isReassignedHere;
        }
      }

      // 判定車長是否處於「折返／停駛滯留」且可納入右側人力池優先度 ①
      // 情況 A：車長執行了截短／折返段（例 301 至員林折返），且在員林停留
      var tbSeg = assigned.find(function (x) { return x.dispositionType === 'turnback' || x.truncated; });
      var exemptSeg = origs.find(function (x) { return x.exempted; });
      if (tbSeg) {
        var tbPrep = (tbSeg.turnbackPlan && tbSeg.turnbackPlan.prepMin) ? tbSeg.turnbackPlan.prepMin : 0;
        var availAtTb = tbSeg.arrNew + tbPrep;
        // 檢查該員在折返站之後是否已經接了合法回頭車（已消化則不算空閒滯留）
        var alreadyReassignedAtTb = hops.some(function (h) {
          return h.seg !== tbSeg && h.check.ok && h.seg.depNew >= tbSeg.arrNew &&
            normStn(h.seg.fromStation) === normStn(tbSeg.toStation);
        });
        if (!alreadyReassignedAtTb) {
          strandedInfo = {
            staffKey: sk,
            name: meta.name,
            group: meta.group,
            label: meta.label,
            station: tbSeg.toStation,
            availMin: availAtTb,
            arrMin: tbSeg.arrNew,
            kind: tbSeg.dispositionType === 'turnback' ? 'turnback' : 'truncated',
            fromTrainNo: tbSeg.trainNo,
            returnTrainNo: (tbSeg.turnbackPlan && tbSeg.turnbackPlan.returnTrainNo) || '',
            reason: tbSeg.dispositionType === 'turnback'
              ? (tbSeg.trainNo + ' 於 ' + tbSeg.toStation + ' 折返滯留')
              : (tbSeg.trainNo + ' 截短滯留於 ' + tbSeg.toStation)
          };
          strandedPool.push(strandedInfo);
        }
      } else if (exemptSeg) {
        // 全停／前段停駛：車長留在原發車站（若無重疊已開行段則可供同站調度）
        var stayStn = curStation || exemptSeg.fromStation;
        var stayMin = curAvailMin > -Infinity ? curAvailMin : exemptSeg.dep;
        strandedInfo = {
          staffKey: sk,
          name: meta.name,
          group: meta.group,
          label: meta.label,
          station: stayStn,
          availMin: stayMin,
          arrMin: stayMin,
          kind: 'cancelled',
          fromTrainNo: exemptSeg.trainNo,
          returnTrainNo: '',
          reason: exemptSeg.trainNo + ' 免值乘，滯留於 ' + stayStn
        };
        strandedPool.push(strandedInfo);
      }

      if (hadDispOrAction || brokenCount > 0 || strandedInfo) {
        staffTimelines[sk] = {
          staffKey: sk,
          name: meta.name,
          group: meta.group,
          label: meta.label,
          hops: hops,
          curStation: curStation,
          curAvailMin: curAvailMin > -Infinity ? curAvailMin : null,
          brokenCount: brokenCount,
          strandedInfo: strandedInfo
        };
      }

      // 帳 B：凡有斷鏈／人車異地，或處於未消化之折返／停駛滯留且有受影響者，列入帳 B
      if (brokenCount > 0 || (strandedInfo && (brokenCount > 0 || strandedInfo.kind === 'turnback' || strandedInfo.kind === 'truncated' || strandedInfo.kind === 'cancelled'))) {
        // 若該車長所有後續段皆已正常歸隊（brokenCount === 0）且是全停後同站歸隊（assigned.length > 0 且最後一切正常），不列入異常滯留
        var rejoinedOk = brokenCount === 0 && assigned.length > 0 && strandedInfo && strandedInfo.kind === 'cancelled';
        if (!rejoinedOk) {
          ledgerB.push({
            staffKey: sk,
            name: meta.name,
            group: meta.group,
            label: meta.label,
            station: strandedInfo ? strandedInfo.station : (curStation || ''),
            availMin: strandedInfo ? strandedInfo.availMin : (curAvailMin > -Infinity ? curAvailMin : null),
            brokenCount: brokenCount,
            kind: brokenCount > 0 ? 'broken' : (strandedInfo ? strandedInfo.kind : 'stranded'),
            reason: brokenCount > 0
              ? ('後續有 ' + brokenCount + ' 趟乘務斷鏈／趕不上' + (strandedInfo ? '（滯留 ' + strandedInfo.station + '）' : ''))
              : (strandedInfo ? strandedInfo.reason : '滯留待派'),
            hops: hops
          });
        }
      }
    });

    // 4. 彙整帳 A（🚨 車次漏派帳）：遍歷所有實際開行、非便乘、在追蹤範圍內之乘務區段，檢核三條件
    var ledgerA = [];
    allSegs.forEach(function (seg) {
      if (!seg.operates || seg.isDeadhead) return;
      var inScope = !!activeScopeTrains[seg.trainNo] ||
        !!activeStaff[seg.origStaffKey] ||
        (seg.assignedStaffKey && !!activeStaff[seg.assignedStaffKey]) ||
        seg.isTurnbackReanchor ||
        seg.actionIds.length > 0;
      if (!inScope) return;

      var leakReason = '';
      var leakType = '';
      var buffer = null;
      var prevStation = '';

      // 條件 1：必須有指派車長
      if (!seg.assignedStaffKey) {
        leakType = 'unassigned';
        leakReason = seg.isTurnbackReanchor
          ? ('折返重錨段缺車長（由 ' + seg.turnbackFromTrainNo + ' 於 ' + seg.turnbackStation + ' 折返始發）')
          : '缺車長（未指派）';
      } else {
        var chk = segCheckById[seg.segId];
        if (chk && !chk.ok) {
          if (chk.locMismatch) {
            leakType = 'locmismatch';
            leakReason = chk.reason;
            prevStation = chk.prevStation || '';
          } else if (chk.timeMissed) {
            leakType = 'missed';
            leakReason = chk.reason;
            buffer = chk.buffer;
          }
        }
      }

      if (leakType) {
        ledgerA.push({
          segId: seg.segId,
          trainNo: seg.trainNo,
          entityLabel: seg.entityLabel || seg.trainNo,
          fromStation: seg.fromStation,
          toStation: seg.toStation,
          section: seg.fromStation + '→' + seg.toStation,
          dep: seg.dep,
          arr: seg.arr,
          depNew: seg.depNew,
          arrNew: seg.arrNew,
          delay: seg.delay,
          origStaffKey: seg.origStaffKey,
          origName: seg.origName,
          origGroup: seg.origGroup,
          assignedStaffKey: seg.assignedStaffKey,
          assignedName: seg.assignedName,
          assignedGroup: seg.assignedGroup,
          leakType: leakType,
          reason: leakReason,
          buffer: buffer,
          prevStation: prevStation,
          isTurnbackReanchor: !!seg.isTurnbackReanchor,
          turnbackFromTrainNo: seg.turnbackFromTrainNo || '',
          turnbackStation: seg.turnbackStation || ''
        });
      }
    });

    ledgerA.sort(function (a, b) {
      var rank = function (t) { return t === 'unassigned' ? 0 : (t === 'locmismatch' ? 1 : 2); };
      return rank(a.leakType) - rank(b.leakType) || a.depNew - b.depNew || String(a.trainNo).localeCompare(String(b.trainNo));
    });
    ledgerB.sort(function (a, b) {
      return b.brokenCount - a.brokenCount || String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });

    return {
      ledgerA: ledgerA,
      ledgerB: ledgerB,
      strandedPool: strandedPool,
      segmentsById: segmentsById,
      staffTimelines: staffTimelines,
      touchedStaff: touchedStaff,
      summary: {
        leakCount: ledgerA.length,
        strandedCount: ledgerB.length,
        resolvedActionCount: actions.length
      }
    };
  }

  // Stage 4：可調派人力池排序（1. 同站折返／停駛滯留車長 → 2. 同站待機人員 → 3. 同站班中空檔 rest 人員）
  // 嚴格排除 日管／日內／副座／助理／機班，並排除已在目標時段重疊值乘之車長。
  function rankDispatchCandidates(opt) {
    var o = opt || {};
    var gap = o.gap || {};
    var targetStn = normStn(gap.fromStation || o.station || '');
    var depMin = gap.depNew != null ? Number(gap.depNew) : (gap.dep != null ? Number(gap.dep) : null);
    var arrMin = gap.arrNew != null ? Number(gap.arrNew) : (gap.arr != null ? Number(gap.arr) : null);
    var ledger = o.ledger || {};
    var staffTimelines = ledger.staffTimelines || {};
    var seen = {};
    var out = [];

    function isBusyDuring(sk) {
      var tl = staffTimelines[sk];
      if (!tl || !tl.hops || depMin == null || arrMin == null) return false;
      for (var i = 0; i < tl.hops.length; i++) {
        var h = tl.hops[i];
        if (!h.seg || !h.seg.operates || !h.check || !h.check.ok) continue;
        if (h.seg.segId === gap.segId) continue;
        if (h.seg.depNew < arrMin && h.seg.arrNew > depMin) return true;
      }
      return false;
    }

    // 優先度 1：同站折返／停駛滯留車長（折返配對原車長置頂）
    (ledger.strandedPool || []).forEach(function (st) {
      if (!st || !st.name || isExcludedDispatchGroup(st.group)) return;
      if (targetStn && normStn(st.station) !== targetStn) return;
      if (depMin != null && st.availMin != null && st.availMin > depMin) return;
      if (isBusyDuring(st.staffKey)) return;
      if (seen[st.staffKey]) return;
      seen[st.staffKey] = true;
      var isExactPair = !!(gap.isTurnbackReanchor && st.fromTrainNo === gap.turnbackFromTrainNo);
      out.push({
        staffKey: st.staffKey,
        name: st.name,
        group: st.group || '',
        station: st.station,
        priority: 1,
        subRank: isExactPair ? 0 : (st.kind === 'turnback' ? 1 : 2),
        category: 'stranded',
        badge: isExactPair ? '① 原車折返（最佳）' : (st.kind === 'turnback' ? '① 折返滯留' : '① 滯留待派'),
        detail: st.reason + (st.availMin != null ? '（' + fmtMin(st.availMin) + ' 起可用）' : ''),
        isExactTurnbackPair: isExactPair,
        fromTrainNo: st.fromTrainNo || '',
        actionType: isExactPair ? 'turnback_assign' : 'cover'
      });
    });

    // 優先度 2 & 3：同站待機人員 ＋ 同站班中空檔 rest 人員（複用 Stage 2 findAvailableCrew）
    var avail = findAvailableCrew({
      station: gap.fromStation || o.station || '',
      atMin: depMin,
      rests: o.rests || [],
      autoStandby: o.autoStandby || [],
      manualStandby: o.manualStandby || [],
      dayStartMs: o.dayStartMs
    });

    avail.standby.forEach(function (sb) {
      if (!sb || !sb.name || isExcludedDispatchGroup(sb.group)) return;
      var sk = makeStaffKey(sb.group || '', sb.name);
      if (seen[sk] || isBusyDuring(sk)) return;
      seen[sk] = true;
      var sameStn = !!(targetStn && sb.station && normStn(sb.station) === targetStn);
      out.push({
        staffKey: sk,
        name: sb.name,
        group: sb.group || '',
        station: sb.station || (gap.fromStation || ''),
        priority: 2,
        subRank: sameStn ? 0 : 1,
        category: 'standby',
        badge: sameStn ? '② 同站待機' : '② 全段待機',
        detail: '待機 ' + (sb.timeLabel || '全天') + (sb.note ? ' · ' + sb.note : ''),
        isExactTurnbackPair: false,
        actionType: 'cover'
      });
    });

    avail.resting.forEach(function (r) {
      if (!r || !r.name || isExcludedDispatchGroup(r.group)) return;
      var sk = makeStaffKey(r.group || '', r.name);
      if (seen[sk] || isBusyDuring(sk)) return;
      seen[sk] = true;
      out.push({
        staffKey: sk,
        name: r.name,
        group: r.group || '',
        station: r.station || '',
        priority: 3,
        subRank: -r.remainMin,
        category: 'resting',
        badge: '③ 中場空檔',
        detail: '空檔 ' + fmtMin(r.startMin) + '–' + fmtMin(r.endMin) + '（餘 ' + r.remainMin + ' 分）',
        isExactTurnbackPair: false,
        actionType: 'cover'
      });
    });

    out.sort(function (a, b) {
      return a.priority - b.priority || a.subRank - b.subRank ||
        String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });
    return out;
  }

  // Stage 4：產出 LINE 群組調度派令純文字（含列車處置、代打／互換／折返明細、未補齊警示與待通知名單）
  function formatDispatchOrder(opt) {
    var o = opt || {};
    var dateStr = String(o.date || '').replace(/-/g, '/');
    var weekday = o.weekday ? '（' + o.weekday + '）' : '';
    var lines = [];
    lines.push('【車長調度派令】' + dateStr + weekday);

    var disps = o.dispositions || {};
    var dispKeys = Object.keys(disps).filter(function (k) {
      return disps[k] && disps[k].type && disps[k].type !== 'delay';
    }).sort();
    if (dispKeys.length) {
      lines.push('');
      lines.push('📋 列車處置：');
      dispKeys.forEach(function (no) {
        var d = disps[no];
        lines.push('・' + no + ' 次：' + summarizeDisposition(d) + (d.note ? '（' + d.note + '）' : ''));
      });
    }

    var actions = Array.isArray(o.dispatchActions) ? o.dispatchActions : [];
    if (actions.length) {
      lines.push('');
      lines.push('👤 車長調度明細（共 ' + actions.length + ' 筆）：');
      actions.forEach(function (a, idx) {
        var num = (idx + 1) + '. ';
        if (a.type === 'turnback_assign') {
          lines.push(num + '【折返改開】' + a.assigneeName + (a.assigneeGroup ? '（' + a.assigneeGroup + '）' : '') +
            ' 原車於 ' + a.turnbackStation + ' 折返改開 ' + a.returnTrainNo + ' 次（' + a.targetSection + ' ' + fmtMin(a.targetDep) + '開）' +
            (a.origName ? '｜原 ' + a.origName + ' 免值乘' : ''));
        } else if (a.type === 'swap_tail') {
          lines.push(num + '【後續互換】' + a.staffAName + (a.staffAGroup ? '（' + a.staffAGroup + '）' : '') +
            ' ↔ ' + a.staffBName + (a.staffBGroup ? '（' + a.staffBGroup + '）' : '') +
            ' 自 ' + fmtMin(a.pivotMin) + ' 起互換後續乘務區段');
        } else {
          lines.push(num + '【代打指派】' + a.targetTrainNo + ' 次（' + a.targetSection + ' ' + fmtMin(a.targetDep) + '開）改派 ' +
            a.assigneeName + (a.assigneeGroup ? '（' + a.assigneeGroup + '）' : '') + ' 值乘' +
            (a.origName ? '（代 ' + a.origName + '）' : ''));
        }
      });
    } else if (!dispKeys.length) {
      lines.push('');
      lines.push('目前尚未建立處置或調度明細。');
    }

    var leaks = (o.ledger && o.ledger.ledgerA) || [];
    if (leaks.length) {
      lines.push('');
      lines.push('⚠️ 尚有未補派缺口（' + leaks.length + ' 趟，請持續追蹤）：');
      leaks.forEach(function (g) {
        lines.push('・' + g.trainNo + ' 次 ' + g.section + '（' + fmtMin(g.depNew) + '開）— ' + g.reason);
      });
    }

    if (Array.isArray(o.unnotifiedCrew) && o.unnotifiedCrew.length) {
      lines.push('');
      lines.push('📣 待聯繫異動車長：' + o.unnotifiedCrew.join('、'));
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
    hasNorthJunction: hasNorthJunction,
    northUnwrapPos: northUnwrapPos,
    segmentSouth: segmentSouth,
    interpolateAt: interpolateAt,
    passInfo: passInfo,
    traverseSection: traverseSection,
    classifyRider: classifyRider,
    bufferCheck: bufferCheck,
    buildChain: buildChain,
    chainSeverity: chainSeverity,
    formatDispatchReport: formatDispatchReport,
    parseTdxLiveBoard: parseTdxLiveBoard,
    mergeTdxDelays: mergeTdxDelays,
    scanExternalInboundRisks: scanExternalInboundRisks,
    isExcludedDispatchGroup: isExcludedDispatchGroup,
    isStandbyLabel: isStandbyLabel,
    extractAutoStandby: extractAutoStandby,
    findAvailableCrew: findAvailableCrew,
    classifyDutyPhase: classifyDutyPhase,
    buildFullDayTimeline: buildFullDayTimeline,
    estimateStationTime: estimateStationTime,
    computeEtrDelays: computeEtrDelays,
    findTurnbackSource: findTurnbackSource,
    computeTurnbackPlan: computeTurnbackPlan,
    evaluateRiderDisposition: evaluateRiderDisposition,
    summarizeDisposition: summarizeDisposition,
    makeStaffKey: makeStaffKey,
    makeSegId: makeSegId,
    computeDispatchLedger: computeDispatchLedger,
    rankDispatchCandidates: rankDispatchCandidates,
    formatDispatchOrder: formatDispatchOrder
  };
});
