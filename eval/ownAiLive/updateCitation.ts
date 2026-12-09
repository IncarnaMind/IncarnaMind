/**
 * `update-citation` shape for `npm run eval:live:profile` (#4285):
 *
 * Seeds a linked folder containing a Document (v1) and a Note citing three sentences from it:
 *   1. a changed number (sixty (60) days -> forty-five (45) days)
 *   2. a changed date (October 15, 2026 -> November 30, 2026)
 *   3. a clause removed from the new version (5% early-termination fee removed)
 * Rewrites the file to v2, waits for re-indexing, then runs Update the sentence on each stale
 * Citation through `askInNote` with `fixAsk: true` (the exact path CitationView uses). Reports
 * sentence before/after, Citation version & state, seconds and requests, and FAILS if any
 * Citation settles without the sentence changing.
 */
import { randomUUID } from "node:crypto";
import { mkdir, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
  type CitationAttributes,
  type Document,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { newVersionCitation } from "../../src/shared/citations";
import { updateCitationRequestWords } from "../../src/shared/fixRequest";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { buildAcceptProposalsUpdate } from "./noteInspect";

const mindSchema = getSchema(noteExtensions());

export type UpdateCitationKind = "changed-number" | "changed-date" | "removed-clause";
export type CitationStateLabel =
  | "needs-recheck"
  | "settled-new-version"
  | "removed"
  | "stale-old-version"
  | "other";

const DOC_FILENAME = "Supply-Agreement-Amendment.md";

const CLAUSE_NUMBER_V1 = "For the Supplier, the notice period is sixty (60) days.";
const CLAUSE_NUMBER_V2 = "For the Supplier, the notice period is forty-five (45) days.";

const CLAUSE_DATE_V1 = "Initial delivery is scheduled for October 15, 2026 at the Rotterdam depot.";
const CLAUSE_DATE_V2 =
  "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot.";

const CLAUSE_REMOVED_V1 =
  "The Supplier pays a 5% early-termination fee if it cancels before completion.";

const CONTROL_CLAUSE = "This agreement is governed by the laws of England and Wales.";

const DOC_V1 = [
  "# Supply Agreement Amendment",
  "",
  "## Notice",
  "",
  CLAUSE_NUMBER_V1,
  "",
  "## Delivery",
  "",
  CLAUSE_DATE_V1,
  "",
  "## Early Termination",
  "",
  CLAUSE_REMOVED_V1,
  "",
  "## Governing Law",
  "",
  CONTROL_CLAUSE,
  "",
].join("\n");

const DOC_V2 = [
  "# Supply Agreement Amendment",
  "",
  "## Notice",
  "",
  CLAUSE_NUMBER_V2,
  "",
  "## Delivery",
  "",
  CLAUSE_DATE_V2,
  "",
  "## Governing Law",
  "",
  CONTROL_CLAUSE,
  "",
].join("\n");

interface CaseSpec {
  id: UpdateCitationKind;
  label: string;
  paragraphIndex: number;
  v1Sentence: string;
  expectedV2Substring?: string;
}

const CASES: readonly CaseSpec[] = [
  {
    id: "changed-number",
    label: "Changed number",
    paragraphIndex: 0,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedV2Substring: "45",
  },
  {
    id: "changed-date",
    label: "Changed date",
    paragraphIndex: 1,
    v1Sentence: CLAUSE_DATE_V1,
    expectedV2Substring: "November 30, 2026",
  },
  {
    id: "removed-clause",
    label: "Removed clause",
    paragraphIndex: 2,
    v1Sentence: CLAUSE_REMOVED_V1,
  },
];

export interface UpdateCitationCaseResult {
  id: UpdateCitationKind;
  label: string;
  sentenceBefore: string;
  sentenceAfter: string;
  citationVersionBefore: string | null;
  citationVersionAfter: string | null;
  citationStateBefore: CitationStateLabel;
  citationStateAfter: CitationStateLabel;
  turnState: string;
  seconds: number;
  requests: number;
  toolCalls: number;
  errors: string[];
}

export interface UpdateCitationReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  model?: string;
  v1Hash: string;
  v2Hash: string;
  startedAt: string;
  finishedAt: string;
  totalSeconds: number;
  totalRequests: number;
  cases: UpdateCitationCaseResult[];
}

