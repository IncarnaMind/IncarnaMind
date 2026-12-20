import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { stepZoom } from "../src/renderer/src/viewer/zoom";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  capture,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  openDocumentAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  widthOf,
} from "./app";

/*
 * Under Fit width a page wider than the first, a page turned by /Rotate 90, a wider MediaBox or
 * an A3 page among A4 ones, is drawn smaller so it fits the view (#1464); the other pages keep
 * the first page's size, and with a manual zoom all pages share it.
 */

const WIDE_TOTAL = "Right edge total 4,812";
const LEDGER = buildPdf(
  [
    { lines: ["Harbour ledger", "Berth summary for the quarter."] },
    { lines: ["Rotated ledger column", "Berth 7 rotated total 1,204"], rotation: 90 },
    { lines: ["Notes after the rotated page"] },
    {
      lines: ["Wide ledger", "Every berth, one row each."],
      placed: [{ text: WIDE_TOTAL, x: 1060, y: 400 }],
      size: [1224, 792],
    },
    { lines: ["A3 appendix", "Tide tables for the year."], size: [842, 1191] },
    { lines: ["Closing page", "Signed for the harbour board."] },
  ],
  {
    outline: [
      { title: "Wide ledger", page: 4 },
      { title: "Closing", page: 6 },
    ],
  },
);

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const pageOf = (window: Page, page: number) =>
  window.getByTestId("viewer").locator(`[data-page-number="${page}"]`);

/** Nothing to scroll sideways, and the page's edges inside the view's. */
const fitsAcross = (window: Page, page: number) =>
  window.getByTestId("pdf-scroller").evaluate((scroller, number) => {
    const sheet = scroller.querySelector(`[data-page-number="${number}"]`);
    if (!sheet) return false;
    const box = scroller.getBoundingClientRect();
    const drawn = sheet.getBoundingClientRect();
    return (
      scroller.scrollWidth <= scroller.clientWidth &&
      drawn.left > box.left &&
      drawn.right < box.left + scroller.clientWidth
    );
  }, page);

/** How far the page's text layer is off its drawing, in CSS px: its box against the page's. */
const textLayerOff = (page: Locator) =>
  page.evaluate((element) => {
    const text = element.querySelector(".textLayer")?.getBoundingClientRect();
    const sheet = element.getBoundingClientRect();
    if (!text) return Number.POSITIVE_INFINITY;
    return Math.max(
      Math.abs(text.left - sheet.left),
      Math.abs(text.top - sheet.top),
      Math.abs(text.width - sheet.width),
      Math.abs(text.height - sheet.height),
    );
  });

/** Whether `inner` lies inside `outer` and inside the view across. */
async function insidePage(window: Page, inner: Locator, page: Locator): Promise<boolean> {
  const word = await inner.boundingBox();
  const sheet = await page.boundingBox();
  const view = await window.getByTestId("pdf-scroller").boundingBox();
  if (!word || !sheet || !view) return false;
  return (
    word.x >= sheet.x - 1 &&
    word.x + word.width <= sheet.x + sheet.width + 1 &&
    word.x + word.width <= view.x + view.width
  );
}

/** Where on a page a point of the window is, as fractions of the page's width and height. */
const pointOn = (page: Locator, x: number, y: number) =>
  page.evaluate(
    (element, point) => {
      const box = element.getBoundingClientRect();
      return { x: (point.x - box.left) / box.width, y: (point.y - box.top) / box.height };
    },
    { x, y },
  );

const percent = async (window: Page) =>
  Number.parseInt((await window.getByTestId("pdf-zoom-level").textContent()) ?? "", 10);

/** The zoom a page of `points` width is drawn at, as a percentage. */
const zoomOf = async (window: Page, page: number, points: number) =>
  ((await widthOf(pageOf(window, page))) / (points * (96 / 72))) * 100;

async function goToPage(window: Page, page: number): Promise<void> {
  await window.getByTestId("pdf-page-number").fill(String(page));
  await window.getByTestId("pdf-page-number").press("Enter");
  await expect(pageOf(window, page)).toHaveAttribute("data-drawn", "true");
  await expect(window.getByTestId("pdf-page-number")).toHaveValue(String(page));
}

