import type { Page } from "@playwright/test";

/**
 * Skips through the first run's setup (#3296) if the window opened on it, as a User pressing each
 * step's skip would, and returns once the app shows. A window on the app is left as it is. The
 * packaged app is a release build, so a fresh profile there always opens on the setup.
 */
export async function skipFirstRunSetup(window: Page): Promise<void> {
  const setup = window.getByTestId("first-run-setup");
  const app = window.getByTestId("plus-menu");
  await setup.or(app).first().waitFor({ timeout: 60_000 });
  if (!(await setup.isVisible())) return;
  for (;;) {
    const panel = setup.getByTestId("setup-panel");
    await panel.or(app).first().waitFor();
    if (await app.isVisible()) return;
    const step = await panel.getAttribute("data-step");
    const button =
      step === "meetings"
        ? setup.getByTestId("setup-skip").or(setup.getByTestId("setup-next")).first()
        : setup.getByTestId("setup-skip");
    await button.or(app).first().waitFor();
    if (await app.isVisible()) return;
    await button.click();
    if (step === "meetings") break;
    await setup
      .locator(`[data-testid="setup-panel"]:not([data-step="${step}"])`)
      .or(app)
      .first()
      .waitFor();
  }
  await app.waitFor({ timeout: 60_000 });
}

export async function chooseMeetings(window: Page) {
  const panel = window.getByTestId("setup-panel");
  await panel.locator('[data-testid="setup-work"][data-value="meetings"] input').check();
  const local = panel.getByTestId("setup-work-dont-send");
  await ((await local.isVisible()) ? local : panel.getByTestId("setup-next")).click();
}
