/**
 * Calculated figures in an export (#439, ADR-0021): each one's shown text, then how it was worked
 * out. In Numbered that is a note, numbered with the Citations and footnotes; in a citation style,
 * its inputs' cluster in that style, "calculated from (Acme Corp., 2025, p. 4)", whose Documents
 * the Bibliography lists (./citations).
 */
import * as Y from "yjs";
import {
  figureShownText,
  isWorkbookTextFigure,
  readCalculatedFigureAttributes,
} from "../../shared/calculatedFigures";
import { calculatedSources, labelledCitations } from "../../shared/figureRuns";
import { formulaText } from "../../shared/formula";
import {
  CALCULATED_FIGURE_NODE,
  type CalculatedFigureAttributes,
  CITATION_NODE,
  type CitationAttributes,
  DOCUMENT_CHIP_NODE,
  type StyledRun,
} from "../api";
import { gateCitation, isWallBlocked, type WallGate } from "../checkRecord/wallGate";
import { withheldChipText } from "../checkRecord/wallWording";
import {
  citedWork,
  type FigureSource,
  type Footnote,
  type Inline,
  NO_MARKS,
  type ReadOptions,
} from "../mindText";
import type { ExportLabels, FigureNoteSource, FigureWorked } from "./labels";

export type FigureInline = Extract<Inline, { kind: "figure" }>;

/** What writing a figure needs: the footnote a Citation has in this export, and its words. */
export interface FigureWriting {
  footnote: ReadOptions["footnote"];
  labels: ExportLabels;
  gate?: WallGate;
  withheldLabel?: (folder: string) => string;
  deletedLabel?: string;
  partsSeparator?: string;
}

/** Withheld labels for a figure whose inputs draw on any walled Document; null when visible (#4059). */
export function figureWithheldText(
  figure: FigureInline,
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
): string | null {
  const { gate, withheldLabel } = writing;
  if (!gate || gate.seesAllDocuments || !withheldLabel) return null;
  const folders = new Set<string>();
  let blocked = false;
  const check = (citation: Parameters<typeof gateCitation>[0] | null | undefined) => {
    if (!citation) return;
    const gated = gateCitation(citation, gate);
    if (gated.ownBlocked) {
      blocked = true;
      folders.add(gated.own.walledFolder ?? "");
    }
    for (const id of citation.verdictDocuments ?? []) {
      const ref = gate.checkId(id);
      if (isWallBlocked(ref)) {
        blocked = true;
        folders.add(ref.walledFolder ?? "");
      }
    }
  };
  for (const { citation } of figureSourcesOf(figure)) check(citation);
  for (const input of figure.figure.inputs) {
    check(input.citation);
    check(input.unitStatement?.citation);
  }
  if (figure.figure.workbook) {
    check(figure.figure.workbook.cell.input?.citation);
    check(figure.figure.workbook.cell.input?.unitStatement?.citation);
    check(figure.figure.workbook.text?.citation);
  }
  if (!blocked) return null;
  return [...folders].map((folder) => withheldLabel(folder)).join(writing.partsSeparator ?? "; ");
}

function figureInlineOf(attributes: CalculatedFigureAttributes, doc: Y.Doc | null): FigureInline {
  const sources = calculatedSources(attributes, doc);
  return {
    kind: "figure",
    figure: attributes.figure,
    sources:
      attributes.figure.analysis && !sources.analysis
        ? null
        : labelledCitations(sources).map(({ label, citation }) => ({
            label,
            citation,
            work: citedWork({ ...citation } as Record<string, unknown>),
          })),
    analysis: sources.analysis?.title ?? null,
  };
}

/**
 * Plain text for a `CALCULATED_FIGURE_NODE` in titles and summaries: withholds walled workbook
 * text figures the same way body exports do while leaving open and numeric figures unchanged (#4059).
 * With `allFigures`, a walled numeric figure is withheld too, as in the text an agent reads (#4915).
 */
