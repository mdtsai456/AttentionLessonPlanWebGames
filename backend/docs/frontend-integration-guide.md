# 前端串接指南：API 欄位與狀態碼

給這個 repo 裡寫前端的人：`Home/`、`Select/`、`Teacher_platform/`、各遊戲資料夾（`DAT_single/` 等）與 `shared/`。
這份是每支 API 的**請求／回應欄位與狀態碼**，外加登入後的畫面流程。欄位以 `backend/routers/*.py`、
`backend/models.py` 為準，程式改了要一起改這份。

- 成績寫入（`POST /api/sessions`、`POST /api/sessions/ticket`、`POST /api/sessions/rejections`）不在這份，
  契約在 [`unity-integration-guide.md`](unity-integration-guide.md)。
- 有哪些端點、各要什麼驗證：完整清單以 [`backend-reference.md`](backend-reference.md) §1 為準。這份只寫欄位。
- 對應設計：
  [`specs/2026-09-08-teacher-directory-login-design.md`](superpowers/specs/2026-09-08-teacher-directory-login-design.md)（原始的選單式登入設計，**密碼相關的部分已被下面這份 ADR 推翻**）、
  [`specs/2026-09-08-single-vs-double-player-mode-design.md`](superpowers/specs/2026-09-08-single-vs-double-player-mode-design.md)（單／雙人模式，仍有效）、
  [`adr/0004-teacher-student-password-login.md`](adr/0004-teacher-student-password-login.md)（帳密登入）
- 狀態：下面每支端點都已實作，`backend/tests/` 有對應的測試。

---

## 0. 開始前必讀

### 0.1 Base URL

| 環境 | Base URL |
|---|---|
| 正式（Railway） | `https://webgames-production-a67122fc.up.railway.app`（頁面在 `/app/`，API 在同網域 `/api`） |
| 本機後端 | `http://127.0.0.1:5001` |

存活檢查：`GET {BASE_URL}/health` → `{"status":"ok"}`。
互動式 API 文件（Swagger UI）：`/docs` 預設關閉，正式站沒有；本機在 `backend/.env` 設 `API_DOCS=1` 後看 `http://127.0.0.1:5001/docs`。

舊入口一律 `307` 轉到現行頁：`/demo` 轉 `/app/Teacher_platform/index.html`；`/app/`、`/app/index.html` 轉
`/app/Home/index.html`（現行登入入口）；`/app/dms.html`、`/app/games.html` 及舊遊戲入口也轉到新版（清單在
`backend/main.py` 的 `_LEGACY_REDIRECTS`）。跨網域不搬移 token，須重新登入。

### 0.2 帳密登入

老師與學生都用帳號＋密碼登入，老師只能看自己場域的學生。決策脈絡見
[`adr/0004-teacher-student-password-login.md`](adr/0004-teacher-student-password-login.md)。

- 登入表單**只有「帳號＋密碼」兩欄**，老師、學生皆同，**沒有選場域這一步**。
- 帳號是後端另外指派的**全域唯一**字串（老師 `T001` 這種格式、學生 `S001` 這種
  格式），**跟老師姓名／`studentKey`（`grade_caseId`）是兩回事**——姓名只在
  `school` 內唯一、`studentKey` 每個場域都會重複，都不能拿來當登入帳號。姓名／`studentKey`／`school`
  是登入**成功後**回應裡的顯示資訊，不是登入時要輸入的東西。
- 密碼（和帳號）由後端/管理者預先指派，不是自助註冊。
- 登入成功會拿到一組 `token`（不透明字串，閒置 30 分鐘後過期，持續操作最多 8 小時）。**之後學生與老師的
  API 都要在 header 帶 `Authorization: Bearer <token>`**，否則回 `401`。
- 後端會**強制**做場域隔離，不是只有前端 UI 藏起來：老師 token 查別場域一律
  `403`；學生 token 只能查自己，查別人也是 `403`。就算你手動用 curl 帶著自己的
  token 打別人的資料也一樣會被擋。
- **登入帳號只出現在兩個回應裡**：`GET /api/attention/me` 的 `subject`（學生自己的帳號，換成手錶代號，§2.11）、
  `POST /api/service/asset-login`（素材平台的伺服器帶金鑰呼叫，§2.13）。其他回應的欄位一律用 `studentKey`／`teacherId`
  識別人，新增端點也照這個規則。另外注意：`GET /api/assets/me` 回的圖片網址由素材服務決定，素材服務用學生帳號當資料夾名稱，
  所以網址路徑裡看得到學生自己的帳號（§2.12）。
- `GET /api/schools`、`GET /api/schools/{school}/teachers` **不是登入流程的一部分**，
  登入頁不用呼叫。這兩支要帶老師 token，後者只能查自己的場域。

登入端點見 §2.0，畫面流程見 §6。

### 0.3 CORS（前端不在同網域時才需要）

前端放在 `/app/` 底下、跟 API 同網域，**不用設 CORS**。前端放在別的網域時，放行哪些來源由後端的環境變數
`CORS_ALLOW_ORIGINS` 決定：

| `CORS_ALLOW_ORIGINS` 的值 | 效果 |
|---|---|
| 留空（預設） | 放行常見的本機前端 dev server：`http://localhost` 與 `http://127.0.0.1` 的 `3000` / `5173` / `5500` / `8080` 埠 |
| `*` | 放行**所有**來源（早期開發最省事，正式環境不要用） |
| `http://localhost:5173,https://foo.example` | 只放行清單裡這幾個（逗號分隔） |

- **本機開發**：dev server 是上表那 4 個埠之一（Vite 5173、CRA 3000、Live Server 5500…）就開箱即用。
  用別的埠就加進 `backend/.env` 的 `CORS_ALLOW_ORIGINS`。
- **用 `file://` 直接開 HTML**：CORS 對 `file://` 沒用，請至少用
  `python -m http.server` 或 Live Server 起一個 `http://localhost:...`。
- **部署到別的網域**：把網址加進 Railway `webgames` 服務的 `CORS_ALLOW_ORIGINS` 環境變數。

