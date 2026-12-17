/**
 * A PDF with unread scanned pages or unread form fields (while still having Passages):
 * search, phrase search, read_passages, the check, and Answers name those unread pages/forms in
 * the same bounded one-line `notRead` summary used for workbooks, and drop the line once re-read
 * cleanly (#3995).
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { withPassageNotes } from "../../src/core/answers/prompt";
import {
  notReadLineOfDocument,
  notReadLineOfPages,
  partialUnreadNote,
} from "../../src/core/documents/notRead";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectModernAgent, startAgentsCore } from "../helpers/agents";
import { answerEnded, askAndFinish, setUpWithDocuments } from "../helpers/citations";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing } from "../helpers/documents";
import { question, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const SCAN_IMAGE = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("notReadLineOfPages and partialUnreadNote (#3995)", () => {
  test("formats single pages, consecutive ranges, bounded long page lists, and form fields cleanly", () => {
    expect(notReadLineOfPages([2])).toBe(
      "Page 2 not read: scanned page the text reader couldn't read.",
    );
    expect(notReadLineOfPages([4, 5, 6])).toBe(
      "Pages 4 to 6 not read: scanned pages the text reader couldn't read.",
    );
    expect(notReadLineOfPages([2, 4, 5, 6])).toBe(
      "Pages 2, 4 to 6 not read: scanned pages the text reader couldn't read.",
    );
    // Bounded to one short line even with 200 discontiguous unread pages.
    const twoHundred = notReadLineOfPages(Array.from({ length: 200 }, (_, i) => (i + 1) * 2));
    expect(twoHundred).not.toContain("\n");
    expect(twoHundred).toBe(
      "Pages 2, 4, 6, and 197 more not read: scanned pages the text reader couldn't read.",
    );
    expect(twoHundred.length).toBeLessThan(120);

    // Unread form fields with and without unread scanned pages (including >3 page ranges without double "and").
    expect(notReadLineOfPages([], true)).toBe(
      "Some form fields not read: PDF form fields couldn't be read.",
    );
    expect(notReadLineOfPages([4, 5, 6], true)).toBe(
      "Pages 4 to 6 and some form fields not read: scanned pages and PDF form fields couldn't be read.",
    );
    expect(notReadLineOfPages([1, 3, 5, 7], true)).toBe(
      "Pages 1, 3, 5, 1 more page, and some form fields not read: scanned pages and PDF form fields couldn't be read.",
    );
    expect(notReadLineOfPages([1, 3, 5, 7, 9], true)).toBe(
      "Pages 1, 3, 5, 2 more pages, and some form fields not read: scanned pages and PDF form fields couldn't be read.",
    );

    // Document with no unread pages adds nothing; missing file adds nothing; 0-Passage PDF adds nothing.
    expect(
      notReadLineOfDocument({
        fileStatus: "available",
        unreadParts: null,
        unreadPartsUnknown: false,
        kind: "pdf",
        status: "ready",
        failure: null,
      }),
    ).toBeNull();
    expect(
      notReadLineOfDocument(
        {
          fileStatus: "available",
          unreadParts: null,
          unreadPartsUnknown: false,
          kind: "pdf",
          status: "failed",
          failure: { reason: "pages-unread", message: "", pages: [2] },
        },
        { hasPassages: false },
      ),
    ).toBeNull();
    expect(
      notReadLineOfDocument({
        fileStatus: "missing",
        unreadParts: null,
        unreadPartsUnknown: false,
        kind: "pdf",
        status: "failed",
        failure: { reason: "pages-unread", message: "", pages: [2] },
      }),
    ).toBeNull();

    // partialUnreadNote emits Read in part only for PDFs marked partial (those with Passages),
    // skipping 0-Passage whole-scan and 0-Passage forms-unread PDFs.
    expect(
      partialUnreadNote([
        {
          id: "1",
          name: "Report.pdf",
          reason: "pages",
          extension: null,
          documentId: "1",
          pages: [4, 5, 6],
          partial: true,
        },
      ]),
    ).toBe(
      'Read in part: "Report.pdf" (Pages 4 to 6 not read: scanned pages the text reader couldn\'t read).',
    );
    expect(
      partialUnreadNote([
        {
          id: "2",
          name: "AllFailed.pdf",
          reason: "pages",
          extension: null,
          documentId: "2",
          pages: [],
          forms: true,
        },
      ]),
    ).toBe("");
    const partialFormNotes = withPassageNotes("Page 1 passage", [
      {
        id: "3",
        name: "Form.pdf",
        reason: "pages",
        extension: null,
        documentId: "3",
        pages: [],
        forms: true,
        partial: true,
      },
    ]);
    expect(partialFormNotes).toContain(
      'Read in part: "Form.pdf" (Some form fields not read: PDF form fields couldn\'t be read).',
    );
    expect(partialFormNotes).toContain("[?] is IncarnaMind's unreadable-field status");
    expect(partialFormNotes).not.toContain(
      "IncarnaMind couldn't read the text of some Documents in the search",
    );
    const wholeFormNotes = withPassageNotes("Other passage", [
      {
        id: "4",
        name: "ScannedForm.pdf",
        reason: "pages",
        extension: null,
        documentId: "4",
        pages: [],
        forms: true,
      },
    ]);
    expect(wholeFormNotes).toContain('"ScannedForm.pdf" (some page content couldn\'t be read)');
    expect(wholeFormNotes).toContain("[?] is IncarnaMind's unreadable-field status");
    expect(wholeFormNotes).not.toContain("Read in part:");
  });
});

describe("PDF unread pages and form fields across Tools, check, and Answers (#3995)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a PDF whose middle page is an unreadable scan (or whose form fields couldn't be read) while keeping Passages from other pages carries the one-line notRead summary in MCP search, phrase search, read_passages, and check_mind_yourself, never duplicates a 0-Passage PDF into notRead, adds nothing for a fully read PDF, and drops the line once re-read cleanly (#3995); fails_when=unreadPartial ignores pages-unread/forms-unread PDFs, includes 0-Passage PDFs in notRead, or leaves stale notRead after retryDocument succeeds.
  test("Tools carry notRead for a PDF with an unread middle scan or unread forms, skip fully read and 0-Passage PDFs, and clear notRead once re-read cleanly", async () => {
    const scanScript: { pages: Record<string, { lines?: string[]; fail?: string }> } = {
      pages: {
        "2": { fail: "The text reader could not read page 2." },
      },
    };
    const recognizer = createFakeTextRecognizer({ script: scanScript });

    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "ok" })),
      { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    );
    const sources = await createTempDataFolder();

    const partialPdfPath = join(sources, "HarbourReport.pdf");
    await writeFile(
      partialPdfPath,
      buildPdf([
        { lines: ["Page 1: harbour operations overview for the north basin."] },
        { scan: SCAN_IMAGE },
        { lines: ["Page 3: closing summary of berth capacity."] },
      ]),
    );
    const cleanPdfPath = join(sources, "CleanGuide.pdf");
    await writeFile(
      cleanPdfPath,
      buildPdf([{ lines: ["Clean guide: every page is plain selectable text."] }]),
    );
    const formPdfPath = join(sources, "InspectionForm.pdf");
    await writeFile(
      formPdfPath,
      buildPdf([{ lines: ["Inspection form: batch identifier BIRCH-42."] }], {
        xfa: '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread-xfa</record></xfa:data></xfa:datasets></xdp:xdp>',
      }),
    );
    const allBlankScanPath = join(sources, "UnreadableScan.pdf");
    await writeFile(allBlankScanPath, buildPdf([{ image: true }]));

    const [partialDoc, cleanDoc, formDoc, allBlankDoc] = await addAndProcess(core, [
      partialPdfPath,
      cleanPdfPath,
      formPdfPath,
      allBlankScanPath,
    ]);
    if (!partialDoc || !cleanDoc || !formDoc || !allBlankDoc) {
      throw new Error("Expected all test PDFs to process");
    }

    const partialFolder = await core.createLibraryGroup({ name: "Partial", description: "" });
    const cleanFolder = await core.createLibraryGroup({ name: "Clean", description: "" });
    const formFolder = await core.createLibraryGroup({ name: "Forms", description: "" });
    await core.assignDocumentGroup(partialDoc.id, partialFolder.id);
    await core.assignDocumentGroup(allBlankDoc.id, partialFolder.id);
    await core.assignDocumentGroup(cleanDoc.id, cleanFolder.id);
    await core.assignDocumentGroup(formDoc.id, formFolder.id);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [partialFolder.id, cleanFolder.id, formFolder.id],
      propose: true,
    });
    const agent = await connectModernAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> =>
      structured<T>(await agent.callTool({ name, arguments: args }));

    // 1. Search on partialFolder carries notRead for HarbourReport (page 2) and never puts 0-Passage UnreadableScan in notRead.
    const searched = await call<{ notRead?: string; unread?: string }>("search", {
      query: "harbour tariff 88 euros",
      folderIds: [partialFolder.id],
    });
    expect(searched.notRead).toBe(
      'Read in part: "HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );
    expect(searched.notRead).not.toContain("UnreadableScan");
    expect(searched.unread).toContain("UnreadableScan");

    // 2. Phrase search on partialFolder carries the same notRead line.
    const phrased = await call<{ notRead?: string }>("search", {
      phrases: ["harbour tariff 88 euros"],
      folderIds: [partialFolder.id],
    });
    expect(phrased.notRead).toBe(
      'Read in part: "HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );

    // 3. read_passages (folder parts AND single-Document read) carry notRead for HarbourReport.
    const readFolder = await call<{ notRead?: string }>("read_passages", {
      folderId: partialFolder.id,
    });
    expect(readFolder.notRead).toBe(
      'Read in part: "HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );
    const readSingle = await call<{ notRead?: string }>("read_passages", {
      documentId: partialDoc.id,
    });
    expect(readSingle.notRead).toBe("Page 2 not read: scanned page the text reader couldn't read.");

    // 4. check_mind_yourself on a Note in partialFolder carries notRead.
    const created = await call<{ mindId: string }>("create_mind", {
      title: "Tariff check",
      folderId: partialFolder.id,
      markdown: "Harbour tariff is 88 euros per berth.",
    });
    const checkTask = await call<{ notRead?: string }>("check_mind_yourself", {
      mindId: created.mindId,
    });
    expect(checkTask.notRead).toBe(
      'Read in part: "HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );

    // 5. Forms-unread PDF with Passages carries its notRead line.
    const formSearch = await call<{ notRead?: string }>("search", {
      query: "BIRCH-42",
      folderIds: [formFolder.id],
    });
    expect(formSearch.notRead).toBe(
      'Read in part: "InspectionForm" (Some form fields not read: PDF form fields couldn\'t be read).',
    );

    // 6. Fully read PDF adds nothing.
    const cleanSearch = await call<{ notRead?: string }>("search", {
      query: "selectable text",
      folderIds: [cleanFolder.id],
    });
    expect(cleanSearch.notRead).toBeUndefined();
    const cleanRead = await call<{ notRead?: string }>("read_passages", {
      documentId: cleanDoc.id,
    });
    expect(cleanRead.notRead).toBeUndefined();

    // 7. Once page 2 is read cleanly (text reader succeeds and file is re-read), the line is gone everywhere.
    scanScript.pages["2"] = {
      lines: ["Scanned page 2: harbour tariff is 88 euros per berth."],
    };
    await core.retryDocument(partialDoc.id);
    await waitForProcessing(core, [partialDoc.id]);

    const afterSearch = await call<{ notRead?: string }>("search", {
      query: "harbour tariff 88 euros",
      folderIds: [partialFolder.id],
    });
    expect(afterSearch.notRead).toBeUndefined();
    const afterPhrase = await call<{ notRead?: string }>("search", {
      phrases: ["harbour tariff 88 euros"],
      folderIds: [partialFolder.id],
    });
    expect(afterPhrase.notRead).toBeUndefined();
    const afterRead = await call<{ notRead?: string }>("read_passages", {
      documentId: partialDoc.id,
    });
    expect(afterRead.notRead).toBeUndefined();

    await agent.close();
  }, 60_000);

  // protects=checking a Note that cites a PDF with an unread page puts the notRead line in the check's opening prompt, a check's own search that reaches such a PDF gets the line once, and a fully read PDF adds nothing (#3995); fails_when=the check prompt or search result omits the PDF's unread pages or adds noise for fully read PDFs.
  test("built-in check passes the PDF unread-page line for a cited PDF and once on search, and adds nothing for a fully read PDF", async () => {
    const recognizer = createFakeTextRecognizer({
      script: {
        pages: {
          2: { fail: "Page 2 scan unreadable." },
        },
      },
    });
    const seenOpeningPrompts: string[] = [];
    const seenSearchResults: string[] = [];
    const model = scriptedModel((call: ModelCall) => {
      if (call.fresh) {
        seenOpeningPrompts.push(call.prompt);
        for (const r of call.results) {
          if (r.tool === "search_documents") seenSearchResults.push(r.text);
        }
        return { calls: [{ tool: "search_documents", input: { query: "harbour overview" } }] };
      }
      if (call.step === 1) {
        seenSearchResults.push(call.results.at(-1)?.text ?? "");
        return { calls: [{ tool: "search_documents", input: { query: "berth capacity" } }] };
      }
      seenSearchResults.push(call.results.at(-1)?.text ?? "");
      return {
        text: [
          "Verdict: unsupported",
          "Unsupported reason: Page 2 of HarbourReport was not read.",
          "Explanation: Page 2 could not be read.",
        ].join("\n"),
      };
    });

    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
      textRecognizer: recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    try {
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "test-key",
        modelId: "claude-haiku-5-5",
      });
      const sources = await createTempDataFolder();
      const partialPath = join(sources, "HarbourReport.pdf");
      await writeFile(
        partialPath,
        buildPdf([
          { lines: ["Page 1: harbour overview for the north basin."] },
          { scan: SCAN_IMAGE },
          { lines: ["Page 3: closing berth capacity summary."] },
        ]),
      );
      const cleanPath = join(sources, "CleanReport.pdf");
      await writeFile(
        cleanPath,
        buildPdf([{ lines: ["Page 1: harbour overview with complete berth capacity."] }]),
      );
      const [partialDoc, cleanDoc] = await addAndProcess(core, [partialPath, cleanPath]);
      if (!partialDoc || !cleanDoc) throw new Error("Expected PDFs to process");

      // 1. Check citing partialDoc: opening prompt carries Read in part for Page 2, and search doesn't duplicate it.
      await core.checkClaim({
        claim: "Harbour tariff is 88 euros per berth.",
        cited: [
          {
            documentId: partialDoc.id,
            documentName: partialDoc.name,
            quote: "Page 1: harbour overview for the north basin.",
          },
        ],
        scope: { documentIds: [partialDoc.id], folderIds: [], tagIds: [] },
      });
      expect(seenOpeningPrompts[0]).toContain(
        'Read in part: "HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read).',
      );
      expect(seenSearchResults.join("\n")).not.toContain("Read in part:");

      // 2. Uncited check whose search reaches partialDoc: opening prompt has none, first search carries Read in part once, second search does not repeat it.
      seenOpeningPrompts.length = 0;
      seenSearchResults.length = 0;
      await core.checkClaim({
        claim: "Harbour tariff is 88 euros per berth.",
        scope: { documentIds: [partialDoc.id], folderIds: [], tagIds: [] },
      });
      expect(seenOpeningPrompts[0]).not.toContain("Read in part:");
      const partialSearchHits = seenSearchResults.filter((text) => text.includes("Read in part:"));
      expect(partialSearchHits).toHaveLength(1);
      expect(partialSearchHits[0]).toContain("Page 2 not read");

      // 3. Check on cleanDoc: nothing added to opening prompt or search results.
      seenOpeningPrompts.length = 0;
      seenSearchResults.length = 0;
      await core.checkClaim({
        claim: "Harbour tariff is 88 euros per berth.",
        cited: [
          {
            documentId: cleanDoc.id,
            documentName: cleanDoc.name,
            quote: "Page 1: harbour overview with complete berth capacity.",
          },
        ],
        scope: { documentIds: [cleanDoc.id], folderIds: [], tagIds: [] },
      });
      expect(seenOpeningPrompts[0]).not.toContain("Read in part:");
      expect(seenSearchResults.join("\n")).not.toContain("Read in part:");
    } finally {
      await core.close();
    }
  }, 60_000);

  // protects=Answers carry the same Read in part line for a PDF with unread pages as for a workbook, and add nothing for a fully read PDF (#3995); fails_when=partialUnreadNote omits PDFs with unread pages or emits Read in part for fully read PDFs.
  test("Answers name a PDF's unread pages in the same partial-read line as a workbook's unread parts", async () => {
    const recognizer = createFakeTextRecognizer({
      script: {
        pages: {
          1: { lines: ["Harbour tariff schedule intro"] },
          2: { fail: "Scan failed on page 2." },
        },
      },
    });
    const seenToolResults: string[] = [];
    const model = scriptedModel((call: ModelCall) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "harbour tariff" } }] };
      }
      seenToolResults.push(...searches.map((result) => result.text));
      return { text: "Page 2 could not be read." };
    });

    const { core, client, mind } = await setUpWithDocuments(
      model,
      [
        {
          name: "Tariff schedule.pdf",
          contents: buildPdf([{ scan: SCAN_IMAGE }, { scan: SCAN_IMAGE }]),
        },
      ],
      { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    );
    await askAndFinish(core, client, mind.id, "What is the harbour tariff?");
    const shown = seenToolResults.join("\n");
    expect(shown).toContain(
      'Read in part: "Tariff schedule.pdf" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );
    expect(shown).not.toContain(
      "IncarnaMind couldn't read the text of some Documents in the search",
    );
  }, 60_000);

  // protects=a 0-Passage forms-unread PDF stays out of Read in part and appears only in unreadDocumentsNote, while a partly read form PDF appears once under Read in part and keeps PDF form guidance (#3995); fails_when=partialUnreadNote lists a 0-Passage forms-unread PDF or drops PDF_UNREAD_FIELD guidance for a partly read form PDF.
  test("Answers keep a 0-Passage forms-unread PDF out of Read in part and keep form guidance for a partly read form PDF", async () => {
    const xfa =
      '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread-xfa</record></xfa:data></xfa:datasets></xdp:xdp>';
    const runWith = async (docs: { name: string; contents: string | Uint8Array }[]) => {
      const seen: string[] = [];
      const model = scriptedModel((call: ModelCall) => {
        const searches = call.results.filter((result) => result.tool === "search_documents");
        if (searches.length === 0) {
          return { calls: [{ tool: "search_documents", input: { query: "inspection batch" } }] };
        }
        seen.push(...searches.map((result) => result.text));
        return { text: "Checked." };
      });
      const { core, client, mind } = await setUpWithDocuments(model, docs);
      await askAndFinish(core, client, mind.id, "What does the inspection form say?");
      return seen.join("\n");
    };

    const zeroPassage = await runWith([
      { name: "Notes.md", contents: "# Inspection notes\n\nInspection batch summary for dock 4." },
      { name: "Scanned form.pdf", contents: buildPdf([{ image: true }], { xfa }) },
    ]);
    expect(zeroPassage).toContain('"Scanned form.pdf" (some page content couldn\'t be read)');
    expect(zeroPassage).toContain("[?] is IncarnaMind's unreadable-field status");
    expect(zeroPassage).not.toContain("Read in part:");

    const partialForm = await runWith([
      {
        name: "Inspection form.pdf",
        contents: buildPdf([{ lines: ["Inspection batch BIRCH-42 for dock 4."] }], { xfa }),
      },
    ]);
    expect(partialForm).toContain(
      'Read in part: "Inspection form.pdf" (Some form fields not read: PDF form fields couldn\'t be read).',
    );
    expect(partialForm).toContain("[?] is IncarnaMind's unreadable-field status");
    expect(partialForm).not.toContain(
      "IncarnaMind couldn't read the text of some Documents in the search",
    );
  }, 60_000);

  // protects=a scoped Answer's Library line names partly read Documents outside the scope in their own bounded read-in-part clause while keeping wholly unread Documents in unreadInLibrary (#3995); fails_when=a partly read PDF outside the Answer's scope vanishes from libraryNote or is listed under "no search finds anything in it".
  test("scoped Answer Library line names an out-of-scope partly read PDF once in its own read-in-part clause alongside a wholly unread scan", async () => {
    const recognizer = createFakeTextRecognizer({
      script: {
        pages: {
          1: { lines: ["Partial report cover page."] },
          2: { fail: "Scan failed on page 2." },
        },
      },
    });
    const xfa =
      '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread-xfa</record></xfa:data></xfa:datasets></xdp:xdp>';
    const seenSystems: string[] = [];
    const model = scriptedModel((call: ModelCall) => {
      if (call.system) seenSystems.push(call.system);
      return { text: "Checked." };
    });

    const { core, client, mind, documents } = await setUpWithDocuments(
      model,
      [
        {
          name: "Partial.pdf",
          contents: buildPdf([{ scan: SCAN_IMAGE }, { scan: SCAN_IMAGE }]),
        },
        {
          name: "Scanned form.pdf",
          contents: buildPdf([{ image: true }], { xfa }),
        },
        {
          name: "Tariff.md",
          contents: "# Tariff\n\nBerth tariff is 50 euros per night.",
        },
      ],
      { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    );
    const tariffDoc = documents.find((d) => d.name === "Tariff");
    if (!tariffDoc) throw new Error("Expected Tariff Document");
    const tariffFolder = await core.createLibraryGroup({ name: "Tariffs", description: "" });
    await core.assignDocumentGroup(tariffDoc.id, tariffFolder.id);

    const asked = question("What Documents are in my Library?", undefined, {
      folderIds: [tariffFolder.id],
    });
    writeMind(client, [asked]);
    await client.settled();
    const result = await core.askQuestion({ mindId: mind.id, questionId: asked.attrs.id });
    if (!result.asked) throw new Error(`Question wasn't asked: ${JSON.stringify(result)}`);
    const ended = await answerEnded(core, result.answerId);
    if (ended.event !== "finished") throw new Error(JSON.stringify(ended.payload));

    const system = seenSystems.join("\n");
    expect(system).toContain(
      'In the Library, read in part: "Partial.pdf" (Page 2 not read: scanned page the text reader couldn\'t read).',
    );
    expect(system.split('"Partial.pdf"').length - 1).toBe(1);
    expect(system).toContain('"Scanned form.pdf" (some page content couldn\'t be read)');
    expect(system).not.toContain('"Partial.pdf" (scanned page 2 wasn\'t read)');
  }, 60_000);

  // protects=citing a partly read PDF by file path succeeds on its readable pages, carries notRead (with text: null) when a quote isn't found, refuses a 0-Passage unreadable PDF, and batched unreadPartial reports exact page ranges for multiple partly read PDFs (#3995); fails_when=citedFiles rejects status==='failed' PDFs with Passages, drops notRead on not-found, or drops unread pages when batching multiple PDFs.
  test("cite by file path works on readable pages of partly read PDFs, reports notRead on not-found, still refuses 0-Passage PDFs, and batches multiple partly read PDFs", async () => {
    const recognizer = createFakeTextRecognizer({
      script: {
        pages: {
          "1": { fail: "Page 1 scan unreadable." },
          "2": { fail: "Page 2 scan unreadable." },
          "3": { fail: "Page 3 scan unreadable." },
        },
      },
    });
    const kept = await createTempDataFolder();
    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "ok" })),
      {
        canvasFiles: createCanvasFiles(join(kept, "Canvases")),
        textRecognizer: recognizer,
        textRecognitionModelSource: NO_MODEL_FILES,
      },
    );
    const sources = await createTempDataFolder();

    const inLibraryPath = join(sources, "HarbourReport.pdf");
    await writeFile(
      inLibraryPath,
      buildPdf([
        { lines: ["Page 1: north basin mooring fee is 42 euros per night."] },
        { scan: SCAN_IMAGE },
        { lines: ["Page 3: closing summary of berth capacity."] },
      ]),
    );
    const secondPartialPath = join(sources, "AnnexReport.pdf");
    await writeFile(
      secondPartialPath,
      buildPdf([
        { lines: ["Page 1: annex berth allocation schedule."] },
        { scan: SCAN_IMAGE },
        { scan: SCAN_IMAGE },
      ]),
    );
    const outsidePartialPath = join(sources, "OutsideBrief.pdf");
    await writeFile(
      outsidePartialPath,
      buildPdf([
        { lines: ["Page 1: outside brief confirms crane surcharge of 19 euros."] },
        { scan: SCAN_IMAGE },
      ]),
    );
    const xfa =
      '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread-xfa</record></xfa:data></xfa:datasets></xdp:xdp>';
    const zeroPassageScanPath = join(sources, "UnreadableScan.pdf");
    await writeFile(zeroPassageScanPath, buildPdf([{ scan: SCAN_IMAGE }]));
    const zeroPassageFormPath = join(sources, "UnreadableForm.pdf");
    await writeFile(zeroPassageFormPath, buildPdf([{ image: true }], { xfa }));

    const [inLibraryDoc, secondDoc, zeroScanDoc, zeroFormDoc] = await addAndProcess(core, [
      inLibraryPath,
      secondPartialPath,
      zeroPassageScanPath,
      zeroPassageFormPath,
    ]);
    if (!inLibraryDoc || !secondDoc || !zeroScanDoc || !zeroFormDoc) {
      throw new Error("Expected PDFs to process");
    }

    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(inLibraryDoc.id, folder.id);
    await core.assignDocumentGroup(secondDoc.id, folder.id);
    await core.assignDocumentGroup(zeroScanDoc.id, folder.id);
    await core.assignDocumentGroup(zeroFormDoc.id, folder.id);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectModernAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> =>
      structured<T>(await agent.callTool({ name, arguments: args }));

    // Batched unreadPartial across multiple partly read PDFs returns exact page ranges for each.
    const multiSearch = await call<{ notRead?: string }>("search", {
      query: "berth",
      folderIds: [folder.id],
    });
    expect(multiSearch.notRead).toContain(
      '"HarbourReport" (Page 2 not read: scanned page the text reader couldn\'t read)',
    );
    expect(multiSearch.notRead).toContain(
      '"AnnexReport" (Pages 2 to 3 not read: scanned pages the text reader couldn\'t read)',
    );

    type Cited = {
      citations: {
        check: string;
        cite: string | null;
        text: string | null;
        notRead?: string;
      }[];
    };

    // (a) Partly read PDF in shared Folder AND outside Library: readable page quote succeeds.
    const foundInLib = await call<Cited>("cite", {
      citations: [{ path: inLibraryPath, quote: "north basin mooring fee is 42 euros per night." }],
    });
    expect(foundInLib.citations[0]?.check).toBe("found");
    expect(foundInLib.citations[0]?.cite).toMatch(/^\[cite:/);
    expect(foundInLib.citations[0]?.notRead).toBeUndefined();

    const foundOutside = await call<Cited>("cite", {
      citations: [{ path: outsidePartialPath, quote: "crane surcharge of 19 euros." }],
    });
    expect(foundOutside.citations[0]?.check).toBe("found");
    expect(foundOutside.citations[0]?.cite).toMatch(/^\[cite:/);
    expect(foundOutside.citations[0]?.notRead).toBeUndefined();

    // (b) Quote not on readable pages returns check: "not-found", text: null, and notRead naming page 2.
    const missedInLib = await call<Cited>("cite", {
      citations: [{ path: inLibraryPath, quote: "quote from scanned page two" }],
    });
    expect(missedInLib.citations[0]).toMatchObject({
      check: "not-found",
      cite: null,
      text: null,
      notRead: "Page 2 not read: scanned page the text reader couldn't read.",
    });

    // Cited by its path, it was added then: its scanned page is read after its text (#3289).
    const outside = (await core.listDocuments()).find((each) => each.name === "OutsideBrief");
    await waitForProcessing(core, [outside?.id ?? ""]);
    const missedOutside = await call<Cited>("cite", {
      citations: [{ path: outsidePartialPath, quote: "quote from scanned page two" }],
    });
    expect(missedOutside.citations[0]).toMatchObject({
      check: "not-found",
      cite: null,
      text: null,
      notRead: "Page 2 not read: scanned page the text reader couldn't read.",
    });

    // (c) 0-Passage failed PDFs (both pages-unread and forms-unread) are still refused.
    const refusedZeroScan = (await agent.callTool({
      name: "cite",
      arguments: { citations: [{ path: zeroPassageScanPath, quote: "anything" }] },
    })) as { isError?: boolean };
    expect(refusedZeroScan.isError).toBe(true);

    const refusedZeroForm = (await agent.callTool({
      name: "cite",
      arguments: { citations: [{ path: zeroPassageFormPath, quote: "anything" }] },
    })) as { isError?: boolean };
    expect(refusedZeroForm.isError).toBe(true);

    await agent.close();
  }, 60_000);

  // protects=a quote cited by a PDF's path while its scanned page is still read, and not found on its text, tells the AI that page isn't read yet (#3289); fails_when=the AI hears nothing about the page and takes the quote as not in the file; no_claim=the line once the page fails, tested above.
  test("cite by file path says a scanned page is still being read", async () => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    onTestFinished(() => open());
    const fake = createFakeTextRecognizer({
      script: { pages: { 2: { lines: ["Page 2: the quay closes at dusk."] } } },
    });
    const kept = await createTempDataFolder();
    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "ok" })),
      {
        canvasFiles: createCanvasFiles(join(kept, "Canvases")),
        textRecognizer: {
          load: (files) => fake.load(files),
          read: async (picture, page) => {
            await opened;
            return fake.read(picture, page);
          },
          readFile: (file, page) => fake.readFile(file, page),
          close: () => fake.close(),
        },
        textRecognitionModelSource: NO_MODEL_FILES,
      },
    );
    const sources = await createTempDataFolder();
    const path = join(sources, "QuayNotes.pdf");
    await writeFile(
      path,
      buildPdf([{ lines: ["Page 1: the quay opens at dawn."] }, { scan: SCAN_IMAGE }]),
    );
    await core.setAgentsEnabled(true);
    const folder = await core.createLibraryGroup({ name: "Quay", description: "" });
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
    });
    const agent = await connectModernAgent(launch);
    const cite = async (quote: string) =>
      structured<{ citations: { check: string; notRead?: string }[] }>(
        await agent.callTool({ name: "cite", arguments: { citations: [{ path, quote }] } }),
      ).citations[0];

    expect(await cite("the quay opens at dawn.")).toMatchObject({ check: "found" });
    expect(await cite("the quay closes at dusk.")).toMatchObject({
      check: "not-found",
      notRead: "Page 2 not read yet: its picture is still being read.",
    });
  });
});
