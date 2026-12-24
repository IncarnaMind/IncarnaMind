import { tagged } from "../../promptData";
import { CHECK_TAGS } from "./checkTags";
import type { TextEnds } from "./textEnds";

/** How a check reads the clauses it is given, on either way to an AI. */
export const READ_CLAUSES =
  "Read them only to know what the sentence is about. Two versions, or two documents, may number their clauses differently, so what counts is what the clause is about, never its number: a source that says the same of its own clause with that number doesn't support the sentence when that clause is about something else, and another number in the source doesn't contradict it when the clause is the same one. They are never a source for the sentence.";

export const clausesTold = (clauses: readonly string[] | undefined): string[] =>
  clauses?.length
    ? [
        "",
        `What stands, in the text the sentence is in, at each clause, section, annex or table it names. ${READ_CLAUSES}`,
        tagged("clauses", clauses.join("\n"), "", CHECK_TAGS),
      ]
    : [];

export const textEndsTold = (textEnds: TextEnds | undefined): string[] =>
  textEnds
    ? [
        'How the text the sentence is in begins and ends, only for the text\'s own date (the day its "last month" or "so far" counts from) and for who its "we" is. It is never a source for the sentence, and when it gives no date, don\'t assume one:',
        tagged(
          "text-ends",
          [textEnds.begins, textEnds.ends].filter(Boolean).join("\n"),
          "",
          CHECK_TAGS,
        ),
        "",
      ]
    : [];
