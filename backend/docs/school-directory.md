# 場域字串清單（唯一真實來源）

`school` 字串把整個系統的「學生、成績、場域、老師」串在一起。Unity、前端、後端
三方**必須用完全相同的字串**，差一個字（全形半形、空白、破折號變體）就永遠對不
起來，而且**不會報錯**、只會查出空資料。

**廠商把命名交給後端決定。定案如下，這份是唯一真實來源。**

## 正式清單（8 個場域）

| `school`（程式用，複製貼上要一模一樣） | 顯示名稱（`displayName`，可調整） | 排序 |
|---|---|---|
| `KMU` | 高雄醫學大學 | 0 |
| `NTHU-01` | 清華大學（第一場） | 1 |
| `NTHU-02` | 清華大學（第二場） | 2 |
| `NTHU-03` | 清華大學（第三場） | 3 |
| `NTHU-04` | 清華大學（第四場） | 4 |
| `NTHU-05` | 清華大學（第五場） | 5 |
| `NTHU-06` | 清華大學（第六場） | 6 |
| `NTHU-07` | 清華大學（第七場） | 7 |

- `school` 值：**大寫英數字 + 半形連字號 `-`（U+002D）**。沒有空白、沒有中文、沒有其他符號。
- `KMU` = 高雄醫學大學（1 場）。`NTHU-01`…`NTHU-07` = 清華大學（7 場）。
- 已寫入正式庫 `AttentionLessonPlan.school` 與測試庫 `AttentionLessonPlan_test.school`。

## 各方怎麼用

| 誰 | 怎麼用 |
|---|---|
| **Unity** | 每個場域的 build 把 `data.school` 送**上表第一欄的字串**（例 `"NTHU-03"`）。寫死前請逐字對照本表 |
| **前端** | 不要寫死。`school` 取自登入回應，原樣帶回後續 API。後端目前沒有場域清單端點（`GET /api/schools` 沒有人用，#198 刪掉了），要顯示 `displayName` 時再請後端加 |
| **後端** | `school` 表由 `import_roster.py` 從 `schools.csv` 匯入（格式見 [`backend/README.md`](../README.md)「名錄匯入」），代碼要逐字照本表。測試庫用 [`backend/tests/roster/schools.csv`](../tests/roster/schools.csv) |

## 待廠商補（不影響開工）

- **顯示名稱**：「（第一場）」等是暫定的。收案前清 DEMO 資料時場域會一起刪掉，再從 `schools.csv`
  匯入正式的顯示名稱（[`backend/README.md`](../README.md)「收案前」）。之後要改，`display_name`
  **不是** join key，用 root `UPDATE school SET display_name=...` 一行就好，不影響任何既有資料；
  `import_roster.py` 只新增，不會改它。
- **16 位老師的實際姓名**：目前是佔位（吳老師、林老師…）。廠商給實際名單後，收案前清 DEMO 資料時
  一起換：`teacher` 表清空、編號歸零，再從 `teachers.csv` 匯入，帳號從 `T001` 重編、密碼重發。

## 為什麼用代碼不用中文

避免全形／半形、空白、破折號變體（`-` vs `–` vs `—` vs `－`）造成的隱性不一致 ——
這種錯不會報錯，只會讓資料默默對不起來。代碼放進網址（`/report?school=NTHU-03`）
也乾淨、不用 URL encode。中文一律放 `display_name`。
