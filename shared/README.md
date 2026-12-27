# shared

各頁面共用的腳本與樣式。遊戲頁用相對路徑引用這裡，不要把同一份邏輯再複製進遊戲資料夾。

功能頁在 `<head>` 先載入 `require-student.js`。驗證通過後，它才依序執行標成 `type="application/x-webgame-script"` 的腳本（一律用 `data-src` 指到檔案）。驗證完成前頁面不可見、不可操作。這個分頁有登入時，驗證的同時就用 `<link rel="preload">`（module 用 `modulepreload`）平行下載全部腳本，驗證通過才照順序執行；沒有登入、或登入的模式不符時一支都不下載。任何一支載不到就導回登入頁；只用來加速的（`prefetch.js`、`tutorial.js`）標 `data-optional`，載不到就跳過。module 會 import 的檔案（含再往下 import 的）列在同一個標籤的 `data-imports`，一起先下載，不必抓完一層才發現下一層；增減 `import` 時要跟著改，單元測試（`require-student.test.mjs`）會比對。每次開局都要的圖列在 `data-images`，一樣提前下載；`tests/site/opening-images.spec.mjs` 會比對清單與真正用到的圖。

頁面不寫行內 `<script>`、`onclick` 這類屬性，也不用 `eval`：後端的 Content-Security-Policy 只准執行本站的 `.js` 檔，圖片只准本站、`data:` 與素材平台（規則在 [`backend/csp.json`](../backend/csp.json)，理由見 [`backend/csp.py`](../backend/csp.py)）。要載入新的外部網站時先改那份規則，瀏覽器測試跑在同一份規則下，違反就失敗。

引用這裡的檔案時原始檔不寫 `?v=` 版號（#174、#184）：版號由後端送出 HTML 時依內容自動加上，怎麼快取見根目錄 [`README.md`](../README.md)。測試的假後端不加版號。字型與海報例外：檔名帶內容雜湊，後端回「一年內不必再問」（見下表 `fonts/`、`posters/`）。

## 檔案

