import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Document, DocumentPlace, LayoutTab } from "../../../../core/api";
import { citedTextKept } from "../../../../shared/citations";
import { useAnnotations, useDocumentAnnotations } from "../../annotations";
import { useViewerHandle, ViewerTabContext } from "../../commands/handles";
import { AnnotationsPanel } from "../../components/AnnotationsPanel";
import { ReadOnlyVersionView } from "../../components/versions/ReadOnlyVersionView";
import { useVersionView } from "../../components/versions/useVersions";
import { useHandedReadAgain } from "../../handedOnDisk";
import { useT } from "../../i18n";
import { useNoAiConnected } from "../../ownAiPanel";
import { useAppStore, type ViewerTarget } from "../../store";
import { takeContentFocus } from "../../tabFocus";
import { keepTabPlace, keptTabPlace } from "../../tabPlaces";
import { AnnotationAreas } from "../../viewer/AnnotationAreas";
import { AnnotationExportLine } from "../../viewer/AnnotationExportLine";
import { AreaModeContext, AreaOverlay, RegionHighlight } from "../../viewer/areaSelection";
import { CitationPickLine } from "../../viewer/CitationPickLine";
import { CitedVersionView } from "../../viewer/CitedVersionView";
import { DocumentView } from "../../viewer/DocumentView";
import { useKeptScroll } from "../../viewer/keptScroll";
import { LostHighlightsLine } from "../../viewer/LostHighlightsLine";
import { useSettledTarget } from "../../viewer/openedForLine";
import { type PlaceMemory, PlaceMemoryContext, type ViewPlace } from "../../viewer/place";
import { ReplacedEditLine } from "../../viewer/ReplacedEditLine";
import { SelectionMenu } from "../../viewer/SelectionMenu";
import { type SelectionReader, SelectionReaderContext } from "../../viewer/selectedText";
import { steadyVersion, useHandVersions, wroteByHand } from "../../viewer/slides/handVersions";
import { DocumentToolbar, type ViewerFrame, ViewerFrameContext } from "../../viewer/ViewerHeader";
import { DocumentRemoved } from "../../viewer/ViewerMessage";
import { ActionProblemLine } from "../ActionProblemLine";
import { DrawnItemGate } from "./DrawnItemGate";

/** How far the User scrolls a preview, at least, to keep it: the jump to the quote doesn't count. */
const KEEP_AFTER_SCROLL_PX = 120;
/** The least viewer the list opens in at all. */
const LEAST_VIEWER_WITH_LIST = 420;
/** Below this the list takes the page's place; from it, it sits beside the page. */
const LIST_BESIDE_FROM = 760;

/**
 * What the viewer shows of a Document's file, as a key that changes when
 * there is something new to show, so the view reads the file again: a new
 * version, once it is indexed (its `contentHash`), or the file back after it
 * went missing or out of reach, or a PDF recovers with its last good bytes (#1954).
 * A file that goes while it is shown leaves
 * what was read of it on screen. A Transcript reads its file again itself as
 * lines arrive, so a new version doesn't start it afresh (#136).
 */
function useFileKey(document: Document | undefined): string {
  const id = document?.id;
  const available = document?.fileStatus === "available";
  const ready = document?.kind === "pdf" && document.status === "ready";
  // A deck's version its hand edits here wrote keeps the view: it draws what they wrote (#149).
  const steady = useHandVersions((state) =>
    document ? steadyVersion(state, document.id, document.contentHash) : undefined,
  );
  const version = document?.kind === "transcript" ? "" : steady;
  const [returns, setReturns] = useState(0);
  const last = useRef({ id, available, ready, version });
  useEffect(() => {
    const before = last.current;
    if (
      before.id === id &&
      available &&
      (!before.available || (ready && !before.ready && version === before.version))
    ) {
      setReturns((count) => count + 1);
    }
    last.current = { id, available, ready, version };
  }, [id, available, ready, version]);
  return `${id}:${version}:${returns}`;
}

/** Keeps a view's place for the open request (see `PlaceMemory`). */
function usePlaceMemory(target: ViewerTarget, tabId: string): PlaceMemory {
  const of = `document:${target.documentId}#${target.request}`;
  return useMemo(() => {
    const recall = () => keptTabPlace(tabId, of) as ViewPlace | null;
    return {
      recall,
      remember: (place) => keepTabPlace(tabId, of, { ...recall(), ...place }),
    };
  }, [of, tabId]);
}

