import { describe, expect, test } from "vitest";
import { type RawWireEntry, sumTokensFromWire } from "../../eval/ownAiLive/checkOne";

const usage = (input: number, output: number) => ({ input_tokens: input, output_tokens: output });
const spawn = (pid: number, ...args: string[]): RawWireEntry => ({ kind: "proc.spawn", pid, args });
const said = (pid: number, messageId: string, input: number): RawWireEntry => ({
  kind: "claude.assistant",
  pid,
  messageId,
  usage: usage(input, 1),
});

describe("what a check's programs used, where some were ended at their last report (#4036)", () => {
  test("Claude Code's input is each message's once, and its output has no number", () => {
    const ended = [spawn(1, "-p"), said(1, "a", 100), said(1, "a", 100), said(1, "b", 150)];
    const whole: RawWireEntry[] = [
      spawn(2, "-p"),
      said(2, "c", 40),
      { kind: "claude.result", pid: 2, numTurns: 5, usage: usage(40, 30) },
    ];
    expect(sumTokensFromWire([...ended, ...whole])).toMatchObject({
      aiRequests: 3,
      tokensIn: 290,
      tokensOut: null,
    });
    expect(sumTokensFromWire(whole)).toMatchObject({ aiRequests: 5, tokensIn: 40, tokensOut: 30 });
  });

  test("Codex, which says it only at its end, has no number for a run that was ended", () => {
    const whole: RawWireEntry[] = [
      spawn(1, "exec", "-"),
      { kind: "codex.turn", pid: 1, usage: usage(70, 7) },
    ];
    expect(sumTokensFromWire(whole)).toMatchObject({ aiRequests: 1, tokensIn: 70, tokensOut: 7 });
    expect(sumTokensFromWire([...whole, spawn(2, "exec", "-")])).toMatchObject({
      aiRequests: 2,
      tokensIn: null,
      tokensOut: null,
    });
  });
});
