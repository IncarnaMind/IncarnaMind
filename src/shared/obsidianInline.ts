export interface ObsidianSpan {
  start: number;
  end: number;
  kind: "wikilink" | "embed" | "highlight";
  /** Target path/name before `#` and `|` (trimmed). Present for wikilink and embed. */
  target?: string;
  /** Subpath after `#` (e.g. heading name or `page=3`). Present when written. */
  subpath?: string;
  /** Parsed image width from `|300` or `|300x200` on an embed. */
  width?: number;
  /** Parsed image height from `|300x200` on an embed. */
  height?: number;
}

export interface TransformState {
  out: string;
  spans: ObsidianSpan[];
  inComment: boolean;
}

const EMBED_SIZE_RE = /^(\d+)(?:x(\d+))?$/;

function fileNameOf(target: string): string {
  const normalized = target.replaceAll("\\", "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function stripMdExtension(name: string): string {
  return name.replace(/\.(?:md|markdown)$/i, "");
}

function splitWikiParts(inner: string): {
  target: string;
  subpath: string | undefined;
  alias: string | undefined;
  hasPipe: boolean;
} {
  // Obsidian tables escape the alias pipe as `\|` inside `[[...]]`.
  let pipeAt = -1;
  let pipeLen = 1;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && inner[i + 1] === "|") {
      pipeAt = i;
      pipeLen = 2;
      break;
    }
    if (inner[i] === "|") {
      pipeAt = i;
      pipeLen = 1;
      break;
    }
  }
  const dest = (pipeAt >= 0 ? inner.slice(0, pipeAt) : inner).trim();
  const alias = pipeAt >= 0 ? inner.slice(pipeAt + pipeLen).trim() : undefined;
  const hashAt = dest.indexOf("#");
  const target = (hashAt >= 0 ? dest.slice(0, hashAt) : dest).trim();
  const rawSub = hashAt >= 0 ? dest.slice(hashAt + 1).trim() : "";
  return {
    target,
    subpath: rawSub === "" ? undefined : rawSub,
    alias,
    hasPipe: pipeAt >= 0,
  };
}

function wikilinkDisplay(
  target: string,
  subpath: string | undefined,
  alias: string | undefined,
  hasPipe: boolean,
): string {
  if (alias !== undefined && alias !== "") return alias;
  if (hasPipe) {
    if (target !== "") return stripMdExtension(fileNameOf(target));
    if (subpath !== undefined) return subpath.replace(/^\^/, "");
  }
  if (target === "" && subpath !== undefined) return subpath.replace(/^\^/, "");
  if (subpath !== undefined) return `${target} > ${subpath.replaceAll("#", " > ")}`;
  return target;
}

function embedDisplay(target: string, subpath: string | undefined): string {
  if (target !== "") return fileNameOf(target);
  return subpath ? subpath.replace(/^\^/, "") : "";
}

function findCloseDouble(text: string, from: number, close: string): number {
  for (let i = from; i + 1 < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === close[0] && text[i + 1] === close[1]) return i;
  }
  return -1;
}

function findInlineCodeClose(text: string, from: number, ticks: number): number {
  let at = from;
  while (at < text.length) {
    const found = text.indexOf("`", at);
    if (found < 0) return -1;
    let run = 1;
    while (text[found + run] === "`") run++;
    if (run === ticks) return found;
    at = found + run;
  }
  return -1;
}