/** Keys that scroll a page, not type in it. */
const SCROLL_KEYS = ["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "];
/** How far in from a scroller's right edge a press is on its scrollbar, overlaid or not. */
const SCROLLBAR_PX = 16;

/**
 * A preview is kept once the User reads it (VS Code's preview tabs): a scroll
 * of at least `KEEP_AFTER_SCROLL_PX` with the wheel, the keys or the
 * scrollbar (not the jump to the quote), or a selection of some text. Native
 * listeners, in the capture phase: scroll events don't bubble.
 */
function useKeepOnReading(section: HTMLElement | null, tabId: string, preview: boolean) {
  useEffect(() => {
    if (!section || !preview) return;
    /** When the User last moved the page themselves; a scrollbar held down counts until let go. */
    let intent = 0;
    let scrolled = 0;
    const lastTop = new WeakMap<EventTarget, number>();
    const keep = () => {
      void useAppStore.getState().changeLayout({ type: "keep", tabId });
    };
    const moves = () => {
      intent = Date.now();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (SCROLL_KEYS.includes(event.key)) moves();
    };
    // A press on a scrollbar (a scroller's edge), not on a button that moves the page.
    const onDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) return;
      if (event.offsetX >= target.clientWidth - SCROLLBAR_PX) intent = Number.POSITIVE_INFINITY;
    };
    const onUp = () => {
      if (intent === Number.POSITIVE_INFINITY) intent = Date.now();
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim().length >= 2) keep();
    };
    const onScroll = (event: Event) => {
      const element = event.target;
      if (!(element instanceof HTMLElement)) return;
      const before = lastTop.get(element) ?? element.scrollTop;
      lastTop.set(element, element.scrollTop);
      if (Date.now() - intent > 400) return;
      scrolled += Math.abs(element.scrollTop - before);
      if (scrolled >= KEEP_AFTER_SCROLL_PX) keep();
    };
    const capture = { capture: true, passive: true };
    section.addEventListener("wheel", moves, capture);
    section.addEventListener("keydown", onKey, capture);
    section.addEventListener("pointerdown", onDown, capture);
    section.addEventListener("pointerup", onUp, capture);
    section.addEventListener("scroll", onScroll, capture);
    return () => {
      section.removeEventListener("wheel", moves, capture);
      section.removeEventListener("keydown", onKey, capture);
      section.removeEventListener("pointerdown", onDown, capture);
      section.removeEventListener("pointerup", onUp, capture);
      section.removeEventListener("scroll", onScroll, capture);
    };
  }, [section, tabId, preview]);
}

/**
 * A Document's tab: its toolbar and the view for its kind (PDF, Word,
 * PowerPoint, Excel, CSV, Markdown, text, web page), at the place it was opened, a
 * Citation's quote washed. It follows the Document's file on disk: a new
 * version is shown once it is indexed, and a file that went missing is shown
 * again when it comes back, at the same place.
 */
