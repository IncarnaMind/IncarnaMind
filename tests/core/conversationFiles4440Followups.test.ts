/**
 * Tests for the four `#4440` review follow-ups (Part of `#4392`, comment 7749608895):
 * 1. Verify-then-remove for inside-root safety failures: complete 6 × 3 case table
 *    (link to folder inside root, link to folder outside root, link to file, dangling link,
 *    TOCTOU link swap between check and remove, real folder holding a link — each with
 *    record intact, missing, and tampered) plus link to another tracked conversation and switch-off.
 * 2. Unverified old copy tells the User once per folder per run, in plain words with its path,
 *    both via `agents.filesClearLeftBehind` (for the active window / Settings notice) and in
 *    `files-clear-failed` Activity, without leaking parent paths in logs and silent when switch off.
 * 3. Chinese Note and Document `INDEX.txt` byte sizes reflect actual UTF-8 byte counts on disk
 *    (not character counts) with the dead `utf8BytesOf` call removed from `conversationFilesSync.ts`.
 * 4. Unverified folders and persistent revoke/evict failures log at most once per folder/pairing
 *    per run across five consecutive idle sweeps (store `evict()` and Core `retryPendingRevokes`).
 */

import { existsSync, lstatSync, statSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import {
  type ConversationFilesAdapter,
  UnverifiedConversationFolderError,
} from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  formatByteSize,
} from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import {
  clearOneConversationFolder,
  MAX_UNSAFE_RECORD_SKIPS,
} from "../../src/main/conversationFilesEvict";
import { createHostConversationFilesAdapters } from "../../src/main/conversationFilesHost";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { createConversationFilesState } from "../../src/main/conversationFilesState";
import {
  removeVerifiedSubfolder,
  verifyManifestOwnsDirWithIds,
} from "../../src/main/conversationFilesVerifiedRemove";
import { activityWords } from "../../src/renderer/src/components/agents/agentWords";
import { translate } from "../../src/shared/i18n";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

interface Agent {
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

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

function captureWarnings() {
  const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) =>
      warnings.push({ event, fields: fields as Record<string, unknown> | undefined }),
    error: () => undefined,
  };
  return { log, warnings };
}

const sampleItem = (relPath: string, body: string) => ({
  relPath,
  contentKey: `k:${relPath}:${body}`,
  readContent: () => body,
});

async function readStateMap(stateFile: string): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await readFile(stateFile, "utf8")) as {
    conversations?: Record<string, unknown>;
  };
  return parsed.conversations ?? {};
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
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
    }, 20_000);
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
}

async function waitUntil(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Condition was not met in time");
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to add ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function setupCoreEnv(options: {
  conversationsDir: string;
  stateFile: string;
  conversationFiles?: boolean;
  activeRoot?: () => string;
  log?: Logger;
  sweepMs?: number;
  idleMs?: number;
  onEvictDone?: () => void;
}) {
  const getRoot = options.activeRoot ?? (() => options.conversationsDir);
  const folderFor = async (key: string) => {
    const dir = join(getRoot(), key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const baseStore: ConversationFilesAdapter = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: getRoot,
    stateFile: options.stateFile,
    logAmbiguousOrphans: options.conversationFiles !== false,
    ...(options.sweepMs !== undefined || options.idleMs !== undefined
      ? {
          bounds: {
            ...(options.sweepMs !== undefined && { sweepMs: options.sweepMs }),
            ...(options.idleMs !== undefined && { idleMs: options.idleMs }),
          },
        }
      : {}),
    log: options.log,
  });
  const store: ConversationFilesAdapter = options.onEvictDone
    ? {
        ...baseStore,
        async evict(evictOpts) {
          const result = (await baseStore.evict?.(evictOpts)) ?? 0;
          options.onEvictDone?.();
          return result;
        },
      }
    : baseStore;
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request: RunRequest): Promise<RunEnd> {
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        return { kind: "finished", reply: "Ok." };
      } finally {
        await agent.close?.();
      }
    },
  };
  const { core } = await startAgentsCore(checkingModel({}), {
    ownAi: runner,
    ...(options.conversationFiles !== false && { conversationFiles: true }),
    conversationFilesStore: store,
    ...(options.log && { log: options.log }),
  });
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
  });
  return { core, pairing, events, store };
}

