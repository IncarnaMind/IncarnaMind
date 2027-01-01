import * as Y from "yjs";
import { translate } from "../../../shared/i18n";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeOf } from "../../../shared/mindScope";
import { fingerprintOfBlocks } from "../../../shared/mindState";
import { mindName } from "../../../shared/naming";
import { ANALYSIS_TABLE_ATTRIBUTE, type JudgedWith, type Mind, type SearchScope } from "../../api";
import { walledFirstLineOptions } from "../../checkRecord/firstLineWall";
import { createWallGate, type WallGate } from "../../checkRecord/wallGate";
import { agentWallWording, type WallWording, wallWording } from "../../checkRecord/wallWording";
import { figureSchedule } from "../../figureSchedule";
import { leavesOut } from "../../leftOut";
import { firstLineOf } from "../../mindText";
import { figuresInMind } from "./figureOccurrences";
import { judgedNowSliced } from "./judgedNowAsync";

const LABEL_ONLY_PUNCTUATION = /[\s,.;:·•—–\-/|()[\]{}…，。；：、（）【】]+/gu;

/**
 * An untitled Note's first line with walled Document chips and calculated figures replaced by their
 * withheld labels. When `emptyIfOnlyLabels` is set, a line holding nothing besides withheld labels
 * counts as no name.
 */
export function gatedFirstLine(
  fragment: Y.XmlFragment,
  wallWriting: (WallWording & { gate: WallGate }) | null,
  { emptyIfOnlyLabels = false } = {},
): string {
  const line = firstLineOf(fragment, {
    forAi: true,
    ...(wallWriting && walledFirstLineOptions(wallWriting, true)),
  });
  if (!emptyIfOnlyLabels || !wallWriting || line === "") return line;
  const labels = [wallWriting.withheldLabel(""), wallWriting.deletedLabel].filter(Boolean);
  let rest = line;
  for (const label of labels) rest = rest.replaceAll(label, "");
  if (rest.replace(LABEL_ONLY_PUNCTUATION, "") === "") return "";
  if (rest.trimEnd().endsWith("…")) {
    const stub = rest.replace(/…+$/u, "").trim();
    if (stub !== "" && labels.some((label) => label.startsWith(stub))) return "";
  }
  return line;
}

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
  isLoadedBlock?(mindId: string): boolean;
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
    return deps.peekBlocks(mind.id, (fragment) => gatedFirstLine(fragment, wallWriting));
  };

  /** An untitled Note's first line for a Document or Transcript name (no Folder names). */
  const givenFirstLine = (mindId: string, fragment: Y.XmlFragment): string | null => {
    const wallWriting = wallFigureWritingFor(mindId, wallWording);
    if (!wallWriting && !leavesOut(fragment)) return null;
    return gatedFirstLine(fragment, wallWriting, { emptyIfOnlyLabels: true });
  };

  function readFigureSchedule(mindId: string, known?: KnownFigureScheduleVersions) {
    const mind = deps.getMind(mindId);
    const language = deps.language();
    const run = (
      blocks: Y.XmlFragment,
      scope: SearchScope | null,
      judged?: ReadonlyMap<string, JudgedWith>,
    ) => {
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
                ...walledFirstLineOptions(wallWriting),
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
        ...(judged && { judged }),
      });
    };
    if (known?.blocks) {
      return run(known.blocks, known.blocks.doc ? mindScopeOf(known.blocks.doc) : null);
    }
    const scope = deps.readMindScope(mind.id);
    return deps.readBlocks(mind.id, (blocks) => run(blocks, scope));
  }

  async function readFigureScheduleAsync(mindId: string) {
    if (!deps.isLoadedBlock?.(mindId)) return readFigureSchedule(mindId);
    const mind = deps.getMind(mindId);
    const title = mindName(mind);
    const scope = deps.readMindScope(mind.id);
    let judged: ReadonlyMap<string, JudgedWith> | null = null;
    let basis = "";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!deps.isLoadedBlock?.(mindId)) return readFigureSchedule(mindId);
      const slice = deps.readBlocks(mind.id, (blocks) => ({
        blocks,
        basis: fingerprintOfBlocks(blocks),
      }));
      basis = slice.basis;
      judged = await judgedNowSliced(slice.blocks, title, slice.basis, () =>
        Boolean(deps.isLoadedBlock?.(mindId)),
      );
      if (judged !== null) break;
    }
    return deps.readBlocks(mind.id, (blocks) => {
      const nowBasis = fingerprintOfBlocks(blocks);
      const validJudged = judged !== null && nowBasis === basis ? judged : undefined;
      const language = deps.language();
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
          ? wallFigureWritingFor(mind.id, wallWording)
          : null;
      const resolvedTitle =
        wallWriting && mind.title === ""
          ? mind.autoTitle !== ""
            ? firstLineOf(blocks, { ...walledFirstLineOptions(wallWriting) })
            : ""
          : title;
      const versions = !hasFigures ? new Map<string, string>() : deps.versionsFor(mind.id);
      return figureSchedule({
        mindId: mind.id,
        name: resolvedTitle || translate(language, "mind.untitled"),
        title: resolvedTitle,
        basis: nowBasis,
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
        ...(validJudged && resolvedTitle === title && { judged: validJudged }),
      });
    });
  }

  return {
    wallFigureWritingFor,
    gatedAutoTitle,
    givenFirstLine,
    readFigureSchedule,
    readFigureScheduleAsync,
  };
}
