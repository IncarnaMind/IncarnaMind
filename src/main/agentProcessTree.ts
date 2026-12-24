/**
 * Tracks and ends the whole process tree of an own-AI command run (#3653), including detached
 * descendants that lead their own process groups, and cleans up records left by a crash or forced
 * quit. Persistent warm sessions slow periodic `/bin/ps` polling to 30 s while idle within their
 * open baseline, keeping 2 s polling for as long as any non-baseline descendant lives.
 */
import { type ChildProcess, execFile, execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { stopProcessTree } from "../core/execution";
import {
  createProcessRecordWriter,
  isOwnRecord,
  listProcessRecordNames,
  readProcessRecord,
} from "./agentProcessRecords";
import { endOnWindows, leftOnWindows, listOnWindows } from "./leftRunsWindows";
import { createPausedCadence, TREE_EVERY_MS } from "./processTreeCadence";

/** How long a run asked to end may take to end what it started, before all of it is killed. */
const END_GRACE_MS = 2_000;

/** A process as `ps` lists it: its id, parent and group, and when it started. */
export type ProcessRow = { pid: number; ppid: number; pgid: number; started: string };

/** A process a run started, as it was seen: its id and its start never name another process. */
export type SeenProcess = { pid: number; pgid: number; started: string };

export interface ProcessTreeHandle {
  pause(): void;
  resume(): void;
  end(): void;
}

const PS_ARGS = ["-axo", "pid=,ppid=,pgid=,lstart="];
const PS_OPTIONS = { maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } };

const rowsOf = (out: string): ProcessRow[] =>
  out.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*\S)\s*$/.exec(line);
    if (!match) return [];
    const [, pid, ppid, pgid, started = ""] = match;
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), started }];
  });

/** Each process as `ps` lists it; null when `/bin/ps` failed so callers fall to the safe side. */
const listProcesses = (): Promise<ProcessRow[] | null> =>
  new Promise((resolve) => {
    try {
      execFile("/bin/ps", PS_ARGS, PS_OPTIONS, (error, out) => {
        if (error) {
          console.warn(
            "agentCommand.listProcesses: could not list processes via /bin/ps:",
            error.message,
          );
          resolve(null);
          return;
        }
        resolve(rowsOf(out));
      });
    } catch (error) {
      console.warn("agentCommand.listProcesses: could not spawn /bin/ps:", error);
      resolve(null);
    }
  });

/** The same, at once: for the moment a run is asked to end, when nothing may be awaited. */
function listProcessesNow(): ProcessRow[] | null {
  try {
    return rowsOf(
      execFileSync("/bin/ps", PS_ARGS, { ...PS_OPTIONS, encoding: "utf8", timeout: 2_000 }),
    );
  } catch (error) {
    console.warn("agentCommand.listProcessesNow: could not run /bin/ps:", error);
    return null;
  }
}

/** Every process under `root` in `rows`. */
function treeIn(rows: readonly ProcessRow[], root: number) {
  const under = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const { pid, ppid } of rows) {
      if (under.has(ppid) && !under.has(pid)) {
        under.add(pid);
        grew = true;
      }
    }
  }
  return rows.filter(({ pid }) => under.has(pid) && pid !== root);
}

/**
 * Of the processes a run started, those still running as they were seen, and the groups they
 * lead: an id reused since by a process of the User's is never in it. While `root` runs, what is
 * under it now is the run's too.
 */
export function stillOurs(
  seen: readonly SeenProcess[],
  rows: readonly ProcessRow[],
  root?: { pid: number; running: boolean },
): { pids: number[]; groups: number[] } {
  const now = new Map(rows.map((row) => [row.pid, row]));
  const ours = seen.filter((each) => now.get(each.pid)?.started === each.started);
  const pids = new Set(ours.map((each) => each.pid));
  if (root?.running) for (const each of treeIn(rows, root.pid)) pids.add(each.pid);
  const groups = new Set<number>();
  for (const pid of pids) {
    const row = now.get(pid);
    if (row && row.pgid === pid) groups.add(pid);
  }
  if (root?.running) groups.add(root.pid);
  return { pids: [...pids], groups: [...groups] };
}

