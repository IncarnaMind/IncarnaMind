/**
 * One start of the app's core in a process of its own (#5195), told what to do by one JSON argument:
 * `work` follows a plan, writing each step it was told is done to its notes, and may be stopped or
 * refused at one of its writes; `look` opens the folder again, waits for what a start finishes by
 * itself, and says what is there; `update` brings an older version's data to this one, as the app
 * does before its core opens it.
 */
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { type Core, DATABASE_FILE, type DeletedItem } from "../../../src/core";
import { type AudioView, audioOf } from "./audio";
import { type CitationView, citationsOf } from "./citations";
import {
  armFault,
  countWrites,
  type Fault,
  faultMet,
  forgetReads,
  liftFault,
  readsSoFar,
  untouched,
  writesSoFar,
} from "./faults";
import { goOn } from "./goOn";
import { planOf, type Step } from "./plan";
import { type TimedAction, type TimedView, timedWork } from "./timed";
import { catchingUp, openedChecks, rowsIn, settled, type View, viewOf, wrongIn } from "./view";
import { workIn } from "./work";
import { placesIn, setUpWorld, startWorld } from "./world";

export interface Job {
  mode: "work" | "look" | "update" | "restore" | "timed";
  folder: string;
  shim: string;
  /** The migration thread's own file. */
  updateThread: string;
  /** Which start of this folder it is. */
  run: number;
  seed: number;
  steps: number;
  /** Looks at everything after each step, once nothing is at work: the run others are compared with. */
  watched?: boolean;
  /** Waits for nothing between steps; otherwise for what the step started. */
  hurried?: boolean;
  fault?: Fault;
  /** Works on after looking, as the User would. */
  goesOn?: boolean;
  /** Asks again, after looking, for a file that waits for Retry since the app stopped with it open. */
  retries?: boolean;
  /** Opens the check of each file, once nothing is at work. */
  opensChecks?: boolean;
  clockAt?: number;
  namespace?: string;
  resume?: boolean;
  retentionMarkers?: boolean;
  beforeWork?: Step[];
  restore?: { kind: DeletedItem["kind"]; id: string }[];
  timeZone?: string;
  timed?: TimedAction;
  notes: string;
}

export type Said =
  | { said: "started"; writes: number }
  | { said: "begin"; step: number }
  /** `lines`: how many lines each call's Transcript showed by then. */
  | {
      said: "done";
      step: number;
      action?: Step;
      writes: number;
      lines: number[];
      /** Sentences `agents.ownCheck` reported in `unkept` for completed `checkNote` steps. */
      unkept?: Record<string, number>;
      view?: View;
      deleted?: DeletedItem[];
      audio?: AudioView[];
      time?: number;
    }
  | { said: "refused"; step: number; why: string }
  | { said: "met"; what: string }
  | { said: "stuck"; what: string[] }
  | {
      said: "looked";
      view: View;
      deleted?: DeletedItem[];
      audio?: AudioView[];
      citations?: CitationView[];
      rows: Record<string, number>;
      /** What each file's check says, for a start that opens them. */
      checks?: Record<string, unknown>;
      wrong: string[];
      lost: number | null;
      log: string[];
    }
  /** What is there after Retry. */
  | { said: "retried"; view: View }
  | { said: "restored"; view: View }
  | { said: "timed"; view: TimedView }
  | { said: "over"; writes: number; reads: number; citations?: CitationView[] };

const job = JSON.parse(process.argv[2] ?? "") as Job;
const tell = (said: Said) =>
  untouched.writeFileSync(job.notes, `${JSON.stringify(said)}\n`, { flag: "a" });
const words = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

process.on("unhandledRejection", (error) => {
  tell({
    said: "stuck",
    what: [`unhandled: ${error instanceof Error ? error.stack : String(error)}`],
  });
});

const places = placesIn(job.folder);
countWrites(places.root);
const met = (what: string) => tell({ said: "met", what });

async function retry(core: Core): Promise<number> {
  const waiting = (await core.listDocuments()).filter(
    ({ failure }) => failure?.reason === "app-stopped",
  );
  for (const { id } of waiting) await core.retryDocument(id);
  return waiting.length;
}

async function look(): Promise<void> {
  armFault(job.fault ?? null, met);
  const world = await startWorld(places, job.shim, job.run, job.clockAt);
  const lost = await world.core.takeLostChanges();
  const working = await settled(world.core, places);
  if (working.length === 0) working.push(...(await catchingUp(places)));
  if (working.length === 0) working.push(...(await settled(world.core, places)));
  if (working.length > 0) tell({ said: "stuck", what: working });
  const view = await viewOf(world);
  const asked = job.retries ? await retry(world.core) : 0;
  if (asked > 0) {
    const left = [
      ...(await settled(world.core, places)),
      ...(await catchingUp(places)),
      ...(await settled(world.core, places)),
    ];
    if (left.length > 0) tell({ said: "stuck", what: left.map((each) => `after Retry: ${each}`) });
    tell({ said: "retried", view: await viewOf(world) });
  }
  const opened = job.opensChecks ? await openedChecks(world) : null;
  if (opened && opened.behind.length > 0) {
    const what = opened.behind.map((name) => `its check is of an earlier reading: ${name}`);
    tell({ said: "stuck", what });
  }
  const next = job.goesOn ? await goOn(world) : [];
  const deleted = job.clockAt !== undefined ? await world.core.listDeleted() : undefined;
  const audio = job.retentionMarkers ? await audioOf(world) : undefined;
  const citations = job.retentionMarkers ? await citationsOf(world) : undefined;
  await world.core.close();
  liftFault();
  const log = world.logged.filter((line) => !line.startsWith("info"));
  tell({
    said: "looked",
    view,
    ...(deleted && { deleted }),
    ...(audio && { audio }),
    ...(citations && { citations }),
    rows: rowsIn(world),
    ...(opened && { checks: opened.checks }),
    wrong: [...wrongIn(world), ...next],
    lost,
    log,
  });
  tell({ said: "over", writes: writesSoFar(), reads: readsSoFar() });
}

