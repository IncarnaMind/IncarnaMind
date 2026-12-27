import { expect, type Page } from "@playwright/test";
import { WORD_LOOK_VERSION } from "../../src/core/documents/formats/docxLook";
import { viaCore } from "./layout";
import { type Manifest, takeManifest } from "./manifest";

/**
 * Every change an upgrade is allowed to make on purpose, with its reason. Any other difference
 * between before and after an upgrade is reported as a fault.
 */
export const UPGRADE_EXCEPTIONS = {
  "killed-reading-settled":
    "After SIGKILL while a Document was still queued or extracting, the newer build finishes reading it on startup (ready/no-text, or failed app-stopped on a second crash); a queued transcript Document whose .vtt grew before the kill also updates its contentHash.",
  "killed-working-turn-settled":
    "After SIGKILL while an AI conversation turn was still working, the newer build settles that interrupted turn on startup because the child process died with the kill.",
  "killed-recording-recovered":
    "After SIGKILL while a meeting was actively recording, the newer build recovers the interrupted recording on startup without losing lines already written.",
  "killed-empty-behind-reloaded":
    "After SIGKILL of an unfinished meeting whose live transcript was behind with 0 cues and no saved file, startup reloads its state from disk as waiting (the in-memory behind state is not persisted in either version).",
} as const;

export type UpgradeExceptionId = keyof typeof UPGRADE_EXCEPTIONS;

export interface AppliedException {
  id: UpgradeExceptionId;
  item: string;
  detail: string;
  reason: string;
}

export interface CompareOptions {
  allowedExtraDocumentIds?: ReadonlySet<string>;
  /** Whether the earlier version ended by SIGKILL rather than a clean quit. */
  killed?: boolean;
  /** Documents still queued or extracting when the earlier version was killed. */
  readingDocumentIds?: ReadonlySet<string>;
  /** Conversations whose last turn was still working when the earlier version was killed. */
  workingConversationIds?: ReadonlySet<string>;
  /** Meetings actively recording when the earlier version was killed. */
  recordingMeetingIds?: ReadonlySet<string>;
}

export interface CompareResult {
  differences: string[];
  appliedExceptions: AppliedException[];
}

export function noteReadDifferences(
  label: string,
  before: Manifest["notes"][number]["read"],
  after: Manifest["notes"][number]["read"],
  out: string[],
): void {
  if (after.text !== before.text) out.push(`${label}: text changed`);
  for (const key of ["pictures", "citations", "marks", "comments", "others"] as const) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) {
      out.push(
        `${label}: ${key} changed (${JSON.stringify(before[key]).length} → ${JSON.stringify(after[key]).length} chars)`,
      );
    }
  }
}

