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
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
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
import { RULES_GIVEN, rulesGivenLine, rulesText } from "../../src/core/agents/ownCheck";
import {
  ensureResultFits,
  type ResultBound,
  resultFits,
  resultSize,
} from "../../src/core/agents/resultBound";
import { type AgentLaunch, ALL_SHARED_ID } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { readRulesFileIfPrompted } from "../helpers/checkRuleParts";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { xlsxOf } from "../helpers/office";

const hostBoundOverride = vi.hoisted<{ current: ResultBound | null }>(() => ({ current: null }));
vi.mock("../../src/core/agents/hostResultLimits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/agents/hostResultLimits")>();
  return {
    ...actual,
    resultBoundFor: (client: string | null | undefined) =>
      hostBoundOverride.current ?? actual.resultBoundFor(client),
  };
});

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
    expect(ANTIGRAVITY_RESULT_BYTES).toBe(10_000);
    expect(ANTIGRAVITY_RESULT_BYTES).toBeLessThan(DEFAULT_RESULT_BOUND.bytes);

    // `ensureResultFits` protects `how` from shortening while other fields can be trimmed.
    const keptHow = "Keep every judging rule intact.".repeat(80);
    const oversizedWithTitle = {
      mindId: "11111111-1111-1111-1111-111111111111",
      title: "Very long note title ".repeat(600),
      task: "t-1",
      how: keptHow,
      sentences: [],
    };
    const fitted = ensureResultFits(oversizedWithTitle, AGY_BOUND);
    expect(resultFits(fitted, AGY_BOUND)).toBe(true);
    expect(fitted.how).toBe(keptHow);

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
    const { launch: agyLaunch } = await core.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    await core.setAgentsEnabled(true);
    const agy = await connectLegacyAgent(agyLaunch);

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

    // 5 & 6. check_mind_yourself + report_check: rules arrive in consecutive paragraph-split
    // parts whose join equals rulesText byte-for-byte, each part's call carrying the task of the
    // one before, no sentence arrives before the last part, every page <= ANTIGRAVITY_RESULT_BYTES,
    // and a second Check on the same connection gets the rules again.
    const ruleParts: string[] = [];
    const pullNextCheckBatch = async (label: string, again = false) => {
      let step = 0;
      let task: string | undefined;
      for (;;) {
        step += 1;
        const batch = expectInsideAntigravityBound<AgentCheckTask>(
          await agy.callTool({
            name: "check_mind_yourself",
            arguments: {
              mindId: checkNoteId,
              ...(again && { again: true }),
              ...(task !== undefined && { task }),
            },
          }),
          `${label} (step ${step})`,
        );
        expect(batch.parsed.more ?? "").not.toContain("Shortened");
        if (batch.parsed.sentences.length === 0 && batch.parsed.more) {
          ruleParts.push(batch.parsed.how);
          task = batch.parsed.task;
          expect(step).toBeLessThan(10);
          continue;
        }
        return batch;
      }
    };
    const firstBatch = await pullNextCheckBatch("check_mind_yourself page 1");
    const expectedDirectRules = rulesText({
      given: false,
      folderId: folderA.id,
      framed: false,
      sheets: false,
      notRead: false,
      rows: false,
    });
    expect(ruleParts.length).toBe(2);
    expect(ruleParts.join("\n")).toBe(expectedDirectRules);
    expect(firstBatch.parsed.how).toBe(RULES_GIVEN);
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
      expect(rep.parsed.next ?? "").not.toContain("Shortened");
      if (rep.parsed.sentences && rep.parsed.sentences.length > 0 && rep.parsed.task) {
        expect(rep.parsed.how).toBe(RULES_GIVEN);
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
    // Rules were sent only once across all pages of the first Check.
    expect(ruleParts.length).toBe(2);

    // A second Check on the same connection (again: true) gets the rules again in parts: the first
    // Check ended, and the model that asks may be in another chat.
    const secondCheck = await pullNextCheckBatch("second Check on the same connection", true);
    expect(ruleParts.length).toBe(4);
    expect(ruleParts.slice(2).join("\n")).toBe(expectedDirectRules);
    expect(secondCheck.parsed.sentences.length).toBeGreaterThan(0);
    expect(secondCheck.parsed.how).toBe(rulesGivenLine(true));

    // A lost connection / fresh session on the same pairing after receiving only Part 1 restarts
    // from Part 1 and never hands out sentences before Part 2 lands.
    const interrupted = await connectLegacyAgent(agyLaunch);
    const part1Only = expectInsideAntigravityBound<AgentCheckTask>(
      await interrupted.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: checkNoteId, again: true },
      }),
      "interrupted part 1",
    );
    expect(part1Only.parsed.sentences).toEqual([]);
    expect(part1Only.parsed.more).toContain("Part 1 of 2");
    await interrupted.close();

    const resumed = await connectLegacyAgent(agyLaunch);
    const resumedPart1 = expectInsideAntigravityBound<AgentCheckTask>(
      await resumed.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: checkNoteId, again: true },
      }),
      "resumed part 1",
    );
    expect(resumedPart1.parsed.sentences).toEqual([]);
    expect(resumedPart1.parsed.how).toBe(part1Only.parsed.how);
    const resumedPart2 = expectInsideAntigravityBound<AgentCheckTask>(
      await resumed.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: checkNoteId, again: true, task: resumedPart1.parsed.task },
      }),
      "resumed part 2",
    );
    expect(resumedPart2.parsed.sentences).toEqual([]);
    expect([resumedPart1.parsed.how, resumedPart2.parsed.how].join("\n")).toBe(expectedDirectRules);
    const resumedSentences = expectInsideAntigravityBound<AgentCheckTask>(
      await resumed.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: checkNoteId, again: true, task: resumedPart2.parsed.task },
      }),
      "resumed sentences",
    );
    expect(resumedSentences.parsed.sentences.length).toBeGreaterThan(0);
    await resumed.close();
  }, 60_000);

  // protects=on one open outside Antigravity connection the core says the rules were given (RULES_GIVEN) only on the page a call carrying the last part's task gets, or one a report hands on: a part never received, a second chat, a later Check, a stale part's task and the pointer's own call all get the rules again from Part 1, and a report on a part's task is refused (#4339); fails_when=a part sequence goes on without its task, rules given outlive the Check, or the pointer answers a call for the rules with itself
  it("tells an outside Antigravity connection it has the rules only after this chain of calls handed every part", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    await core.updateSettings({ user: { checkAssistantWrites: false } });
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harbour Ledger.md",
        `# Harbour Ledger\n\n${makeSentences(6, "Ledger").join("\n\n")}`,
      ),
    ]);
    if (!doc) throw new Error("Expected the ledger.");
    await core.assignDocumentGroup(doc.id, folder.id);
    const agy = await connectAs(core, "antigravity", "Antigravity");
    const { parsed: created } = parseToolResult<{ mindId: string }>(
      await agy.callTool({
        name: "create_mind",
        arguments: {
          title: "Thirty claims",
          folderId: folder.id,
          markdown: makeSentences(30, "Claim").join("\n\n"),
        },
      }),
    );
    const mindId = created.mindId;
    let calls = 0;
    const check = async (args: { task?: string; again?: boolean }) => {
      calls += 1;
      return expectInsideAntigravityBound<AgentCheckTask>(
        await agy.callTool({ name: "check_mind_yourself", arguments: { mindId, ...args } }),
        `check_mind_yourself ${calls}`,
      ).parsed;
    };
    const expectPart = (page: AgentCheckTask, part: 1 | 2) => {
      expect(page.sentences).toEqual([]);
      expect(page.how).not.toBe(RULES_GIVEN);
      expect(page.more).toContain(`Part ${part} of 2`);
    };
    const report = async (page: AgentCheckTask) =>
      expectInsideAntigravityBound<AgentReported>(
        await agy.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: page.task,
            results: page.sentences.map((s) => ({ n: s.n, verdict: "not found", says: "None." })),
          },
        }),
        "report_check",
      ).parsed;

    const appendSentences = async (after: string, sentences: readonly string[]) => {
      const { parsed: read } = parseToolResult<{ version: string }>(
        await agy.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const { parsed: added } = parseToolResult<{ status: string }>(
        await agy.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: after, text: sentences.join(" ") }],
          },
        }),
      );
      expect(added.status).toBe("applied");
    };
    const expectNoPageOnStaleRules = async (page: AgentCheckTask) => {
      const { parsed: stale } = parseToolResult<AgentReported>(
        await agy.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: page.task,
            results: page.sentences
              .slice(0, 1)
              .map((s) => ({ n: s.n, verdict: "not found", says: "None." })),
          },
        }),
      );
      expect(stale.sentences ?? []).toEqual([]);
      expect(stale.next).toBe(
        translate("en", "agents.check.nextOnCall", { call: "check_mind_yourself" }),
      );
    };

    // Part 1 produced but never received: the next call carries no task and gets Part 1 again.
    const lost = await check({});
    expectPart(lost, 1);
    expect(lost.more).toContain("with this task");
    const part1 = await check({});
    expectPart(part1, 1);
    expect(part1.how).toBe(lost.how);
    // A report on a part's task lands nothing: it gave no sentence.
    const onPart = await agy.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: part1.task,
        results: Array.from({ length: 30 }, (_, i) => ({ n: i + 1, verdict: "not found" })),
      },
    });
    expect((onPart as { isError?: boolean }).isError).toBe(true);
    expect(resultText(onPart)).toBe(
      translate("en", "agents.check.rulesOnlyTask", {
        task: part1.task,
        call: "check_mind_yourself",
      }),
    );
    const part2 = await check({ task: part1.task });
    expectPart(part2, 2);
    expect([part1.how, part2.how].join("\n")).toBe(
      rulesText({
        given: false,
        folderId: folder.id,
        framed: false,
        sheets: false,
        notRead: false,
        rows: false,
      }),
    );
    // Part 1's task once Part 2 followed it starts again; the chain it began goes on.
    expectPart(await check({ task: part1.task }), 1);
    const page = await check({ task: part2.task });
    expect(page.sentences.length).toBeGreaterThan(0);
    expect(page.how).toBe(RULES_GIVEN);
    // The pointer's own call, and the last part's task used once already, get the rules again.
    expectPart(await check({ task: page.task }), 1);
    expectPart(await check({ task: part2.task }), 1);

    // A second chat on the same connection mid-way through the parts: each chain goes on alone.
    const chatA = await check({});
    const chatB = await check({});
    expectPart(chatA, 1);
    expectPart(chatB, 1);
    const chatA2 = await check({ task: chatA.task });
    const chatB2 = await check({ task: chatB.task });
    expectPart(chatA2, 2);
    expectPart(chatB2, 2);
    const pageB = await check({ task: chatB2.task });
    expect(pageB.how).toBe(RULES_GIVEN);
    expect(pageB.sentences.length).toBeGreaterThan(0);

    // Every sentence reported ends the Check; nothing of the report on a part landed.
    let next: AgentCheckTask | AgentReported = pageB;
    let lastPage = pageB;
    let marked = 0;
    for (let round = 0; (next.sentences?.length ?? 0) > 0; round += 1) {
      expect(round).toBeLessThan(10);
      lastPage = next as AgentCheckTask;
      const reported = await report(lastPage);
      marked += reported.marked;
      if ((reported.sentences?.length ?? 0) > 0) expect(reported.how).toBe(RULES_GIVEN);
      next = reported;
    }
    expect(marked).toBe(30);

    // The Note gains 5 sentences; a new chat on the same open connection gets the rules first.
    await appendSentences("¶30+", makeSentences(5, "Late claim"));
    // A report on the ended Check's last page hands on no page under the rules it gave.
    await expectNoPageOnStaleRules(lastPage);
    const later = await check({});
    expectPart(later, 1);
    const later2 = await check({ task: later.task });
    expectPart(later2, 2);
    const laterPage = await check({ task: later2.task });
    expect(laterPage.how).toBe(RULES_GIVEN);
    expect(laterPage.sentences.map((s) => s.text)).toEqual(makeSentences(5, "Late claim"));

    // A Check that ends with nothing left, not on a report, counts its rules as given no more too:
    // explanations in another language keep the report from ending it.
    const explained = parseToolResult<AgentReported>(
      await agy.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: laterPage.task,
          results: laterPage.sentences.map((s) => ({
            n: s.n,
            verdict: "not found",
            explanation: "共享文件里没有提到这一点。",
          })),
        },
      }),
    ).parsed;
    expect(explained.sentences ?? []).toEqual([]);
    const nothingLeft = await check({});
    expect(nothingLeft.sentences).toEqual([]);
    expect(nothingLeft.how).toContain("Nothing is left to check");
    await appendSentences("¶31+", makeSentences(3, "Last claim"));
    await expectNoPageOnStaleRules(laterPage);

    // again: true without the part's task starts again; with it, the parts go on.
    const again1 = await check({ again: true });
    expectPart(again1, 1);
    expect(again1.more).toContain("check_mind_yourself (again: true) with this task");
    expectPart(await check({ again: true }), 1);
    const againPart1 = await check({ again: true });
    const againPart2 = await check({ again: true, task: againPart1.task });
    expectPart(againPart2, 2);
    const againPage = await check({ again: true, task: againPart2.task });
    expect(againPage.how).toBe(rulesGivenLine(true));
    expect(againPage.sentences.length).toBeGreaterThan(0);
    expectPart(await check({ again: true, task: againPage.task }), 1);
    await agy.close();
  }, 60_000);

  // protects=#4339: the three acceptance content rows (30-sentence Check in a conversation with no Passages in the request, 200-sentence Note read, five long Passages read) deliver identical content on Antigravity as on Claude Code / main, and Claude Code's requests and tool results are byte-identical; fails_when=any sentence/character/Passage is lost across Antigravity's extra pages or Claude Code's output changes
  it.each([true])(
    "delivers identical content across the three acceptance rows while keeping Claude Code byte-equal (conversation files %s)",
    async (files) => {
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

              const ruleParts: string[] = [];
              let first: { text: string; bytes: number; parsed: AgentCheckTask };
              let partTask: string | undefined;
              for (;;) {
                checkCalls += 1;
                const raw = await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId, ...(partTask !== undefined && { task: partTask }) },
                });
                const out =
                  client === "antigravity"
                    ? expectInsideAntigravityBound<AgentCheckTask>(
                        raw,
                        `conv check_mind_yourself ${checkCalls}`,
                      )
                    : parseToolResult<AgentCheckTask>(raw);
                rawToolResponses.push(out.text);
                if (out.parsed.sentences.length === 0 && out.parsed.more) {
                  expect(out.parsed.more).not.toContain("Shortened");
                  ruleParts.push(out.parsed.how);
                  partTask = out.parsed.task;
                  expect(checkCalls).toBeLessThan(10);
                  continue;
                }
                first = out;
                break;
              }
              if (client === "antigravity") {
                expect(ruleParts).toEqual([]);
                expect(first.parsed.how).toBe("Read check-rules.txt before you judge.");
                const folder = filesFolderOf(request);
                expect(folder).toBeTruthy();
                const fileText = await readFile(join(folder ?? "", "check-rules.txt"), "utf8");
                expect(fileText).toBe(
                  rulesText({
                    given: false,
                    folderId: null,
                    framed: false,
                    sheets: false,
                    notRead: false,
                    rows: false,
                    ...(files && { conversationFiles: true }),
                  }),
                );
                readRulesFileIfPrompted(first.parsed.how, request);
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
          await ownAiWithFiles(adapter, files),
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
        // Turn 2: ask in indirect words (does not match looksLikeWholeNoteCheck) so no Passages
        // or preloaded check offer ride in the request.
        await core.askInNote({
          mindId,
          pairingId: pairing.id,
          words: "Please review the factual claims here against my Documents and mark any issues.",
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
      // With check-rules.txt (#4875), Antigravity draws its first sentences on call 1 too, taking
      // the same number of tool calls as Claude Code while staying within 10,000 bytes per result.
      expect(agyCheck.totalCalls).toBe(claudeCheck.totalCalls);
      // Claude Code starts with 3 sentences and pages in tens (3, 10, 10, 7 -> 4 reports, never
      // clipped to Antigravity's bound), and its Note prompt keeps the exact check_this_note guidance.
      expect(claudeCheck.checkCalls).toBe(2);
      expect(claudeCheck.reportCalls).toBe(4);
      if (files) {
        expect(claudeCheck.prompts[0]).not.toContain("check_this_note");
      } else {
        expect(claudeCheck.prompts[0]).toContain(
          "call check_this_note before reading the Note or Documents for the check",
        );
      }
      expect(claudeCheck.prompts[1]).toContain(
        "Please review the factual claims here against my Documents and mark any issues.",
      );
      // Compare Claude Code's conversation prompt byte-for-byte against a second Claude Code run
      // with normalized UUIDs, and verify Claude Code's tool outputs match DEFAULT_RESULT_BOUND.
      const claudeFirstTask = JSON.parse(claudeCheck.rawToolResponses[0] ?? "{}") as AgentCheckTask;
      expect(claudeFirstTask.sentences).toHaveLength(3);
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
    },
    60_000,
  );

  // protects=#4339: request-covered Antigravity Checks (whole-Note conversation Check, one-sentence
  // Check, and fallback when a Document changes before delivery) deliver whole rulesText in
  // <preloaded-check-data> with zero check_mind_yourself calls and report_check <= 10,000 B, while
  // Stop between split rule parts restarts cleanly at Part 1 on the next turn; fails_when=preload
  // drops under the 10,000 B tool cap, rules are shortened, or Stop leaves the session believing it
  // already received the rules
  it.each([true])(
    "keeps whole rules in <preloaded-check-data> with zero check_mind_yourself calls on request-covered paths and resets split parts on Stop (conversation files %s)",
    async (files) => {
      const extractOffer = (prompt: string): AgentCheckTask => {
        const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
        expect(match?.[1], "expected <preloaded-check-data> block").toBeTruthy();
        return JSON.parse(match?.[1] ?? "{}") as AgentCheckTask;
      };

      const thirtySentences = makeSentences(30, "Harbour term");
      let runHandler: (request: RunRequest) => Promise<RunEnd> = async () => ({
        kind: "finished",
        reply: "Done.",
      });
      const adapter: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        async purge() {
          return true;
        },
        run: (request) => {
          request.started?.();
          return runHandler(request);
        },
      };

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        await ownAiWithFiles(adapter, files),
        { modelSetUp: false },
      );
      await core.setAgentsEnabled(true);
      core.on("consent.requested", (req) => {
        void core.respondToConsent(req.requestId, true);
      });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const agyPairing = settings.pairings.find((p) => p.client === "antigravity");
      expect(agyPairing).toBeTruthy();
      const pairingId = agyPairing?.id ?? "";

      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(
        sources,
        "Coastal Report.md",
        "# Coastal Report\n\nThe northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.\n",
      );
      const [doc] = await addAndProcess(core, [docPath]);
      expect(doc).toBeTruthy();

      const endedTurns = new Map<string, string>();
      let wakeDone: (() => void) | null = null;
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          endedTurns.set(event.turnId, event.state);
          wakeDone?.();
          wakeDone = null;
        }
      });
      const waitTurn = async (turnId: string) => {
        while (!endedTurns.has(turnId)) {
          await new Promise<void>((resolve) => {
            wakeDone = resolve;
          });
        }
        return endedTurns.get(turnId);
      };

      // 1. Everyday whole-Note Check in Note conversation: whole rulesText in <preloaded-check-data>,
      // zero check_mind_yourself calls, report_check <= 10,000 B.
      const wholeMindId = await seedNoteSentences(core, "Whole Note Check", thirtySentences);
      // Each preloaded page writes one check_mind_yourself row of its own; a call of the model's
      // would add another.
      const checkRows = async () =>
        (await core.listAgentActivity(pairingId)).filter(
          (row) => row.tool === "check_mind_yourself",
        ).length;
      let rowsBefore = await checkRows();
      let wholeOffer: AgentCheckTask | null = null;
      runHandler = async (request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        wholeOffer = extractOffer(prompt);
        expect(wholeOffer.sentences).toHaveLength(3);
        expect(wholeOffer.passages?.length).toBeGreaterThan(0);
        expect(wholeOffer.how).toBe(
          rulesText({
            given: true,
            folderId: null,
            framed: false,
            sheets: false,
            notRead: false,
            rows: false,
            ...(files && { conversationFiles: true }),
          }),
        );
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          let task = wholeOffer.task;
          let sentences = wholeOffer.sentences;
          let totalMarked = 0;
          let pageIndex = 0;
          while (sentences.length > 0) {
            pageIndex += 1;
            const rep = expectInsideAntigravityBound<AgentReported>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: wholeMindId,
                  task,
                  results: sentences.map((s) => ({
                    n: s.n,
                    verdict: "not found",
                    says: "Not stated in excerpt.",
                  })),
                },
              }),
              `whole-note report_check page ${pageIndex}`,
            );
            totalMarked += rep.parsed.marked;
            if (pageIndex === 1) {
              expect(rep.parsed.marked).toBe(3);
              expect(rep.parsed.how).toBe(RULES_GIVEN);
            }
            task = rep.parsed.task ?? "";
            sentences = rep.parsed.sentences ?? [];
          }
          expect(totalMarked).toBe(30);
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Checked all 30 sentences." };
      };
      const start1 = await core.askInNote({
        mindId: wholeMindId,
        pairingId,
        words: "Check every claim in this Note against the shared Documents.",
      });
      expect(start1.kind).toBe("started");
      if (start1.kind === "started") {
        expect(await waitTurn(start1.turnId)).toBe("landed");
      }
      expect(wholeOffer).not.toBeNull();
      let checkToolCalls = (await checkRows()) - rowsBefore - 1;
      expect(checkToolCalls).toBe(0);

      // 2. Multi-page preloaded Note (>90 sentences): report_check hands page 2 directly with
      // RULES_GIVEN (never repeating 16 kB rules) and stays <= 10,000 B, zero check_mind_yourself calls.
      const longMindId = await seedNoteSentences(
        core,
        "Long Preload Note",
        makeSentences(95, "Row"),
      );
      rowsBefore = await checkRows();
      let page2How: string | undefined;
      let page2Count = 0;
      runHandler = async (request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const offer = extractOffer(prompt);
        expect(offer.how).toBe(
          rulesText({
            given: true,
            folderId: null,
            framed: false,
            sheets: false,
            notRead: false,
            rows: false,
            ...(files && { conversationFiles: true }),
          }),
        );
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          const rep = expectInsideAntigravityBound<AgentReported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: longMindId,
                task: offer.task,
                results: offer.sentences.map((s) => ({
                  n: s.n,
                  verdict: "not found",
                  says: "Not stated.",
                })),
              },
            }),
            "95-sentence report_check page 1",
          );
          page2How = rep.parsed.how;
          page2Count = rep.parsed.sentences?.length ?? 0;
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Page 1 reported." };
      };
      const startLong = await core.askInNote({
        mindId: longMindId,
        pairingId,
        words: "Check this note against my Documents.",
      });
      expect(startLong.kind).toBe("started");
      if (startLong.kind === "started") {
        expect(await waitTurn(startLong.turnId)).toBe("landed");
      }
      expect(page2How).toBe(RULES_GIVEN);
      expect(page2Count).toBeGreaterThan(0);
      checkToolCalls = (await checkRows()) - rowsBefore - 1;
      expect(checkToolCalls).toBe(0);

      // 3. One-sentence Check (acpNarrowCheck -> askNarrow): whole rulesText in <preloaded-check-data>,
      // zero check_mind_yourself calls, report_check <= 10,000 B.
      const narrowMindId = await seedNoteSentences(core, "One Sentence Note", [
        "The northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.",
        "Average vessel dwell time dropped to 2.6 days.",
      ]);
      const narrowBlocks = readMind(await connectToMind(core, narrowMindId)).toJSON().content ?? [];
      const firstBlockId = String(narrowBlocks[0]?.attrs?.id ?? "");
      expect(firstBlockId).toBeTruthy();
      let narrowOfferHow = "";
      rowsBefore = await checkRows();
      runHandler = async (request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const offer = extractOffer(prompt);
        narrowOfferHow = offer.how;
        expect(offer.sentences).toHaveLength(1);
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          expectInsideAntigravityBound<AgentReported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: narrowMindId,
                task: offer.task,
                results: [
                  { n: offer.sentences[0]?.n ?? 1, verdict: "not found", says: "Unchecked." },
                ],
              },
            }),
            "narrow report_check",
          );
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Narrow check done." };
      };
      const narrowResult = await core.checkSentences({
        requestId: "req-agy-narrow-1",
        mindId: narrowMindId,
        from: { blockId: firstBlockId, offset: 0 },
        to: { blockId: firstBlockId, offset: 91 },
        action: "check-against-documents",
      });
      expect(narrowResult).toMatchObject({ kind: "checked", checked: 1 });
      checkToolCalls = (await checkRows()) - rowsBefore - 1;
      expect(checkToolCalls).toBe(0);
      expect(narrowOfferHow).toContain(
        rulesText({
          given: true,
          folderId: null,
          framed: false,
          sheets: false,
          notRead: false,
          rows: false,
          ...(files && { conversationFiles: true }),
        }),
      );

      // A sentence too long for a 10,000-byte tool result still comes whole in
      // <preloaded-check-data>: the preload goes in the prompt, not in a tool result.
      const longSentence = `Harbour log: ${Array.from({ length: 1_300 }, (_, i) => `berth${i % 40}`).join(" ")}.`;
      expect(Buffer.byteLength(longSentence)).toBeGreaterThan(ANTIGRAVITY_RESULT_BYTES);
      const longClaimMindId = await seedNoteSentences(core, "Long Claim Note", [
        "The northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.",
        longSentence,
      ]);
      let longOffer: AgentCheckTask | null = null;
      runHandler = async (request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        longOffer = extractOffer(prompt);
        return { kind: "finished", reply: "Seen." };
      };
      const startLongClaim = await core.askInNote({
        mindId: longClaimMindId,
        pairingId,
        words: "Check this note against my Documents.",
      });
      expect(startLongClaim.kind).toBe("started");
      if (startLongClaim.kind === "started") await waitTurn(startLongClaim.turnId);
      const offered = (longOffer as AgentCheckTask | null)?.sentences ?? [];
      expect(offered.map((sentence) => sentence.text)).toContain(longSentence);

      // 4. Fallback when a Document changes between preload draw and delivery: plainFallbackJson
      // still carries whole rulesText({ given: false }) in <preloaded-check-data> with zero
      // check_mind_yourself calls.
      const fallbackMindId = await seedNoteSentences(core, "Fallback Note", [
        "The northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.",
      ]);
      let fallbackOffer: AgentCheckTask | null = null;
      runHandler = async (request) => {
        // Edit the Document before deliverPrompt() runs so preload falls back to plainFallbackJson.
        await writeSourceFile(
          sources,
          "Coastal Report.md",
          "# Coastal Report\n\nThe northern depot shipped 5,100 cartons in the third quarter.\n",
        );
        await addAndProcess(core, [docPath]);
        const delivered = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        fallbackOffer = extractOffer(delivered);
        expect(fallbackOffer.passages).toBeUndefined();
        expect(fallbackOffer.how).toBe(
          rulesText({
            given: false,
            folderId: null,
            framed: false,
            sheets: false,
            notRead: false,
            rows: false,
            ...(files && { conversationFiles: true }),
          }),
        );
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          expectInsideAntigravityBound<AgentReported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: fallbackMindId,
                task: fallbackOffer.task,
                results: [{ n: 1, verdict: "not found", says: "Fallback checked." }],
              },
            }),
            "fallback report_check",
          );
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Fallback done." };
      };
      const startFallback = await core.askInNote({
        mindId: fallbackMindId,
        pairingId,
        words: "Check this note against my Documents.",
      });
      expect(startFallback.kind).toBe("started");
      if (startFallback.kind === "started") {
        expect(await waitTurn(startFallback.turnId)).toBe("landed");
      }
      expect(fallbackOffer).not.toBeNull();

      // 5. Stop mid-rules-parts fallback in a Note conversation: Turn 1 reports without reading
      // check-rules.txt, receives Part 1 of 2, and stops; Turn 2 starts fresh and still enforces
      // reading the rules before landing marks.
      const stopMindId = await seedNoteSentences(
        core,
        "Stop Mid Rules Note",
        makeSentences(5, "Stop"),
      );
      const expectedStopRules = rulesText({
        given: false,
        folderId: null,
        framed: false,
        sheets: false,
        notRead: false,
        rows: false,
        ...(files && { conversationFiles: true }),
      });
      let stopTurnPart1How = "";
      let turn1ConvId = "";
      runHandler = async (request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        expect(prompt).not.toContain("<preloaded-check-data>");
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          const initial = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: stopMindId },
            }),
            "stop-turn initial",
          );
          expect(initial.parsed.sentences.length).toBeGreaterThan(0);
          expect(initial.parsed.how).toBe("Read check-rules.txt before you judge.");
          const part1 = expectInsideAntigravityBound<AgentReported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: stopMindId,
                task: initial.parsed.task,
                results: initial.parsed.sentences.map((s) => ({
                  n: s.n,
                  verdict: "not found",
                  cites: [],
                })),
              },
            }),
            "stop-turn part 1",
          );
          expect(part1.parsed.marked).toBe(0);
          expect(part1.parsed.more).toContain("Part 1 of 2");
          stopTurnPart1How = part1.parsed.how ?? "";
          // Stop the conversation turn between Part 1 and Part 2.
          await core.stopInNote(turn1ConvId);
        } finally {
          await agent.close();
        }
        return { kind: "failed", reason: "other" };
      };
      const startStop1 = await core.askInNote({
        mindId: stopMindId,
        pairingId,
        words: "Please review the factual claims here against my Documents.",
      });
      expect(startStop1.kind).toBe("started");
      if (startStop1.kind === "started") {
        turn1ConvId = startStop1.conversationId;
        expect(await waitTurn(startStop1.turnId)).toBe("stopped");
      }
      expect(stopTurnPart1How.length).toBeGreaterThan(0);

      // Turn 2 on the same conversation still enforces rules reading and starts parts again from Part 1 of 2.
      let restartedParts: string[] = [];
      let restartedSentenceCount = 0;
      runHandler = async (request) => {
        const agent = await connectLegacyAgent(request.server as AgentLaunch);
        try {
          const first = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: stopMindId },
            }),
            "after-stop initial",
          );
          expect(first.parsed.how).toBe("Read check-rules.txt before you judge.");
          const p1 = expectInsideAntigravityBound<AgentReported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: stopMindId,
                task: first.parsed.task,
                results: first.parsed.sentences.map((s) => ({
                  n: s.n,
                  verdict: "not found",
                  cites: [],
                })),
              },
            }),
            "after-stop part 1",
          );
          expect(p1.parsed.marked).toBe(0);
          expect(p1.parsed.more).toContain("Part 1 of 2");
          expect(p1.parsed.how).toBe(stopTurnPart1How);

          const p2 = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: stopMindId, task: p1.parsed.task },
            }),
            "after-stop part 2",
          );
          expect(p2.parsed.sentences).toEqual([]);
          expect(p2.parsed.more).toContain("Part 2 of 2");
          restartedParts = [p1.parsed.how ?? "", p2.parsed.how];

          const batch = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: stopMindId, task: p2.parsed.task },
            }),
            "after-stop sentences",
          );
          expect(batch.parsed.how).toBe(RULES_GIVEN);
          restartedSentenceCount = batch.parsed.sentences.length;
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Restarted cleanly." };
      };
      const startStop2 = await core.askInNote({
        mindId: stopMindId,
        pairingId,
        conversationId: turn1ConvId,
        words: "Please review the factual claims here against my Documents.",
      });
      expect(startStop2.kind).toBe("started");
      if (startStop2.kind === "started") {
        expect(await waitTurn(startStop2.turnId)).toBe("landed");
      }
      expect(restartedParts.join("\n")).toBe(expectedStopRules);
      expect(restartedSentenceCount).toBe(3);
    },
    60_000,
  );

  // protects=#4339 items 2a-2c, 3, and 4: cross-Note chain tasks leave the other Note's chain intact, rule changes between parts restart cleanly at Part 1, a finished Check clears only that Note's chain, and results: [] on a rules-only part task is refused with the rules-only line; fails_when=another Note's task breaks a pending chain, stale Part 2 follows changed rules, an ended Check leaks RULES_GIVEN without rules, or empty results bypass rulesOnlyTask
  it("isolates Note chains, restarts when rules change between parts, handles Check end during another chain, and refuses empty reports on rules-only tasks", async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(
      sources,
      "HarbourRef.md",
      "# Harbour Reference\n\nThe northern depot shipped 4,812 cartons in Q3.\n",
    );
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    try {
      const [doc] = await addAndProcess(core, [docPath]);
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const noteA = parseToolResult<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Chain Note A",
              markdown: makeSentences(2, "Alpha").join("\n\n"),
            },
          }),
        ).parsed.mindId;
        const noteB = parseToolResult<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Chain Note B",
              markdown: makeSentences(2, "Beta").join("\n\n"),
            },
          }),
        ).parsed.mindId;

        // 2a + 4: Note B carrying Note A's Part 1 task starts Note B at Part 1 AND leaves Note A's chain intact.
        const a1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteA } }),
          "noteA part 1",
        ).parsed;
        expect(a1.sentences).toEqual([]);
        expect(a1.more).toContain("Part 1 of 2");

        // 3 (part 1): report_check with results: [] on a rules-only part task is refused with rulesOnlyTask.
        const emptyReportRaw = await agent.callTool({
          name: "report_check",
          arguments: { mindId: noteA, task: a1.task, results: [] },
        });
        expect((emptyReportRaw as { isError?: boolean }).isError).toBe(true);
        expect(resultText(emptyReportRaw)).toContain(
          translate("en", "agents.check.rulesOnlyTask", {
            task: a1.task,
            call: "check_mind_yourself",
          }),
        );

        const b1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteB, task: a1.task },
          }),
          "noteB with noteA task",
        ).parsed;
        expect(b1.sentences).toEqual([]);
        expect(b1.more).toContain("Part 1 of 2");

        const a2 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteA, task: a1.task },
          }),
          "noteA part 2 after noteB",
        ).parsed;
        expect(a2.sentences).toEqual([]);
        expect(a2.more).toContain("Part 2 of 2");

        // 2c (different Note): finishing Note A's Check leaves Note B's pending Part 1 chain intact.
        const aPage = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteA, task: a2.task },
          }),
          "noteA sentences",
        ).parsed;
        expect(aPage.sentences).toHaveLength(2);
        const aDone = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: noteA,
              task: aPage.task,
              results: aPage.sentences.map((s) => ({
                n: s.n,
                verdict: "not found",
                explanation: "Not in the reference.",
              })),
            },
          }),
          "noteA report done",
        ).parsed;
        expect(aDone.marked).toBe(2);

        // Note B's chain still advances directly to Part 2 after Note A's Check ended.
        const b2 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteB, task: b1.task },
          }),
          "noteB part 2 after noteA ended",
        ).parsed;
        expect(b2.sentences).toEqual([]);
        expect(b2.more).toContain("Part 2 of 2");

        // 2c (same Note): while a second caller holds Note B's Part 2 task (b2.task), another
        // check completes Note B and ends it; carrying b2.task into a recheck must NOT receive
        // RULES_GIVEN without rules — it restarts from Part 1.
        const bPage = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteB, task: b2.task },
          }),
          "noteB sentences",
        ).parsed;
        expect(bPage.sentences).toHaveLength(2);
        // Start another pending Part 1 chain on Note B (e.g. second chat calling check_mind_yourself)
        // before the first finishes Note B.
        const bHeldP1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteB } }),
          "noteB second chain part 1",
        ).parsed;
        expect(bHeldP1.sentences).toEqual([]);
        expect(bHeldP1.more).toContain("Part 1 of 2");

        const bDone = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: noteB,
              task: bPage.task,
              results: bPage.sentences.map((s) => ({
                n: s.n,
                verdict: "not found",
                explanation: "Not in the reference.",
              })),
            },
          }),
          "noteB report done",
        ).parsed;
        expect(bDone.marked).toBe(2);

        const bAfterEnd = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteB, again: true, task: bHeldP1.task },
          }),
          "noteB held chain after end",
        ).parsed;
        expect(bAfterEnd.sentences).toEqual([]);
        expect(bAfterEnd.more).toContain("Part 1 of 2");

        // 2b: rules changed between Part 1 and Part 2 (Note moves into a Folder -> folderId changes rulesText).
        const noteC = parseToolResult<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Folder Change Note",
              markdown: makeSentences(2, "Gamma").join("\n\n"),
            },
          }),
        ).parsed.mindId;
        const c1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteC } }),
          "noteC part 1 unfiled",
        ).parsed;
        expect(c1.sentences).toEqual([]);
        expect(c1.more).toContain("Part 1 of 2");

        // Move Note C and its Document into a Folder so `folderId` changes rulesText.
        await core.moveToFolder({
          mindIds: [noteC],
          ...(doc && { documentIds: [doc.id] }),
          folderId: folder.id,
        });

        const cRestart1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: noteC, task: c1.task },
          }),
          "noteC restart part 1 foldered",
        ).parsed;
        expect(cRestart1.sentences).toEqual([]);
        expect(cRestart1.more).toContain("Part 1 of");

        const cParts = [cRestart1.how];
        let nextTask = cRestart1.task;
        let curMore = cRestart1.more ?? "";
        for (let i = 0; i < 6 && !curMore.includes("(complete)"); i += 1) {
          const p = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: noteC, task: nextTask },
            }),
            `noteC foldered part ${i + 2}`,
          ).parsed;
          expect(p.sentences).toEqual([]);
          cParts.push(p.how);
          nextTask = p.task;
          curMore = p.more ?? "";
        }
        expect(cParts.join("\n")).toContain(folder.id);
        expect(cParts.join("\n")).toBe(
          rulesText({
            given: false,
            folderId: folder.id,
            framed: false,
            sheets: false,
            notRead: false,
            rows: false,
          }),
        );
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  }, 90_000);

  // protects=#4339 items 1 and 2d: at a mocked 1,700-byte bound where a rules part cannot carry how, task, and more whole, check_mind_yourself refuses in plain words without stubbing task or looping; fails_when=ensureResultFits clips task/more to "…" and loops
  it("refuses an un-fittable rules part end to end at a mocked 1,700-byte bound without stubbing task or looping", async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(
      sources,
      "TightRef.md",
      "# Tight Ref\n\nRevenue was 100.\n",
    );
    hostBoundOverride.current = { tokens: DEFAULT_RESULT_BOUND.tokens, bytes: 1_700 };
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    try {
      await addAndProcess(core, [docPath]);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const mindId = parseToolResult<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Tight Note", markdown: "Revenue was 100 in FY24." },
          }),
        ).parsed.mindId;

        // Walk parts until one refuses: no part may ever return a stubbed task ("…") or loop.
        let carriedTask: string | undefined;
        let refusedText: string | null = null;
        for (let step = 0; step < 30; step += 1) {
          const raw = await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, ...(carriedTask && { task: carriedTask }) },
          });
          if ((raw as { isError?: boolean }).isError) {
            refusedText = resultText(raw);
            break;
          }
          const parsed = JSON.parse(resultText(raw)) as AgentCheckTask;
          expect(Buffer.byteLength(resultText(raw), "utf8")).toBeLessThanOrEqual(1_700);
          expect(parsed.task).not.toContain("…");
          expect(parsed.more ?? "").not.toContain("…");
          carriedTask = parsed.task;
        }
        expect(refusedText).toBe(translate("en", "agents.check.rulesTooLarge"));
      } finally {
        await agent.close();
      }
    } finally {
      hostBoundOverride.current = null;
      await core.close();
    }
  }, 60_000);

  // protects=#4339 items 3 and 5: on a 32 kB program (Claude Code), a whole rules-alone task refuses report_check (both with results and with results: []) with rulesOnlyTask, and only a follow-up check_mind_yourself carrying that task receives the long sentence with RULES_GIVEN; fails_when=whole rules-alone bypasses rulesOnlyTask or advances without carrying its task
  it("refuses report_check on a whole rules-alone task on Claude Code and requires its task on the follow-up call", async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(
      sources,
      "LongSentenceRef.md",
      "# Long Ref\n\nDepot audit metric confirmed.\n",
    );
    const { core } = await startAgentsCore(replyingModel("ok"), {}, { modelSetUp: false });
    try {
      await addAndProcess(core, [docPath]);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const big = `${"Depot audit metric ".repeat(Math.ceil(21_000 / 19)).slice(0, 20_999)}.`;
        const mindId = parseToolResult<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Long Sentence Note",
              markdown: `${big}\n\nShort follow-up claim about 4,812 cartons.`,
            },
          }),
        ).parsed.mindId;

        const alone = parseToolResult<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        ).parsed;
        expect(alone.sentences).toEqual([]);
        expect(alone.more).toContain("with this task");

        const expectedRefusal = translate("en", "agents.check.rulesOnlyTask", {
          task: alone.task,
          call: "check_mind_yourself",
        });
        const withResults = await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: alone.task,
            results: [{ n: 1, verdict: "not found", explanation: "Premature." }],
          },
        });
        expect((withResults as { isError?: boolean }).isError).toBe(true);
        expect(resultText(withResults)).toBe(expectedRefusal);

        const withEmpty = await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: alone.task, results: [] },
        });
        expect((withEmpty as { isError?: boolean }).isError).toBe(true);
        expect(resultText(withEmpty)).toBe(expectedRefusal);

        // Without carrying the task, the model gets the rules alone again rather than RULES_GIVEN.
        const withoutTask = parseToolResult<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        ).parsed;
        expect(withoutTask.sentences).toEqual([]);

        // Carrying the returned task delivers the long sentence with RULES_GIVEN.
        const withTask = parseToolResult<AgentCheckTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, task: withoutTask.task },
          }),
        ).parsed;
        expect(withTask.how).toBe(rulesGivenLine(false));
        expect(withTask.sentences[0]?.text).toBe(big);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  }, 60_000);

  // protects=#4339 item 8: direct workbook checks inherit unchanged covered sheets on report-handed pages instead of resending sheets and halving the sentence bound on every page; fails_when=Antigravity or Claude Code re-pages sheets on every report_check handed page
  it("inherits unchanged covered workbook sheets on report-handed direct pages for Antigravity and Claude Code", async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(
      sources,
      "WorkbookRef.md",
      "# Reference\n\nRevenue was £45,000,000 in FY24.\n",
    );
    const makeRows = (sheetIdx: number) => [
      ["Line item", "Amount", "Note"],
      ["Revenue", 45000, "Group"],
      ["Costs", 12000, "Group"],
      ...Array.from({ length: 160 }, (_, r) => [
        `Sheet ${sheetIdx} commentary row ${r + 1}: ${"c".repeat(80)}`,
        "",
        "",
      ]),
      ["Units", "£ thousands", ""],
    ];
    const wbPath = await writeSourceFile(
      sources,
      "Heavy492.xlsx",
      xlsxOf([
        { name: "PL_1", rows: makeRows(1) },
        { name: "PL_2", rows: makeRows(2) },
        { name: "PL_3", rows: makeRows(3) },
      ]),
    );

    for (const cfg of [
      {
        client: "antigravity" as const,
        maxBytes: ANTIGRAVITY_RESULT_BYTES,
        maxCalls: 35,
        maxSheetsFrom: 8,
      },
      {
        client: "claude-code" as const,
        maxBytes: DEFAULT_RESULT_BOUND.bytes,
        maxCalls: 20,
        maxSheetsFrom: 3,
      },
    ]) {
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { canvasFiles: createCanvasFiles(join(sources, `canvases-${cfg.client}`)) },
        { modelSetUp: false },
      );
      try {
        const [doc] = await addAndProcess(core, [docPath]);
        const folder = await core.createLibraryGroup({ name: "Finance", description: "" });
        if (doc) await core.assignDocumentGroup(doc.id, folder.id);
        await core.updateSettings({ user: { checkAssistantWrites: false } });
        await core.setAgentsEnabled(true);
        const { launch } = await core.connectAgent({
          name: cfg.client,
          client: cfg.client,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const agent = await connectLegacyAgent(launch);
        try {
          const { mindId } = parseToolResult<{ mindId: string }>(
            await agent.callTool({ name: "hand_over_file", arguments: { path: wbPath } }),
          ).parsed;
          let totalCalls = 0;
          let sheetsFromCalls = 0;
          let pagesWithSheets = 0;
          let checkedSentences = 0;

          type WorkbookPage = AgentCheckTask & { next?: string | null };
          const call = async (name: string, args: Record<string, unknown>) => {
            totalCalls += 1;
            const raw = await agent.callTool({ name, arguments: args });
            const out = parseToolResult<WorkbookPage>(raw);
            expect(out.bytes, `${cfg.client}:${name}`).toBeLessThanOrEqual(cfg.maxBytes);
            return out.parsed;
          };

          let partTask: string | undefined;
          let page: WorkbookPage;
          for (;;) {
            const drawn = await call("check_mind_yourself", {
              mindId,
              ...(partTask && { task: partTask }),
            });
            if (drawn.sentences.length === 0 && drawn.more) {
              partTask = drawn.task;
              continue;
            }
            page = drawn;
            break;
          }

          while (page.sentences.length > 0 && page.task) {
            checkedSentences += page.sentences.length;
            if ((page.sheets?.length ?? 0) > 0) pagesWithSheets += 1;
            let cursor = page.sheetsNext;
            while (cursor !== undefined) {
              sheetsFromCalls += 1;
              const part = await call("check_mind_yourself", {
                mindId,
                sheetsFrom: cursor,
                task: page.task,
              });
              cursor = part.sheetsNext;
            }
            const rep = await call("report_check", {
              mindId,
              task: page.task,
              results: page.sentences.map((s) => ({
                n: s.n,
                verdict: "nothing to check",
                explanation: "Text row.",
              })),
            });
            if ((rep.sentences?.length ?? 0) > 0 && rep.task) {
              page = rep;
            } else {
              break;
            }
          }

          expect(checkedSentences).toBe(498);
          expect(pagesWithSheets).toBe(1);
          expect(sheetsFromCalls).toBeLessThanOrEqual(cfg.maxSheetsFrom);
          expect(totalCalls).toBeLessThanOrEqual(cfg.maxCalls);
        } finally {
          await agent.close();
        }
      } finally {
        await core.close();
      }
    }
  }, 120_000);
});
