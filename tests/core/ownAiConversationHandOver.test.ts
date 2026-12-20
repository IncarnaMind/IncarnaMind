/**
 * `hand_over_file` from a Note's conversation (#3653, #3963):
 * - All supported kinds (.pptx, .xlsx, .docx, .pdf, case-insensitive) reach the Library with
 *   structured `handed` metadata on the turn's `NoteStep`.
 * - Path containment, symlinks, `..` traversal, unsupported kinds, >50 MB, and read-only pairings
 *   are refused with zero Library side effects.
 * - A workbook over the 1,000 typed-in number limit keeps its Document, creates no check Note
 *   (`mindId: null`), and carries plain-words `why` on both the Tool answer and `NoteStep.handed`.
 * - Polling same bytes, upgrading to v2, duplicate bytes at another path, and post-hand-over disk
 *   edit/delete immutability all hold.
 * - Stop and run time/size limits during `hand_over_file` (before import, during import, during
 *   check, and during v2) roll back via `done.undo()` leaving zero orphans in the Library; a file
 *   handed over before the limit stays and is shown on the failed turn.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { MAX_HANDED_BYTES } from "../../src/core/agents/handedFiles";
import type { NoteRequestStart, NoteStep, NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply, isCheckRun, type Plan } from "../helpers/checks";
import { createTempDataFolder, saveProviderUnasked } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { scriptedModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { paragraph, wordFile } from "../helpers/word";

const importHook = vi.hoisted(() => ({
  onRename: null as ((to: string) => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const rename = (async (...args: Parameters<typeof real.rename>) => {
    const to = String(args[1]);
    if (importHook.onRename && to.includes("Handed files")) {
      await importHook.onRename(to);
    }
    return real.rename(...args);
  }) as typeof real.rename;
  return { ...real, rename };
});

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const FERRY_WRONG = "The ferry carried 999,000 passengers in 2025.";
const FERRY_MORE = "The ferry ran 410 sailings in 2025.";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Gate {
  shut: Promise<void>;
  open(): void;
  at: Promise<void>;
  reached(): void;
}

function gate(): Gate {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open: () => open(), at, reached: () => reached() };
}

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

const refusal = (result: unknown): string => {
  const { isError, content } = result as ToolResult;
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const handedStepsOf = (turn: NoteTurnEvent | undefined) =>
  (turn?.steps ?? []).filter(
    (step): step is Extract<NoteStep, { kind: "call" }> =>
      step.kind === "call" && step.tool === "hand_over_file",
  );

function smallWorkbook(value = 212000): Buffer {
  const book = new WorkbookBuilder();
  book
    .sheet("Summary")
    .text("A1", "Metric")
    .text("B1", "2025")
    .text("A2", "Passengers")
    .number("B2", value);
  return book.xlsx();
}

function largeWorkbook(typedNumbers: number): Buffer {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Data");
  sheet.text("A1", "Row").text("B1", "Value");
  for (let row = 2; row <= typedNumbers + 1; row += 1) {
    sheet.text(`A${row}`, `R${row}`).number(`B${row}`, row);
  }
  return book.xlsx();
}

function makeRunner(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  folders: string,
) {
  const adapter: OwnAiRunner = {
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
  return adapter;
}

async function setup(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  {
    client = "claude-code",
    readOnly = false,
    checkAssistantWrites = false,
    modelSetUp,
    addSourceDocument = true,
    blockDefaultOutput = false,
    beforeRead,
    checkGate,
    onModelCall,
  }: {
    client?: "claude-code" | "codex" | "opencode";
    readOnly?: boolean;
    checkAssistantWrites?: boolean;
    modelSetUp?: boolean;
    addSourceDocument?: boolean;
    blockDefaultOutput?: boolean;
    beforeRead?: (path: string) => Promise<void>;
    checkGate?: () => Gate | null;
    onModelCall?: () => void;
  } = {},
) {
  const folders = await realpath(await mkdtemp(join(tmpdir(), "own-ai-handover-")));
  const baseFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const canvasFiles = beforeRead
    ? {
        ...baseFiles,
        async readNamed(path: string, maxBytes: number) {
          await beforeRead(path);
          return baseFiles.readNamed(path, maxBytes);
        },
      }
    : baseFiles;
  const documents = await createSourceFolder();
  if (blockDefaultOutput) {
    await writeFile(join(documents, "IncarnaMind"), "blocks default output folder");
  }
  const plans: Record<string, Plan> = {
    [FERRY]: { verdict: "supported", quote: FERRY },
    [FERRY_WRONG]: { verdict: "contradicted", quote: FERRY },
    [FERRY_MORE]: { verdict: "supported", quote: FERRY },
  };
  const baseGenerate = checkGenerate(plans);
  const model =
    checkGate || onModelCall
      ? scriptedModel(
          (call) => {
            onModelCall?.();
            const reply = checkReply(call, plans);
            if ("error" in reply || !isCheckRun(call)) return reply;
            const held = checkGate?.() ?? null;
            return held
              ? { ...reply, pause: { after: 0, until: held.shut, reached: () => held.reached() } }
              : reply;
          },
          {
            generate: (call) => {
              onModelCall?.();
              return baseGenerate(call);
            },
          },
        )
      : checkingModel(plans, []);

  const started = await startAgentsCore(
    model,
    {
      canvasFiles,
      ownAi: makeRunner(act, folders),
      paths: { documents },
    },
    { modelSetUp: modelSetUp ?? checkAssistantWrites },
  );
  const { core, dataDir } = started;
  if (checkAssistantWrites) {
    await core.updateSettings({ user: { checkAssistantWrites: true } });
  }
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  let reportId = "";
  if (addSourceDocument) {
    const sources = await createSourceFolder();
    const [report] = await addAndProcess(core, [
      await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
    ]);
    if (!report) throw new Error("Report was not added.");
    await core.assignDocumentGroup(report.id, harbour.id);
    reportId = report.id;
  }
  await core.setAgentsEnabled(true);
  const agentName =
    client === "codex" ? "Codex" : client === "opencode" ? "OpenCode" : "Claude Code";
  await core.connectAgent({
    name: agentName,
    client,
    folderIds: [harbour.id],
    propose: !readOnly,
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
  return { core, dataDir, folders, mindId: mind.id, reportId, turns, ended, model };
}

beforeAll(async () => {
  await buildAgentShim();
});

describe("hand_over_file from a Note's conversation (#3653, #3963)", () => {
  // protects=all 4 supported file kinds (.pptx, .xlsx, .docx, .PDF) handed over from a conversation land in Library as notCited with check Notes and structured NoteStep.handed metadata; fails_when=any kind is dropped or NoteStep lacks handed metadata
  it("hands over .pptx, .xlsx, .docx and uppercase .PDF with structured NoteStep.handed metadata", async () => {
    const results: Record<string, unknown>[] = [];
    const { core, mindId, ended } = await setup(async (agent, _req, folder) => {
      const files: [string, Uint8Array][] = [
        ["Board deck.pptx", plainDeck([{ title: "Board deck" }, { lines: [FERRY] }])],
        ["Budget.xlsx", smallWorkbook(212000)],
        ["Memo.docx", await wordFile({ body: paragraph(FERRY) })],
        ["Summary.PDF", buildPdf([{ lines: ["Summary", FERRY] }])],
      ];
      for (const [name, bytes] of files) {
        const path = join(folder, name);
        await writeFile(path, bytes);
        results.push(
          structured<Record<string, unknown>>(
            await agent.callTool({ name: "hand_over_file", arguments: { path } }),
          ),
        );
      }
      return { kind: "finished", reply: "All four files are in your Library." };
    });

    await core.askInNote({ mindId, words: "Make the four deliverables" });
    const turn = await ended();
    expect(turn?.state).toBe("landed");
    const steps = handedStepsOf(turn);
    expect(steps).toHaveLength(4);
    expect(steps.map((step) => step.handed?.kind)).toEqual(["pptx", "xlsx", "docx", "pdf"]);
    expect(steps.map((step) => step.handed?.title)).toEqual([
      "Board deck",
      "Budget",
      "Memo",
      "Summary",
    ]);
    for (const [index, step] of steps.entries()) {
      expect(step.done).toBe(true);
      expect(step.handed?.fileId).toBe(results[index]?.fileId);
      expect(step.handed?.documentId).toBeTruthy();
      expect(step.handed?.mindId).toBe(results[index]?.mindId);
      expect(step.handed?.version).toBe(1);
      const doc = (await core.listDocuments()).find((each) => each.id === step.handed?.documentId);
      expect(doc?.notCited).toBe(true);
    }
  });

  // protects=unsupported extensions, non-existent paths, directories, relative paths, symlinks (in/out), .. traversal, outside paths and >50 MB files are refused with zero Library side effects; fails_when=any disallowed file enters the Library or emits a handed card
  it("refuses unsupported extensions, symlinks, .. traversal, outside paths, relative paths and >50 MB files", async () => {
    const elsewhere = await realpath(await mkdtemp(join(tmpdir(), "own-ai-outside-")));
    const outsidePdf = join(elsewhere, "Secret.pdf");
    await writeFile(outsidePdf, buildPdf([{ lines: ["Secret", FERRY] }]));
    const errors: Record<string, string> = {};

    const { core, mindId, ended } = await setup(async (agent, _req, folder) => {
      const valid = join(folder, "Inside.pdf");
      await writeFile(valid, buildPdf([{ lines: ["Inside", FERRY] }]));
      const csv = join(folder, "table.csv");
      await writeFile(csv, "a,b\n1,2\n");
      const md = join(folder, "notes.md");
      await writeFile(md, "# Notes\n");
      const noExt = join(folder, "README");
      await writeFile(noExt, "hello");
      const subDir = join(folder, "sub");
      await mkdir(subDir, { recursive: true });
      const pdfDir = join(folder, "folder.pdf");
      await mkdir(pdfDir, { recursive: true });
      const linkOut = join(folder, "link-out.pdf");
      await symlink(outsidePdf, linkOut);
      const linkIn = join(folder, "link-in.pdf");
      await symlink(valid, linkIn);
      const big = join(folder, "Huge.pdf");
      await writeFile(big, "");
      await truncate(big, MAX_HANDED_BYTES + 1);
      const traversal = join(folder, "..", "outside.pdf");
      await writeFile(traversal, buildPdf([{ lines: ["Traversal"] }]));

      const cases: [string, string][] = [
        ["csv", csv],
        ["md", md],
        ["noExt", noExt],
        ["missing", join(folder, "missing.pdf")],
        ["dir", pdfDir],
        ["relative", "Inside.pdf"],
        ["linkOut", linkOut],
        ["linkIn", linkIn],
        ["traversal", join(folder, "sub", "..", "..", "outside.pdf")],
        ["outside", outsidePdf],
        ["tooLarge", big],
      ];
      for (const [name, path] of cases) {
        errors[name] = refusal(
          await agent.callTool({ name: "hand_over_file", arguments: { path } }),
        );
      }
      return { kind: "finished", reply: "Tried invalid files." };
    });

    await core.askInNote({ mindId, words: "Try invalid paths" });
    const turn = await ended();
    expect(errors.csv).toContain("PDF");
    expect(errors.md).toContain("PDF");
    expect(errors.noExt).toContain("PDF");
    expect(errors.missing).toContain("full path");
    expect(errors.dir).toContain("full path");
    expect(errors.relative).toContain("full path");
    expect(errors.linkOut).toMatch(/link|conversation’s own folder/);
    expect(errors.linkIn).toContain("link");
    expect(errors.traversal).toContain("conversation’s own folder");
    expect(errors.outside).toContain("conversation’s own folder");
    expect(errors.tooLarge).toContain("50 MB");

    const docs = await core.listDocuments();
    expect(docs).toHaveLength(1);
    const steps = handedStepsOf(turn);
    expect(steps.every((step) => step.done === false && step.handed === undefined)).toBe(true);
  });

  // protects=a workbook over 1,000 typed-in numbers is accepted for sheet-by-sheet checking while a corrupt PDF is kept in Library with mindId null and plain-words why on both Tool result and NoteStep.handed (#3963, #4170); fails_when=a large workbook is refused, a corrupt PDF's Document is lost or gets a non-null mindId, or why omits why it could not be read
  it("accepts a workbook over 1,000 typed numbers and keeps a corrupt PDF with mindId null and plain-words why (#3963, #4170)", async () => {
    let wbResult: Record<string, unknown> = {};
    let badResult: Record<string, unknown> = {};
    const { core, mindId, ended } = await setup(async (agent, _req, folder) => {
      const wbPath = join(folder, "Large model.xlsx");
      await writeFile(wbPath, largeWorkbook(1005));
      wbResult = structured<Record<string, unknown>>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: wbPath } }),
      );
      const badPath = join(folder, "Broken.pdf");
      await writeFile(badPath, Buffer.alloc(0));
      badResult = structured<Record<string, unknown>>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: badPath } }),
      );
      return { kind: "finished", reply: "Handed both over." };
    });

    await core.askInNote({ mindId, words: "Hand over the large workbook and pdf" });
    const turn = await ended();
    expect(wbResult).toMatchObject({
      title: "Large model",
      status: "not-checked",
    });
    expect(String(wbResult.mindId)).toMatch(/^file:/);

    expect(badResult).toMatchObject({
      title: "Broken",
      mindId: null,
      status: "not-checked",
    });
    expect(String(badResult.why)).toContain("couldn’t read");

    const steps = handedStepsOf(turn);
    expect(steps).toHaveLength(2);
    expect(steps[0]?.handed).toMatchObject({
      fileId: wbResult.fileId,
      mindId: wbResult.mindId,
      kind: "xlsx",
      status: "not-checked",
    });
    expect(steps[0]?.handed?.documentId).toBeTruthy();
    expect(steps[1]?.handed).toMatchObject({
      fileId: badResult.fileId,
      mindId: null,
      kind: "pdf",
      status: "not-checked",
      why: badResult.why,
    });
    const docs = await core.listDocuments();
    expect(docs.map((doc) => doc.name)).toContain("Large model");
    expect(docs.map((doc) => doc.name)).toContain("Broken");
    // Only the user's original Note exists: neither file got a check Note.
    expect((await core.listMinds()).map((each) => each.id)).toEqual([mindId]);
  });

  // protects=same path same bytes polls without duplicating, same path changed bytes creates v2 with same fileId, different path identical bytes is refused, and post-hand-over disk edits/deletes leave the Library copy intact; fails_when=polling duplicates, v2 makes a second fileId, duplicate bytes slip in, or disk deletion corrupts the Library Document
  it("handles polling, v2 upgrade, duplicate bytes at another path, and post-hand-over disk edit/delete immutability", async () => {
    let v1: Record<string, unknown> = {};
    let poll: Record<string, unknown> = {};
    let v2: Record<string, unknown> = {};
    let dupError = "";
    let deckPath = "";

    const { core, mindId, ended } = await setup(async (agent, _req, folder) => {
      deckPath = join(folder, "Review.pptx");
      const bytesV1 = plainDeck([{ title: "Review" }, { lines: [FERRY_WRONG] }]);
      await writeFile(deckPath, bytesV1);
      v1 = structured(
        await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } }),
      );
      // Poll same path, same bytes.
      poll = structured(
        await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } }),
      );
      // Different path with identical bytes already in Library -> refused.
      const clonePath = join(folder, "Review copy.pptx");
      await writeFile(clonePath, bytesV1);
      dupError = refusal(
        await agent.callTool({ name: "hand_over_file", arguments: { path: clonePath } }),
      );
      // Same path, changed bytes -> v2.
      const bytesV2 = plainDeck([{ title: "Review" }, { lines: [FERRY] }]);
      await writeFile(deckPath, bytesV2);
      v2 = structured(
        await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } }),
      );
      // Edit then delete the file on disk after hand-over.
      await writeFile(deckPath, "corrupted on disk");
      await rm(deckPath);
      return { kind: "finished", reply: "Updated to version 2." };
    });

    await core.askInNote({ mindId, words: "Build and update the deck" });
    const turn = await ended();
    expect(poll.fileId).toBe(v1.fileId);
    expect(poll.version).toBe(1);
    expect(v2.fileId).toBe(v1.fileId);
    expect(v2.version).toBe(2);
    expect(v2.mindId).not.toBe(v1.mindId);
    expect(dupError).toContain("already");

    // Library holds exactly one Document for Review, and its text is still intact after disk delete.
    expect(existsSync(deckPath)).toBe(false);
    const reviewDocs = (await core.listDocuments()).filter((each) => each.name === "Review");
    expect(reviewDocs).toHaveLength(1);
    const reviewDoc = reviewDocs[0];
    expect(reviewDoc).toBeDefined();
    expect(existsSync(reviewDoc?.path ?? "")).toBe(true);
    const steps = handedStepsOf(turn).filter((step) => step.done !== false);
    expect(steps.map((step) => [step.handed?.fileId, step.handed?.version])).toEqual([
      [v1.fileId, 1],
      [v1.fileId, 1],
      [v1.fileId, 2],
    ]);
  });

  // protects=a read-only pairing (propose: false) refuses hand_over_file and ends the turn with problem read-only; fails_when=a read-only agent adds a file to the Library
  it("refuses hand_over_file when pairing has propose: false", async () => {
    let error = "";
    const { core, mindId, ended } = await setup(
      async (agent, _req, folder) => {
        const path = join(folder, "ReadOnly.pptx");
        await writeFile(path, plainDeck([{ title: "ReadOnly" }, { lines: [FERRY] }]));
        error = refusal(await agent.callTool({ name: "hand_over_file", arguments: { path } }));
        return { kind: "finished", reply: "Couldn’t add it." };
      },
      { readOnly: true },
    );

    await core.askInNote({ mindId, words: "Hand over a deck" });
    const turn = await ended();
    expect(error).toContain("read");
    expect(turn?.state).toBe("failed");
    expect(turn?.problem).toBe("read-only");
    expect(await core.listDocuments()).toHaveLength(1);
  });

  // protects=Stop BEFORE import starts refuses cleanly with StoppedCall and leaves nothing in Library or steps (#3653); fails_when=import still runs after Stop
  it("rolls back cleanly when Stop fires before import starts", async () => {
    const atRead = gate();
    let toolDone: Promise<unknown> | null = null;
    const { core, mindId, ended } = await setup(
      async (agent, request, folder) => {
        const path = join(folder, "BeforeImport.pptx");
        await writeFile(path, plainDeck([{ title: "BeforeImport" }, { lines: [FERRY] }]));
        toolDone = agent.callTool({ name: "hand_over_file", arguments: { path } }).catch((e) => e);
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      },
      {
        beforeRead: async () => {
          atRead.reached();
          await atRead.shut;
        },
      },
    );

    const started = await core.askInNote({ mindId, words: "Hand over before stop" });
    await atRead.at;
    await core.stopInNote(convOf(started));
    atRead.open();
    const turn = await ended();
    await toolDone;
    expect(turn?.state).toBe("stopped");
    expect(await core.listDocuments()).toHaveLength(1);
    expect((await core.listMinds()).map((m) => m.id)).toEqual([mindId]);
    expect(handedStepsOf(turn)).toHaveLength(0);
  });

  // protects=Stop DURING import (deps.handOver in flight) triggers takeBack/undo removing Document, check Note and copies (#3653); fails_when=an orphaned Document or Note stays in Library after Stop mid-import
  it("rolls back via done.undo() when Stop fires during import (deps.handOver in flight)", async () => {
    const atRename = gate();
    let toolDone: Promise<unknown> | null = null;
    importHook.onRename = async () => {
      importHook.onRename = null;
      atRename.reached();
      await atRename.shut;
    };
    try {
      const { core, mindId, ended } = await setup(async (agent, request, folder) => {
        const path = join(folder, "DuringImport.pptx");
        await writeFile(path, plainDeck([{ title: "DuringImport" }, { lines: [FERRY] }]));
        toolDone = agent.callTool({ name: "hand_over_file", arguments: { path } }).catch((e) => e);
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      });

      const started = await core.askInNote({ mindId, words: "Hand over mid import" });
      await atRename.at;
      await core.stopInNote(convOf(started));
      atRename.open();
      const turn = await ended();
      await toolDone;
      // Wait for async takeBack inside handOver to settle completely.
      await vi.waitFor(async () => {
        expect(await core.listDocuments()).toHaveLength(1);
        expect((await core.listMinds()).map((m) => m.id)).toEqual([mindId]);
      });
      expect(turn?.state).toBe("stopped");
      expect(handedStepsOf(turn)).toHaveLength(0);
    } finally {
      importHook.onRename = null;
    }
  });

  // protects=Stop DURING check (deps.handedCheck in flight) wakes immediately without waiting 45s and rolls back Document and check Note cleanly (#3653); fails_when=handedCheck hangs or leaves an orphaned Document/Note after Stop
  it("wakes immediately and rolls back via done.undo() when Stop fires during check (deps.handedCheck in flight)", async () => {
    const atCheck = gate();
    let toolDone: Promise<unknown> | null = null;
    const { core, mindId, ended } = await setup(
      async (agent, request, folder) => {
        const path = join(folder, "DuringCheck.pptx");
        await writeFile(path, plainDeck([{ title: "DuringCheck" }, { lines: [FERRY_WRONG] }]));
        toolDone = agent.callTool({ name: "hand_over_file", arguments: { path } }).catch((e) => e);
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      },
      {
        checkAssistantWrites: true,
        checkGate: () => atCheck,
      },
    );

    const started = await core.askInNote({ mindId, words: "Hand over mid check" });
    await atCheck.at;
    await core.stopInNote(convOf(started));
    const turn = await ended();
    await toolDone;
    await vi.waitFor(async () => {
      expect(await core.listDocuments()).toHaveLength(1);
      expect((await core.listMinds()).map((m) => m.id)).toEqual([mindId]);
    });
    atCheck.open();
    expect(turn?.state).toBe("stopped");
    expect(handedStepsOf(turn)).toHaveLength(0);
  });

  // protects=Stop during v2 check reverts v2 cleanly back to v1 without harming v1's Document or its check; fails_when=v2 stays orphaned or v1 is deleted
  it("reverts v2 cleanly to v1 when Stop fires during v2 check", async () => {
    const atV2Check = gate();
    let v1MindId = "";
    let v1DocId = "";
    let gateNextCheck = false;
    let toolDone: Promise<unknown> | null = null;

    const { core, mindId, ended } = await setup(
      async (agent, request, folder) => {
        const path = join(folder, "Versioned.pptx");
        if (!v1MindId) {
          await writeFile(path, plainDeck([{ title: "Versioned" }, { lines: [FERRY] }]));
          const first = structured<{ mindId: string }>(
            await agent.callTool({ name: "hand_over_file", arguments: { path } }),
          );
          v1MindId = first.mindId;
          return { kind: "finished", reply: "Version 1 done." };
        }
        gateNextCheck = true;
        await writeFile(path, plainDeck([{ title: "Versioned" }, { lines: [FERRY_WRONG] }]));
        toolDone = agent.callTool({ name: "hand_over_file", arguments: { path } }).catch((e) => e);
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      },
      {
        checkAssistantWrites: true,
        checkGate: () => (gateNextCheck ? atV2Check : null),
      },
    );

    const first = await core.askInNote({ mindId, words: "Make v1" });
    const turn1 = await ended(1);
    v1DocId = handedStepsOf(turn1)[0]?.handed?.documentId ?? "";
    expect(v1DocId).toBeTruthy();

    await core.askInNote({ mindId, words: "Make v2", conversationId: convOf(first) });
    await atV2Check.at;
    await core.stopInNote(convOf(first));
    await ended(2);
    await toolDone;

    await vi.waitFor(async () => {
      expect((await core.listMinds()).map((each) => each.id)).toEqual([mindId]);
      expect((await core.handedFileOf(v1MindId))?.versions).toHaveLength(1);
    });
    atV2Check.open();
    const docs = await core.listDocuments();
    expect(docs.some((each) => each.id === v1DocId)).toBe(true);
  });

  // protects=when a run's time limit (timeout) or size limit (other/maxRunBytes) ends the run while hand_over_file is in flight, nothing is orphaned in Library; and a file handed over BEFORE the limit stays and is shown on the failed turn (#3653); fails_when=a timed-out/oversized run leaves an unshown orphan in Library or hides an already-committed file
  it.each([
    ["timeout", "timeout"],
    ["size-limit", "other"],
  ] as const)(
    "rolls back in-flight hand_over_file and preserves already-committed files when run ends by %s",
    async (_label, reason) => {
      const atSecondCheck = gate();
      let secondToolDone: Promise<unknown> | null = null;
      let gateNextCheck = false;

      const { core, mindId, ended } = await setup(
        async (agent, _request, folder) => {
          const firstPath = join(folder, "Committed.pptx");
          await writeFile(firstPath, plainDeck([{ title: "Committed" }, { lines: [FERRY] }]));
          await agent.callTool({ name: "hand_over_file", arguments: { path: firstPath } });

          gateNextCheck = true;
          const secondPath = join(folder, "InFlight.pptx");
          await writeFile(secondPath, plainDeck([{ title: "InFlight" }, { lines: [FERRY_WRONG] }]));
          secondToolDone = agent
            .callTool({ name: "hand_over_file", arguments: { path: secondPath } })
            .catch((e) => e);
          await atSecondCheck.at;
          // Runner ends immediately due to time limit or size limit.
          return { kind: "failed", reason };
        },
        {
          checkAssistantWrites: true,
          checkGate: () => (gateNextCheck ? atSecondCheck : null),
        },
      );

      await core.askInNote({ mindId, words: "Make two decks" });
      const turn = await ended();
      await secondToolDone;

      await vi.waitFor(async () => {
        const names = (await core.listDocuments()).map((each) => each.name);
        expect(names).toContain("Committed");
        expect(names).not.toContain("InFlight");
      });
      atSecondCheck.open();

      // Committed work stays on a landed turn with the limit problem (#3955), and InFlight is gone.
      expect(turn?.state).toBe("landed");
      expect(turn?.problem).toBe(reason === "timeout" ? "timeout" : "failed");
      const steps = handedStepsOf(turn);
      expect(steps.map((step) => step.handed?.title)).toEqual(["Committed"]);
    },
  );

  // protects=stopping while save_as_word waits on the where-to-save question keeps both the file on disk and its Library Document when the User chooses a folder, and removes both when the User cancels (#3653); fails_when=the .docx lands on disk while done.undo() deletes its Library Document and tells the AI nothing was saved
  it("keeps both file and Document when Stop hits save_as_word while where-to-save is open and the User chooses a folder, and neither when cancelled", async () => {
    const asked = gate();
    let writeRequestId = "";
    let saveResult: ToolResult | null = null;
    const doneTool = gate();

    const { core, mindId, ended } = await setup(
      async (agent) => {
        saveResult = (await agent
          .callTool({
            name: "save_as_word",
            arguments: { title: "Harbour brief", markdown: FERRY },
          })
          .catch((error: unknown) => ({
            isError: true,
            content: [{ text: String(error) }],
          }))) as ToolResult;
        doneTool.open();
        return { kind: "finished", reply: "Saved." };
      },
      { blockDefaultOutput: true },
    );

    core.on("fileWrite.requested", (req) => {
      writeRequestId = req.requestId;
      asked.reached();
    });

    const start = await core.askInNote({ mindId, words: "Save this note as a Word file" });
    await asked.at;
    expect(writeRequestId).not.toBe("");

    await core.stopInNote(convOf(start));
    const chosenFolder = await createSourceFolder();
    await core.setOutputLocation(chosenFolder);
    await doneTool.shut;
    await ended();

    const answer = saveResult as ToolResult | null;
    const payload = answer?.structuredContent as { saved?: string | null } | undefined;
    expect(answer?.isError ?? false).toBe(false);
    expect(payload?.saved).toBeTruthy();
    if (payload?.saved) expect(existsSync(payload.saved)).toBe(true);
    expect((await core.listDocuments()).some((each) => each.kind === "docx")).toBe(true);

    // Cancelling the where-to-save question after Stop writes nothing and removes the Document.
    const cancelAsked = gate();
    let cancelRequestId = "";
    let cancelResult: ToolResult | null = null;
    const cancelDone = gate();
    const cancelled = await setup(
      async (agent) => {
        cancelResult = (await agent
          .callTool({
            name: "save_as_word",
            arguments: { title: "Cancelled brief", markdown: FERRY },
          })
          .catch((error: unknown) => ({
            isError: true,
            content: [{ text: String(error) }],
          }))) as ToolResult;
        cancelDone.open();
        return { kind: "finished", reply: "" };
      },
      { blockDefaultOutput: true },
    );
    cancelled.core.on("fileWrite.requested", (req) => {
      cancelRequestId = req.requestId;
      cancelAsked.reached();
    });
    const startCancel = await cancelled.core.askInNote({
      mindId: cancelled.mindId,
      words: "Save this note as a Word file",
    });
    await cancelAsked.at;
    expect(cancelRequestId).not.toBe("");
    await cancelled.core.stopInNote(convOf(startCancel));
    await cancelled.core.respondToFileWrite(cancelRequestId, false);
    await cancelDone.shut;
    await cancelled.ended();

    expect((cancelResult as ToolResult | null)?.isError).toBe(true);
    expect((await cancelled.core.listDocuments()).some((each) => each.kind === "docx")).toBe(false);
  });

  // protects=stopping a hand_over_file during a multi-claim check aborts the taken-back check so zero further model calls run after Stop (#3653); fails_when=the taken-back check continues calling the model for later claims
  it("makes zero additional model calls after Stop aborts a taken-back file check", async () => {
    const atFirstClaim = gate();
    let modelCalls = 0;
    let pausedOnce = false;
    let toolDone: Promise<unknown> | null = null;

    const { core, mindId, ended } = await setup(
      async (agent, request, folder) => {
        const deckPath = join(folder, "MultiClaim.pptx");
        await writeFile(
          deckPath,
          plainDeck([
            { title: "MultiClaim" },
            { lines: [FERRY] },
            { lines: [FERRY_WRONG] },
            { lines: [FERRY_MORE] },
          ]),
        );
        toolDone = agent
          .callTool({ name: "hand_over_file", arguments: { path: deckPath } })
          .catch((error) => error);
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      },
      {
        checkAssistantWrites: true,
        onModelCall: () => {
          modelCalls += 1;
        },
        checkGate: () => {
          if (pausedOnce) return null;
          pausedOnce = true;
          return atFirstClaim;
        },
      },
    );

    const started = await core.askInNote({ mindId, words: "Hand over multi-claim deck" });
    await atFirstClaim.at;
    const callsAtStop = modelCalls;
    let docRemoved = false;
    const offRemoved = core.on("documents.removed", () => {
      docRemoved = true;
    });
    try {
      await core.stopInNote(convOf(started));
      await ended();
      await toolDone;
      await vi.waitFor(async () => {
        expect(docRemoved).toBe(true);
        expect(await core.listDocuments()).toHaveLength(1);
        expect((await core.listMinds()).map((m) => m.id)).toEqual([mindId]);
      });
    } finally {
      offRemoved();
    }
    atFirstClaim.open();
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(modelCalls).toBe(callsAtStop);
    expect(await core.listDocuments()).toHaveLength(1);
    expect((await core.listMinds()).map((m) => m.id)).toEqual([mindId]);
  });

  // protects=NoteStep.handed.why carries User-facing reasons (no-documents, local-mode) even when mindId is non-null, while hiding AI-directed reasons (waits, not-ready) (#3653); fails_when=card hides User-facing reasons when mindId is set or leaks AI-directed check_mind_yourself instructions onto the card
  it("puts User-facing not-checked reasons on NoteStep.handed even with mindId, and hides AI-only reasons", async () => {
    const emptyFolder = await setup(
      async (agent, _req, folder) => {
        const deckPath = join(folder, "EmptyScope.pptx");
        await writeFile(deckPath, plainDeck([{ title: "EmptyScope" }, { lines: [FERRY] }]));
        await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } });
        return { kind: "finished", reply: "Handed over." };
      },
      { checkAssistantWrites: true, addSourceDocument: false },
    );
    await emptyFolder.core.askInNote({ mindId: emptyFolder.mindId, words: "Hand over" });
    const emptyTurn = await emptyFolder.ended();
    expect(handedStepsOf(emptyTurn)[0]?.handed).toMatchObject({
      mindId: expect.any(String),
      status: "not-checked",
      why: "Not checked: this Folder has no Documents to check against.",
    });

    const needsConsent = await setup(
      async (agent, _req, folder) => {
        const deckPath = join(folder, "NeedsConsent.pptx");
        await writeFile(deckPath, plainDeck([{ title: "NeedsConsent" }, { lines: [FERRY] }]));
        await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } });
        return { kind: "finished", reply: "Handed over." };
      },
      { checkAssistantWrites: true, modelSetUp: false },
    );
    await saveProviderUnasked(needsConsent.core, {
      kind: "openai",
      modelId: "gpt-4o",
      apiKey: "test-key",
    });
    await needsConsent.core.askInNote({ mindId: needsConsent.mindId, words: "Hand over" });
    const consentTurn = await needsConsent.ended();
    expect(handedStepsOf(consentTurn)[0]?.handed).toMatchObject({
      mindId: expect.any(String),
      status: "not-checked",
      why: "Not checked: your AI model’s service isn’t allowed yet.",
    });

    let notReadyAnswer: Record<string, unknown> = {};
    const noModel = await setup(
      async (agent, _req, folder) => {
        const deckPath = join(folder, "NoModel.pptx");
        await writeFile(deckPath, plainDeck([{ title: "NoModel" }, { lines: [FERRY] }]));
        notReadyAnswer = structured<Record<string, unknown>>(
          await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } }),
        );
        return { kind: "finished", reply: "Handed over." };
      },
      { checkAssistantWrites: true, modelSetUp: false },
    );
    await noModel.core.askInNote({ mindId: noModel.mindId, words: "Hand over" });
    const noModelTurn = await noModel.ended();
    expect(String(notReadyAnswer.why)).toContain("check_mind_yourself");
    expect(handedStepsOf(noModelTurn)[0]?.handed).toMatchObject({
      mindId: expect.any(String),
      status: "not-checked",
      why: null,
    });
  });

  // protects=Claude Code, Codex, and OpenCode produce identical NoteStep.handed card data (kind, title, check Note mindId) (#3653); fails_when=any supported AI program omits or alters card metadata
  it.each(["claude-code", "codex", "opencode"] as const)(
    "produces identical handed card metadata for %s",
    async (client) => {
      const { core, mindId, ended } = await setup(
        async (agent, _req, folder) => {
          const deckPath = join(folder, "Cross program.pptx");
          await writeFile(deckPath, plainDeck([{ title: "Cross program" }, { lines: [FERRY] }]));
          await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } });
          return { kind: "finished", reply: "Handed over." };
        },
        { client },
      );

      await core.askInNote({ mindId, words: "Hand over the deck" });
      const turn = await ended();
      const [step] = handedStepsOf(turn);
      expect(step?.handed).toMatchObject({
        kind: "pptx",
        title: "Cross program",
        version: 1,
        why: null,
      });
      expect(step?.handed?.documentId).toBeTruthy();
      expect(step?.handed?.mindId).toBeTruthy();
    },
  );
});
