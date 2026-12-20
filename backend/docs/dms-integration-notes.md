# DMS / 前端串接說明（中介平台後端）

回答前端同學的六個問題：① DB Schema ② Student／Teacher／School 關係 ③ Session Table
④ Game／Mode ⑤ Progress 怎麼計算 ⑥ DMS 要透過哪些 FastAPI API 查 MariaDB。

> **最終依據**：正式 API 契約看 [`docs/frontend-integration-guide.md`](frontend-integration-guide.md)；
> 成績寫入（`POST /api/sessions` 等）看 [`docs/unity-integration-guide.md`](unity-integration-guide.md)；
> 完整端點清單以 [`docs/backend-reference.md`](backend-reference.md) §1 為準。
> 互動文件（Swagger UI）：`/docs` 預設關閉，正式站沒有；本機在 `backend/.env` 設 `API_DOCS=1` 後看 `http://127.0.0.1:5001/docs`。這份是重點整理。
>
> **前端 / DMS 不直接連 MariaDB**，一律走 FastAPI 的 `/api/*`。後端讀取的 SQL 在 `queries.py`，走唯讀帳號
> （`app_ro`）的連線；寫入（成績、登入、遊戲鎖、被退回成績的回報）在 `writes.py`，走寫入帳號（`game_writer`）的連線。
> DMS 用到的端點都要帶老師的 `Authorization: Bearer <token>`（帳密登入，見 [ADR-0004](adr/0004-teacher-student-password-login.md)；
> 登入端點的欄位見 `frontend-integration-guide.md` §2.0）。

---

## 0. 環境

| 環境 | Base URL | 狀態 |
|---|---|---|
| 本機後端 | `http://127.0.0.1:5001` | — |
| 正式（Railway） | `https://webgames-production-a67122fc.up.railway.app` | 跟著 `main` 分支部署；原本的 Zeabur 站已停用 |

- 存活檢查：`GET {BASE_URL}/health` → `{"status":"ok"}`
- API 文件：`/docs` 預設關閉，正式站沒有；本機在 `backend/.env` 設 `API_DOCS=1` 後看 `http://127.0.0.1:5001/docs`
- 一律 UTF-8 JSON。沒有 cookie／session，`fetch` **不要**帶 `credentials: 'include'`。
- 時間字串格式一律 `"YYYY-MM-DD HH:MM:SS"`（空格分隔、到秒）。字串本身不帶時區，但**一律是 UTC**；
  顯示前要轉成當地時間（台灣 +8 小時），例如 `new Date(value.replace(" ", "T") + "Z")`。
  例外：登入回應的 `expiresAt` 是帶時區的 ISO 8601。
- 未結束的場次：`endTime` 是**空字串 `""`**（不是 `null`）。
- 集合端點查無資料 → `200` + 空陣列（**不是 404**）。
- DB 掛掉 → `500 {"detail":"資料庫查詢失敗"}`（訊息不含細節）。
- **目前所有端點都沒有分頁。**

---

## ① DB Schema

MariaDB，**12 張表**。完整 DDL：[`tests/schema.sql`](../tests/schema.sql)；ER 圖：[`docs/database-schema.md`](database-schema.md)。

| 分類 | 表 | 重點欄位 |
|---|---|---|
| 參照資料 | `school` | `school`（代碼）、`display_name`、`sort_order` |
| 參照資料 | `teacher` | `teacher_id`、`name`、`school`、`account`（登入帳號；DMS 用到的端點都不回傳） |
| 名冊 | `student` | `grade` + `case_id` + `school`（三欄複合主鍵）、`account`（登入帳號；DMS 用到的端點都不回傳） |
| 場次索引 | `assessment_result` | 見 ③ |
| 遊戲細部成績 | `dccs_result` / `dat_result` / `eft_result` / `im_result` / `tgame_result` | 主鍵 `(grade, case_id, school, uuid)` |
| 登入憑證 | `login_session` | `token`、`subject_type`、`expires_at` |
| 遊戲鎖 | `game_lock` | 主鍵 `(grade, case_id, school, game_id)`、`lock_id`、`heartbeat_at` |
| 被退回成績的回報 | `rejected_score` | 學生、`game_type`、`submission_id`、`status`／`reason`、`resolved_at`（#139，只給老師平台） |

---

## ② Student / Teacher / School 關係

大到小 `school → teacher → student`。資料庫外鍵：

