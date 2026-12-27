import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { pointAndClick, stopMeeting } from "./app";
import { type ArrivingLine, openLiveTranscript } from "./stress/meetings/arrivingLine";

// protects=appending a live Transcript line at 600 turns recalculates O(1) elements instead of restyling the entire .mind-tab-sheet subtree, a live turn has no element per word, and Find/scroll-to-newest still work across all 600 turns (#4240, #4351); fails_when=a :has() rule on .mind-tab-sheet or another Transcript ancestor invalidates all turns on append, the elements restyled or the layout objects made dirty per arriving line grow with the turn count, or a live turn renders a [data-word] element or more than 14 elements; no_claim=real local ASR speed, non-Transcript editor typing speed, or the milliseconds, which are recorded and not judged.
test("live Transcript style and layout per arriving line stays O(1) from 100 to 600 turns", async () => {
  test.setTimeout(180_000);
  const live = await openLiveTranscript(600);
  try {
    const { window, sheet, meetingId } = live;
    const at: Record<number, ArrivingLine> = {};
    for (const checkpoint of [100, 300, 600]) at[checkpoint] = await live.measureAt(checkpoint);

    const m100 = at[100] as ArrivingLine;
    const m300 = at[300] as ArrivingLine;
    const m600 = at[600] as ArrivingLine;

    // Zero ancestor :has() / .mind-tab-sheet subtree invalidations on arriving live lines.
    expect(m100.hasInvalidatedNodes).toEqual([]);
    expect(m300.hasInvalidatedNodes).toEqual([]);
    expect(m600.hasInvalidatedNodes).toEqual([]);

    // Element count and dirty layout objects stay O(1) across 100, 300, and 600 turns (not 6k -> 19k -> 39k).
    expect(m600.styleElements).toBeLessThan(1000);
    expect(m600.styleElements).toBeLessThanOrEqual(Math.max(m100.styleElements * 2, 300));
    expect(m600.layoutDirtyObjects).toBeLessThan(500);
    expect(m600.layoutDirtyObjects).toBeLessThanOrEqual(Math.max(m100.layoutDirtyObjects * 2, 200));

    // The layout time of one arriving line grows with the layout objects in the document, because
    // Chromium walks them all after each layout, for the title bar's draggable regions. A live part
    // is one text run for that reason: an element per word is what the growth was made of (#4351).
    // What a shared runner can judge is how many elements a turn has, not the milliseconds.
    await expect(sheet.locator("[data-word]")).toHaveCount(0);
    const elementsPerTurn = await sheet
      .getByTestId("transcript-lines")
      .evaluate(
        (list) =>
          list.querySelectorAll("*").length /
          list.querySelectorAll('[data-testid="transcript-turn"]').length,
      );
    expect(elementsPerTurn).toBeLessThanOrEqual(14);

    // Recorded, not judged: the Stress meetings suite judges the milliseconds on a real display.
    test.info().annotations.push({
      type: "style+layout ms per arriving line",
      description: `100 turns ${m100.totalMs}, 300 turns ${m300.totalMs}, 600 turns ${m600.totalMs}; ${elementsPerTurn.toFixed(1)} elements per turn`,
    });

    // The view follows the newest line at the bottom. The jump button stays in the page, hidden,
    // while it does: its coming and going changed which child of its parent the scroller is last,
    // and Chromium restyled the whole Transcript for it (#4351).
    const scroller = sheet.getByTestId("viewer-transcript");
    const follow = sheet.getByTestId("transcript-follow");
    await expect(follow).toBeAttached();
    await expect(follow).toBeHidden();
    expect(
      await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    ).toBeLessThanOrEqual(48);
    expect(await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(
      5000,
    );

    // Verify full-Transcript Find (CSS Custom Highlights) and scroll-to-newest still work at 600 turns.
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-find"));
    const findBar = sheet.getByTestId("transcript-find-bar");
    const findInput = findBar.getByTestId("transcript-find-field");
    await findInput.fill("turn 1 discussing");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect
      .poll(() =>
        window.evaluate(() => globalThis.CSS?.highlights?.get("viewer-find-current")?.size ?? 0),
      )
      .toBe(1);
    await findInput.fill("turn 150 discussing");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect
      .poll(() =>
        window.evaluate(() => globalThis.CSS?.highlights?.get("viewer-find-current")?.size ?? 0),
      )
      .toBe(1);
    await window.keyboard.press("Escape");

    // Find scrolled the view to a line in the middle: back at the newest, the jump button goes.
    await expect(follow).toBeVisible();
    await pointAndClick(window, follow);
    await expect(follow).toBeHidden();
    expect(
      await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    ).toBeLessThanOrEqual(48);

    // Selecting over several lines copies the words of each.
    const copied = await sheet.getByTestId("transcript-lines").evaluate((list) => {
      const lines = [...list.querySelectorAll('[data-testid="transcript-line"]')].slice(10, 13);
      const range = document.createRange();
      range.setStartBefore(lines[0] as Element);
      range.setEndAfter(lines[2] as Element);
      const selection = globalThis.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const text = selection?.toString() ?? "";
      selection?.removeAllRanges();
      return {
        text: text.replace(/\s+/g, " "),
        lines: lines.map((line) => line.textContent ?? ""),
      };
    });
    for (const line of copied.lines) expect(copied.text).toContain(line.trim());

    // Scrolled up to read, a line that arrives leaves the view where it is.
    await scroller.evaluate((el) => {
      el.scrollTop = 5000;
    });
    await expect(follow).toBeVisible();
    const readingAt = await scroller.evaluate((el) => el.scrollTop);
    await live.arrive();
    await window.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(readingAt);
    await expect(follow).toBeVisible();

    // Scroll to the top and confirm jump-to-newest brings the newest line back into view.
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(follow).toBeVisible();
    await pointAndClick(window, follow);
    await expect(follow).toBeHidden();
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    await stopMeeting(window);
    await expect
      .poll(async () =>
        window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.state ?? null;
        }, meetingId),
      )
      .toBe("saved");
  } finally {
    await live.close();
  }
});

