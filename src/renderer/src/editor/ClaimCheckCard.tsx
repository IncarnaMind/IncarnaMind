import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type * as Y from "yjs";
import type {
  AgentPairing,
  CitationAttributes,
  ClaimCalculation,
  ClaimChange,
  ClaimCheckPart,
  ClaimPartSpan,
  QuotedWords,
} from "../../../core/api";
import { changeView } from "../../../shared/checkChange";
import {
  citedSpeakers,
  type QuotedWordsOnPage,
  shownDocumentName,
} from "../../../shared/citations";
import {
  checkedScope,
  checkedWith,
  coveredPart,
  SENTENCES_CHECKED_AT_MOST,
  saysNotFound,
  supportedByOwnNotesOnly,
  workedOutOf,
} from "../../../shared/claimChecks";
import { isOwnView, restsOnPassage } from "../../../shared/claimParts";
import { hasKnownDomain } from "../../../shared/claimRows";
import { quotedSourceText } from "../../../shared/figureSchedule";
import { formulaText } from "../../../shared/formula";
import type { MessageKey } from "../../../shared/i18n";
import {
  citationLocation,
  formatLocation,
  openKind,
  type Translate,
} from "../../../shared/locations";
import { stoppedAtBudget } from "../../../shared/readBudget";
import { comparableSentence } from "../../../shared/sentences";
import { checkedByMe } from "../../../shared/signOffs";
import { unreadFiguresOf } from "../../../shared/unreadFigures";
import { verificationOf } from "../../../shared/verification";
import { savedPageSource } from "../../../shared/webSource";
import { useAddedDocuments } from "../addedDocuments";
import { askToFix, useFixingSentence } from "../askAboutNote";
import {
  askedAbout,
  askFirstAgent,
  useAgentRequests,
  useAgentsToAsk,
  useNoModel,
} from "../askYourAi";
import {
  addAsCitation,
  addPartCitations,
  checkAgain,
  closeOpenClaim,
  closePeekingClaim,
  removeClaimMark,
  replaceCitation,
  setClaimFocus,
  setOpenClaim,
  setPeekingClaim,
  useChecks,
  widenCitation,
} from "../checks";
import { useChecksWaitForConsent } from "../checksConsent";
import { requestCitationPicker } from "../citationPick";
import { CountItLine } from "../components/CountItLine";
import {
  CalculatorLineIcon,
  CheckedByMeIcon,
  CheckLineIcon,
  ClaimMarkIcon,
  type ClaimMarkState,
  CutIcon,
  EraseIcon,
  FindSourcesLineIcon,
  FirstReadingIcon,
  ImproveIcon,
  MineLineIcon,
  marginClaimMarkIcon,
  OpenBesideLineIcon,
  PencilLineIcon,
  QuoteIcon,
  RetryLineIcon,
  SearchLineIcon,
  SparkLineIcon,
} from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { useObjectMenu } from "../components/ObjectMenu";
import { LineAction } from "../components/ProblemLine";
import { askInAssistant } from "../conversations";
import { applyCorrection, correctionsFor, type PartCorrection } from "../correctionFixes";
import { reasonText, sentenceReasonText } from "../cost";
import { useEdits } from "../editWithAi";
import { openFigureSchedule } from "../figures";
import { useFindSources } from "../findSources";
import { fixSentence, offersFixSentence } from "../fixSentence";
import { useHandedFile } from "../handedFiles";
import { translateNow, useLanguage, useT } from "../i18n";
import { groupsMerged } from "../layoutSlice";
import { useModelNames } from "../modelNames";
import { useFade } from "../motion";
import { useNotices } from "../notices";
import { citationStepOpen } from "../nudges";
import { openCited } from "../openCited";
import { useBackgroundAgent, useNoteAgentName } from "../ownAiInNote";
import { ownAiOnlyNow } from "../ownAiPanel";
import { acceptChange, changeToMake } from "../ownChange";
import { useQuotedWordsOnPage } from "../quotedWordsOnPage";
import { useScopeName } from "../scopeDocuments";
import { useAppStore } from "../store";
import {
  applyDocumentWording,
  applyFigure,
  askedSentenceOf,
  askVerdictOf,
  checkStateKey,
  cutSentence,
  cutUnsupported,
  keepAsView,
  misnamesFigure,
  offersFindSources,
  offersFixes,
  offersKeepAsView,
  offersNotFound,
  offersUseFigure,
  searchedLess,
  sentenceOf,
  uncoveredOf,
} from "../unsupportedFixes";
import { recordUsage } from "../usage";
import {
  type CitationDecision,
  citationDecision,
  citationsOf,
  quotedWordsAsks,
} from "./alreadyCited";
import { CardKeyHint } from "./CardKeyHint";
import { ChangedCitations } from "./ChangedSourceNotice";
import { CheckChangeView } from "./CheckChangeView";
import { CheckedByLine } from "./CheckedByLine";
import { FoldedQuotes, QuoteGroupView, setQuotesFolded, useQuotesFolded } from "./CheckQuoteGroups";
import { CheckWorkingView } from "./CheckWorkingView";
import { ChooseCitationAction } from "./ChooseCitationAction";
import { CardButtons, CardMenu } from "./ClaimCardActions";
import { ClaimOutline } from "./ClaimOutline";
import {
  type CardPart,
  cardParts,
  citesMore,
  correctionOf,
  FoldLine,
  PartBlock,
  type PartCitations,
  PartQuote,
  PartsCoverage,
  partFix,
  partQuotes,
  partReason,
  partTone,
  partVerdictText,
  QuoteSource,
  showsEveryQuote,
} from "./ClaimPartRows";
import { ClaimSentence } from "./ClaimSentence";
import { CorrectionConflict, correctionLabel } from "./CorrectionOffer";
import { type CardAction, splitActions } from "./cardActions";
import {
  cameBack,
  focusFirstAction,
  goingElsewhere,
  isSpaceKey,
  keepFocusInside,
  returnAtEnds,
} from "./cardFocus";
import { placeChange } from "./changePlacement";
import { useRecordCheckMarkDwell } from "./checkMarkDwell";
import { useCardPlace } from "./checkPlace";
import type { NumberedCitation } from "./citationNumbers";
import { useReadableQuote } from "./citationScan";
import { badgeCorner, claimCardPlace } from "./claimCardPlace";
import {
  claimNow,
  claimPartRows,
  firstReadingShown,
  foundElsewhere,
  markOf,
  readsTheSame,
  type ShownClaim,
  waitingParts,
} from "./claimChecks";
import { sentenceMarks } from "./claimSentenceMarks";
import { LibrarySource } from "./LibrarySource";
import {
  ConversationIdContext,
  InReplyContext,
  MindIdContext,
  SignOffsContext,
  useCitedOrigin,
} from "./mindContext";
import { checkOpinion, opinionChecks } from "./opinionChecks";
import { Popover } from "./Popover";
import { PropertySource } from "./PropertySource";
import { keyboardTakesOver, onKeyboardTakesOver, pointerMayAsk } from "./pointerRest";
import { MoreQuotes, type MoreShown, QuoteLink } from "./QuoteLink";
import { isQuietFocus } from "./quietFocus";
import { quoteGroups } from "./quoteGroups";
import { RecordCiteResults } from "./RecordCiteResults";
import { readDocumentsText } from "./readDocumentsText";
import { signOffWords } from "./SignOff";
import {
  citationSignOff,
  currentSigner,
  noteDocOf,
  partCitationOwner,
  setCitationSignOffs,
  useDocumentVersions,
  usePersonId,
} from "./signOffActions";
import { CitationChip, OpenCitation, UnsupportedCited } from "./UnsupportedCited";

/** How long a pointer rests on a mark before its card shows, and how long it may leave before it goes. */
const SHOW_MS = 120;
const HIDE_MS = 200;

/** The card's colours, as a Citation card's in the same state. */
const TONE: Record<ClaimMarkState, string> = {
  checking: "checking",
  supported: "found",
  unsupported: "unsupported",
  contradicted: "contradicted",
  "own-view": "own-view",
  "not-checked": "cant-check",
  "needs-recheck": "checking",
};

const NO_DECISION: CitationDecision = { kind: "none" };
const NO_AGENTS: readonly AgentPairing[] = [];

/**
 * What Tab reaches but the focus doesn't start on: the card's ⋯, a group's label, and the line that
 * says no passage was found, whose Search all is not what the card leads with (#3715).
 */
const FOCUS_LATER =
  '[data-testid="check-menu"], [data-testid="claim-group-label"], .claim-card-none button';

/** The key of a ✓ card's one quote, whose count opens the others. */
const FINE = "fine";
/** The keys of a card's groups of quotes, whose counts open the rest of each (#3715). */
const GROUPS = ["group:otherwise", "group:so", "group:"] as const;
const NONE_OPEN: ReadonlySet<string> = new Set();

/** Whether a part's span leaves out of `text` nothing but spaces and stops. */
const coversSentence = (text: string, span: { start: number; end: number }) =>
  !/[\p{L}\p{N}]/u.test(text.slice(0, span.start) + text.slice(span.end));

/**
 * The card's Accept change that ⌘↩ presses, as it presses a change's Accept in the Note; null when
 * the key isn't ⌘↩ or the card has none, which leaves the key to whatever else takes it.
 */
export function acceptKeyed(
  event: KeyboardEvent,
  card: HTMLElement | null,
): HTMLButtonElement | null {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return null;
  const accept = card?.querySelector<HTMLButtonElement>('[data-testid="claim-accept-change"]');
  return accept && !accept.disabled ? accept : null;
}

/**
 * Asks the assistant to look for the sentence on the web (#128), which a model
 * that can search does. The card says so first when web search is off (`ClaimCard`).
 */
/**
 * The table row the Note's text at `at` is in, its cells as the agent is told them:
 * "Fuel | 4,215 | 3,900"; null outside a table.
 */
function rowAt(editor: Editor, at: number): string | null {
  const place = editor.state.doc.resolve(Math.min(at, editor.state.doc.content.size));
  for (let depth = place.depth; depth > 0; depth--) {
    const row = place.node(depth);
    if (row.type.name !== "tableRow") continue;
    const cells: string[] = [];
    row.forEach((cell) => {
      cells.push(cell.textContent.trim());
    });
    return cells.join(" | ");
  }
  return null;
}

function searchTheWeb(mindId: string, sentence: string): void {
  const text = translateNow("claim.webQuestion", { sentence });
  // With only their own AI, it searches the web itself (#3612).
  if (ownAiOnlyNow()) void askFirstAgent(mindId, { kind: "question", text }, { reportNone: true });
  else void askInAssistant({ text, mindId });
}

/** Lazily allocated interaction state for a mark once the pointer or keyboard touches it (#3943). */
export interface MarkInteraction {
  askers: Set<string>;
  timer: number | undefined;
  mounted: boolean;
  sourcePickerOpen: boolean;
  enteredFromMark: boolean;
  openedByKeyboard: boolean;
  stopKeyboardTakesOver: (() => void) | null;
}

/** Mounted only for the rare closed mark whose Citations have failed `quotedWords` (#3943). */
export function QuotedWordsWatcher({
  asks,
  mindId,
  onChange,
}: {
  asks: readonly { words: QuotedWords; cited: CitationAttributes }[];
  mindId: string;
  onChange(onPage: QuotedWordsOnPage): void;
}) {
  const onPage = useQuotedWordsOnPage(asks, mindId, useContext(ConversationIdContext));
  useEffect(() => {
    onChange(onPage);
  }, [onPage, onChange]);
  return null;
}

export interface MarkDisplayInfo {
  plus: boolean;
  quotedAsks: readonly { words: QuotedWords; cited: CitationAttributes }[];
  headingKey: MessageKey;
}

const NO_QUOTED_ASKS: readonly { words: QuotedWords; cited: CitationAttributes }[] = [];

const markDisplayCache = new WeakMap<
  ShownClaim["check"],
  {
    reads: ShownClaim["reads"];
    shown: ShownClaim["shown"];
    citations: ShownClaim["citations"];
    readOnly: boolean;
    info: MarkDisplayInfo;
  }
>();

/**
 * Computes a closed mark's `+` indicator, `quotedWords` asks, and state heading key, cached by
 * `(check, reads, shown, citations)` so position-only shifts (typing, paste) do O(1) work (#3943).
 */
