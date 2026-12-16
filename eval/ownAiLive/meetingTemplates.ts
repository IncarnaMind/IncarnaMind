/**
 * `meeting-templates` shape for `npm run eval:live:profile` (#4270):
 *
 * Seeds one meeting Transcript (natural spoken lines with no section-name labels) and runs five
 * writes against that same Transcript:
 *   1. No template (`templateId: null`) on a blank Note
 *   2. Built-in Team sync template (`meeting-team`: Progress, Decisions, Blockers, Next steps with owners) on a blank Note
 *   3. Custom User template (`customer-review`: Customer priorities, Open commitments, Risks) on a blank Note
 *   4. Refill with Team sync over Case 1's finished notes + two User additions (User heading + line, and a User sentence inside an AI section)
 *   5. Fill in again with the same template over Case 1's finished notes + the same two User additions
 *
 * Reports per run: headings written, citation count, elapsed seconds, AI requests, proposed change
 * count, prompts sent, and refill preservation/replacement checks for Cases 4–5. Dry-runs offline
 * against the stand-in in CI.
 */
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { createElement, nodeOf } from "../../src/core/answers/blocks";
import {
  type AgentClientId,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  PICTURE_NODE,
} from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import { type LiveProgramId, PROGRAM_SPECS } from "./fixtures";
import type { LiveConversationMode, LiveCoreHost } from "./hostTypes";
import {
  meetingNotesPairing,
  type RawWireEntry,
  readJsonl,
  readTraceDetails,
  runMeetingNotesTurn,
  summarizeWire,
} from "./meetingNotesTurn";
import { buildAcceptProposalsUpdate } from "./noteInspect";
import { groundedFacts, type PlantedPhrases } from "./plantedFacts";
import {
  buildRequestProfile,
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  renderPerStretchSummaryMarkdown,
  type WireEvent,
} from "./stretches";

const SEEDED_TRANSCRIPT_ME: readonly string[] = [
  "We finished the Rotterdam warehouse cold-storage retrofit on Tuesday and cut refrigeration power draw by 18 percent.",
  "Let's move the Q4 partner launch from November 10 to November 18 so QA has time to finish regression testing.",
  "The payment provider's compliance sign-off is still pending, so merchant onboarding in Germany cannot start yet.",
  "Maya will confirm the revised compliance sign-off date with the payment provider by Friday afternoon.",
];

const SEEDED_TRANSCRIPT_THEM: readonly string[] = [
  "Acme Retail told us they need guaranteed 24-hour customs clearance at Rotterdam before they will sign the renewal.",
  "We promised to send Acme Retail the updated service-level schedule by Wednesday at 5 PM.",
  "If German onboarding slips past November 25, two enterprise pilots will push out to Q1.",
  "Ben will share the updated QA checklist with the release team tomorrow morning.",
];

const CUSTOM_TEMPLATE_STEPS = [
  "## Sections",
  "",
  "- Customer priorities",
  "- Open commitments",
  "- Risks",
].join("\n");

export const USER_HEADING = "My follow-up notes";
export const USER_HEADING_LINE = "Ask finance whether the Rotterdam rebate hits Q4 or Q1.";
export const USER_INLINE_SENTENCE = "Double-check with legal before sending the German SLA.";
export const USER_TABLE_CELL = "Rotterdam customs";
export const USER_PICTURE_ALT = "Warehouse layout";
export const USER_CODE_SNIPPET = "SELECT site, kwh FROM cold_storage;";

/** One per seeded line, in the forms notes in English or Chinese write them (#4392). */
const SEEDED_FACTS: readonly PlantedPhrases[] = [
  { keyPhrases: ["18 percent", "18 per cent", "18%", "retrofit"] },
  {
    keyPhrases: ["November 18", "Nov 18", "Nov. 18", "18 November", "18 Nov", "11月18", "11/18"],
  },
  { keyPhrases: ["merchant onboarding", "Germany"] },
  { keyPhrases: ["Maya"] },
  { keyPhrases: ["24-hour", "24 hour", "24h", "24 小时", "24小时", "customs clearance"] },
  {
    keyPhrases: [
      "service-level schedule",
      "service level schedule",
      "SLA schedule",
      "5 PM",
      "5pm",
      "5 p.m",
      "17:00",
      "下午5点",
      "下午 5 点",
    ],
  },
  {
    keyPhrases: [
      "November 25",
      "Nov 25",
      "Nov. 25",
      "25 November",
      "25 Nov",
      "11月25",
      "11/25",
      "Q1",
    ],
  },
  { keyPhrases: ["Ben", "QA checklist"] },
];

