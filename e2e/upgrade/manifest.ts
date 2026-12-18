import type { Page } from "@playwright/test";
import type { SettingsPatch } from "../../src/core/api";
import { viaCore } from "./layout";
import { type NoteRead, readNote } from "./notes";

/** What a profile holds that a person would miss if it changed, read the same way in any version. */
export interface Manifest {
  documents: {
    id: string;
    name: string;
    kind: string;
    contentHash: string;
    status: string;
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
    checkpoints: string[];
  }[];
  tags: string[];
  folders: string[];
  deleted: { kind: string; id: string; name: string }[];
  linkedFolders: { id: string; path: string; status: string }[];
  settings: Record<string, unknown>;
  meetings: {
    id: string;
    mindId: string;
    transcriptLines: number;
    transcriptState: string | null;
    audioKept: boolean;
    recordedMs: number;
  }[];
  conversations: {
    mindId: string;
    conversationId: string;
    turns: { request: string; reply: string; outcome: string; client: string | null }[];
  }[];
  skills: string[];
  canvases: string[];
  annotations: number;
}

/** The settings a person changes, by where they are kept: what the newer version must still show. */
export const SETTINGS_CHANGED: Required<SettingsPatch> = {
  user: {
    authorName: "Avery Lin",
    suggestWhileWriting: false,
    webSearch: false,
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
          core.listNoteConversations(),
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
          checkpoints: checkpoints.checkpoints.map((checkpoint) => checkpoint.reason).sort(),
        });
      }
      const turns = [];
      for (const conversation of conversations) {
        const held = await core.noteTurnsForMind(conversation.mindId);
        turns.push({
          ...conversation,
          turns: held.map((turn) => ({
            request: turn.request,
            reply: turn.reply,
            outcome: turn.outcome,
            client: turn.client ?? null,
          })),
        });
      }
      const skills = (await core.listSkills()).map((skill) => skill.name);
      const canvases = (await core.listCanvases()).map((canvas) => canvas.title);
      let annotations = 0;
      for (const document of documents)
        annotations += (await core.listAnnotations(document.id)).length;
      return {
        documents,
        notes,
        tags,
        deleted,
        linked,
        settings,
        groups: library.groups,
        meetings,
        conversations: turns,
        skills,
        canvases,
        annotations,
      };
    },
    null,
  );
  return {
    documents: raw.documents
      .map((document) => ({
        id: document.id,
        name: document.name,
        kind: document.kind,
        contentHash: document.contentHash,
        status: document.status,
        fileStatus: document.fileStatus,
        linked: document.linkedFolderId !== null,
        folderId: document.folderId,
        tags: document.tags.map((tag) => JSON.stringify(tag)).sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    notes: raw.notes
      .map((note) => ({
        id: note.id,
        title: note.title,
        folderId: note.folderId,
        read: readNote(new Uint8Array(note.state)),
        checkpoints: note.checkpoints,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    tags: raw.tags.map((tag) => tag.name).sort(),
    folders: (raw.groups as { name: string }[]).map((group) => group.name).sort(),
    deleted: raw.deleted
      .map((item) => ({ kind: item.kind, id: item.id, name: item.name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    linkedFolders: raw.linked
      .map((folder) => ({ id: folder.id, path: folder.path, status: folder.status }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    settings: settingsOf(raw.settings),
    meetings: raw.meetings
      .map((meeting) => ({
        id: meeting.id,
        mindId: meeting.mindId,
        transcriptLines: meeting.transcript?.lines ?? 0,
        transcriptState: meeting.transcript?.state ?? null,
        audioKept: meeting.audio.kept,
        recordedMs: meeting.recordedMs,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    conversations: raw.conversations.sort((a, b) => a.mindId.localeCompare(b.mindId)),
    skills: raw.skills.sort(),
    canvases: raw.canvases.sort(),
    annotations: raw.annotations,
  };
}
