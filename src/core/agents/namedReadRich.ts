/**
 * Shared rich-content readers for named Note reads (`namedNote`), reusing the whole-Note
 * readers (`mindText.ts`, `exports/markdown.ts`, `exports/chartWall.ts`, `checkRecord/wallWording.ts`)
 * so Document chips, inline and floating Word pictures, comparison tables, and standalone charts
 * match the whole-Note read without a second writer (#4936).
 */
import * as Y from "yjs";
import { readChart } from "../../shared/charts";
import { comparisonNameOf } from "../../shared/comparisons";
import { translate } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import { escapeTableCell } from "../../shared/markdownTables";
import { readWordAtom, wordAtomText } from "../../shared/wordFiles";
import { escapeEmphasis } from "../answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  WORD_ATOM_NODE,
} from "../api";
import { sourceTableWalledFolder } from "../checkRecord/analysisWall";
import type { WallGate } from "../checkRecord/wallGate";
import {
  type WallWording,
  withheldChipText,
  withheldComparisonRowName,
} from "../checkRecord/wallWording";
import { escapeNames } from "../edits/prompt";
import { withholdWalledTextFigures } from "../exports/chartWall";
import { exportLabels } from "../exports/labels";
import { agentImageMarkdown, renderMarkdown } from "../exports/markdown";
import type { Language } from "../language";
import {
  type Footnote,
  readChartBlock,
  readComparisonTable,
  readImage,
  tableInMind,
} from "../mindText";
import { textBlocksOf } from "../proposals/write";

export type AgentWallContext = WallWording & { gate: WallGate };

export interface InlineNodeShown {
  /** Text emitted in `namedNote` (with emphasis escapes applied for plain-text nodes). */
  text: string;
  /** True for pictures and withheld chips, which a rewrite never removes when omitted. */
  keep: boolean;
  kind: "chip" | "withheld-chip" | "image" | "floating-picture";
}

/**
 * Text shown for a Document chip, inline Word picture, or floating Word picture in a named read
 * and when matching quoted `replaces` (#4936). Returns null for any other node.
 */
export function inlineNodeShown(
  node: Y.XmlElement,
  options: {
    wallWriting?: AgentWallContext | null;
    inTable?: boolean;
    /** Raw unescaped text (for `readBlock` / `heldWords`); default applies emphasis escapes. */
    raw?: boolean;
  } = {},
): InlineNodeShown | null {
  const { wallWriting, inTable = false, raw = false } = options;
  if (node.nodeName === DOCUMENT_CHIP_NODE) {
    const withheld = wallWriting ? withheldChipText(node, wallWriting.gate, wallWriting) : null;
    if (withheld !== null) {
      return { text: raw ? withheld : escapeEmphasis(withheld), keep: true, kind: "withheld-chip" };
    }
    const name = node.getAttribute("name");
    if (typeof name !== "string" || name === "") return null;
    return { text: raw ? name : escapeEmphasis(name), keep: false, kind: "chip" };
  }
  if (node.nodeName === "image") {
    const text = agentImageMarkdown(readImage(node), inTable);
    return text === "" ? null : { text, keep: true, kind: "image" };
  }
  if (node.nodeName === WORD_ATOM_NODE) {
    const atom = readWordAtom(node.getAttributes() as Record<string, unknown>);
    if (atom.kind !== "picture") return null;
    const text = wordAtomText(atom);
    return text === ""
      ? null
      : { text: raw ? text : escapeEmphasis(text), keep: true, kind: "floating-picture" };
  }
  return null;
}

/** The outermost enclosing comparison table an element is in; null when it is in none. */
export function enclosingComparison(element: Y.XmlElement): Y.XmlElement | null {
  let found: Y.XmlElement | null = null;
  for (let at: unknown = element.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === COMPARISON_TABLE_NODE) found = at;
  }
  return found;
}

/**
 * Renders a `comparisonTable` as a Markdown pipe table using `readComparisonTable` from
 * `mindText.ts`, keeping its localized Document header, Question headers, wall-gated row names,
 * and each cell's `¶N` paragraph lines (#4936).
 */
