import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Item 5: Accepting a suggested change updates the CheckButton count in the same step as the
 * margin mark (no 300ms idle debounce), measured on both a short Note and a 200-sentence Note
 * across EN and ZH-CN.
 */

const SOURCE =
  "# Harbour facts\n\nThe ferry carried 214,000 passengers in 2025.\n\nMost freight vans use the south ramp.\n";

function buildDraft(extraCount: number): Buffer {
  const parts = [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph("The ferry carried 412,000 passengers in 2025."),
    paragraph("Every freight van uses the north ramp."),
  ];
  for (let i = 1; i <= extraCount; i += 1) {
    parts.push(paragraph(`Routine harbour inspection entry ${i} recorded normal conditions.`));
  }
  return wordFile({ body: parts.join("") });
}

async function measureAcceptToNewCount(window: Page): Promise<{
  markMs: number;
  countMs: number;
  beforeText: string;
  afterText: string;
}> {
  return window.evaluate(
    () =>
      new Promise<{ markMs: number; countMs: number; beforeText: string; afterText: string }>(
        (resolve, reject) => {
          const check = document.querySelector<HTMLElement>(
            '[data-testid="note-controls"] [data-testid="note-check"]',
          );
          const accept = document.querySelector<HTMLElement>('[data-testid="claim-accept-change"]');
          if (!check || !accept) {
            reject(new Error("Missing note-check or claim-accept-change"));
            return;
          }
          const beforeText = check.textContent ?? "";
          const beforeContradicted = document.querySelectorAll(
            '[data-testid="claim-mark"][data-check="contradicted"]',
          ).length;
          let markMs: number | null = null;
          let countMs: number | null = null;
          const started = performance.now();
          const finish = () => {
            if (markMs !== null && countMs !== null) {
              observer.disconnect();
              clearTimeout(deadline);
              resolve({
                markMs: Math.round(markMs * 10) / 10,
                countMs: Math.round(countMs * 10) / 10,
                beforeText,
                afterText: check.textContent ?? "",
              });
            }
          };
          const observer = new MutationObserver(() => {
            const elapsed = performance.now() - started;
            if (
              markMs === null &&
              document.querySelectorAll('[data-testid="claim-mark"][data-check="contradicted"]')
                .length < beforeContradicted
            ) {
              markMs = elapsed;
            }
            if (countMs === null && (check.textContent ?? "") !== beforeText) {
              countMs = elapsed;
            }
            finish();
          });
          observer.observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["data-check", "data-state"],
          });
          const deadline = setTimeout(() => {
            observer.disconnect();
            reject(
              new Error(
                `Timed out waiting for mark/count update (markMs=${markMs}, countMs=${countMs}, text=${check.textContent})`,
              ),
            );
          }, 5_000);
          accept.click();
        },
      ),
  );
}

let dataDir: string;
let sources: string;
let bin: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, scenario]) await removeDataFolder(folder);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`CheckButton count updates with the mark on Accept in a short Note and a 200-sentence Note (${language})`, async () => {
    test.setTimeout(240_000);
    await writeFile(join(sources, "Harbour facts.md"), SOURCE);
    await writeFile(join(sources, "Short report.docx"), buildDraft(2));
    await writeFile(join(sources, "Long report.docx"), buildDraft(198));
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "412,000",
          verdict: "contradicted",
          sourceQuote: "214,000 passengers",
          change: { replace: "412,000", with: "214,000" },
        },
        {
          match: "freight van",
          verdict: "contradicted",
          sourceQuote: "Most freight vans use the south ramp",
          change: { replace: "north ramp", with: "south ramp" },
        },
        { match: "", verdict: "nothing to check" },
      ],
    });

    const shim = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(sources, "Harbour facts.md"),
        join(sources, "Short report.docx"),
        join(sources, "Long report.docx"),
      ]);

      for (const [label, name] of [
        ["short", "Short report"],
        ["200-sentence", "Long report"],
      ] as const) {
        await openDocumentFromAll(window, name);
        const fileBtn = window.getByTestId("file-check").getByTestId("note-check");
        await pointAndClick(window, fileBtn);
        await expect(fileBtn).toHaveAttribute("data-state", "look", { timeout: 60_000 });
        await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));

        const note = frontMind(window);
        const marks = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
        await expect(marks).toHaveCount(2, { timeout: 30_000 });
        await expect(noteCheck(window)).toContainText("2");

        // Open by clicking the mark directly (not from the check card walk).
        await pointAndClick(window, marks.first());
        await expect(
          window.getByTestId("claim-card").getByTestId("claim-accept-change"),
        ).toBeVisible();

        const timing = await measureAcceptToNewCount(window);
        console.log(
          `[accept-count-timing] ${process.platform} ${language} ${label}: mark=${timing.markMs}ms count=${timing.countMs}ms ("${timing.beforeText}" -> "${timing.afterText}")`,
        );
        expect(timing.beforeText).toContain("2");
        expect(timing.afterText).toContain("1");
        // Must update in the same step as the mark, well below the 300ms typing debounce.
        expect(timing.countMs, `${label} countMs`).toBeLessThan(200);
        expect(Math.abs(timing.countMs - timing.markMs), `${label} lag behind mark`).toBeLessThan(
          80,
        );
      }
    } finally {
      await app.close();
    }
  });
}