const normalizeSentence = (text: string) => text.replace(/\s+/g, " ").trim();

export function classifyCitationState(
  contentHash: string | null,
  v1Hash: string,
  v2Hash: string,
): CitationStateLabel {
  if (contentHash === null) return "removed";
  if (contentHash === v2Hash) return "settled-new-version";
  if (contentHash === v1Hash) return "stale-old-version";
  return "other";
}

/**
 * Pure verdict check for one Update-the-sentence case (#4285).
 * Always fails if the Citation settled (new version or removed) without the sentence changing.
 */
export function evaluateUpdateCitationOutcome(input: {
  id: UpdateCitationKind;
  sentenceBefore: string;
  sentenceAfter: string;
  citationStateAfter: CitationStateLabel;
  turnState: string;
}): string[] {
  const errors: string[] = [];
  const sentenceChanged =
    normalizeSentence(input.sentenceAfter) !== normalizeSentence(input.sentenceBefore);
  const citationSettled =
    input.citationStateAfter === "settled-new-version" || input.citationStateAfter === "removed";
  if (citationSettled && !sentenceChanged) {
    errors.push(`Citation settled (${input.citationStateAfter}) without the sentence changing.`);
  }
  if (input.turnState !== "landed") {
    errors.push(`Turn ended in state "${input.turnState}" instead of "landed".`);
  }
  if (!sentenceChanged) {
    errors.push("Sentence did not change after Update the sentence.");
  }
  if (input.id !== "removed-clause" && input.citationStateAfter !== "settled-new-version") {
    errors.push(
      `Expected Citation to move to v2 ("settled-new-version"), got "${input.citationStateAfter}".`,
    );
  }
  if (input.id === "removed-clause" && input.citationStateAfter === "stale-old-version") {
    errors.push("Removed clause still carries the stale v1 Citation.");
  }
  return errors;
}

interface ParagraphInspection {
  id: string | null;
  text: string;
  citations: Array<{
    documentId: string | null;
    contentHash: string | null;
    pageFrom: number | null;
    pageTo: number | null;
    location: CitationAttributes["location"];
    quote: string;
    check: string | null;
  }>;
}

function inspectParagraphs(snapshot: MindContentSnapshot): ParagraphInspection[] {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const out: ParagraphInspection[] = [];
    root.forEach((node) => {
      if (node.type.name !== "paragraph") return;
      const citations: ParagraphInspection["citations"] = [];
      node.descendants((child) => {
        if (child.type.name === "citation") {
          const attrs = child.attrs as Partial<CitationAttributes>;
          citations.push({
            documentId: attrs.documentId ?? null,
            contentHash: attrs.contentHash ?? null,
            pageFrom: attrs.pageFrom ?? null,
            pageTo: attrs.pageTo ?? null,
            location: attrs.location ?? null,
            quote: attrs.quote ?? "",
            check: attrs.check ?? null,
          });
        }
      });
      const text = node.textBetween(0, node.content.size, " ", " ").replace(/\s+/g, " ").trim();
      out.push({
        id: typeof node.attrs.id === "string" ? node.attrs.id : null,
        text,
        citations,
      });
    });
    return out;
  } finally {
    doc.destroy();
  }
}