> API 沒有 cookie／session，所以 `fetch` **不要**帶 `credentials: 'include'`（帶了反而會被
> CORS 擋）。預設的 `fetch(url)` 就對了。

### 0.4 共通規則

| 規則 | 說明 |
|---|---|
| 編碼 | 一律 UTF-8，回應 `Content-Type: application/json` |
| 路徑參數 | `school`、`studentKey` 放進網址路徑時用 `encodeURIComponent()`（場域代碼現在都是 ASCII，照樣 encode 不會錯） |
| 時間字串 | 場次與名冊的時間（`startTime`、`endTime`、`lastPlayedAt`、trends 的 `time`、被退回成績的 `playedAt`／`reportedAt`）格式一律 `"YYYY-MM-DD HH:MM:SS"`（空格分隔、到秒）。字串本身不帶時區，但**一律是 UTC**：後端收成績時把 Unix 毫秒轉成 UTC 存，伺服器時間也用 UTC 記。顯示前要轉成本地時間，例如 `new Date(value.replace(" ", "T") + "Z")`；直接印出來在台灣會早 8 小時。同格式的 UTC 字串直接比字串就是實際先後，排序不用先轉。例外：登入相關的 `expiresAt` 是帶時區的 ISO 8601（見 §2.0） |
| 未結束的場次 | `endTime` 會是**空字串 `""`**（不是 `null`）。要判斷「未結束」用 `endTime === ""` |
| 零場次的欄位 | `lastPlayedAt` 是 `null`；`stats` 是 `null` |
| 空結果 | 集合端點回 `200` + 空陣列，**不是 404**（見各端點說明） |
| 分頁 | 目前所有端點都沒有分頁 |
| 錯誤 | 見 §5 |

### 0.5 場域字串（`school`）

`school` 這個字串是整個系統的 join key。已定案為短代碼：`KMU`、`NTHU-01`…`NTHU-07`
（見 [`school-directory.md`](school-directory.md)）。顯示名稱（`displayName`，如「清華大學（第一場）」）
之後廠商可能微調。

登入後的回應（`TeacherLoginResponse.school`／`StudentLoginResponse.school`）給的是
**代碼**（例如 `KMU`），不是 `displayName`。目前的老師頁（`Teacher_platform/`）直接顯示代碼，
沒有另外轉成中文顯示名稱——要顯示更友善的名稱，就呼叫 `GET /api/schools`
（須老師 token）把代碼對照成 `displayName`，**不要在前端寫死對照表**，場域字串之前就
翻過一次盤，別重演。

---

## 1. 兩條使用流程（都要先登入）

### 1.1 學生端

```
POST /api/auth/student/login {account, password}
    → 拿到 token + studentKey/grade/caseId/school（顯示用）
    （雙人模式改用 POST /api/auth/student/pair-login，兩位一起送、兩位都通過才登入）
    → 進遊戲大廳（Select/），不是進度頁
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
GET  /api/me/rejected-scores （帶 Authorization，§2.9）
    → 自己場域被退回、還沒處理的成績
```

> 老師與學生看到的「進度頁」是**同一個** `/report` 端點、同一份資料。差別只在
> 進入方式。

---

## 2. 端點詳規

### 2.0 登入

#### `POST /api/auth/teacher/login`

**Request body**（帳號是後端另外指派的字串，例如 `T001`，不是老師姓名）
```json
{ "account": "T001", "password": "..." }
```

**Response 200**
```json
{ "token": "…", "teacherId": 1, "teacherName": "吳老師", "school": "KMU", "expiresAt": "2026-09-29T09:00:00.123456Z", "expiresIn": 1800 }
```

