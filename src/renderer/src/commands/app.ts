import type { BlockOrigin } from "../../../core/api";
import { MENU_COMMANDS } from "../../../shared/commands";
import { useChecks } from "../checks";
import { useCitationStylePicker } from "../citationStylePicker";
import { useVersionView } from "../components/versions/useVersions";
import { startContradictionCheck } from "../contradictions";
import { files } from "../core";
import { originOf } from "../editor/blockOrigins";
import { blockAt } from "../editor/noteKeymap";
import { openOrigin } from "../editor/originActions";
import { openFigureSchedule, tieOutFigures } from "../figures";
import { useFindSources } from "../findSources";
import { translateNow } from "../i18n";
import { currentTabOf } from "../layoutSlice";
import { canStartSkillDraft, startSkillFromMind } from "../makeSkill";
import { checkFromAssistant, showCheckCard } from "../mindCheck";
import { useMindTools } from "../mindTools";
import { forgetNewMindKeys, holdNewMindKeys } from "../newMindKeys";
import { useHeldOutlines, useNoteOutlines } from "../noteOutline";
import { useReferenceImport } from "../referenceImport";
import { useAppStore } from "../store";
import { useWordImport } from "../wordImport";
import { addDocumentCommands } from "./addDocuments";
import { analysisCommands } from "./analysis";
import { answerTableCommands } from "./answerTables";
import { appearanceCommands } from "./appearance";
import { askYourAiCommands } from "./askYourAi";
import { assistantCommands } from "./assistant";
import { bibliographyCommands } from "./bibliography";
import { blockCommands, noteOfBlock } from "./blocks";
import { calendarCommands } from "./calendars";
import { canvasCommands } from "./canvases";
import { chartCommands } from "./charts";
import { checkCommands } from "./checks";
import { commentCommands } from "./comments";
import { comparisonCommands } from "./comparisons";
import { deletedCommands } from "./deleted";
import { editCommands } from "./edit";
import { evidenceCommands } from "./evidence";
import { exampleCommands } from "./examples";
import { exportCommands } from "./exports";
import { feedbackCommands } from "./feedback";
import { figureCommands, figureScheduleCommands } from "./figures";
import { fileCommands } from "./fileInfo";
import { footnoteCommands } from "./footnotes";
import { formatCommands } from "./format";
import {
  activeViewerHandle,
  citationHandle,
  citedVersionInUse,
  findHandleInUse,
  homeNextHandle,
  readMindHandle,
  sidebarHandle,
  viewerHandleInUse,
} from "./handles";
import { languageCommands } from "./language";
import { libraryCommands } from "./library";
import { linkCommands } from "./links";
import { meetingHelpCommands } from "./meetingHelp";
import { meetingCommands } from "./meetings";
import { newFolderCommands } from "./newFolder";
import { noteBasicsCommands } from "./noteBasics";
import { noteTabCommands } from "./noteTabs";
import {
  answerCommands,
  citationCommands,
  documentCommands,
  folderCommands,
  linkedFolderCommands,
  mindCommands,
  mixedSelectionCommands,
  tagCommands,
} from "./objects";
import { pageCommands } from "./page";
import { pageBreakCommands } from "./pageBreaks";
import { paletteCommands } from "./palette";
import { peekCommands } from "./peek";
import { pictureCommands } from "./pictures";
import { proposalCommands } from "./proposals";
import { researchCommands } from "./research";
import { reviewCommands } from "./review";
import { sortCommands } from "./sort";
import "./objectMenus";
import { annotationCommands } from "./annotations";
import { deckCommands } from "./decks";
import { mindSourceCommands } from "./mindSources";
import { type Command, type CommandContext, commands, fromMenu } from "./registry";
import { selectionCommands } from "./selection";
import { settingsPageCommands } from "./settings";
import { styleCommands } from "./style";
import { tableCommands } from "./tables";
import { tabCommands } from "./tabs";
import { taggingCommands } from "./tagging";
import { mindInFront, mindLiveShown, mindShown, onlyOne } from "./targets";
import { taskCommands } from "./tasks";
import { viewerSelectionCommands } from "./viewerSelection";
import { webPageCommands } from "./webPages";
import { wordLookCommands } from "./wordLook";

