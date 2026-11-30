import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Where Details is drawn, and whether it is what the window draws at `at`, once a frame has drawn
 * what a press before it changed.
 */
const detailsAt = (card: Locator, at: { x: number; y: number }) =>
  card.getByTestId("own-ask-covers-more").evaluate(async (node, { x, y }) => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { left, top, width, height } = node.getBoundingClientRect();
    const hit = document.elementFromPoint(x, y);
    return { box: [left, top, width, height], under: hit !== null && node.contains(hit) };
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
 * answers' wait after it ends, at which Details has moved or something else is drawn where it
 * was, or a press didn't open or close it.
 */
export async function detailsPressedTwice(window: Page, card: Locator): Promise<string[]> {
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
