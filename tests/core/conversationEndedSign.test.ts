/**
 * Each conversation says how its newest request the User hasn't seen ended (#4603), for the quiet
 * sign in the sidebar: two conversations on one Note keep a sign each, while the turns not yet
 * seen stay one per Note for their other readers.
 */
import { afterEach, expect, test } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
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
  const core = startCore(dataDir, { ownAi });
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
  const ask = async (pairingId: string, words: string) => {
    const start = await core.askInNote({
      mindId: note.id,
      pairingId,
      conversationId: null,
      words,
    });
    return start.kind === "started" ? start.conversationId : "";
  };
  const signs = async (on = core) =>
    Object.fromEntries((await on.noteConversations()).map((each) => [each.id, each.ended]));
  const reopen = () => {
    core.close();
    const again = startCore(dataDir, { ownAi });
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
