import type { NodeJSON } from "../../shared/blockJson";
import type { DocumentVersionText } from "../api";
import { diffSteps, splitWords } from "../proposals/diff";
import { type Changes, replaced, wholly } from "./changes";
import { TEXT_BLOCKS } from "./content";
import { alikeness } from "./diffAlign";
import { rowsApart, span, type Unit } from "./diffBlocks";
import { diffWords } from "./diffWords";
import { linesOf, linesOfPages, plainLine } from "./lines";
import { type LinesBefore, linesBefore } from "./linesBefore";

const withText = (text: string): NodeJSON => ({
  type: "paragraph",
  content: text
    .split("\n")
    .flatMap((line, at): NodeJSON[] => [
      ...(at > 0 ? [{ type: "hardBreak" }] : []),
      ...(line === "" ? [] : [{ type: "text", text: line }]),
    ]),
});

const isWords = (node: NodeJSON) => node.type === "text" || node.type === "hardBreak";

/** `block` with its words changed from `was`, or null where they can't be marked in it: one of its nodes says something too. */
function wordsFrom(was: string, block: NodeJSON, changes: Changes): NodeJSON | null {
  if (!TEXT_BLOCKS.has(block.type)) return null;
  const content = block.content ?? [];
  const words = content.filter(isWords);
  if (linesOf(block).join() !== linesOf({ ...block, content: words }).join()) return null;
  const text = words.map((node) => node.text ?? "\n").join("");
  const [lead = "", tail = ""] = [/^\s*/.exec(text)?.[0], /\s*$/.exec(text)?.[0]];
  const before = withText(`${lead}${was.trim()}${tail}`);
  const alike = alikeness(before, block);
  const shown = diffWords(before.content ?? [], content, changes, alike, "words");
  return shown && { ...block, content: shown };
}

/** A cell's line of draft 1's text, cut where each of the cell's own lines now ends. */
function cutAt(was: string, lines: readonly string[]): LinesBefore["was"] {
  if (lines.length < 2) return lines.map(() => was);
  const old = splitWords(plainLine(was));
  const cuts: number[] = [];
  const now = lines.flatMap((line, at) => splitWords(at > 0 ? ` ${line}` : line));
  const ends = lines.map((_, at) => splitWords(lines.slice(0, at + 1).join(" ")).length);
  let [before, after] = [0, 0];
  for (const step of diffSteps(old, now)) {
    if (step !== "insert") before++;
    if (step !== "delete" && ++after === ends[cuts.length]) cuts.push(before);
  }
  cuts[lines.length - 1] = old.length;
  return cuts.map(
    (to, at) =>
      old
        .slice(cuts[at - 1] ?? 0, to)
        .join("")
        .trim() || null,
  );
}

/** Goes through draft 2's Blocks in order, marking in each what draft 1's lines (`before`) said there. */
class Lines {
  /** The line it is at. */
  private at = 0;
  private readonly told = new Set<number>();

  constructor(
    private readonly before: LinesBefore,
    private readonly changes: Changes,
  ) {}

  /** The lines that went before the one it is at, told once. */
  went(): string[] {
    const lines = this.told.has(this.at) ? [] : (this.before.gone.get(this.at) ?? []);
    this.told.add(this.at);
    return lines;
  }

  /** What draft 1 said where `block` is, from its first line to its last. */
  saidAt(block: NodeJSON): string[] {
    return linesOf(block).flatMap((_, index) => {
      const line = this.before.was[this.at + index] ?? null;
      const gone = index > 0 ? (this.before.gone.get(this.at + index) ?? []) : [];
      return [...gone, ...(line === null ? [] : [line])];
    });
  }

  private stateOf(block: NodeJSON): "same" | "new" | "changed" {
    const lines = linesOf(block);
    const said = this.saidAt(block);
    if (lines.length > 0 && said.length === 0) return "new";
    return said.length === lines.length &&
      said.every((line, index) => plainLine(line) === lines[index])
      ? "same"
      : "changed";
  }

