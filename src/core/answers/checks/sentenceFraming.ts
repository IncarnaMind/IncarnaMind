import type * as Y from "yjs";
import type { JudgedWith } from "../../api";
import {
  type SectionsRead,
  sectionsRead,
  sentenceContext,
  type TableLayouts,
  wholeLayouts,
} from "./figureOccurrences";
import type { LineContext } from "./lineContext";
import { joinsQuotation, namesPaper } from "./saidOfSources";

/** Deduplicable structural frame shared by sentences under the same heading, lead-in, or table row (#3973, #4873). */
export interface SentenceFrame {
  heading?: string;
  opening?: string;
  above?: string;
  table?: string;
  headers?: string;
  /** Of a file's table that marks no headings: its first row, which may be them (#3318). */
  firstRow?: string;
  rowLine?: string;
  /** Opening paragraph of a long section when the section continues from an earlier list. */
  sectionOpening?: string;
  /** Note directly under the table. */
  tableNote?: string;
  /** Footnote or marker note attached to this sentence. */
  notes?: string;
  /** Slide number in `slides` for a verified presentation deck (#3455). */
  slide?: number;
}

/** Two-part framing digests of one sentence (`frame` + optional `opening`, plus legacy `framing`, #4873). */
export interface SentenceFramingParts {
  readonly legacy: string;
  readonly frame: string;
  readonly opening: string;
  readonly scopes: readonly string[];
}

interface FramingRead {
  layouts: TableLayouts;
  sections: SectionsRead;
  digests: Map<string, string>;
}

/** Builds the cached two-part framing reader for one Note (#3986, #4873). */
export function createFramingPartsReader(
  title: string,
  titlePart: string,
  fingerprint: (input: { claim: string; context: string }) => string,
): (element: Y.XmlElement) => SentenceFramingParts {
  const read: FramingRead = {
    layouts: wholeLayouts(),
    sections: sectionsRead(false),
    digests: new Map(),
  };
  const known = new Map<Y.XmlElement, SentenceFramingParts>();
  const digest = (claim: string, context: string): string => {
    const key = `${claim}\u0000${context}`;
    let hit = read.digests.get(key);
    if (hit === undefined) {
      hit = fingerprint({ claim, context });
      read.digests.set(key, hit);
    }
    return hit;
  };
  return (element) => {
    let parts = known.get(element);
    if (parts !== undefined) return parts;
    const {
      frame = {},
      openingScopes = [],
      mergedAbove = "",
      row = "",
      column = "",
    } = sentenceContext(element, read.layouts, true, title, read.sections);
    const legacyCtx = JSON.stringify([
      titlePart,
      frame.heading ?? "",
      mergedAbove,
      frame.table ?? "",
      frame.headers ?? "",
      frame.rowLine ?? "",
      row,
      column,
    ]).normalize("NFC");
    const frameCtx = JSON.stringify([
      titlePart,
      frame.heading ?? "",
      frame.above ?? "",
      frame.table ?? "",
      frame.headers ?? "",
      frame.rowLine ?? "",
      row,
      column,
    ]).normalize("NFC");
    parts = {
      legacy: digest("framing:v1", legacyCtx),
      frame: digest("framing:v2", frameCtx),
      opening: digest("opening:v1", (frame.opening ?? "").normalize("NFC")),
      scopes: openingScopes,
    };
    known.set(element, parts);
    return parts;
  };
}

/** Computes only the framing kinds recorded on `recorded` (`framing`, `frame`, `opening`) for `element`. */
export function framingNowFor(
  recorded: JudgedWith | undefined,
  element: Y.XmlElement,
  reader: (element: Y.XmlElement) => SentenceFramingParts,
): JudgedWith {
  if (
    !recorded ||
    (recorded.framing === undefined &&
      recorded.frame === undefined &&
      recorded.opening === undefined)
  ) {
    return {};
  }
  const parts = reader(element);
  return {
    ...(recorded.framing !== undefined && { framing: parts.legacy }),
    ...(recorded.frame !== undefined && { frame: parts.frame }),
    ...(recorded.opening !== undefined && { opening: parts.opening }),
  };
}

