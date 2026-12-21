/**
 * The User's own items in a Meeting's notes, by the name they set in Settings › General (#2306).
 * The chat consent doesn't list that name, so the fill never sends it: the model writes
 * `USER_TOKEN` for the User, and the name goes in its place on this computer as the notes are
 * written. One module decides placeholder spellings and replacement across Notes, live drafts,
 * replies, recorded steps and Canvases (#4893).
 */
import type { NodeJSON } from "../../shared/blockJson";
import { escapeEmphasis, escapeRemovedMark } from "../answers/markdown";
import { scanHtmlUserName } from "./userNameHtml";
import { scanMarkdownUserName, type TokenMatch } from "./userNameScan";
import { makeUserNameStream } from "./userNameStream";

/** What the model writes for the User: no Citation marker, cue mark or Markdown looks like it. */
export const USER_TOKEN = "{{me}}";

/** How an inserted name is escaped for the output surface it lands in. */
export type UserNameFormat = "plain" | "markdown" | "emphasis" | "html";

/** Controls which User placeholder forms are replaced and which braced words stay as written (#4864). */
export interface UserNameOptions {
  /** Outside a Write notes request, replace only exact `{{me}}` (spaces inside allowed). */
  exactOnly?: boolean;
  /** Normalized braced words already present in the Note before this change, never replaced. */
  preserve?: ReadonlySet<string>;
  /** Output escaping for the inserted name (`shownWithUserName` defaults to `"markdown"`). */
  format?: UserNameFormat;
}