const USER_TEXTS = [
  USER_HEADING,
  USER_HEADING_LINE,
  USER_INLINE_SENTENCE,
  USER_TABLE_CELL,
  USER_PICTURE_ALT,
  USER_CODE_SNIPPET,
];

/**
 * How many of the seeded facts a Note's paragraphs carry outside the User's own blocks: on the
 * conversation-files path that, not its Citations, shows it was written from the Transcript (#4392).
 */
export function groundedTemplateFacts(nonHeadingBlocks: readonly string[]): number {
  return groundedFacts(nonHeadingBlocks, SEEDED_FACTS, USER_TEXTS).length;
}
export const CASE6_TYPED_LINE = "Confirm customs broker contact before Friday.";

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

export interface RefillCheckResult {
  userHeadingKept: boolean;
  userHeadingLineKept: boolean;
  userInlineSentenceKept: boolean;
  userTableKept: boolean;
  userPictureKept: boolean;
  userCodeBlockKept: boolean;
  staleEarlierHeadings: string[];
  duplicateSentences: string[];
  templateHeadingsInOrder: boolean | null;
}

export interface ExistingUserBlocksCheckResult {
  userTableKept: boolean;
  userTypedLineKept: boolean;
}

export interface MeetingTemplateRunResult {
  id:
    | "no-template"
    | "team-sync"
    | "custom-template"
    | "refill-team-sync"
    | "fill-again-same-template"
    | "first-write-existing-user-blocks";
  label: string;
  templateName: string | null;
  expectedHeadings: string[];
  headingsWritten: string[];
  citationCount: number;
  proposalCount: number;
  refusedProposeCalls: number;
  refusedAndCorrected: boolean;
  wallSec: number;
  aiRequests: number;
  promptSent: string | null;
  profile?: RequestProfile;
  refill?: RefillCheckResult;
  existingUserBlocks?: ExistingUserBlocksCheckResult;
  errors: string[];
}

export interface MeetingTemplatesReport {
  program: LiveProgramId;
  title: string;
  model: string | null;
  mode: LiveConversationMode | null;
  host: "source" | "app";
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  transcriptLines: readonly string[];
  runs: MeetingTemplateRunResult[];
}

function extractTextFromElement(el: Y.XmlElement): string {
  let out = "";
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      const delta = child.toDelta() as Array<{ insert?: unknown }>;
      for (const run of delta) {
        if (typeof run.insert === "string") out += run.insert;
      }
    } else if (child instanceof Y.XmlElement) {
      out += extractTextFromElement(child);
    }
  }
  return out.trim();
}

function normalizeSentence(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/[.!?。！？]+$/u, "")
    .trim()
    .toLowerCase();
}

function splitSentences(blockText: string): string[] {
  const cleaned = blockText.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/(?<=[.!?。！？])\s+/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 12);
  return parts.length > 0 ? parts : cleaned.length >= 12 ? [cleaned] : [];
}

export function inspectTemplateNote(snapshot: Pick<MindContentSnapshot, "state">): {
  headings: string[];
  citations: number;
  allText: string;
  nonHeadingBlocks: string[];
  hasUserTable: boolean;
  hasUserPicture: boolean;
  hasUserCodeBlock: boolean;
} {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, snapshot.state);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const headings: string[] = [];
  const nonHeadingBlocks: string[] = [];
  const allBlocks: string[] = [];
  let citations = 0;
  let hasUserTable = false;
  let hasUserPicture = false;
  let hasUserCodeBlock = false;

  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        const delta = child.toDelta() as Array<{ insert?: unknown }>;
        for (const run of delta) {
          if (run.insert instanceof Y.XmlElement && run.insert.nodeName === CITATION_NODE) {
            citations += 1;
          } else if (
            run.insert &&
            typeof run.insert === "object" &&
            CITATION_NODE in (run.insert as Record<string, unknown>)
          ) {
            citations += 1;
          }
        }
      } else if (child instanceof Y.XmlElement) {
        if (child.nodeName === CITATION_NODE) {
          citations += 1;
        } else if (child.nodeName === "table") {
          if (extractTextFromElement(child).includes(USER_TABLE_CELL)) hasUserTable = true;
        } else if (child.nodeName === PICTURE_NODE) {
          if (child.getAttribute("alt") === USER_PICTURE_ALT) hasUserPicture = true;
        } else if (child.nodeName === "codeBlock") {
          if (extractTextFromElement(child).includes(USER_CODE_SNIPPET)) hasUserCodeBlock = true;
        } else if (child.nodeName === "heading") {
          const level = Number(child.getAttribute("level") ?? 0);
          const text = extractTextFromElement(child);
          if (text) {
            allBlocks.push(text);
            if (level >= 2) headings.push(text);
          }
        } else if (child.nodeName === "paragraph") {
          const text = extractTextFromElement(child);
          if (text) {
            allBlocks.push(text);
            nonHeadingBlocks.push(text);
          }
        }
        walk(child);
      }
    }
  };
  walk(blocks);
  doc.destroy();
  return {
    headings,
    citations,
    allText: allBlocks.join("\n"),
    nonHeadingBlocks,
    hasUserTable,
    hasUserPicture,
    hasUserCodeBlock,
  };
}

