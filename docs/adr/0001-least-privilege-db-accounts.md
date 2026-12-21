# 用最小權限 DB 帳號取代到處用 root

日期:2026-07-10 · 狀態:accepted

> 修訂（2026-12）：部署已由 Zeabur 改為 Railway，文中的 Zeabur 與舊資料庫主機是當時的狀況。
> Railway 站的資料庫帳號已在 2026-12-19 照這份拆開，見文末「後續實施」。

## 脈絡

原本 app、`seed.py`、測試套件全部共用同一組**遠端可連的 `root`**(`db.py` 從
`.env` 讀 `DB_USER/DB_PASSWORD`)。DB 對外網開放(port 31913),等於把最高權限
的鑰匙暴露在最大的攻擊面上。而這支 API 其實**只讀**(`queries.py` 全是 `SELECT`)。

## 決策

依「唯讀 vs 寫入」這條天然斷層,建立兩個非 root 帳號,root 退居人工維運:

| 帳號 | 權限 | 綁定庫 | 給誰 |
|---|---|---|---|
| `app_ro` | `SELECT` | `AttentionLessonPlan`(正式) | 部署在 Zeabur 的讀取 API |
| `seeder` | `SELECT, INSERT, DELETE, CREATE` | **只** `AttentionLessonPlan_test` | `seed.py`(預設)+ 測試套件 |
| `root` | 全權 | 全域 | 只人工維運;正式庫的灌注也走它 |

**關鍵取捨 —— `seeder` 只綁 `_test`,不給正式庫。** 正式庫的「先清空再灌」改由
root 手動執行。理由:`seeder` 是每天跑測試、且會被編進測試流程的帳號,不該有能力
刪掉正式庫資料 —— 尤其下週起正式庫將開始寫入真實受試者資料。方便性損失極小
(少數幾次正式庫灌注改用 root),換來「測試帳號手滑/外洩不會毀掉研究資料」。

- host 一律 `'@%'`:app(Zeabur)與開發機皆無固定對外 IP,綁不住。防護靠「最小
  權限 + 非 root + 強密碼」,不靠 host。拿到固定 IP 後再收緊列為日後強化。
- 密碼:建立時暫用同一組已知字串,**上線前必須輪換**(該字串已外流),輪換時
  各帳號各自一組。

## 效果

