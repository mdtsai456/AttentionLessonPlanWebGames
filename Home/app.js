// =============================================================================
// Home / 登入頁
// 登入流程：選擇身分。學生再選單人或雙人模式。輸入帳號與密碼後，呼叫後端登入。
// 老師登入後進入 Teacher_platform，學生登入後進入 Select。年級與場域使用後端回傳值。
// =============================================================================

const panel = document.querySelector(".panel");
const roleStep = document.getElementById("role-step");
const modeStep = document.getElementById("mode-step");
const loginForm = document.getElementById("login-form");
const enterBtn = loginForm.querySelector('[type="submit"]');
const credentialSlots = document.getElementById("credential-slots");
const errorMsg = document.getElementById("error-msg");
const choiceButtons = document.querySelectorAll("[data-role], [data-mode]");

const state = {
  role: null, // "student" | "teacher"
  mode: null, // "single" | "double" | null。老師不需要選擇模式。
};

// 點擊學生或老師按鈕時，使用 closest 識別按鈕內文字的點擊。
roleStep.addEventListener("click", (event) => {
  const button = event.target.closest("[data-role]");
  if (!button) return;
  selectRole(button.dataset.role);
});

modeStep.addEventListener("click", (event) => {
  const button = event.target.closest("[data-mode]");
  if (!button) return;
  selectMode(button.dataset.mode);
});

loginForm.addEventListener("submit", (event) => {
  event.preventDefault(); // 攔截原生表單送出，改由 submitLogin 處理。
  submitLogin();
});

// 登入成功後維持按鈕停用。按上一頁並從 bfcache 還原時，重新啟用按鈕，
// 並清掉欄位：共用的電腦上，還原的頁面不能留著上一位的帳號與密碼。
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  setLoginBusy(false);
  errorMsg.textContent = "";
  loginForm.reset();
});

/** 登入中停用送出與身份／模式按鈕，避免等待回應時換了身份或模式。 */
function setLoginBusy(busy) {
  // 「登入中…」不是錯誤，不用錯誤的紅字。
  errorMsg.classList.toggle("is-busy", busy);
  enterBtn.disabled = busy;
  choiceButtons.forEach((button) => {
    button.disabled = busy;
  });
}

/**
 * 選擇身分。
 * 老師直接顯示一組帳號與密碼欄位。
 * 學生先隱藏表單，再顯示單人與雙人模式選擇。
 */
function selectRole(role) {
  state.role = role;
  state.mode = null; // 切換身分時，清除先前選擇的模式。
  setSelected("role", role);
  setSelected("mode", null);
  errorMsg.textContent = "";
  clearAuthNotice();
  panel.classList.remove("is-double", "is-single");

  const teacher = role === "teacher";
  window.WebGamePrefetch?.page(homePageOf(role));
  modeStep.classList.toggle("is-hidden", teacher);
  loginForm.classList.toggle("is-hidden", !teacher);
  renderCredentialSlots(teacher ? ["老師"] : [], false);
}

/**
 * 選擇單人或雙人模式。
 * 雙人模式加入 is-double，將帳號與密碼欄位排成兩欄。
 */
function selectMode(mode) {
  state.mode = mode;
  setSelected("mode", mode);
  errorMsg.textContent = "";
  clearAuthNotice();
  panel.classList.toggle("is-double", mode === "double");
  panel.classList.toggle("is-single", mode === "single");
  loginForm.classList.remove("is-hidden");
  renderCredentialSlots(mode === "double" ? ["學生 1", "學生 2"] : ["學生"], true);
}

/** 每個標題一組欄位。學生另填施測日，年級與場域由登入回應提供。老師只填帳號與密碼。 */
function renderCredentialSlots(titles, includeSession) {
  credentialSlots.innerHTML = titles
    .map((title, index) => {
      const sessionFields = includeSession
        ? `
          <label class="field">
            <span class="field-label">第幾天</span>
            <input type="number" name="day-${index}" min="1" max="24" step="1" placeholder="1～24" required />
          </label>
        `
        : "";

      return `
        <div class="slot" role="group" aria-label="${title}">
          <p class="slot-title">${title}</p>
          <label class="field">
            <span class="field-label">帳號</span>
            <input
              type="text"
              name="username-${index}"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              required
            />
          </label>
          <label class="field">
            <span class="field-label">密碼</span>
            <input
              type="password"
              name="password-${index}"
              autocomplete="new-password"
              required
            />
          </label>
          ${sessionFields}
        </div>
      `;
    })
    .join("");
  // 共用電腦、多位學生輪流登入時，瀏覽器可能把前一位的帳號或密碼還原到新畫出來的欄位。
  loginForm.reset();
  credentialSlots.querySelector("input")?.focus();
}

