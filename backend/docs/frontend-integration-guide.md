# 前端串接指南：帳密登入 + 學生進度檢視

給前端組員（vanilla JS + Canvas）。這份文件是 **API 契約 + 畫面流程**，看這份就能開始
設計介面與寫串接，不需要讀後端程式碼。

- 對應後端設計：
  [`specs/2026-09-08-teacher-directory-login-design.md`](superpowers/specs/2026-09-08-teacher-directory-login-design.md)（原始的選單式登入設計，**已被下面這份 ADR 推翻密碼相關的部分**）、
  [`specs/2026-09-08-single-vs-double-player-mode-design.md`](superpowers/specs/2026-09-08-single-vs-double-player-mode-design.md)（單／雙人模式，仍有效）、
  [`adr/0004-teacher-student-password-login.md`](adr/0004-teacher-student-password-login.md)（2026-09-11：廠商改口要帳密登入，這份文件已依此改寫）
- 狀態：契約**已定案**、後端**已實作**，`uv run pytest` 全綠（含帳密登入的授權測試）。

---

## 0. 開始前必讀

### 0.1 Base URL

| 環境 | Base URL |
|---|---|
| 正式（Railway） | `https://webgames-production-a67122fc.up.railway.app`（頁面在 `/app/`，API 在同網域 `/api`） |
| 本機後端 | `http://127.0.0.1:5001` |

存活檢查：`GET {BASE_URL}/health` → `{"status":"ok"}`。
互動式 API 文件（Swagger UI）：`/docs` 預設關閉，正式站沒有；本機在 `backend/.env` 設 `API_DOCS=1` 後看 `http://127.0.0.1:5001/docs`。

`/demo` 已轉至 `/app/Teacher_platform/index.html`。現行登入入口為 `/app/Home/index.html`，
舊 `/app/index.html`、`/app/dms.html`、`/app/games.html` 及遊戲入口統一轉至新版。
跨網域不搬移 token，須重新登入。

### 0.2 帳密登入（2026-09-11 起，取代原本的「選單式免密碼」）

> **這節整段改寫**：廠商從「下拉選人、無密碼」改口為「老師與學生都要帳號＋密碼」，
> 且老師只能看自己管轄場域的學生。見
> [`docs/adr/0004-teacher-student-password-login.md`](adr/0004-teacher-student-password-login.md)。

- 登入表單**只有「帳號＋密碼」兩欄**（跟你的 mockup 圖2～圖4 對齊），老師、學生
  皆同，**沒有選場域這一步**。
- 帳號是後端另外指派的**全域唯一**字串（老師 `T001` 這種格式、學生 `S001` 這種
  格式），**跟老師姓名／`studentKey`（`grade_caseId`）是兩回事**——姓名只在
  `school` 內唯一、`studentKey` 每個場域都會重複，都不能拿來當登入帳號，這是
  這次特地加 `account` 欄位的原因（見 ADR 0004）。姓名／`studentKey`/`school`
  是登入**成功後**回應裡的顯示資訊，不是登入時要輸入的東西。
- 密碼（和帳號）由後端/管理者預先指派，不是自助註冊。
- 登入成功會拿到一組 `token`（不透明字串，閒置 30 分鐘後過期，持續操作最多 8 小時）。**之後所有會回傳學生
  資料的 API，都要在 header 帶 `Authorization: Bearer <token>`**，否則回 `401`。
- 後端會**強制**做場域隔離，不是只有前端 UI 藏起來：老師 token 查別場域一律
  `403`；學生 token 只能查自己，查別人也是 `403`。就算你手動用 curl 帶著自己的
  token 打別人的資料也一樣會被擋。
- `GET /api/schools`、`GET /api/schools/{school}/teachers` **不是登入流程的一部分**，
  登入頁不用呼叫。2026-12-19 起這兩支要帶老師 token，後者只能查自己的場域。

登入端點見 §2.0。前端狀態機（§6）也一併更新——`Teacher_platform/` 現在直接信任登入結果，
不再有「選場域→選老師」兩層下拉。

### 0.3 CORS（已設定，但你要告訴後端你的網址）

後端**已加上 CORS**。放行哪些來源由後端的環境變數 `CORS_ALLOW_ORIGINS` 決定：

| `CORS_ALLOW_ORIGINS` 的值 | 效果 |
|---|---|
| 留空（預設） | 放行常見的本機前端 dev server：`http://localhost` 與 `http://127.0.0.1` 的 `3000` / `5173` / `5500` / `8080` 埠 |
| `*` | 放行**所有**來源（早期開發最省事，正式環境不要用） |
| `http://localhost:5173,https://foo.example` | 只放行清單裡這幾個（逗號分隔） |

**你要做的事**：

1. **本機開發**：如果你的 dev server 是上表那 4 個常見埠之一（Vite 5173、CRA 3000、
   Live Server 5500…），**開箱即用，什麼都不用做**。用別的埠就把埠號告訴後端。
