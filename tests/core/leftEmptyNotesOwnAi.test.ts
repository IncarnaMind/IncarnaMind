import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiModel, OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";

/*
 * A Note made by New note that the User's own AI is asked in, or is writing into now, is kept
 * when its tab closes (#1337).
 */

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
};

const HAIKU: OwnAiModel = {
  value: "haiku",
  resolvedModel: "claude-haiku-5-5",
  displayName: "Haiku 5.5",
  description: "Fast",
};

const gate = () => {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: () => reach(), open: () => release() };
};

async function ownAiCore(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  await buildAgentShim();
  const conversations = await createSourceFolder();
  const folder = async (key: string) => {
    const dir = join(conversations, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      return act(agent, request);
    },
  };
  const conversationFilesStore = createConversationFilesStore({
    folderOf: folder,
    conversationsRoot: () => conversations,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi, conversationFiles: true, conversationFilesStore },
    { modelSetUp: false },
  );
  onTestFinished(() => core.close());
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  return { core, pairingId: pairing.id };
}

async function newNote(core: Core) {
  const mind = await core.createMind({ headed: true, discardIfLeftEmpty: true });
  const layout = await core.changeLayout("main", {
    type: "open",
    item: { kind: "mind", mindId: mind.id },
    where: { in: "group" },
  });
  const tab = layout.groups
    .flatMap((group) => group.tabs)
    .find((each) => each.item.kind === "mind");
  if (!tab) throw new Error("The Note has no tab.");
  return { mindId: mind.id, tabId: tab.id };
}

const listed = async (core: Core, mindId: string) =>
  (await core.listMinds()).some((mind) => mind.id === mindId);

describe("A New note the User's own AI works in is kept when its tab closes (#1337)", () => {
  // protects=a Note with a conversation is kept when its tab closes; fails_when=a Note the User asked in is discarded with its conversation; no_claim=none beyond protects.
  test("it has a conversation", async () => {
    const ended = gate();
    const { core, pairingId } = await ownAiCore(async () => {
      ended.reached();
      return { kind: "finished", reply: "The tide turns at noon." };
    });
    const { mindId, tabId } = await newNote(core);
    const asked = await core.askInNote({ mindId, pairingId, words: "When does the tide turn?" });
    expect(asked.kind).toBe("started");
    await ended.at;
    await core.changeLayout("main", { type: "close", tabId });
    expect(await listed(core, mindId)).toBe(true);
  });

  // protects=a permission mode or a model chosen in a blank Note's box, kept only in the core's memory, keeps the Note; fails_when=choosing Auto or a model and closing the tab discards it; no_claim=none beyond protects.
  test.each(["mode", "model"] as const)("a %s is chosen in its box", async (what) => {
    const listedModels = gate();
    const { core, pairingId } = await ownAiCore(async (_agent, request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: [HAIKU] });
      listedModels.reached();
      return { kind: "finished", reply: "Ready." };
    });
    const other = await core.createMind({ title: "Tides" });
    await core.askInNote({ mindId: other.id, pairingId, words: "Ready?" });
    await listedModels.at;
    const { mindId, tabId } = await newNote(core);
    if (what === "mode") await core.chooseNoteMode(mindId, null, "auto", pairingId);
    else await core.chooseNoteModel(mindId, null, HAIKU.value, pairingId);
    await core.changeLayout("main", { type: "close", tabId });
    expect(await listed(core, mindId)).toBe(true);
  });

  // protects=a Note the User's own AI is writing into now is kept when its tab closes mid-stream; fails_when=the Note is discarded under the writing; no_claim=none beyond protects.
  test("a program is writing a draft into it now", async () => {
    const writing = gate();
    const { core, pairingId } = await ownAiCore(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } });
      request.progress?.({ kind: "said", text: "High water\n", delta: "High water\n" });
      writing.reached();
      await writing.shut;
      return { kind: "finished", reply: "High water\nat noon." };
    });
    const { mindId, tabId } = await newNote(core);
    await core.askInNote({ mindId, pairingId, words: "Write the tide times." });
    await writing.at;
    expect((await core.noteDrafts()).map((draft) => draft.mindId)).toEqual([mindId]);
    await core.changeLayout("main", { type: "close", tabId });
    expect(await listed(core, mindId)).toBe(true);
    writing.open();
  });
});
