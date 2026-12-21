import { describe, expect, it } from "vitest";
import {
  detectReplyFormError,
  detectWireProgramError,
  formatProgramError,
  formatWireErrorObject,
} from "../../eval/ownAiLive/programError";

describe("shared own-AI live program error detection (#4392)", () => {
  it("formats JSON-RPC error objects, nested errors, Error instances, and strings concisely", () => {
    expect(formatWireErrorObject("  upstream\n  failure  ")).toBe("upstream failure");
    expect(formatWireErrorObject(new Error("boom"))).toBe("boom");
    expect(
      formatWireErrorObject({
        code: -32000,
        message: "Internal error",
        data: { details: "empty payload" },
      }),
    ).toBe("Internal error: empty payload");
    expect(formatWireErrorObject({ error: { message: "nested" } })).toBe("nested");
    expect(formatWireErrorObject({ code: 503 })).toBe("code 503");
    expect(formatWireErrorObject(null)).toBe("");
  });

  it("detects wire stopReason, JSON-RPC error, update error, Claude/Codex error, and reply-form errors", () => {
    // 1. Wire stopReason !== "end_turn" catches plain error text without matching prose wording.
    const stopSignal = detectWireProgramError({
      wireEvents: [{ tsMs: 100, kind: "response:session/prompt", stopReason: "error" }],
      reply: "the file or media data is empty, corrupted, or malformed",
      programId: "antigravity",
    });
    expect(stopSignal).toEqual({
      source: "stop-reason",
      stopReason: "error",
      message: "the file or media data is empty, corrupted, or malformed",
    });
    if (!stopSignal) throw new Error("Expected stop-reason signal");
    expect(formatProgramError(stopSignal)).toBe(
      "program error (error): the file or media data is empty, corrupted, or malformed",
    );

    // 2. Direct promptResult stopReason (standalone arm).
    const refusalSignal = detectWireProgramError({
      wireEvents: [],
      promptResult: { stopReason: "refusal" },
      reply: "Cannot process this attachment.",
    });
    expect(refusalSignal).toMatchObject({ source: "stop-reason", stopReason: "refusal" });

    // 3. JSON-RPC error frame on session/prompt.
    const rpcSignal = detectWireProgramError({
      wireEvents: [
        {
          tsMs: 100,
          kind: "response:session/prompt",
          isError: true,
          errorCode: -32000,
          errorMessage: "INVALID_ARGUMENT: malformed workbook",
        },
      ],
      reply: "",
    });
    expect(rpcSignal).toEqual({
      source: "wire-frame",
      message: "INVALID_ARGUMENT: malformed workbook",
    });
    if (!rpcSignal) throw new Error("Expected wire-frame signal");
    expect(formatProgramError(rpcSignal)).toBe(
      "program error: INVALID_ARGUMENT: malformed workbook",
    );

    // 4. session/update error frame and Claude/Codex result error frames.
    expect(
      detectWireProgramError({
        wireEvents: [{ tsMs: 50, kind: "error", isError: true, errorMessage: "upstream 503" }],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "upstream 503" });

    expect(
      detectWireProgramError({
        wireEvents: [
          {
            tsMs: 50,
            kind: "claude.result",
            subtype: "error",
            isError: true,
            errorMessage: "API Error: 529 Overloaded",
          },
        ],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "API Error: 529 Overloaded" });

    expect(
      detectWireProgramError({
        wireEvents: [
          { tsMs: 50, kind: "codex.turn.failed", isError: true, errorMessage: "quota exceeded" },
        ],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "quota exceeded" });

    // 5. Recoverable probe errors (session/set_model) and recovered tool errors do not fail a clean turn.
    expect(
      detectWireProgramError({
        wireEvents: [
          {
            tsMs: 10,
            kind: "response:session/set_model",
            isError: true,
            errorMessage: "Method not found",
          },
          { tsMs: 20, kind: "tool_call_update", isError: true, errorMessage: "ENOENT" },
          { tsMs: 30, kind: "response:session/prompt", stopReason: "end_turn", isError: false },
        ],
        reply: "The approved rated peak output is 38.45 MW on page 187.",
        programId: "antigravity",
      }),
    ).toBeNull();

    // 6. Reply-form fallback catches standalone CLI banners and raw JSON error envelopes, not normal prose.
    expect(
      detectReplyFormError(
        "⚠ Individual quota reached. Please upgrade your subscription to increase your limits.",
        "antigravity",
      ),
    ).toMatchObject({ source: "reply-form" });
    expect(detectReplyFormError("API Error: 400 Invalid argument")).toEqual({
      source: "reply-form",
      message: "API Error: 400 Invalid argument",
    });
    expect(detectReplyFormError("Error: Upstream model service unavailable")).toEqual({
      source: "reply-form",
      message: "Error: Upstream model service unavailable",
    });
    expect(
      detectReplyFormError(
        '{"error":{"code":400,"message":"the file or media data is malformed"}}',
      ),
    ).toEqual({
      source: "reply-form",
      message: "the file or media data is malformed",
    });
    expect(
      detectReplyFormError(
        "The log reported: Error: 500 during testing. Approved peak output is 38.45 MW on page 187.",
      ),
    ).toBeNull();
  });
});
