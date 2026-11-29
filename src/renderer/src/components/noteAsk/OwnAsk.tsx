import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { NoteAction, NoteAnswer, NoteAnswered, NoteQuestion } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useLanguage, useT } from "../../i18n";
import { answerInNote, focusNoteAsk } from "../../ownAiInNote";
import { visible, visibleExactly } from "../../visibleText";
import { noteScrollerOf } from "./noteAskBox";
import {
  ASKS_NOTHING,
  factsWords,
  type LastingWords,
  lastingWords,
  steersWords,
} from "./ownAskWords";

export { ASKS_NOTHING };

type Translate = ReturnType<typeof useT>;

/** Stands for a value inside a sentence, so the value can be drawn as code. */
const SLOT = "\u0000";

function titleText(t: Translate, action: NoteAction): string {
  if (action.kind === "web") return t("ownAsk.title.web", { host: visible(action.host ?? "") });
  if (action.kind === "tool") {
    return t("ownAsk.title.tool", { tool: action.value, server: action.server ?? "" });
  }
  if (action.kind === "skill") return t("ownAsk.title.skill", { skill: visible(action.value) });
  return t(`ownAsk.title.${action.kind === "other" ? "command" : action.kind}` as MessageKey);
}

/** The card's first line (#3942): who asks, and the kind of thing it wants to do. */
function firstLine(t: Translate, action: NoteAction, agent: string): string {
  if (action.kind === "skill")
    return t("ownAsk.wants.skill", { agent, skill: visible(action.value) });
  return t(`ownAsk.wants.${action.kind === "other" ? "tool" : action.kind}` as MessageKey, {
    agent,
  });
}

/**
 * Calls `measure` now, and again whenever `element` changes size or a font finishes loading: a
 * narrower window or a late font wraps text into more lines.
 */
function useMeasured(element: RefObject<HTMLElement | null>, measure: () => void, key: unknown) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for each value.
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    let current = true;
    void document.fonts?.ready.then(() => {
      if (current) measure();
    });
    return () => {
      current = false;
      observer.disconnect();
    };
  }, [key]);
}

/**
 * The thing itself, as its box shows it (#3942): what runs, exactly as it will, every character of
 * it seen; the path or address; a tool's inputs, a line each. Null for what the card's lines say.
 */
function shownOf(action: NoteAction): string | null {
  if (action.kind === "tool") {
    if (!action.input?.length) return null;
    return action.input.map(({ name, value }) => `${visible(name)}: ${visible(value)}`).join("\n");
  }
  if (action.kind === "search" || action.kind === "skill" || action.kind === "other") return null;
  return visibleExactly(action.value).replace(/\n+$/, "");
}

const SIZE_WORDS = {
  new: "ownAsk.newFile",
  whole: "ownAsk.wholeFile",
  changes: "ownAsk.changes",
  cellNew: "ownAsk.cellNew",
  cellWhole: "ownAsk.cellWhole",
} as const;

function sizeWords(t: Translate, size: NonNullable<NoteAction["size"]>) {
  if (size.kind === "everywhere") return t("ownAsk.everywhere");
  if (size.kind === "cellGone") return t("ownAsk.cellGone");
  const key = SIZE_WORDS[size.kind];
  return t(`${key}.${size.count === 1 ? "one" : "other"}` as MessageKey, { count: size.count });
}

/**
 * Whether the answers need more than one row: measured as one row, whatever they show now. Then
 * they stand one under another, as Claude Code lists them.
 */
function useStacked(toolbar: RefObject<HTMLDivElement | null>, key: string) {
  const [stacked, setStacked] = useState(false);
  useMeasured(
    toolbar,
    () => {
      const element = toolbar.current;
      if (!element?.parentElement) return;
      // A copy is laid out as one row, out of the card's flow: the answers themselves, put in a
      // row even for a moment, make the card shorter, and the box it scrolls in keeps the place
      // that shorter card left it at, short of its end.
      const row = element.cloneNode(true);
      if (!(row instanceof HTMLElement)) return;
      delete row.dataset.stacked;
      row.style.cssText = "position: absolute; inset: 0 0 auto; visibility: hidden";
      element.parentElement.append(row);
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const buttons = [...row.querySelectorAll("button")];
      const needed =
        buttons.reduce((sum, each) => sum + each.getBoundingClientRect().width, 0) +
        gap * Math.max(0, buttons.length - 1);
      row.remove();
      setStacked(needed > element.clientWidth + 0.5);
    },
    key,
  );
  return stacked;
}

