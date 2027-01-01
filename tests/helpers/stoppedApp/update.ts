/** An older version's data folder, brought to this version by starts that are stopped (#5195). */
import { cpSync, lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATABASE_FILE } from "../../../src/core";
import { openDatabase } from "../../../src/core/storage";
import { random } from "../random";
import type { Said } from "./child";
import { differences } from "./compare";
import type { Fault } from "./faults";
import {
  type Built,
  newFolder,
  putAside,
  REFUSED_WRITE,
  STOPPED_TWICE,
  start,
  withoutSaid,
} from "./run";
import type { View } from "./view";

type Looked = Extract<Said, { said: "looked" }>;

export interface UpdateReference {
  looked: Looked | null;
  /** The files the older version had read. */
  read: string[];
  /** The writes of the migration thread, then of the first start after it. */
  writes: { update: number; look: number };
  problems: string[];
}

export interface UpdateOutcome {
  at: number;
  part: "update" | "look";
  fault: Fault;
  met: string;
  problems: string[];
}

/** A copy of the data folder as the older version left it, in a case's own folder. */
function copyOf(snapshot: string): string {
  const folder = newFolder();
  cpSync(snapshot, join(folder, "data"), {
    recursive: true,
    preserveTimestamps: true,
    filter: (path) => !lstatSync(path).isSocket(),
  });
  return folder;
}

function filesRead(folder: string): string[] {
  const db = openDatabase(join(folder, "data", DATABASE_FILE));
  try {
    return db
      .all<{ name: string }>(
        `SELECT name FROM documents d WHERE deleted_at IS NULL AND EXISTS
           (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)`,
      )
      .map(({ name }) => name);
  } finally {
    db.close();
  }
}

/**
 * How long each reading took is written down once more for one that had to begin again. In how many
 * rows a check is stored says nothing of what it holds, which is compared whole (`openedChecks`).
 */
const counted = (rows: Record<string, number> = {}) => ({
  ...rows,
  ai_timings: 0,
  file_check_updates: 0,
});

const plan = { seed: 0, steps: 0 };
/** At full size a start reads hundreds of files again. */
const LIMIT = 600_000;
const lookedOf = (said: readonly Said[]) =>
  said.find((each): each is Looked => each.said === "looked") ?? null;
const writesOf = (said: readonly Said[]) =>
  said.find((each): each is Extract<Said, { said: "over" }> => each.said === "over")?.writes ?? 0;
const stuckIn = (said: readonly Said[]) =>
  said.flatMap((each) => (each.said === "stuck" ? each.what : []));

/** A start refused a write may say so and end, or leave its work to the next; it never hangs. */
const hungIn = (said: readonly Said[]) =>
  stuckIn(said).filter((each) => /^(?:It took over|unhandled:)/.test(each));

/** The update with nothing going wrong. */
export async function updateReference(built: Built, snapshot: string): Promise<UpdateReference> {
  const folder = copyOf(snapshot);
  try {
    const read = filesRead(folder);
    const updated = await start(built, { ...plan, mode: "update", folder, run: 0 }, LIMIT);
    const first = await start(built, { ...plan, mode: "look", folder, run: 1 }, LIMIT);
    const looked = await start(
      built,
      { ...plan, mode: "look", folder, run: 2, opensChecks: true },
      LIMIT,
    );
    const all = [updated, first, looked];
    return {
      looked: lookedOf(looked.said),
      read,
      writes: { update: writesOf(updated.said), look: writesOf(first.said) },
      problems: [
        ...all.flatMap(({ said }) => stuckIn(said)),
        ...all.flatMap(({ stopped, errors }) => (stopped ? [`It ended early: ${errors}`] : [])),
      ],
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The update stopped once at one of its writes, or refused there, then started again as the User would. */
export async function stoppedUpdate(
  built: Built,
  reference: UpdateReference,
  snapshot: string,
  at: number,
): Promise<UpdateOutcome> {
  const { next, pick } = random(7_919 + at);
  const part = next() < 0.5 ? "update" : "look";
  const where = 1 + Math.floor(next() * reference.writes[part]);
  const kind = next();
  const fault: Fault =
    kind < 0.7
      ? { kind: "stop", at: where, when: pick(["before", "half", "after"] as const) }
      : {
          kind: kind < 0.85 ? "full" : "held",
          at: where,
          writes: pick([1, 1, 4, Number.MAX_SAFE_INTEGER]),
        };
  const folder = copyOf(snapshot);
  const common = { ...plan, folder };
  try {
    const problems: string[] = [];
    if (part === "look") {
      const { said } = await start(built, { ...common, mode: "update", run: 0 }, LIMIT);
      problems.push(...stuckIn(said));
    }
    const met = await start(built, { ...common, mode: part, run: 1, fault }, LIMIT);
    const updated = await start(built, { ...common, mode: "update", run: 2 }, LIMIT);
    if (updated.stopped) problems.push(`It didn't update: ${updated.errors}`);
    const again = await start(built, { ...common, mode: "look", run: 3 }, LIMIT);
    const last = await start(
      built,
      { ...common, mode: "look", run: 4, retries: true, opensChecks: true },
      LIMIT,
    );
    problems.push(...(fault.kind === "stop" ? stuckIn : hungIn)(met.said));
    for (const each of [updated, again, last]) problems.push(...stuckIn(each.said));
    const looked = lookedOf(last.said);
    if (!looked) problems.push(`It didn't open: ${last.errors}`);
    else if (reference.looked) {
      const { view } = looked;
      const expected = reference.looked.view;
      const refusals = fault.kind === "stop" ? [] : [REFUSED_WRITE];
      // The older version may have been stopped while it read a file: then this is the second time.
      const told = (each: View) => withoutSaid(each, view, [...refusals, STOPPED_TWICE]);
      problems.push(...looked.wrong, ...differences(told(view), told(expected)));
      for (const name of putAside(view)) {
        if (reference.read.includes(name) && view.documents[name]?.text === "[]") {
          problems.push(`its earlier text is gone: ${name}`);
        }
      }
      const whole = last.said.find((each) => each.said === "retried")?.view ?? view;
      const after = (each: View) => withoutSaid(each, whole, refusals);
      problems.push(...differences(after(whole), after(expected), "after Retry"));
      // A file that says it wasn't read has fewer rows until Retry reads it.
      if (JSON.stringify(after(whole)) === JSON.stringify(whole)) {
        problems.push(
          ...differences(counted(looked.rows), counted(reference.looked.rows), "rows"),
          ...differences(looked.checks, reference.looked.checks, "checks"),
        );
      }
    }
    return {
      at,
      part,
      fault,
      met: met.said.find((each) => each.said === "met")?.what ?? "nothing",
      problems,
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