`expiresAt` 是伺服器時鐘的到期時間（ISO 8601，UTC，帶時區）；`expiresIn` 是剩餘秒數，登入時固定 `1800`。
前端算自動登出時間請用**「收到回應時的 `Date.now()` + `expiresIn` × 1000」**，不要拿 `expiresAt` 直接跟裝置時鐘比：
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
{ "token": "…", "studentKey": "G1_S01", "grade": "G1", "caseId": "S01", "school": "KMU", "expiresAt": "2026-09-29T09:00:00.123456Z", "expiresIn": 1800 }
```

`studentKey`／`school` 同樣是顯示用資訊。

#### 兩支登入共用的規則

- 帳號前後的空白會去掉。帳號只收 ASCII 英數字，含其他字元一律當成帳號不存在。
- 帳號超過 64 字、密碼超過 256 字回 `422`。
- 新登入會接手：同一個帳號原本在別處的 token 立刻失效（[ADR-0005](adr/0005-block-duplicate-login.md)）。

**Response 401**：`{"detail":"帳號或密碼錯誤"}`（帳號不存在或密碼錯，不分辨；帳號不存在時後端
也會跑一次同樣成本的密碼雜湊，回應時間不會透露帳號是否存在）。

**Response 429**：同一個帳號 15 分鐘內密碼錯 10 次後鎖定，`Retry-After` 標頭是還要等的秒數。
學生的訊息是 `{"detail":"密碼錯誤次數太多，請找老師解除鎖定，或 N 分鐘後再試"}`，可請老師解除（§2.8）；
老師的訊息是 `{"detail":"密碼錯誤次數太多，請 N 分鐘後再試"}`，只能等。

**Response 503**：同時登入的人太多（後端最多同時處理 16 個登入，排隊超過 3 秒也算），
`{"detail":"目前登入的人太多，請稍後再試"}`，`Retry-After: 3`。後端沒有核對密碼，不算一次失敗；
顯示訊息，讓使用者過幾秒再按一次。
`shared/api.js` 有 `detail` 時顯示它，沒有 `detail` 的 `503`（例如轉送主機回的）照一般伺服器錯誤顯示。

**Response 500**：`{"detail":"資料庫查詢失敗"}`。

雙人模式**不要**呼叫學生登入兩次，改用下面的 `pair-login`：一位一位登入的話，第二位密碼錯時，
第一位在別處的登入已經被接手作廢（#138）。

#### `POST /api/auth/student/pair-login`（雙人模式）

**Request body**：依序是學生 1、學生 2，剛好兩位（不是兩位回 `422`）。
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
例如 `{"detail":"帳號或密碼錯誤","player":2}`。兩格填同一個帳號（大小寫不分）回 `400`
`{"detail":"兩位學生要使用不同的帳號"}`（不核對密碼）。
`shared/api.js` 的 `loginStudentPair()` 包好了：成功回 `{students}`，`401` 回 `{wrongPlayer}`，
其他失敗拋出的錯誤帶 `err.player`；`Home/app.js` 據此顯示「學生 2 帳號或密碼錯誤」「學生 1：…」。

#### `POST /api/auth/logout`

帶 `Authorization: Bearer <token>`，登出當前 token，回 `204`（沒有本文）。沒帶或找不到 token 也回 `204`
（冪等，不算錯誤）。

#### `GET /api/auth/me`

帶 `Authorization: Bearer <token>`，由後端的登入紀錄回傳身分，不看前端自己存的角色或學生欄位。

**Response 200**（學生）
```json
{ "role": "student", "school": "KMU", "expiresAt": "2026-09-29T09:00:00+00:00", "expiresIn": 1500, "grade": "G1", "caseId": "S01", "studentKey": "G1_S01" }
```

老師是 `"role": "teacher"`，另帶 `teacherId`、`teacherName`，沒有 `grade`／`caseId`／`studentKey`。
`expiresIn` 是剩餘秒數（整數，不小於 0），用法同登入回應。成功與失敗回應都帶 `Cache-Control: no-store`。

**Response 401**：沒帶、無效、過期或已登出的 token，`{"detail":"請重新登入"}`。

#### `POST /api/auth/heartbeat`

帶 `Authorization`，沒有本文。把登入延到「現在 + 30 分鐘」，但不超過登入後 8 小時，也不會縮短原本的到期時間。

**Response 200**：`{"expiresAt": "…", "expiresIn": 1800}`，意義同 `/api/auth/me`，帶 `Cache-Control: no-store`。

**Response 401**：token 無效或已過期，`{"detail":"請重新登入"}`。

雙人模式兩個 token 都要各送一次。`shared/session-timeout.js` 在使用者有操作時最多每分鐘送一次。

#### 之後怎麼用 `token`

學生與老師的端點都要帶 token。不用帶的只有三支登入、`/api/games`、`/health`；`/api/auth/logout`
帶了才有作用；分析匯出與素材平台核對用各自的金鑰標頭（§2.13、§2.14）。

```js
fetch(url, { headers: { Authorization: `Bearer ${token}` } })
```

沒帶 → `401 {"detail":"請重新登入"}`；token 過期、無效或已被新登入接手 → 同樣 `401`，前端該清掉
本地存的登入狀態、導回登入頁。查到不屬於自己（場域不符/別的學生）的資料，或角色不對（學生 token 打老師
端點、老師 token 打學生端點）→ `403 {"detail":"無權查看其他場域資料"}`，這不是「輸入打錯」，是後端主動擋下，UI
可以直接顯示「無權限」而不用猜。

---

### 2.1 `GET /api/schools`

場域清單。**不是登入流程的一部分**（登入表單只有帳號＋密碼），留著給你需要把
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
| `schools[].school` | string | 場域識別字串。**後續呼叫原樣帶回** |
| `schools[].displayName` | string | 顯示文字 |

- 已依後端排序好（`sort_order`），前端**照順序顯示即可**，不要再自己排。
- 沒有任何場域時 `schools` 為 `[]`（仍是 200）。

---

### 2.2 `GET /api/schools/{school}/teachers`

自己場域的老師清單，要帶老師 token。**不是登入流程的一部分**——登入不用選老師姓名，
直接輸入帳號密碼即可。`teacherId` 就是老師的登入帳號編號（`T001` 的 `1`），所以不對沒登入的人公開。

**Request**：`{school}` 是**路徑參數**，要 encode。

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
| `school` | string | 回顯你傳的路徑參數（去掉前後空白） |
| `teachers[].teacherId` | int | 老師識別碼 |
| `teachers[].name` | string | 顯示名稱 |

- 已依 `teacherId`（＝建立順序）排序。
- **`{school}` 不是自己的場域（包含不存在的場域）回 `403`**。沒帶 token 回 `401`，學生 token 回 `403`。

---

### 2.3 `GET /api/me/students` ★ 老師登入後用這支

老師登入後名下的學生清單（＝該老師所屬場域的**全部**學生）。老師檢視頁的第一畫面。
**身份完全來自 `token`**，不用（也不能）自己指定 `teacherId`。

**Request**：帶老師的 `Authorization` header，無其他參數。

**Response 200**：形狀跟下面 2.3.1 的 `/api/teachers/{teacherId}/students` 完全一樣。

**Response 401**：沒帶 token / token 無效或過期。**Response 403**：學生 token。

---

### 2.3.1 `GET /api/teachers/{teacherId}/students`（舊端點，相容用）

跟 2.3 資料形狀相同，差別是路徑帶 `teacherId`。**新前端請直接用 2.3
的 `/api/me/students`**，不用查自己的 `teacherId` 再組這支 URL。保留這支只是
不讓舊呼叫端（既有測試）馬上壞掉。

**Request**：`{teacherId}` 是路徑參數（整數），**且必須帶老師 token、且 token 的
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
| `students[].lastPlayedAt` | string \| null | 最後一場的開始時間（UTC）；**零場次為 `null`** |

- **零場次的學生也會列出**（`sessionCount: 0`）—— 這是名冊，不是「玩過的人」。
- 排序：`school, grade, caseId`。
- **`teacherId` 不是登入老師自己的（包含不存在的 `teacherId`）回 `403`**：`{"detail": "無權查看其他場域資料"}`。
  後端另有一個 `404`「查無此老師」，只在老師於請求途中被刪除時才會出現，實際上碰不到。

---

### 2.4 `GET /api/students?school={school}`（老師專用，須登入）

自己場域的學生清單。只收老師 token，只能查自己場域。學生不會走這條路（學生登入後直接進遊戲大廳）。

**Request**：帶 `Authorization`（老師 token）。

| 參數 | 位置 | 必填 | 說明 |
|---|---|---|---|
| `school` | query | 否 | 不給（或空白）預設為登入老師自己的場域。**帶了跟自己場域不同的值會 403**，不會回別人的資料，也不會回「所有場域」 |

**Response 200**：`{school, studentCount, students}`。`school` 一律是登入老師的場域（沒帶參數時也是）；
`students[]` 的欄位與 2.3.1 相同；沒有 `teacherId`、`teacherName`。
**Response 403**：`school` 跟登入老師的場域不同，或學生 token。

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
| `mode` | query | 否 | `single` / `double`（大小寫不拘） |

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

- `sessions` 依 `startTime` **由新到舊**。欄位意義同 §2.6 的 `records[]`（少了 `stats`）。
- 自己場域內的未知學生回 `200` + `sessions: []`。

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
| `game_type` | query | 否 | 篩單一遊戲（大小寫不拘） |
| `mode` | query | 否 | `single` / `double`；不給則兩種都回 |

**Response 200**
```json
{
  "studentKey": "G1_S01",
  "grade": "G1",
  "caseId": "S01",
  "school": "KMU",
  "totalSessions": 2,
  "records": [
    {
      "sessionId": "9a2b…",
      "gameType": "DAT",
      "mode": "double",
      "currentDay": 7,
      "startTime": "2026-09-08 14:00:00",
      "endTime": "2026-09-08 14:06:00",
      "stats": { "correctCount": 20, "wrongCount": 2, "accuracy": 0.90, "duration": 176000, "stage": 6, "levelAccuracy": null, "avgReactionMs": null, "questionCount": null, "aimRatio": null, "focusMs": null }
    },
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
        "stage": 6,
        "levelAccuracy": [1.0, 0.9, 0.85, 0.8, 0.8, 0.75],
        "avgReactionMs": 812.5,
        "questionCount": 21,
        "aimRatio": 0.62,
        "focusMs": 98000
      }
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

| 頂層欄位 | 型別 | 說明 |
|---|---|---|
| `studentKey`／`grade`／`caseId`／`school` | string | 回顯請求 |
| `totalSessions` | int | 等同 `records.length`（篩選後） |

#### `records[]` — 每一場的明細

| 欄位 | 型別 | 說明 |
|---|---|---|
| `sessionId` | string | 場次 UUID |
| `gameType` | string | `DAT` / `DCCS` / `EFT` / `IM` / `TGame` |
| `mode` | string | `single` / `double` |
| `currentDay` | int | 第幾個施測日（1–24，遊戲送上來的，不是後端算的） |
| `startTime` / `endTime` | string | UTC；未結束時 `endTime` 為 `""` |
| `stats` | object \| **null** | 沒有對應成績列時為 `null`（例如場次剛開始就中斷） |
| `stats.correctCount` / `stats.wrongCount` | int | 答對／答錯數 |
| `stats.accuracy` | float | **0–1 的小數**（0.85 = 85%）。要顯示百分比自己 `×100` |
| `stats.duration` | number | **毫秒** |
| `stats.stage` | int | 打到第幾關（0–6） |
| `stats.levelAccuracy` | number[] \| null | 第 1 關起每一關的正確率（0–1）；沒有時為 `null` |
| `stats.avgReactionMs` | number \| null | 平均反應時間（毫秒） |
| `stats.questionCount` | int \| null | 題數；指令出擊（IM）不送 |
| `stats.aimRatio` / `stats.focusMs` | number \| null | 只有動物追擊令：準心瞄準比例（0–1）／準心與目標重疊的累計時間（毫秒） |

`records` 依 `startTime` 由新到舊。

⚠️ **分兩次玩完的一個課次是兩列**：網頁版學生在一個課次只打完前 3 關（`stage` 3）時，下次進同一款、同一模式的
遊戲會從第 4 關開始，打完另送一列 `stage` 6。這一列的統計只含第 4～6 關，`levelAccuracy` 只有 3 個值；
打完整局的 `stage` 6 一定有 6 個值。`summaryByGame`、`trends`、名冊的 `sessionCount` 都把這樣的課次算成兩場，
要合併請自己做（教室後台的合併規則見 `Teacher_platform/README.md`）。

#### `summaryByGame[]` — 各「遊戲 × 模式」彙總

| 欄位 | 算法 |
|---|---|
| `sessionCount` | 該組場次數（**含 `stats` 為 `null` 的**） |
| `totalCorrect` / `totalWrong` | 該組**有成績**場次的加總 |
| `avgAccuracy` | 該組有成績場次 accuracy 的平均（0–1，四捨五入到小數第 2 位） |
| `totalDuration` | 有成績場次的 `duration` 加總（毫秒） |

- **分組鍵是 `(gameType, mode)`**，不是只有 `gameType`。同一款遊戲最多拆成
  `single` + `double` 兩列。
- 排序：先 `gameType`（字母序），再 `mode`（**`single` 一定排在 `double` 前面**）。
- 某遊戲只有單人版紀錄，就只有一列 `mode: "single"`，**不會硬生一列空的 double**。
- 某組全部場次 `stats` 皆 `null`：仍有一列，`sessionCount` 照算，其餘為 0。
- `IM` 永遠只有 `single`。
- 前端把 `(gameType, mode)` 當成**一個顯示單位**，例如卡片標題「DAT（雙人）」。

#### `trends[]` — 趨勢折線用的時間序列

- 同樣依 `(gameType, mode)` 分組、同樣排序規則。
- 每個 trend 群固定有 3 個 `items`，`type` 依序為 `correctCount`、`wrongCount`、`accuracy`。
- 每個 `item.stats` 是 `{time, value}` 陣列，**由舊到新**（可直接畫成 X=time、Y=value）。`time` 是該場的 `startTime`。
- `stats` 為 `null` 的場次不會進 trends。
- **單人版與雙人版務必畫成兩條線**（難度不同，混在一條線上會誤導「進步」）。

#### `mode` 篩選

- `/report?school=KMU&mode=double` → 只回雙人版；`summaryByGame` / `trends` 只剩 double。
- 可與 `game_type` 併用：`/report?school=KMU&game_type=DAT&mode=single`。
- 傳非法值（如 `mode=foo`）→ **不報錯**，只是查不到、回空結果（跟 `game_type` 亂打行為一致）。

---

### 2.7 `GET /api/games`（遊戲大廳用）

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

### 2.8 `POST /api/me/students/{studentKey}/unlock-login`（老師解除學生的登入鎖定）

學生密碼錯太多次被鎖住（§2.0 的 `429`）時，老師替他解除。學生帳號是連號，誰都能故意輸錯把別人鎖住，
所以交給在場的老師。`Teacher_platform/` 的「解除登入鎖定」按鈕呼叫這支。

**Request**：帶老師的 `Authorization`，沒有本文。`{studentKey}` 是 `grade_caseId`，要 encode。
場域只取自老師的 token，不用帶 `school`。

**Response 200**
```json
{ "wasLocked": true }
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `wasLocked` | bool | 解除前這個帳號是否正被鎖定。沒被鎖也回 `200` 和 `false`，畫面據此顯示「這個帳號目前沒有被鎖定」 |

- 回應不含學生帳號。誰替誰解除會記在後端日誌。
- 失敗次數記在後端程序的記憶體裡，後端重啟也會清掉。老師帳號沒有解除的端點，只能等 15 分鐘。

| 狀況 | HTTP | body |
|---|---|---|
| `studentKey` 格式錯 | `400` | `{"detail":"studentKey 格式應為 G1_S03（grade_caseId）"}` |
| 沒帶 token／token 無效 | `401` | `{"detail":"請重新登入"}` |
| 學生 token | `403` | `{"detail":"無權查看其他場域資料"}` |
| 自己場域沒有這位學生（別的場域的一律算沒有），或這位學生還沒有登入帳號 | `404` | `{"detail":"查無此學生"}` |

---

### 2.9 被退回的成績（老師）：`GET /api/me/rejected-scores`、`POST /api/me/rejected-scores/{id}/resolve`

成績被後端永久退回（`400`、`409`、`422` 等）時只留在學生那台電腦。那台電腦在學生登入時用
`POST /api/sessions/rejections` 回報「誰、哪一款、為什麼」（欄位見
[`unity-integration-guide.md`](unity-integration-guide.md) §3.7），老師在這裡看、處理完標記。
這裡只有回報，沒有成績內容；要補登成績仍要在那台電腦的選遊戲頁下載 JSON。
`Teacher_platform/rejected.js` 呼叫這兩支。

#### `GET /api/me/rejected-scores`

**Request**：帶老師的 `Authorization`，無參數。場域只取自 token。

**Response 200**
```json
{
  "school": "KMU",
  "total": 1,
  "rejected": [
    {
      "id": 12,
      "studentKey": "G1_S01",
      "gameType": "DAT",
      "mode": "single",
      "currentDay": 5,
      "stage": 6,
      "playedAt": "2026-12-18 03:21:00",
      "status": 400,
      "reason": "成績票無效",
      "reportedAt": "2026-12-19 01:02:03"
    }
  ]
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `school` | string | 登入老師的場域 |
| `total` | int | 還沒處理的總筆數（可能比 `rejected` 多） |
| `rejected[]` | array | 還沒處理的回報，依 `reportedAt` 新到舊，最多 200 筆 |
| `rejected[].id` | int | 標記已處理時用 |
| `rejected[].studentKey` | string | `grade_caseId`，和學生下拉選單的 value 相同。**不帶登入帳號**（#178） |
| `rejected[].gameType` | string | `DAT` / `DCCS` / `EFT` / `IM` / `TGame`；回報裡的 `lessonId` 認不出遊戲時是原字串（最多 20 字），沒有 `lessonId` 時是 `"未知"` |
| `rejected[].mode` | string | `single` / `double` |
| `rejected[].currentDay` | int \| null | 成績上寫的第幾天；格式不對時為 `null` |
| `rejected[].stage` | int \| null | 打到第幾關；同一局回報多次時取最高的 |
| `rejected[].playedAt` | string \| null | 成績上寫的結束時間（UTC，但用的是裝置時鐘、沒有校正，只供參考） |
| `rejected[].status` | int \| null | 後端退回時的 HTTP 狀態碼（只留 400–499） |
| `rejected[].reason` | string \| null | 後端退回時的原因（最多 255 字） |
| `rejected[].reportedAt` | string | 伺服器第一次收到回報的時間（UTC） |

- 沒有回報時 `rejected: []`、`total: 0`（仍是 200）。
- `401`：沒帶 token／token 無效。`403`：學生 token。

#### `POST /api/me/rejected-scores/{id}/resolve`

老師處理完（例如已在那台電腦下載 JSON、補登或確認不必補）後標記，從清單拿掉。

**Request**：帶老師的 `Authorization`，沒有本文。`{id}` 是上面清單的 `id`（整數，不是整數回 `422`）。

**Response 200**
```json
{ "resolved": true }
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `resolved` | bool | `true`：這次才標記；`false`：之前已經有人處理過 |

- **Response 404** `{"detail":"查無這筆紀錄"}`：`id` 不存在，或不是自己場域的。前端當成不用再列。
- `401`／`403` 同上。
- 已處理的回報，只有同一局又被退回、而且關卡比原本高（例如第 3 關處理完，第 6 關又被退回）時才重新列出。

---

### 2.10 遊戲鎖：`POST /api/game-lock/acquire`、`/heartbeat`、`/release`（學生）

同一個學生帳號、同一款遊戲，一次只能在一個分頁玩（[ADR-0006](adr/0006-game-lock.md)）。
擋的是同一個 token 被兩個分頁拿去各自開同一款遊戲；擋「兩次登入」的是 ADR-0005。
`shared/game-lock.js` 包好了：遊戲頁載入後取鎖，每 10 秒送心跳，離開或結算時放掉。

三支都帶學生的 `Authorization`（沒帶 `401`，老師 token `403`），本文是 JSON。
鎖的單位是「這位學生（token 的身分）＋ `gameId`」；雙人模式兩個 token 各自取鎖。

| 本文欄位 | 型別 | 說明 |
|---|---|---|
| `gameId` | string | `DAT` / `DCCS` / `EFT` / `IM` / `TGame`，**大小寫要對**。其他值回 `400` `{"detail":"不支援的遊戲類型"}` |
| `lockId` | string | 只有 heartbeat、release 要帶：acquire 回的那個值 |

#### `POST /api/game-lock/acquire`

本文 `{ "gameId": "DAT" }`。

- **200** `{ "lockId": "…" }`：拿到鎖。`lockId` 是不透明字串，之後心跳、放掉都帶它。
- **409** `{"detail":"此遊戲已在另一個分頁進行中"}`：別的分頁拿著鎖，而且 30 秒內送過心跳。
  持有者超過 30 秒沒送心跳（分頁關了或當掉），鎖就換人。

#### `POST /api/game-lock/heartbeat`

本文 `{ "gameId": "DAT", "lockId": "…" }`。

- **204**：還是持有者，心跳時間已更新。
- **409** `{"detail":"已在另一個分頁繼續這款遊戲"}`：鎖已被別的分頁拿走。`shared/game-lock.js` 會停心跳、蓋上提示。

#### `POST /api/game-lock/release`

本文 `{ "gameId": "DAT", "lockId": "…" }`。

- **204**：一律回 204。`lockId` 不符（鎖已被別人拿走）時不動。

`shared/game-lock.js` 遇到 `409` 以外的失敗（連不上、`500`）不擋遊戲：寧可漏抓，也不要擋到正常遊玩。

---

### 2.11 `GET /api/attention/me`（學生，手錶專心判定）

後端代為向手錶平台查目前登入學生的專心狀態（手錶平台沒有 CORS、要金鑰，瀏覽器不能直接呼叫）。
`Select/app.js` 經 `shared/api.js` 的 `fetchAttention()` 呼叫，雙人模式兩個 token 各查一次。

**Request**：帶學生的 `Authorization`，無參數。

**Response 200**
```json
{ "result": 1, "subject": "S001", "reason": null, "source": null }
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `result` | int | `1` 專心；`0` 不專心、手錶資料超過 24 小時、查不到，或任何失敗 |
| `subject` | string \| null | 傳給手錶平台的受試者代號：學生自己的登入帳號，字母轉大寫、數字補到三位（例 `S001`）。帳號對不上格式或測試模式時為 `null` |
| `reason` | string \| null | 失敗原因，例如 `"尚未設定手錶平台"`、`"手錶平台拒絕存取"`、`"手錶平台連線失敗"`、`"登入帳號無法對應手錶受試者"`；或手錶平台自己回的原因 |
| `source` | string \| null | `"mock"`：後端設了 `WATCH_PREDICT_MOCK=1`，固定回 `result: 1`；或手錶平台自己回的來源 |

- 失敗一律回 `200` 和 `result: 0`，不擋畫面。後端等手錶平台最多 5 秒。
- 這是唯一有帳號欄位的 GET 回應（`subject`，只回自己的）。
- `401`：沒帶 token／token 無效。`403`：老師 token。`500`：查帳號時資料庫出錯（`{"detail":"資料庫查詢失敗"}`）。

---

### 2.12 `GET /api/assets/me`（學生，素材清單）

老師在素材平台替學生上傳的圖（動物追擊令 `DAT`、漂浮泡泡 `EFT`）。後端用這位學生的登入帳號向素材服務查，
回完整網址，圖片由瀏覽器直接向素材服務載入。`shared/api.js` 的 `fetchAssets()` 呼叫這支。

**Request**：帶學生的 `Authorization`，無參數。

**Response 200**
```json
{
  "available": true,
  "DAT": { "assets": { "files": ["https://素材服務網址/uploads/S001/DAT/貓-20261218.png"] } },
  "EFT": { "assets": { "files": [] } }
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `available` | bool | 這次有沒有向素材服務查成功。`false`：後端沒設定素材服務、連不上、素材服務回錯誤或格式不對，或學生沒有登入帳號 |
| `DAT.assets.files` / `EFT.assets.files` | string[] | 完整的 `http`／`https` 網址；其他格式的路徑會被丟掉 |

- 任何失敗都回 `200`、空清單和 `available: false`，遊戲改用內建圖片。`available: true` 但清單是空的，表示老師沒上傳。
  前端把這個差別記進成績的素材紀錄（#154）。
- 回應沒有帳號欄位（素材服務回的 `studentId` 不轉給前端）。但網址路徑是素材服務給的，裡面有學生自己的帳號
  （例如 `/uploads/S001/DAT/…`）。成績裡的素材紀錄只記網址最後一段的檔名（`shared/assets-used.js`）。
- 後端等素材服務最多 3 秒；`shared/api.js` 最多等 5 秒。
- `401`：沒帶 token／token 無效（`shared/api.js` 會讓登入失效）。`403`：老師 token。`500`：查帳號時資料庫出錯。

---

### 2.13 `POST /api/service/asset-login`（伺服器對伺服器：素材平台核對老師帳號）

素材平台自己有登入頁，老師輸入 WebGames 的帳號密碼後，由**素材平台的伺服器**呼叫這支核對。
瀏覽器和這個 repo 的前端都不呼叫。決策見 [ADR-0007](adr/0007-asset-platform-teacher-login.md)。

**Request**：標頭 `X-Asset-Service-Key: <金鑰>`（伺服器端的環境變數 `ASSET_SERVICE_KEY`，至少 32 字）；
本文同老師登入 `{ "account": "T001", "password": "..." }`。

**Response 200**（帶 `Cache-Control: no-store`）
```json
{
  "teacherAccount": "T001",
  "teacherName": "吳老師",
  "school": "KMU",
  "students": [ { "account": "S001", "grade": "G1", "caseId": "S01" } ]
}
```

- `students` 是該老師場域裡有登入帳號的學生，依 `grade`、`caseId` 排序。這是學生帳號會出現在回應裡的另一個地方（§0.2）。
- 核對成功**不**建立 WebGames 的登入，不會把老師從老師平台踢出去。

| 狀況 | HTTP | body |
|---|---|---|
| 環境變數沒設、太短，或金鑰不對 | `404` | `{"detail":"Not Found"}`（看起來像沒有這個端點） |
| 帳號或密碼錯 | `401` | `{"detail":"帳號或密碼錯誤"}` |
| 密碼錯太多次（和老師登入共用同一個失敗計數） | `429` | 同老師登入 |
| 同時登入的人太多 | `503` | 同 §2.0 |

---

### 2.14 `GET /api/analysis/{老師帳號}+{統編}/records`（伺服器對伺服器：分析匯出）

外部分析平台一次取得一位老師所屬場域全部學生的全部遊玩紀錄。只收標頭 `X-Analysis-Key` 的通關碼
（伺服器端的環境變數 `ANALYSIS_API_KEY`）。前端不呼叫。

- 通關碼不對 `401` `{"detail":"通關碼錯誤"}`；環境變數沒設或太短、識別格式或統編不對、查無老師，一律 `404`。
- 回應欄位、範圍與存取紀錄見 [`analysis-export.md`](analysis-export.md)，那份是這支的欄位依據。

---

## 3. `mode`（單／雙人版）你需要知道的

- DAT / DCCS / EFT / TGame 各有「單人版」與「雙人版」（一台裝置兩個小孩一起玩）；IM 只有單人版。
- 雙人版成績欄位與單人版**完全一樣**，沒有合作／對戰新指標。
- 每位學生記自己一筆，所以在「單一學生」的報告頁裡，一場雙人局也只看到這位學生那筆。
- 對前端的唯一影響：**凡是標示遊戲的地方都多一個 `mode`**，`summaryByGame` / `trends`
  的元素數量可能變多（同一遊戲拆 single/double 兩份）。
- `pair_id`（雙人局搭檔連結）不會出現在 `/report`、`/sessions` 的回應裡，前端用不到；只有分析匯出（`analysis-export.md`）會回 `pairId`。

---

## 4. PDF 圖表 ↔ API 欄位對照

（依 `中介平台資料JennyLin.pdf` 第 4–9 頁。這份 PDF 不在 repo 裡，檔名只供對照。）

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
| 成功、沒有本文（登出、遊戲鎖心跳與放掉） | `204` | 無 | — |
| 帳號或密碼錯（登入端點） | `401` | `{"detail":"帳號或密碼錯誤"}` | 顯示在登入表單上，**不要**指出是帳號還是密碼錯 |
| 同一個帳號密碼錯太多次（登入端點） | `429` | `{"detail":"密碼錯誤次數太多，…"}`，`Retry-After` 為秒數 | 顯示訊息，不要自動重試 |
| 同時登入的人太多（登入端點） | `503` | `{"detail":"目前登入的人太多，請稍後再試"}`，`Retry-After: 3` | 顯示訊息，讓使用者過幾秒再試 |
| 請求本文超過 64 KiB（所有端點） | `413` | `{"detail":"請求內容太大"}` | 不會發生在正常使用；一筆成績約 1 KB。`score-outbox.js` 把 `413` 當成永久拒絕 |
| 沒帶 token / token 無效、過期或被新登入接手（受保護端點） | `401` | `{"detail":"請重新登入"}` | 清掉本地登入狀態，導回登入頁 |
| 角色不對（學生 token 打老師端點、老師 token 打學生端點） | `403` | `{"detail":"無權查看其他場域資料"}` | 顯示「無權限」 |
| 查到不屬於自己的資料（老師查別場域、學生查別人、`teacherId` 不是自己的） | `403` | `{"detail":"無權查看其他場域資料"}` | 顯示「無權限」，不是「查無資料」 |
| `studentKey` 格式錯（不是 `grade_caseId`） | `400` | `{"detail":"studentKey 格式應為 G1_S03（grade_caseId）"}` | 檢查自己組的字串 |
| 雙人登入兩格同一個帳號 | `400` | `{"detail":"兩位學生要使用不同的帳號"}` | 提示換帳號 |
| 遊戲鎖的 `gameId` 不對 | `400` | `{"detail":"不支援的遊戲類型"}` | 開發期修好即可 |
| 解除鎖定：自己場域沒有這位學生 | `404` | `{"detail":"查無此學生"}` | 顯示失敗訊息 |
| 標記已處理：紀錄不存在或不是自己場域 | `404` | `{"detail":"查無這筆紀錄"}` | 當成不用再列 |
| 遊戲鎖被別的分頁拿著 | `409` | 見 §2.10 | 擋住這個分頁，請使用者關掉另一個 |
| 自己場域內的未知學生 / 篩選後為空 | `200` | 空陣列或空 records | 顯示「查無資料」空狀態，**不是錯誤** |
| 後端 DB 掛掉 | `500` | `{"detail":"資料庫查詢失敗"}` | 顯示通用錯誤 + 重試按鈕。**訊息不含細節**，別想從 body 解析原因 |
| 少必填 query（如漏 `school`）、欄位型別不對、帳號或密碼太長 | `422` | FastAPI 驗證錯誤結構 | 開發期修好即可 |
| 成績寫入（`/api/sessions*`）的錯誤 | — | — | 見 [`unity-integration-guide.md`](unity-integration-guide.md) §4 |

錯誤 body 都是 `{"detail": "..."}`。例外：`422` 是 FastAPI 的陣列結構；雙人登入的錯誤多一個 `player`。

---

## 6. 前端狀態機（登入即身份確認）

```
選身分（Home/） → "student" | "teacher"
老師：
  填帳號+密碼 → POST /api/auth/teacher/login {account, password}
            → sessionStorage：token / teacher_id / teacher_name / teacher_school
  進 Teacher_platform/ → GET /api/auth/me（只收老師）
            → GET /api/me/students 與 GET /api/me/rejected-scores（各自讀，誰慢都不拖住誰）
            → 場域總覽：對名冊上每位學生各發一次 GET /report（同時最多 6 個）
            → 選學生 → 再發一次該生的 GET /report；被鎖的學生可解除鎖定（§2.8）
學生（單人）：
  選模式=單人
  填帳號+密碼 → POST /api/auth/student/login {account, password}
            → sessionStorage：token、student1_token / student1_key / student1_school …
  進 Select/ → GET /api/auth/me → GET /report（各遊戲進度）、GET /api/attention/me
  選遊戲 → Tutorial/ 說明頁 → 遊戲頁：GET /api/auth/me → 取遊戲鎖（§2.10）
            → DAT／EFT 另查 GET /api/assets/me → 開局拿票、送成績（見 Unity 串接指南）
學生（雙人）：
  選模式=雙人
  兩組帳號+密碼，一起 POST /api/auth/student/pair-login（兩位都通過才登入）
            → student1_token / student2_token（各自的 token/身份）
  進 Select/ → 只顯示有雙人版的遊戲；上面每一步兩位各用自己的 token
```

- `token` 是之後每支受保護 API 都要帶的東西，存在各分頁的 `sessionStorage`。另有一份副本在
  `localStorage`（`webgame_login`，`shared/login-share.js`），讓同一個瀏覽器的新分頁沿用登入：
  最後一個分頁關掉 30 秒後不再沿用；超過 3 分鐘沒有分頁回報時，下次載入頁面會刪除副本並向後端登出。
- 收到 `401` → 清掉 `sessionStorage` 裡的登入狀態、導回 `Home/`（token 過期了）。
- 「登出」＝呼叫 `POST /api/auth/logout`（best-effort，失敗也沒關係）＋清掉
  `sessionStorage`＋導回登入頁。
- `Teacher_platform/` 不需要「選場域→選老師」兩層下拉——登入那一刻身份就確定了。

---

## 7. 快速自測（curl）

後端本機跑起來（`backend/.env` 要有資料庫帳密與 `SCORE_TICKET_KEY`，然後
`uv run uvicorn main:app --port 5001`）+ 匯入場域與老師
（`uv run python import_roster.py schools tests/roster/schools.csv` 再
`uv run python import_roster.py teachers tests/roster/teachers.csv`，第二個會印出新老師的
「帳號,密碼,場域,姓名」，記下帳號+密碼）+ 灌好假學生（`uv run python seed.py`，假學生密碼統一是
`test1234`，帳號印出一個範例如 `S001`，其餘依序 `S002`…）後：

```bash
BASE=http://127.0.0.1:5001

# 公開端點，不用登入
curl "$BASE/api/games"

# 登入（把下面換成 import_roster.py 印出來的帳號/密碼，不是姓名）
TOKEN=$(curl -s -X POST "$BASE/api/auth/teacher/login" \
  -H "Content-Type: application/json" \
  -d '{"account":"T001","password":"<貼上印出來的密碼>"}' \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

# 帶 token 打受保護端點
curl "$BASE/api/me/students" -H "Authorization: Bearer $TOKEN"
curl "$BASE/api/students/G1_S01/report?school=KMU" -H "Authorization: Bearer $TOKEN"
curl "$BASE/api/me/rejected-scores" -H "Authorization: Bearer $TOKEN"

# 沒帶 token 會被擋
curl -i "$BASE/api/me/students"   # 401

# 學生登入（帳號換成 seed.py 印出來的那個，例如 S001）
curl -X POST "$BASE/api/auth/student/login" \
  -H "Content-Type: application/json" \
  -d '{"account":"S001","password":"test1234"}'
```

（假資料的 `studentKey` 由 `seed.py` 產生，實際值以 `/api/me/students` 回應為準。
Windows PowerShell 環境用 curl 傳中文/JSON body 容易被殼層引號吃掉，建議寫到
檔案再用 `--data-binary @file.json`。）

---

## 8. 目前未定 / 等待中

| 項目 | 影響 | 現況 |
|---|---|---|
| 16 位老師正式名單 | 無 —— 前端從 API 動態取得 | 佔位名字（吳老師…），等廠商提供；收案前用 `import_roster.py` 匯入（`backend/README.md`「收案前」） |
| 學生密碼怎麼實際發放給小朋友 | 中 —— 影響學生端能不能真的開始用 | 後端能設密碼（`manage_passwords.py`），但「紙本？email？」這個流程還沒跟廠商定案 |

成績寫入（開局票、送成績、回報被退回的成績）的契約與上線狀態見 [`unity-integration-guide.md`](unity-integration-guide.md)。

## 功能頁與成績寫入授權

功能頁（遊戲頁、`Tutorial/`、`Select/`、`Teacher_platform/`）由 `shared/require-student.js` 先呼叫
`GET /api/auth/me`（§2.0）驗證，成功後才載入原有腳本；雙人驗證兩個學生，老師頁僅接受老師。
模式不符回 Select（DCCS 單人入口保留雙人轉址）。
5 秒內無法驗證回 Home 提示重試；401 清除本機登入。bfcache 返回時重新驗證並暫停遊戲排程及輸入。
使用者還在操作時，`shared/session-timeout.js` 用 `POST /api/auth/heartbeat`（§2.0）延長登入。

成績寫入的三支端點——開局拿票 `POST /api/sessions/ticket`、送成績 `POST /api/sessions`、回報被退回的成績
`POST /api/sessions/rejections`——的欄位、狀態碼與規則都在 [Unity 串接指南](unity-integration-guide.md)，
這份不重複。網頁版由 `shared/api.js`、`shared/score-outbox.js` 送出。
