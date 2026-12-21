import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
  isWindowsReservedStem,
  relPathBudgetFor,
  WINDOWS_SAFE_MAX_DIR_PATH,
  WINDOWS_SAFE_MAX_FILE_PATH,
} from "../../src/core/agents/conversationFilesFormat";
import {
  type ConversationFileDocMeta,
  type ConversationFileFolderMeta,
  type ConversationFileNoteMeta,
  planConversationFiles,
} from "../../src/core/agents/conversationFilesPlan";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

const createdDirs: string[] = [];

afterEach(async () => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function buildDeepTree() {
  const folders: ConversationFileFolderMeta[] = [];
  let enParent: string | null = null;
  const enNames: string[] = [];
  for (let depth = 1; depth <= 25; depth += 1) {
    const name = `Level ${String(depth).padStart(2, "0")} Quarterly Financial & Regulatory Archive Section`;
    const id = `folder-en-${depth}`;
    folders.push({ id, name, parentId: enParent });
    enNames.push(name);
    enParent = id;
  }

  let zhParent: string | null = null;
  const zhNames: string[] = [];
  for (let depth = 1; depth <= 20; depth += 1) {
    const name = `第${depth}层年度港口岸电改造项目财务审计与合规归档文件夹`;
    const id = `folder-zh-${depth}`;
    folders.push({ id, name, parentId: zhParent });
    zhNames.push(name);
    zhParent = id;
  }

  // Two distinct deep folders sharing the exact same leaf name under different branches.
  folders.push({ id: "folder-dup-a", name: "Final Submissions", parentId: enParent });
  folders.push({ id: "folder-dup-b", name: "Final Submissions", parentId: zhParent });

  const documents: ConversationFileDocMeta[] = [
    {
      id: "doc-en-deep-1",
      name: "Consolidated Berth Four Shore Power Upgrade Final Settlement Account Statement 2026.pdf",
      kind: "pdf",
      folderId: "folder-dup-a",
      contentHash: "hash-en-1",
      contentKey: "k-en-1",
      size: 987_654,
    },
    {
      id: "doc-en-deep-2",
      name: "Consolidated Berth Four Shore Power Upgrade Final Settlement Account Statement 2026.pdf",
      kind: "pdf",
      folderId: "folder-dup-a",
      contentHash: "hash-en-2",
      contentKey: "k-en-2",
      size: 654_321,
    },
    {
      id: "doc-en-reserved",
      name: "CON_very_long_contract_schedule_with_reserved_prefix_that_clips_tightly.docx",
      kind: "docx",
      folderId: enParent,
      contentHash: "hash-con",
      contentKey: "k-con",
      size: 123_456,
    },
    {
      id: "doc-zh-deep-1",
      name: "二〇二六年四号泊位岸电改造工程最终竣工决算与声学验收综合报告书.pdf",
      kind: "pdf",
      folderId: "folder-dup-b",
      contentHash: "hash-zh-1",
      contentKey: "k-zh-1",
      size: 543_210,
    },
    {
      id: "doc-zh-deep-2",
      name: "二〇二六年四号泊位岸电改造工程最终竣工决算与声学验收综合报告书.pdf",
      kind: "pdf",
      folderId: "folder-dup-b",
      contentHash: "hash-zh-2",
      contentKey: "k-zh-2",
      size: 543_210,
    },
  ];

  const notes: ConversationFileNoteMeta[] = [
    {
      id: "note-deep-zh",
      title: "四号泊位跨年度复核意见与待确认事项清单汇总记录",
      folderId: zhParent,
      contentKey: "k-note-zh",
      size: 2048,
    },
  ];

  return {
    folders,
    documents,
    notes,
    fullEnTrail: `${enNames.join(" / ")} / Final Submissions`,
    fullZhTrail: `${zhNames.join(" / ")} / Final Submissions`,
  };
}

describe("Windows MAX_PATH conversation files layout (#4392)", () => {
  it("keeps every planned directory and file path within Windows MAX_PATH for deep EN and ZH trees while preserving full Folder names in INDEX.txt", () => {
    const { folders, documents, notes, fullEnTrail, fullZhTrail } = buildDeepTree();
    const simulatedBases = [
      {
        base: "C:\\Users\\Administrator\\AppData\\Roaming\\IncarnaMind\\conversations\\12345678-1234-4123-8123-1234567890ab",
        libraryDir: CONVERSATION_LIBRARY_DIR,
      },
      {
        base: "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\incarnamind-long-profile\\conversations\\abcdef01-2345-4678-9abc-def012345678",
        libraryDir: CONVERSATION_LIBRARY_FALLBACK_DIR,
      },
      {
        base: "C:\\Users\\VeryLongEnterpriseAccountName\\AppData\\Roaming\\IncarnaMind\\UserData\\conversations\\11111111-2222-4333-8444-555555555555",
        libraryDir: CONVERSATION_LIBRARY_FALLBACK_DIR,
      },
    ];

    for (const { base, libraryDir } of simulatedBases) {
      const budget = relPathBudgetFor(base, base, libraryDir);
      const plan1 = planConversationFiles({
        libraryDir,
        maxRelPathChars: budget.maxRelPathChars,
        maxDirChars: budget.maxDirChars,
        folders,
        documents,
        unreadyDocuments: [],
        notes,
        notSharedCount: 0,
        nothingShared: false,
      });

      const seenLower = new Set<string>();
      for (const entry of plan1.entries) {
        const winPath = `${base}\\${libraryDir}\\${entry.relPath.replaceAll("/", "\\")}`;
        const lastSep = winPath.lastIndexOf("\\");
        const winDir = winPath.slice(0, lastSep);
        expect(winDir.length, `dir too long: ${winDir}`).toBeLessThanOrEqual(
          WINDOWS_SAFE_MAX_DIR_PATH,
        );
        expect(winPath.length, `file too long: ${winPath}`).toBeLessThanOrEqual(
          WINDOWS_SAFE_MAX_FILE_PATH,
        );
        const folded = entry.relPath.toLowerCase();
        expect(seenLower.has(folded)).toBe(false);
        seenLower.add(folded);
        for (const seg of entry.relPath.split("/")) {
          expect(isWindowsReservedStem(seg), `reserved segment: ${seg}`).toBe(false);
        }
      }

      // Full Folder trails remain intact in INDEX.txt even when disk directories are shortened.
      expect(plan1.indexText).toContain(`Folder: ${fullEnTrail}`);
      expect(plan1.indexText).toContain(`Folder: ${fullZhTrail}`);

      // Paths stay deterministic and identical across repeated plans, even when an extra sibling Folder is added.
      const plan2 = planConversationFiles({
        libraryDir,
        maxRelPathChars: budget.maxRelPathChars,
        maxDirChars: budget.maxDirChars,
        folders: [...folders, { id: "folder-extra", name: "Extra Sibling", parentId: null }],
        documents,
        unreadyDocuments: [],
        notes,
        notSharedCount: 0,
        nothingShared: false,
      });
      expect(plan2.entries.map((e) => e.relPath)).toEqual(plan1.entries.map((e) => e.relPath));
    }
  });

  it("really creates, reads back, refreshes, and clears the deepest EN and ZH Folder layout on disk", async () => {
    const { folders, documents, notes, fullEnTrail, fullZhTrail } = buildDeepTree();
    const root = join(
      tmpdir(),
      `im-win-path-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    );
    createdDirs.push(root);
    // Add nested prefix directory so the real base path mirrors a long Windows AppData path.
    const convsRoot = join(root, "AppData", "Roaming", "IncarnaMind", "conversations");
    const convDir = join(convsRoot, "12345678-1234-4123-8123-1234567890ab");
    await mkdir(convsRoot, { recursive: true });
    const stateFile = join(root, "state.json");

    const store = createConversationFilesStore({
      folderOf: () => convDir,
      conversationsRoot: () => convsRoot,
      stateFile,
    });

    const target = await store.resolveTarget?.("conv-deep");
    expect(target).not.toBeNull();
    const budget = relPathBudgetFor(
      target?.conversationDir ?? convDir,
      target?.realConversationDir ?? convDir,
      target?.libraryDir ?? CONVERSATION_LIBRARY_DIR,
    );
    const plan = planConversationFiles({
      libraryDir: target?.libraryDir ?? CONVERSATION_LIBRARY_DIR,
      maxRelPathChars: budget.maxRelPathChars,
      maxDirChars: budget.maxDirChars,
      folders,
      documents,
      unreadyDocuments: [],
      notes,
      notSharedCount: 0,
      nothingShared: false,
    });

    const contents = new Map<string, string>();
    for (const entry of plan.entries) {
      contents.set(
        entry.relPath,
        entry.kind === "document"
          ? `[Page 1]\nVerified content for ${entry.documentId} (${entry.name}).`
          : `Note body for ${entry.mindId}: ${entry.title}.`,
      );
    }

    const items = plan.entries.map((entry) => ({
      relPath: entry.relPath,
      contentKey: entry.contentKey,
      readContent: () => contents.get(entry.relPath) ?? "",
    }));

    const synced = await store.sync("conv-deep", items, (sizes) => plan.renderIndex(sizes));
    expect(synced?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);

    for (const entry of plan.entries) {
      const fullPath = join(convDir, CONVERSATION_LIBRARY_DIR, ...entry.relPath.split("/"));
      expect(fullPath.length).toBeLessThanOrEqual(WINDOWS_SAFE_MAX_FILE_PATH);
      expect(existsSync(fullPath)).toBe(true);
      const diskText = await readFile(fullPath, "utf8");
      expect(diskText).toBe(contents.get(entry.relPath));
      expect((await stat(fullPath)).size).toBe(Buffer.byteLength(diskText, "utf8"));
    }

    const indexPath = join(convDir, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE);
    const indexOnDisk = await readFile(indexPath, "utf8");
    expect(indexOnDisk).toContain(`Folder: ${fullEnTrail}`);
    expect(indexOnDisk).toContain(`Folder: ${fullZhTrail}`);

    // Second sync is an unchanged no-op (zero readContent calls) with identical files.
    let readsOnSecondSync = 0;
    await store.sync(
      "conv-deep",
      items.map((item) => ({
        ...item,
        readContent: () => {
          readsOnSecondSync += 1;
          return item.readContent();
        },
      })),
      (sizes) => plan.renderIndex(sizes),
    );
    expect(readsOnSecondSync).toBe(0);

    await store.clear("conv-deep");
    expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
  });
});
