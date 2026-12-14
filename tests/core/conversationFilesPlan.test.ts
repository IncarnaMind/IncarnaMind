import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

  it("writes owner-only files incrementally, rewrites edited copies, prunes symlinks/extras, clears at once, and syncs 2,000 unchanged docs in under 1 s", async () => {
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

      // 2,000-Document store benchmark: first-time & later unchanged preparation.
      const twoThousand = Array.from({ length: 2000 }, (_, i) => ({
        relPath: `Batch-${String(Math.floor(i / 100)).padStart(2, "0")}/Doc-${String(i + 1).padStart(4, "0")}.txt`,
        contentKey: `hash-${i}`,
        readContent: () => `[Page 1]\nDocument ${i + 1} content.`,
      }));
      const indexText = `${twoThousand.map((each) => `- library/${each.relPath}`).join("\n")}\n`;
      const t0 = performance.now();
      await store.sync("conv-2k", twoThousand, indexText);
      const firstMs = performance.now() - t0;

      const t1 = performance.now();
      await store.sync("conv-2k", twoThousand, indexText);
      const laterMs = performance.now() - t1;
      console.log(`[bench:store-2000] firstMs=${firstMs.toFixed(1)} laterMs=${laterMs.toFixed(1)}`);
      expect(laterMs).toBeLessThan(1000);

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
      true,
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
      true,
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

    expect(enAfter).toContain("library/INDEX.txt");
    expect(zhAfter).toContain("library/INDEX.txt");
    expect(withheldConversationToolLine("search")).toContain("library/INDEX.txt");
    expect(withheldConversationToolLine("propose_changes")).toBeNull();
    expect(stripRawHandlesFromReply("Revenue was $48.2M [:1.2ab] [cite:abcd1234].", true)).toBe(
      "Revenue was $48.2M .",
    );

    const bytes = (s: string) => Buffer.byteLength(s, "utf8");
    console.log(
      `[bench:bytes] standingEN=${bytes(enBefore)}->${bytes(enAfter)} standingZH=${bytes(zhBefore)}->${bytes(zhAfter)} server=${bytes(SERVER_INSTRUCTIONS)}->${bytes(CONVERSATION_FILES_SERVER_INSTRUCTIONS)} promptEN=${bytes(promptEnBefore)}->${bytes(promptEnAfter)} promptZH=${bytes(promptZhBefore)}->${bytes(promptZhAfter)}`,
    );
    expect(bytes(enAfter)).toBeLessThan(bytes(enBefore));
    expect(bytes(zhAfter)).toBeLessThan(bytes(zhBefore));
    expect(bytes(CONVERSATION_FILES_SERVER_INSTRUCTIONS)).toBeLessThan(bytes(SERVER_INSTRUCTIONS));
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
});
