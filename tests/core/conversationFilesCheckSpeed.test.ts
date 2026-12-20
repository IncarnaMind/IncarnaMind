import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentCheckTask } from "../../src/core/agents/access";
import { CONVERSATION_LIBRARY_FALLBACK_DIR } from "../../src/core/agents/conversationFilesFormat";
import { FILES_MODE_TOOL_TEXT } from "../../src/core/agents/conversationFilesPrompt";
import { howToJudge } from "../../src/core/agents/ownCheck";
import {
  reportCheckInputSchema,
  reportCheckInputSchemaForFiles,
} from "../../src/core/agents/reportCheckInputs";
import { DEFAULT_RESULT_BOUND, resultFits } from "../../src/core/agents/resultBound";
import type { AgentLaunch, NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const extractPreloadedOffer = (prompt: string): AgentCheckTask => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  if (!match?.[1]) {
    throw new Error(`No preloaded check offer found in prompt:\n${prompt}`);
  }
  return JSON.parse(match[1]) as AgentCheckTask;
};

beforeAll(async () => {
  await buildAgentShim();
});

async function setupTenFileCheck(
  act: (agent: Agent, request: RunRequest, prompt: string) => Promise<RunEnd>,
  client: "antigravity" | "claude-code" = "antigravity",
) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      request.started?.();
      const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      try {
        return await act(agent, request, prompt);
      } finally {
        await agent.close();
      }
    },
  };
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    await ownAiWithFiles(adapter, true),
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (let i = 1; i <= 10; i += 1) {
    const count = i <= 4 ? 32 : 31;
    const waiting = 3 + (i - 1) * 5;
    const lines = 111 + (i - 1) * 90;
    const text = [
      `# Interview ${i}: Participant ${i}, operations lead, Org ${i}`,
      `Recorded for the workflow study. Participant ${i} of 10.`,
      `Participant ${i}: On Monday about ${waiting} of them are waiting in the shared folder, sometimes more after a holiday.`,
      `Participant ${i}: In a normal month that is roughly ${lines} lines, and I would say ${10 + i} percent of them need a second look.`,
      `Participant ${i}: Into the report for theme ${count}, which my manager reads on Thursday.`,
    ].join("\n\n");
    paths.push(await writeSourceFile(sources, `Interview-${String(i).padStart(2, "0")}.md`, text));
  }
  const docs = await addAndProcess(core, paths);
  const group = await core.createLibraryGroup({ name: "Interviews", description: "" });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, group.id);
  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: client,
    client,
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const events: NoteTurnEvent[] = [];
  const offTurn = core.on("agents.noteTurn", (e) => events.push(e));
  const mind = await core.createMind({ title: "Workflow Study Summary", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);
  onTestFinished(async () => {
    offConsent();
    offTurn();
    await core.close();
  });

  const waitDone = async () => {
    for (let i = 0; i < 300; i += 1) {
      const hit = events.find(
        (e) => e.state === "landed" || e.state === "failed" || e.state === "stopped",
      );
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("Timed out waiting for turn to finish");
  };

  return { core, mindId: mind.id, mindClient, pairingId: paired.pairing.id, waitDone };
}

describe("conversation-files Check prompt, schema, and multi-file aggregate landing (#4392)", () => {
  // protects=files-mode Check tells the AI to batch page reads in one pass, keep file quotes short and non-duplicate, use run_analysis only for sheets/CSVs/Library lists, and reserve working for <=12 inputs while landing short-quote aggregates and small workings cleanly; fails_when=files-mode instructions omit any of these rules, bloat Page 1 past DEFAULT_RESULT_BOUND, or fail to land short-quote aggregates
  it("guides one-pass batching, short quotes, bounded working, and run_analysis scope while landing verdicts cleanly", async () => {
    let page1Offer: AgentCheckTask | null = null;
    let page2How: string | undefined;
    let reportCheckTool: { description?: string; inputSchema?: unknown } | undefined;
    let runAnalysisTool: { description?: string } | undefined;
    let unconfirmedAll: number[] = [];

    const { core, mindId, mindClient, pairingId, waitDone } = await setupTenFileCheck(
      async (agent, request, prompt) => {
        const listed = await agent.listTools();
        reportCheckTool = listed.tools.find((t) => t.name === "report_check");
        runAnalysisTool = listed.tools.find((t) => t.name === "run_analysis");

        const folder = filesFolderOf(request);
        if (!folder) throw new Error("Expected conversation files folder");
        const indexText = await readFile(join(folder, "library/INDEX.txt"), "utf8");
        expect(indexText).toContain("Interview-01.txt");

        const offer = extractPreloadedOffer(prompt);
        page1Offer = offer;

        const r1 = structured<{
          marked: number;
          unconfirmed: number[];
          task?: string;
          how?: string;
          sentences?: AgentCheckTask["sentences"];
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offer.task,
              results: [
                {
                  // Large multi-entry aggregate (>12 entries) verified from files, cited with short exact boundary quotes (no huge working array).
                  n: 1,
                  verdict: "supported",
                  cites: [
                    {
                      file: "library/Interviews/Interview-01.txt",
                      quote: "Into the report for theme 32",
                    },
                    {
                      file: "library/Interviews/Interview-10.txt",
                      quote: "Into the report for theme 31",
                    },
                  ],
                },
                {
                  // Small 2-input derivation still uses working and is confirmed by IncarnaMind.
                  n: 2,
                  verdict: "supported",
                  working: {
                    inputs: [
                      {
                        name: "first",
                        value: 32,
                        cite: {
                          file: "library/Interviews/Interview-01.txt",
                          quote: "theme 32",
                        },
                      },
                      {
                        name: "second",
                        value: 32,
                        cite: {
                          file: "library/Interviews/Interview-02.txt",
                          quote: "theme 32",
                        },
                      },
                    ],
                    expression: "first + second",
                    figure: "64 themes",
                  },
                },
                {
                  // Contradicted aggregate verified from files, reported with short exact quotes and change.
                  n: 3,
                  verdict: "contradicted",
                  cites: [
                    {
                      file: "library/Interviews/Interview-01.txt",
                      quote: "about 3 of them are waiting",
                    },
                    {
                      file: "library/Interviews/Interview-10.txt",
                      quote: "about 48 of them are waiting",
                    },
                  ],
                  otherwise: [
                    {
                      file: "library/Interviews/Interview-01.txt",
                      quote: "about 3 of them are waiting",
                    },
                    {
                      file: "library/Interviews/Interview-10.txt",
                      quote: "about 48 of them are waiting",
                    },
                  ],
                  explanation:
                    "Waiting counts across the ten files range from 3 to 48, averaging 25.5, not 30.",
                  change: { replace: "30", with: "25.5" },
                },
              ],
            },
          }),
        );
        unconfirmedAll = [...unconfirmedAll, ...r1.unconfirmed];
        page2How = r1.how;

        if (r1.task && r1.sentences && r1.sentences.length > 0) {
          const r2 = structured<{ marked: number; unconfirmed: number[] }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: r1.task,
                results: r1.sentences.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [
                    {
                      file: "library/Interviews/Interview-01.txt",
                      quote: "roughly 111 lines",
                    },
                    {
                      file: "library/Interviews/Interview-10.txt",
                      quote: "roughly 921 lines",
                    },
                  ],
                })),
              },
            }),
          );
          unconfirmedAll = [...unconfirmedAll, ...r2.unconfirmed];
        }
        return { kind: "finished", reply: "Checked." };
      },
    );

    writeMind(mindClient, [
      note("Ten interviews covered 314 theme discussions in total (31–32 each)."),
      note("Interviews 1 and 2 together covered 64 themes."),
      note("Each week starts with 3 to 48 waiting files, averaging 30."),
      note("Monthly volume across interviews runs from 111 to 921 lines."),
    ]);
    await mindClient.settled();

    await core.askInNote({
      mindId,
      pairingId,
      words: "Check every claim in this Note against the shared Documents.",
    });
    const ended = await waitDone();
    expect(ended.state).toBe("landed");

    // Page 1 still attaches Passages within DEFAULT_RESULT_BOUND and carries all files-mode speed rules.
    expect(page1Offer).not.toBeNull();
    const offer = page1Offer as unknown as AgentCheckTask;
    expect(resultFits(offer, DEFAULT_RESULT_BOUND)).toBe(true);
    expect(offer.passages?.length).toBeGreaterThan(0);
    expect(offer.how).toContain("Check all unsettled sentences on a page in `library/`");
    expect(offer.how).toContain("short exact span holding the deciding words or figure");
    expect(offer.how).toContain("never for text files in `library/`");
    expect(offer.how).toContain("at most 12 source numbers");
    expect(offer.how).toContain("cite deciding or boundary quotes in `cites` instead of `working`");
    expect(offer.how).toContain("(and Passages when sent)");
    expect(page2How).toBeDefined();

    // Tool schemas reflect the same concise rules in files mode.
    const schemaJson = JSON.stringify(reportCheckTool?.inputSchema ?? {});
    expect(schemaJson).toContain("Short exact span copied from that file");
    expect(schemaJson).toContain("deciding quote(s) only, no duplicates");
    expect(schemaJson).toContain("at most 12 source numbers");
    expect(schemaJson).toContain("aggregates over many entries or text files");
    expect(schemaJson).toContain("sheets, CSVs, or Library lists only");
    expect(runAnalysisTool?.description).toContain("never for plain text files in library/");

    // User sees all 4 sentences settled: 3 supported (notYetCited / canBeCited) and 1 contradicted, 0 unconfirmed / unchecked.
    expect(unconfirmedAll).toEqual([]);
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    expect(view.wholeCheck).toBe(true);
    expect(view.health.unchecked).toEqual([]);
    expect(view.health.unexamined).toEqual([]);
    expect(view.health.supported + view.health.notYetCited.length).toBe(3);
    expect(view.marks).toHaveLength(4);
    expect(view.marks.filter((m) => m.check.state === "supported")).toHaveLength(3);
    expect(view.marks.filter((m) => m.check.state === "contradicted")).toHaveLength(1);
    expect(
      view.marks.some((m) => (m.check.parts ?? []).some((p) => p.workedOut?.includes("64"))),
    ).toBe(true);
  });

  // protects=fallback libraryDir flows into files-mode how, report_check schema, and run_analysis description while non-files mode stays untouched; fails_when=fallback dir hardcodes library/ or files-mode wording leaks into non-files howToJudge/reportCheckInputSchema
  it("uses custom libraryDir in files mode and leaves non-files rules and schema untouched", () => {
    const dir = CONVERSATION_LIBRARY_FALLBACK_DIR;
    const filesGiven = howToJudge(null, true, false, { conversationFiles: true, libraryDir: dir });
    const filesOnly = howToJudge(null, false, false, { conversationFiles: true, libraryDir: dir });
    for (const text of [filesGiven, filesOnly]) {
      expect(text).toContain(`Check all unsettled sentences on a page in \`${dir}/\``);
      expect(text).toContain(`never for text files in \`${dir}/\``);
      expect(text).toContain(`over many entries or text files in \`${dir}/\``);
    }
    expect(FILES_MODE_TOOL_TEXT.runAnalysis("pdf/csv", dir)).toContain(
      `never for plain text files in ${dir}/`,
    );
    const fallbackSchema = JSON.stringify(z.toJSONSchema(reportCheckInputSchemaForFiles(dir)));
    expect(fallbackSchema).toContain(dir);

    const nonFilesGiven = howToJudge(null, true, false);
    const nonFilesPlain = howToJudge(null, false, false);
    for (const text of [nonFilesGiven, nonFilesPlain]) {
      expect(text).not.toContain("at most 12 source numbers");
      expect(text).not.toContain("short exact span");
      expect(text).not.toContain("never for text files");
    }
    expect(nonFilesGiven).toContain("with their own task and Passages");

    const nonFilesSchema = JSON.stringify(z.toJSONSchema(reportCheckInputSchema));
    expect(nonFilesSchema).not.toContain("at most 12 source numbers");
    expect(nonFilesSchema).not.toContain("deciding quote(s) only");
  });
});
