/**
 * Tests for the six open `#4392` follow-up boxes:
 * 1. Laid-out `.txt` UTF-8 byte sizes in `INDEX.txt` (including multi-byte UTF-8, Note edits, empty Note).
 * 2. Bounded parallel Note file clearing on `core.deleteAgain` (10 Notes > CLEAR_CONCURRENCY=8, zero sleeps).
 * 3. Order guard: warm-lease (`claude-code`) Tool texts carry `incarnamind-library/` only because `prepare`
 *    runs before MCP server creation, failing if that order changes.
 * 4. In-folder manifest naming another folder (`my-work`): refused by idle sweep, clear, clearAll, AND sync,
 *    left untouched and logged once (and silent when switch is off).
 * 5. With `root` known, a tampered state record pointing at another conversation's User-owned `library/`
 *    (no manifest, no index header) leaves it untouched across evict, clear, clearAll, and sync, logged once,
 *    both when `ownFolder` is known and when `ownFolder` is null.
 * 6. State records with unusable folder names (traversal, slashes, empty, non-candidate, relative, NUL,
 *    malformed) never delete User folders, log once, and are pruned from `state.json` instead of staying forever.
 */

import { existsSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { CLEAR_CONCURRENCY } from "../../src/core/agents/conversationFilesClearMany";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
  formatByteSize,
} from "../../src/core/agents/conversationFilesFormat";
import { createAgentServer } from "../../src/core/agents/mcp";
import { createTurnGatedAccess } from "../../src/core/agents/turnGatedAccess";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesEvict";
import { createHostConversationFilesAdapters } from "../../src/main/conversationFilesHost";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { verifyManifestOwnsDir } from "../../src/main/conversationFilesVerify";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string; description?: string; inputSchema?: unknown }[] }>;
  getInstructions?(): string | undefined;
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

