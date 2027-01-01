import { type Mind, NOT_IN_A_FOLDER_ID } from "../../api";
import type { UserNameOptions } from "../../meetings/userName";
import { type ChoosingFront, chosenFor } from "../leftOutNote";
import type { AgentMindText } from "../mcpReadMind";
import { safeInlineBreak } from "../namedNotePlaces";
import { InvalidNoteWrite, invalidNoteWrite, refusedChangeProblem } from "../noteWriteRefusal";
import { inlinePictureChars } from "../pictures";
import { ChangeRefused, type NamedOptions, newBlocks } from "../proposals";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import { withoutMarkerLines } from "../replyWritingMarker";
import * as revise from "../reviseProposal";
import type { NoteVisuals } from "../visuals";
import type { AccessStage3 } from "./base";
import type { createCallFormat } from "./callFormat";
import { refuseCallMarkup } from "./changeParse";
import type { createCitationTokens } from "./citationTokens";
import { MAX_DRAFT_CHARS, MAX_TITLE_CHARS, MIND_PAGE_CHARS } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import { pairingReaches, pairingWrote, reachedFolders, sharesAll } from "./reach";

const PIPE_TABLE_SEP = /^\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
// A table's own name, and its status, on the line before its rows (#3958).
const TABLE_NAME_LINE = /^¶\d+[✓✗]?(?: .*)?$/;

export function pipeTableAt(
  markdown: string,
  pos: number,
): { start: number; end: number; headerEnd: number; header: string; name: string } | null {
  const prevGap = markdown.lastIndexOf("\n\n", Math.max(0, pos - 1));
  const start = prevGap === -1 ? 0 : prevGap + 2;
  const nextGap = markdown.indexOf("\n\n", start);
  const end = nextGap === -1 ? markdown.length : nextGap;
  if (pos < start || pos > end) return null;
  const nameEnd = markdown.indexOf("\n", start);
  const named =
    nameEnd !== -1 && nameEnd < end && TABLE_NAME_LINE.test(markdown.slice(start, nameEnd));
  const rowsStart = named ? nameEnd + 1 : start;
  const firstNl = markdown.indexOf("\n", rowsStart);
  if (firstNl === -1 || firstNl >= end) return null;
  const secondNl = markdown.indexOf("\n", firstNl + 1);
  const headerEnd = secondNl === -1 || secondNl > end ? end : secondNl;
  const firstLine = markdown.slice(rowsStart, firstNl);
  const secondLine = markdown.slice(firstNl + 1, headerEnd);
  if (!firstLine.startsWith("|") || !PIPE_TABLE_SEP.test(secondLine)) return null;
  return {
    start,
    end,
    headerEnd,
    header: markdown.slice(start, headerEnd),
    name: named ? markdown.slice(start, nameEnd) : "",
  };
}