function findDuplicateSentences(nonHeadingBlocks: readonly string[]): string[] {
  const counts = new Map<string, { raw: string; count: number }>();
  for (const block of nonHeadingBlocks) {
    for (const sentence of splitSentences(block)) {
      const key = normalizeSentence(sentence);
      if (!key) continue;
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { raw: sentence, count: 1 });
    }
  }
  return [...counts.values()].filter((entry) => entry.count >= 2).map((entry) => entry.raw);
}

function checkHeadingsInOrder(
  headingsWritten: readonly string[],
  expectedHeadings: readonly string[],
): boolean {
  if (expectedHeadings.length === 0) return true;
  const normalized = headingsWritten
    .filter((h) => h.trim().toLowerCase() !== USER_HEADING.toLowerCase())
    .map((h) => h.trim().toLowerCase());
  let cursor = 0;
  for (const expected of expectedHeadings) {
    const idx = normalized.indexOf(expected.trim().toLowerCase(), cursor);
    if (idx < 0) return false;
    cursor = idx + 1;
  }
  return true;
}

function rewriteNodeForMeeting(
  node: NodeJSON,
  transcriptDocumentId: string,
  topLevel: boolean,
): NodeJSON {
  const attrs = node.attrs ? { ...node.attrs } : undefined;
  const nextAttrs: Record<string, unknown> | undefined = topLevel
    ? { ...attrs, [BLOCK_ID_ATTRIBUTE]: randomUUID() }
    : node.type === CITATION_NODE && attrs
      ? { ...attrs, documentId: transcriptDocumentId }
      : attrs;
  return {
    ...node,
    ...(nextAttrs ? { attrs: nextAttrs } : {}),
    ...(node.content
      ? {
          content: node.content.map((child) =>
            rewriteNodeForMeeting(child, transcriptDocumentId, false),
          ),
        }
      : {}),
  };
}

function makePlainUserBlock(
  nodeName: "heading" | "paragraph",
  text: string,
  level?: number,
): Y.XmlElement {
  return createElement({
    type: nodeName,
    attrs: {
      [BLOCK_ID_ATTRIBUTE]: randomUUID(),
      ...(level !== undefined ? { level } : {}),
    },
    content: [{ type: "text", text }],
  });
}

function makePlainUserTable(): Y.XmlElement {
  const cell = (type: "tableHeader" | "tableCell", text: string): NodeJSON => ({
    type,
    content: [
      {
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text }],
      },
    ],
  });
  return createElement({
    type: "table",
    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
    content: [
      { type: "tableRow", content: [cell("tableHeader", "Site"), cell("tableHeader", "Owner")] },
      {
        type: "tableRow",
        content: [cell("tableCell", USER_TABLE_CELL), cell("tableCell", "Legal")],
      },
    ],
  });
}

function makePlainUserPicture(): Y.XmlElement {
  return createElement({
    type: PICTURE_NODE,
    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), src: PNG_1X1, alt: USER_PICTURE_ALT },
  });
}

function makePlainUserCodeBlock(): Y.XmlElement {
  return createElement({
    type: "codeBlock",
    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "sql" },
    content: [{ type: "text", text: USER_CODE_SNIPPET }],
  });
}

/**
 * Clones Case 1's finished notes (keeping `generated` marks and remapping Citation `documentId` to
 * the new meeting's Transcript) and inserts plain User additions as a person would type or paste
 * them: a User heading + line, a pasted table, a picture, a code block, and a User sentence inside
 * the first AI-written section.
 */
