import type { Page } from 'playwright-core';

import type { BrowserReadPort } from './browser-handoff.js';

/**
 * Runner-only reader for a site recipe. The caller owns isolation and network
 * policy and must supply a fresh, single-tab, disposable browser context.
 * Neither the locator nor the tab can be chosen by page content or the model.
 */
export function createSummaryReader(page: Page): BrowserReadPort {
  const context = page.context();
  let pinned: string | undefined;
  const invalidate = () => {
    pinned = undefined;
  };
  const onTarget = (target: string) =>
    !page.isClosed() && page.url() === target && context.pages().length === 1;
  return {
    pin(target) {
      if (!onTarget(target)) return false;
      pinned = target;
      // Reject even a reload back to the same URL after the user hands off.
      page.on('framenavigated', invalidate);
      context.on('page', invalidate);
      return true;
    },
    close() {
      invalidate();
      page.off('framenavigated', invalidate);
      context.off('page', invalidate);
      return context.close();
    },
    async readSummary(target, field, signal) {
      const valid = () =>
        pinned === target && !signal.aborted && onTarget(target);
      if (!valid()) return null;
      const summary = page.getByTestId(field);
      if (!(await summary.isVisible()) || !valid()) return null;
      const text = await summary.innerText({ timeout: 1500 });
      return valid() ? { url: target, text } : null;
    },
  };
}
