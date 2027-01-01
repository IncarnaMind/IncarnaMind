import { WORD_ATOM_NODE, WORD_BLOCK_NODE } from "../core/api";
import { readWordAtom } from "./wordFiles";

export const UNREAD_KINDS = [
  "page",
  "hiddenSheet",
  "chartSheet",
  "sheet",
  "damagedSheet",
  "rows",
  "unworkedFormula",
  "header",
  "footer",
  "slideFooter",
  "textBox",
  "control",
  "table",
  "chart",
  "diagram",
  "change",
  "equation",
  "field",
  "footnote",
  "endnote",
  "hiddenText",
  "cellNote",
] as const;

export type UnreadPlaceKind = (typeof UNREAD_KINDS)[number];

export const isUnreadKind = (value: unknown): value is UnreadPlaceKind =>
  (UNREAD_KINDS as readonly unknown[]).includes(value);

/**
 * Whether a place leaves a check short of all it was given. A note on a cell is named and doesn't:
 * most are remarks between colleagues, as a Word file's comments are, which aren't named (#5099).
 */
export const leavesCheckShort = ({ kind }: { kind: UnreadPlaceKind }): boolean =>
  kind !== "cellNote";

/** Fields that show what the writer put in, not a number, a date or a reference Word fills in. */
const WRITTEN_FIELDS: ReadonlySet<string> = new Set([
  "=",
  "DOCPROPERTY",
  "DOCVARIABLE",
  "FILLIN",
  "FORMTEXT",
  "IF",
  "MERGEFIELD",
  "QUOTE",
]);

const CLOSED: Partial<Record<string, UnreadPlaceKind>> = {
  textBox: "textBox",
  shape: "textBox",
  control: "control",
  table: "table",
  chart: "chart",
  smartArt: "diagram",
  equation: "equation",
  insertion: "change",
  footnote: "footnote",
  endnote: "endnote",
  hidden: "hiddenText",
};

/** What a node whose words stand closed to checks is called; null for any other. */
export function unreadKindOf(
  name: string,
  attributes: Record<string, unknown>,
): UnreadPlaceKind | null {
  if (name === "inlineMath" || name === "blockMath")
    return typeof attributes.latex === "string" && attributes.latex.trim() ? "equation" : null;
  if (name !== WORD_ATOM_NODE && name !== WORD_BLOCK_NODE) return null;
  const { kind, info } = readWordAtom(attributes);
  if (info?.field === "TOC") return null;
  if (kind === "field") return WRITTEN_FIELDS.has(info?.field ?? "") ? "field" : null;
  return CLOSED[kind] ?? null;
}
