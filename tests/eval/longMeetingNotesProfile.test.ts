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

async function runDryProfile(
  program: "claude-code" | "antigravity",
  minutes?: string,
  files = false,
) {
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
      ...(files ? ["--conversation-files"] : []),
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 240_000,
      env: { ...process.env, ...(minutes !== undefined && { EVAL_LONG_MEETING_MINUTES: minutes }) },
    },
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
  test("a one-minute meeting still holds each fact in a third of its own", () => {
    const transcript = longMeetingTranscript(1);
    expect(new Set(transcript.facts.map((fact) => fact.lineIndex)).size).toBe(3);
    for (const fact of transcript.facts) {
      expect(Math.floor((fact.lineIndex * 3) / transcript.lines.length)).toBe(fact.third);
      expect(transcript.lines[fact.lineIndex]).toBe(fact.text);
      expect(fact.lineIndex % 2).toBe(fact.side === "me" ? 0 : 1);
    }
  });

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
    expect(toolResultLooksCut("Refused: {mindId} is not a Note shared with you.")).toBe(false);
  });

  test("is counted once per tool call from each program's wire", () => {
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
      {
        kind: "codex.toolResult",
        toolCallId: "e",
        output: { content: [{ type: "text", text: '{"ok":1}' }] },
      },
      {
        kind: "codex.toolResult",
        toolCallId: "f",
        output: { content: [{ type: "text", text: '{"passages":[' }] },
      },
    ]);
    expect(results).toEqual({ seen: 6, cut: 3, cutToolCallIds: ["b", "d", "f"] });
  });
});

describe("eval:live:profile --shapes long-meeting-notes (#4341)", () => {
  test.each([false, true])(
    "writes notes on 10-, 30- and 60-minute meetings with the Claude Code stand-in, no network (conversation files: %s)",
    async (files) => {
      const { status, output, report, markdown } = await runDryProfile(
        "claude-code",
        undefined,
        files,
      );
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
      for (const run of report.runs) {
        expect(run.preloaded).toBe(true);
        expect(run.readCalls).toBe(0);
      }
      expect(report.runs[2]?.preloadedBytes).toBeLessThanOrEqual(288_000);
      expect(markdown).toContain("| 60 min | 386 / 8689 |");
    },
    300_000,
  );

  test.each([false, true])(
    "puts each Transcript in Antigravity's request, the 60-minute one under 120,000 bytes (conversation files: %s)",
    async (files) => {
      const { status, output, report } = await runDryProfile("antigravity", undefined, files);
      expect(status, output).toBe(0);
      for (const run of report.runs) {
        expect(run.errors).toEqual([]);
        expect(run.preloaded).toBe(true);
        expect(run.readCalls).toBe(0);
        expect(run.citesLastThird).toBe(true);
        expect(run.requestBytes ?? Number.POSITIVE_INFINITY).toBeLessThan(160_000);
      }
      expect(report.runs[2]?.preloadedBytes).toBeLessThanOrEqual(120_000);
    },
    300_000,
  );

  test.each([false, true])(
    "runs a length asked twice in folders of its own, a one-minute meeting with its three facts (conversation files: %s)",
    async (files) => {
      const { status, output, report } = await runDryProfile("claude-code", "1,1", files);
      expect(status, output).toBe(0);
      expect(report.runs.map((run) => run.minutes)).toEqual([1, 1]);
      for (const run of report.runs) {
        expect(run.errors).toEqual([]);
        expect(run.missingLines).toBe(0);
        expect(run.citationsByThird.every((count) => count > 0)).toBe(true);
      }
    },
    300_000,
  );
});
