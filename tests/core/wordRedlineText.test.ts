import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import type * as Y from "yjs";
import { WORD_PACKAGES_FOLDER } from "../../src/core/wordImports";
import { redlineOf } from "../../src/shared/redline";
import { createTempDataFolder, startCore } from "../helpers/core";
import { random } from "../helpers/random";
import {
  blocksOf,
  changesOf,
  decidedCopy,
  importDrafts,
  noteOf,
  shownOf,
  unmarkedOf,
} from "../helpers/redlines";
import { NUMBERING, note, noteMark, paragraph as p, run, table, wordFile } from "../helpers/word";
import { randomDrafts } from "../helpers/wordDrafts";

/** Compares two drafts of which only the first's text is kept, as for a file changed on disk. */
async function compareWithText(one: Buffer, two: Buffer) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const drafts = await importDrafts(core, one, two);
  await rm(join(dataDir, WORD_PACKAGES_FOLDER, `${drafts.earlierHash}.docx`));
  const { mind } = await core.compareWordVersions(drafts.document.id);
  const redline = await noteOf(core, mind.id);
  core.close();
  return { drafts, redline };
}

const wordsIn = (doc: Y.Doc): string[] =>
  blocksOf(doc)
    .flatMap((block) =>
      block
        .toString()
        .replace(/<\/(paragraph|heading|tablerow|listitem)>/g, "\n")
        .replace(/<[^>]*>/g, "")
        .split("\n"),
    )
    .map((line) => line.trim())
    .filter((line) => line !== "");

test("only the text of draft 1 is kept: its paragraphs, items and rows are told apart, and the first line says so", async () => {
  const draft = (days: string, rate: string, rows: string[][], schedule: string) =>
    wordFile({
      numbering: NUMBERING,
      body: [
        p("1. Accounts", { style: "Heading1" }),
        p(`The Borrower shall deliver audited accounts within ${days} days of each year end.`),
        p(run("The schedule applies.") + noteMark("footnote", 1)),
        p("Every quarter", { numId: 1 }),
        p(`Interest at ${rate}`, { numId: 1 }),
        table(rows),
      ].join(""),
      footnotes: note("footnote", 1, [schedule]),
    });
  const { drafts, redline } = await compareWithText(
    draft(
      "ninety",
      "2.25%",
      [
        ["Metric", "Limit"],
        ["Debt", "3.5"],
        ["Cover", "4.0"],
      ],
      "Old.",
    ),
    draft(
      "sixty",
      "2.50%",
      [
        ["Metric", "Limit"],
        ["Debt", "3.75"],
        ["Cover", "4.0"],
      ],
      "New.",
    ),
  );
  expect(redlineOf(redline)?.wordsOnly).toBe(true);
  expect(shownOf(decidedCopy(redline, "accept"))).toEqual(shownOf(drafts.second));
  expect(wordsIn(decidedCopy(redline, "reject"))).toEqual(
    // Footnotes aren't compared: draft 2's stays.
    wordsIn(drafts.first).map((line) => line.replace("Old.", "New.")),
  );
  expect([...changesOf(redline).values()]).toEqual(["words", "words", "words"]);
  expect(unmarkedOf(redline)).toHaveLength(2);
});

test("random drafts of which only the first's text is kept: accept all is draft 2", async () => {
  const wrong: string[] = [];
  for (let seed = 1; seed <= 40; seed++) {
    const { one, two, edits } = randomDrafts(random(seed));
    if (one.equals(two)) continue;
    const { drafts, redline } = await compareWithText(one, two);
    if (shownOf(decidedCopy(redline, "accept")).join("\n") !== shownOf(drafts.second).join("\n"))
      wrong.push(`seed ${seed} (${edits.join(", ")})`);
  }
  expect(wrong).toEqual([]);
}, 60_000);
