/**
 * O(1)-memory streaming CommonMark 0.31.2 §4.6 HTML block matcher (#4840):
 * detects HTML block start types 1-7 and type 1-5 end conditions character by character so the
 * result is invariant across any chunk split and never buffers unbounded lines.
 */

export type HtmlBlockType = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface ActiveHtmlBlock {
  readonly type: HtmlBlockType;
  readonly containerIndent: number;
}

const TYPE1_TAGS = new Set(["pre", "script", "style", "textarea"]);

const TYPE6_TAGS = new Set([
  "address",
  "article",
  "aside",
  "base",
  "basefont",
  "blockquote",
  "body",
  "caption",
  "center",
  "col",
  "colgroup",
  "dd",
  "details",
  "dialog",
  "dir",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "frame",
  "frameset",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hr",
  "html",
  "iframe",
  "legend",
  "li",
  "link",
  "main",
  "menu",
  "menuitem",
  "nav",
  "noframes",
  "ol",
  "optgroup",
  "option",
  "p",
  "param",
  "search",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
  "track",
  "ul",
]);

type Type7Phase =
  | "idle"
  | "lt"
  | "open-name"
  | "close-slash"
  | "close-name"
  | "close-ws"
  | "attr-ws"
  | "attr-name"
  | "attr-after-name"
  | "attr-eq"
  | "attr-val-unq"
  | "attr-val-sq"
  | "attr-val-dq"
  | "open-slash"
  | "done"
  | "bad";

export interface HtmlLineState {
  trackingStart: boolean;
  prefix: string;
  tail: string;
  sawEnd1: boolean;
  sawEnd2: boolean;
  sawEnd3: boolean;
  sawEnd4: boolean;
  sawEnd5: boolean;
  t7Phase: Type7Phase;
  t7OpenTag: string;
  t7IsClose: boolean;
}

export const freshHtmlLine = (): HtmlLineState => ({
  trackingStart: false,
  prefix: "",
  tail: "",
  sawEnd1: false,
  sawEnd2: false,
  sawEnd3: false,
  sawEnd4: false,
  sawEnd5: false,
  t7Phase: "idle",
  t7OpenTag: "",
  t7IsClose: false,
});

