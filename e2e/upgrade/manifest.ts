import type { Page } from "@playwright/test";
import type { SettingsPatch } from "../../src/core/api";
import { readCheckpointsFromDb, readLiveMindIdsFromDb, readSkillNamesFromDb } from "./inspect";
import { viaCore } from "./layout";
import { type NoteRead, readNote } from "./notes";

export interface CheckpointRecord {
  id: string;
  reason: string;
  /** Whether it holds the Note as it is now. */
  current: boolean;
  read: NoteRead | null;
}

/** What a profile holds that a person would miss if it changed, read the same way in any version. */
export interface Manifest {
  documents: {
    id: string;
    name: string;
    kind: string;
    contentHash: string;
    status: string;
    failureReason: string | null;
    fileStatus: string;
    linked: boolean;
    folderId: string | null;
    tags: string[];
  }[];
  notes: {
    id: string;
    title: string;
    folderId: string | null;
    read: NoteRead;
    checkpoints: CheckpointRecord[];
  }[];
  tags: string[];
  folders: string[];
  folderItems: { id: string; name: string; parentId: string | null; keepInside: boolean }[];
  deleted: { kind: string; id: string; name: string }[];
  linkedFolders: { id: string; path: string; status: string }[];
  settings: Record<string, unknown>;
  meetings: {
    id: string;
    mindId: string;
    transcriptDocumentId: string | null;
    transcriptLines: number;
    transcriptState: string | null;
    transcriptText: string | null;
    audioKept: boolean;
    recordedMs: number;
    speakers: Record<string, string>;
  }[];
  conversations: {
    mindId: string;
    conversationId: string;
    pairingId: string;
    client: string | null;
    turns: { request: string; reply: string; outcome: string; client: string | null }[];
  }[];
  skills: string[];
  canvases: string[];
  annotations: { documentId: string; colour: string; quote: string; note: string | null }[];
  fileChecks: {
    documentId: string;
    contentHash: string;
    targetId: string;
    read: NoteRead;
  }[];
}

/** The settings a person changes, by where they are kept: what the newer version must still show. */
export const SETTINGS_CHANGED: Required<SettingsPatch> = {
  user: {
    authorName: "Avery Lin",
    suggestWhileWriting: false,
    keepWebPageLook: false,
    meetingWords: ["Kestrel", "Harrow Point"],
  },
  device: { sidebarWidth: 300, appearance: "dark", motion: "reduced", keepMeetingAudio: true },
};

const settingsOf = (settings: { user: object; device: object; language: string }) => ({
  language: settings.language,
  ...Object.fromEntries(
    Object.keys(SETTINGS_CHANGED.user).map((key) => [
      `user.${key}`,
      (settings.user as Record<string, unknown>)[key],
    ]),
  ),
  ...Object.fromEntries(
    Object.keys(SETTINGS_CHANGED.device).map((key) => [
      `device.${key}`,
      (settings.device as Record<string, unknown>)[key],
    ]),
  ),
});