```
school ──(fk_teacher_school)──▶ teacher
school ──(fk_student_school)──▶ student ──(fk_assessment_student)──▶ assessment_result ──▶ 5 張 *_result
```

- **一個場域有多位老師**（目前每場域 2 位）。
- **一個場域有多位學生**。學生唯一鍵是 `(grade, case_id, school)` 三欄 ——
  **不同場域的 `G1_S03` 是不同的人**。
- **老師 ↔ 學生沒有直接關聯鍵，也不需要**。「某老師的學生」＝「該老師所屬場域的
  **全部**學生」，用兩邊都有的 `school` 字串 join 出來。
  **同場域的 2 位老師看到同一批學生。**
- `school` 這個字串是整個系統的 join key。定案為短代碼（見
  [`docs/school-directory.md`](school-directory.md)）：

  | `school` | `displayName`（可微調） |
  |---|---|
  | `KMU` | 高雄醫學大學 |
  | `NTHU-01` … `NTHU-07` | 清華大學（第一場…第七場） |

  **前端不要寫死任何場域字串。** 一律 `GET /api/schools`（須老師 token）拿清單、顯示 `displayName`、
  把 `school` 原樣存起來、後續 API 原樣帶回。

---

## ③ Session Table（`assessment_result`）

一場遊戲 = 一列。

| 欄位 | API 對應 | 說明 |
|---|---|---|
| `uuid` | `sessionId` | 場次 ID（UUID） |
| `grade` / `case_id` / `school` | — | 屬於哪個學生 |
| `game_type` | `gameType` | `DAT` / `DCCS` / `EFT` / `IM` / `TGAME`（API 回 `TGame`） |
| `mode` | `mode` | `single` / `double` |
| `pair_id` | **不外露** | 雙人局搭檔連結，前端／DMS 用不到 |
| `current_day` | `currentDay` | 第幾個施測日（Unity 帶上來的，不是後端算的） |
| `start_time` / `end_time` | `startTime` / `endTime` | `end_time` NULL = 未完成，API 回 `""` |
| `received_at` / `clock_correction_seconds` / `ticket_issued_at` | **不外露**（只在分析匯出） | 後端收件時間、起訖校正秒數、開局票時間（#140） |

分數細節在 5 張 `*_result` 表（每場對應一列，`game_type` 決定掛哪張）。
**API 回傳 5 個共同欄位**：`correctCount`、`wrongCount`、`accuracy`、`duration`、`stage`，
再加 5 個可能為 `null` 的選填欄位：`levelAccuracy`（第 1 關起每關正確率 0–1）、`avgReactionMs`、
`questionCount`（IM 不送）、`aimRatio`、`focusMs`（後兩個只有動物追擊令）。
DCCS 的細項（`frameWrongCount` 等三種規則各自的對錯數、`levelsPlayed`，2026-12-20 起存）DB 裡有，
**沒有端點回傳** —— DMS 若要，需請後端加。其他遊戲沒有專屬欄位。

---

## ④ Game / Mode

- **5 款遊戲**：`DAT`、`DCCS`、`EFT`、`IM`、`TGame`
  （DB 存 `TGAME`，API 一律回 `TGame`；查詢參數大小寫不拘）。
- **mode**：`single` / `double`
  - **DAT / DCCS / EFT / TGame** 有雙人版；**IM 永遠 `single`**。
  - 雙人版 = 一台裝置兩個小孩，各記自己一筆，共用一個 `pair_id`。
  - **雙人版成績欄位與單人版完全一樣**，沒有合作／對戰新指標。
- 對前端影響：凡是「一款遊戲」的地方都要多帶一個 `mode`；`/report` 的
  `summaryByGame` / `trends` 依 `(gameType, mode)` 分組，同款遊戲最多拆成
  single + double 兩份。**單雙人請畫成兩條線**（難度不同，混一條會誤導）。
- `?mode=` 或 `?game_type=` 傳非法值 → **不報錯**，回空結果。

---

## ⑤ Progress 怎麼計算

**後端沒有「進度 %」或「完成度」這種單一數字。** 「進度」＝
`GET /api/students/{studentKey}/report` 回的三塊資料，前端自己畫：

### a. `records[]` — 每一場明細（依 `startTime` 新 → 舊）

