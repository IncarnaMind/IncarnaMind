/**
 * Whether a note is done (#1915), one rule for the corner badge, Home's Recent row and
 * the Export menu: "Claims not checked" while a claim has no check (none yet, or one this Note has
 * never had checked), "{n} need a look" while a check found a problem, then what wasn't checked
 * and what can be cited (#3358), "{n} can be cited" while nothing more pressing is left but
 * sentences Supported, not yet cited (#3019), and "Checked {time}" once every claim is covered,
 * naming what can be cited, the files the checks couldn't read and the sentences a check couldn't
 * settle or a change made need one. It reads `noteHealth`, the one count
 * (#1909). A sentence kept as the User's view counts as handled and is named in the card.
 */

import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  type CellFigurePlace,
  type FigureFootingNow,
  type JudgedWith,
  type KeptCitationText,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type UnreadFile,
} from "../../core/api";
import type { Language } from "../../core/language";
import { liveVersions, tableShownIn } from "../../shared/analysisTables";
import { appRecordLinesOf } from "../../shared/appRecordLines";
import { citationState, type LiveDocument } from "../../shared/citations";
import { checkSearchedNarrowerThanAll } from "../../shared/claimChecks";
import { formatDateTime } from "../../shared/dates";
import { keptBinding } from "../../shared/figureRuns";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { mindCheckOf } from "../../shared/mindCheck";
import { mindScopeOf } from "../../shared/mindScope";
import { checkUnreadOf } from "../../shared/unreadFiles";
import { namedUnreadPlaces, type UnreadPlace, unreadPlacesParts } from "../../shared/unreadWords";
import { type Verification, verificationOf } from "../../shared/verification";
import { type WordFileState, wordFileState } from "../../shared/wordFileState";
import { claimsOf, figurePlacesOf, type ShownClaim } from "./editor/claimChecks";
import { type CheckRow, checkRows, type NoteHealth, noteHealth } from "./editor/healthCounts";
import { noteExtensions } from "./editor/noteSchema";
import { opinionSentenceRanges } from "./editor/opinionLocations";
import { keptInsideName } from "./walls";

export type NoteStateKind = "not-checked" | "needs-look" | "not-yet-cited" | "checked";

/** The mark the state speaks for: the worst of what it found, as the margin draws it. */
export type NoteStateMark =
  | "contradicted"
  | "unsupported"
  | "notFound"
  | "notChecked"
  | "recheck"
  | "notYetCited"
  | "checked";

export interface NoteState {
  kind: NoteStateKind;
  /** The claims that need a look: unsupported, contradicted, or a Citation not found. */
  look: number;
  tone: "neutral" | "warning" | "error" | "success";
  mark: NoteStateMark;
  /** The newest check among the claims that now hold (ISO 8601): the green's time. */
  checkedAt: string | null;
  /**
   * The files the check badge's card names (#740): a narrow-scope check's unread files when one
   * could hold the evidence, else every file the checks couldn't read. The Saved line counts
   * this same list.
   */
  unread: number;
  /** Whether a file the checks couldn't read could hold evidence they looked for: one of them searched a scope narrower than all Documents. */
  unreadMatters: boolean;
  /** The claims a check reads: with none, there is nothing to say. */
  checkable: number;
  /** Sentences whose check couldn't settle them, named after the time: something is left, not the whole Note. */
  cantCheck: number;
  /** Sentences whose figure an Analysis gave and IncarnaMind didn't work out again, named after the time (#2378). */
  notRecalculated: number;
  /** Sentences a change made since their check, named after the time while the rest holds. */
  needsCheck: number;
  /** Sentences Supported, not yet cited (#3019): with nothing more pressing, the state names them. */
  notYetCited: number;
  /** Those and the supported sentences with a Passage to add (#3358): what the state says can be cited. */
  canBeCited: number;
  /** The sentences no check has covered yet: the count a bare "Not checked" gives (#3212). */
  toCheck: number;
  /** The sentences the card's not-checked row counts, which a Note that needs a look names too (#3358). */
  notChecked: number;
  /** The results out of date since, by a change to what they rest on, and those of them in `look`. */
  outdated?: { all: number; look: number };
  /** Retryable failed checks inside `notChecked` (e.g. no-evidence), not caused by a later edit. */
  unsettledFailed?: number;
  /** The places that say something and no check reads (#4978): with one, never the green. */
  unreadPlaces?: readonly UnreadPlace[];
}

