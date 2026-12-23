/**
 * The mail thread below a draft pasted with it: other people's words, which the User's check leaves
 * out unless they ask. In doubt it is theirs and checked, so a thread needs what only a mail
 * has: a line with who wrote it and at what time, its From, Sent, To and Subject, or the quote its
 * program made.
 */
import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../core/api";

/** A Block's text as checks read it, a line break as "\n". */
export interface ThreadBlock {
  text: string;
  heading: boolean;
  /** It is in a block quote. */
  quoted: boolean;
  /** In one a mail program made (`MAIL_QUOTE_ATTRIBUTE`). */
  mail?: boolean;
}

/** On a block quote pasted from a mail: another mail its writer answers, quoted by their mail program (#5028). */
export const MAIL_QUOTE_ATTRIBUTE = "mail";

/** A stretch of a Block's text, from its first character to past its last. */
export interface LeftOutRange {
  from: number;
  to: number;
}

interface Line extends LeftOutRange {
  block: number;
  text: string;
  quoted: boolean;
  mail: boolean;
  own: boolean;
}

const QUOTE_SIGN = /^>/u;
const TIME_OR_ADDRESS = /\d{1,2}[:：.]\d{2}|\S@\S/u;
const INTRO = /^(?:(?:On|At)\s.+\bwrote\s*[:：]|(?:在\s?)?.+写道\s*[:：])$/iu;
/** A mail program breaks a long "On … wrote:" line over two or three. */
const INTRO_LINES = 3;
const STARTS_INTRO = /^(?:(?:On|At)\s|在|.*\S@\S)/iu;
const HEADERS: readonly RegExp[] = [
  /^(?:From|发件人)\s*[:：]/iu,
  /^(?:Sent|Date|发送时间|发送日期|日期|时间)\s*[:：]/iu,
  /^(?:To|收件人)\s*[:：]/iu,
  /^(?:Subject|主题)\s*[:：]/iu,
];
const COPIED = /^(?:Cc|Bcc|抄送|密送|Importance|Attachments|重要性|附件)\s*[:：]/iu;
const LEAST_HEADERS = 3;
const FORWARD_RULE =
  /^[-–—_=\s]{3,}$|^[-–—_\s]*(?:original message|forwarded message|原始邮件|转发的?邮件|邮件原件)[-–—_\s]*$/iu;

function linesOf(blocks: readonly ThreadBlock[]): Line[] {
  return blocks.flatMap(({ text, heading, quoted, mail = false }, block) => {
    let from = 0;
    return text.split("\n").flatMap((raw) => {
      const to = from + raw.length;
      const line = { from, to, block, text: raw.trim(), quoted, mail, own: !heading };
      from = line.to + 1;
      return line.text === "" ? [] : [line];
    });
  });
}

/** The line after an "On … wrote:" that starts at `at`; null for none there. */
function afterIntro(lines: readonly Line[], at: number): number | null {
  if (!STARTS_INTRO.test(lines[at]?.text ?? "")) return null;
  let text = "";
  for (let next = at; next < Math.min(at + INTRO_LINES, lines.length); next++) {
    text = `${text} ${lines[next]?.text}`.trim();
    if (INTRO.test(text)) return TIME_OR_ADDRESS.test(text) ? next + 1 : null;
  }
  return null;
}

/** Whether a mail's own From, Sent, To and Subject lines start at `at`. */
function startsHeaders(lines: readonly Line[], at: number): boolean {
  const found = new Set<RegExp>();
  let timed = false;
  for (const { text } of lines.slice(at)) {
    const header = HEADERS.find((each) => each.test(text));
    if (!header && (found.size === 0 || !COPIED.test(text))) break;
    if (header) found.add(header);
    timed ||= TIME_OR_ADDRESS.test(text);
  }
  return found.size >= LEAST_HEADERS && timed;
}

