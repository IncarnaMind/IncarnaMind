/**
 * A Mind as Markdown (CommonMark, with GitHub's tables and footnotes), for an
 * archive: Notes and Answers as Markdown, Questions marked as Questions, math
 * as `$…$` and `$$…$$`, highlights as `==…==` (as Obsidian, Typora and
 * markdown-it-mark read them), and each Citation and each footnote the User
 * wrote as a footnote, numbered together in the order they appear. A Citation
 * inside the User's footnote is written into its text, as its source.
 * A Word file's endnotes are raised labels in the text, in the file's own
 * numbering, and their text after it, under their heading (#746).
 * Someone's changes from a Word file still waiting are CriticMarkup, each with
 * who made it and when: "{--by cheque--}{>>Deleted by Priya Nair, 2 Oct 2026<<}" (#734).
 */
import { createHash } from "node:crypto";
import type { TableAlign } from "../../shared/markdownTables";
import { escapeMarkdownText } from "../../shared/markdownText";
import { noteLabel } from "../../shared/wordNotes";
import { CHART_FENCE } from "../agents/visuals";
import type { StyledRun } from "../api";
import {
  type Block,
  type Footnote,
  type HeadingEntry,
  headingEntries,
  type Image,
  type Inline,
  type Marks,
  tableLayout,
} from "../mindText";
import { tabHeading } from "../noteTabs";
import { changedContent, changeEnding, changeSpans } from "../shownChanges";
import type { ExportLabels } from "./labels";

export type MarkdownLabels = ExportLabels;

interface Context {
  /** Inside a table cell, where "|" must be escaped and lines can't break. */
  table: boolean;
  /** Inside the text of a footnote the User wrote. */
  note?: boolean;
  inList?: boolean;
}

/**
 * A footnote as written at the end: a Citation's source, or the text of the User's own, or a
 * citation style's note (#289), already Markdown.
 */
type Written = { kind: "citation"; footnote: Footnote } | { kind: "note"; text: string };

