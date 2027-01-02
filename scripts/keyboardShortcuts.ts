/**
 * Writes docs/keyboard-shortcuts.md and docs/keyboard-shortcuts.zh-CN.md from the app's own
 * command list (src/renderer/src/commands/) and default meeting help shortcuts
 * (src/shared/meetingHelp.ts): `npm run docs:shortcuts`.
 * tests/shared/docsPages.test.ts checks that both pages match what this script generates and that
 * every registered shortcut is accounted for (#2051).
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Language } from "../src/core/language";
import { keysLabel, keysOn } from "../src/renderer/src/commands/keys";
import {
  type Command,
  type CommandContext,
  commands,
  labelOf,
} from "../src/renderer/src/commands/registry";
import type { CommandId, ShortcutKeys } from "../src/shared/commands";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import { defaultHelpKeys, HELP_SHORTCUTS, helpShortcutLabel } from "../src/shared/meetingHelp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

type RowSpec =
  | {
      kind: "command";
      id: CommandId;
      labelKey?: MessageKey;
      /** The command's name on Windows and Linux, where the app shows another one there. */
      otherLabelKey?: MessageKey;
      duplicates?: readonly CommandId[];
    }
  | {
      kind: "range";
      ids: readonly CommandId[];
      label: Readonly<Record<Language, string>>;
    };

interface SectionSpec {
  readonly title: Readonly<Record<Language, string>>;
  readonly rows: readonly RowSpec[];
}

const DEFAULT_CTX: CommandContext = { selection: [], focus: null, surface: "mind" };

/**
 * Sections of docs/keyboard-shortcuts.md in reading order. Every command registered with a
 * `shortcut` in `src/renderer/src/commands/` must appear here (or in `OMITTED_SHORTCUT_IDS`),
 * checked by `tests/shared/docsPages.test.ts`.
 */
const SECTIONS: readonly SectionSpec[] = [
  {
    title: { en: "Window and navigation", "zh-CN": "窗口与导航" },
    rows: [
      { kind: "command", id: "palette.open" },
      { kind: "command", id: "composer.focus" },
      { kind: "command", id: "mind.new" },
      { kind: "command", id: "folder.new" },
      { kind: "command", id: "window.new" },
      { kind: "command", id: "documents.add" },
      { kind: "command", id: "sidebar.toggle" },
      { kind: "command", id: "mind.outline" },
      { kind: "command", id: "settings.open" },
    ],
  },
  {
    title: { en: "Tabs and groups", "zh-CN": "标签页与分栏" },
    rows: [
      { kind: "command", id: "tab.close" },
      { kind: "command", id: "tab.reopen" },
      { kind: "command", id: "tab.split" },
      { kind: "command", id: "tab.next" },
      { kind: "command", id: "tab.previous" },
      {
        kind: "range",
        ids: [
          "tab.show1",
          "tab.show2",
          "tab.show3",
          "tab.show4",
          "tab.show5",
          "tab.show6",
          "tab.show7",
          "tab.show8",
        ],
        label: { en: "Go to Tab 1–8", "zh-CN": "切换到第 1–8 个标签页" },
      },
      { kind: "command", id: "tab.showLast" },
      {
        kind: "range",
        ids: ["group.focus1", "group.focus2", "group.focus3"],
        label: { en: "Go to Group 1–3", "zh-CN": "切换到第 1–3 栏" },
      },
      { kind: "command", id: "tab.moveEarlier" },
      { kind: "command", id: "tab.moveLater" },
    ],
  },
  {
    title: { en: "Notes, editing and checks", "zh-CN": "笔记、编辑与核对" },
    rows: [
      { kind: "command", id: "edit.undo" },
      { kind: "command", id: "edit.redo" },
      { kind: "command", id: "edit.selectAll" },
      { kind: "command", id: "mind.find" },
      { kind: "command", id: "viewer.find" },
      { kind: "command", id: "mind.replace" },
      { kind: "command", id: "mind.findNext", duplicates: ["citation.nextQuote"] },
      { kind: "command", id: "mind.findPrevious", duplicates: ["citation.previousQuote"] },
      { kind: "command", id: "citation.open" },
      { kind: "command", id: "check.showCard" },
      { kind: "command", id: "proposal.accept", duplicates: ["review.accept"] },
      { kind: "command", id: "proposal.reject", duplicates: ["review.reject"] },
      { kind: "command", id: "comment.add" },
      { kind: "command", id: "link.edit" },
      { kind: "command", id: "block.delete" },
      { kind: "command", id: "format.alignLeft" },
      { kind: "command", id: "format.alignRight" },
      { kind: "command", id: "format.justify" },
      { kind: "command", id: "format.indent" },
      { kind: "command", id: "format.outdent" },
      { kind: "command", id: "table.rowAbove" },
      { kind: "command", id: "table.rowBelow" },
      { kind: "command", id: "table.columnLeft" },
      { kind: "command", id: "table.columnRight" },
      { kind: "command", id: "table.menu" },
      { kind: "command", id: "pageBreak.insert" },
      { kind: "command", id: "mind.export", duplicates: ["canvas.exportMenu"] },
      { kind: "command", id: "mind.exportChangeChoices" },
      { kind: "command", id: "mind.print" },
    ],
  },
  {
    title: { en: "Lists and items", "zh-CN": "列表与项目" },
    rows: [
      { kind: "command", id: "document.peek" },
      {
        kind: "command",
        id: "file.info",
        labelKey: "info.get",
        otherLabelKey: "info.get.other",
      },
      { kind: "command", id: "file.copyPath" },
      {
        kind: "command",
        id: "document.moveTo",
        duplicates: ["mind.moveTo", "folder.moveTo", "selection.moveTo"],
      },
      {
        kind: "command",
        id: "document.rename",
        duplicates: ["mind.rename", "folder.rename", "tab.rename", "chart.rename", "noteTab.rename"],
      },
      { kind: "command", id: "folder.newWith" },
      { kind: "command", id: "selection.delete", labelKey: "documents.deleteAction" },
      { kind: "command", id: "selection.clear" },
    ],
  },
  {
    title: { en: "Meetings", "zh-CN": "会议" },
    rows: [
      { kind: "command", id: "meeting.pauseResume" },
      { kind: "command", id: "meeting.mark" },
      { kind: "command", id: "meeting.previousView" },
      { kind: "command", id: "meeting.nextView" },
      { kind: "command", id: "meeting.togglePlayback" },
    ],
  },
];

