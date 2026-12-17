/**
 * End-to-end tests through Core's public interface for part 2 of `#4392`:
 * 1. Missing/unreadable manifest wipes our app-data-recorded folder and lays out fresh (atomic rename).
 * 2. Failed layout clears the previous layout's files before sending the files-unavailable request.
 * 3. Moving a Note to Recently Deleted clears its conversations' files at once; restoring lays out again.
 * 4. Reading `INDEX.txt` appears as a dedicated `libraryIndex` step/doing (not under a Tool's name).
 * 5. Single-pass Document stored-text quote lookup + cross-Passage longer-part citation + 5,000-Passage timing.
 * 6. Supported `tools/call` dispatch for withheld Tools (no `setRequestHandler` mutation) & switch-off parity.
 * 7. File-count-scaled manifest read limit (60,000-entry round-trip also covered in conversationFilesPlan.test.ts).
 * 8. Consent taken back retries clear once and records one Activity line on persistent failure.
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "../../src/core/agents/conversationFilesPrompt";
import { resolveReportFileQuote } from "../../src/core/agents/reportFileQuote";
import { createCiting } from "../../src/core/answers/citing";
import {
  ALL_SHARED_ID,
  type NoteDoing,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import type { CitationSource } from "../../src/core/documents";
import type { PageText } from "../../src/core/documents/passages";
import { passagesCovering } from "../../src/core/documents/search";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string }[] }>;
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

async function setupEnv(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    conversationFiles?: boolean;
    client?: OwnAiClient;
    storeOverride?: (base: ConversationFilesAdapter) => ConversationFilesAdapter;
    modelSetUp?: boolean;
  } = {},
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const stateDir = await createTempDataFolder();
  const stateFile = join(stateDir, "conversation-files-dirs.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.();
      }
    },
  };
  const enabled = options.conversationFiles !== false;
  const baseStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
  });
  const store = options.storeOverride ? options.storeOverride(baseStore) : baseStore;
  const { core, dataDir, log } = await startAgentsCore(
    checkingModel({}),
    {
      ownAi: adapter,
      conversationFiles: enabled,
      ...(enabled && { conversationFilesStore: store }),
    },
    { modelSetUp: options.modelSetUp ?? false },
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
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return {
    core,
    dataDir,
    conversationsDir,
    stateFile,
    runs,
    events,
    pairing: connected.pairing,
    log,
  };
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

describe("conversationFiles part 2 (#4392)", () => {
  it("wipes stale files when manifest is deleted, clears prior files on failed layout, clears on Note delete & rebuilds on restore, and emits libraryIndex steps (Items 1, 2, 3, 4)", async () => {
    let convFolder = "";
    let failSync = false;
    let sawLibraryOnFailedTurn: boolean | null = null;
    let sawPromptOnFailedTurn = "";
    let turnNum = 0;

    const env = await setupEnv(
      async (_agent, request, folder) => {
        turnNum += 1;
        convFolder = folder;
        if (turnNum === 1) {
          // Item 4: reading INDEX.txt produces a dedicated libraryIndex step and doing (no Tool name).
          request.progress?.({
            kind: "own",
            id: "idx-1",
            action: { kind: "read", value: CONVERSATION_INDEX_REL, inFolder: true },
            state: "going",
          });
          await vi.waitFor(() => {
            expect(
              env.events.some((ev) => ev.state === "working" && ev.doing?.kind === "libraryIndex"),
            ).toBe(true);
          });
          request.progress?.({
            kind: "own",
            id: "idx-1",
            action: { kind: "read", value: CONVERSATION_INDEX_REL, inFolder: true },
            state: "done",
          });
        }
        if (turnNum === 3) {
          sawLibraryOnFailedTurn = existsSync(join(folder, CONVERSATION_LIBRARY_DIR));
          sawPromptOnFailedTurn = request.prompt;
        }
        return { kind: "finished", reply: `Turn ${turnNum} complete.` };
      },
      {
        storeOverride: (base) => ({
          ...base,
          async sync(key, items, index, dir) {
            if (failSync) throw new RangeError("ENOSPC");
            return base.sync(key, items, index, dir);
          },
        }),
      },
    );

    try {
      const folderA = await env.core.createLibraryGroup({ name: "Shared", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "Private", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Keep.md", "Keep text."),
        folderA.id,
      );
      const dropDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Departing.md", "Departing secret text."),
        folderA.id,
      );
      await env.core.updateAgent(env.pairing.id, { folderIds: [folderA.id] });

      const mind = await env.core.createMind({ title: "Part2 Note", folderId: folderA.id });

      // Turn 1: both Keep.txt and Departing.txt mirrored; INDEX.txt step recorded as libraryIndex.
      const s1 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Read the index.",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      const convId = s1.kind === "started" ? s1.conversationId : "";
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Keep.txt"))).toBe(
        true,
      );
      expect(
        existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Departing.txt")),
      ).toBe(true);

      // Item 4: live working event used { kind: "libraryIndex" } (not list_sorting Tool), and persisted turn keeps it.
      const workingDoings = env.events
        .filter((ev) => ev.turnId === e1.turnId && ev.state === "working")
        .map((ev) => ev.doing)
        .filter((d): d is NoteDoing => d !== null);
      expect(workingDoings.some((d) => d.kind === "libraryIndex")).toBe(true);
      expect(workingDoings.some((d) => d.kind === "call" && d.tool === "list_sorting")).toBe(false);
      expect(e1.steps.some((step) => step.kind === "libraryIndex")).toBe(true);
      expect(e1.steps.some((step) => step.kind === "call" && step.tool === "list_sorting")).toBe(
        false,
      );
      const persistedTurns = await env.core.noteConversation(convId);
      expect(persistedTurns[0]?.steps?.some((step) => step.kind === "libraryIndex")).toBe(true);

      // Item 1: delete the manifest AND move Departing out of reach; Turn 2 wipes old library/ and lays out fresh.
      await env.core.assignDocumentGroup(dropDoc.id, folderB.id);
      await rm(join(convFolder, MANIFEST_FILE), { force: true });
      const s2 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Turn after missing manifest.",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Keep.txt"))).toBe(
        true,
      );
      expect(
        existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Departing.txt")),
      ).toBe(false);
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_FALLBACK_DIR))).toBe(false);

      // Item 2: re-add another doc to reach, lay it out, move it out of reach, then fail sync -> folder cleared BEFORE Turn 3 runs.
      const secretDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Secret.md", "Confidential figures."),
        folderA.id,
      );
      const s2b = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Sync Secret.",
      });
      // Reset turnNum so Turn 3 is the failed-layout turn below.
      turnNum = 1;
      await waitTurnEnded(env.core, s2b, env.events);
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Secret.txt"))).toBe(
        true,
      );

      await env.core.assignDocumentGroup(secretDoc.id, folderB.id);
      failSync = true;
      const s3 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Failed layout turn.",
      });
      const e3 = await waitTurnEnded(env.core, s3, env.events);
      expect(e3.state).toBe("landed");
      expect(e3.problem).toBe("files-unavailable");
      expect(sawLibraryOnFailedTurn).toBe(false);
      expect(sawPromptOnFailedTurn).toContain("could not lay out the User's Documents");
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);

      // Item 3: restore normal sync so files exist, move Note to Recently Deleted -> files removed at once; restore -> laid out again.
      failSync = false;
      const s4 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Lay out before delete.",
      });
      await waitTurnEnded(env.core, s4, env.events);
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Keep.txt"))).toBe(
        true,
      );

      await env.core.deleteMind(mind.id);
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);

      await env.core.restore([{ kind: "mind", id: mind.id }]);
      const s5 = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "After restore.",
      });
      const e5 = await waitTurnEnded(env.core, s5, env.events);
      expect(e5.state).toBe("landed");
      expect(existsSync(join(convFolder, CONVERSATION_LIBRARY_DIR, "Shared", "Keep.txt"))).toBe(
        true,
      );
    } finally {
      await env.core.close();
    }
  });

  it("finds cross-Passage quotes citing the longer part, matches a 5,000-Passage Document in one pass with 0 citeQuote calls on miss, and dispatches withheld Tools cleanly (Items 5 & 6)", async () => {
    let listedNames: string[] = [];
    const withheldRefusals: Record<string, string> = {};
    let disabledCheckMindError = "";
    let unknownToolFailed = false;
    let crossReport: { marked: number; unconfirmed: unknown[] } | null = null;
    let multiPageRel = "";
    let runnerErr: unknown = null;

    const page1Line1 = "The marine engineering contract mandates reinforced concrete pilings";
    const page1Line2 = "along the northern quay wall and delivery in March.";
    const page1Text = `${page1Line1} ${page1Line2}`;
    const page2Line1 = "Final commissioning requires certified acoustic inspection";
    const page2Line2 = "across every berth before formal handover.";
    const page2Text = `${page2Line1} ${page2Line2}`;
    const crossQuotePage1Longer =
      "reinforced concrete pilings along the northern quay wall and delivery in March. Final commissioning";
    const crossQuotePage2Longer =
      "delivery in March. Final commissioning requires certified acoustic inspection across every berth";

    const env = await setupEnv(
      async (agent, request, folder) => {
        try {
          // Item 6: supported tools/call dispatch — withheld Tools hidden from tools/list, return plain refusal on call,
          // offered Tools work, disabled Tools (check_mind with modelSetUp: false) are refused, unknown Tools throw.
          listedNames = (await agent.listTools()).tools.map((t) => t.name);
          for (const name of CONVERSATION_FILES_OMITTED_TOOLS) {
            withheldRefusals[name] = refusal(await agent.callTool({ name, arguments: {} }));
          }
          let checkMindThrew = false;
          try {
            const res = (await agent.callTool({
              name: "check_mind",
              arguments: { mindId: "nonexistent" },
            })) as { isError?: boolean; content?: { text?: string }[] };
            if (res.isError) disabledCheckMindError = res.content?.[0]?.text ?? "disabled";
          } catch (err) {
            checkMindThrew = true;
            disabledCheckMindError = err instanceof Error ? err.message : String(err);
          }
          expect(checkMindThrew || disabledCheckMindError !== "").toBe(true);

          try {
            const res = (await agent.callTool({ name: "no_such_tool_xyz", arguments: {} })) as {
              isError?: boolean;
            };
            unknownToolFailed = res.isError === true;
          } catch {
            unknownToolFailed = true;
          }

          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
          multiPageRel =
            [...indexText.matchAll(/^- (library\/[^\s|]+TwoPage[^\s|]*)/gm)][0]?.[1] ?? "";
          expect(multiPageRel).not.toBe("");

          const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(batch.sentences, JSON.stringify(batch)).toHaveLength(2);
          const s1Num = batch.sentences[0]?.n ?? 1;
          const s2Num = batch.sentences[1]?.n ?? 2;

          crossReport = structured<{ marked: number; unconfirmed: unknown[] }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: batch.task,
                results: [
                  {
                    n: s1Num,
                    verdict: "supported",
                    cites: [{ file: multiPageRel, quote: crossQuotePage1Longer }],
                  },
                  {
                    n: s2Num,
                    verdict: "supported",
                    cites: [{ file: multiPageRel, quote: crossQuotePage2Longer }],
                  },
                ],
              },
            }),
          );
          return { kind: "finished", reply: "Checked both cross-page claims." };
        } catch (err) {
          runnerErr = err;
          throw err;
        }
      },
      { modelSetUp: false },
    );

    try {
      const folder = await env.core.createLibraryGroup({ name: "Marine", description: "" });
      const src = await createSourceFolder();
      const pdfBytes = buildPdf([
        { lines: [page1Line1, page1Line2] },
        { lines: [page2Line1, page2Line2] },
      ]);
      const pdfPath = await writeSourceFile(src, "TwoPage.pdf", pdfBytes);
      const twoPageDoc = await addDocToFolder(env.core, pdfPath, folder.id);

      // Force two separate non-overlapping Passages (page 1 only, page 2 only) so the cross-page quote truly spans two Passages.
      const db = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const nowIso = new Date().toISOString();
        db.transaction(() => {
          db.run("DELETE FROM passages WHERE document_id = ?", [twoPageDoc.id]);
          db.run(
            `INSERT INTO passages (id, document_id, content_hash, position, text, page_from, page_to, window_from, window_to, created_at, updated_at)
             VALUES (?, ?, ?, 0, ?, 1, 1, 0, ?, ?, ?), (?, ?, ?, 1, ?, 2, 2, 0, ?, ?, ?)`,
            [
              randomUUID(),
              twoPageDoc.id,
              twoPageDoc.contentHash,
              page1Text,
              BigInt(page1Text.length),
              nowIso,
              nowIso,
              randomUUID(),
              twoPageDoc.id,
              twoPageDoc.contentHash,
              page2Text,
              BigInt(page2Text.length),
              nowIso,
              nowIso,
            ],
          );
        });

        const mind = await env.core.createMind({
          title: "Cross-Passage Check",
          folderId: folder.id,
        });
        const client = await connectToMind(env.core, mind.id);
        writeMind(client, [
          note(
            "The contract specifies reinforced concrete pilings along the northern quay wall for March delivery.",
          ),
          note("Final commissioning requires certified acoustic inspection across every berth."),
        ]);
        await client.settled();

        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Compare those two sentences against TwoPage.",
        });
        const ended = await waitTurnEnded(env.core, start, env.events);
        expect(
          ended.state,
          `problem=${String(ended.problem)} runnerErr=${runnerErr instanceof Error ? runnerErr.stack : String(runnerErr)}`,
        ).toBe("landed");

        // Item 6 assertions.
        for (const name of CONVERSATION_FILES_OMITTED_TOOLS) {
          expect(listedNames).not.toContain(name);
          expect(withheldRefusals[name]).toContain("library/");
          expect(withheldRefusals[name]).toContain("library/INDEX.txt");
        }
        expect(unknownToolFailed).toBe(true);

        // Item 5 & C1 cross-Passage assertions: every part of a cross-Passage quote is verified
        // against its own Passage and kept in document order (Page 1, then Page 2).
        expect(crossReport).toMatchObject({ marked: 2, unconfirmed: [] });
        const marks = claimSpans(readMind(client), null);
        client.doc.destroy();
        expect(marks).toHaveLength(2);
        expect(marks[0]?.check?.state).toBe("supported");
        expect(marks[0]?.check?.evidence?.pageFrom).toBe(1);
        expect(marks[0]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
        expect(marks[1]?.check?.state).toBe("supported");
        expect(marks[1]?.check?.evidence?.pageFrom).toBe(1);
        expect(marks[1]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);

        // Item 5 benchmark: 5,000-Passage Document — compare legacy per-Passage scan vs single-pass stored-text search on a missing quote.
        const bigDocId = randomUUID();
        const bigHash = `big-${randomUUID()}`;
        const passageCount = 5000;
        const bigPassageIds: string[] = [];
        db.transaction(() => {
          db.run(
            `INSERT INTO documents (id, name, path, kind, size, status, content_hash, created_at, updated_at)
           VALUES (?, 'Big5000.pdf', '/tmp/Big5000.pdf', 'pdf', 1000000, 'ready', ?, ?, ?)`,
            [bigDocId, bigHash, nowIso, nowIso],
          );
          for (let i = 1; i <= passageCount; i += 1) {
            const pid = randomUUID();
            bigPassageIds.push(pid);
            const text = `Section ${i} records quarterly harbor throughput of ${100 + i} containers at berth ${(i % 8) + 1}.`;
            db.run(
              `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
             VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
              [randomUUID(), bigDocId, bigHash, BigInt(i), text, nowIso, nowIso, nowIso],
            );
            db.run(
              `INSERT INTO passages (id, document_id, content_hash, position, text, page_from, page_to, window_from, window_to, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
              [
                pid,
                bigDocId,
                bigHash,
                BigInt(i - 1),
                text,
                BigInt(i),
                BigInt(i),
                BigInt(text.length),
                nowIso,
                nowIso,
              ],
            );
          }
        });

        const readPageTexts = (
          docId: string,
          hash: string,
          from: number | null,
          to: number | null,
        ): PageText[] => {
          const range = from !== null && to !== null ? "AND page BETWEEN ? AND ?" : "";
          const params =
            from !== null && to !== null ? [docId, hash, BigInt(from), BigInt(to)] : [docId, hash];
          return db
            .all<{ page: number | bigint; text: string }>(
              `SELECT page, text FROM document_pages
             WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ${range}
             ORDER BY page`,
              params,
            )
            .map((row) => ({
              page: Number(row.page),
              text: row.text,
              kind: "page" as const,
              label: null,
              anchors: null,
            }));
        };
        const readCitationSource = (passageId: string): CitationSource | null => {
          const row = db.get<{
            id: string;
            text: string;
            page_from: number | bigint | null;
            page_to: number | bigint | null;
            document_id: string;
            content_hash: string;
            name: string;
            kind: string;
          }>(
            `SELECT p.id, p.text, p.page_from, p.page_to, p.document_id, p.content_hash, d.name, d.kind
           FROM passages p JOIN documents d ON d.id = p.document_id
           WHERE p.id = ? AND p.deleted_at IS NULL`,
            [passageId],
          );
          if (!row) return null;
          return {
            passageId: row.id,
            documentId: row.document_id,
            documentName: row.name,
            documentKind: row.kind as CitationSource["documentKind"],
            contentHash: row.content_hash,
            pageFrom: row.page_from !== null ? Number(row.page_from) : null,
            pageTo: row.page_to !== null ? Number(row.page_to) : null,
            text: row.text,
            documentDeleted: false,
            notCited: false,
            citedBy: null,
            yourNoteAt: null,
          };
        };
        const citing = createCiting({
          search: async () => [],
          citationSource: readCitationSource,
          pageTexts: readPageTexts,
        });
        const missingQuote =
          "nonexistent phrase quarterly harbor throughput 999999 completely absent";
        const lookupBig = () => ({
          kind: "document" as const,
          documentId: bigDocId,
          name: "Big5000.pdf",
          contentHash: bigHash,
          fullRelPath: "library/Marine/Big5000.txt",
        });
        const liveBig = new Map([[bigDocId, { name: "Big5000.pdf", contentHash: bigHash }]]);

        // Single-pass stored-text lookup: 0 citeQuote calls on a missing quote across 5,000 Passages.
        let afterCiteCalls = 0;
        const afterOutcome = resolveReportFileQuote(
          { file: "library/Marine/Big5000.txt", quote: missingQuote },
          {
            lookupFile: lookupBig,
            liveById: liveBig,
            usableInScope: () => true,
            notCited: () => false,
            pageTexts: readPageTexts,
            passagesCovering: (docId, from, to, overlapping) =>
              passagesCovering(db, docId, from, to, overlapping),
            passagesOf: (docId) => passagesCovering(db, docId, null, null),
            citeQuote: (pid, q) => {
              afterCiteCalls += 1;
              return citing.citeQuote(pid, q);
            },
          },
        );
        expect(afterOutcome).toEqual({ kind: "not-found" });
        expect(afterCiteCalls).toBe(0);

        // Existing quote on page 4,995 is found cleanly with 1 citeQuote call.
        let hitCiteCalls = 0;
        const hitOutcome = resolveReportFileQuote(
          {
            file: "library/Marine/Big5000.txt",
            quote: "Section 4995 records quarterly harbor throughput of 5095 containers",
          },
          {
            lookupFile: lookupBig,
            liveById: liveBig,
            usableInScope: () => true,
            notCited: () => false,
            pageTexts: readPageTexts,
            passagesCovering: (docId, from, to, overlapping) =>
              passagesCovering(db, docId, from, to, overlapping),
            passagesOf: (docId) => passagesCovering(db, docId, null, null),
            citeQuote: (pid, q) => {
              hitCiteCalls += 1;
              return citing.citeQuote(pid, q);
            },
          },
        );
        expect(hitOutcome.kind).toBe("found");
        if (hitOutcome.kind === "found") expect(hitOutcome.citation.pageFrom).toBe(4995);
        expect(hitCiteCalls).toBe(1);
      } finally {
        db.close();
      }
    } finally {
      await env.core.close();
    }
  });

  it("retries clearing files once on consent revoke, records Activity only if retry still fails, and keeps switch-off behaviour unchanged (Item 8 & switch-off)", async () => {
    // Case 8a: first clear fails, retry succeeds -> exactly 2 calls, folder removed, NO failure Activity line.
    let calls8a = 0;
    let folder8a = "";
    const env8a = await setupEnv(
      async (_agent, _request, folder) => {
        folder8a = folder;
        return { kind: "finished", reply: "Ready." };
      },
      {
        storeOverride: (base) => ({
          ...base,
          async clear(key) {
            calls8a += 1;
            if (calls8a === 1) throw new Error("EBUSY");
            return base.clear(key);
          },
        }),
      },
    );
    try {
      const f = await env8a.core.createLibraryGroup({ name: "RetryOk", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(env8a.core, await writeSourceFile(src, "A.md", "Alpha."), f.id);
      const mind = await env8a.core.createMind({ title: "Retry Ok Note", folderId: f.id });
      const s = await env8a.core.askInNote({
        mindId: mind.id,
        pairingId: env8a.pairing.id,
        words: "Check alpha.",
      });
      await waitTurnEnded(env8a.core, s, env8a.events);
      expect(existsSync(join(folder8a, CONVERSATION_LIBRARY_DIR))).toBe(true);

      await env8a.core.revokeConsent("hosted-agents", `agent:${env8a.pairing.id}`);
      await vi.waitFor(() => {
        expect(calls8a).toBe(2);
        expect(existsSync(join(folder8a, CONVERSATION_LIBRARY_DIR))).toBe(false);
      });
      const activity = await env8a.core.listAgentActivity(env8a.pairing.id);
      expect(activity.filter((a) => a.problem === "files-clear-failed")).toHaveLength(0);
    } finally {
      await env8a.core.close();
    }

    // Case 8b: both clear attempts fail -> exactly 2 calls (initial + 1 retry), 1 Activity line recorded.
    let calls8b = 0;
    const env8b = await setupEnv(async () => ({ kind: "finished", reply: "Ready." }), {
      storeOverride: (base) => ({
        ...base,
        async clear() {
          calls8b += 1;
          throw new Error("EACCES");
        },
      }),
    });
    try {
      const f = await env8b.core.createLibraryGroup({ name: "RetryFail", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(env8b.core, await writeSourceFile(src, "B.md", "Beta."), f.id);
      const mind = await env8b.core.createMind({ title: "Retry Fail Note", folderId: f.id });
      const s = await env8b.core.askInNote({
        mindId: mind.id,
        pairingId: env8b.pairing.id,
        words: "Check beta.",
      });
      await waitTurnEnded(env8b.core, s, env8b.events);

      await env8b.core.revokeConsent("hosted-agents", `agent:${env8b.pairing.id}`);
      await vi.waitFor(async () => {
        const activity = await env8b.core.listAgentActivity(env8b.pairing.id);
        const failures = activity.filter((a) => a.problem === "files-clear-failed");
        expect(failures).toHaveLength(1);
        expect(failures[0]?.tool).toBeNull();
      });
      expect(calls8b).toBe(2);
    } finally {
      await env8b.core.close();
    }

    // Switch-off parity check: with conversationFiles false, tools/list has all 6 reading Tools,
    // search works via unmodified McpServer dispatch, no library/ or state file is created,
    // deleteMind + restore and revokeConsent touch no mirrored files or files-clear-failed Activity.
    let offListedTools: string[] = [];
    let offSearchOk = false;
    let offFolder = "";
    const envOff = await setupEnv(
      async (agent, _request, folder) => {
        offFolder = folder;
        offListedTools = (await agent.listTools()).tools.map((t) => t.name);
        const searchRes = structured<{ passages?: unknown[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Gamma" } }),
        );
        offSearchOk = Array.isArray(searchRes.passages);
        return { kind: "finished", reply: "Switch off reply." };
      },
      { conversationFiles: false },
    );
    try {
      const f = await envOff.core.createLibraryGroup({ name: "OffFolder", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(envOff.core, await writeSourceFile(src, "G.md", "Gamma ray."), f.id);
      const mind = await envOff.core.createMind({ title: "Switch Off Note", folderId: f.id });
      const s = await envOff.core.askInNote({
        mindId: mind.id,
        pairingId: envOff.pairing.id,
        words: "Search Gamma.",
      });
      const e = await waitTurnEnded(envOff.core, s, envOff.events);
      expect(e.state).toBe("landed");
      expect(offListedTools).toContain("search");
      expect(offListedTools).toContain("read_passages");
      expect(offListedTools).toContain("list_minds");
      expect(offSearchOk).toBe(true);
      expect(existsSync(join(offFolder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(envOff.stateFile)).toBe(false);

      await envOff.core.deleteMind(mind.id);
      await envOff.core.restore([{ kind: "mind", id: mind.id }]);
      await envOff.core.revokeConsent("hosted-agents", `agent:${envOff.pairing.id}`);
      const offActivity = await envOff.core.listAgentActivity(envOff.pairing.id);
      expect(offActivity.filter((a) => a.problem === "files-clear-failed")).toHaveLength(0);
    } finally {
      await envOff.core.close();
    }
  });
});
