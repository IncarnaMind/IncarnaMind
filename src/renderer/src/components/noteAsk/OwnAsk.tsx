import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useEffect,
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
import { TipPopover } from "../TipPopover";
import { useTip } from "../useTip";
import { noteLineAt, noteScrollerOf } from "./noteAskBox";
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
 * it seen; the path or address; a tool's or a skill's inputs, a line each. Null for what the card's
 * lines say.
 */
function shownOf(action: NoteAction): string | null {
  if (action.kind === "tool" || action.kind === "skill") {
    if (!action.input?.length) return null;
    return action.input.map(({ name, value }) => `${visible(name)}: ${visible(value)}`).join("\n");
  }
  if (action.kind === "search" || action.kind === "other") return null;
  return visibleExactly(action.value).replace(/\n+$/, "");
}

/**
 * Text with each run of what isn't space kept whole on its line where it fits (#3988): a line never
 * ends inside one, as after its "-". A run in `wide`, wider than the box, breaks inside itself in
 * the text's flow. By layout alone: what is read, selected or copied is the text, character for
 * character.
 */
function Whole({ text, wide }: { text: string; wide: ReadonlySet<string> }) {
  return text.split(/(\s+)/).map((part, at) =>
    at % 2 === 1 || part === "" ? (
      part
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, which never move.
      <span key={at} className={wide.has(part) ? undefined : "own-ask-whole"}>
        {part}
      </span>
    ),
  );
}

/**
 * The runs `Whole` draws in `element` that are wider than its box. Kept whole, such a run would take
 * the whole width for its last line too, and push what follows it to a line of its own.
 */
function useWide(element: RefObject<HTMLElement | null>, text: string): ReadonlySet<string> {
  const [wide, setWide] = useState<ReadonlySet<string>>(() => new Set());
  useMeasured(
    element,
    () => {
      const box = element.current;
      if (!box?.clientWidth) return;
      const edges = getComputedStyle(box);
      const room =
        box.clientWidth -
        Number.parseFloat(edges.paddingLeft) -
        Number.parseFloat(edges.paddingRight);
      const range = document.createRange();
      const next = new Set<string>();
      for (const run of box.children) {
        range.selectNodeContents(run);
        const width = [...range.getClientRects()].reduce((sum, each) => sum + each.width, 0);
        if (width > room + 0.5) next.add(run.textContent ?? "");
      }
      setWide((was) =>
        was.size === next.size && [...next].every((each) => was.has(each)) ? was : next,
      );
    },
    text,
  );
  return wide;
}

/** `text` before its last word, and its last word with what follows it. */
function lastWord(text: string, language: string): [string, string] {
  const words = [...new Intl.Segmenter(language, { granularity: "word" }).segment(text)].filter(
    (each) => each.isWordLike,
  );
  const last = words.at(-1);
  const before = words.at(-2);
  // A word of one character, as the segmenter cuts 文件夹 into 文件 and 夹, keeps the one before it.
  const joined =
    last !== undefined &&
    before !== undefined &&
    [...last.segment].length === 1 &&
    before.index + before.segment.length === last.index;
  const at = (joined ? before?.index : last?.index) ?? 0;
  return [text.slice(0, at), text.slice(at)];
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
 * Whether the answers need more than one row, all of them (`whole`) and only those that are not
 * lasting (`short`): measured as one row, whatever they show now.
 */
function useStacked(toolbar: RefObject<HTMLDivElement | null>, key: string) {
  const [stacked, setStacked] = useState({ whole: false, short: false });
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
      delete row.dataset.split;
      row.style.cssText = "position: absolute; inset: 0 0 auto; visibility: hidden";
      element.parentElement.append(row);
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const buttons = [...row.querySelectorAll<HTMLButtonElement>(":scope > button")];
      for (const each of buttons) each.hidden = false;
      const needed = (some: HTMLButtonElement[]) =>
        some.reduce((sum, each) => sum + each.getBoundingClientRect().width, 0) +
        gap * Math.max(0, some.length - 1);
      const next = {
        whole: needed(buttons) > element.clientWidth + 0.5,
        short: needed(buttons.filter((each) => !each.dataset.lasting)) > element.clientWidth + 0.5,
      };
      row.remove();
      setStacked((was) => (was.whole === next.whole && was.short === next.short ? was : next));
    },
    key,
  );
  return stacked;
}

