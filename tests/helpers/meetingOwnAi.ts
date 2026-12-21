import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import * as Y from "yjs";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { createElement } from "../../src/core/answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  type NoteTurnEvent,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import {
  decideProposals,
  readProposalAttribute,
  resolveProposals,
} from "../../src/shared/proposals";
import { connectLegacyAgent } from "./agents";
import type { TestAdapters } from "./core";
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
export async function stoppedOwnAiMeeting(
  adapter: OwnAiRunner,
  lines: string[],
  more: TestAdapters = {},
) {
  const started = await startLiveAgentMeeting(vi.fn<Summarize>(), false, lines, "claude-code", {
    ownAi: adapter,
    ...more,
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
export async function editNote(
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

/** The User presses Accept on the changes waiting in the Note, only the one that reads `reading` when given. */
export function acceptWaiting(core: MeetingCore, mindId: string, reading?: string): Promise<void> {
  return editNote(core, mindId, (blocks) => {
    const card = reading
      ? blocks
          .toArray()
          .find((each) => each instanceof Y.XmlElement && each.toString().includes(reading))
      : undefined;
    const id =
      card instanceof Y.XmlElement
        ? readProposalAttribute(card.getAttribute(PROPOSAL_ATTRIBUTE))?.id
        : undefined;
    if (reading && !id) throw new Error(`No change waiting reads “${reading}”.`);
    decideProposals(blocks, (proposal) => !id || proposal.id === id, "accept");
  });
}

/**
 * The window's Accept of every waiting change, in its three steps: the changes set aside, the Note
 * written as accepting them makes it, then the Accept counted, each step reaching the core on its own.
 */
export async function acceptAsTheWindow(core: MeetingCore, mindId: string): Promise<void> {
  const [snapshot] = await core.readMindContents([mindId]);
  if (!snapshot) throw new Error("Expected the Note's contents.");
  const accepted = new Y.Doc();
  try {
    Y.applyUpdate(accepted, snapshot.state);
    const resolved = resolveProposals(
      accepted.getXmlFragment(MIND_CONTENT_FIELD),
      () => true,
      "accept",
    );
    const written = accepted.getXmlFragment(MIND_CONTENT_FIELD).toArray();
    await editNote(core, mindId, (blocks) => {
      resolveProposals(blocks, () => true, "reject");
    });
    await editNote(core, mindId, (blocks) => {
      blocks.delete(0, blocks.length);
      blocks.insert(
        0,
        written.flatMap((each) =>
          each instanceof Y.XmlElement || each instanceof Y.XmlText ? [each.clone()] : [],
        ),
      );
    });
    await editNote(core, mindId, (blocks) => {
      const requests = blocks.doc?.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD);
      for (const request of new Set(resolved.map((each) => each.request))) {
        const made = requests?.get(request);
        if (typeof made !== "object" || made === null) continue;
        const before = (made as { accepted?: unknown }).accepted;
        requests?.set(request, {
          ...made,
          accepted: (typeof before === "number" ? before : 0) + 1,
        });
      }
    });
  } finally {
    accepted.destroy();
  }
}

/** The User types `words` at the end of the first Block that reads `reading`. */
export function typeInto(
  core: MeetingCore,
  mindId: string,
  reading: string,
  words: string,
): Promise<void> {
  return editNote(core, mindId, (blocks) => {
    const find = (parent: Y.XmlFragment | Y.XmlElement): Y.XmlText | null => {
      for (const child of parent.toArray()) {
        if (child instanceof Y.XmlText && child.toString().includes(reading)) return child;
        if (child instanceof Y.XmlElement) {
          const found = find(child);
          if (found) return found;
        }
      }
      return null;
    };
    const text = find(blocks);
    if (!text) throw new Error(`No Block reads “${reading}”.`);
    // As the editor types: without the AI's mark of the words before.
    text.insert(text.length, words, { [GENERATED_MARK]: null });
  });
}

export type Note = { markdown: string; version: string };
export type Write = (propose: (changes: unknown[]) => Promise<void>, note: Note) => Promise<void>;

export const WRITE_NOTES = { kind: "meeting-notes", templateId: null } as const;

/** The `¶` name read_mind gives the paragraph that reads `words`. */
export const nameOf = (note: Note, words: string) => {
  const line = note.markdown.split("\n").find((each) => each.includes(words));
  const name = line?.match(/¶\d+/)?.[0];
  if (!name) throw new Error(`No paragraph reads “${words}”:\n${note.markdown}`);
  return name;
};

/** The User's own AI: each press writes as `next` says; a Check marks the budget line Not found. */
export function scriptedAi() {
  const state: { next: Write[]; checkWaits?: Promise<void> } = { next: [] };
  const runner = ownAi(async (agent: Agent, request) => {
    const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
    if (request.tools?.includes("report_check")) {
      const given = (await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }))
        .structuredContent as { task: string; sentences: { n: number; text: string }[] };
      await state.checkWaits;
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: given.task,
          results: given.sentences.map((each) => ({
            n: each.n,
            verdict: each.text.includes("budget") ? "not found" : "nothing to check",
          })),
        },
      });
      return { kind: "finished", reply: "" } as const;
    }
    const write = state.next.shift();
    if (!write) throw new Error("No press expected.");
    const read = await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
    const note = read.structuredContent as Note;
    await write(async (changes) => {
      const wrote = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: note.version, changes },
      });
      expect(wrote.isError ?? false, wrote.content?.[0]?.text).toBe(false);
    }, note);
    return { kind: "finished", reply: "Done." } as const;
  });
  return Object.assign(state, { runner });
}

/** A press of Write notes; what it wrote applied at once unless it `waits` for Accept. */
export async function press(core: MeetingCore, mindId: string, waits = false, templateId?: string) {
  const watch = turnsOf(core);
  const purpose = templateId ? { kind: "meeting-notes" as const, templateId } : WRITE_NOTES;
  const started = await core.askInNote({ mindId, words: "Write the notes", purpose });
  if (started.kind !== "started") throw new Error(`Not started: ${started.kind}`);
  const end = await watch.ended(started.turnId);
  expect(end.state).toBe("landed");
  const requests = [...new Set(end.applied.map((each) => each.request))];
  if (!waits) await core.applyAskedChanges({ answerId: end.turnId, mindId, requests });
}
