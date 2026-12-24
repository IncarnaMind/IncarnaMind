import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { type AgentLaunch, ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { docxOf, xlsxOf } from "../tests/helpers/office";
import { buildPdf, type PdfPage } from "../tests/helpers/pdf";
import { para, pptxOf, sp, xfrm } from "../tests/helpers/pptx";
import { openDocumentBeside } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  newMind,
  openDocumentAt,
  paletteFound,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  stubClipboard,
  urlsOpened,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * Selecting a range of cells in a sheet (#118), a whole slide, or an area of a page:
 * each checks its Citation where the User picked it and hands the checked location and words
 * to the User's own AI; Add to note and Copy put sheet cells in the note or on the clipboard;
 * opening a Document at a cited area outlines the region it cites.
 */

const REVENUE = xlsxOf([
  {
    name: "Revenue",
    rows: [
      ["Revenue by segment"],
      ["£m, unaudited"],
      [],
      ["", "Q1", "Q2", "Q3", "9 months"],
      ["2025"],
      [],
      ["Stores", 1412, 1438, 1446, 4296],
      ["Online", 318, 326, 341, 985],
      ["Wholesale", 96, 98, 101, 295],
      [],
      ["2026"],
      ["Stores", 1431, 1452, 1470, 4353],
      ["Online", 352, 361, 329, 1042],
      ["Wholesale", 99, 97, 92, 288],
    ],
  },
]);

const DECK = pptxOf({
  slides: ["Q3 at a glance", "Cash and the final dividend"].map((title, index) => ({
    shapes: sp({
      spPr: xfrm(914400, 914400, 7315200, 1828800),
      body: para(index === 0 ? title : "Closing cash £1.42m after Q2, down 8% on Q1."),
    }),
  })),
});

/** 220 rows of a wide sheet: its block of rows ends well before row 20. */
const WIDE = xlsxOf([
  {
    name: "Wide",
    rows: [
      ["Segment", "Q1", "Q2", "Q3", "Q4", "H1", "H2", "Y1", "Y2"],
      ...Array.from({ length: 220 }, (_, at) => [
        `Row ${at + 1}`,
        ...Array.from({ length: 8 }, (_, column) => `${1234567890 + at * 100 + column}`),
      ]),
    ],
  },
]);

/** A header the sheet starts below its first ten rows. */
const LATE_HEADER = xlsxOf([
  {
    name: "Late",
    rows: [...Array.from({ length: 12 }, () => []), ["Name", "Value"], ["A", "1"], ["B", "2"]],
  },
]);

/** A cell that would be markup if the copy wrote its own HTML. */
const ESCAPING = xlsxOf([
  {
    name: "Cells",
    rows: [
      ["Head", "Value"],
      ["<b>x</b>", "1"],
    ],
  },
]);

/** A slide with no words at all: its shape draws nothing. */
const BARE_DECK = pptxOf({
  slides: [
    { shapes: sp({ spPr: xfrm(914400, 914400, 7315200, 1828800) }) },
    {
      shapes: sp({
        spPr: xfrm(914400, 914400, 7315200, 1828800),
        body: para("Cash and the final dividend"),
      }),
    },
  ],
});

/** A page whose chart is drawn as bars, its labels and figures in its text layer. */
const CHART: PdfPage = {
  lines: ["Promoted share of grocery sales"],
  placed: [
    { text: "Northwind 34.0", x: 100, y: 520 },
    { text: "Brightmart 31.6", x: 100, y: 490 },
    { text: "Harrow Foods 28.9", x: 100, y: 460 },
    { text: "Calder Grocers 26.2", x: 100, y: 430 },
  ],
  drawn: [
    { rectangle: [260, 515, 120, 20], gray: 0.7 },
    { rectangle: [260, 485, 100, 20], gray: 0.7 },
    { rectangle: [260, 455, 84, 20], gray: 0.7 },
    { rectangle: [260, 425, 70, 20], gray: 0.7 },
  ],
};

/** A page whose figure is a picture: no text under it, so nothing there to check. */
const PICTURE: PdfPage = { image: true, lines: ["Figure 1. Closing cash by month"] };

/** A page turned by /Rotate 90, and a page wider than the first that Fit width draws smaller (#1464). */
const TURNED_AND_WIDE = buildPdf([
  { lines: ["Harbour ledger"] },
  { lines: ["Rotated ledger column", "Berth 7 rotated total 1,204"], rotation: 90 },
  {
    lines: ["Wide ledger"],
    placed: [{ text: "Right edge total 4,812", x: 1060, y: 400 }],
    size: [1224, 792],
  },
]);

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

const typedIn = (url: string | undefined) =>
  new URL(url ?? "about:blank").searchParams.get("q") ?? "";

/** Connects Claude Code without a built-in chat model, returning its MCP launch handle. */
async function connectClaudeCode(window: Page): Promise<AgentLaunch> {
  await assertNoBuiltInChatModel(window);
  return window.evaluate(async (allShared) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const secrets = await bridge.getSecretStorage();
    if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
      await bridge.acceptPlainTextSecretStorage();
    }
    await bridge.setAgentsEnabled(true);
    const connected = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [allShared],
      propose: true,
    });
    return connected.launch;
  }, ALL_SHARED_ID);
}