const killNow = (target: number) => {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // Gone already.
  }
};

/**
 * Ends what runs of the processes noted in `folder`, each file one run's, that a crash or a forced
 * quit left behind, and forgets them (#3653). Only one that still runs as it was noted.
 */
export async function endLeftRuns(
  folder: string,
  list: () => Promise<ProcessRow[] | null> = listProcesses,
): Promise<void> {
  const left: { file: string; noted: SeenProcess[] | null }[] = [];
  for (const name of await listProcessRecordNames(folder)) {
    const file = join(folder, name);
    if (isOwnRecord(file)) continue;
    try {
      left.push({ file, noted: (await readProcessRecord(file)) as SeenProcess[] | null });
    } catch (error) {
      console.warn("Could not read what a run left running:", error);
      left.push({ file, noted: null });
    }
  }
  if (left.length === 0) return;
  // Runs start while the processes are listed, and one may get a number noted before.
  const end = process.platform === "win32" ? await endingOnWindows() : await endingByGroup(list);
  if (end === null) {
    // Never treat "cannot tell" as "nothing is running": keep the records for the next start.
    console.warn(
      "agentCommand.endLeftRuns: keeping leftover process records because the processes couldn't be listed.",
    );
    return;
  }
  for (const { file, noted } of left) {
    if (noted !== null) await end(noted);
    if (!isOwnRecord(file)) await rm(file, { force: true });
  }
}

type EndNoted = (noted: readonly SeenProcess[]) => Promise<void>;

async function endingByGroup(list: () => Promise<ProcessRow[] | null>): Promise<EndNoted | null> {
  const rows = await list();
  if (rows === null) return null;
  const ownGroup = rows.find((row) => row.pid === process.pid)?.pgid;
  return async (noted) => {
    const { pids, groups } = stillOurs(noted, rows);
    for (const group of groups) if (group > 1 && group !== ownGroup) killNow(-group);
    for (const pid of pids) killNow(pid);
  };
}

async function endingOnWindows(): Promise<EndNoted | null> {
  const rows = await listOnWindows();
  if (rows === null) return null;
  return async (noted) => {
    for (const pid of leftOnWindows(noted, rows)) await endOnWindows(pid);
  };
}

/**
 * Keeps track of the processes a run with its own tools starts, and ends them all (#3653). Claude
 * Code runs each command in a shell that leads a group of its own, so killing the run's group
 * alone leaves a command it moved to the background running. Ending, the run is asked to end at
 * once, before anything is awaited, since a quitting IncarnaMind may never come back to finish;
 * Claude Code then ends what it started. What still runs after a short wait, of what was seen under
 * it, is killed, each checked first to be the process that was seen. With `folder`, what it
 * started is noted there while it runs, for the next start to end after a crash. On Windows
 * `taskkill /T` ends the tree, and the run's own process alone is noted (./leftRunsWindows).
 */
