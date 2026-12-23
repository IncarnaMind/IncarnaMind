import type { CoreApi, Document, Mind } from "../../../core/api";
import { useVersionView } from "../components/versions/useVersions";
import { currentTabOf } from "../layoutSlice";
import type { ObjectKind, ObjectRef } from "../objects";
import { useAppStore } from "../store";
import { findTab } from "../tabs";
import { useHandVersions, wroteByHand } from "../viewer/slides/handVersions";
import type { CommandContext } from "./registry";

type VersionShown = NonNullable<Parameters<CoreApi["saveHandedFileCopy"]>[0]["version"]>;

export const targetsOf = (ctx: CommandContext): readonly ObjectRef[] =>
  ctx.selection.length > 0 ? ctx.selection : ctx.focus ? [ctx.focus] : [];

/** Only while one thing is selected or focused: what opens, renames or exports one. */
export const onlyOne = (ctx: CommandContext): boolean => targetsOf(ctx).length <= 1;

export const idsOf = (ctx: CommandContext, kind: ObjectKind): string[] =>
  targetsOf(ctx).flatMap((ref) => (ref.kind === kind ? [ref.id] : []));

export function documentsOf(ctx: CommandContext): Document[] {
  const ids = new Set(idsOf(ctx, "document"));
  return ids.size > 0 ? useAppStore.getState().documents.filter((each) => ids.has(each.id)) : [];
}

/**
 * The version of `document` the tab a command came from shows, when it isn't the current one: one
 * opened from Versions, or the one its Citation quotes; null for the current one.
 */
export function versionShownOf(
  ctx: CommandContext,
  document: Pick<Document, "id" | "contentHash">,
): VersionShown | null {
  if (!ctx.tabId) return null;
  const viewing = useVersionView.getState().byTab[ctx.tabId];
  if (viewing?.target.kind === "document" && viewing.target.id === document.id) {
    return viewing.version.number === null ? null : { number: viewing.version.number };
  }
  const place = findTab(useAppStore.getState().layout, ctx.tabId)?.place;
  const cited = place?.currentVersion === true ? null : (place?.citation?.contentHash ?? null);
  return cited === null ||
    cited === document.contentHash ||
    // Edited by hand in this tab, it shows what was written, not the version cited (#149).
    wroteByHand(useHandVersions.getState(), document.id, cited, document.contentHash)
    ? null
    : { contentHash: cited };
}

/** Only while every target is a Document that passes `test`. */
export function everyDocument(ctx: CommandContext, test: (document: Document) => boolean): boolean {
  const count = targetsOf(ctx).length;
  const documents = documentsOf(ctx);
  return count > 0 && documents.length === count && documents.every(test);
}

/** Whether `tab` is currently showing a read-only older version of `mindId`. */
export function isTabViewingOldMind(tab: ReturnType<typeof findTab>, mindId: string): boolean {
  if (tab?.item.kind !== "mind" || tab.item.mindId !== mindId) return false;
  const viewing = useVersionView.getState().byTab[tab.id];
  return viewing !== undefined && viewing.target.kind === "mind" && viewing.target.id === mindId;
}

/**
 * The one Mind a command acts on: the Mind's row or the tab its menu was opened on, else the Mind
 * in the tab the User is in (⇧⌘E, ⌘K). None for several selected, or while the named or front tab
 * is showing a read-only older version of that Mind.
 */
export function mindOf(ctx: CommandContext): string | null {
  const targets = targetsOf(ctx);
  if (targets.length > 1) return null;
  const [target] = targets;
  const { layout } = useAppStore.getState();
  if (ctx.tabId) {
    const tab = findTab(layout, ctx.tabId);
    if (tab?.item.kind !== "mind") return null;
    return isTabViewingOldMind(tab, tab.item.mindId) ? null : tab.item.mindId;
  }
  if (target?.kind === "mind") {
    return isTabViewingOldMind(currentTabOf(layout), target.id) ? null : target.id;
  }
  const tab =
    target === undefined
      ? currentTabOf(layout)
      : target.kind === "tab"
        ? findTab(layout, target.id)
        : undefined;
  if (tab?.item.kind !== "mind") return null;
  return isTabViewingOldMind(tab, tab.item.mindId) ? null : tab.item.mindId;
}

