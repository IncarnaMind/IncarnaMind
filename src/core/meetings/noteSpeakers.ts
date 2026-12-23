import type * as Y from "yjs";
import { keepingAppliedChange } from "../../shared/appliedChangeRecord";
import type { Logger } from "../adapters";
import type { Document, Meeting } from "../api";
import type { MindContent } from "../mindContent";
import { aiWordsOf, findById, idsOf, notesFingerprint } from "./earlierNotes";
import type { StoredMeetingFill } from "./ownAiTemplate";
import { type LabelledSentence, nameSpeakersIn } from "./speakerLabels";

const recordOf = (blocks: Y.XmlFragment, ids: readonly string[]) =>
  new Map(
    ids.flatMap((id) => {
      const element = findById(blocks, id);
      return element
        ? [[id, { written: notesFingerprint(element), words: aiWordsOf(element) }] as const]
        : [];
    }),
  );

/**
 * Puts the names the Speakers have now where the notes written from their Transcript name them by
 * label (#5036), and the labels back where a name was taken back. The notes still count as the
 * AI's own after it: writing them again replaces them, and the card's Undo takes them out.
 * False when the notes couldn't be written to.
 */
export function nameSpeakersInNotes(
  deps: {
    content: Pick<MindContent, "edit">;
    meetings: {
      list(): Meeting[];
      storedFill(meetingId: string): StoredMeetingFill | null;
      setFill(meetingId: string, fill: StoredMeetingFill): Meeting;
    };
    log: Logger;
  },
  { id: transcriptId, speakers }: Pick<Document, "id" | "speakers">,
): boolean {
  const { content, meetings, log } = deps;
  const meeting = meetings.list().find((each) => each.transcript?.documentId === transcriptId);
  const entries = meeting && meetings.storedFill(meeting.id)?.ownAiTemplates;
  if (!meeting || !entries?.some((entry) => entry.labels)) return true;
  try {
    const ids = [...new Set(entries.flatMap(idsOf))];
    const labels = new Map<string, LabelledSentence[]>();
    const { before, after } = content.edit(meeting.mindId, (blocks) =>
      keepingAppliedChange(blocks, () => {
        const before = recordOf(blocks, ids);
        for (const entry of entries)
          for (const [id, sentences] of Object.entries(entry.labels ?? {})) {
            const block = findById(blocks, id);
            if (!block) continue;
            const next = nameSpeakersIn(block, sentences, speakers, transcriptId);
            if (next !== sentences) labels.set(`${entry.turnId} ${id}`, next);
          }
        return { before, after: labels.size > 0 ? recordOf(blocks, ids) : before };
      }),
    );
    const fill = labels.size > 0 ? meetings.storedFill(meeting.id) : null;
    if (!fill) return true;
    const follow = <T>(record: Record<string, T>, next: (id: string, was: T) => T) =>
      Object.fromEntries(Object.entries(record).map(([id, was]) => [id, next(id, was)]));
    const now = (key: "written" | "words", id: string, was: string) =>
      was === before.get(id)?.[key] ? (after.get(id)?.[key] ?? was) : was;
    meetings.setFill(meeting.id, {
      ...fill,
      ownAiTemplates: fill.ownAiTemplates?.map((entry) => ({
        ...entry,
        ...(entry.written && {
          written: follow(entry.written, (id, was) => now("written", id, was)),
        }),
        ...(entry.words && {
          words: follow(entry.words, (id, was) => ({ ...was, wrote: now("words", id, was.wrote) })),
        }),
        ...(entry.labels && {
          labels: follow(entry.labels, (id, was) => labels.get(`${entry.turnId} ${id}`) ?? was),
        }),
      })),
    });
    return true;
  } catch (error) {
    log.error("meeting.notes.speakerNamesFailed", {
      meetingId: meeting.id,
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}
