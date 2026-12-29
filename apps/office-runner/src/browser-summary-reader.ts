import type { Page } from 'playwright-core';

import type { BrowserReadPort } from './browser-handoff.js';

/**
 * Runner-only reader for a site recipe. The caller owns isolation and network
 * policy and must supply a fresh, single-tab, disposable browser context.
 * Neither the locator nor the tab can be chosen by page content or the model.
 */
export function createSummaryReader(page: Page): BrowserReadPort {
  const context = page.context();
  return {
    close: () => context.close(),
    async readSummary(target, field, signal) {
      let changed = false;
      const invalidate = () => {
        changed = true;
      };
      const valid = () =>
        !changed &&
        !signal.aborted &&
        page.url() === target &&
        context.pages().length === 1 &&
        !page.isClosed();
      page.on('framenavigated', invalidate);
      context.on('page', invalidate);
      try {
        if (!valid()) return null;
        const summary = page.getByTestId(field);
        if (!(await summary.isVisible()) || !valid()) return null;
        const text = await summary.innerText({ timeout: 1500 });
        return valid() ? { url: target, text } : null;
      } finally {
        page.off('framenavigated', invalidate);
        context.off('page', invalidate);
      }
    },
  };
}
