/**
 * Pages whose text is there to see and was lost all the same (#5038): lines under a red or blue stamp, and
 * a PDF whose fonts don't say which characters they draw.
 */
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { expect, onTestFinished, test } from "vitest";
import { CITATION_NODE, type Core, DATABASE_FILE, type TextRecognizer } from "../../src/core";
import { SCAN_CURRENT_SINCE } from "../../src/core/documents/processing";
import { createFakeTextRecognizer, type FakeScanLine } from "../../src/core/documents/scan/fake";
import { lossOf } from "../../src/core/documents/scan/lostText";
import { openDatabase } from "../../src/core/storage";
import type { UnitLabel } from "../../src/shared/units";
import { captureLog } from "../helpers/agents";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

const WIDTH = 1240;
const HEIGHT = 1754;

/** The box of the page's nth line, from `from` to `to` across it, as fractions of the page. */
const box = (line: number, from = 0.1, to = 0.9): number[] => {
  const [top, bottom] = [0.1 + line * 0.05, 0.125 + line * 0.05];
  return [from, top, to, top, to, bottom, from, bottom];
};
const at = (line: number, text: string, from?: number, to?: number): FakeScanLine => ({
  text,
  quad: box(line, from, to),
});

interface Ink {
  line: number;
  from?: number;
  to?: number;
  color?: string;
}

/** A pen's line, red unless said, across a line's box, `down` its height from 0 to 1. */
interface Pen {
  line: number;
  from: number;
  to: number;
  down: number;
  width: number;
  color?: string;
}

const RED_STAMP = "rgba(200, 30, 34, 0.8)";
const BLUE_STAMP = "rgba(38, 62, 176, 0.8)";

/** A sheet with a bar of ink where each line stands, and a round stamp over lines 2 and 3. */
function sheet(
  ink: readonly Ink[],
  stamp: string | null = RED_STAMP,
  pen: readonly Pen[] = [],
): Buffer {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext("2d");
  context.fillStyle = "#f7f5ef";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  for (const { line, from = 0.1, to = 0.9, color = "#1a1a1a" } of ink) {
    const [, top = 0, , , , bottom = 0] = box(line);
    context.fillStyle = color;
    context.fillRect(
      from * WIDTH,
      (top + 0.008) * HEIGHT,
      (to - from) * WIDTH,
      (bottom - top - 0.016) * HEIGHT,
    );
  }
  for (const { line, from, to, down, width, color = "rgb(205, 40, 45)" } of pen) {
    const [, top = 0, , , , bottom = 0] = box(line);
    context.fillStyle = color;
    context.fillRect(
      from * WIDTH,
      (top + (bottom - top) * down) * HEIGHT - width / 2,
      (to - from) * WIDTH,
      width,
    );
  }
  if (stamp) {
    context.strokeStyle = stamp;
    context.lineWidth = 10;
    context.beginPath();
    context.arc(0.4 * WIDTH, 0.235 * HEIGHT, 90, 0, 7);
    context.stroke();
  }
  return canvas.toBuffer("image/jpeg", 90);
}