/**
 * The state from `noteHealth` alone. Null when a check reads nothing: a note of headings, or
 * one whose every sentence is kept as the User's view, has nothing to show. "Claims not checked" while a
 * claim has no check a run could not settle: none yet, one that failed in a way a retry can, one
 * whose Sentence or Document changed, or one a run is checking right now. When at least one claim
 * a check covered holds, and all that is left is a result a re-run cannot settle or a change to a
 * checked sentence, the state is Checked and names what is left after its time; with nothing
 * covered it stays Not checked. Unread files that could hold the evidence — a check searched a
 * scope narrower than all Documents — keep the state amber and are named, even beside the green's
 * caveats; files only a search of all Documents couldn't read stay in the green's count, and the
 * card and the Saved line name them in every state. Its green is the ✓ every place shows, Home's
 * row and both Check buttons alike: only with no sentence left to check and none a check couldn't
 * settle (#3986). `differs` counts a workbook's formulas whose saved result differs, which need a
 * look as its claims do (#3278), also in one with nothing typed in to check.
 */
export function noteStateOf(
  health: NoteHealth,
  unread = 0,
  narrowUnread = 0,
  differs = 0,
): NoteState | null {
  const unreadMatters = narrowUnread > 0;
  if (health.checkable === 0 && differs === 0) return null;
  const look = health.lookClaims.length + differs;
  const rows = checkRows(health);
  const rowCount = (name: CheckRow) => rows.find((each) => each.row === name)?.places.length ?? 0;
  const unsettledFailed =
    health.failed.length - health.uncheckable.length - health.notRecalculated.length;
  const base = {
    checkedAt: health.checkedAt,
    unread: unreadMatters ? narrowUnread : unread,
    unreadMatters,
    checkable: health.checkable,
    cantCheck: 0,
    notRecalculated: 0,
    needsCheck: 0,
    notYetCited: health.notYetCited.length,
    canBeCited: health.notYetCited.length + health.citable.length,
    toCheck: health.toCheck.length,
    notChecked: rowCount("toCheck"),
    ...(health.outdated && {
      outdated: { all: health.outdated.length, look: health.outdatedLook?.length ?? 0 },
    }),
    ...(unsettledFailed > 0 && { unsettledFailed }),
    ...namedUnreadPlaces(health),
  };
  const waiting: NoteStateMark = health.recheck.length > 0 ? "recheck" : "notChecked";
  // Never the green while a sentence is Supported, not yet cited: the state names them (#3019).
  const rested = (state: NoteState): NoteState =>
    state.notYetCited > 0
      ? { ...state, kind: "not-yet-cited", tone: "neutral", mark: "notYetCited" }
      : state.cantCheck + state.notRecalculated + state.notChecked > 0 || state.unreadPlaces
        ? { ...state, tone: "neutral", mark: waiting }
        : state;
  if (health.contradicted.length > 0) {
    return {
      ...base,
      kind: "needs-look",
      look,
      cantCheck: rowCount("cantCheck"),
      tone: "error",
      mark: "contradicted",
    };
  }
  if (look > 0) {
    const mark: NoteStateMark =
      health.unsupported.length > 0
        ? "unsupported"
        : health.outdatedLook?.length === look
          ? "recheck"
          : "notFound";
    return {
      ...base,
      kind: "needs-look",
      look,
      cantCheck: rowCount("cantCheck"),
      tone: "warning",
      mark,
    };
  }
  if (health.checking.length > 0) {
    return { ...base, kind: "not-checked", look: 0, tone: "neutral", mark: waiting };
  }
  if (health.toCheck.length > 0) {
    // A claim a check covered holds; what a check could not settle, or a change made need one,
    // is named beside it rather than turning the whole Note back to Not checked (#2313).
    const settled =
      health.uncheckable.length + health.edited.length + health.notRecalculated.length;
    // A figure an Analysis gave that couldn't be worked out again is settled as well as it can be,
    // but earns no ✓: only a verdict a check gave does (#2378), as Supported, not yet cited is.
    if (health.supported + health.notYetCited.length > 0 && settled === health.toCheck.length) {
      // A file a narrow check couldn't read could hold the evidence: the unread reading keeps the Note amber.
      if (unreadMatters) {
        return {
          ...base,
          kind: "needs-look",
          look: 0,
          tone: "warning",
          mark: "notChecked",
        };
      }
      return rested({
        ...base,
        kind: "checked",
        look: 0,
        tone: "success",
        mark: "checked",
        cantCheck: health.uncheckable.length,
        notRecalculated: health.notRecalculated.length,
        needsCheck: health.edited.length,
      });
    }
    // Nothing to fix and nothing earned: the Note rests on what wasn't recalculated, never on ✓.
    if (
      health.notRecalculated.length > 0 &&
      settled === health.toCheck.length &&
      health.uncheckable.length + health.edited.length === 0 &&
      !unreadMatters
    ) {
      return {
        ...base,
        kind: "not-checked",
        look: 0,
        tone: "neutral",
        mark: "notChecked",
        notRecalculated: health.notRecalculated.length,
      };
    }
    return { ...base, kind: "not-checked", look: 0, tone: "neutral", mark: waiting };
  }
  if (unreadMatters) {
    return {
      ...base,
      kind: "needs-look",
      look: 0,
      tone: "warning",
      mark: "notChecked",
    };
  }
  return rested({ ...base, kind: "checked", look: 0, tone: "success", mark: "checked" });
}

