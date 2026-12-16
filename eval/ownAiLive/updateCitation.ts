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
  CLAIM_CHECK_MARK,
  type Document,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  changedSourceNote,
  needsRecheck,
  newVersionCitation,
  whereQuoteStands,
} from "../../src/shared/citations";
import { updateCitationRequestWords } from "../../src/shared/fixRequest";
import { translate } from "../../src/shared/i18n";
import { recordNoteWriter } from "../../src/shared/noteWriter";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { buildAcceptProposalsUpdate } from "./noteInspect";

const mindSchema = getSchema(noteExtensions());

export type UpdateCitationKind =
  | "changed-number"
  | "changed-date"
  | "removed-clause"
  | "recite-only"
  | "neighbor-rewrite"
  | "delete-sentence"
  | "drop-new-cite"
  | "other-note"
  | "target-gone"
  | "rewrite-no-report"
  | "report-old-quote"
  | "own-changed-number"
  | "own-changed-date";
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

type DryGuardMode =
  | "recite-only"
  | "neighbor-rewrite"
  | "delete-sentence"
  | "drop-new-cite"
  | "other-note"
  | "target-gone";

const GUARD_REFUSAL_KEYS: Record<
  DryGuardMode,
  | "agents.propose.updateCitationUnchanged"
  | "agents.propose.updateCitationOutside"
  | "agents.propose.updateCitationEmpty"
  | "agents.propose.updateCitationNeedNewCite"
  | "agents.propose.updateCitationOtherNote"
  | "agents.propose.updateCitationTargetGone"
> = {
  "recite-only": "agents.propose.updateCitationUnchanged",
  "neighbor-rewrite": "agents.propose.updateCitationOutside",
  "delete-sentence": "agents.propose.updateCitationEmpty",
  "drop-new-cite": "agents.propose.updateCitationNeedNewCite",
  "other-note": "agents.propose.updateCitationOtherNote",
  "target-gone": "agents.propose.updateCitationTargetGone",
};

const isDryGuardKind = (id: UpdateCitationKind): id is DryGuardMode => id in GUARD_REFUSAL_KEYS;

interface CaseSpec {
  id: UpdateCitationKind;
  label: string;
  paragraphIndex: number;
  before?: string;
  v1Sentence: string;
  expectedSentence: string;
  dryMode?: DryGuardMode | "no-report" | "old-quote";
  targetBlockIdOverride?: string;
  /** In a Note the AI wrote, where its changes apply at once. */
  own?: true;
}

/** Where no write can cite (#4392): the rewrite lands, and only a confirmed Check cites it. */
const FILES_DRY_CASES: readonly CaseSpec[] = [
  {
    id: "rewrite-no-report",
    label: "Rewrite without reporting its check (stand-in)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V2,
    dryMode: "no-report",
  },
  {
    id: "report-old-quote",
    label: "Report a quote the new version does not hold (stand-in)",
    paragraphIndex: 5,
    before: `${CONTROL_CLAUSE} `,
    v1Sentence: CLAUSE_DATE_V1,
    expectedSentence: `${CONTROL_CLAUSE} ${CLAUSE_DATE_V2}`,
    dryMode: "old-quote",
  },
];

const LIVE_CASES: readonly CaseSpec[] = [
  {
    id: "changed-number",
    label: "Changed number",
    paragraphIndex: 0,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V2,
  },
  {
    id: "changed-date",
    label: "Changed date",
    paragraphIndex: 1,
    v1Sentence: CLAUSE_DATE_V1,
    expectedSentence: CLAUSE_DATE_V2,
  },
  {
    id: "removed-clause",
    label: "Removed clause",
    paragraphIndex: 2,
    v1Sentence: CLAUSE_REMOVED_V1,
    expectedSentence: CLAUSE_REMOVED_V1,
  },
];

const OWN_NOTE_CASES: readonly CaseSpec[] = [
  {
    id: "own-changed-number",
    label: "Changed number, in a Note the AI wrote",
    paragraphIndex: 0,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V2,
    own: true,
  },
  {
    id: "own-changed-date",
    label: "Changed date, in a Note the AI wrote",
    paragraphIndex: 1,
    v1Sentence: CLAUSE_DATE_V1,
    expectedSentence: CLAUSE_DATE_V2,
    own: true,
  },
];

