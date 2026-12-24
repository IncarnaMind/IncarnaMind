/**
 * Meeting notes written by the User's own AI use the name in Settings › General on this computer:
 * the name isn't sent from Settings; a later request about the note sends it as part of the note's
 * text (#4864).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { MIND_CONTENT_FIELD, type NoteDraftEvent, type NoteTurnEvent } from "../../src/core/api";
import { USER_TOKEN } from "../../src/core/meetings/userName";
import type { NodeJSON } from "../../src/shared/blockJson";
import { translate } from "../../src/shared/i18n";
import { decideProposals } from "../../src/shared/proposals";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { startCore } from "../helpers/core";
import { paragraphsOf, part, unzip } from "../helpers/docx";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { until } from "../helpers/transcription";

const MONDAY = "I will send the draft on Monday.";
const FRIDAY = "We agreed to ship on Friday.";
type Summarize = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function ownAi(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs };
}

const meanwhileOf = (request: RunRequest) => {
  const sent: { id: string; prompt: string }[] = [];
  request.own?.meanwhile?.((id, prompt) =>
    sent.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
  );
  return sent;
};

function watchEvents(core: ReturnType<typeof startCore>) {
  const turns: NoteTurnEvent[] = [];
  const drafts: NoteDraftEvent[] = [];
  core.on("agents.noteTurn", (turn) => turns.push(turn));
  core.on("agents.noteDraft", (draft) => drafts.push(draft));
  return {
    turns,
    drafts,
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

const hasMark = (nodes: readonly NodeJSON[], markType: string): boolean =>
  nodes.some(
    (node) =>
      (node.marks ?? []).some((mark) => mark.type === markType) ||
      hasMark(node.content ?? [], markType),
  );

const boldTextContaining = (nodes: readonly NodeJSON[], text: string): boolean =>
  nodes.some(
    (node) =>
      (typeof node.text === "string" &&
        node.text.includes(text) &&
        (node.marks ?? []).some((mark) => mark.type === "bold")) ||
      boldTextContaining(node.content ?? [], text),
  );

const mathLatexes = (nodes: readonly NodeJSON[]): string[] =>
  nodes.flatMap((node) => {
    const own =
      (node.type === "inlineMath" || node.type === "blockMath") &&
      typeof node.attrs?.latex === "string"
        ? [node.attrs.latex]
        : [];
    return [...own, ...mathLatexes(node.content ?? [])];
  });

const yDocText = (bytes: Uint8Array): string => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  const content = doc.getXmlFragment(MIND_CONTENT_FIELD);
  return content.toString().replace(/<[^>]+>/g, "");
};

const docxText = (bytes: Uint8Array): string =>
  paragraphsOf(part(unzip(bytes), "word/document.xml"))
    .map((p) => p.text)
    .join("\n");

async function acceptAll(core: ReturnType<typeof startCore>, mindId: string): Promise<void> {
  const client = await connectToMind(core, mindId);
  client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"), "user");
  await client.settled();
}

async function startStoppedMeeting(
  runner: OwnAiRunner,
  authorName: string | null,
  userSpeaks = true,
) {
  const started = await startLiveAgentMeeting(
    vi.fn<Summarize>(),
    false,
    [MONDAY, FRIDAY],
    "claude-code",
    await ownAiWithFiles(runner, true),
  );
  await started.core.updateAgent(started.pairing.id, { propose: true });
  if (authorName !== null) {
    await started.core.updateSettings({ user: { authorName } });
  }
  started.push(4500);
  await until(started.core, started.meeting.id, (state) => state.lines >= 2);
  if (userSpeaks) await started.sayMine();
  await started.core.stopMeeting(started.meeting.id);
  await until(
    started.core,
    started.meeting.id,
    (state) => state.state === "saved" && !!state.documentId,
  );
  return started;
}

describe("own-AI meeting notes use the name in Settings (#4864)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4864: reply-writing replaces split {{me}} with Dana, spaces **{{me}}**会发 as "Dana 会发" with bold on Dana, leaves code untouched, never flashes a brace in the live draft, keeps the name out of the first prompt, and writes Dana into Note, History, Word export, and reply
  test("reply-writing replaces split placeholders, bolds Dana in **{{me}}**会发, leaves code alone, and never shows a brace in the live draft", async () => {
    const pieces = [
      "<<note ¶0+>>\n## Summary\n\n",
      "- ",
      "{",
      "{me}} will send ",
      "{{",
      "me}}'s draft, and we agreed on Friday.\n",
      "- 由",
      "{{m",
      "e}}负责，**",
      "{{me",
      "}}**会发草稿。\n",
      "- Keep `{{me}}` in code and ",
      "{{me}",
      "} outside.\n\n",
      "```ts\nconst raw = '{{me}}';\n```\n",
      "<</note>>\nDone — wrote {{",
      "me}}'s meeting notes.",
    ];
    const fullReply = pieces.join("");

    const runner = ownAi(async (_agent, request) => {
      let acc = "";
      for (const piece of pieces) {
        acc += piece;
        request.progress?.({ kind: "said", text: acc, delta: piece, partId: "p1" });
      }
      return { kind: "finished", reply: fullReply };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { drafts, turns, ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      expect(ask.kind).toBe("started");
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");

      const prompt = runner.runs[0]?.prompt ?? "";
      expect(prompt).toContain(USER_TOKEN);
      expect(prompt).toContain(`${USER_TOKEN}'s`);
      expect(prompt).toContain(`${USER_TOKEN}的`);
      expect(prompt).not.toContain("Dana");

      const draftDeltas = drafts.flatMap((event) =>
        event.kind === "delta" ? event.parts.map((p) => p.textDelta ?? "") : [],
      );
      const joinedDraft = draftDeltas.join("");
      expect(joinedDraft).toContain("Dana will send Dana's draft");
      expect(joinedDraft).toContain("Keep `{{me}}` in code and Dana outside.");
      expect(joinedDraft).toContain("const raw = '{{me}}';");
      for (const delta of draftDeltas) {
        expect(delta.replace("`{{me}}`", "").replace("'{{me}}'", "")).not.toContain("{");
      }
      for (const turn of turns) {
        expect(turn.reply ?? "").not.toContain("{");
      }

      const client = await connectToMind(started.core, started.meeting.mindId);
      const doc = readMind(client);
      const docJson = doc.toJSON() as { content?: NodeJSON[] };
      expect(doc.textContent).toContain("Dana will send Dana's draft, and we agreed on Friday.");
      expect(doc.textContent).toContain("由 Dana 负责，Dana 会发草稿。");
      expect(boldTextContaining(docJson.content ?? [], "Dana")).toBe(true);
      expect(doc.textContent).toContain("Keep {{me}} in code and Dana outside.");
      expect(doc.textContent).toContain("const raw = '{{me}}';");

      expect(finished.reply).toContain("Dana's meeting notes");
      expect(finished.reply).not.toContain("{{me}}");

      const exported = await started.core.exportMind(started.meeting.mindId, { format: "docx" });
      const wordText = docxText(exported.data);
      expect(wordText).toContain("Dana will send Dana's draft");
      expect(wordText).toContain("由 Dana 负责，Dana 会发草稿。");
      expect(wordText).toContain("const raw = '{{me}}';");
      expect(
        wordText.replace("Keep {{me}} in code", "").replace("const raw = '{{me}}';", ""),
      ).not.toContain("{{me}}");

      const history = await started.core.listVersions({
        kind: "mind",
        id: started.meeting.mindId,
      });
      const latest = history.versions[0];
      if (!latest) throw new Error("Expected at least one Note version");
      const versionContent = await started.core.readVersionContent(
        { kind: "mind", id: started.meeting.mindId },
        latest.id,
      );
      if (versionContent.kind !== "mind") throw new Error("Expected mind version content");
      const snapshotText = yDocText(versionContent.snapshot);
      expect(snapshotText).toContain("Dana will send Dana's draft");
      expect(snapshotText).toContain("由 Dana 负责，Dana 会发草稿。");
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: an unmatched backtick in an earlier list item or table row never suppresses {{me}} replacement in later items or rows, across reply-writing, reply text, and direct propose_changes
  test("stray backtick in a list or table still replaces {{me}} in Note, reply, and propose_changes", async () => {
    const listText = [
      "- Press ` to open the console",
      "- {{me}} will send the draft",
      "- Robin books the room for {{me}}",
    ].join("\n");
    const tableText = [
      "| Task | Owner |",
      "| --- | --- |",
      "| Press ` to open | Robin |",
      "| Send draft | {{me}} |",
      "| Book room | {{me}} |",
    ].join("\n");

    let runNo = 0;
    const runner = ownAi(async (agent, request) => {
      runNo += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      if (runNo === 1) {
        const reply = `<<note ¶0+>>\n${listText}\n\n${tableText}\n<</note>>\n${listText}\n\n${tableText}`;
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      }
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            version: read.version,
            changes: [{ paragraph: "¶end+", text: `${listText}\n\n${tableText}` }],
          },
        }),
      );
      return { kind: "finished", reply: `Proposed:\n${listText}\n\n${tableText}` };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(started.core);
      const first = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const firstEnd = await ended(first.kind === "started" ? first.turnId : undefined);
      expect(firstEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      expect(firstEnd.reply).toContain("- Dana will send the draft");
      expect(firstEnd.reply).toContain("- Robin books the room for Dana");
      expect(firstEnd.reply).toContain("| Send draft | Dana |");
      expect(firstEnd.reply).toContain("| Book room | Dana |");
      expect(firstEnd.reply).not.toContain("{{me}}");

      const firstClient = await connectToMind(started.core, started.meeting.mindId);
      const firstText = readMind(firstClient).textContent;
      expect(firstText).toContain("Dana will send the draft");
      expect(firstText).toContain("Robin books the room for Dana");
      expect(firstText).toContain("Send draftDana");
      expect(firstText).not.toContain("{{me}}");

      // Second turn via direct propose_changes into the same conversation.
      const second = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Add the checklist and table again.",
      });
      const secondEnd = await ended(second.kind === "started" ? second.turnId : undefined);
      expect(secondEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const secondClient = await connectToMind(started.core, started.meeting.mindId);
      const secondText = readMind(secondClient).textContent;
      expect(secondText.match(/Dana will send the draft/g)?.length).toBe(2);
      expect(secondText.match(/Robin books the room for Dana/g)?.length).toBe(2);
      expect(secondText).not.toContain("{{me}}");
      expect(secondEnd.reply).toContain("- Dana will send the draft");
      expect(secondEnd.reply).toContain("| Send draft | Dana |");
      expect(secondEnd.reply).not.toContain("{{me}}");
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: inline and block math formulas containing _{me} stay untouched in both the Note and the reply while {{me}} beside them becomes Dana
  test("math formulas $x_{me}$ and $$\\nm_{me} = 9.1\\n$$ stay as written in Note and reply", async () => {
    const body = [
      "The rate is $x_{me}$ and {{me}} confirmed it.",
      "",
      "$$",
      "m_{me} = 9.1",
      "$$",
    ].join("\n");
    const runner = ownAi(async (_agent, request) => {
      const reply = `<<note ¶0+>>\n${body}\n<</note>>\n${body}`;
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
      return { kind: "finished", reply };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const client = await connectToMind(started.core, started.meeting.mindId);
      const doc = readMind(client);
      const docJson = doc.toJSON() as { content?: NodeJSON[] };
      expect(doc.textContent).toContain("Dana confirmed it.");
      expect(doc.textContent).not.toContain("{{me}}");
      expect(mathLatexes(docJson.content ?? [])).toEqual(["x_{me}", "m_{me} = 9.1"]);

      expect(finished.reply).toContain("The rate is $x_{me}$ and Dana confirmed it.");
      expect(finished.reply).toContain("$$\nm_{me} = 9.1\n$$");
      expect(finished.reply).not.toContain("x_Dana");
      expect(finished.reply).not.toContain("m_Dana");
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: once a conversation has told the AI {{me}}, later requests of any kind, Send now, create_mind, requests after a restart, and a cleared Settings name all keep naming the User
  test("conversation keeps naming the User across follow-ups, Send now, create_mind, restart, and cleared Settings name", async () => {
    let createdMindId = "";
    let waitForSendNow = () => {};
    const sendNowReached = new Promise<void>((resolve) => {
      waitForSendNow = resolve;
    });
    let releaseSendNow = () => {};
    const sendNowGate = new Promise<void>((resolve) => {
      releaseSendNow = resolve;
    });

    let runCount = 0;
    const runner = ownAi(async (agent, request) => {
      runCount += 1;
      if (runCount === 1) {
        const firstReply =
          "<<note ¶0+>>\n- {{me}} will send the draft.\n<</note>>\nWrote {{me}}'s notes.";
        request.progress?.({ kind: "said", text: firstReply, delta: firstReply, partId: "p1" });
        waitForSendNow();
        await sendNowGate;
        let taken: { id: string; prompt: string }[] = [];
        await vi.waitFor(() => {
          taken = meanwhileOf(request);
          expect(taken).toHaveLength(1);
        });
        request.progress?.({ kind: "answered", end: { kind: "finished", reply: firstReply } });
        const [next] = taken;
        if (next) request.progress?.({ kind: "taken", id: next.id });
        const sendNowReply =
          "<<note ¶end+>>\n- {{me}} also books the room (Send now).\n<</note>>\nAdded {{me}} via Send now.";
        request.progress?.({ kind: "said", text: sendNowReply, delta: sendNowReply, partId: "p2" });
        return { kind: "finished", reply: sendNowReply };
      }
      if (runCount === 2) {
        const made = structured<{ mindId: string; title: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "{{me}}'s follow-up",
              markdown:
                "# {{me}}'s follow-up\n\n- {{me}} books the room.\n- **{{me}}**会发\n- Rate $x_{me}$ and `{{me}}`.",
            },
          }),
        );
        expect(made.title).toBe("{{me}}'s follow-up");
        createdMindId = made.mindId;
        const reply =
          "<<note ¶end+>>\n- {{me}} also books the room (follow-up).\n<</note>>\nAdded {{me}} and made {{me}}'s follow-up.";
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p3" });
        return { kind: "finished", reply };
      }
      return { kind: "finished", reply: "Unexpected run." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    let reopened: ReturnType<typeof startCore> | null = null;
    try {
      const { ended } = watchEvents(started.core);
      const first = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") throw new Error("Expected started");
      await sendNowReached;

      // Send now into the running Write notes turn.
      const sentNow = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Add that I also book the room",
      });
      expect(sentNow.kind).toBe("sent");
      if (sentNow.kind !== "sent") throw new Error("Expected sent");
      await started.core.sendNowInNote(first.conversationId, sentNow.turnId);
      releaseSendNow();

      const firstEnd = await ended(first.turnId);
      const sendNowEnd = await ended(sentNow.turnId);
      expect(firstEnd.state).toBe("landed");
      expect(firstEnd.reply).toBe("Wrote Dana's notes.");
      expect(sendNowEnd.state).toBe("landed");
      expect(sendNowEnd.reply).toBe("Added Dana via Send now.");
      await acceptAll(started.core, started.meeting.mindId);

      // Regular follow-up + create_mind in the same conversation.
      const followUp = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Add that I also book the room",
      });
      expect(followUp.kind).toBe("started");
      const followUpEnd = await ended(followUp.kind === "started" ? followUp.turnId : undefined);
      expect(followUpEnd.state).toBe("landed");
      expect(followUpEnd.reply).toBe("Added Dana and made Dana's follow-up.");
      const createStep = followUpEnd.steps.find(
        (step) => step.kind === "call" && step.tool === "create_mind",
      );
      expect(createStep && createStep.kind === "call" ? createStep.summary : "").toBe(
        "Dana's follow-up",
      );
      await acceptAll(started.core, started.meeting.mindId);

      const mainClient = await connectToMind(started.core, started.meeting.mindId);
      const mainText = readMind(mainClient).textContent;
      expect(mainText).toContain("Dana will send the draft.");
      expect(mainText).toContain("Dana also books the room (Send now).");
      expect(mainText).toContain("Dana also books the room (follow-up).");
      expect(mainText).not.toContain("{{me}}");

      // Check the Note created by create_mind.
      expect(createdMindId).not.toBe("");
      const minds = await started.core.listMinds();
      const createdMind = minds.find((m) => m.id === createdMindId);
      expect(createdMind?.title || createdMind?.autoTitle).toBe("Dana's follow-up");
      const createdClient = await connectToMind(started.core, createdMindId);
      const createdDoc = readMind(createdClient);
      const createdJson = createdDoc.toJSON() as { content?: NodeJSON[] };
      expect(createdDoc.textContent).toContain("Dana books the room.");
      expect(createdDoc.textContent).toContain("Dana 会发");
      expect(boldTextContaining(createdJson.content ?? [], "Dana")).toBe(true);
      expect(createdDoc.textContent).toContain("{{me}}");
      expect(mathLatexes(createdJson.content ?? [])).toEqual(["x_{me}"]);

      // Close and reopen the app on the same data folder (restart).
      started.core.close();

      let restartRun = 0;
      const runnerAfterRestart = ownAi(async (_agent, request) => {
        restartRun += 1;
        if (restartRun === 1) {
          const reply =
            "<<note ¶end+>>\n- {{me}} also books the room (after restart).\n<</note>>\nAdded {{me}} after restart.";
          request.progress?.({ kind: "said", text: reply, delta: reply, partId: "r1" });
          return { kind: "finished", reply };
        }
        const reply =
          "<<note ¶end+>>\n- {{me}} books the room; 由{{me}}跟进。\n<</note>>\nCleared: {{me}} / 由{{me}}跟进。";
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "r2" });
        return { kind: "finished", reply };
      });
      reopened = startCore(started.dir, {
        ...started.adapters,
        agents: await agentsAdapter(started.dir),
        ...(await ownAiWithFiles(runnerAfterRestart.adapter, true)),
      });
      const after = watchEvents(reopened);

      const afterRestart = await reopened.askInNote({
        mindId: started.meeting.mindId,
        words: "Add that I also book the room",
      });
      expect(afterRestart.kind).toBe("started");
      const afterRestartEnd = await after.ended(
        afterRestart.kind === "started" ? afterRestart.turnId : undefined,
      );
      expect(afterRestartEnd.state).toBe("landed");
      expect(afterRestartEnd.reply).toBe("Added Dana after restart.");
      await acceptAll(reopened, started.meeting.mindId);

      // Clear Settings name -> falls back to "me" in English and "我" beside Chinese.
      await reopened.updateSettings({ user: { authorName: null } });
      const afterClear = await reopened.askInNote({
        mindId: started.meeting.mindId,
        words: "Add one more line.",
      });
      expect(afterClear.kind).toBe("started");
      const afterClearEnd = await after.ended(
        afterClear.kind === "started" ? afterClear.turnId : undefined,
      );
      expect(afterClearEnd.state).toBe("landed");
      expect(afterClearEnd.reply).toBe("Cleared: me / 由我跟进。");
      await acceptAll(reopened, started.meeting.mindId);

      const finalClient = await connectToMind(reopened, started.meeting.mindId);
      const finalText = readMind(finalClient).textContent;
      expect(finalText).toContain("Dana also books the room (after restart).");
      expect(finalText).toContain("me books the room; 由我跟进。");
      expect(finalText).not.toContain("{{me}}");
    } finally {
      reopened?.close();
      started.core.close();
    }
  });

  // protects=#4864: a step starting or updating mid-placeholder never splits or flushes {{m into the Note or live reply
  test("a step starting mid-placeholder keeps Note at Robin asks Dana first, reply only Done., and live reply free of {{m", async () => {
    const runner = ownAi(async (_agent, request) => {
      // An already-started own step (like reading the transcript before writing) receives an update mid-placeholder.
      request.progress?.({
        kind: "own",
        id: "step-read-1",
        state: "going",
        action: { kind: "read", value: "Transcript.md" },
      });
      const first = "<<note ¶0+>>\n- Robin asks {{m";
      request.progress?.({ kind: "said", text: first, delta: first, partId: "p1" });
      request.progress?.({
        kind: "own",
        id: "step-read-1",
        state: "going",
        action: { kind: "read", value: "Transcript.md" },
      });
      request.progress?.({ kind: "thinking", text: "checking speaker" });
      const rest = "e}} first\n<</note>>\nDone.";
      const full = `${first}${rest}`;
      request.progress?.({ kind: "said", text: full, delta: rest, partId: "p1" });
      request.progress?.({
        kind: "own",
        id: "step-read-1",
        state: "done",
        action: { kind: "read", value: "Transcript.md" },
      });
      return { kind: "finished", reply: full };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { turns, drafts, ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const client = await connectToMind(started.core, started.meeting.mindId);
      expect(readMind(client).textContent).toContain("Robin asks Dana first");
      expect(finished.reply).toBe("Done.");
      for (const turn of turns) {
        expect(turn.reply ?? "").not.toContain("{{m");
        for (const step of turn.steps) {
          if (step.kind === "said") expect(step.text).not.toContain("{{m");
        }
      }
      for (const draft of drafts) {
        if (draft.kind === "delta") {
          for (const part of draft.parts) {
            expect(part.textDelta ?? "").not.toContain("{");
          }
        }
      }
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: direct propose_changes rewriting an existing paragraph replaces {{me}}, holds partial braces during draft streaming, and keeps Markdown-special names like A_B* literal
  test("propose_changes streaming preview and paragraph rewrite replace placeholders and keep A_B* literal", async () => {
    let callCount = 0;
    const runner = ownAi(async (agent, request) => {
      callCount += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      if (callCount === 1) {
        const initial = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: targetMindId, named: true },
          }),
        );
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: initial.version,
              changes: [{ paragraph: "¶1+", text: "Earlier meeting notes." }],
            },
          }),
        );
        return { kind: "finished", reply: "Wrote initial notes." };
      }
      const read = structured<{ mindId: string; version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      const draftPieces = [
        "{{",
        "m",
        "e}} will send ",
        "{{me",
        "}}'s draft; **{{",
        "me}}** owns the action.",
      ];
      for (let i = 0; i < draftPieces.length; i += 1) {
        request.progress?.({
          kind: "draft",
          callId: "pc-1",
          mindId: targetMindId,
          version: read.version,
          changes: [
            {
              index: 0,
              ...(i === 0 ? { paragraph: "¶2" } : {}),
              textDelta: draftPieces[i],
            },
          ],
        });
      }
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶2",
                text: "{{me}} will send {{me}}'s draft; **{{me}}** owns the action.",
              },
              {
                paragraph: "¶2+",
                text: "由{{me}}跟进，**{{me}}**会发更新，并保留 `{{me}}`。",
              },
            ],
          },
        }),
      );
      request.progress?.({ kind: "draftEnd", callId: "pc-1" });
      return { kind: "finished", reply: "Updated {{me}}'s notes." };
    });

    const started = await startStoppedMeeting(runner.adapter, "A_B*");
    try {
      const seedClient = await connectToMind(started.core, started.meeting.mindId);
      writeMind(seedClient, [
        {
          type: "paragraph",
          attrs: { id: "p-user" },
          content: [{ type: "text", text: "User live note stays intact." }],
        },
      ]);
      await seedClient.settled();

      const { drafts, ended } = watchEvents(started.core);
      const seedAsk = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(seedAsk.kind === "started" ? seedAsk.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);
      drafts.length = 0;

      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const draftDeltas = drafts.flatMap((event) =>
        event.kind === "delta" ? event.parts.map((p) => p.textDelta ?? "") : [],
      );
      const draftNodes = markdownToBlocks(draftDeltas.join(""), { streaming: false });
      const draftPlain = (nodes: readonly NodeJSON[]): string =>
        nodes
          .map((n) => (typeof n.text === "string" ? n.text : draftPlain(n.content ?? [])))
          .join("");
      expect(draftPlain(draftNodes)).toContain("A_B* will send A_B*'s draft");
      expect(hasMark(draftNodes, "italic")).toBe(false);
      for (const delta of draftDeltas) {
        expect(delta).not.toContain("{");
      }

      const landedClient = await connectToMind(started.core, started.meeting.mindId);
      const doc = readMind(landedClient);
      expect(doc.textContent).toContain("A_B* will send A_B*'s draft; A_B* owns the action.");
      expect(doc.textContent).toContain("由 A_B*跟进，A_B*会发更新，并保留 {{me}}。");
      expect(doc.textContent).not.toContain("\\*");
      expect(doc.textContent).not.toContain("\\_");
      const docJson = doc.toJSON() as { content?: NodeJSON[] };
      expect(hasMark(docJson.content ?? [], "italic")).toBe(false);
      expect(boldTextContaining(docJson.content ?? [], "A_B*")).toBe(true);
      const renderedReply = replyBlocks(finished.reply, []);
      expect(draftPlain(renderedReply)).toBe("Updated A_B*'s notes.");
      expect(hasMark(renderedReply, "italic")).toBe(false);
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: a conversation with no meeting-notes request, and one with no name set, keep main's prompt, reply, and Note unchanged with {{me}}, {user}, and $x_{me}$
  test("no meeting-notes request and no name set keep prompt, reply, and Note as on main with {{me}}, {user}, and $x_{me}$", async () => {
    const sample = "Tokens {{me}}, {user}, and $x_{me}$ stay verbatim.";
    const runner = ownAi(async (_agent, request) => {
      if (request.prompt.includes("Explain tokens")) {
        const reply = `<<note ¶end+>>\n${sample}\n<</note>>\n${sample}`;
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      }
      const reply = `<<note ¶0+>>\nI will send the draft. ${sample}\n<</note>>\nDone: ${sample}`;
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
      return { kind: "finished", reply };
    });

    // 1. Meeting-notes conversation with no name set.
    const unnamed = await startStoppedMeeting(runner.adapter, null);
    try {
      const { ended } = watchEvents(unnamed.core);
      const firstAsk = await unnamed.core.askInNote({
        mindId: unnamed.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const firstEnd = await ended(firstAsk.kind === "started" ? firstAsk.turnId : undefined);
      expect(firstEnd.state).toBe("landed");
      await acceptAll(unnamed.core, unnamed.meeting.mindId);

      const unnamedPrompt = runner.runs[0]?.prompt ?? "";
      expect(unnamedPrompt).toContain(
        "“Me” is the User, who reads these notes: write them in the first person (I, my; 我)",
      );
      expect(unnamedPrompt).not.toContain(USER_TOKEN);
      expect(firstEnd.reply).toBe(`Done: ${sample}`);

      const firstClient = await connectToMind(unnamed.core, unnamed.meeting.mindId);
      const firstDoc = readMind(firstClient);
      expect(firstDoc.textContent).toContain("Tokens {{me}}, {user}, and ");
      expect(mathLatexes((firstDoc.toJSON() as { content?: NodeJSON[] }).content ?? [])).toEqual([
        "x_{me}",
      ]);

      // Even after setting a name later, this conversation never told the AI {{me}}.
      await unnamed.core.updateSettings({ user: { authorName: "Dana" } });
      const secondAsk = await unnamed.core.askInNote({
        mindId: unnamed.meeting.mindId,
        words: "Explain tokens",
      });
      const secondEnd = await ended(secondAsk.kind === "started" ? secondAsk.turnId : undefined);
      expect(secondEnd.state).toBe("landed");
      expect(secondEnd.reply).toBe(sample);
      await acceptAll(unnamed.core, unnamed.meeting.mindId);

      const secondClient = await connectToMind(unnamed.core, unnamed.meeting.mindId);
      expect(readMind(secondClient).textContent).not.toContain("Dana");
    } finally {
      unnamed.core.close();
    }

    // 2. Conversation with a name set from the start, but no meeting-notes request.
    const namedNoMeeting = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(namedNoMeeting.core);
      const regularAsk = await namedNoMeeting.core.askInNote({
        mindId: namedNoMeeting.meeting.mindId,
        words: "Explain tokens",
      });
      const regularEnd = await ended(regularAsk.kind === "started" ? regularAsk.turnId : undefined);
      expect(regularEnd.state).toBe("landed");
      expect(regularEnd.reply).toBe(sample);
      await acceptAll(namedNoMeeting.core, namedNoMeeting.meeting.mindId);

      const client = await connectToMind(namedNoMeeting.core, namedNoMeeting.meeting.mindId);
      const doc = readMind(client);
      expect(doc.textContent).toContain("Tokens {{me}}, {user}, and ");
      expect(doc.textContent).not.toContain("Dana");
      expect(mathLatexes((doc.toJSON() as { content?: NodeJSON[] }).content ?? [])).toEqual([
        "x_{me}",
      ]);
    } finally {
      namedNoMeeting.core.close();
    }
  });

  // protects=#4864: braced words already in the Note stay untouched in rewrites and new blocks in both Write notes and follow-ups, and outside Write notes only exact {{me}} (spaces inside allowed) is replaced
  test("User's own braces stay untouched and non-Write-notes turns replace only exact {{me}}", async () => {
    let runNo = 0;
    const runner = ownAi(async (agent, request) => {
      runNo += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      if (runNo === 1) {
        // Write notes on a Note that already holds "Dear {{user}}, welcom to {{me}}."
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: read.version,
              changes: [
                { paragraph: "¶1+", text: "Added {{me}}, {{user}}, and {me} in Write notes." },
              ],
            },
          }),
        );
        return { kind: "finished", reply: "Added notes while keeping {{user}} and {{me}}." };
      }
      if (runNo === 2) {
        // Follow-up turn on the same Note: fixes the typo in ¶1 and adds a new block.
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: read.version,
              changes: [
                { paragraph: "¶1", text: "Dear {{user}}, welcome to {{me}}." },
                { paragraph: "¶end+", text: "Follow-up keeps {{me}} and {{user}}." },
              ],
            },
          }),
        );
        return { kind: "finished", reply: "Fixed typo in {{user}} and {{me}}." };
      }
      if (runNo === 3) {
        // Second Write notes turn rewriting an AI-written block (¶2) on the same Note.
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: read.version,
              changes: [
                { paragraph: "¶2", text: "Rewritten {{me}}, {{user}}, and {me} in Write notes." },
              ],
            },
          }),
        );
        return { kind: "finished", reply: "Rewrote notes." };
      }
      return { kind: "finished", reply: "Done." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const seedClient = await connectToMind(started.core, started.meeting.mindId);
      writeMind(seedClient, [
        {
          type: "paragraph",
          attrs: { id: "p-braces" },
          content: [{ type: "text", text: "Dear {{user}}, welcom to {{me}}." }],
        },
      ]);
      await seedClient.settled();

      const { ended } = watchEvents(started.core);
      const first = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const firstEnd = await ended(first.kind === "started" ? first.turnId : undefined);
      expect(firstEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const afterFirst = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(afterFirst.textContent).toContain("Dear {{user}}, welcom to {{me}}.");
      expect(afterFirst.textContent).toContain("Added {{me}}, {{user}}, and Dana in Write notes.");

      const second = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Fix the typo.",
      });
      const secondEnd = await ended(second.kind === "started" ? second.turnId : undefined);
      expect(secondEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const afterSecond = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(afterSecond.textContent).toContain("Dear {{user}}, welcome to {{me}}.");
      expect(afterSecond.textContent).toContain("Follow-up keeps {{me}} and {{user}}.");

      const third = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const thirdEnd = await ended(third.kind === "started" ? third.turnId : undefined);
      expect(thirdEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const afterThird = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(afterThird.textContent).toContain("Dear {{user}}, welcome to {{me}}.");
      expect(afterThird.textContent).toContain(
        "Rewritten {{me}}, {{user}}, and Dana in Write notes.",
      );
    } finally {
      started.core.close();
    }

    // Outside Write notes on a clean Note: only exact {{me}} (spaces inside allowed) is replaced.
    let cleanRun = 0;
    const cleanRunner = ownAi(async (agent, request) => {
      cleanRun += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      if (cleanRun === 1) {
        const reply = "<<note ¶0+>>\n- {{me}} owns the draft.\n<</note>>\nWrote notes.";
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      }
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶end+",
                text: "Exact {{me}} and {{ me }}; keep {me}, {user}, {{user}}, {{用户}}.",
              },
            ],
          },
        }),
      );
      return {
        kind: "finished",
        reply: "Reply {{me}} and {{ me }}; keep {me}, {user}, {{user}}, {{用户}}.",
      };
    });

    const clean = await startStoppedMeeting(cleanRunner.adapter, "Dana");
    try {
      const { ended } = watchEvents(clean.core);
      const w = await clean.core.askInNote({
        mindId: clean.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(w.kind === "started" ? w.turnId : undefined);
      await acceptAll(clean.core, clean.meeting.mindId);

      const f = await clean.core.askInNote({
        mindId: clean.meeting.mindId,
        words: "Add template examples.",
      });
      const fEnd = await ended(f.kind === "started" ? f.turnId : undefined);
      expect(fEnd.state).toBe("landed");
      await acceptAll(clean.core, clean.meeting.mindId);

      const cleanDoc = readMind(await connectToMind(clean.core, clean.meeting.mindId));
      expect(cleanDoc.textContent).toContain(
        "Exact Dana and Dana; keep {me}, {user}, {{user}}, {{用户}}.",
      );
      expect(fEnd.reply).toBe("Reply Dana and Dana; keep {me}, {user}, {{user}}, {{用户}}.");
    } finally {
      clean.core.close();
    }
  });

  // protects=#4864: raw Markdown replacement in block rewrites, live drafts, and replies skips closed code spans, fences, formulas, and link addresses while naming prose and link labels
  test("code spans, fences, formulas, and link addresses stay intact in block rewrites, live drafts, and replies", async () => {
    let runNo = 0;
    const rewrittenLine =
      "{{me}} checked `{{me}}`, $x + {{me}} + 1$, [{{me}}'s doc](https://example.com/{{me}}), and <https://example.com/{{me}}>.";
    const fencedReply = [
      rewrittenLine,
      "```ts",
      "const who = '{{me}}';",
      "```",
      "$$",
      "{{me}} = 1",
      "$$",
    ].join("\n");

    const runner = ownAi(async (agent, request) => {
      runNo += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      if (runNo === 1) {
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              changes: [{ paragraph: "¶0+", text: "Initial line to rewrite." }],
            },
          }),
        );
        return { kind: "finished", reply: "Initial draft." };
      }
      if (runNo === 2) {
        request.progress?.({
          kind: "draft",
          callId: "d-raw",
          mindId: targetMindId,
          version: read.version,
          changes: [{ index: 0, paragraph: "¶1", textDelta: rewrittenLine }],
        });
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: read.version,
              changes: [{ paragraph: "¶1", text: rewrittenLine }],
            },
          }),
        );
        request.progress?.({ kind: "draftEnd", callId: "d-raw" });
        request.progress?.({
          kind: "said",
          text: "Step for {{me}} and `{{me}}`.",
          delta: "Step for {{me}} and `{{me}}`.",
          partId: "s1",
        });
        return { kind: "finished", reply: fencedReply };
      }
      return { kind: "finished", reply: "Done." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { drafts, ended } = watchEvents(started.core);
      const seedAsk = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(seedAsk.kind === "started" ? seedAsk.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);
      drafts.length = 0;

      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Update the first line with references.",
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const expectedLine =
        "Dana checked `{{me}}`, $x + {{me}} + 1$, [Dana's doc](https://example.com/{{me}}), and <https://example.com/{{me}}>.";
      const draftText = drafts
        .flatMap((event) =>
          event.kind === "delta" ? event.parts.map((p) => p.textDelta ?? "") : [],
        )
        .join("");
      expect(draftText).toBe(expectedLine);

      expect(finished.reply).toBe(
        [expectedLine, "```ts", "const who = '{{me}}';", "```", "$$", "{{me}} = 1", "$$"].join(
          "\n",
        ),
      );
      const saidStep = finished.steps.find((step) => step.kind === "said");
      expect(saidStep && saidStep.kind === "said" ? saidStep.text : "").toBe(
        "Step for Dana and `{{me}}`.",
      );

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      const inlineMaths: string[] = [];
      const collect = (node: {
        type?: string;
        attrs?: Record<string, unknown>;
        content?: unknown[];
      }) => {
        if (node.type === "inlineMath" && typeof node.attrs?.latex === "string") {
          inlineMaths.push(node.attrs.latex);
        }
        for (const child of node.content ?? []) {
          if (child && typeof child === "object") collect(child as typeof node);
        }
      };
      collect(doc.toJSON());
      expect(inlineMaths).toEqual(["x + {{me}} + 1"]);
      expect(doc.textContent).toContain("Dana checked `{{me}}`, ");
      expect(doc.textContent).toContain(
        "[Dana's doc](https://example.com/{{me}}), and <https://example.com/{{me}}>.",
      );
      const copiedMarkdown = Buffer.from(
        (await started.core.exportMind(started.meeting.mindId, { format: "markdown" })).data,
      ).toString("utf8");
      expect(copiedMarkdown).toContain("$x + {{me}} + 1$");
      expect(copiedMarkdown).toContain("Dana checked");
      expect(copiedMarkdown).toContain("https://example.com/{{me}}");
    } finally {
      started.core.close();
    }
  });

  // protects=#3602: a Transcript where nobody is “Me” never tells the AI who the User is, so it can't take somebody in the room for them; fails_when=the request still explains “Me”, or tells the name's placeholder
  test.each([null, "Dana"])(
    "a Transcript with no line of the User's says nothing of who they are (name %s)",
    async (name) => {
      const runner = ownAi(async () => ({ kind: "finished", reply: "Done." }));
      const started = await startStoppedMeeting(runner.adapter, name, false);
      try {
        const { ended } = watchEvents(started.core);
        const ask = await started.core.askInNote({
          mindId: started.meeting.mindId,
          words: translate("en", "meetings.foot.writeNotesRequest"),
          purpose: { kind: "meeting-notes" },
        });
        await ended(ask.kind === "started" ? ask.turnId : undefined);
        const prompt = runner.runs[0]?.prompt ?? "";
        expect(prompt).toContain("numbered speakers (Speaker 2, 发言人 2) are unnamed");
        expect(prompt).not.toContain("“Me”");
        expect(prompt).not.toContain("first person");
        expect(prompt).not.toContain(USER_TOKEN);
      } finally {
        started.core.close();
      }
    },
  );

  // protects=#4864: Chinese names take no space next to Western punctuation or emphasis marks (* _ ~), and Dana gets a space outside matching emphasis marks or before **负责**
  test("Chinese and Latin name spacing matches zh-CN rules in Note and reply", async () => {
    const zhBody = [
      "{{me}}'s draft",
      "Owner: {{me}}.",
      "({{me}})",
      "**{{me}}**：负责报价",
      "由**{{me}}**负责",
    ].join("\n\n");
    const zhRunner = ownAi(async (_agent, request) => {
      const reply = `<<note ¶0+>>\n${zhBody}\n<</note>>\n${zhBody}`;
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
      return { kind: "finished", reply };
    });

    const zhStarted = await startStoppedMeeting(zhRunner.adapter, "林安");
    try {
      const { ended } = watchEvents(zhStarted.core);
      const ask = await zhStarted.core.askInNote({
        mindId: zhStarted.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(zhStarted.core, zhStarted.meeting.mindId);

      const expectedReply = [
        "林安's draft",
        "Owner: 林安.",
        "(林安)",
        "**林安**：负责报价",
        "由**林安**负责",
      ].join("\n\n");
      expect(finished.reply).toBe(expectedReply);

      const doc = readMind(await connectToMind(zhStarted.core, zhStarted.meeting.mindId));
      expect(doc.textContent).toContain("林安's draft");
      expect(doc.textContent).toContain("Owner: 林安.");
      expect(doc.textContent).toContain("(林安)");
      expect(doc.textContent).toContain("林安：负责报价");
      expect(doc.textContent).toContain("由林安负责");
      expect(doc.textContent).not.toContain("林安 's");
      expect(doc.textContent).not.toContain("林安 .");
      expect(doc.textContent).not.toContain("( 林安");
    } finally {
      zhStarted.core.close();
    }

    const enBody = "{{me}}**负责**";
    const enRunner = ownAi(async (_agent, request) => {
      const reply = `<<note ¶0+>>\n${enBody}\n<</note>>\n${enBody}`;
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
      return { kind: "finished", reply };
    });

    const enStarted = await startStoppedMeeting(enRunner.adapter, "Dana");
    try {
      const { ended } = watchEvents(enStarted.core);
      const ask = await enStarted.core.askInNote({
        mindId: enStarted.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(enStarted.core, enStarted.meeting.mindId);

      expect(finished.reply).toBe("Dana **负责**");
      const doc = readMind(await connectToMind(enStarted.core, enStarted.meeting.mindId));
      expect(doc.textContent).toContain("Dana 负责");
      expect(
        boldTextContaining((doc.toJSON() as { content?: NodeJSON[] }).content ?? [], "负责"),
      ).toBe(true);
    } finally {
      enStarted.core.close();
    }
  });

  // protects=#4864: picture alt text, the Note line for a picture that couldn't be added, and a chart's title go through the same User name replacement
  test("picture alt text, refused picture line, and chart title replace {{me}} with Dana", async () => {
    const tinyPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let refusedResult: { item: string; reason: string }[] = [];
    const runner = ownAi(async (agent, request) => {
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      const markdown = [
        `![{{me}}'s diagram](${tinyPng})`,
        "",
        "![{{me}}'s photo](https://example.com/photo.png)",
        "",
        "| Task | Hours |",
        "| --- | --- |",
        "| Draft | 4 |",
        "| Review | 2 |",
        "",
        "```chart",
        '{"kind":"bar","title":"{{me}}\'s hours"}',
        "```",
      ].join("\n");
      const proposed = structured<{ refused: { item: string; reason: string }[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            changes: [{ paragraph: "¶0+", text: markdown }],
          },
        }),
      );
      refusedResult = proposed.refused;
      return { kind: "finished", reply: "Added visuals." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      const nodes = (doc.toJSON() as { content?: NodeJSON[] }).content ?? [];
      const picture = nodes.find((node) => node.type === "picture");
      const chart = nodes.find((node) => node.type === "chart");
      expect(picture?.attrs?.alt).toBe("Dana's diagram");
      expect(chart?.attrs?.title).toBe("Dana's hours");
      expect(doc.textContent).toContain("Dana's photo");
      expect(doc.textContent).not.toContain("{{me}}");
      expect(refusedResult.some((each) => each.item === "https://example.com/photo.png")).toBe(
        true,
      );
      expect(JSON.stringify(refusedResult)).not.toContain("Dana");
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: a Settings name containing paired * characters stays literal in a rewritten paragraph instead of turning into italic
  test("a name with * in it stays literal with no italic mark in a rewritten block", async () => {
    let runNo = 0;
    const runner = ownAi(async (agent, request) => {
      runNo += 1;
      const targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1];
      if (!targetMindId) throw new Error("Missing mindId in prompt");
      if (runNo === 1) {
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              changes: [{ paragraph: "¶0+", text: "Someone will send the draft on Monday." }],
            },
          }),
        );
        return { kind: "finished", reply: "Wrote draft." };
      }
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "{{me}} will send the draft on Monday." }],
          },
        }),
      );
      return { kind: "finished", reply: "Rewrote the owner." };
    });

    const started = await startStoppedMeeting(runner.adapter, "A*B*C");
    try {
      const { ended } = watchEvents(started.core);
      const seed = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(seed.kind === "started" ? seed.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);

      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Replace Someone with me.",
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      const nodes = (doc.toJSON() as { content?: NodeJSON[] }).content ?? [];
      expect(doc.textContent).toBe("A*B*C will send the draft on Monday.");
      expect(doc.textContent).not.toContain("\\*");
      expect(hasMark(nodes, "italic")).toBe(false);
    } finally {
      started.core.close();
    }
  });
});
