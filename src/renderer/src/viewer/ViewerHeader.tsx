import { isMacOS } from "@tiptap/core";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Document } from "../../../core/api";
import { changedSourceLines, citationState, whereQuoteStands } from "../../../shared/citations";
import { displayName, sourceOf } from "../../../shared/documentNames";
import { useAnnotations } from "../annotations";
import { useCitationRecheck, useQuoteLook } from "../citationVersion";
import { CountItLine } from "../components/CountItLine";
import { YourNoteLabel } from "../components/DocumentLabels";
import { InlineName } from "../components/InlineName";
import {
  AreaIcon,
  DocumentLineIcon,
  NoteLineIcon,
  OpenExternallyIcon,
  PinLineIcon,
} from "../components/icons";
import { ObjectMenu, useObjectMenu } from "../components/ObjectMenu";
import { ProblemLine } from "../components/ProblemLine";
import { DocumentTagChips } from "../components/TagChips";
import { useVersionView } from "../components/versions/useVersions";
import { VersionChip, VersionsMenuItem } from "../components/versions/VersionChip";
import { useLeftOutOfEvidence } from "../evidence";
import { useGap, useLanguage, useT } from "../i18n";
import { isListedDocument } from "../meetingTranscript";
import { moveFromMenu } from "../sidebarMoves";
import { useAppStore, type ViewerTarget } from "../store";
import { useRename } from "../useRename";
import { pageDate } from "../webPages";
import { AreaModeContext } from "./areaSelection";
import { citedPlaceGoneLine } from "./citedPlace";
import { checksFile, FileCheckButton } from "./FileCheckButton";
import { hasNarrowHeaderTools, NarrowHeaderTools } from "./narrowToolsMenu";
import { canOpenExternally, useOpenExternally } from "./openExternally";

/** What every view's toolbar needs from its tab: the Document shown, and whether it is a preview. */
export interface ViewerFrame {
  /** Undefined when its Document was deleted. */
  document: Document | undefined;
  /** The tab it is drawn in. */
  tabId: string;
  /** The tab is a preview: the toolbar offers to keep it open. */
  preview: boolean;
  embedded?: boolean;
  keep(): void;
  /** Where the tab was opened, when a Citation opened it: its version and quote. */
  target?: ViewerTarget;
}

export const ViewerFrameContext = createContext<ViewerFrame>({
  document: undefined,
  tabId: "",
  preview: false,
  keep: () => undefined,
});

/** A thin vertical rule between groups of the header's controls. */
export function HeaderDivider({ className }: { className?: string } = {}) {
  return (
    <span
      aria-hidden="true"
      className={className ? `viewer-divider ${className}` : "viewer-divider"}
    />
  );
}

interface ViewerHeaderProps {
  leading?: ReactNode;
  children?: ReactNode;
  /**
   * False when the Document's file couldn't be read, so there is nothing to
   * open. Nor is there while the Document says its file is missing or out of reach.
   */
  openable?: boolean;
  onRetry?: () => void;
  /**
   * The view shows the version a Citation was made from (#2159): the header
   * says nothing of the Document's newer version, which that view's own bar
   * does, and a saved page's date is the cited version's.
   */
  showingCited?: boolean;
  /**
   * The Units the Citation opened the page at aren't in the Document (`citedPlaceGone`): the
   * line under the toolbar says so, after the one that says the Document changed.
   */
  placeGone?: boolean;
  /** View-specific tools moved into the `⋯` menu when the toolbar is too narrow to show them. */
  moreTools?: (close: () => void, width: number, hasCheck: boolean, preview: boolean) => ReactNode;
}

const HeaderControls = createContext<((props: ViewerHeaderProps | null) => void) | null>(null);

/** The tab owns its toolbar while the file and its format-specific controls load or reload. */
export function DocumentToolbar({
  showingCited = false,
  children,
}: {
  showingCited?: boolean;
  children: ReactNode;
}) {
  const [controls, setControls] = useState<ViewerHeaderProps | null>(null);
  return (
    <HeaderControls.Provider value={setControls}>
      <Toolbar {...(controls ?? { showingCited })} />
      {children}
    </HeaderControls.Provider>
  );
}

export function ViewerHeader(props: ViewerHeaderProps) {
  const setControls = useContext(HeaderControls);
  useLayoutEffect(() => {
    if (!setControls) return;
    setControls(props);
    return () => setControls(null);
  }, [setControls, props]);
  return setControls ? null : <Toolbar {...props} />;
}

/**
 * A Document tab's 36px toolbar, under its group's tab strip: the outline
 * toggle (`leading`), the Document's kind and name, its Tags, the view's own
 * controls (`children`: where it is, page navigation and zoom for a PDF),
 * then Keep open for a preview, and "Open in default app" (for a web page,
 * when it was fetched and "Open the live page"). Under it, for a file
 * IncarnaMind wrote, that checks don't count it as evidence, with Count it (#80).
 */
