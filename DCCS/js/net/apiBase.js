// 後端位址由 shared/api-base.js 決定。

/**
 * 成績 POST 位址：window.resolveApiBase() + '/sessions'。
 * @returns {string}
 */
export function resolveSubmitUrl() {
  return `${window.resolveApiBase()}/sessions`;
}
