import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteRequestStart, NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { plainDeck } from "../helpers/pptx";

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const CANVAS_HTML =
  "<!doctype html><html><body><h1>Harbour dashboard</h1><p>212,000</p></body></html>";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { text?: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as ToolResult;
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const tempFolders: string[] = [];

function makeRunner(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  folders: string,
): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    folder: async (key: string) => join(folders, key),
    choosesModes: () => false,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const folder = join(folders, request.conversation?.key ?? "");
      await mkdir(folder, { recursive: true });
      return act(await connectLegacyAgent(request.server), request, folder);
    },
  };
}

async function setup(act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>) {
  const folders = await realpath(await mkdtemp(join(tmpdir(), "ai-outputs-")));
  tempFolders.push(folders);
  const canvasRoot = await createTempDataFolder();
  tempFolders.push(canvasRoot);
  const canvasFiles = createCanvasFiles(join(canvasRoot, "Canvases"));
  const documents = await createSourceFolder();
  tempFolders.push(documents);
  const model = checkingModel({ [FERRY]: { verdict: "supported", quote: FERRY } }, []);
  const started = await startAgentsCore(
    model,
    {
      canvasFiles,
      ownAi: makeRunner(act, folders),
      paths: { documents },
    },
    { modelSetUp: false },
  );
  const { core } = started;
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const sources = await createSourceFolder();
  tempFolders.push(sources);
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
  ]);
  if (!report) throw new Error("Report was not added.");
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.setAgentsEnabled(true);
  const claude = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [harbour.id],
    propose: true,
  });
  const codex = await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [harbour.id],
    propose: true,
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const mind = await core.createMind({ title: "Harbour brief", folderId: harbour.id });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  const ended = async (count = 1) => {
    await vi.waitFor(() => {
      expect(turns.filter((event) => event.state !== "working").length).toBeGreaterThanOrEqual(
        count,
      );
    });
    return turns.filter((event) => event.state !== "working")[count - 1];
  };
  return { core, harbour, mind, claude, codex, ended };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

