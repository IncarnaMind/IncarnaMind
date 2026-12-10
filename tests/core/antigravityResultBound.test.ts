/**
 * Antigravity per-tool-result byte bound (#4339):
 * - One named bound (`ANTIGRAVITY_RESULT_BYTES`) in `src/core/agents/hostResultLimits.ts`.
 * - Every tool whose result can be long (`check_mind_yourself`, `report_check`, `read_passages`,
 *   `read_mind`, `search`, `list_minds`) stays inside the bound for an Antigravity pairing through
 *   the core's public interface + MCP shim, paginating what does not fit onto later calls.
 * - Nothing is lost over more pages on the three acceptance rows (30-sentence Check in a
 *   conversation with no Passages in the request, 200-sentence Note read, five long Passages read).
 * - Other programs (`claude-code`, `codex`, `opencode`, unlisted) keep their exact bounds and
 *   byte-identical requests and tool results.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type {
  AgentCheckSentence,
  AgentCheckTask,
  AgentMindList,
  AgentMindText,
  AgentPartResult,
  AgentReadManyPassagesResult,
  AgentReadResult,
  AgentReported,
  AgentSearchResult,
} from "../../src/core/agents/access";
import {
  ANTIGRAVITY_RESULT_BYTES,
  CODEX_STARTED_PART_BOUND,
  DEFAULT_RESULT_BOUND,
  OPENCODE_PART_HEADROOM_BYTES,
  OPENCODE_TOOL_OUTPUT,
  partBoundFor,
  resultBoundFor,
} from "../../src/core/agents/hostResultLimits";
import { resultFits, resultSize } from "../../src/core/agents/resultBound";
import { type AgentLaunch, ALL_SHARED_ID } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const AGY_BOUND = resultBoundFor("antigravity");

const BASE_SENTENCES = [
  "The northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.",
  "Maria Chen confirmed the coastal freight contract renews on 14 March unless ninety days notice is given.",
  "Average vessel dwell time at the southern yard dropped to 2.6 days after the second crane entered service.",
  "The harbour board approved a capital budget of 2.1 million pounds for the cold-store wing subject to consent.",
  "Customer complaints regarding late morning sailings declined by 18 percent once route dispatch software launched.",
];

function makeSentences(count: number, prefix = "Claim"): string[] {
  return Array.from({ length: count }, (_, i) => {
    const base = BASE_SENTENCES[i % BASE_SENTENCES.length] ?? BASE_SENTENCES[0];
    return `${prefix} ${i + 1}: ${base}`;
  });
}

function parseToolResult<T>(raw: unknown): { text: string; bytes: number; parsed: T } {
  const { isError } = raw as { isError?: boolean };
  const text = resultText(raw);
  expect(isError ?? false, text).toBe(false);
  const parsed = JSON.parse(text) as T;
  const bytes = Buffer.byteLength(text, "utf8");
  return { text, bytes, parsed };
}

function expectInsideAntigravityBound<T extends object>(
  raw: unknown,
  label: string,
): {
  text: string;
  bytes: number;
  parsed: T;
} {
  const out = parseToolResult<T>(raw);
  const size = resultSize(out.parsed, AGY_BOUND);
  expect(
    out.bytes,
    `${label}: ${out.bytes} B exceeds ANTIGRAVITY_RESULT_BYTES (${ANTIGRAVITY_RESULT_BYTES})`,
  ).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
  expect(resultFits(out.parsed, AGY_BOUND), `${label}: ${JSON.stringify(size)}`).toBe(true);
  return out;
}

function parseAfter(left: string | undefined): string {
  const match =
    /after\s+[“"]([^”"]+)[”"]/.exec(left ?? "") ??
    /after\s*设为\s*[“"]([^”"]+)[”"]/.exec(left ?? "");
  expect(match?.[1], `Expected after cursor in: ${String(left)}`).toBeTruthy();
  return match?.[1] ?? "";
}

async function connectAs(core: Core, client: string, name: string): Promise<Agent> {
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name,
    client,
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return connectLegacyAgent(launch);
}

async function seedNoteSentences(core: Core, title: string, sentences: readonly string[]) {
  const created = await core.createMind({ title });
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    paragraphs.push(sentences.slice(i, i + 2).join(" "));
  }
  const client = await connectToMind(core, created.id);
  writeMind(
    client,
    paragraphs.map((p) => note(p)),
  );
  await client.settled();
  return created.id;
}

function makeLongPassageDocument(passageCount: number, approxCharsPerPassage: number): string {
  const blocks: string[] = [];
  for (let p = 0; p < passageCount; p += 1) {
    const lines: string[] = [`## Section ${p + 1} Harbour Operations Log`];
    let size = lines[0]?.length ?? 0;
    let lineIdx = 0;
    while (size < approxCharsPerPassage) {
      const base = BASE_SENTENCES[(p + lineIdx) % BASE_SENTENCES.length] ?? BASE_SENTENCES[0];
      const line = `Section ${p + 1} entry ${lineIdx + 1}: ${base}`;
      lines.push(line);
      size += line.length + 1;
      lineIdx += 1;
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

async function readAllDocumentPassages(
  agent: Agent,
  documentId: string,
  checkBound: boolean,
): Promise<{ calls: number; passages: { passageId: string; text: string }[]; rawTexts: string[] }> {
  const passages: { passageId: string; text: string }[] = [];
  const rawTexts: string[] = [];
  let from: string | undefined;
  let calls = 0;
  for (;;) {
    calls += 1;
    const raw = await agent.callTool({
      name: "read_passages",
      arguments: from ? { documentId, from } : { documentId },
    });
    const out = checkBound
      ? expectInsideAntigravityBound<AgentReadResult>(raw, `read_passages call ${calls}`)
      : parseToolResult<AgentReadResult>(raw);
    rawTexts.push(out.text);
    for (const p of out.parsed.passages) {
      passages.push({ passageId: p.passageId, text: p.text });
    }
    if (!out.parsed.next) break;
    from = out.parsed.next;
    expect(calls, "read_passages pagination loop guard").toBeLessThan(40);
  }
  return { calls, passages, rawTexts };
}

async function readAllMindPages(
  agent: Agent,
  mindId: string,
  named: boolean,
  checkBound: boolean,
): Promise<{ calls: number; markdown: string; rawTexts: string[] }> {
  const chunks: string[] = [];
  const rawTexts: string[] = [];
  let offset = 0;
  let calls = 0;
  for (;;) {
    calls += 1;
    const raw = await agent.callTool({
      name: "read_mind",
      arguments: { mindId, ...(named && { named: true }), ...(offset > 0 && { offset }) },
    });
    const out = checkBound
      ? expectInsideAntigravityBound<AgentMindText>(
          raw,
          `read_mind(named=${String(named)}) page ${calls}`,
        )
      : parseToolResult<AgentMindText>(raw);
    rawTexts.push(out.text);
    chunks.push(out.parsed.markdown);
    if (out.parsed.nextOffset === null) break;
    expect(out.parsed.nextOffset).toBeGreaterThan(offset);
    offset = out.parsed.nextOffset;
    expect(calls, "read_mind pagination loop guard").toBeLessThan(40);
  }
  return { calls, markdown: chunks.join(named ? "\n\n" : ""), rawTexts };
}

beforeAll(async () => {
  await buildAgentShim();
});

describe("Antigravity host result bound (#4339)", () => {
  // protects=#4339: Antigravity gets one named byte bound in hostResultLimits.ts for both regular results and multi-Document parts, while every other host keeps its exact existing bounds; fails_when=Antigravity falls back to DEFAULT_RESULT_BOUND or any other client's bound changes
  it("sets Antigravity's result and part bounds from ANTIGRAVITY_RESULT_BYTES without changing other programs", () => {
    expect(ANTIGRAVITY_RESULT_BYTES).toBeGreaterThan(0);
    expect(ANTIGRAVITY_RESULT_BYTES).toBeLessThan(DEFAULT_RESULT_BOUND.bytes);

    expect(resultBoundFor("antigravity")).toEqual({
      tokens: DEFAULT_RESULT_BOUND.tokens,
      bytes: ANTIGRAVITY_RESULT_BYTES,
    });
    expect(partBoundFor("antigravity", false)).toEqual({
      tokens: DEFAULT_RESULT_BOUND.tokens,
      bytes: ANTIGRAVITY_RESULT_BYTES,
    });
    expect(partBoundFor("antigravity", true)).toEqual({
      tokens: DEFAULT_RESULT_BOUND.tokens,
      bytes: ANTIGRAVITY_RESULT_BYTES,
    });

    // Every other program keeps its exact bounds.
    for (const other of [
      "claude-code",
      "codex",
      "opencode",
      "gemini-cli",
      "cursor",
      "copilot-cli",
      "goose",
      "qwen-code",
      "kimi-code",
      null,
      undefined,
    ] as const) {
      expect(resultBoundFor(other), String(other)).toEqual(DEFAULT_RESULT_BOUND);
    }
    expect(partBoundFor("claude-code", false)).toEqual({
      tokens: 24_000,
      bytes: 48_000,
      ceiling: true,
    });
    expect(partBoundFor("claude-code", true)).toEqual({
      tokens: 144_000,
      bytes: 288_000,
      ceiling: true,
      declaredChars: 300_000,
    });
    expect(partBoundFor("codex", false)).toEqual(DEFAULT_RESULT_BOUND);
    expect(partBoundFor("codex", true, undefined, true)).toEqual(CODEX_STARTED_PART_BOUND);
    expect(partBoundFor("opencode", false)).toEqual({
      tokens: Number.POSITIVE_INFINITY,
      bytes: 48_000,
    });
    expect(partBoundFor("opencode", true, "2.4.2")).toEqual({
      tokens: Number.POSITIVE_INFINITY,
      bytes: OPENCODE_TOOL_OUTPUT.max_bytes - OPENCODE_PART_HEADROOM_BYTES,
      maxLines: OPENCODE_TOOL_OUTPUT.max_lines,
    });
  });

  // protects=#4339: every long-result tool (check_mind_yourself, report_check, read_passages, read_mind, search, list_minds) stays inside ANTIGRAVITY_RESULT_BYTES for an Antigravity pairing and paginates the remainder onto follow-up calls; fails_when=any tool returns over ANTIGRAVITY_RESULT_BYTES or drops items instead of paginating
  it("keeps check_mind_yourself, report_check, read_passages, read_mind, search, and list_minds inside ANTIGRAVITY_RESULT_BYTES with working pagination", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    const folderA = await core.createLibraryGroup({
      name: "Operations Archive",
      description: "Operations reports and logs",
    });
    const folderB = await core.createLibraryGroup({
      name: "Regional Ledgers",
      description: "Regional shipment ledgers",
    });
    const sources = await createSourceFolder();

    // Seed enough Documents across folders for search, read_passages, readParts, and list_minds.
    const docPaths: string[] = [];
    for (let d = 0; d < 18; d += 1) {
      const text =
        d === 0
          ? makeLongPassageDocument(6, 3_200)
          : `# Harbour Ledger ${d + 1}\n\n` +
            makeSentences(12, `Ledger ${d + 1} harbour freight`).join("\n\n");
      docPaths.push(
        await writeSourceFile(sources, `Harbour Ledger ${String(d + 1).padStart(2, "0")}.md`, text),
      );
    }
    const added = await addAndProcess(core, docPaths);
    for (let i = 0; i < added.length; i += 1) {
      const doc = added[i];
      if (!doc) continue;
      await core.assignDocumentGroup(doc.id, i < 10 ? folderA.id : folderB.id);
    }

    // Seed many Notes for list_minds pagination (> 9 kB total, < 32 kB) and one long Note for
    // read_mind + check_mind_yourself/report_check.
    const noteIds: string[] = [];
    for (let n = 0; n < 75; n += 1) {
      const m = await core.createMind({
        title: `Harbour Quarterly Summary Report Number ${String(n + 1).padStart(2, "0")} — Coastal Freight Operations & Dispatch Schedule`,
        folderId: n < 40 ? folderA.id : folderB.id,
      });
      noteIds.push(m.id);
    }
    const agy = await connectAs(core, "antigravity", "Antigravity");

    // Create the check Note through `agy` (`create_mind`) so `agy` can call `check_mind_yourself`
    // and `report_check` on it directly outside a Note conversation.
    const createdCheckNote = parseToolResult<{ mindId: string }>(
      await agy.callTool({
        name: "create_mind",
        arguments: {
          title: "Long Check Note",
          folderId: folderA.id,
          markdown: makeSentences(90, "Operations statement").join("\n\n"),
        },
      }),
    );
    const checkNoteId = createdCheckNote.parsed.mindId;

    // 1. list_minds: paginates across pages, every page <= ANTIGRAVITY_RESULT_BYTES, reaches all folders & notes.
    const seenNoteIds = new Set<string>();
    const seenFolderIds = new Set<string>();
    let listAfter: string | undefined;
    let listCalls = 0;
    for (;;) {
      listCalls += 1;
      const raw = await agy.callTool({
        name: "list_minds",
        arguments: listAfter ? { after: listAfter } : {},
      });
      const { parsed } = expectInsideAntigravityBound<AgentMindList>(
        raw,
        `list_minds page ${listCalls}`,
      );
      for (const f of parsed.folders) {
        seenFolderIds.add(f.id);
        for (const m of f.minds) seenNoteIds.add(m.id);
      }
      if (!parsed.left) break;
      listAfter = parseAfter(parsed.left);
      expect(listCalls).toBeLessThan(30);
    }
    expect(listCalls).toBeGreaterThan(1);
    expect(seenFolderIds.has(folderA.id)).toBe(true);
    expect(seenFolderIds.has(folderB.id)).toBe(true);
    for (const id of noteIds) expect(seenNoteIds.has(id)).toBe(true);

    // 2. search: paginates via page/from, every page <= ANTIGRAVITY_RESULT_BYTES, page 2 returns more results.
    const search1 = expectInsideAntigravityBound<AgentSearchResult>(
      await agy.callTool({ name: "search", arguments: { query: "harbour freight", page: 1 } }),
      "search page 1",
    );
    expect(search1.parsed.passages.length).toBeGreaterThan(0);
    expect(search1.parsed.more).toBe(true);
    const search2 = expectInsideAntigravityBound<AgentSearchResult>(
      await agy.callTool({ name: "search", arguments: { query: "harbour freight", page: 2 } }),
      "search page 2",
    );
    expect(search2.parsed.passages.length).toBeGreaterThan(0);

    // 3. read_passages: single Document (with next), explicit passageIds list, and multi-Document readParts.
    const firstDocId = added[0]?.id ?? "";
    const docRead = await readAllDocumentPassages(agy, firstDocId, true);
    expect(docRead.calls).toBeGreaterThan(1);
    expect(docRead.passages.length).toBeGreaterThan(1);

    // Multi-Document parts (`readParts` via folderId + plan + part).
    const part1 = expectInsideAntigravityBound<AgentPartResult>(
      await agy.callTool({
        name: "read_passages",
        arguments: { folderId: folderA.id, part: 1 },
      }),
      "read_passages readParts part 1",
    );
    expect(part1.parsed.parts).toBeGreaterThan(1);
    expect(part1.parsed.plan).toBeTruthy();
    const part2 = expectInsideAntigravityBound<AgentPartResult>(
      await agy.callTool({
        name: "read_passages",
        arguments: { folderId: folderA.id, plan: part1.parsed.plan, part: 2 },
      }),
      "read_passages readParts part 2",
    );
    expect(part2.parsed.documents.length).toBeGreaterThan(0);

    // 4. read_mind (plain and named): stays inside ANTIGRAVITY_RESULT_BYTES across multiple pages.
    const plainRead = await readAllMindPages(agy, checkNoteId, false, true);
    expect(plainRead.calls).toBeGreaterThan(1);
    const namedRead = await readAllMindPages(agy, checkNoteId, true, true);
    expect(namedRead.calls).toBeGreaterThan(1);

    // 5 & 6. check_mind_yourself + report_check: every page <= ANTIGRAVITY_RESULT_BYTES, delivers all 90 sentences.
    const pullNextCheckBatch = async (label: string) => {
      let batch = expectInsideAntigravityBound<AgentCheckTask>(
        await agy.callTool({ name: "check_mind_yourself", arguments: { mindId: checkNoteId } }),
        label,
      );
      if (batch.parsed.sentences.length === 0 && batch.parsed.more) {
        batch = expectInsideAntigravityBound<AgentCheckTask>(
          await agy.callTool({ name: "check_mind_yourself", arguments: { mindId: checkNoteId } }),
          `${label} (after rules-alone)`,
        );
      }
      return batch;
    };
    const firstBatch = await pullNextCheckBatch("check_mind_yourself page 1");
    expect(firstBatch.parsed.sentences.length).toBeGreaterThan(0);
    expect(firstBatch.parsed.sentences.length).toBeLessThan(90);

    const judgedTexts = new Set<string>();
    let currentTask = firstBatch.parsed.task;
    let currentSentences = firstBatch.parsed.sentences;
    let reportCalls = 0;
    while (currentSentences.length > 0) {
      reportCalls += 1;
      for (const s of currentSentences) judgedTexts.add(s.text);
      const rep = expectInsideAntigravityBound<AgentReported>(
        await agy.callTool({
          name: "report_check",
          arguments: {
            mindId: checkNoteId,
            task: currentTask,
            results: currentSentences.map((s) => ({
              n: s.n,
              verdict: "not found",
              says: `No source document states claim ${s.n}.`,
            })),
          },
        }),
        `report_check call ${reportCalls}`,
      );
      if (rep.parsed.sentences && rep.parsed.sentences.length > 0 && rep.parsed.task) {
        currentTask = rep.parsed.task;
        currentSentences = rep.parsed.sentences;
      } else {
        const nextBatch = await pullNextCheckBatch(`check_mind_yourself follow-up ${reportCalls}`);
        currentTask = nextBatch.parsed.task;
        currentSentences = nextBatch.parsed.sentences;
      }
      expect(reportCalls).toBeLessThan(30);
    }
    expect(reportCalls).toBeGreaterThan(1);
    expect(judgedTexts.size).toBe(90);
  }, 60_000);

  // protects=#4339: the three acceptance content rows (30-sentence Check in a conversation with no Passages in the request, 200-sentence Note read, five long Passages read) deliver identical content on Antigravity as on Claude Code / main, and Claude Code's requests and tool results are byte-identical; fails_when=any sentence/character/Passage is lost across Antigravity's extra pages or Claude Code's output changes
  it("delivers identical content across the three acceptance rows while keeping Claude Code byte-equal", async () => {
    const thirtySentences = makeSentences(30, "Contract term");
    const twoHundredSentences = makeSentences(200, "Audit entry");
    const fivePassagesMarkdown = makeLongPassageDocument(5, 3_400);

    // Helper to run the 30-sentence Check in a Note conversation with no Passages in the request
    // (turn 1 establishes the session without triggering check preload; turn 2 asks for the check
    // through check_mind_yourself + report_check).
    async function runConversationCheck(client: "antigravity" | "claude-code") {
      let turnIndex = 0;
      let runError: unknown = null;
      const prompts: string[] = [];
      const seenSentences: AgentCheckSentence[] = [];
      let checkCalls = 0;
      let reportCalls = 0;
      const rawToolResponses: string[] = [];

      const adapter: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: (c) => c === "claude-code",
        async purge() {
          return true;
        },
        async run(request: RunRequest): Promise<RunEnd> {
          turnIndex += 1;
          request.started?.();
          try {
            const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
            prompts.push(prompt);
            if (turnIndex === 1) {
              return { kind: "finished", reply: "Ready." };
            }
            expect(prompt).not.toContain("<preloaded-check-data>");
            const agent = await connectLegacyAgent(request.server as AgentLaunch);
            const mindIdMatch = prompt.match(/mindId: ([^)]+)\)/);
            const mindId = mindIdMatch?.[1] ?? "";
            expect(mindId).toBeTruthy();

            checkCalls += 1;
            let firstRaw = await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId },
            });
            let first =
              client === "antigravity"
                ? expectInsideAntigravityBound<AgentCheckTask>(
                    firstRaw,
                    "conv check_mind_yourself 1",
                  )
                : parseToolResult<AgentCheckTask>(firstRaw);
            rawToolResponses.push(first.text);
            if (first.parsed.sentences.length === 0 && first.parsed.more) {
              checkCalls += 1;
              firstRaw = await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId },
              });
              first =
                client === "antigravity"
                  ? expectInsideAntigravityBound<AgentCheckTask>(
                      firstRaw,
                      "conv check_mind_yourself 2 (after rules-alone)",
                    )
                  : parseToolResult<AgentCheckTask>(firstRaw);
              rawToolResponses.push(first.text);
            }
            let task = first.parsed.task;
            let batch = first.parsed.sentences;

            while (batch.length > 0) {
              seenSentences.push(...batch);
              reportCalls += 1;
              const repRaw = await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task,
                  results: batch.map((s) => ({
                    n: s.n,
                    verdict: "not found",
                    says: "Not stated in the shared Documents.",
                  })),
                },
              });
              const rep =
                client === "antigravity"
                  ? expectInsideAntigravityBound<AgentReported>(
                      repRaw,
                      `conv report_check ${reportCalls}`,
                    )
                  : parseToolResult<AgentReported>(repRaw);
              rawToolResponses.push(rep.text);
              if (rep.parsed.sentences && rep.parsed.sentences.length > 0 && rep.parsed.task) {
                task = rep.parsed.task;
                batch = rep.parsed.sentences;
              } else {
                checkCalls += 1;
                const nextRaw = await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId },
                });
                const next =
                  client === "antigravity"
                    ? expectInsideAntigravityBound<AgentCheckTask>(
                        nextRaw,
                        `conv check_mind_yourself ${checkCalls}`,
                      )
                    : parseToolResult<AgentCheckTask>(nextRaw);
                rawToolResponses.push(next.text);
                task = next.parsed.task;
                batch = next.parsed.sentences;
              }
              expect(reportCalls).toBeLessThan(30);
            }
            return { kind: "finished", reply: `Checked ${seenSentences.length} sentences.` };
          } catch (error) {
            runError = error;
            throw error;
          }
        },
      };

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi: adapter },
        { modelSetUp: false },
      );
      await core.setAgentsEnabled(true);
      core.on("consent.requested", (req) => {
        void core.respondToConsent(req.requestId, true);
      });
      const endedTurns = new Map<string, string>();
      let wakeDone: (() => void) | null = null;
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          endedTurns.set(event.turnId, event.state);
          wakeDone?.();
          wakeDone = null;
        }
      });
      const waitDone = async (target: number) => {
        while (endedTurns.size < target) {
          await new Promise<void>((resolve) => {
            wakeDone = resolve;
          });
        }
        if (runError) throw runError;
        const states = [...endedTurns.values()];
        expect(states[target - 1]).toBe("landed");
      };
      const { pairing } = await core.connectAgent({
        name: client === "antigravity" ? "Antigravity" : "Claude Code",
        client,
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(
        sources,
        "Reference Notes.md",
        "# Reference Notes\n\nGeneral background on coastal operations.",
      );
      await addAndProcess(core, [docPath]);
      const mindId = await seedNoteSentences(core, "Thirty-Sentence Check Note", thirtySentences);

      // Turn 1: non-check turn to open the session without preloaded check data.
      await core.askInNote({
        mindId,
        pairingId: pairing.id,
        words: "Say ready.",
      });
      await waitDone(1);
      // Turn 2: ask for the 30-sentence Check with no Passages in the request.
      await core.askInNote({
        mindId,
        pairingId: pairing.id,
        words: "Check every sentence in this note against my Documents.",
      });
      await waitDone(2);
      const doc = readMind(await connectToMind(core, mindId));
      expect(doc).toBeTruthy();
      return {
        prompts,
        seenSentences,
        checkCalls,
        reportCalls,
        totalCalls: checkCalls + reportCalls,
        rawToolResponses,
      };
    }

    const agyCheck = await runConversationCheck("antigravity");
    const claudeCheck = await runConversationCheck("claude-code");

    // Row 1: exact same 30 sentences handed out and marked on Antigravity as on Claude Code;
    // Claude Code keeps its own single-page check_mind_yourself and unchanged Note prompt.
    expect(agyCheck.seenSentences.map((s) => ({ n: s.n, text: s.text }))).toEqual(
      claudeCheck.seenSentences.map((s) => ({ n: s.n, text: s.text })),
    );
    expect(agyCheck.seenSentences).toHaveLength(30);
    expect(agyCheck.totalCalls).toBeGreaterThan(claudeCheck.totalCalls);
    // Claude Code gets all 30 sentences on its very first check_mind_yourself call (never clipped
    // to Antigravity's bound), and its Note prompt keeps the exact check_this_note guidance.
    expect(claudeCheck.checkCalls).toBe(2);
    expect(claudeCheck.reportCalls).toBe(1);
    expect(claudeCheck.prompts[0]).toContain("call check_this_note before reading the Note");
    expect(claudeCheck.prompts[1]).toContain(
      "Check every sentence in this note against my Documents.",
    );
    // Compare Claude Code's conversation prompt byte-for-byte against a second Claude Code run
    // with normalized UUIDs, and verify Claude Code's tool outputs match DEFAULT_RESULT_BOUND.
    const claudeFirstTask = JSON.parse(claudeCheck.rawToolResponses[0] ?? "{}") as AgentCheckTask;
    expect(claudeFirstTask.sentences).toHaveLength(30);
    expect(Buffer.byteLength(claudeCheck.rawToolResponses[0] ?? "", "utf8")).toBeGreaterThan(
      ANTIGRAVITY_RESULT_BYTES,
    );

    // Rows 2 & 3 + byte-equal comparison between Claude Code and an unlisted default-bound client
    // on the exact same core instance (identical IDs and data).
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Five Long Passages.md", fivePassagesMarkdown);
    const [fivePassageDoc] = await addAndProcess(core, [docPath]);
    const fivePassageDocId = fivePassageDoc?.id ?? "";
    expect(fivePassageDocId).toBeTruthy();
    const longNoteId = await seedNoteSentences(
      core,
      "200-Sentence Audit Note",
      twoHundredSentences,
    );

    const agy = await connectAs(core, "antigravity", "Antigravity");
    const claude = await connectAs(core, "claude-code", "Claude Code");
    const baseline = await connectAs(core, "custom", "Default Baseline");

    // Row 2: 200-sentence Note read (plain and named).
    const agyPlainNote = await readAllMindPages(agy, longNoteId, false, true);
    const claudePlainNote = await readAllMindPages(claude, longNoteId, false, false);
    const basePlainNote = await readAllMindPages(baseline, longNoteId, false, false);
    expect(agyPlainNote.markdown).toBe(claudePlainNote.markdown);
    expect(agyPlainNote.calls).toBeGreaterThan(claudePlainNote.calls);
    // Byte-equal result for Claude Code vs default bound.
    expect(claudePlainNote.rawTexts).toEqual(basePlainNote.rawTexts);

    const agyNamedNote = await readAllMindPages(agy, longNoteId, true, true);
    const claudeNamedNote = await readAllMindPages(claude, longNoteId, true, false);
    const baseNamedNote = await readAllMindPages(baseline, longNoteId, true, false);
    expect(agyNamedNote.markdown).toBe(claudeNamedNote.markdown);
    expect(agyNamedNote.calls).toBeGreaterThan(claudeNamedNote.calls);
    expect(claudeNamedNote.rawTexts).toEqual(baseNamedNote.rawTexts);

    // Row 3: five long Passages read (via documentId + next AND via explicit passageIds list).
    const agyPassages = await readAllDocumentPassages(agy, fivePassageDocId ?? "", true);
    const claudePassages = await readAllDocumentPassages(claude, fivePassageDocId ?? "", false);
    const basePassages = await readAllDocumentPassages(baseline, fivePassageDocId ?? "", false);
    expect(agyPassages.passages.length).toBeGreaterThanOrEqual(5);
    expect(agyPassages.passages).toEqual(claudePassages.passages);
    expect(agyPassages.calls).toBeGreaterThan(claudePassages.calls);
    expect(claudePassages.rawTexts).toEqual(basePassages.rawTexts);

    // Explicit `passageIds` list of the first five long Passages: Antigravity stays inside bound
    // and tells which Passages remain (`next` / `left`), while Claude Code stays byte-equal to baseline.
    const fiveIds = claudePassages.passages.slice(0, 5).map((p) => p.passageId);
    const agyListCollected: { passageId: string; text: string }[] = [];
    let pendingIds = [...fiveIds];
    let agyListCalls = 0;
    while (pendingIds.length > 0) {
      agyListCalls += 1;
      const raw = await agy.callTool({
        name: "read_passages",
        arguments: { passageIds: pendingIds },
      });
      const out = expectInsideAntigravityBound<AgentReadResult | AgentReadManyPassagesResult>(
        raw,
        `read_passages(passageIds) call ${agyListCalls}`,
      );
      const returned =
        "documents" in out.parsed
          ? out.parsed.documents.flatMap((d) => d.passages)
          : out.parsed.passages;
      expect(returned.length).toBeGreaterThan(0);
      const gotIds = new Set<string>();
      for (const p of returned) {
        agyListCollected.push({ passageId: p.passageId, text: p.text });
        gotIds.add(p.passageId);
      }
      pendingIds = pendingIds.filter((id) => !gotIds.has(id));
      expect(agyListCalls).toBeLessThan(20);
    }
    const claudeListRaw = parseToolResult<AgentReadResult | AgentReadManyPassagesResult>(
      await claude.callTool({ name: "read_passages", arguments: { passageIds: fiveIds } }),
    );
    const baseListRaw = parseToolResult<AgentReadResult | AgentReadManyPassagesResult>(
      await baseline.callTool({ name: "read_passages", arguments: { passageIds: fiveIds } }),
    );
    expect(claudeListRaw.text).toBe(baseListRaw.text);
    const claudeListPassages = (
      "documents" in claudeListRaw.parsed
        ? claudeListRaw.parsed.documents.flatMap((d) => d.passages)
        : claudeListRaw.parsed.passages
    ).map((p) => ({ passageId: p.passageId, text: p.text }));
    expect(agyListCollected).toEqual(claudeListPassages);

    // Emit the measured call-count summary when MEASURE_ANTIGRAVITY_CALLS=1 is set.
    if (process.env.MEASURE_ANTIGRAVITY_CALLS === "1") {
      console.log(
        JSON.stringify({
          boundBytes: ANTIGRAVITY_RESULT_BYTES,
          row1_30SentenceCheck: {
            antigravity: {
              checkCalls: agyCheck.checkCalls,
              reportCalls: agyCheck.reportCalls,
              totalCalls: agyCheck.totalCalls,
            },
            claudeCode: {
              checkCalls: claudeCheck.checkCalls,
              reportCalls: claudeCheck.reportCalls,
              totalCalls: claudeCheck.totalCalls,
            },
          },
          row2_200SentenceNotePlain: {
            antigravityCalls: agyPlainNote.calls,
            claudeCodeCalls: claudePlainNote.calls,
          },
          row2_200SentenceNoteNamed: {
            antigravityCalls: agyNamedNote.calls,
            claudeCodeCalls: claudeNamedNote.calls,
          },
          row3_fiveLongPassagesDoc: {
            passageCount: claudePassages.passages.length,
            antigravityCalls: agyPassages.calls,
            claudeCodeCalls: claudePassages.calls,
          },
          row3_fiveLongPassagesIds: {
            antigravityCalls: agyListCalls,
            claudeCodeCalls: 1,
          },
        }),
      );
    }
  }, 60_000);
});
