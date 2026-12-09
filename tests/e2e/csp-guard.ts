/**
 * Records Content Security Policy violations in an e2e page: `securitypolicyviolation`
 * events in the document (installed before any app script runs) and every console
 * message, from the page or its workers, that mentions the Content Security Policy.
 * Await `watchCsp(page)` before `page.goto`; the returned function lists the violations.
 */
import type { Page } from '@playwright/test';

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

export async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  const fromConsole: string[] = [];
  page.on('console', (message) => {
    if (/Content[- ]Security[- ]Policy/i.test(message.text())) fromConsole.push(message.text());
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(
        `${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'}`,
      );
    });
  });
  return async () => {
    const fromEvents = page.isClosed()
      ? []
      : await page.evaluate(() => window.__cspViolations ?? []).catch(() => []);
    return [...fromConsole, ...fromEvents];
  };
}