export function markDisplayInfo(
  editor: Editor,
  claim: ShownClaim,
  readOnly: boolean,
  quotedOnPage?: QuotedWordsOnPage,
): MarkDisplayInfo {
  const cacheable = quotedOnPage === undefined && claim.citations !== undefined;
  if (cacheable) {
    const cached = markDisplayCache.get(claim.check);
    if (
      cached &&
      cached.reads === claim.reads &&
      cached.shown === claim.shown &&
      cached.citations === claim.citations &&
      cached.readOnly === readOnly
    ) {
      return cached.info;
    }
  }
  const state = claim.shown.state;
  const awaiting = foundElsewhere(claim);
  const needsAddable = !readOnly && (state === "supported" || awaiting) && claim.kind !== "chart";
  const quotedAsks = needsAddable ? quotedWordsAsks(editor.state, claim) : NO_QUOTED_ASKS;
  const rows = needsAddable ? claimPartRows(claim.reads) : undefined;
  const plus = needsAddable
    ? rows
      ? citesMore(editor.state, claim, rows, quotedOnPage)
      : citationDecision(editor.state, claim, quotedOnPage).kind === "add"
    : false;
  const info: MarkDisplayInfo = {
    plus,
    quotedAsks,
    headingKey: checkStateKey(editor, claim),
  };
  if (cacheable) {
    markDisplayCache.set(claim.check, {
      reads: claim.reads,
      shown: claim.shown,
      citations: claim.citations,
      readOnly,
      info,
    });
  }
  return info;
}

interface OpenClaimPopoverProps {
  given: ShownClaim;
  markKey: string;
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  place: string;
  button: HTMLButtonElement;
  readOnly: boolean;
  pinned: boolean;
  requestedFocus: boolean;
  fixingBy: string | null;
  byKeyboard: boolean;
  t: Translate;
  cardRef: RefObject<HTMLDivElement | null>;
  interaction: MarkInteraction;
  hold(source: string, on: boolean, now?: boolean): void;
  dismiss(): void;
  sourcePickerChanged(open: boolean): void;
  returnToNote(): void;
}

function sameOpenPopoverProps(a: OpenClaimPopoverProps, b: OpenClaimPopoverProps): boolean {
  return (
    (a.given === b.given ||
      (a.given.kind === b.given.kind &&
        a.given.check === b.given.check &&
        a.given.reads === b.given.reads &&
        a.given.shown === b.given.shown &&
        a.given.citations === b.given.citations &&
        a.given.holdsWithItsText === b.given.holdsWithItsText)) &&
    a.markKey === b.markKey &&
    a.editor === b.editor &&
    a.mindId === b.mindId &&
    a.doc === b.doc &&
    a.place === b.place &&
    a.button === b.button &&
    a.readOnly === b.readOnly &&
    a.pinned === b.pinned &&
    a.requestedFocus === b.requestedFocus &&
    a.fixingBy === b.fixingBy &&
    a.byKeyboard === b.byKeyboard &&
    a.t === b.t &&
    a.cardRef === b.cardRef &&
    a.interaction === b.interaction &&
    a.hold === b.hold &&
    a.dismiss === b.dismiss &&
    a.sourcePickerChanged === b.sourcePickerChanged &&
    a.returnToNote === b.returnToNote
  );
}

/**
 * The open check card, outline, and all card-only store subscriptions: mounted only while a mark's
 * card is pinned or peeking so hundreds of closed marks stay lightweight (#3943).
 */
export const OpenClaimPopover = memo(function OpenClaimPopover({
  given,
  markKey,
  editor,
  mindId,
  doc,
  place,
  button,
  readOnly,
  pinned,
  requestedFocus,
  fixingBy,
  byKeyboard,
  t,
  cardRef,
  interaction,
  hold,
  dismiss,
  sourcePickerChanged,
  returnToNote,
}: OpenClaimPopoverProps) {
  // Follow only changes to this sentence, its Citations, or editability so typing elsewhere in a
  // long Note does not re-render the open card on every keystroke (#3943).
  const live = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const found = claimNow(current.state, markKey, given);
      const cited = citationsOf(current.state, found);
      const changeKey = readOnly
        ? ""
        : (() => {
            const placed = placeChange(current.state, found);
            return placed.ok
              ? `ok:${placed.edits.map((e) => `${e.from - found.sentence.from}:${e.to - found.sentence.from}:${e.text}`).join(",")}`
              : placed.why;
          })();
      const correctionsKey = readOnly
        ? ""
        : correctionsFor(current, found)
            .map((c) => `${c.span?.start ?? ""}:${c.span?.end ?? ""}:${c.correction.from}`)
            .join("|");
      return {
        claim: found,
        cited,
        editable: current.isEditable,
        rowText: rowAt(current, found.sentence.from),
        changeKey,
        correctionsKey,
        citedKey: cited
          .map(
            (each) =>
              `${each.number}:${each.attributes.documentId ?? ""}:${each.attributes.contentHash ?? ""}:${each.attributes.passageId ?? ""}:${each.attributes.pageFrom ?? ""}:${each.attributes.pageTo ?? ""}:${each.attributes.location ?? ""}:${each.attributes.check ?? ""}:${each.attributes.quote ?? ""}:${each.attributes.quotedWords ?? ""}`,
          )
          .join("|"),
      };
    },
    equalityFn: (a, b) =>
      b !== null &&
      a.editable === b.editable &&
      a.rowText === b.rowText &&
      a.changeKey === b.changeKey &&
      a.correctionsKey === b.correctionsKey &&
      a.citedKey === b.citedKey &&
      readsTheSame(a.claim, b.claim),
  });
  const claim = live.claim;
  const currentClaim = () => claimNow(editor.state, markKey, claim);
  const state = claim.shown.state;
  const awaiting = foundElsewhere(claim);
  const running = useChecks((store) => store.running[mindId] !== undefined);
  const automaticOpen = useChecks((store) => store.openClaimAutomatic[place] === true);
  useRecordCheckMarkDwell({
    markId: markKey,
    open: true,
    eligible: !(pinned && automaticOpen),
  });
  const [inCard, setInCard] = useState(false);
  const onPage = useQuotedWordsOnPage(
    state === "supported" || awaiting ? quotedWordsAsks(editor.state, claim) : [],
    mindId,
    useContext(ConversationIdContext),
  );
  const decision =
    !readOnly && (state === "supported" || awaiting)
      ? citationDecision(editor.state, claim, onPage)
      : NO_DECISION;
  const added = useAddedDocuments((store) => store.byMind[mindId]?.[claim.check.id]?.length ?? 0);
  const heading = t(checkStateKey(editor, claim));
  const editing = useEdits((store) => store.pending[mindId] !== undefined);
  const noModel = useNoModel();
  // The Note checks a file an agent handed over: no change to its words reaches the file, which is
  // the agent's to fix, so asking it is the card's first action (#3493).
  const fileOnly = useHandedFile(mindId, doc) !== null;
  const fixable = !readOnly && !noModel && !fileOnly && offersFixSentence(editor, claim);
  // A check or an Edit with AI under way would write over the words a correction changes. With a
  // model, the model writes them, as Fix the sentence: pasted in by code they broke 33 of 48 (#3383).
  const corrections =
    readOnly || running || editing || fixable || fileOnly ? [] : correctionsFor(editor, claim);
  // The one test ⌘K and Accept ask too, so Accept is offered only where it works (#3715).
  const placed = readOnly ? { ok: false as const } : changeToMake(editor, mindId, claim);
  const ownChange = placed.ok ? placed.change : null;
  const agents = useAgentsToAsk(mindId);
  // With the Note's own input, its fix goes into the Note's conversation, on the AI that runs it (#3896).
  const noteAgent = useBackgroundAgent(mindId);
  const noteAgentName = useNoteAgentName(mindId);
  const askable = useMemo(
    () => (noteAgent ? [{ ...noteAgent, name: noteAgentName }] : agents),
    [noteAgent, noteAgentName, agents],
  );
  const requests = useAgentRequests(mindId);
  const asked = askedAbout(
    requests,
    agents,
    claim.check.id,
    comparableSentence(claim.sentence.text),
  );

  // The ⋯ is first in Tab order, on the verdict's line where it is drawn; the focus starts on the
  // card's first action after it (#2869).
  const takeFirstAction = useCallback(() => {
    focusFirstAction(cardRef.current, button, FOCUS_LATER);
    setClaimFocus(place, null);
  }, [place, button, cardRef]);
  useEffect(() => {
    if (requestedFocus) interaction.openedByKeyboard = true;
  }, [requestedFocus, interaction]);
  /** The focus fell out of the card when its action went, and waits on the mark for the next one (#2002). */
  const parked = useRef(false);
  // A new verdict can take the focused action away: the focus would fall to the page, not the Mind.
  // A mark the User focused keeps the focus when the verdict comes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a verdict or finished run can replace the available actions.
  useEffect(() => {
    const active = document.activeElement;
    const waiting = parked.current && active === button;
    if (!interaction.openedByKeyboard || (active !== document.body && !waiting)) return;
    focusFirstAction(cardRef.current, button, FOCUS_LATER);
    parked.current = document.activeElement === button;
  }, [state, running, button, cardRef, interaction]);
  // A card already open under the mouse: the popover only takes the focus as it first shows.
  useEffect(() => {
    if (!requestedFocus) return;
    if (!cardRef.current?.checkVisibility({ checkVisibilityCSS: true })) return;
    takeFirstAction();
  }, [requestedFocus, takeFirstAction, cardRef]);
  const initialFocus = useMemo(
    () => ({ current: requestedFocus ? { focus: takeFirstAction } : null }),
    [requestedFocus, takeFirstAction],
  );

  /**
   * After an action the card goes, and the focus stays in the Note.
   * `inNote`: the action changed the note, so the focus goes back once React
   * has taken the card out, or the removal would take it from the note and
   * ⌘Z would reach the window's undo instead (#1620).
   */
  const done = (inNote = false) => {
    dismiss();
    const inTheNote = () => {
      if (!editor.isDestroyed && !groupsMerged()) editor.view.focus();
    };
    if (inNote) requestAnimationFrame(inTheNote);
    else inTheNote();
  };

  const shiftedPart = <T extends { citation: NumberedCitation }>(part: T): T => {
    const delta = currentClaim().sentence.from - claim.sentence.from;
    return delta === 0
      ? part
      : { ...part, citation: { ...part.citation, pos: part.citation.pos + delta } };
  };

  const outlineLayer = button.parentElement ?? null;

  return (
    <>
      {outlineLayer && <ClaimOutline editor={editor} id={markKey} layer={outlineLayer} />}
      {createPortal(
        <Popover
          anchor={button}
          placement="bottom-end"
          middleware={() => claimCardPlace(button)}
          follows={() => badgeCorner(button)}
          onDismiss={(how) => {
            if (interaction.sourcePickerOpen) return;
            if (how === "escape" && interaction.openedByKeyboard) returnToNote();
            dismiss();
          }}
          initialFocus={initialFocus}
          aria-label={t("claim.card.label", {
            state: heading,
            sentence: comparableSentence(claim.sentence.text),
          })}
          data-testid="claim-card"
          data-check={state}
          onPointerEnter={() => {
            if (pointerMayAsk()) hold("card", true);
          }}
          onPointerMove={() => {
            if (pointerMayAsk()) hold("card", true);
          }}
          onPointerLeave={() => hold("card", false)}
          onFocus={() => {
            setInCard(true);
            hold("card-focus", true, true);
          }}
          onBlur={(event) => {
            setInCard(false);
            hold(
              "card-focus",
              false,
              goingElsewhere(event.relatedTarget, event.currentTarget, button),
            );
          }}
          onKeyDown={(event) => {
            const accept = acceptKeyed(event.nativeEvent, cardRef.current);
            if (accept) {
              event.preventDefault();
              if (!event.repeat) accept.click();
              return;
            }
            if (!interaction.enteredFromMark) {
              keepFocusInside(event, event.currentTarget);
              return;
            }
            // Gone into from the mark: its ends and Esc lead back to the mark, not round the card (#3102).
            if (returnAtEnds(event, event.currentTarget, button)) {
              // Back on the mark by Tab: Esc there hides the card and leaves the focus on the mark.
              interaction.openedByKeyboard = false;
              return;
            }
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            interaction.openedByKeyboard = false;
            button.focus();
          }}
        >
          <ClaimCard
            hint={<CardKeyHint shown={byKeyboard && !pinned && !inCard} />}
            rootRef={cardRef}
            claim={claim}
            heading={heading}
            doc={doc}
            onSourcePickerChange={sourcePickerChanged}
            checking={state === "checking" || running}
            verified={verificationOf(doc)?.documentId ?? null}
            cited={live.cited}
            fixes={!readOnly && !fileOnly && offersFixes(editor, claim)}
            notFound={!readOnly && offersNotFound(editor, claim)}
            keep={!readOnly && offersKeepAsView(editor, claim)}
            corrections={corrections}
            editor={editor}
            decision={decision}
            added={added}
            onAdd={() => {
              if (addAsCitation(editor, currentClaim(), onPage)) {
                recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
              }
              done(true);
            }}
            onWiden={() => {
              const nowDecision = citationDecision(editor.state, currentClaim(), onPage);
              if (nowDecision.kind === "widen" && widenCitation(editor, nowDecision)) {
                recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
              }
              done(true);
            }}
            onReplace={() => {
              const nowDecision = citationDecision(editor.state, currentClaim(), onPage);
              if (nowDecision.kind === "replace" && replaceCitation(editor, nowDecision, onPage)) {
                recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
              }
              done(true);
            }}
            partCitations={{
              claim,
              onPage,
              onAdd: (parts) => {
                const outcome = addPartCitations(editor, currentClaim(), parts, onPage);
                if (outcome === "changed")
                  useNotices
                    .getState()
                    .showError(new Error(translateNow("error.check.partChanged")));
                else if (outcome === "added")
                  recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
                done(true);
              },
              onWiden: (part) => {
                if (widenCitation(editor, shiftedPart(part))) {
                  recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
                }
                done(true);
              },
              onReplace: (part) => {
                if (replaceCitation(editor, shiftedPart(part), onPage)) {
                  recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
                }
                done(true);
              },
            }}
            onCheckAgain={(allDocuments) => {
              void checkAgain(editor, mindId, doc, currentClaim(), allDocuments);
              done();
            }}
            onUseWording={(part) => {
              applyDocumentWording(editor, currentClaim(), part);
              done(true);
            }}
            onCheckPart={(span) => {
              const now = currentClaim();
              const opinion = opinionChecks(editor, doc).find(
                (each) =>
                  each.id === now.check.id &&
                  each.span.start === span.start &&
                  each.span.end === span.end,
              );
              if (opinion) checkOpinion(editor, mindId, doc, opinion, place);
            }}
            onOpen={done}
            fixable={fixable}
            onFix={() => {
              const now = currentClaim();
              if (fixable) {
                void fixSentence(editor, mindId, doc, now);
                done(true);
                return;
              }
              // No model to rewrite it: the sentence is selected for the User's own words.
              editor
                .chain()
                .focus()
                .setTextSelection({ from: now.sentence.from, to: now.sentence.to })
                .run();
              done();
            }}
            onFindSources={() => {
              useFindSources.getState().show({ query: sentenceOf(editor, currentClaim()) });
              done();
            }}
            onSearchWeb={() => {
              searchTheWeb(mindId, sentenceOf(editor, currentClaim()));
              done();
            }}
            onTurnOnWebSearch={() => {
              useAppStore.getState().openSettings("ai", "web-search");
              done();
            }}
            onRemove={() => {
              removeClaimMark(editor, currentClaim());
              done();
            }}
            onCut={() => {
              void cutUnsupported(editor, mindId, doc, currentClaim());
              done();
            }}
            onCutSentence={() => {
              cutSentence(editor, currentClaim());
              done();
            }}
            onKeep={() => {
              keepAsView(editor, currentClaim());
              done();
            }}
            onCorrect={(span) => {
              applyCorrection(editor, mindId, doc, currentClaim(), span);
              done(true);
            }}
            change={ownChange}
            onAccept={() => {
              acceptChange(editor, mindId, doc, currentClaim(), !noModel);
              done(true);
            }}
            use={!readOnly && !fileOnly && offersUseFigure(editor, claim)}
            onUse={() => {
              applyFigure(editor, mindId, doc, currentClaim());
              done(true);
            }}
            ask={readOnly || askVerdictOf(editor, claim) === null || fixingBy ? [] : askable}
            askFirst={noModel || fileOnly}
            fileOnly={fileOnly}
            asked={
              fixingBy
                ? t("claim.fixing", { agent: fixingBy })
                : asked &&
                  t(asked.read ? "agents.ask.read" : "agents.ask.waiting", { agent: asked.agent })
            }
            onAsk={(agent) => {
              const sentence = askedSentenceOf(editor, currentClaim());
              if (sentence) void askToFix(agent, mindId, editor.state, [sentence]);
              done();
            }}
          />
        </Popover>,
        document.body,
      )}
    </>
  );
}, sameOpenPopoverProps);