/** Compares a profile before and after an upgrade, applying only the named intentional exceptions. */
export function compareUpgradeManifests(
  before: Manifest,
  after: Manifest,
  options: CompareOptions = {},
): CompareResult {
  const out: string[] = [];
  const applied: AppliedException[] = [];
  const noteException = (id: UpgradeExceptionId, item: string, detail: string) =>
    applied.push({ id, item, detail, reason: UPGRADE_EXCEPTIONS[id] });
  const byId = <T extends { id: string }>(items: T[]) =>
    new Map(items.map((item) => [item.id, item]));

  const killedRecordingTranscriptDocIds = new Set<string>();
  if (options.killed === true) {
    for (const meeting of before.meetings) {
      if (
        meeting.transcriptDocumentId &&
        (options.recordingMeetingIds?.has(meeting.id) === true ||
          meeting.transcriptState === "live" ||
          meeting.transcriptState === "preparing")
      ) {
        killedRecordingTranscriptDocIds.add(meeting.transcriptDocumentId);
      }
    }
  }

  const beforeDocumentIds = new Set(before.documents.map((document) => document.id));
  const afterDocuments = byId(after.documents);
  for (const document of before.documents) {
    const now = afterDocuments.get(document.id);
    if (!now) {
      out.push(`Document gone: ${document.name}`);
      continue;
    }
    const wasReadingAtKill =
      options.killed === true &&
      (options.readingDocumentIds?.has(document.id) ||
        document.status === "queued" ||
        document.status === "extracting");
    for (const key of ["name", "kind", "fileStatus", "linked", "folderId"] as const) {
      if (now[key] !== document[key])
        out.push(`Document ${document.name}: ${key} ${document[key]} → ${now[key]}`);
    }
    if (now.contentHash !== document.contentHash) {
      if (
        options.killed === true &&
        document.kind === "transcript" &&
        (wasReadingAtKill || killedRecordingTranscriptDocIds.has(document.id))
      ) {
        noteException(
          wasReadingAtKill ? "killed-reading-settled" : "killed-recording-recovered",
          `Document ${document.name}`,
          `transcript contentHash updated after kill (${document.contentHash.slice(0, 10)} → ${now.contentHash.slice(0, 10)})`,
        );
      } else {
        out.push(
          `Document ${document.name}: contentHash ${document.contentHash} → ${now.contentHash}`,
        );
      }
    }
    if (JSON.stringify(now.tags) !== JSON.stringify(document.tags))
      out.push(`Document ${document.name}: tags changed`);
    const settledAfterKill =
      wasReadingAtKill &&
      (now.status === "ready" ||
        now.status === "no-text" ||
        (now.status === "failed" && now.failureReason === "app-stopped"));
    if (now.status !== document.status || now.failureReason !== document.failureReason) {
      if (settledAfterKill) {
        noteException(
          "killed-reading-settled",
          `Document ${document.name}`,
          `status ${document.status} → ${now.status}${now.failureReason ? ` (${now.failureReason})` : ""}`,
        );
      } else {
        if (now.status !== document.status)
          out.push(`Document ${document.name}: status ${document.status} → ${now.status}`);
        if (now.failureReason !== document.failureReason)
          out.push(
            `Document ${document.name}: failureReason ${document.failureReason} → ${now.failureReason}`,
          );
      }
    }
  }
  for (const document of after.documents) {
    if (beforeDocumentIds.has(document.id)) continue;
    if (options.allowedExtraDocumentIds?.has(document.id)) continue;
    out.push(`Extra Document: ${document.name} (${document.id})`);
  }

  const beforeNoteIds = new Set(before.notes.map((note) => note.id));
  const afterNotes = byId(after.notes);
  for (const note of before.notes) {
    const now = afterNotes.get(note.id);
    if (!now) {
      out.push(`Note gone: ${note.title}`);
      continue;
    }
    if (now.title !== note.title) out.push(`Note ${note.title}: title → ${now.title}`);
    if (now.folderId !== note.folderId)
      out.push(`Note ${note.title}: folderId ${note.folderId} → ${now.folderId}`);
    noteReadDifferences(`Note ${note.title}`, note.read, now.read, out);

    const afterCheckpoints = byId(now.checkpoints);
    const beforeCheckpointIds = new Set(note.checkpoints.map((cp) => cp.id));
    for (const cp of note.checkpoints) {
      const cpNow = afterCheckpoints.get(cp.id);
      if (!cpNow) {
        out.push(`Note ${note.title}: History checkpoint gone (${cp.id}, ${cp.reason})`);
        continue;
      }
      if (cpNow.reason !== cp.reason) {
        out.push(`Note ${note.title}: History ${cp.id} reason ${cp.reason} → ${cpNow.reason}`);
      }
      if (cpNow.current !== cp.current) {
        out.push(`Note ${note.title}: History ${cp.id} current ${cp.current} → ${cpNow.current}`);
      }
      if (!cp.read || !cpNow.read) {
        out.push(`Note ${note.title}: History ${cp.id} content missing from database`);
      } else {
        noteReadDifferences(`Note ${note.title} History ${cp.id}`, cp.read, cpNow.read, out);
      }
    }
    for (const cp of now.checkpoints) {
      if (!beforeCheckpointIds.has(cp.id)) {
        out.push(`Note ${note.title}: extra History checkpoint (${cp.id}, ${cp.reason})`);
      }
    }
  }
  for (const note of after.notes) {
    if (!beforeNoteIds.has(note.id)) out.push(`Extra Note: ${note.title} (${note.id})`);
  }

  const beforeFileChecks = new Map(before.fileChecks.map((check) => [check.documentId, check]));
  const afterFileChecks = new Map(after.fileChecks.map((check) => [check.documentId, check]));
  for (const check of before.fileChecks) {
    const now = afterFileChecks.get(check.documentId);
    if (!now) {
      out.push(`File check gone: ${check.documentId} (${check.targetId})`);
      continue;
    }
    if (now.contentHash !== check.contentHash) {
      out.push(
        `File check ${check.documentId}: contentHash ${check.contentHash} → ${now.contentHash}`,
      );
    }
    if (now.targetId !== check.targetId) {
      out.push(`File check ${check.documentId}: targetId ${check.targetId} → ${now.targetId}`);
    }
    noteReadDifferences(`File check ${check.documentId}`, check.read, now.read, out);
  }
  for (const check of after.fileChecks) {
    if (!beforeFileChecks.has(check.documentId)) {
      out.push(`Extra file check: ${check.documentId} (${check.targetId})`);
    }
  }

  const afterMeetings = byId(after.meetings);
  const beforeMeetingIds = new Set(before.meetings.map((m) => m.id));
  for (const meeting of before.meetings) {
    const now = afterMeetings.get(meeting.id);
    if (!now) {
      out.push(`Meeting gone: ${meeting.id}`);
      continue;
    }
    if (JSON.stringify(now) === JSON.stringify(meeting)) continue;
    const recoveredAfterKill =
      options.killed === true &&
      (options.recordingMeetingIds?.has(meeting.id) === true ||
        meeting.transcriptState === "live" ||
        meeting.transcriptState === "preparing") &&
      now.mindId === meeting.mindId &&
      now.audioKept === meeting.audioKept &&
      now.transcriptLines >= meeting.transcriptLines &&
      now.recordedMs >= meeting.recordedMs &&
      JSON.stringify(now.speakers) === JSON.stringify(meeting.speakers) &&
      (meeting.transcriptText === null ||
        Boolean(now.transcriptText?.includes(meeting.transcriptText)));
    const emptyBehindReloaded =
      options.killed === true &&
      meeting.transcriptState === "behind" &&
      meeting.transcriptLines === 0 &&
      meeting.transcriptText === null &&
      now.transcriptState === "waiting" &&
      now.transcriptLines === 0 &&
      now.transcriptText === null &&
      now.mindId === meeting.mindId &&
      now.audioKept === meeting.audioKept &&
      now.recordedMs === meeting.recordedMs &&
      JSON.stringify(now.speakers) === JSON.stringify(meeting.speakers);
    if (recoveredAfterKill) {
      noteException(
        "killed-recording-recovered",
        `Meeting ${meeting.id}`,
        `state ${meeting.transcriptState} → ${now.transcriptState}, lines ${meeting.transcriptLines} → ${now.transcriptLines}`,
      );
    } else if (emptyBehindReloaded) {
      noteException(
        "killed-empty-behind-reloaded",
        `Meeting ${meeting.id}`,
        `state behind → waiting (0 lines, unfinished at kill)`,
      );
    } else {
      out.push(`Meeting ${meeting.id}: ${JSON.stringify(meeting)} → ${JSON.stringify(now)}`);
    }
  }
  for (const meeting of after.meetings) {
    if (!beforeMeetingIds.has(meeting.id)) out.push(`Extra Meeting: ${meeting.id}`);
  }

  const afterConversations = new Map(after.conversations.map((c) => [c.conversationId, c]));
  const beforeConversationIds = new Set(before.conversations.map((c) => c.conversationId));
  for (const conversation of before.conversations) {
    const now = afterConversations.get(conversation.conversationId);
    if (!now) {
      out.push(`Conversation gone: ${conversation.conversationId} (Note ${conversation.mindId})`);
      continue;
    }
    if (JSON.stringify(now) === JSON.stringify(conversation)) continue;
    const sameMeta =
      now.mindId === conversation.mindId &&
      now.pairingId === conversation.pairingId &&
      now.client === conversation.client &&
      now.turns.length === conversation.turns.length;
    const onlyWorkingTurnSettled =
      options.killed === true &&
      sameMeta &&
      conversation.turns.every((turn, index) => {
        const afterTurn = now.turns[index];
        if (!afterTurn) return false;
        if (JSON.stringify(afterTurn) === JSON.stringify(turn)) return true;
        return (
          (turn.outcome === "working" ||
            options.workingConversationIds?.has(conversation.conversationId) === true) &&
          afterTurn.request === turn.request &&
          afterTurn.client === turn.client &&
          afterTurn.outcome !== "working"
        );
      });
    if (onlyWorkingTurnSettled) {
      noteException(
        "killed-working-turn-settled",
        `Conversation ${conversation.conversationId}`,
        `working turn settled after kill`,
      );
    } else {
      out.push(
        `Conversation ${conversation.conversationId}: ${JSON.stringify(conversation)} → ${JSON.stringify(now)}`,
      );
    }
  }
  for (const conversation of after.conversations) {
    if (!beforeConversationIds.has(conversation.conversationId)) {
      out.push(`Extra Conversation: ${conversation.conversationId}`);
    }
  }

  for (const key of [
    "tags",
    "folders",
    "folderItems",
    "deleted",
    "linkedFolders",
    "settings",
    "skills",
    "canvases",
    "annotations",
  ] as const) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key]))
      out.push(`${key}: ${JSON.stringify(before[key])} → ${JSON.stringify(after[key])}`);
  }
  return { differences: out, appliedExceptions: applied };
}

