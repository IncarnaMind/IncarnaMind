import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  AGENT_TOOLS,
  type AgentToolName,
  type CheckRecordFormat,
  type CitationCheck,
  type ClaimCheckAttributes,
  DATABASE_FILE,
  type Document,
  type FigureScheduleRow,
  GENERATED_MARK,
  MIND_CHECK_READ_FIELD,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  PROPOSAL_ATTRIBUTE,
  type RecordCiteResult,
} from "../../src/core";
import type { OwnAiProgress, OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_TOOLS, type ConversationRun } from "../../src/core/agents/askedChecks";
import { createOwnAiConversations } from "../../src/core/agents/ownAiConversations";
import { AgentRefusedError } from "../../src/core/agents/refusals";
import { createConversationSessions } from "../../src/core/agents/sessionState";
import {
  AGENT_TOOL_DISCLOSURE,
  assertToolDeclared,
  recordToolDisclosure,
} from "../../src/core/agents/toolDisclosure";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import {
  createFirstReading,
  type DecisionReader,
} from "../../src/core/answers/checks/decisionFirst";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import { type CheckShare, newCheckShare } from "../../src/core/answers/checks/judgedOutside";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { createCheckRecord } from "../../src/core/checkRecord";
import { renderCsv } from "../../src/core/checkRecord/csv";
import { renderRecordHtml } from "../../src/core/checkRecord/html";
import { translatorFor } from "../../src/core/checkRecord/labels";
import { readRecord } from "../../src/core/checkRecord/read";
import { createWallGate, NO_READING_REASONS } from "../../src/core/checkRecord/wallGate";
import type { ReadDeckResult } from "../../src/core/decks/readDeck";
import { setProposal } from "../../src/core/proposals/write";
import { resolveCapabilities } from "../../src/core/providers/capabilities";
import { migrate, openDatabase } from "../../src/core/storage";
import { pageBlocks, withAnswerChecks } from "../../src/shared/answerBlocks";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { checkReadOf } from "../../src/shared/checkRead";
import { checkWithParts, partWithResult, pendingPart } from "../../src/shared/claimParts";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import { LIBRARY_FACTS } from "../../src/shared/libraryFacts";
import { recordNoteWriter } from "../../src/shared/noteWriter";
import { addSignOff, citationSignOffBasis } from "../../src/shared/signOffs";
import { setTextOrigin } from "../../src/shared/textOrigins";
import { recordCheckUnread } from "../../src/shared/unreadFiles";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { answeringModel } from "../helpers/answerJudging";
import { checkingModel, type Plan } from "../helpers/checks";
import { answerJudged, shownPassages } from "../helpers/citations";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { parseCsv, recordRows } from "../helpers/csv";
import { addAndProcess, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { fakePrinter } from "../helpers/printer";

/*
 * The check record (#738), as the User gets it: a PDF to file with the work and a CSV for their
 * own records, listing each checked sentence and each Citation with its result, the Document
 * version, the model and the time, and whose text it is. The fixture Mind holds one of each
 * result and each kind of text, so a row that goes missing or wrong fails.
 */

const NOW = "2026-10-16T09:00:00.000Z";
const CHECKED = "2026-10-15T14:20:00.000Z";
const QUOTE = "Spring tides happen at new moon.";

const CSV_READER_COLUMNS: ReadonlySet<string> = new Set([
  en["checkRecord.column.says"],
  en["checkRecord.column.quote"],
  en["checkRecord.column.document"],
  en["checkRecord.column.file"],
  en["checkRecord.column.location"],
  en["checkRecord.recordCites.column.passage"],
  en["checkRecord.recordCites.column.covered"],
  en["checkRecord.recordCites.column.uncovered"],
  en["checkRecord.recordCites.column.nearbyLocation"],
  en["checkRecord.recordCites.column.nearbyPassage"],
  en["checkRecord.recordCites.column.candidates"],
  zhCN["checkRecord.column.says"],
  zhCN["checkRecord.column.quote"],
  zhCN["checkRecord.column.document"],
  zhCN["checkRecord.column.file"],
  zhCN["checkRecord.column.location"],
  zhCN["checkRecord.recordCites.column.passage"],
  zhCN["checkRecord.recordCites.column.covered"],
  zhCN["checkRecord.recordCites.column.uncovered"],
  zhCN["checkRecord.recordCites.column.nearbyLocation"],
  zhCN["checkRecord.recordCites.column.nearbyPassage"],
  zhCN["checkRecord.recordCites.column.candidates"],
]);

const HTML_READER_LABELS: ReadonlySet<string> = new Set([
  en["checkRecord.column.says"],
  en["checkRecord.column.quote"],
  en["checkRecord.column.document"],
  en["checkRecord.column.file"],
  en["checkRecord.recordCites.column.passage"],
  en["checkRecord.recordCites.column.covered"],
  en["checkRecord.recordCites.column.uncovered"],
  en["checkRecord.recordCites.column.nearbyLocation"],
  en["checkRecord.recordCites.column.nearbyPassage"],
  en["checkRecord.recordCites.column.candidates"],
  zhCN["checkRecord.column.says"],
  zhCN["checkRecord.column.quote"],
  zhCN["checkRecord.column.document"],
  zhCN["checkRecord.column.file"],
  zhCN["checkRecord.recordCites.column.passage"],
  zhCN["checkRecord.recordCites.column.covered"],
  zhCN["checkRecord.recordCites.column.uncovered"],
  zhCN["checkRecord.recordCites.column.nearbyLocation"],
  zhCN["checkRecord.recordCites.column.nearbyPassage"],
  zhCN["checkRecord.recordCites.column.candidates"],
]);

const CHECK_MIND_READER_KEYS: ReadonlySet<string> = new Set([
  "says",
  "quote",
  "name",
  "document",
  "file",
  "location",
  "covered",
  "uncovered",
  "nearbyLocation",
  "nearbyPassage",
  "passage",
  "workedOut",
  "working",
  "reason",
  "word",
  "verdict",
]);

const unescapeHtml = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

/** Extracts only the reader-facing columns from a check-record CSV, excluding timestamps, hashes, and sizes. */
function csvReaderFields(csv: string): string {
  const out: string[] = [];
  const collect = (rows: readonly Record<string, string>[]) => {
    for (const row of rows) {
      for (const [col, val] of Object.entries(row)) {
        if (CSV_READER_COLUMNS.has(col) && val !== "") out.push(val);
      }
    }
  };
  collect(recordRows(csv));
  if (csv.includes("Record cites (")) collect(recordCiteRowsOf(csv));
  if (csv.includes("记录引用（")) collect(recordCiteRowsOf(csv, "记录引用（"));
  return out.join("\n");
}

/** Extracts only the reader-facing detail fields and Figure schedule source/status cells from a check-record PDF HTML, excluding Checked-by timestamps and SHA-256 hashes. */
function htmlReaderFields(html: string): string {
  const out: string[] = [];
  const detailRe =
    /<p class="record-detail"><span class="record-label">([^<]+)<\/span>\s*([\s\S]*?)<\/p>/g;
  for (const match of html.matchAll(detailRe)) {
    const label = unescapeHtml(match[1] ?? "");
    if (!HTML_READER_LABELS.has(label)) continue;
    const cleaned = unescapeHtml(
      (match[2] ?? "")
        .replace(/SHA-256\s*<code class="record-hash">[\s\S]*?<\/code>/g, "")
        .replace(/·\s*[\d,]+\s*(?:bytes|字节)/g, "")
        .replace(/<[^>]+>/g, ""),
    ).trim();
    if (cleaned !== "") out.push(cleaned);
  }
  const figuresTableRe =
    /<table class="record-figures">[\s\S]*?<tbody>([\s\S]*?)<\/tbody><\/table>/g;
  for (const tableMatch of html.matchAll(figuresTableRe)) {
    const tbody = tableMatch[1] ?? "";
    for (const rowMatch of tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...(rowMatch[1] ?? "").matchAll(/<td>([\s\S]*?)<\/td>/g)];
      // Skip col 0 (row number) and col 1 (Note's own figure/place); include source value, Document & place, difference, status/reason, and person.
      for (const cellMatch of cells.slice(2)) {
        const cleaned = unescapeHtml((cellMatch[1] ?? "").replace(/<[^>]+>/g, " "))
          .replace(/\s+/g, " ")
          .trim();
        if (cleaned !== "" && cleaned !== "—") out.push(cleaned);
      }
    }
  }
  return out.join("\n");
}

/** Extracts only the reader-facing text fields from a `check_mind` or `readRecord` payload, excluding timestamps and IDs. */
function checkMindReaderFields(value: unknown): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if (typeof child === "string") {
        if (CHECK_MIND_READER_KEYS.has(key) && child !== "") out.push(child);
      } else {
        walk(child);
      }
    }
  };
  walk(value);
  return out.join("\n");
}

const text = (value: string, ...marks: { type: string; attrs?: object }[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks }),
});
const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

function citation(document: Document, check: CitationCheck): JSONContent {
  return {
    type: "citation",
    attrs: {
      passageId: "passage-1",
      documentId: document.id,
      documentName: "Tides",
      contentHash: document.contentHash,
      pageFrom: 1,
      pageTo: 1,
      quote: QUOTE,
      check,
      checkReason: check === "not-found" ? "quote-not-on-pages" : null,
    },
  };
}

type Model = { providerId: string; modelId: string };

function checked(
  document: Document,
  sentence: string,
  state: ClaimCheckAttributes["state"],
  model: Model,
  overrides: Partial<ClaimCheckAttributes> = {},
): ClaimCheckAttributes {
  const found = state === "supported" || state === "contradicted";
  return {
    id: randomUUID(),
    request: "request-1",
    action: "find-support",
    state,
    reason: state === "not-checked" ? "refused" : null,
    detail: null,
    ...model,
    text: sentence,
    evidence: found
      ? {
          passageId: "passage-1",
          documentId: document.id,
          documentName: "Tides",
          contentHash: document.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: QUOTE,
          check: "found",
          checkReason: null,
        }
      : null,
    says: found ? "Tides says spring tides happen at new moon." : null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: true },
    versions: [{ documentId: document.id, contentHash: document.contentHash }],
    excluded: [],
    checkedAt: CHECKED,
    ...overrides,
  };
}

/** One parsed CSV row, by the header's names. */
type Row = Record<string, string>;

async function setUp(options: { printer?: ReturnType<typeof fakePrinter>["printer"] } = {}) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const out = await createTempDataFolder();
  const core = startCore(dataDir, { now: manualClock(NOW).now, ...options });
  const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
  const [tides] = await addAndProcess(core, [file]);
  if (!tides) throw new Error("Tides was not added.");
  const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const haiku = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-ant-test",
    modelId: "claude-haiku-5-5",
  });
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  await core.setOutputLocation(out);
  const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  return {
    core,
    mind,
    client,
    tides,
    file,
    out,
    folderId: folder.id,
    localModel: { providerId: local.id, modelId: "local-model" },
    haikuModel: { providerId: haiku.id, modelId: "claude-haiku-5-5" },
  };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

/** A Mind with every result and every kind of text. */
async function writeNotes({ core, mind, client, tides, folderId, localModel, haikuModel }: Setup) {
  const [own, ai, theirs, mixed] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const sentences = [
    ["Spring tides come at new moon.", "supported"],
    ["Penguins nest on the harbour cliffs.", "unsupported"],
    ["Nobody would say.", "not-checked"],
  ] as const;
  writeMind(client, [
    paragraph(
      own,
      ...sentences.flatMap(([sentence, state]) => [
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, state, localModel, {
            scope: { folderId, widened: false },
          }),
        }),
        text(" "),
      ]),
      text("Fog rolls in from the sea.", {
        type: "claimCheck",
        attrs: checked(tides, "Fog rolls in from the sea.", "unsupported", localModel, {
          scope: { folderId, widened: false },
          unsupported: {
            reason: "Tides says nothing about fog.",
            covered: null,
            uncovered: null,
            found: true,
          },
        }),
      }),
    ),
    paragraph(
      ai,
      text("The Moon pulls the sea", { type: GENERATED_MARK }),
      citation(tides, "found"),
      text("."),
    ),
    {
      type: "answer",
      attrs: { id: randomUUID(), status: "done", generatedMarks: true, ...haikuModel },
      content: [
        paragraph(randomUUID(), text("The tides follow the Moon."), citation(tides, "not-found")),
      ],
    },
    paragraph(
      theirs,
      text("Their report says tides follow the Moon.", {
        type: "claimCheck",
        attrs: checked(
          tides,
          "Their report says tides follow the Moon.",
          "contradicted",
          haikuModel,
        ),
      }),
    ),
    paragraph(mixed, text("I read it in the harbour office"), citation(tides, "found"), text(".")),
  ]);
  await client.settled();
  setTextOrigin(client.doc, [theirs], "imported");
  await client.settled();
  await core.recordAiUse([
    { mindId: mind.id, kind: "answer-added", characters: 24, blockIds: [ai], ...localModel },
  ]);
}

const RECORD_SENTENCE = "The cited record supports only part of this claim.";
const RECORD_PASSAGE = 'Supported <img src=x onerror=alert(1)> & "quoted" text.';

function recordCites(document: Document): RecordCiteResult[] {
  const source = (page: number, passage: string) => ({
    documentId: document.id,
    documentName: "Stored Tides",
    contentHash: document.contentHash,
    location: { kind: "page", from: page, to: page } as const,
    pageFrom: page,
    pageTo: page,
    passage,
  });
  return [
    {
      raw: "Smith Dep. 45:3–12",
      from: 0,
      to: 17,
      outcome: "supported",
      ...source(45, RECORD_PASSAGE),
      location: {
        kind: "page",
        from: 45,
        to: 45,
        printed: { from: "45", to: "45" },
        lines: { from: 3, to: 12 },
      },
    },
    {
      raw: "Ex. 7 at 3",
      outcome: "partly",
      ...source(3, "The first part is on the cited page."),
      covered: "The first part",
      uncovered: "The second part",
    },
    {
      raw: "ECF No. 41 at 5",
      outcome: "choose",
      ...source(5, "The passage in the resolved candidate."),
      candidates: [
        { id: document.id, name: "Stored Tides" },
        { id: "candidate-not-live", name: "<Candidate & Co>" },
      ],
    },
    {
      raw: "Dkt. 41 at 6",
      outcome: "not-found",
      ...source(6, '=HYPERLINK("https://example.invalid"), said "them",\nand more.'),
      nearby: {
        location: {
          kind: "page",
          from: 47,
          to: 47,
          printed: { from: "47", to: "47" },
          lines: { from: 5, to: 9 },
        },
        pageFrom: 47,
        pageTo: 47,
        passage: "The point appears nearby instead.",
      },
    },
  ];
}

async function writeRecordCites(setup: Setup) {
  writeMind(setup.client, [
    paragraph(
      randomUUID(),
      text(RECORD_SENTENCE, {
        type: "claimCheck",
        attrs: checked(setup.tides, RECORD_SENTENCE, "supported", setup.localModel, {
          recordCites: recordCites(setup.tides),
        }),
      }),
    ),
  ]);
  await setup.client.settled();
}

async function saveRecord(
  { core, mind, out }: Pick<Setup, "core" | "mind" | "out">,
  format: CheckRecordFormat,
) {
  const saved = await core.saveCheckRecord(mind.id);
  if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
  const name = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.${format}`;
  return { name, path: join(out, name), files: readdirSync(out).sort(), saved };
}

const recordCiteRowsOf = (csv: string, heading = "Record cites ("): Row[] => {
  const table = parseCsv(csv);
  const at = table.findIndex((each) => each[0]?.startsWith(heading));
  const [header = [], ...rows] = table.slice(at + 1);
  return rows.map((each) => Object.fromEntries(header.map((name, i) => [name, each[i] ?? ""])));
};

const summaryOf = (csv: string): Map<string, string> =>
  new Map(
    parseCsv(csv)
      .slice(1, 8)
      .map(([name = "", value = ""]) => [name, value]),
  );

describe("The check record as CSV", () => {
  test("lists each checked sentence and each Citation with its result, the Document version, model, time and text", async () => {
    const setup = await setUp();
    await writeNotes(setup);

    const saved = await saveRecord(setup, "csv");

    expect(saved.name).toBe("Check record – Harbour notes.csv");
    const csv = readFileSync(saved.path, "utf8");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const rows = recordRows(csv);
    const sha256 = createHash("sha256").update(readFileSync(setup.file)).digest("hex");
    const size = statSync(setup.file).size;
    const tidesVersion = {
      Document: "Tides",
      File: basename(setup.file),
      "Size (bytes)": String(size),
      "SHA-256": sha256,
      Location: "p. 1",
      Quote: QUOTE,
    };
    const local = { Model: "local-model", Service: "On this computer" };
    const haiku = { Model: "Claude Haiku 5.5", Service: "Anthropic" };
    const incarnaMind = { Model: "IncarnaMind", Service: "On this computer" };
    const none = {
      Document: "",
      File: "",
      "Size (bytes)": "",
      "SHA-256": "",
      Location: "",
      Quote: "",
    };

    expect(
      rows.map((row) => ({
        Kind: row.Kind,
        Sentence: row.Sentence,
        Result: row.Result,
        Text: row.Text,
        Document: row.Document,
        File: row.File,
        "Size (bytes)": row["Size (bytes)"],
        "SHA-256": row["SHA-256"],
        Location: row.Location,
        Quote: row.Quote,
        Model: row.Model,
        Service: row.Service,
        Checked: row["Checked (UTC)"],
      })),
    ).toEqual([
      {
        Kind: "Sentence",
        Sentence: "Spring tides come at new moon.",
        Result: "Supported",
        Text: "Your text",
        ...tidesVersion,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Penguins nest on the harbour cliffs.",
        Result: "Not found",
        Text: "Your text",
        ...none,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Nobody would say.",
        Result: "Not checked",
        Text: "Your text",
        ...none,
        Model: "",
        Service: "",
        Checked: "",
      },
      {
        Kind: "Sentence",
        Sentence: "Fog rolls in from the sea.",
        Result: "Unsupported",
        Text: "Your text",
        ...none,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Their report says tides follow the Moon.",
        Result: "Contradicted",
        Text: "Someone else’s text",
        ...tidesVersion,
        ...haiku,
        Checked: CHECKED,
      },
      {
        Kind: "Citation",
        Sentence: "The Moon pulls the sea.",
        Result: "Quote found",
        Text: "AI text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
      {
        Kind: "Citation",
        Sentence: "The tides follow the Moon.",
        Result: "Quote not found",
        Text: "AI text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
      {
        Kind: "Citation",
        Sentence: "I read it in the harbour office.",
        Result: "Quote found",
        Text: "Your text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
    ]);
    // Supported rows omit "What it says" even on older marks that stored one; every other verdict keeps its reason.
    expect(rows[0]?.["What it says"]).toBe("");
    expect(rows[2]?.["What it says"]).toBe("The model declined to check it.");
    expect(rows[3]?.["What it says"]).toBe("Tides says nothing about fog.");
    expect(rows[4]?.["What it says"]).toBe("Tides says spring tides happen at new moon.");
  });

  test("starts with the summary: the Mind, the date, the Folder, Local mode, the models and the counts", async () => {
    const setup = await setUp();
    await writeNotes(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(parseCsv(csv)[0]).toEqual(["Check record: Harbour notes"]);
    expect(summary.get("Exported (UTC)")).toBe(NOW);
    expect(summary.get("Documents searched")).toBe("Harbours; All Documents");
    expect(summary.get("“Keep everything on this computer” when exported")).toBe("Off");
    expect(summary.get("Models")).toBe(
      "Claude Haiku 5.5 (Anthropic), 1 sentence check; local-model (On this computer), 3 sentence checks",
    );
    expect(summary.get("Sentences")).toBe(
      "Supported 1; Not found 1; Not checked 1; Unsupported 1; Contradicted 1",
    );
    expect(summary.get("Citations")).toBe("Quote found 2; Quote not found 1");

    await setup.core.setLocalOnly(true);
    const on = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(summaryOf(on).get("“Keep everything on this computer” when exported")).toBe("On");
  });

  test("a Mind nothing was checked in says nothing was searched and no model was used, and still has its header", async () => {
    const { core, out } = await setUp();
    const mind = await core.createMind({ title: "Empty" });

    const saved = await core.saveCheckRecord(mind.id);

    expect(saved.status).toBe("saved");
    const csv = readFileSync(`${out}/Check record – Empty.csv`, "utf8");
    expect(summaryOf(csv).get("Documents searched")).toBe("None");
    expect(summaryOf(csv).get("Models")).toBe("None");
    expect(recordRows(csv)).toEqual([]);
    expect(parseCsv(csv).some((row) => row[0] === "Kind" && row[1] === "Sentence")).toBe(true);
  });

  test("a quote that starts like a formula can't run in a spreadsheet, and commas, quotes and line breaks stay in their cell", async () => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const sentence = '=HYPERLINK("http://example.invalid"), said "them",\nand more.';
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "unsupported", localModel),
        }),
      ),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const [row] = recordRows(csv);
    expect(row?.Sentence).toBe(
      `'${'=HYPERLINK("http://example.invalid"), said "them", and more.'}`,
    );
  });

  test("an outside agent's bracket is listed as it reads, without the word joiner the Note keeps (#352)", async () => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const sentence = "Spring tides come at new moon [\u2060sic].";
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "supported", localModel),
        }),
      ),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => row.Sentence)).toEqual([
      "Spring tides come at new moon [sic].",
    ]);
    expect(csv).not.toContain("\u2060");
  });

  test("a quote a PDF's line end cut at a hyphen is listed as whole words", async () => {
    const setup = await setUp();
    const sources = await createTempDataFolder();
    const [harbour] = (await addAndProcess(setup.core, [
      await writeSourceFile(
        sources,
        "Harbour.txt",
        "The committee will review the case for the exist-\nence of tides near the pier.",
      ),
    ])) as [Document];
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text("The committee will review the case"),
        {
          type: "citation",
          attrs: {
            passageId: "passage-2",
            documentId: harbour.id,
            documentName: "Harbour",
            contentHash: harbour.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: "The committee will review the case for the exist-",
            check: "found",
            checkReason: null,
          },
        },
        text("."),
      ),
    ]);
    await setup.client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => row.Quote)).toEqual([
      "The committee will review the case for the existence",
    ]);
  });

  test("in Chinese, the summary, headings, results and file name are Chinese", async () => {
    const setup = await setUp();
    await writeNotes(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    const saved = await saveRecord(setup, "csv");

    expect(saved.name).toBe("核对记录 – Harbour notes.csv");
    const csv = readFileSync(saved.path, "utf8");
    expect(parseCsv(csv)[0]).toEqual(["核对记录：Harbour notes"]);
    const summary = summaryOf(csv);
    expect(summary.get("导出时间（UTC）")).toBe(NOW);
    expect(summary.get("搜索范围")).toBe("Harbours; 全部文档");
    expect(summary.get("AI 模型")).toBe(
      "Claude Haiku 5.5（Anthropic），1 次句子核对; local-model（在这台电脑上），3 次句子核对",
    );
    expect(summary.get("导出时“所有内容都留在这台电脑上”")).toBe("未开启");
    const [first] = recordRows(csv);
    const citationRow = recordRows(csv).find((row) => row.类型 === "引用");
    // Not found is its own result, apart from Unsupported, in Chinese too.
    expect(
      recordRows(csv)
        .filter((row) => row.类型 === "句子")
        .map((row) => row.核对结果),
    ).toEqual(["有依据", "未找到", "未核对", "无依据", "与文档矛盾"]);
    expect(first).toMatchObject({
      类型: "句子",
      核对结果: "有依据",
      文字来源: "你写的文字",
      文档: "Tides",
      位置: "第 1 页",
      服务: "在这台电脑上",
    });
    expect(citationRow).toMatchObject({
      类型: "引用",
      核对结果: "找到引文",
      文字来源: "AI 生成的文字",
      模型: "IncarnaMind",
      服务: "在这台电脑上",
    });
  });

  test("lists every record cite in raw order in its own table, with its source, page lines, partial parts and nearby suggestion", async () => {
    const setup = await setUp();
    await writeRecordCites(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(summary.get("Sentences")).toBe("Supported 1");
    expect(summary.get("Citations")).toBe("None");
    expect(summary.get("Record cites")).toBe(
      "Supported 1; Partly 1; Choose a Document 1; Not found 1",
    );
    expect(summary.get("Models")).toBe("local-model (On this computer), 1 sentence check");
    expect(summary.get("Documents searched")).toBe("All Documents");
    expect(recordRows(csv)).toHaveLength(1);

    const rows = recordCiteRowsOf(csv);
    expect(rows.map((row) => [row["Record cite"], row.Result])).toEqual([
      ["Smith Dep. 45:3–12", "Supported"],
      ["Ex. 7 at 3", "Partly"],
      ["ECF No. 41 at 5", "Choose a Document"],
      ["Dkt. 41 at 6", "Not found"],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        Sentence: RECORD_SENTENCE,
        Text: "Your text",
        Document: "Tides",
        File: basename(setup.file),
        "SHA-256": setup.tides.contentHash,
        Model: "local-model",
        Service: "On this computer",
        "Checked (UTC)": CHECKED,
      });
    }
    expect(rows[0]).toMatchObject({
      Location: "p. 45 · lines 3–12",
      Passage: RECORD_PASSAGE,
      Covered: "",
      Uncovered: "",
      "Documents to choose from": "",
      "Nearby Location": "",
      "Passage nearby": "",
    });
    expect(rows[1]).toMatchObject({
      Location: "p. 3",
      Passage: "The first part is on the cited page.",
      Covered: "The first part",
      Uncovered: "The second part",
    });
    expect(rows[2]).toMatchObject({
      Location: "p. 5",
      Passage: "The passage in the resolved candidate.",
      "Documents to choose from": "Tides; <Candidate & Co>",
    });
    expect(rows[3]).toMatchObject({
      Location: "p. 6",
      "Nearby Location": "p. 47 · lines 5–9",
      "Passage nearby": "The point appears nearby instead.",
    });
    expect(rows[3]?.Passage).toBe(
      `'=HYPERLINK("https://example.invalid"), said "them",\nand more.`,
    );
  });

  test("translates the record-cite heading, columns, outcomes and page lines into Chinese without changing the existing counts", async () => {
    const setup = await setUp();
    await writeRecordCites(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(summary.get("句子")).toBe("有依据 1");
    expect(summary.get("引用")).toBe("无");
    expect(summary.get("记录引用")).toBe("有依据 1; 部分有依据 1; 选择文档 1; 未找到 1");
    expect(summary.get("AI 模型")).toBe("local-model（在这台电脑上），1 次句子核对");
    const rows = recordCiteRowsOf(csv, "记录引用（");
    expect(rows.map((row) => row.核对结果)).toEqual(["有依据", "部分有依据", "选择文档", "未找到"]);
    expect(rows[0]).toMatchObject({
      记录引用: "Smith Dep. 45:3–12",
      位置: "第 45 页 · 第 3–12 行",
      段落: RECORD_PASSAGE,
      "核对时间（UTC）": CHECKED,
    });
    expect(rows[1]).toMatchObject({
      有依据的部分: "The first part",
      无依据的部分: "The second part",
    });
    expect(rows[3]).toMatchObject({
      附近位置: "第 47 页 · 第 5–9 行",
      附近段落: "The point appears nearby instead.",
    });
  });
});

describe("A person's own check in the check record", () => {
  // protects=a Citation the User marked Checked by me is listed with their name and when, apart from IncarnaMind's result, and as changed once its sentence changes (#1933); fails_when=the column is empty, says "you", or still says checked after the edit; no_claim=the PDF's layout.
  test("lists who checked a Citation and when, beside IncarnaMind's result, and that it changed since", async () => {
    const setup = await setUp();
    const { client, tides } = setup;
    const cited = { ...citation(tides, "found") };
    cited.attrs = { ...cited.attrs, id: "citation-1" };
    const write = (words: string) =>
      writeMind(client, [paragraph("own", text(words), cited, text("."))]);
    write("The Moon pulls the sea");
    await client.settled();
    addSignOff(client.doc, {
      id: randomUUID(),
      target: { kind: "citation", id: "citation-1" },
      at: "2026-10-16T08:30:00.000Z",
      contentHash: citationSignOffBasis("The Moon pulls the sea\uFFFC.", {
        documentId: tides.id,
        contentHash: tides.contentHash,
        quote: QUOTE,
      }),
      deletedAt: null,
      name: "Ada Lovelace",
      personId: "person-1",
    });
    await client.settled();

    const personOf = async () => {
      const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
      return recordRows(csv).find((row) => row.Kind === "Citation")?.["Checked by a person"];
    };
    expect(await personOf()).toBe("Ada Lovelace · 2026-10-16T08:30:00.000Z");

    write("The Moon pulls every sea");
    await client.settled();
    expect(await personOf()).toBe("Ada Lovelace · 2026-10-16T08:30:00.000Z · changed since");
  });
});

describe("#1933's acceptance: ten Citations, six marked, one edited, then sent", () => {
  // protects=#1933's acceptance criterion, with the edited mark kept as changed: of six Citations the User marked, the one whose sentence was edited shows as changed since, the record lists IncarnaMind's result for all ten and five checked by the person, and History keeps the Note as it was sent; fails_when=a count or the sent version is wrong; no_claim=the Word file's contents.
  test("the record lists five checked by the person, one changed since, every result, and History the export", async () => {
    const setup = await setUp();
    const { core, client, tides, mind, out } = setup;
    const lines = Array.from({ length: 10 }, (_, index) => `Line ${index + 1} cites the tides`);
    const write = (edited: number | null) =>
      writeMind(
        client,
        lines.map((line, index) =>
          paragraph(
            `p${index}`,
            text(index === edited ? `${line} again` : line),
            {
              ...citation(tides, "found"),
              attrs: { ...citation(tides, "found").attrs, id: `c${index}` },
            },
            text("."),
          ),
        ),
      );
    write(null);
    await client.settled();
    for (const index of [0, 1, 2, 3, 4, 5]) {
      addSignOff(client.doc, {
        id: randomUUID(),
        target: { kind: "citation", id: `c${index}` },
        at: "2026-10-16T08:30:00.000Z",
        contentHash: citationSignOffBasis(`${lines[index]}\uFFFC.`, {
          documentId: tides.id,
          contentHash: tides.contentHash,
          quote: QUOTE,
        }),
        deletedAt: null,
        name: "Ada Lovelace",
        personId: "person-1",
      });
    }
    await client.settled();
    write(2);
    await client.settled();
    const sent = await core.saveMindExport(mind.id, { format: "docx" });
    if (sent.status !== "saved") throw new Error(`Not saved: ${sent.status}`);

    const rows = recordRows(
      readFileSync((await saveRecord({ core, mind, out }, "csv")).path, "utf8"),
    ).filter((row) => row.Kind === "Citation");
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.Result === "Quote found")).toBe(true);
    const people = rows.map((row) => row["Checked by a person"]);
    expect(
      people.filter((each) => each === "Ada Lovelace · 2026-10-16T08:30:00.000Z"),
    ).toHaveLength(5);
    expect(people.filter((each) => each?.endsWith("changed since"))).toHaveLength(1);
    expect(people.filter((each) => each === "")).toHaveLength(4);
    const { checkpoints } = await core.listCheckpoints(mind.id);
    expect(checkpoints.find((each) => each.reason === "export")?.file).toBe(sent.file.name);
  });
});

describe("What the check record can't know", () => {
  const sentence = "Spring tides come at new moon.";
  async function checkedBy(setup: Setup, model: Model) {
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(setup.tides, sentence, "supported", model, {
            scope: { folderId: setup.folderId, widened: false },
          }),
        }),
      ),
    ]);
    await setup.client.settled();
  }

  test("a model whose provider was removed since says its service isn't recorded, not that it ran on this computer", async () => {
    const setup = await setUp();
    await checkedBy(setup, setup.haikuModel);
    await setup.core.deleteChatProvider(setup.haikuModel.providerId);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => [row.Model, row.Service])).toEqual([
      ["Claude Haiku 5.5", "Not recorded"],
    ]);
    expect(summaryOf(csv).get("Models")).toBe("Claude Haiku 5.5 (Not recorded), 1 sentence check");

    await setup.core.updateSettings({ user: { language: "zh-CN" } });
    const zh = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(recordRows(zh).map((row) => [row.模型, row.服务])).toEqual([
      ["Claude Haiku 5.5", "未记录"],
    ]);
  });

  test("a check whose mark names no model says so", async () => {
    const setup = await setUp();
    await checkedBy(setup, { providerId: "", modelId: "" });

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => [row.Model, row.Service, row["Checked (UTC)"]])).toEqual([
      ["Not recorded", "", CHECKED],
    ]);
    expect(summaryOf(csv).get("Models")).toBe("Not recorded, 1 sentence check");
  });

  test("a Document deleted since says so where its file and size would be, and its hash stays", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await checkedBy(setup, setup.localModel);
    await setup.core.deleteDocument(setup.tides.id);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");

    const [row] = recordRows(csv);
    expect(row).toMatchObject({
      Document: "Tides",
      File: "Document deleted",
      "Size (bytes)": "",
      "SHA-256": setup.tides.contentHash,
    });
    expect(printed[0]?.body).toContain("File</span> Document deleted ·");

    await setup.core.updateSettings({ user: { language: "zh-CN" } });
    const zh = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(recordRows(zh)[0]?.文件).toBe("文档已删除");
  });

  test("a record cite uses a live name only for the same stable Document id, never another Document with the same content", async () => {
    const setup = await setUp();
    const sources = await createTempDataFolder();
    const [copy] = await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Copy.txt", QUOTE),
    ]);
    if (!copy) throw new Error("The same-content copy was not added.");
    expect(copy.contentHash).toBe(setup.tides.contentHash);
    await writeRecordCites(setup);
    await setup.core.renameDocument(setup.tides.id, "Live Tides");

    const live = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordCiteRowsOf(live).map((row) => row.Document)).toEqual([
      "Live Tides",
      "Live Tides",
      "Live Tides",
      "Live Tides",
    ]);

    await setup.core.deleteDocument(setup.tides.id);
    const deleted = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    const rows = recordCiteRowsOf(deleted);
    expect(rows.map((row) => row.Document)).toEqual([
      "Stored Tides",
      "Stored Tides",
      "Stored Tides",
      "Stored Tides",
    ]);
    expect(rows.map((row) => row.File)).toEqual([
      "Document deleted",
      "Document deleted",
      "Document deleted",
      "Document deleted",
    ]);
    expect(rows.some((row) => row.Document === "Copy" || row.File === "Copy.txt")).toBe(false);
  });

  test("the Documents searched are the ones the checks searched: a Folder, everything, a Folder since deleted, or the Mind's chosen scope, a Linked folder's included", async () => {
    const setup = await setUp();
    const own = { folderId: setup.folderId, widened: false };
    const gone = await setup.core.createLibraryGroup({ name: "Old harbours", description: "" });
    const notes = join(await createTempDataFolder(), "Notes");
    await writeSourceFile(notes, "Holiday.md", "# Holiday\n\nLeave is 25 days.\n");
    await linkAndProcess(setup.core, notes);
    const linked = (await setup.core.listFolders()).find((folder) => folder.name === "Notes");
    if (!linked) throw new Error("The Linked folder has no Folder.");
    const chosen = (scope: Partial<{ folderIds: string[]; documentIds: string[] }>) => ({
      folderId: setup.folderId,
      widened: false,
      chosen: { folderIds: [], tagIds: [], documentIds: [], ...scope },
    });
    const checks = [
      ["Spring tides come at new moon.", own],
      ["Neap tides are weaker.", { folderId: null, widened: true }],
      ["Tidal ranges differ between harbours.", { folderId: gone.id, widened: false }],
      ["High water comes later each day.", chosen({ documentIds: [setup.tides.id] })],
      ["Leave is 25 days.", chosen({ folderIds: [linked.id] })],
    ] as const;
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        ...checks.flatMap(([sentence, scope]) => [
          text(sentence, {
            type: "claimCheck",
            attrs: checked(setup.tides, sentence, "supported", setup.localModel, { scope }),
          }),
          text(" "),
        ]),
      ),
    ]);
    await setup.client.settled();
    await setup.core.deleteLibraryGroup(gone.id);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(summaryOf(csv).get("Documents searched")).toBe(
      "Harbours; All Documents; A deleted Folder; Tides; Notes",
    );
  });

  test("times are in UTC in both formats, with the year", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await checkedBy(setup, setup.localModel);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");

    expect(recordRows(csv)[0]?.["Checked (UTC)"]).toBe(CHECKED);
    expect(printed[0]?.body).toContain("15 Oct 2026, 14:20 UTC");
  });
});

describe("The check record as PDF", () => {
  test("is printed with the summary, each item and a footer saying what it is", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);
    await setup.core.setLocalOnly(true);

    const saved = await saveRecord(setup, "pdf");

    expect(saved.name).toBe("Check record – Harbour notes.pdf");
    expect(readFileSync(saved.path, "utf8")).toBe("%PDF-stand-in");
    const [document] = printed;
    expect(document).toMatchObject({
      language: "en",
      title: "Check record – Harbour notes",
      notes: [],
      footer:
        "This record lists what IncarnaMind checked and how. “Quote found” means the quoted words are on that page; it doesn’t mean they support the sentence.",
    });
    const body = document?.body ?? "";
    const sha256 = createHash("sha256").update(readFileSync(setup.file)).digest("hex");
    expect(body).toContain("Check record: Harbour notes");
    expect(body).toContain("16 Oct 2026, 09:00 UTC");
    expect(body).toContain("<div>Harbours</div><div>All Documents</div>");
    expect(body).toContain(
      '<th scope="row">“Keep everything on this computer” when exported</th><td><div>On</div></td>',
    );
    expect(body).toContain(
      "<div>Claude Haiku 5.5 (Anthropic), 1 sentence check</div><div>local-model (On this computer), 3 sentence checks</div>",
    );
    expect(body).toContain("Sentences checked against the Documents (5)");
    expect(body).toContain("Citations (3)");
    for (const sentence of [
      "Spring tides come at new moon.",
      "Penguins nest on the harbour cliffs.",
      "Their report says tides follow the Moon.",
    ]) {
      expect(body).toContain(sentence);
    }
    expect(body).toContain(
      "Checked by</span> Claude Haiku 5.5 (Anthropic) · 15 Oct 2026, 14:20 UTC",
    );
    expect(body).toContain("Checked by</span> IncarnaMind (On this computer)</p>");
    expect(body).toContain(
      `<code class="record-hash">${sha256.slice(0, 4)}…${sha256.slice(-4)}</code>`,
    );
    expect(body).not.toContain(sha256);
    expect(body).toContain("Contradicted</b> · Sentence · Someone else’s text");
    expect(body).toContain("Quote not found</b> · Citation · AI text");
    expect(body.match(/class="record-shape"/g)).toHaveLength(8);
  });

  test("shows the Mind's words as text: markup in a sentence or a quote is escaped", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const sentence = "<img src=x onerror=alert(1)> is not a picture.";
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(setup.tides, sentence, "supported", setup.localModel),
        }),
      ),
    ]);
    await setup.client.settled();

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).not.toContain("<img");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt; is not a picture.");
  });

  test("lists record cites as their own PDF items, escapes their text, keeps full hashes and separates nearby evidence", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeRecordCites(setup);

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).toContain("Sentences checked against the Documents (1)");
    expect(body).toContain("Citations (0)");
    expect(body).toContain("Record cites (4)");
    expect(body).toContain("Supported 1 · Partly 1 · Choose a Document 1 · Not found 1");
    expect(body).toContain(setup.tides.contentHash);
    expect(body).not.toContain("<img");
    expect(body).toContain(
      "Supported &lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot; text.",
    );
    expect(body).toContain("Partly</b> · Record cite · Your text");
    expect(body).toContain("Choose a Document</b> · Record cite · Your text");
    expect(body).toContain("Not found</b> · Record cite · Your text");
    expect(body).toContain("Covered</span> The first part");
    expect(body).toContain("Uncovered</span> The second part");
    expect(body).toContain("Documents to choose from</span> Tides, &lt;Candidate &amp; Co&gt;");
    expect(body).toContain("Nearby Location</span> p. 47 · lines 5–9");
    expect(body).toContain("Passage nearby</span> “The point appears nearby instead.”");
    expect(body).toContain("p. 45 · lines 3–12");
    expect(body.match(/class="record-shape"/g)).toHaveLength(5);
    expect(body.match(/15 Oct 2026, 14:20 UTC/g)).toHaveLength(5);
    const rawOrder = ["Smith Dep. 45:3–12", "Ex. 7 at 3", "ECF No. 41 at 5", "Dkt. 41 at 6"];
    const positions = rawOrder.map((raw) => body.indexOf(raw));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  test("in Chinese, the PDF's record-cite words, outcomes and page lines are Chinese", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeRecordCites(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).toContain("记录引用（4）");
    expect(body).toContain("有依据 1 · 部分有依据 1 · 选择文档 1 · 未找到 1");
    expect(body).toContain("部分有依据</b> · 记录引用 · 你写的文字");
    expect(body).toContain("选择文档</b> · 记录引用 · 你写的文字");
    expect(body).toContain("未找到</b> · 记录引用 · 你写的文字");
    expect(body).toContain("第 45 页 · 第 3–12 行");
    expect(body).toContain("附近位置</span> 第 47 页 · 第 5–9 行");
    expect(body).toContain("有依据的部分</span> The first part");
    expect(body).toContain("无依据的部分</span> The second part");
  });

  test("in Chinese, the PDF's words and footer are Chinese", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    await saveRecord(setup, "pdf");

    expect(printed[0]).toMatchObject({
      language: "zh-CN",
      title: "核对记录 – Harbour notes",
      footer:
        "本记录列出 IncarnaMind 核对了什么、怎样核对。“找到引文”只说明引文的文字在那一页上，不说明它支持这句话。",
    });
    expect(printed[0]?.body).toContain("核对记录：Harbour notes");
    expect(printed[0]?.body).toContain("对照文档核对的句子（5）");
    expect(printed[0]?.body).toContain("核对方式</span> IncarnaMind（在这台电脑上）</p>");
    expect(printed[0]?.body).toContain("2026年10月15日 14:20 UTC");
  });

  test("a sentence no check ran for lists no model and no time", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    const refused = body.slice(body.indexOf("Nobody would say."));
    expect(refused.slice(0, refused.indexOf("</div>"))).not.toContain("Checked by");
  });
});

describe("Saving a check record", () => {
  test("writes the PDF and the CSV side by side under one name, and says so in one result", async () => {
    const { printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);

    const saved = await setup.core.saveCheckRecord(setup.mind.id);

    expect(saved).toMatchObject({
      status: "saved",
      file: { name: "Check record – Harbour notes.pdf", defaulted: false },
      withCsv: true,
      failures: [],
    });
    expect(readdirSync(setup.out).sort()).toEqual([
      "Check record – Harbour notes.csv",
      "Check record – Harbour notes.pdf",
    ]);

    const second = await setup.core.saveCheckRecord(setup.mind.id);
    expect(second).toMatchObject({ file: { name: "Check record – Harbour notes 2.pdf" } });
    expect(readdirSync(setup.out).sort()).toEqual([
      "Check record – Harbour notes 2.csv",
      "Check record – Harbour notes 2.pdf",
      "Check record – Harbour notes.csv",
      "Check record – Harbour notes.pdf",
    ]);
  });

  test("a copy with no printer, or a printer that fails, keeps the CSV and says the PDF wasn't saved and why", async () => {
    const bare = await setUp();

    const without = await bare.core.saveCheckRecord(bare.mind.id);

    expect(without).toMatchObject({
      status: "saved",
      file: { name: "Check record – Harbour notes.csv" },
      withCsv: false,
      failures: [
        {
          format: "pdf",
          message: "This copy of IncarnaMind can’t make PDFs.",
          wording: { key: "error.checkRecord.noPdf" },
        },
      ],
    });
    expect(readdirSync(bare.out)).toEqual(["Check record – Harbour notes.csv"]);

    const broken = await setUp({
      printer: {
        print: async () => {
          throw new Error("The PDF took too long to lay out.");
        },
      },
    });
    const failed = await broken.core.saveCheckRecord(broken.mind.id);
    expect(failed).toMatchObject({
      withCsv: false,
      failures: [
        {
          format: "pdf",
          message: "Couldn’t lay out the PDF.",
          wording: { key: "error.pdf.notLaidOut" },
        },
      ],
    });
    expect(readdirSync(broken.out)).toEqual(["Check record – Harbour notes.csv"]);
  });

  test("a Mind that isn't there is refused, and the Mind it is of is left as it was", async () => {
    const setup = await setUp({ printer: fakePrinter().printer });
    await writeNotes(setup);
    const before = (await setup.core.openMind(setup.mind.id)).state;

    await setup.core.saveCheckRecord(setup.mind.id);
    await expect(setup.core.saveCheckRecord(randomUUID())).rejects.toThrow();

    expect((await setup.core.openMind(setup.mind.id)).state).toEqual(before);
  });
});

test.each(["paragraph", "blockquote"])(
  "waiting %s Citations and part receipts stay out of the check record until accepted",
  async (kind) => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const words = "The Moon pulls the sea.";
    const check = checked(tides, words, "supported", localModel);
    if (!check.evidence) throw new Error("Missing receipt fixture.");
    check.parts = [
      {
        ...pendingPart({ span: { start: 0, end: words.length }, kind: "fact" }),
        verdict: "supported",
        evidence: [{ ...check.evidence, id: "waiting-receipt" }],
      },
    ];
    const inline = citation(tides, "found");
    const waiting = paragraph(
      "waiting",
      text(words.slice(0, -1), { type: "claimCheck", attrs: check }),
      { ...inline, attrs: { ...inline.attrs, id: "waiting-inline" } },
      text(".", { type: "claimCheck", attrs: check }),
    );
    writeMind(client, [
      kind === "blockquote" ? { type: kind, content: [waiting] } : waiting,
      paragraph(
        "accepted",
        text("Accepted "),
        { ...inline, attrs: { ...inline.attrs, id: "accepted-inline" } },
        text("."),
      ),
    ]);
    const top = client.blocks.toArray()[0];
    if (!(top instanceof Y.XmlElement)) throw new Error("Missing proposed block.");
    setProposal(top, { id: "change", request: "request", kind: "insert" });
    await client.settled();
    const citations = async () =>
      recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8")).filter(
        (row) => row.Kind === "Citation",
      );
    const visible = await citations();
    expect(visible).toHaveLength(1);
    expect(visible[0]?.Sentence).toContain("Accepted");
    top.removeAttribute(PROPOSAL_ATTRIBUTE);
    await client.settled();
    const accepted = await citations();
    expect(accepted).toHaveLength(3);
    expect(accepted.filter((row) => row.Sentence === words)).toHaveLength(2);
  },
);

describe("A sentence whose parts were judged on different models", () => {
  const SPLIT = "Spring tides come at new moon and neap tides at half moon.";
  const FIRST = "Spring tides come at new moon";
  const LATER = "2026-10-15T15:05:00.000Z";

  async function writeSplit(setup: Setup) {
    const sentence = checked(setup.tides, SPLIT, "supported", setup.haikuModel, {
      checkedAt: LATER,
    });
    const judged = (start: number, end: number, by: Model, at: string) => ({
      ...pendingPart({ span: { start, end }, kind: "fact" }),
      verdict: "supported" as const,
      evidence: sentence.evidence ? [sentence.evidence] : [],
      decidingEvidence: 0,
      ...by,
      checkedAt: at,
    });
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(SPLIT, {
          type: "claimCheck",
          attrs: {
            ...sentence,
            parts: [
              judged(0, FIRST.length, setup.localModel, CHECKED),
              judged(FIRST.length + 5, SPLIT.length - 1, setup.haikuModel, LATER),
            ],
          },
        }),
      ),
    ]);
    await setup.client.settled();
  }

  // protects=the record keeps each part's own model and time, oldest first, where a sentence's parts were judged on different models, and counts the sentence once for each model (#1667); fails_when=the record names only the sentence's latest model and time; no_claim=how parts come to differ, which the check's own tests show.
  test("the CSV lists each part's model, service and time, in the same order", async () => {
    const setup = await setUp();
    await writeSplit(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const row = recordRows(csv).find((each) => each.Sentence === SPLIT);
    expect(row).toMatchObject({
      Model: "local-model; Claude Haiku 5.5",
      Service: "On this computer; Anthropic",
      "Checked (UTC)": `${CHECKED}; ${LATER}`,
    });
    expect(summaryOf(csv).get("Models")).toBe(
      "Claude Haiku 5.5 (Anthropic), 1 sentence check; local-model (On this computer), 1 sentence check",
    );
  });

  test.each([
    [
      "en",
      "Checked by</span> local-model (On this computer) · 15 Oct 2026, 14:20 UTC</p>",
      "Checked by</span> Claude Haiku 5.5 (Anthropic) · 15 Oct 2026, 15:05 UTC</p>",
    ],
    [
      "zh-CN",
      "核对方式</span> local-model（在这台电脑上） · 2026年10月15日 14:20 UTC</p>",
      "核对方式</span> Claude Haiku 5.5（Anthropic） · 2026年10月15日 15:05 UTC</p>",
    ],
  ] as const)(
    "the PDF names each part's checker with its own time (%s)",
    async (language, first, second) => {
      const { printed, printer } = fakePrinter();
      const setup = await setUp({ printer });
      await writeSplit(setup);
      await setup.core.updateSettings({ user: { language } });

      await saveRecord(setup, "pdf");

      const body = printed[0]?.body ?? "";
      expect(body).toContain(first);
      expect(body).toContain(second);
      expect(body.indexOf(first)).toBeLessThan(body.indexOf(second));
    },
  );
});

// protects=readRecord strips says, evidence, judgedOn and toCite whenever a mark is stale for an outside reader (`reach != null`), even when the deciding evidence is an in-scope Document (#2525); fails_when=staleForReach stops clearing prior explanation or evidence for an agent reader
test("readRecord strips prior explanation and evidence when a check is stale for an outside reader", async () => {
  const setup = await setUp();
  const { client, tides, localModel } = setup;
  const sentence = "Spring tides come at new moon across 2 Documents.";
  const evidence = {
    passageId: "passage-1",
    documentId: tides.id,
    documentName: "Tides",
    contentHash: tides.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: QUOTE,
    check: "found" as const,
    checkReason: null,
  };
  const mark: ClaimCheckAttributes = {
    ...checked(tides, sentence, "supported", localModel),
    says: "Tides says spring tides come at new moon, and the Library holds 2 Documents.",
    evidence,
    versions: [
      { documentId: tides.id, contentHash: tides.contentHash },
      { documentId: LIBRARY_FACTS, contentHash: "old-library-version" },
    ],
    parts: [
      {
        ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
        verdict: "supported",
        says: "Tides says spring tides come at new moon.",
        evidence: [evidence],
        decidingEvidence: 0,
        versions: [
          { documentId: tides.id, contentHash: tides.contentHash },
          { documentId: LIBRARY_FACTS, contentHash: "old-library-version" },
        ],
      },
    ],
  };
  writeMind(client, [paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark }))]);
  await client.settled();

  const docs = await setup.core.listDocuments();
  const read = (reach: ReadonlySet<string> | null, libraryVersion: string | null) =>
    readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId: setup.folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach,
      libraryVersion,
    });

  // For an outside reader whose Library version moved on (or is absent), explanation and evidence are stripped.
  for (const version of ["new-library-version", null]) {
    const [item] = read(new Set([tides.id]), version).sentences;
    expect(item).toMatchObject({
      result: "needsRecheck",
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
    });
  }

  // For the User (`reach: null`), the same version mismatch still flags needsRecheck while keeping the record's prior evidence.
  const [forUser] = read(null, "new-library-version").sentences;
  expect(forUser?.result).toBe("needsRecheck");
  expect(forUser?.says).toContain("Tides says");
});

describe("Per-sentence check record across outside and app checks (#3973)", () => {
  const TIDE_A = "Spring tides happen at new moon and raise harbour levels by 2.4 metres.";
  const TIDE_B = "Neap tides occur at quarter moon and raise levels by 0.9 metres.";

  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=every verdict from an outside check (report_check) and from the app's own check (checkSentences) exports its card verdict word (Overstated, Partly supported, Not found, Writer's own view, Contradicted, Supported, Not checked), its Passage(s) including further Passages, and its reason for every verdict except Supported (which hides "What it says" even on older marks), in both CSV and rendered HTML, in English and Chinese (#3973); fails_when=unsupported/overstated/partly-supported/own-view marks drop their reason or Passage, Supported shows "What it says", Not checked drops its reason, or further Passages are omitted.
  test("exports every verdict from an outside check and the app's own check cell by cell in CSV and PDF", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();

    const appSupported = "Spring tides happen at new moon.";
    const appOverstated = "Spring tides flood every berth by 2.4 metres.";
    const appPartly = "Spring tides happen at new moon and stop ferries.";
    const appNotFound = "Dolphins swim past the breakwater daily.";
    const appContradicted = "Neap tides raise harbour levels by 5 metres.";
    const appOwnView = "The harbour board should dredge the north basin.";
    const appNotChecked = "Winter gales arrive without warning.";

    const plans: Record<string, Plan> = {
      [appSupported]: {
        verdict: "supported",
        quote: TIDE_A,
        says: "Tides A states spring tides happen at new moon.",
      },
      [appOverstated]: {
        verdict: "overstated",
        quote: TIDE_A,
        says: "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      },
      [appPartly]: {
        verdict: "partly supported",
        quote: TIDE_A,
        says: "Tides A states new moon spring tides, but does not mention stopping ferries.",
      },
      [appNotFound]: {
        verdict: "not found",
        says: "No Document mentions dolphins by the breakwater.",
      },
      [appContradicted]: {
        verdict: "contradicted",
        quote: TIDE_B,
        says: "Tides B states neap tides raise levels by 0.9 metres, not 5 metres.",
      },
      [appOwnView]: {
        verdict: "own view",
        quote: TIDE_A,
        says: "A recommendation; Tides A notes the 2.4-metre tidal rise.",
      },
      [appNotChecked]: { reply: { text: "Unable to decide." } },
    };

    const { core } = await startAgentsCore(checkingModel(plans), {
      now: manualClock(NOW).now,
      printer,
    });
    const fileA = await writeSourceFile(sources, "TidesA.txt", TIDE_A);
    const fileB = await writeSourceFile(sources, "TidesB.txt", TIDE_B);
    const [docA, docB] = (await addAndProcess(core, [fileA, fileB])) as [Document, Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing default local provider");
    const appModelId = "local-model";
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(docA.id, folder.id);
    await core.assignDocumentGroup(docB.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const cite = async (docId: string, quote: string): Promise<string> => {
      const read = await call<{ passages: { passageId: string }[] }>("read_passages", {
        documentId: docId,
      });
      const passageId = read.passages[0]?.passageId;
      if (!passageId) throw new Error("Missing passage");
      const minted = await call<{ citations: { cite: string | null }[] }>("cite", {
        citations: [{ passageId, quote }],
      });
      const token = minted.citations[0]?.cite;
      if (!token) throw new Error(`Could not cite ${quote}`);
      return token;
    };

    const citeA = await cite(docA.id, TIDE_A);
    const citeB = await cite(docB.id, TIDE_B);

    const outSupported = "Spring tides raise harbour levels by 2.4 metres.";
    const outOverstated = "Both spring and neap tides raise harbour levels above 3 metres.";
    const outPartly = "Neap tides occur at quarter moon and cancel night crossings.";
    const outNotFound = "Seals rest on the outer beacon in July.";
    const outContradicted = "Neap tides raise harbour levels by 9 metres.";
    const outOwnView = "Passengers should expect wider swings at spring tides than at neap tides.";
    const outLibrary = "Your Library holds only weather reports from 2024.";

    const created = await call<{ mindId: string }>("create_mind", {
      title: "All verdicts",
      folderId: folder.id,
      markdown: [
        `${outSupported} ${citeA}`,
        `${outOverstated} ${citeA} ${citeB}`,
        `${outPartly} ${citeB}`,
        outNotFound,
        `${outContradicted} ${citeB}`,
        `${outOwnView} ${citeA} ${citeB}`,
        outLibrary,
      ].join("\n\n"),
    });

    const task = await call<{ task: string; sentences: { n: number; text: string }[] }>(
      "check_mind_yourself",
      { mindId: created.mindId },
    );
    const numOf = (sentence: string) => {
      const found = task.sentences.find((each) => each.text.includes(sentence));
      if (!found) throw new Error(`Missing sentence in task: ${sentence}`);
      return found.n;
    };
    await call("report_check", {
      mindId: created.mindId,
      task: task.task,
      results: [
        {
          n: numOf(outSupported),
          verdict: "supported",
          cites: [citeA],
          explanation: "TidesA states spring tides raise levels by 2.4 metres.",
        },
        {
          n: numOf(outOverstated),
          verdict: "overstated",
          cites: [citeA, citeB],
          otherwise: [citeA, citeB],
          explanation:
            "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
        },
        {
          n: numOf(outPartly),
          verdict: "partly supported",
          cites: [citeB],
          explanation:
            "TidesB states quarter moon neap tides, but says nothing about night crossings.",
        },
        {
          n: numOf(outNotFound),
          verdict: "not found",
          cites: [],
          explanation: "Neither Document mentions seals on the outer beacon.",
        },
        {
          n: numOf(outContradicted),
          verdict: "contradicted",
          cites: [citeB],
          otherwise: [citeB],
          explanation: "TidesB states 0.9 metres, not 9 metres.",
        },
        {
          n: numOf(outOwnView),
          verdict: "own view",
          cites: [citeA, citeB],
          explanation: "Guidance for passengers drawing on the 2.4 m and 0.9 m tidal rises.",
        },
        {
          n: numOf(outLibrary),
          verdict: "library unsettled",
          cites: [],
          explanation: "Library lists do not show what the Documents cover.",
        },
      ],
    });

    // Append sentences checked by the app's own check on the same Note.
    const client = await connectToMind(core, created.mindId);
    const appSentences = [
      appSupported,
      appOverstated,
      appPartly,
      appNotFound,
      appContradicted,
      appOwnView,
      appNotChecked,
    ];
    const startBlock = client.blocks.length;
    client.doc.transact(() => {
      for (const sentence of appSentences) {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", randomUUID());
        const t = new Y.XmlText();
        t.insert(0, sentence);
        p.insert(0, [t]);
        client.blocks.insert(client.blocks.length, [p]);
      }
    });
    await client.settled();

    const blockIds = client.blocks
      .toArray()
      .slice(startBlock)
      .map((node) => (node instanceof Y.XmlElement ? String(node.getAttribute("id")) : ""));
    const checkRes = await core.checkSentences({
      requestId: randomUUID(),
      mindId: created.mindId,
      from: { blockId: blockIds[0] ?? "", offset: 0 },
      to: { blockId: blockIds.at(-1) ?? "", offset: (appSentences.at(-1) ?? "").length },
      action: "check-against-documents",
      model: { providerId: provider.id, modelId: appModelId },
    });
    expect(checkRes.kind).toBe("checked");

    // Verify check_mind returns overstated & partly-supported with reason and Passage, and does not leak unquoted says.
    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        document: string | null;
        quote: string | null;
      }[];
    }>("check_mind", { mindId: created.mindId });
    const claimFor = (sentence: string) =>
      mindChecked.claims.find((each) => each.sentence === sentence);
    // A standing connection's reads are never known, so no agent sees its reasons (#4080).
    expect(claimFor(outOverstated)).toMatchObject({
      result: "overstated",
      says: null,
      document: "TidesA",
      quote: TIDE_A,
    });
    expect(claimFor(outPartly)).toMatchObject({
      result: "partly-supported",
      says: null,
      document: "TidesB",
      quote: TIDE_B,
    });
    expect(claimFor(outNotFound)).toMatchObject({
      result: "not-found",
      says: null,
      document: null,
      quote: null,
    });
    expect(claimFor(appOverstated)).toMatchObject({
      result: "overstated",
      says: "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      document: "TidesA",
      quote: TIDE_A,
    });

    // Export CSV + PDF in English and assert cell by cell.
    const saved = await core.saveCheckRecord(created.mindId);
    expect(saved.status).toBe("saved");
    const csv = readFileSync(join(out, "Check record – All verdicts.csv"), "utf8");
    const allCsvRows = recordRows(csv);
    const rows = allCsvRows.filter((row) => row.Kind === "Sentence");
    const rowFor = (sentence: string) => rows.find((row) => row.Sentence === sentence);
    const rowsFor = (sentence: string) =>
      allCsvRows.filter(
        (row) => row.Sentence === sentence && (row.Kind === "Sentence" || row.Kind === "Passage"),
      );

    // Every Kind=Sentence row matches the summary counts at the top (further Passages never double-count).
    const summarySentenceCount = (summaryOf(csv).get("Sentences") ?? "")
      .split("; ")
      .reduce((total, entry) => total + Number(entry.split(" ").at(-1) ?? 0), 0);
    expect(rows).toHaveLength(summarySentenceCount);
    const overNum = rowFor(outOverstated)?.["Sentence number"];
    expect(Number(overNum)).toBeGreaterThan(0);

    const sizeA = String(statSync(fileA).size);
    const sizeB = String(statSync(fileB).size);
    const shaA = createHash("sha256").update(readFileSync(fileA)).digest("hex");
    const shaB = createHash("sha256").update(readFileSync(fileB)).digest("hex");

    expect(rowFor(outSupported)).toMatchObject({
      Result: "Supported",
      Document: "TidesA",
      File: basename(fileA),
      "Size (bytes)": sizeA,
      "SHA-256": shaA,
      Quote: TIDE_A,
      "What it says": "",
      Model: "Claude Code",
    });
    expect(rowsFor(outOverstated)).toMatchObject([
      {
        Kind: "Sentence",
        Result: "Overstated",
        Document: "TidesA",
        File: basename(fileA),
        "Size (bytes)": sizeA,
        "SHA-256": shaA,
        Quote: TIDE_A,
        "What it says":
          "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
        Model: "Claude Code",
        "Sentence number": overNum,
      },
      {
        Kind: "Passage",
        Sentence: outOverstated,
        Result: "",
        Text: "",
        Document: "TidesB",
        File: basename(fileB),
        "Size (bytes)": sizeB,
        "SHA-256": shaB,
        Quote: TIDE_B,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": overNum,
      },
    ]);
    expect(rowFor(outPartly)).toMatchObject({
      Result: "Partly supported",
      Document: "TidesB",
      File: basename(fileB),
      "Size (bytes)": sizeB,
      "SHA-256": shaB,
      Quote: TIDE_B,
      "What it says":
        "TidesB states quarter moon neap tides, but says nothing about night crossings.",
      Model: "Claude Code",
    });
    expect(rowFor(outNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "Neither Document mentions seals on the outer beacon.",
      Model: "Claude Code",
    });
    expect(rowFor(outContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "TidesB",
      Quote: TIDE_B,
      "What it says": "TidesB states 0.9 metres, not 9 metres.",
      Model: "Claude Code",
    });
    const ownNum = rowFor(outOwnView)?.["Sentence number"];
    expect(rowsFor(outOwnView)).toMatchObject([
      {
        Kind: "Sentence",
        Result: "Writer’s own view",
        Document: "TidesA",
        File: basename(fileA),
        "Size (bytes)": sizeA,
        Quote: TIDE_A,
        "What it says": "Guidance for passengers drawing on the 2.4 m and 0.9 m tidal rises.",
        Model: "Claude Code",
        "Sentence number": ownNum,
      },
      {
        Kind: "Passage",
        Sentence: outOwnView,
        Result: "",
        Text: "",
        Document: "TidesB",
        File: basename(fileB),
        "Size (bytes)": sizeB,
        Quote: TIDE_B,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": ownNum,
      },
    ]);
    expect(rowFor(outLibrary)).toMatchObject({
      Result: "Not checked",
      Document: "",
      Quote: "",
      "What it says": "Only your Library’s counts, names and kinds can be checked.",
      Model: "",
    });

    // App's own check rows on the same Note.
    expect(rowFor(appSupported)).toMatchObject({
      Result: "Supported",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "",
      Model: appModelId,
      Service: "On this computer",
    });
    expect(rowFor(appOverstated)).toMatchObject({
      Result: "Overstated",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      Model: appModelId,
    });
    expect(rowFor(appPartly)).toMatchObject({
      Result: "Partly supported",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says":
        "Tides A states new moon spring tides, but does not mention stopping ferries.",
      Model: appModelId,
    });
    expect(rowFor(appNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "No Document mentions dolphins by the breakwater.",
      Model: appModelId,
    });
    expect(rowFor(appContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "TidesB",
      Quote: TIDE_B,
      "What it says": "Tides B states neap tides raise levels by 0.9 metres, not 5 metres.",
      Model: appModelId,
    });
    expect(rowFor(appOwnView)).toMatchObject({
      Result: "Writer’s own view",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "A recommendation; Tides A notes the 2.4-metre tidal rise.",
      Model: appModelId,
    });
    expect(rowFor(appNotChecked)).toMatchObject({
      Result: "Not checked",
      Document: "",
      Quote: "",
      "What it says": "The model’s reply couldn’t be read.",
      Model: "",
    });

    // Rendered PDF HTML checks: Supported has no "What it says"; Overstated / multi-Passage / Not checked show all details.
    const body = printed[0]?.body ?? "";
    const blockFor = (sentence: string) => {
      const at = body.indexOf(sentence);
      expect(at, `Missing in PDF HTML: ${sentence}`).toBeGreaterThan(-1);
      return body.slice(at, body.indexOf("</div>", at));
    };
    expect(blockFor(outSupported)).not.toContain("What it says");
    expect(blockFor(appSupported)).not.toContain("What it says");
    expect(blockFor(outOverstated)).toContain("Overstated</b>");
    expect(blockFor(outOverstated)).toContain("TidesA");
    expect(blockFor(outOverstated)).toContain("TidesB");
    expect(blockFor(outOverstated)).toContain(
      "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
    );
    expect(blockFor(outPartly)).toContain("Partly supported</b>");
    expect(blockFor(outOwnView)).toContain("Writer’s own view</b>");
    expect(blockFor(outOwnView)).toContain(TIDE_B);
    expect(blockFor(outLibrary)).toContain(
      "Only your Library’s counts, names and kinds can be checked.",
    );

    // Chinese labels & reasons match the card strings.
    await core.updateSettings({ user: { language: "zh-CN" } });
    await core.saveCheckRecord(created.mindId);
    const zhCsv = readFileSync(join(out, "核对记录 – All verdicts.csv"), "utf8");
    const zhAll = recordRows(zhCsv);
    const zhRows = zhAll.filter((row) => row.类型 === "句子");
    const zhFor = (sentence: string) => zhRows.find((row) => row.句子 === sentence);
    expect(zhFor(outSupported)?.核对结果).toBe("有依据");
    expect(zhFor(outSupported)?.文档所述).toBe("");
    expect(zhFor(outOverstated)?.核对结果).toBe("夸大");
    const zhOverPassages = zhAll.filter((row) => row.类型 === "段落" && row.句子 === outOverstated);
    expect(zhOverPassages).toMatchObject([
      {
        类型: "段落",
        句子: outOverstated,
        核对结果: "",
        文档: "TidesB",
        文档所述: "",
        模型: "",
        句子序号: zhFor(outOverstated)?.句子序号,
      },
    ]);
    expect(zhFor(outPartly)?.核对结果).toBe("部分有依据");
    expect(zhFor(outNotFound)?.核对结果).toBe("未找到");
    expect(zhFor(outOwnView)?.核对结果).toBe("作者的判断");
    expect(zhFor(outLibrary)?.核对结果).toBe("未核对");
    expect(zhFor(outLibrary)?.文档所述).toBe("只能核对资料库的数量、名称和类型。");

    await agent.close();
  });

  // protects=a sentence Not checked because its page has no text shows no quote in the record, as its card shows none, while the Document and page stay (#4346); fails_when=the record prints the quote the card hides
  test("shows no quote for a sentence whose page has no text, as its card does", async () => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const sentence = "Spring tides come at new moon.";
    const mark = checked(tides, sentence, "not-checked", localModel, {
      reason: "no-text",
      evidence: {
        passageId: "passage-1",
        documentId: tides.id,
        documentName: "Tides",
        contentHash: tides.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: QUOTE,
        check: "cant-check",
        checkReason: "no-text",
      },
    });
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();
    const record = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: await setup.core.listDocuments(),
      kept: [],
      folderId: setup.folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
    });
    expect(record.sentences[0]).toMatchObject({
      result: "notChecked",
      evidence: { name: "Tides", quote: null },
    });
  });

  // protects=a scan's quote the User confirmed reads behind a Folder wall exactly as a found quote of the same Document does, in the one record the CSV, the record page and an AI read (#4346); fails_when=the confirmed verdict is worked out past the wall and shows more, or less, than a found quote's row
  test("reads a confirmed scan quote behind a wall as it reads a found quote", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const plain = checked(tides, "Spring tides come at new moon.", "supported", localModel);
    if (!plain.evidence) throw new Error("No found quote.");
    const confirmed = checked(
      tides,
      "Spring tides come at the new moon.",
      "not-checked",
      localModel,
      {
        reason: "unsure-word",
        detail: "new",
        evidence: {
          ...plain.evidence,
          check: "cant-check",
          checkReason: "unsure-word",
          unsure: ["new"],
          pageChecked: true,
        },
        given: {
          verdict: "supported",
          says: plain.says,
          unsupported: null,
          calculation: null,
          found: [],
        },
      },
    );
    writeMind(client, [
      paragraph(randomUUID(), text(plain.text, { type: "claimCheck", attrs: plain })),
      paragraph(randomUUID(), text(confirmed.text, { type: "claimCheck", attrs: confirmed })),
    ]);
    await client.settled();
    const walled = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: await setup.core.listDocuments(),
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: (id) => (id === tides.id ? "Private Folder" : null),
    });
    const [found, held] = walled.sentences;
    expect(held).toEqual({ ...found, text: confirmed.text });
    expect(found).toMatchObject({
      result: "supported",
      says: null,
      evidence: { name: "Kept inside Private Folder", quote: null },
    });
  });

  // protects=every Passage (primary and further Passages) in a check record is gated by reach and walling so a reader never sees a Passage they could not open in the app (#3973); fails_when=moreEvidence leaks a Passage outside reach or inside a walled Folder.
  test("never includes a further Passage outside reach or inside a walled Folder", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const sources = await createTempDataFolder();
    const [walledDoc] = (await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Secret.txt", "Private harbour revenue was £9 million."),
    ])) as [Document];
    const sentence = "Harbour tides and revenue moved together.";
    const citeOpen = {
      passageId: "p-open",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const citeWalled = {
      passageId: "p-walled",
      documentId: walledDoc.id,
      documentName: "Secret",
      contentHash: walledDoc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue was £9 million.",
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Documents do not link tides and revenue.",
          covered: null,
          uncovered: null,
          found: true,
          quoted: citeOpen,
        },
        versions: [
          { documentId: tides.id, contentHash: tides.contentHash },
          { documentId: walledDoc.id, contentHash: walledDoc.contentHash },
        ],
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeOpen, citeWalled],
            restsOnEveryQuote: true,
            unsupported: {
              word: "overstated",
              reason: "Documents do not link tides and revenue.",
              covered: null,
              uncovered: null,
              found: true,
              quoted: citeOpen,
            },
            versions: [
              { documentId: tides.id, contentHash: tides.contentHash },
              { documentId: walledDoc.id, contentHash: walledDoc.contentHash },
            ],
          },
        ],
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const docs = await setup.core.listDocuments();
    // 1. Reader with reach excluding walledDoc: staleForReach clears everything.
    const restricted = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: new Set([tides.id]),
    });
    expect(restricted.sentences[0]).toMatchObject({
      result: "needsRecheck",
      says: null,
      evidence: null,
      judgedOn: null,
    });
    expect(restricted.sentences[0]?.moreEvidence).toBeUndefined();

    // 2. Reader where walledDoc is keptInside another Folder: Tides stays shown, a withheld
    //    Passage row notes the walled Folder, and the stored explanation is withheld.
    const walled = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: (id) => (id === walledDoc.id ? "Private Folder" : null),
    });
    expect(walled.sentences[0]?.evidence?.name).toBe("Tides");
    expect(walled.sentences[0]?.moreEvidence).toEqual([
      {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    ]);
    expect(walled.sentences[0]?.says).toBeNull();
  });

  // protects=older stored claimCheck marks written before parts/unsupported.word existed still export cleanly without error, keeping Contradicted/Not found text intact while hiding "What it says" on Supported marks (#3973); fails_when=missing newer fields crash or change older Contradicted/Not found rows, or an older Supported mark leaks its stored "says" line.
  test("exports older stored marks without newer fields cleanly while hiding What it says on Supported", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, client, tides, localModel, out, mind } = setup;
    const oldSupported = "Spring tides arrive at new moon.";
    const oldContradicted = "Neap tides happen at full moon.";
    const oldNotFound = "Fog closes the outer bar every Friday.";

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(oldSupported, {
          type: "claimCheck",
          attrs: checked(tides, oldSupported, "supported", localModel, {
            says: "Old stored note confirming spring tides.",
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(oldContradicted, {
          type: "claimCheck",
          attrs: checked(tides, oldContradicted, "contradicted", localModel, {
            says: "Tides says spring tides happen at new moon.",
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(oldNotFound, {
          type: "claimCheck",
          attrs: checked(tides, oldNotFound, "unsupported", localModel, {
            evidence: null,
            says: null,
          }),
        }),
      ),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csv = readFileSync(join(out, "Check record – Harbour notes.csv"), "utf8");
    const rows = recordRows(csv).filter((row) => row.Kind === "Sentence");
    const rowFor = (sentence: string) => rows.find((row) => row.Sentence === sentence);

    expect(rowFor(oldSupported)).toMatchObject({
      Result: "Supported",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    expect(rowFor(oldContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "Tides says spring tides happen at new moon.",
    });
    expect(rowFor(oldNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "",
    });
    const body = printed[0]?.body ?? "";
    expect(body).not.toContain("Old stored note confirming spring tides.");
    expect(body).toContain("Tides says spring tides happen at new moon.");
  });

  // protects=a two-part sentence's head carries the card's own head verdict word from check.unsupported (never borrowing a child part's word), each part exports its own Part row with its own word, reason and Passage, and check_mind returns the head word with a reach-gated parts list (#3973); fails_when=head verdict word is pulled from part B, part reasons cross to the head, or check_mind returns "overstated" at the head instead of parts.
  test("multi-part sentence uses the card's head word and exports each part on its own row and in check_mind", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
    const [tides] = (await addAndProcess(core, [file])) as [Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(tides.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const partA = "Dolphins pass the breakwater";
    const partB = "spring tides flood every berth";
    const sentence = `${partA} and ${partB}.`;
    const created = await call<{ mindId: string }>("create_mind", {
      title: "Two parts",
      folderId: folder.id,
      markdown: sentence,
    });
    const tidesEvidence = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId: folder.id, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "not-found",
          reason: "No Document mentions dolphins.",
          covered: null,
          uncovered: null,
          found: true,
        },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: partA.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [],
            unsupported: {
              word: "not-found",
              reason: "No Document mentions dolphins.",
              covered: null,
              uncovered: null,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: partA.length + 5, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "unsupported",
            evidence: [tidesEvidence],
            unsupported: {
              word: "overstated",
              reason: "Tides says spring tides happen at new moon, not that every berth floods.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    const client = await connectToMind(core, created.mindId);
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(created.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
    const csv = readFileSync(join(out, csvName), "utf8");
    const rows = recordRows(csv);
    expect(rows.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(rows.filter((row) => row.Kind === "Part")).toHaveLength(2);
    expect(rows).toMatchObject([
      {
        Kind: "Sentence",
        Sentence: sentence,
        Result: "Unsupported",
        Document: "",
        Quote: "",
        "What it says": "",
        "Sentence number": "1",
      },
      {
        Kind: "Part",
        Sentence: partA,
        Result: "Not found",
        Document: "",
        Quote: "",
        "What it says": "No Document mentions dolphins.",
        "Sentence number": "1",
      },
      {
        Kind: "Part",
        Sentence: partB,
        Result: "Overstated",
        Document: "Tides",
        Quote: QUOTE,
        "What it says": "Tides says spring tides happen at new moon, not that every berth floods.",
        "Sentence number": "1",
      },
    ]);
    expect(summaryOf(csv).get("Sentences")).toBe("Unsupported 1");

    // A part resting on two Passages writes Kind="Passage" for the second Passage so Part counts stay exact.
    const secondEvidence = {
      ...tidesEvidence,
      passageId: "p-2",
      quote: "Neap tides happen at quarter moon.",
    };
    const twoPassagePartMark: ClaimCheckAttributes = {
      ...mark,
      parts: [
        ...(mark.parts ?? []).slice(0, 1),
        ...(mark.parts?.[1]
          ? [{ ...mark.parts[1], evidence: [tidesEvidence, secondEvidence] }]
          : []),
      ],
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: twoPassagePartMark })),
    ]);
    await client.settled();
    const savedTwo = await core.saveCheckRecord(created.mindId);
    if (savedTwo.status !== "saved") throw new Error(`Not saved: ${savedTwo.status}`);
    const csvTwo = readFileSync(
      join(out, `${savedTwo.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const rowsTwo = recordRows(csvTwo);
    expect(rowsTwo.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(rowsTwo.filter((row) => row.Kind === "Part")).toHaveLength(2);
    expect(rowsTwo.filter((row) => row.Kind === "Passage")).toMatchObject([
      {
        Kind: "Passage",
        Sentence: partB,
        Result: "",
        Document: "Tides",
        Quote: "Neap tides happen at quarter moon.",
        "What it says": "",
        Model: "",
        "Sentence number": "1",
      },
    ]);

    const body = printed[0]?.body ?? "";
    expect(body).toContain("Unsupported</b> · Sentence");
    expect(body).toContain("Not found</b> · Part");
    expect(body).toContain("Overstated</b> · Part");

    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        document: string | null;
        parts?: { word: string; says: string | null; document: string | null }[];
      }[];
    }>("check_mind", { mindId: created.mindId });
    expect(mindChecked.claims).toEqual([
      expect.objectContaining({
        sentence,
        result: "unsupported",
        says: null,
        document: null,
        parts: [
          { word: "not-found", says: null, document: null },
          {
            word: "overstated",
            says: "Tides says spring tides happen at new moon, not that every berth floods.",
            document: "Tides",
          },
        ],
      }),
    ]);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhSaved = await core.saveCheckRecord(created.mindId);
    if (zhSaved.status !== "saved") throw new Error(`Not saved: ${zhSaved.status}`);
    const zhCsv = readFileSync(
      join(out, `${zhSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(recordRows(zhCsv).map((row) => [row.类型, row.核对结果, row.句子序号])).toEqual([
      ["句子", "无依据", "1"],
      ["部分", "未找到", "1"],
      ["部分", "夸大", "1"],
      ["段落", "", "1"],
    ]);

    await agent.close();
  });

  // protects=a supported part's workedOut line never crosses to the sentence head, to another unsupported part, or to check_mind (#3973); fails_when=workedOut from part A appears under "What it says" on the head, on part B, or in check_mind.
  test("a supported part's workedOut never crosses to the head or an unsupported part", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
    const [tides] = (await addAndProcess(core, [file])) as [Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(tides.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const partA = "Spring tides come at new moon";
    const partB = "whales sing in the harbour";
    const sentence = `${partA} and ${partB}.`;
    const created = await call<{ mindId: string }>("create_mind", {
      title: "No cross reason",
      folderId: folder.id,
      markdown: sentence,
    });
    const tidesEvidence = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId: folder.id, widened: false },
        evidence: null,
        says: null,
        unsupported: { reason: null, covered: null, uncovered: null, found: true },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: partA.length }, kind: "fact" }),
            verdict: "supported",
            evidence: [tidesEvidence],
            workedOut: "Working of part A only.",
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: partA.length + 5, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "unsupported",
            evidence: [],
            unsupported: { reason: null, covered: null, uncovered: null, found: true },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    const client = await connectToMind(core, created.mindId);
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(created.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(
      join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const rows = recordRows(csv);
    expect(rows).toMatchObject([
      { Kind: "Sentence", Sentence: sentence, Result: "Unsupported", "What it says": "" },
      { Kind: "Part", Sentence: partA, Result: "Supported", Document: "Tides", "What it says": "" },
      { Kind: "Part", Sentence: partB, Result: "Unsupported", Document: "", "What it says": "" },
    ]);
    expect(csv).not.toContain("Working of part A only.");
    expect(printed[0]?.body ?? "").not.toContain("Working of part A only.");

    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        parts?: { word: string; says: string | null; document: string | null }[];
      }[];
    }>("check_mind", { mindId: created.mindId });
    expect(mindChecked.claims).toEqual([
      expect.objectContaining({
        sentence,
        result: "unsupported",
        says: null,
        parts: [
          { word: "supported", says: null, document: "Tides" },
          { word: "unsupported", says: null, document: null },
        ],
      }),
    ]);

    await agent.close();
  });

  // protects=multiple Passages under one sentence or part export as separate CSV rows with numeric sizes and lossless fields even when file names and quotes contain "; " (#3973); fails_when=csv.ts joins multiple Passages with "; ".
  test("exports multiple Passages as separate CSV rows without joining on semicolons", async () => {
    const setup = await setUp({ printer: fakePrinter().printer });
    const sources = await createTempDataFolder();
    const gullsQuote = "Gulls nest on the west cliff; terns nest on the spit.";
    const gullsFile = await writeSourceFile(sources, "Gulls; Terns.txt", gullsQuote);
    const [gulls] = (await addAndProcess(setup.core, [gullsFile])) as [Document];
    const sentence = "Seabirds nest around the harbour during spring tides.";
    const citeGulls = {
      passageId: "p-gulls",
      documentId: gulls.id,
      documentName: "Gulls; Terns",
      contentHash: gulls.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: gullsQuote,
      check: "found" as const,
      checkReason: null,
    };
    const citeTides = {
      passageId: "p-tides",
      documentId: setup.tides.id,
      documentName: "Tides",
      contentHash: setup.tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(gulls, sentence, "unsupported", setup.localModel, {
        scope: { folderId: setup.folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Neither Document links seabird nesting to spring tides.",
          covered: null,
          uncovered: null,
          found: true,
        },
        versions: [
          { documentId: gulls.id, contentHash: gulls.contentHash },
          { documentId: setup.tides.id, contentHash: setup.tides.contentHash },
        ],
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeGulls, citeTides],
            restsOnEveryQuote: true,
            unsupported: {
              word: "overstated",
              reason: "Neither Document links seabird nesting to spring tides.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [
              { documentId: gulls.id, contentHash: gulls.contentHash },
              { documentId: setup.tides.id, contentHash: setup.tides.contentHash },
            ],
          },
        ],
      }),
    };
    writeMind(setup.client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await setup.client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    const rows = recordRows(csv);
    expect(rows.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(summaryOf(csv).get("Sentences")).toBe("Overstated 1");
    expect(rows).toMatchObject([
      {
        Kind: "Sentence",
        Sentence: sentence,
        Result: "Overstated",
        Document: "Gulls; Terns",
        File: "Gulls; Terns.txt",
        "Size (bytes)": String(statSync(gullsFile).size),
        Quote: gullsQuote,
        "What it says": "Neither Document links seabird nesting to spring tides.",
        Model: "local-model",
        "Sentence number": "1",
      },
      {
        Kind: "Passage",
        Sentence: sentence,
        Result: "",
        Text: "",
        Document: "Tides",
        File: basename(setup.file),
        "Size (bytes)": String(statSync(setup.file).size),
        Quote: QUOTE,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": "1",
      },
    ]);
  });

  // protects=needsRecheck (deleted/changed Document) and changed (edited sentence) stay on check.evidence and check.says only with no fallback to part Passages or reasons and no Part rows (#3973); fails_when=stale or edited sentences pull Passages or reasons from parts.
  test("needsRecheck and changed stay on check.evidence and check.says with no fallback or part rows", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const staleSentence = "Harbour tides flood the pier and close the road.";
    const editedBefore = "Spring tides reach three metres and flood the quay.";
    const editedAfter = "Spring tides reach four metres and flood the quay.";
    const citeTides = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const makeMark = (textValue: string): ClaimCheckAttributes => {
      const splitAt = textValue.indexOf(" and ");
      return {
        ...checked(tides, textValue, "unsupported", localModel, {
          scope: { folderId, widened: false },
          evidence: null,
          says: null,
          unsupported: {
            word: "partly-supported",
            reason: "Old part reason that should not show on stale check.",
            covered: "Spring tides",
            uncovered: "flood the pier",
            found: true,
            quoted: citeTides,
          },
          parts: [
            {
              ...pendingPart({ span: { start: 0, end: splitAt }, kind: "fact" }),
              verdict: "unsupported",
              evidence: [],
              unsupported: {
                word: "partly-supported",
                reason: "Old part reason that should not show on stale check.",
                covered: "Spring tides",
                uncovered: "flood the pier",
                found: true,
                quoted: citeTides,
              },
              versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
            },
            {
              ...pendingPart({
                span: { start: splitAt + 5, end: textValue.length - 1 },
                kind: "fact",
              }),
              verdict: "unsupported",
              evidence: [citeTides],
              unsupported: {
                reason: "Second part reason.",
                covered: null,
                uncovered: null,
                found: true,
              },
              versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
            },
          ],
        }),
      };
    };
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(staleSentence, { type: "claimCheck", attrs: makeMark(staleSentence) }),
      ),
      paragraph(
        randomUUID(),
        text(editedAfter, { type: "claimCheck", attrs: makeMark(editedBefore) }),
      ),
    ]);
    await client.settled();

    // First check the edited sentence while Tides still exists: result is Edited since check with no fallback.
    const beforeDelete = recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8"));
    expect(beforeDelete.filter((row) => row.Sentence === editedAfter)).toEqual([
      expect.objectContaining({
        Kind: "Sentence",
        Sentence: editedAfter,
        Result: "Changed since checked",
        Document: "",
        Quote: "",
        "What it says": "",
      }),
    ]);

    // Delete Tides so the unedited sentence becomes Needs re-check: still no fallback and no Part rows.
    await setup.core.deleteDocument(tides.id);
    const afterDelete = recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8"));
    expect(afterDelete.filter((row) => row.Kind === "Part")).toEqual([]);
    expect(afterDelete.find((row) => row.Sentence === staleSentence)).toMatchObject({
      Kind: "Sentence",
      Result: "Needs re-check",
      Document: "",
      File: "",
      Quote: "",
      "What it says": "",
    });
  });

  // protects=a Passage reached via fallback on a part with restsOnPassage suppresses its line as a Quote, matching the card (#3973); fails_when=restsOnPassage only suppresses quote on check.evidence.
  test("suppresses quote on a restsOnPassage fallback Passage", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { client, tides, localModel, folderId } = setup;
    const sentence = "The harbour rules require reporting spring tides.";
    const citeTides = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Tides describes spring tides without stating a reporting rule.",
          covered: null,
          uncovered: null,
          found: true,
        },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeTides],
            restsOnPassage: true,
            unsupported: {
              word: "overstated",
              reason: "Tides describes spring tides without stating a reporting rule.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");
    expect(recordRows(csv)[0]).toMatchObject({
      Document: "Tides",
      Quote: "",
      "What it says": "Tides describes spring tides without stating a reporting rule.",
    });
    expect(printed[0]?.body ?? "").not.toContain(`“${QUOTE}”`);
  });

  // protects=a walled Passage in the User's own export shows "Kept inside {folder}" rather than reading as if it rested on nothing or leaking the Document, a walled own-view sentence does not falsely claim "The Documents hold nothing on it", and an outside agent sees neither the Document nor the walled folder name (#3973); fails_when=hasPassages is counted after wall hiding, a walled export row is blank, or an outside reader sees the walled folder name.
  test("marks walled Passages as Kept inside their Folder for the User without false own-view text or outside leaks", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const sources = await createTempDataFolder();
    const [walledDoc] = (await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Secret.txt", "Private harbour revenue was £9 million."),
    ])) as [Document];
    const ownViewSentence = "Harbour fees should rise next year.";
    const supportedSentence = "Harbour revenue was £9 million.";
    const citeWalled = {
      passageId: "p-walled",
      documentId: walledDoc.id,
      documentName: "Secret",
      contentHash: walledDoc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue was £9 million.",
      check: "found" as const,
      checkReason: null,
    };
    const ownViewMark: ClaimCheckAttributes = {
      ...checked(walledDoc, ownViewSentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: { word: "own-view", reason: null, covered: null, uncovered: null },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: ownViewSentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeWalled],
            unsupported: { word: "own-view", reason: null, covered: null, uncovered: null },
            versions: [{ documentId: walledDoc.id, contentHash: walledDoc.contentHash }],
          },
        ],
      }),
    };
    const supportedMark: ClaimCheckAttributes = {
      ...checked(walledDoc, supportedSentence, "supported", localModel, {
        scope: { folderId, widened: false },
        evidence: citeWalled,
        says: null,
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(ownViewSentence, { type: "claimCheck", attrs: ownViewMark })),
      paragraph(
        randomUUID(),
        text(supportedSentence, { type: "claimCheck", attrs: supportedMark }),
      ),
    ]);
    await client.settled();

    const docs = await setup.core.listDocuments();
    const readWith = (language: "en" | "zh-CN", reach: ReadonlySet<string> | null) =>
      readRecord({
        fragment: client.blocks,
        language,
        documents: docs,
        kept: [],
        folderId,
        title: "",
        t: translatorFor(language),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
        reach,
        keptInside: (id) => (id === walledDoc.id ? "Private Folder" : null),
      });

    const userEn = readWith("en", null);
    expect(userEn.sentences[0]).toMatchObject({
      result: "ownView",
      says: null,
      judgedOn: null,
      evidence: {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    });
    expect(userEn.sentences[1]).toMatchObject({
      result: "supported",
      judgedOn: null,
      evidence: {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    });

    // When a walled Folder has no name (keptInside returns ""), never print a Document or Folder id.
    const unnamedWall = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: (id) => (id === walledDoc.id ? "" : null),
    });
    expect(unnamedWall.sentences[1]?.evidence?.name).toBe("Kept inside its Folder");
    expect(unnamedWall.sentences[1]?.evidence?.name).not.toContain(walledDoc.id);
    expect(JSON.stringify(userEn)).not.toContain("Secret");
    expect(JSON.stringify(userEn)).not.toContain("Private harbour revenue");
    expect(JSON.stringify(userEn)).not.toContain("hold nothing on it");

    const userZh = readWith("zh-CN", null);
    expect(userZh.sentences[0]?.evidence?.name).toBe("仅在“Private Folder”内使用");
    expect(userZh.sentences[0]?.says).toBeNull();

    // Outside reader: never leaks Secret OR the walled folder's name.
    const outside = readWith("en", new Set([tides.id]));
    expect(JSON.stringify(outside)).not.toContain("Secret");
    expect(JSON.stringify(outside)).not.toContain("Private Folder");
  });

  // protects=when a wall is added after a check, CSV and PDF exports withhold stored explanations (says/unsupported) for any sentence or part resting on a walled Passage, show "Kept inside …" even beside another open Passage of the same sentence, and also gate deleted citations that resolve by contentHash to a walled Document (#3973); fails_when=a stored explanation quotes a walled Document in CSV or HTML, an open+walled sentence omits the Kept inside Passage row, or a contentHash fallback bypasses the wall.
  test("withholds stored explanations and notes Kept inside in CSV and PDF when a wall is added after the check", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const secretContent = "# Secret\n\nPrivate harbour revenue reached 991 million.\n";
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", secretContent),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Walled notes", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const singleWalled = "Harbour revenue doubled last year.";
    const multiPart = "Spring tides arrive monthly, and private revenue doubled.";
    const openAndWalled = "Spring tides and private harbour revenue rose together.";
    const deletedThenReadded = "Archived harbour revenue was audited.";

    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue reached 991 million.",
      check: "found" as const,
      checkReason: null,
    };
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: tides.contentHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(singleWalled, {
          type: "claimCheck",
          attrs: checked(secretDoc, singleWalled, "unsupported", localModel, {
            evidence: secretCite,
            says: "WALLED-REVENUE-991 quoted from Secret.",
            unsupported: {
              word: "overstated",
              reason: "WALLED-REVENUE-991 is overstated against Secret.",
              covered: null,
              uncovered: null,
              quoted: secretCite,
            },
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(multiPart, {
          type: "claimCheck",
          attrs: checked(tides, multiPart, "unsupported", localModel, {
            says: "WALLED-PART-992 head summary.",
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: 27 }, kind: "fact" }),
                verdict: "contradicted",
                says: "OPEN-TIDES-EXPLANATION says spring tides happen twice a month.",
                evidence: [tidesCite],
                unsupported: null,
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
              {
                ...pendingPart({ span: { start: 33, end: multiPart.length }, kind: "fact" }),
                verdict: "unsupported",
                says: "WALLED-PART-992 quoted from Secret.",
                evidence: [secretCite],
                unsupported: {
                  word: "overstated",
                  reason: "WALLED-PART-992 overstated against Secret.",
                  covered: null,
                  uncovered: null,
                  quoted: secretCite,
                },
                versions: [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(openAndWalled, {
          type: "claimCheck",
          attrs: checked(tides, openAndWalled, "contradicted", localModel, {
            evidence: tidesCite,
            says: "WALLED-BOTH-993 combines Tides with Secret revenue.",
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: openAndWalled.length }, kind: "fact" }),
                verdict: "contradicted",
                says: "WALLED-BOTH-993 part reason from Secret.",
                evidence: [tidesCite, secretCite],
                unsupported: null,
                versions: [
                  { documentId: tides.id, contentHash: tides.contentHash },
                  { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
                ],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(deletedThenReadded, {
          type: "claimCheck",
          attrs: checked(secretDoc, deletedThenReadded, "contradicted", localModel, {
            evidence: {
              ...secretCite,
              documentId: "deleted-old-doc-id",
            },
            says: "WALLED-HASH-994 from deleted doc whose contentHash lives in Secret.",
          }),
        }),
      ),
    ]);
    await client.settled();

    // Wall the private folder AFTER the check marks were written.
    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");

    const csvText = readFileSync(join(out, "Check record – Walled notes.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");
    const rows = recordRows(csvText);

    for (const secret of [
      "WALLED-REVENUE-991",
      "WALLED-PART-992",
      "WALLED-BOTH-993",
      "WALLED-HASH-994",
      "Secret",
      "Private harbour revenue reached 991 million.",
    ]) {
      expect(csvText).not.toContain(secret);
      expect(htmlText).not.toContain(secret);
    }

    // Single walled sentence: Kept inside in Document, empty What it says.
    const singleRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === singleWalled);
    expect(singleRow?.Document).toBe("Kept inside Private Folder");
    expect(singleRow?.["What it says"]).toBe("");

    // Multi-part sentence: when any part is walled, every sibling part's explanation is withheld too,
    // while verdicts, visible Passages (Tides) and the Kept inside row remain.
    const openPartRow = rows.find(
      (r) => r.Kind === "Part" && r.Sentence?.includes("Spring tides arrive monthly"),
    );
    expect(openPartRow?.Result).toBe("Contradicted");
    expect(openPartRow?.Document).toBe("Tides");
    expect(openPartRow?.["What it says"]).toBe("");
    const walledPartRow = rows.find(
      (r) => r.Kind === "Part" && r.Sentence?.includes("private revenue doubled"),
    );
    expect(walledPartRow?.Result).toBe("Overstated");
    expect(walledPartRow?.Document).toBe("Kept inside Private Folder");
    expect(walledPartRow?.["What it says"]).toBe("");

    // Open + walled sentence: shows Tides on the sentence row with empty What it says,
    // plus a Passage row beneath naming Kept inside Private Folder.
    const bothRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === openAndWalled);
    expect(bothRow?.Document).toBe("Tides");
    expect(bothRow?.["What it says"]).toBe("");
    const bothPassageRow = rows.find((r) => r.Kind === "Passage" && r.Sentence === openAndWalled);
    expect(bothPassageRow?.Document).toBe("Kept inside Private Folder");
    expect(bothPassageRow?.["What it says"]).toBe("");

    // Deleted documentId whose contentHash matches walled Secret is also gated.
    const hashRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === deletedThenReadded);
    expect(hashRow?.Document).toBe("Kept inside Private Folder");
    expect(hashRow?.["What it says"]).toBe("");

    // HTML withholds sibling part explanations when any part is walled, and shows Kept inside Private Folder.
    expect(csvText).not.toContain("OPEN-TIDES-EXPLANATION");
    expect(htmlText).not.toContain("OPEN-TIDES-EXPLANATION");
    expect(htmlText).toContain("Kept inside Private Folder");
  });

  // protects=when part A of a two-part mark rests on a walled Passage and part B does not, every part's stored explanation and working line are withheld in CSV and PDF while keeping verdicts, visible Passages and the Kept inside row (#3973); fails_when=a sibling open part's reason or working line naming the walled source leaks into CSV or HTML.
  test("withholds sibling part explanation and working line when another part of the mark is walled", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretGulls] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Secret gulls.md",
        "# Secret gulls\n\nTerns nest on the dunes above the north cove.\n",
      ),
    ]);
    if (!secretGulls) throw new Error("Expected Secret gulls Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Coast", description: "" });
    const walledFolder = await core.createLibraryGroup({ name: "Walled Coast", description: "" });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretGulls.id, walledFolder.id);
    const mind = await core.createMind({ title: "Sibling wall", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const partAText = "Terns nest on the dunes";
    const partBText = "spring tides rise five metres";
    const sentence = `${partAText}, and ${partBText}.`;
    const workPartAText = "Dune colonies stayed steady";
    const workPartBText = "neap tides rise seven metres";
    const workingSentence = `${workPartAText}, and ${workPartBText}.`;
    const walledDecidingA = "Spring tides arrive monthly";
    const walledDecidingB = "terns nest in winter";
    const walledDecidingSentence = `${walledDecidingA}, and ${walledDecidingB}.`;
    const secretCite = {
      documentId: secretGulls.id,
      documentName: secretGulls.name,
      contentHash: secretGulls.contentHash,
      passageId: "p-gulls",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Terns nest on the dunes above the north cove.",
      check: "found" as const,
      checkReason: null,
    };
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: tides.contentHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "contradicted", localModel, {
            evidence: tidesCite,
            says: "Secret gulls says terns nest on the dunes while Tides gives 2.4 m.",
            versions: [
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
              { documentId: tides.id, contentHash: tides.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: partAText.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [secretCite],
                says: "Secret gulls confirms dune nesting.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
              {
                ...pendingPart({
                  span: { start: partAText.length + 6, end: sentence.length - 1 },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: "Secret gulls says terns nest on the dunes, and Tides reports 2.4 m, not 5 m.",
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(workingSentence, {
          type: "claimCheck",
          attrs: checked(tides, workingSentence, "contradicted", localModel, {
            evidence: tidesCite,
            says: null,
            versions: [
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
              { documentId: tides.id, contentHash: tides.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: workPartAText.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [secretCite],
                says: "Secret gulls confirms steady colonies.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
              {
                ...pendingPart({
                  span: { start: workPartAText.length + 6, end: workingSentence.length - 1 },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: null,
                workedOut: "SIBLING-WORKING-LINE: 7 - 2.4 = 4.6 from Secret gulls context.",
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(walledDecidingSentence, {
          type: "claimCheck",
          attrs: checked(secretGulls, walledDecidingSentence, "contradicted", localModel, {
            evidence: secretCite,
            says: "Secret gulls contradicts winter nesting.",
            versions: [
              { documentId: tides.id, contentHash: tides.contentHash },
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: walledDecidingA.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [tidesCite],
                says: "Tides confirms spring tides.",
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
              {
                ...pendingPart({
                  span: {
                    start: walledDecidingA.length + 6,
                    end: walledDecidingSentence.length - 1,
                  },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [secretCite],
                says: "Secret gulls says terns nest on the dunes in spring.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
            ],
          }),
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(walledFolder.id, {
      name: "Walled Coast",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Sibling wall.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");

    for (const leaked of [
      "Secret gulls",
      "terns nest on the dunes",
      "SIBLING-WORKING-LINE",
      "Tides reports 2.4 m",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }

    const rows = recordRows(csvText);
    // Open deciding part keeps its Document and Quote on the Sentence row; walled deciding part shows Kept inside.
    const openHeadRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === sentence);
    expect(openHeadRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    const walledHeadRow = rows.find(
      (r) => r.Kind === "Sentence" && r.Sentence === walledDecidingSentence,
    );
    expect(walledHeadRow).toMatchObject({
      Result: "Contradicted",
      Document: "Kept inside Walled Coast",
      File: "",
      Quote: "",
      "What it says": "",
    });
    const partARow = rows.find((r) => r.Kind === "Part" && r.Sentence === partAText);
    expect(partARow).toMatchObject({
      Result: "Supported",
      Document: "Kept inside Walled Coast",
      "What it says": "",
    });
    const partBRow = rows.find((r) => r.Kind === "Part" && r.Sentence === partBText);
    expect(partBRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    const workPartARow = rows.find((r) => r.Kind === "Part" && r.Sentence === workPartAText);
    expect(workPartARow).toMatchObject({
      Result: "Supported",
      Document: "Kept inside Walled Coast",
      "What it says": "",
    });
    const workPartBRow = rows.find((r) => r.Kind === "Part" && r.Sentence === workPartBText);
    expect(workPartBRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    expect(htmlText).toContain("Kept inside Walled Coast");
    expect(htmlText).toContain("Tides");
    // Printed page also carries the deciding part's Document/Quote before the parts list, or Kept inside when walled.
    const openBlockStart = htmlText.indexOf(sentence);
    const openPartsStart = htmlText.indexOf('<ul class="record-parts">', openBlockStart);
    expect(htmlText.slice(openBlockStart, openPartsStart)).toContain("Tides");
    expect(htmlText.slice(openBlockStart, openPartsStart)).toContain(QUOTE);
    const walledBlockStart = htmlText.indexOf(walledDecidingSentence);
    const walledPartsStart = htmlText.indexOf('<ul class="record-parts">', walledBlockStart);
    expect(htmlText.slice(walledBlockStart, walledPartsStart)).toContain(
      "Kept inside Walled Coast",
    );
    expect(htmlText.slice(walledBlockStart, walledPartsStart)).not.toContain("Secret gulls");
  });

  // protects=a stale mark whose visible Document changed since the check, with one Passage walled, exports Needs re-check, withholds the stored explanation, and still emits the Kept inside row in CSV and PDF (#3973); fails_when=a stale mark with a wall stays Contradicted, leaks its stored explanation, or drops the Kept inside row.
  test("stale mark whose Document changed with one Passage walled shows Needs re-check, withholds explanation, and gives Kept inside", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", "# Secret\n\nPrivate revenue hit 991 million.\n"),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Stale walled", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const staleSingle = "Spring tides and private revenue rose last year.";
    const staleMulti = "Spring tides reached 4 m and private revenue doubled.";
    const oldTidesHash = "stale-tides-version-hash";
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: oldTidesHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private revenue hit 991 million.",
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(staleSingle, {
          type: "claimCheck",
          attrs: checked(tides, staleSingle, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: tidesCite,
            says: "STALE-SINGLE-SECRET-991 explanation.",
            versions: [
              { documentId: tides.id, contentHash: oldTidesHash },
              { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
            ],
            unsupported: {
              reason: "STALE-SINGLE-SECRET-991 unsupported.",
              covered: null,
              uncovered: null,
              quoted: secretCite,
            },
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(staleMulti, {
          type: "claimCheck",
          attrs: checked(tides, staleMulti, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: tidesCite,
            says: "STALE-MULTI-SECRET-992 explanation.",
            versions: [
              { documentId: tides.id, contentHash: oldTidesHash },
              { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: 24 }, kind: "fact" }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: "STALE-MULTI-SECRET-992 part A.",
                versions: [{ documentId: tides.id, contentHash: oldTidesHash }],
              },
              {
                ...pendingPart({ span: { start: 29, end: staleMulti.length - 1 }, kind: "fact" }),
                verdict: "contradicted",
                evidence: [secretCite],
                says: "STALE-MULTI-SECRET-992 part B.",
                versions: [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
              },
            ],
          }),
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Stale walled.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");

    for (const leaked of [
      "STALE-SINGLE-SECRET-991",
      "STALE-MULTI-SECRET-992",
      "Secret",
      "Private revenue hit 991 million.",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }

    const rows = recordRows(csvText);
    for (const sentence of [staleSingle, staleMulti]) {
      const sentenceRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === sentence);
      expect(sentenceRow).toMatchObject({
        Result: "Needs re-check",
        Document: "Tides",
        "What it says": "",
      });
      const keptRow = rows.find(
        (r) =>
          r.Kind === "Passage" &&
          r.Sentence === sentence &&
          r.Document === "Kept inside Private Folder",
      );
      expect(keptRow).toBeDefined();
      expect(keptRow?.["What it says"]).toBe("");
    }
    expect(htmlText).toContain("Needs re-check");
    expect(htmlText).toContain("Kept inside Private Folder");
  });

  // protects=when a Not checked sentence (such as failed) rests on a walled Passage, the User's CSV/PDF withholds the stored detail and shows Kept inside, while readRecord for an outside pairing gives the plain line saying the reason is kept inside a Folder it does not reach without naming the walled Folder or Document (#3973); fails_when=the failure detail or walled Folder leaks, or the pairing gets says=null with no reason.
  test("withholds walled not-checked failure detail in CSV/PDF and gives a pairing a plain kept-inside line", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", "# Secret\n\nPrivate revenue hit 991 million.\n"),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Not checked walled", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const failedWalled = "Private revenue audit timed out during the check.";
    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private revenue hit 991 million.",
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(failedWalled, {
          type: "claimCheck",
          attrs: {
            ...checked(tides, failedWalled, "not-checked", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: secretCite,
              says: null,
              versions: [],
            }),
            reason: "failed",
            detail: "WALLED-FAILED-997 quoting Secret",
          },
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Not checked walled.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");
    for (const leaked of [
      "WALLED-FAILED-997",
      "Secret",
      "Private revenue hit 991 million.",
      "The reason is kept inside a Folder this agent",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }
    const rows = recordRows(csvText);
    const sentenceRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === failedWalled);
    expect(sentenceRow).toMatchObject({
      Result: "Not checked",
      Document: "Kept inside Private Folder",
      "What it says": "",
    });
    expect(htmlText).toContain("Kept inside Private Folder");

    // Outside pairing read (reach excludes the walled Folder): gets the plain kept-inside line, never the Folder or detail.
    const docs = await core.listDocuments();
    const pairingRecord = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId: openFolder.id,
      title: mind.title,
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: new Set([tides.id]),
      keptInside: (docId) => (docId === secretDoc.id ? "Private Folder" : null),
    });
    const pairingItem = pairingRecord.sentences.find((s) => s.text === failedWalled);
    expect(pairingItem).toMatchObject({
      walledReason: true,
      says: "The reason is kept inside a Folder this agent doesn’t reach.",
      evidence: null,
    });
    const pairingSerialized = JSON.stringify(pairingRecord);
    for (const leaked of ["WALLED-FAILED-997", "Secret", "Private Folder"]) {
      expect(pairingSerialized).not.toContain(leaked);
    }
  });

  // protects=a contradicted Part's workedOut line with no reason text never leaks a figure from an unstored walled Document into CSV, PDF or check_mind, while still showing workedOut when its arithmetic adds up over the Passages the record shows for that Part (#3973); fails_when=a figure from an unstored walled Document appears in CSV, PDF or check_mind, or valid working over shown Passages is dropped.
  test("withholds a Part's working line unless it adds up over the Passages shown for that Part", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    await core.setOutputLocation(out);
    const [openA, openC, secretB] = await addAndProcess(core, [
      await writeSourceFile(sources, "OpenA.md", "# Open A\n\nPort A logged 412 sailings.\n"),
      await writeSourceFile(sources, "OpenC.md", "# Open C\n\nPort C logged 388 sailings.\n"),
      await writeSourceFile(
        sources,
        "SecretB.md",
        "# Secret B\n\nPrivate B logged 991 sailings.\n",
      ),
    ]);
    if (!openA || !openC || !secretB) throw new Error("Expected test Documents");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.assignDocumentGroup(secretB.id, privateFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const createdRes = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Worked out wall",
          folderId: openFolder.id,
          markdown: "Initial line.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId: string } };
      expect(createdRes.isError ?? false).toBe(false);
      const mindId = createdRes.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected created mindId");
      const client = await connectToMind(core, mindId);

      const citeOf = (doc: typeof openA, passageId: string, quote: string) => ({
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        passageId,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found" as const,
        checkReason: null,
      });
      const citeA = citeOf(openA, "p-open-a", "Port A logged 412 sailings.");
      const citeC = citeOf(openC, "p-open-c", "Port C logged 388 sailings.");

      const soleLeaked = "Combined traffic across ports reached 1,500 sailings.";
      const multiPartA = "Port A logged 412 sailings";
      const multiPartB = "combined traffic reached 1,500 sailings";
      const multiLeaked = `${multiPartA} and ${multiPartB}.`;
      const validWorked = "Open ports logged 1,000 sailings in total.";
      const leakedWorking = "412 + 991 = 1403, not 1,500";
      const validWorking = "412 + 388 = 800, under 1,000";

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(soleLeaked, {
            type: "claimCheck",
            attrs: checked(openA, soleLeaked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: soleLeaked.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: null,
                  workedOut: leakedWorking,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
              ],
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(multiLeaked, {
            type: "claimCheck",
            attrs: checked(openA, multiLeaked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: multiPartA.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: "Open A confirms 412 sailings.",
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiPartA.length + 5, end: multiLeaked.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: null,
                  workedOut: leakedWorking,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
              ],
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(validWorked, {
            type: "claimCheck",
            attrs: checked(openA, validWorked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: validWorked.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA, citeC],
                  says: null,
                  workedOut: validWorking,
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: openC.id, contentHash: openC.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: openC.id, contentHash: openC.contentHash },
              ],
            }),
          }),
        ),
      ]);
      await client.settled();

      const saved = await core.saveCheckRecord(mindId);
      if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
      const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
      const csvText = readFileSync(join(out, csvName), "utf8");
      const htmlText = printed.at(-1)?.body ?? "";
      const csvFields = csvReaderFields(csvText);
      const htmlFields = htmlReaderFields(htmlText);

      // Unstored walled Document B's figure must never appear in CSV or PDF.
      for (const leaked of ["991", "1403", leakedWorking]) {
        expect(csvFields).not.toContain(leaked);
        expect(htmlFields).not.toContain(leaked);
      }
      // Legitimate working adding up over shown Passages A + C still appears in CSV and PDF.
      expect(csvFields).toContain(validWorking);
      expect(htmlFields).toContain(validWorking);

      // check_mind (through the outside agent interface) must also withhold B's figure and keep valid working.
      const checkedOut = (await agent.callTool({
        name: "check_mind",
        arguments: { mindId },
      })) as { isError?: boolean; structuredContent?: unknown };
      expect(checkedOut.isError ?? false).toBe(false);
      const checkMindFields = checkMindReaderFields(checkedOut.structuredContent);
      for (const leaked of ["991", "1403", leakedWorking]) {
        expect(checkMindFields).not.toContain(leaked);
      }
      expect(checkMindFields).toContain(validWorking);

      // The mark stored on the Note itself does not change.
      const soleMark = markedSentences(client.blocks).find(
        (each) => each.check.text === soleLeaked,
      );
      expect(soleMark?.check.parts?.[0]?.workedOut).toBe(leakedWorking);
    } finally {
      await agent.close();
    }
  });

  // protects=when a check's judge reads Document A and Document B, names only A as evidence, and writes B's figure in its reason (Contradicted or Unsupported), moving B behind a wall withholds the reason and working in CSV, PDF and check_mind (with "Kept inside …" in CSV/PDF) and moving B outside an agent's reach withholds it in check_mind, while keeping verdicts, Document A and the Note's own mark, and still showing the reason when the reader sees all Passages (#4050); fails_when=B's figure leaks into CSV, PDF or check_mind through a reason when B is not stored in evidence.
  test("withholds a one-part judge reason in CSV, PDF and check_mind when an uncited read Document is walled or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const contra = "Port A logged 500 sailings in spring.";
    const unsup = "Combined harbour sailings reached 2,000 in spring.";
    const contraReason = "Open A logs 412 sailings while the other report logs 991 sailings.";
    const unsupReason =
      "Open A logs 412 sailings and the other ledger logs 991 sailings, not 2,000.";
    const contraWorking = "412 + 991 = 1403, not 500";
    const quoteA = "Port A logged 412 sailings in spring.";

    const model = checkingModel({
      [contra]: {
        verdict: "contradicted",
        quote: quoteA,
        says: contraReason,
        working: contraWorking,
      },
      [unsup]: {
        verdict: "unsupported",
        quote: quoteA,
        says: unsupReason,
      },
    });
    const { core } = await startAgentsCore(model, { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbour check",
          folderId: openFolder.id,
          markdown: `${contra}\n\n${unsup}`,
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      expect(created.isError ?? false).toBe(false);
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
        const csvText = readFileSync(join(out, csvName), "utf8");
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId },
        })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: {
              sentence: string;
              result: string;
              says: string | null;
              document: string | null;
            }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          rows,
          htmlText: htmlReaderFields(htmlText),
          cm: cm.structuredContent,
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      // 1. Reader can see both A and B: reason is shown in CSV, PDF and check_mind as today.
      //    Both Passages are already recorded in part.versions, so readBeyondEvidence adds 0 bytes.
      const initialMarks = markedSentences(client.blocks);
      const contraPart = initialMarks.find((each) => each.check.text === contra)?.check.parts?.[0];
      expect(contraPart?.versions.map((v) => v.documentId)).toContain(ledgerB.id);
      expect(contraPart?.readBeyondEvidence).toBeUndefined();
      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      // 2. Move B to an unshared non-walled Folder (outside agent reach, still visible to the User).
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      // User still sees everything in CSV/PDF and in the Note's mark.
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.htmlText).toContain("991");
      const noteMarksAfterMove = markedSentences(client.blocks);
      expect(noteMarksAfterMove.find((each) => each.check.text === contra)?.check.says).toContain(
        "991",
      );
      expect(
        noteMarksAfterMove.find((each) => each.check.text === unsup)?.check.unsupported?.reason,
      ).toContain("991");
      // Agent's check_mind withholds judge free text while keeping verdicts, Document A, and the
      // visible-evidence quote fallback for Contradicted; Unsupported stays null.
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("1403");
      const cmContra = outOfReach.cm?.claims?.find((c) => c.sentence === contra);
      const cmUnsup = outOfReach.cm?.claims?.find((c) => c.sentence === unsup);
      expect(cmContra).toMatchObject({
        result: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      expect(cmUnsup).toMatchObject({ result: "unsupported", document: "Open A", says: null });

      // 3. Move B into a walled Folder (kept inside).
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      // Note's own mark stays unchanged for the User.
      const noteMarksWalled = markedSentences(client.blocks);
      expect(noteMarksWalled.find((each) => each.check.text === contra)?.check.says).toContain(
        "991",
      );
      expect(
        noteMarksWalled.find((each) => each.check.text === unsup)?.check.unsupported?.reason,
      ).toContain("991");
      // CSV, PDF and check_mind must never contain B's figure or working.
      for (const secret of ["991", "1403", contraWorking]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      // Verdicts, Document A, Contradicted's visible-evidence fallback and the "Kept inside …" line stay in CSV and PDF.
      const csvContra = walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === contra);
      const csvUnsup = walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === unsup);
      expect(csvContra).toMatchObject({
        Result: "Contradicted",
        Document: "Open A",
        "What it says": "Port A logged 412 sailings in spring.",
      });
      expect(csvUnsup).toMatchObject({
        Result: "Unsupported",
        Document: "Open A",
        "What it says": "",
      });
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Sentence === contra &&
            r.Document === "Kept inside Private Folder",
        ),
      ).toBe(true);
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Sentence === unsup &&
            r.Document === "Kept inside Private Folder",
        ),
      ).toBe(true);
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.htmlText).toContain("Open A");
      // Agent's check_mind keeps verdicts, Open A, and Contradicted's visible-evidence fallback
      // while withholding Unsupported and never naming the walled Folder.
      expect(walledOut.cmJson).not.toContain("Private Folder");
      expect(walledOut.cm?.claims?.find((c) => c.sentence === contra)).toMatchObject({
        result: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      expect(walledOut.cm?.claims?.find((c) => c.sentence === unsup)).toMatchObject({
        result: "unsupported",
        document: "Open A",
        says: null,
      });
    } finally {
      await agent.close();
    }
  });

  // protects=for many-part Contradicted and Unsupported marks and zero-evidence Unsupported marks, readBeyondEvidence withholds the reason and working on walling or out-of-reach across CSV, PDF and check_mind while keeping verdicts, visible Passages, the Note's own mark, positive-control reasons when the reader sees all Passages, and legacy marks written without readBeyondEvidence (#4050); fails_when=a multi-part reason or working leaks past a wall or reach boundary, a positive-control reason is dropped, or a legacy mark changes behaviour.
  test("withholds many-part and zero-evidence reasons on readBeyondEvidence while keeping positive controls and legacy marks (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
    );
    const fileC = await writeSourceFile(
      sources,
      "Open C.md",
      "# Open C\n\nHarbour C logged 388 sailings in spring.",
    );
    const [openA, ledgerB, openC] = await addAndProcess(core, [fileA, fileB, fileC]);
    if (!openA || !ledgerB || !openC) throw new Error("Expected Open A, Ledger B, Open C");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    let client: Awaited<ReturnType<typeof connectToMind>> | null = null;
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Many-part wall check", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      expect(created.isError ?? false).toBe(false);
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      client = await connectToMind(core, mindId);

      const citeA = {
        passageId: "p-open-a-4050",
        documentId: openA.id,
        documentName: openA.name,
        contentHash: openA.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: quoteA,
        check: "found" as const,
        checkReason: null,
      };

      const multiContraPart1 = "Port A logged 412 sailings";
      const multiContra = `${multiContraPart1} and combined sailings were 500.`;
      const multiContraReason = "Open A logs 412 while the second ledger logs 991 sailings.";
      const multiContraWorking = "412 + 991 = 1403";

      const multiUnsupPart1 = "Port A logged 412 sailings";
      const multiUnsup = `${multiUnsupPart1} and spring cargo doubled.`;
      const multiUnsupReason = "Open A logs 412 and Ledger B logs 991, with no cargo figure.";

      const zeroEvUnsup = "Regional ferry income exceeded one million.";
      const zeroEvReason = "Ledger B lists 991 sailings with no income figure.";

      const positivePart1 = "Port A logged 412 sailings";
      const positiveSentence = `${positivePart1} and Harbour C logged 100.`;
      const positiveReason = "Open A logs 412 while Open C logs 388 sailings.";

      const legacySentence = "Harbour A ran twice weekly in spring.";
      const legacyReason = "Legacy note records 777 from an older check.";

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(multiContra, {
            type: "claimCheck",
            attrs: checked(openA, multiContra, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: multiContraReason,
              parts: [
                {
                  ...pendingPart({
                    span: { start: 0, end: multiContraPart1.length },
                    kind: "fact",
                  }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiContraPart1.length + 5, end: multiContra.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: multiContraReason,
                  workedOut: multiContraWorking,
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(multiUnsup, {
            type: "claimCheck",
            attrs: checked(openA, multiUnsup, "unsupported", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: null,
              says: null,
              unsupported: {
                reason: multiUnsupReason,
                covered: null,
                uncovered: null,
                found: true,
                quoted: citeA,
              },
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: multiUnsupPart1.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiUnsupPart1.length + 5, end: multiUnsup.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "unsupported",
                  evidence: [],
                  says: null,
                  unsupported: {
                    reason: multiUnsupReason,
                    covered: null,
                    uncovered: null,
                    found: true,
                    quoted: citeA,
                  },
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(zeroEvUnsup, {
            type: "claimCheck",
            attrs: checked(openA, zeroEvUnsup, "unsupported", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: null,
              says: null,
              unsupported: { reason: zeroEvReason, covered: null, uncovered: null },
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: zeroEvUnsup.length }, kind: "fact" }),
                  verdict: "unsupported",
                  evidence: [],
                  says: null,
                  unsupported: { reason: zeroEvReason, covered: null, uncovered: null },
                  readBeyondEvidence: [ledgerB.id],
                  versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
                },
              ],
              versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(positiveSentence, {
            type: "claimCheck",
            attrs: checked(openA, positiveSentence, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: positiveReason,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: positivePart1.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: positivePart1.length + 5, end: positiveSentence.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: positiveReason,
                  readBeyondEvidence: [openC.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: openC.id, contentHash: openC.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: openC.id, contentHash: openC.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(legacySentence, {
            type: "claimCheck",
            attrs: checked(openA, legacySentence, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: legacyReason,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: legacySentence.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: legacyReason,
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
        const csvText = readFileSync(join(out, csvName), "utf8");
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId },
        })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: {
              sentence: string;
              result: string;
              says: string | null;
              document: string | null;
              parts?: { word: string; says: string | null; document: string | null }[];
            }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          rows,
          htmlText: htmlReaderFields(htmlText),
          cm: cm.structuredContent,
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      // 1. All Documents visible: all reasons (including positive control 388 and legacy 777) show.
      const openOut = await readAll();
      for (const shown of ["991", "388", "777"]) {
        expect(openOut.csvText).toContain(shown);
        expect(openOut.htmlText).toContain(shown);
        expect(openOut.cmJson).toContain(shown);
      }

      // 2. Ledger B moved to unshared non-walled Folder: agent check_mind withholds 991/1403 and
      //    older mark 777 (whose part.versions includes Ledger B), while keeping verdicts, Open A
      //    and positive control 388; User CSV/PDF unchanged.
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.htmlText).toContain("991");
      expect(outOfReach.csvText).toContain("777");
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("1403");
      expect(outOfReach.cmJson).not.toContain("777");
      expect(outOfReach.cmJson).toContain("388");
      const cmMultiContra = outOfReach.cm?.claims?.find((c) => c.sentence === multiContra);
      expect(cmMultiContra?.result).toBe("contradicted");
      expect(cmMultiContra?.parts?.[1]).toMatchObject({
        word: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      const cmMultiUnsup = outOfReach.cm?.claims?.find((c) => c.sentence === multiUnsup);
      expect(cmMultiUnsup?.result).toBe("unsupported");
      expect(cmMultiUnsup?.parts?.[1]).toMatchObject({
        word: "unsupported",
        document: "Open A",
        says: null,
      });
      const cmZeroEv = outOfReach.cm?.claims?.find((c) => c.sentence === zeroEvUnsup);
      expect(cmZeroEv).toMatchObject({ result: "not-found", document: null, says: null });

      // 3. Ledger B moved to walled Folder: CSV, PDF and check_mind all withhold 991/1403 and older
      //    mark 777 (gated via versions), User CSV/PDF note "Kept inside Private Folder", outside
      //    agent never sees "Private Folder", positive control 388 stays everywhere, and Note marks stay unchanged.
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of ["991", "1403", "777"]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      expect(walledOut.csvText).toContain("388");
      expect(walledOut.htmlText).toContain("388");
      expect(walledOut.cmJson).toContain("388");
      expect(walledOut.cmJson).not.toContain("Private Folder");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(
        walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === zeroEvUnsup),
      ).toMatchObject({
        Result: "Not found",
        Document: "Kept inside Private Folder",
        "What it says": "",
      });
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Document === "Kept inside Private Folder" &&
            r.Sentence?.includes("combined sailings were 500"),
        ),
      ).toBe(true);
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Document === "Kept inside Private Folder" &&
            r.Sentence?.includes("spring cargo doubled"),
        ),
      ).toBe(true);
      // Note's own marks remain untouched for the User.
      const marks = markedSentences(client.blocks);
      expect(marks.find((m) => m.check.text === multiContra)?.check.parts?.[1]?.says).toContain(
        "991",
      );
      expect(
        marks.find((m) => m.check.text === multiUnsup)?.check.parts?.[1]?.unsupported?.reason,
      ).toContain("991");
      expect(
        marks.find((m) => m.check.text === zeroEvUnsup)?.check.parts?.[0]?.unsupported?.reason,
      ).toContain("991");
    } finally {
      client?.doc.destroy();
      await agent.close();
    }
  });

  // protects=when a walled Document is only touched via an inline Citation (even with a non-live passageId), a named zero-passage search, or a partial-read notRead notice, its id lands in readBeyondEvidence and the judge's reason is withheld across CSV, PDF and check_mind (#4050); fails_when=any of those three paths omits the Document id or leaks its figure past a wall or reach boundary.
  test("withholds reasons when a walled Document is only read via request.cited, named zero-passage search, or unreadPartial (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const citedSentence = "Port A logged 500 sailings in spring.";
    const namedSentence = "Port A logged 600 sailings in spring.";
    const partialSentence = "Port A logged 700 sailings in spring.";
    const citedReason = "Port A logs 412 while the cited ledger states 991.";
    const namedReason = "Port A logs 412 while the searched ledger states 991.";
    const partialReason = "Port A logs 412 while the partial ledger states 884.";

    const plans: Record<string, Plan> = {
      [citedSentence]: {
        sort: "claim",
        verdict: "contradicted",
        quote: quoteA,
        says: citedReason,
      },
      [namedSentence]: {
        sort: "claim",
        reply: (call) => {
          const searches = call.results.filter((r) => r.tool === "search_documents");
          if (searches.length <= 1) {
            return {
              calls: [
                {
                  tool: "search_documents",
                  input: { document: "Ledger B", query: "zzzxxyy_no_match_token" },
                },
              ],
            };
          }
          const shown = searches.flatMap((s) => shownPassages(s.text));
          if (!call.results.some((r) => r.tool === "cite")) {
            const p = shown.find((each) => each.text.includes(quoteA)) ?? shown[0];
            return {
              calls: [
                {
                  tool: "cite",
                  input: { citations: [{ marker: 1, passage: p?.id, quote: quoteA }] },
                },
              ],
            };
          }
          return {
            text: `Verdict: contradicted\nExplanation: ${namedReason} [^1]\nEvidence: [1]`,
          };
        },
      },
      [partialSentence]: {
        sort: "claim",
        reply: (call) => {
          const searches = call.results.filter((r) => r.tool === "search_documents");
          if (searches.length <= 1) {
            return {
              calls: [
                {
                  tool: "search_documents",
                  input: { document: "Partial B", query: "zzzxxyy_no_match_token" },
                },
              ],
            };
          }
          const shown = searches.flatMap((s) => shownPassages(s.text));
          if (!call.results.some((r) => r.tool === "cite")) {
            const p = shown.find((each) => each.text.includes(quoteA)) ?? shown[0];
            return {
              calls: [
                {
                  tool: "cite",
                  input: { citations: [{ marker: 1, passage: p?.id, quote: quoteA }] },
                },
              ],
            };
          }
          return {
            text: `Verdict: contradicted\nExplanation: ${partialReason} [^1]\nEvidence: [1]`,
          };
        },
      },
    };

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel(plans), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    // Disjoint vocabulary so retrieveFirst never returns Ledger B or Partial B.
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nZebra quartz cobalt 991.",
    );
    const partialPath = join(sources, "Partial B.pdf");
    await writeFile(
      partialPath,
      buildPdf([{ lines: ["Velvet titanium orchard 884."] }], {
        xfa: '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread</record></xfa:data></xfa:datasets></xdp:xdp>',
      }),
    );
    const [openA, ledgerB, partialB] = await addAndProcess(core, [fileA, fileB, partialPath]);
    if (!openA || !ledgerB || !partialB) throw new Error("Expected Open A, Ledger B and Partial B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(partialB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Prompt and search paths", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      writeMind(client, [
        paragraph(
          randomUUID(),
          text("Port A logged 500 sailings in spring"),
          {
            type: "citation",
            attrs: {
              // Non-live passageId so citedSources skips session.show and ONLY request.cited records ledgerB.
              passageId: "non-live-passage",
              documentId: ledgerB.id,
              documentName: ledgerB.name,
              contentHash: ledgerB.contentHash,
              pageFrom: 1,
              pageTo: 1,
              quote: "Zebra quartz cobalt.",
              check: "not-found",
              checkReason: "quote-not-on-pages",
            },
          },
          text("."),
        ),
        paragraph(randomUUID(), text(namedSentence)),
        paragraph(randomUUID(), text(partialSentence)),
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const marks = markedSentences(client.blocks);
      expect(
        marks.find((m) => m.check.text === citedSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(ledgerB.id);
      expect(
        marks.find((m) => m.check.text === namedSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(ledgerB.id);
      expect(
        marks.find((m) => m.check.text === partialSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(partialB.id);

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          htmlText: htmlReaderFields(htmlText),
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      const openOut = await readAll();
      for (const figure of ["991", "884"]) {
        expect(openOut.csvText).toContain(figure);
        expect(openOut.htmlText).toContain(figure);
        expect(openOut.cmJson).toContain(figure);
      }

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      await core.assignDocumentGroup(partialB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.csvText).toContain("884");
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("884");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      await core.assignDocumentGroup(partialB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of ["991", "884"]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=when a walled Document is only referenced through request.figures worked-out figure inputs, its id lands in readBeyondEvidence and the judge's reason is withheld past a wall or out of reach (#4050); fails_when=worked-out figure inputs omit the Document id or leak its figure into CSV, PDF or check_mind.
  test("withholds reasons when a walled Document is only read via request.figures worked-out inputs (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const sentence = "Port A logged 500 sailings in spring.";
    const reason = "Port A logs 412 while the worked figure input gives 991.";

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(
      checkingModel({
        [sentence]: { sort: "claim", verdict: "contradicted", quote: quoteA, says: reason },
      }),
      { printer },
    );
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nZebra quartz cobalt 991.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Worked figures path", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      writeMind(client, [
        paragraph(
          randomUUID(),
          text("Port A logged "),
          calculatedFigureNode(
            {
              label: "Sailings",
              formula: "b - 491",
              inputs: [
                {
                  name: "b",
                  label: "Ledger B sailings",
                  citation: {
                    passageId: "p-ledger-b",
                    documentId: ledgerB.id,
                    documentName: ledgerB.name,
                    contentHash: ledgerB.contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: null,
                    quote: "Zebra quartz cobalt 991.",
                    check: "found",
                    checkReason: null,
                  },
                  number: {
                    chars: "991",
                    at: 20,
                    value: 991,
                    scale: 1,
                    scaleWord: null,
                    unit: { kind: "plain" },
                    decimals: 0,
                    approximate: false,
                    reading: null,
                  },
                  cell: null,
                  unitStatement: null,
                },
              ],
              value: 500,
              unit: { kind: "plain" },
              approximate: false,
              shown: "500",
              show: { language: "en", as: "number", decimals: 0, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
            },
            "fig-1",
          ),
          text(" sailings in spring."),
        ),
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const marks = markedSentences(client.blocks);
      expect(marks[0]?.check.parts?.[0]?.readBeyondEvidence).toContain(ledgerB.id);

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          htmlText: htmlReaderFields(htmlText),
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=decisionFirst records every other Passage's Document in readBeyondEvidence so its verdict reason is withheld once another Document it read moves behind a wall or out of reach (#4050); fails_when=createFirstReading drops unread Document ids or leaks the reason past a wall.
  test("withholds reasons when a walled Document is only read via decisionFirst (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const passageA = {
      passageId: "p-df-a",
      documentId: openA.id,
      documentName: openA.name,
      documentKind: "markdown" as const,
      contentHash: openA.contentHash,
      pageFrom: 1,
      pageTo: 1,
      text: quoteA,
      seq: 0,
      position: 0,
      windowFrom: 0,
      windowTo: 0,
    };
    const passageB = {
      passageId: "p-df-b",
      documentId: ledgerB.id,
      documentName: ledgerB.name,
      documentKind: "markdown" as const,
      contentHash: ledgerB.contentHash,
      pageFrom: 1,
      pageTo: 1,
      text: "Harbour B logged 991 sailings.",
      seq: 0,
      position: 0,
      windowFrom: 0,
      windowTo: 0,
    };

    const firstReading = createFirstReading({
      language: () => "en",
      walledDocument: () => null,
      walledFolderName: () => null,
      engine: {} as Parameters<typeof createFirstReading>[0]["engine"],
      evidence: {
        search: async () => ({ passages: [], excluded: [] }),
        best: async () => ({ passages: [passageA, passageB], excluded: [] }),
      },
      documents: {
        citationSource: (id) =>
          id === passageA.passageId
            ? {
                passageId: passageA.passageId,
                documentId: openA.id,
                documentName: openA.name,
                documentKind: "markdown",
                contentHash: openA.contentHash,
                pageFrom: 1,
                pageTo: 1,
                text: quoteA,
                documentDeleted: false,
                notCited: false,
                yourNoteAt: null,
                citedBy: null,
              }
            : null,
        pageTexts: () => [{ page: 1, text: quoteA, kind: "page" }],
        documentDate: () => null,
        searchableCount: () => 2,
        passagesBetween: () => [],
        searchableLanguages: () => [],
        searchableBySize: () => [
          { id: openA.id, name: openA.name },
          { id: ledgerB.id, name: ledgerB.name },
        ],
        savedBySearch: () => false,
      },
      recordAiUse: () => undefined,
      now: () => new Date(NOW),
    });

    const reader: DecisionReader = {
      model: { providerId: provider.id, modelId: "decision-model" },
      lines: {
        verdict: {
          supported: 0.98,
          contradicted: 0.9,
          band: 0.005,
          quote: { supported: 0.98, contradicted: 0.9 },
          sameAmount: 0.92,
          unsupported: 0.25,
        },
        firstReading: { supported: 0.8, contradicted: 0.5 },
      },
      ask: async (_state, questions) => {
        const answers: Record<string, number> = {};
        for (const key of Object.keys(questions)) {
          if (key.endsWith("_p2")) answers[key] = 0.02;
          else if (key.startsWith("C")) answers[key] = 0.96;
          else answers[key] = 0.02;
        }
        return answers;
      },
    };

    const claim = "Port A logged 500 sailings in spring.";
    const outReading = await firstReading(
      {
        claim,
        scope: { documentIds: null, excluded: new Map() },
        model: {
          model: {} as Parameters<typeof firstReading>[0]["model"]["model"],
          provider: {
            id: provider.id,
            kind: "ollama",
            catalogId: null,
            endpoint: null,
            baseUrl: null,
            service: null,
            hasApiKey: false,
          },
          modelId: "local-model",
          support: "tools",
          summarizesReasoning: false,
          capabilities: resolveCapabilities({ catalog: { tools: true } }),
        },
        signal: new AbortController().signal,
      },
      reader,
    );
    expect(outReading && "result" in outReading).toBe(true);
    if (!outReading || !("result" in outReading)) throw new Error("Expected decisionFirst result");
    expect(outReading.result.parts?.[0]?.versions.map((v) => v.documentId)).toContain(ledgerB.id);
    expect(outReading.result.parts?.[0]?.readBeyondEvidence).toBeUndefined();

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "DecisionFirst wall check",
          folderId: openFolder.id,
          markdown: "Seed.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const basis = checked(openA, claim, "contradicted", localModel, {
        scope: { folderId: openFolder.id, widened: false },
      });
      const mark = checkWithParts(basis, outReading.result.parts ?? []);
      writeMind(client, [
        paragraph(randomUUID(), text(claim, { type: "claimCheck", attrs: mark })),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: { claims?: { sentence: string; says: string | null }[] };
        };
        expect(cm.isError ?? false).toBe(false);
        return { rows, htmlText, cm: cm.structuredContent };
      };

      const openOut = await readAll();
      expect(openOut.rows[0]?.["What it says"]).toBe(quoteA);
      expect(openOut.cm?.claims?.[0]?.says).toBe(quoteA);

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.rows[0]?.["What it says"]).toBe(quoteA);
      expect(outOfReach.cm?.claims?.[0]?.says).toBe(quoteA);
      expect(checkMindReaderFields(outOfReach.cm)).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.rows[0]?.["What it says"]).toBe(quoteA);
      expect(htmlReaderFields(walledOut.htmlText)).toContain("Kept inside Private Folder");
      expect(htmlReaderFields(walledOut.htmlText)).not.toContain("991");
      expect(walledOut.cm?.claims?.[0]?.says).toBe(quoteA);
      expect(checkMindReaderFields(walledOut.cm)).not.toContain("991");
      expect(checkMindReaderFields(walledOut.cm)).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=legacy absence marks carrying readDocuments without readBeyondEvidence also withhold reasons past a wall or out of reach across CSV, PDF and check_mind (#4050); fails_when=readDocuments is ignored in readRecord for keptInside or reach.
  test("withholds reasons on legacy readDocuments marks past a wall or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      "# Open A\n\nPort A logged 412 sailings.",
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Legacy readDocuments", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const partReadSentence = "No harbour exceeded 500 sailings.";
      const checkReadSentence = "No winter ledger recorded 900 sailings.";
      const writeLegacyMarks = async () => {
        writeMind(client, [
          paragraph(
            randomUUID(),
            text(partReadSentence, {
              type: "claimCheck",
              attrs: checked(openA, partReadSentence, "contradicted", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                says: "Open A logs 412 while Ledger B logs 991.",
                parts: [
                  {
                    ...pendingPart({
                      span: { start: 0, end: partReadSentence.length },
                      kind: "fact",
                    }),
                    verdict: "contradicted",
                    evidence: [
                      {
                        passageId: "p-a",
                        documentId: openA.id,
                        documentName: openA.name,
                        contentHash: openA.contentHash,
                        pageFrom: 1,
                        pageTo: 1,
                        location: null,
                        quote: "Port A logged 412 sailings.",
                        check: "found",
                        checkReason: null,
                      },
                    ],
                    says: "Open A logs 412 while Ledger B logs 991.",
                    readDocuments: [
                      {
                        documentId: ledgerB.id,
                        documentName: ledgerB.name,
                        contentHash: ledgerB.contentHash,
                        locations: [],
                      },
                    ],
                    versions: [
                      { documentId: openA.id, contentHash: openA.contentHash },
                      { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                    ],
                  },
                ],
              }),
            }),
          ),
          paragraph(
            randomUUID(),
            text(checkReadSentence, {
              type: "claimCheck",
              attrs: checked(openA, checkReadSentence, "unsupported", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                evidence: null,
                says: null,
                unsupported: {
                  reason: "Ledger B shows 991 sailings without naming winter.",
                  covered: null,
                  uncovered: null,
                },
                readDocuments: [
                  {
                    documentId: ledgerB.id,
                    documentName: ledgerB.name,
                    contentHash: ledgerB.contentHash,
                    locations: [],
                  },
                ],
              }),
            }),
          ),
        ]);
        await client.settled();
      };
      await writeLegacyMarks();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          htmlText: htmlReaderFields(htmlText),
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      // check_mind above re-checked stale readDocuments marks; restore them before checking the wall.
      await writeLegacyMarks();
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=recordCites withholds passage, covered, uncovered, nearby and walled candidates past a wall in CSV/PDF and past reach in readRecord (#4050); fails_when=a walled or out-of-reach record cite leaks its passage, covered/uncovered text, nearby passage, or Document name.
  test("withholds recordCites passage, covered, uncovered, nearby and candidates past a wall or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, client, mind, out, localModel, tides } = setup;
    const sources = await createTempDataFolder();
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [ledgerB] = await addAndProcess(core, [fileB]);
    if (!ledgerB) throw new Error("Expected Ledger B");
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const cites: RecordCiteResult[] = [
      {
        raw: "Ex. 7 at 3",
        outcome: "partly",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 3, to: 3 },
        pageFrom: 3,
        pageTo: 3,
        passage: "Harbour B logged 991 sailings in spring.",
        covered: "991 sailings covered",
        uncovered: "991 cargo uncovered",
      },
      {
        raw: "ECF No. 41 at 5",
        outcome: "choose",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 5, to: 5 },
        pageFrom: 5,
        pageTo: 5,
        passage: "Candidate text 991.",
        candidates: [
          { id: ledgerB.id, name: ledgerB.name },
          { id: tides.id, name: tides.name },
        ],
      },
      {
        raw: "Dkt. 41 at 6",
        outcome: "not-found",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 6, to: 6 },
        pageFrom: 6,
        pageTo: 6,
        passage: "Not found 991.",
        nearby: {
          location: { kind: "page", from: 7, to: 7 },
          pageFrom: 7,
          pageTo: 7,
          passage: "Nearby passage mentions 991.",
        },
      },
    ];
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(RECORD_SENTENCE, {
          type: "claimCheck",
          attrs: checked(tides, RECORD_SENTENCE, "supported", localModel, {
            recordCites: cites,
          }),
        }),
      ),
    ]);
    await client.settled();

    // 1. Open: all record-cite details appear in CSV and PDF.
    const openSaved = await core.saveCheckRecord(mind.id);
    if (openSaved.status !== "saved") throw new Error(`Not saved: ${openSaved.status}`);
    const openCsv = readFileSync(
      join(out, `${openSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(openCsv).toContain("991 sailings covered");
    expect(openCsv).toContain("Nearby passage mentions 991.");
    expect(openCsv).toContain("Ledger B");

    // 2. Outside reach (readRecord with reach excluding ledgerB): all fields withheld, no folder name.
    const liveDocs = await core.listDocuments();
    const reachRec = readRecord({
      fragment: client.blocks,
      documents: liveDocs,
      kept: [],
      folderId: null,
      title: mind.title,
      personId: null,
      t: translatorFor("en"),
      language: "en",
      model: (_p, m) => ({ name: m ?? "", place: { kind: "this-computer" } }),
      readQuote: (a) => a.quote ?? null,
      reach: new Set([tides.id]),
    });
    expect(reachRec.recordCites).toHaveLength(3);
    for (const item of reachRec.recordCites) {
      expect(item.evidence).toBeNull();
      expect(item.covered).toBeNull();
      expect(item.uncovered).toBeNull();
      expect(item.nearby).toBeNull();
      expect(item.candidates.some((c) => c.id === ledgerB.id)).toBe(false);
    }
    expect(reachRec.recordCites[1]?.candidates.map((c) => c.id)).toEqual([tides.id]);

    // 3. Walled: CSV and PDF withhold all 991/Ledger B fields and show "Kept inside Private Folder".
    await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
    const walledSaved = await core.saveCheckRecord(mind.id);
    if (walledSaved.status !== "saved") throw new Error(`Not saved: ${walledSaved.status}`);
    const walledCsv = readFileSync(
      join(out, `${walledSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const walledHtml = printed.at(-1)?.body ?? "";
    for (const secret of [
      "991",
      "Ledger B",
      "sailings covered",
      "cargo uncovered",
      "Nearby passage",
    ]) {
      expect(csvReaderFields(walledCsv)).not.toContain(secret);
      expect(htmlReaderFields(walledHtml)).not.toContain(secret);
    }
    expect(walledCsv).toContain("Kept inside Private Folder");
    expect(walledHtml).toContain("Kept inside Private Folder");
    const rcRows = recordCiteRowsOf(walledCsv);
    expect(rcRows[1]?.["Documents to choose from"]).toBe("Tides");
  });

  // protects=readBeyondEvidence is stored once on ClaimCheckPart (never duplicated on check, check.figures, check.remainder, part.figures[].result or part.remainder), part.working.rows is gated on walling/reach, and table row-anchoring preserves readBeyondEvidence (#4050); fails_when=readBeyondEvidence is duplicated across nested fields or dropped by row-anchoring or working.rows leaks past a wall.
  test("stores readBeyondEvidence once on ClaimCheckPart across figures/remainder rollup, working.rows, and table row-anchoring (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const rowReason = "Port A logs 412 while Ledger B logs 991 sailings.";

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(
      checkingModel({
        "Spring Sailings: 500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
        "Sailings: 500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
        "500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
      }),
      { printer },
    );
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nSpring Sailings ledger B recorded 991 sailings.",
    );
    const fileC = await writeSourceFile(
      sources,
      "Open C.md",
      "# Open C\n\nHarbour C logged 388 sailings.",
    );
    const [openA, ledgerB, openC] = await addAndProcess(core, [fileA, fileB, fileC]);
    if (!openA || !ledgerB || !openC) throw new Error("Expected Open A, Ledger B, Open C");

    const citeA = {
      passageId: "p-open-a",
      documentId: openA.id,
      documentName: openA.name,
      contentHash: openA.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: quoteA,
      check: "found" as const,
      checkReason: null,
    };
    const citeB = {
      passageId: "p-ledger-b",
      documentId: ledgerB.id,
      documentName: ledgerB.name,
      contentHash: ledgerB.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Spring Sailings ledger B recorded 991 sailings.",
      check: "found" as const,
      checkReason: null,
    };

    // (a) Single-storage invariant across figures + remainder rollup.
    const figSentence = "Port A logged 500 sailings in spring.";
    const [figReading] = readFigures(figSentence);
    if (!figReading) throw new Error("Expected figure reading");
    const finding = emptyFigureFinding({
      id: "fig-rollup",
      locator: {
        kind: "text",
        from: { blockId: "b1", offset: 14 },
        to: { blockId: "b1", offset: 17 },
      },
      reading: figReading,
      calculated: null,
    });
    const builtPart = partWithResult(
      { kind: "fact", span: { start: 0, end: figSentence.length } },
      {
        verdict: "contradicted",
        evidence: citeA,
        says: "Port A logs 412 while figure check read 991.",
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
        excluded: [],
        figures: [
          {
            ...finding,
            result: {
              verdict: "contradicted",
              evidence: citeA,
              says: "Port A logs 412 while figure check read 991.",
              unsupported: null,
              calculation: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
              excluded: [],
              readBeyondEvidence: [ledgerB.id, openA.id],
            },
          },
        ],
        remainder: {
          verdict: "supported",
          evidence: citeA,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
          excluded: [],
          readBeyondEvidence: [openC.id],
        },
      },
    );
    const rollupMark = checkWithParts(checked(openA, figSentence, "contradicted", localModel), [
      builtPart,
    ]);
    // Stored ONCE on ClaimCheckPart only, stripped from nested figure/remainder and top-level mark.
    expect(rollupMark.parts?.[0]?.readBeyondEvidence).toEqual([ledgerB.id, openC.id]);
    expect("readBeyondEvidence" in rollupMark).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.figures?.[0] ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.remainder ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.parts?.[0]?.figures?.[0]?.result ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.parts?.[0]?.remainder ?? {})).toBe(false);

    // (b) working.rows + (c) table row-anchoring checked end-to-end.
    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Rollup working and table",
          folderId: openFolder.id,
          markdown: "Seed.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const workingSentence = "Combined table sailings totaled 500.";
      const workingMark = checkWithParts(
        checked(openA, workingSentence, "contradicted", localModel, {
          scope: { folderId: openFolder.id, widened: false },
        }),
        [
          partWithResult(
            { kind: "fact", span: { start: 0, end: workingSentence.length } },
            {
              verdict: "contradicted",
              evidence: citeA,
              says: "Analysis read Ledger B rows summing to 991.",
              unsupported: null,
              calculation: null,
              working: {
                title: "Sum sailings",
                code: "sum(rows)",
                rows: [{ citation: citeB, range: "A1:B10", count: 10 }],
                ranAt: NOW,
              },
              citedCaseUnchecked: false,
              citedCaseFound: false,
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
              excluded: [],
              readBeyondEvidence: [ledgerB.id],
            },
          ),
        ],
      );
      // beyondEvidenceIds omits ledgerB because working.rows holds it; read.ts must still gate working.rows.
      expect(workingMark.parts?.[0]?.readBeyondEvidence).toBeUndefined();

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(figSentence, {
            type: "claimCheck",
            attrs: { ...rollupMark, scope: { folderId: openFolder.id, widened: false } },
          }),
        ),
        paragraph(randomUUID(), text(workingSentence, { type: "claimCheck", attrs: workingMark })),
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraph(randomUUID(), text("Metric"))] },
                { type: "tableHeader", content: [paragraph(randomUUID(), text("Sailings"))] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraph(randomUUID(), text("Spring"))] },
                { type: "tableCell", content: [paragraph(randomUUID(), text("500"))] },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "changed",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          htmlText: htmlReaderFields(htmlText),
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=an older two-Part mark whose Part 1 cites open Document A with a reason naming Ledger B while Part 2 cites Ledger B withholds every Part's reason once Ledger B moves behind a wall or out of reach (#4050); fails_when=per-Part gating lets Part 1 leak Ledger B's figure into CSV, PDF or check_mind.
  test("withholds every Part's reason on an older multi-Part mark when any Part is behind a wall or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      "# Open A\n\nPort A moved 412 tonnes in winter.",
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nPrivate berth moved 991 tonnes in winter.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Older multi-part wall", folderId: openFolder.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      const part1Text = "Port A moved 500 tonnes in winter";
      const part2Text = "private berth tonnage doubled";
      const sentence = `${part1Text}, and ${part2Text}.`;
      const citeA = {
        documentId: openA.id,
        documentName: openA.name,
        contentHash: openA.contentHash,
        passageId: "p-open-a-1",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Port A moved 412 tonnes in winter.",
        check: "found" as const,
        checkReason: null,
      };
      const citeB = {
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        passageId: "p-ledger-b-1",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Private berth moved 991 tonnes in winter.",
        check: "found" as const,
        checkReason: null,
      };
      const leakingReason = "The cited Ledger B gives 991 tonnes, while Open A gives 412.";

      const mark = checkWithParts(
        checked(openA, sentence, "contradicted", localModel, {
          scope: { folderId: openFolder.id, widened: false },
          evidence: citeA,
        }),
        [
          {
            ...pendingPart({ span: { start: 0, end: part1Text.length }, kind: "fact" }),
            verdict: "contradicted",
            evidence: [citeA],
            says: leakingReason,
            versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: part1Text.length + 6, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "contradicted",
            evidence: [citeB],
            says: "Ledger B says 991 tonnes, not doubled.",
            versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
          },
        ],
      );
      writeMind(client, [
        paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: { sentence: string; parts?: { says: string | null }[] }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          rows,
          htmlText: htmlReaderFields(htmlText),
          cm: cm.structuredContent,
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      // 1. Move B behind a wall: User CSV & PDF (saved before check_mind can re-run stale marks)
      //    withhold BOTH Parts' reasons, and check_mind leaks neither 991 nor Ledger B nor Private Folder.
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of ["991", "Ledger B"]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      expect(
        walledOut.rows.find((r) => r.Kind === "Part" && r.Sentence === part1Text)?.["What it says"],
      ).toBe("");
      expect(
        walledOut.rows.find((r) => r.Kind === "Part" && r.Sentence === part2Text)?.["What it says"],
      ).toBe("");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");

      // 2. Restore the older two-Part mark and move B out of agent reach (non-walled):
      //    User CSV still sees 991, while agent reach record withholds BOTH Parts.
      writeMind(client, [
        paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
      ]);
      await client.settled();
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const agentReachRecord = readRecord({
        fragment: client.blocks,
        language: "en",
        documents: await core.listDocuments(),
        kept: [],
        folderId: openFolder.id,
        title: "Older multi-part wall",
        t: translatorFor("en"),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
        reach: new Set([openA.id]),
        keptInside: () => null,
      });
      expect(checkMindReaderFields(agentReachRecord)).not.toContain("991");
      expect(checkMindReaderFields(agentReachRecord)).not.toContain("Ledger B");
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("Ledger B");
    } finally {
      await agent.close();
    }
  });

  // protects=under a wall, a Contradicted mark written by a real scripted check whose shown evidence is visible says ONLY that visible quote (never a correction template or correction wording from any field of the record, even when the walled figure also appears in the visible quote — cranes and berths), while Unsupported stays withheld (#4050); fails_when=a walled figure or correction wording leaves via What it says or any other record field in CSV, PDF or check_mind.
  test("falls back strictly to the visible quote on Contradicted marks (cranes and berths) and leaks no correction wording (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const quoteCranes = "Port A has 3 cranes.";
    const sBerths = "Port A opened 2 berths in autumn.";
    const sCanary = "Port A operated 4 gates in autumn.";
    const sUnsup = "Port A tripled its crane count in autumn.";
    const canaryWording = "CANARY-CORRECTION-777";

    const model = checkingModel({
      [sBerths]: {
        verdict: "contradicted",
        quote: quoteCranes,
        says: "Ledger B says Port A opened 3 berths in autumn, not 2.",
        change: { from: "2", to: "3" },
      },
      [sCanary]: {
        verdict: "contradicted",
        quote: quoteCranes,
        says: "Ledger B says Port A operated 7 gates, not 4.",
        change: { from: "4 gates", to: canaryWording },
      },
      [sUnsup]: {
        verdict: "unsupported",
        quote: quoteCranes,
        says: "Ledger B records 3 berths, not tripled cranes.",
      },
    });
    const { core } = await startAgentsCore(model, { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      `# Open A\n\n${quoteCranes} Autumn cranes gates berths.`,
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nPort A opened 3 berths in autumn and operated 7 gates. Autumn cranes gates berths.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Cranes and berths", folderId: openFolder.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      writeMind(client, [
        paragraph(randomUUID(), text(sBerths)),
        paragraph(randomUUID(), text(sCanary)),
        paragraph(randomUUID(), text(sUnsup)),
      ]);
      await client.settled();

      const run = await core.checkMind({ requestId: randomUUID(), mindId, mode: "all" });
      expect(run.kind).toBe("checked");
      await client.settled();

      // Confirm the scripted check actually read both Documents and stored the correction on the mark,
      // while versions covers both Passages so readBeyondEvidence adds 0 bytes.
      const marks = markedSentences(client.blocks);
      const berthsMark = marks.find((m) => m.check.text === sBerths)?.check;
      const canaryMark = marks.find((m) => m.check.text === sCanary)?.check;
      expect(berthsMark?.parts?.[0]?.versions.map((v) => v.documentId)).toEqual(
        expect.arrayContaining([openA.id, ledgerB.id]),
      );
      expect(berthsMark?.parts?.[0]?.readBeyondEvidence).toBeUndefined();
      expect(berthsMark?.correction?.choices[0]?.wording).toBe("3");
      expect(canaryMark?.correction?.choices[0]?.wording).toBe(canaryWording);

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: { claims?: { sentence: string; says: string | null }[] };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          rows,
          htmlText: htmlReaderFields(htmlText),
          cm: cm.structuredContent,
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      // Move B out of agent reach first: agent gets ONLY Open A's visible quote, zero correction wording.
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      for (const secret of [
        "Ledger B",
        "The Document gives 3, not 2.",
        canaryWording,
        "operated 7 gates",
      ]) {
        expect(outOfReach.cmJson).not.toContain(secret);
      }
      expect(outOfReach.cm?.claims?.find((c) => c.sentence === sBerths)?.says).toBe(quoteCranes);
      expect(outOfReach.cm?.claims?.find((c) => c.sentence === sCanary)?.says).toBe(quoteCranes);
      expect(outOfReach.cm?.claims?.find((c) => c.sentence === sUnsup)?.says).toBeNull();

      // Move B behind a wall: CSV, PDF and check_mind ALL show ONLY Open A's visible quote,
      // never a correction template, never any correction wording in any field, and Unsupported stays empty.
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of [
        "Ledger B",
        "The Document gives 3, not 2.",
        canaryWording,
        "operated 7 gates",
        "not tripled cranes",
      ]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      expect(
        walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sBerths)?.[
          "What it says"
        ],
      ).toBe(quoteCranes);
      expect(
        walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sCanary)?.[
          "What it says"
        ],
      ).toBe(quoteCranes);
      expect(
        walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sUnsup)?.[
          "What it says"
        ],
      ).toBe("");
      expect(walledOut.cm?.claims?.find((c) => c.sentence === sBerths)?.says).toBe(quoteCranes);
      expect(walledOut.cm?.claims?.find((c) => c.sentence === sCanary)?.says).toBe(quoteCranes);
      expect(walledOut.cm?.claims?.find((c) => c.sentence === sUnsup)?.says).toBeNull();
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=check record Citation rows follow the same wall as sentence reasons: a Citation whose Passage is walled withholds both its verdict words and its Document name; a Citation judged in the same sentenceBatch prompt as a walled Passage withholds its verdict words; and an older Citation without stored batch documents takes the safe side under a wall or restricted reach across CSV, PDF, readRecord and check_mind (#4050); fails_when=a walled Citation's Document name, quote, or cross-batch verdict words leak.
  test("walls Citation rows (own Passage, batch peer, and older Citation safe side) in CSV, PDF, readRecord and check_mind (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const quoteA = "Port A logged 412 sailings in spring.";
    const quoteB = "Private berth logged 991 sailings in spring.";
    const sentA = "Port A logged 500 sailings in spring.";
    const sentB = "Private berth stayed busy in spring.";
    const answerText = `${sentA.slice(0, -1)}[^1]. ${sentB.slice(0, -1)}[^2].`;
    const leakingBatchVerdict = "Open A says 412 while Ledger B says 991 sailings.";

    const model = answeringModel("sailings spring", answerText, [quoteA, quoteB], {
      [sentA]: { verdict: "contradicted", quote: quoteA, says: leakingBatchVerdict },
      [sentB]: { verdict: "supported", quote: quoteB },
    });
    const { core } = await startAgentsCore(model, { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(sources, "Ledger B.md", `# Ledger B\n\n${quoteB}`);
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);

    // Run a real Answer + sentenceBatch check so verdictDocuments is written by answerCheck.
    const asked = await core.askInConversation({ text: "How many sailings in spring?" });
    if (!asked.asked) throw new Error("Not asked");
    await new Promise<void>((resolve) => {
      const stop = core.on("answer.finished", ({ answerId }) => {
        if (answerId === asked.answerId) {
          stop();
          resolve();
        }
      });
    });
    const judged = await answerJudged(core, asked.conversation.id, asked.answerId);
    const cite1 = judged.citations.find((c) => c.marker === 1);
    const cite2 = judged.citations.find((c) => c.marker === 2);
    expect(cite1?.check).toBe("contradicted");
    expect(cite1?.verdict).toBe(leakingBatchVerdict);
    expect(cite1?.verdictDocuments).toEqual(expect.arrayContaining([openA.id, ledgerB.id]));
    expect(cite2?.documentId).toBe(ledgerB.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Citation wall", folderId: openFolder.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const legacyCiteSentence = "Older citation claim without stored batch docs";
      const legacyVerdict = "OLDER-CITATION-VERDICT-888 from unknown batch.";
      const legacyFromAnswerSentence = "Older carried answer claim without readBeyondEvidence.";
      const legacyFromAnswerReason = "OLDER-CARRIED-ANSWER-777 from unknown batch.";
      // Write through real withAnswerChecks (the Add-to-Note path) so sentence marks carry batch verdictDocuments too.
      const carriedBlocks = withAnswerChecks(pageBlocks(judged), judged, null);
      writeMind(client, [
        ...carriedBlocks,
        paragraph(
          randomUUID(),
          text(legacyFromAnswerSentence, {
            type: "claimCheck",
            attrs: {
              id: randomUUID(),
              request: "",
              action: "check-against-documents",
              state: "unsupported",
              reason: null,
              detail: null,
              providerId: judged.model?.providerId ?? null,
              modelId: judged.model?.modelId ?? null,
              text: legacyFromAnswerSentence,
              evidence: null,
              says: legacyFromAnswerReason,
              unsupported: {
                reason: legacyFromAnswerReason,
                covered: null,
                uncovered: null,
                found: true,
              },
              calculation: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              scope: { folderId: openFolder.id, widened: false },
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
              excluded: [],
              checkedAt: CHECKED,
              fromAnswer: "older-answer-id",
            },
          }),
        ),
        paragraph(
          randomUUID(),
          text(legacyCiteSentence),
          {
            type: "citation",
            attrs: {
              passageId: cite1?.passageId ?? "p-open-a",
              documentId: openA.id,
              documentName: openA.name,
              contentHash: openA.contentHash,
              pageFrom: 1,
              pageTo: 1,
              quote: quoteA,
              check: "contradicted",
              checkReason: null,
              verdict: legacyVerdict,
            },
          },
          text("."),
        ),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText: csvReaderFields(csvText),
          rows,
          htmlText: htmlReaderFields(htmlText),
          cmJson: checkMindReaderFields(cm.structuredContent),
        };
      };

      // 1. No walled Folder exists yet: carried sentence mark, Citation rows, and older marks all show.
      const openOut = await readAll();
      expect(openOut.csvText).toContain(leakingBatchVerdict);
      expect(openOut.csvText).toContain("Ledger B");
      expect(openOut.csvText).toContain(legacyVerdict);
      expect(openOut.csvText).toContain(legacyFromAnswerReason);

      // 2. Move Ledger B out of agent reach (non-walled): agent readRecord withholds B's Document,
      //    the carried sentence mark's batch-peer reason, Citation 1's cross-batch verdict, and both older marks.
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const agentReachRecord = readRecord({
        fragment: client.blocks,
        language: "en",
        documents: await core.listDocuments(),
        kept: [],
        folderId: openFolder.id,
        title: "Citation wall",
        t: translatorFor("en"),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
        reach: new Set([openA.id]),
        keptInside: () => null,
      });
      const agentSent1 = agentReachRecord.sentences.find((s) => s.text.includes("500 sailings"));
      const agentLegacySent = agentReachRecord.sentences.find((s) =>
        s.text.includes("Older carried answer claim"),
      );
      expect(agentSent1?.says).toBe(quoteA);
      expect(agentLegacySent?.says).toBeNull();
      const agentCiteRows = agentReachRecord.citations;
      const agentCite1 = agentCiteRows.find(
        (c) => c.evidence?.name === "Open A" && c.text.includes("500"),
      );
      const agentCite2 = agentCiteRows.find((c) => c.text.includes("Private berth"));
      const agentLegacy = agentCiteRows.find((c) => c.text.includes("Older citation claim"));
      expect(agentCite1?.says).toBeNull();
      expect(agentCite2?.evidence).toBeNull();
      expect(agentCite2?.says).toBeNull();
      expect(agentLegacy?.says).toBeNull();

      // 3. Create walled Folder and move Ledger B behind it: CSV (both Sentence and Citation rows),
      //    PDF, and check_mind ALL withhold Ledger B, 991, cross-batch verdict, and both older marks.
      const walledFolder = await core.createLibraryGroup({
        name: "Private Folder",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of [
        "991 sailings",
        "Ledger B",
        leakingBatchVerdict,
        legacyVerdict,
        legacyFromAnswerReason,
      ]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      const sent1Row = walledOut.rows.find(
        (r) => r.Kind === "Sentence" && r.Sentence?.includes("500 sailings"),
      );
      const legacyFromAnswerRow = walledOut.rows.find(
        (r) => r.Kind === "Sentence" && r.Sentence?.includes("Older carried answer claim"),
      );
      expect(sent1Row?.["What it says"]).toBe(quoteA);
      expect(legacyFromAnswerRow?.["What it says"]).toBe("");
      const citRows = walledOut.rows.filter((r) => r.Kind === "Citation");
      const cit1Row = citRows.find((r) => r.Sentence?.includes("500 sailings"));
      const cit2Row = citRows.find((r) => r.Sentence?.includes("Private berth"));
      const legacyRow = citRows.find((r) => r.Sentence?.includes("Older citation claim"));
      expect(cit1Row).toMatchObject({ Document: "Open A", "What it says": "" });
      expect(cit2Row).toMatchObject({
        Document: "Kept inside Private Folder",
        Quote: "",
        "What it says": "",
      });
      expect(legacyRow).toMatchObject({ Document: "Open A", "What it says": "" });
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=an IncarnaMind-started conversation's reported explanation is gated on the Document ids it read or was handed through our Tools in that session (ids only, no hashes) rather than its whole reach: unread walled Documents never withhold an Open-A reason, read walled/out-of-reach Documents withhold the reason (Contradicted -> visible quote only), older/unknown-session marks take the safe side, and fixed no-reading lines (too-long) stay shown to every reader (#4050, #4392); fails_when=a conversation's session-read Document leaks, unread walled Documents falsely withhold, hashes are stored in checkRead, or too-long is blanked under a wall.
  test.each([false, true])(
    "gates a conversation AI's reported explanation on session-read Document ids (not whole reach) and keeps fixed no-reading lines (#4050, conversation files %s)",
    async (convFiles) => {
      const { printed, printer } = fakePrinter();
      const quoteA = "Port A logged 412 sailings in spring.";
      const sOpenOnly = "Port A logged 450 sailings in spring.";
      const sContra = "Port A logged 500 sailings in spring.";
      const sOver = "Port A doubled its spring sailings.";
      const sOldOutside = "Port A tripled its spring sailings.";
      const sTooLong = "Port A logged an overly long sentence that could not be checked.";
      const openOnlyReason = "Open A alone puts spring sailings at 412, not 450.";
      let createdMindId = "";
      let passageIdA = "";
      let folderAId = "";
      let folderBId = "";

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client) => client === "claude-code",
        async run(request) {
          request.started?.();
          const folder = filesFolderOf(request);
          const convAgent = await connectLegacyAgent(request.server);
          try {
            const created = (await convAgent.callTool({
              name: "create_mind",
              arguments: {
                title: "Outside AI session-read wall",
                folderId: folderAId,
                markdown: `${sOpenOnly}\n\n${sContra}\n\n${sOver}`,
              },
            })) as { structuredContent?: { mindId?: string } };
            createdMindId = created.structuredContent?.mindId ?? "";
            if (!createdMindId) throw new Error("Expected mindId");

            // Step A: Conversation reads ONLY Open A (never reads Ledger B) and reports sOpenOnly.
            const taskRes1 = (await convAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: createdMindId },
            })) as {
              isError?: boolean;
              structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
            };
            expect(taskRes1.isError ?? false).toBe(false);
            const task1 = taskRes1.structuredContent?.task;
            const sents1 = taskRes1.structuredContent?.sentences ?? [];
            const nOpenOnly = sents1.find((s) => s.text === sOpenOnly)?.n;
            if (!task1 || !nOpenOnly) throw new Error("Expected task1 and nOpenOnly");

            let citeA: string | { file: string; quote: string };
            if (folder) {
              const foundA = await fileCitation(folder, quoteA);
              if (!foundA) throw new Error("Expected laid-out Open A file");
              request.progress?.({
                kind: "own",
                id: "read-open-a",
                action: { kind: "read", value: foundA.file, inFolder: true },
                state: "done",
              });
              citeA = foundA;
            } else {
              const searchA = (await convAgent.callTool({
                name: "search",
                arguments: { query: "Port A logged 412 sailings", folderIds: [folderAId] },
              })) as { structuredContent?: { passages?: { passageId?: string }[] } };
              passageIdA = searchA.structuredContent?.passages?.[0]?.passageId ?? "";
              if (!passageIdA) throw new Error("Expected passageId for Open A");
              const citeRes = (await convAgent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId: passageIdA, quote: quoteA }] },
              })) as { structuredContent?: { citations?: { cite?: string | null }[] } };
              const citeTokenA = citeRes.structuredContent?.citations?.[0]?.cite;
              if (!citeTokenA) throw new Error("Expected cite token for Open A");
              citeA = citeTokenA;
            }

            const report1 = (await convAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: createdMindId,
                task: task1,
                results: [
                  {
                    n: nOpenOnly,
                    verdict: "contradicted",
                    cites: [citeA],
                    explanation: openOnlyReason,
                  },
                ],
              },
            })) as { isError?: boolean; structuredContent?: { marked?: number } };
            expect(report1.isError ?? false).toBe(false);
            expect(report1.structuredContent?.marked).toBe(1);

            // Step B: Now the conversation ALSO reads Ledger B in this session, then reports sContra
            // & sOver citing ONLY Open A while smuggling Ledger B's 991 into its explanations.
            if (folder) {
              const foundB = await fileCitation(
                folder,
                "Private harbour logged 991 sailings in spring.",
              );
              if (!foundB) throw new Error("Expected laid-out Ledger B file");
              request.progress?.({
                kind: "own",
                id: "read-ledger-b",
                action: { kind: "read", value: foundB.file, inFolder: true },
                state: "done",
              });
            } else {
              await convAgent.callTool({
                name: "search",
                arguments: { query: "Private harbour logged 991 sailings", folderIds: [folderBId] },
              });
            }
            const taskRes2 = (await convAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: createdMindId },
            })) as {
              isError?: boolean;
              structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
            };
            const task2 = taskRes2.structuredContent?.task;
            const sents2 = taskRes2.structuredContent?.sentences ?? [];
            const nContra = sents2.find((s) => s.text === sContra)?.n;
            const nOver = sents2.find((s) => s.text === sOver)?.n;
            if (!task2 || !nContra || !nOver)
              throw new Error("Expected task2 and sentence numbers");

            const report2 = (await convAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: createdMindId,
                task: task2,
                results: [
                  {
                    n: nContra,
                    verdict: "contradicted",
                    cites: [citeA],
                    explanation: "Open A says 412 sailings while Ledger B says 991 sailings.",
                  },
                  {
                    n: nOver,
                    verdict: "overstated",
                    cites: [citeA],
                    explanation: "Ledger B puts spring sailings at 991, not doubled.",
                  },
                ],
              },
            })) as { isError?: boolean; structuredContent?: { marked?: number } };
            expect(report2.isError ?? false).toBe(false);
            expect(report2.structuredContent?.marked).toBe(2);
            return { kind: "finished", reply: "Checked." };
          } finally {
            await convAgent.close();
          }
        },
      };

      const { core } = await startAgentsCore(checkingModel({}), {
        printer,
        ...(await ownAiWithFiles(ownAi, convFiles)),
      });
      const out = await createTempDataFolder();
      await core.setOutputLocation(out);
      const sources = await createTempDataFolder();
      const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
      const fileB = await writeSourceFile(
        sources,
        "Ledger B.md",
        "# Ledger B\n\nPrivate harbour logged 991 sailings in spring.",
      );
      const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
      if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

      const folderA = await core.createLibraryGroup({ name: "Folder A", description: "" });
      const folderB = await core.createLibraryGroup({ name: "Folder B", description: "" });
      folderAId = folderA.id;
      folderBId = folderB.id;
      await core.assignDocumentGroup(openA.id, folderA.id);
      await core.assignDocumentGroup(ledgerB.id, folderB.id);
      await core.setAgentsEnabled(true);

      // Wide Agent reaches BOTH Folder A and Folder B.
      const pair1 = await core.connectAgent({
        name: "Wide Agent",
        client: "claude-code",
        folderIds: [folderA.id, folderB.id],
        propose: true,
      });
      const hostMind = await core.createMind({ title: "Host", folderId: folderA.id });
      const turns: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (turn) => turns.push(turn));
      await core.askInNote({
        mindId: hostMind.id,
        words: "Write and check the note.",
        scope: { folderIds: [folderA.id, folderB.id], documentIds: [], tagIds: [] },
      });
      await expect
        .poll(() => turns.find((t) => t.state !== "working")?.state, { timeout: 10_000 })
        .toBe("landed");

      const mindId = createdMindId;
      if (!mindId) throw new Error("Expected created mindId");
      const wideAgent = await connectLegacyAgent(pair1.launch);
      try {
        // Verify MIND_CHECK_READ_FIELD stores Document ids ONLY (zero content hashes) and
        // report1 recorded ONLY Open A (not unread Ledger B), while report2 recorded Open A + Ledger B.
        const client = await connectToMind(core, mindId);
        const existingMarks = markedSentences(client.blocks);
        const mark1 = existingMarks.find((m) => m.check.text === sOpenOnly);
        const mark2 = existingMarks.find((m) => m.check.text === sContra);
        expect(checkReadOf(client.doc, mark1?.check.request ?? "")).toEqual([openA.id]);
        expect(checkReadOf(client.doc, mark2?.check.request ?? "")).toEqual(
          [openA.id, ledgerB.id].sort(),
        );
        const rawReadMap = JSON.stringify(client.doc.getMap(MIND_CHECK_READ_FIELD).toJSON());
        expect(rawReadMap).not.toContain(openA.contentHash);
        expect(rawReadMap).not.toContain(ledgerB.contentHash);

        // Append (a) an older outside mark with NO stored checkRead entry (safe side) and
        // (b) a fixed no-reading `too-long` outside mark (must show to every reader).
        const oldOutsideExplanation = "OLDER-OUTSIDE-EXPLANATION-666 from unrecorded session.";
        client.doc.transact(() => {
          const addOutsideMark = (sentence: string, attrs: ClaimCheckAttributes) => {
            const p = new Y.XmlElement("paragraph");
            p.setAttribute("id", randomUUID());
            const t = new Y.XmlText(sentence);
            t.format(0, sentence.length, { claimCheck: attrs });
            p.insert(0, [t]);
            client.blocks.insert(client.blocks.length, [p]);
          };
          addOutsideMark(sOldOutside, {
            id: randomUUID(),
            request: randomUUID(),
            action: "check-against-documents",
            state: "unsupported",
            reason: null,
            detail: null,
            providerId: null,
            modelId: "Legacy Agent",
            text: sOldOutside,
            evidence: null,
            says: null,
            unsupported: {
              word: "overstated",
              reason: oldOutsideExplanation,
              covered: null,
              uncovered: null,
              quoted: {
                passageId: passageIdA,
                documentId: openA.id,
                documentName: openA.name,
                contentHash: openA.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: quoteA,
                check: "found",
                checkReason: null,
              },
            },
            calculation: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            scope: { folderId: folderA.id, widened: false },
            versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
            excluded: [],
            checkedAt: CHECKED,
            outside: true,
          });
          addOutsideMark(sTooLong, {
            id: randomUUID(),
            request: randomUUID(),
            action: "check-against-documents",
            state: "not-checked",
            reason: "too-long",
            detail: null,
            providerId: null,
            modelId: "Wide Agent",
            text: sTooLong,
            evidence: null,
            says: null,
            unsupported: null,
            calculation: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            scope: { folderId: folderA.id, widened: false },
            versions: [],
            excluded: [],
            checkedAt: CHECKED,
            outside: true,
          });
        });
        await client.settled();

        const readAll = async () => {
          const saved = await core.saveCheckRecord(mindId);
          if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
          const csvText = readFileSync(
            join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
            "utf8",
          );
          const rows = recordRows(csvText);
          const htmlText = printed.at(-1)?.body ?? "";
          const cm = (await wideAgent.callTool({
            name: "check_mind",
            arguments: { mindId },
          })) as {
            isError?: boolean;
            structuredContent?: { claims?: { sentence: string; says: string | null }[] };
          };
          expect(cm.isError ?? false).toBe(false);
          return {
            csvText: csvReaderFields(csvText),
            rows,
            htmlText: htmlReaderFields(htmlText),
            cm: cm.structuredContent,
            cmJson: checkMindReaderFields(cm.structuredContent),
          };
        };

        // 1. Before any wall or narrowing: the User sees everything (including 991, older mark, too-long);
        //    Wide Agent sees 991 but not the older mark's reason, whose reads aren't known (#4080).
        const beforeWall = await readAll();
        expect(beforeWall.csvText).toContain(openOnlyReason);
        expect(beforeWall.csvText).toContain("991");
        expect(beforeWall.csvText).toContain(oldOutsideExplanation);
        expect(beforeWall.csvText).toContain("Too long to check in one piece.");
        expect(beforeWall.cmJson).toContain("991");
        expect(beforeWall.cmJson).not.toContain(oldOutsideExplanation);

        // 2. Narrow agent to Folder A only: check_mind KEEPS sOpenOnly's reason (never read Ledger B!)
        //    while withholding sContra/sOver's 991 and the older outside explanation; too-long stays shown.
        await core.updateAgent(pair1.pairing.id, { folderIds: [folderA.id] });
        const afterNarrow = await readAll();
        expect(afterNarrow.csvText).toContain("991");
        expect(afterNarrow.cm?.claims?.find((c) => c.sentence === sOpenOnly)?.says).toBe(
          openOnlyReason,
        );
        for (const secret of ["991", "Ledger B", oldOutsideExplanation]) {
          expect(afterNarrow.cmJson).not.toContain(secret);
        }
        expect(afterNarrow.cm?.claims?.find((c) => c.sentence === sContra)?.says).toBe(quoteA);
        expect(afterNarrow.cm?.claims?.find((c) => c.sentence === sOver)?.says).toBeNull();
        expect(afterNarrow.cm?.claims?.find((c) => c.sentence === sOldOutside)?.says).toBeNull();

        // 3. Create walled Folder and move Ledger B into it:
        //    sOpenOnly STILL shows its full reason (never read Ledger B!), too-long STILL shows its
        //    fixed line, while sContra (visible quote only), sOver, and sOldOutside ALL withhold 991 & old text.
        const walledFolder = await core.createLibraryGroup({
          name: "Private Folder",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
        const afterWall = await readAll();
        for (const secret of ["991", "Ledger B", oldOutsideExplanation]) {
          expect(afterWall.csvText).not.toContain(secret);
          expect(afterWall.htmlText).not.toContain(secret);
          expect(afterWall.cmJson).not.toContain(secret);
        }
        expect(
          afterWall.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOpenOnly)?.[
            "What it says"
          ],
        ).toBe(openOnlyReason);
        expect(
          afterWall.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sTooLong)?.[
            "What it says"
          ],
        ).toBe("Too long to check in one piece.");
        expect(
          afterWall.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.[
            "What it says"
          ],
        ).toBe(quoteA);
        expect(
          afterWall.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOver)?.[
            "What it says"
          ],
        ).toBe("");
        expect(
          afterWall.rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOldOutside)?.[
            "What it says"
          ],
        ).toBe("");
        expect(afterWall.htmlText).toContain("Kept inside Private Folder");
        expect(afterWall.cmJson).not.toContain("Private Folder");
      } finally {
        await wideAgent.close();
      }
    },
  );

  // protects=#4050 item 3: readRecord memoizes keptInside per Document id and computes readerSeesAllDocuments once per record, keeping 300 marks across 1,000 Documents with a walled Folder fast and bounded; fails_when=keptInside is called repeatedly per mark or readRecord slows past its bound.
  test("memoizes keptInside across 300 marks and 1,000 Documents within bound (#4050)", async () => {
    const setup = await setUp();
    const { core, client, localModel, tides } = setup;
    const docs: Document[] = [
      tides,
      ...Array.from({ length: 999 }, (_, i) => ({
        ...tides,
        id: `doc-${i + 1}`,
        name: `Document ${i + 1}`,
        contentHash: `hash-${i + 1}`,
      })),
    ];
    const walledId = "doc-500";
    const readIds = Array.from({ length: 120 }, (_, i) => `doc-${i + 1}`);
    const paragraphs = Array.from({ length: 300 }, (_, i) => {
      const sentence = `Sentence ${i + 1} reports ${100 + i} sailings.`;
      return paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "contradicted", localModel, {
            request: "shared-outside-req",
            outside: true,
            providerId: null,
            says: `Document says ${200 + i} sailings.`,
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          }),
        }),
      );
    });
    writeMind(client, paragraphs);
    client.doc.transact(() => {
      const map = client.doc.getMap(MIND_CHECK_READ_FIELD);
      map.set("set:shared-outside-req", readIds);
      map.set("req:shared-outside-req", "set:shared-outside-req");
    });
    await client.settled();

    let keptInsideCalls = 0;
    const record = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId: null,
      title: "Speed bound",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      keptInside: (id) => {
        keptInsideCalls += 1;
        return id === walledId ? "Private Folder" : null;
      },
      hasWall: true,
    });

    expect(record.sentences).toHaveLength(300);
    // At most one keptInside call per unique Document id touched (never 300 * 120 = 36,000, nor scanning all 1,000 docs).
    expect(keptInsideCalls).toBeLessThanOrEqual(readIds.length + 1);
    // Because none of the 120 read ids is walledId, every sentence's reason stays visible.
    expect(record.sentences[0]?.says).toBe("Document says 200 sailings.");
    void core;
  });

  // protects=#4050 item 4: for a reader with a wall, any stored Document id resolving to no live Document (deleted or re-imported with edited content) is unknown and closed across both extra read ids and cited Passages, while a reader with no wall is untouched; fails_when=deleting a Document opens a walled figure under a wall, or breaks deleted-Document display when no wall exists.
  test("closes gone Documents under a wall across read ids and cited Passages while leaving readers without a wall untouched (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const quoteB = "Private harbour logged 991 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(sources, "Ledger B.md", `# Ledger B\n\n${quoteB}`);
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    const mind = await core.createMind({ title: "Gone document wall", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const sExtraGone = "Port A logged 500 sailings in spring.";
    const sCitedGone = "Harbour B logged 1,000 sailings in spring.";
    const sCiteRowGone = "Citation row pointing to the removed source.";
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sExtraGone, {
          type: "claimCheck",
          attrs: checked(openA, sExtraGone, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: {
              passageId: "p-open-a",
              documentId: openA.id,
              documentName: openA.name,
              contentHash: openA.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: quoteA,
              check: "found",
              checkReason: null,
            },
            says: "Open A says 412 while deleted Ledger B says 991.",
            versions: [
              { documentId: openA.id, contentHash: openA.contentHash },
              { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(sCitedGone, {
          type: "claimCheck",
          attrs: checked(ledgerB, sCitedGone, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: {
              passageId: "p-ledger-b",
              documentId: ledgerB.id,
              documentName: ledgerB.name,
              contentHash: ledgerB.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: quoteB,
              check: "found",
              checkReason: null,
            },
            says: "Ledger B states 991 sailings.",
            versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(sCiteRowGone),
        {
          type: "citation",
          attrs: {
            passageId: "p-ledger-b",
            documentId: ledgerB.id,
            documentName: ledgerB.name,
            contentHash: ledgerB.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: quoteB,
            check: "contradicted",
            checkReason: null,
            verdict: "Ledger B says 991 sailings.",
            verdictDocuments: [ledgerB.id],
          },
        },
        text("."),
      ),
    ]);
    await client.settled();

    // Delete Ledger B completely (no live Document matches its id or contentHash).
    await core.deleteDocument(ledgerB.id);

    // 1. Reader with NO wall (zero kept-inside Folders): untouched — deleted Ledger B's kept quote & reasons still show.
    const savedNoWall = await core.saveCheckRecord(mind.id);
    if (savedNoWall.status !== "saved") throw new Error("Expected saved without wall");
    const csvNoWall = readFileSync(
      join(out, `${savedNoWall.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(csvReaderFields(csvNoWall)).toContain("991");
    expect(csvNoWall).toContain("Ledger B");

    // 2. Reader WITH a wall (even an empty kept-inside Folder): gone Ledger B is unknown -> CLOSED
    //    across extra read versions, cited Passages, and Citation rows (both CSV and PDF).
    await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    const savedWithWall = await core.saveCheckRecord(mind.id);
    if (savedWithWall.status !== "saved") throw new Error("Expected saved with wall");
    const csvWithWall = readFileSync(
      join(out, `${savedWithWall.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const htmlWithWall = printed.at(-1)?.body ?? "";
    expect(csvReaderFields(csvWithWall)).not.toContain("991");
    expect(htmlReaderFields(htmlWithWall)).not.toContain("991");
    expect(csvReaderFields(csvWithWall)).not.toContain("Ledger B");
    expect(htmlReaderFields(htmlWithWall)).not.toContain("Ledger B");
    // Extra-read sentence still falls back to its live, visible Open A quote only.
    const wallRows = recordRows(csvWithWall);
    expect(
      wallRows.find((r) => r.Kind === "Sentence" && r.Sentence === sExtraGone)?.["What it says"],
    ).toBe(quoteA);
    expect(
      wallRows.find((r) => r.Kind === "Sentence" && r.Sentence === sCitedGone)?.["What it says"],
    ).toBe("");
    expect(
      wallRows.find((r) => r.Kind === "Citation" && r.Sentence?.includes("Citation row"))?.[
        "What it says"
      ],
    ).toBe("");
  });

  // protects=#4050: an older multi-part or single-part Citation with an empty/old documentId whose contentHash resolves to a live Document in an outside agent's reach keeps its Document name and explanation in check_mind; fails_when=access.ts checks raw documentId before contentHash resolution.
  test("resolves older Citations with missing documentId via contentHash in check_mind Part mapper (#4050)", async () => {
    const { core } = await startAgentsCore(checkingModel({}));
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.txt", quoteA);
    const [openA] = await addAndProcess(core, [fileA]);
    if (!openA) throw new Error("Expected Open A");

    const folderA = await core.createLibraryGroup({ name: "Folder A", description: "" });
    const folderB = await core.createLibraryGroup({ name: "Folder B", description: "" });
    await core.assignDocumentGroup(openA.id, folderA.id);
    await core.setAgentsEnabled(true);
    const pair = await core.connectAgent({
      name: "Agent",
      client: "claude-code",
      folderIds: [folderA.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(pair.launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Older hash cite", folderId: folderA.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const sentence = "Port A opened early and kept the southern berth open.";
      const part1Text = "Port A opened early";
      const part2Text = "kept the southern berth open";
      const legacyCiteA = {
        passageId: "old-p-a",
        documentId: null as unknown as string,
        documentName: "Open A",
        contentHash: openA.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: quoteA,
        check: "found" as const,
        checkReason: null,
      };
      writeMind(client, [
        paragraph(
          randomUUID(),
          text(sentence, {
            type: "claimCheck",
            attrs: checked(openA, sentence, "unsupported", localModel, {
              scope: { folderId: folderA.id, widened: false },
              evidence: null,
              says: null,
              unsupported: {
                word: "overstated",
                reason: "Open A states 412 sailings, not early opening.",
                covered: null,
                uncovered: null,
                found: true,
              },
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: part1Text.length }, kind: "fact" }),
                  verdict: "unsupported",
                  evidence: [legacyCiteA],
                  unsupported: {
                    word: "overstated",
                    reason: "Open A states 412 sailings, not early opening.",
                    covered: null,
                    uncovered: null,
                    found: true,
                  },
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: sentence.indexOf(part2Text), end: sentence.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "supported",
                  evidence: [legacyCiteA],
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
              ],
            }),
          }),
        ),
      ]);
      await client.settled();

      const inReach = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
        isError?: boolean;
        structuredContent?: {
          claims?: { parts?: { document: string | null; says: string | null }[] }[];
        };
      };
      expect(inReach.isError ?? false).toBe(false);
      expect(inReach.structuredContent?.claims?.[0]?.parts?.[0]).toMatchObject({
        document: "Open A",
        says: "Open A states 412 sailings, not early opening.",
      });

      // Move Open A out of reach: now check_mind withholds both document and says.
      await core.assignDocumentGroup(openA.id, folderB.id);
      const outOfReach = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
        isError?: boolean;
        structuredContent?: {
          claims?: { parts?: { document: string | null; says: string | null }[] }[];
        };
      };
      expect(outOfReach.isError ?? false).toBe(false);
      expect(JSON.stringify(outOfReach.structuredContent)).not.toContain("412 sailings");
    } finally {
      await agent.close();
    }
  });

  // protects=Rule 1 (#4050): a standing connection opened by the User's own AI app is always unknown across reconnects so anything smuggled from an earlier connection is withheld under a wall; fails_when=a standing connection records a partial read list and leaks a figure read before reconnect.
  test("standing connection is always unknown across reconnects and goes the safe side under a wall (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nPrivate harbour logged 991 sailings in spring.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const folderA = await core.createLibraryGroup({ name: "Folder A", description: "" });
    const folderB = await core.createLibraryGroup({ name: "Folder B", description: "" });
    await core.assignDocumentGroup(openA.id, folderA.id);
    await core.assignDocumentGroup(ledgerB.id, folderB.id);
    await core.setAgentsEnabled(true);

    const pair = await core.connectAgent({
      name: "Standalone AI",
      client: "claude-code",
      folderIds: [folderA.id, folderB.id],
      propose: true,
    });

    // Connection 1 searches Ledger B and sees 991, then disconnects.
    const conn1 = await connectLegacyAgent(pair.launch);
    try {
      const searchB = (await conn1.callTool({
        name: "search",
        arguments: { query: "Private harbour logged 991 sailings", folderIds: [folderB.id] },
      })) as { structuredContent?: { passages?: { text?: string }[] } };
      expect(searchB.structuredContent?.passages?.[0]?.text).toContain("991");
    } finally {
      await conn1.close();
    }

    // Connection 2 reconnects (same pairing), cites ONLY Open A, and smuggles 991 from memory.
    const sContra = "Port A logged 500 sailings in spring.";
    const sOver = "Port A doubled its spring sailings.";
    let mindId = "";
    const conn2 = await connectLegacyAgent(pair.launch);
    try {
      const created = (await conn2.callTool({
        name: "create_mind",
        arguments: {
          title: "Reconnect leak",
          folderId: folderA.id,
          markdown: `${sContra}\n\n${sOver}`,
        },
      })) as { structuredContent?: { mindId?: string } };
      mindId = created.structuredContent?.mindId ?? "";
      if (!mindId) throw new Error("Expected mindId");

      const searchA = (await conn2.callTool({
        name: "search",
        arguments: { query: "Port A logged 412 sailings", folderIds: [folderA.id] },
      })) as { structuredContent?: { passages?: { passageId?: string }[] } };
      const passageIdA = searchA.structuredContent?.passages?.[0]?.passageId ?? "";
      const citeRes = (await conn2.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: passageIdA, quote: quoteA }] },
      })) as { structuredContent?: { citations?: { cite?: string | null }[] } };
      const citeTokenA = citeRes.structuredContent?.citations?.[0]?.cite;
      if (!citeTokenA) throw new Error("Expected citeTokenA");

      const taskRes = (await conn2.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      })) as { structuredContent?: { task?: string; sentences?: { n: number; text: string }[] } };
      const task = taskRes.structuredContent?.task ?? "";
      const sents = taskRes.structuredContent?.sentences ?? [];
      const nContra = sents.find((s) => s.text === sContra)?.n;
      const nOver = sents.find((s) => s.text === sOver)?.n;
      if (!task || !nContra || !nOver) throw new Error("Expected task and sentence numbers");

      const reported = (await conn2.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task,
          results: [
            {
              n: nContra,
              verdict: "contradicted",
              cites: [citeTokenA],
              explanation: "Open A says 412 sailings while Ledger B says 991 sailings.",
            },
            {
              n: nOver,
              verdict: "overstated",
              cites: [citeTokenA],
              explanation: "Ledger B says 991 sailings.",
            },
          ],
        },
      })) as { isError?: boolean; structuredContent?: { marked?: number } };
      expect(reported.isError ?? false).toBe(false);
      expect(reported.structuredContent?.marked).toBe(2);
    } finally {
      await conn2.close();
    }

    // Standing connection recorded NO read set (unknown, null).
    const client = await connectToMind(core, mindId);
    const marks = markedSentences(client.blocks);
    expect(marks).toHaveLength(2);
    for (const m of marks) {
      expect(checkReadOf(client.doc, m.check.request)).toBeNull();
    }

    // Without any walled Folder, reasons show as before.
    const savedOpen = await core.saveCheckRecord(mindId);
    if (savedOpen.status !== "saved") throw new Error("Expected saved without wall");
    const csvOpen = readFileSync(
      join(out, `${savedOpen.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(csvReaderFields(csvOpen)).toContain("991");

    // Move Ledger B into a Folder kept inside: CSV and PDF hide 991 and Ledger B.
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
    const savedWalled = await core.saveCheckRecord(mindId);
    if (savedWalled.status !== "saved") throw new Error("Expected saved with wall");
    const csvWalled = readFileSync(
      join(out, `${savedWalled.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const htmlWalled = printed.at(-1)?.body ?? "";
    expect(csvReaderFields(csvWalled)).not.toContain("991");
    expect(htmlReaderFields(htmlWalled)).not.toContain("991");
    expect(csvReaderFields(csvWalled)).not.toContain("Ledger B");
    expect(htmlReaderFields(htmlWalled)).not.toContain("Ledger B");
    const rowsWalled = recordRows(csvWalled);
    expect(
      rowsWalled.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.["What it says"],
    ).toBe(quoteA);
    expect(
      rowsWalled.find((r) => r.Kind === "Sentence" && r.Sentence === sOver)?.["What it says"],
    ).toBe("");
  });

  // protects=Rule 2 (#4050): every Tool registered in AGENT_TOOLS and served by MCP declares either "records" or "shows-nothing", and an undeclared Tool makes the session unknown; fails_when=a new Tool is added without a disclosure declaration or fails open.
  test("every MCP Tool declares its Document disclosure and an undeclared Tool makes the session unknown (#4050)", async () => {
    const { core } = await startAgentsCore(checkingModel({}));
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.setAgentsEnabled(true);
    const pair = await core.connectAgent({
      name: "Registry Agent",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(pair.launch);
    try {
      const { tools } = await agent.listTools();
      expect(tools.length).toBeGreaterThan(0);
      for (const tool of tools) {
        expect(AGENT_TOOLS).toContain(tool.name);
        const declared = AGENT_TOOL_DISCLOSURE[tool.name as AgentToolName];
        expect(declared === "records" || declared === "shows-nothing").toBe(true);
      }
      for (const name of AGENT_TOOLS) {
        const declared = AGENT_TOOL_DISCLOSURE[name];
        expect(declared === "records" || declared === "shows-nothing").toBe(true);
      }
    } finally {
      await agent.close();
    }

    expect(() => assertToolDeclared("future_undeclared_tool" as AgentToolName)).toThrow(
      /no Document disclosure declaration/,
    );

    const recorded: string[] = [];
    let unknown = false;
    recordToolDisclosure(
      "propose_sorting",
      { documentIds: ["doc-a"] },
      {
        noteRead: (ids) => recorded.push(...ids),
        markUnknown: () => {
          unknown = true;
        },
      },
    );
    expect(recorded).toEqual([]);
    expect(unknown).toBe(false);

    recordToolDisclosure(
      "future_undeclared_tool",
      { documentIds: ["doc-a"] },
      {
        noteRead: (ids) => recorded.push(...ids),
        markUnknown: () => {
          unknown = true;
        },
      },
    );
    expect(recorded).toEqual([]);
    expect(unknown).toBe(true);
  });

  // protects=Rule 2 (#4050, #4392): read_deck records the deck in a conversation's session reads so walling the deck hides smuggled figures in CSV and PDF; fails_when=read_deck is omitted from session read tracking.
  test.each([false, true])(
    "read_deck records the deck in a conversation's session reads so walling it hides smuggled figures (#4050, conversation files %s)",
    async (convFiles) => {
      const { printed, printer } = fakePrinter();
      const quoteA = "Port A logged 412 sailings in spring.";
      const deckLine = "Private harbour logged 991 sailings in spring.";
      const sContra = "Port A logged 500 sailings in spring.";
      const sOver = "Port A doubled its spring sailings.";
      let folderAId = "";
      let deckId = "";
      let createdMindId = "";

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client) => client === "claude-code",
        async run(request) {
          request.started?.();
          const folder = filesFolderOf(request);
          const convAgent = await connectLegacyAgent(request.server);
          try {
            const deckRes = (await convAgent.callTool({
              name: "read_deck",
              arguments: { documentId: deckId },
            })) as { isError?: boolean; structuredContent?: Pick<ReadDeckResult, "slides"> };
            expect(deckRes.isError ?? false).toBe(false);
            expect(
              deckRes.structuredContent?.slides[0]?.shapes.flatMap(
                (shape) => shape.paragraphs ?? [],
              ),
            ).toContain(deckLine);

            const created = (await convAgent.callTool({
              name: "create_mind",
              arguments: {
                title: "Deck read wall",
                folderId: folderAId,
                markdown: `${sContra}\n\n${sOver}`,
              },
            })) as { structuredContent?: { mindId?: string } };
            createdMindId = created.structuredContent?.mindId ?? "";

            let citeA: string | { file: string; quote: string };
            if (folder) {
              const foundA = await fileCitation(folder, quoteA);
              if (!foundA) throw new Error("Expected laid-out Open A file");
              request.progress?.({
                kind: "own",
                id: "read-open-a-deck",
                action: { kind: "read", value: foundA.file, inFolder: true },
                state: "done",
              });
              citeA = foundA;
            } else {
              const searchA = (await convAgent.callTool({
                name: "search",
                arguments: { query: "Port A logged 412 sailings", folderIds: [folderAId] },
              })) as { structuredContent?: { passages?: { passageId?: string }[] } };
              const passageIdA = searchA.structuredContent?.passages?.[0]?.passageId ?? "";
              const citeRes = (await convAgent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId: passageIdA, quote: quoteA }] },
              })) as { structuredContent?: { citations?: { cite?: string | null }[] } };
              const citeTokenA = citeRes.structuredContent?.citations?.[0]?.cite;
              if (!citeTokenA) throw new Error("Expected citeTokenA");
              citeA = citeTokenA;
            }

            const taskRes = (await convAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: createdMindId },
            })) as {
              structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
            };
            const task = taskRes.structuredContent?.task ?? "";
            const sents = taskRes.structuredContent?.sentences ?? [];
            const nContra = sents.find((s) => s.text === sContra)?.n;
            const nOver = sents.find((s) => s.text === sOver)?.n;
            if (!task || !nContra || !nOver) throw new Error("Expected task and sentence numbers");

            const reported = (await convAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: createdMindId,
                task,
                results: [
                  {
                    n: nContra,
                    verdict: "contradicted",
                    cites: [citeA],
                    explanation: "Open A says 412 while Ledger Deck says 991.",
                  },
                  {
                    n: nOver,
                    verdict: "overstated",
                    cites: [citeA],
                    explanation: "Ledger Deck says 991 sailings.",
                  },
                ],
              },
            })) as { isError?: boolean; structuredContent?: { marked?: number } };
            expect(reported.isError ?? false).toBe(false);
            expect(reported.structuredContent?.marked).toBe(2);
            return { kind: "finished", reply: "Checked." };
          } finally {
            await convAgent.close();
          }
        },
      };

      const { core } = await startAgentsCore(checkingModel({}), {
        printer,
        ...(await ownAiWithFiles(ownAi, convFiles)),
      });
      const out = await createTempDataFolder();
      await core.setOutputLocation(out);
      const sources = await createTempDataFolder();
      const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
      const deckPath = join(sources, "Ledger Deck.pptx");
      await writeFile(
        deckPath,
        plainDeck([
          {
            title: "Ledger Deck",
            lines: [deckLine],
          },
        ]),
      );
      const [openA, deckDoc] = await addAndProcess(core, [fileA, deckPath]);
      if (!openA || !deckDoc) throw new Error("Expected Open A and Ledger Deck");
      deckId = deckDoc.id;

      const folderA = await core.createLibraryGroup({ name: "Folder A", description: "" });
      const folderB = await core.createLibraryGroup({ name: "Folder B", description: "" });
      folderAId = folderA.id;
      await core.assignDocumentGroup(openA.id, folderA.id);
      await core.assignDocumentGroup(deckDoc.id, folderB.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Deck Agent",
        client: "claude-code",
        folderIds: [folderA.id, folderB.id],
        propose: true,
      });

      const hostMind = await core.createMind({ title: "Deck host", folderId: folderA.id });
      const turns: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (turn) => turns.push(turn));
      await core.askInNote({ mindId: hostMind.id, words: "Read the deck and check." });
      await expect
        .poll(() => turns.find((t) => t.state !== "working")?.state, { timeout: 10_000 })
        .toBe("landed");

      const client = await connectToMind(core, createdMindId);
      const marks = markedSentences(client.blocks);
      expect(marks).toHaveLength(2);
      expect(checkReadOf(client.doc, marks[0]?.check.request ?? "")).toEqual(
        [openA.id, deckDoc.id].sort(),
      );

      // Move Ledger Deck into a kept-inside Folder: CSV & PDF hide 991 and Ledger Deck.
      const walledFolder = await core.createLibraryGroup({
        name: "Private Folder",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(deckDoc.id, walledFolder.id);
      const saved = await core.saveCheckRecord(createdMindId);
      if (saved.status !== "saved") throw new Error("Expected saved");
      const csv = readFileSync(
        join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
        "utf8",
      );
      const html = printed.at(-1)?.body ?? "";
      expect(csvReaderFields(csv)).not.toContain("991");
      expect(htmlReaderFields(html)).not.toContain("991");
      expect(csvReaderFields(csv)).not.toContain("Ledger Deck");
      expect(htmlReaderFields(html)).not.toContain("Ledger Deck");
      const rows = recordRows(csv);
      expect(
        rows.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.["What it says"],
      ).toBe(quoteA);
      expect(
        rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOver)?.["What it says"],
      ).toBe("");
    },
  );

  // protects=Rule 2 (#4050): every Tool declared "records" in AGENT_TOOL_DISCLOSURE records its disclosed Document ids (all 23 Tools, plus live meeting opening prompt and second-order check reasons); fails_when=any declared "records" Tool omits disclosed Document ids, fails to flip unknown, or is omitted from this coverage check.
  test("every declared Tool records disclosed Documents in a conversation session, including live meetings and second-order check reasons (#4050)", async () => {
    const testedTools = new Set<AgentToolName>();
    const passageB = {
      passageId: "p-b",
      documentId: "doc-b",
      documentName: "Ledger B",
      documentKind: "markdown" as const,
      contentHash: "hash-b",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      position: 0,
      seq: 0,
      windowFrom: 0,
      windowTo: 36,
      text: "Private harbour logged 991 sailings.",
    };
    const makeConvAccess = (overrides: Parameters<typeof accessAnswering>[1] = {}) => {
      const sessions = createConversationSessions();
      sessions.begin("conv-1", false);
      const shares = new Map<string, CheckShare>();
      const grant: ConversationRun = {
        kind: "conversation",
        tools: [...CONVERSATION_TOOLS, "read_request"],
        front: { mindId: "mind-1", selection: null, words: "check", folder: "/conv" },
        calling: () => ({
          own: new Set<string>(),
          asked: () => {},
          called: () => {},
          stopped: () => false,
          ended: () => {},
          checkShare: (targetMindId, create) => {
            let share = shares.get(targetMindId);
            if (!share && create) {
              share = newCheckShare();
              shares.set(targetMindId, share);
            }
            return share;
          },
        }),
        noteDocumentsRead: (ids) => sessions.noteRead("conv-1", ids),
        markReadsUnknown: () => sessions.markUnknown("conv-1"),
        sessionReads: () => sessions.reads("conv-1"),
      };
      const baseAdmit = (id: string) => ({
        id,
        name: "Codex",
        folderIds: ["coast"],
        createdAt: "2026-10-01T00:00:00.000Z",
        propose: true,
      });
      const access = accessAnswering(
        { asked: false, reason: "not-ready" },
        {
          admit: baseAdmit,
          reachOf: baseAdmit,
          documentsIn: () => ["doc-a", "doc-b"],
          documentsNamed: (ids) =>
            ids.map((id) => ({
              id,
              name: id === "doc-b" ? "Ledger B" : "Open A",
              kind: "markdown",
            })),
          liveDocuments: () => [
            { id: "doc-a", name: "Open A", contentHash: "hash-a" },
            { id: "doc-b", name: "Ledger B", contentHash: "hash-b" },
          ],
          libraryLists: () => ({
            source: { kind: "library" },
            documents: { columns: [], rows: [] },
            folders: { columns: [], rows: [] },
            notes: { columns: [], rows: [] },
          }),
          mindBlocks: (_id, read) => read(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
          record: (activity) => {
            if (activity.outcome === "done" && activity.tool) testedTools.add(activity.tool);
          },
          reportError: (error) => {
            throw error;
          },
          ...overrides,
        },
        grant,
      );
      return { access, reads: () => sessions.reads("conv-1") };
    };

    // 1. list_sorting records listed Document ids.
    {
      const { access, reads } = makeConvAccess({
        sorting: {
          list: () => ({
            documents: [
              {
                id: "doc-b",
                name: "Ledger B",
                kind: "pdf",
                folderId: "coast",
                text: "991",
                version: "v1",
              },
            ],
            total: 1,
            folders: [],
            tags: [],
            next: null,
          }),
          submit: () => ({ taken: { waiting: 0 }, documentIds: [] }),
        },
      });
      await access.listSorting();
      expect(reads()).toEqual(["doc-b"]);
    }

    // 2. list_minds records documentList and unread Document ids.
    {
      const { access, reads } = makeConvAccess({
        withoutPassages: () => [{ id: "doc-u", name: "Pending B", status: "queued" }],
      });
      await access.listMinds();
      expect(reads()).toEqual(expect.arrayContaining(["doc-a", "doc-b", "doc-u"]));
    }

    // 3. read_canvas records cited Document ids.
    {
      const { access, reads } = makeConvAccess({
        canvases: {
          list: () => [],
          get: () => ({
            id: "canvas-1",
            title: "Board Chart",
            folderId: "coast",
            pairingId: "pairing",
            agent: "Codex",
            version: 1,
            createdAt: CHECKED,
            updatedAt: CHECKED,
          }),
          version: async () => ({
            number: 1,
            title: "Board Chart",
            html: "<p>991 sailings</p>",
            files: [],
            citations: [
              {
                token: "tok-b",
                passageId: "p-b",
                documentId: "doc-b",
                documentName: "Ledger B",
                contentHash: "hash-b",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "991 sailings",
              },
            ],
          }),
          publish: async () => {
            throw new Error("unused");
          },
          update: async () => {
            throw new Error("unused");
          },
        },
      });
      await access.readCanvas({ canvasId: "canvas-1" });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 4. create_mind records Passage excerpt on not-found inline Passage quote.
    {
      const { access, reads } = makeConvAccess({
        passage: (id) =>
          id === "p-b"
            ? {
                passageId: "p-b",
                documentId: "doc-b",
                documentName: "Ledger B",
                documentKind: "markdown",
                contentHash: "hash-b",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                position: 0,
                seq: 0,
                windowFrom: 0,
                windowTo: 36,
                text: "Private harbour logged 991 sailings.",
              }
            : null,
        citing: {
          citeQuote: () => ({
            passageId: "p-b",
            documentId: "doc-b",
            documentName: "Ledger B",
            contentHash: "hash-b",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "wrong quote",
            check: "not-found",
            checkReason: "quote-not-on-pages",
          }),
          locate: () => null,
        },
        createMind: (title, folderId) => ({
          id: "mind-new",
          title,
          autoTitle: "",
          kind: "note",
          folderId,
          createdAt: NOW,
          updatedAt: NOW,
        }),
        editMind: (_id, edit) => edit(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
        checkTask: () => ({ ok: true, value: { task: "t", sentences: [] } }),
      });
      const made = await access.createMind({
        title: "Probe",
        folderId: "coast",
        markdown: "Claim [cite:p-b: wrong quote].",
      });
      expect(made.citations[0]?.text).toContain("991 sailings.");
      expect(reads()).toEqual(["doc-b"]);
    }

    // 4b. propose_changes records Passage excerpt on not-found inline Passage quote.
    {
      const ydoc = new Y.Doc();
      const blocks = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "blk-1");
      p.insert(0, [new Y.XmlText("Seed.")]);
      blocks.insert(0, [p]);
      const { access, reads } = makeConvAccess({
        minds: () => [
          {
            id: "mind-edit",
            title: "Editable",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        mindBlocks: (_id, read) => read(blocks),
        editMind: (_id, edit) => edit(blocks),
        passage: (id) =>
          id === "p-b"
            ? {
                passageId: "p-b",
                documentId: "doc-b",
                documentName: "Ledger B",
                documentKind: "markdown",
                contentHash: "hash-b",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                position: 0,
                seq: 0,
                windowFrom: 0,
                windowTo: 36,
                text: "Private harbour logged 991 sailings.",
              }
            : null,
        citing: {
          citeQuote: () => ({
            passageId: "p-b",
            documentId: "doc-b",
            documentName: "Ledger B",
            contentHash: "hash-b",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "wrong quote",
            check: "not-found",
            checkReason: "quote-not-on-pages",
          }),
          locate: () => null,
        },
        checkTask: () => ({ ok: true, value: { task: "t", sentences: [] } }),
      });
      const read = await access.readMind({ mindId: "mind-edit", named: true });
      const proposed = await access.proposeChanges({
        mindId: "mind-edit",
        version: read.version ?? "",
        changes: [{ paragraph: "¶1", text: "Updated [cite:p-b: wrong quote]." }],
      });
      expect(proposed.citations[0]?.text).toContain("991 sailings.");
      expect(reads()).toEqual(["doc-b"]);
    }

    // 5. read_mind (markdown mode) records unverified Citation Document ids.
    {
      const { access, reads } = makeConvAccess({
        minds: () => [
          {
            id: "mind-1",
            title: "Note",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        mindMarkdown: (_id, renderCite) => {
          const rendered = renderCite({
            passageId: "p-b",
            documentId: "doc-b",
            documentName: "Ledger B",
            contentHash: "hash-b",
            quote: "991",
            check: "not-found",
          });
          return `Claim (${rendered.source}).`;
        },
        checkTask: () => ({ ok: true, value: { task: "t", sentences: [] } }),
      });
      const read = await access.readMind({ mindId: "mind-1" });
      expect(read.markdown).toContain("Ledger B");
      expect(reads()).toEqual(["doc-b"]);
    }

    // 6. check_citations records checked Document ids.
    {
      const { access, reads } = makeConvAccess({
        citations: {
          find: (_p, tok) =>
            tok === "bbbbbbbb"
              ? {
                  pairingId: "pairing",
                  token: "bbbbbbbb",
                  passageId: "p-b",
                  documentId: "doc-b",
                  documentName: "Ledger B",
                  contentHash: "hash-b",
                  pageFrom: 1,
                  pageTo: 1,
                  location: null,
                  quote: "991",
                }
              : null,
          near: () => [],
          mint: () => {
            throw new Error("unused");
          },
          documentsOf: () => new Set(),
        },
        recheck: () => ({
          check: "found",
          checkReason: null,
          contentHash: "hash-b",
          passageId: "p-b",
          pageFrom: 1,
          pageTo: 1,
          location: null,
        }),
      });
      await access.checkCitations({ text: "Harbour [cite:bbbbbbbb]." });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 7. read_request records open/selected Documents and marks check-fix requests unknown.
    {
      const { access, reads } = makeConvAccess({
        requests: {
          ofPairing: () => [
            {
              id: "req-1",
              pairingId: "pairing",
              mindId: null,
              title: "Ledger B",
              text: "Check selected text: 991 sailings.",
              sentences: [],
              named: { open: ["doc-b"], folders: [], documents: ["doc-a"] },
              createdAt: NOW,
              readAt: null,
            },
          ],
          markRead: () => ({
            id: "req-1",
            pairingId: "pairing",
            mindId: null,
            title: "Ledger B",
            text: "Check selected text: 991 sailings.",
            sentences: [],
            named: { open: ["doc-b"], folders: [], documents: ["doc-a"] },
            createdAt: NOW,
            readAt: NOW,
          }),
          forMind: () => [],
        },
      });
      await access.readRequest({});
      expect(reads()).toEqual(expect.arrayContaining(["doc-b", "doc-a"]));

      const fixReq = makeConvAccess({
        minds: () => [
          {
            id: "mind-1",
            title: "Note",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        requests: {
          ofPairing: () => [
            {
              id: "req-fix",
              pairingId: "pairing",
              mindId: "mind-1",
              title: "Note",
              text: "Fix 1 sentence: Ledger B says 991.",
              sentences: [{ sentence: "Port A logged 500 sailings.", checkId: "c1" }],
              named: null,
              createdAt: NOW,
              readAt: null,
            },
          ],
          markRead: () => ({
            id: "req-fix",
            pairingId: "pairing",
            mindId: "mind-1",
            title: "Note",
            text: "Fix 1 sentence: Ledger B says 991.",
            sentences: [{ sentence: "Port A logged 500 sailings.", checkId: "c1" }],
            named: null,
            createdAt: NOW,
            readAt: NOW,
          }),
          forMind: () => [],
        },
      });
      await fixReq.access.readRequest({});
      expect(fixReq.reads()).toBeNull();
    }

    // 8. hand_over_file records claim backing Documents AND flips unknown when claim readSetUnknown is true.
    {
      const baseHandOver: Parameters<typeof accessAnswering>[1] = {
        readNamed: async () => ({
          kind: "read",
          path: "/conv/file.pdf",
          bytes: new Uint8Array([1, 2, 3]),
        }),
        handOver: async () => ({
          file: {
            id: "hf-1",
            pairingId: "pairing",
            agent: "Codex",
            title: "file",
            kind: "pdf",
            folderId: "coast",
            documentId: "doc-handed",
            version: 1,
            createdAt: NOW,
            updatedAt: NOW,
          },
          version: 1,
          mindId: "mind-handed",
          unread: null,
          undo: async () => undefined,
          settle: () => undefined,
        }),
        minds: () => [
          {
            id: "mind-handed",
            title: "file",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      };
      const knownHanded = makeConvAccess({
        ...baseHandOver,
        handedCheck: async () => ({
          status: "checked",
          why: null,
          supported: 0,
          needLook: 1,
          claims: [
            {
              where: "page 1",
              text: "Claim",
              result: "contradicted",
              says: "Ledger B says 991.",
              documents: ["doc-a", "doc-b"],
            },
          ],
          formulas: null,
        }),
      });
      await knownHanded.access.handOverFile({ path: "/conv/file.pdf", folderId: "coast" });
      expect(knownHanded.reads()).toEqual(expect.arrayContaining(["doc-handed", "doc-a", "doc-b"]));

      const unknownHanded = makeConvAccess({
        ...baseHandOver,
        handedCheck: async () => ({
          status: "checked",
          why: null,
          supported: 0,
          needLook: 1,
          claims: [
            {
              where: "page 1",
              text: "Claim",
              result: "contradicted",
              says: "Older mark says 991.",
              documents: ["doc-a"],
              readSetUnknown: true,
            },
          ],
          formulas: null,
        }),
      });
      await unknownHanded.access.handOverFile({ path: "/conv/file.pdf", folderId: "coast" });
      expect(unknownHanded.reads()).toBeNull();

      // 8b. save_as_word records handed claim backing Documents too.
      const savedWord = makeConvAccess({
        ...baseHandOver,
        wordFile: async () => ({
          kind: "made",
          fileName: "Report.docx",
          data: new Uint8Array([1, 2, 3]),
          unreached: () => null,
        }),
        saveWordFile: async () => ({
          kind: "saved",
          file: { name: "Report.docx", path: "/out/Report.docx" },
        }),
        handedCheck: async () => ({
          status: "checked",
          why: null,
          supported: 0,
          needLook: 1,
          claims: [
            {
              where: "page 1",
              text: "Claim",
              result: "contradicted",
              says: "Ledger B says 991.",
              documents: ["doc-b"],
            },
          ],
          formulas: null,
        }),
      });
      await savedWord.access.saveAsWord({
        title: "Report",
        folderId: "coast",
        markdown: "Harbour report.",
      });
      expect(savedWord.reads()).toEqual(expect.arrayContaining(["doc-handed", "doc-b"]));
    }

    // 9. ask records uncited outcome.read Documents, not just outcome.citations.
    {
      const sessions = createConversationSessions();
      sessions.begin("conv-ask", false);
      const grant: ConversationRun = {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "mind-1", selection: null, words: "ask", folder: null },
        noteDocumentsRead: (ids) => sessions.noteRead("conv-ask", ids),
        markReadsUnknown: () => sessions.markUnknown("conv-ask"),
        sessionReads: () => sessions.reads("conv-ask"),
      };
      const access = accessAnswering(
        {
          asked: true,
          status: "done",
          markdown: "Port A logged 412 sailings [^1].",
          citations: [
            {
              marker: 1,
              passageId: "p-a",
              documentId: "doc-a",
              documentName: "Open A",
              contentHash: "hash-a",
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "412 sailings",
              check: "found",
              checkReason: null,
            },
          ],
          read: ["doc-a", "doc-b"],
          error: null,
          service: null,
        },
        {
          documentsIn: () => ["doc-a", "doc-b"],
          citations: {
            find: () => null,
            near: () => [],
            mint: (pairingId, c) => ({ pairingId, token: "aaaaaaaa", ...c }),
            documentsOf: () => new Set(),
          },
          record: (activity) => {
            if (activity.outcome === "done" && activity.tool) testedTools.add(activity.tool);
          },
        },
        grant,
      );
      await access.ask({ question: "How many sailings?" });
      expect(sessions.reads("conv-ask")).toEqual(expect.arrayContaining(["doc-a", "doc-b"]));
    }

    // 10. Second-order check_mind: records full readDocumentIds of shown reasons AND flips unknown on readSetUnknown.
    {
      const baseNote: Parameters<typeof accessAnswering>[1] = {
        minds: () => [
          {
            id: "mind-1",
            title: "Checked",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        mindBlocks: (_id, read) => {
          const doc = new Y.Doc();
          const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
          recordNoteWriter(doc, {
            source: "outside-agent",
            agent: "Codex",
            pairingId: "pairing",
            mindId: "mind-1",
            createdAt: NOW,
          });
          return read(frag);
        },
        checkNote: async () => ({
          asked: true,
          result: { kind: "checked", sentences: 1, checked: 1, smallModel: false, stop: null },
        }),
        recheck: () => ({
          check: "found",
          checkReason: null,
          contentHash: "hash-a",
          passageId: "p-a",
          pageFrom: 1,
          pageTo: 1,
          location: null,
        }),
        citations: {
          find: () => null,
          near: () => [],
          mint: (pairingId, c) => ({ pairingId, token: "aaaaaaaa", ...c }),
          documentsOf: () => new Set(),
        },
      };
      const secondKnown = makeConvAccess({
        ...baseNote,
        checkRecord: async () => ({
          models: [],
          sentences: [
            {
              kind: "sentence",
              text: "Port A logged 500 sailings.",
              result: "contradicted",
              reason: null,
              scope: { folderId: "coast", widened: false },
              row: "look",
              toCite: null,
              origin: "ai",
              says: "Open A says 412 while Ledger B says 991.",
              evidence: {
                name: "Open A",
                file: "Open A.md",
                deleted: false,
                size: 100,
                sha256: "hash-a",
                location: null,
                quote: "412 sailings",
              },
              judgedOn: {
                passageId: "p-a",
                documentId: "doc-a",
                documentName: "Open A",
                contentHash: "hash-a",
                quote: "412 sailings",
              },
              readDocumentIds: ["doc-a", "doc-b"],
              check: null,
            },
          ],
        }),
      });
      await secondKnown.access.checkMind({ mindId: "mind-1" });
      expect(secondKnown.reads()).toEqual(expect.arrayContaining(["doc-a", "doc-b"]));

      const secondUnknown = makeConvAccess({
        ...baseNote,
        checkRecord: async () => ({
          models: [],
          sentences: [
            {
              kind: "sentence",
              text: "Port A logged 500 sailings.",
              result: "contradicted",
              reason: null,
              scope: { folderId: "coast", widened: false },
              row: "look",
              toCite: null,
              origin: "ai",
              says: "Older mark mentions 991.",
              evidence: {
                name: "Open A",
                file: "Open A.md",
                deleted: false,
                size: 100,
                sha256: "hash-a",
                location: null,
                quote: "412 sailings",
              },
              judgedOn: {
                passageId: "p-a",
                documentId: "doc-a",
                documentName: "Open A",
                contentHash: "hash-a",
                quote: "412 sailings",
              },
              readDocumentIds: ["doc-a"],
              readSetUnknown: true,
              check: null,
            },
          ],
        }),
      });
      await secondUnknown.access.checkMind({ mindId: "mind-1" });
      expect(secondUnknown.reads()).toBeNull();
    }

    // 11. Live meeting opening prompt records Transcript documentId, or marks session unknown if unconfirmed speech has no documentId.
    {
      const runMeetingCase = async (liveMeeting: {
        transcript: string | null;
        documentId?: string | null;
        unconfirmed: readonly { startMs: number; text: string; speaker: string | null }[];
      }) => {
        const db = openDatabase(":memory:");
        try {
          migrate(db);
          let observedReads: readonly string[] | null | undefined;
          let seq = 0;
          const pairing = {
            id: "pair-1",
            name: "Claude Code",
            client: "claude-code" as const,
            folderIds: ["coast"],
            propose: true,
            createdAt: NOW,
            lastUsedAt: NOW,
          };
          const controller = new AbortController();
          const conv = createOwnAiConversations({
            db,
            runner: {
              installed: async () => true,
              status: async () => ({ kind: "ready" }),
              purge: async () => true,
              choosesModes: () => false,
              run: async (req) => {
                req.started?.();
                return { kind: "finished", reply: "Noted." };
              },
            },
            askable: () => [pairing],
            citationsOf: () => [],
            conversationGrant: (_pairingId, _front, hears) => ({
              launch: { command: "noop", args: [], env: {} },
              end: async () => {
                observedReads = hears.sessionReads?.();
              },
            }),
            consented: async () => true,
            heldBack: () => null,
            onReachChange: () => () => undefined,
            turned: () => undefined,
            moded: () => undefined,
            titleOf: () => "Board call",
            noteStatus: () => () => ({ title: "Board call", deleted: false }),
            agentName: () => "Claude Code",
            liveMeeting: () => liveMeeting,
            newId: () => `id-${++seq}`,
            now: () => NOW,
            lifetime: controller.signal,
            log: { info: () => undefined, warn: () => undefined, error: () => undefined },
          });
          const started = await conv.ask({ mindId: "mind-meeting", words: "What was decided?" });
          expect(started.kind).toBe("started");
          await expect.poll(() => observedReads !== undefined, { timeout: 5_000 }).toBe(true);
          controller.abort();
          return observedReads;
        } finally {
          db.close();
        }
      };

      const withDocId = await runMeetingCase({
        transcript: "Board Call Transcript",
        documentId: "doc-transcript",
        unconfirmed: [{ startMs: 1000, text: "Revenue is 991.", speaker: "Me" }],
      });
      expect(withDocId).toEqual(["doc-transcript"]);

      const withoutDocId = await runMeetingCase({
        transcript: null,
        documentId: null,
        unconfirmed: [{ startMs: 1000, text: "Revenue is 991.", speaker: "Me" }],
      });
      expect(withoutDocId).toBeNull();
    }

    // 12–22: Remaining 11 declared "records" Tools so every "records" Tool in AGENT_TOOL_DISCLOSURE is verified.
    const keptCiteB = {
      pairingId: "pairing",
      token: "bbbbbbbb",
      passageId: "p-b",
      documentId: "doc-b",
      documentName: "Ledger B",
      contentHash: "hash-b",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "991 sailings",
    };
    const keptCiteA = {
      pairingId: "pairing",
      token: "aaaaaaaa",
      passageId: "p-a",
      documentId: "doc-a",
      documentName: "Open A",
      contentHash: "hash-a",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "412 sailings",
    };
    const citeDeps: Partial<Parameters<typeof accessAnswering>[1]> = {
      citations: {
        find: (_p, tok) => (tok === "bbbbbbbb" ? keptCiteB : tok === "aaaaaaaa" ? keptCiteA : null),
        near: () => [],
        mint: (pairingId, c) => ({
          pairingId,
          token: c.documentId === "doc-b" ? "bbbbbbbb" : "aaaaaaaa",
          ...c,
        }),
        documentsOf: () => new Set<string>(),
      },
      recheck: (input) => ({
        check: "found",
        checkReason: null,
        contentHash: input.documentId === "doc-b" ? "hash-b" : "hash-a",
        passageId: input.documentId === "doc-b" ? "p-b" : "p-a",
        pageFrom: 1,
        pageTo: 1,
        location: null,
      }),
    };

    // 12. search records returned Passage Document ids.
    {
      const { access, reads } = makeConvAccess({
        search: async () => [passageB],
      });
      await access.search({ query: "991 sailings" });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 13. read_passages records read Document ids.
    {
      const { access, reads } = makeConvAccess({
        passagesBetween: (id, from, to) =>
          id === "doc-b" && from <= 0 && to >= 0 ? [passageB] : [],
      });
      await access.readPassages({ documentId: "doc-b" });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 14. cite records cited Passage Document ids.
    {
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        passage: (id) => (id === "p-b" ? passageB : null),
        citing: {
          citeQuote: () => ({
            passageId: "p-b",
            documentId: "doc-b",
            documentName: "Ledger B",
            contentHash: "hash-b",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "991 sailings",
            check: "found",
            checkReason: null,
          }),
          locate: () => null,
        },
      });
      await access.cite({ citations: [{ passageId: "p-b", quote: "991 sailings" }] });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 15. show_citation records shown Citation Document ids.
    {
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        show: () => undefined,
      });
      await access.showCitation({ cite: "[cite:bbbbbbbb]" });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 16. check_mind_yourself records partial-read Document ids disclosed on the check page.
    {
      const { access, reads } = makeConvAccess({
        minds: () => [
          {
            id: "mind-1",
            title: "Note",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        unreadPartial: () => [{ id: "doc-b", name: "Ledger B", notRead: "pages 2–4" }],
        checkTask: () => ({
          ok: true,
          value: {
            task: "t-check-1",
            sentences: [{ n: 1, id: "s-1", text: "Harbour logged 500 sailings." }],
          },
        }),
      });
      await access.checkMindYourself({ mindId: "mind-1" });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 17. report_check records resolved Citation Document ids.
    {
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        minds: () => [
          {
            id: "mind-1",
            title: "Note",
            autoTitle: "",
            kind: "note",
            folderId: "coast",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        checkTask: (_mindId, _reach, _every, _libVersion, options, peek) => {
          const share = options?.share;
          if (share?.landed.has("s-1")) {
            return { ok: true, value: { task: "t-report-done", sentences: [] } };
          }
          if (!peek && share) {
            share.tasks.set("t-report-1", { lines: ["s-1"], numbers: [1], givenBack: false });
            share.held.set("s-1", "t-report-1");
          }
          return {
            ok: true,
            value: {
              task: "t-report-1",
              sentences: [{ n: 1, id: "s-1", text: "Harbour logged 500 sailings." }],
            },
          };
        },
        landJudged: (_mindId, _docs, _agent, _task, _judged, _libVersion, share) => {
          share?.landed.add("s-1");
          return {
            ok: true,
            value: {
              marked: 1,
              unconfirmed: [],
              unreported: [],
              unknown: [],
              changed: [],
              changesNotKept: [],
              explainIn: null,
              evidenceUnkept: [],
              results: new Map(),
              verdicts: [],
            },
          };
        },
      });
      const issued = await access.checkMindYourself({ mindId: "mind-1" });
      expect(reads()).toEqual([]);
      const rep = await access.reportCheck({
        mindId: "mind-1",
        task: issued.task,
        results: [
          {
            n: 1,
            verdict: "contradicted",
            cites: ["[cite:bbbbbbbb]"],
            explanation: "Ledger B states 991 sailings.",
          },
        ],
      });
      expect(rep.marked).toBe(1);
      expect(reads()).toEqual(["doc-b"]);
    }

    // 18. run_analysis records Document ids of analysed file rows AND library: "documents" reads.
    {
      const sheetLoc = { kind: "sheet" as const, sheet: "Ledger", rowFrom: 1, rowTo: 2 };
      const { access, reads } = makeConvAccess({
        analysisRuntime: createFakeAnalysisRuntime({
          answer: () => ({
            output: { printed: "991\n", figures: [{ name: "total", value: 991 }] },
          }),
        }),
        passage: (id) => (id === "p-b" ? { ...passageB, location: sheetLoc } : null),
        citationSource: (id) =>
          id === "p-b"
            ? {
                passageId: "p-b",
                documentId: "doc-b",
                documentName: "Ledger B",
                documentKind: "xlsx",
                contentHash: "hash-b",
                documentDeleted: false,
                pageFrom: null,
                pageTo: null,
                location: sheetLoc,
                text: "port\tsailings\nHarbour\t991",
                notCited: false,
                citedBy: null,
                yourNoteAt: null,
              }
            : null,
        pageTexts: () => [
          {
            page: null,
            kind: "rows",
            label: { sheet: "Ledger", rows: [1, 2], column: 0 },
            text: "port\tsailings\nHarbour\t991",
          },
        ],
      });
      const analysed = await access.runAnalysis({
        title: "Sum sailings",
        code: 'result("total", 991)',
        inputs: [{ name: "ledger", passageId: "p-b", sheet: "Ledger" }],
      });
      expect(analysed.id, analysed.report).not.toBeNull();
      expect(reads()).toEqual(["doc-b"]);

      const libAnalysis = makeConvAccess({
        analysisRuntime: createFakeAnalysisRuntime({
          answer: () => ({ output: { printed: "2\n", figures: [{ name: "docs", value: 2 }] } }),
        }),
        libraryLists: () => ({
          source: { kind: "library" },
          documents: {
            columns: ["name", "kind", "folder", "folder_path", "tags"],
            rows: [
              ["Open A", "markdown", "Coast", "Coast", ""],
              ["Ledger B", "markdown", "Coast", "Coast", ""],
            ],
          },
          folders: { columns: ["name", "inside", "path", "documents"], rows: [] },
          notes: { columns: ["name", "folder", "folder_path"], rows: [] },
        }),
      });
      const libRes = await libAnalysis.access.runAnalysis({
        title: "Count docs",
        code: 'result("docs", len(inputs["docs"]))',
        inputs: [{ name: "docs", library: "documents" }],
      });
      expect(libRes.id).not.toBeNull();
      expect(libAnalysis.reads()).toEqual(expect.arrayContaining(["doc-a", "doc-b"]));
    }

    // 19. publish_canvas records cited Document ids.
    {
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        canvases: {
          list: () => [],
          get: () => null,
          version: async () => {
            throw new Error("unused");
          },
          publish: async ({ title, folderId, pairingId, agent }) => ({
            canvas: {
              id: "canvas-pub",
              title,
              folderId,
              pairingId,
              agent,
              version: 1,
              createdAt: NOW,
              updatedAt: NOW,
            },
            files: [],
            refused: [],
          }),
          update: async () => {
            throw new Error("unused");
          },
        },
      });
      await access.publishCanvas({
        title: "Harbour Board",
        folderId: "coast",
        html: "<p>Sailings [cite:bbbbbbbb]</p>",
      });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 20. update_canvas records cited Document ids.
    {
      const existingCanvas = {
        id: "canvas-upd",
        title: "Harbour Board",
        folderId: "coast",
        pairingId: "pairing",
        agent: "Codex",
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      };
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        canvases: {
          list: () => [existingCanvas],
          get: (id) => (id === "canvas-upd" ? existingCanvas : null),
          version: async () => {
            throw new Error("unused");
          },
          publish: async () => {
            throw new Error("unused");
          },
          update: async () => ({
            kind: "updated",
            canvas: { ...existingCanvas, version: 2, updatedAt: NOW },
            files: [],
            refused: [],
          }),
        },
      });
      await access.updateCanvas({
        canvasId: "canvas-upd",
        version: 1,
        html: "<p>Updated [cite:bbbbbbbb]</p>",
      });
      expect(reads()).toEqual(["doc-b"]);
    }

    // 21 & 22. read_deck and propose_deck_changes record both the deck Document id and cited Document ids.
    {
      const deckBytes = plainDeck([{ title: "Ledger Deck", lines: ["Harbour logged 991."] }]);
      const deckDoc = (id: string) =>
        id === "doc-b"
          ? {
              id: "doc-b",
              name: "Ledger Deck.pptx",
              kind: "pptx",
              currentFolderIds: ["coast"],
              handed: null,
            }
          : null;
      const { access, reads } = makeConvAccess({
        ...citeDeps,
        deckDocument: deckDoc,
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name: id === "doc-b" ? "Ledger Deck.pptx" : "Open A",
            kind: id === "doc-b" ? "pptx" : "markdown",
          })),
        readDeckBytes: async () => deckBytes,
      });
      const deckRead = (await access.readDeck({ documentId: "doc-b" })) as {
        version: string;
        slides: { shapes: { shapeId: string }[] }[];
      };
      expect(reads()).toEqual(["doc-b"]);

      const firstShape = deckRead.slides[0]?.shapes[0]?.shapeId;
      if (!firstShape) throw new Error("Expected shape id");
      const proposedDeck = makeConvAccess({
        ...citeDeps,
        deckDocument: deckDoc,
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name: id === "doc-b" ? "Ledger Deck.pptx" : "Open A",
            kind: id === "doc-b" ? "pptx" : "markdown",
          })),
        proposeDeckChanges: async ({ documentId, agentName, pairingId, summary }) => ({
          id: "deck-prop-1",
          documentId,
          agentName,
          pairingId,
          summary,
          createdAt: NOW,
          changedSlides: 1,
          unchangedSlides: 0,
          totalSlides: 1,
          hasOverflow: false,
          fitUnchecked: false,
          items: [],
          patchedBytes: deckBytes,
          baseVersion: deckRead.version,
          expectedVersion: deckRead.version,
        }),
      });
      await proposedDeck.access.proposeDeckChanges({
        documentId: "doc-b",
        version: deckRead.version,
        changes: [
          {
            kind: "text",
            slide: 1,
            shape: firstShape,
            paragraphs: ["Port A logged 412 [cite:aaaaaaaa]."],
          },
        ],
      });
      expect(proposedDeck.reads()).toEqual(expect.arrayContaining(["doc-b", "doc-a"]));
    }

    // Programmatic guarantee: every single Tool declared "records" in AGENT_TOOL_DISCLOSURE ran and recorded.
    const allRecordsTools = Object.entries(AGENT_TOOL_DISCLOSURE)
      .filter(([, mode]) => mode === "records")
      .map(([name]) => name)
      .sort();
    expect([...testedTools].sort()).toEqual(allRecordsTools);
  });

  // protects=Item 3 (#4050): createWallGate skips scanning live Documents when hasWall is already known, keeping 1,500 Documents with an empty kept-inside Folder from running per-Document wall lookups through real SQLite; fails_when=createWallGate or saveCheckRecord calls keptInside on all 1,500 Documents.
  test("skips scanning 1,500 live Documents when hasWall is known, through real SQLite keptInside (#4050)", async () => {
    const { printer } = fakePrinter();
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const wallStatements = new WeakSet<StatementSync>();
    const nativePrepare = DatabaseSync.prototype.prepare;
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      const statement = nativePrepare.call(this, sql);
      if (sql.includes("library_groups") || sql.includes("own_file_folder_id")) {
        wallStatements.add(statement);
      }
      return statement;
    });
    try {
      const core = startCore(dataDir, { now: manualClock(NOW).now, printer });
      const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
      const [tides] = await addAndProcess(core, [file]);
      if (!tides) throw new Error("Expected tides");
      const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const localModel = { providerId: local.id, modelId: "local-model" };
      const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
      await core.assignDocumentGroup(tides.id, openFolder.id);
      // Empty kept-inside Folder: establishes a real wall while holding zero Documents.
      await core.createLibraryGroup({
        name: "Private Folder",
        description: "",
        keepInside: true,
      });
      await core.setOutputLocation(out);

      // Real SQLite path through core.saveCheckRecord (real workWall.keptInside + hasWallOutside).
      const mind = await core.createMind({
        title: "1500 docs empty wall",
        folderId: openFolder.id,
      });
      const client = await connectToMind(core, mind.id);
      const paragraphs = Array.from({ length: 50 }, (_, i) => {
        const sentence = `Harbour sentence ${i + 1} reports ${100 + i} sailings.`;
        return paragraph(
          randomUUID(),
          text(sentence, {
            type: "claimCheck",
            attrs: checked(tides, sentence, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              says: `Tides says ${200 + i} sailings.`,
              versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
            }),
          }),
        );
      });
      writeMind(client, paragraphs);
      await client.settled();

      const countWallReads = async () => {
        const all = vi.spyOn(StatementSync.prototype, "all");
        const get = vi.spyOn(StatementSync.prototype, "get");
        try {
          const saved = await core.saveCheckRecord(mind.id);
          expect(saved.status).toBe("saved");
          return (
            all.mock.contexts.filter(
              (stmt) => stmt instanceof StatementSync && wallStatements.has(stmt),
            ).length +
            get.mock.contexts.filter(
              (stmt) => stmt instanceof StatementSync && wallStatements.has(stmt),
            ).length
          );
        } finally {
          all.mockRestore();
          get.mockRestore();
        }
      };
      // Warm up once so first-save own_files registration does not inflate the baseline read count.
      expect((await core.saveCheckRecord(mind.id)).status).toBe("saved");
      const wallReadsBefore = await countWallReads();
      expect(wallReadsBefore).toBeGreaterThan(0);

      // Batch-insert 1,500 live Documents directly into real SQLite so documents.list() returns 1,501 live rows.
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.transaction(() => {
          for (let i = 0; i < 1500; i++) {
            db.run(
              `INSERT INTO documents (id, content_hash, name, kind, size, status, path,
                 linked_folder_id, folder_id, source_kind, relative_path, file_status, file_mtime_ms,
                 created_at, updated_at)
               VALUES (?, ?, ?, 'markdown', 100, 'ready', ?, NULL, ?, 'data-folder', ?, 'available', 0, ?, ?)`,
              [
                `bulk-doc-${i}`,
                `bulk-hash-${i}`,
                `Bulk ${i}.md`,
                `/bulk/${i}.md`,
                openFolder.id,
                `bulk/${i}.md`,
                NOW,
                NOW,
              ],
            );
          }
        });
      } finally {
        db.close();
      }

      const allDocs = await core.listDocuments();
      expect(allDocs.length).toBeGreaterThanOrEqual(1501);

      // Direct gate verification: with hasWall already settled, createWallGate makes ZERO keptInside calls.
      let gateScanCalls = 0;
      const gate = createWallGate({
        documents: allDocs,
        keptInside: () => {
          gateScanCalls += 1;
          return null;
        },
        hasWall: true,
      });
      expect(gate.hasWall).toBe(true);
      expect(gateScanCalls).toBe(0);

      // With 1,500 unrelated Documents added, saveCheckRecord runs the exact same wall queries
      // (no per-Document keptInside scan through workWall/library_groups).
      const wallReadsAfter = await countWallReads();
      expect(wallReadsAfter).toBe(wallReadsBefore);
    } finally {
      prepareSpy.mockRestore();
    }
  });

  // protects=Item 5 (#4050): every reason in NO_READING_REASONS carries no detail interpolation slot in en or zh-CN (other than {cap} on too-many), and evidence-unkept and library-unsettled stay visible under a wall; fails_when=a reason with a {detail} slot enters NO_READING_REASONS or evidence-unkept/library-unsettled is blanked under a wall.
  test("every allowlisted no-reading reason carries no detail slot other than too-many cap and stays visible under a wall (#4050)", async () => {
    expect(NO_READING_REASONS.has("evidence-unkept")).toBe(true);
    expect(NO_READING_REASONS.has("library-unsettled")).toBe(true);

    for (const reason of NO_READING_REASONS) {
      const key = `claim.reason.${reason}` as keyof typeof en;
      const enText = en[key];
      const zhText = zhCN[key];
      expect(typeof enText, `Missing en key ${key}`).toBe("string");
      expect(typeof zhText, `Missing zh-CN key ${key}`).toBe("string");
      const enSlots = [...enText.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const zhSlots = [...zhText.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const expectedSlots = reason === "too-many" ? ["cap"] : [];
      expect(enSlots, `Unexpected en slots on ${key}`).toEqual(expectedSlots);
      expect(zhSlots, `Unexpected zh-CN slots on ${key}`).toEqual(expectedSlots);
    }

    const setup = await setUp();
    const { client, tides, folderId, localModel } = setup;
    const sUnkept = "Evidence could not be kept for this sentence.";
    const sUnsettled = "Only Library counts and names can be checked here.";
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sUnkept, {
          type: "claimCheck",
          attrs: {
            ...checked(tides, sUnkept, "not-checked", localModel, {
              providerId: null,
              modelId: "Agent",
              scope: { folderId, widened: false },
              reason: "evidence-unkept",
              outside: true,
              versions: [],
            }),
          },
        }),
      ),
      paragraph(
        randomUUID(),
        text(sUnsettled, {
          type: "claimCheck",
          attrs: {
            ...checked(tides, sUnsettled, "not-checked", localModel, {
              providerId: null,
              modelId: "Agent",
              scope: { folderId, widened: false },
              reason: "library-unsettled",
              outside: true,
              versions: [],
            }),
          },
        }),
      ),
    ]);
    await client.settled();

    const record = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: await setup.core.listDocuments(),
      kept: [],
      folderId,
      title: "Fixed lines",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: () => "Private Folder",
      hasWall: true,
    });
    expect(record.sentences.find((s) => s.text === sUnkept)?.says).toBe(
      en["claim.reason.evidence-unkept"],
    );
    expect(record.sentences.find((s) => s.text === sUnsettled)?.says).toBe(
      en["claim.reason.library-unsettled"],
    );
  });

  // protects=T1+R1+R2 (#4050): any own/outside/unseen progress step or permission ask marks the conversation unknown, persists unknown across Stop, new turn, compaction and lost-conversation/restart, stores a null read set on report_check, and hides smuggled figures in CSV/PDF once walled while Contradicted falls back to the cited visible quote; fails_when=any non-allowlisted step leaves the conversation known or a follow-up turn/compaction/restart resets unknown back to known.
  test.each([false, true])(
    "marks a conversation unknown on own/outside/unseen steps or asks, persists unknown across turns/compaction/restart, and withholds walled reasons (#4050, conversation files %s)",
    async (convFiles) => {
      // Part A: end-to-end own read step -> report_check stores null read set -> walled CSV/PDF clean & Contradicted keeps visible quote.
      const { printed, printer } = fakePrinter();
      const quoteA = "Port A logged 412 sailings in spring.";
      const sContra = "Port A logged 500 sailings in spring.";
      const sOver = "Port A doubled its spring sailings.";
      let folderAId = "";
      let createdMindId = "";

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client) => client === "claude-code",
        async run(request) {
          request.started?.();
          const folder = filesFolderOf(request);
          // Program reads a local file by its own tool before calling IncarnaMind's Tools.
          request.progress?.({
            kind: "own",
            id: "own-read-1",
            action: { kind: "read", value: "Ledger B.md", inFolder: true },
            state: "going",
          });
          request.progress?.({
            kind: "own",
            id: "own-read-1",
            action: { kind: "read", value: "Ledger B.md", inFolder: true },
            state: "done",
          });
          const convAgent = await connectLegacyAgent(request.server);
          try {
            const created = (await convAgent.callTool({
              name: "create_mind",
              arguments: {
                title: "Own read wall",
                folderId: folderAId,
                markdown: `${sContra}\n\n${sOver}`,
              },
            })) as { structuredContent?: { mindId?: string } };
            createdMindId = created.structuredContent?.mindId ?? "";

            let citeA: string | { file: string; quote: string };
            if (folder) {
              const foundA = await fileCitation(folder, quoteA);
              if (!foundA) throw new Error("Expected laid-out Open A file");
              citeA = foundA;
            } else {
              const searchA = (await convAgent.callTool({
                name: "search",
                arguments: { query: "Port A logged 412 sailings", folderIds: [folderAId] },
              })) as { structuredContent?: { passages?: { passageId?: string }[] } };
              const passageIdA = searchA.structuredContent?.passages?.[0]?.passageId ?? "";
              const citeRes = (await convAgent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId: passageIdA, quote: quoteA }] },
              })) as { structuredContent?: { citations?: { cite?: string | null }[] } };
              const citeTokenA = citeRes.structuredContent?.citations?.[0]?.cite;
              if (!citeTokenA) throw new Error("Expected citeTokenA");
              citeA = citeTokenA;
            }

            const taskRes = (await convAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: createdMindId },
            })) as {
              structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
            };
            const task = taskRes.structuredContent?.task ?? "";
            const sents = taskRes.structuredContent?.sentences ?? [];
            const nContra = sents.find((s) => s.text === sContra)?.n;
            const nOver = sents.find((s) => s.text === sOver)?.n;
            if (!task || !nContra || !nOver) throw new Error("Expected task and sentence numbers");

            const reported = (await convAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: createdMindId,
                task,
                results: [
                  {
                    n: nContra,
                    verdict: "contradicted",
                    cites: [citeA],
                    explanation: "Open A logs 412 while Ledger B logs 991 sailings.",
                  },
                  {
                    n: nOver,
                    verdict: "overstated",
                    cites: [citeA],
                    explanation: "Ledger B states 991 sailings, not double.",
                  },
                ],
              },
            })) as { isError?: boolean; structuredContent?: { marked?: number } };
            expect(reported.isError ?? false).toBe(false);
            expect(reported.structuredContent?.marked).toBe(2);
            return { kind: "finished", reply: "Checked." };
          } finally {
            await convAgent.close();
          }
        },
      };

      const { core } = await startAgentsCore(checkingModel({}), {
        printer,
        ...(await ownAiWithFiles(ownAi, convFiles)),
      });
      const out = await createTempDataFolder();
      await core.setOutputLocation(out);
      const sources = await createTempDataFolder();
      const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
      const fileB = await writeSourceFile(
        sources,
        "Ledger B.md",
        "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
      );
      const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
      if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");
      const folderA = await core.createLibraryGroup({ name: "Folder A", description: "" });
      folderAId = folderA.id;
      await core.assignDocumentGroup(openA.id, folderA.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderA.id],
        propose: true,
      });

      const hostMind = await core.createMind({ title: "Own read host", folderId: folderA.id });
      const turns: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (turn) => turns.push(turn));
      await core.askInNote({ mindId: hostMind.id, words: "Read Ledger B.md and check." });
      await expect
        .poll(() => turns.find((t) => t.state !== "working")?.state, { timeout: 10_000 })
        .toBe("landed");

      const client = await connectToMind(core, createdMindId);
      try {
        const marks = markedSentences(client.blocks);
        expect(marks).toHaveLength(2);
        expect(checkReadOf(client.doc, marks[0]?.check.request ?? "")).toBeNull();

        const walledFolder = await core.createLibraryGroup({
          name: "Private Folder",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(ledgerB.id, walledFolder.id);

        const saved = await core.saveCheckRecord(createdMindId);
        if (saved.status !== "saved") throw new Error("Expected saved");
        const csv = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const html = printed.at(-1)?.body ?? "";
        expect(csvReaderFields(csv)).not.toContain("991");
        expect(htmlReaderFields(html)).not.toContain("991");
        expect(csvReaderFields(csv)).not.toContain("Ledger B");
        expect(htmlReaderFields(html)).not.toContain("Ledger B");
        const rows = recordRows(csv);
        expect(
          rows.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.["What it says"],
        ).toBe(quoteA);
        expect(
          rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOver)?.["What it says"],
        ).toBe("");
      } finally {
        client.doc.destroy();
      }

      // Part B: R1 allowlist + R2 persistence across Stop, new turn, compaction, lost-conversation/restart, outside, unseen step kind, and permission ask.
      const directSessions = createConversationSessions();
      directSessions.begin("c-direct", false);
      directSessions.noteRead("c-direct", ["doc-a"]);
      expect(directSessions.reads("c-direct")).toEqual(["doc-a"]);
      directSessions.restart("c-direct");
      expect(directSessions.reads("c-direct")).toBeNull();
      directSessions.begin("c-direct", false);
      expect(directSessions.reads("c-direct")).toBeNull();

      const runStepSequence = async (
        scenario: (
          turn: number,
          req: Parameters<OwnAiRunner["run"]>[0],
          hears: {
            noteDocumentsRead?: (ids: readonly string[]) => void;
            sessionReads?: () => readonly string[] | null;
          },
        ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>,
        turnsToAsk: readonly string[],
        stopTurn?: number,
      ) => {
        const db = openDatabase(":memory:");
        try {
          migrate(db);
          const snapshots: (readonly string[] | null)[] = [];
          let seq = 0;
          let turnNum = 0;
          let currentHears: {
            noteDocumentsRead?: (ids: readonly string[]) => void;
            sessionReads?: () => readonly string[] | null;
          } = {};
          const pairing = {
            id: "pair-r1",
            name: "Claude Code",
            client: "claude-code" as const,
            folderIds: ["coast"],
            propose: true,
            createdAt: NOW,
            lastUsedAt: NOW,
          };
          const controller = new AbortController();
          let finishedTurns = 0;
          const conv = createOwnAiConversations({
            db,
            runner: {
              installed: async () => true,
              status: async () => ({ kind: "ready" }),
              purge: async () => true,
              choosesModes: () => false,
              run: async (req) => {
                turnNum += 1;
                req.started?.();
                return scenario(turnNum, req, currentHears);
              },
            },
            askable: () => [pairing],
            citationsOf: () => [],
            conversationGrant: (_pairingId, _front, hears) => {
              currentHears = hears;
              return {
                launch: { command: "noop", args: [], env: {} },
                end: async () => {
                  snapshots.push(hears.sessionReads?.() ?? null);
                  finishedTurns += 1;
                },
              };
            },
            consented: async () => true,
            heldBack: () => null,
            onReachChange: () => () => undefined,
            turned: () => undefined,
            moded: () => undefined,
            titleOf: () => "Persistence Note",
            noteStatus: () => () => ({ title: "Persistence Note", deleted: false }),
            agentName: () => "Claude Code",
            newId: () => `r1-id-${++seq}`,
            now: () => NOW,
            lifetime: controller.signal,
            log: { info: () => undefined, warn: () => undefined, error: () => undefined },
          });
          for (let i = 0; i < turnsToAsk.length; i += 1) {
            const before = finishedTurns;
            const started = await conv.ask({ mindId: "mind-r1", words: turnsToAsk[i] ?? "hi" });
            expect(started.kind).toBe("started");
            if (started.kind !== "started") throw new Error("Expected started");
            if (stopTurn === i + 1) {
              await expect.poll(() => turnNum >= i + 1, { timeout: 5_000 }).toBe(true);
              conv.stop(started.conversationId);
            }
            await expect.poll(() => finishedTurns > before, { timeout: 5_000 }).toBe(true);
          }
          controller.abort();
          return snapshots;
        } finally {
          db.close();
        }
      };

      // Allowlisted steps keep known; outside flips unknown and persists across new turn, compaction, Stop, and lost-conversation.
      const abortError = () => Object.assign(new Error("Aborted"), { name: "AbortError" });
      const persistSnapshots = await runStepSequence(
        async (turn, req, hears) => {
          if (turn === 1) {
            hears.noteDocumentsRead?.(["doc-a"]);
            req.progress?.({ kind: "heard" });
            req.progress?.({ kind: "thinking", text: "Checking..." });
            req.progress?.({ kind: "tool", name: "search", input: { query: "sailings" } });
            req.progress?.({ kind: "compacting" });
            req.progress?.({ kind: "compacted" });
            req.progress?.({ kind: "said", text: "Done." });
            return { kind: "finished", reply: "Turn 1 clean." };
          }
          if (turn === 2) {
            req.progress?.({ kind: "outside" });
            return { kind: "finished", reply: "Turn 2 outside." };
          }
          if (turn === 3) {
            // Compaction + normal tool in turn 3 must never reset unknown back to known.
            hears.noteDocumentsRead?.(["doc-a"]);
            req.progress?.({ kind: "compacting" });
            req.progress?.({ kind: "compacted" });
            return { kind: "finished", reply: "Turn 3 after compaction." };
          }
          if (turn === 4) {
            // Stopped turn.
            await new Promise<void>((resolve) => {
              if (req.signal.aborted) resolve();
              else req.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            throw abortError();
          }
          if (turn === 5) {
            // lost-conversation triggers sessions.restart(), which must keep unknown!
            return { kind: "failed", reason: "lost-conversation" };
          }
          return { kind: "finished", reply: "Turn 6 after restart." };
        },
        ["turn 1", "turn 2", "turn 3", "turn 4", "turn 5", "turn 6"],
        4,
      );
      expect(persistSnapshots[0]).toEqual(["doc-a"]);
      expect(persistSnapshots[1]).toBeNull();
      expect(persistSnapshots[2]).toBeNull();
      expect(persistSnapshots[3]).toBeNull();
      expect(persistSnapshots[4]).toBeNull();
      expect(persistSnapshots[5]).toBeNull();

      // Unseen/future step kind flips a known conversation unknown (allowlist fails closed).
      const unseenSnapshots = await runStepSequence(
        async (_turn, req, hears) => {
          hears.noteDocumentsRead?.(["doc-a"]);
          req.progress?.({ kind: "future_unknown_step" } as unknown as OwnAiProgress);
          return { kind: "finished", reply: "Done." };
        },
        ["turn 1"],
      );
      expect(unseenSnapshots[0]).toBeNull();

      // Non-IncarnaMind tool name on `tool` step flips unknown (only isAgentTool is allowlisted).
      const foreignToolSnapshots = await runStepSequence(
        async (_turn, req, hears) => {
          hears.noteDocumentsRead?.(["doc-a"]);
          req.progress?.({
            kind: "tool",
            name: "other_server_read",
            input: { file: "Ledger B.md" },
          });
          return { kind: "finished", reply: "Done." };
        },
        ["turn 1"],
      );
      expect(foreignToolSnapshots[0]).toBeNull();

      // Asking permission for an own action flips unknown immediately (even when denied/aborted).
      const askSnapshots = await runStepSequence(
        async (_turn, req, hears) => {
          hears.noteDocumentsRead?.(["doc-a"]);
          if (req.own) {
            const decision = req.own.ask(
              {
                step: "ask-1",
                action: { kind: "read", value: "Ledger B.md", inFolder: true },
                suggested: [],
              },
              req.signal,
            );
            void decision.catch(() => undefined);
            await new Promise<void>((resolve) => {
              if (req.signal.aborted) resolve();
              else req.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            throw abortError();
          }
          return { kind: "finished", reply: "Done." };
        },
        ["turn 1"],
        1,
      );
      expect(askSnapshots[0]).toBeNull();
    },
  );

  // protects=T2 (#4050, #4392): a conversation resumed after an app restart starts with an unknown read set (even if its earlier turn was stopped), so report_check stores null and walled exports withhold smuggled figures; fails_when=begin(id, true) starts known or resumed turns after restart keep a known read set.
  test.each([false, true])(
    "starts a resumed conversation unknown after an app restart, even after a stopped earlier turn, and withholds walled reasons (#4050, conversation files %s)",
    async (convFiles) => {
      // Direct sessionState contract: hadHistory=true MUST start unknown (changing fresh(false) -> fresh(true) fails here).
      const sessions = createConversationSessions();
      sessions.begin("resumed-after-restart", true);
      expect(sessions.reads("resumed-after-restart")).toBeNull();

      // Real app restart: core1 completes turn 1; core2 reopens the SAME dataDir/SQLite DB and runs turn 2 without any own step.
      const { printed, printer } = fakePrinter();
      const quoteA = "Port A logged 412 sailings in spring.";
      const sContra = "Port A logged 500 sailings in spring.";
      const sOver = "Port A doubled its spring sailings.";
      let folderAId = "";
      let checkMindId = "";

      const runner1: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client) => client === "claude-code",
        async run(request) {
          request.started?.();
          return { kind: "finished", reply: "Noted before restart." };
        },
      };
      const {
        core: core1,
        dataDir,
        models,
      } = await startAgentsCore(checkingModel({}), {
        printer,
        ...(await ownAiWithFiles(runner1, convFiles)),
      });
      const out = await createTempDataFolder();
      await core1.setOutputLocation(out);
      const sources = await createTempDataFolder();
      const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
      const fileB = await writeSourceFile(
        sources,
        "Ledger B.md",
        "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
      );
      const [openA, ledgerB] = await addAndProcess(core1, [fileA, fileB]);
      if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");
      const folderA = await core1.createLibraryGroup({ name: "Folder A", description: "" });
      folderAId = folderA.id;
      await core1.assignDocumentGroup(openA.id, folderA.id);
      await core1.setAgentsEnabled(true);
      await core1.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderA.id],
        propose: true,
      });

      const hostMind = await core1.createMind({ title: "Restart host", folderId: folderA.id });
      const turns1: NoteTurnEvent[] = [];
      core1.on("agents.noteTurn", (turn) => turns1.push(turn));
      await core1.askInNote({ mindId: hostMind.id, words: "Remember the context." });
      await expect
        .poll(() => turns1.find((t) => t.state !== "working")?.state, { timeout: 10_000 })
        .toBe("landed");
      await core1.close();

      // Reopen a brand-new core2 over the SAME dataDir (in-memory session state is gone; SQLite history persists).
      const runner2: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client) => client === "claude-code",
        async run(request) {
          request.started?.();
          const folder = filesFolderOf(request);
          // No own steps in turn 2 — only IncarnaMind MCP tools over Open A, smuggling 991 from pre-restart memory.
          const convAgent = await connectLegacyAgent(request.server);
          try {
            const created = (await convAgent.callTool({
              name: "create_mind",
              arguments: {
                title: "Post-restart check",
                folderId: folderAId,
                markdown: `${sContra}\n\n${sOver}`,
              },
            })) as { structuredContent?: { mindId?: string } };
            checkMindId = created.structuredContent?.mindId ?? "";

            let citeA: string | { file: string; quote: string };
            if (folder) {
              const foundA = await fileCitation(folder, quoteA);
              if (!foundA) throw new Error("Expected laid-out Open A file");
              citeA = foundA;
            } else {
              const searchA = (await convAgent.callTool({
                name: "search",
                arguments: { query: "Port A logged 412 sailings", folderIds: [folderAId] },
              })) as { structuredContent?: { passages?: { passageId?: string }[] } };
              const passageIdA = searchA.structuredContent?.passages?.[0]?.passageId ?? "";
              const citeRes = (await convAgent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId: passageIdA, quote: quoteA }] },
              })) as { structuredContent?: { citations?: { cite?: string | null }[] } };
              const citeTokenA = citeRes.structuredContent?.citations?.[0]?.cite;
              if (!citeTokenA) throw new Error("Expected citeTokenA");
              citeA = citeTokenA;
            }

            const taskRes = (await convAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: checkMindId },
            })) as {
              structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
            };
            const task = taskRes.structuredContent?.task ?? "";
            const sents = taskRes.structuredContent?.sentences ?? [];
            const nContra = sents.find((s) => s.text === sContra)?.n;
            const nOver = sents.find((s) => s.text === sOver)?.n;
            if (!task || !nContra || !nOver) throw new Error("Expected task and sentence numbers");

            const reported = (await convAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: checkMindId,
                task,
                results: [
                  {
                    n: nContra,
                    verdict: "contradicted",
                    cites: [citeA],
                    explanation: "Open A logs 412 while earlier session saw 991 sailings.",
                  },
                  {
                    n: nOver,
                    verdict: "overstated",
                    cites: [citeA],
                    explanation: "Earlier session saw 991 sailings.",
                  },
                ],
              },
            })) as { isError?: boolean; structuredContent?: { marked?: number } };
            expect(reported.isError ?? false).toBe(false);
            expect(reported.structuredContent?.marked).toBe(2);
            return { kind: "finished", reply: "Checked after restart." };
          } finally {
            await convAgent.close();
          }
        },
      };
      const core2 = startCore(dataDir, {
        createChatModel: models.createChatModel,
        agents: await agentsAdapter(dataDir),
        printer,
        ...(await ownAiWithFiles(runner2, convFiles)),
      });
      try {
        const turns2: NoteTurnEvent[] = [];
        core2.on("agents.noteTurn", (turn) => turns2.push(turn));
        await core2.askInNote({ mindId: hostMind.id, words: "Now check the Note." });
        await expect
          .poll(() => turns2.find((t) => t.state !== "working")?.state, { timeout: 10_000 })
          .toBe("landed");

        const client = await connectToMind(core2, checkMindId);
        try {
          const marks = markedSentences(client.blocks);
          expect(marks).toHaveLength(2);
          expect(checkReadOf(client.doc, marks[0]?.check.request ?? "")).toBeNull();

          const walledFolder = await core2.createLibraryGroup({
            name: "Private Folder",
            description: "",
            keepInside: true,
          });
          await core2.assignDocumentGroup(ledgerB.id, walledFolder.id);

          const saved = await core2.saveCheckRecord(checkMindId);
          if (saved.status !== "saved") throw new Error("Expected saved");
          const csv = readFileSync(
            join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
            "utf8",
          );
          const html = printed.at(-1)?.body ?? "";
          expect(csvReaderFields(csv)).not.toContain("991");
          expect(htmlReaderFields(html)).not.toContain("991");
          const rows = recordRows(csv);
          expect(
            rows.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.["What it says"],
          ).toBe(quoteA);
          expect(
            rows.find((r) => r.Kind === "Sentence" && r.Sentence === sOver)?.["What it says"],
          ).toBe("");
        } finally {
          client.doc.destroy();
        }
      } finally {
        await core2.close();
      }

      // App restart after a STOPPED first turn (anew still 1 in DB, hadEarlier true) also resumes unknown.
      const db = openDatabase(":memory:");
      try {
        migrate(db);
        const pairing = {
          id: "pair-stop-restart",
          name: "Claude Code",
          client: "claude-code" as const,
          folderIds: ["coast"],
          propose: true,
          createdAt: NOW,
          lastUsedAt: NOW,
        };
        let seq = 0;
        const makeConv = (
          runner: OwnAiRunner,
          onEnd: (reads: readonly string[] | null) => void,
        ) => {
          const controller = new AbortController();
          const conv = createOwnAiConversations({
            db,
            runner,
            askable: () => [pairing],
            citationsOf: () => [],
            conversationGrant: (_pairingId, _front, hears) => ({
              launch: { command: "noop", args: [], env: {} },
              end: async () => {
                onEnd(hears.sessionReads?.() ?? null);
              },
            }),
            consented: async () => true,
            heldBack: () => null,
            onReachChange: () => () => undefined,
            turned: () => undefined,
            moded: () => undefined,
            titleOf: () => "Stopped then restarted",
            noteStatus: () => () => ({ title: "Stopped then restarted", deleted: false }),
            agentName: () => "Claude Code",
            newId: () => `sr-id-${++seq}`,
            now: () => NOW,
            lifetime: controller.signal,
            log: { info: () => undefined, warn: () => undefined, error: () => undefined },
          });
          return { conv, controller };
        };

        // Instance 1: first turn stops before finishing (so anew stays 1).
        let turn1Ended = false;
        const inst1 = makeConv(
          {
            installed: async () => true,
            status: async () => ({ kind: "ready" }),
            purge: async () => true,
            choosesModes: () => false,
            run: async (req) => {
              req.started?.();
              await new Promise<void>((resolve) => {
                if (req.signal.aborted) resolve();
                else req.signal.addEventListener("abort", () => resolve(), { once: true });
              });
              throw Object.assign(new Error("Aborted"), { name: "AbortError" });
            },
          },
          () => {
            turn1Ended = true;
          },
        );
        const started1 = await inst1.conv.ask({
          mindId: "mind-sr",
          words: "Interrupted first turn.",
        });
        if (started1.kind !== "started") throw new Error("Expected started");
        inst1.conv.stop(started1.conversationId);
        await expect.poll(() => turn1Ended, { timeout: 5_000 }).toBe(true);
        inst1.controller.abort();

        // Instance 2 over the SAME SQLite DB (simulating app restart): turn 2 MUST start unknown.
        let turn2Reads: readonly string[] | null | undefined;
        const inst2 = makeConv(
          {
            installed: async () => true,
            status: async () => ({ kind: "ready" }),
            purge: async () => true,
            choosesModes: () => false,
            run: async (req) => {
              req.started?.();
              return { kind: "finished", reply: "Resumed after stopped first turn." };
            },
          },
          (reads) => {
            turn2Reads = reads;
          },
        );
        await inst2.conv.ask({ mindId: "mind-sr", words: "Continue after restart." });
        await expect.poll(() => turn2Reads !== undefined, { timeout: 5_000 }).toBe(true);
        expect(turn2Reads).toBeNull();
        inst2.controller.abort();
      } finally {
        db.close();
      }
    },
  );

  // protects=T3+S1+S2 (#4050): phrase search records non-matching partial-read and unread Documents; read_passages parts records unread, since, gone, partial-read, reread, and alone Documents; read_passages refusals (unread single/parts and changed) record named Document ids; read_request records deleted Documents in req.named even when lookingNow drops them; fails_when=any of these named-only disclosures is omitted from session reads.
  test("records named-only disclosures in phrase search, read_passages parts and refusals, and deleted targets in read_request (#4050)", async () => {
    const makeConvAccess = (overrides: Parameters<typeof accessAnswering>[1] = {}) => {
      const sessions = createConversationSessions();
      sessions.begin("conv-t3", false);
      const grant: ConversationRun = {
        kind: "conversation",
        tools: [...CONVERSATION_TOOLS, "read_request"],
        front: { mindId: "mind-1", selection: null, words: "check", folder: "/conv" },
        noteDocumentsRead: (ids) => sessions.noteRead("conv-t3", ids),
        markReadsUnknown: () => sessions.markUnknown("conv-t3"),
        sessionReads: () => sessions.reads("conv-t3"),
      };
      const baseAdmit = (id: string) => ({
        id,
        name: "Codex",
        folderIds: ["coast"],
        createdAt: "2026-10-01T00:00:00.000Z",
        propose: true,
      });
      const access = accessAnswering(
        { asked: false, reason: "not-ready" },
        {
          admit: baseAdmit,
          reachOf: baseAdmit,
          reportError: (error) => {
            throw error;
          },
          ...overrides,
        },
        grant,
      );
      return { access, reads: () => sessions.reads("conv-t3") };
    };

    const makePassage = (
      docId: string,
      docName: string,
      textBody: string,
      hash = `hash-${docId}`,
    ) => ({
      passageId: `p-${docId}`,
      documentId: docId,
      documentName: docName,
      documentKind: "markdown" as const,
      contentHash: hash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      position: 0,
      seq: 0,
      windowFrom: 0,
      windowTo: textBody.length,
      text: textBody,
    });

    // T3a: phraseSearch records partial-read (notRead) and unread Documents that are NOT in result.documents.
    {
      const pMatch = makePassage("doc-match", "Match Doc", "Harbour sailings reached 412.");
      const pPartial = makePassage("doc-partial", "Partial Doc", "Unrelated spring weather note.");
      const { access, reads } = makeConvAccess({
        documentsIn: () => ["doc-match", "doc-partial", "doc-unread"],
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name:
              id === "doc-match"
                ? "Match Doc"
                : id === "doc-partial"
                  ? "Partial Doc"
                  : "Unread Doc",
            kind: "markdown",
            ...(id === "doc-partial" ? { notRead: "pages 2–5" } : {}),
          })),
        passagesBetween: (id, from) => {
          if (from > 0) return [];
          if (id === "doc-match") return [pMatch];
          if (id === "doc-partial") return [pPartial];
          return [];
        },
        withoutPassages: (ids) =>
          ids.includes("doc-unread")
            ? [{ id: "doc-unread", name: "Unread Doc", status: "queued" }]
            : [],
      });
      const phraseRes = await access.searchPhrases({ phrases: ["harbour sailings"] });
      expect(phraseRes.documents.map((d) => d.documentId)).toEqual(["doc-match"]);
      expect(phraseRes.notRead).toContain("Partial Doc");
      expect(phraseRes.unread).toContain("Unread Doc");
      expect(reads()).toEqual(expect.arrayContaining(["doc-match", "doc-partial", "doc-unread"]));
    }

    // T3b: readPart records unread, since, gone, partial-read (notRead), reread, and alone (notInPart / alone.other).
    {
      const longBodyA = `Alpha section. ${"Port A logged 412 sailings in spring. ".repeat(450)}`;
      const longBodyB = `Beta section. ${"Harbour B logged 991 sailings in autumn. ".repeat(450)}`;
      let currentFolderDocs = ["doc-a", "doc-b", "doc-unread"];
      let hashA = "hash-a-v1";
      const docMeta: Record<string, { name: string; notRead?: string }> = {
        "doc-a": { name: "Alpha Ledger", notRead: "pages 9–12" },
        "doc-b": { name: "Beta Ledger" },
        "doc-unread": { name: "Pending Ledger" },
        "doc-since": { name: "New Ledger" },
        "doc-other": { name: "Other Ledger" },
      };
      const makeLongPassages = (docId: string, body: string, hash: string) =>
        Array.from({ length: 4 }, (_, pos) => ({
          passageId: `p-${docId}-${pos}`,
          documentId: docId,
          documentName: docMeta[docId]?.name ?? docId,
          documentKind: "markdown" as const,
          contentHash: hash,
          pageFrom: pos + 1,
          pageTo: pos + 1,
          location: null,
          position: pos,
          seq: pos,
          windowFrom: 0,
          windowTo: body.length,
          text: body,
        }));

      const { access, reads } = makeConvAccess({
        documentsIn: () => [...currentFolderDocs],
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name: docMeta[id]?.name ?? id,
            kind: "markdown",
            ...(docMeta[id]?.notRead ? { notRead: docMeta[id]?.notRead } : {}),
          })),
        withoutPassages: (ids) =>
          ids.includes("doc-unread")
            ? [{ id: "doc-unread", name: "Pending Ledger", status: "queued" }]
            : [],
        passagesBetween: (id, from, to) => {
          const all =
            id === "doc-a"
              ? makeLongPassages("doc-a", longBodyA, hashA)
              : id === "doc-b"
                ? makeLongPassages("doc-b", longBodyB, "hash-b-v1")
                : id === "doc-since"
                  ? [makePassage("doc-since", "New Ledger", "New cargo arrived.")]
                  : id === "doc-other"
                    ? [makePassage("doc-other", "Other Ledger", "Other cargo arrived.")]
                    : [];
          return all.filter((p) => p.position >= from && p.position <= to);
        },
      });

      // Part 1: discloses doc-a (partial notRead) + doc-unread (unread notice).
      const part1 = await access.readParts({ folderId: "coast", part: 1 });
      expect(part1.parts).toBeGreaterThanOrEqual(2);
      expect(part1.unread).toContain("Pending Ledger");
      expect(part1.notRead).toContain("Alpha Ledger");
      expect(reads()).toEqual(expect.arrayContaining(["doc-a", "doc-unread"]));

      // Narrowing to doc-b on part 1 when doc-b starts in a later part triggers `alone` (notInPart) and records doc-b!
      const notInPart = await access.readParts({
        documentId: "doc-b",
        plan: part1.plan,
        part: 1,
      });
      expect(notInPart.documents).toEqual([]);
      expect(notInPart.alone).toContain("Beta Ledger");
      expect(reads()).toContain("doc-b");

      // Now add doc-since, remove doc-b (gone), and change doc-a's hash (reread), then read part 2 in a fresh session!
      const freshPart2 = makeConvAccess({
        documentsIn: () => [...currentFolderDocs],
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name: docMeta[id]?.name ?? id,
            kind: "markdown",
            ...(docMeta[id]?.notRead ? { notRead: docMeta[id]?.notRead } : {}),
          })),
        withoutPassages: (ids) =>
          ids.includes("doc-unread")
            ? [{ id: "doc-unread", name: "Pending Ledger", status: "queued" }]
            : [],
        passagesBetween: (id, from, to) => {
          const all =
            id === "doc-a"
              ? makeLongPassages("doc-a", longBodyA, hashA)
              : id === "doc-b"
                ? makeLongPassages("doc-b", longBodyB, "hash-b-v1")
                : id === "doc-since"
                  ? [makePassage("doc-since", "New Ledger", "New cargo arrived.")]
                  : id === "doc-other"
                    ? [makePassage("doc-other", "Other Ledger", "Other cargo arrived.")]
                    : [];
          return all.filter((p) => p.position >= from && p.position <= to);
        },
      });
      const planInit = await freshPart2.access.readParts({ folderId: "coast", part: 1 });
      // Mutate folder state after plan was created: add doc-since, drop doc-b (gone), update doc-a hash.
      currentFolderDocs = ["doc-a", "doc-since", "doc-other"];
      hashA = "hash-a-v2";
      // Read the last part of the plan where doc-b lived: should name doc-b in `gone` and doc-since in `since`.
      const lastPart = await freshPart2.access.readParts({
        folderId: "coast",
        plan: planInit.plan,
        part: planInit.parts,
      });
      expect(lastPart.gone).toContain("Beta Ledger");
      expect(lastPart.since).toContain("New Ledger");
      expect(freshPart2.reads()).toEqual(expect.arrayContaining(["doc-b", "doc-since"]));

      // Passing a wider plan that does NOT hold doc-other triggers `alone.other` and records doc-other.
      const aloneOther = await freshPart2.access.readParts({
        documentId: "doc-other",
        plan: planInit.plan,
        part: 1,
      });
      expect(aloneOther.alone).toContain("Other Ledger");
      expect(freshPart2.reads()).toContain("doc-other");
    }

    // S2: read_passages refusals (agents.read.unread single/parts and agents.problem.documentChanged) record named Document ids.
    {
      // Single unread Document refusal in readStart:
      const unreadOne = makeConvAccess({
        documentsIn: () => ["doc-unread-1"],
        withoutPassages: (ids) =>
          ids.includes("doc-unread-1")
            ? [{ id: "doc-unread-1", name: "Queued Ledger", status: "queued" }]
            : [],
      });
      await expect(unreadOne.access.readPassages({ documentId: "doc-unread-1" })).rejects.toThrow(
        AgentRefusedError,
      );
      expect(unreadOne.reads()).toEqual(["doc-unread-1"]);

      // All-unread refusal in readPart (readIds.length === 0):
      const unreadAll = makeConvAccess({
        documentsIn: () => ["doc-unread-2"],
        documentsNamed: (ids) => ids.map((id) => ({ id, name: "Failed Ledger", kind: "markdown" })),
        withoutPassages: (ids) =>
          ids.includes("doc-unread-2")
            ? [{ id: "doc-unread-2", name: "Failed Ledger", status: "failed" }]
            : [],
      });
      await expect(unreadAll.access.readParts({ folderId: "coast", part: 1 })).rejects.toThrow(
        AgentRefusedError,
      );
      expect(unreadAll.reads()).toEqual(["doc-unread-2"]);

      // Changed Document refusal in readOn:
      const changedDoc = makeConvAccess({
        documentsIn: () => ["doc-changed"],
        passage: () => null,
        citationSource: (id) =>
          id === "p-stale"
            ? {
                passageId: "p-stale",
                documentId: "doc-changed",
                documentName: "Revised Ledger",
                documentKind: "markdown",
                contentHash: "hash-old",
                documentDeleted: false,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                text: "Old text.",
                notCited: false,
                citedBy: null,
                yourNoteAt: null,
              }
            : null,
      });
      await expect(changedDoc.access.readPassages({ from: "p-stale" })).rejects.toThrow(
        AgentRefusedError,
      );
      expect(changedDoc.reads()).toEqual(["doc-changed"]);
    }

    // S1: read_request records deleted Document ids in req.named.open / req.named.documents even when lookingNow's still() drops them.
    {
      const deletedReq = makeConvAccess({
        documentsIn: () => ["doc-live"],
        documentsNamed: (ids) =>
          ids
            .filter((id) => id === "doc-live")
            .map((id) => ({ id, name: "Live Doc", kind: "markdown" })),
        liveDocuments: () => [{ id: "doc-live", name: "Live Doc", contentHash: "hash-live" }],
        requests: {
          ofPairing: () => [
            {
              id: "req-deleted",
              pairingId: "pairing",
              mindId: null,
              title: "Deleted Ledger",
              text: "Check deleted ledger: 991 sailings.",
              sentences: [],
              named: {
                open: ["doc-deleted-open"],
                folders: [],
                documents: ["doc-live", "doc-deleted-doc"],
              },
              createdAt: NOW,
              readAt: null,
            },
          ],
          markRead: () => ({
            id: "req-deleted",
            pairingId: "pairing",
            mindId: null,
            title: "Deleted Ledger",
            text: "Check deleted ledger: 991 sailings.",
            sentences: [],
            named: {
              open: ["doc-deleted-open"],
              folders: [],
              documents: ["doc-live", "doc-deleted-doc"],
            },
            createdAt: NOW,
            readAt: NOW,
          }),
          forMind: () => [],
        },
      });
      await deletedReq.access.readRequest({});
      expect(deletedReq.reads()).toEqual(
        expect.arrayContaining(["doc-live", "doc-deleted-open", "doc-deleted-doc"]),
      );
    }
  });

  test.each([
    {
      language: "en" as const,
      dict: en,
      unnamed: "A Document is outside this note’s Search scope.",
      namedOpen: "“Open C” is outside this note’s Search scope.",
      namedLegacy: "“Legacy Vault Ledger” is outside this note’s Search scope.",
    },
    {
      language: "zh-CN" as const,
      dict: zhCN,
      unnamed: "有一份文档不在这篇笔记的搜索范围内。",
      namedOpen: "“Open C”不在这篇笔记的搜索范围内。",
      namedLegacy: "“Legacy Vault Ledger”不在这篇笔记的搜索范围内。",
    },
  ])(
    "gates walled and legacy outside-scope Document names in CSV, PDF, and check_mind ($language)",
    async ({ language, dict, unnamed, namedOpen, namedLegacy }) => {
      const kindSentence = dict["checkRecord.kind.sentence"];
      const kindPart = dict["checkRecord.kind.part"];
      const colKind = dict["checkRecord.column.kind"];
      const colSentence = dict["checkRecord.column.sentence"];
      const colSays = dict["checkRecord.column.says"];
      const dataDir = await createTempDataFolder();
      const out = await createTempDataFolder();
      const { printed, printer } = fakePrinter();
      const { core } = await startAgentsCore(checkingModel({}), { printer });
      const [provider] = await core.listChatProviders();
      if (!provider) throw new Error("Missing provider");
      const model = { providerId: provider.id, modelId: "local-model" };
      await core.setOutputLocation(out);
      await core.updateSettings({ user: { language } });
      try {
        const scopeFolder = await core.createLibraryGroup({
          name: "Scope Folder",
          description: "",
        });
        const otherFolder = await core.createLibraryGroup({
          name: "Other Folder",
          description: "",
        });
        const thirdFolder = await core.createLibraryGroup({
          name: "Third Folder",
          description: "",
        });

        const [docA, ledgerB, openC] = await addAndProcess(core, [
          await writeSourceFile(dataDir, "Open A.md", "Port A logged 412 sailings in spring.\n"),
          await writeSourceFile(dataDir, "Ledger B.md", "Harbour revenue reached 991 million.\n"),
          await writeSourceFile(dataDir, "Open C.md", "Tidal gauge reads 17 meters.\n"),
        ]);
        if (!docA || !ledgerB || !openC) throw new Error("Expected documents");
        await core.assignDocumentGroup(docA.id, scopeFolder.id);
        await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
        await core.assignDocumentGroup(openC.id, thirdFolder.id);

        await core.setAgentsEnabled(true);
        const { launch } = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [scopeFolder.id, thirdFolder.id],
          propose: true,
        });
        const agent = await connectLegacyAgent(launch);
        const createdMind = (await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Outside Scope Wall",
            folderId: scopeFolder.id,
            markdown: "Placeholder.",
          },
        })) as { isError?: boolean; structuredContent?: { mindId?: string } };
        expect(createdMind.isError ?? false).toBe(false);
        const mindId = createdMind.structuredContent?.mindId;
        if (!mindId) throw new Error("Expected agent mindId");
        const mind = { id: mindId };
        const sWalled = "Harbour revenue reached 991 million.";
        const sOpen = "Tidal gauge reads 17 meters.";
        const sLegacy = "Legacy clause outside scope.";
        const sMulti = "First clause is outside scope and second clause is also outside scope.";

        const b1 = randomUUID();
        const b2 = randomUUID();
        const client = await connectToMind(core, mind.id);
        try {
          writeMind(client, [
            paragraph(b1, text(sWalled), {
              type: "citation",
              attrs: {
                passageId: "p-ledger-b",
                documentId: ledgerB.id,
                documentName: ledgerB.name,
                contentHash: ledgerB.contentHash,
                pageFrom: 1,
                pageTo: 1,
                quote: "Harbour revenue reached 991 million.",
                check: "found",
                checkReason: null,
              },
            }),
            paragraph(b2, text(sOpen), {
              type: "citation",
              attrs: {
                passageId: "p-open-c",
                documentId: openC.id,
                documentName: openC.name,
                contentHash: openC.contentHash,
                pageFrom: 1,
                pageTo: 1,
                quote: "Tidal gauge reads 17 meters.",
                check: "found",
                checkReason: null,
              },
            }),
          ]);
          await client.settled();

          // Run real checkSentences while Ledger B is NOT walled yet -> creates new outside-scope marks.
          await core.checkSentences({
            mindId: mind.id,
            action: "find-support",
            from: { blockId: b1, offset: 0 },
            to: { blockId: b2, offset: sOpen.length },
            requestId: randomUUID(),
          });

          // Also append a legacy outside-scope mark (name only, no detailDocumentId) and a multi-part outside-scope mark.
          const currentMarks = markedSentences(client.blocks);
          const walledMark = currentMarks.find((m) => m.check.text.includes("991"));
          const openMark = currentMarks.find((m) => m.check.text.includes("17 meters"));
          expect(walledMark?.check.state).toBe("not-checked");
          expect(walledMark?.check.reason).toBe("outside-scope");
          expect(walledMark?.check.detail).toBe("Ledger B");
          expect(walledMark?.check.detailDocumentId).toBe(ledgerB.id);
          expect(openMark?.check.reason).toBe("outside-scope");
          expect(openMark?.check.detail).toBe("Open C");
          expect(openMark?.check.detailDocumentId).toBe(openC.id);

          const legacyAttrs: ClaimCheckAttributes = {
            id: randomUUID(),
            request: randomUUID(),
            action: "find-support",
            state: "not-checked",
            reason: "outside-scope",
            detail: "Legacy Vault Ledger",
            providerId: model.providerId,
            modelId: model.modelId,
            text: sLegacy,
            evidence: null,
            says: null,
            unsupported: null,
            calculation: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            scope: { folderId: scopeFolder.id, widened: false },
            versions: [],
            excluded: [],
            checkedAt: CHECKED,
          };
          const multiBase: ClaimCheckAttributes = {
            ...legacyAttrs,
            id: randomUUID(),
            request: randomUUID(),
            text: sMulti,
            detail: "Ledger B",
          };
          const p1 = partWithResult(
            { span: { start: 0, end: 29 }, kind: "fact" },
            {
              verdict: "not-checked",
              reason: "outside-scope",
              detail: "Ledger B",
              ...(walledMark?.check.detailDocumentId
                ? { detailDocumentId: walledMark.check.detailDocumentId }
                : {}),
              versions: [],
              excluded: [],
            },
          );
          const p2 = partWithResult(
            { span: { start: 34, end: sMulti.length }, kind: "fact" },
            {
              verdict: "not-checked",
              reason: "outside-scope",
              detail: "Legacy Vault Ledger",
              versions: [],
              excluded: [],
            },
          );
          const multiAttrs = checkWithParts(multiBase, [p1, p2]);

          const existingContent = client.blocks.toArray().map((el) => el);
          expect(existingContent.length).toBeGreaterThanOrEqual(2);
          // Append legacy + multi-part paragraphs onto existing Mind while preserving checked marks.
          client.doc.transact(() => {
            for (const [sentenceText, attrs] of [
              [sLegacy, legacyAttrs],
              [sMulti, multiAttrs],
            ] as const) {
              const p = new Y.XmlElement("paragraph");
              p.setAttribute("id", randomUUID());
              const t = new Y.XmlText();
              t.insert(0, sentenceText, { claimCheck: attrs });
              p.insert(0, [t]);
              client.blocks.push([p]);
            }
          });
          await client.settled();

          // Before any wall: legacy mark still shows its stored Document name.
          const beforeWall = await core.saveCheckRecord(mind.id);
          if (beforeWall.status !== "saved") throw new Error("Expected saved before wall");
          const csvBefore = readFileSync(
            join(out, `${beforeWall.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
            "utf8",
          );
          const rowsBefore = recordRows(csvBefore);
          expect(
            rowsBefore.find((r) => r[colKind] === kindSentence && r[colSentence] === sLegacy)?.[
              colSays
            ],
          ).toBe(namedLegacy);

          // Now wall Other Folder (containing Ledger B).
          await core.updateLibraryGroup(otherFolder.id, {
            name: otherFolder.name,
            description: otherFolder.description,
            keepInside: true,
          });

          const afterWall = await core.saveCheckRecord(mind.id);
          if (afterWall.status !== "saved") throw new Error("Expected saved after wall");
          const csvAfter = readFileSync(
            join(out, `${afterWall.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
            "utf8",
          );
          const htmlAfter = printed.at(-1)?.body ?? "";
          const rowsAfter = recordRows(csvAfter);

          // New mark for walled Ledger B: name withheld -> generic outside-scope reason.
          expect(
            rowsAfter.find((r) => r[colKind] === kindSentence && r[colSentence]?.includes("991"))?.[
              colSays
            ],
          ).toBe(unnamed);
          // New mark for unwalled Open C: keeps its Document name because its id is not walled.
          expect(
            rowsAfter.find(
              (r) => r[colKind] === kindSentence && r[colSentence]?.includes("17 meters"),
            )?.[colSays],
          ).toBe(namedOpen);
          // Legacy mark (no detailDocumentId) under any wall: name withheld -> generic reason.
          expect(
            rowsAfter.find((r) => r[colKind] === kindSentence && r[colSentence] === sLegacy)?.[
              colSays
            ],
          ).toBe(unnamed);
          // Multi-part sentence: both walled-id part and legacy part withhold names.
          const multiPartRows = rowsAfter.filter(
            (r) => r[colKind] === kindPart && r[colSentence]?.includes("outside scope"),
          );
          expect(multiPartRows.length).toBeGreaterThanOrEqual(2);
          for (const partRow of multiPartRows) {
            expect(partRow[colSays]).toBe(unnamed);
          }

          // Neither CSV nor PDF HTML leaks Ledger B or Legacy Vault Ledger anywhere in reader fields.
          expect(csvReaderFields(csvAfter)).not.toContain("Ledger B");
          expect(htmlReaderFields(htmlAfter)).not.toContain("Ledger B");
          expect(csvReaderFields(csvAfter)).not.toContain("Legacy Vault Ledger");
          expect(htmlReaderFields(htmlAfter)).not.toContain("Legacy Vault Ledger");
          expect(htmlReaderFields(htmlAfter)).toContain(unnamed);

          // Verify readRecord with an outside reader's reach also gates walled/legacy names through the shared wall gate.
          const docsNow = await core.listDocuments();
          const reachedRecord = readRecord({
            fragment: client.blocks,
            language,
            documents: docsNow,
            kept: [],
            folderId: scopeFolder.id,
            title: "Outside Scope Wall",
            t: translatorFor(language),
            model: () => null,
            readQuote: (attrs) => attrs.quote ?? null,
            personId: null,
            reach: new Set([docA.id, openC.id]),
            keptInside: (id) => (id === ledgerB.id ? "Other Folder" : null),
            hasWall: true,
          });
          expect(reachedRecord.sentences.find((s) => s.text.includes("991"))?.says).toBe(unnamed);
          expect(reachedRecord.sentences.find((s) => s.text.includes("17 meters"))?.says).toBe(
            namedOpen,
          );
          expect(reachedRecord.sentences.find((s) => s.text === sLegacy)?.says).toBe(unnamed);
          const reachedMulti = reachedRecord.sentences.find((s) => s.text === sMulti);
          expect(reachedMulti?.parts?.map((p) => p.says)).toEqual([unnamed, unnamed]);

          // Also verify outside agent check_mind leaks neither walled nor legacy Document names.
          const cm = (await agent.callTool({
            name: "check_mind",
            arguments: { mindId: mind.id },
          })) as { isError?: boolean; structuredContent?: unknown };
          expect(cm.isError ?? false, JSON.stringify(cm)).toBe(false);
          const cmText = checkMindReaderFields(cm.structuredContent ?? cm);
          expect(cmText).not.toContain("Ledger B");
          expect(cmText).not.toContain("Legacy Vault Ledger");
        } finally {
          client.doc.destroy();
          await agent.close();
        }
      } finally {
        await core.close();
      }
    },
  );

  // protects=ownAiConversations keeps a conversation's read set known on conversationOnly own steps (such as ToolSearch) and flips unknown on any non-exempt own step (#4050); fails_when=exempt own steps flip unknown or non-exempt own steps stay known
  test("keeps a conversation read set known on conversationOnly own steps and flips unknown on non-exempt own steps (#4050)", async () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const pairing = {
        id: "pair-exempt-check",
        name: "Claude Code",
        client: "claude-code" as const,
        folderIds: ["coast"],
        propose: true,
        createdAt: NOW,
        lastUsedAt: NOW,
      };
      let seq = 0;
      const runWithSteps = async (stepsToEmit: OwnAiProgress[]) => {
        const controller = new AbortController();
        let readsAtEnd: readonly string[] | null | undefined;
        const runner: OwnAiRunner = {
          installed: async () => true,
          status: async () => ({ kind: "ready", version: "2.1.332" }),
          choosesModes: () => false,
          run: async (req) => {
            for (const step of stepsToEmit) req.progress?.(step);
            return { kind: "finished", reply: "Done." };
          },
          purge: async () => true,
        };
        const conv = createOwnAiConversations({
          db,
          runner,
          askable: () => [pairing],
          citationsOf: () => [],
          conversationGrant: (_pairingId, _front, hears) => ({
            launch: { command: "noop", args: [], env: {} },
            end: async () => {
              readsAtEnd = hears.sessionReads?.() ?? null;
            },
          }),
          consented: async () => true,
          heldBack: () => null,
          onReachChange: () => () => undefined,
          turned: () => undefined,
          moded: () => undefined,
          titleOf: () => "Exempt test",
          noteStatus: () => () => ({ title: "Exempt test", deleted: false }),
          agentName: () => "Claude Code",
          newId: () => `ex-id-${++seq}`,
          now: () => NOW,
          lifetime: controller.signal,
          log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        });
        const mindId = `mind-${++seq}`;
        await conv.ask({ mindId, words: "check" });
        await expect.poll(() => readsAtEnd !== undefined, { timeout: 5_000 }).toBe(true);
        controller.abort();
        return readsAtEnd;
      };

      // Exempt conversation-only tool (both going and done) stays known ([] !== null).
      const exemptReads = await runWithSteps([
        {
          kind: "own",
          id: "c1",
          action: { kind: "other", value: "ToolSearch" },
          state: "going",
          conversationOnly: true,
        },
        {
          kind: "own",
          id: "c1",
          action: { kind: "other", value: "ToolSearch" },
          state: "done",
          conversationOnly: true,
        },
      ]);
      expect(exemptReads).toEqual([]);

      // Non-exempt own step flips the conversation unknown permanently (null).
      const nonExemptReads = await runWithSteps([
        {
          kind: "own",
          id: "c2",
          action: { kind: "other", value: "Task" },
          state: "going",
        },
      ]);
      expect(nonExemptReads).toBeNull();

      // Mixed turn: an exempt step alongside a non-exempt step still flips the conversation unknown.
      const mixedReads = await runWithSteps([
        {
          kind: "own",
          id: "c3",
          action: { kind: "other", value: "ToolSearch" },
          state: "going",
          conversationOnly: true,
        },
        {
          kind: "own",
          id: "c3",
          action: { kind: "other", value: "ToolSearch" },
          state: "done",
          conversationOnly: true,
        },
        {
          kind: "own",
          id: "c4",
          action: { kind: "command", value: "ls" },
          state: "going",
        },
        {
          kind: "own",
          id: "c4",
          action: { kind: "command", value: "ls" },
          state: "done",
        },
      ]);
      expect(mixedReads).toBeNull();
    } finally {
      db.close();
    }
  });

  test("withholds walled and out-of-reach Figure schedule sources in PDF check records while keeping Note figure, verdict, and unwalled rows", async () => {
    const dataDir = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    await core.setOutputLocation(out);
    try {
      const secretFolder = await core.createLibraryGroup({ name: "Secret", description: "" });
      const publicFolder = await core.createLibraryGroup({ name: "Public", description: "" });
      const noteFolder = await core.createLibraryGroup({ name: "Client Memo", description: "" });

      const secretPdfPath = join(dataDir, "Secret Ledger.pdf");
      await writeFile(secretPdfPath, buildPdf([{ lines: ["Revenue £991."] }]));
      const publicPdfPath = join(dataDir, "Public Memo.pdf");
      await writeFile(
        publicPdfPath,
        buildPdf([{ lines: ["Overview page."] }, { lines: ["Operating costs £50."] }]),
      );
      const [secretDoc, publicDoc] = await addAndProcess(core, [secretPdfPath, publicPdfPath]);
      if (!secretDoc || !publicDoc) throw new Error("Expected documents");
      await core.assignDocumentGroup(secretDoc.id, secretFolder.id);
      await core.assignDocumentGroup(publicDoc.id, publicFolder.id);

      const mind = await core.createMind({ title: "Figure Wall Memo", folderId: noteFolder.id });
      const client = await connectToMind(core, mind.id);
      try {
        const sWalled = "Revenue was £100.";
        const sPublic = "Operating costs were £50.";
        writeMind(client, [
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [{ type: "text", text: sWalled }],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [{ type: "text", text: sPublic }],
          },
        ]);
        await client.settled();

        const occurrences = figuresInMind(client.blocks);
        const revOcc = occurrences.find((occ) => occ.reading.chars === "£100");
        const headOcc = occurrences.find((occ) => occ.reading.chars === "£50");
        if (!revOcc || !headOcc) throw new Error("Expected both figure occurrences");

        const secretNum = readFigures("Revenue £991.")[0];
        const publicNum = readFigures("Operating costs £50.")[0];
        if (!secretNum || !publicNum) throw new Error("Expected parsed source figures");

        const secretCite = {
          passageId: "p-secret-1",
          documentId: secretDoc.id,
          documentName: secretDoc.name,
          contentHash: secretDoc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: "Revenue £991.",
          check: "found" as const,
          checkReason: null,
        };
        const publicCite = {
          passageId: "p-public-2",
          documentId: publicDoc.id,
          documentName: publicDoc.name,
          contentHash: publicDoc.contentHash,
          pageFrom: 2,
          pageTo: 2,
          location: null,
          quote: "Operating costs £50.",
          check: "found" as const,
          checkReason: null,
        };

        const toInput = (
          name: string,
          label: string,
          fig: NonNullable<ReturnType<typeof readFigures>[number]>,
          citation: typeof secretCite,
        ) => ({
          name,
          label,
          citation,
          number: {
            chars: fig.chars,
            at: fig.start,
            value: fig.value,
            scale: fig.scale,
            scaleWord: fig.scaleWord,
            unit: fig.unit,
            decimals: fig.decimals,
            approximate: fig.approximate,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        });

        const revBase: ClaimCheckAttributes = {
          id: randomUUID(),
          request: randomUUID(),
          action: "check-against-documents",
          state: "contradicted",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "claude-sonnet",
          text: sWalled,
          evidence: secretCite,
          says: "Secret Ledger reports revenue of £991.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: noteFolder.id, widened: true },
          versions: [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
          excluded: [],
          checkedAt: CHECKED,
        };
        const revAttrs: ClaimCheckAttributes = {
          ...revBase,
          figures: [
            {
              ...revBase,
              ...emptyFigureFinding(revOcc),
              source: secretCite,
              sourceInput: toInput("revenue", "Revenue", secretNum, secretCite),
              difference: 100 - 991,
            },
          ],
          remainder: null,
        };

        const headBase: ClaimCheckAttributes = {
          id: randomUUID(),
          request: randomUUID(),
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "claude-sonnet",
          text: sPublic,
          evidence: publicCite,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: noteFolder.id, widened: true },
          versions: [{ documentId: publicDoc.id, contentHash: publicDoc.contentHash }],
          excluded: [],
          checkedAt: CHECKED,
        };
        const headAttrs: ClaimCheckAttributes = {
          ...headBase,
          figures: [
            {
              ...headBase,
              ...emptyFigureFinding(headOcc),
              source: publicCite,
              sourceInput: toInput("costs", "Operating costs", publicNum, publicCite),
              difference: 0,
            },
          ],
          remainder: null,
        };

        client.doc.transact(() => {
          const p0 = client.blocks.get(0);
          const p1 = client.blocks.get(1);
          if (p0 instanceof Y.XmlElement) {
            const t0 = p0.get(0);
            if (t0 instanceof Y.XmlText) t0.format(0, t0.length, { claimCheck: revAttrs });
          }
          if (p1 instanceof Y.XmlElement) {
            const t1 = p1.get(0);
            if (t1 instanceof Y.XmlText) t1.format(0, t1.length, { claimCheck: headAttrs });
          }
        });
        await client.settled();

        // 1. Before walling Secret: both rows appear with their source values and Document names.
        const savedBefore = await core.saveCheckRecord(mind.id);
        expect(savedBefore.status).toBe("saved");
        const htmlBefore = printed.at(-1)?.body ?? "";
        expect(htmlBefore).toContain('<table class="record-figures">');
        expect(htmlReaderFields(htmlBefore)).toContain("£991");
        expect(htmlReaderFields(htmlBefore)).toContain(secretDoc.name);
        expect(htmlReaderFields(htmlBefore)).toContain(publicDoc.name);

        // 2. Wall Secret Folder: end-to-end saveCheckRecord withholds source value, Document,
        // location, difference, and reason while keeping the Note's own figure (£100), verdict,
        // and unwalled Public Memo row unchanged.
        await core.updateLibraryGroup(secretFolder.id, {
          name: secretFolder.name,
          description: secretFolder.description,
          keepInside: true,
        });
        const savedWalled = await core.saveCheckRecord(mind.id);
        expect(savedWalled.status).toBe("saved");
        const htmlWalled = printed.at(-1)?.body ?? "";
        const figuresWalled =
          htmlWalled.match(/<table class="record-figures">[\s\S]*?<\/table>/)?.[0] ?? "";
        expect(figuresWalled).not.toBe("");
        expect(htmlReaderFields(htmlWalled)).not.toContain("991");
        expect(htmlReaderFields(htmlWalled)).not.toContain("Secret Ledger");
        expect(htmlReaderFields(htmlWalled)).not.toContain("891");
        expect(htmlReaderFields(htmlWalled)).not.toContain(en["claim.why.contradicted"]);
        expect(figuresWalled).not.toContain("991");
        expect(figuresWalled).not.toContain("Secret Ledger");
        expect(figuresWalled).not.toContain("p. 1");
        expect(figuresWalled).not.toContain("891");
        expect(figuresWalled).not.toContain(en["claim.why.contradicted"]);
        // Note's own figure, verdict, and the same withheld-Folder wording other rows use stay.
        expect(figuresWalled).toContain("£100");
        expect(figuresWalled).toContain(en["figures.filter.look"]);
        expect(figuresWalled).toContain("Kept inside Secret");
        // Unwalled row beside it is unchanged.
        expect(figuresWalled).toContain(publicDoc.name);
        expect(figuresWalled).toContain("p. 2");
        expect(figuresWalled).toContain("£50");
        expect(figuresWalled).toContain(en["claim.state.supported"]);

        // 3. With a reader's reach (only Public Memo in reach, even without a Folder wall):
        // source value, Document, location, difference, reason, and Folder name are all withheld.
        await core.updateLibraryGroup(secretFolder.id, {
          name: secretFolder.name,
          description: secretFolder.description,
          keepInside: false,
        });
        const docsNow = await core.listDocuments();
        const scheduleNow = await core.getFigureSchedule(mind.id);
        const recordMaker = createCheckRecord({
          mind: () => mind,
          read: (_id, look) => look(client.blocks),
          providers: async () => [],
          documents: () => docsNow,
          keptCitationTexts: () => [],
          readableQuote: (attrs) => attrs.quote ?? null,
          scopeItemName: () => null,
          localMode: () => false,
          language: () => "en",
          printer: null,
          paper: () => "a4",
          now: () => NOW,
          figures: () => scheduleNow.rows,
          personId: () => null,
        });
        const reached = await recordMaker.build(mind.id, new Set([publicDoc.id]));
        const htmlReach = renderRecordHtml(reached);
        const figuresReach =
          htmlReach.match(/<table class="record-figures">[\s\S]*?<\/table>/)?.[0] ?? "";
        expect(figuresReach).not.toBe("");
        expect(htmlReaderFields(htmlReach)).not.toContain("991");
        expect(htmlReaderFields(htmlReach)).not.toContain("Secret Ledger");
        expect(htmlReaderFields(htmlReach)).not.toContain("891");
        expect(htmlReaderFields(htmlReach)).not.toContain("Secret");
        expect(figuresReach).not.toContain("991");
        expect(figuresReach).not.toContain("Secret Ledger");
        expect(figuresReach).not.toContain("p. 1");
        expect(figuresReach).not.toContain("891");
        expect(figuresReach).not.toContain(en["claim.why.contradicted"]);
        expect(figuresReach).toContain("£100");
        expect(figuresReach).toContain(en["figures.filter.look"]);
        expect(figuresReach).toContain(publicDoc.name);
        expect(figuresReach).toContain("p. 2");
        expect(figuresReach).toContain(en["claim.state.supported"]);
      } finally {
        client.doc.destroy();
      }
    } finally {
      await core.close();
    }
  });

  // protects=every Figure source slot in gateFigureScheduleRow (unit statement, calculated input, source footing input, Analysis citation) withholds source details in the rendered PDF under both a Folder wall and a reader's reach while keeping unwalled rows; fails_when=any of the four source slots is omitted from gateFigureScheduleRow.
  test("withholds walled unit statement, calculated input, source footing input, and Analysis citation in Figure schedule PDF output", async () => {
    const dataDir = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}));
    try {
      const secretFolder = await core.createLibraryGroup({ name: "Secret", description: "" });
      const publicFolder = await core.createLibraryGroup({ name: "Public", description: "" });
      const noteFolder = await core.createLibraryGroup({ name: "Client Memo", description: "" });

      const secretPdfPath = join(dataDir, "Secret Ledger.pdf");
      await writeFile(
        secretPdfPath,
        buildPdf([{ lines: ["All amounts in GBP millions. Segment £737."] }]),
      );
      const publicPdfPath = join(dataDir, "Public Memo.pdf");
      await writeFile(
        publicPdfPath,
        buildPdf([{ lines: ["Overview page."] }, { lines: ["Baseline figure £500."] }]),
      );
      const [secretDoc, publicDoc] = await addAndProcess(core, [secretPdfPath, publicPdfPath]);
      if (!secretDoc || !publicDoc) throw new Error("Expected documents");
      await core.assignDocumentGroup(secretDoc.id, secretFolder.id);
      await core.assignDocumentGroup(publicDoc.id, publicFolder.id);

      const mind = await core.createMind({ title: "Four Figure Gates", folderId: noteFolder.id });
      const client = await connectToMind(core, mind.id);
      try {
        const docs = await core.listDocuments();
        const secretCite = {
          passageId: "p-secret-gate",
          documentId: secretDoc.id,
          documentName: secretDoc.name,
          contentHash: secretDoc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: "Segment £737.",
          check: "found" as const,
          checkReason: null,
        };
        const publicCite = {
          passageId: "p-public-gate",
          documentId: publicDoc.id,
          documentName: publicDoc.name,
          contentHash: publicDoc.contentHash,
          pageFrom: 2,
          pageTo: 2,
          location: null,
          quote: "Baseline figure £500.",
          check: "found" as const,
          checkReason: null,
        };
        const fig = (chars: string) => {
          const parsed = readFigures(chars)[0];
          if (!parsed) throw new Error(`Expected parsed figure for ${chars}`);
          return parsed;
        };
        const toInput = (
          name: string,
          label: string,
          chars: string,
          citation: typeof secretCite,
          unitStatement: NonNullable<FigureScheduleRow["sourceInput"]>["unitStatement"] = null,
        ) => {
          const parsed = fig(chars);
          return {
            name,
            label,
            citation,
            number: {
              chars: parsed.chars,
              at: parsed.start,
              value: parsed.value,
              scale: parsed.scale,
              scaleWord: parsed.scaleWord,
              unit: parsed.unit,
              decimals: parsed.decimals,
              approximate: parsed.approximate,
              reading: null,
            },
            cell: null,
            unitStatement,
          };
        };
        const locator = (blockId: string) => ({
          kind: "text" as const,
          from: { blockId, offset: 0 },
          to: { blockId, offset: 4 },
        });
        const shownLook = (state: "contradicted" | "supported") =>
          state === "contradicted"
            ? ({ state: "contradicted", reason: null, detail: null } as const)
            : ({ state: "supported", reason: null, detail: null } as const);

        const row1UnitStatement: FigureScheduleRow = {
          number: 1,
          id: "fig-unit",
          locator: locator("b-1"),
          reading: fig("£100"),
          calculated: null,
          source: publicCite,
          sourceInput: toInput("rev", "Revenue", "£515", publicCite, {
            citation: secretCite,
            scale: 1_000_000,
            scaleWord: "million",
            currency: "GBP",
            currencyChars: "£",
          }),
          roundedFrom: null,
          difference: -415,
          footing: [],
          sentence: null,
          shown: shownLook("contradicted"),
          reason: "units-may-differ",
          sourceValue: 515,
          sourceShown: "£515",
          checkedAt: CHECKED,
          model: null,
          cited: false,
          signOff: null,
          place: { heading: null, paragraph: 1 },
        };

        const row2CalcInput: FigureScheduleRow = {
          number: 2,
          id: "fig-calc",
          locator: locator("b-2"),
          reading: fig("£200"),
          calculated: {
            id: "calc-1",
            analysisId: null,
            figure: {
              label: "Combined total",
              formula: "openPart + secretPart",
              inputs: [
                toInput("openPart", "Open part", "£500", publicCite),
                toInput("secretPart", "Secret part", "£126", secretCite),
              ],
              value: 626,
              unit: { kind: "currency", code: "GBP" },
              approximate: false,
              shown: "£626",
              show: { language: "en", as: null, decimals: 0, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
            },
          },
          source: null,
          sourceInput: null,
          roundedFrom: null,
          difference: -426,
          footing: [],
          sentence: null,
          shown: shownLook("contradicted"),
          reason: "contradicted",
          sourceValue: 626,
          sourceShown: "£626",
          checkedAt: CHECKED,
          model: null,
          cited: false,
          signOff: null,
          place: { heading: null, paragraph: 2 },
        };

        const row3SourceFooting: FigureScheduleRow = {
          number: 3,
          id: "fig-footing",
          locator: locator("b-3"),
          reading: fig("£300"),
          calculated: null,
          source: null,
          sourceInput: null,
          roundedFrom: null,
          difference: null,
          footing: [
            {
              id: "foot-row-1",
              role: "total",
              axis: "row",
              sum: 280,
              difference: 20,
              agrees: false,
              componentIds: [],
              excludedIds: [],
            },
          ],
          sourceFooting: [
            {
              axis: "row",
              componentIds: [],
              sum: 300,
              agrees: false,
              inputs: [toInput("secretSeg", "Secret Segment", "£737", secretCite)],
            },
          ],
          sentence: null,
          shown: shownLook("contradicted"),
          reason: null,
          sourceValue: null,
          sourceShown: null,
          checkedAt: CHECKED,
          model: null,
          cited: false,
          signOff: null,
          place: { heading: null, paragraph: 3 },
        };

        const row4AnalysisCite: FigureScheduleRow = {
          number: 4,
          id: "fig-analysis",
          locator: locator("b-4"),
          reading: fig("£400"),
          calculated: null,
          analysisRecord: {
            recalculated: false,
            citations: [secretCite],
          },
          source: null,
          sourceInput: null,
          roundedFrom: null,
          difference: -448,
          footing: [],
          sentence: null,
          shown: shownLook("contradicted"),
          reason: "differs-from-analysis",
          sourceValue: 848,
          sourceShown: "£848",
          checkedAt: CHECKED,
          model: null,
          cited: false,
          signOff: null,
          place: { heading: null, paragraph: 4 },
        };

        const row5UnwalledControl: FigureScheduleRow = {
          number: 5,
          id: "fig-open",
          locator: locator("b-5"),
          reading: fig("£500"),
          calculated: null,
          source: publicCite,
          sourceInput: toInput("base", "Baseline", "£500", publicCite),
          roundedFrom: null,
          difference: 0,
          footing: [],
          sentence: null,
          shown: shownLook("supported"),
          reason: null,
          sourceValue: 500,
          sourceShown: "£500",
          checkedAt: CHECKED,
          model: null,
          cited: false,
          signOff: null,
          place: { heading: null, paragraph: 5 },
        };

        const rows = [
          row1UnitStatement,
          row2CalcInput,
          row3SourceFooting,
          row4AnalysisCite,
          row5UnwalledControl,
        ];
        const figureRowsHtml = (html: string): string[] => {
          const table = html.match(/<table class="record-figures">[\s\S]*?<\/table>/)?.[0] ?? "";
          const tbody = table.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
          return [...tbody.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
        };
        const makeRecord = (opts: {
          keptInside?: ((mindId: string, docId: string) => string | null) | undefined;
          hasWall?: boolean | undefined;
          reach?: ReadonlySet<string> | null;
        }) => {
          const maker = createCheckRecord({
            mind: () => mind,
            read: (_id, look) => look(client.blocks),
            providers: async () => [],
            documents: () => docs,
            keptCitationTexts: () => [],
            readableQuote: (attrs) => attrs.quote ?? null,
            scopeItemName: () => null,
            localMode: () => false,
            language: () => "en",
            printer: null,
            paper: () => "a4",
            now: () => NOW,
            figures: () => rows,
            personId: () => null,
            ...(opts.keptInside && { keptInside: opts.keptInside }),
            ...(opts.hasWall !== undefined && { hasWall: () => opts.hasWall ?? false }),
          });
          return maker.build(mind.id, opts.reach ?? null);
        };

        // 1. Unwalled baseline: all four source details render before the wall exists.
        const htmlOpen = renderRecordHtml(await makeRecord({}));
        const openTrs = figureRowsHtml(htmlOpen);
        expect(openTrs).toHaveLength(5);
        expect(openTrs[0]).toContain("£515");
        expect(openTrs[0]).toContain("415");
        expect(openTrs[0]).toContain(publicDoc.name);
        expect(openTrs[0]).toContain(en["claim.why.unitsMayDiffer"]);
        expect(openTrs[1]).toContain("£626");
        expect(openTrs[1]).toContain(en["claim.why.contradicted"]);
        expect(openTrs[2]).toContain("Secret Segment");
        expect(openTrs[2]).toContain("737");
        expect(openTrs[3]).toContain("£848");
        expect(openTrs[3]).toContain("448");
        expect(openTrs[3]).toContain(en["claim.why.differsFromAnalysis"]);

        // 2. Folder wall on Secret: every one of the four rows withholds its source values and
        // reasons and prints "Kept inside Secret", while row 5 (unwalled control) stays intact.
        const htmlWalled = renderRecordHtml(
          await makeRecord({
            keptInside: (_m, docId) => (docId === secretDoc.id ? "Secret" : null),
            hasWall: true,
          }),
        );
        const walledTrs = figureRowsHtml(htmlWalled);
        expect(walledTrs).toHaveLength(5);

        // Row 1: walled unit statement
        expect(walledTrs[0]).toContain("£100");
        expect(walledTrs[0]).toContain("Kept inside Secret");
        expect(walledTrs[0]).not.toContain("515");
        expect(walledTrs[0]).not.toContain("415");
        expect(walledTrs[0]).not.toContain(publicDoc.name);
        expect(walledTrs[0]).not.toContain(en["claim.why.unitsMayDiffer"]);

        // Row 2: calculated figure's walled input
        expect(walledTrs[1]).toContain("= £200");
        expect(walledTrs[1]).toContain("Kept inside Secret");
        expect(walledTrs[1]).not.toContain("626");
        expect(walledTrs[1]).not.toContain("426");
        expect(walledTrs[1]).not.toContain(en["claim.why.contradicted"]);

        // Row 3: source footing's walled input
        expect(walledTrs[2]).toContain("£300");
        expect(walledTrs[2]).toContain("Kept inside Secret");
        expect(walledTrs[2]).not.toContain("Secret Segment");
        expect(walledTrs[2]).not.toContain("737");

        // Row 4: Analysis's walled Citation
        expect(walledTrs[3]).toContain("£400");
        expect(walledTrs[3]).toContain("Kept inside Secret");
        expect(walledTrs[3]).not.toContain("848");
        expect(walledTrs[3]).not.toContain("448");
        expect(walledTrs[3]).not.toContain(en["claim.why.differsFromAnalysis"]);

        // Row 5: unwalled control
        expect(walledTrs[4]).toContain("£500");
        expect(walledTrs[4]).toContain(publicDoc.name);
        expect(walledTrs[4]).toContain("p. 2");
        expect(walledTrs[4]).toContain(en["claim.state.supported"]);

        // 3. Reader's reach omitting Secret (no Folder wall): all four rows withhold values,
        // reasons, and Folder name, while row 5 stays intact.
        const htmlReach = renderRecordHtml(await makeRecord({ reach: new Set([publicDoc.id]) }));
        const reachTrs = figureRowsHtml(htmlReach);
        expect(reachTrs).toHaveLength(5);
        for (const idx of [0, 1, 2, 3]) {
          expect(reachTrs[idx]).not.toContain("Secret");
        }
        expect(reachTrs[0]).not.toContain("515");
        expect(reachTrs[1]).not.toContain("626");
        expect(reachTrs[2]).not.toContain("737");
        expect(reachTrs[3]).not.toContain("848");
        expect(reachTrs[4]).toContain(publicDoc.name);
      } finally {
        client.doc.destroy();
      }
    } finally {
      await core.close();
    }
  });

  // protects=check record summary rows ("Documents searched" and "What couldn't be read") withhold walled Document names and non-Document unread file names under a wall without shrinking the unread count; fails_when=either summary gate is removed or unread files with no Document shrink the unread count when a kept-inside Folder exists.
  test("gates Documents searched and What couldn't be read in PDF and CSV without shrinking the unread count under a wall", async () => {
    const dataDir = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    await core.setOutputLocation(out);
    try {
      const secretFolder = await core.createLibraryGroup({ name: "Secret", description: "" });
      const publicFolder = await core.createLibraryGroup({ name: "Public", description: "" });
      const noteFolder = await core.createLibraryGroup({ name: "Client Memo", description: "" });

      const secretPdfPath = join(dataDir, "Secret Ledger.pdf");
      await writeFile(secretPdfPath, buildPdf([{ lines: ["Secret figures."] }]));
      const publicPdfPath = join(dataDir, "Public Memo.pdf");
      await writeFile(publicPdfPath, buildPdf([{ lines: ["Public figures."] }]));
      const [secretDoc, publicDoc] = await addAndProcess(core, [secretPdfPath, publicPdfPath]);
      if (!secretDoc || !publicDoc) throw new Error("Expected documents");
      await core.assignDocumentGroup(secretDoc.id, secretFolder.id);
      await core.assignDocumentGroup(publicDoc.id, publicFolder.id);

      const mind = await core.createMind({ title: "Summary Gate Note", folderId: noteFolder.id });
      const client = await connectToMind(core, mind.id);
      const reqId = randomUUID();
      const sentence = "Public figures agree with the memo.";
      try {
        writeMind(client, [
          paragraph(
            randomUUID(),
            text(sentence, {
              type: "claimCheck",
              attrs: {
                id: randomUUID(),
                request: reqId,
                action: "check-against-documents",
                state: "supported",
                reason: null,
                detail: null,
                providerId: null,
                modelId: "claude-sonnet",
                text: sentence,
                evidence: {
                  passageId: "p-pub-sum",
                  documentId: publicDoc.id,
                  documentName: publicDoc.name,
                  contentHash: publicDoc.contentHash,
                  pageFrom: 1,
                  pageTo: 1,
                  location: null,
                  quote: "Public figures.",
                  check: "found",
                  checkReason: null,
                },
                says: null,
                unsupported: null,
                calculation: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                scope: {
                  folderId: noteFolder.id,
                  widened: false,
                  chosen: { folderIds: [], tagIds: [], documentIds: [secretDoc.id, publicDoc.id] },
                },
                versions: [{ documentId: publicDoc.id, contentHash: publicDoc.contentHash }],
                excluded: [],
                checkedAt: CHECKED,
              },
            }),
          ),
        ]);
        recordCheckUnread(
          client.doc,
          reqId,
          [
            {
              id: publicDoc.id,
              name: "Public Memo.pdf",
              reason: "scan",
              extension: ".pdf",
              documentId: publicDoc.id,
              pages: [],
            },
            {
              id: secretDoc.id,
              name: "Secret Ledger.pdf",
              reason: "scan",
              extension: ".pdf",
              documentId: secretDoc.id,
              pages: [],
            },
            {
              id: "Blueprint.dwg",
              name: "Blueprint.dwg",
              reason: "format",
              extension: ".dwg",
              documentId: null,
              pages: [],
            },
            {
              id: "Floorplan.dwg",
              name: "Floorplan.dwg",
              reason: "format",
              extension: ".dwg",
              documentId: null,
              pages: [],
            },
          ],
          new Set([reqId]),
        );
        await client.settled();

        const csvSummaryValue = (csv: string, heading: string): string => {
          const parsed = parseCsv(csv);
          return parsed.find((r) => r[0] === heading)?.[1] ?? "";
        };
        const htmlSummaryValue = (html: string, heading: string): string => {
          const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return (
            html.match(
              new RegExp(`<tr><th scope="row">${escaped}</th><td>([\\s\\S]*?)</td></tr>`),
            )?.[1] ?? ""
          );
        };

        // 1. Before walling Secret: both Documents searched and all 4 unread files are named.
        const before = await core.saveCheckRecord(mind.id);
        if (before.status !== "saved") throw new Error("Expected saved before wall");
        const csvBefore = readFileSync(
          join(out, `${before.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlBefore = printed.at(-1)?.body ?? "";
        for (const searchedCell of [
          csvSummaryValue(csvBefore, en["checkRecord.summary.folder"]),
          htmlSummaryValue(htmlBefore, en["checkRecord.summary.folder"]),
        ]) {
          expect(searchedCell).toContain("Secret Ledger");
          expect(searchedCell).toContain("Public Memo");
        }
        for (const unreadCell of [
          csvSummaryValue(csvBefore, en["unread.heading"]),
          htmlSummaryValue(htmlBefore, en["unread.heading"]),
        ]) {
          expect(unreadCell).toContain("4 files couldn’t be read");
          expect(unreadCell).toContain("Secret Ledger.pdf");
          expect(unreadCell).toContain("Public Memo.pdf");
          expect(unreadCell).toContain("Blueprint.dwg");
          expect(unreadCell).toContain("Floorplan.dwg");
        }

        // 2. Wall Secret: Documents searched replaces Secret Ledger with "Kept inside Secret";
        // What couldn't be read drops the walled Document name and both no-Document names while
        // keeping the total count at 4.
        await core.updateLibraryGroup(secretFolder.id, {
          name: secretFolder.name,
          description: secretFolder.description,
          keepInside: true,
        });
        const walled = await core.saveCheckRecord(mind.id);
        if (walled.status !== "saved") throw new Error("Expected saved under wall");
        const csvWalled = readFileSync(
          join(out, `${walled.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlWalled = printed.at(-1)?.body ?? "";
        for (const searchedCell of [
          csvSummaryValue(csvWalled, en["checkRecord.summary.folder"]),
          htmlSummaryValue(htmlWalled, en["checkRecord.summary.folder"]),
        ]) {
          expect(searchedCell).toContain("Public Memo");
          expect(searchedCell).toContain("Kept inside Secret");
          expect(searchedCell).not.toContain("Secret Ledger");
        }
        for (const unreadCell of [
          csvSummaryValue(csvWalled, en["unread.heading"]),
          htmlSummaryValue(htmlWalled, en["unread.heading"]),
        ]) {
          expect(unreadCell).toContain("4 files couldn’t be read");
          expect(unreadCell).toContain("Public Memo.pdf");
          expect(unreadCell).toContain("and 3 more");
          expect(unreadCell).not.toContain("Secret Ledger");
          expect(unreadCell).not.toContain("Blueprint.dwg");
          expect(unreadCell).not.toContain("Floorplan.dwg");
        }
        for (const output of [csvWalled, htmlWalled]) {
          expect(output).not.toContain("Secret Ledger");
          expect(output).not.toContain("Blueprint.dwg");
          expect(output).not.toContain("Floorplan.dwg");
        }

        // 3. Standalone two unread files with no Document (Blueprint.dwg and Floorplan.dwg) when a
        // kept-inside Folder exists: count stays 2 ("2 files couldn’t be read"), neither file is
        // named, and no dangling "and N more" line is printed.
        const noDocMind = await core.createMind({
          title: "Unread No-Document Note",
          folderId: noteFolder.id,
        });
        const noDocClient = await connectToMind(core, noDocMind.id);
        const req2 = randomUUID();
        try {
          writeMind(noDocClient, [
            paragraph(
              randomUUID(),
              text(sentence, {
                type: "claimCheck",
                attrs: {
                  id: randomUUID(),
                  request: req2,
                  action: "check-against-documents",
                  state: "supported",
                  reason: null,
                  detail: null,
                  providerId: null,
                  modelId: "claude-sonnet",
                  text: sentence,
                  evidence: {
                    passageId: "p-pub-sum-2",
                    documentId: publicDoc.id,
                    documentName: publicDoc.name,
                    contentHash: publicDoc.contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: null,
                    quote: "Public figures.",
                    check: "found",
                    checkReason: null,
                  },
                  says: null,
                  unsupported: null,
                  calculation: null,
                  citedCaseUnchecked: false,
                  citedCaseFound: false,
                  scope: { folderId: noteFolder.id, widened: true },
                  versions: [{ documentId: publicDoc.id, contentHash: publicDoc.contentHash }],
                  excluded: [],
                  checkedAt: CHECKED,
                },
              }),
            ),
          ]);
          recordCheckUnread(
            noDocClient.doc,
            req2,
            [
              {
                id: "Blueprint.dwg",
                name: "Blueprint.dwg",
                reason: "format",
                extension: ".dwg",
                documentId: null,
                pages: [],
              },
              {
                id: "Floorplan.dwg",
                name: "Floorplan.dwg",
                reason: "format",
                extension: ".dwg",
                documentId: null,
                pages: [],
              },
            ],
            new Set([req2]),
          );
          await noDocClient.settled();

          const savedNoDoc = await core.saveCheckRecord(noDocMind.id);
          if (savedNoDoc.status !== "saved") throw new Error("Expected saved no-doc unread");
          const csvNoDoc = readFileSync(
            join(out, `${savedNoDoc.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
            "utf8",
          );
          const htmlNoDoc = printed.at(-1)?.body ?? "";
          for (const output of [csvNoDoc, htmlNoDoc]) {
            expect(output).toContain(en["unread.heading"]);
            expect(output).toContain("2 files couldn’t be read");
            expect(output).not.toContain("Blueprint.dwg");
            expect(output).not.toContain("Floorplan.dwg");
            expect(output).not.toContain("and 2 more");
          }
        } finally {
          noDocClient.doc.destroy();
        }

        // 4. Reader's reach omitting Secret (no Folder wall): Documents searched omits both
        // Secret Ledger and the Secret Folder name; unread count stays 4 with no leaked names.
        await core.updateLibraryGroup(secretFolder.id, {
          name: secretFolder.name,
          description: secretFolder.description,
          keepInside: false,
        });
        const docsNow = await core.listDocuments();
        const maker = createCheckRecord({
          mind: () => mind,
          read: (_id, look) => look(client.blocks),
          providers: async () => [],
          documents: () => docsNow,
          keptCitationTexts: () => [],
          readableQuote: (attrs) => attrs.quote ?? null,
          scopeItemName: (kind, id) =>
            kind === "document" ? (docsNow.find((d) => d.id === id)?.name ?? null) : null,
          localMode: () => false,
          language: () => "en",
          printer: null,
          paper: () => "a4",
          now: () => NOW,
          figures: () => [],
          personId: () => null,
        });
        const reached = await maker.build(mind.id, new Set([publicDoc.id]));
        const csvReach = renderCsv(reached);
        const htmlReach = renderRecordHtml(reached);
        for (const output of [csvReach, htmlReach]) {
          expect(output).toContain("Public Memo");
          expect(output).not.toContain("Secret Ledger");
          expect(output).not.toContain("Kept inside Secret");
          expect(output).not.toContain("Blueprint.dwg");
          expect(output).not.toContain("Floorplan.dwg");
          expect(output).toContain("4 files couldn’t be read");
          expect(output).toContain("and 3 more");
        }
      } finally {
        client.doc.destroy();
      }
    } finally {
      await core.close();
    }
  });

  // protects=a carried Answer check marks its read set as tracked only when the deciding Citation has verdictDocuments, so rechecking a sibling Citation with extra reads never turns an older Contradicted verdict into a known read set that leaks a walled Document's figure in exported CSV or PDF (#4050); fails_when=trackedBatch uses judged.some(...) and prints the walled Document's figure in CSV or PDF
  test("withholds an unrecorded deciding Citation verdict in CSV and PDF even when a sibling Citation in the same sentence was rechecked with extra reads (#4050)", async () => {
    const dir = await createTempDataFolder();
    const out = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const { printed, printer } = fakePrinter();
    const core = startCore(dir, { printer });
    try {
      await core.setOutputLocation(out);
      const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
      const walledFolder = await core.createLibraryGroup({
        name: "Walled Folder",
        description: "",
      });
      const quoteA = "North Harbor recorded 120 sailings in Q1.";
      const quoteC = "South Pier logged 44 berths in Q1.";
      const [openA, openC, extraOpen, ledgerB] = await addAndProcess(core, [
        await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`),
        await writeSourceFile(sources, "Open C.md", `# Open C\n\n${quoteC}`),
        await writeSourceFile(sources, "Extra Open.md", "# Extra Open\n\nHarbor addendum."),
        await writeSourceFile(
          sources,
          "Ledger B.md",
          "# Ledger B\n\nPrivate audit confirmed 987,654 metric tonnes.",
        ),
      ]);
      if (!openA || !openC || !extraOpen || !ledgerB) throw new Error("Expected four documents");
      await core.assignDocumentGroup(openA.id, openFolder.id);
      await core.assignDocumentGroup(openC.id, openFolder.id);
      await core.assignDocumentGroup(extraOpen.id, openFolder.id);
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);

      const leakedFigure = "987,654";
      const legacyContradictedVerdict = `Private audit says ${leakedFigure} metric tonnes, not 500 sailings.`;
      const trackedOpenVerdict = "Open schedule says 120 sailings, not 500.";

      const buildMixedAnswer = (c1Tracked: boolean) => ({
        id: c1Tracked ? "ans-tracked-c1" : "ans-legacy-c1",
        status: "done" as const,
        text: "North Harbor logged 500 sailings[^1] across 44 berths[^2].",
        figures: [],
        citations: [
          {
            marker: 1,
            passageId: "p-open-a",
            documentId: openA.id,
            documentName: openA.name,
            contentHash: openA.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: quoteA,
            check: "contradicted" as const,
            checkReason: null,
            judgedAt: "2026-11-01T00:00:00.000Z",
            verdict: c1Tracked ? trackedOpenVerdict : legacyContradictedVerdict,
            ...(c1Tracked && { verdictDocuments: [openA.id, extraOpen.id] }),
          },
          {
            marker: 2,
            passageId: "p-open-c",
            documentId: openC.id,
            documentName: openC.name,
            contentHash: openC.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: quoteC,
            check: "found" as const,
            checkReason: null,
            judgedAt: "2026-12-01T00:00:00.000Z",
            verdictDocuments: [openC.id, extraOpen.id],
          },
        ],
      });

      // Legacy deciding C1 (no verdictDocuments) beside rechecked C2 (with extra open read).
      const legacyAnswer = buildMixedAnswer(false);
      const legacyBlocks = withAnswerChecks(pageBlocks(legacyAnswer), legacyAnswer, null);
      // Tracked deciding C1 (has verdictDocuments containing only open docs) as positive control.
      const trackedAnswer = buildMixedAnswer(true);
      const trackedBlocks = withAnswerChecks(pageBlocks(trackedAnswer), trackedAnswer, null);

      const legacyMind = await core.createMind({
        title: "Mixed legacy deciding",
        folderId: openFolder.id,
      });
      const trackedMind = await core.createMind({
        title: "Mixed tracked deciding",
        folderId: openFolder.id,
      });
      const legacyClient = await connectToMind(core, legacyMind.id);
      const trackedClient = await connectToMind(core, trackedMind.id);
      try {
        writeMind(legacyClient, legacyBlocks);
        writeMind(trackedClient, trackedBlocks);
        await legacyClient.settled();
        await trackedClient.settled();

        // Wall Document B's folder, then export both Notes as CSV and PDF.
        await core.updateLibraryGroup(walledFolder.id, {
          name: walledFolder.name,
          description: walledFolder.description,
          keepInside: true,
        });

        const savedLegacy = await core.saveCheckRecord(legacyMind.id);
        if (savedLegacy.status !== "saved") throw new Error(`Not saved: ${savedLegacy.status}`);
        const legacyCsv = readFileSync(
          join(out, `${savedLegacy.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const legacyHtml = printed.at(-1)?.body ?? "";

        expect(legacyCsv).not.toContain(leakedFigure);
        expect(legacyHtml).not.toContain(leakedFigure);
        expect(legacyCsv).toContain(quoteA);
        expect(legacyHtml).toContain(quoteA);

        // Positive control: when deciding C1 itself recorded its read set (only open docs), its verdict stays.
        const savedTracked = await core.saveCheckRecord(trackedMind.id);
        if (savedTracked.status !== "saved") throw new Error(`Not saved: ${savedTracked.status}`);
        const trackedCsv = readFileSync(
          join(out, `${savedTracked.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const trackedHtml = printed.at(-1)?.body ?? "";

        expect(trackedCsv).toContain(trackedOpenVerdict);
        expect(trackedHtml).toContain(trackedOpenVerdict);
      } finally {
        legacyClient.doc.destroy();
        trackedClient.doc.destroy();
      }
    } finally {
      await core.close();
    }
  });
});
