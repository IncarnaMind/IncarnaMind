import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { type AgentActivity, ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createHostConversationFilesAdapters } from "../../src/main/conversationFilesHost";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { CODEX_THREADS, RUNNING } from "../../src/main/conversationsFolder";
import { createOwnAi } from "../../src/main/ownAi";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ended } from "../helpers/conversationFilesCore";
import { createTempDataFolder } from "../helpers/core";

const cores: Core[] = [];
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close();
});

const KEPT = "Kept by IncarnaMind\n";

// Local mode on the app's own adapters: the conversations folder also holds IncarnaMind's record
// folders and folders a move kept, whose names are no conversation's key (#4392).
describe("Local mode on the host's conversation files", () => {
  it("clears a conversation's copies and a moved copy, and leaves the record folders alone without a problem", async () => {
    const top = await createTempDataFolder();
    const root = join(top, "conversations");
    await mkdir(root, { recursive: true });
    const real = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      conversations: root,
      formerConversations: join(top, "former"),
      acpScratchRoot: join(top, "scratch"),
    });
    const host = createHostConversationFilesAdapters(
      real,
      () => root,
      join(top, "conversation-files-dirs.json"),
      ["--conversation-files"],
      {},
    );
    const store = host.conversationFilesStore;
    // The runner the core talks to has the real folders; no program is ever started.
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: real.folder,
      purge: async () => true,
      async run(request) {
        request.started?.();
        return { kind: "finished", reply: "Ready." };
      },
    };
    const { core } = await startAgentsCore(
      checkingModel({}),
      { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
      { modelSetUp: false },
    );
    cores.push(core);
    core.on("consent.requested", (request) => void core.respondToConsent(request.requestId, true));
    await core.setAgentsEnabled(true);
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    const activity: AgentActivity[] = [];
    core.on("agents.activity", (entry) => activity.push(entry));
    const { pairing } = await core.connectAgent({
      name: "Agent",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const mind = await core.createMind({ title: "Note" });
    const started = await core.askInNote({ mindId: mind.id, pairingId: pairing.id, words: "Hi" });
    expect((await ended(core, started, events)).state).toBe("landed");
    if (started.kind !== "started")
      throw new Error(`Expected a started request, got ${started.kind}`);
    // A copy a move kept of a conversation this launch owns: its live copy is in its own folder.
    const ownMoved = join(root, `${started.conversationId} (moved)`);
    await cp(join(root, started.conversationId), ownMoved, { recursive: true });
    expect(existsSync(join(ownMoved, CONVERSATION_LIBRARY_DIR))).toBe(true);

    const index = `${CONVERSATION_INDEX_HEADER}\n- ${CONVERSATION_LIBRARY_DIR}/Docs/A.txt\n`;
    const item = { relPath: "Docs/A.txt", contentKey: "a", readContent: () => "A copy\n" };
    const earlier = randomUUID();
    await store.sync(earlier, [item], index, undefined, 1_000);
    const movedFrom = randomUUID();
    await store.sync(movedFrom, [item], index, undefined, 1_000);
    const moved = join(root, `${movedFrom} (moved)`);
    await rename(join(root, movedFrom), moved);
    for (const records of [RUNNING, CODEX_THREADS]) {
      await mkdir(join(root, records), { recursive: true });
      await writeFile(join(root, records, "kept.json"), KEPT, "utf8");
    }

    await core.setLocalOnly(true);

    expect(activity.filter((each) => each.problem === "files-clear-failed")).toEqual([]);
    for (const folder of [join(root, earlier), moved, ownMoved]) {
      expect(existsSync(join(folder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(folder, MANIFEST_FILE))).toBe(false);
    }
    for (const records of [RUNNING, CODEX_THREADS]) {
      expect(await readFile(join(root, records, "kept.json"), "utf8")).toBe(KEPT);
    }
  });
});