/** A recognizer that reads `looks[0]` at its first look at a picture, `looks[1]` at its second. */
function looking(...looks: FakeScanLine[][]) {
  const read: number[] = [];
  let wait: Promise<void> = Promise.resolve();
  const each = looks.map((lines) =>
    createFakeTextRecognizer({ script: { pages: { 1: { lines } } } }),
  );
  const next = async () => {
    await wait;
    const look = each[read.length % each.length] as TextRecognizer;
    read.push(1);
    return look;
  };
  const recognizer: TextRecognizer = {
    async load(files) {
      for (const look of each) await look.load(files);
    },
    read: async (picture, page) => (await next()).read(picture, page),
    async readFile(file, page) {
      const { figurePicture } = await import("../../src/core/documents/scan/picture");
      const { throughColouredInk } = await import("../../src/core/documents/scan/colouredInk");
      const { picture, colouredInk } = await figurePicture(file);
      const lines = await (await next()).read(picture, page);
      return {
        lines: await throughColouredInk(lines, colouredInk, async (without) =>
          (await next()).read(without, page),
        ),
        width: picture.width,
        height: picture.height,
      };
    },
    close() {},
  };
  return {
    read,
    hold() {
      let release = () => {};
      wait = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    options: { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
  };
}

async function add(core: Core, name: string, bytes: Buffer | Uint8Array): Promise<string> {
  const file = await writeSourceFile(await createSourceFolder(), name, bytes);
  const [document] = await addAndProcess(core, [file]);
  return document?.id ?? "";
}

/** The page's text, with ⟦⟧ about each word to doubt. */
function pageOf(dataDir: string, id: string): { text: string; scan: boolean } {
  const [unit] = queryDatabase<{ text: string; label: string | null }>(
    dataDir,
    `SELECT dp.text, dp.label FROM document_pages dp JOIN documents d ON d.id = dp.document_id
     WHERE d.id = ? AND dp.content_hash = d.content_hash AND dp.deleted_at IS NULL`,
    [id],
  );
  const { scan } = JSON.parse(unit?.label ?? "{}") as { scan?: { unsure?: [number, number][] } };
  const text = [...(scan?.unsure ?? [])]
    .reverse()
    .reduce(
      (marked, [from, to]) =>
        `${marked.slice(0, from)}⟦${marked.slice(from, to)}⟧${marked.slice(to)}`,
      unit?.text ?? "",
    );
  return { text, scan: scan !== undefined };
}

async function open(options: Parameters<typeof startCore>[1], dataDir?: string) {
  const folder = dataDir ?? (await createTempDataFolder());
  const core = startCore(folder, options);
  onTestFinished(() => core.close());
  return { core, dataDir: folder };
}

const LEASE: Ink[] = [{ line: 0 }, { line: 1 }, { line: 2 }, { line: 3 }, { line: 4 }];
const HIDDEN = [
  at(0, "Lease of the harbour depot"),
  at(1, "1. The term is ten years."),
  at(4, "4. The rent is reviewed in 2029."),
];

test.each([
  ["red", RED_STAMP],
  ["blue", BLUE_STAMP],
  ["violet", "rgba(104, 52, 168, 0.8)"],
])(
  "a line hidden by a %s stamp is read, in its place, its words under the ink ones to doubt",
  async (_, stamp) => {
    const model = looking(HIDDEN, [
      at(0, "Leese of the harbour depot"),
      at(2, "2. The rent is £18,650 a month."),
      at(3, "3. The deposit is three months' rent."),
    ]);
    const { core, dataDir } = await open(model.options);
    const id = await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE, stamp) }]));
    expect(pageOf(dataDir, id).text).toBe(
      [
        "Lease of the harbour depot",
        "1. The term is ten years.",
        "2. The ⟦rent⟧ ⟦is⟧ £18,650 a month.",
        "3. The ⟦deposit⟧ ⟦is⟧ three months' rent.",
        "4. The rent is reviewed in 2029.",
      ].join("\n"),
    );
    expect(await core.searchPassages("deposit", { mode: "keyword" })).toHaveLength(1);
  },
);

test.each([
  {
    of: "a word the two looks read otherwise is one to doubt, and the first look's stays",
    first: "The rent is £18,660 a month.",
    second: "The rent is £18,650 a month.",
    reads: "The rent is ⟦£18,660⟧ a month.",
  },
  {
    of: "a missing character casts doubt on those beside it",
    first: "月租金为人民币186500元方应于每月1日前支付。",
    second: "月租金为人民币186,500元，乙方应于每月1日前支付。",
    reads: "月租金为人民币186500⟦元⟧⟦方⟧应于每月1日前支付。",
  },
  {
    of: "spaces, commas and grouping are no difference",
    first: "The rent is 18650 monthly payable early.",
    second: "Therent is 18,650 monthly, payable early.",
    reads: "The rent is 18650 monthly payable early.",
  },
  {
    of: "a decimal point is one",
    first: "The rate is 1865 a tonne.",
    second: "The rate is 18.65 a tonne.",
    reads: "The rate is ⟦1865⟧ a tonne.",
  },
])("under a stamp, $of", async ({ first, second, reads }) => {
  const model = looking([at(2, first)], [at(2, second)]);
  const { core, dataDir } = await open(model.options);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: sheet([{ line: 2 }]) }]));
  expect(pageOf(dataDir, id).text).toBe(reads);
});

