import type { CustomListLevel, CustomListNumbering } from "../../shared/customNumbering";
import { NUMBERING_SCHEMES, type NumberingScheme, wordLevel } from "../../shared/numbering";
import { escapeXml, W_NAMESPACE, XML_DECLARATION } from "./wordml";

/** One level of a list, or of a quote, indents this much (half an inch). */
export const INDENT = 720;
/** A list item's number or bullet hangs this far left of its text. */
export const HANGING = 360;

export type ListKind = "bullet" | NumberingScheme;

export interface List {
  kind: ListKind;
  /** Where its items sit in Word's levels, from 0: how deep the list is. */
  level: number;
  start: number;
  /**
   * The level of its scheme its items draw from, when it isn't their Word level: a numbered list
   * under a bullet starts its own numbering a level in, and draws the scheme's first format there
   * (#1419).
   */
  from?: number;
  /** The list whose definition it is an instance of, when it is nested in it. */
  of?: number;
  /** Word level definitions for a list no built-in scheme writes (#1037). */
  custom?: CustomListNumbering;
}

const BULLETS = ["•", "◦", "▪"];

/** One `w:lvl` element, in ECMA-376 CT_Lvl child order (start, numFmt, isLgl, lvlText, lvlJc, pPr). */
export function listLevelXml(
  level: number,
  format: string,
  text: string,
  start = 1,
  legal?: boolean,
): string {
  return `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${escapeXml(format)}"/>${legal ? "<w:isLgl/>" : ""}<w:lvlText w:val="${escapeXml(text)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${INDENT * (level + 1)}" w:hanging="${HANGING}"/></w:pPr></w:lvl>`;
}

/**
 * A list definition (`w:abstractNum`) of bullets, or of numbers in a scheme (or custom Word
 * levels), each level as it draws: `shift` levels down the scheme's first format, for a list that
 * starts its numbering deeper than its scheme's first level.
 */
export function listDefinition(
  id: number,
  kind: ListKind,
  shift = 0,
  custom?: readonly CustomListLevel[],
): string {
  let levels = "";
  let multilevel = kind === "outline";
  for (let level = 0; level < 9; level++) {
    const customLevel = custom?.[level];
    const { format, text, legal } = customLevel
      ? customLevel
      : kind === "bullet"
        ? { format: "bullet", text: BULLETS[level % 3] ?? "•", legal: undefined }
        : { ...wordLevel(kind, Math.max(level - shift, 0), level), legal: undefined };
    if (customLevel && /%[1-9].*%[1-9]/.test(text)) multilevel = true;
    levels += listLevelXml(level, format, text, 1, legal);
  }
  const type = multilevel ? "multilevel" : "hybridMultilevel";
  return `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="${type}"/>${levels}</w:abstractNum>`;
}

/**
 * A list (`w:num`) of a definition: an ordered one starts at its own number,
 * rather than going on from the last list of the same definition.
 */
export function listInstance(
  numId: number,
  definition: number,
  list: List,
  overrideLevel?: string,
): string {
  if (list.kind === "bullet") {
    return `<w:num w:numId="${numId}"><w:abstractNumId w:val="${definition}"/></w:num>`;
  }
  const ancestors = (list.custom?.ancestors ?? [])
    .slice(0, list.level)
    .map(
      (value, at) =>
        `<w:lvlOverride w:ilvl="${at}"><w:startOverride w:val="${value}"/></w:lvlOverride>`,
    )
    .join("");
  return `<w:num w:numId="${numId}"><w:abstractNumId w:val="${definition}"/>${ancestors}<w:lvlOverride w:ilvl="${list.level}"><w:startOverride w:val="${list.start}"/>${overrideLevel ?? ""}</w:lvlOverride></w:num>`;
}

export function numberingPart(lists: readonly List[]): string {
  const kinds: ListKind[] = ["bullet", ...NUMBERING_SCHEMES];
  // LibreOffice treats instances of one definition as one list, so a list that starts deeper,
  // which draws the levels above it ("1.1."), counts them on from the list before: it gets its own.
  const definitions = kinds.map((kind, id) => listDefinition(id, kind));
  const definitionOf: number[] = [];
  const instances = lists.map((list, index) => {
    const nested = list.of === undefined ? undefined : definitionOf[list.of - 1];
    const own =
      nested === undefined &&
      list.kind !== "bullet" &&
      (list.level > 0 || list.custom !== undefined);
    const definition = nested ?? (own ? definitions.length : kinds.indexOf(list.kind));
    if (own) {
      definitions.push(
        listDefinition(
          definition,
          list.kind,
          list.level - (list.from ?? list.level),
          list.custom?.levels,
        ),
      );
    }
    definitionOf.push(definition);
    return listInstance(index + 1, definition, list);
  });
  return `${XML_DECLARATION}<w:numbering xmlns:w="${W_NAMESPACE}">${definitions.join("")}${instances.join("")}</w:numbering>`;
}
