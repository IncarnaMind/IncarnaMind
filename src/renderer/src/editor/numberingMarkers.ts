import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  CUSTOM_NUMBERING_ATTRIBUTE,
  type CustomListNumbering,
  customNumberingMarker,
  parseCustomListNumbering,
} from "../../../shared/customNumbering";
import {
  isNumberingScheme,
  itemLevel,
  type NumberingScheme,
  nextNumbers,
  numberingMarker,
  startingNumbers,
} from "../../../shared/numbering";

/**
 * A numbered list's scheme (#1419; DESIGN.md › Lists › Numbering styles), the level its outermost
 * list starts at, and whether it goes on from the list before. All three are optional, so a Mind
 * saved before reads as a "1. a. i." list from level 0, starting again.
 */
export const NUMBERING_ATTRIBUTE = "numbering";
export const START_LEVEL_ATTRIBUTE = "startLevel";
export const CONTINUES_ATTRIBUTE = "continues";

/** In px: the marker room a level keeps, a wide marker's step, and the room between a marker and its text. */
const MARKER_ROOM = 24;
const WIDE_STEP = 12;
const MARKER_GAP = 8;

export const schemeOf = (list: ProseMirrorNode): NumberingScheme => {
  const scheme = list.attrs[NUMBERING_ATTRIBUTE];
  return isNumberingScheme(scheme) ? scheme : "default";
};

export const customNumberingOf = (list: ProseMirrorNode): CustomListNumbering | null =>
  parseCustomListNumbering(list.attrs[CUSTOM_NUMBERING_ATTRIBUTE]);

export const startLevelOf = (list: ProseMirrorNode): number => {
  const level = Number(list.attrs[START_LEVEL_ATTRIBUTE]);
  return Number.isInteger(level) && level > 0 ? level : 0;
};

let measure: ((text: string) => number) | null = null;
const markerWidth = (text: string) => measure?.(text) ?? 0;

export function setMarkerMeasure(fn: (text: string) => number): void {
  measure = fn;
}

export const listParent = (doc: ProseMirrorNode, pos: number): string | null => {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name;
    if (name === "orderedList" || name === "bulletList" || name === "taskList") return name;
  }
  return null;
};

export function markers(doc: ProseMirrorNode): DecorationSet {
  return DecorationSet.create(doc, markerDecorations(doc));
}

/** Each numbered item's marker, by the position of its first paragraph, in order. */
export function drawnMarkers(doc: ProseMirrorNode): { pos: number; marker: string }[] {
  return markerDecorations(doc).flatMap((decoration) => {
    const marker: unknown = decoration.spec.marker;
    return typeof marker === "string" ? [{ pos: decoration.from, marker }] : [];
  });
}

function markerDecorations(doc: ProseMirrorNode): Decoration[] {
  const decorations: Decoration[] = [];
  // The numbers each parent's closest earlier numbered list ended with (#2334).
  const ended = new Map<ProseMirrorNode, number[]>();
  const draw = (
    list: ProseMirrorNode,
    at: number,
    depth: number,
    outer: { scheme: NumberingScheme; startLevel: number; custom: CustomListNumbering | null },
    outerNumbers: readonly number[],
    before: readonly number[] | null,
  ): readonly number[] => {
    const level = itemLevel(depth, outer.startLevel);
    const ordered = list.type.name === "orderedList";
    let numbers = outerNumbers;
    if (ordered) {
      const start = Number(list.attrs.start);
      numbers = startingNumbers({
        start: Number.isInteger(start) && start > 0 ? start : 1,
        level,
        from: before ?? (depth === 0 ? outer.custom?.ancestors : null) ?? outerNumbers,
        continues: before !== null,
      });
    }
    const each: {
      item: ProseMirrorNode;
      itemAt: number;
      first: ProseMirrorNode | null;
      marker: string | null;
      numbers: number[];
    }[] = [];
    list.forEach((item, offset) => {
      if (ordered) numbers = nextNumbers(numbers, level);
      const first = item.firstChild;
      const marker =
        ordered && first?.isTextblock
          ? ((outer.custom && customNumberingMarker(outer.custom.levels, level, numbers)) ??
            numberingMarker(outer.scheme, level, numbers))
          : null;
      each.push({ item, itemAt: at + 1 + offset, first, marker, numbers: [...numbers] });
    });
    const widest = Math.max(0, ...each.map((one) => (one.marker ? markerWidth(one.marker) : 0)));
    const over = widest + MARKER_GAP - MARKER_ROOM;
    const extra = over > 0 ? WIDE_STEP * Math.ceil(over / WIDE_STEP) : 0;
    for (const { item, itemAt, first, marker, numbers: current } of each) {
      if (marker !== null && first !== null) {
        decorations.push(
          Decoration.node(
            itemAt + 1,
            itemAt + 1 + first.nodeSize,
            { "data-marker": marker },
            { marker },
          ),
        );
        if (extra > 0) {
          decorations.push(
            Decoration.node(itemAt, itemAt + item.nodeSize, {
              style: `--marker-room: ${extra}px`,
            }),
          );
        }
      }
      let childEnded: readonly number[] | null = null;
      item.forEach((child, childOffset) => {
        const childAt = itemAt + 1 + childOffset;
        if (child.type.name === "orderedList") {
          const nestedBefore = child.attrs[CONTINUES_ATTRIBUTE] === true ? childEnded : null;
          childEnded = draw(child, childAt, depth + 1, outer, current, nestedBefore);
        } else if (child.type.name === "bulletList" || child.type.name === "taskList") {
          drawNested(child, childAt);
        }
      });
    }
    return numbers;
  };
  const drawNested = (list: ProseMirrorNode, at: number) => {
    list.forEach((item, itemOffset) => {
      const itemAt = at + 1 + itemOffset;
      let childEnded: readonly number[] | null = null;
      item.forEach((child, childOffset) => {
        const childAt = itemAt + 1 + childOffset;
        if (child.type.name === "orderedList") {
          const nestedBefore = child.attrs[CONTINUES_ATTRIBUTE] === true ? childEnded : null;
          childEnded = draw(
            child,
            childAt,
            0,
            {
              scheme: schemeOf(child),
              startLevel: startLevelOf(child),
              custom: customNumberingOf(child),
            },
            [],
            nestedBefore,
          );
        } else if (child.type.name === "bulletList" || child.type.name === "taskList") {
          drawNested(child, childAt);
        }
      });
    });
  };
  doc.descendants((node, pos, parent) => {
    if (node.type.name === "bulletList" || node.type.name === "taskList") return true;
    if (node.type.name !== "orderedList") return true;
    const nested = parent?.type.name === "listItem" || parent?.type.name === "taskItem";
    if (nested && listParent(doc, pos) === "orderedList") return false;
    const before =
      node.attrs[CONTINUES_ATTRIBUTE] === true && parent ? (ended.get(parent) ?? null) : null;
    const outer = {
      scheme: schemeOf(node),
      startLevel: startLevelOf(node),
      custom: customNumberingOf(node),
    };
    const numbers = draw(node, pos, 0, outer, [], before);
    if (parent) ended.set(parent, [...numbers]);
    return false;
  });
  return decorations;
}
