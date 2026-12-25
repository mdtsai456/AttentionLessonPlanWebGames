# Unity 串接指南：把遊戲結果送到中介平台

給 Unity 遊戲的開發者。**Unity 只有單人版，沒有雙人版。** 成績透過 `POST /api/sessions` 送回中介平台。

雙人版（`mode: "double"`、`X-Partner-Authorization`、兩位共用 `submissionId`、同場域規則、`pair-login`）
只有本專案的網頁版在用。這些規則仍寫在這份（見 §3），因為這份是寫入契約的依據；Unity 不用實作。

- 這份是**成績寫入契約的依據**：開局拿票（`POST /api/sessions/ticket`）、送成績（`POST /api/sessions`）、
  回報被退回的成績（`POST /api/sessions/rejections`）的欄位、狀態碼與規則以這份為準，本專案的網頁版遊戲也照這份送。
  登入等其他端點的欄位以 [`frontend-integration-guide.md`](frontend-integration-guide.md) 為準；
  完整端點清單以 [`backend-reference.md`](backend-reference.md) §1 為準。
- 對應設計：[ADR-0008 成績開局票](../../docs/adr/0008-score-ticket.md)
- 契約狀態：**已在正式站生效**。Railway 的 `webgames` 服務在 `main` 合併後自動部署，學生 token、`submissionId`、
  成績開局票的規則都已在 `main`。還沒升級的 Unity build 送來的成績會被拒、不寫入（見 §4），Unity 要先升級再送。

---

## 0. 要改的內容

| 你負責的 | 要不要改 Unity 送資料的程式？ |
|---|---|
| **單人版**（Unity 只有這個） | **要改**：headers 帶本人學生 token；`data` 加 `submissionId`（§3.5）；最外層加成績開局票 `ticket`（§3.6） |
| 素材清單 | **要改**：改向 WebGames 拿（§0.2），不要直接叫素材平台 |

雙人版只有網頁版（見 §3、§5），Unity 不用做。所有遊戲寫入均適用此授權契約。

### 0.1 學生 token 從哪裡來

- 單人：`POST /api/auth/student/login`，本文 `{"account": "S001", "password": "..."}`，
  成功回 `{token, studentKey, grade, caseId, school, expiresAt, expiresIn}`。
- 雙人（只有網頁版用，Unity 不用）：`POST /api/auth/student/pair-login`，本文 `{"students": [{account, password}, {account, password}]}`，
  兩位都通過才登入，成功回 `{"students": [兩份同上的回應]}`。不要呼叫單人登入兩次。
  兩位要是同一個場域的學生，否則回 `400` `{"detail":"兩位學生要是同一個場域"}`。
- 帳號（`S001` 這種）是後端指派的登入帳號，不是 `grade_caseId`。成績 `data` 裡的 `grade`／`caseId`／`school`
  用登入回應給的值。
- token 閒置 30 分鐘失效；使用者還在操作時用 `POST /api/auth/heartbeat`（帶 token，沒有本文）延長，最多到登入後 8 小時。
  同一個帳號在別處新登入，舊 token 立刻失效。
- `GET /api/auth/me` 查 token 的身分、`expiresAt` 與剩餘秒數 `expiresIn`（回應 `Cache-Control: no-store`）。
- 登入失效時還沒送出的成績留著，重新登入**同一位學生**後用新 token 送。票綁學生，不綁 token，照樣能用。
- 欄位與錯誤碼（`401`／`429`／`503`）詳見 `frontend-integration-guide.md` §2.0。

### 0.2 素材清單：改向 WebGames 拿

