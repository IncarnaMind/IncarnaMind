/**
 * No Tool's result is larger than every agent's app keeps of one result whole (#3941): each Tool,
 * called with its largest admitted input through the shim the app ships, sends a result within the
 * bound, in English and Chinese, and what doesn't fit says how much is left and the call for it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { AgentAccess } from "../../src/core/agents/access";
import { createAgentServer } from "../../src/core/agents/mcp";
import { rulesText } from "../../src/core/agents/ownCheck";
import {
  CODEX_MIN_EXEC_OUTPUT_TOKENS,
  CODEX_STARTED_PART_BOUND,
  countLines,
  DEFAULT_RESULT_BOUND,
  ensureResultFits,
  fitWhile,
  MIN_OPENCODE_TOOL_OUTPUT_VERSION,
  OPENCODE_PART_HEADROOM_BYTES,
  OPENCODE_TOOL_OUTPUT,
  opencodeHonoursToolOutput,
  partBoundFor,
  RESULT_BYTES,
  RESULT_TOKENS,
  resultBoundFor,
  resultFits,
  resultSize,
  safeSlice,
} from "../../src/core/agents/resultBound";
import { createAgentWorkings, keepStoredReport } from "../../src/core/agents/workings";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import {
  AGENT_TOOLS,
  ALL_SHARED_ID,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  NOT_IN_A_FOLDER_ID,
} from "../../src/core/api";
import { createNodeDeckFiles } from "../../src/core/decks/places";
import { openDatabase } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  resultText,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { agentAccessWith } from "../helpers/fakeAgentAccess";
import { refOf, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { called, type Given, mindIdOf, runner, written } from "../helpers/ownRunShared";
import { para, plainDeck, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

type Language = "en" | "zh-CN";
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const MEASURE = process.env.MEASURE_TOOLS === "1";

const SENTENCES: Record<Language, readonly string[]> = {
  en: [
    "The northern depot shipped 4,812 cartons in the third quarter, up from 3,960 a year earlier.",
    "Maria Chen said the freight contract renews on 14 March unless either side gives ninety days' notice.",
    "Average dwell time at the southern yard fell to 2.6 days after the second crane came into service.",
    "The board approved a capital budget of £2.1 million for the cold-store extension, subject to planning consent.",
    "Customer complaints about late deliveries dropped by 18% once the new routing software went live.",
  ],
  "zh-CN": [
    "北区仓库第三季度发出四千八百一十二箱货物，比去年同期的三千九百六十箱有所增加。",
    "陈玛丽表示，运输合同将于三月十四日续签，除非任何一方提前九十天发出通知。",
    "第二台起重机投入使用后，南区堆场的平均停留时间降至二点六天。",
    "董事会批准了冷库扩建的二百一十万英镑资本预算，但须获得规划许可。",
    "新的路线软件上线后，关于延迟交货的客户投诉下降了百分之十八。",
  ],
};

function minutes(language: Language, n: number, chars: number, breaks = true): string {
  const lines: string[] = [language === "en" ? `# Meeting ${n}` : `# 会议 ${n}`, ""];
  let size = 0;
  for (let i = 0; size < chars; i++) {
    const base = SENTENCES[language][i % 5] ?? "";
    const line =
      language === "en"
        ? `${base.replace(/\.$/, "")} (item ${n}-${i}).`
        : `${base.replace(/。$/, "")}（第${n}-${i}项）。`;
    lines.push(line);
    if (i % 4 === 3) lines.push("");
    size += line.length;
  }
  return breaks ? lines.join("\n") : lines.join(language === "en" ? " " : "");
}

const tokensIn = (text: string) =>
  [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\]/g)].map((match) => match[0]);
const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as { isError?: boolean; structuredContent: T };
  expect(isError ?? false, resultText(result)).toBe(false);
  return structuredContent;
};
const refusalText = (result: unknown): string => {
  const { isError } = result as { isError?: boolean };
  expect(isError).toBe(true);
  return resultText(result);
};

interface Measured {
  chars: number;
  bytes: number;
  tokens: number;
}

const maxByTool = new Map<string, Measured>();
function recordMax(key: string, size: Measured): void {
  const prev = maxByTool.get(key);
  if (!prev || size.bytes > prev.bytes || size.tokens > prev.tokens) {
    maxByTool.set(key, size);
  }
}

function expectWithinBound(result: unknown, what: string): Measured {
  const text = resultText(result);
  const sent = JSON.parse(text) as object;
  const size = resultSize(sent);
  expect(resultFits(sent), `${what}: ${JSON.stringify(size)}`).toBe(true);
  expect(text.length, what).toBeLessThanOrEqual(RESULT_BYTES);
  recordMax(what, size);
  return size;
}

function parseWrittenAndFrom(left: string): { written: string; from: number } {
  const written =
    /written\s+[“"]([^”"]+)[”"]/.exec(left)?.[1] ??
    /written\s*设为\s*[“"]([^”"]+)[”"]/.exec(left)?.[1];
  const from = /from(?:\s*设为)?\s*(\d+)/.exec(left)?.[1];
  expect(written, left).toBeTruthy();
  expect(from, left).toBeTruthy();
  return { written: written ?? "", from: Number(from) };
}

function parseFrom(left: string): number {
  const from = /from(?:\s*设为)?\s*(\d+)/.exec(left)?.[1];
  expect(from, left).toBeTruthy();
  return Number(from);
}

function parseAfter(left: string): string {
  const after =
    /after\s+[“"]([^”"]+)[”"]/.exec(left)?.[1] ?? /after\s*设为\s*[“"]([^”"]+)[”"]/.exec(left)?.[1];
  expect(after, left).toBeTruthy();
  return after ?? "";
}

function parseRunAndOffset(left: string): { runId: string; offset: number } {
  const runId =
    /runId\s+[“"]([^”"]+)[”"]/.exec(left)?.[1] ?? /runId\s*设为\s*[“"]([^”"]+)[”"]/.exec(left)?.[1];
  const offset = /offset(?:\s*设为)?\s*(\d+)/.exec(left)?.[1];
  expect(runId, left).toBeTruthy();
  expect(offset, left).toBeTruthy();
  return { runId: runId ?? "", offset: Number(offset) };
}

function wideWorkbook(cols: number, rows: number): Buffer {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Wide");
  for (let c = 0; c < cols; c++) sheet.text(refOf(c, 1), `Col_${c + 1}`);
  for (let r = 2; r <= rows + 1; r++) {
    for (let c = 0; c < cols; c++) sheet.number(refOf(c, r), r * 100 + c);
  }
  return book.xlsx();
}

function numberedDeck(slideCount: number, language: Language, linesPerSlide = 4): Uint8Array {
  const slides = Array.from({ length: slideCount }, (_, i) => ({
    title: language === "en" ? `Slide ${i + 1}: Depot operations` : `第 ${i + 1} 页：仓库运营`,
    lines: Array.from({ length: linesPerSlide }, (__, j) =>
      language === "en"
        ? `${SENTENCES.en[(i + j) % 5]} (s${i + 1}-${j + 1})`
        : `${SENTENCES["zh-CN"][(i + j) % 5]}（${i + 1}-${j + 1}）`,
    ),
  }));
  return plainDeck(slides);
}

function singleSlideWithManyShapes(shapeCount: number, textCharsPerShape: number): Uint8Array {
  const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const ROOT_RELS = {
    name: "_rels/.rels",
    data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  };
  const bodyText = "Depot carton shipment review for the quarterly audit. ".repeat(
    Math.ceil(textCharsPerShape / 54),
  );
  const shapes = Array.from({ length: shapeCount }, (_, i) =>
    sp({
      id: i + 2,
      name: `Box ${i + 1}`,
      spPr: xfrm(100_000, 100_000 + i * 200_000, 4_000_000, 400_000),
      body: txBody(para(bodyText.slice(0, textCharsPerShape))),
    }),
  ).join("");
  return new Uint8Array(pptxOf({ slides: [{ shapes }], parts: [ROOT_RELS] }));
}

function overflowDeck(shapeCount: number): Uint8Array {
  const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const ROOT_RELS = {
    name: "_rels/.rels",
    data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  };
  const shapes = Array.from(
    { length: shapeCount },
    (_, i) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${i + 2}" name="Small Box ${i + 1}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="${200_000 + i * 200_000}"/><a:ext cx="1200000" cy="300000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr><a:noAutofit/></a:bodyPr><a:lstStyle/>${para("Short.")}</p:txBody></p:sp>`,
  ).join("");
  return new Uint8Array(pptxOf({ slides: [{ shapes }], parts: [ROOT_RELS] }));
}

/** A minimal in-process client transport paired with StdioServerTransport over PassThrough streams. */
function pairTransport(toServer: PassThrough, toClient: PassThrough): Transport {
  let buf = "";
  const transport: Transport = {
    start: async () => {
      toClient.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\n");
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) transport.onmessage?.(JSON.parse(line));
          idx = buf.indexOf("\n");
        }
      });
    },
    send: async (message) => {
      toServer.write(`${JSON.stringify(message)}\n`);
    },
    close: async () => {
      toServer.end();
      toClient.end();
    },
  };
  return transport;
}

async function citeTokens(agent: Agent, documentIds: string[], want: number): Promise<string[]> {
  const found: string[] = [];
  for (const documentId of documentIds) {
    let from: string | null | undefined;
    do {
      const part = structured<{ passages: { text: string }[]; next: string | null }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId, cited: true, ...(from && { from }) },
        }),
      );
      for (const passage of part.passages) found.push(...tokensIn(passage.text));
      from = part.next;
    } while (from && found.length < want);
    if (found.length >= want) break;
  }
  return found.slice(0, want);
}

function noteText(language: Language, tokens: readonly string[], badEvery = 0): string {
  return tokens
    .map((token, i) => {
      const cite = badEvery > 0 && i % badEvery === 0 ? token.replace(/\]$/, "x]") : token;
      return language === "en"
        ? `Finding ${i}: the depot figures moved as the minutes record ${cite}.`
        : `第${i}条发现：仓库数据如会议纪要所记录的那样变化${cite}。`;
    })
    .join(language === "en" ? " " : "");
}

interface Told {
  citations: { cite: string; check: string; quote: string | null; text?: string }[];
  found: number;
  left?: string;
}

async function restOf(agent: Agent, told: Told, tag: string): Promise<Told["citations"]> {
  const all = [...told.citations];
  let left = told.left;
  while (left) {
    const { written, from } = parseWrittenAndFrom(left);
    const page = await agent.callTool({
      name: "check_citations",
      arguments: { written, from },
    });
    expectWithinBound(page, tag);
    const listed = structured<{ citations: Told["citations"]; left?: string }>(page);
    all.push(...listed.citations);
    left = listed.left;
  }
  return all;
}

