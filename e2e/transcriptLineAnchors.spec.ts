import { expect, type Page, test } from "@playwright/test";
import type { Meeting } from "../src/core/api";
import { coreOf, openDocumentAt, pointAndClick } from "./app";
import { type LiveTranscript, openLiveTranscript } from "./stress/meetings/arrivingLine";

/*
 * What is anchored inside a live Transcript line's text keeps its place when the line changes form
 * (#4351): one text run while its Meeting is in progress, an element a word once it stops. Find's
 * highlights, an open Citation's quote mark and the person's selection are put back in the same
 * frame, and Pause and Resume change nothing in the lines at all.
 */

const TURNS = 40;
const STEPS = ["pause", "resume", "stop", "record more"] as const;
type Step = (typeof STEPS)[number];

const LANGUAGES = {
  en: {
    find: "Rotterdam",
    quote: "Speaker one turn 3 discussing Rotterdam cold chain logistics",
    label: "turn 3",
    across: "Speaker one turn 3 discussing Rotterdam cold chain logistics",
    turns: {
      mine: (n: number) =>
        `Speaker one turn ${n} discussing Rotterdam cold chain logistics, solar roof savings, and quarterly compliance targets.`,
      theirs: (n: number) =>
        `Speaker two turn ${n} confirming Rotterdam operating margin improvements, warehouse capacity schedules, and board signoff timelines.`,
    },
  },
  "zh-CN": {
    find: "鹿特丹",
    quote: "我方第3轮讨论鹿特丹冷链物流",
    label: "第3轮",
    across: "我方第3轮讨论鹿特丹冷链物流、屋顶太阳能节省和季度合规目标",
    turns: {
      mine: (n: number) => `我方第${n}轮讨论鹿特丹冷链物流、屋顶太阳能节省和季度合规目标。`,
      theirs: (n: number) => `对方第${n}轮确认鹿特丹运营利润率改善、仓库容量安排和董事会签字时间。`,
    },
  },
} as const;

interface Anchored {
  found: number;
  current: number;
  quoteText: string;
  marginAligned: boolean;
}

interface Watched {
  frames: number;
  minFound: number;
  minCurrent: number;
  minQuoteChars: number;
  collapsedFrames: number;
  misalignedFrames: number;
}

/** Puts the readers in the page: the Transcript in the sheet, and the one in the Citation's tab. */
async function installReaders(window: Page): Promise<void> {
  await window.evaluate(() => {
    const kept = globalThis as unknown as Record<string, unknown>;
    const connectedWithBox = (name: string): number => {
      let count = 0;
      for (const range of globalThis.CSS?.highlights?.get(name) ?? []) {
        if (range.startContainer.isConnected && (range as Range).getClientRects().length > 0) {
          count++;
        }
      }
      return count;
    };
    const anchored = (): Anchored => {
      const tab = document.querySelector<HTMLElement>(
        '[data-testid="viewer-transcript"]:not([data-testid="meeting-sheet"] *)',
      );
      const marks = [...(tab?.querySelectorAll<HTMLElement>("[data-quote-highlight]") ?? [])];
      const first = marks[0]?.getClientRects()[0];
      const margin = tab
        ?.querySelector('[data-testid="viewer-quote-mark"]')
        ?.getBoundingClientRect();
      const centre = (box: DOMRect | undefined) => (box ? box.top + box.height / 2 : Number.NaN);
      return {
        found: connectedWithBox("transcript-find"),
        current: connectedWithBox("transcript-find-current"),
        quoteText: marks.map((mark) => mark.textContent ?? "").join(""),
        marginAligned: Math.abs(centre(first) - centre(margin)) <= 2,
      };
    };
    const spot = (node: Node | null, offset: number): string | null => {
      const element = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
      const line = element?.closest<HTMLElement>("[data-line]");
      if (!node || !line) return null;
      const before = document.createRange();
      before.setStart(line, 0);
      before.setEnd(node, offset);
      return `${line.dataset.line}@${before.toString().length}`;
    };
    kept.__anchored = anchored;
    // The words of the lines the selection runs over: a stopped Meeting has buttons between its
    // lines, which the selection's own text takes in and the words do not.
    const wordsSelected = (selection: Selection | null): string => {
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      if (!range) return "";
      return [...document.querySelectorAll<HTMLElement>("[data-line]")]
        .filter((line) => range.intersectsNode(line))
        .map((line) => {
          const part = document.createRange();
          part.selectNodeContents(line);
          if (range.comparePoint(line, 0) < 0)
            part.setStart(range.startContainer, range.startOffset);
          if (range.comparePoint(line, line.childNodes.length) > 0) {
            part.setEnd(range.endContainer, range.endOffset);
          }
          return part.toString();
        })
        .join(" | ");
    };
    kept.__selected = () => {
      const selection = globalThis.getSelection();
      return {
        words: wordsSelected(selection),
        collapsed: selection?.isCollapsed ?? true,
        anchor: spot(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0),
        focus: spot(selection?.focusNode ?? null, selection?.focusOffset ?? 0),
      };
    };
  });
}

