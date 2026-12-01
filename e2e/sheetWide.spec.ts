import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { columnName } from "../src/shared/units";
import { xlsxPackage } from "../tests/helpers/office";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  newMind,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  stubClipboard,
} from "./app";

/*
 * A sheet 200 columns wide draws about a screenful of cells, as a long one draws only its rows in
 * view (#3963), and what the User sees and does is as when every column was drawn: a merged title,
 * text running on and text centred across from columns not drawn, the frozen first row and column,
 * the arrows past the drawn edge, a range wider than the screen and its copy, a
 * Citation and its mark far off to the right, the quotes stepped between, the tab left and opened
 * again, zoom, and a screen reader's counts. Set INCARNAMIND_SCREENSHOTS to a folder to keep stills.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const COLUMNS = 200;
const ROWS = 200;

const STYLES = `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEEFF"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="centerContinuous"/></xf></cellXfs>`;

const text = (ref: string, value: string, style = 0) =>
  `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t>${value}</t></is></c>`;

const NOTE =
  "A long note that starts well left of the view and runs on over the empty cells to its right, past the edge of the columns drawn";
const TITLE = "Regional totals across the middle";
const CENTRED = "Centred across a run of cells";
const FAR_LEFT = "Opening balance far left";
const FAR_RIGHT = "Closing balance far right";

/** Each cell's figure, as a row's measures run across. */
const figure = (row: number, column: number) => row * 1000 + column;

/**
 * A 200 by 200 sheet with its first row and column frozen: a merged, centred title across CC:DQ
 * in row 3, a note in CA5 that runs on to its right, words centred across CD7:DA7, and two words
 * cells far apart (B40 and GN160) for a Citation; every other cell a figure.
 */
function wideSheet(): string {
  const rows: string[] = [];
  for (let row = 1; row <= ROWS; row++) {
    const cells: string[] = [];
    if (row === 3) cells.push(text("A3", "Item 3"), text("CC3", TITLE, 2));
    else if (row === 5) cells.push(text("A5", "Notes"), text("CA5", NOTE));
    else if (row === 7) {
      cells.push(text("CD7", CENTRED, 3));
      for (let column = 82; column <= 104; column++) {
        cells.push(`<c r="${columnName(column)}7" s="3"/>`);
      }
    } else {
      for (let column = 0; column < COLUMNS; column++) {
        const ref = `${columnName(column)}${row}`;
        if (row === 1) cells.push(text(ref, `Measure ${column + 1}`, 1));
        else if (column === 0) cells.push(text(ref, `Item ${row}`));
        else if (ref === "B40") cells.push(text(ref, FAR_LEFT));
        else if (ref === "GN160") cells.push(text(ref, FAR_RIGHT));
        else cells.push(`<c r="${ref}"><v>${figure(row, column)}</v></c>`);
      }
    }
    rows.push(`<row r="${row}">${cells.join("")}</row>`);
  }
  const frozen = `<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`;
  return `${frozen}<cols><col min="2" max="2" width="26" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData><mergeCells count="1"><mergeCell ref="CC3:DQ3"/></mergeCells>`;
}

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

async function start(): Promise<{ app: ElectronApplication; window: Page; id: string }> {
  const file = join(sources, "Regional measures.xlsx");
  await writeFile(
    file,
    xlsxPackage({ sheets: [{ name: "Measures", xml: wideSheet() }], styles: STYLES }),
  );
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, [file]);
  return { app, window, id: await documentIdOf(window, "Regional measures") };
}

const gridOf = (window: Page) => window.getByTestId("viewer").getByTestId("viewer-grid");
const cell = (grid: Locator, ref: string) => grid.locator(`td[data-ref="${ref}"]`);

async function scrollGrid(grid: Locator, left: number, top: number): Promise<void> {
  await grid.evaluate(
    (element, { x, y }) => {
      element.scrollLeft = x;
      element.scrollTop = y;
    },
    { x: left, y: top },
  );
  await grid.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
}

