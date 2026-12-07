import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GAP, isSide, RAIL, SIDE_MIN, shownDock } from "./assistantPlace";
import { useCalendars } from "./calendars";
import { loadCallHelpOffer } from "./callHelpOffer";
import { useComingUp } from "./comingUp";
import { useEditMenu } from "./commands/edit";
import { sidebarHandle, useHandle } from "./commands/handles";
import { useKeymap } from "./commands/keymap";
import { AddWebPageDialog } from "./components/AddWebPageDialog";
import { useRememberSidebarWidth } from "./components/AppShell";
import { Workbench } from "./components/assistant/Workbench";
import { CitationStylePickerHost } from "./components/CitationStylePicker";
import { CommandPalette } from "./components/CommandPalette";
import { ConsentDialog } from "./components/ConsentDialog";
import { DropLabel } from "./components/DropLabel";
import { ErrorNotices } from "./components/ErrorNotices";
import { FeedbackDialog } from "./components/FeedbackDialog";
import { DropOverlay, useFileDrop, useWindowDrop } from "./components/FileDrop";
import { FileWriteDialog } from "./components/FileWriteDialog";
import { InfoPanel } from "./components/InfoPanel";
import { MindStyleHost } from "./components/MindStyle";
import { PanelBoundary } from "./components/PanelBoundary";
import { Peek } from "./components/Peek";
import { PictureViewer } from "./components/PictureViewer";
import { ChatGptWelcomeDialog } from "./components/providers/ChatGptSignIn";
import { RequestedDialogs } from "./components/RequestedDialogs";
import { ResizeRod } from "./components/ResizeRod";
import { SharedScreenPicker } from "./components/SharedScreenPicker";
import { Sidebar } from "./components/Sidebar";
import { SidebarControlContext } from "./components/SidebarToggle";
import { TagsDialog } from "./components/TagsDialog";
import { useUndoEscape } from "./components/UndoLine";
import { WordImportDialog } from "./components/WordImportDialog";
import { files } from "./core";
import { useDragState } from "./dragDrop";
import { useEscapeToDismiss } from "./escapeDismiss";
import { useExamplesMenu, useExportMenu } from "./exportMenu";
import { useT } from "./i18n";
import { currentTabOf } from "./layoutSlice";
import type { Words } from "./lineNames";
import { useMeetingHelpInWindow } from "./meetingHelp";
import { useMeetingOffers } from "./meetingOffers";
import { useMeetings } from "./meetings";
import { importReferenceFile, isReferenceFile } from "./referenceImport";
import { useAppStore } from "./store";
import { tabTitle } from "./tabs";
import { useSidebarSlide } from "./useSidebarSlide";
import { useGroupsMerged, useWindowWidth } from "./useWindowWidth";
import "./viewer/viewer.css";
import { useWebPages } from "./webPages";

const SettingsDialog = lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

function LazySettingsDialog() {
  const open = useAppStore((state) => state.settingsOpen);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <SettingsDialog />
    </Suspense>
  );
}

/** The card's distance from the sidebar, and from the window's top, right and bottom edges. */
const CARD_GAP = 8;
const SIDEBAR = { min: 165, max: 480 };
/** What the card keeps beside the sidebar (and an assistant docked beside it), at least. */
const CARD_MIN = 300;

function useWindowTitle(): void {
  const t = useT();
  const title = useAppStore((state) => {
    const tab = currentTabOf(state.layout);
    return tab ? `${tabTitle(state, tab.item, t)} — IncarnaMind` : "IncarnaMind";
  });
  useEffect(() => {
    document.title = title;
  }, [title]);
}

/**
 * Hiding and showing the sidebar (#219, per window in #3937): ⌘\ (Ctrl+\) and View > Hide Sidebar
 * (the "sidebar.toggle" command; the menu's label follows), the title bar's
 * button, and dragging the divider shut. Each window's choice is remembered in its own layout.
 * While a Document viewer and a Note are both open side-by-side, the sidebar folds away and
 * comes back when the viewer closes (DESIGN.md, D76).
 */
