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
import { sharedMarkOf } from "../../shared/footnoteNumbers";
import type { TableAlign } from "../../shared/markdownTables";
import { escapeMarkdownText } from "../../shared/markdownText";
import { noteLabel } from "../../shared/wordNotes";
import { CHART_FENCE } from "../agents/visuals";
import {
  type Block,
  type HeadingEntry,
  headingEntries,
  type Image,
  type Inline,
  type Marks,
  tableLayout,
} from "../mindText";
import { tabHeading } from "../noteTabs";
import { readRaised } from "../raisedDigits";
import { changedContent, changeEnding, changeSpans } from "../shownChanges";
import { markRun } from "./citations";
import type { ExportLabels } from "./labels";
import { createMarkdownFootnotes, type MarkdownFootnotes } from "./markdownFootnotes";
import {
  codeSpan,
  delimiter,
  escapeLineStart,
  listsAfterTheirLike,
  type MarkdownBlockRange,
  type MarkdownHeadingEntry,
  notCriticMarkup,
  renderTopBlocksWithRanges,
  withoutLastBreaks,
} from "./markdownRanges";
import { chartCaptionMarkdown, citationSource, destination, runsMarkdown } from "./markdownSources";
import { safeLink } from "./printSources";

export type { MarkdownBlockRange, MarkdownHeadingEntry };
export type MarkdownLabels = ExportLabels;

interface Context {
  /** Inside a table cell, where "|" must be escaped and lines can't break. */
  table: boolean;
  /** Inside the text of a footnote the User wrote. */
  note?: boolean;
  inList?: boolean;
  /** Inside a Block a waiting change adds or removes: its Citations stand for themselves (#107). */
  pending?: boolean;
}