/**
 * Whether the state's own line names its unread files: in green, every one, or in amber only
 * those a narrow check missed (#740). The Saved line always counts them when there are any.
 */
export function noteStateShowsUnread(state: NoteState): boolean {
  return (
    state.unread > 0 &&
    (state.kind === "checked" ||
      state.kind === "not-yet-cited" ||
      (state.kind === "needs-look" && state.unreadMatters))
  );
}

/** The checks that looked in a scope narrower than all Documents: a Folder, a Tag, or Documents the User picked. */
function narrowRequestsOf(claims: readonly ShownClaim[]): string[] {
  return [
    ...new Set(
      claims
        .filter((claim) => checkSearchedNarrowerThanAll(claim.check.scope))
        .map((claim) => claim.check.request)
        .filter((request) => request !== ""),
    ),
  ];
}

/**
 * The files the check card's unread line names: only those that keep the Note amber, or every
 * file its checks couldn't read when they don't (D261).
 */
export function unreadForCard(
  all: readonly UnreadFile[],
  narrow: readonly UnreadFile[],
  state: NoteState | null,
): readonly UnreadFile[] {
  return state?.unreadMatters === true ? narrow : all;
}

export type NoteReading = ReturnType<typeof readNoteState>;

/**
 * The sentences a Note says are not checked yet, the one count Home's row and both Check buttons
 * say (#3986): the card's not-checked row; in a Note not checked whose every sentence left is one
 * a check couldn't settle, those; none while it says the figures not recalculated instead.
 */
export function notCheckedOf(state: NoteState): number {
  if (state.kind !== "not-checked") return state.notChecked;
  if (state.notRecalculated > 0) return 0;
  return state.notChecked > 0 ? state.notChecked : state.toCheck;
}

/** Whether the sentences the not-checked row counts are all ones to check again: out of date, none never checked. */
export const allOutdated = ({ notChecked, outdated }: NoteState): boolean =>
  notChecked > 0 && outdated !== undefined && outdated.all - outdated.look === notChecked;

