import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { resolveProposals } from "../../src/shared/proposals";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import {
  changesOf,
  decidedCopy,
  importDrafts,
  noteOf,
  shownOf,
  unmarkedOf,
} from "../helpers/redlines";
import { field, note, noteMark, paragraph as p, run, wordFile } from "../helpers/word";
import { buildZip } from "../helpers/zip";

/**
 * Files made by Word, LibreOffice and others: how many of their words are changed, and how many
 * changes show them, word by word and as whole Blocks. Two in the complaint are in one paragraph,
 * one of them inside its text box, whose words can't be marked.
 */
const FILES: [path: string, changed: number, words: number, whole: number][] = [
  ["breadth/domains/academic-en-paper.docx", 8, 8, 0],
  ["breadth/domains/finance-en-prospectus.docx", 8, 8, 0],
  ["breadth/domains/legal-en-court-complaint.docx", 8, 6, 1],
  ["breadth/domains/legal-en-msa-long.docx", 8, 8, 0],
  ["breadth/open-xml-powertools/Contract.docx", 8, 8, 0],
  ["documents/apache-poi/form_footnotes.docx", 8, 8, 0],
  ["documents/libreoffice/tdf124637_sectionMargin.docx", 8, 8, 0],
  ["documents/synthetic/en-contract-services.docx", 8, 8, 0],
  ["documents/synthetic/en-resume-layout.docx", 8, 8, 0],
  ["saved/word-mac/en-contract-services.docx", 7, 7, 0],
  ["tracked-changes/libreoffice/fdo79668.docx", 8, 8, 0],
];

/** The file with a word in the middle of up to eight of its runs, spread through it, written differently. */
function withWordsChanged(file: Buffer): { edited: Buffer; changed: number } {
  const parts = unzip(file);
  const xml = part(parts, "word/document.xml");
  const texts = [...xml.matchAll(/(<w:t(?: [^>]*)?>)([^<]{26,})<\/w:t>/g)].filter((match) =>
    match[2]?.trim().includes(" "),
  );
  const step = Math.max(1, Math.floor(texts.length / 8));
  const chosen = texts.filter((_, at) => at >= 3 && (at - 3) % step === 0).slice(0, 8);
  let edited = xml;
  for (const { index, 1: tag = "", 2: text = "" } of chosen.toReversed()) {
    const words = text.split(" ");
    words[Math.floor(words.length / 2)] = "amended";
    const from = index + tag.length;
    edited = edited.slice(0, from) + words.join(" ") + edited.slice(from + text.length);
  }
  parts.set("word/document.xml", Buffer.from(edited));
  return {
    edited: buildZip([...parts].map(([name, data]) => ({ name, data }))),
    changed: chosen.length,
  };
}

test.each(FILES)(
  "%s: words changed in it come back both ways",
  async (path, changes, words, whole) => {
    const core = startCore(await createTempDataFolder());
    const file = await readFile(join("eval/word", path));
    const { edited, changed } = withWordsChanged(file);
    const drafts = await importDrafts(core, file, edited);
    const { mind } = await core.compareWordVersions(drafts.document.id);
    const redline = await noteOf(core, mind.id);
    const [before, after] = [shownOf(drafts.first), shownOf(drafts.second)];
    expect(shownOf(decidedCopy(redline, "accept"))).toEqual(after);
    expect(shownOf(decidedCopy(redline, "reject"))).toEqual(before);
    expect(unmarkedOf(redline)).toEqual(after.filter((block, at) => block === before[at]));
    const shown = [...changesOf(redline).values()];
    expect({
      changed,
      words: shown.filter((kind) => kind === "words").length,
      whole: shown.filter((kind) => kind === "whole").length,
    }).toEqual({ changed: changes, words, whole });
    core.close();
  },
);

async function acceptAll(core: Core, mindId: string): Promise<void> {
  const doc = await noteOf(core, mindId);
  const before = Y.encodeStateVector(doc);
  doc.transact(() =>
    resolveProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept"),
  );
  await core.applyMindUpdate(mindId, Y.encodeStateAsUpdate(doc, before));
}

test("the Word file of a redline with all accepted is draft 2's, footnotes, fields and equations too", async () => {
  const ratio =
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>a+b</m:t></m:r></m:oMath>';
  const draft = (months: string, schedule: string) =>
    wordFile({
      body: [
        p(
          `${run(`Rent is due within ${months} months`)}${noteMark("footnote", 1)}${run(" under clause ")}${field("REF rent", "4.2")}${run(", at the ratio ")}${ratio}${run(" of the fee.")}`,
        ),
        p(`${run("The schedule applies")}${noteMark("footnote", 2)}`),
        p("Nothing changed here."),
      ].join(""),
      footnotes: note("footnote", 1, ["See the lease."]) + note("footnote", 2, [schedule]),
    });
  const core = startCore(await createTempDataFolder());
  const second = draft("two", "See the 2027 schedule.");
  const drafts = await importDrafts(core, draft("three", "See the 2026 schedule."), second);
  const { mind } = await core.compareWordVersions(drafts.document.id);
  await acceptAll(core, mind.id);
  const { data } = await core.exportMind(mind.id, { format: "docx" });
  const [made, given] = [unzip(data), unzip(second)];
  for (const name of ["word/document.xml", "word/footnotes.xml"]) {
    expect(part(made, name), name).toBe(part(given, name));
  }
  core.close();
});