/** Where the Block a menu names, or else the one the cursor is in, was added from; null if nowhere. */
function originShown(ctx: CommandContext): BlockOrigin | null {
  if (ctx.focus?.kind === "block") {
    const editor = noteOfBlock(ctx);
    return editor && originOf(editor.state, ctx.focus.id);
  }
  const editor = readMindHandle.current?.editor;
  if (!editor || editor.isDestroyed) return null;
  const block = blockAt(editor.state.selection);
  return block ? originOf(editor.state, block.id) : null;
}

const versionableTab = (ctx: CommandContext) => {
  const layout = useAppStore.getState().layout;
  const tab =
    ctx.focus?.kind === "tab"
      ? layout?.groups.flatMap((each) => each.tabs).find((each) => each.id === ctx.focus?.id)
      : currentTabOf(layout);
  const kind = tab?.item.kind;
  return kind === "mind" || kind === "canvas" || kind === "document" ? tab : null;
};

/** The outline of the Note a menu names, or the one in front, while it is shown (#3414). */
const outlineHeld = (ctx: CommandContext) => {
  const mindId = mindShown(ctx);
  return mindId ? useHeldOutlines.getState()[mindId] : undefined;
};

/** The Mind a command acts on: the one a menu names, else the one in front (⌘K, the assistant). */
function mindOf(ctx: CommandContext): string | null {
  const targets = ctx.selection.length > 0 ? ctx.selection : ctx.focus ? [ctx.focus] : [];
  return targets.find((each) => each.kind === "mind")?.id ?? mindInFront();
}

/** The stepper of the focused group's viewer, else of a viewer shown (`QuoteStepper`). */
const quoteStepsInUse = () => viewerHandleInUse("quoteSteps", useAppStore.getState().layout);

