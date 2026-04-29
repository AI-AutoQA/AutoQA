/**
 * Observes a new browser page opened by the current action.
 *
 * Must be registered BEFORE the action that triggers window.open/target=_blank.
 * The click executor may close the popup after logging it; this observer only
 * records the URL and whether it matches the requested substring.
 *
 * @param {import('playwright').Page} page
 * @param {{ type?: string, urlContains?: string }} signal
 * @param {number} timeout
 * @returns {Promise<{ observed: boolean, actual?: string, urlContains?: string|null, passed?: boolean, reason?: string }>}
 */
export function observePopup(page, signal, timeout) {
  const urlContains = signal?.urlContains ?? null;

  return page.context()
    .waitForEvent('page', { timeout })
    .then(async popup => {
      await popup.waitForLoadState('domcontentloaded', { timeout: Math.min(timeout, 3000) }).catch(() => {});
      const actual = popup.url();
      const matched = !urlContains || actual.includes(urlContains);

      return {
        observed: true,
        actual,
        urlContains,
        passed: matched,
        reason: matched ? undefined : `새 탭 URL이 "${urlContains}"를 포함하지 않음`,
      };
    })
    .catch(() => ({ observed: false, urlContains, reason: '새 탭/팝업이 열리지 않음 (제한 시간 내)' }));
}