/** What a User would see of their data, by its names, to compare one run with another (#5195). */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import * as Y from "yjs";
import { type Core, DATABASE_FILE, MIND_CONTENT_FIELD } from "../../../src/core";
import { KEPT_DECKS_FOLDER } from "../../../src/core/decks/kept";
import { readVtt } from "../../../src/core/documents/formats/vtt";
import { METADATA_CURRENT_SINCE } from "../../../src/core/documents/metadataVersion";
import { openDatabase } from "../../../src/core/storage";
import { claimSpans } from "../../../src/renderer/src/editor/claimChecks";
import { part, textOf, unzip } from "../docx";
import { readMind } from "../minds";
import { deckText } from "./deck";
import type { World } from "./world";

const FINISHED = new Set(["ready", "failed", "no-text"]);

/** What still works on something, in words; empty once nothing does. */
export async function atWork(core: Core): Promise<string[]> {
  const [documents, folders, meetings, checks, turns] = await Promise.all([
    core.listDocuments(),
    core.listLinkedFolders(),
    core.listMeetings(),
    core.listRunningChecks(),
    core.noteRunningTurns(),
  ]);
  // Files wait their turn while a call records (#135).
  const onACall = meetings.some((each) => each.status === "recording" || each.status === "paused");
  return [
    ...documents
      .filter((each) => !(onACall && each.status === "queued"))
      .filter((each) => !FINISHED.has(each.status) || each.stillReading)
      .map((each) => `reading ${each.name}: ${each.status}`),
    ...folders
      .filter((each) => each.status === "scanning")
      .map((each) => `looking through ${basename(each.path)}`),
    ...meetings
      .filter((each) => each.status === "stopped")
      .filter(
        (each) =>
          !["saved", "empty"].includes(each.transcript?.state ?? "") || each.transcript?.separating,
      )
      .map((each) => `transcribing: ${each.transcript?.state}`),
    ...meetings.filter((each) => each.fill?.state === "filling").map(() => "writing call notes"),
    ...(JSON.stringify(checks).includes('"mindId"') ? [`checking ${JSON.stringify(checks)}`] : []),
    ...turns.map((each) => `answering ${each.turnId}`),
  ];
}

/**
 * Waits until nothing is at work any more; what still is after 20 seconds, in words. `cleared`:
 * until a start took out what the one before it left unfinished, too.
 */
