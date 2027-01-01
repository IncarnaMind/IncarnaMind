import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { convertToPdf, findLibreOffice } from "../../eval/word/libreoffice";
import { buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { random } from "../helpers/random";
import { openDeckApp, walkDeck } from "../helpers/sentDeckWalk";
import { markdownNote, readMarkdown, seen } from "../helpers/sentMarkdown";
import { sheetFaults } from "../helpers/sentSheet";
import { walkWordFile } from "../helpers/sentWordWalk";
import { measureLibreOfficeWordCitations } from "../helpers/wordCitationLibreOffice";

/*
 * Files as the User corrects and sends them (#5189): made by seed from the parts real ones hold,
 * corrected in random order, and read again after every step. SENT_FILES="<first seed>:<count>"
 * runs other seeds, and with SENT_FILES_OFFICE LibreOffice opens one Word file and deck in ten.
 */

const [FIRST = 1, COUNT = 12] = (process.env.SENT_FILES ?? "1:12").split(":").map(Number);
if (!(FIRST > 0 && COUNT > 0)) throw new Error('SENT_FILES is "<first seed>:<count>"');
const seeds = (count: number) => Array.from({ length: count }, (_, at) => FIRST + at);
const TIMEOUT = 20_000 + COUNT * 1_500;
const office = process.env.SENT_FILES_OFFICE ? findLibreOffice() : undefined;

async function opens(name: string, bytes: Uint8Array | undefined): Promise<string[]> {
  if (!office || !bytes) return [];
  const file = join(await mkdtemp(join(tmpdir(), "sent-files-")), name);
  await writeFile(file, bytes);
  const { opened, problem } = await convertToPdf(office, file);
  return opened ? [] : [`LibreOffice doesn't open it: ${problem ?? "no reason given"}`];
}

const told = (seed: number, steps: readonly string[], faults: readonly string[]) =>
  faults.length > 0 ? [`seed ${seed}: ${steps.join(" > ")}\n  ${faults.join("\n  ")}`] : [];

describe("a file the User corrects and sends", () => {
  beforeAll(async () => {
    if (process.env.SENT_FILES_OFFICE) expect(office, "LibreOffice isn't installed").toBeTruthy();
    await buildAgentShim();
  }, 60_000);

  test("Undo keeps another program's suggestion out of the window history", async () => {
    const { steps, faults } = await walkWordFile(14552028, undefined, {
      legacyActs: true,
      legacyParts: true,
    });
    expect(steps).toContain("a suggestion");
    expect(faults).toEqual([]);
  }, 30_000);

  test("Undo restores an accepted row's proposal across a later delete proposal", async () => {
    const { steps, faults } = await walkWordFile(14601309, undefined, {
      legacyActs: true,
      legacyParts: true,
    });
    expect(steps).toContain("a row suggested");
    expect(faults).toEqual([]);
  }, 30_000);

  test("Undo after accepting a rewrite beside an endnote reference keeps later AI words rejectable", async () => {
    const { steps, faults } = await walkWordFile(15382235, undefined, { legacyParts: true });
    expect(steps).toContain("a change accepted");
    expect(faults).toEqual([]);
  }, 30_000);

  test("sent Word tables keep uniform row widths across column Undo, deleted rows, and imported tracked columns (#5348)", async () => {
    const seeds5348 = [
      15251258, 15252554, 15311385, 15321982, 15321995, 15361861, 15451393, 15471607,
    ];
    const bad: string[] = [];
    for (const seed of seeds5348) {
      const { steps, faults } = await walkWordFile(seed, undefined, { legacyParts: true });
      bad.push(...told(seed, steps, faults));
    }
    expect(bad).toEqual([]);
  }, 60_000);

  test("25 steps of edits and Undo on Word files with tracked table rows, columns, and merges (#5192)", async () => {
    const bad: string[] = [];
    for (const seed of [519201, 519202, 519203, 519204]) {
      const { steps, faults } = await walkWordFile(seed, undefined, { maxSteps: 25 });
      bad.push(...told(seed, steps, faults));
    }
    expect(bad).toEqual([]);
  }, 90_000);

  // protects=a Word file corrected in any order holds the User's corrections and nothing else that is new, everyone's changes under their own name, no old total, and opens (#5189); fails_when=a part, change or comment is lost or changed, a total is old without a word, the text read again isn't the Note's, or Undo or Reject All doesn't give the first text
  test("Word", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    for (const seed of seeds(COUNT)) {
      let sent: Uint8Array | undefined;
      const { steps, faults } = await walkWordFile(seed, (walk) => {
        sent = walk.sent?.data;
      });
      if (seed % 10 === 0) faults.push(...(await opens("Report.docx", sent)));
      bad.push(...told(seed, steps, faults));
    }
    expect(bad).toEqual([]);
  });

  // protects=a deck corrected in any order keeps each line's look and links, its chart, cells and formulas agree, and Undo gives the first bytes back (#5189); fails_when=another part or line changes, a chart draws an old figure, or the deck doesn't open
  test("PowerPoint", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    let app = await openDeckApp();
    for (const seed of seeds(COUNT)) {
      if (seed % 10 === 0) {
        app.core.close();
        app = await openDeckApp();
      }
      const { steps, faults, bytes } = await walkDeck(seed, app);
      if (seed % 10 === 0) faults.push(...(await opens("Deck.pptx", bytes)));
      bad.push(...told(seed, steps, faults));
    }
    app.core.close();
    expect(bad).toEqual([]);
  });

  // protects=a Note exported as Markdown reads back as the Note shows it, whatever signs its words hold (#5189); fails_when=words, links, lists, line breaks or code are read otherwise
  test("Markdown", { timeout: TIMEOUT }, async () => {
    const core = startCore(await createTempDataFolder());
    const { id } = await core.createMind({ title: "Note" });
    const client = await connectToMind(core, id);
    const bad: string[] = [];
    for (const seed of seeds(COUNT * 10)) {
      writeMind(client, markdownNote(random(seed)));
      await client.settled();
      const mine = seen(readMind(client).toJSON().content ?? []);
      const { data } = await core.exportMind(id, { format: "markdown" });
      const theirs = seen(readMarkdown(new TextDecoder().decode(data)));
      const at = mine.findIndex((line, index) => line !== theirs[index]);
      if (at >= 0 || mine.length !== theirs.length)
        bad.push(...told(seed, [], [`${mine[at]} is read as ${theirs[at]}`]));
    }
    core.close();
    expect(bad).toEqual([]);
  });

  // protects=a cell of an Excel file we write holds the figure its words say, shown as they were (#5189); fails_when=a figure is another number, is rounded, or words become a formula or a day
  test("Excel", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    for (const seed of seeds(COUNT * 4))
      bad.push(...told(seed, [], await sheetFaults(random(seed))));
    expect(bad).toEqual([]);
  });

  // protects=Word Citations survive a real LibreOffice save with >=95% restored, none on the wrong sentence, and judgements kept only on unchanged sentences (#4949); fails_when=Citations are lost, misplaced onto another sentence, or a judgement survives on an edited sentence
  test("Word Citations after LibreOffice save", { timeout: 180_000 }, async () => {
    if (process.env.SHARD && process.env.SHARD !== "1") return;
    const measurements = await measureLibreOfficeWordCitations(office, { full: false });
    const enFull = measurements.find((m) => m.name === "en-all-kinds" && m.mode === "unchanged");
    const zhFull = measurements.find((m) => m.name === "zh-all-kinds" && m.mode === "unchanged");
    expect(enFull?.noterefsExported ?? 0).toBeGreaterThanOrEqual(1);
    expect(zhFull?.noterefsExported ?? 0).toBeGreaterThanOrEqual(1);
    for (const m of measurements) {
      const detail = `${m.name}/${m.mode} (restored=${m.restored}/${m.expected}, footnoteOnly=${m.footnoteOnly}, lost=${m.lost}, diag=${m.diagnostics.join(" | ")})`;
      expect(m.wrongSentence, `${detail} wrongSentence`).toBe(0);
      expect(m.judgementsOnChanged, `${detail} judgementsOnChanged`).toBe(0);
      expect(m.restored / m.expected, `${detail} restore rate`).toBeGreaterThanOrEqual(0.95);
      expect(
        m.judgementsKeptOnUnchanged,
        `${detail} judgementsKeptOnUnchanged`,
      ).toBeGreaterThanOrEqual(Math.ceil(m.judgementsExpectedOnUnchanged * 0.95));
    }
  });
});