| 檔案 | 誰在用 | 做什麼 |
| --- | --- | --- |
| `games.js` | `Select/`、`Teacher_platform/` | 前端唯一的遊戲清單 `WebGameGames`：代號（資料夾名，也是後端的 `gameType`）、畫面名稱、有沒有雙人版。順序就是畫面上的順序。後端的清單在 `backend/games.py`，增減遊戲時兩邊一起改，`tests/unit/games.test.mjs` 檢查代號與有沒有雙人版一致。 |
| `require-student.js` | 功能頁 | 讀 Home 存的登入身分（`login-share.js` 的 `identity()`，格式見 [Home/README.md](../Home/README.md)），檢查角色與模式（單人 1 位、雙人 2 位學生），再用 `GET /api/auth/me` 驗證每個 token。不符回 `Select/` 或 `Home/`。頁面的 `data-mode` 是 `single` 或 `double` 時只收那個模式；`select`（選遊戲頁）或不寫（兩種模式共用的說明頁）兩種都收。遊戲頁在 `data-game` 寫遊戲代號（`DAT`、`DCCS`、`EFT`、`IM`、`TGame`），它設成 `window.WEBGAME_GAME_ID`，`api.js` 拿成績票、`game-lock.js` 取遊戲鎖時讀；選遊戲頁、說明頁、老師平台不寫。驗證通過後在 `<html>` 設 `data-game-mode`（`single`／`double`），說明頁靠它只顯示這個模式的操作說明。頁面要知道誰登入了一律讀 `WebGameAuth`，不直接讀 sessionStorage：`mode`（`single`、`double` 或 `teacher`）；`players()` 是每位學生的 `slot`、`token`、`account`（登入帳號）、`currentDay`（登入時填的第幾天），加上 `/auth/me` 的 `studentKey`、`grade`、`caseId`、`school`；`teacher()` 是老師頁的 `token`、`teacherId`、`teacherName`、`school`；`signedIn` 是這個分頁還有沒有登入（登出或失效清空 sessionStorage 後是 false）。返回 bfcache 或登入到期時重新驗證，等待期間凍結輸入與計時。從 bfcache 返回的那次驗證通過後發出 `webgame:restored` 事件：`pageshow` 當下還沒驗證完，要向後端讀寫的（選遊戲頁補送成績、重讀進度）等這個事件。登入的到期只在這裡算：用 `/auth/me` 的剩餘秒數 `expiresIn` 加上本機收到回應的時間（不受裝置時鐘快慢影響），雙人取較早的，存在 `WebGameAuth.expiresAt`。到期計時每次最多等 15 秒就對一次裝置時間，電腦睡醒後很快就發現已到期。到期時先問後端，還有效（例如別的分頁延長過）就留在頁面；連不上後端時不登出、不離開頁面，30 秒後再問（首次載入與從上一頁返回時連不上，仍導回 `Home/?auth=retry`）。有操作（鍵盤、滑鼠、觸控、捲動）時最多每分鐘送一次 `/auth/heartbeat` 延長登入，雙人兩個 token 都送，每個請求 15 秒逾時。後端說登入已失效（`/auth/me` 或任何 API 回 401）只有一種處理，`WebGameAuth.invalidate()`：向後端登出這組登入的每個 token（雙人時另一位的可能還有效）、刪共用副本、清空 sessionStorage，回 `Home/?auth=expired`，登入頁顯示「登入已失效」。功能腳本還沒載完就開始重新驗證時，`game-runtime.js` 載完那一刻補上暫停，驗證完成才恢復。另外提供原生計時器 `WebGameTimers`（`setTimeout`／`clearTimeout`）：它在 `<head>` 同步執行，比 `game-runtime.js` 換掉計時器早記下，網路請求的逾時、遊戲鎖的心跳這些遊戲暫停時也要照走的計時都用它。 |
| `login-share.js` | 所有頁面（在 `require-student.js` 之前） | 登入身分只經過這裡存取：Home 登入成功時 `save(identity)` 寫進這個分頁的 sessionStorage，`identity()` 讀出來（沒有或壞掉時是 `null`），`tokens()` 是這個分頁與共用副本裡的所有 token（登出、換帳號前全部登出）。同一個瀏覽器的分頁共用一組登入：登入身分另存一份副本在 localStorage，新分頁複製到自己的 sessionStorage；登出、失效或換帳號時，其他分頁回登入頁。只在還有這組登入的分頁開著時共用：每個分頁每 10 秒回報一次，關閉時移除（登入頁存好副本後換到下一頁那次不移除，免得其他分頁在換頁空檔讀到「沒有分頁開著」）；30 秒內沒有分頁回報就不再沿用，整個瀏覽器關掉後下一位要重新登入。超過 3 分鐘沒有分頁回報的副本，在下次有頁面載入時刪除，並向後端登出裡面的 token。登入頁加 `data-restore="manual"`，由 `Home/app.js` 決定要不要直接進入。 |
| `api.js` | 登入、選關、成績 | 登入、查報告、送成績。帶 token 的請求都經過 `authFetch`，後端回 401 就交給 `WebGameAuth.invalidate()`。`fetchRecords({ studentKey, school, token })` 讀一位學生的成績紀錄。`authGetJson(path, token)` 讀一份 JSON，連不上、不是 2xx 或 15 秒內沒讀完都丟出錯誤（老師後台與選遊戲頁的讀取用它）；登入同樣最多等 15 秒。`dayProgress(records, day, games)` 把某一天的場次換成各遊戲 0／50／100 進度（`Select/`、`Teacher_platform/` 共用，`games` 是 `games.js` 的清單或其中幾款）。成績的 `submissionId` 用 `newSubmissionId()`（雙人兩位共用一個，後端用它推導 `pair_id`），裝置說斷線時才取頁面載入時預拿的局，同時確保在背景拿到這一局的成績開局票；`lateTicket` 是存檔時拿不到票後的背景補拿（見下方「成績怎麼送」的「開局票」）。`fetchAssets(game, { player })` 帶該玩家的 token 向後端 `/api/assets/me` 要學生素材（完整網址），回 `{ files, fallback }`：沒登入、失敗或 5 秒逾時時 `files` 是空陣列，`fallback` 是原因（逾時 `asset-timeout`，其他 `asset-unavailable`；查到了是 `null`，老師沒上傳也是），記進成績（見 `assets-used.js`）。 |
| `game-session.js` | 五款遊戲 | 一局的起始關、成績信封、存檔點與離開；規則見下方「中場、離開與後半」，程式只有這一份。`WebGameSession.create({ gameId, lessonId, mode, completedStages, finished?, result })`：遊戲只提供每位玩家打完幾關（`completedStages(index)`）與到某一關為止的成績（`result(index, stage)`：`startTime`、`endTime`、`stats`，動物追擊令與漂浮泡泡另有 `assets`）；`stats` 寫成 `{ correct: 5, levelAccuracy: [1, 0.5] }`，欄位的前綴（`DAT_correct`）與各關正確率的格式（逗號分隔、小數 4 位）由它轉換。學生身分、`mode` 與 `submissionId` 也由它加上，經 `WebGameOutbox.submit` 送出。`begin(stage)` 開新的一局（新的 `submissionId`），`save(index, stage)`／`saveAll(stage)` 送成績，`saveCheckpoints()` 存現在離開該存的那一關，`exit()` 存好再回選遊戲頁，`leave()` 先問再 `exit()`，`saveBeforeReplay()` 用在「再玩一次」，`intermission(stage)` 顯示過關畫面或中場休息。`finished(index)` 只有賽道攔截給（時間到就結束，結束在哪一關就存哪一關），沒給就是打完第 6 關。`startStage()` 決定這一局從第幾關開始：每位學生在同一個課次（登入時填的「第幾天」）、同遊戲、同模式（`single`／`double`）的後端成績都有 stage 3、沒有 stage 4 以上（沒有 stage 的紀錄當成已完成），就回 4，否則回 1。讀報表前先等載入時的補送結束，最多 3 秒（同選遊戲頁，等 `WebGameOutbox.settled()`）：中場第 3 關存檔失敗後重新整理時，補送還沒寫進去就查報表，會從第 1 關開始、那天多一筆第 3 關。讀報表的方式同選遊戲頁，登入的學生讀 `WebGameAuth.players()`；讀取失敗、缺登入資料或查報表超過 5 秒（原生計時器 `WebGameTimers`）都回 1。只在正式開局前呼叫一次：進場自動開始前，或動物追擊令練習完按「進入正式遊戲」時；練習本身與「再玩一次」不呼叫。規則的測試在 `tests/unit/game-session.test.mjs`。 |
| `game-runtime.js` | 遊戲頁 | 驗證、離開頁面或切到別的分頁／App 期間暫停 `setTimeout` 與動畫幀，回來後扣掉這段時間：五款遊戲的關卡時間、反應時間與時長都不含離開的時間。`pause(reason)`／`resume(reason)` 依原因計數，全部解除才恢復；暫停時也要照走的計時用 `require-student.js` 的 `WebGameTimers`（等一件事最多多久用它的 `within(promise, ms, 逾時的值)`）。遊戲時鐘 `now()` 跟著 `performance.now()` 走、扣掉暫停（數值對齊載入時的裝置時間），各遊戲的關卡截止與時長都用它：裝置時鐘中途被調快或調慢（例如 Windows 自動校正）也照實際經過的時間算。`toWallTime(value)` 才用 `Date.now()` 把遊戲時鐘換回裝置時間，給 `startTime`／`endTime`；裝置時鐘被調整超過 1 秒時用調整後的時鐘換算，結束不會早於開始。五款遊戲的成績用 `span(開始, 結束)` 取得 `startTime`、`endTime` 與 `duration`；`mean(反應時間)` 算平均，沒有作答時是 `null`（指令出擊、賽道攔截的平均另外算）。 |
| `audio.js` | 遊戲頁 | 答對／答錯／過關提示音，用 Web Audio 即時產生，不需音檔。Safari 只准在點擊、按鍵的當下啟動聲音，所以每次放開手指或按鍵時先確認已經啟動，不等到要播放。靜音偏好存在 localStorage。聲音鈕用滑鼠或手指點過就放掉焦點，之後的空白鍵、Enter 才會是作答。 |
| `game-lock.js` | 遊戲頁 | 同帳號兩個分頁不能同時玩同一款遊戲：進場向後端取鎖，每 10 秒送心跳（用原生計時器，遊戲暫停時照送），`leaveTo` 離開時釋放；取鎖回應回來前就離開的話，鎖一回來就放掉；從上一頁（bfcache）回到遊戲頁時重新取鎖，確認離開後又按上一頁回來接著玩也一樣（見 `docs/adr/0006-game-lock.md`）。拿不到鎖時的「無法繼續」用 `leave-confirm.js` 的對話框，所以頁面要先載入它。 |
| `leave-confirm.js` | 遊戲頁、`Select/` | 離開、存檔與重玩前的提示，流程見下方「中場、離開與後半」。蓋住整頁的對話框只有一種，`openGameDialog()`（`game-lock.js` 也用）：開著時暫停遊戲、攔下按鍵、不讓後面的畫面搶走焦點；疊了兩個時由後開的那個管。`confirmLeave()` 顯示頁面內的確認框（開著時暫停遊戲、攔下按鍵、Esc 等於取消；`webgame:leave-prompt` 見 `guardUnload`），第二個參數可換標題與按鈕文字，`Select/` 的登出確認也用它。`saveAndExit(save)` 先把成績存好再回選遊戲頁；`saveBeforeReplay(save)` 在「再玩一次」前把上一局存好。兩個都用 `saveBeforeLeave(save)`，做完之前「離開」與結果畫面的按鈕（標 `data-action`）不能再按；`save` 回傳有沒有存好，沒有要存的就回 `true`。`guardUnload(isPlaying)` 掛上瀏覽器的離開詢問，詢問時暫停遊戲。這兩種詢問都送出 `webgame:leave-prompt` 事件，五款遊戲收到就不把正在答的那一題算進 `avgReactionMs`（見 [`analysis-export.md`](../backend/docs/analysis-export.md)）；`trackSave(promise)` 登記一筆正在送的成績，`score-outbox.js` 的 `submit` 會自動登記；`leaveTo(url)` 導頁。 |
| `score-outbox.js` | 選遊戲頁與五款遊戲 | 送不出去的成績留在 localStorage，之後補送。`WebGameOutbox.submit(payload, opts)` 送成績，回 `true`（後端收下了）或 `false`（沒存好），不丟錯誤；參數同 `WebGameApi.submitSession`（雙人傳 `player`），沒給 `timeoutMs` 時用 `SAVE_TIMEOUT_MS`。同一局送過的關卡不再送，遊戲不必自己記（見下方「同一局只送一次」）。載入時自動補送一次：`api.js` 已經載入就馬上送，還沒的話等它載完發出的 `webgame:api-ready` 事件（#187），兩支的先後不影響。規則見下方「成績怎麼送」。 |
| `stage-clear.js` | 遊戲頁 | 停下來等學生按的畫面：開局的 `showStageStart(關卡)`（漂浮泡泡、勇闖迷宮、賽道攔截；按「開始」才 resolve）、每關結束的 `showStageClear(關卡)` 與第 3 關後的中場休息 `showMidBreak(回大廳)`（按「繼續」才 resolve）。指令出擊的開始畫面是自己的，動物追擊令是準心對到動物才開始。畫面上的六個點是六關的進度。 |
| `tap-guard.js` | 遊戲頁 | 擋連點：對話框的按鈕一按畫面就收起來，手指連點兩下時第二下會落在底下的遊戲上，變成一次沒看題目的作答（或把下一關的指令卡按掉）。用指標按了一顆按鈕、按鈕跟著消失，接下來 300 毫秒內在同一個位置（40 像素內）按下的那一下不算（看按下的時間，放開得晚也一樣）；過關、中場、離開確認與各遊戲的關卡提示都適用，不必各自處理。鍵盤、別處的點擊，以及緊接著跳出來的另一個對話框（`role="dialog"`、`alertdialog`）上的按鈕不受影響。 |
| `prefetch.js` | 登入頁、選遊戲頁、說明頁 | 先把下一頁的檔案抓進瀏覽器快取：`WebGamePrefetch.page(網址)` 讀那一頁的 HTML，抓裡面的樣式、腳本、`data-imports` 與 `data-images`，只下載不執行。登入頁抓選遊戲頁（選老師時抓老師平台），選遊戲頁抓說明頁與選中的那一款，說明頁抓遊戲。瀏覽器閒下來才開始；使用者開省流量時不抓。快取裡已經有的不再發請求（`cache: 'force-cache'`）：那種詢問被換頁中斷時 Chrome 會丟掉快取，下一頁反而要整份重抓，所以也不用 `<link rel="prefetch">`。預抓不會讓人用到舊版：頁面本身每次都先問伺服器，引用的檔案換了版號就會重抓。 |
| `ui.css` | 學生端所有頁面 | 共用元件：按鈕（`.btn`、次要的 `.btn-quiet`、浮在遊戲上的 `.btn-float`）、對話框（`.veil`＋`.dialog`）、整頁的提示與結算（`.scene-*`）、雙人各半邊的結算（`.result-veil`＋`.result-card`）、遊戲上方的資訊列（`.hud-bar`）、旁邊的進度條（`.progress-panel`，顏色由各頁的 `--progress` 決定）與「離開」、等待圖片的畫面。五款的資訊列由 `tests/site/hud.spec.mjs` 檢查。排在 `theme.css` 後面、各頁自己的樣式前面；各頁只寫位置與大小，不另外做一套按鈕或對話框。`hidden` 屬性在這裡統一補上 `display: none`，各頁不必再寫。 |
| `posters/` | 選遊戲頁、說明頁 | 每款遊戲一張 560 × 720 的海報，檔名在 `games.js` 的 `poster`。檔名帶內容雜湊，換圖就換檔名。 |
| `tutorial.js` | 各遊戲的說明頁 | 學生在讀規則時先抓這款遊戲與遊戲裡的字型。 |
| `tutorial.css` | 各遊戲的說明頁 | 說明頁共用的版面，以及海報旁操作示範的外框與按鍵；示範的內容在各遊戲的 `tutorial.css`。標 `data-only="single"`／`data-only="double"` 的元素只在那個模式顯示（看 `require-student.js` 設的 `data-game-mode`），一個 `tutorial.html` 給兩種模式用。 |
| `theme.css` | 所有頁面（老師平台只用顏色與 `--font-text`，不會下載字型檔） | 全站共用的字型與顏色。`@font-face` 只在這裡宣告一次，遊戲裡的字寫 `font-family: var(--font)`（英數字 Nunito、中文貓啃什錦黑），遊戲外的標題與按鈕用 `--font-title`（同一套字，先用只有標題那幾個字的小檔），要讀的內文用系統字 `--font-text`；`--tap`（44px）是按鈕最小的邊長，`tests/site/tablet-layout.spec.mjs` 在平板與電腦尺寸檢查按鈕夠大、不重疊、字不小於 12px；字和底色至少 4.5:1。整個網站只用這裡的九個顏色；`--sun` 只給每個畫面最重要的那一顆按鈕。各頁在自己的樣式表前面載入，`fireworks.css` 由腳本插入，也靠這份的變數。新頁面的樣式用到這些變數就要載入它，`tests/unit/theme.test.mjs` 會檢查。 |
| `fonts/MaokenTitle-TC.*.woff2` | 學生端所有頁面 | 同一套中文字型，只有各頁標題與按鈕用到的一百多字（38 KB），登入、選遊戲、說明頁不必等 `core`。字列在 `build_fonts.py` 的 `TITLE_TEXT`，少列的字自動改用 `core`，不會缺字。 |
| `fonts/MaokenAssortedSans-TC.*.woff2` | 學生端所有頁面 | 中文字型（SIL OFL），切成 9 段：`core` 是程式與文件裡用到的字（約 270 KB），`rare-1`～`rare-8` 是其餘的字，畫面真的出現那些字時瀏覽器才下載那一段，所以字數不變。完整字型在 `tools/fonts/`，不對外提供。加了新的文字後執行 `python tools/build_fonts.py` 重切（`tests/unit/fonts.test.mjs` 會檢查畫面用到的字都在 `core`）；它也會改寫 `theme.css` 裡的 `@font-face`，那一段不要手改，也不要在各資料夾另寫一份。檔名中間的 8 個字是內容 SHA-256 的開頭（`MaokenAssortedSans-TC.core.27b65703.woff2`），由 `build_fonts.py` 填：內容一變檔名就變，後端對這種檔名回 `Cache-Control: public, max-age=31536000, immutable`，瀏覽器換頁時不必重新驗證字型，登入頁也不會每次先閃一下系統字型。`tests/unit/fonts.test.mjs` 與後端的 `tests/test_site_files.py` 核對檔名的雜湊和內容相符。 |
| `fonts/Nunito-latin.*.woff2` | 學生端所有頁面 | 英數字的字型 Nunito（SIL OFL 1.1，拉丁字、可變字重，約 39 KB），放在本站，不連 Google Fonts：頁面不必等別的網域，CSP 的 `font-src` 也只留 `'self'`。它的 `@font-face` 手寫在 `theme.css` 裡 `build_fonts.py` 產生的那一段前面，字重宣告成 800 起跳：中文字型只有一種粗細（很粗），內文沒指定粗細時英數字也用 800，不會比旁邊的中文細一截。檔名一樣帶內容雜湊，換檔案時手動改檔名（`shasum -a 256` 的前 8 個字）與 `theme.css`。 |
| `itri-mark.png` | 所有頁面 | 分頁圖示（工研院院徽，#105）。各頁的 `<link rel="icon">` 都指到這裡。 |
| `fireworks.js`、`fireworks.css` | `Select/` | 手錶判定專心時的煙火。 |
| `assets-used.js` | 動物追擊令、漂浮泡泡 | 記下這一局學生實際看到的素材圖，存檔時放進成績的 `data.assets`，後端存進 `dat_result`／`eft_result` 的 `assets_used` 欄（#154）。每位玩家一個 `WebGameAssetsUsed.createTracker()`，`snapshot()` 是 `{ shown, fallback, failed? }`：`shown` 依出現順序、不重複，上傳圖記網址最後一段（解碼），內建圖片記 `builtin:` 加檔名；`fallback` 是改用內建圖片的原因，查不到素材清單時逾時是 `asset-timeout`、其他（沒登入、連不上、素材服務出錯）是 `asset-unavailable`，清單有但上傳圖載不到是 `image-failed`，老師沒上傳是 `null`；`failed` 列出載不到而換成內建圖片的上傳圖，沒有就不帶。新的一局（`startRound()`）只清 `shown`。檔名最多 50 個、每個 255 字，超過先截掉，免得後端把整份存成 NULL。這欄只供分析：格式不對後端存 NULL，成績照收。呼叫端傳設定裡的原始字串，不要傳 `img.src`：瀏覽器會補成完整網址，內建圖片就被當成上傳圖。DAT 頁直接載入，EFT 由 `eft-player.js` import。 |
| `dat-assets.js` | 動物追擊令 | 經 `api.js` 的 `fetchAssets` 拿這位玩家的 `DAT.assets.files`，失敗時用本機動物圖。`trackImage(img, tracker)` 之後，這個 `<img>` 真的換上的圖都記進 `assets-used.js` 的紀錄器，上傳圖載不到而換成本機圖時記成載不到；查不到素材的原因也記進去。跨來源圖片用 `crossOrigin="anonymous"` 載入（素材平台有回 CORS 標頭），失敗再不帶 CORS 重試一次。`isOnAnimal` 判斷準心是否在動物上：中央圓一律算，圓外讀目前顯示那張圖的透明度（內建與上傳的圖都一樣）；讀不到透明度時只算中央圓。 |
| `dat-questions.js` | 動物追擊令 | 出題規則，單人、雙人共用（#188）：`randomQuestion()` 是正式模式的一題（顏色、數學各半），`practiceQuestions(count)` 是練習題（顏色、數學輪流），`COLORS` 是六色與色碼。規則見 [`DAT/README.md`](../DAT/README.md)。 |
| `eft-game-logic.js` | 漂浮泡泡 | 出題與方向判定。 |
| `eft-player.js` | 漂浮泡泡 | 一位玩家的記憶、作答、計時與計分；畫面按鈕與鍵盤都是按下的當下算作答。單人一個，雙人兩個；換關、存檔與離開在 `EFT/eft.js`。每關結束留一份成績快照，送檢查點時只算到那一關。答題畫面出現過的箭頭記進 `assets-used.js` 的紀錄器，`assetsSnapshot()` 給成績用。 |
| `player-ui.js` | 動物追擊令、漂浮泡泡 | 一位玩家的畫面操作：`createUi(root)` 依 `data-ui` 找元素；`showResults(results, 要不要顯示)` 開關結果畫面，開著時後面的按鈕不能用 Tab 選到；`onPress(button, answer)` 按下的當下就作答，輔助工具的 click 也算。 |
| `eft-assets.js` | 漂浮泡泡 | 內建的泡泡與箭頭，以及 `loadArrows(player)`：經 `api.js` 的 `fetchAssets` 拿這位玩家的 `EFT.assets.files`，API 或上傳的箭頭超過 5 秒沒回應就改用本機箭頭，另回傳查不到素材的原因與載不到的上傳箭頭，記進成績。`preloadEftAssets(players)` 用 `image-wait.js` 等全部玩家的圖載完才開局。 |
| `image-wait.js` | 五款遊戲 | 開局前等圖，五款遊戲同一套：`WebGameImageWait.waitFor(sources, { zIndex })` 等圖片全部載完才 resolve（回傳網址 → 載好的圖，賽道攔截拿來畫到 canvas；載好的圖留到離開頁面，不會被瀏覽器回收後重新下載），期間蓋一層載入畫面並顯示進度；圖載完才開局、才開始計時。`sources` 是網址的陣列，裡面可以放 Promise：晚一點才知道的圖，或開局前還要等的別件事（回空陣列）；已經知道的先開始下載。`afterLoad` 是圖都載完後、收起載入畫面前還要等的事。只等開局要用的內建圖；老師上傳的圖（動物追擊令、漂浮泡泡，5 秒內載不到換內建圖）與遊戲進行中才換的圖（動物升級、勇闖迷宮之後幾關的物品）不在這裡等，各遊戲另有備援，見各自的 README。慢不會中斷，超過 15 秒多顯示「重新載入」「返回選遊戲」。每張圖自動重試兩次，載入失敗與連線卡住共用這兩次：失敗隔 1 秒再試；卡住看整體，15 秒內一張都沒載完才重試還沒載完的圖（還有圖陸續載完就只是慢，不重試）。重試是放掉目前的請求、用同一個網址再要一次，所以這裡載好的就是頁面之後顯示的那一張。試完還是失敗才顯示錯誤並 reject，焦點放在「重新載入」；不是圖片的問題（`sources` 裡的 Promise 或 `afterLoad` 失敗，例如賽道攔截的關卡資料讀不到）顯示的是「遊戲資料載入失敗」，一樣請學生先確認網路（讀不到也可能只是斷網），再不行才找老師。開局的圖都好了以後，順手先抓過關、中場畫面的背景（`Home/img/HomeBack.webp`），抓不到不擋開局。**開局的圖只能由這裡發請求**，唯一的例外是 `require-student.js` 驗證登入時依 `data-images` 提早開始的那幾張（`WebGameEarlyImages`）：這裡直接接手同一個 `Image`，卡住時一樣放得掉、一樣重試。提早下載不能改用 `<link rel="preload">`，那種請求卡住時放不掉，重試會一直接到同一個卡住的請求。除此之外，HTML 的 `<img src>` 與 CSS 的 `url()` 不要直接引用，否則頁面自己那次請求失敗就缺圖，卡住的請求也放不掉；CSS 寫在 `.webgame-images-ready` 底下（載完才加在 `<html>`），`<img>` 等 `waitFor` 回來再設 `src`。計時用原生計時器 `WebGameTimers`。 |

