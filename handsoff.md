# HANDOFF：車長班表前後端分離重構（進度交接）

> 本檔供新對話接續進度用。工作目錄：`C:\Users\User\Documents\預設專案`（**已是 git repo**，remote = https://github.com/JHC63/crew-schedule ，branch `main`）。
> `.claspignore` 已排除 `*.md`，此檔不會被推上 GAS。

---

## 1. 專案與重構目標

原本：單一 GAS 專案（V8），`Code.gs`（班表引擎＋LINE Bot `doPost`）＋ `LiffApi.gs`（網頁 `doGet`/`apiCall`）＋ 三個 GAS HTML（`LiffApp.html`、`LiffStyles.html`、`LiffScripts.html`）。

目標架構：

```
GitHub Pages（docs/，純靜態：index.html + styles.css + app.js + config.js）
        │ fetch POST（Content-Type: text/plain，body 為 JSON 字串）
        ▼
GAS Web App /exec（純 JSON API）
  doPost(e)：body.events[] → handleLineWebhook_（LINE，Code.gs）
             body.action   → apiCall(action, payload) → { ok, data | error }
  doGet(e)：健康檢查 / ?action=&payload=（JSON）
        ▼
Google Sheet：Staff / Schedule / Schedule_S / Station
```

- 測試機制維持：`test/` 下的 PowerShell 組建 + headless Chrome + Node runner。
- LINE webhook 與前端 API 共用同一個 `/exec`，由 `doPost` 依 body 形狀分流（**events 優先於 action**）。
- CORS 限制：GAS 無 `doOptions`、`TextOutput` 無法自訂 header → 前端只能用「簡單請求」（`text/plain`），不可用 `application/json` 或自訂 header；GAS 恆回 HTTP 200，錯誤走 `{ok:false,error}` envelope。
- 備案（若實測被 CORS 擋）：JSONP（目前 API 全唯讀，可用 GET）或代理；**不可用 `mode:'no-cors'`**（response 不可讀）。

---

## 2. 環境備忘

- Node：`C:\Program Files\nodejs\node.exe`；Chrome 158：`C:\Program Files\Google\Chrome\Application\chrome.exe`；clasp 已安裝。
- Git 2.56.1：`C:\Program Files\Git\cmd\git.exe`；gh CLI 2.105.0（帳號 `JHC63`，已 `gh auth login`）。**新裝的工具要重整 PATH**：`$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')`。
- GitHub Pages：https://jhc63.github.io/crew-schedule/ ；GAS `/exec`：https://script.google.com/macros/s/AKfycbxMevgb-gMenHgMG737cQDJwIBwTPOV64CAy4PilPkbR3H1I5IwYDWkgDV-upmSRL8jCQ/exec （= 部署 AKfycbxMevgb… @34）。
- PowerShell **5.1** 主控台會把中文輸出變亂碼：讀檔要用 `-Encoding UTF8`、�幫 Node/Chrome 輸出留檔用 `cmd /c "... > %TEMP%\opencode\xxx.txt 2>&1"`（raw bytes，再用讀檔工具看），或直接用讀檔工具。
- `.ps1` 一律 **UTF-8 with BOM**（PowerShell 5.1 否則把中文讀成 ANSI）；`.gs`/`.html`/`docs/*` 是 UTF-8 無 BOM。
- 暫存工作區：`%TEMP%\opencode`（已核可）。
- Chrome headless 測試**只用最小參數**（見第 6 節）；**不要加 `--user-data-dir`**（Chrome 158 headless 會噴 `Multiple targets are not supported in headless mode` 並輸出空 DOM）。
- 使用者的 Chrome 設定檔有擴充功能，但已驗證**不是**本次問題來源（`--disable-extensions` 結果相同）。

---

## 3. 已完成進度（全部已驗證）

### Step 0：baseline（已完成）
- `test/results-baseline.txt`：舊 LINE 回覆備份（與當時重跑結果 SHA256 一致）。
- `node test/run.js` → `done, 48 queries`；`node test/run-api.js` → 15/15；`build-api-test.ps1` + Chrome → ALL PASSED（當時 18 項）。

### Step 1：後端 JSON API（已完成，ALL PASSED 24/24）
- `Code.gs`：
  - `doPost(e)` 改**分流器**：`body.events` 陣列 → `handleLineWebhook_`；`body.action` 字串 → `handleApiRequest_`（LiffApi.gs）；皆非 → `{ok:false,error:'無法辨識的請求格式'}`。
  - JSON 解析失敗：`postData.type === 'application/json'`（LINE）→ 回 `OK` 防 LINE 重試；其他 → JSON 錯誤。
  - 原 LINE 邏輯原封不動搬進 `handleLineWebhook_(payload)`（含 console log、最後防線 catch）。
  - LINE 導引用語移除「（LIFF）」（`results.txt` 因此有 27 行預期差異，僅此而已）。
- `LiffApi.gs`：
  - `doGet(e)`：無參數 → `{ok:true,data:{service:'crew-schedule-api',version:'2.0.0'}}`；`?action=...&payload=<URL-encoded JSON>` → 直接呼叫 `apiCall`。
  - 移除 `HtmlService`/`LiffApp` 模板與 `liffJsonForHtml_`。
  - 新增 `handleApiRequest_(body)`、`jsonResponse_(obj)`（`ContentService` + `MimeType.JSON`）。
  - **`apiCall` 與所有 `liff*_` handler 零改動**。
- `test/mocks.js`：`ContentService` mock 改為可鏈式（`setMimeType`/`getContent`/`append`/`setContent`）＋ `MimeType` 列舉。
- `test/build-api-test.ps1`：新增 `callHttp()`／`callGet()` helper 與 6 項分流測試（18 → **24 項**）。

### Step 2：docs/ 靜態前端（已完成，SMOKE ALL PASSED 11/11）
- 新增 `docs/index.html`（移除 GAS 模板/`<base>`/`initialJson`；外鏈 CSS/JS；fallback 改查 `window.__APP_READY__`）、`docs/styles.css`（剝殼）、`docs/app.js`（剝殼＋改造）、`docs/config.js`（`window.APP_CONFIG = { API_URL:'', BOOTSTRAP_CACHE_TTL_MS: 6h }`）、`docs/.nojekyll`。
- `.claspignore` 已加 `docs`、`docs/**`。
- `docs/app.js` 改造重點：
  - `api()` → `fetch(API_URL, { method:'POST', redirect:'follow', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({action,payload}) })`，先 `res.text()` 再 `JSON.parse`；**已無 `google.script.run`、無 `MockApi` 分支**。
  - bootstrap localStorage 快取：`crew-schedule:bootstrap:v1`（`{savedAt, data}`，TTL 由 config）；只快取名單/車站/日期，**不快取班表**。
  - 啟動順序：`init()` → `ensureBootstrap()`（單例 promise，失敗會重設以利重試）→ `loadHomeData()`（mySchedule + monthSchedule + allSchedules）；`switchView` 的資料載入也等 bootstrap；`retry-boot` 重試後接 `loadHomeData()`。
  - bootstrap 回來只修正「還停在下載前日期」的欄位（month/allSched/search/trains），`serverOffset = data.nowMs - Date.now()`（快取時用 `nowMs - savedAt`）。
  - `window.__LIFF_READY__` → `window.__APP_READY__`；錯誤訊息指向 `docs/config.js`。
- **驗證方式（煙霧測試藍圖在 `%TEMP%\opencode\step3-smoke.js`）**：把 `docs/index.html` + `docs/styles.css` + `docs/config.js`（覆寫 `API_URL='mock://local'`）+ `test/mocks.js` + `test/data.js` + `Code.gs` + `LiffApi.gs` + fetch mock（攔截 fetch、`apiCall`、回 `{ok:true,status:200,text,json}`）+ `docs/app.js` 合成單頁，Chrome headless 跑 → 11 項全 PASS（含 datalist、當月班表、14 列所有班表、bootstrap/mySchedule 經 fetch、快取已寫入、零 JS 錯誤）。

