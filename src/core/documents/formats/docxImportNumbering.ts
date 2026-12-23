/**
 * Word list numbering as the Mind import reads it: keeps main's list-membership and nesting rules
 * so Notes stored before stay byte-equal on export (#746, tests/core/wordStoredNotes.test.ts),
 * while carrying legal numbering (`w:isLgl`), ancestor counters, and custom Word level definitions
 * for #1037.
 */
import type { CustomListLevel } from "../../../shared/customNumbering";
import { type NumberingScheme, schemeOfWordLevels, wordLevel } from "../../../shared/numbering";
import { headingLevelOf } from "./docxStyles";
import type { WordStyleTable } from "./wordStyleTable";
import { child, elements, onOff, type XmlElement } from "./xml";

export interface ImportParagraphStyle {
  level: number | null;
  numId: string | null;
  ilvl: number | null;
}

export interface ImportStyles {
  table: WordStyleTable;
  paragraph: Map<string, ImportParagraphStyle>;
  /** The style of a paragraph that names none. */
  defaultId: string | null;
}

export interface ImportListLevel {
  format: string;
  start: number;
  text: string;
  legal?: boolean;
}

export interface ImportNumbering {
  abstracts: Map<string, Map<number, ImportListLevel>>;
  nums: Map<string, { abstract: string; overrides: Map<number, Partial<ImportListLevel>> }>;
}

export interface ImportListInfo {
  abstract: string;
  numId: string;
  level: number;
  ordered: boolean;
  number: number;
  numbers: number[];
}

export function readImportStyles(table: WordStyleTable): ImportStyles {
  const paragraph = new Map<string, ImportParagraphStyle>();
  for (const style of table.styles) {
    if (style.type !== "paragraph") continue;
    const numPr = child(child(style.element, "w:pPr") ?? style.element, "w:numPr");
    const ilvl = numPr && child(numPr, "w:ilvl")?.attrs["w:val"];
    paragraph.set(style.id, {
      level: headingLevelOf(style.element),
      numId: (numPr && child(numPr, "w:numId")?.attrs["w:val"]) ?? null,
      ilvl: ilvl === undefined || ilvl === null ? null : Number(ilvl),
    });
  }
  return { table, paragraph, defaultId: table.defaultOf("paragraph") };
}

const styleChain = (styles: ImportStyles, id: string | null): ImportParagraphStyle[] =>
  styles.table.chain("paragraph", id).flatMap((style) => styles.paragraph.get(style.id) ?? []);

function readLevel(lvl: XmlElement): Partial<ImportListLevel> {
  const format = child(lvl, "w:numFmt")?.attrs["w:val"];
  const start = child(lvl, "w:start")?.attrs["w:val"];
  const text = child(lvl, "w:lvlText")?.attrs["w:val"];
  const legal = onOff(child(lvl, "w:isLgl"));
  return {
    ...(format !== undefined && { format }),
    ...(text !== undefined && { text }),
    ...(start !== undefined && Number.isFinite(Number(start)) && { start: Number(start) }),
    ...(legal && { legal: true }),
  };
}

export function readImportNumbering(
  root: XmlElement | undefined,
  styles: ImportStyles,
): ImportNumbering {
  const abstracts = new Map<string, Map<number, ImportListLevel>>();
  const nums: ImportNumbering["nums"] = new Map();
  const styleLinks = new Map<string, string>();
  for (const element of root ? elements(root) : []) {
    if (element.name === "w:abstractNum") {
      const id = element.attrs["w:abstractNumId"];
      if (id === undefined) continue;
      const levels = new Map<number, ImportListLevel>();
      for (const lvl of elements(element).filter((each) => each.name === "w:lvl")) {
        const level = readLevel(lvl);
        levels.set(Number(lvl.attrs["w:ilvl"] ?? 0), {
          format: level.format ?? "decimal",
          start: level.start ?? 1,
          text: level.text ?? "",
          ...(level.legal && { legal: true }),
        });
      }
      abstracts.set(id, levels);
      const link = child(element, "w:numStyleLink")?.attrs["w:val"];
      if (link) styleLinks.set(id, link);
    } else if (element.name === "w:num") {
      const id = element.attrs["w:numId"];
      const abstract = child(element, "w:abstractNumId")?.attrs["w:val"];
      if (id === undefined || abstract === undefined) continue;
      const overrides = new Map<number, Partial<ImportListLevel>>();
      for (const override of elements(element).filter((each) => each.name === "w:lvlOverride")) {
        const lvl = child(override, "w:lvl");
        const start = child(override, "w:startOverride")?.attrs["w:val"];
        overrides.set(Number(override.attrs["w:ilvl"] ?? 0), {
          ...(lvl ? readLevel(lvl) : {}),
          ...(start !== undefined && Number.isFinite(Number(start)) && { start: Number(start) }),
        });
      }
      nums.set(id, { abstract, overrides });
    }
  }
  for (const [abstract, styleId] of styleLinks) {
    const numId = styleChain(styles, styleId).find((style) => style.numId)?.numId;
    const linked = numId ? nums.get(numId)?.abstract : undefined;
    const levels = linked ? abstracts.get(linked) : undefined;
    if (levels && (abstracts.get(abstract)?.size ?? 0) === 0) abstracts.set(abstract, levels);
  }
  return { abstracts, nums };
}