export const frameKeyOf = (frame: SentenceFrame | undefined): string =>
  frame
    ? JSON.stringify([
        frame.heading ?? "",
        frame.opening ?? "",
        frame.above ?? "",
        frame.table ?? "",
        frame.headers ?? frame.firstRow ?? "",
        frame.rowLine ?? "",
        frame.sectionOpening ?? "",
        frame.tableNote ?? "",
        frame.notes ?? "",
        frame.slide ?? "",
      ])
    : "";

export interface BesideHolds {
  /** A line is a total its rows don't add up to (#2994). */
  sums?: boolean;
  /** A line's figure is worked out from others in its table (#5150). */
  workings?: boolean;
  /** A line names a clause of its own text (#5090). */
  clauses?: boolean;
  /** A line cites an entry of its own text's reference list by its number (#5143). */
  numbers?: boolean;
  /** A line says which paper reported something, by author and year or by number (#5143). */
  papers?: boolean;
  /** A line quotes words with some left out between them (#5143). */
  joined?: boolean;
  /** A line is of a table whose first row may be its headings (#3318). */
  firstRow?: boolean;
  /** A line is a cell chosen from a list (#5137). */
  lists?: boolean;
  /** A line links to a web page saved among the Documents (#5152). */
  links?: boolean;
}

/** What any of these lines say or are given beside their words, which a check's rules then speak of. */
export const besideHolds = <L extends { text: string }>(
  lines: readonly L[],
  contextOf: (line: L) => LineContext,
  inScope?: ReadonlySet<string>,
): BesideHolds => {
  const given = lines.map(contextOf);
  const numbers = given.some((each) => each.numbers);
  return {
    ...(given.some(({ sums }) => sums?.gaps) && { sums: true }),
    ...(given.some(({ sums }) => sums?.workings) && { workings: true }),
    ...(given.some(({ clauses }) => clauses) && { clauses: true }),
    ...(numbers && { numbers: true }),
    ...((numbers || lines.some(({ text }) => namesPaper(text))) && { papers: true }),
    ...(lines.some(({ text }) => joinsQuotation(text)) && { joined: true }),
    ...(given.some(({ frame }) => frame?.firstRow) && { firstRow: true }),
    ...(given.some(({ takesOnly }) => takesOnly) && { lists: true }),
    ...(given.some(({ links }) => links?.some(({ documentId }) => inScope?.has(documentId))) && {
      links: true,
    }),
  };
};

export const contextKeyOf = (ctx: LineContext): string => {
  const structural = ctx.frame
    ? JSON.stringify([
        ctx.frame.heading ?? "",
        ctx.frame.above ?? "",
        ctx.frame.table ?? "",
        ctx.frame.headers ?? ctx.frame.firstRow ?? "",
        ctx.frame.rowLine ?? "",
        ctx.frame.tableNote ?? "",
        ctx.frame.notes ?? "",
        ctx.frame.slide ?? "",
      ])
    : "";
  const opening = ctx.frame?.opening ?? "";
  const hasStructural =
    structural !== "" ||
    ctx.sectionOpening !== undefined ||
    ctx.cell !== undefined ||
    ctx.row !== undefined ||
    ctx.column !== undefined ||
    ctx.sums?.gaps !== undefined ||
    ctx.sums?.workings !== undefined ||
    ctx.clauses !== undefined ||
    ctx.numbers !== undefined ||
    ctx.links !== undefined;
  if (!hasStructural && opening === "") return "";
  const structuralKey = hasStructural
    ? JSON.stringify([
        structural,
        ctx.cell ?? "",
        ctx.row ?? "",
        ctx.column ?? "",
        ...(ctx.sums?.gaps ?? []),
        ...(ctx.sums?.workings ?? []),
        ...(ctx.clauses ?? []),
        ...(ctx.numbers ?? []),
        ...(ctx.links ?? []).map(({ on, documentId }) => `${on}\n${documentId}`),
        ...(ctx.sectionOpening ? [ctx.sectionOpening.text] : []),
      ])
    : "";
  return JSON.stringify([structuralKey, opening]);
};

export function splitContextKey(key: string): { structural: string; opening: string } {
  if (key === "") return { structural: "", opening: "" };
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { structural: parsed[0], opening: parsed[1] };
    }
  } catch {
    // Legacy single-string key.
  }
  return { structural: key, opening: "" };
}