## API 位址

一律用同一個 origin 的 `/api`，請求直接寫相對路徑（`fetch('/api/…')`），不另外判斷位址。頁面由後端掛在 `/app/` 底下，本機和正式站都一樣，沒有跨網域的部署方式（#198）。

## 中場、離開與後半

五款遊戲同一套規則，只寫在這裡；各遊戲的 README 只寫自己不同的地方。每局 6 關。

### 送哪幾筆成績

- **第 3 關**：一到中場就先送，之後直接關掉頁面前三關也保得住。
- **第 6 關**：打完送一次。同一局的兩筆共用一個 `submissionId`，後端以較高關卡更新同一列，報表裡一局只有一列。「再玩一次」是新的一局、新的 `submissionId`。
- 成績只算到那一關結束當下（`endTime` 也是），所以第 4、5 關離開時重送的第 3 關，不會混進後面關卡的作答與時間。
- 雙人各送自己的一筆，`mode` 為 `double`，兩位共用同一個 `submissionId`，後端用它和兩位學生推導 `pair_id`（#196）。先打完的人等另一位，再一起換關；兩人都打完才開放「再玩一次」。

### 離開

1. 按「離開」先在頁面內問「確定要離開嗎？」，問的時候遊戲暫停。按「繼續遊戲」或 Esc 什麼都不送，遊戲照常繼續。先問再存，是因為瀏覽器不會告訴頁面使用者按了取消：以前先存檔再問，取消後檢查點和打完的成績各留一筆。
2. 按「離開」才存檔：打完第 6 關存第 6 關，過了中場存第 3 關，還沒到中場什麼都不送。已存好或正在送的不重送。到導頁為止遊戲維持暫停，按鍵不作答，不會打完下一關又多送一筆；存檔最多等 10 秒，暫停中照樣會逾時。
3. 存好就回選遊戲頁，不再跳瀏覽器的離開詢問。沒存好時出現「成績還沒存好」，可以「再試一次」（只重送沒存好的那筆），或先離開；成績已留在這台電腦，下次登入時補送。訊息與按鈕依失敗原因不同，見「送不出去的成績」的「失敗訊息」。