export class ImportListTracker {
  private readonly counters = new Map<string, number[]>();
  private readonly numIdsSeen = new Set<string>();

  constructor(
    private readonly numbering: ImportNumbering,
    private readonly styles: ImportStyles,
  ) {}

  listOf(
    styleId: string | null,
    pPr: XmlElement | undefined,
    asHeading: boolean,
  ): ImportListInfo | null {
    const own = pPr && child(pPr, "w:numPr");
    const chain = styleChain(this.styles, styleId);
    const numId =
      (own && child(own, "w:numId")?.attrs["w:val"]) ??
      chain.find((style) => style.numId !== null)?.numId ??
      null;
    if (numId === null || numId === "0") return null;
    const ownLevel = own && child(own, "w:ilvl")?.attrs["w:val"];
    const level = Math.min(
      8,
      Math.max(
        0,
        ownLevel !== undefined && ownLevel !== null
          ? Number(ownLevel)
          : (chain.find((style) => style.ilvl !== null)?.ilvl ?? 0),
      ),
    );
    const num = this.numbering.nums.get(numId);
    if (!num) return null;
    const base = this.numbering.abstracts.get(num.abstract)?.get(level);
    const override = num.overrides.get(level);
    const format = override?.format ?? base?.format ?? "decimal";
    if (format === "none" && !asHeading) return null;

    const start = (at: number) =>
      num.overrides.get(at)?.start ??
      this.numbering.abstracts.get(num.abstract)?.get(at)?.start ??
      1;
    let counters = this.counters.get(num.abstract);
    if (!counters) {
      counters = Array.from({ length: 9 }, (_, at) => start(at) - 1);
      this.counters.set(num.abstract, counters);
    }
    if (!this.numIdsSeen.has(numId)) {
      this.numIdsSeen.add(numId);
      for (const [at, value] of num.overrides) {
        if (value.start !== undefined) counters[at] = value.start - 1;
      }
    }
    counters[level] = (counters[level] ?? 0) + 1;
    for (let deeper = level + 1; deeper < 9; deeper++) counters[deeper] = start(deeper) - 1;
    if (asHeading) return null;
    return {
      abstract: num.abstract,
      numId,
      level,
      ordered: format !== "bullet",
      number: counters[level] ?? 1,
      numbers: counters.slice(0, level + 1),
    };
  }

  schemeOf(
    numId: string,
    used: readonly number[],
    own: readonly number[],
  ): { scheme: NumberingScheme; startLevel: number } | null {
    const num = this.numbering.nums.get(numId);
    const base = num ? this.numbering.abstracts.get(num.abstract) : undefined;
    const levels = new Map<number, { format: string; text: string }>();
    for (let level = 0; level <= Math.max(...used); level++) {
      const override = num?.overrides.get(level);
      const defined = base?.get(level);
      levels.set(level, {
        format: override?.format ?? defined?.format ?? "decimal",
        text: override?.text ?? defined?.text ?? "",
      });
    }
    return schemeOfWordLevels(levels, used, own);
  }

  customLevelsOf(numId: string, used: readonly number[]): CustomListLevel[] | null {
    const num = this.numbering.nums.get(numId);
    if (!num) return null;
    const abstract = this.numbering.abstracts.get(num.abstract);
    const definedKeys = [
      ...(abstract ? [...abstract.keys()] : []),
      ...[...num.overrides.entries()]
        .filter(([, value]) => value.format !== undefined || value.text !== undefined)
        .map(([at]) => at),
    ];
    if (definedKeys.length === 0) return null;
    const highest = Math.min(8, Math.max(...definedKeys));
    const levels: CustomListLevel[] = [];
    for (let at = 0; at <= highest; at++) {
      const override = num.overrides.get(at);
      const base = abstract?.get(at);
      if (!base && (!override || (override.format === undefined && override.text === undefined))) {
        const fallback = wordLevel("default", at, at);
        levels.push({ format: fallback.format, text: fallback.text });
        continue;
      }
      const legal = override?.legal ?? base?.legal;
      levels.push({
        format: override?.format ?? base?.format ?? "decimal",
        text: override?.text ?? base?.text ?? "",
        ...(legal && { legal: true as const }),
      });
    }
    const hasLabel = used.some((at) => {
      const lvl = levels[at];
      return lvl && lvl.format !== "none" && lvl.format !== "bullet" && lvl.text.trim() !== "";
    });
    return hasLabel ? levels : null;
  }
}
