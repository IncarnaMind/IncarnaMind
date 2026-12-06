import {
  Component,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { NoteAction, NoteAnswer, NoteAnswered, NoteQuestion } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { logCaught } from "../../errorLog";
import { useLanguage, useT } from "../../i18n";
import { answerInNote, focusNoteAsk } from "../../ownAiInNote";
import { visible, visibleExactly } from "../../visibleText";
import { TipPopover } from "../TipPopover";
import { useTip } from "../useTip";
import { answersPlace, answersWait } from "./answersWait";
import { noteLineAt, noteScrollerOf } from "./noteAskBox";
import {
  ASKS_NOTHING,
  factsWords,
  type LastingWords,
  lastingWords,
  SLOT,
  steersWords,
} from "./ownAskWords";

export { ASKS_NOTHING };

type Translate = ReturnType<typeof useT>;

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
 * A character of the thing, or a backslash with the one it escapes (#3988): a line never ends between
 * those two. A newline is never escaped: the shell reads a backslash before one as going on to the
 * next line, and the line ends there.
 */
interface Unit {
  text: string;
  escape: boolean;
}

function unitsOf(text: string): Unit[] {
  const chars = [...text];
  const units: Unit[] = [];
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at] ?? "";
    const next = chars[at + 1];
    if (char === "\\" && next !== undefined && next !== "\n") {
      units.push({ text: char + next, escape: true });
      at++;
    } else units.push({ text: char, escape: false });
  }
  return units;
}

/** An escaped space: a line ending after one would read as ending in "\" (#3988). */
const escapedSpace = (unit: Unit) => unit.escape && /\s/.test(unit.text.slice(1));

/**
 * Text with each run of what isn't space kept whole on its line where it fits (#3988): a line never
 * ends inside one, as after its "-", nor inside a backslash's escape. A run in `wide`, wider than
 * the box, breaks between its pieces instead (`piecesOf`), each kept whole where it fits, and a
 * piece wider still breaks anywhere but inside an escape. By layout alone: what is read, selected or
 * copied is the text, character for character.
 */
function Whole({ text, wide }: { text: string; wide: ReadonlySet<string> }) {
  const parts: { text: string; run: boolean }[] = [];
  for (const unit of unitsOf(text)) {
    const run = unit.escape || !/\s/.test(unit.text);
    const last = parts.at(-1);
    if (last?.run === run) last.text += unit.text;
    else parts.push({ text: unit.text, run });
  }
  return parts.map((part, at) =>
    part.run ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, which never move.
      <Kept key={at} text={part.text} wide={wide} />
    ) : (
      part.text
    ),
  );
}

function Kept({ text, wide }: { text: string; wide: ReadonlySet<string> }) {
  if (!wide.has(text)) {
    return (
      <span data-kept="" className="own-ask-whole">
        {text}
      </span>
    );
  }
  const pieces = piecesOf(text);
  return (
    <span data-kept="">
      {pieces.length > 1
        ? // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one run, which never move.
          pieces.map((piece, at) => <Kept key={at} text={piece} wide={wide} />)
        : escapesKept(text)}
    </span>
  );
}

/**
 * A run wider than the box in the pieces a line may end between, the first way that gives more than
 * one (#3988): after each "/"; else before each backslash, but not after an escaped space.
 */
function piecesOf(text: string): string[] {
  const slashes = text.split(/(?<=\/)(?!$)/);
  if (slashes.length > 1) return slashes;
  const pieces: string[] = [];
  let before: Unit | undefined;
  for (const unit of unitsOf(text)) {
    const last = pieces.length - 1;
    if (last >= 0 && !(unit.escape && before && !escapedSpace(before))) pieces[last] += unit.text;
    else pieces.push(unit.text);
    before = unit;
  }
  return pieces;
}

/**
 * A piece wider than the box, which a line may end anywhere in but inside a backslash's escape, nor
 * between an escaped space and what it is joined to (#3988).
 */
function escapesKept(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let plain = "";
  const units = unitsOf(text);
  for (let at = 0; at < units.length; at++) {
    const unit = units[at];
    if (!unit) continue;
    if (!unit.escape) {
      plain += unit.text;
      continue;
    }
    const next = units[at + 1];
    const joined = escapedSpace(unit) && next !== undefined && !escapedSpace(next);
    if (plain !== "") parts.push(plain);
    plain = "";
    parts.push(
      <span key={at} className="own-ask-escaped">
        {joined ? unit.text + next.text : unit.text}
      </span>,
    );
    if (joined) at++;
  }
  if (plain !== "") parts.push(plain);
  return parts;
}

/**
 * The runs and pieces `Whole` draws in `element` that are wider than its box. Kept whole, such a run
 * would take the whole width for its last line too, and push what follows it to a line of its own.
 */
function useWide(element: RefObject<HTMLElement | null>, text: string): ReadonlySet<string> {
  const [wide, setWide] = useState<ReadonlySet<string>>(() => new Set());
  // Where a scrollbar takes room, drawing a run in pieces can take away the scrollbar that made it
  // too wide (#3988): while the text and the width of the box it scrolls in stay, a run once wide
  // stays wide, so the two can't undo each other.
  const found = useRef({ text: "", width: 0, wide: new Set<string>() });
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
      const outer = (box.parentElement ?? box).offsetWidth;
      if (found.current.text !== text || found.current.width !== outer) {
        found.current = { text, width: outer, wide: new Set() };
      }
      const range = document.createRange();
      const next = new Set<string>(found.current.wide);
      for (const kept of box.querySelectorAll("[data-kept]")) {
        let width = 0;
        // Its text alone: a piece drawn in it has a box of its own, counted again by its range.
        const texts = document.createTreeWalker(kept, NodeFilter.SHOW_TEXT);
        for (let each = texts.nextNode(); each; each = texts.nextNode()) {
          range.selectNodeContents(each);
          for (const line of range.getClientRects()) width += line.width;
        }
        if (width > room + 0.5) next.add(kept.textContent ?? "");
      }
      found.current.wide = next;
      setWide((was) =>
        was.size === next.size && [...next].every((each) => was.has(each)) ? was : next,
      );
    },
    // Measured again once it draws a wide run's pieces.
    `${text}\u0000${[...wide].join("\u0000")}`,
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
 * Brings what has the focus on a card into view, with all its answers and what they cover when it is
 * one of them or a Details link, scrolled no further than that (#3988): a focus scrolls what it
 * reaches to the middle of the box, which can put what the card would do out of view, and with it
 * the answers and the focus. A part taller than the box shows its start, where it is read from.
 */
function inPlace(part: HTMLElement) {
  part.closest(".own-ask-actions")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  part.scrollIntoView({ block: "nearest", inline: "nearest" });
  const view = scrollerOf(part)?.getBoundingClientRect();
  if (view && part.getBoundingClientRect().top < view.top - 0.5) {
    part.scrollIntoView({ block: "start", inline: "nearest" });
  }
  const card = part.closest<HTMLElement>(".own-ask-card");
  if (card && !part.closest(".own-ask-actions")) {
    const outer = scrollerOf(card);
    if (outer) {
      const band = shownIn(outer);
      const topClear = band.top + (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
      const bottomClear = card.hasAttribute("data-more-below")
        ? band.bottom - cardFadeOf(outer)
        : band.bottom;
      const at = part.getBoundingClientRect();
      const isCommandBox =
        card.getAttribute("data-kind") === "command" && part.classList.contains("own-ask-shown");
      const valueEl = part.classList.contains("own-ask-shown")
        ? part.querySelector<HTMLElement>('[data-testid="own-ask-value"]')
        : null;
      const lines = !isCommandBox && valueEl ? linesToSee(valueEl) : [];
      const vTop = valueEl ? valueEl.getBoundingClientRect().top : 0;
      const first = lines[0];
      const last = lines.at(-1);
      const visibleLines =
        first && last && vTop + first.top >= at.top - 1 && vTop + last.bottom <= at.bottom + 1;
      const targetTop = visibleLines ? vTop + first.top : at.top;
      const targetBottom = visibleLines ? vTop + last.bottom : at.bottom;
      if (targetBottom > bottomClear) {
        outer.scrollTop += Math.min(targetBottom - bottomClear, Math.max(0, targetTop - topClear));
      } else if (targetTop < topClear) {
        outer.scrollTop -= topClear - targetTop;
      }
    }
  }
}

/** Focuses an answer, or a card's command, as `inPlace` brings it into view. */
export function focusInPlace(part: HTMLElement | undefined | null) {
  if (!part) return;
  part.focus({ preventScroll: true });
  inPlace(part);
}

/** Reached by keyboard, as `inPlace` brings it into view; a press with the pointer scrolls nothing. */
function keyedInPlace(event: FocusEvent<HTMLElement>) {
  if (event.currentTarget.matches(":focus-visible")) inPlace(event.currentTarget);
}

/**
 * Where a box brings what it holds into view, in the window: below its top and above its foot, the
 * padding at its end (its scroll padding, styles.css) and, while more of a card is below, the solid
 * foot of the card's fade.
 */
function shownIn(scroller: HTMLElement) {
  const start = scroller.getBoundingClientRect().top + scroller.clientTop;
  const foot = Number.parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
  const edge = Math.min(start + scroller.clientHeight, window.innerHeight);
  return {
    top: Math.max(start, 0),
    bottom: Math.min(edge, start + scroller.clientHeight - foot),
    edge,
  };
}

type Span = { top: number; bottom: number };

/** How far past its box's edge a card reaches before it fades there, in px. */
const MORE_BELOW = 1;

/** Minimum outer box height that leaves room for readable lines above the card-foot fade. */
const MIN_FADE_BOX = 56;

/** Card-foot fade height in `scroller`: 24 px normally, tapering only in very short boxes. */
function cardFadeOf(scroller: HTMLElement): number {
  const band = shownIn(scroller);
  return Math.max(0, Math.min(BODY_FADE, Math.floor(band.bottom - band.top - 48)));
}

/** Marks a card that reaches past its box's `edge`, where its fade shows (styles.css). */
function markMoreBelow(card: HTMLElement, scroller: HTMLElement, edge: number) {
  card.toggleAttribute(
    "data-more-below",
    scroller.clientHeight >= MIN_FADE_BOX &&
      card.getBoundingClientRect().bottom > edge + MORE_BELOW,
  );
}

/** Whether `most` px of `part`, or all of a shorter one, shows in `band`, or as much as it holds. */
function showsIn(part: Span, band: Span, most = Number.POSITIVE_INFINITY) {
  return (
    Math.min(part.bottom, band.bottom) - Math.max(part.top, band.top) >=
    Math.min(part.bottom - part.top, most, band.bottom - band.top) - 1
  );
}

/**
 * Where a card's part can be seen in the window: in its box down to the box's edge, or, while the
 * card's fade is drawn, above the fade's solid foot.
 */
function seenIn(scroller: HTMLElement, card: Element | null): Span {
  const band = shownIn(scroller);
  return card?.hasAttribute("data-more-below") ? band : { top: band.top, bottom: band.edge };
}

/** Height of the top and bottom fades on `.own-ask-body-frame` (styles.css). */
const BODY_FADE = 24;

/**
 * Whether Enter or Space on `part`, an answer or a Details link, only brings it into view: one not
 * wholly seen, past its box's edge or top or under a fade, is never pressed unseen (#3942). A later
 * press acts on it.
 */
function keyedOutOfView(event: KeyboardEvent<HTMLElement>, part: HTMLElement) {
  if (event.key !== "Enter" && event.key !== " ") return false;
  const card = part.closest<HTMLElement>(".own-ask-card");
  const inner = scrollerOf(part);
  const outer = card ? scrollerOf(card) : null;
  const bands: Span[] = [];
  if (inner && inner !== outer) {
    const at = inner.getBoundingClientRect();
    const isBody = inner.classList.contains("own-ask-body");
    const topFade = isBody && inner.scrollTop > 1 ? BODY_FADE : 0;
    const bottomFade =
      isBody && inner.scrollTop + inner.clientHeight < inner.scrollHeight - 1 ? BODY_FADE : 0;
    bands.push({
      top: Math.max(at.top + inner.clientTop + topFade, 0),
      bottom: Math.min(
        at.top + inner.clientTop + inner.clientHeight - bottomFade,
        window.innerHeight,
      ),
    });
  }
  if (outer) bands.push(seenIn(outer, card));
  if (bands.length === 0) return false;
  const band = {
    top: Math.max(...bands.map((each) => each.top)),
    bottom: Math.min(...bands.map((each) => each.bottom)),
  };
  if (showsIn(part.getBoundingClientRect(), band)) return false;
  event.preventDefault();
  inPlace(part);
  return true;
}

/** What gave a click: one a key gives has no count of presses. */
const clickedBy = (event: MouseEvent<HTMLElement>) => (event.detail === 0 ? "key" : "pointer");

/**
 * Whether Enter or Space on an answer answers nothing: one that only brings it into view, one held,
 * or one pressed while the answers take none.
 */
function keyHeldBack(event: KeyboardEvent<HTMLElement>, answer: HTMLElement, waiting: boolean) {
  const held = keyedOutOfView(event, answer) || waiting || event.repeat;
  if (held) event.preventDefault();
  return held;
}

/** Part of a command's text as drawn, from the top of the text. */
interface Drawn {
  top: number;
  bottom: number;
}

/**
 * A command's first two lines with anything to see, as drawn; none where no line has anything
 * (#3988). Blank lines before or between them have nothing to read.
 */
function linesToSee(text: HTMLElement): Drawn[] {
  const at = text.getBoundingClientRect();
  const lines: Drawn[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && lines.length < 3; node = walker.nextNode()) {
    for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, run.index);
      range.setEnd(node, run.index + run[0].length);
      for (const rect of range.getClientRects()) {
        const [top, bottom] = [rect.top - at.top, rect.bottom - at.top];
        const last = lines.at(-1);
        if (last && top < last.bottom - 1) last.bottom = Math.max(last.bottom, bottom);
        else lines.push({ top, bottom });
      }
      if (lines.length > 2) break;
    }
  }
  return lines.slice(0, 2);
}

