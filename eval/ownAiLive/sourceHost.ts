import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import {
  type AgentClientId,
  type Core,
  createCore,
  type Keychain,
  type NoteTurnEvent,
} from "../../src/core";
import { agentSocketPath } from "../../src/core/agents";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { scriptedLocalServers } from "../../src/core/providers/localServers";
import { createFakeCrossEncoder } from "../../src/core/reranking/fake";
import { createAgentSkillFiles } from "../../src/main/agentSkillFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import type { ProgramSpec } from "./fixtures";
import type { LiveCoreHost } from "./hostTypes";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CITATION_STYLES = fileURLToPath(new URL("../../resources/citation-styles", import.meta.url));
const NO_MODEL_FILES = { baseUrl: "http://127.0.0.1/", files: [] } as const;
const NOWHERE = "http://127.0.0.1:9";

const LOCAL_FETCH: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return url.hostname === "127.0.0.1"
    ? fetch(input, init)
    : Promise.reject(new TypeError(`Live eval reaches no model host: ${url.host}.`));
};

function createMemoryKeychain(): Keychain {
  const secrets = new Map<string, string>();
  return {
    protection: () => "os",
    allowPlainText: () => undefined,
    get: async (name) => secrets.get(name) ?? null,
    set: async (name, secret) => {
      secrets.set(name, secret);
    },
    delete: async (name) => {
      secrets.delete(name);
    },
  };
}

async function buildAgentShimBundle(dataDir: string): Promise<string> {
  const outFile = join(dataDir, "agentShim.cjs");
  await esbuild({
    entryPoints: [join(REPO_ROOT, "src/main/agentShim.ts")],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    logLevel: "warning",
  });
  return outFile;
}

export interface SourceHostOptions {
  spec: ProgramSpec;
  dataDir: string;
  appHome: string;
  tapCommand: string;
  timeoutMs: number;
}

