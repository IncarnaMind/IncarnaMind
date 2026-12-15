/**
 * End-to-end tests through the core's public interface for `#4392`: handing reachable Documents
 * and other Notes to a Note's conversation as plain text files in `<conversation>/library/`
 * behind the `conversationFiles` launch switch (off by default).
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
  formatByteSize,
} from "../../src/core/agents/conversationFilesFormat";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "../../src/core/agents/conversationFilesPrompt";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { openDatabase } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { setMindScope } from "../../src/shared/mindScope";
import { resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { appendParagraph, connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { docxOf, xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";

const SCANS = join(import.meta.dirname, "../fixtures/scans");
const collectDescriptions = (value: unknown, out: string[] = []): string[] => {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectDescriptions(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "description" && typeof v === "string") out.push(v);
    else collectDescriptions(v, out);
  }
  return out;
};

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{
    tools: {
      name: string;
      description?: string;
      inputSchema?: unknown;
      outputSchema?: unknown;
    }[];
  }>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

function makeRunner(
  conversationsRoot: string,
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options?: {
    sealCheckAct?: (agent: Agent, request: RunRequest) => Promise<RunEnd>;
    onRunEntered?: () => void;
  },
) {
  const runs: RunRequest[] = [];
  const folderFor = async (key: string) => {
    const dir = join(conversationsRoot, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      runs.push(request);
      request.started?.();
      options?.onRunEntered?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        if (!request.conversation && options?.sealCheckAct) {
          return await options.sealCheckAct(agent, request);
        }
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsRoot;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.();
      }
    },
  };
  return { adapter, runs, folderFor };
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error("Expected started or sent turn");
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

async function setupCoreWithFiles(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    conversationFiles?: boolean;
    client?: OwnAiClient;
    shareAll?: boolean;
    propose?: boolean;
    scanScript?: FakeScanScript;
    sealCheckAct?: (agent: Agent, request: RunRequest) => Promise<RunEnd>;
    onRunEntered?: () => void;
    checkModel?: ReturnType<typeof checkingModel>;
    storeOverride?: (defaultStore: ConversationFilesAdapter) => ConversationFilesAdapter;
    folderOverride?: (
      defaultFolder: (key: string) => Promise<string>,
    ) => (key: string) => Promise<string>;
    withCanvasFiles?: boolean;
  } = {},
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const { adapter, runs, folderFor } = makeRunner(conversationsDir, act, {
    sealCheckAct: options.sealCheckAct,
    onRunEntered: options.onRunEntered,
  });
  const effectiveFolder = options.folderOverride ? options.folderOverride(folderFor) : folderFor;
  adapter.folder = effectiveFolder;
  const enabled = options.conversationFiles !== false;
  const baseStore = createConversationFilesStore({
    folderOf: effectiveFolder,
    conversationsRoot: () => conversationsDir,
  });
  const store = options.storeOverride ? options.storeOverride(baseStore) : baseStore;
  const canvasFiles = options.withCanvasFiles
    ? createCanvasFiles(join(await createTempDataFolder(), "Canvases"))
    : undefined;
  const { core, dataDir, log } = await startAgentsCore(
    options.checkModel ?? checkingModel({}),
    {
      ownAi: adapter,
      ...(canvasFiles && { canvasFiles }),
      ...(enabled && { conversationFiles: true, conversationFilesStore: store }),
      ...(options.scanScript && {
        textRecognizer: createFakeTextRecognizer({ script: options.scanScript }),
        textRecognitionModelSource: NO_MODEL_FILES,
      }),
    },
    { modelSetUp: Boolean(options.checkModel) },
  );
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const client: OwnAiClient = options.client ?? "claude-code";
  const connected = await core.connectAgent({
    name: `Agent-${client}`,
    client,
    folderIds: options.shareAll === false ? [] : [ALL_SHARED_ID],
    propose: options.propose ?? true,
  });
  return { core, dataDir, conversationsDir, runs, events, pairing: connected.pairing, store, log };
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

describe("conversationFiles end-to-end (#4392)", () => {
  it("mirrors 10 scoped Transcripts, withholds 6 reading Tools (with clean schemas & refusals), writes plain Note, and Check afterwards finds sources (Rows 1, 11, 12, 15)", async () => {
    let listedToolNames: string[] = [];
    let listedToolsJson = "";
    let listedDescriptions = "";
    const refusals: Record<string, string> = {};
    let handOverRefusal = "";
    let convFolder = "";
    let readMindMarkdown = "";
    let createdNext: string | null = null;
    let turnNumber = 0;
    let targetMindId = "";
    let sealCheckError = "";

    const { core, events, pairing, log } = await setupCoreWithFiles(
      async (agent, request, folder) => {
        turnNumber += 1;
        convFolder = folder;
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        if (turnNumber === 2) {
          const read = structured<{ markdown: string; version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          readMindMarkdown = read.markdown;
          structured(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: read.version,
                changes: [
                  {
                    paragraph: "¶1",
                    text: "Interview 1 reported that port throughput reached 410 containers per day in Q1.",
                  },
                ],
              },
            }),
          );
          const created = structured<{ next: string | null }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title: "Checked Brief",
                markdown:
                  "Interview 1 reported that port throughput reached 410 containers per day.",
              },
            }),
          );
          createdNext = created.next;
          return { kind: "finished", reply: "Updated the selected paragraph." };
        }
        const listed = await agent.listTools();
        listedToolNames = listed.tools.map((t) => t.name);
        listedToolsJson = JSON.stringify(listed.tools);
        listedDescriptions = collectDescriptions(listed.tools).join("\n");

        for (const withheld of CONVERSATION_FILES_OMITTED_TOOLS) {
          refusals[withheld] = refusal(await agent.callTool({ name: withheld, arguments: {} }));
        }

        const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const matchedRels = [...indexText.matchAll(/^- (library\/[^\s|]+)/gm)].map(
          (m) => m[1] ?? "",
        );
        const fileRel = matchedRels[0] ?? "";
        const secondRel = matchedRels[1] ?? "";
        expect(fileRel).not.toBe("");
        expect(secondRel).not.toBe("");

        // Row 12: hand_over_file refuses any file in library/.
        handOverRefusal = refusal(
          await agent.callTool({
            name: "hand_over_file",
            arguments: { path: join(folder, fileRel) },
          }),
        );

        // Emit a real file-read step on the first mirrored Transcript (relative) and second (absolute, Item 4).
        request.progress?.({
          kind: "own",
          id: "r1",
          action: { kind: "read", value: fileRel, inFolder: true },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "r1",
          action: { kind: "read", value: fileRel, inFolder: true },
          state: "done",
        });
        request.progress?.({
          kind: "own",
          id: "r2",
          action: { kind: "read", value: join(folder, secondRel), inFolder: false },
          state: "done",
        });

        const proposed = structured<{ status: string; wrote?: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              changes: [
                {
                  paragraph: "¶0+",
                  text: "Interview 1 reported that port throughput reached 410 containers per day.",
                },
              ],
            },
          }),
        );
        expect(proposed.status, `proposed=${JSON.stringify(proposed)}`).toBe("applied");

        return {
          kind: "finished",
          reply: "Wrote the summary into this note. [:1.1ab] [cite:abcd1234]",
        };
      },
      {
        sealCheckAct: async (agent) => {
          try {
            const task = structured<{
              task: string;
              sentences: { n: number; text: string }[];
            }>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: targetMindId },
              }),
            );
            expect(task.sentences.length, `task=${JSON.stringify(task)}`).toBeGreaterThan(0);
            const found = structured<{ passages: { passageId: string }[] }>(
              await agent.callTool({
                name: "search",
                arguments: { query: "410 containers" },
              }),
            );
            const quote =
              "Interview 1 reported that port throughput reached 410 containers per day.";
            const { citations } = structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: {
                  citations: found.passages.map(({ passageId }) => ({ passageId, quote })),
                },
              }),
            );
            const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
            expect(cite).not.toBe("");
            structured(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: targetMindId,
                  task: task.task,
                  results: task.sentences.map((s) => ({
                    n: s.n,
                    verdict: "supported",
                    cites: [cite],
                  })),
                },
              }),
            );
            return { kind: "finished", reply: "Checked." };
          } catch (error) {
            sealCheckError = error instanceof Error ? error.message : String(error);
            throw error;
          }
        },
      },
    );

    try {
      const folder = await core.createLibraryGroup({ name: "Interviews", description: "" });
      const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
      const src = await createSourceFolder();
      for (let i = 1; i <= 10; i += 1) {
        const p = await writeSourceFile(
          src,
          `Interview-${String(i).padStart(2, "0")}.txt`,
          `[00:05] Speaker 1: Interview ${i} reported that port throughput reached ${400 + i * 10} containers per day.`,
        );
        await addDocToFolder(core, p, folder.id);
      }
      const otherPath = await writeSourceFile(src, "Outside.md", "Outside document text.");
      await addDocToFolder(core, otherPath, otherFolder.id);

      const mind = await core.createMind({ title: "Interview Summary", folderId: folder.id });
      targetMindId = mind.id;
      const client = await connectToMind(core, mind.id);
      setMindScope(client.doc, { folderIds: [folder.id], documentIds: [], tagIds: [] });
      await client.settled();

      const start = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Summarize the 10 interviews into this Note.",
      });
      const ended = await waitTurnEnded(core, start, events);
      expect(
        ended.state,
        `turn 1 problem: ${String(ended.problem)} logs=${JSON.stringify(log.lines)}`,
      ).toBe("landed");

      // 10 files + INDEX.txt in library/ (Outside.md excluded by Note Search scope).
      const indexText = await readFile(join(convFolder, CONVERSATION_INDEX_REL), "utf8");
      expect(indexText).toContain("Documents (10):");
      expect(indexText).not.toContain("Outside");
      const files = await readdir(join(convFolder, CONVERSATION_LIBRARY_DIR, "Interviews"));
      expect(files).toHaveLength(10);

      // None of the 6 withheld Tools is listed; no offered Tool description names them or handles.
      for (const withheld of CONVERSATION_FILES_OMITTED_TOOLS) {
        expect(listedToolNames).not.toContain(withheld);
        if (withheld !== "ask") {
          expect(listedDescriptions).not.toMatch(new RegExp(`\\b${withheld}\\b`));
        } else {
          expect(listedDescriptions).not.toMatch(/`ask`/);
        }
        expect(refusals[withheld]).toContain("library/");
        expect(refusals[withheld]).toContain("library/INDEX.txt");
      }
      expect(listedToolsJson).not.toContain("[:");
      expect(listedToolsJson).not.toContain("[cite:");
      expect(handOverRefusal).toContain("copy of a Document or note");

      // Plain reply carries no citations and no raw handle text.
      expect(ended.state).toBe("landed");
      expect(ended.citations).toEqual([]);
      expect(ended.reply).not.toContain("[:1.1ab]");
      expect(ended.reply).not.toContain("[cite:abcd1234]");

      // Steps show Document names (never paths), reading summary counts 2 of 10 (relative + absolute), Activity keeps both.
      const readSteps = ended.steps.filter((s) => s.kind === "call" && s.tool === "read_passages");
      expect(readSteps).toHaveLength(2);
      for (const step of readSteps) {
        expect(step.kind === "call" ? step.summary : "").toMatch(/^Interview-/);
        expect(step.kind === "call" ? step.summary : "").not.toContain("library/");
      }
      expect(ended.reading).toMatchObject({ kind: "scope", total: 10, read: 2, readThisTurn: 2 });

      const activity = await core.listAgentActivity(pairing.id);
      const readActivities = activity.filter((a) => a.tool === "read_passages");
      expect(readActivities.length).toBe(2);

      // Row 1b: Keep the plain Note write, then Check afterwards finds the source and marks it supported.
      await client.settled();
      resolveProposals(client.blocks, () => true, "accept");
      await client.settled();
      const checkedDone = new Promise<{ outcome: string; problem: unknown }>((resolve) => {
        core.on("agents.ownCheck", (end) => resolve(end));
      });
      const checkStart = await core.checkWithOwnAi(mind.id, pairing.id);
      expect(checkStart.kind).toBe("started");
      const checkEnd = await checkedDone;
      expect(
        checkEnd.outcome,
        `checkStart=${JSON.stringify(checkStart)} blocks=${JSON.stringify(readMind(client))} err=${sealCheckError}`,
      ).toBe("landed");
      await client.settled();
      const spans = claimSpans(readMind(client), null);
      const throughputSpan = spans.find((s) => s.sentence.text.includes("410 containers"));
      expect(throughputSpan?.check?.state).toBe("supported");

      // Row 15b: Selected words edit reads Note without `[cite:...]` handles and keeps checking-as-it-lands (`next`).
      await core.updateSettings({ user: { checkAssistantWrites: true } });
      const firstBlockId = String(readMind(client).child(0).attrs.id ?? "");
      expect(firstBlockId).not.toBe("");
      const editStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Add Q1 to the selected sentence.",
        quote: "Interview 1 reported that port throughput reached 410 containers per day.",
        selection: [{ blockId: firstBlockId, before: "", after: "" }],
      });
      const editEnd = await waitTurnEnded(core, editStart, events);
      expect(editEnd.state).toBe("landed");
      expect(readMindMarkdown).not.toContain("[cite:");
      expect(createdNext).toContain("check_mind_yourself");
    } finally {
      await core.close();
    }
  });

  it("handles PDF, Word, workbook, deck, duplicates, unsafe/reserved/Chinese names, unready & changed/deleted/walled docs, and immediate removal (Rows 3, 4, 5, 6, 7, 8, 9, 10)", async () => {
    let lastFolder = "";
    const { core, dataDir, events, pairing, log } = await setupCoreWithFiles(
      async (_agent, _request, folder) => {
        lastFolder = folder;
        return { kind: "finished", reply: "Done." };
      },
    );

    try {
      const sharedFolder = await core.createLibraryGroup({ name: "Shared", description: "" });
      const extraFolder = await core.createLibraryGroup({ name: "Extra", description: "" });
      const emptyFolder = await core.createLibraryGroup({ name: "Empty", description: "" });
      const walledFolder = await core.createLibraryGroup({ name: "Walled", description: "" });
      await core.updateLibraryGroup(walledFolder.id, {
        name: "Walled",
        description: "",
        keepInside: true,
      });
      const src = await createSourceFolder();

      const docxPath = join(src, "Spec.docx");
      await writeFile(docxPath, docxOf([{ text: "Word specification paragraph alpha." }]));
      const xlsxPath = join(src, "Budget.xlsx");
      await writeFile(
        xlsxPath,
        xlsxOf([
          {
            name: "Summary",
            rows: [
              ["Item", "Amount"],
              ["Dock", 420],
            ],
          },
        ]),
      );
      const pptxPath = join(src, "Deck.pptx");
      await writeFile(
        pptxPath,
        plainDeck([{ title: "Quarterly slide headline.", lines: ["Revenue rose 12%."] }]),
      );
      const dup1 = await writeSourceFile(src, "Report.md", "First report body.");
      const dup2Dir = await createSourceFolder();
      const dup2 = await writeSourceFile(dup2Dir, "Report.md", "Second report body.");
      const trickyPath = await writeSourceFile(src, "CON.md", "Reserved name content.");
      const zhPath = await writeSourceFile(src, "2026财务报告.md", "中文财务内容。");
      const walledPath = await writeSourceFile(src, "Secret.md", "Behind wall secret.");

      const docWord = await addDocToFolder(core, docxPath, sharedFolder.id);
      const docXlsx = await addDocToFolder(core, xlsxPath, sharedFolder.id);
      const docPptx = await addDocToFolder(core, pptxPath, sharedFolder.id);
      const docDup1 = await addDocToFolder(core, dup1, sharedFolder.id);
      await addDocToFolder(core, dup2, sharedFolder.id);
      await addDocToFolder(core, trickyPath, sharedFolder.id);
      const docZh = await addDocToFolder(core, zhPath, sharedFolder.id);
      await addDocToFolder(
        core,
        await writeSourceFile(src, "Extra-Doc.md", "Extra folder document."),
        extraFolder.id,
      );
      await addDocToFolder(core, walledPath, walledFolder.id);

      // Insert one "queued" Document directly so Row 10 ("still being read in") is deterministic.
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const queuedId = randomUUID();
      const nowIso = new Date().toISOString();
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, status, content_hash, created_at, updated_at)
         VALUES (?, 'Still Scanning', ?, 'pdf', 1000, 'queued', '', ?, ?)`,
        [queuedId, join(src, "still.pdf"), nowIso, nowIso],
      );
      db.run(
        `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at)
         VALUES (?, ?, ?, 'user', 'confirmed', '', 'req-queued', ?, ?)`,
        [randomUUID(), queuedId, sharedFolder.id, nowIso, nowIso],
      );
      db.close();

      // Also add another Note in reach with real text so Item 8 verifies its `.txt` byte size.
      const otherNote = await core.createMind({ title: "Prior Notes", folderId: sharedFolder.id });
      const otherNoteClient = await connectToMind(core, otherNote.id);
      appendParagraph(otherNoteClient, "Prior meeting decision: dock repair starts June 1.");
      await otherNoteClient.settled();
      expect(otherNote.id).toBeTruthy();

      const mind = await core.createMind({ title: "Main Note", folderId: sharedFolder.id });
      const mindClient = await connectToMind(core, mind.id);
      // Explicitly save "All Documents" scope so this test exercises both Shared and Extra folders.
      setMindScope(mindClient.doc, { folderIds: [], documentIds: [], tagIds: [] });
      await mindClient.settled();
      mindClient.doc.destroy();
      const s1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Check the library.",
      });
      const e1 = await waitTurnEnded(core, s1, events);
      expect(
        e1.state,
        `turn 1 problem: ${String(e1.problem)} logs=${JSON.stringify(log.lines)}`,
      ).toBe("landed");

      const index1 = await readFile(join(lastFolder, CONVERSATION_INDEX_REL), "utf8");
      expect(index1).toContain("Spec");
      expect(index1).toContain("Budget");
      expect(index1).toContain("Deck");
      expect(index1).toContain("Report.txt");
      expect(index1).toContain("Report (2).txt");
      expect(index1).toContain("_CON.txt");
      expect(index1).toContain("2026财务报告.txt");
      expect(index1).toContain("Prior Notes.txt");
      expect(index1).toContain("Still Scanning");
      expect(index1).toContain("not ready yet");
      // Walled document must not be mirrored.
      expect(index1).not.toContain("Secret");

      const wordFilePath = join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Spec.txt");
      const wordText = await readFile(wordFilePath, "utf8");
      expect(wordText).toContain("Word specification paragraph alpha.");
      // Item 8: INDEX.txt shows exact `.txt` file size (not original binary `.docx` size) and Note text size (not 0 B).
      const wordTxtBytes = statSync(wordFilePath).size;
      expect(wordTxtBytes).toBeLessThan(docWord.size);
      expect(index1).toContain(
        `Shared/Spec.txt | Spec | docx | Folder: Shared | ${formatByteSize(wordTxtBytes)}`,
      );
      const noteTxtPath = join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Prior Notes.txt");
      const noteTxtBytes = statSync(noteTxtPath).size;
      expect(noteTxtBytes).toBeGreaterThan(0);
      expect(index1).toContain(
        `Shared/Prior Notes.txt | Prior Notes | note | mindId: ${otherNote.id} | Folder: Shared | ${formatByteSize(noteTxtBytes)}`,
      );
      expect(index1).not.toContain(
        `Prior Notes.txt | Prior Notes | note | mindId: ${otherNote.id} | Folder: Shared | 0 B`,
      );
      const xlsxText = await readFile(
        join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Budget.txt"),
        "utf8",
      );
      expect(xlsxText).toContain("[Sheet: Summary");
      expect(xlsxText).toContain("Dock");
      const pptxText = await readFile(
        join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Deck.txt"),
        "utf8",
      );
      expect(pptxText).toContain("[Slide 1");
      expect(pptxText).toContain("Quarterly slide headline.");

      // Row 4: tampered copy on disk is rewritten, updated Document text refreshes, and deleted docs are removed.
      const dup1File = join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Report.txt");
      const origDup1 = await readFile(dup1File, "utf8");
      await writeFile(dup1File, "EDITED COPY", "utf8");
      await writeFile(zhPath, "2026年更新后的中文财务内容。", "utf8");
      await core.reconcileDocuments();
      await waitForDocuments(core, (live) => {
        const now = live.find((each) => each.id === docZh.id);
        expect(now?.status).toBe("ready");
        expect(now?.contentHash).not.toBe(docZh.contentHash);
      });
      await core.deleteDocument(docPptx.id);
      await core.deleteDocument(docWord.id);
      await core.deleteDocument(docXlsx.id);
      expect(docDup1.id).toBeTruthy();

      const s2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Second turn.",
      });
      await waitTurnEnded(core, s2, events);
      expect(await readFile(dup1File, "utf8")).toBe(origDup1);
      expect(
        await readFile(
          join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "2026财务报告.txt"),
          "utf8",
        ),
      ).toContain("2026年更新后的中文财务内容。");
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Deck.txt"))).toBe(
        false,
      );

      // Row 5b: removing a Folder from pairing removes its files before the next request.
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR, "Extra", "Extra-Doc.txt"))).toBe(
        true,
      );
      await core.updateAgent(pairing.id, { folderIds: [sharedFolder.id, emptyFolder.id] });
      const sUnshared = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "After unsharing Extra.",
      });
      await waitTurnEnded(core, sUnshared, events);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR, "Extra"))).toBe(false);

      // Row 9: empty shared Folder yields 0 mirrored Documents in INDEX.txt.
      await core.updateAgent(pairing.id, { folderIds: [emptyFolder.id] });
      const emptyMind = await core.createMind({ title: "Empty Note", folderId: emptyFolder.id });
      const sEmpty = await core.askInNote({
        mindId: emptyMind.id,
        pairingId: pairing.id,
        words: "Check empty library.",
      });
      await waitTurnEnded(core, sEmpty, events);
      const emptyIndex = await readFile(join(lastFolder, CONVERSATION_INDEX_REL), "utf8");
      expect(emptyIndex).toContain("No Documents or other Notes are currently in reach.");
      expect(emptyIndex).toContain("Not shared:");
      await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
      const sRestore = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Restored sharing.",
      });
      await waitTurnEnded(core, sRestore, events);

      // Row 6a: Local mode on removes files at once.
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(true);
      await core.setLocalOnly(true);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      await core.setLocalOnly(false);

      // Re-populate on next turn, then Row 6b: consent taken back removes files at once.
      const s3 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Third turn.",
      });
      await waitTurnEnded(core, s3, events);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(true);
      const revokedAt = await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
      await vi.waitFor(() => {
        expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      });

      // Re-consent & re-populate, then Row 6c: conversation deleted removes files at once.
      if (revokedAt) await core.restoreConsent("hosted-agents", `agent:${pairing.id}`, revokedAt);
      const s4 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Fourth turn.",
      });
      await waitTurnEnded(core, s4, events);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(true);
      if (s4.kind === "started") {
        await core.deleteNoteConversation(s4.conversationId);
        expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      }

      // Start fresh conversation, then Row 6d: program disconnected removes files at once.
      const s5 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Fifth turn.",
      });
      await waitTurnEnded(core, s5, events);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(true);
      await core.disconnectAgent(pairing.id);
      expect(existsSync(join(lastFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
    } finally {
      await core.close();
    }
  });

  it("supports whole-Note Check in conversation with { file, quote } and no search instruction, keeps sealed Check & desktop chat app unchanged, and reports unknown reading for non-file-event clients (Rows 13, 14, 16, Sec 6)", async () => {
    let checkHow = "";
    let checkReportMarked = 0;
    const checkReportUnconfirmed: number[] = [];
    let scannedMirrorText = "";

    const { core, events, pairing } = await setupCoreWithFiles(
      async (agent, request, folder) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const task = structured<{
          task: string;
          how: string;
          sentences: { n: number; text: string }[];
        }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
        checkHow = task.how;

        const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const docRel = indexText.match(/^- (library\/[^\s|]+Harbour[^\s|]*)/m)?.[1] ?? "";
        const scanRel = indexText.match(/^- (library\/[^\s|]+Scanned-Bill[^\s|]*)/m)?.[1] ?? "";
        scannedMirrorText = await readFile(join(folder, scanRel), "utf8");
        const sentBadOnce = new Set<number>();
        const citeFor = (sentence: { n: number; text: string }) => {
          if (sentence.text.includes("£2.4")) {
            return {
              n: sentence.n,
              verdict: "supported",
              // Item 4: absolute path under the conversation folder works in report_check quotes.
              cites: [{ file: join(folder, docRel), quote: "Berth 4 cost £2.4 million." }],
            };
          }
          if (sentence.text.includes("12 May")) {
            return {
              n: sentence.n,
              verdict: "supported",
              cites: [`[cite:${docRel}: Completion was on 12 May.]`],
            };
          }
          if (sentence.text.includes("£99")) {
            if (!sentBadOnce.has(sentence.n)) {
              sentBadOnce.add(sentence.n);
              return {
                n: sentence.n,
                verdict: "supported",
                cites: [{ file: docRel, quote: "Totally nonexistent quote." }],
              };
            }
            return { n: sentence.n, verdict: "not found" };
          }
          return {
            n: sentence.n,
            verdict: "supported",
            cites: [{ file: scanRel, quote: "The crane overhaul cost £7.8 million." }],
          };
        };
        let activeTask = task.task;
        let activeSentences = task.sentences;
        let rounds = 0;
        while (activeSentences.length > 0 && activeTask !== "" && rounds < 5) {
          rounds += 1;
          const reported = structured<{
            marked: number;
            unconfirmed: number[];
            task?: string;
            sentences?: { n: number; text: string }[];
          }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: activeTask,
                results: activeSentences.map(citeFor),
              },
            }),
          );
          checkReportMarked += reported.marked;
          checkReportUnconfirmed.push(...reported.unconfirmed);
          activeTask = reported.task ?? "";
          activeSentences = reported.sentences ?? [];
        }
        return { kind: "finished", reply: "Checked the note." };
      },
      {
        client: "opencode",
        checkModel: checkingModel({}),
        scanScript: {
          pages: {
            1: {
              lines: ["The crane overhaul cost £7.8 million."],
              unsure: ["£7.8"],
            },
          },
        },
      },
    );

    try {
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const src = await createSourceFolder();
      const docPath = await writeSourceFile(
        src,
        "Harbour-Bill.md",
        "Berth 4 cost £2.4 million. Completion was on 12 May.",
      );
      await addDocToFolder(core, docPath, folder.id);
      const scanPath = await writeSourceFile(
        src,
        "Scanned-Bill.pdf",
        buildPdf([{ scan: readFileSync(join(SCANS, "en-noisy.jpg")) }]),
      );
      await addDocToFolder(core, scanPath, folder.id);

      const mind = await core.createMind({ title: "Bill Check", folderId: folder.id });

      // Connect a standing desktop chat app pairing and verify it keeps every reading Tool!
      const desktop = await core.connectAgent({
        name: "Claude Desktop",
        client: "claude-desktop",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const desktopAgent = (await connectLegacyAgent(desktop.launch)) as unknown as Agent;
      try {
        const desktopTools = (await desktopAgent.listTools()).tools.map((t) => t.name);
        for (const tool of CONVERSATION_FILES_OMITTED_TOOLS) {
          expect(desktopTools, `desktop chat app must keep ${tool}`).toContain(tool);
        }
        // Populate our Note cleanly with four sentences using the desktop pairing's propose_changes.
        structured(
          await desktopAgent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              changes: [
                {
                  paragraph: "¶0+",
                  text: "Berth 4 cost £2.4 million.\n\nCompletion was on 12 May.\n\nBerth 9 cost £99 million.\n\nThe crane overhaul cost £7.8 million.",
                },
              ],
            },
          }),
        );
      } finally {
        await desktopAgent.close?.();
      }

      const start = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Check this Note against the Documents.",
        purpose: { kind: "check" },
      });
      await waitTurnEnded(core, start, events);

      // Check instructions must not name `search`; scanned PDF mirrored `[Page 1]`; unsure word preserved.
      expect(checkHow).not.toMatch(/\bsearch\b/);
      expect(checkHow).toContain("library/");
      expect(scannedMirrorText).toContain("[Page 1]");
      expect(scannedMirrorText).toContain("£7.8 million");
      expect(checkReportMarked).toBeGreaterThanOrEqual(4);
      expect(checkReportUnconfirmed).toEqual([3]);
      const checkClient = await connectToMind(core, mind.id);
      await checkClient.settled();
      const checkSpans = claimSpans(readMind(checkClient), null);
      checkClient.doc.destroy();
      const craneSpan = checkSpans.find((s) => s.sentence.text.includes("£7.8"));
      expect(craneSpan?.check?.state).toBe("not-checked");
      expect(craneSpan?.check?.reason).toBe("unsure-word");
      expect(craneSpan?.check?.detail).toBe("£7.8");
    } finally {
      await core.close();
    }

    // Row 14: sealed background Check (Check button on claude-code) keeps its own Tool list unchanged!
    let sealedCheckTools: string[] = [];
    const sealed = await setupCoreWithFiles(async () => ({ kind: "finished", reply: "ok" }), {
      client: "claude-code",
      sealCheckAct: async (agent) => {
        sealedCheckTools = (await agent.listTools()).tools.map((t) => t.name);
        return { kind: "finished", reply: "done" };
      },
    });
    try {
      const f = await sealed.core.createLibraryGroup({ name: "Sealed", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        sealed.core,
        await writeSourceFile(src, "Fact.md", "Harbour depth is 14 metres."),
        f.id,
      );
      const mind = await sealed.core.createMind({ title: "Sealed Check Note", folderId: f.id });
      const desktop = await sealed.core.connectAgent({
        name: "Seed",
        client: "claude-desktop",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const seedAgent = (await connectLegacyAgent(desktop.launch)) as unknown as Agent;
      try {
        structured(
          await seedAgent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              changes: [{ paragraph: "¶0+", text: "Harbour depth is 14 metres." }],
            },
          }),
        );
      } finally {
        await seedAgent.close?.();
      }
      const checkDone = new Promise<void>((resolve) => {
        sealed.core.on("agents.ownCheck", () => resolve());
      });
      await sealed.core.checkWithOwnAi(mind.id, sealed.pairing.id);
      await checkDone;
      expect(sealedCheckTools).toContain("search");
      expect(sealedCheckTools).toContain("read_passages");
      expect(sealedCheckTools).toContain("check_mind_yourself");
      expect(sealedCheckTools).toContain("report_check");
    } finally {
      await sealed.core.close();
    }

    // Non-file-event client (codex) reports `kind: "unknown"` on command/write turns and `null` on greetings.
    const codex = await setupCoreWithFiles(
      async (_agent, request) => {
        if (request.prompt.includes("shell")) {
          request.progress?.({
            kind: "own",
            id: "cmd-1",
            action: { kind: "command", value: "cat library/INDEX.txt", inFolder: true },
            state: "done",
          });
        }
        return { kind: "finished", reply: "Hello there." };
      },
      { client: "codex" },
    );
    try {
      const f = await codex.core.createLibraryGroup({ name: "Docs", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        codex.core,
        await writeSourceFile(src, "Note.md", "Revenue was $10M."),
        f.id,
      );
      const mind = await codex.core.createMind({ title: "Codex Note", folderId: f.id });

      const greet = await codex.core.askInNote({
        mindId: mind.id,
        pairingId: codex.pairing.id,
        words: "Hi",
      });
      const greetEnd = await waitTurnEnded(codex.core, greet, codex.events);
      expect(greetEnd.reading).toBeNull();

      const cmd = await codex.core.askInNote({
        mindId: mind.id,
        pairingId: codex.pairing.id,
        words: "Run shell to inspect library.",
      });
      const cmdEnd = await waitTurnEnded(codex.core, cmd, codex.events);
      expect(cmdEnd.reading?.kind).toBe("unknown");
    } finally {
      await codex.core.close();
    }

    // Switch off (default) keeps all 6 reading Tools, creates no library/, and allows hand_over_file from library/ (Item 1).
    let offTools: string[] = [];
    let offFolder = "";
    let offHandedFileId = "";
    const off = await setupCoreWithFiles(
      async (agent, _request, folder) => {
        offFolder = folder;
        offTools = (await agent.listTools()).tools.map((t) => t.name);
        const reportPath = join(folder, "library", "report.docx");
        await mkdir(join(folder, "library"), { recursive: true });
        await writeFile(reportPath, docxOf([{ text: "Handed report from library subfolder." }]));
        const handed = structured<{ fileId: string }>(
          await agent.callTool({ name: "hand_over_file", arguments: { path: reportPath } }),
        );
        offHandedFileId = handed.fileId;
        return { kind: "finished", reply: "Default path works." };
      },
      { conversationFiles: false, checkModel: checkingModel({}), withCanvasFiles: true },
    );
    try {
      const folder = await off.core.createLibraryGroup({ name: "Default", description: "" });
      const mind = await off.core.createMind({ title: "Default Note", folderId: folder.id });
      const s = await off.core.askInNote({
        mindId: mind.id,
        pairingId: off.pairing.id,
        words: "Hello",
      });
      await waitTurnEnded(off.core, s, off.events);
      for (const tool of CONVERSATION_FILES_OMITTED_TOOLS) {
        expect(offTools).toContain(tool);
      }
      expect(offHandedFileId).not.toBe("");
      expect(existsSync(join(offFolder, CONVERSATION_INDEX_REL))).toBe(false);
    } finally {
      await off.core.close();
    }
  });

  it("handles pre-existing library/ fallback, sync errors at both call sites, and non-blocking revokeConsent with switch on (Items 5, 6, 7)", async () => {
    // Item 5: pre-existing library/ without our manifest is preserved and mirrored files move to incarnamind-library/.
    let fallbackInstructions = "";
    let fallbackPrompt = "";
    let fallbackFolder = "";
    let fallbackHandOverRefusal = "";
    let userLibraryHandedId = "";
    const pre = await setupCoreWithFiles(
      async (agent, request, folder) => {
        fallbackInstructions = request.instructions;
        fallbackPrompt = request.prompt;
        fallbackFolder = folder;
        const idx = await readFile(
          join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR, "INDEX.txt"),
          "utf8",
        );
        const rel = idx.match(
          new RegExp(`^- (${CONVERSATION_LIBRARY_FALLBACK_DIR}/[^\\s|]+)`, "m"),
        )?.[1];
        expect(rel).toBeTruthy();
        fallbackHandOverRefusal = refusal(
          await agent.callTool({
            name: "hand_over_file",
            arguments: { path: join(folder, rel ?? "") },
          }),
        );
        const userReport = join(folder, "library", "user-report.docx");
        await writeFile(userReport, docxOf([{ text: "User report in pre-existing library." }]));
        const handed = structured<{ fileId: string }>(
          await agent.callTool({ name: "hand_over_file", arguments: { path: userReport } }),
        );
        userLibraryHandedId = handed.fileId;
        return { kind: "finished", reply: "Used fallback folder." };
      },
      {
        withCanvasFiles: true,
        folderOverride: (base) => async (key) => {
          const dir = await base(key);
          const preDir = join(dir, CONVERSATION_LIBRARY_DIR);
          if (!existsSync(join(preDir, "keep.txt"))) {
            await mkdir(preDir, { recursive: true });
            await writeFile(join(preDir, "keep.txt"), "PRE_EXISTING_USER_DATA", "utf8");
          }
          return dir;
        },
      },
    );
    try {
      const f = await pre.core.createLibraryGroup({ name: "Fallback", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(pre.core, await writeSourceFile(src, "Memo.md", "Memo text."), f.id);
      const mind = await pre.core.createMind({ title: "Preexisting Library", folderId: f.id });
      const s = await pre.core.askInNote({
        mindId: mind.id,
        pairingId: pre.pairing.id,
        words: "Check memo.",
      });
      const e = await waitTurnEnded(pre.core, s, pre.events);
      expect(e.state).toBe("landed");
      expect(fallbackInstructions).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
      expect(fallbackPrompt).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/INDEX.txt`);
      expect(fallbackHandOverRefusal).toContain("copy of a Document or note");
      expect(userLibraryHandedId).not.toBe("");
      await pre.core.setLocalOnly(true);
      expect(existsSync(join(fallbackFolder, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);
      expect(await readFile(join(fallbackFolder, "library", "keep.txt"), "utf8")).toBe(
        "PRE_EXISTING_USER_DATA",
      );
    } finally {
      await pre.core.close();
    }

    // Item 6: preparation failure at turn start and queued sentMeanwhile degrades cleanly with instructions + problem.
    const makeGate = () => {
      let open: () => void = () => undefined;
      const shut = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { open, shut };
    };
    let failInstructions = "";
    let failPrompt = "";
    let queuedPrompt = "";
    const firstTurnGate = makeGate();
    const enteredFirstTurn = makeGate();
    let syncCalls = 0;
    const failEnv = await setupCoreWithFiles(
      async (_agent, request) => {
        failInstructions = request.instructions;
        failPrompt = request.prompt;
        enteredFirstTurn.open();
        let deliveredSecond = false;
        request.own?.meanwhile?.((id, delivered) => {
          queuedPrompt = typeof delivered === "string" ? delivered : delivered();
          deliveredSecond = true;
          request.progress?.({ kind: "taken", id });
          firstTurnGate.open();
        });
        await firstTurnGate.shut;
        return {
          kind: "finished",
          reply: deliveredSecond
            ? "Could not access files for queued turn."
            : "Could not access files.",
        };
      },
      {
        storeOverride: (base) => ({
          ...base,
          async sync(key, items, index, dir) {
            syncCalls += 1;
            if (syncCalls <= 2) throw new RangeError("ENOSPC");
            return base.sync(key, items, index, dir);
          },
        }),
      },
    );
    try {
      const f = await failEnv.core.createLibraryGroup({ name: "Fail", description: "" });
      const mind = await failEnv.core.createMind({ title: "Fail Note", folderId: f.id });
      const s1 = await failEnv.core.askInNote({
        mindId: mind.id,
        pairingId: failEnv.pairing.id,
        words: "First failing prep.",
      });
      await enteredFirstTurn.shut;
      const convId = s1.kind === "started" ? s1.conversationId : "";
      const s2 = await failEnv.core.askInNote({
        mindId: mind.id,
        pairingId: failEnv.pairing.id,
        conversationId: convId,
        words: "Queued failing prep.",
      });
      const s2TurnId = s2.kind === "started" || s2.kind === "sent" ? s2.turnId : "";
      expect(s2TurnId).not.toBe("");
      await failEnv.core.sendNowInNote(convId, s2TurnId);
      const [e1, e2] = await Promise.all([
        waitTurnEnded(failEnv.core, s1, failEnv.events),
        waitTurnEnded(failEnv.core, s2, failEnv.events),
      ]);
      expect(e1.state).toBe("landed");
      expect(e1.problem).toBe("files-unavailable");
      expect(e2.state).toBe("landed");
      expect(e2.problem).toBe("files-unavailable");
      expect(failInstructions).toContain("could not lay out the User's Documents");
      expect(failPrompt).toContain("could not lay out the User's Documents");
      expect(queuedPrompt).toContain("could not lay out the User's Documents");
      expect(queuedPrompt).toContain("Queued failing prep.");
      expect(
        failEnv.log.lines.some((l) => l.includes("filesPrepareFailed") && l.includes("RangeError")),
      ).toBe(true);
      expect(
        failEnv.log.lines.some((l) => l.includes("sentPrepareFailed") && l.includes("RangeError")),
      ).toBe(true);
    } finally {
      firstTurnGate.open();
      await failEnv.core.close();
    }

    // Item 7: revokeConsent with switch ON does not deadlock on a blocked folder lookup or in-flight sync.
    const folderGate = makeGate();
    const atFolder = makeGate();
    let folderReturned = false;
    const blocked = await setupCoreWithFiles(
      async () => ({ kind: "finished", reply: "never runs" }),
      {
        folderOverride: (base) => async (key) => {
          atFolder.open();
          await folderGate.shut;
          folderReturned = true;
          return base(key);
        },
      },
    );
    try {
      const f = await blocked.core.createLibraryGroup({ name: "Revoke", description: "" });
      const mind = await blocked.core.createMind({ title: "Revoke Note", folderId: f.id });
      const start = await blocked.core.askInNote({
        mindId: mind.id,
        pairingId: blocked.pairing.id,
        words: "Blocked at folder lookup.",
      });
      await atFolder.shut;
      await blocked.core.revokeConsent("hosted-agents", `agent:${blocked.pairing.id}`);
      expect(folderReturned).toBe(false);
      folderGate.open();
      const ended = await waitTurnEnded(blocked.core, start, blocked.events);
      expect(ended).toMatchObject({ state: "failed", problem: "taken-back" });
      expect(blocked.runs).toHaveLength(0);
    } finally {
      folderGate.open();
      await blocked.core.close();
    }

    // Item 7b: revokeConsent during an in-flight sync returns immediately and the aborted sync cleans up its files.
    const syncGate = makeGate();
    const atSync = makeGate();
    let syncReturned = false;
    let inFlightFolder = "";
    const inFlight = await setupCoreWithFiles(
      async () => ({ kind: "finished", reply: "never runs" }),
      {
        storeOverride: (base) => ({
          ...base,
          async sync(key, items, index, dir) {
            const target = await base.resolveTarget?.(key);
            inFlightFolder = target?.conversationDir ?? "";
            const run = base.sync(key, items, index, dir);
            atSync.open();
            await syncGate.shut;
            syncReturned = true;
            return run;
          },
        }),
      },
    );
    try {
      const f = await inFlight.core.createLibraryGroup({ name: "InFlight", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(inFlight.core, await writeSourceFile(src, "A.md", "Alpha."), f.id);
      const mind = await inFlight.core.createMind({ title: "InFlight Note", folderId: f.id });
      const start = await inFlight.core.askInNote({
        mindId: mind.id,
        pairingId: inFlight.pairing.id,
        words: "Sync in flight.",
      });
      await atSync.shut;
      await inFlight.core.revokeConsent("hosted-agents", `agent:${inFlight.pairing.id}`);
      expect(syncReturned).toBe(false);
      syncGate.open();
      const ended = await waitTurnEnded(inFlight.core, start, inFlight.events);
      expect(ended).toMatchObject({ state: "failed", problem: "taken-back" });
      expect(inFlight.runs).toHaveLength(0);
      await vi.waitFor(() => {
        expect(existsSync(join(inFlightFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      });
    } finally {
      syncGate.open();
      await inFlight.core.close();
    }
  });

  it("prepares 2,000 Documents in core and reuses unchanged mirrored files on later requests (Row 2)", async () => {
    let convFolder = "";
    let prepareStartMs = 0;
    const prepMs: number[] = [];
    const turnMs: number[] = [];
    let turnNum = 0;
    let readsInTurn = 0;

    const { core, dataDir, events, pairing } = await setupCoreWithFiles(
      async (_agent, _request, folder) => {
        turnMs[turnNum - 1] = performance.now() - prepareStartMs;
        convFolder = folder;
        return { kind: "finished", reply: "Ready." };
      },
      {
        onRunEntered: () => {
          prepMs[turnNum - 1] = performance.now() - prepareStartMs;
        },
        storeOverride: (base) => ({
          ...base,
          sync(key, items, renderIndex, dir, nowMs) {
            readsInTurn = 0;
            const counted = items.map((item) => ({
              ...item,
              readContent: () => {
                readsInTurn += 1;
                return item.readContent();
              },
            }));
            return base.sync(key, counted, renderIndex, dir, nowMs);
          },
        }),
      },
    );

    const snapshotDir = async (dir: string, names: readonly string[]) => {
      const snap = new Map<string, string>();
      for (const name of names) {
        const st = await lstat(join(dir, name), { bigint: true });
        snap.set(name, `${st.ino}:${st.mtimeNs}:${st.size}`);
      }
      return snap;
    };

    try {
      const folder = await core.createLibraryGroup({ name: "Corpus", description: "" });
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const nowIso = new Date().toISOString();
      let firstDocId = "";
      db.transaction(() => {
        for (let i = 1; i <= 2000; i += 1) {
          const docId = randomUUID();
          if (i === 1) firstDocId = docId;
          const hash = `h${i}`;
          const name = `Doc-${String(i).padStart(4, "0")}`;
          db.run(
            `INSERT INTO documents (id, name, path, kind, size, status, file_status, source_kind, content_hash, created_at, updated_at)
             VALUES (?, ?, ?, 'markdown', 64, 'ready', 'unavailable', 'file', ?, ?, ?)`,
            [docId, name, `/virtual/${name}.md`, hash, nowIso, nowIso],
          );
          db.run(
            `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at)
             VALUES (?, ?, ?, 'user', 'confirmed', ?, 'req-2k', ?, ?)`,
            [randomUUID(), docId, folder.id, hash, nowIso, nowIso],
          );
          db.run(
            `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
             VALUES (?, ?, ?, 1, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
            [
              randomUUID(),
              docId,
              hash,
              `Document ${i} says metric is ${i}.`,
              nowIso,
              nowIso,
              nowIso,
            ],
          );
        }
      });
      db.close();

      const mind = await core.createMind({ title: "Large Library Note", folderId: folder.id });

      turnNum = 1;
      prepareStartMs = performance.now();
      const s1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "First pass.",
      });
      const e1 = await waitTurnEnded(core, s1, events);
      expect(e1.state, `2k turn 1 problem: ${String(e1.problem)}`).toBe("landed");
      expect(s1.kind).toBe("started");
      if (s1.kind !== "started") throw new Error("Expected started turn 1");
      const convId = s1.conversationId;
      expect(readsInTurn).toBe(2000);

      const indexPath = join(convFolder, CONVERSATION_INDEX_REL);
      const manifestPath = join(convFolder, MANIFEST_FILE);
      const corpusDir = join(convFolder, CONVERSATION_LIBRARY_DIR, "Corpus");
      const indexText = await readFile(indexPath, "utf8");
      expect(indexText).toContain("Documents (2000), listed in each Folder's own INDEX.txt:");
      expect(indexText).toContain("- library/Corpus/INDEX.txt | Folder: Corpus | 2000 Documents");
      const corpusIndex = await readFile(join(corpusDir, "INDEX.txt"), "utf8");
      expect(corpusIndex).toContain("Documents (2000):");
      const mirrored = (await readdir(corpusDir)).filter((name) => name !== "INDEX.txt").sort();
      expect(mirrored).toHaveLength(2000);

      const snapBeforeUnchanged = await snapshotDir(corpusDir, mirrored);
      const indexStatBefore = await lstat(indexPath, { bigint: true });
      const manifestStatBefore = await lstat(manifestPath, { bigint: true });

      // Turn 2 (nothing changed): zero Document reads and zero files written.
      turnNum = 2;
      prepareStartMs = performance.now();
      const s2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: "Second pass unchanged.",
      });
      const e2 = await waitTurnEnded(core, s2, events);
      expect(e2.state, `2k turn 2 problem: ${String(e2.problem)}`).toBe("landed");
      expect(readsInTurn).toBe(0);

      const snapAfterUnchanged = await snapshotDir(corpusDir, mirrored);
      const unchangedDiffs = mirrored.filter(
        (name) => snapAfterUnchanged.get(name) !== snapBeforeUnchanged.get(name),
      );
      expect(unchangedDiffs).toEqual([]);
      const indexStatAfterUnchanged = await lstat(indexPath, { bigint: true });
      const manifestStatAfterUnchanged = await lstat(manifestPath, { bigint: true });
      expect(`${indexStatAfterUnchanged.ino}:${indexStatAfterUnchanged.mtimeNs}`).toBe(
        `${indexStatBefore.ino}:${indexStatBefore.mtimeNs}`,
      );
      expect(`${manifestStatAfterUnchanged.ino}:${manifestStatAfterUnchanged.mtimeNs}`).toBe(
        `${manifestStatBefore.ino}:${manifestStatBefore.mtimeNs}`,
      );

      // Turn 3 (1 Document changed): exactly one Document read and one mirrored file rewritten.
      const dbMut = openDatabase(join(dataDir, DATABASE_FILE));
      const nextIso = new Date(Date.now() + 1000).toISOString();
      dbMut.transaction(() => {
        dbMut.run("UPDATE documents SET content_hash = ?, updated_at = ? WHERE id = ?", [
          "h1-v2",
          nextIso,
          firstDocId,
        ]);
        dbMut.run("UPDATE document_pages SET content_hash = ?, text = ? WHERE document_id = ?", [
          "h1-v2",
          "Document 1 says metric is 1 (revised addendum).",
          firstDocId,
        ]);
      });
      dbMut.close();

      turnNum = 3;
      prepareStartMs = performance.now();
      const s3 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: "Third pass one changed.",
      });
      const e3 = await waitTurnEnded(core, s3, events);
      expect(e3.state, `2k turn 3 problem: ${String(e3.problem)}`).toBe("landed");
      expect(readsInTurn).toBe(1);

      const snapAfterOneChanged = await snapshotDir(corpusDir, mirrored);
      const oneChangedDiffs = mirrored.filter(
        (name) => snapAfterOneChanged.get(name) !== snapBeforeUnchanged.get(name),
      );
      expect(oneChangedDiffs).toEqual(["Doc-0001.txt"]);
      expect(await readFile(join(corpusDir, "Doc-0001.txt"), "utf8")).toContain("revised addendum");

      console.log(
        `[bench:core-2000] firstPrepMs=${(prepMs[0] ?? 0).toFixed(1)} unchangedPrepMs=${(prepMs[1] ?? 0).toFixed(1)} oneChangedPrepMs=${(prepMs[2] ?? 0).toFixed(1)} firstTurnMs=${(turnMs[0] ?? 0).toFixed(1)} unchangedTurnMs=${(turnMs[1] ?? 0).toFixed(1)} oneChangedTurnMs=${(turnMs[2] ?? 0).toFixed(1)}`,
      );
    } finally {
      await core.close();
    }
  }, 60_000);
});
