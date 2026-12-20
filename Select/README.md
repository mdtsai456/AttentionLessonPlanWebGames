# Select

學生選遊戲的頁面。登入成功後從 `Home/` 進來。

## 做什麼

單人顯示五個遊戲。雙人左右各一份選單，沒有「指令出擊」；兩人都按確認，而且選的是同一個遊戲，才進入說明頁。

雙人按確認後，該側蓋上等待遮罩，顯示「已選：遊戲名（點此取消）」，點一下取消。選不一樣會清掉兩邊的確認，並列出兩人各選了什麼。兩人選同一個時，遮罩改成「準備進入遊戲…」且不能取消，直到說明頁開啟；從說明頁按上一頁回來時遮罩收起，重新選。

遊戲與下一個頁面：

| 代號 | 畫面 | 單人說明頁 | 雙人說明頁 |
| --- | --- | --- | --- |
| `DCCS` | 賽道攔截 | `Tutorial/DCCS_tutorial.html` | `Tutorial/DCCS_double_tutorial.html` |
| `DAT` | 動物追擊令 | `Tutorial/DAT_tutorial.html` | `Tutorial/DAT_double_tutorial.html` |
| `EFT` | 漂浮泡泡 | `Tutorial/EFT_tutorial.html` | `Tutorial/EFT_double_tutorial.html` |
| `TGame` | 勇闖迷宮 | `Tutorial/TGame_tutorial.html` | `Tutorial/TGame_double_tutorial.html` |
| `InstructionGame` | 指令出擊 | `Tutorial/InstructionGame_tutorial.html` | 雙人沒有這個遊戲 |

模式看 `sessionStorage` 的 `game_mode`（`single` 或 `double`）。

## 當天進度

進頁時先等留在這台電腦的成績補送完（`WebGameOutbox.flush()`，最多等 3 秒），再用該生 token 查 `GET /api/students/{studentKey}/report`。只算登入時填的那一天。

進度來自 `shared/api.js` 的 `dayProgress`（與 `Teacher_platform/` 共用）：成績裡的關卡 `stage` 在 3 以內是 50%，超過是 100%。沒有 `stage` 的紀錄當成 100%。畫面只顯示 0、50、100 三格。查不到或連不上時，該生進度顯示 0，不阻擋選遊戲。

50% 代表這個課次已完成前半；在同一個模式再進遊戲會從第 4 關開始（`shared/second-half.js`），打完第 6 關變 100%。這裡的進度不分單人、雙人，所以雙人玩過前半時，單人這頁也顯示 50%，但單人進遊戲仍從第 1 關開始。

後端若把指令出擊記成 `IM`，`mapGameId` 會對回 `InstructionGame`。

讀取失敗（連不上或後端回錯誤）時，該生那一側顯示「進度讀取失敗」，提醒畫面上的 0% 不一定正確。

## 專心煙火

進頁時向 `GET /api/attention/me` 查手錶專心判定。結果是 1 就放一次煙火（`shared/fireworks.js`）。同一次登入只放一次。雙人任一位達標就放，文案用「你們」，不寫是哪一位。

## 檔案

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 選遊戲畫面 |
| `app.js` | 進度、選遊戲、雙人對選、煙火 |
| `style.css` | 版面 |
| `img/` | 圖 |

標題下顯示登入帳號與第幾天（`student{n}_account`、`student{n}_day`）。舊的登入沒有存帳號時，改顯示個案編號。

按登出會先跳確認框（`shared/leave-confirm.js`），雙人會提醒兩位學生都會一起登出。按「登出」才登出 token 並回到 `Home/`。

## 沒有存進系統的成績

有兩種成績只留在這台電腦這個瀏覽器的 localStorage（見 `shared/README.md`「成績怎麼送」）：

- **被退回**：後端退回的成績（422 等，`webgame_rejected_*`、`dccs_rejected_*`），不會再送。
- **待補送**：還沒送進系統的成績（`webgame_pending_*`、`dccs_pending_*`）。只有那位學生下次在這台電腦登入時才會補送（雙人成績要雙人登入），換一台電腦或那位學生不再回來就一直留著。這一頁載入時會先補送目前登入學生自己的，補送結束後才列待補送；別的分頁正在送的（一分鐘內的送出標記，含遊戲頁正在背景補拿成績票的）不列。
- **沒有成績票，補送會被退回**（#175）：還沒送進系統、但沒有成績開局票（`ticket`）的成績：玩的當下斷線、遊戲頁沒能補拿到票。補送不拿票，所以那位學生登入補送時一定被退回，之後列在被退回；這裡不說會補送。

只要有任何一筆（被退回的只算目前登入學生自己的，待補送的不分學生、模式），頁面下方就顯示「這台電腦有 N 筆成績沒有存進系統，請告訴老師。」。按「查看」列出狀態（被退回／待補送／沒有成績票）、遊戲、模式、學校／年級／編號、第幾天與結束時間；「下載檔案」存成 `unsent-scores-<日期>-<時間>.json`（`scores` 每筆有 `key`、`status`（`rejected`／`pending`／`noTicket`）與成績本文，不含 token），交給系統管理人員處理。別的分頁留下、送出或退回成績時，提醒跟著更新。下載不會刪除資料。

**被退回的成績會回報給老師平台**（#139）：這台電腦有登入學生的被退回成績時，`score-outbox.js` 在背景回報給後端（見 `shared/README.md`「回報被退回的成績」），老師在老師平台看得到是誰、哪一款、為什麼，不必走到這台電腦看。被退回的成績只列目前登入的學生自己的（單人看自己的，雙人看兩位的）；別人的被退回成績不列，等那位學生在這台電腦登入時回報。待補送的仍不分學生都列。

列表裡有目前登入學生的被退回成績時，多一個「清除被退回的成績」按鈕：先跳和登出同一種頁內確認框（「確定要清除嗎？」，說明會刪掉 N 筆、刪掉就找不回來），按「清除」才從這台電腦刪掉這些學生自己的被退回成績（`WebGameOutbox.clearOwnRejected()`），別人的與待補送的不動；按「取消」或 Esc 不刪。要補登的請先按「下載檔案」。