function useSidebarControl(
  userHidden: boolean,
  viewerBesideNote: boolean,
  beforeSlide: (shows: boolean) => void,
) {
  const setSidebar = useAppStore((state) => state.setSidebar);
  const [foldedForViewer, setFoldedForViewer] = useState(() => viewerBesideNote && !userHidden);
  const wasTwoPane = useRef(viewerBesideNote);

  useLayoutEffect(() => {
    if (wasTwoPane.current === viewerBesideNote) return;
    wasTwoPane.current = viewerBesideNote;
    if (viewerBesideNote) {
      if (!userHidden) {
        beforeSlide(false);
        setFoldedForViewer(true);
      }
    } else if (foldedForViewer) {
      beforeSlide(true);
      setFoldedForViewer(false);
    }
  }, [viewerBesideNote, userHidden, foldedForViewer, beforeSlide]);

  const hidden = userHidden || foldedForViewer;
  const state = useRef({ hidden, userHidden, foldedForViewer });
  state.current = { hidden, userHidden, foldedForViewer };
  const refocus = useRef(false);

  const setHidden = useCallback(
    (next: boolean) => {
      const now = state.current;
      if (next === now.hidden) return;
      // Hiding what holds the focus takes it to the button that shows it again, however the
      // sidebar is hidden: the button, the shortcut, the View menu, or the divider dragged shut.
      if (next && !refocus.current) {
        const active = document.activeElement;
        refocus.current = active instanceof HTMLElement && active.closest("#sidebar") !== null;
      }
      beforeSlide(!next);
      if (!next && now.foldedForViewer) {
        setFoldedForViewer(false);
        if (now.userHidden) void setSidebar({ hidden: false });
        return;
      }
      void setSidebar({ hidden: next });
    },
    [setSidebar, beforeSlide],
  );
  const toggle = useCallback(() => {
    const active = document.activeElement;
    // Keep the focus where it was: on the button the User used, which may move, or in the page.
    refocus.current = active instanceof HTMLElement && active.dataset.testid === "sidebar-toggle";
    setHidden(!state.current.hidden);
  }, [setHidden]);
  const takeRefocus = useCallback(() => {
    const wanted = refocus.current;
    refocus.current = false;
    return wanted;
  }, []);

  // The View menu says Hide or Show to match.
  useEffect(() => files.setSidebarHidden(hidden), [hidden]);

  return { hidden, setHidden, toggle, takeRefocus };
}

/**
 * While the sidebar is hidden: it slides out over the content when the
 * pointer touches the window's left edge or keyboard focus goes into it, and
 * slides back when the pointer leaves and focus is out.
 */
function useSidebarPeek(hidden: boolean, beforeSlide: (shows: boolean) => void) {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  // Sliding the sidebar out is for the pointer or the keyboard reaching it while hidden: what
  // either was doing while it showed belongs to what the User is leaving. On macOS the button that
  // hides it sits in its header, so pressing it by keyboard puts the focus in the panel; kept, that
  // slide-out would hold the focus there, and the sidebar would stay over the content it was
  // hidden from.
  const wasHidden = useRef(hidden);
  useLayoutEffect(() => {
    if (wasHidden.current === hidden) return;
    wasHidden.current = hidden;
    setPointer(false);
    setFocus(false);
  }, [hidden]);
  // What was true of the sidebar before it hid says nothing about the one the User is left with,
  // and on the render that hides it the flags still hold that: only what both meet counts.
  const peeking = hidden && wasHidden.current === hidden && (pointer || focus);
  const hold = (by: { pointer?: boolean; focus?: boolean }) => {
    const next = hidden && ((by.pointer ?? pointer) || (by.focus ?? focus));
    if (next !== peeking) beforeSlide(next);
    if (by.pointer !== undefined) setPointer(by.pointer);
    if (by.focus !== undefined) setFocus(by.focus);
  };
  return {
    peeking,
    onEdge: () => hold({ pointer: true }),
    panel: {
      onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
        // A menu or dialog the sidebar opened keeps it out until it is closed.
        if (event.currentTarget.querySelector(":popover-open, dialog[open]")) return;
        hold({ pointer: false });
      },
      // Focus the keyboard moved in (not a click's) shows it, and leaving hides it again.
      onFocus: (event: React.FocusEvent<HTMLElement>) => {
        if (event.target.matches(":focus-visible")) hold({ focus: true });
      },
      onBlur: (event: React.FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hold({ focus: false });
      },
    },
  };
}

