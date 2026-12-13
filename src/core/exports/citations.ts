/**
 * An export's Citations in the Mind's citation style (#289): Citations side by side are one
 * cluster, as the editor shows them; each cluster is formatted, in the text or as a note, and
 * the Bibliography is added at the end. Numbered, IncarnaMind's own style, keeps its footnotes
 * and is never passed through here.
 */
import { isWorkbookTextFigure } from "../../shared/calculatedFigures";
import type { ResolvedCitationStyle } from "../../shared/citationStyles";
import { citedLocation, footnoteSubjectKey } from "../../shared/citations";
import type { MarkRun } from "../../shared/footnoteNumbers";
import { translate } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import { type SourceContext, sourceEntry, sourceKeyOf, sourcesOf } from "../../shared/sources";
import type { CitationFormatRequest, CitedWork, FormattedCitations, StyledRun } from "../api";
import { type Block, type Inline, NO_MARKS, type Pendings, trimTrailingSpace } from "../mindText";
import {
  type FigureInline,
  type FigureWriting,
  figureCited,
  figureSourcesOf,
  figureWithheldText,
  figureWithNote,
} from "./figures";

/** Every run of inline content in the Blocks, in order, mapped by `map`. */
function mapInlines(blocks: readonly Block[], map: (content: Inline[]) => Inline[]): Block[] {
  const visit = (block: Block): Block => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        return { ...block, content: map(block.content) };
      case "list":
        return { ...block, items: block.items.map((item) => item.map(visit)) };
      case "quote":
        return { ...block, content: block.content.map(visit) };
      case "table":
        return {
          ...block,
          rows: block.rows.map((row) =>
            row.map((cell) => ({ ...cell, content: cell.content.map(visit) })),
          ),
        };
      // A chart's sources, side by side, are one cluster: "Source: (Acme, 2025, p. 4; …)".
      case "chart":
        return { ...block, sources: map(block.sources) };
      default:
        return block;
    }
  };
  return blocks.map(visit);
}

/** Where a cluster starts in its content, how far it reaches, and its Citations. */
interface Cluster {
  start: number;
  /** One past its last Citation. */
  end: number;
  citations: Extract<Inline, { kind: "citation" }>[];
}

export const isBlank = (inline: Inline | undefined) =>
  inline?.kind === "text" && inline.text.trim() === "" && !inline.text.includes("\n");

/**
 * The note a Citation in the text shares with the other Citations of its source and place
 * (`footnoteSubjectKey`, #1381), or null for anything else, and for a Citation a change still
 * waiting adds or removes, which stands for itself (#107).
 */
export function sharedNoteOf(inline: Inline, pending = false): string | null {
  if (inline.kind !== "citation" || pending || inline.inserted || inline.deleted) return null;
  return footnoteSubjectKey({
    documentId: inline.work.documentId,
    documentName: inline.work.documentName ?? null,
    contentHash: inline.work.contentHash ?? null,
    location: inline.work.location,
    unverified: inline.footnote.unverified,
    link: inline.footnote.link ?? null,
  });
}

/** A run of Citations side by side in an export's text, each Citation's mark shared as `sharedMarkOf` says. */
export const markRun = (pending = false): MarkRun<Inline> => ({
  noteOf: (each) => sharedNoteOf(each, pending),
  isCitation: (each) => each.kind === "citation",
  isSpace: isBlank,
});

/** What changes still waiting do to an inline, as one key: a cluster is all one or all another (#107). */
export const changeKey = (inline: Pendings | undefined): string =>
  `${inline?.inserted?.id ?? ""}\u0000${inline?.deleted?.id ?? ""}`;

/**
 * The clusters in one run of content: Citations with nothing but spaces
 * between them, that changes still waiting do the same to.
 */
function clustersIn(content: readonly Inline[]): Cluster[] {
  const found: Cluster[] = [];
  let index = 0;
  while (index < content.length) {
    const first = content[index];
    if (first?.kind !== "citation") {
      index++;
      continue;
    }
    const cluster: Cluster = { start: index, end: index + 1, citations: [first] };
    const alike = (inline: Inline | undefined): inline is Extract<Inline, { kind: "citation" }> =>
      inline?.kind === "citation" && changeKey(inline) === changeKey(first);
    for (;;) {
      const next = content[cluster.end];
      if (alike(next)) {
        cluster.citations.push(next);
        cluster.end++;
      } else if (isBlank(next) && alike(content[cluster.end + 1])) {
        cluster.end++;
      } else {
        break;
      }
    }
    found.push(cluster);
    index = cluster.end;
  }
  return found;
}

