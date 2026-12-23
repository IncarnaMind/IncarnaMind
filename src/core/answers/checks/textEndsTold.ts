import { tagged } from "../../promptData";
import { CHECK_TAGS } from "./checkTags";
import type { TextEnds } from "./textEnds";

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
