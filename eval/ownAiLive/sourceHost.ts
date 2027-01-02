import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import {
  type AgentClientId,
  type Core,
  createCore,
  type Keychain,
  type NoteDraftEvent,
  type NoteTurnEvent,
  type SpeakerSeparator,
} from "../../src/core";
import { agentSocketPath } from "../../src/core/agents";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { scriptedLocalServers } from "../../src/core/providers/localServers";
import { createFakeCrossEncoder } from "../../src/core/reranking/fake";
import {
  createChannelTranscriber,
  serveTranscriber,
  type TranscriberPort,
  type TranscriberRequest,
  type TranscriberResponse,
} from "../../src/core/transcription/channel";
import { createFakeSpeechEngine } from "../../src/core/transcription/fake";
import { createAgentSkillFiles } from "../../src/main/agentSkillFiles";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import type { ProgramSpec } from "./fixtures";
import type { LiveCoreHost, SpokenLine } from "./hostTypes";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CITATION_STYLES = fileURLToPath(new URL("../../resources/citation-styles", import.meta.url));
const BUILT_IN_SKILLS = fileURLToPath(new URL("../../resources/skills", import.meta.url));
const NO_MODEL_FILES = { baseUrl: "http://127.0.0.1/", files: [] } as const;
const NO_SPEAKER_FILES = { segmentation: NO_MODEL_FILES, embedding: NO_MODEL_FILES } as const;
/** Speech under the 1.5 s read while it goes on, each reading of which says a line: one line each. */
const SEEDED_SPEECH_MS = 500;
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
  enableSeededMeetings?: boolean;
  /** Seeded meetings of `spoken` lines end with their voices told apart, as the app's own do. */
  tellSpeakersApart?: boolean;
  workbookCellPageCap?: number;
  checkFirstDraw?: number;
  checkFirstDrawFirstSessionOnly?: boolean;
  scanScript?: FakeScanScript;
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
  let seededNowMs = Date.now();
  const seededLines: { lines: string[]; theirLines: string[] } = { lines: [], theirLines: [] };
  let seededVoices: readonly SpokenLine[] = [];
  const speakerSeparator: SpeakerSeparator | undefined = options.tellSpeakersApart
    ? {
        separate: async () =>
          seededVoices.flatMap(({ voice, startMs, endMs }) =>
            voice === "me" ? [] : [{ voice, startMs, endMs }],
          ),
      }
    : undefined;
  const fakeCapture = options.enableSeededMeetings
    ? createFakeCapture({ now: () => seededNowMs })
    : undefined;
  const fakeTranscriber = options.enableSeededMeetings
    ? createChannelTranscriber(() => {
        let open = true;
        let deliver: (request: TranscriberRequest) => void = () => {};
        const responses: ((response: TranscriberResponse) => void)[] = [];
        const exits: ((code: number | null) => void)[] = [];
        const port: TranscriberPort = {
          onRequest: (listener) => {
            deliver = listener;
          },
          respond: (response) =>
            setImmediate(() => {
              if (open) for (const listener of responses) listener(response);
            }),
        };
        serveTranscriber(
          async () =>
            createFakeSpeechEngine({
              lines: seededLines.lines,
              theirLines: seededLines.theirLines,
            }),
          port,
        );
        return {
          send: (request) =>
            setImmediate(() => {
              if (open) deliver(request);
            }),
          onResponse: (listener) => responses.push(listener),
          onExit: (listener) => exits.push(listener),
          stop: () => {
            open = false;
          },
        };
      })
    : undefined;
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
    ...(options.workbookCellPageCap !== undefined && {
      workbookCellPageCap: options.workbookCellPageCap,
    }),
    ...(options.checkFirstDraw !== undefined && {
      checkFirstDraw: options.checkFirstDraw,
    }),
    ...(options.checkFirstDrawFirstSessionOnly !== undefined && {
      checkFirstDrawFirstSessionOnly: options.checkFirstDrawFirstSessionOnly,
    }),
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi.folder?.(key) ?? null,
      conversationsRoot: () => conversationsDir,
      stateFile: join(dataDir, "conversation-files-dirs.json"),
    }),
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
    embedder: createFakeEmbedder(),
    embeddingModelSource: NO_MODEL_FILES,
    crossEncoder: createFakeCrossEncoder(),
    rerankingModelSource: NO_MODEL_FILES,
    ...(options.scanScript && {
      textRecognizer: createFakeTextRecognizer({ script: options.scanScript }),
      textRecognitionModelSource: NO_MODEL_FILES,
    }),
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
    canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [shimPath] },
      version: "0.0.0-live",
    },
    ownAi,
    ...(fakeCapture && { audioCapture: fakeCapture }),
    ...(fakeTranscriber && {
      transcriber: fakeTranscriber,
      transcriptionModelSource: { model: NO_MODEL_FILES, vad: NO_MODEL_FILES },
    }),
    ...(speakerSeparator && { speakerSeparator, speakerModelSource: NO_SPEAKER_FILES }),
    paths: {
      dataDir,
      home: appHome,
      documents: docsDir,
      builtInSkills: BUILT_IN_SKILLS,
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
    async addDocuments(paths, options) {
      const result = await core.addDocuments(paths, options);
      if (result.skipped.length > 0) {
        const detail = result.skipped.map((s) => `${s.path} (${s.reason})`).join(", ");
        throw new Error(`addDocuments skipped ${result.skipped.length} file(s): ${detail}`);
      }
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
    connectAgent: (input) => core.connectAgent(input),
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
    chooseNoteModel: (mindId, conversationId, model) =>
      core.chooseNoteModel(mindId, conversationId, model),
    setLanguage: async (language) => {
      await core.updateSettings({ user: { language } });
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
    async readFileCheckState(documentId) {
      return (await core.readCheckDoc({ kind: "file", documentId }))?.state ?? null;
    },
    applyMindUpdate: (mindId, update) => core.applyMindUpdate(mindId, update),
    async onNoteTurn(listener: (event: NoteTurnEvent) => void) {
      return core.on("agents.noteTurn", listener);
    },
    async onNoteDraft(listener: (event: NoteDraftEvent) => void) {
      return core.on("agents.noteDraft", listener);
    },
    searchPassages: (query, opts) => core.searchPassages(query, opts),
    checkItem: (input) => core.checkItem(input),
    readCheckDoc: (item) => core.readCheckDoc(item),
    askAgent: (input) => core.askAgent(input),
    stopItemCheck: (item) => core.stopItemCheck(item),
    checkSentences: (input) => core.checkSentences(input),
    async cancelCheck(requestId) {
      core.cancelCheck(requestId);
    },
    async onOwnCheck(listener) {
      return core.on("agents.ownCheck", listener);
    },
    async onOwnCheckProgress(listener) {
      return core.on("agents.ownCheckProgress", listener);
    },
    async onMindUpdate(listener) {
      return core.on("mind.update", listener);
    },
    listSkills: () => core.listSkills(),
    createSkill: (input) => core.createSkill(input),
    setMeetingWriteupTemplate: (meetingId, templateId) =>
      core.setMeetingWriteupTemplate(meetingId, templateId),
    async seedStoppedMeeting(input) {
      const { folderId, inTurn, spoken } = input;
      if (!fakeCapture) throw new Error("sourceHost was opened without enableSeededMeetings.");
      const saying = (mine: boolean) =>
        spoken?.filter((line) => (line.voice === "me") === mine).map((line) => line.text);
      // A room is recorded by the microphone alone: every voice is on it, and none is the User's.
      const room = spoken?.every((line) => line.voice !== "me") ?? false;
      const lines = (room ? saying(false) : saying(true)) ?? input.lines;
      const theirLines = room ? [] : (saying(false) ?? input.theirLines);
      seededVoices = spoken ?? [];
      seededLines.lines = [...lines];
      seededLines.theirLines = [...(theirLines ?? lines)];
      await core.updateSettings({
        device: { meetingNoticeAccepted: true, transcriptionRoute: "local" },
      });
      const created = await core.createMeeting({ folderId });
      await core.startMeeting({ meetingId: created.id, systemAudio: !room });
      const micCount = lines.length;
      const theirCount = theirLines?.length ?? 0;
      const targetLines = micCount + theirCount;
      const deadline = Date.now() + 30_000 + (inTurn || spoken ? 150 * targetLines : 0);
      while (Date.now() < deadline) {
        const current = (await core.listMeetings()).find((m) => m.id === created.id);
        if (current?.transcript?.state === "live") break;
        await new Promise<void>((r) => setTimeout(r, 25));
      }
      if (spoken) {
        let saidMs = 0;
        const heard = async (wanted: number) => {
          let before = -1;
          for (let since = Date.now(); ; ) {
            const now = (await core.listMeetings()).find((m) => m.id === created.id)?.transcript;
            const count = now?.lines ?? 0;
            if (count >= wanted) return;
            if (count !== before) since = Date.now();
            else if (Date.now() - since > 15_000) {
              throw new Error(
                `The seeded call's line ${count + 1} of ${targetLines} never came: “${spoken[count]?.text}” (${now?.state})`,
              );
            }
            before = count;
            await new Promise<void>((r) => setTimeout(r, 5));
          }
        };
        const push = (side: "microphone" | "system" | null, untilMs: number) => {
          while (saidMs < untilMs) {
            const ms = Math.min(500, untilMs - saidMs);
            saidMs += ms;
            seededNowMs += ms;
            fakeCapture.push("microphone", ms, side !== "microphone");
            if (!room) fakeCapture.push("system", ms, side !== "system");
          }
        };
        for (const [index, line] of spoken.entries()) {
          push(null, line.startMs);
          // Audio far ahead of the live text stops it (BEHIND_MS).
          await heard(index);
          push(
            room || line.voice === "me" ? "microphone" : "system",
            line.startMs + SEEDED_SPEECH_MS,
          );
          push(null, line.endMs);
        }
        push(null, saidMs + 1000);
        await heard(targetLines);
      }
      if (inTurn) {
        for (let index = 0; index < targetLines; index += 1) {
          const speaking = index % 2 === 0 && index / 2 < micCount ? "microphone" : "system";
          const listening = speaking === "microphone" ? "system" : "microphone";
          // Half a second of speech, then the half second of quiet that ends a stretch: one line.
          for (const quiet of [false, true]) {
            seededNowMs += 500;
            fakeCapture.push(speaking, 500, quiet);
            fakeCapture.push(listening, 500, true);
          }
          // Audio far ahead of the live text stops it (BEHIND_MS): let it catch up every 10 lines.
          if (index % 10 === 9) {
            while (Date.now() < deadline) {
              const current = (await core.listMeetings()).find((m) => m.id === created.id);
              if ((current?.transcript?.lines ?? 0) >= index - 9) break;
              await new Promise<void>((r) => setTimeout(r, 20));
            }
          }
        }
      }
      let micPushed = inTurn || spoken ? micCount : 0;
      let theirPushed = inTurn || spoken ? theirCount : 0;
      while (Date.now() < deadline) {
        const current = (await core.listMeetings()).find((m) => m.id === created.id);
        if ((current?.transcript?.lines ?? 0) >= targetLines) break;
        if (micPushed < micCount) {
          for (let step = 0; step < 5; step += 1) {
            seededNowMs += 500;
            fakeCapture.push("microphone", 500);
          }
          micPushed += 1;
        }
        if (theirPushed < theirCount) {
          for (let step = 0; step < 5; step += 1) {
            seededNowMs += 500;
            fakeCapture.push("system", 500);
          }
          theirPushed += 1;
        }
        if (micPushed >= micCount && theirPushed >= theirCount) {
          seededNowMs += 500;
          // Quiet after the last line ends it without saying another one.
          fakeCapture.push("microphone", 500, inTurn || spoken !== undefined);
          if (inTurn || spoken) fakeCapture.push("system", 500, true);
        }
        await new Promise<void>((r) => setTimeout(r, 40));
      }
      await core.stopMeeting(created.id);
      let transcriptDocumentId = "";
      const savedBy = Math.max(deadline, Date.now() + 60_000);
      while (Date.now() < savedBy) {
        const current = (await core.listMeetings()).find((m) => m.id === created.id);
        if (
          current?.transcript?.state === "saved" &&
          current.transcript.documentId &&
          !current.transcript.separating &&
          current.fill?.state !== "waiting" &&
          current.fill?.state !== "filling"
        ) {
          transcriptDocumentId = current.transcript.documentId;
          break;
        }
        await new Promise<void>((r) => setTimeout(r, 50));
      }
      if (!transcriptDocumentId) {
        const last = (await core.listMeetings()).find((m) => m.id === created.id);
        throw new Error(
          `Timed out waiting for seeded meeting ${created.id} transcript to save: ${JSON.stringify({ transcript: last?.transcript, fill: last?.fill })}`,
        );
      }
      while (Date.now() < deadline) {
        const doc = (await core.listDocuments()).find((each) => each.id === transcriptDocumentId);
        if (doc?.status === "ready") break;
        await new Promise<void>((r) => setTimeout(r, 50));
      }
      return { meetingId: created.id, mindId: created.mindId, transcriptDocumentId };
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