/** The clusters in one run of content, and the calculated figures whose inputs a style cites or withholds, in order. */
function citedIn(
  content: readonly Inline[],
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
): (Cluster | { start: number; end: number; figure: FigureInline })[] {
  const figures = content.flatMap((inline, start) =>
    inline.kind === "figure" &&
    (inline.sources === null ||
      figureSourcesOf(inline).length > 0 ||
      figureWithheldText(inline, writing) !== null)
      ? [{ start, end: start + 1, figure: inline }]
      : [],
  );
  return [...clustersIn(content), ...figures].sort((a, b) => a.start - b.start);
}

const sameFormat = (a: StyledRun, b: StyledRun) =>
  a.italic === b.italic &&
  a.bold === b.bold &&
  a.smallCaps === b.smallCaps &&
  a.underline === b.underline &&
  a.script === b.script &&
  a.link === b.link;

/** A cluster's runs without the work each belongs to, neighbours formatted alike joined. */
function runsOf(runs: FormattedCitations["clusters"][number]["runs"]): StyledRun[] {
  const joined: StyledRun[] = [];
  for (const { work: _, ...run } of runs) {
    const last = joined.at(-1);
    if (last && sameFormat(last, run))
      joined[joined.length - 1] = { ...last, text: last.text + run.text };
    else joined.push(run);
  }
  return joined;
}

/**
 * The Blocks with their Citations in `style`, and its Bibliography at the end: `format` is the
 * core's `formatCitations`. A calculated figure's inputs are a cluster of their own, after its
 * text (./figures), as the editor shows them. An entry too thin to cite is written with the
 * details it has, never a placeholder the User would send (#1910); the Saved line counts them
 * instead. Blocks with no Citation come back as they were.
 */
export async function styleCitations(
  blocks: readonly Block[],
  style: ResolvedCitationStyle,
  format: (request: CitationFormatRequest) => Promise<FormattedCitations>,
  figures: FigureWriting,
): Promise<Block[]> {
  const works: CitedWork[][] = [];
  const checkedOf = new Map<string, Set<string>>();
  // A figure whose Analysis record is lost has no work to format, but still writes its note (#2378).
  let lostFigure = false;
  mapInlines(blocks, (content) => {
    for (const cited of citedIn(content, figures)) {
      if ("figure" in cited) {
        if (figureWithheldText(cited.figure, figures) !== null) {
          lostFigure = true;
          continue;
        }
        const sources = figureSourcesOf(cited.figure).map((source) => source.work);
        if (sources.length > 0) works.push(sources);
        else lostFigure = true;
        continue;
      }
      works.push(cited.citations.map((citation) => citation.work));
      for (const { work, footnote } of cited.citations) {
        if (!work.documentId || !footnote.checked) continue;
        const lines = checkedOf.get(work.documentId) ?? new Set<string>();
        for (const line of footnote.checked) lines.add(line);
        checkedOf.set(work.documentId, lines);
      }
    }
    return content;
  });
  if (works.length === 0 && !lostFigure) return [...blocks];

  const formatted =
    works.length > 0
      ? await format({
          style: style.id,
          clusters: works.map((each) => ({ works: each })),
        })
      : {
          style: style.id,
          form: style.form,
          clusters: [],
          bibliography: [],
          hangingIndent: false,
        };
  let next = 0;
  const styled = mapInlines(blocks, (content) => {
    const clusters = citedIn(content, figures);
    if (clusters.length === 0) return content;
    const out: Inline[] = [];
    let at = 0;
    for (const cluster of clusters) {
      out.push(...content.slice(at, cluster.start));
      const lost =
        "figure" in cluster &&
        (figureSourcesOf(cluster.figure).length === 0 ||
          figureWithheldText(cluster.figure, figures) !== null);
      const runs = lost ? [] : runsOf(formatted.clusters[next]?.runs ?? []);
      if (!lost) next++;
      const note = formatted.form === "note";
      if ("figure" in cluster) {
        out.push(...figureCited(cluster.figure, runs, note, figures));
        at = cluster.end;
        continue;
      }
      // A note's number, or a raised number, goes right after the word, as in print.
      if (note || runs[0]?.script === "sup") trimTrailingSpace(out);
      const [first] = cluster.citations;
      const failed = cluster.citations.flatMap((citation) =>
        citation.footnote.failed ? [citation.footnote] : [],
      );
      const checked = [
        ...new Set(cluster.citations.flatMap((citation) => citation.footnote.checked ?? [])),
      ];
      out.push({
        kind: "cite",
        runs,
        note,
        unverified: cluster.citations.some((citation) => citation.footnote.unverified),
        // A note style says who checked a source in its note, any other under its reference.
        ...(note && checked.length > 0 && { checked }),
        of: cluster.citations
          .map((citation) =>
            [
              citation.work.documentId ?? "",
              citation.work.contentHash ?? "",
              citation.footnote.source,
            ].join("\n"),
          )
          .join("\n"),
        ...(failed.length > 0 && { failed }),
        ...(first?.inserted && { inserted: first.inserted }),
        ...(first?.deleted && { deleted: first.deleted }),
      });
      at = cluster.end;
    }
    out.push(...content.slice(at));
    return out;
  });
  if (formatted.bibliography.length === 0 || style.heading === null) return styled;
  return [
    ...styled,
    {
      kind: "bibliography",
      heading: style.heading,
      items: formatted.bibliography.map((entry) => {
        const checked =
          formatted.form === "note" || !entry.workDocumentId
            ? undefined
            : checkedOf.get(entry.workDocumentId);
        return {
          label: entry.label,
          runs: entry.runs,
          ...(checked && { checked: [...checked] }),
        };
      }),
      hangingIndent: formatted.hangingIndent,
    },
  ];
}