### Step 3.5：SPREADSHEET_ID 改存 Script Properties（已完成，2026/11/24）
- `Code.gs`：`CONFIG.SPREADSHEET_ID` 從寫死字串改為 getter（`getRequiredProperty_('SPREADSHEET_ID')`），與 `LINE_TOKEN` 同模式；所有 `CONFIG.SPREADSHEET_ID` 用法零改動。
- `test/mocks.js`：PropertiesService mock 補回 `SPREADSHEET_ID`（同值），三套測試全過（48 queries / 15 API / 24 API+Chrome ALL PASSED / 68 UI ALL PASSED）；`results.txt` 與 baseline 差異仍只有（LIFF）文案。
- **使用者已手動在 GAS「專案設定 ⚙️ → 指令碼屬性」新增 `SPREADSHEET_ID`**（部署 v34 前完成）。
- 檔案內已無任何秘密（token、試算表 ID 都不在原始碼）→ repo 可公開。

### Step 4：GitHub Pages + CORS 實測（已完成，2026/11/24）
- 工具：winget 安裝 **Git 2.56.1**（`C:\Program Files\Git\cmd\git.exe`）+ **GitHub CLI 2.105.0**；使用者以彈出視窗完成 `gh auth login`（帳號 **JHC63**）。
- git 身分：`user.name=JHC63`、`user.email=216995039+JHC63@users.noreply.github.com`。
- Repo：https://github.com/JHC63/crew-schedule （public，`gh repo create crew-schedule --public --source . --push`）。
- `.gitignore`：排除 `test/_preview.html`、`test/_preview-dom.html`、`test/_api-test.html`、`test/results.txt`（產生物）。
- Pages：API 啟用（`POST /repos/.../pages`，`source: main + /docs`）→ **https://jhc63.github.io/crew-schedule/**（build 一次即 built）。
- GAS 部署：`clasp deploy -i AKfycbxMevgb-gMenHgMG737cQDJwIBwTPOV64CAy4PilPkbR3H1I5IwYDWkgDV-upmSRL8jCQ -d v2.0.0_JSON_API` → **@34 原地重建**，`/exec` 網址不變。
- 實測結果（全數通過）：
  - `GET /exec` → `{"ok":true,"data":{"service":"crew-schedule-api","version":"2.0.0"}}`
  - `POST /exec`（text/plain，bootstrap）→ `{"ok":true,"data":{...15 位車長...}}`，`SPREADSHEET_ID` 屬性讀取正常
  - 瀏覽器（jhc63.github.io）：**只有 POST、無 OPTIONS**；302（ACAO `*`）→ echo 200（ACAO `*`）；console 零錯誤；bootstrap／allSchedules／mySchedule 真資料渲染成功（姓名「琬美」實測：今日例假、11/25 025-1 14:40–07:42(+1)）。
  - JSONP／代理備案**不需要**。

### Step 3：build-preview.ps1 改讀 docs/（已完成，UI ALL PASSED 68 項）

- `test/build-preview.ps1`：來源改讀 `docs/index.html`/`styles.css`/`config.js`/`app.js`；三個 marker（`<link rel="stylesheet" href="styles.css">`、`<script src="config.js"></script>`、`<script src="app.js"></script>`）缺一即 throw；config 內嵌後注入 `window.APP_CONFIG.API_URL='mock://local'`；`<script src="app.js">` 位置改放後端 bundle（mocks/data/Code.gs/LiffApi.gs）+ **fetch mock**（攔 `window.fetch` → `apiCall`，120ms 延遲，記錄 `__API_CALLS__`）+ selftest + `<script>app.js</script>`；已移除 `$initialJson` 與 `window.MockApi`。全程 PowerShell `.Replace()`（字面替換，`$$` 安全）。
- 保留：關動畫 style、`__ERRORS__` 收集、`localStorage` 姓名（小林）、hash 導覽/diag/錯誤框、`#test` selftest here-string（選擇器全部沿用，DOM 未變）。
- 驗證：`--virtual-time-budget=45000` + `#test` → title `UI ALL PASSED`、selftest 框 68 PASS / 0 FAIL、無 preview-errors 框、diag `shell=485`。DOM 留檔 `%TEMP%\opencode\preview-step3-dom.html`。
- 根目錄 `LiffApp.html`、`LiffStyles.html`、`LiffScripts.html` **已刪除**（GAS 遠端三個 HTML 仍要到編輯器手動刪，`clasp push` 不會刪遠端）。

---

## 4. 目前檔案狀態

- `docs/`：`index.html`、`styles.css`、`app.js`、`config.js`（**API_URL 已填入 /exec**）、`.nojekyll` ✅
- `Code.gs`、`LiffApi.gs`：JSON API + 分流 ✅，**已 push 至 GAS 並部署 @34 上線**
- `SPREADSHEET_ID`：改存 Script Properties（`Code.gs` getter + `test/mocks.js` mock）✅
- `test/mocks.js`、`test/build-api-test.ps1`：已更新 ✅
- 根目錄 `LiffApp.html`、`LiffStyles.html`、`LiffScripts.html`：已刪除（**GAS 遠端三個 HTML 仍要到編輯器手動刪**，`clasp push` 不會刪遠端）。
- `test/build-preview.ps1`：已改寫為讀 `docs/` + fetch mock ✅
- `test/run.js`：Step 5 已改成 `eval(code + '\n' + api)`（同時載入 `Code.gs`＋`LiffApi.gs`）✅
- `test/run-api.js`：Step 5 已補 9 項 doGet／doPost 分流檢查（15 → 24 項，全過）✅
- `results.txt`：Step 5 重產，與 baseline 差異確認只有 27 行「（LIFF）」文案 ✅
- `LIFF_README.md`：Step 6 已改寫（新架構圖、Pages 部署、CORS、測試數 24 項、virtual-time-budget=45000、疑難排解、安全段落）✅
- `AGENTS.md`：Step 6 已建立（架構、測試指令、CORS、血淚教訓、領域規則、手動事項）✅
- `appsscript.json`：未動（`executeAs: USER_DEPLOYING`、`access: ANYONE_ANONYMOUS`，維持即可）。
- `.gitignore`：排除 `test/_preview*.html`、`test/_api-test.html`、`test/results.txt`；repo 已有 2 個 commit（`524dfb5` 重構、`cbfab6e` config API_URL）。

---

## 5. 關鍵教訓（必讀，血淚）