/**
 * Commands with a bound key intentionally omitted from the reference page:
 * - `picture.copy`: system Copy (⌘C / Ctrl+C) when the picture viewer is open.
 * - `noteTab.*`, `meeting.addLine`, `meeting.splitLine`, `meeting.changeSpeaker`,
 *   `comparison.cell.*`: contextual row-focus keys (Enter/Delete/F2) shown in their own menus.
 */
export const OMITTED_SHORTCUT_IDS: ReadonlySet<CommandId> = new Set([
  "picture.copy",
  "noteTab.open",
  "noteTab.moveUp",
  "noteTab.moveDown",
  "noteTab.delete",
  "meeting.addLine",
  "meeting.splitLine",
  "meeting.changeSpeaker",
  "comparison.cell.open",
  "comparison.cell.edit",
  "comparison.cell.copy",
]);

/** Every command id accounted for by the generator (listed, grouped, or intentionally omitted). */
export function accountedCommandIds(): Set<CommandId> {
  const ids = new Set<CommandId>(OMITTED_SHORTCUT_IDS);
  for (const section of SECTIONS) {
    for (const row of section.rows) {
      if (row.kind === "command") {
        ids.add(row.id);
        for (const dup of row.duplicates ?? []) ids.add(dup);
      } else {
        for (const id of row.ids) ids.add(id);
      }
    }
  }
  return ids;
}

/** Loads all registered renderer commands using a minimal preload bridge stub when run in Node. */
export async function loadCommands(): Promise<readonly Command[]> {
  if (commands.all().length === 0) {
    const bridge = new Proxy({}, { get: () => () => () => undefined });
    if (typeof globalThis.window === "undefined") {
      (globalThis as unknown as { window: unknown }).window = {
        incarnamind: bridge,
        incarnamindFiles: bridge,
      };
    }
    await import("../src/renderer/src/commands/app");
  }
  return commands.all();
}

