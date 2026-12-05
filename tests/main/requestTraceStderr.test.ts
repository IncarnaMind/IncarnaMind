import { once } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { MAX_TRACE_DATA_BYTES } from "../../src/core/agents/requestTrace";
import { recordStderr } from "../../src/main/requestTraceStderr";

async function recorded(chunks: readonly string[]) {
  const stream = new PassThrough();
  const lines: string[] = [];
  recordStderr(stream, (line) => lines.push(line));
  const ended = once(stream, "end");
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  await ended;
  return lines;
}

it("marks an oversized stderr line and still records later lines", async () => {
  const waves = "波".repeat(MAX_TRACE_DATA_BYTES / 3);
  expect(await recorded([waves, "a", "b", "same line\n继续\r\n", "last line"])).toEqual([
    "[truncated]",
    "继续",
    "last line",
  ]);
});

it("suppresses a private key whose opening delimiter spans chunks past the cap", async () => {
  expect(
    await recorded([
      "x".repeat(MAX_TRACE_DATA_BYTES - 3),
      "-----BE",
      "GIN OPEN",
      "SSH PRIVATE KEY---",
      "--\nprivate material\n-----EN",
      "D OPENSSH PRIVATE KEY-----\n",
      "next safe line\n",
    ]),
  ).toEqual(["[redacted]", "next safe line"]);
});