describe("PR #4440 review follow-ups (#4392)", () => {
  describe("Item 1: verify-then-remove for inside-root safety failures (6 × 3 case table)", () => {
    for (const placement of ["inside-root", "outside-root"] as const) {
      it(`link to a folder (${placement}): inside-root intact removes only verified copy; outside-root or missing/tampered keeps record, fails with target folder, and touches nothing`, async () => {
        const base = await makeTempDir(`im-4440-link-${placement}-`);
        const root = join(base, "conversations");
        const outside = join(base, "outside");
        const stateFile = join(base, "state.json");
        await mkdir(root, { recursive: true });
        await mkdir(outside, { recursive: true });

        const { log, warnings } = captureWarnings();
        const store = createConversationFilesStore({
          folderOf: (key) => join(root, key),
          conversationsRoot: () => root,
          stateFile,
          log,
        });

        const destParent = placement === "inside-root" ? root : outside;

        // (a) Record intact:
        // - inside-root: 3rd clear verifies target by manifest, removes ONLY our copy + manifest,
        //   keeps sibling User file & symlink untouched, and drops the record.
        // - outside-root: NEVER removes anything outside our root; keeps record, keeps failing with
        //   the target folder path, and leaves library/, manifest, sibling file, and link untouched.
        await store.sync(
          "conv-intact",
          [sampleItem("Docs/Secret.txt", "Secret copy\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        const intactMoved = join(destParent, "moved-intact");
        await rename(join(root, "conv-intact"), intactMoved);
        await writeFile(join(intactMoved, "user-note.txt"), "User sibling file\n", "utf8");
        await symlink(intactMoved, join(root, "conv-intact"));
        const realIntactMoved = await realpath(intactMoved);

        if (placement === "inside-root") {
          for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
            let err: unknown;
            try {
              await store.clear("conv-intact");
            } catch (e) {
              err = e;
            }
            expect(err).toBeInstanceOf(UnverifiedConversationFolderError);
            expect((err as UnverifiedConversationFolderError).folderPath).toBe(realIntactMoved);
            expect(existsSync(join(intactMoved, CONVERSATION_LIBRARY_DIR, "Docs/Secret.txt"))).toBe(
              true,
            );
          }
          await expect(store.clear("conv-intact")).resolves.toBeUndefined();
          expect(existsSync(join(intactMoved, CONVERSATION_LIBRARY_DIR))).toBe(false);
          expect(existsSync(join(intactMoved, MANIFEST_FILE))).toBe(false);
          expect(await readFile(join(intactMoved, "user-note.txt"), "utf8")).toBe(
            "User sibling file\n",
          );
          expect(lstatSync(join(root, "conv-intact")).isSymbolicLink()).toBe(true);
          expect((await readStateMap(stateFile))["conv-intact"]).toBeUndefined();
        } else {
          for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
            let err: unknown;
            try {
              await store.clear("conv-intact");
            } catch (e) {
              err = e;
            }
            expect(err).toBeInstanceOf(UnverifiedConversationFolderError);
            expect((err as UnverifiedConversationFolderError).folderPath).toBe(realIntactMoved);
          }
          expect(
            await readFile(join(intactMoved, CONVERSATION_LIBRARY_DIR, "Docs/Secret.txt"), "utf8"),
          ).toBe("Secret copy\n");
          expect(existsSync(join(intactMoved, MANIFEST_FILE))).toBe(true);
          expect(await readFile(join(intactMoved, "user-note.txt"), "utf8")).toBe(
            "User sibling file\n",
          );
          expect(lstatSync(join(root, "conv-intact")).isSymbolicLink()).toBe(true);
          expect((await readStateMap(stateFile))["conv-intact"]).toBeDefined();
        }

        // (b) Record missing (manifest removed): 3rd+ clear keeps record, keeps failing with target
        // folder path, and leaves target untouched.
        await store.sync(
          "conv-missing",
          [sampleItem("Docs/A.txt", "Copy A\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        const missingMoved = join(destParent, "moved-missing");
        await rename(join(root, "conv-missing"), missingMoved);
        await rm(join(missingMoved, MANIFEST_FILE));
        await symlink(missingMoved, join(root, "conv-missing"));
        const realMissingMoved = await realpath(missingMoved);

        for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
          let err: unknown;
          try {
            await store.clear("conv-missing");
          } catch (e) {
            err = e;
          }
          expect(err).toBeInstanceOf(UnverifiedConversationFolderError);
          expect((err as UnverifiedConversationFolderError).folderPath).toBe(realMissingMoved);
        }
        expect(
          await readFile(join(missingMoved, CONVERSATION_LIBRARY_DIR, "Docs/A.txt"), "utf8"),
        ).toBe("Copy A\n");
        expect((await readStateMap(stateFile))["conv-missing"]).toBeDefined();

        // (c) Record tampered (User file added to library/ and INDEX.txt modified): 3rd+ clear keeps record,
        // keeps failing, and NEVER deletes the User's file or anything in target.
        await store.sync(
          "conv-tampered-extra",
          [sampleItem("Docs/B.txt", "Copy B\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        const extraMoved = join(destParent, "moved-extra");
        await rename(join(root, "conv-tampered-extra"), extraMoved);
        await writeFile(
          join(extraMoved, CONVERSATION_LIBRARY_DIR, "user-added.txt"),
          "User work\n",
          "utf8",
        );
        await symlink(extraMoved, join(root, "conv-tampered-extra"));

        await store.sync(
          "conv-tampered-index",
          [sampleItem("Docs/C.txt", "Copy C\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        const indexMoved = join(destParent, "moved-index");
        await rename(join(root, "conv-tampered-index"), indexMoved);
        await writeFile(
          join(indexMoved, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
          "User edited index\n",
          "utf8",
        );
        await symlink(indexMoved, join(root, "conv-tampered-index"));

        for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
          await expect(store.clear("conv-tampered-extra")).rejects.toBeInstanceOf(
            UnverifiedConversationFolderError,
          );
          await expect(store.clear("conv-tampered-index")).rejects.toBeInstanceOf(
            UnverifiedConversationFolderError,
          );
        }
        expect(
          await readFile(join(extraMoved, CONVERSATION_LIBRARY_DIR, "user-added.txt"), "utf8"),
        ).toBe("User work\n");
        expect(
          await readFile(
            join(indexMoved, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
            "utf8",
          ),
        ).toBe("User edited index\n");
        const stateAfter = await readStateMap(stateFile);
        expect(stateAfter["conv-tampered-extra"]).toBeDefined();
        expect(stateAfter["conv-tampered-index"]).toBeDefined();
        // Structured logs never include parent paths.
        expect(JSON.stringify(warnings)).not.toContain(base);
      });
    }

    it("link to another conversation inside root refuses removal via both isOwnedByAnotherKey (legacy manifest) and manifest.conversationKey (untracked copy) independently", async () => {
      const base = await makeTempDir("im-4440-link-other-conv-");
      const root = join(base, "conversations");
      const stateFile = join(base, "state.json");
      await mkdir(root, { recursive: true });

      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });

      // (a) Legacy manifest without conversationKey while conv-two is tracked in state.json:
      // ONLY isOwnedByAnotherKey prevents conv-one's clear from removing conv-two's copy.
      await store.sync(
        "conv-one",
        [sampleItem("Docs/One.txt", "One\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await store.sync(
        "conv-two",
        [sampleItem("Docs/Two.txt", "Two\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      const twoManifestPath = join(root, "conv-two", MANIFEST_FILE);
      const twoManifest = JSON.parse(await readFile(twoManifestPath, "utf8")) as Record<
        string,
        unknown
      >;
      delete twoManifest.conversationKey;
      await writeFile(twoManifestPath, JSON.stringify(twoManifest), "utf8");
      await rm(join(root, "conv-one"), { recursive: true, force: true });
      await symlink(join(root, "conv-two"), join(root, "conv-one"));

      for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
        await expect(store.clear("conv-one")).rejects.toBeInstanceOf(
          UnverifiedConversationFolderError,
        );
      }
      expect(
        await readFile(join(root, "conv-two", CONVERSATION_LIBRARY_DIR, "Docs/Two.txt"), "utf8"),
      ).toBe("Two\n");
      expect((await readStateMap(stateFile))["conv-one"]).toBeDefined();

      // (b) Target folder is NOT in state.json or knownFolders, while its manifest carries
      // conversationKey: "conv-other": ONLY manifest.conversationKey !== key prevents deletion.
      await store.sync(
        "conv-three",
        [sampleItem("Docs/Three.txt", "Three\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await store.sync(
        "conv-other",
        [sampleItem("Docs/Other.txt", "Other\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      const untrackedOther = join(root, "untracked-other");
      await rename(join(root, "conv-other"), untrackedOther);
      const rawState = JSON.parse(await readFile(stateFile, "utf8")) as {
        version: 1;
        conversations: Record<string, unknown>;
      };
      delete rawState.conversations["conv-other"];
      await writeFile(stateFile, JSON.stringify(rawState), "utf8");
      await rm(join(root, "conv-three"), { recursive: true, force: true });
      await symlink(untrackedOther, join(root, "conv-three"));

      const freshStore = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });
      for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
        await expect(freshStore.clear("conv-three")).rejects.toBeInstanceOf(
          UnverifiedConversationFolderError,
        );
      }
      expect(
        await readFile(join(untrackedOther, CONVERSATION_LIBRARY_DIR, "Docs/Other.txt"), "utf8"),
      ).toBe("Other\n");
      expect((await readStateMap(stateFile))["conv-three"]).toBeDefined();
    });

    it("link to a file and dangling link: intact, missing, and tampered records all keep target and symlink untouched and keep tracked clears failing", async () => {
      const base = await makeTempDir("im-4440-link-file-dangling-");
      const root = join(base, "conversations");
      const outside = join(base, "outside");
      const stateFile = join(base, "state.json");
      await mkdir(root, { recursive: true });
      await mkdir(outside, { recursive: true });

      const secretFile = join(outside, "secret.txt");
      await writeFile(secretFile, "Do not touch\n", "utf8");

      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });

      // Link to file: (a) tracked intact, (b) unrecorded/missing record, (c) tampered state record.
      await store.sync(
        "conv-file-intact",
        [sampleItem("Docs/F.txt", "F\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-file-intact"), { recursive: true, force: true });
      await symlink(secretFile, join(root, "conv-file-intact"));

      await symlink(secretFile, join(root, "conv-file-unrecorded"));

      await store.sync(
        "conv-file-tampered",
        [sampleItem("Docs/F2.txt", "F2\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-file-tampered"), { recursive: true, force: true });
      await symlink(secretFile, join(root, "conv-file-tampered"));

      // Dangling link: (a) tracked intact, (b) unrecorded/missing record, (c) tampered state record.
      await store.sync(
        "conv-dangling-intact",
        [sampleItem("Docs/D.txt", "D\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-dangling-intact"), { recursive: true, force: true });
      await symlink(join(outside, "missing-target-1"), join(root, "conv-dangling-intact"));

      await symlink(join(outside, "missing-target-2"), join(root, "conv-dangling-unrecorded"));

      await store.sync(
        "conv-dangling-tampered",
        [sampleItem("Docs/D2.txt", "D2\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-dangling-tampered"), { recursive: true, force: true });
      await symlink(join(outside, "missing-target-3"), join(root, "conv-dangling-tampered"));

      // Tamper the two tampered state records with a different candidate libraryDir.
      const stateJson = JSON.parse(await readFile(stateFile, "utf8")) as {
        version: 1;
        conversations: Record<string, { folder: string; libraryDir: string; fileCount: number }>;
      };
      if (stateJson.conversations["conv-file-tampered"]) {
        stateJson.conversations["conv-file-tampered"].libraryDir = "incarnamind-library";
      }
      if (stateJson.conversations["conv-dangling-tampered"]) {
        stateJson.conversations["conv-dangling-tampered"].libraryDir = "incarnamind-library";
      }
      await writeFile(stateFile, JSON.stringify(stateJson), "utf8");

      const freshStore = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });

      for (const tracked of [
        "conv-file-intact",
        "conv-file-tampered",
        "conv-dangling-intact",
        "conv-dangling-tampered",
      ]) {
        for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
          await expect(freshStore.clear(tracked)).rejects.toBeInstanceOf(
            UnverifiedConversationFolderError,
          );
        }
      }
      // Unrecorded links are left untouched by clear and evict.
      await freshStore.clear("conv-file-unrecorded");
      await freshStore.clear("conv-dangling-unrecorded");
      await freshStore.evict?.({ nowMs: 999_999, idleMs: 1_000 });

      expect(await readFile(secretFile, "utf8")).toBe("Do not touch\n");
      for (const linkName of [
        "conv-file-intact",
        "conv-file-unrecorded",
        "conv-file-tampered",
        "conv-dangling-intact",
        "conv-dangling-unrecorded",
        "conv-dangling-tampered",
      ]) {
        expect(lstatSync(join(root, linkName)).isSymbolicLink()).toBe(true);
      }
      const stateAfter = await readStateMap(stateFile);
      expect(stateAfter["conv-file-intact"]).toBeDefined();
      expect(stateAfter["conv-file-tampered"]).toBeDefined();
      expect(stateAfter["conv-dangling-intact"]).toBeDefined();
      expect(stateAfter["conv-dangling-tampered"]).toBeDefined();
    });

    it("link swapped in between check and remove (TOCTOU Window A & Window B): inside-root intact removes verified copy; outside-root, missing/tampered, subfolder User file, and folder dev/ino swaps abort untouched", async () => {
      // Window A: swap root/conv to a symlink right when state.delete runs (between canSafelyClearDir and removeMirroredFolder).
      for (const scenario of [
        { placement: "inside-root", mode: "intact" },
        { placement: "inside-root", mode: "missing" },
        { placement: "inside-root", mode: "tampered" },
        { placement: "outside-root", mode: "intact" },
      ] as const) {
        const base = await makeTempDir(`im-4440-toctou-a-${scenario.placement}-${scenario.mode}-`);
        const root = join(base, "conversations");
        const outside = join(base, "outside");
        const stateFile = join(base, "state.json");
        await mkdir(root, { recursive: true });
        await mkdir(outside, { recursive: true });

        const seed = createConversationFilesStore({
          folderOf: (key) => join(root, key),
          conversationsRoot: () => root,
          stateFile,
        });
        await seed.sync(
          "conv-race",
          [sampleItem("Docs/Race.txt", "Race copy\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        // Prime unsafeSkipCount to MAX_UNSAFE_RECORD_SKIPS - 1 so the swapped clear is the 3rd attempt.
        const st = JSON.parse(await readFile(stateFile, "utf8")) as {
          version: 1;
          conversations: Record<string, Record<string, unknown>>;
        };
        if (st.conversations["conv-race"]) {
          st.conversations["conv-race"].unsafeSkipCount = MAX_UNSAFE_RECORD_SKIPS - 1;
        }
        await writeFile(stateFile, JSON.stringify(st), "utf8");

        const movedTarget = join(
          scenario.placement === "inside-root" ? root : outside,
          "moved-race",
        );
        const realState = createConversationFilesState(stateFile);
        const wrappedState: typeof realState = {
          ...realState,
          async delete(key: string) {
            await realState.delete(key);
            if (key === "conv-race" && !existsSync(movedTarget)) {
              await rename(join(root, "conv-race"), movedTarget);
              if (scenario.mode === "missing") {
                await rm(join(movedTarget, MANIFEST_FILE));
              } else if (scenario.mode === "tampered") {
                await writeFile(
                  join(movedTarget, CONVERSATION_LIBRARY_DIR, "user-race.txt"),
                  "Keep user race file\n",
                  "utf8",
                );
              }
              await symlink(movedTarget, join(root, "conv-race"));
            }
          },
        };

        let reportedPath: string | undefined;
        const outcome = await clearOneConversationFolder(
          {
            state: wrappedState,
            knownKeys: new Set(["conv-race"]),
            knownFolders: new Map([["conv-race", join(root, "conv-race")]]),
            folderOf: (key) => join(root, key),
            currentRoot: async () => root,
          },
          "conv-race",
          {
            onSkippedFolder: (folderPath) => {
              reportedPath = folderPath;
            },
          },
        );

        if (scenario.placement === "inside-root" && scenario.mode === "intact") {
          expect(outcome).toBe("removed");
          expect(existsSync(join(movedTarget, CONVERSATION_LIBRARY_DIR))).toBe(false);
          expect(existsSync(join(movedTarget, MANIFEST_FILE))).toBe(false);
          expect((await readStateMap(stateFile))["conv-race"]).toBeUndefined();
        } else {
          expect(outcome).toBe("skipped");
          expect(reportedPath).toBe(await realpath(movedTarget));
          expect(
            await readFile(join(movedTarget, CONVERSATION_LIBRARY_DIR, "Docs/Race.txt"), "utf8"),
          ).toBe("Race copy\n");
          if (scenario.mode === "tampered") {
            expect(
              await readFile(join(movedTarget, CONVERSATION_LIBRARY_DIR, "user-race.txt"), "utf8"),
            ).toBe("Keep user race file\n");
          }
          expect((await readStateMap(stateFile))["conv-race"]).toBeDefined();
        }
      }

      // Window B: mutation AFTER verifyManifestOwnsDirWithIds and BEFORE removeVerifiedSubfolder
      // (including subfolder User file for rmdir vs rm -rf, and folder dev/ino swaps).
      for (const mutation of [
        "swap-target-link",
        "swap-file-link",
        "add-user-file",
        "add-user-file-in-subdir",
        "swap-manifest-link",
        "swap-folder-inode",
        "mismatch-folder-dev",
        "swap-folder-link",
      ] as const) {
        const base = await makeTempDir(`im-4440-toctou-b-${mutation}-`);
        const root = join(base, "conversations");
        const victim = join(base, "victim");
        const stateFile = join(base, "state.json");
        await mkdir(root, { recursive: true });
        await mkdir(victim, { recursive: true });
        const victimFile = join(victim, "precious.txt");
        await writeFile(victimFile, "Precious\n", "utf8");

        const seed = createConversationFilesStore({
          folderOf: (key) => join(root, key),
          conversationsRoot: () => root,
          stateFile,
        });
        const convDir = join(root, "conv-b");
        await seed.sync(
          "conv-b",
          [sampleItem("Docs/Sub/Item.txt", "Item\n")],
          `${CONVERSATION_INDEX_HEADER}\n`,
          undefined,
          1_000,
        );
        const manifest = JSON.parse(await readFile(join(convDir, MANIFEST_FILE), "utf8"));
        const verified = await verifyManifestOwnsDirWithIds(convDir, manifest);
        expect(verified).not.toBeNull();
        if (!verified) continue;

        let verifiedArg = verified;
        let origDirForLink = convDir;
        if (mutation === "swap-target-link") {
          await rm(join(convDir, CONVERSATION_LIBRARY_DIR), { recursive: true, force: true });
          await symlink(victim, join(convDir, CONVERSATION_LIBRARY_DIR));
        } else if (mutation === "swap-file-link") {
          await rm(join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Sub/Item.txt"));
          await symlink(victimFile, join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Sub/Item.txt"));
        } else if (mutation === "add-user-file") {
          await writeFile(
            join(convDir, CONVERSATION_LIBRARY_DIR, "raced-user.txt"),
            "User arrived late\n",
            "utf8",
          );
        } else if (mutation === "add-user-file-in-subdir") {
          await writeFile(
            join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Sub/raced-in-subdir.txt"),
            "User arrived inside subdir\n",
            "utf8",
          );
        } else if (mutation === "swap-manifest-link") {
          await rm(join(convDir, MANIFEST_FILE));
          await symlink(victimFile, join(convDir, MANIFEST_FILE));
        } else if (mutation === "swap-folder-inode") {
          // Replace convDir with a brand-new real directory holding the exact same moved library/
          // and manifest so targetDev/Ino, files, and manifestDev/Ino all match — only folderIno differs.
          const origDir = join(root, "conv-b-orig");
          await rename(convDir, origDir);
          await mkdir(convDir);
          await rename(
            join(origDir, CONVERSATION_LIBRARY_DIR),
            join(convDir, CONVERSATION_LIBRARY_DIR),
          );
          await rename(join(origDir, MANIFEST_FILE), join(convDir, MANIFEST_FILE));
          expect(lstatSync(convDir, { bigint: true }).ino).not.toBe(verified.folderIno);
          expect(lstatSync(join(convDir, CONVERSATION_LIBRARY_DIR), { bigint: true }).ino).toBe(
            verified.targetIno,
          );
        } else if (mutation === "mismatch-folder-dev") {
          verifiedArg = { ...verified, folderDev: verified.folderDev + 1n };
        } else if (mutation === "swap-folder-link") {
          origDirForLink = join(root, "conv-b-moved");
          await rename(convDir, origDirForLink);
          await symlink(origDirForLink, convDir);
        }

        const result = await removeVerifiedSubfolder(convDir, verifiedArg);
        expect(result).toBe("skipped");
        expect(await readFile(victimFile, "utf8")).toBe("Precious\n");
        if (mutation === "add-user-file") {
          expect(
            await readFile(join(convDir, CONVERSATION_LIBRARY_DIR, "raced-user.txt"), "utf8"),
          ).toBe("User arrived late\n");
        } else if (mutation === "add-user-file-in-subdir") {
          expect(
            await readFile(
              join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Sub/raced-in-subdir.txt"),
              "utf8",
            ),
          ).toBe("User arrived inside subdir\n");
        } else if (
          mutation === "swap-folder-inode" ||
          mutation === "mismatch-folder-dev" ||
          mutation === "swap-folder-link"
        ) {
          expect(
            await readFile(
              join(origDirForLink, CONVERSATION_LIBRARY_DIR, "Docs/Sub/Item.txt"),
              "utf8",
            ),
          ).toBe("Item\n");
          expect(existsSync(join(origDirForLink, MANIFEST_FILE))).toBe(true);
        }
      }
    });

    it("real folder holding a link (at library/, inside library/, or at manifest) with record intact, missing, or tampered never touches symlink targets", async () => {
      const base = await makeTempDir("im-4440-real-holding-link-");
      const root = join(base, "conversations");
      const oldRoot = join(base, "old-conversations");
      const victimDir = join(base, "victim-dir");
      const stateFile = join(base, "state.json");
      await mkdir(root, { recursive: true });
      await mkdir(oldRoot, { recursive: true });
      await mkdir(victimDir, { recursive: true });
      const victimFile = join(victimDir, "keep.txt");
      await writeFile(victimFile, "Keep victim safe\n", "utf8");

      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });

      // (a) Tracked real folder inside root with intact manifest + symlink inside library/ + symlink at library/ + symlink at manifest.
      await store.sync(
        "conv-in-file-link",
        [sampleItem("Docs/A.txt", "A\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await symlink(
        victimFile,
        join(root, "conv-in-file-link", CONVERSATION_LIBRARY_DIR, "link.txt"),
      );
      await store.clear("conv-in-file-link");
      expect(existsSync(join(root, "conv-in-file-link", CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(await readFile(victimFile, "utf8")).toBe("Keep victim safe\n");

      await store.sync(
        "conv-in-dir-link",
        [sampleItem("Docs/B.txt", "B\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-in-dir-link", CONVERSATION_LIBRARY_DIR), {
        recursive: true,
        force: true,
      });
      await symlink(victimDir, join(root, "conv-in-dir-link", CONVERSATION_LIBRARY_DIR));
      await store.clear("conv-in-dir-link");
      expect(existsSync(join(root, "conv-in-dir-link", CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(await readFile(victimFile, "utf8")).toBe("Keep victim safe\n");

      // (b) Unrecorded real folder inside root (record missing in state.json) holding a symlink with manifest intact, missing, or tampered:
      // verifyManifestOwnsDir rejects symlinks so nothing in target is touched.
      await store.sync(
        "conv-unrec-intact-link",
        [sampleItem("Docs/C.txt", "C\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await symlink(
        victimFile,
        join(root, "conv-unrec-intact-link", CONVERSATION_LIBRARY_DIR, "Docs/escape.txt"),
      );
      await store.sync(
        "conv-unrec-missing-link",
        [sampleItem("Docs/D.txt", "D\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(root, "conv-unrec-missing-link", MANIFEST_FILE));
      await symlink(
        victimDir,
        join(root, "conv-unrec-missing-link", CONVERSATION_LIBRARY_DIR, "escape-dir"),
      );
      await store.sync(
        "conv-unrec-tampered-link",
        [sampleItem("Docs/E.txt", "E\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await writeFile(join(root, "conv-unrec-tampered-link", MANIFEST_FILE), "{bad json", "utf8");
      await symlink(
        victimFile,
        join(root, "conv-unrec-tampered-link", CONVERSATION_LIBRARY_DIR, "escape.txt"),
      );
      // Clear state.json so all three become unrecorded orphans swept by evict().
      await writeFile(stateFile, JSON.stringify({ version: 1, conversations: {} }), "utf8");
      const orphanStore = createConversationFilesStore({
        folderOf: () => null,
        conversationsRoot: () => root,
        stateFile,
      });
      await orphanStore.evict?.({ nowMs: 999_999, idleMs: 1_000 });
      expect(await readFile(victimFile, "utf8")).toBe("Keep victim safe\n");
      expect(existsSync(join(root, "conv-unrec-intact-link", CONVERSATION_LIBRARY_DIR))).toBe(true);
      expect(existsSync(join(root, "conv-unrec-missing-link", CONVERSATION_LIBRARY_DIR))).toBe(
        true,
      );
      expect(existsSync(join(root, "conv-unrec-tampered-link", CONVERSATION_LIBRARY_DIR))).toBe(
        true,
      );

      // (c) Tracked outside-root real folder holding a link (at library/, inside library/, or at manifest):
      // 3rd+ clear keeps record, keeps failing, never touches victim.
      const oldStore = createConversationFilesStore({
        folderOf: (key) => join(oldRoot, key),
        conversationsRoot: () => oldRoot,
        stateFile,
      });
      await oldStore.sync(
        "conv-out-link-inside",
        [sampleItem("Docs/F.txt", "F\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await symlink(
        victimFile,
        join(oldRoot, "conv-out-link-inside", CONVERSATION_LIBRARY_DIR, "escape.txt"),
      );
      await oldStore.sync(
        "conv-out-link-manifest",
        [sampleItem("Docs/G.txt", "G\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await rm(join(oldRoot, "conv-out-link-manifest", MANIFEST_FILE));
      await symlink(victimFile, join(oldRoot, "conv-out-link-manifest", MANIFEST_FILE));

      const movedStore = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });
      for (const id of ["conv-out-link-inside", "conv-out-link-manifest"]) {
        for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
          await expect(movedStore.clear(id)).rejects.toBeInstanceOf(
            UnverifiedConversationFolderError,
          );
        }
      }
      expect(await readFile(victimFile, "utf8")).toBe("Keep victim safe\n");
      const finalState = await readStateMap(stateFile);
      expect(finalState["conv-out-link-inside"]).toBeDefined();
      expect(finalState["conv-out-link-manifest"]).toBeDefined();

      // Switch OFF: an unrecorded folder holding library/INDEX.txt produces zero warnings on sweep.
      const offLog = captureWarnings();
      const offAdapters = createHostConversationFilesAdapters(
        undefined,
        () => root,
        join(base, "state-off.json"),
        [],
        {},
        offLog.log,
      );
      expect(offAdapters.conversationFiles).toBeUndefined();
      await offAdapters.conversationFilesStore.evict?.({ nowMs: 999_999, idleMs: 1_000 });
      expect(offLog.warnings).toHaveLength(0);
    });
  });

  describe("Item 2: tells the User once per unverified folder per run with its path", () => {
    it("emits agents.filesClearLeftBehind once and records one files-clear-failed Activity carrying the folder path across repeated Local mode and Revoke clears, while switch off changes nothing", async () => {
      const base = await makeTempDir("im-4440-item2-");
      const oldRoot = join(base, "old-convs");
      const newRoot = join(base, "new-convs");
      const stateFile = join(base, "state.json");
      await mkdir(oldRoot, { recursive: true });
      await mkdir(newRoot, { recursive: true });

      let activeRoot = oldRoot;
      const { log, warnings } = captureWarnings();
      const env = await setupCoreEnv({
        conversationsDir: oldRoot,
        stateFile,
        activeRoot: () => activeRoot,
        log,
      });
      const leftBehind: string[] = [];
      env.core.on("agents.filesClearLeftBehind", ({ path }) => leftBehind.push(path));

      try {
        const folder = await env.core.createLibraryGroup({ name: "Item2", description: "" });
        const src = await createSourceFolder();
        await addDocToFolder(
          env.core,
          await writeSourceFile(src, "Fact.md", "Item 2 fact."),
          folder.id,
        );
        const mind = await env.core.createMind({ title: "Note 2", folderId: folder.id });
        const started = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Lay out files.",
        });
        expect((await waitTurnEnded(env.core, started, env.events)).state).toBe("landed");
        const convId = started.kind === "started" ? started.conversationId : "";
        const oldConvDir = join(oldRoot, convId);
        expect(existsSync(join(oldConvDir, CONVERSATION_LIBRARY_DIR))).toBe(true);

        // Make the old copy unverified (User file added inside library/) and move active root away.
        await writeFile(
          join(oldConvDir, CONVERSATION_LIBRARY_DIR, "user-added.txt"),
          "User file\n",
          "utf8",
        );
        activeRoot = newRoot;

        // First Local mode toggle asks to clear -> reports folder path ONCE via event and Activity.
        await env.core.setLocalOnly(true);
        // Second toggle off + on, plus Revoke consent -> must NOT repeat the same folder path!
        await env.core.setLocalOnly(false);
        await env.core.setLocalOnly(true);
        await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);
        await waitUntil(async () =>
          warnings.some((w) => w.event === "agents.conversationFiles.clearOnRevokeFailed"),
        );

        expect(leftBehind).toEqual([oldConvDir]);
        const activity = await env.core.listAgentActivity(env.pairing.id);
        const clearFails = activity.filter((a) => a.problem === "files-clear-failed");
        expect(clearFails).toHaveLength(1);
        expect(clearFails[0]?.tool).toBeNull();
        expect(clearFails[0]?.summary).toBe(oldConvDir);
        // Structured logs never leak the parent path.
        expect(JSON.stringify(warnings)).not.toContain(base);
      } finally {
        await env.core.close();
      }

      // Switch OFF: nothing changes — agents.filesClearLeftBehind never emits even if a leftover fails to clear.
      const offEnv = await setupCoreEnv({
        conversationsDir: newRoot,
        stateFile,
        conversationFiles: false,
      });
      const offLeftBehind: string[] = [];
      offEnv.core.on("agents.filesClearLeftBehind", ({ path }) => offLeftBehind.push(path));
      try {
        await offEnv.core.setLocalOnly(true);
        expect(offLeftBehind).toEqual([]);
      } finally {
        await offEnv.core.close();
      }
    });

    it("emits agents.filesClearLeftBehind once with the target folder (not the link) in both EN and zh-CN when a link points outside root and clear is triggered by deleting a Note or disconnecting the agent", async () => {
      const base = await makeTempDir("im-4440-item2-delete-disconnect-");
      const convRoot = join(base, "conversations");
      const outside = join(base, "outside");
      const stateFile = join(base, "state.json");
      await mkdir(convRoot, { recursive: true });
      await mkdir(outside, { recursive: true });

      const env = await setupCoreEnv({ conversationsDir: convRoot, stateFile });
      const leftBehind: string[] = [];
      env.core.on("agents.filesClearLeftBehind", ({ path }) => leftBehind.push(path));
      try {
        const folder = await env.core.createLibraryGroup({ name: "Item2Del", description: "" });
        const src = await createSourceFolder();
        await addDocToFolder(
          env.core,
          await writeSourceFile(src, "NoteFact.md", "Delete fact."),
          folder.id,
        );
        const mind = await env.core.createMind({ title: "Delete Note", folderId: folder.id });
        const started = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Lay out delete files.",
        });
        expect((await waitTurnEnded(env.core, started, env.events)).state).toBe("landed");
        const convId = started.kind === "started" ? started.conversationId : "";
        const convLinkPath = join(convRoot, convId);
        const movedTarget = join(outside, convId);
        await rename(convLinkPath, movedTarget);
        await symlink(movedTarget, convLinkPath);
        const realMovedTarget = await realpath(movedTarget);

        // Delete Note asks to clear -> succeeds without blocking, emits the TARGET folder path once
        // (not the link inside app data), leaves target untouched, and records Activity with target path.
        await env.core.deleteMind(mind.id);
        expect(leftBehind).toEqual([realMovedTarget]);
        expect(leftBehind[0]).not.toBe(convLinkPath);
        expect(existsSync(join(movedTarget, CONVERSATION_LIBRARY_DIR))).toBe(true);
        const activity = await env.core.listAgentActivity(env.pairing.id);
        const clearFails = activity.filter((a) => a.problem === "files-clear-failed");
        expect(clearFails).toHaveLength(1);
        expect(clearFails[0]?.summary).toBe(realMovedTarget);
        if (clearFails[0]) {
          const enText = activityWords(clearFails[0], (k, p) => translate("en", k, p));
          const zhText = activityWords(clearFails[0], (k, p) => translate("zh-CN", k, p));
          expect(enText).toContain(realMovedTarget);
          expect(enText).not.toContain(convLinkPath);
          expect(zhText).toContain(realMovedTarget);
          expect(zhText).not.toContain(convLinkPath);
        }

        // Disconnecting the agent triggers another clear of the same folder -> still emitted once total.
        await env.core.disconnectAgent(env.pairing.id);
        expect(leftBehind).toEqual([realMovedTarget]);
      } finally {
        await env.core.close();
      }
    });
  });

  describe("Item 3: Chinese Note and Document INDEX.txt sizes match UTF-8 byte counts on disk", () => {
    it("writes exact UTF-8 byte sizes (not character counts) in INDEX.txt for a multi-byte Chinese Note and Document", async () => {
      const base = await makeTempDir("im-4440-item3-");
      const convRoot = join(base, "conversations");
      const stateFile = join(base, "state.json");
      await mkdir(convRoot, { recursive: true });

      const env = await setupCoreEnv({ conversationsDir: convRoot, stateFile });
      try {
        const folder = await env.core.createLibraryGroup({ name: "季度资料", description: "" });
        const src = await createSourceFolder();
        // ~400 Chinese chars = ~1,200 UTF-8 bytes (>= 1 KB so formatByteSize yields "1.x KB",
        // whereas character count ~400 would format as "~400 B").
        const zhDocBody = "本季度收入同比增长百分之二十，毛利率保持稳定。".repeat(20);
        const zhNoteBody = "这是关于第二季度经营情况的中文复盘笔记内容。".repeat(20);
        expect(Buffer.byteLength(zhNoteBody, "utf8")).toBeGreaterThan(1024);
        expect(zhNoteBody.length).toBeLessThan(1024);

        await addDocToFolder(
          env.core,
          await writeSourceFile(src, "季度报告.md", zhDocBody),
          folder.id,
        );
        const otherMind = await env.core.createMind({ title: "中文复盘", folderId: folder.id });
        const client = await connectToMind(env.core, otherMind.id);
        writeMind(client, [note(zhNoteBody)]);
        await client.settled();
        client.doc.destroy();

        const askMind = await env.core.createMind({ title: "提问笔记", folderId: folder.id });
        const started = await env.core.askInNote({
          mindId: askMind.id,
          pairingId: env.pairing.id,
          words: "查看中文文档与笔记。",
        });
        expect((await waitTurnEnded(env.core, started, env.events)).state).toBe("landed");
        const convId = started.kind === "started" ? started.conversationId : "";

        const libDir = join(convRoot, convId, CONVERSATION_LIBRARY_DIR);
        const indexText = await readFile(join(libDir, CONVERSATION_INDEX_FILE), "utf8");
        const docLine = indexText.split("\n").find((line) => line.includes("季度报告"));
        const noteLine = indexText.split("\n").find((line) => line.includes("中文复盘"));
        expect(docLine).toBeDefined();
        expect(noteLine).toBeDefined();

        const docRel = docLine?.match(/^- library\/([^\s|]+)/)?.[1] ?? "";
        const noteRel = noteLine?.match(/^- library\/([^\s|]+)/)?.[1] ?? "";
        const docDiskBytes = statSync(join(libDir, docRel)).size;
        const noteDiskBytes = statSync(join(libDir, noteRel)).size;
        const noteDiskChars = (await readFile(join(libDir, noteRel), "utf8")).length;

        expect(docDiskBytes).toBeGreaterThan(zhDocBody.length);
        expect(noteDiskBytes).toBeGreaterThan(noteDiskChars);
        expect(formatByteSize(noteDiskBytes)).not.toBe(formatByteSize(noteDiskChars));
        expect(docLine).toContain(`| ${formatByteSize(docDiskBytes)}`);
        expect(noteLine).toContain(`| ${formatByteSize(noteDiskBytes)}`);
        expect(noteLine).not.toContain(`| ${formatByteSize(noteDiskChars)}`);
      } finally {
        await env.core.close();
      }
    });
  });

  describe("Item 4: unverified folders and persistent sweep failures log at most once per run across five idle sweeps", () => {
    it("deduplicates ambiguous orphans, unsafe/unverified tracked folders, persistent evictFailed, and Core retryPendingRevokes across 5 consecutive sweeps", async () => {
      const base = await makeTempDir("im-4440-item4-");
      const root = join(base, "conversations");
      const oldRoot = join(base, "old-conversations");
      const stateFile = join(base, "state.json");
      await mkdir(root, { recursive: true });
      await mkdir(oldRoot, { recursive: true });

      // 1) Unrecorded folder with library/INDEX.txt (no manifest) + forged/corrupt manifest folder.
      const orphanIndex = join(root, "conv-orphan-index");
      await mkdir(join(orphanIndex, CONVERSATION_LIBRARY_DIR), { recursive: true });
      await writeFile(
        join(orphanIndex, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
        `${CONVERSATION_INDEX_HEADER}\n`,
        "utf8",
      );
      const orphanBadManifest = join(root, "conv-orphan-bad-manifest");
      await mkdir(join(orphanBadManifest, CONVERSATION_LIBRARY_DIR), { recursive: true });
      await writeFile(join(orphanBadManifest, MANIFEST_FILE), "{corrupt", "utf8");

      // 2) Tracked outside-root folder with User file added, and tracked inside-root symlink with tampered INDEX.
      const seedOld = createConversationFilesStore({
        folderOf: (key) => join(oldRoot, key),
        conversationsRoot: () => oldRoot,
        stateFile,
      });
      await seedOld.sync(
        "conv-out-unverified",
        [sampleItem("Docs/Out.txt", "Out\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      await writeFile(
        join(oldRoot, "conv-out-unverified", CONVERSATION_LIBRARY_DIR, "user.txt"),
        "Keep\n",
        "utf8",
      );

      const seedNew = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });
      await seedNew.sync(
        "conv-sym-unverified",
        [sampleItem("Docs/Sym.txt", "Sym\n")],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );
      const symTarget = join(oldRoot, "moved-sym");
      await rename(join(root, "conv-sym-unverified"), symTarget);
      await writeFile(
        join(symTarget, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
        "Edited\n",
        "utf8",
      );
      await symlink(symTarget, join(root, "conv-sym-unverified"));

      const storeLog = captureWarnings();
      const sweepStore = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
        log: storeLog.log,
      });

      for (let i = 1; i <= 5; i += 1) {
        await sweepStore.evict?.({ nowMs: 100_000 + i * 10_000, idleMs: 1_000 });
      }
      expect(
        storeLog.warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
      ).toHaveLength(2);
      expect(
        storeLog.warnings.filter(
          (w) =>
            w.event === "agents.conversationFiles.outsideRootUnverified" &&
            w.fields?.folderId === "conv-out-unverified",
        ),
      ).toHaveLength(1);
      expect(
        storeLog.warnings.filter(
          (w) =>
            w.event === "agents.conversationFiles.unsafeFolderUnverified" &&
            w.fields?.folderId === "conv-sym-unverified",
        ),
      ).toHaveLength(1);

      // 3) Persistent evict failure on tracked and unrecorded folders logs evictFailed once each across 5 sweeps.
      const evictErrLog = captureWarnings();
      const evictErrStore = createConversationFilesStore({
        folderOf: () => {
          throw new Error("EACCES");
        },
        conversationsRoot: () => root,
        stateFile,
        log: evictErrLog.log,
      });
      for (let i = 1; i <= 5; i += 1) {
        await evictErrStore.evict?.({ nowMs: 200_000 + i * 10_000, idleMs: 1_000 });
      }
      const evictFailWarns = evictErrLog.warnings.filter(
        (w) => w.event === "agents.conversationFiles.evictFailed",
      );
      // Exactly 1 per failing tracked key + unrecorded folder (4 total), never 5x (20).
      expect(evictFailWarns).toHaveLength(4);

      // 4) Core retryPendingRevokes logs sweepFailed ONCE per pairing across 5+ idle sweeps.
      const coreBase = await makeTempDir("im-4440-item4-core-");
      const coreOldRoot = join(coreBase, "old-convs");
      const coreNewRoot = join(coreBase, "new-convs");
      const coreStateFile = join(coreBase, "state.json");
      await mkdir(coreOldRoot, { recursive: true });
      await mkdir(coreNewRoot, { recursive: true });

      let coreActiveRoot = coreOldRoot;
      const coreLog = captureWarnings();
      let sweepCount = 0;
      const coreEnv = await setupCoreEnv({
        conversationsDir: coreOldRoot,
        stateFile: coreStateFile,
        activeRoot: () => coreActiveRoot,
        log: coreLog.log,
        sweepMs: 40,
        idleMs: 1_000,
        onEvictDone: () => {
          sweepCount += 1;
        },
      });
      try {
        const folder = await coreEnv.core.createLibraryGroup({ name: "Sweep4", description: "" });
        const src = await createSourceFolder();
        await addDocToFolder(
          coreEnv.core,
          await writeSourceFile(src, "S.md", "Sweep fact."),
          folder.id,
        );
        const mind = await coreEnv.core.createMind({ title: "Sweep Note", folderId: folder.id });
        const started = await coreEnv.core.askInNote({
          mindId: mind.id,
          pairingId: coreEnv.pairing.id,
          words: "Lay out sweep files.",
        });
        expect((await waitTurnEnded(coreEnv.core, started, coreEnv.events)).state).toBe("landed");
        const convId = started.kind === "started" ? started.conversationId : "";

        // Make copy unverified and move root away, then revoke consent so pendingRevokeClear retries on every sweep.
        await writeFile(
          join(coreOldRoot, convId, CONVERSATION_LIBRARY_DIR, "user-keep.txt"),
          "Keep\n",
          "utf8",
        );
        coreActiveRoot = coreNewRoot;
        await coreEnv.core.revokeConsent("hosted-agents", `agent:${coreEnv.pairing.id}`);

        // Wait for the first revoke-retry sweep failure, then let 5 more real sweeps complete.
        await waitUntil(() =>
          coreLog.warnings.some((w) => w.event === "agents.conversationFiles.sweepFailed"),
        );
        const sweepsAtFirstFail = sweepCount;
        await waitUntil(() => sweepCount >= sweepsAtFirstFail + 5);
        expect(
          coreLog.warnings.filter((w) => w.event === "agents.conversationFiles.sweepFailed"),
        ).toHaveLength(1);
      } finally {
        await coreEnv.core.close();
      }
    });
  });
});