/** The part of the grid the cells scroll in, on screen: below the frozen row 1, right of the frozen column A. */
const bodyOf = (grid: Locator) =>
  grid.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const corner = element.querySelector('td[data-ref="A1"]')?.getBoundingClientRect();
    return {
      left: corner?.right ?? outer.left,
      top: corner?.bottom ?? outer.top,
      right: outer.left + element.clientWidth,
      bottom: outer.top + element.clientHeight,
    };
  });

/** Whether the cell is drawn and wholly in the part of the grid the cells scroll in. */
async function shownWhole(grid: Locator, ref: string): Promise<boolean> {
  const box = await cell(grid, ref).boundingBox();
  if (!box) return false;
  const body = await bodyOf(grid);
  return (
    box.x >= body.left - 0.5 &&
    box.y >= body.top - 0.5 &&
    box.x + box.width <= body.right + 0.5 &&
    box.y + box.height <= body.bottom + 0.5
  );
}

/** Where a column starts, in the grid's own pixels, read from its header scrolled into view. */
async function columnStart(grid: Locator, name: string): Promise<number> {
  const { width, room } = await grid.evaluate((element) => ({
    width: element.scrollWidth,
    room: element.clientWidth,
  }));
  for (let left = 0; left < width; left += room / 2) {
    await scrollGrid(grid, left, 0);
    const found = await grid.evaluate((element, wanted) => {
      const origin = element.querySelector("table")?.getBoundingClientRect().left ?? 0;
      const header = [...element.querySelectorAll("thead th")].find(
        (th) => th.textContent === wanted,
      );
      return header ? header.getBoundingClientRect().left - origin : null;
    }, name);
    if (found !== null) return found;
  }
  throw new Error(`Column ${name} has no header.`);
}

/**
 * The words in a cell: where they start, in the grid's own pixels, and which cell is on top at the
 * middle of the part of them in view.
 */
const wordsOf = (grid: Locator, ref: string) =>
  cell(grid, ref).evaluate((element) => {
    const scroller = element.closest<HTMLElement>('[data-testid="viewer-grid"]');
    const corner = scroller?.querySelector('td[data-ref="A1"]')?.getBoundingClientRect();
    const outer = scroller?.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(element);
    const rect = words.getBoundingClientRect();
    const origin = element.closest("table")?.getBoundingClientRect().left ?? 0;
    const from = Math.max(rect.left, corner?.right ?? 0);
    const to = Math.min(rect.right, (outer?.left ?? 0) + (scroller?.clientWidth ?? 0));
    return {
      left: rect.left - origin,
      under: document.elementFromPoint((from + to) / 2, rect.top + rect.height / 2)?.closest("td")
        ?.dataset.ref,
    };
  });