中場的「返回遊戲大廳」與結果畫面的「返回」是明確的選擇，不再問，直接從第 2 步開始；結果畫面出現以後，「離開」鈕也一樣不再問。雙人的動物追擊令與漂浮泡泡是兩位各自打完，要每位都打完才不問（漂浮泡泡的雙人結果卡沒有「返回」）。

「離開」在過關、中場、結果與等待圖片的畫面上都按得到（層級在 `ui.css` 的 `.btn-leave`），只有對話框與勇闖迷宮視窗太小的暫停畫面會蓋住它。「再玩一次」同樣先把上一局存好才開新局。

直接關分頁、重新整理或按上一頁時，還在玩（`guardUnload`）或成績還在送（`trackSave`）就跳瀏覽器的離開詢問；經由上面的按鈕離開，或登入逾時登出（sessionStorage 已清空），都不問。

### 同一個課次已完成前半：從第 4 關開始

進場時 `game-session.js` 的 `startStage()` 查後端這個課次的成績，和載入素材同時進行。載入畫面等兩件事都好了才收（查成績交給 `image-wait.js` 一起等，放在 `sources` 或 `afterLoad`；賽道攔截是圖好了以後另外顯示「載入中…」），不會圖載完了、畫面卻空著等。已有第 3 關、還沒有第 4 關以上，這一局就從第 4 關開始；雙人要**兩位**在各自的課次都是（不必是同一位搭檔），只有一位符合就都從第 1 關開始。單人與雙人的前半分開算。查不到、逾時或已經 100%，都從第 1 關開始。看的是後端成績，換裝置也成立。