/** That row in words, as every line that names it says it. */
export function notCheckedWords(state: NoteState, t: Translate, language: Language): string {
  const row = allOutdated(state) ? "checks.row.outdated" : "checks.row.notChecked";
  return t(state.notChecked === 1 ? `${row}.one` : row, {
    count: new Intl.NumberFormat(language).format(state.notChecked),
  });
}

/** A workbook's formulas that differ from their saved result or leave a figure out, which `noteStateOf` counts as needing a look. */
export const differsOf = (verification: Verification | null): number =>
  (verification?.workbook?.differs.length ?? 0) + (verification?.workbook?.leftOut?.length ?? 0);

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** The state's words, part by part: "Checked 14:25", "3 files couldn't be read" (#740, D261). */
export function noteStateParts(
  state: NoteState,
  t: Translate,
  language: Language,
  now?: Date,
): readonly string[] {
  const count = (value: number) => new Intl.NumberFormat(language).format(value);
  const unread = noteStateShowsUnread(state) ? noteStateUnreadWords(state, t, language) : null;
  const citable =
    state.canBeCited > 0
      ? [
          t(state.canBeCited === 1 ? "health.state.canBeCited.one" : "health.state.canBeCited", {
            count: count(state.canBeCited),
          }),
        ]
      : [];
  if (state.kind === "not-checked")
    return [
      state.notRecalculated > 0
        ? t(
            state.notRecalculated === 1
              ? "health.state.notRecalculated.one"
              : "health.state.notRecalculated",
            { count: count(state.notRecalculated) },
          )
        : allOutdated(state)
          ? notCheckedWords(state, t, language)
          : notCheckedOf(state) > 0
            ? t(notCheckedOf(state) === 1 ? "health.toCheck.one" : "health.toCheck", {
                count: count(notCheckedOf(state)),
              })
            : t("health.state.notChecked"),
      ...citable,
      ...unreadPlacesParts(state, t, language),
    ];
  if (state.kind === "needs-look") {
    const parts: string[] = [];
    if (state.look > 0) {
      parts.push(
        t(state.look === 1 ? "health.state.look.one" : "health.state.look", {
          count: count(state.look),
        }),
      );
      if (state.notChecked > 0) parts.push(notCheckedWords(state, t, language));
      if (state.cantCheck > 0)
        parts.push(
          t(state.cantCheck === 1 ? "checks.row.cantCheck.one" : "checks.row.cantCheck", {
            count: count(state.cantCheck),
          }),
        );
      parts.push(...citable);
    }
    if (unread !== null) parts.push(unread);
    return [...parts, ...unreadPlacesParts(state, t, language)];
  }
  const time =
    state.checkedAt === null ? "" : formatDateTime(state.checkedAt, language, now ? { now } : {});
  const said =
    state.kind === "not-yet-cited"
      ? citable
      : [
          time === "" ? t("health.state.checked.noTime") : t("health.state.checked", { time }),
          ...citable,
        ];
  return [
    ...said,
    ...(unread === null ? [] : [unread]),
    ...(state.cantCheck > 0
      ? [
          t(state.cantCheck === 1 ? "health.state.cantCheck.one" : "health.state.cantCheck", {
            count: count(state.cantCheck),
          }),
        ]
      : []),
    ...(state.notRecalculated > 0
      ? [
          t(
            state.notRecalculated === 1
              ? "health.state.notRecalculated.one"
              : "health.state.notRecalculated",
            { count: count(state.notRecalculated) },
          ),
        ]
      : []),
    ...(state.needsCheck > 0
      ? [
          t(state.needsCheck === 1 ? "health.state.needsCheck.one" : "health.state.needsCheck", {
            count: count(state.needsCheck),
          }),
        ]
      : []),
    ...unreadPlacesParts(state, t, language),
  ];
}

