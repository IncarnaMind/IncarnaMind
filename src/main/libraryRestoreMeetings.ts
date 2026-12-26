import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replaceFile } from "../core/meetings/replaceFile";
import { flush, flushFolder, namesIn } from "./libraryCopyFiles";

export function moveLaterMeetings(dataDir: string, aside: string, restored: string): void {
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
  for (const id of new Set([...meetingIds, ...transcriptIds])) {
    if (known.has(id)) continue;
    move(join(dataDir, "meetings", id), join(aside, "meetings", id));
    move(
      join(dataDir, "meetings", `${id}.health.json`),
      join(aside, "meetings", `${id}.health.json`),
    );
    for (const ext of ["vtt", "json"])
      move(
        join(dataDir, "Transcripts", `${id}.${ext}`),
        join(aside, "Transcripts", `${id}.${ext}`),
      );
    relocateTranscriptState(dataDir, aside, id);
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

function relocateTranscriptState(dataDir: string, aside: string, id: string): void {
  const file = join(aside, "Transcripts", `${id}.json`);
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
  if (state.savedPath !== join(dataDir, "Transcripts", `${id}.vtt`)) return;
  state.savedPath = join(aside, "Transcripts", `${id}.vtt`);
  replaceFile(file, Buffer.from(JSON.stringify(state), "utf8"));
  flush(file);
  flushFolder(dirname(file));
}
