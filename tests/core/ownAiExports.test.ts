/**
 * Exports on the User's own AI path (#4303): AI-use statement (answers, searches, text added,
 * accepted changes, pure and mixed checks), Check record (PDF and CSV), and Figure schedule (Excel),
 * in en and zh-CN. Covers durable counts after delete/disconnect/revoke (B2), PDF program-name
 * collapse without duplication (B3), check-run-id matching without hiding legacy checks or
 * double-counting (B4), exact model naming without guessing or inheriting previous turn's model
 * (Follow-up 1), one-request-one-row accounting (Follow-up 2), and whole-table assertions +
 * accepted-change model path (Follow-up 3).
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import {
  ALL_SHARED_ID,
  type ClaimCheckAttributes,
  type Core,
  DATABASE_FILE,
  type RecordAiUseInput,
} from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { replyTargetId } from "../../src/core/agents/askedChecks";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ownAiTurnUses, recordOwnAiTurnUses } from "../../src/core/aiUseStatement/ownAiTurns";
import { recordOutsideCheckUse } from "../../src/core/answers/checks/outsideMark";
import { markSentence } from "../../src/core/answers/checks/sentences";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { checkedWith, inheritJudgeIdentity } from "../../src/shared/claimCheckJudges";
import { checkWithParts } from "../../src/shared/claimParts";
import { translate } from "../../src/shared/i18n";
import { ownAiModelName } from "../../src/shared/modelName";
import { aiUseOfAccepted, resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

async function withFilesStore(
  runner: OwnAiRunner,
  files: boolean,
  options?: {
    failSync?: boolean;
    onSync?: (
      attempt: number,
      baseSync: ReturnType<typeof createConversationFilesStore>["sync"],
      args: Parameters<ReturnType<typeof createConversationFilesStore>["sync"]>,
    ) => ReturnType<ReturnType<typeof createConversationFilesStore>["sync"]>;
  },
) {
  if (!files) return { ownAi: runner, folderFor: undefined };
  const conversationsDir = await createTempDataFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const baseStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  let syncAttempts = 0;
  const customSync = options?.onSync;
  const store = options?.failSync
    ? {
        ...baseStore,
        sync: async () => {
          throw new Error("Simulated layout failure");
        },
      }
    : customSync
      ? {
          ...baseStore,
          sync: (...args: Parameters<typeof baseStore.sync>) =>
            customSync(++syncAttempts, baseStore.sync.bind(baseStore), args),
        }
      : baseStore;
  return {
    ownAi: { ...runner, folder: folderFor } as OwnAiRunner,
    conversationFiles: true as const,
    conversationFilesStore: store,
    folderFor,
  };
}

async function firstMirroredDoc(folder: string): Promise<string> {
  const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
  const match = indexText.match(/^- (library\/[^\s|]+\.txt)\b/m);
  if (!match?.[1]) throw new Error(`No mirrored document found in INDEX.txt:\n${indexText}`);
  return match[1];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

async function statementTables(core: Core, mindId: string): Promise<string[][][]> {
  const made = await core.createAiUseStatement(mindId);
  const client = await connectToMind(core, made.id);
  const tables: string[][][] = [];
  readMind(client).forEach((node) => {
    if (node.type.name !== "table") return;
    const rows: string[][] = [];
    node.forEach((row) => {
      const cells: string[] = [];
      row.forEach((cell) => void cells.push(cell.textContent));
      rows.push(cells);
    });
    tables.push(rows);
  });
  return tables;
}

const usesHeader = (language: "en" | "zh-CN") => [
  translate(language, "aiStatement.uses.column.use"),
  translate(language, "aiStatement.uses.column.model"),
  translate(language, "aiStatement.uses.column.times"),
];

const ownLabel = (language: "en" | "zh-CN", model: string, program: string) =>
  translate(language, "checkRecord.modelAt", { name: model, place: program });

function sheetInlineStrings(xlsxBytes: Buffer): string[] {
  const files = unzip(xlsxBytes);
  const xml = [files.get("xl/worksheets/sheet1.xml"), files.get("xl/sharedStrings.xml")]
    .filter((entry): entry is Buffer => entry !== undefined)
    .map((entry) => entry.toString("utf8"))
    .join("");
  return [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1] ?? "");
}

function legacyCheckMark(
  id: string,
  request: string,
  text: string,
  overrides: Partial<ClaimCheckAttributes> = {},
): ClaimCheckAttributes {
  return {
    id,
    request,
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    providerId: null,
    modelId: "Claude Code",
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-10-14T09:00:00.000Z",
    outside: true,
    ...overrides,
  };
}

beforeAll(() => buildAgentShim(), 60_000);

describe("Exports with the User's own AI (#4303)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    for (const files of [false, true] as const) {
      test(`AI-use statement, Check record, and Figure schedule name the own AI program and model (${language}, conversation files ${files})`, async () => {
        const exportsDir = await createTempDataFolder();
        let mode: "ask" | "ask-haiku" | "ask-nomodel" | "ask-edit" | "check" | "check-nomodel" =
          "ask";
        let lastPdfHtml = "";
        let activeMindId = "";
        let folderLookup: ((key: string) => Promise<string>) | undefined;

        const makeRunner = (): OwnAiRunner => ({
          installed: async () => true,
          purge: async () => true,
          choosesModes: (c) => c === "claude-code",
          status: async () => ({ kind: "ready" }),
          async run(request: RunRequest): Promise<RunEnd> {
            request.started?.();
            if (files && request.conversation) {
              expect(request.instructions).not.toContain("could not lay out");
              expect(request.prompt).not.toContain("could not lay out");
            }
            if (mode === "ask" || mode === "ask-edit" || mode === "check") {
              request.progress?.({ kind: "model", model: "claude-sonnet-5-5[1m]" });
            } else if (mode === "ask-haiku") {
              request.progress?.({ kind: "model", model: "claude-haiku-5-5" });
            }
            const agent = await connectLegacyAgent(request.server);
            try {
              if (mode === "ask" || mode === "ask-haiku" || mode === "ask-nomodel") {
                if (files && request.conversation && folderLookup) {
                  const dir = await folderLookup(request.conversation.key);
                  const docRel = await firstMirroredDoc(dir);
                  request.progress?.({
                    kind: "own",
                    id: `read-${mode}`,
                    state: "going",
                    action: { kind: "read", value: docRel, inFolder: true },
                  });
                  request.progress?.({
                    kind: "own",
                    id: `read-${mode}`,
                    state: "done",
                    action: { kind: "read", value: docRel, inFolder: true },
                  });
                } else {
                  await agent.callTool({ name: "search", arguments: { query: "212,000" } });
                }
                if (mode === "ask") {
                  request.progress?.({
                    kind: "own",
                    id: "ws-done",
                    state: "going",
                    action: { kind: "search", value: "ferry 2025" },
                  });
                  request.progress?.({
                    kind: "own",
                    id: "ws-done",
                    state: "done",
                    action: { kind: "search", value: "ferry 2025" },
                  });
                  request.progress?.({
                    kind: "own",
                    id: "ws-failed",
                    state: "going",
                    action: { kind: "search", value: "failed query" },
                  });
                  request.progress?.({
                    kind: "own",
                    id: "ws-failed",
                    state: "failed",
                    action: { kind: "search", value: "failed query" },
                  });
                  request.progress?.({
                    kind: "own",
                    id: "ws-denied",
                    state: "refused",
                    action: { kind: "search", value: "denied query" },
                  });
                }
                return {
                  kind: "finished",
                  reply: "The ferry carried 212,000 passengers in 2025.",
                };
              }
              if (mode === "ask-edit") {
                const read = structured<{ version: string }>(
                  await agent.callTool({
                    name: "read_mind",
                    arguments: { mindId: activeMindId, named: true },
                  }),
                );
                structured(
                  await agent.callTool({
                    name: "propose_changes",
                    arguments: {
                      mindId: activeMindId,
                      version: read.version,
                      changes: [
                        { paragraph: "¶1+", text: "Summer crossings were busiest in July." },
                      ],
                    },
                  }),
                );
                return {
                  kind: "finished",
                  reply: "I added a sentence about summer crossings.",
                };
              }
              const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
              const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
                await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
              );
              const { passages } = structured<{ passages: { passageId: string }[] }>(
                await agent.callTool({ name: "search", arguments: { query: "212,000" } }),
              );
              const { citations } = structured<{ citations: { cite: string | null }[] }>(
                await agent.callTool({
                  name: "cite",
                  arguments: {
                    citations: passages.map(({ passageId }) => ({
                      passageId,
                      quote: "the municipal ferry carried 212,000 passengers",
                    })),
                  },
                }),
              );
              const cite = citations.find((c) => c.cite !== null)?.cite ?? "";
              structured(
                await agent.callTool({
                  name: "report_check",
                  arguments: {
                    mindId,
                    task: given.task,
                    results: given.sentences.map((s) => ({
                      n: s.n,
                      verdict: "supported",
                      cites: [cite],
                    })),
                  },
                }),
              );
              return { kind: "finished", reply: "" };
            } finally {
              await agent.close();
            }
          },
        });

        const wired = await withFilesStore(makeRunner(), files);
        folderLookup = wired.folderFor;
        const started = await startAgentsCore(
          checkingModel({}, []),
          {
            ownAi: wired.ownAi,
            ...(wired.conversationFiles && {
              conversationFiles: true,
              conversationFilesStore: wired.conversationFilesStore,
            }),
            paths: { documents: exportsDir },
            printer: {
              print: async (doc) => {
                lastPdfHtml = doc.body;
                return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
              },
            },
          },
          { modelSetUp: false },
        );
        const { core, dataDir } = started;
        let closed = false;
        try {
          await core.updateSettings({ user: { language } });
          const sources = await createSourceFolder();
          const [doc] = await addAndProcess(core, [
            await writeSourceFile(
              sources,
              "FerryReport.md",
              "# Ferry Report\n\nIn 2025, the municipal ferry carried 212,000 passengers across the bay.\n",
            ),
          ]);
          expect(doc).toBeTruthy();

          await core.setAgentsEnabled(true);
          const claude = await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });
          core.on("consent.requested", (req) => {
            void core.respondToConsent(req.requestId, true);
          });

          const mind = await core.createMind({ title: "Ferry Note" });
          activeMindId = mind.id;
          const client = await connectToMind(core, mind.id);
          writeMind(client, [note("The ferry carried 212,000 passengers in 2025.")]);
          await client.settled();

          const waitTurn = (targetMindId: string) =>
            new Promise<string>((resolve) => {
              const off = core.on("agents.noteTurn", (ev) => {
                if (ev.mindId === targetMindId && ev.state !== "working") {
                  off();
                  resolve(ev.state);
                }
              });
            });

          // Turn 1: Sonnet 5.5 + MCP search + 1 completed web search + 1 failed + 1 denied
          mode = "ask";
          const t1 = waitTurn(mind.id);
          const ask1 = await core.askInNote({
            mindId: mind.id,
            words: "How many passengers in 2025?",
            pairingId: claude.pairing.id,
          });
          expect(ask1.kind).toBe("started");
          await t1;
          const convId = ask1.kind === "started" ? ask1.conversationId : null;

          // Turn 2 in the SAME conversation switches to Haiku 5.5: Turn 1's stored model must stay Sonnet.
          mode = "ask-haiku";
          const t2 = waitTurn(mind.id);
          expect(
            (
              await core.askInNote({
                mindId: mind.id,
                words: "Summarize that.",
                pairingId: claude.pairing.id,
                conversationId: convId,
              })
            ).kind,
          ).toBe("started");
          await t2;

          // Turn 3 in the SAME conversation reports NO model: must NOT inherit Haiku from Turn 2.
          mode = "ask-nomodel";
          const t3 = waitTurn(mind.id);
          expect(
            (
              await core.askInNote({
                mindId: mind.id,
                words: "One more line?",
                pairingId: claude.pairing.id,
                conversationId: convId,
              })
            ).kind,
          ).toBe("started");
          await t3;

          // Turn 4: edits THIS Note via propose_changes + writes a reply.
          // Core auto-accepts the proposal (carrying Sonnet via grant.setModel -> outsideAgentMade
          // -> proposalRequestOf -> aiUseOfAccepted), and records it ONCE under accepted changes
          // (NOT again under Answers written).
          mode = "ask-edit";
          const t4 = waitTurn(mind.id);
          expect(
            (
              await core.askInNote({
                mindId: mind.id,
                words: "Add a sentence about summer crossings.",
                pairingId: claude.pairing.id,
                conversationId: convId,
              })
            ).kind,
          ).toBe("started");
          expect(await t4).toBe("landed");
          await client.settled();

          // Accept Turn 4's waiting proposal through the shared proposal-resolution path (pins M2h, M7, M7b, M7c, M7e).
          let acceptedInputs: RecordAiUseInput[] = [];
          client.doc.transact(() => {
            const accepted = resolveProposals(client.blocks, () => true, "accept");
            expect(accepted.length).toBeGreaterThan(0);
            acceptedInputs = aiUseOfAccepted(
              client.doc,
              mind.id,
              accepted,
              "2026-11-04T14:20:00.000Z",
            );
          });
          await client.settled();
          expect(acceptedInputs).toEqual([
            expect.objectContaining({
              kind: "outside-agent-change-accepted",
              agent: "Claude Code",
              modelId: "claude-sonnet-5-5[1m]",
            }),
          ]);
          await core.recordAiUse(acceptedInputs);

          // Verify SQLite own_ai_turns.model persisted independently per turn (null stays null, never inherited).
          const db = openDatabase(join(dataDir, DATABASE_FILE));
          const storedModels = db
            .all<{ model: string | null }>(
              "SELECT model FROM own_ai_turns ORDER BY created_at, rowid",
            )
            .map((row) => row.model);
          db.close();
          expect(storedModels).toEqual([
            "claude-sonnet-5-5[1m]",
            "claude-haiku-5-5",
            null,
            "claude-sonnet-5-5[1m]",
          ]);

          // Put reply in Note with agent + modelId
          await core.recordAiUse([
            {
              mindId: mind.id,
              kind: "answer-added",
              providerId: null,
              modelId: "claude-sonnet-5-5[1m]",
              agent: "Claude Code",
              characters: 45,
              blockIds: [],
            },
          ]);

          // Own-AI check with reported model (checks both sentences in the Note)
          mode = "check";
          const checkDone = new Promise<void>((resolve) => {
            const off = core.on("agents.ownCheck", (ev) => {
              if (ev.mindId === mind.id) {
                off();
                resolve();
              }
            });
          });
          expect((await core.checkWithOwnAi(mind.id, claude.pairing.id)).kind).toBe("started");
          await checkDone;

          const sonnetLabel = ownLabel(language, "Claude Sonnet 5.5", "Claude Code");
          const haikuLabel = ownLabel(language, "Claude Haiku 5.5", "Claude Code");

          // Whole Uses table assertion (no extra, missing, or mislabelled rows; edit turn NOT double-counted as answer).
          const tables = await statementTables(core, mind.id);
          const uses = tables[0];
          const checkedRows = tables.at(-1);
          const docUseKey = files
            ? "aiStatement.use.documents-readable"
            : "aiStatement.use.search-documents";
          const expectedUses = [
            usesHeader(language),
            [translate(language, "aiStatement.use.answer"), "Claude Code", "1"],
            [translate(language, "aiStatement.use.answer"), haikuLabel, "1"],
            [translate(language, "aiStatement.use.answer"), sonnetLabel, "1"],
            [translate(language, "aiStatement.use.answer-added"), sonnetLabel, "1"],
            [
              translate(language, "aiStatement.use.outside-agent-change-accepted"),
              sonnetLabel,
              "1",
            ],
            [translate(language, docUseKey), "Claude Code", "1"],
            [translate(language, docUseKey), haikuLabel, "1"],
            [translate(language, docUseKey), sonnetLabel, files ? "2" : "1"],
            [translate(language, "aiStatement.use.search-web"), sonnetLabel, "1"],
            [translate(language, "aiStatement.use.sentence-checked"), sonnetLabel, "2"],
          ];
          expect(uses).toEqual(expectedUses);
          expect(checkedRows?.[1]?.[2]).toBe(sonnetLabel);

          // Mixed Note: add an older built-in sentence-checked entry; BOTH appear in Uses (built-in keeps half-width).
          const builtIn = await core.saveChatProvider({
            kind: "anthropic",
            apiKey: "sk-ant-test",
            modelId: "claude-haiku-5-5",
          });
          await core.recordAiUse([
            {
              mindId: mind.id,
              kind: "sentence-checked",
              providerId: builtIn.id,
              modelId: "claude-haiku-5-5",
              characters: 0,
              blockIds: [],
            },
          ]);
          const [mixedUses] = await statementTables(core, mind.id);
          expect(mixedUses).toEqual([
            ...expectedUses.slice(0, -1),
            [
              translate(language, "aiStatement.use.sentence-checked"),
              "Claude Haiku 5.5 (Anthropic)",
              "1",
            ],
            [translate(language, "aiStatement.use.sentence-checked"), sonnetLabel, "2"],
          ]);

          // Check record (PDF HTML + CSV) with reported model
          const savedRecord = await core.saveCheckRecord(mind.id);
          expect(savedRecord.status).toBe("saved");
          if (savedRecord.status !== "saved") return;
          const csvPath = savedRecord.file.path.replace(/\.pdf$/i, ".csv");
          const csv = await readFile(csvPath, "utf8");
          expect(csv).toContain(sonnetLabel);
          expect(csv).toContain(",Claude Sonnet 5.5,Claude Code,");
          expect(csv).not.toContain(translate(language, "checkRecord.notRecorded"));
          expect(lastPdfHtml).toContain(sonnetLabel);
          expect(lastPdfHtml).not.toContain(translate(language, "checkRecord.notRecorded"));

          // Figure schedule (read + Excel)
          const fig = await core.getFigureSchedule(mind.id);
          expect(fig.model).toEqual({
            providerId: null,
            modelId: "claude-sonnet-5-5[1m]",
            agent: "Claude Code",
          });
          const savedFig = await core.saveFigureScheduleExport(mind.id);
          expect(savedFig.status).toBe("saved");
          if (savedFig.status !== "saved") return;
          const figStrings = sheetInlineStrings(await readFile(savedFig.file.path));
          expect(figStrings).toContain(sonnetLabel);
          expect(figStrings).not.toContain(translate(language, "checkRecord.notRecorded"));

          // Unreported model: prints program name alone ("Claude Code") in statement, CSV, PDF HTML (B3), and schedule.
          const mindNoModel = await core.createMind({ title: "No Model Note" });
          const clientNoModel = await connectToMind(core, mindNoModel.id);
          writeMind(clientNoModel, [note("The ferry carried 212,000 passengers in 2025.")]);
          await clientNoModel.settled();

          mode = "ask-nomodel";
          const tNoModel = waitTurn(mindNoModel.id);
          expect(
            (
              await core.askInNote({
                mindId: mindNoModel.id,
                words: "Passengers?",
                pairingId: claude.pairing.id,
                conversationId: null,
              })
            ).kind,
          ).toBe("started");
          await tNoModel;

          mode = "check-nomodel";
          const checkNoModelDone = new Promise<void>((resolve) => {
            const off = core.on("agents.ownCheck", (ev) => {
              if (ev.mindId === mindNoModel.id) {
                off();
                resolve();
              }
            });
          });
          expect((await core.checkWithOwnAi(mindNoModel.id, claude.pairing.id)).kind).toBe(
            "started",
          );
          await checkNoModelDone;

          const [noModelUses] = await statementTables(core, mindNoModel.id);
          expect(noModelUses).toEqual([
            usesHeader(language),
            [translate(language, "aiStatement.use.answer"), "Claude Code", "1"],
            [translate(language, docUseKey), "Claude Code", "1"],
            [translate(language, "aiStatement.use.sentence-checked"), "Claude Code", "1"],
          ]);
          lastPdfHtml = "";
          const savedNoModelRec = await core.saveCheckRecord(mindNoModel.id);
          expect(savedNoModelRec.status).toBe("saved");
          if (savedNoModelRec.status === "saved") {
            const noModelCsv = await readFile(
              savedNoModelRec.file.path.replace(/\.pdf$/i, ".csv"),
              "utf8",
            );
            expect(noModelCsv).toContain(",Claude Code,Claude Code,");
            expect(noModelCsv).not.toContain("Claude Code (Claude Code)");
            expect(noModelCsv).not.toContain("Claude Code（Claude Code）");
            expect(noModelCsv).not.toContain(translate(language, "checkRecord.notRecorded"));
            // B3: PDF HTML prints "Claude Code" without duplicating the program name in brackets.
            expect(lastPdfHtml).toContain("Claude Code");
            expect(lastPdfHtml).not.toContain("Claude Code (Claude Code)");
            expect(lastPdfHtml).not.toContain("Claude Code（Claude Code）");
            expect(lastPdfHtml).not.toContain(translate(language, "checkRecord.notRecorded"));
          }
          const savedNoModelFig = await core.saveFigureScheduleExport(mindNoModel.id);
          expect(savedNoModelFig.status).toBe("saved");
          if (savedNoModelFig.status === "saved") {
            const strings = sheetInlineStrings(await readFile(savedNoModelFig.file.path));
            expect(strings).toContain("Claude Code");
            expect(strings).not.toContain("Claude Code (Claude Code)");
            expect(strings).not.toContain("Claude Code（Claude Code）");
            expect(strings).not.toContain(translate(language, "checkRecord.notRecorded"));
          }

          // B3 + M4a4/M4a5: multi-part sentence in PDF HTML checked by Codex (no model) and Claude Code (Sonnet).
          const partsMind = await core.createMind({ title: "Multi-part Check Note" });
          const partsClient = await connectToMind(core, partsMind.id);
          const partSentence = "The ferry ran twice and tickets cost five dollars.";
          writeMind(partsClient, [note(partSentence)]);
          await partsClient.settled();
          const partMark = checkWithParts(
            legacyCheckMark(randomUUID(), "part-req", partSentence, {
              modelId: null,
              agent: "Codex",
              state: "unsupported",
            }),
            [
              {
                span: { start: 0, end: 20 },
                kind: "fact",
                verdict: "supported",
                providerId: null,
                modelId: null,
                agent: "Codex",
                checkedAt: "2026-10-14T09:00:00.000Z",
                evidence: [],
                says: null,
                unsupported: null,
                calculation: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                versions: [],
                excluded: [],
                reason: null,
                detail: null,
              },
              {
                span: { start: 25, end: partSentence.length },
                kind: "fact",
                verdict: "unsupported",
                providerId: null,
                modelId: "claude-sonnet-5-5[1m]",
                agent: "Claude Code",
                checkedAt: "2026-10-14T09:05:00.000Z",
                evidence: [],
                says: null,
                unsupported: null,
                calculation: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                versions: [],
                excluded: [],
                reason: null,
                detail: null,
              },
            ],
          );
          partsClient.doc.transact(() => {
            const firstBlock = partsClient.blocks.get(0);
            if (firstBlock && "get" in firstBlock) {
              markSentence(
                firstBlock as Parameters<typeof markSentence>[0],
                0,
                partSentence.length,
                partMark,
              );
            }
          });
          await partsClient.settled();
          lastPdfHtml = "";
          const savedPartsRec = await core.saveCheckRecord(partsMind.id);
          expect(savedPartsRec.status).toBe("saved");
          expect(lastPdfHtml).toContain("Codex");
          expect(lastPdfHtml).not.toContain("Codex (Codex)");
          expect(lastPdfHtml).not.toContain("Codex（Codex）");
          expect(lastPdfHtml).toContain(sonnetLabel);
          expect(lastPdfHtml).not.toContain(translate(language, "checkRecord.notRecorded"));

          // Legacy pre-#4303 check mark (providerId: null, agent absent, modelId: "Claude Code"):
          // keeps "Not recorded" with no backfill (Ruling #2).
          const legacyMind = await core.createMind({ title: "Legacy Note" });
          const legacyClient = await connectToMind(core, legacyMind.id);
          writeMind(legacyClient, [note("The ferry carried 212,000 passengers in 2025.")]);
          await legacyClient.settled();
          const legacyMark = legacyCheckMark(
            randomUUID(),
            "legacy-req",
            "The ferry carried 212,000 passengers in 2025.",
          );
          legacyClient.doc.transact(() => {
            const firstBlock = legacyClient.blocks.get(0);
            if (firstBlock && "get" in firstBlock) {
              markSentence(
                firstBlock as Parameters<typeof markSentence>[0],
                0,
                legacyMark.text.length,
                legacyMark,
              );
            }
          });
          await legacyClient.settled();
          const savedLegacyRec = await core.saveCheckRecord(legacyMind.id);
          expect(savedLegacyRec.status).toBe("saved");
          if (savedLegacyRec.status === "saved") {
            const legacyCsv = await readFile(
              savedLegacyRec.file.path.replace(/\.pdf$/i, ".csv"),
              "utf8",
            );
            expect(legacyCsv).toContain(
              `,Claude Code,${translate(language, "checkRecord.notRecorded")},`,
            );
          }
          const savedLegacyFig = await core.saveFigureScheduleExport(legacyMind.id);
          expect(savedLegacyFig.status).toBe("saved");
          if (savedLegacyFig.status === "saved") {
            const strings = sheetInlineStrings(await readFile(savedLegacyFig.file.path));
            expect(strings).toContain(translate(language, "checkRecord.notRecorded"));
          }

          // After restarting the core, persisted own_ai_turns.model and durable ai_use rows survive.
          closed = true;
          core.close();
          const reopened = startCore(dataDir, { paths: { documents: exportsDir } });
          try {
            const turnsAfter = await reopened.noteTurnsForMind(mind.id);
            expect(turnsAfter.map((each) => each.model ?? null)).toEqual([
              "claude-sonnet-5-5[1m]",
              "claude-haiku-5-5",
              null,
              "claude-sonnet-5-5[1m]",
            ]);
            const [afterRestartUses] = await statementTables(reopened, mind.id);
            expect(afterRestartUses).toEqual(mixedUses);
          } finally {
            reopened.close();
          }
        } finally {
          if (!closed) core.close();
        }
      }, 60_000);
    }
  }

  // protects=deleting a conversation, disconnecting the AI, or revoking hosted-agents consent keeps the durable own-AI reply and search/documents-readable counts in the AI-use statement (#4303 B2, #4392); fails_when=statement reads from own_ai_turns or forget() wipes ai_use rows
  test.each([false, true])(
    "deleting the conversation, disconnecting the AI, or revoking consent keeps AI-use counts intact (B2, conversation files %s)",
    async (files) => {
      let folderLookup: ((key: string) => Promise<string>) | undefined;
      const makeRunner = (): OwnAiRunner => ({
        installed: async () => true,
        purge: async () => true,
        choosesModes: (c) => c === "claude-code",
        status: async () => ({ kind: "ready" }),
        async run(request: RunRequest): Promise<RunEnd> {
          request.started?.();
          if (files && request.conversation) {
            expect(request.instructions).not.toContain("could not lay out");
            expect(request.prompt).not.toContain("could not lay out");
          }
          request.progress?.({ kind: "model", model: "claude-sonnet-5-5[1m]" });
          const agent = await connectLegacyAgent(request.server);
          try {
            if (files && request.conversation && folderLookup) {
              const dir = await folderLookup(request.conversation.key);
              const docRel = await firstMirroredDoc(dir);
              request.progress?.({
                kind: "own",
                id: "read-doc",
                state: "going",
                action: { kind: "read", value: docRel, inFolder: true },
              });
              request.progress?.({
                kind: "own",
                id: "read-doc",
                state: "done",
                action: { kind: "read", value: docRel, inFolder: true },
              });
            } else {
              await agent.callTool({ name: "search", arguments: { query: "212,000" } });
            }
            request.progress?.({
              kind: "own",
              id: "ws-1",
              state: "done",
              action: { kind: "search", value: "ferry 2025" },
            });
            return { kind: "finished", reply: "The ferry carried 212,000 passengers." };
          } finally {
            await agent.close();
          }
        },
      });

      const wired = await withFilesStore(makeRunner(), files);
      folderLookup = wired.folderFor;
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          ...(wired.conversationFiles && {
            conversationFiles: true,
            conversationFilesStore: wired.conversationFilesStore,
          }),
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Ferry.md",
            "# Ferry\n\nIn 2025, the ferry carried 212,000 passengers.\n",
          ),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });

        const runOneAsk = async (title: string) => {
          const claude = await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });
          const mind = await core.createMind({ title });
          const done = new Promise<void>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.mindId === mind.id && ev.state !== "working") {
                off();
                resolve();
              }
            });
          });
          const started = await core.askInNote({
            mindId: mind.id,
            words: "How many passengers?",
            pairingId: claude.pairing.id,
          });
          expect(started.kind).toBe("started");
          await done;
          const [before] = await statementTables(core, mind.id);
          expect(before).toEqual([
            usesHeader("en"),
            ["Answers written", "Claude Sonnet 5.5 (Claude Code)", "1"],
            [
              files
                ? "Requests where the AI could read the author’s own Documents"
                : "Searches of the author’s own Documents",
              "Claude Sonnet 5.5 (Claude Code)",
              "1",
            ],
            ["Web searches", "Claude Sonnet 5.5 (Claude Code)", "1"],
          ]);
          return {
            mind,
            pairing: claude.pairing,
            conversationId: started.kind === "started" ? started.conversationId : "",
            before,
          };
        };

        // 1. Delete the conversation
        const a = await runOneAsk("Delete Conv Note");
        await core.deleteNoteConversation(a.conversationId);
        expect((await core.listNoteConversations()).filter((e) => e.mindId === a.mind.id)).toEqual(
          [],
        );
        expect((await statementTables(core, a.mind.id))[0]).toEqual(a.before);
        await core.disconnectAgent(a.pairing.id);

        // 2. Disconnect the AI
        const b = await runOneAsk("Disconnect Note");
        await core.disconnectAgent(b.pairing.id);
        expect((await core.listNoteConversations()).filter((e) => e.mindId === b.mind.id)).toEqual(
          [],
        );
        expect((await statementTables(core, b.mind.id))[0]).toEqual(b.before);

        // 3. Take consent back and Disconnect (Disconnect actually forgets the conversation)
        const c = await runOneAsk("Revoke And Disconnect Note");
        await core.revokeConsent("hosted-agents", `agent:${c.pairing.id}`);
        await core.disconnectAgent(c.pairing.id);
        expect((await core.listNoteConversations()).filter((e) => e.mindId === c.mind.id)).toEqual(
          [],
        );
        expect((await statementTables(core, c.mind.id))[0]).toEqual(c.before);
      } finally {
        core.close();
      }
    },
    60_000,
  );

  // protects=countUnrecordedChecks matches by checkRequest id rather than label string, so legacy own-AI checks are never hidden by a newer no-model check, altered marks never double-count, and mixed built-in + legacy own-AI checks count both (#4303 B4/M3); fails_when=matching falls back to model label string or all-or-nothing recorded check
  test("matches checks by check_request id: keeps legacy own-AI checks alongside new checks and never double-counts (B4/M3)", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      // (a) 3 legacy main own-AI checks (no ai_use rows) + 1 new no-model own-AI check -> total 4
      const mindA = await core.createMind({ title: "Legacy Plus New" });
      const clientA = await connectToMind(core, mindA.id);
      const sentences = ["One fact.", "Two fact.", "Three fact.", "Four fact."];
      writeMind(
        clientA,
        sentences.map((s) => note(s)),
      );
      await clientA.settled();
      clientA.doc.transact(() => {
        for (const [i, text] of sentences.entries()) {
          const el = clientA.blocks.get(i);
          if (el && "get" in el) {
            markSentence(
              el as Parameters<typeof markSentence>[0],
              0,
              text.length,
              legacyCheckMark(
                `chk-${i}`,
                i < 3 ? `legacy-${i}` : "new-req-4",
                text,
                i === 3 ? { modelId: null, agent: "Claude Code" } : {},
              ),
            );
          }
        }
      });
      await clientA.settled();
      await core.recordAiUse([
        {
          mindId: mindA.id,
          kind: "sentence-checked",
          providerId: null,
          modelId: null,
          agent: "Claude Code",
          checkRequest: "new-req-4",
          characters: 0,
          blockIds: [],
        },
      ]);
      expect((await statementTables(core, mindA.id))[0]).toEqual([
        usesHeader("en"),
        ["Sentences checked against the Documents", "Claude Code", "4"],
      ]);

      // (b) Altered mark whose label differs from ai_use row, same check_request -> never double-counts!
      const mindB = await core.createMind({ title: "No Double Count" });
      const clientB = await connectToMind(core, mindB.id);
      writeMind(clientB, [note("Alpha sentence."), note("Beta sentence.")]);
      await clientB.settled();
      clientB.doc.transact(() => {
        for (const [i, text] of ["Alpha sentence.", "Beta sentence."].entries()) {
          const el = clientB.blocks.get(i);
          if (el && "get" in el) {
            markSentence(
              el as Parameters<typeof markSentence>[0],
              0,
              text.length,
              legacyCheckMark(`mut-${i}`, "req-same", text, {
                modelId: "claude-sonnet-5-5[1m]",
                agent: undefined,
              }),
            );
          }
        }
      });
      await clientB.settled();
      await core.recordAiUse([
        {
          mindId: mindB.id,
          kind: "sentence-checked",
          providerId: null,
          modelId: "claude-sonnet-5-5[1m]",
          agent: "Claude Code",
          checkRequest: "req-same",
          characters: 0,
          blockIds: [],
        },
        {
          mindId: mindB.id,
          kind: "sentence-checked",
          providerId: null,
          modelId: "claude-sonnet-5-5[1m]",
          agent: "Claude Code",
          checkRequest: "req-same",
          characters: 0,
          blockIds: [],
        },
      ]);
      expect((await statementTables(core, mindB.id))[0]).toEqual([
        usesHeader("en"),
        ["Sentences checked against the Documents", "Claude Sonnet 5.5 (Claude Code)", "2"],
      ]);

      // (c) Mixed Note: built-in ai_use row + legacy own-AI page mark with no ai_use row -> BOTH counted (M3)
      const mindC = await core.createMind({ title: "Mixed Legacy" });
      const clientC = await connectToMind(core, mindC.id);
      writeMind(clientC, [note("Built-in sentence."), note("Own-AI sentence.")]);
      await clientC.settled();
      const builtIn = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId: "claude-haiku-5-5",
      });
      clientC.doc.transact(() => {
        const el0 = clientC.blocks.get(0);
        const el1 = clientC.blocks.get(1);
        if (el0 && "get" in el0) {
          markSentence(
            el0 as Parameters<typeof markSentence>[0],
            0,
            "Built-in sentence.".length,
            legacyCheckMark("bi-1", "bi-req", "Built-in sentence.", {
              providerId: builtIn.id,
              modelId: "claude-haiku-5-5",
              outside: undefined,
            }),
          );
        }
        if (el1 && "get" in el1) {
          markSentence(
            el1 as Parameters<typeof markSentence>[0],
            0,
            "Own-AI sentence.".length,
            legacyCheckMark("own-1", "own-legacy-req", "Own-AI sentence.", {
              modelId: null,
              agent: "Claude Code",
              outside: true,
            }),
          );
        }
      });
      await clientC.settled();
      await core.recordAiUse([
        {
          mindId: mindC.id,
          kind: "sentence-checked",
          providerId: builtIn.id,
          modelId: "claude-haiku-5-5",
          characters: 0,
          blockIds: [],
        },
      ]);
      expect((await statementTables(core, mindC.id))[0]).toEqual([
        usesHeader("en"),
        ["Sentences checked against the Documents", "Claude Code", "1"],
        ["Sentences checked against the Documents", "Claude Haiku 5.5 (Anthropic)", "1"],
      ]);
    } finally {
      core.close();
    }
  });

  // protects=ownAiModelName uses exact catalog names and prints unlisted ids verbatim without regex guessing (#4303 Follow-up 1); fails_when=unlisted ids like claude-sonnet-4.5 or claude-opus-4-20250514 are mangled into wrong version names
  test("ownAiModelName never guesses unknown model ids (Follow-up 1)", () => {
    expect(ownAiModelName("claude-sonnet-5-5[1m]")).toBe("Claude Sonnet 5.5");
    expect(ownAiModelName("claude-haiku-5-5")).toBe("Claude Haiku 5.5");
    expect(ownAiModelName("gpt-5.4")).toBe("GPT-5.4");
    expect(ownAiModelName("claude-sonnet-4.5")).toBe("claude-sonnet-4.5");
    expect(ownAiModelName("claude-opus-5.5")).toBe("claude-opus-5.5");
    expect(ownAiModelName("claude-opus-4-20250514")).toBe("claude-opus-4-20250514");
    expect(ownAiModelName("auto")).toBe("auto");
    expect(ownAiModelName("custom-model[1m]")).toBe("custom-model[1m]");
  });

  // protects=re-checking an own-AI part with a built-in model never inherits the earlier own-AI agent; fails_when=inheritJudgeIdentity copies fallback.agent onto a built-in part
  test("built-in part re-check does not inherit an earlier own-AI agent", () => {
    const ownAiFallback = { providerId: null, modelId: null, agent: "Claude Code" };
    expect(
      inheritJudgeIdentity(
        { providerId: "p-anthropic", modelId: "claude-haiku-5-5" },
        ownAiFallback,
      ),
    ).toEqual({
      providerId: "p-anthropic",
      modelId: "claude-haiku-5-5",
    });
    expect(inheritJudgeIdentity({}, ownAiFallback)).toEqual(ownAiFallback);
    const baseCheck = legacyCheckMark("chk-1", "req-1", "The ferry ran twice.", {
      modelId: null,
      agent: "Claude Code",
      checkedAt: "2026-04-01T10:00:00.000Z",
      scope: { folderId: null, widened: true },
    });
    const merged = checkWithParts(baseCheck, [
      {
        span: { start: 0, end: 10 },
        kind: "fact",
        verdict: "unsupported",
        evidence: [],
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        reason: null,
        detail: null,
      },
      {
        span: { start: 11, end: 20 },
        kind: "fact",
        verdict: "unsupported",
        providerId: "p-anthropic",
        modelId: "claude-haiku-5-5",
        checkedAt: "2026-04-01T11:00:00.000Z",
        evidence: [],
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        reason: null,
        detail: null,
      },
    ]);
    expect(merged.parts?.[0]?.agent).toBe("Claude Code");
    expect(merged.parts?.[1]?.agent).toBeUndefined();
    expect(checkedWith(merged)?.models).toEqual([
      { providerId: null, modelId: null, agent: "Claude Code" },
      { providerId: "p-anthropic", modelId: "claude-haiku-5-5" },
    ]);
  });

  // protects=ownAiTurnUses and recordOutsideCheckUse filter failed/stopped/empty/denied/reply/nothing_to_check cases and clamp overlong model ids (#4303 M1g/M1j/M1k/M3c/M3d/M3e); fails_when=non-run steps, edit-turn replies, reply checks, or nothing_to_check verdicts are miscounted
  test("ownAiTurnUses and recordOutsideCheckUse handle edge cases accurately", () => {
    // Failed turn: completed searches counted, reply not counted
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "failed",
        reply: "partial",
        changedThisNote: false,
        steps: [
          { kind: "call", tool: "search", summary: "ferry", done: true },
          { kind: "call", tool: "search", summary: "stopped", done: true, stopped: true },
          { kind: "call", tool: "search", summary: "pending", done: false },
          { kind: "own", action: { kind: "search", value: "ferry" } },
          { kind: "own", action: { kind: "search", value: "denied" }, by: "deny" },
          { kind: "own", action: { kind: "search", value: "refused" }, by: "refused" },
        ],
      }).map((r) => [r.kind, r.modelId, r.agent]),
    ).toEqual([
      ["search-documents", "claude-sonnet-5-5", "Claude Code"],
      ["search-web", "claude-sonnet-5-5", "Claude Code"],
    ]);

    // Empty reply and changedThisNote emit no answer row
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "landed",
        reply: "   ",
        changedThisNote: false,
        steps: [],
      }),
    ).toEqual([]);
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "landed",
        reply: "Edited the paragraph.",
        changedThisNote: true,
        steps: [{ kind: "call", tool: "search", summary: "ferry", done: true }],
      }).map((r) => r.kind),
    ).toEqual(["search-documents"]);

    // Checked turn (via report_check step or checkedThisNote) emits searches only, never answer
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "landed",
        reply: "Checked both sentences.",
        changedThisNote: false,
        steps: [
          { kind: "call", tool: "search", summary: "ferry", done: true },
          { kind: "call", tool: "report_check", summary: "checked", done: true },
        ],
      }).map((r) => r.kind),
    ).toEqual(["search-documents"]);
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "landed",
        reply: "Checked the note.",
        changedThisNote: false,
        checkedThisNote: true,
        steps: [],
      }),
    ).toEqual([]);
    expect(
      ownAiTurnUses({
        mindId: "mind-1",
        agent: "Claude Code",
        modelId: "claude-sonnet-5-5",
        outcome: "landed",
        reply: "Checked another note.",
        changedThisNote: false,
        steps: [
          { kind: "call", tool: "report_check", summary: "checked", done: true, mindId: "mind-2" },
        ],
      }).map((r) => r.kind),
    ).toEqual(["answer"]);

    // recordOutsideCheckUse: clamps modelId, maps not_checked -> sentence-asked, skips nothing_to_check & reply checks
    const recorded: RecordAiUseInput[] = [];
    recordOutsideCheckUse(
      {
        ok: true,
        value: {
          request: "chk-req-9",
          verdicts: [
            { id: "c1", verdict: "supported" },
            { id: "c2", verdict: "not_checked" },
            { id: "c3", verdict: "nothing_to_check" },
          ],
        },
      },
      "mind-1",
      "Claude Code",
      "x".repeat(250),
      (inputs) => void recorded.push(...inputs),
    );
    expect(recorded.map((r) => [r.kind, r.checkRequest, r.modelId?.length])).toEqual([
      ["sentence-checked", "chk-req-9", 200],
      ["sentence-asked", "chk-req-9", 200],
    ]);

    // recordOutsideCheckUse: write failure is isolated and never fails the Check result
    const checkWarnings: [string, Record<string, unknown>][] = [];
    const checkPayload = {
      ok: true,
      value: { request: "chk-req-err", verdicts: [{ id: "c1", verdict: "supported" as const }] },
    };
    const returned = recordOutsideCheckUse(
      checkPayload,
      "mind-1",
      "Claude Code",
      "claude-sonnet-5-5",
      () => {
        throw new Error("ai_use write failed");
      },
      { warn: (event, data) => void checkWarnings.push([event, data]) },
    );
    expect(returned).toBe(checkPayload);
    expect(checkWarnings).toEqual([
      ["checks.outsideAiUse.failed", { mindId: "mind-1", request: "chk-req-err", error: "Error" }],
    ]);

    const replyRecorded: RecordAiUseInput[] = [];
    recordOutsideCheckUse(
      { ok: true, value: { request: "r", verdicts: [{ id: "c1", verdict: "supported" }] } },
      replyTargetId("turn-1"),
      "Claude Code",
      "claude-sonnet-5-5",
      (inputs) => void replyRecorded.push(...inputs),
    );
    expect(replyRecorded).toEqual([]);

    // Isolates recordAiUse failures (e.g. Note deleted mid-turn) so endTurn never suppresses completion.
    const reported: unknown[] = [];
    expect(() =>
      recordOwnAiTurnUses(
        () => {
          throw new Error("deleted");
        },
        "deleted-mind",
        "Claude Code",
        "claude-sonnet-5-5",
        { outcome: "stopped", problem: null },
        "",
        { steps: [{ kind: "call", tool: "search", summary: "q", done: true }] },
        0,
        [],
        (err) => void reported.push(err),
      ),
    ).not.toThrow();
    expect(reported).toHaveLength(1);
  });

  // protects=deleting a Note for good (directly or with its Folder) removes its ai_use rows in the same transaction while keeping other Notes' rows across restart (#4303 B2); fails_when=ai_use rows outlive permanent deletion of their Note
  test("deleting a Note for good (directly or with its Folder) drops its ai_use rows while keeping other Notes' rows", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    let keptMindId = "";
    let folderKeptMindId = "";
    let deletedMindId = "";
    let deletedFolderMindId = "";
    try {
      const mindDeleted = await core.createMind({ title: "Doomed Note" });
      const mindKept = await core.createMind({ title: "Kept Note" });
      const folder = await core.createLibraryGroup({ name: "Archive", description: "" });
      const folderMindDeleted = await core.createMind({
        title: "Doomed Folder Note",
        folderId: folder.id,
      });
      const folderMindKept = await core.createMind({
        title: "Live Folder Note",
        folderId: folder.id,
      });
      deletedMindId = mindDeleted.id;
      keptMindId = mindKept.id;
      deletedFolderMindId = folderMindDeleted.id;
      folderKeptMindId = folderMindKept.id;

      const makeRow = (mindId: string, kind: RecordAiUseInput["kind"]): RecordAiUseInput => ({
        mindId,
        kind,
        providerId: null,
        modelId: "claude-sonnet-5-5",
        agent: "Claude Code",
        characters: 0,
        blockIds: [],
      });
      await core.recordAiUse([
        makeRow(mindDeleted.id, "answer"),
        makeRow(mindDeleted.id, "search-documents"),
        makeRow(mindDeleted.id, "search-web"),
        makeRow(mindDeleted.id, "sentence-checked"),
        makeRow(mindDeleted.id, "outside-agent-change-accepted"),
        makeRow(mindKept.id, "answer"),
        makeRow(mindKept.id, "search-documents"),
        makeRow(folderMindDeleted.id, "answer"),
        makeRow(folderMindDeleted.id, "search-documents"),
        makeRow(folderMindKept.id, "answer"),
      ]);
      expect((await core.getAiUseStatus()).entries).toBe(10);

      // 1. Delete mindDeleted for good -> its 5 rows go immediately, mindKept & folder Notes stay.
      await core.deleteMind(mindDeleted.id);
      await core.deletePermanently([{ kind: "mind", id: mindDeleted.id }]);
      expect((await core.listAiUse()).filter((e) => e.mindId === mindDeleted.id)).toEqual([]);
      expect((await core.listAiUse()).filter((e) => e.mindId === mindKept.id)).toHaveLength(2);
      expect((await core.getAiUseStatus()).entries).toBe(5);

      // 2. Delete a Note in a Folder and delete the Folder too, then delete both for good:
      //    the deleted Note's rows go, while the live Note that left the Folder stays.
      await core.deleteMind(folderMindDeleted.id);
      await core.deleteLibraryGroup(folder.id);
      await core.deletePermanently([
        { kind: "folder", id: folder.id },
        { kind: "mind", id: folderMindDeleted.id },
      ]);
      expect((await core.listAiUse()).filter((e) => e.mindId === folderMindDeleted.id)).toEqual([]);
      expect((await core.listAiUse()).filter((e) => e.mindId === folderMindKept.id)).toHaveLength(
        1,
      );
      expect((await core.getAiUseStatus()).entries).toBe(3);
    } finally {
      core.close();
    }

    // 3. Restart core: deleted Notes' rows stay gone and kept Notes' rows survive.
    const restarted = startCore(dataDir);
    try {
      const rows = await restarted.listAiUse();
      expect(rows.filter((e) => e.mindId === deletedMindId)).toEqual([]);
      expect(rows.filter((e) => e.mindId === deletedFolderMindId)).toEqual([]);
      expect(rows.filter((e) => e.mindId === keptMindId)).toHaveLength(2);
      expect(rows.filter((e) => e.mindId === folderKeptMindId)).toHaveLength(1);
      expect((await restarted.getAiUseStatus()).entries).toBe(3);
    } finally {
      restarted.close();
    }
  });

  // protects=a Check asked for in the Note's conversation counts as checks and searches/documents-readable, never also as an Answer, and a failing ai_use write never fails report_check (#4303, #4392); fails_when=conversation check emits an extra Answer row or ai_use write failure breaks report_check
  test.each([false, true])(
    "a Check in the conversation counts as checks and searches without an Answer row, and report_check survives an ai_use write failure (conversation files %s)",
    async (files) => {
      let checkRun = 0;
      let targetMindId = "";
      let folderLookup: ((key: string) => Promise<string>) | undefined;
      const makeRunner = (): OwnAiRunner => ({
        installed: async () => true,
        purge: async () => true,
        choosesModes: (c) => c === "claude-code",
        status: async () => ({ kind: "ready" }),
        async run(request: RunRequest): Promise<RunEnd> {
          request.started?.();
          if (files && request.conversation) {
            expect(request.instructions).not.toContain("could not lay out");
            expect(request.prompt).not.toContain("could not lay out");
          }
          request.progress?.({ kind: "model", model: "claude-sonnet-5-5" });
          const agent = await connectLegacyAgent(request.server);
          try {
            checkRun += 1;
            let citeArg: unknown;
            if (files && request.conversation && folderLookup) {
              const dir = await folderLookup(request.conversation.key);
              const docRel = await firstMirroredDoc(dir);
              request.progress?.({
                kind: "own",
                id: `read-check-${checkRun}`,
                state: "going",
                action: { kind: "read", value: docRel, inFolder: true },
              });
              request.progress?.({
                kind: "own",
                id: `read-check-${checkRun}`,
                state: "done",
                action: { kind: "read", value: docRel, inFolder: true },
              });
              citeArg = { file: docRel, quote: "the ferry carried 212,000 passengers" };
            } else {
              const { passages } = structured<{ passages: { passageId: string }[] }>(
                await agent.callTool({ name: "search", arguments: { query: "212,000" } }),
              );
              const { citations } = structured<{ citations: { cite: string | null }[] }>(
                await agent.callTool({
                  name: "cite",
                  arguments: {
                    citations: passages.map(({ passageId }) => ({
                      passageId,
                      quote: "the ferry carried 212,000 passengers",
                    })),
                  },
                }),
              );
              const cite = citations.find((c) => c.cite !== null)?.cite ?? "";
              expect(cite).not.toBe("");
              citeArg = cite;
            }
            const task = structured<{ task: string; sentences: { n: number }[] }>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: targetMindId, again: checkRun > 1 },
              }),
            );
            structured(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: targetMindId,
                  task: task.task,
                  results: task.sentences.map((s) => ({
                    n: s.n,
                    verdict: "supported",
                    cites: [citeArg],
                  })),
                },
              }),
            );
            return { kind: "finished", reply: "Checked the sentence: supported." };
          } finally {
            await agent.close();
          }
        },
      });

      const wired = await withFilesStore(makeRunner(), files);
      folderLookup = wired.folderFor;
      const { core, dataDir } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          ...(wired.conversationFiles && {
            conversationFiles: true,
            conversationFilesStore: wired.conversationFilesStore,
          }),
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Ferry.md",
            "# Ferry\n\nIn 2025, the ferry carried 212,000 passengers.\n",
          ),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const mind = await core.createMind({ title: "Conversation Check" });
        targetMindId = mind.id;
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note("In 2025, the ferry carried 212,000 passengers.")]);
        await client.settled();

        const waitTurn = () =>
          new Promise<string>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.mindId === mind.id && ev.state !== "working") {
                off();
                resolve(ev.state);
              }
            });
          });

        const firstDone = waitTurn();
        const started = await core.askInNote({
          mindId: mind.id,
          words: "Check this note.",
          pairingId: claude.pairing.id,
        });
        expect(started.kind).toBe("started");
        expect(await firstDone).toBe("landed");

        const [uses] = await statementTables(core, mind.id);
        expect(uses).toEqual([
          usesHeader("en"),
          [
            files
              ? "Requests where the AI could read the author’s own Documents"
              : "Searches of the author’s own Documents",
            "Claude Sonnet 5.5 (Claude Code)",
            "1",
          ],
          ["Sentences checked against the Documents", "Claude Sonnet 5.5 (Claude Code)", "1"],
        ]);

        // Block inserts into ai_use via a trigger: report_check still lands cleanly without failing.
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          db.run(
            "CREATE TRIGGER block_ai_use BEFORE INSERT ON ai_use BEGIN SELECT RAISE(ABORT, 'ai_use_blocked'); END;",
          );
        } finally {
          db.close();
        }
        const secondDone = waitTurn();
        const second = await core.askInNote({
          mindId: mind.id,
          words: "Check this note again.",
          pairingId: claude.pairing.id,
        });
        expect(second.kind).toBe("started");
        expect(await secondDone).toBe("landed");
        expect(checkRun).toBe(2);
      } finally {
        core.close();
      }
    },
    60_000,
  );

  // protects=on the conversation-files path, documents-readable is recorded for any program (even without file-read events) only when >= 1 Document was laid out and the turn ran and ended answered/changed/checked (never for 0 Documents, layout failure, refusal before run, or bare failure), stays separate from search-documents, and mirrored read steps persist done: true/false (#4392); fails_when=documents-readable leaks on empty/failed/refused runs, conflates with search-documents, or drops step.done
  test("documents-readable rules across empty layout, layout failure, refusal, non-file-event program, and mirrored step done (#4392)", async () => {
    // 1. Non-file-event client (Antigravity) with 1 Document laid out, plus existing search-documents row kept separate.
    {
      let outcomeMode: "landed" | "failed" = "landed";
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        async run(request) {
          request.started?.();
          expect(request.instructions).not.toContain("could not lay out");
          if (outcomeMode === "failed") return { kind: "failed", reason: "other" };
          return { kind: "finished", reply: "Answer from files." };
        },
      };
      const wired = await withFilesStore(runner, true);
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        if (!doc) throw new Error("Missing doc");
        const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
        const emptyFolder = await core.createLibraryGroup({ name: "Empty", description: "" });
        await core.assignDocumentGroup(doc.id, shared.id);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const agy = await core.connectAgent({
          name: "Antigravity",
          client: "antigravity",
          folderIds: [shared.id, emptyFolder.id],
          propose: true,
        });
        const mindWithDoc = await core.createMind({ title: "With Doc", folderId: shared.id });
        const waitEnd = (mindId: string) =>
          new Promise<string>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.mindId === mindId && ev.state !== "working") {
                off();
                resolve(ev.state);
              }
            });
          });

        // Answered turn on Antigravity (emits zero file-read events): records documents-readable = 1.
        const done1 = waitEnd(mindWithDoc.id);
        expect(
          (
            await core.askInNote({
              mindId: mindWithDoc.id,
              words: "How many ships?",
              pairingId: agy.pairing.id,
            })
          ).kind,
        ).toBe("started");
        expect(await done1).toBe("landed");

        // Bare failed turn (no answer, no change, no check): must NOT increment documents-readable.
        outcomeMode = "failed";
        const doneFail = waitEnd(mindWithDoc.id);
        expect(
          (
            await core.askInNote({
              mindId: mindWithDoc.id,
              words: "Fail this turn.",
              pairingId: agy.pairing.id,
            })
          ).kind,
        ).toBe("started");
        expect(await doneFail).toBe("failed");

        // Refused before run (Local mode): must NOT increment documents-readable.
        outcomeMode = "landed";
        await core.setLocalOnly(true);
        await expect(
          core.askInNote({
            mindId: mindWithDoc.id,
            words: "Blocked by local mode.",
            pairingId: agy.pairing.id,
          }),
        ).rejects.toMatchObject({ wording: { key: "error.agent.notConnectedNamed" } });
        await core.setLocalOnly(false);

        // Refused before run (no access to Note's Folder): must NOT increment documents-readable.
        const privateFolder = await core.createLibraryGroup({ name: "Private", description: "" });
        const privateMind = await core.createMind({
          title: "Private Mind",
          folderId: privateFolder.id,
        });
        await expect(
          core.askInNote({
            mindId: privateMind.id,
            words: "Outside reach.",
            pairingId: agy.pairing.id,
          }),
        ).rejects.toMatchObject({ wording: { key: "error.agent.cantAskNamed" } });
        expect((await statementTables(core, privateMind.id))[0]).toBeUndefined();

        // Pre-existing search-documents row stays separate from documents-readable.
        await core.recordAiUse([
          {
            mindId: mindWithDoc.id,
            kind: "search-documents",
            providerId: null,
            modelId: null,
            agent: "Antigravity",
            characters: 0,
            blockIds: [],
          },
        ]);

        const [usesWithDoc] = await statementTables(core, mindWithDoc.id);
        expect(usesWithDoc).toEqual([
          usesHeader("en"),
          ["Answers written", "Antigravity", "1"],
          ["Searches of the author’s own Documents", "Antigravity", "1"],
          ["Requests where the AI could read the author’s own Documents", "Antigravity", "1"],
        ]);

        // 2. Folder with 0 Documents (even with another Note in reach): must NOT record documents-readable.
        const agyEmpty = await core.connectAgent({
          name: "Antigravity Empty",
          client: "antigravity",
          folderIds: [emptyFolder.id],
          propose: true,
        });
        await core.createMind({ title: "Other Note Only", folderId: emptyFolder.id });
        const mindEmpty = await core.createMind({ title: "No Docs", folderId: emptyFolder.id });
        const doneEmpty = waitEnd(mindEmpty.id);
        expect(
          (
            await core.askInNote({
              mindId: mindEmpty.id,
              words: "Anything in this folder?",
              pairingId: agyEmpty.pairing.id,
            })
          ).kind,
        ).toBe("started");
        expect(await doneEmpty).toBe("landed");
        const [usesEmpty] = await statementTables(core, mindEmpty.id);
        expect(usesEmpty).toEqual([
          usesHeader("en"),
          ["Answers written", "Antigravity Empty", "1"],
        ]);
      } finally {
        core.close();
      }
    }

    // 3. Layout failure (filesUnavailable): must NOT record documents-readable.
    {
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        async run(request) {
          request.started?.();
          expect(request.instructions).toContain("could not lay out");
          return { kind: "finished", reply: "I could not read the files right now." };
        },
      };
      const wired = await withFilesStore(runner, true, { failSync: true });
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        if (!doc) throw new Error("Missing doc");
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const agy = await core.connectAgent({
          name: "Antigravity",
          client: "antigravity",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const mind = await core.createMind({ title: "Unavailable Layout" });
        const done = new Promise<string>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.mindId === mind.id && ev.state !== "working") {
              off();
              resolve(ev.state);
            }
          });
        });
        await core.askInNote({
          mindId: mind.id,
          words: "Read Harbour.",
          pairingId: agy.pairing.id,
        });
        expect(await done).toBe("landed");
        const [uses] = await statementTables(core, mind.id);
        expect(uses).toEqual([usesHeader("en"), ["Answers written", "Antigravity", "1"]]);
      } finally {
        core.close();
      }
    }

    // 4. Mirrored file-read steps set done: true on finished read and done: false on failed read.
    {
      let folderLookup: ((key: string) => Promise<string>) | undefined;
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: (c) => c === "claude-code",
        status: async () => ({ kind: "ready" }),
        async run(request) {
          request.started?.();
          const dir =
            request.conversation && folderLookup
              ? await folderLookup(request.conversation.key)
              : "";
          const docRel = await firstMirroredDoc(dir);
          request.progress?.({
            kind: "own",
            id: "step-ok",
            state: "going",
            action: { kind: "read", value: docRel, inFolder: true },
          });
          request.progress?.({
            kind: "own",
            id: "step-ok",
            state: "done",
            action: { kind: "read", value: docRel, inFolder: true },
          });
          request.progress?.({
            kind: "own",
            id: "step-fail",
            state: "going",
            action: { kind: "read", value: docRel, inFolder: true },
          });
          request.progress?.({
            kind: "own",
            id: "step-fail",
            state: "failed",
            action: { kind: "read", value: docRel, inFolder: true },
          });
          return { kind: "finished", reply: "Read done." };
        },
      };
      const wired = await withFilesStore(runner, true);
      folderLookup = wired.folderFor;
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const mind = await core.createMind({ title: "Mirrored Step Done" });
        const done = new Promise<string>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.mindId === mind.id && ev.state !== "working") {
              off();
              resolve(ev.state);
            }
          });
        });
        const started = await core.askInNote({
          mindId: mind.id,
          words: "Read Harbour.",
          pairingId: claude.pairing.id,
        });
        expect(started.kind).toBe("started");
        expect(await done).toBe("landed");
        const turns =
          started.kind === "started" ? await core.noteConversation(started.conversationId) : [];
        const readSteps = (turns[0]?.steps ?? []).filter(
          (step) => step.kind === "call" && step.tool === "read_passages",
        );
        expect(readSteps).toHaveLength(2);
        expect(readSteps[0]).toMatchObject({ kind: "call", tool: "read_passages", done: true });
        expect(readSteps[1]).toMatchObject({ kind: "call", tool: "read_passages", done: false });
      } finally {
        core.close();
      }
    }
  }, 60_000);

  test("stopped turns and lost-conversation retries follow the documents-readable rule (#4392)", async () => {
    // 1. Stopped turns on the files path:
    //    - stopped before any answer: counts nowhere (0)
    //    - stopped after partial words: counts under answer and documents-readable (1)
    //    - stopped after a change with an empty reply: counts under documents-readable (1), not answer
    {
      let activeMode: "silent" | "partial" | "edit-silent" = "silent";
      let activeMindId = "";
      let onStarted: (() => void) | null = null;
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: (c) => c === "claude-code",
        status: async () => ({ kind: "ready" }),
        async run(request) {
          request.started?.();
          if (activeMode === "partial") {
            request.progress?.({
              kind: "said",
              text: "Berth 4 holds 12 ships.",
              delta: "Berth 4 holds 12 ships.",
            });
          } else if (activeMode === "edit-silent") {
            const agent = await connectLegacyAgent(request.server);
            try {
              const readRes = structured<{ version: string }>(
                await agent.callTool({
                  name: "read_mind",
                  arguments: { mindId: activeMindId, named: true },
                }),
              );
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId: activeMindId,
                    version: readRes.version,
                    changes: [{ paragraph: "¶end+", text: "Berth 4 holds 12 ships." }],
                  },
                }),
              );
            } finally {
              await agent.close();
            }
          }
          onStarted?.();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) {
              resolve();
              return;
            }
            request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        },
      };
      const wired = await withFilesStore(runner, true);
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });

        const runStoppedCase = async (
          title: string,
          caseMode: "silent" | "partial" | "edit-silent",
        ) => {
          activeMode = caseMode;
          const mind = await core.createMind({ title });
          activeMindId = mind.id;
          const ready = new Promise<void>((resolve) => {
            onStarted = resolve;
          });
          const settled = new Promise<string>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.mindId === mind.id && ev.state !== "working") {
                off();
                resolve(ev.state);
              }
            });
          });
          const started = await core.askInNote({
            mindId: mind.id,
            words: "Check Harbour.",
            pairingId: claude.pairing.id,
          });
          expect(started.kind).toBe("started");
          await ready;
          if (started.kind === "started") await core.stopInNote(started.conversationId);
          expect(await settled).toBe("stopped");
          const [uses] = await statementTables(core, mind.id);
          return uses;
        };

        const silentUses = await runStoppedCase("Stopped Silent", "silent");
        expect(silentUses).toBeUndefined();

        const partialUses = await runStoppedCase("Stopped Partial", "partial");
        expect(partialUses).toEqual([
          usesHeader("en"),
          [translate("en", "aiStatement.use.answer"), "Claude Code", "1"],
          [translate("en", "aiStatement.use.documents-readable"), "Claude Code", "1"],
        ]);

        const editSilentUses = await runStoppedCase("Stopped Edit Silent", "edit-silent");
        expect(editSilentUses).toEqual([
          usesHeader("en"),
          [translate("en", "aiStatement.use.documents-readable"), "Claude Code", "1"],
        ]);
      } finally {
        core.close();
      }
    }

    // 6. Stopped while the files were being laid out: counts nowhere (0).
    {
      let releaseSync: () => void = () => {};
      let syncEntered: () => void = () => {};
      const syncEnteredPromise = new Promise<void>((resolve) => {
        syncEntered = resolve;
      });
      const syncGate = new Promise<void>((resolve) => {
        releaseSync = resolve;
      });
      let runnerCalled = false;
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        async run() {
          runnerCalled = true;
          return { kind: "finished", reply: "Should not run." };
        },
      };
      const wired = await withFilesStore(runner, true, {
        onSync: async (_attempt, baseSync, args) => {
          syncEntered();
          await syncGate;
          return baseSync(...args);
        },
      });
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const mind = await core.createMind({ title: "Stopped During Layout" });
        const settled = new Promise<string>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.mindId === mind.id && ev.state !== "working") {
              off();
              resolve(ev.state);
            }
          });
        });
        const started = await core.askInNote({
          mindId: mind.id,
          words: "Read Harbour.",
          pairingId: claude.pairing.id,
        });
        expect(started.kind).toBe("started");
        await syncEnteredPromise;
        if (started.kind === "started") await core.stopInNote(started.conversationId);
        releaseSync();
        expect(await settled).toBe("stopped");
        expect(runnerCalled).toBe(false);
        const [uses] = await statementTables(core, mind.id);
        expect(uses).toBeUndefined();
      } finally {
        core.close();
      }
    }

    // 7. Lost-conversation retry whose second layout succeeds clears filesPrepareFailed and counts (1).
    {
      let runAttempts = 0;
      const runner: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        async run(request) {
          request.started?.();
          runAttempts += 1;
          if (runAttempts === 1) {
            return { kind: "failed", reason: "lost-conversation" };
          }
          return { kind: "finished", reply: "Recovered after retry." };
        },
      };
      const wired = await withFilesStore(runner, true, {
        onSync: async (attempt, baseSync, args) => {
          if (attempt === 1) throw new Error("Transient layout failure");
          return baseSync(...args);
        },
      });
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: wired.ownAi,
          conversationFiles: true,
          conversationFilesStore: wired.conversationFilesStore,
        },
        { modelSetUp: false },
      );
      try {
        const sources = await createSourceFolder();
        await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nBerth 4 holds 12 ships.\n"),
        ]);
        await core.setAgentsEnabled(true);
        core.on("consent.requested", (req) => {
          void core.respondToConsent(req.requestId, true);
        });
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const mind = await core.createMind({ title: "Lost Conversation Retry" });
        const settled = new Promise<string>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.mindId === mind.id && ev.state !== "working") {
              off();
              resolve(ev.state);
            }
          });
        });
        const started = await core.askInNote({
          mindId: mind.id,
          words: "Read Harbour.",
          pairingId: claude.pairing.id,
        });
        expect(started.kind).toBe("started");
        expect(await settled).toBe("landed");
        expect(runAttempts).toBe(2);
        const [uses] = await statementTables(core, mind.id);
        expect(uses).toEqual([
          usesHeader("en"),
          [translate("en", "aiStatement.use.answer"), "Claude Code", "1"],
          [translate("en", "aiStatement.use.documents-readable"), "Claude Code", "1"],
        ]);
      } finally {
        core.close();
      }
    }
  }, 90_000);
});
