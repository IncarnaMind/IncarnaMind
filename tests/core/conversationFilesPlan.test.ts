import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONVERSATION_LIBRARY_FALLBACK_DIR } from "../../src/core/agents/conversationFilesFormat";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  formatDocumentUnitsText,
  lookupConversationFile,
  planConversationFiles,
  sanitizeFileSegment,
} from "../../src/core/agents/conversationFilesPlan";
import {
  CONVERSATION_FILES_OMITTED_TOOLS,
  CONVERSATION_FILES_SERVER_INSTRUCTIONS,
  conversationFilesInstructionsOf,
  conversationFilesPromptOf,
  stripRawHandlesFromReply,
  withheldConversationToolLine,
} from "../../src/core/agents/conversationFilesPrompt";
import { SERVER_INSTRUCTIONS } from "../../src/core/agents/mcp";
import { instructionsOf, promptOf } from "../../src/core/agents/noteRequestPrompt";
import { LANGUAGE_NAMES } from "../../src/core/language";
import {
  createConversationFilesStore,
  isConversationFilesEnabled,
} from "../../src/main/conversationFiles";
import {
  MANIFEST_FILE,
  type ManifestData,
  parseManifest,
  readOwnerFile,
  runBatched,
} from "../../src/main/conversationFilesIo";
import { manifestReadLimit, writeOwnerFileAtomic } from "../../src/main/conversationFilesState";
import type { UnitText } from "../../src/shared/units";

