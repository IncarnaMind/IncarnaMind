import type { MindComment } from "../core/api";
import { LANGUAGES, type Language } from "../core/language";
import { SENTENCE_RESULT_LABELS } from "./claimChecks";
import { EARLIER_COMMENT_WORDS } from "./earlierCommentWords";
import { HEAD_WORDS } from "./headWords";
import { type MessageKey, translate } from "./i18n";
import { messages as commentWords } from "./i18n/en/export/comment";

/** The author of IncarnaMind's own changes and comments in a Word file. */
export const INCARNAMIND = "IncarnaMind";

/** Parts of a check's comment, and the note on AI text, which is no result of a check. */
const NOT_A_RESULT: ReadonlySet<string> = new Set<keyof typeof commentWords>([
  "export.comment.aiText",
  "export.comment.sentence.documentsCover",
  "export.comment.sentence.inNote",
  "export.comment.sentence.inEndnote",
  "export.comment.sentence.placed",
  "export.comment.sentence.quoted",
  "export.comment.sentence.verdict",
  "export.comment.recordCite.candidates",
  "export.comment.recordCite.nearby",
  "export.comment.recordCite.passage",
  "export.comment.recordCite.result",
]);

const RESULTS: readonly MessageKey[] = [
  ...(Object.keys(commentWords) as (keyof typeof commentWords)[]).filter(
    (key) => !NOT_A_RESULT.has(key),
  ),
  "figures.foot.comment",
  "unreadPlaces.word",
  "unreadPlaces.word.pictures",
  "unreadPlaces.word.pictures.one",
  "unreadPlaces.word.sentences",
  "unreadPlaces.word.sentences.one",
];

const RECORD_CITE_RESULTS: readonly MessageKey[] = [
  SENTENCE_RESULT_LABELS.supported,
  SENTENCE_RESULT_LABELS.notFound,
  SENTENCE_RESULT_LABELS.unsupported,
  SENTENCE_RESULT_LABELS.notChecked,
  "checkRecord.recordCites.result.partly",
  "checkRecord.recordCites.result.choose",
];

/** What may follow a result's fixed words: nothing, its reason, or where it was found. */
const AFTER_RESULT = /^[.。]?(?:$|\n|: |：| ?[(（])/u;

/** Whether `text` is `template` filled in: its fixed words, in their order, from the first. */
function filledIn(text: string, template: string): boolean {
  const fixed = template.replace(/[.。]$/u, "").split(/\{\w+\}/u);
  const [first = "", ...rest] = fixed;
  if (!text.startsWith(first)) return false;
  let at = first.length;
  if (rest.length === 0) return AFTER_RESULT.test(text.slice(at));
  for (const words of rest) {
    const found = text.indexOf(words, at + 1);
    if (found === -1) return false;
    at = found + words.length;
  }
  return true;
}

const EARLIER_IN_NOTE: Readonly<Record<Language, readonly string[]>> = {
  en: ["In this note: “{sentence}”"],
  "zh-CN": ["本条注释：“{sentence}”"],
};

function saysResult(text: string, language: Language): boolean {
  const said = (key: MessageKey) => translate(language, key);
  const lines = text.split("\n");
  const firstLine = lines[0] ?? "";
  const inNoteTemplates = [
    said("export.comment.sentence.inNote"),
    said("export.comment.sentence.inEndnote"),
    ...EARLIER_IN_NOTE[language],
  ];
  const result = inNoteTemplates.some((template) => filledIn(firstLine, template))
    ? lines.slice(1).join("\n")
    : text;
  const worded = [
    ...[...RESULTS, ...Object.values(HEAD_WORDS)].map(said),
    ...EARLIER_COMMENT_WORDS[language],
  ];
  if (worded.some((template) => filledIn(result, template))) return true;
  const [cite = ""] = result.split("\n");
  return RECORD_CITE_RESULTS.some((key) => {
    const end = translate(language, "export.comment.recordCite.result", {
      raw: "",
      outcome: said(key),
    });
    return cite.length > end.length && cite.endsWith(end);
  });
}

/**
 * Whether a comment that came with a Word file is one IncarnaMind's export wrote about a check:
 * its author's name together with the exact form of its words, in either language, as Word and WPS
 * keep nothing else of it. One answered or resolved is part of a conversation, and isn't.
 */
export const isEarlierCheckComment = ({
  author,
  text,
  word,
  resolvedAt,
  replies,
}: MindComment): boolean =>
  word !== undefined &&
  author === INCARNAMIND &&
  resolvedAt === null &&
  replies.length === 0 &&
  LANGUAGES.some((language) => saysResult(text.trim(), language));