老師上傳的素材圖清單，Unity 要改叫 WebGames 的 `GET /api/assets/me`（帶學生 token），不要再直接叫素材平台的 `GET /api/students/{帳號}/assets`：那支現在要金鑰，只給 WebGames 後端叫，Unity 叫會拿到 `401`（[#248](https://github.com/mdtsai456/AttentionLessonPlanWebGames/issues/248)）。

回應格式與欄位以 [`frontend-integration-guide.md`](frontend-integration-guide.md) §2.12 為準。Unity 要注意：

- 網址不帶帳號，身分只看 `Authorization`。
- `files` 裡是完整網址，不用自己接主機。
- 清單是空的，或 `available: false`，就用內建圖片。
- 圖片本身（`/uploads/...`）照舊直接向素材平台下載。
- 測試站沒設素材服務，那裡永遠回空清單；素材只能在正式站測。

---

## 1. Endpoint

```
POST  https://webgames-production-a67122fc.up.railway.app/api/sessions
Content-Type: application/json
```

- 成功回 `201`，body：`{ "sessionId": "<uuid>", "message": "已接收" }`
- 一位學生玩完一場 → 送一個 POST。（網頁版的雙人版是兩位學生 → 兩個各自獨立的 POST，見 §3。）
- 單人必須帶 `Authorization: Bearer <本人學生 token>`。
- 雙人（網頁版）每筆另帶 `X-Partner-Authorization: Bearer <搭檔學生 token>`。兩個 token 都必須有效、未過期、未撤銷，且皆屬於學生。
  單人模式不看這個標頭。
- `data.grade`／`caseId`／`school` 必須與 **Authorization 本人**完全一致。不得使用預設學生身分。
- 缺 token、假 token、過期或已撤銷回 `401`；老師 token 或成績身分不符回 `403`，均不寫入。
- 搭檔不可與本人是同一位學生，也要和本人是同一個場域的學生，否則回 `400`（#196）。同一位學生、同一個 `currentDay`、同一款遊戲最多 20 場（`409`）。
  Token 只放 headers，不寫入成績 payload 或待送佇列。
- 請求本文上限 64 KiB，超過回 `413`。一筆成績約 1 KB。

---

## 2. 單人版 payload

```json
{
  "lessonId": "1140908_DAT",
  "ticket": "v1.…",
  "sentAt": 1725000365000,
  "data": {
    "grade": "G1",
    "caseId": "S03",
    "school": "KMU",
    "currentDay": 5,
    "startTime": 1725000000000,
    "endTime":   1725000360000,
    "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10",
    "stats": [
      { "apiname": "DAT_correct",  "value": 18 },
      { "apiname": "DAT_wrong",    "value": 3  },
      { "apiname": "DAT_accuracy", "value": 0.85 },
      { "apiname": "DAT_duration", "value": 175635 },
      { "apiname": "DAT_stage",    "value": 6 }
    ]
  }
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `lessonId` | string | 最後一個 `_` 後面那段是遊戲代號。`1140908_DAT` → `DAT`。**大小寫要對**：`DAT` / `DCCS` / `EFT` / `IM` / `TGame` |
| `ticket` | string | 成績開局票，**必填**，見 §3.6 |
| `sentAt` | int | 選填。送出當下的裝置時間（Unix 毫秒），每次送出與重送都重填。後端用它校正裝置時鐘，見 §4 |
| `data.grade` | string | 年級，例 `G1`。不可空白 |
| `data.caseId` | string | 個案編號，例 `S03`。不可空白 |
| `data.school` | string | **場域識別字串**，見 §6。三方必須完全一致 |
| `data.currentDay` | int | 第幾個施測日，1–24；超出範圍回 `422` |
| `data.startTime` / `endTime` | int | Unix **毫秒**。`endTime` 不可早於 `startTime`，兩者相差不可超過 2 小時 |
| `data.submissionId` | string | 這一局的 UUID，**必填**，見 §3.5 |
| `data.stats[]` | array | `{apiname, value}` 陣列。每款遊戲**必須**包含這 5 筆（`<遊戲>_` 前綴）：`_correct`、`_wrong`、`_accuracy`、`_duration`、`_stage`。缺任一筆，或 `value` 不是有限數字（`null` 視為 0；`NaN`／`Infinity`／布林／陣列／物件／非數字文字都不收）→ `400` |

核心數值的範圍：`_accuracy` 0～1、`_correct`／`_wrong` 不可為負、`_stage` 0～6、`_duration` 0～2 小時（毫秒），
超出回 `422`。

> **選填數值**：中介平台除了上面這 5 個核心數值，另存 5 個選填數值（同樣加 `<遊戲>_` 前綴）。有帶就要合格：
>
> | 選填 | 規則 | 不合格 |
> |---|---|---|
> | `_levelAccuracy` | 第 1 關起每關的正確率，0～1 的數字陣列（或逗號分隔字串），最多 6 關 | `400` |
> | `_avgReactionMs` | 平均反應時間（毫秒），不小於 0 | `400`；超過 2 小時 `422` |
> | `_questionCount` | 題數，不小於 0 的整數 | `400`；超過 2147483647 `422` |
> | `_aimRatio` | 0～1 | `400` |
> | `_focusMs` | 毫秒，不小於 0 | `400`；超過 2 小時 `422` |
>
> 值是 `null` 或空字串時當成沒帶。
>
> **DCCS 細項**（選填，2026-12-20 起存進資料庫）：`DCCS_frameCorrectCount`、`DCCS_frameWrongCount`、
> `DCCS_categoryCorrectCount`、`DCCS_categoryWrongCount`、`DCCS_modelCorrectCount`、`DCCS_modelWrongCount`
> 是外框、類別、型號三種規則各自答對與答錯的閥數，要是不小於 0 的整數；`DCCS_levelsPlayed` 是玩過的關卡，
> 1～6 的數字陣列或逗號分隔字串（例如 `"1,2,3"`）。有帶就要合格，不合格回 `400`。
>
> 你多送的其他欄位（如 `EFT_wrongDirectionCount`）中介平台會**收下但不寫入資料庫**。如果研究需要保留這些細項，
> 請告訴後端負責人，那是另一個工作項目。
>
> `data.assets` 是網頁版 DAT／EFT 用的選填欄位（這一局顯示過的素材圖），Unity 不用帶；格式不對只存 NULL，成績照收。

---

## 3. 雙人版要多做的事（只有網頁版，Unity 不用）

Unity 沒有雙人版，可以跳過 §3.1～§3.4；§3.5 起單人也要看。這裡的規則是網頁版雙人模式照著送的契約。

廠商定調：**雙人版 = 一台裝置、兩個小孩一起玩**。每位學生各記一筆自己的成績、
各送一個 POST。兩筆帶同一個 `submissionId`，後端據此把兩筆配成同一局（`pair_id`，#196）。

### 3.1 payload 加一個欄位

```json
{
  "lessonId": "1140908_DAT",
  "ticket": "v1.…",
  "data": {
    "grade": "G1",
    "caseId": "S03",
    "school": "KMU",
    "currentDay": 5,
    "startTime": 1725000000000,
    "endTime":   1725000360000,

    "mode": "double",
    "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10",

    "stats": [
      { "apiname": "DAT_correct",  "value": 20 },
      { "apiname": "DAT_wrong",    "value": 2  },
      { "apiname": "DAT_accuracy", "value": 0.90 },
      { "apiname": "DAT_duration", "value": 176000 },
      { "apiname": "DAT_stage",    "value": 6 }
    ]
  }
}
```

| 新欄位 | 型別 | 說明 |
|---|---|---|
| `data.mode` | string | `"double"`。不送或送 `"single"` = 單人版。大小寫不拘（後端會轉小寫）；其他值回 `422` |

`data.submissionId` 單人版也要帶（§3.5）；雙人版的差別是**同一局的兩位學生送同一個**。

### 3.2 同一局兩位共用一個 submissionId

**開局時產一次 `submissionId`，兩位學生共用。** 建議：

```csharp
// 一場雙人局開始時，產一個 GUID
string submissionId = System.Guid.NewGuid().ToString();   // 例："0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10"

// 兩位各用自己的 token 拿這個 submissionId 的成績開局票（§3.6）
// 結束時，兩位學生各送一個 POST，兩個 payload 都帶這同一個 submissionId
```

- 後端用「場域＋兩位學生（排序後）＋ `submissionId`」推導 `pair_id`（UUID v5）存下。搭檔是開局拿票時一起登入的
  那位（簽在票裡，§3.6）；兩位拿票時互相把對方當搭檔、`submissionId` 相同，才會配成同一局，誰先送都一樣。
  成績之後和別人登入才補送，`pair_id` 也不變。票裡沒有搭檔（2026-12-25 以前簽的票）才用送成績時的搭檔（§3.3）算。
- 同一位學生同一個 `submissionId` 只會有一列（§3.5），所以一個 `pair_id` 每位學生最多一列，
  同一對學生玩的不同局不會被併在一起。再玩一局就換新的 `submissionId`。
- 因為是同一台裝置，Unity 這邊自己記住這局的 `submissionId` 就好，沒有跨裝置的問題。

### 3.3 兩個 POST 各自獨立

雙人局的兩位學生 = 兩個各自授權的 `POST /api/sessions`：

| 成績 | Authorization | X-Partner-Authorization |
|---|---|---|
| 玩家一 | `Bearer <玩家一 token>` | `Bearer <玩家二 token>` |
| 玩家二 | `Bearer <玩家二 token>` | `Bearer <玩家一 token>` |

一個失敗不影響另一個，
失敗的那個可以自己重送。**不要**想做「一次送兩個人」。

搭檔要和本人是同一個場域的學生，否則回 `400`（見 §4）。

### 3.4 不再送 pairId

`pair_id` 由後端決定（#196），前端不用送 `pairId`；送了也會被忽略，不報錯。
兩位的 `submissionId` 不同時，兩筆照收，但後端會當成兩局，配不起來。

### 3.5 重送同一筆：submissionId（單人、雙人都適用，必填）

送出逾時、但伺服器其實已經寫入時，前端重送會多出一列。要避免這種重複，每筆成績
第一次送出前產一個 UUID 放在 `data.submissionId`，**重送同一筆時沿用同一個值**。

- 後端用「學生身分（`grade`／`caseId`／`school`）＋ `submissionId`」推導出這一場的
  `sessionId`（UUID v5），**回傳的 `sessionId` 不等於 `submissionId`**，請以回應為準。
- 同一位學生再送一次同一個 `submissionId`（大小寫不拘），推導出同一個 `sessionId`：
  回 `201` 和先前那一筆的 `sessionId`，不會多寫一列。
- 同一局的中場檢查點與完整成績用**同一個** `submissionId`：遊戲到第 3 關中場先送
  `stage` 3，打完再送 `stage` 6。後端收到同一場、`stage` 比已存的高的成績時，
  更新那一列的統計欄位與 `endTime`（`startTime` 不變），報表裡一局只有一列；
  `stage` 沒有比較高（重送同一筆、晚到的第 3 關）就不動。
  更新要帶**同一局的票**（§3.6）：這一次的票比已存那一列的票晚一小時以上簽發（之後才為同一個 `submissionId`
  重新拿的票），回 `409` `{"detail": "這一局已經存過，只能用開局時的同一張成績票更新"}`，不寫入、原本那一場不動，不要重送（#235）。
  補送沒有時限：留在待送佇列、幾週後才送出的 `stage` 6 帶的是開局那張票，照常更新（票本身 30 天內有效）。
- **網頁版同一個課次可能有兩列**：學生打完前 3 關就離開時，那一局停在 `stage` 3。下次進同一款、同一模式的
  遊戲會從第 4 關開始，用**新的** `submissionId` 另開一局，打完送 `stage` 6。這一列只含第 4～6 關：
  `correct`、`wrong`、`accuracy`、`duration`、`questionCount` 都只算後半，`levelAccuracy` 只有 3 個值
  （第 4、5、6 關）。打完整局的 `stage` 6 一定有 6 個值，所以「`stage` 6 而且 `levelAccuracy` 只有
  3 個值」就是後半那一列。`/report` 的 `summaryByGame`、`trends`、學生的 `sessionCount` 會把這樣的
  一個課次算成兩場；目前前端沒有用到 `summaryByGame`、`trends`，這次不改，需要時請自己合併。
- 不同學生送了同一個 `submissionId`（剛好撞到，或雙人局兩位共用一個，見 §3.2），也會得到不同的 `sessionId`，
  各自寫入，不會互相覆蓋或被當成重送。
- `sessionId` 的推導不含遊戲，所以**每一局用自己的 `submissionId`，不要跨遊戲沿用**。同一位學生把已經存過的
  `submissionId` 拿去送另一款遊戲，回 `409` `{"detail": "這個 submissionId 已經用在另一款遊戲的成績"}`，
  不寫入、原本那一場不動；不要重送（#192）。
- 不是 UUID 格式回 `400` `{"detail": "submissionId 格式錯誤"}`。
- `submissionId` 必填，不帶回 `422`。網頁版五個遊戲都會帶，同一局的檢查點與完整成績共用一個；雙人版兩位玩家也共用。

### 3.6 成績開局票：開局先拿票，成績帶著它（單人、雙人都適用，必填）

後端只收學生本人開局的成績（[ADR-0008](../../docs/adr/0008-score-ticket.md)）。產生這一局的 `submissionId` 時，
用**這位學生的** token 拿一張票：

```
POST /api/sessions/ticket
Authorization: Bearer <這位學生 token>
X-Partner-Authorization: Bearer <搭檔學生 token>   ← 只有雙人局要帶
{ "gameId": "DAT", "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10" }
→ 200 { "ticket": "v1.…" }
```

| 本文欄位 | 型別 | 說明 |
|---|---|---|
| `gameId` | string | `lessonId` 底線後的遊戲代號：`DAT`／`DCCS`／`EFT`／`IM`／`TGame`，**大小寫要對**，要和送成績時 `lessonId` 的那段一模一樣 |
| `submissionId` | string | 這一局的 `submissionId`（UUID） |

- 把票放在成績 payload 的**最外層** `ticket`（和 `lessonId`、`data` 同層），存進待送佇列；重送、補送都原樣帶著。
  同一局的中場檢查點與完整成績共用同一張票；從第 4 關另開的那一局用新的 `submissionId`，要另拿一張。
- 雙人兩位用同一個 `submissionId`，各用自己的 token 各拿一張，各放進自己那筆成績。拿票時帶
  `X-Partner-Authorization`（搭檔的 token，規則同送成績，見 §1）：後端把搭檔簽進票裡，這一局的 `pair_id` 用他算（§3.2）。
  拿票時後端還不知道這一局是單人還是雙人，所以和送成績不同：**有帶這個標頭就驗**，不合格照下表回錯誤、不發票。
  單人局不要帶。
- 票從簽發起 30 天內有效（看伺服器時鐘），當成不透明字串，不要解析。開局拿不到（斷線）時，送成績前再拿一次。
- 拿票不寫資料庫。同一局重拿會拿到新票，舊票照樣能用；但同一局已經存過、要用較高的 `stage` 更新時，
  要帶開局那張票，比它晚一小時以上簽發的票會被拒（`409`，見 §3.5）。同一局的各次送出用同一張票，不要每次重拿。
- 後端更換簽章金鑰（環境變數 `SCORE_TICKET_KEY`）時，所有還沒送出的票都會失效（`400` 成績票無效）。
- 送成績時沒帶票、票不是這位學生這一局的、超過 30 天：`400`，不寫入，不要重送（見 §4）。

拿票的錯誤回應：

| 情況 | HTTP | body |
|---|---|---|
| 成功 | `200` | `{"ticket": "v1.…"}` |
| `gameId` 不是上面 5 個之一（含大小寫不對） | `400` | `{"detail": "不支援的遊戲類型"}` |
| `submissionId` 不是 UUID | `400` | `{"detail": "submissionId 格式錯誤"}` |
| 少了 `gameId` 或 `submissionId` | `422` | Pydantic 驗證錯誤結構 |
| token 缺少、無效、過期或撤銷（有帶搭檔 token 時，搭檔的也一樣） | `401` | `{"detail": "請重新登入"}` |
| 老師 token | `403` | `{"detail": "無權查看其他場域資料"}` |
| 搭檔 token 是老師的 | `403` | `{"detail": "搭檔必須是學生"}` |
| 搭檔 token 與本人是同一位學生 | `400` | `{"detail": "搭檔不可是本人"}` |
| 搭檔不是同一個場域的學生 | `400` | `{"detail": "搭檔必須是同一個場域的學生"}` |

### 3.7 回報被退回的成績：`POST /api/sessions/rejections`

被後端永久退回（`400`、`409`、`422` 等重試也不會成功的 4xx）的成績只留在那台裝置上，學生沒說、老師沒去看，
就沒有人知道。裝置在這位學生登入時回報一次「誰、哪一款、為什麼」，老師在老師平台看得到、處理完標記
（老師端的欄位見 `frontend-integration-guide.md` §2.9）。這裡只存回報，不存成績內容。
本專案的網頁版（`shared/score-outbox.js`）會回報；Unity 要不要做由 Unity 維護者決定。

```
POST /api/sessions/rejections
Authorization: Bearer <這筆成績那位學生的 token>
{ "lessonId": "1140908_DAT", "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10", "mode": "single",
  "currentDay": 5, "stage": 6, "endTime": 1725000360000, "status": 400, "reason": "成績票無效" }
→ 201 { "recorded": true }
```

| 本文欄位 | 說明 |
|---|---|
| `lessonId` | 被退回那筆的 `lessonId`；後端從最後一段認遊戲，認不得時存原字串（最多 20 字） |
| `submissionId` | 被退回那筆的 `submissionId`；不是 UUID 時當成沒有 |
| `mode` | `"double"` 算雙人，其他一律算單人 |
| `currentDay` / `stage` | 被退回那筆的值，整數（整數字串也收） |
| `endTime` | 被退回那筆的 `data.endTime`（Unix 毫秒） |
| `status` | 後端退回時的 HTTP 狀態碼；只收 400–499 |
| `reason` | 後端退回時的 `detail`；最多 255 字，換行等控制字元換成空白 |

- 欄位都可省略、型別不拘：回報的就是被拒的那筆資料，格式可能正是被拒的原因，所以認不得的存 NULL，不回 `422`。
  本文不是 JSON 物件時才回 `422`。
- 身分只取 token，不看回報內容裡的身分。只能回報這位學生自己的成績；雙人兩筆各用各的 token。
- 同一位學生、同一款遊戲、同一個 `submissionId` 只留一列：再回報時更新狀態碼、原因與較高的關卡，不會多一列。
  沒有 `submissionId` 的每次都算一列。網頁版回報成功（`recorded: true`）後在暫存標記已回報，不再回報。
- `recorded: false`：這位學生還沒處理的回報已達 50 筆，而且這筆是新的一局，這次沒存。等老師處理掉一些再回報。
  已有的那一局（同一款遊戲、同一個 `submissionId`）再回報只是更新那一列，不受這個上限限制（#239）。

| 情況 | HTTP | body |
|---|---|---|
| 記下，或已達上限沒記 | `201` | `{"recorded": true}` 或 `{"recorded": false}` |
| token 缺少、無效、過期或撤銷 | `401` | `{"detail": "請重新登入"}` |
| 老師 token | `403` | `{"detail": "無權查看其他場域資料"}` |
| 學生在送出途中被刪除 | `400` | `{"detail": "找不到這位學生"}` |
| 資料庫出錯 | `500` | `{"detail": "資料庫查詢失敗"}` |

---

## 4. 驗證規則與錯誤回應

後端大致依序檢查：本人 token（`401`／`403`）→ 欄位型別（`422`）→ 成績身分與搭檔 token → 數值與格式 →
成績開局票 → 這一天的場次上限 → 寫入。前面的檢查沒過，就不會看到後面的錯誤（例如格式錯的成績，不會回票的錯誤）。

| 情況 | HTTP | body |
|---|---|---|
| 成功 | `201` | `{"sessionId": "...", "message": "已接收"}` |
| 本人 token 缺少、無效、過期或撤銷；雙人模式的搭檔 token 同樣情況 | `401` | `{"detail":"請重新登入"}`，不寫入 |
| 本人 token 是老師的 | `403` | `{"detail":"無權查看其他場域資料"}`，不寫入 |
| 雙人模式的搭檔 token 是老師的 | `403` | `{"detail":"搭檔必須是學生"}`，不寫入 |
| `data.grade`／`caseId`／`school` 跟本人 token 不同（含 `school` 打錯字、送了 §6 表外的值） | `403` | `{"detail":"成績身分與登入學生不符"}`，**不會被儲存**。後端另有一個 `400`「找不到這位學生，成績沒有存進系統」，只在學生於送出途中被刪除時出現 |
| 雙人模式的搭檔 token 與本人是同一位學生 | `400` | `{"detail":"搭檔不可是本人"}` |
| 雙人模式的搭檔不是同一個場域的學生 | `400` | `{"detail":"搭檔必須是同一個場域的學生"}`，不寫入、不要重送（#196） |
| 請求本文超過 64 KiB | `413` | `{"detail":"請求內容太大"}` |
| `mode` 不是 single / double | `422` | Pydantic 驗證錯誤結構 |
| `grade`／`caseId`／`school` 空白、`currentDay` 不在 1–24、少必填欄位（含 `submissionId`） | `422` | Pydantic 驗證錯誤結構 |
| `lessonId` 認不出遊戲 | `400` | `{"detail": "不支援的遊戲：XXX"}`（空白時 `{"detail": "lessonId 不可為空"}`） |
| `startTime`／`endTime` 早於西元 1000 年 | `400` | `{"detail": "時間戳記無效"}`，不寫入（資料庫存不下） |
| `endTime` 早於 `startTime` | `400` | `{"detail": "endTime 不可早於 startTime"}` |
| `endTime` 減 `startTime` 超過 2 小時 | `422` | `{"detail": "單場時長超過上限"}` |
| `mode: "double"` 但遊戲不是 DAT/DCCS/EFT/TGame | `400` | `{"detail": "雙人版僅支援 DAT／DCCS／EFT／TGame"}` |
| 缺 5 個核心 stat 之一 | `400` | `{"detail": "缺少必要統計：DAT_wrong"}` |
| 核心 stat 不是有限數字（`NaN`、`Infinity`、布林、陣列、物件、非數字文字） | `400` | `{"detail": "DAT_correct 必須是數字"}` |
| 正確率不在 0～1、答對或答錯數為負、`stage` 不在 0～6、`duration`／`avgReactionMs`／`focusMs` 超過 2 小時 | `422` | `{"detail": "DAT_accuracy 必須是 0 到 1"}` 等，不寫入 |
| 選填數值格式或範圍不對（見 §2 的選填表） | `400` | `{"detail": "aimRatio 必須是 0 到 1"}`、`{"detail": "levelAccuracy 最多 6 關"}` 等，不寫入 |
| `submissionId` 不是 UUID | `400` | `{"detail": "submissionId 格式錯誤"}` |
| 沒帶成績開局票 `ticket`（見 §3.6） | `400` | `{"detail": "缺少成績票"}`，不寫入、不要重送 |
| 票被改過或格式錯 | `400` | `{"detail": "成績票無效"}` |
| 票不是這位學生、這款遊戲、這個 `submissionId` 的 | `400` | `{"detail": "成績票與這筆成績不符"}` |
| 票超過 30 天 | `400` | `{"detail": "成績票已過期"}` |
| 同一位學生、同一個 `currentDay`、同一款遊戲已有 20 場，又送來新的一場 | `409` | `{"detail":"這一天這款遊戲的場次已達上限"}`；不要重送。已寫入的那一場重送或由第 3 關更新為第 6 關不受影響 |
| 同一位學生把存過的 `submissionId` 用在另一款遊戲（見 §3.5） | `409` | `{"detail":"這個 submissionId 已經用在另一款遊戲的成績"}`；不寫入、原本那一場不動，不要重送 |
| 同一位學生用較高的 `stage` 更新存過的那一場，票卻不是那一局開局時的：比已存那一列的票晚一小時以上簽發，或那一列是 2026-12-19 之前寫入、沒有記下開局票時間（見 §3.5） | `409` | `{"detail":"這一局已經存過，只能用開局時的同一張成績票更新"}`；不寫入、原本那一場不動，不要重送 |
| 同一位學生重送同一個 `submissionId`（見 §3.5） | `201` | 回先前那一筆的 `sessionId`（由學生身分＋`submissionId` 推導，不等於 `submissionId`），不重複寫入 |
| 不同學生送了同一個 `submissionId` | `201` | 各自寫入，`sessionId` 不同 |
| `endTime` 晚於伺服器時間（裝置時鐘快） | `201` | 照常寫入。`end_time` 改存伺服器收件時間，`start_time` 一起往回平移，時長不變；快超過 5 分鐘時後端記一筆警告 |
| 本文最外層帶 `sentAt`（選填，送出當下的裝置時間，Unix 毫秒，與 `lessonId` 同層） | `201` | 後端用伺服器時間減 `sentAt` 當作裝置時鐘偏差：差 1 分鐘以上就把 `start_time`／`end_time` 一起加上偏差（時鐘慢往後移、快往前移），時長不變；校正超過 5 分鐘記一筆警告。每次送出與重送都要重新填當下的時間。`sentAt` 無效、早於 `endTime`，或校正後的 `endTime` 會早於 2020 年（`sentAt` 遠在未來）時忽略，不拒收。後端另外記下收件時間與校正了幾秒（`received_at`、`clock_correction_seconds`，只在分析匯出） |
| 中介平台/資料庫出錯 | `500` | `{"detail": "資料庫寫入失敗"}`（可重送） |

`pairId` 不再使用：單人、雙人送了都會被忽略，不報錯（雙人的 `pair_id` 由後端推導，見 §3.2）。

---

## 5. 各遊戲的模式與分工

| 遊戲 | 單人版 | 雙人版（只有網頁版） |
|---|---|---|
| **DAT** | 照 §2 | 照 §2，`data` 另加 `mode:"double"`，兩位共用 `submissionId`（§3） |
| **DCCS** | 照 §2 | 照 §2，`data` 另加 `mode:"double"`，兩位共用 `submissionId`（§3） |
| **EFT** | 照 §2 | 照 §2，`data` 另加 `mode:"double"`，兩位共用 `submissionId`（§3） |
| **TGame** | 照 §2 | 照 §2，`data` 另加 `mode:"double"`，兩位共用 `submissionId`（§3） |
| **IM** | 照 §2 | 沒有雙人版；送 `mode:"double"` 回 `400` |

雙人版欄只有本專案的網頁版在用；Unity 只送單人版。

**所有負責人都要確認**（見 §6）：你的 build 送的 `data.school` 字串，用 §6 表格裡的
代碼（`KMU` / `NTHU-01` … `NTHU-07`），逐字對照。

---

## 6. `school` 字串必須三方對齊 ⚠️（已定案）

`data.school` 是把「學生、成績、場域、老師」串起來的鍵。中介平台只收已登記的 8 個場域
（下表）。送成績要帶學生 token，`school` 跟 token 的場域不同就回 403「成績身分與登入學生不符」，
送了表外的字串（打錯字、全形半形、破折號變體）也一樣被拒，**那筆成績不會被儲存**。所以務必逐字對照。

廠商把命名交給後端決定，**已定案**（完整說明見 `docs/school-directory.md`）：

| Unity build 送的 `data.school` | 場域 |
|---|---|
| `KMU` | 高雄醫學大學 |
| `NTHU-01` | 清華大學（第一場） |
| `NTHU-02` | 清華大學（第二場） |
| `NTHU-03` | 清華大學（第三場） |
| `NTHU-04` | 清華大學（第四場） |
| `NTHU-05` | 清華大學（第五場） |
| `NTHU-06` | 清華大學（第六場） |
| `NTHU-07` | 清華大學（第七場） |

- 大寫英數字 + **半形**連字號 `-`。寫死進 build 前逐字對照本表（特別注意連字號不要
  打成 `–` 或 `－`）。
- 最穩的做法是不寫死：用學生登入回應（或 `GET /api/auth/me`）給的 `school`。
- 哪個場域對到 `NTHU-0X` 的哪一號，請跟後端／廠商確認對應關係後再寫死。

---

## 7. 交接 checklist

給 Unity 負責人（只有單人版）：

- [ ] 用 `POST /api/auth/student/login` 登入（§0.1），headers 帶 `Authorization: Bearer <本人學生 token>`
- [ ] 開局時產 `submissionId`（§3.5），放進 `data.submissionId`，重送沿用
- [ ] 開局時拿成績開局票（§3.6），放進 payload 最外層的 `ticket`
- [ ] `data.school` 用 §6 表格的代碼
- [ ] 素材清單改叫 `GET /api/assets/me`（§0.2）
- [ ] （選）回報被退回的成績（§3.7）
- [ ] （選）如果研究需要保留遊戲專屬細項欄位，跟後端負責人提出

---

## 8. 快速自測（curl）

```bash
BASE=http://127.0.0.1:5001 # 使用獨立測試庫；先取得兩個學生登入 token

# 先用本人 token 拿這一局的成績開局票（§3.6），把回應的 ticket 填進下面的 "ticket"。雙人局拿票也帶搭檔的 token
curl -X POST "$BASE/api/sessions/ticket" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $STUDENT_TOKEN" \
  -H "X-Partner-Authorization: Bearer $PARTNER_TOKEN" \
  -d '{"gameId": "DAT", "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10"}'
# → {"ticket":"v1...."}

# 雙人版 DAT（網頁版才有；Unity 只送單人版）
curl -X POST "$BASE/api/sessions" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $STUDENT_TOKEN" \
  -H "X-Partner-Authorization: Bearer $PARTNER_TOKEN" -d '{
  "lessonId": "test_DAT",
  "ticket": "<上一步拿到的 ticket>",
  "data": {
    "grade": "G1", "caseId": "S99", "school": "KMU",
    "currentDay": 1, "startTime": 1725000000000, "endTime": 1725000360000,
    "mode": "double",
    "submissionId": "0b9a4c1e-5d2f-4a63-8e17-3c6f9d2a7b10",
    "stats": [
      {"apiname":"DAT_correct","value":20},{"apiname":"DAT_wrong","value":2},
      {"apiname":"DAT_accuracy","value":0.9},{"apiname":"DAT_duration","value":176000},
      {"apiname":"DAT_stage","value":6}
    ]
  }
}'
# → {"sessionId":"...","message":"已接收"}
```

此範例須使用與 token 相同的年級、個案、場域；不要寫入正式庫作測試。

## 上線狀態與 Unity 驗收

Unity 原始碼不在本專案，由 Unity 維護者完成 headers、登入驗證、失效處理與待送資料保留。
後端與網頁版已上線：Railway 的 `webgames` 服務在 `main` 合併後自動部署，這份寫的規則合併後就在正式站生效。
還沒升級的 Unity build（沒帶學生 token、`submissionId` 或成績開局票）送來的成績會被拒（`401`／`422`／`400`），不寫入。
Unity 升級後、對正式站送成績前，要驗收：正常單人、401／403 不寫入、沒帶票回 400。