/** Pages 2, 4 and 5 fit across; pages 3 and 6 are as wide as page 1, which fits too. */
async function expectFitted(window: Page): Promise<void> {
  for (const page of [1, 2, 3, 4, 5, 6]) {
    await goToPage(window, page);
    await expect.poll(() => fitsAcross(window, page)).toBe(true);
  }
  const first = await widthOf(pageOf(window, 1));
  for (const page of [3, 6]) expect(await widthOf(pageOf(window, page))).toBe(first);
  for (const page of [2, 4, 5]) {
    expect(await widthOf(pageOf(window, page))).toBeLessThanOrEqual(first + 1);
    expect(await widthOf(pageOf(window, page))).toBeGreaterThan(first - 2);
  }
}

async function openLedger(): Promise<{ app: ElectronApplication; window: Page; id: string }> {
  const file = join(sources, "Harbour ledger.pdf");
  await writeFile(file, LEDGER);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [file]);
  const id = await documentIdOf(window, "Harbour ledger");
  await openDocumentAt(window, { documentId: id });
  await expect(pageOf(window, 1)).toHaveAttribute("data-drawn", "true");
  await expect(window.getByTestId("pdf-fit-width")).toHaveAttribute("aria-pressed", "true");
  return { app, window, id };
}

test("Fit width draws a wider page smaller so it fits, and the rest keep the first page's size", async () => {
  const { app, window, id } = await openLedger();
  try {
    await expectFitted(window);
    const wide = pageOf(window, 4);

    // The percentage is the page in view's, and the wide page's text layer lies on its drawing.
    await goToPage(window, 1);
    const firstPercent = await percent(window);
    expect(Math.abs(firstPercent - (await zoomOf(window, 1, 612)))).toBeLessThanOrEqual(1);
    await goToPage(window, 4);
    const widePercent = await percent(window);
    expect(Math.abs(widePercent - (await zoomOf(window, 4, 1224)))).toBeLessThanOrEqual(1);
    expect(widePercent).toBeLessThan(firstPercent);
    await expect.poll(() => textLayerOff(wide)).toBeLessThanOrEqual(1);
    const total = wide.locator(".textLayer span", { hasText: WIDE_TOTAL });
    expect(await insidePage(window, total, wide)).toBe(true);
    await goToPage(window, 2);
    await expect.poll(() => textLayerOff(pageOf(window, 2))).toBeLessThanOrEqual(1);
    const turned = pageOf(window, 2).locator(".textLayer span", { hasText: "rotated total" });
    expect(await insidePage(window, turned, pageOf(window, 2))).toBe(true);

    // Zoom in from Fit width starts from the page in view's size; Fit width brings it back.
    await goToPage(window, 4);
    await window.getByTestId("pdf-zoom-in").click();
    await expect(window.getByTestId("pdf-fit-width")).toHaveAttribute("aria-pressed", "false");
    await expect(window.getByTestId("pdf-zoom-level")).toHaveText(
      `${Math.round(stepZoom(widePercent / 100, 1) * 100)}%`,
    );
    // With a manual zoom every page shares it.
    expect(await zoomOf(window, 1, 612)).toBeCloseTo(await zoomOf(window, 4, 1224), 0);
    await window.getByTestId("pdf-fit-width").click();
    await expect(window.getByTestId("pdf-zoom-level")).toHaveText(`${widePercent}%`);
    await expect.poll(() => fitsAcross(window, 4)).toBe(true);

    // The wheel with Ctrl held, from Fit width over the wide page: a step from its size, the
    // point under the pointer kept.
    const box = await wide.boundingBox();
    if (!box) throw new Error("The wide page isn't in view.");
    const x = box.x + box.width * 0.8;
    const y = box.y + 120;
    const held = await pointOn(wide, x, y);
    await window.mouse.move(x, y);
    await window.keyboard.down("Control");
    await window.mouse.wheel(0, -100);
    await window.keyboard.up("Control");
    await expect(window.getByTestId("pdf-zoom-level")).toHaveText(
      `${Math.round(stepZoom(widePercent / 100, 1) * 100)}%`,
    );
    await expect(async () => {
      const after = await pointOn(wide, x, y);
      expect(Math.abs(after.x - held.x)).toBeLessThan(0.01);
      expect(Math.abs(after.y - held.y)).toBeLessThan(0.01);
    }).toPass();
    await window.getByTestId("pdf-fit-width").click();
    await expect(window.getByTestId("pdf-zoom-level")).toHaveText(`${widePercent}%`);
    await expect.poll(() => fitsAcross(window, 4)).toBe(true);
    await expect.poll(() => textLayerOff(wide)).toBeLessThanOrEqual(1);

    // Find lands on the wide page's right edge, in view.
    await window.getByTestId("pdf-find").click();
    await window.getByTestId("pdf-find-field").fill(WIDE_TOTAL);
    await window.getByTestId("pdf-find-field").press("Enter");
    const match = wide.locator("[data-find-match-index]").first();
    await expect(match).toBeInViewport();
    await expect.poll(() => insidePage(window, match, wide)).toBe(true);
    await window.keyboard.press("Escape");

    // The outline goes to the page after the wide one and back to it, refitted beside the outline.
    await window.getByTestId("pdf-outline-button").click();
    const outline = window.getByTestId("pdf-outline");
    await outline.getByTestId("pdf-outline-item").filter({ hasText: "Closing" }).click();
    await expect(window.getByTestId("pdf-page-number")).toHaveValue("6");
    await expect(pageOf(window, 6)).toBeInViewport();
    expect(await percent(window)).toBeGreaterThan(widePercent);
    await outline.getByTestId("pdf-outline-item").filter({ hasText: "Wide ledger" }).click();
    await expect(window.getByTestId("pdf-page-number")).toHaveValue("4");
    await expect.poll(() => fitsAcross(window, 4)).toBe(true);
    await expect.poll(() => textLayerOff(wide)).toBeLessThanOrEqual(1);
    await window.getByTestId("pdf-outline-button").click();

    // A Citation's highlight on the wide page sits on its words, in view.
    await openDocumentAt(window, { documentId: id, pageFrom: 4, pageTo: 4, quote: WIDE_TOTAL });
    const highlight = wide.locator("[data-quote-highlight]").first();
    await expect(highlight).toBeInViewport();
    await expect.poll(() => insidePage(window, highlight, wide)).toBe(true);

    // Narrower, every page refits; the sidebar opening or closing keeps the place.
    await setWindowSize(app, window, 900, 900);
    await motionSettled(window);
    await expectFitted(window);
    await goToPage(window, 5);
    const scroller = window.getByTestId("pdf-scroller");
    await scroller.evaluate((element) => {
      element.scrollTop += 200;
    });
    /** The point of page 5 at the top of the view, as a fraction of its height. */
    const placeOnPage = () =>
      scroller.evaluate((element) => {
        const page = element.querySelector<HTMLElement>('[data-page-number="5"]');
        return page ? (element.scrollTop - page.offsetTop) / page.offsetHeight : Number.NaN;
      });
    await motionSettled(window);
    const before = await placeOnPage();
    for (let toggle = 0; toggle < 2; toggle++) {
      const width = await widthOf(scroller);
      await window.getByTestId("sidebar-toggle").click();
      await expect.poll(() => widthOf(scroller)).not.toBe(width);
      await motionSettled(window);
      await expect(window.getByTestId("pdf-page-number")).toHaveValue("5");
      expect(Math.abs((await placeOnPage()) - before)).toBeLessThan(0.005);
    }
  } finally {
    await app.close();
  }
});

