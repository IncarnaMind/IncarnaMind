import { flip, offset, shift, size } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type * as Y from "yjs";
import { useAskedAgent } from "../askedAgent";
import { askedRunOf, checkCardOpensItself } from "../askedInConversation";
import { useNoModel } from "../askYourAi";
import { useCheckDecision } from "../checkDecision";
import { dismissCheckProblem, setCheckCardOpen, useChecks } from "../checks";
import { useTabPlace } from "../components/tabs/tabItems";
import { buttonStyle } from "../components/ui";
import { useScrollFade } from "../components/useScrollFade";
import { useContradictions } from "../contradictions";
import { correctableCount, correctContradictions } from "../correctionFixes";
import { useEdits } from "../editWithAi";
import { fixableClaims, fixSentences } from "../fixSentence";
import { useLanguage, useT } from "../i18n";
import { pressCheck, stopItemCheck } from "../itemCheck";
import { frontTabOfMind } from "../layoutSlice";
import { useMeetingOf } from "../meetings";
import {
  cardClosed,
  type Planned,
  startCheckAsking,
  useMindCheck,
  useMindCheckRun,
} from "../mindCheck";
import { noteStateOf } from "../noteState";
import { isGoing, useNoteAsks } from "../ownAiInNote";
import { useAppStore } from "../store";
import { useCheckUnread } from "../unreadFiles";
import { useGroupsMerged } from "../useWindowWidth";
import { useWatchAddedDocuments } from "./AddedDocumentsLine";
import { AskAgentAllButton, useAskAll } from "./AskAgentAll";
import { CheckButton } from "./CheckButton";
import { CheckFasterLine } from "./CheckFasterLine";
import { ContradictionAsk, ContradictionLine } from "./ContradictionLine";
import { useCheckThisMindPlan } from "./changedSentences";
import {
  type CheckButtonView,
  checkButtonOf,
  isStaleNotReadyProblem,
  nothingToCheckView,
} from "./checkButtonState";
import {
  CARD_MARGIN,
  firstHeightOf,
  isBelowOf,
  nothingLanded,
  SETTLE_AT_MOST_MS,
  SETTLE_MS,
} from "./checkCardHold";
import { cardStageOf, wholeCheckStands } from "./checkCardStage";
import { useCardPlace } from "./checkPlace";
import { EveryResultSwitch } from "./EveryResultSwitch";
import { MindCheckAsk, MindUnchanged, useRunningCheck } from "./MindCheckLine";
import { HealthCard, useHealth } from "./NoteHealth";
import { Popover } from "./Popover";
import { pendingIn } from "./proposalReview";
import { useEveryCheckResult } from "./useEveryCheckResult";
import { useVerification } from "./useVerification";

/**
 * Whether a run ended since the User last typed: on while `busy`, and from the render it ends in
 * until they next type; changes from the core, such as the marks it writes, don't count.
 */
function useJustChecked(editor: Editor, busy: boolean): boolean {
  const [last, setLast] = useState(busy);
  const [ended, setEnded] = useState(false);
  if (busy !== last) {
    setLast(busy);
    setEnded(!busy);
  }
  useEffect(() => {
    if (!ended) return;
    const typed = ({ transaction }: { transaction: Editor["state"]["tr"] }) => {
      if (transaction.docChanged && !transaction.getMeta(ySyncPluginKey)?.isChangeOrigin) {
        setEnded(false);
      }
    };
    editor.on("transaction", typed);
    return () => {
      editor.off("transaction", typed);
    };
  }, [editor, ended]);
  return ended;
}

/**
 * The Note's check (#3794): its Check button in the Note's row of controls, which checks in one
 * press while sentences wait for the Note's first whole check, says how far a run has got, with
 * Stop, and then what the check found, opening the Checks card of results (#3840). The card also
 * opens from ⌘K, and by itself for a question before a paid run or a problem with a check the
 * User started.
 */
export function CheckBadge(props: { editor: Editor; doc: Y.Doc; mindId: string }) {
  return <MindBadge {...props} />;
}

