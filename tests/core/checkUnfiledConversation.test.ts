/**
 * Only the User's press sends a Note in no Folder to a program that may not read it (#4292). A
 * Check that a program in the Note's conversation starts itself, by `check_this_note`, before or
 * after writing in the Note, keeps to the programs that may read the Note.
 */
import { describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent, OwnAiCheckEnd } from "../../src/core/api";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { structured } from "../helpers/scanChecks";

const CLAIM = "The beacon flashes every six seconds at the north pier.";
const ASK = "Check this note.";
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type Start = "press" | "conversation" | "conversation after writing";

/** The program checks the sentences it is given against nothing, and says so. */
async function checkGiven(agent: Agent, mindId: string) {
  const given = structured<{ task: string; sentences: { n: number }[] }>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task: given.task,
      results: given.sentences.map(({ n }) => ({ n, verdict: "not found", cites: [] })),
    },
  });
}

async function setup(start: Start, missing: readonly string[] = []) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const checkedOn: string[] = [];
  // Once its turn has begun, Claude Code's settings can't run a Check, so one goes to the next
  // program allowed.
  let inTurn = false;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async (client) => !missing.includes(client),
    preflightFresh: async () => true,
    status: async (client) =>
      inTurn && client === "claude-code" ? { kind: "settings-invalid" } : { kind: "ready" },
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
        if (request.prompt.includes(ASK)) {
          inTurn = true;
          if (start === "conversation after writing") {
            const { version } = structured<{ version: string }>(
              await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
            );
            const changes = [{ paragraph: "¶1+", text: "The pier is lit at night." }];
            structured(
              await agent.callTool({
                name: "propose_changes",
                arguments: { mindId, version, changes },
              }),
            );
          }
          structured(await agent.callTool({ name: "check_this_note", arguments: {} }));
          return { kind: "finished", reply: "Checked." };
        }
        checkedOn.push(request.client);
        await checkGiven(agent, mindId);
        return { kind: "finished", reply: "Checked." };
      } finally {
        await agent.close();
      }
    },
    purge: async () => true,
  };
  const core = startCore(dataDir, {
    ownAi: adapter,
    agents: { ...(await agentsAdapter(dataDir)), shimScript: await buildAgentShim() },
  });
  onTestFinished(() => core.close());
  core.on("consent.requested", (request) => void core.respondToConsent(request.requestId, true));
  const harbor = await core.createLibraryGroup({ name: "Harbor", description: "" });
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbor.md", `# Harbor\n\n${CLAIM}\n`),
  ]);
  if (!doc) throw new Error("Not added.");
  await core.assignDocumentGroup(doc.id, harbor.id);
  // Claude Code may read everything; Codex, set up after it, only Harbor.
  await core.setOwnAiProgram("claude-code", true);
  await core.setOwnAiProgram("codex", true);
  const { pairings } = await core.getAgents();
  const claude = pairings.find((each) => each.client === "claude-code");
  const codex = pairings.find((each) => each.client === "codex");
  if (!claude || !codex) throw new Error("Programs missing.");
  await core.updateAgent(claude.id, { folderIds: ["all"] });
  await core.updateAgent(codex.id, { folderIds: [harbor.id] });
  const ended: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ended.push(end));
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  const mind = await core.createMind({ title: "Unfiled plan" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(CLAIM)]);
  await client.settled();
  return { core, claude, codex, harbor, sources, mindId: mind.id, checkedOn, ended, turns };
}

describe("who a Check of a Note in no Folder may go to, by how it starts (#4292)", () => {
  it("a press may go to a program that may not read the Note", async () => {
    const env = await setup("press");
    expect((await env.core.checkWithOwnAi(env.mindId, env.codex.id)).kind).toBe("started");
    await expect.poll(() => env.ended.some((end) => end.mindId === env.mindId)).toBe(true);
    expect(env.checkedOn).toEqual(["codex"]);
  });

  it("a press goes first to a program that may read the Note, though another was set up after it", async () => {
    const env = await setup("press");
    expect(await env.core.checkReach(env.mindId)).toBeNull();
    expect((await env.core.checkWithOwnAi(env.mindId)).kind).toBe("started");
    await expect.poll(() => env.ended.some((end) => end.mindId === env.mindId)).toBe(true);
    expect(env.checkedOn).toEqual(["claude-code"]);
  });

  it("the card names the program a press runs on, not one that can't run a Check", async () => {
    const env = await setup("press", ["codex"]);
    await addAndProcess(env.core, [
      await writeSourceFile(env.sources, "Desert.md", "# Desert\n\nThe tower flashes red.\n"),
    ]);
    await env.core.updateAgent(env.claude.id, { folderIds: [env.harbor.id] });
    await env.core.connectAgent({
      name: "Desktop AI",
      client: "other",
      folderIds: [env.harbor.id],
      propose: false,
    });
    expect(await env.core.checkReach(env.mindId)).toEqual({
      agent: env.claude.name,
      documents: 1,
    });
    expect((await env.core.checkWithOwnAi(env.mindId)).kind).toBe("started");
    await expect.poll(() => env.ended.some((end) => end.mindId === env.mindId)).toBe(true);
    expect(env.checkedOn).toEqual(["claude-code"]);
  });

  it.each(["conversation", "conversation after writing"] as const)(
    "a Check the program starts in the %s keeps to programs that may read the Note",
    async (start) => {
      const env = await setup(start);
      const asked = await env.core.askInNote({
        mindId: env.mindId,
        pairingId: env.claude.id,
        words: ASK,
      });
      expect(asked.kind === "started" || asked.kind === "sent").toBe(true);
      const turnId = "turnId" in asked ? asked.turnId : "";
      const over = ["landed", "failed", "stopped"];
      await expect
        .poll(() => env.turns.some((each) => each.turnId === turnId && over.includes(each.state)), {
          timeout: 15_000,
        })
        .toBe(true);
      expect(env.checkedOn).not.toContain("codex");
    },
  );
});