- app 即使被打穿,`app_ro` 也只能讀,改不了正式庫。
- `seed.py` 預設走 `seeder`/`_test`;`--prod` 走 root 閘門(見
  [plan](https://github.com/mdtsai456/AttentionLessonPlanWebGames/blob/6da0836dbbd92709d5c43af6f58cffd754577386/backend/docs/superpowers/plans/2026-07-10-seed-mock-data.md))。
- 帳密分兩處配置:DB 伺服器端建帳號,app 端的 `app_ro` 與 `game_writer`
  分別住在 **Zeabur 環境變數**與本機 `.env`。

## 後續實施

- 2026-07-16 已建立 `game_writer`，只對正式庫的 `student`、
  `assessment_result` 與五張遊戲結果表授予 `INSERT`。GET 與 POST 在 app 內使用
  獨立 read/write connections；`app_ro`/`seeder` 權限不變。
- 2026-12-16 更新：之後加上的登入（`login_session`）、heartbeat、遊戲鎖（`game_lock`）與
  第 6 關覆寫中途存檔，都走寫入連線，`game_writer` 只給 `INSERT` 已經不夠。
  實際需要的權限表見 `backend/README.md`「資料庫帳號與權限」。
- 真資料進正式庫後,`seed.py --prod`(wipe-and-fill)應退役或加閘門。
- 場域／老師名錄功能新增 `school`、`teacher` 兩張表後，`app_ro` 需要對它們的
  `SELECT`（由 root 執行；待場域字串定案、正式庫建表後補上）：
  `GRANT SELECT ON AttentionLessonPlan.school TO 'app_ro'@'%';`
  `GRANT SELECT ON AttentionLessonPlan.teacher TO 'app_ro'@'%';`
  `seeder` 是 `_test` 庫級授權，已涵蓋這兩張新表，不需額外處理。
  `seed_directory.py --prod` 灌參照資料時走 root（不是 `seeder`，`seeder` 無正式庫權限）。
  2026-12-19 補充：Railway 的 `app_ro` 是整庫 `SELECT`，不需要這兩行；`seed_directory.py --prod`
  改走寫入帳號，只有表還不存在時才要用 root。
- 2026-12-19 Railway（issue #117）：`webgames` 服務原本讀寫共用 `webgames` 帳號，也就是
  `mariadb` 映像依 `MARIADB_USER` 建立的帳號，對正式庫有含 `CREATE`、`DROP`、`ALTER` 的整庫權限。
  改成 `app_ro`（整庫 `SELECT`）與 `game_writer`（整庫 `SELECT, INSERT, UPDATE, DELETE`），
  由 `backend/railway_db_accounts.sh` 建立，`webgames` 帳號刪除。
  - Railway 的 `mariadb` 只開內網，當初要防的「root 開在公網」不存在。這次拆分主要是讓
    app 出錯時刪不掉表、改不了表結構；整批 `DELETE` 擋不住，要靠備份。
  - `game_writer` 改用整庫授權，不再逐表授權，跟 `webgames-test` 的 `wg_stage_writer` 一樣，
    新增資料表不必補授權。
  - `manage_passwords.py`、`seed_directory.py` 改用寫入連線，因為 `DB_USER` 只能讀了。
    改表結構照舊由 root 在 `mariadb` 容器裡執行。

## 補記（2026-12-20，#195）

上面 2026-12-19 那段說「整批 `DELETE` 擋不住，要靠備份」並不正確。MariaDB 的權限是全域、資料庫、資料表
三層加起來的：只要資料庫層不給 `DELETE`，改在表層只給 app 真的會刪的 `login_session` 與 `game_lock`，
成績表（`assessment_result`、五張 `*_result`、`rejected_score`）就刪不了。`game_writer` 與
`webgames-test` 的 `wg_stage_writer` 現在都這樣授權：資料庫層 `SELECT, INSERT, UPDATE`，表層
`DELETE ON login_session, game_lock`。新增資料表仍然不必補授權（只是預設刪不了）。

權限寫在 `backend/db_grants.sql`，`railway_db_accounts.sh` 照它授權，`tests/test_db_grants.py`
在 CI 確認寫入帳號對成績表的 `DELETE` 會被拒絕。擋不住的是 `UPDATE` 改壞成績（第 6 關覆寫第 3 關要用），
這部分仍然靠備份。

## 補記（2026-12-20，#197）

`seed.py` 拿掉 `--prod`，資料庫名稱不以 `_test` 結尾就拒絕執行，上面「`seed.py --prod` 應退役或加閘門」
那一項到此完成。`seed_directory.py` 換成只新增的 `import_roster.py`：用寫入帳號，只用到
`SELECT, INSERT, UPDATE`，所以上面 #195 收回的 `DELETE` 不影響它。清掉正式庫 DEMO 資料是一次性的
root SQL，步驟寫在 `backend/README.md`「收案前」。

## 補記（2026-12-21，#234）

上面 #195 補記說「擋不住的是 `UPDATE` 改壞成績」，#197 補記說 `import_roster.py` 用寫入帳號。兩者都改了：

- 寫入帳號的 `UPDATE`、`INSERT` 不再是整庫授權。資料庫層只給 `SELECT`，`INSERT` 只給 app 會新增的表，
  `UPDATE` 只給 app 會改的欄位（欄位層級授權），名錄（`school`、`teacher`、`student`）只能讀。
  寫入帳號的密碼外洩時，改不了老師、學生的密碼與帳號，也改不了成績表的學生身分、場次的開始時間與遊戲。
  第 6 關覆寫要改的成績欄位仍然擋不住（覆寫的時限另見 #235）。新增的表與欄位因此要補授權，不再自動能寫。
- `import_roster.py`、`manage_passwords.py` 改用另一個管理帳號 `roster_admin`（`DB_ADMIN_USER`），
  只能新增名錄、改 `account` 與 `password_hash`、刪 `login_session`。網站的環境變數不放它的帳密，
  密碼放在 `mariadb` 服務的變數，執行腳本時才送進 `webgames` 的容器。
- `seed.py` 不變：仍用 `DB_USER` 連測試庫（本機與 CI 是 `seeder`／root），它要建表、刪資料，
  寫入帳號與管理帳號都沒有這些權限。

細節與第一次套用的步驟見 `backend/README.md`「資料庫帳號與權限」。

## 補記（2026-12-21，#235）

上面 #234 補記說「覆寫的時限另見 #235」。#235 沒有設時限，改成覆寫要用同一局的開局票（ADR-0008 文末補充）。
認同一局靠 `assessment_result.ticket_issued_at`，所以寫入帳號收回這一欄的 `UPDATE`：它寫入後 app 就改不了。