/**
 * The thing itself on a card, once shown: what runs, the path or address, what a file will hold or
 * change, a tool's inputs. Its box scrolls in itself past its height, so what of the box is out of
 * sight is out of the box the card scrolls in.
 */
const THING = '.own-ask-shown, [data-testid="own-ask-change"]';

/** The box a card scrolls in: the conversation, or the folded box. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** The lines of `px` at `line` tall, a pixel's rounding left out. */
const linesIn = (px: number, line: number) => (px > 1 ? Math.ceil((px - 1) / line) : 0);

/**
 * How much of the thing itself is out of sight in the box the card scrolls in: above its top, and
 * under the card's answers, which stay at its foot. In lines, to say, counting what the lines that
 * say so cover; and in pixels past the edges those lines leave once they go, to bring into view.
 */
function useOutOfView(
  card: RefObject<HTMLElement | null>,
  answers: RefObject<HTMLElement | null>,
  aboveLine: RefObject<HTMLElement | null>,
  belowLine: RefObject<HTMLElement | null>,
  key: string,
) {
  const [out, setOut] = useState({ above: 0, below: 0 });
  const measure = () => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    const foot = answers.current;
    if (!element || !scroller || !foot) return { above: 0, below: 0, abovePx: 0, belowPx: 0 };
    const view = scroller.getBoundingClientRect();
    const top = view.top + scroller.clientTop;
    const shownTop = aboveLine.current?.getBoundingClientRect().bottom ?? top;
    const shownFoot = foot.getBoundingClientRect().top;
    const room = belowLine.current
      ? belowLine.current.getBoundingClientRect().height +
        (Number.parseFloat(getComputedStyle(foot).rowGap) || 0)
      : 0;
    let [above, below, abovePx, belowPx] = [0, 0, 0, 0];
    for (const thing of element.querySelectorAll<HTMLElement>(THING)) {
      const style = getComputedStyle(thing);
      const line = Number.parseFloat(style.lineHeight) || 18;
      const at = thing.getBoundingClientRect();
      const start = at.top + Number.parseFloat(style.paddingTop);
      const end = at.bottom - Number.parseFloat(style.paddingBottom);
      above += linesIn(Math.min(end, shownTop) - start, line);
      below += linesIn(end - Math.max(start, shownFoot), line);
      abovePx = Math.max(abovePx, top - start);
      belowPx = Math.max(belowPx, end - (shownFoot + room));
    }
    return {
      above: abovePx > 1 ? Math.max(1, above) : 0,
      below: belowPx > 1 ? Math.max(1, below) : 0,
      abovePx,
      belowPx,
    };
  };
  const follow = useRef(() => {});
  follow.current = () => {
    const { above, below } = measure();
    setOut((was) => (was.above === above && was.below === below ? was : { above, below }));
  };
  // After each change of the card: a line shown or gone moves the edge it counts from.
  useLayoutEffect(() => follow.current());
  // biome-ignore lint/correctness/useExhaustiveDependencies: watched anew for each question.
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const measureNow = () => follow.current();
    const observer = new ResizeObserver(measureNow);
    observer.observe(scroller);
    observer.observe(element);
    scroller.addEventListener("scroll", measureNow, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", measureNow);
    };
  }, [key]);
  /** Scrolls what is out of sight on one side into view. */
  const bring = (side: "above" | "below") => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    const { abovePx, belowPx } = measure();
    scroller?.scrollBy({ top: side === "above" ? -Math.ceil(abovePx) : Math.ceil(belowPx) });
  };
  return { ...out, bring };
}

/**
 * How tall the box of the thing itself may be once shown (#3942): what the card leaves of the box
 * it scrolls in, so the card shows whole there, from three lines to twelve. Over the Note, where
 * three would not fit, the box grows over the Note, up to its top, rather than the card scrolling;
 * only past that does the card scroll, from its top, its answers held at the box's foot.
 */
