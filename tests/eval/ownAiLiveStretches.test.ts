import { describe, expect, it } from "vitest";
import { applyVerifiedNoteMode } from "../../eval/ownAiLive/hostTypes";
import {
  buildRequestProfile,
  renderPerRequestStretchTablesMarkdown,
  renderPerStretchSummaryMarkdown,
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

  // protects=normalized Tool names match exactly (web_search never steals search trace), denied asks do not fold gaps into a different tool, skipped repeats are excluded from medians, and Check counts include needLook/notChecked/unreported (#4213); fails_when=substring match steals trace or skipped 0ms rows skew median
  it("matches Tool names exactly, preserves model turn after denied ask, excludes skipped repeats, and prints full Check counts", () => {
    const t0 = 1_700_000_000_000;
    const executed = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "check",
      label: "3: Check Note",
      startedAtMs: t0,
      finishedAtMs: t0 + 4000,
      firstWordsMs: 3900,
      landedResultMs: 3200,
      wireEvents: [
        { tsMs: t0 + 10, direction: "client->agent", kind: "request:session/prompt", id: 1 },
        // Denied permission for Tool A, followed 300ms later by Tool B (should stay a model turn, not fold into Tool B)
        {
          tsMs: t0 + 500,
          direction: "agent->client",
          kind: "request_permission",
          id: 77,
          toolCallId: "tc-denied",
          name: "web_search",
        },
        {
          tsMs: t0 + 550,
          direction: "client->agent",
          kind: "request_permission:response",
          id: 77,
          outcome: "cancelled",
        },
        {
          tsMs: t0 + 850,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-web",
          name: "web_search",
          status: "in_progress",
        },
        {
          tsMs: t0 + 950,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-web",
          status: "completed",
        },
        {
          tsMs: t0 + 1000,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-search",
          name: "mcp_incarnamind_note_search",
          status: "in_progress",
        },
        {
          tsMs: t0 + 1100,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-search",
          status: "completed",
        },
        {
          tsMs: t0 + 3950,
          direction: "agent->client",
          kind: "response:session/prompt",
          id: 1,
          stopReason: "end_turn",
        },
      ],
      traceEvents: [
        {
          at: new Date(t0 + 1010).toISOString(),
          elapsedMs: 1010,
          event: "tool.start",
          data: { id: 1, name: "search" },
        },
        {
          at: new Date(t0 + 1060).toISOString(),
          elapsedMs: 1060,
          event: "tool.end",
          data: { id: 1, name: "search", ok: true, durationMs: 50, resultBytes: 900 },
        },
      ],
      noteSummary: "—",
      checkCounts: {
        supported: 3,
        contradicted: 1,
        unsupported: 0,
        notFound: 0,
        needLook: 1,
        notChecked: 2,
        unreported: 1,
        total: 6,
      },
      errors: [],
    });

    const webSpan = executed.stretches.find((s) => s.meta?.toolName === "web_search");
    const searchSpan = executed.stretches.find((s) => s.meta?.toolName === "search");
    expect(webSpan?.meta?.ourHandlingMs).toBeUndefined();
    expect(searchSpan?.meta?.ourHandlingMs).toBe(50);
    // Denied ask at 550ms -> web_search at 850ms stays a model turn of 300ms
    expect(
      executed.stretches.some(
        (s) => s.kind === "model" && s.startOffsetMs === 550 && s.endOffsetMs === 850,
      ),
    ).toBe(true);

    const skipped = buildRequestProfile({
      repeat: 2,
      mode: "note",
      lang: "en",
      shape: "check",
      label: "3: Check Note",
      skipped: true,
      startedAtMs: t0,
      finishedAtMs: t0,
      firstWordsMs: null,
      landedResultMs: null,
      wireEvents: [],
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: ["Skipped: Preceding summary produced no content to check"],
    });

    const md = renderProfileMarkdown({
      program: "antigravity",
      title: "Antigravity CLI",
      mode: "acts",
      repeats: 2,
      host: "source",
      dryRun: false,
      startedAt: new Date(t0).toISOString(),
      finishedAt: new Date(t0 + 4000).toISOString(),
      profiles: [executed, skipped, { ...skipped, skipped: false, errors: ["plan-limit"] }],
    });
    expect(md).toContain("applies to Note only");
    expect(md).toContain("4.00");
    expect(md).toContain("(n=1/3)");
    expect(md).toContain("sup:3 con:1 unsup:0 needLook:1 notChecked:2 unreported:1");
  });

  // protects=applyVerifiedNoteMode accepts programs whose noteModels omits offeredModes when all NOTE_MODES are offered (such as Antigravity) while rejecting programs that ignore chooseNoteMode or restrict offeredModes (#4213); fails_when=omitted offeredModes is misread as unsupported or unsupported program is silently accepted
  it("verifies --mode acts against omitted offeredModes and rejects unsupported programs", async () => {
    // 1. All NOTE_MODES offered (offeredModes omitted per ownAiConversations.ts:6062), chooseNoteMode accepted
    let chosen: string | null = null;
    const supportedHost = {
      noteModels: async () => ({
        models: [],
        ran: null,
        mode: chosen,
        chosen: chosen !== null,
        refused: null,
      }),
      chooseNoteMode: async (_mindId: string, _conv: string | null, mode: string | null) => {
        chosen = mode;
      },
    };
    const applied = await applyVerifiedNoteMode(
      supportedHost,
      "mind-1",
      "antigravity",
      "acts",
      "auto",
    );
    expect(applied.chosen).toBe(true);
    expect(applied.mode).toBe("auto");

    // 2. Program with choosesModes === false (offeredModes omitted and chooseNoteMode ignored)
    const unsupportedHost = {
      noteModels: async () => ({
        models: [],
        ran: null,
        mode: null,
        chosen: false,
        refused: null,
      }),
      chooseNoteMode: async () => undefined,
    };
    await expect(
      applyVerifiedNoteMode(unsupportedHost, "mind-1", "copilot-cli", "acts", "auto"),
    ).rejects.toThrow("--mode acts is not supported by copilot-cli");

    // 3. Program that restricts offeredModes to a subset excluding "auto"
    const restrictedHost = {
      noteModels: async () => ({
        models: [],
        ran: null,
        mode: "default",
        chosen: false,
        refused: null,
        offeredModes: ["default"] as const,
      }),
      chooseNoteMode: async () => undefined,
    };
    await expect(
      applyVerifiedNoteMode(restrictedHost, "mind-1", "custom-acp", "acts", "auto"),
    ).rejects.toThrow("--mode acts is not supported by custom-acp");
  });

  it("renders per-stretch summary and tables for meeting-templates and check-one, marking refused tool calls", () => {
    const t0 = 1_700_000_000_000;
    const wire: WireEvent[] = [
      { tsMs: t0 + 100, direction: "client->agent", kind: "request:session/prompt", id: 1 },
      {
        tsMs: t0 + 2100,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-refused",
        name: "mcp_incarnamind_note_propose_changes",
        status: "in_progress",
      },
      {
        tsMs: t0 + 2150,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-refused",
        status: "completed",
      },
      {
        tsMs: t0 + 4150,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-ok",
        name: "mcp_incarnamind_note_propose_changes",
        status: "in_progress",
      },
      {
        tsMs: t0 + 4220,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-ok",
        status: "completed",
      },
      { tsMs: t0 + 5200, direction: "agent->client", kind: "agent_message_chunk", chars: 20 },
      {
        tsMs: t0 + 5250,
        direction: "agent->client",
        kind: "response:session/prompt",
        id: 1,
        stopReason: "end_turn",
      },
    ];
    const trace: TraceEvent[] = [
      {
        at: new Date(t0 + 2110).toISOString(),
        elapsedMs: 2110,
        event: "tool.start",
        data: { id: 1, name: "propose_changes" },
      },
      {
        at: new Date(t0 + 2140).toISOString(),
        elapsedMs: 2140,
        event: "tool.end",
        data: { id: 1, name: "propose_changes", ok: false, durationMs: 30, resultBytes: 180 },
      },
      {
        at: new Date(t0 + 4160).toISOString(),
        elapsedMs: 4160,
        event: "tool.start",
        data: { id: 2, name: "propose_changes" },
      },
      {
        at: new Date(t0 + 4210).toISOString(),
        elapsedMs: 4210,
        event: "tool.end",
        data: { id: 2, name: "propose_changes", ok: true, durationMs: 50, resultBytes: 220 },
      },
    ];

    const meetingProfile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "meeting-templates",
      label: "4. Refill with Team sync",
      startedAtMs: t0,
      finishedAtMs: t0 + 5300,
      firstWordsMs: 5200,
      landedResultMs: 4230,
      wireEvents: wire,
      traceEvents: trace,
      noteSummary: "yes",
      checkCounts: null,
      errors: [],
    });

    expect(meetingProfile.resultOnScreenMs).toBe(4230);
    expect(meetingProfile.totals.writes).toBe(2);
    expect(meetingProfile.totals.modelTurns).toBe(3);
    expect(meetingProfile.accountedPct).toBe(100);
    const writeStretches = meetingProfile.stretches.filter((s) => s.kind === "write");
    expect(writeStretches[0]?.detail).toContain(", refused");
    expect(writeStretches[1]?.detail).not.toContain("refused");

    const summaryMd = renderPerStretchSummaryMarkdown([meetingProfile]).join("\n");
    const tablesMd = renderPerRequestStretchTablesMarkdown([meetingProfile], {
      showModePrefix: false,
    }).join("\n");
    expect(summaryMd).toContain("## Per-stretch summary");
    expect(summaryMd).toContain("| 4. Refill with Team sync | 4.23 | 5.30 |");
    expect(tablesMd).toContain("### 4. Refill with Team sync (on screen 4.23s, total 5.30s");
    expect(tablesMd).toContain(", refused");

    // A wire-only unfinished tool call (no completion / timed out) must not populate resultOnScreenMs.
    const unfinishedProfile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "meeting-templates",
      label: "unfinished write",
      startedAtMs: t0,
      finishedAtMs: t0 + 3000,
      firstWordsMs: null,
      landedResultMs: null,
      wireEvents: [
        { tsMs: t0 + 100, direction: "client->agent", kind: "request:session/prompt", id: 1 },
        {
          tsMs: t0 + 1500,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-pending",
          name: "mcp_incarnamind_note_propose_changes",
          status: "in_progress",
        },
      ],
      traceEvents: [],
      noteSummary: "no",
      checkCounts: null,
      errors: ["timeout"],
    });
    expect(unfinishedProfile.resultOnScreenMs).toBeNull();
  });

  // protects=eval profiler classifies reply-stream text after an accepted start_writing as a Note write stretch, reports first drawn words (firstDraftMs) and post-turn accept-proposal, and leaves refused start_writing replies as plain text (#4392); fails_when=start_writing writes report 0 writes, omit first drawn words, or misclassify refused calls
  it("reports start_writing reply streaming as a Note write with first drawn words and post-turn accept", () => {
    const t0 = 1_700_000_000_000;
    const wire: WireEvent[] = [
      { tsMs: t0 + 100, direction: "client->agent", kind: "request:session/prompt", id: 1 },
      { tsMs: t0 + 1200, direction: "agent->client", kind: "agent_message_chunk", chars: 28 },
      {
        tsMs: t0 + 2000,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-read",
        name: "mcp_incarnamind_note_read_mind",
        status: "in_progress",
      },
      {
        tsMs: t0 + 2060,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-read",
        status: "completed",
      },
      {
        tsMs: t0 + 3000,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "tc-start",
        name: "mcp_incarnamind_note_start_writing",
        status: "in_progress",
      },
      {
        tsMs: t0 + 3050,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "tc-start",
        status: "completed",
      },
      { tsMs: t0 + 5000, direction: "agent->client", kind: "agent_message_chunk", chars: 1200 },
      { tsMs: t0 + 15000, direction: "agent->client", kind: "agent_message_chunk", chars: 2400 },
      { tsMs: t0 + 25000, direction: "agent->client", kind: "agent_message_chunk", chars: 1800 },
      {
        tsMs: t0 + 25040,
        direction: "agent->client",
        kind: "response:session/prompt",
        id: 1,
        stopReason: "end_turn",
      },
    ];
    const trace: TraceEvent[] = [
      {
        at: new Date(t0 + 2010).toISOString(),
        elapsedMs: 2010,
        event: "tool.start",
        data: { id: 1, name: "read_mind" },
      },
      {
        at: new Date(t0 + 2040).toISOString(),
        elapsedMs: 2040,
        event: "tool.end",
        data: { id: 1, name: "read_mind", ok: true, durationMs: 30, resultBytes: 420 },
      },
      {
        at: new Date(t0 + 3010).toISOString(),
        elapsedMs: 3010,
        event: "tool.start",
        data: { id: 2, name: "start_writing" },
      },
      {
        at: new Date(t0 + 3035).toISOString(),
        elapsedMs: 3035,
        event: "tool.end",
        data: { id: 2, name: "start_writing", ok: true, durationMs: 25, resultBytes: 140 },
      },
    ];

    const profile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "req-1",
      label: "req-1: summarise the interviews",
      startedAtMs: t0,
      finishedAtMs: t0 + 25100,
      firstWordsMs: 1210,
      firstDraftMs: 5020,
      landedResultMs: 25090,
      wireEvents: wire,
      traceEvents: trace,
      noteAcceptMs: 0,
      noteSummary: "yes",
      checkCounts: null,
      errors: [],
    });

    expect(profile.sumMs).toBe(profile.totalMs);
    expect(profile.accountedPct).toBe(100);
    expect(profile.firstDraftMs).toBe(5020);
    expect(profile.resultOnScreenMs).toBe(5020);
    expect(profile.totals.writes).toBe(1);
    expect(profile.totals.writeMs).toBe(20_000);
    expect(profile.totals.textChunks).toBe(1);
    expect(profile.totals.textChars).toBe(28);
    const writeStretch = profile.stretches.find((s) => s.kind === "write");
    expect(writeStretch?.label).toBe("write into Note (start_writing)");
    expect(writeStretch?.detail).toContain("first-drawn=+5.02s");
    expect(writeStretch?.detail).toContain("chunks=3, chars=5400");
    const endStretch = profile.stretches.find((s) => s.kind === "end");
    expect(endStretch?.detail).toContain("accept-proposal=+0ms (post-turn)");

    const md = renderProfileMarkdown({
      program: "antigravity",
      title: "Antigravity CLI",
      repeats: 1,
      host: "source",
      dryRun: false,
      startedAt: new Date(t0).toISOString(),
      finishedAt: new Date(t0 + 25100).toISOString(),
      profiles: [profile],
    });
    expect(md).toContain("1st drawn (s)");
    expect(md).toContain("first drawn 5.02s");
    expect(md).toContain("| 5.02 | 25.10 | 1.21 | 5.02 |");
    expect(md).toContain("| 20.00 |");
    expect(md).toContain("| yes | none |");

    // A refused start_writing call must not classify the subsequent apology text as a Note write.
    const refusedProfile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "req-1",
      label: "refused start_writing",
      startedAtMs: t0,
      finishedAtMs: t0 + 6000,
      firstWordsMs: 5000,
      wireEvents: [
        { tsMs: t0 + 100, direction: "client->agent", kind: "request:session/prompt", id: 1 },
        {
          tsMs: t0 + 2000,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-start-bad",
          name: "mcp_incarnamind_note_start_writing",
          status: "in_progress",
        },
        {
          tsMs: t0 + 2050,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-start-bad",
          status: "completed",
        },
        { tsMs: t0 + 5000, direction: "agent->client", kind: "agent_message_chunk", chars: 60 },
        {
          tsMs: t0 + 5100,
          direction: "agent->client",
          kind: "response:session/prompt",
          id: 1,
          stopReason: "end_turn",
        },
      ],
      traceEvents: [
        {
          at: new Date(t0 + 2010).toISOString(),
          elapsedMs: 2010,
          event: "tool.start",
          data: { id: 1, name: "start_writing" },
        },
        {
          at: new Date(t0 + 2040).toISOString(),
          elapsedMs: 2040,
          event: "tool.end",
          data: { id: 1, name: "start_writing", ok: false, durationMs: 30, resultBytes: 120 },
        },
      ],
      noteSummary: "—",
      checkCounts: null,
      errors: [],
    });
    expect(refusedProfile.totals.writes).toBe(0);
    expect(refusedProfile.firstDraftMs).toBeNull();
    expect(refusedProfile.totals.textChunks).toBe(1);
  });

  // protects=a fast local/stand-in turn whose prompt, tool calls, write, and reply land in the same millisecond still records at least one model turn and 100% accounted time (#1741); fails_when=0-ms gaps drop every model turn so totals.modelTurns reads 0
  it("counts a model turn when prompt and first action share the same millisecond", () => {
    const t0 = 1_700_000_000_000;
    const profile = buildRequestProfile({
      repeat: 1,
      mode: "note",
      lang: "en",
      shape: "summary",
      label: "fill-again-same-template",
      startedAtMs: t0,
      finishedAtMs: t0 + 10,
      firstWordsMs: 5,
      landedResultMs: 5,
      wireEvents: [
        { tsMs: t0 + 5, direction: "client->agent", kind: "request:session/prompt", id: 1 },
        {
          tsMs: t0 + 5,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-1",
          name: "mcp_incarnamind_note_read_mind",
          status: "in_progress",
        },
        {
          tsMs: t0 + 5,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-1",
          status: "completed",
        },
        {
          tsMs: t0 + 5,
          direction: "agent->client",
          kind: "tool_call",
          toolCallId: "tc-2",
          name: "mcp_incarnamind_note_propose_changes",
          status: "in_progress",
        },
        {
          tsMs: t0 + 5,
          direction: "agent->client",
          kind: "tool_call_update",
          toolCallId: "tc-2",
          status: "completed",
        },
        { tsMs: t0 + 5, direction: "agent->client", kind: "agent_message_chunk", chars: 20 },
        {
          tsMs: t0 + 5,
          direction: "agent->client",
          kind: "response:session/prompt",
          id: 1,
          stopReason: "end_turn",
        },
      ],
      traceEvents: [],
      noteSummary: "yes",
      checkCounts: null,
      errors: [],
    });
    expect(profile.totals.modelTurns).toBeGreaterThanOrEqual(1);
    expect(profile.totals.tools).toBe(1);
    expect(profile.totals.writes).toBe(1);
    expect(profile.accountedPct).toBe(100);
  });
});
