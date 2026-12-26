import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { readChart } from "../../../shared/charts";
import { replyTurnIdOf } from "../../agents/askedChecks";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  type ClaimCheckAttributes,
  type ClaimCheckResult,
  type ClaimCheckScope,
  DOCUMENT_CHIP_NODE,
} from "../../api";
import { createWallGate, type WallGate } from "../../checkRecord/wallGate";
import {
  chartWalledFolder,
  chipWalledFolder,
  figureWalledFolder,
  isChartBehindWall,
} from "../../checkRecord/wallWording";
import { NotFoundError } from "../../errors";
import type { MindContent } from "../../mindContent";
import { layout } from "../../proposals/write";
import { askedIn, askedOf } from "./checkingMark";
import { landResult } from "./landingKeep";
import { outsidePendingMark } from "./outsideMark";
import { type MarkedSentence, marksOfElement, type SelectedSentence } from "./sentences";
import { type Reader, readingOf } from "./standing";

export interface OutsideWallOmit {
  readonly elements: ReadonlySet<Y.XmlElement>;
  readonly gate: WallGate;
}

export interface ChecksWallDeps {
  hasWallOutside?(mindId: string): boolean;
  mayRecheckIn?(mindId: string, documentId: string): boolean;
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

/** True when `line` holds a walled chart, figure or chip under `gate`. */
export const isWalledLine = (
  line: Pick<SelectedSentence, "element" | "from" | "to">,
  gate: WallGate | null,
): boolean => gate !== null && !gate.seesAllDocuments && walledDetailOfLine(line, gate) !== null;
export function outsideWallGateFor(mindId: string, deps: ChecksWallDeps): WallGate | null {
  const docs = deps.documents.names();
  const hasWall = deps.hasWallOutside
    ? deps.hasWallOutside(mindId)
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

/**
 * Blocked Folder name if `[from, to)` in `element` holds a walled chart, calculated figure or
 * Document chip (`""` when the Folder name isn't known); null when open. Plain Citations are not
 * checked here.
 */
export function walledDetailOfSpan(
  element: Y.XmlElement,
  from: number,
  to: number,
  gate: WallGate,
): string | null {
  if (gate.seesAllDocuments) return null;
  if (element.nodeName === CHART_NODE) {
    return chartWalledFolder(readChart(element.getAttributes()), gate, element.doc);
  }
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlElement) || start < from || start >= to) continue;
    if (node.nodeName === CALCULATED_FIGURE_NODE) {
      const folder = figureWalledFolder(node, gate);
      if (folder !== null) return folder;
    } else if (node.nodeName === DOCUMENT_CHIP_NODE) {
      const folder = chipWalledFolder(node, gate);
      if (folder !== null) return folder;
    }
  }
  return null;
}

/** Blocked Folder name for a check sentence holding a walled chart, figure or chip; null when open. */
export const walledDetailOfLine = (
  line: Pick<SelectedSentence, "element" | "from" | "to">,
  gate: WallGate,
): string | null => walledDetailOfSpan(line.element, line.from, line.to, gate);

/** Every Block element in `blocks` holding a walled chart, calculated figure or Document chip. */
export function walledElementsIn(blocks: Y.XmlFragment, gate: WallGate): ReadonlySet<Y.XmlElement> {
  const out = new Set<Y.XmlElement>();
  if (gate.seesAllDocuments) return out;
  const visit = (node: Y.XmlElement) => {
    if (node.nodeName === CHART_NODE) {
      if (isChartBehindWall(readChart(node.getAttributes()), gate, node.doc)) out.add(node);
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
  gate: WallGate | null,
): OutsideWallOmit | undefined {
  if (!gate || gate.seesAllDocuments) return undefined;
  const elements = walledElementsIn(blocks, gate);
  return elements.size > 0 ? { elements, gate } : undefined;
}

/**
 * Settles any unskipped walled chart, calculated-figure or Document-chip sentence in `mindId` as
 * Not checked (`kept-inside`) when not already carrying a matching standing mark.
 */
export function settleWalledInNote<L extends SelectedSentence & { said: string }>(params: {
  mindId: string;
  agent: string;
  gate: WallGate;
  scope: ClaimCheckScope;
  reader: Reader;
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
}): void {
  const { mindId, agent, gate, scope, reader, content, readLines, withResult, now } = params;
  if (gate.seesAllDocuments) return;
  const collect = (blocks: Y.XmlFragment) => {
    const { lines, isSkipped } = readLines(blocks);
    const read = readingOf(blocks, reader);
    return walledLinesToSettle(
      lines,
      isSkipped,
      gate,
      (line, check) => read.ofSentence(line, check).state !== "needs-recheck",
    );
  };
  if (content.read(mindId, collect).length === 0) return;
  const at = now().toISOString();
  const request = randomUUID();
  content.edit(mindId, (blocks) => {
    for (const { line, detail } of collect(blocks)) {
      const mark = outsidePendingMark({
        id: randomUUID(),
        request,
        agent,
        ...askedIn(line),
        scope,
        checkedAt: at,
      });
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
  });
}

/** Unskipped lines holding a walled chart, figure or chip that do not yet carry a matching kept-inside mark. */
export function walledLinesToSettle<L extends SelectedSentence>(
  lines: readonly L[],
  isSkipped: (line: L) => boolean,
  gate: WallGate,
  isStanding: (line: L, check: ClaimCheckAttributes) => boolean,
): { line: L; detail: string | null }[] {
  if (gate.seesAllDocuments) return [];
  const out: { line: L; detail: string | null }[] = [];
  for (const line of lines) {
    if (isSkipped(line)) continue;
    const folder = walledDetailOfLine(line, gate);
    if (folder === null) continue;
    const detail = folder || null;
    const marks: MarkedSentence[] = marksOfElement(line.element).filter(
      (mark) => mark.from < line.to && mark.to > line.from && askedOf(mark.check, line),
    );
    const already = marks.some(
      ({ check }) =>
        check.state === "not-checked" &&
        check.reason === "kept-inside" &&
        check.detail === detail &&
        isStanding(line, check),
    );
    if (!already) out.push({ line, detail });
  }
  return out;
}
