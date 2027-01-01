import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

vi.mock("node:child_process", async () => {
  const { writeFileSync } = await import("node:fs");
  return {
    execFile: vi.fn((program: string, args: string[], done: (error: null, out: string) => void) => {
      if (program === "ffmpeg") {
        const wav = Buffer.alloc(20 + 32_000);
        wav.write("data", 12);
        wav.writeUInt32LE(32_000, 16);
        writeFileSync(args.at(-1) ?? "", wav);
      }
      done(null, "");
    }),
  };
});

import { buildLongCallTurns } from "../../e2e/stress/meetings/audio";
import { generateMeetingAudio } from "../../e2e/stress/meetings/generateAudio";

test("a generated audio artifact supplies both languages and sides without another speech program", async () => {
  const folder = await mkdtemp(join(tmpdir(), "meeting-audio-"));
  try {
    await generateMeetingAudio(folder);
    expect((await readdir(folder)).filter((name) => name.endsWith(".wav"))).toHaveLength(20);
    vi.mocked(execFile).mockClear();
    for (const language of ["en", "zh-CN"] as const) {
      const turns = await buildLongCallTurns(folder, language, 120_000, 0, { requireCached: true });
      expect(new Set(turns.map((turn) => turn.side))).toEqual(new Set(["me", "them"]));
      expect(turns.every((turn) => turn.samples.length > 0)).toBe(true);
    }
    expect(execFile).not.toHaveBeenCalled();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a missing audio artifact fails without starting a speech program", async () => {
  const folder = await mkdtemp(join(tmpdir(), "meeting-audio-missing-"));
  try {
    vi.mocked(execFile).mockClear();
    await expect(
      buildLongCallTurns(folder, "en", 1000, 0, { requireCached: true }),
    ).rejects.toThrow("Missing meeting speech fixture");
    expect(execFile).not.toHaveBeenCalled();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