test("the end of a line the stamp cut off is read", async () => {
  const model = looking(
    [at(2, "The rent is", 0.1, 0.3)],
    [at(2, "The rent is £18,650 a month and falls due early", 0.1, 0.9)],
  );
  const { core, dataDir } = await open(model.options);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: sheet([{ line: 2 }]) }]));
  expect(pageOf(dataDir, id).text).toMatch(
    /^The rent is\s⟦£18,650⟧ ⟦a⟧ month and falls due early$/,
  );
});

const RENT = "The rent is £18,650 a month.";
const RENT_STRUCK = "The rent is ⟦£18,650⟧ a month.";
/** Where the figure stands in a line of RENT, as the model places its characters. */
const FIGURE = { line: 2, from: 0.44, to: 0.65 };

test.each([
  {
    of: "struck out in red pen is one to doubt when the first look reads it",
    pen: { ...FIGURE, down: 0.5, width: 4 },
    looks: [[at(2, RENT)]],
    reads: RENT_STRUCK,
  },
  {
    of: "struck out in red pen is one to doubt when only the second look reads it",
    pen: { ...FIGURE, down: 0.5, width: 9 },
    looks: [[at(0, "Lease")], [at(2, RENT)]],
    reads: `Lease\n${RENT_STRUCK}`,
  },
  {
    of: "struck out in blue pen is one to doubt",
    pen: { ...FIGURE, down: 0.5, width: 4, color: "rgb(40, 60, 190)" },
    looks: [[at(2, RENT)]],
    reads: RENT_STRUCK,
  },
  {
    of: "underlined in red is as sure as before",
    pen: { ...FIGURE, down: 0.95, width: 6 },
    looks: [[at(2, RENT)]],
    reads: RENT,
  },
  {
    of: "in a row shaded red is as sure as before",
    pen: { line: 2, from: 0.05, to: 0.95, down: 0.5, width: 60 },
    looks: [[at(2, RENT)], [at(2, RENT)]],
    reads: RENT,
  },
])("a figure $of", async ({ pen, looks, reads }) => {
  const model = looking(...looks);
  const { core, dataDir } = await open(model.options);
  const print = { line: 2, color: "#1a1a1a" };
  const page = sheet([{ line: 0 }, print], null, [pen]);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: page }]));
  expect(pageOf(dataDir, id).text).toBe(reads);
});

const unsure = (line: FakeScanLine, ...words: string[]): FakeScanLine => ({
  ...(line as { text: string; quad: number[] }),
  unsure: words,
});

test.each([
  {
    of: "keeps the rent the second look is surer of, to compare with the page",
    first: [unsure(at(2, "The rent is ARB@hiRt month."), "ARB@hiRt")],
    second: [at(2, "The rent is £18,650 a month.")],
    reads: "The rent is ⟦£18,650⟧ ⟦a⟧ month.",
  },
  {
    of: "keeps it in Chinese, where the first look cut the line in two",
    first: [
      unsure(at(2, "月租金为国海限公", 0.1, 0.6), "国海限公"),
      at(2, "每月1日前支付。", 0.6, 0.9),
    ],
    second: [at(2, "月租金为186,500元，每月1日前支付。")],
    reads: "月租金为⟦186,500⟧⟦元⟧⟦，⟧ 每月1日前支付。",
  },
  {
    of: "keeps what the first look read when that was surer",
    first: [at(2, "The rent is £18,650 a month.")],
    second: [unsure(at(2, "The rent is E8,65O a month."), "E8,65O")],
    reads: "The rent is ⟦£18,650⟧ a month.",
  },
  {
    of: "never drops a red minus, however unsure the first look was of it",
    first: [unsure(at(2, "The result is -18,650 a month."), "-18,650")],
    second: [at(2, "The result is 18,650 a month.")],
    reads: "The result is ⟦-18,650⟧ a month.",
  },
])("a line under a stamp's letters $of", async ({ first, second, reads }) => {
  for (const color of [RED_STAMP, BLUE_STAMP]) {
    const rest = [at(0, "Lease of the depot"), at(4, "The term is ten years.")];
    const model = looking([...rest, ...first], [...rest, ...second]);
    const { core, dataDir } = await open(model.options);
    const letters = { line: 2, from: 0.1, to: 0.9, down: 0.05, width: 8, color };
    const page = sheet(LEASE, color, [letters]);
    const id = await add(core, "Lease.pdf", buildPdf([{ scan: page }]));
    expect(model.read).toHaveLength(2);
    const [, line] = pageOf(dataDir, id).text.split("\n");
    expect(line?.replace(/\s/g, " ")).toBe(reads);
  }
});