/** The Note's health as Home counts it, with the sentences its last check left out. */
function useMindHealth(editor: Editor, doc: Y.Doc, running: boolean) {
  const checkedAll = useMindCheckRun(doc);
  const skippedKeys = checkedAll?.skipped.join(" ") ?? "";
  const skipped = useMemo(() => new Set(skippedKeys.split(" ").filter(Boolean)), [skippedKeys]);
  const unexaminedKeys = checkedAll?.unexamined.join(" ") ?? "";
  const unexamined = useMemo(
    () => new Set(unexaminedKeys.split(" ").filter(Boolean)),
    [unexaminedKeys],
  );
  const uncheckedKeys = checkedAll?.unchecked?.join(" ") ?? "";
  const unchecked = useMemo(
    () => new Set(uncheckedKeys.split(" ").filter(Boolean)),
    [uncheckedKeys],
  );
  const uncheckedBlockIds = checkedAll?.uncheckedBlocks?.join("\0") ?? "";
  const uncheckedBlocks = useMemo(
    () => new Set(uncheckedBlockIds.split("\0").filter(Boolean)),
    [uncheckedBlockIds],
  );
  return {
    checkedAll,
    ...useHealth(editor, skipped, unexamined, unchecked, uncheckedBlocks, doc, running),
  };
}