const OPENS_A_QUOTATION = /^[“"‘'「『«]/u;

/** The lines of the thread, by their place in `lines`. */
function threadLines(lines: readonly Line[]): Set<number> {
  const out = new Set<number>();
  const isQuote = (at: number) => {
    const line = lines[at];
    return line !== undefined && (line.quoted || QUOTE_SIGN.test(line.text));
  };
  const quotes = (from: number) => {
    for (let at = from; at < lines.length; at++) if (isQuote(at)) out.add(at);
  };
  // A report that quotes a mail goes on below it, under a heading of its own.
  const lastHeading = lines.findLastIndex(({ own, quoted }) => !own && !quoted);
  const goesToTheEnd = (at: number) => at > lastHeading;
  const rest = (from: number) => {
    for (let at = from; at < lines.length; at++) out.add(at);
  };
  for (let at = 0; at < lines.length; at++) {
    if (startsHeaders(lines, at)) {
      if (isQuote(at)) quotes(at);
      else if (goesToTheEnd(at)) {
        rest(at > 0 && FORWARD_RULE.test(lines[at - 1]?.text ?? "") ? at - 1 : at);
        break;
      }
      continue;
    }
    const after = afterIntro(lines, at);
    if (after === null) continue;
    if (isQuote(after)) {
      // The User may have answered between the quoted lines: those answers are theirs.
      for (let each = at; each < after; each++) out.add(each);
      quotes(after);
      at = after;
    } else if (
      !isQuote(at) &&
      goesToTheEnd(at) &&
      !OPENS_A_QUOTATION.test(lines[after]?.text ?? "")
    ) {
      rest(at);
      break;
    }
  }
  // Without a line that says who wrote it, a mail's quote is its thread only at the text's end:
  // one the User writes on after is part of what they say.
  for (let at = lines.length - 1; at >= 0 && (lines[at]?.mail || out.has(at)); at--) out.add(at);
  return out;
}

const SIGNS = /写道|wrote|发件人|From\s*[:：]/iu;

/**
 * What of each Block is the thread's, by the Block's place in `blocks`. Nothing, when no line of
 * the text is the User's own: a mail pasted alone is what they want checked.
 */
export function mailThreadIn(blocks: readonly ThreadBlock[]): ReadonlyMap<number, LeftOutRange[]> {
  if (!blocks.some(({ text, mail }) => mail || SIGNS.test(text))) return new Map();
  const lines = linesOf(blocks);
  const thread = threadLines(lines);
  const found = new Map<number, LeftOutRange[]>();
  if (thread.size === 0 || !lines.some(({ own }, at) => own && !thread.has(at))) return found;
  for (const at of thread) {
    const line = lines[at];
    if (line) found.set(line.block, [...(found.get(line.block) ?? []), line]);
  }
  return found;
}

/** Whether a sentence that starts at `from` of a Block is in what is left out of it. */
export const isLeftOut = (ranges: readonly LeftOutRange[] | undefined, from: number): boolean =>
  ranges?.some((range) => range.from <= from && from < range.to) ?? false;

const CHECKED_KEY = "mailThreadChecked";

const settingsOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_SETTINGS_FIELD);

/** Whether the User asked this Note's check to read the thread too. */
export const mailThreadChecked = (doc: Y.Doc): boolean => settingsOf(doc).get(CHECKED_KEY) === true;

export const checkMailThread = (doc: Y.Doc): void => {
  settingsOf(doc).set(CHECKED_KEY, true);
};

/** Calls `listener` whenever that choice may have changed, here or from elsewhere. Returns how to stop. */
export function observeMailThreadChecked(doc: Y.Doc, listener: () => void): () => void {
  const settings = settingsOf(doc);
  const heard = (event: Y.YMapEvent<unknown>) => {
    if (event.keysChanged.has(CHECKED_KEY)) listener();
  };
  settings.observe(heard);
  return () => settings.unobserve(heard);
}