export function namedComparisonTable<P>(
  table: Y.XmlElement,
  byId: ReadonlyMap<string, P>,
  line: (paragraph: P) => string,
  options: {
    wallWriting?: AgentWallContext | null;
    comparisonText?: Translate;
    footnote?: (attributes: Record<string, unknown>) => Footnote;
  },
): string {
  const say: Translate = options.comparisonText ?? ((key, params) => translate("en", key, params));
  const wall = options.wallWriting ?? null;
  const reading = readComparisonTable(table, {
    includeQuestions: false,
    trimBeforeCitation: true,
    footnote: options.footnote ?? (() => ({ source: "", unverified: false })),
    comparisonText: say,
    ...(wall && {
      comparisonRowName: (id) => withheldComparisonRowName(id, wall.gate, wall),
    }),
  });
  const rowElements = table
    .toArray()
    .filter(
      (child): child is Y.XmlElement =>
        child instanceof Y.XmlElement && child.nodeName === COMPARISON_ROW_NODE,
    );
  const headerCells = [
    escapeTableCell(say("comparison.document")),
    ...reading.questions.map((q) => escapeTableCell(comparisonNameOf(q))),
  ];
  const lines = [
    `| ${headerCells.join(" | ")} |`,
    `| ${Array(headerCells.length).fill("---").join(" | ")} |`,
  ];
  for (let r = 0; r < reading.rows.length; r++) {
    const row = reading.rows[r];
    const rowEl = rowElements[r];
    if (!row) continue;
    const cellElements = new Map<string, Y.XmlElement>();
    for (const child of rowEl?.toArray() ?? []) {
      if (child instanceof Y.XmlElement && child.nodeName === COMPARISON_CELL_NODE) {
        const qId = child.getAttribute("questionId");
        if (typeof qId === "string") cellElements.set(qId, child);
      }
    }
    const cells = [escapeTableCell(escapeNames(row.name))];
    for (let c = 0; c < reading.questions.length; c++) {
      const question = reading.questions[c];
      const cell = row.cells[c];
      if (!question || !cell) {
        cells.push("");
        continue;
      }
      if (cell.kind === "answer") {
        const cellEl = cellElements.get(question.id);
        const cellLines: string[] = [];
        for (const { element } of cellEl ? textBlocksOf(cellEl) : []) {
          const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
          const paragraph = typeof id === "string" ? byId.get(id) : undefined;
          if (paragraph !== undefined) cellLines.push(line(paragraph));
        }
        if (cell.failure) cellLines.push(escapeNames(cell.failure));
        cells.push(escapeTableCell(cellLines.join(" ")));
      } else if (cell.kind === "words") {
        cells.push(escapeTableCell(escapeNames(cell.text)));
      } else {
        cells.push("");
      }
    }
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

const rootFragment = (element: Y.XmlElement): Y.XmlFragment | null => {
  for (let at: unknown = element.parent; at; at = (at as Y.XmlElement).parent) {
    if (at instanceof Y.XmlFragment) return at;
  }
  return null;
};

/** Whether a chart Block is standalone (no source table in the Note) or drawn from a walled table. */
export function isStandaloneOrWalledChart(
  element: Y.XmlElement,
  wallWriting?: AgentWallContext | null,
): { standalone: boolean; walled: boolean; title: string } {
  if (element.nodeName !== CHART_NODE) return { standalone: false, walled: false, title: "" };
  const chart = readChart(element.getAttributes() as Record<string, unknown>);
  const fragment = rootFragment(element);
  const walled =
    wallWriting != null && sourceTableWalledFolder(chart, wallWriting.gate, fragment) !== null;
  const standalone = walled || !tableInMind(element, chart.source);
  return { standalone, walled, title: walled ? "" : chart.title };
}

/**
 * Renders a `chart` Block for `namedNote` via `readChartBlock`, `withholdWalledTextFigures`, and
 * `renderMarkdown` (`agent: true`, `inlineChartSources: true`). Standalone charts join their table,
 * fence, and sources with single newlines so they stay one `NamedUnit` under their `¶N` (#4936).
 */
export function namedChartBlock(
  element: Y.XmlElement,
  options: {
    wallWriting?: AgentWallContext | null;
    language?: Language;
    footnote?: (attributes: Record<string, unknown>) => Footnote;
  },
): string {
  const fragment = rootFragment(element);
  const block = readChartBlock(element, {
    includeQuestions: false,
    trimBeforeCitation: true,
    footnote: options.footnote ?? (() => ({ source: "", unverified: false })),
  });
  const gated = options.wallWriting
    ? withholdWalledTextFigures([block], options.wallWriting, true, element.doc, fragment)
    : [block];
  const rendered = renderMarkdown("", gated, exportLabels(options.language ?? "en"), {
    agent: true,
    inlineChartSources: true,
  }).text.trim();
  const compact = rendered.replace(/\n\n+/g, "\n");
  return escapeNames(compact);
}

/** Inline reader callback bound to `wallWriting` and table-cell escaping. */
export const inlineReaderFor =
  (wallWriting: AgentWallContext | null | undefined, inTable: boolean) => (node: Y.XmlElement) =>
    inlineNodeShown(node, { wallWriting, inTable });

/** Emits top-level comparison tables that hold no named cell paragraphs (e.g. all pending). */
export function unemittedComparisonEntries<P>(
  tops: ReadonlyMap<Y.XmlElement | Y.XmlText | Y.XmlHook, number>,
  emitted: Set<Y.XmlElement>,
  byId: ReadonlyMap<string, P>,
  line: (paragraph: P) => string,
  options: {
    wallWriting?: AgentWallContext | null;
    comparisonText?: Translate;
    footnote?: (attributes: Record<string, unknown>) => Footnote;
    skip(block: Y.XmlElement): boolean;
  },
): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  for (const [block, at] of tops) {
    if (!(block instanceof Y.XmlElement) || block.nodeName !== COMPARISON_TABLE_NODE) continue;
    if (emitted.has(block) || options.skip(block)) continue;
    emitted.add(block);
    const rendered = namedComparisonTable(block, byId, line, options);
    if (rendered !== "") out.push({ at, text: rendered });
  }
  return out;
}