// One token grammar everywhere (#4893): double+ braces require double+ closers so `{{me}` stays
// incomplete until the second `}` arrives; single-brace `{me}` is matched when not preceded by `{`.
const WRITTEN_TOKEN =
  /(?:[{｛]{2,}\s*(?:me|我)\s*[}｝]{2,}|(?<![{｛])[{｛]\s*(?:me|我)\s*[}｝])/giu;
const LEFTOVER =
  /(?:[{｛]{2,}\s*(?:user|用户)\s*[}｝]{2,}|(?<![{｛])[{｛]\s*(?:user|用户)\s*[}｝])/giu;
const ANY_USER_TOKEN =
  /(?:[{｛]{2,}\s*(?:me|我|user|用户)\s*[}｝]{2,}|(?<![{｛])[{｛]\s*(?:me|我|user|用户)\s*[}｝])/giu;
const ANY_USER_TOKEN_AT =
  /(?:[{｛]{2,}\s*(?:me|我|user|用户)\s*[}｝]{2,}|(?<![{｛])[{｛]\s*(?:me|我|user|用户)\s*[}｝])/giuy;
const EXACT_TOKEN = /\{\{\s*me\s*\}\}/g;
const EXACT_TOKEN_AT = /\{\{\s*me\s*\}\}/gy;

const BROAD_TAIL =
  /(?:(?<![_^])[{｛](?:\s*(?:m|me|我|u|us|use|user|用|用户)?\s*)?|[{｛]{2,}(?:\s*(?:m|me|我|u|us|use|user|用|用户)?\s*|\s*(?:me|我|user|用户)\s*[}｝]?))$/iu;
const EXACT_TAIL = /(?<![_^])(?:\{|\{\{(?:\s*(?:m|me)?\s*|\s*me\s*\}?))$/;

const POSSESSIVE_S = /^['’]s(?![\p{L}\p{N}])/u;
const LINE_START_PREFIX = /^[ \t]*(?:>[ \t]*|(?:[-*+]|\d+[.)])[ \t]+)*$/;
const HAN = /\p{Script=Han}/u;
const HAN_END = /\p{Script=Han}$/u;
const HAN_START = /^\p{Script=Han}/u;
const LATIN_OR_DIGIT_END = /[\p{Script=Latin}\p{Number}]$/u;
const LATIN_OR_DIGIT_START = /^[\p{Script=Latin}\p{Number}]/u;
const TRAILING_DECOR = /[\s*_~`'"]+$/u;
const LEADING_DECOR = /^[\s*_~`'"]+/u;
const ZH_END = /[\p{Script=Han}：，。！？、；“”‘’（）【】]$/u;
const ZH_START = /^[\p{Script=Han}：，。！？、；“”‘’（）【】]/u;
const LEADING_EMPHASIS = /^(\*{1,3}|_{1,2}|~~)/;
const TRAILING_EMPHASIS = /(?<!\\)(\*{1,3}|_{1,2}|~~)$/;

/** Normalizes a braced word for comparison against what a Note already held before a change. */
export const normalizeBracedToken = (token: string): string =>
  token.replace(/\s+/g, "").toLowerCase();

/** Adds every braced User-placeholder word found in `text` to `into` (normalized). */
export function bracedUserTokensIn(text: string, into = new Set<string>()): Set<string> {
  if (!text.includes("{") && !text.includes("｛")) return into;
  for (const match of text.matchAll(ANY_USER_TOKEN)) into.add(normalizeBracedToken(match[0]));
  return into;
}

const isPreserved = (token: string, preserve?: ReadonlySet<string>): boolean =>
  preserve !== undefined && preserve.size > 0 && preserve.has(normalizeBracedToken(token));

const matchTokenAt = (text: string, at: number, exactOnly: boolean): TokenMatch | null => {
  const pattern = exactOnly ? EXACT_TOKEN_AT : ANY_USER_TOKEN_AT;
  pattern.lastIndex = at;
  const match = pattern.exec(text);
  return match ? { token: match[0], length: match[0].length } : null;
};

const gapBetween = (left: string, right: string): string =>
  (HAN_END.test(left) && LATIN_OR_DIGIT_START.test(right)) ||
  (LATIN_OR_DIGIT_END.test(left) && HAN_START.test(right))
    ? " "
    : "";

const chineseAround = (
  token: string,
  before: string,
  after: string,
  prevNonDecor = "",
): boolean => {
  if (HAN.test(token)) return true;
  const left = before.replace(TRAILING_DECOR, "");
  return (
    ZH_END.test(left !== "" ? left : prevNonDecor) ||
    ZH_START.test(after.replace(LEADING_DECOR, ""))
  );
};

function formatValue(value: string, format: UserNameFormat, atLineStart: boolean): string {
  if (format === "plain") return value;
  if (format === "emphasis") return escapeRemovedMark(escapeEmphasis(value));
  if (format === "html") {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  let out = value.replace(/[\\*_~`[\]<>$]/g, "\\$&");
  if (atLineStart) {
    out = out.replace(/^([#>+-])/, "\\$1").replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
  }
  return out;
}

function resolveValue(
  name: string,
  token: string,
  before: string,
  after: string,
  prevNonDecor = "",
): { value: string; consumeAfter: number } {
  if (name !== "") return { value: name, consumeAfter: 0 };
  if (!HAN.test(token)) {
    const possessive = POSSESSIVE_S.exec(after);
    if (possessive) return { value: "my", consumeAfter: possessive[0].length };
  }
  if (chineseAround(token, before, after, prevNonDecor)) return { value: "我", consumeAfter: 0 };
  return { value: "me", consumeAfter: 0 };
}

function emphasisParity(before: string, mark: string): number {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  let count = 0;
  for (let i = 0; i <= line.length - mark.length; ) {
    if (line[i] === "\\") i += 2;
    else if (line.startsWith(mark, i)) {
      count += 1;
      i += mark.length;
    } else i += 1;
  }
  return count % 2;
}

function replaceAcross(
  run: readonly NodeJSON[],
  pattern: RegExp,
  name: string,
  preserve?: ReadonlySet<string>,
): { run: NodeJSON[]; count: number } {
  const text = run.map((node) => node.text ?? "").join("");
  if (!text.includes("{") && !text.includes("｛")) return { run: [...run], count: 0 };
  const matches: { start: number; end: number; replacement: string }[] = [];
  for (const match of text.matchAll(pattern)) {
    if (isPreserved(match[0], preserve)) continue;
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    const { value, consumeAfter } = resolveValue(name, match[0], before, after);
    const tailAfter = after.slice(consumeAfter);
    matches.push({
      start: match.index,
      end: match.index + match[0].length + consumeAfter,
      replacement: `${gapBetween(before, value)}${value}${gapBetween(value, tailAfter)}`,
    });
  }
  if (matches.length === 0) return { run: [...run], count: 0 };
  const edited: NodeJSON[] = [];
  let from = 0;
  for (const node of run) {
    const to = from + (node.text ?? "").length;
    let kept = "";
    let at = from;
    for (const { start, end, replacement } of matches) {
      if (end <= from || start >= to) continue;
      if (start >= from) kept += text.slice(at, start) + replacement;
      at = Math.min(end, to);
    }
    kept += text.slice(at, to);
    if (kept !== "") edited.push({ ...node, text: kept });
    from = to;
  }
  return { run: edited, count: matches.length };
}

const isCode = (node: NodeJSON) =>
  node.type === "codeBlock" || (node.marks ?? []).some((mark) => mark.type === "code");

function eachRun(node: NodeJSON, edit: (run: NodeJSON[]) => NodeJSON[]): NodeJSON {
  if (!node.content || isCode(node)) return node;
  const content: NodeJSON[] = [];
  let run: NodeJSON[] = [];
  const flush = () => {
    if (run.length > 0) content.push(...edit(run));
    run = [];
  };
  for (const child of node.content) {
    if (typeof child.text === "string" && !isCode(child)) run.push(child);
    else {
      flush();
      content.push(eachRun(child, edit));
    }
  }
  flush();
  return { ...node, content };
}

/** `nodes` with the User's `name` in place of every token the model wrote, as they are with none. */
export function withUserName(
  nodes: readonly NodeJSON[],
  name: string | null,
  options?: UserNameOptions,
): { nodes: NodeJSON[]; leftovers: number } {
  if (name === null) return { nodes: [...nodes], leftovers: 0 };
  const exactOnly = options?.exactOnly === true;
  const preserve = options?.preserve;
  if (exactOnly && preserve?.has("{{me}}")) return { nodes: [...nodes], leftovers: 0 };
  let leftovers = 0;
  const named = nodes.map((node) =>
    eachRun(node, (run) => {
      if (exactOnly) return replaceAcross(run, EXACT_TOKEN, name, preserve).run;
      const tokens = replaceAcross(run, WRITTEN_TOKEN, name, preserve);
      const rest = replaceAcross(tokens.run, LEFTOVER, name, preserve);
      leftovers += rest.count;
      return rest.run;
    }),
  );
  return { nodes: named, leftovers };
}

function replaceInMarkdown(
  text: string,
  name: string,
  trimPartial: boolean,
  options: UserNameOptions | undefined,
  prevNonDecor = "",
) {
  const exactOnly = options?.exactOnly === true;
  const preserve = options?.preserve;
  const format = options?.format ?? "markdown";
  return scanMarkdownUserName(
    text,
    trimPartial,
    {
      matchToken: (src, at) => matchTokenAt(src, at, exactOnly),
      replaceToken: (src, token, fullStart, fullEnd, wrap, priorNonDecor) => {
        if (isPreserved(token, preserve)) return null;
        const lineStart = src.lastIndexOf("\n", fullStart - 1) + 1;
        const before = src.slice(lineStart, fullStart);
        const after = src.slice(fullEnd, fullEnd + 32);
        const prior =
          before === "" && lineStart > 0
            ? src
                .slice(Math.max(0, lineStart - 32), lineStart)
                .replace(TRAILING_DECOR, "")
                .slice(-1) || priorNonDecor
            : priorNonDecor;
        const { value, consumeAfter } = resolveValue(name, token, before, after, prior);
        const tailAfter = after.slice(consumeAfter);
        const atStart = wrap === null && LINE_START_PREFIX.test(before);
        const formatted = formatValue(value, format, atStart);
        if (wrap) {
          return {
            text: `${gapBetween(before, value)}${wrap}${formatted}${wrap}${gapBetween(value, tailAfter)}`,
            consumeAfter,
          };
        }
        let leftGap = gapBetween(before, value);
        if (leftGap === "") {
          const leftMark = TRAILING_EMPHASIS.exec(before)?.[1];
          if (leftMark && emphasisParity(before, leftMark) === 0) {
            const beforeMark = before.slice(0, -leftMark.length);
            if (HAN_END.test(beforeMark)) leftGap = gapBetween(beforeMark, value);
          }
        }
        let rightGap = gapBetween(value, tailAfter);
        if (rightGap === "") {
          const rightMark = LEADING_EMPHASIS.exec(tailAfter)?.[1];
          if (rightMark && emphasisParity(before, rightMark) === 0) {
            const afterMark = tailAfter.slice(rightMark.length);
            if (HAN_START.test(afterMark)) rightGap = gapBetween(value, afterMark);
          }
        }
        return { text: `${leftGap}${formatted}${rightGap}`, consumeAfter };
      },
      trimTail: (tail) => tail.replace(exactOnly ? EXACT_TAIL : BROAD_TAIL, ""),
    },
    prevNonDecor,
  );
}

/** `text` with `name` (or `"me"`/`"my"`/`"我"`) in place of User tokens in raw Markdown (#4864, #4893). */
export function shownWithUserName(
  text: string,
  name: string | null,
  growing: boolean,
  options?: UserNameOptions,
): string {
  if (name === null || text === "" || (!text.includes("{") && !text.includes("｛"))) return text;
  if (options?.exactOnly === true && options.preserve?.has("{{me}}")) return text;
  return replaceInMarkdown(text, name, growing, options).text;
}

/** Incremental streamer for `shownWithUserName`: seals completed paragraphs and resets on name change (#4893). */
export const createUserNameStream = () => makeUserNameStream(replaceInMarkdown);

/** `html` with `name` (or `"me"`/`"my"`/`"我"`) in place of User tokens in visible HTML text nodes (#4893). */
export function htmlWithUserName(
  html: string,
  name: string | null,
  options?: UserNameOptions,
): string {
  if (name === null || html === "") return html;
  const exactOnly = options?.exactOnly === true;
  const preserve = options?.preserve;
  if (exactOnly && preserve?.has("{{me}}")) return html;
  return scanHtmlUserName(
    html,
    (src, at) => matchTokenAt(src, at, exactOnly),
    (src, token, start, end) => {
      if (isPreserved(token, preserve)) return null;
      const before = src.slice(Math.max(0, start - 32), start);
      const after = src.slice(end, end + 32);
      const { value, consumeAfter } = resolveValue(name, token, before, after);
      const tailAfter = after.slice(consumeAfter);
      const formatted = formatValue(value, "html", false);
      return {
        text: `${gapBetween(before, value)}${formatted}${gapBetween(value, tailAfter)}`,
        consumeAfter,
      };
    },
  );
}

/** `text` with the User's `name` in place of every token the model wrote. */
export const textWithUserName = (text: string, name: string, options?: UserNameOptions): string =>
  (
    withUserName([{ type: "paragraph", content: [{ type: "text", text }] }], name, options).nodes[0]
      ?.content ?? []
  )
    .map((node) => node.text ?? "")
    .join("");
