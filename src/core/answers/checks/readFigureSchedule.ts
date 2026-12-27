import * as Y from "yjs";
import { translate } from "../../../shared/i18n";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeOf } from "../../../shared/mindScope";
import { fingerprintOfBlocks } from "../../../shared/mindState";
import { mindName } from "../../../shared/naming";
import { ANALYSIS_TABLE_ATTRIBUTE, type Mind, type SearchScope } from "../../api";
import { createWallGate } from "../../checkRecord/wallGate";
import { agentWallWording, wallWording, withheldChipText } from "../../checkRecord/wallWording";
import { gatedFigureText } from "../../exports/figures";
import { figureSchedule } from "../../figureSchedule";
import { firstLineOf } from "../../mindText";
import { figuresInMind } from "./figureOccurrences";

export interface FigureScheduleReaderDeps {
  hasWallOutside(mindId: string): boolean;
  mayRecheckIn(mindId: string, documentId: string): boolean;
  walledFolderName(documentId: string): string | null;
  /** Whether the Note may hold Blocks the User left out of what an AI is given. */
  mayLeaveOut(mindId: string): boolean;
  documentNames(): readonly { id: string; contentHash: string }[];
  getMind(mindId: string): Mind;
  readMindScope(mindId: string): SearchScope | null;
  language(): Parameters<typeof translate>[0];
  personId(): string | null;
  peekBlocks<T>(mindId: string, fn: (fragment: Y.XmlFragment) => T): T;
  readBlocks<T>(mindId: string, fn: (blocks: Y.XmlFragment) => T): T;
  versionsFor(mindId: string | null): ReadonlyMap<string, string>;
  scheduleDocuments: Parameters<typeof figureSchedule>[0]["documents"];
}

export interface KnownFigureScheduleVersions {
  documents: readonly { id: string; contentHash: string }[];
  libraryVersion: string | (() => string | null | undefined) | null;
  /** Already-decoded Note blocks when the caller has them open (#4376). */
  blocks?: Y.XmlFragment;
}

export function createFigureScheduleReader(deps: FigureScheduleReaderDeps) {
  const wallFigureWritingFor = (
    mindId: string,
    /** Whose words: the User's own AI's, or a file's. */
    wording: typeof wallWording,
    knownDocs?: readonly { id: string; contentHash: string }[],
  ) => {
    if (!deps.hasWallOutside(mindId)) return null;
    const language = deps.language();
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    return {
      gate: createWallGate({
        documents: knownDocs ?? deps.documentNames(),
        keptInside: (documentId) =>
          deps.mayRecheckIn(mindId, documentId) ? null : (deps.walledFolderName(documentId) ?? ""),
        hasWall: true,
      }),
      ...wording(t),
    };
  };

  /** An untitled Note's name as an agent may read it. */
  const gatedAutoTitle = (mind: Mind): string => {
    if (mind.title !== "" || mind.autoTitle === "") return mind.autoTitle;
    const wallWriting = wallFigureWritingFor(mind.id, agentWallWording);
    if (!wallWriting && !deps.mayLeaveOut(mind.id)) return mind.autoTitle;
    return deps.peekBlocks(mind.id, (fragment) =>
      firstLineOf(fragment, {
        forAi: true,
        ...(wallWriting && {
          figureText: (element) => gatedFigureText(element, wallWriting, true),
          withheldDocumentChip: (element) =>
            withheldChipText(element, wallWriting.gate, wallWriting),
        }),
      }),
    );
  };

  function readFigureSchedule(mindId: string, known?: KnownFigureScheduleVersions) {
    const mind = deps.getMind(mindId);
    const language = deps.language();
    const run = (blocks: Y.XmlFragment, scope: SearchScope | null) => {
      const hasFigures =
        figuresInMind(blocks).length > 0 ||
        blocks
          .toArray()
          .some(
            (b) =>
              b instanceof Y.XmlElement &&
              b.nodeName === "table" &&
              b.getAttribute(ANALYSIS_TABLE_ATTRIBUTE) != null,
          );
      const wallWriting =
        mind.title === "" && mind.autoTitle !== ""
          ? wallFigureWritingFor(mind.id, wallWording, known?.documents)
          : null;
      const resolvedTitle =
        wallWriting && mind.title === ""
          ? mind.autoTitle !== ""
            ? firstLineOf(blocks, {
                figureText: (element) => gatedFigureText(element, wallWriting),
                withheldDocumentChip: (element) =>
                  withheldChipText(element, wallWriting.gate, wallWriting),
              })
            : ""
          : mindName(mind);
      const versions = !hasFigures
        ? new Map<string, string>()
        : known
          ? versionsWithLibrary(known.documents, known.libraryVersion)
          : deps.versionsFor(mind.id);
      return figureSchedule({
        mindId: mind.id,
        name: resolvedTitle || translate(language, "mind.untitled"),
        title: resolvedTitle,
        basis: fingerprintOfBlocks(blocks),
        blocks,
        versions,
        folderId: mind.folderId,
        scope,
        personId: deps.personId(),
        language,
        keptInside: (documentId) =>
          deps.mayRecheckIn(mind.id, documentId)
            ? null
            : (deps.walledFolderName(documentId) ?? documentId),
        documents: deps.scheduleDocuments,
      });
    };
    if (known?.blocks) {
      return run(known.blocks, known.blocks.doc ? mindScopeOf(known.blocks.doc) : null);
    }
    const scope = deps.readMindScope(mind.id);
    return deps.readBlocks(mind.id, (blocks) => run(blocks, scope));
  }

  return { wallFigureWritingFor, gatedAutoTitle, readFigureSchedule };
}
