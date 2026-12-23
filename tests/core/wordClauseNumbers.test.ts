/**
 * A Word file is read with the numbers Word draws before its paragraphs (#5023), and a Library read
 * without them keeps what stood on its words: Citations, highlights and check results.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type CheckItem, type Core, DATABASE_FILE, type Document } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { withoutListNumbers } from "../../src/shared/listNumbers";
import { countsOf } from "../helpers/checkedFiles";
import { checkingModel, type Plan } from "../helpers/checks";
import { checkedResult } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";
import { clause, numberedWord } from "../helpers/numberedWord";
import { paragraph, table, textBox, tracked } from "../helpers/word";

/** The version whose Word files were read without the numbers. */
const BEFORE = 38;

/** Takes a data folder's Documents back to the text `BEFORE` read, still marked as read by this build. */
function withoutNumbers(dataDir: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.transaction(() => {
    for (const { id, text } of db.all<{ id: string; text: string }>(
      "SELECT id, text FROM passages",
    ))
      db.run("UPDATE passages SET text = ? WHERE id = ?", [withoutListNumbers(text), id]);
    const pages = db.all<{ id: string; text: string; label: string; anchors: string | null }>(
      "SELECT id, text, label, anchors FROM document_pages",
    );
    for (const { id, text, label, anchors } of pages) {
      const at = (offset: number) => withoutListNumbers(text.slice(0, offset)).length;
      const moved = (JSON.parse(anchors ?? "[]") as { start: number; end: number }[]).map(
        (anchor) => ({ ...anchor, start: at(anchor.start), end: at(anchor.end) }),
      );
      db.run("UPDATE document_pages SET text = ?, label = ?, anchors = ? WHERE id = ?", [
        withoutListNumbers(text),
        label.replace(/"[^"]*\u205f/gu, '"'),
        JSON.stringify(moved),
        id,
      ]);
    }
  });
  db.close();
}

/** Marks a data folder's Documents as read by the build before, as an update finds them. */
function readBefore(dataDir: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run("UPDATE documents SET processing_version = ?", [BEFORE]);
  db.run("UPDATE text_fingerprints SET read_digest = NULL");
  db.close();
}

const pagesOf = (dataDir: string, id: string) =>
  queryDatabase<{ text: string }>(
    dataDir,
    "SELECT text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL ORDER BY page",
    [id],
  ).map((row) => row.text.replaceAll("\u205f", " "));

async function read(body: readonly string[]) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const [document] = await addAndProcess(core, [
    await writeSourceFile(await createSourceFolder(), "Contract.docx", numberedWord(body)),
  ]);
  if (!document) throw new Error("The file wasn't added.");
  return { core, document, pages: pagesOf(dataDir, document.id) };
}

describe("a Word file's text", () => {
  test("holds the numbers Word draws before clauses, in English and Chinese, and no bullet", async () => {
    const { pages } = await read([
      clause("Payment", 1, 0, "Heading1"),
      clause("The Customer shall pay each invoice within 30 days.", 1, 1),
      clause("Interest runs from the due date.", 1, 2),
      paragraph("No number is drawn here."),
      clause("A bullet.", 3),
      clause("The Supplier may charge interest at 4% a year.", 1, 1),
      clause("付款方式", 2, 0, "Heading1"),
      clause("甲方应在验收后30日内支付合同总价的60%。", 2, 1),
      clause("违约责任", 2, 0, "Heading1"),
    ]);
    expect(pages).toEqual([
      [
        "1. Payment",
        "1.1 The Customer shall pay each invoice within 30 days.",
        "(a) Interest runs from the due date.",
        "No number is drawn here.",
        "A bullet.",
        "1.2 The Supplier may charge interest at 4% a year.",
      ].join("\n"),
      "第一条 付款方式\n（一） 甲方应在验收后30日内支付合同总价的60%。",
      "第二条 违约责任",
    ]);
  });

  test("leaves out a number that a tracked deletion or a text box might move", async () => {
    const deleted = clause(tracked("del", 1, "Dana", "A clause struck out."), 1).replace(
      "</w:pPr>",
      '<w:rPr><w:del w:id="2" w:author="Dana" w:date="2026-12-01T00:00:00Z"/></w:rPr></w:pPr>',
    );
    const { pages } = await read([
      clause("Definitions.", 1),
      deleted,
      clause("Payment.", 1),
      clause("付款方式。", 2),
      paragraph(textBox(["A note at the side."])),
      clause("违约责任。", 2),
      table([
        ["Item", "Fee"],
        ["Hosting", "£400"],
      ]),
    ]);
    const text = pages.join("\n");
    expect(text).toContain("1. Definitions.");
    expect(text).toMatch(/^Payment\.$/mu);
    expect(text).toContain("第一条 付款方式。");
    expect(text).toContain("第二条 违约责任。");
  });

  test("names its clause where a Citation says where it is, by number or by name", async () => {
    const { core, document } = await read([
      clause("Payment", 1, 0, "Heading1"),
      clause("The Customer shall pay each invoice within 30 days.", 1, 1),
    ]);
    const cited = await core.citeSelection({
      documentId: document.id,
      parts: [{ unit: null, text: "The Customer shall pay each invoice within 30 days." }],
    });
    expect(cited).toMatchObject({
      check: "found",
      location: { kind: "section", heading: "1. Payment" },
    });
  });
});