const appCommands: readonly Command[] = [
  {
    ...fromMenu("mind.new"),
    shortcut: { keys: MENU_COMMANDS["mind.new"].keys, also: "CmdOrCtrl+N" },
    group: "main",
    top: 20,
    reversible: true,
    run: async () => {
      holdNewMindKeys(translateNow("mind.opening"));
      if ((await useAppStore.getState().createMind({ titled: true })) === null) forgetNewMindKeys();
    },
  },
  {
    id: "window.new",
    label: "menu.newWindow",
    assistant: false,
    // macOS only: Ctrl+Alt+N is AltGr+N on Windows/Linux keyboards (#3937).
    shortcut: { keys: "CmdOrCtrl+Alt+N", macOnly: true },
    group: "open",
    reversible: true,
    run: () => {
      void files.openNewWindow();
    },
  },
  {
    id: "home.open",
    label: "home.title",
    group: "open",
    reversible: true,
    run: () => useAppStore.getState().openHome(),
  },
  {
    id: "artifacts.open",
    label: "artifacts.open.command",
    keywords: ["artifacts.open.keywords"],
    group: "open",
    reversible: true,
    run: () => useAppStore.getState().openArtifacts(),
  },
  {
    id: "word.import",
    // It waits for the User's choice in a file picker.
    assistant: false,
    label: "wordImport.command",
    group: "main",
    reversible: true,
    run: () => useWordImport.getState().pick(),
  },

  ...addDocumentCommands,
  ...editCommands,
  ...selectionCommands,
  ...mindCommands,
  ...canvasCommands,
  ...documentCommands,
  ...peekCommands,
  ...folderCommands,
  ...mixedSelectionCommands,
  ...taggingCommands,
  ...newFolderCommands,
  ...tagCommands,
  ...linkedFolderCommands,
  ...deletedCommands,
  ...libraryCommands,
  ...languageCommands,
  ...appearanceCommands,
  ...answerCommands,
  ...citationCommands,
  ...figureCommands,
  ...figureScheduleCommands,
  ...tabCommands,
  ...meetingCommands,
  ...calendarCommands,
  ...meetingHelpCommands,
  ...webPageCommands,
  ...deckCommands,
  ...viewerSelectionCommands,
  ...annotationCommands,
  ...feedbackCommands,
  ...exampleCommands,
  ...sortCommands,
  ...fileCommands,
  ...evidenceCommands,
  ...mindSourceCommands,
  ...comparisonCommands,
  ...commentCommands,
  ...researchCommands,
  ...analysisCommands,
  ...exportCommands,
  ...taskCommands,
  ...wordLookCommands,
  ...pageCommands,
  ...styleCommands,
  {
    ...fromMenu("settings.open"),
    group: "open",
    reversible: true,
    run: () => useAppStore.getState().openSettings(),
  },
  ...settingsPageCommands,
  ...paletteCommands,
  {
    ...fromMenu("sidebar.toggle"),
    label: (_ctx, t) => t(sidebarHandle.current?.hidden ? "menu.showSidebar" : "menu.hideSidebar"),
    group: "main",
    reversible: true,
    when: () => sidebarHandle.current !== null,
    run: () => sidebarHandle.current?.toggle(),
  },
  {
    id: "sources.find",
    label: "command.sources.find",
    keywords: ["command.sources.find.keywords"],
    group: "main",
    reversible: true,
    run: () => useFindSources.getState().show(),
  },
  ...assistantCommands,
  ...answerTableCommands,
  {
    id: "citation.open",
    label: "command.citation.open",
    shortcut: { keys: "CmdOrCtrl+Alt+O" },
    group: "open",
    reversible: true,
    // While a Citation's card shows (hovered, focused or clicked), or from its menu.
    when: (ctx) => ctx.here?.["citation.open"] !== undefined || citationHandle.current !== null,
    run: (ctx) => (ctx.here?.["citation.open"] ?? citationHandle.current?.open)?.(),
  },
  {
    id: "viewer.openCurrentVersion",
    label: "command.viewer.openCurrentVersion",
    group: "open",
    reversible: true,
    when: () => citedVersionInUse(useAppStore.getState().layout) !== null,
    run: () => citedVersionInUse(useAppStore.getState().layout)?.openCurrent(),
  },
  // A Citation that needs re-check (#99), or a scan's unsure word to look at (#535), while its
  // card shows or from its menu: the note's ⌘Z takes each back.
  ...(["update", "keepOld", "pageChecked"] as const).map(
    (choice): Command => ({
      id: `citation.${choice}`,
      label: `citation.${choice}`,
      group: "main",
      reversible: true,
      when: (ctx) =>
        ctx.here?.[`citation.${choice}`] !== undefined ||
        (citationHandle.current?.choices()[choice] ?? null) !== null,
      run: (ctx) =>
        (ctx.here?.[`citation.${choice}`] ?? citationHandle.current?.choices()[choice])?.(),
    }),
  ),
  {
    // The Mind in front's citation style (#289): the same picker as its References' button.
    id: "mind.citationStyle",
    label: "citationStyle.command",
    keywords: ["citationStyle.keywords", "references.title"],
    group: "main",
    // The picker's choice is taken back with Undo.
    reversible: true,
    // A Mind's row in the sidebar picks for that Mind.
    when: (ctx) =>
      onlyOne(ctx) && (ctx.here?.["mind.citationStyle"] !== undefined || mindInFront() !== null),
    run: (ctx) => {
      if (ctx.here?.["mind.citationStyle"]) return ctx.here["mind.citationStyle"]();
      const mindId = mindInFront();
      if (!mindId) return;
      const button = document.querySelector<HTMLElement>(
        `article[data-mind-id="${mindId}"] [data-testid="references-style"]`,
      );
      useCitationStylePicker.getState().show(mindId, button);
    },
  },
  {
    id: "versions.open",
    label: "versions.command",
    keywords: ["versions.keywords"],
    group: "main",
    reversible: true,
    when: (ctx) => versionableTab(ctx) !== null,
    run: (ctx) => {
      const tab = versionableTab(ctx);
      if (tab) requestAnimationFrame(() => useVersionView.getState().requestOpen(tab.id));
    },
  },
  {
    id: "home.nextStep",
    label: (_ctx, t) => homeNextHandle.current?.label ?? t("home.next.command"),
    group: "main",
    top: 9,
    reversible: true,
    when: () => homeNextHandle.current !== null && !homeNextHandle.current.busy,
    run: () => homeNextHandle.current?.run(),
  },
  {
    id: "mind.tieOut",
    label: "figures.command",
    group: "main",
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindShown(ctx) !== null,
    run: (ctx) => {
      const mindId = mindShown(ctx);
      if (mindId) return tieOutFigures(mindId);
    },
  },
  {
    // The Note's figures as they stand, without starting a Check: the check badge's card no longer
    // links to them (#2869).
    id: "mind.figures",
    label: "figures.title",
    group: "main",
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindShown(ctx) !== null,
    run: (ctx) => {
      const mindId = mindShown(ctx);
      if (mindId) return openFigureSchedule(mindId);
    },
  },
  {
    id: "mind.check",
    label: "mindCheck.command",
    purpose: "mindCheck.command.purpose",
    keywords: ["mindCheck.command.keywords"],
    group: "main",
    top: 12,
    // It changes no words: its marks go with Check again, or when the sentence is edited.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindLiveShown(ctx) !== null,
    enabled: (ctx) => {
      const mindId = mindLiveShown(ctx);
      return mindId && useChecks.getState().running[mindId]
        ? { reason: "mindCheck.alreadyChecking" }
        : true;
    },
    run: (ctx) => {
      const mindId = mindLiveShown(ctx);
      if (mindId) return checkFromAssistant(mindId, false, ctx.assistant === true);
    },
  },
  {
    id: "mind.checkEverySentence",
    label: "mindCheck.every",
    keywords: ["mindCheck.command.keywords"],
    group: "main",
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindLiveShown(ctx) !== null,
    run: (ctx) => {
      const mindId = mindLiveShown(ctx);
      if (mindId) return checkFromAssistant(mindId, true, ctx.assistant === true);
    },
  },
  {
    id: "mind.checks",
    label: "health.label",
    keywords: ["badge.command.keywords"],
    group: "main",
    // Opening the card changes nothing.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindLiveShown(ctx) !== null,
    run: async (ctx) => {
      const mindId = mindLiveShown(ctx);
      if (!mindId) return;
      await useAppStore.getState().openMind(mindId);
      showCheckCard(mindId);
    },
  },
  {
    id: "mind.checkContradictions",
    label: "contradictions.command",
    purpose: "contradictions.command.purpose",
    keywords: ["contradictions.command.keywords"],
    group: "main",
    // It changes no words: its marks go with Check again, or when the sentence is edited.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindLiveShown(ctx) !== null,
    run: (ctx) => {
      const mindId = mindLiveShown(ctx);
      if (mindId) return startContradictionCheck(mindId);
    },
  },
  {
    // The AI drafts it in the Mind's card; nothing is saved until the User saves it.
    id: "skill.fromMind",
    label: "skills.make.command",
    keywords: ["skills.settings.title"],
    group: "main",
    reversible: true,
    when: (ctx) => {
      const mindId = mindOf(ctx);
      return onlyOne(ctx) && mindId !== null && canStartSkillDraft(mindId);
    },
    run: (ctx) => {
      const mindId = mindOf(ctx);
      if (mindId) return startSkillFromMind(mindId);
    },
  },
  {
    id: "references.import",
    // It waits for the User's choice in a file picker.
    assistant: false,
    label: "references.import.menu",
    group: "file",
    // The import is taken back with Undo.
    reversible: true,
    enabled: () =>
      useReferenceImport.getState().phase === "running"
        ? { reason: "references.import.running.reason" }
        : true,
    run: () => useReferenceImport.getState().start(),
  },
  {
    // Suggest as I write (#282): on asks for consent first, as the switch in Settings does.
    id: "suggestions.toggle",
    assistant: { never: "privacy" },
    label: (_ctx, t) =>
      t(
        useAppStore.getState().settings?.user.suggestWhileWriting
          ? "command.suggestions.off"
          : "command.suggestions.on",
      ),
    keywords: ["suggestions.settings.switch"],
    group: "main",
    reversible: true,
    when: () => useAppStore.getState().settings !== null,
    run: () => {
      const on = useAppStore.getState().settings?.user.suggestWhileWriting ?? false;
      return useAppStore.getState().updateSettings({ user: { suggestWhileWriting: !on } });
    },
  },
  ...blockCommands,
  {
    id: "block.openSource",
    label: "origin.open",
    group: "open",
    // Opening a conversation changes nothing.
    reversible: true,
    when: (ctx) => originShown(ctx) !== null,
    run(ctx) {
      const origin = originShown(ctx);
      if (origin) void openOrigin(origin);
    },
  },
  {
    id: "mind.outline",
    label: (ctx, t) => {
      const mindId = mindShown(ctx);
      const open = mindId !== null && useNoteOutlines.getState().open.has(mindId);
      return t(open ? "noteTabs.hide" : "noteTabs.show");
    },
    keywords: ["editor.outline.title", "viewer.outline.label", "editor.slash.heading1"],
    shortcut: { keys: "CmdOrCtrl+Alt+L" },
    group: "main",
    // Run again, it switches back; the Note's text doesn't change.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && outlineHeld(ctx)?.has() === true,
    run: (ctx) => outlineHeld(ctx)?.toggle(),
  },
  {
    id: "mind.find",
    label: "editor.find.label",
    shortcut: { keys: "CmdOrCtrl+F" },
    group: "main",
    reversible: true,
    when: () => mindInFront() !== null,
    run: () => {
      const mindId = mindInFront();
      if (mindId) useMindTools.getState().showFind(mindId);
    },
  },
  {
    id: "viewer.find",
    label: "viewer.find.label",
    shortcut: { keys: "CmdOrCtrl+F" },
    group: "main",
    reversible: true,
    when: (ctx) =>
      (ctx.surface === "palette"
        ? viewerHandleInUse("find", useAppStore.getState().layout)
        : activeViewerHandle("find", useAppStore.getState().layout)) !== null,
    run: (ctx) => {
      const layout = useAppStore.getState().layout;
      const handle =
        ctx.surface === "palette"
          ? viewerHandleInUse("find", layout)
          : activeViewerHandle("find", layout);
      handle?.open();
    },
  },
  {
    id: "mind.replace",
    label: "editor.replace.label",
    shortcut: { keys: "CmdOrCtrl+Alt+F" },
    group: "main",
    reversible: true,
    when: () => mindInFront() !== null,
    run: () => {
      const mindId = mindInFront();
      if (mindId) useMindTools.getState().showFind(mindId, { replace: true });
    },
  },
  {
    id: "mind.findNext",
    label: "command.mind.findNext",
    shortcut: { keys: "CmdOrCtrl+G" },
    group: "main",
    reversible: true,
    when: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, { any: ctx.surface === "palette" }) !== null,
    run: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, { any: ctx.surface === "palette" })?.next(),
  },
  {
    id: "mind.findPrevious",
    label: "command.mind.findPrevious",
    shortcut: { keys: "CmdOrCtrl+Shift+G" },
    group: "main",
    reversible: true,
    when: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, { any: ctx.surface === "palette" }) !== null,
    run: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, {
        any: ctx.surface === "palette",
      })?.previous(),
  },
  // ⌘G and ⇧⌘G step through a find's matches first, then through the quotes of a chip (#3654).
  {
    id: "citation.nextQuote",
    label: "command.citation.nextQuote",
    shortcut: { keys: "CmdOrCtrl+G" },
    group: "open",
    reversible: true,
    when: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, { any: ctx.surface === "palette" }) === null &&
      quoteStepsInUse() !== null,
    run: () => quoteStepsInUse()?.next(),
  },
  {
    id: "citation.previousQuote",
    label: "command.citation.previousQuote",
    shortcut: { keys: "CmdOrCtrl+Shift+G" },
    group: "open",
    reversible: true,
    when: (ctx) =>
      findHandleInUse(useAppStore.getState().layout, { any: ctx.surface === "palette" }) === null &&
      quoteStepsInUse() !== null,
    run: () => quoteStepsInUse()?.previous(),
  },
  ...footnoteCommands,
  ...noteBasicsCommands,
  ...pageBreakCommands,
  ...pictureCommands,
  ...formatCommands,
  ...linkCommands,
  ...bibliographyCommands,
  ...tableCommands,
  ...chartCommands,
  ...noteTabCommands,
  ...proposalCommands,
  ...reviewCommands,
  ...checkCommands,
  ...askYourAiCommands,
];

for (const command of appCommands) commands.register(command);
