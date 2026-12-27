import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import {
  CITATION_NODE,
  type CitationAttributes,
  FOOTNOTE_NODE,
  MIND_SETTINGS_FIELD,
  WORD_ATOM_NODE,
} from "../../src/core";
import { citationState } from "../../src/shared/citations";
import { setCitationStyle } from "../../src/shared/mindCitationStyle";
import { wordReportOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import { waitForDocuments, writeSourceFile } from "../helpers/documents";
import { crossReferences, footnotesOf, part, unzip } from "../helpers/docx";
import { recordingLog } from "../helpers/log";
import { connectToMind } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import { note, noteMark, paragraph, run, wordFile } from "../helpers/word";
import {
  changedEntries,
  citationNode,
  collectNodes,
  countRows,
  exportDocx,
  LEDGER,
  plainText,
  rewritePart,
  SURVEY,
  setupWithDocs,
  setupWithWall,
  storedText,
  text,
  VERDICT,
} from "../helpers/wordCitations";
import { importWordBytes } from "../helpers/wordMinds";

describe("Word export Citation round-trip (#109)", () => {
  test("1. untouched file exports byte for byte with restored Citations in body, table cell, and shared footnote", async () => {
    const { core, dataDir, docs } = await setupWithDocs([
      { name: "Report.txt", text: "Revenue rose by twelve percent in the first quarter." },
      { name: "Memo.txt", text: "Operating margin stayed steady at eighteen percent." },
    ]);
    const [report, memo] = docs;
    if (!report || !memo) throw new Error("Expected two documents");

    const mindA = await core.createMind({ title: "Summary" });
    const clientA = await connectToMind(core, mindA.id);
    writeMind(clientA, [
      {
        type: "paragraph",
        content: [
          text("First claim."),
          citationNode(report, "Revenue rose by twelve percent in the first quarter."),
        ],
      },
      {
        type: "paragraph",
        content: [
          text("Shared footnote claim."),
          citationNode(report, "Revenue rose by twelve percent in the first quarter."),
        ],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      text("Table claim."),
                      citationNode(memo, "Operating margin stayed steady at eighteen percent."),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const exportedA = await exportDocx(core, mindA.id);
    const v1 = Buffer.from(exportedA.data);
    // Shared footnote uses a NOTEREF field in the exported document.
    expect(crossReferences(part(unzip(v1), "word/document.xml")).referenced).toHaveLength(1);

    const importedB = await importWordBytes(core, await createTempDataFolder(), v1, {
      origin: "own",
      name: "Summary.docx",
    });
    const citationsB = collectNodes(importedB.client, CITATION_NODE);
    expect(citationsB).toHaveLength(3);
    expect(citationsB.map((c) => c.attrs?.documentId)).toEqual([report.id, report.id, memo.id]);
    expect(citationsB.map((c) => c.attrs?.quote)).toEqual([
      "Revenue rose by twelve percent in the first quarter.",
      "Revenue rose by twelve percent in the first quarter.",
      "Operating margin stayed steady at eighteen percent.",
    ]);
    expect(collectNodes(importedB.client, FOOTNOTE_NODE)).toHaveLength(0);
    expect(wordReportOf(importedB.client.doc)?.citations).toEqual({
      restored: 3,
      changed: 0,
      unknown: 0,
      outOfReach: 0,
      tracked: 0,
    });
    expect(wordReportOf(importedB.client.doc)?.footnotes).toBe(0);
    expect(wordReportOf(importedB.client.doc)?.kept.field).toBeUndefined();

    // Exporting Note B untouched returns the exact bytes of V1.
    const exportedB = await exportDocx(core, importedB.mindId);
    const v2 = Buffer.from(exportedB.data);
    expect(Buffer.compare(v1, v2)).toBe(0);
    // Note B now owns rows of its own too (3 for A + 3 for B).
    expect(countRows(dataDir, mindA.id)).toBe(3);
    expect(countRows(dataDir, importedB.mindId)).toBe(3);
    await core.close();
  });

  test("2. nothing private of a Document (quote, id, contentHash) is written into any package part", async () => {
    const secretQuote = "CONFIDENTIAL_XYZ_SECRET_9918273645";
    const { core, docs } = await setupWithDocs([{ name: "Private.txt", text: secretQuote }]);
    const [doc] = docs;
    if (!doc?.contentHash) throw new Error("Expected processed document");

    const mind = await core.createMind({ title: "Public" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [text("Public line."), citationNode(doc, secretQuote)],
      },
    ]);

    const { data } = await exportDocx(core, mind.id);
    const entries = unzip(data);
    for (const [name, content] of entries) {
      const asText = content.toString("utf8");
      expect(asText, `quote leaked into ${name}`).not.toContain(secretQuote);
      expect(asText, `documentId leaked into ${name}`).not.toContain(doc.id);
      expect(asText, `contentHash leaked into ${name}`).not.toContain(doc.contentHash);
    }
    const documentXml = part(unzip(data), "word/document.xml");
    const bookmarks = [...documentXml.matchAll(/w:name="(_im_[0-9a-f]{16})"/g)].map((m) => m[1]);
    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0]?.length).toBeLessThanOrEqual(40);
    await core.close();
  });

  test("3. a footnote changed by one character keeps the changed words and counts as changed", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Alpha.txt", text: "Alpha statement here." },
      { name: "Beta.txt", text: "Beta statement here." },
    ]);
    const [alpha, beta] = docs;
    if (!alpha || !beta) throw new Error("Expected two documents");

    const mind = await core.createMind({ title: "Draft" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          text("One."),
          citationNode(alpha, "Alpha statement here."),
          text(" Two."),
          citationNode(beta, "Beta statement here."),
        ],
      },
    ]);

    const { data } = await exportDocx(core, mind.id);
    // Change a single character in Alpha's footnote text ("Alpha, p. 1" -> "Alpha, p. 9").
    const edited = rewritePart(data, "word/footnotes.xml", (xml) =>
      xml.replace("Alpha, p. 1", "Alpha, p. 9"),
    );

    const imported = await importWordBytes(core, await createTempDataFolder(), edited, {
      origin: "own",
    });
    const citations = collectNodes(imported.client, CITATION_NODE);
    const footnotes = collectNodes(imported.client, FOOTNOTE_NODE);
    expect(citations).toHaveLength(1);
    expect(citations[0]?.attrs?.documentId).toBe(beta.id);
    expect(footnotes).toHaveLength(1);
    expect(plainText(footnotes[0]?.content)).toBe("Alpha, p. 9");
    expect(wordReportOf(imported.client.doc)?.citations).toEqual({
      restored: 1,
      changed: 1,
      unknown: 0,
      outOfReach: 0,
      tracked: 0,
    });
    await core.close();
  });

  test("4. a file from someone else with an unknown _im_ bookmark changes nothing", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const bytes = wordFile({
      body: paragraph(
        run("Colleague text.") +
          '<w:bookmarkStart w:id="10" w:name="_im_0123456789abcdef"/>' +
          noteMark("footnote", 1) +
          '<w:bookmarkEnd w:id="10"/>' +
          run(" More.") +
          noteMark("footnote", 2),
      ),
      footnotes:
        note("footnote", 1, ["External source, p. 4"]) + note("footnote", 2, ["Another note"]),
    });

    const imported = await importWordBytes(core, await createTempDataFolder(), bytes, {
      origin: "someone-else",
    });
    expect(collectNodes(imported.client, CITATION_NODE)).toHaveLength(0);
    const footnotes = collectNodes(imported.client, FOOTNOTE_NODE);
    expect(footnotes).toHaveLength(2);
    expect(footnotes.map((fn) => plainText(fn.content))).toEqual([
      "External source, p. 4",
      "Another note",
    ]);
    expect(wordReportOf(imported.client.doc)?.citations).toEqual({
      restored: 0,
      changed: 0,
      unknown: 1,
      outOfReach: 0,
      tracked: 0,
    });
    const reExported = Buffer.from((await exportDocx(core, imported.mindId)).data);
    expect(changedEntries(bytes, reExported)).toEqual([]);
    await core.close();
  });

  test("5. exporting an unchanged Note twice adds no rows and produces the same document part", async () => {
    const { core, dataDir, docs } = await setupWithDocs([
      { name: "Source.txt", text: "Stable line of text." },
    ]);
    const [doc] = docs;
    if (!doc) throw new Error("Expected document");

    const mind = await core.createMind({ title: "Stable" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          text("First."),
          citationNode(doc, "Stable line of text."),
          text(" Second."),
          citationNode(doc, "Stable line of text."),
        ],
      },
    ]);

    const first = await exportDocx(core, mind.id);
    const rowsAfterFirst = countRows(dataDir, mind.id);
    expect(rowsAfterFirst).toBe(2);

    const second = await exportDocx(core, mind.id);
    expect(countRows(dataDir, mind.id)).toBe(rowsAfterFirst);
    expect(part(unzip(second.data), "word/document.xml")).toBe(
      part(unzip(first.data), "word/document.xml"),
    );
    await core.close();
  });

  test("6. restored Citations whose Document changed or was deleted say so and stay byte-for-byte on re-export", async () => {
    const { core, sourcesDir, docs, paths } = await setupWithDocs([
      { name: "Changing.txt", text: "Original contract clause." },
      { name: "Doomed.txt", text: "Doomed document sentence." },
    ]);
    const [changing, doomed] = docs;
    const [changingPath] = paths;
    if (!changing || !doomed || !changingPath) throw new Error("Expected documents");

    const mind = await core.createMind({ title: "Review" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          text("Clause."),
          citationNode(changing, "Original contract clause."),
          text(" Removed."),
          citationNode(doomed, "Doomed document sentence."),
        ],
      },
    ]);

    const exported = await exportDocx(core, mind.id);
    const v1 = Buffer.from(exported.data);

    // Update Changing.txt on disk and remove Doomed.txt from the Library.
    await writeSourceFile(sourcesDir, "Changing.txt", "Completely rewritten contract clause.");
    await core.addDocuments([changingPath]);
    await waitForDocuments(core, (live) => {
      const updated = live.find((each) => each.id === changing.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(changing.contentHash);
    });
    await core.deleteDocument(doomed.id);

    const imported = await importWordBytes(core, await createTempDataFolder(), v1, {
      origin: "own",
    });
    const restored = collectNodes(imported.client, CITATION_NODE);
    expect(restored).toHaveLength(2);
    const liveDocs = await core.listDocuments();

    const changedAttrs = restored[0]?.attrs as CitationAttributes;
    expect(citationState(changedAttrs, liveDocs).changedAfterCited).toBe(true);
    const recheckChanged = await core.recheckCitation({
      documentId: changing.id,
      quote: changedAttrs.quote ?? "",
      pageFrom: changedAttrs.pageFrom,
      pageTo: changedAttrs.pageTo,
      contentHash: changedAttrs.contentHash,
      location: changedAttrs.location,
      mindId: imported.mindId,
    });
    expect("check" in recheckChanged && recheckChanged.check).toBe("not-found");

    const deletedAttrs = restored[1]?.attrs as CitationAttributes;
    expect(citationState(deletedAttrs, liveDocs).documentId).toBeNull();
    const recheckDeleted = await core.recheckCitation({
      documentId: doomed.id,
      quote: deletedAttrs.quote ?? "",
      pageFrom: deletedAttrs.pageFrom,
      pageTo: deletedAttrs.pageTo,
      contentHash: deletedAttrs.contentHash,
      location: deletedAttrs.location,
      mindId: imported.mindId,
    });
    expect("check" in recheckDeleted && recheckDeleted.checkReason).toBe("document-removed");

    // Re-checking on import must not dirty wordFingerprint: exporting untouched is byte for byte.
    const v2 = Buffer.from((await exportDocx(core, imported.mindId)).data);
    expect(Buffer.compare(v1, v2)).toBe(0);
    await core.close();
  });

  test("7. a plain Word file without IncarnaMind marks behaves as on main", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const bytes = wordFile({
      body: paragraph(run("Plain text.") + noteMark("footnote", 1)),
      footnotes: note("footnote", 1, ["Report, p. 1"]),
    });
    const imported = await importWordBytes(core, await createTempDataFolder(), bytes, {
      origin: "own",
    });
    expect(collectNodes(imported.client, CITATION_NODE)).toHaveLength(0);
    expect(collectNodes(imported.client, FOOTNOTE_NODE)).toHaveLength(1);
    expect(wordReportOf(imported.client.doc)?.citations).toBeUndefined();
    const reExported = Buffer.from((await exportDocx(core, imported.mindId)).data);
    expect(changedEntries(bytes, reExported)).toEqual([]);
    await core.close();
  });

  test("deleting Note A for good keeps Note B's exported marks working; purging B drops all rows", async () => {
    const { core, dataDir, docs } = await setupWithDocs([
      { name: "Lease.txt", text: "Rent is due on the first day of each month." },
    ]);
    const [lease] = docs;
    if (!lease) throw new Error("Expected document");

    const mindA = await core.createMind({ title: "Note A" });
    const clientA = await connectToMind(core, mindA.id);
    writeMind(clientA, [
      {
        type: "paragraph",
        content: [
          text("Rent clause."),
          citationNode(lease, "Rent is due on the first day of each month."),
        ],
      },
    ]);
    const v1 = Buffer.from((await exportDocx(core, mindA.id)).data);
    const importedB = await importWordBytes(core, await createTempDataFolder(), v1, {
      origin: "own",
    });
    const v2 = Buffer.from((await exportDocx(core, importedB.mindId)).data);

    // Delete and purge Note A for good: A's rows go, B's rows stay.
    await core.deleteMind(mindA.id);
    await core.deletePermanently([{ kind: "mind", id: mindA.id }]);
    expect(countRows(dataDir, mindA.id)).toBe(0);
    expect(countRows(dataDir, importedB.mindId)).toBe(1);

    // Reopening B's file as Note C still restores the Citation.
    const importedC = await importWordBytes(core, await createTempDataFolder(), v2, {
      origin: "own",
    });
    expect(collectNodes(importedC.client, CITATION_NODE)).toHaveLength(1);

    // Purging Note B removes the remaining rows; reopening V2 now reports unknown.
    await core.deleteMind(importedB.mindId);
    await core.deletePermanently([{ kind: "mind", id: importedB.mindId }]);
    expect(countRows(dataDir)).toBe(0);
    const importedD = await importWordBytes(core, await createTempDataFolder(), v2, {
      origin: "own",
    });
    expect(collectNodes(importedD.client, CITATION_NODE)).toHaveLength(0);
    expect(wordReportOf(importedD.client.doc)?.citations).toEqual({
      restored: 0,
      changed: 0,
      unknown: 1,
      outOfReach: 0,
      tracked: 0,
    });
    await core.close();
  });

  test("a footnote or cross-reference the User adds in Word stays as is, even with a Citation's words", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Guide.txt", text: "First fact in guide. Second fact in guide." },
    ]);
    const [guide] = docs;
    if (!guide) throw new Error("Expected document");

    const mind = await core.createMind({ title: "Copy" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [text("Original."), citationNode(guide, "First fact in guide.")],
      },
      {
        type: "paragraph",
        content: [text("Shared."), citationNode(guide, "First fact in guide.")],
      },
    ]);
    const exported = await exportDocx(core, mind.id);
    const target = /NOTEREF\s+(\S+)/.exec(part(unzip(exported.data), "word/document.xml"))?.[1];
    if (!target) throw new Error("Expected a shared footnote");
    let edited = rewritePart(exported.data, "word/footnotes.xml", (xml) =>
      xml.replace(
        "</w:footnotes>",
        '<w:footnote w:id="99"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> Guide, p. 1</w:t></w:r></w:p></w:footnote></w:footnotes>',
      ),
    );
    edited = rewritePart(edited, "word/document.xml", (xml) =>
      xml.replace(
        "</w:p>",
        `<w:r><w:t xml:space="preserve"> Typed by hand.</w:t></w:r><w:r><w:footnoteReference w:id="99"/></w:r><w:r><w:t xml:space="preserve"> See also.</w:t></w:r><w:fldSimple w:instr=" NOTEREF ${target} \\h "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>`,
      ),
    );
    const imported = await importWordBytes(core, await createTempDataFolder(), edited, {
      origin: "own",
    });
    expect(collectNodes(imported.client, CITATION_NODE)).toHaveLength(2);
    const footnotes = collectNodes(imported.client, FOOTNOTE_NODE);
    expect(footnotes).toHaveLength(1);
    expect(JSON.stringify(footnotes[0])).toContain("Guide, p. 1");
    const report = wordReportOf(imported.client.doc);
    expect(report?.citations?.restored).toBe(2);
    expect(report?.kept.field).toBe(1);
    const again = await exportDocx(core, imported.mindId);
    expect(Buffer.compare(edited, Buffer.from(again.data))).toBe(0);
    await core.close();
  });

  test("note citation style (Chicago) restores cluster & round-trips; in-text (APA) and list-at-end stay plain text", async () => {
    const { core, dataDir, docs } = await setupWithDocs([
      { name: "First.txt", text: "First source claim." },
      { name: "Second.txt", text: "Second source claim." },
    ]);
    const [first, second] = docs;
    if (!first || !second) throw new Error("Expected two documents");

    // 1. Chicago note style with a 2-Citation cluster on one footnote.
    const mindNote = await core.createMind({ title: "Chicago" });
    const clientNote = await connectToMind(core, mindNote.id);
    clientNote.doc.transact(() => {
      setCitationStyle(clientNote.doc.getMap(MIND_SETTINGS_FIELD), "chicago-notes");
    });
    writeMind(clientNote, [
      {
        type: "paragraph",
        content: [
          text("Cluster."),
          citationNode(first, "First source claim."),
          citationNode(second, "Second source claim."),
        ],
      },
    ]);
    const chicagoBytes = Buffer.from((await exportDocx(core, mindNote.id)).data);
    expect(Object.keys(footnotesOf(part(unzip(chicagoBytes), "word/footnotes.xml")))).toHaveLength(
      1,
    );
    const importedChicago = await importWordBytes(
      core,
      await createTempDataFolder(),
      chicagoBytes,
      {
        origin: "own",
      },
    );
    const restoredChicago = collectNodes(importedChicago.client, CITATION_NODE);
    expect(restoredChicago).toHaveLength(2);
    expect(restoredChicago.map((c) => c.attrs?.documentId)).toEqual([first.id, second.id]);
    const reExportedChicago = Buffer.from((await exportDocx(core, importedChicago.mindId)).data);
    expect(Buffer.compare(chicagoBytes, reExportedChicago)).toBe(0);

    // 2. APA in-text style writes no _im_* bookmarks and adds no rows.
    const rowsBefore = countRows(dataDir);
    const mindApa = await core.createMind({ title: "APA" });
    const clientApa = await connectToMind(core, mindApa.id);
    clientApa.doc.transact(() => {
      setCitationStyle(clientApa.doc.getMap(MIND_SETTINGS_FIELD), "apa");
    });
    writeMind(clientApa, [
      {
        type: "paragraph",
        content: [text("In-text."), citationNode(first, "First source claim.")],
      },
    ]);
    const apaBytes = Buffer.from((await exportDocx(core, mindApa.id)).data);
    expect(part(unzip(apaBytes), "word/document.xml")).not.toContain("_im_");
    expect(countRows(dataDir)).toBe(rowsBefore);

    // 3. List at the end (citationPlace: "list") writes no _im_* bookmarks and adds no rows.
    const mindListed = await core.createMind({ title: "Listed" });
    const clientListed = await connectToMind(core, mindListed.id);
    writeMind(clientListed, [
      {
        type: "paragraph",
        content: [text("Listed."), citationNode(first, "First source claim.")],
      },
    ]);
    const listedBytes = Buffer.from(
      (await exportDocx(core, mindListed.id, { citationPlace: "list" })).data,
    );
    expect(part(unzip(listedBytes), "word/document.xml")).not.toContain("_im_");
    expect(countRows(dataDir)).toBe(rowsBefore);
    await core.close();
  });

  test("tracked insertion around a mark stays a tracked change atom and counts as tracked", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Clause.txt", text: "Termination requires thirty days notice." },
    ]);
    const [clause] = docs;
    if (!clause) throw new Error("Expected document");

    const mind = await core.createMind({ title: "Tracked" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          text("Notice."),
          citationNode(clause, "Termination requires thirty days notice."),
        ],
      },
    ]);
    const { data } = await exportDocx(core, mind.id);
    // Wrap the bookmarked footnoteReference inside a Word tracked insertion (<w:ins>).
    const tracked = rewritePart(data, "word/document.xml", (xml) =>
      xml.replace(
        /(<w:bookmarkStart\b[^>]*w:name="_im_[0-9a-f]{16}"[^>]*\/>[\s\S]*?<w:bookmarkEnd\b[^>]*\/>)/,
        '<w:ins w:id="500" w:author="Ada" w:date="2026-12-21T00:00:00Z">$1</w:ins>',
      ),
    );
    const imported = await importWordBytes(core, await createTempDataFolder(), tracked, {
      origin: "someone-else",
    });
    expect(collectNodes(imported.client, CITATION_NODE)).toHaveLength(0);
    const atoms = collectNodes(imported.client, WORD_ATOM_NODE);
    expect(atoms.some((a) => a.attrs?.kind === "insertion")).toBe(true);
    expect(wordReportOf(imported.client.doc)?.citations).toEqual({
      restored: 0,
      changed: 0,
      unknown: 0,
      outOfReach: 0,
      tracked: 1,
    });
    await core.close();
  });

  test("editing Note B keeps untouched Citations and writes new/promoted Citations cleanly", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Report.txt", text: "Revenue rose by twelve percent." },
      { name: "Memo.txt", text: "Margin held steady." },
    ]);
    const [report, memo] = docs;
    if (!report || !memo) throw new Error("Expected two documents");

    const mindA = await core.createMind({ title: "EditTest" });
    const clientA = await connectToMind(core, mindA.id);
    writeMind(clientA, [
      {
        type: "paragraph",
        content: [text("First."), citationNode(report, "Revenue rose by twelve percent.")],
      },
      {
        type: "paragraph",
        content: [text("Second."), citationNode(report, "Revenue rose by twelve percent.")],
      },
    ]);
    const v1 = Buffer.from((await exportDocx(core, mindA.id)).data);
    const importedB = await importWordBytes(core, await createTempDataFolder(), v1, {
      origin: "own",
    });

    // Delete the first paragraph (carrying the primary footnote + _Ref bookmark), edit text beside
    // the untouched Citation in the second paragraph, and add a new Citation.
    editMind(importedB.client, (content) => [
      {
        ...(content[1] ?? { type: "paragraph" }),
        content: (content[1]?.content ?? []).map((each) =>
          each.type === "text" && each.text === "Second." ? text("Second, revised.") : each,
        ),
      },
      {
        type: "paragraph",
        content: [text("Added."), citationNode(memo, "Margin held steady.")],
      },
    ]);

    const v2 = Buffer.from((await exportDocx(core, importedB.mindId)).data);
    const docXml = part(unzip(v2), "word/document.xml");
    // No dangling NOTEREF pointing at a deleted bookmark.
    expect(crossReferences(docXml).referenced).toHaveLength(0);
    expect(docXml).toContain("Second, revised.");

    // Re-importing V2 restores both surviving and newly added Citations.
    const importedC = await importWordBytes(core, await createTempDataFolder(), v2, {
      origin: "own",
    });
    const citationsC = collectNodes(importedC.client, CITATION_NODE);
    expect(citationsC).toHaveLength(2);
    expect(citationsC.map((c) => c.attrs?.documentId)).toEqual([report.id, memo.id]);
    await core.close();
  });

  test("editing text beside an untouched restored Citation in the same paragraph keeps its footnote untouched", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Lease.txt", text: "The deposit equals two months rent." },
    ]);
    const [lease] = docs;
    if (!lease) throw new Error("Expected document");

    const mindA = await core.createMind({ title: "InlineEdit" });
    const clientA = await connectToMind(core, mindA.id);
    writeMind(clientA, [
      {
        type: "paragraph",
        content: [
          text("Deposit clause."),
          citationNode(lease, "The deposit equals two months rent."),
        ],
      },
    ]);
    const v1 = Buffer.from((await exportDocx(core, mindA.id)).data);
    const footnotesBefore = part(unzip(v1), "word/footnotes.xml");

    const importedB = await importWordBytes(core, await createTempDataFolder(), v1, {
      origin: "own",
    });
    editMind(importedB.client, (content) => [
      {
        ...(content[0] ?? { type: "paragraph" }),
        content: (content[0]?.content ?? []).map((each) =>
          each.type === "text" && each.text === "Deposit clause."
            ? text("Updated deposit clause.")
            : each,
        ),
      },
    ]);

    const v2 = Buffer.from((await exportDocx(core, importedB.mindId)).data);
    expect(part(unzip(v2), "word/document.xml")).toContain("Updated deposit clause.");
    expect(part(unzip(v2), "word/footnotes.xml")).toBe(footnotesBefore);
    const importedC = await importWordBytes(core, await createTempDataFolder(), v2, {
      origin: "own",
    });
    expect(collectNodes(importedC.client, CITATION_NODE)).toHaveLength(1);
    await core.close();
  });

  test("a Citation of a Document kept inside a Folder comes back only in that Folder's Notes", async () => {
    const { core, ledger, vault, other, exported, reopened } = await setupWithWall();
    const cited = citationNode(ledger, LEDGER, 1, {
      verdict: VERDICT,
      verdictDocuments: [ledger.id],
    });
    // The second mark of the same source is a cross-reference to the first one's footnote.
    const bytes = await exported([
      { type: "paragraph", content: [text("First."), cited] },
      { type: "paragraph", content: [text("Second."), cited] },
    ]);
    expect(crossReferences(part(unzip(bytes), "word/document.xml")).referenced).toHaveLength(1);

    const inside = await reopened(bytes, vault.id);
    expect(collectNodes(inside.client, CITATION_NODE).map((each) => each.attrs?.quote)).toEqual([
      LEDGER,
      LEDGER,
    ]);
    expect(storedText(inside.client)).toContain(VERDICT);

    for (const folderId of [other.id, null]) {
      const { client, mindId } = await reopened(bytes, folderId);
      expect(collectNodes(client, CITATION_NODE)).toHaveLength(0);
      expect(collectNodes(client, FOOTNOTE_NODE).map((each) => plainText(each.content))).toEqual([
        "Ledger, p. 1",
      ]);
      expect(collectNodes(client, WORD_ATOM_NODE).map((each) => each.attrs?.kind)).toContain(
        "field",
      );
      expect(wordReportOf(client.doc)?.citations).toEqual({
        restored: 0,
        changed: 0,
        unknown: 0,
        outOfReach: 2,
        tracked: 0,
      });
      // The footnote's own words came with the file, as from any other Word file.
      const stored = storedText(client).replace("Ledger, p. 1", "");
      for (const kept of [LEDGER, ledger.name, ledger.id, VERDICT, "Vault"]) {
        expect(stored).not.toContain(kept);
      }
      expect(Buffer.compare(bytes, Buffer.from((await exportDocx(core, mindId)).data))).toBe(0);
    }
    await core.close();
  });

  test("a mark stays a footnote whole when one of its Citations, or a verdict, rests on a Document the Note may not read", async () => {
    const { core, ledger, survey, vault, exported, reopened } = await setupWithWall();
    const both = await exported(
      [
        {
          type: "paragraph",
          content: [text("Both."), citationNode(survey, SURVEY), citationNode(ledger, LEDGER)],
        },
      ],
      "chicago-notes",
    );
    const judged = await exported([
      {
        type: "paragraph",
        content: [
          text("Judged."),
          citationNode(survey, SURVEY, 1, {
            verdict: VERDICT,
            verdictDocuments: [survey.id, ledger.id],
          }),
        ],
      },
    ]);
    for (const [bytes, citations] of [
      [both, 2],
      [judged, 1],
    ] as const) {
      const inside = await reopened(bytes, vault.id);
      expect(collectNodes(inside.client, CITATION_NODE)).toHaveLength(citations);
      const { client } = await reopened(bytes, null);
      expect(collectNodes(client, CITATION_NODE)).toHaveLength(0);
      expect(collectNodes(client, FOOTNOTE_NODE)).toHaveLength(1);
      expect(wordReportOf(client.doc)?.citations).toMatchObject({ restored: 0, outOfReach: 1 });
      const stored = storedText(client);
      for (const kept of [LEDGER, SURVEY, "documentName", ledger.id, survey.id, VERDICT]) {
        expect(stored).not.toContain(kept);
      }
    }
    await core.close();
  });

  test("a Citation of a deleted Document comes back inside its Folder and stays a footnote outside it", async () => {
    const { core, ledger, vault, exported, reopened } = await setupWithWall();
    const bytes = await exported([
      { type: "paragraph", content: [text("Gone."), citationNode(ledger, LEDGER)] },
    ]);
    await core.deleteDocument(ledger.id);
    const inside = await reopened(bytes, vault.id);
    expect(collectNodes(inside.client, CITATION_NODE)).toHaveLength(1);
    const { client } = await reopened(bytes, null);
    expect(collectNodes(client, CITATION_NODE)).toHaveLength(0);
    expect(collectNodes(client, FOOTNOTE_NODE)).toHaveLength(1);
    expect(wordReportOf(client.doc)?.citations).toMatchObject({ restored: 0, outOfReach: 1 });
    await core.close();
  });

  test("a footnote edited with tracked changes on stays as Word kept it and counts as changed, with its cross-reference", async () => {
    const { core, exported, survey, reopened } = await setupWithWall();
    const bytes = await exported([
      { type: "paragraph", content: [text("First."), citationNode(survey, SURVEY)] },
      { type: "paragraph", content: [text("Second."), citationNode(survey, SURVEY)] },
    ]);
    const edited = rewritePart(bytes, "word/footnotes.xml", (xml) =>
      xml.replace(
        /(<\/w:r>)(<\/w:p><\/w:footnote><\/w:footnotes>)/,
        '$1<w:ins w:id="501" w:author="Ada" w:date="2026-12-21T00:00:00Z"><w:r><w:t xml:space="preserve"> and 2</w:t></w:r></w:ins>$2',
      ),
    );
    expect(part(unzip(edited), "word/footnotes.xml")).toContain("<w:ins ");
    const { client, mindId } = await reopened(edited, null);
    expect(collectNodes(client, CITATION_NODE)).toHaveLength(0);
    expect(wordReportOf(client.doc)?.citations).toEqual({
      restored: 0,
      changed: 2,
      unknown: 0,
      outOfReach: 0,
      tracked: 0,
    });
    expect(Buffer.compare(edited, Buffer.from((await exportDocx(core, mindId)).data))).toBe(0);
    await core.close();
  });

  // protects=a Word file goes out, and opens, when the database refuses the record of its Citations, new or written back into an imported file (#109); fails_when=a full disk or a locked database costs the User the export
  test("a database that refuses the record of a file's Citations never stops the export", async () => {
    const { log, entries } = recordingLog();
    const { core, dataDir, docs } = await setupWithDocs([{ name: "Survey.txt", text: SURVEY }], {
      log,
    });
    const [survey] = docs;
    if (!survey) throw new Error("Expected document");
    const cited = (words: string): JSONContent => ({
      type: "paragraph",
      content: [text(words), citationNode(survey, SURVEY)],
    });
    const mind = await core.createMind({ title: "Quays" });
    writeMind(await connectToMind(core, mind.id), [cited("First.")]);
    const original = Buffer.from((await exportDocx(core, mind.id)).data);
    const reopened = async (bytes: Buffer) =>
      importWordBytes(core, await createTempDataFolder(), bytes, { origin: "own" });
    const patched = await reopened(original);
    editMind(patched.client, (content) => [...content, cited("Second.")]);
    const fresh = await core.createMind({ title: "New quays" });
    writeMind(await connectToMind(core, fresh.id), [cited("Third.")]);

    const rows = countRows(dataDir);
    queryDatabase(
      dataDir,
      `CREATE TRIGGER refuse_marks BEFORE INSERT ON word_export_citations
       BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`,
    );
    const freshBytes = Buffer.from((await exportDocx(core, fresh.id)).data);
    const patchedBytes = Buffer.from((await exportDocx(core, patched.mindId)).data);
    expect(countRows(dataDir)).toBe(rows);
    expect(entries.filter((entry) => entry.level === "error")).toEqual([
      {
        level: "error",
        event: "export.citationMarksNotSaved",
        fields: { mindId: fresh.id, marks: 1, message: "database or disk is full" },
      },
      {
        level: "error",
        event: "export.citationMarksNotSaved",
        fields: { mindId: patched.mindId, marks: 2, message: "database or disk is full" },
      },
    ]);

    const freshAgain = await reopened(freshBytes);
    expect(collectNodes(freshAgain.client, FOOTNOTE_NODE).map((n) => plainText(n.content))).toEqual(
      [expect.stringContaining("Survey")],
    );
    expect(wordReportOf(freshAgain.client.doc)?.citations).toMatchObject({
      restored: 0,
      unknown: 1,
    });
    const patchedAgain = await reopened(patchedBytes);
    expect(wordReportOf(patchedAgain.client.doc)?.citations).toMatchObject({
      restored: 1,
      unknown: 1,
    });
    await core.close();
  });

  test("a footnote that also names a source kept inside a Folder stays whole, and only as text", async () => {
    const { core, ledger, survey, reopened } = await setupWithWall();
    const mind = await core.createMind({ title: "Outside" });
    const client = await connectToMind(core, mind.id);
    client.doc.transact(() => {
      setCitationStyle(client.doc.getMap(MIND_SETTINGS_FIELD), "chicago-notes");
    });
    writeMind(client, [
      {
        type: "paragraph",
        content: [text("Both."), citationNode(survey, SURVEY), citationNode(ledger, LEDGER)],
      },
    ]);
    const bytes = Buffer.from((await exportDocx(core, mind.id)).data);
    const [footnote] = Object.values(footnotesOf(part(unzip(bytes), "word/footnotes.xml")));
    expect(footnote).toContain("Survey");
    expect(footnote).toContain("Kept inside Its Folder");
    expect(footnote).not.toContain("Vault");
    const again = await reopened(bytes, null);
    expect(collectNodes(again.client, CITATION_NODE)).toHaveLength(0);
    expect(collectNodes(again.client, FOOTNOTE_NODE).map((n) => plainText(n.content))).toEqual([
      footnote,
    ]);
    await core.close();
  });

  test("a Document's name with a character Word can't hold still brings its Citation back", async () => {
    const { core, docs } = await setupWithDocs([{ name: "Survey.txt", text: SURVEY }]);
    const [survey] = docs;
    if (!survey) throw new Error("Expected document");
    await core.renameDocument(survey.id, "North\u000bquay survey");
    const mind = await core.createMind({ title: "Quays" });
    writeMind(await connectToMind(core, mind.id), [
      {
        type: "paragraph",
        content: [
          text("First."),
          citationNode({ ...survey, name: "North\u000bquay survey" }, SURVEY),
        ],
      },
    ]);
    const bytes = Buffer.from((await exportDocx(core, mind.id)).data);
    const { client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
      origin: "own",
    });
    expect(wordReportOf(client.doc)?.citations).toMatchObject({ restored: 1, changed: 0 });
    await core.close();
  });

  test("a cross-reference whose footnote was deleted in Word brings its Citation back, and the footnote counts as gone", async () => {
    const { core, exported, survey, reopened } = await setupWithWall();
    const bytes = await exported([
      { type: "paragraph", content: [text("First."), citationNode(survey, SURVEY)] },
      { type: "paragraph", content: [text("Second."), citationNode(survey, SURVEY)] },
    ]);
    const without = rewritePart(bytes, "word/document.xml", (xml) =>
      xml.replace(/<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference [^>]*\/>.*?<\/w:r>/s, ""),
    );
    expect(part(unzip(without), "word/document.xml")).not.toContain("w:footnoteReference");
    const { client } = await reopened(without, null);
    expect(wordReportOf(client.doc)?.citations).toMatchObject({
      restored: 1,
      changed: 0,
      missing: 1,
    });
    await core.close();
  });

  test("a restored Citation goes to the list at the end when the export puts them there", async () => {
    const { core, exported, survey, reopened } = await setupWithWall();
    const bytes = await exported([
      { type: "paragraph", content: [text("First."), citationNode(survey, SURVEY)] },
      { type: "paragraph", content: [text("Second."), citationNode(survey, SURVEY)] },
      { type: "paragraph", content: [text("Uncited.")] },
    ]);
    const { mindId } = await reopened(bytes, null);
    const listed = unzip((await exportDocx(core, mindId, { citationPlace: "list" })).data);
    const document = part(listed, "word/document.xml");
    expect(document).not.toContain("w:footnoteReference");
    expect(document).not.toContain("NOTEREF");
    expect(document.match(/\[1\]/g)).toHaveLength(3);
    const footnotes = await exportDocx(core, mindId, { citationPlace: "footnotes" });
    expect(Buffer.compare(bytes, Buffer.from(footnotes.data))).toBe(0);
    await core.close();
  });

  test("a cross-reference is written anew when the bookmark it points at is deleted from the Note", async () => {
    const { core, exported, survey, reopened } = await setupWithWall();
    const bytes = await exported([
      { type: "paragraph", content: [text("First."), citationNode(survey, SURVEY)] },
      { type: "paragraph", content: [text("Second."), citationNode(survey, SURVEY)] },
    ]);
    const { client, mindId } = await reopened(bytes, null);
    editMind(client, ([first, ...rest]) => [
      { ...first, content: (first?.content ?? []).filter((n) => n.type !== WORD_ATOM_NODE) },
      ...rest,
    ]);
    const document = part(unzip((await exportDocx(core, mindId)).data), "word/document.xml");
    const names = new Set([...document.matchAll(/w:name="([^"]+)"/g)].map(([, name]) => name));
    for (const [, target] of document.matchAll(/NOTEREF ([^\s<\\]+)/g)) {
      expect(names).toContain(target);
    }
    expect(document.match(/<w:footnoteReference |NOTEREF /g)).toHaveLength(2);
    await core.close();
  });

  test("a NOTEREF whose _im_ bookmark LibreOffice moved between instrText and separate restores with its judgement and re-exports cleanly (#4949)", async () => {
    const { core, docs } = await setupWithDocs([
      { name: "Statute.txt", text: "Shared statute applies across ports." },
    ]);
    const [statute] = docs;
    if (!statute) throw new Error("Expected document");

    const mind = await core.createMind({ title: "LibreOffice NOTEREF" });
    const client = await connectToMind(core, mind.id);
    const judged: Partial<CitationAttributes> = {
      check: "contradicted",
      verdict: "Statute says otherwise.",
      verdictDocuments: [statute.id],
      foundByCheck: true,
    };
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          text("First sentence invokes the statute."),
          citationNode(statute, "Shared statute applies across ports.", 1, judged),
        ],
      },
      {
        type: "paragraph",
        content: [
          text("Second sentence invokes the same statute."),
          citationNode(statute, "Shared statute applies across ports.", 1, judged),
        ],
      },
    ]);

    const exported = Buffer.from((await exportDocx(core, mind.id)).data);
    // Rewrite the exported fldSimple NOTEREF into LibreOffice's complex field form where
    // <w:bookmarkStart> sits between <w:instrText> and <w:fldChar w:fldCharType="separate"/>.
    const libreOfficeLike = rewritePart(exported, "word/document.xml", (xml) =>
      xml.replace(
        /<w:bookmarkStart w:id="(\d+)" w:name="(_im_[0-9a-f]{16})"\/>\s*<w:fldSimple w:instr="([^"]*NOTEREF[^"]*)"[^>]*>([\s\S]*?)<\/w:fldSimple>\s*<w:bookmarkEnd w:id="\1"\/>/,
        (_, id: string, name: string, instr: string, inner: string) =>
          `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
          `<w:r><w:instrText xml:space="preserve">${instr}</w:instrText></w:r>` +
          `<w:bookmarkStart w:id="${id}" w:name="${name}"/>` +
          `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
          inner +
          `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
          `<w:bookmarkEnd w:id="${id}"/>`,
      ),
    );
    expect(part(unzip(libreOfficeLike), "word/document.xml")).toContain("w:instrText");

    const imported = await importWordBytes(core, await createTempDataFolder(), libreOfficeLike, {
      origin: "own",
      name: "LibreOffice.docx",
    });
    const citations = collectNodes(imported.client, CITATION_NODE);
    expect(citations).toHaveLength(2);
    expect(citations.every((c) => c.attrs?.verdict === "Statute says otherwise.")).toBe(true);
    expect(wordReportOf(imported.client.doc)?.citations).toEqual({
      restored: 2,
      changed: 0,
      unknown: 0,
      outOfReach: 0,
      tracked: 0,
    });

    // When the second sentence is rewritten, its judgement drops while the first keeps its judgement.
    const edited = rewritePart(libreOfficeLike, "word/document.xml", (xml) =>
      xml.replace(
        "Second sentence invokes the same statute.",
        "Second sentence was rewritten in LibreOffice.",
      ),
    );
    const importedEdited = await importWordBytes(core, await createTempDataFolder(), edited, {
      origin: "own",
      name: "LibreOfficeEdited.docx",
    });
    const editedCitations = collectNodes(importedEdited.client, CITATION_NODE);
    expect(editedCitations).toHaveLength(2);
    expect(editedCitations[0]?.attrs?.verdict).toBe("Statute says otherwise.");
    expect(editedCitations[1]?.attrs?.verdict).toBeUndefined();
    expect(editedCitations[1]?.attrs?.check).not.toBe("contradicted");

    // Re-exporting the imported Note produces a clean Word file whose Citations still restore.
    const reExported = Buffer.from((await exportDocx(core, imported.mindId)).data);
    const roundTripped = await importWordBytes(core, await createTempDataFolder(), reExported, {
      origin: "own",
      name: "RoundTripped.docx",
    });
    expect(collectNodes(roundTripped.client, CITATION_NODE)).toHaveLength(2);
    await core.close();
  });

  test("two concurrent exports of one Note keep both sentences' judgement matches (#4949)", async () => {
    const { core, docs } = await setupWithDocs([{ name: "Source.txt", text: SURVEY }]);
    const [doc] = docs;
    if (!doc) throw new Error("Expected document");

    const mind = await core.createMind({ title: "Concurrent" });
    const client = await connectToMind(core, mind.id);
    const judged: Partial<CitationAttributes> = {
      check: "contradicted",
      verdict: "Boat count differs.",
      verdictDocuments: [doc.id],
      foundByCheck: true,
    };
    writeMind(client, [
      {
        type: "paragraph",
        content: [text("Version one sentence."), citationNode(doc, SURVEY, 1, judged)],
      },
    ]);
    await client.settled();

    const firstExport = exportDocx(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [text("Version two sentence."), citationNode(doc, SURVEY, 1, judged)],
      },
    ]);
    await client.settled();
    const secondExport = exportDocx(core, mind.id);
    const [fileOne, fileTwo] = await Promise.all([firstExport, secondExport]);

    const impOne = await importWordBytes(
      core,
      await createTempDataFolder(),
      Buffer.from(fileOne.data),
      {
        origin: "own",
      },
    );
    const impTwo = await importWordBytes(
      core,
      await createTempDataFolder(),
      Buffer.from(fileTwo.data),
      {
        origin: "own",
      },
    );
    expect(collectNodes(impOne.client, CITATION_NODE)[0]?.attrs?.verdict).toBe(
      "Boat count differs.",
    );
    expect(collectNodes(impTwo.client, CITATION_NODE)[0]?.attrs?.verdict).toBe(
      "Boat count differs.",
    );
    await core.close();
  });
});
