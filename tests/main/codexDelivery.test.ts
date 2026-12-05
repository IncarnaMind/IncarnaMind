import { describe, expect, it } from "vitest";
import {
  CODEX_MIN_EXEC_YIELD_MS,
  codexTruncatedKeptFraction,
  createCodexDeliveryTracker,
  isCodexOutputTruncated,
  parseCodexExecPragma,
} from "../../src/main/codexDelivery";

describe("Codex delivery verification for large parts (#3948)", () => {
  // protects=parseCodexExecPragma accepts only Codex 0.170.0's valid first-line exec pragmas and rejects missing, malformed, unknown-key or negative headers; fails_when=an invalid pragma is trusted as a covering output budget
  it("parses valid exec pragmas and rejects malformed or unsupported headers", () => {
    expect(
      parseCodexExecPragma(
        '// @exec: {"max_output_tokens": 200000}\nconst r = await tools.mcp__incarnamind_note__read_passages({});',
      ),
    ).toEqual({ maxOutputTokens: 200_000, yieldTimeMs: null });
    expect(
      parseCodexExecPragma(
        '// @exec: {"yield_time_ms": 60000, "max_output_tokens": 100000}\nconsole.log(1);',
      ),
    ).toEqual({ maxOutputTokens: 100_000, yieldTimeMs: 60_000 });
    expect(
      parseCodexExecPragma("const r = await tools.mcp__incarnamind_note__read_passages({});"),
    ).toBeNull();
    expect(
      parseCodexExecPragma('const x = 1;\n// @exec: {"max_output_tokens": 200000}'),
    ).toBeNull();
    expect(parseCodexExecPragma('// @exec: {"max_output_tokens": 200000, "other": 1}')).toBeNull();
    expect(parseCodexExecPragma('// @exec: {"max_output_tokens": -1}')).toBeNull();
    expect(parseCodexExecPragma('// @exec: {"max_output_tokens": 1.5}')).toBeNull();
    expect(parseCodexExecPragma("// @exec: {not json}")).toBeNull();
  });

  // protects=direct MCP calls and covering exec scripts verify delivery only while open, whereas default exec, under-budget exec and short yield_time_ms exec stay unverified; fails_when=an unverified exec path unlocks 288 kB parts or verification leaks past call completion
  it("verifies direct MCP calls and covering exec budgets, and rejects default or short-yield exec", () => {
    const events: boolean[] = [];
    let settled = 0;
    const truncatedFractions: (number | undefined)[] = [];
    const tracker = createCodexDeliveryTracker({
      server: "incarnamind_note",
      onVerified: (verified) => events.push(verified),
      onSettled: () => {
        settled++;
      },
      onTruncated: (keptFraction) => {
        truncatedFractions.push(keptFraction);
      },
    });

    expect(tracker.isVerified()).toBe(false);

    // Direct Responses API call to our server.
    tracker.onRawResponseItem({
      type: "function_call",
      call_id: "call_direct_1",
      namespace: "mcp__incarnamind_note",
      name: "read_passages",
      arguments: "{}",
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_direct_1",
      output: "ok",
    });
    expect(tracker.isVerified()).toBe(false);

    // Direct Chat Completions prefixed call to our server.
    tracker.onRawResponseItem({
      type: "function_call",
      call_id: "call_direct_2",
      name: "mcp__incarnamind_note__read_passages",
      arguments: "{}",
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_direct_2",
      output: "ok",
    });
    expect(tracker.isVerified()).toBe(false);

    // Covering exec pragma.
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_ok",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("ok");',
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_exec_ok",
      output: "Script completed\nWall time 0.1 seconds\nOutput:\nok",
    });
    expect(tracker.isVerified()).toBe(false);

    // Default exec (no pragma, 10,000-token cap), under-budget exec, and short yield_time_ms exec all stay false.
    for (const [id, input] of [
      ["call_exec_default", 'text("ok");'],
      ["call_exec_small", '// @exec: {"max_output_tokens": 40000}\ntext("ok");'],
      [
        "call_exec_short_yield",
        `// @exec: {"yield_time_ms": ${CODEX_MIN_EXEC_YIELD_MS - 1}, "max_output_tokens": 200000}\ntext("ok");`,
      ],
    ] as const) {
      tracker.onRawResponseItem({ type: "custom_tool_call", call_id: id, name: "exec", input });
      expect(tracker.isVerified(), id).toBe(false);
      tracker.onRawResponseItem({
        type: "custom_tool_call_output",
        call_id: id,
        output: "Script completed\nWall time 0.1 seconds\nOutput:\nok",
      });
    }

    // Parallel verified + unverified exec fails closed.
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_par_1",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("ok");',
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_par_2",
      name: "exec",
      input: 'text("default");',
    });
    expect(tracker.isVerified()).toBe(false);
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_par_2",
      output: "Script completed",
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_par_1",
      output: "Script completed",
    });
    expect(tracker.isVerified()).toBe(false);
    expect(truncatedFractions).toEqual([]);
    expect(settled).toBeGreaterThan(0);
    expect(events).toEqual([true, false, true, false, true, false, true, false, true, false]);
  });

  // protects=a yielded exec script that hands off to wait immediately drops delivery verification, keeps it off while the cell runs (including through wait calls with or without max_tokens), and latches permanent fallback if wait truncates output at its 10,000-token cap (#3948); fails_when=a yielded wait path stays verified or survives a truncation notice
  it("drops verification when an exec cell yields to wait and latches fallback when wait truncates", () => {
    const events: boolean[] = [];
    let settled = 0;
    const truncatedFractions: (number | undefined)[] = [];
    const tracker = createCodexDeliveryTracker({
      server: "incarnamind_note",
      onVerified: (verified) => events.push(verified),
      onSettled: () => {
        settled++;
      },
      onTruncated: (keptFraction) => {
        truncatedFractions.push(keptFraction);
      },
    });

    // 1. Verified exec starts, then yields to cell ID 1.
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_1",
      name: "exec",
      input:
        '// @exec: {"max_output_tokens": 200000}\nawait tools.mcp__incarnamind_note__read_passages({});',
    });
    expect(tracker.isVerified()).toBe(true);
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_exec_1",
      output: "Script running with cell ID 1\nWall time 30.0 seconds\nOutput:\n",
    });
    expect(tracker.isVerified()).toBe(false);

    // 2. While cell 1 is yielded, a wait call (even with max_tokens) or another exec stays unverified.
    tracker.onRawResponseItem({
      type: "function_call",
      call_id: "call_wait_1",
      namespace: "functions",
      name: "wait",
      arguments: JSON.stringify({ cell_id: "1", yield_time_ms: 5000, max_tokens: 200000 }),
    });
    expect(tracker.isVerified()).toBe(false);
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_wait_1",
      output: "Script running with cell ID 1\nWall time 5.0 seconds\nOutput:\n",
    });
    expect(tracker.isVerified()).toBe(false);

    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_while_yielded",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("concurrent");',
    });
    expect(tracker.isVerified()).toBe(false);
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_exec_while_yielded",
      output: "Script completed\nWall time 0.1 seconds\nOutput:\nconcurrent",
    });

    // 3. A default wait collects the yielded cell and Codex truncates at 10,000 tokens.
    tracker.onRawResponseItem({
      type: "function_call",
      call_id: "call_wait_2",
      name: "wait",
      arguments: JSON.stringify({ cell_id: "1", yield_time_ms: 5000 }),
    });
    expect(tracker.isVerified()).toBe(false);
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_wait_2",
      output: [
        { type: "input_text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" },
        {
          type: "input_text",
          text: "Warning: truncated output (original token count: 36500, limit: 10000)\n...",
        },
      ],
    });
    expect(truncatedFractions).toEqual([10_000 / 36_500]);
    expect(settled).toBe(0);
    expect(tracker.isVerified()).toBe(false);
    expect(
      codexTruncatedKeptFraction(
        "Warning: truncated output (original token count: 36500, limit: 10000)",
      ),
    ).toBeCloseTo(10_000 / 36_500, 6);

    // 4. Even after a turn reset and a fresh covering exec, truncation stays latched.
    tracker.onTurnReset();
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_after",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("after");',
    });
    expect(tracker.isVerified()).toBe(false);
    expect(events).toEqual([true, false]);
  });

  // protects=unrelated shell command truncation does not poison IncarnaMind's part bound, while clean wait completion re-enables verified exec calls (#3948); fails_when=an unrelated exec_command output triggers onTruncated or a completed cell blocks later verified calls forever
  it("ignores unrelated tool truncation and re-enables verified exec after a clean wait completion", () => {
    let truncated = 0;
    const tracker = createCodexDeliveryTracker({
      server: "incarnamind_note",
      onVerified: () => {},
      onTruncated: () => {
        truncated++;
      },
    });

    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_1",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("slow");',
    });
    tracker.onRawResponseItem({
      type: "custom_tool_call_output",
      call_id: "call_exec_1",
      output: "Script running with cell ID 7\nWall time 30.0 seconds\nOutput:\n",
    });
    tracker.onRawResponseItem({
      type: "function_call",
      call_id: "call_wait_7",
      name: "wait",
      arguments: JSON.stringify({ cell_id: "7" }),
    });
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_wait_7",
      output: "Script completed\nWall time 0.1 seconds\nOutput:\nsmall summary",
    });

    // Unrelated shell tool truncation is ignored.
    tracker.onRawResponseItem({
      type: "function_call_output",
      call_id: "call_unrelated_shell",
      output: "…420 tokens truncated…",
    });
    expect(truncated).toBe(0);
    expect(isCodexOutputTruncated("…420 tokens truncated…")).toBe(true);
    expect(isCodexOutputTruncated('<truncated omitted_approx_tokens="500">')).toBe(true);

    // Next verified exec works again because cell 7 completed cleanly.
    tracker.onRawResponseItem({
      type: "custom_tool_call",
      call_id: "call_exec_2",
      name: "exec",
      input: '// @exec: {"max_output_tokens": 200000}\ntext("next");',
    });
    expect(tracker.isVerified()).toBe(true);
  });
});