export function wholeTree(
  child: ChildProcess,
  closed: Promise<unknown>,
  folder?: string,
  list: () => Promise<ProcessRow[] | null> = listProcesses,
): ProcessTreeHandle {
  const { pid } = child;
  const posix = pid !== undefined && process.platform !== "win32";
  const seen = new Map<number, SeenProcess>();
  let ownGroup: number | null = null;
  const running = () => child.exitCode === null && child.signalCode === null;
  const records = createProcessRecordWriter(folder, pid);
  if (pid !== undefined && !posix) {
    records.note([{ pid, pgid: 0, started: new Date().toISOString() }]);
    void closed.then(() => records.forget());
  }
  const seeIn = (rows: readonly ProcessRow[], sync = false) => {
    if (pid === undefined) return;
    ownGroup ??= rows.find((row) => row.pid === process.pid)?.pgid ?? null;
    const before = seen.size;
    for (const each of rows.filter((row) => row.pid === pid && running())) {
      seen.set(each.pid, { pid: each.pid, pgid: each.pgid, started: each.started });
    }
    if (running()) {
      for (const each of treeIn(rows, pid)) {
        seen.set(each.pid, { pid: each.pid, pgid: each.pgid, started: each.started });
      }
    }
    if (sync) records.noteSync([...seen.values()]);
    else if (seen.size !== before) records.note([...seen.values()]);
  };
  const cadence = createPausedCadence();
  let inFlight = false;
  let ending = false;
  let paused = false;
  let pendingLook: "active" | "pause" | null = null;
  let watch: ReturnType<typeof setInterval> | null = null;
  let watchEvery: number | null = null;
  const stopWatch = () => {
    if (watch === null) return;
    clearInterval(watch);
    watch = null;
    watchEvery = null;
  };
  const scheduleWatch = (everyMs: number) => {
    if (ending || !posix || !running()) return;
    if (watch !== null && watchEvery === everyMs) return;
    stopWatch();
    watchEvery = everyMs;
    watch = setInterval(() => void look("tick"), everyMs);
    watch.unref?.();
  };
  const liveOf = (rows: readonly ProcessRow[] | null): Set<string> | null =>
    rows === null || pid === undefined
      ? null
      : new Set(treeIn(rows, pid).map((each) => `${each.pid}:${each.started}`));
  const look = async (kind: "active" | "pause" | "tick") => {
    if (!posix || pid === undefined || inFlight || ending) return;
    inFlight = true;
    try {
      const rows = await list();
      if (ending) return;
      if (rows !== null) seeIn(rows);
      const live = liveOf(rows);
      if (paused) {
        if (pendingLook === "pause") {
          if (live !== null) cadence.recordOpenBaseline(live);
        } else if (kind === "pause") {
          scheduleWatch(cadence.onPauseLook(live));
        } else {
          const nextEvery = cadence.onPausedTick(live);
          if (nextEvery !== null) scheduleWatch(nextEvery);
        }
      } else if (live !== null) {
        cadence.recordOpenBaseline(live);
      }
    } finally {
      inFlight = false;
      if (!ending && pendingLook !== null && running()) {
        const next = pendingLook;
        pendingLook = null;
        void look(next);
      }
    }
  };
  void closed.then(() => {
    pendingLook = null;
    stopWatch();
  });
  void look("active");
  scheduleWatch(TREE_EVERY_MS);
  return {
    pause(): void {
      if (paused) return;
      paused = true;
      cadence.onPause();
      stopWatch();
      if (ending || !posix || !running()) return;
      if (inFlight) pendingLook = "pause";
      else {
        pendingLook = null;
        void look("pause");
      }
    },
    resume(): void {
      if (ending || !running()) return;
      paused = false;
      cadence.onResume();
      scheduleWatch(TREE_EVERY_MS);
      if (inFlight) pendingLook = "active";
      else {
        pendingLook = null;
        void look("active");
      }
    },
    end(): void {
      if (ending) return;
      ending = true;
      pendingLook = null;
      stopWatch();
      if (!posix || pid === undefined) {
        stopProcessTree(child);
        return;
      }
      if (running()) {
        // What runs under it now, before it is asked to end: a command started since the last
        // look would otherwise leave with its parent unseen.
        const nowRows = listProcessesNow();
        if (nowRows !== null) seeIn(nowRows, true);
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // Not a group leader after all: the run alone is asked.
          child.kill("SIGTERM");
        }
      }
      void (async () => {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          closed,
          new Promise((resolve) => {
            timer = setTimeout(resolve, END_GRACE_MS);
          }),
        ]);
        clearTimeout(timer);
        const rows = await list();
        if (rows === null) {
          // Cannot verify descendants via /bin/ps: still terminate the run's own group on the safe
          // side and keep any already-written tracking file so the next start can retry.
          if (pid > 1 && pid !== ownGroup) killNow(-pid);
          if (running()) killNow(pid);
          await records.forget(seen.size === 0);
          return;
        }
        const { pids, groups } = stillOurs([...seen.values()], rows, { pid, running: running() });
        // Never IncarnaMind's own group, which a process that didn't start a group of its own shares.
        for (const group of groups) if (group > 1 && group !== ownGroup) killNow(-group);
        for (const each of pids) killNow(each);
        await records.forget();
      })();
    },
  };
}