| 欄位 | 說明 |
|---|---|
| `stats.accuracy` | **0–1 小數**（0.85 = 85%），要百分比自己 ×100 |
| `stats.duration` | **毫秒** |
| `stats.stage` | 打到第幾關（0–6） |
| `stats` | 可能是 `null`（場次剛開始就中斷、沒有成績列） |

### b. `summaryByGame[]` — 依 `(gameType, mode)` 彙總

| 欄位 | 算法 |
|---|---|
| `sessionCount` | 該組場次數（**含 `stats` 為 null 的**） |
| `totalCorrect` / `totalWrong` | 該組**有成績**場次的加總 |
| `avgAccuracy` | 該組有成績場次 accuracy 的平均（0–1，四捨五入到小數第 2 位） |
| `totalDuration` | 毫秒加總 |

排序：先 `gameType`（字母序），再 `mode`（**`single` 一定在 `double` 前**）。
某組全部場次 `stats` 皆 null → 回一列 `sessionCount` 保留、其餘為 0。

⚠️ **分兩次玩完的一個課次是兩列**：網頁版學生在一個課次只打完前 3 關（`stage` 3）時，下次進同一款、同一模式的
遊戲會從第 4 關開始，打完另送一列 `stage` 6。這一列的統計只含第 4～6 關，`levelAccuracy` 只有 3 個值
（第 4、5、6 關）；打完整局的 `stage` 6 一定有 6 個值。`summaryByGame` 會把這兩列算成兩場，
`totalCorrect` 等加總不會重複計算，但 `sessionCount`、`avgAccuracy` 會受影響，統計時要自己合併
（教室後台的合併規則見 `Teacher_platform/README.md`）。

### c. `trends[]` — 折線圖用時間序列

- 依 `(gameType, mode)` 分組；`stats` 為 null 的場次略過。
- 每組固定 3 條序列：`correctCount`、`wrongCount`、`accuracy`。
- 每條 `stats` 是 `{time, value}` 陣列，**由舊到新**，直接 X=time / Y=value。
- 分兩次玩完的一個課次（見上面 `summaryByGame`）在折線上是兩個點：`stage` 3 那一點只有第 1～3 關，
  `stage` 6 而且 `levelAccuracy` 只有 3 個值的那一點只有第 4～6 關。要畫成一個課次一點，請自己合併。

### 其他

- 學生清單的 `sessionCount` = 該學生所有場次數（所有模式、含未完成）；
  `lastPlayedAt` = 最後一場的 `start_time`（零場次為 `null`）。
- `currentDay` 是施測日序號，Unity 帶的，不是後端算的。

---

## ⑥ DMS 要透過哪些 FastAPI API 查 MariaDB

**實際端點都有 `/api` 前綴。** 把前端同學設想的路徑對照如下：

| 設想的路徑 | ✅ 實際端點 | 備註 |
|---|---|---|
| `GET /schools` | `GET /api/schools` | 須老師 token；場域清單，已依 `sort_order` 排好 |
| `GET /teachers` | `GET /api/schools/{school}/teachers` | 須老師 token，只能查自己的場域，別的場域 → **403**。**沒有「全部老師」端點** |
| `GET /students` | `GET /api/students?school={school}` | 須老師 token；`school` 選填，不給預設老師自己的場域，帶別的場域回 **403** |
| （老師視角學生清單） | `GET /api/teachers/{teacherId}/students` | 須老師本人 token；回該老師場域的全部學生（含零場次）；別人的或不存在的 id 一律 **403** |
| `GET /students/{caseId}/progress` | `GET /api/students/{studentKey}/report?school={school}` | ⚠️ key 是 **`grade_caseId`**（例 `G1_S03`）不是單純 caseId；**一定要帶 `school`**；端點名是 `report` |
| （場次時間軸，輕量） | `GET /api/students/{studentKey}/sessions?school={school}` | 只有時間、沒分數；可選 `?game_type=` `?mode=` |
| `GET /sessions` | ❌ **沒有**「全站所有場次」端點 | 場次一定掛在某學生底下查 |
| `GET /sessions/{sessionId}` | ❌ **沒有**「用 sessionId 查單場」端點 | 單場資料在 `/report` 的 `records[]` 裡（含每場 `stats`） |
| （遊戲寫入成績，DMS 不呼叫） | `POST /api/sessions` | 契約見 [`unity-integration-guide.md`](unity-integration-guide.md) |

上表只列 DMS 會用到的。完整端點清單以 [`backend-reference.md`](backend-reference.md) §1 為準。

### 端點細節

