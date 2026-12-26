# Home

登入頁，網址是 `/app/Home/index.html`。後端的 `/` 會轉到這裡。

## 做什麼

1. 選身份：學生或老師。
2. 學生再選單人或雙人。雙人在同一頁填兩組帳密。
3. 學生要填第幾天（1～24）。年級與場域用後端登入結果，畫面上不填。帳號前後的空白會去掉，密碼照打的送出。
4. 呼叫 `shared/api.js` 的登入。成功後學生去 `Select/`，老師去 `Teacher_platform/`。

送出後到換頁前，送出鈕與身份／模式按鈕都停用；存登入狀態用的是**按下送出那一刻**的身份與模式，等待回應時改選也不影響。登入失敗才重新打開。

帳號或密碼錯誤留在這一頁。後端連不上時提示稍後再試。登到一半失敗會把已經拿到的 token 登出，避免留在伺服器上。

從別的頁被送回來時，網址可以帶 `?auth=retry`（驗證連不上）或 `?auth=expired`（登入失效）。`retry` 而且登入還留著時，提示下方有「再試一次」，按了直接回選遊戲頁或老師後台，不用重打帳密。重新選身分或模式後，提示消失，網址也拿掉 `?auth=`。

## 寫進 sessionStorage 的內容

登入成功會先清掉舊的 session，再用 `shared/login-share.js` 的 `WebGameLogin.save()` 寫入一筆登入身分 `webgame_identity`（JSON）：

| 誰 | 內容 |
| --- | --- |
| 老師 | `{ role: "teacher", mode: "teacher", logins: [{ token }] }` |
| 學生 | `{ role: "student", mode: "single" 或 "double", logins: [...] }`：每位學生一筆 `{ token, account, currentDay }`，也就是 token、登入帳號、登入時填的第幾天。雙人依表單順序是第 1、2 位。 |

年級、學生代號、學校、老師名字這些身分不存：每個功能頁由 `shared/require-student.js` 向 `/api/auth/me` 拿，頁面一律從 `WebGameAuth` 讀（見 [shared/README.md](../shared/README.md)）。登入到期時間也不存，由 `require-student.js` 依 `/api/auth/me` 的回應計算。

## 檔案

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 登入畫面 |
| `app.js` | 選身份、送登入、寫 session、換頁 |
| `style.css` | 版面 |
| `img/` | 圖 |

這一頁自己沒有再做一次登入守門。後面的功能頁由 `shared/require-student.js` 檢查這裡寫下的 token。
