import type { CheckItemState, Folder, LibraryGroup } from "../../../../core/api";
import type { Language } from "../../../../core/language";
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
): MetaParts {
  const who =
    item.meetingMs !== null
      ? meetingLength(item.meetingMs, t)
      : item.madeBy
        ? item.madeBy
        : item.added
          ? t("all.addedByYou")
          : null;
  const identity = [kindWords(item.kind, item.madeBy !== null, t), who].filter(Boolean).join(" · ");
  return { identity, time: timeAgo(new Date(at), now, language, t) };
}

/**
 * The card's one line under the name: its kind, then who made it (the program, "added by you",
 * or a meeting's length), then when it was last opened on this computer, else changed.
 */
export function metaLine(item: AllItem, at: string, now: Date, language: Language, t: Say): string {
  const { identity, time } = metaParts(item, at, now, language, t);
  return [identity, time].filter(Boolean).join(" · ");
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

/**
 * Where an item is, as All's list says it: its Folder, and for a file in a Linked folder's
 * subfolder, the way down to it: "Interviews · linked › 2025 Spring".
 */
export function placeWords(
  item: { folderId: string | null; placeId: string | null },
  groups: readonly Pick<LibraryGroup, "id" | "name" | "boundFolderId">[],
  disk: ReadonlyMap<string, Pick<Folder, "id" | "name" | "parentId">>,
  t: Say,
): string {
  const group =
    item.folderId === null ? undefined : groups.find((each) => each.id === item.folderId);
  const place = item.placeId === null ? undefined : disk.get(item.placeId);
  const stop = group ? group.boundFolderId : null;
  if (!place || (group && stop === null)) return folderWords(item.folderId, groups, t);
  const names: string[] = [];
  let at: typeof place | undefined = place;
  let root = place;
  while (at && at.id !== stop) {
    root = at;
    if (at.parentId === null) break;
    names.unshift(at.name);
    at = disk.get(at.parentId);
  }
  const head = t("all.linked", { folder: group ? group.name : root.name });
  return [head, ...names].join(" › ");
}

export type CheckWords = { tone: "checked" | "checking" | "look"; text: string };

/**
 * An item's Check state from `core.checkStates` (#4169, #4170): "Checked", "2 to look at", or
 * "Checking 3 of 12". None for an item never checked, or while its state is still being read.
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
    return { tone: "look", text: t("all.check.look", { count: state.look }) };
  }
  return { tone: "checked", text: t("all.check.checked") };
}
