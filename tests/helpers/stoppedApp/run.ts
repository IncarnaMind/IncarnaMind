/** Runs the core in processes of their own and stops them, from a test (#5195). */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { nodeWorkers } from "../../../vitest.config";
import { random } from "../random";
import type { Job, Said } from "./child";
import { notKept } from "./compare";
import type { Fault } from "./faults";
import { planOf } from "./plan";
import type { View } from "./view";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const here = (name: string) => join(root, "tests/helpers/stoppedApp", name);

export interface Built {
  child: string;
  shim: string;
  updateThread: string;
}

/** Bundles the process and the shim its program starts, once for a test file. */
export async function buildStoppedApp(): Promise<Built> {
  // Inside the repository, where the packages the core imports are found.
  const outDir = join(root, `node_modules/.cache/incarnamind-stopped-app-${process.pid}`);
  const bundled = (entry: string, file: string, format: "es" | "cjs") =>
    build({
      configFile: false,
      root,
      logLevel: "warn",
      plugins: [nodeWorkers()],
      resolve: { alias: { vitest: here("outsideVitest.ts") } },
      ssr: { noExternal: ["vitest"] },
      build: {
        ssr: entry,
        outDir,
        emptyOutDir: false,
        minify: false,
        rollupOptions: { output: { format, entryFileNames: file, inlineDynamicImports: true } },
      },
    });
  await bundled(here("child.ts"), "child.mjs", "es");
  await bundled(here("updateThread.ts"), "updateThread.mjs", "es");
  await bundled(join(root, "src/main/agentShim.ts"), "agentShim.cjs", "cjs");
  return {
    child: join(outDir, "child.mjs"),
    shim: join(outDir, "agentShim.cjs"),
    updateThread: join(outDir, "updateThread.mjs"),
  };
}

export function removeStoppedApp({ child }: Built): void {
  rmSync(join(child, ".."), { recursive: true, force: true });
}

export const newFolder = () => mkdtempSync(join(tmpdir(), "im-stop-"));

/** One start of the core, to its end; what it said, and how it ended. */
export async function start(
  built: Built,
  job: Omit<Job, "shim" | "updateThread" | "notes">,
  limit = 240_000,
): Promise<{ said: Said[]; stopped: boolean; errors: string }> {
  const notes = join(job.folder, `said-${job.run}.jsonl`);
  const child: ChildProcess = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(here("busyFiles.mjs")).href,
      built.child,
      JSON.stringify({
        ...job,
        shim: built.shim,
        updateThread: built.updateThread,
        notes,
      } satisfies Job),
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: job.folder,
        USERPROFILE: job.folder,
        TMPDIR: tmpdir(),
        TEMP: tmpdir(),
        SystemRoot: process.env.SystemRoot,
        NODE_NO_WARNINGS: "1",
        STOPPED_APP_ROOT: realpathSync.native(job.folder),
        ...(job.timeZone && { TZ: job.timeZone }),
      },
    },
  );
  let errors = "";
  child.stderr?.on("data", (data: Buffer) => {
    errors = (errors + data.toString()).slice(-4_000);
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    child.kill("SIGKILL");
  }, limit);
  const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
  clearTimeout(timer);
  const said = existsSync(notes)
    ? readFileSync(notes, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Said)
    : [];
  if (late) said.push({ said: "stuck", what: [`It took over ${limit / 1_000} seconds.`] });
  return { said, stopped: signal !== null || code !== 0, errors };
}

export interface Reference {
  /** What is there before the first step, then after each. */
  views: View[];
  writes: number;
  reads: number;
  problems: string[];
}

