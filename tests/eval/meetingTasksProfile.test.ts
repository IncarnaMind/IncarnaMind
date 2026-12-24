import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { readCall } from "../../eval/ownAiLive/meetingTasks/call";
import type { MeetingTasksReport } from "../../eval/ownAiLive/meetingTasks/run";

const ROOT = resolve(__dirname, "../..");
const run = promisify(execFile);
const LOADER = [
  "--disable-warning=ExperimentalWarning",
  "--import",
  "./eval/ownAiLive/tsLoader.mjs",
];

test("--shapes meeting-tasks writes notes on a whole call with no network, and they can be scored again (#3602)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meeting-tasks-"));
  try {
    const args = [
      ...LOADER,
      ...["eval/ownAiLive/profile.ts", "--program", "claude-code", "--shapes", "meeting-tasks"],
      ...["--dry-run", "--out", join(dir, "report.md")],
    ];
    await run(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, EVAL_MEETING_CALLS: "zh-weekly" },
    });
    const file = join(dir, "report.json");
    const report = JSON.parse(await readFile(file, "utf8")) as MeetingTasksReport;
    expect(report.notes).toHaveLength(1);
    expect(report.notes[0]).toMatchObject({
      call: "zh-weekly",
      lines: readCall("zh-weekly").lines.length,
      inRequest: true,
      errors: [],
    });
    expect(report.notes[0]?.entries.length).toBeGreaterThan(0);
    const again = await run(
      process.execPath,
      [...LOADER, "eval/ownAiLive/meetingTasks/score.ts", file],
      { cwd: ROOT },
    );
    expect(await readFile(join(dir, "report.md"), "utf8")).toContain(again.stdout.trim());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
