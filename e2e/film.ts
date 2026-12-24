import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";

const HIDDEN_PAGE = /\/(?:citedPage|print)\.html/;

/**
 * Films each window of the app into `dir`, until the returned function saves the films. Not the
 * hidden windows that draw a cited or a printed page, which Playwright's own `recordVideo` films
 * too: Chromium's graphics process then crashed in 10 of 30 runs on Linux and Windows, in none of
 * 30 without the recording, and its third crash ends the app (#1741).
 */
export async function filmWindows(
  app: ElectronApplication,
  dir: string,
): Promise<() => Promise<void>> {
  const filmed: Page[] = [];
  const film = async (page: Page) => {
    await page.waitForLoadState("domcontentloaded");
    if (HIDDEN_PAGE.test(page.url())) return;
    await page.screencast.start({ path: join(dir, `window-${filmed.push(page)}.webm`) });
  };
  const start = (page: Page) =>
    film(page).catch((error: unknown) => console.warn(`A window was not filmed: ${error}`));
  app.context().on("page", (page) => void start(page));
  await Promise.all(app.context().pages().map(start));
  return async () => {
    await Promise.all(filmed.map((page) => page.screencast.stop().catch(() => undefined)));
  };
}