1. **JS `String.replace()` 的替換字串會吃特殊符號**：`$$` → `$`。煙霧測試組建腳本曾因此把 app.js 的 `function $$(sel, root)`（querySelectorAll 助手）折疊成第二個 `function $`，同名後者覆蓋前者，`$()` 回傳**陣列** → `btn.classList` undefined → `init()` 在 `updateNameChip` 靜默爆炸（被底部 try/catch 吃掉，`showFatal` 的 `$('#main')` 也拿到陣列所以無聲）。**修法：組 HTML 一律用 `split(marker).join(replacement)`。** PowerShell 的 `.Replace()` 是字面替換、安全——這就是舊 `build-preview.ps1` 從沒事的原因。
2. **Chrome 158 headless + `--user-data-dir` = `Multiple targets are not supported in headless mode`**（輸出空 DOM）。測試命令維持最小參數。
3. **UI self-test 需要 `--virtual-time-budget=45000`**（自我測試 timer 總量約 25 秒；README 的 20000 跑不完：title 不變、無錯誤框、無 selftest box）。這是既有問題，更新 README 時一併修。
4. **GAS API 恆回 HTTP 200**：前端 `api()` 必須解析 envelope（`{ok:false,error}`），不能只看 `response.ok`。
5. 診斷手法（這次很好用）：在組建時對 app.js 注入 `window.__TRACE__` 追蹤點（不改 repo 檔），diag box 印 `READY / CALLS / TRACE / CHIP / MAIN-LEN`；`document.contentType`、`Object.prototype.toString.call(el)` 能快速分辨「文件問題」vs「元素問題」。
6. 主控台中文亂碼≠檔案壞掉；用 `cmd /c "node ... > file 2>&1"`（raw bytes）再讀檔。
7. `Get-Content` 行數統計會因 ANSI 解碼吃掉換行而失真（UTF-8 中文被 Big5 配對吞掉 `\n`）；比對檔案用 hash / `fc`（byte 層級）。
8. **`clasp push` 非互動環境會 `Skipping push.`**（appsscript.json 比對觸發確認提示，沒 TTY 就跳過）→ 一律用 `clasp push --force`。
9. **GAS 302 轉址的 curl 陷阱**：`/exec` 302 → `script.googleusercontent.com/macros/echo?user_content_key=…`（body 已編碼在 key 裡），echo **只收 GET**。curl 測 POST 要用 `curl -L -H "Content-Type: text/plain" --data-binary @file.json "<exec>"`（`--data` 本身就送 POST、302 後自動轉 GET）；**千萬別加 `-X POST`**（第二跳強制 POST 無 body → 411；`--post302` → 405）。
10. Chrome headless 對 `--dump-dom` 輸出的中文會亂碼（Big5 console），但比對 `<title>`/PASS 計數用 regex 數即可；`PASS` 計數要把 title 與測試器原始碼字串（`'FAIL  '`、`FAILED`）算進去，與 baseline DOM 同法比對才準。

---

## 6. 測試指令速查

```powershell
# LINE Bot 回覆（會覆寫 test/results.txt；baseline 在 test/results-baseline.txt）
node test\run.js

# LIFF API 子集（15 項）
node test\run-api.js

# 後端完整 API（24 項）＋ headless Chrome
powershell -NoProfile -ExecutionPolicy Bypass -File .\test\build-api-test.ps1
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' --headless=new --disable-gpu --virtual-time-budget=8000 --dump-dom "file:///C:/Users/User/Documents/預設專案/test/_api-test.html"
# 檢查 <title>ALL PASSED</title>（24 個 PASS）

# 前端預覽 / UI self-test（Step 3 改寫後）
powershell -NoProfile -ExecutionPolicy Bypass -File .\test\build-preview.ps1
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' --headless=new --disable-gpu --allow-file-access-from-files --window-size=500,900 --virtual-time-budget=45000 --dump-dom "file:///C:/Users/User/Documents/預設專案/test/_preview.html#test"
# 檢查 <title>UI ALL PASSED</title>
```

baseline 留檔：`test/results-baseline.txt`、`%TEMP%\opencode\run-api-baseline.txt`、`%TEMP%\opencode\api-test-baseline-dom.html`。
可用藍圖：`%TEMP%\opencode\step3-smoke.js`（= 新版 build-preview 的最佳參考，含 split/join 與 fetch mock）、`%TEMP%\opencode\step3-transform.js`（docs/ 產生方式）。

---

## 7. 待辦（依序執行）

### Step 3：改寫 `test/build-preview.ps1`（✅ 已完成，見第 3 節）
### Step 4：GitHub Pages + CORS 實測（✅ 已完成，見第 3 節 Step 3.5/Step 4）
- **剩使用者手動**：LINE Developers Console → LIFF app 的 Endpoint URL 改指 `https://jhc63.github.io/crew-schedule/`。
- **剩 GAS 編輯器手動**：刪除遠端三個舊 HTML（`LiffApp.html`、`LiffStyles.html`、`LiffScripts.html`）。

### Step 5：Node 測試同步（✅ 已完成，見第 4 節）
- `test/run.js`：改為 `eval(code + '\n' + api)`（讀入 `LiffApi.gs`；`doPost` 分流的 API/解析錯誤路徑需要 `jsonResponse_`）。
- `test/run-api.js`：沿用 build-api-test 的 `callHttp`/`callGet` 寫法補 9 項分流檢查（健康檢查／doGet 分流／doPost API・LINE 分流／events 優先於 action／無效 JSON 兩型／無法辨識格式）→ 24 項全過。
- 重跑 `node test\run.js` 重產 `results.txt`（與 baseline 差異確認只有 27 行 LIFF 文案，0 行其他差異）。

### Step 6：文件收尾（✅ 已完成，見第 4 節）
- `LIFF_README.md`：新架構圖、GitHub Pages 部署、CORS 注意事項、測試數 24 項、`--virtual-time-budget=45000`、疑難排解（OPTIONS 405／302 後 CORS／HTML 登入頁＝權限錯誤）、安全段落（`LINE_TOKEN`／`SPREADSHEET_ID` 在 Script Properties）。
- 建立 `AGENTS.md`：架構、測試指令、CORS 限制、不可回退決策、`$$` 折疊教訓、virtual-time-budget、既有領域規則（輪值遞減、跨夜、順逆向、BASE_DATE、Schedule_S 表頭對應等）。
- 剩使用者手動（見下）。

### 使用者手動（自動化不了）
- GAS 編輯器刪遠端三個舊 HTML（`clasp push` 不會刪遠端檔案）。
- LINE Developers Console：LIFF Endpoint URL 改指 `https://jhc63.github.io/crew-schedule/`。
- `test/_preview.html`、`test/_api-test.html`、`test/results.txt` 是產生物不手改。

---

## 8. 不可回退的設計決策

- `doPost` 分流：**events 陣列優先於 action**；LINE 永遠回 `OK`；API 恆 JSON、HTTP 200。
- 前端只靠 `text/plain` 簡單請求；不可加 `application/json`／自訂 header／`Authorization`。
- `docs/app.js` 無 `MockApi`；測試一律用 fetch mock 攔截。
- `apiCall` 的 10 個 action（bootstrap/mySchedule/staffDay/monthSchedule/allSchedules/staffSchedule/status/station/trainLookup/allTrains）行為不變。
- bootstrap 快取只放名單/車站/日期，班表永不快取。
- `SPREADSHEET_ID`、`LINE_TOKEN`（Script Properties `LINE_TOKEN`）留在後端，前端 config.js 不放秘密。

---

## 9. 主管「受影響列車」功能（規格：affected-plan.md，進行中）

> 完整規格與實作順序見 `affected-plan.md`（§16 共 8 步）。此節只記進度與新學到的事。

### §16 步驟 1：假 timetable.json 範例（✅ 已完成，2026/11/25）

- 新檔：
  - `tools/make-sample-timetable.js`——讀 `test/data.js`，產 schema 確認用假資料。
  - `test/fixtures/timetable.sample.json`——產出（**不是**正式的 `docs/data/timetable.json`，
    那要等真實 TDX JSON 才由 `tools/build-timetable.js` 產生，避免假資料被推上 Pages）。
- schema 重點確認：
  - 時間一律存「營運日 00:00 起算分鐘數」，跨夜 >1440（樣本 1288：23:57→0:17 存 1437→1457）。
  - `trains` 是**陣列**、`no` 不唯一（測試資料 114/175/3257 各有 2 腿）→ 前端比對必須用
    「車次＋時間窗」，不能建 `no → train` 的唯一 map。
  - `stops` = `[stationId, arrMin, depMin]`；首站 arr=dep、末站 dep=arr。
  - 新增欄位 `stations[].inStationTable`（§9 原規格無）：`affected-plan.md` §9 說區間下拉
    「只用 Station 表的站」，但 stations 又是「TDX ∪ Station 表」聯集、無從分辨 →
    樣本加此布林標記，下拉取 `true` 的站。正式 `build-timetable.js` 要照做。
  - 「便」後綴正規化：`1288便`→`1288`＋`extraTrain:true`；`270A` 的 A 保留（TDX TrainNo 本就含 A 後綴車）。
  - typeCode 樣本用一般 TDX 慣例（10=自強(電車)、31=區間車、50=區間快）；§9 例的
    「區間快/'10'」疑為筆誤——正式匯入照 TDX 原值帶入，不做映射。
