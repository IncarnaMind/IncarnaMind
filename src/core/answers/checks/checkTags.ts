import type { PromptTag } from "../../promptData";

/** The checks' tags: none of them may be opened or closed by what they hold (#2423). */
export const CHECK_TAGS: readonly PromptTag[] = [
  "sentence",
  "paragraph",
  "slide",
  "sheet",
  "text-ends",
  "clauses",
  "passage",
  "quote",
  "figures",
  "whole-sentence",
];
