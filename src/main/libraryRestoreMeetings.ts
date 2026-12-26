import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replaceFile } from "../core/meetings/replaceFile";
import { flush, flushFolder, namesIn } from "./libraryCopyFiles";

export function moveLaterMeetings(dataDir: string, aside: string, restored: string): void {
  moveMeetings(dataDir, aside, restored, false);
}

export function putLaterMeetingsBack(dataDir: string, aside: string, restored: string): void {
  moveMeetings(dataDir, aside, restored, true);
}

function moveMeetings(dataDir: string, aside: string, restored: string, back: boolean): void {
  const db = new DatabaseSync(restored, { readOnly: true });
  let known: Set<string>;
  try {
    const hasMeetings = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meetings'")
      .get();
    known = new Set(
      hasMeetings
        ? db
            .prepare("SELECT id FROM meetings")
            .all()
            .flatMap((row) => (typeof row.id === "string" ? [row.id] : []))
        : [],
    );
  } finally {
    db.close();
  }
  const meetingIds = [
    ...namesIn(join(dataDir, "meetings")),
    ...namesIn(join(aside, "meetings")),
  ].flatMap((name) => {
    const match = /^([0-9a-f-]{36})(?:\.health\.json)?$/i.exec(name);
    return match?.[1] ? [match[1]] : [];
  });
  const transcriptIds = [
    ...namesIn(join(dataDir, "Transcripts")),
    ...namesIn(join(aside, "Transcripts")),
  ].flatMap((name) => {
    const match = /^([0-9a-f-]{36})\.(?:vtt|json)$/i.exec(name);
    return match?.[1] ? [match[1]] : [];
  });
  const from = back ? aside : dataDir;
  const to = back ? dataDir : aside;
  for (const id of new Set([...meetingIds, ...transcriptIds])) {
    if (known.has(id)) continue;
    move(join(from, "meetings", id), join(to, "meetings", id));
    move(join(from, "meetings", `${id}.health.json`), join(to, "meetings", `${id}.health.json`));
    for (const ext of ["vtt", "json"])
      move(join(from, "Transcripts", `${id}.${ext}`), join(to, "Transcripts", `${id}.${ext}`));
    relocateTranscriptState(from, to, id);
  }
}

function move(from: string, to: string): void {
  if (!existsSync(from)) return;
  if (existsSync(to)) throw new Error(`A Meeting file already exists at ${to}.`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  flushFolder(dirname(from));
  flushFolder(dirname(to));
}

function relocateTranscriptState(from: string, to: string, id: string): void {
  const file = join(to, "Transcripts", `${id}.json`);
  if (!existsSync(file)) return;
  let state: unknown;
  try {
    state = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    console.warn(
      "libraryRestore.transcriptStateUnreadable",
      error instanceof Error ? error.message : String(error),
    );
    return;
  }
  if (typeof state !== "object" || state === null || !("savedPath" in state)) return;
  if (state.savedPath !== join(from, "Transcripts", `${id}.vtt`)) return;
  state.savedPath = join(to, "Transcripts", `${id}.vtt`);
  replaceFile(file, Buffer.from(JSON.stringify(state), "utf8"));
  flush(file);
  flushFolder(dirname(file));
}