export interface MarginClaimButtonProps {
  claim: ShownClaim;
  markKey: string;
  editor: Editor;
  open: boolean;
  guided: boolean;
  fixingBy: string | null;
  readOnly: boolean;
  t: Translate;
  style?: CSSProperties;
  reveal: boolean;
  inline: boolean;
  shown: boolean;
  selected: boolean;
  quotedOnPage?: QuotedWordsOnPage;
}

function sameMarginButtonProps(a: MarginClaimButtonProps, b: MarginClaimButtonProps): boolean {
  return (
    (a.claim === b.claim ||
      (a.claim.kind === b.claim.kind &&
        a.claim.check === b.claim.check &&
        a.claim.reads === b.claim.reads &&
        a.claim.shown === b.claim.shown &&
        a.claim.citations === b.claim.citations &&
        a.claim.holdsWithItsText === b.claim.holdsWithItsText)) &&
    a.markKey === b.markKey &&
    a.editor === b.editor &&
    a.open === b.open &&
    a.guided === b.guided &&
    a.fixingBy === b.fixingBy &&
    a.readOnly === b.readOnly &&
    a.t === b.t &&
    a.reveal === b.reveal &&
    a.inline === b.inline &&
    a.shown === b.shown &&
    a.selected === b.selected &&
    a.quotedOnPage === b.quotedOnPage &&
    sameStyle(a.style, b.style)
  );
}

/**
 * Zero-hook pure margin mark button for `MarginChecks` (#3943): all pointer, focus, keyboard, and
 * popover state is handled once by `MarginChecks` via event delegation so mounting or shifting
 * hundreds of marks allocates zero React hooks, effects, or closures.
 */
export const MarginClaimButton = memo(function MarginClaimButton({
  claim: given,
  markKey,
  editor,
  open,
  guided,
  fixingBy,
  readOnly,
  t,
  style,
  reveal,
  inline,
  shown,
  selected,
  quotedOnPage,
}: MarginClaimButtonProps) {
  const now = claimNow(editor.state, markKey, given);
  const claim = readsTheSame(now, given) ? now : given;
  const mark = markOf(claim);
  const ownNoteOnly = mark === "supported" && supportedByOwnNotesOnly(claim.reads);
  const awaiting = foundElsewhere(claim);
  const leaning = firstReadingShown(claim);
  const { plus, headingKey } = markDisplayInfo(editor, claim, readOnly, quotedOnPage);
  const label = fixingBy
    ? t("claim.fixing", { agent: fixingBy })
    : ownNoteOnly
      ? t("claim.ownNote")
      : t("claim.mark.label", { state: t(headingKey) });

  return (
    <button
      type="button"
      data-testid="claim-mark"
      data-mark-key={markKey}
      data-check={mark}
      data-fixing={fixingBy ? true : undefined}
      data-claim={claim.check.id}
      data-open={open || undefined}
      data-guided={guided || undefined}
      data-addable={plus || undefined}
      data-waiting={awaiting || undefined}
      data-leaning={leaning?.verdict}
      data-own-note={ownNoteOnly || undefined}
      data-quiet={shown ? undefined : true}
      data-selected={selected || undefined}
      className={`margin-check claim-mark ${inline ? "claim-mark--inline" : ""} ${reveal ? "margin-check--reveal" : ""}`}
      style={style}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-keyshortcuts={claim.kind === "chart" ? undefined : "Space Enter"}
    >
      {leaning ? (
        <FirstReadingIcon verdict={leaning.verdict} className="margin-check-icon" />
      ) : (
        shown && marginClaimMarkIcon(fixingBy ? "checking" : mark, ownNoteOnly)
      )}
      {shown && plus && <span aria-hidden="true">+</span>}
    </button>
  );
}, sameMarginButtonProps);

/**
 * Featherweight standalone check mark (#96, #3943): used by `ClaimMark` outside `MarginChecks`.
 */
export const MarginClaimMark = memo(function MarginClaimMark({
  claim: given,
  markKey = given.check.id,
  editor,
  mindId,
  doc,
  place,
  pinned,
  peeking,
  requestedFocus,
  guided,
  fixingBy,
  readOnly,
  t,
  style,
  reveal,
  onRevealed,
  inline = false,
  shown,
  selected = false,
}: MarginClaimMarkProps) {
  // Where the sentence is now: a mark isn't drawn again for an edit that only moved it. A result
  // that came since waits for the margin, which decides whether it shows and plays its entrance.
  const now = claimNow(editor.state, markKey, given);
  const claim = readsTheSame(now, given) ? now : given;
  const state = claim.shown.state;
  const mark = markOf(claim);
  // Supported by the User's own notes alone: a box, so shape says it as well as colour (#335).
  const ownNoteOnly = mark === "supported" && supportedByOwnNotesOnly(claim.reads);
  const awaiting = foundElsewhere(claim);
  // What a decision model's first reading leans to, while no verdict stands behind it (#3118).
  const leaning = firstReadingShown(claim);
  // The card opens by its mark, as two sentences can hold one check.
  const id = markKey;
  const open = claim.kind !== "chart" && (pinned || peeking);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  // Only triggers a re-render if this mark mounts already open before its button ref attaches.
  const [mountedButton, setMountedButton] = useState<HTMLButtonElement | null>(null);
  const mountedButtonRef = useRef(mountedButton);
  mountedButtonRef.current = mountedButton;
  const setButton = useCallback((element: HTMLButtonElement | null) => {
    buttonRef.current = element;
    if (openRef.current && element !== mountedButtonRef.current) setMountedButton(element);
  }, []);
  const button = buttonRef.current ?? mountedButton;

  /** Shown only because of the keyboard's focus: no pointer and no pin asks for it (#3102). */
  const [byKeyboard, setByKeyboard] = useState(false);
  const interactionRef = useRef<MarkInteraction | null>(null);
  const ensureInteraction = useCallback((): MarkInteraction => {
    if (!interactionRef.current) {
      interactionRef.current = {
        askers: new Set<string>(),
        timer: undefined,
        mounted: true,
        sourcePickerOpen: false,
        enteredFromMark: false,
        openedByKeyboard: false,
        stopKeyboardTakesOver: null,
      };
    }
    return interactionRef.current;
  }, []);

  const [quotedOnPage, setQuotedOnPage] = useState<QuotedWordsOnPage | undefined>(undefined);
  const { plus, quotedAsks, headingKey } = markDisplayInfo(editor, claim, readOnly, quotedOnPage);
  const heading = t(headingKey);
  const label = fixingBy
    ? t("claim.fixing", { agent: fixingBy })
    : ownNoteOnly
      ? t("claim.ownNote")
      : t("claim.mark.label", { state: heading });

  const dropPointer = useCallback(() => {
    const inter = interactionRef.current;
    if (!inter?.mounted) return;
    const hadPointer = inter.askers.delete("pointer");
    const hadCard = inter.askers.delete("card");
    if (!hadPointer && !hadCard) return;
    inter.stopKeyboardTakesOver?.();
    inter.stopKeyboardTakesOver = null;
    window.clearTimeout(inter.timer);
    const wanted = inter.askers.size > 0;
    if (wanted) setPeekingClaim(place, id);
    else closePeekingClaim(place, id);
    setByKeyboard(
      wanted && [...inter.askers].every((each) => each === "focus" || each === "card-focus"),
    );
  }, [place, id]);

  /** `now`: the keyboard's focus shows or hides the card at once; the pointer waits (#3102). */
  const hold = useCallback(
    (source: string, on: boolean, now = false) => {
      const inter = on ? ensureInteraction() : interactionRef.current;
      if (!inter?.mounted) return;
      if (on) inter.askers.add(source);
      else if (!inter.askers.delete(source)) return;
      const hasPointer = inter.askers.has("pointer") || inter.askers.has("card");
      if (hasPointer && !inter.stopKeyboardTakesOver) {
        inter.stopKeyboardTakesOver = onKeyboardTakesOver((taker) => {
          if (taker !== buttonRef.current) dropPointer();
        });
      } else if (!hasPointer && inter.stopKeyboardTakesOver) {
        inter.stopKeyboardTakesOver();
        inter.stopKeyboardTakesOver = null;
      }
      window.clearTimeout(inter.timer);
      const wanted = inter.askers.size > 0;
      const settle = () => {
        if (!inter.mounted) return;
        if (wanted) setPeekingClaim(place, id);
        else closePeekingClaim(place, id);
        setByKeyboard(
          wanted && [...inter.askers].every((each) => each === "focus" || each === "card-focus"),
        );
      };
      if (now) settle();
      else inter.timer = window.setTimeout(settle, wanted ? SHOW_MS : HIDE_MS);
    },
    [place, id, ensureInteraction, dropPointer],
  );
  const sourcePickerChanged = useCallback(
    (pickerOpen: boolean) => {
      const inter = pickerOpen ? ensureInteraction() : interactionRef.current;
      if (!inter || inter.sourcePickerOpen === pickerOpen) return;
      inter.sourcePickerOpen = pickerOpen;
      hold("source-picker", pickerOpen);
    },
    [ensureInteraction, hold],
  );
  const dismiss = useCallback(() => {
    const inter = interactionRef.current;
    if (inter) {
      inter.askers.clear();
      inter.stopKeyboardTakesOver?.();
      inter.stopKeyboardTakesOver = null;
      window.clearTimeout(inter.timer);
      inter.openedByKeyboard = false;
      inter.enteredFromMark = false;
    }
    closeOpenClaim(place, id);
    closePeekingClaim(place, id);
    setClaimFocus(place, null);
    setByKeyboard(false);
  }, [place, id]);

  useEffect(() => {
    if (interactionRef.current) interactionRef.current.mounted = true;
    return () => {
      const inter = interactionRef.current;
      if (!inter) return;
      inter.mounted = false;
      inter.askers.clear();
      inter.stopKeyboardTakesOver?.();
      inter.stopKeyboardTakesOver = null;
      window.clearTimeout(inter.timer);
      closePeekingClaim(place, id);
    };
  }, [place, id]);

  const wasOpen = useRef(false);
  // Another card can take this one's place without dismissing it: a later mouse opening must not steal the focus.
  useEffect(() => {
    if (!open && wasOpen.current) {
      const inter = interactionRef.current;
      if (inter) {
        inter.askers.clear();
        inter.stopKeyboardTakesOver?.();
        inter.stopKeyboardTakesOver = null;
        window.clearTimeout(inter.timer);
        inter.openedByKeyboard = false;
        inter.enteredFromMark = false;
      }
      setByKeyboard(false);
    }
    wasOpen.current = open;
  }, [open]);

  const returnToNote = useCallback(() => {
    if (editor.isDestroyed || !editor.view.dom.checkVisibility()) return;
    editor.view.focus();
  }, [editor]);

  // In the example's red ≠: opening its card, by a click or with Space or Enter, records that the check was seen.
  const sawCheck = () => {
    if (state === "contradicted")
      useAppStore.getState().updateGettingStarted({ mistakeSeen: true });
  };

  return (
    <>
      <button
        ref={setButton}
        type="button"
        data-testid="claim-mark"
        data-check={mark}
        data-fixing={fixingBy ? true : undefined}
        data-claim={claim.check.id}
        data-open={open || undefined}
        data-guided={guided || undefined}
        data-addable={plus || undefined}
        data-waiting={awaiting || undefined}
        data-leaning={leaning?.verdict}
        data-own-note={ownNoteOnly || undefined}
        data-quiet={shown ? undefined : true}
        data-selected={selected || undefined}
        className={`margin-check claim-mark ${inline ? "claim-mark--inline" : ""} ${reveal ? "margin-check--reveal" : ""}`}
        style={style}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        // Keep the editor's selection and focus where they are.
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={() => {
          if (pointerMayAsk()) hold("pointer", true);
        }}
        onPointerMove={() => {
          if (pointerMayAsk()) hold("pointer", true);
        }}
        onPointerLeave={() => hold("pointer", false)}
        aria-keyshortcuts={claim.kind === "chart" ? undefined : "Space Enter"}
        onFocus={(event) => {
          if (interactionRef.current) interactionRef.current.enteredFromMark = false;
          if (isQuietFocus(event.currentTarget) || cameBack(event.nativeEvent)) return;
          if (event.currentTarget.matches(":focus-visible")) keyboardTakesOver(event.currentTarget);
          hold("focus", true, true);
        }}
        onBlur={(event) =>
          hold("focus", false, goingElsewhere(event.relatedTarget, cardRef.current))
        }
        // Space and Enter go into the card the focus shows; they don't pin it (#3102).
        onKeyDown={(event) => {
          if (claim.kind === "chart" || event.nativeEvent.isComposing) return;
          const accept = acceptKeyed(event.nativeEvent, cardRef.current);
          if (accept) {
            event.preventDefault();
            if (!event.repeat) accept.click();
            return;
          }
          if (!isSpaceKey(event) && !(event.key === "Enter" && !event.shiftKey)) return;
          event.preventDefault();
          if (event.repeat) return;
          ensureInteraction().enteredFromMark = true;
          // A focus that came back shows no card: Space or Enter shows it, and goes in.
          hold("focus", true, true);
          setClaimFocus(place, id);
          sawCheck();
        }}
        onKeyUp={(event) => {
          if (isSpaceKey(event)) event.preventDefault();
        }}
        onClick={(event) => {
          if (claim.kind === "chart") {
            void openFigureSchedule(mindId).catch(useAppStore.getState().reportError);
            return;
          }
          if (event.detail === 0) setClaimFocus(place, id);
          setOpenClaim(place, id);
          sawCheck();
        }}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && reveal) onRevealed();
        }}
      >
        {leaning ? (
          <FirstReadingIcon verdict={leaning.verdict} className="margin-check-icon" />
        ) : (
          shown && (
            <ClaimMarkIcon
              state={fixingBy ? "checking" : mark}
              ownNoteOnly={ownNoteOnly}
              className="margin-check-icon"
            />
          )
        )}
        {shown && plus && <span aria-hidden="true">+</span>}
      </button>
      {quotedAsks.length > 0 && !open && (
        <QuotedWordsWatcher asks={quotedAsks} mindId={mindId} onChange={setQuotedOnPage} />
      )}
      {open && button && (
        <OpenClaimPopover
          given={claim}
          markKey={id}
          editor={editor}
          mindId={mindId}
          doc={doc}
          place={place}
          button={button}
          readOnly={readOnly}
          pinned={pinned}
          requestedFocus={requestedFocus}
          fixingBy={fixingBy}
          byKeyboard={byKeyboard}
          t={t}
          cardRef={cardRef}
          interaction={ensureInteraction()}
          hold={hold}
          dismiss={dismiss}
          sourcePickerChanged={sourcePickerChanged}
          returnToNote={returnToNote}
        />
      )}
    </>
  );
}, sameMarginMarkProps);

