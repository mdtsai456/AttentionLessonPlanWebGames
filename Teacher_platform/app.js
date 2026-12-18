// =============================================================================
// Back / 老師後台：查看學生進度
// 選擇學生後先看整個療程的趨勢，再選施測日，展開當日五款遊戲的成績與明細。
// 名單與場次來自後端。完成前 3 關為 50%，其後為 100%。
// =============================================================================

const { GAMES, dayProgress, normalizeProgress } = WebGameApi;

const studentSelect = document.getElementById("student-select");
const studentSearch = document.getElementById("student-search");
const dayRow = document.getElementById("day-row");
const gameList = document.getElementById("game-list");
const emptyHint = document.getElementById("empty-hint");
const reportView = document.getElementById("report-view");
const dayDetail = document.getElementById("day-detail");
const dayPrompt = document.getElementById("day-prompt");
const reportRetry = document.getElementById("report-retry");
const dayTitle = document.getElementById("day-title");
const recordsBody = document.getElementById("records-tbody");
const logoutBtn = document.getElementById("logout-btn");
const courseChart = document.getElementById("course-chart");
const courseGames = document.getElementById("course-games");
const courseMetric = document.getElementById("course-metric");
const courseSvg = document.getElementById("course-svg");
const courseReadout = document.getElementById("course-readout");

const DAY_PROMPT = "請選擇第幾天，查看當天成績。";
const DAY_PROMPT_LOADING = "成績載入中…";
const DAY_PROMPT_ERROR = "成績讀取失敗，請檢查網路後重試。";

/** 後端資料放進 innerHTML 前先跳脫，不把欄位內容當成標籤。 */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

/** 每次換學生加一；回應回來時編號不同就是舊學生的，直接丟掉。 */
let reportRequestId = 0;

const state = {
  students: [], // [{ id, name, grade, username, school, sessionCount, lastPlayedAt }]
  days: [], // 固定第 1～24 天
  sessions: [], // 目前學生的場次資料。選擇施測日時，用於計算進度。
  reportStatus: "idle", // "idle" | "loading" | "ready" | "error"。目前學生的場次讀取狀態。
  selectedStudentId: "",
  selectedDay: null, // 未選擇施測日時為 null。
  progressByGame: {}, // { [gameId]: 0 | 50 | 100 }
  detailByGame: {}, // { [gameId]: { reached, accuracy, levelAccuracy, ...metrics } }
};

let courseGameId = GAMES[0].id;
let courseMetricId = "accuracy";
let courseHoverDay = null;

initCourseControls();
init();

/** 進入頁面後，先確認老師 token，再讀取學生名單。 */
async function init() {
  const token = sessionStorage.getItem("token");
  if (!token || sessionStorage.getItem("user_role") !== "teacher") {
    location.href = "../Home/index.html";
    return;
  }

  document.getElementById("view-teacher-name").textContent =
    `${sessionStorage.getItem("teacher_name") || "--"} 老師`;
  document.getElementById("view-teacher-school").textContent =
    sessionStorage.getItem("teacher_school") || "--";

  const students = await fetchTeacherStudents();
  state.students = students || [];
  renderStudents();
  if (!students) showStudentsError();
  renderDays();
  renderProgress();
}

studentSelect.addEventListener("change", () => {
  selectStudent(studentSelect.value);
});

studentSearch.addEventListener("input", () => {
  renderStudents();
});

logoutBtn.addEventListener("click", async () => {
  logoutBtn.disabled = true;
  try {
    await WebGameApi.logoutAll();
  } finally {
    // 刪掉共用的登入副本，其他分頁也一起回登入頁。
    window.WebGameLogin?.forget();
    sessionStorage.clear();
    location.href = "../Home/index.html";
  }
});

dayRow.addEventListener("click", (event) => {
  const button = event.target.closest("[data-day]");
  if (!button || button.disabled) return; // 未選擇學生時，停用施測日按鈕。
  selectDay(Number(button.dataset.day));
});

