/**
 * Per-row Passage preloading for sealed workbook Checks (#4232):
 * runs one search per workbook row (from its heading, row label, and cell figures), and adds a
 * per-cell fallback search only when none of the row's Passages holds the cell's figure or
 * column words.
 */
import { keywordTerms, keywordText } from "../documents/keywords";
import type { AgentCheckFrame, AgentCheckSentence, AgentPassage } from "./access";
import {
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  type DiversePassageCandidate,
  selectSearchedCheckPassages,
} from "./diversePassages";
import { type SentencePassages, searchTextForSentence } from "./preloadCheckPassages";
import { hasWorkbookCells, workbookRowKeyOf } from "./workbookPageSize";

export interface PassageWindowSpan {
  readonly start: number;
  readonly end: number;
  format(start: number, end: number): AgentPassage;
}

export interface WorkbookSentencePassages extends SentencePassages {
  readonly spans?: ReadonlyMap<AgentPassage, PassageWindowSpan>;
}

/**
 * Search query for one workbook row: its frame heading/context/table, its row label, and its
 * cells' figures/texts, each distinct piece once.
 */
export function searchTextForWorkbookRow(
  sentences: readonly AgentCheckSentence[],
  frameById: ReadonlyMap<number, AgentCheckFrame>,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    parts.push(trimmed);
  };
  for (const sentence of sentences) {
    const frame = sentence.frame !== undefined ? frameById.get(sentence.frame) : undefined;
    const above = frame?.above;
    const lead = above ? (above.length > 200 ? above.slice(-200) : above) : undefined;
    add(frame?.heading);
    add(lead);
    add(frame?.table);
  }
  for (const sentence of sentences) add(sentence.row);
  for (const sentence of sentences) add(sentence.text);
  return parts.join(" ");
}

function numericFiguresOf(text: string): string[] {
  const matches = text.match(/\d(?:[\d,]*\d)?(?:\.\d+)?/g) ?? [];
  return [...new Set(matches.map((each) => each.replaceAll(",", "")))];
}

function containsStandaloneFigure(normalizedText: string, figure: string): boolean {
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(normalizedText);
}

/**
 * Whether any of the row's Passages already holds the cell's figure (or text terms when the cell
 * has no numeric figure) or its column's words. Cells not covered trigger a per-cell fallback.
 */
export function workbookPassagesCoverCell(
  sentence: AgentCheckSentence,
  rowPassages: readonly AgentPassage[],
): boolean {
  if (rowPassages.length === 0) return false;
  const texts = rowPassages.map((each) => each.text);
  const numericTexts = texts.map((each) => each.replace(/(\d),(\d)/g, "$1$2"));
  const figures = numericFiguresOf(sentence.text);
  if (figures.length > 0) {
    if (figures.every((figure) => numericTexts.some((t) => containsStandaloneFigure(t, figure)))) {
      return true;
    }
  } else {
    const textTerms = keywordTerms(sentence.text);
    if (textTerms.length > 0) {
      const padded = texts.map((each) => ` ${keywordText(each)} `);
      if (textTerms.some((term) => padded.some((p) => p.includes(` ${term} `)))) {
        return true;
      }
    }
  }
  if (sentence.column) {
    const allColTerms = keywordTerms(sentence.column);
    const significant = allColTerms.filter((term) => term.length >= 2);
    const colTerms = significant.length > 0 ? significant : allColTerms;
    if (colTerms.length > 0) {
      const padded = texts.map((each) => ` ${keywordText(each)} `);
      if (colTerms.some((term) => padded.some((p) => p.includes(` ${term} `)))) {
        return true;
      }
    }
  }
  return false;
}

export interface WorkbookPassageCandidate extends DiversePassageCandidate {
  readonly passageId: string;
}

export interface FormattedPassageWithSpan {
  readonly passage: AgentPassage;
  readonly span: PassageWindowSpan;
}

export interface ResolveWorkbookPassagesDeps<P extends WorkbookPassageCandidate> {
  readonly scope: readonly string[];
  readonly frameById: ReadonlyMap<number, AgentCheckFrame>;
  search(
    query: string,
    scope: readonly string[],
    params: typeof CHECK_PASSAGE_SEARCH_PARAMETERS,
  ): Promise<readonly P[]>;
  windowFor(
    passage: P,
    terms: readonly string[],
  ): {
    readonly start: number;
    readonly end: number;
    readonly location?: string | null;
  };
  refreshScope(): {
    readonly inScope: ReadonlySet<string>;
    formatWindow(
      passage: P,
      window: { start: number; end: number },
      foundLocation?: string | null,
    ): AgentPassage;
    resolveCited(sentences: readonly AgentCheckSentence[]): {
      sentence: AgentCheckSentence;
      cited: AgentPassage[];
      cites: { token: string; passage: AgentPassage }[];
    }[];
  };
}

