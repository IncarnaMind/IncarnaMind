/**
 * Meeting notes written by the User's own AI use the name in Settings › General on this computer
 * without ever sending that name to the AI (#4864).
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
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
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

const plainTextOf = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) => (typeof node.text === "string" ? node.text : plainTextOf(node.content ?? [])))
    .join("");

const hasMark = (nodes: readonly NodeJSON[], markType: string): boolean =>
  nodes.some(
    (node) =>
      (node.marks ?? []).some((mark) => mark.type === markType) ||
      hasMark(node.content ?? [], markType),
  );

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

async function acceptAll(
  core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"],
  mindId: string,
): Promise<void> {
  const client = await connectToMind(core, mindId);
  client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"), "user");
  await client.settled();
}

async function startStoppedMeeting(runner: OwnAiRunner, authorName: string | null) {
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

  // protects=#4864: reply-writing streams replace {{me}} cut at every split position with no brace ever drawn, handle Chinese next to a Latin name, leave code untouched, never send the name in the request, and leave no placeholder in Note, History, Word export, or reply
  test("reply-writing replaces placeholders split at every position, spaces Chinese, leaves code alone, and never sends the name", async () => {
    const pieces = [
      "<<note ¶0+>>\n## Summary\n\n",
      "- ",
      "{",
      "{me}} will send ",
      "{{",
      "me}}'s draft, and we agreed on Friday.\n",
      "- 由",
      "{{m",
      "e}}负责，",
      "{{me",
      "}}会发草稿。\n",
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

      // The request holds the placeholder and never holds the User's name.
      const prompt = runner.runs[0]?.prompt ?? "";
      expect(prompt).toContain(USER_TOKEN);
      expect(prompt).toContain(`${USER_TOKEN}'s`);
      expect(prompt).toContain(`${USER_TOKEN}的`);
      expect(prompt).not.toContain("Dana");

      // No streamed draft delta or live working turn event ever carried a placeholder brace outside code.
      const draftDeltas = drafts.flatMap((event) =>
        event.kind === "delta" ? event.parts.map((p) => p.textDelta ?? "") : [],
      );
      expect(draftDeltas.length).toBeGreaterThan(0);
      for (const delta of draftDeltas) {
        // Every delta except the literal code span/block must never show half a placeholder.
        if (!delta.includes("`") && !delta.includes("const raw")) {
          expect(delta).not.toContain("{");
        }
      }
      for (const turn of turns) {
        expect(turn.reply ?? "").not.toContain("{");
      }

      // Note content: Dana in English and Chinese, code untouched, no leftover placeholder outside code.
      const client = await connectToMind(started.core, started.meeting.mindId);
      const mindText = readMind(client).textContent;
      expect(mindText).toContain("Dana will send Dana's draft, and we agreed on Friday.");
      expect(mindText).toContain("由 Dana 负责，Dana 会发草稿。");
      expect(mindText).toContain("Keep {{me}} in code and Dana outside.");
      expect(mindText).toContain("const raw = '{{me}}';");

      // Conversation reply: Dana, never {{me}}.
      expect(finished.reply).toContain("Dana's meeting notes");
      expect(finished.reply).not.toContain("{{me}}");

      // Word export (.docx): Dana present, no placeholder outside code.
      const exported = await started.core.exportMind(started.meeting.mindId, { format: "docx" });
      const wordText = docxText(exported.data);
      expect(wordText).toContain("Dana will send Dana's draft");
      expect(wordText).toContain("由 Dana 负责，Dana 会发草稿。");
      expect(wordText).toContain("const raw = '{{me}}';");
      expect(
        wordText.replace("Keep {{me}} in code", "").replace("const raw = '{{me}}';", ""),
      ).not.toContain("{{me}}");

      // Note History: latest version snapshot holds Dana, not {{me}}.
      const history = await started.core.listVersions({
        kind: "mind",
        id: started.meeting.mindId,
      });
      expect(history.versions.length).toBeGreaterThan(0);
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

  // protects=#4864: direct propose_changes (both streamed draft preview and final call editing existing text) replaces {{me}}, holds partial braces during draft streaming, and renders Markdown-special names like A_B* literally across Note, History, Word export, and reply
  test("propose_changes streaming preview and final call replace placeholders and keep Markdown-special names like A_B* literal", async () => {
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
      // Stream propose_changes arguments rewriting AI-written ¶2 with {{me}} split across every boundary.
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
                text: "由{{me}}跟进，{{me}}将发送更新，并保留 `{{me}}` 和 **{{me}}**。",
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
      // Seed a User paragraph (¶1), then run an initial Write notes turn so ¶2 is earlier meeting notes.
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
      expect(seedAsk.kind).toBe("started");
      await ended(seedAsk.kind === "started" ? seedAsk.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);
      drafts.length = 0;

      const ask = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      expect(ask.kind).toBe("started");
      const finished = await ended(ask.kind === "started" ? ask.turnId : undefined);
      expect(finished.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);

      // Prompt never contains A_B*.
      const prompt = runner.runs[0]?.prompt ?? "";
      expect(prompt).toContain(USER_TOKEN);
      expect(prompt).not.toContain("A_B*");

      // Streamed draft deltas never showed half a placeholder brace.
      const draftDeltas = drafts.flatMap((event) =>
        event.kind === "delta" ? event.parts.map((p) => p.textDelta ?? "") : [],
      );
      expect(draftDeltas.length).toBeGreaterThan(0);
      for (const delta of draftDeltas) {
        if (!delta.includes("`")) expect(delta).not.toContain("{");
      }
      // Parsed streamed draft shows literal A_B* with no accidental italics.
      const draftBlocks = markdownToBlocks(draftDeltas.join(""));
      expect(plainTextOf(draftBlocks)).toBe("A_B* will send A_B*'s draft; A_B* owns the action.");
      expect(hasMark(draftBlocks, "italic")).toBe(false);

      // Landed Note blocks: literal A_B* (no backslashes, no italics), inline code untouched.
      const landedClient = await connectToMind(started.core, started.meeting.mindId);
      const doc = readMind(landedClient);
      expect(doc.textContent).toContain("A_B* will send A_B*'s draft; A_B* owns the action.");
      expect(doc.textContent).toContain("由 A_B* 跟进，A_B* 将发送更新，并保留 {{me}} 和 A_B*。");
      expect(doc.textContent).not.toContain("\\*");
      expect(doc.textContent).not.toContain("\\_");
      const docJson = doc.toJSON() as { content?: NodeJSON[] };
      expect(hasMark(docJson.content ?? [], "italic")).toBe(false);

      // Word export (.docx) has literal A_B* without backslashes.
      const exported = await started.core.exportMind(started.meeting.mindId, { format: "docx" });
      const wordText = docxText(exported.data);
      expect(wordText).toContain("A_B* will send A_B*'s draft; A_B* owns the action.");
      expect(wordText).toContain("由 A_B* 跟进，A_B* 将发送更新，并保留 {{me}} 和 A_B*。");
      expect(wordText).not.toContain("\\*");
      expect(wordText).not.toContain("\\_");

      // Note History snapshot holds literal A_B*, never {{me}} outside code.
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
      expect(yDocText(versionContent.snapshot)).toContain(
        "A_B* will send A_B*'s draft; A_B* owns the action.",
      );

      // Conversation reply renders as literal A_B* with no italics.
      const replyBlocks = markdownToBlocks(finished.reply ?? "");
      expect(plainTextOf(replyBlocks)).toBe("Updated A_B*'s notes.");
      expect(hasMark(replyBlocks, "italic")).toBe(false);
    } finally {
      started.core.close();
    }
  });

  // protects=#4864: with no name set, the request and resulting note keep main's first-person line unchanged; non-meeting-notes requests leave {{me}} untouched even when a name is set
  test("no name set keeps main's request and note; non-meeting-notes requests keep {{me}} untouched", async () => {
    const runner = ownAi(async (_agent, request) => {
      if (request.prompt.includes("Explain {{me}}")) {
        const reply =
          "<<note ¶end+>>\nLiteral {{me}} stays untouched.\n<</note>>\nExplained {{me}}.";
        request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
        return { kind: "finished", reply };
      }
      const reply = "<<note ¶0+>>\nI will send the draft on Monday.\n<</note>>\nDone.";
      request.progress?.({ kind: "said", text: reply, delta: reply, partId: "p1" });
      return { kind: "finished", reply };
    });

    // 1. No name set: request equals #4865/main's first-person line, no {{me}}.
    const started = await startStoppedMeeting(runner.adapter, null);
    try {
      const { ended } = watchEvents(started.core);
      const firstAsk = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: translate("en", "meetings.foot.writeNotesRequest"),
        purpose: { kind: "meeting-notes" },
      });
      await ended(firstAsk.kind === "started" ? firstAsk.turnId : undefined);
      await acceptAll(started.core, started.meeting.mindId);
      const unnamedPrompt = runner.runs[0]?.prompt ?? "";
      expect(unnamedPrompt).toContain(
        "“Me” is the User, who reads these notes: write them in the first person (I, my; 我)",
      );
      expect(unnamedPrompt).not.toContain(USER_TOKEN);

      const firstClient = await connectToMind(started.core, started.meeting.mindId);
      expect(readMind(firstClient).textContent).toContain("I will send the draft on Monday.");

      // 2. Now set a name in Settings and send a regular (non-meeting-notes) request with {{me}}.
      await started.core.updateSettings({ user: { authorName: "Dana" } });
      const secondAsk = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Explain {{me}} in this template",
      });
      expect(secondAsk.kind).toBe("started");
      const secondEnd = await ended(secondAsk.kind === "started" ? secondAsk.turnId : undefined);
      expect(secondEnd.problem).toBeNull();
      expect(secondEnd.state).toBe("landed");
      await acceptAll(started.core, started.meeting.mindId);
      const secondClient = await connectToMind(started.core, started.meeting.mindId);
      expect(readMind(secondClient).textContent).toContain("Literal {{me}} stays untouched.");
      expect(readMind(secondClient).textContent).not.toContain("Dana");
      expect(secondEnd.reply).toBe("Explained {{me}}.");
    } finally {
      started.core.close();
    }
  });
});
