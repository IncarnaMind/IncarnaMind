/** The name of a Note deleted permanently, in a conversation another Note keeps. */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { startCore } from "../helpers/core";
import { deleteForGood, placesOf } from "../helpers/deletedForGood";
import { replyingModel } from "../helpers/models";
import { called, runner } from "../helpers/ownRunShared";

async function madeInConversation() {
  let made = "";
  let folderId = "";
  const own = runner(async (agent) => {
    const { given, text } = await called(agent, "create_mind", {
      title: "Zebra count",
      markdown: "Forty-one crossings.",
      folderId,
    });
    if (!("mindId" in given)) throw new Error(text);
    made = (given as unknown as { mindId: string }).mindId;
    return { kind: "finished", reply: "I made the other note." };
  });
  const { core, dataDir } = await startAgentsCore(replyingModel(), { ownAi: own.adapter });
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  folderId = folder.id;
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folderId],
    propose: true,
  });
  core.on("consent.requested", ({ requestId }) => void core.respondToConsent(requestId, true));
  const mind = await core.createMind({ title: "Ferry", folderId });
  const ended = new Promise<void>((resolve) =>
    core.on("agents.noteTurn", ({ state }) => state !== "working" && resolve()),
  );
  const start = await core.askInNote({
    mindId: mind.id,
    pairingId: pairing.id,
    words: "Write a note with the count.",
  });
  await ended;
  if (start.kind !== "started") throw new Error(start.kind);
  return { core, dataDir, conversationId: start.conversationId, made };
}

describe("A Note deleted permanently, made in another Note's conversation", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=the name of a Note deleted for good is nowhere in the list of what the AI made, while the conversation stays; fails_when=its title is kept with the turn, its steps, the conversation's Notes or what the AI made
  it("leaves no name in it, and the conversation goes on saying a note was made", async () => {
    const { core, dataDir, conversationId, made } = await madeInConversation();
    expect(placesOf(dataDir, /zebra/i)).toContain("ai_outputs.title");
    await core.deleteMind(made);
    expect((await core.listAiOutputs()).map((each) => each.name)).toContain("Zebra count");
    await deleteForGood(core);

    // The record of each call a program made stays whole.
    expect(placesOf(dataDir, /zebra/i)).toEqual(["agent_activity.summary"]);
    const [turn] = await core.noteConversation(conversationId);
    expect(turn?.reply).toBe("I made the other note.");
    expect(turn?.noteChanges?.find((each) => each.mindId === made)).toMatchObject({
      title: "Deleted note",
      created: true,
    });
    await core.close();
  }, 60_000);

  // protects=what an earlier version deleted for good loses its name there too; fails_when=only what is deleted from now on is cleared
  it("by an earlier version leaves none at the next start", async () => {
    const { core, dataDir, made } = await madeInConversation();
    await core.deleteMind(made);
    await core.close();
    // As that version left it: the Note gone, its name in the conversation.
    const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
    db.prepare("UPDATE minds SET purged_at = deleted_at, title = '' WHERE id = ?").run(made);
    db.close();
    const inConversation = () =>
      placesOf(dataDir, /zebra/i).filter((place) => /^own_ai|^ai_outputs.title/.test(place));
    expect(inConversation()).toEqual([
      "ai_outputs.title",
      "own_ai_conversation_notes.mind_title",
      "own_ai_turns.note_changes",
      "own_ai_turns.result_meta",
      "own_ai_turns.steps",
    ]);

    await startCore(dataDir).close();

    expect(inConversation()).toEqual([]);
  }, 60_000);
});
