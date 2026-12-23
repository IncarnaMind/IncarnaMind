/**
 * What comes back with a Citation when a Word file IncarnaMind saved is opened again (#4949): what
 * was said of its sentence only on that sentence, every mark lost in Word counted, and an import
 * that goes on whole after it was cut short. Files are edited as Word leaves them.
 */
import { createHash } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { CITATION_NODE, type CitationAttributes, type Core, WORD_ATOM_NODE } from "../../src/core";
import { citationState } from "../../src/shared/citations";
import {
  readWordAtom,
  wordFileOf,
  wordImportProgressOf,
  wordOriginOf,
  wordReportOf,
} from "../../src/shared/wordFiles";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { waitForDocuments, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import {
  changedEntries,
  citationNode,
  collectNodes,
  exportDocx,
  LEDGER,
  rewritePart,
  SURVEY,
  setupWithDocs,
  setupWithWall,
  text,
  VERDICT,
} from "../helpers/wordCitations";
import { importWordBytes } from "../helpers/wordMinds";

const DOCUMENT = "word/document.xml";
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const cell = (type: "tableCell" | "tableHeader", ...content: JSONContent[]): JSONContent => ({
  type,
  content: [paragraph(...content)],
});
const row = (...content: JSONContent[]): JSONContent => ({ type: "tableRow", content });

const citations = (client: MindClient) =>
  collectNodes(client, CITATION_NODE).map((node) => node.attrs as CitationAttributes);
const reported = (client: MindClient) => wordReportOf(client.doc)?.citations;

/** What of a Citation speaks of its sentence. */
const judgement = (citation: CitationAttributes | undefined) => ({
  check: citation?.check,
  verdict: citation?.verdict ?? null,
  verdictDocuments: citation?.verdictDocuments ?? null,
  foundByCheck: citation?.foundByCheck ?? null,
  keptOver: citation?.keptOver ?? null,
  unsure: citation?.unsure ?? null,
  quotedWords: citation?.quotedWords ?? null,
});
const NO_JUDGEMENT = {
  verdict: null,
  verdictDocuments: null,
  foundByCheck: null,
  keptOver: null,
  unsure: null,
  quotedWords: null,
};

async function setup() {
  const { core, dataDir, sourcesDir, docs, paths } = await setupWithDocs([
    { name: "Ledger.txt", text: LEDGER },
    { name: "Survey.txt", text: SURVEY },
  ]);
  const [ledger, survey] = docs;
  if (!ledger || !survey) throw new Error("Expected two documents");
  const judged: Partial<CitationAttributes> = {
    check: "contradicted",
    verdict: VERDICT,
    verdictDocuments: [ledger.id],
    foundByCheck: true,
    keptOver: ledger.contentHash,
  };
  /** A Note holding `content`, as Word gets it. */
  const saved = async (content: JSONContent[], title = "Accounts") => {
    const mind = await core.createMind({ title });
    const client = await connectToMind(core, mind.id);
    writeMind(client, content);
    return { mindId: mind.id, client, bytes: Buffer.from((await exportDocx(core, mind.id)).data) };
  };
  const reopened = async (bytes: Buffer, into: Core = core) =>
    importWordBytes(into, await createTempDataFolder(), bytes, { origin: "own" });
  const contradicted = citationNode(ledger, LEDGER, 1, judged);
  return {
    core,
    dataDir,
    sourcesDir,
    paths,
    ledger,
    survey,
    judged,
    contradicted,
    saved,
    reopened,
  };
}

const inDocument = (bytes: Buffer, edit: (xml: string) => string): Buffer => {
  const edited = rewritePart(bytes, DOCUMENT, edit);
  expect(part(unzip(edited), DOCUMENT)).not.toBe(part(unzip(bytes), DOCUMENT));
  return edited;
};

const tracked = (name: "ins" | "del", inside: string) =>
  `<w:${name} w:id="900" w:author="Ada" w:date="2026-12-21T00:00:00Z">${inside}</w:${name}>`;

describe("A judgement comes back only with the sentence it was made on (#4949)", () => {
  const SENTENCES = "The harbour is old. The ledger shows 9,000 crowns.";
  const kept = { check: "contradicted", verdict: VERDICT, foundByCheck: true };
  const dropped = { check: "not-checked", ...NO_JUDGEMENT };

  test.each<[string, (xml: string) => string, object]>([
    ["a word rewritten", (xml) => xml.replace("9,000 crowns", "9,931 crowns"), dropped],
    ["a word taken out", (xml) => xml.replace("The ledger shows", "Ledger shows"), dropped],
    [
      "a word struck out with changes tracked",
      (xml) =>
        xml.replace(
          /<w:r>(?:(?!<\/w:r>).)*<w:t[^>]*>The harbour is old\. The ledger shows 9,000 crowns\.<\/w:t><\/w:r>/s,
          `<w:r><w:t xml:space="preserve">The harbour is old. The ledger </w:t></w:r>${tracked("del", '<w:r><w:delText xml:space="preserve">shows </w:delText></w:r>')}<w:r><w:t>9,000 crowns.</w:t></w:r>`,
        ),
      dropped,
    ],
    [
      "a word added with changes tracked",
      (xml) =>
        xml.replace(
          /<w:r>(?:(?!<\/w:r>).)*<w:t[^>]*>The harbour is old\. The ledger shows 9,000 crowns\.<\/w:t><\/w:r>/s,
          `<w:r><w:t xml:space="preserve">The harbour is old. The ledger </w:t></w:r>${tracked("ins", '<w:r><w:t xml:space="preserve">never </w:t></w:r>')}<w:r><w:t>shows 9,000 crowns.</w:t></w:r>`,
        ),
      dropped,
    ],
    [
      "a link struck out with changes tracked",
      (xml) =>
        xml.replace(
          /<w:r>(?:(?!<\/w:r>).)*<w:t[^>]*>The harbour is old\. The ledger shows 9,000 crowns\.<\/w:t><\/w:r>/s,
          `<w:r><w:t xml:space="preserve">The harbour is old. The ledger </w:t></w:r>${tracked("del", '<w:hyperlink w:anchor="note"><w:r><w:delText xml:space="preserve">never </w:delText></w:r></w:hyperlink>')}<w:r><w:t>shows 9,000 crowns.</w:t></w:r>`,
        ),
      dropped,
    ],
    [
      "another sentence changed with changes tracked",
      (xml) =>
        xml.replace(
          "The harbour is old.",
          `The harbour is </w:t></w:r>${tracked("del", '<w:r><w:delText xml:space="preserve">very </w:delText></w:r>')}<w:r><w:t xml:space="preserve">old.`,
        ),
      kept,
    ],
    ["another sentence rewritten", (xml) => xml.replace("harbour is old", "quay is new"), kept],
    [
      "the same words in several runs",
      (xml) =>
        xml.replace(
          "The ledger shows",
          'The </w:t></w:r><w:r><w:t xml:space="preserve">ledger shows',
        ),
      kept,
    ],
    ["a paragraph added", (xml) => xml.replace("<w:body>", "<w:body><w:p/>"), kept],
  ])("%s", async (_, edit, expected) => {
    const { core, contradicted, saved, reopened } = await setup();
    const { bytes } = await saved([paragraph(text(SENTENCES), contradicted)]);
    const { client } = await reopened(inDocument(bytes, edit));
    expect(citations(client)).toHaveLength(1);
    expect(judgement(citations(client)[0])).toMatchObject(expected);
    expect(reported(client)).toMatchObject({ restored: 1, changed: 0 });
    await core.close();
  });

  test.each<[string, (xml: string) => string, object]>([
    ["its row's name", (xml) => xml.replace("Quay dues", "Harbour dues"), dropped],
    ["its column's name", (xml) => xml.replace("In 1891", "In 1892"), dropped],
    [
      "nothing, a word of its row's name made bold",
      (xml) =>
        xml.replace(
          "Quay dues",
          'Quay </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">dues',
        ),
      kept,
    ],
    ["another row", (xml) => xml.replace("Rents", "Leases"), kept],
  ])("in a table's cell, rewritten: %s", async (_, edit, expected) => {
    const { core, contradicted, saved, reopened } = await setup();
    const { bytes } = await saved([
      {
        type: "table",
        content: [
          row(cell("tableHeader", text("Income")), cell("tableHeader", text("In 1891"))),
          row(cell("tableCell", text("Quay dues")), cell("tableCell", text("9,000"), contradicted)),
          row(cell("tableCell", text("Rents")), cell("tableCell", text("12"))),
        ],
      },
    ]);
    const { client } = await reopened(inDocument(bytes, edit));
    expect(judgement(citations(client)[0])).toMatchObject(expected);
    await core.close();
  });

  test.each<[string, (xml: string) => string, object]>([
    [
      "a word of it made bold",
      (xml) =>
        xml.replace(
          "Quay dues",
          'Quay </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">dues',
        ),
      kept,
    ],
    ["it rewritten", (xml) => xml.replace("Quay dues", "Harbour dues"), dropped],
  ])("in a cell whose row's name is a change that waits, %s", async (_, edit, expected) => {
    const { core, contradicted, saved, reopened } = await setup();
    const waits = [{ type: "proposalInsert", attrs: { id: "c1", request: "r1" } }];
    const { bytes } = await saved([
      {
        type: "table",
        content: [
          row(cell("tableHeader", text("Income")), cell("tableHeader", text("In 1891"))),
          row(
            cell("tableCell", { ...text("Quay dues"), marks: waits }),
            cell("tableCell", text("9,000"), contradicted),
          ),
        ],
      },
    ]);
    expect(part(unzip(bytes), DOCUMENT)).toMatch(/<w:ins [^>]*>.*Quay dues.*<\/w:ins>/s);
    const { client } = await reopened(inDocument(bytes, edit));
    expect(judgement(citations(client)[0])).toMatchObject(expected);
    await core.close();
  });

  test.each(["contradicted", "unsupported", "not-checked"] as const)(
    "a Citation that was %s says so again, though its quote is still found",
    async (check) => {
      const { core, ledger, judged, saved, reopened } = await setup();
      const { bytes } = await saved([
        paragraph(text(SENTENCES), citationNode(ledger, LEDGER, 1, { ...judged, check })),
      ]);
      const { client } = await reopened(bytes);
      const [citation] = citations(client);
      expect(judgement(citation)).toMatchObject({
        check,
        verdict: VERDICT,
        verdictDocuments: [ledger.id],
        foundByCheck: true,
        keptOver: ledger.contentHash,
      });
      expect(citationState(citation ?? {}, await core.listDocuments()).check).toBe(check);
      await core.close();
    },
  );

  test("a found Citation on a rewritten sentence is found, with nothing said of the old one", async () => {
    const { core, ledger, judged, saved, reopened } = await setup();
    const { bytes } = await saved([
      paragraph(
        text(SENTENCES),
        citationNode(ledger, LEDGER, 1, { ...judged, check: "found", verdict: "It agrees." }),
      ),
    ]);
    const { client } = await reopened(inDocument(bytes, (xml) => xml.replace("9,000", "9,100")));
    expect(judgement(citations(client)[0])).toEqual({ check: "found", ...NO_JUDGEMENT });
    await core.close();
  });

  test("each file brings back what its own record says, whichever was saved last", async () => {
    const { core, contradicted, saved, reopened } = await setup();
    const { bytes } = await saved([paragraph(text(SENTENCES), contradicted)]);
    const rewritten = await reopened(inDocument(bytes, (xml) => xml.replace("9,000", "9,100")));
    const again = Buffer.from((await exportDocx(core, rewritten.mindId)).data);
    // Untouched since, the second Note's file carries the first one's mark.
    expect(part(unzip(again), DOCUMENT).match(/_im_\w+/)?.[0]).toBe(
      part(unzip(bytes), DOCUMENT).match(/_im_\w+/)?.[0],
    );
    expect(judgement(citations((await reopened(bytes)).client)[0])).toMatchObject(kept);
    expect(judgement(citations((await reopened(again)).client)[0])).toMatchObject(dropped);
    await core.close();
  });

  test("a sentence rewritten in the Note keeps what the Note says in each file saved", async () => {
    const { core, contradicted, saved, reopened } = await setup();
    const { bytes, client, mindId } = await saved([paragraph(text(SENTENCES), contradicted)]);
    editMind(client, ([first]) => [
      {
        ...first,
        content: [text("The ledger shows 8,000 crowns."), ...(first?.content ?? []).slice(1)],
      },
    ]);
    const second = Buffer.from((await exportDocx(core, mindId)).data);
    for (const file of [bytes, second]) {
      expect(judgement(citations((await reopened(file)).client)[0])).toMatchObject(kept);
    }
    await core.close();
  });

  test("a verdict that doesn't name its Documents stays behind where a Folder keeps its own inside", async () => {
    const { core, survey, vault, exported, reopened } = await setupWithWall();
    const bytes = await exported([
      paragraph(
        text("The quay is full."),
        citationNode(survey, SURVEY, 1, { check: "unsupported", verdict: VERDICT }),
      ),
    ]);
    const outside = await reopened(bytes, null);
    expect(judgement(citations(outside.client)[0])).toEqual({
      check: "unsupported",
      ...NO_JUDGEMENT,
    });
    await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: false });
    const open = await reopened(bytes, null);
    expect(judgement(citations(open.client)[0])).toMatchObject({
      check: "unsupported",
      verdict: VERDICT,
    });
    await core.close();
  });
});