- 沒有中場，進度條從一半開始。
- 用新的 `submissionId`，統計只算第 4～6 關，`levelAccuracy` 只有 3 個值（依序是第 4、5、6 關）。所以一個課次分兩次玩完，報表裡是兩列：stage 3 那列是第 1～3 關，stage 6 那列是第 4～6 關。
- 第 4、5 關離開什麼都不送：stage 4、5 的紀錄會被當成 100%。stage 3 那列還在，下次進來仍從第 4 關開始。
- 「再玩一次」從第 1 關開始，不再查成績。

## 成績怎麼送

`WebGameApi.submitSession` 把成績 `POST` 到 `/api/sessions`。帶 `timeoutMs` 時，後端這麼久沒回應就中斷並 reject（`WebGameOutbox.submit` 沒給時用 `SAVE_TIMEOUT_MS`，10 秒）。每次送出都在本文最外層加 `sentAt`（送出當下的裝置時間），後端用它校正裝置時鐘不準造成的起訖時間偏差；暫存在 localStorage 的成績不含它，補送時重新填。本人 token 放 `Authorization`。雙人再把另一位的 token 放 `X-Partner-Authorization`，token 不放進成績本文。身份與目前登入不符就不會送。

### 送不出去的成績（`score-outbox.js`）

五款遊戲（單人與雙人）都透過 `WebGameOutbox.submit` 送成績。賽道攔截原本有自己的一套（暫存是 `dccs_pending_*`），#187 起也改走這裡；舊版留在測試機上的 `dccs_pending_*`／`dccs_rejected_*` 不搬、不補送。