function MindBadge({ editor, doc, mindId }: { editor: Editor; doc: Y.Doc; mindId: string }) {
  const t = useT();
  const language = useLanguage();
  const meeting = useMeetingOf(mindId);
  const verification = useVerification(doc);
  const running = useChecks((state) => state.running[mindId]);
  const run = useRunningCheck(editor, mindId);
  // The User's own AI asked to check the Note: the button says how that goes until its marks land (#3587).
  const asked = useAskedAgent({ kind: "check", mindId });
  const backgroundRun = asked?.asked.background === true && asked.asked.state === "working";
  const writing = useNoteAsks(
    (state) =>
      Object.values(state.byConversation).some((ask) => ask.mindId === mindId && isGoing(ask)) ||
      Object.values(state.pendingByPairing).some((ask) => ask.mindId === mindId && isGoing(ask)),
  );
  // Counted again as the AI's marks or writes land, so the button reflects the Note at once.
  const { checkedAll, health, counted } = useMindHealth(
    editor,
    doc,
    running !== undefined || asked !== null || writing,
  );
  const everyResult = useEveryCheckResult(doc);
  const unread = useCheckUnread(editor, doc);
  const narrowUnread = useCheckUnread(editor, doc, { narrowerThanAll: true });
  useWatchAddedDocuments(editor, mindId);
  const justChecked = useJustChecked(editor, running !== undefined || backgroundRun);
  const chatReadiness = useAppStore((state) => state.chatReadiness);
  const problemState = useChecks((state) => state.problems[mindId]);
  const staleNotReady = isStaleNotReadyProblem(problemState, chatReadiness);
  useEffect(() => {
    if (staleNotReady) dismissCheckProblem(mindId);
  }, [mindId, staleNotReady]);
  const problem = problemState !== undefined && !staleNotReady;
  const askingMind = useMindCheck((state) => state.asking[mindId] !== undefined);
  const askingContradictions = useContradictions((state) => state.asking[mindId] !== undefined);
  const place = useCardPlace(mindId);
  const open = useChecks((state) => state.cardOpen[place] === true);
  // Planned only while the card is open: it says when nothing changed since the last check.
  const planned = useCheckThisMindPlan(doc, mindId, running !== undefined || !open);
  const state = noteStateOf(health, unread.length, narrowUnread.length);
  // Read with the button, not with the card: the card keeps the height it opens with.
  const checkDecision = useCheckDecision();
  // A run on the User's own AI that ends in a failure says why in the card, as a problem does.
  const askedFailed = asked?.asked.state === "failed";
  const waiting = askingMind || askingContradictions || problem || askedFailed;
  const progress = run
    ? { words: run.words, done: run.done, total: run.total, short: run.short }
    : backgroundRun && asked
      ? askedRunOf(asked, asked.words, t)
      : null;
  const wholeCheck = wholeCheckStands(checkedAll, health);
  const waitingChanges = useEditorState({
    editor,
    selector: ({ editor: current }) => pendingIn(current.state).length,
  });
  const checkedNoClaims =
    state === null &&
    waitingChanges === 0 &&
    health.skipped > 0 &&
    checkedAll !== null &&
    checkedAll.stop === null;
  const stage =
    cardStageOf({
      progress,
      state,
      wholeCheck,
      health,
      problem: problem || askedFailed,
    }) ?? (checkedNoClaims ? { kind: "done" as const, at: checkedAll.at } : null);
  const shownAsked = asked !== null && !backgroundRun;
  const checkFailed =
    problemState !== undefined &&
    !staleNotReady &&
    (problemState.kind === "failed" || problemState.kind === "find-failed");
  const baseView = checkButtonOf(
    {
      state,
      running: progress,
      asked: shownAsked ? { short: asked.short, words: asked.words, failed: askedFailed } : null,
      failed: checkFailed ? t("checks.problem.failed") : null,
      waiting,
      justChecked,
      wholeCheck,
    },
    t,
    language,
  );
  const view: CheckButtonView =
    baseView ??
    (waitingChanges > 0
      ? {
          kind: "said",
          words: t("mindCheck.command"),
          count: null,
          short: null,
          title: t(waitingChanges === 1 ? "checks.decideWaiting.one" : "checks.decideWaiting"),
          tone: "neutral",
          mark: "check",
          fresh: false,
          widest: t("checkButton.checking.uncounted"),
        }
      : checkedNoClaims
        ? {
            kind: "checked",
            words: t("health.state.checked.noTime"),
            count: null,
            short: null,
            title: t("checks.problem.no-claims"),
            tone: "neutral",
            mark: "notChecked",
            fresh: justChecked,
            widest: t("checkButton.checking.uncounted"),
          }
        : nothingToCheckView(
            t,
            t(
              meeting?.kind === "meeting"
                ? "checkButton.meetingEmpty"
                : "checkButton.nothingToCheck",
            ),
          ));
  // Once the Note's check is done its card offers to check again, quietly: the new and edited
  // sentences when there are any. A question, a problem's line or the User's own AI's line holds
  // the next step instead.
  const again =
    (stage?.kind === "done" || stage?.kind === "clean") && !shownAsked && !problem && state !== null
      ? state.notChecked
      : null;
  const checkNote = () =>
    void (verification ? pressCheck({ kind: "note", mindId }) : startCheckAsking(mindId));
  return (
    <BadgeFrame
      mindId={mindId}
      view={view}
      counted={counted}
      ask={checkCardOpensItself({
        asking: askingMind || askingContradictions,
        problem,
        failed: askedFailed ? asked.asked : null,
      })}
      // A problem lands in a card that opened with less, as a Check pressed with it open leaves
      // one: the card takes its height again then, so the line is not left below its fold (#3533).
      // So does the end of a check pressed with the card open: its rows have all landed (#4292).
      holdKey={
        problem
          ? "problem"
          : shownAsked
            ? "asked"
            : stage?.kind === "done" || stage?.kind === "clean"
              ? "ended"
              : "plain"
      }
      onCheck={checkNote}
      onStop={running || backgroundRun ? () => void stopItemCheck({ kind: "note", mindId }) : null}
      actions={
        <CheckActions
          editor={editor}
          doc={doc}
          mindId={mindId}
          askingMind={askingMind}
          planned={planned}
          again={again}
          onCheckAgain={checkNote}
        />
      }
    >
      <HealthCard
        editor={editor}
        doc={doc}
        mindId={mindId}
        health={health}
        state={state}
        stage={stage}
      />
      <ContradictionLine doc={doc} mindId={mindId} />
      <CheckFasterLine status={checkDecision} />
      {/* Off while a run goes: the card says how far it has got and what it found (#3840). */}
      {editor.isEditable &&
        progress === null &&
        (everyResult ||
          health.supported > 0 ||
          health.ownViews.length > 0 ||
          health.notYetCited.length > 0) && (
          <EveryResultSwitch source={doc} testId="checks-every-result" />
        )}
    </BadgeFrame>
  );
}

/**
 * The card's foot, which the held, scrolling body never hides: the question before a paid run,
 * the line that says nothing changed since the last check, the one press that fixes what the
 * check found, and the quiet Check again. The first Check is the Note's button (#3794), and so is
 * the Stop of a run: while one goes the fixes wait where they are and nothing else is offered
 * (#3840).
 */