export function createNotePaging(
  base: AccessStage3,
  callFormatMod: ReturnType<typeof createCallFormat>,
  citationTokensMod: ReturnType<typeof createCitationTokens>,
) {
  const { deps, fitWhile, grant, lastRead, ownPending, resultFits, t } = base;
  const { clipLabel } = callFormatMod;
  const { tokensIn } = citationTokensMod;
  /** A new Note's name as `create_mind` takes it: text, short enough, none of the call's markup. */
  const draftTitle = (value: unknown): string => {
    const title = text(value, "title", MAX_TITLE_CHARS);
    refuseCallMarkup(title, "title", t);
    return title;
  };
  /** A draft as `create_mind` takes it: text, short enough, none of the call's markup. */
  const draftText = (value: unknown): string => {
    const draft = typeof value === "string" ? value : "";
    if (draft.length > MAX_DRAFT_CHARS + inlinePictureChars(draft)) {
      throw invalidNoteWrite(t, "too-long", "agents.create.tooLong", { max: MAX_DRAFT_CHARS });
    }
    const written = withoutMarkerLines(
      text(value, "markdown", MAX_DRAFT_CHARS + inlinePictureChars(draft)),
    );
    refuseCallMarkup(written, "markdown", t);
    return written;
  };
  /** A draft's new Blocks: each token as `tokens` checked it, pictures and charts from `visuals`. */
  const draftBlocks = (
    written: string,
    tokens: ReturnType<typeof tokensIn>,
    visuals: NoteVisuals,
    userName: string | null = null,
    userNameOptions?: UserNameOptions,
  ): ReturnType<typeof newBlocks> => {
    try {
      return newBlocks(written, t("agents.create.text"), {
        cited: (token) => tokens.get(token)?.cited ?? null,
        notFound: t("agents.answer.notFound"),
        visuals,
        userName,
        ...(userNameOptions && { userNameOptions }),
      });
    } catch (e) {
      if (!(e instanceof ChangeRefused)) throw e;
      throw new InvalidNoteWrite(t(e.key, { name: e.paragraph }), refusedChangeProblem(e.key));
    }
  };
  const wrote = (pairing: AdmittedPairing, mindId: string) => pairingWrote(deps, pairing, mindId);
  const reaches = (pairing: AdmittedPairing, mind: Mind, reached?: ReadonlySet<string>) =>
    pairingReaches(deps, pairing, mind, reached);
  /**
   * A Mind in the pairing's Folders, or in no Folder when the pairing wrote it and reads the
   * Documents there (#3364); otherwise a refusal that tells nothing of the others.
   */
  const mindInScope = (pairing: AdmittedPairing, mindId: string): Mind => {
    const mind = deps.minds().find((each) => each.id === mindId);
    if (!mind || !reaches(pairing, mind)) {
      throw new NotReachedError(t("agents.problem.not-found"));
    }
    return mind;
  };
  /**
   * Where a new Note goes: the Folder named, of those the pairing reaches, the Folders inside its
   * own included (#3394), or the one it was granted; else no Folder, named or not, when the
   * pairing reads the Documents there (#3364).
   */
  const placeToWriteIn = (
    pairing: AdmittedPairing,
    folderId: unknown,
  ): { id: string | null; name: string } => {
    const granted = deps.foldersInScope(pairing.folderIds);
    const reached = reachedFolders(deps, pairing);
    const folders = deps.folders().filter((folder) => reached.has(folder.id));
    const unfiled = reached.has(NOT_IN_A_FOLDER_ID);
    const none = { id: null, name: "" };
    if (folders.length === 0 && !unfiled) {
      throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
    }
    if (folderId === undefined) {
      // Given all, a Note goes where a Note the User makes goes, until the agent names a Folder.
      if (sharesAll(pairing)) return none;
      const [only, ...others] = folders.filter((folder) => granted.includes(folder.id));
      if (only && others.length === 0) return only;
      if (!only) return none;
      throw new AgentRefusedError("invalid", t("agents.create.folder"));
    }
    if (folderId === NOT_IN_A_FOLDER_ID && unfiled) return none;
    const folder = folders.find((each) => each.id === folderId);
    if (!folder) throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
    return folder;
  };
  /**
   * One page of a Mind's text from `offset`, ending at a paragraph or complete table row, never
   * splitting a `¶N` paragraph name, and repeating a pipe table's header on continuation pages (#3918).
   */
  const page = (
    mind: Mind,
    markdown: string,
    offset: number,
    pageChars = MIND_PAGE_CHARS,
    repeatHeader = true,
  ): AgentMindText => {
    const startTable = offset > 0 ? pipeTableAt(markdown, offset) : null;
    const inTable =
      startTable !== null && (markdown[offset] === "\n" ? offset + 1 : offset) < startTable.end;
    const continuesTable = inTable && offset > startTable.headerEnd;
    // A page that starts past a table's name, even inside a header too long to repeat, still
    // says which table its rows are (#3958).
    const pastName =
      inTable && startTable.name !== "" && offset >= startTable.start + startTable.name.length;
    const bodyStart =
      (continuesTable || pastName) && markdown[offset] === "\n" ? offset + 1 : offset;
    const repeated = !inTable
      ? ""
      : continuesTable && repeatHeader
        ? startTable.header
        : pastName
          ? startTable.name
          : "";
    const prefix = repeated ? `${repeated}\n` : "";
    const budget = Math.max(0, pageChars);
    let end = Math.min(markdown.length, bodyStart + budget);
    if (budget > 0 && end < markdown.length) {
      const contentStart = markdown.startsWith("\n\n", bodyStart) ? bodyStart + 2 : bodyStart;
      const endTable = pipeTableAt(markdown, end);
      if (endTable !== null && end > endTable.start && end < endTable.end) {
        const rowEnd = markdown.lastIndexOf("\n", end);
        if (rowEnd <= endTable.headerEnd) {
          const beforeTable =
            endTable.start >= 2 && markdown.slice(endTable.start - 2, endTable.start) === "\n\n"
              ? endTable.start - 2
              : endTable.start;
          if (beforeTable > contentStart) {
            end = beforeTable;
          } else {
            const firstRowEnd = markdown.indexOf("\n", endTable.headerEnd + 1);
            const candidate = firstRowEnd === -1 ? markdown.length : firstRowEnd;
            if (candidate - bodyStart <= budget) end = candidate;
          }
        } else if (rowEnd > contentStart) {
          end = rowEnd;
        } else {
          const nextRowEnd = markdown.indexOf("\n", bodyStart);
          const candidate = nextRowEnd === -1 ? markdown.length : nextRowEnd;
          if (candidate - bodyStart <= budget) end = candidate;
        }
      } else {
        const paragraph = markdown.lastIndexOf("\n\n", end);
        if (paragraph > contentStart) {
          end = paragraph;
        } else {
          const lineEnd = markdown.lastIndexOf("\n", end);
          if (lineEnd > contentStart) {
            end = lineEnd;
          } else {
            end = safeInlineBreak(markdown, contentStart, end);
          }
        }
      }
      if (end < markdown.length && end > bodyStart) {
        end = safeInlineBreak(markdown, bodyStart, end, false);
      }
    }
    const folder = deps.folders().find((each) => each.id === mind.folderId);
    return {
      mindId: mind.id,
      title: clipLabel(mind.title || mind.autoTitle || t("mind.untitled")),
      folder: clipLabel(folder?.name ?? ""),
      markdown: `${prefix}${markdown.slice(bodyStart, end)}`,
      offset,
      nextOffset: end < markdown.length ? end : null,
      ...(end < markdown.length && {
        left: t("agents.mind.left", {
          count: markdown.length - end,
          total: markdown.length,
          offset: end,
        }),
      }),
    };
  };
  /**
   * The longest page of a Note from `offset` whose result, as `wrap` makes it, fits the bound:
   * a Chinese page holds fewer characters than an English one (#3941).
   */
  const fittedPage = <R extends object>(
    mind: Mind,
    markdown: string,
    offset: number,
    wrap: (part: AgentMindText) => R,
  ): R => {
    const withHeader = fitWhile(MIND_PAGE_CHARS, (chars) =>
      wrap(page(mind, markdown, offset, chars, true)),
    );
    if (withHeader.count > 0 && resultFits(withHeader.result)) return withHeader.result;
    // Omit an oversized repeated pipe-table header when it leaves no room for body text so
    // `nextOffset` never advances past Note text the agent didn't receive (#3941).
    const plain = fitWhile(MIND_PAGE_CHARS, (chars) =>
      wrap(page(mind, markdown, offset, chars, false)),
    );
    return plain.result;
  };
  const keptLine = (mindId: string): { kept?: string } =>
    deps.typedInRemoved?.(mindId) ? { kept: t("agents.propose.keptTyping") } : {};
  const peekKeptLine = (mindId: string): { kept?: string } =>
    deps.peekTypedInRemoved?.(mindId) ? { kept: t("agents.propose.keptTyping") } : {};
  const namedPagingHost = {
    pageChars: MIND_PAGE_CHARS,
    pipeTableAt,
    fitWhile,
    resultFits,
    t,
  };
  /**
   * How a Note is named for an agent: its title as ¶0, and in a Note the agent wrote, what the
   * User wrote there marked as theirs (#3371).
   */
  const namingOf = (
    own: boolean,
    mindId?: string,
    rev?: Parameters<typeof revise.withReviseTarget>[1],
    front: ChoosingFront | null = grant?.kind === "conversation" ? grant.front : null,
  ): NamedOptions =>
    revise.namedOptionsFor(
      own,
      ownPending,
      grant,
      mindId,
      rev,
      t,
      deps,
      chosenFor(mindId, front, lastRead.request),
    );
  const versionKey = (pairing: AdmittedPairing, mindId: string) => `${pairing.id}\u0000${mindId}`;
  const reportHookError = (
    hook: string,
    mindId: string,
    pairing: AdmittedPairing,
    error: unknown,
  ) => {
    deps.reportError(
      new Error(`Post-commit hook ${hook} failed for Mind ${mindId} (pairing ${pairing.id})`, {
        cause: error,
      }),
    );
  };
  return {
    draftTitle,
    draftText,
    draftBlocks,
    wrote,
    reaches,
    mindInScope,
    placeToWriteIn,
    PIPE_TABLE_SEP,
    TABLE_NAME_LINE,
    pipeTableAt,
    page,
    fittedPage,
    keptLine,
    peekKeptLine,
    namedPagingHost,
    namingOf,
    versionKey,
    reportHookError,
  };
}