- 內建驗證輸出（呼應 §10 三份報告）：母體覆蓋（unmatched）、站碼 vs KM 排序、跨夜時間、
  端點一致性／時間單調、同車次多腿清單。樣本四項全 OK。

### §16 步驟 2：docs/affected.html 骨架＋表單（✅ 已完成，2026/11/25）

- 新檔：`docs/affected.html`（骨架＋查詢表單）、`docs/affected.css`（桌面優先，權杖與
  styles.css 同套但不載入它）、`docs/affected.js`（步驟 2 範圍：日期列、站下拉、表單驗證、
  查詢佔位；`api()` 已先放好，與 app.js 同 text/plain 模式）。
- 站下拉來源：`timetable.json` 的 `stations[].inStationTable === true` 子集（照 §9），
  排序用 `pos`；預設 彰化→嘉義。假站「林內」（inStationTable:false）正確被排除。
- cache-busting：`data/timetable.json?v=<config.js 的 TIMETABLE_VERSION>`；未設定時不帶參數。
  `tools/build-timetable.js`（步驟 8）重新產生時要同步更新 config.js 的 TIMETABLE_VERSION。
- 煙霧測試：本機 node 靜態伺服器（/data/timetable.json 映射到 test/fixtures 樣本）＋
  headless Chrome --dump-dom，日期列／下拉／ttMeta／預設值全過。

#### 新環境教訓（headless Chrome 對 http://localhost）

1. **本機有系統代理**：headless Chrome 連 `http://127.0.0.1:port` 會被代理攔走，
   `--dump-dom` 輸出 0 bytes（無任何錯誤訊息）。**必須加 `--no-proxy-server`**。
2. **PowerShell 5.1 的 `>` 重導向 chrome stdout 會得 0 bytes**（pipe 反而正常）；
   重導向一律用 `cmd /c '"...chrome.exe" ... --dump-dom URL > file 2>&1'`（raw bytes，
   UTF-8 不經解碼）。讀檔比對用 `[IO.File]::ReadAllText(path, [Text.Encoding]::UTF8)`。

### 待使用者提供（步驟 8 前）

- ~~TDX 定期時刻表完整 JSON（§8.1）~~ ✅ 已提供（2026/11/25，`docs/1161125GeneralTrainTimetable.json`）。
- `Schedule_S` 完整 CSV 已提供（2026/11/25，repo 外：`佳合資料夾\道路駕駛路線\班表查詢 - Schedule_S.csv`；
  219 列、190 班次列、A/B/C 三組、147 車次、20 站）。

### §16 步驟 3～8：功能實作完成（✅ 2026/11/25，測試全過）

- **真實資料偵察結論（定案依據）**：
  - TDX JSON 954 車次、車次號不重複、240 站（0900–7390）、`TrainTypeCode` 實際值 6=區間(695)、
    10=區間快(91)、11/2/3/1/4=各型自強/普悠瑪/太魯閣；`EffectiveDate/ExpireDate/SrcUpdateTime` 在頂層。
  - TDX **沒有**任何字母後綴車次。CSV 的 A/B 後綴（115A、156B、3271A…）是**折返續開腿**，
    基數車在 TDX 是反方向／另一班 → **不可**自動退基數，進 unmatched 人工補（`tools/timetable-overrides.json`）。
  - `便` 後綴去後全吻合、`3148(3146)`→3148 去括號吻合 → 正規化規則：原樣 → 去「便」 → 去括號（不做 A/B 剝除）。
  - 跨夜格式：TDX 全 `HH:MM`（無 24:xx），跨夜＝後站時間 < 前站時間（+1440 累計）。
  - 站碼排序 vs Station 表 KM：19 站全部一致（內插基礎成立）。
- **`tools/build-timetable.js`**（步驟 8 工具，先做因為真實資料齊了）：
  - 輸入 `--csv`＋`--tdx`，輸出 `docs/data/timetable.json`（壓縮單行，145KB，122 車次／150 站）＋
    `tools/reports/{unmatched,build-report}.txt`（.gitignore 排除）。
  - 會自動更新 `docs/config.js` 的 `TIMETABLE_VERSION`（cache-busting；注意原 config 最後一個屬性
    沒有逗號，插入時要補——已修）。
  - 支援 `--overrides`（人工補對照合併；範本 `tools/timetable-overrides.example.json`）、
    `--kms`（`tools/station-kms.json`，站碼 vs KM 驗證）。
  - 實測：129 唯一車次字串 → 122 匯入、unmatched 18、時間比對 0 不一致、班次列覆蓋 89%。
- **`docs/affected-core.js`（新增，純邏輯）**：L1 traverseSection（進入端＝先遇到站、進入＝開車、
  離開＝到達；端點不停靠→站序位置內插 `P開車 + 比例×(Q到達−P開車)`）、L2 classifyRider
  （下車站序 ≤ 進入端→未受影響；上車站序 ≥ 離開端→boarding；其他→alighting）、L3 bufferCheck/buildChain
  （samecontinue/crossnight/difstation/lasttrain 四種邊界）。瀏覽器掛 `window.AFFECTED_CORE`、
  Node 直接 `module.exports`——§14 的 14 案例全在 Node 測。
- **`docs/affected.js`（步驟 3–6）**：bootstrap＋staffSchedule（10 人/批、並行 4、真實 114 人＝12 批約 15 秒，
  頁面開啟即背景預載）→ 母體＝當日班表出現的車次（正規化後）∩ timetable → L1 篩選 → L2 對人 →
  L3 影響鏈。延誤輸入（快速鍵＋5/10/15/30、全部套用／清除）、緩衝即時重算、onlyShort／includePass、
  localStorage 情境（換天重置）、CSV（BOM＋CRLF）、列印（@page A4 landscape）。
  無時刻表車次在警告盒列出**原始車次字串**（如 `3292B便`）。
- **測試（步驟 7）**：
  - `test/run-affected.js`：57 項全過（§14 的 14 案例＋內插極值／臺台正規化／數字邊界）。
  - `test/run-affected-page.js`：組測試頁（CSS/core/affected **全內嵌**）＋合成 fixture（虛構姓名，
    日期依執行日動態算）＋fetch mock＋34 項 self-test → headless Chrome `AFF PAGE ALL PASSED`。
  - 真實資料煙霧測試：本機靜態伺服器＋真實 API fixture（存 %TEMP%，**不進 repo**——真實車長姓名是個資）
    → 2026/11/25 彰化→嘉義 14:00–16:00 篩出 18 車次／22 車長／23 鏈、警告盒列 18 個無時刻表車次。
- **剩餘（人工）**：補 `tools/timetable-overrides.json`（18 筆）→ 重跑 `build-timetable.js` →
  commit → push Pages → 瀏覽器實測 affected.html。

#### 新環境教訓（2026/11/25，affected 實作期）

0. **2026/11/26 使用者回報三項已修**：起訖站下拉鎖定（populateStations 忘記解除 disabled）；
   車次列車長姓名可點 → 跳影響鏈該區塊＋閃爍標示（被 onlyShort 過濾時自動解除）；
   字體排版整體放大（基準 15px、表格 15px、統計 24px、版面 1200px）。
   **區間下拉定案變更**：改用時刻表主線站（基隆 0900～枋寮 5120，131 站），
   不只用 Station 表的 20 站——§9 的「下拉只用 Station 表」規則被取代。