2. **用 `file://` 直接開 HTML**（沒有 dev server）：CORS 對 `file://` 沒用，請至少用
   `python -m http.server` 或 Live Server 起一個 `http://localhost:...`。
3. **要部署到正式網域**：把你的正式網址（例如 `https://xxx.pages.dev`）給後端，
   請他加進 Railway `webgames` 服務的 `CORS_ALLOW_ORIGINS` 環境變數（前端與後端同網域、放在 `/app/` 底下時不用設）。

> API 沒有 cookie／session，所以 `fetch` **不要**帶 `credentials: 'include'`（帶了反而會被
> CORS 擋）。預設的 `fetch(url)` 就對了。

### 0.4 共通規則

| 規則 | 說明 |
|---|---|
| 編碼 | 一律 UTF-8，回應 `Content-Type: application/json` |
| 中文路徑參數 | `school` 出現在網址路徑時（端點 2）要 `encodeURIComponent()` |
| 時間字串 | 格式一律 `"YYYY-MM-DD HH:MM:SS"`（空格分隔、到秒），字串本身不帶時區，但**一律是 UTC**（`startTime`、`endTime`、`lastPlayedAt`、trends 的 `time` 都是）。顯示前要轉成本地時間，例如 `new Date(value.replace(" ", "T") + "Z")`；直接印出來在台灣會早 8 小時。同格式的 UTC 字串直接比字串就是實際先後，排序不用先轉 |
| 未結束的場次 | `endTime` 會是**空字串 `""`**（不是 `null`）。要判斷「未結束」用 `endTime === ""` |
| 零場次的欄位 | `lastPlayedAt` 是 `null`；`stats` 是 `null` |
| 空結果 | 集合端點回 `200` + 空陣列，**不是 404**（見各端點說明） |
| 錯誤 | 見 §5 |

### 0.5 場域字串（`school`）

`school` 這個字串是整個系統的 join key。已定案為短代碼：`KMU`、`NTHU-01`…`NTHU-07`
（見 `docs/school-directory.md`）。顯示名稱（`displayName`，如「清華大學（第一場）」）
之後廠商可能微調。

登入後的回應（`TeacherLoginResponse.school`／`StudentLoginResponse.school`）給的是
**代碼**（例如 `KMU`），不是 `displayName`。目前的老師頁（`Teacher_platform/`）直接顯示代碼，
沒有另外轉成中文顯示名稱——如果你想顯示更友善的名稱，可以自己呼叫 `GET /api/schools`
（須老師 token）把代碼對照成 `displayName`，**不要在前端寫死對照表**，場域字串之前就
翻過一次盤，別重演。

---

## 1. 兩條使用流程（2026-09-11 更新：都要先登入）

### 1.1 學生端

```
POST /api/auth/student/login {account, password}
    → 拿到 token + studentKey/grade/caseId/school（顯示用）
    （雙人模式改用 POST /api/auth/student/pair-login，兩位一起送、兩位都通過才登入）
    → 進遊戲大廳（Select/），不再是進度頁
```

小朋友端的落地頁是遊戲大廳（`Select/`），不是進度頁。大廳用 `/report` 算同一個課次各遊戲的
進度，見 §2.6 的備註。

### 1.2 老師端

```
POST /api/auth/teacher/login {account, password}
    → 拿到 token + teacherId/teacherName/school（顯示用），存起來，之後每支 API 都要帶
GET  /api/me/students        （帶 Authorization）
    → 老師檢視頁第一畫面：名下所有學生的概況表，點其中一位
GET  /api/students/{studentKey}/report?school={school}  （帶 Authorization）
    → 該學生的進度頁
```

> 老師與學生看到的「進度頁」是**同一個** `/report` 端點、同一份資料。差別只在
> 進入方式，以及現在都要帶 token。

---

## 2. 端點詳規

### 2.0 登入（新增）

#### `POST /api/auth/teacher/login`

**Request body**（帳號是後端另外指派的字串，例如 `T001`，不是老師姓名）
```json
{ "account": "T001", "password": "..." }
```

**Response 200**
```json
{ "token": "…", "teacherId": 1, "teacherName": "吳老師", "school": "KMU", "expiresAt": "2026-09-29T09:00:00+00:00", "expiresIn": 1800 }
```

`expiresAt` 是伺服器時鐘的到期時間；`expiresIn` 是剩餘秒數。前端算自動登出時間請用
**「收到回應時的 `Date.now()` + `expiresIn` × 1000」**，不要拿 `expiresAt` 直接跟裝置時鐘比：
裝置時鐘快 N 分鐘，登入就會少 N 分鐘，快超過效期會一登入就被登出。只有舊後端沒有
`expiresIn` 時才退回用 `expiresAt`。

`teacherName`／`school` 是**顯示用**的資訊，登入成功才知道，不是登入輸入。

