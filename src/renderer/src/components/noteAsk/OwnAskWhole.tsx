import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";

/**
 * Calls `measure` now, and again whenever `element` changes size or a font finishes loading: a
 * narrower window or a late font wraps text into more lines.
 */
export function useMeasured(
  element: RefObject<HTMLElement | null>,
  measure: () => void,
  key: unknown,
) {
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
export function Whole({ text, wide }: { text: string; wide: ReadonlySet<string> }) {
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
 * The runs and pieces `Whole` draws in `element` that are wider than its box. Kept whole, such a
 * run would take the whole width for its last line too, and push what follows it to a line of its
 * own.
 */
export function useWide(element: RefObject<HTMLElement | null>, text: string): ReadonlySet<string> {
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
