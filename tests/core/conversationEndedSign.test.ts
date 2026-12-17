/**
 * Each conversation says how its newest request the User hasn't seen ended (#4603), for the quiet
 * sign in the sidebar: two conversations on one Note keep a sign each, while the turns not yet
 * seen stay one per Note for their other readers.
 */
import { afterEach, expect, test } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { agentsAdapter, connectLegacyAgent } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function setup(run: (request: RunRequest) => Promise<RunEnd>) {
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      return run(request);
    },
  };
  const dataDir = await createTempDataFolder();
  const agents = await agentsAdapter(dataDir);
  const core = startCore(dataDir, { ownAi, agents });
  closers.push(() => core.close());
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const [log] = await addAndProcess(core, [
    await writeSourceFile(await createSourceFolder(), "Harbour log.md", "Berth 2 reopened.\n"),
  ]);
  if (log) await core.assignDocumentGroup(log.id, folder.id);
  const connect = (name: string, client: "claude-code" | "codex") =>
    core.connectAgent({ name, client, folderIds: [folder.id], propose: true });
  const claude = (await connect("Claude Code", "claude-code")).pairing;
  const codex = (await connect("Codex", "codex")).pairing;
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const note = await core.createMind({ title: "Harbour report", folderId: folder.id });
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const ask = async (pairingId: string, words: string, conversationId: string | null = null) => {
    const start = await core.askInNote({ mindId: note.id, pairingId, conversationId, words });
    return start.kind === "started" ? start.conversationId : "";
  };
  const signs = async (on = core) =>
    Object.fromEntries((await on.noteConversations()).map((each) => [each.id, each.ended]));
  const reopen = () => {
    core.close();
    const again = startCore(dataDir, { ownAi, agents });
    closers.push(() => again.close());
    return again;
  };
  return { core, claude, codex, note, events, ask, signs, reopen };
}

const ended = (events: NoteTurnEvent[]) => events.filter((each) => each.state !== "working");

// protects=two conversations on one Note whose requests ended unseen keep a sign each, finished or failed, after a restart too, while the turns not yet seen stay one per Note; opening the Note clears both (#4603); fails_when=only the newest conversation of a Note gets a sign, a failed one reads as finished, or the sign outlives the Note being opened
test("two conversations on one Note keep their own sign until it is opened", async () => {
  const meeting = await setup(async (request) =>
    request.client === "codex"
      ? { kind: "failed", reason: "service" }
      : { kind: "finished", reply: "Berth 2 reopened." },
  );
  const first = await meeting.ask(meeting.claude.id, "Summarise the berths");
  await expect.poll(() => ended(meeting.events).length).toBe(1);
  const second = await meeting.ask(meeting.codex.id, "Summarise the ferries");
  await expect.poll(() => ended(meeting.events).length).toBe(2);

  expect(await meeting.signs()).toEqual({ [first]: "landed", [second]: "failed" });
  expect((await meeting.core.noteConversations()).map((each) => each.endedIn)).toEqual([
    meeting.note.id,
    meeting.note.id,
  ]);
  expect(await meeting.core.noteUnseenTurns()).toHaveLength(1);

  const again = meeting.reopen();
  expect(await meeting.signs(again)).toEqual({ [first]: "landed", [second]: "failed" });
  await again.markNoteTurnsSeen({ mindId: meeting.note.id });
  expect(await meeting.signs(again)).toEqual({ [first]: undefined, [second]: undefined });
});

// protects=a request the User stopped leaves no sign on its conversation, and takes none from another conversation of the Note (#4603); fails_when=the stopped request shows a sign, or the other conversation's finished one loses its sign
test("a request the User stopped leaves no sign, and the Note's other conversation keeps its own", async () => {
  const meeting = await setup(async (request) => {
    if (request.client === "claude-code") return { kind: "finished", reply: "Berth 2 reopened." };
    await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve()));
    return { kind: "failed", reason: "service" };
  });
  const finished = await meeting.ask(meeting.claude.id, "Summarise the berths");
  await expect.poll(() => ended(meeting.events).length).toBe(1);
  const stopped = await meeting.ask(meeting.codex.id, "Summarise the ferries");
  await expect
    .poll(() => meeting.events.some((each) => each.conversationId === stopped))
    .toBe(true);
  await meeting.core.stopInNote(stopped);
  await expect.poll(() => ended(meeting.events).length).toBe(2);
  expect(ended(meeting.events).at(-1)?.state).toBe("stopped");

  expect(await meeting.signs()).toEqual({ [finished]: "landed", [stopped]: undefined });
});