function Toolbar({
  leading,
  children,
  openable = true,
  onRetry,
  showingCited = false,
  placeGone = false,
  moreTools,
}: ViewerHeaderProps) {
  const t = useT();
  const language = useLanguage();
  const gap = useGap();
  const { document, tabId, preview, keep, target, embedded } = useContext(ViewerFrameContext);
  const viewingOldVersion = useVersionView((state) => (tabId ? tabId in state.byTab : false));
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const cited = target?.citation ?? null;
  const citedState = useMemo(
    () =>
      cited && target
        ? citationState(
            {
              documentId: target.documentId,
              contentHash: cited.contentHash ?? null,
              check: cited.check,
              pageFrom: cited.pageFrom ?? target.pageFrom ?? null,
              pageTo: cited.pageTo ?? target.pageTo ?? null,
            },
            documents,
          )
        : null,
    [cited, target, documents],
  );
  const changedState = citedState?.changedAfterCited ?? false;
  // The cited version's own view says how it stands, not the newer one's.
  const rechecked =
    !showingCited && cited && target?.quote
      ? {
          documentId: target.documentId,
          contentHash: cited.contentHash ?? null,
          pageFrom: cited.pageFrom ?? target.pageFrom ?? null,
          pageTo: cited.pageTo ?? target.pageTo ?? null,
          quote: target.quote,
          location: cited.location,
        }
      : null;
  // The Document's own viewer is browsing, which a Folder wall leaves open (#1934).
  const checked = useCitationRecheck(rechecked, changedState, document?.contentHash, null);
  const recheck = useQuoteLook(rechecked, checked, null);
  const citedPlace = {
    pageFrom: cited?.pageFrom ?? target?.pageFrom ?? null,
    pageTo: cited?.pageTo ?? target?.pageTo ?? null,
    location: cited?.location ?? null,
  };
  const changed =
    !showingCited && citedState
      ? changedSourceLines(changedState, citedPlace, recheck, document, language, t).note
      : null;
  const standing =
    recheck === null || recheck === "failed" || "keptInside" in recheck
      ? null
      : (whereQuoteStands(citedPlace, recheck)?.standing ?? null);
  const gone = placeGone && target ? citedPlaceGoneLine(target, t, documents, standing) : null;
  const notice = [changed?.notice, changed?.quote, gone].reduce<string>(
    (text, line) => (line ? `${text}${text ? gap(text, line) : ""}${line}` : text),
    "",
  );
  // A saved page's date is the shown version's: the cited one while it is shown (#2159).
  const fetchedAt =
    showingCited && document?.web
      ? (document.web.versions.find((each) => each.contentHash === cited?.contentHash)?.fetchedAt ??
        document.web.fetchedAt)
      : (document?.web?.fetchedAt ?? null);
  const { open: openExternally, problem } = useOpenExternally(document);
  const leftOut = useLeftOutOfEvidence(document);
  const objectMenu = useObjectMenu({ kind: "document", id: document?.id ?? "" });
  const panelOpen = useAnnotations((state) => state.panelOpen[tabId] === true);
  const room = useAnnotations((state) => state.room[tabId] ?? true);
  const listInPlace = useAnnotations((state) => state.listInPlace[tabId] === true);
  const togglePanel = useAnnotations((state) => state.togglePanel);
  const areaMode = useContext(AreaModeContext);
  const rename = useRename<HTMLButtonElement>(`viewer:${document?.id}`);
  const header = useRef<HTMLElement>(null);
  const renameDocument = useAppStore((state) => state.renameDocument);

  if (embedded) {
    return children ? (
      <header
        data-testid="viewer-embedded-header"
        className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1 text-small leading-5 text-ink-meta [&_.viewer-meta]:not-sr-only"
      >
        {children}
      </header>
    ) : null;
  }

  const hasCheck = Boolean(
    document &&
      !viewingOldVersion &&
      checksFile(document) &&
      document.status !== "failed" &&
      document.status !== "no-text",
  );

  return (
    <>
      <header
        data-testid="viewer-header"
        data-toolbar
        {...(document ? objectMenu.rowProps : {})}
        ref={header}
        className={`viewer-header${areaMode ? " viewer-header--area" : ""}${
          hasCheck ? " viewer-header--check" : ""
        }${preview ? " viewer-header--preview" : ""}${listInPlace ? " viewer-header--list-only" : ""}`}
      >
        {leading}
        {document && (
          <DocumentLineIcon
            kind={document.kind}
            className={`viewer-kind ${leading ? "ml-1" : "ml-1.5"}`}
          />
        )}
        <div className="viewer-title-slot">
          {document && rename.renaming ? (
            <span className="ml-1 min-w-15 max-w-md flex-1">
              <InlineName
                value={document.name}
                label={t("documents.renameLabel", { name: document.name })}
                testId="viewer-title-rename"
                {...rename.field((name) => renameDocument(document.id, name))}
              />
            </span>
          ) : document ? (
            <button
              {...(isListedDocument(document) && rename.nameProps)}
              type="button"
              // Out of the toolbar's tab order: a click focuses it for F2, and its menu has Rename.
              tabIndex={-1}
              data-testid="viewer-title"
              title={
                displayName(document) === sourceOf(document)
                  ? displayName(document)
                  : `${displayName(document)}
${sourceOf(document)}`
              }
              className="viewer-title cursor-default text-left"
            >
              {displayName(document)}
            </button>
          ) : null}
        </div>
        <div className="viewer-name-area">
          {document && <YourNoteLabel item={document} />}
          {document && isListedDocument(document) && <DocumentTagChips document={document} />}
        </div>
        <div className="contents" inert={listInPlace}>
          {children}
        </div>
        {areaMode && (
          <button
            type="button"
            data-testid="viewer-area-select"
            aria-pressed={areaMode.active}
            aria-label={areaMode.active ? t("viewer.area.selected") : t("viewer.area.select")}
            title={
              areaMode.active
                ? areaMode.purpose === "highlight"
                  ? t("viewer.area.highlightTip")
                  : t("viewer.area.activeTip")
                : t("viewer.area.selectTip", { key: isMacOS() ? "⌥" : "Alt" })
            }
            onClick={() => areaMode.setActive(!areaMode.active)}
            className="viewer-icon-button viewer-area-select"
          >
            <AreaIcon />
          </button>
        )}
        {preview && (
          <button
            type="button"
            data-testid="viewer-keep"
            title={t("viewer.keepTip")}
            onClick={keep}
            className="viewer-keep"
          >
            <PinLineIcon />
            <span>{t("viewer.keep")}</span>
          </button>
        )}
        {fetchedAt && (
          <span data-testid="viewer-web-fetched" className="viewer-meta">
            {t("webPages.fetched", { date: pageDate(fetchedAt, language) })}
          </span>
        )}
        {document && canOpenExternally(document, openable) && (
          <button
            type="button"
            data-testid="viewer-open-externally"
            aria-label={t(document.web ? "webPages.openLive" : "documents.copy.open")}
            title={document.web ? document.web.address : t("documents.copy.open")}
            onClick={openExternally}
            className="viewer-icon-button viewer-open-externally"
          >
            <OpenExternallyIcon />
          </button>
        )}
        {document && !viewingOldVersion && (
          <FileCheckButton
            document={document}
            contentHash={showingCited ? (cited?.contentHash ?? null) : null}
          />
        )}
        {document && tabId && (
          <VersionChip tabId={tabId} target={{ kind: "document", id: document.id }} />
        )}
        {document && (
          <button
            type="button"
            data-testid="viewer-annotations-toggle"
            aria-pressed={panelOpen}
            aria-label={t("annotations.open")}
            title={
              !room && !panelOpen
                ? t("annotations.needsRoom")
                : t(panelOpen ? "annotations.close" : "annotations.open")
            }
            disabled={!room && !panelOpen}
            onClick={() => togglePanel(!panelOpen, tabId)}
            className="viewer-icon-button viewer-annotations-toggle"
          >
            <NoteLineIcon />
          </button>
        )}
        {document && (
          <ObjectMenu
            target={{ kind: "document", id: document.id }}
            label={t("documents.more", { name: displayName(document) })}
            here={{
              ...(onRetry && { "document.retry": onRetry }),
              "document.rename": rename.start,
              "document.moveTo": () =>
                moveFromMenu(header.current, { kind: "document", id: document.id }),
            }}
            first={(close) => {
              const width =
                header.current?.getBoundingClientRect().width ?? Number.POSITIVE_INFINITY;
              const sharedFolded = hasNarrowHeaderTools(
                width,
                hasCheck,
                preview,
                Boolean(areaMode),
              );
              const extra = !listInPlace
                ? (moreTools?.(close, width, hasCheck, preview) ?? null)
                : null;
              if (!sharedFolded && extra === null) return null;
              return (
                <>
                  {sharedFolded && (
                    <NarrowHeaderTools
                      width={width}
                      hasCheck={hasCheck}
                      preview={preview}
                      keep={keep}
                      areaActive={areaMode?.active}
                      onToggleArea={
                        areaMode ? () => areaMode.setActive(!areaMode.active) : undefined
                      }
                      close={close}
                    />
                  )}
                  {extra}
                </>
              );
            }}
            more={
              tabId
                ? (close) => (
                    <VersionsMenuItem tabId={tabId} testId="document-versions" close={close} />
                  )
                : undefined
            }
            className="viewer-icon-button"
          />
        )}
      </header>
      {problem && (
        <ProblemLine
          testId="viewer-open-problem"
          title={problem.fullMessage}
          className="shrink-0 px-4 py-2"
        >
          {problem.message}
        </ProblemLine>
      )}
      {notice && (
        <ProblemLine role="status" testId="viewer-citation-changed" className="shrink-0 px-4 py-2">
          {notice}
        </ProblemLine>
      )}
      {document && leftOut && (
        <CountItLine document={document} testId="viewer-own-file" className="shrink-0 px-4 py-2">
          {t("evidence.ownFile")}
        </CountItLine>
      )}
    </>
  );
}