export function gatedFigureText(
  element: Y.XmlElement,
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
  allFigures = false,
): string {
  const raw = element.getAttributes() as Record<string, unknown>;
  if (!writing.gate || writing.gate.seesAllDocuments || !writing.withheldLabel) {
    return figureShownText(raw);
  }
  const attributes = readCalculatedFigureAttributes(raw);
  if (!attributes) return writing.withheldLabel("");
  if (!allFigures && !isWorkbookTextFigure(attributes.figure)) return attributes.figure.shown;
  return (
    figureWithheldText(figureInlineOf(attributes, element.doc), writing) ?? attributes.figure.shown
  );
}

/**
 * Withheld label for a `FOOTNOTE_NODE` tied to any walled Citation, cross-walled verdict, walled
 * workbook text figure, or walled DocumentChip; null when the footnote is open (#4059).
 */
export function withheldFootnoteText(
  element: Y.XmlElement,
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "deletedLabel" | "partsSeparator">,
): string | null {
  const { gate, withheldLabel, deletedLabel } = writing;
  if (!gate || gate.seesAllDocuments || !withheldLabel) return null;
  const labels = new Set<string>();
  let blocked = false;
  const checkCitation = (attrs: Record<string, unknown>) => {
    const cited = attrs as Partial<CitationAttributes>;
    const gated = gateCitation(cited, gate);
    if (gated.ownBlocked) {
      blocked = true;
      labels.add(withheldLabel(gated.own.walledFolder ?? ""));
    }
    const verdictDocs = Array.isArray(cited.verdictDocuments) ? cited.verdictDocuments : [];
    for (const id of verdictDocs) {
      if (typeof id === "string" && id !== "") {
        const ref = gate.checkId(id);
        if (isWallBlocked(ref)) {
          blocked = true;
          labels.add(withheldLabel(ref.walledFolder ?? ""));
        }
      }
    }
    if (typeof cited.verdict === "string" && cited.verdict !== "" && gated.verdict === null) {
      blocked = true;
    }
  };
  const visit = (node: Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === CITATION_NODE) {
        checkCitation(child.getAttributes() as Record<string, unknown>);
      } else if (child.nodeName === CALCULATED_FIGURE_NODE) {
        const raw = child.getAttributes() as Record<string, unknown>;
        const attrs = readCalculatedFigureAttributes(raw);
        if (!attrs) {
          blocked = true;
        } else if (isWorkbookTextFigure(attrs.figure)) {
          const withheld = figureWithheldText(figureInlineOf(attrs, child.doc), writing);
          if (withheld !== null) {
            blocked = true;
            labels.add(withheld);
          }
        }
      } else if (child.nodeName === DOCUMENT_CHIP_NODE) {
        const withheld = withheldChipText(child, gate, { withheldLabel, deletedLabel });
        if (withheld !== null) {
          blocked = true;
          labels.add(withheld);
        }
      } else {
        visit(child);
      }
    }
  };
  visit(element);
  if (!blocked) return null;
  return labels.size > 0 ? [...labels].join(writing.partsSeparator ?? "; ") : withheldLabel("");
}

/** A figure's sources; one whose saved Analysis is gone has none, and is written as its value (#2378). */
export function figureSourcesOf(figure: FigureInline): FigureSource[] {
  return figure.sources ?? [];
}

const changeOf = ({ inserted, deleted }: FigureInline) => ({
  ...(inserted && { inserted }),
  ...(deleted && { deleted }),
});

const failedOf = (footnotes: readonly Footnote[]) => {
  const failed = footnotes.filter((footnote) => footnote.failed);
  return failed.length > 0 ? { failed } : {};
};