function buildRefillSeedUpdate(
  baseSnapshot: MindContentSnapshot,
  case1Snapshot: MindContentSnapshot,
  transcriptDocumentId: string,
): Uint8Array {
  const case1Doc = new Y.Doc();
  const targetDoc = new Y.Doc();
  try {
    Y.applyUpdate(case1Doc, case1Snapshot.state);
    Y.applyUpdate(targetDoc, baseSnapshot.state);
    const before = Y.encodeStateVector(targetDoc);
    const case1Blocks = case1Doc.getXmlFragment(MIND_CONTENT_FIELD);
    const targetBlocks = targetDoc.getXmlFragment(MIND_CONTENT_FIELD);

    targetDoc.transact(() => {
      const hasTitle =
        targetBlocks.length > 0 &&
        targetBlocks.get(0) instanceof Y.XmlElement &&
        (targetBlocks.get(0) as Y.XmlElement).nodeName === "heading" &&
        Number((targetBlocks.get(0) as Y.XmlElement).getAttribute("level") ?? 0) === 1;
      const keepStart = hasTitle ? 1 : 0;
      if (targetBlocks.length > keepStart) {
        targetBlocks.delete(keepStart, targetBlocks.length - keepStart);
      }
      const cloned: Y.XmlElement[] = [];
      for (const child of case1Blocks.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName === "heading" && Number(child.getAttribute("level") ?? 0) === 1)
          continue;
        cloned.push(
          createElement(rewriteNodeForMeeting(nodeOf(child), transcriptDocumentId, true)),
        );
      }
      const userHeading = makePlainUserBlock("heading", USER_HEADING, 2);
      const userHeadingLine = makePlainUserBlock("paragraph", USER_HEADING_LINE);
      const userTable = makePlainUserTable();
      const userPicture = makePlainUserPicture();
      const userCode = makePlainUserCodeBlock();
      const userInline = makePlainUserBlock("paragraph", USER_INLINE_SENTENCE);

      const firstAiHeadingIdx = cloned.findIndex((el) => el.nodeName === "heading");
      const inlineAt = firstAiHeadingIdx >= 0 ? firstAiHeadingIdx + 1 : Math.min(1, cloned.length);
      cloned.splice(inlineAt, 0, userInline);

      const titleBlock = hasTitle ? [] : [makePlainUserBlock("heading", "Meeting notes review", 1)];
      targetBlocks.insert(keepStart, [
        ...titleBlock,
        userHeading,
        userHeadingLine,
        userTable,
        userPicture,
        userCode,
        ...cloned,
      ]);
    });
    return Y.encodeStateAsUpdate(targetDoc, before);
  } finally {
    case1Doc.destroy();
    targetDoc.destroy();
  }
}

/** Seeds Case 6: a Note with no earlier AI notes, holding a pasted User table and a typed line. */
function buildCase6SeedUpdate(baseSnapshot: MindContentSnapshot): Uint8Array {
  const targetDoc = new Y.Doc();
  try {
    Y.applyUpdate(targetDoc, baseSnapshot.state);
    const before = Y.encodeStateVector(targetDoc);
    const targetBlocks = targetDoc.getXmlFragment(MIND_CONTENT_FIELD);
    targetDoc.transact(() => {
      const hasTitle =
        targetBlocks.length > 0 &&
        targetBlocks.get(0) instanceof Y.XmlElement &&
        (targetBlocks.get(0) as Y.XmlElement).nodeName === "heading" &&
        Number((targetBlocks.get(0) as Y.XmlElement).getAttribute("level") ?? 0) === 1;
      const keepStart = hasTitle ? 1 : 0;
      if (targetBlocks.length > keepStart) {
        targetBlocks.delete(keepStart, targetBlocks.length - keepStart);
      }
      const titleBlock = hasTitle ? [] : [makePlainUserBlock("heading", "Meeting notes review", 1)];
      targetBlocks.insert(keepStart, [
        ...titleBlock,
        makePlainUserTable(),
        makePlainUserBlock("paragraph", CASE6_TYPED_LINE),
      ]);
    });
    return Y.encodeStateAsUpdate(targetDoc, before);
  } finally {
    targetDoc.destroy();
  }
}

