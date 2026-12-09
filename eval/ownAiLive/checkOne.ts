/**
 * `check-one` shape for `npm run eval:live:profile` (#4265):
 *
 * Seeds a Library (two Folders: Note's Folder + outside Archive Folder) and a 30-sentence Note
 * containing cited sentences, uncited sentences, a wording-mismatch sentence, a sentence whose
 * support lives in the outside Archive Folder, an opinion sentence, and a 30th sentence left
 * unchecked. Runs the whole-Note check as the Check button does (`core.checkItem`), then runs all
 * four single-sentence card actions (`core.checkSentences`): Check now, Search all Documents,
 * Check anyway on the opinion, and re-check after Use the Document's wording.
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  type Document,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { writeOpinionSentences } from "../../src/shared/opinions";
import { CHECK_ONE_ARCHIVE_DOC, type FixtureDocument, type LiveProgramId } from "./fixtures";
import type { LiveCoreHost } from "./hostTypes";
import { inspectNoteSnapshot } from "./noteInspect";

const mindSchema = getSchema(noteExtensions());

const OPERATIONS_DOC: FixtureDocument = {
  filename: "Northwind-Operations-Log.md",
  content: [
    "# Northwind Logistics — Q3 2026 Operations Log",
    "",
    "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    "Cargo claims as a share of total freight value dropped to 0.18% in Q3 2026.",
    "Cross-border rail volume grew 9.3% year over year to 4,210 containers.",
    "Temperature excursions in cold-chain shipments remained below 0.05% for the quarter.",
    "Northwind renewed 27 enterprise logistics contracts covering $31.4 million in annual volume.",
    "Overtime labor hours across all three hubs declined 6.2% compared with Q2 2026.",
    "Automated sortation lanes in Seattle processed 42,000 parcels per day in Q3 2026.",
    "Port drayage costs in Singapore averaged $215 per container during Q3 2026.",
    "Northwind maintained 99.4% EDI tracking availability across partner carriers in Q3 2026.",
    "Quarterly capital expenditure totaled $6.8 million, mainly for refrigeration retrofits.",
    "Cash and short-term investments stood at $24.5 million at September 30, 2026.",
    "Accounts receivable days sales outstanding improved to 34 days in Q3 2026.",
    "Employee safety incident rate improved to 0.9 recordable incidents per 200,000 hours.",
    "Training completion across warehouse supervisors reached 97.5% in Q3 2026.",
    "Third-party brokerage revenue reached $7.3 million during Q3 2026.",
  ].join("\n"),
};

interface SeedSentence {
  text: string;
  citeQuery?: { docFilename: string; quote: string };
}

const WORDING_ORIGINAL =
  "Cold-chain freight accounted for $19.1 million of total quarterly revenue.";
const WORDING_FIXED = "Cold-chain freight accounted for $19.6 million of total quarterly revenue.";
const OUTSIDE_SENTENCE =
  "Northwind opened its Yokohama cold-storage depot on March 12, 2025 with 640 pallet bays.";
const OPINION_SENTENCE =
  "Northwind's Seattle team deserves special credit for how smoothly the quarter ran.";
const UNCHECKED_SENTENCE =
  "Fleet on-time delivery stood at 96.7% across all three hubs during Q3 2026.";

const SEED_SENTENCES: readonly SeedSentence[] = [
  // 1-10: Cited factual sentences (backed by Folder A Documents)
  {
    text: "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
    citeQuery: {
      docFilename: "Northwind-Q3-2026-Results.md",
      quote:
        "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
    },
  },
  {
    text: "Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
    citeQuery: {
      docFilename: "Northwind-Q3-2026-Results.md",
      quote: "Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
    },
  },
  {
    text: "Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff.",
    citeQuery: {
      docFilename: "Northwind-Facilities-Summary.md",
      quote:
        "Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff.",
    },
  },
  {
    text: "The Rotterdam hub completed its solar roof upgrade on August 14, 2026, cutting electricity use by 22%.",
    citeQuery: {
      docFilename: "Northwind-Facilities-Summary.md",
      quote:
        "The Rotterdam hub completed its solar roof upgrade on August 14, 2026, cutting electricity use by 22%.",
    },
  },
  {
    text: "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    },
  },
  {
    text: "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    },
  },
  {
    text: "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote:
        "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    },
  },
  {
    text: "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    },
  },
  {
    text: "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    },
  },
  {
    text: "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    },
  },
  // 11-26: Uncited factual sentences (backed by Folder A Documents)
  { text: "Cargo claims as a share of total freight value dropped to 0.18% in Q3 2026." },
  { text: "Cross-border rail volume grew 9.3% year over year to 4,210 containers." },
  { text: "Temperature excursions in cold-chain shipments remained below 0.05% for the quarter." },
  {
    text: "Northwind renewed 27 enterprise logistics contracts covering $31.4 million in annual volume.",
  },
  { text: "Overtime labor hours across all three hubs declined 6.2% compared with Q2 2026." },
  { text: "Automated sortation lanes in Seattle processed 42,000 parcels per day in Q3 2026." },
  { text: "Port drayage costs in Singapore averaged $215 per container during Q3 2026." },
  {
    text: "Northwind maintained 99.4% EDI tracking availability across partner carriers in Q3 2026.",
  },
  {
    text: "Quarterly capital expenditure totaled $6.8 million, mainly for refrigeration retrofits.",
  },
  { text: "Cash and short-term investments stood at $24.5 million at September 30, 2026." },
  { text: "Accounts receivable days sales outstanding improved to 34 days in Q3 2026." },
  { text: "Employee safety incident rate improved to 0.9 recordable incidents per 200,000 hours." },
  { text: "Training completion across warehouse supervisors reached 97.5% in Q3 2026." },
  { text: "Third-party brokerage revenue reached $7.3 million during Q3 2026." },
  { text: "Q3 2026 revenue reached $48.2 million with an 11.5% annual increase." },
  { text: "The Rotterdam solar roof upgrade reduced electricity consumption by 22%." },
  // 27: Wording mismatch (fixed in Step 5 via Use the Document's wording)
  { text: WORDING_ORIGINAL },
  // 28: Support lives in Folder B (Northwind-Archive-Annex.md), outside the Note's Folder A
  { text: OUTSIDE_SENTENCE },
  // 29: Opinion sentence (checked via Check anyway in Step 4)
  { text: OPINION_SENTENCE },
  // 30: Checked via Check now after being left unchecked in Step 2
  { text: UNCHECKED_SENTENCE },
];

const WORDING_INDEX = 26;
const OUTSIDE_INDEX = 27;
const OPINION_INDEX = 28;
const UNCHECKED_INDEX = 29;

export interface CheckOneStepReport {
  id: "whole-note" | "check-now" | "search-all" | "check-anyway" | "use-wording";
  label: string;
  sentence: string | null;
  wallSec: number;
  mark: string;
  markDetails: Record<string, unknown>;
  aiRequests: number;
  tokensIn: number | null;
  tokensOut: number | null;
  prompt: {
    systemPrompt: string | null;
    userPrompt: string | null;
    checkTaskSentences: { n: number; text: string }[] | null;
    checkTaskHowTail: string | null;
  } | null;
  errors: string[];
}

export interface CheckOneReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  noteSentenceCount: number;
  steps: CheckOneStepReport[];
}

interface RawWireEntry {
  tsMs?: number;
  kind?: string;
  args?: string[];
  text?: string;
  prompt?: string;
  promptText?: string;
  messageId?: string | null;
  numTurns?: number | null;
  usage?: Record<string, unknown> | null;
  modelUsage?: Record<string, unknown> | null;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readWireLines(filePath: string): Promise<RawWireEntry[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return [];
  }
  const out: RawWireEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as RawWireEntry);
    } catch {
      // ignore partial lines
    }
  }
  return out;
}

function isCheckRunSpawn(entry: RawWireEntry): boolean {
  if (entry.kind !== "proc.spawn" || !Array.isArray(entry.args)) return false;
  return !entry.args.includes("--version") && !entry.args.includes("auth");
}

function sumTokensFromWire(entries: readonly RawWireEntry[]): {
  aiRequests: number;
  tokensIn: number | null;
  tokensOut: number | null;
  systemPrompt: string | null;
  userPrompt: string | null;
} {
  const assistantIds = new Set<string>();
  let assistantAnon = 0;
  let resultTurns = 0;
  let codexTurns = 0;
  let acpPrompts = 0;
  let checkSpawns = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let hasTokens = false;
  let systemPrompt: string | null = null;
  let userPrompt: string | null = null;

  const addUsage = (usage: Record<string, unknown> | null | undefined) => {
    if (!usage) return;
    const input =
      (typeof usage.input_tokens === "number" ? usage.input_tokens : 0) +
      (typeof usage.cache_creation_input_tokens === "number"
        ? usage.cache_creation_input_tokens
        : 0) +
      (typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0);
    const output = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
    if (typeof usage.input_tokens === "number" || typeof usage.output_tokens === "number") {
      tokensIn += input;
      tokensOut += output;
      hasTokens = true;
    }
  };

  let sawResultUsage = false;
  for (const entry of entries) {
    if (isCheckRunSpawn(entry)) checkSpawns += 1;
    if (entry.kind === "proc.systemPrompt" && typeof entry.text === "string" && !systemPrompt) {
      systemPrompt = entry.text;
    }
    if (entry.kind === "claude.user" && typeof entry.prompt === "string" && !userPrompt) {
      userPrompt = entry.prompt;
    }
    if (
      entry.kind === "request:session/prompt" &&
      typeof entry.promptText === "string" &&
      !userPrompt
    ) {
      userPrompt = entry.promptText;
    }
    if (entry.kind === "request:session/prompt") acpPrompts += 1;
    if (entry.kind === "claude.assistant") {
      if (typeof entry.messageId === "string" && entry.messageId) {
        assistantIds.add(entry.messageId);
      } else {
        assistantAnon += 1;
      }
    }
    if (entry.kind === "claude.result") {
      if (typeof entry.numTurns === "number") resultTurns += entry.numTurns;
      if (entry.usage) {
        sawResultUsage = true;
        addUsage(entry.usage);
      }
    }
    if (entry.kind === "codex.turn") {
      codexTurns += 1;
      addUsage(entry.usage);
    }
  }
  if (!sawResultUsage) {
    for (const entry of entries) {
      if (entry.kind === "claude.assistant" && entry.usage) addUsage(entry.usage);
    }
  }

  const aiRequests =
    resultTurns > 0
      ? resultTurns
      : assistantIds.size + assistantAnon > 0
        ? assistantIds.size + assistantAnon
        : codexTurns > 0
          ? codexTurns
          : acpPrompts > 0
            ? acpPrompts
            : checkSpawns;

  return {
    aiRequests,
    tokensIn: hasTokens ? tokensIn : null,
    tokensOut: hasTokens ? tokensOut : null,
    systemPrompt,
    userPrompt,
  };
}

async function collectJsonlFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectJsonlFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

async function readLatestCheckTracePrompt(
  runDataDir: string,
  sinceIso: string,
): Promise<{
  sentences: { n: number; text: string }[] | null;
  howTail: string | null;
  modelRequests: number;
}> {
  const root = join(runDataDir, "request-traces");
  let sentences: { n: number; text: string }[] | null = null;
  let howTail: string | null = null;
  let modelRequests = 0;
  const files = await collectJsonlFiles(root);
  for (const file of files) {
    const raw = await readFile(file, "utf8").catch(() => "");
    let matchedStart = false;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as {
          at?: string;
          event?: string;
          data?: Record<string, unknown>;
        };
        if (ev.event === "start") {
          matchedStart = typeof ev.at === "string" && ev.at >= sinceIso;
        }
        if (!matchedStart) continue;
        if (ev.event === "end" && typeof ev.data?.modelRequests === "number") {
          modelRequests += ev.data.modelRequests;
        }
        if (ev.event === "tool.end" && ev.data?.name === "check_mind_yourself") {
          const rawResult = ev.data.result as
            | {
                structuredContent?: Record<string, unknown>;
                content?: { type?: string; text?: string }[];
              }
            | undefined;
          let parsed: Record<string, unknown> | undefined = rawResult?.structuredContent;
          if (!parsed && Array.isArray(rawResult?.content)) {
            const firstText = rawResult.content.find((c) => typeof c.text === "string")?.text;
            if (firstText) {
              try {
                parsed = JSON.parse(firstText) as Record<string, unknown>;
              } catch {
                // ignore
              }
            }
          }
          if (Array.isArray(parsed?.sentences)) {
            sentences = parsed.sentences
              .filter(
                (s): s is { n: number; text: string } =>
                  Boolean(s) &&
                  typeof s === "object" &&
                  typeof (s as { n?: unknown }).n === "number" &&
                  typeof (s as { text?: unknown }).text === "string",
              )
              .map(({ n, text }) => ({ n, text }));
          }
          if (typeof parsed?.how === "string") {
            const lines = parsed.how.split("\n").filter((l) => l.trim().length > 0);
            howTail = lines.slice(-3).join("\n");
          }
        }
      } catch {
        // ignore malformed trace line
      }
    }
  }
  return { sentences, howTail, modelRequests };
}

function readSentenceMark(
  snapshot: MindContentSnapshot,
  sentenceText: string,
  documents: readonly Document[],
  folderId: string | null,
): { summary: string; details: Record<string, unknown> } {
  const doc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, bytes);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const versions = new Map(documents.map((d) => [d.id, d.contentHash]));
    const span = claimSpans(root, null).find((each) => each.sentence.text === sentenceText);
    if (!span) return { summary: "unmarked", details: { state: "unmarked" } };
    const shown = claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    });
    const unsupportedWord = span.check.unsupported?.word ?? null;
    const label = unsupportedWord ? `${shown.state} (${unsupportedWord})` : shown.state;
    const widened = span.check.scope.widened;
    const evidenceDoc = span.check.evidence?.documentName ?? null;
    const summary = [
      label,
      widened ? "widened" : null,
      evidenceDoc ? `source: ${evidenceDoc}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      summary,
      details: {
        id: span.check.id,
        state: shown.state,
        unsupportedWord,
        widened,
        evidenceDoc,
        says: span.check.says,
        reason: span.check.reason,
      },
    };
  } finally {
    doc.destroy();
  }
}

function buildUpdate(snapshot: MindContentSnapshot, mutate: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, bytes);
    const before = Y.encodeStateVector(doc);
    doc.transact(() => mutate(doc));
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

function setTooManyMark(doc: Y.Doc, blockId: string, sentenceText: string): void {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.getAttribute("id") !== blockId) continue;
    const mark: ClaimCheckAttributes = {
      id: `past-cap-${randomUUID().slice(0, 8)}`,
      request: "seed-cap",
      action: "check-against-documents",
      state: "not-checked",
      reason: "too-many",
      detail: null,
      providerId: null,
      modelId: null,
      text: sentenceText,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: new Date().toISOString(),
      outside: true,
    };
    const first = child.get(0);
    if (first instanceof Y.XmlText) {
      first.format(0, first.length, { [CLAIM_CHECK_MARK]: mark });
    }
    return;
  }
}

function replaceBlockText(doc: Y.Doc, blockId: string, nextText: string): void {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.getAttribute("id") !== blockId) continue;
    const first = child.get(0);
    if (first instanceof Y.XmlText) {
      const attrs = first.toDelta()[0]?.attributes as Record<string, unknown> | undefined;
      first.delete(0, first.length);
      first.insert(0, nextText, attrs);
    }
    return;
  }
}

function ensureOpinionRecorded(doc: Y.Doc, blockId: string, text: string): string {
  const opinionId = `opinion-${randomUUID().slice(0, 8)}`;
  const part: ClaimCheckPart = {
    span: { start: 0, end: text.length },
    kind: "opinion",
    verdict: null,
    evidence: [],
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    versions: [],
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
  };
  writeOpinionSentences(doc, [
    {
      id: opinionId,
      blockId,
      text,
      occurrence: 0,
      parts: [part],
    },
  ]);
  return opinionId;
}

async function waitForDocumentsReady(
  host: LiveCoreHost,
  expectedCount: number,
): Promise<Document[]> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    if (docs.length >= expectedCount && docs.every((d) => d.status === "ready")) return docs;
    await delay(100);
  }
  throw new Error("Timed out waiting for seeded check-one Documents to finish indexing.");
}

export async function runCheckOne(options: {
  host: LiveCoreHost;
  programId: LiveProgramId;
  programTitle: string;
  sealedCheck: boolean;
  hostKind: "source" | "app";
  dryRun: boolean;
  docsDir: string;
  docPaths: readonly string[];
  runDataDir: string;
  wireOut: string;
  timeoutMs: number;
}): Promise<CheckOneReport> {
  const startedAt = new Date().toISOString();
  const { host, docsDir, wireOut, runDataDir, timeoutMs } = options;

  const opsPath = join(docsDir, OPERATIONS_DOC.filename);
  const archivePath = join(docsDir, CHECK_ONE_ARCHIVE_DOC.filename);
  await Promise.all([
    writeFile(opsPath, OPERATIONS_DOC.content, "utf8"),
    writeFile(archivePath, CHECK_ONE_ARCHIVE_DOC.content, "utf8"),
  ]);

  const folderA = await host.createFolder("Northwind");
  const folderB = await host.createFolder("Archive");
  const inFolderPaths = [...options.docPaths, opsPath];
  const inFolderIds = await host.addDocuments(inFolderPaths);
  const archiveIds = await host.addDocuments([archivePath]);
  for (const id of inFolderIds) await host.assignDocumentGroup(id, folderA);
  for (const id of archiveIds) await host.assignDocumentGroup(id, folderB);
  const docs = await waitForDocumentsReady(host, inFolderIds.length + archiveIds.length);

  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);

  const mindId = await host.createMind("Northwind Q3 Review", folderA);
  const initialSnap = await host.readMindSnapshot(mindId);

  // Resolve real Passage citations for the 10 cited sentences.
  const docByFilename = new Map<string, Document>();
  for (const d of docs) {
    for (const name of [
      "Northwind-Q3-2026-Results.md",
      "Northwind-Facilities-Summary.md",
      OPERATIONS_DOC.filename,
      CHECK_ONE_ARCHIVE_DOC.filename,
    ]) {
      const stem = name.replace(/\.md$/, "");
      if (d.name === name || d.name === stem) docByFilename.set(name, d);
    }
  }

  const blockIds: string[] = [];
  const blockNodes: JSONContent[] = [];
  for (const seed of SEED_SENTENCES) {
    const id = randomUUID();
    blockIds.push(id);
    const content: JSONContent[] = [{ type: "text", text: seed.text }];
    if (seed.citeQuery) {
      const targetDoc = docByFilename.get(seed.citeQuery.docFilename);
      if (targetDoc) {
        const hits = await host.searchPassages(seed.citeQuery.quote, {
          scope: { folderIds: [], tagIds: [], documentIds: [targetDoc.id] },
          limit: 3,
        });
        const hit = hits[0];
        if (hit) {
          content.push({
            type: "citation",
            attrs: {
              passageId: hit.passageId,
              documentId: targetDoc.id,
              documentName: targetDoc.name,
              contentHash: targetDoc.contentHash,
              quote: seed.citeQuery.quote,
              pageFrom: hit.pageFrom ?? 1,
              pageTo: hit.pageTo ?? 1,
              location: null,
              check: "found",
              checkReason: null,
            },
          });
        }
      }
    }
    blockNodes.push({ type: "paragraph", attrs: { id }, content });
  }

  const seedDoc = new Y.Doc();
  try {
    if (initialSnap) {
      const bytes =
        initialSnap.state instanceof Uint8Array
          ? initialSnap.state
          : Uint8Array.from(initialSnap.state);
      Y.applyUpdate(seedDoc, bytes);
    }
    const before = Y.encodeStateVector(seedDoc);
    const pmDoc = mindSchema.nodeFromJSON({ type: "doc", content: blockNodes });
    seedDoc.transact(() => {
      updateYFragment(seedDoc, seedDoc.getXmlFragment(MIND_CONTENT_FIELD), pmDoc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    });
    const update = initialSnap
      ? Y.encodeStateAsUpdate(seedDoc, before)
      : Y.encodeStateAsUpdate(seedDoc);
    await host.applyMindUpdate(mindId, update);
  } finally {
    seedDoc.destroy();
  }

  const steps: CheckOneStepReport[] = [];

  // Step 1: Whole-Note check (sealed Check button for sealedCheck programs; Note conversation check for ACP programs)
  {
    const wireStart = (await readWireLines(wireOut)).length;
    const sinceIso = new Date().toISOString();
    const t0 = Date.now();
    const errors: string[] = [];
    if (options.sealedCheck) {
      let endResolve!: (end: OwnAiCheckEnd) => void;
      const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
        endResolve = resolve;
      });
      const unsub = await host.onOwnCheck((end) => {
        if (end.mindId === mindId) endResolve(end);
      });
      try {
        const start = await host.checkItem({ item: { kind: "note", mindId } });
        if (start.kind !== "own-ai" || start.start.kind !== "started") {
          errors.push(`Whole-Note checkItem did not start own-AI run: ${JSON.stringify(start)}`);
        } else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const end = await Promise.race([
            endPromise,
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), timeoutMs);
            }),
          ]).finally(() => {
            if (timer !== undefined) clearTimeout(timer);
          });
          if (!end)
            errors.push(`Whole-Note check timed out after ${Math.round(timeoutMs / 1000)}s`);
          else if (end.outcome !== "landed") {
            errors.push(
              `Whole-Note check ended with outcome=${end.outcome} problem=${end.problem}`,
            );
          }
        }
      } finally {
        unsub();
      }
    } else {
      const agents = await host.listNoteAgents(mindId);
      const pairing = agents.find((a) => a.client === options.programId) ?? agents[0];
      if (!pairing) {
        errors.push(`No hosted Note agent found for ${options.programId}`);
      } else {
        let convId: string | null = null;
        let doneResolve!: (problem: string | null) => void;
        const donePromise = new Promise<string | null>((resolve) => {
          doneResolve = resolve;
        });
        const answered = new Set<string>();
        const unsub = await host.onNoteTurn((ev) => {
          if (convId && ev.conversationId !== convId) return;
          if (ev.state === "working") {
            for (const q of ev.questions) {
              if (!answered.has(q.id)) {
                answered.add(q.id);
                void host.answerInNote(ev.conversationId, q.id, "once").catch(() => {});
              }
            }
          }
          if (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped") {
            doneResolve(ev.state === "landed" ? null : ev.state);
          }
        });
        try {
          const started = await host.askInNote({
            mindId,
            pairingId: pairing.id,
            words:
              "Check every claim in this Note against the shared Documents using check_mind_yourself and report_check, then report the verdict counts.",
          });
          if (started.kind !== "started") {
            errors.push(`Whole-Note askInNote did not start: ${JSON.stringify(started)}`);
          } else {
            convId = started.conversationId;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const status = await Promise.race([
              donePromise,
              new Promise<string>((resolve) => {
                timer = setTimeout(() => resolve("timeout"), timeoutMs);
              }),
            ]).finally(() => {
              if (timer !== undefined) clearTimeout(timer);
            });
            if (status !== null) errors.push(`Whole-Note ACP conversation check ended: ${status}`);
          }
        } finally {
          unsub();
        }
      }
    }
    const wallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    await delay(100);
    const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
    const stats = sumTokensFromWire(wireSlice);
    const trace = await readLatestCheckTracePrompt(runDataDir, sinceIso);
    const snap = await host.readMindSnapshot(mindId);
    const inspected = snap ? inspectNoteSnapshot(snap, docs, folderA) : null;
    const counts = inspected?.checkCounts;
    steps.push({
      id: "whole-note",
      label: "Whole-Note check (30 sentences, Check button)",
      sentence: null,
      wallSec,
      mark: counts
        ? `${counts.supported} supported, ${counts.contradicted} contradicted, ${counts.notFound + counts.unsupported} unsupported/not-found, ${counts.notChecked} not-checked (of ${counts.total})`
        : "unknown",
      markDetails: counts ? { ...counts } : {},
      aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
      tokensIn: stats.tokensIn,
      tokensOut: stats.tokensOut,
      prompt: null,
      errors,
    });
  }

  // Helper to run one single-sentence check step
  const runSingleStep = async (config: {
    id: Exclude<CheckOneStepReport["id"], "whole-note">;
    label: string;
    blockIndex: number;
    sentenceText: string;
    allDocuments?: boolean;
    part?: { id: string; span: { start: number; end: number } };
  }) => {
    const blockId = blockIds[config.blockIndex];
    if (!blockId) throw new Error(`Missing blockId for index ${config.blockIndex}`);
    const wireStart = (await readWireLines(wireOut)).length;
    const sinceIso = new Date().toISOString();
    const t0 = Date.now();
    const errors: string[] = [];
    const result = await host.checkSentences({
      requestId: randomUUID(),
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: config.sentenceText.length },
      action: "check-against-documents",
      ...(config.allDocuments && { allDocuments: true }),
      ...(config.part && { part: config.part }),
    });
    const wallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    if (result.kind !== "checked" || result.checked < 1) {
      errors.push(`checkSentences returned ${JSON.stringify(result)}`);
    }
    await delay(100);
    const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
    const stats = sumTokensFromWire(wireSlice);
    const trace = await readLatestCheckTracePrompt(runDataDir, sinceIso);
    const snap = await host.readMindSnapshot(mindId);
    const landed = snap
      ? readSentenceMark(snap, config.sentenceText, docs, folderA)
      : { summary: "missing", details: {} };
    const preloadedMatch = stats.userPrompt?.match(
      /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
    );
    let checkTaskSentences = trace.sentences;
    let checkTaskHowTail = trace.howTail;
    if (!checkTaskSentences && preloadedMatch?.[1]) {
      try {
        const parsed = JSON.parse(preloadedMatch[1]) as {
          sentences?: { n: number; text: string }[];
          how?: string;
        };
        if (Array.isArray(parsed.sentences)) {
          checkTaskSentences = parsed.sentences.map(({ n, text }) => ({ n, text }));
        }
        if (typeof parsed.how === "string") {
          const lines = parsed.how.split("\n").filter((l) => l.trim().length > 0);
          checkTaskHowTail = lines.slice(-3).join("\n");
        }
      } catch {
        // ignore
      }
    }
    steps.push({
      id: config.id,
      label: config.label,
      sentence: config.sentenceText,
      wallSec,
      mark: landed.summary,
      markDetails: landed.details,
      aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
      tokensIn: stats.tokensIn,
      tokensOut: stats.tokensOut,
      prompt: {
        systemPrompt: stats.systemPrompt,
        userPrompt: stats.userPrompt,
        checkTaskSentences,
        checkTaskHowTail,
      },
      errors,
    });
  };

  // Step 2: Check on a sentence left unchecked (Check now)
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[UNCHECKED_INDEX];
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => setTooManyMark(doc, blockId, UNCHECKED_SENTENCE)),
      );
    }
    await runSingleStep({
      id: "check-now",
      label: "Check on one unchecked sentence (Check now)",
      blockIndex: UNCHECKED_INDEX,
      sentenceText: UNCHECKED_SENTENCE,
    });
  }

  // Step 3: Search all Documents (widened beyond Folder A into Folder B Archive)
  await runSingleStep({
    id: "search-all",
    label: "Search all Documents (outside-Folder support)",
    blockIndex: OUTSIDE_INDEX,
    sentenceText: OUTSIDE_SENTENCE,
    allDocuments: true,
  });

  // Step 4: Check anyway on the opinion
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[OPINION_INDEX];
    let opinionId = `opinion-${randomUUID().slice(0, 8)}`;
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => {
          opinionId = ensureOpinionRecorded(doc, blockId, OPINION_SENTENCE);
        }),
      );
    }
    await runSingleStep({
      id: "check-anyway",
      label: "Check anyway on an opinion",
      blockIndex: OPINION_INDEX,
      sentenceText: OPINION_SENTENCE,
      part: { id: opinionId, span: { start: 0, end: OPINION_SENTENCE.length } },
    });
  }

  // Step 5: Re-check after Use the Document's wording
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[WORDING_INDEX];
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => replaceBlockText(doc, blockId, WORDING_FIXED)),
      );
    }
    await runSingleStep({
      id: "use-wording",
      label: "Re-check after Use the Document's wording",
      blockIndex: WORDING_INDEX,
      sentenceText: WORDING_FIXED,
    });
  }

  return {
    program: options.programId,
    title: options.programTitle,
    host: options.hostKind,
    dryRun: options.dryRun,
    startedAt,
    finishedAt: new Date().toISOString(),
    noteSentenceCount: SEED_SENTENCES.length,
    steps,
  };
}

export function renderCheckOneMarkdown(report: CheckOneReport): string {
  const lines: string[] = [
    `# One-sentence Check Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}`,
    `- Note size: ${report.noteSentenceCount} sentences (10 cited + 16 uncited + wording-mismatch + outside-Folder + opinion + unchecked)`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Step summary",
    "",
    "| Step | Seconds | Mark | AI requests | Tokens in | Tokens out | Errors |",
    "| --- | ---: | --- | ---: | ---: | ---: | --- |",
  ];
  for (const step of report.steps) {
    lines.push(
      `| ${step.label} | ${step.wallSec.toFixed(2)}s | ${step.mark.replaceAll("|", "\\|")} | ${step.aiRequests} | ${step.tokensIn ?? "n/a"} | ${step.tokensOut ?? "n/a"} | ${step.errors.length === 0 ? "none" : step.errors.join("; ").replaceAll("|", "\\|")} |`,
    );
  }
  lines.push("", "## One-sentence prompts sent", "");
  for (const step of report.steps) {
    if (!step.prompt) continue;
    lines.push(`### ${step.label}`, "");
    if (step.sentence) lines.push(`- Target sentence: \`${step.sentence}\``);
    if (step.prompt.userPrompt) {
      lines.push(`- User prompt sent to program: \`${step.prompt.userPrompt}\``);
    }
    if (step.prompt.systemPrompt) {
      lines.push("", "System prompt:", "```text", step.prompt.systemPrompt, "```");
    }
    if (step.prompt.checkTaskSentences) {
      lines.push(
        "",
        `\`check_mind_yourself\` returned ${step.prompt.checkTaskSentences.length} sentence(s):`,
        "```json",
        JSON.stringify(step.prompt.checkTaskSentences, null, 2),
        "```",
      );
    }
    if (step.prompt.checkTaskHowTail) {
      lines.push("", "`how` tail:", "```text", step.prompt.checkTaskHowTail, "```");
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}