/** A picture written beside a Markdown export, which the text links by `name`. */
export interface MarkdownPicture {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

/** A Markdown export: its text, the pictures written beside it, and the footnotes it holds. */
export interface MarkdownExport {
  text: string;
  pictures: MarkdownPicture[];
  footnotes: number;
  blockRanges?: ReadonlyMap<string, MarkdownBlockRange>;
  headings?: readonly MarkdownHeadingEntry[];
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
  /** Record 1-based inclusive line ranges for top-level Blocks carrying `blockId` (#4854). */
  blockRanges?: boolean;
}

export function renderMarkdown(
  title: string,
  blocks: readonly Block[],
  labels: MarkdownLabels,
  options: MarkdownOptions = {},
): MarkdownExport {
  const footnotes = createMarkdownFootnotes(blocks, labels, options.agent === true);
  const pictures: MarkdownPicture[] = [];
  const writer = new MarkdownWriter(
    labels,
    footnotes,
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
  const titlePart = title ? `# ${escapeMarkdownText(title, false)}` : null;
  if (titlePart !== null) parts.push(titlePart);
  writer.tellListsApart(blocks);
  const ranged = options.blockRanges
    ? renderTopBlocksWithRanges(blocks, (each) => writer.renderTopBlock(each), titlePart)
    : null;
  const body = ranged ? ranged.body : writer.blocks(blocks, { table: false });
  if (body) parts.push(body);
  if (writer.endnotes.length > 0) {
    parts.push(`# ${escapeMarkdownText(labels.endnotes, false)}`);
    for (const { label, text } of writer.endnotes) parts.push(`<sup>${label}</sup> ${text}`);
  }
  if (footnotes.count() > 0) parts.push(footnotes.render());
  return {
    text: `${parts.join("\n\n")}\n`,
    pictures,
    footnotes: footnotes.count(),
    ...(ranged && { blockRanges: ranged.blockRanges, headings: ranged.headings }),
  };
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

class MarkdownWriter {
  /** A Word file's endnotes, in the order they are written, each with its label. */
  readonly endnotes: { label: string; text: string }[] = [];
  private otherMarker = new WeakSet<Block>();

  constructor(
    private readonly labels: MarkdownLabels,
    private readonly footnotes: MarkdownFootnotes,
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

  tellListsApart(blocks: readonly Block[]): void {
    for (const each of listsAfterTheirLike(blocks)) this.otherMarker.add(each);
  }

  renderTopBlock(block: Block): string {
    return this.block(block, { table: false });
  }

  blocks(blocks: readonly Block[], context: Context): string {
    this.tellListsApart(blocks);
    return blocks
      .map((block) => this.block(block, context))
      .filter((text) => text.trim() !== "")
      .join("\n\n");
  }

  private block(block: Block, context: Context): string {
    const inner =
      block.inserted !== undefined || block.deleted !== undefined
        ? { ...context, pending: true }
        : context;
    switch (block.kind) {
      case "paragraph":
        return this.inline(withoutLastBreaks(changedContent(block)), inner)
          .split("\n")
          .map(escapeLineStart)
          .join("\n");
      case "heading": {
        const text = this.inline(withoutLastBreaks(changedContent(block)), inner)
          .replace(/\\\n/g, " ")
          .replace(/(^|[ \t])(#+[ \t]*)$/, "$1\\$2");
        return text ? `${"#".repeat(block.level)} ${text}` : "";
      }
      case "tab":
        return this.block(tabHeading(block.title), inner);
      case "question": {
        const text = this.inline(changedContent(block), inner);
        return `**${this.labels.question}**${text ? ` ${text}` : ""}`;
      }
      case "code":
        return codeFence(block.language, block.code);
      case "math":
        return `$$\n${block.latex}\n$$`;
      case "list":
        return this.list(block, inner);
      case "quote":
        return this.blocks(block.content, inner)
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
      case "rule":
        return "---";
      case "table":
        return inner.table ? this.tableInCell(block.rows, inner) : this.table(block.rows, inner);
      case "chart":
        return this.chart(block, inner);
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
    const [dot, bullet] = this.otherMarker.has(block) ? [")", "+"] : [".", "-"];
    return block.items
      .map((item, at) => {
        const marker = block.ordered ? `${number++}${dot}` : bullet;
        const checked = block.checked?.[at];
        const prefix = checked === undefined ? marker : `${marker} [${checked ? "x" : " "}]`;
        const indent = " ".repeat(marker.length + 1);
        // A list right under the item's text stays tight; other Blocks are a paragraph apart.
        let body = "";
        let started = false;
        this.tellListsApart(item);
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

  private chart(block: Extract<Block, { kind: "chart" }>, context: Context): string {
    if (this.agent) {
      const { kind, title } = block.chart;
      const fence = codeFence(CHART_FENCE, JSON.stringify({ kind, title }));
      if (block.ofTable) return fence;
      return [this.table(block.table, context), fence, this.chartSources(block)]
        .filter((part) => part !== "")
        .join("\n\n");
    }
    const parts = [`*${escapeMarkdownText(this.labels.chart(block.chart.title), false)}*`];
    const table = this.table(block.table, context);
    if (table) parts.push(table);
    const sources = this.chartSources(block);
    if (sources) parts.push(sources);
    return parts.join("\n\n");
  }

  /** Where a chart's values come from, on a line: "" for nothing to say. */
  private chartSources(block: Extract<Block, { kind: "chart" }>): string {
    const sources: string[] = [];
    const cited = this.agent
      ? this.inline(block.sources, { table: false }).trim()
      : chartCaptionMarkdown(block.sources, this.labels);
    if (cited) {
      sources.push(
        this.agent ? escapeMarkdownText(this.labels.chartSources, false) + cited : cited,
      );
    }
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
  private table(rows: Extract<Block, { kind: "table" }>["rows"], { pending }: Context): string {
    const layout = tableLayout(rows);
    const { columns } = layout;
    const align: TableAlign[] = [];
    const lines = layout.rows.map((row, index) => {
      const cells: string[] = [];
      for (const { cell, continued } of row) {
        if (index === 0) align.push(cell?.align ?? null);
        cells.push(
          cell && !continued
            ? this.blocks(cell.content, { table: true, pending }).replace(/\n+/g, "<br>")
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

  /** A table in a table's cell, which Markdown has no table for: a line a row. */
  private tableInCell(rows: Extract<Block, { kind: "table" }>["rows"], context: Context): string {
    const lines = rows.map((row) =>
      row.map((cell) => this.blocks(cell.content, context).replace(/\n+/g, " ")).filter(Boolean),
    );
    return lines.flatMap((cells) => cells.join(" \\| ") || []).join("\n");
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

    for (const [index, item] of content.entries()) {
      if (item.kind === "break") {
        closeFrom(0);
        out += context.table ? "<br>" : "\\\n";
        continue;
      }
      if (item.kind !== "text") {
        // In a run of Citations side by side, the first of a note's markers stands for all (#3654).
        if (
          !this.agent &&
          item.kind === "citation" &&
          !context.note &&
          sharedMarkOf(content, index, markRun(context.pending === true)) !== null
        ) {
          continue;
        }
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
      out += item.marks.code
        ? codeSpan(text, context.table)
        : escapeMarkdownText(readRaised(text, item.marks.vertical), context.table);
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
        const n = this.footnotes.citation(item, context.pending === true);
        return this.agent && item.footnote.agentCite
          ? `${item.footnote.agentCite}[^${n}]`
          : `[^${n}]`;
      }
      case "footnote": {
        const text = this.inline(item.content, { table: false, note: true });
        if (!item.endnote) return `[^${this.footnotes.note({ kind: "note", text })}]`;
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
        // A style's note is a footnote of its own; verbatim repeats share one number (#1381).
        if (item.note && !context.note) {
          const marker = item.unverified ? ` ${this.labels.unverified}` : "";
          const checked = (item.checked ?? [])
            .map((line) => `\n${escapeLineStart(escapeMarkdownText(line))}`)
            .join("");
          const text = runsMarkdown(item.runs, false) + marker + checked;
          return `[^${this.footnotes.styledCite(item, text, context.pending === true)}]`;
        }
        const text = runsMarkdown(item.runs, context.table);
        return item.unverified
          ? `${text} ${escapeMarkdownText(this.labels.unverified, context.table)}`
          : text;
      }
    }
  }
}

type OpenMark =
  | { kind: "link"; href: string }
  | { kind: "bold" | "italic" | "strike" | "highlight" };

/** The marks Markdown can write, outermost first. Underline has no Markdown. */
function wantedMarks(marks: Marks): OpenMark[] {
  const wanted: OpenMark[] = [];
  if (safeLink(marks.link)) wanted.push({ kind: "link", href: marks.link });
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