/** The Minds a menu or ⌘K acts on, in the store's order: a tab shows its Mind. */
export function mindsOf(ctx: CommandContext): Mind[] {
  const ids = new Set(idsOf(ctx, "mind"));
  for (const tabId of idsOf(ctx, "tab")) {
    const item = findTab(useAppStore.getState().layout, tabId)?.item;
    if (item?.kind === "mind") ids.add(item.mindId);
  }
  return useAppStore.getState().minds.filter((mind) => ids.has(mind.id));
}

/** Only while every target is a Mind that passes `test`. */
export function everyMind(ctx: CommandContext, test: (mindId: string) => boolean): boolean {
  const count = targetsOf(ctx).length;
  const minds = mindsOf(ctx);
  return count > 0 && minds.length === count && minds.every((mind) => test(mind.id));
}

/** The Mind in the tab the User is in, if that tab holds one. */
export function mindInFront(): string | null {
  const item = currentTabOf(useAppStore.getState().layout)?.item;
  return item?.kind === "mind" ? item.mindId : null;
}

/** Tab id when ⌘K's focus came from a tab or the front tab (undefined for explicit sidebar rows). */
export function paletteFocusOf(
  rawFocus: ObjectRef | null,
  objectShown: (
    item: ReturnType<typeof currentTabOf> extends infer T
      ? T extends { item: infer I }
        ? I | undefined
        : never
      : never,
  ) => ObjectRef | null,
): { focus: ObjectRef | null; tabId?: string } {
  const layout = useAppStore.getState().layout;
  const tabId =
    rawFocus?.kind === "tab"
      ? rawFocus.id
      : rawFocus === null
        ? currentTabOf(layout)?.id
        : undefined;
  const shown =
    rawFocus?.kind === "tab"
      ? (objectShown(findTab(layout, rawFocus.id)?.item) ?? rawFocus)
      : rawFocus;
  const focus = shown ?? objectShown(currentTabOf(layout)?.item);
  return tabId ? { focus, tabId } : { focus };
}

/** Like `mindShown`, but null while the named or front tab is showing a read-only older version. */
export function mindLiveShown(ctx: CommandContext): string | null {
  const layout = useAppStore.getState().layout;
  const target = ctx.selection[0] ?? ctx.focus;
  if (target?.kind === "tab") {
    const tab = findTab(layout, target.id);
    if (tab?.item.kind !== "mind") return null;
    return isTabViewingOldMind(tab, tab.item.mindId) ? null : tab.item.mindId;
  }
  if (ctx.tabId) {
    const tab = findTab(layout, ctx.tabId);
    if (tab?.item.kind !== "mind") return null;
    return isTabViewingOldMind(tab, tab.item.mindId) ? null : tab.item.mindId;
  }
  if (target?.kind === "mind") {
    return isTabViewingOldMind(currentTabOf(layout), target.id) ? null : target.id;
  }
  const front = currentTabOf(layout);
  if (front?.item.kind !== "mind") return null;
  return isTabViewingOldMind(front, front.item.mindId) ? null : front.item.mindId;
}

/** The Mind an object row or tab stands for, or undefined while its tab shows an older version. */
export function liveObjectMindId(ctx: CommandContext): string | undefined {
  const layout = useAppStore.getState().layout;
  const target = ctx.selection[0] ?? ctx.focus;
  const tabId = target?.kind === "tab" ? target.id : ctx.tabId;
  const tab = tabId ? findTab(layout, tabId) : undefined;
  const id =
    target?.kind === "tab"
      ? tab?.item.kind === "mind"
        ? tab.item.mindId
        : undefined
      : target?.kind === "mind"
        ? target.id
        : undefined;
  return id && !(tab && isTabViewingOldMind(tab, id)) ? id : undefined;
}