reportRetry.addEventListener("click", () => {
  if (state.selectedStudentId) selectStudent(state.selectedStudentId);
});

/**
 * 切換學生時，先清除上一位的場次、已選施測日與進度，再重新取得該學生的場次。
 * 載入中與讀取失敗時，停用施測日按鈕。較晚返回的舊學生回應直接丟棄。
 * @param {string} studentId 下拉選單的 value。空字串表示返回「請選擇學生」。
 */
async function selectStudent(studentId) {
  const requestId = ++reportRequestId;
  state.selectedStudentId = studentId;
  state.selectedDay = null;
  state.progressByGame = {};
  state.detailByGame = {};
  state.sessions = [];
  state.reportStatus = studentId ? "loading" : "idle";
  courseHoverDay = null;
  state.days = TRAINING_DAYS;
  renderDays();
  renderProgress();
  if (!studentId) return;

  let sessions = null;
  try {
    sessions = await fetchStudentReport(studentId);
  } catch (_err) {
    sessions = null;
  }
  if (requestId !== reportRequestId) return; // 期間已換成別的學生
  state.sessions = sessions || [];
  state.reportStatus = sessions ? "ready" : "error";
  renderDays();
  renderProgress();
}

/** 選擇施測日後，立即更新選取狀態與進度。選擇學生時，已取得場次資料。 */
function selectDay(day) {
  if (!state.selectedStudentId || state.reportStatus !== "ready") return;
  state.selectedDay = day;
  state.progressByGame = dayProgress(state.sessions, day);
  state.detailByGame = detailFromSessions(state.sessions, day);
  markSelectedDay(day);
  renderProgress();
}

function markSelectedDay(day) {
  dayRow.querySelectorAll("[data-day]").forEach((button) => {
    button.classList.toggle("is-selected", Number(button.dataset.day) === day);
  });
}

/**
 * 將學生名單加入下拉選單。第一個 option 顯示提示文字。
 * 依年級分組（<optgroup>）；同一年級內，有施測紀錄的學生排前面，已測 0 場的排最後，
 * 其餘維持後端給的順序。
 * 搜尋框有字時只列出 ID 含該字的學生（不分大小寫）；目前選中的學生一律保留，
 * 否則選單會被清回「請選擇學生」，跟下方顯示的報表對不起來。
 */
function renderStudents() {
  const keyword = studentSearch.value.trim().toUpperCase();
  const matched = state.students.filter(
    (student) => student.id === state.selectedStudentId || student.name.toUpperCase().includes(keyword)
  );

  const studentsByGrade = new Map();
  for (const student of matched) {
    if (!studentsByGrade.has(student.grade)) studentsByGrade.set(student.grade, []);
    studentsByGrade.get(student.grade).push(student);
  }

  const groups = [...studentsByGrade]
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .map(([grade, students]) => {
      const options = students
        .sort((a, b) => Number(b.sessionCount > 0) - Number(a.sessionCount > 0))
        .map(
          (student) =>
            `<option value="${escapeHtml(student.id)}">個案 ${escapeHtml(student.name)}（已測 ${escapeHtml(student.sessionCount)} 場）</option>`
        )
        .join("");
      return `<optgroup label="${escapeHtml(grade)}">${options}</optgroup>`;
    })
    .join("");

  const placeholder = keyword && !matched.length ? "找不到符合的學生" : "請選擇學生";
  studentSelect.innerHTML = `
    <option value="">${placeholder}</option>
    ${groups}
  `;
  studentSelect.value = state.selectedStudentId;
}

/** 每位玩家最多 24 個施測日，天數固定為第 1～24 天。 */
const TRAINING_DAYS = Array.from({ length: 24 }, (_, index) => index + 1);

/**
 * 繪製第 1～24 天的按鈕。
 * 未選擇學生、場次載入中或讀取失敗時，停用所有按鈕。
 */