export function CheckActions({
  editor,
  doc,
  mindId,
  askingMind,
  planned,
  again,
  onCheckAgain = () => void startCheckAsking(mindId),
}: {
  editor: Editor;
  doc: Y.Doc;
  mindId: string;
  askingMind: boolean;
  planned: Planned | null;
  /**
   * What the quiet press checks once the Note's check is done: null, nothing offered; 0, whatever
   * changed; else the sentences new or edited since.
   */
  again: number | null;
  onCheckAgain?: () => void;
}) {
  const t = useT();
  const running = useChecks((state) => state.running[mindId] !== undefined);
  const editing = useEdits((state) => state.pending[mindId] !== undefined);
  const askingContradictions = useContradictions((state) => state.asking[mindId] !== undefined);
  const unchanged = useMindCheck((state) => state.unchanged[mindId]);
  const place = useCardPlace(mindId);
  const language = useLanguage();
  // A run in the background on the User's own AI leaves the foot empty, as a run on a model does.
  const askedNow = useAskedAgent({ kind: "check", mindId });
  const backgroundRun = askedNow?.asked.background === true && askedNow.asked.state === "working";
  const correctable = useEditorState({
    editor,
    selector: ({ editor: current }) => correctableCount(current),
  });
  const fixable = useEditorState({
    editor,
    selector: ({ editor: current }) => fixableClaims(current).length,
  });
  const askAll = useAskAll(editor, mindId, true);
  const noModel = useNoModel();
  // A model fixes the sentences; with none, Change to corrects them, or the User's own AI does (#3383).
  const fixes = noModel ? correctable : fixable;
  const askLeads = askAll !== null && noModel && correctable === 0;
  // While the card's line offers to install or connect an AI, that is its lead (#3794).
  const connectLeads = useChecks((state) => state.problems[mindId]?.kind === "not-ready");
  if (askingMind)
    return (
      <CardFoot>
        <MindCheckAsk mindId={mindId} />
      </CardFoot>
    );
  if (askingContradictions)
    return (
      <CardFoot>
        <ContradictionAsk doc={doc} mindId={mindId} />
      </CardFoot>
    );
  if (backgroundRun) return null;
  const busy = running;
  const unchangedShown = !busy && unchanged === true && planned?.plan.kind === "unchanged";
  const offer = busy || unchangedShown ? null : again;
  // A foot with nothing in it would be an empty band under the card's line (#3756).
  if (fixes === 0 && !askAll && !unchangedShown && offer === null) return null;
  return (
    <CardFoot>
      {unchangedShown && <MindUnchanged mindId={mindId} />}
      {(fixes > 0 || askAll || offer !== null) && (
        <div className="check-card-actions">
          {noModel && fixes > 0 && (
            <button
              type="button"
              data-testid="badge-correct-contradictions"
              disabled={busy || editing}
              className={buttonStyle(connectLeads ? "secondary" : "primary", "sm")}
              onClick={() => {
                if (correctContradictions(editor, mindId, doc) === 0) return;
                setCheckCardOpen(place, false);
                requestAnimationFrame(() => {
                  if (!editor.isDestroyed) editor.view.focus();
                });
              }}
            >
              {t("claim.correction.badge", {
                count: new Intl.NumberFormat(language).format(correctable),
              })}
            </button>
          )}
          {!noModel && fixes > 0 && (
            <button
              type="button"
              data-testid="badge-fix-sentences"
              disabled={busy || editing}
              className={buttonStyle("primary", "sm")}
              onClick={() => {
                setCheckCardOpen(place, false);
                void fixSentences(editor, mindId, doc);
              }}
            >
              {t("claim.fix.badge", { count: new Intl.NumberFormat(language).format(fixable) })}
            </button>
          )}
          {askAll && (
            <AskAgentAllButton
              editor={editor}
              mindId={mindId}
              ask={askAll}
              primary={askLeads}
              disabled={busy || editing}
              onAsked={() => setCheckCardOpen(place, false)}
            />
          )}
          {offer !== null && (
            <button
              type="button"
              data-testid="check-card-again"
              className="check-card-again"
              onClick={onCheckAgain}
            >
              {offer === 0
                ? t("claim.checkAgain")
                : t(offer === 1 ? "checks.checkNew.one" : "checks.checkNew", {
                    count: new Intl.NumberFormat(language).format(offer),
                  })}
            </button>
          )}
        </div>
      )}
    </CardFoot>
  );
}