describe("Which record a mark comes back from (#4949)", () => {
  const shared = (survey: Parameters<typeof citationNode>[0]) => [
    paragraph(text("The quay is full."), citationNode(survey, SURVEY)),
    paragraph(text("The quay stays full."), citationNode(survey, SURVEY)),
  ];
  const inFootnotes = (bytes: Buffer, edit: (xml: string) => string) =>
    rewritePart(bytes, "word/footnotes.xml", edit);

  test("a shared footnote's words are read for each mark that points at it", async () => {
    const { core, survey, saved, reopened } = await setup();
    const { bytes } = await saved(shared(survey));
    const edited = await reopened(inFootnotes(bytes, (xml) => xml.replace("p. 1", "p. 9")));
    expect(citations(edited.client)).toEqual([]);
    expect(reported(edited.client)).toMatchObject({ restored: 0, changed: 2 });
    const spaced = await reopened(inFootnotes(bytes, (xml) => xml.replace("p. 1<", "p. 1  <")));
    expect(reported(spaced.client)).toMatchObject({ restored: 2, changed: 0 });
    await core.close();
  });

  test("a Citation judged again in a second Note gets a mark of its own, and the first file says what it said", async () => {
    const { core, ledger, judged, saved, reopened } = await setup();
    const { bytes } = await saved([paragraph(text("It is short."), citationNode(ledger, LEDGER))]);
    const second = await reopened(bytes);
    editMind(second.client, (blocks) =>
      blocks.map((block) => ({
        ...block,
        content: (block.content ?? []).map((node) =>
          node.type === CITATION_NODE ? { ...node, attrs: { ...node.attrs, ...judged } } : node,
        ),
      })),
    );
    const again = Buffer.from((await exportDocx(core, second.mindId)).data);
    expect(judgement(citations((await reopened(bytes)).client)[0])).toEqual({
      check: "found",
      ...NO_JUDGEMENT,
    });
    expect(judgement(citations((await reopened(again)).client)[0])).toMatchObject({
      check: "contradicted",
      verdict: VERDICT,
    });
    await core.close();
  });

  test("a file saved again unchanged keeps its records as they are", async () => {
    const { core, dataDir, contradicted, saved, reopened } = await setup();
    const { bytes } = await saved([paragraph(text("The ledger is short."), contradicted)]);
    const { mindId } = await reopened(bytes);
    const rows = () => [
      queryDatabase(dataDir, "SELECT * FROM word_export_citations ORDER BY id"),
      queryDatabase(dataDir, "SELECT * FROM word_export_files ORDER BY id"),
    ];
    await exportDocx(core, mindId);
    const before = rows();
    expect(before.map((each) => each.length)).toEqual([2, 2]);
    await exportDocx(core, mindId);
    expect(rows()).toEqual(before);
    await core.close();
  });

  test("a Citation is checked again as it comes back", async () => {
    const { core, ledger, saved, reopened } = await setup();
    const { bytes } = await saved([
      paragraph(text("The ledger is short."), citationNode(ledger, "The ledger shows nothing.")),
    ]);
    expect(citations((await reopened(bytes)).client)[0]).toMatchObject({
      check: "not-found",
      checkReason: "quote-not-on-pages",
    });
    await core.close();
  });
});