async function still(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

test("a sheet 200 columns wide draws about a screenful of cells, shown as when every column was drawn", async () => {
  const { app, window, id } = await start();
  await openDocumentAt(window, { documentId: id });
  const grid = gridOf(window);
  await expect(cell(grid, "B2")).toBeVisible();
  const startOfB = await columnStart(grid, "B");
  const scrolledTo = async (name: string) => (await columnStart(grid, name)) - startOfB;

  // Where each words cell's text sits with its own column drawn, scrolled across to it.
  await scrollGrid(grid, await scrolledTo("BZ"), 0);
  const drawnWith = {
    CC3: await wordsOf(grid, "CC3"),
    CA5: await wordsOf(grid, "CA5"),
    CD7: await wordsOf(grid, "CD7"),
  };

  // Further across, in the middle of the sheet and halfway down: about a screenful of cells, not
  // every column of each row drawn (10,202 cells).
  const across = await scrolledTo("CL");
  await scrollGrid(grid, across, 1600);
  await expect(cell(grid, "CL100")).toBeVisible();
  const drawn = await grid.evaluate((element) => ({
    cells: element.querySelectorAll("td").length,
    row: element.querySelector('th[data-row-header="100"]')?.closest("tr")?.querySelectorAll("td")
      .length,
    columns: Math.ceil(element.clientWidth / 64),
  }));
  expect(drawn.row).toBeLessThan(drawn.columns + 14);
  expect(drawn.cells).toBeLessThan(3_000);
  await still(window, "sheet-wide-middle");

  // The frozen first row and column stay where they are, drawn.
  const body = await bodyOf(grid);
  await expect(cell(grid, "A100")).toBeVisible();
  expect((await cell(grid, "A100").boundingBox())?.x).toBeLessThan(body.left);
  await expect(cell(grid, "CL1")).toHaveText("Measure 90");

  // A screen reader hears the whole sheet's rows and columns, and where each cell drawn is.
  const table = grid.locator("table");
  await expect(table).toHaveAttribute("aria-colcount", String(COLUMNS + 1));
  expect(Number(await table.getAttribute("aria-rowcount"))).toBeGreaterThan(ROWS);
  await expect(cell(grid, "CL100")).toHaveAttribute("aria-colindex", String(89 + 2));
  await expect(grid.locator('tr:has(th[data-row-header="100"])')).toHaveAttribute(
    "aria-rowindex",
    "101",
  );

  // With columns CA to CC no longer drawn, the words from them stay where they were: the merged
  // title centred across CC:DQ, the note from CA running on, the words centred across CD:DA.
  await scrollGrid(grid, across, 0);
  await expect(cell(grid, "CA6")).toHaveCount(0);
  for (const ref of ["CC3", "CA5", "CD7"] as const) {
    const words = await wordsOf(grid, ref);
    expect(words.under, ref).toBe(ref);
    expect(Math.abs(words.left - drawnWith[ref].left), ref).toBeLessThan(0.5);
  }
  await still(window, "sheet-wide-runs-on");

  // Zoomed out, the columns now in view are drawn to the grid's right edge; zoomed in too.
  const browserWindow = await app.browserWindow(window);
  try {
    for (const zoom of [0.67, 1.5]) {
      await browserWindow.evaluate((win, factor) => win.webContents.setZoomFactor(factor), zoom);
      await expect
        .poll(() =>
          grid.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const x = rect.left + element.clientWidth - 8;
            const y = rect.top + element.clientHeight - 30;
            return document.elementFromPoint(x, y)?.closest("td")?.dataset.ref;
          }),
        )
        .toMatch(/^[A-Z]+\d+$/);
    }
  } finally {
    await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1));
  }
  await app.close();
});

test("the arrows move past the drawn edge, clear of the frozen row and column, and a range wider than the screen copies whole", async () => {
  // Each key is a round trip to the app, slower on a CI machine.
  test.setTimeout(120_000);
  const { window, id } = await start();
  await openDocumentAt(window, { documentId: id });
  const grid = gridOf(window);
  await pointAndClick(window, cell(grid, "C20"));
  await expect(cell(grid, "C20")).toHaveAttribute("data-selected", "");

  // Forty columns right, one key at a time, well past those drawn: the cell is drawn and in view.
  await expect(cell(grid, "AQ20")).toHaveCount(0);
  for (let step = 0; step < 40; step++) await window.keyboard.press("ArrowRight");
  await expect(cell(grid, "AQ20")).toHaveAttribute("data-selected", "");
  await expect.poll(() => shownWhole(grid, "AQ20")).toBe(true);

  // A range of 41 columns, wider than the screen: its menu shows, and Copy takes every cell.
  for (let step = 0; step < 40; step++) await window.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => shownWhole(grid, "CE20")).toBe(true);
  const copied = await stubClipboard(window);
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("viewer-selection-size")).toHaveText("1 row × 41 columns");
  await expect(window.getByTestId("viewer-selection-copy")).toBeVisible();
  await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
  await expect(window.getByTestId("copied-line")).toContainText("Copied as TSV");
  const lines = (await copied())["text/plain"]?.split("\n") ?? [];
  const header = (lines[0] ?? "").split("\t");
  const figures = (lines[1] ?? "").split("\t");
  expect(header).toHaveLength(41);
  expect([header[0], header.at(-1)]).toEqual(["Measure 43", "Measure 83"]);
  expect(figures).toHaveLength(41);
  expect([figures[0], figures.at(-1)]).toEqual([String(figure(20, 42)), String(figure(20, 82))]);

  // From its last cell back left past the drawn edge to B: it lands clear of the frozen column A,
  // not under it.
  await pointAndClick(window, cell(grid, "CE20"));
  for (let step = 0; step < 81; step++) await window.keyboard.press("ArrowLeft");
  await expect(cell(grid, "B20")).toHaveAttribute("data-selected", "");
  await expect.poll(() => shownWhole(grid, "B20")).toBe(true);

  // Down past the rows drawn and back up to row 2: it lands clear of the frozen row 1, not under it.
  await expect(cell(grid, "B100")).toHaveCount(0);
  for (let step = 0; step < 80; step++) await window.keyboard.press("ArrowDown");
  await expect(cell(grid, "B100")).toHaveAttribute("data-selected", "");
  await expect.poll(() => shownWhole(grid, "B100")).toBe(true);
  for (let step = 0; step < 98; step++) await window.keyboard.press("ArrowUp");
  await expect(cell(grid, "B2")).toHaveAttribute("data-selected", "");
  await expect.poll(() => shownWhole(grid, "B2")).toBe(true);
  await still(window, "sheet-wide-keys");
});

