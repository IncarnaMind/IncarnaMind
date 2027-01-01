import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { lockedPdf } from "../tests/helpers/lockedPdf";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  useOutputLocation as chooseOutputLocation,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  interceptOpenDialog,
  interceptOpenPath,
  launchApp,
  nameMind,
  newMind,
  openExample,
  pathsOpened,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const SUPPORTED = "Spring tides happen at new moon and at full moon.";
const TIDES = buildPdf([{ lines: ["Tides", SUPPORTED] }]);
let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});
const goHome = (window: Page) => window.getByTestId("sidebar-home").click();
const row = (window: Page) => window.getByTestId("home-next-step");
async function setTheme(window: Page, appearance: "light" | "dark") {
  await (await coreOf(window)).evaluate(
    (core, mode) => core.updateSettings({ device: { appearance: mode } }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            void Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() =>
              resolve(),
            );
          }),
        ),
      ),
  );
}
async function picture(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await setTheme(window, "light");
  await window.screenshot({ path: join(folder, `${name}-light.png`) });
  await setTheme(window, "dark");
  await window.screenshot({ path: join(folder, `${name}-dark.png`) });
  await setTheme(window, "light");
}
async function shown(window: Page, kind: string) {
  const next = row(window);
  await expect(next).toHaveAttribute("data-step", kind);
  const peer = window.getByTestId("home-link-folder");
  await expect(peer).toBeVisible();
  const shape = await next.evaluate((button) => {
    const peerEl = document.querySelector<HTMLElement>('[data-testid="home-link-folder"]');
    const parent = button.parentElement;
    const truncated =
      button.querySelector<HTMLElement>('[data-testid="home-next-step-name"]') ??
      (button.firstElementChild as HTMLElement | null);
    const bounds = button.getBoundingClientRect();
    const peerBounds = peerEl?.getBoundingClientRect();
    const parentBounds = parent?.getBoundingClientRect();
    const style = getComputedStyle(button);
    const peerStyle = peerEl ? getComputedStyle(peerEl) : null;
    const spanStyle = truncated ? getComputedStyle(truncated) : null;
    return {
      width: bounds.width,
      sameHeight: peerBounds !== undefined && Math.abs(bounds.height - peerBounds.height) <= 1,
      outlined: Number.parseFloat(style.borderTopWidth) >= 1,
      sameBorder: peerStyle !== null && style.borderTopColor === peerStyle.borderTopColor,
      sameBg: peerStyle !== null && style.backgroundColor === peerStyle.backgroundColor,
      fitsColumn: parentBounds !== undefined && bounds.right <= parentBounds.right + 1,
      truncatesAtEnd: spanStyle?.textOverflow === "ellipsis" && spanStyle?.overflowX === "hidden",
      fullTitle: button.getAttribute("title") === button.textContent,
    };
  });
  expect(shape).toEqual({
    width: expect.any(Number),
    sameHeight: true,
    outlined: true,
    sameBorder: true,
    sameBg: true,
    fitsColumn: true,
    truncatesAtEnd: true,
    fullTitle: true,
  });
  expect(shape.width).toBeGreaterThan(80);
  return next;
}
async function keyboard(next: Locator) {
  await next.focus();
  await next.press("Enter");
}
async function palette(window: Page, next: Locator) {
  const label = await next.getAttribute("aria-label");
  if (!label) throw new Error("The next step has no command label.");
  await runCommand(window, "home.nextStep", label);
}
const milestone = async (window: Page) =>
  (await coreOf(window)).evaluate(
    async (core) => (await core.getSettings()).device.gettingStarted.exported,
  );