/** What differs between the earlier version's record and what this version shows, in words. */
export function differences(
  before: Manifest,
  after: Manifest,
  options: { allowedExtraDocumentIds?: ReadonlySet<string> } = {},
): string[] {
  return compareUpgradeManifests(before, after, options).differences;
}

/** Every Citation's quote, on the pages it names in the Document version it names. */
export async function citationsMissing(window: Page, manifest: Manifest): Promise<string[]> {
  const citations = manifest.notes.flatMap((note) => note.read.citations);
  return viaCore(
    window,
    async (core, given) => {
      const texts = new Map<string, Awaited<ReturnType<typeof core.readDocumentText>> | null>();
      const flat = (text: string) => text.replace(/\s+/g, " ").trim();
      const missing: string[] = [];
      for (const citation of given) {
        const id = String(citation.documentId);
        if (!texts.has(id)) texts.set(id, await core.readDocumentText(id).catch(() => null));
        const text = texts.get(id);
        if (!text) {
          missing.push(`${id}: Document can't be read`);
          continue;
        }
        if (text.contentHash !== citation.contentHash) missing.push(`${id}: another version`);
        const from = (citation.pageFrom as number | null) ?? -Infinity;
        const to = (citation.pageTo as number | null) ?? Infinity;
        const pages = text.pages.filter((page) => page.page >= from && page.page <= to);
        if (!flat(pages.map((page) => page.text).join(" ")).includes(flat(String(citation.quote))))
          missing.push(`${id}: quote not on page ${from}–${to}: ${String(citation.quote)}`);
      }
      return missing;
    },
    citations,
  );
}

/** What the profile holds once the Notes made from Word files have this version's look. */
export async function redrawnManifest(window: Page): Promise<Manifest> {
  await expect
    .poll(
      async () =>
        (await takeManifest(window)).notes
          .map((note) => note.read.wordLook)
          .filter((version) => version !== null && version !== WORD_LOOK_VERSION),
      { timeout: 5 * 60_000, intervals: [1_000] },
    )
    .toEqual([]);
  return takeManifest(window);
}
