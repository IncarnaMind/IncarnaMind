import { estimateTokens } from "../answers/context";
import { createWindowBudget } from "../answers/window";
import type { EditAction } from "../api";
import type { Selection } from "../proposals/write";
import type { PreparedChatModel } from "../providers/chat";
import { outputTokens } from "../providers/outputLimits";
import {
  EDIT_INSTRUCTIONS,
  EDIT_INSTRUCTIONS_NAMED,
  EXPLAIN_INSTRUCTIONS,
  editPrompt,
  NAMES_SHOWN,
  withMissingNumber,
} from "./prompt";

/** The most text one request edits, in characters: more is better done a part at a time. */
export const MAX_SELECTION_CHARACTERS = 12_000;
export const passageFor = (action: EditAction, selection: Pick<Selection, "text" | "named">) =>
  NAMES_SHOWN.has(action) ? selection.named : selection.text;

export interface EditCall {
  instructions: string;
  prompt: string;
  maxOutputTokens: number;
}

export const quotesOf = (selection: Selection): string[] =>
  selection.citations.map((citation, index) =>
    selection.withheld?.some((entry) => entry.marker === `[${index + 1}]`)
      ? ""
      : typeof citation.quote === "string"
        ? citation.quote
        : "",
  );

/**
 * The request for `ask` over `selection`; null when it is more than the model can take at once.
 * A selection with `named` is shown with its paragraphs' names when the task is in the User's words.
 */
export function editCall(
  prepared: PreparedChatModel,
  ask: { action: EditAction; instruction: string },
  selection: Pick<Selection, "text" | "context" | "before" | "after" | "characters"> & {
    named?: string;
    quotes?: readonly string[];
    marks?: number;
    withheld?: Selection["withheld"];
  },
): EditCall | null {
  const explain = ask.action === "explain";
  const passage =
    selection.named === undefined
      ? selection.text
      : passageFor(ask.action, { text: selection.text, named: selection.named });
  const edit = passage === selection.text ? EDIT_INSTRUCTIONS : EDIT_INSTRUCTIONS_NAMED;
  const baseInstructions = explain
    ? EXPLAIN_INSTRUCTIONS
    : (selection.marks ?? 0) > 0
      ? withMissingNumber(edit)
      : edit;
  const withheld = selection.withheld ?? [];
  const instructions =
    !explain && withheld.some(({ marker }) => marker.startsWith("[="))
      ? `${baseInstructions}\n- Keep every [=n] marker exactly as it is, in its place.`
      : baseInstructions;
  const prompt = editPrompt({
    action: ask.action,
    instruction: ask.instruction,
    passage,
    context: [
      selection.context,
      ...withheld.map(({ marker, label }) => `${marker}: ${label}`),
    ].join("\n"),
    // Explain writes under the passage, not into it: the words around it don't matter.
    ...(!explain && { before: selection.before, after: selection.after }),
    ...((ask.action === "cut-unsupported" ||
      ask.action === "follow-citation" ||
      ask.action === "fix-sentence") && {
      quotes: selection.quotes,
    }),
  });
  const { window } = prepared;
  const budget = window ? createWindowBudget(window) : null;
  // The reply is about as long as the passage; a translation into Chinese can count more.
  const tokens = budget ? budget.tokens(passage) : estimateTokens(passage);
  const expected = explain ? 512 : Math.ceil(tokens * 1.5) + 64;
  // A rewrite that can't fit would come back cut short: it isn't sent (#2275).
  if (expected > Math.min(outputTokens("edit"), window?.outputTokens ?? Number.POSITIVE_INFINITY))
    return null;
  if (budget && window) {
    if (budget.roomBeside([instructions, prompt], expected) < 0) return null;
    return {
      instructions,
      prompt,
      maxOutputTokens: Math.min(outputTokens("edit"), window.outputTokens),
    };
  }
  const maxOutputTokens = Math.min(
    outputTokens("edit"),
    Math.max(1_024, Math.ceil(selection.characters * 1.5)),
  );
  return { instructions, prompt, maxOutputTokens };
}

/** Why a passage is more than one request edits: the app's own cap, or this model's window. */
type TooLongCause = "cap" | "model";

/**
 * Why the model can't take `selection` in one request; null when it can. "cap": the app's own
 * limits, which no model changes (12,000 characters, or a reply past an edit's 16,000 tokens).
 * "model": this model's window, or the room it leaves, which a larger one may take.
 */
export function tooLongCause(
  prepared: PreparedChatModel,
  ask: { action: EditAction; instruction: string },
  selection: Parameters<typeof editCall>[2],
): TooLongCause | null {
  if (selection.characters > MAX_SELECTION_CHARACTERS) return "cap";
  if (editCall(prepared, ask, selection) !== null) return null;
  const passage =
    selection.named === undefined
      ? selection.text
      : passageFor(ask.action, { text: selection.text, named: selection.named });
  const { window } = prepared;
  const tokens = window ? createWindowBudget(window).tokens(passage) : estimateTokens(passage);
  const expected = ask.action === "explain" ? 512 : Math.ceil(tokens * 1.5) + 64;
  return expected > outputTokens("edit") ? "cap" : "model";
}