/**
 * A sentence check's mark in the margin (#96), level with the sentence's
 * first line: an amber "!", an outlined red "≠", a grey ring when it wasn't
 * checked, ↻ when it needs a re-check, a dashed ring around what a decision
 * model's first reading leans to while no verdict stands (#3118); with every
 * result shown (#3358), a quiet tick, with "+" when the Passage found can
 * become its Citation. A mark that doesn't show keeps its place, unseen, as
 * its card's anchor. Hovering or focusing it shows its card, and clicking
 * keeps the card until it is dismissed; Esc closes it and puts the caret back
 * in the sentence. While the card is open, its sentence is outlined.
 */
export const ClaimMark = memo(function ClaimMark(props: ClaimMarkProps) {
  const { claim, markKey = claim.check.id, mindId } = props;
  const t = useT();
  const place = useCardPlace(mindId);
  const pinned = useChecks((store) => store.openClaim[place] === markKey);
  const peeking = useChecks((store) => store.peekingClaim[place] === markKey);
  const requestedFocus = useChecks((store) => store.focusClaim[place] === markKey);
  const readOnly = useContext(InReplyContext);
  const fixingInNote = useFixingSentence(mindId, claim.check.id);
  const guided = useAppStore((app) => {
    const progress = app.settings?.device.gettingStarted;
    return (
      claim.shown.state === "contradicted" && !progress?.mistakeSeen && citationStepOpen(progress)
    );
  });
  return (
    <MarginClaimMark
      {...props}
      markKey={markKey}
      place={place}
      pinned={pinned}
      peeking={peeking}
      requestedFocus={requestedFocus}
      guided={guided}
      fixingBy={readOnly ? null : fixingInNote}
      readOnly={readOnly}
      t={t}
    />
  );
}, sameMarkProps);

interface ClaimMarkProps {
  claim: ShownClaim;
  /** What tells this mark apart from the others (`markKeyOf`): its check's id unless two share it. */
  markKey?: string;
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  style?: CSSProperties;
  reveal: boolean;
  onRevealed(): void;
  /** A folded Mind draws it in the text, at its sentence's end (`MarginChecks`). */
  inline?: boolean;
  /** Whether it shows on the page (`markShown`). */
  shown: boolean;
  /** Whether the selection covers its whole sentence. */
  selected?: boolean;
}

interface MarginClaimMarkProps extends ClaimMarkProps {
  place: string;
  pinned: boolean;
  peeking: boolean;
  requestedFocus: boolean;
  guided: boolean;
  fixingBy: string | null;
  readOnly: boolean;
  t: Translate;
}

const sameStyle = (a: CSSProperties | undefined, b: CSSProperties | undefined) => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a) as (keyof CSSProperties)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

/**
 * Whether a mark would draw the same: its check reads the same wherever its sentence is, and it
 * stands in the same place. `onRevealed` is left out: the margin gives a new one each time it
 * draws, which names the same mark.
 */
function sameMarkProps(a: ClaimMarkProps, b: ClaimMarkProps): boolean {
  return (
    readsTheSame(a.claim, b.claim) &&
    a.markKey === b.markKey &&
    a.editor === b.editor &&
    a.mindId === b.mindId &&
    a.doc === b.doc &&
    a.reveal === b.reveal &&
    a.inline === b.inline &&
    a.shown === b.shown &&
    a.selected === b.selected &&
    sameStyle(a.style, b.style)
  );
}

function sameMarginMarkProps(a: MarginClaimMarkProps, b: MarginClaimMarkProps): boolean {
  return (
    sameMarkProps(a, b) &&
    a.place === b.place &&
    a.pinned === b.pinned &&
    a.peeking === b.peeking &&
    a.requestedFocus === b.requestedFocus &&
    a.guided === b.guided &&
    a.fixingBy === b.fixingBy &&
    a.readOnly === b.readOnly &&
    a.t === b.t
  );
}

/**
 * A figure the check worked out (#707): how ("£1,234m ÷ £942m = 1.31x"),
 * what the sentence says when they differ, and each input's Citation, which
 * opens its Document at the quote. "Calculated", never "verified" (ADR-0021).
 */
