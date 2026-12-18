/**
 * Kind Tags (#2339): what a Document is, from a fixed list. A kind Tag is kept as its kind, not a
 * name, and shows in the interface's language, so each kind is one Tag whatever the language of
 * the Documents it is on, and switching the language renames it. A kind the User renamed keeps
 * their name in every language.
 */
import { type MessageKey, translate } from "../../shared/i18n";
import type { TagColour } from "../../shared/tagColours";
import type { Language } from "../language";

export const TAG_KINDS = [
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

/** The colour a kind's Tag is made in, as the preset Tags had theirs. */
export const KIND_COLOURS: Readonly<Record<TagKind, TagColour>> = {
  contract: "red",
  invoice: "green",
  statement: "teal",
  report: "blue",
  paper: "purple",
  book: "orange",
  slides: "yellow",
  "pitch-deck": "teal",
  "meeting-notes": "gray",
  letter: "orange",
};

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

const DESCRIPTION_KEYS: Readonly<Record<TagKind, MessageKey>> = {
  contract: "tags.kind.contract.description",
  invoice: "tags.kind.invoice.description",
  statement: "tags.kind.statement.description",
  report: "tags.kind.report.description",
  paper: "tags.kind.paper.description",
  book: "tags.kind.book.description",
  slides: "tags.kind.slides.description",
  "pitch-deck": "tags.kind.pitchDeck.description",
  "meeting-notes": "tags.kind.meetingNotes.description",
  letter: "tags.kind.letter.description",
};

/** A kind's name in an interface language: "Meeting notes", "会议记录". */
export const kindName = (kind: TagKind, language: Language) => translate(language, NAME_KEYS[kind]);

export const kindDescription = (kind: TagKind, language: Language) =>
  translate(language, DESCRIPTION_KEYS[kind]);