function useRoom(
  open: boolean,
  card: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!open || !element || !scroller) {
      setRoom(null);
      return;
    }
    const note = noteScrollerOf(scroller);
    const size = () => {
      const shown = box.current;
      if (!shown) return;
      const line = Number.parseFloat(getComputedStyle(shown).lineHeight) || 18;
      const [least, most] = [3 * line + 12, 12 * line + 12];
      const edges = getComputedStyle(scroller);
      const [head, foot] = [
        Number.parseFloat(edges.paddingTop),
        Number.parseFloat(edges.paddingBottom),
      ];
      const rest = element.getBoundingClientRect().height - shown.getBoundingClientRect().height;
      if (note) {
        // Its foot stays put as it grows: it opens upward from the Note's input.
        const whole = head + rest + Math.min(least, shown.scrollHeight) + foot;
        const top = scroller.getBoundingClientRect().bottom - note.getBoundingClientRect().top;
        scroller.style.setProperty("--own-ask-least", `${Math.ceil(whole)}px`);
        scroller.style.setProperty("--own-ask-limit", `${Math.floor(top)}px`);
      }
      // A box that grows with what it holds is measured at its most, not at what it holds now nor
      // at the height it is held at while the pointer moves over it (#3795).
      const cap = Number.parseFloat(getComputedStyle(scroller).maxHeight);
      const height = Number.isFinite(cap) ? cap : scroller.clientHeight;
      const next = Math.round(Math.max(least, Math.min(most, height - head - foot - rest)));
      setRoom((was) => (was === next ? was : next));
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(scroller);
    observer.observe(element);
    window.addEventListener("resize", size);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", size);
      scroller.style.removeProperty("--own-ask-least");
      scroller.style.removeProperty("--own-ask-limit");
    };
  }, [open, card, box]);
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (room === null || !element || !scroller) return;
    const edges = getComputedStyle(scroller);
    const view = scroller.getBoundingClientRect().top + scroller.clientTop;
    const top = view + Number.parseFloat(edges.paddingTop);
    const end = view + scroller.clientHeight - Number.parseFloat(edges.paddingBottom);
    const at = element.getBoundingClientRect();
    const by = at.height > end - top ? at.top - top : Math.max(0, at.bottom - end);
    if (Math.abs(by) > 1) scroller.scrollBy({ top: Math.round(by) });
  }, [room, card]);
  return room;
}

/**
 * Which edges of the box of the thing itself have more of it past them, a scroll away (#3942):
 * `measure` again as it scrolls.
 */
function useCut(box: RefObject<HTMLElement | null>, key: string) {
  const [cut, setCut] = useState({ above: false, below: false });
  const measure = () => {
    const element = box.current;
    if (!element) return;
    const above = element.scrollTop > 1;
    const below = element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    setCut((was) => (was.above === above && was.below === below ? was : { above, below }));
  };
  useMeasured(box, measure, key);
  return { ...cut, measure };
}

