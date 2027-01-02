import type { MessageKey } from "./i18n";

/** What a command acts on, then what it does: "mind.new", "document.moveTo". */
export type CommandId = `${string}.${string}`;

/**
 * Keys written as an Electron accelerator ("CmdOrCtrl+Shift+M", "Ctrl+Tab",
 * "F2"), so the application menu shows the same keys the window binds.
 * CmdOrCtrl is ⌘ on macOS and Ctrl elsewhere.
 */
export type Keys = string;

export type ShortcutKeys = Keys | { readonly mac: Keys; readonly other: Keys };

/**
 * The application menu's items that are commands. The menu shows each one's
 * label and keys, and a click runs it in the window in front; the window's
 * keymap binds the keys.
 */
export const MENU_COMMANDS = {
  "mind.new": { label: "menu.newMind", keys: "CmdOrCtrl+T" },
  "folder.new": { label: "menu.newFolder", keys: "CmdOrCtrl+Shift+N" },
  "documents.add": { label: "sidebar.plus.addDocuments", keys: "CmdOrCtrl+O" },
  "linkedFolder.add": { label: "sidebar.plus.linkFolder", keys: undefined },
  "tab.close": { label: "menu.closeTab", keys: "CmdOrCtrl+W" },
  "tab.reopen": { label: "menu.reopenTab", keys: "CmdOrCtrl+Shift+T" },
  // ⌘\ is the sidebar's, as in Notion.
  "tab.split": { label: "menu.splitRight", keys: "CmdOrCtrl+Alt+\\" },
  "settings.open": { label: "menu.settings", keys: "CmdOrCtrl+," },
  "sidebar.toggle": { label: "menu.hideSidebar", keys: "CmdOrCtrl+\\" },
  // In a field the menu takes them back itself, as the field's own undo (src/main/menu.ts).
  "edit.undo": { label: "menu.undo", keys: "CmdOrCtrl+Z" },
  "edit.redo": { label: "menu.redo", keys: "CmdOrCtrl+Shift+Z" },
  // The picture viewer's Copy, for the Edit menu while it is open (#2377): an image, not text.
  "picture.copy": { label: "menu.copy", keys: "CmdOrCtrl+C" },
  // A list's own key selects its rows; anywhere else the system's Select All (src/renderer/src/commands/selection.ts).
  "edit.selectAll": { label: "menu.selectAll", keys: "CmdOrCtrl+A" },
  "mind.export": { label: "menu.export", keys: "CmdOrCtrl+Shift+E" },
  "mind.print": { label: "menu.print", keys: "CmdOrCtrl+P" },
  "examples.show": { label: "menu.showExamples", keys: undefined },
  "help.feedback": { label: "menu.sendFeedback", keys: undefined },
} as const satisfies Record<CommandId, { label: MessageKey; keys: Keys | undefined }>;

export type MenuCommandId = keyof typeof MENU_COMMANDS;

/**
 * The window's own shortcuts that still work while the focus is inside a Canvas (#3406): the
 * command palette, Ask, and moving between tabs and groups. The window binds them from here, and
 * the main process passes on these keys alone from a Canvas, with Esc; every other key is the
 * page's. (The application menu's keys work there already: the menu takes them first.)
 */
export const KEYS_FROM_CANVASES = {
  "palette.open": "CmdOrCtrl+K",
  "composer.focus": "CmdOrCtrl+J",
  "canvas.exportMenu": "CmdOrCtrl+Shift+E",
  "tab.next": "Ctrl+Tab",
  "tab.previous": "Ctrl+Shift+Tab",
  // ⌃1–⌃8 a tab of the focused group by its place, ⌃9 its last; Alt on Windows and Linux.
  "tab.show1": { mac: "Ctrl+1", other: "Alt+1" },
  "tab.show2": { mac: "Ctrl+2", other: "Alt+2" },
  "tab.show3": { mac: "Ctrl+3", other: "Alt+3" },
  "tab.show4": { mac: "Ctrl+4", other: "Alt+4" },
  "tab.show5": { mac: "Ctrl+5", other: "Alt+5" },
  "tab.show6": { mac: "Ctrl+6", other: "Alt+6" },
  "tab.show7": { mac: "Ctrl+7", other: "Alt+7" },
  "tab.show8": { mac: "Ctrl+8", other: "Alt+8" },
  "tab.showLast": { mac: "Ctrl+9", other: "Alt+9" },
  "group.focus1": "CmdOrCtrl+1",
  "group.focus2": "CmdOrCtrl+2",
  "group.focus3": "CmdOrCtrl+3",
} as const satisfies Record<CommandId, ShortcutKeys>;

export const isCommandId = (value: unknown): value is CommandId =>
  typeof value === "string" && /^[\w-]+\.[\w.-]+$/.test(value);

/** What a command in an old Answer acted on (#1110): what's in Recently deleted too. */
export type CommandTarget = "document" | "mind" | "folder" | "tag" | "deleted";

/**
 * What an old Answer said only the User changes (#1421): keys and sign-ins; consent, Local mode
 * and Privacy; what runs unasked; the monthly spending cap; deleting for good (ADR-0013); what is
 * the User's own word; and whether a Folder keeps its work inside it (#1934).
 */
export type Yours =
  | "wall"
  | "keys"
  | "privacy"
  | "approvals"
  | "spending"
  | "permanent"
  | "signOff"
  | "authorship";

/** What such a refusal says; a Folder's wall names its Folder, `{folder}`, where the Answer kept it. */
export const yoursWordsOf = (what: Yours, folder?: { name: string } | null): MessageKey =>
  what === "wall" && folder ? "commands.yours.wall.named" : `commands.yours.${what}`;

/** The switch of a Folder's wall (#1934). */
export const WALL_SWITCH = "folder.keepInside" satisfies CommandId;