describe("conversationFilesPlan & store (#4392)", () => {
  it("sanitizes unsafe, Windows-reserved, 300-char, and Chinese names safely", () => {
    expect(sanitizeFileSegment("Q3/2026: Budget*Report?")).toBe("Q3_2026_ Budget_Report_");
    expect(sanitizeFileSegment("CON")).toBe("_CON");
    expect(sanitizeFileSegment("nul.txt")).toBe("_nul.txt");
    expect(sanitizeFileSegment("COM1")).toBe("_COM1");
    expect(sanitizeFileSegment("LPT9.pdf")).toBe("_LPT9.pdf");
    expect(sanitizeFileSegment("trailing...   ")).toBe("trailing");
    expect(sanitizeFileSegment("...")).toBe("unnamed");

    const longName = "A".repeat(300);
    expect(sanitizeFileSegment(longName).length).toBeLessThanOrEqual(72);

    const chinese = "2026年第三季度财务分析报告与关键运营指标汇总";
    expect(sanitizeFileSegment(chinese)).toBe(chinese);
    const longChinese = "财务报告".repeat(40);
    const safeChinese = sanitizeFileSegment(longChinese);
    expect(Buffer.byteLength(safeChinese, "utf8")).toBeLessThanOrEqual(120);
    expect(safeChinese.startsWith("财务报告")).toBe(true);
  });

  it("formats stored Units for PDF, Word, workbook, deck, and Transcript with short labels", () => {
    const units: UnitText[] = [
      {
        page: 1,
        text: "Scanned invoice total £2.4 million.",
        kind: "page",
        label: { printed: "i" },
      },
      {
        page: 2,
        text: "Section body text.",
        kind: "section",
        label: { path: ["Part 1", "Summary"], part: 2 },
      },
      {
        page: 3,
        text: "Region,Revenue\nNorth,48.2",
        kind: "rows",
        label: { sheet: "P&L", from: 1, to: 20 },
      },
      { page: 4, text: "Slide bullet one.", kind: "slide", label: { title: "Q3 Results" } },
      {
        page: 5,
        text: "Me: Let's ship on Friday.",
        kind: "cues",
        label: { from: 65_000, to: 92_000 },
      },
    ];
    const formatted = formatDocumentUnitsText(units);
    expect(formatted).toContain("[Page 1 (i)]\nScanned invoice total £2.4 million.");
    expect(formatted).toContain("[Section: Part 1 / Summary (part 2)]\nSection body text.");
    expect(formatted).toContain("[Sheet: P&L, rows 1–20]\nRegion,Revenue\nNorth,48.2");
    expect(formatted).toContain("[Slide 4: Q3 Results]\nSlide bullet one.");
    expect(formatted).toContain("[1:05–1:32]\nMe: Let's ship on Friday.");
  });

  it("assigns distinct paths for duplicate names, keeps real names in index, and handles empty/unshared/unready states", () => {
    const dupPlan = planConversationFiles({
      folders: [{ id: "f1", name: "Reports", parentId: null }],
      documents: [
        {
          id: "d1",
          name: "Summary",
          kind: "pdf",
          folderId: "f1",
          contentHash: "h1",
          contentKey: "k1",
          size: 1200,
        },
        {
          id: "d2",
          name: "Summary",
          kind: "docx",
          folderId: "f1",
          contentHash: "h2",
          contentKey: "k2",
          size: 2400,
        },
        {
          id: "d3",
          name: "CON",
          kind: "markdown",
          folderId: "f1",
          contentHash: "h3",
          contentKey: "k3",
          size: 400,
        },
      ],
      unreadyDocuments: [
        { id: "d4", name: "Incoming Scan", kind: "pdf", folderId: "f1", reason: "reading" },
      ],
      notes: [{ id: "m2", title: "Board Draft", folderId: "f1", contentKey: "nk1", size: 512 }],
      notSharedCount: 3,
      nothingShared: false,
    });

    const rels = dupPlan.entries.map((e) => e.fullRelPath);
    expect(new Set(rels).size).toBe(4);
    expect(rels).toContain("library/Reports/Summary.txt");
    expect(rels).toContain("library/Reports/Summary (2).txt");
    expect(rels).toContain("library/Reports/_CON.txt");
    expect(rels).toContain("library/Reports/Board Draft.txt");
    expect(dupPlan.indexText).toContain("Not shared: 3 Documents");
    expect(dupPlan.indexText).toContain("Not ready yet (1):");
    expect(dupPlan.indexText).toContain("Incoming Scan | pdf | Folder: Reports | not ready yet");
    expect(dupPlan.indexText).toContain("| CON | markdown |");

    // Windows backslash & case-insensitive path lookup.
    expect(lookupConversationFile(dupPlan, "library\\Reports\\SUMMARY (2).TXT")).toMatchObject({
      kind: "document",
      documentId: "d2",
      name: "Summary",
    });
    expect(lookupConversationFile(dupPlan, CONVERSATION_INDEX_REL)).toEqual({
      kind: "index",
      fullRelPath: CONVERSATION_INDEX_REL,
    });

    const nothingSharedPlan = planConversationFiles({
      folders: [],
      documents: [],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 5,
      nothingShared: true,
    });
    expect(nothingSharedPlan.indexText).toContain("Nothing is shared with this program yet.");
    expect(nothingSharedPlan.indexText).toContain("Not shared: 5 Documents");

    const emptyPlan = planConversationFiles({
      folders: [],
      documents: [],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });
    expect(emptyPlan.indexText).toContain("No Documents or other Notes are currently in reach.");
  });

  it("writes owner-only files incrementally, rewrites edited copies, prunes symlinks/extras, clears at once, and reuses unchanged 2,000-doc files", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-conv-files-store-"));
    try {
      const convDir = join(root, "conv-1");
      const store = createConversationFilesStore({
        folderOf: () => convDir,
        conversationsRoot: () => root,
      });

      let reads = 0;
      const items = [
        {
          relPath: "Folder/A.txt",
          contentKey: "v1",
          readContent: () => {
            reads += 1;
            return "[Page 1]\nOriginal A";
          },
        },
        {
          relPath: "Folder/B.txt",
          contentKey: "v1",
          readContent: () => {
            reads += 1;
            return "[Page 1]\nOriginal B";
          },
        },
      ];

      await store.sync("conv-1", items, "Index v1\n");
      expect(reads).toBe(2);
      const fileA = join(convDir, CONVERSATION_LIBRARY_DIR, "Folder", "A.txt");
      expect(await readFile(fileA, "utf8")).toBe("[Page 1]\nOriginal A");
      if (process.platform !== "win32") {
        const dirMode = (await lstat(join(convDir, CONVERSATION_LIBRARY_DIR))).mode & 0o777;
        const fileMode = (await lstat(fileA)).mode & 0o777;
        expect(dirMode).toBe(0o700);
        expect(fileMode).toBe(0o600);
      }

      // Unchanged second sync reads zero files.
      await store.sync("conv-1", items, "Index v1\n");
      expect(reads).toBe(2);

      // Tampering with copy on disk triggers rewrite before next request.
      await writeFile(fileA, "TAMPERED BY AI", "utf8");
      await store.sync("conv-1", items, "Index v1\n");
      expect(reads).toBe(3);
      expect(await readFile(fileA, "utf8")).toBe("[Page 1]\nOriginal A");

      // Symlink and unexpected file inside library/ are pruned without following.
      const outside = join(root, "outside.txt");
      await writeFile(outside, "KEEP ME", "utf8");
      await symlink(outside, join(convDir, CONVERSATION_LIBRARY_DIR, "link.txt"));
      await writeFile(join(convDir, CONVERSATION_LIBRARY_DIR, "extra.txt"), "junk", "utf8");
      await store.sync("conv-1", items.slice(0, 1), "Index v2\n");
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "link.txt"))).toBe(false);
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "extra.txt"))).toBe(false);
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "Folder", "B.txt"))).toBe(false);
      expect(await readFile(outside, "utf8")).toBe("KEEP ME");

      // clear removes library/ immediately.
      await store.clear("conv-1");
      expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR))).toBe(false);

      // 2,000-Document store check: unchanged sync reads and writes nothing; one change reads and writes one file.
      let reads2k = 0;
      const twoThousand = Array.from({ length: 2000 }, (_, i) => ({
        relPath: `Batch-${String(Math.floor(i / 100)).padStart(2, "0")}/Doc-${String(i + 1).padStart(4, "0")}.txt`,
        contentKey: `hash-${i}`,
        readContent: () => {
          reads2k += 1;
          return `[Page 1]\nDocument ${i + 1} content.`;
        },
      }));
      const indexText = `${twoThousand.map((each) => `- library/${each.relPath}`).join("\n")}\n`;
      const t0 = performance.now();
      await store.sync("conv-2k", twoThousand, indexText);
      const firstMs = performance.now() - t0;
      expect(reads2k).toBe(2000);

      const conv2kLib = join(convDir, CONVERSATION_LIBRARY_DIR);
      const snapshot2k = async () => {
        const snap = new Map<string, string>();
        for (const item of twoThousand) {
          const st = await lstat(join(conv2kLib, item.relPath), { bigint: true });
          snap.set(item.relPath, `${st.ino}:${st.mtimeNs}:${st.size}`);
        }
        return snap;
      };
      const snap1 = await snapshot2k();
      const idxStat1 = await lstat(join(convDir, CONVERSATION_INDEX_REL), { bigint: true });
      const manStat1 = await lstat(join(convDir, MANIFEST_FILE), { bigint: true });

      reads2k = 0;
      const t1 = performance.now();
      await store.sync("conv-2k", twoThousand, indexText);
      const laterMs = performance.now() - t1;
      expect(reads2k).toBe(0);
      const snap2 = await snapshot2k();
      expect(
        twoThousand.filter((each) => snap2.get(each.relPath) !== snap1.get(each.relPath)),
      ).toEqual([]);
      const idxStat2 = await lstat(join(convDir, CONVERSATION_INDEX_REL), { bigint: true });
      const manStat2 = await lstat(join(convDir, MANIFEST_FILE), { bigint: true });
      expect(`${idxStat2.ino}:${idxStat2.mtimeNs}`).toBe(`${idxStat1.ino}:${idxStat1.mtimeNs}`);
      expect(`${manStat2.ino}:${manStat2.mtimeNs}`).toBe(`${manStat1.ino}:${manStat1.mtimeNs}`);

      const oneChanged = twoThousand.map((each, i) =>
        i === 0
          ? {
              ...each,
              contentKey: "hash-0-v2",
              readContent: () => {
                reads2k += 1;
                return "[Page 1]\nDocument 1 content updated addendum.";
              },
            }
          : each,
      );
      reads2k = 0;
      const t2 = performance.now();
      await store.sync("conv-2k", oneChanged, indexText);
      const oneChangedMs = performance.now() - t2;
      expect(reads2k).toBe(1);
      const snap3 = await snapshot2k();
      const firstItem = twoThousand[0];
      if (!firstItem) throw new Error("Expected first 2k item");
      expect(
        twoThousand
          .filter((each) => snap3.get(each.relPath) !== snap1.get(each.relPath))
          .map((each) => each.relPath),
      ).toEqual([firstItem.relPath]);
      expect(await readFile(join(conv2kLib, firstItem.relPath), "utf8")).toContain(
        "updated addendum",
      );
      console.log(
        `[bench:store-2000] firstMs=${firstMs.toFixed(1)} laterMs=${laterMs.toFixed(1)} oneChangedMs=${oneChangedMs.toFixed(1)}`,
      );

      await store.clearAll();
      expect(existsSync(join(root, "conv-1", CONVERSATION_LIBRARY_DIR))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("carries no withheld Tool names, source handles, or skill pointer in instructions/prompts and reduces byte sizes", () => {
    const withheldNames = [...CONVERSATION_FILES_OMITTED_TOOLS];
    const enBefore = instructionsOf(LANGUAGE_NAMES.en);
    const zhBefore = instructionsOf(LANGUAGE_NAMES["zh-CN"]);
    const enAfter = conversationFilesInstructionsOf(LANGUAGE_NAMES.en);
    const zhAfter = conversationFilesInstructionsOf(LANGUAGE_NAMES["zh-CN"]);

    const promptEnBefore = promptOf(
      "Q3 Summary",
      "mind-1",
      "Summarize the folder.",
      "",
      "",
      null,
      LANGUAGE_NAMES.en,
      false,
      null,
      true,
      true,
      undefined,
      null,
    );
    const promptEnAfter = conversationFilesPromptOf(
      "Q3 Summary",
      "mind-1",
      "Summarize the folder.",
      "",
      "",
      null,
      LANGUAGE_NAMES.en,
      false,
      true,
      false,
      undefined,
      null,
    );
    const promptZhBefore = promptOf(
      "第三季度摘要",
      "mind-1",
      "总结文件夹。",
      "",
      "",
      null,
      LANGUAGE_NAMES["zh-CN"],
      false,
      null,
      true,
      true,
      undefined,
      null,
    );
    const promptZhAfter = conversationFilesPromptOf(
      "第三季度摘要",
      "mind-1",
      "总结文件夹。",
      "",
      "",
      null,
      LANGUAGE_NAMES["zh-CN"],
      false,
      true,
      false,
      undefined,
      null,
    );

    const texts = [
      enAfter,
      zhAfter,
      CONVERSATION_FILES_SERVER_INSTRUCTIONS,
      promptEnAfter,
      promptZhAfter,
    ];
    for (const text of texts) {
      for (const tool of withheldNames) {
        expect(text, `must not mention withheld tool ${tool}`).not.toMatch(
          new RegExp(`\\b${tool}\\b`),
        );
      }
      expect(text).not.toContain("[:");
      expect(text).not.toContain("[cite:");
      expect(text).not.toMatch(/SKILL\.md|installed skill/i);
    }

    expect(enAfter).toBe(zhAfter);
    expect(enAfter).toContain("library/INDEX.txt");
    expect(promptEnAfter).toBe(
      "In their note “Q3 Summary” (mindId: mind-1), the User's request: Summarize the folder.\nThis note is empty.",
    );
    expect(withheldConversationToolLine("search")).toContain("library/INDEX.txt");
    expect(withheldConversationToolLine("propose_changes")).toBeNull();
    expect(stripRawHandlesFromReply("Revenue was $48.2M [:1.2ab] [cite:abcd1234].", true)).toBe(
      "Revenue was $48.2M.",
    );

    const bytes = (s: string) => Buffer.byteLength(s, "utf8");
    console.log(
      `[bench:bytes] standingEN=${bytes(enBefore)}->${bytes(enAfter)} standingZH=${bytes(zhBefore)}->${bytes(zhAfter)} server=${bytes(SERVER_INSTRUCTIONS)}->${bytes(CONVERSATION_FILES_SERVER_INSTRUCTIONS)} promptEN=${bytes(promptEnBefore)}->${bytes(promptEnAfter)} promptZH=${bytes(promptZhBefore)}->${bytes(promptZhAfter)} plainCombinedEN=${bytes(`${enAfter}\n${promptEnAfter}`)} plainCombinedZH=${bytes(`${zhAfter}\n${promptZhAfter}`)}`,
    );
    expect(bytes(enAfter)).toBeLessThan(bytes(enBefore));
    expect(bytes(zhAfter)).toBeLessThan(bytes(zhBefore));
    expect(bytes(CONVERSATION_FILES_SERVER_INSTRUCTIONS)).toBeLessThan(bytes(SERVER_INSTRUCTIONS));
    expect(bytes(`${enAfter}\n${promptEnAfter}`)).toBeLessThan(1_200);
    expect(bytes(`${zhAfter}\n${promptZhAfter}`)).toBeLessThan(1_200);
  });

  it("enables conversationFiles only when --conversation-files or INCARNAMIND_CONVERSATION_FILES=1 is set", () => {
    expect(isConversationFilesEnabled(["node", "app"], {})).toBe(false);
    expect(isConversationFilesEnabled(["node", "app", "--conversation-files"], {})).toBe(true);
    expect(
      isConversationFilesEnabled(["node", "app"], { INCARNAMIND_CONVERSATION_FILES: "1" }),
    ).toBe(true);
    expect(
      isConversationFilesEnabled(["node", "app"], { INCARNAMIND_CONVERSATION_FILES: "0" }),
    ).toBe(false);
  });

  it("prevents folder/file clashes, NFC/NFD Unicode clashes, and resolves absolute paths under roots (Items 3 & 4)", async () => {
    const plan = planConversationFiles({
      folders: [
        { id: "f-root", name: "Alpha", parentId: null },
        { id: "f-sub", name: "Report.txt", parentId: "f-root" },
      ],
      documents: [
        {
          id: "d-sub",
          name: "Inside",
          kind: "markdown",
          folderId: "f-sub",
          contentHash: "h-sub",
          contentKey: "k-sub",
          size: 10,
        },
        {
          id: "d-clash",
          name: "report",
          kind: "markdown",
          folderId: "f-root",
          contentHash: "h-clash",
          contentKey: "k-clash",
          size: 10,
        },
        {
          id: "d-nfc",
          name: "Caf\u00e9",
          kind: "markdown",
          folderId: "f-root",
          contentHash: "h-nfc",
          contentKey: "k-nfc",
          size: 10,
        },
        {
          id: "d-nfd",
          name: "Cafe\u0301",
          kind: "markdown",
          folderId: "f-root",
          contentHash: "h-nfd",
          contentKey: "k-nfd",
          size: 10,
        },
      ],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });

    const rels = new Map(
      plan.entries.map((e) => [e.kind === "document" ? e.documentId : e.mindId, e.relPath]),
    );
    expect(rels.get("d-sub")).toBe("Alpha/Report.txt/Inside.txt");
    expect(rels.get("d-clash")).toBe("Alpha/report (2).txt");
    expect(rels.get("d-nfc")).toBe("Alpha/Caf\u00e9.txt");
    expect(rels.get("d-nfd")).toBe("Alpha/Caf\u00e9 (2).txt");

    // Verify all four materialize on disk as distinct files with distinct contents.
    const root = await mkdtemp(join(tmpdir(), "im-conv-clash-"));
    try {
      const convDir = join(root, "conv-clash");
      const store = createConversationFilesStore({ folderOf: () => convDir });
      await store.sync(
        "conv-clash",
        plan.entries.map((entry) => ({
          relPath: entry.relPath,
          contentKey: entry.contentKey,
          readContent: () =>
            `CONTENT:${entry.kind === "document" ? entry.documentId : entry.mindId}`,
        })),
        (sizes) => plan.renderIndex(sizes),
      );
      expect(await readFile(join(convDir, "library/Alpha/Report.txt/Inside.txt"), "utf8")).toBe(
        "CONTENT:d-sub",
      );
      expect(await readFile(join(convDir, "library/Alpha/report (2).txt"), "utf8")).toBe(
        "CONTENT:d-clash",
      );
      expect(await readFile(join(convDir, "library/Alpha/Caf\u00e9.txt"), "utf8")).toBe(
        "CONTENT:d-nfc",
      );
      expect(await readFile(join(convDir, "library/Alpha/Caf\u00e9 (2).txt"), "utf8")).toBe(
        "CONTENT:d-nfd",
      );

      // Absolute path resolution (both NFC and NFD, and allowRelative: false).
      const absNfc = join(convDir, "library/Alpha/Caf\u00e9.txt");
      const absNfd = join(convDir, "library/Alpha/Cafe\u0301.txt");
      expect(lookupConversationFile(plan, absNfc, { roots: [convDir] })).toMatchObject({
        kind: "document",
        documentId: "d-nfc",
      });
      expect(lookupConversationFile(plan, absNfd, { roots: [convDir] })).toMatchObject({
        kind: "document",
        documentId: "d-nfc",
      });
      expect(
        lookupConversationFile(plan, absNfc, { roots: [convDir], allowRelative: false }),
      ).toMatchObject({ kind: "document", documentId: "d-nfc" });
      for (const [savedRoot, usedRoot] of [
        ["Straße", "STRASSE"],
        ["Cafe\u0301", "Café"],
      ]) {
        expect(
          lookupConversationFile(plan, `${root}/${usedRoot}/library/Alpha/Café.txt`, {
            roots: [`${root}/${savedRoot}`],
          }),
        ).toMatchObject({ kind: "document", documentId: "d-nfc" });
      }
      expect(
        lookupConversationFile(plan, "library/Alpha/Caf\u00e9.txt", {
          roots: [convDir],
          allowRelative: false,
        }),
      ).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never follows a symlink at the manifest path and preserves pre-existing unowned library folders (Items 2 & 5)", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-conv-manifest-sec-"));
    try {
      // Item 2: symlink at .incarnamind-library-manifest.json leaves outside file content & mode untouched.
      const outside = join(root, "outside-secret.txt");
      await writeFile(outside, "OUTSIDE_SECRET_DO_NOT_TOUCH", "utf8");
      if (process.platform !== "win32") await chmod(outside, 0o644);
      const convSec = join(root, "conv-sec");
      await mkdir(convSec, { recursive: true });
      const manifestLink = join(convSec, MANIFEST_FILE);
      await symlink(outside, manifestLink);

      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
      });
      await store.sync(
        "conv-sec",
        [{ relPath: "Doc.txt", contentKey: "v1", readContent: () => "Hello doc" }],
        "Index\n",
      );
      expect(await readFile(outside, "utf8")).toBe("OUTSIDE_SECRET_DO_NOT_TOUCH");
      if (process.platform !== "win32") {
        expect((await lstat(outside)).mode & 0o777).toBe(0o644);
        const mStat = await lstat(manifestLink);
        expect(mStat.isSymbolicLink()).toBe(false);
        expect(mStat.isFile()).toBe(true);
        expect(mStat.mode & 0o777).toBe(0o600);
      }

      // Symlink to /dev/zero on POSIX must not hang or OOM.
      if (process.platform !== "win32" && existsSync("/dev/zero")) {
        await rm(manifestLink, { force: true });
        await symlink("/dev/zero", manifestLink);
        await store.sync(
          "conv-sec",
          [{ relPath: "Doc.txt", contentKey: "v2", readContent: () => "Hello doc 2" }],
          "Index 2\n",
        );
        expect((await lstat(manifestLink)).isSymbolicLink()).toBe(false);
      }

      // Item 5: pre-existing library/ without our manifest survives sync and clearAll untouched.
      const convPre = join(root, "conv-pre");
      await mkdir(join(convPre, CONVERSATION_LIBRARY_DIR), { recursive: true });
      const preExisting = join(convPre, CONVERSATION_LIBRARY_DIR, "user-code.txt");
      await writeFile(preExisting, "USER_PREEXISTING_FILE", "utf8");

      const convOtherUnowned = join(root, "conv-other-unowned");
      await mkdir(join(convOtherUnowned, CONVERSATION_LIBRARY_DIR), { recursive: true });
      const otherPre = join(convOtherUnowned, CONVERSATION_LIBRARY_DIR, "keep.txt");
      await writeFile(otherPre, "OTHER_UNOWNED_FILE", "utf8");

      const target = await store.resolveTarget?.("conv-pre");
      expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
      await store.sync(
        "conv-pre",
        [{ relPath: "Notes/A.txt", contentKey: "k1", readContent: () => "Mirrored text" }],
        "Fallback index\n",
        target?.libraryDir,
      );
      expect(await readFile(preExisting, "utf8")).toBe("USER_PREEXISTING_FILE");
      expect(
        await readFile(join(convPre, CONVERSATION_LIBRARY_FALLBACK_DIR, "Notes/A.txt"), "utf8"),
      ).toBe("Mirrored text");

      await store.clearAll();
      expect(existsSync(join(convPre, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
      expect(await readFile(preExisting, "utf8")).toBe("USER_PREEXISTING_FILE");
      expect(await readFile(otherPre, "utf8")).toBe("OTHER_UNOWNED_FILE");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("remembers owned folder names in app data across restarts, writes manifests atomically, and wipes/rebuilds when the record is unreadable (Part 2 Item 1)", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-conv-state-"));
    const dataDir = join(root, "app-data");
    const convsDir = join(root, "convs");
    const stateFile = join(dataDir, "conversation-files-dirs.json");
    try {
      const store1 = createConversationFilesStore({
        folderOf: (key) => join(convsDir, key),
        conversationsRoot: () => convsDir,
        stateFile,
      });

      // Normal conversation: write two files, verify atomic rename leaves no .tmp artifacts.
      await store1.sync(
        "conv-1",
        [
          { relPath: "Docs/Keep.txt", contentKey: "k1", readContent: () => "Keep" },
          { relPath: "Docs/Removed.txt", contentKey: "r1", readContent: () => "Gone soon" },
        ],
        "Index 1\n",
      );
      const conv1Dir = join(convsDir, "conv-1");
      expect((await readdir(conv1Dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      expect((await readdir(dataDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

      // Simulate restart + deleted, emptied, truncated, and symlinked manifest in turn.
      const outside = join(root, "outside.txt");
      await writeFile(outside, "UNCHANGED_OUTSIDE", "utf8");
      const breakModes: ReadonlyArray<() => Promise<void>> = [
        () => rm(join(conv1Dir, MANIFEST_FILE), { force: true }),
        () => writeFile(join(conv1Dir, MANIFEST_FILE), "", "utf8"),
        () => writeFile(join(conv1Dir, MANIFEST_FILE), '{"version":1,"files":', "utf8"),
        async () => {
          await rm(join(conv1Dir, MANIFEST_FILE), { force: true });
          await symlink(outside, join(conv1Dir, MANIFEST_FILE));
        },
      ];
      for (const breakManifest of breakModes) {
        await store1.sync(
          "conv-1",
          [
            { relPath: "Docs/Keep.txt", contentKey: "k1", readContent: () => "Keep" },
            { relPath: "Docs/Stale.txt", contentKey: "s1", readContent: () => "Stale" },
          ],
          "Index stale\n",
        );
        await breakManifest();

        const restarted = createConversationFilesStore({
          folderOf: (key) => join(convsDir, key),
          conversationsRoot: () => convsDir,
          stateFile,
        });
        const target = await restarted.resolveTarget?.("conv-1");
        expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
        await restarted.sync(
          "conv-1",
          [{ relPath: "Docs/Keep.txt", contentKey: "k1", readContent: () => "Keep" }],
          "Index clean\n",
          target?.libraryDir,
        );
        expect(existsSync(join(conv1Dir, CONVERSATION_LIBRARY_DIR, "Docs/Stale.txt"))).toBe(false);
        expect(existsSync(join(conv1Dir, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
        expect(
          await readFile(join(conv1Dir, CONVERSATION_LIBRARY_DIR, "Docs/Keep.txt"), "utf8"),
        ).toBe("Keep");
        expect(await readFile(outside, "utf8")).toBe("UNCHANGED_OUTSIDE");
      }

      // Pre-existing unowned library/ + deleted manifest clears only our fallback folder.
      const conv2Dir = join(convsDir, "conv-2");
      await mkdir(join(conv2Dir, CONVERSATION_LIBRARY_DIR), { recursive: true });
      await writeFile(join(conv2Dir, CONVERSATION_LIBRARY_DIR, "user.txt"), "USER_OWNED", "utf8");
      await store1.sync(
        "conv-2",
        [{ relPath: "Docs/Old.txt", contentKey: "o1", readContent: () => "Old" }],
        "Fallback\n",
      );
      await rm(join(conv2Dir, MANIFEST_FILE), { force: true });
      const restarted2 = createConversationFilesStore({
        folderOf: (key) => join(convsDir, key),
        conversationsRoot: () => convsDir,
        stateFile,
      });
      await restarted2.clear("conv-2");
      expect(existsSync(join(conv2Dir, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
      expect(await readFile(join(conv2Dir, CONVERSATION_LIBRARY_DIR, "user.txt"), "utf8")).toBe(
        "USER_OWNED",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("scales manifest read limit from file count and round-trips 60,000 entries generated in memory (Part 2 Item 7)", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-conv-60k-"));
    const dataDir = join(root, "app-data");
    const convDir = join(root, "conv-60k");
    const stateFile = join(dataDir, "conversation-files-dirs.json");
    try {
      await mkdir(join(convDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
      const entryCount = 60_000;
      const files: ManifestData["files"] = {};
      for (let i = 0; i < entryCount; i += 1) {
        files[
          `Quarterly Financial Reports 2026/Region-${i % 50}/Annual-Audit-Statement-${String(i).padStart(5, "0")}.txt`
        ] = {
          contentKey: `sha256-${String(i).padStart(58, "0")}:2026-01-01T00:00:00.000Z:ready`,
          size: 4096 + i,
          mtimeNs: "1735689600000000000",
          ctimeNs: "1735689600000000000",
          ino: String(100_000 + i),
        };
      }
      const manifest: ManifestData = {
        version: 1,
        libraryDir: CONVERSATION_LIBRARY_DIR,
        files,
      };
      const rawJson = JSON.stringify(manifest);
      const byteLen = Buffer.byteLength(rawJson, "utf8");
      expect(byteLen).toBeGreaterThan(16 * 1024 * 1024);

      const manifestPath = join(convDir, MANIFEST_FILE);
      await writeOwnerFileAtomic(manifestPath, rawJson);

      // Fixed 16 MiB limit rejects it, while the file-count-scaled limit reads and parses all 60,000 entries.
      expect(await readOwnerFile(manifestPath, manifestReadLimit(0))).toBeNull();
      const limit60k = manifestReadLimit(entryCount);
      expect(limit60k).toBeGreaterThan(byteLen);
      const readBack = await readOwnerFile(manifestPath, limit60k);
      expect(readBack).not.toBeNull();
      const parsed = parseManifest(readBack ?? "");
      expect(parsed?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
      expect(Object.keys(parsed?.files ?? {})).toHaveLength(entryCount);

      // With app-data state recording 60,000 files, resolveTarget reuses library/ instead of starting a new folder.
      await mkdir(dataDir, { recursive: true });
      await writeOwnerFileAtomic(
        stateFile,
        JSON.stringify({
          version: 1,
          conversations: {
            "conv-60k": {
              folder: convDir,
              libraryDir: CONVERSATION_LIBRARY_DIR,
              fileCount: entryCount,
            },
          },
        }),
      );
      const store = createConversationFilesStore({
        folderOf: () => convDir,
        stateFile,
      });
      const target = await store.resolveTarget?.("conv-60k");
      expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
      if (process.platform !== "win32" && existsSync("/dev/zero")) {
        expect(await readOwnerFile("/dev/zero", limit60k)).toBeNull();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps nested Folders named library distinct and rejects paths outside our mirrored folder (Review Boxes 7 & 8)", () => {
    const plan = planConversationFiles({
      folders: [
        { id: "f-outer", name: "library", parentId: null },
        { id: "f-inner", name: "library", parentId: "f-outer" },
      ],
      documents: [
        {
          id: "d-outer",
          name: "Doc",
          kind: "markdown",
          folderId: "f-outer",
          contentHash: "h1",
          contentKey: "k1",
          size: 10,
        },
        {
          id: "d-inner",
          name: "Doc",
          kind: "markdown",
          folderId: "f-inner",
          contentHash: "h2",
          contentKey: "k2",
          size: 20,
        },
      ],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });
    const convRoot = "/tmp/conv-nested";
    // Box 8: nested Folders named `library` never overwrite each other in lookup maps.
    expect(
      lookupConversationFile(plan, "library/library/Doc.txt", { roots: [convRoot] }),
    ).toMatchObject({
      kind: "document",
      documentId: "d-outer",
      fullRelPath: "library/library/Doc.txt",
    });
    expect(
      lookupConversationFile(plan, "library/library/library/Doc.txt", { roots: [convRoot] }),
    ).toMatchObject({
      kind: "document",
      documentId: "d-inner",
      fullRelPath: "library/library/library/Doc.txt",
    });
    // Box 7: bare relative paths outside `library/`, root INDEX.txt, parent escapes, and foreign roots never match.
    expect(lookupConversationFile(plan, "library/Doc.txt", { roots: [convRoot] })).toBeNull();
    expect(lookupConversationFile(plan, "INDEX.txt", { roots: [convRoot] })).toBeNull();
    expect(
      lookupConversationFile(plan, "/elsewhere/library/library/Doc.txt", { roots: [convRoot] }),
    ).toBeNull();
    expect(
      lookupConversationFile(plan, `${convRoot}/../elsewhere/library/library/Doc.txt`, {
        roots: [convRoot],
      }),
    ).toBeNull();
    expect(
      lookupConversationFile(plan, "../elsewhere/library/library/Doc.txt", { roots: [convRoot] }),
    ).toBeNull();
    // Valid normalized paths under our mirrored folder still match.
    expect(
      lookupConversationFile(plan, "./library/library/Doc.txt", { roots: [convRoot] }),
    ).toMatchObject({ documentId: "d-outer" });
    expect(
      lookupConversationFile(plan, `${convRoot}/library/library/library/Doc.txt`, {
        roots: [convRoot],
      }),
    ).toMatchObject({ documentId: "d-inner" });
  });

  it("claims new folders exclusively, waits for batch writers on error, continues clearAll after a failure, keeps records until removal succeeds, and reports unreadable records (Review Boxes 10, 13, 14, 15, 16)", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-conv-boxes-"));
    const dataDir = join(root, "app-data");
    const convsDir = join(root, "convs");
    const stateFile = join(dataDir, "conversation-files-dirs.json");
    try {
      // Box 16: runBatched waits for all concurrent writers in the batch to finish before rethrowing.
      let slowFinished = false;
      let releaseSlow = () => {};
      const slowGate = new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      const batchPromise = runBatched([1, 2], async (item) => {
        if (item === 1) throw new Error("writer-1-boom");
        await slowGate;
        slowFinished = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(slowFinished).toBe(false);
      releaseSlow();
      await expect(batchPromise).rejects.toThrow("writer-1-boom");
      expect(slowFinished).toBe(true);

      // Box 10: User creates `library/` between resolveTarget and sync -> exclusive create moves to fallback, never touches User's folder.
      const store = createConversationFilesStore({
        folderOf: (key) => join(convsDir, key),
        conversationsRoot: () => convsDir,
        stateFile,
      });
      const convRace = join(convsDir, "conv-race");
      await mkdir(convRace, { recursive: true });
      const planned = await store.resolveTarget?.("conv-race");
      expect(planned?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
      await mkdir(join(convRace, CONVERSATION_LIBRARY_DIR), { recursive: true });
      const userFile = join(convRace, CONVERSATION_LIBRARY_DIR, "user-code.txt");
      await writeFile(userFile, "USER_CONCURRENT_FILE", "utf8");

      const firstSync = await store.sync(
        "conv-race",
        [{ relPath: "A.txt", contentKey: "k1", readContent: () => "alpha" }],
        "Index\n",
        planned?.libraryDir,
      );
      expect(firstSync?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
      expect(await readFile(userFile, "utf8")).toBe("USER_CONCURRENT_FILE");
      // Second sync with the claimed fallback dir populates it cleanly and leaves User's `library/` untouched even on clear.
      const secondSync = await store.sync(
        "conv-race",
        [{ relPath: "A.txt", contentKey: "k1", readContent: () => "alpha" }],
        "Index fallback\n",
        CONVERSATION_LIBRARY_FALLBACK_DIR,
      );
      expect(secondSync?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
      expect(
        await readFile(join(convRace, CONVERSATION_LIBRARY_FALLBACK_DIR, "A.txt"), "utf8"),
      ).toBe("alpha");
      await store.clear("conv-race");
      expect(existsSync(join(convRace, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
      expect(await readFile(userFile, "utf8")).toBe("USER_CONCURRENT_FILE");

      // Boxes 13, 14 & 15: POSIX permission checks (non-root only so root containers don't bypass chmod).
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const convFail = join(convsDir, "conv-fail");
        const convOk = join(convsDir, "conv-ok");
        await store.sync(
          "conv-fail",
          [{ relPath: "Locked.txt", contentKey: "l1", readContent: () => "locked" }],
          "Index fail\n",
        );
        await store.sync(
          "conv-ok",
          [{ relPath: "Clean.txt", contentKey: "c1", readContent: () => "clean" }],
          "Index ok\n",
        );

        // Lock conv-fail's owned subfolder parent permissions so rm(conv-fail/library) fails with EACCES.
        await chmod(join(convFail, CONVERSATION_LIBRARY_DIR), 0o500);
        await chmod(convFail, 0o500);
        try {
          await expect(store.clearAll()).rejects.toThrow();
          // Box 13: conv-ok was STILL cleared even though conv-fail failed.
          expect(existsSync(join(convOk, CONVERSATION_LIBRARY_DIR))).toBe(false);
          // Box 14: conv-fail's manifest and app-data record stayed intact while its folder still existed.
          expect(existsSync(join(convFail, CONVERSATION_LIBRARY_DIR))).toBe(true);
          expect(existsSync(join(convFail, MANIFEST_FILE))).toBe(true);
          const stateRaw = await readFile(stateFile, "utf8");
          expect(stateRaw).toContain("conv-fail");
          expect(stateRaw).not.toContain("conv-ok");
        } finally {
          await chmod(convFail, 0o700);
          await chmod(join(convFail, CONVERSATION_LIBRARY_DIR), 0o700);
        }
        // Retry now succeeds and clears folder, manifest, and app-data record.
        await store.clearAll();
        expect(existsSync(join(convFail, CONVERSATION_LIBRARY_DIR))).toBe(false);
        expect(existsSync(join(convFail, MANIFEST_FILE))).toBe(false);
        expect(await readFile(stateFile, "utf8")).not.toContain("conv-fail");

        // Box 15a: without an app-data record, sync/resolveTarget report an unreadable manifest, while clear leaves it alone without error;
        // WITH an app-data record, the app-data record decides and clear still removes our owned folder.
        const convUnreadable = join(convsDir, "conv-unreadable");
        await store.sync(
          "conv-unreadable",
          [{ relPath: "Doc.txt", contentKey: "u1", readContent: () => "secret" }],
          "Index\n",
        );
        const manifestPath = join(convUnreadable, MANIFEST_FILE);
        await chmod(manifestPath, 0o000);
        const freshNoState = createConversationFilesStore({
          folderOf: (key) => join(convsDir, key),
        });
        try {
          await expect(freshNoState.resolveTarget?.("conv-unreadable")).rejects.toThrow();
          await expect(
            freshNoState.sync(
              "conv-unreadable",
              [{ relPath: "Doc.txt", contentKey: "u2", readContent: () => "secret2" }],
              "Index 2\n",
            ),
          ).rejects.toThrow();
          await expect(freshNoState.clear("conv-unreadable")).resolves.toBeUndefined();
          expect(existsSync(join(convUnreadable, CONVERSATION_LIBRARY_DIR))).toBe(true);
          // With our app-data record, clear removes our owned folder even while manifest is unreadable.
          await store.clear("conv-unreadable");
          expect(existsSync(join(convUnreadable, CONVERSATION_LIBRARY_DIR))).toBe(false);
        } finally {
          await chmod(manifestPath, 0o600).catch(() => undefined);
        }

        // Box 15b: an existing app-data state file that cannot be opened is reported, not treated as absent.
        await writeOwnerFileAtomic(stateFile, JSON.stringify({ version: 1, conversations: {} }));
        await chmod(stateFile, 0o000);
        const freshWithLockedState = createConversationFilesStore({
          folderOf: (key) => join(convsDir, key),
          stateFile,
        });
        try {
          await expect(freshWithLockedState.resolveTarget?.("conv-any")).rejects.toThrow();
        } finally {
          await chmod(stateFile, 0o600);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
