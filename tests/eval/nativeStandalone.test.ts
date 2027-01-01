import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runNativeStandalone } from "../../eval/ownAiLive/nativeStandalone";

const fake = join(process.cwd(), "tests/eval/fixtures/nativeStandalone.mjs");

describe.each(["claude-code", "codex"] as const)("%s standalone protocol", (program) => {
  const cwd = mkdtempSync(join(tmpdir(), "native-standalone-"));
  const run = (prompt: string, timeoutMs = 10000) =>
    runNativeStandalone({
      program,
      command: process.execPath,
      commandPrefix: [fake],
      cwd,
      prompt,
      timeoutMs,
    });
  writeFileSync(join(cwd, "file.pdf"), "fixture");
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  it("records first words, reply and opened files", async () => {
    const result = await run("read");
    expect(result.errors).toEqual([]);
    expect(result.firstWordsMs).not.toBeNull();
    expect(result.reply).toBe("hello");
    expect(JSON.stringify(result.toolCalls)).toContain("file.pdf");
  }, 20000);
  it.each([
    ["error", "fake error", 10000],
    ["hang", "Timeout", 100],
    ["invalid", "invalid JSON", 10000],
  ] as const)(
    "reports %s",
    async (prompt, message, timeoutMs) => {
      const result = await run(prompt, timeoutMs);
      expect(result.errors.join(" ")).toContain(message);
    },
    20000,
  );
  it.each([
    ["chinese", "你好"],
    ["multi", "final"],
  ] as const)(
    "keeps the %s reply",
    async (prompt, expected) => {
      const result = await run(prompt);
      expect(result.reply).toBe(expected);
      expect(result.firstWordsMs).not.toBeNull();
    },
    20000,
  );
  it.skipIf(process.platform === "win32")(
    "ends the measured time when the answer arrives",
    async () => {
      const start = Date.now();
      const result = await run("slow-exit");
      expect(result.errors.join(" ")).toContain("did not stop");
      expect(Date.now() - start - (result.finishedAtMs - result.startedAtMs)).toBeGreaterThan(3500);
    },
    20000,
  );
  it.each(
    program === "claude-code"
      ? ["read", "outside", "edit", "shell", "shell-outside"]
      : ["read", "outside", "edit"],
  )(
    "answers %s once",
    async (prompt) => {
      const result = await run(prompt);
      expect(result.errors).toEqual([]);
      expect(result.permissionAsks.map((ask) => ask.answer)).toEqual(["allow_once"]);
      expect(
        result.wireEvents.some(
          (event) =>
            event.kind === "request_permission:response" && event.optionId === "allow-once",
        ),
      ).toBe(true);
    },
    20000,
  );
});
