import type {
  CitationAttributes,
  CitationCheck,
  CitationCheckReason,
  CitedOrigin,
} from "../../core/api";
import { citationState, citedSpeakers, quoteStanding } from "../../shared/citations";
import { citationLocation, formatLocation } from "../../shared/locations";
import { asReadNow } from "../../shared/restated";
import { type CitedSource, useComposer } from "./composer";
import { core } from "./core";
import { translateNow } from "./i18n";
import { currentTabOf } from "./layoutSlice";
import { showCitedInTranscript } from "./meetingSheet";
import { closeOldConversationIf, useOldConversationSheet } from "./oldConversationSheet";
import { type AppState, useAppStore, type ViewerTarget } from "./store";
import { type CheckedLine, lineOpenedFor, sourceOpened } from "./viewer/openedForLine";

/** Whether opening the cited place washes the quote: it is there, unless the check could not find it. */
export const quoteSaysSo = (check: CitationCheck) =>
  check === "found" || check === "unsupported" || check === "contradicted";

function sourceIsUsable(source: CitedSource, state: AppState): boolean {
  const tab = currentTabOf(state.layout);
  if (tab?.item.kind !== "document" || tab.item.documentId !== source.documentId) return false;
  if (!state.minds.some((mind) => mind.id === source.mindId)) return false;
  return (
    state.layout?.groups.some((group) =>
      group.tabs.some((tab) => tab.item.kind === "mind" && tab.item.mindId === source.mindId),
    ) ?? false
  );
}

/**
 * Opens a Citation's cited place (a page, slide, section, rows or lines)
 * beside the Mind, with the quote to wash if asked, and the Citation's check,
 * number and label: the viewer colours the quote by the check and shows the
 * check mark, with where it points, beside it. `from`: the group the Mind is
 * in, which the Document opens to the right of. `keep`: a preview of the
 * Document already open is kept.
 */
export function openCited(
  cited: Pick<CitationAttributes, "pageFrom" | "pageTo" | "quote" | "contentHash"> & {
    documentId: string;
    location?: CitationAttributes["location"];
  },
  how: {
    origin: CitedOrigin;
    check: CitationCheck;
    /** Why it can't be checked, when `check` is "cant-check" (#535). */
    checkReason?: CitationCheckReason;
    withQuote: boolean;
    /** The quotes of every Citation the one chip stands for, to mark them all (see `withQuote`). */
    quotes?: readonly string[];
    number?: number;
    label?: string | null;
    from?: string;
    keep?: boolean;
    /** The Document opens without coming to the front, even where the window shows one group. */
    stay?: boolean;
    /** Where to open it, when that isn't where the Citation points: its quote moved in the new version. */
    place?: { pageFrom: number | null; pageTo: number | null };
    /** The Document as it is now, not the version the Citation quotes: the tab says the Document changed. */
    currentVersion?: boolean;
    /** Opened from a Note-conversation reply: raise the meeting's own Transcript sheet when citing it. */
    inReply?: boolean;
    /** The line of a checked file it is opened for (#5002). */
    line?: CheckedLine | null;
  },
): void {
  const { documents } = useAppStore.getState();
  const citation = asReadNow(cited, documents);
  const quotes = how.quotes?.map(
    (quote) => asReadNow({ ...cited, quote }, documents).quote ?? quote,
  );
  const target = {
    documentId: citation.documentId,
    // A whole TXT or Markdown file cited before Locations, whose quote wasn't found, opens at the top.
    pageFrom: (how.place ? how.place.pageFrom : citation.pageFrom) ?? undefined,
    pageTo: (how.place ? how.place.pageTo : citation.pageTo) ?? undefined,
    quote: how.withQuote && citation.quote ? citation.quote : undefined,
    ...(how.withQuote && quotes && quotes.length > 1 && { quotes }),
    ...(how.currentVersion && { currentVersion: true as const }),
    ...(citation.location?.kind === "section" && citation.location.figure
      ? { figure: citation.location.figure }
      : {}),
    citation: {
      check: how.check,
      origin: how.origin,
      ...(how.checkReason ? { checkReason: how.checkReason } : {}),
      ...(how.number && how.number > 0 ? { number: how.number } : {}),
      ...(how.label ? { label: how.label } : {}),
      ...(citation.contentHash ? { contentHash: citation.contentHash } : {}),
      ...(citation.location ? { location: citation.location } : {}),
      ...(citation.pageFrom !== null && { pageFrom: citation.pageFrom }),
      ...(citation.pageTo !== null && { pageTo: citation.pageTo }),
    },
  };
  if (how.inReply && showCitedInTranscript({ ...target, request: 0 })) return;
  const composer = useComposer.getState();
  const seat = composer.seat;
  const previous = composer.citedSource;
  const source = seat
    ? { mindId: seat.mindId, documentId: citation.documentId }
    : previous && sourceIsUsable(previous, useAppStore.getState())
      ? { ...previous, documentId: citation.documentId }
      : null;
  sourceOpened(target.documentId, how.line ?? null, target.quote ?? null);
  const openSheetId = useOldConversationSheet.getState().openId;
  const opened = useAppStore.getState().openDocument(target, {
    as: "citation",
    ...(how.from && { from: how.from }),
    ...(how.keep && { keep: true }),
    ...(how.stay && { stay: true }),
  });
  useComposer.setState({ citedSource: source });
  void Promise.resolve(opened).then((layout) => {
    if (layout) closeOldConversationIf(openSheetId);
  });
}

