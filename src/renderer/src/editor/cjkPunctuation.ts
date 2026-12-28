/**
 * Inline decorations marking Chinese-context shared punctuation (`‘ ’ “ ” … —`) in editor text
 * blocks so Chinese marks use the Chinese font while English marks in the same paragraph stay in
 * the Latin font.
 */
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { cjkPunctuationSpans } from "../../../shared/cjkPunctuation";

const cjkPunctuationKey = new PluginKey<DecorationSet>("cjkPunctuation");

function decorationsFor(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock || node.type.name === "codeBlock") return;
    let combined = "";
    const pieces: { start: number; end: number; docFrom: number; skip: boolean }[] = [];
    node.forEach((child, offset) => {
      const docFrom = pos + 1 + offset;
      if (child.isText && child.text) {
        const skip = child.marks.some((mark) => mark.type.name === "code");
        const start = combined.length;
        combined += child.text;
        pieces.push({ start, end: combined.length, docFrom, skip });
      } else {
        // Inline atoms (citations, footnotes, chips) act as neutral separators.
        combined += "\uFFFC";
      }
    });
    const spans = cjkPunctuationSpans(combined);
    if (spans.length === 0) return false;
    let spanIndex = 0;
    for (const piece of pieces) {
      if (piece.skip) continue;
      while (spanIndex < spans.length && (spans[spanIndex]?.end ?? 0) <= piece.start) spanIndex++;
      for (let i = spanIndex; i < spans.length; i++) {
        const span = spans[i];
        if (!span || span.start >= piece.end) break;
        const s = Math.max(span.start, piece.start);
        const e = Math.min(span.end, piece.end);
        if (s < e) {
          decorations.push(
            Decoration.inline(
              piece.docFrom + (s - piece.start),
              piece.docFrom + (e - piece.start),
              {
                class: "cjk-punct",
                lang: "zh-CN",
              },
            ),
          );
        }
      }
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export const CjkPunctuation = Extension.create({
  name: "cjkPunctuation",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: cjkPunctuationKey,
        state: {
          init: (_config, state) => decorationsFor(state.doc),
          apply: (tr, kept, _old, state) => (tr.docChanged ? decorationsFor(state.doc) : kept),
        },
        props: {
          decorations: (state) => cjkPunctuationKey.getState(state),
        },
      }),
    ];
  },
});
