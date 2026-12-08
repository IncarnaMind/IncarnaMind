import { describe, expect, it } from "vitest";
import {
  buildRequestProfile,
  renderProfileMarkdown,
  type TraceEvent,
  type WireEvent,
} from "../../eval/ownAiLive/stretches";

describe("per-stretch ACP request profiler (#4213)", () => {
  it("partitions a Note turn with startup, model turns, ask, tool, Note write, streamed text, and end to 100%", () => {
    const t0 = 1_700_000_000_000;
    const wire: WireEvent[] = [
      { tsMs: t0 + 100, kind: "proc.spawn" },
      { tsMs: t0 + 150, direction: "client->agent", kind: "request:initialize", id: 1 },
      { tsMs: t0 + 350, direction: "agent->client", kind: "response:initialize", id: 1 },
      { tsMs: t0 + 360, direction: "client->agent", kind: "request:session/new", id: 2 },
      { tsMs: t0 + 660, direction: "agent->client", kind: "response:session/new", id: 2 },
      {
        tsMs: t0 + 700,
        direction: "client->agent",
        kind: "request:session/prompt",
        id: 3,
        promptBytes: 2400,
      },
      // Model turn 1: thinks, then asks permission for read_passages
      { tsMs: t0 + 1200, direction: "agent->client", kind: "agent_thought_chunk", chars: 40 },
      {
        tsMs: t0 + 2700,
        direction: "agent->client",
        kind: "request_permission",
        id: 901,
        toolCallId: "tc-1",
        title: "Run mcp_incarnamind_note_read_passages",
      },
      {
        tsMs: t0 + 2760,
        direction: "client->agent",
        kind: "request_permission:response",
        id: 901,
        optionId: "allow-once",
      },
      {
        tsMs: t0 + 2780,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-1",
        name: "mcp_incarnamind_note_read_passages",
        status: "in_progress",
      },
      {
        tsMs: t0 + 2860,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
      },
      // Model turn 2: calls propose_changes
      {
        tsMs: t0 + 5860,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-2",
        name: "mcp_incarnamind_note_propose_changes",
        status: "in_progress",
        hasInput: true,
        inputBytes: 720,
      },
      {
        tsMs: t0 + 5960,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-2",
        status: "completed",
      },
      // Model turn 3: streams final reply across multiple chunks
      { tsMs: t0 + 7460, direction: "agent->client", kind: "agent_message_chunk", chars: 18 },
      { tsMs: t0 + 7660, direction: "agent->client", kind: "agent_message_chunk", chars: 24 },
      {
        tsMs: t0 + 7700,
        direction: "agent->client",
        kind: "response:session/prompt",
        id: 3,
        stopReason: "end_turn",
      },
    ];
    const trace: TraceEvent[] = [
      {
        at: new Date(t0 + 2790).toISOString(),
        elapsedMs: 2790,
        event: "tool.start",
        data: { id: 1, name: "read_passages" },
      },
      {
        at: new Date(t0 + 2830).toISOString(),
        elapsedMs: 2830,
        event: "tool.end",
        data: { id: 1, name: "read_passages", ok: true, durationMs: 40, resultBytes: 1800 },
      },
      {
        at: new Date(t0 + 5875).toISOString(),
        elapsedMs: 5875,
        event: "tool.start",
        data: { id: 2, name: "propose_changes" },
      },
      {
        at: new Date(t0 + 5935).toISOString(),
        elapsedMs: 5935,
        event: "tool.end",
        data: { id: 2, name: "propose_changes", ok: true, durationMs: 60, resultBytes: 240 },
      },
    ];

    const profile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "summary",
      label: "2: 3-point summary -> Note",
      startedAtMs: t0,
      finishedAtMs: t0 + 7740,
      firstWordsMs: 7470,
      landedResultMs: 5935,
      wireEvents: wire,
      traceEvents: trace,
      noteSummary: "yes",
      checkCounts: null,
      errors: [],
    });

    expect(profile.sumMs).toBe(profile.totalMs);
    expect(profile.accountedPct).toBe(100);
    expect(profile.resultOnScreenMs).toBe(5935);
    expect(profile.totals.startupMs).toBe(700);
    expect(profile.totals.modelTurns).toBe(3);
    expect(profile.totals.modelMs).toBe(2000 + 3000 + 1500);
    expect(profile.totals.asks).toBe(1);
    expect(profile.totals.askMs).toBe(60);
    expect(profile.totals.tools).toBe(1);
    expect(profile.totals.writes).toBe(1);
    expect(profile.totals.ourHandlingMs).toBe(100);
    expect(profile.totals.textChunks).toBe(2);
    expect(profile.totals.textStyle).toBe("streamed");
    expect(profile.totals.endMs).toBe(80);
    const writeStretch = profile.stretches.find((s) => s.kind === "write");
    expect(writeStretch?.meta?.inputBytesSeries).toEqual([720]);

    const md = renderProfileMarkdown({
      program: "goose",
      title: "Goose CLI",
      model: "deepseek-reasoner",
      repeats: 1,
      host: "source",
      dryRun: false,
      startedAt: new Date(t0).toISOString(),
      finishedAt: new Date(t0 + 7740).toISOString(),
      profiles: [profile],
    });
    expect(md).toContain("On screen (s)");
    expect(md).toContain("program start -> prompt");
    expect(md).toContain("write into Note (propose_changes)");
    expect(md).toContain("wireIn=720B");
    expect(md).toContain("ours=40ms (1800B)");
    expect(md).toContain("100.0%");
  });

  it("classifies a single chunk arriving right before end_turn as single-burst", () => {
    const t0 = 1_700_000_000_000;
    const profile = buildRequestProfile({
      repeat: 1,
      mode: "standalone",
      lang: "en",
      shape: "question",
      label: "1: Question + Citations",
      startedAtMs: t0,
      finishedAtMs: t0 + 4020,
      firstWordsMs: 4000,
      wireEvents: [
        { tsMs: t0 + 10, direction: "client->agent", kind: "request:session/prompt", id: 5 },
        { tsMs: t0 + 4000, direction: "agent->client", kind: "agent_message_chunk", chars: 320 },
        {
          tsMs: t0 + 4015,
          direction: "agent->client",
          kind: "response:session/prompt",
          id: 5,
          stopReason: "end_turn",
        },
      ],
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: [],
    });

    expect(profile.totals.textChunks).toBe(1);
    expect(profile.totals.textStyle).toBe("single-burst");
    expect(profile.accountedPct).toBe(100);
  });

  // protects=Note summary/check resultOnScreenMs comes only from the landed signal and stays null when no result became visible instead of substituting tool completion or firstWordsMs (#4213); fails_when=tool end or firstWordsMs is reported as resultOnScreenMs when check_this_note never completed
  it("leaves resultOnScreenMs null when a Note check never landed and labels Note-only model overrides", () => {
    const t0 = 1_700_000_000_000;
    const profile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "check",
      label: "3: Check Note",
      startedAtMs: t0,
      finishedAtMs: t0 + 3000,
      firstWordsMs: 2800,
      landedResultMs: null,
      wireEvents: [
        { tsMs: t0 + 10, direction: "client->agent", kind: "request:session/prompt", id: 1 },
        {
          tsMs: t0 + 1000,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-c1",
          name: "mcp_incarnamind_note_check_this_note",
          status: "in_progress",
        },
        {
          tsMs: t0 + 1200,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-c1",
          status: "completed",
        },
        { tsMs: t0 + 2800, direction: "agent->client", kind: "agent_message_chunk", chars: 40 },
        {
          tsMs: t0 + 2950,
          direction: "agent->client",
          kind: "response:session/prompt",
          id: 1,
          stopReason: "end_turn",
        },
      ],
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: [],
    });

    expect(profile.resultOnScreenMs).toBeNull();

    const md = renderProfileMarkdown({
      program: "gemini-cli",
      title: "Gemini CLI",
      model: "gemini-2.5-pro",
      standaloneModel: "gemini-2.5-flash",
      modelScope: "note-only",
      repeats: 1,
      host: "source",
      dryRun: false,
      startedAt: new Date(t0).toISOString(),
      finishedAt: new Date(t0 + 3000).toISOString(),
      profiles: [profile],
    });
    expect(md).toContain("Note-only");
    expect(md).toContain("Standalone=`gemini-2.5-flash`");
  });
});