/** Reads the profile the window's app runs on. */
export async function takeManifest(window: Page): Promise<Manifest> {
  const raw = await viaCore(
    window,
    async (core) => {
      const [documents, minds, tags, deleted, linked, settings, library, meetings, conversations] =
        await Promise.all([
          core.listDocuments(),
          core.listMinds(),
          core.listTags(),
          core.listDeleted(),
          core.listLinkedFolders(),
          core.getSettings(),
          core.getLibrary(),
          core.listMeetings(),
          core.noteConversations(),
        ]);
      const notes = [];
      for (const mind of minds) {
        const opened = await core.openMind(mind.id);
        const checkpoints = await core.listCheckpoints(mind.id);
        await core.closeMind(mind.id);
        notes.push({
          id: mind.id,
          title: mind.title,
          folderId: mind.folderId,
          state: Array.from(opened.state),
          checkpoints: checkpoints.checkpoints
            .map((checkpoint) => ({
              id: checkpoint.id,
              reason: checkpoint.reason,
              current: checkpoint.id === checkpoints.current,
            }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        });
      }
      const turns = [];
      for (const conversation of conversations) {
        const held = await core.noteConversation(conversation.id);
        turns.push({
          mindId: conversation.notes[0]?.mindId ?? "",
          conversationId: conversation.id,
          pairingId: conversation.pairingId,
          client: conversation.client ?? null,
          turns: held.map((turn) => ({
            request: turn.request,
            reply: turn.reply,
            outcome: turn.outcome,
            client: turn.client ?? null,
          })),
        });
      }
      const canvases = (await core.listCanvases()).map((canvas) => canvas.title);
      const annotations: {
        documentId: string;
        colour: string;
        quote: string;
        note: string | null;
      }[] = [];
      for (const document of documents) {
        for (const annotation of await core.listAnnotations(document.id)) {
          annotations.push({
            documentId: document.id,
            colour: annotation.colour,
            quote: annotation.quote,
            note: annotation.note ?? null,
          });
        }
      }
      const meetingTexts: Record<string, string | null> = {};
      for (const meeting of meetings) {
        const transcriptId = meeting.transcript?.documentId;
        if (!transcriptId) {
          meetingTexts[meeting.id] = null;
          continue;
        }
        const read = await core.readDocumentText(transcriptId).catch(() => null);
        meetingTexts[meeting.id] = read
          ? read.pages
              .map((page) => page.text)
              .join("\n")
              .trim()
          : null;
      }
      const states = await core.checkStates(
        documents.map((document) => ({ kind: "file" as const, documentId: document.id })),
      );
      const fileChecks: {
        documentId: string;
        contentHash: string;
        targetId: string;
        state: number[];
      }[] = [];
      for (const state of states) {
        if (state.targetId === null || state.item.kind !== "file") continue;
        const doc = await core.readCheckDoc({ kind: "file", documentId: state.item.documentId });
        if (doc?.of.kind !== "file") continue;
        fileChecks.push({
          documentId: doc.of.documentId,
          contentHash: doc.of.contentHash,
          targetId: doc.targetId,
          state: Array.from(doc.state),
        });
      }
      return {
        documents,
        notes,
        tags,
        deleted,
        linked,
        settings,
        groups: library.groups,
        meetings,
        meetingTexts,
        conversations: turns,
        canvases,
        annotations,
        fileChecks,
      };
    },
    null,
  );
  const docsById = new Map(raw.documents.map((document) => [document.id, document]));
  return {
    documents: raw.documents
      .map((document) => ({
        id: document.id,
        name: document.name,
        kind: document.kind,
        contentHash: document.contentHash,
        status: document.status,
        failureReason: document.failure?.reason ?? null,
        fileStatus: document.fileStatus,
        linked: document.linkedFolderId !== null,
        folderId: document.folderId,
        tags: document.tags.map((tag) => tag.tagId).sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    notes: raw.notes
      .map((note) => ({
        id: note.id,
        title: note.title,
        folderId: note.folderId,
        read: readNote(new Uint8Array(note.state)),
        checkpoints: note.checkpoints.map((checkpoint) => ({
          id: checkpoint.id,
          reason: checkpoint.reason,
          current: checkpoint.current,
          read: null,
        })),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    tags: raw.tags.map((tag) => tag.name).sort(),
    folders: (raw.groups as { name: string }[]).map((group) => group.name).sort(),
    folderItems: (
      raw.groups as {
        id: string;
        name: string;
        parentId?: string | null;
        keepInside?: boolean;
      }[]
    )
      .map((group) => ({
        id: group.id,
        name: group.name,
        parentId: group.parentId ?? null,
        keepInside: Boolean(group.keepInside),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    deleted: raw.deleted
      .map((item) => ({ kind: item.kind, id: item.id, name: item.name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    linkedFolders: raw.linked
      .map((folder) => ({ id: folder.id, path: folder.path, status: folder.status }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    settings: settingsOf(raw.settings),
    meetings: raw.meetings
      .map((meeting) => {
        const transcript = meeting.transcript?.documentId
          ? docsById.get(meeting.transcript.documentId)
          : undefined;
        const labels = transcript?.speakers?.labels ?? {};
        const speakers = Object.fromEntries(
          Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)),
        );
        return {
          id: meeting.id,
          mindId: meeting.mindId,
          transcriptDocumentId: meeting.transcript?.documentId ?? null,
          transcriptLines: meeting.transcript?.lines ?? 0,
          transcriptState: meeting.transcript?.state ?? null,
          transcriptText: raw.meetingTexts[meeting.id] ?? null,
          audioKept: meeting.audio.kept,
          recordedMs: meeting.recordedMs,
          speakers,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id)),
    conversations: raw.conversations.sort((a, b) =>
      `${a.mindId}:${a.conversationId}`.localeCompare(`${b.mindId}:${b.conversationId}`),
    ),
    skills: [],
    canvases: raw.canvases.sort(),
    annotations: raw.annotations.sort((a, b) =>
      `${a.documentId}:${a.colour}:${a.quote}:${a.note ?? ""}`.localeCompare(
        `${b.documentId}:${b.colour}:${b.quote}:${b.note ?? ""}`,
      ),
    ),
    fileChecks: raw.fileChecks
      .map((check) => ({
        documentId: check.documentId,
        contentHash: check.contentHash,
        targetId: check.targetId,
        read: readNote(new Uint8Array(check.state)),
      }))
      .sort((a, b) => a.documentId.localeCompare(b.documentId)),
  };
}

/**
 * Attaches each Checkpoint's decoded content from `mind_checkpoints` once the app is closed, so
 * History comparison verifies every saved version's content as well as its reason.
 */
export async function attachCheckpoints(manifest: Manifest, dataDir: string): Promise<void> {
  const [byId, skills] = await Promise.all([
    readCheckpointsFromDb(dataDir),
    readSkillNamesFromDb(dataDir),
  ]);
  for (const note of manifest.notes) {
    for (const checkpoint of note.checkpoints) {
      checkpoint.read = byId.get(checkpoint.id)?.read ?? null;
    }
  }
  manifest.skills = skills;
}

/**
 * Adds the History versions the earlier release saved as it quit, after `takeManifest`: since
 * alpha.10 it keeps one of each Note changed since its last. Any other is this version's doing.
 */
export async function addCheckpointsOfQuit(manifest: Manifest, dataDir: string): Promise<void> {
  const saved = await readCheckpointsFromDb(dataDir);
  for (const note of manifest.notes) {
    const listed = new Set(note.checkpoints.map(({ id }) => id));
    for (const [id, { mindId, reason, read }] of saved)
      if (mindId === note.id && !listed.has(id))
        note.checkpoints.push({ id, reason, current: true, read });
  }
}

/**
 * Drops untouched empty Notes that the earlier release itself discarded during `app.close()`
 * (`leftEmptyNotes.quitting()`, #1337), after `takeManifest` ran. Any Note with a title, words,
 * marks, pictures, citations, comments, blocks or checkpoints stays so a real loss still fails.
 */
export async function dropEmptyNotesDiscardedOnQuit(
  manifest: Manifest,
  dataDir: string,
): Promise<void> {
  const liveIds = await readLiveMindIdsFromDb(dataDir);
  manifest.notes = manifest.notes.filter((note) => {
    if (liveIds.has(note.id)) return true;
    const isUntouchedEmpty =
      note.title === "" &&
      note.read.text === "" &&
      note.read.pictures.length === 0 &&
      note.read.citations.length === 0 &&
      note.read.marks.length === 0 &&
      note.read.comments.length === 0 &&
      Object.keys(note.read.others).length === 0 &&
      note.checkpoints.length === 0;
    return !isUntouchedEmpty;
  });
}

/** Counts of every kind of item in `manifest`, for before-and-after reporting. */
export function countsOf(manifest: Manifest) {
  const documentsByKind: Record<string, number> = {};
  for (const document of manifest.documents)
    documentsByKind[document.kind] = (documentsByKind[document.kind] ?? 0) + 1;
  const checkMarksByState: Record<string, number> = {};
  let checkMarks = 0;
  let citations = 0;
  let comments = 0;
  let history = 0;
  let pictures = 0;
  const waitingProposalIds = new Set<string>();
  let notesWithWaitingChanges = 0;
  for (const note of manifest.notes) {
    citations += note.read.citations.length;
    comments += note.read.comments.length;
    history += note.checkpoints.length;
    pictures += note.read.pictures.length;
    let hasWaiting = false;
    for (const mark of note.read.marks) {
      if (mark.name === "claimCheck") {
        checkMarks += 1;
        const state = mark.state ?? "unknown";
        checkMarksByState[state] = (checkMarksByState[state] ?? 0) + 1;
      } else if (
        mark.name === "proposalInsert" ||
        mark.name === "proposalDelete" ||
        mark.name === "proposalBlock"
      ) {
        if (mark.id) waitingProposalIds.add(mark.id);
        hasWaiting = true;
      }
    }
    if (hasWaiting) notesWithWaitingChanges += 1;
  }
  const deletedByKind: Record<string, number> = {};
  for (const item of manifest.deleted)
    deletedByKind[item.kind] = (deletedByKind[item.kind] ?? 0) + 1;
  return {
    documentsTotal: manifest.documents.length,
    documentsByKind,
    notes: manifest.notes.length,
    citations,
    checkMarks,
    checkMarksByState,
    comments,
    history,
    conversations: manifest.conversations.length,
    conversationTurns: manifest.conversations.reduce((sum, c) => sum + c.turns.length, 0),
    conversationClients: [
      ...new Set(
        manifest.conversations.flatMap((c) => c.turns.map((t) => t.client)).filter(Boolean),
      ),
    ].sort(),
    waitingChanges: waitingProposalIds.size,
    notesWithWaitingChanges,
    meetings: manifest.meetings.length,
    meetingsWithAudio: manifest.meetings.filter((m) => m.audioKept).length,
    meetingsWithNamedSpeakers: manifest.meetings.filter((m) => Object.keys(m.speakers).length > 0)
      .length,
    meetingSpeakerNames: manifest.meetings.flatMap((m) => Object.values(m.speakers)).sort(),
    tags: manifest.tags.length,
    documentTagLinks: manifest.documents.reduce((sum, d) => sum + d.tags.length, 0),
    folders: manifest.folders.length,
    linkedFolders: manifest.linkedFolders.length,
    documentsInFolders: manifest.documents.filter((d) => d.folderId !== null).length,
    notesInFolders: manifest.notes.filter((n) => n.folderId !== null).length,
    highlights: manifest.annotations.length,
    deleted: manifest.deleted.length,
    deletedByKind,
    settings: Object.keys(manifest.settings).length,
    pictures,
    skills: manifest.skills.length,
    canvases: manifest.canvases.length,
    fileChecks: manifest.fileChecks.length,
    fileCheckMarks: manifest.fileChecks.reduce(
      (sum, check) => sum + check.read.marks.filter((m) => m.name === "claimCheck").length,
      0,
    ),
  };
}