/**
 * The Export menu's line for a Note (D266), never a block on the export: nothing for a Note that
 * reads Checked, caveats or not; the state's words with Show where the card has rows to open;
 * the sentences still to check, or "Not checked since your last edit", with Check first
 * (#3212). `action` says what its press does.
 */
export function exportStateLine(
  state: NoteState | null,
  toCheck: number,
  t: Translate,
  language: Language,
): { label: string; action: "show" | "check" } | null {
  if (state === null || state.kind === "checked") return null;
  if (state.kind === "needs-look" || state.kind === "not-yet-cited")
    return {
      label: `${noteStateParts(state, t, language).join(" · ")} · ${t("export.show")}`,
      action: "show",
    };
  return {
    label:
      toCheck > 0
        ? `${t(toCheck === 1 ? "health.toCheck.one" : "health.toCheck", {
            count: new Intl.NumberFormat(language).format(toCheck),
          })} · ${t("export.checkFirstAction")}`
        : t("export.checkFirst"),
    action: "check",
  };
}

/**
 * "3 files couldn't be read": the check badge's card list, which the Saved line counts (#740);
 * null when it names none. Every state counts them, so a Note that needs a look or is Not
 * checked still says what the card names.
 */
export function noteStateUnreadWords(
  state: NoteState,
  t: Translate,
  language: Language,
): string | null {
  if (state.unread === 0) return null;
  const count = new Intl.NumberFormat(language).format(state.unread);
  return t(state.unread === 1 ? "unread.count.one" : "unread.count", { count });
}

let schema: ReturnType<typeof getSchema> | undefined;

const yieldRendererTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const YIELD_BYTES = 100_000;

/**
 * A Note's stored content as its state is read from it (`MindContentSnapshot`), and what each
 * result would be judged with now, by its id, as the core works it out (`JudgedWithNow`, #3986).
 * Without it, each result reads as stored.
 */
export type NoteSnapshot = Pick<MindContentSnapshot, "state" | "cellFigures" | "footing"> & {
  judged?: Readonly<Record<string, JudgedWith>>;
};

interface ParsedNote {
  doc: Y.Doc;
  root: ReturnType<typeof yXmlFragmentToProseMirrorRootNode>;
  scope: ReturnType<typeof mindScopeOf>;
  skipped: ReadonlySet<string>;
  unchecked: ReadonlySet<string>;
  uncheckedBlocks: ReadonlySet<string>;
  omitted: ReturnType<typeof opinionSentenceRanges>;
  footing: ReadonlyMap<string, Omit<FigureFootingNow, "id">>;
  figurePlaces: ReturnType<typeof figurePlacesOf>;
  verification: Verification | null;
  judgedNow: ReadonlyMap<string, JudgedWith> | null;
}

function parseNote(
  doc: Y.Doc,
  root: ReturnType<typeof yXmlFragmentToProseMirrorRootNode>,
  cellFigures: readonly CellFigurePlace[],
  footing: readonly FigureFootingNow[],
  judged: NoteSnapshot["judged"],
): ParsedNote {
  const checked = mindCheckOf(doc);
  return {
    doc,
    root,
    scope: mindScopeOf(doc),
    skipped: new Set(checked?.skipped ?? []),
    unchecked: new Set(checked?.unchecked ?? []),
    uncheckedBlocks: new Set(checked?.uncheckedBlocks ?? []),
    omitted: opinionSentenceRanges(root, doc),
    footing: new Map(footing.map(({ id, ...live }) => [id, live])),
    figurePlaces: figurePlacesOf(cellFigures),
    verification: verificationOf(doc),
    judgedNow: judged ? new Map(Object.entries(judged)) : null,
  };
}

interface ReadingLookups {
  documents: readonly LiveDocument[] | null;
  keptCitationTexts: readonly KeptCitationText[];
  keptInside?: ((documentId: string) => string | null) | null;
}