describe("every Tool's result fits what each agent's app keeps (#3941)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=shared bound stays under Claude Code (50k chars), Codex (40k bytes / 10k tokens), and OpenCode (51.2k bytes) for both Latin and Chinese, and safeSlice never splits surrogate pairs; fails_when=a value over either limit passes resultFits or safeSlice leaves a lone surrogate
  it("keeps the bound under each app's line and slices safely", () => {
    expect(RESULT_BYTES).toBeLessThan(50_000);
    expect(RESULT_BYTES).toBeLessThan(10_000 * 4);
    expect(RESULT_BYTES).toBeLessThan(51_200);
    expect(RESULT_TOKENS).toBeLessThan(10_000);
    const at = { text: "a".repeat(RESULT_BYTES - 11) };
    expect(resultSize(at).bytes).toBe(RESULT_BYTES);
    expect(resultFits(at)).toBe(true);
    expect(resultFits({ text: "a".repeat(RESULT_BYTES - 10) })).toBe(false);
    expect(resultFits({ text: "仓".repeat(RESULT_TOKENS - 20) })).toBe(true);
    expect(resultFits({ text: "仓".repeat(RESULT_TOKENS) })).toBe(false);
    const emoji = "a😀b";
    expect(safeSlice(emoji, 2)).toBe("a");
    expect(safeSlice(emoji, 3)).toBe("a😀");

    // Bound is a per-client value (all start at DEFAULT_RESULT_BOUND in #3941; #3970 tunes per client).
    for (const client of ["claude-code", "codex", "opencode", null, undefined] as const) {
      expect(resultBoundFor(client)).toEqual(DEFAULT_RESULT_BOUND);
    }
    const narrow = { tokens: 100, bytes: 400 };
    expect(resultFits({ text: "a".repeat(380) }, narrow)).toBe(true);
    expect(resultFits({ text: "a".repeat(420) }, narrow)).toBe(false);
    expect(fitWhile(500, (n) => ({ text: "a".repeat(n) }), narrow).count).toBe(389);
  });

  // protects=a part of many Documents' text takes a larger bound only from a host's own limit: Claude Code's stays under its 50,000 characters and, counting tokens at their most, its 25,000 tokens; OpenCode's under the 51,200 bytes it keeps; Codex, which gives its model less than it is sent, and any host not known keep the default (#3970); fails_when=a part's bound passes a host's limit, or a host not listed gets more than the default
  it("bounds a part by each host's own limit, and an unknown host by the default", () => {
    const claude = partBoundFor("claude-code");
    expect(claude.bytes).toBeLessThan(50_000);
    expect(claude.tokens).toBeLessThan(25_000);
    expect(claude.ceiling).toBe(true);
    expect(partBoundFor("opencode").bytes).toBeLessThan(51_200);
    for (const client of ["codex", "another-host", null, undefined]) {
      expect(partBoundFor(client)).toEqual(DEFAULT_RESULT_BOUND);
    }
    // At their most, a token for every two ASCII characters and two for any other.
    const frame = JSON.stringify({ text: "" }).length;
    expect(resultSize({ text: "a".repeat(1_000) }, claude).tokens).toBe(
      Math.ceil((1_000 + frame) / 2),
    );
    expect(resultFits({ text: "a".repeat(claude.bytes - frame) }, claude)).toBe(true);
    expect(resultFits({ text: "a".repeat(claude.bytes - frame + 1) }, claude)).toBe(false);
    for (const character of ["仓", "क", "é", "🚢"]) {
      const most = Math.floor((claude.tokens - Math.ceil(frame / 2)) / 2);
      expect(resultFits({ text: character.repeat(most) }, claude)).toBe(true);
      expect(resultFits({ text: character.repeat(most + 1) }, claude)).toBe(false);
    }
  });

  // protects=only the Claude Code a Note's conversation starts reads parts as large as read_passages declares to it, the declared characters within Claude Code's 500,000 and its bytes under them, so a part is never saved to a file in any script; the User's own terminal and hosts without a verified started bound keep their part (#3970, #3948); fails_when=the declared size passes Claude Code's ceiling, a part's bytes pass what it declares, or an outside terminal, unverified OpenCode or an unknown host gets the larger part
  it("bounds a part of the Claude Code a Note's conversation starts by what its Tool declares", () => {
    const started = partBoundFor("claude-code", true);
    const declared = started.declaredChars ?? 0;
    expect(declared).toBeLessThanOrEqual(500_000);
    expect(started.bytes).toBeLessThan(declared);
    expect(started.ceiling).toBe(true);
    expect(partBoundFor("claude-code", false)).toEqual(partBoundFor("claude-code"));
    expect(partBoundFor("claude-code").declaredChars).toBeUndefined();
    for (const client of ["codex", "opencode", "another-host", null, undefined]) {
      expect(partBoundFor(client, true)).toEqual(partBoundFor(client));
    }
    // Characters never outnumber UTF-8 bytes, so a part within its bytes is within what it declares.
    for (const character of ["a", "仓", "क", "é", "🚢"]) {
      const text = character.repeat(1_000);
      expect(text.length).toBeLessThanOrEqual(Buffer.byteLength(text, "utf8"));
    }
  });

  // protects=a started Codex Note conversation gets the 288,000-byte part bound only when the active delivery path is verified (direct MCP or covering exec budget with no yielded wait), while unverified Codex paths and external Codex keep DEFAULT_RESULT_BOUND (#3948); fails_when=an unverified started Codex path gets more than 32,000 bytes, verified started Codex stays on 32,000 bytes, or CODEX_MIN_EXEC_OUTPUT_TOKENS fails to cover a full part
  it("gives a started Codex Note conversation 288,000-byte parts only when delivery is verified", () => {
    expect(partBoundFor("codex")).toEqual(DEFAULT_RESULT_BOUND);
    expect(partBoundFor("codex", false)).toEqual(DEFAULT_RESULT_BOUND);
    expect(partBoundFor("codex", false, null, true)).toEqual(DEFAULT_RESULT_BOUND);
    expect(partBoundFor("codex", true)).toEqual(DEFAULT_RESULT_BOUND);
    expect(partBoundFor("codex", true, null, false)).toEqual(DEFAULT_RESULT_BOUND);
    const verified = partBoundFor("codex", true, null, true);
    expect(verified).toEqual(CODEX_STARTED_PART_BOUND);
    expect(verified).toEqual({ tokens: 144_000, bytes: 288_000, ceiling: true });
    expect(verified.declaredChars).toBeUndefined();
    // Codex counts output tokens as UTF-8 bytes / 4; the minimum exec budget covers a full part with headroom.
    expect(Math.ceil(verified.bytes / 4)).toBeLessThan(CODEX_MIN_EXEC_OUTPUT_TOKENS);
    expect(2 * Math.ceil(verified.bytes / 4)).toBeLessThanOrEqual(200_000);
  });

  // protects=readParts captures the part bound once before the first await and uses that one value for planning, readPart fitting, and MCP result fitting even if delivery verification flips mid-read (#3948); fails_when=verification flipping false->true during refreshLiveTranscripts mixes 288,000 B planning with 32,000 B MCP fitting and clips Passage text without a continuation
  it("captures one part bound before awaiting refresh so a mid-read verification flip never clips Passages", async () => {
    const makePassages = (documentId: string, documentName: string, count: number) =>
      Array.from({ length: count }, (_, position) => ({
        passageId: `${documentId}.p.${String(position).padStart(4, "0")}`,
        documentId,
        documentName,
        documentKind: "markdown" as const,
        contentHash: `hash-${documentId}`,
        pageFrom: null,
        pageTo: null,
        position,
        seq: position,
        windowFrom: 0,
        windowTo: 0,
        text: `MARKER-${documentId}-${position}: ${"Harbour audit summary of berth depth, tides and vessels. ".repeat(20)}`,
      }));
    const byDoc = new Map([
      ["doc-1", makePassages("doc-1", "First log", 35)],
      ["doc-2", makePassages("doc-2", "Second log", 35)],
    ]);

    let verified = false;
    let flipTo: boolean | null = true;
    const oversizedCalls: { tool: string; size: Measured }[] = [];
    const access = agentAccessWith({
      documentsIn: () => ["doc-1", "doc-2"],
      documentsNamed: (ids) =>
        ids.map((id) => ({
          id,
          name: id === "doc-1" ? "First log" : "Second log",
          kind: "markdown" as const,
        })),
      passagesBetween: (documentId, from, to) => (byDoc.get(documentId) ?? []).slice(from, to + 1),
      refreshLiveTranscripts: () => {
        if (flipTo === null) return undefined;
        const next = flipTo;
        flipTo = null;
        return Promise.resolve().then(() => {
          verified = next;
          return undefined;
        });
      },
      partBound: () => partBoundFor("codex", true, null, verified),
    });

    const { server } = createAgentServer(access, "0.0.0", false, (tool, size) => {
      oversizedCalls.push({ tool, size });
    });
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    await server.connect(new StdioServerTransport(toServer, toClient));
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(pairTransport(toServer, toClient));
    await client.listTools();

    type PartOut = {
      part: number;
      parts: number;
      plan: string;
      documents: { documentId: string; passages?: { text: string }[] }[];
      left?: string;
    };

    // 1. Starts unverified (32,000 B), flips to verified (288,000 B) during refreshLiveTranscripts:
    // planning and MCP fitting both use the captured 32,000 B bound with no silent clipping.
    const firstRes = await client.callTool({
      name: "read_passages",
      arguments: { folderId: "coast", part: 1 },
    });
    expect((firstRes as { isError?: boolean }).isError ?? false).toBe(false);
    const first = structured<PartOut>(firstRes);
    expect(oversizedCalls).toEqual([]);
    expect(first.left).toBeUndefined();
    expect(resultFits(first, DEFAULT_RESULT_BOUND)).toBe(true);
    expect(first.parts).toBeGreaterThan(1);

    const seen = new Set<string>();
    const collect = (out: PartOut) => {
      for (const doc of out.documents) {
        for (const p of doc.passages ?? []) {
          const m = /MARKER-doc-\d+-\d+/.exec(p.text);
          if (m?.[0]) seen.add(m[0]);
        }
      }
    };
    collect(first);
    for (let part = 2; part <= first.parts; part += 1) {
      const nextRes = await client.callTool({
        name: "read_passages",
        arguments: { folderId: "coast", plan: first.plan, part },
      });
      const out = structured<PartOut>(nextRes);
      expect(out.left).toBeUndefined();
      collect(out);
    }
    expect(seen.size).toBe(70);

    // 2. Starts verified (288,000 B), flips to unverified (32,000 B) during refreshLiveTranscripts:
    // both Documents return whole in 1 part at the captured 288,000 B bound with no MCP clipping.
    verified = true;
    flipTo = false;
    const secondRes = await client.callTool({
      name: "read_passages",
      arguments: { folderId: "coast", part: 1 },
    });
    expect((secondRes as { isError?: boolean }).isError ?? false).toBe(false);
    const second = structured<PartOut>(secondRes);
    expect(oversizedCalls).toEqual([]);
    expect(second.left).toBeUndefined();
    expect(second.parts).toBe(1);
    expect(resultFits(second, CODEX_STARTED_PART_BOUND)).toBe(true);
    const secondSeen = new Set<string>();
    for (const doc of second.documents) {
      for (const p of doc.passages ?? []) {
        const m = /MARKER-doc-\d+-\d+/.exec(p.text);
        if (m?.[0]) secondSeen.add(m[0]);
      }
    }
    expect(secondSeen.size).toBe(70);

    await client.close();
    await server.close();
  });

  // protects=OpenCode's started part bound and per-run tool_output setting derive from one constant with byte headroom and line cap, and only activate on a verified initialize version >= 2.4.2 (#4043); fails_when=a part could exceed OPENCODE_TOOL_OUTPUT bytes or lines, or an older/unreported/outside OpenCode takes more than 48,000 bytes
  it("derives OpenCode's started part bound from OPENCODE_TOOL_OUTPUT and gates it on a verified version", () => {
    const fallback = partBoundFor("opencode");
    expect(fallback.bytes).toBe(48_000);
    expect(OPENCODE_TOOL_OUTPUT).toEqual({ max_bytes: 307_200, max_lines: 20_000 });
    expect(MIN_OPENCODE_TOOL_OUTPUT_VERSION).toBe("2.4.2");

    const started = partBoundFor("opencode", true, MIN_OPENCODE_TOOL_OUTPUT_VERSION);
    expect(started.bytes).toBe(OPENCODE_TOOL_OUTPUT.max_bytes - OPENCODE_PART_HEADROOM_BYTES);
    expect(started.bytes).toBe(288_000);
    expect(started.bytes + OPENCODE_PART_HEADROOM_BYTES).toBeLessThanOrEqual(
      OPENCODE_TOOL_OUTPUT.max_bytes,
    );
    expect(started.bytes).toBeLessThan(OPENCODE_TOOL_OUTPUT.max_bytes);
    expect(started.maxLines).toBe(OPENCODE_TOOL_OUTPUT.max_lines);
    expect(started.maxLines).toBeLessThanOrEqual(OPENCODE_TOOL_OUTPUT.max_lines);

    // Every canonical verified version >= 2.4.2 takes the derived bound; outside runs never do.
    for (const version of ["2.4.2", "2.4.3", "2.5.0", "2.10.0", "3.0.0", "10.0.0"]) {
      expect(opencodeHonoursToolOutput(version)).toBe(true);
      expect(partBoundFor("opencode", true, version)).toEqual(started);
      expect(partBoundFor("opencode", false, version)).toEqual(fallback);
    }

    // Any older, pre-release, leading-zero, whitespace-padded, extra-text, malformed, empty, or absent version stays on 48,000.
    for (const version of [
      undefined,
      null,
      "",
      " ",
      "unknown",
      "0.0.0",
      "1.14.23",
      "2.1.4",
      "2.4.1",
      "02.4.2",
      "2.04.2",
      "2.4.02",
      "00.4.2",
      "2.4.00",
      " 2.4.2",
      "2.4.2 ",
      " 2.4.2 ",
      "2.4.2\n",
      "2.4.2-rc.1",
      "2.4.2+build.1",
      "2.4.2.0",
      "2.4",
      "v2.4.2",
      "+2.4.2",
      "99999999999999999999.0.0",
    ]) {
      expect(opencodeHonoursToolOutput(version), String(version)).toBe(false);
      expect(partBoundFor("opencode", true, version), String(version)).toEqual(fallback);
    }

    // A result at the exact derived byte cap fits both bytes and lines, and stays strictly below max_bytes.
    const frame = JSON.stringify({ text: "" }).length;
    const atLimit = { text: "a".repeat(started.bytes - frame) };
    const overLimit = { text: "a".repeat(started.bytes - frame + 1) };
    const measured = resultSize(atLimit, started);
    expect(measured.bytes).toBe(started.bytes);
    expect(measured.bytes).toBeLessThan(OPENCODE_TOOL_OUTPUT.max_bytes);
    expect(measured.lines).toBe(1);
    expect(measured.lines).toBeLessThanOrEqual(OPENCODE_TOOL_OUTPUT.max_lines);
    expect(resultFits(atLimit, started)).toBe(true);
    expect(resultFits(overLimit, started)).toBe(false);
    expect(countLines("")).toBe(0);
    expect(countLines("one")).toBe(1);
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb\nc")).toBe(3);
    expect(resultFits({ text: "ok" }, { tokens: 100, bytes: 100, maxLines: 0 })).toBe(false);
  });

  // protects=any oversized Tool result logs only tool name and sizes via agents.resultOverBound and is bounded before MCP sends it, preserving committed write identity/status; fails_when=oversized callback isn't called, leaks payload text, or MCP sends an oversized result raw
  it("logs only tool name and sizes and enforces the bound before sending an MCP result", async () => {
    const secret = "SECRET_CANARY_PAYLOAD_999";
    const huge = `${secret} ${"x".repeat(RESULT_BYTES + 2_000)}`;
    const narrow = { tokens: 120, bytes: 480 };
    const logged: { tool: string; size: Measured; error?: unknown }[] = [];
    const access = {
      resultBound: narrow,
      readRequest: async () => ({ mindId: null, title: "", request: huge }),
      listMinds: async () => ({
        folders: [{ id: "f", name: "x".repeat(520), documents: 0, documentList: [], minds: [] }],
      }),
      proposeChanges: async () => ({
        mindId: "mind-committed-1",
        status: "applied" as const,
        waiting: 0,
        waitingInNote: 0,
        version: "v1",
        lastParagraph: "¶1",
        citations: [],
        found: 1,
        uncited: [],
        refused: [],
        next: null,
        left: `${secret} ${"y".repeat(2_000)}`,
      }),
      checkMindYourself: async () => ({
        mindId: "22222222-2222-2222-2222-222222222222",
        title: "Note",
        task: "task-unfit-rules",
        how: `${secret} ${"r".repeat(600)}`,
        sentences: [],
        more: "Part 1 of 2 of the rules.",
      }),
    } as unknown as AgentAccess;
    const { server } = createAgentServer(access, "0.0.0", false, (tool, size, error) => {
      logged.push({ tool, size, ...(error !== undefined && { error }) });
    });
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    await server.connect(new StdioServerTransport(toServer, toClient));
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(pairTransport(toServer, toClient));
    await client.listTools();
    const reqRes = await client.callTool({ name: "read_request", arguments: {} });
    const listRes = await client.callTool({ name: "list_minds", arguments: {} });
    const writeRes = await client.callTool({
      name: "propose_changes",
      arguments: {
        mindId: "mind-committed-1",
        version: "v0",
        changes: [{ paragraph: "¶1", text: "Updated." }],
      },
    });
    expect((reqRes as { isError?: boolean }).isError ?? false).toBe(false);
    expect((listRes as { isError?: boolean }).isError ?? false).toBe(false);
    expect((writeRes as { isError?: boolean }).isError ?? false).toBe(false);
    const reqOut = structured<{ request: string; left?: string }>(reqRes);
    const listOut = structured<{ folders: unknown[]; left?: string }>(listRes);
    const writeOut = structured<{ mindId: string; status: string; left?: string }>(writeRes);
    expect(resultFits(reqOut, narrow)).toBe(true);
    expect(reqOut.left).toContain("Shortened");
    expect(reqOut.left).toContain("IncarnaMind");
    expect(resultFits(listOut, narrow)).toBe(true);
    expect(listOut.left).toContain("Shortened");
    expect(listOut.left).toContain("read_mind");
    expect(resultFits(writeOut, narrow)).toBe(true);
    expect(writeOut.mindId).toBe("mind-committed-1");
    expect(writeOut.status).toBe("applied");
    expect(writeOut.left).toContain("Shortened");
    const unfitRes = await client.callTool({
      name: "check_mind_yourself",
      arguments: { mindId: "22222222-2222-2222-2222-222222222222" },
    });
    expect((unfitRes as { isError?: boolean }).isError).toBe(true);
    expect(logged).toHaveLength(4);
    expect(logged[0]?.tool).toBe("read_request");
    expect(logged[0]?.size.bytes).toBeGreaterThan(RESULT_BYTES);
    expect(logged[1]?.tool).toBe("list_minds");
    expect(logged[1]?.size.bytes).toBeGreaterThan(narrow.bytes);
    expect(logged[1]?.size.bytes).toBeLessThan(RESULT_BYTES);
    expect(logged[2]?.tool).toBe("propose_changes");
    expect(logged[2]?.size.bytes).toBeGreaterThan(narrow.bytes);
    expect(logged[3]?.tool).toBe("check_mind_yourself");
    expect(logged[3]?.size.bytes).toBeGreaterThan(narrow.bytes);
    expect(logged[3]?.error).toBeInstanceOf(Error);
    expect(logged[3]?.error instanceof Error ? logged[3].error.message : "").toContain(
      "480 bytes whole",
    );
    expect(JSON.stringify(logged)).not.toContain(secret);
    await client.close();
  });

  for (const language of ["en", "zh-CN"] as const) {
    it(`keeps every reading, writing, listing, canvas, check, analysis, deck and request Tool within the bound (${language})`, {
      timeout: 600_000,
    }, async () => {
      const tempRoot = await createTempDataFolder();
      const canvasFiles = createCanvasFiles(join(tempRoot, "Canvases"));
      const bigReport =
        language === "en"
          ? `${"Row summary: northern depot shipped 4,812 cartons across all lanes. ".repeat(300)}`
          : `${"行汇总：北区仓库各线路共发出四千八百一十二箱货物。".repeat(400)}`;
      const bigRows = Array.from({ length: 20 }, (_, i) => [
        `Depot-${i + 1}`,
        4812 + i,
        3960 + i,
        language === "en" ? "Third quarter cold-store shipment" : "第三季度冷库发运记录",
        language === "en" ? "Northern and southern route summary" : "南北线路汇总说明",
        language === "en" ? "Approved capital budget schedule" : "已批准资本预算明细",
      ]);
      const analysisRuntime = createFakeAnalysisRuntime({
        answer: () => ({
          output: {
            printed: bigReport,
            results: [
              { kind: "figure", name: "cartons", label: "Cartons", unit: null, value: 4812 },
              ...Array.from({ length: 12 }, (_, t) => ({
                kind: "table" as const,
                name: `summary_${t + 1}`,
                label: `Summary ${t + 1}`,
                unit: null,
                table: {
                  columns: ["Depot", "Q3", "Prior", "Notes", "Routes", "Schedule"],
                  rows: bigRows,
                  rowCount: bigRows.length,
                  columnCount: 6,
                },
              })),
            ],
          },
        }),
      });
      const started = await startAgentsCore(replyingModel(), {
        canvasFiles,
        analysisRuntime,
        deckFiles: createNodeDeckFiles(),
      });
      const { core, log } = started;
      if (language !== "en") await core.updateSettings({ user: { language } });

      const sources = await createSourceFolder();
      const files: string[] = [];
      for (let n = 1; n <= 6; n++) {
        const chars = (n <= 3 ? 50_000 : 10_000) / (language === "en" ? 1 : 2.5);
        files.push(await writeSourceFile(sources, `Doc ${n}.md`, minutes(language, n, chars)));
      }
      const unbrokenPath = await writeSourceFile(
        sources,
        "Unbroken.md",
        minutes(language, 99, 60_000 / (language === "en" ? 1 : 2.5), false),
      );
      files.push(unbrokenPath);
      const csvPath = await writeSourceFile(
        sources,
        "Shipments.csv",
        "Depot,Cartons\nNorth,4812\nSouth,3960\n",
      );
      files.push(csvPath);
      const widePath = join(sources, "Wide200.xlsx");
      await writeFile(widePath, wideWorkbook(200, 200));
      files.push(widePath);
      const deck120Path = join(sources, `Deck120-${language}.pptx`);
      await writeFile(deck120Path, numberedDeck(120, language));
      files.push(deck120Path);
      const deckDense15Path = join(sources, `Dense15-${language}.pptx`);
      await writeFile(deckDense15Path, numberedDeck(15, language, 80));
      files.push(deckDense15Path);
      const deckManyShapesPath = join(sources, `Shapes60-${language}.pptx`);
      await writeFile(deckManyShapesPath, singleSlideWithManyShapes(60, 700));
      files.push(deckManyShapesPath);
      const deckOneMonsterPath = join(sources, `Monster1-${language}.pptx`);
      await writeFile(deckOneMonsterPath, singleSlideWithManyShapes(1, 45_000));
      files.push(deckOneMonsterPath);
      const deckOverflowPath = join(sources, `Overflow40-${language}.pptx`);
      await writeFile(deckOverflowPath, overflowDeck(40));
      files.push(deckOverflowPath);

      const added = await addAndProcess(core, files);
      const byName = (prefix: string) => {
        const found = added.find((doc) => doc.name.startsWith(prefix));
        if (!found) throw new Error(`Missing Document ${prefix}`);
        return found;
      };
      const mdIds = added.filter((doc) => doc.name.startsWith("Doc ")).map((doc) => doc.id);
      const unbroken = byName("Unbroken");
      const csv = byName("Shipments");
      const wideBook = byName("Wide200");
      const deck120 = byName(`Deck120-${language}`);
      const deckDense15 = byName(`Dense15-${language}`);
      const deckManyShapes = byName(`Shapes60-${language}`);
      const deckOneMonster = byName(`Monster1-${language}`);
      const deckOverflow = byName(`Overflow40-${language}`);

      const folder = await core.createLibraryGroup({ name: "Ops", description: "Operations." });
      for (const each of added) await core.assignDocumentGroup(each.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const call = async (name: string, args: Record<string, unknown>, label = name) => {
        const result = await agent.callTool({ name, arguments: args }, undefined, {
          timeout: 300_000,
        });
        expectWithinBound(result, `${language}:${label}`);
        return result;
      };
      const query = language === "en" ? "depot cartons quarter" : "仓库 货物 季度";

      // 1. search & read_passages (long doc, no-paragraph-break doc, around-read, 200-col workbook)
      const searched = structured<{ passages: { passageId: string; location: string | null }[] }>(
        await call("search", { query, cited: true }),
      );
      expect(searched.passages.length).toBeGreaterThan(0);
      for (const p of searched.passages) {
        if (p.location) expect(p.location.length).toBeLessThanOrEqual(200);
      }
      const unbrokenSearch = structured<{
        passages: { passageId: string; location: string | null }[];
        left?: string;
      }>(
        await call(
          "search",
          { query: language === "en" ? "item 99-0" : "第99-0项", cited: true },
          "search(unbroken)",
        ),
      );
      expect(unbrokenSearch.passages.length).toBeGreaterThan(0);
      for (const p of unbrokenSearch.passages) {
        if (p.location) expect(p.location.length).toBeLessThanOrEqual(200);
      }

      const notWhole =
        translate(language, "agents.read.left.other", { count: 2, total: 3 }).split(/[:：]/)[0] ??
        "";
      for (const [docId, tag] of [
        [mdIds[0] ?? "", "read_passages(50k)"],
        [unbroken.id, "read_passages(unbroken)"],
        [wideBook.id, "read_passages(wide200)"],
      ] as const) {
        let from: string | null | undefined;
        let parts = 0;
        do {
          const part = structured<{ next: string | null; state: string }>(
            await call(
              "read_passages",
              { documentId: docId, cited: true, ...(from && { from }) },
              tag,
            ),
          );
          expect(part.state.startsWith(notWhole), tag).toBe(part.next !== null);
          from = part.next;
          parts++;
        } while (from && parts < 60);
        expect(from, tag).toBeFalsy();
      }
      // Around-read on a long Document
      const firstDocPart = structured<{ passages: { passageId: string; text: string }[] }>(
        await call("read_passages", { documentId: mdIds[0] ?? "" }),
      );
      const firstPassageId = firstDocPart.passages[0]?.passageId ?? "";
      const firstPassageText = firstDocPart.passages[0]?.text ?? "";
      await call(
        "read_passages",
        { passageId: firstPassageId, before: 3, after: 3, cited: true },
        "read_passages(around)",
      );

      // 2. cite (200 quotes at once) & show_citation (on Unbroken.md)
      const quoteSample =
        firstPassageText
          .split("\n")
          .find((line) => line.length > 20 && !line.startsWith("#"))
          ?.slice(0, 60) ?? "";
      expect(quoteSample.length).toBeGreaterThan(10);
      const citedMany = structured<{ citations: { cite: string | null }[]; left?: string }>(
        await call(
          "cite",
          {
            citations: Array.from({ length: 200 }, (_, i) => ({
              passageId: firstPassageId,
              quote: i % 2 === 0 ? quoteSample : `${quoteSample} missing-${i}`,
            })),
          },
          "cite(200)",
        ),
      );
      expect(citedMany.citations.length).toBeGreaterThan(0);
      const mintedToken = citedMany.citations.find((each) => each.cite)?.cite ?? "";
      expect(mintedToken).toMatch(/^\[cite:/);

      const unbrokenFirst = structured<{ passages: { passageId: string; text: string }[] }>(
        await call("read_passages", { documentId: unbroken.id, cited: true }),
      );
      const unbrokenCite = tokensIn(unbrokenFirst.passages[0]?.text ?? "")[0] ?? mintedToken;
      const shown = structured<{ shown: true; location: string | null }>(
        await call("show_citation", { cite: unbrokenCite }),
      );
      expect(shown.shown).toBe(true);
      if (shown.location) expect(shown.location.length).toBeLessThanOrEqual(200);

      // 3. check_citations (chat draft 300 cites, wrong citation fixability, unknown written id)
      const tokens = await citeTokens(agent, mdIds, 300);
      expect(tokens.length).toBe(300);
      const draft = noteText(language, tokens);
      let checked = 0;
      let from = 0;
      for (;;) {
        const page = structured<{ citations: unknown[]; left?: string }>(
          await call("check_citations", { text: draft, from }, "check_citations(draft)"),
        );
        checked += page.citations.length;
        if (!page.left) break;
        from = parseFrom(page.left);
      }
      expect(checked).toBe(300);

      const unknownWritten = refusalText(
        await agent.callTool({
          name: "check_citations",
          arguments: { written: "no-such-write", from: 0 },
        }),
      );
      expect(unknownWritten).not.toContain("20");
      expect(unknownWritten.length).toBeGreaterThan(10);

      // Wrong citation still gives enough quote + passage excerpt to fix it
      const wrongInline = `[cite:${firstPassageId}: wrong quote that is not in the passage]`;
      const wrongMade = structured<Told & { mindId: string }>(
        await call("create_mind", {
          title: "Wrong cite",
          markdown: `${language === "en" ? "Claim" : "陈述"} ${wrongInline}.`,
          folderId: folder.id,
        }),
      );
      expect(wrongMade.found).toBe(0);
      expect(wrongMade.citations).toHaveLength(1);
      expect(wrongMade.citations[0]?.check).toBe("not-found");
      expect((wrongMade.citations[0]?.text ?? "").length).toBeGreaterThan(30);

      // 4. create_mind, propose_changes (0/1-in-3/all bad + waiting + size refusals), save_as_word
      for (const badEvery of [0, 3, 1]) {
        const markdown = noteText(language, tokens, badEvery);
        const made = structured<Told & { mindId: string }>(
          await call(
            "create_mind",
            { title: `Summary ${badEvery}`, markdown, folderId: folder.id },
            `create_mind(bad=${badEvery})`,
          ),
        );
        const bad = badEvery === 0 ? 0 : Math.ceil(300 / badEvery);
        expect(made.found).toBe(300 - bad);
        for (const each of made.citations) {
          expect(each.check).not.toBe("found");
          expect(each.cite).toMatch(/^(\[cite:|\[:)/);
        }
        if (bad > made.citations.length) {
          expect(made.left).toContain("read_mind");
          expect(made.left).toContain(made.mindId);
        }

        const mind = await core.createMind({ title: `Changed ${badEvery}`, folderId: folder.id });
        const { version } = structured<{ version: string }>(
          await call("read_mind", { mindId: mind.id, named: true }),
        );
        const half = Math.floor(markdown.length / 2);
        const proposed = await call(
          "propose_changes",
          {
            mindId: mind.id,
            version,
            changes: [
              { paragraph: "¶0+", text: markdown.slice(0, half) },
              { paragraph: "¶+", text: markdown.slice(half) },
            ],
          },
          `propose_changes(bad=${badEvery})`,
        );
        const told = structured<
          Told & { markdown?: string; nextOffset?: unknown; version: string }
        >(proposed);
        expect(told.markdown).toBeUndefined();
        expect(told.nextOffset).toBeUndefined();
        expect(told.version).toBeTruthy();
        expect(told.found).toBeGreaterThanOrEqual(Math.max(0, 300 - bad - 1));
        if (bad > told.citations.length) {
          expect(told.left).toContain("read_mind");
          expect(told.left).toContain(mind.id);
        }

        if (badEvery !== 3) {
          const saved = structured<Told & { fileId: string; mindId: string | null }>(
            await call(
              "save_as_word",
              { title: `Word ${badEvery}`, markdown, folderId: folder.id },
              `save_as_word(bad=${badEvery})`,
            ),
          );
          expect(saved.found).toBe(300 - bad);
          if (bad > saved.citations.length) {
            expect(saved.left).toContain("check_citations");
          }
        }
      }

      // Size refusals tell the AI what to do next
      const refCreate = refusalText(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Too big", markdown: "a".repeat(100_001), folderId: folder.id },
        }),
      );
      expect(refCreate).toContain("propose_changes");
      expect(refCreate).toContain("¶+");

      const refMind = await core.createMind({ title: "Refusal target", folderId: folder.id });
      const refVer = structured<{ version: string }>(
        await call("read_mind", { mindId: refMind.id, named: true }),
      ).version;
      const refTooLong = refusalText(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: refMind.id,
            version: refVer,
            changes: [{ paragraph: "¶0+", text: "a".repeat(100_001) }],
          },
        }),
      );
      expect(refTooLong).toContain("100000");
      expect(refTooLong).toContain("version");
      const refTooLongSplit = refusalText(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: refMind.id,
            version: refVer,
            changes: [
              { paragraph: "¶0+", text: "a".repeat(60_000) },
              { paragraph: "¶+", text: "b".repeat(40_001) },
            ],
          },
        }),
      );
      expect(refTooLongSplit).toContain("version");

      // 5. read_mind (60,000-char Note plain & named; also record ZH page count & elapsed ms)
      const sentence =
        language === "en"
          ? "The depot figures moved as recorded in the minutes of the weekly meeting. "
          : "仓库数据按照每周会议纪要所记录的情况发生了变化，这一点需要进一步核实。";
      const paragraph = sentence.repeat(4).trim();
      const longText = Array.from(
        { length: Math.ceil(60_000 / (paragraph.length + 2)) },
        () => paragraph,
      ).join("\n\n");
      const { mindId: longMindId } = structured<{ mindId: string }>(
        await call("create_mind", { title: "Long", markdown: longText, folderId: folder.id }),
      );
      for (const named of [false, true]) {
        let offset: number | null = 0;
        let read = "";
        let pages = 0;
        const startedAt = Date.now();
        while (offset !== null) {
          const part: {
            markdown: string;
            nextOffset: number | null;
            nextFrom?: string;
            left?: string;
          } = structured(
            await call(
              "read_mind",
              { mindId: longMindId, offset, ...(named && { named: true }) },
              named ? "read_mind(60k,named)" : "read_mind(60k)",
            ),
          );
          if (part.nextOffset !== null) {
            expect(part.left).toContain(
              named && part.nextFrom ? part.nextFrom : String(part.nextOffset),
            );
          }
          read += part.markdown;
          offset = part.nextOffset;
          pages++;
        }
        if (MEASURE) {
          console.log(
            `[read_mind 60k ${language} named=${named}] pages=${pages} ms=${Date.now() - startedAt} chars=${read.length}`,
          );
        }
        expect(read.replace(/¶\d+/g, "").replace(/\s+/g, "")).toContain(
          longText.trim().replace(/\s+/g, "").slice(0, 2000),
        );
      }

      // 6. check_mind_yourself & report_check (200-sentence Note, report each page before drawing next)
      const twoHundred = Array.from({ length: 200 }, (_, i) =>
        language === "en"
          ? `Claim ${i + 1}: northern depot shipped ${4_800 + i} cartons in quarter three.`
          : `第${i + 1}条陈述：北区仓库第三季度发出了${4_800 + i}箱货物。`,
      ).join("\n\n");
      const { mindId: checkId } = structured<{ mindId: string }>(
        await call("create_mind", {
          title: "To Check 200",
          markdown: twoHundred,
          folderId: folder.id,
        }),
      );
      await removeCreatedTitle(core, checkId, "To Check 200");
      const seenTexts = new Set<string>();
      let unconfirmedCount = 0;
      for (;;) {
        const page = structured<{
          task: string;
          sentences: { n: number; text: string }[];
          more?: string;
        }>(await call("check_mind_yourself", { mindId: checkId }, "check_mind_yourself(200)"));
        if (page.sentences.length === 0) break;
        for (const s of page.sentences) seenTexts.add(s.text);
        const testUnconfirmed = unconfirmedCount === 0;
        const reported = structured<{
          marked: number;
          unconfirmed: number[];
          unreported: number[];
        }>(
          await call(
            "report_check",
            {
              mindId: checkId,
              task: page.task,
              results: page.sentences.map((s) => ({
                n: s.n,
                verdict: testUnconfirmed && s.n === 1 ? "supported" : "not found",
                cites: [],
              })),
            },
            "report_check(200)",
          ),
        );
        unconfirmedCount += reported.unconfirmed.length;
        if (!page.more) break;
      }
      expect(seenTexts.size).toBe(200);
      expect(unconfirmedCount).toBeGreaterThan(0);

      // 7. run_analysis (50k-char report paged by runId + offset, plus reach re-check)
      const firstRun = structured<{
        id: string | null;
        report: string;
        nextOffset?: number | null;
        left?: string;
      }>(
        await call(
          "run_analysis",
          {
            title: "Big print",
            inputs: [{ name: "shipments", documentId: csv.id }],
            code: 'result("cartons", 4812)',
          },
          "run_analysis(50k)",
        ),
      );
      expect(firstRun.id).toBeTruthy();
      expect(firstRun.nextOffset).toBeTruthy();
      expect(firstRun.left).toBeTruthy();
      let fullReport = firstRun.report;
      let nextRunOffset = firstRun.nextOffset ?? null;
      let runLeft = firstRun.left;
      while (nextRunOffset !== null && runLeft) {
        const { runId, offset } = parseRunAndOffset(runLeft);
        const page = structured<{
          report: string;
          nextOffset?: number | null;
          left?: string;
        }>(await call("run_analysis", { runId, offset }, "run_analysis(page)"));
        fullReport += page.report;
        nextRunOffset = page.nextOffset ?? null;
        runLeft = page.left;
      }
      expect(fullReport).toContain("Summary 12");
      expect(fullReport.length).toBeGreaterThan(25_000);

      // 8. publish_canvas, update_canvas, read_canvas (minted tokens + 1,200 unknown + 60 refused)
      const mintedForCanvas = Array.from({ length: 300 }, () => mintedToken);
      const canvasHtml = `<!doctype html><title>Page</title><body>${mintedForCanvas
        .map((token, i) => `<p>${language === "en" ? "Point" : "要点"} ${i} ${token}</p>`)
        .join("")}${`<p>${sentence}</p>`.repeat(800)}</body>`;
      const published = structured<{
        canvasId: string;
        version: number;
        found: number;
        citations: unknown[];
      }>(
        await call(
          "publish_canvas",
          { title: "Page", html: canvasHtml, folderId: folder.id },
          "publish_canvas(300)",
        ),
      );
      expect(published.found).toBe(1);
      expect(published.citations).toEqual([]);

      let canvasAt: number | null = 0;
      let canvasParts = 0;
      while (canvasAt !== null && canvasParts < 40) {
        const part: { nextOffset: number | null; left?: string } = structured(
          await call(
            "read_canvas",
            { canvasId: published.canvasId, offset: canvasAt },
            "read_canvas(long)",
          ),
        );
        if (part.nextOffset !== null) expect(part.left).toContain(String(part.nextOffset));
        canvasAt = part.nextOffset;
        canvasParts++;
      }
      expect(canvasAt).toBeNull();

      const badCanvasHtml = `<!doctype html><title>Bad</title><body>${Array.from(
        { length: 1_200 },
        (_, i) => `<p>Bad [cite:zz${String(i).padStart(6, "0")}]</p>`,
      ).join("")}${Array.from(
        { length: 60 },
        (_, i) => `<img src="https://example.invalid/pic-${i}.png">`,
      ).join("")}</body>`;
      const updatedCanvas = structured<{
        canvasId: string;
        found: number;
        citations: { cite: string; found: boolean }[];
        refused: { item: string; reason: string }[];
        left?: string;
      }>(
        await call(
          "update_canvas",
          { canvasId: published.canvasId, version: published.version, html: badCanvasHtml },
          "update_canvas(1200bad+60ref)",
        ),
      );
      expect(updatedCanvas.found).toBe(0);
      expect(updatedCanvas.left).toBeTruthy();
      const canvasRest = await restOf(
        agent,
        {
          citations: updatedCanvas.citations.map((c) => ({
            cite: c.cite,
            check: "unknown",
            quote: null,
          })),
          found: updatedCanvas.found,
          left: updatedCanvas.left,
        },
        `${language}:check_citations(canvas)`,
      );
      expect(canvasRest).toHaveLength(1_200);

      // 9. hand_over_file (normal deck + >1,000 typed-in numbers workbook)
      const handOverDir = await createTempDataFolder();
      const smallDeckPath = join(handOverDir, "Small.pptx");
      await writeFile(smallDeckPath, numberedDeck(3, language, 2));
      await call(
        "hand_over_file",
        { path: smallDeckPath, folderId: folder.id },
        "hand_over_file(deck)",
      );

      const bigBookPath = join(handOverDir, "Over1000.xlsx");
      await writeFile(bigBookPath, wideWorkbook(25, 50)); // 1,250 typed-in numbers
      const bigBookHand = structured<{
        status: string;
        mindId: string | null;
        formulas: unknown;
        why: string | null;
      }>(
        await call(
          "hand_over_file",
          { path: bigBookPath, folderId: folder.id },
          "hand_over_file(>1000nums)",
        ),
      );
      expect(bigBookHand.status).toBe("not-checked");
      expect(bigBookHand.mindId).toMatch(/^file:/);
      expect(bigBookHand.why).toBeTruthy();

      const brokenPdfPath = join(handOverDir, "Broken.pdf");
      await writeFile(brokenPdfPath, Buffer.alloc(0));
      const brokenHand = structured<{
        status: string;
        mindId: string | null;
        formulas: unknown;
        why: string | null;
      }>(
        await call(
          "hand_over_file",
          { path: brokenPdfPath, folderId: folder.id },
          "hand_over_file(broken-pdf)",
        ),
      );
      expect(brokenHand.status).toBe("not-checked");
      expect(brokenHand.mindId).toBeNull();
      expect(brokenHand.formulas).toBeNull();
      expect(brokenHand.why).toBeTruthy();

      // 10. read_deck (120 slides, dense 15 slides, 60-shape single slide, monster 1-shape slide) & propose_deck_changes
      let remainingSlides: number[] | undefined;
      let totalSlidesRead = 0;
      let deckPages = 0;
      do {
        const deckRes = structured<{
          slides: { slide: number }[];
          truncated?: boolean;
          nextSlides?: number[];
          left?: string;
        }>(
          await call(
            "read_deck",
            { documentId: deck120.id, ...(remainingSlides && { slides: remainingSlides }) },
            "read_deck(120)",
          ),
        );
        totalSlidesRead += deckRes.slides.length;
        if (deckRes.truncated) {
          expect(deckRes.left).toBeTruthy();
          expect(deckRes.nextSlides?.length).toBeGreaterThan(0);
        }
        remainingSlides = deckRes.nextSlides;
        deckPages++;
      } while (remainingSlides && remainingSlides.length > 0 && deckPages < 30);
      expect(totalSlidesRead).toBe(120);

      const denseRes = structured<{ truncated?: boolean; nextSlides?: number[]; left?: string }>(
        await call("read_deck", { documentId: deckDense15.id }, "read_deck(dense15)"),
      );
      expect(denseRes.truncated).toBe(true);
      expect(denseRes.left).toBeTruthy();

      let fromShape = 0;
      let shapesSeen = 0;
      for (let page = 0; page < 15; page++) {
        const shapesRes = structured<{
          slides: { shapes: unknown[] }[];
          nextShape?: number;
          left?: string;
        }>(
          await call(
            "read_deck",
            { documentId: deckManyShapes.id, slides: [1], ...(fromShape > 0 && { fromShape }) },
            "read_deck(60shapes)",
          ),
        );
        shapesSeen += shapesRes.slides[0]?.shapes.length ?? 0;
        if (!shapesRes.nextShape) break;
        expect(shapesRes.left).toBeTruthy();
        fromShape = shapesRes.nextShape;
      }
      expect(shapesSeen).toBe(60);

      const monsterRes = structured<{ truncated?: boolean; left?: string }>(
        await call("read_deck", { documentId: deckOneMonster.id }, "read_deck(monster1)"),
      );
      expect(monsterRes.truncated).toBe(true);
      expect(monsterRes.left).toBeTruthy();

      const ovRead = structured<{
        version: string;
        slides: { shapes: { shapeId: string }[] }[];
      }>(await call("read_deck", { documentId: deckOverflow.id }));
      const ovShapes = ovRead.slides[0]?.shapes ?? [];
      const ovProposed = structured<{
        status: string;
        overflow: unknown[];
        unfoundCitations?: string[];
        left?: string;
      }>(
        await call(
          "propose_deck_changes",
          {
            documentId: deckOverflow.id,
            version: ovRead.version,
            changes: ovShapes.map((shape, i) => ({
              kind: "text",
              slide: 1,
              shape: shape.shapeId,
              paragraphs: [
                `${"Long overflowing paragraph that will not fit inside a tiny box. ".repeat(6)} ${Array.from({ length: 60 }, (__, j) => `[cite:b${String(i * 60 + j).padStart(7, "0")}]`).join(" ")}`,
              ],
            })),
          },
          "propose_deck_changes(40ov+2400bad)",
        ),
      );
      expect(ovProposed.status).toBe("waiting");
      expect(ovProposed.left).toBeTruthy();

      // 11. read_request (20,000-char selection: whole in EN, paged to last char in ZH)
      const hugeSelection = `${sentence.repeat(Math.ceil(19_980 / sentence.length)).slice(0, 19_980)}END_MARK`;
      await core.askAgent({
        pairingId: pairing.id,
        mindId: longMindId,
        ask: { kind: "selection", action: "explain", text: hugeSelection },
      });
      const reqNote = structured<{
        request: string;
        requestId?: string;
        nextFrom?: number;
        left?: string;
      }>(await call("read_request", { note: "Long" }, "read_request(note20k)"));
      expect(reqNote.request).toContain(longMindId);
      if (language === "zh-CN") {
        expect(reqNote.requestId).toBeTruthy();
        expect(reqNote.nextFrom).toBeGreaterThan(0);
        expect(reqNote.left).toContain("read_request");
        let combined = reqNote.request;
        let nextFrom = reqNote.nextFrom;
        while (nextFrom !== undefined && reqNote.requestId) {
          const nextPage = structured<{
            request: string;
            nextFrom?: number;
          }>(
            await call(
              "read_request",
              { requestId: reqNote.requestId, from: nextFrom },
              "read_request(note20k:next)",
            ),
          );
          combined += nextPage.request;
          nextFrom = nextPage.nextFrom;
        }
        expect(combined).toContain("END_MARK");
      } else {
        expect(reqNote.request).toContain(hugeSelection);
      }

      await core.askAgent({
        pairingId: pairing.id,
        mindId: null,
        ask: {
          kind: "selection",
          action: "ask",
          text: hugeSelection,
          documentId: mdIds[0],
        },
      });
      const reqDoc = structured<{
        request: string;
        requestId?: string;
        nextFrom?: number;
        left?: string;
      }>(await call("read_request", {}, "read_request(doc20k)"));
      if (language === "zh-CN") {
        expect(reqDoc.request).toContain(mdIds[0] ?? "");
        expect(reqDoc.requestId).toBeTruthy();
        expect(reqDoc.nextFrom).toBeGreaterThan(0);
        expect(reqDoc.left).toContain("read_request");
      } else {
        expect(reqDoc.request).toContain(hugeSelection);
      }

      // 12. list_minds (300 Notes + Documents -> newest first, paged with after)
      const title =
        language === "en"
          ? "Weekly operations review for the northern depot and the southern yard"
          : "北区仓库与南区堆场的每周运营复盘会议纪要";
      for (let n = 0; n < 300; n++) {
        await core.createMind({ title: `${title} ${n}`, folderId: folder.id });
      }
      const seen = new Set<string>();
      let after: string | undefined;
      for (;;) {
        const list = structured<{ folders: { minds: { id: string }[] }[]; left?: string }>(
          await call("list_minds", after ? { after } : {}, "list_minds(300)"),
        );
        for (const each of list.folders.flatMap((eachFolder) => eachFolder.minds)) {
          seen.add(each.id);
        }
        if (!list.left) break;
        after = parseAfter(list.left);
      }
      expect(seen.size).toBeGreaterThanOrEqual(300);

      // Zero runtime oversize warnings logged anywhere during the full 24-Tool run
      expect(log.lines.filter((line) => line.includes("agents.resultOverBound"))).toEqual([]);
      await agent.close();
    });
  }

  // protects=check_mind and a 480-slide read_deck stay within the bound and tell what didn't fit; fails_when=a 60-claim check_mind or 480-slide deck crosses 32 kB / 8k tokens or omits left
  it("bounds check_mind (60 claims) and read_deck (480 slides)", {
    timeout: 300_000,
  }, async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Depot.md", minutes("en", 1, 8_000));
    const deck480Path = join(sources, "Deck480.pptx");
    await writeFile(deck480Path, numberedDeck(480, "en", 3));

    const deckStarted = await startAgentsCore(replyingModel("ok"), {
      deckFiles: createNodeDeckFiles(),
    });
    const deckDocs = await addAndProcess(deckStarted.core, [docPath, deck480Path]);
    const deckFolder = await deckStarted.core.createLibraryGroup({
      name: "Ops",
      description: "Ops",
    });
    for (const d of deckDocs) await deckStarted.core.assignDocumentGroup(d.id, deckFolder.id);
    await deckStarted.core.setAgentsEnabled(true);
    const { launch: deckLaunch } = await deckStarted.core.connectAgent({
      name: "Claude Code",
      folderIds: [deckFolder.id],
      propose: true,
    });
    const deckAgent = await connectLegacyAgent(deckLaunch);
    // read_deck on 480 slides: bounded with nextSlides & left naming 480
    const deck480 = deckDocs.find((d) => d.name.startsWith("Deck480"));
    if (!deck480) throw new Error("Deck480 missing");
    const d480 = await deckAgent.callTool({
      name: "read_deck",
      arguments: { documentId: deck480.id },
    });
    expectWithinBound(d480, "en:read_deck(480)");
    const d480Out = structured<{ truncated?: boolean; nextSlides?: number[]; left?: string }>(d480);
    expect(d480Out.truncated).toBe(true);
    expect(d480Out.nextSlides?.length).toBeGreaterThan(400);
    expect(d480Out.left).toContain("480");
    expect(deckStarted.log.lines.filter((line) => line.includes("agents.resultOverBound"))).toEqual(
      [],
    );
    await deckAgent.close();

    // check_mind: 60 contradicted claims with long explanations
    const checkDocPath = await writeSourceFile(
      sources,
      "Batches.md",
      Array.from(
        { length: 60 },
        (_, i) => `Depot batch ${i + 1} shipped 4,812 cartons in the third quarter, below plan.`,
      ).join("\n\n"),
    );
    const claims = Array.from(
      { length: 60 },
      (_, i) => `Depot batch ${i + 1} shipped 4,812 cartons in the third quarter.`,
    );
    const plans = Object.fromEntries(
      claims.map((sentence, i) => [
        sentence,
        {
          verdict: "contradicted" as const,
          quote: `Depot batch ${i + 1} shipped 4,812 cartons in the third quarter, below plan.`,
          says: `The minutes explicitly note that batch ${i + 1} was below plan: ${"4,812 cartons were shipped below target rather than on plan. ".repeat(12)}`,
        },
      ]),
    );
    const checkStarted = await startAgentsCore(checkingModel(plans));
    const [checkDoc] = await addAndProcess(checkStarted.core, [checkDocPath]);
    const checkFolder = await checkStarted.core.createLibraryGroup({
      name: "Ops",
      description: "Ops",
    });
    if (checkDoc) await checkStarted.core.assignDocumentGroup(checkDoc.id, checkFolder.id);
    await checkStarted.core.setAgentsEnabled(true);
    const { launch: checkLaunch } = await checkStarted.core.connectAgent({
      name: "Claude Code",
      folderIds: [checkFolder.id],
      propose: true,
    });
    const checkAgent = await connectLegacyAgent(checkLaunch);
    const made = structured<{ mindId: string }>(
      await checkAgent.callTool({
        name: "create_mind",
        arguments: { title: "60 Claims", markdown: claims.join("\n\n"), folderId: checkFolder.id },
      }),
    );
    let checkRes: unknown;
    let checkOut: { status: string; needLook: number; claims: unknown[]; left?: string } | null =
      null;
    for (let tries = 0; tries < 40; tries++) {
      checkRes = await checkAgent.callTool({
        name: "check_mind",
        arguments: { mindId: made.mindId },
      });
      expectWithinBound(checkRes, "en:check_mind(60claims)");
      checkOut = structured(checkRes);
      if (checkOut && checkOut.status === "checked") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(checkOut?.status).toBe("checked");
    expect(checkOut?.needLook, JSON.stringify(checkOut)).toBe(60);
    expect(checkOut?.left).toBeTruthy();
    expect(
      checkStarted.log.lines.filter((line) => line.includes("agents.resultOverBound")),
    ).toEqual([]);
    await checkAgent.close();
  });

  // protects=propose_changes returns lastParagraph, names each uncited sentence's paragraph, hints the last paragraph on unknown/invalid paragraph refusals, and stays under the bound at 300 Citations and a 60,000-char Note (#3941); fails_when=a follow-up edit or append needs read_mind, a refusal omits the last name, or cues push a worst-case result past 32 kB / 8k tokens
  it("gives lastParagraph, paragraph-named uncited, refusal hints, and fits 300 Citations on a 60k Note", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(sources, "Minutes.md", minutes(language, 1, 4_000));
      const { core, log } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });
      const [doc] = await addAndProcess(core, [docPath]);
      const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const minted = structured<{ passages: { passageId: string; text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: doc?.id, cited: true },
        }),
      );
      const token =
        minted.passages
          .map((p) => p.text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\]/)?.[0])
          .find(Boolean) ?? "";
      expect(token).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);

      const mind = await core.createMind({ title: "Draft", folderId: folder.id });
      const initial = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      const uncitedSentence =
        language === "en"
          ? "Harbour walls hold up well in autumn storms."
          : "港口防波堤在秋季风暴中表现稳固。";
      const firstWrite = structured<{
        version: string;
        lastParagraph: string | null;
        uncited: string[];
        found: number;
      }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: initial.version,
            changes: [
              {
                paragraph: "¶0+",
                text: [
                  language === "en" ? "# Operations summary" : "# 运营总结",
                  `${SENTENCES[language][0]} ${token}`,
                  uncitedSentence,
                ].join("\n\n"),
              },
            ],
          },
        }),
      );
      expect(firstWrite.lastParagraph).toBe("¶2");
      expect(firstWrite.uncited).toEqual([`¶2: ${uncitedSentence}`]);

      // Fix uncited paragraph and append after lastParagraph in one call without calling read_mind
      const secondWrite = structured<{
        version: string;
        lastParagraph: string | null;
        uncited: string[];
      }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: firstWrite.version,
            changes: [
              { paragraph: "¶2", text: `${SENTENCES[language][1]} ${token}` },
              {
                paragraph: `${firstWrite.lastParagraph}+`,
                text: `${SENTENCES[language][2]} ${token}`,
              },
            ],
          },
        }),
      );
      expect(secondWrite.lastParagraph).toBe("¶3");
      expect(secondWrite.uncited).toEqual([]);

      for (const bad of ["¶99", "¶end"]) {
        const refused = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: secondWrite.version,
            changes: [{ paragraph: bad, text: "Test." }],
          },
        });
        expect((refused as { isError?: boolean }).isError).toBe(true);
        expect(resultText(refused)).toContain("¶3");
      }

      // Title-only Note out-of-range refusal names ¶0 (not ¶1 to ¶0)
      const titleOnly = await core.createMind({ title: "Heading Only", folderId: folder.id });
      const titleInit = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: titleOnly.id, named: true },
        }),
      );
      const titleSet = structured<{ version: string; lastParagraph: string | null }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: titleOnly.id,
            version: titleInit.version,
            changes: [{ paragraph: "¶0+", text: "# Heading Only" }],
          },
        }),
      );
      expect(titleSet.lastParagraph).toBe("¶0");
      const titleRefused = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: titleOnly.id,
          version: titleSet.version,
          changes: [{ paragraph: "¶1", text: "Body." }],
        },
      });
      expect((titleRefused as { isError?: boolean }).isError).toBe(true);
      expect(resultText(titleRefused)).toContain("¶0");
      expect(resultText(titleRefused)).not.toContain("¶1 to ¶0");
      expect(resultText(titleRefused)).not.toContain("¶1 到 ¶0");

      // Emptying a Note returns lastParagraph: null
      const cleared = structured<{ lastParagraph: string | null }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: titleOnly.id,
            version: titleSet.version,
            changes: [{ paragraph: "¶0", remove: true }],
          },
        }),
      );
      expect(cleared.lastParagraph).toBeNull();

      // Largest admitted input: 60,000-character Note + 300 bad Citations + 30 long uncited sentences
      const filler =
        language === "en"
          ? "The northern depot shipped 4,812 cartons in the third quarter and logged each pallet at the gate."
          : "北区仓库第三季度发出四千八百一十二箱货物，并在大门逐托盘登记核对明细。";
      const bigBody = Array.from({ length: 120 }, (_, i) => `${filler} (${i + 1}) ${token}`).join(
        "\n\n",
      );
      const repeatedBig = `${bigBody}\n\n`
        .repeat(Math.ceil(60_000 / bigBody.length))
        .slice(0, 60_000);
      const bigMind = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Sixty Thousand", markdown: repeatedBig, folderId: folder.id },
        }),
      );
      const bigRead = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: bigMind.mindId, named: true },
        }),
      );
      const longUncited =
        language === "en"
          ? "Uncited summary claim that stretches past two hundred characters to test the worst-case cue footprint when thirty uncited sentences sit beside three hundred unknown citations on a sixty-thousand-character note."
          : "这是一句没有任何引用来源且长度超过两百个汉字的极端测试句子，用来验证当六十千字符笔记上同时出现三十条最长未引用句子和三百条错误引用时，新增的段落编号前缀和末段名称提示依然严格控制在统一结果大小上限以内，并且不会导致任何客户端截断或转存为临时文件。";
      const bad300 = Array.from(
        { length: 300 },
        (_, i) => `[cite:zz${String(i).padStart(6, "0")}]`,
      ).join(" ");
      const worstChanges = [
        ...Array.from({ length: 30 }, (_, i) => ({
          paragraph: i === 0 ? "¶0+" : "¶+",
          text: `${i + 1}. ${longUncited}`,
        })),
        { paragraph: "¶+", text: `${language === "en" ? "Refs" : "引用"}: ${bad300}` },
      ];
      const worstRes = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: bigMind.mindId, version: bigRead.version, changes: worstChanges },
      });
      const worstSize = expectWithinBound(
        worstRes,
        `${language}:propose_changes(60k+300bad+30uncited)`,
      );
      const worstOut = structured<{
        lastParagraph: string | null;
        uncited: string[];
        left?: string;
      }>(worstRes);
      expect(worstOut.lastParagraph).toMatch(/^¶\d+$/);
      expect(worstOut.uncited).toHaveLength(20);
      expect(worstOut.uncited.every((line) => /^¶\d+: /.test(line))).toBe(true);
      expect(worstOut.left).toBeTruthy();
      if (MEASURE) {
        const cueBytes =
          Buffer.byteLength(`,"lastParagraph":"${worstOut.lastParagraph}"`) +
          worstOut.uncited.reduce(
            (sum, line) => sum + Buffer.byteLength(line.match(/^¶\d+: /)?.[0] ?? ""),
            0,
          );
        console.log(
          `[CUE_OVERHEAD ${language}] total=${worstSize.bytes}B/${worstSize.tokens}t cueBytes=${cueBytes}B lastParagraph=${worstOut.lastParagraph}`,
        );
      }
      expect(log.lines.filter((line) => line.includes("agents.resultOverBound"))).toEqual([]);
      await agent.close();
    }
  });

  // protects=shared-check draws (#3954) stay under the single shared bound (32 kB / 8k tokens) on 110- and 200-sentence EN/ZH Notes and a 60,000-char single-sentence Note; fails_when=any check_mind_yourself or report_check draw exceeds RESULT_BYTES or RESULT_TOKENS or drops a sentence
  it("bounds shared-check draws (#3954) on 110/200-sentence EN & ZH Notes and a 60k single-sentence Note", {
    timeout: 300_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      for (const count of [110, 200] as const) {
        const lines = Array.from({ length: count }, (_, i) =>
          language === "en"
            ? `Station ${i + 1} logged ${i + 11} high tides in March at the northern pier gauge.`
            : `第 ${i + 1} 号观测站在三月记录了 ${i + 11} 次北码头高潮位读数。`,
        );
        const sizes: { bytes: number; tokens: number; sentences: number }[] = [];
        const log = { drawn: [] as string[][], bytes: [] as number[] };
        const run = runner(async (agent, request) => {
          const mindId = mindIdOf(request);
          let call = await called(agent, "check_mind_yourself", { mindId });
          expect(call.bytes).toBeLessThanOrEqual(RESULT_BYTES);
          expect(resultSize(call.given).tokens).toBeLessThanOrEqual(RESULT_TOKENS);
          sizes.push({
            bytes: call.bytes,
            tokens: resultSize(call.given).tokens,
            sentences: call.given.sentences?.length ?? 0,
          });
          log.bytes.push(call.bytes);
          let given = call.given;
          while ((given.sentences?.length ?? 0) > 0 && given.task) {
            log.drawn.push((given.sentences ?? []).map((s) => s.text));
            call = await called(agent, "report_check", {
              mindId,
              task: given.task,
              results: (given.sentences ?? []).map((s) => ({
                n: s.n,
                verdict: "not found",
                cites: [],
              })),
            });
            expect(call.bytes).toBeLessThanOrEqual(RESULT_BYTES);
            expect(resultSize(call.given).tokens).toBeLessThanOrEqual(RESULT_TOKENS);
            if ((call.given.sentences?.length ?? 0) > 0) {
              sizes.push({
                bytes: call.bytes,
                tokens: resultSize(call.given).tokens,
                sentences: call.given.sentences?.length ?? 0,
              });
            }
            log.bytes.push(call.bytes);
            given = call.given;
          }
          return { kind: "finished", reply: "" };
        });
        const { core, mindId, ended } = await written(run.adapter, lines, {
          log: lines,
          program: "codex",
        });
        if (language !== "en") await core.updateSettings({ user: { language } });
        await core.checkWithOwnAi(mindId);
        expect((await ended())[0]?.outcome).toBe("landed");
        expect([...log.drawn.flat()].sort()).toEqual([...lines].sort());
        expect(Math.max(...sizes.map((s) => s.bytes))).toBeLessThanOrEqual(RESULT_BYTES);
        expect(Math.max(...sizes.map((s) => s.tokens))).toBeLessThanOrEqual(RESULT_TOKENS);
        if (MEASURE) {
          const nextDraws = sizes
            .filter((_, idx) => idx >= run.runs.length)
            .map((s) => s.sentences);
          console.log(
            `[DRAW ${language} ${count}] runs=${run.runs.length} draws=${sizes.length} maxBytes=${Math.max(...sizes.map((s) => s.bytes))} maxTokens=${Math.max(...sizes.map((s) => s.tokens))} nextSentencesPerDraw=${JSON.stringify(nextDraws)}`,
          );
        }
      }
    }

    // 60,000-char single-sentence Note stays within bound, is NEVER cut, and lands as too-long (#3941)
    const hugeOne = `Station 1 logged 11 high tides, ${"read by hand at dawn and dusk along the pier, ".repeat(1_300)}end.`;
    let maxBytes = 0;
    let maxTokens = 0;
    let handedSentences = -1;
    const oneRun = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const call = await called(agent, "check_mind_yourself", { mindId });
      maxBytes = call.bytes;
      maxTokens = resultSize(call.given).tokens;
      handedSentences = call.given.sentences?.length ?? 0;
      return { kind: "finished", reply: "" };
    });
    const one = await written(oneRun.adapter, [hugeOne], { program: "codex" });
    await one.core.checkWithOwnAi(one.mindId);
    await one.ended();
    expect(maxBytes).toBeGreaterThan(0);
    expect(maxBytes).toBeLessThanOrEqual(RESULT_BYTES);
    expect(maxTokens).toBeLessThanOrEqual(RESULT_TOKENS);
    expect(handedSentences).toBe(0);

    if (MEASURE) {
      console.log("\n=== AFTER MAX TOOL SIZES ===");
      for (const [k, v] of [...maxByTool.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        console.log(`${k.padEnd(42)} chars=${v.chars} bytes=${v.bytes} tokens=${v.tokens}`);
      }
    }
  });

  // Helper to read all ClaimCheck marks from a Note.
  async function claimChecksOf(
    core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
    mindId: string,
  ): Promise<ClaimCheckAttributes[]> {
    const client = await connectToMind(core, mindId);
    const doc = readMind(client);
    const seen = new Map<string, ClaimCheckAttributes>();
    doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === CLAIM_CHECK_MARK) {
          const attrs = mark.attrs as ClaimCheckAttributes;
          seen.set(attrs.id, attrs);
        }
      }
    });
    return [...seen.values()];
  }

  // Finding 1 probe: read a part, report it, call check_mind_yourself again — 200 sentences (~400 chars each), EN & ZH
  it("judges every sentence of a 200-sentence Note exactly once when reporting between check_mind_yourself parts (EN & ZH)", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(sources, "Depot.md", minutes(language, 1, 2_000));
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });
      const [doc] = await addAndProcess(core, [docPath]);
      const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);

      const filler =
        language === "en"
          ? "northbound freight logs recorded steady volume across every terminal bay, crane schedule, cold-store dock, manifest ledger, customs bond, yard gate, pallet scan, and carrier route for the audited quarter"
          : "北区仓库第三季度逐条登记了全部泊位发运台账、起重机调度记录、冷库入库明细、关务保税单据、堆场大门扫码清单、托盘核对台账以及各承运线路的季度运营复盘数据与现场巡检核实情况";
      const lines = Array.from({ length: 200 }, (_, i) =>
        language === "en"
          ? `Sentence ${i + 1}: ${filler}, entry #${i + 1}, repeated audit details ${filler.slice(0, 140)}.`
          : `第${i + 1}句：${filler}，编号${i + 1}，补充核对记录${filler.slice(0, 80)}。`,
      );
      const made = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "200 Long Sentences",
            markdown: lines.join("\n\n"),
            folderId: folder.id,
          },
        }),
      );
      await removeCreatedTitle(core, made.mindId, "200 Long Sentences");

      const judged = new Map<number, number>();
      let batches = 0;
      for (;;) {
        const res = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: made.mindId },
        });
        expectWithinBound(res, `${language}:finding1:check`);
        const page = structured<{
          task: string;
          sentences: { n: number; text: string }[];
          more?: string;
        }>(res);
        if (page.sentences.length === 0) {
          expect(page.more).toBeUndefined();
          break;
        }
        batches++;
        for (const s of page.sentences) {
          const match = s.text.match(language === "en" ? /Sentence (\d+):/ : /第(\d+)句：/);
          expect(match).not.toBeNull();
          const num = Number(match?.[1]);
          judged.set(num, (judged.get(num) ?? 0) + 1);
        }
        if (judged.size < 200) {
          expect(page.more).toBeTruthy();
          expect(page.more).not.toMatch(/\bfrom\s+\d+/);
        } else {
          expect(page.more).toBeUndefined();
        }
        const repRes = await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: made.mindId,
            task: page.task,
            results: page.sentences.map((s) => ({
              n: s.n,
              verdict: "not found",
              cites: [],
            })),
          },
        });
        expectWithinBound(repRes, `${language}:finding1:report`);
        const rep = structured<{ marked: number; unreported: number[] }>(repRes);
        expect(rep.marked).toBe(page.sentences.length);
        expect(rep.unreported).toEqual([]);
      }
      expect(batches).toBeGreaterThan(2);
      expect(judged.size).toBe(200);
      for (let n = 1; n <= 200; n++) {
        expect(judged.get(n), `sentence ${n}`).toBe(1);
      }

      // Fresh call after completion says nothing is left (0 sentences, no more).
      const afterDone = structured<{ sentences: { n: number }[]; more?: string }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: made.mindId },
        }),
      );
      expect(afterDone.sentences).toEqual([]);
      expect(afterDone.more).toBeUndefined();

      // Re-checking with again: true also advances cleanly through all 200 sentences once each.
      const rejudged = new Map<number, number>();
      for (;;) {
        const res = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: made.mindId, again: true },
        });
        expectWithinBound(res, `${language}:finding1:again`);
        const page = structured<{
          task: string;
          sentences: { n: number; text: string }[];
          more?: string;
        }>(res);
        if (page.sentences.length === 0) break;
        for (const s of page.sentences) rejudged.set(s.n, (rejudged.get(s.n) ?? 0) + 1);
        const rep = structured<{ marked: number; unreported: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: made.mindId,
              task: page.task,
              results: page.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
            },
          }),
        );
        expect(rep.marked).toBe(page.sentences.length);
        expect(rep.unreported).toEqual([]);
        if (!page.more) break;
      }
      expect(rejudged.size).toBe(200);
      for (let n = 1; n <= 200; n++) expect(rejudged.get(n), `recheck ${n}`).toBe(1);

      await agent.close();
    }
  });

  // Finding 2 probe: a sentence longer than the bound is NEVER cut and NEVER judged on own-check OR shared-draw paths, landing as not-checked ("too-long") in EN & ZH
  it("never cuts or judges a sentence longer than the bound on own-check or shared-draw paths, marking it too-long (EN & ZH)", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const longSentence =
        language === "en"
          ? `Long claim: ${"depot freight ledger entry verified along the northern quay, ".repeat(1_014)}final mark.`
          : `超长陈述：${"北区仓库第三季度在北码头逐托盘登记核对了发运明细与冷库温控台账记录，".repeat(250)}结语。`;
      if (language === "en") expect(longSentence.length).toBeGreaterThan(59_000);
      else expect(longSentence.length).toBeGreaterThan(8_000);
      const shortSentence =
        language === "en"
          ? "Short sibling claim: the southern crane opened in March."
          : "短陈述：南区起重机在三月投入使用。";

      // Path A: direct own-check (check_mind_yourself + report_check)
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(sources, "Depot.md", minutes(language, 1, 2_000));
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });
      const [doc] = await addAndProcess(core, [docPath]);
      const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const made = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Oversized Sentence",
            markdown: `${longSentence}\n\n${shortSentence}`,
            folderId: folder.id,
          },
        }),
      );
      await removeCreatedTitle(core, made.mindId, "Oversized Sentence");
      const checkRes = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: made.mindId },
      });
      expectWithinBound(checkRes, `${language}:finding2:own-check`);
      const given = structured<{
        task: string;
        sentences: { n: number; text: string }[];
        more?: string;
      }>(checkRes);
      // Only the short sibling sentence (n=2) is handed; the oversized sentence (n=1) is NEVER handed cut.
      expect(given.sentences).toEqual([{ n: 2, text: shortSentence }]);
      expect(given.more).toBeTruthy();

      // Attempting to judge sentence 1 (too-long) MUST NOT land a verdict; sentence 2 lands cleanly.
      const report = structured<{ marked: number; unreported: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: made.mindId,
            task: given.task,
            results: [
              { n: 1, verdict: "not found", cites: [] },
              { n: 2, verdict: "not found", cites: [] },
            ],
          },
        }),
      );
      expect(report.marked).toBe(1);
      expect(report.unreported).toEqual([]);

      // Inspect the Note's actual ClaimCheck marks: sentence 1 is not-checked with reason "too-long".
      const marks = await claimChecksOf(core, made.mindId);
      const tooLongMark = marks.find((each) => each.reason === "too-long");
      expect(tooLongMark).toBeTruthy();
      expect(
        tooLongMark
          ? claimCheckShown(tooLongMark, {
              footing: "not-yet-known",
              text: longSentence,
              versions: new Map(),
              folderId: folder.id,
              scope: null,
            })
          : null,
      ).toEqual({
        state: "not-checked",
        reason: "too-long",
      });
      expect(translate(language, "claim.reason.too-long")).toBe(
        language === "en"
          ? "Too long to check in one piece. Split it into shorter sentences and check again."
          : "这句话太长，无法一次核对。拆成更短的句子后再核对。",
      );

      // Next call sees nothing left (does not loop on the too-long sentence).
      const afterOwn = structured<{ sentences: { n: number }[]; more?: string }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: made.mindId },
        }),
      );
      expect(afterOwn.sentences).toEqual([]);
      expect(afterOwn.more).toBeUndefined();
      await agent.close();

      // Path B: shared-draw (core.checkWithOwnAi)
      const handed: { n: number; text: string }[] = [];
      let tooLongRefused = false;
      const sharedRun = runner(async (sharedAgent, request) => {
        const mindId = mindIdOf(request);
        const first = await called(sharedAgent, "check_mind_yourself", { mindId });
        expect(first.bytes).toBeLessThanOrEqual(RESULT_BYTES);
        expect(resultSize(first.given).tokens).toBeLessThanOrEqual(RESULT_TOKENS);
        const sentences = first.given.sentences ?? [];
        handed.push(...sentences.map(({ n, text }) => ({ n, text })));
        if (sentences.length > 0 && first.given.task) {
          // Attempting to judge the too-long sentence (n=1) is refused on the shared path.
          const badRep = await called(sharedAgent, "report_check", {
            mindId,
            task: first.given.task,
            results: [{ n: 1, verdict: "not found", cites: [] }],
          });
          tooLongRefused = badRep.refused;
          const rep = await called(sharedAgent, "report_check", {
            mindId,
            task: first.given.task,
            results: sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
          });
          expect(rep.refused).toBe(false);
          expect(rep.bytes).toBeLessThanOrEqual(RESULT_BYTES);
          expect(resultSize(rep.given).tokens).toBeLessThanOrEqual(RESULT_TOKENS);
        }
        return { kind: "finished", reply: "" };
      });
      const shared = await written(sharedRun.adapter, [longSentence, shortSentence], {
        program: "codex",
      });
      if (language !== "en") await shared.core.updateSettings({ user: { language } });
      await shared.core.checkWithOwnAi(shared.mindId);
      await shared.ended();
      expect(tooLongRefused).toBe(true);
      expect(handed).toEqual([{ n: 2, text: shortSentence }]);
      const sharedMarks = await claimChecksOf(shared.core, shared.mindId);
      const sharedTooLong = sharedMarks.find((each) => each.reason === "too-long");
      expect(sharedTooLong).toBeTruthy();
      expect(
        sharedTooLong
          ? claimCheckShown(sharedTooLong, {
              footing: "not-yet-known",
              text: longSentence,
              versions: new Map(),
              folderId: null,
              scope: null,
            })
          : null,
      ).toEqual({
        state: "not-checked",
        reason: "too-long",
      });
    }
  });

  // Finding 3 probe: check_citations(written) has no stored replay, checks live scope on every call, masks unshared Documents, refuses unshared Notes, and works across reconnects (EN & ZH)
  it("checks live scope on check_citations(written) with no stored replay, masks unshared Documents, refuses unshared Notes, and works across reconnects (EN & ZH)", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });

      const secretDir = await createSourceFolder();
      const secretLines = Array.from({ length: 160 }, (_, i) =>
        language === "en"
          ? `Classified alpha record ${i + 1}: secret bunker ${i + 1} holds ${9_000 + i} sealed crates under vault manifest code ALPHA-SEC-${String(i + 1).padStart(4, "0")} at northern quay dock.`
          : `机密甲级档案第${i + 1}条：秘密地堡第${i + 1}号存放${9_000 + i}箱密封物资，北码头库房清单编号ALPHA-SEC-${String(i + 1).padStart(4, "0")}，严禁外泄。`,
      );
      const secretPath = await writeSourceFile(
        secretDir,
        "SecretLedger.md",
        `# Secret Ledger\n\n${secretLines.join("\n\n")}\n`,
      );
      const [secretDoc] = await linkAndProcess(core, secretDir);
      if (!secretDoc) throw new Error("Secret Document wasn't added.");

      const secretFolder = await core.createLibraryGroup({ name: "Secret", description: "Secret" });
      const notesFolder = await core.createLibraryGroup({ name: "Notes", description: "Notes" });
      const otherFolder = await core.createLibraryGroup({ name: "Other", description: "Other" });
      await core.assignDocumentGroup(secretDoc.id, secretFolder.id);
      await core.setAgentsEnabled(true);

      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [secretFolder.id, notesFolder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);

      // Mint 120 tokens via cite (which persist as CITATION_NODEs even after the Document changes),
      // and capture a passageId for bad inline cites.
      const allPassages: { passageId: string; text: string }[] = [];
      let pFrom: string | null | undefined;
      do {
        const pPage = structured<{
          passages: { passageId: string; text: string }[];
          next: string | null;
        }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: secretDoc.id, ...(pFrom && { from: pFrom }) },
          }),
        );
        allPassages.push(...pPage.passages);
        pFrom = pPage.next;
      } while (pFrom);
      const secretPassageId = allPassages[0]?.passageId ?? "";
      expect(secretPassageId).toBeTruthy();

      const citeInputs = secretLines.map((line) => {
        const holder = allPassages.find((p) => p.text.includes(line));
        if (!holder) throw new Error(`Passage missing line: ${line}`);
        return { passageId: holder.passageId, quote: line };
      });
      const tokens: string[] = [];
      for (let i = 0; i < citeInputs.length; i += 20) {
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: citeInputs.slice(i, i + 20) },
          }),
        );
        for (const each of minted.citations) {
          if (each.cite) tokens.push(each.cite);
        }
      }
      expect(tokens).toHaveLength(160);

      // (a) 120 bad inline citations into Secret: write reports what fits + truthful read_mind/draft pointer (no stored replay).
      const badInlineBody = Array.from(
        { length: 120 },
        (_, i) => `Claim ${i + 1} [cite:${secretPassageId}: wrong secret quote number ${i + 1}].`,
      ).join("\n\n");
      const badInlineRes = await agent.callTool({
        name: "create_mind",
        arguments: { title: "Bad Inline 120", markdown: badInlineBody, folderId: notesFolder.id },
      });
      expectWithinBound(badInlineRes, `${language}:finding3:badInline`);
      const badInlineOut = structured<Told & { mindId: string }>(badInlineRes);
      expect(badInlineOut.citations.length).toBeLessThan(120);
      expect(badInlineOut.left).toContain("read_mind");
      expect(badInlineOut.left).toContain(badInlineOut.mindId);

      // (b) 160 stored CITATION_NODEs whose Document in Secret changed so quotes are no longer found -> stored not-found Citations.
      await writeFile(
        secretPath,
        `# Secret Ledger\n\n${secretLines
          .map((line) => line.replace(/sealed crates|密封物资/g, "REDACTED"))
          .join("\n\n")}\n`,
        "utf8",
      );
      await core.reconcileDocuments();
      await waitForDocuments(core, (docs) => {
        const updated = docs.find((d) => d.id === secretDoc.id);
        expect(updated?.status).toBe("ready");
        expect(updated?.contentHash).not.toBe(secretDoc.contentHash);
      });
      const storedBody = tokens.map((tok, i) => `Stored claim ${i + 1} ${tok}.`).join("\n\n");
      const storedRes = await agent.callTool({
        name: "create_mind",
        arguments: { title: "Stored Secret 160", markdown: storedBody, folderId: notesFolder.id },
      });
      expectWithinBound(storedRes, `${language}:finding3:stored160`);
      const storedOut = structured<Told & { mindId: string }>(storedRes);
      expect(storedOut.citations.length).toBeGreaterThan(0);
      expect(storedOut.citations.length).toBeLessThan(160);
      expect(storedOut.left).toBeTruthy();
      const { written: writtenId, from: nextFrom } = parseWrittenAndFrom(storedOut.left ?? "");
      expect(writtenId).toBe(storedOut.mindId);

      // Reconnect a brand new MCP client while Secret is still shared -> live paging works (no 20-write store error!).
      await agent.close();
      const reconnected = await connectLegacyAgent(launch);
      const livePageRes = await reconnected.callTool({
        name: "check_citations",
        arguments: { written: storedOut.mindId, from: nextFrom },
      });
      expectWithinBound(livePageRes, `${language}:finding3:reconnect`);
      const livePage = structured<{
        citations: { document: string | null; quote: string | null }[];
      }>(livePageRes);
      expect(livePage.citations.length).toBeGreaterThan(0);
      expect(livePage.citations[0]?.document).toContain("SecretLedger");

      // Unshare "Secret": read_passages now refuses SecretLedger.md, and check_citations leaks ZERO name/location/quote!
      await core.updateAgent(pairing.id, { folderIds: [notesFolder.id] });
      const readSecretRefused = await reconnected.callTool({
        name: "read_passages",
        arguments: { documentId: secretDoc.id },
      });
      expect((readSecretRefused as { isError?: boolean }).isError).toBe(true);

      // On the bad-inline Note: returns empty citations + truthful read_mind pointer, zero Secret info.
      const afterUnshareInline = await reconnected.callTool({
        name: "check_citations",
        arguments: { written: badInlineOut.mindId, from: 49 },
      });
      expectWithinBound(afterUnshareInline, `${language}:finding3:unshareInline`);
      expect(resultText(afterUnshareInline)).not.toContain("SecretLedger");
      expect(resultText(afterUnshareInline)).not.toContain("bunker");
      expect(resultText(afterUnshareInline)).not.toContain("秘密地堡");
      const inlineChecked = structured<{ citations: unknown[]; left?: string }>(afterUnshareInline);
      expect(inlineChecked.citations).toEqual([]);
      expect(inlineChecked.left).toContain("read_mind");

      // On the 120-stored Note: every returned citation is masked (document: null, location: null, quote: null).
      const afterUnshareStored = await reconnected.callTool({
        name: "check_citations",
        arguments: { written: storedOut.mindId, from: nextFrom },
      });
      expectWithinBound(afterUnshareStored, `${language}:finding3:unshareStored`);
      const maskedText = resultText(afterUnshareStored);
      expect(maskedText).not.toContain("SecretLedger");
      expect(maskedText).not.toContain("bunker");
      expect(maskedText).not.toContain("秘密地堡");
      const maskedOut = structured<{
        citations: {
          check: string;
          document: string | null;
          location: string | null;
          quote: string | null;
        }[];
      }>(afterUnshareStored);
      expect(maskedOut.citations.length).toBeGreaterThan(0);
      for (const each of maskedOut.citations) {
        expect(each.check).toBe("unknown");
        expect(each.document).toBeNull();
        expect(each.location).toBeNull();
        expect(each.quote).toBeNull();
      }

      // Unshare the Note's own Folder -> check_citations refuses!
      await core.updateAgent(pairing.id, { folderIds: [otherFolder.id] });
      const unsharedNote = await reconnected.callTool({
        name: "check_citations",
        arguments: { written: storedOut.mindId, from: 0 },
      });
      expect((unsharedNote as { isError?: boolean }).isError).toBe(true);
      expect(resultText(unsharedNote)).not.toContain("SecretLedger");

      await reconnected.close();
    }
  });

  // Finding 4 probes: (a) 260 Notes with mid-paging rename of unshown Note & edit of cursor Note; (b) 100 Folders nested 5 deep with 100-char names (EN & ZH), 1 Note each
  it("lists all Notes without skips or repeats when Notes change mid-paging and reaches every overflow Folder (EN & ZH)", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      // Probe (a): 260 Notes, rename an unshown Note AND edit the cursor Note mid-paging -> 260/260, 0 skips, 0 repeats
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });
      const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
      const createdIds: string[] = [];
      for (let i = 0; i < 260; i++) {
        const title =
          language === "en"
            ? `Operations review log for northern depot bay and cold-store wing ${String(i).padStart(3, "0")}`
            : `北区仓库与冷库翼楼的每周运营复盘与现场巡检详细记录第${String(i).padStart(3, "0")}份`;
        const mind = await core.createMind({ title, folderId: folder.id });
        createdIds.push(mind.id);
      }
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);

      const page1Res = await agent.callTool({ name: "list_minds", arguments: {} });
      expectWithinBound(page1Res, `${language}:finding4a:page1`);
      const page1 = structured<{
        folders: { id: string; minds: { id: string }[] }[];
        left?: string;
      }>(page1Res);
      const listedIds: string[] = page1.folders.flatMap((f) => f.minds.map((m) => m.id));
      expect(listedIds.length).toBeGreaterThan(0);
      expect(listedIds.length).toBeLessThan(260);
      expect(page1.left).toBeTruthy();

      // Mutate BOTH the cursor Note (last on page 1) AND an unshown Note (createdIds[0], oldest) so updatedAt changes!
      const cursorNoteId = listedIds[listedIds.length - 1] ?? "";
      const unshownNoteId = createdIds.find((id) => !listedIds.includes(id)) ?? "";
      expect(unshownNoteId).toBeTruthy();
      await core.renameMind(cursorNoteId, "Renamed Cursor Note Mid-Paging");
      await core.renameMind(unshownNoteId, "Renamed Unshown Note Mid-Paging");

      let after: string | undefined = parseAfter(page1.left ?? "");
      let pages = 1;
      while (after) {
        const nextRes = await agent.callTool({ name: "list_minds", arguments: { after } });
        expectWithinBound(nextRes, `${language}:finding4a:page${pages + 1}`);
        const next = structured<{
          folders: { id: string; minds: { id: string }[] }[];
          left?: string;
        }>(nextRes);
        for (const m of next.folders.flatMap((f) => f.minds)) listedIds.push(m.id);
        pages++;
        after = next.left ? parseAfter(next.left) : undefined;
        expect(pages).toBeLessThan(30);
      }
      expect(listedIds).toHaveLength(260);
      expect(new Set(listedIds)).toEqual(new Set(createdIds));
      await agent.close();

      // Probe (b): 100 Folders nested 5 deep with 100-char names (EN & ZH), 1 Note each -> all 100 Folders & 100 Notes reached
      const { core: deepCore } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await deepCore.updateSettings({ user: { language } });
      const allFolderIds: string[] = [];
      const allNoteIds: string[] = [];
      for (let chain = 0; chain < 20; chain++) {
        let parentId: string | null = null;
        for (let depth = 0; depth < 5; depth++) {
          const idx = chain * 5 + depth;
          const prefix =
            language === "en"
              ? `Folder-${String(idx).padStart(3, "0")}-`
              : `文件夹编号${String(idx).padStart(3, "0")}-`;
          const pad =
            language === "en"
              ? "NorthernDepotQuarterlyOperationsArchive".repeat(4)
              : "北区仓库季度运营复盘冷库冷链巡检档案明细汇总记录".repeat(5);
          const name = `${prefix}${pad}`.slice(0, 100);
          const createdFolder = await deepCore.createLibraryGroup({
            name,
            description: "",
            parentId,
          });
          allFolderIds.push(createdFolder.id);
          const note = await deepCore.createMind({
            title: language === "en" ? `Note in folder ${idx}` : `文件夹${idx}里的笔记`,
            folderId: createdFolder.id,
          });
          allNoteIds.push(note.id);
          parentId = createdFolder.id;
        }
      }
      await deepCore.setAgentsEnabled(true);
      const { launch: deepLaunch } = await deepCore.connectAgent({
        name: "Claude Code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const deepAgent = await connectLegacyAgent(deepLaunch);
      const seenFolders: string[] = [];
      const seenNotes: string[] = [];
      let deepAfter: string | undefined;
      let deepPages = 0;
      for (;;) {
        const res = await deepAgent.callTool({
          name: "list_minds",
          arguments: deepAfter ? { after: deepAfter } : {},
        });
        expectWithinBound(res, `${language}:finding4b:page${deepPages + 1}`);
        const page = structured<{
          folders: { id: string; minds: { id: string }[] }[];
          left?: string;
        }>(res);
        for (const f of page.folders) {
          seenFolders.push(f.id);
          for (const m of f.minds) seenNotes.push(m.id);
        }
        deepPages++;
        if (!page.left) break;
        deepAfter = parseAfter(page.left);
        expect(deepPages).toBeLessThan(30);
      }
      expect(deepPages).toBeGreaterThan(1);
      const userFolders = seenFolders.filter((id) => id !== NOT_IN_A_FOLDER_ID);
      expect(userFolders).toHaveLength(100);
      expect(new Set(userFolders)).toEqual(new Set(allFolderIds));
      expect(seenNotes).toHaveLength(100);
      expect(new Set(seenNotes)).toEqual(new Set(allNoteIds));
      await deepAgent.close();
    }
  });

  // Finding 5 probe: read_request keeps User's task and scope whole BEFORE the selection, only ever shortening the selection with safeSlice (EN & ZH, 9k ZH shorten + 20k max)
  it("keeps the User's task and scope intact before the selection when read_request shortens long selections (EN & ZH)", {
    timeout: 120_000,
  }, async () => {
    const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const language of ["en", "zh-CN"] as const) {
      const sources = await createSourceFolder();
      const docPath = await writeSourceFile(sources, "Depot.md", minutes(language, 1, 2_000));
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (language !== "en") await core.updateSettings({ user: { language } });
      const [doc] = await addAndProcess(core, [docPath]);
      const folder = await core.createLibraryGroup({
        name: language === "en" ? "Scope Folder Alpha" : "范围文件夹甲",
        description: "Ops",
      });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const mind = await core.createMind({ title: "Selection Note", folderId: folder.id });

      const scope = {
        folderIds: [folder.id],
        tagIds: [],
        documentIds: doc ? [doc.id] : [],
      };

      // Probe (a): 9,000-char ZH shorten selection with scope; also run same shape in EN at 20,000 chars (MAX_ASKED_SELECTION)
      const sel9k =
        language === "zh-CN"
          ? `😀${"北区仓库第三季度发运四千八百一十二箱货物，冷库扩建资本预算获批。".repeat(300)}`.slice(
              0,
              9_000,
            )
          : `😀${"Northern depot shipped 4,812 cartons in Q3 and cold-store capital budget passed. ".repeat(260)}`.slice(
              0,
              20_000,
            );
      await core.askAgent({
        pairingId: pairing.id,
        mindId: mind.id,
        ask: { kind: "selection", action: "shorten", text: sel9k },
        scope,
      });
      const resA = await agent.callTool({ name: "read_request", arguments: {} });
      expectWithinBound(resA, `${language}:finding5:shorten`);
      const outA = structured<{
        request: string;
        requestId?: string;
        nextFrom?: number;
        left?: string;
      }>(resA);
      const reqA = outA.request;
      expect(LONE_SURROGATE.test(reqA)).toBe(false);
      const expectedTask = translate(language, "agents.ask.selection.shorten", {
        how: translate(language, "agents.ask.selection.propose"),
      });
      expect(reqA).toContain(expectedTask);
      expect(reqA).toContain(folder.id);
      if (doc) expect(reqA).toContain(doc.id);
      const taskPos = reqA.indexOf(expectedTask);
      const scopePos = reqA.indexOf(folder.id);
      const selPos = reqA.indexOf("😀");
      expect(taskPos).toBeGreaterThanOrEqual(0);
      expect(scopePos).toBeGreaterThan(taskPos);
      expect(selPos).toBeGreaterThan(scopePos);
      if (language === "zh-CN") {
        expect(outA.requestId).toBeTruthy();
        expect(outA.nextFrom).toBeGreaterThan(0);
        expect(outA.left).toContain("read_request");
      }

      // Probe (b): max admitted 20,000-char selection with emoji pairs throughout (Note + Document)
      const maxSel = (
        language === "zh-CN"
          ? "😀北区仓库季度运营复盘记录与冷库扩建预算明细。"
          : "😀Northern depot quarterly review & cold-store expansion details. "
      )
        .repeat(1_000)
        .slice(0, 19_985);
      const safeMaxSel = `${safeSlice(maxSel, 19_985)}LAST_TAIL`;
      await core.askAgent({
        pairingId: pairing.id,
        mindId: mind.id,
        ask: { kind: "selection", action: "shorten", text: safeMaxSel },
        scope,
      });
      const resMaxNote = await agent.callTool({ name: "read_request", arguments: {} });
      expectWithinBound(resMaxNote, `${language}:finding5:maxNote`);
      const outMaxNote = structured<{
        request: string;
        requestId?: string;
        nextFrom?: number;
        left?: string;
      }>(resMaxNote);
      const reqMaxNote = outMaxNote.request;
      expect(LONE_SURROGATE.test(reqMaxNote)).toBe(false);
      expect(reqMaxNote).toContain(expectedTask);
      expect(reqMaxNote).toContain(folder.id);
      expect(reqMaxNote.indexOf(expectedTask)).toBeLessThan(reqMaxNote.indexOf("😀"));
      expect(reqMaxNote.indexOf(folder.id)).toBeLessThan(reqMaxNote.indexOf("😀"));
      if (language === "zh-CN") {
        expect(outMaxNote.requestId).toBeTruthy();
        expect(outMaxNote.left).toContain("read_request");
        let fullNoteSel = reqMaxNote;
        let nextFrom = outMaxNote.nextFrom;
        while (nextFrom !== undefined && outMaxNote.requestId) {
          const nextRes = await agent.callTool({
            name: "read_request",
            arguments: { requestId: outMaxNote.requestId, from: nextFrom },
          });
          expectWithinBound(nextRes, `${language}:finding5:maxNote:cont`);
          const nextOut = structured<{ request: string; nextFrom?: number }>(nextRes);
          fullNoteSel += nextOut.request;
          nextFrom = nextOut.nextFrom;
        }
        expect(fullNoteSel).toContain("LAST_TAIL");
      }

      if (doc) {
        await core.askAgent({
          pairingId: pairing.id,
          mindId: null,
          ask: { kind: "selection", action: "ask", text: safeMaxSel, documentId: doc.id },
          scope,
        });
        const resMaxDoc = await agent.callTool({ name: "read_request", arguments: {} });
        expectWithinBound(resMaxDoc, `${language}:finding5:maxDoc`);
        const outMaxDoc = structured<{
          request: string;
          requestId?: string;
          nextFrom?: number;
          left?: string;
        }>(resMaxDoc);
        const reqMaxDoc = outMaxDoc.request;
        expect(LONE_SURROGATE.test(reqMaxDoc)).toBe(false);
        expect(reqMaxDoc).toContain(doc.id);
        expect(reqMaxDoc).toContain(folder.id);
        expect(reqMaxDoc.indexOf(doc.id)).toBeLessThan(reqMaxDoc.indexOf("😀"));
        if (language === "zh-CN") {
          expect(outMaxDoc.requestId).toBeTruthy();
          expect(outMaxDoc.left).toContain("read_request");
        }
      }
      await agent.close();
    }
  });

  // Small items probe: write limits in Tool descriptions, clipped search paging (from/nextFrom), byte-cap on Russian/Hindi/Thai/emoji/id-heavy text, localized deck refusal, workings memory cap
  it("states write limits in Tool descriptions, pages clipped search hits without skipping, bounds byte cap on non-Latin/emoji/id text, localizes deck refusals, and caps workings memory", {
    timeout: 120_000,
  }, async () => {
    // 1. Byte cap enforces RESULT_BYTES on Russian, Hindi, Thai, emoji, and id-heavy text even when token estimate is lower.
    const scripts = [
      { name: "Russian", unit: "Северный склад отгрузил 4812 коробок в третьем квартале. " },
      { name: "Hindi", unit: "उत्तरी गोदाम ने तीसरी तिमाही में 4812 डिब्बे भेजे। " },
      { name: "Thai", unit: "คลังสินค้าภาคเหนือจัดส่งกล่องสินค้าจำนวน 4812 กล่องในไตรมาสสาม " },
      { name: "Emoji", unit: "🚢📦🏗️❄️📊 " },
      { name: "UUID/ID", unit: "9f8c7b6a-5e4d-4321-89ab-cdef01234567 " },
    ];
    for (const { name, unit } of scripts) {
      let text = "";
      while (Buffer.byteLength(JSON.stringify({ text }), "utf8") <= RESULT_BYTES) {
        text += unit;
      }
      const size = resultSize({ text });
      expect(size.bytes, name).toBeGreaterThan(RESULT_BYTES);
      expect(resultFits({ text }), name).toBe(false);
    }

    // 2. workings.reports bounds memory by total character size (evicts oldest reports past 5M chars).
    const workings = createAgentWorkings();
    const bigReport = "x".repeat(2_000_000);
    for (let i = 0; i < 4; i++) {
      keepStoredReport(workings.reports, `run-${i}`, {
        pairingId: "p1",
        read: { documentIds: [], folderIds: [], mindIds: [] },
        report: `${i}:${bigReport}`,
      });
    }
    expect(workings.reports.has("run-0")).toBe(false);
    expect(workings.reports.has("run-1")).toBe(false);
    expect(workings.reports.has("run-2")).toBe(true);
    expect(workings.reports.has("run-3")).toBe(true);

    // 3. Tool descriptions state 50 changes / 20,000 chars per change / 100,000 chars per new Note,
    //    clipped search pages with from/nextFrom without skipping, and ZH deck fromShape refusal is localized.
    const sources = await createSourceFolder();
    const docFiles: string[] = [];
    for (let i = 0; i < 12; i++) {
      const shortSentences = `石英。`.repeat(450);
      docFiles.push(
        await writeSourceFile(
          sources,
          `SearchDoc-${i}.md`,
          `# 检索引擎测试文档 ${i}\n\n${shortSentences}\n`,
        ),
      );
    }
    const deckPath = join(sources, "SmallDeck.pptx");
    await writeFile(deckPath, numberedDeck(2, "zh-CN", 2));
    docFiles.push(deckPath);

    const { core } = await startAgentsCore(replyingModel("ok"), {
      deckFiles: createNodeDeckFiles(),
    });
    await core.updateSettings({ user: { language: "zh-CN" } });
    const added = await addAndProcess(core, docFiles);
    const folder = await core.createLibraryGroup({ name: "SearchOps", description: "Ops" });
    for (const d of added) await core.assignDocumentGroup(d.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const tools = await agent.listTools();
    const proposeDesc =
      tools.tools.find((each) => each.name === "propose_changes")?.description ?? "";
    const createDesc = tools.tools.find((each) => each.name === "create_mind")?.description ?? "";
    expect(proposeDesc).toContain("100,000");
    expect(createDesc).toContain("100,000");

    // Search paging with from/nextFrom never skips clipped passages.
    const allHitIds: string[] = [];
    let searchFrom: number | undefined;
    let searchPages = 0;
    let clippedPageSeen = false;
    for (;;) {
      const res = await agent.callTool({
        name: "search",
        arguments: {
          query: "石英",
          cited: true,
          ...(searchFrom !== undefined && { from: searchFrom }),
        },
      });
      expectWithinBound(res, `small:search:page${searchPages + 1}`);
      const out = structured<{
        passages: { passageId: string }[];
        more: boolean;
        nextFrom?: number;
        left?: string;
      }>(res);
      for (const p of out.passages) allHitIds.push(p.passageId);
      if (out.left) {
        clippedPageSeen = true;
        expect(out.nextFrom).toBeTruthy();
        expect(out.left).toContain(String(out.nextFrom));
      }
      searchPages++;
      if (!out.nextFrom) break;
      searchFrom = out.nextFrom;
      if (searchPages >= 6) break;
    }
    expect(clippedPageSeen).toBe(true);
    expect(searchPages).toBeGreaterThan(1);
    expect(new Set(allHitIds).size).toBe(allHitIds.length);
    expect(allHitIds.length).toBeGreaterThan(8);

    // Deck fromShape refusal in zh-CN is localized in Chinese (not English-only).
    const deck = added.find((d) => d.name.startsWith("SmallDeck"));
    if (!deck) throw new Error("SmallDeck missing");
    const badFromShape = refusalText(
      await agent.callTool({
        name: "read_deck",
        arguments: { documentId: deck.id, slides: [1], fromShape: -1 },
      }),
    );
    expect(badFromShape).toBe(translate("zh-CN", "agents.deck.fromShape"));

    await agent.close();
  });

  // Ruling D probes 1–3 in Chinese and English:
  // 1) Deck ask box with 8,931-char instruction WITH and WITHOUT shape text: stays within bound, keeps rules first & uncut, reads instruction & shape text to their last character, notice points to read_request (never falsely read_passages).
  // 2) Selection + 100 Folders with 100-char names + 8-char selection: stays within bound, puts "Look only in" BEFORE scope list, keeps all 8 chars of selection intact, names fitting Folders + count for rest, reads all 100 Folders across pages.
  // 3) Question + 100 Folders with 100-char names: stays within bound, puts "Look only in" BEFORE scope list, accurate notice (never falsely read_mind), reads all 100 Folders across pages.
  it("handles deck ask 8,931-char instruction and 100-Folder scopes in Chinese and English without overflowing or cutting User words", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["zh-CN", "en"] as const) {
      const sources = await createSourceFolder();
      const deckPath = join(sources, `Deck-${language}.pptx`);
      await writeFile(deckPath, numberedDeck(2, language));
      const { core } = await startAgentsCore(replyingModel("ok"), {
        deckFiles: createNodeDeckFiles(),
      });
      if (language !== "en") await core.updateSettings({ user: { language } });
      const [deck] = await addAndProcess(core, [deckPath]);
      if (!deck) throw new Error("Deck missing");

      const folders = [];
      for (let i = 0; i < 100; i++) {
        const prefix =
          language === "zh-CN"
            ? `范围文件夹${String(i + 1).padStart(3, "0")}记录运营复盘与冷库扩建资本预算明细资料`
            : `Scope-Folder-${String(i + 1).padStart(3, "0")}-Quarterly-Operations-Review-Archive-`;
        const name = (
          prefix + (language === "zh-CN" ? "甲乙丙丁戊己庚辛壬癸" : "abcdefghij").repeat(12)
        ).slice(0, 100);
        folders.push(await core.createLibraryGroup({ name, description: "Scope" }));
      }
      const firstFolder = folders[0];
      if (!firstFolder) throw new Error("First folder missing");
      await core.assignDocumentGroup(deck.id, firstFolder.id);
      const mind = await core.createMind({
        title: language === "zh-CN" ? "运营笔记" : "Operations Note",
        folderId: firstFolder.id,
      });
      await core.setAgentsEnabled(true);
      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        folderIds: folders.map((f) => f.id),
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const readAllPages = async (label: string) => {
        const firstRaw = await agent.callTool({ name: "read_request", arguments: {} });
        const firstSize = expectWithinBound(firstRaw, `${language}:${label}:p1`);
        expect(firstSize.bytes).toBeLessThanOrEqual(RESULT_BYTES);
        expect(firstSize.tokens).toBeLessThanOrEqual(RESULT_TOKENS);
        const first = structured<{
          mindId: string | null;
          title: string;
          request: string;
          requestId?: string;
          nextFrom?: number;
          left?: string;
        }>(firstRaw);
        const pages = [first];
        let nextFrom = first.nextFrom;
        let guard = 0;
        while (nextFrom !== undefined && first.requestId && guard < 10) {
          guard += 1;
          const nextRaw = await agent.callTool({
            name: "read_request",
            arguments: { requestId: first.requestId, from: nextFrom },
          });
          const nextSize = expectWithinBound(nextRaw, `${language}:${label}:p${guard + 1}`);
          expect(nextSize.bytes).toBeLessThanOrEqual(RESULT_BYTES);
          expect(nextSize.tokens).toBeLessThanOrEqual(RESULT_TOKENS);
          const nextOut = structured<{
            mindId: string | null;
            title: string;
            request: string;
            requestId?: string;
            nextFrom?: number;
            left?: string;
          }>(nextRaw);
          pages.push(nextOut);
          nextFrom = nextOut.nextFrom;
        }
        expect(nextFrom).toBeUndefined();
        return { first, pages, joined: pages.map((p) => p.request).join("") };
      };

      const expectedRule = translate(language, "agents.ask.deckEdit.rule");
      const lookOnlyLead =
        language === "zh-CN"
          ? "只在 IncarnaMind 的以下文件夹和文档范围内查找"
          : "Look only in these folders and documents in IncarnaMind for this question";

      // Probe 1a & 1b: Deck ask box with 8,931-char instruction (in ZH >8,000 tokens; in EN use 33,000 chars >32,000 bytes to also trigger paging!)
      const instTarget = language === "zh-CN" ? 8_931 : 33_000;
      const instEnd = language === "zh-CN" ? "最终要求结尾标记" : "FINAL_INSTRUCTION_END";
      const unit =
        language === "zh-CN"
          ? "请逐页核对季度运营指标并保留原有图表配色与字体层级。"
          : "Verify each quarterly operations metric and keep the original chart styling intact. ";
      const longInstruction =
        unit.repeat(Math.ceil(instTarget / unit.length)).slice(0, instTarget - instEnd.length) +
        instEnd;
      expect(longInstruction.length).toBe(instTarget);

      for (const withShapeText of [true, false] as const) {
        const shapeText =
          language === "zh-CN" ? "南区码头停泊十七艘船尾标" : "South quay holds 17 boats TAIL";
        await core.askAgent({
          pairingId: pairing.id,
          mindId: null,
          ask: {
            kind: "deck-edit",
            documentId: deck.id,
            slide: 1,
            shapeId: "3",
            shapeName: "Summary Box",
            ...(withShapeText && { text: shapeText }),
            instruction: longInstruction,
          },
        });
        const { first, pages, joined } = await readAllPages(
          withShapeText ? "probe1-with-shape" : "probe1-no-shape",
        );
        expect(pages.length).toBeGreaterThan(1);
        expect(first.request).toContain(expectedRule);
        // Rules come BEFORE the instruction.
        expect(first.request.indexOf(expectedRule)).toBeLessThan(
          first.request.indexOf(unit.slice(0, 12)),
        );
        // Notice accurately points to read_request, never falsely read_passages, never "for this question" or "the 1 folders" or "list_minds".
        expect(first.left).toContain("read_request");
        expect(first.left).not.toContain("read_passages");
        expect(first.request).not.toContain("read_passages");
        expect(first.request).not.toContain("for this question");
        expect(first.request).not.toContain("the 1 folders");
        expect(first.request).not.toContain("list_minds");
        // User's instruction (to its very last character) and shape text (when present) are readable whole.
        expect(joined).toContain(instEnd);
        if (withShapeText) expect(joined).toContain(shapeText);
      }

      // Probe 2: Selection + 100 Folders with 100-char names (+ 140 long-named Docs in EN so EN also exceeds 32KB) + 8-char selection
      const extraDocIds: string[] = [];
      if (language === "en") {
        const extraFiles: string[] = [];
        for (let i = 0; i < 140; i++) {
          const docName = `Scope-Doc-${String(i + 1).padStart(3, "0")}-${"quarterly-ops-review-".repeat(4).slice(0, 82)}.md`;
          extraFiles.push(await writeSourceFile(sources, docName, `Brief note ${i + 1}.`));
        }
        const extraAdded = await addAndProcess(core, extraFiles);
        for (const d of extraAdded) {
          await core.assignDocumentGroup(d.id, firstFolder.id);
          extraDocIds.push(d.id);
        }
      }
      const shortSelection = language === "zh-CN" ? "八个字的选中内容" : "8charSel";
      const allScope = {
        folderIds: folders.map((f) => f.id),
        tagIds: [],
        documentIds: extraDocIds,
      };
      await core.askAgent({
        pairingId: pairing.id,
        mindId: mind.id,
        ask: { kind: "selection", action: "shorten", text: shortSelection },
        scope: allScope,
      });
      const probe2 = await readAllPages("probe2-sel-100folders");
      expect(probe2.pages.length).toBeGreaterThan(1);
      expect(probe2.first.request).toContain(lookOnlyLead);
      expect(probe2.first.request.indexOf(lookOnlyLead)).toBeLessThan(
        probe2.first.request.indexOf(firstFolder.id),
      );
      // The 8-char selection is completely intact on part 1, never cut to 0.
      expect(probe2.first.request).toContain(shortSelection);
      expect(probe2.first.request).not.toMatch(/first 0 of|前 0 个/);
      expect(probe2.first.left).toContain("read_request");
      expect(probe2.first.request).not.toContain("list_minds");
      for (const f of folders) expect(probe2.joined).toContain(f.id);
      for (const dId of extraDocIds) expect(probe2.joined).toContain(dId);

      // Probe 3: Question + 100 Folders with 100-char names (+ 140 Docs in EN)
      await core.askAgent({
        pairingId: pairing.id,
        mindId: mind.id,
        ask: { kind: "question", text: language === "zh-CN" ? "总结要点" : "Summarize key points" },
        scope: allScope,
      });
      const probe3 = await readAllPages("probe3-q-100folders");
      expect(probe3.pages.length).toBeGreaterThan(1);
      expect(probe3.first.request).toContain(lookOnlyLead);
      expect(probe3.first.request.indexOf(lookOnlyLead)).toBeLessThan(
        probe3.first.request.indexOf(firstFolder.id),
      );
      expect(probe3.first.left).toContain("read_request");
      expect(probe3.first.left).not.toContain("read_mind");
      expect(probe3.first.request).not.toContain("read_mind");
      for (const f of folders) expect(probe3.joined).toContain(f.id);
      for (const dId of extraDocIds) expect(probe3.joined).toContain(dId);

      await agent.close();
    }
  });

  // Ruling A: no Tool ever returns over the bound, whatever its fixed part (40,000-byte fixed fields on every Tool shape + live oversized Folders in list_minds and oversized Note/Doc/Deck names).
  it("never returns over the bound for any Tool when its fixed part exceeds the bound", {
    timeout: 120_000,
  }, async () => {
    const monster = "北".repeat(15_000); // 45,000 UTF-8 bytes / 15,000 tokens
    // 1. Every Tool shape in AGENT_TOOLS fed a fixed part larger than DEFAULT_RESULT_BOUND stays inside bound.
    for (const tool of AGENT_TOOLS) {
      const sample: Record<string, unknown> = {
        tool,
        id: "11111111-1111-1111-1111-111111111111",
        mindId: "22222222-2222-2222-2222-222222222222",
        documentId: "33333333-3333-3333-3333-333333333333",
        title: monster,
        document: monster,
        folder: monster,
        request: monster,
        answer: monster,
        why: monster,
        status: "done",
        found: 7,
        after: "n:2026-11-30T00:00:00.000Z|cursor-id",
        next: "doc-next-cursor",
        nextFrom: 12345,
        requestId: "44444444-4444-4444-4444-444444444444",
        left: "Keep this cursor intact.",
        items: Array.from({ length: 400 }, (_, i) => ({
          id: `id-${i}`,
          name: `Folder-${i}-${"x".repeat(120)}`,
        })),
      };
      expect(resultFits(sample)).toBe(false);
      const bounded = ensureResultFits(sample);
      expect(resultFits(bounded), `ensureResultFits(${tool})`).toBe(true);
      expect(bounded.id).toBe(sample.id);
      expect(bounded.mindId).toBe(sample.mindId);
      expect(bounded.status).toBe("done");
      expect(bounded.found).toBe(7);
      expect(bounded.after).toBe(sample.after);
      expect(bounded.next).toBe(sample.next);
      expect(bounded.nextFrom).toBe(12345);
      expect(bounded.requestId).toBe(sample.requestId);
      expect(String(bounded.left)).toContain("Keep this cursor intact.");
      expect(String(bounded.left)).toContain("Shortened");
      expect(String(bounded.left)).toContain("title");
    }
    // Numeric `left` (check_mind_yourself / report_check) is never overwritten: notice goes in `more` or `next`.
    const numericLeftSample = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: monster,
      task: "task-1",
      sentences: [],
      left: 42,
    };
    const boundedCheck = ensureResultFits(numericLeftSample) as typeof numericLeftSample & {
      more?: string;
    };
    expect(resultFits(boundedCheck)).toBe(true);
    expect(boundedCheck.left).toBe(42);
    expect(boundedCheck.more).toContain("title");
    expect(boundedCheck.more).toContain("Shortened");

    // Cutting `sheets` on check_mind_yourself keeps existing `more`, names the cut field, and leaves
    // the rules whole.
    const checkWithSheets = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: "Workbook",
      task: "task-2",
      how: "Judge each sentence by its Passages.",
      sentences: [{ n: 1, text: "Revenue was 10." }],
      sheets: [monster],
      left: 5,
      more: "5 more sentences remain.",
    };
    const boundedCheckSheets = ensureResultFits(checkWithSheets);
    expect(resultFits(boundedCheckSheets)).toBe(true);
    expect(boundedCheckSheets.left).toBe(5);
    expect(boundedCheckSheets.how).toBe(checkWithSheets.how);
    expect(boundedCheckSheets.more).toContain("5 more sentences remain.");
    expect(boundedCheckSheets.more).toContain("Shortened");
    expect(boundedCheckSheets.more).toContain("sheets");

    // On report_check with a shared draw (numeric `left`, `sentences`, AND `next`), cut notice goes into `next`, never `more`.
    const reportWithDraw = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: "Workbook",
      marked: 1,
      unconfirmed: [],
      unreported: [],
      next: "More sentences follow.",
      task: "task-3",
      sentences: [{ n: 2, text: "Costs were 8." }],
      sheets: [monster],
      left: 5,
    };
    const boundedReport = ensureResultFits(reportWithDraw) as typeof reportWithDraw & {
      more?: string;
    };
    expect(resultFits(boundedReport)).toBe(true);
    expect(boundedReport.left).toBe(5);
    expect(boundedReport.more).toBeUndefined();
    expect(boundedReport.next).toContain("More sentences follow.");
    expect(boundedReport.next).toContain("Shortened");
    expect(boundedReport.next).toContain("sheets");

    // 2. Live list_minds with 100 long-named Chinese Folders (>35KB) never overflows the bound.
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Note.md", "Harbour cargo log.");
    const { core } = await startAgentsCore(replyingModel("ok"));
    await addAndProcess(core, [docPath]);
    for (let i = 0; i < 100; i++) {
      await core.createLibraryGroup({
        name: `超长文件夹名称${String(i).padStart(3, "0")}${"甲".repeat(88)}`,
        description: "Ops",
      });
    }
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const listMindsRes = await agent.callTool({ name: "list_minds", arguments: {} });
    expectWithinBound(listMindsRes, "rulingA:list_minds(100folders)");
    await agent.close();
  });

  // Small items: 1) again: true tracks sentences by sentence identity so deleting a sentence above never skips a shifted sentence; 2) boundary-length sentences (15,250–15,260 EN chars) never yield an empty sentences:[] page first, other than the rules alone, after which the next call gives the sentence.
  it("tracks again:true by sentence identity across deletions and never returns an empty part at boundary sentence lengths", {
    timeout: 180_000,
  }, async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Depot.md", minutes("en", 1, 2_000));
    const { core } = await startAgentsCore(replyingModel("ok"));
    const [doc] = await addAndProcess(core, [docPath]);
    const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
    if (doc) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    // 1. again: true with deletion above between pages: build 80 single-sentence paragraphs (~400 chars each, >32k total -> 2+ pages).
    const sentences80 = Array.from(
      { length: 80 },
      (_, i) =>
        `SentenceTag_${String(i + 1).padStart(3, "0")}: ${(SENTENCES.en[i % 5] ?? "").replace(/\.$/, "")}, ${"detail verified across quarterly depot audit records".repeat(6)}.`,
    );
    const made = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Again Shift",
          markdown: sentences80.join("\n\n"),
          folderId: folder.id,
        },
      }),
    );
    await removeCreatedTitle(core, made.mindId, "Again Shift");
    // First pass: judge all 80 sentences normally so they are checked.
    for (;;) {
      const page = structured<{
        task: string;
        sentences: { n: number; text: string }[];
        more?: string;
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }));
      if (page.sentences.length === 0) break;
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: made.mindId,
          task: page.task,
          results: page.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
        },
      });
      if (!page.more) break;
    }

    // Start again: true, judge page 1, then delete sentence #1 above the boundary!
    const p1 = structured<{
      task: string;
      sentences: { n: number; text: string }[];
      more?: string;
    }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: made.mindId, again: true },
      }),
    );
    expect(p1.sentences.length).toBeGreaterThan(0);
    expect(p1.more).toBeTruthy();
    const firstAfterBoundaryTag = `SentenceTag_${String(p1.sentences.length + 1).padStart(3, "0")}`;
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId: made.mindId,
        task: p1.task,
        results: p1.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
      },
    });
    // Delete sentence #1 (¶1) so the first sentence of page 2 shifts up by one index!
    const named = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: made.mindId,
        version: named.version,
        changes: [{ paragraph: "¶1", remove: true }],
      },
    });
    const p2 = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: made.mindId, again: true },
      }),
    );
    expect(p2.sentences.map((s) => s.text).join("\n")).toContain(firstAfterBoundaryTag);

    // 2. Boundary sentence lengths 15,250..15,260 never return an empty sentences: [] page while unchecked sentences remain.
    for (const len of [15_252, 15_253, 15_254, 15_255, 15_258]) {
      const boundarySentence = `${"Depot audit metric ".repeat(Math.ceil(len / 19)).slice(0, len - 1)}.`;
      const bNote = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: `Boundary ${len}`,
            markdown: `${boundarySentence}\n\nShort follow-up claim about 4,812 cartons.`,
            folderId: folder.id,
          },
        }),
      );
      await removeCreatedTitle(core, bNote.mindId, `Boundary ${len}`);
      const res = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: bNote.mindId },
      });
      expectWithinBound(res, `boundary:${len}`);
      const page = structured<{
        task: string;
        sentences: { n: number; text: string }[];
        more?: string;
      }>(res);
      // A sentence too long to come beside the rules comes on the next call, after them (#3948, #4339).
      const alone = page.sentences.length === 0 && page.more?.includes("too long to come with");
      const next = alone
        ? await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: bNote.mindId, task: page.task },
          })
        : res;
      if (alone) expectWithinBound(next, `boundary:${len}:next`);
      const given = structured<{ sentences: { n: number; text: string }[] }>(next);
      expect(given.sentences[0]?.text, `len=${len} must not return empty page`).toBe(
        boundarySentence,
      );
    }

    await agent.close();
  });

  // Item 1: Note names over the bound (9,000 Chinese / 60,000 English chars), alone and among other Notes,
  // never produce empty list_minds folders/minds or 1-char read_mind pages; full names stay readable via read_mind.
  it("lists and reads Notes with 9,000-char Chinese and 60,000-char English names at normal page sizes", {
    timeout: 180_000,
  }, async () => {
    for (const cfg of [
      {
        language: "zh-CN" as const,
        longTitle: `标题头${"北".repeat(8_994)}标题尾`,
        body: `${"北区仓库季度运营盘点记录显示吞吐量保持稳定增长，各班次记录清晰可核对。".repeat(360)}正文尾标`,
        minPageChars: 5_000,
        maxPages: 6,
      },
      {
        language: "en" as const,
        longTitle: `TITLEHEAD-${"LongTitleSegment".repeat(3_748)}-TITLETAIL`,
        body: `${"Quarterly harbour cargo tonnage and berth turnaround records stayed on schedule. ".repeat(320)}BODYTAIL`,
        minPageChars: 15_000,
        maxPages: 8,
      },
    ]) {
      const { core } = await startAgentsCore(replyingModel("ok"));
      if (cfg.language !== "en") await core.updateSettings({ user: { language: cfg.language } });
      // Build a 6-deep nested chain of 100-char Folders (>600-char path) to exercise Folder path clipping too.
      let folder = await core.createLibraryGroup({
        name:
          cfg.language === "zh-CN" ? `一级文件夹${"南".repeat(95)}` : `Level1_${"x".repeat(93)}`,
        description: "Ops",
      });
      const chainIds = [folder.id];
      for (let depth = 2; depth <= 6; depth++) {
        folder = await core.createLibraryGroup({
          name:
            cfg.language === "zh-CN"
              ? `第${depth}层${"北".repeat(96)}`
              : `Level${depth}_${"y".repeat(93)}`,
          description: "Ops",
          parentId: folder.id,
        });
        chainIds.push(folder.id);
      }
      // First check the oversized-name Note ALONE in its Folder.
      const aloneNote = await core.createMind({ title: cfg.longTitle, folderId: folder.id });
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: chainIds,
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const aloneListRaw = await agent.callTool({ name: "list_minds", arguments: {} });
      expectWithinBound(aloneListRaw, `${cfg.language}:list_minds(alone-long-title)`);
      const aloneList = structured<{
        folders: {
          id: string;
          name: string;
          path?: string;
          minds: { id: string; title: string }[];
        }[];
      }>(aloneListRaw);
      const deepest = aloneList.folders.find((f) => f.id === folder.id);
      expect(deepest?.minds.map((m) => m.id)).toContain(aloneNote.id);
      expect(deepest?.minds[0]?.title.length ?? 0).toBeLessThanOrEqual(201);
      expect(deepest?.path?.length ?? 0).toBeLessThanOrEqual(401);

      // Write substantial body into the Note and verify read_mind (plain & named) reads at normal page sizes.
      const namedBefore = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: aloneNote.id, named: true },
        }),
      );
      const half = Math.ceil(cfg.body.length / 2);
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: aloneNote.id,
            version: namedBefore.version,
            changes: [
              { paragraph: "¶0+", text: cfg.body.slice(0, half) },
              { paragraph: "¶+", text: cfg.body.slice(half) },
            ],
          },
        }),
      );
      for (const named of [false, true]) {
        let offset: number | null = 0;
        let joined = "";
        let pages = 0;
        let firstPageChars = 0;
        while (offset !== null) {
          const raw = await agent.callTool({
            name: "read_mind",
            arguments: { mindId: aloneNote.id, offset, ...(named && { named: true }) },
          });
          expectWithinBound(
            raw,
            `${cfg.language}:read_mind(long-title,named=${named},p${pages + 1})`,
          );
          const part = structured<{ title: string; markdown: string; nextOffset: number | null }>(
            raw,
          );
          expect(part.title.length).toBeLessThanOrEqual(201);
          if (pages === 0) firstPageChars = part.markdown.length;
          joined += part.markdown;
          offset = part.nextOffset;
          pages += 1;
          expect(pages).toBeLessThanOrEqual(cfg.maxPages);
        }
        expect(
          firstPageChars,
          `${cfg.language} named=${named} page 1 chars`,
        ).toBeGreaterThanOrEqual(named ? Math.min(cfg.minPageChars, half) : cfg.minPageChars);
        // Plain read_mind includes `# <full title>` in markdown so the full Note name stays readable across pages.
        if (!named) {
          expect(joined).toContain(cfg.longTitle.slice(0, 40));
          expect(joined).toContain(cfg.longTitle.slice(-40));
        }
        expect(joined).toContain(cfg.body.slice(-20));
      }

      // Now add sibling Notes alongside the oversized-name Note and verify list_minds lists ALL of them.
      const siblings: string[] = [aloneNote.id];
      for (let i = 0; i < 5; i++) {
        const s = await core.createMind({ title: `Sibling ${i + 1}`, folderId: folder.id });
        siblings.push(s.id);
      }
      const seen = new Set<string>();
      let after: string | undefined;
      for (let guard = 0; guard < 10; guard++) {
        const raw = await agent.callTool({
          name: "list_minds",
          arguments: after ? { after } : {},
        });
        expectWithinBound(raw, `${cfg.language}:list_minds(among-others,p${guard + 1})`);
        const data = structured<{
          folders: { minds: { id: string }[] }[];
          left?: string;
        }>(raw);
        for (const f of data.folders) for (const m of f.minds) seen.add(m.id);
        if (!data.left?.includes("after")) break;
        after = parseAfter(data.left);
      }
      for (const id of siblings) expect(seen.has(id), `listed ${id}`).toBe(true);
      await agent.close();
    }
  });

  // Items 2 & 3: read_request continuations derive from SQLite (survive app restart and 40 other pairings'
  // paged requests) and enforce the same live reach check on every page (unsharing a deck's Folder refuses page 2).
  it("serves read_request continuations across restart and 40 other paged requests, and refuses unshared deck continuations", {
    timeout: 180_000,
  }, async () => {
    const sources = await createSourceFolder();
    const deckPath = join(sources, "PilotDeck.pptx");
    await writeFile(deckPath, numberedDeck(2, "zh-CN"));
    const dataDir = await createTempDataFolder();
    const deckFiles = createNodeDeckFiles();
    const keychain = createMemoryKeychain();
    const boot = async () =>
      startCore(dataDir, {
        createChatModel: () => replyingModel("ok"),
        deckFiles,
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    const core1 = await boot();
    await core1.updateSettings({ user: { language: "zh-CN" } });
    const [deck] = await addAndProcess(core1, [deckPath]);
    if (!deck) throw new Error("Deck missing");
    const folder = await core1.createLibraryGroup({ name: "Pilot", description: "Pilot" });
    await core1.assignDocumentGroup(deck.id, folder.id);
    await core1.setAgentsEnabled(true);
    const connA = await core1.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const connB = await core1.connectAgent({
      name: "Codex",
      folderIds: [folder.id],
      propose: true,
    });

    const instEnd = "重启后仍可读的结尾标记";
    const shapeSecret = "机密幻灯片文本框内容尾标";
    const longInst = `${"请核对全部季度指标并保持版式统一。".repeat(520).slice(0, 8_920)}${instEnd}`;
    await core1.askAgent({
      pairingId: connA.pairing.id,
      mindId: null,
      ask: {
        kind: "deck-edit",
        documentId: deck.id,
        slide: 1,
        shapeId: "3",
        shapeName: "Summary Box",
        text: shapeSecret,
        instruction: longInst,
      },
    });
    const agentA1 = await connectLegacyAgent(connA.launch);
    const page1 = structured<{
      request: string;
      requestId?: string;
      nextFrom?: number;
      left?: string;
    }>(await agentA1.callTool({ name: "read_request", arguments: {} }));
    expect(page1.requestId).toBeTruthy();
    expect(page1.nextFrom).toBeTypeOf("number");
    expect(page1.request).not.toContain(instEnd);
    await agentA1.close();

    // 40 other paged requests from pairing B in between!
    const agentB = await connectLegacyAgent(connB.launch);
    for (let i = 0; i < 40; i++) {
      await core1.askAgent({
        pairingId: connB.pairing.id,
        mindId: null,
        ask: {
          kind: "deck-edit",
          documentId: deck.id,
          slide: 1,
          shapeId: "3",
          shapeName: "Summary Box",
          text: `Other ${i}`,
          instruction: `${"其他助手的长指令内容。".repeat(820)}#${i}`,
        },
      });
      const b1 = structured<{ requestId?: string; nextFrom?: number }>(
        await agentB.callTool({ name: "read_request", arguments: {} }),
      );
      expect(b1.requestId).toBeTruthy();
    }
    await agentB.close();

    // True app restart: close core1 and start a brand new core2 on the same SQLite dataDir!
    await core1.close();
    const core2 = await boot();
    const agentA2 = await connectLegacyAgent(connA.launch);

    // Continuation page 2 is still served exact after 40 other paged requests + restart!
    let nextFrom: number | undefined = page1.nextFrom;
    let rebuilt = page1.request;
    let pages = 1;
    while (nextFrom !== undefined && page1.requestId && pages < 8) {
      const nextRaw = await agentA2.callTool({
        name: "read_request",
        arguments: { requestId: page1.requestId, from: nextFrom },
      });
      expectWithinBound(nextRaw, `restart:p${pages + 1}`);
      const nextPage = structured<{ request: string; nextFrom?: number }>(nextRaw);
      rebuilt += nextPage.request;
      nextFrom = nextPage.nextFrom;
      pages += 1;
    }
    expect(nextFrom).toBeUndefined();
    expect(rebuilt).toContain(instEnd);
    expect(rebuilt).toContain(shapeSecret);

    // Item 3: Unsharing the deck's Folder refuses the continuation page (never leaks slide text!).
    await core2.updateAgent(connA.pairing.id, { folderIds: [] });
    const refusedRaw = await agentA2.callTool({
      name: "read_request",
      arguments: { requestId: page1.requestId, from: page1.nextFrom },
    });
    const refused = refusalText(refusedRaw);
    expect(refused).not.toContain(shapeSecret);
    expect(refused).not.toContain(instEnd);

    await agentA2.close();
    await core2.close();
  });

  // Item 5: again:true with two identical sentences on one page reports the omitted earlier copy in
  // unreported and never judges the later copy twice; a copy inserted above mid-pass is never marked done.
  it("reports omitted identical sentences in again:true and keeps copies inserted above mid-pass pending", {
    timeout: 180_000,
  }, async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Depot.md", minutes("en", 1, 2_000));
    const { core } = await startAgentsCore(replyingModel("ok"));
    const [doc] = await addAndProcess(core, [docPath]);
    const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops" });
    if (doc) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    // Scenario A: two identical sentences on one page.
    const dup = "South quay handled 18 cargo barges during March.";
    const noteA = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Duplicate Copies",
          markdown: `${dup}\n\n${dup}\n\nNorth crane opened in April.`,
          folderId: folder.id,
        },
      }),
    );
    await removeCreatedTitle(core, noteA.mindId, "Duplicate Copies");
    // Initial check marks all 3 sentences so every sentence carries a previous pass verdict.
    const initA = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteA.mindId } }),
    );
    expect(initA.sentences).toHaveLength(3);
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId: noteA.mindId,
        task: initA.task,
        results: initA.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
      },
    });

    // Start again:true; report ONLY the later identical copy (n=2) and n=3, omitting earlier copy n=1.
    const againA1 = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: noteA.mindId, again: true },
      }),
    );
    expect(againA1.sentences).toHaveLength(3);
    const repPartial = structured<{ marked: number; unreported: number[] }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteA.mindId,
          task: againA1.task,
          results: [
            { n: 2, verdict: "not found", cites: [] },
            { n: 3, verdict: "not found", cites: [] },
          ],
        },
      }),
    );
    expect(repPartial.unreported).toEqual([1]);

    // Next check_mind_yourself({ again: true }) must hand ONLY the omitted earlier copy (n=1), NOT n=2 again.
    const againA2 = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: noteA.mindId, again: true },
      }),
    );
    expect(againA2.sentences.map((s) => s.n)).toEqual([1]);
    const repRest = structured<{ marked: number; unreported: number[] }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteA.mindId,
          task: againA2.task,
          results: [{ n: 1, verdict: "not found", cites: [] }],
        },
      }),
    );
    expect(repRest.unreported).toEqual([]);

    // Scenario B: copy inserted above mid-pass during an overflowing again:true pass.
    const repeatedLine = `SharedMetric: ${(SENTENCES.en[0] ?? "").replace(/\.$/, "")}, ${"detail verified across quarterly depot audit records".repeat(6)}.`;
    const sentences80 = Array.from({ length: 80 }, (_, i) =>
      i === 0
        ? repeatedLine
        : `Row_${String(i + 1).padStart(3, "0")}: ${(SENTENCES.en[i % 5] ?? "").replace(/\.$/, "")}, ${"detail verified across quarterly depot audit records".repeat(6)}.`,
    );
    const noteB = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Inserted Copy Mid-Pass",
          markdown: sentences80.join("\n\n"),
          folderId: folder.id,
        },
      }),
    );
    await removeCreatedTitle(core, noteB.mindId, "Inserted Copy Mid-Pass");
    for (;;) {
      const p = structured<{
        task: string;
        sentences: { n: number }[];
        more?: string;
      }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: noteB.mindId } }),
      );
      if (p.sentences.length === 0) break;
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteB.mindId,
          task: p.task,
          results: p.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
        },
      });
      if (!p.more) break;
    }

    // Start again:true, finish page 1 (which includes repeatedLine), then insert an identical copy at ¶0+!
    const bp1 = structured<{ task: string; sentences: { n: number }[]; more?: string }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: noteB.mindId, again: true },
      }),
    );
    expect(bp1.more).toBeTruthy();
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId: noteB.mindId,
        task: bp1.task,
        results: bp1.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
      },
    });
    const namedB = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: noteB.mindId, named: true } }),
    );
    await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: noteB.mindId,
        version: namedB.version,
        changes: [{ paragraph: "¶0+", text: repeatedLine }],
      },
    });

    // Continue again:true to completion and assert the newly inserted copy (n=1) IS handed to be judged!
    const judgedLater: string[] = [];
    for (let guard = 0; guard < 10; guard++) {
      const bp = structured<{
        task: string;
        sentences: { n: number; text: string }[];
        more?: string;
      }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: noteB.mindId, again: true },
        }),
      );
      if (bp.sentences.length === 0) break;
      for (const s of bp.sentences) judgedLater.push(s.text);
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: noteB.mindId,
          task: bp.task,
          results: bp.sentences.map((s) => ({ n: s.n, verdict: "not found", cites: [] })),
        },
      });
      if (!bp.more) break;
    }
    expect(judgedLater).toContain(repeatedLine);

    await agent.close();
  });

  // protects=ensureResultFits honors bound even when protected fields alone overflow build(0, 0), preserving write identity/status; fails_when=fallback returns an oversized object or drops committed-write status
  // protects=a check or report result carrying workbook sheets is cut into its `more` or `next`, never its numeric `left`, and keeps `sheetsNext` even as a bare acknowledgement (#3974); fails_when=the cut notice lands in `left` as text, failing the Tool's output schema, or `sheetsNext` is dropped
  // protects=ensureResultFits never shortens a check's rules: it trims every other field around them, and when they can't fit whole it throws, which the call logs, rather than send part of them (#4339); fails_when=how is clipped to fit, beside long fields or alone
  it("never shortens a check's rules: trims all else, and throws rather than send part of them (#4339)", () => {
    const bound = resultBoundFor("antigravity");
    const rules = "Judge each sentence by its Passages and say which one it rests on.\n".repeat(80);
    const beside = ensureResultFits(
      {
        mindId: "22222222-2222-2222-2222-222222222222",
        title: "T".repeat(9_000),
        task: "task-r",
        how: rules,
        sentences: [{ n: 1, text: "Revenue was 10. ".repeat(400) }],
      },
      bound,
    );
    expect(resultFits(beside, bound)).toBe(true);
    expect(beside.how).toBe(rules);
    expect(beside.title.length).toBeLessThan(9_000);

    const whole = rulesText({
      given: false,
      folderId: "f",
      framed: false,
      sheets: false,
      notRead: false,
      rows: false,
    });
    expect(resultFits({ how: whole }, bound)).toBe(false);
    expect(() =>
      ensureResultFits(
        {
          mindId: "22222222-2222-2222-2222-222222222222",
          task: "task-w",
          how: whole,
          sentences: [1, 2, 3, 4, 5].map((n) => ({ n, text: `Sentence ${n}.` })),
        },
        bound,
      ),
    ).toThrow("doesn't fit its bound of 10000 bytes whole");

    // #4339 item 1: task and more share how's whole-or-refuse contract so a tight bound (1,700 B)
    // throws instead of stubbing task/more to "…" around a whole how.
    const tight = { tokens: 8_000, bytes: 1_700 };
    const partNearBound = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: "Short note",
      task: "33333333-3333-3333-3333-333333333333",
      how: "R".repeat(1_420),
      sentences: [],
      more: "Part 1 of 12 of the rules to judge the note’s sentences by. Call check_mind_yourself with this task for the next part before judging.",
    };
    expect(resultFits({ how: partNearBound.how }, tight)).toBe(true);
    expect(resultFits(partNearBound, tight)).toBe(false);
    expect(() => ensureResultFits(partNearBound, tight)).toThrow(
      "doesn't fit its bound of 1700 bytes whole",
    );
  });

  it("keeps sheetsNext and puts the cut notice in more or next when a check result with sheets is cut (#3974)", () => {
    const monster = "表".repeat(15_000);
    const direct = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: "Workbook",
      task: "task-d",
      how: "Judge each sentence by its Passages.",
      sentences: [{ n: 1, text: "Revenue was 10." }],
      sheets: [monster],
      sheetsNext: 7,
    };
    const boundedDirect = ensureResultFits(direct) as typeof direct & {
      more?: string;
      left?: unknown;
    };
    expect(resultFits(boundedDirect)).toBe(true);
    expect(boundedDirect.sheetsNext).toBe(7);
    expect(boundedDirect.left).toBeUndefined();
    expect(boundedDirect.more).toContain("Shortened");

    const report = {
      mindId: "22222222-2222-2222-2222-222222222222",
      title: monster,
      marked: 0,
      unconfirmed: [],
      unreported: [1],
      next: null,
    };
    const boundedReport = ensureResultFits(report) as typeof report & {
      next: string | null;
      left?: unknown;
    };
    expect(resultFits(boundedReport)).toBe(true);
    expect(boundedReport.left).toBeUndefined();
    expect(boundedReport.next).toContain("Shortened");

    const tight = { tokens: 60, bytes: 240 };
    const { how: _how, ...withoutRules } = direct;
    const acked = ensureResultFits(
      {
        ...withoutRules,
        extra: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, "v".repeat(20)])),
      },
      tight,
    ) as Record<string, unknown>;
    expect(resultFits(acked, tight)).toBe(true);
    expect(acked.sheetsNext).toBe(7);
    expect(acked.left).toBeUndefined();
  });

  // protects=check_mind_yourself and report_check results with a workbook's largest sheets stay within the bound, still give sentences, and name where the sheets left to read start (#3974); fails_when=sheets or the notes on sheets past the cap push a result over the bound, crowd out every sentence, or drop sheetsFrom
  it("fits check_mind_yourself results with a workbook's largest sheets, each naming the sheets left to read (#3974)", {
    timeout: 300_000,
  }, async () => {
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(sources, "Ref.md", "# Ref\n\nRevenue is 100.\n");
    const { core } = await startAgentsCore(checkingModel({}), {
      canvasFiles: createCanvasFiles(join(sources, "canvases")),
    });
    const [doc] = await addAndProcess(core, [docPath]);
    if (!doc) throw new Error("Missing Ref.md.");
    const folder = await core.createLibraryGroup({ name: "Books", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.updateSettings({ user: { checkAssistantWrites: false } });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    // Chinese rows past the longest sheet part, and 90 commentary sheets: most past the 4-part cap.
    const book = new WorkbookBuilder();
    const pl = book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Revenue")
      .number("B2", 100);
    for (let r = 3; r <= 6; r++) pl.text(`A${r}`, `损益说明 ${r}：${"损".repeat(4_500)}`);
    for (let s = 1; s <= 90; s++) {
      const sheet = book.sheet(`Notes ${s}`);
      for (let r = 1; r <= 12; r++) sheet.text(`A${r}`, `Note ${s}.${r}: ${"n".repeat(300)}`);
    }
    const bookPath = await writeSourceFile(sources, "Largest.xlsx", book.xlsx());
    const handed = structured<{ mindId: string }>(
      await agent.callTool({ name: "hand_over_file", arguments: { path: bookPath } }),
    );
    type Drawn = {
      task: string;
      how: string;
      sentences: { n: number; text: string }[];
      sheets?: string[];
      sheetsNext?: number;
    };
    const firstRes = await agent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId: handed.mindId },
    });
    expectWithinBound(firstRes, "check_mind_yourself(largest sheets)");
    const first = structured<Drawn>(firstRes);
    expect(first.sentences.length).toBeGreaterThan(0);
    expect(first.sheetsNext).toBeDefined();
    expect(first.how.split("\n")[0]).toContain(`sheetsFrom: ${first.sheetsNext}`);
    expect(first.how).toContain("more sheets have commentary rows not given");

    let cursor = first.sheetsNext;
    for (let part = 0; cursor !== undefined; part++) {
      expect(part).toBeLessThan(200);
      const partRes = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: handed.mindId, sheetsFrom: cursor },
      });
      expectWithinBound(partRes, "check_mind_yourself(sheetsFrom, largest sheets)");
      const given = structured<Drawn>(partRes);
      expect((given.sheets ?? []).length).toBeGreaterThan(0);
      if (given.sheetsNext !== undefined) {
        expect(given.sheetsNext).toBeGreaterThan(cursor);
        expect(given.how).toContain(`sheetsFrom: ${given.sheetsNext}`);
      }
      cursor = given.sheetsNext;
    }
    const reportRes = await agent.callTool({
      name: "report_check",
      arguments: {
        mindId: handed.mindId,
        task: first.task,
        results: first.sentences.map((s) => ({
          n: s.n,
          verdict: "nothing to check",
          explanation: "Label.",
        })),
      },
    });
    expectWithinBound(reportRes, "report_check(largest sheets)");
    expect(structured<{ unreported: number[] }>(reportRes).unreported).toEqual([]);
    await agent.close();
  });

  // protects=report_check's result carrying the next draw's sheets stays within the bound and names where the sheets left to read start (#3974); fails_when=a report drawing sheets goes over the bound or its next omits sheetsFrom
  it("fits report_check results that draw a workbook's largest sheets, naming the sheets left to read (#3974)", {
    timeout: 300_000,
  }, async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Revenue")
      .number("B2", 100);
    const bs = book
      .sheet("BS")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Cash")
      .number("B2", 200);
    for (let r = 3; r <= 11; r++) bs.text(`A${r}`, `资产负债说明 ${r}：${"资".repeat(4_500)}`);

    const sizes: { what: string; bytes: number; tokens: number }[] = [];
    const drawnSheets: { sheetsNext?: number; next?: string | null; sheets: number }[] = [];
    let runError: unknown = null;
    const measured = async (agent: Agent, name: string, args: Record<string, unknown>) => {
      const result = await called(agent, name, args);
      expect(result.refused, result.text).toBe(false);
      sizes.push({ what: name, bytes: result.bytes, tokens: resultSize(result.given).tokens });
      return result.given as Given & { sheets?: string[]; sheetsNext?: number };
    };
    const readParts = async (agent: Agent, mindId: string, from: number | undefined) => {
      for (let cursor = from; cursor !== undefined; ) {
        cursor = (await measured(agent, "check_mind_yourself", { mindId, sheetsFrom: cursor }))
          .sheetsNext;
      }
    };
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      try {
        let given = await measured(agent, "check_mind_yourself", { mindId });
        while ((given.sentences?.length ?? 0) > 0 && given.task) {
          await readParts(agent, mindId, given.sheetsNext);
          given = await measured(agent, "report_check", {
            mindId,
            task: given.task,
            results: (given.sentences ?? []).map((s) => ({
              n: s.n,
              verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
              explanation: "Read.",
            })),
          });
          if ((given.sheets ?? []).length > 0) {
            drawnSheets.push({
              sheetsNext: given.sheetsNext,
              next: given.next,
              sheets: given.sheets?.length ?? 0,
            });
          }
        }
      } catch (error) {
        runError = error;
      }
      return { kind: "finished", reply: "" };
    });
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: run.adapter },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Ref.md", "# Ref\n\nRevenue is 100.\n\nCash is 200.\n"),
    ]);
    if (!doc) throw new Error("Missing Ref.md.");
    const folder = await core.createLibraryGroup({ name: "Finance", description: "Reports." });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: false,
    });
    const [model] = await addAndProcess(core, [
      await writeSourceFile(sources, "Model.xlsx", book.xlsx()),
    ]);
    if (!model) throw new Error("Missing Model.xlsx.");
    await core.assignDocumentGroup(model.id, folder.id);
    const ends: unknown[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    try {
      expect(await core.checkItem({ item: { kind: "file", documentId: model.id } })).toMatchObject({
        kind: "own-ai",
      });
      await expect.poll(() => ends.length, { timeout: 120_000 }).toBeGreaterThan(0);
      if (runError) throw runError;
      expect(ends[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(drawnSheets.length).toBeGreaterThan(0);
      for (const drawn of drawnSheets) {
        expect(drawn.sheetsNext).toBeDefined();
        expect(drawn.next).toContain(`sheetsFrom: ${drawn.sheetsNext}`);
      }
      expect(Math.max(...sizes.map((each) => each.bytes))).toBeLessThanOrEqual(RESULT_BYTES);
      expect(Math.max(...sizes.map((each) => each.tokens))).toBeLessThanOrEqual(RESULT_TOKENS);
    } finally {
      await core.close();
    }
  });

  it("honors the bound in ensureResultFits even when protected fields exceed it", () => {
    const tight = { tokens: 40, bytes: 160 };
    const oversizedWrite = {
      mindId: "mind-ack-1",
      status: "applied",
      waiting: 0,
      version: "v2",
      left: "p".repeat(40_000),
      extra: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, "v".repeat(20)])),
    };
    const bounded = ensureResultFits(oversizedWrite, tight);
    expect(resultFits(bounded, tight)).toBe(true);
    expect(bounded.mindId).toBe("mind-ack-1");
    expect(bounded.status).toBe("applied");
    expect(typeof bounded.left).toBe("string");
    expect(bounded.left).toContain("Shortened");

    const oversizedProtectedDefault = {
      mindId: "mind-ack-2",
      status: "applied",
      waiting: 0,
      citations: [],
      left: "z".repeat(RESULT_BYTES + 4_000),
    };
    const boundedDefault = ensureResultFits(oversizedProtectedDefault, DEFAULT_RESULT_BOUND);
    expect(resultFits(boundedDefault, DEFAULT_RESULT_BOUND)).toBe(true);
    expect(boundedDefault.mindId).toBe("mind-ack-2");
    expect(boundedDefault.status).toBe("applied");
    expect(boundedDefault.left).toContain("Shortened");
    expect(boundedDefault.left).toContain("read_mind");
  });

  for (const named of [false, true]) {
    // protects=read_mind omits an oversized repeated pipe-table header instead of advancing nextOffset past unread table body text, and in a named read every later page of the table still starts with the table's own name (#3958); fails_when=continuation repeats a truncated header and skips body rows, or a page of the table's rows comes without its name
    it(`pages every body row when a pipe table header alone exceeds the result bound (named: ${named})`, {
      timeout: 60_000,
    }, async () => {
      const { core } = await startAgentsCore(replyingModel("ok"));
      const folder = await core.createLibraryGroup({ name: "Tables", description: "Tables" });
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);

      // 11,200-CJK-char pipe table header (~33,600 UTF-8 bytes) exceeds RESULT_BYTES (32,000) on its
      // own; enough body rows follow (total < MAX_CHANGE_CHARS = 20,000) so continuation pages begin
      // inside the table body (`offset > headerEnd`) and must omit the oversized repeated header.
      const wideHeader = `| HDR-START ${"表格列标题说明".repeat(800)} HDR-MID ${"表格列标题说明".repeat(800)} HDR-END | 值 |`;
      const sep = "| --- | --- |";
      const rows = [
        "| ROW-ALPHA-01 | 101 |",
        ...Array.from(
          { length: 75 },
          (_, i) =>
            `| 第${String(i + 2).padStart(3, "0")}行${"明细记录数据核对条目说明及季度复核备注".repeat(2)} | ${i + 200} |`,
        ),
        "| ROW-BETA-MID | 202 |",
        ...Array.from(
          { length: 75 },
          (_, i) =>
            `| 第${String(i + 80).padStart(3, "0")}行${"后续汇总指标核对说明及最终复核结论归档".repeat(2)} | ${i + 500} |`,
        ),
        "| ROW-OMEGA-LAST | 999 |",
      ];
      const mind = await core.createMind({ title: "Wide Table", folderId: folder.id });
      const first = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      const propRaw = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: first.version,
          changes: [{ paragraph: "¶0+", text: [wideHeader, sep, ...rows].join("\n") }],
        },
      });
      expect((propRaw as { isError?: boolean }).isError ?? false).toBe(false);

      let offset: number | null = 0;
      let combined = "";
      let pages = 0;
      let sawBodyContinuationPage = false;
      let tableName = "";
      const pagesNamed: string[] = [];
      while (offset !== null && pages < 30) {
        const raw = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, offset, named },
        });
        expectWithinBound(raw, `wide-table:p${pages + 1}`);
        const part = structured<{ markdown: string; nextOffset: number | null; left?: string }>(
          raw,
        );
        if (combined.includes("HDR-END") && !part.markdown.includes("HDR-START")) {
          sawBodyContinuationPage = true;
        }
        const [firstLine = ""] = part.markdown.split("\n");
        if (named && pages === 0) tableName = firstLine;
        else if (named) pagesNamed.push(firstLine);
        combined += part.markdown;
        if (part.nextOffset !== null) {
          expect(part.nextOffset).toBeGreaterThan(offset);
        }
        offset = part.nextOffset;
        pages += 1;
      }
      expect(offset).toBeNull();
      // A plain read gives the title a page of its own; a named one names no title here.
      expect(pages).toBeGreaterThanOrEqual(named ? 3 : 4);
      expect(sawBodyContinuationPage).toBe(true);
      for (const marker of [
        "HDR-START",
        "HDR-MID",
        "HDR-END",
        "ROW-ALPHA-01",
        "ROW-BETA-MID",
        "ROW-OMEGA-LAST",
      ]) {
        expect(combined).toContain(marker);
      }
      if (named) {
        expect(tableName).toMatch(/^¶\d+✓? \(table, \d+ rows\)$/);
        expect(pagesNamed).toEqual(pagesNamed.map(() => tableName));
      }
      await agent.close();
    });
  }

  for (const language of ["en", "zh-CN"] as const) {
    // protects=after a table edit, propose_changes' result fits the bound and its version and lastParagraph (a cell's name in a Note ending in a table) carry the next change with no reading between, and a named read of a table over several pages starts each page of its rows with the table's name and header and skips or repeats no name or row (#3958); fails_when=a write after a table edit needs a fresh read, words after the last cell go into it, a page of rows comes without the table's name, or a row or name is lost or doubled at a page edge
    it(`chains table edits on propose_changes' result and pages the table by its name (${language})`, {
      timeout: 120_000,
    }, async () => {
      const { core } = await startAgentsCore(replyingModel("ok"));
      const folder = await core.createLibraryGroup({ name: "Stores", description: "Stores" });
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const en = language === "en";
      const header = en ? "| Store | Region | Notes |" : "| 门店 | 区域 | 说明 |";
      const row = (i: number) => {
        const n = String(i).padStart(3, "0");
        return en
          ? `| Store-${n} | Region-${n} | Quarterly inventory check and staffing summary for location ${n} |`
          : `| 门店${n} | 区域${n} | 第${n}号门店季度库存盘点与人员配置情况汇总说明及复核备注，含排班与补货记录 |`;
      };
      const rows = Array.from({ length: 380 }, (_, i) => row(i + 1));
      const closing = en ? "Every store reports again in March." : "各门店三月再次汇报。";
      const mind = await core.createMind({ title: "Stores", folderId: folder.id });
      type Written = { status: string; version: string; lastParagraph: string | null };
      const write = async (version: string, changes: { paragraph: string; text: string }[]) => {
        const raw = await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: mind.id, version, changes },
        });
        expectWithinBound(raw, `table-chain:${language}`);
        const done = structured<Written>(raw);
        expect(done.status).toBe("applied");
        return done;
      };
      const numberOf = (name: string | null) => Number(name?.slice(1));

      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      const made = await write(read.version, [
        { paragraph: "¶0+", text: en ? "Store figures for the quarter." : "本季度各门店数据。" },
        {
          paragraph: "¶+",
          text: [header, "| --- | --- | --- |", ...rows.slice(0, 190)].join("\n"),
        },
      ]);
      expect(made.lastParagraph).toMatch(/^¶\d+$/);
      const grown = await write(made.version, [
        { paragraph: `${made.lastParagraph}+`, text: rows.slice(190).join("\n") },
      ]);
      expect(numberOf(grown.lastParagraph)).toBe(numberOf(made.lastParagraph) + 190 * 3);
      const closed = await write(grown.version, [
        { paragraph: `${grown.lastParagraph}+`, text: closing },
      ]);
      expect(numberOf(closed.lastParagraph)).toBe(numberOf(grown.lastParagraph) + 1);

      const pages: string[] = [];
      let offset: number | null = 0;
      while (offset !== null && pages.length < 40) {
        const raw = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, offset },
        });
        expectWithinBound(raw, `table-pages:${language}`);
        const part = structured<{ markdown: string; nextOffset: number | null }>(raw);
        pages.push(part.markdown);
        offset = part.nextOffset;
      }
      expect(offset).toBeNull();
      expect(pages.length).toBeGreaterThanOrEqual(3);
      const [opening = "", ...rest] = pages;
      const firstLines = opening.split("\n");
      const headerAt = firstLines.findIndex((line) => line.startsWith("|"));
      expect(headerAt).toBeGreaterThan(0);
      expect(firstLines[headerAt - 1]).toMatch(/^¶\d+✓? \(table, \d+ rows\)$/);
      const repeated = firstLines.slice(headerAt - 1, headerAt + 2);
      const ofRows = rest.filter((page) => page.includes("\n|"));
      expect(ofRows.length).toBeGreaterThanOrEqual(2);
      for (const page of ofRows) expect(page.split("\n").slice(0, 3)).toEqual(repeated);
      // A page of rows stands for the Note's text from the line break its rows follow.
      const combined = [
        opening,
        ...rest.map((page) =>
          ofRows.includes(page) ? `\n${page.split("\n").slice(3).join("\n")}` : page,
        ),
      ].join("");
      const names = [...combined.matchAll(/¶(\d+)/g)].map((match) => Number(match[1]));
      const firstName = names[0] ?? 0;
      expect(names).toEqual(names.map((_, at) => firstName + at));
      expect(names.at(-1)).toBe(numberOf(closed.lastParagraph));
      const unnamed = combined.replace(/¶\d+✓? ?/g, "").split("\n");
      expect(
        unnamed.filter(
          (line) => line.startsWith("|") && line !== header && line !== "| --- | --- | --- |",
        ),
      ).toEqual(rows);
      expect(unnamed.at(-1)).toBe(closing);
      expect(unnamed.at(-2)).toBe("");
      await agent.close();
    });
  }

  // protects=list_minds pages Canvases via after cursor instead of silently dropping them when Canvases exceed the bound (both all-folders and folder-paged paths); fails_when=Canvases are omitted with no left notice or unreachable via after
  it("pages omitted Canvases in list_minds across all-folders and folder-paged paths", {
    timeout: 120_000,
  }, async () => {
    const tempRoot = await createTempDataFolder();
    const canvasFiles = createCanvasFiles(join(tempRoot, "Canvases"));
    const { core } = await startAgentsCore(replyingModel("ok"), { canvasFiles });
    const folder = await core.createLibraryGroup({ name: "Boards", description: "Boards" });
    await core.setAgentsEnabled(true);

    // Publish 60 Canvases with 180-char CJK titles (~40 KB total > 32 KB bound) across 3 pairings.
    const expectedIds = new Set<string>();
    for (let p = 0; p < 3; p++) {
      const { launch } = await core.connectAgent({
        name: `Publisher ${p}`,
        folderIds: [folder.id],
        propose: true,
      });
      const pub = await connectLegacyAgent(launch);
      for (let i = 0; i < 20; i++) {
        const idx = p * 20 + i;
        const title = `交互页面${String(idx).padStart(2, "0")}_${"数据看板汇总分析明细记录".repeat(14)}`;
        const out = structured<{ canvasId: string }>(
          await pub.callTool({
            name: "publish_canvas",
            arguments: {
              title,
              html: `<!doctype html><title>C${idx}</title><body><p>Item ${idx}</p></body>`,
              folderId: folder.id,
            },
          }),
        );
        expectedIds.add(out.canvasId);
      }
      await pub.close();
    }
    expect(expectedIds.size).toBe(60);

    // Add 2 Notes so Notes and Documents fit on page 1 while Canvases overflow the bound.
    const note1 = await core.createMind({ title: "Note One", folderId: folder.id });
    const note2 = await core.createMind({ title: "Note Two", folderId: folder.id });

    const { launch: readerLaunch, pairing: readerPairing } = await core.connectAgent({
      name: "Reader",
      folderIds: [folder.id],
      propose: false,
    });
    const reader = await connectLegacyAgent(readerLaunch);

    const drainListMinds = async (label: string) => {
      const seenCanvases = new Set<string>();
      const seenNotes = new Set<string>();
      const queue: (string | undefined)[] = [undefined];
      const visitedCursors = new Set<string>();
      let calls = 0;
      while (queue.length > 0 && calls < 40) {
        const cursor = queue.shift();
        const raw = await reader.callTool({
          name: "list_minds",
          arguments: cursor === undefined ? {} : { after: cursor },
        });
        expectWithinBound(raw, `${label}:${calls + 1}`);
        const page = structured<{
          folders: { id: string; minds: { id: string }[]; canvases?: { id: string }[] }[];
          left?: string;
        }>(raw);
        for (const f of page.folders) {
          for (const m of f.minds) seenNotes.add(m.id);
          for (const c of f.canvases ?? []) seenCanvases.add(c.id);
        }
        if (calls === 0) {
          expect(page.left).toBeTruthy();
          if (label === "all-folders") expect(page.left).toMatch(/Canvas/i);
        }
        for (const match of (page.left ?? "").matchAll(/after [“"]([^”"]+)[”"]/g)) {
          const next = match[1];
          if (next && !visitedCursors.has(next)) {
            visitedCursors.add(next);
            queue.push(next);
          }
        }
        calls += 1;
      }
      return { seenCanvases, seenNotes };
    };

    // Path 1: allFoldersFit = true (c: cursor).
    const allFoldersRes = await drainListMinds("all-folders");
    expect(allFoldersRes.seenNotes.has(note1.id)).toBe(true);
    expect(allFoldersRes.seenNotes.has(note2.id)).toBe(true);
    expect(allFoldersRes.seenCanvases.size).toBe(60);
    for (const id of expectedIds) expect(allFoldersRes.seenCanvases.has(id)).toBe(true);

    // Path 2: add 95 long-named CJK Folders (<=100 chars each, >32 KB total) so allFoldersFit = false (f: / fc: folder-paged path).
    const extraFolderIds: string[] = [];
    for (let i = 0; i < 95; i++) {
      const extra = await core.createLibraryGroup({
        name: `额外分组${String(i).padStart(2, "0")}_${"季度运营复盘归档文件夹名称".repeat(7)}`,
        description: "Extra",
      });
      extraFolderIds.push(extra.id);
    }
    await core.updateAgent(readerPairing.id, { folderIds: [folder.id, ...extraFolderIds] });
    const folderPagedRes = await drainListMinds("folder-paged");
    expect(folderPagedRes.seenNotes.has(note1.id)).toBe(true);
    expect(folderPagedRes.seenNotes.has(note2.id)).toBe(true);
    expect(folderPagedRes.seenCanvases.size).toBe(60);
    for (const id of expectedIds) expect(folderPagedRes.seenCanvases.has(id)).toBe(true);

    await reader.close();
  });

  // protects=#3961's report lines (each sentence whose evidence couldn't be kept, the numbers not in the check) stay within the bound at report_check's largest input; fails_when=a report of 2,000 results, a page of 100 or more with unkept evidence on a long-named Document, sends more than the bound
  it("keeps report_check within the bound when every result's evidence can't be kept and most numbers aren't in the check (EN & ZH)", {
    timeout: 180_000,
  }, async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const sources = await createSourceFolder();
      const fileName =
        language === "en"
          ? `${"Northern depot quarterly freight and cold-store audit ledger ".repeat(3).trim()}.md`
          : `${"北区仓库季度货运与冷库审计台账".repeat(4)}.md`;
      const fact =
        language === "en"
          ? "The northern depot shipped 4,812 cartons in the third quarter."
          : "北区仓库第三季度发出四千八百一十二箱货物。";
      const docPath = await writeSourceFile(sources, fileName, fact);
      const { core, dataDir } = await startAgentsCore(
        checkingModel({}, []),
        {},
        { modelSetUp: false },
      );
      try {
        if (language !== "en") await core.updateSettings({ user: { language } });
        const [doc] = await addAndProcess(core, [docPath]);
        if (!doc) throw new Error("Document missing.");
        const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
        await core.assignDocumentGroup(doc.id, folder.id);
        await core.setAgentsEnabled(true);
        const { launch } = await core.connectAgent({
          name: "Claude Code",
          folderIds: [folder.id],
          propose: true,
        });
        // Every result's evidence is refused where it is kept, so each lands Not checked with a line.
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          db.run(
            `CREATE TRIGGER refuse_kept_evidence BEFORE INSERT ON retained_versions
             WHEN NEW.document_id = '${doc.id}'
             BEGIN
               SELECT RAISE(ABORT, 'refused');
             END`,
          );
        } finally {
          db.close();
        }
        const agent = await connectLegacyAgent(launch);
        try {
          const lines = Array.from({ length: 150 }, (_, i) =>
            language === "en"
              ? `Finding ${i + 1}: the northern depot shipped 4,812 cartons in the third quarter.`
              : `第${i + 1}条发现：北区仓库第三季度发出四千八百一十二箱货物。`,
          );
          const made = structured<{ mindId: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: { title: "Audit", markdown: lines.join("\n\n"), folderId: folder.id },
            }),
          );
          const given = structured<{ task: string; sentences: { n: number }[]; more?: string }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: made.mindId },
            }),
          );
          expect(given.sentences.length).toBeGreaterThanOrEqual(100);
          const { passages } = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: fact } }),
          );
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: fact }] },
            }),
          );
          const cite = citations[0]?.cite;
          if (!cite) throw new Error("Citation missing.");
          const results = [
            ...given.sentences.map(({ n }) => n),
            ...Array.from({ length: 2_000 - given.sentences.length }, (_, i) => 10_001 + i),
          ].map((n) => ({ n, verdict: "supported", cites: [cite] }));
          const res = await agent.callTool({
            name: "report_check",
            arguments: { mindId: made.mindId, task: given.task, results },
          });
          expectWithinBound(res, `${language}:report_check:evidence-unkept`);
          const rep = structured<{ marked: number; next: string | null }>(res);
          expect(rep.marked).toBe(given.sentences.length);
          const said = rep.next ?? "";
          const wordsBefore = (
            key: Parameters<typeof translate>[1],
            params: Record<string, string>,
          ) => translate(language, key, params).split("\u0000")[0] ?? "";
          expect(
            said.startsWith(
              wordsBefore("agents.check.evidenceUnkept.ended", {
                n: String(given.sentences[0]?.n),
                cite: "\u0000",
              }),
            ),
            said.slice(0, 400),
          ).toBe(true);
          expect(said).toContain(wordsBefore("agents.check.reportLeft", { count: "\u0000" }));
        } finally {
          await agent.close();
        }
      } finally {
        await core.close();
      }
    }
  });
});