/** Numbered: the figure's text, then its note. */
export function figureWithNote(figure: FigureInline, writing: FigureWriting): Inline[] {
  const { footnote, labels } = writing;
  const change = changeOf(figure);
  const withheld = figureWithheldText(figure, writing);
  if (withheld !== null) {
    if (isWorkbookTextFigure(figure.figure)) {
      return [{ kind: "text", text: withheld, marks: NO_MARKS, ...change }];
    }
    return [
      { kind: "text", text: figure.figure.shown, marks: NO_MARKS, ...change },
      {
        kind: "cite",
        runs: [{ text: withheld }],
        note: true,
        unverified: false,
        ...change,
      },
    ];
  }
  const read = figureSourcesOf(figure).map(({ label, citation }) => ({
    label,
    footnote: footnote({ ...citation }),
  }));
  const bySource = new Map<string, FigureNoteSource & { inputs: string[] }>();
  for (const {
    label,
    footnote: { source, unverified },
  } of read) {
    const group = bySource.get(source) ?? { inputs: [], source, unverified: false };
    if (!group.inputs.includes(label)) group.inputs.push(label);
    group.unverified ||= unverified;
    bySource.set(source, group);
  }
  const labelOf = new Map(
    figure.figure.inputs.map((input) => [input.name.toLowerCase(), input.label.trim()]),
  );
  const workbook = figure.figure.workbook;
  const changes = (workbook?.changes ?? []).flatMap((change) => {
    const input = figure.figure.inputs.find((each) => each.name === change.input);
    return input ? [{ input: input.label, value: change.shown }] : [];
  });
  const worked: FigureWorked = workbook
    ? {
        cell: `${workbook.cell.sheet}!${workbook.cell.ref}`,
        workbookFormula: workbook.cell.formula,
        change: changes.length > 0 ? changes : null,
      }
    : figure.analysis === null
      ? {
          formula: formulaText(
            figure.figure.formula,
            (name) => labelOf.get(name.toLowerCase()) || null,
          ),
        }
      : { analysis: figure.analysis };
  return [
    { kind: "text", text: figure.figure.shown, marks: NO_MARKS, ...change },
    {
      kind: "cite",
      runs: [
        {
          text:
            figure.sources === null
              ? labels.figureUnavailable(figure.figure.shown)
              : labels.figureNote(worked, figure.figure.shown, [...bySource.values()]),
        },
      ],
      note: true,
      unverified: false,
      ...failedOf(read.map((each) => each.footnote)),
      ...change,
    },
  ];
}

/** A citation style: the figure's text, then its inputs' cluster as the style formatted it. */
export function figureCited(
  figure: FigureInline,
  runs: readonly StyledRun[],
  note: boolean,
  writing: FigureWriting,
): Inline[] {
  const { footnote, labels } = writing;
  const { shown } = figure.figure;
  const change = changeOf(figure);
  const withheld = figureWithheldText(figure, writing);
  if (withheld !== null) {
    if (isWorkbookTextFigure(figure.figure)) {
      return [{ kind: "text", text: withheld, marks: NO_MARKS, ...change }];
    }
    return [
      { kind: "text", text: note ? shown : `${shown} `, marks: NO_MARKS, ...change },
      {
        kind: "cite",
        runs: [{ text: note ? withheld : `(${withheld})` }],
        note,
        unverified: false,
        ...change,
      },
    ];
  }
  if (figure.sources === null) {
    return [
      { kind: "text", text: shown, marks: NO_MARKS, ...change },
      {
        kind: "cite",
        runs: [
          {
            text: note ? labels.figureUnavailable(shown) : labels.figureUnavailableInText(shown),
          },
        ],
        note,
        unverified: false,
        ...change,
      },
    ];
  }
  const footnotes = figureSourcesOf(figure).map(({ citation }) => footnote({ ...citation }));
  const [before, after] = labels.figureCluster(note);
  return [
    // A note's number goes right after the figure, as in print.
    { kind: "text", text: note ? shown : `${shown} `, marks: NO_MARKS, ...change },
    {
      kind: "cite",
      runs: [{ text: before }, ...runs, { text: after }].filter((run) => run.text !== ""),
      note,
      unverified: footnotes.some((each) => each.unverified),
      ...failedOf(footnotes),
      ...change,
    },
  ];
}