afterEach(async () => {
  while (tempFolders.length > 0) {
    const dir = tempFolders.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("AI outputs list through CoreApi", () => {
  it("starts empty and lists Note edits, created Notes, Canvases, Word files, handed files, and deleted Notes", async () => {
    let createdMindId = "";
    let canvasId = "";
    let wordFileId = "";
    let handedFileId = "";
    let changedEvents = 0;
    let actError: unknown = null;

    const { core, harbour, mind, claude, codex, ended } = await setup(
      async (agent, req, folder) => {
        try {
          req.progress?.({ kind: "model", model: "claude-sonnet-5-5" });
          const read = structured<{ version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: mind.id, named: true },
            }),
          );
          structured(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: mind.id,
                version: read.version,
                changes: [{ paragraph: "¶0+", text: FERRY }],
              },
            }),
          );
          const created = structured<{ mindId: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title: "Ferry summary",
                markdown: `# Ferry summary\n\n${FERRY}`,
                folderId: harbour.id,
              },
            }),
          );
          createdMindId = created.mindId;

          const published = structured<{ canvasId: string }>(
            await agent.callTool({
              name: "publish_canvas",
              arguments: {
                title: "Harbour dashboard",
                html: CANVAS_HTML,
                folderId: harbour.id,
              },
            }),
          );
          canvasId = published.canvasId;

          const saved = structured<{ fileId: string }>(
            await agent.callTool({
              name: "save_as_word",
              arguments: {
                mindId: createdMindId,
              },
            }),
          );
          wordFileId = saved.fileId;

          const deckPath = join(folder, "Board deck.pptx");
          await writeFile(deckPath, plainDeck([{ title: "Board deck" }, { lines: [FERRY] }]));
          const handed = structured<{ fileId: string }>(
            await agent.callTool({
              name: "hand_over_file",
              arguments: { path: deckPath },
            }),
          );
          handedFileId = handed.fileId;

          return {
            kind: "finished",
            reply: "Updated your brief and made the summary, page, Word file and deck.",
          };
        } catch (error) {
          actError = error;
          throw error;
        }
      },
    );

    core.on("aiOutputs.changed", () => {
      changedEvents += 1;
    });

    expect(await core.listAiOutputs()).toEqual([]);

    const start = await core.askInNote({
      mindId: mind.id,
      words: "Prepare the harbour package",
      pairingId: claude.pairing.id,
    });
    const conversationId = convOf(start);
    expect(conversationId).not.toBe("");
    const turn = await ended(1);
    if (actError) throw actError;
    expect(turn?.state).toBe("landed");
    expect(changedEvents).toBeGreaterThan(0);

    // A second program (Codex) publishes a Canvas outside a Note conversation.
    const codexAgent = await connectLegacyAgent(codex.launch);
    const codexCanvas = structured<{ canvasId: string }>(
      await codexAgent.callTool({
        name: "publish_canvas",
        arguments: {
          title: "Codex chart",
          html: "<!doctype html><html><body><p>Codex</p></body></html>",
          folderId: harbour.id,
        },
      }),
    );

    const listed = await core.listAiOutputs();
    const editedNote = listed.find((item) => item.kind === "note" && item.note?.mindId === mind.id);
    const madeNote = listed.find(
      (item) => item.kind === "note" && item.note?.mindId === createdMindId,
    );
    const claudeCanvasRow = listed.find(
      (item) => item.kind === "canvas" && item.canvas?.canvasId === canvasId,
    );
    const codexCanvasRow = listed.find(
      (item) => item.kind === "canvas" && item.canvas?.canvasId === codexCanvas.canvasId,
    );
    const wordRow = listed.find((item) => item.kind === "word" && item.file?.fileId === wordFileId);
    const handedRow = listed.find(
      (item) => item.kind === "file" && item.file?.fileId === handedFileId,
    );

    expect(editedNote).toMatchObject({
      kind: "note",
      name: "Harbour brief",
      program: "Claude Code",
      client: "claude-code",
      model: "claude-sonnet-5-5",
      deleted: false,
      conversation: {
        id: conversationId,
        mindId: mind.id,
      },
      note: {
        mindId: mind.id,
        created: false,
      },
    });
    expect(editedNote?.note?.firstBlockId).toBeTruthy();

    expect(madeNote).toMatchObject({
      kind: "note",
      name: "Ferry summary",
      program: "Claude Code",
      model: "claude-sonnet-5-5",
      deleted: false,
      conversation: { id: conversationId },
      note: { mindId: createdMindId, created: true },
    });

    expect(claudeCanvasRow).toMatchObject({
      kind: "canvas",
      name: "Harbour dashboard",
      program: "Claude Code",
      model: "claude-sonnet-5-5",
      deleted: false,
      conversation: { id: conversationId },
      canvas: { canvasId, version: 1 },
    });

    expect(codexCanvasRow).toMatchObject({
      kind: "canvas",
      name: "Codex chart",
      program: "Codex",
      client: "codex",
      conversation: null,
      deleted: false,
    });

    expect(wordRow).toMatchObject({
      kind: "word",
      program: "Claude Code",
      model: "claude-sonnet-5-5",
      deleted: false,
      conversation: { id: conversationId },
      file: { fileId: wordFileId, fileKind: "docx" },
    });
    expect(wordRow?.file?.documentId).toBeTruthy();
    expect(wordRow?.file?.size).toBeGreaterThan(0);

    expect(handedRow).toMatchObject({
      kind: "file",
      program: "Claude Code",
      model: "claude-sonnet-5-5",
      deleted: false,
      conversation: { id: conversationId },
      file: { fileId: handedFileId, fileKind: "pptx" },
    });
    expect(handedRow?.file?.documentId).toBeTruthy();
    expect(handedRow?.file?.size).toBeGreaterThan(0);

    // Renaming a Note updates its live row name.
    await core.renameMind(createdMindId, "Ferry executive summary");
    const afterRename = await core.listAiOutputs();
    expect(
      afterRename.find((item) => item.kind === "note" && item.note?.mindId === createdMindId)?.name,
    ).toBe("Ferry executive summary");

    // Deleting a Note keeps its row with deleted: true and its title snapshot; restoring clears deleted.
    await core.deleteMind(createdMindId);
    const afterDelete = await core.listAiOutputs();
    const deletedRow = afterDelete.find(
      (item) => item.kind === "note" && item.note?.mindId === createdMindId,
    );
    expect(deletedRow).toMatchObject({
      kind: "note",
      name: "Ferry summary",
      deleted: true,
    });

    await core.restore([{ kind: "mind", id: createdMindId }]);
    const afterRestore = await core.listAiOutputs();
    expect(
      afterRestore.find((item) => item.kind === "note" && item.note?.mindId === createdMindId),
    ).toMatchObject({
      name: "Ferry executive summary",
      deleted: false,
    });

    // Deleting the conversation removes its Note rows and detaches conversation links from Canvas/files.
    await core.deleteNoteConversation(conversationId);
    const afterConvDelete = await core.listAiOutputs();
    expect(afterConvDelete.filter((item) => item.kind === "note")).toEqual([]);
    expect(
      afterConvDelete.find((item) => item.kind === "canvas" && item.canvas?.canvasId === canvasId)
        ?.conversation,
    ).toBeNull();
    expect(
      afterConvDelete.find((item) => item.kind === "word" && item.file?.fileId === wordFileId)
        ?.conversation,
    ).toBeNull();
  }, 60_000);
});