describe("Every Citation lost in Word is counted (#4949)", () => {
  const three = (survey: Parameters<typeof citationNode>[0], ledger: typeof survey) => [
    paragraph(text("The quay is full."), citationNode(survey, SURVEY)),
    paragraph(text("The quay stays full."), citationNode(survey, SURVEY)),
    paragraph(text("The ledger is short."), citationNode(ledger, LEDGER)),
  ];
  const withoutParagraph = (words: string) => (xml: string) =>
    xml.replace(new RegExp(`<w:p>(?:(?!</w:p>).)*${words}.*?</w:p>`, "s"), "");
  const REFERENCE = /<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference [^>]*\/>.*?<\/w:r>/s;

  test("a footnote deleted, and a paragraph with its footnote", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes } = await saved(three(survey, ledger));
    expect(reported((await reopened(bytes)).client)).not.toHaveProperty("missing");
    const deleted = await reopened(inDocument(bytes, withoutParagraph("The ledger is short")));
    expect(reported(deleted.client)).toMatchObject({ restored: 2, changed: 0, missing: 1 });
    const unmarked = await reopened(
      inDocument(bytes, (xml) => {
        const last = [...xml.matchAll(new RegExp(REFERENCE, "gs"))].at(-1);
        return xml.replace(String(last?.[0]), "");
      }),
    );
    expect(reported(unmarked.client)).toMatchObject({ restored: 2, missing: 1 });
    await core.close();
  });

  test("the paragraph with the footnote two sentences share is deleted: the other keeps its Citation", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes } = await saved(three(survey, ledger));
    const { client, mindId } = await reopened(
      inDocument(bytes, withoutParagraph("The quay is full")),
    );
    expect(citations(client).map((each) => each.documentId)).toEqual([survey.id, ledger.id]);
    expect(reported(client)).toMatchObject({ restored: 2, changed: 0, missing: 1 });
    const again = Buffer.from((await exportDocx(core, mindId)).data);
    expect(part(unzip(again), DOCUMENT).match(/<w:footnoteReference /g)).toHaveLength(2);
    expect(part(unzip(again), DOCUMENT)).not.toContain("NOTEREF");
    expect(reported((await reopened(again)).client)).toMatchObject({ restored: 2 });
    await core.close();
  });

  test("a file saved with fewer Citations than a later one lost none", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes, client, mindId } = await saved(three(survey, ledger).slice(0, 1));
    writeMind(client, three(survey, ledger));
    await exportDocx(core, mindId);
    expect(reported((await reopened(bytes)).client)).toEqual({
      restored: 1,
      changed: 0,
      unknown: 0,
      outOfReach: 0,
      tracked: 0,
    });
    await core.close();
  });

  test("only the file's own record says a Citation is gone, whatever other saves held", async () => {
    const { core, dataDir, survey, ledger, saved, reopened } = await setup();
    const [full, , short] = three(survey, ledger);
    if (!full || !short) throw new Error("Expected paragraphs");
    const long = paragraph(text("The ledger is long."), citationNode(ledger, "9,931 crowns"));
    const missing = async (bytes: Buffer) => reported((await reopened(bytes)).client)?.missing ?? 0;
    const withoutShort = withoutParagraph("The ledger is short");

    const { bytes: first, client, mindId } = await saved([full, short]);
    writeMind(client, [full, short, long]);
    const second = Buffer.from((await exportDocx(core, mindId)).data);
    writeMind(client, [full, long]);
    const third = Buffer.from((await exportDocx(core, mindId)).data);
    for (const bytes of [first, second, third]) expect(await missing(bytes)).toBe(0);
    expect(await missing(inDocument(first, withoutShort))).toBe(1);
    // What is left is just what the third save held.
    expect(await missing(inDocument(second, withoutShort))).toBe(1);
    const emptied = inDocument(first, (xml) =>
      withoutParagraph("The quay is full")(withoutShort(xml)),
    );
    expect(await missing(emptied)).toBe(2);

    // The Note made from the file saves it with its own Citations as a file of its own.
    const other = await reopened(inDocument(first, withoutShort));
    expect(await missing(Buffer.from((await exportDocx(core, other.mindId)).data))).toBe(0);

    queryDatabase(
      dataDir,
      "DELETE FROM word_export_files WHERE id = (SELECT id FROM word_export_files ORDER BY rowid LIMIT 1)",
    );
    expect(await missing(first)).toBe(0);
    expect(await missing(inDocument(first, withoutShort))).toBe(0);
    await core.close();
  });

  test("a file without an id of its own says nothing is gone", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes, client, mindId } = await saved(three(survey, ledger));
    const own = part(unzip(bytes), "docProps/custom.xml");
    expect(own).toMatch(/name="_im_file"><vt:lpwstr>[0-9a-f]{32}</);
    const unnamed = rewritePart(bytes, "docProps/custom.xml", (xml) =>
      xml.replace(/<property.*<\/property>/s, ""),
    );
    const cut = inDocument(unnamed, withoutParagraph("The ledger is short"));
    expect(reported((await reopened(cut)).client)).not.toHaveProperty("missing");
    // Saved again with the same Citations it is the same file, and without any it carries no id.
    expect(
      part(unzip(Buffer.from((await exportDocx(core, mindId)).data)), "docProps/custom.xml"),
    ).toBe(own);
    writeMind(client, [paragraph(text("The quay is full."))]);
    expect(unzip((await exportDocx(core, mindId)).data).has("docProps/custom.xml")).toBe(false);
    await core.close();
  });

  test("the id goes beside the properties a file has, and is left out once no Citation is", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes } = await saved(three(survey, ledger));
    const client = `<op:property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="7" name="Client"><vt:lpwstr>Harbour &amp; Co</vt:lpwstr></op:property>`;
    const withClient = rewritePart(
      bytes,
      "docProps/custom.xml",
      (xml) =>
        `${xml.slice(0, xml.indexOf("<Properties"))}<op:Properties xmlns:op="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${client}</op:Properties>`,
    );
    const again = await reopened(withClient);
    const named = Buffer.from((await exportDocx(core, again.mindId)).data);
    expect(changedEntries(withClient, named)).toEqual(["docProps/custom.xml"]);
    expect(part(unzip(named), "docProps/custom.xml")).toContain(client);
    expect(part(unzip(named), "docProps/custom.xml")).toMatch(/pid="8" name="_im_file"/);
    const cut = inDocument(named, withoutParagraph("The ledger is short"));
    const last = await reopened(cut);
    expect(reported(last.client)).toMatchObject({ missing: 1 });
    writeMind(last.client, [paragraph(text("The quay is full."))]);
    const none = part(
      unzip(Buffer.from((await exportDocx(core, last.mindId)).data)),
      "docProps/custom.xml",
    );
    expect(none).toContain(client);
    expect(none).not.toContain("_im_file");
    await core.close();
  });

  test("a mark whose name a program gave to another sentence's footnote brings back only its own", async () => {
    const { core, ledger, saved, reopened } = await setup();
    const { bytes } = await saved([
      paragraph(text("The ledger is short."), citationNode(ledger, LEDGER)),
      paragraph(text("Nine thousand is wrong."), citationNode(ledger, "9,931 crowns")),
    ]);
    const { client } = await reopened(
      inDocument(bytes, (xml) => {
        const [first, second] = [...xml.matchAll(/_im_[0-9a-f]{16}/g)].map(([name]) => name);
        return xml.replace(String(second), String(first));
      }),
    );
    expect(citations(client).map((each) => each.quote)).toEqual([LEDGER]);
    // Its own words stay: a reference to the footnote the two share.
    expect(collectNodes(client, WORD_ATOM_NODE).map((node) => node.attrs?.kind)).toContain("field");
    expect(reported(client)).toMatchObject({ restored: 1, changed: 1, missing: 1 });
    await core.close();
  });

  test.each(["ins", "del"] as const)(
    "a tracked change (%s) of the footnote's mark, inside its bookmark or around it",
    async (change) => {
      const { core, survey, ledger, saved, reopened } = await setup();
      const { bytes } = await saved(three(survey, ledger).slice(2));
      const inside = inDocument(bytes, (xml) =>
        xml.replace(REFERENCE, (mark) => tracked(change, mark)),
      );
      const around = inDocument(bytes, (xml) =>
        xml.replace(/<w:bookmarkStart [^>]*_im_.*?<w:bookmarkEnd [^>]*\/>/s, (mark) =>
          tracked(change, mark),
        ),
      );
      for (const file of [inside, around]) {
        const { client } = await reopened(file);
        expect(citations(client)).toEqual([]);
        expect(reported(client)).toEqual({
          restored: 0,
          changed: 0,
          unknown: 0,
          outOfReach: 0,
          tracked: 1,
        });
      }
      await core.close();
    },
  );

  test("a Citation whose bookmark was removed from the Note gets another, and comes back", async () => {
    const { core, survey, ledger, saved, reopened } = await setup();
    const { bytes } = await saved(three(survey, ledger));
    const { client, mindId } = await reopened(bytes);
    editMind(client, (blocks) =>
      blocks.map((block, index) =>
        index === 1
          ? block
          : {
              ...block,
              content: (block.content ?? []).filter(
                (node) =>
                  node.type !== WORD_ATOM_NODE ||
                  readWordAtom(node.attrs ?? {}).kind !== "bookmark",
              ),
            },
      ),
    );
    const again = Buffer.from((await exportDocx(core, mindId)).data);
    const back = await reopened(again);
    expect(citations(back.client).map((each) => each.documentId)).toEqual([
      survey.id,
      survey.id,
      ledger.id,
    ]);
    expect(reported(back.client)).toMatchObject({ restored: 3, changed: 0, unknown: 0 });
    await core.close();
  });

  test("a Note in Recently deleted still brings its file's Citations back, until it is deleted for good", async () => {
    const { core, dataDir, survey, ledger, saved, reopened } = await setup();
    const { bytes, mindId } = await saved(three(survey, ledger));
    await core.deleteMind(mindId);
    expect(reported((await reopened(bytes)).client)).toMatchObject({ restored: 3 });
    const fresh = await saved(three(survey, ledger), "Other accounts");
    await core.deleteMind(fresh.mindId);
    await core.deletePermanently([{ kind: "mind", id: fresh.mindId }]);
    for (const table of ["word_export_citations", "word_export_files"]) {
      expect(
        queryDatabase(dataDir, `SELECT 1 FROM ${table} WHERE mind_id = ?`, [fresh.mindId]),
      ).toEqual([]);
    }
    expect(reported((await reopened(fresh.bytes)).client)).toMatchObject({
      restored: 0,
      unknown: 3,
    });
    await core.close();
  });
});

