/**
 * "Put it in the Note" (#3889): writes an opened Note-conversation reply into the Note as
 * written-in AI text with the applied-edit line and Undo, carrying its Citations and any
 * ClaimCheck marks it already received. If the reply wasn't checked yet, the Note's own
 * Check button counts its sentences as "Check N" automatically.
 */
import type { Editor } from "@tiptap/core";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { MIND_SETTINGS_FIELD, type NoteCitation } from "../../core/api";
import { asGenerated } from "../../shared/aiText";
import {
  markMindCheckUncheckedBlocks,
  readMindCheck,
  writeMindCheck,
} from "../../shared/mindCheck";
import { citedTables, recheckCitations, textLength, withoutIds } from "../../shared/noteBlocks";
import { addInEditor } from "./addToNote";
import { applyInsertedBlocks } from "./appliedEdits";
import { core } from "./core";
import { flashBlocks } from "./editor/blockOrigins";
import { replyBlocksToInsert } from "./replyDoc";
import { useAppStore } from "./store";

export async function putReplyInNote(
  editor: Editor,
  mindId: string,
  reply: {
    text: string;
    citations: readonly NoteCitation[];
    checkDoc: Uint8Array | null;
    agent?: string | null;
    modelId?: string | null;
  },
): Promise<boolean> {
  if (editor.isDestroyed || reply.text.trim() === "") return false;
  const { blocks, checkRun } = replyBlocksToInsert(reply.text, reply.citations, reply.checkDoc);
  if (blocks.length === 0) return false;
  const checked = asGenerated(
    await recheckCitations(citedTables(withoutIds(blocks)), (input) =>
      core.recheckCitation({ ...input, mindId }),
    ),
  );
  if (editor.isDestroyed) return false;
  const doc = ySyncPluginKey.getState(editor.state)?.doc;
  const carryCheckState = (ids: readonly string[]) => {
    if (!doc) return;
    const settings = doc.getMap(MIND_SETTINGS_FIELD);
    if (!checkRun || checkRun.stop !== null) {
      yUndoPluginKey.getState(editor.state)?.undoManager.addToScope(settings);
      markMindCheckUncheckedBlocks(settings, ids);
      return;
    }
    const previous = readMindCheck(settings);
    if (!previous) return;
    const skipped = [...new Set([...previous.skipped, ...checkRun.skipped])];
    const unexamined = [...new Set([...previous.unexamined, ...checkRun.unexamined])];
    const unchecked = [...new Set([...(previous.unchecked ?? []), ...(checkRun.unchecked ?? [])])];
    yUndoPluginKey.getState(editor.state)?.undoManager.addToScope(settings);
    writeMindCheck(settings, {
      ...previous,
      skipped,
      unexamined,
      ...(unchecked.length > 0 && { unchecked }),
    });
  };
  const ids = applyInsertedBlocks(editor, mindId, () =>
    addInEditor(editor, checked, true, carryCheckState),
  );
  if (!ids) return false;
  flashBlocks(editor, ids);
  core
    .recordAiUse([
      {
        mindId,
        kind: "answer-added",
        providerId: null,
        modelId: reply.modelId ?? null,
        ...(reply.agent ? { agent: reply.agent } : {}),
        characters: textLength(checked),
        blockIds: ids,
      },
    ])
    .catch(useAppStore.getState().reportError);
  return true;
}
