import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CUT_SEGMENTS,
  compressIdleSpans,
  cutLanguageTake,
  resolveCutPlan,
} from "../../e2e/demo/cutFilm.mjs";
import {
  parseStreamEvents,
  renderTerminalPng,
  TERMINAL_HEIGHT,
  TERMINAL_WIDTH,
  terminalStateAt,
} from "../../e2e/demo/terminalPane.mjs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const FULL_AGENT_TAKE = {
  language: "en",
  outcome: "exported",
  started: 1_000_000,
  marks: {
    "turn-1": 2.0,
    "turn-1-end": 28.0,
    reach: 29.5,
    opened: 30.8,
    "side-end": 32.6,
    "main-start": 33.2,
    "check-reach": 34.2,
    "check-click": 35.0,
    "check-wait": 35.4,
    "check-done": 52.0,
    "mark-reach": 53.2,
    "mark-click": 54.0,
    "card-open": 54.5,
    "source-reach": 57.0,
    "source-click": 57.8,
    "source-ready": 58.6,
    "source-open": 58.6,
    "return-reach": 61.0,
    returned: 62.1,
    "fix-reach": 63.0,
    "fix-click": 63.8,
    "fix-wait": 64.3,
    fixed: 78.0,
    "recheck-reach": 79.4,
    "recheck-click": 80.0,
    "recheck-wait": 80.4,
    "recheck-done": 88.0,
    "export-reach": 89.5,
    "export-menu": 90.4,
    "export-docx": 91.3,
    exported: 92.1,
    end: 94.5,
  },
};

const FULL_MEETING_TAKE = {
  language: "en",
  outcome: "notes written, quote opened",
  started: 2_000_000,
  marks: {
    plus: 1.2,
    record: 2.4,
    recording: 3.1,
    "to-transcript": 5.1,
    transcript: 6.0,
    "transcript-shown": 14.0,
    "to-notes": 16.4,
    notes: 17.2,
    "to-stop": 17.8,
    stop: 18.6,
    ready: 24.0,
    ask: 25.2,
    asked: 25.9,
    cited: 42.0,
    quote: 43.0,
    "quote-card": 43.9,
    end: 46.7,
  },
};

describe("README film terminal pane", () => {
  it("keeps only tool and text lines that appeared in turn-1.stream.jsonl", () => {
    const jsonl = [
      JSON.stringify({ type: "system", subtype: "init" }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "mcp__incarnamind__search" }] },
      }),
      "not valid json",
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", content: "ignored tool output" }] },
      }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "mcp__incarnamind__create_mind" }] },
      }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "Drafted the credit memo." }] },
      }),
    ].join("\n");
    const times = [0.1, 1.2, 1.5, 2.0, 3.4, 5.1];

    const events = parseStreamEvents(jsonl, times);
    expect(events).toEqual([
      { at: 1.2, kind: "tool", text: "search" },
      { at: 3.4, kind: "tool", text: "create_mind" },
      { at: 5.1, kind: "text", text: "Drafted the credit memo." },
    ]);

    const early = terminalStateAt("Write a memo.", events, 2.0, { promptDuration: 1.0 });
    expect(early.typing).toBe(false);
    expect(early.lines).toEqual([{ kind: "tool", text: "search" }]);

    const end = terminalStateAt("Write a memo.", events, 6.0, { promptDuration: 1.0 });
    expect(end.elapsedLabel).toBe("6 s");
    expect(end.lines).toEqual([
      { kind: "tool", text: "search" },
      { kind: "tool", text: "create_mind" },
      { kind: "text", text: "Drafted the credit memo." },
    ]);
  });

  it("renders a crisp 960 x 1080 PNG in both English and Chinese", () => {
    for (const [prompt, reply] of [
      [
        "In IncarnaMind, write a credit memo on Northwind Retail from my files.",
        "I drafted the credit memo with a leverage chart.",
      ],
      [
        "请在 IncarnaMind 里根据我的文件写一份关于 Northwind Retail 的信贷备忘录。",
        "已在 Northwind Retail 文件夹中起草信贷备忘录。",
      ],
    ] as const) {
      const state = terminalStateAt(
        prompt,
        [
          { at: 1.0, kind: "tool", text: "search" },
          { at: 2.5, kind: "tool", text: "create_mind" },
          { at: 4.0, kind: "text", text: reply },
        ],
        4.5,
      );
      const png = renderTerminalPng(state);
      expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
      expect(png.readUInt32BE(16)).toBe(TERMINAL_WIDTH);
      expect(png.readUInt32BE(20)).toBe(TERMINAL_HEIGHT);
    }
  });
});

describe("README film cut plan", () => {
  it("compresses long idle waits between stream events without losing activity", () => {
    const spans = compressIdleSpans(0, 30, [2, 18, 25], {
      maxGapSeconds: 1.1,
      keepGapSeconds: 0.65,
    });
    const total = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
    expect(total).toBeLessThan(5);
    expect(spans[0]?.[0]).toBe(0);
    expect(spans.at(-1)?.[1]).toBe(30);
  });

  it("resolves every cut in CUT_SEGMENTS into a ~45s plan with one framing per stretch", () => {
    const streamEvents = [
      { at: 1.5, kind: "tool" as const, text: "search" },
      { at: 10.0, kind: "tool" as const, text: "read_passages" },
      { at: 20.0, kind: "tool" as const, text: "create_mind" },
      { at: 25.5, kind: "text" as const, text: "Done." },
    ];

    const plan = resolveCutPlan(FULL_AGENT_TAKE, FULL_MEETING_TAKE, streamEvents);
    expect(plan.segments).toHaveLength(CUT_SEGMENTS.length);
    expect(plan.segments.slice(0, 2).every((s) => s.framing === "side-by-side")).toBe(true);
    expect(plan.segments.slice(2).every((s) => s.framing === "app-alone")).toBe(true);
    expect(plan.totalSeconds).toBeGreaterThan(35);
    expect(plan.totalSeconds).toBeLessThan(55);

    // Absent meetingTake stays intentionally supported.
    const agentOnly = resolveCutPlan(FULL_AGENT_TAKE, null, streamEvents);
    expect(agentOnly.segments.every((s) => s.part !== "meeting")).toBe(true);
  });

  it("rejects incomplete takes and names the missing mark or unexpected outcome", () => {
    expect(() =>
      resolveCutPlan({ ...FULL_AGENT_TAKE, outcome: "checked, nothing marked" }, null),
    ).toThrow(/checked, nothing marked/);

    const { exported: _drop, ...missingExport } = FULL_AGENT_TAKE.marks;
    expect(() => resolveCutPlan({ ...FULL_AGENT_TAKE, marks: missingExport }, null)).toThrow(
      /exported/,
    );
  });

  it("fails naming the recording when a planned source has no frames", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cutfilm-empty-"));
    try {
      await mkdir(join(dir, "agent", "app-side"), { recursive: true });
      await mkdir(join(dir, "agent", "app-main"), { recursive: true });
      await writeFile(join(dir, "agent", "take.json"), JSON.stringify(FULL_AGENT_TAKE));
      await writeFile(
        join(dir, "agent", "app-side", "frames.json"),
        JSON.stringify([{ file: "000000.jpg", at: 1_002_000 }]),
      );
      await writeFile(join(dir, "agent", "app-main", "frames.json"), JSON.stringify([]));
      await expect(cutLanguageTake({ takeDir: dir })).rejects.toThrow(/agent-main/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
