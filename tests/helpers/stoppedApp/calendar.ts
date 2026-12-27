import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DeletedItem } from "../../../src/core";
import { DATABASE_FILE } from "../../../src/core";
import { openDatabase } from "../../../src/core/storage";
import { random } from "../random";
import { notKept } from "./compare";
import { planOf } from "./plan";
import { type Built, newFolder, start } from "./run";
import type { View } from "./view";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GAPS = [HOUR, 6 * HOUR, DAY, 6 * DAY, 15 * DAY, 29 * DAY, 30 * DAY, 31 * DAY];

type Deleted = { item: DeletedItem; before: View };
const key = (item: DeletedItem) => `${item.kind}:${item.id}`;

function markerFiles(folder: string, words: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  const visit = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) visit(path);
      else if (info.isFile() && readFileSync(path).includes(Buffer.from(words))) {
        found.push(path.slice(folder.length + 1));
      }
    }
  };
  visit(folder);
  return found;
}

function expiredState(dataDir: string, item: DeletedItem): { purged: boolean; files: string[] } {
  const tables = { mind: "minds", document: "documents", folder: "library_groups" } as const;
  if (!(item.kind in tables)) return { purged: false, files: [] };
  const table = tables[item.kind as keyof typeof tables];
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  let purged: boolean;
  try {
    purged =
      db.get<{ gone: number }>(`SELECT purged_at IS NOT NULL AS gone FROM ${table} WHERE id = ?`, [
        item.id,
      ])?.gone === 1;
  } finally {
    db.close();
  }
  return { purged, files: item.name ? markerFiles(dataDir, item.name) : [] };
}

/** Random work on either side of a real core restart, with time passing between the days. */
export async function calendarDay(built: Built, seed: number): Promise<string[]> {
  const folder = newFolder();
  const draw = random(seed);
  const problems: string[] = [];
  const tracked = new Map<string, Deleted>();
  let clock = Date.UTC(2026, 2, 1, Math.floor(draw.next() * 24));
  let previous: View | null = null;
  let run = 0;
  try {
    for (let day = 0; day < 3; day++) {
      const daySeed = seed * 10 + day;
      const namespace = `Walk${seed}D${day} `;
      const steps = 12 + Math.floor(draw.next() * 8);
      const worked = await start(
        built,
        {
          mode: "work",
          folder,
          run: run++,
          seed: daySeed,
          steps,
          clockAt: clock,
          namespace,
          resume: day > 0,
          watched: true,
        },
        120_000,
      );
      const bad = worked.said.filter((each) => each.said === "refused" || each.said === "stuck");
      if (worked.stopped || bad.length) {
        problems.push(`day ${day}: work did not finish: ${JSON.stringify(bad)} ${worked.errors}`);
        break;
      }
      const done = worked.said.filter((each) => each.said === "done");
      for (const each of done) {
        if (each.said !== "done" || !each.view || !each.deleted) continue;
        const current = new Set(each.deleted.map(key));
        for (const id of tracked.keys()) if (!current.has(id)) tracked.delete(id);
        for (const item of each.deleted) {
          const was = tracked.get(key(item));
          if (!was || was.item.deletedAt !== item.deletedAt) {
            tracked.set(key(item), { item, before: previous ?? each.view });
          }
        }
        previous = each.view;
      }
      if (!previous) {
        problems.push(`day ${day}: no view`);
        break;
      }
      const at = clock + draw.pick(GAPS);
      const looked = await start(
        built,
        {
          mode: "look",
          folder,
          run: run++,
          seed: daySeed,
          steps: 0,
          clockAt: at,
        },
        120_000,
      );
      const saw = looked.said.find((each) => each.said === "looked");
      const stuck = looked.said.filter((each) => each.said === "stuck");
      if (looked.stopped || saw?.said !== "looked" || !saw.deleted || stuck.length) {
        problems.push(`day ${day}: opening failed: ${JSON.stringify(stuck)} ${looked.errors}`);
        break;
      }
      const expired = [...tracked.values()].filter(
        ({ item }) => Date.parse(item.deletedAt) < at - 30 * DAY,
      );
      const names = new Set(expired.map(({ item }) => `${item.kind} ${item.name}`));
      const expected: View = {
        ...previous,
        deleted: previous.deleted.filter((name) => !names.has(name)),
      };
      problems.push(
        ...notKept(saw.view, expected, undefined).map((why) => `day ${day} opening: ${why}`),
      );
      const recent = [...tracked.values()].filter(
        ({ item }) => !expired.some((each) => each.item.id === item.id),
      );
      for (const { item } of recent) {
        const kept = saw.deleted.find((each) => each.id === item.id && each.kind === item.kind);
        if (!kept || kept.deletedAt !== item.deletedAt)
          problems.push(`day ${day}: ${key(item)} lost its last deletion`);
      }
      for (const { item } of expired) {
        const result = expiredState(join(folder, "data"), item);
        if (!result.purged) problems.push(`day ${day}: ${key(item)} was not purged`);
        if (result.files.length)
          problems.push(`day ${day}: ${key(item)} marker still in ${result.files.join(", ")}`);
        tracked.delete(key(item));
      }
      if (recent.length > 0) {
        const copy = newFolder();
        try {
          for (const name of ["data", "files", "output", "temp"]) {
            const from = join(folder, name);
            if (existsSync(from)) cpSync(from, join(copy, name), { recursive: true });
          }
          const restored = await start(
            built,
            {
              mode: "restore",
              folder: copy,
              run: 0,
              seed,
              steps: 0,
              clockAt: at,
              restore: recent.map(({ item }) => ({ kind: item.kind, id: item.id })),
            },
            120_000,
          );
          const restoredView = restored.said.find((each) => each.said === "restored");
          if (restored.stopped || restoredView?.said !== "restored") {
            problems.push(
              `day ${day}: restore failed: ${JSON.stringify(restored.said)} ${restored.errors}`,
            );
          } else {
            for (const { item, before } of recent) {
              if (item.kind !== "mind") continue;
              const beforeNote = before.notes[item.name];
              const afterNote = restoredView.view.notes[item.name];
              if (
                beforeNote &&
                JSON.stringify(beforeNote.text) !== JSON.stringify(afterNote?.text)
              ) {
                problems.push(`day ${day}: ${key(item)} did not restore its words`);
              }
            }
          }
        } finally {
          rmSync(copy, { recursive: true, force: true });
        }
      }
      previous = saw.view;
      clock = at;
      if (problems.length) break;
      void planOf(daySeed, steps, namespace);
    }
    return problems;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