function renderDays() {
  const hasStudent = Boolean(state.selectedStudentId) && state.reportStatus === "ready";
  const days = TRAINING_DAYS;
  const daysWithData = new Set(state.sessions.map((session) => Number(session.currentDay)));

  dayRow.innerHTML = days
    .map((day) => {
      const selected = state.selectedDay === day ? " is-selected" : "";
      const hasData = daysWithData.has(day) ? " has-data" : "";
      const disabled = hasStudent ? "" : " disabled";
      return `
        <button
          type="button"
          class="day-btn${selected}${hasData}"
          data-day="${day}"
          ${disabled}
        >
          第 ${day} 天
        </button>
      `;
    })
    .join("");
}

/**
 * 學生與施測日皆已選擇時，繪製進度清單。
 * 否則顯示「請先選擇學生與天數」或「請選擇第幾天」。
 */
function renderProgress() {
  const hasStudent = Boolean(state.selectedStudentId);
  const hasDay = state.selectedDay != null;
  emptyHint.hidden = hasStudent;
  reportView.hidden = !hasStudent;
  dayPrompt.hidden = !hasStudent || hasDay;
  dayPrompt.textContent =
    state.reportStatus === "loading" ? DAY_PROMPT_LOADING
      : state.reportStatus === "error" ? DAY_PROMPT_ERROR
        : DAY_PROMPT;
  reportRetry.hidden = !hasStudent || hasDay || state.reportStatus !== "error";
  dayDetail.hidden = !hasDay;
  if (hasStudent) fillStudentMeta();
  if (!hasDay) {
    gameList.innerHTML = "";
    recordsBody.innerHTML = "";
    renderCourseChart();
    return;
  }

  dayTitle.textContent = `第 ${state.selectedDay} 天的遊戲`;
  gameList.innerHTML = GAMES.map((game) => {
    const percent = normalizeProgress(state.progressByGame[game.id]);
    const detail = state.detailByGame[game.id] || { reached: null, accuracy: null };
    return `
      <article class="game-card">
        <div class="card-head">
          <span>${game.name}</span>
          <span class="card-percent">${percent}%</span>
        </div>
        <div class="progress-track" data-progress="${percent}" aria-label="${game.name}進度 ${percent}%">
          <div class="progress-fill"></div>
        </div>
        ${renderLevelDetail(detail, game.id)}
      </article>
    `;
  }).join("");
  renderRecords();
  renderCourseChart();
}

function fillStudentMeta() {
  const student = state.students.find((item) => item.id === state.selectedStudentId);
  if (!student) return;
  document.getElementById("view-student-key").textContent = `受試個案：${student.name}`;
  document.getElementById("view-school-name").textContent =
    `所屬場域：${student.school || teacherSchool()}`;
  document.getElementById("view-total-sessions").textContent = String(student.sessionCount || 0);
  document.getElementById("view-last-played").textContent = formatUtcTimestamp(student.lastPlayedAt) || "尚無評測紀錄";
}

function initCourseControls() {
  courseGames.innerHTML = GAMES.map((game) =>
    `<button type="button" class="course-game" data-game="${game.id}">${escapeHtml(game.name)}</button>`
  ).join("");
  courseGames.addEventListener("click", (event) => {
    const button = event.target.closest("[data-game]");
    if (!button) return;
    courseGameId = button.dataset.game;
    courseHoverDay = null;
    renderCourseChart();
  });
  courseMetric.addEventListener("change", () => {
    courseMetricId = courseMetric.value;
    courseHoverDay = null;
    renderCourseChart();
  });
  courseSvg.addEventListener("mousemove", (event) => {
    const day = WebGameCourseChart.dayAt(courseSvg, event);
    if (day === courseHoverDay) return;
    courseHoverDay = day;
    renderCourseChart();
  });
  courseSvg.addEventListener("mouseleave", () => {
    if (courseHoverDay == null) return;
    courseHoverDay = null;
    renderCourseChart();
  });
  courseSvg.addEventListener("click", (event) => {
    const day = WebGameCourseChart.dayAt(courseSvg, event);
    if (!day) return;
    courseHoverDay = null;
    selectDay(day);
  });
}