describe("An import holds what it came from from its first moment (#4949)", () => {
  test("one whose Citations couldn't be looked up goes on at the next start, its file, origin and report with it", async () => {
    const { core, dataDir, contradicted, saved } = await setup();
    const { bytes } = await saved([paragraph(text("The ledger is short."), contradicted)]);
    const rename = (from: string, to: string) =>
      queryDatabase(dataDir, `ALTER TABLE ${from} RENAME TO ${to}`);
    rename("word_export_citations", "moved_away");
    const before = new Set((await core.listMinds()).map((mind) => mind.id));
    const path = await writeSourceFile(await createTempDataFolder(), "Returned.docx", bytes);
    await expect(core.importWordFile({ path, origin: "someone-else" })).rejects.toThrow();
    const made = (await core.listMinds()).find((mind) => !before.has(mind.id));
    if (!made) throw new Error("The import made no Note.");
    await core.close();
    rename("moved_away", "word_export_citations");

    const next = startCore(dataDir);
    const client = await connectToMind(next, made.id);
    await expect.poll(() => wordImportProgressOf(client.doc)).toBeNull();
    expect(wordFileOf(client.doc)?.name).toBe("Returned.docx");
    expect(wordOriginOf(client.doc)).toBe("someone-else");
    expect(reported(client)).toMatchObject({ restored: 1 });
    expect(judgement(citations(client)[0])).toMatchObject({ check: "contradicted" });
    await next.close();
  });

  test("a Folder that starts keeping its work inside while a long file is imported keeps it from the parts still to come", async () => {
    const { core, ledger, vault, exported } = await setupWithWall();
    await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: false });
    const filler = Array.from({ length: 250 }, (_, index) => paragraph(text(`Line ${index}.`)));
    const bytes = await exported([
      paragraph(text("The ledger opens."), citationNode(ledger, LEDGER)),
      ...filler,
      paragraph(text("The ledger closes."), citationNode(ledger, LEDGER)),
    ]);
    const path = await writeSourceFile(await createTempDataFolder(), "Long.docx", bytes);
    const importing = core.importWordFile({ path, origin: "own", folderId: null });
    const closing = importing.then(() =>
      core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true }),
    );
    const result = await importing;
    await closing;
    if (!result.ok) throw new Error("Refused.");
    const client = await connectToMind(core, result.mind.id);
    await expect.poll(() => wordImportProgressOf(client.doc)).toBeNull();
    expect(citations(client)).toHaveLength(1);
    expect(reported(client)).toMatchObject({ restored: 1, outOfReach: 1 });
    const fields = collectNodes(client, WORD_ATOM_NODE).filter(
      (node) => readWordAtom(node.attrs ?? {}).kind === "field",
    );
    expect(fields).toHaveLength(1);
    // What was put back exports as the file has it.
    const again = part(unzip((await exportDocx(core, result.mind.id)).data), DOCUMENT);
    expect(again.match(/NOTEREF/g)).toHaveLength(1);
    await core.close();
  });

  // protects=an import a quit cut short, whose Folder keeps its work inside by the time it goes on, counts what the Note holds: the Citation written before as back, the one after as out of reach (#4949); fails_when=the import line says the first one didn't come back though it stands in the Note, or counts it twice
  test("an import that goes on after its Folder began to keep its work inside counts what the Note holds", async () => {
    const { core, dataDir, ledger, vault, exported } = await setupWithWall();
    await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: false });
    const filler = Array.from({ length: 250 }, (_, index) => paragraph(text(`Line ${index}.`)));
    const bytes = await exported([
      paragraph(text("The ledger opens."), citationNode(ledger, LEDGER)),
      ...filler,
      paragraph(text("The ledger closes."), citationNode(ledger, LEDGER)),
    ]);
    const path = await writeSourceFile(await createTempDataFolder(), "Long.docx", bytes);
    const result = await core.importWordFile({ path, origin: "own", folderId: null });
    if (!result.ok) throw new Error("Refused.");
    const walled = core.updateLibraryGroup(vault.id, {
      name: "Vault",
      description: "",
      keepInside: true,
    });
    const stopped = await connectToMind(core, result.mind.id);
    expect(wordImportProgressOf(stopped.doc)).toMatchObject({ done: 200 });
    await walled;
    await core.close();

    const next = startCore(dataDir);
    const client = await connectToMind(next, result.mind.id);
    await expect.poll(() => wordImportProgressOf(client.doc)).toBeNull();
    expect(citations(client)).toHaveLength(1);
    expect(reported(client)).toMatchObject({ restored: 1, outOfReach: 1 });
    const fields = collectNodes(client, WORD_ATOM_NODE).filter(
      (node) => readWordAtom(node.attrs ?? {}).kind === "field",
    );
    expect(fields).toHaveLength(1);
    expect(wordReportOf(client.doc)?.kept).toMatchObject({ field: 1 });
    await next.close();
  });
});

