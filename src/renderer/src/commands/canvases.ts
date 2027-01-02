import { KEYS_FROM_CANVASES } from "../../../shared/commands";
import { CANVAS_EXPORT_FORMATS, CANVAS_FORMAT_LABELS, exportCanvas } from "../canvasExports";
import { requestCanvasExportMenu } from "../exportMenuRequest";
import { currentTabOf, focusedGroupOf, groupOfTab } from "../layoutSlice";
import { useAppStore } from "../store";
import { findTab } from "../tabs";
import type { Command, CommandContext } from "./registry";
import { onlyOne, targetsOf } from "./targets";

const store = () => useAppStore.getState();

/** The one Canvas an explicit row or tab menu acts on (#3406). */
function canvasIdIn(ctx: CommandContext): string | null {
  const targets = targetsOf(ctx);
  const [target] = targets;
  if (targets.length !== 1 || !target) return null;
  if (target.kind === "canvas") return target.id;
  const shown = target.kind === "tab" ? findTab(store().layout, target.id)?.item : undefined;
  return shown?.kind === "canvas" ? shown.canvasId : null;
}

/** The one Canvas a command or shortcut acts on: the target row/tab, or the front Canvas tab. */
function canvasForExport(ctx: CommandContext): { canvasId: string; tabId?: string } | null {
  if (!onlyOne(ctx)) return null;
  const targets = targetsOf(ctx);
  const [target] = targets;
  const { layout } = store();
  if (target?.kind === "canvas") {
    const tab = ctx.tabId ? findTab(layout, ctx.tabId) : undefined;
    const tabId =
      tab?.item.kind === "canvas" && tab.item.canvasId === target.id ? tab.id : undefined;
    return { canvasId: target.id, ...(tabId !== undefined && { tabId }) };
  }
  const tab =
    target?.kind === "tab"
      ? findTab(layout, target.id)
      : target === undefined
        ? ctx.tabId
          ? findTab(layout, ctx.tabId)
          : currentTabOf(layout)
        : undefined;
  return tab?.item.kind === "canvas" ? { canvasId: tab.item.canvasId, tabId: tab.id } : null;
}

const ofCanvas = (ctx: CommandContext) => canvasIdIn(ctx) !== null;

/** Where it is open, else in a new tab; or always in a new tab, as a Note's Open in new tab. */
const openCanvas = (canvasId: string, newTab: boolean) =>
  store().changeLayout({
    type: "open",
    item: { kind: "canvas", canvasId },
    where: newTab ? { in: "group" } : { in: "place" },
  });

/** Open, Export and Delete, from a Canvas's row, its tab and ⌘K. The User can't edit a Canvas. */
export const canvasCommands: readonly Command[] = [
  {
    id: "canvas.open",
    label: "mind.open",
    group: "open",
    appliesTo: ["canvas"],
    when: ofCanvas,
    reversible: true,
    async run(ctx) {
      const id = canvasIdIn(ctx);
      if (id) await openCanvas(id, false);
    },
  },
  {
    id: "canvas.openTab",
    label: "mind.openTab",
    group: "open",
    appliesTo: ["canvas"],
    when: ofCanvas,
    reversible: true,
    async run(ctx) {
      const id = canvasIdIn(ctx);
      if (id) await openCanvas(id, true);
    },
  },
  {
    id: "canvas.exportMenu",
    label: "export.menu",
    keywords: ["export.keywords"],
    shortcut: { keys: KEYS_FROM_CANVASES["canvas.exportMenu"] },
    group: "main",
    top: 14,
    appliesTo: ["canvas", "tab"],
    orInFront: true,
    when: (ctx) => canvasForExport(ctx) !== null,
    reversible: true,
    async run(ctx) {
      const target = canvasForExport(ctx);
      if (!target) return;
      const current = store();
      if (ctx.focus?.kind === "tab") {
        const owner = groupOfTab(current.layout, ctx.focus.id);
        if (owner) {
          await current.changeLayout({ type: "show", tabId: ctx.focus.id });
          requestCanvasExportMenu(target.canvasId, owner.group.id);
          return;
        }
      }
      await openCanvas(target.canvasId, false);
      const layout = store().layout;
      const focused = layout ? focusedGroupOf(layout) : undefined;
      const shown = focused?.tabs.find((each) => each.id === focused.activeTabId);
      const groupId =
        shown?.item.kind === "canvas" && shown.item.canvasId === target.canvasId
          ? focused?.id
          : undefined;
      requestCanvasExportMenu(target.canvasId, groupId);
    },
  },
  ...CANVAS_EXPORT_FORMATS.map(
    (format): Command => ({
      id: `canvas.exportAs.${format}`,
      label: (_ctx, t) => t("export.as", { format: t(CANVAS_FORMAT_LABELS[format]) }),
      keywords: ["export.keywords"],
      group: "main",
      appliesTo: ["canvas", "tab"],
      orInFront: true,
      when: (ctx) => canvasForExport(ctx) !== null,
      reversible: true,
      run(ctx) {
        const target = canvasForExport(ctx);
        if (!target) return;
        return exportCanvas(target.canvasId, format, {
          ...(target.tabId !== undefined && { tabId: target.tabId }),
        });
      },
    }),
  ),
  {
    id: "canvas.delete",
    label: "mind.deleteAction",
    group: "danger",
    destructive: true,
    appliesTo: ["canvas", "tab"],
    when: ofCanvas,
    reversible: true,
    async run(ctx) {
      const id = canvasIdIn(ctx);
      if (id) await store().deleteCanvas(id);
    },
  },
];
