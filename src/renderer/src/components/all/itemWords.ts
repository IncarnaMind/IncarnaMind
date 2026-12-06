import type { Folder, LibraryGroup } from "../../../../core/api";
import type { Language } from "../../../../core/language";
import type { MessageKey, MessageParams } from "../../../../shared/i18n";
import type { AllItem, AllKind } from "../../allItems";
import { timeAgo } from "../../dates";
import { KIND_LABELS } from "../../fileInfo";
import type { HomeNoteReading } from "../../homeNoteStates";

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

/**
 * The card's one line under the name: its kind, then who made it (the program, "added by you",
 * or a meeting's length), then when it was last opened on this computer, else changed.
 */
export function metaLine(item: AllItem, at: string, now: Date, language: Language, t: Say): string {
  const who =
    item.meetingMs !== null
      ? meetingLength(item.meetingMs, t)
      : item.madeBy
        ? item.madeBy
        : item.added
          ? t("all.addedByYou")
          : null;
  return [
    kindWords(item.kind, item.madeBy !== null, t),
    who,
    timeAgo(new Date(at), now, language, t),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The Folder an item is in, a Linked folder's marked so; "Not in a Folder" when it is in none. */
export function folderWords(
  folderId: string | null,
  groups: readonly Pick<LibraryGroup, "id" | "name" | "boundFolderId">[],
  t: Say,
): string {
  const group = folderId === null ? undefined : groups.find((each) => each.id === folderId);
  if (!group) return t("library.unsorted");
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

export type CheckWords = { tone: "checked" | "look" | "none"; text: string };

/**
 * An item's Check state, as its chip says it: "Checked", "3 need a look" or "Not checked". None for
 * what the User added (it is what checks read, not what is checked), for a page (nothing checks
 * one yet), and while its Note's state is still being read.
 */
export function checkWords(
  item: AllItem,
  readings: ReadonlyMap<string, HomeNoteReading>,
  t: Say,
): CheckWords | null {
  if (item.added) return null;
  if (item.needsCheck) return { tone: "none", text: t("all.check.notChecked") };
  if (item.checkMindId === null) {
    return item.ref.kind === "document" ? { tone: "none", text: t("all.check.notChecked") } : null;
  }
  const state = readings.get(item.checkMindId)?.state;
  if (!state) return null;
  if (state.kind === "checked") return { tone: "checked", text: t("all.check.checked") };
  if (state.kind === "needs-look") {
    // A file the check couldn't read may hold the evidence: amber, with no sentence to count.
    if (state.look === 0) return { tone: "look", text: t("all.check.notChecked") };
    return {
      tone: "look",
      text: state.look === 1 ? t("all.check.look.one") : t("all.check.look", { count: state.look }),
    };
  }
  return { tone: "none", text: t("all.check.notChecked") };
}
