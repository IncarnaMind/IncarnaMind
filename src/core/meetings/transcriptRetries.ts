/**
 * A stopped Meeting's Transcript that couldn't be finished is tried again by the app itself (#687):
 * a bounded number of times, spaced out, while the app is open, and once more before the
 * Meeting's audio is due to be deleted. The deletion is never held back for it: once the audio is
 * gone, what was left is saved as gaps, which needs no engine.
 */

import type { Database } from "../storage";
import type { Transcripts } from "./transcript";

const MINUTE = 60_000;
/** The waits before each try after a Transcript is first seen unfinished. */
export const TRANSCRIPT_RETRY_WAITS_MS = [MINUTE, 10 * MINUTE, 60 * MINUTE] as const;
/** How long before its audio is due a Transcript still unfinished gets its last try. */
export const TRANSCRIPT_LAST_TRY_MS = 60 * MINUTE;

interface Retrying {
  tries: number;
  nextAtMs: number;
  lastTried: boolean;
}

export function createTranscriptRetries(
  transcripts: Pick<Transcripts, "unfinished" | "isFinishing" | "retry"> | undefined,
  db: Database,
) {
  /** When the Meeting's audio is due to be deleted; null when it is kept or gone. */
  const audioDue = (meetingId: string) =>
    db.get<{ audio_expires_at: string | null }>(
      "SELECT audio_expires_at FROM meetings WHERE id = ?",
      [meetingId],
    )?.audio_expires_at;
  const retrying = new Map<string, Retrying>();
  /** Meetings whose audio went while their Transcript was being finished: tried at the next tick. */
  const audioGone = new Set<string>();

  return {
    /** The stopped or paused Meetings whose audio is due to be deleted by `at`. */
    audioDueBy: (at: string) =>
      db
        .all<{ id: string }>(
          `SELECT id FROM meetings
           WHERE audio_expires_at IS NOT NULL AND audio_expires_at <= ?
             AND status IN ('paused', 'stopped')`,
          [at],
        )
        .map((each) => each.id),

    /** The Meeting records again: a Stop that leaves it unfinished counts its tries afresh. */
    recorded(meetingId: string): void {
      retrying.delete(meetingId);
      audioGone.delete(meetingId);
    },

    /**
     * Records that the Meeting's audio was deleted `at`. A Transcript left unfinished is saved now,
     * with its gaps; one being finished, at the next tick if that finish fails.
     */
    audioGone(meetingId: string, at: string): void {
      db.run(
        "UPDATE meetings SET audio_deleted_at = ?, audio_expires_at = NULL, updated_at = ? WHERE id = ?",
        [at, at, meetingId],
      );
      if (!transcripts) return;
      if (transcripts.unfinished().includes(meetingId)) transcripts.retry(meetingId);
      else if (transcripts.isFinishing(meetingId)) audioGone.add(meetingId);
    },

    /**
     * Runs each minute: tries again the Transcripts whose time came. While a Meeting `recording`,
     * a spaced try waits, unused, so an old stretch never slows the live text of the call under
     * way; the last try before the audio is due still runs, as its words would be lost.
     */
    tick(nowMs: number, recording: boolean): void {
      if (!transcripts) return;
      const unfinished = new Set(transcripts.unfinished());
      for (const id of retrying.keys()) {
        // A try under way keeps its count: one that fails again goes on from it.
        if (!unfinished.has(id) && !transcripts.isFinishing(id)) retrying.delete(id);
      }
      for (const id of unfinished) {
        if (audioGone.delete(id)) {
          transcripts.retry(id);
          continue;
        }
        const each = retrying.get(id);
        if (!each) {
          const nextAtMs = nowMs + TRANSCRIPT_RETRY_WAITS_MS[0];
          retrying.set(id, { tries: 0, nextAtMs, lastTried: false });
          continue;
        }
        const due = audioDue(id);
        const last = !each.lastTried && !!due && Date.parse(due) - nowMs <= TRANSCRIPT_LAST_TRY_MS;
        const spaced =
          !recording && each.tries < TRANSCRIPT_RETRY_WAITS_MS.length && nowMs >= each.nextAtMs;
        if (!last && !spaced) continue;
        if (last) each.lastTried = true;
        else {
          each.tries++;
          each.nextAtMs = nowMs + (TRANSCRIPT_RETRY_WAITS_MS[each.tries] ?? 0);
        }
        transcripts.retry(id);
      }
    },
  };
}
