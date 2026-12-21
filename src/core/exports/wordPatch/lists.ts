import type { NodeJSON } from "../../../shared/blockJson";
import {
  CUSTOM_NUMBERING_ATTRIBUTE,
  type CustomListNumbering,
  parseCustomListNumbering,
  sameCustomNumbering,
} from "../../../shared/customNumbering";
import { isNumberingScheme, itemLevel, type NumberingScheme } from "../../../shared/numbering";

/** A list a counterpart is an item of: the Mind's list node, whether it is numbered, and how deep. */
export interface ListPlace {
  list: NodeJSON;
  ordered: boolean;
  depth: number;
  /**
   * The level of its scheme its items draw: the level the outermost numbered list it is in starts
   * at, one more for each numbered list between. It is its depth, unless its numbering starts
   * again under an unnumbered list (#1419).
   */
  level: number;
  /** A numbered list's scheme, and the outermost numbered list it is in, whose numbering it shares. */
  numbered: {
    scheme: NumberingScheme;
    explicitScheme: boolean;
    outer: NodeJSON;
    custom?: CustomListNumbering;
  } | null;
  /** How many lists it is in, 0 for an outermost one. */
  nesting: number;
  /**
   * The level its outermost list says it starts at, 0 included, or null when it says none: a
   * Note imported before lists kept their level (#1419) has none, though its file's list may
   * start deeper.
   */
  startLevel: number | null;
}

export function listPlaceOf(node: NodeJSON, parent: ListPlace | null): ListPlace {
  const ordered = node.type === "orderedList";
  const raw = node.attrs?.startLevel;
  const named = raw === null || raw === undefined || raw === "" ? Number.NaN : Number(raw);
  const startLevel = itemLevel(0, named || 0);
  const depth = parent ? Math.min(parent.depth + 1, 8) : startLevel;
  const outer = ordered && parent?.numbered ? parent.numbered : null;
  const scheme = node.attrs?.numbering;
  const explicitScheme = isNumberingScheme(scheme);
  const custom = parseCustomListNumbering(node.attrs?.[CUSTOM_NUMBERING_ATTRIBUTE]);
  return {
    list: node,
    ordered,
    depth,
    level: ordered && parent?.numbered ? Math.min(parent.level + 1, 8) : startLevel,
    numbered:
      outer ??
      (ordered
        ? {
            scheme: explicitScheme ? scheme : "default",
            explicitScheme,
            outer: node,
            ...(custom && { custom }),
          }
        : null),
    nesting: parent ? parent.nesting + 1 : 0,
    startLevel: parent ? parent.startLevel : Number.isInteger(named) ? startLevel : null,
  };
}

/**
 * Whether `now` keeps the file's numbering (`was`): a list with neither `numbering` nor
 * `customNumbering` (as a Note imported before custom lists existed has) means "as the file has
 * it", while a chosen style (`explicitScheme`, including "default") must match the file's own.
 */
export function sameNumbering(now: ListPlace, was: ListPlace): boolean {
  if (!now.ordered || !was.ordered) return now.ordered === was.ordered;
  const nowN = now.numbered;
  const wasN = was.numbered;
  if (!nowN || !wasN) return !nowN && !wasN;
  if (nowN.custom) return sameCustomNumbering(nowN.custom, wasN.custom);
  if (!nowN.explicitScheme) return true;
  return !wasN.custom && nowN.scheme === wasN.scheme;
}

export const sameList = (now: ListPlace | null, was: ListPlace | null): boolean =>
  (now === null && was === null) ||
  (now !== null &&
    was !== null &&
    now.ordered === was.ordered &&
    now.nesting === was.nesting &&
    (now.startLevel === null || now.startLevel === (was.startLevel ?? 0)) &&
    sameNumbering(now, was));