test("200-line contained Transcript: Select all and copy keeps every line in order, Find jumps far off screen and marks it, and scrolling up holds position while lines arrive", async () => {
  test.setTimeout(180_000);
  const live = await openLiveTranscript(220);
  try {
    const { window, sheet } = live;
    await live.growTo(200);
    const scroller = sheet.getByTestId("viewer-transcript");
    const lines = sheet.getByTestId("transcript-line");
    await expect(lines).toHaveCount(200);
    await expect(sheet.locator("[data-turn-group]")).toHaveCount(4);

    // 1. Scroll up from the end by wheel and confirm arriving lines leave the view where the User is.
    const box = await scroller.boundingBox();
    if (!box) throw new Error("Transcript scroller has no box.");
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await window.mouse.wheel(0, -600);
    const follow = sheet.getByTestId("transcript-follow");
    await expect(follow).toBeVisible();
    const stayedAt = await scroller.evaluate((el) => el.scrollTop);
    expect(stayedAt).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) await live.arrive();
    await expect(lines).toHaveCount(203);
    await window.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(stayedAt);
    await expect(follow).toBeVisible();

    // Jump back to the end, then test Find far off screen at the top and back near the bottom.
    await pointAndClick(window, follow);
    await expect(follow).toBeHidden();

    // 2. Find jumps to turn 1 (far off screen in group 0) and marks it inside the visible viewport.
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-find"));
    const findBar = sheet.getByTestId("transcript-find-bar");
    const findInput = findBar.getByTestId("transcript-find-field");
    await findInput.fill("Speaker one turn 1 discussing");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect(sheet.locator('[data-find-current="true"]')).toHaveCount(1);
    await expect
      .poll(() =>
        window.evaluate(() => globalThis.CSS?.highlights?.get("viewer-find-current")?.size ?? 0),
      )
      .toBe(1);
    const hitTopVisible = await scroller.evaluate((el) => {
      const hit = el.querySelector<HTMLElement>('[data-find-current="true"]');
      if (!hit) return false;
      const view = el.getBoundingClientRect();
      const rect = hit.getBoundingClientRect();
      return rect.height > 0 && rect.top >= view.top - 2 && rect.bottom <= view.bottom + 2;
    });
    expect(hitTopVisible).toBe(true);

    // Find jumps back to a far off-screen hit near the bottom (turn 100 of speaker two -> line ~200).
    await findInput.fill("Speaker two turn 100 confirming");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect(sheet.locator('[data-find-current="true"]')).toHaveCount(1);
    const hitBottomVisible = await scroller.evaluate((el) => {
      const hit = el.querySelector<HTMLElement>('[data-find-current="true"]');
      if (!hit) return false;
      const view = el.getBoundingClientRect();
      const rect = hit.getBoundingClientRect();
      return rect.height > 0 && rect.top >= view.top - 2 && rect.bottom <= view.bottom + 2;
    });
    expect(hitBottomVisible).toBe(true);
    await window.keyboard.press("Escape");

    // 3. Select all and copy in the 200+ line Transcript gives every line in order.
    const expected = await lines.evaluateAll((els) =>
      els.map((el) => (el.textContent ?? "").trim()),
    );
    expect(expected).toHaveLength(203);
    await lines.last().focus();
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.press("ControlOrMeta+c");
    const selectedText = await window.evaluate(() => globalThis.getSelection()?.toString() ?? "");
    const clipboardText = await live.app.evaluate(({ clipboard }) => clipboard.readText());
    for (const [label, text] of [
      ["selection", selectedText],
      ["clipboard", clipboardText],
    ] as const) {
      let cursor = 0;
      for (let i = 0; i < expected.length; i++) {
        const needle = expected[i] as string;
        const found = text.indexOf(needle, cursor);
        expect(
          found,
          `${label} missing or out-of-order line ${i + 1}: ${needle}`,
        ).toBeGreaterThanOrEqual(cursor);
        cursor = found + needle.length;
      }
    }
  } finally {
    await live.close();
  }
});