function Working({ calculation, onOpen }: { calculation: ClaimCalculation; onOpen(): void }) {
  const t = useT();
  const documents = useAppStore((store) => store.documents);
  const { figure } = calculation;
  const byName = new Map(figure.inputs.map((input) => [input.name.toLowerCase(), input]));
  const { workbook } = figure;
  const changes = (workbook?.changes ?? []).flatMap((change) => {
    const input = byName.get(change.input.toLowerCase());
    return input ? [{ change, input }] : [];
  });
  const working = workbook
    ? `${workbook.cell.sheet}!${workbook.cell.ref} = ${workbook.cell.formula}`
    : formulaText(figure.formula, (name) => byName.get(name.toLowerCase())?.number.chars ?? null);
  return (
    <div data-testid="claim-working" className="claim-card-working">
      <p className="citation-card-note">{t("claim.calculated.title")}</p>
      <p data-testid="claim-figure" className="claim-card-figure">
        {working} = {figure.shown}
      </p>
      {changes.map(({ change, input }) =>
        input.cell ? (
          <p key={change.input} className="claim-card-says">
            {t("figures.workbook.change", {
              input: input.label,
              cell: `${input.cell.sheet ?? ""}!${input.cell.ref}`,
              from: input.number.chars,
              to: change.shown,
            })}
          </p>
        ) : null,
      )}
      {!calculation.agrees && (
        <p data-testid="claim-stated" className="claim-card-says">
          {t(
            calculation.relation
              ? `claim.calculated.stated.${calculation.relation}`
              : "claim.calculated.stated",
            { stated: calculation.stated },
          )}
        </p>
      )}
      <ul aria-label={t("claim.calculated.inputs")} className="claim-card-inputs">
        {figure.inputs.map((input) => (
          <li key={input.name}>
            <WorkingInput input={input} documents={documents} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkingInput({
  input,
  documents,
  onOpen,
}: {
  input: ClaimCalculation["figure"]["inputs"][number];
  documents: ReturnType<typeof useAppStore.getState>["documents"];
  onOpen(): void;
}) {
  const origin = useCitedOrigin();
  const t = useT();
  const quote = useReadableQuote(input.citation);
  const location = citationLocation(input.citation);
  const where = location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(input.citation, documents),
        quote: input.citation.quote,
      })
    : null;
  const source = [
    shownDocumentName(input.citation, documents),
    where,
    input.number.value < 0 ? t("claim.calculated.negative") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      data-testid="claim-input"
      className="claim-card-input"
      title={quote}
      onClick={() => {
        void openCited(input.citation, { origin, check: "found", withQuote: true, label: where });
        onOpen();
      }}
    >
      <span className="claim-card-input-figure">
        {input.label ? `${input.label}: ` : ""}
        {input.number.chars}
      </span>
      <span className="claim-card-input-source">{source}</span>
    </button>
  );
}

/** The rows that fold open with Show, faded in, and out again with Hide (DESIGN.md › Motion). */
function FoldedRows({ children }: { children: ReactNode }) {
  const list = useRef<HTMLOListElement>(null);
  useFade(list);
  return (
    <ol ref={list} className="claim-parts" data-testid="claim-parts-shown">
      {children}
    </ol>
  );
}

/**
 * A sentence check's card (#2869): one verdict; the sentence once, with the parts that need a look
 * marked in it; for each such part, why in one sentence and one quote with its Location; the card's
 * main action and Keep as my view; and, folded behind Show at its foot, the parts that are fine
 * and those left out as opinions. A quote's Location line carries its Citation: its number where
 * the sentence cites it, or Add as Citation, Widen or Replace the Citation; a count of more
 * Passages opens them. One "Checked by me" signs every Citation of the sentence. Every other action
 * the verdict has is under the card's one ⋯, in the order the card has always had them, with
 * where the check looked, the model and the time under About this check.
 *
 * The verdicts are as they were: for a Passage found, Add as Citation, or "Already cited", or
 * Widen or Replace the Citation (#1620); for a contradiction, what the Document says, Change to it,
 * and Keep as my view; for a figure worked out, its working and inputs, and Use {figure} (#1247);
 * for nothing found, where it looked, with Search all Documents, Cut it (never in a Verify Mind)
 * and Keep as my view, or, for a court decision no Document holds, Remove the mark only; for a
 * sentence with a Citation, what the Citation doesn't cover, with Cut the unsupported part (#1111);
 * otherwise why, with Check again. Documents IncarnaMind wrote that matched are named, with Count it.
 * The writer's own view is no fault: what the Documents hold on it and every quote of it, with
 * Check again only; a verdict worked out from what Passages state shows its one line of working and
 * every quote it used (#3322).
 */
export function ClaimCard({
  hint,
  rootRef,
  claim,
  heading,
  doc,
  onSourcePickerChange,
  checking,
  verified,
  cited,
  fixes,
  notFound,
  keep,
  corrections,
  editor,
  decision,
  added,
  onAdd,
  onWiden,
  onReplace,
  partCitations,
  onCheckAgain,
  onCheckPart,
  onUseWording,
  onOpen,
  fixable,
  onFix,
  onFindSources,
  onSearchWeb,
  onTurnOnWebSearch,
  onRemove,
  onCut,
  onCutSentence,
  onKeep,
  onCorrect,
  change = null,
  onAccept,
  use,
  onUse,
  ask = NO_AGENTS,
  askFirst = false,
  fileOnly = false,
  asked = null,
  onAsk,
}: {
  /** The key that goes into the card, the last thing in it (#3102). */
  hint: ReactNode;
  rootRef: RefObject<HTMLDivElement | null>;
  claim: ShownClaim;
  heading: string;
  doc: Y.Doc;
  onSourcePickerChange(open: boolean): void;
  checking: boolean;
  /** The Document a Verify Mind checks: left out of every check, as itself, never as a copy. */
  verified: string | null;
  cited: readonly NumberedCitation[];
  fixes: boolean;
  notFound: boolean;
  keep: boolean;
  /** Each contradicted part's correction from the Documents, as `correctionsFor` finds them. */
  corrections: readonly PartCorrection[];
  editor: Editor;
  decision: CitationDecision;
  added: number;
  onAdd(): void;
  onWiden(): void;
  onReplace(): void;
  partCitations: PartCitations;
  onCheckAgain(allDocuments?: boolean): void;
  onCheckPart(span: ClaimPartSpan): void;
  onUseWording(part: ClaimCheckPart): void;
  onOpen(): void;
  /** Whether Fix the sentence can have the model rewrite it to what its check's quote says (#3383). */
  fixable: boolean;
  onFix(): void;
  onFindSources(): void;
  onSearchWeb(): void;
  onTurnOnWebSearch(): void;
  onRemove(): void;
  onCut(): void;
  onCutSentence(): void;
  onKeep(): void;
  onCorrect(span: ClaimPartSpan | null): void;
  /** The change the User's own AI gave with the check, where it can be made now (#3715). */
  change?: ClaimChange | null;
  /** Makes it. */
  onAccept(): void;
  use: boolean;
  onUse(): void;
  /** The agents the User can ask to fix the sentence (#3373), the one connected or used last first. */
  ask?: readonly AgentPairing[];
  /** No model is set up: asking the first is the card's first action, the others under its ⋯. */
  askFirst?: boolean;
  /** It checks a file an agent handed over, whose words no fix here changes (#3493). */
  fileOnly?: boolean;
  /** Whom the User asked to fix it and whether that agent read the request, in a line (#3419). */
  asked?: string | null;
  onAsk?(agent: AgentPairing): void;
}) {
  const origin = useCitedOrigin();
  const t = useT();
  const mindId = useContext(MindIdContext);
  const language = useLanguage();
  const webSearchOn = useAppStore((store) => store.settings?.user.webSearch === true);
  // Search the web with web search off says why, and where to turn it on, before anything else happens.
  const [webOffShown, setWebOffShown] = useState(false);
  // Opened on an opinion the User asked to see (the opinions line's Show), its row shows.
  const [foldedShown, setFoldedShown] = useState(() => {
    const { from, to } = editor.state.selection;
    return (
      from < to &&
      opinionChecks(editor, doc).some(
        (each) => each.id === claim.check.id && each.range.from === from && each.range.to === to,
      )
    );
  });
  const [quotesOpen, setQuotesOpen] = useState(NONE_OPEN);
  const records = useContext(SignOffsContext);
  const personId = usePersonId();
  const versions = useDocumentVersions();
  const noteRunning = useChecks((store) => store.running[mindId ?? ""] !== undefined);
  const { shown, reads: check } = claim;
  const state = shown.state;
  const mark = markOf(claim);
  const ownNoteOnly = mark === "supported" && supportedByOwnNotesOnly(check);
  // A checked file's table row is checked whole, on its first cell (#3412): the card says the whole
  // row, its figures with it, not the first cell alone (#3493).
  const row = verified !== null ? rowAt(editor, claim.sentence.from) : null;
  const sentence = comparableSentence(row || claim.sentence.text);
  const decided = state === "supported" || state === "contradicted";
  const calculation = decided ? check.calculation : null;
  // A figure that agrees can sit beside a Passage that contradicts the rest of the sentence.
  const fromPassage = !calculation || (state === "contradicted" && calculation.agrees);
  // An unsupported sentence keeps the nearest line when it says something different (#770).
  const differs = state === "unsupported" && check.evidence !== null;
  // The writer's own view gives what the Documents hold on it as its part's row (#3322).
  const ownView = state === "own-view";
  const partRows = ownView && check.parts?.length ? check.parts : claimPartRows(check);
  const solePart = partRows ? undefined : check.parts?.[0];
  const soleWorking = solePart ? workedOutOf(solePart) : null;
  // A sentence whose parts are listed offers each part's correction on its own row.
  const sole = partRows ? undefined : corrections[0];
  // A one-part sentence takes this card, not the parts rows, and its clause is on its one part.
  const currencyClause =
    !partRows && state === "supported" ? (check.parts?.[0]?.currencyClause ?? null) : null;
  const unsupportedParts = partRows?.filter((part) => part.verdict === "unsupported") ?? [];
  // A parts card blames a court decision only when it is why every unsupported part is.
  const decisionMissing =
    state === "unsupported" &&
    (partRows
      ? unsupportedParts.length > 0 && unsupportedParts.every((part) => part.citedCaseUnchecked)
      : check.citedCaseUnchecked);
  const ownWorkings =
    state === "unsupported" && check.excluded.some((left) => left.reason === "own-workings");
  const covers =
    state === "unsupported" && !differs && !fixes && !decisionMissing && !ownWorkings
      ? coveredPart(check.unsupported)
      : null;
  // A contradiction the check couldn't confirm: that line, what the check found, its quote (#2184).
  const unconfirmed =
    state === "unsupported" &&
    !differs &&
    !fixes &&
    !decisionMissing &&
    !ownWorkings &&
    !covers &&
    check.unsupported?.unconfirmed
      ? check.unsupported
      : null;
  const awaiting = foundElsewhere(claim);
  const evidence =
    (decided && fromPassage) || differs
      ? check.evidence
      : awaiting
        ? claim.check.evidence
        : (covers?.quoted ?? unconfirmed?.quoted ?? null);
  // A figure's Contradicted is a comparison with the number it is bound to, not a reading of
  // what a passage says: the card shows that number and where it is, to check at a glance.
  const mismatched =
    state === "contradicted"
      ? (check.figures ?? []).filter(
          (figure) => figure.state === "contradicted" && figure.sourceInput !== null,
        )
      : [];
  const location = evidence ? citationLocation(evidence) : null;
  // A file's properties decided it (#2458): its row names the property and opens the info panel.
  const property = location?.kind === "properties" ? location : null;
  // The Library's facts decided it (#2525): its row names the fact and where it is from.
  const library = location?.kind === "library" ? location : null;
  const already = decision.kind === "already" ? decision.citation : null;
  // A Mark that rests on its Passage shows no quote: the card names the place, which opens (#3118).
  const resting = restsOnPassage(awaiting ? claim.check : check);
  // The quote is always the verdict's own, the one it opens: a Citation the sentence already holds
  // at that place is its number beside it, never its words in place of the verdict's (#3587).
  const citedQuote = resting || property || library ? null : evidence;
  const quote = useReadableQuote(citedQuote);
  const documents = useAppStore((store) => store.documents);
  const where =
    location && evidence
      ? formatLocation(location, t, {
          speakers: citedSpeakers(evidence, documents),
          quote: evidence.quote,
        })
      : null;
  const decisionUnchecked = partRows
    ? partRows.some(
        (part) =>
          (part.verdict === "supported" || part.verdict === "contradicted") &&
          part.citedCaseUnchecked,
      )
    : decided && check.citedCaseUnchecked;
  const decisionHeld =
    check.citedCaseFound &&
    (state === "supported" || state === "contradicted" || state === "unsupported") &&
    evidence !== null &&
    where !== null;
  const looked = useScopeName(checkedScope(check.scope));
  const lookedIn = looked?.name ?? t("composer.scope.all");
  // A carried check that read only its sentence's Citations names their Documents, never the
  // scope its Answer's Question searched (#2809).
  const citedNames = check.citedOnly
    ? [
        ...new Set(
          cited.flatMap(({ attributes }) => shownDocumentName(attributes, documents) || []),
        ),
      ]
    : [];
  const wholeRead = readDocumentsText(check.readDocuments ?? [], documents, t, language);
  const evidenceDocument = evidence
    ? documents.find((each) => each.id === evidence.documentId)
    : undefined;
  const savedPage = evidenceDocument?.web;
  const savedFrom = savedPage && {
    address: savedPage.address,
    savedAt:
      savedPage.versions.find((each) => each.contentHash === evidence?.contentHash)?.fetchedAt ??
      savedPage.fetchedAt,
  };
  const nothingFound = saysNotFound(shown, check, cited.length);
  const pickRead = check.action === "check-against-document" ? check.read : null;
  const findSourcesOffered = offersFindSources(editor, claim);
  const objectMenu = useObjectMenu({ kind: "check", id: check.id });
  const checkedIn = decided || awaiting || ownView || state === "unsupported";
  const cuttable = fixes && uncoveredOf(claim) !== null;
  const pastCap = shown.state === "not-checked" && shown.reason === "too-many";
  // Review… is the Check, which asks the User to allow what checks send now (#2525); allowed
  // since, the sentence is only not checked.
  const consentWaiting = useChecksWaitForConsent();
  const widened = shown.state === "not-checked" && shown.reason === "consent-widened";
  const waitingConsent = widened && consentWaiting;
  // A description of the Library its facts can't settle: no check can change it, so none is offered.
  const described = shown.state === "not-checked" && shown.reason === "library-unsettled";
  // Checked again, the assistant's own conclusion is left out again: its row's Check anyway judges it (#3019).
  const ownConclusion = shown.state === "not-checked" && shown.reason === "assistant-conclusion";
  // Checked again in the same Search scope, a cited Document outside it is left out again (#3083).
  const leftOut = shown.state === "not-checked" && shown.reason === "outside-scope";
  const searchesAll =
    leftOut ||
    (state === "unsupported" && searchedLess(claim) && !decisionMissing && !misnamesFigure(claim));
  const canEdit = !useContext(InReplyContext);
  const lineAction = !canEdit
    ? null
    : pastCap
      ? { label: t("claim.checkNow"), testId: "claim-check-now" }
      : waitingConsent
        ? { label: t("claim.reviewConsent"), testId: "claim-review-consent" }
        : null;
  // A whole read stopped at its budget before it judged every part, the sentence's verdict resting
  // on those it did.
  const sentenceStopped = shown.state === "not-checked" && shown.reason === "read-budget";
  const stoppedPart = check.parts?.find(stoppedAtBudget);
  const stopDetail = sentenceStopped ? check.detail : (stoppedPart?.detail ?? null);
  const stopLine =
    sentenceStopped || stoppedPart ? reasonText(t, language, "read-budget", stopDetail) : null;
  // Figures the check couldn't read open where they are, for the User to read them there.
  const unread =
    shown.state === "not-checked" && shown.reason === "figures-not-read"
      ? unreadFiguresOf(check.detail)
      : null;
  const unreadLocation = unread ? citationLocation(unread) : null;
  // Supported, not yet cited says so in its own line, by the source, as Widen's and Replace's notes do.
  const notCheckedWhy =
    shown.state !== "not-checked" || (widened && !consentWaiting) || awaiting
      ? null
      : sentenceReasonText(t, language, shown, check, { cap: SENTENCES_CHECKED_AT_MOST });
  // A first reading is named as one, with the model that made it: checked still, or left unconfirmed (#3118).
  const leaning = firstReadingShown(claim);
  const nameOf = useModelNames();
  const decisionModel = leaning ? nameOf(leaning.modelId, leaning.providerId).name : null;
  const reason =
    shown.state === "checking"
      ? decisionModel && check.modelId
        ? t("claim.firstReading.checking", {
            decision: decisionModel,
            model: nameOf(check.modelId, check.providerId).name,
          })
        : null
      : shown.state === "not-checked"
        ? decisionModel && notCheckedWhy
          ? t("claim.firstReading.unconfirmed", { decision: decisionModel, reason: notCheckedWhy })
          : notCheckedWhy
        : shown.state === "needs-recheck"
          ? t(`claim.recheck.${shown.why}`)
          : null;
  // Opened while its own sentence is still being checked, the card keeps the height it opened
  // with, so verdicts landing in its rows do not make it jump; content that needs more room
  // scrolls, and the next open fits the result (#2313). A card opened on a settled result sizes
  // to it as its parts load, even while the Note's other sentences are still checked.
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const holdHeight = state === "checking" && Boolean(mindId);
  // Measured once the Popover holding the card has shown it: a layout effect here runs before the
  // Popover's own, while the card is still a closed popover, and held a height of 0.
  useEffect(() => {
    if (!holdHeight || heldHeight !== null) return;
    const height = rootRef.current?.offsetHeight ?? 0;
    if (height > 0) setHeldHeight(height);
  }, [holdHeight, heldHeight, rootRef]);

  // The quotes are ruled off from the top and the foot only while they scroll (#3715).
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const area = scrollRef.current;
    if (!area || typeof ResizeObserver !== "function") return;
    const measure = () => setScrolls(area.scrollHeight > area.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    const observed = new Set<Element>();
    const syncChildren = () => {
      const current = new Set(area.children);
      for (const prev of observed) {
        if (!current.has(prev)) {
          observer.unobserve(prev);
          observed.delete(prev);
        }
      }
      for (const child of current) {
        if (!observed.has(child)) {
          observer.observe(child);
          observed.add(child);
        }
      }
    };
    syncChildren();
    const children = new MutationObserver(() => {
      syncChildren();
      measure();
    });
    children.observe(area, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, []);

  // A figure written as bare digits names the unit its Document states, which it was read in (#2864).
  const statedUnits =
    state === "supported"
      ? (check.figures ?? []).flatMap(({ id, state: figureState, statedUnit, reading }) =>
          figureState === "supported" && statedUnit
            ? [
                <p key={id} data-testid="claim-stated-unit" className="citation-card-note">
                  {t("figures.card.statedUnit", { figure: reading.chars, unit: statedUnit })}
                </p>,
              ]
            : [],
        )
      : [];
  const working = check.parts?.find((part) => part.working)?.working;
  const worked = working && <CheckWorkingView working={working} />;
  const figureSources = mismatched.map((figure) => {
    const cited = figure.sourceInput?.citation;
    const at = cited ? citationLocation(cited) : null;
    const source = [
      cited ? shownDocumentName(cited, documents) : null,
      at && cited ? formatLocation(at, t, { speakers: citedSpeakers(cited, documents) }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <p key={figure.id} data-testid="claim-figure-source" className="claim-card-says">
        {t("figures.card.source", {
          figure: figure.reading.chars,
          value: quotedSourceText(figure) ?? "",
          source,
        })}
      </p>
    );
  });

  // The parts, each a row: open where it needs the User, folded where it is fine (#2869).
  const stale = state === "needs-recheck";
  const rows = partRows
    ? cardParts({
        state: editor.state,
        text: check.text,
        sentence,
        parts: partRows,
        stale,
        checking,
        citations: partCitations,
        waiting: waitingParts(claim),
        // Where the verdict is about the assistant's own conclusion, that part is the open one.
        opens: (part) => ownConclusion && part.byAssistant === true,
      })
    : [];
  const openRows = rows.filter((row) => row.fold === null);
  const fine = partRows !== undefined && openRows.length === 0;
  const fineRows = fine ? rows.filter((row) => row.fold === "supported") : [];
  const foldRows = rows.filter((row) => row.fold !== null && !fineRows.includes(row));
  const fineOpen = quotesOpen.has(FINE);
  const toggleQuotes = (key: string) =>
    setQuotesOpen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const marks = sentenceMarks(
    sentence,
    [...openRows, ...(foldedShown ? foldRows : []), ...(fineOpen ? fineRows : [])].map((row) => ({
      key: row.key,
      place: row.place,
      tone: partTone(row, stale),
    })),
  );
  const fixOf = (row: CardPart) =>
    partFix(t, row, {
      stale,
      checking,
      correction: correctionOf(corrections, row),
      onCorrect,
      onUseWording,
      onCheck: onCheckPart,
    });
  const partFixes = openRows.flatMap((row) => {
    const fix = fixOf(row);
    return fix ? [{ row, fix }] : [];
  });
  // A sentence of several parts keeps its rows; a verdict on the whole sentence, as the User's own
  // AI gives one on several quotes or a working, groups its quotes instead (#3715).
  const [onlyRow] = rows;
  const soleRow =
    onlyRow &&
    rows.length === 1 &&
    partRows?.length === 1 &&
    onlyRow.fold !== "opinion" &&
    onlyRow.part.span.start === 0 &&
    onlyRow.part.span.end >= check.text.length &&
    (onlyRow.part.restsOnEveryQuote === true || workedOutOf(onlyRow.part) !== null)
      ? onlyRow
      : null;
  const partsShown = partRows !== undefined && soleRow === null;
  // The Note outlines the sentence while its card is open: the card repeats it only to mark its
  // parts (#3715).
  const sentenceShown =
    partsShown && !(rows.length === 1 && onlyRow && coversSentence(check.text, onlyRow.part.span));
  const folded = useQuotesFolded();
  const changeShown = change && !checking ? changeView(claim.sentence.text, change) : null;
  const accept = changeShown ? onAccept : null;

  // One "Checked by me" for every Citation of the sentence the card shows (#2869).
  const signable = [
    ...new Set(
      [
        ...rows.flatMap(({ part }) => part.evidence),
        ...(partRows ?? []).flatMap((part) =>
          part.coverage && hasKnownDomain(part.coverage) ? part.coverage.domainEvidence : [],
        ),
      ].flatMap((citation) => (typeof citation.id === "string" ? [citation.id] : [])),
    ),
  ].filter(
    (id) =>
      editor.isEditable &&
      noteDocOf(editor) !== null &&
      partCitationOwner(editor.state, id) !== null,
  );
  const signs = signable.map((id) => {
    const owner = partCitationOwner(editor.state, id);
    return owner
      ? citationSignOff(records, editor.state, id, owner.citation, versions, personId)
      : null;
  });
  const signedAll = signable.length > 0 && signs.every(checkedByMe);
  const signAll = () => {
    const signer = currentSigner();
    if (!signer) return;
    setCitationSignOffs(editor, signable, signedAll, signer);
    if (signedAll) return;
    // So the person sees every quote they signed.
    setFoldedShown(true);
    setQuotesFolded(false);
    setQuotesOpen(new Set([FINE, ...GROUPS, ...rows.map((row) => row.key)]));
  };

  // Every action the verdict has, in the order the card has always listed them (#2869).
  const openEvidence =
    !partRows && evidence?.documentId && !property && !library
      ? () => {
          if (!evidence.documentId) return;
          void openCited(
            { ...evidence, documentId: evidence.documentId },
            { origin, check: "found", withQuote: true, label: where },
          );
          onOpen();
        }
      : null;
  const addable = canEdit
    ? rows.flatMap((row) =>
        row.decisions.some(({ decision }) => decision.kind === "add") ? [row.part] : [],
      )
    : [];
  const offersDocuments = canEdit && notFound && verified === null && mindId !== null;
  const menuButton = () =>
    rootRef.current?.querySelector<HTMLElement>('[data-testid="check-menu"]') ?? null;
  const asks = ask.map(
    (agent, index): CardAction => ({
      key: `ask-${agent.id}`,
      testId: "claim-ask-agent",
      icon: SparkLineIcon,
      label: t("claim.askToFix", { agent: agent.name }),
      primary: askFirst && index === 0 && !accept,
      menuOnly: !askFirst || index > 0 || accept !== null,
      onClick: () => onAsk?.(agent),
    }),
  );
  // Where the User's own AI is asked first, Search all Documents is on the line that says no
  // Passage was found, not a button (#3715).
  const searchOnLine =
    canEdit && nothingFound && !partsShown && searchesAll && askFirst && ask.length > 0;
  // Its Answer's judgement read only its Citations: a check in the Note searches for the rest
  // first, before its words are changed to what a Citation says (#2809).
  const searchFirst = canEdit && state === "unsupported" && check.citedOnly === true && fixes;
  const actions = (
    [
      canEdit &&
        accept && {
          key: "accept-change",
          testId: "claim-accept-change",
          icon: CheckLineIcon,
          label: t("claim.acceptChange"),
          primary: true,
          keys: "Meta+Enter Control+Enter",
          onClick: accept,
        },
      ...(canEdit && askFirst ? asks : []),
      canEdit &&
        addable.length >= 2 && {
          key: "add-all",
          testId: "claim-parts-add-all",
          icon: QuoteIcon,
          label: t("claim.addAllAsCitations"),
          menuOnly: true,
          onClick: () => partCitations.onAdd(addable),
        },
      canEdit &&
        cuttable && {
          key: "cut",
          testId: "claim-cut",
          icon: CutIcon,
          danger: true,
          label: t("claim.cutUnsupported"),
          primary: true,
          onClick: onCut,
        },
      canEdit &&
        sole && {
          key: "correct",
          testId: "claim-correct",
          icon: PencilLineIcon,
          label: correctionLabel(sole.correction, t),
          primary: true,
          onClick: () => onCorrect(sole.span),
        },
      canEdit &&
        use &&
        calculation && {
          key: "use",
          testId: "claim-use-figure",
          icon: CalculatorLineIcon,
          label: t("claim.useFigure", { figure: calculation.figure.shown }),
          primary: true,
          onClick: onUse,
        },
      openEvidence && {
        key: "open",
        testId: "claim-open",
        icon: OpenBesideLineIcon,
        label: t(`citation.open.${openKind(location)}`),
        menuOnly: true,
        onClick: openEvidence,
      },
      unread && {
        key: "open-unread",
        testId: "claim-open-unread",
        icon: OpenBesideLineIcon,
        label: t(`citation.open.${openKind(unreadLocation)}`),
        primary: true,
        onClick: () => {
          void openCited(
            { ...unread, quote: "" },
            {
              origin,
              check: "not-checked",
              withQuote: false,
              label: unreadLocation ? formatLocation(unreadLocation, t) : null,
            },
          );
          onOpen();
        },
      },
      canEdit &&
        (fixable || differs) &&
        !fileOnly && {
          key: "fix",
          testId: "claim-fix",
          icon: ImproveIcon,
          label: t("claim.fixSentence"),
          primary: fixable && !searchFirst,
          disabled: fixable && noteRunning,
          onClick: onFix,
        },
      canEdit &&
        searchesAll &&
        !searchOnLine && {
          key: "search-all",
          testId: "claim-search-all",
          icon: SearchLineIcon,
          label: t("claim.searchAll"),
          primary: !(cuttable || check.citedOnly),
          onClick: () => onCheckAgain(true),
        },
      canEdit &&
        offersDocuments &&
        mindId && {
          key: "choose-citation",
          testId: "claim-choose-citation",
          icon: QuoteIcon,
          label: t("claim.chooseCitation"),
          disabled: noteRunning,
          onClick: () => requestCitationPicker(check.id),
          render: () => <ChooseCitationAction mindId={mindId} claim={claim} onChosen={onOpen} />,
        },
      canEdit &&
        notFound &&
        verified === null && {
          key: "cut-sentence",
          testId: "claim-cut-sentence",
          icon: CutIcon,
          danger: true,
          label: t("claim.cutSentence"),
          onClick: onCutSentence,
        },
      canEdit &&
        (fixes || notFound || keep) && {
          key: "keep",
          testId: "claim-keep",
          icon: MineLineIcon,
          label: t("claim.keepAsWritten"),
          keep: true,
          onClick: onKeep,
        },
      canEdit &&
        findSourcesOffered && {
          key: "search-web",
          testId: "claim-search-web",
          icon: FindSourcesLineIcon,
          label: t("claim.searchWeb"),
          onClick: () => (webSearchOn || ownAiOnlyNow() ? onSearchWeb() : setWebOffShown(true)),
        },
      canEdit &&
        state === "unsupported" &&
        !fixes && {
          key: "remove",
          testId: "claim-remove",
          icon: EraseIcon,
          danger: true,
          label: t("claim.removeMark"),
          onClick: onRemove,
        },
      // Checked again, a ✓ waiting on its found Passage gets the same answer: adding it is the way (#3019).
      canEdit &&
        (state === "needs-recheck" ||
          searchFirst ||
          (state === "not-checked" &&
            added === 0 &&
            !lineAction &&
            !described &&
            !awaiting &&
            !ownConclusion &&
            !leftOut)) && {
          key: "check-again",
          testId: "claim-check-again",
          icon: RetryLineIcon,
          label: t("claim.checkAgain"),
          primary: true,
          onClick: () => onCheckAgain(),
        },
      canEdit &&
        ownView && {
          key: "check-again",
          testId: "claim-check-again",
          icon: RetryLineIcon,
          label: t("claim.checkAgain"),
          onClick: () => onCheckAgain(),
        },
      ...(canEdit && !askFirst ? asks : []),
    ] as (CardAction | false | null | undefined | "" | 0)[]
  ).filter((action): action is CardAction => Boolean(action));
  // A fix that belongs to one part sits with that part when the card has another fix (#2869); a
  // part that is the whole sentence has no row of its own, so its fix leads the card's (#3715).
  const cardFix = actions.some((action) => action.primary && !action.menuOnly);
  const effectivePartFixes = canEdit ? partFixes : [];
  const fixesApart =
    !soleRow && (effectivePartFixes.length >= 2 || (effectivePartFixes.length === 1 && cardFix));
  const { buttons, menu } = splitActions(
    fixesApart ? actions : [...effectivePartFixes.map(({ fix }) => fix), ...actions],
  );
  const buttonKeys = new Set(buttons.map((action) => action.key));
  const menuActions: CardAction[] = [
    ...(canEdit && signable.length > 0
      ? [
          {
            key: "sign",
            testId: "sign-off-toggle",
            icon: CheckedByMeIcon,
            label: t("signOff.action"),
            checked: signedAll,
            onClick: signAll,
          },
        ]
      : []),
    ...menu.filter((action) => action.testId === "claim-ask-agent"),
    ...menu.filter((action) => action.testId !== "claim-ask-agent" && !action.danger),
    ...menu.filter((action) => action.danger),
  ];

  // How the check was made: where it looked, what it read whole, the model and the time, and
  // what a check of this kind can miss; the check record keeps them all (#2869).
  const byModel =
    (awaiting ||
      state === "supported" ||
      state === "unsupported" ||
      state === "contradicted" ||
      ownView ||
      state === "needs-recheck") &&
    checkedWith(awaiting ? claim.check : check) !== null;
  const about = [
    checkedIn && !nothingFound && check.citedOnly && citedNames[0] !== undefined && (
      <p key="in" data-testid="claim-checked-in" className="citation-card-note">
        {citedNames.length > 1
          ? t("claim.checkedIn.citations.more", {
              document: citedNames[0],
              count: citedNames.length - 1,
              total: citedNames.length,
            })
          : t("claim.checkedIn.citations", { document: citedNames[0] })}
      </p>
    ),
    checkedIn && !nothingFound && !check.citedOnly && (
      <p key="in" data-testid="claim-checked-in" className="citation-card-note">
        {looked && looked.more > 0
          ? t("claim.checkedIn.more", {
              scope: lookedIn,
              count: looked.more,
              total: looked.more + 1,
            })
          : t("claim.checkedIn", { scope: lookedIn })}
      </p>
    ),
    wholeRead && (
      <p key="read" data-testid="claim-read-documents" className="citation-card-note">
        {t("claim.readDocuments", { documents: wholeRead })}
      </p>
    ),
    // Supported, not yet cited is the model's Supported: its line names the models as one does.
    byModel && (
      <CheckedByLine
        key="by"
        check={awaiting ? claim.check : check}
        shown={awaiting ? "supported" : state}
      />
    ),
    (state === "supported" || awaiting) && (
      <p key="limit" data-testid="claim-limit" className="citation-card-note">
        {t("claim.limit")}
      </p>
    ),
  ].filter(Boolean);

  // The card's Find sources and its ⋯'s Find sources… were one action: it is once, the ⋯'s.
  const cardMenu = (
    <CardMenu
      id={check.id}
      actions={menuActions}
      about={about}
      findSources={canEdit && findSourcesOffered ? onFindSources : undefined}
    />
  );

  const badge = (
    <p
      data-testid="claim-badge"
      data-check={mark}
      data-leaning={leaning?.verdict}
      className="citation-badge"
    >
      <span className="claim-badge-mark" data-check={mark} data-leaning={leaning?.verdict}>
        {leaning ? (
          <FirstReadingIcon verdict={leaning.verdict} className="citation-badge-icon" />
        ) : (
          <ClaimMarkIcon state={mark} ownNoteOnly={ownNoteOnly} className="citation-badge-icon" />
        )}
      </span>
      <span>
        {decisionMissing
          ? t("claim.courtDecision.title")
          : ownNoteOnly
            ? t("claim.ownNote")
            : heading}
      </span>
    </p>
  );
  const blockOf = (
    row: CardPart,
    {
      allQuotes,
      more,
      drawsFix,
    }: {
      allQuotes: boolean;
      more: MoreShown | null;
      drawsFix: boolean;
    },
  ) => (
    <PartBlock
      key={row.key}
      editor={editor}
      row={row}
      stale={stale}
      checking={checking}
      lookedIn={lookedIn}
      read={pickRead ?? undefined}
      allQuotes={allQuotes}
      more={more}
      correction={correctionOf(corrections, row)}
      checkId={check.id}
      fix={canEdit ? fixOf(row) : null}
      drawsFix={canEdit && drawsFix}
      signedAll={signedAll}
      readApart
      onOpen={onOpen}
      working={(partCalculation) => <Working calculation={partCalculation} onOpen={onOpen} />}
      citations={canEdit ? partCitations : undefined}
    />
  );
  // A ✓ card shows its first part's first quote; the count opens every other quote, and a later
  // part with none, which has nothing else to show it by.
  const fineFirst = fineRows[0]?.part;
  const fineFirstQuoted = (fineFirst?.evidence.length ?? 0) > 0;
  const fineFirstShown = !fineFirst
    ? 0
    : showsEveryQuote(fineFirst)
      ? fineFirst.evidence.length
      : Math.min(1, fineFirst.evidence.length);
  const fineHidden =
    fineRows.reduce((count, row) => count + row.part.evidence.length, 0) -
    fineFirstShown +
    fineRows.slice(1).filter((row) => row.part.evidence.length === 0).length;
  const fineMore: MoreShown | null =
    fineHidden > 0
      ? { count: fineHidden, open: fineOpen, onToggle: () => toggleQuotes(FINE) }
      : null;
  const chooseCitation = canEdit &&
    offersDocuments &&
    mindId &&
    !buttonKeys.has("choose-citation") && (
      <ChooseCitationAction
        mindId={mindId}
        claim={claim}
        onChosen={onOpen}
        offer={false}
        anchor={menuButton}
      />
    );

  const problem: { text: string; testId: string } | null =
    reason !== null
      ? lineAction || sentenceStopped
        ? null
        : { text: reason, testId: "claim-reason" }
      : partsShown
        ? null
        : soleRow
          ? (() => {
              const why = partReason(t, language, soleRow, {
                stale,
                lookedIn,
                read: pickRead ?? undefined,
              });
              return why ? { text: why, testId: "claim-part-reason" } : null;
            })()
          : state === "contradicted" && check.says
            ? { text: check.says, testId: "claim-says" }
            : ownView
              ? {
                  text: check.unsupported?.reason || t("claim.ownView.nothing"),
                  testId: "claim-own-view-why",
                }
              : state === "unsupported" &&
                  !differs &&
                  !fixes &&
                  !covers &&
                  !unconfirmed &&
                  !ownWorkings &&
                  !decisionMissing &&
                  (check.unsupported?.reason || (check.unsupported?.found && !nothingFound))
                ? {
                    text:
                      (check.unsupported?.kind === "units" && check.unsupported.units
                        ? t(
                            check.unsupported.units === "another"
                              ? "claim.unsupported.unitsDiffer"
                              : "claim.unsupported.unitsNotGiven",
                          )
                        : check.unsupported?.kind === "sign"
                          ? t("claim.unsupported.signDiffers")
                          : check.unsupported?.reason) || t("claim.unsupported.noReason"),
                    testId: "claim-why",
                  }
                : null;

  const soleQuotes = soleRow ? partQuotes(soleRow.part) : [];
  const groups = soleRow
    ? quoteGroups(check, state, soleQuotes)
    : quoteGroups(
        check,
        state,
        citedQuote?.quote || resting || property || library ? (evidence ? [evidence] : []) : [],
      );
  const named = groups.flatMap((group) =>
    group.role ? [{ role: group.role, count: group.quotes.length }] : [],
  );
  const foldedLine = folded && named.length > 0 && named.length === groups.length;
  const groupKey = (role: string | null) => `group:${role ?? ""}`;
  const soleFirstCiting = soleRow?.part.evidence.find((citation) => {
    const kind = soleRow.decisions.find((each) => each.evidence === citation)?.decision.kind;
    return kind === "add" || kind === "widen" || kind === "replace";
  });
  // An own view's quotes and a working's are what it rests on together, every one shown (#3322).
  const allWorkedOut =
    soleRow !== null && (isOwnView(soleRow.part) || workedOutOf(soleRow.part) !== null);
  const soleQuote = (citation: CitationAttributes, more: MoreShown | null) => {
    const decision = soleRow?.decisions.find((each) => each.evidence === citation)?.decision;
    return (
      soleRow && (
        <PartQuote
          key={
            citation.id ??
            JSON.stringify([
              citation.documentId,
              citation.contentHash,
              citation.location,
              citation.quote,
            ])
          }
          editor={editor}
          citation={citation}
          part={soleRow.part}
          decision={
            decision?.kind === "already" || citation === soleFirstCiting ? decision : undefined
          }
          citations={canEdit ? partCitations : undefined}
          signedAll={signedAll}
          onOpen={onOpen}
          more={more && more.count > 0 ? <MoreQuotes more={more} /> : null}
        />
      )
    );
  };
  const oneQuote = (
    <>
      {citedQuote?.quote && (
        <figure className="citation-card-quote">
          <figcaption className="sr-only">{t("citation.quote")}</figcaption>
          {openEvidence ? (
            <button
              type="button"
              data-testid="claim-open-quote"
              className="claim-quote-open"
              title={t(`citation.open.${openKind(location)}`)}
              onClick={openEvidence}
            >
              <span data-testid="claim-quote" className="citation-card-wash">
                {quote}
              </span>
            </button>
          ) : (
            <blockquote>
              <span data-testid="claim-quote" className="citation-card-wash">
                {quote}
              </span>
            </blockquote>
          )}
        </figure>
      )}
      {evidence && property && (
        <PropertySource
          citation={evidence}
          location={property}
          className="citation-card-source claim-property"
          testId="claim-property"
          onOpen={onOpen}
        />
      )}
      {evidence && library && (
        <LibrarySource
          location={library}
          className="citation-card-source claim-property"
          testId="claim-library"
        />
      )}
      {evidence && !property && !library && (
        <QuoteSource
          citation={evidence}
          location={location}
          documents={documents}
          testId="claim-source"
          lineTestId="claim-where"
          extras={[
            resting && openEvidence && (
              <QuoteLink key="open" testId="claim-open-place" onClick={openEvidence}>
                {t(`citation.open.${openKind(location)}`)}
              </QuoteLink>
            ),
            canEdit && decision.kind === "add" && (
              <QuoteLink key="add" testId="claim-add-citation" onClick={onAdd}>
                {t("claim.addAsCitation")}
              </QuoteLink>
            ),
            canEdit && decision.kind === "widen" && (
              <QuoteLink key="widen" testId="claim-widen-citation" onClick={onWiden}>
                {t("claim.widenCitation")}
              </QuoteLink>
            ),
            canEdit && decision.kind === "replace" && (
              <QuoteLink key="replace" testId="claim-replace-citation" onClick={onReplace}>
                {t("claim.replaceCitation")}
              </QuoteLink>
            ),
          ]}
        >
          {already && (
            <OpenCitation
              citation={already}
              label={t("claim.alreadyCited.open", { number: already.number })}
              onOpen={onOpen}
            >
              <CitationChip citation={already} testId="claim-already-chip" />
            </OpenCitation>
          )}
        </QuoteSource>
      )}
    </>
  );
  const quoteGroupsShown = foldedLine ? (
    <FoldedQuotes groups={named} mark={mark} onShow={() => setQuotesFolded(false)} />
  ) : (
    groups.map((group) => {
      const key = groupKey(group.role);
      // Quotes the check named no role for, none of them deciding it before another, show
      // together: the first may be about something else (#3587).
      const together =
        allWorkedOut || (group.role === null && soleRow?.part.restsOnEveryQuote === true);
      const open = quotesOpen.has(key) || together;
      const shownQuotes = open ? group.quotes : group.quotes.slice(0, 1);
      const more: MoreShown | null =
        group.quotes.length > 1 && !together
          ? { count: group.quotes.length - 1, open, onToggle: () => toggleQuotes(key) }
          : null;
      return (
        <QuoteGroupView
          key={key}
          role={group.role}
          count={group.quotes.length}
          mark={mark}
          onFold={() => setQuotesFolded(true)}
        >
          {soleRow
            ? shownQuotes.map((citation, index) => soleQuote(citation, index === 0 ? more : null))
            : oneQuote}
        </QuoteGroupView>
      );
    })
  );
  const noneLine = nothingFound && !partsShown && (
    <MetaLine
      data-testid="claim-nothing"
      className="claim-card-none"
      parts={[
        pickRead
          ? t(
              pickRead.pages === pickRead.of
                ? "claim.readAll.notFound"
                : pickRead.of === 1
                  ? "claim.readSome.notFound.one"
                  : "claim.readSome.notFound",
              { scope: lookedIn, pages: pickRead.pages, of: pickRead.of },
            )
          : looked && looked.more > 0
            ? t("claim.noPassage.more", {
                scope: lookedIn,
                count: looked.more,
                total: looked.more + 1,
              })
            : t("claim.noPassage", { scope: lookedIn }),
        searchOnLine && (
          <QuoteLink key="all" testId="claim-search-all" onClick={() => onCheckAgain(true)}>
            {t("claim.searchAll")}
          </QuoteLink>
        ),
      ]}
    />
  );
  const signedLine = signedAll && signs[0] && (
    <p className="claim-card-signed" data-testid="claim-signed">
      {signOffWords(signs[0], t, language)}
    </p>
  );
  const excludedLines = check.excluded.map((left) => {
    const document = documents.find((each) => each.id === left.documentId);
    const name = left.documentName || document?.name || "";
    if (left.reason === "own-note") {
      return (
        <p
          key={left.documentId}
          data-testid="claim-own-note-excluded"
          className="citation-card-note"
        >
          {t("evidence.excluded.ownNote", { name })}
        </p>
      );
    }
    // The file being checked says every sentence of it: only where nothing else did is it news.
    if (
      (left.reason === "checked-document" || left.reason === "same-text") &&
      state === "unsupported"
    ) {
      if (left.documentId === verified) return null;
      return (
        <p key={left.documentId} data-testid="claim-left-out" className="citation-card-note">
          {t(
            left.reason === "same-text"
              ? "evidence.excluded.sameText"
              : "evidence.excluded.checked",
            {
              name,
            },
          )}
        </p>
      );
    }
    return (
      left.reason === "own-file" &&
      document && (
        <CountItLine key={left.documentId} document={document} testId="claim-left-out">
          {t("evidence.excluded.ownFile", { name })}
        </CountItLine>
      )
    );
  });

  return (
    <div
      ref={rootRef}
      className={`citation-card citation-card--${TONE[mark]} claim-card`}
      style={heldHeight !== null ? { height: heldHeight } : undefined}
      data-parts={partsShown || undefined}
      contentEditable={false}
      {...objectMenu.rowProps}
    >
      <div className="claim-card-top">
        {badge}
        {cardMenu}
        {/* A checked file's row is outlined by its first cell alone: the card says the whole row. */}
        {(sentenceShown || row) && (
          <ClaimSentence sentence={sentence} marks={partsShown ? marks : []} />
        )}
        {problem && (
          <p data-testid={problem.testId} className="claim-card-problem">
            {problem.text}
          </p>
        )}
        {reason && lineAction && (
          <MetaLine
            data-testid="claim-reason"
            className="claim-card-problem"
            parts={[
              reason,
              <LineAction key="now" action={{ ...lineAction, onClick: () => onCheckAgain() }} />,
            ]}
          />
        )}
        {partsShown ? (
          <>
            {decisionMissing && (
              <p data-testid="claim-court-decision" className="claim-card-says">
                {t("claim.courtDecision.body")}
              </p>
            )}
            {decisionUnchecked && (
              <p data-testid="claim-cited-case-unchecked" className="citation-card-note">
                {t("claim.citedCaseUnchecked")}
              </p>
            )}
          </>
        ) : (
          <>
            {decisionMissing && (
              <p data-testid="claim-court-decision" className="claim-card-says">
                {t("claim.courtDecision.body")}
              </p>
            )}
            {differs && (
              <p data-testid="claim-differs" className="claim-card-says">
                {t("claim.unsupported.differs")}
              </p>
            )}
            {covers && (
              <p data-testid="claim-covers" className="claim-card-says">
                {t("claim.unsupported.documentsCover", {
                  covered: covers.covered,
                  uncovered: covers.uncovered,
                })}
              </p>
            )}
            {unconfirmed && (
              <>
                <p data-testid="claim-not-confirmed" className="claim-card-says">
                  {t("claim.unsupported.notConfirmed")}
                </p>
                {unconfirmed.reason && (
                  <p data-testid="claim-why" className="claim-card-says">
                    {unconfirmed.reason}
                  </p>
                )}
              </>
            )}
            {ownWorkings && (
              <p data-testid="claim-own-workings" className="claim-card-says">
                {t("claim.unsupported.ownWorkings")}
              </p>
            )}
          </>
        )}
        {stopLine && (
          <p data-testid="claim-read-stopped" className="claim-card-says">
            {stopLine}
          </p>
        )}
      </div>
      <div className="claim-card-scroll" ref={scrollRef} data-scrolls={scrolls || undefined}>
        {partsShown ? (
          <>
            {/* A screen reader hears every part, its verdict and why, in the sentence's order. */}
            <ol className="sr-only" data-testid="claim-parts-read">
              {rows.map((row) => {
                const why = partReason(t, language, row, {
                  stale,
                  lookedIn,
                  read: pickRead ?? undefined,
                });
                return (
                  <li key={row.key}>
                    {[
                      t("claim.sentence", { sentence: row.label ?? row.words }),
                      partVerdictText(t, row, stale),
                      why && why !== partVerdictText(t, row, stale) ? why : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </li>
                );
              })}
            </ol>
            {figureSources}
            {worked}
            {statedUnits}
            <ChangedCitations cited={cited} />
            {partRows && (
              <PartsCoverage
                editor={editor}
                parts={partRows}
                signedAll={signedAll}
                onOpen={onOpen}
              />
            )}
            {openRows.length > 0 && (
              <ol className="claim-parts" data-testid="claim-parts">
                {openRows.map((row) =>
                  blockOf(row, {
                    allQuotes: quotesOpen.has(row.key),
                    more:
                      row.part.evidence.length > 1 && !showsEveryQuote(row.part)
                        ? {
                            count: row.part.evidence.length - 1,
                            open: quotesOpen.has(row.key),
                            onToggle: () => toggleQuotes(row.key),
                          }
                        : null,
                    drawsFix: fixesApart,
                  }),
                )}
              </ol>
            )}
            {fineRows.length > 0 && (
              <ol className="claim-parts" data-testid="claim-parts">
                {(fineOpen ? fineRows : fineRows.slice(0, 1)).map((row, index) =>
                  blockOf(row, {
                    allQuotes: fineOpen,
                    more: index === 0 && fineFirstQuoted ? fineMore : null,
                    drawsFix: false,
                  }),
                )}
              </ol>
            )}
            {fineMore && !fineFirstQuoted && (
              <p className="claim-quote-where">
                <MoreQuotes more={fineMore} />
              </p>
            )}
          </>
        ) : (
          <>
            {(soleWorking || (soleRow && workedOutOf(soleRow.part))) && (
              <p data-testid="claim-worked-out" className="claim-worked-out">
                {soleWorking || (soleRow && workedOutOf(soleRow.part))}
              </p>
            )}
            {quoteGroupsShown}
            {noneLine}
            {soleRow?.part.citedCaseUnchecked && soleRow.part.verdict === "unsupported" && (
              <p className="citation-card-note" data-testid="claim-part-court-decision">
                {t("claim.courtDecision.body")}
              </p>
            )}
            {(currencyClause ||
              (soleRow?.part.verdict === "supported" && soleRow.part.currencyClause)) && (
              <p data-testid="claim-currency-clause" className="citation-card-note">
                {currencyClause || soleRow?.part.currencyClause}
              </p>
            )}
            {figureSources}
            {worked}
            {statedUnits}
            {sole && <CorrectionConflict correction={sole.correction} />}
            {ownNoteOnly && (
              <p data-testid="claim-own-note" className="citation-card-note">
                {t("claim.ownSource")}
              </p>
            )}
            {awaiting && !soleRow && decision.kind !== "widen" && decision.kind !== "replace" && (
              <p data-testid="claim-not-yet-cited" className="claim-card-says">
                {t("claim.notYetCited")}
              </p>
            )}
            {decision.kind === "widen" && (
              <p data-testid="claim-widen-note" className="claim-card-says">
                {t("claim.widenCitation.note")}{" "}
                <CitationChip citation={decision.citation} testId="claim-widen-chip" />
              </p>
            )}
            {decision.kind === "replace" && (
              <p data-testid="claim-replace-note" className="claim-card-says">
                {t(
                  decision.citation.attributes.check === "not-found"
                    ? "claim.replaceCitation.quoteNotFound"
                    : "claim.replaceCitation.doesntSupport",
                )}{" "}
                <CitationChip citation={decision.citation} testId="claim-replace-chip" />
              </p>
            )}
            {savedFrom && (
              <p
                data-testid="claim-web-source"
                className="citation-card-source whitespace-normal"
                title={savedPageSource(savedFrom, language, t, { compact: false })}
              >
                {savedPageSource(savedFrom, language, t, { compact: true })}
              </p>
            )}
            <ChangedCitations cited={cited} />
            {calculation && <Working calculation={calculation} onOpen={onOpen} />}
            {soleRow?.part.calculation && (
              <Working calculation={soleRow.part.calculation} onOpen={onOpen} />
            )}
            {decisionUnchecked && (
              <p data-testid="claim-cited-case-unchecked" className="citation-card-note">
                {t("claim.citedCaseUnchecked")}
              </p>
            )}
            {decisionHeld && evidence && (
              <p data-testid="claim-court-decision-held" className="citation-card-note">
                {t("claim.courtDecision.held", {
                  document: shownDocumentName(evidence, documents) ?? "",
                  location: where ?? "",
                })}
              </p>
            )}
            {state === "unsupported" && !soleRow && !differs && !decisionMissing && fixes && (
              <UnsupportedCited
                cited={cited}
                why={check.unsupported}
                searched={check.fromAnswer !== undefined && !check.citedOnly}
                allCited={quotesOpen.has(FINE)}
                onMore={() => toggleQuotes(FINE)}
                onCheckAgain={() => onCheckAgain()}
                onOpen={onOpen}
              />
            )}
          </>
        )}
        {excludedLines}
        {mindId && (
          <RecordCiteResults
            mindId={mindId}
            checkId={check.id}
            cites={check.recordCites ?? []}
            onOpen={onOpen}
            onPickerChange={onSourcePickerChange}
          />
        )}
      </div>
      <div className="claim-card-end">
        {changeShown && <CheckChangeView view={changeShown} titled={!foldedLine} />}
        {webOffShown && !webSearchOn && (
          <p data-testid="claim-web-off" className="citation-card-note">
            {t("claim.webSearchOff")}{" "}
            <button
              type="button"
              data-testid="claim-web-off-settings"
              className="text-accent underline-offset-2 hover:underline"
              onClick={onTurnOnWebSearch}
            >
              {t("claim.webSearchOff.action")}
            </button>
          </p>
        )}
        {added > 0 && (
          <div className="citation-card-note">
            <MetaLine
              data-testid="claim-added"
              parts={[
                added === 1
                  ? t("claim.added.one")
                  : t("claim.added", { count: new Intl.NumberFormat(language).format(added) }),
                <LineAction
                  key="check"
                  action={{
                    label: t("claim.checkAgain"),
                    testId: "claim-added-check",
                    onClick: () => onCheckAgain(),
                  }}
                />,
              ]}
            />
          </div>
        )}
        {signedLine}
        {asked && (
          <p data-testid="claim-asked" className="citation-card-note">
            {asked}
          </p>
        )}
        {(buttons.length > 0 || chooseCitation) && (
          <div className="citation-card-actions">
            <CardButtons buttons={buttons} />
            {chooseCitation}
          </div>
        )}
        {foldRows.length > 0 && (
          <div className="claim-card-foot" data-folded>
            {/* The line keeps its place as Show opens the rows under it, so its control keeps the focus. */}
            <div className="claim-card-foot-row">
              <FoldLine
                rows={foldRows}
                shown={foldedShown}
                before={
                  shown.state === "needs-recheck"
                    ? shown.why === "edited"
                      ? "edit"
                      : "check"
                    : null
                }
                onToggle={() => setFoldedShown((was) => !was)}
              />
            </div>
            {foldedShown && (
              <FoldedRows>
                {foldRows.map((row) =>
                  blockOf(row, {
                    allQuotes: true,
                    more: null,
                    drawsFix: row.fold === "opinion",
                  }),
                )}
              </FoldedRows>
            )}
          </div>
        )}
      </div>
      {hint}
    </div>
  );
}