/** The Blocks with each calculated figure followed by its note, for Numbered (./figures). */
export function withFigureNotes(blocks: readonly Block[], figures: FigureWriting): Block[] {
  return mapInlines(blocks, (content) =>
    content.flatMap((inline) =>
      inline.kind === "figure" ? figureWithNote(inline, figures) : [inline],
    ),
  );
}

/** Replaces walled workbook text figures with their withheld Folder label in exports that skip `withFigureNotes` (#4059). */
export function withholdWalledTextFigures(
  blocks: readonly Block[],
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
): Block[] {
  if (!writing.gate || writing.gate.seesAllDocuments || !writing.withheldLabel) return [...blocks];
  const rewriteInline = (inline: Inline): Inline => {
    if (inline.kind === "figure" && isWorkbookTextFigure(inline.figure)) {
      const withheld = figureWithheldText(inline, writing);
      if (withheld !== null) {
        return {
          kind: "text",
          text: withheld,
          marks: NO_MARKS,
          ...(inline.inserted && { inserted: inline.inserted }),
          ...(inline.deleted && { deleted: inline.deleted }),
        };
      }
    }
    if (inline.kind === "footnote") {
      return { ...inline, content: inline.content.map(rewriteInline) };
    }
    return inline;
  };
  return mapInlines(blocks, (content) => content.map(rewriteInline));
}

/**
 * The Blocks with a Bibliography at the end (#102), for a Numbered Mind that shows one: each
 * Document its Citations cite, once, with the Locations cited. A Citation a pending change
 * adds isn't in the Blocks of a read that leaves pending changes out, so it isn't counted; a
 * Word export, whose Blocks show them as tracked changes, counts it. Blocks with no Citation
 * come back as they were.
 */
export function addSources(
  blocks: readonly Block[],
  context: SourceContext,
  heading: string,
): Block[] {
  const cited: Parameters<typeof sourcesOf>[0][number][] = [];
  mapInlines(blocks, (content) => {
    for (const inline of content) {
      if (inline.kind === "citation") cited.push(inline.work);
    }
    return content;
  });
  const sources = sourcesOf(cited, context);
  if (sources.length === 0) return [...blocks];
  return [
    ...blocks,
    {
      kind: "bibliography",
      heading,
      items: sources.map((source) => ({
        label: null,
        runs: [{ text: sourceEntry(source, context.language) }],
      })),
      hangingIndent: false,
    },
  ];
}