export function DocumentTab({ tab }: { tab: LayoutTab }) {
  const t = useT();
  const documentId = tab.item.kind === "document" ? tab.item.documentId : "";
  // The same target until the tab is opened at another place: each new layout is a new object.
  const placeKey = JSON.stringify(tab.place ?? {});
  const target = useSettledTarget(
    useMemo<ViewerTarget>(
      () => ({ documentId, ...(JSON.parse(placeKey) as DocumentPlace), request: tab.opened }),
      [documentId, placeKey, tab.opened],
    ),
  );
  /** The version the Citation this tab was opened from quotes, when it is another one (#2159). */
  const citedVersion =
    target.currentVersion === true ? null : (target.citation?.contentHash ?? null);
  // Deleted Documents leave the list, so a target that isn't in it has been removed.
  const document = useAppStore((state) => state.documents.find((each) => each.id === documentId));
  // The cited version edited by hand in this window is the version shown, edits and all (#149).
  const editedHere = useHandVersions(
    (state) =>
      citedVersion !== null &&
      document !== undefined &&
      wroteByHand(state, document.id, citedVersion, document.contentHash),
  );
  // A Citation's Document that went with its Linked folder, whose quoted text was kept.
  const unlinked = useAppStore((state) => {
    if (!target.citation) return false;
    return citedTextKept(
      {
        documentId,
        contentHash: target.citation.contentHash ?? null,
        pageFrom: target.pageFrom ?? null,
        pageTo: target.pageTo ?? null,
      },
      state.keptCitationTexts,
    );
  });
  useHandedReadAgain(document);
  const preview = tab.preview;
  const tabId = tab.id;
  const frame = useMemo<ViewerFrame>(
    () => ({
      document,
      tabId,
      preview,
      keep: () => void useAppStore.getState().changeLayout({ type: "keep", tabId }),
      target,
    }),
    [document, tabId, preview, target],
  );
  const fileKey = useFileKey(document);
  const places = usePlaceMemory(target, tab.id);
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [viewerWidth, setViewerWidth] = useState(0);
  const setRoom = useAnnotations((state) => state.setRoom);
  const setListInPlace = useAnnotations((state) => state.setListInPlace);
  const viewerId = tab.id;
  const panelOpen = useAnnotations((state) => state.panelOpen[viewerId] === true);
  const togglePanel = useAnnotations((state) => state.togglePanel);
  const loadAnnotations = useAnnotations((state) => state.load);
  const shownDocumentId = document?.id;
  const storedAnnotations = useDocumentAnnotations(shownDocumentId ?? "");
  const shownVersion = document?.contentHash;
  // A new version of the file re-anchors its highlights: read them again with its text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is what reloads them
  useEffect(() => {
    if (shownDocumentId) void loadAnnotations(shownDocumentId);
  }, [loadAnnotations, shownDocumentId, shownVersion]);
  const [reader, setReader] = useState<SelectionReader | null>(null);
  const [areaActive, setAreaActive] = useState(false);
  const [areaPurpose, setAreaPurpose] = useState<"ask" | "highlight">("ask");
  // A reader is a function: kept as one, not called as an update.
  const lendReader = useCallback((lent: SelectionReader | null) => setReader(() => lent), []);
  useKeepOnReading(section, tab.id, tab.preview);
  useKeptScroll(document?.kind === "pdf" ? null : section, places, fileKey);
  useEffect(() => {
    if (!section) return;
    return takeContentFocus(tab.id, () => section.focus({ preventScroll: true }));
  }, [section, tab.id]);
  // Below 760 the list takes the page's place; a pane that a resize narrows past it closes, keeping the page.
  const wide = useRef(false);
  useEffect(() => {
    if (!section || !document) return;
    const measure = () => {
      const width = section.clientWidth;
      setViewerWidth(width);
      setRoom(viewerId, width >= LEAST_VIEWER_WITH_LIST);
      if (
        useAnnotations.getState().panelOpen[viewerId] &&
        wide.current &&
        width < LIST_BESIDE_FROM
      ) {
        useAnnotations.getState().togglePanel(false, viewerId);
      }
      wide.current = width >= LIST_BESIDE_FROM;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    return () => observer.disconnect();
  }, [section, document, setRoom, viewerId]);
  const areaMode = useMemo(
    () => ({
      active: areaActive,
      purpose: areaPurpose,
      setPurpose: setAreaPurpose,
      setActive: (active: boolean) => {
        setAreaActive(active);
        if (!active) setAreaPurpose("ask");
        // The viewer takes the focus, so Enter can take the page in view and Esc can stop.
        if (active) section?.focus();
      },
    }),
    [areaActive, areaPurpose, section],
  );
  // Sheets pick cells, not areas (#118).
  const areaAvailable =
    document !== undefined && document.kind !== "xlsx" && document.kind !== "csv";
  // An area picked to ask about needs an AI of the User's to take it (#3764); highlighting doesn't.
  const noAi = useNoAiConnected();
  const areaShown = areaAvailable && (!noAi || areaPurpose === "highlight");
  const areaCommand = useMemo(
    () =>
      areaAvailable
        ? {
            ...(!noAi && { select: () => areaMode.setActive(!areaMode.active) }),
            highlight: () => {
              setAreaPurpose("highlight");
              setAreaActive(true);
              section?.focus();
            },
          }
        : {},
    [areaAvailable, areaMode, section, noAi],
  );
  useViewerHandle("area", areaCommand, tab.id);
  const inPlace = panelOpen && viewerWidth > 0 && viewerWidth < LIST_BESIDE_FROM;
  useEffect(() => {
    setListInPlace(viewerId, inPlace);
  }, [inPlace, setListInPlace, viewerId]);
  const closeList = () => {
    togglePanel(false, viewerId);
    section?.querySelector<HTMLElement>('[data-testid="document-file-menu"]')?.focus();
  };
  const showPage = () => {
    togglePanel(false, viewerId);
    section?.focus();
  };

  const viewing = useVersionView((state) => state.byTab[tab.id] ?? null);
  const viewingVersion =
    document !== undefined &&
    viewing !== null &&
    viewing.target.kind === "document" &&
    viewing.target.id === document.id
      ? viewing
      : null;

  const showingCited =
    citedVersion !== null &&
    document !== undefined &&
    document.contentHash !== citedVersion &&
    !editedHere;
  return (
    <section
      ref={setSection}
      data-testid="viewer"
      data-surface="viewer"
      data-document-id={documentId}
      aria-label={t("viewer.label")}
      tabIndex={-1}
      className="viewer-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-sheet"
    >
      <ViewerTabContext.Provider value={tab.id}>
        <AreaModeContext.Provider value={areaShown ? areaMode : null}>
          <ViewerFrameContext.Provider value={frame}>
            <PlaceMemoryContext.Provider value={places}>
              <div className={inPlace ? "flex min-w-0 shrink-0" : "flex min-h-0 min-w-0 flex-1"}>
                <div
                  className={`relative flex min-h-0 min-w-0 flex-col [container:viewer/inline-size] ${
                    inPlace ? "h-9 flex-1 shrink-0 overflow-hidden" : "flex-1"
                  }`}
                >
                  <DocumentToolbar key={documentId} showingCited={showingCited}>
                    <ActionProblemLine place="viewer" className="px-4 py-1.5" />
                    {document && !viewingVersion && !showingCited && (
                      <>
                        <ReplacedEditLine document={document} tabId={tab.id} />
                        <LostHighlightsLine document={document} viewerId={viewerId} />
                      </>
                    )}
                    {!document ? (
                      <DocumentRemoved quote={target.quote} unlinked={unlinked} />
                    ) : viewingVersion ? (
                      <ReadOnlyVersionView
                        target={viewingVersion.target}
                        version={viewingVersion.version}
                        numbered={viewingVersion.numbered}
                        totalVersions={viewingVersion.totalVersions}
                        comparing={viewingVersion.comparing}
                        document={document}
                        viewerTarget={target}
                        onToggleCompare={() => useVersionView.getState().toggleCompare(tab.id)}
                        onBack={() => useVersionView.getState().close(tab.id)}
                      />
                    ) : (
                      <Suspense key={fileKey} fallback={null}>
                        <SelectionReaderContext.Provider value={lendReader}>
                          <DrawnItemGate kind="document" id={documentId}>
                            {showingCited ? (
                              <CitedVersionView document={document} target={target} />
                            ) : (
                              <DocumentView document={document} target={target} />
                            )}
                          </DrawnItemGate>
                        </SelectionReaderContext.Provider>
                      </Suspense>
                    )}
                  </DocumentToolbar>
                  {document && reader && (
                    <SelectionMenu document={document} section={section} reader={reader} />
                  )}
                  {document && areaAvailable && (
                    <AreaOverlay section={section} document={document} />
                  )}
                  {document && <CitationPickLine documentId={document.id} />}
                  {document && (
                    <AnnotationAreas section={section} annotations={storedAnnotations} />
                  )}
                  {document && (
                    <RegionHighlight
                      section={section}
                      unit={target.pageFrom ?? null}
                      area={target.area}
                    />
                  )}
                  {document && <AnnotationExportLine documentId={document.id} />}
                </div>
                {document && panelOpen && !inPlace && (
                  <AnnotationsPanel document={document} container={section} onClose={closeList} />
                )}
              </div>
              {document && panelOpen && inPlace && (
                <AnnotationsPanel
                  document={document}
                  container={section}
                  inPlace
                  onClose={closeList}
                  onShowPage={showPage}
                />
              )}
            </PlaceMemoryContext.Provider>
          </ViewerFrameContext.Provider>
        </AreaModeContext.Provider>
      </ViewerTabContext.Provider>
    </section>
  );
}