/** Every visible text line of `element`, in viewport coordinates (falls back to its box in jsdom). */
function allLinesOf(element: HTMLElement): Drawn[] {
  const lines: Drawn[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, run.index);
      range.setEnd(node, run.index + run[0].length);
      for (const rect of range.getClientRects()) {
        if (rect.height < 1) continue;
        const last = lines.at(-1);
        if (last && rect.top < last.bottom - 1) last.bottom = Math.max(last.bottom, rect.bottom);
        else lines.push({ top: rect.top, bottom: rect.bottom });
      }
    }
  }
  if (lines.length > 0) return lines;
  const rect = element.getBoundingClientRect();
  return rect.height >= 1 ? [{ top: rect.top, bottom: rect.bottom }] : [];
}

/** Where `element` shows what it holds, and the most of it any scroll could show (`room`). */
interface View extends Drawn {
  room: number;
}

/**
 * The part of the window `element` shows what it holds in: its own box, cut by every box around it
 * that clips, by active card-foot and outer scroll fades (and body fades when `subtractBodyFade` is
 * true), and by the window. Null where nothing is drawn there, hidden or of no height.
 */
function viewOf(element: HTMLElement, subtractBodyFade = true): View | null {
  let top = 0;
  let bottom = window.innerHeight;
  let room = window.innerHeight;
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    if (at.classList.contains("own-ask-card") && at.hasAttribute("data-more-below")) {
      const outer = scrollerOf(at);
      if (outer) {
        const band = shownIn(outer);
        const fade = cardFadeOf(outer);
        bottom = Math.min(bottom, band.bottom - fade);
        room = Math.min(room, Math.max(0, band.bottom - band.top - fade));
      }
    }
    const style = getComputedStyle(at);
    if (at !== element && style.overflowX === "visible" && style.overflowY === "visible") continue;
    const box = at.getBoundingClientRect();
    let aTop = box.top + at.clientTop;
    let aBottom = aTop + at.clientHeight;
    let aRoom = at.clientHeight;
    if (at.classList.contains("own-ask-body")) {
      if (subtractBodyFade) {
        const moreAbove = at.scrollTop > 1;
        const moreBelow = at.scrollTop + at.clientHeight < at.scrollHeight - 1;
        if (moreAbove) aTop += BODY_FADE;
        if (moreBelow) aBottom -= BODY_FADE;
        if (at.scrollHeight > at.clientHeight + 1) {
          aRoom = Math.max(0, aRoom - (moreAbove && moreBelow ? 2 * BODY_FADE : BODY_FADE));
        }
      }
    } else if (style.maskImage !== "none") {
      aTop += 20;
    }
    top = Math.max(top, aTop);
    bottom = Math.min(bottom, aBottom);
    room = Math.min(room, aRoom);
  }
  return bottom - top >= 1 ? { top, bottom, room } : null;
}

/** What a card would do, where it is drawn in the window now, and the view it is drawn in. */
interface Look {
  parts: Drawn[];
  view: Drawn;
  need: number;
  every: boolean;
  together: boolean;
  mustReachEnd: boolean;
  atEnd: boolean;
  bodyAtTop: boolean;
  bodyAtEnd: boolean;
  layout: string;
}

/**
 * Whether what a card would do has been drawn for the User to read since `question` came (#3988):
 * only in a frame the window painted, each look taken in an animation frame and counted once the
 * next frame finds everything where it was. A layout on the way to another, which no frame
 * painted, never counts. It looks again as anything scrolls or `card`, or the box it is in, changes
 * size, and after each change of the card.
 */
function useDrawnOnce(
  question: string,
  card: RefObject<HTMLElement | null>,
  look: () => Look | null,
) {
  const [drawn, setDrawn] = useState({ question: "", done: false });
  const looks = useRef(look);
  looks.current = look;
  const was = useRef({
    question: "",
    layout: "",
    read: [] as boolean[],
    together: false,
    sawEnd: false,
    sawBodyTop: false,
    where: "",
    frame: 0,
  });
  const sample = useRef(() => {});
  sample.current = () => {
    const now = was.current;
    now.frame = 0;
    const seen = looks.current();
    if (now.question !== question || (seen && seen.layout !== now.layout)) {
      Object.assign(now, {
        question,
        layout: seen?.layout ?? "",
        read: [],
        together: false,
        sawEnd: false,
        sawBodyTop: false,
      });
    }
    const where = seen
      ? `${[seen.view, ...seen.parts]
          .map(({ top, bottom }) => `${Math.round(top)} ${Math.round(bottom)}`)
          .join(",")}|${seen.atEnd ? 1 : 0}|${seen.bodyAtTop ? 1 : 0}|${seen.bodyAtEnd ? 1 : 0}`
      : "";
    const painted = where !== "" && where === now.where;
    now.where = where;
    if (!painted) {
      if (where !== "") now.frame = requestAnimationFrame(() => sample.current());
      return;
    }
    if (!seen) return;
    const { view, parts, need, every, together, mustReachEnd, atEnd, bodyAtTop, bodyAtEnd } = seen;
    const viewHeight = view.bottom - view.top;
    const whole = parts.map(
      (part) =>
        Math.min(part.bottom, view.bottom) - Math.max(part.top, view.top) >=
        Math.min(part.bottom - part.top, need, viewHeight) - 1,
    );
    whole.forEach((isDrawn, at) => {
      now.read[at] ||= isDrawn;
    });
    now.together ||= whole.every(Boolean);
    if (atEnd) now.sawEnd = true;
    if (bodyAtTop) now.sawBodyTop = true;
    const read = (_: Drawn, at: number) => now.read[at] === true;
    const satisfied = every
      ? (now.together || !together) && parts.every(read) && (!mustReachEnd || now.sawEnd)
      : parts.some(read) || (now.sawBodyTop && bodyAtEnd);
    if (satisfied) {
      setDrawn((before) =>
        before.question === question && before.done ? before : { question, done: true },
      );
    }
  };
  const done = drawn.question === question && drawn.done;
  const check = useRef(() => {});
  check.current = () => {
    const now = was.current;
    if (done || now.frame) return;
    now.where = "";
    now.frame = requestAnimationFrame(() => sample.current());
  };
  useLayoutEffect(() => check.current());
  useEffect(() => {
    const again = () => check.current();
    document.addEventListener("scroll", again, { capture: true, passive: true });
    window.addEventListener("resize", again);
    const observer = new ResizeObserver(again);
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    for (const each of [element, scroller]) if (each) observer.observe(each);
    return () => {
      document.removeEventListener("scroll", again, { capture: true });
      window.removeEventListener("resize", again);
      observer.disconnect();
      cancelAnimationFrame(was.current.frame);
      was.current.frame = 0;
    };
  }, [card]);
  return done;
}

/**
 * What `card` would do, as `useDrawnOnce` looks at it (#3942):
 * - For a command card: rendered/wrapped lines via `allLinesOf` (never `\n` count). When the
 *   command box overflows, its end must be reached (`scrollTop + clientHeight >= scrollHeight - 1`)
 *   and its last non-blank rendered line drawn whole clear of every fade; when it fits without
 *   scrolling, both its first and last rendered lines must be drawn whole clear of every fade.
 * - For any other card: any two lines (or full height if shorter) of the box, facts/title, or
 *   change drawn inside the visible body/card box; or, on a capped body that landed at its top,
 *   reaching the body's end — guaranteeing reachability under any monotonic wheel/keyboard/trackpad
 *   scroll sequence.
 */
