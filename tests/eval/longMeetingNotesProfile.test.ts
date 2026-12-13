import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { LongMeetingNotesReport } from "../../eval/ownAiLive/longMeetingNotes";
import {
  longMeetingTranscript,
  WORDS_PER_MINUTE,
} from "../../eval/ownAiLive/longMeetingTranscript";
import { summarizeWireToolResults } from "../../eval/ownAiLive/meetingNotesTurn";
import { toolResultLooksCut } from "../../eval/ownAiLive/resultLimitProbeCases";

const REPO_ROOT = resolve(__dirname, "../..");
const createdDirs: string[] = [];

afterEach(async () => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function runDryProfile(program: "claude-code" | "antigravity") {
  const dir = await mkdtemp(join(tmpdir(), `long-meeting-eval-${program}-`));
  createdDirs.push(dir);
  const outMd = join(dir, "report.md");
  const res = spawnSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--import",
      "./eval/ownAiLive/tsLoader.mjs",
      "eval/ownAiLive/profile.ts",
      "--program",
      program,
      "--shapes",
      "long-meeting-notes",
      "--dry-run",
      "--out",
      outMd,
    ],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 240_000 },
  );
  const outJson = join(dir, "report.json");
  const raw = await readFile(outJson, "utf8").catch(() => {
    throw new Error(`No ${outJson} (status=${res.status}):\n${res.stdout}\n${res.stderr}`);
  });
  return {
    status: res.status,
    output: `${res.stdout}\n${res.stderr}`,
    report: JSON.parse(raw) as LongMeetingNotesReport,
    markdown: await readFile(outMd, "utf8"),
  };
}

describe("the long meeting's speech (#4341)", () => {
  test.each([10, 30, 60])(
    "a %i-minute meeting has that much speech, a fact in each third",
    (minutes) => {
      const transcript = longMeetingTranscript(minutes);
      expect(Math.abs(transcript.words - minutes * WORDS_PER_MINUTE)).toBeLessThan(40);
      expect(transcript).toEqual(longMeetingTranscript(minutes));
      const sentences = transcript.lines.flatMap((line) => line.split(/(?<=[.!?])\s+/));
      expect(new Set(sentences).size).toBe(sentences.length);
      for (const fact of transcript.facts) {
        expect(Math.floor((fact.lineIndex * 3) / transcript.lines.length)).toBe(fact.third);
        expect(transcript.lines[fact.lineIndex]).toBe(fact.text);
        expect(fact.lineIndex % 2).toBe(fact.side === "me" ? 0 : 1);
        for (const phrase of fact.keyPhrases) {
          const saying = transcript.lines.filter((line) => line.includes(phrase));
          expect(saying).toEqual([fact.text]);
        }
      }
    },
  );
});

describe("a tool result that came back cut (#4341)", () => {
  test("is told by the program's notice or by JSON that no longer parses", () => {
    expect(toolResultLooksCut('{"passages":[{"text":"whole"}],"next":null}')).toBe(false);
    expect(toolResultLooksCut("No Passages found.")).toBe(false);
    expect(toolResultLooksCut('{"passages":[{"text":"half')).toBe(true);
    expect(toolResultLooksCut("Output too large (120KB). Full output saved to: <path>")).toBe(true);
    expect(
      toolResultLooksCut(
        'The tool\'s output was truncated due to being too long. Full output saved to <path>\n\n{"passages":[',
      ),
    ).toBe(true);
    expect(
      toolResultLooksCut(
        "Error: MCP tool response (31000 tokens) exceeds maximum allowed tokens (25000).",
      ),
    ).toBe(true);
  });

  test("is counted once per tool call from either program's wire", () => {
    const results = summarizeWireToolResults([
      { kind: "tool_call", toolCallId: "a" },
      {
        kind: "tool_call_update",
        toolCallId: "a",
        output: { content: [{ type: "content", content: { type: "text", text: '{"ok":true}' } }] },
      },
      {
        kind: "tool_call_update",
        toolCallId: "b",
        output: { rawOutput: 'The output was truncated.\n{"passages":[' },
      },
      { kind: "claude.toolResult", toolCallId: "c", output: { content: '{"next":null}' } },
      {
        kind: "claude.toolResult",
        toolCallId: "d",
        output: { content: [{ type: "text", text: '{"pas' }] },
      },
    ]);
    expect(results).toEqual({ seen: 4, cut: 2, cutToolCallIds: ["b", "d"] });
  });
});

describe("eval:live:profile --shapes long-meeting-notes (#4341)", () => {
  test("writes notes on 10-, 30- and 60-minute meetings with the Claude Code stand-in, no network", async () => {
    const { status, output, report, markdown } = await runDryProfile("claude-code");
    expect(status, output).toBe(0);
    expect(report.dryRun).toBe(true);
    expect(report.runs.map((run) => run.minutes)).toEqual([10, 30, 60]);
    for (const run of report.runs) {
      expect(run.errors).toEqual([]);
      expect(run.missingLines).toBe(0);
      expect(run.transcriptLines).toBe(longMeetingTranscript(run.minutes).lines.length);
      expect(run.citationsByThird.every((count) => count > 0)).toBe(true);
      expect(run.citesLastThird).toBe(true);
      expect(run.toolResultsCut).toBe(0);
      expect(run.modelRequests).toBeGreaterThan(0);
    }
    const [ten, thirty, sixty] = report.runs;
    expect(ten?.preloaded).toBe(true);
    expect(ten?.readCalls).toBe(0);
    expect(thirty?.preloaded).toBe(false);
    expect(sixty?.preloaded).toBe(false);
    expect(sixty?.readCalls).toBeGreaterThan(0);
    expect(markdown).toContain("| 60 min | 386 / 8689 |");
  }, 300_000);

  test("reads the Transcript in parts under Antigravity's smaller result bound", async () => {
    const { status, output, report } = await runDryProfile("antigravity");
    expect(status, output).toBe(0);
    for (const run of report.runs) {
      expect(run.errors).toEqual([]);
      expect(run.preloaded).toBe(false);
      expect(run.citesLastThird).toBe(true);
    }
    const reads = report.runs.map((run) => run.readCalls);
    expect(reads[0]).toBeGreaterThan(1);
    expect(reads[1]).toBeGreaterThan(reads[0] ?? 0);
    expect(reads[2]).toBeGreaterThan(reads[1] ?? 0);
  }, 300_000);
});