function readingFromClaims(
  parsed: ParsedNote,
  claims: ReturnType<typeof claimsOf>["claims"],
  kept: ReturnType<typeof claimsOf>["kept"],
  { documents, keptCitationTexts, keptInside = null }: ReadingLookups,
): NoteReading {
  const health = noteHealth(parsed.root, {
    claims,
    kept,
    skipped: parsed.skipped,
    unchecked: parsed.unchecked,
    uncheckedBlocks: parsed.uncheckedBlocks,
    appRecordLines: appRecordLinesOf(parsed.doc),
    omitted: parsed.omitted,
    citationCheck: (attributes) => citationState(attributes, documents, keptCitationTexts).check,
    tableShown: (table) =>
      tableShownIn(parsed.doc, table.toJSON(), "en", liveVersions(documents), keptInside),
    tableKept: (table) => keptBinding(parsed.doc, table.attrs[ANALYSIS_TABLE_ATTRIBUTE]) !== null,
    verification: parsed.verification,
    headings: parsed.verification !== null,
  });
  const requests = new Set(claims.flatMap(({ check }) => check.request || []));
  const unread = checkUnreadOf(parsed.doc, requests).length;
  const narrowUnread = checkUnreadOf(parsed.doc, narrowRequestsOf(claims)).length;
  return {
    health,
    state: noteStateOf(health, unread, narrowUnread, differsOf(parsed.verification)),
    ...wordFileState(parsed.doc),
  };
}

function evaluateParsedNote(
  parsed: ParsedNote,
  {
    documents,
    keptCitationTexts,
    folderId,
    keptInside = null,
  }: ReadingLookups & { folderId: string | null },
): NoteReading {
  const { claims, kept } = claimsOf(parsed.root, {
    footing: parsed.footing,
    versions:
      documents === null
        ? null
        : new Map(documents.map((document) => [document.id, document.contentHash])),
    folderId,
    scope: parsed.scope,
    figurePlaces: parsed.figurePlaces,
    keptInside,
    judgedNow: parsed.judgedNow,
    workbook: parsed.verification?.workbook ?? null,
  });
  return readingFromClaims(parsed, claims, kept, { documents, keptCitationTexts, keptInside });
}

/**
 * A Mind's health and state from its Yjs document, as the editor reads them, for Home's rows
 * and the Export menu, and the Answers its live Blocks hold: a Block deleted since keeps its
 * origin, but the Answer it came from is no longer in the Mind. `documents` is null until the
 * live Documents are known: checks show as they were stored until then, as the editor does.
 */
export function readNoteState({
  doc,
  cellFigures,
  footing,
  judged,
  documents,
  keptCitationTexts,
  folderId,
  keptInside = null,
}: {
  doc: Y.Doc;
  /** Where its table cells hold figures, as the core reads them (`MindContentSnapshot`). */
  cellFigures: readonly CellFigurePlace[];
  /** Each total's footing as the core reads it (`MindContentSnapshot`). */
  footing: readonly FigureFootingNow[];
  judged?: NoteSnapshot["judged"];
  documents: readonly LiveDocument[] | null;
  keptCitationTexts: readonly KeptCitationText[];
  folderId: string | null;
  /** The walled Folder that keeps a Document inside it, seen from the Note; null when it may read it. */
  keptInside?: ((documentId: string) => string | null) | null;
}): { health: NoteHealth; state: NoteState | null } & WordFileState {
  schema ??= getSchema(noteExtensions());
  const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(MIND_CONTENT_FIELD), schema);
  return evaluateParsedNote(parseNote(doc, root, cellFigures, footing, judged), {
    documents,
    keptCitationTexts,
    folderId,
    keptInside,
  });
}

/** Whether a line that reports the Note's state, as the export's does, has nothing to add: ✓ with nothing left. */
export const nothingLeft = (state: NoteState | null): boolean =>
  state === null ||
  (state.kind === "checked" &&
    state.unread === 0 &&
    state.cantCheck === 0 &&
    state.notRecalculated === 0 &&
    state.needsCheck === 0 &&
    state.unreadPlaces === undefined);

