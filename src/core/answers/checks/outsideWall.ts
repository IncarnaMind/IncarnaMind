import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { readChart } from "../../../shared/charts";
import { replyTurnIdOf } from "../../agents/askedChecks";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  type CitedQuote,
  type ClaimCheckAttributes,
  type ClaimCheckResult,
  type ClaimCheckScope,
  DOCUMENT_CHIP_NODE,
} from "../../api";
import { analysisTableWalledFolder, walledDetailOfSpan } from "../../checkRecord/analysisWall";
import { createWallGate, type WallGate } from "../../checkRecord/wallGate";
import {
  chipWalledFolder,
  figureWalledFolder,
  isChartBehindWall,
} from "../../checkRecord/wallWording";
import { NotFoundError } from "../../errors";
import type { MindContent } from "../../mindContent";
import { askedIn, askedOf, checkingMark } from "./checkingMark";
import { landResult } from "./landingKeep";
import { findNarrowTarget, type SingleSentenceCheckScope } from "./narrowCheck";
import { outsidePendingMark } from "./outsideMark";
import { type MarkedSentence, marksOfElement, type SelectedSentence } from "./sentences";
import { type Reader, readingOf } from "./standing";

export interface OutsideWallGate extends WallGate {
  citationDetail?(line: { cited: readonly CitedQuote[] }): string | null;
}

export interface OutsideWallOmit {
  readonly elements: ReadonlySet<Y.XmlElement>;
  readonly wholeElements: ReadonlySet<Y.XmlElement>;
  readonly gate: OutsideWallGate;
}

export interface ChecksWallDeps {
  hasWallOutside?(mindId: string): boolean;
  mayRecheckIn?(mindId: string, documentId: string): boolean;
  blockedDocuments?(mindId: string): ReadonlySet<string>;
  walledFolder(mindId: string | null): string | null;
  walledDocument(documentId: string): string | null;
  walledFolderName(documentId: string): string | null;
  documents: { names(): readonly { id: string; contentHash: string }[] };
}

/** Resolves reply check target ids to their owning Note id, caching across a nested call. */
export function createTargetScopeRouter(replyTarget?: {
  scopeMindId(turnId: string): string | null;
}) {
  const activeScopes = new Map<string, string>();
  const scopeMindOf = (targetId: string): string => {
    const cached = activeScopes.get(targetId);
    if (cached !== undefined) return cached;
    const turnId = replyTurnIdOf(targetId);
    if (turnId === null) return targetId;
    const scopeMindId = replyTarget?.scopeMindId(turnId) ?? null;
    if (!scopeMindId) throw new NotFoundError({ key: "error.mind.notFound" });
    return scopeMindId;
  };
  const withScopeMind = <T>(targetId: string, run: () => T): T => {
    if (replyTurnIdOf(targetId) === null) return run();
    activeScopes.set(targetId, scopeMindOf(targetId));
    try {
      return run();
    } finally {
      activeScopes.delete(targetId);
    }
  };
  return { scopeMindOf, withScopeMind };
}

/** True when `line` holds a walled chart, figure, chip or Citation under `gate`. */
export const isWalledLine = (
  line: Pick<SelectedSentence, "element" | "from" | "to" | "cited">,
  gate: OutsideWallGate | null,
): boolean => gate !== null && !gate.seesAllDocuments && walledDetailOfLine(line, gate) !== null;
export function outsideWallGateFor(mindId: string, deps: ChecksWallDeps): OutsideWallGate | null {
  if (deps.hasWallOutside && !deps.hasWallOutside(mindId)) return null;
  const docs = deps.documents.names();
  const hasWall = deps.hasWallOutside
    ? true
    : docs.some((doc) => {
        const wall = deps.walledDocument(doc.id);
        return wall !== null && wall !== deps.walledFolder(mindId);
      });
  if (!hasWall) return null;
  return createWallGate({
    documents: docs,
    keptInside: (id) => {
      if (deps.mayRecheckIn) {
        return deps.mayRecheckIn(mindId, id) ? null : (deps.walledFolderName(id) ?? "");
      }
      const wall = deps.walledDocument(id);
      return wall === null || wall === deps.walledFolder(mindId)
        ? null
        : (deps.walledFolderName(id) ?? "");
    },
    hasWall: true,
  });
}

export { walledDetailOfSpan };

/** Blocked Folder name for a check sentence holding a walled chart, figure, chip or Citation; null when open. */
export const walledDetailOfLine = (
  line: Pick<SelectedSentence, "element" | "from" | "to" | "cited">,
  gate: OutsideWallGate,
): string | null =>
  walledDetailOfSpan(line.element, line.from, line.to, gate) ?? gate.citationDetail?.(line) ?? null;

/** Every Block element in `blocks` holding a walled chart, calculated figure or Document chip. */
export function walledElementsIn(
  blocks: Y.XmlFragment,
  gate: OutsideWallGate,
  wholeElements?: Set<Y.XmlElement>,
): ReadonlySet<Y.XmlElement> {
  const out = new Set<Y.XmlElement>();
  if (gate.seesAllDocuments) return out;
  const addAll = (node: Y.XmlElement) => {
    out.add(node);
    wholeElements?.add(node);
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) addAll(child);
    }
  };
  const visit = (node: Y.XmlElement) => {
    if (node.nodeName === CHART_NODE) {
      if (isChartBehindWall(readChart(node.getAttributes()), gate, node.doc, blocks)) {
        out.add(node);
        wholeElements?.add(node);
      }
      return;
    }
    if (node.nodeName === "table" && analysisTableWalledFolder(node, gate) !== null) {
      addAll(node);
      return;
    }
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === CALCULATED_FIGURE_NODE) {
        if (figureWalledFolder(child, gate) !== null) out.add(node);
      } else if (child.nodeName === DOCUMENT_CHIP_NODE) {
        if (chipWalledFolder(child, gate) !== null) out.add(node);
      } else {
        visit(child);
      }
    }
  };
  for (const child of blocks.toArray()) {
    if (child instanceof Y.XmlElement) visit(child);
  }
  return out;
}