/**
 * The Blocks with their Citations as the numbers of their Documents in square brackets, "[1]",
 * and at the end a list of those Documents under `heading` (#1600): for a Numbered Mind whose
 * export puts its Citations in a list instead of footnotes. The Documents are numbered in the
 * order they are first cited and each is listed once, with the Locations cited; the list is the
 * Bibliography's entries, and is written whether the Mind shows its Bibliography or not. A
 * Location whose quote wasn't found keeps the `unverified` mark. A Citation a change still
 * waiting adds is in the Blocks of a Word export, as a tracked insertion, so it is numbered and
 * listed with the rest; a PDF's Blocks leave it out. Blocks with no Citation come back as they
 * were.
 */
export function listCitations(
  blocks: readonly Block[],
  context: SourceContext,
  heading: string,
  unverified: string,
): Block[] {
  const cited: Extract<Inline, { kind: "citation" }>[] = [];
  mapInlines(blocks, (content) => {
    for (const inline of content) if (inline.kind === "citation") cited.push(inline);
    return content;
  });
  const sources = sourcesOf(
    cited.map((citation) => citation.work),
    context,
    "cited",
  );
  if (sources.length === 0) return [...blocks];
  const numbers = new Map<string, number>();
  const numberOf = (citation: (typeof cited)[number]) => {
    const key = sourceKeyOf(citation.work, context);
    const known = numbers.get(key);
    if (known !== undefined) return known;
    numbers.set(key, numbers.size + 1);
    return numbers.size;
  };
  for (const citation of cited) numberOf(citation);

  const styled = mapInlines(blocks, (content) => {
    const clusters = clustersIn(content);
    if (clusters.length === 0) return content;
    const out: Inline[] = [];
    let at = 0;
    for (const cluster of clusters) {
      out.push(...content.slice(at, cluster.start));
      const [first] = cluster.citations;
      const failed = cluster.citations.flatMap((citation) =>
        citation.footnote.failed ? [citation.footnote] : [],
      );
      const marker = [...new Set(cluster.citations.map(numberOf))].sort((a, b) => a - b);
      out.push({
        kind: "cite",
        runs: [{ text: `[${marker.join(", ")}]` }],
        note: false,
        unverified: false,
        ...(failed.length > 0 && { failed }),
        ...(first?.inserted && { inserted: first.inserted }),
        ...(first?.deleted && { deleted: first.deleted }),
      });
      at = cluster.end;
    }
    out.push(...content.slice(at));
    return out;
  });

  const t: Translate = (key, params) => translate(context.language, key, params);
  const checkedAt = new Map<string, Set<string>>();
  for (const citation of cited) {
    if (!citation.footnote.checked) continue;
    const key = sourceKeyOf(citation.work, context);
    checkedAt.set(key, new Set([...(checkedAt.get(key) ?? []), ...citation.footnote.checked]));
  }
  const unverifiedAt = new Map<string, Set<string>>();
  for (const citation of cited) {
    if (!citation.footnote.unverified) continue;
    const key = sourceKeyOf(citation.work, context);
    const places = unverifiedAt.get(key) ?? new Set<string>();
    places.add(citedLocation(citation.work, t, context.documents) ?? "");
    unverifiedAt.set(key, places);
  }
  return [
    ...styled,
    {
      kind: "bibliography",
      heading,
      items: sources.map((source, index) => {
        const places = unverifiedAt.get(source.key);
        const marked = {
          ...source,
          locations: source.locations.map((place) =>
            places?.has(place) ? `${place} ${unverified}` : place,
          ),
        };
        const entry = sourceEntry(marked, context.language);
        const checked = checkedAt.get(source.key);
        return {
          label: [{ text: `[${index + 1}]` }],
          runs: [{ text: places?.has("") ? `${entry} ${unverified}` : entry }],
          ...(checked && { checked: [...checked] }),
        };
      }),
      hangingIndent: false,
    },
  ];
}