  /** `block` with what changed in it marked, or null where only the whole can be. */
  show(block: NodeJSON): { nodes: NodeJSON[]; changed: boolean } | null {
    const end = this.at + linesOf(block).length;
    const state = this.stateOf(block);
    const inside = state === "changed" ? this.inside(block) : block;
    this.at = end;
    if (!inside) return null;
    const nodes = state === "new" ? wholly([block], "insert", this.changes) : [inside];
    return { nodes, changed: state !== "same" };
  }

  private inside(block: NodeJSON): NodeJSON | null {
    if (block.type === "tableRow") return this.row(this.saidAt(block)[0] ?? "", block);
    if (TEXT_BLOCKS.has(block.type)) {
      return wordsFrom(this.saidAt(block).join("\n"), block, this.changes);
    }
    if (!block.content || (block.type === "table" && rowsApart(block) === null)) return null;
    const content: NodeJSON[] = [];
    for (const [index, child] of block.content.entries()) {
      if (index > 0 && linesOf(child).length > 0) {
        const gone = this.went().map((line) => goneFrom(block, child, line));
        if (gone.some((node) => node === null)) return null;
        content.push(
          ...wholly(
            gone.filter((node) => node !== null),
            "delete",
            this.changes,
          ),
        );
      }
      const shown = this.show(child);
      if (!shown) return null;
      content.push(...shown.nodes);
    }
    return { ...block, content };
  }

  private row(was: string, row: NodeJSON): NodeJSON | null {
    const texts = was.split("\t");
    const cells = row.content ?? [];
    const width = cells.reduce((sum, cell) => sum + span(cell, "colspan"), 0);
    if (width !== texts.length) return null;
    let column = 0;
    return {
      ...row,
      content: cells.map((cell) => {
        const old = texts[column] ?? "";
        column += span(cell, "colspan");
        const blocks = cell.content ?? [];
        const lines = blocks.flatMap(linesOf);
        if (plainLine(old) === lines.join(" ")) return cell;
        const within = new Lines({ was: cutAt(old, lines), gone: new Map() }, this.changes);
        const shown = lines.length > 0 ? blocks.map((block) => within.show(block)) : [null];
        const nodes = shown.flatMap((each) => each?.nodes ?? []);
        const whole = shown.includes(null);
        return {
          ...cell,
          content: whole ? replaced([withText(old)], blocks, this.changes) : nodes,
        };
      }),
    };
  }
}

/** A line that went from inside `holder`, before `next`, as a node it can hold: null where it can't. */
function goneFrom(holder: NodeJSON, next: NodeJSON, line: string): NodeJSON | null {
  if (holder.type !== "table") {
    const text = withText(line);
    return holder.type.endsWith("List") ? { type: "listItem", content: [text] } : text;
  }
  const texts = line.split("\t");
  const cells = next.content ?? [];
  if (texts.length !== cells.length) return null;
  return {
    type: "tableRow",
    content: cells.map((cell, at) => ({ ...cell, content: [withText(texts[at] ?? "")] })),
  };
}

/**
 * Draft 2's Blocks with draft 1's words marked in them, where draft 1 is kept as its text alone:
 * its paragraphs and rows are lines of it, so only the words are compared, not how they looked.
 */
export function diffText(
  earlier: DocumentVersionText["pages"],
  current: DocumentVersionText["pages"],
  after: readonly NodeJSON[],
  changes: Changes,
): Unit[] {
  const before = linesBefore(linesOfPages(earlier), linesOfPages(current), after.flatMap(linesOf));
  const lines = new Lines(before, changes);
  const units: Unit[] = [];
  const goneHere = () => {
    const gone = lines.went().map(withText);
    if (gone.length === 0) return;
    const shown = wholly(gone, "delete", changes);
    units.push({ before: gone, after: [], shown, changed: true, wordsOnly: true });
  };
  for (const block of after) {
    if (linesOf(block).length > 0) goneHere();
    const said = lines.saidAt(block).map((line) => withText(line.replaceAll("\t", " ")));
    const shown = lines.show(block);
    units.push({
      before: said,
      after: [block],
      shown: shown?.nodes ?? replaced(said, [block], changes),
      changed: shown?.changed ?? true,
      wordsOnly: true,
    });
  }
  goneHere();
  return units;
}
