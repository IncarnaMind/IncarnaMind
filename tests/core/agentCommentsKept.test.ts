/**
 * A person's comments on a Note survive their connected AI rewriting the paragraphs they are in
 * (#328): where the commented words still stand once in the new paragraph, the comment stays on
 * them; where they don't, it goes on the new paragraph, never left on no words. Apply, Undo, Reject
 * and the agent's own Undo each leave every comment on words, and the Word export keeps them all.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  type AgentNoteChange,
  COMMENT_MARK,
  MIND_COMMENTS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_TEXT_ORIGINS_FIELD,
} from "../../src/core/api";
import { commentRuns } from "../../src/renderer/src/editor/commentSchema";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Proposed {
  status: "applied" | "waiting";
  version: string;
}

const HOSTEL = "The hostel cost 32 pounds a night, which was cheap for the town.";
const HOSTEL_AGAIN = "We paid 32 pounds a night at the hostel, a fair price for the town.";
const WALK = "We walked to the harbour every morning before breakfast.";
const WALK_AGAIN = "Each day began with a walk down to the boats.";
const MARKET = "The market sold fresh bread and fish.";

/** Text with `commented` in it under comment `id`. */
function commentedParagraph(text: string, commented: string, id: string): JSONContent {
  const at = text.indexOf(commented);
  return {
    type: "paragraph",
    attrs: { id: randomUUID() },
    content: [
      { type: "text", text: text.slice(0, at) },
      { type: "text", text: commented, marks: [{ type: COMMENT_MARK, attrs: { id } }] },
      { type: "text", text: text.slice(at + commented.length) },
    ],
  };
}

const plain = (text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text }],
});

/** The words each comment is on, as the editor reads them: "" for a comment the list calls Text removed. */
function commentedWords(client: MindClient): Record<string, string> {
  const doc = readMind(client);
  const words: Record<string, string> = {};
  for (const id of client.doc.getMap(MIND_COMMENTS_FIELD).keys()) words[id] = "";
  for (const run of commentRuns(doc)) {
    words[run.id] = `${words[run.id] ?? ""}${doc.textBetween(run.from, run.to)}`;
  }
  return words;
}

async function noteWithComments(content: JSONContent[]) {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const told: AgentNoteChange[] = [];
  core.on("agents.noteChanged", (change) => told.push(change));
  const folder = await core.createLibraryGroup({ name: "Trip", description: "A trip." });
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Trip", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, content);
  const comments = client.doc.getMap(MIND_COMMENTS_FIELD);
  for (const id of ["price", "walk"]) {
    comments.set(id, {
      id,
      author: null,
      createdAt: "2026-12-01T09:00:00.000Z",
      text: `About the ${id}.`,
      resolvedAt: null,
      replies: [],
    });
  }
  await client.settled();
  return { core, mind, client, told, agent: await connectLegacyAgent(launch) };
}

/** A tool's result, as the agent reads it, failing the test if the tool refused. */
function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

async function rewrite(agent: Agent, mindId: string, changes: object[]): Promise<Proposed> {
  const { version } = structured<{ version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );
  return structured<Proposed>(
    await agent.callTool({ name: "propose_changes", arguments: { mindId, version, changes } }),
  );
}

/** Accepts or rejects every waiting change in the editor's copy, as one step its Undo takes back. */
function decideAll(client: MindClient, undo: Y.UndoManager, outcome: "accept" | "reject") {
  undo.stopCapturing();
  client.doc.transact(() => decideProposals(client.blocks, () => true, outcome), "user");
}

describe("comments on words the person's AI rewrites (#328)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a held rewrite of commented paragraphs keeps each comment on words through Apply, Undo and Reject, and the Word export keeps them; fails_when=a comment ends on no words (Text removed) or spreads over words it wasn't on
  it("a held rewrite: Apply keeps each comment on its words, or on the new paragraph; Undo and Reject put it back on the old", async () => {
    const { core, mind, client, agent } = await noteWithComments([
      commentedParagraph(HOSTEL, "32 pounds a night", "price"),
      commentedParagraph(WALK, "every morning", "walk"),
    ]);
    const before = { price: "32 pounds a night", walk: "every morning" };
    expect(commentedWords(client)).toEqual(before);

    const proposed = await rewrite(agent, mind.id, [
      { paragraph: "¶1", text: HOSTEL_AGAIN },
      { paragraph: "¶2", text: WALK_AGAIN },
    ]);
    expect(proposed.status).toBe("waiting");
    await expect.poll(() => pendingProposals(client.blocks).length).toBeGreaterThan(0);

    const undo = new Y.UndoManager(
      [
        client.blocks,
        client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD),
        client.doc.getMap(MIND_TEXT_ORIGINS_FIELD),
      ],
      { trackedOrigins: new Set(["user"]) },
    );
    decideAll(client, undo, "accept");
    await client.settled();
    expect(readMind(client).textContent).toBe(`${HOSTEL_AGAIN}${WALK_AGAIN}`);
    // "every morning" is gone: the comment stays on the paragraph that took its place.
    const applied = { price: "32 pounds a night", walk: WALK_AGAIN };
    expect(commentedWords(client)).toEqual(applied);

    const result = await core.exportMind(mind.id, { format: "docx", includeMyComments: true });
    // Nothing it couldn't keep: no comment left out as on text deleted.
    expect(result.word).toBeNull();
    expect(result.myComments).toBe(2);
    const comments = unzip(result.data).get("word/comments.xml")?.toString("utf8") ?? "";
    expect(comments).toContain("About the price.");
    expect(comments).toContain("About the walk.");

    undo.undo();
    await client.settled();
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    decideAll(client, undo, "reject");
    await client.settled();
    expect(readMind(client).textContent).toBe(`${HOSTEL}${WALK}`);
    expect(commentedWords(client)).toEqual(before);
    core.close();
  });

  // protects=a rewrite that lands at once keeps the comment on its words, and the agent's Undo puts it back; fails_when=the comment ends on no words after the change or after its Undo
  it("a rewrite that lands at once keeps the comment on its words, and the agent's Undo puts it back", async () => {
    const { core, mind, client, agent, told } = await noteWithComments([
      commentedParagraph(HOSTEL, "32 pounds a night", "price"),
      commentedParagraph(WALK, "every morning", "walk"),
      plain(MARKET),
      plain(MARKET),
    ]);
    const proposed = await rewrite(agent, mind.id, [{ paragraph: "¶1", text: HOSTEL_AGAIN }]);
    expect(proposed.status).toBe("applied");
    await expect.poll(() => readMind(client).textContent).toContain(HOSTEL_AGAIN);
    expect(commentedWords(client)).toEqual({ price: "32 pounds a night", walk: "every morning" });

    const step = told.flatMap((each) => (each.kind === "changed" && each.step ? [each.step] : []));
    expect(step).toHaveLength(1);
    expect(await core.undoAgentChange(step[0] ?? "")).toBe("done");
    await expect.poll(() => readMind(client).textContent).toContain(HOSTEL);
    expect(commentedWords(client)).toEqual({ price: "32 pounds a night", walk: "every morning" });
    core.close();
  });
});
