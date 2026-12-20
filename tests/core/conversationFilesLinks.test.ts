import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { lookupConversationFile } from "../../src/core/agents/conversationFilesPaths";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import { stripRawHandlesFromReply } from "../../src/core/agents/conversationFilesPrompt";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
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
  const zhEntry = plan.entries.find((e) => e.kind === "document" && e.documentId === "doc-zh");
  const noteEntry = plan.entries.find((e) => e.kind === "note" && e.mindId === "note-board");
  const zhNoteEntry = plan.entries.find((e) => e.kind === "note" && e.mindId === "note-zh");
  if (!muniEntry || !dupEntry || !zhEntry || !noteEntry || !zhNoteEntry) {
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

  it("holds back a link or bare path split across streaming chunks so its path never flashes", () => {
    const { convRoot, resolver, muniEntry } = fixtureResolver();
    const encodedRoot = "/Users/tester/App%20Support/conversations/conv-1";
    const muniFileName = muniEntry.fullRelPath.split("/").at(-1) ?? "";
    const fullLink = `Page 187 of [${muniFileName}](file://${encodedRoot}/${muniEntry.fullRelPath}#L5374-L5376).`;

    let prev = "";
    for (let i = 1; i <= fullLink.length; i += 1) {
      const preview = stripRawHandlesFromReply(fullLink.slice(0, i), false, resolver);
      expect(preview).not.toContain("file://");
      expect(preview).not.toContain("library/");
      expect(preview).not.toContain(".txt");
      expect(preview).not.toContain("#L5374");
      expect(preview.trimEnd().startsWith(prev.trimEnd())).toBe(true);
      prev = preview;
    }
    expect(stripRawHandlesFromReply(fullLink, true, resolver)).toBe(
      "Page 187 of Municipal Operations Review 2026.pdf.",
    );

    const fullBare = `See ${convRoot}/${muniEntry.fullRelPath}#L5374-L5376.`;
    let prevBare = "";
    for (let i = 1; i <= fullBare.length; i += 1) {
      const preview = stripRawHandlesFromReply(fullBare.slice(0, i), false, resolver);
      expect(preview).not.toContain("library/");
      expect(preview).not.toContain(".txt");
      expect(preview).not.toContain("#L5374");
      expect(preview.startsWith(prevBare)).toBe(true);
      prevBare = preview;
    }
    expect(stripRawHandlesFromReply(fullBare, true, resolver)).toBe(
      "See Municipal Operations Review 2026.pdf.",
    );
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
            request.progress?.({ kind: "said", text: p1, delta: p1 });
            await new Promise((r) => setTimeout(r, 10));
            request.progress?.({ kind: "said", text: p2, delta: `${dir}/${rel}#L1-L2).` });
            return { kind: "finished", reply: p2 };
          }

          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          const c1 = "Key finding in [Municipal Review](file://";
          const c2 = `${c1}${dir}/${rel}#L1-L2) and ${rel}.`;
          request.progress?.({ kind: "said", text: c1, delta: c1 });
          await new Promise((r) => setTimeout(r, 10));
          request.progress?.({ kind: "said", text: c2, delta: `${dir}/${rel}#L1-L2) and ${rel}.` });
          return {
            kind: "finished",
            reply: `Key finding in [Municipal Review](${fileUrl}) and ${rel}.`,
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
    core.on("agents.noteTurn", (e) => {
      events.push(e);
      if (e.state === "working" && e.reply) liveReplies.push(e.reply);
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
      expect(qEnd?.reply).toBe("Found on page 1 of Municipal-Review.");
      for (const live of liveReplies) {
        expect(live).not.toContain("file://");
        expect(live).not.toContain("library/");
      }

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

      await client.settled();
      const noteText = readMind(client).textContent;
      expect(noteText).toContain("Key finding in Municipal Review and Municipal-Review.");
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