test("a Citation far off to the right opens on its cell, drawn with its mark, again when its tab is opened again, and its quotes far apart are stepped to", async () => {
  const { window, id } = await start();
  await openDocumentAt(window, {
    documentId: id,
    quote: FAR_RIGHT,
    citation: { check: "found", number: 1, label: "Measures, row 160" },
  });
  const grid = gridOf(window);
  const mark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
  const opensOnFarRight = async () => {
    await expect(cell(grid, "GN160")).toHaveAttribute("data-quote-highlight", "");
    await expect(cell(grid, "GN160")).toHaveText(FAR_RIGHT);
    await expect.poll(() => shownWhole(grid, "GN160")).toBe(true);
    await expect(mark).toBeVisible();
    await expect(async () => {
      const markBox = await mark.boundingBox();
      const cellBox = await cell(grid, "GN160").boundingBox();
      if (!markBox || !cellBox) throw new Error("The mark or its cell isn't shown.");
      const overlaps =
        markBox.x < cellBox.x + cellBox.width &&
        markBox.x + markBox.width > cellBox.x &&
        markBox.y < cellBox.y + cellBox.height &&
        markBox.y + markBox.height > cellBox.y;
      expect(overlaps).toBe(false);
    }).toPass();
  };
  await opensOnFarRight();
  await still(window, "sheet-wide-citation");

  // Another tab in front, then this one again: it opens at its Citation's cell as before.
  await newMind(window);
  await expect(grid).toHaveCount(0);
  await pointAndClick(
    window,
    window
      .getByTestId("tab-strip")
      .getByRole("tab", { name: /Regional measures/ })
      .first(),
  );
  await opensOnFarRight();

  // A Citation of two quotes far apart: each stepped to is drawn and in view, clear of the frozen
  // first row and column.
  await openDocumentAt(window, {
    documentId: id,
    quote: FAR_RIGHT,
    quotes: [FAR_RIGHT, FAR_LEFT],
    citation: { check: "found", number: 2, label: "Measures, rows 40 and 160" },
  });
  await expect(window.getByTestId("quote-steps")).toBeVisible();
  await pointAndClick(window, window.getByTestId("quote-steps-next"));
  await expect(cell(grid, "B40")).toHaveText(FAR_LEFT);
  await expect.poll(() => shownWhole(grid, "B40")).toBe(true);
  await pointAndClick(window, window.getByTestId("quote-steps-previous"));
  await expect.poll(() => shownWhole(grid, "GN160")).toBe(true);
});