/** The plan followed with nothing going wrong, looked at after each step. */
export async function referenceOf(built: Built, seed: number, steps: number): Promise<Reference> {
  const folder = newFolder();
  try {
    const { said, errors } = await start(
      built,
      { mode: "work", folder, run: 0, seed, steps, watched: true },
      180_000,
    );
    const views = said.flatMap((each) => (each.said === "done" && each.view ? [each.view] : []));
    const problems = said.flatMap((each) =>
      each.said === "refused"
        ? [`step ${each.step}: ${each.why}`]
        : each.said === "stuck"
          ? each.what
          : [],
    );
    const over = said.find((each) => each.said === "over");
    if (!over) problems.push(`It ended early: ${errors}`);
    return { views, writes: over?.writes ?? 0, reads: over?.reads ?? 0, problems };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export interface Outcome {
  seed: number;
  at: number;
  fault: Fault;
  /** The write it was stopped at, and the step under way. */
  met: string;
  step: string;
  /** What a User would have lost, doubled or been left with; empty for none. */
  problems: string[];
  /** Why the step under way was refused, as its caller heard it. */
  refused: string | null;
  /** What the starts after it wrote in the log as a warning or an error. */
  log: string[];
}

/**
 * Follows the plan until it is stopped at one of its writes, opens the folder again (stopped once
 * more meanwhile, for some), and says how what is there differs from what the User was told is kept.
 */
export async function stoppedOnce(
  built: Built,
  reference: Reference,
  seed: number,
  steps: number,
  at: number,
  faultOverride?: Fault,
): Promise<Outcome> {
  const { next, pick } = random(seed * 100_003 + at);
  const where = 1 + Math.floor(next() * reference.writes);
  const kind = next();
  const fault: Fault =
    faultOverride ??
    (kind < 0.7
      ? { kind: "stop", at: where, when: pick(["before", "half", "after"] as const) }
      : kind < 0.9
        ? {
            kind: kind < 0.8 ? "full" : "held",
            at: where,
            writes: pick([1, 1, 4, Number.MAX_SAFE_INTEGER]),
          }
        : {
            kind: "busy",
            at: 1 + Math.floor(next() * reference.reads),
            reads: pick([1, 1, 4, Number.MAX_SAFE_INTEGER]),
          });
  const folder = newFolder();
  const common = { folder, seed, steps };
  try {
    const worked = await start(built, {
      ...common,
      mode: "work",
      run: 0,
      fault,
      hurried: next() < 0.3,
    });
    const problems: string[] = [];
    const done = worked.said.filter((each) => each.said === "done").at(-1);
    const begun = worked.said.filter((each) => each.said === "begin").at(-1);
    const met = worked.said.find((each) => each.said === "met");
    const refused = worked.said.find((each) => each.said === "refused");
    for (const each of worked.said) if (each.said === "stuck") problems.push(...each.what);
    // Only a write that failed is a reason to refuse a step.
    if (refused && !met) problems.push(`step ${refused.step}: ${refused.why}`);
    if (!worked.stopped && !worked.said.some((each) => each.said === "over")) {
      problems.push(`It ended early: ${worked.errors}`);
    }
    let again = false;
    if (next() < 0.4) {
      const second = await start(built, {
        ...common,
        mode: "look",
        run: 1,
        fault: {
          kind: "stop",
          at: 1 + Math.floor(next() * pick([12, 120])),
          when: pick(["before", "after"]),
        },
      });
      again = second.stopped;
      for (const each of second.said) if (each.said === "stuck") problems.push(...each.what);
    }
    const looked = await start(built, {
      ...common,
      mode: "look",
      run: 2,
      goesOn: next() < 0.3,
      retries: true,
    });
    const last = done?.step ?? -1;
    const under = begun && begun.step > last ? planOf(seed, steps)[begun.step] : undefined;
    const saw = looked.said.find((each) => each.said === "looked");
    for (const each of looked.said) if (each.said === "stuck") problems.push(...each.what);
    if (!saw) problems.push(`It didn't open: ${looked.errors}`);
    else {
      const there = saw.view;
      const before = reference.views[last + 1] as View;
      const after = reference.views[last + 2];
      const refusals = fault.kind === "stop" ? [] : [REFUSED_WRITE];
      const told = (view: View) =>
        withoutSaid(view, there, again && worked.stopped ? [...refusals, STOPPED_TWICE] : refusals);
      problems.push(
        ...saw.wrong,
        ...linesLost(there, done?.lines ?? []),
        ...(saw.lost ? [`${saw.lost} changes said to be lost`] : []),
        ...notKept(told(there), told(before), after && told(after), under, done?.unkept),
      );
      const whole = looked.said.find((each) => each.said === "retried")?.view;
      if (whole) {
        const asked = (view: View) => withoutSaid(view, whole, refusals);
        problems.push(
          ...notKept(asked(whole), asked(before), after && asked(after), under, done?.unkept).map(
            (each) => `after Retry: ${each}`,
          ),
        );
      }
    }
    return {
      seed,
      at,
      fault,
      met: met?.what ?? "nothing",
      step: JSON.stringify(under ?? planOf(seed, steps)[last] ?? null).slice(0, 200),
      problems,
      refused: refused?.why ?? null,
      log: saw?.log ?? [],
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A file whose reading a failing write ended says so, and Retry reads it. */
export const REFUSED_WRITE = /^failed: \S+ .*(?:disk is full|no space left|is locked|busy)/;
/** So does the one file being read, for the second time, as the app was stopped for the second time. */
export const STOPPED_TWICE = /^failed: app-stopped /;
/** A request that couldn't go on says why, in the Note's conversation. */
const FAILED_REQUEST = /^(.*) → failed \(\S+\): /;
/** One answered without the User's files says that they couldn't be given to the AI. */
const WITHOUT_FILES = / → landed \(files-unavailable\): /;

/** The files that wait for Retry since the app stopped with them open. */
export const putAside = (view: View): string[] =>
  Object.keys(view.documents).filter((name) =>
    STOPPED_TWICE.test(view.documents[name]?.status ?? ""),
  );

/** A view without what the app says went wrong, and rightly so, taken out of what is `there`. */
export function withoutSaid(view: View, there: View, said: readonly RegExp[]): View {
  const files = Object.entries(there.documents)
    .filter(([, { status }]) => said.some((each) => each.test(status)))
    .map(([name]) => name);
  if (putAside(there).length > 1) return view;
  const requests = said.includes(REFUSED_WRITE)
    ? there.requests.flatMap((each) => each.match(FAILED_REQUEST)?.[1] ?? [])
    : [];
  return {
    ...view,
    documents: Object.fromEntries(
      Object.entries(view.documents).map(([name, each]) => [
        name,
        files.includes(name) ? { ...each, status: "said", text: "" } : each,
      ]),
    ),
    requests: view.requests
      .filter((each) => !requests.some((asked) => each.startsWith(`${asked} → `)))
      .map((each) =>
        said.includes(REFUSED_WRITE) ? each.replace(WITHOUT_FILES, " → landed: ") : each,
      ),
  };
}

/** The lines of calls the User saw that are there no more. */
function linesLost(there: View, shown: readonly number[]): string[] {
  const now = Object.values(there.calls).reduce((sum, call) => sum + call.lines, 0);
  const then = shown.reduce((sum, each) => sum + each, 0);
  return now < then ? [`calls: ${now} lines of the ${then} shown`] : [];
}

/** Runs `tasks` a few at a time. */
export async function inTurns<T>(tasks: readonly (() => Promise<T>)[], together: number) {
  const results: T[] = [];
  const left = [...tasks.entries()];
  await Promise.all(
    Array.from({ length: together }, async () => {
      for (let next = left.shift(); next; next = left.shift()) results[next[0]] = await next[1]();
    }),
  );
  return results;
}
