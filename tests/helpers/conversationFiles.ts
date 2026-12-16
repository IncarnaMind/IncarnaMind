import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { createTempDataFolder, NO_MODEL_FILES } from "./core";
import { addAndProcess, createSourceFolder } from "./documents";

/** A core whose Note conversations get their reachable Documents and other Notes as files (#4392). */
export const collectDescriptions = (value: unknown, out: string[] = []): string[] => {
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

export interface Agent {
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

export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

export const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

export const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

export function makeRunner(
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

export async function waitTurnEnded(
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

export async function setupCoreWithFiles(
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

export async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}
