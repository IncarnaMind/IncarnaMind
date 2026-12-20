/**
 * Kind Tags (#2339): what a Document is, from a fixed list. A kind Tag is kept as its kind, not a
 * name, and shows in the interface's language, so switching the language renames it. A kind the
 * User renamed keeps their name in every language.
 */
import { type MessageKey, translate } from "../../shared/i18n";
import type { Language } from "../language";

const TAG_KINDS = [
  "contract",
  "invoice",
  "statement",
  "report",
  "paper",
  "book",
  "pitch-deck",
  "slides",
  "meeting-notes",
  "letter",
] as const;

export type TagKind = (typeof TAG_KINDS)[number];

export const isTagKind = (value: unknown): value is TagKind =>
  typeof value === "string" && (TAG_KINDS as readonly string[]).includes(value);

const NAME_KEYS: Readonly<Record<TagKind, MessageKey>> = {
  contract: "tags.kind.contract",
  invoice: "tags.kind.invoice",
  statement: "tags.kind.statement",
  report: "tags.kind.report",
  paper: "tags.kind.paper",
  book: "tags.kind.book",
  slides: "tags.kind.slides",
  "pitch-deck": "tags.kind.pitchDeck",
  "meeting-notes": "tags.kind.meetingNotes",
  letter: "tags.kind.letter",
};

/** A kind's name in an interface language: "Meeting notes", "会议记录". */
export const kindName = (kind: TagKind, language: Language) => translate(language, NAME_KEYS[kind]);