function fieldValue(slot, name) {
  return slot.querySelector(`[name="${name}"]`)?.value ?? "";
}

/** 從畫面欄位取得每一位的帳號、密碼與施測日。密碼照打的送：空白也可能是密碼的一部分，後端同樣不去掉。 */
function collectAccounts() {
  const slots = [...credentialSlots.querySelectorAll(".slot")];
  return slots.map((slot, index) => ({
    account: fieldValue(slot, `username-${index}`).trim(),
    password: fieldValue(slot, `password-${index}`),
    currentDay: fieldValue(slot, `day-${index}`),
  }));
}

/** 送出前的檢查：瀏覽器的表單驗證（required、min、max、step）擋不到的。失敗時回傳錯誤訊息，通過時回傳空字串。 */
function validate(accounts) {
  if (accounts.some((item) => !item.account || !item.password)) return "請輸入完整帳號與密碼";
  if (state.role === "teacher") return "";
  // 後端是「新登入接手」：兩格填同一個帳號時，第二格會讓第一格的登入失效。
  if (state.mode === "double" && sameAccount(accounts[0].account, accounts[1].account)) return "兩位學生要使用不同的帳號";
  return "";
}

/** 帳號比對不分大小寫，和後端查帳號的方式一致。 */
function sameAccount(a, b) {
  return a.toUpperCase() === b.toUpperCase();
}

function backendErrorMessage(err) {
  // 頁面和 API 來自同一台後端：頁面載得出來，連不上就只是暫時的。
  // TypeError 是連不上，AbortError 是等太久（shared/api.js 的逾時）。
  return ["TypeError", "AbortError"].includes(err.name) ? "後端連不上，請稍後再試" : err.message;
}

/** 向後端登入，回傳每一位的登入結果（依表單順序）。登入不成時丟出錯誤，message 是要顯示的訊息。 */
async function requestLogin(role, mode, accounts) {
  if (mode === "double") {
    // 兩位一起送：後端兩位都通過才一起接手登入。一位一位登入的話，第二位密碼錯時，
    // 第一位在別處的登入已經被接手作廢（issue #138，見 ADR 0005）。
    const { students, wrongPlayer } = await WebGameApi.loginStudentPair(...accounts);
    if (students) return students;
    throw new Error(wrongPlayer ? `學生 ${wrongPlayer} 帳號或密碼錯誤` : "帳號或密碼錯誤");
  }
  const login = role === "teacher" ? WebGameApi.loginTeacher : WebGameApi.loginStudent;
  const result = await login(accounts[0].account, accounts[0].password);
  if (!result) throw new Error("帳號或密碼錯誤");
  return [result];
}

/**
 * 登入身分只存一個物件（shared/login-share.js 的 save），同時存成共用副本：同一個瀏覽器開新分頁
 * 不用重新登入；其他分頁的舊登入會回登入頁。年級、個案編號、場域、老師名字由各頁向 /auth/me 拿，不存。
 */
function saveLogin(role, mode, accounts, results) {
  try {
    sessionStorage.clear();
    WebGameLogin.save({
      role,
      mode: role === "teacher" ? "teacher" : mode,
      logins: results.map(({ token }, index) => role === "teacher"
        ? { token }
        : { token, account: accounts[index].account, currentDay: Number(accounts[index].currentDay) }),
    });
  } catch {
    // 不留下存到一半的登入，也不要把這個錯誤顯示成後端錯誤。
    sessionStorage.clear();
    throw new Error("無法儲存登入狀態，請重新整理頁面後再試");
  }
}

function homePageOf(role) {
  return role === "teacher" ? "../Teacher_platform/index.html" : "../Select/index.html";
}