test("a heading in dark blue isn't one struck out", async () => {
  const model = looking([at(0, "Lease of the depot"), at(2, "The rent is £18,650 a month.")]);
  const { core, dataDir } = await open(model.options);
  const edge = { line: 0, from: 0.1, to: 0.9, down: 0.5, width: 5, color: "rgb(50, 80, 190)" };
  const page = sheet([{ line: 0, color: "#101a5c" }, { line: 2 }], null, [edge]);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: page }]));
  expect(pageOf(dataDir, id).text).toBe("Lease of the depot\nThe rent is £18,650 a month.");
});

test("a red figure in accounts stays as it was read, and isn't one to doubt", async () => {
  const model = looking(
    [at(1, "Dredging", 0.1, 0.3), at(1, "-9,730", 0.7, 0.8), at(2, "Net 3,415", 0.1, 0.3)],
    [at(1, "Dredging", 0.1, 0.3), at(1, "9,73", 0.7, 0.8), at(2, "Net 3,415", 0.1, 0.3)],
  );
  const { core, dataDir } = await open(model.options);
  const page = sheet(
    [
      { line: 1, to: 0.3 },
      { line: 1, from: 0.7, to: 0.8, color: "#c0202a" },
      { line: 2, to: 0.3 },
    ],
    null,
  );
  const id = await add(core, "Accounts.pdf", buildPdf([{ scan: page }]));
  expect(model.read).toHaveLength(2);
  expect(pageOf(dataDir, id).text).toBe("Dredging\t-9,730\nNet 3,415");
});

test.each<[string, Ink[]]>([
  ["without coloured ink", LEASE],
  ["with a blue letterhead", [{ line: 0, color: "#2a4bb8" }, ...LEASE.slice(1)]],
])("a page %s is read once", async (_, ink) => {
  const model = looking(HIDDEN);
  const { core } = await open(model.options);
  await add(core, "Lease.pdf", buildPdf([{ scan: sheet(ink, null) }]));
  expect(model.read).toHaveLength(1);
});

test("a scan and a photo added before are read again at the next start, and can be searched meanwhile", async () => {
  const before = looking(HIDDEN);
  const { core, dataDir } = await open(before.options);
  const scan = await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE) }]));
  const photo = await add(core, "Lease photo.jpg", sheet(LEASE));
  readBefore(core, dataDir);

  const model = looking(HIDDEN, [at(2, "2. The rent is £18,650 a month.")]);
  const release = model.hold();
  const { core: after } = await open(model.options, dataDir);
  const found = async (words: string) =>
    (await after.searchPassages(words, { mode: "keyword" })).map((each) => each.documentId).sort();
  expect(await found("reviewed")).toEqual([scan, photo].sort());
  expect(await found("£18,650")).toEqual([]);
  release();
  await expect.poll(() => found("£18,650"), { timeout: 20_000 }).toEqual([scan, photo].sort());
});

/** A model that isn't on this computer and can't be downloaded. */
const offline = (model: ReturnType<typeof looking>) => ({
  ...model.options,
  textRecognitionModelSource: {
    baseUrl: "http://127.0.0.1:9/",
    files: [{ path: "model.onnx", size: 10, sha256: "0".repeat(64) }],
  },
});

/** Closes the core and leaves its Documents as an earlier version of the reader left them. */
function readBefore(core: Core, dataDir: string): void {
  core.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run(`UPDATE document_pages SET label = json_set(label, '$.scan.reader', 'PP-OCRv5 mobile/2')`);
  db.run("UPDATE documents SET processing_version = ?", [BigInt(SCAN_CURRENT_SINCE - 1)]);
  db.close();
}

