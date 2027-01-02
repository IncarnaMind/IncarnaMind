import type { CheckItemState, Folder, LibraryGroup } from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { formatShortDateTime } from "../../../../shared/dates";
import type { MessageKey, MessageParams } from "../../../../shared/i18n";
import type { AllItem, AllKind } from "../../allItems";
import { timeAgo } from "../../dates";
import { KIND_LABELS } from "../../fileInfo";

type Say = (key: MessageKey, params?: MessageParams) => string;

/** What a kind is called: a deck and a workbook the AI made are said so, a file the User added by its format. */
export function kindWords(kind: AllKind, madeByAi: boolean, t: Say): string {
  if (kind === "note") return t("all.kind.note");
  if (kind === "meeting") return t("all.kind.meeting");
  if (kind === "page") return t("all.kind.page");
  if (madeByAi && kind === "pptx") return t("all.kind.deck");
  if (madeByAi && kind === "xlsx") return t("all.kind.workbook");
  return t(KIND_LABELS[kind]);
}

/** The rename field's name: a Document has a name, a Note or page a title. */
export function renameLabel(item: AllItem, name: string, t: Say): string {
  return item.ref.kind === "document"
    ? t("documents.renameLabel", { name })
    : t("mind.renameLabel", { title: name });
}

/** A meeting's length: "42 min", or "under a minute". */
export function meetingLength(ms: number, t: Say): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? t("all.meeting.underMinute") : t("all.meeting.minutes", { count: minutes });
}

export interface MetaParts {
  /** Kind and who made it (program, "added by you", or meeting length). */
  identity: string;
  /** Relative time ("just now", "1 h ago"). */
  time: string;
}

/** The card's meta pieces so the card can drop time before ever cutting kind or maker (#4169). */
export function metaParts(
  item: AllItem,
  at: string,
  now: Date,
  language: Language,
  t: Say,
  /** What tells a file from another of its name: its folder, said in place of who it is from. */
  folder: string | null = null,
  /** For one IncarnaMind keeps itself, when it got it (ISO 8601): said in place of both. */
  gotAt: string | null = null,
): MetaParts {
  const who =
    item.meetingMs !== null
      ? meetingLength(item.meetingMs, t)
      : ((gotAt === null ? folder : formatShortDateTime(gotAt, language, { now })) ??
        (item.madeBy || (item.added ? t("all.addedByYou") : null)));
  const identity = [kindWords(item.kind, item.madeBy !== null, t), who].filter(Boolean).join(" · ");
  return { identity, time: gotAt === null ? timeAgo(new Date(at), now, language, t) : "" };
}

export type CardMetaLayout = "full" | "no-time" | "wrap";

/**
 * How a grid card's meta line and right-hand chip share space (#4169):
 * - "full": kind/maker, time, and chip fit on one line.
 * - "no-time": drop the time first so kind/maker and chip stay on one line without cutting identity.
 * - "wrap": even without time, kind/maker and chip don't fit together, so the chip takes a second line.
 */
export function fitCardMeta(widths: {
  available: number;
  identity: number;
  time: number;
  badge: number;
  gap: number;
  /** Only a Check chip wraps to a second line; transient Document statuses stay on one line so cards never shift height. */
  allowWrap?: boolean;
}): CardMetaLayout {
  const { available, identity, time, badge, gap, allowWrap = true } = widths;
  if (available <= 0) return "full";
  const slack = 0.5;
  if (badge <= 0) {
    return identity + time <= available + slack ? "full" : "no-time";
  }
  if (identity + time + gap + badge <= available + slack) return "full";
  if (identity + gap + badge <= available + slack) return "no-time";
  return allowWrap ? "wrap" : "no-time";
}

/** The Folder an item is in, a Linked folder's marked so; empty when it is in none. */
export function folderWords(
  folderId: string | null,
  groups: readonly Pick<LibraryGroup, "id" | "name" | "boundFolderId">[],
  t: Say,
): string {
  const group = folderId === null ? undefined : groups.find((each) => each.id === folderId);
  if (!group) return "";
  return group.boundFolderId ? t("all.linked", { folder: group.name }) : group.name;
}

export interface PlacePath {
  /** Full path for tooltips. */
  full: string;
  /** Visible path segments after leaving out any folder already named by the active filter. */
  segments: string[];
}

/**
 * Where an item is, as All's list says it: its Folder, and for a file in a Linked folder's
 * subfolder, the way down to it. When `activeFolderId` names a single filtered Folder or Linked
 * folder (or one of its subfolders), that already-shown prefix is omitted (#4226).
 */
export function placeSegments(
  item: { folderId: string | null; linkedFolderId?: string | null; placeId: string | null },
  groups: readonly Pick<LibraryGroup, "id" | "name" | "boundFolderId">[],
  disk: ReadonlyMap<string, Pick<Folder, "id" | "name" | "parentId">>,
  t: Say,
  activeFolderId: string | null = null,
): PlacePath {
  const group =
    item.folderId === null ? undefined : groups.find((each) => each.id === item.folderId);
  const place = item.placeId === null ? undefined : disk.get(item.placeId);
  const stop = group ? group.boundFolderId : null;
  if (!place || (group && stop === null)) {
    const label = folderWords(item.folderId, groups, t);
    if (!label) return { full: "", segments: [] };
    if (activeFolderId !== null && item.folderId === activeFolderId) {
      return { full: label, segments: [] };
    }
    return { full: label, segments: [label] };
  }
  const names: string[] = [];
  const ids: string[] = [];
  let at: typeof place | undefined = place;
  let root = place;
  while (at && at.id !== stop) {
    root = at;
    if (at.parentId === null) break;
    names.unshift(at.name);
    ids.unshift(at.id);
    at = disk.get(at.parentId);
  }
  const head = t("all.linked", { folder: group ? group.name : root.name });
  const fullSegments = [head, ...names];
  const full = fullSegments.join(" › ");
  if (activeFolderId === null) return { full, segments: fullSegments };
  if (
    (group && group.id === activeFolderId) ||
    (item.linkedFolderId !== undefined && item.linkedFolderId === activeFolderId) ||
    (stop !== null && stop === activeFolderId)
  ) {
    return { full, segments: names };
  }
  const matchAt = ids.indexOf(activeFolderId);
  if (matchAt >= 0) return { full, segments: names.slice(matchAt + 1) };
  return { full, segments: fullSegments };
}

