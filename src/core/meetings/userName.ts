/**
 * The User's own items in a Meeting's notes, by the name they set in Settings › General (#2306).
 * The chat consent doesn't list that name, so the fill never sends it: the model writes
 * `USER_TOKEN` for the User, and the name goes in its place on this computer as the notes are
 * written.
 */
import type { NodeJSON } from "../../shared/blockJson";
import { escapeEmphasis, escapeRemovedMark } from "../answers/markdown";

/** What the model writes for the User: no Citation marker, cue mark or Markdown looks like it. */
export const USER_TOKEN = "{{me}}";

/** How an inserted name is escaped for the output surface it lands in. */
export type UserNameFormat = "plain" | "markdown" | "emphasis";

/** Controls which User placeholder forms are replaced and which braced words stay as written (#4864). */
export interface UserNameOptions {
  /** Outside a Write notes request, replace only exact `{{me}}` (spaces inside allowed). */
  exactOnly?: boolean;
  /** Normalized braced words already present in the Note before this change, never replaced. */
  preserve?: ReadonlySet<string>;
  /** Output escaping for `shownWithUserName` (defaults to `"markdown"`). */
  format?: UserNameFormat;
}

// What a model writes for it besides: {{Me}}, {me}, {{ me }}, full-width braces, 我 for me.
const WRITTEN_TOKEN = /[{｛]+\s*(?:me|我)\s*[}｝]+/giu;
// The User by another word, left after that: {{user}}, {{用户}}. Other braced text stays as written.
const LEFTOVER = /[{｛]+\s*(?:user|用户)\s*[}｝]+/giu;
// Outside Write notes: exact `{{me}}` only (spaces inside allowed).
const EXACT_TOKEN = /\{\{\s*me\s*\}\}/g;
// Any braced word that could be a User placeholder, for recording what a Note already holds.
const ANY_USER_TOKEN = /[{｛]+\s*(?:me|我|user|用户)\s*[}｝]+/giu;

// Closed raw-Markdown constructs skipped before matching User tokens (#4864):
// backtick fences, tilde fences, inline code spans, display/inline/LaTeX math, link/image addresses.
const BT = "`";
const RAW_MARKDOWN_SKIP = [
  String.raw`(?:^|\n)[ \t]{0,3}(?<bf>${BT}{3,})[^\n]*\n(?:[\s\S]*?\n)?[ \t]{0,3}\k<bf>${BT}*[ \t]*(?=\n|$)`,
  String.raw`(?:^|\n)[ \t]{0,3}(?<tf>~{3,})[^\n]*\n(?:[\s\S]*?\n)?[ \t]{0,3}\k<tf>~*[ \t]*(?=\n|$)`,
  String.raw`(?<!${BT})(?<ic>${BT}+)(?!${BT})(?:(?!(?<!${BT})\k<ic>(?!${BT})|\n\n|\n[ \t]*(?:[-*+] |\d+\. |[|｜]|#|>))[\s\S])+?(?<!${BT})\k<ic>(?!${BT})`,
  String.raw`(?<!\\)\$\$[\s\S]+?(?<!\\)\$\$`,
  String.raw`(?<!\\|\$)\$(?![\s$])(?:\\.|(?!\n\n)[^$\\])*?(?<!\s|\\)\$(?![\d$])`,
  String.raw`\\\((?:(?!\n\n)[\s\S])+?\\\)`,
  String.raw`\\\[(?:(?!\n\n)[\s\S])+?\\\]`,
  String.raw`\]\((?:<[^>\n]+>|[^()\n\\]|\\.|\([^()\n]*\))*\)`,
  String.raw`<(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Mm][Aa][Ii][Ll][Tt][Oo]:)[^<>\s]+>`,
  String.raw`(?:^|\n)[ \t]{0,3}\[[^\]]+\]:[ \t]*\S+`,
  String.raw`[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s<>"'${BT}]+`,
].join("|");

const BROAD_TOKEN = String.raw`(?:[{｛]{2,}\s*(?:me|我|user|用户)\s*[}｝]{2,}|(?<![{｛])[{｛]\s*(?:me|我|user|用户)\s*[}｝])`;
const EXACT_DOUBLE_TOKEN = String.raw`\{\{\s*me\s*\}\}`;
const POSSESSIVE_GROUP = String.raw`(?<poss>['’]s(?![\p{L}\p{N}]))?`;