#### `GET /api/schools`
```json
{ "schools": [ { "school": "KMU", "displayName": "高雄醫學大學" } ] }
```
須老師 token。沒有場域時 `schools: []`（仍 200）。

#### `GET /api/schools/{school}/teachers`
`{school}` 是路徑參數（代碼是純 ASCII，不用 encode）。
```json
{ "school": "KMU", "teachers": [ { "teacherId": 1, "name": "吳老師" } ] }
```
須老師 token，`{school}` 必須是自己的場域；別的場域（含不存在的）→ `403`。

#### `GET /api/teachers/{teacherId}/students`
```json
{
  "teacherId": 1, "teacherName": "吳老師", "school": "KMU",
  "studentCount": 2,
  "students": [
    { "studentKey": "G1_S01", "grade": "G1", "caseId": "S01", "school": "KMU",
      "sessionCount": 12, "lastPlayedAt": "2026-09-05 14:30:00" },
    { "studentKey": "G1_S02", "grade": "G1", "caseId": "S02", "school": "KMU",
      "sessionCount": 0, "lastPlayedAt": null }
  ]
}
```
- **零場次的學生也會列出**（這是名冊，不是「玩過的人」）。
- 排序：`school, grade, caseId`。
- **`teacherId` 不是登入老師自己的（包含不存在的 `teacherId`）→ `403` `{"detail":"無權查看其他場域資料"}`**。
  後端另有一個 `404`「查無此老師」，只在老師於請求途中被刪除時才會出現。

#### `GET /api/students?school={school}`
回 `{school, studentCount, students}`，`students[]` 形狀同上，`school` 一律是登入老師的場域。須老師 token。
`school` 不給 → 預設登入老師自己的場域；帶別的場域 → `403`。
名冊**沒有「學生姓名」欄位**，只有 `studentKey`（`G1_S01` 這種）。

#### `GET /api/students/{studentKey}/sessions?school={school}`
輕量版場次清單（只有時間，沒有成績數字）。`studentKey` = `grade_caseId`。
可選 `?game_type=`（`DAT`/`DCCS`/`EFT`/`IM`/`TGame`，大小寫不拘）、`?mode=`（`single`/`double`）。
```json
{
  "studentKey": "G1_S01", "grade": "G1", "caseId": "S01", "school": "KMU",
  "sessions": [
    { "sessionId": "6f1c…", "gameType": "DAT", "mode": "single",
      "currentDay": 5, "startTime": "2026-09-05 12:00:00", "endTime": "2026-09-05 12:06:00" }
  ]
}
```
`sessions` 依 `startTime` 新 → 舊。未知學生 → `200` + `sessions: []`。

#### `GET /api/students/{studentKey}/report?school={school}` ★ 主要端點
`studentKey` = `grade_caseId`（**格式錯 → `400`**）。`school` 必填。
可選 `?game_type=`、`?mode=`（不給則單雙人都回）。
回 `records[]` + `summaryByGame[]` + `trends[]`，三塊的算法見 ⑤。完整範例見
[`frontend-integration-guide.md` §2.6](frontend-integration-guide.md)。

### 錯誤處理

| 狀況 | HTTP | body |
|---|---|---|
| `studentKey` 格式錯 | `400` | `{"detail":"studentKey 格式應為 G1_S03（grade_caseId）"}` |
| 沒帶 token、token 無效或過期 | `401` | `{"detail":"請重新登入"}`（重新登入） |
| `teacherId` 不是登入老師自己的、未知場域（跟登入老師的不同）、用學生 token 打老師端點 | `403` | `{"detail":"無權查看其他場域資料"}` |
| 自己場域內的未知學生／篩選後為空 | `200` | 空陣列 / 空 `records`（**不是錯誤**，顯示空狀態） |
| 少必填 query（如漏 `school`） | `422` | FastAPI 驗證錯誤結構 |
| DB 掛掉 | `500` | `{"detail":"資料庫查詢失敗"}` |

---

## DMS 可能需要、但目前沒有的（要的話提需求給後端）

1. `GET /api/sessions/{sessionId}` —— 用 ID 直查單場。
2. DCCS **細項**的輸出（目前只吐 5 個共同欄位與 5 個選填欄位）。
3. 全站的**資料匯出**（CSV / 大量 dump）、以及分頁。單一場域的整批匯出已經有：`GET /api/analysis/{老師帳號}+02750963/records`，見 `analysis-export.md`。