/**
 * Fits path segments into `maxPx` by dropping whole leading segments behind one "… › " prefix,
 * never cutting mid-word from the front (#4226).
 */
export function fitPathSegments(
  segments: readonly string[],
  maxPx: number,
  measure: (text: string) => number,
): string {
  if (segments.length === 0) return "";
  const full = segments.join(" › ");
  if (maxPx <= 0 || measure(full) <= maxPx) return full;
  for (let drop = 1; drop < segments.length; drop++) {
    const candidate = `… › ${segments.slice(drop).join(" › ")}`;
    if (measure(candidate) <= maxPx) return candidate;
  }
  return segments.length > 1 ? `… › ${segments.at(-1)}` : (segments[0] ?? "");
}

/** The list's columns: decided from the whole list so scrolling never shifts Name or Folder (#4226). */
export const LIST_COLUMNS =
  "grid grid-cols-[26px_minmax(0,1fr)_minmax(0,148px)_minmax(0,96px)_112px_28px] items-center gap-2.5 @max-[640px]/all:grid-cols-[26px_minmax(0,1fr)_minmax(0,96px)_112px_28px] @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_minmax(0,96px)_28px]";

export const LIST_COLUMNS_QUIET =
  "grid grid-cols-[26px_minmax(0,1fr)_minmax(0,148px)_52px_112px_28px] items-center gap-2.5 @max-[640px]/all:grid-cols-[26px_minmax(0,1fr)_52px_112px_28px] @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_52px_28px]";

const LIST_COLUMNS_NO_FOLDER =
  "grid grid-cols-[26px_minmax(0,1fr)_minmax(0,96px)_112px_28px] items-center gap-2.5 @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_minmax(0,96px)_28px]";

const LIST_COLUMNS_NO_FOLDER_QUIET =
  "grid grid-cols-[26px_minmax(0,1fr)_52px_112px_28px] items-center gap-2.5 @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_52px_28px]";

// A PDF's status while its scanned pages are read, "Ready · reading 12/120", needs its room (#3289).
const LIST_COLUMNS_READING =
  "grid grid-cols-[26px_minmax(0,1fr)_minmax(0,148px)_160px_112px_28px] items-center gap-2.5 @max-[640px]/all:grid-cols-[26px_minmax(0,1fr)_160px_112px_28px] @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_minmax(0,160px)_28px]";

const LIST_COLUMNS_NO_FOLDER_READING =
  "grid grid-cols-[26px_minmax(0,1fr)_160px_112px_28px] items-center gap-2.5 @max-[480px]/all:grid-cols-[26px_minmax(120px,1fr)_minmax(0,160px)_28px]";

export function listColumnsClass(showFolder: boolean, wideCheck: boolean, reading = false): string {
  if (reading) return showFolder ? LIST_COLUMNS_READING : LIST_COLUMNS_NO_FOLDER_READING;
  if (showFolder) return wideCheck ? LIST_COLUMNS : LIST_COLUMNS_QUIET;
  return wideCheck ? LIST_COLUMNS_NO_FOLDER : LIST_COLUMNS_NO_FOLDER_QUIET;
}

/** Unit separator for passing folder segments as a single primitive string so `memo` stays effective. */
export const SEGMENT_SEP = "\u001f";

export type CheckWords = { tone: "checked" | "checking" | "look" | "partly"; text: string };

/**
 * An item's Check state from `core.checkStates` (#4169, #4170): "Checked", "Partly checked",
 * "2 to look at", "2 to check again" or "Checking 3 of 12". None for an item never checked, or while its state is still being read.
 */
export function checkWords(
  _item: AllItem,
  state: CheckItemState | undefined,
  t: Say,
): CheckWords | null {
  if (!state || state.kind === "not-checked") return null;
  if (state.kind === "checking") {
    return {
      tone: "checking",
      text:
        state.total > 0
          ? t("all.check.checking", { done: state.done, total: state.total })
          : t("all.check.checking.uncounted"),
    };
  }
  if (state.look > 0) {
    return {
      tone: "look",
      text: t(state.look === 1 ? "all.check.look.one" : "all.check.look", { count: state.look }),
    };
  }
  if (state.outdated) {
    return {
      tone: "partly",
      text: t(state.outdated === 1 ? "all.check.outdated.one" : "all.check.outdated", {
        count: state.outdated,
      }),
    };
  }
  if (state.partly) return { tone: "partly", text: t("checks.head.partly") };
  if (state.notFound && state.notFound > 0) {
    return {
      tone: "partly",
      text: t(state.notFound === 1 ? "health.state.notFound.one" : "health.state.notFound", {
        count: state.notFound,
      }),
    };
  }
  return { tone: "checked", text: t("all.check.checked") };
}