export async function runMeetingTemplates(options: {
  host: LiveCoreHost;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  dryRun: boolean;
  runDataDir: string;
  wireOut: string;
  customAcpCommand?: string;
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
  /** The conversation's files on (#4392): notes then carry no Citations until a Check. */
  conversationFiles?: boolean;
}): Promise<MeetingTemplatesReport> {
  const { host, programId, programTitle, hostKind, dryRun, runDataDir, wireOut, timeoutMs } =
    options;
  if (!host.seedStoppedMeeting || !host.listSkills || !host.createSkill) {
    throw new Error(
      "--shapes meeting-templates requires source mode (omit --app) so it can seed a meeting Transcript.",
    );
  }
  const startedAt = new Date().toISOString();
  const folderId = await host.createFolder("Meeting Templates Eval");
  await host.setAgentsEnabled(true);
  if (programId === "custom-acp") {
    if (!options.customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(options.customAcpCommand);
  } else {
    await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
  }

  const builtInSkills = await host.listSkills();
  const teamSkill = builtInSkills.find(
    (skill) => skill.name === "meeting-team" && skill.meetingTemplate && skill.enabled,
  );
  if (!teamSkill) throw new Error("Built-in meeting-team template not found.");

  const created = await host.createSkill({
    name: "customer-review",
    description: "Use when writing up a customer review meeting.",
    steps: CUSTOM_TEMPLATE_STEPS,
    meetingTemplate: true,
  });
  if (!created.ok) throw new Error("Could not create custom customer-review meeting template.");
  const customSkill = created.skill;

  const specs: Array<{
    id: MeetingTemplateRunResult["id"];
    label: string;
    templateId: string | null;
    templateName: string | null;
    words: string;
    expectedHeadings: string[];
    fromCase1?: boolean;
    seedUserBlocks?: boolean;
  }> = [
    {
      id: "no-template",
      label: "1. No template (default)",
      templateId: null,
      templateName: null,
      words: "Write the notes from the call",
      expectedHeadings: [],
    },
    {
      id: "team-sync",
      label: "2. Built-in template: Team sync",
      templateId: teamSkill.id,
      templateName: "meeting-team",
      words: "Write the notes from the call using the “Team sync” template",
      expectedHeadings: ["Progress", "Decisions", "Blockers", "Next steps with owners"],
    },
    {
      id: "custom-template",
      label: "3. Custom template: customer-review",
      templateId: customSkill.id,
      templateName: "customer-review",
      words: "Write the notes from the call using the “customer-review” template",
      expectedHeadings: ["Customer priorities", "Open commitments", "Risks"],
    },
    {
      id: "refill-team-sync",
      label: "4. Refill over existing notes + User edits/table/picture/code: Team sync",
      templateId: teamSkill.id,
      templateName: "meeting-team",
      words: "Write the notes from the call using the “Team sync” template",
      expectedHeadings: ["Progress", "Decisions", "Blockers", "Next steps with owners"],
      fromCase1: true,
    },
    {
      id: "fill-again-same-template",
      label: "5. Fill in again (same template) over existing notes + User edits/table/picture/code",
      templateId: null,
      templateName: null,
      words: "Write the notes from the call",
      expectedHeadings: [],
      fromCase1: true,
    },
    {
      id: "first-write-existing-user-blocks",
      label: "6. First Write notes over existing pasted table + typed line",
      templateId: null,
      templateName: null,
      words: "Write the notes from the call",
      expectedHeadings: [],
      seedUserBlocks: true,
    },
  ];

  const runs: MeetingTemplateRunResult[] = [];
  let modelUsed: string | null = options.model ?? null;
  let case1Snapshot: MindContentSnapshot | null = null;
  let case1Headings: string[] = [];

  for (const spec of specs) {
    const seeded = await host.seedStoppedMeeting({
      folderId,
      lines: SEEDED_TRANSCRIPT_ME,
      theirLines: SEEDED_TRANSCRIPT_THEM,
    });
    if (spec.fromCase1) {
      if (!case1Snapshot) {
        throw new Error(
          `Case "${spec.id}" requires Case 1 finished notes, which were not captured.`,
        );
      }
      const baseSnapshot = await host.readMindSnapshot(seeded.mindId);
      if (!baseSnapshot) {
        throw new Error(`Could not read initial Note snapshot for Case "${spec.id}".`);
      }
      const seedUpdate = buildRefillSeedUpdate(
        baseSnapshot,
        case1Snapshot,
        seeded.transcriptDocumentId,
      );
      await host.applyMindUpdate(seeded.mindId, seedUpdate);
      await host.setMeetingWriteupTemplate?.(seeded.meetingId, spec.templateId);
    } else if (spec.seedUserBlocks) {
      const baseSnapshot = await host.readMindSnapshot(seeded.mindId);
      if (!baseSnapshot) {
        throw new Error(`Could not read initial Note snapshot for Case "${spec.id}".`);
      }
      await host.applyMindUpdate(seeded.mindId, buildCase6SeedUpdate(baseSnapshot));
    }

    const pairing = await meetingNotesPairing(host, seeded.mindId, programId, {
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.model ? { model: options.model } : {}),
    });
    if (pairing.requestModel) modelUsed = pairing.requestModel;
    else if (pairing.defaultModel) modelUsed ??= pairing.defaultModel;

    const wireStartIdx = (await readJsonl<RawWireEntry>(wireOut)).length;
    const turn = await runMeetingNotesTurn({
      host,
      mindId: seeded.mindId,
      pairing,
      words: spec.words,
      templateId: spec.templateId,
      timeoutMs,
    });
    const { errors, finishedAtMs, firstWordsMs, firstDraftMs, landedResultMs } = turn;
    const t0 = turn.startedAtMs;
    const activeConversationId = turn.conversationId;
    const activeTurnId = turn.turnId;
    if (turn.model) modelUsed = turn.model;
    const wallSec = Math.round(((finishedAtMs - t0) / 1000) * 100) / 100;
    let snapshot = await host.readMindSnapshot(seeded.mindId);
    let hadPendingProposal = false;
    let noteAcceptMs: number | undefined;
    if (snapshot) {
      const accept = buildAcceptProposalsUpdate(snapshot);
      if (accept) {
        hadPendingProposal = true;
        const a0 = Date.now();
        await host.applyMindUpdate(seeded.mindId, accept);
        noteAcceptMs = Date.now() - a0;
        snapshot = await host.readMindSnapshot(seeded.mindId);
      }
    }
    const inspected = snapshot
      ? inspectTemplateNote(snapshot)
      : {
          headings: [] as string[],
          citations: 0,
          allText: "",
          nonHeadingBlocks: [] as string[],
          hasUserTable: false,
          hasUserPicture: false,
          hasUserCodeBlock: false,
        };
    const grounded = options.conversationFiles
      ? groundedTemplateFacts(inspected.nonHeadingBlocks) > 0
      : inspected.citations > 0;
    if (options.conversationFiles && !grounded) {
      errors.push("No fact of the Transcript written into the Note.");
    } else if (!grounded) {
      errors.push("No citations written into the Note.");
    }

    if (spec.id === "no-template" && snapshot) {
      case1Snapshot = snapshot;
      case1Headings = inspected.headings;
    }

    const allWire = await readJsonl<RawWireEntry>(wireOut);
    const wireSummary = summarizeWire(allWire.slice(wireStartIdx));
    const traceDetails = await readTraceDetails(runDataDir, activeConversationId, activeTurnId);
    const proposalCount =
      traceDetails.proposeCalls > 0 ? traceDetails.proposeCalls : hadPendingProposal ? 1 : 0;
    const refusedProposeCalls = traceDetails.refusedProposeCalls;
    const refusedAndCorrected = refusedProposeCalls > 0 && proposalCount > 0;

    let refill: RefillCheckResult | undefined;
    let existingUserBlocks: ExistingUserBlocksCheckResult | undefined;
    if (spec.fromCase1) {
      const userHeadingKept = inspected.headings.some((h) => h.trim() === USER_HEADING);
      const userHeadingLineKept = inspected.allText.includes(USER_HEADING_LINE);
      const userInlineSentenceKept = inspected.allText.includes(USER_INLINE_SENTENCE);
      const userTableKept = inspected.hasUserTable;
      const userPictureKept = inspected.hasUserPicture;
      const userCodeBlockKept = inspected.hasUserCodeBlock;

      const expectedSet = new Set(spec.expectedHeadings.map((h) => h.trim().toLowerCase()));
      const writtenCounts = new Map<string, number>();
      for (const h of inspected.headings) {
        const key = h.trim().toLowerCase();
        writtenCounts.set(key, (writtenCounts.get(key) ?? 0) + 1);
      }
      const staleEarlierHeadings =
        spec.expectedHeadings.length > 0
          ? case1Headings.filter((h) => {
              const key = h.trim().toLowerCase();
              return (
                key !== USER_HEADING.toLowerCase() &&
                !expectedSet.has(key) &&
                (writtenCounts.get(key) ?? 0) > 0
              );
            })
          : case1Headings.filter((h) => {
              const key = h.trim().toLowerCase();
              return key !== USER_HEADING.toLowerCase() && (writtenCounts.get(key) ?? 0) > 1;
            });

      const duplicateSentences = findDuplicateSentences(inspected.nonHeadingBlocks);
      const templateHeadingsInOrder =
        spec.expectedHeadings.length > 0
          ? checkHeadingsInOrder(inspected.headings, spec.expectedHeadings)
          : null;

      refill = {
        userHeadingKept,
        userHeadingLineKept,
        userInlineSentenceKept,
        userTableKept,
        userPictureKept,
        userCodeBlockKept,
        staleEarlierHeadings,
        duplicateSentences,
        templateHeadingsInOrder,
      };

      if (!userHeadingKept) errors.push(`User heading dropped: "${USER_HEADING}"`);
      if (!userHeadingLineKept)
        errors.push(`User line under heading dropped: "${USER_HEADING_LINE}"`);
      if (!userInlineSentenceKept) {
        errors.push(`User sentence inside AI section dropped: "${USER_INLINE_SENTENCE}"`);
      }
      if (!userTableKept) errors.push(`User table dropped: "${USER_TABLE_CELL}"`);
      if (!userPictureKept) errors.push(`User picture dropped: "${USER_PICTURE_ALT}"`);
      if (!userCodeBlockKept) errors.push(`User code block dropped: "${USER_CODE_SNIPPET}"`);
      if (staleEarlierHeadings.length > 0) {
        errors.push(`Earlier headings still present: ${staleEarlierHeadings.join(", ")}`);
      }
      if (duplicateSentences.length > 0) {
        errors.push(`Duplicate sentences (${duplicateSentences.length}): ${duplicateSentences[0]}`);
      }
      if (templateHeadingsInOrder === false) {
        errors.push(
          `Template headings missing or out of order (expected ${spec.expectedHeadings.join(" -> ")})`,
        );
      }
      if (proposalCount !== 1) {
        errors.push(`Expected 1 proposed change call (one Undo), got ${proposalCount}`);
      }
    } else if (spec.seedUserBlocks) {
      const userTableKept = inspected.hasUserTable;
      const userTypedLineKept = inspected.allText.includes(CASE6_TYPED_LINE);
      existingUserBlocks = { userTableKept, userTypedLineKept };
      if (!userTableKept) errors.push(`User table dropped: "${USER_TABLE_CELL}"`);
      if (!userTypedLineKept) errors.push(`User typed line dropped: "${CASE6_TYPED_LINE}"`);
      if (proposalCount !== 1) {
        errors.push(`Expected 1 proposed change call (one Undo), got ${proposalCount}`);
      }
    } else if (
      spec.expectedHeadings.length > 0 &&
      !checkHeadingsInOrder(inspected.headings, spec.expectedHeadings)
    ) {
      errors.push(
        `Template headings missing or out of order (expected ${spec.expectedHeadings.join(" -> ")})`,
      );
    }

    const isAcp = programId === "custom-acp" || PROGRAM_SPECS[programId].acpArgs.length > 0;
    const turnWire = (allWire.slice(wireStartIdx) as unknown as WireEvent[]).filter(
      (ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50,
    );
    const profile = isAcp
      ? buildRequestProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "meeting-templates",
          label: spec.label,
          startedAtMs: t0,
          finishedAtMs,
          firstWordsMs,
          firstDraftMs,
          landedResultMs,
          wireEvents: turnWire,
          traceEvents: traceDetails.traceEvents,
          ...(noteAcceptMs !== undefined && { noteAcceptMs }),
          noteSummary: grounded ? "yes" : "no",
          checkCounts: null,
          errors,
        })
      : undefined;

    runs.push({
      id: spec.id,
      label: spec.label,
      templateName: spec.templateName,
      expectedHeadings: spec.expectedHeadings,
      headingsWritten: inspected.headings,
      citationCount: inspected.citations,
      proposalCount,
      refusedProposeCalls,
      refusedAndCorrected,
      wallSec,
      aiRequests: Math.max(wireSummary.aiRequests, errors.length === 0 ? 1 : 0),
      promptSent: traceDetails.promptSent ?? wireSummary.promptSent,
      ...(profile && { profile }),
      ...(refill && { refill }),
      ...(existingUserBlocks && { existingUserBlocks }),
      errors,
    });
  }

  return {
    program: programId,
    title: programTitle,
    model: modelUsed,
    mode: options.mode ?? null,
    host: hostKind,
    dryRun,
    startedAt,
    finishedAt: new Date().toISOString(),
    transcriptLines: [...SEEDED_TRANSCRIPT_ME, ...SEEDED_TRANSCRIPT_THEM],
    runs,
  };
}

