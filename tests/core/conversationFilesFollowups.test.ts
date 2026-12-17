import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  formatConversationIndex,
} from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { agentsAdapter } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

function captureWarnings() {
  const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) => {
      warnings.push({ event, fields: fields as Record<string, unknown> | undefined });
    },
    error: () => undefined,
  };
  return { log, warnings };
}

const sampleItem = (relPath = "Docs/Note.txt", content = "Sample content\n") => ({
  relPath,
  contentKey: `key:${relPath}:${content}`,
  readContent: () => content,
});

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await chmod(dir, 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("conversationFiles follow-ups (#4392)", () => {
  test("1a: crash leftover under conversationsRoot with a valid manifest and no record is removed on first idle pass, while folders without a valid manifest stay", async () => {
    const base = await makeTempDir("im-4392-crash-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    const crashDir = join(root, "conv-crash");
    const noManifestDir = join(root, "conv-no-manifest");
    const invalidManifestDir = join(root, "conv-invalid-manifest");
    await mkdir(root, { recursive: true });

    const firstStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await firstStore.sync(
      "conv-crash",
      [sampleItem("Docs/Plan.txt", "Quarterly plan.\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    expect(existsSync(join(crashDir, CONVERSATION_LIBRARY_DIR, "Docs/Plan.txt"))).toBe(true);
    expect(existsSync(join(crashDir, MANIFEST_FILE))).toBe(true);

    // Simulate a crash between saved record removal and folder delete: record is gone, manifest stays.
    await writeFile(stateFile, JSON.stringify({ version: 1, conversations: {} }), "utf8");

    // Neighbor folders beside it: one with no manifest, one with an invalid manifest.
    await mkdir(join(noManifestDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(join(noManifestDir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "keep me\n", "utf8");
    await mkdir(join(invalidManifestDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(invalidManifestDir, CONVERSATION_LIBRARY_DIR, "mine.txt"),
      "keep invalid\n",
      "utf8",
    );
    await writeFile(join(invalidManifestDir, MANIFEST_FILE), "{not valid json", "utf8");

    // Fresh store (restart) runs its first idle pass.
    const restarted = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    const removed = await restarted.evict?.({ nowMs: 2_000, idleMs: 60 * 60 * 1000 });
    expect(removed).toBe(1);
    expect(existsSync(join(crashDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(crashDir, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(noManifestDir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "utf8")).toBe(
      "keep me\n",
    );
    expect(
      await readFile(join(invalidManifestDir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "utf8"),
    ).toBe("keep invalid\n");
  });

  test("1b: disconnect and revoke pending clear survives restart in stateFile and clears on startup sweep before idleMs", async () => {
    const fixedNow = () => new Date("2026-12-15T12:00:00.000Z");

    const waitTurnEnded = async (
      core: Core,
      start: NoteRequestStart,
      events: NoteTurnEvent[],
    ): Promise<NoteTurnEvent> => {
      if (start.kind !== "started" && start.kind !== "sent") {
        throw new Error(`Expected started/sent, got ${start.kind}`);
      }
      const { turnId } = start;
      const done = () =>
        events.find(
          (each) =>
            each.turnId === turnId &&
            (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
        );
      const existing = done();
      if (existing) return existing;
      return new Promise<NoteTurnEvent>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error(`Turn ${turnId} did not end in time`));
        }, 15_000);
        const off = core.on("agents.noteTurn", (event) => {
          if (
            event.turnId === turnId &&
            (event.state === "landed" || event.state === "failed" || event.state === "stopped")
          ) {
            clearTimeout(timer);
            off();
            resolve(event);
          }
        });
      });
    };

    const makeRunner = (root: string): OwnAiRunner => ({
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      folder: async (key) => {
        const dir = join(root, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      purge: async () => true,
      run: async () => ({ kind: "finished", reply: "Checked the policy." }),
    });

    const makeStore = (root: string, stateFile: string, blockClear: () => boolean) => {
      const inner = createConversationFilesStore({
        folderOf: async (key) => {
          const dir = join(root, key);
          await mkdir(dir, { recursive: true });
          return dir;
        },
        conversationsRoot: () => root,
        stateFile,
        bounds: { idleMs: 60 * 60 * 1000, sweepMs: 60 * 60 * 1000 },
      });
      return {
        ...inner,
        clear: async (key: string) => {
          if (blockClear()) throw new Error("Simulated disconnect crash before clear");
          return inner.clear(key);
        },
      };
    };

    const sources = await createSourceFolder();
    const docFile = await writeSourceFile(sources, "Policy.txt", "Confidential policy details.\n");

    for (const trigger of ["disconnect", "revoke"] as const) {
      const base = await makeTempDir(`im-4392-${trigger}-`);
      const root = join(base, "conversations");
      const stateFile = join(base, "state.json");
      const dataDir = await createTempDataFolder();
      await mkdir(root, { recursive: true });

      let blocked = false;
      const core1 = startCore(dataDir, {
        now: fixedNow,
        agents: await agentsAdapter(dataDir),
        ownAi: makeRunner(root),
        conversationFiles: true,
        conversationFilesStore: makeStore(root, stateFile, () => blocked),
      });
      let conversationId = "";
      try {
        core1.on("consent.requested", (req) => void core1.respondToConsent(req.requestId, true));
        await core1.setAgentsEnabled(true);
        const events: NoteTurnEvent[] = [];
        core1.on("agents.noteTurn", (e) => events.push(e));

        const folder = await core1.createLibraryGroup({ name: "Shared", description: "" });
        const [doc] = await addAndProcess(core1, [docFile]);
        if (!doc) throw new Error("No document added");
        await core1.assignDocumentGroup(doc.id, folder.id);

        const connected = await core1.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const pairingId = connected.pairing.id;

        const mind = await core1.createMind({ title: "Review", folderId: folder.id });
        const started = await core1.askInNote({
          mindId: mind.id,
          pairingId,
          words: "Summarize the policy.",
        });
        expect((await waitTurnEnded(core1, started, events)).state).toBe("landed");
        conversationId = started.kind === "started" ? started.conversationId : "";
        expect(conversationId).not.toBe("");

        const libDir = join(root, conversationId, CONVERSATION_LIBRARY_DIR);
        expect(existsSync(join(libDir, CONVERSATION_INDEX_FILE))).toBe(true);

        // Block clear during disconnect/revoke (simulating a crash/failure in the window).
        blocked = true;
        if (trigger === "disconnect") {
          await core1.disconnectAgent(pairingId);
        } else {
          await core1.revokeConsent("hosted-agents", `agent:${pairingId}`);
        }

        // Pending clear must be persisted in stateFile (surviving restart), while copies remain for now.
        const savedRaw = JSON.parse(await readFile(stateFile, "utf8")) as {
          conversations: Record<string, { pendingClear?: true }>;
        };
        expect(savedRaw.conversations[conversationId]?.pendingClear).toBe(true);
        expect(existsSync(libDir)).toBe(true);
      } finally {
        core1.close();
      }

      // Restart with a fresh core and unblocked store at the exact same timestamp (well before idleMs).
      const core2 = startCore(dataDir, {
        now: fixedNow,
        agents: await agentsAdapter(dataDir),
        ownAi: makeRunner(root),
        conversationFiles: true,
        conversationFilesStore: makeStore(root, stateFile, () => false),
      });
      try {
        await expect
          .poll(() => existsSync(join(root, conversationId, CONVERSATION_LIBRARY_DIR)), {
            timeout: 10_000,
          })
          .toBe(false);
        expect(existsSync(join(root, conversationId, MANIFEST_FILE))).toBe(false);
      } finally {
        core2.close();
      }
    }
  });

  test("2: INDEX.txt warns that IncarnaMind replaces the folder and removes added files; next sync removes files added inside while never touching files beside it", async () => {
    const base = await makeTempDir("im-4392-index-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    const convDir = join(root, "conv-index");
    await mkdir(root, { recursive: true });

    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    const renderedIndex = formatConversationIndex({
      nothingShared: false,
      notSharedCount: 0,
      documents: [
        {
          fullRelPath: "library/Docs/Report.txt",
          name: "Report",
          documentKind: "text",
          folderLabel: "Docs",
          size: 16,
        },
      ],
      notes: [],
      unready: [],
    });

    await store.sync(
      "conv-index",
      [sampleItem("Docs/Report.txt", "Report body.\n")],
      renderedIndex,
      undefined,
      1_000,
    );

    const indexPath = join(convDir, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE);
    const indexText = await readFile(indexPath, "utf8");
    const headerLines = indexText.split("\n").slice(0, 4);
    expect(
      headerLines.some((line) => /replaces this folder/i.test(line) && /removed/i.test(line)),
    ).toBe(true);

    // Add files inside our mirrored folder AND beside it.
    const addedInside = join(convDir, CONVERSATION_LIBRARY_DIR, "user-extra.txt");
    const addedNested = join(convDir, CONVERSATION_LIBRARY_DIR, "extra-sub", "nested.txt");
    const besideFile = join(convDir, "keep-beside.txt");
    const besideSubFile = join(convDir, "my-notes", "keep.txt");
    await writeFile(addedInside, "inside\n", "utf8");
    await mkdir(join(convDir, CONVERSATION_LIBRARY_DIR, "extra-sub"), { recursive: true });
    await writeFile(addedNested, "nested\n", "utf8");
    await writeFile(besideFile, "beside\n", "utf8");
    await mkdir(join(convDir, "my-notes"), { recursive: true });
    await writeFile(besideSubFile, "beside nested\n", "utf8");

    // Next sync removes files added inside, never touches files beside the folder.
    await store.sync(
      "conv-index",
      [sampleItem("Docs/Report.txt", "Report body.\n")],
      renderedIndex,
      undefined,
      2_000,
    );
    expect(existsSync(addedInside)).toBe(false);
    expect(existsSync(addedNested)).toBe(false);
    expect(await readFile(besideFile, "utf8")).toBe("beside\n");
    expect(await readFile(besideSubFile, "utf8")).toBe("beside nested\n");

    // A User file placed inside our recorded library/ folder is also removed with it on clear (#4392).
    const addedBeforeClear = join(convDir, CONVERSATION_LIBRARY_DIR, "user-before-clear.txt");
    await writeFile(addedBeforeClear, "inside before clear\n", "utf8");
    expect(existsSync(addedBeforeClear)).toBe(true);

    await store.clear("conv-index");
    expect(existsSync(addedBeforeClear)).toBe(false);
    expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(await readFile(besideFile, "utf8")).toBe("beside\n");
    expect(await readFile(besideSubFile, "utf8")).toBe("beside nested\n");
  });

  test("3: log line for a kept folder (no record, no manifest) is written once per folder per run, without names", async () => {
    const base = await makeTempDir("im-4392-logonce-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    const keptA = join(root, "conv-secret-alpha");
    const keptB = join(root, "conv-secret-beta");
    await mkdir(join(keptA, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(keptA, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
      `${CONVERSATION_INDEX_HEADER}\n`,
      "utf8",
    );
    await writeFile(join(keptA, CONVERSATION_LIBRARY_DIR, "private-alpha.txt"), "alpha\n", "utf8");

    const { log, warnings } = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
      log,
    });

    // Three passes over the same kept folder give exactly one warning line, without names;
    // each asked clear still says the folder is there.
    await expect(store.clearAll()).rejects.toMatchObject({ folderPath: keptA });
    await expect(store.clearAll()).rejects.toMatchObject({ folderPath: keptA });
    await store.evict?.({ nowMs: 1_000, idleMs: 1_000 });

    const orphanWarnings = warnings.filter(
      (w) => w.event === "agents.conversationFiles.ambiguousOrphan",
    );
    expect(orphanWarnings).toHaveLength(1);
    const serialized = JSON.stringify(orphanWarnings);
    expect(serialized).not.toContain("conv-secret-alpha");
    expect(serialized).not.toContain("private-alpha.txt");
    expect(existsSync(join(keptA, CONVERSATION_LIBRARY_DIR, "private-alpha.txt"))).toBe(true);

    // A second distinct kept folder in the same run gets its own one log line.
    await mkdir(join(keptB, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(keptB, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
      `${CONVERSATION_INDEX_HEADER}\n`,
      "utf8",
    );
    const bothTold = {
      errors: expect.arrayContaining([
        expect.objectContaining({ folderPath: keptA }),
        expect.objectContaining({ folderPath: keptB }),
      ]),
    };
    await expect(store.clearAll()).rejects.toMatchObject(bothTold);
    await expect(store.clearAll()).rejects.toMatchObject(bothTold);
    const afterSecond = warnings.filter(
      (w) => w.event === "agents.conversationFiles.ambiguousOrphan",
    );
    expect(afterSecond).toHaveLength(2);
    expect(JSON.stringify(afterSecond)).not.toContain("conv-secret-beta");
  });

  test("4a & 4b: tracked folder skipped by safety check fails clear() and clearAll(), keeps record and folder, and clears once safe again", async () => {
    for (const mode of ["clear", "clearAll"] as const) {
      const base = await makeTempDir(`im-4392-skip-${mode}-`);
      const root = join(base, "conversations");
      const outside = join(base, "outside-target");
      const stateFile = join(base, "state.json");
      const convDir = join(root, "conv-tracked");
      await mkdir(root, { recursive: true });

      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });
      await store.sync(
        "conv-tracked",
        [sampleItem("Docs/Budget.txt", "Budget figures.\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );

      // Replace the tracked conversation dir with a symlink pointing outside root so safety skips it.
      await rename(convDir, outside);
      await symlink(outside, convDir);

      if (mode === "clear") {
        await expect(store.clear("conv-tracked")).rejects.toThrow();
      } else {
        await expect(store.clearAll()).rejects.toThrow();
      }

      // Record must still be saved in stateFile, and the folder must remain untouched.
      const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
        conversations: Record<string, { folder: string; libraryDir: string }>;
      };
      expect(saved.conversations["conv-tracked"]).toBeDefined();
      expect(existsSync(join(outside, CONVERSATION_LIBRARY_DIR, "Docs/Budget.txt"))).toBe(true);

      // Restore the real directory inside root; a later clear succeeds and removes it cleanly.
      await rm(convDir);
      await rename(outside, convDir);
      if (mode === "clear") {
        await store.clear("conv-tracked");
      } else {
        await store.clearAll();
      }
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(convDir, MANIFEST_FILE))).toBe(false);
      const afterClear = JSON.parse(await readFile(stateFile, "utf8")) as {
        conversations: Record<string, unknown>;
      };
      expect(afterClear.conversations["conv-tracked"]).toBeUndefined();
    }
  });

  test("4c, 4d & 4e: unrelated outside record still removes verified current folder; no-record clear is a no-op; failed state save deletes nothing", async () => {
    // 4c: unrelated record points outside root while current folder inside root is verified.
    const baseC = await makeTempDir("im-4392-unrelated-");
    const rootC = join(baseC, "conversations");
    const outsideC = join(baseC, "outside-old");
    const stateFileC = join(baseC, "state.json");
    const currentDir = join(rootC, "conv-moved");
    await mkdir(rootC, { recursive: true });
    await mkdir(join(outsideC, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(join(outsideC, CONVERSATION_LIBRARY_DIR, "old.txt"), "stay outside\n", "utf8");

    const storeC = createConversationFilesStore({
      folderOf: (key) => join(rootC, key),
      conversationsRoot: () => rootC,
      stateFile: stateFileC,
    });
    await storeC.sync(
      "conv-moved",
      [sampleItem("Docs/Current.txt", "Current copy.\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    // Point the saved record to the unrelated outside-root folder, then clear on a fresh store.
    await writeFile(
      stateFileC,
      JSON.stringify({
        version: 1,
        conversations: {
          "conv-moved": {
            folder: outsideC,
            libraryDir: CONVERSATION_LIBRARY_DIR,
            fileCount: 1,
            totalBytes: 10,
            lastUsedAt: 1_000,
          },
        },
      }),
      "utf8",
    );
    const freshStoreC = createConversationFilesStore({
      folderOf: (key) => join(rootC, key),
      conversationsRoot: () => rootC,
      stateFile: stateFileC,
    });
    await expect(freshStoreC.clear("conv-moved")).rejects.toThrow();
    // Verified current folder WAS removed, while outside-root folder and its record stayed.
    expect(existsSync(join(currentDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(currentDir, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(outsideC, CONVERSATION_LIBRARY_DIR, "old.txt"), "utf8")).toBe(
      "stay outside\n",
    );
    const savedC = JSON.parse(await readFile(stateFileC, "utf8")) as {
      conversations: Record<string, { folder: string }>;
    };
    expect(savedC.conversations["conv-moved"]?.folder).toBe(outsideC);

    // 4d: no-record conversation stays a no-op (even if its folder is absent or unsafe).
    await expect(freshStoreC.clear("never-tracked")).resolves.toBeUndefined();
    const unsafeLink = join(rootC, "untracked-link");
    await symlink(outsideC, unsafeLink);
    await expect(freshStoreC.clear("untracked-link")).resolves.toBeUndefined();
    expect(await readFile(join(outsideC, CONVERSATION_LIBRARY_DIR, "old.txt"), "utf8")).toBe(
      "stay outside\n",
    );

    // 4e: failed state save still deletes nothing on disk.
    const baseE = await makeTempDir("im-4392-savefail-");
    const rootE = join(baseE, "conversations");
    const stateParentE = join(baseE, "state-parent");
    const stateDirE = join(stateParentE, "sub");
    const stateFileE = join(stateDirE, "state.json");
    await mkdir(rootE, { recursive: true });
    await mkdir(stateDirE, { recursive: true });

    const storeE = createConversationFilesStore({
      folderOf: (key) => join(rootE, key),
      conversationsRoot: () => rootE,
      stateFile: stateFileE,
    });
    await storeE.sync(
      "conv-save-fail",
      [sampleItem("Docs/Keep.txt", "Do not delete on save fail.\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await chmod(stateParentE, 0o000);
    try {
      await expect(storeE.clear("conv-save-fail")).rejects.toThrow();
      expect(
        await readFile(
          join(rootE, "conv-save-fail", CONVERSATION_LIBRARY_DIR, "Docs/Keep.txt"),
          "utf8",
        ),
      ).toBe("Do not delete on save fail.\n");
      expect(existsSync(join(rootE, "conv-save-fail", MANIFEST_FILE))).toBe(true);
    } finally {
      await chmod(stateParentE, 0o700);
    }
  });
});
