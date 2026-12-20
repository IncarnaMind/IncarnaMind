/**
 * Outside-agent Citations with version fingerprints, Units, and structured Citation checking (#406):
 * end-to-end through the real agent shim and real core with a temporary data folder and scripted model.
 */
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { keywordText } from "../../src/core/documents/keywords";
import { OWN_INDEX_CURRENT_SINCE, PROCESSING_VERSION } from "../../src/core/documents/processing";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, sha256, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { paragraph, wordFile } from "../helpers/word";

const PDF_QUOTE = "Spring tides happen twice a month, at new moon and full moon.";
const PDF_ALT_QUOTE = "Their tidal range is the largest of the lunar cycle.";
const WORD_QUOTE = "Harbour pilots check the bar depth before every winter sailing.";
const LEGACY_TEXT = "Old tide log stored whole before Units existed in the library.";
const SECRET_QUOTE = "Confidential harbour budget reserves 4.2 million for channel dredging.";

interface UnitsOut {
  from: number;
  to: number;
}

interface SearchPassageOut {
  passageId: string;
  documentId: string;
  document: string;
  location: string | null;
  fingerprint?: string | null;
  units?: UnitsOut | null;
  text: string;
}

interface CiteEntryOut {
  passageId: string | null;
  quote: string;
  check: "found" | "not-found" | "cant-check";
  cite: string | null;
  document: string | null;
  location: string | null;
  fingerprint?: string | null;
  units?: UnitsOut | null;
  text: string | null;
}

interface CheckedCitationOut {
  cite: string;
  check: "found" | "not-found" | "cant-check" | "unknown";
  document: string | null;
  location: string | null;
  quote: string | null;
  changed: boolean;
  quoteEdited?: boolean;
  fingerprint?: string | null;
  units?: UnitsOut | null;
  passageId?: string | null;
  text?: string;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as {
    isError?: boolean;
    structuredContent?: unknown;
  };
  expect(isError ?? false).toBe(false);
  return structuredContent as T;
};

const refusal = (result: unknown): string => {
  const { isError } = result as { isError?: boolean };
  expect(isError).toBe(true);
  return resultText(result);
};

/**
 * Seeds a pre-Units text Document (migration < 22 shape: `passages.page_from/page_to = NULL`,
 * `document_pages.kind = 'text'`) in `dataDir` before `startCore` runs, keeping `processing_version`
 * current so startup doesn't reprocess it into `lines` Units.
 */
async function seedPreUnitsTextDocument(
  dataDir: string,
  sources: string,
): Promise<{ id: string; contentHash: string }> {
  const id = "doc-pre-units-text";
  const filePath = join(sources, "LegacyLog.txt");
  await writeFile(filePath, LEGACY_TEXT, "utf8");
  const info = await stat(filePath);
  const contentHash = sha256(LEGACY_TEXT);
  const at = "2026-10-01T09:00:00.000Z";
  const vector = new Uint8Array(new Float32Array(384).fill(1).buffer);
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    migrate(
      db,
      migrations.filter((migration) => migration.version < 22),
    );
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, page_count, path,
         file_status, file_mtime_ms, processing_version, embedding_model, embedding_dimensions,
         tagging_status, created_at, updated_at)
       VALUES (?, ?, ?, 'text', ?, 'ready', NULL, ?, 'available', ?, ?, 'multilingual-e5-small-int8',
         384, 'tagged', ?, ?)`,
      [
        id,
        contentHash,
        "LegacyLog",
        info.size,
        filePath,
        info.mtimeMs,
        BigInt(PROCESSING_VERSION),
        at,
        at,
      ],
    );
    db.run(
      `INSERT INTO passages (id, document_id, content_hash, position, page_from, page_to,
         window_from, window_to, text, embedding, created_at, updated_at)
       VALUES (?, ?, ?, 0, NULL, NULL, 0, 0, ?, ?, ?, ?)`,
      [`${id}-p0`, id, contentHash, LEGACY_TEXT, vector, at, at],
    );
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, text, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?)`,
      [`${id}-u0`, id, contentHash, LEGACY_TEXT, at, at],
    );
    migrate(db);
    const row = db.get<{ seq: number }>("SELECT seq FROM passages WHERE id = ?", [`${id}-p0`]);
    const kw = keywordText(LEGACY_TEXT);
    db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [row?.seq ?? 1, kw]);
    db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [row?.seq ?? 1, kw]);
    db.run("UPDATE documents SET keywords_version = ? WHERE id = ?", [
      BigInt(OWN_INDEX_CURRENT_SINCE),
      id,
    ]);
  } finally {
    db.close();
  }
  return { id, contentHash };
}