const buildShownPattern = (tokenPattern: string, flags: string): RegExp =>
  new RegExp(
    `${RAW_MARKDOWN_SKIP}|(?<!\\\\)(?<wrap>\\*{1,3}|_{1,2}|~~)(?<wtok>${tokenPattern})\\k<wrap>|(?<tok>${tokenPattern})${POSSESSIVE_GROUP}`,
    flags,
  );

const SHOWN_BROAD_PATTERN = buildShownPattern(BROAD_TOKEN, "giu");
const SHOWN_EXACT_PATTERN = buildShownPattern(EXACT_DOUBLE_TOKEN, "gu");

// An unfinished trailing piece that could still become a shown token while text is streaming.
const SHOWN_BROAD_TAIL =
  /(?:[{｛]|[{｛]{2,}(?:\s*(?:m|me|我|u|us|use|user|用|用户)?|\s*(?:me|我|user|用户)\s*[}｝]?))$/iu;
const SHOWN_EXACT_TAIL = /(?:\{|\{\{(?:\s*(?:m|me)?|\s*me\s*\}?))$/;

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
  for (const match of text.matchAll(ANY_USER_TOKEN)) {
    into.add(normalizeBracedToken(match[0]));
  }
  return into;
}

const isPreserved = (token: string, preserve?: ReadonlySet<string>): boolean =>
  preserve !== undefined && preserve.size > 0 && preserve.has(normalizeBracedToken(token));

/**
 * A space only where Chinese directly meets a Latin letter or digit (docs/agents/zh-CN.md):
 * never between Chinese and Western punctuation (`'s . , ) ( : ;`) or emphasis marks (`* _ ~`).
 */
const gapBetween = (left: string, right: string): string =>
  (HAN_END.test(left) && LATIN_OR_DIGIT_START.test(right)) ||
  (LATIN_OR_DIGIT_END.test(left) && HAN_START.test(right))
    ? " "
    : "";

/** Whether the words around `match` in `text` (or the token itself) are Chinese. */
const chineseAround = (token: string, offset: number, text: string): boolean => {
  if (HAN.test(token)) return true;
  const left = text.slice(0, offset).replace(TRAILING_DECOR, "");
  const right = text.slice(offset + token.length).replace(LEADING_DECOR, "");
  return ZH_END.test(left) || ZH_START.test(right);
};

/** Literal value replacing `token` and how many trailing chars (`'s`/`’s`) it absorbs when cleared. */
function resolveValue(
  name: string,
  token: string,
  offset: number,
  text: string,
): { value: string; consumeAfter: number } {
  if (name !== "") return { value: name, consumeAfter: 0 };
  if (!HAN.test(token)) {
    const possessive = POSSESSIVE_S.exec(text.slice(offset + token.length));
    if (possessive) return { value: "my", consumeAfter: possessive[0].length };
  }
  return { value: chineseAround(token, offset, text) ? "我" : "me", consumeAfter: 0 };
}

function formatValue(value: string, format: UserNameFormat, atLineStart: boolean): string {
  if (format === "plain") return value;
  if (format === "emphasis") return escapeRemovedMark(escapeEmphasis(value));
  let out = value.replace(/[\\*_~`[\]<>$]/g, "\\$&");
  if (atLineStart) {
    out = out.replace(/^([#>+-])/, "\\$1").replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
  }
  return out;
}

/** Counts unescaped occurrences of `mark` on the current line in `before`. */
function emphasisParity(before: string, mark: string): number {
  const lineStart = before.lastIndexOf("\n") + 1;
  const line = before.slice(lineStart);
  let count = 0;
  for (let i = 0; i <= line.length - mark.length; ) {
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line.startsWith(mark, i)) {
      count += 1;
      i += mark.length;
    } else {
      i += 1;
    }
  }
  return count % 2;
}

/**
 * `run`, adjacent text nodes, with each match of `pattern` in their joined text replaced in the
 * node where it starts: formatting can split a token over several ("{{**me**}}").
 */
function replaceAcross(
  run: readonly NodeJSON[],
  pattern: RegExp,
  name: string,
  preserve?: ReadonlySet<string>,
): { run: NodeJSON[]; count: number } {
  const text = run.map((node) => node.text ?? "").join("");
  const matches = [...text.matchAll(pattern)]
    .filter((match) => !isPreserved(match[0], preserve))
    .map((match) => {
      const { value, consumeAfter } = resolveValue(name, match[0], match.index, text);
      const end = match.index + match[0].length + consumeAfter;
      return {
        start: match.index,
        end,
        replacement: `${gapBetween(text.slice(0, match.index), value)}${value}${gapBetween(value, text.slice(end))}`,
      };
    });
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

/** `node` with each run of adjacent text nodes in it through `edit`; code is left as written. */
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

/**
 * `nodes` with the User's `name` in place of every token the model wrote, as they are with none.
 * A last pass names the User where the model wrote them by another word: `leftovers` counts it.
 */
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

/**
 * `text` with `name` (or `"me"` / `"我"` when cleared) in place of User tokens in raw Markdown,
 * stepping over closed code spans, fences, formulas and link addresses first; while `growing`,
 * trims an unfinished trailing token prefix so partial braces never show while streaming (#4864).
 */
export function shownWithUserName(
  text: string,
  name: string | null,
  growing: boolean,
  options?: UserNameOptions,
): string {
  if (name === null || text === "" || (!text.includes("{") && !text.includes("｛"))) return text;
  const exactOnly = options?.exactOnly === true;
  const preserve = options?.preserve;
  const format = options?.format ?? "markdown";
  if (exactOnly && preserve?.has("{{me}}")) return text;
  const pattern = exactOnly ? SHOWN_EXACT_PATTERN : SHOWN_BROAD_PATTERN;
  const replaced = text.replace(pattern, (...args: unknown[]) => {
    const full = args[0] as string;
    const offset = args[args.length - 3] as number;
    const groups = args[args.length - 1] as Record<string, string | undefined>;
    const token = groups.wtok ?? groups.tok;
    if (!token || isPreserved(token, preserve)) return full;
    const wrap = groups.wrap;
    const tokenOffset = wrap ? offset + wrap.length : offset;
    const { value, consumeAfter } = resolveValue(name, token, tokenOffset, text);
    const keptPoss = consumeAfter > 0 ? "" : (groups.poss ?? "");
    const before = text.slice(0, offset);
    const after = keptPoss + text.slice(offset + full.length);
    const atStart = !wrap && LINE_START_PREFIX.test(before.slice(before.lastIndexOf("\n") + 1));
    const formatted = formatValue(value, format, atStart);
    if (wrap) {
      return `${gapBetween(before, value)}${wrap}${formatted}${wrap}${gapBetween(value, after)}`;
    }
    let leftGap = gapBetween(before, value);
    if (leftGap === "") {
      const leftMark = TRAILING_EMPHASIS.exec(before)?.[1];
      if (leftMark && emphasisParity(before, leftMark) === 0) {
        const beforeMark = before.slice(0, -leftMark.length);
        if (HAN_END.test(beforeMark)) leftGap = gapBetween(beforeMark, value);
      }
    }
    let rightGap = gapBetween(value, after);
    if (rightGap === "") {
      const rightMark = LEADING_EMPHASIS.exec(after)?.[1];
      if (rightMark) {
        const afterMark = after.slice(rightMark.length);
        if (HAN_START.test(afterMark) && emphasisParity(before, rightMark) === 0) {
          rightGap = gapBetween(value, afterMark);
        }
      }
    }
    return `${leftGap}${formatted}${rightGap}${keptPoss}`;
  });
  return growing ? replaced.replace(exactOnly ? SHOWN_EXACT_TAIL : SHOWN_BROAD_TAIL, "") : replaced;
}

/** `text` with the User's `name` in place of every token the model wrote. */
export const textWithUserName = (text: string, name: string, options?: UserNameOptions): string =>
  (
    withUserName([{ type: "paragraph", content: [{ type: "text", text }] }], name, options).nodes[0]
      ?.content ?? []
  )
    .map((node) => node.text ?? "")
    .join("");
