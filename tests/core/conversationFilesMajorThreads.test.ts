import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { CONVERSATION_FILES_IDLE_MS } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { claimUniqueName } from "../../src/core/agents/conversationFilesLayout";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import { sentFilesHooks } from "../../src/core/agents/conversationFilesSession";
import { createSentHanding } from "../../src/core/agents/sentMeanwhile";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE, pruneUnexpected } from "../../src/main/conversationFilesIo";
import { createTempDataFolder } from "../helpers/core";

const isRoot = () => typeof process.getuid === "function" && process.getuid() === 0;

function makeCapturingLogger() {
  const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) => warnings.push({ event, fields: fields as Record<string, unknown> }),
    error: () => undefined,
  };
  return { log, warnings };
}

describe("PR #4399 Major review threads (#4392)", { timeout: 30_000 }, () => {
  it("Thread 1 (4925904821): leaves a User's library/ holding our INDEX.txt plus their own file intact, while removing true orphans and recorded/manifest folders", async () => {
    const convsRoot = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "state.json");
    const { log, warnings } = makeCapturingLogger();

    // (a) User's own library/ containing a copied INDEX.txt plus one file of theirs.
    const userConv = join(convsRoot, "conv-user");
    const userLib = join(userConv, CONVERSATION_LIBRARY_DIR);
    await mkdir(join(userLib, "Unfiled"), { recursive: true });
    const copiedIndex = `${CONVERSATION_INDEX_HEADER}\n\nDocuments (1):\n- ${CONVERSATION_LIBRARY_DIR}/Unfiled/Report.txt | Report | text | Folder: Not in a Folder | 10 B\n`;
    await writeFile(join(userLib, CONVERSATION_INDEX_FILE), copiedIndex, "utf8");
    await writeFile(join(userLib, "Unfiled", "Report.txt"), "Report body", "utf8");
    await writeFile(join(userLib, "personal.txt"), "User's own file.", "utf8");

    // (b) True orphan of ours: no record and no manifest, holds ONLY INDEX.txt and listed files.
    const orphanConv = join(convsRoot, "conv-orphan");
    const orphanLib = join(orphanConv, CONVERSATION_LIBRARY_FALLBACK_DIR);
    await mkdir(join(orphanLib, "Unfiled"), { recursive: true });
    const orphanIndex = `${CONVERSATION_INDEX_HEADER}\n\nDocuments (1):\n- ${CONVERSATION_LIBRARY_FALLBACK_DIR}/Unfiled/Doc.txt | Doc | text | Folder: Not in a Folder | 8 B\n`;
    await writeFile(join(orphanLib, CONVERSATION_INDEX_FILE), orphanIndex, "utf8");
    await writeFile(join(orphanLib, "Unfiled", "Doc.txt"), "Doc body", "utf8");

    // (c) Folder backed by a valid record and manifest (with an extra file) is removed as today.
    const ownedConv = join(convsRoot, "conv-owned");
    await mkdir(ownedConv, { recursive: true });
    const store = createConversationFilesStore({
      folderOf: (key) => (key === "conv-owned" ? ownedConv : null),
      conversationsRoot: () => convsRoot,
      stateFile,
      log,
    });
    await store.sync(
      "conv-owned",
      [{ relPath: "Unfiled/A.txt", contentKey: "k1", readContent: () => "Alpha" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
    );
    await writeFile(join(ownedConv, CONVERSATION_LIBRARY_DIR, "extra.txt"), "Extra", "utf8");

    await store.clearAll();

    // User's library/ stays byte-for-byte intact and is logged as ambiguous.
    expect(await readFile(join(userLib, "personal.txt"), "utf8")).toBe("User's own file.");
    expect(await readFile(join(userLib, CONVERSATION_INDEX_FILE), "utf8")).toBe(copiedIndex);
    expect(await readFile(join(userLib, "Unfiled", "Report.txt"), "utf8")).toBe("Report body");
    expect(warnings.some((w) => w.event === "agents.conversationFiles.ambiguousOrphan")).toBe(true);

    // True orphan and recorded/manifest folder are removed.
    expect(existsSync(orphanLib)).toBe(false);
    expect(existsSync(join(ownedConv, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(ownedConv, MANIFEST_FILE))).toBe(false);
  });

  it("Thread 2 (4925904811): pruneUnexpected revalidates after yield so a wanted directory swapped for a symlink never touches outside files", async () => {
    const mirrorRoot = await createTempDataFolder();
    const outsideDir = await createTempDataFolder();
    const outsideSecret = join(outsideDir, "secret.txt");
    await writeFile(outsideSecret, "Must not be deleted.", "utf8");

    const wantedDir = join(mirrorRoot, "z-wanted");
    await mkdir(wantedDir, { recursive: true });
    await writeFile(join(wantedDir, "keep.txt"), "keep", "utf8");

    const wantedFiles = new Set<string>(["z-wanted/keep.txt"]);
    const wantedDirs = new Set<string>(["z-wanted"]);
    // Create 70 files sorting before "z-wanted" so the 64-entry yield fires before "z-wanted".
    for (let i = 0; i < 70; i += 1) {
      const name = `a-${String(i).padStart(3, "0")}.txt`;
      wantedFiles.add(name);
      await writeFile(join(mirrorRoot, name), "ok", "utf8");
    }

    let swapped = false;
    await pruneUnexpected(mirrorRoot, "", wantedFiles, wantedDirs, async () => {
      if (swapped) return;
      swapped = true;
      await rm(wantedDir, { recursive: true, force: true });
      await symlink(outsideDir, wantedDir, "dir");
    });

    expect(swapped).toBe(true);
    expect(await readFile(outsideSecret, "utf8")).toBe("Must not be deleted.");
  });

  it("Thread 3 (4925904827): retry after failed state save persists state only and never deletes a User's recreated library/", async () => {
    if (process.platform === "win32" || isRoot()) return;
    const convsRoot = await createTempDataFolder();
    const stateParent = await createTempDataFolder();
    const stateDir = join(stateParent, "sub");
    await mkdir(stateDir, { recursive: true });
    const stateFile = join(stateDir, "state.json");
    const convFolder = join(convsRoot, "conv-retry");
    await mkdir(convFolder, { recursive: true });

    const store = createConversationFilesStore({
      folderOf: () => convFolder,
      conversationsRoot: () => convsRoot,
      stateFile,
    });
    await store.sync(
      "conv-retry",
      [{ relPath: "Unfiled/A.txt", contentKey: "k1", readContent: () => "Alpha" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
    );

    await chmod(stateParent, 0o000);
    try {
      await expect(store.clear("conv-retry")).rejects.toThrow();
    } finally {
      await chmod(stateParent, 0o700);
    }
    expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);

    // User creates their own library/ before the retry runs.
    const userLib = join(convFolder, CONVERSATION_LIBRARY_DIR);
    await mkdir(userLib, { recursive: true });
    await writeFile(join(userLib, "mine.txt"), "User replacement file.", "utf8");

    // Retry must save state only and leave the User's new library/ untouched.
    await store.clear("conv-retry");
    expect(await readFile(join(userLib, "mine.txt"), "utf8")).toBe("User replacement file.");
    const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(saved.conversations["conv-retry"]).toBeUndefined();
  });

  it("Thread 4 (4925904803): eviction keeps the record and does not emit onEvicted when safe removal skips an unverified folder", async () => {
    const convsRoot = await createTempDataFolder();
    const outsideDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "state.json");
    const convFolder = join(convsRoot, "conv-skip");
    await mkdir(convFolder, { recursive: true });
    const { log } = makeCapturingLogger();
    const nowMs = 10 * CONVERSATION_FILES_IDLE_MS;

    const store = createConversationFilesStore({
      folderOf: () => convFolder,
      conversationsRoot: () => convsRoot,
      stateFile,
      log,
    });
    await store.sync(
      "conv-skip",
      [{ relPath: "Unfiled/A.txt", contentKey: "k1", readContent: () => "Alpha" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      nowMs - 2 * CONVERSATION_FILES_IDLE_MS,
    );

    // Replace the conversation folder with a symlink to outsideDir so verification skips it.
    await rm(convFolder, { recursive: true, force: true });
    await symlink(outsideDir, convFolder, "dir");

    const evictedKeys: string[] = [];
    const count = await store.evict?.({
      nowMs,
      idleMs: CONVERSATION_FILES_IDLE_MS,
      onEvicted: (key) => evictedKeys.push(key),
    });

    expect(count).toBe(0);
    expect(evictedKeys).toEqual([]);
    const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(saved.conversations["conv-skip"]).toBeDefined();
  });

  it("Thread 5 (4925904779): clear() and clearAll() reject when a tracked conversation cannot be verified, while untracked clear() is a no-op", async () => {
    const victimDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "state.json");
    await writeFile(
      stateFile,
      JSON.stringify({
        version: 1,
        conversations: {
          "conv-tracked": {
            folder: victimDir,
            libraryDir: CONVERSATION_LIBRARY_DIR,
            fileCount: 1,
            totalBytes: 10,
            lastUsedAt: 1000,
          },
        },
      }),
      "utf8",
    );
    const store = createConversationFilesStore({
      folderOf: () => null,
      conversationsRoot: () => null,
      stateFile,
    });

    await expect(store.clear("never-tracked")).resolves.toBeUndefined();
    await expect(store.clear("conv-tracked")).rejects.toThrow();
    await expect(store.clearAll()).rejects.toThrow();
    expect(await readFile(stateFile, "utf8")).toContain("conv-tracked");
  });

  it("Thread 6 (4925904791): eviction rechecks protection before generation bump and before removal starts", async () => {
    const convsRoot = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "state.json");
    const convFolder = join(convsRoot, "conv-race");
    await mkdir(convFolder, { recursive: true });
    const nowMs = 10 * CONVERSATION_FILES_IDLE_MS;

    // Second store instance simulates a process/eviction with uncached folder resolution.
    let gateFolder: (() => Promise<void>) | null = null;
    const store = createConversationFilesStore({
      folderOf: () => convFolder,
      conversationsRoot: () => convsRoot,
      stateFile,
    });
    await store.sync(
      "conv-race",
      [{ relPath: "Unfiled/Doc.txt", contentKey: "k1", readContent: () => "Important" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      nowMs - 2 * CONVERSATION_FILES_IDLE_MS,
    );

    const store2 = createConversationFilesStore({
      folderOf: async () => {
        if (gateFolder) await gateFolder();
        return convFolder;
      },
      conversationsRoot: () => convsRoot,
      stateFile,
    });

    let enteredFolderWait!: () => void;
    const folderWaitEntered = new Promise<void>((resolve) => {
      enteredFolderWait = resolve;
    });
    let releaseFolderWait!: () => void;
    const folderWait = new Promise<void>((resolve) => {
      releaseFolderWait = resolve;
    });
    gateFolder = async () => {
      enteredFolderWait();
      await folderWait;
    };

    let protectedNow = false;
    const evicting = store2.evict?.({
      nowMs,
      idleMs: CONVERSATION_FILES_IDLE_MS,
      isProtected: () => protectedNow,
    });

    await folderWaitEntered;
    // Conversation enters preflight while eviction waits.
    protectedNow = true;
    releaseFolderWait();

    const removed = await evicting;
    expect(removed).toBe(0);
    expect(
      await readFile(join(convFolder, CONVERSATION_LIBRARY_DIR, "Unfiled", "Doc.txt"), "utf8"),
    ).toBe("Important");
  });

  it("Thread 7 (4925904769): sentFilesHooks with prepare returning null delivers once without spinning", async () => {
    let prepareCalls = 0;
    const hooks = sentFilesHooks(
      {
        prepare: async () => {
          prepareCalls += 1;
          if (prepareCalls > 20) throw new Error("Infinite flush spin detected");
          return null;
        },
        libraryDir: () => null,
        lookup: () => null,
        scopeKey: () => "scope-1",
        clear: async () => undefined,
        clearMany: async () => undefined,
        clearAll: async () => undefined,
        recordFileRead: () => undefined,
      },
      "conv-1",
      "pairing-1",
    );
    const { log } = makeCapturingLogger();
    const entry = {
      turnId: "t1",
      words: "Hello",
      quote: "",
      mindId: "m1",
      filesDir: undefined as string | undefined,
      filesUnavailable: undefined as boolean | undefined,
    };
    const sent: string[] = [];
    const handing = createSentHanding({
      client: "claude-code",
      sent: [entry],
      prepare: (e) => () => e.words,
      deliverCheck: () => undefined,
      drawsChecks: () => false,
      drawCheck: async () => null,
      goesHere: () => true,
      ...hooks,
      log,
    });
    handing.begin((id) => {
      sent.push(id);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    expect(prepareCalls).toBe(1);
    expect(sent).toEqual(["t1"]);
    expect(entry.filesUnavailable).toBe(true);

    // Scope mismatch (beforeSend returning false) defers without spinning flush().
    let scopeChecks = 0;
    const mismatchHooks = sentFilesHooks(
      {
        prepare: async () => ({ libraryDir: CONVERSATION_LIBRARY_DIR }),
        libraryDir: () => CONVERSATION_LIBRARY_DIR,
        lookup: () => null,
        scopeKey: () => "scope-1",
        clear: async () => undefined,
        clearMany: async () => undefined,
        clearAll: async () => undefined,
        recordFileRead: () => undefined,
      },
      "conv-2",
      "pairing-1",
      () => {
        scopeChecks += 1;
        return false;
      },
    );
    const mismatchEntry = {
      turnId: "t2",
      words: "Other scope",
      quote: "",
      mindId: "m2",
      filesDir: undefined as string | undefined,
      filesUnavailable: undefined as boolean | undefined,
    };
    const mismatchSent: string[] = [];
    const mismatchHanding = createSentHanding({
      client: "claude-code",
      sent: [mismatchEntry],
      prepare: (e) => () => e.words,
      deliverCheck: () => undefined,
      drawsChecks: () => false,
      drawCheck: async () => null,
      goesHere: () => true,
      ...mismatchHooks,
      log,
    });
    mismatchHanding.begin((id) => {
      mismatchSent.push(id);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    expect(scopeChecks).toBe(1);
    expect(mismatchSent).toEqual([]);
  });

  it("Thread 8 (4925904760): 2,000 colliding clipped titles scale linearly and keep literal Report (2) distinct", () => {
    const build = (count: number) =>
      planConversationFiles({
        maxRelPathChars: "Unfiled".length + 1 + 20,
        folders: [],
        documents: Array.from({ length: count }, (_, i) => ({
          id: `doc-${String(i + 1).padStart(4, "0")}`,
          name: `Annual Statement for 2026 - ${i + 1}`,
          kind: "text" as const,
          folderId: null,
          contentHash: `h-${i + 1}`,
          contentKey: `k-${i + 1}`,
          size: 100,
        })),
        unreadyDocuments: [],
        notes: [],
        notSharedCount: 0,
        nothingShared: false,
      });

    // Warm up once, then measure 500 vs 2,000 (4x input).
    build(50);
    const t500Start = performance.now();
    const plan500 = build(500);
    const ms500 = performance.now() - t500Start;

    const t2000Start = performance.now();
    const plan2000 = build(2_000);
    const ms2000 = performance.now() - t2000Start;

    console.info(
      `[Thread 8] planConversationFiles 500=${ms500.toFixed(1)}ms 2000=${ms2000.toFixed(1)}ms ratio=${(ms2000 / Math.max(0.1, ms500)).toFixed(2)}x`,
    );

    expect(plan500.entries).toHaveLength(500);
    expect(plan2000.entries).toHaveLength(2_000);
    const uniquePaths = new Set(plan2000.entries.map((e) => e.relPath.toLowerCase()));
    expect(uniquePaths.size).toBe(2_000);
    for (const entry of plan2000.entries) {
      const fileName = entry.relPath.slice("Unfiled/".length);
      expect(fileName.length).toBeLessThanOrEqual(20);
    }
    // Linear growth: 4x titles should stay well below quadratic (16x); assert < 8x.
    expect(ms2000).toBeLessThan(Math.max(ms500 * 8, 50));

    // Literal "Report (2)" stays distinct in both direct allocation order and sorted planning.
    const taken = new Set<string>();
    const nextSuffix = new Map<string, number>();
    expect(claimUniqueName(taken, "Report", ".txt", 72, nextSuffix)).toBe("Report.txt");
    expect(claimUniqueName(taken, "Report (2)", ".txt", 72, nextSuffix)).toBe("Report (2).txt");
    expect(claimUniqueName(taken, "Report", ".txt", 72, nextSuffix)).toBe("Report (3).txt");
    expect(claimUniqueName(taken, "Report", ".txt", 72, nextSuffix)).toBe("Report (4).txt");

    const literalPlan = planConversationFiles({
      folders: [],
      documents: [
        {
          id: "d1",
          name: "Report",
          kind: "text",
          folderId: null,
          contentHash: "1",
          contentKey: "1",
          size: 1,
        },
        {
          id: "d2",
          name: "Report (2)",
          kind: "text",
          folderId: null,
          contentHash: "2",
          contentKey: "2",
          size: 1,
        },
        {
          id: "d3",
          name: "Report",
          kind: "text",
          folderId: null,
          contentHash: "3",
          contentKey: "3",
          size: 1,
        },
      ],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });
    expect(new Set(literalPlan.entries.map((e) => e.relPath.toLowerCase())).size).toBe(3);
  });
});