describe("outside-agent Citation versions and structured checking (#406)", {
  timeout: 60_000,
}, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=search, cite, and check_citations return fingerprint (first 16 hex digits of cited version content_hash, even after Document changes) and units ({ from, to } or null for a pre-Units text file) for PDF, Word, and pre-Units text (#406); fails_when=any Tool omits fingerprint/units, returns the newer version's fingerprint after an edit, or returns non-null units for a pre-Units text file
  it("returns fingerprint and units on search, cite, and check_citations for PDF, Word, and pre-Units text, and keeps the cited version fingerprint after edits", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const legacy = await seedPreUnitsTextDocument(dataDir, sources);

    const { core } = await startAgentsCore(replyingModel(), {}, { dataDir });

    const pdfBytesV1 = buildPdf([
      { lines: ["Harbour Guide Cover Page"] },
      { lines: [PDF_QUOTE, PDF_ALT_QUOTE] },
    ]);
    const pdfHashV1 = sha256(pdfBytesV1);
    const pdfPath = await writeSourceFile(sources, "Tides.pdf", pdfBytesV1);

    const wordBytes = wordFile({
      body: [paragraph("Winter Sailing", { style: "Heading1" }), paragraph(WORD_QUOTE)].join(""),
    });
    const wordHash = sha256(wordBytes);
    const wordPath = await writeSourceFile(sources, "Pilots.docx", wordBytes);

    const [pdfDoc, wordDoc] = await addAndProcess(core, [pdfPath, wordPath]);
    if (!pdfDoc || !wordDoc) throw new Error("Documents were not processed.");

    const coast = await core.createLibraryGroup({ name: "Coast", description: "Coast files." });
    await core.assignDocumentGroup(pdfDoc.id, coast.id);
    await core.assignDocumentGroup(wordDoc.id, coast.id);
    await core.assignDocumentGroup(legacy.id, coast.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Obsidian", folderIds: [coast.id] });
    const agent = await connectLegacyAgent(launch);

    const cases = [
      {
        label: "PDF page 2",
        query: "Spring tides new moon full moon",
        quote: PDF_QUOTE,
        docId: pdfDoc.id,
        expectedFingerprint: pdfHashV1.slice(0, 16),
        expectedUnits: { from: 2, to: 2 } as UnitsOut | null,
      },
      {
        label: "Word section 1",
        query: "Harbour pilots bar depth winter sailing",
        quote: WORD_QUOTE,
        docId: wordDoc.id,
        expectedFingerprint: wordHash.slice(0, 16),
        expectedUnits: { from: 1, to: 1 } as UnitsOut | null,
      },
      {
        label: "pre-Units text file",
        query: "Old tide log stored whole before Units",
        quote: LEGACY_TEXT,
        docId: legacy.id,
        expectedFingerprint: legacy.contentHash.slice(0, 16),
        expectedUnits: null as UnitsOut | null,
      },
    ];

    const tokens = new Map<string, string>();
    for (const each of cases) {
      const searched = structured<{ passages: SearchPassageOut[] }>(
        await agent.callTool({ name: "search", arguments: { query: each.query } }),
      );
      const hit = searched.passages.find((p) => p.documentId === each.docId);
      expect(hit, `search hit for ${each.label}`).toBeDefined();
      expect(hit?.fingerprint).toBe(each.expectedFingerprint);
      expect(hit?.units).toEqual(each.expectedUnits);

      const cited = structured<{ citations: CiteEntryOut[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId: hit?.passageId, quote: each.quote }] },
        }),
      );
      const citedEntry = cited.citations[0];
      expect(citedEntry).toMatchObject({
        check: "found",
        fingerprint: each.expectedFingerprint,
        units: each.expectedUnits,
      });
      expect(citedEntry?.cite).toMatch(/^\[cite:[a-z0-9]{8}\]$/);
      tokens.set(each.docId, citedEntry?.cite as string);

      const checked = structured<{ citations: CheckedCitationOut[] }>(
        await agent.callTool({
          name: "check_citations",
          arguments: { text: `Claim verified here ${citedEntry?.cite}.` },
        }),
      );
      expect(checked.citations[0]).toMatchObject({
        cite: citedEntry?.cite,
        check: "found",
        changed: false,
        fingerprint: each.expectedFingerprint,
        units: each.expectedUnits,
      });
    }

    // Update the PDF on disk to a new version; check_citations must still report the cited version's fingerprint.
    const pdfBytesV2 = buildPdf([
      { lines: ["Harbour Guide Cover Page Revised"] },
      { lines: [PDF_QUOTE, "Updated second sentence on page two."] },
    ]);
    const pdfHashV2 = sha256(pdfBytesV2);
    expect(pdfHashV2.slice(0, 16)).not.toBe(pdfHashV1.slice(0, 16));
    await writeFile(pdfPath, pdfBytesV2);
    await core.reconcileDocuments();

    const pdfToken = tokens.get(pdfDoc.id) as string;
    await expect
      .poll(
        async () =>
          structured<{ citations: CheckedCitationOut[] }>(
            await agent.callTool({
              name: "check_citations",
              arguments: { text: `Spring tides still occur ${pdfToken}.` },
            }),
          ).citations[0],
        { timeout: 15_000 },
      )
      .toMatchObject({
        check: "found",
        changed: true,
        fingerprint: pdfHashV1.slice(0, 16),
        units: { from: 2, to: 2 },
      });

    const structuredAfterEdit = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: { citations: [{ cite: pdfToken, quote: PDF_QUOTE }] },
      }),
    );
    expect(structuredAfterEdit.citations[0]).toMatchObject({
      cite: pdfToken,
      check: "found",
      changed: true,
      quoteEdited: false,
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
    });
    expect(structuredAfterEdit.citations[0]?.passageId).toBeTruthy();

    // Pre-Units text file checked by fingerprint (both `units: null` and `units` omitted) keeps `units: null`.
    const legacyByFingerprint = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          citations: [
            { fingerprint: legacy.contentHash.slice(0, 16), units: null, quote: LEGACY_TEXT },
            { fingerprint: legacy.contentHash.slice(0, 16), quote: LEGACY_TEXT },
          ],
        },
      }),
    );
    for (const entry of legacyByFingerprint.citations) {
      expect(entry).toMatchObject({
        check: "found",
        changed: false,
        quoteEdited: false,
        document: "LegacyLog",
        location: null,
        fingerprint: legacy.contentHash.slice(0, 16),
        units: null,
      });
      expect(entry.passageId).toBeTruthy();
    }
  });

  // protects=check_citations({ citations }) resolves by token then fingerprint prefix inside pairing Folders, checks quotes against current Documents, reports quoteEdited/changed/cant-check/unknown, exposes new schema in tools/list, refuses >200 in EN & zh-CN, leaves text input unchanged, and puts no Document text in the single activity row (#406/#408); fails_when=any scenario misclassifies, leaks outside-Folder Documents, omits schema, accepts >200, or logs Document text in activity
  it("checks structured citations across all outcomes, enforces scope & 200 cap (EN/zh-CN), exposes schema, and keeps activity free of Document text", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();

    const pdfBytesV1 = buildPdf([
      { lines: ["Harbour Guide Cover"] },
      { lines: [PDF_QUOTE, PDF_ALT_QUOTE] },
    ]);
    const pdfHashV1 = sha256(pdfBytesV1);
    const pdfPath = await writeSourceFile(sources, "Tides.pdf", pdfBytesV1);

    const removablePath = await writeSourceFile(
      sources,
      "Removable.md",
      "# Removable\n\nTemporary tide gauge reading was recorded at dawn.\n",
    );
    const secretPath = await writeSourceFile(sources, "Secret.md", `# Secret\n\n${SECRET_QUOTE}\n`);
    const blankPagePdfPath = await writeSourceFile(
      sources,
      "MixedScan.pdf",
      buildPdf([{ lines: ["Readable page one text."] }, { image: true }]),
    );
    const noTextPdfPath = await writeSourceFile(
      sources,
      "BlankScan.pdf",
      buildPdf([{ image: true }]),
    );

    const [pdfDoc, removableDoc, secretDoc, mixedScanDoc, blankScanDoc] = await addAndProcess(
      core,
      [pdfPath, removablePath, secretPath, blankPagePdfPath, noTextPdfPath],
    );
    if (!pdfDoc || !removableDoc || !secretDoc || !mixedScanDoc || !blankScanDoc) {
      throw new Error("Documents were not processed.");
    }

    const coast = await core.createLibraryGroup({ name: "Coast", description: "Shared." });
    const finance = await core.createLibraryGroup({ name: "Finance", description: "Private." });
    await core.assignDocumentGroup(pdfDoc.id, coast.id);
    await core.assignDocumentGroup(removableDoc.id, coast.id);
    await core.assignDocumentGroup(mixedScanDoc.id, coast.id);
    await core.assignDocumentGroup(blankScanDoc.id, coast.id);
    await core.assignDocumentGroup(secretDoc.id, finance.id);

    await core.setAgentsEnabled(true);
    const { launch, pairing } = await core.connectAgent({
      name: "Obsidian",
      folderIds: [coast.id],
    });
    const agent = await connectLegacyAgent(launch);

    // 1. tools/list shows the new `citations` input schema so a client can tell newer from older app.
    const { tools } = await agent.listTools();
    const checkTool = tools.find((tool) => tool.name === "check_citations");
    expect(checkTool).toBeDefined();
    const props = (checkTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
    expect(props).toHaveProperty("citations");
    expect(props).toHaveProperty("text");

    // Mint tokens for Tides.pdf (page 2) and Removable.md while both are live in Coast.
    const pdfHit = structured<{ passages: SearchPassageOut[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Spring tides new moon" } }),
    ).passages.find((p) => p.documentId === pdfDoc.id);
    const remHit = structured<{ passages: SearchPassageOut[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Temporary tide gauge dawn" } }),
    ).passages.find((p) => p.documentId === removableDoc.id);
    expect(pdfHit?.passageId).toBeTruthy();
    expect(remHit?.passageId).toBeTruthy();

    const minted = structured<{ citations: CiteEntryOut[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            { passageId: pdfHit?.passageId, quote: PDF_QUOTE },
            {
              passageId: remHit?.passageId,
              quote: "Temporary tide gauge reading was recorded at dawn.",
            },
          ],
        },
      }),
    );
    const pdfToken = minted.citations[0]?.cite as string;
    const removableToken = minted.citations[1]?.cite as string;
    expect(pdfToken).toMatch(/^\[cite:[a-z0-9]{8}\]$/);
    expect(removableToken).toMatch(/^\[cite:[a-z0-9]{8}\]$/);

    // Delete Removable.md so we test removed Document -> cant-check.
    await core.deleteDocument(removableDoc.id);

    const activityBefore = await core.listAgentActivity(pairing.id);

    // 2. One structured check_citations call covering: found, quoteEdited (edited to valid sentence &
    //    whitespace-only normalization), not-found, unknown token resolved by fingerprint prefix,
    //    removed Document (by token and by fingerprint), outside-Folder Document (unknown),
    //    multi-page PDF page with no text (cant-check), and whole no-text PDF (cant-check).
    const batch = structured<{ citations: CheckedCitationOut[]; uncited: string[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          citations: [
            // [0] Found (exact)
            { cite: pdfToken, quote: PDF_QUOTE },
            // [1] Found with whitespace/smart-quote normalization only -> quoteEdited: false
            { cite: pdfToken, quote: `  “${PDF_QUOTE.replace("  ", " ")}”  ` },
            // [2] Token whose quote was edited to another real sentence on page 2 -> found + quoteEdited: true
            { cite: pdfToken, quote: PDF_ALT_QUOTE },
            // [3] Token whose quote was edited to words not on page 2 -> not-found + quoteEdited: true
            { cite: pdfToken, quote: "Spring tides happen only once every decade." },
            // [4] Unknown token resolved by 12-hex fingerprint prefix + units -> found, quoteEdited: false
            {
              cite: "[cite:zz998877]",
              fingerprint: pdfHashV1.slice(0, 12),
              units: { from: 2, to: 2 },
              quote: PDF_QUOTE,
            },
            // [5] Removed Document by token -> cant-check
            {
              cite: removableToken,
              quote: "Temporary tide gauge reading was recorded at dawn.",
            },
            // [6] Removed Document by fingerprint -> cant-check
            {
              fingerprint: removableDoc.contentHash.slice(0, 16),
              units: { from: 1, to: 1 },
              quote: "Temporary tide gauge reading was recorded at dawn.",
            },
            // [7] Document outside pairing's Folders (Finance) by fingerprint -> unknown, zero leak
            {
              fingerprint: secretDoc.contentHash.slice(0, 16),
              units: { from: 1, to: 1 },
              quote: SECRET_QUOTE,
            },
            // [8] Multi-page PDF page 2 with no text -> cant-check
            {
              fingerprint: mixedScanDoc.contentHash.slice(0, 16),
              units: { from: 2, to: 2 },
              quote: "Words on scanned page two.",
            },
            // [9] Single-page PDF with no text -> cant-check
            {
              fingerprint: blankScanDoc.contentHash.slice(0, 16),
              units: { from: 1, to: 1 },
              quote: "Words on blank PDF.",
            },
          ],
        },
      }),
    );

    expect(batch.uncited).toEqual([]);
    expect(batch.citations).toHaveLength(10);

    expect(batch.citations[0]).toMatchObject({
      cite: pdfToken,
      check: "found",
      changed: false,
      quoteEdited: false,
      document: "Tides",
      location: "p. 2",
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
      passageId: pdfHit?.passageId,
    });
    expect(batch.citations[1]).toMatchObject({
      check: "found",
      changed: false,
      quoteEdited: false,
    });
    expect(batch.citations[2]).toMatchObject({
      cite: pdfToken,
      check: "found",
      changed: false,
      quoteEdited: true,
      document: "Tides",
      location: "p. 2",
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
    });
    expect(batch.citations[3]).toMatchObject({
      cite: pdfToken,
      check: "not-found",
      changed: false,
      quoteEdited: true,
      document: "Tides",
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
    });
    expect(batch.citations[4]).toMatchObject({
      cite: "[cite:zz998877]",
      check: "found",
      changed: false,
      quoteEdited: false,
      document: "Tides",
      location: "p. 2",
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
      passageId: pdfHit?.passageId,
    });
    expect(batch.citations[5]).toMatchObject({
      cite: removableToken,
      check: "cant-check",
      changed: false,
      quoteEdited: false,
      document: "Removable",
      fingerprint: removableDoc.contentHash.slice(0, 16),
      units: { from: 1, to: 1 },
      passageId: null,
    });
    expect(batch.citations[6]).toMatchObject({
      check: "cant-check",
      changed: false,
      quoteEdited: false,
      document: "Removable",
      fingerprint: removableDoc.contentHash.slice(0, 16),
      units: { from: 1, to: 1 },
      passageId: null,
    });
    expect(batch.citations[7]).toEqual({
      cite: "",
      check: "unknown",
      changed: false,
      quoteEdited: false,
      document: null,
      location: null,
      quote: null,
      fingerprint: null,
      units: null,
      passageId: null,
    });
    expect(batch.citations[8]).toMatchObject({
      check: "cant-check",
      changed: false,
      quoteEdited: false,
      document: "MixedScan",
      location: "p. 2",
      fingerprint: mixedScanDoc.contentHash.slice(0, 16),
      units: { from: 2, to: 2 },
      passageId: null,
    });
    expect(batch.citations[9]).toMatchObject({
      check: "cant-check",
      changed: false,
      quoteEdited: false,
      document: "BlankScan",
      location: "p. 1",
      fingerprint: blankScanDoc.contentHash.slice(0, 16),
      units: { from: 1, to: 1 },
      passageId: null,
    });

    // 3. Exactly one activity row recorded for the batch call, with NO Document text in it.
    const activityAfter = await core.listAgentActivity(pairing.id);
    expect(activityAfter.length).toBe(activityBefore.length + 1);
    const newest = activityAfter[0];
    expect(newest).toMatchObject({
      tool: "check_citations",
      outcome: "done",
      summary: "",
      count: 10,
    });
    const rowJson = JSON.stringify(newest);
    expect(rowJson).not.toContain("Spring tides");
    expect(rowJson).not.toContain("Confidential");
    expect(rowJson).not.toContain("Temporary tide gauge");

    // 4. Document moved outside pairing's Folders -> known token returns unknown with zero leak.
    await core.assignDocumentGroup(pdfDoc.id, finance.id);
    const movedOutside = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: { citations: [{ cite: pdfToken, quote: "Edited secret check" }] },
      }),
    );
    expect(movedOutside.citations[0]).toEqual({
      cite: pdfToken,
      check: "unknown",
      changed: false,
      quoteEdited: false,
      document: null,
      location: null,
      quote: null,
      fingerprint: null,
      units: null,
      passageId: null,
    });
    // Move back to Coast for remaining checks.
    await core.assignDocumentGroup(pdfDoc.id, coast.id);

    // 5. Document changed since cited -> changed: true (and quote removed -> not-found + changed: true).
    const pdfBytesV2 = buildPdf([
      { lines: ["Harbour Guide Cover"] },
      { lines: ["Neap tides happen at first and third quarter moons."] },
    ]);
    await writeFile(pdfPath, pdfBytesV2);
    await core.reconcileDocuments();
    await expect
      .poll(
        async () =>
          structured<{ citations: CheckedCitationOut[] }>(
            await agent.callTool({
              name: "check_citations",
              arguments: { citations: [{ cite: pdfToken, quote: PDF_QUOTE }] },
            }),
          ).citations[0],
        { timeout: 15_000 },
      )
      .toMatchObject({
        cite: pdfToken,
        check: "not-found",
        changed: true,
        quoteEdited: false,
        document: "Tides",
        fingerprint: pdfHashV1.slice(0, 16),
        units: { from: 2, to: 2 },
      });

    // 6. Existing `text` input behaves exactly as before.
    const textCheck = structured<{ citations: CheckedCitationOut[]; uncited: string[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          text: `Spring tides come twice a month ${pdfToken}. The moon is made of cheese and nobody cites it.`,
        },
      }),
    );
    expect(textCheck.citations[0]).toMatchObject({
      cite: pdfToken,
      check: "not-found",
      changed: true,
      document: "Tides",
      fingerprint: pdfHashV1.slice(0, 16),
      units: { from: 2, to: 2 },
    });
    expect(textCheck.uncited).toEqual(["The moon is made of cheese and nobody cites it."]);

    // 7. 200 Citations succeeds; 201 Citations is refused in plain words in both English and zh-CN.
    const twoHundred = Array.from({ length: 200 }, () => ({
      cite: "[cite:zz000000]",
      quote: "x",
    }));
    const ok200 = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({ name: "check_citations", arguments: { citations: twoHundred } }),
    );
    expect(ok200.citations.length).toBeGreaterThan(0);

    const tooMany = [...twoHundred, { cite: "[cite:zz000000]", quote: "x" }];
    expect(
      refusal(await agent.callTool({ name: "check_citations", arguments: { citations: tooMany } })),
    ).toBe(translate("en", "agents.check.tooManyCitations", { max: 200 }));

    await core.updateSettings({ user: { language: "zh-CN" } });
    expect(
      refusal(await agent.callTool({ name: "check_citations", arguments: { citations: tooMany } })),
    ).toBe(translate("zh-CN", "agents.check.tooManyCitations", { max: 200 }));

    // 8. Deleted Document in an unshared Folder (Finance) stays `unknown` (never leaks as cant-check).
    await core.deleteDocument(secretDoc.id);
    const deletedSecret = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          citations: [
            {
              fingerprint: secretDoc.contentHash.slice(0, 16),
              units: { from: 1, to: 1 },
              quote: SECRET_QUOTE,
            },
          ],
        },
      }),
    );
    expect(deletedSecret.citations[0]).toEqual({
      cite: "",
      check: "unknown",
      changed: false,
      quoteEdited: false,
      document: null,
      location: null,
      quote: null,
      fingerprint: null,
      units: null,
      passageId: null,
    });

    // 9. Fingerprint lookup without `units` still locates the quote and fills units + location + passageId.
    await core.updateSettings({ user: { language: "en" } });
    const noUnitsPdf = structured<{ citations: CheckedCitationOut[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          citations: [
            {
              fingerprint: sha256(pdfBytesV2).slice(0, 16),
              quote: "Neap tides happen at first and third quarter moons.",
            },
          ],
        },
      }),
    );
    expect(noUnitsPdf.citations[0]).toMatchObject({
      check: "found",
      changed: false,
      quoteEdited: false,
      document: "Tides",
      location: "p. 2",
      fingerprint: sha256(pdfBytesV2).slice(0, 16),
      units: { from: 2, to: 2 },
    });
    expect(noUnitsPdf.citations[0]?.passageId).toBeTruthy();

    // 10. Passing both `text` and `citations` is refused.
    expect(
      refusal(
        await agent.callTool({
          name: "check_citations",
          arguments: { text: "Draft.", citations: [{ quote: "x" }] },
        }),
      ),
    ).toMatch(/either text or citations/i);
  });
});
