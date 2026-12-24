import { getSchema, type JSONContent } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { MindContentSnapshot } from "../../../src/core/api";
import { MIND_CONTENT_FIELD } from "../../../src/core/api";
import { noteExtensions } from "../../../src/renderer/src/editor/noteSchema";

/** One thing the note says: a list item, a table's row, or a sentence of a paragraph. */
export interface NoteEntry {
  text: string;
  /** The headings and the list item it is under, outermost first. */
  under: string[];
  /** In a list of tasks: under such a heading, a checkbox, or a row of a table that names owners. */
  listed: boolean;
  /** Its checkbox: ticked or not; null without one. */
  done?: boolean | null;
  /** What the note's Citations and checks beside it quote. */
  quotes: { quote: string; atMs: number | null }[];
}

const TASKS =
  /action|task|to.?do|next step|follow.?up|who does what|commitment|待办|任务|行动|后续|下一步|跟进|分工|要做/i;
const OWNERS = /owner|who\b|assignee|responsible|负责|谁/i;

function textOf(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  return (node.content ?? []).map(textOf).join(node.type === "table" ? "\n" : "");
}

function quotesOf(value: unknown, documentId: string, into: NoteEntry["quotes"]): void {
  if (Array.isArray(value)) {
    for (const each of value) quotesOf(each, documentId, into);
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.documentId === documentId && typeof record.quote === "string" && record.quote) {
      const location = record.location as { kind?: string; from?: number } | null | undefined;
      const atMs = location?.kind === "time" ? (location.from ?? null) : null;
      if (!into.some((each) => each.quote === record.quote && each.atMs === atMs)) {
        into.push({ quote: record.quote, atMs });
      }
    }
    for (const each of Object.values(record)) quotesOf(each, documentId, into);
  }
}

const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u)
    .map((each) => each.trim())
    .filter((each) => /[\p{L}\p{N}]/u.test(each));

export function noteEntries(
  snapshot: Pick<MindContentSnapshot, "state">,
  transcriptId: string,
): NoteEntry[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Uint8Array.from(snapshot.state));
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      getSchema(noteExtensions()),
    ).toJSON() as JSONContent;
    const entries: NoteEntry[] = [];
    const headings: { level: number; text: string }[] = [];
    const add = (
      text: string,
      from: JSONContent | JSONContent[],
      parents: string[],
      listed: boolean,
      done: boolean | null = null,
    ) => {
      const quotes: NoteEntry["quotes"] = [];
      quotesOf(from, transcriptId, quotes);
      entries.push({
        text: text.replace(/\s+/g, " ").trim(),
        under: [...headings.map((each) => each.text), ...parents],
        listed,
        done,
        quotes,
      });
    };
    const underTasks = (parents: string[]) =>
      TASKS.test([...headings.map((each) => each.text), ...parents].join(" / "));
    const walk = (nodes: JSONContent[], parents: string[]) => {
      let lead = "";
      for (const node of nodes) {
        const content = node.content ?? [];
        if (node.type === "heading") {
          const level = Number(node.attrs?.level ?? 1);
          while ((headings.at(-1)?.level ?? 0) >= level) headings.pop();
          headings.push({ level, text: textOf(node).trim() });
          lead = "";
        } else if (node.type === "paragraph") {
          const text = textOf(node).trim();
          // “**Action items**” or “Owen:” alone leads what follows it, as a heading does.
          if (
            /[:：]$/u.test(text) ||
            (text.length < 40 &&
              TASKS.test(text) &&
              content.length === 1 &&
              content[0]?.marks?.some((mark) => mark.type === "bold"))
          ) {
            lead = text;
          }
          const within = lead && lead !== text ? [...parents, lead] : parents;
          for (const sentence of sentencesOf(text)) add(sentence, node, within, false);
        } else if (node.type === "listItem" || node.type === "taskItem") {
          const own = content.filter((each) => !/List$/.test(each.type ?? ""));
          const nested = content.filter((each) => /List$/.test(each.type ?? ""));
          const text = own.map(textOf).join(" ").trim();
          const listed = node.type === "taskItem" || underTasks(parents);
          const done = node.type === "taskItem" ? node.attrs?.checked === true : null;
          if (text) add(text, own, parents, listed && nested.length === 0, done);
          walk(nested, text ? [...parents, text] : parents);
        } else if (node.type === "table") {
          const rows = content.map((row) => (row.content ?? []).map((cell) => textOf(cell).trim()));
          const owned = rows[0]?.some((cell) => OWNERS.test(cell)) ?? false;
          for (const [index, row] of rows.entries()) {
            if (index > 0)
              add(
                row.join(" | "),
                content[index] ?? [],
                lead ? [...parents, lead] : parents,
                owned || underTasks(parents),
              );
          }
        } else {
          walk(content, lead ? [...parents, lead] : parents);
        }
      }
    };
    walk(root.content ?? [], []);
    return entries;
  } finally {
    doc.destroy();
  }
}

/** The note as a person reads it, for the report. */
export function entriesAsText(entries: readonly NoteEntry[]): string {
  let under = "";
  const lines: string[] = [];
  for (const entry of entries) {
    const place = entry.under.join(" › ");
    if (place !== under) lines.push("", `[${place}]`);
    under = place;
    const box = entry.done === true ? "[x]" : entry.done === false ? "[ ]" : null;
    lines.push(`${box ?? (entry.listed ? "- (task)" : "-")} ${entry.text}`);
  }
  return lines.join("\n").trim();
}
