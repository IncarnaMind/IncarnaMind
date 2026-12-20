import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { lookupConversationFile } from "../../src/core/agents/conversationFilesPaths";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import { stripRawHandlesFromReply } from "../../src/core/agents/conversationFilesPrompt";
import { cleanConversationText } from "../../src/core/agents/conversationFilesReply";
import { nextCleanDelta } from "../../src/core/agents/replyWritingTypes";
import { ALL_SHARED_ID, type NoteDraftEvent, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function fixtureResolver() {
  const convRoot = "/Users/tester/App Support/conversations/conv-1";
  const winRoot = "C:\\Users\\tester\\conversations\\conv-1";
  const plan = planConversationFiles({
    folders: [
      { id: "f-ops", name: "Operations", parentId: null },
      { id: "f-hash", name: "Folder #1", parentId: null },
      { id: "f-lib", name: "Library", parentId: null },
      { id: "f-zh", name: "市政报告", parentId: null },
    ],
    documents: [
      {
        id: "doc-muni",
        name: "Municipal Operations Review 2026.pdf",
        kind: "pdf",
        folderId: "f-ops",
        contentHash: "h-muni",
        contentKey: "k-muni",
        size: 120_000,
      },
      {
        id: "doc-dup",
        name: "Budget (2).xlsx",
        kind: "xlsx",
        folderId: "f-ops",
        contentHash: "h-dup",
        contentKey: "k-dup",
        size: 8_000,
      },
      {
        id: "doc-hash",
        name: "Issue #42 Summary.pdf",
        kind: "pdf",
        folderId: "f-ops",
        contentHash: "h-hash",
        contentKey: "k-hash",
        size: 12_000,
      },
      {
        id: "doc-csharp",
        name: "C# Guide.pdf",
        kind: "pdf",
        folderId: "f-hash",
        contentHash: "h-csharp",
        contentKey: "k-csharp",
        size: 14_000,
      },
      {
        id: "doc-nested-lib",
        name: "Handbook.pdf",
        kind: "pdf",
        folderId: "f-lib",
        contentHash: "h-lib",
        contentKey: "k-lib",
        size: 10_000,
      },
      {
        id: "doc-bracket",
        name: "Report [2026].pdf",
        kind: "pdf",
        folderId: "f-ops",
        contentHash: "h-bracket",
        contentKey: "k-bracket",
        size: 11_000,
      },
      {
        id: "doc-tick",
        name: "Report `v1` Final.pdf",
        kind: "pdf",
        folderId: "f-ops",
        contentHash: "h-tick",
        contentKey: "k-tick",
        size: 11_500,
      },
      {
        id: "doc-zh",
        name: "2026年市政运营评估报告.pdf",
        kind: "pdf",
        folderId: "f-zh",
        contentHash: "h-zh",
        contentKey: "k-zh",
        size: 95_000,
      },
    ],
    unreadyDocuments: [],
    notes: [
      {
        id: "note-board",
        title: "Q3 Board Summary",
        folderId: "f-ops",
        contentKey: "k-note",
        size: 400,
      },
      {
        id: "note-zh",
        title: "第三季度董事会纪要",
        folderId: "f-zh",
        contentKey: "k-note-zh",
        size: 300,
      },
    ],
    notSharedCount: 0,
    nothingShared: false,
  });

  const muniEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-muni");
  const dupEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-dup");
  const hashEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-hash");
  const csharpEntry = plan.entries.find(
    (e) => e.kind === "document" && e.documentId === "doc-csharp",
  );
  const nestedLibEntry = plan.entries.find(
    (e) => e.kind === "document" && e.documentId === "doc-nested-lib",
  );
  const bracketEntry = plan.entries.find(
    (e) => e.kind === "document" && e.documentId === "doc-bracket",
  );
  const tickEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-tick");
  const zhEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-zh");
  const noteEntry = plan.entries.find((e) => e.kind === "note" && e.mindId === "note-board");
  const zhNoteEntry = plan.entries.find((e) => e.kind === "note" && e.mindId === "note-zh");
  if (
    !muniEntry ||
    !dupEntry ||
    !hashEntry ||
    !csharpEntry ||
    !nestedLibEntry ||
    !bracketEntry ||
    !tickEntry ||
    !zhEntry ||
    !noteEntry ||
    !zhNoteEntry
  ) {
    throw new Error("Expected fixture entries");
  }

  const roots = [convRoot, winRoot];
  const resolver = {
    libraryDir: plan.libraryDir,
    roots,
    lookup: (rawPath: string) =>
      lookupConversationFile(plan, rawPath, { roots, allowRelative: true }),
  };
  return {
    convRoot,
    winRoot,
    plan,
    resolver,
    muniEntry,
    dupEntry,
    hashEntry,
    csharpEntry,
    nestedLibEntry,
    bracketEntry,
    tickEntry,
    zhEntry,
    noteEntry,
    zhNoteEntry,
  };
}

describe("sanitizing mirrored library links and paths in replies (#4392)", () => {
  it("strips file://, plain absolute, Windows, relative, percent-encoded, and Chinese Markdown links to link text or Document name", () => {
    const { convRoot, winRoot, resolver, muniEntry, dupEntry, zhEntry } = fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const muniAbs = `${convRoot}/${muniEntry.fullRelPath}`;
    const muniFileUrl = `file://${encodedRoot}/${muniEntry.fullRelPath}#L5374-L5376`;
    const muniFileName = muniEntry.fullRelPath.split("/").at(-1) ?? "";
    const zhEncodedRel = zhEntry.fullRelPath
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const zhFileUrl = `file://${encodedRoot}/${zhEncodedRel}#L12-L18`;
    const zhFileName = zhEntry.fullRelPath.split("/").at(-1) ?? "";
    const winFileUrl = `file:///C:/Users/tester/conversations/conv-1/${muniEntry.fullRelPath}#L9`;
    const winAbs = `${winRoot}\\${muniEntry.fullRelPath.replaceAll("/", "\\")}`;

    // Custom link text kept as plain text (exact regression shape).
    expect(
      stripRawHandlesFromReply(
        `This appears on page 187 of [Municipal-Operations-Review-2026](${muniFileUrl}).`,
        true,
        resolver,
      ),
    ).toBe("This appears on page 187 of Municipal-Operations-Review-2026.");

    // Link text is copy filename or path -> becomes Document's name from index.
    expect(stripRawHandlesFromReply(`See [${muniFileName}](${muniFileUrl}).`, true, resolver)).toBe(
      "See Municipal Operations Review 2026.pdf.",
    );
    expect(
      stripRawHandlesFromReply(
        `See [\`${muniEntry.fullRelPath}\`](${muniAbs}#L10).`,
        true,
        resolver,
      ),
    ).toBe("See Municipal Operations Review 2026.pdf.");
    expect(
      stripRawHandlesFromReply(
        `See [${muniFileName}](./${muniEntry.fullRelPath}).`,
        true,
        resolver,
      ),
    ).toBe("See Municipal Operations Review 2026.pdf.");

    // Windows file:// and plain backslash path, plus balanced parentheses in filename.
    expect(stripRawHandlesFromReply(`See [the review](${winFileUrl}).`, true, resolver)).toBe(
      "See the review.",
    );
    expect(stripRawHandlesFromReply(`See [${muniFileName}](${winAbs}).`, true, resolver)).toBe(
      "See Municipal Operations Review 2026.pdf.",
    );
    const dupFileName = dupEntry.fullRelPath.split("/").at(-1) ?? "";
    expect(
      stripRawHandlesFromReply(
        `See [${dupFileName}](${dupEntry.fullRelPath}#L3-L5).`,
        true,
        resolver,
      ),
    ).toBe("See Budget (2).xlsx.");

    // Chinese percent-encoded file:// link and plain Chinese path.
    expect(stripRawHandlesFromReply(`详情见[市政评估](${zhFileUrl})。`, true, resolver)).toBe(
      "详情见市政评估。",
    );
    expect(
      stripRawHandlesFromReply(
        `详情见[${zhFileName}](${zhEntry.fullRelPath}#L12)。`,
        true,
        resolver,
      ),
    ).toBe("详情见2026年市政运营评估报告.pdf。");
  });

  it("replaces bare library paths in English and Chinese running text with the Document's or Note's name", () => {
    const { convRoot, winRoot, resolver, muniEntry, zhEntry, noteEntry, zhNoteEntry } =
      fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const muniFileUrl = `file://${encodedRoot}/${muniEntry.fullRelPath}#L5374-L5376`;
    const muniAbs = `${convRoot}/${muniEntry.fullRelPath}`;
    const winAbs = `${winRoot}\\${muniEntry.fullRelPath.replaceAll("/", "\\")}`;

    expect(stripRawHandlesFromReply(`Found in ${muniFileUrl}.`, true, resolver)).toBe(
      "Found in Municipal Operations Review 2026.pdf.",
    );
    expect(stripRawHandlesFromReply(`Found in ${muniAbs}#L40-L42.`, true, resolver)).toBe(
      "Found in Municipal Operations Review 2026.pdf.",
    );
    expect(stripRawHandlesFromReply(`Found in ${winAbs}.`, true, resolver)).toBe(
      "Found in Municipal Operations Review 2026.pdf.",
    );
    expect(
      stripRawHandlesFromReply(
        `Found in ./${muniEntry.fullRelPath} and \`${noteEntry.fullRelPath}\`.`,
        true,
        resolver,
      ),
    ).toBe("Found in Municipal Operations Review 2026.pdf and Q3 Board Summary.");
    expect(
      stripRawHandlesFromReply(
        `详见${zhEntry.fullRelPath}#L12-L15，另见${zhNoteEntry.fullRelPath}。`,
        true,
        resolver,
      ),
    ).toBe("详见2026年市政运营评估报告.pdf，另见第三季度董事会纪要。");
  });

  it("handles two links in one sentence and links to a Note's copy", () => {
    const { convRoot, resolver, muniEntry, noteEntry, zhNoteEntry } = fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const muniFileName = muniEntry.fullRelPath.split("/").at(-1) ?? "";
    const noteFileName = noteEntry.fullRelPath.split("/").at(-1) ?? "";

    expect(
      stripRawHandlesFromReply(
        `Compare [${muniFileName}](file://${encodedRoot}/${muniEntry.fullRelPath}#L1-L2) with [${noteFileName}](${noteEntry.fullRelPath}#L5) and [board summary](${convRoot}/${noteEntry.fullRelPath}).`,
        true,
        resolver,
      ),
    ).toBe("Compare Municipal Operations Review 2026.pdf with Q3 Board Summary and board summary.");

    expect(
      stripRawHandlesFromReply(
        `参考[${zhNoteEntry.fullRelPath.split("/").at(-1)}](${zhNoteEntry.fullRelPath})。`,
        true,
        resolver,
      ),
    ).toBe("参考第三季度董事会纪要。");
  });

  it("leaves web links, files made outside library/, and another library/ folder alone", () => {
    const { convRoot, resolver, muniEntry } = fixtureResolver();
    const outsideInConv = `${convRoot}/generated-report.pdf`;
    const otherLibraryAbs = `/other/workspace/conv-9/${muniEntry.fullRelPath}`;
    const otherLibraryUrl = `file:///other/workspace/conv-9/${muniEntry.fullRelPath}#L10`;

    const text = [
      "Web: [Docs](https://example.com/library/Operations/Municipal.txt).",
      `Made outside library: [Report](file://${outsideInConv}) and ${outsideInConv}.`,
      `Other library link: [Other](${otherLibraryUrl}).`,
      `Other library bare: ${otherLibraryAbs}.`,
    ].join("\n");

    expect(stripRawHandlesFromReply(text, true, resolver)).toBe(text);
  });

  it("sanitizes Documents and Folders with # in their name, embedded paths in link text, and autolinks", () => {
    const { convRoot, plan, resolver, muniEntry, hashEntry, csharpEntry, nestedLibEntry } =
      fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const hashFileUrl = `file://${encodedRoot}/${hashEntry.fullRelPath}#L10-L12`;

    expect(stripRawHandlesFromReply(`[Issue 42](${hashEntry.fullRelPath})`, true, resolver)).toBe(
      "Issue 42",
    );
    expect(stripRawHandlesFromReply(`See ${hashEntry.fullRelPath}.`, true, resolver)).toBe(
      "See Issue #42 Summary.pdf.",
    );
    expect(
      stripRawHandlesFromReply(`[Issue 42](${hashEntry.fullRelPath}#L10)`, true, resolver),
    ).toBe("Issue 42");
    expect(
      stripRawHandlesFromReply(
        `See [${hashEntry.fullRelPath.split("/").at(-1)}](${hashFileUrl}).`,
        true,
        resolver,
      ),
    ).toBe("See Issue #42 Summary.pdf.");
    expect(stripRawHandlesFromReply(`See ${csharpEntry.fullRelPath}#L3.`, true, resolver)).toBe(
      "See C# Guide.pdf.",
    );

    // file:// URL with trailing :N line suffix and Folder named "Library" (`library/Library/...`).
    expect(
      stripRawHandlesFromReply(
        `See [review](file://${encodedRoot}/${muniEntry.fullRelPath}:12) and ${nestedLibEntry.fullRelPath}.`,
        true,
        resolver,
      ),
    ).toBe("See review and Handbook.pdf.");

    // Incomplete multi-byte UTF-8 percent sequence in a Chinese conversation root stays held.
    const zhRoot = "/Users/张/conversations/conv-1";
    const zhRootResolver = {
      libraryDir: plan.libraryDir,
      roots: [zhRoot],
      lookup: (rawPath: string) =>
        lookupConversationFile(plan, rawPath, { roots: [zhRoot], allowRelative: true }),
    };
    const zhRootUrl = `See file:///Users/${encodeURIComponent("张")}/conversations/conv-1/${muniEntry.fullRelPath}.`;
    let prevZhRoot = "";
    for (let i = 1; i <= zhRootUrl.length; i += 1) {
      const preview = stripRawHandlesFromReply(zhRootUrl.slice(0, i), false, zhRootResolver);
      expect(preview).not.toContain("file://");
      expect(preview.startsWith(prevZhRoot)).toBe(true);
      prevZhRoot = preview;
    }
    expect(stripRawHandlesFromReply(zhRootUrl, true, zhRootResolver)).toBe(
      "See Municipal Operations Review 2026.pdf.",
    );

    // cleanConversationText preserves minted Note Citations for propose_changes and is off when files are off.
    expect(cleanConversationText(undefined, "conv-1")).toBeUndefined();
    const cleanWriting = cleanConversationText(
      {
        libraryDir: () => plan.libraryDir,
        roots: () => [convRoot],
        lookup: (_cid, rawPath) => resolver.lookup(rawPath),
      },
      "conv-1",
    );
    expect(
      cleanWriting?.(
        `Summary [cite:abcd1234] from [review](file://${encodedRoot}/${muniEntry.fullRelPath}#L5).`,
        true,
      ),
    ).toBe("Summary [cite:abcd1234] from review.");

    // Link text containing an embedded library/ path plus extra words.
    expect(
      stripRawHandlesFromReply(
        `[See ${muniEntry.fullRelPath} (p. 5)](${muniEntry.fullRelPath}#L5374)`,
        true,
        resolver,
      ),
    ).toBe("See Municipal Operations Review 2026.pdf (p. 5)");

    // Autolinks <library/...> and <file:///.../library/...>, leaving math < untouched.
    expect(
      stripRawHandlesFromReply(
        `See <${muniEntry.fullRelPath}> and <file://${encodedRoot}/${muniEntry.fullRelPath}#L5> when x < 5.`,
        true,
        resolver,
      ),
    ).toBe(
      "See Municipal Operations Review 2026.pdf and Municipal Operations Review 2026.pdf when x < 5.",
    );

    // Non-matching file:// URLs release while streaming instead of stalling to end-of-line.
    const otherFile = "See file:///other/path/report.pdf which summarizes the meeting";
    expect(stripRawHandlesFromReply(otherFile, false, resolver)).toBe(otherFile);
    expect(stripRawHandlesFromReply(`See ${convRoot}/chart.png now`, false, resolver)).toBe(
      `See ${convRoot}/chart.png now`,
    );
  });

  it("holds back split links, bare paths, autolinks, and citation handles monotonically without freezing start_writing", () => {
    const { convRoot, winRoot, resolver, muniEntry, bracketEntry, tickEntry, zhEntry } =
      fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const muniFileName = muniEntry.fullRelPath.split("/").at(-1) ?? "";
    const muniFileUrl = `file://${encodedRoot}/${muniEntry.fullRelPath}#L5374-L5376`;
    const muniEncodedRel = muniEntry.fullRelPath
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const muniEncodedFileUrl = `file://${encodedRoot}/${muniEncodedRel}#L5374-L5376`;
    const zhEncodedRel = zhEntry.fullRelPath
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const zhEncodedFileUrl = `file://${encodedRoot}/${zhEncodedRel}#L12`;
    const winAbs = `${winRoot}\\${muniEntry.fullRelPath.replaceAll("/", "\\")}`;

    const strictMonotonicCases: readonly { raw: string; expected: string }[] = [
      {
        raw: `See ${muniFileUrl}. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${muniEncodedFileUrl}. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${zhEncodedFileUrl}. After.`,
        expected: "See 2026年市政运营评估报告.pdf. After.",
      },
      {
        raw: `See <${muniEncodedFileUrl}>. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${convRoot}/${muniEntry.fullRelPath}#L5374-L5376. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${muniEntry.fullRelPath}. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${bracketEntry.fullRelPath}. After.`,
        expected: "See Report [2026].pdf. After.",
      },
      {
        raw: `See ${tickEntry.fullRelPath}. After.`,
        expected: "See Report `v1` Final.pdf. After.",
      },
      {
        raw: `See ./${muniEntry.fullRelPath}. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See ${winAbs}. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        raw: `See <${muniEntry.fullRelPath}>. After.`,
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
    ];

    for (const { raw, expected } of strictMonotonicCases) {
      let prev = "";
      for (let i = 1; i <= raw.length; i += 1) {
        const preview = stripRawHandlesFromReply(raw.slice(0, i), false, resolver);
        expect(preview).not.toContain("file://");
        expect(preview).not.toContain("library/");
        expect(preview).not.toContain(".txt");
        expect(preview).not.toContain("#L5374");
        expect(
          preview.startsWith(prev),
          `shrank at ${i}: prev=${JSON.stringify(prev)} next=${JSON.stringify(preview)}`,
        ).toBe(true);
        prev = preview;
      }
      expect(stripRawHandlesFromReply(raw, true, resolver)).toBe(expected);
    }

    // Markdown links and raw citation handles may trim the single space before `[` (per
    // trimIncompleteCitationTail); the non-trailing-space stream (as nextCleanDelta emits) stays
    // strictly monotonic char-by-char.
    const bracketCases: readonly { raw: string; expected: string }[] = [
      {
        raw: `Page 187 of [${muniFileName}](${muniFileUrl}).`,
        expected: "Page 187 of Municipal Operations Review 2026.pdf.",
      },
      {
        raw: "Revenue grew [cite:abcd1234]. Next paragraph.",
        expected: "Revenue grew. Next paragraph.",
      },
    ];
    for (const { raw, expected } of bracketCases) {
      let prevCommitted = "";
      for (let i = 1; i <= raw.length; i += 1) {
        const preview = stripRawHandlesFromReply(raw.slice(0, i), false, resolver);
        expect(preview).not.toContain("file://");
        expect(preview).not.toContain("library/");
        expect(preview).not.toContain("[cite:");
        const committed = preview.replace(/[ \t]+$/, "");
        expect(
          committed.startsWith(prevCommitted),
          `shrank at ${i}: prev=${JSON.stringify(prevCommitted)} next=${JSON.stringify(committed)}`,
        ).toBe(true);
        prevCommitted = committed;
      }
      expect(stripRawHandlesFromReply(raw, true, resolver)).toBe(expected);
    }

    // Chunked start_writing deltas (nextCleanDelta) never freeze on prefix boundaries or trailing space before [cite:...].
    const clean = (raw: string, landed: boolean) => stripRawHandlesFromReply(raw, landed, resolver);
    const chunkedCases: readonly { chunks: readonly string[]; expected: string }[] = [
      {
        chunks: ["See ", "file", `://${encodedRoot}/${muniEntry.fullRelPath}#L5.`, " After."],
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        chunks: [
          "See ",
          `file://${encodedRoot}/${muniEncodedRel.slice(0, muniEncodedRel.indexOf("%20") + 2)}`,
          `${muniEncodedRel.slice(muniEncodedRel.indexOf("%20") + 2)}.`,
          " After.",
        ],
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        chunks: [
          "See ",
          bracketEntry.fullRelPath.slice(0, bracketEntry.fullRelPath.indexOf("[") + 1),
          `${bracketEntry.fullRelPath.slice(bracketEntry.fullRelPath.indexOf("[") + 1)}.`,
          " After.",
        ],
        expected: "See Report [2026].pdf. After.",
      },
      {
        chunks: ["See ", "li", `${muniEntry.fullRelPath.slice(2)}.`, " After."],
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        chunks: ["See ", "./", `${muniEntry.fullRelPath}.`, " After."],
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        chunks: ["See ", "C", `${winAbs.slice(1)}.`, " After."],
        expected: "See Municipal Operations Review 2026.pdf. After.",
      },
      {
        chunks: ["Revenue grew ", "[cite:abcd1234].", " Next paragraph."],
        expected: "Revenue grew. Next paragraph.",
      },
    ];

    for (const { chunks, expected } of chunkedCases) {
      const entry = { chunks: [] as string[], emittedText: "" };
      let streamed = "";
      for (const chunk of chunks) {
        entry.chunks.push(chunk);
        const emit = nextCleanDelta(entry, chunk, clean);
        streamed += emit;
        expect(streamed).not.toContain("file://");
        expect(streamed).not.toContain("library/");
        expect(streamed).not.toContain("[cite:");
      }
      expect(streamed).toBe(expected);
      expect(clean(entry.chunks.join(""), true)).toBe(expected);
    }
  });

  it("sanitizes both conversation replies and start_writing Note text across streamed chunks end-to-end", async () => {
    const base = await mkdtemp(join(tmpdir(), "im-links-e2e-"));
    tempDirs.push(base);
    const convRoot = join(base, "conversations");
    await mkdir(convRoot, { recursive: true });
    const folderFor = async (key: string) => {
      const dir = join(convRoot, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => convRoot,
      stateFile: join(base, "state.json"),
    });

    const liveReplies: string[] = [];
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const dir = request.conversation ? await folderFor(request.conversation.key) : convRoot;
          const rel = "library/Ops/Municipal-Review.txt";
          const fileUrl = `file://${dir}/${rel}#L1-L2`;

          if (request.prompt.includes("Question turn")) {
            const p1 = "Found on page 1 of [Municipal-Review.txt](file://";
            const p2 = `${p1}${dir}/${rel}#L1-L2).`;
            const newest = `Final segment: [Municipal-Review.txt](${fileUrl}) and ${rel}.`;
            request.progress?.({ kind: "said", text: p1, delta: p1 });
            await new Promise((r) => setTimeout(r, 10));
            request.progress?.({ kind: "said", text: p2, delta: `${dir}/${rel}#L1-L2).` });
            return { kind: "finished", reply: `${p2}\n\n${newest}`, newest };
          }

          if (request.prompt.includes("Empty newest turn")) {
            return {
              kind: "finished",
              reply: "Done.\n\n[cite:abcd1234]",
              newest: "[cite:abcd1234]",
            };
          }

          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          const chunks = [
            "## Findings\n\n",
            "Key finding in ",
            "file",
            `://${dir}/${rel}#L1-L2 and `,
            "li",
            `${rel.slice(2)}.`,
            " After.",
          ];
          let acc = "";
          for (const delta of chunks) {
            acc += delta;
            request.progress?.({ kind: "said", text: acc, delta });
            await new Promise((r) => setTimeout(r, 5));
          }
          return {
            kind: "finished",
            reply: acc,
          };
        } finally {
          await agent.close();
        }
      },
    };

    const { core } = await startAgentsCore(checkingModel({}), {
      ownAi,
      conversationFiles: true,
      conversationFilesStore: store,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    await core.setAgentsEnabled(true);
    const events: NoteTurnEvent[] = [];
    const draftEvents: NoteDraftEvent[] = [];
    core.on("agents.noteTurn", (e) => {
      events.push(e);
      if (e.state === "working" && e.reply) liveReplies.push(e.reply);
    });
    core.on("agents.noteDraft", (e) => {
      draftEvents.push(e);
    });

    try {
      const folder = await core.createLibraryGroup({ name: "Ops", description: "" });
      const src = await createSourceFolder();
      const [addedDoc] = await addAndProcess(core, [
        await writeSourceFile(src, "Municipal-Review.md", "Revenue grew 12% in Q3."),
      ]);
      if (addedDoc) await core.assignDocumentGroup(addedDoc.id, folder.id);
      const { pairing } = await core.connectAgent({
        name: "Test Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const mind = await core.createMind({ title: "Target Note", folderId: folder.id });
      const waitEnded = async (turnId: string) => {
        for (let i = 0; i < 200; i += 1) {
          const hit = events.find(
            (e) =>
              e.turnId === turnId &&
              (e.state === "landed" || e.state === "failed" || e.state === "stopped"),
          );
          if (hit) return hit;
          await new Promise((r) => setTimeout(r, 15));
        }
        throw new Error(`Turn ${turnId} did not end`);
      };

      const qStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Question turn: what grew?",
      });
      expect(qStart.kind).toBe("started");
      const qEnd = qStart.kind === "started" ? await waitEnded(qStart.turnId) : null;
      expect(qEnd?.state).toBe("landed");
      expect(qEnd?.reply).toBe(
        "Found on page 1 of Municipal-Review.\n\nFinal segment: Municipal-Review and Municipal-Review.",
      );
      expect(qEnd?.newest).toBe("Final segment: Municipal-Review and Municipal-Review.");
      for (const live of liveReplies) {
        expect(live).not.toContain("file://");
        expect(live).not.toContain("library/");
      }

      const unseenAfterQ = await core.noteUnseenTurns();
      const persistedQ = unseenAfterQ.find((t) => t.turnId === qEnd?.turnId);
      expect(persistedQ?.newest).toBe("Final segment: Municipal-Review and Municipal-Review.");

      const emptyNewestStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Empty newest turn",
      });
      expect(emptyNewestStart.kind).toBe("started");
      const emptyNewestEnd =
        emptyNewestStart.kind === "started" ? await waitEnded(emptyNewestStart.turnId) : null;
      expect(emptyNewestEnd?.state).toBe("landed");
      expect(emptyNewestEnd?.newest).toBeUndefined();

      const unseenAfterEmpty = await core.noteUnseenTurns();
      const persistedEmpty = unseenAfterEmpty.find((t) => t.turnId === emptyNewestEnd?.turnId);
      expect(persistedEmpty).toBeDefined();
      expect(persistedEmpty?.newest).toBeUndefined();

      const client = await connectToMind(core, mind.id);
      const liveNoteSnapshots: string[] = [];
      client.doc.on("update", () => {
        liveNoteSnapshots.push(readMind(client).textContent);
      });

      const wStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Write turn: summarise into this note.",
      });
      expect(wStart.kind).toBe("started");
      const wEnd = wStart.kind === "started" ? await waitEnded(wStart.turnId) : null;
      expect(wEnd?.state).toBe("landed");

      const streamedDraftText = draftEvents
        .filter((e): e is Extract<NoteDraftEvent, { kind: "delta" }> => e.kind === "delta")
        .flatMap((e) => e.parts.map((p) => p.textDelta ?? ""))
        .join("");
      expect(streamedDraftText).toBe(
        "## Findings\n\nKey finding in Municipal-Review and Municipal-Review. After.",
      );
      expect(streamedDraftText).not.toContain("file://");
      expect(streamedDraftText).not.toContain("library/");

      await client.settled();
      const noteText = readMind(client).textContent;
      expect(noteText).toContain("Key finding in Municipal-Review and Municipal-Review. After.");
      expect(noteText).not.toContain("file://");
      expect(noteText).not.toContain("library/");
      for (const snap of liveNoteSnapshots) {
        expect(snap).not.toContain("file://");
        expect(snap).not.toContain("library/");
      }
    } finally {
      await core.close();
    }
  });
});
