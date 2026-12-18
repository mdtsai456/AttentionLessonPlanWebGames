// 教師端療程趨勢：一次一款遊戲、一項數據。
// formatAccuracy / formatDuration 與遊戲卡共用，圖上的數字才跟卡片一致。
(function (global) {
  const CHART = { w: 800, h: 250, m: { l: 68, r: 28, t: 16, b: 30 } };

  const COLORS = {
    DCCS: "#2563eb",
    DAT: "#16a34a",
    EFT: "#d97706",
    TGame: "#7c3aed",
    InstructionGame: "#e11d48",
  };

  const METRICS = [
    { id: "duration", name: "遊玩時間", unit: "seconds", available: () => true },
    { id: "reaction", name: "平均反應時間", unit: "seconds", available: () => true },
    { id: "accuracy", name: "正確率", unit: "percent", available: () => true },
    { id: "error", name: "錯誤率", unit: "percent", available: () => true },
    { id: "count", name: "總題數", unit: "count", available: (gameId) => gameId !== "InstructionGame" },
    { id: "aim", name: "準心對準時長比", unit: "percent", available: (gameId) => gameId === "DAT" },
    { id: "focus", name: "專心時間", unit: "seconds", available: (gameId) => gameId === "DAT" },
  ];

  function metricsFor(gameId) {
    return METRICS.filter((metric) => metric.available(gameId));
  }

  function finiteOrNull(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function formatAccuracy(value) {
    // Number(null) 是 0，要先排除 null，才不會把沒有紀錄顯示成 0%。
    if (value == null) return "—";
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    const percent = number <= 1 ? Math.round(number * 100) : Math.round(number);
    return `${percent}%`;
  }

  function formatDuration(value) {
    // Number(null) 是 0，要先排除 null，才不會把沒有紀錄顯示成 0.0 秒。
    if (value == null) return "—";
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return `${(number / 1000).toFixed(1)} 秒`;
  }

  /** 錯誤率：有總題數就用總題數當分母，否則用答對加答錯。算不出來是 null。 */
  function errorRatio(detail) {
    if (!detail) return null;
    const total = finiteOrNull(detail.questionCount);
    const wrong = finiteOrNull(detail.wrongCount);
    const correct = finiteOrNull(detail.correctCount);
    const denom = total != null && total > 0
      ? total
      : (correct != null && wrong != null ? correct + wrong : NaN);
    if (wrong == null || !Number.isFinite(denom) || denom <= 0) return null;
    return wrong / denom;
  }

  function pointFromText(text) {
    if (text === "—") return null;
    const value = Number(String(text).replace(/[^\d.-]/g, ""));
    return Number.isFinite(value) ? { value, text } : null;
  }

  /** 圖上的一點。value 是縱軸用的數字，text 與遊戲卡同一行字。沒有這項資料回 null。 */
  function metricPoint(detail, metricId) {
    if (!detail) return null;
    switch (metricId) {
      case "duration": return pointFromText(formatDuration(detail.duration));
      case "reaction": return pointFromText(formatDuration(detail.avgReactionMs));
      case "accuracy": return pointFromText(formatAccuracy(detail.accuracy));
      case "error": return pointFromText(formatAccuracy(errorRatio(detail)));
      case "count": {
        const total = finiteOrNull(detail.questionCount);
        return total == null ? null : { value: total, text: String(total) };
      }
      case "aim": return pointFromText(formatAccuracy(detail.aimRatio));
      case "focus": return pointFromText(formatDuration(detail.focusMs));
      default: {
        const unknown = metricId;
        throw new Error(`未知的療程數據：${unknown}`);
      }
    }
  }

  function niceCeil(max) {
    if (!(max > 0)) return 1;
    const exp = 10 ** Math.floor(Math.log10(max));
    const frac = max / exp;
    const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
    return nice * exp;
  }

  /** 百分比固定 0–100。時間與題數依資料最大值伸縮，沒有資料時給一個空的刻度。 */
  function axisScale(values, unit) {
    if (unit === "percent") return { top: 100, ticks: [0, 50, 100] };
    const nums = values.filter((value) => value != null);
    const max = nums.length ? Math.max(...nums) : 0;
    const top = unit === "count" ? Math.max(10, Math.ceil(max / 10) * 10) : niceCeil(max);
    return { top, ticks: [0, top / 2, top] };
  }

  function formatTick(value, unit) {
    if (unit === "percent") return `${Math.round(value)}%`;
    if (unit === "count") return `${Math.round(value)} 題`;
    const text = value < 10 ? value.toFixed(1) : String(Math.round(value));
    return `${text} 秒`;
  }

  /** 連續有資料的日子合成一段。空天會把線拆開，段與段之間用虛線接。 */
  function trendSegments(values) {
    const parts = [];
    let current = [];
    values.forEach((value, index) => {
      if (value == null) {
        if (current.length) parts.push(current);
        current = [];
      } else {
        current.push({ day: index + 1, value });
      }
    });
    if (current.length) parts.push(current);
    return parts;
  }

  /** 色塊的淺色：遊戲色往白色混。虛線和色塊用同一色。 */
  function pale(hex) {
    const value = Number.parseInt(hex.slice(1), 16);
    const mix = (channel) => Math.round(channel + (255 - channel) * 0.72);
    const red = mix((value >> 16) & 255);
    const green = mix((value >> 8) & 255);
    const blue = mix(value & 255);
    return `rgb(${red}, ${green}, ${blue})`;
  }

  function dayIndex(x, y) {
    const { w, h, m } = CHART;
    if (y < m.t - 8 || y > h - m.b + 8) return null;
    const innerW = w - m.l - m.r;
    const index = Math.round(((x - m.l) / innerW) * 23);
    if (index < 0 || index > 23) return null;
    return index + 1;
  }

  function dayAt(svg, event) {
    const matrix = svg.getScreenCTM();
    if (!matrix || typeof svg.createSVGPoint !== "function") return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const cursor = point.matrixTransform(matrix.inverse());
    return dayIndex(cursor.x, cursor.y);
  }

  function el(name, attrs) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, String(value)));
    return node;
  }

  function draw(svg, { values, color, unit, activeDay }) {
    const { w, h, m } = CHART;
    const innerW = w - m.l - m.r;
    const innerH = h - m.t - m.b;
    const axis = axisScale(values, unit);
    const xOf = (day) => m.l + ((day - 1) / 23) * innerW;
    const yOf = (value) => m.t + ((axis.top - value) / axis.top) * innerH;
    const light = pale(color);
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.dataset.plotLeft = String(m.l);
    svg.dataset.plotRight = String(m.r);
    svg.dataset.plotWidth = String(w);
    svg.replaceChildren();

    axis.ticks.forEach((tick) => {
      const y = yOf(tick);
      svg.append(el("line", { x1: m.l, x2: w - m.r, y1: y, y2: y, stroke: "#e2e8f0", "stroke-width": 1 }));
      const label = el("text", { x: m.l - 8, y: y + 4, "text-anchor": "end", fill: "#64748b", "font-size": 12 });
      label.textContent = formatTick(tick, unit);
      svg.append(label);
    });
    [1, 6, 12, 18, 24].forEach((day) => {
      const label = el("text", { x: xOf(day), y: h - 8, "text-anchor": "middle", fill: "#64748b", "font-size": 12 });
      label.textContent = `${day}天`;
      svg.append(label);
    });
    if (activeDay) {
      const colW = innerW / 23;
      svg.append(el("rect", {
        x: xOf(activeDay) - colW / 2,
        y: m.t,
        width: colW,
        height: innerH,
        fill: color,
        opacity: 0.08,
      }));
    }
    const parts = trendSegments(values);
    for (let index = 0; index < parts.length - 1; index += 1) {
      const from = parts[index][parts[index].length - 1];
      const to = parts[index + 1][0];
      svg.append(el("line", {
        x1: xOf(from.day),
        y1: yOf(from.value),
        x2: xOf(to.day),
        y2: yOf(to.value),
        stroke: light,
        "stroke-width": 2.6,
        "stroke-dasharray": "6 5",
        "stroke-linecap": "round",
      }));
    }
    parts.forEach((part) => {
      if (part.length > 1) {
        const points = part.map((point) => `${xOf(point.day)},${yOf(point.value)}`).join(" ");
        const start = part[0];
        const end = part[part.length - 1];
        svg.append(el("polygon", {
          points: `${points} ${xOf(end.day)},${yOf(0)} ${xOf(start.day)},${yOf(0)}`,
          fill: light,
        }));
        svg.append(el("polyline", {
          points,
          fill: "none",
          stroke: color,
          "stroke-width": 2.6,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }));
      }
      part.forEach((point) => {
        const marked = point.day === activeDay;
        svg.append(el("circle", {
          cx: xOf(point.day),
          cy: yOf(point.value),
          r: marked ? 4.6 : 3.2,
          fill: color,
          stroke: "#fff",
          "stroke-width": marked ? 1.5 : 0,
        }));
      });
    });
  }

  global.WebGameCourseChart = {
    CHART,
    COLORS,
    METRICS,
    metricsFor,
    formatAccuracy,
    formatDuration,
    errorRatio,
    metricPoint,
    axisScale,
    formatTick,
    trendSegments,
    pale,
    dayIndex,
    dayAt,
    draw,
  };
})(window);