export async function openSourceHost(options: SourceHostOptions): Promise<LiveCoreHost> {
  const { spec, dataDir, appHome, tapCommand, timeoutMs } = options;
  const conversationsDir = join(dataDir, "conversations");
  const tempDir = join(dataDir, "tmp");
  const docsDir = join(dataDir, "Documents");
  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(appHome, { recursive: true }),
    mkdir(conversationsDir, { recursive: true }),
    mkdir(tempDir, { recursive: true }),
    mkdir(docsDir, { recursive: true }),
  ]);

  // Isolate IncarnaMind itself from the caller's real HOME; wireTap.mjs passes --home ONLY to the target program.
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = appHome;
  if (process.platform === "win32") process.env.USERPROFILE = appHome;

  const shimPath = await buildAgentShimBundle(dataDir);
  const ownAiOptions: Record<string, unknown> = {
    conversations: conversationsDir,
    runMs: timeoutMs,
    stallMs: timeoutMs,
    acpScratchRoot: tempDir,
  };
  if (spec.ownAiOptionKey) {
    ownAiOptions[spec.ownAiOptionKey] = tapCommand;
  }

  const ownAi = createOwnAi(ownAiOptions as Parameters<typeof createOwnAi>[0]);
  const traceLog = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  const core: Core = createCore({
    build: "tests",
    requestTraces: createRequestTraceStore(dataDir, traceLog),
    traceAllOwnAiPrograms: true,
    systemLanguages: () => ["en-US"],
    systemUserName: () => "Live Eval",
    keychain: createMemoryKeychain(),
    browser: {
      open: async () => {
        throw new Error("Live eval never opens a browser.");
      },
    },
    processes: {
      spawn: async () => {
        throw new Error("Live eval does not use CoreAdapters.processes.");
      },
    },
    createChatModel: () => {
      throw new Error("Live eval uses the User's own AI, not built-in chat models.");
    },
    localServers: scriptedLocalServers(),
    ollamaModels: {
      describe: async () => null,
      loaded: async () => null,
      running: async () => false,
    },
    localModels: async () => [],
    embedder: createFakeEmbedder(),
    embeddingModelSource: NO_MODEL_FILES,
    crossEncoder: createFakeCrossEncoder(),
    rerankingModelSource: NO_MODEL_FILES,
    modelDownloads: { fetch: LOCAL_FETCH, copies: {} },
    sourceProviders: {
      openalex: NOWHERE,
      arxiv: NOWHERE,
      pubmed: NOWHERE,
      crossref: NOWHERE,
      openfda: NOWHERE,
      dailymed: NOWHERE,
      clinicaltrials: NOWHERE,
      ecfr: NOWHERE,
      govinfo: NOWHERE,
    },
    web: {
      resolve: async (host) => {
        throw new Error(`Live eval reaches no web host: ${host}.`);
      },
    },
    agentSkillFiles: createAgentSkillFiles(),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [shimPath] },
      version: "0.0.0-live",
    },
    ownAi,
    paths: {
      dataDir,
      home: appHome,
      documents: docsDir,
      citationStyles: CITATION_STYLES,
      tempDir,
    },
    linkedFolders: {
      settleMs: 30,
      retryMs: 300,
    },
  });

  const dynamicCore = core as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;

  return {
    async addDocuments(paths) {
      const result = await core.addDocuments(paths);
      return result.documents.map((doc) => doc.id);
    },
    addLinkedFolder: (path) => core.addLinkedFolder(path),
    listDocuments: () => core.listDocuments(),
    readDocumentText: (documentId) => core.readDocumentText(documentId),
    recheckCitation: (input) => core.recheckCitation(input),
    async createFolder(name) {
      const folder = await core.createLibraryGroup({ name, description: "Northwind live eval" });
      return folder.id;
    },
    async assignDocumentGroup(documentId, folderId) {
      await core.assignDocumentGroup(documentId, folderId);
    },
    async setAgentsEnabled(enabled) {
      await core.setAgentsEnabled(enabled);
    },
    async setOwnAiProgram(client: AgentClientId, enabled: boolean) {
      await core.setOwnAiProgram(client, enabled);
    },
    async setCustomAcpCommand(command: string) {
      const fn = dynamicCore.setCustomAcpCommand;
      if (typeof fn !== "function") {
        throw new Error(
          "This branch does not define core.setCustomAcpCommand yet; run against the custom-acp PR or after it merges.",
        );
      }
      await fn(command);
    },
    listNoteAgents: (mindId) => core.listNoteAgents(mindId),
    noteModels: (mindId, conversationId) => core.noteModels(mindId, conversationId),
    async createMind(title, folderId, scope) {
      const mind = await core.createMind({
        title,
        folderId,
        ...(scope ? { scope } : {}),
      });
      return mind.id;
    },
    chooseNoteMode: (mindId, conversationId, mode) =>
      core.chooseNoteMode(mindId, conversationId, mode),
    askInNote: (input) => core.askInNote(input),
    stopInNote: (conversationIdOrMindId) => core.stopInNote(conversationIdOrMindId),
    answerInNote: (conversationId, questionId, answer) =>
      core.answerInNote(conversationId, questionId, answer),
    noteTurnNow: (conversationId) => core.noteTurnNow(conversationId),
    async readMindSnapshot(mindId) {
      const snapshots = await core.readMindContents([mindId]);
      return snapshots[0] ?? null;
    },
    applyMindUpdate: (mindId, update) => core.applyMindUpdate(mindId, update),
    async onNoteTurn(listener: (event: NoteTurnEvent) => void) {
      return core.on("agents.noteTurn", listener);
    },
    searchPassages: (query, opts) => core.searchPassages(query, opts),
    checkItem: (input) => core.checkItem(input),
    checkSentences: (input) => core.checkSentences(input),
    async cancelCheck(requestId) {
      core.cancelCheck(requestId);
    },
    async onOwnCheck(listener) {
      return core.on("agents.ownCheck", listener);
    },
    async close() {
      try {
        await core.close();
      } finally {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        if (process.platform === "win32") {
          if (previousUserProfile === undefined) delete process.env.USERPROFILE;
          else process.env.USERPROFILE = previousUserProfile;
        }
      }
    },
  };
}