interface Case {
  language: "en" | "zh-CN";
  contract: string[];
  inside: string;
  across: [string, string];
  quoteBefore: string;
  quoteWithNumber: string;
  numberedWords: string;
  wrongNumber: string;
  claim: string;
  plan: Plan;
}

const CASES: Case[] = [
  {
    language: "en",
    contract: [
      clause("Payment", 1, 0, "Heading1"),
      clause("The Customer shall pay each invoice within 30 days.", 1, 1),
      clause("The Supplier may charge interest at 4% a year.", 1, 1),
      clause("Term", 1, 0, "Heading1"),
      clause("This agreement runs for three years.", 1, 1),
    ],
    inside: "charge interest at 4% a year",
    across: ["each invoice within 30 days.", "The Supplier may charge interest"],
    quoteBefore: "The Supplier may charge interest at 4% a year.",
    quoteWithNumber: "1.2 The Supplier may charge interest at 4% a year.",
    numberedWords: "1.2\u205fThe Supplier may charge interest at 4% a year.",
    wrongNumber: "1.3 The Supplier may charge interest at 4% a year.",
    claim: "Late invoices bear interest at 4% a year.",
    plan: {
      verdict: "supported",
      quote: "The Supplier may charge interest at 4% a year.",
      says: "The contract sets interest at 4% a year.",
    },
  },
  {
    language: "zh-CN",
    contract: [
      clause("付款方式", 2, 0, "Heading1"),
      clause("甲方应在验收后30日内支付合同总价的60%。", 2, 1),
      clause("逾期付款的，按年利率4%计收利息。", 2, 1),
      clause("合同期限", 2, 0, "Heading1"),
      clause("本合同有效期为三年。", 2, 1),
    ],
    inside: "按年利率4%计收利息",
    across: ["支付合同总价的60%。", "逾期付款的"],
    quoteBefore: "逾期付款的，按年利率4%计收利息。",
    quoteWithNumber: "（二）逾期付款的，按年利率4%计收利息。",
    numberedWords: "（二）\u205f逾期付款的，按年利率4%计收利息。",
    wrongNumber: "（三）逾期付款的，按年利率4%计收利息。",
    claim: "逾期付款按年利率4%计收利息。",
    plan: {
      verdict: "supported",
      quote: "逾期付款的，按年利率4%计收利息。",
      says: "合同约定逾期利息为年利率4%。",
    },
  },
];

const recheck = async (core: Core, document: Document, quote: string) =>
  checkedResult(
    await core.recheckCitation({
      mindId: null,
      documentId: document.id,
      quote,
      pageFrom: 1,
      pageTo: 1,
    }),
  );