function ensureCourseMetric() {
  const options = WebGameCourseChart.metricsFor(courseGameId);
  if (!options.some((metric) => metric.id === courseMetricId)) courseMetricId = "accuracy";
}

/** 24 天、目前這一款、目前這一項。點的演算法與當天遊戲卡相同。 */
function coursePoints() {
  return TRAINING_DAYS.map((day) => {
    const detail = detailFromSessions(state.sessions, day)[courseGameId] || null;
    return WebGameCourseChart.metricPoint(detail, courseMetricId);
  });
}

function renderCourseChart() {
  const ready = Boolean(state.selectedStudentId) && state.reportStatus === "ready";
  courseChart.hidden = !ready;
  if (!ready) return;

  ensureCourseMetric();
  const metrics = WebGameCourseChart.metricsFor(courseGameId);
  const signature = metrics.map((metric) => metric.id).join(",");
  if (courseMetric.dataset.metrics !== signature) {
    courseMetric.innerHTML = metrics.map((metric) =>
      `<option value="${metric.id}">${escapeHtml(metric.name)}</option>`
    ).join("");
    courseMetric.dataset.metrics = signature;
  }
  if (courseMetric.value !== courseMetricId) courseMetric.value = courseMetricId;

  const game = GAMES.find((item) => item.id === courseGameId);
  courseGames.querySelectorAll("[data-game]").forEach((button) => {
    const selected = button.dataset.game === courseGameId;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });

  const points = coursePoints();
  const metric = metrics.find((item) => item.id === courseMetricId);
  courseSvg.setAttribute("aria-label", `${game.name}的${metric.name}`);
  WebGameCourseChart.draw(courseSvg, {
    values: points.map((point) => (point ? point.value : null)),
    color: WebGameCourseChart.COLORS[courseGameId],
    unit: metric.unit,
    activeDay: courseHoverDay || state.selectedDay,
  });
  courseReadout.textContent = courseReadoutText(points, game, metric);
}

function courseReadoutText(points, game, metric) {
  if (!points.some(Boolean)) return `${game.name}尚無${metric.name}。`;
  const day = courseHoverDay || state.selectedDay;
  if (!day) return `目前是${game.name}的${metric.name}。滑過看某一天，點一下會選到下面的天數。`;
  const point = points[day - 1];
  const prefix = courseHoverDay ? `第 ${day} 天` : `已選第 ${day} 天`;
  return point ? `${prefix}　${metric.name} ${point.text}` : `${prefix}　這天沒有${metric.name}`;
}

function renderRecords() {
  // 後端時間都是 UTC 且固定寬度，直接比字串就是實際先後；顯示時才轉台灣時間。
  const rows = state.sessions
    .filter((session) => Number(session.currentDay) === Number(state.selectedDay))
    .slice()
    .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));

  if (!rows.length) {
    recordsBody.innerHTML = '<tr><td class="empty-row" colspan="7">這天尚無施測紀錄</td></tr>';
    return;
  }

  recordsBody.innerHTML = rows.map((session) => {
    const stats = session.stats || {};
    const mode = sessionMode(session);
    return `
      <tr>
        <td><strong>${escapeHtml(gameLabel(session.gameType))}</strong></td>
        <td><span class="mode-tag ${mode === "double" ? "double" : "single"}">${mode === "double" ? "雙人" : "單人"}</span></td>
        <td><strong>${formatAccuracy(stats.accuracy)}</strong></td>
        <td>${escapeHtml(stats.correctCount ?? "—")} / ${escapeHtml(stats.wrongCount ?? "—")}</td>
        <td>${formatDuration(stats.duration)}</td>
        <td>${isSecondHalf(session) ? "6（第 4～6 關）" : escapeHtml(stats.stage ?? "—")}</td>
        <td>${escapeHtml(formatUtcTimestamp(session.startTime) || "—")}</td>
      </tr>
    `;
  }).join("");
}