/** Reads the newest waiting request handed to Claude Code over its MCP connection. */
async function readWaitingRequest(launch: AgentLaunch): Promise<{
  mindId: string | null;
  title: string;
  request: string;
}> {
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const read = await agent.callTool({ name: "read_request", arguments: {} });
    expect(read.isError ?? false).toBe(false);
    return read.structuredContent as { mindId: string | null; title: string; request: string };
  } finally {
    await agent.close();
  }
}

interface Setup {
  app: Awaited<ReturnType<typeof launchApp>>["app"];
  window: Page;
  launch: AgentLaunch | null;
}

/** The app with the User's own AI connected (by default), a new Mind, and the files added and read. */
async function setUp({
  files,
  ownAi = true,
  language = "en",
  mind = true,
}: {
  files: { name: string; bytes: Uint8Array | Buffer }[];
  ownAi?: boolean;
  language?: "en" | "zh-CN";
  mind?: boolean;
}): Promise<Setup> {
  const paths: string[] = [];
  for (const file of files) {
    const path = join(sources, file.name);
    await writeFile(path, file.bytes);
    paths.push(path);
  }
  const { app, window } = await launchApp(dataDir, { home });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  const launch = ownAi ? await connectClaudeCode(window) : null;
  await setLanguage(window, language);
  await addDocuments(window, paths);
  await expectReadyDocuments(window, paths.length);
  if (mind) {
    await newMind(window);
    await window.keyboard.type("Ranges");
  }
  return { app, window, launch };
}

/** Opens the Document beside the active Mind. */
async function openDocument(window: Page, name: RegExp | string): Promise<void> {
  await openDocumentBeside(window, name);
}

const cell = (window: Page, reference: string) =>
  window.getByTestId("viewer-grid").locator(`td[data-ref="${reference}"]`);

/** Drags from one cell to another, as selecting a range of cells does. */
async function dragCells(window: Page, from: string, to: string): Promise<void> {
  const target = cell(window, to);
  await expect(target).toBeVisible();
  await motionSettled(window);
  const start = await cell(window, from).boundingBox();
  const end = await target.boundingBox();
  if (!start || !end) throw new Error("A cell to select isn't in view.");
  await window.mouse.move(start.x + 6, start.y + 6, { steps: 4 });
  await window.mouse.down();
  await window.mouse.move(end.x + end.width - 6, end.y + end.height - 6, { steps: 12 });
  await window.mouse.up();
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
}

