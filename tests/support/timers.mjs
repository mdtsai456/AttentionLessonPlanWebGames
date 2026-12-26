/** 假的 WebGameTimers（正式的在 shared/require-student.js）：用測試給的計時器，within 的行為相同。 */
export function webGameTimers({ setTimeout = globalThis.setTimeout, clearTimeout = globalThis.clearTimeout } = {}) {
  return {
    setTimeout,
    clearTimeout,
    within(promise, ms, fallback = null) {
      let timer;
      const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
      return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
    },
  };
}