function sessionMode(session) {
  return String(session.mode || "single").toLowerCase();
}

function gameLabel(gameType) {
  const id = WebGameApi.mapGameId(gameType);
  const game = GAMES.find((item) => item.id === id);
  return game ? game.name : gameType;
}

function renderLevelDetail(detail, gameId) {
  const accuracy = formatAccuracy(detail.accuracy);
  const levels = Array.isArray(detail.levelAccuracy) ? detail.levelAccuracy : null;
  const reached = detail.reached;
  const rows = Array.from({ length: 6 }, (_, index) => {
    const level = index + 1;
    const value = levels && index < levels.length ? Number(levels[index]) : NaN;
    let text = "尚未遊玩";
    if (Number.isFinite(value)) text = formatAccuracy(value);
    else if (reached != null && level <= reached) text = "尚無各關紀錄";
    return `<li><span>第 ${level} 關</span><strong>${text}</strong></li>`;
  }).join("");
  const note = reached == null
    ? "這天沒有這一款的成績。"
    : levels && levels.length
      ? ""
      : "這筆是較早的成績，只有整場正確率。";
  return `
    <dl class="metric-list">${renderMetrics(detail, gameId)}</dl>
    <p class="level-accuracy">各關正確率</p>
    <ol class="level-list">${rows}</ol>
    ${note ? `<p class="level-note">${note}</p>` : ""}
  `;
}