export interface HomeReadingContext {
  documents: Parameters<typeof readNoteState>[0]["documents"];
  keptCitationTexts: Parameters<typeof readNoteState>[0]["keptCitationTexts"];
  library: Parameters<typeof keptInsideName>[0];
  folderId: string | null;
}

/**
 * A decoded `MindContentSnapshot` kept in memory so Home can re-evaluate a Note's state when
 * Documents, kept citations or the Library change without decoding its Yjs document again (#3822).
 */
export interface DecodedHomeSnapshot {
  readonly doc: Y.Doc;
  readonly hasTables: boolean;
  read(context: HomeReadingContext, yieldTurn?: () => Promise<void>): Promise<NoteReading>;
  readSync(context: HomeReadingContext): NoteReading;
  dispose(): void;
}

/**
 * Decodes a Mind snapshot once, yielding between heavy steps on long Notes so the renderer stays
 * responsive (#3822). Call `dispose()` when the snapshot is replaced or no longer needed.
 */
export async function decodeHomeSnapshot(
  snapshot: NoteSnapshot,
  yieldTurn: () => Promise<void> = yieldRendererTurn,
): Promise<DecodedHomeSnapshot> {
  const heavy = snapshot.state.byteLength >= YIELD_BYTES;
  const doc = new Y.Doc();
  let disposed = false;
  try {
    Y.applyUpdate(doc, snapshot.state);
    if (heavy) await yieldTurn();
    schema ??= getSchema(noteExtensions());
    const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(MIND_CONTENT_FIELD), schema);
    if (heavy) await yieldTurn();
    const parsed = parseNote(doc, root, snapshot.cellFigures, snapshot.footing, snapshot.judged);
    if (heavy) await yieldTurn();
    const hasTables = snapshot.cellFigures.length > 0 || snapshot.footing.length > 0;
    const readSync = ({
      documents,
      keptCitationTexts,
      library,
      folderId,
    }: HomeReadingContext): NoteReading =>
      evaluateParsedNote(parsed, {
        documents,
        keptCitationTexts,
        folderId,
        keptInside: (documentId) => keptInsideName(library, documentId, folderId),
      });
    const read = async (
      { documents, keptCitationTexts, library, folderId }: HomeReadingContext,
      turn: () => Promise<void> = yieldTurn,
    ): Promise<NoteReading> => {
      const keptInside = (documentId: string) => keptInsideName(library, documentId, folderId);
      const { claims, kept } = claimsOf(parsed.root, {
        footing: parsed.footing,
        versions:
          documents === null
            ? null
            : new Map(documents.map((document) => [document.id, document.contentHash])),
        folderId,
        scope: parsed.scope,
        figurePlaces: parsed.figurePlaces,
        keptInside,
        judgedNow: parsed.judgedNow,
        workbook: parsed.verification?.workbook ?? null,
      });
      if (heavy) await turn();
      return readingFromClaims(parsed, claims, kept, { documents, keptCitationTexts, keptInside });
    };
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      doc.destroy();
    };
    return { doc, hasTables, read, readSync, dispose };
  } catch (error) {
    if (!disposed) {
      disposed = true;
      doc.destroy();
    }
    throw error;
  }
}

/**
 * One Note's reading as Home's rows show it, from its stored content: behind a walled Folder the
 * Note is outside, what a Document inside it backs counts for nothing (#2378).
 */
export function homeReading(
  snapshot: NoteSnapshot,
  { documents, keptCitationTexts, library, folderId }: HomeReadingContext,
): NoteReading {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot.state);
    return readNoteState({
      doc,
      cellFigures: snapshot.cellFigures,
      footing: snapshot.footing,
      judged: snapshot.judged,
      documents,
      keptCitationTexts,
      folderId,
      keptInside: (documentId) => keptInsideName(library, documentId, folderId),
    });
  } finally {
    doc.destroy();
  }
}