const settled = (core: Core, id: string) =>
  expect
    .poll(
      async () => {
        const found = (await core.listDocuments()).find((each) => each.id === id);
        return found && !["queued", "extracting"].includes(found.status) && !found.stillReading;
      },
      { timeout: 20_000 },
    )
    .toBe(true);

test("a photo a Citation quotes stays as it was read, another is read again", async () => {
  const { core, dataDir } = await open(looking(HIDDEN).options);
  const cited = await add(core, "Cited.jpg", sheet(LEASE));
  const other = await add(core, "Other.jpg", sheet([...LEASE, { line: 6 }]));
  const document = (await core.listDocuments()).find((each) => each.id === cited);
  const mind = await core.createMind({ title: "Review" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "paragraph",
      content: [
        {
          type: CITATION_NODE,
          attrs: {
            passageId: "p-1",
            documentId: cited,
            documentName: "Cited.jpg",
            contentHash: document?.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: "The term is ten years.",
            check: "found",
          },
        },
      ],
    },
  ]);
  await client.settled();
  readBefore(core, dataDir);

  const model = looking([at(1, "1. The term is ten yeans.")], []);
  const { core: after } = await open(model.options, dataDir);
  await expect
    .poll(() => pageOf(dataDir, other).text, { timeout: 20_000 })
    .toBe("1. The term is ten yeans.");
  await settled(after, cited);
  expect(pageOf(dataDir, cited).text).toContain("1. The term is ten years.");
  expect(model.read).toHaveLength(2);
});

test("a photo that can't be read again keeps the text it had", async () => {
  const { core, dataDir } = await open(looking(HIDDEN).options);
  const id = await add(core, "Lease.jpg", sheet(LEASE));
  readBefore(core, dataDir);

  const { core: after } = await open(offline(looking(HIDDEN)), dataDir);
  await settled(after, id);
  expect(pageOf(dataDir, id).text).toContain("1. The term is ten years.");
  expect(await after.searchPassages("reviewed", { mode: "keyword" })).toHaveLength(1);
});

test("a scanned page among pages of text is searched while it is read again, and keeps its text when it can't be", async () => {
  const { core, dataDir } = await open(looking(HIDDEN).options);
  const pdf = buildPdf([{ scan: sheet(LEASE) }, { lines: ["Invoices are paid within 45 days."] }]);
  const id = await add(core, "Lease and terms.pdf", pdf);
  readBefore(core, dataDir);

  const waiting = looking([]);
  const release = waiting.hold();
  const { core: during } = await open(waiting.options, dataDir);
  const reading = async () => (await during.listDocuments())[0]?.stillReading;
  await expect.poll(reading, { timeout: 20_000 }).toBeDefined();
  expect(await during.searchPassages("reviewed", { mode: "keyword" })).toHaveLength(1);
  during.close();
  release();

  const log = captureLog();
  const { core: after } = await open({ ...offline(looking(HIDDEN)), log }, dataDir);
  await settled(after, id);
  expect((await after.listDocuments())[0]).toMatchObject({ status: "ready", failure: null });
  expect(await after.searchPassages("reviewed", { mode: "keyword" })).toHaveLength(1);
  expect(log.lines.join("\n")).toMatch(/documents\.pagesKeptAsRead.*Couldn't reach/);
});

test("a scan whose second reading a quit stopped is read again at the next start, with no failure", async () => {
  const { core, dataDir } = await open(looking(HIDDEN).options);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE) }]));
  readBefore(core, dataDir);

  const waiting = looking(HIDDEN);
  const release = waiting.hold();
  const { core: during } = await open(waiting.options, dataDir);
  const status = async () => (await during.listDocuments())[0]?.status;
  await expect.poll(status, { timeout: 20_000 }).toBe("extracting");
  during.close();
  release();

  const { core: after } = await open(looking(HIDDEN, [at(2, RENT)]).options, dataDir);
  await expect.poll(() => pageOf(dataDir, id).text, { timeout: 20_000 }).toContain("The rent");
  await settled(after, id);
  expect((await after.listDocuments())[0]).toMatchObject({ status: "ready", failure: null });
});

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
const TERMS = ["Supplier terms", "Invoices are paid within 45 days of receipt."];
const lostPdf = (lines: readonly string[], letters: readonly string[]) =>
  buildPdf([{ lines }], {
    symbols: letters.map((as, index) => ({
      as,
      glyph: as,
      text: String.fromCharCode(0xe000 + index),
    })),
  });