describe.each(CASES)("a Library read before the numbers were ($language)", (each) => {
  test("keeps its Citations, highlights and check results once read again", {
    timeout: 60_000,
  }, async () => {
    const dataDir = await createTempDataFolder();
    const calls: ModelCall[] = [];
    const start = () =>
      startCore(dataDir, {
        createChatModel: scriptedModels(checkingModel({ [each.claim]: each.plan }, calls))
          .createChatModel,
      });
    const first = start();
    await first.updateSettings({ user: { language: each.language } });
    await first.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createSourceFolder();
    const [contract, report] = await addAndProcess(first, [
      await writeSourceFile(sources, "Contract.docx", numberedWord(each.contract)),
      await writeSourceFile(sources, "Report.docx", numberedWord([clause(each.claim, 1)])),
    ]);
    if (!contract || !report) throw new Error("Both files must be added.");
    first.close();
    withoutNumbers(dataDir);
    const old = start();
    const oldPages = pagesOf(dataDir, contract.id);
    const inside = await old.createAnnotation({
      documentId: contract.id,
      parts: [{ unit: null, text: each.inside }],
      colour: "yellow",
    });
    const across = await old.createAnnotation({
      documentId: contract.id,
      parts: [{ unit: null, text: each.across.join("\n") }],
      colour: "pink",
    });
    const cited = await recheck(old, contract, each.quoteBefore);
    const { start: pressed } = await checkFile(old, report.id);
    expect(appResult(pressed)).toMatchObject({ kind: "checked" });
    const mind = await old.createMind({ title: "Interest" });
    const client = await connectToMind(old, mind.id);
    writeMind(client, [note(each.claim)]);
    await client.settled();
    await old.checkMind({ requestId: "note", mindId: mind.id, mode: "changed" });
    await client.settled();
    const noteBefore = claimSpans(readMind(client), null).map((span) => span.check);
    expect(noteBefore).toMatchObject([{ state: "supported" }]);
    const items = [
      { kind: "file", documentId: report.id },
      { kind: "note", mindId: mind.id },
    ] as const satisfies CheckItem[];
    const rows = await old.checkStates(items);
    expect(rows).toMatchObject([{ kind: "checked" }, { kind: "checked" }]);
    const checkedFile = await connectToFileCheck(old, report.id);
    const countsBefore = await countsOf(old, checkedFile, checkedFile.targetId, "");
    old.close();
    readBefore(dataDir);
    const asked = calls.length;

    const core = start();
    await waitForProcessing(core, [contract.id, report.id]);
    const pages = pagesOf(dataDir, contract.id);
    expect(pages).toHaveLength(oldPages.length);
    expect(pages[0]).toContain(each.numberedWords.replace("\u205f", " "));
    expect(oldPages[0]).not.toContain(each.numberedWords.replace("\u205f", " "));

    expect(await core.listAnnotations(contract.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: inside.id,
          check: "found",
          missing: false,
          quote: inside.quote,
        }),
        expect.objectContaining({
          id: across.id,
          check: "found",
          missing: false,
          quote: across.quote,
        }),
      ]),
    );
    for (const quote of [each.quoteBefore, each.quoteWithNumber, across.quote, inside.quote]) {
      expect(await recheck(core, contract, quote)).toMatchObject({
        check: "found",
        pageFrom: cited.pageFrom,
        pageTo: cited.pageTo,
      });
    }
    expect(await recheck(core, contract, each.wrongNumber)).toMatchObject({ check: "not-found" });

    const documents = await core.listDocuments();
    for (const before of [contract, report]) {
      expect(documents.find(({ id }) => id === before.id)).toMatchObject({
        contentHash: before.contentHash,
        status: "ready",
      });
    }
    expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({ kind: "unchanged" });
    const reopened = await connectToMind(core, mind.id);
    expect(claimSpans(readMind(reopened), null).map((span) => span.check)).toEqual(noteBefore);
    const file = await connectToFileCheck(core, report.id);
    expect(claimSpans(readMind(file), null)).toMatchObject([
      { sentence: { text: each.claim }, check: { state: "supported" } },
    ]);
    expect(await core.checkStates(items)).toEqual(rows);
    expect(await countsOf(core, file, file.targetId, "")).toEqual(countsBefore);
    expect(await core.documentsAddedSinceChecks(mind.id)).toEqual([]);
    expect(await core.documentsAddedSinceChecks(file.targetId)).toEqual([]);
    expect(calls.length).toBe(asked);
    core.close();
  });
});
