import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { part, unzip } from "../tests/helpers/docx";
import { openFromAll } from "./all";
import {
  createDataFolder,
  cutALineAtFoot,
  dismissChatSetup,
  exportFromMenu,
  footFadeOf,
  launchApp,
  mindWrittenBefore,
  openExportOptions,
  pointAndClick,
  removeDataFolder,
  savedLine,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/**
 * The shared `.scroll-fade` frame (`useScrollFade`, #2616, #2622) on the Export options sheet:
 * while content runs on below the foot, the last line and a half fade to the sheet so a cut line
 * fades out whole; at the frame's end, when everything fits, or over blank padding under the last
 * child, nothing fades; scrolling an item into view stops above the fade (`scroll-padding-bottom`);
 * and the fade's height follows `1.5lh`. Set INCARNAMIND_SCREENSHOTS to a folder to save stills.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let out: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(out);
});

const READING = "p, label";

for (const language of ["en", "zh-CN"] as const) {
  test(`the scrolling sheet fades the line its foot cuts, whole, and nothing at its end (${language}, 900 and 1,440 px)`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir);
    await useOutputLocation(window, out);
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await mindWrittenBefore(window, "Tides notes", [
        {
          question: "When do spring tides happen?",
          answer: "Spring tides happen at new moon and at full moon.",
        },
      ]);
      await openFromAll(window, "Tides notes", false);
      await openExportOptions(window);

      const dialog = window.getByTestId("export-dialog");
      await expect(dialog).toBeVisible();
      const body = dialog.getByTestId("export-options-body");
      await expect(body).toBeVisible();
      const format = dialog.getByTestId("export-format");
      const marked = async () => (await footFadeOf(body, READING)).marked;

      // A sheet that fits has nothing cut, so nothing fades.
      await format.selectOption("markdown");
      await expect
        .poll(() => body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
        .toBe(true);
      await expect.poll(marked).toBe(false);
      expect((await footFadeOf(body, READING)).fade).toBe(0);

      // Word options hold more rows; at a short viewport the body scrolls.
      await format.selectOption("docx");
      await expect(dialog.getByTestId("export-pending-note")).toBeVisible();

      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 560);
        const at = `${language}, ${width}px`;
        await expect
          .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight + 1), {
            message: `overflows, ${at}`,
          })
          .toBe(true);

        // At the end the last line is fully legible: no fade is drawn over it.
        await body.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect.poll(marked, { message: `at the end, ${at}` }).toBe(false);
        const end = await footFadeOf(body, READING);
        expect(end.fade, at).toBe(0);
        expect(end.cut, at).toBeNull();
        expect(end.last, at).toBeLessThanOrEqual(end.foot + 0.5);
        if (SCREENSHOTS) {
          await body.screenshot({
            path: join(SCREENSHOTS, `scroll-fade-${language}-${width}-end.png`),
          });
        }

        // Scrolled so the foot barely cuts a line, the whole line is in the fade.
        await body.evaluate((el) => {
          el.scrollTop = 0;
        });
        await cutALineAtFoot(body, READING);
        await expect.poll(marked, { message: `cut, ${at}` }).toBe(true);
        const cutting = await footFadeOf(body, READING);
        if (!cutting.cut) throw new Error(`The foot cut no line, ${at}.`);
        expect(cutting.position, at).toBe("sticky");
        expect(cutting.fadeBottom, at).toBeCloseTo(cutting.foot, 0);
        expect(cutting.fade, at).toBeGreaterThanOrEqual(1.5 * cutting.cut.lineHeight);
        expect(cutting.cut.top, at).toBeGreaterThanOrEqual(cutting.foot - cutting.fade - 0.5);
        // The fade takes no room: the sheet is as long with it as without.
        expect(cutting.scrollHeight, at).toBe(end.scrollHeight);
        if (SCREENSHOTS) {
          await body.screenshot({
            path: join(SCREENSHOTS, `scroll-fade-${language}-${width}-cut.png`),
          });
        }
      }

      // Scrolling a section into view stops above the fade, not under it (#2622).
      await setWindowSize(app, window, 1440, 560);
      await expect
        .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight + 1))
        .toBe(true);
      const sought = await body.evaluate((element) => {
        const list = element.lastElementChild;
        const sections = [...(list?.children ?? [])].filter(
          (child): child is HTMLElement => child instanceof HTMLElement,
        );
        const target = sections.at(-2) ?? sections.at(-1);
        if (!target) throw new Error("The sheet holds no option section.");
        const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
        element.scrollTop = 0;
        target.scrollIntoView({ block: "nearest" });
        return {
          bottom: target.getBoundingClientRect().bottom,
          foot: element.getBoundingClientRect().bottom,
          fade: 1.5 * lineHeight,
        };
      });
      expect(sought.fade, `sought, ${language}`).toBeGreaterThan(0);
      expect(sought.bottom, `sought, ${language}`).toBeLessThanOrEqual(
        sought.foot - sought.fade + 0.5,
      );

      // Blank padding below the last child's text is not content: with text ending just above the
      // foot, the frame draws no fade over the padding (#2622).
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 560);
        const room = await body.evaluate((element, pad) => {
          const list = element.lastElementChild;
          if (!(list instanceof HTMLElement)) throw new Error("The sheet holds no list.");
          const previous = list.style.paddingBottom;
          list.style.setProperty("padding-bottom", `${pad}px`, "important");
          const frame = Number.parseFloat(getComputedStyle(element).paddingBottom) || 0;
          element.scrollTop = element.scrollHeight - element.clientHeight - pad - frame + 6;
          element.dispatchEvent(new Event("scroll"));
          const edge = getComputedStyle(element, "::after");
          const foot = element.getBoundingClientRect().bottom;
          const bottom = list.getBoundingClientRect().bottom;
          const result = {
            textAboveFoot: foot - (bottom - pad),
            roomUnderText: bottom - foot,
            marked: element.hasAttribute("data-more-after"),
            fade: edge.display === "none" ? 0 : Number.parseFloat(edge.height),
          };
          list.style.paddingBottom = previous;
          return result;
        }, 200);
        const at = `${language}, ${width}px`;
        expect(room.textAboveFoot, at).toBeGreaterThanOrEqual(0);
        expect(room.textAboveFoot, at).toBeLessThanOrEqual(8);
        expect(room.roomUnderText, at).toBeGreaterThan(0);
        expect(room.marked, `blank room, ${at}`).toBe(false);
        expect(room.fade, at).toBe(0);
      }

      // Its height is the frame's line height, not a number: lines of 40px give a fade of 60px.
      const sized = await body.evaluate((el) => {
        el.style.lineHeight = "40px";
        const height = getComputedStyle(el, "::after").height;
        el.style.lineHeight = "";
        return height;
      });
      expect(sized).toBe("60px");

      // Include questions, off to begin with, puts the Question asked before into the file.
      await setWindowSize(app, window, 1440, 900);
      const questions = dialog.getByTestId("export-include-questions");
      await expect(questions).not.toBeChecked();
      await pointAndClick(window, questions);
      await expect(questions).toBeChecked();
      await pointAndClick(window, dialog.getByTestId("export-save"));
      await expect(dialog).toBeHidden();
      await exportFromMenu(window);
      await expect(window.getByTestId("export-done")).toContainText(
        savedLine("Tides notes.docx", out, language),
      );
      const file = unzip(await readFile(join(out, "Tides notes.docx")));
      expect(part(file, "word/document.xml")).toContain("When do spring tides happen?");
    } finally {
      await app.close();
    }
  });
}
