/**
 * Add to note (#201): an Answer in the assistant, or the part of it selected,
 * goes into a Mind's note as Notes, Citations and all, its words AI text, each
 * Citation checked again where it lands, with a link back to the Answer and
 * its conversation (src/shared/blockOrigins.ts).
 *
 * - Into the Mind the assistant reads, open in its editor: at its cursor, or
 *   at its end, through the editor, as one step of its Undo, so ⌘Z in the
 *   note takes it back too.
 * - Into another Mind: at its end, through the core. With no Mind in focus
 *   (`openIt`), it is shown too, in a new tab beside the focused one if it isn't open,
 *   never replacing it.
 * - Into a new Mind ("Write as a note" under the Answer, #1940): the empty Mind the
 *   User's own that the assistant reads, when there is one, as at its cursor; else a new
 *   Mind in the conversation's Folder, with the Answer in it at once, opened in a new tab
 *   beside the focused one. Either is named from the Answer's first heading, else its
 *   Question (#2870), " 2" after a name another Mind has, unless the User named it.
 *   The example is never filled.
 *
 * Each says what it did under the Answer, with Undo (and ⌘Z), and what went
 * in at once is recorded as AI use (#292); a change, once it is accepted.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import {
  BLOCK_ID_ATTRIBUTE,
  type BlockOrigin,
  type Conversation,
  type ConversationAnswer,
  MIND_CONTENT_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  MIND_SETTINGS_FIELD,
  type Mind,
} from "../../core/api";
import { messageReference } from "../../core/references";
import { asGenerated } from "../../shared/aiText";
import type { NodeJSON } from "../../shared/blockJson";
import { setOrigins } from "../../shared/blockOrigins";
import { figureRunsOfAnswer, installFigureRuns } from "../../shared/figureRuns";
import { isListedMind } from "../../shared/listedMinds";
import { holdsNothing } from "../../shared/madeMind";
import { carryAnswerScope } from "../../shared/mindScope";
import { cutTitle, mindName, numberedName } from "../../shared/naming";
import {
  citedTables,
  firstLineOfBlocks,
  nameFromAnswer,
  recheckCitations,
  textLength,
  withoutIds,
} from "../../shared/noteBlocks";
import { answerAddedLine } from "./answerAddedLine";
import { readMindHandle } from "./commands/handles";
import { questionOf } from "./conversations";
import { core } from "./core";
import { flashBlocks } from "./editor/blockOrigins";
import { asOneStep, offerEditorUndo } from "./editor/editorUndo";
import { notePlace } from "./editor/notePlace";
import { shownEnd } from "./editor/noteTabs";
import type { Words } from "./lineNames";
import { exampleMindIds, useAppStore } from "./store";
import { answerUndoPlace, useUndo } from "./undo";
import { copiedOutOf, scopeOutsideWalls, wallsOf } from "./walls";

/** Where Add to note puts an Answer: a Mind, by id, or a new Mind made from it. */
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

/** What is added, and from where. */
export interface AddedAnswer {
  answer: ConversationAnswer;
  conversation: Conversation | undefined;
  /** The Notes to add: the part of the Answer selected, or all of it. */
  blocks: NodeJSON[];
}

/** What an Undo that kept Blocks the User edited says, or null when it took everything back. */
export const undoKept = (kept: number): Words | null =>
  kept === 0
    ? null
    : (t) => t(kept === 1 ? "answer.undoKept.one" : "answer.undoKept", { count: kept });

/** What Add to note says it did: `made` for a Note the Answer made (#1940), and a walled Folder it was copied out of (#1934). */
const addedLine = (
  made: boolean,
  mind: string,
  blocks: readonly NodeJSON[],
  folderId: string | null,
): Words =>
  answerAddedLine(made, mind, copiedOutOf(wallsOf(useAppStore.getState()), blocks, folderId));

/** The Mind's name, which an unnamed Mind is about to take from the first line of what goes in (the core names it a moment after the Note is in). */
const nameOfMind = (mindId: string, blocks: readonly NodeJSON[]) => {
  const mind = useAppStore.getState().minds.find((each) => each.id === mindId);
  return (mind && mindName(mind)) || cutTitle(firstLineOfBlocks(blocks));
};

