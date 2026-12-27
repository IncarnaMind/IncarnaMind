import { writeFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { findLibreOffice } from "../../eval/word/libreoffice";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import {
  GIVEN_KINDS,
  givenFile,
  givenRound,
  PRINTED_KINDS,
  printedRound,
  type Round,
  withOneFigureChanged,
} from "../helpers/givenRounds";

/*
 * Every word and figure of a file is read, once and in its place (#5198): files made by seed from
 * the parts real ones hold, half of them in Chinese, each compared with what its maker put in it,
 * never with an earlier reading. GIVEN_FILES="<first seed>:<count>" runs other seeds, and with
 * GIVEN_FILES_OFFICE LibreOffice prints one in ten to PDF. GIVEN_FILES_KEEP=<folder> keeps what
 * was found there.
 */

const [FIRST = 1, COUNT = 24] = (process.env.GIVEN_FILES ?? "1:24").split(":").map(Number);
if (!(FIRST >= 0 && COUNT > 0)) throw new Error('GIVEN_FILES is "<first seed>:<count>"');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const printedSeeds = seeds.filter((_, at) => at % 10 === 0);
const TIMEOUT = 60_000 + COUNT * 2_000;
const keep = process.env.GIVEN_FILES_KEEP;

/** What a round found, the first few of each fault, to read in a failed test. */
function told(kind: string, { figures, findings }: Round): string[] {
  if (keep) {
    const file = `${keep}/given-${kind.replace(" ", "-")}-${FIRST}`;
    writeFileSync(`${file}.jsonl`, findings.map((each) => JSON.stringify(each)).join("\n"));
    writeFileSync(`${file}.txt`, `${seeds.length} seeds, ${figures} figures`);
  }
  const faults = Map.groupBy(findings, ({ fault, how }) => `${fault}, ${how}`);
  return [...faults].map(([fault, all]) =>
    [
      `${all.length} × ${fault}`,
      ...all
        .slice(0, 3)
        .map((each) => `  seed ${each.seed} ${each.where}: ${each.given} -> ${each.read}`),
    ].join("\n"),
  );
}

describe("a file is read as its maker made it", () => {
  // protects=every word and figure of a file is read once, whole, with its row's and columns' names, and a Citation of it opens its place (#5198); fails_when=a figure is lost, doubled, joined to its neighbour, written another way, under another heading, or its Citation opens another row, section or slide
  test.each(GIVEN_KINDS)("%s", { timeout: TIMEOUT }, async (kind) => {
    const round = await givenRound(kind, seeds);
    expect(told(kind, round)).toEqual([]);
    if (round.checked > 0) expect(round.figures).toBeGreaterThan(0);
  });

  // protects=a file read twice reads the same, and one saved again with one figure changed reads otherwise there alone (#5198); fails_when=the order or the cut of a file's text changes from one reading to the next, or another figure moves with the changed one
  test.each(GIVEN_KINDS)("%s, read again and saved again", { timeout: TIMEOUT }, async (kind) => {
    const core = startCore(await createTempDataFolder());
    const other = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    let changed = 0;
    for (const seed of seeds) {
      if (changed >= 4) break;
      const bytes = givenFile(kind, seed);
      const path = await writeSourceFile(folder, `given-${seed}.${kind}`, bytes);
      const [document] = await addAndProcess(core, [path]);
      const [twin] = await addAndProcess(other, [path]);
      if (!document || !twin) throw new Error(`Seed ${seed} wasn't added.`);
      const { pages } = await core.readDocumentText(document.id);
      expect((await other.readDocumentText(twin.id)).pages).toEqual(pages);

      const read = pages.map(({ text }) => text).join("\n");
      const saved = withOneFigureChanged(bytes, read);
      if (!saved) continue;
      changed++;
      await writeSourceFile(folder, `given-${seed}.${kind}`, saved.bytes);
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const now = await core.readDocumentText(document.id);
      expect(now.pages.map(({ text }) => text).join("\n"), `seed ${seed}`).toBe(
        read.replace(saved.was, saved.now),
      );
    }
    core.close();
    other.close();
    expect(changed).toBeGreaterThan(0);
  });

  /** A row's label set on another line than its figures, and Chinese lines run together (#3702). */
  const isKnown = ({ fault, given, read }: Round["findings"][number]) =>
    fault === "row label" ||
    (fault === "joined or cut" && /\p{Script=Han}/u.test(`${given}${read}`));

  // protects=a printed Word file's or workbook's figures are all read, once and on their page; fails_when=a line is dropped as a running header, a figure is read twice, or a Citation opens another page
  test.runIf(process.env.GIVEN_FILES_OFFICE).each(PRINTED_KINDS)(
    "%s",
    { timeout: TIMEOUT },
    async (kind) => {
      const office = findLibreOffice();
      if (!office) throw new Error("LibreOffice isn't installed.");
      const round = await printedRound(office, kind, printedSeeds, keep);
      const findings = round.findings.filter((finding) => !isKnown(finding));
      told(`${kind} known`, round);
      expect(told(kind, { ...round, findings })).toEqual([]);
    },
  );
});