export async function resolveCheckTaskPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  if (hasWorkbookCells(sentences)) return resolveWorkbookRowPassages(sentences, deps);
  const found = await Promise.all(
    sentences.map((sentence) =>
      deps.scope.length === 0
        ? Promise.resolve<readonly P[]>([])
        : deps.search(
            searchTextForSentence(sentence, deps.frameById),
            deps.scope,
            CHECK_PASSAGE_SEARCH_PARAMETERS,
          ),
    ),
  );
  const state = deps.refreshScope();
  const ofCitations = state.resolveCited(sentences);
  return sentences.map((sentence, at) => {
    const terms = keywordTerms(searchTextForSentence(sentence, deps.frameById));
    const searched = selectSearchedCheckPassages(found[at] ?? [], state.inScope, terms, (passage) =>
      deps.windowFor(passage, terms),
    ).map((passage) => {
      const win = deps.windowFor(passage, terms);
      return state.formatWindow(passage, win, win.location);
    });
    const entry = ofCitations[at];
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...searched],
      cites: entry?.cites ?? [],
    };
  });
}

/**
 * Resolves Passages for a task containing workbook cells: one search per workbook row (plus one
 * per non-cell line), followed by per-cell fallback searches only for cells whose row Passages
 * hold neither their figure nor their column words.
 */
export async function resolveWorkbookRowPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  type Group =
    | { readonly kind: "row"; readonly key: string; readonly indices: number[] }
    | { readonly kind: "single"; readonly index: number };

  const groups: Group[] = [];
  const rowGroupByKey = new Map<
    string,
    { readonly kind: "row"; readonly key: string; readonly indices: number[] }
  >();
  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = sentences[i];
    if (!sentence) continue;
    const rowKey = workbookRowKeyOf(sentence.cell);
    if (rowKey === null) {
      groups.push({ kind: "single", index: i });
      continue;
    }
    let group = rowGroupByKey.get(rowKey);
    if (!group) {
      group = { kind: "row", key: rowKey, indices: [] };
      rowGroupByKey.set(rowKey, group);
      groups.push(group);
    }
    group.indices.push(i);
  }

  const groupQueries = groups.map((group) => {
    if (group.kind === "single") {
      const sentence = sentences[group.index];
      return sentence ? searchTextForSentence(sentence, deps.frameById) : "";
    }
    const rowSentences = group.indices
      .map((idx) => sentences[idx])
      .filter((each): each is AgentCheckSentence => each !== undefined);
    return searchTextForWorkbookRow(rowSentences, deps.frameById);
  });

  const groupCandidates = await Promise.all(
    groupQueries.map((query) =>
      deps.scope.length === 0 || query === ""
        ? Promise.resolve<readonly P[]>([])
        : deps.search(query, deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS),
    ),
  );

  let state = deps.refreshScope();
  const selectAndFormat = (
    candidates: readonly P[],
    terms: readonly string[],
  ): FormattedPassageWithSpan[] =>
    selectSearchedCheckPassages(candidates, state.inScope, terms, (passage) =>
      deps.windowFor(passage, terms),
    ).map((passage) => {
      const win = deps.windowFor(passage, terms);
      const format = state.formatWindow;
      return {
        passage: format(passage, win, win.location),
        span: {
          start: win.start,
          end: win.end,
          format: (start, end) => format(passage, { start, end }),
        },
      };
    });
  const groupFormatted: FormattedPassageWithSpan[][] = groups.map((_, at) =>
    selectAndFormat(groupCandidates[at] ?? [], keywordTerms(groupQueries[at] ?? "")),
  );

  const fallbackJobs: { readonly index: number; readonly query: string }[] = [];
  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g];
    if (group?.kind !== "row") continue;
    const rowPassages = (groupFormatted[g] ?? []).map((each) => each.passage);
    for (const idx of group.indices) {
      const sentence = sentences[idx];
      if (!sentence) continue;
      if (!workbookPassagesCoverCell(sentence, rowPassages)) {
        const query = searchTextForSentence(sentence, deps.frameById);
        if (deps.scope.length > 0 && query !== "") {
          fallbackJobs.push({ index: idx, query });
        }
      }
    }
  }

  const fallbackByIndex = new Map<number, FormattedPassageWithSpan[]>();
  if (fallbackJobs.length > 0) {
    const fallbackCandidates = await Promise.all(
      fallbackJobs.map((job) =>
        deps.search(job.query, deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS),
      ),
    );
    state = deps.refreshScope();
    for (let g = 0; g < groups.length; g += 1) {
      groupFormatted[g] = selectAndFormat(
        groupCandidates[g] ?? [],
        keywordTerms(groupQueries[g] ?? ""),
      );
    }
    for (let j = 0; j < fallbackJobs.length; j += 1) {
      const job = fallbackJobs[j];
      if (!job) continue;
      fallbackByIndex.set(
        job.index,
        selectAndFormat(fallbackCandidates[j] ?? [], keywordTerms(job.query)),
      );
    }
  }

  const ofCitations = state.resolveCited(sentences);
  const groupIndexBySentence = new Array<number>(sentences.length);
  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g];
    if (!group) continue;
    if (group.kind === "single") groupIndexBySentence[group.index] = g;
    else for (const idx of group.indices) groupIndexBySentence[idx] = g;
  }

  return sentences.map((sentence, at) => {
    const entry = ofCitations[at];
    const base = groupFormatted[groupIndexBySentence[at] ?? 0] ?? [];
    const extras = fallbackByIndex.get(at) ?? [];
    const combined = [...base, ...extras];
    const spans = new Map<AgentPassage, PassageWindowSpan>();
    for (const item of combined) spans.set(item.passage, item.span);
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...combined.map((item) => item.passage)],
      cites: entry?.cites ?? [],
      spans,
    };
  });
}
