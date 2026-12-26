import { type Editor, Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { BLOCK_ID_ATTRIBUTE } from "../../../core/api";

export const MEETING_FILL_SLOT = '[data-testid="meeting-fill-place"]';

interface FillPlace {
  addedBlockIds: readonly string[] | null;
  /** Last top-level Block ID before the slot while filling, so appended blocks land below it (#1331). */
  afterBlockId: string | null;
  marks: DecorationSet;
}

const meetingFillPlaceKey = new PluginKey<FillPlace>("meetingFillPlace");

function lastBlockId(doc: ProseMirrorNode): string | null {
  const last = doc.lastChild;
  const id = last?.attrs[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && id.length > 0 ? id : null;
}

function decorations(
  doc: ProseMirrorNode,
  addedBlockIds: readonly string[],
  afterBlockId: string | null,
  getSlot: () => HTMLElement,
): DecorationSet {
  let at: number | null = null;
  if (addedBlockIds.length > 0) {
    const ids = new Set(addedBlockIds);
    doc.descendants((node, pos) => {
      if (at !== null) return false;
      if (node.isBlock && ids.has(node.attrs[BLOCK_ID_ATTRIBUTE])) at = pos;
      return node.isBlock && at === null;
    });
  } else if (afterBlockId !== null) {
    doc.forEach((node, pos) => {
      if (at === null && node.attrs[BLOCK_ID_ATTRIBUTE] === afterBlockId) at = pos + node.nodeSize;
    });
  }
  return DecorationSet.create(doc, [
    Decoration.widget(at ?? doc.content.size, getSlot, {
      key: "meeting-fill-place",
      side: -1,
      stopEvent: () => true,
      ignoreSelection: true,
    }),
  ]);
}

export const MeetingFillPlace = Extension.create({
  name: "meetingFillPlace",

  addProseMirrorPlugins() {
    let slot: HTMLDivElement | null = null;
    const getSlot = () => {
      if (!slot) {
        slot = document.createElement("div");
        slot.setAttribute("contenteditable", "false");
        slot.dataset.testid = "meeting-fill-place";
        slot.className = "my-3";
      }
      return slot;
    };
    return [
      new Plugin<FillPlace>({
        key: meetingFillPlaceKey,
        state: {
          init: () => ({ addedBlockIds: null, afterBlockId: null, marks: DecorationSet.empty }),
          apply: (tr, value, _before, state) => {
            const meta: readonly string[] | null | undefined = tr.getMeta(meetingFillPlaceKey);
            if (meta === undefined && !tr.docChanged) return value;
            const addedBlockIds = meta === undefined ? value.addedBlockIds : meta;
            if (addedBlockIds === null) {
              return { addedBlockIds: null, afterBlockId: null, marks: DecorationSet.empty };
            }
            const afterBlockId =
              addedBlockIds.length > 0
                ? null
                : meta !== undefined && value.addedBlockIds === null
                  ? lastBlockId(state.doc)
                  : value.afterBlockId;
            return {
              addedBlockIds,
              afterBlockId,
              marks: decorations(state.doc, addedBlockIds, afterBlockId, getSlot),
            };
          },
        },
        props: { decorations: (state) => meetingFillPlaceKey.getState(state)?.marks ?? null },
      }),
    ];
  },
});

/** Null clears the slot; an empty list keeps it at the Note's end until added Blocks arrive. */
export function setMeetingFillPlace(editor: Editor, addedBlockIds: readonly string[] | null): void {
  if (editor.isDestroyed) return;
  editor.view.dispatch(
    editor.state.tr.setMeta(meetingFillPlaceKey, addedBlockIds).setMeta("addToHistory", false),
  );
}