const untilStopped = (request: RunRequest) =>
  new Promise<RunEnd>((resolve) => {
    const end = () => resolve({ kind: "finished", reply: "" });
    if (request.signal.aborted) end();
    request.signal.addEventListener("abort", end, { once: true });
  });

let proposed: unknown = null;

/** Writes a line at the Note's end, as the User's own AI does, then works until it is stopped. */
async function changeThenWait(request: RunRequest): Promise<RunEnd> {
  const agent = await connectLegacyAgent(request.server);
  const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const { version } = structured<{ version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );
  proposed = await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes: [{ paragraph: "¶end+", text: "Berth 3 is shut." }] },
  });
  return untilStopped(request);
}

// protects=a request the User stopped after it changed something, newer than an unseen finished one in the same conversation, leaves the conversation no sign: to ask it the User had the conversation in front and saw the older result (#4603); fails_when=the older finished request still shows a sign
test("a newer request the User stopped after it changed something hides the older finished one", async () => {
  let runs = 0;
  const meeting = await setup(async (request) =>
    ++runs === 1 ? { kind: "finished", reply: "Berth 2 reopened." } : changeThenWait(request),
  );
  const conversation = await meeting.ask(meeting.claude.id, "Summarise the berths");
  await expect.poll(() => ended(meeting.events).length).toBe(1);
  expect(await meeting.signs()).toEqual({ [conversation]: "landed" });

  await meeting.ask(meeting.claude.id, "Add the shut berth", conversation);
  await expect.poll(() => runs).toBe(2);
  await expect.poll(() => proposed, { timeout: 15_000 }).not.toBe(null);
  await meeting.core.stopInNote(conversation);
  await expect.poll(() => ended(meeting.events).length).toBe(2);
  expect(ended(meeting.events).at(-1)).toMatchObject({ state: "stopped" });

  expect(await meeting.signs()).toEqual({ [conversation]: undefined });
  expect((await meeting.core.noteUnseenTurns()).map((each) => each.state)).toEqual(["stopped"]);
});

// protects=the sign follows the conversation's newest unseen request, whichever way the older one ended (#4603); fails_when=an older request decides the sign
test("the sign follows the newest unseen request of the conversation", async () => {
  const ends: RunEnd[] = [
    { kind: "failed", reason: "service" },
    { kind: "finished", reply: "Berth 2 reopened." },
    { kind: "failed", reason: "service" },
  ];
  const meeting = await setup(async () => ends.shift() ?? { kind: "finished", reply: "" });
  const conversation = await meeting.ask(meeting.claude.id, "Summarise the berths");
  await expect.poll(() => ended(meeting.events).length).toBe(1);
  expect(await meeting.signs()).toEqual({ [conversation]: "failed" });
  await meeting.ask(meeting.claude.id, "Try again", conversation);
  await expect.poll(() => ended(meeting.events).length).toBe(2);
  expect(await meeting.signs()).toEqual({ [conversation]: "landed" });
  await meeting.ask(meeting.claude.id, "Once more", conversation);
  await expect.poll(() => ended(meeting.events).length).toBe(3);
  expect(await meeting.signs()).toEqual({ [conversation]: "failed" });
});

// protects=marking one conversation seen leaves the Note's other conversations their sign, and the Note still among the requests not yet seen (#4603); fails_when=it clears the signs of conversations the User never saw
test("one conversation marked seen leaves the Note's other conversations their sign", async () => {
  const meeting = await setup(async () => ({ kind: "finished", reply: "Berth 2 reopened." }));
  const first = await meeting.ask(meeting.claude.id, "Summarise the berths");
  await expect.poll(() => ended(meeting.events).length).toBe(1);
  const second = await meeting.ask(meeting.codex.id, "Summarise the ferries");
  await expect.poll(() => ended(meeting.events).length).toBe(2);

  await meeting.core.markNoteTurnsSeen({ conversationId: first });
  expect(await meeting.signs()).toEqual({ [first]: undefined, [second]: "landed" });
  expect((await meeting.core.noteUnseenTurns()).map((each) => each.conversationId)).toEqual([
    second,
  ]);
});
