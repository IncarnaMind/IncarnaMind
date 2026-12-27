import type * as Y from "yjs";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { lineKeys } from "../../../shared/mindCheck";
import { mindScopeIn } from "../../../shared/mindScope";
import type { TextStretch } from "../../api";
import { isLeftOut } from "../../leftOut";
import { libraryVersion } from "../../library/lists";
import { recordCiteSpans } from "../../recordCites/parser";
import { skippedIn } from "../../referenceChecks/list";
import type { MindCheckOptions } from "./mindCheck";
import type { parseCheckMind } from "./mindCheckParse";
import {
  isWalledLine,
  type OutsideWallGate,
  settleWalledInNote,
  walledDetailOfSpan,
} from "./outsideWall";
import {
  everySentence,
  noteTextOf,
  type SelectedSentence,
  selectedSentences,
  topLevelBlockId,
} from "./sentences";

/**
 * Whether the wall settles `line` before a run. One that only cites a Document kept inside goes
 * on to the run when it holds record cites: each of those is judged on its own.
 */
export const settledByWall = (line: SelectedSentence, gate: OutsideWallGate | null): boolean =>
  gate !== null &&
  isWalledLine(line, gate) &&
  (walledDetailOfSpan(line.element, line.from, line.to, gate) !== null ||
    recordCiteSpans(noteTextOf(line)).length === 0);

export function settleBuiltInWall(
  options: MindCheckOptions,
  mindId: string,
  gate: OutsideWallGate | null,
  allDocuments: boolean,
  select?: {
    stretches?: readonly TextStretch[];
    figureIds?: readonly string[] | null;
    blockIds?: readonly string[] | null;
    duringRun?: boolean;
  },
): number {
  if (!gate) return 0;
  const { empty, check } = options.scopeOf(mindId, allDocuments);
  if (empty && !select?.duringRun) return 0;
  const reader = {
    versions: versionsWithLibrary(
      options.documentVersions(),
      options.libraryLists ? libraryVersion(options.libraryLists(mindId)) : null,
    ),
    folderId: options.mindFolder(mindId),
    scope: options.content.readSettings(mindId, mindScopeIn),
    reach: null,
    title: options.mindTitle?.(mindId) ?? "",
  };
  return settleWalledInNote({
    mindId,
    agent: null,
    gate,
    scope: check.marked,
    reader,
    content: options.content,
    readLines: (blocks: Y.XmlFragment) => {
      const skipped = skippedIn(blocks);
      const chosen = select?.stretches ? selectedSentences(blocks, select.stretches) : null;
      const lines = chosen ? (chosen.ok ? chosen.sentences : []) : everySentence(blocks);
      return {
        lines: lines
          .filter(
            (line) =>
              (!select?.blockIds || select.blockIds.includes(topLevelBlockId(line))) &&
              (!select?.figureIds ||
                line.figures?.some((figure) => select.figureIds?.includes(figure.id))),
          )
          .map((line) => ({ ...line, said: line.text })),
        isSkipped: (line) =>
          !settledByWall(line, gate) ||
          (!select?.stretches &&
            (isLeftOut(line.element) ||
              lineKeys(line.blockId, line.text).some((key) => skipped.has(key)))),
      };
    },
    withResult: options.withResult,
    now: options.now,
  });
}

export function settleBuiltInSelection(
  options: MindCheckOptions,
  input: ReturnType<typeof parseCheckMind>,
  duringRun = false,
): number {
  return settleBuiltInWall(
    options,
    input.mindId,
    options.wallGateFor?.(input.mindId) ?? null,
    input.allDocuments,
    {
      figureIds: input.figureIds,
      blockIds: input.blockIds,
      duringRun,
    },
  );
}
