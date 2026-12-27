import type * as Y from "yjs";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { lineKeys } from "../../../shared/mindCheck";
import { mindScopeIn } from "../../../shared/mindScope";
import type { TextStretch } from "../../api";
import { isLeftOut } from "../../leftOut";
import { libraryVersion } from "../../library/lists";
import { skippedIn } from "../../referenceChecks/list";
import type { MindCheckOptions } from "./mindCheck";
import { type OutsideWallGate, settleWalledInNote } from "./outsideWall";
import { everySentence, selectedSentences, topLevelBlockId } from "./sentences";

export function settleBuiltInWall(
  options: MindCheckOptions,
  mindId: string,
  gate: OutsideWallGate | null,
  allDocuments: boolean,
  select?: {
    stretches?: readonly TextStretch[];
    figureIds?: readonly string[] | null;
    blockIds?: readonly string[] | null;
  },
): number {
  if (!gate) return 0;
  const { empty, check } = options.scopeOf(mindId, allDocuments);
  if (empty) return 0;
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
          !select?.stretches &&
          (isLeftOut(line.element) ||
            lineKeys(line.blockId, line.text).some((key) => skipped.has(key))),
      };
    },
    withResult: options.withResult,
    now: options.now,
  });
}