export function transformObsidianLine(
  line: string,
  state: TransformState,
  quotePrefix: string,
  allowEmbedLineBreak: boolean,
): void {
  let at = 0;

  const currentLineHasContent = () => {
    const nl = state.out.lastIndexOf("\n");
    const tail = state.out.slice(nl + 1);
    const stripped =
      quotePrefix && tail.startsWith(quotePrefix) ? tail.slice(quotePrefix.length) : tail;
    return stripped.trim() !== "";
  };

  const emitInline = (text: string, from: number, to: number, nested: boolean) => {
    let i = from;
    while (i < to) {
      if (state.inComment) {
        const close = text.indexOf("%%", i);
        if (close < 0 || close + 2 > to) return;
        state.inComment = false;
        i = close + 2;
        continue;
      }

      const ch = text[i] ?? "";

      if (ch === "\\" && i + 1 < to) {
        const next = text[i + 1] ?? "";
        if (
          (next === "[" && text[i + 2] === "[") ||
          (next === "!" && text[i + 2] === "[" && text[i + 3] === "[") ||
          (next === "=" && text[i + 2] === "=") ||
          (next === "%" && text[i + 2] === "%")
        ) {
          state.out += next;
          i += 2;
          continue;
        }
      }

      if (ch === "`") {
        let ticks = 1;
        while (i + ticks < to && text[i + ticks] === "`") ticks++;
        const close = findInlineCodeClose(text.slice(0, to), i + ticks, ticks);
        if (close >= 0) {
          state.out += text.slice(i, close + ticks);
          i = close + ticks;
          continue;
        }
        state.out += text.slice(i, i + ticks);
        i += ticks;
        continue;
      }

      if (ch === "%" && text[i + 1] === "%") {
        const close = text.indexOf("%%", i + 2);
        if (close >= 0 && close + 2 <= to) {
          const after = close + 2;
          if (state.out.endsWith(" ") && text[after] === " ") i = after + 1;
          else i = after;
          continue;
        }
        state.inComment = true;
        return;
      }

      if (ch === "!" && text[i + 1] === "[" && text[i + 2] === "[") {
        const close = findCloseDouble(text, i + 3, "]]");
        if (close >= 0 && close + 2 <= to) {
          const inner = text.slice(i + 3, close);
          if (inner.trim() !== "") {
            const { target, subpath, alias } = splitWikiParts(inner);
            const display = embedDisplay(target, subpath);
            const sizeMatch = alias ? EMBED_SIZE_RE.exec(alias) : null;
            const width = sizeMatch ? Number(sizeMatch[1]) : undefined;
            const height = sizeMatch?.[2] ? Number(sizeMatch[2]) : undefined;
            if (allowEmbedLineBreak && !nested && currentLineHasContent()) {
              state.out = state.out.replace(/[ \t]+$/, "");
              state.out += `\n${quotePrefix}`;
            }
            const spanStart = state.out.length;
            state.out += display;
            const spanEnd = state.out.length;
            state.spans.push({
              start: spanStart,
              end: spanEnd,
              kind: "embed",
              target,
              ...(subpath !== undefined && { subpath }),
              ...(width !== undefined && width > 0 && { width }),
              ...(height !== undefined && height > 0 && { height }),
            });
            i = close + 2;
            if (allowEmbedLineBreak && !nested) {
              let look = i;
              while (look < to && (text[look] === " " || text[look] === "\t")) look++;
              if (look < to && !(text[look] === "%" && text[look + 1] === "%")) {
                state.out += `\n${quotePrefix}`;
                i = look;
              }
            }
            continue;
          }
        }
      }

      if (ch === "[" && text[i + 1] === "[") {
        const close = findCloseDouble(text, i + 2, "]]");
        if (close >= 0 && close + 2 <= to) {
          const inner = text.slice(i + 2, close);
          if (inner.trim() !== "") {
            const { target, subpath, alias, hasPipe } = splitWikiParts(inner);
            const display = wikilinkDisplay(target, subpath, alias, hasPipe);
            const spanStart = state.out.length;
            state.out += display;
            const spanEnd = state.out.length;
            state.spans.push({
              start: spanStart,
              end: spanEnd,
              kind: "wikilink",
              target,
              ...(subpath !== undefined && { subpath }),
            });
            i = close + 2;
            continue;
          }
        }
      }

      if (!nested && ch === "=" && text[i + 1] === "=" && text[i + 2] !== "=") {
        const close = findCloseDouble(text, i + 2, "==");
        if (close > i + 2 && close + 2 <= to) {
          const spanStart = state.out.length;
          emitInline(text, i + 2, close, true);
          const spanEnd = state.out.length;
          if (spanEnd > spanStart) {
            state.spans.push({ start: spanStart, end: spanEnd, kind: "highlight" });
          }
          i = close + 2;
          continue;
        }
      }

      state.out += ch;
      i++;
    }
  };

  if (quotePrefix && line.startsWith(quotePrefix) && !state.inComment) {
    state.out += quotePrefix;
    at = quotePrefix.length;
  }
  emitInline(line, at, line.length, false);
}