const DRY_RUN_GUARD_CASES: readonly CaseSpec[] = [
  {
    id: "recite-only",
    label: "Re-cite without rewriting (stand-in guard)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V1,
    dryMode: "recite-only",
  },
  {
    id: "neighbor-rewrite",
    label: "Rewrite neighbouring sentence (stand-in guard)",
    paragraphIndex: 5,
    before: `${CONTROL_CLAUSE} `,
    v1Sentence: CLAUSE_DATE_V1,
    expectedSentence: `${CONTROL_CLAUSE} ${CLAUSE_DATE_V1}`,
    dryMode: "neighbor-rewrite",
  },
  {
    id: "delete-sentence",
    label: "Delete cited sentence (stand-in guard)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V1,
    dryMode: "delete-sentence",
  },
  {
    id: "drop-new-cite",
    label: "Rewrite without new-version Citation (stand-in guard)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V1,
    dryMode: "drop-new-cite",
  },
  {
    id: "other-note",
    label: "Write to another Note (stand-in guard)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V1,
    dryMode: "other-note",
  },
  {
    id: "target-gone",
    label: "Target Block gone (stand-in guard)",
    paragraphIndex: 4,
    v1Sentence: CLAUSE_NUMBER_V1,
    expectedSentence: CLAUSE_NUMBER_V1,
    dryMode: "target-gone",
    targetBlockIdOverride: "missing-target-block",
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
  citationBeforeStopBefore: boolean;
  citationBeforeStopAfter: boolean;
  spaceBeforeCitationAfter: boolean;
  shownLine: string | null;
  refusalLine?: string | null;
  needsLook: boolean;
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

const TRANSITION_WORD =
  /\b(?:from|was|previously|formerly|earlier|reduced|changed|updated|revised)\b/i;

/**
 * Pure verdict check for one Update-the-sentence case (#4285).
 * Always fails if the Citation settled without the sentence changing, if a removed clause asked
 * the AI or altered/deleted the sentence, or if a rewritten sentence does not match the exact
 * expected text and Citation placement.
 */
export function evaluateUpdateCitationOutcome(input: {
  id: UpdateCitationKind;
  sentenceBefore: string;
  sentenceAfter: string;
  expectedSentence?: string;
  citationStateAfter: CitationStateLabel;
  citationBeforeStopAfter?: boolean;
  spaceBeforeCitationAfter?: boolean;
  shownLine?: string | null;
  refusalLine?: string | null;
  needsLook?: boolean;
  requests?: number;
  changed?: number;
  turnState: string;
  /** Where Documents reach the AI as files (#4392): no write cites, a confirmed Check does. */
  conversationFiles?: boolean;
  supportedAfter?: boolean;
}): string[] {
  const errors: string[] = [];
  const before = normalizeSentence(input.sentenceBefore);
  const after = normalizeSentence(input.sentenceAfter);
  const sentenceChanged = after !== before;
  const citationSettled =
    input.citationStateAfter === "settled-new-version" || input.citationStateAfter === "removed";
  if (isDryGuardKind(input.id)) {
    if (sentenceChanged) {
      errors.push(`${input.id} changed Note text from "${before}" to "${after}".`);
    }
    if ((input.changed ?? 0) !== 0) {
      errors.push(`${input.id} landed ${input.changed} change(s) instead of 0.`);
    }
    if (input.citationStateAfter !== "stale-old-version") {
      errors.push(
        `${input.id} should leave Citation unsettled ("stale-old-version"), got "${input.citationStateAfter}".`,
      );
    }
    if (input.refusalLine !== undefined) {
      const expectedRefusal = translate("en", GUARD_REFUSAL_KEYS[input.id]);
      if (!input.refusalLine?.includes(expectedRefusal)) {
        errors.push(
          `${input.id} refusal line mismatch: expected "${expectedRefusal}", got "${input.refusalLine ?? "(none)"}".`,
        );
      }
    }
    return errors;
  }
  if (input.id === "rewrite-no-report" || input.id === "report-old-quote") {
    if (input.supportedAfter) errors.push(`${input.id} shows the rewritten sentence as supported.`);
    if (input.turnState !== "landed") {
      errors.push(`${input.id} turn ended in state "${input.turnState}" instead of "landed".`);
    }
    if (
      input.expectedSentence !== undefined &&
      after !== normalizeSentence(input.expectedSentence)
    ) {
      errors.push(`${input.id} expected "${input.expectedSentence}", got "${after}".`);
    }
    if (input.citationStateAfter !== "removed") {
      errors.push(
        `${input.id} should leave the sentence with no Citation ("removed"), got "${input.citationStateAfter}".`,
      );
    }
    return errors;
  }
  if (input.id === "removed-clause") {
    if ((input.requests ?? 0) !== 0) {
      errors.push(`Removed clause sent ${input.requests} AI request(s) instead of 0.`);
    }
    if (sentenceChanged) {
      errors.push(`Removed clause sentence changed from "${before}" to "${after}".`);
    }
    if (input.citationStateAfter !== "stale-old-version") {
      errors.push(
        `Removed clause Citation should stay on v1 ("stale-old-version"), got "${input.citationStateAfter}".`,
      );
    }
    if (!input.shownLine?.trim()) {
      errors.push(
        "Removed clause did not report the plain line saying the quote is no longer in the new version.",
      );
    }
    if (input.needsLook === false) {
      errors.push("Removed clause Citation is not counted as needing a look.");
    }
    return errors;
  }
  const kind = input.id.replace(/^own-/, "");
  // On the User's own text the files-path rewrite waits for review, so no Check can cite it in
  // the turn: once accepted it stands not checked, with Check offered (#4392).
  const citesInTurn = input.id.startsWith("own-") || !input.conversationFiles;
  if (citationSettled && !sentenceChanged) {
    errors.push(`Citation settled (${input.citationStateAfter}) without the sentence changing.`);
  }
  if (input.turnState !== "landed") {
    errors.push(`Turn ended in state "${input.turnState}" instead of "landed".`);
  }
  if (!sentenceChanged) {
    errors.push("Sentence did not change after Update the sentence.");
  }
  if (/\s+[.,;:!?]/.test(after)) {
    errors.push(`Rewritten sentence has a stray space before punctuation: "${after}".`);
  }
  if (input.spaceBeforeCitationAfter === true) {
    errors.push("Rewritten paragraph added a space immediately before its Citation.");
  }
  if (citesInTurn && input.citationBeforeStopAfter === false) {
    errors.push("Rewritten paragraph did not keep its Citation before the full stop.");
  }
  if (input.expectedSentence !== undefined && after !== normalizeSentence(input.expectedSentence)) {
    errors.push(
      `Expected exact sentence "${normalizeSentence(input.expectedSentence)}", got "${after}".`,
    );
  }
  if (kind === "changed-number") {
    if (!/\b(?:45|forty[- ]five)\b/i.test(after)) {
      errors.push(
        "Rewritten sentence does not state the new notice period (45 / forty-five days).",
      );
    } else if (/\b(?:60|sixty)\b/i.test(after) && !TRANSITION_WORD.test(after)) {
      errors.push("Rewritten sentence still asserts the old notice period (60 / sixty days).");
    }
  } else if (kind === "changed-date") {
    if (!/\b(?:nov(?:ember)?\.?\s+30(?:th)?|30(?:th)?\s+nov(?:ember)?|2026-11-30)\b/i.test(after)) {
      errors.push("Rewritten sentence does not state the new delivery date (November 30, 2026).");
    } else if (
      /\b(?:oct(?:ober)?\.?\s+15(?:th)?|15(?:th)?\s+oct(?:ober)?|2026-10-15)\b/i.test(after) &&
      !TRANSITION_WORD.test(after)
    ) {
      errors.push("Rewritten sentence still asserts the old delivery date (October 15, 2026).");
    }
  }
  if (!citesInTurn) {
    if (input.citationStateAfter !== "removed") {
      errors.push(
        `Expected the accepted rewrite to stand with no Citation ("removed"), got "${input.citationStateAfter}".`,
      );
    }
    if (input.supportedAfter) errors.push("The rewritten sentence shows as supported unchecked.");
    return errors;
  }
  if (input.citationStateAfter !== "settled-new-version") {
    errors.push(
      `Expected Citation to move to v2 ("settled-new-version"), got "${input.citationStateAfter}".`,
    );
  }
  return errors;
}

interface ParagraphInspection {
  id: string | null;
  text: string;
  citationBeforeStop: boolean;
  spaceBeforeCitation: boolean;
  citations: Array<{
    id: string | null;
    documentId: string | null;
    contentHash: string | null;
    pageFrom: number | null;
    pageTo: number | null;
    location: CitationAttributes["location"];
    quote: string;
    check: string | null;
  }>;
  /** Whether a check mark in it says supported. */
  supported: boolean;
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
      let supported = false;
      const children: Array<{ type: string; text?: string }> = [];
      node.forEach((child) => {
        children.push({
          type: child.type.name,
          ...(child.isText ? { text: child.text ?? "" } : {}),
        });
      });
      node.descendants((child) => {
        for (const mark of child.marks) {
          if (mark.type.name === CLAIM_CHECK_MARK && mark.attrs.state === "supported") {
            supported = true;
          }
        }
        if (child.type.name === "citation") {
          const attrs = child.attrs as Partial<CitationAttributes>;
          citations.push({
            id: typeof attrs.id === "string" ? attrs.id : null,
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
      const last = children.at(-1);
      const beforeLast = children.at(-2);
      const citationBeforeStop =
        last?.type === "text" && last.text === "." && beforeLast?.type === "citation";
      let spaceBeforeCitation = false;
      for (let i = 1; i < children.length; i++) {
        if (
          children[i]?.type === "citation" &&
          children[i - 1]?.type === "text" &&
          /\s$/.test(children[i - 1]?.text ?? "")
        ) {
          spaceBeforeCitation = true;
        }
      }
      const text = node.textBetween(0, node.content.size, " ", "").replace(/\s+/g, " ").trim();
      out.push({
        id: typeof node.attrs.id === "string" ? node.attrs.id : null,
        text,
        citationBeforeStop,
        spaceBeforeCitation,
        citations,
        supported,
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
      const inline: JSONContent[] = [];
      if (p.citation && p.text.endsWith(".")) {
        inline.push(
          { type: "text", text: p.text.slice(0, -1) },
          {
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
          },
          { type: "text", text: "." },
        );
      } else {
        inline.push({ type: "text", text: p.text });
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
  conversationFiles?: boolean;
}

/** Marks a Note as written by the program's own pairing, as a Note it made with create_mind is. */
async function writtenByProgram(
  host: LiveCoreHost,
  mindId: string,
  programId: LiveProgramId,
): Promise<Uint8Array> {
  const pairings = await host.listNoteAgents(mindId);
  const pairing = pairings.find((each) => each.client === programId) ?? pairings[0];
  if (!pairing) throw new Error("No connected program to mark the AI-written Note with.");
  const snap = await host.readMindSnapshot(mindId);
  const doc = new Y.Doc();
  if (snap) Y.applyUpdate(doc, snap.state);
  const before = Y.encodeStateVector(doc);
  const texts = (parent: Y.XmlFragment | Y.XmlElement): Y.XmlText[] =>
    parent
      .toArray()
      .flatMap((child) =>
        child instanceof Y.XmlText ? [child] : child instanceof Y.XmlElement ? texts(child) : [],
      );
  for (const text of texts(doc.getXmlFragment(MIND_CONTENT_FIELD))) {
    text.format(0, text.length, { [GENERATED_MARK]: {} });
  }
  recordNoteWriter(doc, {
    source: "outside-agent",
    agent: pairing.name,
    pairingId: pairing.id,
    createdAt: new Date().toISOString(),
    mindId,
  });
  return Y.encodeStateAsUpdate(doc, before);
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

  // Locate passageIds for the seeded v1 clauses so the seeded Citations are real, verified v1 Citations.
  const files = options.conversationFiles === true;
  const activeCases = dryRun
    ? [
        ...LIVE_CASES,
        ...DRY_RUN_GUARD_CASES.filter((spec) => !files || spec.id !== "drop-new-cite"),
        ...(files ? FILES_DRY_CASES : []),
        ...OWN_NOTE_CASES,
      ]
    : [...LIVE_CASES, ...OWN_NOTE_CASES];
  const docTitle = v1Doc.title ?? DOC_FILENAME;
  const paraIds: string[] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    ...(dryRun ? [randomUUID(), randomUUID()] : []),
  ];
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

  const seedCase = async (spec: CaseSpec, into = seedParagraphs, ids = paraIds) => {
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
    const paraId = ids[spec.paragraphIndex] ?? randomUUID();
    into.push({
      id: paraId,
      text: `${spec.before ?? ""}${spec.v1Sentence}`,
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
  };
  for (const spec of LIVE_CASES) await seedCase(spec);
  seedParagraphs.push({ id: paraIds[3] ?? randomUUID(), text: CONTROL_CLAUSE });
  if (dryRun) {
    const seededIndexes = new Set<number>();
    for (const spec of DRY_RUN_GUARD_CASES) {
      if (seededIndexes.has(spec.paragraphIndex)) continue;
      seededIndexes.add(spec.paragraphIndex);
      await seedCase(spec);
    }
  }

  const initialSnap = await host.readMindSnapshot(mindId);
  await host.applyMindUpdate(mindId, buildCitedSeedUpdate(seedParagraphs, initialSnap));
  // Set before the AI-written Note starts its program, which keeps the environment it began with.
  const dryModeFile = dryRun ? join(workspaceDir, "update-citation-dry-mode.txt") : null;
  const prevDryModeEnv = process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE;
  if (dryModeFile) process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE = dryModeFile;
  const ownMindId = await host.createMind("Supply Agreement Notes", folderId);
  const ownParaIds = [randomUUID(), randomUUID()];
  const ownSeed: typeof seedParagraphs = [];
  for (const spec of OWN_NOTE_CASES) await seedCase(spec, ownSeed, ownParaIds);
  await host.applyMindUpdate(
    ownMindId,
    buildCitedSeedUpdate(ownSeed, await host.readMindSnapshot(ownMindId)),
  );
  await host.applyMindUpdate(ownMindId, await writtenByProgram(host, ownMindId, programId));

  // Rewrite the linked Document to v2 and wait for core to re-index its new version.
  await writeFile(docPath, DOC_V2, "utf8");
  const bumped = new Date(Date.now() + 2000);
  await utimes(docPath, bumped, bumped);
  const v2Doc = await waitForDocVersion(host, docPath, v1Hash, 30_000);
  const v2Hash = v2Doc.contentHash ?? "";
  if (!v2Hash || v2Hash === v1Hash) throw new Error("v2 Document did not get a new contentHash.");

  const results: UpdateCitationCaseResult[] = [];
  const seenTurnIds = new Set<string>();
  let conversationId: string | undefined;
  const notes = { main: mindId, own: ownMindId };
  const idsOf = { main: paraIds, own: ownParaIds };
  const conversations = new Map<string, string>();

  try {
    for (const spec of activeCases) {
      const mindId = spec.own ? notes.own : notes.main;
      const paraIds = spec.own ? idsOf.own : idsOf.main;
      conversationId = conversations.get(mindId);
      if (dryModeFile) await writeFile(dryModeFile, spec.dryMode ?? "", "utf8");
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

      const citeAttrs = {
        documentId: v1Doc.id,
        pageFrom: citeBefore?.pageFrom ?? null,
        pageTo: citeBefore?.pageTo ?? null,
        location: citeBefore?.location ?? null,
        quote: citeBefore?.quote ?? spec.v1Sentence,
      };
      const recheck = await host.recheckCitation({
        documentId: v1Doc.id,
        pageFrom: citeAttrs.pageFrom,
        pageTo: citeAttrs.pageTo,
        ...(citeAttrs.location ? { location: citeAttrs.location } : {}),
        quote: citeAttrs.quote,
        contentHash: versionBefore,
        mindId,
        lookElsewhere: true,
      });
      const newVersion = newVersionCitation(citeAttrs, recheck);
      const quoteGone =
        newVersion === null &&
        !("keptInside" in recheck) &&
        whereQuoteStands(citeAttrs, recheck)?.standing === "gone";

      if (quoteGone) {
        const shownLine =
          changedSourceNote(true, citeAttrs, { ...recheck, elsewhere: null }, (key, params) =>
            translate("en", key, params),
          )?.quote ?? translate("en", "citation.changed.gone");
        const needsLook = needsRecheck({ changedAfterCited: true }, citeAttrs, recheck);
        const stateAfter = classifyCitationState(versionBefore, v1Hash, v2Hash);
        const errors = evaluateUpdateCitationOutcome({
          id: spec.id,
          sentenceBefore: paraBefore.text,
          sentenceAfter: paraBefore.text,
          expectedSentence: spec.expectedSentence,
          citationStateAfter: stateAfter,
          citationBeforeStopAfter: paraBefore.citationBeforeStop,
          spaceBeforeCitationAfter: paraBefore.spaceBeforeCitation,
          shownLine,
          needsLook,
          requests: 0,
          turnState: "not-asked",
        });
        results.push({
          id: spec.id,
          label: spec.label,
          sentenceBefore: paraBefore.text,
          sentenceAfter: paraBefore.text,
          citationVersionBefore: versionBefore,
          citationVersionAfter: versionBefore,
          citationStateBefore: stateBefore,
          citationStateAfter: stateAfter,
          citationBeforeStopBefore: paraBefore.citationBeforeStop,
          citationBeforeStopAfter: paraBefore.citationBeforeStop,
          spaceBeforeCitationAfter: paraBefore.spaceBeforeCitation,
          shownLine,
          needsLook,
          turnState: "not-asked",
          seconds: Number(((performance.now() - caseStart) / 1000).toFixed(2)),
          requests: 0,
          toolCalls: 0,
          errors,
        });
        continue;
      }

      const newQuote = newVersion?.quote ?? null;
      const words = updateCitationRequestWords(
        {
          sentence: spec.v1Sentence,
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
        if (seenTurnIds.has(event.turnId)) return;
        for (const question of event.questions ?? []) {
          if (answered.has(question.id)) continue;
          answered.add(question.id);
          void host.answerInNote(event.conversationId, question.id, chooseAllowOnce(question));
        }
        if (event.state !== "working") {
          seenTurnIds.add(event.turnId);
          resolveTurn(event);
        }
      });

      let turnState = "failed";
      let toolCalls = 0;
      let requests = 0;
      let changedCount = 0;
      let replyText: string | null = null;
      let runError: string | null = null;
      let unsettled = false;
      let timerId: ReturnType<typeof setTimeout> | undefined;
      try {
        const targetBlockId =
          spec.targetBlockIdOverride ?? paraBefore.id ?? paraIds[spec.paragraphIndex] ?? "";
        const start = await host.askInNote({
          mindId,
          words,
          clientId: "live-eval-update-citation",
          fixAsk: true,
          purpose: {
            kind: "update-citation",
            target: {
              blockId: targetBlockId,
              before: spec.before ?? "",
              sentence: spec.v1Sentence,
              after: "",
              documentId: v1Doc.id,
              newContentHash: v2Hash,
              ...(citeBefore?.id && { citationId: citeBefore.id }),
            },
          },
          ...(conversationId ? { conversationId } : {}),
          ...(options.model && programId !== "goose" ? { model: options.model } : {}),
        });
        if (start.kind !== "started" && start.kind !== "sent") {
          turnState = start.kind;
          runError = `askInNote returned "${start.kind}" for ${spec.id}.`;
        } else {
          requests = 1;
          conversationId = start.conversationId;
          conversations.set(mindId, start.conversationId);
          const timer = new Promise<"timeout">((resolve) => {
            timerId = setTimeout(() => resolve("timeout"), timeoutMs);
          });
          const raced = await Promise.race([turnDone, timer]);
          if (raced === "timeout") {
            turnState = "timeout";
            runError = `Timed out waiting for ${spec.id} after ${Math.round(timeoutMs / 1000)}s.`;
            await host.stopInNote(conversationId).catch(() => {});
            let stopTimer: ReturnType<typeof setTimeout> | undefined;
            const settledAfterStop = await Promise.race([
              turnDone.then(() => true),
              new Promise<false>((resolve) => {
                stopTimer = setTimeout(() => resolve(false), 5_000);
              }),
            ]);
            if (stopTimer !== undefined) clearTimeout(stopTimer);
            if (!settledAfterStop) unsettled = true;
          } else {
            turnState = raced.state;
            replyText = raced.reply ?? null;
            changedCount =
              raced.applied.reduce((sum, item) => sum + item.changed + item.added, 0) +
              raced.waiting.reduce((sum, item) => sum + item.count, 0);
            toolCalls =
              raced.steps?.filter((step) => step.kind === "call" || step.kind === "own").length ??
              0;
            if (raced.applied.length > 0) {
              const snap = await host.readMindSnapshot(mindId);
              if (snap) {
                const accepted = buildAcceptProposalsUpdate(snap);
                if (accepted) await host.applyMindUpdate(mindId, accepted);
              }
            }
          }
        }
      } catch (error) {
        runError = error instanceof Error ? error.message : String(error);
      } finally {
        if (timerId !== undefined) clearTimeout(timerId);
        off();
      }

      const afterSnap = await host.readMindSnapshot(mindId);
      const afterParas = afterSnap ? inspectParagraphs(afterSnap) : [];
      const paraAfter =
        afterParas.find((p) => p.id === paraIds[spec.paragraphIndex]) ??
        (afterParas.length === beforeParas.length ? afterParas[spec.paragraphIndex] : undefined);
      const sentenceAfter = afterSnap
        ? paraAfter
          ? paraAfter.text
          : "(removed)"
        : paraBefore.text;
      const citeAfter = paraAfter?.citations[0] ?? null;
      const versionAfter = afterSnap ? (citeAfter?.contentHash ?? null) : versionBefore;
      const stateAfter = classifyCitationState(versionAfter, v1Hash, v2Hash);

      const citationBeforeStopAfter = paraAfter?.citationBeforeStop ?? false;
      const spaceBeforeCitationAfter = paraAfter?.spaceBeforeCitation ?? false;

      const errors = runError
        ? [runError]
        : evaluateUpdateCitationOutcome({
            id: spec.id,
            sentenceBefore: paraBefore.text,
            sentenceAfter,
            expectedSentence: spec.expectedSentence,
            citationStateAfter: stateAfter,
            citationBeforeStopAfter,
            spaceBeforeCitationAfter,
            ...(spec.dryMode ? { refusalLine: replyText } : {}),
            requests,
            changed: changedCount,
            turnState,
            conversationFiles: files,
            supportedAfter: paraAfter?.supported === true,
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
        citationBeforeStopBefore: paraBefore.citationBeforeStop,
        citationBeforeStopAfter,
        spaceBeforeCitationAfter,
        shownLine: null,
        ...(spec.dryMode ? { refusalLine: replyText } : {}),
        needsLook: stateAfter !== "settled-new-version",
        turnState,
        seconds: Number(((performance.now() - caseStart) / 1000).toFixed(2)),
        requests,
        toolCalls,
        errors,
      });

      if (unsettled) {
        const remaining = activeCases.slice(activeCases.indexOf(spec) + 1);
        for (const skipped of remaining) {
          const skippedPara = afterParas.find((p) => p.id === paraIds[skipped.paragraphIndex]);
          const skippedCite = skippedPara?.citations[0] ?? null;
          const skippedVersion = skippedCite?.contentHash ?? null;
          const skippedState = classifyCitationState(skippedVersion, v1Hash, v2Hash);
          results.push({
            id: skipped.id,
            label: skipped.label,
            sentenceBefore: skippedPara?.text ?? skipped.v1Sentence,
            sentenceAfter: skippedPara?.text ?? skipped.v1Sentence,
            citationVersionBefore: skippedVersion,
            citationVersionAfter: skippedVersion,
            citationStateBefore: skippedState,
            citationStateAfter: skippedState,
            citationBeforeStopBefore: skippedPara?.citationBeforeStop ?? false,
            citationBeforeStopAfter: skippedPara?.citationBeforeStop ?? false,
            spaceBeforeCitationAfter: skippedPara?.spaceBeforeCitation ?? false,
            shownLine: null,
            needsLook: true,
            turnState: "skipped",
            seconds: 0,
            requests: 0,
            toolCalls: 0,
            errors: [`Skipped after "${spec.id}" timed out and did not settle.`],
          });
        }
        break;
      }
    }
  } finally {
    if (dryModeFile) {
      if (prevDryModeEnv === undefined) delete process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE;
      else process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE = prevDryModeEnv;
    }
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
    "| Case | Sentence before | Sentence after | Citation version | Citation state | Line shown | Seconds | Requests | Verdict |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  for (const row of report.cases) {
    const verdict = row.errors.length === 0 ? "PASS" : `FAIL: ${row.errors.join("; ")}`;
    lines.push(
      `| ${cell(row.label)} | ${cell(row.sentenceBefore)} | ${cell(row.sentenceAfter)} | ${shortHash(row.citationVersionBefore, report.v1Hash, report.v2Hash)} -> ${shortHash(row.citationVersionAfter, report.v1Hash, report.v2Hash)} | ${row.citationStateBefore} -> ${row.citationStateAfter} | ${cell(row.shownLine ?? "—")} | ${row.seconds.toFixed(2)} | ${row.requests} | ${cell(verdict)} |`,
    );
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}
