import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { DeletedItem } from "../../../src/core";
import { DATABASE_FILE } from "../../../src/core";
import { openDatabase } from "../../../src/core/storage";
import { random } from "../random";
import type { AudioView } from "./audio";
import type { CitationView } from "./citations";
import { notKept } from "./compare";
import type { Step } from "./plan";
import { type Built, newFolder, start } from "./run";
import type { View } from "./view";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GAPS = [HOUR, 6 * HOUR, DAY, 6 * DAY, 15 * DAY, 29 * DAY, 30 * DAY, 31 * DAY];

type Deleted = { item: DeletedItem; before: View; marker: string | null };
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

function outsideFiles(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  const visit = (at: string) => {
    if (!existsSync(at)) return;
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const info = lstatSync(path);
      const key = path.slice(folder.length + 1);
      if (info.isSymbolicLink()) found[key] = `link:${readlinkSync(path)}:${info.mtimeMs}`;
      else if (info.isDirectory()) visit(path);
      else if (info.isFile()) {
        found[key] =
          `${info.mode}:${info.mtimeMs}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
      }
    }
  };
  for (const name of ["files", "output"]) visit(join(folder, name));
  return found;
}

function markerOf(item: DeletedItem, before: View, dataDir: string): string | null {
  if (item.kind === "mind") {
    const words = before.notes[item.name]?.text.join("\n") ?? "";
    return [...words.matchAll(/RetentionMARK\d+X\d+END/g)].at(-1)?.[0] ?? null;
  }
  if (item.kind === "document") {
    const text = before.documents[item.name]?.text;
    if (!text) return null;
    const pages: unknown = JSON.parse(text);
    let first = Array.isArray(pages) && typeof pages[0] === "string" ? pages[0] : "";
    if (!first) {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const file = db.get<{ path: string }>("SELECT path FROM documents WHERE id = ?", [item.id]);
        if (file && existsSync(file.path)) first = readFileSync(file.path, "utf8");
      } finally {
        db.close();
      }
    }
    return /^# Walk\d+D\d+ [^\n]+\n/.exec(first)?.[0] ?? null;
  }
  return null;
}

function expiredState(
  dataDir: string,
  item: DeletedItem,
  marker: string | null,
): { purged: boolean; files: string[]; remaining: number; retained: boolean } {
  const tables = { mind: "minds", document: "documents", folder: "library_groups" } as const;
  if (!(item.kind in tables)) return { purged: false, files: [], remaining: 0, retained: false };
  const table = tables[item.kind as keyof typeof tables];
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  let purged: boolean;
  let remaining = 0;
  let retained = false;
  try {
    purged =
      db.get<{ gone: number }>(`SELECT purged_at IS NOT NULL AS gone FROM ${table} WHERE id = ?`, [
        item.id,
      ])?.gone === 1;
    const rows =
      item.kind === "mind"
        ? "SELECT count(*) AS n FROM mind_updates WHERE mind_id = ?"
        : item.kind === "document"
          ? "SELECT count(*) AS n FROM passages WHERE document_id = ?"
          : "SELECT count(*) AS n FROM deleted_folder_items WHERE folder_id = ?";
    remaining = Number(db.get<{ n: number }>(rows, [item.id])?.n ?? 0);
    if (item.kind === "document") {
      retained =
        db.get(
          "SELECT 1 FROM retained_versions WHERE document_id = ? AND deleted_at IS NULL LIMIT 1",
          [item.id],
        ) !== undefined;
    }
  } finally {
    db.close();
  }
  return { purged, remaining, retained, files: marker ? markerFiles(dataDir, marker) : [] };
}

function restoreBatches(dataDir: string, recent: readonly Deleted[]): Deleted[][] {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  let paths: Map<string, string>;
  try {
    paths = new Map(
      db
        .all<{ id: string; path: string }>(
          "SELECT id, path FROM documents WHERE id IN (SELECT value FROM json_each(?))",
          [
            JSON.stringify(
              recent.filter(({ item }) => item.kind === "document").map(({ item }) => item.id),
            ),
          ],
        )
        .map(({ id, path }) => [id, path]),
    );
  } finally {
    db.close();
  }
  const groups: { paths: Set<string>; ids: Set<string> }[] = [{ paths: new Set(), ids: new Set() }];
  for (const { item } of recent) {
    if (item.kind !== "document") continue;
    const path = paths.get(item.id);
    let group = groups.find((each) => !path || !each.paths.has(path));
    if (!group) {
      group = { paths: new Set(), ids: new Set() };
      groups.push(group);
    }
    if (path) group.paths.add(path);
    group.ids.add(item.id);
  }
  return groups.map(({ ids }) =>
    recent.filter(({ item }) => item.kind !== "document" || ids.has(item.id)),
  );
}

/** Random work on either side of a real core restart, with time passing between the days. */
export async function calendarDay(built: Built, seed: number): Promise<string[]> {
  const folder = newFolder();
  const draw = random(seed);
  const problems: string[] = [];
  const tracked = new Map<string, Deleted>();
  let clock = Date.UTC(2026, 2, 1, Math.floor(draw.next() * 24));
  let previous: View | null = null;
  let previousAudio: AudioView[] = [];
  let beforeWork: Step[] = [];
  let waitingSuggestion: string | null = null;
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
          timeZone: draw.pick(["Europe/London", "Asia/Shanghai", "America/New_York"]),
          namespace,
          beforeWork,
          retentionMarkers: true,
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
      const immediate: Deleted[] = [];
      const done = worked.said.filter((each) => each.said === "done");
      for (const each of done) {
        if (each.said !== "done" || !each.view || !each.deleted) continue;
        if (each.action?.do === "askToChange" && each.action.note === waitingSuggestion) {
          const before = previous?.notes[each.action.note]?.suggestions ?? 0;
          const after = each.view.notes[each.action.note]?.suggestions ?? 0;
          if (after <= before)
            problems.push(
              `day ${day}: the requested Note suggestion was not made (${before} to ${after}): ${JSON.stringify(each.view.requests)}`,
            );
        }
        const current = new Set(each.deleted.map(key));
        for (const [id, gone] of tracked) {
          if (current.has(id)) continue;
          if (
            each.action?.do === "deleteForGood" &&
            gone.item.kind === "mind" &&
            each.action.note === gone.item.name
          )
            immediate.push(gone);
          tracked.delete(id);
        }
        for (const item of each.deleted) {
          const was = tracked.get(key(item));
          if (!was || was.item.deletedAt !== item.deletedAt) {
            const before = previous ?? each.view;
            tracked.set(key(item), {
              item,
              before,
              marker: markerOf(item, before, join(folder, "data")),
            });
          }
        }
        previous = each.view;
        if (each.audio) previousAudio = each.audio;
        if (each.time !== undefined) clock = Math.max(clock, each.time);
      }
      if (!previous) {
        problems.push(`day ${day}: no view`);
        break;
      }
      const beforeCitations: CitationView[] =
        worked.said.find((each) => each.said === "over")?.citations ?? [];
      for (const { item, marker } of immediate) {
        const result = expiredState(join(folder, "data"), item, marker);
        if (!result.purged || result.remaining > 0)
          problems.push(`day ${day}: ${key(item)} was not deleted for good`);
        if (result.files.length)
          problems.push(`day ${day}: ${key(item)} marker remains in ${result.files.join(", ")}`);
      }
      const externalBefore = outsideFiles(folder);
      const at = clock + draw.pick(GAPS);
      if (
        [...tracked.values()].some(
          ({ item }) => item.kind === "mind" && Date.parse(item.deletedAt) < at - 30 * DAY,
        ) &&
        draw.next() < 0.5
      ) {
        const interrupted = await start(built, {
          mode: "look",
          folder,
          run: run++,
          seed: daySeed,
          steps: 0,
          clockAt: at,
          fault: {
            kind: "stopAt",
            contains: "sql DELETE FROM mind_updates",
            when: draw.pick(["before", "after"]),
          },
        });
        if (interrupted.said.some((each) => each.said === "met") && !interrupted.stopped) {
          problems.push(`day ${day}: cleanup did not stop at its write`);
        }
      }
      const looked = await start(
        built,
        {
          mode: "look",
          folder,
          run: run++,
          seed: daySeed,
          steps: 0,
          clockAt: at,
          timeZone: draw.pick(["Europe/London", "Asia/Shanghai", "America/New_York"]),
          retentionMarkers: true,
        },
        120_000,
      );
      const saw = looked.said.find((each) => each.said === "looked");
      const stuck = looked.said.filter((each) => each.said === "stuck");
      if (looked.stopped || saw?.said !== "looked" || !saw.deleted || stuck.length) {
        problems.push(`day ${day}: opening failed: ${JSON.stringify(stuck)} ${looked.errors}`);
        break;
      }
      if (JSON.stringify(outsideFiles(folder)) !== JSON.stringify(externalBefore)) {
        problems.push(`day ${day}: a file outside the data folder changed during opening`);
      }
      for (const before of previousAudio) {
        const after = saw.audio?.find((each) => each.id === before.id);
        if (!after) {
          if (!tracked.has(`mind:${before.mindId}`))
            problems.push(`day ${day}: Meeting ${before.id} disappeared`);
          continue;
        }
        if (before.keptUntilDeleted && before.parts > 0 && after.parts < before.parts) {
          problems.push(`day ${day}: kept Meeting audio ${before.id} disappeared`);
        } else if (!before.keptUntilDeleted && before.expiresAt && before.parts > 0) {
          if (at >= Date.parse(before.expiresAt) && after.parts > 0) {
            problems.push(`day ${day}: expired Meeting audio ${before.id} remains`);
          } else if (at < Date.parse(before.expiresAt) && after.parts < before.parts) {
            problems.push(`day ${day}: Meeting audio ${before.id} was deleted early`);
          }
        }
      }
      previousAudio = saw.audio ?? [];
      const afterCitations = saw.citations ?? [];
      for (const before of beforeCitations) {
        if (tracked.has(`mind:${before.mindId}`)) continue;
        const after = afterCitations.find(
          (each) => each.mindId === before.mindId && each.id === before.id,
        );
        if (!after || after.documentId !== before.documentId || after.quote !== before.quote) {
          problems.push(`day ${day}: a Citation in Note ${before.mindId} was lost or changed`);
        } else if (
          before.documentId &&
          tracked.has(`document:${before.documentId}`) &&
          after.liveDocumentId !== null
        ) {
          problems.push(`day ${day}: Citation ${before.id} still points to a deleted Document`);
        } else if (
          before.documentId &&
          tracked.has(`document:${before.documentId}`) &&
          after.check === "cant-check" &&
          after.reason !== "document-removed"
        ) {
          problems.push(`day ${day}: Citation ${before.id} does not say its Document was removed`);
        }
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
      for (const { item, marker } of expired) {
        const result = expiredState(join(folder, "data"), item, marker);
        if (!result.purged || result.remaining > 0)
          problems.push(
            `day ${day}: ${key(item)} was not purged (${result.remaining} rows remain)`,
          );
        const stillCited =
          item.kind === "document" && afterCitations.some((each) => each.documentId === item.id);
        const files =
          result.retained || stillCited
            ? result.files.filter(
                (file) => file !== DATABASE_FILE && file !== `${DATABASE_FILE}-wal`,
              )
            : result.files;
        if (files.length)
          problems.push(`day ${day}: ${key(item)} marker still in ${files.join(", ")}`);
        tracked.delete(key(item));
      }
      for (const batch of recent.length > 0 ? restoreBatches(join(folder, "data"), recent) : []) {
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
              restore: batch.map(({ item }) => ({ kind: item.kind, id: item.id })),
            },
            120_000,
          );
          const restoredView = restored.said.find((each) => each.said === "restored");
          if (
            restored.stopped ||
            restoredView?.said !== "restored" ||
            restored.said.some((each) => each.said === "stuck")
          ) {
            problems.push(
              `day ${day}: restore failed: ${JSON.stringify(restored.said)} ${restored.errors}`,
            );
          } else {
            for (const { item, before } of batch) {
              if (item.kind === "mind") {
                const beforeNote = before.notes[item.name];
                const afterNote = restoredView.view.notes[item.name];
                if (
                  beforeNote &&
                  JSON.stringify(beforeNote.text) !== JSON.stringify(afterNote?.text)
                ) {
                  problems.push(`day ${day}: ${key(item)} did not restore its words`);
                }
                if (
                  beforeNote &&
                  JSON.stringify(beforeNote.versions) !== JSON.stringify(afterNote?.versions)
                ) {
                  problems.push(`day ${day}: ${key(item)} did not restore its Versions`);
                }
                if (beforeNote && beforeNote.suggestions !== afterNote?.suggestions) {
                  problems.push(`day ${day}: ${key(item)} did not restore its suggestions`);
                }
              } else if (item.kind === "document") {
                const beforeDoc = before.documents[item.name];
                const afterDoc = restoredView.view.documents[item.name];
                if (beforeDoc && !afterDoc) {
                  problems.push(`day ${day}: ${key(item)} was not restored`);
                } else if (beforeDoc?.status === "ready" && beforeDoc.text !== afterDoc?.text) {
                  problems.push(
                    `day ${day}: ${key(item)} ${item.name} did not restore its text: ${JSON.stringify(beforeDoc)} -> ${JSON.stringify(afterDoc)}`,
                  );
                }
                if (
                  beforeDoc &&
                  JSON.stringify(beforeDoc.notes) !== JSON.stringify(afterDoc?.notes)
                ) {
                  problems.push(`day ${day}: ${key(item)} did not restore its highlights`);
                }
                const beforeDeck = before.decks[item.name];
                const afterDeck = restoredView.view.decks[item.name];
                if (
                  beforeDeck &&
                  JSON.stringify(beforeDeck.suggestions) !== JSON.stringify(afterDeck?.suggestions)
                ) {
                  problems.push(`day ${day}: ${key(item)} did not restore its Deck suggestions`);
                }
              }
            }
          }
        } finally {
          rmSync(copy, { recursive: true, force: true });
        }
      }
      beforeWork = [];
      const choices = recent.filter(
        ({ item }) => item.name !== "" && ["mind", "document", "folder"].includes(item.kind),
      );
      if (waitingSuggestion) {
        if (recent.some(({ item }) => item.kind === "mind" && item.name === waitingSuggestion)) {
          beforeWork.push({ do: "restoreNote", note: waitingSuggestion });
        }
        waitingSuggestion = null;
      } else if (choices.length > 0 && draw.next() < 0.65) {
        const { item } = draw.pick(choices);
        if (item.kind === "mind") {
          beforeWork.push({ do: "restoreNote", note: item.name });
          if (draw.next() < 0.5) beforeWork.push({ do: "deleteNote", note: item.name });
        } else if (item.kind === "document") {
          beforeWork.push({ do: "restoreFile", file: item.name });
          if (draw.next() < 0.5) beforeWork.push({ do: "deleteFiles", files: [item.name] });
        } else if (item.kind === "folder") {
          beforeWork.push({ do: "restoreFolder", folder: item.name });
          if (draw.next() < 0.5) beforeWork.push({ do: "deleteFolder", folder: item.name });
        }
      }
      const liveNotes = Object.keys(saw.view.notes).filter((name) => !/ \(\d+\)$/.test(name));
      if (liveNotes.length > 0 && draw.next() < 0.5) {
        const note = draw.pick(liveNotes);
        beforeWork.push({ do: "keepVersion", note, name: `Time ${seed} day ${day}` });
        const action = draw.pick(["type", "checkNote", "ask", "export"] as const);
        if (action === "type")
          beforeWork.push({ do: "type", note, text: `Later work ${seed} day ${day}.` });
        else if (action === "checkNote") beforeWork.push({ do: "checkNote", note });
        else if (action === "ask")
          beforeWork.push({ do: "ask", note, words: `What happened on day ${day}?` });
        else beforeWork.push({ do: "export", note, format: "markdown" });
      }
      const docs = Object.entries(saw.view.documents).flatMap(([file, document]) => {
        if (document.status !== "ready" || / \(\d+\)$/.test(file)) return [];
        const quote = /Walk\d+D\d+ Station \d+ logged \d+ high tides in March\./.exec(
          document.text,
        )?.[0];
        return quote ? [{ file, quote }] : [];
      });
      if (day === 0 && liveNotes.length > 0 && docs.length > 0 && draw.next() < 0.7) {
        const note = draw.pick(liveNotes);
        const { file, quote } = draw.pick(docs);
        beforeWork.push({ do: "citeFile", note, file, quote });
        beforeWork.push({ do: "keepVersion", note, name: `Cited ${seed} day ${day}` });
        beforeWork.push({ do: "deleteFiles", files: [file] });
      }
      const withoutSuggestions = liveNotes.filter(
        (name) => saw.view.notes[name]?.suggestions === 0,
      );
      if (day === 0 && withoutSuggestions.length > 0 && draw.next() < 0.6) {
        const note = draw.pick(withoutSuggestions);
        beforeWork.push({ do: "askToChange", note, line: `Waiting ${seed} day ${day}.` });
        beforeWork.push({ do: "deleteNote", note });
        waitingSuggestion = note;
      }
      previous = saw.view;
      clock = at;
      if (problems.length) break;
    }
    return problems;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