const originOf = ({ answer }: AddedAnswer): BlockOrigin => ({
  from: messageReference(answer.conversationId, answer.id),
  question: questionOf(answer)?.text ?? "",
});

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

/**
 * Names a note that has no title once the Answer is in it, and puts the empty title back when the
 * Answer is taken out again, by Undo or ⌘Z (#2870). A title the User has set since is left alone.
 */
function nameWhileIn(mindId: string, title: string) {
  const rename = (from: string, to: string) => {
    const now = useAppStore.getState().minds.find((each) => each.id === mindId)?.title;
    if (now === from) core.renameMind(mindId, to).catch(useAppStore.getState().reportError);
  };
  return {
    apply: () => rename("", title),
    undone: () => rename(title, ""),
    redone: () => rename("", title),
  };
}

/**
 * Into the Mind the assistant reads, through its editor; false when it isn't open in one.
 * `title` names it once the Answer is in.
 */
async function addToReadMind(added: AddedAnswer, mindId: string, title?: string): Promise<boolean> {
  const read = readMindHandle.current;
  if (!read || read.mindId !== mindId || read.editor.isDestroyed) return false;
  const checked = asGenerated(
    await recheckCitations(citedTables(withoutIds(added.blocks)), (input) =>
      core.recheckCitation({ ...input, mindId }),
    ),
  );
  const { editor, doc } = read;
  if (editor.isDestroyed) return false;
  const folderId = useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId;
  // As the editor's own change, so the note's Undo takes the scope back with the Blocks.
  const bringScope = () => {
    yUndoPluginKey.getState(editor.state)?.undoManager.addToScope(doc.getMap(MIND_SETTINGS_FIELD));
    yUndoPluginKey
      .getState(editor.state)
      ?.undoManager.addToScope(doc.getMap(MIND_FIGURE_RUNS_FIELD));
    installFigureRuns(doc, figureRunsOfAnswer(added.answer, added.blocks));
    doc.transact(
      () =>
        carryAnswerScope(
          doc,
          scopeOutsideWalls(
            wallsOf(useAppStore.getState()),
            questionOf(added.answer)?.scope ?? null,
            folderId ?? null,
          ),
          folderId ?? null,
        ),
      ySyncPluginKey,
    );
  };
  const ids = addInEditor(editor, checked, read.cursorInMind(), bringScope);
  if (!ids) return true;
  setOrigins(doc, ids, originOf(added));
  flashBlocks(editor, ids);
  const { model } = added.answer;
  // After the Mind's own update, so the record finds the Blocks there.
  core
    .recordAiUse([
      {
        mindId,
        kind: "answer-added",
        providerId: model?.providerId ?? null,
        modelId: model?.modelId ?? null,
        characters: textLength(checked),
        blockIds: ids,
      },
    ])
    .catch(useAppStore.getState().reportError);
  const naming = title === undefined ? null : nameWhileIn(mindId, title);
  offerEditorUndo(
    editor,
    addedLine(false, title ?? nameOfMind(mindId, added.blocks), added.blocks, folderId ?? null),
    answerUndoPlace(added.answer.id),
    naming?.undone,
    naming?.redone,
  );
  naming?.apply();
  return true;
}

/** Into a Mind that isn't the one the assistant reads, at its end, through the core. */
async function addToOtherMind(added: AddedAnswer, mindId: string, openIt: boolean): Promise<void> {
  const { blockIds } = await core.addToNote({
    mindId,
    blocks: added.blocks,
    figureRuns: figureRunsOfAnswer(added.answer, added.blocks),
    origin: originOf(added),
    model: added.answer.model,
  });
  const mind = nameOfMind(mindId, added.blocks);
  const folderId = useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId;
  let kept = 0;
  useUndo.getState().push({
    said: addedLine(false, mind, added.blocks, folderId ?? null),
    undo: async () => {
      kept = (await core.undoAddToNote({ mindId, blockIds })).kept;
    },
    undoneNote: () => undoKept(kept),
    shownAt: answerUndoPlace(added.answer.id),
  });
  if (openIt) await openBeside(mindId);
}

/** Shows a Mind where it is open, else in a new tab beside the focused one. */
const openBeside = (mindId: string) =>
  useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "mind", mindId },
    where: { in: "place" },
  });

