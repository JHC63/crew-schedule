# 將 docs/ 靜態前端（index/styles/config/app）展開成可在瀏覽器直接預覽的單一 HTML
# 後端使用 test/mocks.js + test/data.js + Code.gs + LiffApi.gs 模擬 GAS 環境，fetch 攔截後直接呼叫 apiCall
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

function Read-Utf8([string]$path) {
  return [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
}

$app = Read-Utf8 (Join-Path $root 'docs/index.html')
$styles = Read-Utf8 (Join-Path $root 'docs/styles.css')
$config = Read-Utf8 (Join-Path $root 'docs/config.js')
$appJs = Read-Utf8 (Join-Path $root 'docs/app.js')
$mocks = Read-Utf8 (Join-Path $PSScriptRoot 'mocks.js')
$data = Read-Utf8 (Join-Path $PSScriptRoot 'data.js')
$code = Read-Utf8 (Join-Path $root 'Code.gs')
$api = Read-Utf8 (Join-Path $root 'LiffApi.gs')

$preview = @'
<script>
  // ---- 預覽用：關閉動畫、收集錯誤、攔截 fetch 直接呼叫後端 apiCall ----
  (function () {
    var style = document.createElement('style');
    style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
    document.head.appendChild(style);
  })();
  window.__ERRORS__ = [];
  window.addEventListener('error', function (e) {
    window.__ERRORS__.push(String(e.message) + ' @ ' + e.filename + ':' + e.lineno);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var msg = 'rejection: ' + String((e.reason && e.reason.message) || e.reason);
    window.__ERRORS__.push(msg);
    var stack = String((e.reason && e.reason.stack) || '').split('\n').slice(0, 4).join(' | ');
    document.title = 'ERRORS: ' + msg + ' @ ' + stack;
  });
  try { localStorage.setItem('crew-schedule:name', '\u5c0f\u6797'); } catch (e) {}
  window.__API_CALLS__ = [];
  window.fetch = function (url, options) {
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        try {
          var req = JSON.parse(options.body);
          window.__API_CALLS__.push(req.action);
          var res = apiCall(req.action, req.payload || {});
          resolve({
            ok: true,
            status: 200,
            text: function () { return Promise.resolve(JSON.stringify(res)); },
            json: function () { return Promise.resolve(res); }
          });
        } catch (e) { reject(e); }
      }, 120);
    });
  };
  window.addEventListener('load', function () {
    setTimeout(function () {
      var hash = String(location.hash || '').replace(/^#/, '');
      if (!hash) return;
      if (hash === 'name') {
        var btn = document.getElementById('nameBtn');
        if (btn) btn.click();
        return;
      }
      if (hash.indexOf('quick-') === 0) {
        var quick = document.querySelector('[data-quick="' + hash.slice(6) + '"]');
        if (quick) quick.click();
        return;
      }
      var tab = document.querySelector('.tab[data-nav="' + hash + '"]');
      if (tab) tab.click();
      if (hash === 'search') {
        setTimeout(function () {
          var form = document.getElementById('searchForm');
          if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }, 400);
      }
      if (hash === 'trains') {
        setTimeout(function () {
          var input = document.querySelector('[data-field="trainQ"]');
          if (input) {
            input.value = '3178';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, 500);
      }
    }, 1400);

    setTimeout(function () {
      var shell = document.querySelector('.app-shell');
      var diag = 'vw=' + window.innerWidth + ' dpr=' + window.devicePixelRatio +
        ' shell=' + (shell ? shell.getBoundingClientRect().width : '-') +
        ' body=' + document.body.clientWidth;
      document.body.setAttribute('data-diag', diag);
      if (!window.__ERRORS__ || !window.__ERRORS__.length) return;
      document.title = 'ERRORS: ' + window.__ERRORS__.join(' | ');
      var box = document.createElement('div');
      box.id = 'preview-errors';
      box.textContent = window.__ERRORS__.join(' | ');
      box.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:9999;' +
        'background:#b00020;color:#fff;font:12px/1.4 monospace;padding:6px 8px';
      document.body.appendChild(box);
    }, 3200);
  });
</script>
<script>
  // ---- 預覽用：互動自我測試（開啟 #test） ----
  window.addEventListener('load', function () {
    if (String(location.hash || '').replace(/^#/, '') !== 'test') return;

    var lines = [];
    var fails = 0;
    function ok(cond, label) {
      if (cond) lines.push('PASS  ' + label);
      else { fails++; lines.push('FAIL  ' + label); }
    }
    function wait(ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }
    function q(sel) { return document.querySelector(sel); }
    function qa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
    function submit() {
      var form = q('#searchForm');
      if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }

    (async function () {
      await wait(2000);
      ok(!!q('.hero'), '首頁英雄卡');
      ok(qa('.week-row').length === 7, '首頁 7 天列表（' + qa('.week-row').length + '）');
      ok(!q('.week-row.is-today'), '7 天列表從明天開始（不含今天）');
      ok(!!q('.tl-now'), '今日行程顯示現在時間線');

      var weekBtn = q('.week-row');
      weekBtn.click();
      await wait(120);
      ok(weekBtn.getAttribute('aria-expanded') === 'true', '7 天列表展開');
      weekBtn.click();
      await wait(120);
      ok(weekBtn.getAttribute('aria-expanded') === 'false', '7 天列表收合');

      // 當月班表
      ok(!!q('#monthSection .month-card'), '首頁當月班表');
      ok(qa('#monthSection .month-day:not(.is-blank)').length === 30, '當月日曆 30 天（' + qa('#monthSection .month-day:not(.is-blank)').length + '）');
      ok(qa('#monthSection .month-day.is-work').length > 0, '當月日曆有上班日');
      q('[data-action="month-prev"]').click();
      await wait(800);
      ok(q('#monthSection .month-nav-main strong').textContent.indexOf('10 月') >= 0, '當月班表切上個月');
      q('[data-action="month-current"]').click();
      await wait(800);
      ok(q('#monthSection .month-nav-main strong').textContent.indexOf('11 月') >= 0, '當月班表切回本月');

      // 所有班表
      ok(!!q('#allSchedSection .all-card'), '首頁所有班表');
      ok(qa('#allSchedSection .all-row').length === 14, '所有班表列出 14 列（' + qa('#allSchedSection .all-row').length + '）');
      var allText = q('#allSchedSection').textContent;
      ok(allText.indexOf('小林') >= 0 && allText.indexOf('李美華') >= 0 && allText.indexOf('陳大明') >= 0, '所有班表對到當日車長');
      ok(qa('#allSchedSection .sort-chip').length === 4, '所有班表四種排序');
      q('[data-action="sort-all"][data-sort="on"]').click();
      await wait(200);
      ok(q('[data-action="sort-all"][data-sort="on"]').classList.contains('active'), '上班時間排序啟用');
      q('[data-action="sort-all"][data-sort="number"]').click();
      await wait(200);

      // 點所有班表列 → 車長當日詳情
      var koRow = qa('#allSchedSection .all-row').filter(function (r) { return r.textContent.indexOf('小林') >= 0; })[0];
      ok(!!koRow, '所有班表有小林的列');
      koRow.click();
      await wait(900);
      ok(q('.detail-title') && q('.detail-title').textContent === '小林', '所有班表開啟車長當日詳情');
      ok(!!q('.detail-view .hero'), '詳情使用我的班表介面（英雄卡）');
      q('[data-action="close-detail"]').click();
      await wait(700);
      ok(!q('.detail-view') && !!q('.hero'), '關閉詳情回首頁');

      // 月曆點日期 → 詳情
      var dayBtn = q('#monthSection .month-day[data-date="2026-11-19"]');
      dayBtn.click();
      await wait(900);
      ok(q('.detail-title') && q('.detail-title').textContent === '小林', '月曆點日期開啟當日詳情');
      q('[data-action="close-detail"]').click();
      await wait(700);

      var quick = q('[data-quick="live"]');
      ok(!!quick, '快速查詢按鈕');
      ok(q('[data-quick="who"]').textContent.indexOf('非值乘') >= 0, '快速查詢顯示非值乘');
      ok(getComputedStyle(q('.quick-grid')).gridTemplateColumns.split(' ').length === 3, '快速查詢三格同一列');
      quick.click();
      await wait(800);
      ok(!!q('.tab[data-nav="search"].active'), '快速查詢切到查詢頁');
      ok(!!q('.results-head'), '快速查詢有結果');
      ok(qa('[data-action="search-tab"]').length === 2, '查詢頁只剩兩個頁籤');
      ok(!!q('[data-field="station"]'), '狀態表單含車站欄位');
      ok(qa('[data-action="set-days"]').length === 0, '狀態頁沒有多日選項');

      q('[data-action="search-tab"][data-tab="status"]').click();
      await wait(150);
      q('[data-action="set-keyword"][data-keyword="放假"]').click();
      await wait(150);
      submit();
      await wait(700);
      ok(!!q('.results-head'), '放假查詢有結果');

      q('[data-action="set-search-date"][data-date="2026-11-19"]').click();
      await wait(250);
      ok(q('[data-field="date"]').value === '2026-11-19', '查詢日期快捷');
      q('[data-action="set-search-date"][data-date="2026-11-18"]').click();
      await wait(250);

      q('[data-action="search-tab"][data-tab="status"]').click();
      await wait(150);
      q('[data-action="set-keyword"][data-keyword="中場"]').click();
      await wait(150);
      ok(q('[data-action="set-keyword"].active').textContent === '非值乘', '狀態頁籤顯示非值乘');
      var stationInput = q('[data-field="station"]');
      stationInput.value = '嘉義';
      stationInput.dispatchEvent(new Event('input', { bubbles: true }));
      submit();
      await wait(700);
      ok(!!q('.results-head'), '狀態＋車站查詢有結果');
      ok(q('.results-meta').textContent.indexOf('嘉義') >= 0, '查詢結果標示車站');

      q('[data-action="search-tab"][data-tab="lookup"]').click();
      await wait(150);
      ok(q('#searchForm .btn-primary').textContent.indexOf('查詢班表') >= 0, '查詢按鈕為查詢班表');
      var lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '小林';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      submit();
      await wait(700);
      ok(qa('#searchResults .staff-head .staff-name').length > 0, '姓名查班表命中');

      lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '小林 李美華';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(120);
      ok(q('#lookupHint').textContent.indexOf('2 位車長') >= 0, '多人輸入提示');
      submit();
      await wait(700);
      ok(qa('#searchResults .vcol').length === 2, '多人查詢預設圖表');
      q('#searchResults [data-action="set-search-view"][data-view="list"]').click();
      await wait(200);
      ok(qa('#searchResults .staff-head').length === 2, '多人班表命中（切清單）');

      lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '小林 3178';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(120);
      ok(q('#lookupHint').classList.contains('is-error'), '混合姓名車次提示錯誤');

      lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '小林';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      q('[data-action="set-days"][data-days="3"]').click();
      await wait(200);
      ok(q('[data-action="set-days"][data-days="3"]').classList.contains('active'), '多日選項啟用');
      submit();
      await wait(700);
      ok(qa('#searchResults .result-date').length === 3, '多日班表三天');
      ok(q('.results-meta').textContent.indexOf('3 天') >= 0, '多日標題顯示天數');
      q('[data-action="set-days"][data-days="1"]').click();
      await wait(200);

      lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '3178';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      submit();
      await wait(700);
      ok(qa('.matched-row').length > 0, '車次反查命中');

      lookupInput = q('[data-field="lookup"]');
      lookupInput.value = '3178 3257';
      lookupInput.dispatchEvent(new Event('input', { bubbles: true }));
      submit();
      await wait(700);
      ok(qa('#searchResults .chain-leg').length === 2, '多車次反查命中（接力鏈）');
      q('#searchResults [data-action="set-train-view"][data-view="list"]').click();
      await wait(200);
      ok(qa('.matched-row').length >= 2, '多車次反查命中（切清單）');

      q('.tab[data-nav="trains"]').click();
      await wait(800);
      ok(qa('#trainList .train-row').length > 0, '全部車次列表');
      ok(!!q('#trainList .now-line'), '車次頁顯示現在時間線');
      var stationOpts = qa('[data-field="trainFrom"] option').map(function (o) { return o.value; }).filter(Boolean);
      ok(stationOpts[0] === '七堵' && stationOpts.indexOf('嘉義') < stationOpts.indexOf('潮州'), '車站依站序排列');

      q('[data-field="trainFrom"]').value = '嘉義';
      q('[data-field="trainFrom"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('[data-field="trainTo"]').value = '后里';
      q('[data-field="trainTo"]').dispatchEvent(new Event('change', { bubbles: true }));
      q('[data-field="trainDirection"]').value = '順向';
      q('[data-field="trainDirection"]').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      ok(qa('#trainList .train-row').length === 1, '起迄站＋方向篩選');
      ok(q('#trainList').textContent.indexOf('3178') >= 0, '方向篩選命中 3178');

      ['trainFrom', 'trainTo'].forEach(function (field) {
        var select = q('[data-field="' + field + '"]');
        select.value = '';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      q('[data-field="trainDirection"]').value = '逆向';
      q('[data-field="trainDirection"]').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      var reverseText = q('#trainList').textContent;
      ok(reverseText.indexOf('3257') >= 0 && reverseText.indexOf('3178') < 0, '末碼奇數列為逆向');

      q('[data-field="trainDirection"]').value = '順向';
      q('[data-field="trainDirection"]').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      var forwardText = q('#trainList').textContent;
      ok(forwardText.indexOf('2274便') >= 0 && forwardText.indexOf('3257') < 0, '便字後綴不影響方向判斷');

      ['trainFrom', 'trainTo', 'trainDirection'].forEach(function (field) {
        var select = q('[data-field="' + field + '"]');
        select.value = '';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await wait(200);
      ok(qa('#trainList .train-row').length > 1, '清除車次篩選');

      var before = q('[data-field="trainDate"]').value;
      q('[data-action="train-next"]').click();
      await wait(800);
      ok(q('[data-field="trainDate"]').value !== before, '車次頁換日');

      var dirSelect = q('[data-field="trainDirection"]');
      dirSelect.value = '逆向';
      dirSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);
      ok(q('#trainList').textContent.indexOf('270A') >= 0, '270A 依站序判斷為逆向');
      dirSelect.value = '';
      dirSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(200);

      q('[data-action="train-today"]').click();
      await wait(800);
      ok(q('[data-field="trainDate"]').value === '2026-11-18', '車次頁回到今天');

      var search = q('[data-field="trainQ"]');
      search.value = '3178';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(150);
      ok(qa('#trainList .train-row').length === 1, '車次關鍵字篩選');
      q('[data-action="retry-trains"]').click();
      await wait(800);
      ok(qa('#trainList .train-row').length === 1, '車次重新整理');

      // 車次列 → 車長當日詳情
      var trainRowBtn = q('#trainList .train-row');
      ok(trainRowBtn && trainRowBtn.getAttribute('data-action') === 'open-staff-day', '車次列可點擊');
      trainRowBtn.click();
      await wait(900);
      ok(!!q('.detail-view'), '車次列開啟車長當日詳情');
      q('[data-action="close-detail"]').click();
      await wait(700);
      ok(qa('#trainList .train-row').length > 0, '關閉詳情回到車次頁');

      q('.tab[data-nav="home"]').click();
      await wait(600);
      ok(!q('[data-quick="station"]'), '車站休息快捷已移除');
      ok(qa('.quick-btn').length === 3, '快速查詢剩三格');

      q('#nameBtn').click();
      await wait(250);
      ok(!!q('#nameSearch'), '姓名面板開啟');
      var nameSearch = q('#nameSearch');
      nameSearch.value = '李';
      nameSearch.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(150);
      ok(qa('#nameList .staff-row').length === 1, '姓名搜尋篩選');
      q('#nameList .staff-row').click();
      await wait(900);
      ok(q('#nameBtn .chip-text').textContent === '李美華', '選擇姓名');

      q('.tab[data-nav="home"]').click();
      await wait(900);
      ok(!!q('.hero'), '回首頁顯示班表');

      q('#nameBtn').click();
      await wait(200);
      q('[data-action="clear-name"]').click();
      await wait(200);
      ok(q('#nameBtn .chip-text').textContent === '設定姓名', '清除姓名');
      ok(!!q('.hero.is-empty'), '清除後顯示設定引導');

      // ===== 查詢結果圖表（2 筆以上，垂直時間軸） =====
      q('.tab[data-nav="search"]').click();
      await wait(600);
      async function runLookup(text) {
        var input = q('[data-field="lookup"]');
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        submit();
        await wait(700);
      }
      // 横向溢出檢查（500×900 視窗）
      function noOverflow(label) {
        var de = document.documentElement;
        ok(de.scrollWidth <= de.clientWidth + 1, label + '（無横向溢出 ' + de.scrollWidth + '/' + de.clientWidth + '）');
      }
      // 垂直刻度間距檢查（相鄰刻度 ≥ 45px，避免文字擠在一起）
      function tickGapOk() {
        var tops = qa('#searchResults .vgutter-tick').map(function (el) {
          return parseFloat(el.style.top);
        }).sort(function (a, b) { return a - b; });
        var minGap = 9999;
        for (var gi = 1; gi < tops.length; gi++) {
          minGap = Math.min(minGap, tops[gi] - tops[gi - 1]);
        }
        return tops.length >= 2 ? minGap : 9999;
      }

      // 1. 單筆查詢：維持清單、沒有圖表切換
      await runLookup('小林');
      ok(qa('#searchResults .staff-head').length > 0, '單筆姓名查詢仍為清單');
      ok(!q('#searchResults .search-view-toggle'), '單筆查詢沒有圖表切換');

      // 2. 多人查詢：預設圖表（垂直：每人一欄）
      await runLookup('小林 李美華 陳大明');
      ok(!!q('#searchResults .search-view-toggle'), '多人查詢顯示圖表切換');
      ok(qa('#searchResults .vcol').length === 3, '姓名圖表每人一欄（' + qa('#searchResults .vcol').length + '）');
      ok(qa('#searchResults .vcol-head').length === 3, '姓名圖表欄頭三人');
      ok(qa('#searchResults .vcol.is-leave').length === 1, '放假整欄淡藍保留');
      ok(qa('#searchResults .gbar').length >= 9, '姓名圖表班別色塊（' + qa('#searchResults .gbar').length + '）');
      ok(qa('#searchResults .gbar').filter(function (b) {
        return (b.textContent || '').indexOf('→后里') >= 0;
      }).length >= 1, '車次 bar 標示抵達站（→后里）');
      ok(!!q('#searchResults .vnow'), '今天圖表有現在線');
      ok(q('#searchResults .vgutter').textContent.indexOf('+1') >= 0, '跨夜軸標 +1');
      ok(tickGapOk() >= 45, '垂直刻度間距 ' + Math.round(tickGapOk()) + 'px ≥ 45');
      noOverflow('多人姓名圖表');
      var chartCol = q('#searchResults .vcol');
      ok(chartCol.getAttribute('data-action') === 'open-staff-day' &&
        chartCol.getAttribute('data-name') === '小林' &&
        chartCol.getAttribute('data-group') === 'A' &&
        chartCol.getAttribute('data-date') === '2026-11-18', '圖表欄 data-action/name/group/date');
      var narrow = qa('#searchResults .gbar').filter(function (b) {
        return (b.getAttribute('title') || '').indexOf('2274便') >= 0;
      })[0];
      ok(!!narrow && !narrow.textContent, '太短的班只畫色塊（title 不會漏）');
      chartCol.click();
      await wait(900);
      ok(q('.detail-title') && q('.detail-title').textContent === '小林', '點姓名圖表欄開當日班表');
      q('[data-action="close-detail"]').click();
      await wait(700);
      ok(qa('#searchResults .vcol').length === 3, '關閉詳情回到圖表');

      // 2b. 圖表 ↔ 清單切換（不重新查詢）
      q('#searchResults [data-action="set-search-view"][data-view="list"]').click();
      await wait(200);
      ok(qa('#searchResults .staff-head').length === 3, '切清單後內容仍在');
      ok(!q('#searchResults .vchart'), '清單模式沒有圖表');
      q('#searchResults [data-action="set-search-view"][data-view="chart"]').click();
      await wait(200);
      ok(qa('#searchResults .vcol').length === 3, '切回圖表');

      // 2c. 查無車長：保留一欄顯示查無（姓名在欄頭）
      await runLookup('小林 王小明');
      ok(qa('#searchResults .vcol').length === 2, '查無車長仍保留一欄');
      ok(!!q('#searchResults .vcol.is-missing') &&
        q('#searchResults .vcols-head .vcol-head.is-missing').textContent.indexOf('王小明') >= 0, '未找到車長顯示查無');

      // 2d. 精簡模式：先切精簡再查詢 → 圖表仍完整，清單只列車次
      q('[data-action="set-mode"][data-mode="simple"]').click();
      await wait(200);
      await runLookup('小林 王小明');
      ok(qa('#searchResults .gbar').length >= 9, '精簡模式圖表仍顯示完整班表');
      q('#searchResults [data-action="set-search-view"][data-view="list"]').click();
      await wait(200);
      var tlItems = qa('#searchResults .tl-item');
      ok(tlItems.length === qa('#searchResults .tl-item .train-badge').length,
        '精簡清單只列車次（' + tlItems.length + '/' + qa('#searchResults .tl-item .train-badge').length + '）');
      q('[data-action="set-mode"][data-mode="detail"]').click();
      await wait(200);

      // 4. 多天查詢：日期 chips、切換重繪
      q('[data-action="set-days"][data-days="3"]').click();
      await wait(200);
      await runLookup('小林 李美華 陳大明');
      ok(qa('#searchResults .chart-date-chips .chip').length === 3, '多天顯示日期 chips');
      ok(qa('#searchResults .vcol').length === 3, '多天圖表先看第一天');
      var chip20 = qa('#searchResults .chart-date-chips .chip').filter(function (c) {
        return c.getAttribute('data-date') === '2026-11-20';
      })[0];
      chip20.click();
      await wait(200);
      ok(!!q('#searchResults .vcol.is-leave') &&
        qa('#searchResults .vcol').indexOf(q('#searchResults .vcol.is-leave')) === 0 &&
        q('#searchResults .vcols-head .vcol-head').textContent.indexOf('小林') >= 0, '切日期重繪（11/20 小林放假）');
      noOverflow('多天圖表');
      q('[data-action="set-days"][data-days="1"]').click();
      await wait(200);

      // 4b. 無班表欄：12/05 兩人都在週期外（index 無資料）
      var dateInput = q('[data-field="date"]');
      dateInput.value = '2026-12-05';
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);
      await runLookup('小林 李美華');
      ok(qa('#searchResults .vcol').length === 2, '無班表：仍保留兩欄');
      ok(qa('#searchResults .vcol.is-empty').length === 2, '無班表：兩欄灰色');
      ok(qa('#searchResults .vcol.is-empty .vband').filter(function (b) {
        return b.textContent.indexOf('無班表') >= 0;
      }).length === 2, '無班表欄顯示文字');
      ok(qa('#searchResults .gbar').length === 0, '無班表：沒有色塊');
      noOverflow('無班表圖表');
      dateInput = q('[data-field="date"]');
      dateInput.value = '2026-11-18';
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(250);

      // 3. 多車次：預設接力鏈
      await runLookup('3178 3257');
      ok(!!q('#searchResults .chain'), '多車次預設接力鏈');
      ok(!q('#searchResults .vchart'), '接力鏈模式沒有時間帶');
      ok(qa('#searchResults .chain-leg').length === 2, '接力鏈兩段');
      ok(qa('#searchResults .chain-leg .train-badge').map(function (b) { return b.textContent; }).join(',') === '3178,3257', '接力鏈依時間排序');
      ok(!!q('#searchResults .chain-link.is-gap') &&
        q('#searchResults .chain-link.is-gap').textContent.indexOf('空檔 22 分') >= 0, '空檔 22 分');
      ok(!q('#searchResults .chain-warn'), '交接站一致無警告');
      var legEl = q('#searchResults .chain-leg');
      ok(legEl.getAttribute('data-action') === 'open-staff-day' &&
        legEl.getAttribute('data-name') === '小林' &&
        legEl.getAttribute('data-date') === '2026-11-18', '接力鏈段 data-action/name/date');
      ok(q('#searchResults .chart-note').textContent.indexOf('僅顯示車長值乘段') >= 0, '接力鏈註明僅值乘段');
      noOverflow('接力鏈');

      // 3b. 切時間帶（垂直：每車次一欄，欄頭含 →抵達站＋方向）
      q('#searchResults [data-action="set-train-view"][data-view="time"]').click();
      await wait(200);
      ok(qa('#searchResults .vcol').length === 2, '時間帶每車次一欄');
      ok(qa('#searchResults .gbar').length === 2, '時間帶值乘段');
      var headText = qa('#searchResults .vcol-head').map(function (l) { return l.textContent; }).join('|');
      ok(headText.indexOf('逆向') >= 0 && headText.indexOf('順向') >= 0, '時間帶欄頭方向');
      ok(headText.indexOf('→后里') >= 0 && headText.indexOf('→彰化') >= 0, '時間帶欄頭標抵達站');
      var vbody = q('#searchResults .vbody');
      ok(!!vbody && parseFloat(vbody.style.height) >= 280, '短班圖表最小高 ' + (vbody ? Math.round(parseFloat(vbody.style.height)) : 0) + 'px ≥ 280');
      ok(tickGapOk() >= 45, '時間帶刻度間距 ' + Math.round(tickGapOk()) + 'px ≥ 45');
      var barEl = q('#searchResults .gbar[data-action="open-staff-day"]');
      ok(!!barEl && barEl.getAttribute('data-name') === '小林' &&
        barEl.getAttribute('data-date') === '2026-11-18', '時間帶 bar data-action/name/date');
      noOverflow('車次時間帶');

      // 3c. 切清單
      q('#searchResults [data-action="set-train-view"][data-view="list"]').click();
      await wait(200);
      ok(qa('#searchResults .matched-row').length >= 2, '多車次清單仍顯示');

      // 3d. 查無車次：接力鏈不硬接、清單有列出
      await runLookup('3178 9999');
      ok(qa('#searchResults .chain-leg').length === 1, '查無車次不硬接');
      ok(q('#searchResults .chart-note').textContent.indexOf('9999') >= 0, '未命中車次有列出');

      // 3e. 重疊／無縫交接／交接站不一致（接力鏈）：注入假回應測渲染
      var realFetch = window.fetch;
      var D0 = new Date('2026-11-18T00:00:00+08:00').getTime();
      var craftHH = function (min) {
        var m = ((min % 1440) + 1440) % 1440;
        return (m < 600 ? '0' : '') + Math.floor(m / 60) + ':' + (m % 60 < 10 ? '0' : '') + (m % 60);
      };
      var craftSeg = function (title, crew, sMin, eMin, from, to) {
        return {
          kind: 'train', title: title, subtitle: from + ' → ' + to,
          station: from, toStation: to,
          startMs: D0 + sMin * 60000, endMs: D0 + eMin * 60000,
          start: craftHH(sMin), end: craftHH(eMin), endDayOffset: 0
        };
      };
      var craftFetch = function (data) {
        return function () {
          return Promise.resolve({
            ok: true, status: 200,
            text: function () { return Promise.resolve(JSON.stringify({ ok: true, data: data })); }
          });
        };
      };
      var craftedA = {
        mode: 'detail', trains: ['901', '902', '903'],
        days: [{
          date: '2026-11-18', weekday: '三',
          hits: [
            { staff: { name: '甲一', group: 'B' }, shiftLabel: 'B-1', matched: [craftSeg('901', '甲一', 600, 660, '嘉義', '彰化')], day: null },
            { staff: { name: '乙二', group: 'B' }, shiftLabel: 'B-2', matched: [craftSeg('902', '乙二', 630, 690, '彰化', '嘉義')], day: null },
            { staff: { name: '丙三', group: 'B' }, shiftLabel: 'B-3', matched: [craftSeg('903', '丙三', 690, 750, '后里', '彰化')], day: null }
          ]
        }]
      };
      window.fetch = craftFetch(craftedA);
      await runLookup('901 902 903');
      window.fetch = realFetch;
      ok(qa('#searchResults .chain-leg').length === 3, '重疊情境接力鏈三段');
      ok(!!q('#searchResults .chain-link.is-overlap') &&
        q('#searchResults .chain-link.is-overlap').textContent.indexOf('重疊 30 分') >= 0, '重疊 30 分紅線');
      ok(!!q('#searchResults .chain-link.is-connect') &&
        q('#searchResults .chain-link.is-connect').textContent.indexOf('⚠') >= 0, '交接站不一致顯示警告');
      q('#searchResults [data-action="set-train-view"][data-view="time"]').click();
      await wait(200);
      ok(qa('#searchResults .vcol').length === 3, '重疊情境時間帶三欄');

      // 3f. 同車次雙腿重疊：時間帶分層顯示（紅框、不遮蓋）
      var craftedB = {
        mode: 'detail', trains: ['902', '905'],
        days: [{
          date: '2026-11-18', weekday: '三',
          hits: [
            { staff: { name: '乙二', group: 'B' }, shiftLabel: 'B-2', matched: [craftSeg('902', '乙二', 630, 690, '彰化', '嘉義')], day: null },
            { staff: { name: '丁四', group: 'B' }, shiftLabel: 'B-4', matched: [craftSeg('902', '丁四', 640, 700, '彰化', '嘉義')], day: null }
          ]
        }]
      };
      window.fetch = craftFetch(craftedB);
      await runLookup('902 905');
      window.fetch = realFetch;
      ok(qa('#searchResults .chain-leg').length === 2, '同車次重疊接力鏈兩段');
      q('#searchResults [data-action="set-train-view"][data-view="time"]').click();
      await wait(200);
      ok(qa('#searchResults .vcol').length === 2, '同車次時間帶一欄＋查無一欄');
      ok(qa('#searchResults .gbar').length === 2, '同車次兩個值乘段');
      ok(qa('#searchResults .gbar.is-overlap').length === 2, '重疊分層不遮蓋');

      // ===== 邊界測試（驗收加測） =====
      // 5. A/B 後綴：11/19 小林 270A(5:20-5:29)→270(5:52-7:03)；'270' 會同時精確比對 270A 與 270，
      //    matched 不得重複列出 270A，也不得把兩者硬接成一段
      q('[data-action="set-search-date"][data-date="2026-11-19"]').click();
      await wait(250);
      await runLookup('270A 270');
      ok(qa('#searchResults .chain-leg').length === 2, 'A 後綴接力鏈兩段（不重複）');
      ok(qa('#searchResults .chain-leg .train-badge').map(function (b) { return b.textContent; }).join(',') === '270A,270', 'A 後綴以實際車號顯示');
      ok(!!q('#searchResults .chain-link.is-gap') &&
        q('#searchResults .chain-link.is-gap').textContent.indexOf('空檔 23 分') >= 0, '270A→270 空檔 23 分');
      ok(!q('#searchResults .chain-warn'), 'A 後綴交接站一致（嘉義）無警告');
      q('#searchResults [data-action="set-train-view"][data-view="time"]').click();
      await wait(200);
      var abLabel = qa('#searchResults .vcol-head').map(function (l) { return l.textContent; }).join('|');
      ok(abLabel.indexOf('270A') >= 0 && abLabel.indexOf('逆向') >= 0 && abLabel.indexOf('順向') >= 0, 'A 後綴時間帶兩欄各標方向');
      ok(abLabel.indexOf('→嘉義') >= 0 && abLabel.indexOf('→彰化') >= 0, 'A 後綴欄頭標抵達站');
      noOverflow('A 後綴時間帶');
      q('[data-action="set-search-date"][data-date="2026-11-18"]').click();
      await wait(250);

      // 6. 同名不同群組：同名各一欄，標籤帶群組（假回應：小林 A 組＋小林 B 組＋查無）
      var craftedC = {
        mode: 'detail',
        days: [{
          date: '2026-11-18', weekday: '三',
          staffs: [
            { date: '2026-11-18', weekday: '三', label: 'C-1', kind: 'work', summary: '', leaveCategory: '', leaveRange: '',
              firstStartMs: D0 + 600 * 60000, lastEndMs: D0 + 660 * 60000,
              segments: [craftSeg('910', '小林', 600, 660, '嘉義', '彰化')],
              staff: { name: '小林', group: 'A' } },
            { date: '2026-11-18', weekday: '三', label: 'D-1', kind: 'work', summary: '', leaveCategory: '', leaveRange: '',
              firstStartMs: D0 + 700 * 60000, lastEndMs: D0 + 760 * 60000,
              segments: [craftSeg('911', '小林', 700, 760, '彰化', '嘉義')],
              staff: { name: '小林', group: 'B' } }
          ]
        }],
        missing: [{ name: '王小明', reason: 'unknown' }],
        staffs: [{ name: '小林', group: 'A' }, { name: '小林', group: 'B' }]
      };
      window.fetch = craftFetch(craftedC);
      await runLookup('小林 王小明');
      window.fetch = realFetch;
      ok(qa('#searchResults .vcol').length === 3, '同名不同群組：三欄（A/B/查無）');
      var dupGroups = qa('#searchResults .vcol-head .tag-group').map(function (t) { return t.textContent; });
      ok(dupGroups.join(',') === 'A,B', '同名欄頭標籤帶群組 A/B');
      var dupCols = qa('#searchResults .vcol.is-work');
      ok(dupCols[0].getAttribute('data-group') === 'A' && dupCols[1].getAttribute('data-group') === 'B', '同名欄 data-group 正確');
      noOverflow('同名不同群組圖表');

      // 7. 空資料（姓名）：兩人都查無
      await runLookup('王小明 王小美');
      ok(qa('#searchResults .vcol').length === 2, '空資料姓名：兩欄查無');
      ok(qa('#searchResults .vcol.is-missing').length === 2, '空資料姓名：全部標記查無');
      ok(qa('#searchResults .gbar').length === 0, '空資料姓名：沒有色塊');
      noOverflow('空資料姓名圖表');

      // 8. 空資料（車次）：兩個車次都查無
      await runLookup('9999 9998');
      ok(!!q('#searchResults .tl-empty') &&
        q('#searchResults .tl-empty').textContent.indexOf('沒有車長值乘命中') >= 0, '空資料車次：接力鏈顯示空狀態');
      ok(q('#searchResults .chart-note').textContent.indexOf('9999') >= 0 &&
        q('#searchResults .chart-note').textContent.indexOf('9998') >= 0, '空資料車次：兩筆都列入未命中');
      q('#searchResults [data-action="set-train-view"][data-view="time"]').click();
      await wait(200);
      ok(qa('#searchResults .vcol.is-missing').length === 2, '空資料車次：時間帶兩欄查無');
      ok(qa('#searchResults .gbar').length === 0, '空資料車次：沒有色塊');
      noOverflow('空資料車次時間帶');

      // 9. 跨夜負時間：bar 起點在前一天（<0），軸最上延伸標 -1、bar 不消失
      var craftedD = {
        mode: 'detail',
        days: [{
          date: '2026-11-18', weekday: '三',
          staffs: [{
            date: '2026-11-18', weekday: '三', label: '跨夜D2', kind: 'work', summary: '',
            leaveCategory: '', leaveRange: '',
            firstStartMs: D0 - 40 * 60000, lastEndMs: D0 + 300 * 60000,
            segments: [
              { kind: 'report', title: '報到', subtitle: '嘉義', station: '嘉義',
                startMs: D0 - 40 * 60000, endMs: D0,
                start: '23:20', end: '00:00', endDayOffset: 1, note: '' },
              { kind: 'train', title: '9997', subtitle: '嘉義 → 彰化', station: '嘉義', toStation: '彰化',
                startMs: D0, endMs: D0 + 120 * 60000,
                start: '00:00', end: '02:00', endDayOffset: 0 },
              { kind: 'train', title: '9996', subtitle: '彰化 → 嘉義', station: '彰化', toStation: '嘉義',
                startMs: D0 + 180 * 60000, endMs: D0 + 300 * 60000,
                start: '03:00', end: '05:00', endDayOffset: 0 }
            ],
            staff: { name: '小林', group: 'A' }
          }]
        }],
        missing: [{ name: '王小明', reason: 'unknown' }],
        staffs: [{ name: '小林', group: 'A' }]
      };
      window.fetch = craftFetch(craftedD);
      await runLookup('小林 王小明');
      window.fetch = realFetch;
      ok(qa('#searchResults .gbar').length === 3, '負時間：三個色塊（含前一天報到）');
      ok(q('#searchResults .vgutter').textContent.indexOf('-1') >= 0, '負時間：軸標 -1');
      var negBar = qa('#searchResults .gbar').filter(function (b) {
        return (b.getAttribute('title') || '').indexOf('23:20') >= 0;
      })[0];
      ok(!!negBar && parseFloat(negBar.style.top) >= 0 && parseFloat(negBar.style.height) > 0, '負時間：前一天 bar 未消失');
      noOverflow('跨夜負時間圖表');

      // 全程無 console 錯誤
      ok(!(window.__ERRORS__ && window.__ERRORS__.length), '無 console 錯誤（' + (window.__ERRORS__ || []).length + '）');

      var box = document.createElement('div');
      box.id = 'selftest';
      box.textContent = lines.join('\n');
      box.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;background:#0b1a12;' +
        'color:' + (fails ? '#ffb4b4' : '#a8f0c0') + ';font:12px/1.7 Consolas,monospace;' +
        'padding:18px;white-space:pre-wrap';
      document.body.appendChild(box);
      document.title = fails ? 'UI FAILED ' + fails : 'UI ALL PASSED';
    })();
  });
</script>
'@

$backend = "<script>`n" + $mocks + "`n</script>`n<script>`n" +
  $data + "`n</script>`n<script>`n" +
  $code + "`n</script>`n<script>`n" +
  $api + "`n</script>"

# docs/index.html 的三個外鏈 marker（必須存在，否則中斷）
$styleMarker = '<link rel="stylesheet" href="styles.css">'
$configMarker = '<script src="config.js"></script>'
$appMarker = '<script src="app.js"></script>'
if ($app.IndexOf($styleMarker) -lt 0) { throw 'styles.css marker not found in docs/index.html' }
if ($app.IndexOf($configMarker) -lt 0) { throw 'config.js marker not found in docs/index.html' }
if ($app.IndexOf($appMarker) -lt 0) { throw 'app.js marker not found in docs/index.html' }

# .Replace() 是字面替換（不吃 $ 特殊符號），app.js 內的 function $$ 因此安全
$app = $app.Replace($styleMarker, "<style>`n" + $styles + "`n</style>")
$app = $app.Replace($configMarker, "<script>`n" + $config + "`nwindow.APP_CONFIG.API_URL = 'mock://local';`n</script>")
$app = $app.Replace($appMarker, $backend + "`n" + $preview + "`n<script>`n" + $appJs + "`n</script>")

$target = Join-Path $PSScriptRoot '_preview.html'
[IO.File]::WriteAllText($target, $app, (New-Object System.Text.UTF8Encoding($false)))
Write-Output $target