function makeGate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, shut };
}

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
  if (!doc) throw new Error(`Failed to add ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function setupCoreEnv(
  onRun: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options?: {
    client?: OwnAiClient;
    conversationsDir?: string;
    stateFile?: string;
    log?: Logger;
    storeOverride?: (base: ConversationFilesAdapter) => ConversationFilesAdapter;
  },
) {
  const conversationsDir = options?.conversationsDir ?? (await createTempDataFolder());
  const stateFile = options?.stateFile ?? join(await createTempDataFolder(), "state.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const baseStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
    log: options?.log,
  });
  const store = options?.storeOverride ? options.storeOverride(baseStore) : baseStore;
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      const folder = request.conversation
        ? await folderFor(request.conversation.key)
        : conversationsDir;
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        return await onRun(agent, request, folder);
      } finally {
        await agent.close?.();
      }
    },
  };
  const { core } = await startAgentsCore(checkingModel({}), {
    ownAi: runner,
    conversationFiles: true,
    conversationFilesStore: store,
    ...(options?.log && { log: options.log }),
  });
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const pairing = (
    await core.connectAgent({
      name: "Six Boxes Agent",
      client: options?.client ?? "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    })
  ).pairing;
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (e) => events.push(e));
  return { core, pairing, events, conversationsDir, stateFile, store };
}

describe("conversation files six open boxes (#4392)", { timeout: 60_000 }, () => {
  it("box 1: INDEX.txt shows exact laid-out UTF-8 .txt byte sizes for binary PDFs, multi-byte Chinese text, edited Notes, and empty Notes", async () => {
    const indexByTurn: string[] = [];
    let convFolder = "";
    const env = await setupCoreEnv(async (_agent, _request, folder) => {
      convFolder = folder;
      indexByTurn.push(await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8"));
      return { kind: "finished", reply: "Index read." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Sizes", description: "" });
      const src = await createSourceFolder();
      const pdfDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "Brief.pdf",
          buildPdf([{ lines: ["Harbour berth cost is 2400."] }]),
        ),
        folder.id,
      );
      const zhText = "中文文档正文：每个汉字占用三个字节，用于校验真实字节数。";
      await addDocToFolder(env.core, await writeSourceFile(src, "Chinese.md", zhText), folder.id);

      const filledNote = await env.core.createMind({ title: "Filled Note", folderId: folder.id });
      const filledClient = await connectToMind(env.core, filledNote.id);
      writeMind(filledClient, [note("第一版笔记内容，包含中文与数字 100。")]);
      await filledClient.settled();

      const emptyNote = await env.core.createMind({ title: "Empty Note", folderId: folder.id });
      const activeNote = await env.core.createMind({ title: "Active Note", folderId: folder.id });

      const s1 = await env.core.askInNote({
        mindId: activeNote.id,
        pairingId: env.pairing.id,
        words: "Turn 1",
      });
      expect((await waitTurnEnded(env.core, s1, env.events)).state).toBe("landed");
      const convId = s1.kind === "started" ? s1.conversationId : "";

      const pdfTxtBytes = statSync(
        join(convFolder, CONVERSATION_LIBRARY_DIR, "Sizes", "Brief.txt"),
      ).size;
      const zhTxtBytes = statSync(
        join(convFolder, CONVERSATION_LIBRARY_DIR, "Sizes", "Chinese.txt"),
      ).size;
      const noteBytes1 = statSync(
        join(convFolder, CONVERSATION_LIBRARY_DIR, "Sizes", "Filled Note.txt"),
      ).size;
      const emptyNoteBytes = statSync(
        join(convFolder, CONVERSATION_LIBRARY_DIR, "Sizes", "Empty Note.txt"),
      ).size;

      expect(pdfTxtBytes).toBeLessThan(pdfDoc.size);
      expect(zhTxtBytes).toBeGreaterThan(zhText.length);
      expect(noteBytes1).toBeGreaterThan(0);
      expect(emptyNoteBytes).toBeGreaterThan(0);

      expect(indexByTurn[0]).toContain(
        `Sizes/Brief.txt | Brief | pdf | Folder: Sizes | ${formatByteSize(pdfTxtBytes)}`,
      );
      expect(indexByTurn[0]).toContain(
        `Sizes/Chinese.txt | Chinese | markdown | Folder: Sizes | ${formatByteSize(zhTxtBytes)}`,
      );
      expect(indexByTurn[0]).toContain(
        `Sizes/Filled Note.txt | Filled Note | note | mindId: ${filledNote.id} | Folder: Sizes | ${formatByteSize(noteBytes1)}`,
      );
      expect(indexByTurn[0]).not.toContain(`mindId: ${filledNote.id} | Folder: Sizes | 0 B`);
      expect(indexByTurn[0]).toContain(
        `Sizes/Empty Note.txt | Empty Note | note | mindId: ${emptyNote.id} | Folder: Sizes | ${formatByteSize(emptyNoteBytes)}`,
      );
      expect(indexByTurn[0]).not.toContain(`mindId: ${emptyNote.id} | Folder: Sizes | 0 B`);

      // Edit the sibling Note and verify Turn 2 updates its byte size in INDEX.txt.
      writeMind(filledClient, [
        note("第一版笔记内容，包含中文与数字 100。"),
        note("第二版新增了很多段落内容，确保布局后的文件字节数随之更新。"),
      ]);
      await filledClient.settled();
      filledClient.doc.destroy();

      const s2 = await env.core.askInNote({
        mindId: activeNote.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Turn 2",
      });
      expect((await waitTurnEnded(env.core, s2, env.events)).state).toBe("landed");

      const noteBytes2 = statSync(
        join(convFolder, CONVERSATION_LIBRARY_DIR, "Sizes", "Filled Note.txt"),
      ).size;
      expect(noteBytes2).toBeGreaterThan(noteBytes1);
      expect(indexByTurn[1]).toContain(
        `Sizes/Filled Note.txt | Filled Note | note | mindId: ${filledNote.id} | Folder: Sizes | ${formatByteSize(noteBytes2)}`,
      );
    } finally {
      await env.core.close();
    }
  });

  it("box 2: deleteAgain clears 10 Notes in parallel bounded at CLEAR_CONCURRENCY (8), without sleeps, and reports a failed clear without stopping the rest", async () => {
    const noteCount = CLEAR_CONCURRENCY + 2; // 10 Notes (> 8) so unbounded Promise.all would hit 10.
    let failConvKey: string | null = null;
    let inFlight = 0;
    let maxConcurrent = 0;
    let entered = 0;
    let gateEnabled = false;
    const batchBarrier = makeGate();
    const { log, warnings } = captureWarnings();

    const env = await setupCoreEnv(async () => ({ kind: "finished", reply: "Ready." }), {
      log,
      storeOverride: (base) => ({
        ...base,
        async clear(key) {
          inFlight += 1;
          if (inFlight > maxConcurrent) maxConcurrent = inFlight;
          try {
            if (gateEnabled) {
              entered += 1;
              if (entered === CLEAR_CONCURRENCY) batchBarrier.open();
              if (entered <= CLEAR_CONCURRENCY) await batchBarrier.shut;
            }
            if (key === failConvKey) throw new Error("Simulated EACCES on one Note");
            return await base.clear(key);
          } finally {
            inFlight -= 1;
          }
        },
      }),
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "BulkDelete", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "NoteDoc.md", "Shared document."),
        folder.id,
      );

      const notes: { mindId: string; convId: string }[] = [];
      for (let i = 1; i <= noteCount; i += 1) {
        const mind = await env.core.createMind({ title: `Del Note ${i}`, folderId: folder.id });
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: `Lay out ${i}`,
        });
        expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");
        const convId = start.kind === "started" ? start.conversationId : "";
        notes.push({ mindId: mind.id, convId });
      }

      for (const each of notes) await env.core.deleteMind(each.mindId);
      const deletedAtByMind = new Map(
        (await env.core.listDeleted())
          .filter((item) => item.kind === "mind")
          .map((item) => [item.id, item.deletedAt]),
      );
      await env.core.restore(notes.map((each) => ({ kind: "mind" as const, id: each.mindId })));
      for (const each of notes) {
        const start = await env.core.askInNote({
          mindId: each.mindId,
          pairingId: env.pairing.id,
          conversationId: each.convId,
          words: "Rebuild files.",
        });
        expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");
      }

      failConvKey = notes[3]?.convId ?? null;
      inFlight = 0;
      maxConcurrent = 0;
      entered = 0;
      gateEnabled = true;

      await env.core.deleteAgain(
        notes.map((each) => ({
          kind: "mind" as const,
          id: each.mindId,
          deletedAt: deletedAtByMind.get(each.mindId) ?? new Date().toISOString(),
        })),
      );

      expect(maxConcurrent).toBe(CLEAR_CONCURRENCY);
      const liveIds = new Set((await env.core.listMinds()).map((m) => m.id));
      for (const each of notes) {
        expect(liveIds.has(each.mindId)).toBe(false);
        const dirExists = existsSync(
          join(env.conversationsDir, each.convId, CONVERSATION_LIBRARY_DIR),
        );
        if (each.convId === failConvKey) expect(dirExists).toBe(true);
        else expect(dirExists).toBe(false);
      }
      expect(
        warnings.some((w) => w.event === "agents.conversationFiles.clearOnMindDeleteFailed"),
      ).toBe(true);
      const activity = await env.core.listAgentActivity(env.pairing.id);
      expect(
        activity.some((entry) => entry.problem === "files-clear-failed" && entry.tool === null),
      ).toBe(true);
    } finally {
      await env.core.close();
    }
  });

  it("box 3: warm-lease Tool texts carry incarnamind-library/ because prepare runs before MCP access creation, and emit stale library/ if that order is reversed", async () => {
    let observedInstructions = "";
    let observedStanding = "";
    let observedTools: { name: string; description?: string; inputSchema?: unknown }[] = [];
    let searchRefusal = "";
    const convsDir = await createTempDataFolder();
    const occupied = new Set<string>();

    const env = await setupCoreEnv(
      async (agent, request) => {
        observedInstructions = agent.getInstructions?.() ?? "";
        observedStanding = request.instructions;
        observedTools = (await agent.listTools()).tools;
        const refused = (await agent.callTool({
          name: "search",
          arguments: { query: "berth" },
        })) as { isError?: boolean; content?: { text?: string }[] };
        expect(refused.isError).toBe(true);
        searchRefusal = refused.content?.[0]?.text ?? "";
        return { kind: "finished", reply: "Inspected warm lease." };
      },
      {
        client: "claude-code",
        conversationsDir: convsDir,
        storeOverride: (base) => ({
          ...base,
          async resolveTarget(key) {
            if (!occupied.has(key)) {
              occupied.add(key);
              const dir = join(convsDir, key, CONVERSATION_LIBRARY_DIR);
              await mkdir(dir, { recursive: true });
              await writeFile(join(dir, "user-keep.txt"), "User file.", "utf8");
            }
            return base.resolveTarget ? base.resolveTarget(key) : null;
          },
        }),
      },
    );

    try {
      const folder = await env.core.createLibraryGroup({ name: "Warm", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Berth.md", "Berth depth is 14 metres."),
        folder.id,
      );
      const mind = await env.core.createMind({ title: "Warm Order Note", folderId: folder.id });

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check warm lease folder name.",
      });
      expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");
      const convId = start.kind === "started" ? start.conversationId : "";

      const fallbackDir = CONVERSATION_LIBRARY_FALLBACK_DIR;
      expect(observedInstructions).toContain(`${fallbackDir}/`);
      expect(observedInstructions).toContain(`${fallbackDir}/${CONVERSATION_INDEX_FILE}`);
      expect(observedInstructions).not.toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);
      expect(observedStanding).toContain(`${fallbackDir}/`);
      expect(observedStanding).toContain(`${fallbackDir}/${CONVERSATION_INDEX_FILE}`);
      expect(observedStanding).not.toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);
      expect(searchRefusal).toContain(`${fallbackDir}/`);

      const proposeTool = observedTools.find((t) => t.name === "propose_changes");
      const createTool = observedTools.find((t) => t.name === "create_mind");
      const reportTool = observedTools.find((t) => t.name === "report_check");
      expect(proposeTool?.description).toContain(`${fallbackDir}/`);
      expect(createTool?.description).toContain(`${fallbackDir}/`);
      const reportDescs = collectDescriptions(reportTool?.inputSchema).join("\n");
      expect(reportDescs).toContain(`${fallbackDir}/`);
      expect(reportDescs).not.toContain(`"${CONVERSATION_LIBRARY_DIR}/`);
      expect(
        await readFile(join(convsDir, convId, CONVERSATION_LIBRARY_DIR, "user-keep.txt"), "utf8"),
      ).toBe("User file.");

      // Order guard through createTurnGatedAccess + createAgentServer: if server creation reads
      // access.libraryDir BEFORE prepare settles it (undefined), Tool texts freeze on stale library/.
      const inspectGated = async (preparedDir: string | undefined) => {
        const active = {
          conversationFiles: true as const,
          get libraryDir() {
            return preparedDir;
          },
          withheldToolRefusal: () => null,
          resultBound: { bytes: 20_000, label: "20 KB" },
          partBound: { bytes: 5_000, label: "5 KB" },
        } as unknown as Parameters<typeof createAgentServer>[0];
        const gated = createTurnGatedAccess(
          () => active,
          active.resultBound,
          active.partBound,
          undefined,
          { conversationFiles: true },
        );
        const { server } = createAgentServer(gated, "1.0.0", false);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        const mcpClient = new Client({ name: "warm-order-test", version: "1.0.0" });
        await mcpClient.connect(clientTransport);
        try {
          const instructions = mcpClient.getInstructions() ?? "";
          const { tools } = await mcpClient.listTools();
          const reportText = collectDescriptions(
            tools.find((t) => t.name === "report_check")?.inputSchema,
          ).join("\n");
          return { instructions, reportText };
        } finally {
          await mcpClient.close();
          await server.close();
        }
      };

      const stale = await inspectGated(undefined);
      expect(stale.instructions).toContain(`\`${CONVERSATION_LIBRARY_DIR}/\``);
      expect(stale.instructions).not.toContain(`${fallbackDir}/`);
      expect(stale.reportText).toContain(`in ${CONVERSATION_LIBRARY_DIR}/`);

      const fresh = await inspectGated(fallbackDir);
      expect(fresh.instructions).toContain(`\`${fallbackDir}/\``);
      expect(fresh.reportText).toContain(`in ${fallbackDir}/`);
      expect(fresh.reportText).not.toContain(`in ${CONVERSATION_LIBRARY_DIR}/`);
    } finally {
      await env.core.close();
    }
  });

  it("box 4: an in-folder manifest naming another folder inside the conversation is refused on idle sweep, clear, clearAll, and sync, logged once (and silent when switch off)", async () => {
    const base = await makeTempDir("im-4392-six-box4-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    // Plant a forged manifest naming "my-work" WITH exact matching stat entries for INDEX.txt and keep.txt.
    const forgedConv = join(root, "conv-forged");
    const myWorkDir = join(forgedConv, "my-work");
    await mkdir(myWorkDir, { recursive: true });
    const keepPath = join(myWorkDir, "keep.txt");
    const indexPath = join(myWorkDir, CONVERSATION_INDEX_FILE);
    await writeFile(keepPath, "Important user work\n", "utf8");
    await writeFile(indexPath, `${CONVERSATION_INDEX_HEADER}\n`, "utf8");
    const keepSt = await stat(keepPath, { bigint: true });
    const indexSt = await stat(indexPath, { bigint: true });
    const forgedManifest = JSON.stringify({
      version: 1,
      libraryDir: "my-work",
      index: {
        contentKey: "k-index",
        size: Number(indexSt.size),
        mtimeNs: String(indexSt.mtimeNs),
        ctimeNs: String(indexSt.ctimeNs),
        ino: String(indexSt.ino),
      },
      files: {
        "keep.txt": {
          contentKey: "k-keep",
          size: Number(keepSt.size),
          mtimeNs: String(keepSt.mtimeNs),
          ctimeNs: String(keepSt.ctimeNs),
          ino: String(keepSt.ino),
        },
      },
    });
    await writeFile(join(forgedConv, MANIFEST_FILE), forgedManifest, "utf8");

    // (a) Switch ON idle sweep: keeps my-work/keep.txt intact and logs ambiguousOrphan ONCE across two sweeps.
    const onLog = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
      log: onLog.log,
    });
    expect(await store.evict?.({ nowMs: 10_000, idleMs: 1_000 })).toBe(0);
    expect(await store.evict?.({ nowMs: 20_000, idleMs: 1_000 })).toBe(0);
    expect(await readFile(keepPath, "utf8")).toBe("Important user work\n");
    expect(
      onLog.warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(1);

    // (b) Explicit clear() and clearAll() also leave my-work/keep.txt untouched.
    await store.clear("conv-forged");
    await store.clearAll();
    expect(await readFile(keepPath, "utf8")).toBe("Important user work\n");

    // (c) sync() on conv-forged must NOT adopt "my-work" from the forged manifest; lays out in library/ instead.
    const target = await store.resolveTarget?.("conv-forged");
    expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
    await store.sync(
      "conv-forged",
      [{ relPath: "Docs/A.txt", contentKey: "a1", readContent: () => "Mirrored\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      target?.libraryDir,
      30_000,
    );
    expect(await readFile(keepPath, "utf8")).toBe("Important user work\n");
    expect(await readFile(join(forgedConv, CONVERSATION_LIBRARY_DIR, "Docs/A.txt"), "utf8")).toBe(
      "Mirrored\n",
    );

    // (d) Switch OFF idle sweep: keeps a forged manifest's folder untouched and logs 0 ambiguousOrphan warnings.
    const offConv = join(root, "conv-forged-off");
    await mkdir(join(offConv, "my-work"), { recursive: true });
    await writeFile(join(offConv, "my-work", "keep.txt"), "Off user work\n", "utf8");
    await writeFile(join(offConv, MANIFEST_FILE), forgedManifest, "utf8");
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
    await offAdapters.conversationFilesStore.evict?.({ nowMs: 40_000, idleMs: 1_000 });
    expect(await readFile(join(offConv, "my-work", "keep.txt"), "utf8")).toBe("Off user work\n");
    expect(
      offLog.warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(0);
  });

  it("box 5: with root known, a tampered saved record pointing at another conversation's User-owned library/ leaves it untouched across evict, clear, clearAll, and sync (both with ownFolder known and null)", async () => {
    // Part A: ownFolder known (through Core + store).
    const baseA = await makeTempDir("im-4392-six-box5a-");
    const rootA = join(baseA, "conversations");
    const stateFileA = join(baseA, "state.json");
    const logA = captureWarnings();

    const env = await setupCoreEnv(async () => ({ kind: "finished", reply: "Ok." }), {
      conversationsDir: rootA,
      stateFile: stateFileA,
      log: logA.log,
    });
    try {
      const folder = await env.core.createLibraryGroup({ name: "Box5", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Fact.md", "Box 5 fact."),
        folder.id,
      );
      const mindA = await env.core.createMind({ title: "Note A", folderId: folder.id });
      const sA = await env.core.askInNote({
        mindId: mindA.id,
        pairingId: env.pairing.id,
        words: "Lay out A.",
      });
      expect((await waitTurnEnded(env.core, sA, env.events)).state).toBe("landed");
      const convA = sA.kind === "started" ? sA.conversationId : "";
      expect(existsSync(join(rootA, convA, CONVERSATION_LIBRARY_DIR))).toBe(true);

      // Another conversation folder inside the SAME root holding the User's own library/mine.txt (no manifest, no INDEX.txt).
      const convBDir = join(rootA, "conv-b-user");
      const userLibB = join(convBDir, CONVERSATION_LIBRARY_DIR);
      await mkdir(userLibB, { recursive: true });
      await writeFile(join(userLibB, "mine.txt"), "User's own files in conv B\n", "utf8");

      const tamperToConvB = async () => {
        await writeFile(
          stateFileA,
          JSON.stringify({
            version: 1,
            conversations: {
              [convA]: {
                folder: convBDir,
                libraryDir: CONVERSATION_LIBRARY_DIR,
                fileCount: 1,
                totalBytes: 100,
                lastUsedAt: 1_000,
              },
            },
          }),
          "utf8",
        );
      };

      // (1) Idle sweep (evict): must NOT delete conv-b's User library/, logs once per folder, drops record after MAX_UNSAFE_RECORD_SKIPS.
      await tamperToConvB();
      const evictLog = captureWarnings();
      const evictStore = createConversationFilesStore({
        folderOf: (key) => join(rootA, key),
        conversationsRoot: () => rootA,
        stateFile: stateFileA,
        log: evictLog.log,
      });
      for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
        expect(await evictStore.evict?.({ nowMs: 100_000 + i * 1_000, idleMs: 1_000 })).toBe(0);
      }
      await evictStore.evict?.({
        nowMs: 100_000 + MAX_UNSAFE_RECORD_SKIPS * 1_000,
        idleMs: 1_000,
      });
      expect(await readFile(join(userLibB, "mine.txt"), "utf8")).toBe(
        "User's own files in conv B\n",
      );
      expect(
        evictLog.warnings.filter(
          (w) =>
            w.event === "agents.conversationFiles.skipUnsafeFolder" &&
            w.fields?.reason === "outside-expected",
        ),
      ).toHaveLength(1);
      expect(
        evictLog.warnings.filter((w) => w.event === "agents.conversationFiles.droppedUnsafeRecord"),
      ).toHaveLength(1);
      const afterEvictState = JSON.parse(await readFile(stateFileA, "utf8")) as {
        conversations: Record<string, unknown>;
      };
      expect(afterEvictState.conversations[convA]).toBeUndefined();

      // (2) sync (askInNote on convA) with tampered record pointing at convB: must NOT delete convB/library/mine.txt!
      await tamperToConvB();
      const syncStore = createConversationFilesStore({
        folderOf: (key) => join(rootA, key),
        conversationsRoot: () => rootA,
        stateFile: stateFileA,
        log: evictLog.log,
      });
      await syncStore.sync(
        convA,
        [{ relPath: "Docs/Fresh.txt", contentKey: "f1", readContent: () => "Fresh A\n" }],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        200_000,
      );
      expect(await readFile(join(userLibB, "mine.txt"), "utf8")).toBe(
        "User's own files in conv B\n",
      );

      // (3) clear(convA) with tampered record pointing at convB: keeps convB/library/mine.txt AND still clears convA's real library/!
      await tamperToConvB();
      const clearStore = createConversationFilesStore({
        folderOf: (key) => join(rootA, key),
        conversationsRoot: () => rootA,
        stateFile: stateFileA,
      });
      await expect(clearStore.clear(convA)).rejects.toThrow();
      expect(await readFile(join(userLibB, "mine.txt"), "utf8")).toBe(
        "User's own files in conv B\n",
      );
      expect(existsSync(join(rootA, convA, CONVERSATION_LIBRARY_DIR))).toBe(false);

      // (4) clearAll with tampered record pointing at convB: keeps convB/library/mine.txt untouched!
      await tamperToConvB();
      const clearAllStore = createConversationFilesStore({
        folderOf: (key) => join(rootA, key),
        conversationsRoot: () => rootA,
        stateFile: stateFileA,
      });
      await expect(clearAllStore.clearAll()).rejects.toThrow();
      expect(await readFile(join(userLibB, "mine.txt"), "utf8")).toBe(
        "User's own files in conv B\n",
      );
    } finally {
      await env.core.close();
    }

    // Part B: ownFolder === null (e.g. purged/unknown conversation key) with root known!
    const baseB = await makeTempDir("im-4392-six-box5b-");
    const rootB = join(baseB, "conversations");
    const stateFileB = join(baseB, "state.json");
    const convUserB = join(rootB, "conv-user-b");
    const convLegitOld = join(rootB, "conv-legit-old");
    await mkdir(join(convUserB, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(convUserB, CONVERSATION_LIBRARY_DIR, "mine.txt"),
      "User's own file when ownFolder is null\n",
      "utf8",
    );

    // Seed one legitimate mirrored folder whose conversation was later purged (folderOf returns null).
    const seedB = createConversationFilesStore({
      folderOf: (key) => join(rootB, key),
      conversationsRoot: () => rootB,
      stateFile: stateFileB,
    });
    await seedB.sync(
      "conv-legit-old",
      [{ relPath: "Docs/Old.txt", contentKey: "o1", readContent: () => "Old copy\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    // Add tampered record for purged key "conv-purged-a" pointing at convUserB (no manifest, no INDEX.txt).
    const stateB = JSON.parse(await readFile(stateFileB, "utf8")) as {
      version: 1;
      conversations: Record<string, unknown>;
    };
    stateB.conversations["conv-purged-a"] = {
      folder: convUserB,
      libraryDir: CONVERSATION_LIBRARY_DIR,
      fileCount: 1,
      totalBytes: 50,
      lastUsedAt: 1_000,
    };
    await writeFile(stateFileB, JSON.stringify(stateB), "utf8");

    const logB = captureWarnings();
    const storeNullOwn = createConversationFilesStore({
      folderOf: () => null,
      conversationsRoot: () => rootB,
      stateFile: stateFileB,
      log: logB.log,
    });

    // Evict clears the legitimate purged folder, spares convUserB/library/mine.txt, logs once, and drops tampered record after MAX_UNSAFE_RECORD_SKIPS.
    for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS; i += 1) {
      await storeNullOwn.evict?.({ nowMs: 100_000 + i * 1_000, idleMs: 1_000 });
    }
    expect(existsSync(join(convLegitOld, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(await readFile(join(convUserB, CONVERSATION_LIBRARY_DIR, "mine.txt"), "utf8")).toBe(
      "User's own file when ownFolder is null\n",
    );
    expect(
      logB.warnings.filter((w) => w.event === "agents.conversationFiles.skipUnsafeFolder"),
    ).toHaveLength(1);
    const finalB = JSON.parse(await readFile(stateFileB, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(finalB.conversations["conv-purged-a"]).toBeUndefined();
    expect(finalB.conversations["conv-legit-old"]).toBeUndefined();
  });

  it("box 6: records with unusable folder names never delete User folders, log once, and are pruned from state.json instead of staying forever", async () => {
    const base = await makeTempDir("im-4392-six-box6-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    // Create a User folder named "my-work" inside conv-non-candidate to ensure a tampered state record never deletes it.
    const nonCandConv = join(root, "conv-non-candidate");
    await mkdir(join(nonCandConv, "my-work"), { recursive: true });
    await writeFile(join(nonCandConv, "my-work", "keep.txt"), "Keep my-work\n", "utf8");

    // Create one legitimate active conversation so we verify valid records are preserved while unusable ones are pruned.
    const validConv = join(root, "conv-valid");
    const seed = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await seed.sync(
      "conv-valid",
      [{ relPath: "Docs/Valid.txt", contentKey: "v1", readContent: () => "Valid\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      50_000,
    );

    // Inject every kind of unusable record into state.json alongside conv-valid.
    const seeded = JSON.parse(await readFile(stateFile, "utf8")) as {
      version: 1;
      conversations: Record<string, unknown>;
    };
    Object.assign(seeded.conversations, {
      "conv-traversal": { folder: join(root, "conv-1"), libraryDir: "../escape", fileCount: 1 },
      "conv-slash": { folder: join(root, "conv-2"), libraryDir: "a/b", fileCount: 1 },
      "conv-empty-dir": { folder: join(root, "conv-3"), libraryDir: "", fileCount: 1 },
      "conv-dot": { folder: join(root, "conv-3b"), libraryDir: ".", fileCount: 1 },
      "conv-non-candidate": { folder: nonCandConv, libraryDir: "my-work", fileCount: 1 },
      "conv-empty-folder": { folder: "", libraryDir: CONVERSATION_LIBRARY_DIR, fileCount: 1 },
      "conv-relative": {
        folder: "relative/conv-5",
        libraryDir: CONVERSATION_LIBRARY_DIR,
        fileCount: 1,
      },
      "conv-nul": {
        folder: join(root, "conv-\0bad"),
        libraryDir: CONVERSATION_LIBRARY_DIR,
        fileCount: 1,
      },
      "conv-malformed": "not-an-object",
    });
    await writeFile(stateFile, JSON.stringify(seeded), "utf8");

    // First evict sweep: prunes all unusable entries from state.json, keeps conv-valid & my-work/keep.txt, logs once.
    const log1 = captureWarnings();
    const store1 = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
      log: log1.log,
    });
    expect(await store1.evict?.({ nowMs: 55_000, idleMs: 60_000 })).toBe(0);
    expect(await readFile(join(nonCandConv, "my-work", "keep.txt"), "utf8")).toBe("Keep my-work\n");
    expect(
      await readFile(join(validConv, CONVERSATION_LIBRARY_DIR, "Docs/Valid.txt"), "utf8"),
    ).toBe("Valid\n");
    expect(
      log1.warnings.filter(
        (w) =>
          w.event === "agents.conversationFiles.droppedUnsafeRecord" &&
          w.fields?.reason === "invalid-record",
      ),
    ).toHaveLength(1);
    const afterPrune = JSON.parse(await readFile(stateFile, "utf8")) as {
      version: 1;
      conversations: Record<string, unknown>;
    };
    expect(Object.keys(afterPrune.conversations)).toEqual(["conv-valid"]);

    // After restart, a fresh store sees a clean state.json and logs zero warnings.
    const log2 = captureWarnings();
    const store2 = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
      log: log2.log,
    });
    expect(await store2.evict?.({ nowMs: 56_000, idleMs: 60_000 })).toBe(0);
    expect(log2.warnings).toHaveLength(0);

    // Also verify clear() alone and clearAll() alone prune unusable entries when state.json has ONLY unusable entries.
    const onlyBadState = join(base, "only-bad-state.json");
    const writeOnlyBad = () =>
      writeFile(
        onlyBadState,
        JSON.stringify({
          version: 1,
          conversations: {
            "bad-key": { folder: join(root, "conv-x"), libraryDir: "../bad", fileCount: 1 },
          },
        }),
        "utf8",
      );

    await writeOnlyBad();
    const clearBadStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile: onlyBadState,
    });
    await clearBadStore.clear("bad-key");
    expect(JSON.parse(await readFile(onlyBadState, "utf8"))).toEqual({
      version: 1,
      conversations: {},
    });

    await writeOnlyBad();
    const clearAllBadStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile: onlyBadState,
    });
    await clearAllBadStore.clearAll();
    expect(JSON.parse(await readFile(onlyBadState, "utf8"))).toEqual({
      version: 1,
      conversations: {},
    });
  });

  it("box 7: after conversationsRoot moves, third clear/sweep removes verified old copy before dropping record, keeps failure visible when unverified or unreachable (one log line with folder id only), and clears when root moves back", async () => {
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    const base = await makeTempDir("im-4392-six-box7-");
    const oldRoot = join(base, "old-convs");
    const newRoot = join(base, "new-convs");
    const stateFile = join(base, "state.json");
    await mkdir(oldRoot, { recursive: true });
    await mkdir(newRoot, { recursive: true });

    const oldStore = createConversationFilesStore({
      folderOf: (key) => join(oldRoot, key),
      conversationsRoot: () => oldRoot,
      stateFile,
    });
    const sample = (relPath: string, body: string) => [
      { relPath, contentKey: `k:${relPath}:${body}`, readContent: () => body },
    ];

    // Seed four conversations under oldRoot.
    await oldStore.sync(
      "conv-verified",
      sample("Docs/V.txt", "Verified copy\n"),
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await oldStore.sync(
      "conv-not-ours",
      sample("Docs/N.txt", "Original copy\n"),
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await oldStore.sync(
      "conv-unreachable",
      sample("Docs/U.txt", "Unreachable copy\n"),
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await oldStore.sync(
      "conv-moved-back",
      sample("Docs/B.txt", "Moved back copy\n"),
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    // Case 7b: add an unlisted User file inside conv-not-ours/library/ so verifyManifestOwnsDir rejects it.
    await writeFile(
      join(oldRoot, "conv-not-ours", CONVERSATION_LIBRARY_DIR, "user-added.txt"),
      "User file in old place\n",
      "utf8",
    );

    // Case 7c: make conv-unreachable unreadable (EACCES when reading its manifest).
    const unreachableDir = join(oldRoot, "conv-unreachable");
    const canTestChmod = process.platform !== "win32" && !isRoot;
    if (canTestChmod) await chmod(unreachableDir, 0o000);

    try {
      let activeRoot = newRoot;
      const log = captureWarnings();
      const movedStore = createConversationFilesStore({
        folderOf: (key) => join(activeRoot, key),
        conversationsRoot: () => activeRoot,
        stateFile,
        log: log.log,
      });

      // Case 7a (reachable and verified): attempts 1..2 reject and keep copy/record; attempt 3 verifies,
      // removes oldRoot/conv-verified/library + manifest, and drops the record cleanly.
      for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
        await expect(movedStore.clear("conv-verified")).rejects.toThrow();
        expect(existsSync(join(oldRoot, "conv-verified", CONVERSATION_LIBRARY_DIR))).toBe(true);
      }
      await expect(movedStore.clear("conv-verified")).resolves.toBeUndefined();
      expect(existsSync(join(oldRoot, "conv-verified", CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(oldRoot, "conv-verified", MANIFEST_FILE))).toBe(false);

      // Case 7b (reachable, not ours): ALL attempts including >=3rd keep user-added.txt untouched,
      // keep the failure visible (reject), keep the record, and log ONE line naming no path beyond folderId.
      for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
        await expect(movedStore.clear("conv-not-ours")).rejects.toThrow();
      }
      expect(
        await readFile(
          join(oldRoot, "conv-not-ours", CONVERSATION_LIBRARY_DIR, "user-added.txt"),
          "utf8",
        ),
      ).toBe("User file in old place\n");
      const notOursWarns = log.warnings.filter(
        (w) =>
          w.event === "agents.conversationFiles.outsideRootUnverified" &&
          w.fields?.folderId === "conv-not-ours",
      );
      expect(notOursWarns).toHaveLength(1);
      expect(notOursWarns[0]?.fields?.reason).toBe("unverified");
      expect(JSON.stringify(notOursWarns[0]?.fields ?? {})).not.toContain(oldRoot);

      // Case 7c (not reachable): ALL attempts keep failure visible (reject), keep the record,
      // and log ONE line naming no path beyond folderId.
      if (canTestChmod) {
        for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
          await expect(movedStore.clear("conv-unreachable")).rejects.toThrow();
        }
        const unreachWarns = log.warnings.filter(
          (w) =>
            w.event === "agents.conversationFiles.outsideRootUnverified" &&
            w.fields?.folderId === "conv-unreachable",
        );
        expect(unreachWarns).toHaveLength(1);
        expect(unreachWarns[0]?.fields?.reason).toBe("unreachable");
        expect(JSON.stringify(unreachWarns[0]?.fields ?? {})).not.toContain(oldRoot);
      }

      // Case 7d (root moved back later): attempts 1..2 skip while moved, then root returns to oldRoot
      // and the next clear removes conv-moved-back normally.
      for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
        await expect(movedStore.clear("conv-moved-back")).rejects.toThrow();
      }
      expect(existsSync(join(oldRoot, "conv-moved-back", CONVERSATION_LIBRARY_DIR))).toBe(true);
      activeRoot = oldRoot;
      await expect(movedStore.clear("conv-moved-back")).resolves.toBeUndefined();
      expect(existsSync(join(oldRoot, "conv-moved-back", CONVERSATION_LIBRARY_DIR))).toBe(false);

      const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
        conversations: Record<string, unknown>;
      };
      expect(saved.conversations["conv-verified"]).toBeUndefined();
      expect(saved.conversations["conv-moved-back"]).toBeUndefined();
      expect(saved.conversations["conv-not-ours"]).toBeDefined();
      if (canTestChmod) expect(saved.conversations["conv-unreachable"]).toBeDefined();
    } finally {
      if (canTestChmod) await chmod(unreachableDir, 0o700).catch(() => undefined);
    }
  });

  it("box 8: damaged state file keeps its damaged mark on disk across another conversation's sync and restart until explicit clearAll", async () => {
    const base = await makeTempDir("im-4392-six-box8-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    const setup = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await setup.sync(
      "conv-a",
      [{ relPath: "Docs/A.txt", contentKey: "a1", readContent: () => "Copy A\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await setup.sync(
      "conv-b",
      [{ relPath: "Docs/B.txt", contentKey: "b1", readContent: () => "Copy B\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    // Damage the state file.
    await writeFile(stateFile, "{truncated-damage", "utf8");

    // First session after damage: conv-a syncs (rewriting state.json with valid JSON), MUST keep damaged: true.
    const session1 = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await session1.sync(
      "conv-a",
      [{ relPath: "Docs/A.txt", contentKey: "a2", readContent: () => "Updated A\n" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      2_000,
    );
    const savedAfterSync = JSON.parse(await readFile(stateFile, "utf8")) as {
      version: number;
      damaged?: true;
      conversations: Record<string, unknown>;
    };
    expect(savedAfterSync.damaged).toBe(true);
    expect(savedAfterSync.conversations["conv-a"]).toBeDefined();

    // Restart (session 2): idle sweep MUST still hold back unrecorded cleanup, sparing conv-b's copy!
    const session2 = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    expect(await session2.evict?.({ nowMs: 3_000, idleMs: 60_000 })).toBe(0);
    expect(
      await readFile(join(root, "conv-b", CONVERSATION_LIBRARY_DIR, "Docs/B.txt"), "utf8"),
    ).toBe("Copy B\n");

    // Explicit clearAll clears both folders and removes the damaged mark from state.json.
    await session2.clearAll();
    expect(existsSync(join(root, "conv-a", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(root, "conv-b", CONVERSATION_LIBRARY_DIR))).toBe(false);
    const afterClearAll = JSON.parse(await readFile(stateFile, "utf8")) as {
      version: number;
      damaged?: true;
      conversations: Record<string, unknown>;
    };
    expect(afterClearAll).toEqual({ version: 1, conversations: {} });
  });

  it("box 9: verifyManifestOwnsDir directly pins the candidate folder-name rule even when INDEX.txt and every file match on disk", async () => {
    const base = await makeTempDir("im-4392-six-box9-");
    const convDir = join(base, "conv-name-pin");
    const customDir = join(convDir, "my-work");
    await mkdir(customDir, { recursive: true });
    const indexPath = join(customDir, CONVERSATION_INDEX_FILE);
    const docPath = join(customDir, "note.txt");
    await writeFile(indexPath, `${CONVERSATION_INDEX_HEADER}\n`, "utf8");
    await writeFile(docPath, "Exact match\n", "utf8");
    const indexSt = await stat(indexPath, { bigint: true });
    const docSt = await stat(docPath, { bigint: true });

    const matchedManifest = {
      version: 1 as const,
      libraryDir: "my-work",
      index: {
        contentKey: "idx",
        size: Number(indexSt.size),
        mtimeNs: String(indexSt.mtimeNs),
        ctimeNs: String(indexSt.ctimeNs),
        ino: String(indexSt.ino),
      },
      files: {
        "note.txt": {
          contentKey: "doc",
          size: Number(docSt.size),
          mtimeNs: String(docSt.mtimeNs),
          ctimeNs: String(docSt.ctimeNs),
          ino: String(docSt.ino),
        },
      },
    };
    // Removing `if (!isCandidateMirroredDir(manifest.libraryDir)) return false;` in verifyManifestOwnsDir
    // makes this return true instead of false.
    expect(await verifyManifestOwnsDir(convDir, matchedManifest)).toBe(false);

    // Contrast: identical structure under a candidate folder name ("library") verifies true.
    const candDir = join(convDir, CONVERSATION_LIBRARY_DIR);
    await mkdir(candDir, { recursive: true });
    const candIdx = join(candDir, CONVERSATION_INDEX_FILE);
    const candDoc = join(candDir, "note.txt");
    await writeFile(candIdx, `${CONVERSATION_INDEX_HEADER}\n`, "utf8");
    await writeFile(candDoc, "Exact match\n", "utf8");
    const candIdxSt = await stat(candIdx, { bigint: true });
    const candDocSt = await stat(candDoc, { bigint: true });
    expect(
      await verifyManifestOwnsDir(convDir, {
        version: 1,
        libraryDir: CONVERSATION_LIBRARY_DIR,
        index: {
          contentKey: "idx",
          size: Number(candIdxSt.size),
          mtimeNs: String(candIdxSt.mtimeNs),
          ctimeNs: String(candIdxSt.ctimeNs),
          ino: String(candIdxSt.ino),
        },
        files: {
          "note.txt": {
            contentKey: "doc",
            size: Number(candDocSt.size),
            mtimeNs: String(candDocSt.mtimeNs),
            ctimeNs: String(candDocSt.ctimeNs),
            ino: String(candDocSt.ino),
          },
        },
      }),
    ).toBe(true);
  });
});
