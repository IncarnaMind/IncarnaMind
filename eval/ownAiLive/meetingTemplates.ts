/**
 * `meeting-templates` shape for `npm run eval:live:profile` (#4270):
 *
 * Seeds one meeting Transcript and writes the notes three times against that same Transcript:
 *   1. No template (`templateId: null`)
 *   2. Built-in Team sync template (`meeting-team`: Progress, Decisions, Blockers, Next steps with owners)
 *   3. Custom User template (`customer-review`: Customer priorities, Open commitments, Risks)
 *
 * Reports per run: headings written, citation count, elapsed seconds, AI requests, and the exact
 * prompt sent to the program. Dry-runs completely offline against the stand-in in CI.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import {
  type AgentClientId,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
} from "../../src/core/api";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { buildAcceptProposalsUpdate } from "./noteInspect";

const SEEDED_TRANSCRIPT_ME: readonly string[] = [
  "Progress update: we finished the Rotterdam warehouse cold-storage retrofit on Tuesday and cut refrigeration power draw by 18 percent.",
  "Decision: we will move the Q4 partner launch from November 10 to November 18 so QA finishes regression testing.",
  "Blocker: the payment provider's compliance sign-off is still pending and blocks merchant onboarding in Germany.",
  "Next step: Maya will confirm the revised compliance sign-off date with the payment provider by Friday afternoon.",
];

const SEEDED_TRANSCRIPT_THEM: readonly string[] = [
  "Customer priority: Acme Retail needs guaranteed 24-hour customs clearance at Rotterdam before signing the renewal.",
  "Open commitment: we promised to send Acme Retail the updated service-level schedule by Wednesday at 5 PM.",
  "Risk: if German onboarding slips past November 25, two enterprise pilots will defer until Q1.",
  "Also, Ben will share the updated QA checklist with the release team tomorrow morning.",
];

const CUSTOM_TEMPLATE_STEPS = [
  "## Sections",
  "",
  "- Customer priorities",
  "- Open commitments",
  "- Risks",
].join("\n");

export interface MeetingTemplateRunResult {
  id: "no-template" | "team-sync" | "custom-template";
  label: string;
  templateName: string | null;
  expectedHeadings: string[];
  headingsWritten: string[];
  citationCount: number;
  wallSec: number;
  aiRequests: number;
  promptSent: string | null;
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

function inspectTemplateNote(snapshot: MindContentSnapshot): {
  headings: string[];
  citations: number;
} {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, snapshot.state);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const headings: string[] = [];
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
          if (level >= 2) {
            const text = extractTextFromElement(child);
            if (text) headings.push(text);
          }
        }
        walk(child);
      }
    }
  };
  walk(blocks);
  doc.destroy();
  return { headings, citations };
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

async function readTracePrompt(
  runDataDir: string,
  conversationId: string | null,
  turnId: string | null,
): Promise<string | null> {
  if (!conversationId || !turnId) return null;
  const tracePath = join(runDataDir, "request-traces", conversationId, `${turnId}.jsonl`);
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const events = await readJsonl<Record<string, unknown>>(tracePath);
    for (const ev of events) {
      if (ev.event === "program.send") {
        const fromSend = extractTraceSendPrompt(ev.data);
        if (fromSend) return fromSend;
      }
      if (typeof ev.prompt === "string" && ev.prompt.trim()) return ev.prompt;
      if (typeof ev.userPrompt === "string" && ev.userPrompt.trim()) return ev.userPrompt;
    }
    if (events.some((ev) => ev.event === "end")) break;
    await delay(25);
  }
  return null;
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
  }> = [
    {
      id: "no-template",
      label: "No template (default)",
      templateId: null,
      templateName: null,
      words: "Write the notes from the call",
      expectedHeadings: [],
    },
    {
      id: "team-sync",
      label: "Built-in template: Team sync",
      templateId: teamSkill.id,
      templateName: "meeting-team",
      words: "Write the notes from the call using the “Team sync” template",
      expectedHeadings: ["Progress", "Decisions", "Blockers", "Next steps with owners"],
    },
    {
      id: "custom-template",
      label: "Custom template: customer-review",
      templateId: customSkill.id,
      templateName: "customer-review",
      words: "Write the notes from the call using the “customer-review” template",
      expectedHeadings: ["Customer priorities", "Open commitments", "Risks"],
    },
  ];

  const runs: MeetingTemplateRunResult[] = [];
  let modelUsed: string | null = options.model ?? null;
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;

  for (const spec of specs) {
    const seeded = await host.seedStoppedMeeting({
      folderId,
      lines: SEEDED_TRANSCRIPT_ME,
      theirLines: SEEDED_TRANSCRIPT_THEM,
    });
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
    if (snapshot) {
      const accept = buildAcceptProposalsUpdate(snapshot);
      if (accept) {
        await host.applyMindUpdate(seeded.mindId, accept);
        snapshot = await host.readMindSnapshot(seeded.mindId);
      }
    }
    const inspected = snapshot
      ? inspectTemplateNote(snapshot)
      : { headings: [] as string[], citations: 0 };
    if (inspected.citations === 0) errors.push("No citations written into the Note.");

    const allWire = await readJsonl<RawWireEntry>(wireOut);
    const wireSummary = summarizeWire(allWire.slice(wireStartIdx));
    const tracePrompt = await readTracePrompt(runDataDir, activeConversationId, activeTurnId);

    runs.push({
      id: spec.id,
      label: spec.label,
      templateName: spec.templateName,
      expectedHeadings: spec.expectedHeadings,
      headingsWritten: inspected.headings,
      citationCount: inspected.citations,
      wallSec,
      aiRequests: Math.max(wireSummary.aiRequests, errors.length === 0 ? 1 : 0),
      promptSent: tracePrompt ?? wireSummary.promptSent,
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
    "| Run | Template | Expected headings | Headings written | Citations | Seconds | AI requests | Errors |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
  ];
  for (const run of report.runs) {
    const expected = run.expectedHeadings.length > 0 ? run.expectedHeadings.join(", ") : "—";
    const written = run.headingsWritten.length > 0 ? run.headingsWritten.join(", ") : "—";
    const errs = run.errors.length > 0 ? run.errors.join("; ") : "none";
    lines.push(
      `| ${run.label} | ${run.templateName ?? "none"} | ${expected} | ${written} | ${run.citationCount} | ${run.wallSec.toFixed(2)}s | ${run.aiRequests} | ${errs} |`,
    );
  }
  lines.push("", "## Prompts sent", "");
  for (const run of report.runs) {
    lines.push(`### ${run.label}`, "", "```text", run.promptSent ?? "(not captured)", "```", "");
  }
  return lines.join("\n");
}
