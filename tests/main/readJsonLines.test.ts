/**
 * Direct boundary tests for `readJsonLines` output caps (#3815, #3955): what it keeps (`kept`), the
 * messages `counted` keeps whole and the pieces a reader keeps of the rest, however much else the
 * stream prints; each line's own length (`lineMaxBytes`), counted or not, unterminated partial
 * lines included; and per-request resets (`startsRequest`).
 */
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { OutputTooLargeError, readJsonLines } from "../../src/main/agentCommand";
import { keptBytes } from "../../src/main/keptBytes";

function spawnScript(script: string) {
  return spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
}

const printing = (lines: readonly string[]) =>
  lines.map((line) => `console.log(${JSON.stringify(line)});`).join("");

describe("readJsonLines output cap boundaries (#3815, #3955)", () => {
  // protects=what a stream prints that isn't kept never counts, however much of it comes, and the kept bytes stop the run one byte past maxBytes (#3955); fails_when=progress or dropped lines count, or the boundary is off by one
  it("counts only the messages it keeps, up to exact maxBytes", async () => {
    const done = JSON.stringify({ type: "done", v: "z".repeat(40) });
    const tick = JSON.stringify({ type: "tick", x: "a".repeat(200) });
    // 500 ticks of progress: far more than the cap, none of it kept.
    const stream = [...Array.from({ length: 500 }, () => tick), done];
    const read = (maxBytes: number) =>
      readJsonLines(spawnScript(printing(stream)), {
        agent: "Test",
        signal: new AbortController().signal,
        kept: keptBytes(maxBytes),
        lineMaxBytes: 1_000,
        counted: (m) => m.type !== "tick",
        onMessage: (m) => (m.type === "done" ? m : undefined),
      });
    await expect(read(Buffer.byteLength(done))).resolves.toEqual(JSON.parse(done));
    await expect(read(Buffer.byteLength(done) - 1)).rejects.toThrow(OutputTooLargeError);
  });

  // protects=what a reader counts it keeps of messages that don't count whole stops the run past the most, and a piece let go while reading the message that replaces it never counts beside it (#3955); fails_when=pieces kept of uncounted messages grow without bound, or a message is judged before it has let go what it replaces
  it("counts the pieces a reader keeps, once it has read the message", async () => {
    const piece = JSON.stringify({ type: "piece" });
    const whole = JSON.stringify({ type: "whole", d: "w".repeat(100) });
    const done = JSON.stringify({ type: "done" });
    const read = (lines: readonly string[], max: number) => {
      const kept = keptBytes(max);
      return readJsonLines(spawnScript(printing(lines)), {
        agent: "Test",
        signal: new AbortController().signal,
        kept,
        lineMaxBytes: 1_000,
        counted: (m) => m.type !== "piece",
        onMessage: (m) => {
          if (m.type === "piece") kept.hold("streamed", 600);
          if (m.type === "whole") kept.hold("streamed", 0);
          return m.type === "done" ? m : undefined;
        },
      });
    };
    const held = 600 + Buffer.byteLength("streamed") + 64;
    const after = Buffer.byteLength(whole) + Buffer.byteLength(done);
    // Held, and the whole message as it is read, pass the most together; once it is read, only
    // the whole counts.
    await expect(read([piece, whole, done], held)).resolves.toEqual({ type: "done" });
    await expect(read([piece, done], held - 1)).rejects.toThrow(OutputTooLargeError);
    await expect(read([whole, done], after - 1)).rejects.toThrow(OutputTooLargeError);
  });

  // protects=one line longer than lineMaxBytes stops the run whether or not it is kept, and a line of exactly lineMaxBytes passes (#3955); fails_when=a dropped line of any size is read whole, or the boundary is off by one
  it("bounds each line, counted or not, at exact lineMaxBytes", async () => {
    const picture = JSON.stringify({ type: "picture", data: "p".repeat(300) });
    const done = JSON.stringify({ type: "done" });
    const read = (lineMaxBytes: number) =>
      readJsonLines(spawnScript(printing([picture, done])), {
        agent: "Test",
        signal: new AbortController().signal,
        kept: keptBytes(Buffer.byteLength(done)),
        lineMaxBytes,
        counted: (m) => m.type !== "picture",
        onMessage: (m) => (m.type === "done" ? m : undefined),
      });
    await expect(read(Buffer.byteLength(picture))).resolves.toEqual({ type: "done" });
    await expect(read(Buffer.byteLength(picture) - 1)).rejects.toThrow(OutputTooLargeError);
  });

  // protects=an unterminated partial line split across stdout chunks is capped at lineMaxBytes without waiting for a newline (#3815); fails_when=unbounded partial stdout accumulates in memory or stops below lineMaxBytes
  it("stops an unterminated partial line one byte past lineMaxBytes and lets an exact-size partial line finish", async () => {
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
          kept: keptBytes(cap),
          lineMaxBytes: cap,
          onMessage: (m) => (m.type === "done" ? m : undefined),
        },
      ),
    ).resolves.toEqual(JSON.parse(exactLine));

    // One byte over lineMaxBytes without ever sending a newline stops immediately.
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
          kept: keptBytes(cap),
          lineMaxBytes: cap,
          onMessage: () => undefined,
        },
      ),
    ).rejects.toThrow(OutputTooLargeError);
  });

  // protects=startsRequest resets the kept bytes for the next request while keeping the boundary exact for both requests (#3815); fails_when=bytes from request 1 bleed into request 2 or request 2 exceeds its own cap
  it("resets the kept bytes on startsRequest while enforcing exact cap per request", async () => {
    const line1 = JSON.stringify({ type: "chunk", d: "a".repeat(80) });
    const start2 = JSON.stringify({ type: "start" });
    const line2 = JSON.stringify({ type: "chunk", d: "b".repeat(80) });
    const done = JSON.stringify({ type: "done" });
    const cap = Buffer.byteLength(start2) + Buffer.byteLength(line2) + Buffer.byteLength(done);
    const read = (maxBytes: number) =>
      readJsonLines(spawnScript(printing([line1, start2, line2, done])), {
        agent: "Test",
        signal: new AbortController().signal,
        kept: keptBytes(maxBytes),
        lineMaxBytes: 1_000,
        startsRequest: (m) => m.type === "start",
        onMessage: (m) => (m.type === "done" ? m : undefined),
      });

    // Both requests together exceed the cap, but each is within it.
    expect(Buffer.byteLength(line1) + cap).toBeGreaterThan(cap);
    await expect(read(cap)).resolves.toEqual({ type: "done" });
    // Request 2 one byte over its cap still stops.
    await expect(read(cap - 1)).rejects.toThrow(OutputTooLargeError);
  });
});