const anchoredNow = (window: Page): Promise<Anchored> =>
  window.evaluate(() => (globalThis as unknown as { __anchored(): Anchored }).__anchored());

const selectedNow = (window: Page) =>
  window.evaluate(() =>
    (
      globalThis as unknown as {
        __selected(): {
          words: string;
          collapsed: boolean;
          anchor: string | null;
          focus: string | null;
        };
      }
    ).__selected(),
  );

/** Every frame while `run` goes on, and two after: the least of what was anchored in any of them. */
async function watching(window: Page, run: () => Promise<void>): Promise<Watched> {
  await window.evaluate(() => {
    const kept = globalThis as unknown as {
      __anchored(): Anchored;
      __selected(): { collapsed: boolean };
      __seen: Watched & { running: boolean };
    };
    const seen = {
      running: true,
      frames: 0,
      minFound: Number.POSITIVE_INFINITY,
      minCurrent: Number.POSITIVE_INFINITY,
      minQuoteChars: Number.POSITIVE_INFINITY,
      collapsedFrames: 0,
      misalignedFrames: 0,
    };
    kept.__seen = seen;
    const tick = () => {
      if (!seen.running) return;
      const now = kept.__anchored();
      seen.frames++;
      seen.minFound = Math.min(seen.minFound, now.found);
      seen.minCurrent = Math.min(seen.minCurrent, now.current);
      seen.minQuoteChars = Math.min(seen.minQuoteChars, now.quoteText.length);
      if (kept.__selected().collapsed) seen.collapsedFrames++;
      if (now.quoteText && !now.marginAligned) seen.misalignedFrames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await run();
  return window.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++) await new Promise((r) => requestAnimationFrame(r));
    const seen = (globalThis as unknown as { __seen: Watched & { running: boolean } }).__seen;
    seen.running = false;
    return seen;
  });
}

async function meetingOf(window: Page, id: string): Promise<Meeting> {
  const meeting = (await (await coreOf(window)).evaluate((core) => core.listMeetings())).find(
    (each) => each.id === id,
  );
  if (!meeting) throw new Error(`No Meeting ${id}.`);
  return meeting;
}