1. **PowerShell 5.1 不支援 `&&` 串接**（ParserError）；內嵌 `node -e "..."` 一逗號引號就爆——
   多行 Node 腳本**一律寫檔再跑**，別用 `-e` 內嵌。
2. **測試頁的 `<script src>` 相對路徑**以測試頁所在目錄解析——測試頁放 `test/` 就找不到 `docs/` 的
   core/affected.js → 頁面整個沒啟動（且 `__ERRORS__` 是空的，因為 404 不算 JS 錯誤）。
   組測試頁時 CSS/JS **全部內嵌**最穩。
3. **dump-dom 的 selftest 斷言**：selftest 的 `<div id="selftest-summary">` 模板字串也出現在
   script 原始碼裡，regex 要錨定「數字 PASS / 數字 FAIL」的渲染版，`<pre>` 取最後一個。
4. **「全部套用延誤」會連下一班一起延誤**——緩衝公式「下一班出發含自身延誤」會把效果吃掉
   （301 +10、303 也 +10 → 緩衝不變）。測試情境要只延誤本班。
5. **`applyAll`／延誤是 per-train 單一值（覆蓋不累加）**＝「多筆延誤取 max 不取 sum」的 v1 實現。
6. 真實資料裡同一車長會在**同一查詢的多個車次**受影響（如小林 301/303 各一條鏈）——
   鏈數 ≥ 車長數是正常現象（鏈＝(車長，車次) 對）。
7. **`git commit -m "中文"` 會被 PowerShell 以 Big5 傳參**→ 儲存的訊息亂碼（git log 與 %B 讀出都是）。
   中文 commit 訊息一律：Node 寫 UTF-8 無 BOM 訊息檔 → `git commit -F <file>`（amend 同理）。
   驗證用 `git cat-file commit HEAD` 再以 UTF-8 解碼（PowerShell `>` 重導向會轉 UTF-16，別用它驗）。

---

## 8. 2026/11/27：受影響列車「方向＋列車過濾」修正（使用者回饋）

**回饋**：彰化–嘉義 14:00–16:00 雙向，554 不應出現——A車長只便乘潮州→屏東，彰化–嘉義與他無關，
後續也沒有值乘車長；且列車列出邏輯應是「先依區間＋時段篩車，再配對母體車長」。

**根因**：`traverseSection` 用**全車首末站**判方向（`stopPos[n-1] > stopPos[0]`）。554 停靠序
潮州(123)→…→嘉義(81)→彰化(65)→…→七堵(3)→瑞芳(147)→花蓮(135)，首末 123→135 被判「南下」，
但彰化–嘉義這一段實際是**北上**；`classifyRider` 再用錯的方向回推進入／離開端，
把 554 的便乘腿誤判成 boarding → 長出假的 554→134 影響鏈。

**修改**（只動 `docs/affected-core.js`、`docs/affected.js`＋測試＋文件；GAS／10 個 action／timetable.json 不動）：
- `traverseSection`：回傳 `enterPos`/`exitPos`，`south = enterPos < exitPos`（**區間進出端站序**，非全車方向）；
  一端不停靠時誰先到改用**時間比**（停靠端比開車時間、非停靠端用內插值——折返時站序不可靠）；
  `fromId === toId` 直接 null。
- `classifyRider`：直接用 `tv.enterPos`/`exitPos`（舊呼叫端沒有才 fallback 用 `tv.south` 回推）。
- `computeResults`：L1→L2 後若全車 `riders` 都 `affected=false` 且無 `unknownStation` → **整列不列**
  （不顯示「（無）」）；`checkTimeMismatch` 移到過濾後（只警告列出的車次）；`crewCell`／CSV 的「（無）」移除。
- 指定車次：新增 `legSouth`（每腿用該腿上下車站序判方向，不用全車首末站）；
  `renderTrainLegs`／`exportTrainCsv` 每腿顯示自己的方向，多腿不同向摘要「多方向」
  （新增 `dirLabel`/`legsDirLabel`）。

**測試**：`test/run-affected.js` 101→**126 項**（新增案例 19～22：554 形狀折返、一端不停靠時間比、
同站 null、反向折返鏡像）；`test/run-affected-page.js` 63→**64 項**
（fixture 加 401＋阿明——唯一車長在進入端前下車 → 401 整列不列，S03 車次 meta 10→11 筆、S06b）。
兩套全過。**以真實 API 驗證**（2026/11/27 彰化→嘉義 14:00–16:00 雙向）：**17 車次**（原 18），
554 消失、134 保留（世富 屏東→嘉義＝alighting，影響鏈只剩 134→當日最後一班）。

**文件**：`affected-plan.md` §3／§5 Step 2、3／§5.5-6／§13／§14／§16 步驟 10；
`AGENTS.md` 受影響列車節新增「方向」「全車無受影響→整列不列」「指定車次方向」三條＋測試項數更新。

**剩餘（不變）**：人工補 `tools/timetable-overrides.json`（18 筆）→ 重跑建置 → push Pages 上線；
本次改動也需 push `docs/` 上 Pages 才會生效（GitHub Pages source = `main` + `/docs`）。

---

## 9. 2026/11/30：查詢結果圖表（2 筆以上，前端 only）

**範圍**：只改 `docs/app.js`、`docs/styles.css`、`test/build-preview.ps1`。GAS／10 個 action／CORS 模式／affected 頁全部沒動。

**行為**：
- 查詢（班表頁籤）2 筆以上（2+ 姓名或 2+ 車次）→ 預設圖表；單筆維持清單、無切換控制項。
- 姓名查詢控制項 `[圖表][清單]`；車次查詢 `[接力鏈][時間帶][清單]`（預設接力鏈）。切換只重繪不重查。
- 姓名圖表：每人一列（左列姓名＋群組），綠=值乘、藍=報到、黃=中場、灰=後整、紫=跨夜；放假整列淡藍、無班表灰色、查無也保留一列。點整列 = `open-staff-day`。
- 車次接力鏈：每列一個實際車號（站名節點＋車長線段＋時間），依 matched startMs 排序；交接站相同且時間相接→實線「交接 · 站名」、空檔→虛線「空檔 N 分」、重疊→紅線「重疊 N 分」、交接站不一致→⚠。只畫值乘段（卡片下方註明），點段 = `open-staff-day`。
- 車次時間帶：每列一個車次（badge＋方向，沿用 `trainDirection`；多腿不同向→多方向），bar=值乘段、bar 內放車長（寬度夠才顯示）、交接點垂直刻線、空檔虛線、同車次重疊分層紅框不遮蓋、點 bar = `open-staff-day`。
- 多天查詢：圖表上方日期 chips 一次看一天（`search.chartDate`）；清單仍顯示全部天數。
- 時間軸：營運日 00:00（`+08:00`）起算分鐘數，跨夜 >1440 刻度標 `+1`；union 範圍 ±30 分 padding、最小 4 小時窗口；今天有「現在」垂直線。
- **多筆姓名查詢一律用 `mode:'detail'` 抓資料**（圖表需要完整 segments），但 `snap.mode` 保留使用者選擇；清單渲染時若 `snap.mode==='simple'` 由前端 `staffSimpleView()` 過濾成只剩 `kind==='train'`（維持精簡行為）。**注意：`snap.mode` 是查詢當下的快照**——先查詢再切精簡不會回溯過濾，與單筆行為一致。
- 查無的車次／車長：圖表列出「查無」列或「未命中車次」note，不靜默消失。