for (const language of ["en", "zh-CN"] as const)
  for (const width of [900, 1600]) {
    test(`Home performs the first path, then keeps only own-note check states (${language}, ${width}px)`, async () => {
      test.setTimeout(150_000);
      const t = (key: Parameters<typeof translate>[1], values?: Parameters<typeof translate>[2]) =>
        translate(language, key, values);
      const shim = await installOwnAiDriverShim(binDir);
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        entries: [{ text: "Your Documents answer this: spring tides occur at new and full moon." }],
        reply: "Wrote the answer into the Note.",
      });
      await writeOwnAiCheckConfig(scenarioDir, {
        mode: "normal",
        truth: [
          {
            match: "Spring tides happen at new moon",
            verdict: "supported",
            sourceQuote: SUPPORTED,
          },
          {
            match: "every 6 months",
            verdict: "not found",
            explanation: "The tide document does not mention a 6-month schedule.",
          },
          {
            match: "every Tuesday",
            verdict: "not found",
            explanation: "The tide document does not mention Tuesdays.",
          },
        ],
      });
      const running = await launchApp(dataDir, {
        examples: true,
        ownAi: shim,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      });
      await acceptPlainTextKeys(running.window);
      await openExample(running.window);
      let { app, window } = running;
      try {
        await setWindowSize(app, window, width, 800);
        await dismissChatSetup(window);
        await setLanguage(window, language);
        await connectOwnAiStandIn(window);
        await assertNoBuiltInChatModel(window);
        await chooseOutputLocation(window, sources);
        await goHome(window);
        await picture(window, `home-next-initial-${language}-${width}`);
        // Adding files is Home's own button under its input, not a next step (#3791).
        const addFiles = window.getByTestId("home-add-files");
        await expect(addFiles).toHaveText(t("startGuide.documents.addFiles"));
        await expect(row(window)).toHaveCount(0);
        // The example read to the end adds no next step: only the User's own work does.
        const core = await coreOf(window);
        await expect
          .poll(() =>
            core.evaluate(async (each) =>
              (await each.listDocuments()).every((document) => document.status === "ready"),
            ),
          )
          .toBe(true);
        await expect(row(window)).toHaveCount(0);
        await window.getByTestId("mind-tab").first().click();
        await exportFromMenu(window, "markdown");
        await expect(window.getByTestId("export-done")).toBeVisible();
        expect(await milestone(window)).toBe(false);
        await goHome(window);

        const path = join(sources, "Tides.pdf");
        await writeFile(path, TIDES);
        await interceptOpenDialog(app, path);
        await keyboard(addFiles);
        await expect
          .poll(async () =>
            (await coreOf(window)).evaluate(async (core) =>
              (await core.listDocuments()).some(
                (document) => document.name === "Tides" && document.status === "ready",
              ),
            ),
          )
          .toBe(true);
        // With the User's own AI connected, Home asks directly from its own input (no ask next-step row).
        await expect(row(window)).toHaveCount(0);
        const homeInput = window.getByTestId("home-ask-input");
        await expect(homeInput).toBeVisible();
        const before = await (await coreOf(window)).evaluate(
          async (core) => (await core.listMinds()).length,
        );
        await homeInput.fill("How do tides work?");
        await homeInput.press("Enter");
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText(/answer this/i, {
          timeout: 30_000,
        });
        await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
        await expect
          .poll(async () =>
            (await coreOf(window)).evaluate(async (core) => (await core.listMinds()).length),
          )
          .toBe(before + 1);

        await newMind(window);
        const title =
          language === "en"
            ? "Tides for the quarterly harbour review and planning meeting"
            : "季度港口审阅与规划会议的潮汐笔记".repeat(5);
        await nameMind(window, title);
        await window.keyboard.type(SUPPORTED);
        await goHome(window);
        const check = await shown(window, "check");
        await expect(check).toHaveText(t("home.next.check", { mind: title }));
        await expect(check).toHaveAttribute("aria-label", t("home.next.check", { mind: title }));
        await expect(check).toHaveAttribute("title", t("home.next.check", { mind: title }));
        // The English title fits in the button without truncation; the 5x Chinese title clips only the name at its end.
        const overflows = await check.evaluate((button) => {
          const span = button.querySelector<HTMLElement>('[data-testid="home-next-step-name"]');
          return span !== null && span.scrollWidth > span.clientWidth;
        });
        expect(overflows).toBe(language === "zh-CN");
        await picture(window, `home-next-check-${language}-${width}`);
        await check.click();
        await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
          timeout: 30_000,
        });
        await window.keyboard.press("Escape");
        await goHome(window);
        const exporting = await shown(window, "export");
        await expect(exporting).toHaveText(t("home.next.export", { mind: title }));
        await picture(window, `home-next-export-${language}-${width}`);
        await keyboard(exporting);
        await expect(window.getByTestId("export-done")).toBeVisible();
        await expect.poll(() => milestone(window)).toBe(true);
        await interceptOpenPath(app);
        await goHome(window);
        const sent = await shown(window, "exported");
        await expect(sent).toHaveText(t("home.next.exported"));
        await picture(window, `home-next-exported-${language}-${width}`);
        await palette(window, sent);
        await expect.poll(() => pathsOpened(app)).toHaveLength(1);
        await expect(row(window)).toHaveCount(0);
        await app.close();

        ({ app, window } = await launchApp(dataDir, {
          examples: true,
          ownAi: shim,
          extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
        }));
        await setWindowSize(app, window, width, 800);
        await assertNoBuiltInChatModel(window);
        await expect(window.getByTestId("home")).toBeVisible();
        await expect.poll(() => milestone(window)).toBe(true);
        await expect(row(window)).toHaveCount(0);
        await window.getByTestId("mind-tab").filter({ hasText: title }).click();
        const editor = frontMind(window).getByTestId("mind-editor");
        const beforeTyping = await editor.innerText();
        await editor.click();
        await window.keyboard.press("ControlOrMeta+End");
        await window.keyboard.insertText(" The harbour publishes tide times every 6 months.");
        await window.keyboard.press("ControlOrMeta+z");
        await expect(editor).toHaveText(beforeTyping);
        await goHome(window);
        await expect(row(window)).toHaveCount(0);
        await window.getByTestId("mind-tab").filter({ hasText: title }).click();
        await editor.click();
        await window.keyboard.press("ControlOrMeta+End");
        await window.keyboard.type(" The harbour publishes tide times every 6 months.");
        await goHome(window);
        await palette(window, await shown(window, "check"));
        await expect(
          window.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
        ).toHaveCount(1, { timeout: 30_000 });
        await window.keyboard.press("Escape");
        await goHome(window);
        const lookOne = await shown(window, "look");
        await expect(lookOne).toHaveText(t("home.next.look.one", { mind: title }));
        await picture(window, `home-next-look-one-${language}-${width}`);
        await keyboard(lookOne);
        await expect(window.getByTestId("health-look")).toBeVisible();

        // A second unsupported sentence shows the plural wording.
        await window.keyboard.press("Escape");
        await editor.click();
        await window.keyboard.press("ControlOrMeta+End");
        await window.keyboard.type(" Ferries run every Tuesday at midnight.");
        await runCommand(window, "mind.check", t("mindCheck.command"));
        await expect(
          window.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
        ).toHaveCount(2, { timeout: 30_000 });
        await window.keyboard.press("Escape");
        await goHome(window);
        const lookMany = await shown(window, "look");
        await expect(lookMany).toHaveText(t("home.next.look", { mind: title, count: "2" }));
        await picture(window, `home-next-look-${language}-${width}`);
        await setTheme(window, "dark");
        await shown(window, "look");
        await setTheme(window, "light");
        await keyboard(lookMany);
        await expect(window.getByTestId("health-look")).toBeVisible();

        // Files its check didn't read: a narrowed Folder check with an unreadable file keeps the
        // step amber with the unread-file wording (#2163).
        const folderTides = join(sources, "HarbourTides.pdf");
        const lockedPath = join(sources, "Locked.pdf");
        await writeFile(folderTides, TIDES);
        await writeFile(lockedPath, lockedPdf(["Harbour fees rise in May."], "harbour"));
        const unreadTitle = language === "en" ? "Harbour review" : "港口审阅";
        const groupId = await (await coreOf(window)).evaluate(
          async (bridge, input) => {
            const group = await bridge.createLibraryGroup({
              name: "Harbour",
              description: "Tide notes",
            });
            await bridge.addDocuments([input.tides, input.locked], { groupId: group.id });
            return group.id;
          },
          { tides: folderTides, locked: lockedPath },
        );
        await expect
          .poll(async () =>
            (await coreOf(window)).evaluate(async (bridge) => {
              const docs = await bridge.listDocuments();
              return (
                docs.some((doc) => doc.name === "HarbourTides" && doc.status === "ready") &&
                docs.some((doc) => doc.name === "Locked" && doc.status === "failed")
              );
            }),
          )
          .toBe(true);
        await writeNote(window, unreadTitle, [{ text: SUPPORTED }], { folderId: groupId });
        await goHome(window);
        await (await shown(window, "check")).click();
        await expect(frontMind(window).getByTestId("claim-mark")).toHaveAttribute(
          "data-check",
          "supported",
          { timeout: 30_000 },
        );
        await window.keyboard.press("Escape");
        await goHome(window);
        const unreadStep = await shown(window, "look");
        await expect(unreadStep).toHaveText(
          t("home.next.unread", {
            mind: unreadTitle,
            files: t("unread.count.one", { count: "1" }),
          }),
        );
        await picture(window, `home-next-unread-${language}-${width}`);
      } finally {
        await app.close();
      }
    });
  }