/** One step of the Meeting, through the core as the sheet's buttons do, and until it has taken. */
async function perform({ window, meetingId }: LiveTranscript, step: Step): Promise<void> {
  const core = await coreOf(window);
  if (step === "pause") await core.evaluate((c, id) => c.pauseMeeting(id), meetingId);
  if (step === "stop") await core.evaluate((c, id) => c.stopMeeting(id), meetingId);
  if (step === "resume" || step === "record more") {
    if (step === "record more") {
      await expect
        .poll(
          async () => {
            const { transcript } = await meetingOf(window, meetingId);
            return transcript?.state === "saved" && !transcript.separating;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
    }
    await core.evaluate((c, id) => c.resumeMeeting(id), meetingId);
  }
  const status = {
    pause: "paused",
    resume: "recording",
    stop: "stopped",
    "record more": "recording",
  };
  await expect.poll(async () => (await meetingOf(window, meetingId)).status).toBe(status[step]);
}

/** Stops the Meeting and waits until its Transcript is saved: closing the app then has nothing to finish. */
async function finish(live: LiveTranscript): Promise<void> {
  await perform(live, "stop");
  await expect
    .poll(
      async () => {
        const { transcript } = await meetingOf(live.window, live.meetingId);
        return transcript?.state === "saved" && !transcript.separating;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Pause and Resume leave the lines' nodes where they are; Stop gives each word an element, Record more takes them away. */
async function expectForm(live: LiveTranscript, step: Step): Promise<void> {
  const words = live.sheet.locator("[data-word]");
  const soft = expect.configure({ soft: true });
  if (step === "stop") await soft.poll(() => words.count()).toBeGreaterThan(TURNS * 4);
  else await soft.poll(() => words.count(), { message: `${step}: no word is an element` }).toBe(0);
}

for (const [language, words] of Object.entries(LANGUAGES) as [
  keyof typeof LANGUAGES,
  (typeof LANGUAGES)[keyof typeof LANGUAGES],
][]) {
  // protects=Find's highlights (all of them and the current one, each with a box) and an open Citation's quote mark and its margin mark stay through Pause, Resume, Stop and Record more of a live Transcript, in no frame missing (#4351); fails_when=a line's change of form leaves a highlight on a node that is gone, wipes the quote's mark, or leaves the margin mark where no quote is; no_claim=the milliseconds of a line arriving
  test(`${language}: Find and an open Citation keep their places through Pause, Resume, Stop and Record more`, async () => {
    test.setTimeout(420_000);
    const live = await openLiveTranscript(TURNS, { turns: words.turns, language });
    try {
      const { window, sheet, meetingId } = live;
      await live.growTo(TURNS);
      await installReaders(window);

      await pointAndClick(window, sheet.getByTestId("meeting-sheet-find"));
      await sheet.getByTestId("transcript-find-field").fill(words.find);
      await expect.poll(async () => (await anchoredNow(window)).found).toBe(TURNS);

      const documentId = (await meetingOf(window, meetingId)).transcript?.documentId;
      if (!documentId) throw new Error("The Meeting's Transcript has no Document yet.");
      await openDocumentAt(window, {
        documentId,
        quote: words.quote,
        citation: { check: "found", number: 1, label: words.label },
      });
      await expect.poll(async () => (await anchoredNow(window)).quoteText).not.toBe("");
      await expect.poll(async () => (await anchoredNow(window)).marginAligned).toBe(true);

      const before = await anchoredNow(window);
      expect(before.found).toBe(TURNS);
      expect(before.current).toBe(1);
      expect(before.quoteText.replace(/\s/g, "")).toBe(words.quote.replace(/\s/g, ""));
      const firstText = await sheet
        .getByTestId("transcript-line")
        .first()
        .evaluateHandle((line) => line.querySelector("span")?.firstChild ?? null);

      for (const step of STEPS) {
        const seen = await watching(window, () => perform(live, step));
        await expectForm(live, step);
        const after = await anchoredNow(window);
        expect.soft(after, `${step}: what is anchored afterwards`).toEqual(before);
        expect.soft(seen.minFound, `${step}: Find's highlights in the worst frame`).toBe(TURNS);
        expect.soft(seen.minCurrent, `${step}: the current highlight in the worst frame`).toBe(1);
        expect
          .soft(seen.minQuoteChars, `${step}: the quote's marked words in the worst frame`)
          .toBe(before.quoteText.length);
        expect.soft(seen.misalignedFrames, `${step}: frames with the margin mark off`).toBe(0);
        if (step === "pause" || step === "resume") {
          const sameNode = await firstText.evaluate(
            (node) =>
              node?.isConnected === true &&
              document.querySelector(
                '[data-testid="meeting-sheet"] [data-testid="transcript-line"] span',
              )?.firstChild === node,
          );
          expect
            .soft(sameNode, `${step}: the first line's text node is still the one shown`)
            .toBe(true);
        }
      }
      await finish(live);
    } finally {
      await live.close();
    }
  });

  // protects=a Citation opened twice on a stopped Meeting's Transcript, then Record more, leaves the Transcript on screen with its quote marked and no error (#4351); fails_when=taking the quote's marks out and putting them in again leaves nodes the lines' words are made of detached, and the lines changing form then throws and empties the Transcript; no_claim=the milliseconds of a line arriving
  test(`${language}: a Citation opened twice on a stopped Meeting keeps the Transcript through Record more`, async () => {
    test.setTimeout(420_000);
    const live = await openLiveTranscript(12, { turns: words.turns, language });
    try {
      const { window, meetingId } = live;
      const errors: string[] = [];
      window.on("pageerror", (error) => errors.push(error.message));
      window.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text().slice(0, 300));
      });
      await live.growTo(12);
      await installReaders(window);
      await perform(live, "stop");
      await expect
        .poll(
          async () => {
            const { transcript } = await meetingOf(window, meetingId);
            return transcript?.state === "saved" && !transcript.separating;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      const documentId = (await meetingOf(window, meetingId)).transcript?.documentId;
      if (!documentId) throw new Error("The Meeting's Transcript has no Document yet.");
      const lines = window.locator('[data-testid="transcript-line"]');
      for (let opening = 0; opening < 2; opening++) {
        await openDocumentAt(window, {
          documentId,
          quote: words.across,
          citation: { check: "found", number: 1, label: words.label },
        });
        await expect.poll(async () => (await anchoredNow(window)).quoteText).not.toBe("");
      }
      const before = await anchoredNow(window);
      const shown = await lines.count();

      await perform(live, "record more");
      await expectForm(live, "record more");
      expect(await lines.count()).toBe(shown);
      expect(await anchoredNow(window)).toEqual(before);
      expect(errors).toEqual([]);
      await finish(live);
    } finally {
      await live.close();
    }
  });

  // protects=a selection over three lines of a live Transcript is the same words, from the same place in the same lines, through Pause, Resume, Stop and Record more, and is never collapsed in a frame between (#4351); fails_when=a line's change of form drops the selection or moves its ends to other words; no_claim=a selection the person makes while the lines change
  test(`${language}: a selection over three lines is kept through Pause, Resume, Stop and Record more`, async () => {
    test.setTimeout(420_000);
    const live = await openLiveTranscript(TURNS, { turns: words.turns, language });
    try {
      const { window, sheet } = live;
      await live.growTo(TURNS);
      await installReaders(window);

      await sheet
        .getByTestId("transcript-line")
        .nth(5)
        .evaluate((from) => {
          const lines = [
            ...document.querySelectorAll(
              '[data-testid="meeting-sheet"] [data-testid="transcript-line"]',
            ),
          ];
          const last = lines[lines.indexOf(from) + 2] as Element;
          const start = from.firstChild?.firstChild as Node;
          const end = last.firstChild?.firstChild as Node;
          globalThis.getSelection()?.setBaseAndExtent(start, 5, end, 12);
        });
      const before = await selectedNow(window);
      expect(before.collapsed).toBe(false);
      expect(before.anchor).toMatch(/@5$/);
      expect(before.focus).toMatch(/@12$/);
      expect(before.words.split(" | ")).toHaveLength(3);

      for (const step of STEPS) {
        const seen = await watching(window, () => perform(live, step));
        await expectForm(live, step);
        expect.soft(await selectedNow(window), `${step}: the selection afterwards`).toEqual(before);
        expect.soft(seen.collapsedFrames, `${step}: frames with the selection collapsed`).toBe(0);
      }
      await finish(live);
    } finally {
      await live.close();
    }
  });
}