**state 新增**：`search.view`（'chart'|'list'）、`search.chartDate`、`search.trainView`（'chain'|'time'）。
**action 新增**：`set-search-view`、`set-train-view`、`set-chart-date`（只 `renderSearchResults()`）。
**重構**：`staffResultsHTML`/`trainResultsHTML` 拆成外層 wrapper ＋ `*BodyHTML`（multi 時 wrapper 統一放 toggle，圖表／清單內容分支）——**教訓：toggle 若只放在圖表分支，切到清單後就回不去了**（首次實作踩過，UI test 抓到）。

**測試**：`test/build-preview.ps1` UI self-test 68 → **149 項**（新增單筆無切換、多人預設圖表、放假/查無/無班表列、切換往返、精簡模式、日期 chips、接力鏈交接/空檔、時間帶方向/刻線、跨夜 +1、data-action 屬性、A/B 後綴（270A+270 同查不重複不硬接）、同名不同群組、空資料（姓名/車次全查無）、跨夜負時間（前一天 bar、軸標 -1）等；重疊/無縫交接/交接站不一致/同名不同群組/負時間用**測試內注入假 fetch 回應**覆蓋，不動 `test/data.js`）。既有 2 個斷言因「多筆預設圖表」強化（先驗圖表再切清單驗原內容），無削弱。
另加：每個圖表情境後 `noOverflow()` 檢查 `documentElement.scrollWidth`（500×900）；結尾斷言 `__ERRORS__` 為空（無 console 錯誤）；unhandledrejection 立即寫入 `document.title`（含 stack 前 4 行）——**async self-test 中途拋錯時 title 不會停在預設值**，診斷必備。
（2026/11/30 驗收：grep title 找「ERRORS:」會誤中嵌入腳本源碼字串，要比對 `<title>` 標籤內容。）

**結果（2026/11/30 驗收重跑）**：`node test\run.js` 48 題（與 baseline 差異僅既有的「（LIFF）」文案 27 行）、`run-api.js` 24/24、UI **149/149**、`run-affected.js` 126/126、`run-affected-page.js` 64/64；不帶 `#test` 的真實頁面流程無 console 錯誤（diag：vw=500 shell=485 body=485）。

**已知限制／未做**：人×日矩陣（第二階段）；時間帶空檔虛線無「N 分」標籤（接力鏈才有）；同名不同群組已用假回應測過（實際 Staff 資料無同名案例，加資料會動到 LINE 診斷回覆 baseline）。

---

## 10. 2026/11/30（二）：圖表改垂直時間軸＋車次標示抵達站（使用者回饋）

**起因**：橫式 Gantt 在 500px 手機上時間軸只有約 370px，多人查詢時上方刻度文字互相推擠。

**改法**（只動 `docs/app.js` 圖表渲染區塊＋`docs/styles.css` 圖表樣式；資料來源、點擊行為、domain 計算不變）：
- 人員時間帶／車次時間帶改**垂直**：時間往下走（上=早、下=晚），左側 48px 刻度欄，每人／每車次一**欄**（`.gantt-row`→`.vcol`、`.gantt-axis`→`.vgutter`、`.gantt-now`→`.vnow`；`ganttRowHTML`→`ganttColHTML`＋`ganttHeadHTML`）。
- **刻度不再擠**：步進由「相鄰間距 ≥45px」反推（取代寫死的 30/60/120/180 四檔）；新增**上下邊界刻度**（軸端必標，跨夜 +1／前一天 -1 才一定看得到），邊界與步進刻度 <45px 時**以邊界取代步進**（教訓：只「跳過太近的邊界」會殘留 27px 小間距，必須反向取代）。
- 比例固定 0.6px/分（24h≈864px 直向捲動）、短班自動放大、**最小圖表高 280px**（取代橫式「最小 4 小時窗口」；上限 1.2px/分）。
- **→抵達站**（使用者要求）：時間帶欄頭＝車次 badge＋`→抵達站`＋方向（抵達站取最後一段的迄站）；人員圖表的車次 bar 高 ≥30px 時第二行標 `→抵達站`（≥14px 只標車次，短班只畫色塊）。接力鏈本來就有站名節點，不加。
- 放假／無班表／查無改整欄直排帶（`writing-mode: vertical-rl`）；「現在」改水平線＋刻度欄內時間標；重疊分層改欄內左右分位；空檔虛線改直向。
- 人員欄頭也帶 `open-staff-day`（點姓名一樣開當日班表）；查無欄的姓名在欄頭（**斷言要查 `.vcol-head`，不是 `.vcol`**——首次實作踩過）。

**測試**：UI self-test 149 → **156 項**（選擇器改名＝行為改變，非放寬；新增：每人／每車次一欄、欄頭抵達站、bar 第二行抵達站、刻度間距 ≥45、短班最小高 280）。途中抓到 2 個問題：查無欄姓名位置斷言過時、負時間情境 step=90 時負區無步進刻度（→邊界刻度修正）。
**結果**：run.js 48 題、run-api.js 24/24、UI **156/156**、run-affected.js 126/126、run-affected-page.js 64/64。

**已知限制**：10 人以上欄寬約 44px（姓名靠 ellipsis，未做欄內横向捲動）；接力鏈維持直式堆疊未改。

---

## 11. 2026/11/30（三）：改回水平＋每小時放大刻度＋圖表內横向滑動；預設清單（使用者回饋）

**起因**：垂直版看得到全部但掃視方向不直覺；使用者要水平＋放大小時刻度，寬度靠「往右滑」解決，並把**預設改回清單**。

**改法**（`docs/app.js` 圖表渲染＋`docs/styles.css`；資料來源、→抵達站、點擊行為不變）：
- 時間帶改回**水平**（每人／每車次一列，`vcol/vgutter/vnow/vband`→`gantt-row/gantt-axis/gantt-now/gband`；`ganttColHTML/ganttHeadHTML`→`ganttRowHTML`）。
- **每小時一格刻度**、字級 8.5px→**11px**；每小時步進天然涵蓋負區（前一天 <0 標 -1），垂直版的「邊界刻度取代」邏輯整組移除。
- **圖表內横向滑動**：`.hchart{overflow-x:auto}`＋`.hchart-inner` 明確寬度（labelW＋軌道寬）；軌道寬＝span×比例，**0.8px/分（48px/小時）起跳、短班自動放大填滿可用寬（`clientWidth-160`、下限 300px）**；名稱欄 `position:sticky; left:0` 固定（白底＋右側陰影），滑動時對照不被滑掉；每小時淡格線畫在各列軌道內（bar 之下）。
- bar 兩行文字門檻改看**寬度**：bar 寬 ≥40px 才顯示（車次／車長；人員車次 bar 加 `→抵達站` 第二行；lane 分層時 lanePx<14px 不顯示文字）。gtrack 高 30px。
- **預設清單**：`runSearch` 成功後一律 `view='list'`；2 筆以上保留切換控制項（`set-search-view`／`set-train-view`）。
- 測試：UI self-test 156 → **160 項**（選擇器隨行為改回；新增：預設清單×3、sticky 名稱欄、長班可滑動（scrollWidth>clientWidth）、短班軌道 ≥300px、每小時刻度間距 ≥45px；實測 47px／66px）。

**結果**：run.js 48 題、run-api.js 24/24、UI **160/160**、run-affected.js 126/126、run-affected-page.js 64/64。

**已知限制**：比例在渲染當下以 `documentElement.clientWidth` 估算可用寬，轉向／縮放視窗後需重新查詢或切換檢視才會重算；10 人以上姓名靠 ellipsis。

---

## 12. 2026/11/30（四）：查詢圖表功能整組移除，回復清單版（使用者決定）

**決定**：圖形化結果（人員時間帶／接力鏈／時間帶、切換控制項）全數下線，查詢結果回到**純清單**（與 384c967 之前的行為相同）。

