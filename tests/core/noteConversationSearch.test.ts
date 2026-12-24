/**
 * ⌘K finds the words said in Notes' conversations (#5129). It is the User's own search: the last
 * test calls everything an AI can call.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { ALL_SHARED_ID } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, resultText } from "../helpers/agents";
import {
  type Agent,
  type RunRequest,
  setupCoreWithFiles,
  waitTurnEnded,
} from "../helpers/conversationFiles";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { queryDatabase, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

type Act = (agent: Agent, request: RunRequest, folder: string) => Promise<string | undefined>;

async function setUp(replies: Record<string, string>, act?: Act) {
  const signedIn = { now: true };
  const world = await setupCoreWithFiles(
    async (agent, request, folder) => {
      const said = await act?.(agent, request, folder);
      const asked = Object.keys(replies).find((words) => request.prompt.includes(words));
      return { kind: "finished", reply: said ?? (asked ? replies[asked] : "Done.") ?? "Done." };
    },
    { status: async () => ({ kind: signedIn.now ? "ready" : "signed-out" }) },
  );
  const { core, events, pairing } = world;
  const noteWith = async (title: string, text = "The harbour opens in spring.") => {
    const mind = await core.createMind({ title });
    const page = await connectToMind(core, mind.id);
    writeMind(page, [note(text)]);
    await page.settled();
    return mind.id;
  };
  const ask = async (mindId: string, words: string, conversationId?: string) => {
    const start = await core.askInNote({
      mindId,
      pairingId: pairing.id,
      words,
      ...(conversationId ? { conversationId } : { fresh: true }),
    });
    const ended = await waitTurnEnded(core, start, events);
    expect(ended.state).toBe("landed");
    return { conversationId: ended.conversationId, turnId: ended.turnId };
  };
  return { ...world, signedIn, noteWith, ask };
}

const found = async (core: Core, query: string) =>
  (await core.searchNoteConversations(query)).map((match) => match.conversation.id);

/** The index's own rows for a word, whatever the search leaves out. */
const indexed = (dataDir: string, word: string) =>
  queryDatabase(
    dataDir,
    `SELECT rowid FROM own_ai_turns_fts WHERE own_ai_turns_fts MATCH '"${word}"'`,
  ).length;