/** Turns on area selection via the header button when shown, or the Document's ⋯ menu when folded. */
async function startArea(window: Page): Promise<void> {
  const button = window.getByTestId("viewer-area-select").last();
  if (await button.isVisible()) {
    await pointAndClick(window, button);
  } else {
    await pointAndClick(window, window.getByTestId("document-file-menu").last());
    await pointAndClick(window, window.getByTestId("viewer-menu-area-select").last());
  }
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** Draws the rectangle over part of a page of the viewer, the area mode already on. */
async function dragAreaOver(
  window: Page,
  page: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const unit = window
    .getByTestId("viewer")
    .locator(`[data-area-unit="${page}"], [data-area-unit=""], .viewer-text-page`)
    .first();
  await expect(unit).toBeVisible();
  await motionSettled(window);
  const box = await unit.boundingBox();
  if (!box) throw new Error("The page isn't in view.");
  const at = (point: { x: number; y: number }) => ({
    x: box.x + box.width * point.x,
    y: box.y + box.height * point.y,
  });
  const start = at(from);
  const end = at(to);
  await window.mouse.move(start.x, start.y, { steps: 4 });
  await window.mouse.down();
  await window.mouse.move(end.x, end.y, { steps: 12 });
  await window.mouse.up();
}

/** Draws an area over part of a page and waits for the ask handoff count to rise by one. */
async function dragArea(
  app: Setup["app"],
  window: Page,
  page: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const before = (await urlsOpened(app)).length;
  await motionSettled(window);
  await startArea(window);
  await dragAreaOver(window, page, from, to);
  await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(before + 1);
}

/** Draws an area from the top left of `first` to the bottom right of `last`. */
async function dragAreaAcross(
  app: Setup["app"],
  window: Page,
  first: Locator,
  last: Locator,
): Promise<void> {
  const before = (await urlsOpened(app)).length;
  await motionSettled(window);
  await startArea(window);
  await motionSettled(window);
  const start = await first.boundingBox();
  const end = await last.boundingBox();
  if (!start || !end) throw new Error("The words to draw the area over aren't in view.");
  await window.mouse.move(start.x + 1, start.y + 1, { steps: 4 });
  await window.mouse.down();
  await window.mouse.move(end.x + end.width - 1, end.y + end.height - 1, { steps: 12 });
  await window.mouse.up();
  await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(before + 1);
}

test("Add to note puts the range in the note as a table, and Copy gives TSV with the header row", async () => {
  const { app, window } = await setUp({
    files: [{ name: "Revenue.xlsx", bytes: REVENUE }],
    ownAi: false,
  });
  try {
    await openDocument(window, /Revenue/);
    await dragCells(window, "B12", "E14");

    const copied = await stubClipboard(window);
    await pointAndClick(window, window.getByTestId("viewer-selection-add"));
    const table = window
      .locator('[data-testid="mind-pane"]:visible')
      .locator(".mind-editor table")
      .first();
    await expect(table).toBeVisible();
    await expect(table.locator("th").first()).toHaveText("Q1");
    await expect(table).toContainText("1431");
    const citation = window
      .locator('[data-testid="mind-pane"]:visible')
      .getByTestId("citation-chip")
      .first();
    await expect(citation).toHaveAttribute("data-check", "found");
    await expect(citation).toHaveAttribute("aria-label", /rows 12–14/);

    await openDocument(window, /Revenue/);
    await dragCells(window, "B12", "E14");
    await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
    await expect(window.getByTestId("copied-line")).toContainText(
      "Copied as TSV, with its citation",
    );
    const lines = (await copied())["text/plain"]?.split("\n") ?? [];
    expect(lines.slice(0, 4)).toEqual([
      "Q1\tQ2\tQ3\t9 months",
      "1431\t1452\t1470\t4353",
      "352\t361\t329\t1042",
      "99\t97\t92\t288",
    ]);
    expect(lines).toContain("Sources");
    expect(lines.at(-1)).toMatch(/\[1\] Revenue, rows 12–14/);
  } finally {
    await app.close();
  }
});

test("copying a range escapes its cells and pastes back as a Citation", async () => {
  const { app, window } = await setUp({
    files: [{ name: "Cells.xlsx", bytes: ESCAPING }],
    ownAi: false,
  });
  try {
    await openDocument(window, /Cells/);
    const copied = await stubClipboard(window);
    await dragCells(window, "A1", "B2");
    await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
    await expect(window.getByTestId("copied-line")).toContainText(
      "Copied as TSV, with its citation",
    );

    const stored = await copied();
    const html = stored["text/html"] ?? "";
    expect(html).toContain("<table");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("Cells");

    expect(html).toContain("border: 1px solid");
    expect(html).not.toContain("data-");

    // Pasted into a Note, it comes back as a table with its Citation: the schema and footnotes, as
    // Copy with citation does for words.
    const editor = window.locator('[data-testid="mind-pane"]:visible').getByTestId("mind-editor");
    await editor.click();
    await window.evaluate((parts) => {
      const pane = [...document.querySelectorAll<HTMLElement>('[data-testid="mind-pane"]')].find(
        (each) => each.getBoundingClientRect().width > 0,
      );
      const target = pane?.querySelector<HTMLElement>('[data-testid="mind-editor"]');
      if (!target) throw new Error("The Note isn't open.");
      const data = new DataTransfer();
      for (const [type, value] of Object.entries(parts)) data.setData(type, value);
      (document.activeElement ?? target).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, stored);

    const note = window.locator('[data-testid="mind-pane"]:visible');
    await expect(note.locator(".mind-editor table").first()).toContainText("<b>x</b>");
    await expect(note.getByTestId("citation-chip").first()).toHaveAttribute("data-check", "found");
    await expect(note.getByTestId("citation-chip").first()).toHaveAttribute(
      "aria-label",
      /rows 1–2/,
    );
  } finally {
    await app.close();
  }
});

test("sheet ranges hand their checked rows to the User's own AI, including CSV without a sheet name and a header below row 10", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const csv = "Region,Q1,Q2\nNorth,120,150\nSouth,80,91\nEast,60,72\n";
  const { app, window, launch } = await setUp({
    files: [
      { name: "Revenue.xlsx", bytes: REVENUE },
      { name: "Sales.csv", bytes: Buffer.from(csv) },
      { name: "Late.xlsx", bytes: LATE_HEADER },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // Excel range: checked rows 12–14 with row names and values handed to the User's own AI.
    await openDocument(window, /Revenue/);
    await dragCells(window, "B12", "E14");
    await expect(window.getByTestId("viewer-selection-size")).toHaveText("3 rows × 4 columns");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect(window.getByTestId("copied-line")).toHaveText(
      "Opened Claude Code with your request typed. Send it there.",
    );
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    expect(typedIn((await urlsOpened(app))[0])).toContain("“Revenue”");
    const revenueReq = await readWaitingRequest(launch);
    expect(revenueReq.title).toBe("Revenue");
    expect(revenueReq.request).toContain("(Revenue, rows 12–14)");
    expect(revenueReq.request).toContain("Stores");
    expect(revenueReq.request).toContain("1431");
    expect(revenueReq.request).toContain("Online");

    // CSV range: cited to rows without a sheet name.
    await openDocument(window, /Sales/);
    await dragCells(window, "B2", "C3");
    await expect(window.getByTestId("viewer-selection-size")).toHaveText("2 rows × 2 columns");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(2);
    const csvReq = await readWaitingRequest(launch);
    expect(csvReq.title).toBe("Sales");
    expect(csvReq.request).toContain("(rows 2–3)");
    expect(csvReq.request).toContain("120");

    // Sheet header below row 10: comes with the range into the note table and checks cleanly on Ask.
    await openDocument(window, /Late/);
    await dragCells(window, "A14", "B14");
    await pointAndClick(window, window.getByTestId("viewer-selection-add"));
    const note = window.locator('[data-testid="mind-pane"]:visible');
    const table = note.locator(".mind-editor table").first();
    await expect(table).toContainText("Name");
    await expect(table).toContainText("Value");
    await expect(table).toContainText("A");
    await expect(note.getByTestId("citation-chip").first()).toHaveAttribute("data-check", "found");

    await openDocument(window, /Late/);
    await dragCells(window, "A14", "B14");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(3);
    const lateReq = await readWaitingRequest(launch);
    expect(lateReq.request).toContain("(Late, row 14)");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("sheet ranges across a block edge or starting at the header are found, and three blocks of rows are refused in rows' words", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const LONG = xlsxOf([
    {
      name: "Long",
      rows: [
        ["Ref", "Value"],
        ...Array.from({ length: 220 }, (_, at) => [`R${at + 1}`, String(at + 1)]),
      ],
    },
  ]);
  const { app, window, launch } = await setUp({
    files: [
      { name: "Wide.xlsx", bytes: WIDE },
      { name: "Long.xlsx", bytes: LONG },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // Across a block edge: found, not refused.
    await openDocument(window, /Wide/);
    await dragCells(window, "B2", "B20");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    const acrossReq = await readWaitingRequest(launch);
    expect(acrossReq.request).toContain("(Wide, rows 2–20)");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // Starting at the sheet's header row: found.
    await dragCells(window, "A1", "B5");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(2);
    const headerReq = await readWaitingRequest(launch);
    expect(headerReq.request).toContain("(Wide, rows 1–5)");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // Three blocks of rows: refused in rows' words, not pages', and nothing handed off.
    await openDocument(window, /Long/);
    await pointAndClick(window, cell(window, "B2"));
    await window.getByTestId("viewer-grid").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(cell(window, "B221")).toBeVisible();
    await window.keyboard.down("Shift");
    await pointAndClick(window, cell(window, "B221"));
    await window.keyboard.up("Shift");
    await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect(window.getByTestId("error-notice")).toContainText(
      "A Citation covers two blocks of rows of a sheet at most. Select fewer rows.",
    );
    expect(await urlsOpened(app)).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test("the keys select cells and reach the range's menu, and ⌘K has its actions", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [{ name: "Revenue.xlsx", bytes: REVENUE }],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await openDocument(window, /Revenue/);
    await pointAndClick(window, cell(window, "B12"));
    await window.keyboard.press("ArrowRight");
    await window.keyboard.press("Shift+ArrowRight");
    await window.keyboard.press("ControlOrMeta+/");
    await expect(window.getByTestId("viewer-selection-size")).toHaveText("1 row × 2 columns");
    await expect(window.getByTestId("viewer-selection-ask")).toBeFocused();
    await window.keyboard.press("ArrowDown");
    await expect(window.getByTestId("viewer-selection-add")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("these cells");
    const askItem = paletteFound(window).filter({ hasText: "Ask about these cells" });
    await expect(askItem).toHaveCount(1);
    await expect(
      paletteFound(window).filter({ hasText: "Copy these cells with their citation" }),
    ).toHaveCount(1);
    await pointAndClick(window, askItem);

    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    const req = await readWaitingRequest(launch);
    expect(req.request).toContain("(Revenue, row 12)");
  } finally {
    await app.close();
  }
});

test("a slide offers Ask about this slide on hover, and both worded and bare slides hand off to the User's own AI", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Board pack.pptx", bytes: DECK },
      { name: "Charts.pptx", bytes: BARE_DECK },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await openDocument(window, /Board pack/);
    const slide = window.getByTestId("viewer-slide").first();
    await slide.hover();
    const ask = slide.getByTestId("viewer-slide-ask");
    await expect(ask).toHaveText("Ask about this slide");
    await pointAndClick(window, ask);

    await expect(window.getByTestId("copied-line")).toHaveText(
      "Opened Claude Code with your request typed. Send it there.",
    );
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    expect(typedIn((await urlsOpened(app))[0])).toContain("“Board pack”");
    expect(typedIn((await urlsOpened(app))[0])).toContain("Q3 at a glance");
    const slideReq = await readWaitingRequest(launch);
    expect(slideReq.title).toBe("Board pack");
    expect(slideReq.request).toContain("(slide 1)");
    expect(slideReq.request).toContain("Q3 at a glance");

    // A bare slide with no words captures cleanly and hands the deck off with no error.
    await openDocument(window, /Charts/);
    const bareSlide = window.getByTestId("viewer-slide").first();
    await bareSlide.hover();
    await pointAndClick(window, bareSlide.getByTestId("viewer-slide-ask"));
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(2);
    expect(typedIn((await urlsOpened(app))[1])).toContain("“Charts”");
    const bareReq = await readWaitingRequest(launch);
    expect(bareReq.title).toBe("Charts");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("an area over a PDF chart or picture hands off to the User's own AI, by toolbar and by Alt-drag", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Chart.pdf", bytes: buildPdf([CHART]) },
      { name: "Picture.pdf", bytes: buildPdf([PICTURE]) },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await openDocument(window, /Chart/);
    await expect(window.getByTestId("viewer").locator(".textLayer")).toContainText("Northwind");
    // Cursor switches to progress while the picture is taken, then back to text.
    await window.getByTestId("viewer").evaluate((viewer) => {
      const seen: string[] = [];
      (globalThis as unknown as { cursorStyles: string[] }).cursorStyles = seen;
      const read = () => {
        const span = viewer.querySelector<HTMLElement>(".textLayer span");
        seen.push(span ? getComputedStyle(span).cursor : getComputedStyle(viewer).cursor);
      };
      read();
      new MutationObserver(read).observe(viewer, { attributes: true, attributeFilter: ["class"] });
    });

    await dragArea(app, window, 1, { x: 0.1, y: 0.15 }, { x: 0.9, y: 0.55 });
    await expect(window.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "false");
    const cursors = await window.evaluate(
      () => (globalThis as unknown as { cursorStyles: string[] }).cursorStyles,
    );
    expect(cursors[0]).toBe("text");
    expect(cursors).toContain("progress");
    expect(cursors.at(-1)).toBe("text");

    const chartReq = await readWaitingRequest(launch);
    expect(chartReq.title).toBe("Chart");
    expect(chartReq.request).toContain("(p. 1)");
    expect(chartReq.request).toContain("Northwind 34.0");

    // Viewer header controls fit inside the header beside a Note.
    const header = await window.getByTestId("viewer-header").boundingBox();
    const menu = await window
      .getByTestId("viewer-header")
      .getByTestId("document-file-menu")
      .boundingBox();
    if (!header || !menu) throw new Error("The viewer's header isn't in view.");
    expect(menu.x + menu.width).toBeLessThanOrEqual(header.x + header.width);

    // Alt-drag picks an area without toggling the header's button.
    await window.keyboard.down("Alt");
    await dragAreaOver(window, 1, { x: 0.1, y: 0.15 }, { x: 0.9, y: 0.55 });
    await window.keyboard.up("Alt");
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(2);
    await expect(window.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "false");
    const altReq = await readWaitingRequest(launch);
    expect(altReq.request).toContain("(p. 1)");
    expect(altReq.request).toContain("Northwind 34.0");

    // Pure picture area: finishes cleanly and hands the Document off without error.
    await openDocument(window, /Picture/);
    await dragArea(app, window, 1, { x: 0.3, y: 0.3 }, { x: 0.7, y: 0.6 });
    await expect(window.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "false");
    const pictureReq = await readWaitingRequest(launch);
    expect(pictureReq.title).toBe("Picture");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // ⌘K turns it on as the button does, and Esc stops it.
    const area = window.getByTestId("viewer-area-select");
    await runCommand(window, "viewer.area.select", "Select an area as a figure");
    await expect(area).toHaveAttribute("aria-pressed", "true");
    await window.keyboard.press("Escape");
    await expect(area).toHaveAttribute("aria-pressed", "false");
  } finally {
    await app.close();
  }
});

test("the keyboard picks a page, an arrow-sized region, or a zoomed page's visible part as an area", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Chart.pdf", bytes: buildPdf([CHART]) },
      { name: "Zoom.pdf", bytes: buildPdf([CHART, { lines: ["Second page"] }]) },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await openDocument(window, /Chart/);
    await expect(window.getByTestId("viewer").locator(".textLayer")).toContainText("Northwind");

    // Enter takes the page in view.
    await startArea(window);
    await window.keyboard.press("Enter");
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(1);
    const fullPageReq = await readWaitingRequest(launch);
    expect(fullPageReq.request).toContain("(p. 1)");
    expect(fullPageReq.request).toContain("Northwind 34.0");

    // Arrows make part of the page, smaller than the full page, and Enter takes it.
    await startArea(window);
    await window.keyboard.press("ArrowRight");
    const drawing = window.getByTestId("viewer-area-drawing");
    await expect(drawing).toBeVisible();
    await window.keyboard.press("Shift+ArrowDown");
    const drawnBox = await drawing.boundingBox();
    const pageBox = await window
      .getByTestId("viewer")
      .locator('[data-area-unit="1"]')
      .first()
      .boundingBox();
    if (!drawnBox || !pageBox) throw new Error("The drawn region isn't in view.");
    expect(drawnBox.width).toBeLessThan(pageBox.width * 0.9);
    await window.keyboard.press("Enter");
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(2);
    const partialReq = await readWaitingRequest(launch);
    expect(partialReq.title).toBe("Chart");

    // A zoomed page wider than its scroller captures only the part in view without error.
    await openDocument(window, /Zoom/);
    await expect(window.getByTestId("viewer").locator(".textLayer").first()).toContainText(
      "Northwind",
    );
    for (let step = 0; step < 4; step++) await window.getByTestId("pdf-zoom-in").click();
    const scroller = await window.getByTestId("pdf-scroller").boundingBox();
    const zoomedPage = await window
      .getByTestId("viewer")
      .locator('[data-area-unit="1"]')
      .first()
      .boundingBox();
    if (!scroller || !zoomedPage) throw new Error("The zoomed page isn't in view.");
    expect(zoomedPage.width).toBeGreaterThan(scroller.width + 20);

    await startArea(window);
    await window.keyboard.press("Enter");
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(3);
    const zoomReq = await readWaitingRequest(launch);
    expect(zoomReq.title).toBe("Zoom");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("an area over a turned PDF page, a wide Fit-width page, a Word page, and a slide cites its exact place", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const report = docxOf([
    { text: "Field report", heading: 1 },
    { text: "The river rose 0.4 metres in March, the highest this year." },
  ]);
  const { app, window, launch } = await setUp({
    files: [
      { name: "Ledger.pdf", bytes: TURNED_AND_WIDE },
      { name: "Field report.docx", bytes: report },
      { name: "Board pack.pptx", bytes: DECK },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await openDocument(window, /Ledger/);
    const viewer = window.getByTestId("viewer");
    let asked = 0;
    for (const [page, words] of [
      [2, "Berth 7 rotated total 1,204"],
      [3, "Right edge total 4,812"],
    ] as const) {
      await window.getByTestId("pdf-page-number").fill(String(page));
      await window.getByTestId("pdf-page-number").press("Enter");
      const span = viewer
        .locator(`[data-page-number="${page}"] .textLayer span`)
        .filter({ hasText: words })
        .first();
      await expect(span).toBeInViewport();
      await motionSettled(window);
      await startArea(window);
      const box = await span.boundingBox();
      if (!box) throw new Error("The words aren't in view.");
      const drawn = { x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 };
      await window.mouse.move(drawn.x, drawn.y, { steps: 4 });
      await window.mouse.down();
      await window.mouse.move(drawn.x + drawn.width, drawn.y + drawn.height, { steps: 12 });
      await window.mouse.up();
      asked++;
      await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(asked);
      const req = await readWaitingRequest(launch);
      expect(req.request).toContain(`(p. ${page})`);
      expect(req.request).toContain(words);
    }

    // Word page area: cited to its section heading.
    await openDocument(window, /Field report/);
    const words = window.getByTestId("viewer-docx").locator("section.docx p");
    await expect(words.filter({ hasText: "0.4 metres" })).toBeVisible();
    await dragAreaAcross(
      app,
      window,
      words.filter({ hasText: "Field report" }),
      words.filter({ hasText: "0.4 metres" }),
    );
    const wordReq = await readWaitingRequest(launch);
    expect(wordReq.request).toContain("§ Field report");
    expect(wordReq.request).toContain("0.4 metres");

    // Slide area: cited to slide 1.
    await openDocument(window, /Board pack/);
    await expect(window.getByTestId("viewer-slide").first()).toContainText("Q3 at a glance");
    await dragArea(app, window, 1, { x: 0.05, y: 0.08 }, { x: 0.7, y: 0.35 });
    const slideAreaReq = await readWaitingRequest(launch);
    expect(slideAreaReq.request).toContain("(slide 1)");
    expect(slideAreaReq.request).toContain("Q3 at a glance");
  } finally {
    await app.close();
  }
});

test("an area of a Markdown file cites its heading, its paragraph when unheaded, and a picture area's own section", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const survey = [
    "# Survey",
    "",
    "The site map shows four gauges along the estuary.",
    "The river rose 0.4 metres in March, the highest this year.",
    "",
  ].join("\n");
  const unheaded = "The river rose 0.4 metres in March, the highest this year.\n";
  const rivers = [
    "# One",
    "",
    "The first river rose 0.1 metres.",
    "",
    "# Two",
    "",
    "The second river rose 0.9 metres.",
    "",
  ].join("\n");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Survey.md", bytes: Buffer.from(survey) },
      { name: "Notes.md", bytes: Buffer.from(unheaded) },
      { name: "Rivers.md", bytes: Buffer.from(rivers) },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // Markdown with heading: cites § Survey.
    await openDocument(window, /Survey/);
    await expect(window.getByTestId("viewer").locator(".viewer-text-page")).toContainText(
      "four gauges",
    );
    await dragArea(app, window, 1, { x: 0.1, y: 0.35 }, { x: 0.9, y: 0.75 });
    const surveyReq = await readWaitingRequest(launch);
    expect(surveyReq.request).toContain("§ Survey");
    expect(surveyReq.request).toContain("four gauges");

    // Unheaded Markdown: words cite ¶ 1; blank area hands off cleanly with no error.
    await openDocument(window, /Notes/);
    await expect(window.getByTestId("viewer").locator(".viewer-text-page")).toContainText(
      "0.4 metres",
    );
    await dragArea(app, window, 1, { x: 0.1, y: 0.1 }, { x: 0.9, y: 0.5 });
    const paraReq = await readWaitingRequest(launch);
    expect(paraReq.request).toContain("¶\u00a01");
    expect(paraReq.request).toContain("0.4 metres");

    await dragArea(app, window, 1, { x: 0.1, y: 0.7 }, { x: 0.9, y: 0.95 });
    const blankReq = await readWaitingRequest(launch);
    expect(blankReq.title).toBe("Notes");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // Picture area beside the second section of a headed file: cites § Two, not § One.
    await openDocument(window, /Rivers/);
    await expect(window.getByTestId("viewer").locator(".viewer-text-page")).toContainText(
      "0.9 metres",
    );
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("Highlight an area");
    await pointAndClick(
      window,
      window.getByTestId("palette").locator('[data-key="command:viewer.area.highlight"]'),
    );
    await expect(window.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "true");
    await dragAreaOver(window, 1, { x: 0.9, y: 0.88 }, { x: 0.99, y: 0.97 });
    await expect(window.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "false");

    const more = window.getByTestId("viewer").getByTestId("document-file-menu").first();
    await more.focus();
    await window.keyboard.press("Enter");
    await pointAndClick(window, window.getByTestId("document.showAnnotations").first());
    const panel = window.getByTestId("annotations-panel");
    await expect(panel).toBeVisible();
    const row = panel.getByTestId("annotation-row").first();
    await expect(row).toContainText("§ Two");
    await expect(row).not.toContainText("§ One");
  } finally {
    await app.close();
  }
});

test("opening a Document at a cited area outlines the region it cites", async () => {
  const { app, window } = await setUp({
    files: [{ name: "Chart.pdf", bytes: buildPdf([CHART]) }],
    ownAi: false,
  });
  try {
    const documentId = await documentIdOf(window, "Chart");
    await openDocumentAt(window, {
      documentId,
      pageFrom: 1,
      pageTo: 1,
      area: { x: 0.1, y: 0.15, width: 0.8, height: 0.4 },
    });
    await expect(window.getByTestId("viewer").locator(".textLayer")).toContainText("Northwind");

    const region = window.getByTestId("viewer-area-region");
    await expect(region).toBeVisible();
    const page = await window
      .getByTestId("viewer")
      .locator('[data-area-unit="1"]')
      .first()
      .boundingBox();
    const box = await region.boundingBox();
    if (!page || !box) throw new Error("The region isn't drawn.");
    expect(box.x).toBeGreaterThanOrEqual(page.x - 1);
    expect(box.y).toBeGreaterThanOrEqual(page.y - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(page.x + page.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(page.y + page.height + 1);
    expect(box.width).toBeLessThan(page.width * 0.95);
  } finally {
    await app.close();
  }
});

test("中文：表格区域、幻灯片与区域选择在中文下可用并把已核对的位置交给用户的 AI", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Revenue.xlsx", bytes: REVENUE },
      { name: "Board pack.pptx", bytes: DECK },
      { name: "Chart.pdf", bytes: buildPdf([CHART]) },
      { name: "Picture.pdf", bytes: buildPdf([PICTURE]) },
    ],
    language: "zh-CN",
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // Sheet: no area control; size, Ask, Add to note (table), Copy (TSV) all in Chinese.
    await openDocument(window, /Revenue/);
    await expect(window.getByTestId("viewer-area-select")).toHaveCount(0);
    await dragCells(window, "B12", "E14");
    await expect(window.getByTestId("viewer-selection-size")).toHaveText("3 行 × 4 列");
    await expect(window.getByTestId("viewer-selection-ask")).toContainText("就此提问");
    await expect(window.getByTestId("viewer-selection-add")).toHaveText("添加到笔记");
    await pointAndClick(window, window.getByTestId("viewer-selection-ask"));
    await expect(window.getByTestId("copied-line")).toHaveText(
      "已打开 Claude Code，请求已填好，在那里发送即可。",
    );
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    const sheetReq = await readWaitingRequest(launch);
    expect(sheetReq.request).toContain("Revenue，第 12–14 行");

    const copied = await stubClipboard(window);
    await dragCells(window, "B12", "E14");
    await pointAndClick(window, window.getByTestId("viewer-selection-add"));
    const note = window.locator('[data-testid="mind-pane"]:visible');
    await expect(note.locator(".mind-editor table th").first()).toHaveText("Q1");
    const citation = note.getByTestId("citation-chip").first();
    await expect(citation).toHaveAttribute("data-check", "found");
    await expect(citation).toHaveAttribute("aria-label", /第 12–14 行/);

    await openDocument(window, /Revenue/);
    await dragCells(window, "B12", "E14");
    await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
    await expect(window.getByTestId("copied-line")).toContainText("已复制为 TSV，含引用");
    const lines = (await copied())["text/plain"]?.split("\n") ?? [];
    expect(lines[0]).toBe("Q1\tQ2\tQ3\t9 months");
    expect(lines[1]).toBe("1431\t1452\t1470\t4353");
    expect(lines).toContain("来源");

    // Slide & area menu label in Chinese.
    await openDocument(window, /Board pack/);
    await pointAndClick(window, window.getByTestId("document-file-menu").last());
    await expect(window.getByTestId("viewer-menu-area-select")).toContainText("选择区域");
    await window.keyboard.press("Escape");
    const slide = window.getByTestId("viewer-slide").first();
    await slide.hover();
    const askSlide = slide.getByTestId("viewer-slide-ask");
    await expect(askSlide).toHaveText("就这张幻灯片提问");
    await pointAndClick(window, askSlide);
    await expect.poll(() => urlsOpened(app)).toHaveLength(2);
    const slideReq = await readWaitingRequest(launch);
    expect(slideReq.request).toContain("第 1 张幻灯片");
    expect(slideReq.request).toContain("Q3 at a glance");

    // Chart area & picture area in Chinese.
    await openDocument(window, /Chart/);
    await expect(window.getByTestId("viewer").locator(".textLayer")).toContainText("Northwind");
    await dragArea(app, window, 1, { x: 0.1, y: 0.15 }, { x: 0.9, y: 0.55 });
    const chartReq = await readWaitingRequest(launch);
    expect(chartReq.request).toContain("第 1 页");
    expect(chartReq.request).toContain("Northwind 34.0");

    await openDocument(window, /Picture/);
    await dragArea(app, window, 1, { x: 0.3, y: 0.3 }, { x: 0.7, y: 0.6 });
    const picReq = await readWaitingRequest(launch);
    expect(picReq.title).toBe("Picture");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("concurrent slide and area captures both complete and hand off in order", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, launch } = await setUp({
    files: [
      { name: "Charts.pptx", bytes: BARE_DECK },
      { name: "Chart.pdf", bytes: buildPdf([CHART]) },
    ],
  });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // Trigger slide 2's ask in the same turn while slide 1's picture capture is in flight.
    await openDocument(window, /Charts/);
    const slides = window.getByTestId("viewer-slide");
    await expect(slides).toHaveCount(2);
    await expect(slides.nth(0)).toBeVisible();
    await expect(slides.nth(1)).toBeVisible();

    await window.evaluate(() => {
      const buttons = document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="viewer-slide-ask"]',
      );
      if (buttons.length < 2) throw new Error("Both slide ask buttons must be mounted.");
      buttons[0]?.click();
      buttons[1]?.click();
    });
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(2);
    const slideUrls = await urlsOpened(app);
    expect(typedIn(slideUrls[0])).toContain("“Charts”");
    expect(typedIn(slideUrls[1])).toContain("“Charts”");
    expect(typedIn(slideUrls[1])).toContain("Cash and the final dividend");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await readWaitingRequest(launch);
    await readWaitingRequest(launch);

    // Release the first Alt-drag and immediately start a second while the first capture is in flight.
    await openDocument(window, /Chart/);
    await expect(window.getByTestId("viewer").locator(".textLayer")).toContainText("Northwind");
    await motionSettled(window);

    await window.evaluate(() => {
      const viewer = document.querySelector<HTMLElement>('[data-testid="viewer"]');
      const unit = viewer?.querySelector<HTMLElement>('[data-area-unit="1"]');
      if (!viewer || !unit) throw new Error("The page isn't in view.");
      const box = unit.getBoundingClientRect();
      const drag = (from: [number, number], to: [number, number], pointerId: number) => {
        const startX = box.left + box.width * from[0];
        const startY = box.top + box.height * from[1];
        const endX = box.left + box.width * to[0];
        const endY = box.top + box.height * to[1];
        unit.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            altKey: true,
            pointerId,
            clientX: startX,
            clientY: startY,
          }),
        );
        viewer.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            cancelable: true,
            button: 0,
            altKey: true,
            pointerId,
            clientX: endX,
            clientY: endY,
          }),
        );
        viewer.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            button: 0,
            altKey: true,
            pointerId,
            clientX: endX,
            clientY: endY,
          }),
        );
      };
      drag([0.1, 0.25], [0.85, 0.4], 1);
      drag([0.1, 0.4], [0.85, 0.55], 2);
    });

    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(4);
    const secondArea = await readWaitingRequest(launch);
    const firstArea = await readWaitingRequest(launch);
    expect(firstArea.request).toContain("(p. 1)");
    expect(secondArea.request).toContain("(p. 1)");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("a wordless slide capture succeeds at fractional page zoom and with docked DevTools", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window } = await setUp({ files: [{ name: "Charts.pptx", bytes: BARE_DECK }] });
  try {
    await openDocument(window, /Charts/);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.15);
    });
    await expect
      .poll(() => window.evaluate(() => globalThis.devicePixelRatio))
      .toBeGreaterThan(1.1);
    await motionSettled(window);

    const slide = window.getByTestId("viewer-slide").first();
    await slide.hover();
    await pointAndClick(window, slide.getByTestId("viewer-slide-ask"));
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(1);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // Reset zoom, then verify with docked DevTools (Windows opens DevTools detached with titleBarOverlay).
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1);
    });
    await runCommand(window, "viewer.slide.ask", "Ask about this slide");
    await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(2);
    if (process.platform !== "win32") {
      const fullWidth = await window.evaluate(() => globalThis.innerWidth);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.openDevTools({
          mode: "right",
          activate: false,
        });
      });
      await expect
        .poll(() => window.evaluate(() => globalThis.innerWidth), { timeout: 10_000 })
        .toBeLessThan(fullWidth - 100);
      await motionSettled(window);
      try {
        await slide.hover();
        await pointAndClick(window, slide.getByTestId("viewer-slide-ask"));
        await expect.poll(() => urlsOpened(app), { timeout: 15_000 }).toHaveLength(3);
        await expect(window.getByTestId("error-notice")).toHaveCount(0);
      } finally {
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.webContents.closeDevTools();
        });
      }
    }
  } finally {
    await app.close();
  }
});
