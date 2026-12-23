import { exportAiUseStatement } from "../aiUseStatement";
import { useExportDialog } from "../exportDialog";
import { requestExportMenu } from "../exportMenuRequest";
import {
  canChangeExport,
  changeExportChoices,
  EXPORT_OPTIONS_FORMATS,
  exportCheckRecord,
  exportMind,
  exportPreferences,
  FORMAT_LABELS,
  useExports,
} from "../exports";
import { languageNow } from "../i18n";
import { focusedGroupOf, groupOfTab } from "../layoutSlice";
import { formatCount } from "../linkedFolders";
import { notesOf, useNotesExport } from "../notesExport";
import { useShareDialog } from "../shareDialog";
import { useAppStore } from "../store";
import type { Command } from "./registry";
import { idsOf, mindOf, onlyOne, targetsOf } from "./targets";

/**
 * Exporting a Mind (#100): ⇧⌘E exports in the last format, as the tab strip's Export does; each
 * other format has its own item, which becomes the last; and Export options… opens the sheet.
 * In ⌘K, and in the Mind's and its tab's menus (./objectMenus).
 */
export const exportCommands: readonly Command[] = [
  {
    // The Mind's menus have this one item for exporting: it shows the Mind and opens the
    // Export button's menu, whose list is the short one.
    id: "mind.exportMenu",
    label: "export.menu",
    keywords: ["export.keywords"],
    group: "main",
    top: 14,
    // Only opens a menu; nothing is saved until a format is chosen.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (!mindId) return;
      const store = useAppStore.getState();
      if (ctx.focus?.kind === "tab") {
        const owner = groupOfTab(store.layout, ctx.focus.id);
        if (owner) {
          void store.changeLayout({ type: "show", tabId: ctx.focus.id });
          requestExportMenu(mindId, owner.group.id);
          return;
        }
      }
      store.openMind(mindId);
      const layout = useAppStore.getState().layout;
      const focused = layout ? focusedGroupOf(layout) : undefined;
      const shown = focused?.tabs.find((each) => each.id === focused.activeTabId);
      const groupId =
        shown?.item.kind === "mind" && shown.item.mindId === mindId ? focused?.id : undefined;
      requestExportMenu(mindId, groupId);
    },
  },
  {
    // Several Notes, a selection with other things in it, or a Folder's: one file for each (#5078).
    id: "notes.export",
    label: (ctx, t) => {
      const count = notesOf(targetsOf(ctx)).length;
      return t(count === 1 ? "export.notes.menu.one" : "export.notes.menu.other", {
        count: formatCount(count, languageNow()),
      });
    },
    keywords: ["export.keywords"],
    group: "main",
    appliesTo: ["mind", "document", "folder", "canvas"],
    reversible: true,
    assistant: false,
    when: (ctx) =>
      (!onlyOne(ctx) || idsOf(ctx, "folder").length > 0) && notesOf(targetsOf(ctx)).length > 0,
    run: (ctx) => {
      const targets = targetsOf(ctx);
      const [folder] = onlyOne(ctx) ? idsOf(ctx, "folder") : [];
      useNotesExport.getState().open(notesOf(targets), folder);
    },
  },
  {
    id: "mind.export",
    label: (_ctx, t) => t("export.as", { format: t(FORMAT_LABELS[exportPreferences().format]) }),
    keywords: ["export.keywords"],
    shortcut: { keys: "CmdOrCtrl+Shift+E" },
    group: "main",
    // A new file under a free name: nothing is replaced, and the file stays the User's to delete.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) return exportMind(mindId);
    },
  },
  ...EXPORT_OPTIONS_FORMATS.map(
    (format): Command => ({
      id: `mind.exportAs.${format}`,
      label: (_ctx, t) => t("export.as", { format: t(FORMAT_LABELS[format]) }),
      keywords: ["export.keywords"],
      group: "main",
      reversible: true,
      // The assistant exports with the core's "mind.export", which takes every format and a
      // folder and asks before saving outside the Output location; this one saves only there.
      assistant: false,
      // The last format is "mind.export", with its keys.
      when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null && exportPreferences().format !== format,
      run: (ctx) => {
        const mindId = mindOf(ctx);
        if (mindId) return exportMind(mindId, format);
      },
    }),
  ),
  {
    // A Word file to hand over: no comments, tracked edits or AI marks. The other exports' choices stay.
    id: "mind.exportCleanCopy",
    label: (_ctx, t) => t("export.as", { format: t("export.clean.menu") }),
    keywords: ["export.keywords", "export.clean.keywords"],
    group: "main",
    reversible: true,
    assistant: false,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) return exportMind(mindId, "docx", undefined, "clean");
    },
  },
  {
    // A web page is shared from its own sheet, not exported as one of Export options' formats (#1258).
    id: "mind.shareWebPage",
    label: "export.share.menu",
    keywords: ["export.keywords", "export.share.keywords"],
    group: "main",
    // Only opens the sheet; nothing is saved until Save.
    reversible: true,
    assistant: false,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) useShareDialog.getState().open(mindId);
    },
  },
  {
    // The same Change the Saved line offers, for the keys and ⌘K: only while that line holds a
    // file whose choices can still be changed, which is a Word or PDF export (#1945).
    id: "mind.exportChangeChoices",
    label: "export.change.command",
    keywords: ["export.change.command.keywords"],
    shortcut: { keys: "CmdOrCtrl+Alt+E" },
    group: "main",
    reversible: true,
    when: (ctx) => {
      const mindId = mindOf(ctx);
      const result = useExports.getState().result;
      return (
        mindId !== null &&
        result?.mindId === mindId &&
        result.state === "saved" &&
        canChangeExport(result.format, mindId) &&
        result.changing === undefined
      );
    },
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) changeExportChoices(mindId);
    },
  },
  {
    id: "mind.exportOptions",
    label: "export.options",
    keywords: ["export.keywords"],
    group: "main",
    // Only opens the sheet; what it saves is the User's choice of options.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) useExportDialog.getState().open(mindId);
    },
  },
  {
    // The statement opens as a new Mind beside this one, to edit and attach to a thesis (#739).
    id: "mind.aiUseStatement",
    label: "aiStatement.command",
    keywords: ["aiStatement.keywords"],
    group: "main",
    // Undo sends the new Mind to Recently deleted, as for any Mind made.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) return exportAiUseStatement(mindId);
    },
  },
  {
    id: "mind.checkRecord",
    label: "checkRecord.command",
    keywords: ["checkRecord.keywords"],
    group: "main",
    // Two new files under free names: nothing is replaced, and the files stay the User's to delete.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindOf(ctx) !== null,
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) return exportCheckRecord(mindId);
    },
  },
];
