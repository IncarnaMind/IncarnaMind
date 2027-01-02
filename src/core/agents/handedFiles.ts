/**
 * `hand_over_file` (#3412): a deck, workbook, Word file or PDF an outside agent made, named by its
 * path on this computer. IncarnaMind reads that one file there, as it reads a Canvas's files
 * (`readNamed`: a regular file, never through a link, within a size), keeps it with each version,
 * and checks it against the User's Documents as "Check someone else's file" does, on the model set
 * up in IncarnaMind and with nothing asked of the User. The same path handed over again by the same
 * agent is the same item: other bytes make its next version, the same bytes say how its check is
 * going, so the agent calls again while it runs. A Word file IncarnaMind writes for the agent
 * (./wordFiles, #3751) is kept and checked the same way.
 */
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { NamedFile } from "../adapters";
import type { HandOverInput } from "../agentFiles/handOver";
import type {
  AgentHandedFileInfo,
  AgentSavedFile,
  AgentToolName,
  Effect,
  HandedFile,
} from "../api";
import { NOT_IN_A_FOLDER_ID } from "../api";
import type { AdmittedPairing } from "./access";
import { clip } from "./access/text";
import type { CallHears } from "./askedChecks";
import { assertHandedPathAllowed, assertNotLibraryCopyPath } from "./conversationFilesFormat";
import { AgentRefusedError, MAX_PATH_CHARS, text } from "./refusals";
import { DEFAULT_RESULT_BOUND, fitWhile, type ResultBound, resultFits } from "./resultBound";

/** The largest file one hand-over reads. */
export const MAX_HANDED_BYTES = 50 * 1024 * 1024;
/** The most hand-overs, new versions and checks asked for together, one pairing makes in an hour. */
export const MAX_HAND_OVERS_AN_HOUR = 60;
/** The calls that hand a file over: a Word file IncarnaMind writes for the agent too (#3751). */
const HAND_OVER_TOOLS: readonly AgentToolName[] = ["hand_over_file", "save_as_word"];
/** The most claims that need a look one answer lists. */
const MAX_LISTED = 30;
const MAX_TITLE_CHARS = 200;
const CLAIM_TEXT_CHARS = 300;
const CLAIM_SAYS_CHARS = 1_000;
const HOUR_MS = 3_600_000;
const MB = 1024 * 1024;

/** A file's name without its folder or extension, at most a title's length. */
export const handedTitleOf = (path: string): string => {
  const name = path.split(/[\\/]/).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : name).trim().slice(0, MAX_TITLE_CHARS);
};

const KIND_OF: Readonly<Record<string, HandedFile["kind"]>> = {
  ".pptx": "pptx",
  ".xlsx": "xlsx",
  ".docx": "docx",
  ".pdf": "pdf",
};

/** Runs `run` once every call before it with the same key has ended. */
export type HandOverTurns = <R>(key: string, run: () => Promise<R>) => Promise<R>;

/** Hand-overs taking turns, shared by every connection of every agent (#3751). */
export function createHandOverTurns(): HandOverTurns {
  const items = new Map<string, Promise<void>>();
  return <R>(key: string, run: () => Promise<R>): Promise<R> => {
    const next = (items.get(key) ?? Promise.resolve()).then(run);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    items.set(key, settled);
    void settled.then(() => {
      if (items.get(key) === settled) items.delete(key);
    });
    return next;
  };
}

/** A claim of the file that needs a look, where it is in the file, and what the check found. */
export interface HandedClaim {
  where: string | null;
  text: string;
  result: string;
  says: string | null;
}

/** A claim as its check found it, with the Documents its result rests on. */
export interface FoundClaim extends HandedClaim {
  documents: readonly string[];
  /** True when the check's own read set is unknown (safe side under a wall, #4050). */
  readSetUnknown?: true;
}

/** How a version's check stands. */
export interface HandedCheck {
  status: "checked" | "running" | "not-checked";
  why: string | null;
  /** User-facing reason for the conversation card; null when nothing should show on the card. */
  cardWhy?: string | null;
  supported: number;
  needLook: number;
  notFound?: number;
  claims: FoundClaim[];
  formulas: {
    workedOut: number;
    notWorkedOut: number;
    differ: { cell: string; saved: string; worked: string }[];
  } | null;
}

/** What the agent reads of a hand-over: its claims, each said only from Documents it reaches. */
export interface AgentHandedFile extends Omit<HandedCheck, "claims" | "cardWhy"> {
  claims: HandedClaim[];
  fileId: string;
  title: string;
  folder: string;
  version: number;
  mindId: string | null;
  /** When not every claim or differing formula fits (#3941): how many remain, and where to read them. */
  left?: string;
}