**移除內容**（`docs/app.js`、`docs/styles.css`、`test/build-preview.ps1`）：
- state：`search.view`／`search.chartDate`／`search.trainView`；action：`set-search-view`／`set-train-view`／`set-chart-date`。
- 圖表渲染整段（chartDayStartMs…ganttChartHTML、staffChartHTML、chainChartHTML、trainTimeRows 等）與相關 CSS（`.hchart`／`.vchart`／`.gantt-*`／`.chain-*`／`.chart-*` 全組）。
- `staffResultsHTML`／`trainResultsHTML` 合併回原單一函式（移除 wrapper＋Body 拆分）。
- 多筆姓名查詢恢復送 `mode: s.mode`（移除「多筆強制 detail」與前端 `staffSimpleView()` 過濾）。
- 測試：移除全部圖表／邊界測試，兩個既有斷言還原原版文案（`多人班表命中`／`多車次反查命中`）；UI self-test 回到 **68 項**（與 8203460 原版 ok() 數一致，diff 僅剩 unhandledrejection 診斷改良——該項保留）。

**保留**：`unhandledrejection` 立即寫入 `document.title`（含 stack）的測試頁診斷改良（與圖表無關、日後除錯有用）。

**結果**：run.js 48 題、run-api.js 24/24、UI **68/68**、run-affected.js 126/126、run-affected-page.js 64/64；組出的預覽頁 DOM 無任何圖表殘留（hchart/vchart/gantt/chain-leg 皆無）。

**歷史**：圖表功能的三個版本（384c967 橫式、e415650 垂直、31b916e 水平滑動）保留在 git 歷史，日後若要重做可參考。

---

## 13. 2026/12/07–12/09：受影響列車（`docs/affected.html`）v2 精進（270 修正 ＋ Stage 1–4 全部完成；待確認後 commit／push）

### 13.1 目前工作目錄與 Git 狀態

- **基準 HEAD**：`d8f0a31`（`Code.gs：移除診斷／檢查、重寫教學含機班、「班表」改「上班」並排除機班`）
- **尚未 commit／push 的 6 個修改檔**（均已確認為 UTF-8 無 BOM）：
  - `docs/affected-core.js`
  - `docs/affected.css`
  - `docs/affected.html`
  - `docs/affected.js`
  - `test/run-affected.js`
  - `test/run-affected-page.js`
- **後端 `.gs` 完全未更動**（10 個凍結 `apiCall` action 零變更，無需 `clasp push`）。
- 若要 commit 本輪成果，請務必將訊息寫入 UTF-8 無 BOM 檔案後用 `git commit -F <file>`（避開 PowerShell 5.1 編碼問題）。
- 完整設計提案另存於對話 artifact：`C:\Users\User\.gemini\antigravity\brain\7185052e-3d45-435c-b406-e53a5691c679\affected_v2_proposal.md`。

### 13.2 使用者拍板的 v2 範圍與業務規則（新對話務必沿用）

- **總體方向**：將使用者 4 大需求（班表系統整合、停駛/折返、車長拖曳調度、TDX 即時連線）與營運構想 **#1、#2、#3、#7** 整合，拆為 **4 個純前端階段**（由改動最小到最大依序推進，不改 GAS 後端）。
- **嚴守之業務與文案規則**：
  1. **`日管` / `日內`（含舊稱 `副座` / `助理`）屬內勤人員，嚴禁列入待機或可調派名單**；亦排除 `機班`。
  2. 班名含 `預備` / `待命` / `待機` 一律統一命名為 **`待機`**，且支援主管**手動新增／刪除**待機人員。
  3. **TDX 目前無金鑰** → 走**訪客模式（Guest Mode）**瀏覽器直連，預留 `CFG.TDX_PROXY_ACTION` 供日後接 GAS 代理。
  4. **文案鐵則**：介面一律用「乘務區段」（絕不用「腿」）、用「緩衝時間」（不用「接駁」）、用「待機」（不用「預備/待命」）。
  5. **介面風格**：延續使用者拍板之降噪原則（主畫面只凸顯異常與關鍵動作，次要設定與詳細資訊收進抽屜或彈窗，絕不製造假紅警示）。

### 13.3 本輪已完成項目（✅ 已驗收通過）

#### A. 車次 270（嘉義→花蓮）跨東部幹線方向與插值 Bug 修正
- **根因**：TDX 西部幹線站碼由北往南遞增（`0900` 基隆 → `0930` 七堵 → `4080` 嘉義 → `5120` 枋寮），東部 `7xxx` 由花蓮（`7000`）遞增至暖暖（`7390`）並於 `0920` 八堵銜接。原單軸 `pos` 排序把 `7xxx` 排在枋寮之後，造成 `七堵(3) → 頭城(144)` 跨線時 `interpolateAt` 誤掃南台灣車站判為南下（`south=true`），`legSouth` 亦誤把 `嘉義→花蓮` 判成逆向。
- **修正**：`docs/affected-core.js` 新增北迴銜接與展開邏輯（`isEast7Station`、`isWestCorridorStation`、`isNorthJunctionHop`、`hasNorthJunction`、`hasSouthLinkOnly`、`northUnwrapPos`、`isBetweenNorthJunction`、`segmentSouth`）並修正 `interpolateAt`、`passInfo`、`traverseSection`、`classifyRider`；`docs/affected.js` 的 `legSouth` 改呼 `CORE.segmentSouth`。
- **實測**：對真實 `docs/data/timetable.json` 西部 131×131 站對驗證，270 誤判南下由 **4,704 筆 → 0 筆**，`segmentSouth('4080', '7000') === false`（順向北上）。

#### B. Stage 1：TDX 訪客即時同步 ＋ 雙軌鎖定 ＋ `#7` 外部跨區入站風險 ＋ `即時異常` 模式
- **TDX CORS 實測通過**：瀏覽器直連 `https://tdx.transportdata.tw/api/basic/v3/Rail/TRA/TrainLiveBoard?%24format=JSON` 回 `HTTP 200` 且帶 `Access-Control-Allow-Origin: *`。訪客額度約 20 次/日/IP → 預設手動觸發同步、顯示當日呼叫次數與 `429` 優雅提示，並保留定時同步設定（存於彈窗）。
- **雙軌鎖定**：TDX 自動帶入標記 `📡 TDX`，主管手動改過誤點則鎖定為 `🔒 手動`，後續 TDX 同步不覆蓋手動值（可一鍵解鎖）。
- **`#7` 外部跨區入站風險**（`scanExternalInboundRisks`）：主動掃描非本次事故區間內、但 TDX 已誤點且會撞進受影響接力鏈的外部車次，於頂部告警列提示。
- **第 3 查詢模式 `即時異常`**：不指定事故站／區間，直接列出目前 TDX 即時誤點車次與受影響接力鏈（含 `formatDispatchReport` `mode: 'live'`）。

#### C. 介面降噪與視覺層級重整（使用者確認「OK」）
- **雙欄精簡**：保留精簡雙欄式，右側顯示全部接力鏈，但**正常（`sev-ok`）接力鏈折疊為極淡單行純文字**（移除卡片框、左側色條與 `.chain-meter`）。
- **查詢表單自動收合**：查詢完成後 `#formCard` 自動折疊為單行可點開的 `#formSummaryBar`（附 `#btnCopyReportHead` 快速複製回報）。
- **資訊層級**：頂部 TDX 簡化為單一膠囊 `[● 同步 TDX | 設定 ▾]`；KPI 改為左側 `趕不上`／`緩衝不足` 主視覺、右側淡化總車次／車長數；移除正常列假紅 `.badge.hot`（改 `.status-quiet`，若已有紅／橘緊急衝擊則隱藏前綴）；單列 `+5/+10/+15/+30` 快捷鍵預設隱藏，僅 focus `.delay-wrap` 浮出；批次延誤收進 `批次延誤 ▾` 彈窗並按需顯示 `清除延誤`；`#warnBox` 移除工程路徑字眼 `tools/timetable-overrides.json`。

