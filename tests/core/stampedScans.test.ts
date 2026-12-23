/**
 * Pages whose text is there to see and was lost all the same (#5038): lines under a red stamp, and
 * a PDF whose fonts don't say which characters they draw.
 */
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { expect, onTestFinished, test } from "vitest";
import { type Core, DATABASE_FILE, type TextRecognizer } from "../../src/core";
import { SCAN_CURRENT_SINCE } from "../../src/core/documents/processing";
import { createFakeTextRecognizer, type FakeScanLine } from "../../src/core/documents/scan/fake";
import { mayBeLost } from "../../src/core/documents/scan/lostText";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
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

/** A sheet with a bar of ink where each line stands, and a round red stamp over lines 2 and 3. */
function sheet(ink: readonly Ink[], stamped = true): Buffer {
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
  if (stamped) {
    context.strokeStyle = "rgba(200, 30, 34, 0.8)";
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
      const { readTwice } = await import("../../src/core/documents/scan/redInk");
      const { picture, redInk } = await figurePicture(file);
      const lines = await (await next()).read(picture, page);
      return {
        lines: redInk
          ? readTwice(lines, await (await next()).read(redInk.without, page), redInk)
          : lines,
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

async function open(options: ReturnType<typeof looking>["options"], dataDir?: string) {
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

test("a line hidden by a stamp is read, in its place", async () => {
  const model = looking(HIDDEN, [
    at(0, "Leese of the harbour depot"),
    at(2, "2. The rent is £18,650 a month."),
    at(3, "3. The deposit is three months' rent."),
  ]);
  const { core, dataDir } = await open(model.options);
  const id = await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE) }]));
  expect(pageOf(dataDir, id).text).toBe(
    [
      "Lease of the harbour depot",
      "1. The term is ten years.",
      "2. The rent is £18,650 a month.",
      "3. The deposit is three months' rent.",
      "4. The rent is reviewed in 2029.",
    ].join("\n"),
  );
  expect(await core.searchPassages("deposit", { mode: "keyword" })).toHaveLength(1);
});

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
    first: "The rent is 18650 a month payable early.",
    second: "Therent is 18,650 a month, payable early.",
    reads: "The rent is 18650 a month payable early.",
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
  expect(pageOf(dataDir, id).text).toMatch(/^The rent is\s£18,650 a month and falls due early$/);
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
    false,
  );
  const id = await add(core, "Accounts.pdf", buildPdf([{ scan: page }]));
  expect(model.read).toHaveLength(2);
  expect(pageOf(dataDir, id).text).toBe("Dredging\t-9,730\nNet 3,415");
});

test("a page without red ink is read once", async () => {
  const model = looking(HIDDEN);
  const { core } = await open(model.options);
  await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE, false) }]));
  expect(model.read).toHaveLength(1);
});

test("a scan and a photo added before are read again at the next start, and can be searched meanwhile", async () => {
  const before = looking(HIDDEN);
  const { core, dataDir } = await open(before.options);
  const scan = await add(core, "Lease.pdf", buildPdf([{ scan: sheet(LEASE) }]));
  const photo = await add(core, "Lease photo.jpg", sheet(LEASE));
  core.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run(`UPDATE document_pages SET label = json_set(label, '$.scan.reader', 'PP-OCRv5 mobile/2')`);
  db.run("UPDATE documents SET processing_version = ?", [BigInt(SCAN_CURRENT_SINCE - 1)]);
  db.close();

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

test.each([
  [
    "a table of figures",
    "Dues 28,400 12.4% (3,415)\nPilotage 1,250 -4.2% (9,730)\nNet 12,065 18.0% 88",
  ],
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
  expect(mayBeLost(text)).toBe(false);
});

test.each([
  [
    "private characters",
    "S\ue014\ue00f\ue00f\ue00b\ue008\ue004\ue011 \ue013\ue004\ue011\ue00c\ue012",
  ],
  [
    "a font's own numbers as marks",
    '!"#"$"% &"\'()$*+ , 14\n-"\'()$.+* &/%/0)1( ("$)% $ (/2/3+/ 45',
  ],
  ["a font's own numbers as letters", "๵ྃࠟଫ׀ݸکᐥࣁතݎ45ॠٖ՞̶ྃ᭨๗՞ྃྯ์ ԏړතጯےԫ̶"],
  [
    "letters moved along, their spaces controls",
    "6XSSOLHU\u0003WHUPV\u0003DUH\u0003SDLG\u0003LQ\u0003WLPH",
  ],
])("a page of %s may be lost", (_, text) => {
  expect(mayBeLost(text)).toBe(true);
});