test("a PDF whose fonts don't say what they draw is read from its picture", async () => {
  const model = looking(TERMS);
  const { core, dataDir } = await open(model.options);
  const id = await add(core, "Terms.pdf", lostPdf(TERMS, LETTERS));
  expect(pageOf(dataDir, id)).toEqual({ text: TERMS.join("\n"), scan: true });
});

test.each([
  {
    of: "its picture reads the same words",
    letters: ["b", "k"],
    lines: ["The depth bbb = b + bk, and the flow kkk = k + kb.", ...TERMS],
    looks: ["Thedepth bbb = b + bk, andthe flow kkk = k + kb.", ...TERMS],
  },
  {
    of: "its picture is in letters the model is unsure of",
    letters: LETTERS,
    lines: TERMS,
    looks: [{ text: "AoroBop nocTaBkn ToBap", unsure: ["nocTaBkn", "ToBap"] }],
  },
])("such a page keeps its own text when $of", async ({ letters, lines, looks }) => {
  const model = looking(looks);
  const { core, dataDir } = await open(model.options);
  const id = await add(core, "Notes.pdf", lostPdf(lines, letters));
  expect(model.read.length).toBeGreaterThan(0);
  expect(pageOf(dataDir, id).scan).toBe(false);
});

/** A page's lines as a table, its first column 120 points wide. */
const table = (rows: readonly string[][]) =>
  rows.flatMap((cells, row) =>
    cells.map((text, column) => ({
      text,
      x: column === 0 ? 72 : 100 + column * 70,
      y: 700 - row * 20,
    })),
  );
const FIGURES = [
  ["Port", "Q1", "Q2", "Q3", "Q4", "Q5", "Q6"],
  ...["Leith", "Hull", "Dover", "Cork", "Brest"].map((port) => [
    port,
    ..."1.2% 3.4% 5.6% -0.7% (2.1%) +0.4%".split(" "),
  ]),
];
/** Marks a font might have drawn as letters, or a page of code: only its picture could tell. */
const MARKS = [
  ["!#$%&", "12", "14.5"],
  ["$%&!#", "45", "28.1"],
  ["&!#%$", "33", "19.0"],
  ["#$!&%", "61", "57.2"],
];
const OPENING = { lines: ["Invoices are paid within 45 days of receipt."] };

function labelOf(dataDir: string, id: string, page: number) {
  const [unit] = queryDatabase<{ text: string; label: string | null }>(
    dataDir,
    "SELECT text, label FROM document_pages WHERE document_id = ? AND page = ? AND deleted_at IS NULL",
    [id, page],
  );
  return { text: unit?.text ?? "", label: JSON.parse(unit?.label ?? "{}") as UnitLabel };
}

test.each([
  ["a table of percentages", FIGURES, "3.4%"],
  ["marks that may be text", MARKS, "$%&!"],
])(
  "offline, a page of %s keeps its text and table, and isn't said to be unread",
  async (_, rows, word) => {
    const model = looking(TERMS);
    const { core, dataDir } = await open(offline(model));
    const id = await add(core, "Dues.pdf", buildPdf([OPENING, { placed: table(rows) }]));
    const [document] = await core.listDocuments();
    expect(document).toMatchObject({ status: "ready", failure: null });
    const { text, label } = labelOf(dataDir, id, 2);
    expect(text).toContain(word);
    expect(label.scan).toBeUndefined();
    expect(label.pending).toBeUndefined();
    expect(label.tables).toHaveLength(1);
  },
);

test("offline, a page whose characters are lost is named as unread", async () => {
  const { core } = await open(offline(looking(TERMS)));
  await add(core, "Terms.pdf", lostPdf(TERMS, LETTERS));
  const [document] = await core.listDocuments();
  expect(document).toMatchObject({ status: "failed", failure: { reason: "pages-unread" } });
});

