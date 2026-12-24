import { randomUUID } from "node:crypto";
import type { NarrowCheckTarget, SingleSentenceCheckScope } from "../../agents/askedChecks";
import { findNarrowTarget } from "./narrowCheck";

const CITATION_MARKS =
  /\[(?:kept:\d+|note:\d+|cite:[^\]]+|:[a-zA-Z0-9_-]+(?:\.\d+(?:[-–]\d+)?)?|\^\d+)\]/g;
const FIGURE_HANDLES = /\[figure:\d+\s+([^\]]+)\]/g;

/** Keeps only Unicode letters and digits (NFKC, lowercased) after normalizing inline handles. */
export function normalizeOnlyText(text: string): string {
  return text
    .replace(FIGURE_HANDLES, "$1")
    .replace(CITATION_MARKS, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The sentences a check of only some of them judges, and every line its Note held as it was asked. */
export interface OnlyScope {
  readonly narrow: SingleSentenceCheckScope;
  readonly known: ReadonlySet<string>;
}

export type MatchOnlyOutcome =
  | { readonly ok: true; readonly scope: OnlyScope; readonly ids: string[] }
  | { readonly ok: false; readonly unmatched: string[] };

/**
 * Matches `queries` (copied sentence excerpts) against a Note's checkable lines on letters and
 * digits only, returning an `OnlyScope` in Note order when every query matches at
 * least one line (#4036).
 */
export function matchOnlyLines<
  L extends {
    readonly blockId: string;
    readonly occurrence: number;
    readonly text: string;
    readonly said: string;
    readonly asked?: string | undefined;
  },
>(
  lines: readonly L[],
  queries: readonly string[],
  perCellWorkbook: boolean,
  allDocuments: boolean,
  idOf: (line: L) => string,
  grantNarrow?: SingleSentenceCheckScope,
): MatchOnlyOutcome {
  const allowedLines = grantNarrow
    ? lines.filter((line) => findNarrowTarget(line, grantNarrow) !== undefined)
    : lines;
  const normalizedLines = allowedLines.map((line) => {
    const wordings = perCellWorkbook ? [line.text] : [line.said, line.asked ?? "", line.text];
    return [...new Set(wordings.map(normalizeOnlyText))].filter((each) => each !== "");
  });
  const matchedIndexes = new Set<number>();
  const unmatched: string[] = [];
  for (const query of queries) {
    const needle = normalizeOnlyText(query);
    if (needle === "") {
      unmatched.push(query);
      continue;
    }
    let found = false;
    for (let index = 0; index < normalizedLines.length; index += 1) {
      const haystacks = normalizedLines[index];
      if (haystacks?.some((each) => each.includes(needle))) {
        matchedIndexes.add(index);
        found = true;
      }
    }
    if (!found) unmatched.push(query);
  }
  if (unmatched.length > 0) return { ok: false, unmatched };
  const targets: NarrowCheckTarget[] = [];
  const ids: string[] = [];
  for (let index = 0; index < allowedLines.length; index += 1) {
    if (!matchedIndexes.has(index)) continue;
    const line = allowedLines[index];
    if (!line) continue;
    const existing = grantNarrow ? findNarrowTarget(line, grantNarrow) : undefined;
    targets.push(
      existing ?? {
        blockId: line.blockId,
        occurrence: line.occurrence,
        text: line.text,
        pendingId: randomUUID(),
      },
    );
    ids.push(idOf(line));
  }
  return {
    ok: true,
    scope: {
      narrow: {
        targets,
        ...(grantNarrow?.part && { part: grantNarrow.part }),
        allDocuments: allDocuments || grantNarrow?.allDocuments === true,
      },
      known: new Set(lines.map(idOf)),
    },
    ids,
  };
}

/**
 * `scope` in its Note as it reads now: a sentence edited since is the one new in its block, and one
 * taken out is in it no more (#4036).
 */
export function followOnlyLines<
  L extends { readonly blockId: string; readonly occurrence: number; readonly text: string },
>(lines: readonly L[], { narrow, known }: OnlyScope, idOf: (line: L) => string): OnlyScope {
  const kept = narrow.targets.filter((target) =>
    lines.some((line) => findNarrowTarget(line, { ...narrow, targets: [target] })),
  );
  if (narrow.part || kept.length === narrow.targets.length) return { narrow, known };
  const edited = new Set(
    narrow.targets.filter((target) => !kept.includes(target)).map((target) => target.blockId),
  );
  const nowReads = lines.filter((line) => edited.has(line.blockId) && !known.has(idOf(line)));
  const targets = [
    ...kept,
    ...nowReads.flatMap(({ blockId, occurrence, text }) =>
      findNarrowTarget({ blockId, occurrence, text }, narrow)
        ? []
        : [{ blockId, occurrence, text, pendingId: randomUUID() }],
    ),
  ];
  return { narrow: { ...narrow, targets }, known };
}

export interface OnlyCheckApi {
  matchOnly(
    mindId: string,
    queries: readonly string[],
    allDocuments: boolean,
    grantNarrow?: SingleSentenceCheckScope,
  ): MatchOnlyOutcome;
  follow(mindId: string, scope: OnlyScope): OnlyScope;
  isTaskFresh(task: string, mindId: string, sheetsKey?: string): boolean;
}

/** Builds the `only` matching and task-freshness helpers for `createJudgedOutside` (#4036). */
export function createOnlyCheck<
  L extends {
    readonly blockId: string;
    readonly occurrence: number;
    readonly text: string;
    readonly said: string;
    readonly asked?: string | undefined;
  },
  N extends {
    readonly lines: readonly L[];
    readonly verification: unknown;
    readonly tableCache: unknown;
    byId(): ReadonlyMap<string, L>;
    sheets(): { readonly sheets: readonly string[] };
  },
>(deps: {
  requireMind(mindId: string): void;
  titleOf?: (mindId: string) => string | undefined;
  readNote(mindId: string): N;
  isPerCellWorkbook(verification: N["verification"]): boolean;
  contextKeyOf(note: N, title: string, line: L): string;
  keptOf(task: string):
    | {
        readonly mindId: string;
        readonly sentences: readonly {
          readonly blockId: string;
          readonly occurrence: number;
          readonly text: string;
          readonly said: string;
          readonly contextKey?: string;
        }[];
      }
    | undefined;
  idOf(each: {
    readonly blockId: string;
    readonly occurrence: number;
    readonly text: string;
    readonly said: string;
  }): string;
}): OnlyCheckApi {
  return {
    matchOnly(mindId, queries, allDocuments, grantNarrow) {
      deps.requireMind(mindId);
      const note = deps.readNote(mindId);
      return matchOnlyLines(
        note.lines,
        queries,
        deps.isPerCellWorkbook(note.verification),
        allDocuments,
        deps.idOf,
        grantNarrow,
      );
    },
    follow: (mindId, scope) => followOnlyLines(deps.readNote(mindId).lines, scope, deps.idOf),
    isTaskFresh(task, mindId, sheetsKey) {
      const kept = deps.keptOf(task);
      if (kept?.mindId !== mindId) return false;
      const note = deps.readNote(mindId);
      const title = deps.titleOf?.(mindId) ?? "";
      return isGivenTaskFresh(
        kept,
        mindId,
        note.byId(),
        deps.idOf,
        (line) => deps.contextKeyOf(note, title, line),
        note.sheets().sheets,
        sheetsKey,
      );
    },
  };
}

/** Whether a kept check task's sentences, enclosing framing, and workbook sheets still match the live Note. */
export function isGivenTaskFresh<L>(
  kept:
    | {
        readonly mindId: string;
        readonly sentences: readonly {
          readonly blockId: string;
          readonly occurrence: number;
          readonly text: string;
          readonly said: string;
          readonly contextKey?: string;
        }[];
      }
    | undefined,
  mindId: string,
  byId: ReadonlyMap<string, L>,
  idOf: (each: {
    readonly blockId: string;
    readonly occurrence: number;
    readonly text: string;
    readonly said: string;
  }) => string,
  contextKeyOfLine: (line: L) => string,
  sheetsNow: readonly string[],
  sheetsKey?: string,
): boolean {
  if (kept?.mindId !== mindId) return false;
  if (sheetsKey !== undefined && JSON.stringify(sheetsNow) !== sheetsKey) return false;
  for (const each of kept.sentences) {
    const live = byId.get(idOf(each));
    if (!live) return false;
    if ((each.contextKey ?? "") !== contextKeyOfLine(live)) return false;
  }
  return true;
}
