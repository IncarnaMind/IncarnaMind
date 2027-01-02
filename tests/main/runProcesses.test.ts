/**
 * The processes a run of the User's own AI started, in a Note's conversation (#3653): only one
 * still running as it was seen is ever signalled, and what a crash left running ends at the next
 * start.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
import { leftOnWindows, windowsProcessesOf } from "../../src/main/leftRunsWindows";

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

describe("which processes a forced end left running on Windows", () => {
  const noted = [{ pid: 40, pgid: 0, started: "2026-12-24T18:00:01.000Z" }];
  // protects=the times WMI gives with an offset from UTC are compared with the noted ones, the program under a command that has ended is found, and a process that only has a noted number, or a parent's, is left alone; fails_when=the program goes on after the next start, or a process of the User's is ended
  it.each([
    [
      "the run's own process",
      ["40 7 20261224180000.900000+000", "41 40 20261224180001.200000+000"],
      [40],
    ],
    ["the one its ended command started", ["41 40 20261224190001.200000+060"], [41]],
    ["none with a number used again", ["40 7 20261224183000.000000+000"], []],
    ["none started later under a number used again", ["41 40 20261224183000.000000+000"], []],
    ["none of an unreadable line", ["40 7", "40 7 later", ""], []],
  ])("ends %s", (_what, lines, left) => {
    expect(leftOnWindows(noted, windowsProcessesOf(lines.join("\r\n")))).toEqual(left);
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

  // protects=a run begun while the start still lists the processes keeps going and stays noted, also under a number a left run had; fails_when=the first question after a crash is ended by the look for what the crash left (#5168)
  it.skipIf(process.platform === "win32")("leaves a run begun meanwhile alone", async () => {
    const folder = await mkdtemp(join(tmpdir(), "own-ai-running-meanwhile-"));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    const pid = child.pid ?? 0;
    const file = join(folder, `${pid}.json`);
    const started = startOf(pid);
    const run = JSON.stringify([{ pid, pgid: pid, started }]);
    try {
      await writeFile(file, JSON.stringify([{ pid, pgid: pid, started: "before the crash" }]));
      await endLeftRuns(folder, async () => {
        createProcessRecordWriter(folder, pid).noteSync(JSON.parse(run));
        return [row(pid, process.pid, pid, started)];
      });
      expect(alive(pid)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(run);
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
      await rm(folder, { recursive: true, force: true });
    }
  });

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
        const left = await copyRecordFolder(folder);
        await writeFile(join(left, "empty.json"), "");
        await writeFile(join(left, "partial.json.tmp"), "[");
        await endLeftRuns(left);
        expect(warn).not.toHaveBeenCalled();
        expect(await readdir(left)).toEqual([]);
        await rm(left, { recursive: true, force: true });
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

  // protects=closing a live persistent JSON process with buffered valid JSON stdout resumes the stream so close finishes right away without hitting STOP_WAIT_MS or logging a warning, and keeps stdin/child error listeners attached during drain so pending writes do not emit uncaught EPIPE; fails_when=removing the data listener pauses stdout and stalls close for 5 s with console.warn or removing error listeners early lets EPIPE escape
  it("drains buffered stdout immediately on close without waiting, warning, or uncaught EPIPE", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        'const rl=require("readline").createInterface({input:process.stdin});rl.on("line",()=>{process.stdout.write(JSON.stringify({ready:true})+"\\n"+JSON.stringify({pad:"x".repeat(131072)})+"\\n");});',
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const proc = openPersistentJsonProcess(child, {
      agent: "Claude Code",
      end: () => {
        child.kill("SIGKILL");
      },
    });
    try {
      // Complete one valid turn so the process is proven alive and stdout holds unread buffered JSON.
      const ready = await proc.runTurn<boolean>({
        signal: new AbortController().signal,
        kept: keptBytes(1024),
        lineMaxBytes: MAX_LINE_BYTES,
        begin(stdin) {
          stdin.write('{"ping":true}\n');
        },
        onMessage(message) {
          return message.ready === true ? true : undefined;
        },
      });
      expect(ready).toBe(true);
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      // Queue a large stdin write right before close to verify EPIPE is absorbed during drain.
      child.stdin?.write(`${JSON.stringify({ big: "y".repeat(262144) })}\n`);
      const started = performance.now();
      await proc.close();
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });

  // protects=an idle paused warm session with only baseline children runs one /bin/ps look per 30 s and no more; a request-started child keeps 2 s looks for as long as it lives and falls back to 30 s at the first look after it is gone (#4184); fails_when=idle polling runs faster than 30 s, a live request-started child drops back to 30 s after equal looks, or polling fails to drop back to 30 s once the child exits
  it.skipIf(process.platform === "win32")(
    "polls an idle paused session once per 30 s, keeps 2 s while a non-baseline child lives, and falls back to 30 s once it is gone",
    async () => {
      vi.useFakeTimers();
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const pid = child.pid ?? 0;
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      let currentRows: ProcessRow[] = [
        row(pid, process.pid, pid, "Mon Dec 14 10:00:00 2026"),
        row(pid + 1000, pid, pid, "Mon Dec 14 10:00:00 2026"),
      ];
      let polls = 0;
      const list = async (): Promise<ProcessRow[]> => {
        polls += 1;
        return currentRows;
      };
      try {
        const tree = wholeTree(child, closed, undefined, list);
        await Promise.resolve();
        expect(polls).toBe(1);

        // First pause at open records fixed children as baseline: slow 30 s look only.
        tree.pause();
        await Promise.resolve();
        const afterOpenPause = polls;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(polls).toBe(afterOpenPause + 4);

        // Active turn leaves only the same fixed child: back to 30 s slow look immediately.
        tree.resume();
        await Promise.resolve();
        tree.pause();
        await Promise.resolve();
        const afterQuietTurn = polls;
        await vi.advanceTimersByTimeAsync(90_000);
        expect(polls).toBe(afterQuietTurn + 3);

        // Active turn leaves a request-started child: stays on 2 s looks past any number of equal looks.
        tree.resume();
        await Promise.resolve();
        currentRows = [
          ...currentRows,
          row(pid + 2000, pid, pid + 2000, "Mon Dec 14 10:05:00 2026"),
        ];
        tree.pause();
        await Promise.resolve();
        const afterBusyPause = polls;
        await vi.advanceTimersByTimeAsync(24_000);
        expect(polls).toBe(afterBusyPause + 12);

        // Once the request-started child exits, the very first look falls back to 30 s.
        currentRows = currentRows.filter((each) => each.pid !== pid + 2000);
        await vi.advanceTimersByTimeAsync(2_000);
        const afterChildGone = polls;
        expect(afterChildGone).toBe(afterBusyPause + 13);
        await vi.advanceTimersByTimeAsync(28_000);
        expect(polls).toBe(afterChildGone);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(polls).toBe(afterChildGone + 1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(polls).toBe(afterChildGone + 3);

        // A slow look finding a non-baseline process brings back 2 s looks until nothing outside baseline lives.
        currentRows = [
          ...currentRows,
          row(pid + 3000, pid, pid + 3000, "Mon Dec 14 10:07:00 2026"),
        ];
        await vi.advanceTimersByTimeAsync(30_000);
        const afterSlowDiscovery = polls;
        expect(afterSlowDiscovery).toBe(afterChildGone + 4);
        await vi.advanceTimersByTimeAsync(16_000);
        expect(polls).toBe(afterSlowDiscovery + 8);

        // Removing both the extra process and the baseline child leaves nothing under pid -> 30 s at once.
        currentRows = [row(pid, process.pid, pid, "Mon Dec 14 10:00:00 2026")];
        await vi.advanceTimersByTimeAsync(2_000);
        const afterEmpty = polls;
        expect(afterEmpty).toBe(afterSlowDiscovery + 9);
        await vi.advanceTimersByTimeAsync(28_000);
        expect(polls).toBe(afterEmpty);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(polls).toBe(afterEmpty + 1);
      } finally {
        vi.useRealTimers();
        if (alive(pid)) process.kill(pid, "SIGKILL");
      }
    },
  );
});

const readPidFile = async (path: string, timeoutMs = 15_000): Promise<number> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const raw = readFileSync(path, "utf8").trim();
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed > 1) return parsed;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for pid file ${path}`);
};

const waitUntilDead = async (pid: number, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && alive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const pgidOf = (pid: number): number =>
  Number(
    execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    }).trim(),
  );

const copyRecordFolder = async (from: string): Promise<string> => {
  const copy = await mkdtemp(join(tmpdir(), "own-ai-crash-copy-"));
  for (const name of await readdir(from)) {
    if (name.endsWith(".json")) await copyFile(join(from, name), join(copy, name));
  }
  return copy;
};

const realPsList = (): Promise<ProcessRow[] | null> =>
  new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-axo", "pid=,ppid=,pgid=,lstart="],
      { maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } },
      (error, out) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(
          out.split("\n").flatMap((line) => {
            const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*\S)\s*$/.exec(line);
            if (!match) return [];
            const [, pid, ppid, pgid, started = ""] = match;
            return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), started }];
          }),
        );
      },
    );
  });

const killPidSafely = (pid: number | undefined): void => {
  if (!pid || pid <= 1) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already exited.
  }
};

describe("paused warm session tracks delayed and detached descendants (#4184)", () => {
  const shapeOneCases = [
    { bState: "alive", ending: "end" },
    { bState: "gone", ending: "end" },
    { bState: "alive", ending: "crash" },
    { bState: "gone", ending: "crash" },
  ] as const;

  for (const { bState, ending } of shapeOneCases) {
    // protects=a background command started during a turn that spawns a setsid grandchild after pause is still ended on end() and after a crash whether its parent exited or stayed alive (#4184); fails_when=pausing stops watching the new background process and misses the detached grandchild
    it.skipIf(process.platform === "win32")(
      `shape 1 (setsid grandchild after pause): B ${bState}, ${ending}() ends G`,
      async () => {
        const work = await mkdtemp(join(tmpdir(), "own-ai-shape1-"));
        const folder = join(work, "records");
        const bPidFile = join(work, "b.pid");
        const gPidFile = join(work, "g.pid");
        const bHoldMs = bState === "alive" ? 25_000 : 3_500;
        const helperScript = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.stdin.setEncoding("utf8");
process.stdin.once("data", () => {
  const b = spawn(process.execPath, ["-e", \`
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    writeFileSync(\${JSON.stringify(process.argv[1])}, String(process.pid));
    setTimeout(() => {
      const g = spawn("sleep", ["1000"], { detached: true, stdio: "ignore" });
      writeFileSync(\${JSON.stringify(process.argv[2])}, String(g.pid));
      g.unref();
      setTimeout(() => process.exit(0), \${Number(process.argv[3])});
    }, 2200);
  \`], { stdio: "ignore" });
  b.unref();
});
setInterval(() => {}, 1000);
`;
        const child = spawn(
          process.execPath,
          ["-e", helperScript, bPidFile, gPidFile, String(bHoldMs)],
          { detached: true, stdio: ["pipe", "ignore", "ignore"] },
        );
        const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
        let bPid = 0;
        let gPid = 0;
        let crashFolder: string | null = null;
        try {
          const tree = wholeTree(child, closed, folder);
          // Wait for initial look at open, then perform the open-time baseline pause.
          await vi.waitFor(() => {
            expect(existsSync(join(folder, `${child.pid}.json`))).toBe(true);
          });
          tree.pause();
          await new Promise((resolve) => setTimeout(resolve, 400));

          // Turn starts: spawn B (which will start detached G 2.2 s later), then pause at ~0.4 s.
          tree.resume();
          child.stdin?.write("go\n");
          bPid = await readPidFile(bPidFile);
          expect(alive(bPid)).toBe(true);
          expect(existsSync(gPidFile)).toBe(false);
          tree.pause();

          // Wait for G to appear after pause, and confirm G leads its own session/group.
          gPid = await readPidFile(gPidFile);
          expect(alive(gPid)).toBe(true);
          expect(pgidOf(gPid)).toBe(gPid);

          if (bState === "gone") {
            await waitUntilDead(bPid, 10_000);
            expect(alive(bPid)).toBe(false);
            await new Promise((resolve) => setTimeout(resolve, 400));
          } else {
            // Give the 2 s fast look time to capture G while B is still alive.
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            expect(alive(bPid)).toBe(true);
          }
          expect(alive(gPid)).toBe(true);

          if (ending === "end") {
            tree.end();
          } else {
            crashFolder = await copyRecordFolder(folder);
            await endLeftRuns(crashFolder);
          }
          await waitUntilDead(gPid, 8_000);
          expect(alive(gPid)).toBe(false);
        } finally {
          killPidSafely(gPid);
          killPidSafely(bPid);
          killPidSafely(child.pid);
          if (crashFolder) await rm(crashFolder, { recursive: true, force: true });
          await rm(work, { recursive: true, force: true });
        }
      },
      30_000,
    );
  }

  // protects=a background shell leading its own process group that starts a plain background child after pause and exits still has that child ended by end() (#4184); fails_when=pausing stops watching the new background shell and end() misses its reparented child
  it.skipIf(process.platform === "win32")(
    "shape 2 (group-leading background shell spawns plain sleep after pause and exits): end() ends G",
    async () => {
      const work = await mkdtemp(join(tmpdir(), "own-ai-shape2-"));
      const folder = join(work, "records");
      const bPidFile = join(work, "b.pid");
      const gPidFile = join(work, "g.pid");
      const shellCmd = `echo $$ > "${bPidFile}"; sleep 2.2; sleep 1000 </dev/null >/dev/null 2>&1 & echo $! > "${gPidFile}"; sleep 3.5`;
      const helperScript = `
const { spawn } = require("node:child_process");
process.stdin.setEncoding("utf8");
process.stdin.once("data", () => {
  const b = spawn("/bin/sh", ["-c", process.argv[1]], { detached: true, stdio: "ignore" });
  b.unref();
});
setInterval(() => {}, 1000);
`;
      const child = spawn(process.execPath, ["-e", helperScript, shellCmd], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      let bPid = 0;
      let gPid = 0;
      try {
        const tree = wholeTree(child, closed, folder);
        await vi.waitFor(() => {
          expect(existsSync(join(folder, `${child.pid}.json`))).toBe(true);
        });
        tree.pause();
        await new Promise((resolve) => setTimeout(resolve, 400));

        tree.resume();
        child.stdin?.write("go\n");
        bPid = await readPidFile(bPidFile);
        expect(alive(bPid)).toBe(true);
        expect(pgidOf(bPid)).toBe(bPid);
        expect(existsSync(gPidFile)).toBe(false);
        tree.pause();

        gPid = await readPidFile(gPidFile);
        expect(alive(gPid)).toBe(true);
        expect(pgidOf(gPid)).toBe(bPid);

        await waitUntilDead(bPid, 10_000);
        expect(alive(bPid)).toBe(false);
        expect(alive(gPid)).toBe(true);

        tree.end();
        await waitUntilDead(gPid, 8_000);
        expect(alive(gPid)).toBe(false);
      } finally {
        killPidSafely(gPid);
        killPidSafely(bPid);
        killPidSafely(child.pid);
        await rm(work, { recursive: true, force: true });
      }
    },
    30_000,
  );

  // protects=a command started between an in-flight look's snapshot and pause() is still recorded by pause()'s own follow-up look so a crash ends it (#4184); fails_when=the in-flight guard drops pause()'s look
  it.skipIf(process.platform === "win32")(
    "records a command started between an in-flight look and pause() so a crash ends it",
    async () => {
      const work = await mkdtemp(join(tmpdir(), "own-ai-inflight-"));
      const folder = join(work, "records");
      const cPidFile = join(work, "c.pid");
      const helperScript = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.stdin.setEncoding("utf8");
process.stdin.once("data", () => {
  const c = spawn("sleep", ["1000"], { detached: true, stdio: "ignore" });
  writeFileSync(process.argv[1], String(c.pid));
  c.unref();
});
setInterval(() => {}, 1000);
`;
      const child = spawn(process.execPath, ["-e", helperScript, cPidFile], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      let cPid = 0;
      let crashFolder: string | null = null;
      let holdNext = false;
      let markHeld = () => {};
      let releaseHeld = () => {};
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const released = new Promise<void>((resolve) => {
        releaseHeld = resolve;
      });
      const list = async (): Promise<ProcessRow[] | null> => {
        const snapshot = await realPsList();
        if (holdNext) {
          holdNext = false;
          markHeld();
          await released;
        }
        return snapshot;
      };
      try {
        const tree = wholeTree(child, closed, folder, list);
        await vi.waitFor(() => {
          expect(existsSync(join(folder, `${child.pid}.json`))).toBe(true);
        });
        tree.pause();
        await new Promise((resolve) => setTimeout(resolve, 400));

        // Hold resume()'s look in flight after its /bin/ps snapshot, spawn C, then call pause().
        holdNext = true;
        tree.resume();
        await held;

        child.stdin?.write("go\n");
        cPid = await readPidFile(cPidFile);
        expect(alive(cPid)).toBe(true);
        expect(pgidOf(cPid)).toBe(cPid);

        // pause() arrives while the earlier look is still in flight; its own look must run right after.
        tree.pause();
        releaseHeld();

        // Allow pause()'s follow-up look and async record write to finish (well under the 2 s timer).
        await new Promise((resolve) => setTimeout(resolve, 800));
        crashFolder = await copyRecordFolder(folder);
        await endLeftRuns(crashFolder);
        await waitUntilDead(cPid, 8_000);
        expect(alive(cPid)).toBe(false);
      } finally {
        releaseHeld();
        killPidSafely(cPid);
        killPidSafely(child.pid);
        if (crashFolder) await rm(crashFolder, { recursive: true, force: true });
        await rm(work, { recursive: true, force: true });
      }
    },
    30_000,
  );

  for (const ending of ["end", "crash"] as const) {
    // protects=a request-started background process that waits 12 s after pause before spawning a setsid grandchild and exiting is still watched every 2 s so both end() and crash cleanup end G (#4184); fails_when=equal looks settle polling back to 30 s while B still lives and G escapes before the next slow look
    it.skipIf(process.platform === "win32")(
      `late detached child (12 s after pause, B exits at 15 s): ${ending}() ends G`,
      async () => {
        const work = await mkdtemp(join(tmpdir(), "own-ai-late-"));
        const folder = join(work, "records");
        const bPidFile = join(work, "b.pid");
        const gPidFile = join(work, "g.pid");
        const helperScript = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.stdin.setEncoding("utf8");
process.stdin.once("data", () => {
  const b = spawn(process.execPath, ["-e", \`
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    writeFileSync(\${JSON.stringify(process.argv[1])}, String(process.pid));
    setTimeout(() => {
      const g = spawn("sleep", ["1000"], { detached: true, stdio: "ignore" });
      writeFileSync(\${JSON.stringify(process.argv[2])}, String(g.pid));
      g.unref();
      setTimeout(() => process.exit(0), 3500);
    }, 12000);
  \`], { stdio: "ignore" });
  b.unref();
});
setInterval(() => {}, 1000);
`;
        const child = spawn(process.execPath, ["-e", helperScript, bPidFile, gPidFile], {
          detached: true,
          stdio: ["pipe", "ignore", "ignore"],
        });
        const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
        let bPid = 0;
        let gPid = 0;
        let crashFolder: string | null = null;
        try {
          const tree = wholeTree(child, closed, folder);
          await vi.waitFor(() => {
            expect(existsSync(join(folder, `${child.pid}.json`))).toBe(true);
          });
          tree.pause();
          await new Promise((resolve) => setTimeout(resolve, 400));

          tree.resume();
          child.stdin?.write("go\n");
          bPid = await readPidFile(bPidFile);
          expect(alive(bPid)).toBe(true);
          expect(existsSync(gPidFile)).toBe(false);
          tree.pause();

          // Wait for B to sleep 12 s, spawn setsid G, hold 3.5 s, and exit.
          gPid = await readPidFile(gPidFile, 25_000);
          expect(alive(gPid)).toBe(true);
          expect(pgidOf(gPid)).toBe(gPid);

          await waitUntilDead(bPid, 10_000);
          expect(alive(bPid)).toBe(false);
          await new Promise((resolve) => setTimeout(resolve, 400));
          expect(alive(gPid)).toBe(true);

          if (ending === "end") {
            tree.end();
          } else {
            crashFolder = await copyRecordFolder(folder);
            await endLeftRuns(crashFolder);
          }
          await waitUntilDead(gPid, 8_000);
          expect(alive(gPid)).toBe(false);
        } finally {
          killPidSafely(gPid);
          killPidSafely(bPid);
          killPidSafely(child.pid);
          if (crashFolder) await rm(crashFolder, { recursive: true, force: true });
          await rm(work, { recursive: true, force: true });
        }
      },
      45_000,
    );
  }
});