function renderMetrics(detail, gameId) {
  const total = finiteOrNull(detail.questionCount);
  const error = WebGameCourseChart.errorRatio(detail);
  const rows = [
    ["遊玩時間", formatDuration(detail.duration)],
    ["平均反應時間", formatDuration(detail.avgReactionMs)],
    ["正確率", formatAccuracy(detail.accuracy)],
    ["錯誤率", formatAccuracy(error)],
  ];
  if (gameId !== "InstructionGame") {
    rows.push(["總題數", total == null ? "—" : String(total)]);
  }
  if (gameId === "DAT") {
    rows.push(["準心對準時長比", formatAccuracy(detail.aimRatio)]);
    rows.push(["專心時間", formatDuration(detail.focusMs)]);
  }
  return rows
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`)
    .join("");
}

function formatDuration(value) {
  return WebGameCourseChart.formatDuration(value);
}

function formatAccuracy(value) {
  return WebGameCourseChart.formatAccuracy(value);
}

/** 施測都在台灣，時間一律以台灣時間（UTC+8）顯示，不跟著裝置時區。 */
const TAIPEI_TIME = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/**
 * 後端時間字串是 UTC（"YYYY-MM-DD HH:MM:SS"，不帶時區），
 * 換成台灣時間後用同樣格式顯示。空值回空字串；看不懂的字串原樣顯示。
 */
function formatUtcTimestamp(value) {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(`${value.trim().replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return value;
  const part = Object.fromEntries(TAIPEI_TIME.formatToParts(date).map(({ type, value: text }) => [type, text]));
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}`;
}

function teacherToken() {
  return sessionStorage.getItem("token");
}

function teacherSchool() {
  return sessionStorage.getItem("teacher_school") || "";
}

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function fetchStudentReport(studentKey) {
  const token = teacherToken();
  const school = teacherSchool();
  if (!token || !studentKey || !school) return [];

  const res = await WebGameApi.authGet(
    `/students/${encodeURIComponent(studentKey)}/report?school=${encodeURIComponent(school)}`,
    token
  );
  if (!res.ok) throw new Error(`讀取成績失敗（HTTP ${res.status}）`);
  const body = await res.json();
  return Array.isArray(body.records) ? body.records : [];
}

/** 讀取登入老師的學生名單。讀取失敗回傳 null，和「沒有學生」分開。 */
async function fetchTeacherStudents() {
  const token = teacherToken();
  if (!token) return [];

  try {
    const res = await WebGameApi.authGet("/me/students", token);
    if (!res.ok) return null;
    const body = await res.json();
    return (body.students || []).map((student) => ({
      id: student.studentKey,
      name: student.studentKey,
      grade: student.grade || "未分年級",
      username: student.caseId,
      school: student.school,
      sessionCount: student.sessionCount || 0,
      lastPlayedAt: student.lastPlayedAt || "",
    }));
  } catch (_err) {
    return null;
  }
}

/** 名單讀不到時，在下拉選單與提示卡說明，不要看起來像是沒有學生。 */
function showStudentsError() {
  studentSearch.disabled = true;
  studentSelect.innerHTML = '<option value="">學生名單讀取失敗</option>';
  emptyHint.querySelector("h3").textContent = "學生名單讀取失敗";
  emptyHint.querySelector("p").textContent = "請檢查網路後重新整理頁面。";
  emptyHint.classList.add("is-error");
}

/**
 * 每個遊戲一張卡片。同一個課次分兩次玩完（stage 3 加只含第 4～6 關的 stage 6）時合併兩列；
 * 否則取關卡最高的那一列。
 */
function detailFromSessions(sessions, day) {
  const rowsByGame = {};
  sessions.forEach((session) => {
    if (Number(session.currentDay) !== Number(day)) return;
    const gameId = WebGameApi.mapGameId(session.gameType);
    if (!GAMES.some((game) => game.id === gameId)) return;
    (rowsByGame[gameId] = rowsByGame[gameId] || []).push(session);
  });
  const detail = {};
  Object.entries(rowsByGame).forEach(([gameId, rows]) => {
    const pair = halvesPair(gameId, rows);
    detail[gameId] = pair ? mergeHalves(gameId, pair.first, pair.second) : furthestRow(gameId, rows);
  });
  return detail;
}

/** 取關卡最高的那一列；同關卡時，完整的一列優先於後半，有各關正確率的優先於沒有的。 */
function furthestRow(gameId, rows) {
  let best = null;
  let bestIsHalf = false;
  rows.forEach((session) => {
    const next = rowDetail(gameId, session);
    const nextIsHalf = isSecondHalf(session);
    const further = !best || (next.reached || 0) > (best.reached || 0);
    const sameReach = best && (next.reached || 0) === (best.reached || 0);
    const fuller = sameReach && bestIsHalf && !nextIsHalf;
    const withLevels = sameReach && bestIsHalf === nextIsHalf && next.levelAccuracy && !best.levelAccuracy;
    if (further || fuller || withLevels) {
      best = next;
      bestIsHalf = nextIsHalf;
    }
  });
  // 配不到前半的後半列只有第 4～6 關的值：前面補 3 個 undefined 讓它對到第 4～6 關（不能用 null，Number(null) 是 0%）。
  if (best && bestIsHalf && Array.isArray(best.levelAccuracy)) {
    best.levelAccuracy = [undefined, undefined, undefined, ...best.levelAccuracy];
  }
  return best;
}

function rowDetail(gameId, session) {
  const stats = session.stats || {};
  const accuracy = Number(stats.accuracy);
  return {
    reached: levelsReached(gameId, Number(stats.stage)),
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
    levelAccuracy: parseLevelAccuracy(stats),
    duration: finiteOrNull(stats.duration),
    avgReactionMs: finiteOrNull(stats.avgReactionMs),
    questionCount: finiteOrNull(stats.questionCount),
    aimRatio: finiteOrNull(stats.aimRatio),
    focusMs: finiteOrNull(stats.focusMs),
    correctCount: finiteOrNull(stats.correctCount),
    wrongCount: finiteOrNull(stats.wrongCount),
  };
}

/**
 * 後半那一列：從第 4 關開始的一局，打完送 stage 6，各關正確率只有第 4～6 關這 3 個值。
 * 打完整局的 stage 6 一定有 6 個值，不會認錯。
 */
function isSecondHalf(session) {
  const stats = session.stats || {};
  const levels = parseLevelAccuracy(stats);
  return Number(stats.stage) === 6 && Boolean(levels) && levels.length === 3;
}

/**
 * 找同一個課次要合併的前後半。後半配同模式、開始時間比它早的最後一筆 stage 3；
 * 有多組時取後半較晚的那組。同一個課次有完整 6 關的一列時不合併，回 null。
 */
function halvesPair(gameId, rows) {
  if (rows.some((row) => levelsReached(gameId, Number(row.stats && row.stats.stage)) === 6 && !isSecondHalf(row))) {
    return null;
  }
  // 後端時間是固定寬度的 UTC 字串，直接比字串就是先後。
  const byTime = rows.slice().sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
  let pair = null;
  byTime.forEach((second) => {
    if (!isSecondHalf(second)) return;
    const firsts = byTime.filter((row) =>
      sessionMode(row) === sessionMode(second)
      && Number(row.stats && row.stats.stage) === 3
      && String(row.startTime) < String(second.startTime));
    if (firsts.length) pair = { first: firsts[firsts.length - 1], second };
  });
  return pair;
}

/** 合併前後半兩列：次數、時長相加，正確率與平均值按題數或時長重算，各關正確率前 3 接後 3。 */
function mergeHalves(gameId, firstRow, secondRow) {
  const first = rowDetail(gameId, firstRow);
  const second = rowDetail(gameId, secondRow);
  const sum = (key) => (first[key] == null && second[key] == null ? null : (first[key] || 0) + (second[key] || 0));
  // 指令出擊沒有 questionCount，題數改用答對加答錯。
  const questions = (part) => (part.questionCount != null ? part.questionCount : (part.correctCount || 0) + (part.wrongCount || 0));
  const weighted = (key, weight) => {
    const parts = [first, second].filter((part) => part[key] != null && weight(part) > 0);
    const total = parts.reduce((acc, part) => acc + weight(part), 0);
    return total > 0 ? parts.reduce((acc, part) => acc + part[key] * weight(part), 0) / total : null;
  };
  const totalQuestions = questions(first) + questions(second);
  const correct = sum("correctCount");
  // 前半沒有各關正確率時留 undefined（顯示「尚無各關紀錄」）；null 會被 Number() 當成 0%。
  const firstLevels = Array.from({ length: 3 }, (_, index) => (first.levelAccuracy || [])[index]);
  return {
    reached: 6,
    accuracy: totalQuestions > 0 && correct != null ? correct / totalQuestions : null,
    levelAccuracy: firstLevels.concat(second.levelAccuracy),
    duration: sum("duration"),
    avgReactionMs: weighted("avgReactionMs", questions),
    questionCount: sum("questionCount"),
    aimRatio: weighted("aimRatio", (part) => part.duration || 0),
    focusMs: sum("focusMs"),
    correctCount: correct,
    wrongCount: sum("wrongCount"),
  };
}

function parseLevelAccuracy(stats) {
  const value = stats && stats.levelAccuracy;
  if (Array.isArray(value)) {
    const numbers = value.map(Number).filter((number) => Number.isFinite(number));
    return numbers.length ? numbers : null;
  }
  if (typeof value === "string" && value.trim()) {
    const numbers = value.split(",").map(Number).filter((number) => Number.isFinite(number));
    return numbers.length ? numbers : null;
  }
  return null;
}

function levelsReached(gameId, stage) {
  if (!Number.isFinite(stage) || stage <= 0) return null;
  if (stage <= 6) return stage;
  const percent = WebGameApi.progressFromRecord(gameId, { stats: { stage } });
  return percent >= 100 ? 6 : 3;
}
