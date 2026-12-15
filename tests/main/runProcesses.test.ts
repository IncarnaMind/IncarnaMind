/**
 * The processes a run of the User's own AI started, in a Note's conversation (#3653): only one
 * still running as it was seen is ever signalled, and what a crash left running ends at the next
 * start.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  endLeftRuns,
  MAX_LINE_BYTES,
  openPersistentJsonProcess,
  type ProcessRow,
  stillOurs,
  wholeTree,
} from "../../src/main/agentCommand";
import {
  createProcessRecordWriter,
  listProcessRecordNames,
  writeProcessRecord,
} from "../../src/main/agentProcessRecords";
import { keptBytes } from "../../src/main/keptBytes";

const row = (pid: number, ppid: number, pgid: number, started: string): ProcessRow => ({
  pid,
  ppid,
  pgid,
  started,
});

describe("which processes are still a run's", () => {
  // protects=a process id seen under a run and reused since by another process (a different start) is never signalled, nor the group it now leads; fails_when=a reused id of the User's is killed
  it("leaves alone an id reused since it was seen", () => {
    const seen = [
      { pid: 40, pgid: 40, started: "Tue Nov 24 10:00:01 2026" },
      { pid: 41, pgid: 41, started: "Tue Nov 24 10:00:02 2026" },
    ];
    const rows = [
      row(40, 1, 40, "Tue Nov 24 10:00:01 2026"),
      row(41, 1, 41, "Tue Nov 24 10:07:30 2026"),
    ];
    expect(stillOurs(seen, rows)).toEqual({ pids: [40], groups: [40] });
  });

  // protects=while the run itself still runs, what is under it now is its own, seen before or not, and so is its group; fails_when=a command started since the last look is left running
  it("takes what is under the run now while it runs", () => {
    const rows = [row(30, 1, 30, "a"), row(31, 30, 31, "b"), row(32, 31, 31, "c")];
    expect(stillOurs([], rows, { pid: 30, running: true })).toEqual({
      pids: [31, 32],
      groups: [31, 30],
    });
    expect(stillOurs([], rows, { pid: 30, running: false })).toEqual({ pids: [], groups: [] });
  });
});

const startOf = (pid: number) =>
  execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  }).trim();

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("what a run left running when IncarnaMind crashed", () => {
  // protects=at its next start IncarnaMind ends what a run noted it started and still runs as noted, and forgets the note; one noted with another start is left alone; fails_when=a crash leaves a command running for good, or the sweep kills a process that only has a noted id
  it.skipIf(process.platform === "win32")(
    "ends at the next start what still runs as noted, and only that",
    async () => {
      const folder = await mkdtemp(join(tmpdir(), "own-ai-running-"));
      const sleep = () =>
        spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          detached: true,
          stdio: "ignore",
        });
      const left = sleep();
      const other = sleep();
      const [leftPid, otherPid] = [left.pid ?? 0, other.pid ?? 0];
      try {
        await writeFile(
          join(folder, "4242.json"),
          JSON.stringify([
            { pid: leftPid, pgid: leftPid, started: startOf(leftPid) },
            { pid: otherPid, pgid: otherPid, started: "Thu Jan  1 00:00:00 1970" },
          ]),
        );
        await endLeftRuns(folder);
        for (let wait = 0; wait < 30 && alive(leftPid); wait++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(alive(leftPid)).toBe(false);
        expect(alive(otherPid)).toBe(true);
        expect(await readdir(folder)).toEqual([]);
      } finally {
        for (const pid of [leftPid, otherPid]) if (alive(pid)) process.kill(pid, "SIGKILL");
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  // protects=with no folder of notes, the start goes on; fails_when=a first start fails on a folder not made yet
  it("goes on when nothing was noted", async () => {
    const folder = join(tmpdir(), "own-ai-running-none");
    await expect(endLeftRuns(folder)).resolves.toBeUndefined();
    expect(existsSync(folder)).toBe(false);
  });

  // protects=quitting mid-run never leaves a truncated process record on disk, and an empty leftover file does not warn or block ending valid runs (#4226); fails_when=wholeTree leaves an empty JSON file on abrupt exit or endLeftRuns warns on empty leftovers
  it.skipIf(process.platform === "win32")(
    "writes process records atomically on shutdown and cleans empty leftovers without error",
    async () => {
      const folder = await mkdtemp(join(tmpdir(), "own-ai-running-atomic-"));
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const pid = child.pid ?? 0;
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const tree = wholeTree(child, closed, folder);
        // Simulate abrupt quit immediately on end() with zero async ticks awaited after end().
        tree.end();
        const file = join(folder, `${pid}.json`);
        expect(existsSync(file)).toBe(true);
        const parsed = JSON.parse(readFileSync(file, "utf8")) as { pid: number }[];
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed.some((entry) => entry.pid === pid)).toBe(true);

        // A stray empty leftover file and a stray .tmp file are removed cleanly without warning.
        await writeFile(join(folder, "empty.json"), "");
        await writeFile(join(folder, "partial.json.tmp"), "[");
        await endLeftRuns(folder);
        expect(warn).not.toHaveBeenCalled();
        expect(await readdir(folder)).toEqual([]);
      } finally {
        warn.mockRestore();
        if (alive(pid)) process.kill(pid, "SIGKILL");
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  // protects=an older queued or in-flight note() write never overwrites a newer noteSync() shutdown snapshot; fails_when=a descendant recorded at shutdown disappears after pending async writes settle
  it("keeps the shutdown noteSync snapshot when an older async note write is in flight", async () => {
    const folder = await mkdtemp(join(tmpdir(), "own-ai-running-race-"));
    try {
      const writer = createProcessRecordWriter(folder, 9001);
      const root = { pid: 9001, pgid: 9001, started: "a" };
      const descendant = { pid: 9002, pgid: 9002, started: "b" };
      for (let i = 0; i < 8; i += 1) {
        writer.note([root]);
        writer.noteSync([root, descendant]);
        await writer.forget(false);
        const saved = JSON.parse(readFileSync(join(folder, "9001.json"), "utf8")) as {
          pid: number;
        }[];
        expect(saved.map((entry) => entry.pid)).toEqual([9001, 9002]);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  // protects=listing process records concurrently with a live writer deletes abandoned .tmp files from prior runs on every platform without touching the in-flight writer's .tmp file before rename (#4230); fails_when=listProcessRecordNames deletes the live .tmp file and rename throws ENOENT
  it("keeps a live writer's .tmp file when listProcessRecordNames interleaves before rename", async () => {
    const folder = await mkdtemp(join(tmpdir(), "own-ai-running-list-interleave-"));
    try {
      const staleTmp = join(folder, "8888.json.1.tmp");
      await writeFile(staleTmp, "[");
      const target = join(folder, "9010.json");
      const snapshot = [{ pid: 9010, pgid: 9010, started: "Tue Nov 24 10:00:01 2026" }];

      let reachedWrite: () => void = () => {};
      const atBeforeRename = new Promise<void>((resolve) => {
        reachedWrite = resolve;
      });
      let allowRename: () => void = () => {};
      const resumeRename = new Promise<void>((resolve) => {
        allowRename = resolve;
      });

      const writing = writeProcessRecord(
        folder,
        target,
        1,
        JSON.stringify(snapshot),
        () => true,
        async () => {
          reachedWrite();
          await resumeRename;
        },
      );

      await atBeforeRename;
      expect(await listProcessRecordNames(folder)).toEqual([]);
      expect(existsSync(staleTmp)).toBe(false);
      expect(existsSync(`${target}.1.tmp`)).toBe(true);

      allowRename();
      await writing;
      expect(existsSync(target)).toBe(true);
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(snapshot);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  // protects=startup cleanup running concurrently with a live process-record writer deletes abandoned .tmp files from prior runs but never deletes an in-flight writer's .tmp file before its rename (#4230); fails_when=endLeftRuns removes the live .tmp file and rename throws ENOENT
  it.skipIf(process.platform === "win32")(
    "keeps a live writer's .tmp file when startup cleanup interleaves before rename",
    async () => {
      const folder = await mkdtemp(join(tmpdir(), "own-ai-running-interleave-"));
      try {
        const staleTmp = join(folder, "8888.json.1.tmp");
        await writeFile(staleTmp, "[");
        const target = join(folder, "9011.json");
        const snapshot = [{ pid: 9011, pgid: 9011, started: "Tue Nov 24 10:00:01 2026" }];

        let reachedWrite: () => void = () => {};
        const atBeforeRename = new Promise<void>((resolve) => {
          reachedWrite = resolve;
        });
        let allowRename: () => void = () => {};
        const resumeRename = new Promise<void>((resolve) => {
          allowRename = resolve;
        });

        const writing = writeProcessRecord(
          folder,
          target,
          1,
          JSON.stringify(snapshot),
          () => true,
          async () => {
            reachedWrite();
            await resumeRename;
          },
        );

        await atBeforeRename;
        await endLeftRuns(folder);
        expect(existsSync(staleTmp)).toBe(false);
        expect(existsSync(`${target}.1.tmp`)).toBe(true);

        allowRename();
        await writing;
        expect(existsSync(target)).toBe(true);
        expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(snapshot);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  // protects=a warm session's wholeTree watcher stops polling /bin/ps while idle between turns and resumes during active turns (#4184); fails_when=wholeTree keeps spawning /bin/ps on a 2s interval while paused
  it.skipIf(process.platform === "win32")(
    "pauses periodic process-tree polling while idle and resumes on demand",
    async () => {
      vi.useFakeTimers();
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const pid = child.pid ?? 0;
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      let polls = 0;
      const list = async (): Promise<ProcessRow[]> => {
        polls += 1;
        return [row(pid, process.pid, pid, "Mon Dec 14 10:00:00 2026")];
      };
      try {
        const tree = wholeTree(child, closed, undefined, list);
        await Promise.resolve();
        expect(polls).toBe(1);

        tree.pause();
        await Promise.resolve();
        const atPause = polls;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(polls).toBe(atPause);

        tree.resume();
        await Promise.resolve();
        const atResume = polls;
        expect(atResume).toBeGreaterThan(atPause);
        await vi.advanceTimersByTimeAsync(6_000);
        expect(polls).toBeGreaterThanOrEqual(atResume + 3);

        tree.pause();
        await Promise.resolve();
        const afterSecondPause = polls;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(polls).toBe(afterSecondPause);
      } finally {
        vi.useRealTimers();
        if (alive(pid)) process.kill(pid, "SIGKILL");
      }
    },
  );

  // protects=openPersistentJsonProcess pauses its process-tree watcher while idle and resumes it only while a turn runs (#4184); fails_when=warm session wrappers leave process polling active between turns
  it("pauses and resumes its process tree around turns in openPersistentJsonProcess", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        'process.stdin.setEncoding("utf8");process.stdin.on("data",(d)=>{for(const l of d.split("\\n"))if(l.trim())process.stdout.write(JSON.stringify({ok:true})+"\\n");});',
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const events: string[] = [];
    const tree = {
      pause: () => events.push("pause"),
      resume: () => events.push("resume"),
      end: () => {
        events.push("end");
        child.kill("SIGKILL");
      },
    };
    const proc = openPersistentJsonProcess(child, { agent: "Test", tree });
    try {
      expect(events).toEqual(["pause"]);
      const result = await proc.runTurn<boolean>({
        signal: new AbortController().signal,
        kept: keptBytes(1024),
        lineMaxBytes: MAX_LINE_BYTES,
        begin(stdin) {
          stdin.write('{"go":1}\n');
        },
        onMessage(message) {
          return message.ok === true ? true : undefined;
        },
      });
      expect(result).toBe(true);
      expect(events).toEqual(["pause", "resume", "pause"]);
    } finally {
      await proc.close();
    }
    expect(events).toEqual(["pause", "resume", "pause", "end"]);
  });
});