async function submitLogin() {
  const accounts = collectAccounts();
  const message = validate(accounts);
  errorMsg.textContent = message;
  if (message) return;

  setLoginBusy(true);
  errorMsg.textContent = "登入中…";
  // 送出當下就記住身份與模式：下面有 await，等待期間 state 可能被改掉，
  // 存登入狀態時讀 state.mode 會存錯模式（例如雙人卻沒有第二位學生的 token）。
  const { role, mode } = state;
  let newTokens = [];

  try {
    const results = await requestLogin(role, mode, accounts);
    newTokens = results.map((result) => result.token);

    // 新登入成功後，才登出這台瀏覽器原本的 token（包含按上一頁返回後的再次登入）。
    // 不在登入前先登出：密碼打錯時，同一瀏覽器另一個分頁正在進行的遊戲會被作廢。
    // 同帳號的舊登入後端已經接手作廢（見 docs/adr/0005-block-duplicate-login.md）。
    WebGameLogin.tokens().filter((token) => !newTokens.includes(token)).forEach(WebGameLogin.revoke);

    saveLogin(role, mode, accounts, results);
    // 導向期間按鈕維持停用，避免重複送出並取得額外 token。
    location.href = homePageOf(role);
  } catch (err) {
    // 拿到 token 卻沒登入成功（存不了登入狀態）：登出，避免伺服器保留 token。
    newTokens.forEach(WebGameLogin.revoke);
    // 雙人登入的錯誤帶著是哪一位（err.player），連不上後端等錯誤沒有。
    const prefix = err.player ? `學生 ${err.player}：` : "";
    errorMsg.textContent = `${prefix}${backendErrorMessage(err)}`;
    setLoginBusy(false);
  }
}

/** 同一組按鈕（data-role 或 data-mode）中，只有值是 value 的按鈕加上 is-selected。 */
function setSelected(group, value) {
  document.querySelectorAll(`[data-${group}]`).forEach((button) => {
    const selected = button.dataset[group] === value;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

// 驗證失敗時返回登入頁，在角色選擇畫面顯示提示，無須先開啟登入表單。
// 只是連不上（retry）時登入還留著：給一顆「再試一次」回到原本的首頁，不用重打帳密。
// 不自動重試：網路還沒好的話，會在兩頁之間來回跳。
let authNotice = null;
const authReason = new URLSearchParams(location.search).get('auth');
if (authReason === 'retry' || authReason === 'expired') {
  authNotice = document.createElement('div');
  const text = document.createElement('p');
  text.setAttribute('role', 'alert');
  text.className = 'error';
  text.textContent = authReason === 'retry'
    ? '無法連線驗證登入，請確認網路後重新嘗試登入。'
    : '登入已失效或身分不符，請重新登入。';
  authNotice.append(text);
  const kept = authReason === 'retry' && WebGameLogin.identity();
  if (kept) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-retry';
    retry.textContent = '再試一次';
    retry.addEventListener('click', () => location.replace(homePageOf(kept.role)));
    authNotice.append(retry);
  }
  panel.appendChild(authNotice);
}

// 同一個瀏覽器已經登入（例如在別的分頁）時，直接進入選遊戲頁或老師後台，不再顯示登入表單。
// 網址帶 ?auth= 表示剛被導回來（登入失效或連線逾時），先顯示提示、不自動進入，避免來回跳轉。
// 按上一頁回到登入頁時也不自動進入，仍可照舊重新登入、換人登入（登入時會登出原本的帳號）。
// 從快取（bfcache）返回不會重新執行這裡；沒有快取、重新載入時，用 navigation type 判斷。
function enterIfLoggedIn() {
  const role = WebGameLogin.adopt();
  if (role) location.replace(homePageOf(role));
}
const cameBack = performance.getEntriesByType?.("navigation")[0]?.type === "back_forward";
if (!authReason && !cameBack) enterIfLoggedIn();
// 停在登入頁時，別的分頁登入成功：一起進入，避免同一個瀏覽器又登入第二組帳號。
WebGameLogin.onSharedLogin(enterIfLoggedIn);

/** 重新選身分或模式後，舊的提示已不適用：移除提示，網址也拿掉 ?auth=，重新整理不會再出現。 */
function clearAuthNotice() {
  if (!authNotice) return;
  authNotice.remove();
  authNotice = null;
  history.replaceState(null, '', location.pathname);
}

// 來的多半是學生：先把選遊戲頁抓好，填完帳號密碼就不必再等。
// prefetch.js 是非同步載入的（登入頁先顯示出來），所以等 load；它沒載到也不影響登入。
window.addEventListener("load", () => window.WebGamePrefetch?.page(homePageOf("student")));