/** The box a card scrolls in: the conversation, or the folded box. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * How long a card is in view before its answers take a press (#3942): a second press of a fast
 * double-click, or one already on its way, lands where the card before it had its answer.
 */
const ANSWERS_WAIT_MS = 400;

/**
 * What a card gives up, in turn, where the box it is in is short of room (#3942): 1 a command's
 * purpose to one line, 2 the heading and that line on one row, 3 the box of the thing itself to two
 * lines, 4 its lasting answers, with what they cover. An answer is never cut: one that grants
 * something lasting is read whole or not offered, and Deny and Allow once remain.
 */
type Tight = 0 | 1 | 2 | 3 | 4;
const COMMAND_STEPS: readonly Tight[] = [0, 1, 2, 3, 4];
const BOX_STEPS: readonly Tight[] = [0, 3, 4];
const NO_STEPS: readonly Tight[] = [0, 4];

/**
 * How far above its top the box grown over the Note hides it wholly, and how far its fade reaches:
 * its shadow in styles.css, 8px up, 24px wide and 16px soft.
 */
const FADE_HIDES = 16;
const FADE_REACH = 48;

/**
 * How much more than `height` the box the card is in must take over the Note for its fade to cut no
 * line of the Note: none half hidden, its top still showing (#3988).
 */
function overLine(note: HTMLElement, drawn: HTMLElement, scroller: HTMLElement, height: number) {
  const box = drawn.getBoundingClientRect();
  const edge = box.top + scroller.getBoundingClientRect().height - height - FADE_HIDES;
  const line = noteLineAt(note, (box.left + box.right) / 2, edge);
  return line ? Math.ceil(edge - line.top) : 0;
}

