import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type CitationAttributes, DATABASE_FILE } from "../../../src/core";
import { listParts, meetingFolder } from "../../../src/core/meetings/audioFiles";
import { openDatabase } from "../../../src/core/storage";
import { citationState } from "../../../src/shared/citations";
import { connectToMind } from "../mindClient";
import { note, readMind, writeMind } from "../minds";
import { untouched } from "./faults";
import { settled } from "./view";
import type { World } from "./world";

const SOURCE = "The harbour opened in 1954.";
const NOTE = "The signed agreement stays in this Note.";
const LINKED = "The User keeps this file in their Linked folder.";

export interface TimedIds {
  note: string;
  document: string;
  folder: string;
  witness: string;
  checkpoint: string;
  meeting: string;
  citation: CitationAttributes;
  sentFile: string;
  checkRecord: string;
  sourceModified: number;
  linkedModified: number;
}

export type TimedAction =
  | { kind: "prepare" }
  | { kind: "look"; ids: TimedIds }
  | { kind: "restore-and-delete"; ids: TimedIds };

export interface TimedView {
  ids: TimedIds;
  deleted: { kind: string; id: string; deletedAt: string }[];
  noteWords: string | null;
  witnessWords: string;
  restoredWords: string | null;
  checkpoint: boolean;
  sourceFile: string;
  linkedFile: string;
  sentWords: string;
  recordExists: boolean;
  sourceModified: number;
  linkedModified: number;
  audioKept: boolean;
  audioParts: number;
  retainedCitation: string;
  purged: { note: boolean; document: boolean; folder: boolean; noteUpdates: number };
  restoreProblem: string | null;
}

const sourcePath = (world: World) => join(world.places.files, "Evidence.md");
const linkedPath = (world: World) => join(world.places.files, "Linked", "Kept.md");

async function wordsOf(world: World, id: string): Promise<string> {
  const client = await connectToMind(world.core, id);
  const words = readMind(client).textContent;
  await world.core.closeMind(id);
  return words;
}

async function prepare(world: World): Promise<TimedIds> {
  const { core, places } = world;
  await core.updateSettings({ device: { meetingNoticeAccepted: true } });
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  world.talk(12_000);
  await core.stopMeeting(meeting.id);
  await core.keepMeetingAudio({ meetingId: meeting.id, kept: true });

  untouched.writeFileSync(sourcePath(world), `# Evidence\n\n${SOURCE}\n`);
  untouched.mkdirSync(join(places.files, "Linked"), { recursive: true });
  untouched.writeFileSync(linkedPath(world), `# Kept\n\n${LINKED}\n`);
  await core.addLinkedFolder(join(places.files, "Linked"));
  const folder = await core.createLibraryGroup({ name: "Archive", description: "" });
  const added = await core.addDocuments([sourcePath(world)], { groupId: folder.id });
  const id = added.documents[0]?.id;
  if (!id) throw new Error("The evidence was not added.");
  const waiting = await settled(core);
  if (waiting.length > 0) throw new Error(waiting.join(", "));
  const document = (await core.listDocuments()).find((each) => each.id === id);
  if (!document?.contentHash) throw new Error("The evidence was not read.");

  const witness = await core.createMind({ title: "Witness" });
  const witnessClient = await connectToMind(core, witness.id);
  const cited = note("The harbour opened in 1954.");
  const citation: CitationAttributes = {
    passageId: "passage",
    documentId: document.id,
    documentName: document.name,
    contentHash: document.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: SOURCE,
    check: "found",
    checkReason: null,
  };
  cited.content?.push({ type: "citation", attrs: citation });
  writeMind(witnessClient, [cited]);
  await witnessClient.settled();
  await core.closeMind(witness.id);
  await core.setOutputLocation(places.output);
  const sent = await core.saveMindExport(witness.id, { format: "markdown" });
  const record = await core.saveCheckRecord(witness.id);
  if (sent.status !== "saved" || record.status !== "saved") {
    throw new Error("The sent file or check record was not saved.");
  }

  const gone = await core.createMind({ title: "Agreement", folderId: folder.id });
  const client = await connectToMind(core, gone.id);
  writeMind(client, [note(NOTE)]);
  await client.settled();
  await core.closeMind(gone.id);
  const checkpoint = await core.saveCheckpoint(gone.id, "compare");
  await core.deleteMind(gone.id);
  await core.deleteDocument(document.id);
  await core.deleteLibraryGroup(folder.id);
  return {
    note: gone.id,
    document: document.id,
    folder: folder.id,
    witness: witness.id,
    checkpoint: checkpoint.id,
    meeting: meeting.id,
    citation,
    sentFile: sent.file.path,
    checkRecord: record.file.path,
    sourceModified: statSync(sourcePath(world)).mtimeMs,
    linkedModified: statSync(linkedPath(world)).mtimeMs,
  };
}