/** A picture written beside a Markdown export, which the text links by `name`. */
export interface MarkdownPicture {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

/** A Markdown export: its text, and the pictures written beside it. */
export interface MarkdownExport {
  text: string;
  pictures: MarkdownPicture[];
}

export interface MarkdownOptions {
  /**
   * Whether a picture kept in the Note's data is written as a file beside the
   * text (an export) or read as its alt text.
   */
  pictures?: boolean;
  /**
   * As an outside agent, which can open no file, reads the Note and writes one: a picture kept in
   * its data as a picture line without the data (#3413), and a chart as a ```chart block under
   * the table it draws, or under a table of its values when that table isn't in the Note (#3465).
   */
  agent?: true;
  /**
   * False reads the Note's own words only, leaving out its Citation markers and
   * footnotes: a snapshot of the Note is what the User wrote and the AI wrote,
   * not what it cites (#335).
   */
  citations?: false;
}

export function renderMarkdown(
  title: string,
  blocks: readonly Block[],
  labels: MarkdownLabels,
  options: MarkdownOptions = {},
): MarkdownExport {
  const footnotes: Written[] = [];
  const sourceNumbers = options.agent ? new Map<string, number>() : null;
  const pictures: MarkdownPicture[] = [];
  const writer = new MarkdownWriter(
    labels,
    (footnote) => {
      if (sourceNumbers && footnote.kind === "citation") {
        const source = citationSource(footnote.footnote, labels, false);
        const existing = sourceNumbers.get(source);
        if (existing !== undefined) return existing;
        footnotes.push({ kind: "note", text: source });
        sourceNumbers.set(source, footnotes.length);
        return footnotes.length;
      }
      footnotes.push(footnote);
      return footnotes.length;
    },
    headingEntries(blocks),
    options.agent
      ? (image) => (image.src ? { src: image.src } : null)
      : options.pictures === false
        ? null
        : (image) => pictureFile(image, pictures),
    options.citations !== false,
    options.agent === true,
  );
  const parts: string[] = [];
  if (title) parts.push(`# ${escapeMarkdownText(title, false)}`);
  const body = writer.blocks(blocks, { table: false });
  if (body) parts.push(body);
  if (writer.endnotes.length > 0) {
    parts.push(`# ${escapeMarkdownText(labels.endnotes, false)}`);
    for (const { label, text } of writer.endnotes) parts.push(`<sup>${label}</sup> ${text}`);
  }
  if (footnotes.length > 0) {
    parts.push(
      footnotes
        .map((footnote, index) => {
          // A line break in a footnote's text goes on, indented, under its first line.
          const text =
            footnote.kind === "note"
              ? footnote.text.replace(/\n/g, "\n    ")
              : citationSource(footnote.footnote, labels);
          return `[^${index + 1}]: ${text}`;
        })
        .join("\n"),
    );
  }
  return { text: `${parts.join("\n\n")}\n`, pictures };
}

/**
 * Where a picture stands in the text: a data URL becomes a file beside the .md,
 * named after its bytes so the same picture is never written twice and a name
 * never changes; a picture from the web keeps its address.
 */
function pictureFile(
  image: Image,
  pictures: MarkdownPicture[],
): { src: string; alt?: string } | null {
  if (!image.src.startsWith("data:")) return image.src ? { src: image.src } : null;
  const decoded = decodeDataUrl(image.src);
  if (!decoded) return null;
  const name = pictureName(decoded);
  if (!pictures.some((each) => each.name === name)) {
    pictures.push({ name, mediaType: decoded.mediaType, data: decoded.data });
  }
  return { src: name, alt: image.alt };
}

/**
 * Where a picture kept in the Note's data stands, for an outside agent: not its data, which it
 * read as a link cut short, and in words it doesn't take for a broken placeholder (#3465).
 */
export const PICTURE_IN_NOTE = "shown in the Note; its data is left out here";

/** A fenced code block: a fence longer than any run of backticks in the code. */
export function codeFence(language: string, code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language.replace(/[`\s]/g, "")}\n${code}\n${fence}`;
}

/**
 * The picture files a Markdown export writes beside it, by the names it writes, each once
 * (#1937), in the order the text first links them.
 */
export function picturesBeside(blocks: readonly Block[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const count = (image: Image) => {
    if (!image.src.startsWith("data:")) return;
    const decoded = decodeDataUrl(image.src);
    if (!decoded) return;
    const name = pictureName(decoded);
    if (seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  const inline = (items: readonly Inline[]) => {
    for (const item of items) {
      if (item.kind === "image") count(item.image);
      else if (item.kind === "footnote") inline(item.content);
    }
  };
  const block = (each: Block) => {
    switch (each.kind) {
      case "paragraph":
      case "heading":
      case "question":
        inline(each.content);
        break;
      case "list":
        for (const item of each.items) item.forEach(block);
        break;
      case "quote":
        each.content.forEach(block);
        break;
      case "table":
        for (const row of each.rows) for (const cell of row) cell.content.forEach(block);
        break;
      case "image":
        count(each.image);
        break;
      case "chart":
        for (const row of each.table) for (const cell of row) cell.content.forEach(block);
        break;
      default:
        break;
    }
  };
  blocks.forEach(block);
  return names;
}

function pictureName(decoded: { data: Uint8Array; extension: string }): string {
  return `picture-${createHash("sha256").update(decoded.data).digest("hex").slice(0, 12)}.${decoded.extension}`;
}

/** Whether a file named `name` holds exactly what a picture file of that name holds (#1937). */
export function isPictureFile(name: string, data: Uint8Array): boolean {
  const extension = name.slice(name.lastIndexOf(".") + 1);
  return name === pictureName({ data, extension });
}

/** A `data:` URL's bytes and media type, and the extension Outlook and Word use for them. */
function decodeDataUrl(
  url: string,
): { data: Uint8Array; mediaType: string; extension: string } | null {
  const match = /^data:(image\/[\w.+-]+);base64,([\s\S]*)$/i.exec(url);
  if (!match?.[1] || !match[2]) return null;
  const extension = match[1].slice("image/".length).toLowerCase().replace("jpeg", "jpg");
  if (!/^(png|jpg|gif|webp)$/.test(extension)) return null;
  const data = new Uint8Array(Buffer.from(match[2], "base64"));
  return data.length > 0 ? { data, mediaType: match[1], extension } : null;
}

/**
 * Text a citation style formatted: italics, bold and links as Markdown has them, raised and
 * lowered text as HTML (`<sup>`), which CommonMark keeps; small capitals and underlining have
 * no Markdown and are left as text.
 */
function runsMarkdown(runs: readonly StyledRun[], table: boolean): string {
  return runs
    .map((run) => {
      if (run.text === "") return "";
      let text = escapeMarkdownText(run.text, table);
      if (run.script) text = `<${run.script}>${text}</${run.script}>`;
      if (run.bold) text = `**${text}**`;
      if (run.italic) text = `*${text}*`;
      if (run.link && /^(https?:|mailto:)/i.test(run.link)) {
        text = `[${text}](${destination(run.link)})`;
      }
      return text;
    })
    .join("");
}

class MarkdownWriter {
  /** A Word file's endnotes, in the order they are written, each with its label. */
  readonly endnotes: { label: string; text: string }[] = [];

  constructor(
    private readonly labels: MarkdownLabels,
    /** Numbers a footnote: 1, 2, 3… in the order they are written. */
    private readonly number: (footnote: Written) => number,
    private readonly headings: readonly HeadingEntry[] = [],
    /** Where a picture goes; null when the text reads the alt text instead. */
    private readonly picture:
      | ((image: Image) => { src: string; alt?: string } | null)
      | null = null,
    /** Whether Citation markers and footnotes are written (see `MarkdownOptions.citations`). */
    private readonly citations = true,
    /** See `MarkdownOptions.agent`. */
    private readonly agent = false,
  ) {}

  blocks(blocks: readonly Block[], context: Context): string {
    return blocks
      .map((block) => this.block(block, context))
      .filter((text) => text.trim() !== "")
      .join("\n\n");
  }

  private block(block: Block, context: Context): string {
    switch (block.kind) {
      case "paragraph":
        return this.inline(changedContent(block), context)
          .split("\n")
          .map(escapeLineStart)
          .join("\n");
      case "heading": {
        const text = this.inline(changedContent(block), context).replace(/\\\n/g, " ");
        return text ? `${"#".repeat(block.level)} ${text}` : "";
      }
      case "tab":
        return this.block(tabHeading(block.title), context);
      case "question": {
        const text = this.inline(changedContent(block), context);
        return `**${this.labels.question}**${text ? ` ${text}` : ""}`;
      }
      case "code":
        return codeFence(block.language, block.code);
      case "math":
        return `$$\n${block.latex}\n$$`;
      case "list":
        return this.list(block, context);
      case "quote":
        return this.blocks(block.content, context)
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
      case "rule":
        return "---";
      case "table":
        return this.table(block.rows);
      case "chart":
        return this.chart(block);
      case "image":
        return this.image(block.image, context, true);
      case "toc": {
        if (this.headings.length === 0) return "";
        const lowest = Math.min(...this.headings.map((entry) => entry.level));
        return [
          `**${this.labels.contents}**`,
          ...this.headings.map(
            (entry) =>
              `${"  ".repeat(entry.level - lowest)}- ${escapeMarkdownText(entry.text, false)}`,
          ),
        ].join("\n");
      }
      case "bibliography":
        return [
          `## ${escapeMarkdownText(block.heading, false)}`,
          ...block.items.map((item) => {
            const label = item.label ? `${runsMarkdown(item.label, false)} ` : "";
            return escapeLineStart(label + runsMarkdown(item.runs, false));
          }),
        ].join("\n\n");
    }
  }

  // Markdown has only "1." lists: a deeper one is indented a level three spaces, and says its
  // level above it, since three spaces alone is a first-level list in other Markdown. A list in a
  // table cell is no deeper: the cell is one line.
  private list(block: Extract<Block, { kind: "list" }>, context: Context): string {
    const level = context.inList || context.table ? 0 : (block.numbering?.level ?? 0);
    const written = this.listItems(block, { ...context, inList: true });
    if (level === 0) return written;
    const indent = "   ".repeat(level);
    const indented = written
      .split("\n")
      .map((line) => (line ? indent + line : line))
      .join("\n");
    return `<!-- start-level: ${level} -->\n${indented}`;
  }

  private listItems(block: Extract<Block, { kind: "list" }>, context: Context): string {
    let number = block.start;
    return block.items
      .map((item, at) => {
        const marker = block.ordered ? `${number++}.` : "-";
        const checked = block.checked?.[at];
        const prefix = checked === undefined ? marker : `${marker} [${checked ? "x" : " "}]`;
        const indent = " ".repeat(marker.length + 1);
        // A list right under the item's text stays tight; other Blocks are a paragraph apart.
        let body = "";
        let started = false;
        for (const child of item) {
          const text = this.block(child, context);
          if (!text.trim()) {
            if (checked !== undefined && child.kind === "paragraph") started = true;
            continue;
          }
          if (started) body += child.kind === "list" ? "\n" : "\n\n";
          body += text;
          started = true;
        }
        if (!body) return checked === undefined ? prefix : `${prefix} `;
        return body
          .split("\n")
          .map((line, index) => (index === 0 ? `${prefix} ${line}` : line ? indent + line : ""))
          .join("\n");
      })
      .join("\n");
  }

  private chart(block: Extract<Block, { kind: "chart" }>): string {
    if (this.agent) {
      const { kind, title } = block.chart;
      const fence = codeFence(CHART_FENCE, JSON.stringify({ kind, title }));
      if (block.ofTable) return fence;
      return [this.table(block.table), fence, this.chartSources(block)]
        .filter((part) => part !== "")
        .join("\n\n");
    }
    const parts = [`*${escapeMarkdownText(this.labels.chart(block.chart.title), false)}*`];
    const table = this.table(block.table);
    if (table) parts.push(table);
    const sources = this.chartSources(block);
    if (sources) parts.push(sources);
    return parts.join("\n\n");
  }

  /** Where a chart's values come from, on a line: "" for nothing to say. */
  private chartSources(block: Extract<Block, { kind: "chart" }>): string {
    const sources: string[] = [];
    const cited = this.inline(block.sources, { table: false }).trim();
    if (cited) sources.push(`${escapeMarkdownText(this.labels.chartSources, false)}${cited}`);
    if (block.calculated > 0)
      sources.push(escapeMarkdownText(this.labels.chartCalculated(block.calculated), false));
    if (block.uncited > 0)
      sources.push(escapeMarkdownText(this.labels.chartUncited(block.uncited), false));
    const { rows, cutFrom } = block.chart.data;
    if (cutFrom !== null)
      sources.push(escapeMarkdownText(this.labels.chartCut(rows.length, cutFrom), false));
    return sources.join(" ");
  }

  /**
   * A picture: a link to the file written beside the .md, or, for a reader that
   * can open none, its description as words. `block`: it stands on a line of
   * its own.
   */
  private image(image: Image, context: Context, block: boolean): string {
    if (this.agent && image.src.startsWith("data:"))
      return `![${escapeMarkdownText(image.alt, context.table)}](${PICTURE_IN_NOTE})`;
    const placed = this.picture?.(image) ?? null;
    if (!placed) {
      const description = escapeMarkdownText(image.alt, context.table);
      return description ? (block ? description : ` ${description} `) : "";
    }
    const alt = placed.alt ?? image.alt;
    return placed.src
      ? `![${escapeMarkdownText(alt, context.table)}](${destination(placed.src)})`
      : "";
  }

  /**
   * A GitHub table: its first row is the header row, as GitHub requires one,
   * and each column is aligned as its first row's cell is. A cell over
   * several columns or rows fills the first; the rest are left empty.
   */
  private table(rows: Extract<Block, { kind: "table" }>["rows"]): string {
    const layout = tableLayout(rows);
    const { columns } = layout;
    const align: TableAlign[] = [];
    const lines = layout.rows.map((row, index) => {
      const cells: string[] = [];
      for (const { cell, continued } of row) {
        if (index === 0) align.push(cell?.align ?? null);
        cells.push(
          cell && !continued
            ? this.blocks(cell.content, { table: true }).replace(/\n+/g, "<br>")
            : "",
        );
        for (let more = 1; more < (cell?.colspan ?? 1); more++) {
          if (index === 0) align.push(null);
          cells.push("");
        }
      }
      while (cells.length < columns) cells.push("");
      return `| ${cells.join(" | ")} |`;
    });
    if (lines.length === 0) return "";
    const delimiters = Array.from({ length: columns }, (_, column) => delimiter(align[column]));
    lines.splice(1, 0, `|${delimiters.map((each) => ` ${each} |`).join("")}`);
    return lines.join("\n");
  }

  /** Inline content, someone's changes in it as CriticMarkup with who made each and when. */
  inline(content: readonly Inline[], context: Context): string {
    const spans = changeSpans(content);
    return spans
      .map(({ change, content: part }, at) => {
        const text = notCriticMarkup(this.marked(part, context));
        if (!change) return text;
        const marked = change.kind === "insert" ? `{++${text}++}` : `{--${text}--}`;
        const ended = changeEnding(spans, at);
        if (!ended) return marked;
        const note = notCriticMarkup(escapeMarkdownText(this.labels.change(ended), context.table));
        return `${marked}{>>${note}<<}`;
      })
      .join("");
  }

  /**
   * Inline content with its marks: **bold**, *italic*, ~~strike~~,
   * ==highlight==, `code` and [links](…), properly nested; $math$; footnote
   * references; hard breaks.
   */
  private marked(content: readonly Inline[], context: Context): string {
    let out = "";
    /** Marks open at this point, outermost first. */
    let open: OpenMark[] = [];

    /** Closes the open marks from `from` up; whitespace before them moves after them, as CommonMark needs. */
    const closeFrom = (from: number) => {
      if (from >= open.length) return;
      const trailing = /[ \t]*$/.exec(out)?.[0] ?? "";
      out = out.slice(0, out.length - trailing.length);
      for (const mark of open.slice(from).reverse()) out += closingDelimiter(mark);
      out += trailing;
      open = open.slice(0, from);
    };

    for (const item of content) {
      if (item.kind === "break") {
        closeFrom(0);
        out += context.table ? "<br>" : "\\\n";
        continue;
      }
      if (item.kind !== "text") {
        // A Citation in a footnote's text, or an inline agent token, sits apart from the word before.
        if (
          item.kind === "citation" &&
          (context.note || (this.agent && item.footnote.agentCite !== undefined)) &&
          /\S$/.test(out)
        ) {
          out += " ";
        }
        out += this.atom(item, context);
        continue;
      }
      const wanted = wantedMarks(item.marks);
      const keep = open.findIndex((mark) => !wanted.some((want) => sameMark(want, mark)));
      if (keep >= 0) closeFrom(keep);
      let text = item.text;
      const toOpen = wanted.filter((want) => !open.some((mark) => sameMark(want, mark)));
      if (toOpen.length > 0 && text.trim() !== "") {
        // Whitespace stays outside the delimiters.
        const leading = /^[ \t]*/.exec(text)?.[0] ?? "";
        out += leading;
        text = text.slice(leading.length);
        for (const mark of toOpen) out += openingDelimiter(mark);
        open = [...open, ...toOpen];
      }
      out += item.marks.code ? codeSpan(text, context) : escapeMarkdownText(text, context.table);
    }
    closeFrom(0);
    return out;
  }

  private atom(item: Exclude<Inline, { kind: "text" | "break" }>, context: Context): string {
    switch (item.kind) {
      case "math":
        return `$${item.latex}$`;
      case "figure":
        return escapeMarkdownText(item.figure.shown, context.table);
      case "citation": {
        if (!this.citations) return "";
        if (context.note) return citationSource(item.footnote, this.labels);
        const n = this.number({ kind: "citation", footnote: item.footnote });
        return this.agent && item.footnote.agentCite
          ? `${item.footnote.agentCite}[^${n}]`
          : `[^${n}]`;
      }
      case "footnote": {
        const text = this.inline(item.content, { table: false, note: true });
        if (!item.endnote) return `[^${this.number({ kind: "note", text })}]`;
        const label = escapeMarkdownText(noteLabel(this.endnotes.length + 1, item.endnote), false);
        this.endnotes.push({ label, text });
        return `<sup>${label}</sup>`;
      }
      case "image":
        return this.image(item.image, context, false);
      // Markdown has no pages.
      case "pageBreak":
        return "";
      case "cite": {
        // A style's note is a footnote of its own; in the text, or in a footnote's text, its words.
        if (item.note && !context.note) {
          const marker = item.unverified ? ` ${this.labels.unverified}` : "";
          return `[^${this.number({ kind: "note", text: runsMarkdown(item.runs, false) + marker })}]`;
        }
        const text = runsMarkdown(item.runs, context.table);
        return item.unverified
          ? `${text} ${escapeMarkdownText(this.labels.unverified, context.table)}`
          : text;
      }
    }
  }
}

/** A Citation's source, as its footnote says it, e.g. "Tides, p. 2 [unverified]". */
function citationSource(footnote: Footnote, labels: MarkdownLabels, withCite = true): string {
  const marker = footnote.unverified ? ` ${labels.unverified}` : "";
  const cite = withCite && footnote.agentCite ? `${footnote.agentCite} ` : "";
  return `${cite}${escapeMarkdownText(footnote.source, false)}${marker}`;
}

/** A column's cell in a table's delimiter row, which says how the column is aligned. */
function delimiter(align: TableAlign | undefined): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

type OpenMark =
  | { kind: "link"; href: string }
  | { kind: "bold" | "italic" | "strike" | "highlight" };

/** The marks Markdown can write, outermost first. Underline has no Markdown. */
function wantedMarks(marks: Marks): OpenMark[] {
  const wanted: OpenMark[] = [];
  if (marks.link) wanted.push({ kind: "link", href: marks.link });
  if (marks.bold) wanted.push({ kind: "bold" });
  if (marks.italic) wanted.push({ kind: "italic" });
  if (marks.strike) wanted.push({ kind: "strike" });
  if (marks.highlight) wanted.push({ kind: "highlight" });
  return wanted;
}

const sameMark = (a: OpenMark, b: OpenMark) =>
  a.kind === b.kind && (a.kind !== "link" || (b.kind === "link" && a.href === b.href));

function openingDelimiter(mark: OpenMark): string {
  switch (mark.kind) {
    case "link":
      return "[";
    case "bold":
      return "**";
    case "italic":
      return "*";
    case "strike":
      return "~~";
    case "highlight":
      return "==";
  }
}

function closingDelimiter(mark: OpenMark): string {
  return mark.kind === "link" ? `](${destination(mark.href)})` : openingDelimiter(mark);
}

/** A link or image destination: spaces and parentheses would end it early. */
const destination = (url: string) => url.replace(/[ ()<>]/g, (char) => encodeURIComponent(char));

/** Text with CriticMarkup's delimiters escaped, so only the writer opens or closes a change or its note. */
const notCriticMarkup = (text: string) =>
  text.replace(/\{(?=\+\+|--|>>|~~|==)/g, "\\{").replace(/(\+\+|--|<<|~~|==)\}/g, "$1\\}");

function codeSpan(text: string, context: Context): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  const code = context.table ? text.replace(/\|/g, "\\|") : text;
  return `${fence}${pad}${code}${pad}${fence}`;
}

/**
 * Escapes what would start a heading, a quote, a list or a thematic break at
 * the start of a line of a paragraph.
 */
function escapeLineStart(line: string): string {
  const indent = /^ {0,3}/.exec(line)?.[0] ?? "";
  const rest = line.slice(indent.length);
  // "#" headings, ">" quotes, "-" and "+" list items.
  if (/^(#{1,6}|[+-])([ \t]|$)/.test(rest) || rest.startsWith(">")) return `${indent}\\${rest}`;
  // A line of "-" or "=" under a paragraph's text makes it a heading, or a thematic break.
  if (/^(-+|=+)[ \t]*$/.test(rest)) return `${indent}\\${rest}`;
  // "1." and "1)" ordered list items.
  const ordered = /^(\d{1,9})[.)]([ \t]|$)/.exec(rest);
  if (ordered?.[1]) return `${indent}${ordered[1]}\\${rest.slice(ordered[1].length)}`;
  return line;
}
