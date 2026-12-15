import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { _electron as electron } from "@playwright/test";
import type {
  AgentClientId,
  AgentPairing,
  Document,
  MindContentSnapshot,
  NoteAnswer,
  NoteDraftEvent,
  NoteModels,
  NoteRequestInput,
  NoteRequestStart,
  NoteTurnEvent,
  OwnAiCheckEnd,
} from "../../src/core/api";
import type { ProgramSpec } from "./fixtures";
import type { LiveCoreHost } from "./hostTypes";

export interface AppHostOptions {
  appPath: string;
  spec: ProgramSpec;
  dataDir: string;
  appHome: string;
  tapBinDir: string;
  tapCommand: string;
  conversationFiles?: boolean;
}

interface ResolvedLaunch {
  executablePath?: string;
  entryArgs: string[];
}

async function resolveAppTarget(appPath: string): Promise<ResolvedLaunch> {
  const full = resolve(appPath);
  const info = await stat(full);
  if (info.isDirectory()) {
    // macOS .app bundle
    if (full.endsWith(".app")) {
      const macosDir = join(full, "Contents", "MacOS");
      const entries = await readdir(macosDir);
      const preferred =
        entries.find((name) => name === "IncarnaMind") ??
        entries.find((name) => !name.startsWith("."));
      if (!preferred) throw new Error(`No executable found inside ${macosDir}`);
      return { executablePath: join(macosDir, preferred), entryArgs: [] };
    }
    // Built Electron directory: repo root (`out/main/index.js`) or `out/` directly.
    if (existsSync(join(full, "out/main/index.js"))) {
      return { entryArgs: [full] };
    }
    const outMain = join(full, "main/index.js");
    if (existsSync(outMain)) {
      const parent = dirname(full);
      if (basename(full) === "out" && existsSync(join(parent, "package.json"))) {
        return { entryArgs: [parent] };
      }
      return { entryArgs: [outMain] };
    }
    throw new Error(`Unsupported app directory: ${full}`);
  }
  return { executablePath: full, entryArgs: [] };
}

