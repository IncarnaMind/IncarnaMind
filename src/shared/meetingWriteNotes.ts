import { translate } from "./i18n";

/** The words Write notes asks with, in either language, for both Meetings and Voice memos. */
export const MEETING_WRITE_NOTES_REQUESTS: ReadonlySet<string> = new Set(
  (["en", "zh-CN"] as const).flatMap((language) => [
    translate(language, "meetings.foot.writeNotesRequest"),
    translate(language, "meetings.memo.writeNotesRequest"),
  ]),
);

export const isMeetingWriteNotesRequest = (words: string): boolean =>
  MEETING_WRITE_NOTES_REQUESTS.has(words.trim());