function lookAt(
  card: HTMLElement | null,
  body: HTMLElement | null,
  box: HTMLElement | null,
  text: HTMLElement | null,
  named: HTMLElement | null,
): Look | null {
  if (!card) return null;
  if (box && text) {
    const view = viewOf(box, true);
    if (!view) return null;
    const at = text.getBoundingClientRect();
    const rendered = allLinesOf(text);
    const first = rendered[0];
    const last = rendered.at(-1);
    const needsScroll = box.scrollHeight > box.clientHeight + 1;
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
    const boxRect = box.getBoundingClientRect();
    const fallback: Drawn = {
      top: boxRect.top + box.clientTop,
      bottom: boxRect.top + box.clientTop + box.clientHeight,
    };
    const parts = needsScroll
      ? last
        ? [last]
        : [fallback]
      : first && last
        ? first === last
          ? [first]
          : [first, last]
        : [fallback];
    return {
      parts,
      view,
      need: Number.POSITIVE_INFINITY,
      every: true,
      together:
        !needsScroll &&
        first !== undefined &&
        last !== undefined &&
        first !== last &&
        last.top - first.bottom <= (first.bottom - first.top) / 2 &&
        last.bottom - first.top <= view.room + 1,
      mustReachEnd: true,
      atEnd,
      bodyAtTop: false,
      bodyAtEnd: false,
      layout: `${Math.round(at.width)} ${Math.round(at.height)} ${Math.round(box.clientHeight)} ${Math.round(box.scrollHeight)}`,
    };
  }
  const view = viewOf(body ?? card, false);
  if (!view) return null;
  const line =
    (box && Number.parseFloat(getComputedStyle(box).lineHeight)) ||
    (named && Number.parseFloat(getComputedStyle(named).lineHeight)) ||
    18;
  const bodyScrolls = body !== null && body.scrollHeight > body.clientHeight + 1;
  const scroller = !bodyScrolls ? scrollerOf(card) : null;
  const scrollerScrolls = scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1;
  const cardRect = scrollerScrolls ? card.getBoundingClientRect() : null;
  const scrollerRect = scrollerScrolls && scroller ? scroller.getBoundingClientRect() : null;
  return {
    parts: [
      box,
      named ?? card.querySelector(".approval-title"),
      card.querySelector('[data-testid="own-ask-change"]'),
    ].flatMap((part) => {
      if (!part) return [];
      const { top, bottom } = part.getBoundingClientRect();
      return bottom - top >= 1 ? [{ top, bottom }] : [];
    }),
    view,
    need: 2 * line + 6,
    every: false,
    together: false,
    mustReachEnd: false,
    atEnd: false,
    bodyAtTop: bodyScrolls
      ? body.scrollTop <= 1
      : scrollerScrolls && cardRect !== null && scrollerRect !== null && scroller !== null
        ? cardRect.top >= scrollerRect.top + scroller.clientTop - 2
        : false,
    bodyAtEnd: bodyScrolls
      ? body.scrollTop + body.clientHeight >= body.scrollHeight - 1
      : scrollerScrolls && cardRect !== null && scrollerRect !== null && scroller !== null
        ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 ||
          cardRect.bottom <= scrollerRect.top + scroller.clientTop + scroller.clientHeight + 2
        : false,
    layout: "",
  };
}

/**
 * Whether a card's answers take no press yet (`answersWait`), watched after each change of the card
 * and as it or the window changes size.
 */
function useAnswersWait(
  question: string,
  card: RefObject<HTMLElement | null>,
  toolbar: RefObject<HTMLElement | null>,
  allowShown = true,
) {
  // Just come into view, or drawn anywhere new on it, its answers take no press, nor the focus a
  // press gives: one meant for what was there before never answers.
  const [waiting, setWaiting] = useState(true);
  const wait = useRef<ReturnType<typeof answersWait> | null>(null);
  wait.current ??= answersWait(setWaiting);
  const settledUnseen = useRef({ question: "", unseen: false });
  if (settledUnseen.current.question !== question) {
    settledUnseen.current = { question, unseen: false };
  }
  if (!waiting && !allowShown) settledUnseen.current.unseen = true;
  const watch = useRef(() => {});
  watch.current = () => {
    const element = card.current;
    const row = toolbar.current;
    if (element && row) {
      wait.current?.seen(
        answersPlace(
          `${question}\u0000${settledUnseen.current.unseen && allowShown ? 1 : 0}`,
          element,
          row.children,
        ),
      );
    }
  };
  useLayoutEffect(() => watch.current());
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const moved = () => watch.current();
    const observer = new ResizeObserver(moved);
    observer.observe(element);
    // A zoom changes no size the card measures in, only how large it is drawn.
    window.addEventListener("resize", moved);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", moved);
      wait.current?.dispose();
    };
  }, [card]);
  return waiting;
}

/** How far, in CSS pixels, the pointer may move from where it pressed and still be on that spot. */
const SAME_SPOT = 4;

interface Pointed {
  clientX: number;
  clientY: number;
}

/** An answer that grants something lasting, with Details to open. */
type Lasting = Extract<NoteAnswer, "suggested" | "request">;

/**
 * After a pointer's press opens or closes a lasting answer's Details, a press on that spot does the
 * same again, whatever has been drawn there since, and never answers (#3988): the spot holds until
 * the pointer moves off it, a press or a tap lands elsewhere, a key is pressed or a wheel scrolls.
 */
function sameSpot() {
  let spot: { x: number; y: number; kind: Lasting } | null = null;
  let on = false;
  const near = (event: Pointed) =>
    spot !== null && Math.hypot(event.clientX - spot.x, event.clientY - spot.y) <= SAME_SPOT;
  const holds = (event: Pointed & { detail: number }) => on && event.detail > 0 && near(event);
  return {
    /** Details toggled: by a pointer's press at `event`, or by a key or a screen reader's action. */
    toggled(event: Pointed & { detail: number }, kind: Lasting) {
      spot = event.detail > 0 ? { x: event.clientX, y: event.clientY, kind } : null;
    },
    /** Whether a click is a press on the spot, which only toggles Details again. */
    holds,
    down(event: Pointed) {
      on = near(event);
      if (!on) spot = null;
    },
    mouseDown(event: { preventDefault: () => void }) {
      if (on) event.preventDefault();
    },
    /** The Details a click toggles again in place of what it is on, where it is on the spot. */
    click(event: Pointed & { detail: number }): Lasting | null {
      const kind = holds(event) ? (spot?.kind ?? null) : null;
      on = false;
      return kind;
    },
    moved(event: Pointed) {
      if (!near(event)) spot = null;
    },
    ended() {
      spot = null;
      on = false;
    },
  };
}

/**
 * Whether a lasting answer's Details text opens inside the scrolling upper body above the pinned
 * answers and covers line: where the box grows upward, keeps a card whole at its foot, or already
 * caps the upper body, opening there leaves the Details link where it was pressed (#3942, #3988).
 */
function opensAbove(card: HTMLElement, body: HTMLElement | null): boolean {
  const scroller = scrollerOf(card);
  if (!scroller) return true;
  const style = getComputedStyle(scroller);
  const bodyCapped = body?.hasAttribute("data-capped") ?? false;
  const bodyFull = bodyCapped && body !== null && body.scrollHeight > body.clientHeight + 1;
  const grows =
    scroller.scrollHeight <= scroller.clientHeight + 1 &&
    Number.parseFloat(style.maxHeight) > scroller.clientHeight + 1;
  const top =
    scroller.getBoundingClientRect().top +
    scroller.clientTop +
    (Number.parseFloat(style.paddingTop) || 0);
  const foot =
    scroller.getBoundingClientRect().top +
    scroller.clientTop +
    scroller.clientHeight -
    (Number.parseFloat(style.paddingBottom) || 0);
  const at = card.getBoundingClientRect();
  const cardFull = at.height >= foot - top - 1;
  if (bodyFull || (bodyCapped && cardFull)) return true;
  return grows || (at.bottom > foot - 2 && !cardFull);
}

/**
 * Visible text lines inside `body`, in `body`'s scroll-content coordinates (0 = content top),
 * skipping `.sr-only` nodes and lines clipped outside an inner clipping box (`.own-ask-shown`,
 * clamped `.own-ask-purpose`).
 */
function bodyTextLines(body: HTMLElement): Drawn[] {
  const bRect = body.getBoundingClientRect();
  const origin = bRect.top + body.clientTop - body.scrollTop;
  const clipRectOf = (el: HTMLElement): Drawn | null => {
    let top = Number.NEGATIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    for (let at: HTMLElement | null = el; at && at !== body; at = at.parentElement) {
      if (getComputedStyle(at).overflowY === "visible") continue;
      const box = at.getBoundingClientRect();
      top = Math.max(top, box.top + at.clientTop);
      bottom = Math.min(bottom, box.top + at.clientTop + at.clientHeight);
    }
    return Number.isFinite(top) || Number.isFinite(bottom) ? { top, bottom } : null;
  };
  const raw: Drawn[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(".sr-only")) continue;
    const clip = clipRectOf(parent);
    for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, run.index);
      range.setEnd(node, run.index + run[0].length);
      for (const rect of range.getClientRects()) {
        if (rect.height < 1) continue;
        if (clip && (rect.bottom <= clip.top + 0.5 || rect.top >= clip.bottom - 0.5)) continue;
        raw.push({ top: rect.top - origin, bottom: rect.bottom - origin });
      }
    }
  }
  raw.sort((a, b) => a.top - b.top);
  const merged: Drawn[] = [];
  for (const line of raw) {
    const last = merged.at(-1);
    if (last && line.top < last.bottom - 1) {
      last.bottom = Math.max(last.bottom, line.bottom);
    } else {
      merged.push({ ...line });
    }
  }
  return merged;
}

/** Total vertical padding of `.own-ask-value` inside `.own-ask-shown`. */
function valuePadY(valueText: HTMLElement | null): number {
  if (!valueText) return 12;
  const style = getComputedStyle(valueText);
  const top = Number.parseFloat(style.paddingTop);
  const bottom = Number.parseFloat(style.paddingBottom);
  return (Number.isFinite(top) ? top : 6) + (Number.isFinite(bottom) ? bottom : 6);
}

/**
 * Span in `body`'s scroll-content coordinates of a command box to keep clear of body fades
 * (#3942): for a short command that does not scroll, all rendered text lines (falling back to the
 * first two lines only when `twoLinesOnly` is set after the command has already been read); for an
 * overflowing command box, its three rendered rows of text so no body fade overlaps any row of the
 * three-row box.
 */
