/** A Note checked from its own conversation, on a program the test plays (#4138). */
import { expect, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type {
  NoteStep,
  NoteTurnEvent,
  NoteTurnStepsEvent,
  OwnAiCheckEnd,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { note, writeMind } from "./minds";

export interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

export const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

export interface Gate {
  reached(): void;
  open(): void;
  at: Promise<void>;
  shut: Promise<void>;
}

export function gate(): Gate {
  let reached: () => void = () => undefined;
  let open: () => void = () => undefined;
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { reached: () => reached(), open: () => open(), at, shut };
}

interface Harbour {
  /** What the Documents and the Note are asked by. */
  about: string;
  s1: string;
  s2: string;
  s3: string;
  s2Edited: string;
}

export const HARBOUR: Record<Language, Harbour> = {
  en: {
    about: "Berth",
    s1: "Berth 1 handled 120 vessels in 2026.",
    s2: "Berth 2 handled 80 vessels in 2026.",
    s3: "Berth 3 handled 60 vessels in 2026.",
    s2Edited: "Berth 2 handled 85 vessels in 2026.",
  },
  "zh-CN": {
    about: "泊位",
    s1: "一号泊位在 2026 年停靠了 120 艘船。",
    s2: "二号泊位在 2026 年停靠了 80 艘船。",
    s3: "三号泊位在 2026 年停靠了 60 艘船。",
    s2Edited: "二号泊位在 2026 年停靠了 85 艘船。",
  },
};

export function makeRunner(
  handle: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  extra?: Partial<OwnAiRunner>,
): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await handle(agent, request);
      } finally {
        await agent.close();
      }
    },
    ...extra,
  };
}

/** Judges what the log says word for word Supported, and finds nothing to check in the rest. */
export async function judgeAllSentences(
  agent: Agent,
  mindId: string,
  judgedTexts: string[],
  beforeReport?: () => Promise<void>,
  about = HARBOUR.en.about,
): Promise<void> {
  const drawn = structured<{
    task: string;
    sentences: { n: number; text: string }[];
  }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
  if (drawn.sentences.length === 0) return;

  const found = structured<{ passages?: { passageId?: string; text?: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: about } }),
  );
  const passages = found.passages ?? [];
  let task = drawn.task;
  let sentences = drawn.sentences;
  while (sentences.length > 0) {
    if (beforeReport) await beforeReport();
    const results = await Promise.all(
      sentences.map(async (sentence) => {
        judgedTexts.push(sentence.text);
        const match = passages.find((p) => p.text?.includes(sentence.text));
        if (!match?.passageId) return { n: sentence.n, verdict: "nothing to check" };
        const cited = structured<{ citations?: { cite?: string }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: match.passageId, quote: sentence.text }] },
          }),
        );
        const handle = cited.citations?.[0]?.cite;
        return { n: sentence.n, verdict: "supported", cites: handle ? [handle] : [] };
      }),
    );
    const rep = structured<{ task?: string; sentences?: typeof drawn.sentences }>(
      await agent.callTool({
        name: "report_check",
        arguments: { mindId, task, results },
      }),
    );
    if (!rep.task || !rep.sentences?.length) break;
    task = rep.task;
    sentences = rep.sentences;
  }
}

export const checkStepOf = (steps: readonly NoteStep[]) =>
  steps.find(
    (step): step is Extract<NoteStep, { kind: "call" }> =>
      step.kind === "call" && step.tool === "check_this_note",
  );

export async function setupHarbour(
  ownAi: OwnAiRunner,
  opts?: { checkWaitMs?: number; clients?: ("claude-code" | "codex")[]; language?: Language },
) {
  const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
    ownAi,
    ownAiCheckMs: 30_000,
    ...(opts?.checkWaitMs !== undefined && { agentCheckWaitMs: opts.checkWaitMs }),
  });
  onTestFinished(() => core.close());
  await core.setAgentsEnabled(true);
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });

  const language = opts?.language ?? "en";
  await core.updateSettings({ user: { language } });
  const text = HARBOUR[language];

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const srcDir = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      srcDir,
      "Log.md",
      ["# Log", text.s1, text.s2, text.s3, text.s2Edited].join("\n\n"),
    ),
  ]);
  if (!doc) throw new Error("Document did not ingest.");
  await core.assignDocumentGroup(doc.id, folder.id);

  const pairings: Record<string, { id: string; name: string }> = {};
  for (const client of opts?.clients ?? ["claude-code"]) {
    const name = client === "codex" ? "Codex" : "Claude Code";
    const { pairing } = await core.connectAgent({
      name,
      client,
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    pairings[client] = pairing;
  }

  const mind = await core.createMind({ title: "Harbour brief", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(text.s1), note(text.s2), note(text.s3)]);
  await client.settled();

  const events: NoteTurnEvent[] = [];
  const stepEvents: NoteTurnStepsEvent[] = [];
  const checkEnds: OwnAiCheckEnd[] = [];
  core.on("agents.noteTurn", (ev) => events.push(ev));
  core.on("agents.noteTurnSteps", (ev) => stepEvents.push(ev));
  core.on("agents.ownCheck", (ev) => checkEnds.push(ev));

  return { core, dataDir, folder, mind, client, pairings, events, stepEvents, checkEnds };
}
