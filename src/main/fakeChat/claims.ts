import { REMOVAL_ASKED_INSTRUCTIONS } from "../../core/edits/removalAsked";
import { isClaim } from "../../shared/sentences";
import { type GenerateOptions, lastUserText, systemOf } from "./prompt";

/** Finding the claims of a verified document (#97) or of the User's own draft (#737), src/core/answers/checks/claims.ts. */
const FIND_CLAIMS =
  /^You sort the sentences of (?:a document someone else wrote|the User's own draft)/m;

/** Whether a request is one to find the claims among numbered sentences. */
/** The words by which the fake model takes a sentence for its writer's own view. */
export const SAYS_A_VIEW = /\b(?:we|I) (?:think|believe)\b|我们认为|我认为/i;

/** The words by which it takes a sentence to be about the note it is in, which no check reads. */
const ABOUT_THE_NOTE = /^This note\b|^这份笔记/;

/**
 * A heading, a lone number or a cell's address states nothing; a line as short with a word and a
 * figure ("Total £8.68m.") states one.
 */
const statesNothing = (text: string): boolean =>
  (!isClaim(text) || /^\p{L}+\s+and\s+\p{L}+$/iu.test(text.trim())) &&
  !(/\p{L}{2}/u.test(text) && /\p{N}/u.test(text));

export const findsClaims = (options: GenerateOptions): boolean =>
  FIND_CLAIMS.test(systemOf(options.prompt));

/** `undecidedLast` leaves the last listed sentence out of the reply, as a model that skips one does. */
export function fakeClaims(
  options: GenerateOptions,
  { undecidedLast = false }: { undecidedLast?: boolean } = {},
): string | null {
  if (!findsClaims(options)) return null;
  let input: unknown;
  try {
    input = JSON.parse(lastUserText(options.prompt));
  } catch {
    return null;
  }
  if (
    typeof input !== "object" ||
    input === null ||
    !("sentences" in input) ||
    !Array.isArray(input.sentences)
  )
    return null;
  const words: [number, "claim" | "note" | "no"][] = [];
  for (const sentence of input.sentences as unknown[]) {
    if (
      typeof sentence !== "object" ||
      sentence === null ||
      !("number" in sentence) ||
      !("text" in sentence) ||
      typeof sentence.number !== "number" ||
      typeof sentence.text !== "string"
    )
      return null;
    const { number, text } = sentence;
    words.push([
      number,
      /[?？]$|thank|谢/i.test(text) || statesNothing(text)
        ? "no"
        : ABOUT_THE_NOTE.test(text)
          ? "note"
          : "claim",
    ]);
  }
  return JSON.stringify(Object.fromEntries(undecidedLast ? words.slice(0, -1) : words));
}

/** Whether a request's words ask to take text out: the fake reads "delete", "remove", "drop", "cut", 删, 去掉, 拿掉 and 砍 as asking. */
export function fakeRemovalAsked(options: GenerateOptions): string | null {
  if (!systemOf(options.prompt).includes(REMOVAL_ASKED_INSTRUCTIONS)) return null;
  const request =
    /<question>\n?([\s\S]*?)\n?<\/question>/.exec(lastUserText(options.prompt))?.[1] ?? "";
  return JSON.stringify({
    asks_for_all: /\b(?:delete|remove|drop|cut)\b|删|去掉|拿掉|砍/i.test(request) ? "yes" : "no",
  });
}