#### D. Stage 2：全日班表抽屜 ＋ 跨日隔日首班 ＋ `#1` 在途／待發可攔與通知勾選 ＋ `待機`／空檔人力池
- **資料抓取與快取**：`loadCrewSegments` 改以同一 `staffSchedule` 批次查 `[today, tomorrow]` ＋ 平行 1 次 `allSchedules`，保留 `report`/`train`/`rest`/`post`/`overnight` 類型；加入 10 分鐘 `sessionStorage` 快取（key: `crew-schedule:affected-crew-cache:v1`，`mock://local` 略過）與 `重新載入班表` 鈕。
- **核心純函式（`docs/affected-core.js`）**：`isExcludedDispatchGroup`、`isStandbyLabel`、`extractAutoStandby`、`findAvailableCrew`、`classifyDutyPhase`、`buildFullDayTimeline`。
- **滑出抽屜**：
  - `#crewDrawer`：點擊任一車長姓名開啟，呈現該員當日完整多跳乘務時間軸＋**隔日首班車預覽**。
  - `#resourceDrawer`：依站別篩選可調派人力（自動抓取 `待機` 人員且嚴格排除 `日管`/`日內`/`副座`/`助理`/`機班`、班中空檔 `rest` 人員、以及每日 `localStorage` 持久化的手動新增／移除 `待機` 人員）。
- **`#1` 在途／待發可攔與通知勾選**：標示列車／車長為 `在途` 或 `待發可攔`；每筆附 `☐ 未通知` ↔ `☑ 已通知 HH:MM` 切換與 `未通知` 篩選膠囊。
- **踩坑備忘**：`notifyKey` 不可含 `\u0000`（NUL）塞入 HTML `data-notify-key`（HTML5 parser 會轉成 U+FFFD），已改用 `'||'` 分隔。

#### E. Stage 3：處置模擬（`#2` ETR 階梯推演 ＋ 停駛／折返 ＋ `#3` 南北分拆特開 ＋ 滯留站與 `🔴 人車異地`）
- **核心純函式（`docs/affected-core.js`）**：`estimateStationTime`、`computeEtrDelays`、`findTurnbackSource`、`computeTurnbackPlan`、`evaluateRiderDisposition`、`summarizeDisposition`，並升級 `buildChain`、`buildFullDayTimeline`、`formatDispatchReport` 完整支援 `locmismatch`（`🔴 人車異地`）、`nextcancelled`、`exempted_ok` 與處置摘要。
- **`#2` ETR 搶通階梯推演**：收於操作列 `搶通推演 ▾` 彈窗（`#etrPop`），輸入預計搶通時間 (24H) 與放行間隔（預設 8 分、快捷 `5/8/10` 分、支援單線輪流／雙線分向），跳過全停／折返車次、尊重 `🔒 手動鎖定`，延誤來源標籤優先序 `🔒 手動` ＞ `⏱ ETR` ＞ `📡 TDX`。
- **單車處置抽屜 `#dispDrawer`**：支援 `正常開行`、`全停／區間截短（行駛至站止或改由站始發）`、`折返改開回頭車（去回成對連動、計算整備與預估發車時間並顯示就地改開提示）`、`#3 南北分拆特開（獨立實體計算，特開側準點 +0 絕不誤判趕不上，含跨分拆站截斷）`；均持久化於當日 `localStorage`。
- **滯留站與 `🔴 人車異地`**：主表、影響鏈、KPI（`含人車異地 N`）、全天勤務抽屜 `#crewDrawer`、CSV 匯出與 LINE 複製通報全數連動。

#### F. Stage 4：車長調度工作台 ＋ 雙帳連動「漏派防呆四道防線」＋ LINE 派令複製
- **核心純函式（`docs/affected-core.js`）**：`makeStaffKey`、`makeSegId`、`computeDispatchLedger`（雙帳守恆引擎：帳 A `🚨 車次漏派帳` 檢核三條件＋折返重錨段＋分拆獨立側；帳 B `🟡 車長滯留／斷鏈帳` 多跳後續班表重算含全停後第 3 趟歸隊）、`rankDispatchCandidates`（優先序：①同站折返／停駛滯留車長 → ②同站 `待機` 人員 → ③同站班中空檔 `rest` 人員，嚴格排除 `日管`/`日內`/`副座`/`助理`/`機班`）、`formatDispatchOrder`。
- **車長調度工作台 `#workbenchModal`**：支援 **HTML5 拖曳＋點擊** 雙模式，涵蓋單段代打（`cover`）、兩人後續互換（`swap_tail`）、折返改開回頭車（`turnback_assign`）、復原（Undo）與單筆撤銷，並持久化於當日 `localStorage`。
- **四道漏派防線**：① 每次處置／延誤／拖曳即時重算雙帳；② 頂部常駐 `#ledgerStrip` 顯示 `🚨 漏派 N 趟`／`🟡 滯留／斷鏈 M 人` 膠囊與頂部 `#btnWorkbench` 計數；③ 拉走某車長導致原本班表開天窗時立即顯示 `#wbDominoAlert` 骨牌提醒；④ 按下 `複製調度派令` 前執行總檢核，仍有未補派缺口時彈出 `#auditModal` 攔截確認視窗（可返回工作台補齊或主管確認強制複製）。
- **`#1` 通知連動**：凡班表經調度異動的車長，自動重設為 `☐ 未通知` 並於 LINE 派令末段列出待聯繫名單。

#### G. 介面大瘦身與操作合一（使用者回饋重構，2026/12/09）
- **雙色紀律降噪**：全頁只留「紅（待補派／開天窗）」、「橘（緩衝偏緊）」兩種警示色；其餘所有標籤（`TDX`、`手動`、`ETR`、`便乘`、`特開+0`、`末班`）全退為淡灰純文字，移除花色漸層與多色徽章。
- **消除重複層與操作合一**：
  - 頂部只留 `同步 TDX`、`待機名單`、`⚙`；4 張大 KPI 卡＋獨立雙帳條＋多處複製鈕合併為**唯一 1 條重點狀態列**（`待處理 N`、`緩衝偏緊 M`、統一 `複製派令／通報` 與 `↩ 復原`）。
  - 左欄精簡為 4 欄（`車次`、`區間／時間`、`延誤(分)`、`車長`），拿掉重複狀態欄，改以紅／橘圓點提示；`搶通推演` 與 `批次延誤` 合併為單一 `批量模擬 ▾`。
  - **砍掉獨立工作台全螢幕彈窗**：右欄卡片直接內嵌優先排序前 2 名推薦人選一鍵指派／拖曳（＋ `更多／互換` 展開），正常銜接預設摺疊於底部 `ok-collapse`。
  - 單車處置抽屜精簡為 3 句現場語言：`整班停駛`、`截短／折返`（回頭車留空＝單純截短）、`南北分拆特開`。

### 13.4 本輪最新測試結果（全數通過）

```powershell
Set-Location 'c:\Users\User\Documents\預設專案'
node test\run-affected.js        # 236 / 236 PASS（核心引擎零破壞）
node test\run-affected-page.js   #  59 /  59 PASS（Headless Chrome，完整涵蓋瘦身 UI 與 Stage 1–4 流程）
node test\run-api.js             #  24 /  24 PASS（後端未動）
```

> 備忘：Chrome `--screenshot` 在此環境無輸出檔，視覺與 DOM 驗證請以 `test\run-affected-page.js`（`--dump-dom`）與 CSS/DOM 檢查為主。

---

### 13.5 交付狀態

- ✅ Stage 1–4、270 跨線修正與極簡雙色 UI 重構皆已通過全套測試並推上 `origin/main`（GitHub Pages）；後端 `.gs` 零改動，無需 `clasp push`。
