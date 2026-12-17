import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import * as Y from "yjs";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { createElement } from "../../src/core/answers/blocks";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { decideProposals } from "../../src/shared/proposals";
import { connectLegacyAgent } from "./agents";
import { startLiveAgentMeeting } from "./liveAgentMeeting";
import { until } from "./transcription";

type Summarize = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;
export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
export type MeetingCore = Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"];

/** The User's own AI as the scripted stand-in drives it: its Tools, called over MCP. */
export interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  }>;
}

/** The User's own AI, scripted by `act` for each run it is asked for. */
export function ownAi(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async run(request) {
      runs.push(request);
      request.started?.();
      return act((await connectLegacyAgent(request.server)) as unknown as Agent, request);
    },
  };
  return { adapter, runs };
}

export function turnsOf(core: MeetingCore) {
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (turn) => turns.push(turn));
  return {
    turns,
    ended: (turnId?: string) =>
      vi.waitFor(() => {
        const end = turns.find(
          (turn) => turn.state !== "working" && (turnId === undefined || turn.turnId === turnId),
        );
        if (!end) throw new Error("Still working.");
        return end;
      }),
  };
}

/** A Meeting recorded and stopped whose notes the User's own AI writes. */
export async function stoppedOwnAiMeeting(adapter: OwnAiRunner, lines: string[]) {
  const started = await startLiveAgentMeeting(vi.fn<Summarize>(), false, lines, "claude-code", {
    ownAi: adapter,
  });
  await started.core.updateAgent(started.pairing.id, { propose: true });
  started.push(4500);
  await until(started.core, started.meeting.id, (state) => state.lines >= 1);
  await started.core.stopMeeting(started.meeting.id);
  await until(
    started.core,
    started.meeting.id,
    (state) => state.state === "saved" && !!state.documentId,
  );
  await vi.waitFor(async () => {
    const current = (await started.core.listMeetings())[0];
    if (current?.fill?.state !== "own-ai") throw new Error("Not on the own AI yet.");
  });
  return started;
}

/** The Note's Blocks as Yjs XML, for what is in it. */
export async function noteXml(core: MeetingCore, mindId: string): Promise<string> {
  const [snapshot] = await core.readMindContents([mindId]);
  if (!snapshot) throw new Error("Expected the Note's contents.");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, snapshot.state);
  const xml = doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
  doc.destroy();
  return xml;
}

/** Changes the Note's Blocks as the editor does, sending only what changed. */
async function editNote(
  core: MeetingCore,
  mindId: string,
  edit: (blocks: Y.XmlFragment) => void,
): Promise<void> {
  const [snapshot] = await core.readMindContents([mindId]);
  if (!snapshot) throw new Error("Expected the Note's contents.");
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot.state);
    const before = Y.encodeStateVector(doc);
    doc.transact(() => edit(doc.getXmlFragment(MIND_CONTENT_FIELD)));
    await core.applyMindUpdate(mindId, Y.encodeStateAsUpdate(doc, before));
  } finally {
    doc.destroy();
  }
}

/** Types a paragraph of the User's own at the Note's end, as the editor sends it. */
export function typeLine(core: MeetingCore, mindId: string, text: string): Promise<void> {
  return editNote(core, mindId, (blocks) =>
    blocks.insert(blocks.length, [
      createElement({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text }],
      }),
    ]),
  );
}

/** The User presses Reject on every change waiting in the Note. */
export function rejectWaiting(core: MeetingCore, mindId: string): Promise<void> {
  return editNote(core, mindId, (blocks) => {
    decideProposals(blocks, () => true, "reject");
  });
}