test("a page whose marks may be text is searched while its picture waits to be read", async () => {
  const model = looking([]);
  const release = model.hold();
  const { core, dataDir } = await open(model.options);
  const file = await writeSourceFile(
    await createSourceFolder(),
    "Code.pdf",
    buildPdf([OPENING, { placed: table([...MARKS, ...MARKS, ["Leith", "", ""]]) }]),
  );
  const { documents } = await core.addDocuments([file]);
  const id = documents[0]?.id ?? "";
  await expect
    .poll(async () => (await core.searchPassages("Leith", { mode: "keyword" })).length, {
      timeout: 20_000,
    })
    .toBe(1);
  expect(labelOf(dataDir, id, 2).label.pending).toBe(true);
  release();
  await settled(core, id);
  expect(labelOf(dataDir, id, 2).label.pending).toBeUndefined();
  expect(labelOf(dataDir, id, 2).text).toContain("$%&!");
});

test.each([
  [
    "a table of figures",
    "Dues 28,400 12.4% (3,415)\nPilotage 1,250 -4.2% (9,730)\nNet 12,065 18.0% 88",
  ],
  [
    "percentages",
    "Region Q1 Q2 Q3 Q4\nNorth 1.2% 3.4% 5.6% -0.7%\nSouth 2.1% (4.3%) 6.5% +0.8%\nEast 1.0% 3.0% 5.0% 0.7%",
  ],
  ["figures alone", "1.2% 3.4% 5.6% -0.7%\n2.1% 4.3% 6.5% -0.8%\n(1.0%) 3.0% 5.0% 0.7%"],
  [
    "code",
    'for (const [i, row] of rows.entries()) {\n  if (row["due"] >= 45) { late.push({ i, fee: row.sum * 0.02 }); }\n}',
  ],
  ["data", '{"port": "Leith", "berths": 4, "dues": {"2025": 28.4, "2026": [12.1, 16.3]}}'],
  ["part numbers", "P/N 4410-AX7 QTY 12 UOM EA LT 6W\nP/N 4410-BX9/2 QTY 40 UOM EA LT 8W"],
  ["a formula", "∑ xᵢ² = (a + b)² − 2ab, where a ≤ b and √n → ∞ as the sample grows"],
  ["abbreviations", "ROCE EBITDA FY25 YTD QoQ CAGR WACC NPV IRR P/E D/E B/S P&L"],
  ["Chinese", "发票在收到后45天内付款。逾期付款每月加收百分之二（见第3条）。"],
  ["Japanese", "請求書は受領後45日以内に支払う。遅延した場合は月2パーセントを加算する。"],
  ["Arabic", "يسلم المورد البضاعة خلال 45 يوما. تزيد الغرامة بنسبة 2 في المئة شهريا."],
  ["Cyrillic", "Поставщик передаёт товар в течение 45 дней. Просрочка — 2 % в месяц."],
  ["a letterspaced heading", "S U P P L I E R   T E R M S\nInvoices are paid within 45 days."],
  ["a contents page", "Scope ............ 3\nTerms ............ 14\nSchedule . . . . . . . 27"],
  [
    "a list with a symbol font's bullets",
    "\uf0b7 Invoices are paid within 45 days.\n\uf0b7 Late payment adds 2%.",
  ],
])("a page of %s is never drawn to read it", (_, text) => {
  expect(lossOf(text)).toBeNull();
});

test.each([
  [
    "private characters",
    "S\ue014\ue00f\ue00f\ue00b\ue008\ue004\ue011 \ue013\ue004\ue011\ue00c\ue012",
    "lost",
  ],
  [
    "a font's own numbers as marks",
    '!"#"$"% &"\'()$*+ , 14\n-"\'()$.+* &/%/0)1( ("$)% $ (/2/3+/ 45',
    "maybe",
  ],
  ["a font's own numbers as letters", "๵ྃࠟଫ׀ݸکᐥࣁතݎ45ॠٖ՞̶ྃ᭨๗՞ྃྯ์ ԏړතጯےԫ̶", "maybe"],
  [
    "letters moved along, their spaces controls",
    "6XSSOLHU\u0003WHUPV\u0003DUH\u0003SDLG\u0003LQ\u0003WLPH",
    "lost",
  ],
])("a page of %s is or may be lost", (_, text, loss) => {
  expect(lossOf(text)).toBe(loss);
});