function targetSpanInBody(
  body: HTMLElement,
  shown: HTMLElement | null,
  valueText: HTMLElement | null,
  twoLinesOnly = false,
): Drawn | null {
  if (!shown) return null;
  const bRect = body.getBoundingClientRect();
  const origin = bRect.top + body.clientTop - body.scrollTop;
  const sRect = shown.getBoundingClientRect();
  const sTop = sRect.top + shown.clientTop;
  const sBottom = sTop + shown.clientHeight;
  const overflows = shown.scrollHeight > shown.clientHeight + 1;
  if (!overflows && valueText) {
    if (twoLinesOnly) {
      const vTop0 = valueText.getBoundingClientRect().top + shown.scrollTop;
      const lines = linesToSee(valueText);
      const first = lines[0];
      const last = lines.at(-1);
      if (first && last && vTop0 + first.top >= sTop - 1 && vTop0 + last.bottom <= sBottom + 1) {
        return { top: vTop0 + first.top - origin, bottom: vTop0 + last.bottom - origin };
      }
    } else {
      const lines = allLinesOf(valueText);
      const first = lines[0];
      const last = lines.at(-1);
      if (first && last && first.top >= sTop - 1 && last.bottom <= sBottom + 1) {
        return { top: first.top - origin, bottom: last.bottom - origin };
      }
    }
  }
  const style = valueText ? getComputedStyle(valueText) : null;
  const padTop = style ? Number.parseFloat(style.paddingTop) || 6 : 6;
  const padBottom = style ? Number.parseFloat(style.paddingBottom) || 6 : 6;
  const line = Number.parseFloat(getComputedStyle(valueText ?? shown).lineHeight) || 18;
  const textTop = sTop + padTop;
  const textBottom = Math.max(textTop, Math.min(sBottom - padBottom, textTop + 3 * line));
  return {
    top: textTop - origin,
    bottom: textBottom - origin,
  };
}

/**
 * When a three-row command box is taller than its outer scroller's clear band and the User scrolls
 * the command box to its end while it is on screen, advance the outer scroller so the command's
 * end is not clipped below the scroller's edge (#3942).
 */
