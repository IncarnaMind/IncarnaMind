/**
 * Direct boundary tests for `readJsonLines` output caps (#3815): counted whole-message bytes
 * (`maxBytes`), raw line bytes (`rawMaxBytes`, shared by sealed checks where `rawMaxBytes === maxBytes`),
 * unterminated partial lines (`partial`), and per-request resets (`startsRequest` / `reset`).
 */
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { readJsonLines } from "../../src/main/agentCommand";

const TOO_MUCH = /printed more than IncarnaMind reads/;

function spawnScript(script: string) {
  return spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
}

describe("readJsonLines output cap boundaries (#3815)", () => {
  // protects=readJsonLines allows counted lines up to exact maxBytes and raw lines up to exact rawMaxBytes (including sealed checks where rawMaxBytes === maxBytes) and throws OutputTooLargeError one byte past either (#3815); fails_when=boundary is off by one or sealed checks ignore rawMaxBytes
  it("enforces exact maxBytes and rawMaxBytes boundaries on complete lines", async () => {
    const done = JSON.stringify({ type: "done" });
    const streamLine = (pad: number) =>
      JSON.stringify({ type: "stream_event", x: "a".repeat(pad) });
    const exactStream = streamLine(60);
    // Each complete line counts `Buffer.byteLength(line) + 1` in raw.
    const exactRaw = Buffer.byteLength(exactStream) + 1 + (Buffer.byteLength(done) + 1);
    const exactCounted = Buffer.byteLength(done);

    // Exact boundary passes (uncounted stream line + counted done line).
    await expect(
      readJsonLines(
        spawnScript(
          `console.log(${JSON.stringify(exactStream)}); console.log(${JSON.stringify(done)});`,
        ),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: exactCounted,
          rawMaxBytes: exactRaw,
          counted: (m) => m.type !== "stream_event",
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).resolves.toEqual({ type: "done" });

    // One byte over rawMaxBytes on an uncounted stream line throws OutputTooLargeError.
    await expect(
      readJsonLines(
        spawnScript(
          `console.log(${JSON.stringify(exactStream)}); console.log(${JSON.stringify(done)});`,
        ),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: exactCounted,
          rawMaxBytes: exactRaw - 1,
          counted: (m) => m.type !== "stream_event",
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).rejects.toThrow(TOO_MUCH);

    // Sealed check (rawMaxBytes === maxBytes): exact line passes (with +1 newline room), one byte over fails.
    const sealedLine = JSON.stringify({ type: "done", v: "z".repeat(40) });
    const sealedRaw = Buffer.byteLength(sealedLine) + 1;
    await expect(
      readJsonLines(spawnScript(`console.log(${JSON.stringify(sealedLine)});`), {
        agent: "Test",
        signal: new AbortController().signal,
        maxBytes: sealedRaw,
        rawMaxBytes: sealedRaw,
        onMessage: (m) => (m.type === "done" ? m : undefined),
      }),
    ).resolves.toEqual({ type: "done", v: "z".repeat(40) });

    await expect(
      readJsonLines(spawnScript(`console.log(${JSON.stringify(sealedLine)});`), {
        agent: "Test",
        signal: new AbortController().signal,
        maxBytes: sealedRaw - 1,
        rawMaxBytes: sealedRaw - 1,
        onMessage: (m) => (m.type === "done" ? m : undefined),
      }),
    ).rejects.toThrow(TOO_MUCH);
  });

  // protects=an unterminated partial line split across stdout chunks is capped at rawMaxBytes without waiting for a newline (#3815); fails_when=unbounded partial stdout accumulates in memory or stops below rawMaxBytes
  it("stops an unterminated partial line one byte past rawMaxBytes and lets an exact-size partial line finish", async () => {
    const cap = 128;
    const exactLine = JSON.stringify({ type: "done", p: "b".repeat(cap - 22) });
    expect(Buffer.byteLength(exactLine)).toBe(cap);
    // Split into two chunks so partial accumulates across chunks, followed by newline.
    const half = Math.floor(exactLine.length / 2);
    await expect(
      readJsonLines(
        spawnScript(`
          process.stdout.write(${JSON.stringify(exactLine.slice(0, half))});
          setTimeout(() => process.stdout.write(${JSON.stringify(`${exactLine.slice(half)}\n`)}), 20);
        `),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: cap,
          rawMaxBytes: cap + 1,
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).resolves.toEqual(JSON.parse(exactLine));

    // One byte over rawMaxBytes without ever sending a newline stops immediately.
    await expect(
      readJsonLines(
        spawnScript(`
          process.stdout.write(${JSON.stringify("x".repeat(64))});
          setTimeout(() => {
            process.stdout.write(${JSON.stringify("x".repeat(cap - 64 + 1))});
            setInterval(() => {}, 1000);
          }, 20);
        `),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: cap,
          rawMaxBytes: cap,
          onMessage: () => undefined,
        },
      ),
    ).rejects.toThrow(TOO_MUCH);
  });

  // protects=startsRequest resets counted and raw line counters for the next request while keeping the boundary exact for both requests (#3815); fails_when=bytes from request 1 bleed into request 2 or request 2 exceeds its own cap
  it("resets counted and raw counters on startsRequest while enforcing exact cap per request", async () => {
    const line1 = JSON.stringify({ type: "chunk", d: "a".repeat(80) });
    const start2 = JSON.stringify({ type: "start" });
    const line2 = JSON.stringify({ type: "chunk", d: "b".repeat(80) });
    const done = JSON.stringify({ type: "done" });
    const cap =
      Buffer.byteLength(start2) + 1 + Buffer.byteLength(line2) + 1 + Buffer.byteLength(done) + 1;

    // Cumulative bytes exceed cap, but each request is within cap.
    expect(Buffer.byteLength(line1) + 1 + cap).toBeGreaterThan(cap);
    await expect(
      readJsonLines(
        spawnScript(
          [line1, start2, line2, done].map((l) => `console.log(${JSON.stringify(l)});`).join(""),
        ),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: cap,
          rawMaxBytes: cap,
          startsRequest: (m) => m.type === "start",
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).resolves.toEqual({ type: "done" });

    // Request 2 one byte over cap still throws OutputTooLargeError.
    await expect(
      readJsonLines(
        spawnScript(
          [line1, start2, line2, done].map((l) => `console.log(${JSON.stringify(l)});`).join(""),
        ),
        {
          agent: "Test",
          signal: new AbortController().signal,
          maxBytes: cap - 1,
          rawMaxBytes: cap - 1,
          startsRequest: (m) => m.type === "start",
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).rejects.toThrow(TOO_MUCH);
  });
});