describe("the words in Notes' conversations", { timeout: 60_000 }, () => {
  // protects=what was asked or answered last month is found by its words, in English and Chinese, at the turn that holds them; fails_when=⌘K has no way back to it, or shows the reply's markup
  test("a request or a reply is found by its words, the newest conversation first", async () => {
    const { core, noteWith, ask } = await setUp({
      "moorings are free": "**Forty-one** moorings are free, at a rent of 41,250 each.",
      押金: "押金在合同结束后三十天内退还。",
      "rent review": "The review is due in March.",
    });
    const harbour = await noteWith("Harbour");
    const lease = await noteWith("Lease");
    const first = await ask(harbour, "How many moorings are free?");
    const second = await ask(harbour, "And when is the rent review?", first.conversationId);
    const other = await ask(lease, "合同里的押金什么时候退？");

    const [byReply] = await core.searchNoteConversations("forty");
    expect(byReply).toMatchObject({
      conversation: { id: first.conversationId },
      turnId: first.turnId,
      excerpt: "Forty-one moorings are free, at a rent of 41,250 each.",
      highlights: [{ start: 0, end: 5 }],
    });
    // Its words stand in two turns: the place shown is the one that holds the most of them.
    const [byBoth] = await core.searchNoteConversations("moorings rent review");
    expect(byBoth).toMatchObject({ turnId: first.turnId });
    expect(await core.searchNoteConversations("review march")).toMatchObject([
      { turnId: second.turnId, excerpt: "The review is due in March." },
    ]);
    expect(await found(core, "押金")).toEqual([other.conversationId]);
    expect(await found(core, "41250")).toEqual([first.conversationId]);
    expect(await found(core, "1250")).toEqual([]);
    expect(await found(core, "moorings zeppelin")).toEqual([]);
    expect(await found(core, "  ")).toEqual([]);

    await core.renameNoteConversation(other.conversationId, "Deposit terms");
    expect(await core.searchNoteConversations("deposit")).toMatchObject([
      { turnId: null, excerpt: "合同里的押金什么时候退？", highlights: [] },
    ]);
    const third = await ask(lease, "Are any moorings in the lease?");
    expect(await found(core, "moorings")).toEqual([third.conversationId, first.conversationId]);
  });

  // protects=a deleted conversation's words are gone from the index in the same moment, and one whose Note is deleted isn't shown; fails_when=they are found after the User deleted them
  test("a deleted conversation, one of a Note deleted for good and a disconnected AI's are out at once", async () => {
    const { core, dataDir, pairing, noteWith, ask } = await setUp({});
    const kept = await noteWith("Kept");
    const gone = await noteWith("Gone");
    const deleted = await ask(kept, "Where are the quicksilver drums?");
    const purged = await ask(gone, "Who ordered the marzipan?");
    expect(await found(core, "quicksilver")).toEqual([deleted.conversationId]);
    expect(await found(core, "marzipan")).toEqual([purged.conversationId]);
    expect([indexed(dataDir, "quicksilver"), indexed(dataDir, "marzipan")]).toEqual([1, 1]);

    await core.deleteNoteConversation(deleted.conversationId);
    expect(await found(core, "quicksilver")).toEqual([]);
    expect(indexed(dataDir, "quicksilver")).toBe(0);

    await core.deleteMind(gone);
    expect(await found(core, "marzipan")).toEqual([]);
    await core.restore([{ kind: "mind", id: gone }]);
    expect(await found(core, "marzipan")).toEqual([purged.conversationId]);
    await core.deleteMind(gone);
    await core.deletePermanently([{ kind: "mind", id: gone }]);
    expect(await found(core, "marzipan")).toEqual([]);
    expect(indexed(dataDir, "marzipan")).toBe(0);

    const last = await ask(kept, "Is the turpentine locked away?");
    expect(await found(core, "turpentine")).toEqual([last.conversationId]);
    await core.disconnectAgent(pairing.id);
    expect(await found(core, "turpentine")).toEqual([]);
    expect(indexed(dataDir, "turpentine")).toBe(0);
  });

  // protects=a request that wasn't sent, discarded and brought back with Undo, is found again, and so is its reply once it is sent; fails_when=the discard takes it out of the index for good
  test("a discarded request is out at once, and found again after Undo", async () => {
    const { core, dataDir, pairing, signedIn, noteWith, ask } = await setUp({
      "quicksilver drums": "They are in the turpentine shed.",
    });
    const mindId = await noteWith("Kept");
    signedIn.now = false;
    const words = "Where are the quicksilver drums?";
    const unsent = await core.askInNote({ mindId, pairingId: pairing.id, words });
    if (unsent.kind !== "problem" || !unsent.conversationId || !unsent.turnId)
      throw new Error("Expected an unsent request");
    const { conversationId, turnId } = unsent;
    expect(await core.searchNoteConversations("quicksilver")).toMatchObject([{ turnId }]);

    expect(await core.discardInNote(conversationId, turnId)).toBe(true);
    expect(await found(core, "quicksilver")).toEqual([]);
    expect(indexed(dataDir, "quicksilver")).toBe(0);
    expect(await core.restoreDiscardedInNote(conversationId, turnId, { request: words })).toBe(
      "restored",
    );
    expect(await core.searchNoteConversations("quicksilver")).toMatchObject([{ turnId }]);

    signedIn.now = true;
    const sent = await ask(mindId, words, conversationId);
    await core.discardInNote(conversationId, turnId);
    expect(await core.searchNoteConversations("turpentine")).toMatchObject([
      { turnId: sent.turnId, excerpt: "They are in the turpentine shed." },
    ]);
  });

  // protects=conversations from before the update are found too, without the start waiting for them; fails_when=only new ones are
  test("conversations not read yet are read after the start", async () => {
    const { core, dataDir, noteWith, ask } = await setUp({});
    const { conversationId } = await ask(
      await noteWith("Kept"),
      "Where are the quicksilver drums?",
    );
    await core.searchNoteConversations("quicksilver");
    await core.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("DELETE FROM own_ai_turns_fts WHERE rowid IN (SELECT seq FROM own_ai_turn_words)");
    db.run("UPDATE own_ai_turn_words SET is_read = 0");
    db.close();
    const next = startCore(dataDir);
    await expect.poll(() => indexed(dataDir, "quicksilver")).toBe(1);
    expect(await found(next, "quicksilver")).toEqual([conversationId]);
    await next.close();
  });

  // protects=what the User said to their AI in one conversation reaches no other AI, nor the same one in another conversation; fails_when=any Tool, prompt or file given to an AI holds it
  test("no AI finds another conversation's words", async () => {
    const SECRET = "quicksilver";
    const reached: string[] = [];
    const control: boolean[] = [];
    let harbour = "";
    /** What every Tool that takes a Note, words to look for or nothing gives for `word`. */
    const lookFor = async (agent: Agent, word: string) => {
      const given: string[] = [];
      for (const { name, inputSchema } of (await agent.listTools()).tools) {
        const { properties = {}, required = [] } = (inputSchema ?? {}) as {
          properties?: Record<string, { type?: string }>;
          required?: string[];
        };
        const words = ["query", "text", "words", "name"].filter((key) => key in properties);
        if (required.some((key) => key !== "mindId" && !words.includes(key))) continue;
        const args = {
          ...Object.fromEntries(words.map((key) => [key, word])),
          ...("mindId" in properties && { mindId: harbour }),
        };
        const text = resultText(await agent.callTool({ name, arguments: args }));
        given.push(text.replaceAll(/"(query|text|words|name)":"quicksilver"/g, ""));
      }
      return given;
    };
    const lookEverywhere = async (agent: Agent, given: readonly string[] = []) => {
      const all = [
        ...given,
        ...(await lookFor(agent, "harbour")),
        ...(await lookFor(agent, SECRET)),
      ];
      // The words of a Note show that this looking does find what an AI may read.
      control.push(all.join().includes("opens in spring"));
      reached.push(...all);
    };
    const { core, noteWith, ask } = await setUp({}, async (agent, request, folder) => {
      if (request.prompt.includes(SECRET)) return `The ${SECRET} is in shed nine.`;
      const files = await filesUnder(folder, folder);
      await lookEverywhere(agent, [JSON.stringify(request), ...files.keys(), ...files.values()]);
      return "Done.";
    });
    harbour = await noteWith("Harbour");
    const told = await ask(harbour, `Where is the ${SECRET}?`);
    expect(await found(core, SECRET)).toEqual([told.conversationId]);

    await ask(harbour, "What did I ask you before, in another conversation?");
    await ask(await noteWith("Lease"), "Look for the drums.");
    const outside = await core.connectAgent({
      name: "Cursor",
      client: "cursor",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    await lookEverywhere((await connectLegacyAgent(outside.launch)) as unknown as Agent);

    expect(control).toEqual([true, true, true]);
    expect(reached.filter((text) => text.toLowerCase().includes(SECRET))).toEqual([]);
  });
});