- **開局票**（#147，[ADR-0008](../docs/adr/0008-score-ticket.md)）：後端只收帶「本人這一局」票的成績。用每位登入學生自己的 token 向 `POST /api/sessions/ticket` 拿票（雙人各拿各的，並帶搭檔的 token；登入還沒驗證完就先不拿），票只放記憶體。
  - **預拿**（#175）：遊戲頁（有 `WEBGAME_GAME_ID`）載入 `api.js` 時登入剛驗證通過、網路一定通，先預拿兩局（`TICKET_POOL_SIZE`）的 `submissionId` 與票。遊戲產生這一局的 `submissionId` 時呼叫 `WebGameApi.newSubmissionId()`：網路通時產生新的、當場在背景拿，票的簽發時間（`ticket_issued_at`，#140）才是開局時的伺服器時間；只有裝置說斷線（`navigator.onLine` 是 false）時才取預拿的（已拿到票的優先，其次是還在拿的），取走一局就補拿一局，`online` 事件時把沒拿到的換掉重拿，沒有可用的一樣產生新的。斷線後才開的局（例如「再玩一次」）因此也有票，留底帶著票，網路回來後補送得進去；這幾局的簽發時間早於真正開局，只能當下限。裝置說連著、其實不通時，由存檔時的等票與背景補拿補上。
  - **存檔時**：`submit` 先用 `attachTicket` 把票放進成績本文最外層的 `ticket` 再留底；還沒拿到就先留底、標記送出中，用 `ensureTicket` 等開局那次或重拿一次，最多 `TICKET_WAIT_MS`（3 秒，原生計時器），拿到就更新留底再送。拿不到就不送（畫面說網路不穩，「再試一次」會重拿票，開始超過 3 秒還沒回的請求不再等）。
  - **背景補拿**（#175）：拿不到票的那筆，`lateTicket` 在背景繼續拿：斷線時拿票的請求會立刻失敗，所以失敗後隔 1 秒起加倍、最多 10 秒再試，`online` 事件時馬上試，最多 `TICKET_LATE_MS`（60 秒）。登入重新驗證期間（例如斷線時登入剛好到期）先不拿、也不放棄，驗證完照樣再試（#187）。這段期間留著送出中標記（每次重拿前重新計時，等票的最後幾秒也不會過期），別的分頁的補送不會先把沒票的那筆送出去；拿到就補進留底（同一局換成較高關卡也補）。
  - **沒有票的那筆不說會補送**：補拿到票之前離開，之後補送一定被退回。離開詢問（`missingTicket()`）與選遊戲頁（「沒有成績票，補送會被退回」）都不說會補送。
  - **補送不拿票**，只送暫存裡原本的票，所以別人埋的暫存送不進去。沒有票的舊暫存照樣補送、被退回。
  - **同一局只用一張票**：同一局的各關卡、重送與補送都帶開局那張票，拿到就不再拿。後端靠它認出第 6 關是不是同一局：票比已存的第 3 關晚一小時以上簽發，就不讓它覆寫（`409`，進被退回清單，#235）。改拿票的程式時不要讓同一局換票。