function buildCitedSeedUpdate(
  paragraphs: ReadonlyArray<{
    id: string;
    text: string;
    citation?: {
      documentId: string;
      documentName: string;
      passageId: string;
      contentHash: string;
      pageFrom: number | null;
      pageTo: number | null;
      location: CitationAttributes["location"];
      quote: string;
    };
  }>,
  baseSnapshot: MindContentSnapshot | null,
): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (baseSnapshot) {
      const state =
        baseSnapshot.state instanceof Uint8Array
          ? baseSnapshot.state
          : Uint8Array.from(baseSnapshot.state);
      Y.applyUpdate(doc, state);
    }
    const before = Y.encodeStateVector(doc);
    const content: JSONContent[] = paragraphs.map((p) => {
      const inline: JSONContent[] = [{ type: "text", text: p.text }];
      if (p.citation) {
        inline.push({
          type: "citation",
          attrs: {
            documentId: p.citation.documentId,
            documentName: p.citation.documentName,
            passageId: p.citation.passageId,
            contentHash: p.citation.contentHash,
            pageFrom: p.citation.pageFrom,
            pageTo: p.citation.pageTo,
            location: p.citation.location,
            quote: p.citation.quote,
            check: "found",
          },
        });
      }
      return {
        type: "paragraph",
        attrs: { id: p.id },
        content: inline,
      };
    });
    const pmDoc = mindSchema.nodeFromJSON({ type: "doc", content });
    doc.transact(() => {
      updateYFragment(doc, doc.getXmlFragment(MIND_CONTENT_FIELD), pmDoc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    });
    return baseSnapshot ? Y.encodeStateAsUpdate(doc, before) : Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDocVersion(
  host: LiveCoreHost,
  filePath: string,
  previousHash: string | null,
  timeoutMs: number,
): Promise<Document> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const doc = (await host.listDocuments()).find((each) => each.path === filePath);
    if (doc?.status === "ready" && doc.contentHash && doc.contentHash !== previousHash) {
      const read = await host.readDocumentText(doc.id);
      if (read.contentHash === doc.contentHash) return doc;
    }
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for ${filePath} to index${previousHash ? " new version" : ""}.`,
  );
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

export interface RunUpdateCitationOptions {
  host: LiveCoreHost;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  dryRun: boolean;
  workspaceDir: string;
  customAcpCommand?: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}

export async function runUpdateCitation(
  options: RunUpdateCitationOptions,
): Promise<UpdateCitationReport> {
  const { host, programId, programTitle, hostKind, dryRun, workspaceDir, timeoutMs } = options;
  const startedAt = new Date().toISOString();
  const startWall = performance.now();

  const rawLinkedDir = join(workspaceDir, "update-citation-docs");
  await mkdir(rawLinkedDir, { recursive: true });
  const linkedDir = await realpath(rawLinkedDir);
  const docPath = join(linkedDir, DOC_FILENAME);
  await writeFile(docPath, DOC_V1, "utf8");

  await host.setAgentsEnabled(true);
  if (programId === "custom-acp" && options.customAcpCommand) {
    await host.setCustomAcpCommand(options.customAcpCommand);
  }
  await host.setOwnAiProgram(programId as AgentClientId, true);

  const linked = await host.addLinkedFolder(linkedDir);
  const v1Doc = await waitForDocVersion(host, docPath, null, 30_000);
  const v1Hash = v1Doc.contentHash ?? "";
  if (!v1Hash) throw new Error("v1 Document has no contentHash.");

  const folderId = linked.bound?.folder.id ?? (await host.createFolder("Supply Agreement"));
  const mindId = await host.createMind("Supply Agreement Summary", folderId);
  if (options.mode) {
    await applyVerifiedNoteMode(host, mindId, programId, options.mode, toNoteMode(options.mode));
  }

  // Locate passageIds for the three v1 clauses so the seeded Citations are real, verified v1 Citations.
  const docTitle = v1Doc.title ?? DOC_FILENAME;
  const paraIds: string[] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const seedParagraphs: Array<{
    id: string;
    text: string;
    citation?: {
      documentId: string;
      documentName: string;
      passageId: string;
      contentHash: string;
      pageFrom: number | null;
      pageTo: number | null;
      location: CitationAttributes["location"];
      quote: string;
    };
  }> = [];

  for (const spec of CASES) {
    const found = await host.searchPassages(spec.v1Sentence, {
      documentIds: [v1Doc.id],
      limit: 5,
    });
    const passage = found.find((p) => p.text.includes(spec.v1Sentence)) ?? found[0];
    if (!passage) throw new Error(`Could not find v1 passage for ${spec.id}.`);
    // Narrow to the exact Unit/Location as IncarnaMind's own Citation minting does.
    const verified = await host.recheckCitation({
      documentId: v1Doc.id,
      pageFrom: null,
      pageTo: null,
      quote: spec.v1Sentence,
      contentHash: v1Hash,
      mindId,
    });
    const exact = "keptInside" in verified ? null : verified;
    const paraId = paraIds[spec.paragraphIndex] ?? randomUUID();
    seedParagraphs.push({
      id: paraId,
      text: spec.v1Sentence,
      citation: {
        documentId: v1Doc.id,
        documentName: docTitle,
        passageId: exact?.passageId ?? passage.passageId,
        contentHash: v1Hash,
        pageFrom: exact ? (exact.pageFrom ?? null) : null,
        pageTo: exact ? (exact.pageTo ?? null) : null,
        location: exact ? (exact.location ?? null) : null,
        quote: spec.v1Sentence,
      },
    });
  }
  seedParagraphs.push({ id: paraIds[3] ?? randomUUID(), text: CONTROL_CLAUSE });

  const initialSnap = await host.readMindSnapshot(mindId);
  await host.applyMindUpdate(mindId, buildCitedSeedUpdate(seedParagraphs, initialSnap));

  // Rewrite the linked Document to v2 and wait for core to re-index its new version.
  await writeFile(docPath, DOC_V2, "utf8");
  const bumped = new Date(Date.now() + 2000);
  await utimes(docPath, bumped, bumped);
  const v2Doc = await waitForDocVersion(host, docPath, v1Hash, 30_000);
  const v2Hash = v2Doc.contentHash ?? "";
  if (!v2Hash || v2Hash === v1Hash) throw new Error("v2 Document did not get a new contentHash.");

  const results: UpdateCitationCaseResult[] = [];
  let conversationId: string | undefined;

  for (const spec of CASES) {
    const caseStart = performance.now();
    const beforeSnap = await host.readMindSnapshot(mindId);
    if (!beforeSnap) throw new Error("Note snapshot unavailable before Update the sentence.");
    const beforeParas = inspectParagraphs(beforeSnap);
    const paraBefore =
      beforeParas.find((p) => p.id === paraIds[spec.paragraphIndex]) ??
      beforeParas[spec.paragraphIndex];
    if (!paraBefore) throw new Error(`Missing seeded paragraph for ${spec.id}.`);
    const citeBefore = paraBefore.citations[0];
    const versionBefore = citeBefore?.contentHash ?? null;
    const stateBefore: CitationStateLabel =
      versionBefore === v1Hash
        ? "needs-recheck"
        : classifyCitationState(versionBefore, v1Hash, v2Hash);

    const recheck = await host.recheckCitation({
      documentId: v1Doc.id,
      pageFrom: citeBefore?.pageFrom ?? null,
      pageTo: citeBefore?.pageTo ?? null,
      ...(citeBefore?.location ? { location: citeBefore.location } : {}),
      quote: citeBefore?.quote ?? spec.v1Sentence,
      contentHash: versionBefore,
      mindId,
    });
    const newVersion = newVersionCitation(
      {
        documentId: v1Doc.id,
        pageFrom: citeBefore?.pageFrom ?? null,
        pageTo: citeBefore?.pageTo ?? null,
        location: citeBefore?.location ?? null,
        quote: citeBefore?.quote ?? spec.v1Sentence,
      },
      recheck,
    );
    const newQuote = newVersion?.quote ?? null;
    const words = updateCitationRequestWords(
      {
        sentence: paraBefore.text,
        documentName: docTitle,
        newQuote,
      },
      "en",
    );

    const answered = new Set<string>();
    let resolveTurn!: (event: NoteTurnEvent) => void;
    const turnDone = new Promise<NoteTurnEvent>((resolve) => {
      resolveTurn = resolve;
    });

    const off = await host.onNoteTurn((event) => {
      if (conversationId && event.conversationId !== conversationId) return;
      for (const question of event.questions ?? []) {
        if (answered.has(question.id)) continue;
        answered.add(question.id);
        void host.answerInNote(event.conversationId, question.id, chooseAllowOnce(question));
      }
      if (event.state !== "working") resolveTurn(event);
    });

    let turnState = "failed";
    let toolCalls = 0;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    try {
      const start = await host.askInNote({
        mindId,
        words,
        clientId: "live-eval-update-citation",
        fixAsk: true,
        ...(conversationId ? { conversationId } : {}),
        ...(options.model ? { model: options.model } : {}),
      });
      if (start.kind !== "started" && start.kind !== "sent") {
        throw new Error(`askInNote returned "${start.kind}" for ${spec.id}.`);
      }
      conversationId = start.conversationId;
      const timer = new Promise<never>((_, reject) => {
        timerId = setTimeout(
          () => reject(new Error(`Timed out waiting for ${spec.id}`)),
          timeoutMs,
        );
      });
      const settled = await Promise.race([turnDone, timer]);
      turnState = settled.state;
      toolCalls = settled.steps?.length ?? 0;
      if (settled.applied.length > 0) {
        const snap = await host.readMindSnapshot(mindId);
        if (snap) {
          const accepted = buildAcceptProposalsUpdate(snap);
          if (accepted) await host.applyMindUpdate(mindId, accepted);
        }
      }
    } finally {
      if (timerId !== undefined) clearTimeout(timerId);
      off();
    }

    const afterSnap = await host.readMindSnapshot(mindId);
    if (!afterSnap) throw new Error("Note snapshot unavailable after Update the sentence.");
    const afterParas = inspectParagraphs(afterSnap);
    const paraAfter =
      afterParas.find((p) => p.id === paraIds[spec.paragraphIndex]) ??
      (afterParas.length === beforeParas.length ? afterParas[spec.paragraphIndex] : undefined);
    const sentenceAfter = paraAfter ? paraAfter.text : "(removed)";
    const citeAfter = paraAfter?.citations[0] ?? null;
    const versionAfter = citeAfter?.contentHash ?? null;
    const stateAfter = classifyCitationState(versionAfter, v1Hash, v2Hash);

    const errors = evaluateUpdateCitationOutcome({
      id: spec.id,
      sentenceBefore: paraBefore.text,
      sentenceAfter,
      citationStateAfter: stateAfter,
      turnState,
    });

    results.push({
      id: spec.id,
      label: spec.label,
      sentenceBefore: paraBefore.text,
      sentenceAfter,
      citationVersionBefore: versionBefore,
      citationVersionAfter: versionAfter,
      citationStateBefore: stateBefore,
      citationStateAfter: stateAfter,
      turnState,
      seconds: Number(((performance.now() - caseStart) / 1000).toFixed(2)),
      requests: 1,
      toolCalls,
      errors,
    });
  }

  const finishedAt = new Date().toISOString();
  return {
    program: programId,
    title: programTitle,
    host: hostKind,
    dryRun,
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.model ? { model: options.model } : {}),
    v1Hash,
    v2Hash,
    startedAt,
    finishedAt,
    totalSeconds: Number(((performance.now() - startWall) / 1000).toFixed(2)),
    totalRequests: results.reduce((sum, r) => sum + r.requests, 0),
    cases: results,
  };
}

const shortHash = (hash: string | null, v1: string, v2: string): string => {
  if (!hash) return "none";
  const prefix = hash.slice(0, 8);
  if (hash === v1) return `v1 (${prefix})`;
  if (hash === v2) return `v2 (${prefix})`;
  return prefix;
};

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n+/g, " ");

export function renderUpdateCitationMarkdown(report: UpdateCitationReport): string {
  const lines: string[] = [
    `# Update the sentence (\`update-citation\`) — ${report.title}`,
    "",
    `- Program: \`${report.program}\`${report.model ? ` · model: \`${report.model}\`` : ""}${report.mode ? ` · mode: \`${report.mode}\`` : ""}`,
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}`,
    `- Document versions: v1 \`${report.v1Hash.slice(0, 8)}\` -> v2 \`${report.v2Hash.slice(0, 8)}\``,
    `- Total: ${report.totalSeconds.toFixed(2)}s · ${report.totalRequests} requests`,
    "",
    "| Case | Sentence before | Sentence after | Citation version | Citation state | Seconds | Requests | Verdict |",
    "| --- | --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  for (const row of report.cases) {
    const verdict = row.errors.length === 0 ? "PASS" : `FAIL: ${row.errors.join("; ")}`;
    lines.push(
      `| ${cell(row.label)} | ${cell(row.sentenceBefore)} | ${cell(row.sentenceAfter)} | ${shortHash(row.citationVersionBefore, report.v1Hash, report.v2Hash)} -> ${shortHash(row.citationVersionAfter, report.v1Hash, report.v2Hash)} | ${row.citationStateBefore} -> ${row.citationStateAfter} | ${row.seconds.toFixed(2)} | ${row.requests} | ${cell(verdict)} |`,
    );
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}