/** Wall context-omission handle for an outside check pass; undefined when nothing is walled. */
export function outsideWallOmit(
  blocks: Y.XmlFragment,
  gate: OutsideWallGate | null,
): OutsideWallOmit | undefined {
  if (!gate || gate.seesAllDocuments) return undefined;
  const wholeElements = new Set<Y.XmlElement>();
  const elements = walledElementsIn(blocks, gate, wholeElements);
  return elements.size > 0 ? { elements, wholeElements, gate } : undefined;
}

const hasVerdict = (check: ClaimCheckAttributes): boolean =>
  (check.state !== "checking" && check.state !== "not-checked") ||
  (check.parts?.some(
    (part) =>
      part.verdict !== null && part.verdict !== "checking" && part.verdict !== "not-checked",
  ) ??
    false);

/**
 * Settles any unskipped walled chart, calculated-figure, Document-chip or Citation sentence in `mindId` as
 * Not checked (`kept-inside`), preserving pre-existing verdicts and updating a narrow check's own
 * pending mark in place.
 */
export function settleWalledInNote<L extends SelectedSentence & { said: string }>(params: {
  mindId: string;
  agent: string | null;
  gate: OutsideWallGate;
  scope: ClaimCheckScope;
  reader: Reader;
  narrow?: SingleSentenceCheckScope;
  content: Pick<MindContent, "read" | "edit">;
  readLines(blocks: Y.XmlFragment): { lines: readonly L[]; isSkipped(line: L): boolean };
  withResult(
    check: ClaimCheckAttributes,
    result: ClaimCheckResult,
    at: string,
    blocks: Y.XmlFragment,
    mindId: string,
    sourceText?: string,
  ): ClaimCheckAttributes;
  now(): Date;
}): number {
  const { mindId, agent, gate, scope, reader, narrow, content, readLines, withResult, now } =
    params;
  if (gate.seesAllDocuments) return 0;
  const collect = (blocks: Y.XmlFragment) => {
    const { lines, isSkipped } = readLines(blocks);
    const read = readingOf(blocks, reader);
    return walledLinesToSettle(
      lines,
      isSkipped,
      gate,
      (line, check) => read.ofSentence(line, check).state !== "needs-recheck",
      narrow,
    );
  };
  if (content.read(mindId, collect).length === 0) return 0;
  const at = now().toISOString();
  const request = randomUUID();
  return content.edit(mindId, (blocks) => {
    const settled = collect(blocks);
    for (const { line, detail, pending } of settled) {
      const mark =
        pending ??
        (agent === null
          ? checkingMark({
              id: randomUUID(),
              request,
              action: "check-against-documents",
              providerId: null,
              modelId: null,
              ...askedIn(line),
              scope,
              checkedAt: at,
            })
          : outsidePendingMark({
              id: randomUUID(),
              request,
              agent,
              ...askedIn(line),
              scope,
              checkedAt: at,
            }));
      landResult(
        line,
        withResult(
          mark,
          { verdict: "not-checked", reason: "kept-inside", detail, versions: [], excluded: [] },
          at,
          blocks,
          mindId,
          line.said,
        ),
      );
    }
    return settled.length;
  });
}

/** Unskipped lines holding a walled chart, figure, chip or Citation that may be settled as kept-inside. */
export function walledLinesToSettle<L extends SelectedSentence>(
  lines: readonly L[],
  isSkipped: (line: L) => boolean,
  gate: OutsideWallGate,
  isStanding: (line: L, check: ClaimCheckAttributes) => boolean,
  narrow?: SingleSentenceCheckScope,
): { line: L; detail: string | null; pending?: ClaimCheckAttributes }[] {
  if (gate.seesAllDocuments) return [];
  const out: { line: L; detail: string | null; pending?: ClaimCheckAttributes }[] = [];
  for (const line of lines) {
    if (isSkipped(line)) continue;
    const folder = walledDetailOfLine(line, gate);
    if (folder === null) continue;
    const detail = folder || null;
    const marks: MarkedSentence[] = marksOfElement(line.element).filter(
      (mark) => mark.from < line.to && mark.to > line.from && askedOf(mark.check, line),
    );
    const target = narrow ? findNarrowTarget(line, narrow) : undefined;
    const pending = target
      ? marks.find(({ check }) => check.id === target.pendingId && check.state === "checking")
          ?.check
      : undefined;
    if (!pending && marks.some(({ check }) => hasVerdict(check) || check.state === "checking"))
      continue;
    const already = marks.some(
      ({ check }) =>
        check.state === "not-checked" &&
        check.reason === "kept-inside" &&
        check.detail === detail &&
        isStanding(line, check),
    );
    if (!already || pending) out.push({ line, detail, ...(pending && { pending }) });
  }
  return out;
}