function keysForCommand(command: Command, mac: boolean): string {
  if (command.shortcut) {
    if (command.shortcut.macOnly && !mac) return "—";
    const main = keysLabel(keysOn(command.shortcut.keys, mac), mac);
    if (!mac && command.shortcut.alsoOther) {
      return `${main} / ${keysLabel(command.shortcut.alsoOther, false)}`;
    }
    return main;
  }
  if (command.rowKeys) return keysLabel(keysOn(command.rowKeys, mac), mac);
  return "—";
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

function formatGlobalKeys(keys: ShortcutKeys | null, mac: boolean): string {
  return keys ? keysLabel(keysOn(keys, mac), mac) : "—";
}

/** Renders the complete Markdown keyboard shortcuts page for `language` from `allCommands`. */
export function renderKeyboardShortcuts(
  language: Language,
  allCommands: readonly Command[],
): string {
  const byId = new Map(allCommands.map((command) => [command.id, command]));
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
  const lines: string[] = [];

  if (language === "en") {
    lines.push("<!-- Generated by scripts/keyboardShortcuts.ts. Do not edit by hand. -->");
    lines.push("# Keyboard shortcuts");
    lines.push("");
    lines.push("**English** · [简体中文](keyboard-shortcuts.zh-CN.md)");
    lines.push("");
    lines.push(
      `Press ⌘K (Windows and Linux: Ctrl+K) to open \`${t("command.palette.open")}\` and run any command by name. See [Quick start](quick-start.md) to get going.`,
    );
  } else {
    lines.push("<!-- Generated by scripts/keyboardShortcuts.ts. Do not edit by hand. -->");
    lines.push("# 快捷键");
    lines.push("");
    lines.push("[English](keyboard-shortcuts.md) · **简体中文**");
    lines.push("");
    lines.push(
      `按 ⌘K（Windows 和 Linux：Ctrl+K）打开 \`${t("command.palette.open")}\`，按名称运行任意命令。入门步骤见 [快速上手](quick-start.zh-CN.md)。`,
    );
  }

  const header =
    language === "en" ? "| Command | macOS | Windows, Linux |" : "| 命令 | macOS | Windows、Linux |";

  for (const section of SECTIONS) {
    lines.push("");
    lines.push(`## ${section.title[language]}`);
    lines.push("");
    lines.push(header);
    lines.push("| --- | --- | --- |");
    for (const row of section.rows) {
      if (row.kind === "command") {
        const command = byId.get(row.id);
        if (!command) throw new Error(`Missing registered command: ${row.id}`);
        const name = row.labelKey ? t(row.labelKey) : labelOf(command, DEFAULT_CTX, t);
        const otherName = row.otherLabelKey ? t(row.otherLabelKey) : name;
        const label =
          otherName === name
            ? name
            : language === "en"
              ? `${name} (Windows, Linux: ${otherName})`
              : `${name}（Windows、Linux：${otherName}）`;
        const mac = keysForCommand(command, true);
        const other = keysForCommand(command, false);
        lines.push(`| ${escapeCell(label)} | ${escapeCell(mac)} | ${escapeCell(other)} |`);
      } else {
        const first = byId.get(row.ids[0] as CommandId);
        const last = byId.get(row.ids[row.ids.length - 1] as CommandId);
        if (!first || !last) throw new Error(`Missing command in range: ${row.ids.join(", ")}`);
        const mac = `${keysForCommand(first, true)}–${keysForCommand(last, true)}`;
        const other = `${keysForCommand(first, false)}–${keysForCommand(last, false)}`;
        lines.push(
          `| ${escapeCell(row.label[language])} | ${escapeCell(mac)} | ${escapeCell(other)} |`,
        );
      }
    }
  }

  lines.push("");
  if (language === "en") {
    lines.push("## Call help (while recording)");
    lines.push("");
    lines.push(
      `Default global shortcuts work on macOS while a meeting is recording; change or set them on any system in \`${t("settings.title")}\` › \`${t("settings.pages.meetings")}\`.`,
    );
  } else {
    lines.push("## 通话助手（录音期间）");
    lines.push("");
    lines.push(
      `默认全局快捷键在 macOS 会议录音期间生效；在任意系统上都可在 \`${t("settings.title")}\` › \`${t("settings.pages.meetings")}\` 中修改或设置。`,
    );
  }
  lines.push("");
  lines.push(header);
  lines.push("| --- | --- | --- |");
  for (const shortcut of HELP_SHORTCUTS) {
    const label = t(helpShortcutLabel(shortcut));
    const mac = formatGlobalKeys(defaultHelpKeys(shortcut, true), true);
    const other = formatGlobalKeys(defaultHelpKeys(shortcut, false), false);
    lines.push(`| ${escapeCell(label)} | ${escapeCell(mac)} | ${escapeCell(other)} |`);
  }
  lines.push("");
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const all = await loadCommands();
  writeFileSync(join(root, "docs", "keyboard-shortcuts.md"), renderKeyboardShortcuts("en", all));
  writeFileSync(
    join(root, "docs", "keyboard-shortcuts.zh-CN.md"),
    renderKeyboardShortcuts("zh-CN", all),
  );
  console.log("Generated docs/keyboard-shortcuts.md and docs/keyboard-shortcuts.zh-CN.md");
}