**Response 401**（帳號或密碼錯）
```json
{ "detail": "帳號或密碼錯誤" }
```

#### `POST /api/auth/student/login`

**Request body**（帳號是後端另外指派的字串，例如 `S001`，不是 `studentKey`）
```json
{ "account": "S001", "password": "..." }
```

**Response 200**
```json
{ "token": "…", "studentKey": "G1_S01", "grade": "G1", "caseId": "S01", "school": "KMU", "expiresAt": "2026-09-29T09:00:00+00:00", "expiresIn": 1800 }
```

`studentKey`／`school` 同樣是顯示用資訊。

**Response 401**：`{"detail":"帳號或密碼錯誤"}`（帳號不存在或密碼錯，不分辨；帳號不存在時後端
也會跑一次同樣成本的密碼雜湊，回應時間不會透露帳號是否存在）。

**Response 429**：同一個帳號 15 分鐘內密碼錯 10 次後鎖定，`{"detail":"密碼錯誤次數太多，…"}`，
`Retry-After` 標頭是還要等的秒數。學生可請老師解除鎖定，老師只能等。

**Response 503**：同時登入的人太多（後端最多同時處理 16 個登入），`{"detail":"目前登入的人太多，請稍後再試"}`，
`Retry-After: 3`。後端沒有核對密碼，不算一次失敗；顯示訊息，讓使用者過幾秒再按一次。
`shared/api.js` 有 `detail` 時顯示它，沒有 `detail` 的 `503`（例如轉送主機回的）照一般伺服器錯誤顯示。

雙人模式**不要**呼叫這支兩次，改用下面的 `pair-login`：一位一位登入的話，第二位密碼錯時，
第一位在別處的登入已經被接手作廢（#138）。

#### `POST /api/auth/student/pair-login`（雙人模式）

**Request body**：依序是學生 1、學生 2，剛好兩位。
```json
{ "students": [ { "account": "S001", "password": "..." }, { "account": "S002", "password": "..." } ] }
```

**Response 200**：兩位都核對通過，後端在同一個交易裡替兩位接手登入（各自原本的登入失效，同單人登入）。
`students` 每一項同單人登入的回應，順序同請求。
```json
{ "students": [ { "token": "…", "studentKey": "G1_S01", … }, { "token": "…", "studentKey": "G1_S02", … } ] }
```

**失敗**：任一位失敗時兩位都**不**接手，兩位原本在別處的登入都不受影響。依序核對，學生 1 失敗就不核對學生 2。
狀態碼和 `detail` 同單人登入（`401`、`429`、`503`、`500`），多一個 `player` 欄位（`1` 或 `2`）說是哪一位，
例如 `{"detail":"帳號或密碼錯誤","player":2}`。兩格填同一個帳號回 `400`
`{"detail":"兩位學生要使用不同的帳號"}`（不核對密碼）。
`shared/api.js` 的 `loginStudentPair()` 包好了：成功回 `{students}`，`401` 回 `{wrongPlayer}`，
其他失敗拋出的錯誤帶 `err.player`；`Home/app.js` 據此顯示「學生 2 帳號或密碼錯誤」「學生 1：…」。

#### `POST /api/auth/logout`

帶 `Authorization: Bearer <token>`，登出當前 token。找不到 token 也回 `204`
（冪等，不算錯誤）。

#### 之後怎麼用 `token`

拿到 `token` 後，**除了 `/api/auth/*/login`、`/api/games` 之外的所有端點都要帶**：

```js
fetch(url, { headers: { Authorization: `Bearer ${token}` } })
```

沒帶 → `401 {"detail":"請重新登入"}`；token 過期或無效 → 同樣 `401`，前端該清掉
本地存的登入狀態、導回登入頁。查到不屬於自己（場域不符/別的學生）的資料 →
`403 {"detail":"無權查看其他場域資料"}`，這不是「輸入打錯」，是後端主動擋下，UI
可以直接顯示「無權限」而不用猜。

---

### 2.1 `GET /api/schools`

場域清單。**不再是登入流程的一部分**（登入表單只有帳號＋密碼），留著給你需要把
`school` 代碼轉成中文顯示名稱時用（見 §0.5）。

**Request**：無參數，header 帶老師的 `Authorization: Bearer <token>`。沒帶回 `401`，學生 token 回 `403`。