const isAsciiAlpha = (ch: string): boolean => (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z");
const isAsciiAlnum = (ch: string): boolean => isAsciiAlpha(ch) || (ch >= "0" && ch <= "9");
const isWs = (ch: string): boolean => ch === " " || ch === "\t";
const isAttrStart = (ch: string): boolean => isAsciiAlpha(ch) || ch === "_" || ch === ":";
const isAttrChar = (ch: string): boolean =>
  isAsciiAlnum(ch) || ch === "_" || ch === "." || ch === ":" || ch === "-";
const isUnquotedValChar = (ch: string): boolean =>
  !isWs(ch) && ch !== '"' && ch !== "'" && ch !== "=" && ch !== "<" && ch !== ">" && ch !== "`";

function stepType7(state: HtmlLineState, ch: string): void {
  switch (state.t7Phase) {
    case "idle":
    case "bad":
      return;
    case "lt":
      if (ch === "/") {
        state.t7IsClose = true;
        state.t7Phase = "close-slash";
      } else if (isAsciiAlpha(ch)) {
        state.t7OpenTag = ch.toLowerCase();
        state.t7Phase = "open-name";
      } else {
        state.t7Phase = "bad";
      }
      return;
    case "close-slash":
      state.t7Phase = isAsciiAlpha(ch) ? "close-name" : "bad";
      return;
    case "close-name":
      if (isAsciiAlnum(ch) || ch === "-") return;
      if (isWs(ch)) state.t7Phase = "close-ws";
      else if (ch === ">") state.t7Phase = "done";
      else state.t7Phase = "bad";
      return;
    case "close-ws":
      if (isWs(ch)) return;
      state.t7Phase = ch === ">" ? "done" : "bad";
      return;
    case "open-name":
      if (isAsciiAlnum(ch) || ch === "-") {
        if (state.t7OpenTag.length < 10) state.t7OpenTag += ch.toLowerCase();
        return;
      }
      if (isWs(ch)) state.t7Phase = "attr-ws";
      else if (ch === "/") state.t7Phase = "open-slash";
      else if (ch === ">") state.t7Phase = "done";
      else state.t7Phase = "bad";
      return;
    case "attr-ws":
      if (isWs(ch)) return;
      if (ch === "/") state.t7Phase = "open-slash";
      else if (ch === ">") state.t7Phase = "done";
      else if (isAttrStart(ch)) state.t7Phase = "attr-name";
      else state.t7Phase = "bad";
      return;
    case "attr-name":
      if (isAttrChar(ch)) return;
      if (isWs(ch)) state.t7Phase = "attr-after-name";
      else if (ch === "=") state.t7Phase = "attr-eq";
      else if (ch === "/") state.t7Phase = "open-slash";
      else if (ch === ">") state.t7Phase = "done";
      else state.t7Phase = "bad";
      return;
    case "attr-after-name":
      if (isWs(ch)) return;
      if (ch === "=") state.t7Phase = "attr-eq";
      else if (ch === "/") state.t7Phase = "open-slash";
      else if (ch === ">") state.t7Phase = "done";
      else if (isAttrStart(ch)) state.t7Phase = "attr-name";
      else state.t7Phase = "bad";
      return;
    case "attr-eq":
      if (isWs(ch)) return;
      if (ch === "'") state.t7Phase = "attr-val-sq";
      else if (ch === '"') state.t7Phase = "attr-val-dq";
      else if (isUnquotedValChar(ch)) state.t7Phase = "attr-val-unq";
      else state.t7Phase = "bad";
      return;
    case "attr-val-unq":
      if (isUnquotedValChar(ch)) return;
      if (isWs(ch)) state.t7Phase = "attr-ws";
      else if (ch === "/") state.t7Phase = "open-slash";
      else if (ch === ">") state.t7Phase = "done";
      else state.t7Phase = "bad";
      return;
    case "attr-val-sq":
      if (ch === "'") state.t7Phase = "attr-ws";
      return;
    case "attr-val-dq":
      if (ch === '"') state.t7Phase = "attr-ws";
      return;
    case "open-slash":
      state.t7Phase = ch === ">" ? "done" : "bad";
      return;
    case "done":
      if (!isWs(ch)) state.t7Phase = "bad";
      return;
  }
}

export function startHtmlLine(state: HtmlLineState): void {
  state.trackingStart = true;
  state.prefix = "<";
  state.t7Phase = "lt";
  state.t7OpenTag = "";
  state.t7IsClose = false;
}

export function feedHtmlChar(state: HtmlLineState, ch: string): void {
  state.tail = state.tail.length >= 11 ? state.tail.slice(-10) + ch : state.tail + ch;
  if (ch === ">") {
    state.sawEnd4 = true;
    const lower = state.tail.toLowerCase();
    if (
      lower.endsWith("</pre>") ||
      lower.endsWith("</script>") ||
      lower.endsWith("</style>") ||
      lower.endsWith("</textarea>")
    ) {
      state.sawEnd1 = true;
    }
    if (state.tail.endsWith("-->")) state.sawEnd2 = true;
    if (state.tail.endsWith("?>")) state.sawEnd3 = true;
    if (state.tail.endsWith("]]>")) state.sawEnd5 = true;
  }
  if (!state.trackingStart) return;
  if (state.prefix.length < 16) state.prefix += ch;
  stepType7(state, ch);
}

export function htmlBlockEndedOnLine(state: HtmlLineState, type: HtmlBlockType): boolean {
  if (type === 1) return state.sawEnd1;
  if (type === 2) return state.sawEnd2;
  if (type === 3) return state.sawEnd3;
  if (type === 4) return state.sawEnd4;
  if (type === 5) return state.sawEnd5;
  return false;
}

export function classifyHtmlBlockStart(
  state: HtmlLineState,
  interruptsParagraph: boolean,
): HtmlBlockType | null {
  if (!state.trackingStart) return null;
  const p = state.prefix;
  if (p.startsWith("<!--")) return 2;
  if (p.startsWith("<?")) return 3;
  if (p.startsWith("<![CDATA[")) return 5;
  if (p.startsWith("<!") && p.length >= 3 && isAsciiAlpha(p[2] ?? "")) return 4;

  // Type 1: <pre, <script, <style, <textarea followed by space, tab, >, or EOL.
  const close = p.startsWith("</");
  const startIdx = close ? 2 : 1;
  let endIdx = startIdx;
  while (endIdx < p.length && isAsciiAlnum(p[endIdx] ?? "")) endIdx += 1;
  const tag = p.slice(startIdx, endIdx).toLowerCase();
  const after = p[endIdx] ?? "";
  if (!close && TYPE1_TAGS.has(tag) && (after === "" || isWs(after) || after === ">")) {
    return 1;
  }
  if (
    TYPE6_TAGS.has(tag) &&
    (after === "" ||
      isWs(after) ||
      after === ">" ||
      (after === "/" && (p[endIdx + 1] ?? "") === ">"))
  ) {
    return 6;
  }
  if (
    !interruptsParagraph &&
    state.t7Phase === "done" &&
    (state.t7IsClose || !TYPE1_TAGS.has(state.t7OpenTag))
  ) {
    return 7;
  }
  return null;
}