export async function openAppHost(options: AppHostOptions): Promise<LiveCoreHost> {
  const { appPath, spec, dataDir, appHome, tapBinDir, tapCommand } = options;
  await Promise.all([mkdir(dataDir, { recursive: true }), mkdir(appHome, { recursive: true })]);

  const target = await resolveAppTarget(appPath);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.HOME = appHome;
  const appDirOverrides: Record<string, string> = {
    XDG_CONFIG_HOME: join(appHome, ".config"),
    XDG_DATA_HOME: join(appHome, ".local", "share"),
    XDG_CACHE_HOME: join(appHome, ".cache"),
  };
  if (process.platform === "win32") {
    env.USERPROFILE = appHome;
    appDirOverrides.APPDATA = join(appHome, "AppData", "Roaming");
    appDirOverrides.LOCALAPPDATA = join(appHome, "AppData", "Local");
  }
  const restoreDirEnv: Record<string, { from: string; to: string | null }> = {};
  for (const [key, isolated] of Object.entries(appDirOverrides)) {
    restoreDirEnv[key] = { from: isolated, to: process.env[key] ?? null };
    env[key] = isolated;
  }
  env.INCARNAMIND_LIVE_TAP_RESTORE_DIR_ENV = JSON.stringify(restoreDirEnv);
  // Bypass login-shell PATH rewrites (e.g. macOS path_helper) so packaged builds resolve tapBinDir first.
  if (process.platform !== "win32") env.SHELL = "/usr/bin/false";
  env.PATH = `${tapBinDir}${delimiter}${env.PATH ?? ""}`;
  env.INCARNAMIND_DATA_DIR = dataDir;
  env.INCARNAMIND_TEST_NO_FOCUS = "1";
  env.INCARNAMIND_LIVE_TAP_MODE = "note";
  if (spec.testEnvVar) {
    env[spec.testEnvVar] = tapCommand;
  }
  if (options.conversationFiles) {
    env.INCARNAMIND_CONVERSATION_FILES = "1";
  }

  const app = await electron.launch({
    ...(target.executablePath ? { executablePath: target.executablePath } : {}),
    args: [
      "--use-mock-keychain",
      ...(options.conversationFiles ? ["--conversation-files"] : []),
      ...target.entryArgs,
    ],
    env,
  });

  const listeners = new Set<(event: NoteTurnEvent) => void>();
  const draftListeners = new Set<(event: NoteDraftEvent) => void>();
  const ownCheckListeners = new Set<(end: OwnAiCheckEnd) => void>();
  let page: Awaited<ReturnType<typeof app.firstWindow>>;
  try {
    page = await app.firstWindow();
    await page.waitForFunction(
      () => Boolean((globalThis as unknown as { incarnamind?: unknown }).incarnamind),
      { timeout: 60_000 },
    );
    await page.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: { getSettings(): Promise<unknown> } })
        .incarnamind;
      await bridge.getSettings();
    });

    await page.exposeFunction("__incarnamindLiveNoteTurn", (event: NoteTurnEvent) => {
      for (const listener of listeners) listener(event);
    });
    await page.exposeFunction("__incarnamindLiveNoteDraft", (event: NoteDraftEvent) => {
      for (const listener of draftListeners) listener(event);
    });
    await page.exposeFunction("__incarnamindLiveOwnCheck", (end: OwnAiCheckEnd) => {
      for (const listener of ownCheckListeners) listener(end);
    });
    await page.evaluate(() => {
      const win = globalThis as unknown as {
        incarnamind: { on(name: string, fn: (payload: unknown) => void): () => void };
        __incarnamindLiveNoteTurn: (payload: unknown) => void;
        __incarnamindLiveNoteDraft: (payload: unknown) => void;
        __incarnamindLiveOwnCheck: (payload: unknown) => void;
      };
      win.incarnamind.on("agents.noteTurn", (payload) => {
        win.__incarnamindLiveNoteTurn(payload);
      });
      win.incarnamind.on("agents.noteDraft", (payload) => {
        win.__incarnamindLiveNoteDraft(payload);
      });
      win.incarnamind.on("agents.ownCheck", (payload) => {
        win.__incarnamindLiveOwnCheck(payload);
      });
    });
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }

  async function callBridge<T>(method: string, args: unknown[] = []): Promise<T> {
    return page.evaluate(
      async ({ m, a }) => {
        const bridge = (
          globalThis as unknown as {
            incarnamind: Record<string, (...params: unknown[]) => Promise<unknown>>;
          }
        ).incarnamind;
        const fn = bridge[m];
        if (typeof fn !== "function") {
          throw new Error(`window.incarnamind.${m} is not available in this build.`);
        }
        return fn(...a);
      },
      { m: method, a: args },
    ) as Promise<T>;
  }

  return {
    async addDocuments(paths, options) {
      const result = await callBridge<{
        documents: { id: string }[];
        skipped?: { path: string; reason: string }[];
      }>("addDocuments", options ? [paths, options] : [paths]);
      const skipped = result.skipped ?? [];
      if (skipped.length > 0) {
        const detail = skipped.map((s) => `${s.path} (${s.reason})`).join(", ");
        throw new Error(`addDocuments skipped ${skipped.length} file(s): ${detail}`);
      }
      return result.documents.map((doc) => doc.id);
    },
    addLinkedFolder: (path) => callBridge("addLinkedFolder", [path]),
    listDocuments: () => callBridge<Document[]>("listDocuments"),
    readDocumentText: (documentId) => callBridge("readDocumentText", [documentId]),
    recheckCitation: (input) => callBridge("recheckCitation", [input]),
    async createFolder(name) {
      const folder = await callBridge<{ id: string }>("createLibraryGroup", [
        { name, description: "Northwind live eval" },
      ]);
      return folder.id;
    },
    assignDocumentGroup: (documentId, folderId) =>
      callBridge<void>("assignDocumentGroup", [documentId, folderId]),
    async setAgentsEnabled(enabled) {
      await callBridge<unknown>("setAgentsEnabled", [enabled]);
    },
    async setOwnAiProgram(client: AgentClientId, enabled: boolean) {
      await callBridge<unknown>("setOwnAiProgram", [client, enabled]);
    },
    async setCustomAcpCommand(command: string) {
      const res = await callBridge<{ result?: { kind?: string; reason?: string } }>(
        "setCustomAcpCommand",
        [command],
      );
      if (res?.result?.kind && res.result.kind !== "ready" && res.result.kind !== "cleared") {
        throw new Error(
          `setCustomAcpCommand failed: kind=${res.result.kind}${res.result.reason ? ` (${res.result.reason})` : ""}`,
        );
      }
    },
    listNoteAgents: (mindId) => callBridge<AgentPairing[]>("listNoteAgents", [mindId]),
    noteModels: (mindId, conversationId) =>
      callBridge<NoteModels>("noteModels", [mindId, conversationId ?? null]),
    async createMind(title, folderId, scope) {
      const mind = await callBridge<{ id: string }>("createMind", [
        { title, folderId, ...(scope ? { scope } : {}) },
      ]);
      return mind.id;
    },
    chooseNoteModel: (mindId, conversationId, model) =>
      callBridge<void>("chooseNoteModel", [mindId, conversationId, model]),
    setLanguage: (language) => callBridge<void>("updateSettings", [{ user: { language } }]),
    chooseNoteMode: (mindId, conversationId, mode) =>
      callBridge<void>("chooseNoteMode", [mindId, conversationId, mode]),
    askInNote: (input: NoteRequestInput) => callBridge<NoteRequestStart>("askInNote", [input]),
    stopInNote: (conversationIdOrMindId: string) =>
      callBridge<void>("stopInNote", [conversationIdOrMindId]),
    answerInNote: (conversationId: string, questionId: string, answer: NoteAnswer) =>
      callBridge<void>("answerInNote", [conversationId, questionId, answer]),
    noteTurnNow: (conversationId: string) =>
      callBridge<NoteTurnEvent | null>("noteTurnNow", [conversationId]),
    async readMindSnapshot(mindId: string): Promise<MindContentSnapshot | null> {
      const serialized = await page.evaluate(async (id) => {
        const bridge = (
          globalThis as unknown as {
            incarnamind: { readMindContents(ids: string[]): Promise<MindContentSnapshot[]> };
          }
        ).incarnamind;
        const list = await bridge.readMindContents([id]);
        const first = list[0];
        if (!first) return null;
        return {
          ...first,
          state: Array.from(first.state),
        };
      }, mindId);
      if (!serialized) return null;
      return {
        ...serialized,
        state: Uint8Array.from(serialized.state),
      };
    },
    async readFileCheckState(documentId: string): Promise<Uint8Array | null> {
      const state = await page.evaluate(async (id) => {
        const bridge = (
          globalThis as unknown as {
            incarnamind: {
              readCheckDoc(item: {
                kind: "file";
                documentId: string;
              }): Promise<{ state: Uint8Array } | null>;
            };
          }
        ).incarnamind;
        const doc = await bridge.readCheckDoc({ kind: "file", documentId: id });
        return doc ? Array.from(doc.state) : null;
      }, documentId);
      return state ? Uint8Array.from(state) : null;
    },
    async applyMindUpdate(mindId: string, update: Uint8Array): Promise<void> {
      await page.evaluate(
        async ({ id, bytes }) => {
          const bridge = (
            globalThis as unknown as {
              incarnamind: { applyMindUpdate(mindId: string, data: Uint8Array): Promise<void> };
            }
          ).incarnamind;
          await bridge.applyMindUpdate(id, Uint8Array.from(bytes));
        },
        { id: mindId, bytes: Array.from(update) },
      );
    },
    async onNoteTurn(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async onNoteDraft(listener) {
      draftListeners.add(listener);
      return () => {
        draftListeners.delete(listener);
      };
    },
    searchPassages: (query, opts) => callBridge("searchPassages", [query, opts]),
    checkItem: (input) => callBridge("checkItem", [input]),
    checkSentences: (input) => callBridge("checkSentences", [input]),
    cancelCheck: (requestId) => callBridge("cancelCheck", [requestId]),
    async onOwnCheck(listener) {
      ownCheckListeners.add(listener);
      return () => {
        ownCheckListeners.delete(listener);
      };
    },
    async close() {
      await app.close();
    },
  };
}