**Response 200**
```json
{
  "schools": [
    { "school": "KMU",     "displayName": "高雄醫學大學" },
    { "school": "NTHU-01", "displayName": "清華大學（第一場）" }
  ]
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `schools[].school` | string | 場域識別字串。**後續呼叫原樣帶回**，不要顯示給使用者 |
| `schools[].displayName` | string | 下拉顯示文字 |

- 已依後端排序好（`sort_order`），前端**照順序顯示即可**，不要再自己排。
- 沒有任何場域時 `schools` 為 `[]`（仍是 200）。

---

### 2.2 `GET /api/schools/{school}/teachers`

自己場域的老師清單，要帶老師 token。**不再是登入流程的一部分**——登入不用選老師姓名，
直接輸入帳號密碼即可。`teacherId` 就是老師的登入帳號編號，所以不對沒登入的人公開。

**Request**：`{school}` 是**路徑參數**，中文要 encode。

```js
const url = `${BASE}/api/schools/${encodeURIComponent(school)}/teachers`;
```

**Response 200**
```json
{
  "school": "KMU",
  "teachers": [
    { "teacherId": 1, "name": "吳老師" },
    { "teacherId": 2, "name": "林老師" }
  ]
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `school` | string | 回顯你傳的路徑參數 |
| `teachers[].teacherId` | int | 老師識別碼，下一步要用 |
| `teachers[].name` | string | 顯示名稱 |

- 已依 `teacherId`（＝建立順序）排序。
- **`{school}` 不是自己的場域（包含不存在的場域）回 `403`**。沒帶 token 回 `401`。

---

### 2.3 `GET /api/me/students` ★ 登入後請改叫這支

老師登入後名下的學生清單（＝該老師所屬場域的**全部**學生）。老師檢視頁的第一畫面。
**身份完全來自 `token`**，不用（也不能）自己指定 `teacherId`。

**Request**：帶 `Authorization` header，無其他參數。

**Response 200**：形狀跟下面 2.3.1 的 `/api/teachers/{teacherId}/students` 完全一樣。

**Response 401**：沒帶 token / token 無效或過期。

---

### 2.3.1 `GET /api/teachers/{teacherId}/students`（舊端點，相容用）

跟 2.3 資料形狀相同，差別是路徑帶 `teacherId`。**新前端請直接用 2.3
的 `/api/me/students`**，不用查自己的 `teacherId` 再組這支 URL。保留這支只是
不讓舊呼叫端（既有測試）馬上壞掉。

**Request**：`{teacherId}` 是路徑參數（整數），**且必須帶 token、且 token 的
`teacherId` 要等於這個路徑參數**——查別人的 `teacherId` 會 `403`，不是查到別人資料。

**Response 200**
```json
{
  "teacherId": 1,
  "teacherName": "吳老師",
  "school": "KMU",
  "studentCount": 2,
  "students": [
    {
      "studentKey": "G1_S01",
      "grade": "G1",
      "caseId": "S01",
      "school": "KMU",
      "sessionCount": 12,
      "lastPlayedAt": "2026-09-05 14:30:00"
    },
    {
      "studentKey": "G1_S02",
      "grade": "G1",
      "caseId": "S02",
      "school": "KMU",
      "sessionCount": 0,
      "lastPlayedAt": null
    }
  ]
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `teacherName` | string | 顯示用 |
| `school` | string | 該老師的場域；點進學生時 `/report` 要帶這個 |
| `studentCount` | int | 等同 `students.length` |
| `students[].studentKey` | string | `grade_caseId`，例 `G1_S01`。查 `/report` 要用 |
| `students[].sessionCount` | int | **所有模式合計**的場次數（含未完成場次），不分單雙人 |
| `students[].lastPlayedAt` | string \| null | 最後遊玩時間；**零場次為 `null`** |

- **零場次的學生也會列出**（`sessionCount: 0`）—— 這是名冊，不是「玩過的人」。
- 排序：`school, grade, caseId`。
- **`teacherId` 不是登入老師自己的回 `403`**：`{"detail": "無權查看其他場域資料"}`。後端另有一個 `404`「查無此老師」，
  只有登入老師自己的資料不見了才會出現，實際上碰不到。

---

### 2.4 `GET /api/students?school={school}`（老師專用，須登入）

某場域的學生清單。**2026-09-11 起改為老師專用、只能查自己場域**——原本學生端
用這支查全場域名冊的用法已經不成立（學生現在直接登入進遊戲大廳，不會走這條路）。

**Request**：帶 `Authorization`（老師 token）。

| 參數 | 位置 | 必填 | 說明 |
|---|---|---|---|
| `school` | query | 否 | 不給預設為登入老師自己的場域。**帶了跟自己場域不同的值會 403**，不會回別人的資料，也不會回「所有場域」 |

**Response 200**：`{school, studentCount, students}`。`students[]` 的欄位與 2.3 相同；沒有 `teacherId`、`teacherName`。
`school` 回顯查詢參數，沒帶 `school` 時為 `null`。
**Response 403**：`school` 跟登入老師的場域不同。

> 名冊沒有「學生姓名」欄位，只有 `studentKey`（`G1_S01` 這種）。

---

### 2.5 `GET /api/students/{studentKey}/sessions?school={school}`

單一學生的**場次清單**（輕量版，只有時間，沒有成績數字）。適合做「歷程時間軸」。
**須登入**：老師 token 只能查自己場域的學生；學生 token 只能查自己。

**Request**：帶 `Authorization`。

| 參數 | 位置 | 必填 | 說明 |
|---|---|---|---|
| `studentKey` | path | ✅ | `grade_caseId`，例 `G1_S01` |
| `school` | query | ✅ | |
| `game_type` | query | 否 | `DAT` / `DCCS` / `EFT` / `IM` / `TGame`（大小寫不拘） |
| `mode` | query | 否 | `single` / `double` |

**Response 403**：老師查別場域的學生，或學生查別人。

**Response 200**
```json
{
  "studentKey": "G1_S01",
  "grade": "G1",
  "caseId": "S01",
  "school": "KMU",
  "sessions": [
    { "sessionId": "6f1c…", "gameType": "DAT", "mode": "single", "currentDay": 5, "startTime": "2026-09-05 12:00:00", "endTime": "2026-09-05 12:06:00" },
    { "sessionId": "9a2b…", "gameType": "DAT", "mode": "double", "currentDay": 7, "startTime": "2026-09-08 14:00:00", "endTime": "2026-09-08 14:06:00" }
  ]
}
```

- `sessions` 依 `startTime` **由新到舊**。
- 未知學生回 `200` + `sessions: []`。

---

### 2.6 `GET /api/students/{studentKey}/report?school={school}` ★ 主要端點

單一學生的**完整進度報告**：場次明細 + 各遊戲彙總 + 趨勢序列。老師檢視頁靠這支。
**須登入**，授權規則同 2.5。

> 學生登入後的落地頁是遊戲大廳（§1.1）。大廳（`Select/`）用學生自己的 token 叫這支，
> 算同一個課次各遊戲的進度；遊戲頁也用它判斷要不要從第 4 關開始（`shared/second-half.js`）。

**Request**：帶 `Authorization`。

| 參數 | 位置 | 必填 | 說明 |
|---|---|---|---|
| `studentKey` | path | ✅ | `grade_caseId` |
| `school` | query | ✅ | |
| `game_type` | query | 否 | 篩單一遊戲 |
| `mode` | query | 否 | `single` / `double`；不給則兩種都回 |

**Response 200**
```json
{
  "studentKey": "G1_S01",
  "grade": "G1",
  "caseId": "S01",
  "school": "KMU",
  "totalSessions": 4,
  "records": [
    {
      "sessionId": "6f1c…",
      "gameType": "DAT",
      "mode": "single",
      "currentDay": 5,
      "startTime": "2026-09-05 12:00:00",
      "endTime": "2026-09-05 12:06:00",
      "stats": {
        "correctCount": 18,
        "wrongCount": 3,
        "accuracy": 0.85,
        "duration": 175635,
        "stage": 6
      }
    },
    {
      "sessionId": "9a2b…",
      "gameType": "DAT",
      "mode": "double",
      "currentDay": 7,
      "startTime": "2026-09-08 14:00:00",
      "endTime": "2026-09-08 14:06:00",
      "stats": { "correctCount": 20, "wrongCount": 2, "accuracy": 0.90, "duration": 176000, "stage": 6 }
    }
  ],
  "summaryByGame": [
    { "gameType": "DAT", "mode": "single", "sessionCount": 1, "totalCorrect": 18, "totalWrong": 3, "avgAccuracy": 0.85, "totalDuration": 175635 },
    { "gameType": "DAT", "mode": "double", "sessionCount": 1, "totalCorrect": 20, "totalWrong": 2, "avgAccuracy": 0.90, "totalDuration": 176000 }
  ],
  "trends": [
    {
      "gameType": "DAT",
      "mode": "single",
      "items": [
        { "type": "correctCount", "stats": [ { "time": "2026-09-05 12:00:00", "value": 18 } ] },
        { "type": "wrongCount",   "stats": [ { "time": "2026-09-05 12:00:00", "value": 3 } ] },
        { "type": "accuracy",     "stats": [ { "time": "2026-09-05 12:00:00", "value": 0.85 } ] }
      ]
    },
    { "gameType": "DAT", "mode": "double", "items": [ "…同結構…" ] }
  ]
}
```

#### `records[]` — 每一場的明細

| 欄位 | 型別 | 說明 |
|---|---|---|
| `sessionId` | string | 場次 UUID |
| `gameType` | string | `DAT` / `DCCS` / `EFT` / `IM` / `TGame` |
| `mode` | string | `single` / `double` |
| `currentDay` | int | 第幾個施測日（1..24 之類） |
| `startTime` / `endTime` | string | 未結束時 `endTime` 為 `""` |
| `stats` | object \| **null** | 沒有對應成績列時為 `null`（例如場次剛開始就中斷） |
| `stats.accuracy` | float | **0–1 的小數**（0.85 = 85%）。要顯示百分比自己 `×100` |
| `stats.duration` | number | **毫秒** |
| `stats.stage` | int | 打到第幾關（0–6） |
| `stats.levelAccuracy` | number[] \| null | 第 1 關起每一關的正確率（0–1）；沒有時為 `null` |
| `stats.avgReactionMs` | number \| null | 平均反應時間（毫秒） |
| `stats.questionCount` | int \| null | 題數；指令出擊不送 |
| `stats.aimRatio` / `stats.focusMs` | number \| null | 只有動物追擊令：準心瞄準比例（0–1）／準心與目標重疊的累計時間（毫秒） |

`records` 依 `startTime` 由新到舊。

#### `summaryByGame[]` — 各「遊戲 × 模式」彙總

- **分組鍵是 `(gameType, mode)`**，不是只有 `gameType`。同一款遊戲最多拆成
  `single` + `double` 兩列。
- 排序：先 `gameType`（字母序），再 `mode`（**`single` 一定排在 `double` 前面**）。
- 某遊戲只有單人版紀錄，就只有一列 `mode: "single"`，**不會硬生一列空的 double**。
- `IM` 永遠只有 `single`。
- `avgAccuracy` 是該組所有場次 accuracy 的平均（0–1，四捨五入到小數第 2 位）。
- 前端把 `(gameType, mode)` 當成**一個顯示單位**，例如卡片標題「DAT（雙人）」。

#### `trends[]` — 趨勢折線用的時間序列

- 同樣依 `(gameType, mode)` 分組、同樣排序規則。
- 每個 trend 群固定有 3 個 `items`，`type` 依序為 `correctCount`、`wrongCount`、`accuracy`。
- 每個 `item.stats` 是 `{time, value}` 陣列，**由舊到新**（可直接畫成 X=time、Y=value）。
- `stats` 為 `null` 的場次不會進 trends。
- **單人版與雙人版務必畫成兩條線**（難度不同，混在一條線上會誤導「進步」）。

#### `mode` 篩選

- `/report?school=KMU&mode=double` → 只回雙人版；`summaryByGame` / `trends` 只剩 double。
- 可與 `game_type` 併用：`/report?school=KMU&game_type=DAT&mode=single`。
- 傳非法值（如 `mode=foo`）→ **不報錯**，只是查不到、回空結果（跟 `game_type` 亂打行為一致）。

---

### 2.7 `GET /api/games`（新增，遊戲大廳用）

靜態遊戲清單，公開端點，不用登入、不含任何學生資料。

**Response 200**
```json
{
  "games": [
    { "gameType": "DAT",   "doubleCapable": true },
    { "gameType": "DCCS",  "doubleCapable": true },
    { "gameType": "EFT",   "doubleCapable": true },
    { "gameType": "IM",    "doubleCapable": false },
    { "gameType": "TGame", "doubleCapable": true }
  ]
}
```

- 依 `gameType` 字母序排列，固定 5 項。
- `doubleCapable: false` 的遊戲（`IM`）在雙人模式下**不要顯示**卡片
  （目前沒有雙人版）。
- 現行前端沒有呼叫這支：遊戲清單寫在 `shared/api.js` 的 `GAMES`，雙人選單在
  `Select/app.js` 排除指令出擊。新增或下架遊戲時，後端（`KNOWN_GAME_NAMES`／
  `DOUBLE_CAPABLE_GAMES`）和 `shared/api.js` 要一起改。

---

## 3. `mode`（單／雙人版）你需要知道的

- DAT / DCCS / EFT / TGame 各有「單人版」與「雙人版」（一台裝置兩個小孩一起玩）。
- 雙人版成績欄位與單人版**完全一樣**，沒有合作／對戰新指標。
- 每位學生記自己一筆，所以在「單一學生」的報告頁裡，一場雙人局也只看到這位學生那筆。
- 對前端的唯一影響：**凡是標示遊戲的地方都多一個 `mode`**，`summaryByGame` / `trends`
  的元素數量可能變多（同一遊戲拆 single/double 兩份）。
- `pair_id`（雙人局搭檔連結）不會出現在 `/report`、`/sessions` 的回應裡，前端用不到；只有分析匯出（`analysis-export.md`）會回 `pairId`。

---

## 4. PDF 圖表 ↔ API 欄位對照

（依 `中介平台資料JennyLin.pdf` 第 4–9 頁）

| PDF 圖表 | 資料來源 |
|---|---|
| 平均正確率趨勢圖 | `trends[].items[type=="accuracy"]` |
| 答對／答錯數趨勢 | `trends[].items[type=="correctCount" / "wrongCount"]` |
| 五個遊戲平均表現比較 | `summaryByGame[].avgAccuracy`（按 gameType 聚合） |
| 各遊戲場次數 | `summaryByGame[].sessionCount` |
| 遊玩時長 | `summaryByGame[].totalDuration`（毫秒） |

> 第 4 頁「五個遊戲平均表現比較」圖：加入雙人版後最多會有 **9 條**（5 單人 + 4 雙人）。
> 版面請預留。

---

## 5. 錯誤處理

| 狀況 | HTTP | body | 前端該做的 |
|---|---|---|---|
| 正常 | `200` | 資料 | — |
| 建立場次成功（`POST /api/sessions`，遊戲頁經 `shared/api.js` 送出） | `201` | — | — |
| 帳號或密碼錯（登入端點） | `401` | `{"detail":"帳號或密碼錯誤"}` | 顯示在登入表單上，**不要**指出是帳號還是密碼錯 |
| 同一個帳號密碼錯太多次（登入端點） | `429` | `{"detail":"密碼錯誤次數太多，…"}`，`Retry-After` 為秒數 | 顯示訊息，不要自動重試 |
| 同時登入的人太多（登入端點） | `503` | `{"detail":"目前登入的人太多，請稍後再試"}`，`Retry-After: 3` | 顯示訊息，讓使用者過幾秒再試 |
| 請求本文超過 64 KiB（所有端點） | `413` | `{"detail":"請求內容太大"}` | 不會發生在正常使用；一筆成績約 1 KB。`score-outbox.js` 把 `413` 當成永久拒絕（移到 rejected、不再重送），成績欄位變多時要確認仍遠小於上限 |
| 沒帶 token / token 無效或過期（受保護端點） | `401` | `{"detail":"請重新登入"}` | 清掉本地登入狀態，導回登入頁 |
| 查到不屬於自己的資料（老師查別場域、學生查別人） | `403` | `{"detail":"無權查看其他場域資料"}` | 顯示「無權限」，不是「查無資料」 |
| `studentKey` 格式錯（不是 `grade_caseId`） | `400` | `{"detail":"studentKey 格式應為 G1_S03（grade_caseId）"}` | 檢查自己組的字串 |
| `teacherId` 不是登入老師自己的（2.3.1 舊端點） | `403` | `{"detail":"無權查看其他場域資料"}` | 顯示「無權限」 |
| 未知場域（跟登入老師的場域不同） | `403` | `{"detail":"無權查看其他場域資料"}` | 顯示「無權限」 |
| 自己場域內的未知學生 / 篩選後為空 | `200` | 空陣列或空 records | 顯示「查無資料」空狀態，**不是錯誤** |
| 後端 DB 掛掉 | `500` | `{"detail":"資料庫查詢失敗"}` | 顯示通用錯誤 + 重試按鈕。**訊息不含細節**，別想從 body 解析原因 |
| 少必填 query（如漏 `school`） | `422` | FastAPI 驗證錯誤結構 | 開發期修好即可 |

所有錯誤 body 都是 `{"detail": "..."}`（422 例外，是 FastAPI 的陣列結構）。

---

## 6. 前端狀態機（2026-09-11 更新：登入即身份確認）

```
選身分    → "student" | "teacher"
老師：
  填帳號+密碼 → POST /api/auth/teacher/login {account, password}
            → state.token / state.teacherId / state.teacherName / state.school
  進 Teacher_platform/ → GET /api/me/students（帶 token）
            → 場域總覽：對名冊上每位學生各發一次 GET /report（同時最多 6 個）
            → 選學生 → 再發一次該生的 GET /report（帶 token）
學生（單人）：
  選模式=單人
  填帳號+密碼 → POST /api/auth/student/login {account, password}
            → state.token / state.studentKey / state.school
  進 Select/ → 選遊戲 → Tutorial/ 說明頁 → 遊戲
學生（雙人）：
  選模式=雙人
  兩組帳號+密碼，一起 POST /api/auth/student/pair-login（兩位都通過才登入）
            → state.student1Token / state.student2Token（各自的 token/身份）
  進 Select/ → 只顯示有雙人版的遊戲
```

- `token` 是之後每支受保護 API 都要帶的東西，存在各分頁的 `sessionStorage`。另有一份副本在
  `localStorage`（`webgame_login`，`shared/login-share.js`），讓同一個瀏覽器的新分頁沿用登入：
  最後一個分頁關掉 30 秒後不再沿用；超過 3 分鐘沒有分頁回報時，下次載入頁面會刪除副本並向後端登出。
- 收到 `401` → 清掉 `sessionStorage` 裡的登入狀態、導回 `Home/`（token 過期了）。
- 「登出」＝呼叫 `POST /api/auth/logout`（best-effort，失敗也沒關係）＋清掉
  `sessionStorage`＋導回登入頁。
- `Teacher_platform/` 不再需要「選場域→選老師」兩層下拉——登入那一刻身份就確定了。

---

## 7. 快速自測（curl）

後端本機跑起來（`uv run uvicorn main:app --port 5001`）+ 灌好參照資料
（`uv run python seed_directory.py`，會印出這次新指派的老師「場域/姓名/帳號/密碼」，
記下帳號+密碼）+ 灌好假學生（`uv run python seed.py`，假學生密碼統一是
`test1234`，帳號印出一個範例如 `S001`，其餘依序 `S002`…）後：

```bash
BASE=http://127.0.0.1:5001

# 公開端點，不用登入
curl "$BASE/api/games"

# 登入（把下面換成 seed_directory.py 印出來的帳號/密碼，不是姓名）
TOKEN=$(curl -s -X POST "$BASE/api/auth/teacher/login" \
  -H "Content-Type: application/json" \
  -d '{"account":"T001","password":"<貼上印出來的密碼>"}' \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

# 帶 token 打受保護端點
curl "$BASE/api/me/students" -H "Authorization: Bearer $TOKEN"
curl "$BASE/api/students/G1_S01/report?school=KMU" -H "Authorization: Bearer $TOKEN"

# 沒帶 token 會被擋
curl -i "$BASE/api/me/students"   # 401

# 學生登入（帳號換成 seed.py 印出來的那個，例如 S001）
curl -X POST "$BASE/api/auth/student/login" \
  -H "Content-Type: application/json" \
  -d '{"account":"S001","password":"test1234"}'
```

（假資料的 `studentKey` 由 `seed.py` 產生，實際值以 `/api/me/students` 回應為準。
Windows PowerShell 環境用 curl 傳中文/JSON body 容易被殼層引號吃掉，建議寫到
檔案再用 `--data-binary @file.json`，這次除錯過程剛好踩過這個坑。）

---

## 8. 目前未定 / 等待中（不影響你開工）

| 項目 | 影響 | 現況 |
|---|---|---|
| 8 個場域正式字串 | 無 —— 前端從 `/api/schools` 動態取得 | ✅ 已定案（見 `school-directory.md`） |
| 16 位老師正式名單 | 無 —— 從 API 動態取得 | 佔位名字（吳老師…） |
| CORS 設定 | 本機常見埠開箱即用；正式網域要通知後端 | ✅ 已設定，見 §0.3 |
| 後端整合測試跑綠 | 低 —— 契約已固定 | ✅ 已跑綠（含帳密登入） |
| 登入頁 repo / 分支歸屬 | 專案管理 | 跟後端／PM 講定 |
| 學生密碼怎麼實際發放給小朋友 | 中 —— 影響學生端能不能真的開始用 | 後端能設密碼（`manage_passwords.py`），但「紙本？email？」這個流程還沒跟廠商定案 |

## 功能頁與成績寫入授權

`GET /api/auth/me` 帶 `Authorization: Bearer <token>`，回傳 `role`、`school`、`expiresAt`、
`expiresIn`（剩餘秒數，整數；前端以收到回應的本機時間加上它當到期時間）。
學生另有 `grade`、`caseId`、`studentKey`；老師另有 `teacherId`、`teacherName`。
成功與失敗回應皆 `Cache-Control: no-store`。無效、過期或撤銷 token 回 401。

`POST /api/auth/heartbeat` 帶 `Authorization: Bearer <token>`，把登入延到「現在 + 30 分鐘」，
但不超過登入後 8 小時，也不會縮短原本的到期時間。回傳 `expiresAt`、`expiresIn`（意義同上）。
雙人模式兩個 token 都要各送一次。無效或已過期 token 回 401。
功能頁驗證成功後才載入原有腳本；雙人驗證兩個學生，老師頁僅接受老師。
模式不符回 Select（DCCS 單人入口保留雙人轉址）。
5 秒內無法驗證回 Home 提示重試；401 清除本機登入。bfcache 返回時重新驗證並暫停遊戲排程及輸入。

`POST /api/sessions` 必須帶本人學生 Authorization；`data.grade`／`caseId`／`school` 與本人一致。
雙人每筆另帶 `X-Partner-Authorization: Bearer <另一位學生 token>`，兩人都有效才可寫入。
缺少或無效 token 回 401；角色或成績身分不符回 403；任何拒絕都不寫入。
成功維持 201 和 `{sessionId,message}`。可跨場域；搭檔不可與本人是同一位學生（400）。
同一位學生同一天同一款遊戲最多 20 場（409）；核心統計（正確率、答對答錯數、`stage`、`duration`）超出範圍或沒帶 `submissionId` 回 422；選填統計（`levelAccuracy`、`aimRatio`、反應時間等）格式或範圍不對回 400。兩種 `score-outbox.js` 都當成永久拒絕。
裝置時鐘不準不會被拒絕。`shared/api.js` 每次送出（含補送）都在本文最外層帶 `sentAt`（送出當下的裝置時間，Unix 毫秒）；後端用它和伺服器時間的差算出裝置時鐘偏差，差 1 分鐘以上就把起訖一起校正，時長不變；校正後的結束時間會早於 2020 年（`sentAt` 遠在未來）時不採用。起訖早於西元 1000 年回 400。沒帶 `sentAt` 時只處理時鐘快：`endTime` 晚於伺服器時間就把起訖一起平移到收件時間。
詳見 [Unity 串接指南](unity-integration-guide.md)。