test("the wide page fits at 1440 and 900 px, in English and Chinese", async () => {
  const { app, window } = await openLedger();
  try {
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 900);
        await motionSettled(window);
        await goToPage(window, 4);
        await expect.poll(() => fitsAcross(window, 4)).toBe(true);
        await expect(pageOf(window, 4)).toBeInViewport({ ratio: 1 });
        await capture(window, `pdf-fit-wide-${language}-${width}`);
      }
    }
  } finally {
    await app.close();
  }
});

test("a 300-page file with one wide page opens and scrolls to its end", async () => {
  const pages = Array.from({ length: 300 }, (_, index) =>
    index === 149
      ? { lines: ["Wide schedule"], size: [1224, 792] as const }
      : { lines: [`Harbour manual page ${index + 1}`] },
  );
  const file = join(sources, "Harbour manual.pdf");
  await writeFile(file, buildPdf(pages));
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [file]);
    const id = await documentIdOf(window, "Harbour manual");
    const opening = Date.now();
    await openDocumentAt(window, { documentId: id });
    await expect(pageOf(window, 1)).toHaveAttribute("data-drawn", "true");
    const opened = Date.now() - opening;
    const scrolling = Date.now();
    for (const page of [75, 150, 225, 300]) await goToPage(window, page);
    const scrolled = Date.now() - scrolling;
    console.log(`300 pages: opened ${opened} ms, four page jumps ${scrolled} ms`);
    await goToPage(window, 150);
    await expect.poll(() => fitsAcross(window, 150)).toBe(true);
  } finally {
    await app.close();
  }
});
