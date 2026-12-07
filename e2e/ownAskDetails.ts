import { expect, type Locator, type Page } from "@playwright/test";

/** Pushes the Note's top down by `by` pixels, as a window too short for the card would. */
export async function pushNoteTop(window: Page, by: number) {
  await window.evaluate((px) => {
    let style = document.getElementById("note-top-pushed");
    if (!style) {
      style = document.createElement("style");
      style.id = "note-top-pushed";
      document.head.append(style);
    }
    style.textContent = px > 0 ? `.mind-scroller { margin-top: ${px}px; }` : "";
    globalThis.dispatchEvent(new Event("resize"));
  }, by);
  await window.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** Narrows every command's card to at most `width` CSS pixels, as a narrower Note would; `null` lets it be. */
export async function cardWidth(window: Page, width: number | null) {
  await window.evaluate((px) => {
    let style = document.getElementById("own-ask-card-width");
    if (!style) {
      style = document.createElement("style");
      style.id = "own-ask-card-width";
      document.head.append(style);
    }
    style.textContent = px === null ? "" : `[data-testid="own-ask-card"] { max-width: ${px}px; }`;
  }, width);
}

/** The box a folded card is in, which scrolls it. */
export const foldedBoxOf = (card: Locator) =>
  card.locator("xpath=ancestor::*[contains(@class,'note-ask-panel-body')]");

/**
 * Pushes the Note's top down, from `from`, until the box a folded card is in is `tall` pixels high,
 * as a window that short leaves it, or not at all where it is lower; returns that push.
 */
export async function foldedBoxTo(
  window: Page,
  card: Locator,
  tall: number,
  from = 0,
): Promise<number> {
  let by = from;
  for (let round = 0; round < 8; round++) {
    await pushNoteTop(window, by);
    const now = await foldedBoxOf(card).evaluate((node) => node.clientHeight);
    if (Math.abs(now - tall) <= 1 || (by === 0 && now < tall)) return by;
    by = Math.max(0, by + now - tall);
  }
  throw new Error(`The box never came to ${tall} px`);
}

/**
 * Pushes the Note's top down until the box a folded card is in grows to at most `tall` pixels, as a
 * window that short leaves it; returns that push.
 */
export async function foldedRoomTo(window: Page, card: Locator, tall: number): Promise<number> {
  const room = () =>
    foldedBoxOf(card).evaluate((node) =>
      Number.parseFloat(getComputedStyle(node).getPropertyValue("--own-ask-limit")),
    );
  await pushNoteTop(window, 0);
  const by = Math.max(0, Math.round((await room()) - tall));
  await pushNoteTop(window, by);
  await expect.poll(room).toBeCloseTo(tall, 0);
  return by;
}

/**
 * Where Details is drawn, whether it is what the window draws at `at`, and how high the card's
 * purpose and the box of its command are, once a frame has drawn what a press before it changed.
 */
const detailsAt = (card: Locator, at: { x: number; y: number }) =>
  card.getByTestId("own-ask-covers-more").evaluate(async (node, { x, y }) => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { left, top, width, height } = node.getBoundingClientRect();
    const hit = document.elementFromPoint(x, y);
    const whole = node.closest('[data-testid="own-ask-card"]');
    const above = ['[data-testid="own-ask-purpose"]', ".own-ask-shown"].map((part) =>
      Math.round(whole?.querySelector(part)?.getBoundingClientRect().height ?? 0),
    );
    return { box: [left, top, width, height], under: hit !== null && node.contains(hit), above };
  }, at);

/** Whether Details comes to say it is `open` within two seconds, frame by frame. */
const becomes = (card: Locator, open: boolean) =>
  card.getByTestId("own-ask-covers-more").evaluate(
    (node, want) =>
      new Promise<boolean>((done) => {
        const until = performance.now() + 2000;
        const look = () => {
          const now = node.getAttribute("aria-expanded") === want;
          if (now || performance.now() > until) done(now);
          else requestAnimationFrame(look);
        };
        look();
      }),
    String(open),
  );

/**
 * Opens a card's Details with a press at its centre, brought into view first as a person would,
 * then presses the same spot again 700 ms later, as a person closing what they just opened does,
 * outside a double-click and past the answers' wait: each moment, after either press and once the
 * answers' wait after it ends, at which Details has moved, something else is drawn where it was,
 * or the purpose or the box of the command above it is another height, or a press didn't open or
 * close it.
 */
export async function detailsPressedTwice(window: Page, card: Locator): Promise<string[]> {
  const actions = card.locator(".own-ask-actions");
  if ((await actions.getAttribute("data-unseen")) !== null) {
    const frame = card.locator(".own-ask-frame");
    const shown = card.locator(".own-ask-shown");
    if ((await frame.count()) > 0 && (await frame.getAttribute("data-more-below")) !== null) {
      await shown.evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }));
      await window.keyboard.press("End");
      await expect(frame).not.toHaveAttribute("data-more-below");
    }
    await expect(actions).not.toHaveAttribute("data-unseen");
  }
  const more = card.getByTestId("own-ask-covers-more");
  await more.evaluate((node) => node.scrollIntoView({ block: "nearest" }));
  const box = await more.boundingBox();
  if (!box) return ["Details not drawn"];
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const was = await detailsAt(card, at);
  if (!was.under) return ["something else drawn over Details"];
  const found: string[] = [];
  const check = async (when: string) => {
    const now = await detailsAt(card, at);
    const by = now.box.map((each, side) => Math.round(Math.abs(each - (was.box[side] ?? 0))));
    if (!now.under || by.some((each) => each > 1)) {
      found.push(
        `${when}: ${now.under ? "Details" : "something else"} under the pointer, moved ${by}`,
      );
    }
    if (now.above.join() !== was.above.join()) {
      found.push(
        `${when}: the purpose and the command's box ${was.above} px high, now ${now.above}`,
      );
    }
  };
  const started = Date.now();
  await window.mouse.click(at.x, at.y);
  if (!(await becomes(card, true))) return [...found, "the first press didn't open Details"];
  await check("opened");
  await expect(card).not.toHaveAttribute("data-answers-wait");
  await check("opened, at rest");
  await window.waitForTimeout(Math.max(0, 700 - (Date.now() - started)));
  await window.mouse.click(at.x, at.y);
  if (!(await becomes(card, false))) return [...found, "the second press didn't close Details"];
  await check("closed");
  await expect(card).not.toHaveAttribute("data-answers-wait");
  await check("closed, at rest");
  return found;
}
