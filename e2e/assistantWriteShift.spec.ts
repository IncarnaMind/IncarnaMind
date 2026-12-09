import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * The assistant writes into the open Mind (#1325): the line at the Mind's top and the Question in
 * the assistant stay where they are as the write lands, and the Answer's card keeps its height as
 * its waiting row becomes the applied one. Relations, not pixels: the same box before and after.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

interface Frame {
  /** The height of the one line in the Mind's top band, "Writing…" or the applied change's line. */
  band: number | null;
  writing: boolean;
  line: boolean;
  /** The top of the Mind's first line of text. */
  first: number | null;
  /** The newest Question's top, and the Answer's card's top and height. */
  question: number | null;
  card: number | null;
  cardHeight: number | null;
  /** The card's own count of what waits is drawn. */
  counted: boolean;
  undo: boolean;
}

/** Every frame from now on: the Mind's band, its text, the Question and the Answer's card. */
const sampleFrames = (window: Page) =>
  window.evaluate(() => {
    const holder = globalThis as unknown as { frames: Frame[]; sampling: boolean };
    holder.frames = [];
    holder.sampling = true;
    const shown = (element: Element | null | undefined): element is Element =>
      element !== null &&
      element !== undefined &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible";
    const top = (element: Element | null | undefined) =>
      element ? Math.round(element.getBoundingClientRect().top) : null;
    const sample = () => {
      const editor = [...document.querySelectorAll('[data-testid="mind-editor"]')].find(
        (each) => each.getClientRects().length > 0,
      );
      const writing = editor?.querySelector('[data-testid="mind-writing"]') ?? null;
      const line = editor?.querySelector('[data-testid="applied-line"]') ?? null;
      const band = shown(writing) ? writing : shown(line) ? line : null;
      const first = [...(editor?.children ?? [])].find(
        (each) =>
          !each.matches('[data-testid="mind-writing"], [data-testid="applied-line"]') &&
          !each.className.includes("ProseMirror-widget"),
      );
      const questions = [...document.querySelectorAll('[data-testid="assistant-question"]')];
      const card = [...document.querySelectorAll('[data-testid="mind-changes"]')].find(shown);
      const undo = card?.querySelector('[data-testid="mind-changes-undo"]');
      holder.frames.push({
        band: band ? Math.round(band.getBoundingClientRect().height) : null,
        writing: shown(writing),
        line: shown(line),
        first: top(first),
        question: top(questions.at(-1)),
        card: top(card),
        cardHeight: card ? Math.round(card.getBoundingClientRect().height) : null,
        counted: shown(card?.querySelector('[data-testid="mind-changes-left"]')),
        undo: shown(undo),
      });
      if (holder.sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

const stopSampling = (window: Page) =>
  window.evaluate(() => {
    const holder = globalThis as unknown as { frames: Frame[]; sampling: boolean };
    holder.sampling = false;
    return holder.frames;
  });

const heightsOf = (frames: readonly Frame[], pick: (frame: Frame) => number | null) => [
  ...new Set(frames.map(pick).filter((each): each is number => each !== null)),
];

async function writeShift(
  language: "en" | "zh-CN",
  mindName: string,
  {
    width = 1440,
    question = true,
    finalWaiting = false,
  }: { width?: number; question?: boolean; finalWaiting?: boolean } = {},
) {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, width, 900);
  await dismissChatSetup(window);
  // biome-ignore lint/correctness/useHookAtTopLevel: an e2e helper whose name begins with "use", not a React hook.
  await useLocalChatModel(window);
  await setLanguage(window, language);
  await mindWrittenBefore(window, mindName, [
    { heading: "Summary" },
    { note: "The quarter was good. Sales rose and the margin held." },
  ]);
  await openFromAll(window, mindName, false);
  const editor = window.locator('[data-testid="mind-editor"]:visible');
  await expect(editor).toContainText("The quarter was good.");

  await sampleFrames(window);
  await askInAssistant(window, "Add a section on the risks");
  await expect(editor).toContainText("The supplier is late.");
  await expect(editor.getByTestId("applied-line")).toBeVisible();
  await expect(window.getByTestId("mind-changes-undo")).toBeVisible();
  // Two frames after the last of it is painted.
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const frames = await stopSampling(window);

  // Both lines of the band and both rows of the card were on screen, and the Question beside its Answer.
  expect(frames.some((frame) => frame.writing)).toBe(true);
  expect(frames.some((frame) => frame.line && !frame.writing)).toBe(true);
  expect(frames.some((frame) => frame.card !== null && !frame.undo)).toBe(true);
  expect(frames.some((frame) => frame.card !== null && frame.undo)).toBe(true);
  expect(frames.some((frame) => frame.card === null)).toBe(true);

  // The Mind's top line is one line high whether it says "Writing…" or shows the change, and the
  // text under it never moves.
  const writing = heightsOf(
    frames.filter((frame) => frame.writing),
    (frame) => frame.band,
  );
  const applied = heightsOf(
    frames.filter((frame) => frame.line && !frame.writing),
    (frame) => frame.band,
  );
  expect(writing).toHaveLength(1);
  expect(applied).toEqual(writing);
  expect(heightsOf(frames, (frame) => frame.first)).toHaveLength(1);

  // At 1,440 px the Question stays where it was while the Answer's card arrives. At 900 px the
  // assistant's pane scrolls as the Answer grows and the Question moves with the thread: that
  // relation belongs to the 1,440 px layout, so it is asked there; the card's is asked below.
  if (question) {
    const questions = frames.filter((frame) => frame.question !== null);
    expect(questions.some((frame) => frame.card === null)).toBe(true);
    expect(questions.some((frame) => frame.card !== null)).toBe(true);
    expect(heightsOf(questions, (frame) => frame.question)).toHaveLength(1);
  }

  // What the User asked for applies at once: while it comes in, the card never says it waits (#1358).
  expect(frames.some((frame) => frame.card !== null && !frame.undo && frame.counted)).toBe(false);

  // The card keeps its height as its waiting row becomes the applied one, so nothing under it
  // moves: its two rows share one cell and it is as tall as the taller. The waiting height is the
  // last frame before the apply: while the Answer streams, the paragraphs it says were changed grow
  // with the words arriving, and neither they nor the room they will need are known in advance;
  // the apply is what must not move the card.
  const waitingFrames = frames.filter((frame) => frame.card !== null && !frame.undo);
  const waiting = heightsOf(
    finalWaiting ? waitingFrames.slice(-1) : waitingFrames,
    (frame) => frame.cardHeight,
  );
  const done = heightsOf(
    frames.filter((frame) => frame.card !== null && frame.undo),
    (frame) => frame.cardHeight,
  );
  expect(waiting).toHaveLength(1);
  expect(done).toEqual(waiting);

  await app.close();
}

/**
 * A Note the assistant makes (#1358): the card says nothing waits while the write comes in, and is
 * as tall once it lands as just before.
 */
async function madeShift(language: "en" | "zh-CN", width: number) {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, width, 900);
  await dismissChatSetup(window);
  // biome-ignore lint/correctness/useHookAtTopLevel: an e2e helper whose name begins with "use", not a React hook.
  await useLocalChatModel(window);
  await setLanguage(window, language);

  await sampleFrames(window);
  await askInAssistant(window, language === "en" ? "write a summary page" : "写一个总结页面");
  await expect(window.getByTestId("mind-changes-undo")).toBeVisible();
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const frames = await stopSampling(window);

  const running = frames.filter((frame) => frame.card !== null && !frame.undo);
  expect(running.length).toBeGreaterThan(0);
  expect(running.some((frame) => frame.counted)).toBe(false);
  const done = heightsOf(
    frames.filter((frame) => frame.card !== null && frame.undo),
    (frame) => frame.cardHeight,
  );
  expect(done).toHaveLength(1);
  expect(heightsOf(running.slice(-1), (frame) => frame.cardHeight)).toEqual(done);
  await app.close();
}

const LONG_NAME = {
  en: "Q3 review for the northern coastal programme and its suppliers",
  "zh-CN": "北岸沿海项目及其供应商的第三季度审查报告与后续安排",
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`at 1440px in ${language}, the assistant's write leaves the Mind's top line and the Question where they were`, async () => {
    test.setTimeout(90_000);
    await writeShift(language, "Q3 review", { finalWaiting: true });
  });

  test(`at 1440px in ${language}, a long Note name leaves the changes card's height where it was`, async () => {
    test.setTimeout(90_000);
    await writeShift(language, LONG_NAME[language], { finalWaiting: true });
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`at 900px in ${language}, the changes card keeps its height as its waiting row becomes the applied one`, async () => {
    test.setTimeout(90_000);
    await writeShift(language, "Q3 review", {
      width: 900,
      question: false,
      finalWaiting: true,
    });
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 1440],
  ["en", 900],
] as const) {
  test(`at ${width}px in ${language}, the card of a Note the assistant makes keeps its height as the write lands`, async () => {
    test.setTimeout(90_000);
    await madeShift(language, width);
  });
}