/** The card's foot under its scrolling body, drawn only when something stands in it. */
function CardFoot({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="check-card-sep" />
      <div data-testid="check-card-foot" className="check-card-end">
        {children}
      </div>
    </>
  );
}

/** Whether the Note has a tab anywhere: false once its tab closed, true while another tab is in front. */
function noteHasTab(mindId: string): boolean {
  return (
    useAppStore
      .getState()
      .layout?.groups.some((group) =>
        group.tabs.some((tab) => tab.item.kind === "mind" && tab.item.mindId === mindId),
      ) ?? false
  );
}

/**
 * The Check button and its card. The card opens by itself when `ask` turns on: a question before
 * a paid run, or a problem with a check the User started. With no button, an empty anchor in its
 * place keeps the card where it opens. Pressed on the line above the Note's input, the card opens
 * from there instead.
 */
function BadgeFrame({
  mindId,
  view,
  counted,
  ask,
  holdKey,
  onCheck,
  onStop,
  foot,
  actions,
  children,
}: {
  mindId: string;
  view: CheckButtonView | null;
  /** Whether the Note's health the card counts is counted from the Note as it is now. */
  counted(): boolean;
  ask: boolean;
  /** When it changes, the card takes the height of what is in it now, as at its first paint. */
  holdKey?: string;
  /** The press while sentences wait: the Note's one Check. */
  onCheck(): void;
  /** Null for what runs elsewhere, such as the User's own AI asked by its link: nothing here can stop it. */
  onStop: (() => void) | null;
  foot?: ReactNode;
  /** The card's foot, which the held, scrolling body never hides. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const place = useCardPlace(mindId);
  const tab = useTabPlace()?.tabId;
  const merged = useGroupsMerged();
  // A Mind beside itself asks in one card: where the User is.
  const front = useAppStore(
    (state) => tab === undefined || frontTabOfMind(state.layout, mindId, merged)?.id === tab,
  );
  const open = useChecks((state) => state.cardOpen[place] === true);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // From the button at the Note's top right (#3677) the card opens down, hanging from its top
  // edge. Only read while the card is open so background updates never force layout (#3943).
  const fromTop =
    open && anchor !== null && anchor.getBoundingClientRect().top < window.innerHeight / 2;
  // The card takes its first paint's height, so what lands later never moves what is above it;
  // content beyond that room scrolls, and the next open fits the result (#2313).
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const heldFor = useRef(holdKey);
  useLayoutEffect(() => {
    if (heldFor.current === holdKey) return;
    heldFor.current = holdKey;
    setHeldHeight(null);
  }, [holdKey]);
  useLayoutEffect(() => {
    if (!open) {
      setHeldHeight(null);
      return;
    }
    if (heldHeight !== null) return;
    const element = body.current;
    if (!element) return;
    if (!nothingLanded(element)) {
      setHeldHeight(element.offsetHeight);
      return;
    }
    // A card that opened with nothing in it has nothing to move: what lands in it sets its height,
    // once, when it has stopped landing (#2313). Hanging from its foot it keeps the body it had at
    // once, so what lands never covers what it hangs from; opening down from the button at the
    // Note's top right (#3677), its foot goes down instead.
    const content = element.firstElementChild;
    if (!content || !anchor) return;
    const rest = element.offsetHeight;
    const card = element.closest(".check-card");
    let settle: number | undefined;
    let first: number | undefined;
    const holdNow = () => {
      watching.disconnect();
      counting.disconnect();
      window.clearTimeout(settle);
      setHeldHeight(firstHeightOf(element, anchor, rest, fromTop));
    };
    // What landed is known once the Note's health is counted from the change that brought it: a
    // line worked out at once lands before the rows that count brings, a moment later (#3765).
    const hold = () => {
      const left = SETTLE_AT_MOST_MS - (performance.now() - (first ?? 0));
      if (counted() || left <= 0) holdNow();
      else settle = window.setTimeout(hold, Math.min(SETTLE_MS, left));
    };
    // The User's pointer or focus in the card ends the wait: nothing is to move under their hand.
    const touched = () => {
      if (!nothingLanded(element)) holdNow();
    };
    const landed = () => {
      if (nothingLanded(element)) return;
      if (!fromTop && isBelowOf(element, anchor)) {
        watching.disconnect();
        counting.disconnect();
        flushSync(() => setHeldHeight(rest));
        return;
      }
      const now = performance.now();
      first ??= now;
      window.clearTimeout(settle);
      settle = window.setTimeout(hold, Math.min(SETTLE_MS, SETTLE_AT_MOST_MS - (now - first)));
    };
    const watching = new ResizeObserver(landed);
    // A line's count may land without changing its height: it has landed all the same.
    const counting = new MutationObserver(landed);
    card?.addEventListener("pointerenter", touched);
    card?.addEventListener("focusin", touched);
    watching.observe(content);
    counting.observe(content, { subtree: true, attributeFilter: ["aria-busy"] });
    return () => {
      watching.disconnect();
      counting.disconnect();
      window.clearTimeout(settle);
      card?.removeEventListener("pointerenter", touched);
      card?.removeEventListener("focusin", touched);
    };
  }, [open, heldHeight, anchor, fromTop, counted]);
  useScrollFade(body, open && anchor !== null);
  useEffect(() => {
    if (ask && front) setCheckCardOpen(place, true);
  }, [ask, front, place]);
  useEffect(
    () => () => {
      setCheckCardOpen(place, false);
      // A tab that only stopped showing keeps its question; its Note closed takes it away.
      if (!noteHasTab(mindId)) cardClosed(mindId, "note");
    },
    [place, mindId],
  );
  const close = (how: "escape" | "outside") => {
    // Closed from inside, the card would leave the focus nowhere: it goes back to the button.
    if (how === "escape" && document.activeElement?.closest(".check-card")) {
      (anchor?.querySelector("button") ?? anchor)?.focus();
    }
    // A click into the page keeps the question for the button to reopen; Esc closes it.
    cardClosed(mindId, how);
    setCheckCardOpen(place, false);
  };
  const toggle = () => {
    if (open) {
      cardClosed(mindId, "toggle");
      setCheckCardOpen(place, false);
      return;
    }
    setCheckCardOpen(place, true);
  };
  const press = () => {
    if (view?.kind === "check") onCheck();
    else toggle();
  };
  // The card is placed from this box's right edge, which the button growing left never moves, so
  // a run's wider button leaves the card where it was (#1312, #2313).
  return (
    <div ref={setAnchor} className="note-check-frame">
      {view ? (
        <CheckButton view={view} open={open} place="strip" onPress={press} onStop={onStop} />
      ) : (
        <span className="note-check-anchor" />
      )}
      {open && anchor && (
        <Popover
          anchor={anchor}
          placement={fromTop ? "bottom-end" : "top-end"}
          fromBottom={!fromTop}
          middleware={checkCardPlacing}
          aria-label={t("health.label")}
          data-testid="check-card"
          className="check-card"
          onDismiss={(how) => close(how)}
          onKeyDown={stepThroughCard}
        >
          <div
            ref={body}
            className="check-card-body scroll-fade thin-scrollbar relative"
            style={heldHeight !== null ? { height: heldHeight, overflowY: "auto" } : undefined}
          >
            <div>
              {children}
              {foot && (
                <>
                  <div className="check-card-sep" />
                  <div className="check-card-foot">{foot}</div>
                </>
              )}
            </div>
          </div>
          {actions}
        </Popover>
      )}
    </div>
  );
}

function stepThroughCard(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  if (buttons.length === 0) return;
  const active = document.activeElement;
  const at = active instanceof HTMLElement ? buttons.indexOf(active) : -1;
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next =
    at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
  event.preventDefault();
  buttons[next]?.focus();
}

// Beside its button, and never taller than the room it opens into: its rows scroll instead.
export const checkCardPlacing = () => [
  offset(8),
  flip({ padding: CARD_MARGIN }),
  shift({ padding: CARD_MARGIN }),
  size({
    padding: CARD_MARGIN,
    apply: ({ availableHeight, elements }) => {
      elements.floating.style.maxHeight = `${Math.max(160, availableHeight)}px`;
    },
  }),
];