export async function timedWork(world: World, action: TimedAction): Promise<TimedView> {
  const { core, places } = world;
  const ids = action.kind === "prepare" ? await prepare(world) : action.ids;
  let restoredWords: string | null = null;
  if (action.kind === "restore-and-delete") {
    await core.restore([
      { kind: "folder", id: ids.folder },
      { kind: "document", id: ids.document },
      { kind: "mind", id: ids.note },
    ]);
    restoredWords = await wordsOf(world, ids.note);
    const restored = (await core.listDocuments()).find((document) => document.id === ids.document);
    if (!restored || restored.contentHash !== ids.citation.contentHash) {
      throw new Error("The Document and its version did not come back.");
    }
    if (
      !(await core.listCheckpoints(ids.note)).checkpoints.some((each) => each.id === ids.checkpoint)
    ) {
      throw new Error("The Note's Checkpoint did not come back.");
    }
    await core.deleteMind(ids.note);
    await core.deleteDocument(ids.document);
    await core.deleteLibraryGroup(ids.folder);
  }
  const deleted = await core.listDeleted();
  const minds = await core.listMinds();
  const noteWords = minds.some((each) => each.id === ids.note)
    ? await wordsOf(world, ids.note)
    : null;
  const witnessWords = await wordsOf(world, ids.witness);
  const meeting = (await core.listMeetings()).find((each) => each.id === ids.meeting);
  const kept = await core.listKeptCitationTexts();
  const retainedCitation = citationState(ids.citation, await core.listDocuments(), kept).check;
  const db = openDatabase(join(places.dataDir, DATABASE_FILE));
  let purged: TimedView["purged"];
  let checkpoint: boolean;
  try {
    const isPurged = (table: string, id: string) =>
      db.get<{ purged: number }>(
        `SELECT purged_at IS NOT NULL AS purged FROM ${table} WHERE id = ?`,
        [id],
      )?.purged === 1;
    purged = {
      note: isPurged("minds", ids.note),
      document: isPurged("documents", ids.document),
      folder: isPurged("library_groups", ids.folder),
      noteUpdates: Number(
        db.get<{ count: number }>("SELECT count(*) AS count FROM mind_updates WHERE mind_id = ?", [
          ids.note,
        ])?.count ?? 0,
      ),
    };
    checkpoint =
      db.get("SELECT 1 FROM mind_checkpoints WHERE id = ?", [ids.checkpoint]) !== undefined;
  } finally {
    db.close();
  }
  let restoreProblem: string | null = null;
  if (purged.note) {
    try {
      await core.restore([{ kind: "mind", id: ids.note }]);
    } catch (error) {
      restoreProblem = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    ids,
    deleted: deleted.map(({ kind, id, deletedAt }) => ({ kind, id, deletedAt })),
    noteWords,
    witnessWords,
    restoredWords,
    checkpoint,
    sourceFile: readFileSync(sourcePath(world), "utf8"),
    linkedFile: readFileSync(linkedPath(world), "utf8"),
    sentWords: readFileSync(ids.sentFile, "utf8"),
    recordExists: existsSync(ids.checkRecord),
    sourceModified: statSync(sourcePath(world)).mtimeMs,
    linkedModified: statSync(linkedPath(world)).mtimeMs,
    audioKept: meeting?.audio.keptUntilDeleted === true,
    audioParts: existsSync(meetingFolder(places.dataDir, ids.meeting))
      ? listParts(meetingFolder(places.dataDir, ids.meeting)).length
      : 0,
    retainedCitation,
    purged,
    restoreProblem,
  };
}