- **留底**：送出**前**就把成績本文存進 localStorage，key 是 `webgame_pending_<毫秒>_<亂數>`，不含 token；送成功才刪掉，失敗（連不上、逾時、後端回 201 以外）就留著。請求還在路上時直接關掉分頁、或雙人另一位的 401 讓頁面導走，成績也已經留在這台電腦。同一位學生同一局（同一個 `submissionId`）只留一筆：第 6 關取代第 3 關，較低的關卡不會蓋掉較高的。同一個 `submissionId` 重送，後端只存一列，所以先留底沒有副作用。
- **同一局只送一次**（#187）：`submit` 記得這一頁每一局（同一位學生、同一款遊戲、同一個 `submissionId`）存到哪一關。已存好同一關或更高的關卡就直接回 `true`、不再送；同一關或更高的正在送就等那一次；被後端永久拒絕過的不再送（送幾次都會被拒），回 `false`。所以遊戲在離開、中場返回、打完時都直接呼叫 `submit`，不自己記送過哪一關；送失敗的下次呼叫會重送。只有後端回 201 才算存好（後端收下一律回 201），其他 2xx 多半是代理或登入閘道的頁面，留著補送。雙人兩位共用 `submissionId`，各算各的。
- **送出中**：送出與補送期間另存 `webgame_sending_<暫存的 key>`（值是開始送的毫秒），送完就刪；存檔時拿不到票、在背景補拿票的期間也留著（重新計時，見「開局票」）。補送（這一頁或別的分頁）看到一分鐘內的標記就跳過那一筆，不會和進行中的送出同時送；頁面關掉（`pagehide`）時拿掉這一頁的標記，下一頁可以馬上補送；當掉沒拿掉的標記超過一分鐘就不算數。補送送完時，暫存若已被同一局較高的關卡取代就留著，不會刪掉還沒存好的那筆。送出期間也交給 `leave-confirm.js` 的 `trackSave`，直接關分頁時跳離開詢問。
- **補送**：選遊戲頁與五款遊戲的頁面載入時（登入驗證通過後）在背景補送一次，不擋住遊戲開始；正在送的（見「送出中」）跳過。沿用原本的 `submissionId`，後端認得同一筆，不會多存一列。
- **只送本人的**：成績的 `grade`／`caseId`／`school` 與目前登入的學生不同就略過、留在原處，不會用別人的登入送出。
- **雙人成績**：後端要搭檔的 token，所以單人登入時不送，留到這位學生下次雙人登入才送。那時的搭檔不必是原本那位，這一局照樣和原本搭檔那一筆配成一對（`pair_id` 的規則見 [`unity-integration-guide.md`](../backend/docs/unity-integration-guide.md) §3.2）。
- **永久拒絕**：後端回 400～499（401、403、408、429 除外，例如 422 數值超出範圍、409 當天場次已滿）時，把那一筆移到 `webgame_rejected_*`，不再重送，也不擋住後面的成績。存檔當場被拒也一樣當場移過去並在背景回報（見「回報被退回的成績」），不會留在待送、等下次補送再送一次（#187）。被退回的也是同一局只留一筆（關卡高的留下）。選遊戲頁會列出來（見「留在這台電腦的成績」）。
- **失敗訊息**：`saveBeforeLeave` 每次存檔前呼叫 `WebGameOutbox.resetFailures()`，存完用 `rejectedByServer()`、`missingTicket()` 與 `keptLocally()` 判斷。`keptLocally()` 看的是這一次沒存好的成績有沒有留在這台電腦（待送或被退回），不是這位學生有沒有任何一筆待送（#187）：儲存空間滿了時，就算別的一局還在待送，也不說「已經先留在這台電腦」。被後端永久拒絕時顯示「系統沒有收下這筆成績，再試一次也不會成功…請告訴老師」；拿不到成績票而沒送時顯示「請等網路恢復後按『再試一次』；現在離開的話，這一局的成績可能存不進系統…請告訴老師」；其餘顯示「可能是網路不穩」，有留底時說下次在這台電腦登入時補送。五款遊戲的訊息一樣（#187）。
- **暫時失敗**：連不上、5xx、401、403、408、429 時留在待送，這次不再往下送，等下次載入頁面。
- **退回原因**：移到 `webgame_rejected_*` 時，在那一筆加 `rejection: {status, reason, at}`（HTTP 狀態碼、後端回的 `detail`，422 的欄位錯誤合成一行，與當下時間）。回應本文 3 秒內讀不完（原生計時器）就不等，原因記 `null`：`submitSession` 拿到回應標頭就停表，不限時的話存檔會一直等。舊版移過去的可能沒有這個欄位。
- **回報被退回的成績**（#139）：每次補送（`flush()`）結束後，在背景把目前登入學生自己的被退回成績（成績本文的 `grade`／`caseId`／`school` 與登入學生相同）逐筆 `POST /api/sessions/rejections`，用那位學生自己的 token。只送摘要（`lessonId`、`submissionId`、`mode`、`currentDay`、`stage`、`endTime`、`status`、`reason`），不送成績數字。後端回 `recorded: true` 才在那一筆標 `rejection.reported = true`，之後不再回報；`recorded: false`（這位學生沒處理的已達上限）跳過這一筆、繼續下一筆，連不上或非 2xx 就這次停下，下次載入再報（401 時清掉登入）。同一時間只跑一輪（`reportRejected()`）。`listOwnRejected()` 列出目前登入學生自己的被退回成績，`clearOwnRejected()` 從這台電腦刪掉它們（選遊戲頁的「清除被退回的成績」）。
- **留在這台電腦的成績**：選遊戲頁會提醒「這台電腦有 N 筆成績沒有存進系統，請告訴老師」，被拒絕的與還沒補送的都算（`WebGameOutbox.listOwnRejected()`、`WebGameOutbox.listAllPending()`）：被拒絕的只算目前登入學生自己的（其他學生的會在他們登入時回報給老師平台），待補送的不分學生與模式。待補送的要等那位學生下次在這台電腦登入（雙人成績要雙人登入）才會送；沒有 `ticket` 的標成「沒有成績票，補送會被退回」（#175），所以列出來讓老師知道，可下載成 JSON 檔交給管理人員；正在送的（見「送出中」）不列，選遊戲頁自己載入時的補送結束前也不列待補送。下載不會刪除資料。
- **限制**：暫存在這台電腦這個瀏覽器的 localStorage。換一台電腦不會補送；清除瀏覽器資料就沒了。

進度（`dayProgress`）：五個遊戲都是打完前 3 關（`stage <= 3`）為 50%，其後為 100%。沒有 `stage` 的紀錄當成 100%。
