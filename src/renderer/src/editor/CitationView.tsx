import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  type ChangedQuote,
  type CitationAttributes,
  type CitationCheck,
  type CitationRecheck,
  type FormattedCluster,
  type SignOffNow,
  type StyledRun,
} from "../../../core/api";
import {
  badgeMessage,
  type CitationState,
  changedSourceLines,
  citationCheckRan,
  citationSource,
  citationState,
  citedName,
  citedSpeakers,
  needsRecheck,
  newVersionCitation,
  parseQuotedWords,
  quotedNameOf,
  quotedWordsRunOnTo,
  quoteWashedOnOpen,
  withShownName,
} from "../../../shared/citations";
import {
  citationLocation,
  formatLocation,
  formatLocationWithPdf,
  isTranscriptLocation,
  openKind,
} from "../../../shared/locations";
import { checkedByMe } from "../../../shared/signOffs";
import { useAnswers } from "../answers";
import { CallStartsContext, OtherCallsContext, useTranscriptStart } from "../callStarts";
import { type MindFormatting, useMindFormatting } from "../citationFormatting";
import { followNewVersion } from "../citationUpdate";
import { useCitationRecheck, useQuoteLook } from "../citationVersion";
import { applyCitationWording, citationWordingFix } from "../citationWording";
import { citationHandle } from "../commands/handles";
import { type CommandContext, commands } from "../commands/registry";
import { CheckTheRest } from "../components/assistant/CheckTheRest";
import { CheckMarkIcon, CheckStateIcon, ClaimMarkIcon } from "../components/icons";
import { ObjectMenu, useObjectMenu } from "../components/ObjectMenu";
import { useTabPlace } from "../components/tabs/tabItems";
import { useAnswerBeingWritten } from "../conversations";
import { nameWithPlace, useDocumentPlace } from "../documentPlaces";
import { useGap, useLanguage, useT } from "../i18n";
import { useJudgementLimit } from "../judgementLimit";
import { currentTabOf, groupsMerged } from "../layoutSlice";
import { limitReason } from "../limitWords";
import { useKeptScreens } from "../meetings";
import { useModelNames } from "../modelNames";
import { useBreathing } from "../motion";
import type { ObjectRef } from "../objects";
import { openCited as openCitedPlace } from "../openCited";
import {
  pinCitation,
  pinnedMind,
  staysPinned,
  takePinnedCitation,
  unpinCitation,
} from "../pinnedCitation";
import { useQuotedWordsOnPage } from "../quotedWordsOnPage";
import { recordUsage, useAppStore } from "../store";
import { useKeptInside } from "../turnWall";
import { pageDate } from "../webPages";
import { CardKeyHint } from "./CardKeyHint";
import { CitationGroupCard } from "./CitationGroupCard";
import { CitationQuotedWords } from "./CitationQuotedWords";
import { cameBack, enterCard, goingElsewhere, isSpaceKey, returnAtEnds } from "./cardFocus";
import {
  type ClusterPlace,
  citationClusters,
  clusterPlaceOf,
  memberMarker,
} from "./citationClusters";
import {
  type CitationLook,
  groupBadgeText,
  showLook,
  useCitationLooks,
  worstLook,
} from "./citationLooks";
import { citationGroupOf, citationNumberOf } from "./citationNumbers";
import {
  QuoteWithUnsureWords,
  ScanLine,
  ScanPagePicture,
  useReadableQuote,
  useScannedQuote,
  useScannedText,
} from "./citationScan";
import { sentenceAround } from "./citationSentence";
import { asOneStep, offerEditorUndo } from "./editorUndo";
import {
  AssistantFoldedContext,
  ConversationIdContext,
  InFootnoteContext,
  JudgedAnswerContext,
  MindIdContext,
  RegenerateAnswerContext,
  ReplyCitationOpensContext,
  SignOffsContext,
  useCitedOrigin,
} from "./mindContext";
import { Popover } from "./Popover";
import { onPeek, onShiftPressTaken, pointedCard, useCitationPeek } from "./peek";
import { keyboardTakesOver, onKeyboardTakesOver, pointerMayAsk } from "./pointerRest";
import { isQuietFocus } from "./quietFocus";
import { ScreenCitationCard } from "./ScreenCitationCard";
import { SignOffLine, SignOffToggle } from "./SignOff";
import { StyledRuns, StyledRunView } from "./StyledRuns";
import {
  clearTakenMarkerPress,
  hasSelectionToExtend,
  hasTakenMarkerPress,
} from "./shiftClickSelection";
import {
  citationSignOff,
  currentSigner,
  toggleCitationSignOff,
  useDocumentVersions,
  usePersonId,
} from "./signOffActions";
import { runsText } from "./styledText";

/** No other Citations: one that stands for none but itself. */
const NO_MEMBERS: readonly string[] = [];

useAppStore.subscribe((state) => {
  const mindId = pinnedMind();
  if (mindId !== null && !staysPinned(currentTabOf(state.layout)?.item, mindId)) unpinCitation();
});

/**
 * The Citations the User opened while their sentence was still judged, by the source and words
 * they quote: each ticks step 3 when its check arrives, though the card may have been drawn again
 * meanwhile (#2375).
 */
const awaitingCheck = new Set<string>();
const checkKeyOf = (attributes: Partial<CitationAttributes>) =>
  [
    attributes.documentId ?? "",
    attributes.passageId ?? "",
    attributes.pageFrom ?? "",
    attributes.pageTo ?? "",
    attributes.quote ?? "",
  ].join("\u0000");

/** The Answer a Citation sits in, if it does (it may have been copied into a Note). */
function answerAround(
  editor: ReactNodeViewProps["editor"],
  pos: number | undefined,
): { answerId: string; questionId: string } | null {
  if (pos === undefined) return null;
  const resolved = editor.state.doc.resolve(pos);
  for (let depth = resolved.depth; depth > 0; depth--) {
    const node = resolved.node(depth);
    if (node.type.name !== ANSWER_BLOCK) continue;
    const answerId = node.attrs[BLOCK_ID_ATTRIBUTE];
    const questionId = node.attrs.questionId;
    return typeof answerId === "string" && typeof questionId === "string"
      ? { answerId, questionId }
      : null;
  }
  return null;
}

/**
 * A Citation in the text: in the Mind's citation style (#289), a chip in the
 * style's words, "(Bowler et al., 2010, p. 4)" or "[1]", which the first of
 * Citations side by side draws for all of them (see `CitationClusters`); in a
 * note style, or in Numbered, an 18px marker with its number, its place among
 * the Mind's footnotes (see `CitationNumbers`). It stays neutral while the
 * quote is found, turns amber when it wasn't and red when the Document now
 * says otherwise; an Answer in the assistant shows the check as an icon inside
 * the marker. The margin holds the sentences' own checks (`MarginChecks`). In a
 * footnote's text it is part of the footnote: the marker shows where it points
 * and its check's icon instead of a number. Hovering or focusing it shows its
 * card: the check in words, the quote, and Open; Esc closes it. Clicking it
 * opens the cited page and keeps the card; where the window shows one group,
 * the page would cover the Mind, so the click keeps the card alone and its
 * Open brings the page (#963). When the quote wasn't found, the card offers
 * ways on: open the page anyway, remove the Citation, or regenerate the Answer.
 * Once its Document has a newer version where its quote isn't as cited, it
 * needs re-check (#99): its marker and card say so, the card shows the cited
 * words as they changed, and offers Update the sentence… and Keep citing the
 * old version, each one step of Undo.
 */