/** Sets a style property on `element` only when it changes: it is set again on every scroll. */
function setStyle(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

/**
 * How the card fits the box it is in (#3942). The box of the thing itself takes what the card
 * leaves, from twelve lines down to three; over the Note, where three would not fit, the box the
 * card is in grows over the Note, up to its top; then the card gives up what `Tight` says, in turn,
 * all but its lasting answers once the User has opened what one grants (`keep`, #3988); past all of
 * that the card scrolls as one piece, from its top. Its answers show, and Tab reaches them, only
 * while two lines of what it would do show with them: a command's own first two, else the line that
 * names what it would do, the thing itself once shown, or a change once shown.
 */
function useFit(
  command: boolean,
  open: boolean,
  keep: boolean,
  card: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
  named: RefObject<HTMLElement | null>,
  answers: RefObject<HTMLElement | null>,
  key: string,
) {
  const [fit, setFit] = useState<{ room: number | null; tight: Tight }>({ room: null, tight: 0 });
  const [seen, setSeen] = useState({ shown: true, reachable: true });
  const [view, setView] = useState(0);
  // One fitting: what the card needs at each step it has been measured at, while it asks the same
  // and the box it is in keeps its width; and the room it had when it last took a step.
  const fitting = useRef<{
    key: string;
    width: number;
    at: Partial<Record<Tight, number>>;
    took: number | null;
  }>({ key: "", width: 0, at: {}, took: null });
  const measure = useRef(() => {});
  measure.current = () => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const shown = open ? box.current : null;
    const edges = getComputedStyle(scroller);
    const [head, foot] = [
      Number.parseFloat(edges.paddingTop),
      Number.parseFloat(edges.paddingBottom),
    ];
    const at = element.getBoundingClientRect();
    const line = shown ? Number.parseFloat(getComputedStyle(shown).lineHeight) || 18 : 18;
    const least = ((fit.tight >= 3 ? 2 : 3) * line + 12) * (shown ? 1 : 0);
    const rest = at.height - (shown ? shown.getBoundingClientRect().height : 0);
    const need = head + rest + (shown ? Math.min(least, shown.scrollHeight) : 0) + foot;
    const note = noteScrollerOf(scroller);
    const drawn = note ? scroller.closest<HTMLElement>(".note-ask-box") : null;
    let most = scroller.clientHeight;
    if (note && drawn) {
      // It opens upward from the Note's input: its foot stays put as it grows.
      most =
        scroller.getBoundingClientRect().height +
        drawn.getBoundingClientRect().top -
        note.getBoundingClientRect().top;
      // Grown past its own height, 40vh in styles.css.
      const grown = need > window.innerHeight * 0.4;
      const over = grown ? overLine(note, drawn, scroller, Math.min(need, most)) : 0;
      setStyle(scroller, "--own-ask-least", `${Math.ceil(need) + over}px`);
      setStyle(scroller, "--own-ask-limit", `${Math.floor(most)}px`);
      // Its fade ends at the Note's top, never over the tabs above it.
      const above = drawn.getBoundingClientRect().top - note.getBoundingClientRect().top;
      setStyle(
        drawn,
        "--own-ask-fade",
        `${Math.round(Math.min(Math.max(above / FADE_REACH, 0), 1) * 100) / 100}`,
      );
    }
    // It starts over only for a new question or a box made wider or narrower from outside: the
    // card's own width can change with its steps (a scrollbar that comes and goes, #3942), and
    // starting over on that would never end. A step given back needs more room than it had when
    // it took the last one, which its own steps can't make.
    const width = scroller.getBoundingClientRect().width;
    if (fitting.current.key !== key || Math.abs(fitting.current.width - width) > 1) {
      fitting.current = { key, width, at: {}, took: null };
      if (fit.tight !== 0) {
        setFit((was) => ({ ...was, tight: 0 }));
        return;
      }
    }
    const now = fitting.current;
    now.at[fit.tight] = need;
    now.took ??= fit.tight === 0 ? null : most;
    const levels = (command ? COMMAND_STEPS : open ? BOX_STEPS : NO_STEPS).filter(
      (each) => !(keep && each === 4),
    );
    const step = levels.indexOf(fit.tight);
    const looser = levels[step - 1];
    const tighter = levels[step + 1];
    const tight =
      need > most + 0.5 && tighter !== undefined
        ? tighter
        : looser !== undefined &&
            most > (now.took ?? Number.NEGATIVE_INFINITY) + 1 &&
            (now.at[looser] ?? Number.POSITIVE_INFINITY) <= most
          ? looser
          : fit.tight;
    if (tight > fit.tight) now.took = null;
    const cap = Number.parseFloat(getComputedStyle(scroller).maxHeight);
    const view = Number.isFinite(cap) ? cap : scroller.clientHeight;
    const room = shown
      ? Math.round(
          Math.max(
            (tight >= 3 ? 2 : 3) * line + 12,
            Math.min(12 * line + 12, view - head - foot - rest),
          ),
        )
      : null;
    setFit((was) => (was.room === room && was.tight === tight ? was : { room, tight }));
    setView(Math.round(scroller.clientHeight));

    const frame = scroller.getBoundingClientRect();
    const top = Math.max(frame.top + scroller.clientTop, 0);
    const bottom = Math.min(
      frame.top + scroller.clientTop + scroller.clientHeight,
      window.innerHeight,
    );
    const thing = shown?.getBoundingClientRect();
    const parts = [
      ...(thing
        ? [{ top: thing.top, bottom: Math.min(thing.bottom, thing.top + 2 * line + 6) }]
        : []),
      ...(command
        ? []
        : [
            named.current ?? element.querySelector(".approval-title"),
            element.querySelector('[data-testid="own-ask-change"]'),
          ].flatMap((part) => (part ? [part.getBoundingClientRect()] : []))),
    ];
    /** Whether two lines of a part, or all of a shorter one, show with the box scrolled by `by`. */
    const shows = (by: number) =>
      parts.some(
        (part) =>
          Math.min(part.bottom - by, bottom) - Math.max(part.top - by, top) >=
          Math.min(part.bottom - part.top, 2 * line + 6) - 1,
      );
    // The answers with what they cover, down to the last answer: not a lasting one's Details read
    // under it (#3988).
    const block = answers.current;
    const last = Math.max(
      ...[...(block?.querySelectorAll('[role="toolbar"] > button:not([hidden])') ?? [])].map(
        (each) => each.getBoundingClientRect().bottom,
      ),
    );
    const row =
      block && Number.isFinite(last)
        ? {
            top: block.getBoundingClientRect().top,
            bottom: Math.min(
              block.getBoundingClientRect().bottom,
              last + Number.parseFloat(getComputedStyle(block).paddingBottom),
            ),
          }
        : undefined;
    // Reaching an answer by Tab scrolls it into view: what it would do must stay in view then too.
    const by = !row
      ? 0
      : row.bottom > bottom
        ? row.bottom - bottom
        : row.top < top
          ? row.top - top
          : 0;
    const next = {
      shown: shows(0),
      reachable: shows(0) && row !== undefined && row.bottom - row.top <= bottom - top && shows(by),
    };
    setSeen((was) => (was.shown === next.shown && was.reachable === next.reachable ? was : next));
  };
  // After each change of the card: a line shown or gone, or a step given up, moves what it needs.
  useLayoutEffect(() => measure.current());
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const measureNow = () => measure.current();
    const observer = new ResizeObserver(measureNow);
    observer.observe(scroller);
    observer.observe(element);
    scroller.addEventListener("scroll", measureNow, { passive: true });
    window.addEventListener("resize", measureNow);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", measureNow);
      window.removeEventListener("resize", measureNow);
      scroller.style.removeProperty("--own-ask-least");
      scroller.style.removeProperty("--own-ask-limit");
      scroller.closest<HTMLElement>(".note-ask-box")?.style.removeProperty("--own-ask-fade");
    };
  }, [card]);
  // Whole in view where it fits; else from its top, so what it would do is passed before its answers.
  // biome-ignore lint/correctness/useExhaustiveDependencies: brought into view again as its fit or the view's height changes.
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const edges = getComputedStyle(scroller);
    const view = scroller.getBoundingClientRect().top + scroller.clientTop;
    const top = view + Number.parseFloat(edges.paddingTop);
    const end = view + scroller.clientHeight - Number.parseFloat(edges.paddingBottom);
    const at = element.getBoundingClientRect();
    const by = at.height > end - top ? at.top - top : Math.max(0, at.bottom - end);
    if (Math.abs(by) > 1) scroller.scrollBy({ top: Math.round(by) });
  }, [fit, view, card]);
  return { ...fit, ...seen };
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
  // Just come into view, its answers take no press, nor the focus a press gives: one meant for the
  // card before it, landing where that card's answer was, never answers this one.
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setWaiting(false), ANSWERS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const command = action.kind === "command";
  const shown = shownOf(action);
  // A command is always shown whole (#3942): what the User allows is what runs, which no line of
  // the app's own can say all of, as a shell alias or function of the User's changes it. A skill's
  // arguments too: its heading names only the skill, and they change what it does.
  const always = command || (action.kind === "skill" && shown !== null);
  const open = always || opened;
  const purpose = command ? (action.description ?? action.reason) : undefined;
  const purposeText = purpose === undefined ? t("ownAsk.noPurpose", { agent }) : visible(purpose);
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
  const [detailed, setDetailed] = useState({ suggested: false, request: false });
  // Once the User has opened what a lasting answer grants, the card never takes that answer away.
  const [keep, setKeep] = useState(false);
  const card = useRef<HTMLFieldSetElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const namedLine = useRef<HTMLParagraphElement>(null);
  const shownBox = useRef<HTMLDivElement>(null);
  const valueText = useRef<HTMLPreElement>(null);
  const wide = useWide(valueText, shown ?? "");
  const toolbar = useRef<HTMLDivElement>(null);
  const stackedAt = useStacked(
    toolbar,
    `${question.id}\u0000${language}\u0000${lasting.label}\u0000${untilEnd.label}`,
  );
  const fit = useFit(
    command,
    open,
    keep,
    card,
    shownBox,
    namedLine,
    actions,
    `${question.id}\u0000${open}\u0000${change}\u0000${language}\u0000${keep}`,
  );
  const lastingGone = fit.tight >= 4;
  const isLasting = (kind: NoteAnswer) => kind === "suggested" || kind === "request";
  // Too wide for one row, or a lasting answer's Details open where the card is short of room: Deny
  // and Allow once share a row where they fit, each lasting answer under it, as wide as the card,
  // so its Details open after every answer (#3988); else every answer stands one under another.
  const stacked = lastingGone ? stackedAt.short : stackedAt.whole && stackedAt.short;
  const split =
    !lastingGone &&
    !stackedAt.short &&
    (stackedAt.whole || ((detailed.suggested || detailed.request) && fit.tight > 0));
  const purposeLine = useRef<HTMLParagraphElement>(null);
  const purposeTip = useTip(purposeLine);
  // Gone while it has the focus, answered or taken back, it leaves the focus in the Note's input:
  // never on the answers of the card that comes next.
  useLayoutEffect(
    () => () => {
      if (card.current?.contains(document.activeElement)) focusNoteAsk(mindId);
    },
    [mindId],
  );
  const cut = useCut(shownBox, `${question.id}\u0000${open}`);
  const isCut = open && (cut.above || cut.below);
  const linesId = useId();
  // On one row Deny comes first and Allow once last, as the app's approval cards put them; one under
  // another, as the AI lists them: Allow once, its "for this request", its "don't ask again", Deny;
  // split, the row's two, then the lasting ones as the AI lists them.
  const answers = stacked
    ? [...question.answers].reverse()
    : split
      ? [
          ...question.answers.filter((kind) => !isLasting(kind)),
          ...question.answers.filter(isLasting).reverse(),
        ]
      : question.answers;
  const drawn = answers.filter((kind) => !(lastingGone && isLasting(kind)));
  const [chosenAt, setAt] = useState<NoteAnswer>("deny");
  const at = drawn.includes(chosenAt) ? chosenAt : "deny";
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
    const next = drawn[(drawn.indexOf(at) + step + drawn.length) % drawn.length] ?? at;
    setAt(next);
    buttons.current.get(next)?.focus();
  };
  // A press, or a key held, that began while the answers took none never answers when it ends
  // after: it was on its way before the card could be read.
  const early = useRef({ pointer: false, key: false });
  const answer = (chosen: NoteAnswer, by: "pointer" | "key") => {
    if (waiting || early.current[by]) return;
    focusNoteAsk(mindId);
    if (conversationId) void answerInNote(conversationId, question.id, chosen);
  };
  const coversOf = (kind: NoteAnswer) => {
    const { id, words } = grantsOf(kind);
    if (!words || lastingGone || (kind !== "suggested" && kind !== "request")) return null;
    return (
      <Covers
        key={`${question.id}${kind}`}
        id={id}
        words={words}
        open={detailed[kind]}
        toggle={() => {
          setDetailed((was) => ({ ...was, [kind]: !was[kind] }));
          setKeep(true);
        }}
      />
    );
  };
  const runs = [
    ...(action.background ? [t("ownAsk.runs.background")] : []),
    ...(action.unsandboxed ? [t("ownAsk.runs.unsandboxed", { agent })] : []),
  ];
  const line = firstLine(t, action, agent);
  const facts = factsWords(t, language, action, agent);
  const content = action.content ? visible(action.content).replace(/\n+$/, "") : "";
  const showable = shown !== null || content !== "";
  // A command of one line says nothing of its length: one line it wraps past its box is not "1 line".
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
      data-tight={fit.tight || undefined}
      data-answers-wait={waiting || undefined}
      className="approval-card own-ask-card"
    >
      <div className="approval-head">
        <p id={titleId} className="approval-title">
          <span aria-hidden="true" className="approval-dot" />
          <span className="approval-title-text own-ask-headline">{line}</span>
        </p>
        {command && (
          <p
            ref={purposeLine}
            data-testid="own-ask-purpose"
            // On one line, the rest of it is a focus or a resting pointer away.
            tabIndex={fit.tight > 0 ? 0 : undefined}
            onFocus={fit.tight > 0 ? purposeTip.show : undefined}
            onBlur={purposeTip.blur}
            onPointerMove={fit.tight > 0 ? purposeTip.point : undefined}
            onPointerLeave={purposeTip.leave}
            className="approval-explanation own-ask-purpose"
          >
            {purposeText}
          </p>
        )}
        {command && fit.tight > 0 && purposeTip.shown && purposeLine.current && (
          <TipPopover anchor={purposeLine.current} tip={purposeTip}>
            <span data-testid="own-ask-purpose-whole">{purposeText}</span>
          </TipPopover>
        )}
        {facts && (
          <p
            ref={namedLine}
            data-testid="own-ask-facts"
            className="approval-explanation own-ask-facts"
          >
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
        {showable && !always && (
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
                aria-describedby={isCut && lineCount > 1 ? linesId : undefined}
                onScroll={cut.measure}
                style={fit.room === null ? undefined : { maxHeight: fit.room }}
                className="own-ask-shown"
              >
                {shown !== null && (
                  <pre
                    ref={valueText}
                    data-testid="own-ask-value"
                    className="own-ask-value own-ask-text"
                  >
                    <Whole text={shown} wide={wide} />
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
          {isCut && lineCount > 1 && (
            <p id={linesId} data-testid="own-ask-lines" className="own-ask-lines">
              {t("ownAsk.lines", { count: lineCount })}
            </p>
          )}
        </div>
      )}
      <div
        ref={actions}
        data-unseen={!fit.shown || undefined}
        className="approval-actions own-ask-actions"
      >
        {/* Above the row, so it is in view whenever the button is: a box that scrolls can hide what is under the row. */}
        {!stacked &&
          !split &&
          (["suggested", "request"] as const).map((kind) =>
            question.answers.includes(kind) ? coversOf(kind) : null,
          )}
        <div
          ref={toolbar}
          role="toolbar"
          aria-label={t("ownAsk.answers", { agent })}
          aria-orientation={stacked ? "vertical" : "horizontal"}
          data-split={split || undefined}
          data-testid="own-ask-answers"
          data-stacked={stacked || undefined}
          onPointerDownCapture={() => {
            early.current.pointer = waiting;
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            early.current.key = waiting || event.repeat;
            if (early.current.key) event.preventDefault();
          }}
          onKeyDown={move}
          // Coming back to the answers always lands on Deny, never on the last one pointed at.
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAt("deny");
          }}
          data-count={drawn.length}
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
                hidden={lastingGone && isLasting(kind)}
                data-lasting={isLasting(kind) || undefined}
                tabIndex={fit.reachable && kind === at ? 0 : -1}
                data-testid={`own-ask-${kind}`}
                aria-describedby={
                  grantsOf(kind).words && !lastingGone ? grantsOf(kind).id : undefined
                }
                onFocus={() => setAt(kind)}
                onMouseDown={(event) => {
                  if (waiting) event.preventDefault();
                }}
                // A click a key gives has no count of presses.
                onClick={(event) => answer(kind, event.detail === 0 ? "key" : "pointer")}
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
              {(stacked || split) && coversOf(kind)}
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
function Covers({
  id,
  words,
  open,
  toggle,
}: {
  id: string;
  words: LastingWords;
  open: boolean;
  toggle: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  // Its last word, the dot and Details wrap as one: no line ends at the dot, none holds Details alone.
  const [head, last] = lastWord(words.covers ?? "", language);
  return (
    <div data-testid="own-ask-covers" className="own-ask-covers">
      <p className="own-ask-grants">
        {words.more ? head : words.covers}
        {words.more && (
          <span className="own-ask-whole">
            {last}
            {" · "}
            <button
              type="button"
              data-testid="own-ask-covers-more"
              aria-expanded={open}
              onClick={toggle}
              className="own-ask-link"
            >
              {t(open ? "ownAsk.covers.hide" : "ownAsk.covers.details")}
            </button>
          </span>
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