export async function settled(core: Core, cleared?: World["places"]): Promise<string[]> {
  let quiet = 0;
  for (const until = Date.now() + 20_000; ; ) {
    const working = [...(await atWork(core)), ...(cleared ? leftOver(cleared) : [])];
    quiet = working.length === 0 ? quiet + 1 : 0;
    if (quiet >= 2) return [];
    if (Date.now() >= until && working.length > 0) return working;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/**
 * Waits until the start has looked at each file: at one that changed while the app was away, and,
 * for what this version stores of a file besides its text, at one an older version read. What still
 * isn't after 20 seconds, in words. One put aside, as the app stopped twice with it open, isn't
 * looked at before Retry.
 */
export async function catchingUp({ dataDir }: World["places"]): Promise<string[]> {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const isLater = (path: string, seenMs: number | null) =>
    seenMs !== null && existsSync(path) && Math.abs(statSync(path).mtimeMs - seenMs) >= 1;
  try {
    for (const until = Date.now() + 20_000; ; ) {
      const left = db
        .all<{ name: string; path: string; seenMs: number | null; behind: number }>(
          `SELECT name, path, file_mtime_ms AS seenMs, metadata_version < ? AS behind FROM documents
           WHERE deleted_at IS NULL AND file_status = 'available'
             AND failure_reason IS NOT 'app-stopped'`,
          [BigInt(METADATA_CURRENT_SINCE)],
        )
        .filter(({ path, seenMs, behind }) => behind || isLater(path, seenMs));
      if (left.length === 0) return [];
      if (Date.now() >= until) return left.map(({ name }) => `not looked at again: ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  } finally {
    db.close();
  }
}

const LEFT_OVER = /\.(?:part|partial|tmp)$|~$/;

function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((each) => {
    const path = join(folder, each.name);
    return each.isDirectory() ? filesUnder(path) : each.isFile() ? [path] : [];
  });
}

/** The files begun and never finished, or not taken out. */
const leftOver = (places: World["places"]): string[] =>
  [places.dataDir, places.output, places.files]
    .flatMap(filesUnder)
    .filter((path) => LEFT_OVER.test(path))
    .map((path) => `left over: ${relative(places.root, path)}`);

/** What a saved file says, or why it isn't a whole one. */
function savedText(path: string): string {
  const bytes = readFileSync(path);
  if (!/\.(?:docx|xlsx)$/.test(path)) return bytes.toString("utf8");
  try {
    const parts = unzip(bytes);
    if (path.endsWith(".xlsx")) return part(parts, "xl/worksheets/sheet1.xml");
    return textOf(part(parts, "word/document.xml"));
  } catch (error) {
    return `NOT A WHOLE FILE: ${error instanceof Error ? error.message : String(error)}`;
  }
}

const blocksOf = (state: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return { blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) };
};

export interface View {
  notes: Record<
    string,
    { folder: string | null; text: string[]; marks: string[]; versions: string[] }
  >;
  documents: Record<
    string,
    { folder: string | null; status: string; text: string; notes: string[] }
  >;
  folders: string[];
  linked: string[];
  deleted: string[];
  settings: Record<string, unknown>;
  tabs: string[];
  requests: string[];
  calls: Record<string, { status: string; pausedBy: string | null; lines: number }>;
  output: Record<string, string>;
  /** The User's decks as their files on disk say, and how each can be put back. */
  decks: Record<string, { says: string; before: string | null }>;
}

const count = (names: readonly string[]) => {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return nth === 1 ? name : `${name} (${nth})`;
  });
};

const keptText = async (places: World["places"], documentId: string, keptId: string) =>
  deckText(
    new Uint8Array(
      readFileSync(join(places.dataDir, KEPT_DECKS_FOLDER, documentId, `${keptId}.pptx`)),
    ),
  );

export async function viewOf({ core, places }: World): Promise<View> {
  const [minds, documents, library, linked, deleted, settings, layout, meetings, providers] =
    await Promise.all([
      core.listMinds(),
      core.listDocuments(),
      core.getLibrary(),
      core.listLinkedFolders(),
      core.listDeleted(),
      core.getSettings(),
      core.getLayout("main"),
      core.listMeetings(),
      core.listChatProviders(),
    ]);
  const folderName = (id: string | null) =>
    library.groups.find((each) => each.id === id)?.name ?? (id === null ? null : "GONE");
  const mindName = (id: string) => minds.find((each) => each.id === id)?.title ?? "GONE";
  const view: View = {
    notes: {},
    documents: {},
    folders: library.groups.map((each) => `${folderName(each.parentId) ?? ""}/${each.name}`).sort(),
    linked: linked
      .map(
        (each) =>
          `${basename(each.path)} ${each.status} ${each.progress.indexed}/${each.progress.files}`,
      )
      .sort(),
    deleted: deleted.map((each) => `${each.kind} ${each.name}`).sort(),
    settings: {
      language: settings.user.language,
      author: settings.user.authorName,
      models: providers.map((each) => each.kind).sort(),
    },
    tabs: layout.groups.flatMap((group) =>
      group.tabs.map(({ item }) => (item.kind === "mind" ? mindName(item.mindId) : item.kind)),
    ),
    requests: [],
    calls: {},
    output: {},
    decks: {},
  };
  const titles = count(minds.map((each) => each.title));
  for (const [at, mind] of minds.entries()) {
    const { state } = await core.openMind(mind.id);
    const read = readMind(blocksOf(state));
    const { checkpoints } = await core.listCheckpoints(mind.id);
    const text: string[] = [];
    read.forEach((block) => {
      text.push(`${block.type.name}: ${block.textContent}`);
    });
    view.notes[titles[at] ?? ""] = {
      folder: folderName(mind.folderId),
      text,
      marks: claimSpans(read, null).map(
        ({ sentence, check }) => `${check.state}: ${sentence.text}`,
      ),
      versions: checkpoints.flatMap((each) => (each.name === null ? [] : [each.name])).sort(),
    };
    for (const turn of await core.noteTurnsForMind(mind.id)) {
      if (turn.mindId === mind.id) {
        const asked = turn.request.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>");
        const why = turn.problem === null ? "" : ` (${turn.problem})`;
        view.requests.push(`${asked} → ${turn.outcome}${why}: ${turn.reply}`);
      }
    }
  }
  view.requests.sort();
  const filed = new Map(library.assignments.map((each) => [each.documentId, each.groupId]));
  // Named in the language of the moment its call was first written down.
  const names = count(documents.map((each) => each.name.replace(/^转写稿 · /, "Transcript · ")));
  for (const [at, document] of documents.entries()) {
    const annotations = await core.listAnnotations(document.id);
    const kept = document.status === "ready" || document.failure?.reason === "app-stopped";
    const text = kept ? await core.readDocumentText(document.id) : null;
    view.documents[names[at] ?? ""] = {
      folder: folderName(filed.get(document.id) ?? null),
      status: document.failure
        ? `${document.status}: ${document.failure.reason} ${document.failure.message}`
        : document.status,
      text: JSON.stringify(text?.pages.map((page) => page.text) ?? null),
      notes: annotations.map((each) => `${each.note}`),
    };
  }
  for (const meeting of meetings) {
    view.calls[mindName(meeting.mindId)] = {
      status: meeting.status,
      pausedBy: meeting.pausedBy,
      lines: meeting.transcript?.lines ?? 0,
    };
  }
  for (const { id, kind, name, path } of documents) {
    if (kind !== "pptx") continue;
    const { sitting } = await core.keptDeckStates(id);
    const says = await deckText(new Uint8Array(readFileSync(path)));
    view.decks[name] = { says, before: sitting && (await keptText(places, id, sitting.id)) };
  }
  for (const path of filesUnder(places.output)) {
    view.output[relative(places.output, path)] = savedText(path);
  }
  return view;
}

/** How many live rows each table holds. */
export function rowsIn({ places }: Pick<World, "places">): Record<string, number> {
  const db = openDatabase(join(places.dataDir, DATABASE_FILE));
  try {
    const tables = db.all<{ name: string; deletes: number }>(
      `SELECT m.name, EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'deleted_at') AS deletes
       FROM sqlite_master m WHERE m.type = 'table' AND m.sql NOT LIKE 'CREATE VIRTUAL%'
         AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name`,
    );
    return Object.fromEntries(
      tables.map(({ name, deletes }) => [
        name,
        db.get<{ rows: number }>(
          `SELECT count(*) AS rows FROM "${name}"${deletes ? " WHERE deleted_at IS NULL" : ""}`,
        )?.rows ?? 0,
      ]),
    );
  } finally {
    db.close();
  }
}

/** The lines a Transcript holds twice: read from the recording again though they were there. */
const saidTwice = (places: World["places"]): string[] =>
  filesUnder(join(places.dataDir, "Transcripts"))
    .filter((path) => path.endsWith(".vtt"))
    .flatMap((path) => {
      const lines = readVtt(readFileSync(path, "utf8")).cues.map(
        ({ speaker, startMs, text }) => `${speaker} at ${startMs}: ${text}`,
      );
      return lines.filter((line, at) => lines.indexOf(line) !== at).map((line) => `twice: ${line}`);
    });

/** What must never be so in a data folder nothing works on, in words. */
export function wrongIn({ places }: Pick<World, "places">): string[] {
  const wrong: string[] = [];
  const db = openDatabase(join(places.dataDir, DATABASE_FILE));
  try {
    for (const row of db.all<Record<string, unknown>>("PRAGMA integrity_check")) {
      if (row.integrity_check !== "ok") wrong.push(`database: ${JSON.stringify(row)}`);
    }
    for (const row of db.all("PRAGMA foreign_key_check")) {
      wrong.push(`a row that points to nothing: ${JSON.stringify(row)}`);
    }
  } finally {
    db.close();
  }
  return [...wrong, ...saidTwice(places), ...leftOver(places)];
}