export function CitationView({
  node,
  editor,
  getPos,
  deleteNode,
  updateAttributes,
  decorations,
}: ReactNodeViewProps) {
  const origin = useCitedOrigin();
  const t = useT();
  const language = useLanguage();
  // None in the assistant, whose Answers are read only and say how they are written again.
  const mindId = useContext(MindIdContext);
  const regenerateHere = useContext(RegenerateAnswerContext);
  const judgedAnswer = useContext(JudgedAnswerContext);
  const replyOpens = useContext(ReplyCitationOpensContext);
  const attributes = node.attrs as CitationAttributes;
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const kept = useAppStore((state) => state.keptCitationTexts);
  const keptInside = useKeptInside(attributes.documentId);
  /** Its card waits while the assistant is folded, and comes back with it (#2270). */
  const assistantFolded = useContext(AssistantFoldedContext) === true;
  /** The Mind's group: the Document opens in the group to its right. */
  const place = useTabPlace();
  const screens = useKeptScreens();
  const state = citationState(attributes, documents, kept, keptInside, screens);
  // A help reply's check never reads another call's Transcript, so Check again can't change it.
  const otherCalls = useContext(OtherCallsContext);
  const otherCall =
    state.check === "not-checked" &&
    (state.reason === "other-call" || otherCalls.has(state.documentId ?? ""));
  const liveVersion = useAppStore(
    (store) => store.documents.find((each) => each.id === state.documentId)?.contentHash,
  );
  const conversationId = useContext(ConversationIdContext);
  const looked = useCitationRecheck(
    state.changedAfterCited ? attributes : null,
    state.changedAfterCited,
    liveVersion,
    mindId,
    conversationId,
  );
  // Kept inside a wall, nothing of the new version was read: the card says Kept inside and its last result.
  const recheck = looked !== null && looked !== "failed" && "keptInside" in looked ? null : looked;
  const shown = withShownName(attributes, documents);
  const location = citationLocation(attributes);
  const onScreen = location?.kind === "screen" ? location : null;
  const speakers = citedSpeakers(attributes, documents);
  const where = location
    ? formatLocation(location, t, { speakers, quote: attributes.quote })
    : null;
  const recheckAsked = editor.isEditable && needsRecheck(state, attributes, recheck);
  // Kept over, or moved to, only the version the card showed: a check still of an older one, or failed, isn't it.
  const lookedAt =
    recheck !== null && recheck !== "failed" && recheck.contentHash === liveVersion
      ? liveVersion
      : null;
  const update = editor.isEditable && lookedAt ? newVersionCitation(attributes, recheck) : null;
  const asked = update ? parseQuotedWords(attributes.quotedWords) : null;
  const onPage = useQuotedWordsOnPage(
    update && asked
      ? [{ words: asked, cited: { ...update, documentId: attributes.documentId } }]
      : [],
    mindId,
    conversationId,
  );
  const newVersion = asked ? newVersionCitation(attributes, recheck, onPage) : update;
  const badge = badgeMessage(state, shown, t);
  const badgeText = recheckAsked ? t("citation.badge.recheck") : t(badge.key, badge.params);
  // A scan's unsure word: the page is shown with the quote, so the User can check it (#535).
  const showsQuote = quoteWashedOnOpen(state);
  const number = citationNumberOf(decorations);
  const group = citationGroupOf(decorations);
  /** Shown by the chip of the first Citation of its source and place side by side with it. */
  const hidden = group !== null && !group.shows;
  const groupLooks = useCitationLooks(
    editor.view,
    group?.shows && group.members.length > 1 ? group.members : NO_MEMBERS,
  );
  const many = groupLooks.length > 1;
  // In a footnote's text it is part of the footnote: it shows where it points, not a number.
  const footnoteId = useContext(InFootnoteContext);
  const inFootnote = footnoteId !== null;
  const ownStart = useTranscriptStart(attributes.documentId ?? null);
  const answerStarts = useContext(CallStartsContext);
  const started = answerStarts ? (answerStarts.get(attributes.documentId ?? "") ?? null) : ownStart;
  const source = citationSource(shown, t, language, documents).text;
  const pointsTo = started ? t("citation.where", { document: source, location: started }) : source;
  /** Clicked: the card stays until it is dismissed. */
  const [pinned, setPinned] = useState(false);
  /** Hovered or focused, with the card, the marker or its mark. */
  const { peeking, byKeyboard, hold, dropPointer, clear: clearPeek } = useCitationPeek();
  /** The focus is in the card: Space on the marker went in (#3102). */
  const [inCard, setInCard] = useState(false);
  const open = pinned || peeking;
  /** Shown, and what ⌘K's "Open cited page" acts on: not while it waits in a folded assistant (#2270). */
  const cardShown = open && !assistantFolded && !hidden;
  // A card taken away with the focus in it sends no blur.
  useEffect(() => {
    if (!cardShown) {
      setInCard(false);
      enteredBySpace.current = false;
    }
  }, [cardShown]);
  const marker = useRef<HTMLButtonElement>(null);
  /** Whether the editor took the marker's last press to extend the selection. */
  const pressTaken = useRef(false);
  /** Suppresses hover peek after a taken Shift-press until the pointer leaves the marker (#3697). */
  const suppressPeekUntilLeave = useRef(false);
  // Its dot breathes only while a check the User started runs: an Answer is being written.
  const writing = useAnswers((store) => store.writing.size > 0);
  const answering = useAnswerBeingWritten() !== null;
  // An ended Answer's Citation in the assistant shows its number alone while its sentence is
  // judged, so nothing reads as a result before it has one (#2311), bare as a found one is, so
  // the usual result moves nothing.
  const judging = state.check === "checking" && judgedAnswer !== null && !writing && !answering;
  const dot = useRef<SVGSVGElement>(null);
  useBreathing(dot, state.check === "checking" && (writing || answering));
  const pointer = useMemo(() => pointedCard(() => marker.current, hold), [hold]);
  const formatting = useMindFormatting(mindId);
  const dismiss = useCallback(() => {
    clearPeek();
    setPinned(false);
    unpinCitation();
  }, [clearPeek]);
  const placeOf = () => {
    const at = getPos();
    return at === undefined ? null : `${footnoteId ?? "text"}:${at}`;
  };
  // The window showed one group and the Document came to the front: the card is open when the Mind returns.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the node view is made.
  useEffect(() => {
    const place = placeOf();
    if (!mindId || place === null || !takePinnedCitation(mindId, place)) return;
    setPinned(true);
    const frame = requestAnimationFrame(() => marker.current?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const element = marker.current;
    const stop = element && onPeek(element, ({ source, on }) => hold(source, on));
    const stopTaken =
      element &&
      onShiftPressTaken(element, () => {
        pressTaken.current = true;
        suppressPeekUntilLeave.current = true;
        pointer.pointAt(null);
        clearPeek();
      });
    const letGo = onKeyboardTakesOver((taker) => {
      pointer.keyboardTookOver(taker !== element);
      if (taker !== element) dropPointer();
    });
    return () => {
      stop?.();
      stopTaken?.();
      letGo();
    };
  }, [hold, dropPointer, pointer, clearPeek]);

  /** Whether the reply it is in opened it, at `quote` over these Units. */
  const openedByReply = (
    documentId: string,
    quote: string | null,
    pages: { pageFrom: number | null; pageTo: number | null },
    check: CitationCheck,
  ): boolean => {
    if (!replyOpens) return false;
    const units = {
      ...(pages.pageFrom !== null && { pageFrom: pages.pageFrom }),
      ...(pages.pageTo !== null && { pageTo: pages.pageTo }),
    };
    // With the Citation's own place, so the sheet says so when that place is gone.
    return replyOpens({
      documentId,
      ...(quote !== null && { quote }),
      ...units,
      citation: {
        check,
        origin,
        ...(attributes.contentHash !== null && { contentHash: attributes.contentHash }),
        ...(attributes.location && { location: attributes.location }),
        ...units,
      },
      request: 0,
    });
  };

  /** Where a chip standing for several Citations opens: at `at`'s quote or the first's, over all their Units. */
  const groupPlaceOf = (at: CitationLook | null) => {
    // One place may run over several Units (a long section's parts): open over all of them.
    const froms = groupLooks.flatMap((member) => member.pageFrom ?? []);
    const tos = groupLooks.flatMap((member) => member.pageTo ?? member.pageFrom ?? []);
    return {
      quote: at?.quote ?? groupLooks[0]?.quote ?? attributes.quote,
      pages:
        froms.length > 0
          ? { pageFrom: Math.min(...froms), pageTo: Math.max(...tos) }
          : { pageFrom: attributes.pageFrom, pageTo: attributes.pageTo },
    };
  };

  /**
   * Opens the cited place, or the Document; amber when opened anyway after "not found".
   * From the card, a preview of the Document already open is kept.
   */
  const openCited = (withQuote: boolean, keep = false) => {
    const documentId = state.documentId ?? attributes.documentId;
    if (!documentId || onScreen) return;
    recordUsage({ event: "citation_opened", fields: { check: state.check } });
    if (openedByReply(documentId, attributes.quote, attributes, state.check)) return;
    // The version it was made from, at its own place (#2159); the bar's action opens the current one.
    openCitedPlace(
      { ...attributes, documentId },
      {
        origin,
        check: state.check,
        ...(state.reason && { checkReason: state.reason }),
        withQuote,
        number,
        label: where,
        from: place?.groupId,
        keep,
      },
    );
  };

  /**
   * Opens the cited place with the quotes of every Citation its chip stands for marked, at the
   * first of them or at `at`, whose quote the viewer starts on.
   */
  const openGroup = (keep: boolean, at: CitationLook | null = null) => {
    const documentId = state.documentId ?? attributes.documentId;
    if (!documentId || onScreen) return;
    recordUsage({ event: "citation_opened", fields: { check: shownCheck } });
    const { quote, pages } = groupPlaceOf(at);
    if (openedByReply(documentId, quote, pages, shownCheck)) return;
    openCitedPlace(
      { ...attributes, documentId, quote, ...pages },
      {
        origin,
        check: shownCheck,
        withQuote: true,
        quotes: groupLooks.map((member) => member.quote),
        number,
        label: where,
        from: place?.groupId,
        keep,
      },
    );
  };

  /**
   * What every way of opening it records. A Citation whose check ran ticks step 3; one opened
   * while its sentence is still judged is remembered here, so its result ticks when it arrives,
   * whichever way opened it (#2375).
   */
  const recordStep = useCallback(() => {
    if (citationCheckRan(state.check)) {
      useAppStore.getState().updateGettingStarted({ citationChecked: true });
      return;
    }
    if (state.check === "checking") awaitingCheck.add(checkKeyOf(attributes));
  }, [attributes, state.check]);

  // A card the User pinned records itself: at once when its check is there, and as awaiting when
  // the sentence is still judged.
  useEffect(() => {
    if (pinned) recordStep();
  }, [pinned, recordStep]);

  // A check that arrives after its card was opened ticks step 3, though the card may have been
  // drawn again meanwhile and no longer pinned. A Citation that can't be checked forgets it.
  useEffect(() => {
    const key = checkKeyOf(attributes);
    if (state.check === "checking") return;
    if (state.check === "not-checked" || state.check === "cant-check") {
      awaitingCheck.delete(key);
      return;
    }
    if (awaitingCheck.delete(key)) recordStep();
  }, [recordStep, state.check, attributes]);

  const onClick = () => {
    setPinned(true);
    if (groupsMerged()) {
      // The sheet a reply opens a meeting's Transcript in lies over the Note, which needs no group
      // beside it (#3762).
      const documentId = state.documentId ?? attributes.documentId;
      const opens =
        many || showsQuote || state.reason === "document-removed" || state.check !== "not-found";
      const shown = many ? groupPlaceOf(null) : { quote: attributes.quote, pages: attributes };
      const check = many ? shownCheck : state.check;
      if (
        documentId &&
        !onScreen &&
        opens &&
        openedByReply(documentId, shown.quote, shown.pages, check)
      )
        recordUsage({ event: "citation_opened", fields: { check } });
      return;
    }
    if (many) openGroup(false);
    else if (showsQuote) openCited(true);
    // A deleted Document: the viewer shows the stored quote with "Document removed".
    else if (state.reason === "document-removed") openCited(true);
    else if (state.check !== "not-found") openCited(false);
  };

  /** What the card's Open does: the cited place, the quote washed where the check found it. */
  const openFromCard = (withQuote = showsQuote) => {
    recordStep();
    if (many) openGroup(true);
    else openCited(withQuote, true);
    dismiss();
    if (!groupsMerged()) {
      editor.view.focus();
      return;
    }
    // The Document came to the front of a one-group window: the card is open again when the Mind comes back.
    const place = placeOf();
    if (mindId && place !== null) pinCitation(mindId, place);
  };
  const keepOldVersion = () => {
    if (!lookedAt) return;
    dismiss();
    asOneStep(editor, () => updateAttributes({ keptOver: lookedAt }));
    offerEditorUndo(editor, (t) => t("citation.keptOld"));
    if (!groupsMerged()) editor.view.focus();
  };
  const wordsChanged =
    lookedAt !== null && recheck !== null && recheck !== "failed" && !!recheck.changed;
  const updateSentence = () => {
    const documentId = state.documentId ?? attributes.documentId;
    if (!newVersion || !documentId) return;
    const moved = { ...attributes, ...newVersion, documentId };
    const at = getPos();
    const sentence = at === undefined ? null : sentenceAround(editor.state.doc, at);
    followNewVersion({
      editor,
      mindId,
      range: sentence,
      wordsChanged,
      switchCitation: () => {
        dismiss();
        asOneStep(editor, () => updateAttributes(newVersion));
        offerEditorUndo(editor, (t) => t("citation.updated"));
        // The Note stays in front, in a window of one group too: the new words are one tab away.
        openCitedPlace(moved, {
          origin,
          check: moved.check,
          withQuote: true,
          number,
          label: moved.location ? formatLocation(moved.location, t, { speakers }) : null,
          from: place?.groupId,
          keep: true,
          stay: true,
        });
        const chain = editor.chain().focus();
        (sentence ? chain.setTextSelection(sentence) : chain).run();
      },
    });
  };
  const openFromCardRef = useRef(openFromCard);
  openFromCardRef.current = openFromCard;
  /**
   * The User compared a scan's quote with its page and it matched (#535): the Citation is found on
   * their word, and ⌘Z takes it back.
   */
  const pageCheck =
    state.check === "cant-check" &&
    state.reason === "unsure-word" &&
    editor.isEditable &&
    !inFootnote
      ? () => {
          dismiss();
          asOneStep(editor, () => updateAttributes({ pageChecked: true }));
          offerEditorUndo(editor, (t) => t("citation.pageChecked.undo"));
          editor.view.focus();
        }
      : null;
  // The Note's copy, which the check after Use the Document's wording reads its words from.
  const mindDoc = mindId !== null ? ySyncPluginKey.getState(editor.state)?.doc : undefined;
  const citationAt = getPos();
  const wordingFix =
    mindDoc && citationAt !== undefined && !inFootnote
      ? citationWordingFix(editor, citationAt)
      : null;
  const useDocumentWording =
    wordingFix && mindId !== null && mindDoc
      ? () => {
          if (applyCitationWording(editor, mindId, mindDoc, wordingFix.citation)) dismiss();
        }
      : null;
  /** The open card; Space on the marker goes into it, and Tab from the marker never does (#3102). */
  const cardRef = useRef<HTMLDivElement>(null);
  /** Space came before the card was drawn: it takes the focus as it is. */
  const enterWhenDrawn = useRef(false);
  /** Space went in: Esc goes back to the marker. A card the User clicked into closes on Esc, as it did. */
  const enteredBySpace = useRef(false);
  const enterCardFromMarker = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!isSpaceKey(event)) return;
    // Not the click Space makes on a button, and not a space typed into the Note.
    event.preventDefault();
    enteredBySpace.current = true;
    if (event.repeat) return;
    // A focus that came back shows no card: Space shows it, and goes in.
    hold("focus", true, true);
    enterWhenDrawn.current = !enterCard(cardRef.current);
  };
  const cardEntry = useRef({
    focus: () => {
      if (!enterWhenDrawn.current) return;
      enterWhenDrawn.current = false;
      enterCard(cardRef.current);
    },
  });
  const choices = {
    update: recheckAsked && newVersion ? updateSentence : null,
    keepOld: recheckAsked && lookedAt ? keepOldVersion : null,
    pageChecked: pageCheck,
    useDocumentWording,
  };
  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  // "Open cited page" (a command) opens the Citation whose card shows.
  useEffect(() => {
    if (!cardShown) return;
    const handle = {
      open: () => openFromCardRef.current(),
      choices: () => choicesRef.current,
      here: () => hereRef.current,
    };
    citationHandle.current = handle;
    return () => {
      if (citationHandle.current === handle) citationHandle.current = null;
    };
  }, [cardShown]);

  // The User's own "Checked by me" (#1933): in a Note they can change, not in a footnote's text.
  const { records } = useContext(SignOffsContext);
  const personId = usePersonId();
  const versions = useDocumentVersions();
  const canSignOff = mindId !== null && editor.isEditable && !inFootnote;
  const at = getPos();
  const signOff =
    mindId !== null && at !== undefined
      ? citationSignOff(records, editor.state.doc, at, attributes, versions, personId)
      : null;
  const toggleSignOff = () => {
    const pos = getPos();
    const signer = currentSigner();
    if (pos !== undefined && signer) toggleCitationSignOff(editor, pos, signer);
  };

  const menuId = useId();
  const objectMenu = useObjectMenu({ kind: "citation", id: menuId });
  const canOpen = Boolean(state.documentId ?? attributes.documentId) && !onScreen;
  const here = {
    ...(state.reason !== "document-removed" &&
      canOpen && {
        "citation.open": () => openFromCardRef.current(),
      }),
    ...(choices.update && { "citation.update": choices.update }),
    ...(choices.keepOld && { "citation.keepOld": choices.keepOld }),
    ...(choices.pageChecked && { "citation.pageChecked": choices.pageChecked }),
    ...(canSignOff &&
      (checkedByMe(signOff)
        ? { "citation.signOffRemove": toggleSignOff }
        : { "citation.signOff": toggleSignOff })),
    // Not where the text can't be changed, such as an Answer in the assistant.
    ...(editor.isEditable && {
      "citation.remove": () => {
        dismiss();
        deleteNode();
      },
    }),
  };

  const hereRef = useRef(here);
  hereRef.current = here;

  // What the chip that stands for this Citation and its neighbours of one source and place draws.
  const markerCheck =
    state.check === "cant-check" && state.reason === "unsure-word" ? "not-found" : state.check;
  const hasFix = choices.update !== null;
  const lookKey = group?.key ?? null;
  const changed =
    recheckAsked && recheck !== null && recheck !== "failed" ? (recheck.changed ?? null) : null;
  useEffect(() => {
    if (lookKey === null) return;
    return showLook(editor.view, {
      key: lookKey,
      check: markerCheck,
      recheck: recheckAsked,
      badge: badgeText,
      quote: attributes.quote ?? "",
      pageFrom: attributes.pageFrom ?? null,
      pageTo: attributes.pageTo ?? null,
      changed: changed?.parts ?? null,
      here: () => hereRef.current,
      fix: hasFix
        ? { label: t("citation.update"), run: () => choicesRef.current.update?.() }
        : null,
    });
  }, [
    editor,
    lookKey,
    markerCheck,
    recheckAsked,
    badgeText,
    attributes.quote,
    attributes.pageFrom,
    attributes.pageTo,
    changed,
    hasFix,
    t,
  ]);
  const worst = many ? worstLook(groupLooks) : null;
  const shownCheck = worst?.check ?? state.check;
  const shownRecheck = worst ? worst.recheck : recheckAsked;
  const groupBadge = many ? groupBadgeText(groupLooks, worst, badge, t) : badgeText;
  /** A quote of the group pressed in its card: its page at its words, the card kept beside it. */
  const openMember = (member: CitationLook) => {
    recordStep();
    openGroup(true, member);
    if (!groupsMerged()) return;
    dismiss();
    const at = placeOf();
    if (mindId && at !== null) pinCitation(mindId, at);
  };

  // The number, the Document, where it points and the check: the marker only shows the number.
  const label = inFootnote
    ? t("citation.inFootnote.label", { document: pointsTo, badge: badgeText })
    : many
      ? t("citation.group.label", {
          number,
          count: groupLooks.length,
          document: pointsTo,
          badge: groupBadge,
        })
      : t("citation.label", { number, document: pointsTo, badge: badgeText });

  // In the Mind's citation style (#289): the first Citation of a cluster draws it whole.
  const inCluster = clusterPlaceOf(decorations);
  const styled = styledMarker(formatting, inCluster);
  const members = inCluster
    ? (citationClusters(editor.state)[inCluster.cluster]?.members ?? [])
    : [];
  /** The marker of the cluster's Citation that wrote `work`: this one's, or a neighbour's. */
  const markerOfWork = (work: number | null) =>
    inCluster === null || work === null || work === inCluster.member
      ? marker.current
      : memberMarker(editor.view.dom, inCluster.cluster, work);
  const pointAt = (target: HTMLElement | null) => {
    // A pointer the keyboard took the card from asks again only when it moves (#3102).
    if (target && !pointerMayAsk()) return;
    pointer.pointAt(target);
  };

  return (
    <NodeViewWrapper
      as="span"
      className="citation"
      data-testid="citation"
      data-check={state.check}
      data-reason={state.reason ?? undefined}
      data-number={number || undefined}
      data-styled={styled.kind === "numbered" ? undefined : styled.kind}
      contentEditable={false}
      {...objectMenu.rowProps}
    >
      <button
        ref={marker}
        type="button"
        data-testid="citation-chip"
        data-check={shownCheck}
        data-judging={judging || undefined}
        data-recheck={shownRecheck || undefined}
        data-number={number || undefined}
        data-quotes={many ? groupLooks.length : undefined}
        tabIndex={hidden ? -1 : undefined}
        aria-hidden={hidden || undefined}
        className={`citation-marker ${
          inFootnote
            ? "citation-marker--source"
            : styled.kind === "joined" || hidden
              ? "citation-marker--joined"
              : styled.kind === "runs"
                ? `citation-marker--styled ${styled.raised ? "citation-marker--raised" : ""}`
                : ""
        }`}
        aria-label={label}
        title={styled.kind === "runs" ? undefined : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="Space"
        // Keep the editor's selection and focus where they are. A Shift-press with something to
        // extend is the Note's, which extends the selection through the Citation before this
        // (ShiftClickSelection, #2279); a press it didn't take is kept here, as before.
        onMouseDown={(event) => {
          pressTaken.current = event.nativeEvent.defaultPrevented;
          if (pressTaken.current) {
            suppressPeekUntilLeave.current = true;
            pointer.pointAt(null);
            clearPeek();
            return;
          }
          event.preventDefault();
        }}
        // In a cluster, the pointer shows the card of the Citation whose words it is over.
        // While Shift is held over a selection (or right after a taken Shift-press, including
        // across a decoration-triggered node-view remount), the pointer is selecting text, not
        // asking to peek at the card (#3697).
        onPointerMove={(event) => {
          if (
            suppressPeekUntilLeave.current ||
            hasTakenMarkerPress(editor.view) ||
            (event.shiftKey && hasSelectionToExtend(editor.view))
          ) {
            return;
          }
          pointAt(markerOfWork(workAt(event.target, inCluster)));
        }}
        // The pointer can come back without moving: the card first placed before its font
        // loaded grows and moves up off it, which a Citation that only heard moves took as a leave.
        onPointerOver={(event) => {
          if (
            suppressPeekUntilLeave.current ||
            hasTakenMarkerPress(editor.view) ||
            (event.shiftKey && hasSelectionToExtend(editor.view))
          ) {
            return;
          }
          pointAt(markerOfWork(workAt(event.target, inCluster)));
        }}
        onPointerLeave={(event) => {
          suppressPeekUntilLeave.current = false;
          if (event.currentTarget.isConnected) clearTakenMarkerPress(editor.view);
          pointAt(null);
        }}
        // The keyboard's focus shows the card at once; going to another stop takes it away at once.
        onFocus={(event) => {
          enteredBySpace.current = false;
          if (isQuietFocus(event.currentTarget) || cameBack(event.nativeEvent)) return;
          if (event.currentTarget.matches(":focus-visible")) keyboardTakesOver(event.currentTarget);
          hold("focus", true, true);
        }}
        onBlur={(event) => {
          // A Space that found no card drawn goes in when one is drawn, not for a card that opens later.
          enterWhenDrawn.current = false;
          hold("focus", false, goingElsewhere(event.relatedTarget, cardRef.current));
        }}
        onKeyDown={enterCardFromMarker}
        onKeyUp={(event) => {
          if (isSpaceKey(event)) event.preventDefault();
        }}
        onClick={(event) => {
          // A Shift-press the editor took extended the selection, so it is not an activation of
          // the Citation even if Shift was released before mouseup or the node view remounted
          // (#3697); a key's click, or a press with nothing to extend, still is.
          const taken = pressTaken.current || hasTakenMarkerPress(editor.view);
          pressTaken.current = false;
          if (event.detail > 0 && taken) return;
          const target = markerOfWork(workAt(event.target, inCluster));
          if (target && target !== marker.current) target.click();
          else onClick();
        }}
      >
        {shownRecheck ? (
          <ClaimMarkIcon state="needs-recheck" className="citation-marker-icon" />
        ) : judging ? null : (
          <CheckMarkIcon
            ref={dot}
            // A scan's unsure word takes the grey "?" of a check that asks for a look (#535).
            check={worst?.check ?? markerCheck}
            className="citation-marker-icon"
          />
        )}
        {inFootnote ? (
          <span>{pointsTo}</span>
        ) : styled.kind === "runs" ? (
          <ClusterRuns
            runs={styled.runs}
            checks={members.map((member) =>
              member.attributes === attributes
                ? state.check
                : citationState(member.attributes, documents, kept, keptInside, screens).check,
            )}
          />
        ) : styled.kind === "joined" ? null : (
          // A Transcript's Citation shows the time it points at, "14:26", in Numbered (#136).
          <span data-testid="citation-chip-text">
            {styled.kind === "numbered" && isTranscriptLocation(location) && where
              ? where
              : number || "·"}
          </span>
        )}
      </button>
      <ObjectMenu
        target={{ kind: "citation", id: menuId }}
        label={t("citation.more")}
        here={here}
        className="citation-menu-anchor"
        tabIndex={-1}
      />
      {cardShown &&
        marker.current &&
        // In the body, not the editor: ProseMirror must not see the card's events.
        createPortal(
          <Popover
            anchor={marker.current}
            placement="top"
            onDismiss={dismiss}
            initialFocus={cardEntry}
            aria-label={label}
            data-testid="citation-card"
            data-check={state.check}
            onPointerEnter={() => {
              if (pointerMayAsk()) hold("card", true);
            }}
            // A pointer at rest in the card, which the keyboard took it from, holds it again by moving.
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
                goingElsewhere(event.relatedTarget, event.currentTarget, marker.current),
              );
            }}
            onKeyDown={(event) => {
              returnAtEnds(event, event.currentTarget, marker.current);
              // Esc goes back to the marker, which a second Esc closes the card from.
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              if (!enteredBySpace.current) return;
              event.preventDefault();
              marker.current?.focus();
            }}
          >
            {many ? (
              <CitationGroupCard
                card={cardRef}
                documentId={attributes.documentId ?? null}
                contentHash={attributes.contentHash ?? null}
                check={shownCheck}
                recheck={shownRecheck}
                badge={groupBadge}
                source={
                  started
                    ? `${citedName(shown, t, language)} · ${started}`
                    : citedName(shown, t, language)
                }
                looks={groupLooks}
                openLabel={t(`citation.open.${openKind(location)}`)}
                onOpenAll={() => openFromCard()}
                onOpenOne={openMember}
                note={noteOf(formatting, inCluster)}
                hint={<CardKeyHint shown={byKeyboard && !pinned && !inCard} />}
              />
            ) : onScreen ? (
              <ScreenCitationCard
                location={onScreen}
                state={state}
                badgeText={badgeText}
                menu={{ target: { kind: "citation", id: menuId }, here }}
              />
            ) : (
              <CitationCard
                card={cardRef}
                state={state}
                attributes={shown}
                recheck={recheck}
                recheckAsked={recheckAsked}
                badgeText={badgeText}
                started={started}
                onOpen={openFromCard}
                onUpdate={choices.update}
                onKeep={choices.keepOld}
                onPageChecked={choices.pageChecked}
                onUseDocumentWording={choices.useDocumentWording}
                otherCall={otherCall}
                checkAgainOf={
                  state.check === "not-checked" && state.reason !== "small-model" && !otherCall
                    ? judgedAnswer
                    : null
                }
                onRemove={
                  editor.isEditable
                    ? () => {
                        dismiss();
                        deleteNode();
                      }
                    : null
                }
                onRegenerate={() => {
                  dismiss();
                  if (regenerateHere) {
                    regenerateHere();
                    return;
                  }
                  const answer = answerAround(editor, getPos());
                  if (answer && mindId) {
                    void useAnswers
                      .getState()
                      .regenerate(mindId, answer.answerId, answer.questionId);
                  }
                }}
                inAnswer={
                  regenerateHere !== null ||
                  (mindId !== null && answerAround(editor, getPos()) !== null)
                }
                menu={{ target: { kind: "citation", id: menuId }, here }}
                note={noteOf(formatting, inCluster)}
                signOff={signOff}
                onSignOff={canSignOff ? toggleSignOff : null}
                hint={<CardKeyHint shown={byKeyboard && !pinned && !inCard} />}
              />
            )}
          </Popover>,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

/** How a Citation's marker reads in the Mind's citation style. */
type StyledMarker =
  /** IncarnaMind's numbered chip: Numbered, or the style's form until it is formatted. */
  | { kind: "numbered" }
  /**
   * The style's in-text form, drawn by the cluster's first Citation; `raised` when the style
   * raises all of it (GB/T 7714's "[1]"), which the chip then does instead of its text.
   */
  | { kind: "runs"; runs: FormattedCluster["runs"]; raised: boolean }
  /** A note style: the note's number among the Mind's footnotes (`CitationNumbers`). */
  | { kind: "note" }
  /** A later Citation of a cluster its first one draws: nothing of its own to show. */
  | { kind: "joined" };

/**
 * What a Citation's marker shows: the style's form once its cluster is formatted as it is now
 * (the answer may be for clusters that have changed since), IncarnaMind's number until then.
 */
function styledMarker(
  formatting: MindFormatting | undefined,
  place: ClusterPlace | null,
): StyledMarker {
  const formatted = formatting?.formatted;
  if (!formatting || !formatted || !place || formatted.form === "numbered") {
    return { kind: "numbered" };
  }
  if (formatted.style !== formatting.style) return { kind: "numbered" };
  const cluster = formatted.clusters[place.cluster];
  if (!cluster || formatting.signatures[place.cluster] !== place.signature) {
    return { kind: "numbered" };
  }
  if (place.member > 0) return { kind: "joined" };
  if (formatted.form === "note") return { kind: "note" };
  const raised =
    cluster.runs.length > 0 &&
    cluster.runs.every((run) => run.script === "sup" || run.text.trim() === "");
  return {
    kind: "runs",
    runs: raised ? cluster.runs.map(({ script: _, ...run }) => run) : cluster.runs,
    raised,
  };
}

/** In a note style, the note a Citation's cluster is written as, once it is formatted. */
function noteOf(
  formatting: MindFormatting | undefined,
  place: ClusterPlace | null,
): StyledRun[] | null {
  const formatted = formatting?.formatted;
  if (!formatted || !place || formatted.form !== "note") return null;
  if (formatting.signatures[place.cluster] !== place.signature) return null;
  return (formatted.clusters[place.cluster]?.runs ?? []).map(({ work: _, ...run }) => run);
}

/** Which of a cluster's works the element is part of; its own place for its affixes. */
function workAt(target: EventTarget | null, place: ClusterPlace | null): number | null {
  if (!place || !(target instanceof Element)) return null;
  const work = target.closest<HTMLElement>("[data-work]")?.dataset.work;
  return work === undefined ? place.member : Number(work);
}

/**
 * A cluster in the style's words, each work's words in its own Citation's colours and, when
 * its quote isn't found, with its mark (not found turns amber), and no links: a click here
 * opens the Citation, not an address.
 */
function ClusterRuns({
  runs,
  checks,
}: {
  runs: FormattedCluster["runs"];
  /** Each member's check, by its place in the cluster. */
  checks: readonly CitationCheck[];
}) {
  let marked: number | undefined;
  return runs.map(({ work, link: _, ...run }, index) => {
    const check = work === undefined ? undefined : checks[work];
    const first = work !== undefined && work !== marked;
    if (work !== undefined) marked = work;
    return (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity but their place.
        key={index}
        data-work={work}
        data-check={check}
        className="citation-run"
      >
        {first && check !== undefined && check !== "found" && (
          <CheckMarkIcon check={check} className="citation-run-icon" />
        )}
        <StyledRunView run={run} />
      </span>
    );
  });
}

/**
 * A Citation's card: the state line with its icon, the Document (for a web
 * page, its site and when it was fetched too), the quote washed in the
 * state's colour, what the state means (or why the quote wasn't found), and
 * what to do next (for a web page, also "Open the live page").
 */
function CitationCard({
  card,
  state,
  attributes,
  recheck,
  recheckAsked,
  badgeText,
  started,
  inAnswer,
  note,
  onOpen,
  onUpdate,
  onKeep,
  onPageChecked,
  onUseDocumentWording,
  otherCall,
  checkAgainOf,
  onRemove,
  onRegenerate,
  menu,
  signOff,
  onSignOff,
  hint,
}: {
  /** The card's own element, for Tab from the marker to reach its buttons. */
  card: RefObject<HTMLDivElement | null>;
  /** The key that goes into the card, the last thing in it (#3102). */
  hint: ReactNode;
  /** The User's own check of it (#1933), apart from IncarnaMind's. */
  signOff: SignOffNow | null;
  /** Null where it can't be marked, such as an Answer in the assistant. */
  onSignOff: (() => void) | null;
  /** The ⋯ at the card's end: the same menu as the right-click on the marker. */
  menu: { target: ObjectRef; here: CommandContext["here"] };
  state: CitationState;
  attributes: CitationAttributes;
  recheck: CitationRecheck | "failed" | null;
  recheckAsked: boolean;
  badgeText: string;
  /** When its call started, beside its name (`CallStartsContext`, `useTranscriptStart`). */
  started: string | null;
  inAnswer: boolean;
  /** In a note style, the note the Citation is written in, as an export will write it. */
  note: readonly StyledRun[] | null;
  onOpen(withQuote: boolean): void;
  /** Null where it isn't offered; with either, the card offers them in place of Open. */
  onUpdate: (() => void) | null;
  onKeep: (() => void) | null;
  /** Matches the page: null where the User can't check it, such as an Answer in the assistant (#535). */
  onPageChecked: (() => void) | null;
  /** Use the Document's wording: null where the quote differs in more than its marks, or can't be changed. */
  onUseDocumentWording: (() => void) | null;
  /** Left unchecked as another call's, which a help reply's check never reads (#3005). */
  otherCall: boolean;
  /** An Answer's Citation not checked: the Answer whose sentences Check again judges (#2311). */
  checkAgainOf: { id: string; conversationId: string } | null;
  /** Null where the text can't be changed, such as an Answer in the assistant. */
  onRemove: (() => void) | null;
  onRegenerate(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const gap = useGap();
  const live = useAppStore((store) => store.documents.find((each) => each.id === state.documentId));
  const outside = (live?.citedBy ?? null) !== null;
  const web = live?.web ?? null;
  const place = useDocumentPlace(state.documentId ?? null);
  const location = citationLocation(attributes);
  const lives = live ? [live] : null;
  const where = location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(attributes, lives),
        quote: attributes.quote,
      })
    : null;
  const withPdfPage = location ? formatLocationWithPdf(location, t) : null;
  const opens = web ? "web" : openKind(location);
  const name = nameWithPlace(citedName(attributes, t, language), place);
  // When the version it quotes was fetched: an older one's, if the page changed since.
  const fetchedAt =
    web?.versions.find((each) => each.contentHash === attributes.contentHash)?.fetchedAt ??
    web?.fetchedAt;
  const checked = state.check === "found" || state.check === "not-found";
  // A scan's unsure word: the page is shown with the quote, so the User can check it (#535).
  const showsQuote = quoteWashedOnOpen(state);
  // A scan's quote says the Document is a scan, and the page the User should look at (#535).
  const scanWhere =
    state.reason === "unsure-word" && where
      ? t("citation.where.scan", { document: name, location: where })
      : null;
  // Once checked, the state line names the place, or the Document if it names none; a page line
  // under the name says the place, so the name stands alone.
  const named =
    scanWhere ??
    (checked || withPdfPage
      ? where || place
        ? name
        : null
      : where
        ? citationSource(attributes, t, language, lives).text
        : name);
  const source = named && started ? `${named} · ${started}` : named;
  const limit = useJudgementLimit();
  const modelNames = useModelNames();
  const judgedAnswer = useContext(JudgedAnswerContext);
  const judgedBy = judgedAnswer?.model
    ? modelNames(judgedAnswer.model.modelId, judgedAnswer.model.providerId).name
    : null;
  const limited = limitReason(t, state.reason, limit, judgedBy);
  // Another call's quote is left out whatever a limit or the model allows: that is its reason.
  const reason =
    state.check === "checking"
      ? t("citation.reason.checking")
      : otherCall
        ? t("citation.reason.other-call")
        : (limited ??
          (state.reason === "small-model"
            ? t("citation.reason.small-model")
            : state.check === "not-checked"
              ? t("citation.reason.notChecked")
              : state.reason === "unsure-word"
                ? // The line under it says which words may be misread.
                  null
                : state.reason === "document-removed" && attributes.yourNoteAt
                  ? t("citation.reason.source-removed")
                  : state.reason
                    ? t(`citation.reason.${state.reason}`)
                    : null));
  const removed = state.reason === "document-removed";
  const quotedWords = state.check === "not-found" && parseQuotedWords(attributes.quotedWords);
  const runOn = quotedWordsRunOnTo(attributes.quotedWords);
  const quotedName = quotedNameOf(attributes.quotedWords);
  const scanned = useScannedQuote(attributes);
  const scannedText = useScannedText(state.reason === "unsure-word" ? state.documentId : null);
  const quote = useReadableQuote(attributes);
  const said = useQuoteLook(
    attributes,
    recheck,
    useContext(MindIdContext),
    useContext(ConversationIdContext),
  );
  const { note: changed, on } = changedSourceLines(
    state.changedAfterCited,
    attributes,
    said,
    live,
    language,
    t,
  );
  const words = recheck !== null && recheck !== "failed" ? (recheck.changed ?? null) : null;
  // A saved page says it was fetched again, with the day; any other Document says when it changed.
  const changedOn = web ? (changed?.notice ?? null) : on;
  return (
    <div
      ref={card}
      className={`citation-card citation-card--${state.check}`}
      contentEditable={false}
    >
      <div data-testid="citation-card-head" className="citation-card-head">
        <p
          data-testid="citation-badge"
          data-check={state.check}
          data-recheck={recheckAsked || undefined}
          className="citation-badge"
        >
          {recheckAsked ? (
            <ClaimMarkIcon state="needs-recheck" className="citation-badge-icon" />
          ) : (
            // A scan's unsure word takes the grey "?" of a check that asks for a look (#535).
            <CheckStateIcon
              check={
                state.check === "cant-check" && state.reason === "unsure-word"
                  ? "not-found"
                  : state.check
              }
              className="citation-badge-icon"
            />
          )}
          <span>{badgeText}</span>
        </p>
        {source && (
          <p
            data-testid="citation-source"
            title={source}
            // A scan's name and place wrap: the place must show, whatever the name's length (#535).
            className={`citation-card-source${scanWhere ? " citation-card-source--scan" : ""}${started ? " citation-card-source--call" : ""}`}
          >
            {source}
          </p>
        )}
        {attributes.yourNoteAt && (
          <p data-testid="citation-own-record" className="citation-card-note">
            {t("citation.ownRecord")}
          </p>
        )}
        {outside && (
          <p data-testid="citation-outside" className="citation-card-note">
            {t("citation.outsideLibrary")}
          </p>
        )}
        {attributes.foundByCheck && (
          <p data-testid="citation-found-by-check" className="citation-card-note">
            {t("citation.foundByCheck")}
          </p>
        )}
        {state.keptInside && (
          <p data-testid="citation-kept-inside" className="citation-card-source">
            {t("citation.reason.kept-inside", { folder: state.keptInside })}
          </p>
        )}
        {withPdfPage && (
          <p data-testid="citation-pdf-page" className="citation-card-source">
            {withPdfPage}
          </p>
        )}
        {scanned && <ScanLine scanned={scanned} />}
        {web && fetchedAt && (
          <p data-testid="citation-web-source" className="citation-card-source">
            {web.siteName} · {t("webPages.fetched", { date: pageDate(fetchedAt, language) })}
          </p>
        )}
        {changedOn && (
          <p data-testid="citation-changed-date" className="citation-card-note">
            {changedOn}
          </p>
        )}
      </div>
      {attributes.quote && state.check !== "not-found" && !words && (
        <figure className="citation-card-quote">
          <figcaption className="sr-only">{t("citation.quote")}</figcaption>
          <blockquote>
            <span className="citation-card-wash">
              <QuoteWithUnsureWords
                quote={quote}
                unsure={scanned?.unsure ?? attributes.unsure ?? []}
              />
            </span>
          </blockquote>
        </figure>
      )}
      {state.reason === "unsure-word" && (
        <ScanPagePicture attributes={attributes} scanned={scannedText} />
      )}
      {state.check === "not-found" && (
        <>
          <CitationQuotedWords attributes={attributes} />
          {onUseDocumentWording && (
            // Under the two texts, beside what differs: the one fix for a quote whose marks alone are the Answer's.
            <div className="citation-card-actions">
              <button
                type="button"
                data-testid="citation-use-document-wording"
                className="citation-card-action"
                onClick={onUseDocumentWording}
              >
                {t("citation.useDocumentWording")}
              </button>
            </div>
          )}
        </>
      )}
      {changed && (
        <div data-testid="citation-changed" className="citation-card-changed">
          {words ? (
            <ChangedWords words={words} />
          ) : (
            <>
              {!web && <p className="citation-card-note">{changed.notice}</p>}
              {changed.quote && (
                <p data-testid="citation-changed-quote" className="citation-card-note">
                  {changed.quote}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {attributes.verdict && (
        <p data-testid="citation-verdict" className="citation-card-verdict">
          {attributes.verdict}
        </p>
      )}
      {note && (
        <p data-testid="citation-styled-note" className="citation-card-styled">
          <span className="citation-card-styled-label">{t("citation.note")}</span>
          {gap(t("citation.note"), runsText(note))}
          <StyledRuns runs={note} />
        </p>
      )}
      {reason && (
        <p data-testid="citation-reason" className="citation-card-note">
          {reason}
        </p>
      )}
      {quotedWords && <p className="citation-card-note">{t("citation.quoted.why")}</p>}
      {runOn && state.check === "found" && (
        <p data-testid="citation-quoted-run-on" className="citation-card-note">
          {t("citation.quotedWordsRunOn", { place: formatLocation(runOn, t) })}
        </p>
      )}
      {quotedName && (
        <p data-testid="citation-quoted-name" className="citation-card-note">
          {t("citation.quotedName")}
        </p>
      )}
      {state.pageChecked && (
        <p data-testid="citation-page-checked" className="citation-card-note">
          {t("citation.pageChecked.done")}
        </p>
      )}
      {state.check === "found" && !recheckAsked && (
        <p className="citation-card-note">{t("citation.meaning")}</p>
      )}
      <SignOffLine now={signOff} />
      <div className="citation-card-actions">
        {onUpdate && (
          <button
            type="button"
            data-testid="citation-update"
            className="citation-card-action citation-card-action--primary"
            onClick={onUpdate}
          >
            {t("citation.update")}
          </button>
        )}
        {checkAgainOf && (
          <CheckTheRest
            answer={checkAgainOf}
            label={t("claim.checkAgain")}
            testId="citation-check-again"
            action={(action) => (
              <button
                type="button"
                data-testid={action.testId}
                className="citation-card-action citation-card-action--primary"
                onClick={action.onClick}
              >
                {action.label}
              </button>
            )}
          />
        )}
        {onKeep && (
          <button
            type="button"
            data-testid="citation-keep-old"
            className="citation-card-action"
            onClick={onKeep}
          >
            {t("citation.keepOld")}
          </button>
        )}
        {onPageChecked && (
          <button
            type="button"
            data-testid="citation-matches-page"
            className="citation-card-action citation-card-action--primary"
            onClick={onPageChecked}
          >
            {t("citation.pageChecked")}
          </button>
        )}
        {state.check === "not-found" ? (
          <>
            {Boolean(state.documentId ?? attributes.documentId) && (
              <button
                type="button"
                data-testid="citation-open-anyway"
                className="citation-card-action citation-card-action--primary"
                // With the quote: the viewer washes it amber wherever it does find it.
                onClick={() => onOpen(true)}
              >
                {t(`citation.openAnyway.${opens}`)}
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                data-testid="citation-remove"
                className="citation-card-action"
                onClick={onRemove}
              >
                {t("citation.remove")}
              </button>
            )}
            {inAnswer && (
              <button
                type="button"
                data-testid="citation-regenerate"
                className="citation-card-action"
                onClick={onRegenerate}
              >
                {t("citation.regenerate")}
              </button>
            )}
          </>
        ) : onUpdate || onKeep || !(state.documentId ?? attributes.documentId) ? null : (
          <button
            type="button"
            data-testid="citation-open"
            className={`citation-card-action${checkAgainOf || onPageChecked ? "" : " citation-card-action--primary"}`}
            // A deleted Document's view shows the quote it kept.
            onClick={() => onOpen(removed || showsQuote)}
          >
            {t(removed ? "citation.open.removed" : `citation.open.${opens}`)}
          </button>
        )}
        {onSignOff && (
          <SignOffToggle now={signOff} onToggle={onSignOff} className="citation-card-action" />
        )}
        <ObjectMenu
          target={menu.target}
          label={t("citation.more")}
          here={menu.here}
          className="citation-card-action ml-auto"
        />
        {web && state.documentId && (
          <button
            type="button"
            data-testid="citation-open-live"
            title={web.address}
            className="citation-card-action"
            onClick={() => {
              if (!state.documentId) return;
              const focus = { kind: "document" as const, id: state.documentId };
              commands
                .run("document.openLivePage", { selection: [], focus, surface: "mind" })
                .catch(useAppStore.getState().reportError);
            }}
          >
            {t("webPages.openLive")}
          </button>
        )}
      </div>
      {hint}
    </div>
  );
}

function ChangedWords({ words }: { words: ChangedQuote }) {
  const t = useT();
  return (
    <>
      <p className="citation-card-note">{t("citation.changed.words")}</p>
      <figure className="citation-card-quote">
        <blockquote data-testid="citation-changed-words" className="citation-card-changed-words">
          {words.parts.map((part, index) => {
            // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their place.
            if (part.kind === "removed") return <del key={index}>{part.text}</del>;
            // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their place.
            if (part.kind === "added") return <ins key={index}>{part.text}</ins>;
            // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their place.
            return <span key={index}>{part.text}</span>;
          })}
        </blockquote>
      </figure>
    </>
  );
}