test("a contradicted Citation says so again once its Document has a newer version, or none (#4949)", async () => {
  const { core, sourcesDir, paths, ledger, contradicted, saved, reopened } = await setup();
  const { bytes } = await saved([paragraph(text("The ledger is short."), contradicted)]);
  await writeSourceFile(sourcesDir, "Ledger.txt", "The ledger was lost at sea.");
  await core.addDocuments(paths.slice(0, 1));
  await waitForDocuments(core, (live) => {
    const updated = live.find((each) => each.id === ledger.id);
    expect(updated?.status).toBe("ready");
    expect(updated?.contentHash).not.toBe(ledger.contentHash);
  });
  const changed = await reopened(bytes);
  expect(judgement(citations(changed.client)[0])).toMatchObject({
    check: "contradicted",
    verdict: VERDICT,
  });
  expect(citations(changed.client)[0]?.contentHash).toBe(ledger.contentHash);
  await core.deleteDocument(ledger.id);
  const deleted = await reopened(bytes);
  expect(judgement(citations(deleted.client)[0])).toMatchObject({
    check: "contradicted",
    verdict: VERDICT,
  });
  await core.close();
});

test("a file saved before sentences were cut at an initial brings back what was said of them (#5013)", async () => {
  const { core, dataDir, contradicted, saved, reopened } = await setup();
  const { bytes } = await saved([
    paragraph(text("A. Smith and B. Jones own 40% each."), contradicted),
  ]);
  const pieces = ["Jones own 40% each."].map((words) =>
    createHash("sha256").update(words).digest("hex").slice(0, 32),
  );
  const rows = queryDatabase<{ id: string }>(
    dataDir,
    "UPDATE word_export_citations SET sentences_json = ? RETURNING id",
    [JSON.stringify(pieces)],
  );
  expect(rows).toHaveLength(1);
  const { client } = await reopened(bytes);
  expect(judgement(citations(client)[0])).toMatchObject({
    check: "contradicted",
    verdict: VERDICT,
  });
  await core.close();
});