/** A file's bytes, kept as a version of the item the pairing knows by its path. */
export interface GivenFile {
  /** Where the file is, links followed: what a Linked folder knows it by. */
  place: string;
  /** The file itself, the same by every path to it; its place where that can't be told. */
  same?: string;
  title: string;
  kind: HandedFile["kind"];
  bytes: Uint8Array;
}

/**
 * A hand-over as a call plans it: the path the item is known by, and where a new one goes.
 * `give` makes the bytes once the pairing has a place in its hour, `createdAt` being the item's
 * date, a new one's too; `kept`, once they are kept, what joins the call's result, and the file
 * it saved for the User, if any.
 */
export interface PlannedHandOver<T> {
  path: string;
  folderId: unknown;
  give(
    folder: { id: string | null; name: string },
    createdAt: string,
  ): Promise<{ file: GivenFile; documentIds: readonly string[] }>;
  kept(): Promise<{
    also: T;
    saved?: AgentSavedFile;
    disclosedDocumentIds?: readonly string[];
  }>;
  /**
   * Refuses unless the pairing may still have what the call does: read with the Folder each time
   * the hand-over reads it, after every wait, and again before `kept`.
   */
  stillAllowed?(pairing: AdmittedPairing): void;
  /** Runs once nothing can take the hand-over back any more. */
  settled?(): void;
}

/** What handing a file over did: the item, its version, and the Note its check is in. */
export interface HandOverDone {
  file: HandedFile & { pairingId: string };
  version: number;
  mindId: string | null;
  /** Why no Note was made of it: the file can't be read as its kind, in plain words. */
  unread: string | null;
  /** True when this call kept a new file or new version, false for an identical-bytes poll (#4048). */
  fresh?: boolean;
  /** User-facing reason for the conversation card when different from what the AI reads (#3653). */
  cardUnread?: string | null;
  /** Takes back what this hand-over made, for a refusal after it (#3751); nothing new, nothing to do. */
  undo(): Promise<void>;
  /** Ends any unsettled Not cited mark once the call is accepted (#3860). */
  settle(): void;
}

