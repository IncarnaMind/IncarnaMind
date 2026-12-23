/**
 * Lead-space decorations before Citations in the editor so a chip never starts a line on its own
 * (DESIGN.md, Citation marker). Split from `citationNumbers.ts` to keep that module focused.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type NumberedCitation, sideBySide } from "./citationNumbers";

function leadSpace(doc: ProseMirrorNode, pos: number): Decoration[] {
  if (pos < 1 || doc.resolve(pos).parentOffset < 1) return [];
  return doc.textBetween(pos - 1, pos) === " "
    ? [Decoration.inline(pos - 1, pos, { class: "citation-lead-space" })]
    : [];
}

const leadSpacesKey = new PluginKey<{ source: unknown; set: DecorationSet }>("citationLeadSpaces");

/** The spaces before the Citations (`leadSpace`), drawn again as the numbers are worked out. */
export function leadSpacesPlugin(
  stateOf: (state: EditorState) => { citations: readonly NumberedCitation[] } | undefined,
): Plugin {
  const of = (state: EditorState) => {
    const source = stateOf(state);
    const citations = source?.citations ?? [];
    const spaces: Decoration[] = [];
    for (let place = 0; place < citations.length; place++) {
      const each = citations[place];
      if (!each) continue;
      const previous = place > 0 ? citations[place - 1] : undefined;
      if (previous !== undefined && sideBySide(state.doc, previous.pos, each.pos)) {
        if (each.pos > previous.pos + 1) {
          spaces.push(
            Decoration.inline(previous.pos + 1, each.pos, { class: "citation-gap-space" }),
          );
        }
        continue;
      }
      spaces.push(...leadSpace(state.doc, each.pos));
    }
    return { source, set: DecorationSet.create(state.doc, spaces) };
  };
  return new Plugin({
    key: leadSpacesKey,
    state: {
      init: (_config, state) => of(state),
      apply: (_tr, kept, _old, state) => (stateOf(state) === kept.source ? kept : of(state)),
    },
    props: { decorations: (state) => leadSpacesKey.getState(state)?.set },
  });
}
