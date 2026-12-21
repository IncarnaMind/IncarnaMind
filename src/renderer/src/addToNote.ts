/**
 * Add to note: the Notes that can take what is added, and putting checked
 * Blocks into the open Note at its cursor or at its end, through the editor,
 * as one step of its Undo, so ⌘Z in the note takes it back too.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { BLOCK_ID_ATTRIBUTE, type Mind } from "../../core/api";
import type { NodeJSON } from "../../shared/blockJson";
import { isListedMind } from "../../shared/listedMinds";
import { asOneStep } from "./editor/editorUndo";
import { notePlace } from "./editor/notePlace";
import { shownEnd } from "./editor/noteTabs";
import type { Words } from "./lineNames";
import { useAppStore } from "./store";

/** Where Add to note puts what is added: a Mind, by id, or a new Mind made from it. */
export type AddTarget = { kind: "mind"; mindId: string } | { kind: "new" };

/**
 * The Notes an Answer can be added to: the one in front, whichever it is, then the User's listed
 * Notes. The examples aren't the User's notes (#1940), and the check of an earlier version of a
 * file an agent handed over is listed nowhere, so it takes an Answer only while it is in front.
 */
export function noteChoices(
  minds: readonly Mind[],
  focusedMindId: string | null,
  exampleIds: readonly string[],
): { focused: Mind | undefined; others: Mind[] } {
  const own = (mind: Mind) => mind.kind === "mind" && !exampleIds.includes(mind.id);
  return {
    focused: minds.find((mind) => mind.id === focusedMindId && own(mind)),
    others: minds.filter((mind) => mind.id !== focusedMindId && own(mind) && isListedMind(mind)),
  };
}

/** What an Undo that kept Blocks the User edited says, or null when it took everything back. */
export const undoKept = (kept: number): Words | null =>
  kept === 0
    ? null
    : (t) => t(kept === 1 ? "answer.undoKept.one" : "answer.undoKept", { count: kept });

/**
 * Puts checked Blocks into the open Mind where its cursor is (or at its end),
 * as one step of the note's Undo. Returns their new ids, or null when the
 * editor couldn't take them.
 */
export function addInEditor(
  editor: Editor,
  blocks: readonly NodeJSON[],
  atCursor: boolean,
  inTheSameStep: (ids: readonly string[]) => void,
) {
  const place = notePlace(
    editor.state.doc,
    atCursor ? editor.state.selection : null,
    shownEnd(editor.state),
  );
  const ids = blocks.map(() => crypto.randomUUID());
  let nodes: ProseMirrorNode[];
  try {
    nodes = blocks.map((block, index) =>
      editor.schema.nodeFromJSON({
        ...block,
        attrs: { ...block.attrs, [BLOCK_ID_ATTRIBUTE]: ids[index] },
      }),
    );
  } catch (error) {
    // Blocks this editor can't hold: nothing goes in, and the User is told.
    useAppStore.getState().reportError(error);
    return null;
  }
  const change = () => {
    const added = editor.commands.command(({ tr }) => {
      const fragment = Fragment.from(nodes);
      tr.replaceWith(place.from, place.to, fragment);
      // The cursor goes after what came in, so the next Answer added goes after it, in order.
      const end = Math.min(place.from + fragment.size, tr.doc.content.size);
      tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
      return true;
    });
    if (added) inTheSameStep(ids);
    return added;
  };
  const doc = ySyncPluginKey.getState(editor.state)?.doc;
  const done = asOneStep(editor, () => (doc ? doc.transact(change, ySyncPluginKey) : change()));
  if (!done) return null;
  const first = editor.view.nodeDOM(place.from);
  if (first instanceof HTMLElement) first.scrollIntoView({ block: "nearest" });
  return ids;
}
