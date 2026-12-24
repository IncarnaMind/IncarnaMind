/**
 * Rare cases where meeting notes or replies still showed {{me}} or a wrong word for the User's
 * name (#4893): one test per acceptance box, through the core and the scripted AI.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import type { NoteDraftEvent, NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import type { NodeJSON } from "../../src/shared/blockJson";
import { translate } from "../../src/shared/i18n";
import { decideProposals } from "../../src/shared/proposals";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder } from "../helpers/core";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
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

function watchEvents(core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"]) {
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

function replayLiveDraftText(events: readonly NoteDraftEvent[]): string {
  const parts = new Map<number, string>();
  for (const event of events) {
    if (event.kind !== "delta") continue;
    for (const part of event.parts) {
      if (part.text !== undefined) parts.set(part.index, part.text);
      else if (part.textDelta !== undefined) {
        parts.set(part.index, (parts.get(part.index) ?? "") + part.textDelta);
      }
    }
  }
  return [...parts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join("\n");
}

const plainTextOf = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) => {
      if (typeof node.text === "string") return node.text;
      return plainTextOf(node.content ?? []);
    })
    .join("");

const hasMark = (nodes: readonly NodeJSON[], markType: string): boolean =>
  nodes.some(
    (node) =>
      (node.marks ?? []).some((mark) => mark.type === markType) ||
      hasMark(node.content ?? [], markType),
  );

async function acceptAll(
  core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"],
  mindId: string,
): Promise<void> {
  const client = await connectToMind(core, mindId);
  client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"), "user");
  await client.settled();
}

async function startStoppedMeeting(runner: OwnAiRunner, authorName: string | null) {
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const started = await startLiveAgentMeeting(
    vi.fn<Summarize>(),
    false,
    [MONDAY, FRIDAY],
    "claude-code",
    { ...(await ownAiWithFiles(runner, true)), canvasFiles },
  );
  await started.core.updateAgent(started.pairing.id, { propose: true });
  if (authorName !== null) {
    await started.core.updateSettings({ user: { authorName } });
  }
  started.push(4500);
  await until(started.core, started.meeting.id, (state) => state.lines >= 2);
  await started.sayMine();
  await started.core.stopMeeting(started.meeting.id);
  await until(
    started.core,
    started.meeting.id,
    (state) => state.state === "saved" && !!state.documentId,
  );
  return started;
}

describe("meeting notes User name rare cases (#4893)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // Box 1: Stop, failure, and taken-back/interrupted request mid-placeholder in EN and ZH across {, {{, {{m, {{me}.
  test("Stop, failure, and interrupted request mid-placeholder leave no partial brace in reply or steps (EN & ZH)", async () => {
    for (const { label, prefix, cut } of [
      { label: "en-stop-{", prefix: "Robin asks ", cut: "{" },
      { label: "en-stop-{{", prefix: "Robin asks ", cut: "{{" },
      { label: "en-fail-{{m", prefix: "Robin asks ", cut: "{{m" },
      { label: "zh-stop-{{me}", prefix: "由", cut: "{{me}" },
      { label: "zh-fail-{{m", prefix: "由", cut: "{{m" },
      { label: "en-taken-{{m", prefix: "Robin asks ", cut: "{{m" },
    ] as const) {
      let releaseRun = () => {};
      const runGate = new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
      let emitReached = () => {};
      const emitted = new Promise<void>((resolve) => {
        emitReached = resolve;
      });

      const runner = ownAi(async (_agent, request) => {
        const partial = `${prefix}${cut}`;
        request.progress?.({ kind: "said", text: partial, delta: partial, partId: "p1" });
        emitReached();
        if (label.includes("fail")) {
          if (label === "zh-fail-{{m") throw new Error("runner crashed mid-placeholder");
          return { kind: "failed", reason: "timeout" };
        }
        if (label.includes("taken")) {
          await runGate;
          let taken: { id: string; prompt: string }[] = [];
          await vi.waitFor(() => {
            taken = meanwhileOf(request);
            expect(taken).toHaveLength(1);
          });
          const [next] = taken;
          if (next) request.progress?.({ kind: "taken", id: next.id });
          const nextReply = "Done for {{me}}.";
          request.progress?.({ kind: "said", text: nextReply, delta: nextReply, partId: "p2" });
          return { kind: "finished", reply: nextReply };
        }
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: partial };
      });

      const started = await startStoppedMeeting(runner.adapter, "Dana");
      try {
        const { ended } = watchEvents(started.core);
        const ask = await started.core.askInNote({
          mindId: started.meeting.mindId,
          words: translate("en", "meetings.foot.writeNotesRequest"),
          purpose: { kind: "meeting-notes" },
        });
        expect(ask.kind, label).toBe("started");
        if (ask.kind !== "started") throw new Error("Expected started");
        await emitted;

        if (label.includes("stop")) {
          started.core.stopInNote(ask.conversationId);
        } else if (label.includes("taken")) {
          const second = await started.core.askInNote({
            mindId: started.meeting.mindId,
            words: "Finish it now",
          });
          expect(second.kind, label).toBe("sent");
          if (second.kind === "sent") {
            await started.core.sendNowInNote(ask.conversationId, second.turnId);
          }
          releaseRun();
        }

        const firstEnd = await ended(ask.turnId);
        expect(firstEnd.reply, `${label} reply`).not.toContain("{");
        for (const step of firstEnd.steps) {
          if (step.kind === "said") {
            expect(step.text, `${label} step`).not.toContain("{");
          }
        }
        const savedTurns = await started.core.noteConversation(ask.conversationId);
        const savedTurn = savedTurns.find((t) => t.id === ask.turnId);
        expect(savedTurn?.reply ?? "", `${label} saved reply`).not.toContain("{");
        for (const step of savedTurn?.steps ?? []) {
          if (step.kind === "said") {
            expect(step.text, `${label} saved step`).not.toContain("{");
          }
        }
      } finally {
        started.core.close();
      }
    }
  });

  // Box 2: With the name cleared in Settings, "{{me}}'s draft" reads "my draft", and 我的 in Chinese.
  test("cleared Settings name turns {{me}}'s draft into my draft and {{me}}的草稿 into 我的草稿", async () => {
    let runNo = 0;
    const runner = ownAi(async (_agent, request) => {
      runNo += 1;
      if (runNo === 1) {
        const reply = "<<note ¶0+>>\n- {{me}} starts the notes.\n<</note>>\nStarted for {{me}}.";
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      }
      const reply =
        "<<note ¶end+>>\n- Review {{me}}'s draft and {{me}}’s notes; 检查{{me}}的草稿，由{{me}}负责。\n<</note>>\nUpdated {{me}}'s draft and {{me}}’s notes; 已更新{{me}}的草稿。";
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p2" });
      return { kind: "finished", reply };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(started.core);
      const first = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(first.kind === "started" ? first.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);

      await started.core.updateSettings({ user: { authorName: null } });
      const second = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Add the draft line.",
      });
      const finished = await ended(second.kind === "started" ? second.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(doc.textContent).toContain("Review my draft and my notes; 检查我的草稿，由我负责。");
      expect(doc.textContent).not.toContain("me's");
      expect(doc.textContent).not.toContain("me’s");

      expect(finished.reply).toBe("Updated my draft and my notes; 已更新我的草稿。");
    } finally {
      started.core.close();
    }
  });

  // Box 3: Rewriting one paragraph replaces the same forms as adding text ({me}, {{me}}, ｛｛me｝｝) in Write notes.
  test("rewriting one paragraph in Write notes replaces {me}, {{me}}, and ｛｛me｝｝ while keeping math and code untouched", async () => {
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
              changes: [{ paragraph: "¶0+", text: "Placeholder paragraph." }],
            },
          }),
        );
        return { kind: "finished", reply: "Seeded." };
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
                paragraph: "¶1",
                text: "{me} and {{me}} and ｛｛me｝｝ own $x_{me}$ and `{me}`.",
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Rewrote {me}, {{me}}, and ｛｛me｝｝." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { ended } = watchEvents(started.core);
      const seed = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(seed.kind === "started" ? seed.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);

      const rewrite = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(rewrite.kind === "started" ? rewrite.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(doc.textContent).toBe("Dana and Dana and Dana own  and `{me}`.");
      const formulas: unknown[] = [];
      doc.descendants((node) => {
        if (node.type.name === "inlineMath") formulas.push(node.attrs.latex);
      });
      expect(formulas).toEqual(["x_{me}"]);
      expect(finished.reply).toBe("Rewrote Dana, Dana, and Dana.");
    } finally {
      started.core.close();
    }
  });

  // Box 4: A Canvas published or updated in a conversation that names the User shows the name (while keeping code/links untouched and not leaking name back to the model).
  test("a Canvas published and updated in a meeting-notes conversation shows the User's name", async () => {
    let publishedId = "";
    let returnedTitle = "";
    const runner = ownAi(async (agent) => {
      const pub = structured<{ canvasId: string; title: string; version: number }>(
        await agent.callTool({
          name: "publish_canvas",
          arguments: {
            title: "{{me}}'s Q3 Summary",
            html: "<!doctype html><html><body><h1>{{me}}'s Summary</h1><p>{{me}} sends the draft.</p><code>{{me}}</code><a href=\"https://example.com/{{me}}\">{{me}}'s link</a></body></html>",
          },
        }),
      );
      publishedId = pub.canvasId;
      returnedTitle = pub.title;
      await agent.callTool({
        name: "update_canvas",
        arguments: {
          canvasId: pub.canvasId,
          version: pub.version,
          title: "{{me}}'s Updated Summary",
          html: "<!doctype html><html><body><h1>{{me}}'s Updated Summary</h1><p>由{{me}}负责。</p><pre>{{me}}</pre><a href=\"https://example.com/{{me}}\">{{me}}'s link</a></body></html>",
        },
      });
      return { kind: "finished", reply: "Published {{me}}'s canvas." };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana & Co");
    try {
      const { ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");

      // Never leak the Settings name back in the tool result returned to the model.
      expect(returnedTitle).toBe("{{me}}'s Q3 Summary");

      const canvases = await started.core.listCanvases();
      const canvas = canvases.find((each) => each.id === publishedId);
      expect(canvas?.title).toBe("Dana & Co's Updated Summary");

      const frame1 = await started.core.showCanvas(publishedId, 1);
      const html1 = new TextDecoder().decode(
        (await started.core.serveCanvas(new URL(frame1.url).hostname, "/"))?.bytes,
      );
      expect(html1).toContain("<h1>Dana &amp; Co's Summary</h1>");
      expect(html1).toContain("<p>Dana &amp; Co sends the draft.</p>");
      expect(html1).toContain("<code>{{me}}</code>");
      expect(html1).toContain('href="https://example.com/{{me}}"');
      expect(html1).toContain(">Dana &amp; Co's link</a>");

      const frame2 = await started.core.showCanvas(publishedId, 2);
      const html2 = new TextDecoder().decode(
        (await started.core.serveCanvas(new URL(frame2.url).hostname, "/"))?.bytes,
      );
      expect(html2).toContain("<h1>Dana &amp; Co's Updated Summary</h1>");
      expect(html2).toContain("<p>由 Dana &amp; Co 负责。</p>");
      expect(html2).toContain("<pre>{{me}}</pre>");
      expect(html2).toContain('href="https://example.com/{{me}}"');
    } finally {
      started.core.close();
    }
  });

  // Box 5: A name changed in Settings while a reply streams: reply, draft and note end with one name, the one set when the words land.
  test("a name changed in Settings mid-stream leaves the live draft, note, and reply with the new name everywhere", async () => {
    let firstChunkSent = () => {};
    const paused = new Promise<void>((resolve) => {
      firstChunkSent = resolve;
    });
    let resume = () => {};
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });

    const runner = ownAi(async (_agent, request) => {
      const part1 = "<<note ¶0+>>\n- {{me}} sends the draft.\n";
      const part2 = "- {{me}} books the room.\n<</note>>\nDone for {{me}}.";
      request.progress?.({ kind: "said", text: part1, delta: part1, partId: "p1" });
      firstChunkSent();
      await resumed;
      const full = part1 + part2;
      request.progress?.({ kind: "said", text: full, delta: part2, partId: "p1" });
      return { kind: "finished", reply: full };
    });

    const started = await startStoppedMeeting(runner.adapter, "Dana");
    try {
      const { drafts, ended } = watchEvents(started.core);
      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      expect(ask.kind).toBe("started");
      await paused;

      await started.core.updateSettings({ user: { authorName: "Morgan" } });
      resume();

      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      // The final live draft text has Morgan in BOTH lines and never Dana.
      const finalDraft = replayLiveDraftText(drafts);
      expect(finalDraft).toContain("Morgan sends the draft.");
      expect(finalDraft).toContain("Morgan books the room.");
      expect(finalDraft).not.toContain("Dana");

      const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
      expect(doc.textContent).toContain("Morgan sends the draft.");
      expect(doc.textContent).toContain("Morgan books the room.");
      expect(doc.textContent).not.toContain("Dana");

      expect(finished.reply).toBe("Done for Morgan.");
      expect(runner.runs[0]?.prompt ?? "").not.toContain("Dana");
      expect(runner.runs[0]?.prompt ?? "").not.toContain("Morgan");
    } finally {
      started.core.close();
    }
  });

  // Box 6: A name with Markdown in it (A_B*, "1. Dana") reads as written in the reply, as it does in the note.
  test("names with Markdown syntax (A_B* and 1. Dana) read literally in the reply as in the note", async () => {
    for (const { authorName, body, expectedReplyLines } of [
      {
        authorName: "A_B*",
        body: "{{me}} and {{me}}'s notes.",
        expectedReplyLines: ["A_B* and A_B*'s notes."],
      },
      {
        authorName: "1. Dana",
        body: "{{me}} will send the draft.\n\n- {{me}} follows up.",
        expectedReplyLines: ["1. Dana will send the draft.", "1. Dana follows up."],
      },
    ] as const) {
      const runner = ownAi(async (_agent, request) => {
        const reply = `<<note ¶0+>>\n${body}\n<</note>>\n${body}`;
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      });

      const started = await startStoppedMeeting(runner.adapter, authorName);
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

        const blocks = replyBlocks(finished.reply, []);
        const replyText = plainTextOf(blocks);
        for (const expected of expectedReplyLines) {
          expect(replyText, authorName).toContain(expected);
        }
        expect(replyText, authorName).not.toContain("\\");
        expect(hasMark(blocks, "italic"), authorName).toBe(false);
        expect(hasMark(blocks, "bold"), authorName).toBe(false);
        if (authorName === "1. Dana") {
          expect(blocks[0]?.type).toBe("paragraph");
          const bullet = blocks.find((b) => b.type === "bulletList");
          expect(JSON.stringify(bullet)).not.toContain('"orderedList"');
        }

        const doc = readMind(await connectToMind(started.core, started.meeting.mindId));
        for (const expected of expectedReplyLines) {
          expect(doc.textContent, authorName).toContain(expected);
        }
      } finally {
        started.core.close();
      }
    }
  });

  // Box 7: The live draft never loses words before the placeholder where spacing beside a Chinese/Latin name shifts mid-stream.
  test("live draft never loses words when spacing before an emphasized placeholder changes while streaming", async () => {
    for (const { authorName, chunks, expected } of [
      {
        authorName: "Dana",
        chunks: ["<<note ¶0+>>\n由**{{m", "e}}**负责草稿\n<</note>>\nDone."],
        expected: "由 **Dana** 负责草稿",
      },
      {
        authorName: "林安",
        chunks: ["<<note ¶0+>>\nOwner **{{m", "e}}** owns it\n<</note>>\nDone."],
        expected: "Owner **林安** owns it",
      },
      {
        authorName: "林安",
        chunks: ["<<note ¶0+>>\nA**{{m", "e}}**B\n<</note>>\nDone."],
        expected: "A **林安** B",
      },
    ] as const) {
      const runner = ownAi(async (_agent, request) => {
        let acc = "";
        for (const chunk of chunks) {
          acc += chunk;
          request.progress?.({ kind: "said", text: acc, delta: chunk, partId: "p1" });
        }
        return { kind: "finished", reply: acc };
      });

      const started = await startStoppedMeeting(runner.adapter, authorName);
      try {
        const { drafts, ended } = watchEvents(started.core);
        const ask = await started.core.askInNote({
          mindId: started.meeting.mindId,
          words: translate("en", "meetings.foot.writeNotesRequest"),
          purpose: { kind: "meeting-notes" },
        });
        const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
        expect(finished.state).toBe("landed");

        const liveText = replayLiveDraftText(drafts);
        expect(liveText, `${authorName}: ${expected}`).toContain(expected);
        expect(liveText, authorName).not.toContain("{");
      } finally {
        started.core.close();
      }
    }
  });
});