/** A new Mind for an Answer, in the conversation's Folder, on the model its Question was asked with (#2836). */
const newMindFor = (added: AddedAnswer, title: string) =>
  core.createMind({
    title,
    folderId: added.conversation?.folderId ?? null,
    model: questionOf(added.answer)?.model ?? null,
  });

function titleForAnswer(added: AddedAnswer, taken: readonly string[]): string {
  // Not the Answer's first line, which can be a sentence from the middle of it (#2870).
  const named =
    added.conversation?.title || nameFromAnswer(added.blocks, questionOf(added.answer)?.text ?? "");
  return numberedName(named, taken) ?? named;
}

const namesOfMinds = () => useAppStore.getState().minds.map((mind) => mindName(mind));

const putIn = (mindId: string, added: AddedAnswer) =>
  core.addToNote({
    mindId,
    blocks: added.blocks,
    figureRuns: figureRunsOfAnswer(added.answer, added.blocks),
    origin: originOf(added),
    model: added.answer.model,
  });

/**
 * Into a new Mind: the empty Mind of the User's own the assistant reads, when there is one;
 * else one in its conversation's Folder, the Answer in it at once, in a new tab beside the
 * focused one, with Undo for what went in. The example is never filled (#1940). Making the
 * Mind itself says nothing, as for any Mind made: Delete takes it back.
 */
async function addToNewMind(added: AddedAnswer): Promise<void> {
  const read = readMindHandle.current;
  const own = read && !exampleMindIds(useAppStore.getState()).includes(read.mindId) ? read : null;
  const empty =
    own && !own.editor.isDestroyed && holdsNothing(own.doc.getXmlFragment(MIND_CONTENT_FIELD));
  if (own && empty) {
    const unnamed =
      useAppStore.getState().minds.find((each) => each.id === own.mindId)?.title === "";
    const title = unnamed ? titleForAnswer(added, namesOfMinds()) : undefined;
    if (await addToReadMind(added, own.mindId, title)) return;
  }
  const title = titleForAnswer(added, namesOfMinds());
  const mind = await newMindFor(added, title);
  const { blockIds } = await putIn(mind.id, added);
  await openBeside(mind.id);
  const name = mindName(mind) || title;
  let kept = 0;
  useUndo.getState().push({
    said: addedLine(true, name, added.blocks, mind.folderId),
    undo: async () => {
      kept = (await core.undoAddToNote({ mindId: mind.id, blockIds })).kept;
    },
    undoneNote: () => undoKept(kept),
    shownAt: answerUndoPlace(added.answer.id),
  });
}

let openingTable = false;

/**
 * "Open as a table": the one table in `added.blocks` in a Mind of its own, as it is (to copy or
 * export from its tab). Its tab opens beside the focused one first and the table is put in after,
 * so a big table never keeps the tab from showing. Like any Mind made, it says nothing, and
 * Delete takes it back. A table that can't go in
 * is shown as a problem and its Mind deleted. A second call while one is under way does nothing.
 */
export async function openTable(added: AddedAnswer): Promise<void> {
  if (openingTable) return;
  openingTable = true;
  try {
    const asked = added.conversation?.title || cutTitle(questionOf(added.answer)?.text ?? "");
    const mind = await newMindFor(added, numberedName(asked, namesOfMinds()) ?? asked);
    await openBeside(mind.id);
    try {
      await putIn(mind.id, added);
    } catch (error) {
      useAppStore.getState().reportError(error);
      await core.deleteMind(mind.id);
      return;
    }
  } catch (error) {
    useAppStore.getState().reportError(error);
  } finally {
    openingTable = false;
  }
}

/**
 * Adds an Answer to a Mind or a new Mind (see the module's comment). `openIt`:
 * no Mind is in focus, so a Mind chosen from the list is opened too.
 */
export async function addAnswer(
  added: AddedAnswer,
  target: AddTarget,
  openIt = false,
): Promise<void> {
  if (added.blocks.length === 0) return;
  try {
    if (target.kind === "new") await addToNewMind(added);
    else if (!(await addToReadMind(added, target.mindId))) {
      await addToOtherMind(added, target.mindId, openIt);
    }
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}
