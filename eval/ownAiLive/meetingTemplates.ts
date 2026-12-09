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
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { createElement, nodeOf } from "../../src/core/answers/blocks";
import {
  type AgentClientId,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
} from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { buildAcceptProposalsUpdate } from "./noteInspect";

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

export interface RefillCheckResult {
  userHeadingKept: boolean;
  userHeadingLineKept: boolean;
  userInlineSentenceKept: boolean;
  staleEarlierHeadings: string[];
  duplicateSentences: string[];
  templateHeadingsInOrder: boolean | null;
}

export interface MeetingTemplateRunResult {
  id:
    | "no-template"
    | "team-sync"
    | "custom-template"
    | "refill-team-sync"
    | "fill-again-same-template";
  label: string;
  templateName: string | null;
  expectedHeadings: string[];
  headingsWritten: string[];
  citationCount: number;
  proposalCount: number;
  wallSec: number;
  aiRequests: number;
  promptSent: string | null;
  refill?: RefillCheckResult;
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

interface RawWireEntry {
  kind?: string;
  method?: string;
  args?: string[];
  numTurns?: number;
  messageId?: string;
  msg?: { id?: string; type?: string };
  params?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  text?: string;
  prompt?: string;
  promptText?: string;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readJsonl<T>(filePath: string): Promise<T[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      // ignore partial line
    }
  }
  return out;
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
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

function inspectTemplateNote(snapshot: MindContentSnapshot): {
  headings: string[];
  citations: number;
  allText: string;
  nonHeadingBlocks: string[];
} {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, snapshot.state);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const headings: string[] = [];
  const nonHeadingBlocks: string[] = [];
  const allBlocks: string[] = [];
  let citations = 0;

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
  return { headings, citations, allText: allBlocks.join("\n"), nonHeadingBlocks };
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

/**
 * Clones Case 1's finished notes (keeping `generated` marks and remapping Citation `documentId` to
 * the new meeting's Transcript) and inserts two plain User additions as a person would type them:
 * a User heading with one line under it, and one User sentence inside the first AI-written section.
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
      const userInline = makePlainUserBlock("paragraph", USER_INLINE_SENTENCE);

      const firstAiHeadingIdx = cloned.findIndex((el) => el.nodeName === "heading");
      const inlineAt = firstAiHeadingIdx >= 0 ? firstAiHeadingIdx + 1 : Math.min(1, cloned.length);
      cloned.splice(inlineAt, 0, userInline);

      const titleBlock = hasTitle ? [] : [makePlainUserBlock("heading", "Meeting notes review", 1)];
      targetBlocks.insert(keepStart, [...titleBlock, userHeading, userHeadingLine, ...cloned]);
    });
    return Y.encodeStateAsUpdate(targetDoc, before);
  } finally {
    case1Doc.destroy();
    targetDoc.destroy();
  }
}

function summarizeWire(entries: readonly RawWireEntry[]): {
  aiRequests: number;
  promptSent: string | null;
} {
  const assistantIds = new Set<string>();
  let assistantAnon = 0;
  let resultTurns = 0;
  let codexTurns = 0;
  let acpPrompts = 0;
  let spawns = 0;
  let promptSent: string | null = null;

  for (const entry of entries) {
    if (entry.kind === "proc.spawn" && Array.isArray(entry.args)) {
      if (!entry.args.includes("--version") && !entry.args.includes("auth")) spawns += 1;
    } else if (entry.kind === "claude.assistant") {
      const id = entry.messageId ?? entry.msg?.id;
      if (typeof id === "string" && id) assistantIds.add(id);
      else assistantAnon += 1;
    } else if (entry.kind === "claude.result" && typeof entry.numTurns === "number") {
      resultTurns += Math.max(1, entry.numTurns);
    } else if (
      entry.kind === "claude.user" &&
      typeof entry.prompt === "string" &&
      entry.prompt.trim()
    ) {
      promptSent = entry.prompt;
    } else if (entry.kind === "codex.turn") {
      codexTurns += 1;
    } else if (entry.kind === "request:session/prompt") {
      acpPrompts += 1;
      if (typeof entry.promptText === "string" && entry.promptText.trim()) {
        promptSent = entry.promptText;
      }
    } else if (typeof entry.prompt === "string" && entry.prompt.trim()) {
      promptSent = entry.prompt;
    } else if (typeof entry.text === "string" && entry.kind?.includes("stdin")) {
      promptSent = entry.text;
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
            : spawns;
  return { aiRequests, promptSent };
}

function extractTextBlocks(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const text = (item as Record<string, unknown>).text;
          if (typeof text === "string") return text;
        }
        return "";
      })
      .filter((part) => part.trim().length > 0);
    if (parts.length > 0) return parts.join("\n");
  }
  return null;
}

function extractTraceSendPrompt(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const direct = extractTextBlocks(obj.prompt);
  if (direct) return direct;
  const message = obj.message as Record<string, unknown> | undefined;
  const fromMessage = message ? extractTextBlocks(message.content) : null;
  if (fromMessage) return fromMessage;
  const params = obj.params as Record<string, unknown> | undefined;
  if (params) {
    return extractTextBlocks(params.prompt) ?? extractTextBlocks(params.input);
  }
  return null;
}

async function readTraceDetails(
  runDataDir: string,
  conversationId: string | null,
  turnId: string | null,
): Promise<{ promptSent: string | null; proposeCalls: number }> {
  if (!conversationId || !turnId) return { promptSent: null, proposeCalls: 0 };
  const tracePath = join(runDataDir, "request-traces", conversationId, `${turnId}.jsonl`);
  let events: Record<string, unknown>[] = [];
  for (let attempt = 0; attempt < 15; attempt += 1) {
    events = await readJsonl<Record<string, unknown>>(tracePath);
    if (events.some((ev) => ev.event === "end")) break;
    await delay(25);
  }
  let promptSent: string | null = null;
  let proposeEnds = 0;
  let proposeStarts = 0;
  for (const ev of events) {
    if (!promptSent) {
      if (ev.event === "program.send") {
        promptSent = extractTraceSendPrompt(ev.data);
      } else if (typeof ev.prompt === "string" && ev.prompt.trim()) {
        promptSent = ev.prompt;
      } else if (typeof ev.userPrompt === "string" && ev.userPrompt.trim()) {
        promptSent = ev.userPrompt;
      }
    }
    const data = ev.data as Record<string, unknown> | undefined;
    if (ev.event === "tool.end" && data?.name === "propose_changes" && data?.ok !== false) {
      proposeEnds += 1;
    } else if (ev.event === "tool.start" && data?.name === "propose_changes") {
      proposeStarts += 1;
    }
  }
  return { promptSent, proposeCalls: proposeEnds > 0 ? proposeEnds : proposeStarts };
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
      label: "4. Refill over existing notes + User edits: Team sync",
      templateId: teamSkill.id,
      templateName: "meeting-team",
      words: "Write the notes from the call using the “Team sync” template",
      expectedHeadings: ["Progress", "Decisions", "Blockers", "Next steps with owners"],
      fromCase1: true,
    },
    {
      id: "fill-again-same-template",
      label: "5. Fill in again (same template) over existing notes + User edits",
      templateId: null,
      templateName: null,
      words: "Write the notes from the call",
      expectedHeadings: [],
      fromCase1: true,
    },
  ];

  const runs: MeetingTemplateRunResult[] = [];
  let modelUsed: string | null = options.model ?? null;
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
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
    }

    const noteAgents = await host.listNoteAgents(seeded.mindId);
    const pairing = noteAgents.find((agent) => String(agent.client) === programId);
    if (!pairing) throw new Error(`Program "${programId}" unavailable in listNoteAgents.`);

    const modelInfo = await host.noteModels(seeded.mindId, null);
    if (noteMode !== undefined && options.mode !== undefined) {
      await applyVerifiedNoteMode(
        host,
        seeded.mindId,
        programId,
        options.mode,
        noteMode,
        modelInfo,
      );
    }
    let requestModel: string | undefined;
    if (options.model && programId !== "goose") {
      const matched = modelInfo.models.find(
        (m) => m.value === options.model || m.resolvedModel === options.model,
      );
      if (matched) {
        requestModel = matched.value;
        modelUsed = matched.value;
      }
    } else if (modelInfo.chosenModel) {
      modelUsed ??= modelInfo.chosenModel;
    }

    const wireStartIdx = (await readJsonl<RawWireEntry>(wireOut)).length;
    const t0 = Date.now();
    const errors: string[] = [];
    const answeredIds = new Set<string>();
    let activeTurnId: string | null = null;
    let activeConversationId: string | null = null;
    let resolveDone: (ev: NoteTurnEvent) => void = () => {};
    const donePromise = new Promise<NoteTurnEvent>((resolve) => {
      resolveDone = resolve;
    });
    const buffered: NoteTurnEvent[] = [];

    const answerQuestions = (ev: NoteTurnEvent) => {
      for (const q of ev.questions) {
        if (answeredIds.has(q.id)) continue;
        answeredIds.add(q.id);
        void host.answerInNote(ev.conversationId, q.id, chooseAllowOnce(q)).catch((err) => {
          errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    };
    const processEvent = (ev: NoteTurnEvent) => {
      if (ev.turnId !== activeTurnId) return;
      answerQuestions(ev);
      if (ev.state !== "working") resolveDone(ev);
    };
    const unsub = await host.onNoteTurn((ev) => {
      if (!activeTurnId) {
        if (!activeConversationId || ev.conversationId === activeConversationId) {
          answerQuestions(ev);
        }
        buffered.push(ev);
        return;
      }
      processEvent(ev);
    });

    try {
      const start = await host.askInNote({
        mindId: seeded.mindId,
        words: spec.words,
        pairingId: pairing.id,
        purpose: { kind: "meeting-notes", templateId: spec.templateId },
        ...(noteMode !== undefined ? { mode: noteMode } : {}),
        ...(requestModel ? { model: requestModel } : {}),
      });
      if (start.kind !== "started") {
        errors.push(`askInNote=${start.kind}`);
      } else {
        activeConversationId = start.conversationId;
        activeTurnId = start.turnId;
        for (const ev of buffered) processEvent(ev);
        buffered.length = 0;
        const nowEv = await host.noteTurnNow(start.conversationId);
        if (nowEv) processEvent(nowEv);
        let timerId: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          donePromise.then((value) => ({ status: "resolved" as const, value })),
          new Promise<{ status: "timeout" }>((resolve) => {
            timerId = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
          }),
        ]).finally(() => {
          if (timerId !== undefined) clearTimeout(timerId);
        });
        if (result.status === "timeout") {
          errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)}s`);
          await host.stopInNote(start.conversationId).catch(() => undefined);
        } else {
          if (result.value.model) modelUsed = result.value.model;
          if (result.value.state !== "landed") {
            errors.push(
              `state=${result.value.state}${result.value.problem ? ` (${result.value.problem})` : ""}`,
            );
          }
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      unsub();
    }

    const wallSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;
    let snapshot = await host.readMindSnapshot(seeded.mindId);
    let hadPendingProposal = false;
    if (snapshot) {
      const accept = buildAcceptProposalsUpdate(snapshot);
      if (accept) {
        hadPendingProposal = true;
        await host.applyMindUpdate(seeded.mindId, accept);
        snapshot = await host.readMindSnapshot(seeded.mindId);
      }
    }
    const inspected = snapshot
      ? inspectTemplateNote(snapshot)
      : { headings: [] as string[], citations: 0, allText: "", nonHeadingBlocks: [] as string[] };
    if (inspected.citations === 0) errors.push("No citations written into the Note.");

    if (spec.id === "no-template" && snapshot) {
      case1Snapshot = snapshot;
      case1Headings = inspected.headings;
    }

    const allWire = await readJsonl<RawWireEntry>(wireOut);
    const wireSummary = summarizeWire(allWire.slice(wireStartIdx));
    const traceDetails = await readTraceDetails(runDataDir, activeConversationId, activeTurnId);
    const proposalCount =
      traceDetails.proposeCalls > 0 ? traceDetails.proposeCalls : hadPendingProposal ? 1 : 0;

    let refill: RefillCheckResult | undefined;
    if (spec.fromCase1) {
      const userHeadingKept = inspected.headings.some((h) => h.trim() === USER_HEADING);
      const userHeadingLineKept = inspected.allText.includes(USER_HEADING_LINE);
      const userInlineSentenceKept = inspected.allText.includes(USER_INLINE_SENTENCE);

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
    } else if (
      spec.expectedHeadings.length > 0 &&
      !checkHeadingsInOrder(inspected.headings, spec.expectedHeadings)
    ) {
      errors.push(
        `Template headings missing or out of order (expected ${spec.expectedHeadings.join(" -> ")})`,
      );
    }

    runs.push({
      id: spec.id,
      label: spec.label,
      templateName: spec.templateName,
      expectedHeadings: spec.expectedHeadings,
      headingsWritten: inspected.headings,
      citationCount: inspected.citations,
      proposalCount,
      wallSec,
      aiRequests: Math.max(wireSummary.aiRequests, errors.length === 0 ? 1 : 0),
      promptSent: traceDetails.promptSent ?? wireSummary.promptSent,
      ...(refill && { refill }),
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
      "| Run | User heading kept | User line kept | User in-section sentence kept | Stale earlier headings | Duplicate sentences | Template headings & order | Citations | Proposed changes (bar: 1) | Seconds |",
      "| --- | --- | --- | --- | --- | ---: | --- | ---: | ---: | ---: |",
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
        `| ${run.label} | ${yn(r.userHeadingKept)} | ${yn(r.userHeadingLineKept)} | ${yn(r.userInlineSentenceKept)} | ${stale} | ${r.duplicateSentences.length} | ${orderText} | ${run.citationCount} | ${run.proposalCount} | ${run.wallSec.toFixed(2)}s |`,
      );
    }
  }

  lines.push("", "## Prompts sent", "");
  for (const run of report.runs) {
    lines.push(`### ${run.label}`, "", "```text", run.promptSent ?? "(not captured)", "```", "");
  }
  return lines.join("\n");
}