/**
 * Where the Citation's quote stands in its Document's current version, when it
 * moved: that place, its Location and its label. Null when it is where it was,
 * can't be looked for, or is kept inside a wall the Citation is outside.
 */
async function movedPlace(
  citation: Parameters<typeof openCited>[0],
  mindId: string | null,
): Promise<{
  place: { pageFrom: number | null; pageTo: number | null };
  location: Parameters<typeof openCited>[0]["location"] | null;
  label: string | null;
} | null> {
  const quote = citation.quote ?? "";
  if (!citation.contentHash || quote === "") return null;
  const recheck = await core
    .recheckCitation({
      mindId,
      documentId: citation.documentId,
      quote,
      pageFrom: citation.pageFrom,
      pageTo: citation.pageTo,
      contentHash: citation.contentHash,
      location: citation.location,
      ...(citationLocation(citation)?.kind === "page" && { lookElsewhere: true }),
    })
    .catch((failure: unknown) => {
      console.error("A moved quote couldn't be looked for in its Document's new version.", failure);
      return null;
    });
  if (recheck === null || "keptInside" in recheck) {
    return null;
  }
  const elsewhere = recheck.elsewhere?.location;
  const pageElsewhere = elsewhere?.kind === "page" ? elsewhere : null;
  if (quoteStanding(citation, recheck) !== "moved" && !pageElsewhere) return null;
  const location = pageElsewhere ?? recheck.location ?? citationLocation(citation);
  return {
    place: pageElsewhere
      ? { pageFrom: pageElsewhere.from, pageTo: pageElsewhere.to }
      : { pageFrom: recheck.pageFrom, pageTo: recheck.pageTo },
    location,
    label: location
      ? formatLocation(location, translateNow, {
          speakers: citedSpeakers(citation, useAppStore.getState().documents),
        })
      : null,
  };
}

/**
 * Opens the Document's current version at the Citation's place (#2159): the
 * one action out of the view of the version it was made from. Where the quote
 * moved in the current version, at its new place. The tab keeps the Citation's
 * version, marked as showing the current one, so the viewer still says the
 * Document changed after it was cited, as it does anywhere else.
 */
export async function openCurrentVersion(
  citation: Parameters<typeof openCited>[0],
  how: Parameters<typeof openCited>[1],
): Promise<void> {
  const app = useAppStore.getState();
  // The opener's object needn't carry the check, which `citationState` reads.
  const cited = citationState(
    { ...citation, check: how.check },
    app.status.kind === "ready" ? app.documents : null,
    app.keptCitationTexts,
  );
  // The Document's own viewer is browsing, which a Folder wall leaves open.
  const moved = cited.changedAfterCited ? await movedPlace(citation, null) : null;
  const current = {
    ...citation,
    ...(moved?.location && { location: moved.location }),
  };
  if (moved === null) return openCited(current, { ...how, currentVersion: true });
  openCited(current, {
    ...how,
    currentVersion: true,
    place: moved.place,
    label: moved.label ?? how.label,
  });
}

/**
 * "Open current version" from the page that shows the version a Citation was made from (#2159),
 * at the place that page was opened at. It keeps the origin the page was opened with (#2270): the
 * viewer is outside the assistant, so where the page came from can only be read from the page.
 */
export function openCurrentVersionOf(target: ViewerTarget): Promise<void> {
  const cited = target.citation;
  if (!cited) return Promise.resolve();
  return openCurrentVersion(
    {
      documentId: target.documentId,
      pageFrom: cited.pageFrom ?? null,
      pageTo: cited.pageTo ?? null,
      quote: target.quote ?? null,
      contentHash: cited.contentHash ?? null,
      ...(cited.location && { location: cited.location }),
    },
    {
      origin: cited.origin ?? "note",
      check: cited.check,
      withQuote: true,
      ...(cited.number !== undefined && { number: cited.number }),
      label: cited.label ?? null,
      line: lineOpenedFor(target),
    },
  );
}