export interface HandedFileToolDeps {
  readNamed?(path: string, maxBytes: number): Promise<NamedFile>;
  /** The item this pairing handed over from `path`, if there is one. */
  handedAt(pairingId: string, path: string): (HandedFile & { pairingId: string }) | null;
  /** Keeps the bytes as the item's version, new or the same, and makes its check's Note. */
  handOver(input: HandOverInput): Promise<HandOverDone>;
  /** How the check of the Note stands, waiting up to `waitMs` for it to end, within `reach`. */
  handedCheck(
    mindId: string,
    waitMs: number,
    reach: ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<HandedCheck>;
  doneSince(pairingId: string, tools: readonly AgentToolName[], since: string): number;
  folders(): { id: string; name: string }[];
  now(): string;
  handOverTurns: HandOverTurns;
}

export interface HandedFileToolContext {
  /** Result-size bound for the connected AI program (#3941). */
  bound?: ResultBound;
  deps: HandedFileToolDeps;
  t(key: MessageKey, params?: MessageParams): string;
  call<T>(
    tool: AgentToolName,
    summary: string,
    effects: Effect[],
    run: (
      pairing: AdmittedPairing,
      hears: CallHears | null,
    ) => Promise<{
      result: T;
      count: number | null;
      documentIds: string[];
      disclosedDocumentIds?: string[];
      readsUnknown?: boolean;
      summary?: string;
      saved?: AgentSavedFile;
      handed?: AgentHandedFileInfo;
      fileId?: string;
      fileVersion?: number;
    }>,
  ): Promise<T>;
  notStopped(hears: CallHears | null): void;
  reached(pairing: AdmittedPairing): ReadonlySet<string>;
  /** The pairing as it is admitted now: what the User grants it may change while a call waits. */
  again(): AdmittedPairing;
  /** The Documents the pairing reaches. */
  documentsIn(pairing: AdmittedPairing): ReadonlySet<string>;
  /** Whether the pairing reaches the Note. */
  noteReached(pairing: AdmittedPairing, mindId: string): boolean;
  placeToWriteIn(pairing: AdmittedPairing, folderId: unknown): { id: string | null; name: string };
  /** How long a call waits for the check before it answers "running". */
  waitMs: number;
  /**
   * For a Note's conversation, the real path of its own folder: a file is taken only from under
   * it, so nothing the AI's own tools would have asked about reaches the Library unasked (#3653).
   * Null for an agent the User runs, whose files are its own.
   */
  within: string | null;
  /** Mirrored Library subfolder name when `--conversation-files` is on; null when off (#4392). */
  libraryDir?: () => string | null;
  /** Called once a new file or new version lands through `hand_over_file`, for `file_handed_over` usage data (#4048). */
  onHandedFile?(kind: HandedFile["kind"]): void;
  /** Called once a fresh handed-over file or Word version lands, for fix-ask usage data (#4048). */
  onHandedFix?(fileId: string, mindId: string | null, versionKey: string): void;
}

export const WRITES_LIBRARY: Effect = { action: "write", scope: { kind: "library" } };

export function createHandedFileTool(context: HandedFileToolContext) {
  const { deps, t, call } = context;
  /** Hand-overs a pairing has under way, each holding its place in the hour's count until it ends. */
  const underWay = new Map<string, number>();
  let lastDated = Number.NEGATIVE_INFINITY;
  /**
   * A new item's date, a second after the last one given if it would be the same second: a Word
   * file IncarnaMind writes carries its item's date to the second, so the same words saved as two
   * items at once would be one file, which the Library keeps once (#3751).
   */
  const newItemDate = (): string => {
    const now = deps.now();
    const own = Math.floor(Date.parse(now) / 1000);
    lastDated = Math.max(own, lastDated + 1);
    return lastDated === own ? now : new Date(lastDated * 1000).toISOString();
  };
  const release = (pairingId: string) => {
    const left = (underWay.get(pairingId) ?? 1) - 1;
    if (left > 0) underWay.set(pairingId, left);
    else underWay.delete(pairingId);
  };
  const kindOf = (path: string): HandedFile["kind"] => {
    const dot = path.lastIndexOf(".");
    const kind = dot < 0 ? undefined : KIND_OF[path.slice(dot).toLowerCase()];
    if (!kind) throw new AgentRefusedError("invalid", t("agents.handOver.kind"));
    return kind;
  };

  const folderName = (folderId: string | null) =>
    deps.folders().find((folder) => folder.id === folderId)?.name ?? "";

  /**
   * A hand-over made as the call `tool`: refused unless the pairing may write. The item `plan`
   * names keeps its Folder; a new one goes where the plan says. A place in the pairing's hour is
   * taken before the plan gives the bytes, and held until the call ends. Calls for one item go one
   * at a time: the second finds the first's item, its date and its saved file (#3751); so do calls
   * of one file, by any path to it and from any agent, from its hand-over to its answer or its
   * take-back. A refusal after the hand-over takes back what it made.
   */
  function handOver<T extends object>(
    tool: AgentToolName,
    summary: string,
    effects: Effect[],
    plan: (pairing: AdmittedPairing) => PlannedHandOver<T>,
  ): Promise<AgentHandedFile & T> {
    let reserved: string | null = null;
    /** The hand-over in its item's turn, with the grant as it is then: it may have waited. */
    const handedOver = async (planned: PlannedHandOver<T>, hears: CallHears | null) => {
      context.notStopped(hears);
      const pairing = context.again();
      const known = deps.handedAt(pairing.id, planned.path);
      const reached = context.reached(pairing);
      if (
        known &&
        !(known.folderId === null ? reached.has(NOT_IN_A_FOLDER_ID) : reached.has(known.folderId))
      ) {
        throw new AgentRefusedError("not-found", t("agents.handOver.notFound"));
      }
      const folder = known
        ? { id: known.folderId, name: folderName(known.folderId) }
        : context.placeToWriteIn(pairing, planned.folderId);
      const since = new Date(Date.parse(deps.now()) - HOUR_MS).toISOString();
      const going = underWay.get(pairing.id) ?? 0;
      // Calls at once each count before any is recorded: a place is taken before the file is read.
      if (deps.doneSince(pairing.id, HAND_OVER_TOOLS, since) + going >= MAX_HAND_OVERS_AN_HOUR) {
        throw new AgentRefusedError(
          "too-many",
          t("agents.handOver.tooMany", { max: MAX_HAND_OVERS_AN_HOUR }),
        );
      }
      underWay.set(pairing.id, going + 1);
      reserved = pairing.id;
      const createdAt = known?.createdAt ?? (tool === "save_as_word" ? newItemDate() : deps.now());
      context.notStopped(hears);
      const { file, documentIds } = await planned.give(folder, createdAt);
      context.notStopped(hears);
      // Whatever path it was named by and whichever agent named it, one file is one Document.
      return deps.handOverTurns(`place\n${file.same ?? file.place}`, () =>
        keptOrTakenBack(
          planned,
          pairing,
          folder,
          file,
          documentIds,
          known ? null : createdAt,
          hears,
        ),
      );
    };
    const keptOrTakenBack = async (
      planned: PlannedHandOver<T>,
      pairing: AdmittedPairing,
      folder: { id: string | null; name: string },
      file: GivenFile,
      documentIds: readonly string[],
      newItemAt: string | null,
      hears: CallHears | null,
    ) => {
      context.notStopped(hears);
      const done = await deps.handOver({
        pairingId: pairing.id,
        agent: pairing.name,
        path: planned.path,
        connectedAt: pairing.createdAt,
        ...file,
        folderId: folder.id,
        ...(newItemAt !== null && { createdAt: newItemAt }),
        ...(tool === "save_as_word" && { written: true }),
        // The grant as it is when the hand-over's turn comes: the User may have taken it back.
        allowed: () => {
          context.notStopped(hears);
          const now = context.again();
          if (!now.propose) throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
          const reach = context.reached(now);
          if (!(folder.id === null ? reach.has(NOT_IN_A_FOLDER_ID) : reach.has(folder.id))) {
            throw new AgentRefusedError("not-found", t("agents.handOver.notFound"));
          }
          planned.stillAllowed?.(now);
        },
        reaches: (folderId) => {
          const reach = context.reached(context.again());
          return folderId === null ? reach.has(NOT_IN_A_FOLDER_ID) : reach.has(folderId);
        },
        reachesNote: (mindId) => context.noteReached(context.again(), mindId),
        reach: () => context.documentsIn(context.again()),
      });
      try {
        context.notStopped(hears);
        const check: HandedCheck =
          done.mindId === null
            ? {
                status: "not-checked",
                why: done.unread,
                cardWhy: done.cardUnread !== undefined ? done.cardUnread : done.unread,
                supported: 0,
                needLook: 0,
                claims: [],
                formulas: null,
              }
            : await deps.handedCheck(
                done.mindId,
                context.waitMs,
                context.documentsIn(context.again()),
                hears?.signal,
              );
        context.notStopped(hears);
        // What the agent reaches may have changed while the check ran, as check_mind reads it.
        const granted = context.again();
        if (done.mindId !== null && !context.noteReached(granted, done.mindId)) {
          throw new AgentRefusedError("not-found", t("agents.handOver.notFound"));
        }
        planned.stillAllowed?.(granted);
        const inScope = context.documentsIn(granted);
        const claimEntries = check.claims
          .slice(0, MAX_LISTED)
          .map(({ documents, readSetUnknown, ...claim }) => {
            const allowed = documents.every((id) => inScope.has(id));
            const says = allowed && claim.says !== null ? clip(claim.says, CLAIM_SAYS_CHARS) : null;
            return {
              claim: {
                ...claim,
                text: clip(claim.text, CLAIM_TEXT_CHARS),
                says,
              } satisfies HandedClaim,
              documents,
              readSetUnknown: readSetUnknown === true,
              showedSays: says !== null,
            };
          });
        const allClaims = claimEntries.map((each) => each.claim);
        const allDiffer = check.formulas?.differ ?? [];
        const base: Omit<AgentHandedFile, "claims" | "formulas" | "left"> = {
          fileId: done.file.id,
          title: done.file.title,
          // The item's own: a hand-over of a file it saved is answered with that item (#3751).
          folder: folderName(done.file.folderId),
          version: done.version,
          mindId: done.mindId,
          status: check.status,
          why: check.why,
          supported: check.supported,
          needLook: check.needLook,
          ...(check.notFound && { notFound: check.notFound }),
        };
        const handedLeft = (omittedClaims: number, omittedDiffer: number) => {
          const omitted = omittedClaims + omittedDiffer;
          if (omitted === 0) return undefined;
          return done.mindId !== null
            ? t(omitted === 1 ? "agents.handOver.left.one" : "agents.handOver.left.other", {
                count: omitted,
                mindId: done.mindId,
              })
            : t(
                omitted === 1
                  ? "agents.handOver.leftNoNote.one"
                  : "agents.handOver.leftNoNote.other",
                { count: omitted },
              );
        };
        const buildHanded = (claimCount: number, differCount: number): AgentHandedFile => {
          const claims = allClaims.slice(0, claimCount);
          const formulas =
            check.formulas === null
              ? null
              : { ...check.formulas, differ: allDiffer.slice(0, differCount) };
          const left = handedLeft(check.claims.length - claimCount, allDiffer.length - differCount);
          return { ...base, claims, formulas, ...(left !== undefined && { left }) };
        };
        const bound = context.bound ?? DEFAULT_RESULT_BOUND;
        let handed = buildHanded(allClaims.length, allDiffer.length);
        if (!resultFits(handed, bound)) {
          // Fit claims first, leaving room for differing formulas if both are large (#3941).
          const keptDiffer = fitWhile(
            allDiffer.length,
            (differCount) => buildHanded(Math.min(allClaims.length, 5), differCount),
            bound,
          ).count;
          handed = fitWhile(
            allClaims.length,
            (claimCount) => buildHanded(claimCount, keptDiffer),
            bound,
          ).result;
          if (!resultFits(handed, bound)) {
            handed = fitWhile(
              allDiffer.length,
              (differCount) => buildHanded(0, differCount),
              bound,
            ).result;
          }
        }
        const { also, saved, disclosedDocumentIds: disclosedFromKept = [] } = await planned.kept();
        // Once a file is written where the User asked, Stop cannot undo the hand-over (#3653).
        if (!saved) context.notStopped(hears);
        done.settle();
        planned.settled?.();
        if (done.fresh !== false) {
          if (tool === "hand_over_file") context.onHandedFile?.(done.file.kind);
          context.onHandedFix?.(done.file.id, done.mindId, `${done.file.id}:${done.version}`);
        }
        const shownEntries = claimEntries.slice(0, handed.claims.length);
        const disclosedFromClaims: string[] = [];
        let readsUnknown = false;
        for (const entry of shownEntries) {
          if (!entry.showedSays) continue;
          for (const id of entry.documents) disclosedFromClaims.push(id);
          if (entry.readSetUnknown) readsUnknown = true;
        }
        const handedInfo: AgentHandedFileInfo = {
          fileId: done.file.id,
          documentId: done.file.documentId,
          mindId: done.mindId,
          kind: done.file.kind,
          title: done.file.title,
          version: done.version,
          status: check.status,
          why:
            check.cardWhy !== undefined ? check.cardWhy : done.mindId === null ? check.why : null,
        };
        const disclosedAll = [...disclosedFromKept, ...disclosedFromClaims];
        return {
          ...(saved && { saved }),
          handed: handedInfo,
          ...(tool === "hand_over_file" && { summary: done.file.title }),
          fileId: done.file.id,
          fileVersion: done.version,
          result: {
            ...also,
            ...handed,
          },
          count: 1,
          documentIds: [
            ...(done.file.documentId === null ? [] : [done.file.documentId]),
            ...documentIds,
          ],
          ...(disclosedAll.length > 0 && { disclosedDocumentIds: disclosedAll }),
          ...(readsUnknown && { readsUnknown: true }),
        };
      } catch (error) {
        if (error instanceof AgentRefusedError) await done.undo();
        throw error;
      }
    };
    const asked = call(tool, summary, effects, async (called, hears) => {
      context.notStopped(hears);
      if (!called.propose) {
        throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
      }
      const planned = plan(called);
      return deps.handOverTurns(`item\n${called.id}\n${planned.path}`, () =>
        handedOver(planned, hears),
      );
    });
    // Its place in the hour's count is the call's record from now on.
    return asked.finally(() => {
      if (reserved !== null) release(reserved);
    });
  }

  return {
    handOver,

    handOverFile(input: { path?: unknown; folderId?: unknown }): Promise<AgentHandedFile> {
      const named = typeof input?.path === "string" ? handedTitleOf(input.path) : "";
      return handOver("hand_over_file", named, [WRITES_LIBRARY], () => {
        const path = text(input?.path, "path", MAX_PATH_CHARS);
        const mirrored = context.libraryDir?.() ?? null;
        if (mirrored) assertNotLibraryCopyPath(path, context.within, mirrored, t);
        const kind = kindOf(path);
        return {
          path,
          folderId: input?.folderId,
          give: async () => {
            if (!deps.readNamed)
              throw new AgentRefusedError("failed", t("agents.handOver.unavailable"));
            const read = await deps.readNamed(path, MAX_HANDED_BYTES);
            if (read.kind === "too-large") {
              throw new AgentRefusedError(
                "invalid",
                t("agents.handOver.tooLarge", { max: MAX_HANDED_BYTES / MB }),
              );
            }
            if (read.kind !== "read") {
              throw new AgentRefusedError("invalid", t("agents.handOver.unreadable"));
            }
            assertHandedPathAllowed(read.path, context.within, mirrored, t);
            // The file's own name is its title, as a Document's is.
            const title = handedTitleOf(path) || t("agents.handOver.untitled");
            return {
              file: {
                place: read.path,
                ...(read.file !== undefined && { same: read.file }),
                title,
                kind,
                bytes: read.bytes,
              },
              documentIds: [],
            };
          },
          kept: async () => ({ also: {} }),
        };
      });
    },
  };
}
