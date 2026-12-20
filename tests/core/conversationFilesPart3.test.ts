/**
 * End-to-end tests for Part 3 of `#4392`:
 * - C1: Cross-Passage quotes verified against EVERY Passage (EN & ZH), refusing fabricated/uncovered
 *   halves and propagating unsure-word when a half covers an unsure scanned word.
 * - C2: Other Notes reach parity with `main`'s `list_minds`/`read_mind` across every scope kind.
 * - C3: Bounded parallel Note file clearing on `deleteAgain` & `discard`, purging all and reporting failure.
 * - C4: Fallback folder name (`incarnamind-library/`) in Check rules, Tool schemas, server instructions,
 *   and refusals, plus direct order-sensitivity check proving late `prepare` produces stale `library/`.
 * - C5: `INDEX.txt` shows exact `.txt` file size (never binary file size, never `0 B` for Notes)
 *   across PDF, DOCX, XLSX, PPTX, Markdown, and Note on fresh and cached turns.
 */

import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
  formatByteSize,
} from "../../src/core/agents/conversationFilesFormat";
import { createAgentServer } from "../../src/core/agents/mcp";
import { resolveReportFileQuote } from "../../src/core/agents/reportFileQuote";
import {
  ALL_SHARED_ID,
  type NoteRequestStart,
  type NoteTurnEvent,
  type SearchScope,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { setMindScope } from "../../src/shared/mindScope";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { docxOf, xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { seedDocumentTag, seedTag } from "../helpers/tags";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string; description?: string; inputSchema?: unknown }[] }>;
  getInstructions?(): string | undefined;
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

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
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

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    conversationFiles?: boolean;
    storeOverride?: (base: ConversationFilesAdapter) => ConversationFilesAdapter;
    conversationsDir?: string;
    stateFile?: string;
  } = {},
) {
  const conversationsDir = options.conversationsDir ?? (await createTempDataFolder());
  const stateFile =
    options.stateFile ?? join(await createTempDataFolder(), "conversation-files-dirs.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.().catch(() => undefined);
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
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const pairing = (
    await core.connectAgent({
      name: "Part3 Agent",
      client: options.client ?? "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    })
  ).pairing;
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (e) => events.push(e));
  return { core, dataDir, pairing, events, log, conversationsDir, stateFile, folderFor };
}

describe("conversationFiles Part 3 (#4392)", () => {
  it("verifies EVERY part of cross-Passage quotes in EN and ZH, refusing partial/fabricated halves and propagating unsure-word (C1)", async () => {
    const enP1 = "Berth 4 shore-power upgrades totalled £2.4 million under Phase One.";
    const enP2 = "Final commissioning completed acoustic sign-off on 18 October 2026.";
    const zhP1 = "四号泊位岸电改造一期合同总金额为人民币八百六十万元。";
    const zhP2 = "项目最终声学验收已于二〇二六年十月十八日全部通过。";

    let reportAll: { marked: number; unconfirmed: number[] } | undefined;

    const env = await setupEnv(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const enRel =
        [...indexText.matchAll(/^- (library\/[^\s|]+EnTwoPage[^\s|]*)/gm)][0]?.[1] ?? "";
      const zhRel =
        [...indexText.matchAll(/^- (library\/[^\s|]+ZhTwoPage[^\s|]*)/gm)][0]?.[1] ?? "";
      expect(enRel).not.toBe("");
      expect(zhRel).not.toBe("");

      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(batch.sentences).toHaveLength(4);
      const [s1, s2, s3, s4] = batch.sentences;

      // S1 (EN) & S2 (ZH): real halves across Page 1 + Page 2 -> confirmed with BOTH Citations in order.
      // S3 (EN) & S4 (ZH): real Page 1 half + fabricated Page 2 half -> ENTIRE quote refused!
      reportAll = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              {
                n: s1?.n,
                verdict: "supported",
                cites: [{ file: enRel, quote: `${enP1}\n${enP2}` }],
              },
              {
                n: s2?.n,
                verdict: "supported",
                cites: [{ file: zhRel, quote: `${zhP1}\n${zhP2}` }],
              },
              {
                n: s3?.n,
                verdict: "supported",
                cites: [
                  {
                    file: enRel,
                    quote: `${enP1}\nInvented clause never appearing on page two.`,
                  },
                ],
              },
              {
                n: s4?.n,
                verdict: "supported",
                cites: [
                  {
                    file: zhRel,
                    quote: `${zhP1}\n第二页中完全不存在的虚构验收条款。`,
                  },
                ],
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Cross-passage checks done." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Marine", description: "" });
      const src = await createSourceFolder();
      const enDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "EnTwoPage.pdf",
          buildPdf([{ lines: [enP1] }, { lines: [enP2] }]),
        ),
        folder.id,
      );
      const zhDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "ZhTwoPage.md", `${zhP1}\n${zhP2}`),
        folder.id,
      );

      // Force distinct single-page Passages and multi-page document_pages for both EN and ZH Documents.
      const db = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const nowIso = new Date().toISOString();
        db.transaction(() => {
          for (const [doc, p1, p2] of [
            [enDoc, enP1, enP2],
            [zhDoc, zhP1, zhP2],
          ] as const) {
            db.run("DELETE FROM document_pages WHERE document_id = ?", [doc.id]);
            db.run(
              `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
               VALUES (?, ?, ?, 1, 'page', NULL, NULL, '', ?, ?, ?, ?),
                      (?, ?, ?, 2, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
              [
                randomUUID(),
                doc.id,
                doc.contentHash,
                p1,
                nowIso,
                nowIso,
                nowIso,
                randomUUID(),
                doc.id,
                doc.contentHash,
                p2,
                nowIso,
                nowIso,
                nowIso,
              ],
            );
            db.run("DELETE FROM passages WHERE document_id = ?", [doc.id]);
            db.run(
              `INSERT INTO passages (id, document_id, content_hash, position, text, page_from, page_to, window_from, window_to, created_at, updated_at)
               VALUES (?, ?, ?, 0, ?, 1, 1, 0, ?, ?, ?),
                      (?, ?, ?, 1, ?, 2, 2, 0, ?, ?, ?)`,
              [
                randomUUID(),
                doc.id,
                doc.contentHash,
                p1,
                BigInt(p1.length),
                nowIso,
                nowIso,
                randomUUID(),
                doc.id,
                doc.contentHash,
                p2,
                BigInt(p2.length),
                nowIso,
                nowIso,
              ],
            );
          }
        });
      } finally {
        db.close();
      }

      const mind = await env.core.createMind({ title: "C1 Cross-Passage", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [
        note(
          "Berth 4 shore-power cost £2.4 million and passed acoustic sign-off on 18 October 2026.",
        ),
        note("四号泊位岸电改造耗资八百六十万元并于二〇二六年十月十八日通过声学验收。"),
        note("Berth 4 also included an invented clause on page two."),
        note("四号泊位还包含一条虚构的验收条款。"),
      ]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Verify all four sentences.",
      });
      const ended = await waitTurnEnded(env.core, start, env.events);
      expect(ended.state).toBe("landed");

      // Valid EN & ZH cross-Passage quotes confirm BOTH Passages in document order;
      // fabricated second halves (S3 & S4) are refused whole (in unconfirmed, marked not-checked, NEVER supported!).
      expect(reportAll?.unconfirmed).toEqual([3, 4]);

      const marks = claimSpans(readMind(client), null);
      client.doc.destroy();
      expect(marks).toHaveLength(4);
      expect(marks[0]?.check?.state).toBe("supported");
      expect(marks[0]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[1]?.check?.state).toBe("supported");
      expect(marks[1]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[2]?.check?.state).toBe("not-checked");
      expect(marks[2]?.check?.evidence ?? null).toBeNull();
      expect(marks[3]?.check?.state).toBe("not-checked");
      expect(marks[3]?.check?.evidence ?? null).toBeNull();

      // Direct unit-level checks on resolveReportFileQuote:
      // 1) Second half returns unsure-word -> whole outcome is unsure-word (NOT found on Page 1!).
      // 2) Second half sits on a Page with no Passage -> whole outcome is not-found (refused!).
      const unsureOutcome = resolveReportFileQuote(
        { file: "library/Marine/Scan.txt", quote: `${enP1}\n${enP2}` },
        {
          lookupFile: () => ({
            kind: "document",
            documentId: "doc-scan",
            name: "Scan.pdf",
            contentHash: "h-scan",
            fullRelPath: "library/Marine/Scan.txt",
          }),
          liveById: new Map([["doc-scan", { name: "Scan.pdf", contentHash: "h-scan" }]]),
          usableInScope: () => true,
          notCited: () => false,
          pageTexts: () => [
            { page: 1, kind: "page", text: enP1, label: null, anchors: null },
            { page: 2, kind: "page", text: enP2, label: null, anchors: null },
          ],
          passagesOf: () => [
            { passageId: "p1", text: enP1, pageFrom: 1, pageTo: 1 },
            { passageId: "p2", text: enP2, pageFrom: 2, pageTo: 2 },
          ],
          citeQuote: (passageId, quote) =>
            passageId === "p1"
              ? {
                  documentId: "doc-scan",
                  documentName: "Scan.pdf",
                  passageId: "p1",
                  contentHash: "h-scan",
                  quote,
                  pageFrom: 1,
                  pageTo: 1,
                  location: null,
                  check: "found",
                  checkReason: null,
                }
              : {
                  documentId: "doc-scan",
                  documentName: "Scan.pdf",
                  passageId: "p2",
                  contentHash: "h-scan",
                  quote,
                  pageFrom: 2,
                  pageTo: 2,
                  location: null,
                  check: "cant-check",
                  checkReason: "unsure-word",
                  unsure: ["18"],
                },
        },
      );
      expect(unsureOutcome).toMatchObject({
        kind: "unsure-word",
        unsure: ["18"],
      });

      const uncoveredOutcome = resolveReportFileQuote(
        { file: "library/Marine/Partial.txt", quote: `${enP1}\n${enP2}` },
        {
          lookupFile: () => ({
            kind: "document",
            documentId: "doc-part",
            name: "Partial.pdf",
            contentHash: "h-part",
            fullRelPath: "library/Marine/Partial.txt",
          }),
          liveById: new Map([["doc-part", { name: "Partial.pdf", contentHash: "h-part" }]]),
          usableInScope: () => true,
          notCited: () => false,
          pageTexts: () => [
            { page: 1, kind: "page", text: enP1, label: null, anchors: null },
            { page: 2, kind: "page", text: enP2, label: null, anchors: null },
          ],
          // Page 2 has NO Passage -> must refuse the whole cross-page quote!
          passagesOf: () => [{ passageId: "p1", text: enP1, pageFrom: 1, pageTo: 1 }],
          citeQuote: (passageId, quote) => ({
            documentId: "doc-part",
            documentName: "Partial.pdf",
            passageId,
            contentHash: "h-part",
            quote,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            check: "found",
            checkReason: null,
          }),
        },
      );
      expect(uncoveredOutcome).toEqual({ kind: "not-found" });
    } finally {
      await env.core.close();
    }
  });

  it("keeps main's list_minds reach unchanged with switch off, and scopes mirrored other Notes to the effective scope with switch on (C2)", async () => {
    const parseOtherMindIds = (indexText: string): string[] =>
      [...indexText.matchAll(/\| mindId: ([^\s|]+)/g)].map((m) => m[1] ?? "").sort();

    // Run identical Library + all 7 scope kinds with switch OFF (main's list_minds) and switch ON (INDEX.txt).
    const runSweep = async (conversationFiles: boolean) => {
      const observed = new Map<string, string[]>();
      let activeCase = "";
      const env = await setupEnv(
        async (agent, request, folder) => {
          const currentMindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          if (conversationFiles) {
            const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
            observed.set(activeCase, parseOtherMindIds(indexText));
          } else {
            const res = structured<{ folders: { minds: { id: string }[] }[] }>(
              await agent.callTool({ name: "list_minds", arguments: {} }),
            );
            observed.set(
              activeCase,
              res.folders
                .flatMap((f) => f.minds.map((m) => m.id))
                .filter((id) => id !== currentMindId)
                .sort(),
            );
          }
          return { kind: "finished", reply: "OK." };
        },
        { conversationFiles },
      );

      try {
        const folderA = await env.core.createLibraryGroup({ name: "FolderA", description: "" });
        const folderB = await env.core.createLibraryGroup({ name: "FolderB", description: "" });
        const emptyFolder = await env.core.createLibraryGroup({
          name: "EmptyFolder",
          description: "",
        });
        const walledFolder = await env.core.createLibraryGroup({ name: "Walled", description: "" });
        await env.core.updateAgent(env.pairing.id, {
          folderIds: [folderA.id, folderB.id, emptyFolder.id],
        });

        const src = await createSourceFolder();
        const docA = await addDocToFolder(
          env.core,
          await writeSourceFile(src, "DocA.md", "Alpha content."),
          folderA.id,
        );
        await addDocToFolder(
          env.core,
          await writeSourceFile(src, "DocB.md", "Beta content."),
          folderB.id,
        );
        const tagX = seedTag(env.dataDir, { name: "TagX", description: "" });
        seedDocumentTag(env.dataDir, docA.id, tagX.id);

        // Other Notes across all folders + unfiled + walled.
        const noteA = await env.core.createMind({ title: "NoteA", folderId: folderA.id });
        const noteB = await env.core.createMind({ title: "NoteB", folderId: folderB.id });
        const noteEmpty = await env.core.createMind({
          title: "NoteEmpty",
          folderId: emptyFolder.id,
        });
        const noteUnfiled = await env.core.createMind({ title: "NoteUnfiled", folderId: null });
        const noteWalled = await env.core.createMind({
          title: "NoteWalled",
          folderId: walledFolder.id,
        });

        // Current Notes: one in non-empty FolderA, one in EmptyFolder.
        const currentInA = await env.core.createMind({ title: "CurrentA", folderId: folderA.id });
        const currentInEmpty = await env.core.createMind({
          title: "CurrentEmpty",
          folderId: emptyFolder.id,
        });

        const askCase = async (
          label: string,
          mindId: string,
          savedScope: SearchScope | null,
          turnScope?: SearchScope,
        ) => {
          if (savedScope !== null) {
            const client = await connectToMind(env.core, mindId);
            setMindScope(client.doc, savedScope);
            await client.settled();
            client.doc.destroy();
          }
          activeCase = label;
          const start = await env.core.askInNote({
            mindId,
            pairingId: env.pairing.id,
            words: `Check reach for ${label}.`,
            ...(turnScope && { scope: turnScope }),
          });
          const ended = await waitTurnEnded(env.core, start, env.events);
          expect(ended.state).toBe("landed");
        };

        // 1. Default (no saved scope) in non-empty FolderA
        await askCase("default-nonempty-folder", currentInA.id, null);
        // 2. Default (no saved scope) in EmptyFolder
        await askCase("default-empty-folder", currentInEmpty.id, null);
        // 3. Saved Folder scope (FolderA only)
        await askCase("saved-folder", currentInA.id, {
          folderIds: [folderA.id],
          documentIds: [],
          tagIds: [],
        });
        // 4. Saved Document-only scope (DocA only)
        await askCase("saved-doc-only", currentInA.id, {
          folderIds: [],
          documentIds: [docA.id],
          tagIds: [],
        });
        // 5. Saved Tag scope (TagX)
        await askCase("saved-tag", currentInA.id, {
          folderIds: [],
          documentIds: [],
          tagIds: [tagX.id],
        });
        // 6. Saved All Documents scope
        await askCase("saved-all", currentInA.id, {
          folderIds: [],
          documentIds: [],
          tagIds: [],
        });
        // 7. Explicit per-turn FolderB scope
        await askCase("explicit-turn-scope", currentInA.id, null, {
          folderIds: [folderB.id],
          documentIds: [],
          tagIds: [],
        });

        const titleById = new Map<string, string>([
          [noteA.id, "NoteA"],
          [noteB.id, "NoteB"],
          [noteEmpty.id, "NoteEmpty"],
          [noteUnfiled.id, "NoteUnfiled"],
          [noteWalled.id, "NoteWalled"],
          [currentInA.id, "CurrentA"],
          [currentInEmpty.id, "CurrentEmpty"],
        ]);
        const named = new Map<string, string[]>();
        for (const [k, ids] of observed) {
          named.set(k, ids.map((id) => titleById.get(id) ?? id).sort());
        }
        return named;
      } finally {
        await env.core.close();
      }
    };

    const mainReach = await runSweep(false);
    const filesReach = await runSweep(true);

    // Switch off: Tool path (`list_minds`) is unchanged from main across all 7 scope kinds.
    for (const [caseName, mainTitles] of mainReach) {
      expect(mainTitles, `main reach ${caseName}`).not.toContain("NoteWalled");
      expect(mainTitles, `main reach ${caseName}`).not.toContain("NoteUnfiled");
      expect(mainTitles, `main reach ${caseName}`).toContain("NoteB");
      expect(mainTitles, `main reach ${caseName}`).toContain("NoteEmpty");
    }

    // Switch on: mirrored other Notes follow the effective scope (#4392):
    // Folder scopes take Notes in that Folder; Documents/Tag scopes take none; All Documents takes all shared.
    expect(filesReach.get("default-nonempty-folder")).toEqual(["NoteA"]);
    expect(filesReach.get("default-empty-folder")).toEqual([
      "CurrentA",
      "NoteA",
      "NoteB",
      "NoteEmpty",
    ]);
    expect(filesReach.get("saved-folder")).toEqual(["NoteA"]);
    expect(filesReach.get("saved-doc-only")).toEqual([]);
    expect(filesReach.get("saved-tag")).toEqual([]);
    expect(filesReach.get("saved-all")).toEqual(["CurrentEmpty", "NoteA", "NoteB", "NoteEmpty"]);
    expect(filesReach.get("explicit-turn-scope")).toEqual(["NoteB"]);
  });

  it("clears Note files in parallel with bounded concurrency on deleteAgain, purges all Notes, and reports failures (C3)", async () => {
    let failConvKey: string | null = null;
    let inFlight = 0;
    let maxConcurrent = 0;
    let delayClears = false;

    const env = await setupEnv(async () => ({ kind: "finished", reply: "Laid out." }), {
      storeOverride: (base) => ({
        ...base,
        async clear(key) {
          inFlight += 1;
          if (inFlight > maxConcurrent) maxConcurrent = inFlight;
          try {
            if (delayClears) await new Promise((r) => setTimeout(r, 30));
            if (key === failConvKey) throw new Error("Simulated EACCES during batch delete");
            return await base.clear(key);
          } finally {
            inFlight -= 1;
          }
        },
      }),
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Batch", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Memo.md", "Batch delete test doc."),
        folder.id,
      );

      const notes: { mindId: string; convId: string }[] = [];
      for (let i = 1; i <= 6; i += 1) {
        const mind = await env.core.createMind({ title: `Batch Note ${i}`, folderId: folder.id });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: `Lay out note ${i}.`,
        });
        const ended = await waitTurnEnded(env.core, start, env.events);
        expect(ended.state).toBe("landed");
        const convId = start.kind === "started" ? start.conversationId : "";
        notes.push({ mindId: mind.id, convId });
      }

      // Soft-delete and restore so we have valid deleteAgain refs, then re-lay-out files for all 6.
      const deletedAtByMind = new Map<string, string>();
      for (const each of notes) {
        await env.core.deleteMind(each.mindId);
      }
      const deletedList = await env.core.listDeleted();
      for (const item of deletedList) {
        if (item.kind === "mind") deletedAtByMind.set(item.id, item.deletedAt);
      }
      await env.core.restore(notes.map((each) => ({ kind: "mind" as const, id: each.mindId })));
      for (const each of notes) {
        const start = await env.core.askInNote({
          mindId: each.mindId,
          pairingId: env.pairing.id,
          conversationId: each.convId,
          words: "Rebuild before deleteAgain.",
        });
        expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");
      }

      // Now deleteAgain all 6 together: fail Note #3's clear, verify parallel execution + full deletion + Activity.
      failConvKey = notes[2]?.convId ?? null;
      inFlight = 0;
      maxConcurrent = 0;
      delayClears = true;
      await env.core.deleteAgain(
        notes.map((each) => ({
          kind: "mind" as const,
          id: each.mindId,
          deletedAt: deletedAtByMind.get(each.mindId) ?? new Date().toISOString(),
        })),
      );

      expect(maxConcurrent).toBeGreaterThan(1);
      expect(maxConcurrent).toBeLessThanOrEqual(8);
      const liveIds = new Set((await env.core.listMinds()).map((m) => m.id));
      for (const each of notes) {
        expect(liveIds.has(each.mindId)).toBe(false);
        const dirExists = existsSync(
          join(env.conversationsDir, each.convId, CONVERSATION_LIBRARY_DIR),
        );
        if (each.convId === failConvKey) expect(dirExists).toBe(true);
        else expect(dirExists).toBe(false);
      }
      const activity = await env.core.listAgentActivity(env.pairing.id);
      const failureEntry = activity.find(
        (entry) => entry.problem === "files-clear-failed" && entry.tool === null,
      );
      expect(failureEntry).toBeDefined();
    } finally {
      await env.core.close();
    }
  });

  it("threads fallback folder name into Check preload, Tool schemas, server instructions, and refusals, and proves late prepare would emit stale library/ (C4)", async () => {
    let observedInstructions = "";
    let observedTools: { name: string; description?: string; inputSchema?: unknown }[] = [];
    let observedPrompt = "";
    let searchRefusal = "";
    let runnerErr: unknown = null;
    const preOccupiedConvDirs = new Set<string>();
    const convsDir = await createTempDataFolder();

    const env = await setupEnv(
      async (agent, request) => {
        try {
          observedInstructions = agent.getInstructions?.() ?? "";
          observedTools = (await agent.listTools()).tools;
          observedPrompt = request.prompt;
          const refused = (await agent.callTool({
            name: "search",
            arguments: { query: "harbour" },
          })) as { isError?: boolean; content?: { text?: string }[] };
          expect(refused.isError).toBe(true);
          searchRefusal = refused.content?.[0]?.text ?? "";
          // Complete the check turn using the preloaded task (goose is non-sealed) and fallback folder.
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const preloadedJson = request.prompt.match(
            /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
          )?.[1];
          expect(preloadedJson).toBeDefined();
          const preloaded = JSON.parse(preloadedJson ?? "{}") as {
            task: string;
            how: string;
            sentences: { n: number }[];
          };
          expect(preloaded.how).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
          expect(preloaded.how).not.toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: preloaded.task,
              results: [
                {
                  n: preloaded.sentences[0]?.n ?? 1,
                  verdict: "supported",
                  cites: [
                    {
                      file: `${CONVERSATION_LIBRARY_FALLBACK_DIR}/Shared/Harbour.txt`,
                      quote: "Harbour berth depth is 14 metres.",
                    },
                  ],
                },
              ],
            },
          });
          return { kind: "finished", reply: "Fallback check inspected." };
        } catch (err) {
          runnerErr = err;
          throw err;
        }
      },
      {
        client: "goose",
        conversationsDir: convsDir,
        storeOverride: (base) => ({
          ...base,
          async resolveTarget(key) {
            if (!preOccupiedConvDirs.has(key)) {
              preOccupiedConvDirs.add(key);
              const dir = join(convsDir, key, CONVERSATION_LIBRARY_DIR);
              await mkdir(dir, { recursive: true });
              await writeFile(join(dir, "user-keep.txt"), "User owned file.", "utf8");
            }
            return base.resolveTarget ? base.resolveTarget(key) : null;
          },
        }),
      },
    );

    try {
      const folder = await env.core.createLibraryGroup({ name: "Shared", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Harbour.md", "Harbour berth depth is 14 metres."),
        folder.id,
      );
      const mind = await env.core.createMind({ title: "Fallback Check Note", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note("Harbour berth depth is 14 metres.")]);
      await client.settled();
      client.doc.destroy();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check this note.",
        purpose: { kind: "check" },
      });
      const ended = await waitTurnEnded(env.core, start, env.events);
      expect(
        ended.state,
        `problem=${String(ended.problem)} runnerErr=${runnerErr instanceof Error ? runnerErr.stack : String(runnerErr)}`,
      ).toBe("landed");

      const fallbackDir = CONVERSATION_LIBRARY_FALLBACK_DIR;
      expect(observedInstructions).toContain(`${fallbackDir}/`);
      expect(observedInstructions).toContain(`${fallbackDir}/${CONVERSATION_INDEX_FILE}`);
      expect(observedInstructions).not.toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);

      const proposeTool = observedTools.find((t) => t.name === "propose_changes");
      const createTool = observedTools.find((t) => t.name === "create_mind");
      const reportTool = observedTools.find((t) => t.name === "report_check");
      expect(proposeTool?.description).toContain(`${fallbackDir}/`);
      expect(createTool?.description).toContain(`${fallbackDir}/`);
      const reportDescs = collectDescriptions(reportTool?.inputSchema).join("\n");
      expect(reportDescs).toContain(`${fallbackDir}/`);
      expect(reportDescs).not.toContain(`"${CONVERSATION_LIBRARY_DIR}/`);

      expect(searchRefusal).toContain(`${fallbackDir}/`);
      expect(observedPrompt).toContain(`${fallbackDir}/`);
      expect(observedPrompt).toContain("<preloaded-check-data>");

      // Order-sensitivity proof: if createAgentServer ran BEFORE turnFiles.prepare settled
      // libraryDir (so access.libraryDir is still undefined), both server instructions and tool
      // schemas fall back to stale `library/` instead of `incarnamind-library/`.
      const inspectServer = async (dir: string | undefined) => {
        const orderAccess = {
          conversationFiles: true as const,
          get libraryDir() {
            return dir;
          },
          withheldToolRefusal: () => null,
          resultBound: 20_000,
          partBound: 5_000,
        } as unknown as Parameters<typeof createAgentServer>[0];
        const { server } = createAgentServer(orderAccess, "1.0.0", false);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        const mcpClient = new Client({ name: "order-test", version: "1.0.0" });
        await mcpClient.connect(clientTransport);
        try {
          const instructions = mcpClient.getInstructions() ?? "";
          const { tools } = await mcpClient.listTools();
          const reportDescsNow = collectDescriptions(
            tools.find((t) => t.name === "report_check")?.inputSchema,
          ).join("\n");
          return { instructions, reportDescsNow };
        } finally {
          await mcpClient.close();
          await server.close();
        }
      };

      const beforePrepare = await inspectServer(undefined);
      expect(beforePrepare.instructions).toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);
      expect(beforePrepare.instructions).not.toContain(`${fallbackDir}/`);
      expect(beforePrepare.reportDescsNow).toContain(`in ${CONVERSATION_LIBRARY_DIR}/`);
      expect(beforePrepare.reportDescsNow).not.toContain(`${fallbackDir}/`);

      const afterPrepare = await inspectServer(fallbackDir);
      expect(afterPrepare.instructions).toContain(`\`${fallbackDir}/\``);
      expect(afterPrepare.reportDescsNow).toContain(`in ${fallbackDir}/`);
      expect(afterPrepare.reportDescsNow).not.toContain(`in ${CONVERSATION_LIBRARY_DIR}/`);
    } finally {
      await env.core.close();
    }
  });

  it("reports exact .txt file sizes in INDEX.txt across PDF, DOCX, XLSX, PPTX, Markdown, and Note on fresh and cached turns (C5)", async () => {
    const indexByTurn: string[] = [];
    let convFolder = "";
    const env = await setupEnv(async (_agent, _request, folder) => {
      convFolder = folder;
      indexByTurn.push(await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8"));
      return { kind: "finished", reply: "Read index." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "AllKinds", description: "" });
      const src = await createSourceFolder();

      const pdfDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "SamplePdf.pdf",
          buildPdf([{ lines: ["PDF line alpha with verified number 42."] }]),
        ),
        folder.id,
      );
      const docxDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "SampleDocx.docx",
          docxOf([{ text: "Word paragraph alpha with verified number 99." }]),
        ),
        folder.id,
      );
      const xlsxDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "SampleXlsx.xlsx",
          xlsxOf([
            {
              name: "Summary",
              rows: [
                ["Item", "Cost"],
                ["Shore Power", 2400],
              ],
            },
          ]),
        ),
        folder.id,
      );
      const pptxDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "SamplePptx.pptx",
          plainDeck([{ title: "Quarterly presentation headline.", lines: ["Slide body text."] }]),
        ),
        folder.id,
      );
      const mdDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "SampleMd.md", "# Markdown heading\nPlain markdown body."),
        folder.id,
      );
      const otherNote = await env.core.createMind({ title: "Sibling Note", folderId: folder.id });
      const otherClient = await connectToMind(env.core, otherNote.id);
      writeMind(otherClient, [note("Sibling note body text with 12345.")]);
      await otherClient.settled();
      otherClient.doc.destroy();

      const currentNote = await env.core.createMind({ title: "Current Note", folderId: folder.id });

      // Turn 1 (fresh layout) + Turn 2 (cached layout)
      const s1 = await env.core.askInNote({
        mindId: currentNote.id,
        pairingId: env.pairing.id,
        words: "Turn 1 fresh.",
      });
      expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
      const convId = s1.kind === "started" ? s1.conversationId : "";

      const s2 = await env.core.askInNote({
        mindId: currentNote.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Turn 2 cached.",
      });
      expect((await waitTurnEnded(env.core, s2, env.events)).state).toBe("landed");
      expect(indexByTurn).toHaveLength(2);
      expect(indexByTurn[1]).toBe(indexByTurn[0]);

      const checkedDocs = [
        { file: "SamplePdf.txt", name: "SamplePdf", kind: "pdf", binarySize: pdfDoc.size },
        { file: "SampleDocx.txt", name: "SampleDocx", kind: "docx", binarySize: docxDoc.size },
        { file: "SampleXlsx.txt", name: "SampleXlsx", kind: "xlsx", binarySize: xlsxDoc.size },
        { file: "SamplePptx.txt", name: "SamplePptx", kind: "pptx", binarySize: pptxDoc.size },
        { file: "SampleMd.txt", name: "SampleMd", kind: "markdown", binarySize: mdDoc.size },
      ];
      for (const indexText of indexByTurn) {
        for (const item of checkedDocs) {
          const txtPath = join(convFolder, CONVERSATION_LIBRARY_DIR, "AllKinds", item.file);
          const txtBytes = statSync(txtPath).size;
          expect(txtBytes).toBeGreaterThan(0);
          if (item.kind !== "markdown") {
            expect(txtBytes).toBeLessThan(item.binarySize);
          }
          expect(indexText).toContain(
            `AllKinds/${item.file} | ${item.name} | ${item.kind} | Folder: AllKinds | ${formatByteSize(txtBytes)}`,
          );
        }
        const notePath = join(convFolder, CONVERSATION_LIBRARY_DIR, "AllKinds", "Sibling Note.txt");
        const noteBytes = statSync(notePath).size;
        expect(noteBytes).toBeGreaterThan(0);
        expect(indexText).toContain(
          `AllKinds/Sibling Note.txt | Sibling Note | note | mindId: ${otherNote.id} | Folder: AllKinds | ${formatByteSize(noteBytes)}`,
        );
        expect(indexText).not.toContain(`mindId: ${otherNote.id} | Folder: AllKinds | 0 B`);
      }
    } finally {
      await env.core.close();
    }
  });
});