function revealCommandEnd(box: HTMLElement, card: HTMLElement | null) {
  if (card?.getAttribute("data-kind") !== "command") return;
  if (box.scrollHeight <= box.clientHeight + 1) return;
  if (box.scrollTop + box.clientHeight < box.scrollHeight - 1) return;
  const outer = scrollerOf(card);
  if (!outer) return;
  const band = shownIn(outer);
  const topClear = band.top + (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
  const bottomClear = card.hasAttribute("data-more-below")
    ? band.bottom - cardFadeOf(outer)
    : band.edge;
  const clearHeight = bottomClear - topClear;
  if (clearHeight < 1 || box.clientHeight <= clearHeight + 1) return;
  const at = box.getBoundingClientRect();
  if (at.bottom <= topClear + 1 || at.top >= bottomClear - 1) return;
  if (at.bottom > bottomClear + 0.5) {
    outer.scrollTop += Math.ceil(at.bottom - bottomClear);
  }
}

/** Every line of a non-command card's whole sentence (title + facts), in `body` scroll coordinates. */
function sentenceLinesInBody(body: HTMLElement, named: HTMLElement | null): Drawn[] {
  const bRect = body.getBoundingClientRect();
  const origin = bRect.top + body.clientTop - body.scrollTop;
  const title = body.querySelector<HTMLElement>(".approval-title");
  return [title, named]
    .filter((el): el is HTMLElement => el !== null)
    .flatMap((el) => allLinesOf(el))
    .map(({ top, bottom }) => ({ top: top - origin, bottom: bottom - origin }));
}

/**
 * Chooses the capped height and landing scroll of `.own-ask-body` so the pinned answers foot and
 * the part to read show with no sub-half-line slivers at either cut (#3942). For non-command cards,
 * landing always stays at the top (`landingScroll = 0`) and never scrolls past the title. Returns
 * `bodyMax: null` when the box is too short and either lasting answers must drop or the whole card
 * must scroll.
 */
function planBodyLayout(
  body: HTMLElement,
  maxBody: number,
  command: boolean,
  target: Drawn | null,
  sentenceLines: Drawn[],
  lines: Drawn[],
): { bodyMax: number | null; landingScroll: number } {
  if (maxBody <= 0) return { bodyMax: null, landingScroll: 0 };
  const scrollH = body.scrollHeight;
  if (scrollH <= maxBody + 1) return { bodyMax: maxBody, landingScroll: 0 };

  // Snap with a small margin above 50% so subpixel zoom rounding never leaves a <50% sliver.
  const sliverAt = (cut: number, edge: "top" | "bottom") =>
    lines.find((line) => {
      const h = line.bottom - line.top;
      if (h < 1 || line.top >= cut - 0.5 || line.bottom <= cut + 0.5) return false;
      const shown = edge === "top" ? line.bottom - cut : cut - line.top;
      return shown < h * 0.55;
    });

  if (!command) {
    let height = maxBody;
    const bot = sliverAt(height, "bottom");
    if (bot) height = Math.floor(bot.top);
    const needed = sentenceLines[1] ?? sentenceLines[0];
    if (height <= 0 || !needed) return { bodyMax: null, landingScroll: 0 };
    const hasBottomFade = height < scrollH - 1;
    const clear = needed.bottom <= height - (hasBottomFade ? BODY_FADE : 0) + 0.5;
    if (!clear) return { bodyMax: null, landingScroll: 0 };
    return { bodyMax: height, landingScroll: 0 };
  }

  if (!target) return { bodyMax: null, landingScroll: 0 };

  const targetClearAt = (scroll: number, height: number) => {
    const topFade = scroll > 1 ? BODY_FADE : 0;
    const botFade = scroll + height < scrollH - 1 ? BODY_FADE : 0;
    return target.top >= scroll + topFade - 0.5 && target.bottom <= scroll + height - botFade + 0.5;
  };

  const maxScroll = Math.max(0, scrollH - maxBody);
  const lo = Math.max(0, Math.ceil(target.bottom - maxBody + BODY_FADE - 0.5));
  const hi = Math.floor(target.top - BODY_FADE + 0.5);
  const candidates = new Set<number>([0, maxScroll]);
  if (lo <= hi) {
    const spanStart = Math.max(0, lo);
    const spanEnd = Math.min(scrollH - 1, hi);
    if (spanEnd - spanStart <= 400) {
      for (let s = spanStart; s <= spanEnd; s++) candidates.add(s);
    } else {
      candidates.add(spanStart);
      candidates.add(spanEnd);
      for (const line of lines) {
        const h = line.bottom - line.top;
        for (const s of [
          Math.floor(line.top),
          Math.ceil(line.bottom),
          Math.floor(line.bottom - h * 0.55),
          Math.ceil(line.top + h * 0.55 - maxBody),
        ]) {
          if (s >= spanStart && s <= spanEnd) candidates.add(s);
        }
      }
    }
  }
  if (maxScroll <= hi) {
    const endEnd = Math.min(scrollH - 1, hi, maxScroll + 64);
    for (let s = maxScroll; s <= endEnd; s++) candidates.add(s);
    const endTopSliver = maxScroll > 1 ? sliverAt(maxScroll, "top") : undefined;
    if (endTopSliver) candidates.add(Math.ceil(endTopSliver.bottom));
  }

  let best: { scroll: number; height: number; atEnd: boolean } | null = null;
  for (const scroll of candidates) {
    if (scroll < 0 || scroll >= scrollH) continue;
    if (scroll > 1 && sliverAt(scroll, "top")) continue;
    let height = Math.min(maxBody, scrollH - scroll);
    if (scroll + height < scrollH - 1) {
      const bot = sliverAt(scroll + height, "bottom");
      if (bot) height = Math.floor(bot.top - scroll);
    }
    if (height <= 0) continue;
    if (scroll + height < scrollH - 1 && sliverAt(scroll + height, "bottom")) continue;
    if (!targetClearAt(scroll, height)) continue;
    if (scroll === 0) return { bodyMax: height, landingScroll: 0 };
    const atEnd = scroll + height >= scrollH - 1;
    if (
      best === null ||
      height > best.height ||
      (height === best.height && atEnd && !best.atEnd) ||
      (height === best.height && atEnd === best.atEnd && scroll < best.scroll)
    ) {
      best = { scroll, height, atEnd };
    }
  }

  return best !== null
    ? { bodyMax: best.height, landingScroll: best.scroll }
    : { bodyMax: null, landingScroll: 0 };
}

/**
 * What a card gives up, in turn, where the box it is in is short of room (#3942): 1 the box of the
 * thing itself to two lines, 2 its lasting answers, with what they cover. An answer is never cut:
 * a lasting answer is only offered when what it covers fits beside it in the pinned foot, and Deny
 * and Allow once remain.
 */
type Tight = 0 | 1 | 2;
const BOX_STEPS: readonly Tight[] = [0, 1, 2];
const NO_STEPS: readonly Tight[] = [0, 2];

/**
 * How many times a card may change its own fit while its box stays as it is: each step it gives up
 * or gives back, its purpose's lines and its command's box once each, and a few more for a font
 * that comes late (#3988).
 */
const FIT_PASSES = 8;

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
 * leaves, from twelve lines down to three (a command box never drops below three rendered rows);
 * over the Note, where three would not fit, the box the card is in grows over the Note, up to its
 * top; then the card gives up what `Tight` says, in turn. Where the card still exceeds its box,
 * the upper body caps to line boundaries with top and bottom fades so the answers and what lasting
 * ones cover stay pinned at its foot. A lasting answer and its covers line are one unit: where the
 * pinned foot with the covers line plus the part to read cannot fit, both drop and only Deny and
 * Allow once remain; only a box too short even for that scrolls as one piece. Open Details take no
 * room from any of that: the box grows for them where it can, else the upper body scrolls (#3988).
 * Allow controls show, take a press and take focus only after the part to read (an overflowing
 * command box scrolled to its end, a short command's rendered lines, or for any other card every
 * line of the title and facts sentence) has been drawn whole and clear of every fade (`read`,
 * `useDrawnOnce`); Deny stays visible and reachable at any time. Once `read`, the pinned row stays
 * through any scroll of the upper body, while a whole-card scroll keeps the `short` rule. The
 * half-line cut rule holds in every app-chosen state (landing, Details toggle, zoom or resize
 * settling) without snapping the User's own wheel or keyboard scroll.
 */
function useFit(
  read: boolean,
  command: boolean,
  open: boolean,
  card: RefObject<HTMLElement | null>,
  body: RefObject<HTMLElement | null>,
  purpose: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
  valueText: RefObject<HTMLElement | null>,
  named: RefObject<HTMLElement | null>,
  answers: RefObject<HTMLElement | null>,
  key: string,
  appStateKey: string,
  settled: RefObject<() => void>,
) {
  const [fit, setFit] = useState<{
    room: number | null;
    tight: Tight;
    bodyMax: number | null;
    landingScroll: number;
  }>({
    room: null,
    tight: 0,
    bodyMax: null,
    landingScroll: 0,
  });
  const [seen, setSeen] = useState({ shown: true, reachable: true, short: false });
  const [said, setSaid] = useState(3);
  const [view, setView] = useState("");
  const userScrolledBody = useRef(false);
  const lastAppBodyScroll = useRef(0);
  const lastAppStateKey = useRef(appStateKey);
  if (lastAppStateKey.current !== appStateKey) {
    lastAppStateKey.current = appStateKey;
    userScrolledBody.current = false;
  }
  // What a press opens or closes moves the rest of the card, never what was pressed, until the User
  // scrolls, presses or types again (#3988): a scroll it didn't make, as a screen reader's, ends it.
  const held = useRef<{
    part: HTMLElement;
    top: number;
    at: number;
    bodyAt: number;
    win: string;
  } | null>(null);
  const keepHeld = () => {
    const now = held.current;
    const scroller = card.current ? scrollerOf(card.current) : null;
    if (!now?.part.isConnected || !scroller) return false;
    if (now.win !== `${window.innerWidth} ${window.innerHeight}`) {
      held.current = null;
      return false;
    }
    const inner = body.current;
    if (inner?.contains(now.part)) {
      const by = now.part.getBoundingClientRect().top - now.top;
      if (Math.abs(by) > 0.5 && inner.scrollHeight > inner.clientHeight + 1) {
        inner.scrollTop += by;
      }
      now.bodyAt = inner.scrollTop;
    }
    const by = now.part.getBoundingClientRect().top - now.top;
    if (Math.abs(by) > 0.5) scroller.scrollTop += by;
    now.at = scroller.scrollTop;
    return true;
  };
  // One fitting: what the card needs at each step it has been measured at, while it asks the same
  // and the box it is in keeps its width; and the room it had when it last took a step.
  const fitting = useRef<{
    key: string;
    width: number;
    at: Partial<Record<Tight, number>>;
    took: number | null;
  }>({ key: "", width: 0, at: {}, took: null });
  // How many times the card has changed its own fit since its box last changed from outside: past
  // `FIT_PASSES` it keeps the fit it has, so a fit that undoes the one before can't go on (#3988).
  const passes = useRef({ outside: "", count: 0 });
  const measure = useRef(() => {});
  measure.current = () => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const bodyEl = body.current;
    const actionsEl = answers.current;
    const shown = open ? box.current : null;
    const edges = getComputedStyle(scroller);
    const [head, foot] = [
      Number.parseFloat(edges.paddingTop) || 0,
      Number.parseFloat(edges.paddingBottom) || 0,
    ];
    const at = element.getBoundingClientRect();
    const line = shown
      ? Number.parseFloat(getComputedStyle(valueText.current ?? shown).lineHeight) || 18
      : 18;
    const padY = command ? valuePadY(valueText.current) : 12;
    const minCommandBox = Math.ceil(3 * line + padY);
    const least = shown ? (command ? minCommandBox : (fit.tight >= 1 ? 2 : 3) * line + 12) : 0;
    // What open Details say grows the box the card is in where it can, and is never made room for
    // by the rest of the card: a toggle changes the size of nothing above its link (#3988).
    const opened = [...element.querySelectorAll<HTMLElement>(".own-ask-granted")].reduce(
      (sum, text) =>
        sum +
        text.getBoundingClientRect().height +
        (Number.parseFloat(getComputedStyle(text.parentElement ?? text).rowGap) || 0),
      0,
    );
    const cardBorder = (element.offsetHeight || 0) - (element.clientHeight || 0);
    const actionsHeight = actionsEl ? actionsEl.getBoundingClientRect().height : 0;
    const naturalHeight =
      bodyEl && actionsEl ? bodyEl.scrollHeight + actionsHeight + cardBorder : at.height;
    const rest = naturalHeight - (shown ? shown.getBoundingClientRect().height : 0) - opened;
    const need = head + rest + (shown ? Math.min(least, shown.scrollHeight) : 0) + foot;
    const note = noteScrollerOf(scroller);
    const drawn = note ? scroller.closest<HTMLElement>(".note-ask-box") : null;
    let most = scroller.clientHeight;
    let scrollerMax = scroller.clientHeight;
    // The height of the box the card is in, were no Details open.
    let shut: number | null = null;
    const words = purpose.current;
    if (note && drawn) {
      // It opens upward from the Note's input: its foot stays put as it grows.
      most =
        scroller.getBoundingClientRect().height +
        drawn.getBoundingClientRect().top -
        note.getBoundingClientRect().top;
      // Grown past its own height, 40vh in styles.css.
      const least = (height: number) =>
        Math.ceil(height) +
        (height > window.innerHeight * 0.4
          ? overLine(note, drawn, scroller, Math.min(height, most))
          : 0);
      const leastWithOpen = least(need + opened);
      setStyle(scroller, "--own-ask-least", `${leastWithOpen}px`);
      setStyle(scroller, "--own-ask-limit", `${Math.floor(most)}px`);
      scrollerMax = Math.min(Math.max(window.innerHeight * 0.4, leastWithOpen), Math.floor(most));
      shut = Math.min(Math.max(window.innerHeight * 0.4, least(need)), Math.floor(most));
      // Its fade ends at the Note's top, never over the tabs above it.
      const above = drawn.getBoundingClientRect().top - note.getBoundingClientRect().top;
      setStyle(
        drawn,
        "--own-ask-fade",
        `${Math.round(Math.min(Math.max(above / FADE_REACH, 0), 1) * 100) / 100}`,
      );
    }
    keepHeld();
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
    // Cap the upper body directly (not the <fieldset> via flex, which Blink does not shrink cleanly
    // around sticky ::after) so the card never exceeds its box and the answers and covers line stay
    // pinned at its foot (#3942); falls back to whole-card scrolling when two clear lines don't fit.
    const innerRoom = Math.floor(scrollerMax - head - foot);
    const availableBodyMax = Math.floor(innerRoom - actionsHeight - cardBorder);
    const bodyLines = bodyEl && actionsEl ? bodyTextLines(bodyEl) : [];
    const sentenceLines =
      bodyEl && actionsEl && !command ? sentenceLinesInBody(bodyEl, named.current) : [];
    let bodyLayout =
      bodyEl && actionsEl
        ? planBodyLayout(
            bodyEl,
            availableBodyMax,
            command,
            command ? targetSpanInBody(bodyEl, shown, valueText.current, false) : null,
            sentenceLines,
            bodyLines,
          )
        : { bodyMax: null, landingScroll: 0 };
    if (
      bodyLayout.bodyMax === null &&
      bodyEl &&
      actionsEl &&
      command &&
      read &&
      shown &&
      shown.scrollHeight <= shown.clientHeight + 1
    ) {
      bodyLayout = planBodyLayout(
        bodyEl,
        availableBodyMax,
        true,
        targetSpanInBody(bodyEl, shown, valueText.current, true),
        sentenceLines,
        bodyLines,
      );
    }
    const { bodyMax, landingScroll } = bodyLayout;
    let says = said;
    if (words && shown) {
      // Measured without the purpose's own lines; beside the heading it takes none of its own.
      const tall = Number.parseFloat(getComputedStyle(words).lineHeight) || 20;
      const gap = Number.parseFloat(getComputedStyle(words.parentElement ?? words).rowGap) || 0;
      const own = said === 0 ? 0 : words.getBoundingClientRect().height + gap;
      const above = shown.getBoundingClientRect().top + (bodyEl?.scrollTop ?? 0) - at.top - own;
      const cardOverflows = bodyMax === null && naturalHeight > most - head - foot + 1;
      const fadeLoss = cardOverflows ? BODY_FADE + (edges.maskImage !== "none" ? 20 : 0) : 0;
      const lines = Math.floor(
        (most - head - foot - fadeLoss - above - (command ? minCommandBox : 2 * line + 12) - gap) /
          tall,
      );
      says = Math.min(3, Math.max(0, lines));
    }

    const frame = scroller.getBoundingClientRect();
    const band = shownIn(scroller);
    const { top, bottom, edge } = band;
    const bodyBox = bodyEl?.getBoundingClientRect();
    const partBandAt = (by: number) =>
      bodyEl && bodyBox && bodyMax !== null
        ? {
            top: Math.max(
              top,
              bodyBox.top -
                by +
                bodyEl.clientTop +
                (command && bodyEl.scrollTop > 1 ? BODY_FADE : 0),
            ),
            bottom: Math.min(
              bottom,
              bodyBox.top -
                by +
                bodyEl.clientTop +
                bodyEl.clientHeight -
                (command && bodyEl.scrollTop + bodyEl.clientHeight < bodyEl.scrollHeight - 1
                  ? BODY_FADE
                  : 0),
            ),
          }
        : band;
    const thing = shown?.getBoundingClientRect();
    const parts = (
      command
        ? [shown]
        : [
            shown,
            named.current ?? element.querySelector<HTMLElement>(".approval-title"),
            element.querySelector<HTMLElement>('[data-testid="own-ask-change"]'),
          ]
    ).flatMap((part) => {
      if (!part) return [];
      const rect = part === shown && thing ? thing : part.getBoundingClientRect();
      return rect.height >= 1 ? [{ top: rect.top, bottom: rect.bottom }] : [];
    });
    const shows = (by: number) => {
      const visibleBand = partBandAt(by);
      return parts.some((part) =>
        showsIn({ top: part.top - by, bottom: part.bottom - by }, visibleBand, 2 * line + 6),
      );
    };
    const block = actionsEl;
    const row =
      block?.querySelector('[role="toolbar"] > button:not([hidden])') != null
        ? block.getBoundingClientRect()
        : undefined;
    const reachSpan = command ? minCommandBox : 2 * line + 6;
    const reach =
      row !== undefined &&
      (bodyMax !== null
        ? bodyBox !== undefined && at.height <= bottom - top + 1
        : parts.some(
            (part) =>
              Math.max(row.bottom, Math.min(part.bottom, part.top + reachSpan)) -
                Math.min(row.top, part.top) <=
              bottom - top + 1,
          ));

    const now = fitting.current;
    if (bodyMax !== null) {
      now.at[fit.tight] = Math.min(
        now.at[fit.tight] ?? Number.POSITIVE_INFINITY,
        need,
        Math.floor(most),
      );
    } else if ((now.at[fit.tight] ?? 0) <= most) {
      now.at[fit.tight] = Math.floor(most) + 1;
    }
    const levels = open && !command ? BOX_STEPS : NO_STEPS;
    const step = levels.indexOf(fit.tight);
    const looser = levels[step - 1];
    const tighter = levels[step + 1];
    const mustTighten =
      tighter !== undefined && (bodyMax === null || (tighter === 1 && need > most + 0.5));
    const tight = mustTighten
      ? tighter
      : looser !== undefined &&
          most > (now.took ?? Number.NEGATIVE_INFINITY) + 1 &&
          (now.at[looser] ?? Number.POSITIVE_INFINITY) <= most
        ? looser
        : fit.tight;
    if (tight > fit.tight) now.took = most;
    const cap = Number.parseFloat(getComputedStyle(scroller).maxHeight);
    const view =
      opened > 0 && shut !== null ? shut : Number.isFinite(cap) ? cap : scroller.clientHeight;
    const minRoom = command ? minCommandBox : (tight >= 1 ? 2 : 3) * line + 12;
    const room = shown
      ? Math.round(
          Math.max(minRoom, Math.min(Math.ceil(12 * line + padY), view - head - foot - rest)),
        )
      : null;
    // Its box as it is drawn from outside: over the Note, `most` stays as the box grows; elsewhere
    // the box's own height, which a scrollbar under the card can't change.
    const outer = note && drawn ? most : frame.height;
    const outside = [key, appStateKey, width, outer, window.innerWidth, window.innerHeight]
      .map((each) => (typeof each === "number" ? Math.round(each) : each))
      .join(" ");
    const pass = passes.current;
    if (pass.outside !== outside) {
      Object.assign(pass, { outside, count: 0 });
      userScrolledBody.current = false;
    }
    const changed =
      room !== fit.room ||
      tight !== fit.tight ||
      bodyMax !== fit.bodyMax ||
      landingScroll !== fit.landingScroll ||
      says !== said;
    if (changed) pass.count += 1;
    if (pass.count <= FIT_PASSES) {
      setFit((was) =>
        was.room === room &&
        was.tight === tight &&
        was.bodyMax === bodyMax &&
        was.landingScroll === landingScroll
          ? was
          : { room, tight, bodyMax, landingScroll },
      );
      setSaid(says);
    }
    setView(`${Math.round(scroller.clientHeight)} ${window.innerHeight}`);

    // Reaching an answer by Tab scrolls its block into view: what it would do must stay in view
    // then too.
    const by = !row
      ? 0
      : row.bottom > bottom
        ? row.bottom - bottom
        : row.top < top
          ? row.top - top
          : 0;
    // Too short for what it would do and its answers together, with nothing left to give up, or
    // nothing it gives up for open Details: the answers show once what it would do has been drawn
    // in view, as it scrolls by (#3988).
    const short = !reach && (tight === levels.at(-1) || opened > 0);
    const next = {
      shown: shows(0) || short || (read && bodyMax !== null),
      reachable:
        short ||
        (row !== undefined &&
          row.bottom - row.top <= bottom - top &&
          ((shows(0) && shows(by)) || (read && bodyMax !== null))),
      short,
    };
    setSeen((was) =>
      was.shown === next.shown && was.reachable === next.reachable && was.short === next.short
        ? was
        : next,
    );
    // More of it below, a scroll away: its foot fades, as the box of the thing itself does, down
    // through the box's own foot to its edge, which a sticky fade alone stops short of.
    setStyle(element, "--own-ask-foot", `${foot}px`);
    setStyle(element, "--own-ask-card-fade", `${cardFadeOf(scroller)}px`);
    markMoreBelow(element, scroller, edge);
    // The box's room is settled for this render: what depends on it is measured now, before it is
    // drawn. A frame later, the box of the thing itself would show taller without its line count,
    // its second line read there, then given up (#3942).
    if (!changed || pass.count > FIT_PASSES) settled.current();
  };
  // After each change of the card: a line shown or gone, or a step given up, moves what it needs.
  useLayoutEffect(() => measure.current());
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const measureNow = () => measure.current();
    const release = () => {
      held.current = null;
    };
    const scrolled = (event: Event) => {
      const inner = body.current;
      const outerMoved =
        Math.abs(scroller.scrollTop - (held.current?.at ?? scroller.scrollTop)) > 1;
      const innerMoved =
        inner !== null && Math.abs(inner.scrollTop - (held.current?.bodyAt ?? inner.scrollTop)) > 1;
      if (outerMoved || innerMoved) release();
      if (
        inner &&
        event.target === inner &&
        Math.abs(inner.scrollTop - lastAppBodyScroll.current) > 1
      ) {
        userScrolledBody.current = true;
      }
      measureNow();
    };
    const ends = ["wheel", "pointerdown", "touchstart", "keydown", "resize"] as const;
    for (const kind of ends)
      window.addEventListener(kind, release, { capture: true, passive: true });
    const focused = (event: globalThis.FocusEvent) => {
      if (held.current && event.target !== held.current.part) release();
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        element.contains(target) &&
        target.matches(".own-ask-shown, [data-testid='own-ask-facts']") &&
        target.matches(":focus-visible")
      ) {
        inPlace(target);
      }
    };
    window.addEventListener("focusin", focused, { capture: true, passive: true });
    // Moved in its box by what is above it, with no scroll and no change of size (at the top of the
    // box nothing anchors the scroll): its fade comes or goes as it comes to reach past the line
    // `MORE_BELOW` px past the box's edge, or stops. Its foot only meeting the line, where it
    // doesn't fade, counts as touching it: the second threshold is the least part of it past it.
    // The line is placed from the box's top, so again whenever the box's height changes.
    let crossing: IntersectionObserver | null = null;
    let watched = Number.NaN;
    const watch = () => {
      if (scroller.clientHeight === watched) return;
      watched = scroller.clientHeight;
      crossing?.disconnect();
      crossing = new IntersectionObserver(
        () => markMoreBelow(element, scroller, shownIn(scroller).edge),
        {
          root: scroller,
          rootMargin: `${-(watched + MORE_BELOW)}px 0px 100% 0px`,
          threshold: [0, 1e-9],
        },
      );
      crossing.observe(element);
    };
    watch();
    const observer = new ResizeObserver(() => {
      watch();
      measureNow();
    });
    observer.observe(scroller);
    observer.observe(element);
    scroller.addEventListener("scroll", scrolled, { passive: true });
    // The upper body and the command's own box scroll too, drawing what they hold.
    element.addEventListener("scroll", scrolled, { capture: true, passive: true });
    window.addEventListener("resize", measureNow);
    return () => {
      for (const kind of ends) window.removeEventListener(kind, release, { capture: true });
      window.removeEventListener("focusin", focused, { capture: true });
      observer.disconnect();
      crossing?.disconnect();
      scroller.removeEventListener("scroll", scrolled);
      element.removeEventListener("scroll", scrolled, { capture: true });
      window.removeEventListener("resize", measureNow);
      scroller.style.removeProperty("--own-ask-least");
      scroller.style.removeProperty("--own-ask-limit");
      scroller.closest<HTMLElement>(".note-ask-box")?.style.removeProperty("--own-ask-fade");
    };
  }, [card, body]);
  // Whole in view where it fits; else from its top, so what it would do is passed before its answers.
  // In app-chosen states (landing, Details toggle, zoom/resize settling), `.own-ask-body` snaps to
  // `fit.landingScroll` so neither top nor bottom leaves a sub-half-line cut (#3942).
  // biome-ignore lint/correctness/useExhaustiveDependencies: brought into view again as its fit, app state, or the view's height changes.
  useLayoutEffect(() => {
    const element = card.current;
    const scroller = element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const wasHeld = keepHeld();
    if (!wasHeld) {
      const edges = getComputedStyle(scroller);
      const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop;
      const top = viewTop + (Number.parseFloat(edges.paddingTop) || 0);
      const end = viewTop + scroller.clientHeight - (Number.parseFloat(edges.paddingBottom) || 0);
      const at = element.getBoundingClientRect();
      const by = at.height > end - top ? at.top - top : Math.max(0, at.bottom - end);
      if (Math.abs(by) > 1) scroller.scrollBy({ top: Math.round(by) });
    }
    const inner = body.current;
    if (inner && !userScrolledBody.current) {
      if (fit.bodyMax === null) {
        if (inner.scrollTop !== 0) {
          lastAppBodyScroll.current = 0;
          inner.scrollTop = 0;
          settled.current();
        }
      } else if (
        inner.scrollHeight > inner.clientHeight + 1 &&
        Math.abs(inner.scrollTop - fit.landingScroll) > 1
      ) {
        lastAppBodyScroll.current = fit.landingScroll;
        inner.scrollTop = fit.landingScroll;
        settled.current();
      }
    }
    if (wasHeld) keepHeld();
  }, [fit, view, appStateKey, card, body]);
  const hold = (part: HTMLElement) => {
    const scroller = card.current ? scrollerOf(card.current) : null;
    held.current = {
      part,
      top: part.getBoundingClientRect().top,
      at: scroller?.scrollTop ?? 0,
      bodyAt: body.current?.scrollTop ?? 0,
      win: `${window.innerWidth} ${window.innerHeight}`,
    };
  };
  return {
    ...fit,
    ...seen,
    shown: read && seen.shown,
    reachable: read && seen.reachable,
    said,
    hold,
  };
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