/**
 * Sidebar with Minds and Documents on the left, on the frame, and the tabs
 * filling the rest in a card on the sheet, 8px from the sidebar and from the
 * window's other edges: up to three groups side by side, each with its tab
 * strip (see `TabGroups`). Files dropped anywhere are added as Documents; a
 * folder dropped is offered for linking; links dropped are saved as web pages.
 */
export function Workspace() {
  const t = useT();
  const device = useAppStore((state) => state.settings?.device);
  const layout = useAppStore((state) => state.layout);
  const setSidebar = useAppStore((state) => state.setSidebar);
  const addDropped = useAppStore((state) => state.addDropped);

  useEffect(() => {
    void useMeetings.getState().load();
    void useMeetingOffers.getState().load();
    void useCalendars.getState().load();
    void useComingUp.getState().load();
    loadCallHelpOffer();
  }, []);

  const fileDrop = useFileDrop(
    (dropped, folders) => {
      // A reference export (CSL JSON, BibTeX, RIS) is imported, not added as a Document (#287).
      const exported = dropped.find((file) => isReferenceFile(file.name));
      const path = exported ? files.pathForFile(exported) : "";
      if (path) void importReferenceFile(path);
      const rest = path ? dropped.filter((file) => file !== exported) : dropped;
      if (rest.length > 0 || folders.length > 0) void addDropped(rest, folders);
    },
    (addresses) => void useWebPages.getState().add(addresses),
  );
  // A target inside that takes the files (a Word file on a Mind) says what its drop does instead.
  const takenInside = useDragState((state) => state.over !== null);
  // Where the drag is: the shell reads the zone alone, so a move redraws the label and not it.
  const zone = useWindowDrop((state) => state.zone);
  const overCard = fileDrop.active && zone === "card";
  const windowWords: Words | null =
    fileDrop.active && !takenInside && zone === "other"
      ? (t) => t(fileDrop.links ? "webPages.drop" : "drop.addToLibrary")
      : null;
  const windowWidth = useWindowWidth();
  const assistantBeside = useAppStore((state) => {
    const place = state.layout?.assistant;
    if (!place || !isSide(shownDock(place, windowWidth))) return 0;
    return (place.folded ? RAIL : SIDE_MIN) + GAP;
  });
  const openSettings = useAppStore((state) => state.openSettings);
  const sidebarWidth = layout?.sidebarWidth ?? device?.sidebarWidth;
  const sidebarHidden = layout?.sidebarHidden ?? device?.sidebarHidden ?? false;
  const merged = useGroupsMerged();
  const viewerBesideNote = useMemo(() => {
    if (merged || !layout || layout.groups.length < 2) return false;
    let hasViewer = false;
    let hasMind = false;
    for (const group of layout.groups) {
      const active = group.tabs.find((tab) => tab.id === group.activeTabId);
      if (active?.item.kind === "document") hasViewer = true;
      else if (active?.item.kind === "mind") hasMind = true;
    }
    return hasViewer && hasMind;
  }, [merged, layout]);
  useWindowTitle();
  useKeymap();
  useMeetingHelpInWindow();
  useEditMenu();
  useEscapeToDismiss();
  useUndoEscape();
  useRememberSidebarWidth(sidebarWidth);
  const workbench = useRef<HTMLDivElement>(null);
  const beforeSlide = useSidebarSlide(workbench);
  const sidebar = useSidebarControl(sidebarHidden, viewerBesideNote, beforeSlide);
  useExportMenu();
  useExamplesMenu();
  const peek = useSidebarPeek(sidebar.hidden, beforeSlide);
  const [announcement, setAnnouncement] = useState("");
  const announced = useRef(sidebar.hidden);
  useEffect(() => {
    if (announced.current === sidebar.hidden) return;
    announced.current = sidebar.hidden;
    setAnnouncement(t(sidebar.hidden ? "sidebar.hidden.announce" : "sidebar.shown.announce"));
  }, [sidebar.hidden, t]);
  const control = useMemo(
    () => ({
      hidden: sidebar.hidden,
      peeking: peek.peeking,
      toggle: sidebar.toggle,
      show: () => sidebar.setHidden(false),
      takeRefocus: sidebar.takeRefocus,
    }),
    [sidebar.hidden, peek.peeking, sidebar.toggle, sidebar.setHidden, sidebar.takeRefocus],
  );
  useHandle(sidebarHandle, control);

  if (!device || sidebarWidth === undefined) return null;
  // What the sidebar may take, with the card's gap and margin and its minimum kept, and the
  // least an assistant docked on a side needs.
  const room = windowWidth - 2 * CARD_GAP - CARD_MIN - assistantBeside;

  return (
    <SidebarControlContext.Provider value={control}>
      <div
        className="relative flex h-screen overflow-hidden bg-frame"
        // The sidebar's panel, and the line about tabs above its foot, are as wide as it.
        style={{ "--sidebar-width": `${sidebarWidth}px` } as React.CSSProperties}
        {...fileDrop.handlers}
      >
        {/* The 8px above the card moves the window like the band does. */}
        <div aria-hidden="true" className="title-bar absolute inset-x-0 top-0 h-2" />
        {/* Shown, this wrapper takes no box of its own; hidden, it is the panel that slides out. */}
        <div
          data-testid="sidebar-panel"
          data-hidden={sidebar.hidden || undefined}
          data-open={peek.peeking || undefined}
          className="sidebar-panel"
          {...peek.panel}
        >
          <PanelBoundary
            name="sidebar"
            frame={{
              tag: "aside",
              className: "flex min-w-[165px] shrink flex-col bg-frame",
              style: { flexBasis: sidebarWidth },
              attributes: { id: "sidebar", "data-testid": "sidebar" },
            }}
          >
            <Sidebar width={sidebarWidth} onOpenSettings={openSettings} />
          </PanelBoundary>
        </div>
        {sidebar.hidden ? (
          <div
            aria-hidden="true"
            data-testid="sidebar-edge"
            className="sidebar-edge"
            onPointerEnter={peek.onEdge}
          />
        ) : (
          <ResizeRod
            label={t("sidebar.resize")}
            width={sidebarWidth}
            min={SIDEBAR.min}
            max={Math.min(SIDEBAR.max, room)}
            direction={1}
            gap
            testId="sidebar-resize"
            onPreview={(width) => void setSidebar({ width }, { commit: false })}
            onCommit={(width) => void setSidebar({ width })}
            onCollapse={() => sidebar.setHidden(true)}
          />
        )}
        <Workbench
          ref={workbench}
          sidebarHidden={sidebar.hidden}
          // The overlay is the card's own light: only under the pointer, and never for a target
          // inside, such as a Folder or the composer, so one target lights at a time (#212, #261).
          cardOverlay={
            fileDrop.active && overCard && !takenInside ? (
              <DropOverlay links={fileDrop.links} />
            ) : null
          }
        />
        <DropLabel instead={windowWords} />
        <PanelBoundary name="overlays">
          <CommandPalette />
          {/* Where Move to… from ⌘K opens when nothing it moves is in sight: where the palette was. */}
          <span
            data-move-to-fallback
            aria-hidden="true"
            className="pointer-events-none fixed top-16 left-[calc(50%-8rem)] size-px"
          />
          <LazySettingsDialog />
          <TagsDialog />
          <RequestedDialogs />
          <InfoPanel />
          <Peek />
          <PictureViewer />
          <AddWebPageDialog />
          <FeedbackDialog />
          <WordImportDialog />
          <ChatGptWelcomeDialog />
          <CitationStylePickerHost />
          <MindStyleHost />
          {/* Open after the dialog that triggered the request, so they show on top of it. */}
          <ConsentDialog />
          <SharedScreenPicker />
          <FileWriteDialog />
        </PanelBoundary>
        <ErrorNotices />
        <p role="status" data-testid="sidebar-announcement" className="sr-only">
          {announcement}
        </p>
      </div>
    </SidebarControlContext.Provider>
  );
}