async function update(): Promise<void> {
  const thread = new Worker(job.updateThread, {
    workerData: {
      file: join(places.dataDir, DATABASE_FILE),
      root: places.root,
      notes: job.notes,
      fault: job.fault ?? null,
    },
  });
  await new Promise<void>((resolve, reject) => {
    thread.once("error", reject);
    thread.once("exit", () => resolve());
  });
}

async function restore(): Promise<void> {
  const world = await startWorld(places, job.shim, job.run, job.clockAt);
  try {
    await world.core.restore(job.restore ?? []);
    const working = await settled(world.core);
    if (working.length > 0) tell({ said: "stuck", what: working });
    tell({ said: "restored", view: await viewOf(world) });
  } finally {
    await world.core.close();
  }
}

async function work(): Promise<void> {
  const world = await startWorld(places, job.shim, job.run, job.clockAt);
  if (!job.resume) await setUpWorld(world);
  const { run, unkept } = workIn(world);
  const seen = async (step: number) => {
    const working = await settled(world.core);
    if (working.length > 0) tell({ said: "stuck", what: [`after step ${step}`, ...working] });
    const before = readsSoFar();
    const view = await viewOf(world);
    forgetReads(before);
    return view;
  };
  armFault(job.fault ?? null, met);
  tell({ said: "started", writes: 0 });
  if (job.watched)
    tell({
      said: "done",
      step: -1,
      writes: 0,
      lines: [],
      view: await seen(-1),
      ...(job.clockAt !== undefined && { deleted: await world.core.listDeleted() }),
      ...(job.retentionMarkers && { audio: await audioOf(world), time: world.now().getTime() }),
    });
  const planned = [...(job.beforeWork ?? []), ...planOf(job.seed, job.steps, job.namespace)];
  const steps = job.retentionMarkers
    ? planned.flatMap((step, at): Step[] => {
        if (step.do === "deleteNote") {
          return [{ do: "type", note: step.note, text: `RetentionMARK${job.seed}X${at}END` }, step];
        }
        if (step.do === "stopCall" && (job.seed + at) % 2 === 0) {
          return [step, { do: "keepLastAudio" }];
        }
        return [step];
      })
    : planned;
  for (const [at, step] of steps.entries()) {
    tell({ said: "begin", step: at });
    try {
      await run(step);
    } catch (error) {
      faultMet();
      tell({ said: "refused", step: at, why: words(error) });
      break;
    }
    if (!job.watched && !job.hurried) await settled(world.core);
    const unkeptNow = unkept();
    tell({
      said: "done",
      step: at,
      ...(job.retentionMarkers && { action: step }),
      writes: writesSoFar(),
      lines: (await world.core.listMeetings()).map((each) => each.transcript?.lines ?? 0),
      ...(Object.keys(unkeptNow).length > 0 && { unkept: unkeptNow }),
      ...(job.watched && { view: await seen(at) }),
      ...(job.clockAt !== undefined && { deleted: await world.core.listDeleted() }),
      ...(job.retentionMarkers && { audio: await audioOf(world), time: world.now().getTime() }),
    });
    if (faultMet() !== null) break;
  }
  liftFault();
  await settled(world.core);
  const citations = job.retentionMarkers ? await citationsOf(world) : undefined;
  await world.core.close();
  tell({
    said: "over",
    writes: writesSoFar(),
    reads: readsSoFar(),
    ...(citations && { citations }),
  });
}

async function timed(): Promise<void> {
  if (job.clockAt === undefined || !job.timed) throw new Error("The timed step is missing.");
  armFault(job.fault ?? null, met);
  const world = await startWorld(places, job.shim, job.run, job.clockAt);
  const view = await timedWork(world, job.timed);
  const working = await settled(world.core, places);
  if (working.length > 0) tell({ said: "stuck", what: working });
  await world.core.close();
  liftFault();
  tell({ said: "timed", view });
  tell({ said: "over", writes: writesSoFar(), reads: readsSoFar() });
}

// Not awaited here: the core's parts loaded on demand wait for this file to have run to its end.
({ look, work, update, restore, timed })[job.mode]().then(
  () => process.exit(0),
  (error: unknown) => {
    tell({ said: "stuck", what: [error instanceof Error ? `${error.stack}` : String(error)] });
    process.exit(1);
  },
);
