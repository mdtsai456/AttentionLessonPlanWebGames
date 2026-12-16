# 分析入口使用說明

給外部分析平台使用：用「老師帳號+統編」取得這位老師底下所有學生的遊玩紀錄。

## 你需要什麼

| 項目 | 值 | 從哪裡來 |
| --- | --- | --- |
| API 網址 | `https://attention-lesson-plan-data.zeabur.app/api` | 正式後端 |
| 老師帳號 | 例如 `T001` | 老師登入用的帳號 |
| 統編 | `02750963` | 固定值 |
| 通關碼 | 一組 32 個字元以上的亂數 | 由專案管理者另外提供，**不要寫進程式碼或公開的地方** |

三樣都對才拿得到資料。只知道老師帳號和統編、沒有通關碼，拿不到任何資料。

## 怎麼呼叫

```
GET {API 網址}/analysis/{老師帳號}+02750963/records
X-Analysis-Key: {通關碼}
```

- 「老師帳號+統編」放在網址**路徑**裡，中間是加號，例如 `T001+02750963`。
- 通關碼放在 **`X-Analysis-Key` 標頭**，不要放在網址上（網址會留在各種紀錄裡）。
- 只能用 HTTPS。

### curl

```bash
curl -H "X-Analysis-Key: 你的通關碼" \
  "https://attention-lesson-plan-data.zeabur.app/api/analysis/T001+02750963/records"
```

### Python

```python
import os
import requests

API = "https://attention-lesson-plan-data.zeabur.app/api"
key = os.environ["ANALYSIS_API_KEY"]  # 通關碼從環境變數讀，不要寫死在程式裡

response = requests.get(
    f"{API}/analysis/T001+02750963/records",
    headers={"X-Analysis-Key": key},
    timeout=60,
)
response.raise_for_status()
data = response.json()

for student in data["students"]:
    for record in student["records"]:
        stats = record["stats"] or {}
        print(student["studentKey"], record["gameType"], record["currentDay"], stats.get("accuracy"))
```

### 轉成表格（pandas）

```python
import pandas as pd

rows = [
    {
        "studentKey": student["studentKey"],
        "grade": student["grade"],
        "caseId": student["caseId"],
        **{k: v for k, v in record.items() if k != "stats"},
        **(record["stats"] or {}),
    }
    for student in data["students"]
    for record in student["records"]
]
df = pd.DataFrame(rows)  # 一列是一場遊戲
df.to_csv("T001_records.csv", index=False, encoding="utf-8-sig")  # utf-8-sig 讓 Excel 正確顯示中文
```

## 回傳內容

```json
{
  "probeId": "T001+02750963",
  "teacherAccount": "T001",
  "teacherName": "吳老師",
  "school": "KMU",
  "generatedAt": "2026-12-16T08:30:00+00:00",
  "studentCount": 2,
  "totalSessions": 1,
  "students": [
    {
      "studentKey": "G1_S001",
      "grade": "G1",
      "caseId": "S001",
      "school": "KMU",
      "sessionCount": 1,
      "records": [
        {
          "sessionId": "0b6f…",
          "gameType": "EFT",
          "mode": "single",
          "currentDay": 3,
          "startTime": "2026-12-01 01:00:00",
          "endTime": "2026-12-01 01:06:12",
          "stats": {
            "correctCount": 52,
            "wrongCount": 8,
            "accuracy": 0.8667,
            "duration": 372000,
            "stage": 6,
            "levelAccuracy": [0.9, 0.9, 0.85, 0.85, 0.8, 0.9],
            "avgReactionMs": 812.5,
            "questionCount": 60,
            "aimRatio": null,
            "focusMs": null
          }
        }
      ]
    },
    {
      "studentKey": "G1_S002",
      "grade": "G1",
      "caseId": "S002",
      "school": "KMU",
      "sessionCount": 0,
      "records": []
    }
  ]
}
```

### 學生

- 「老師底下的學生」是這位老師所屬場域（`school`）的全部學生，和老師登入後台看到的名單相同。
- 沒玩過的學生也會列出，`sessionCount` 是 0、`records` 是空陣列。
- `studentKey` 是 `年級_個案編號`。同一位學生在每次匯出都是同一個 `studentKey`，可以用來串接。

### 每一場（`records`）

依開始時間由新到舊排列。

| 欄位 | 說明 |
| --- | --- |
| `sessionId` | 這一場的唯一編號 |
| `gameType` | `DCCS`（賽道攔截）、`DAT`（動物追擊令）、`EFT`（漂浮泡泡）、`TGame`（勇闖迷宮）、`IM`（指令出擊） |
| `mode` | `single` 單人、`double` 雙人 |
| `currentDay` | 第幾個課次（學生登入時填的「第幾天」，1–24） |
| `startTime`、`endTime` | 開始與結束時間，**UTC**（台灣時間要加 8 小時） |
| `stats` | 成績明細，見下表。舊資料可能沒有明細，這時是 `null` |

### 成績明細（`stats`）

| 欄位 | 說明 |
| --- | --- |
| `correctCount`、`wrongCount` | 答對、答錯題數 |
| `accuracy` | 正確率，0–1 |
| `duration` | 實際遊玩時間，**毫秒** |
| `stage` | 玩到第幾關（3 代表只完成前半，6 代表完成整場） |
| `levelAccuracy` | 每一關的正確率，0–1。只玩後半（第 4–6 關）的那一場只有 3 個值 |
| `avgReactionMs` | 平均反應時間，毫秒 |
| `questionCount` | 總題數（指令出擊沒有這個欄位） |
| `aimRatio`、`focusMs` | 只有動物追擊令有：準心對準時間比例、專心時間（毫秒） |

同一個課次分兩次玩完時，會有兩場：一場 `stage` 3（第 1–3 關），另一場 `stage` 6 且 `levelAccuracy` 只有 3 個值（第 4–6 關）。要算整個課次的成績時，請把兩場合起來看。

## 錯誤

| HTTP | 原因 | 怎麼辦 |
| --- | --- | --- |
| `401` | 沒帶通關碼，或通關碼錯誤 | 確認 `X-Analysis-Key` 標頭與通關碼 |
| `404` | 老師帳號不存在、統編不對、格式不對（少了 `+`），或伺服器還沒開啟這個功能 | 確認網址是 `老師帳號+02750963`；都對的話請聯絡專案管理者 |
| `500` | 資料庫暫時有問題 | 稍後再試 |

為了安全，404 不會說明是哪一項不對。

## 給專案管理者：開啟與更換通關碼

1. 產生通關碼（至少 32 個字元）：
   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(32))"
   ```
2. 在 Zeabur 後端服務的 Environment 設定 `ANALYSIS_API_KEY=<通關碼>`，重新部署。本機開發則寫在 `backend/.env`。
3. 用安全的方式把通關碼交給分析平台，不要貼在 GitHub、公開的文件或群組裡。
4. 懷疑外流時，換一組新的通關碼重新部署，舊的立刻失效。
5. 沒設定或少於 32 個字元時，這個入口會回 404，等於關閉。