export function renderMeetingTemplatesMarkdown(report: MeetingTemplatesReport): string {
  const lines: string[] = [
    `# Meeting Templates Profile — ${report.title}`,
    "",
    `- Program: \`${report.program}\`${report.model ? ` (model: \`${report.model}\`)` : ""}`,
    `- Mode: ${report.mode ?? "default"} · Host: ${report.host} · Dry-run: ${report.dryRun ? "yes" : "no"}`,
    `- Seeded Transcript lines: ${report.transcriptLines.length}`,
    "",
    "| Run | Template | Expected headings | Headings written | Citations | Proposed changes | Seconds | AI requests | Errors |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const run of report.runs) {
    const expected = run.expectedHeadings.length > 0 ? run.expectedHeadings.join(", ") : "—";
    const written = run.headingsWritten.length > 0 ? run.headingsWritten.join(", ") : "—";
    const errs = run.errors.length > 0 ? run.errors.join("; ") : "none";
    lines.push(
      `| ${run.label} | ${run.templateName ?? "none"} | ${expected} | ${written} | ${run.citationCount} | ${run.proposalCount} | ${run.wallSec.toFixed(2)}s | ${run.aiRequests} | ${errs} |`,
    );
  }

  const refillRuns = report.runs.filter((run) => run.refill !== undefined);
  if (refillRuns.length > 0) {
    lines.push(
      "",
      "## Refill checks (Cases 4–5)",
      "",
      "| Run | User heading | User line | User sentence | Table | Picture | Code block | Refused & corrected | Stale headings | Duplicates | Headings & order | Citations | Proposals | Seconds |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | --- | ---: | ---: | ---: |",
    );
    for (const run of refillRuns) {
      const r = run.refill;
      if (!r) continue;
      const yn = (ok: boolean) => (ok ? "yes" : "no");
      const stale = r.staleEarlierHeadings.length > 0 ? r.staleEarlierHeadings.join(", ") : "none";
      const orderText =
        r.templateHeadingsInOrder === null
          ? run.headingsWritten.join(" → ") || "—"
          : `${r.templateHeadingsInOrder ? "ok" : "WRONG"} (${run.headingsWritten.join(" → ")})`;
      lines.push(
        `| ${run.label} | ${yn(r.userHeadingKept)} | ${yn(r.userHeadingLineKept)} | ${yn(r.userInlineSentenceKept)} | ${yn(r.userTableKept)} | ${yn(r.userPictureKept)} | ${yn(r.userCodeBlockKept)} | ${yn(run.refusedAndCorrected)} (${run.refusedProposeCalls}) | ${stale} | ${r.duplicateSentences.length} | ${orderText} | ${run.citationCount} | ${run.proposalCount} | ${run.wallSec.toFixed(2)}s |`,
      );
    }
  }

  const case6Runs = report.runs.filter((run) => run.existingUserBlocks !== undefined);
  if (case6Runs.length > 0) {
    lines.push(
      "",
      "## First Write notes over existing User blocks (Case 6)",
      "",
      "| Run | Table kept | Typed line kept | Refused & corrected | Citations | Proposals | Seconds |",
      "| --- | --- | --- | --- | ---: | ---: | ---: |",
    );
    for (const run of case6Runs) {
      const c = run.existingUserBlocks;
      if (!c) continue;
      const yn = (ok: boolean) => (ok ? "yes" : "no");
      lines.push(
        `| ${run.label} | ${yn(c.userTableKept)} | ${yn(c.userTypedLineKept)} | ${yn(run.refusedAndCorrected)} (${run.refusedProposeCalls}) | ${run.citationCount} | ${run.proposalCount} | ${run.wallSec.toFixed(2)}s |`,
      );
    }
  }

  const stretchProfiles = report.runs
    .map((run) => run.profile)
    .filter((p): p is RequestProfile => p !== undefined);
  if (stretchProfiles.length > 0) {
    lines.push(
      ...renderPerStretchSummaryMarkdown(stretchProfiles),
      ...renderPerRequestStretchTablesMarkdown(stretchProfiles, { showModePrefix: false }),
    );
  }

  lines.push("", "## Prompts sent", "");
  for (const run of report.runs) {
    lines.push(`### ${run.label}`, "", "```text", run.promptSent ?? "(not captured)", "```", "");
  }
  return lines.join("\n");
}