/** Says, at the edge where the thing itself is cut, how many of its lines are past it. */
function MoreLines({
  side,
  count,
  onBring,
  lineRef,
}: {
  side: "above" | "below";
  count: number;
  onBring(): void;
  lineRef?: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  return (
    <button
      ref={lineRef}
      type="button"
      data-testid={`own-ask-more-${side}`}
      onClick={onBring}
      className={`own-ask-link own-ask-more own-ask-more--${side}`}
    >
      {t(`ownAsk.more.${side}.${count === 1 ? "one" : "other"}`, { count })}
    </button>
  );
}

/**
 * The card for a question the User's own AI asks before it does something with a tool of its own
 * (#3653): what it would do, whole; where; and the answers Claude Code's own prompt offers: Deny,
 * its "don't ask again" when it suggests one, in its own words, and Allow once last, as the app's
 * approval cards put them. It never takes the focus: its answers are one Tab stop, entered on Deny
 * by Shift+Tab from the Note's input.
 */
export function QuestionCard({
  question,
  agent,
  mindId,
  conversationId,
}: {
  question: NoteQuestion;
  agent: string;
  mindId: string;
  conversationId: string | null;
}) {
  const t = useT();
  const language = useLanguage();
  const titleId = useId();
  const steersId = useId();
  const { action } = question;
  const [change, setChange] = useState(action.steers !== undefined);
  const [opened, setOpened] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each question starts short again.
  useLayoutEffect(() => {
    setChange(question.action.steers !== undefined);
    setOpened(false);
  }, [question.id]);
  const command = action.kind === "command";
  // A command is always shown whole (#3942): what the User allows is what runs, which no line of
  // the app's own can say all of, as a shell alias or function of the User's changes it.
  const open = command || opened;
  const purpose = command ? (action.description ?? action.reason) : undefined;
  const shownId = useId();
  const lasting = lastingWords(t, language, question.suggested, action.value);
  const untilEnd = lastingWords(t, language, question.forRequest, action.value);
  const grantsId = useId();
  const requestGrantsId = useId();
  const grantsOf = (kind: NoteAnswer): { id: string; words: LastingWords | null } =>
    kind === "suggested"
      ? { id: grantsId, words: lasting.covers ? lasting : null }
      : kind === "request"
        ? { id: requestGrantsId, words: untilEnd.covers ? untilEnd : null }
        : { id: grantsId, words: null };
  const card = useRef<HTMLFieldSetElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const aboveLine = useRef<HTMLButtonElement>(null);
  const belowLine = useRef<HTMLButtonElement>(null);
  const shownBox = useRef<HTMLDivElement>(null);
  const room = useRoom(open, card, shownBox);
  const cut = useCut(shownBox, `${question.id}\u0000${open}`);
  const isCut = open && (cut.above || cut.below);
  const linesId = useId();
  const out = useOutOfView(
    card,
    actions,
    aboveLine,
    belowLine,
    `${question.id}\u0000${change}\u0000${open}`,
  );
  const bring = (side: "above" | "below") => {
    // The line goes once what it names is in view: the keyboard goes back to the input.
    if (document.activeElement?.closest(".own-ask-more")) focusNoteAsk(mindId);
    out.bring(side);
  };
  const toolbar = useRef<HTMLDivElement>(null);
  const stacked = useStacked(
    toolbar,
    `${question.id}\u0000${language}\u0000${lasting.label}\u0000${untilEnd.label}`,
  );
  // On one row Deny comes first and Allow once last, as the app's approval cards put them; one under
  // another, as the AI lists them: Allow once, its "for this request", its "don't ask again", Deny.
  const answers = stacked ? [...question.answers].reverse() : question.answers;
  const [at, setAt] = useState<NoteAnswer>("deny");
  const buttons = useRef(new Map<NoteAnswer, HTMLButtonElement>());
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      focusNoteAsk(mindId);
      return;
    }
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = answers[(answers.indexOf(at) + step + answers.length) % answers.length] ?? at;
    setAt(next);
    buttons.current.get(next)?.focus();
  };
  const answer = (chosen: NoteAnswer) => {
    focusNoteAsk(mindId);
    if (conversationId) void answerInNote(conversationId, question.id, chosen);
  };
  const runs = [
    ...(action.background ? [t("ownAsk.runs.background")] : []),
    ...(action.unsandboxed ? [t("ownAsk.runs.unsandboxed", { agent })] : []),
  ];
  const line = firstLine(t, action, agent);
  const facts = factsWords(t, language, action, agent);
  const shown = shownOf(action);
  const content = action.content ? visible(action.content).replace(/\n+$/, "") : "";
  const showable = shown !== null || content !== "";
  const lineCount = command && shown !== null ? shown.split("\n").length : 0;
  const folder = command ? action.folder : undefined;
  const site = command ? action.host : undefined;
  const says = action.reason !== purpose ? action.reason : undefined;
  const rows =
    runs.length > 0 ||
    folder !== undefined ||
    site !== undefined ||
    says !== undefined ||
    action.size !== undefined;
  const details = rows || open;
  return (
    <fieldset
      ref={card}
      aria-labelledby={titleId}
      aria-describedby={action.steers || action.unsure ? steersId : undefined}
      data-testid="own-ask-card"
      data-mind-id={mindId}
      data-kind={action.kind}
      className="approval-card own-ask-card"
    >
      {out.above > 0 && (
        <div className="own-ask-more-above">
          <MoreLines
            side="above"
            count={out.above}
            onBring={() => bring("above")}
            lineRef={aboveLine}
          />
        </div>
      )}
      <div className="approval-head">
        <p id={titleId} className="approval-title">
          <span aria-hidden="true" className="approval-dot" />
          <span title={line} className="approval-title-text own-ask-headline">
            {line}
          </span>
        </p>
        {command && (
          <p data-testid="own-ask-purpose" className="approval-explanation own-ask-purpose">
            {purpose === undefined ? t("ownAsk.noPurpose", { agent }) : visible(purpose)}
          </p>
        )}
        {facts && (
          <p data-testid="own-ask-facts" className="approval-explanation own-ask-facts">
            {facts}
          </p>
        )}
        {action.steers && (
          <p id={steersId} data-testid="own-ask-steers" className="approval-explanation">
            {steersWords(t, action.steers)}
          </p>
        )}
        {action.unsure && (
          <p id={steersId} data-testid="own-ask-unsure" className="approval-explanation">
            {t("ownAsk.unsure")}
          </p>
        )}
        {showable && !command && (
          <button
            type="button"
            data-testid="own-ask-show"
            aria-expanded={open}
            aria-controls={open ? shownId : undefined}
            onClick={() => setOpened((was) => !was)}
            className="own-ask-link own-ask-show"
          >
            {t(open ? "ownAsk.hideDetails" : "ownAsk.showDetails")}
          </button>
        )}
      </div>
      {details && (
        <div className="approval-details own-ask-details">
          {rows && (
            <dl className="approval-args own-ask-args">
              {runs.length > 0 && (
                <>
                  <dt>{t("ownAsk.key.runs")}</dt>
                  <dd data-testid="own-ask-runs">{runs.join(" · ")}</dd>
                </>
              )}
              {folder !== undefined && (
                <>
                  <dt>{t("ownAsk.key.in")}</dt>
                  <dd data-testid="own-ask-where" className="own-ask-text">
                    {visibleExactly(folder)}
                  </dd>
                </>
              )}
              {site !== undefined && (
                <>
                  <dt>{t("ownAsk.key.site")}</dt>
                  <dd data-testid="own-ask-site" className="own-ask-text">
                    {visibleExactly(site)}
                  </dd>
                </>
              )}
              {says !== undefined && (
                <>
                  <dt>{t("ownAsk.key.says", { agent })}</dt>
                  <dd data-testid="own-ask-reason">“{visible(says)}”</dd>
                </>
              )}
              {action.size && (
                <>
                  <dt>{t("ownAsk.key.what")}</dt>
                  <dd>
                    {sizeWords(t, action.size)}
                    {action.change && (
                      <>
                        {" · "}
                        <button
                          type="button"
                          data-testid="own-ask-show-change"
                          aria-expanded={change}
                          onClick={() => setChange((was) => !was)}
                          className="own-ask-link"
                        >
                          {t(change ? "ownAsk.hideChange" : "ownAsk.showChange")}
                        </button>
                      </>
                    )}
                  </dd>
                </>
              )}
            </dl>
          )}
          {change && action.change && (
            <pre data-testid="own-ask-change" className="own-ask-change own-ask-text">
              {visible(action.change)}
            </pre>
          )}
          {open && (
            <div
              data-more-above={cut.above || undefined}
              data-more-below={cut.below || undefined}
              className="own-ask-frame"
            >
              <div
                ref={shownBox}
                id={shownId}
                tabIndex={isCut ? 0 : undefined}
                aria-describedby={isCut && lineCount > 0 ? linesId : undefined}
                onScroll={cut.measure}
                style={room === null ? undefined : { maxHeight: room }}
                className="own-ask-shown"
              >
                {shown !== null && (
                  <pre data-testid="own-ask-value" className="own-ask-value own-ask-text">
                    {shown}
                  </pre>
                )}
                {content !== "" && (
                  <pre
                    data-testid="own-ask-content"
                    className="own-ask-value own-ask-text own-ask-content"
                  >
                    {content}
                  </pre>
                )}
              </div>
            </div>
          )}
          {isCut && lineCount > 0 && (
            <p id={linesId} data-testid="own-ask-lines" className="own-ask-lines">
              {t(`ownAsk.lines.${lineCount === 1 ? "one" : "other"}`, { count: lineCount })}
            </p>
          )}
        </div>
      )}
      <div ref={actions} className="approval-actions own-ask-actions">
        {out.below > 0 && (
          <MoreLines
            side="below"
            count={out.below}
            onBring={() => bring("below")}
            lineRef={belowLine}
          />
        )}
        {/* Above the row, so it is in view whenever the button is: a box that scrolls can hide what is under the row. */}
        {!stacked &&
          (["suggested", "request"] as const).map((kind) => {
            const { id, words } = grantsOf(kind);
            return words && question.answers.includes(kind) ? (
              <Covers key={`${question.id}${kind}`} id={id} words={words} />
            ) : null;
          })}
        <div
          ref={toolbar}
          role="toolbar"
          aria-label={t("ownAsk.answers", { agent })}
          aria-orientation={stacked ? "vertical" : "horizontal"}
          data-testid="own-ask-answers"
          data-stacked={stacked || undefined}
          onKeyDown={move}
          // Coming back to the answers always lands on Deny, never on the last one pointed at.
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAt("deny");
          }}
          data-count={answers.length}
          className="own-ask-answers"
        >
          {answers.map((kind) => (
            <Fragment key={kind}>
              <button
                ref={(element) => {
                  if (element) buttons.current.set(kind, element);
                  else buttons.current.delete(kind);
                }}
                type="button"
                tabIndex={kind === at ? 0 : -1}
                data-testid={`own-ask-${kind}`}
                aria-describedby={grantsOf(kind).words ? grantsOf(kind).id : undefined}
                onFocus={() => setAt(kind)}
                onClick={() => answer(kind)}
                className={`approval-button ${
                  kind === "once"
                    ? "approval-button--primary"
                    : kind === "deny"
                      ? "approval-button--ghost"
                      : ""
                }`}
              >
                {kind === "suggested"
                  ? lasting.label
                  : kind === "request"
                    ? untilEnd.label
                    : t(`ownAsk.answer.${kind}`)}
              </button>
              {stacked &&
                (() => {
                  const { id, words } = grantsOf(kind);
                  return words ? <Covers key={question.id} id={id} words={words} /> : null;
                })()}
            </Fragment>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

/**
 * What a lasting answer covers, in a few words, under its button; every part of it whole, each with
 * where it is kept, one press away, and always to a screen reader, as the button's description.
 */
function Covers({ id, words }: { id: string; words: LastingWords }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="own-ask-covers" className="own-ask-covers">
      <p className="own-ask-grants">
        {words.covers}
        {words.more && (
          <>
            {" · "}
            <button
              type="button"
              data-testid="own-ask-covers-more"
              aria-expanded={open}
              onClick={() => setOpen((was) => !was)}
              className="own-ask-link"
            >
              {t(open ? "ownAsk.covers.hide" : "ownAsk.covers.details")}
            </button>
          </>
        )}
      </p>
      <p id={id} data-testid="own-ask-grants" className={open ? "own-ask-grants" : "sr-only"}>
        {words.grants}
      </p>
    </div>
  );
}

const lastingSaid = ({ label, grants }: { label: string; grants: string | null }) =>
  grants ? `${label} (${grants})` : label;

/** What a screen reader hears as a question arrives, said by the live line it joins. */
export function useAnnounce(question: NoteQuestion | undefined, agent: string): string {
  const t = useT();
  const language = useLanguage();
  if (!question) return "";
  const { action } = question;
  return t("ownAsk.announce", {
    agent,
    title: titleText(t, action),
    value: action.kind === "tool" ? visible(action.server ?? "") : visibleExactly(action.value),
    answers: question.answers
      .map((kind) =>
        kind === "suggested"
          ? lastingSaid(lastingWords(t, language, question.suggested))
          : kind === "request"
            ? lastingSaid(lastingWords(t, language, question.forRequest))
            : t(`ownAsk.answer.${kind}`),
      )
      .join(language === "zh-CN" ? "、" : ", "),
  });
}

const NOT_RUN: ReadonlySet<NoteAnswered> = new Set(["deny", "refused", "stopped", "closed"]);

/** A step of the AI's own, as one line: what it did, or didn't, and how its question was answered. */
export function OwnStepText({
  action,
  by,
  going,
  className,
}: {
  action: NoteAction;
  by?: NoteAnswered | undefined;
  going?: boolean | undefined;
  className: string;
}) {
  const t = useT();
  const tense = by && NOT_RUN.has(by) ? "didnt" : going ? "doing" : "did";
  const [before = "", after = ""] = t(`ownAsk.${tense}.${action.kind}` as MessageKey, {
    value: SLOT,
    server: visible(action.server ?? ""),
  }).split(SLOT);
  const answered = by ? t(`ownAsk.by.${by}` as MessageKey) : null;
  const value = visible(action.value);
  return (
    <span
      data-testid="own-step"
      data-by={by}
      className={`${className} own-step-parts`}
      title={`${before}${value}${after}${answered ? ` · ${answered}` : ""}`}
    >
      {before && <span className="own-step-fixed">{before}</span>}
      <code className="own-step-code own-ask-text">{value}</code>
      {after && <span className="own-step-fixed">{after}</span>}
      {answered && <span className="own-step-fixed own-step-by">{` · ${answered}`}</span>}
    </span>
  );
}

/** The live line while a question waits: the attention dot in the running dots' place. */
export function WaitingLine({ seconds, announce }: { seconds: string | null; announce: string }) {
  const t = useT();
  return (
    <>
      <span aria-hidden="true" className="own-ask-dot" />
      <span className="min-w-0 flex-1 truncate">{t("approvals.answer.waiting")}</span>
      {seconds && <span className="note-ask-pill-time">{seconds}</span>}
      <span className="sr-only">{announce}</span>
    </>
  );
}