interface CardProps {
  question: NoteQuestion;
  agent: string;
  mindId: string;
  conversationId: string | null;
}

/**
 * The card for a question the User's own AI asks before it does something with a tool of its own
 * (#3653): what it would do, whole; where; and the answers Claude Code's own prompt offers: Deny,
 * its "don't ask again" when it suggests one, in its own words, and Allow once last, as the app's
 * approval cards put them. It never takes the focus: its answers are one Tab stop, entered on Deny
 * by Shift+Tab from the Note's input. Should fitting it to its box fail, the plain card stands in
 * its place: a question is never lost to its layout (#3988).
 */
export function QuestionCard(props: CardProps) {
  return (
    <FitBoundary key={props.question.id} plain={<PlainCard {...props} />}>
      <FittedCard {...props} />
    </FitBoundary>
  );
}

class FitBoundary extends Component<
  { plain: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: true } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    logCaught(error);
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.plain : this.props.children;
  }
}

/**
 * A question's card with nothing fitted to its box (#3988): its heading, what it names, the thing
 * itself whole in a box that scrolls, and Allow once and Deny under it where the AI offers them, one
 * under another, shown once the thing has been read as on the fitted card. A lasting answer needs
 * what it covers read with it, which only the fitted card draws.
 */
function PlainCard({ question, agent, mindId, conversationId }: CardProps) {
  const t = useT();
  const language = useLanguage();
  const titleId = useId();
  const { action } = question;
  const shown = shownOf(action);
  const content = action.content ? visible(action.content).replace(/\n+$/, "") : "";
  const facts = factsWords(t, language, action, agent);
  const card = useRef<HTMLFieldSetElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLPreElement>(null);
  const named = useRef<HTMLParagraphElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const read = useDrawnOnce(question.id, card, () =>
    lookAt(
      card.current,
      body.current,
      box.current,
      action.kind === "command" ? text.current : null,
      named.current,
    ),
  );
  const waiting = useAnswersWait(question.id, card, toolbar, read);
  // As on the fitted card: a press, or a key held, that began while the answers took none never
  // answers when it ends after, nor does a key that brought an answer into view.
  const early = useRef({ pointer: false, key: false });
  return (
    <fieldset
      ref={card}
      aria-labelledby={titleId}
      data-testid="own-ask-card"
      data-mind-id={mindId}
      data-kind={action.kind}
      data-plain
      data-answers-wait={waiting || undefined}
      className="approval-card own-ask-card"
    >
      <div ref={body} className="own-ask-body">
        <div className="approval-head">
          <p id={titleId} className="approval-title">
            <span aria-hidden="true" className="approval-dot" />
            <span className="approval-title-text own-ask-headline">
              {firstLine(t, action, agent)}
            </span>
          </p>
          {facts && (
            <p
              ref={named}
              data-testid="own-ask-facts"
              className="approval-explanation own-ask-facts"
            >
              {facts}
            </p>
          )}
          {action.noDetail && (
            <p data-testid="own-ask-no-detail" className="approval-explanation">
              {t("ownAsk.noDetail", { agent })}
            </p>
          )}
        </div>
        {(shown !== null || content !== "") && (
          <div ref={box} className="own-ask-shown">
            {shown !== null && (
              <pre ref={text} data-testid="own-ask-value" className="own-ask-value own-ask-text">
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
        )}
      </div>
      <div data-unseen={!read || undefined} className="approval-actions own-ask-actions">
        <div
          ref={toolbar}
          role="toolbar"
          aria-label={t("ownAsk.answers", { agent })}
          aria-orientation="vertical"
          data-testid="own-ask-answers"
          data-stacked
          onMouseDown={(event) => {
            if (waiting) event.preventDefault();
          }}
          onPointerDownCapture={() => {
            early.current.pointer = waiting;
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            const pressed = event.target;
            if (pressed instanceof HTMLElement && pressed.parentElement === event.currentTarget) {
              early.current.key = keyHeldBack(event, pressed, waiting);
            }
          }}
          className="own-ask-answers"
        >
          {(["once", "deny"] as const)
            .filter((kind) => question.answers.includes(kind))
            .map((kind) => (
              <button
                key={kind}
                type="button"
                data-testid={`own-ask-${kind}`}
                tabIndex={kind === "deny" || read ? 0 : -1}
                aria-hidden={(kind !== "deny" && !read) || undefined}
                aria-disabled={waiting || undefined}
                onClick={(event) => {
                  if (waiting || early.current[clickedBy(event)]) return;
                  if (
                    kind !== "deny" &&
                    !read &&
                    (card.current?.getBoundingClientRect().height ?? 0) > 0
                  ) {
                    return;
                  }
                  focusNoteAsk(mindId, card.current);
                  if (conversationId) void answerInNote(conversationId, question.id, kind);
                }}
                className={`approval-button ${
                  kind === "once" ? "approval-button--primary" : "approval-button--ghost"
                }`}
              >
                {t(`ownAsk.answer.${kind}`)}
              </button>
            ))}
        </div>
      </div>
    </fieldset>
  );
}

function FittedCard({ question, agent, mindId, conversationId }: CardProps) {
  const t = useT();
  const language = useLanguage();
  const titleId = useId();
  const steersId = useId();
  const { action } = question;
  const [change, setChange] = useState(action.steers !== undefined);
  const [opened, setOpened] = useState(false);
  const command = action.kind === "command";
  const shown = shownOf(action);
  const content = action.content ? visible(action.content).replace(/\n+$/, "") : "";
  // A command is always shown whole (#3942): what the User allows is what runs, which no line of
  // the app's own can say all of, as a shell alias or function of the User's changes it. A skill's
  // arguments, or a tool/step whose arguments arrived only as text content, stay open whole too.
  const always =
    command ||
    (action.kind === "skill" && shown !== null) ||
    ((action.kind === "tool" || action.kind === "other") && content !== "");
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
  const card = useRef<HTMLFieldSetElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const purposeLine = useRef<HTMLParagraphElement>(null);
  const namedLine = useRef<HTMLParagraphElement>(null);
  const shownBox = useRef<HTMLDivElement>(null);
  const valueText = useRef<HTMLPreElement>(null);
  const wide = useWide(valueText, shown ?? "");
  const toolbar = useRef<HTMLDivElement>(null);
  const stackedAt = useStacked(
    toolbar,
    `${question.id}\u0000${language}\u0000${lasting.label}\u0000${untilEnd.label}`,
  );
  const read = useDrawnOnce(question.id, card, () =>
    lookAt(
      card.current,
      body.current,
      open ? shownBox.current : null,
      command ? valueText.current : null,
      namedLine.current,
    ),
  );
  const settledCut = useRef(() => {});
  const fit = useFit(
    read,
    command,
    open,
    card,
    body,
    purposeLine,
    shownBox,
    valueText,
    namedLine,
    actions,
    `${question.id}\u0000${open}\u0000${change}\u0000${language}`,
    `${question.id}\u0000${open}\u0000${change}\u0000${detailed.suggested}\u0000${detailed.request}\u0000${language}`,
    settledCut,
  );
  const waiting = useAnswersWait(question.id, card, toolbar, fit.shown);
  const lastingGone = fit.tight >= 2;
  const isLasting = (kind: NoteAnswer) => kind === "suggested" || kind === "request";
  // Too wide for one row: Deny and Allow once share a row where they fit, each lasting answer under
  // it, as wide as the card (#3988); else every answer stands one under another. Never for Details
  // opened: Details stays where it was pressed.
  const stacked = lastingGone ? stackedAt.short : stackedAt.whole && stackedAt.short;
  const split = !lastingGone && !stackedAt.short && stackedAt.whole;
  // Where a lasting answer's Details open, as `opensAbove` says for the first one opened; closed,
  // only read aloud, they follow what they detail.
  const [opensUp, setOpensUp] = useState(true);
  const grantsOpen = detailed.suggested || detailed.request;
  const purposeTip = useTip(purposeLine);
  const [purposeCut, setPurposeCut] = useState(false);
  useMeasured(
    purposeLine,
    () => {
      const element = purposeLine.current;
      if (element) setPurposeCut(element.scrollHeight > element.clientHeight + 1);
    },
    purposeText,
  );
  // Gone while it has the focus, answered or taken back, it leaves the focus in the Note's input:
  // never on the answers of the card that comes next.
  useLayoutEffect(
    () => () => {
      if (card.current?.contains(document.activeElement)) focusNoteAsk(mindId, card.current);
    },
    [mindId],
  );
  const cut = useCut(shownBox, `${question.id}\u0000${open}`);
  const bodyCut = useCut(
    body,
    `${question.id}\u0000${open}\u0000${change}\u0000${detailed.suggested}\u0000${detailed.request}\u0000${language}\u0000${fit.tight}\u0000${fit.room}\u0000${fit.bodyMax}\u0000${fit.landingScroll}`,
  );
  settledCut.current = () => {
    cut.measure();
    bodyCut.measure();
  };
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
  const drawn = answers.filter(
    (kind) => !(lastingGone && isLasting(kind)) && (kind === "deny" || fit.shown),
  );
  const [chosenAt, setAt] = useState<NoteAnswer>("deny");
  const at = drawn.includes(chosenAt) ? chosenAt : "deny";
  const buttons = useRef(new Map<NoteAnswer, HTMLButtonElement>());
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      focusNoteAsk(mindId, card.current);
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
    focusInPlace(buttons.current.get(next));
  };
  // A press, or a key held, that began while the answers took none never answers when it ends
  // after: it was on its way before the card could be read.
  const early = useRef({ pointer: false, key: false });
  const [spot] = useState(sameSpot);
  // The first press of a double-click: its second press answers only where the first was.
  const firstPress = useRef<EventTarget | null>(null);
  useEffect(() => {
    const pressed = (event: globalThis.MouseEvent) => {
      if (event.detail <= 1) firstPress.current = event.target;
    };
    document.addEventListener("mousedown", pressed, true);
    return () => document.removeEventListener("mousedown", pressed, true);
  }, []);
  const answer = (chosen: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => {
    if (waiting || early.current[clickedBy(event)] || spot.holds(event)) return;
    if (
      chosen !== "deny" &&
      !fit.shown &&
      (card.current?.getBoundingClientRect().height ?? 0) > 0
    ) {
      return;
    }
    const first = firstPress.current;
    if (event.detail > 1 && !(first instanceof Node && event.currentTarget.contains(first))) return;
    focusNoteAsk(mindId, card.current);
    if (conversationId) void answerInNote(conversationId, question.id, chosen);
  };
  // A focused Details link or lasting button keeps focus across layout/zoom changes, or hands
  // focus safely to Deny when zoom drops lasting controls rather than falling to document.body.
  const detailsLinks = useRef(new Map<NoteAnswer, HTMLButtonElement>());
  const refocus = useRef<{ kind: Lasting; role: "details" | "button" } | null>(null);
  const refocusing = useRef(false);
  useLayoutEffect(() => {
    const tracked = refocus.current;
    if (!tracked) return;
    const target =
      tracked.role === "details"
        ? detailsLinks.current.get(tracked.kind)
        : buttons.current.get(tracked.kind);
    const live = target !== undefined && !target.hidden;
    const active = document.activeElement;
    if (live && active === target) return;
    const deny = buttons.current.get("deny");
    if (live && (!active || active === document.body || active === deny)) {
      refocusing.current = true;
      try {
        target.focus({ preventScroll: true });
      } finally {
        refocusing.current = false;
      }
      return;
    }
    if (!live && (!active || active === document.body)) {
      if (deny) {
        refocusing.current = true;
        try {
          deny.focus({ preventScroll: true });
        } finally {
          refocusing.current = false;
        }
      } else {
        refocus.current = null;
        focusNoteAsk(mindId, card.current);
      }
      return;
    }
    if (active && active !== document.body && active !== deny) {
      refocus.current = null;
    }
  });
  const toggleDetails = (kind: Lasting, link: HTMLElement) => {
    if (document.activeElement === link) refocus.current = { kind, role: "details" };
    fit.hold(link);
    if (!detailed.suggested && !detailed.request && card.current) {
      setOpensUp(opensAbove(card.current, body.current));
    }
    setDetailed((was) => ({ ...was, [kind]: !was[kind] }));
  };
  const pressedAgain = useRef((_kind: Lasting) => {});
  pressedAgain.current = (kind) => {
    const link = detailsLinks.current.get(kind);
    if (link) toggleDetails(kind, link);
  };
  // Before anything the press lands on, in the card or out of it as the card moves away under it.
  useEffect(() => {
    const down = (event: PointerEvent) => {
      spot.down(event);
      const tracked = refocus.current;
      if (tracked) {
        const target =
          tracked.role === "details"
            ? detailsLinks.current.get(tracked.kind)
            : buttons.current.get(tracked.kind);
        if (target && event.target instanceof Node && !target.contains(event.target)) {
          refocus.current = null;
        }
      }
    };
    const mouseDown = (event: globalThis.MouseEvent) => spot.mouseDown(event);
    const click = (event: globalThis.MouseEvent) => {
      const kind = spot.click(event);
      if (!kind) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      pressedAgain.current(kind);
    };
    const moved = (event: PointerEvent) => spot.moved(event);
    const ended = () => spot.ended();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("mousedown", mouseDown, true);
    document.addEventListener("click", click, true);
    document.addEventListener("pointermove", moved, { capture: true, passive: true });
    document.addEventListener("keydown", ended, true);
    document.addEventListener("wheel", ended, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("mousedown", mouseDown, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("pointermove", moved, true);
      document.removeEventListener("keydown", ended, true);
      document.removeEventListener("wheel", ended, true);
    };
  }, [spot]);
  // Where two lasting answers are offered, the Details text of each starts with its words (#3988).
  const twoLasting = drawn.filter(isLasting).length > 1;
  const grantsText = (kind: NoteAnswer) => {
    const { id, words } = grantsOf(kind);
    if (!words || lastingGone || !isLasting(kind)) return null;
    return (
      <Grants
        key={`${question.id}${kind}grants`}
        id={id}
        words={words}
        open={detailed[kind]}
        answer={twoLasting ? (kind === "suggested" ? lasting.label : untilEnd.label) : null}
      />
    );
  };
  const coversOf = (kind: NoteAnswer) => {
    const { words } = grantsOf(kind);
    if (!words || lastingGone || !isLasting(kind)) return null;
    return (
      <Covers
        key={`${question.id}${kind}`}
        kind={kind}
        words={words}
        open={detailed[kind]}
        unseen={!fit.shown}
        link={(element) => {
          if (element) detailsLinks.current.set(kind, element);
          else detailsLinks.current.delete(kind);
        }}
        toggle={(event) => {
          if (spot.holds(event)) return;
          spot.toggled(event, kind);
          toggleDetails(kind, event.currentTarget);
        }}
        onFocus={(event) => {
          refocus.current = { kind, role: "details" };
          if (!refocusing.current) keyedInPlace(event);
        }}
        onBlur={(event) => {
          if (event.relatedTarget !== null) refocus.current = null;
        }}
      />
    );
  };
  const coversBlocks = (["suggested", "request"] as const).flatMap((kind) => {
    if (!question.answers.includes(kind)) return [];
    const block = coversOf(kind);
    return block ? [block] : [];
  });
  const grantsBlocks = (["suggested", "request"] as const).flatMap((kind) => {
    if (!question.answers.includes(kind)) return [];
    const block = grantsText(kind);
    return block ? [block] : [];
  });
  const runs = [
    ...(action.background ? [t("ownAsk.runs.background")] : []),
    ...(action.unsandboxed ? [t("ownAsk.runs.unsandboxed", { agent })] : []),
  ];
  const line = firstLine(t, action, agent);
  const facts = factsWords(t, language, action, agent);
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
      data-short={fit.short || undefined}
      data-beside={(command && fit.said === 0) || undefined}
      data-answers-wait={waiting || undefined}
      className="approval-card own-ask-card"
    >
      <div
        data-more-above={bodyCut.above || undefined}
        data-more-below={bodyCut.below || undefined}
        className="own-ask-body-frame"
      >
        <div
          ref={body}
          tabIndex={bodyCut.above || bodyCut.below || fit.short ? 0 : undefined}
          onScroll={bodyCut.measure}
          data-capped={fit.bodyMax !== null || undefined}
          style={fit.bodyMax !== null ? { maxHeight: fit.bodyMax } : undefined}
          className="own-ask-body"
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
                // Past three lines, the rest of it is a focus or a resting pointer away.
                tabIndex={purposeCut ? 0 : undefined}
                onFocus={purposeCut ? purposeTip.show : undefined}
                onBlur={purposeTip.blur}
                onPointerMove={purposeCut ? purposeTip.point : undefined}
                onPointerLeave={purposeTip.leave}
                style={fit.said < 3 ? { WebkitLineClamp: Math.max(fit.said, 1) } : undefined}
                className="approval-explanation own-ask-purpose"
              >
                {purposeText}
              </p>
            )}
            {command && purposeCut && purposeTip.shown && purposeLine.current && (
              <TipPopover anchor={purposeLine.current} tip={purposeTip}>
                <span data-testid="own-ask-purpose-whole">{purposeText}</span>
              </TipPopover>
            )}
            {facts && (
              <p
                ref={namedLine}
                data-testid="own-ask-facts"
                // As a command's box: reached first where it can't show with the answers (#3988).
                tabIndex={fit.short && !command ? 0 : undefined}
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
            {action.noDetail && (
              <p data-testid="own-ask-no-detail" className="approval-explanation">
                {t("ownAsk.noDetail", { agent })}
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
                    // Where it can't show with the answers, Shift+Tab from the Note's input reaches it
                    // first, and Tab goes on from it to them (#3988).
                    tabIndex={isCut || fit.short ? 0 : undefined}
                    aria-describedby={isCut && lineCount > 1 ? linesId : undefined}
                    onScroll={(event) => {
                      cut.measure();
                      revealCommandEnd(event.currentTarget, card.current);
                    }}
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
          {opensUp && grantsBlocks.length > 0 && (
            <div
              data-open={grantsOpen || undefined}
              data-separated={(!details && grantsOpen) || undefined}
              className="own-ask-grants-box"
            >
              {grantsBlocks}
            </div>
          )}
        </div>
      </div>
      <div
        ref={actions}
        data-unseen={!fit.shown || undefined}
        className="approval-actions own-ask-actions"
      >
        {coversBlocks}
        <div
          ref={toolbar}
          role="toolbar"
          aria-label={t("ownAsk.answers", { agent })}
          aria-orientation={stacked ? "vertical" : "horizontal"}
          data-split={split || undefined}
          data-testid="own-ask-answers"
          data-stacked={stacked || undefined}
          onMouseDown={(event) => {
            if (waiting) event.preventDefault();
          }}
          onPointerDownCapture={() => {
            early.current.pointer = waiting;
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            const pressed = [...buttons.current.values()].find((each) => each === event.target);
            if (pressed) early.current.key = keyHeldBack(event, pressed, waiting);
          }}
          onKeyDown={move}
          // Coming back to the answers always lands on Deny, never on the last one pointed at.
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAt("deny");
          }}
          data-count={drawn.length}
          className="own-ask-answers"
        >
          {answers.map((kind) => {
            const allowHidden = kind !== "deny" && !fit.shown;
            return (
              <button
                key={kind}
                ref={(element) => {
                  if (element) buttons.current.set(kind, element);
                  else buttons.current.delete(kind);
                }}
                type="button"
                hidden={lastingGone && isLasting(kind)}
                data-lasting={isLasting(kind) || undefined}
                tabIndex={
                  kind === "deny"
                    ? kind === at
                      ? 0
                      : -1
                    : fit.reachable && fit.shown && kind === at
                      ? 0
                      : -1
                }
                aria-hidden={allowHidden || undefined}
                data-testid={`own-ask-${kind}`}
                aria-describedby={
                  grantsOf(kind).words && !lastingGone ? grantsOf(kind).id : undefined
                }
                onFocus={(event) => {
                  setAt(kind);
                  if (isLasting(kind)) refocus.current = { kind, role: "button" };
                  if (!refocusing.current) keyedInPlace(event);
                }}
                onBlur={(event) => {
                  if (isLasting(kind) && event.relatedTarget !== null) refocus.current = null;
                }}
                aria-disabled={waiting || undefined}
                onMouseDown={(event) => {
                  if (waiting) event.preventDefault();
                }}
                onClick={(event) => answer(kind, event)}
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
            );
          })}
        </div>
        {!opensUp && grantsBlocks}
      </div>
      <div aria-hidden="true" className="own-ask-fade-foot" />
    </fieldset>
  );
}

/**
 * What a lasting answer covers, in a few words, pinned beside its button; every part of it whole,
 * each with where it is kept, one press away (`Grants`).
 */
function Covers({
  kind,
  words,
  open,
  unseen,
  link,
  toggle,
  onFocus,
  onBlur,
}: {
  kind: Lasting;
  words: LastingWords;
  open: boolean;
  unseen: boolean;
  link: (element: HTMLButtonElement | null) => void;
  toggle: (event: MouseEvent<HTMLButtonElement>) => void;
  onFocus: (event: FocusEvent<HTMLButtonElement>) => void;
  onBlur: (event: FocusEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const language = useLanguage();
  // Its last word, the dot and Details wrap as one: no line ends at the dot, none holds Details alone.
  const [head, last] = lastWord(words.covers ?? "", language);
  return (
    <div
      data-testid="own-ask-covers"
      data-for={kind}
      aria-hidden={unseen || undefined}
      className="own-ask-covers"
    >
      <p className="own-ask-grants">
        {words.more ? head : words.covers}
        {words.more && (
          <span className="own-ask-whole">
            {last}
            {" · "}
            <button
              ref={link}
              type="button"
              tabIndex={unseen ? -1 : undefined}
              data-testid="own-ask-covers-more"
              aria-expanded={open}
              data-other={t(open ? "ownAsk.covers.details" : "ownAsk.covers.hide")}
              onFocus={onFocus}
              onBlur={onBlur}
              onKeyDown={(event) => {
                // Held, it toggles once.
                if (event.repeat && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                } else keyedOutOfView(event, event.currentTarget);
              }}
              onClick={toggle}
              className="own-ask-link"
            >
              {t(open ? "ownAsk.covers.hide" : "ownAsk.covers.details")}
            </button>
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * Everything a lasting answer grants, once its Details are open, and always to a screen reader, as
 * the button's description; led by the answer's own words where `answer` names it, which the
 * button's description needs no second time.
 */
function Grants({
  id,
  words,
  open,
  answer,
}: {
  id: string;
  words: LastingWords;
  open: boolean;
  answer: string | null;
}) {
  const t = useT();
  return (
    <p
      id={id}
      data-testid="own-ask-grants"
      className={open ? "own-ask-grants own-ask-granted" : "sr-only"}
    >
      {answer !== null && <span aria-hidden="true">{t("ownAsk.covers.answer", { answer })}</span>}
      {words.grants}
    </p>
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
  const value = visible(action.value).trim() === "" ? "" : visible(action.value);
  const [before = "", after = ""] = t(
    `ownAsk.${tense}.${action.kind}${value ? "" : ".any"}` as MessageKey,
    { value: SLOT, server: visible(action.server ?? "") },
  ).split(SLOT);
  const answered = by ? t(`ownAsk.by.${by}` as MessageKey) : null;
  return (
    <span
      data-testid="own-step"
      data-by={by}
      className={`${className} own-step-parts`}
      title={`${before}${value}${after}${answered ? ` · ${answered}` : ""}`}
    >
      {before && <span className="own-step-fixed">{before}</span>}
      {value && <code className="own-step-code own-ask-text">{value}</code>}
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
