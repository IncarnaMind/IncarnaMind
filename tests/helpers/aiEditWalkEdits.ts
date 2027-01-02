import { detectOwnLanguage } from "../../src/core/documents/textLanguage";
import { hasWords, sentenceSpans, wordsAt } from "../../src/shared/sentences";
import { EN_NAMES, type WalkLang, ZH_NAMES } from "./aiEditWalkNote";

export interface Rng {
  next(): number;
  pick<T>(items: readonly T[]): T;
}

export type ParsedKind =
  | "title"
  | "heading"
  | "paragraph"
  | "listItem"
  | "taskItem"
  | "blockquote"
  | "table"
  | "tableCell"
  | "picture"
  | "blockMath"
  | "other";

export interface ParsedBlock {
  readonly name: string;
  readonly index: number;
  readonly raw: string;
  readonly kind: ParsedKind;
  readonly held: boolean;
  readonly tableRows?: readonly (readonly string[])[];
  readonly tableCellNames?: readonly string[];
}

export interface ProposeChange {
  paragraph: string;
  text?: string;
  remove?: boolean;
}

export type EditKind =
  | "one_word"
  | "add_sentence"
  | "reword"
  | "shorten"
  | "split_two"
  | "merge_two"
  | "to_bullets"
  | "to_table"
  | "to_quote"
  | "to_heading"
  | "from_structure_to_para"
  | "summary_under_title"
  | "move_section"
  | "split_list_item"
  | "table_add_sort_row"
  | "replace_all_names"
  | "same_text"
  | "remove_bold"
  | "list_kind_convert"
  | "swap_paragraphs";

export interface PlannedEdit {
  readonly kind: EditKind;
  readonly habits: readonly string[];
  readonly changes: ProposeChange[];
  readonly droppedSentences: readonly string[];
  readonly intentionalRemovals: readonly string[];
  readonly boldRemoved: boolean;
  readonly heavyRewrite: boolean;
  readonly expectedNoOp: boolean;
  readonly expectedAddedCitations?: number;
}

const HELD_PREFIX = /^\((?:changes waiting|waiting|being written|等待确认|正在写入)[^)]*\)\s*/i;
const TABLE_HEADER = /^\((?:table|表格)[^)]*\)\s*$/i;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "\\|";
      i += 1;
    } else if (trimmed[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

/** Parses `read_mind({ named: true })` markdown exactly as an outside AI model reads it. */
export function parseNamedRead(markdown: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const sections = markdown.split(/\n{2,}/);

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^¶(\d+)\s+([\s\S]*)$/);
    if (!match) continue;
    const index = Number(match[1]);
    const name = `¶${index}`;
    const rest = match[2] ?? "";
    const firstLine = rest.split("\n")[0] ?? "";

    if (TABLE_HEADER.test(firstLine.trim())) {
      const lines = rest.split("\n").slice(1);
      const rows: string[][] = [];
      const cellNames: string[] = [];
      let held = false;
      for (const line of lines) {
        if (!line.trim().startsWith("|")) continue;
        const cells = splitTableRow(line);
        if (isSeparatorRow(cells)) continue;
        const cleanRow: string[] = [];
        for (const cell of cells) {
          const cellMatch = cell.match(/^¶(\d+)\s*([\s\S]*)$/);
          if (cellMatch) {
            const cName = `¶${cellMatch[1]}`;
            cellNames.push(cName);
            let cBody = cellMatch[2] ?? "";
            if (HELD_PREFIX.test(cBody)) {
              held = true;
              cBody = cBody.replace(HELD_PREFIX, "");
            }
            cleanRow.push(cBody.trim());
            blocks.push({
              name: cName,
              index: Number(cellMatch[1]),
              raw: cBody.trim(),
              kind: "tableCell",
              held: HELD_PREFIX.test(cellMatch[2] ?? ""),
            });
          } else {
            cleanRow.push(cell.trim());
          }
        }
        if (cleanRow.length > 0) rows.push(cleanRow);
      }
      blocks.push({
        name,
        index,
        raw: formatMarkdownTable(rows),
        kind: "table",
        held,
        tableRows: rows,
        tableCellNames: cellNames,
      });
      continue;
    }

    // Handle multi-line list sections where each line starts with ¶N
    const lines = trimmed.split("\n");
    const allNamedLines = lines.length > 1 && lines.every((l) => /^¶\d+\s+/.test(l.trim()));
    if (allNamedLines) {
      for (const line of lines) {
        const lm = line.trim().match(/^¶(\d+)\s+([\s\S]*)$/);
        if (!lm) continue;
        blocks.push(classifySingle(Number(lm[1]), lm[2] ?? ""));
      }
      continue;
    }

    blocks.push(classifySingle(index, rest));
  }

  return blocks.sort((a, b) => a.index - b.index);
}

function classifySingle(index: number, rawBody: string): ParsedBlock {
  const name = `¶${index}`;
  const held = HELD_PREFIX.test(rawBody);
  const raw = rawBody.replace(HELD_PREFIX, "");

  let kind: ParsedKind = "paragraph";
  if (index === 0 && raw.startsWith("#")) kind = "title";
  else if (/^#{1,6}\s/.test(raw)) kind = "heading";
  else if (/^\s*[-*]\s+\[[ xX]\]\s/.test(raw)) kind = "taskItem";
  else if (/^\s*(?:[-*+]|\d+\.)\s/.test(raw)) kind = "listItem";
  else if (/^>\s/.test(raw)) kind = "blockquote";
  else if (/^!\[[^\]]*\]\([^)]+\)$/.test(raw.trim())) kind = "picture";
  else if (raw.trim().startsWith("$$") && raw.trim().endsWith("$$")) kind = "blockMath";
  else if (raw.trim() === "---" || raw.trim().startsWith("```")) kind = "other";

  return { name, index, raw, kind, held };
}

export function formatMarkdownTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (row: readonly string[]) => {
    const out = [...row];
    while (out.length < width) out.push("");
    return out;
  };
  const header = pad(rows[0] ?? []);
  const sep = header.map(() => "---");
  const body = rows.slice(1).map(pad);
  return [header, sep, ...body].map((r) => `| ${r.join(" | ")} |`).join("\n");
}

function splitSentences(text: string): string[] {
  // Mask ![alt](url) so sentenceSpans does not split on the leading "!" of markdown images.
  const images: string[] = [];
  const masked = text.replace(/!\[[^\]]*\]\([^)]+\)/g, (match) => {
    images.push(match);
    return `IMGPLACEHOLDER${images.length - 1}END`;
  });
  const out: string[] = [];
  for (const span of sentenceSpans(masked)) {
    const part = wordsAt(masked, span)
      .trim()
      .replace(/IMGPLACEHOLDER(\d+)END/g, (_m, idx) => images[Number(idx)] ?? "");
    if (hasWords(part)) out.push(part);
  }
  return out;
}

/** Ensures handles like `[kept:1]`, `[note:1]`, `$...$`, `![...](...)` are untouched when swapping a word. */
function replaceOneWord(raw: string, rng: Rng): string | null {
  const pairs: readonly [string, string][] = [
    ["confirmed", "verified"],
    ["verified", "confirmed"],
    ["baseline", "standard"],
    ["standard", "baseline"],
    ["reserve", "buffer"],
    ["buffer", "reserve"],
    ["closing", "wrapping"],
    ["wrapping", "closing"],
    ["vendor", "supplier"],
    ["supplier", "vendor"],
    ["summary", "overview"],
    ["overview", "summary"],
    ["flagged", "noted"],
    ["noted", "flagged"],
    ["targets", "goals"],
    ["goals", "targets"],
    ["确认", "核实"],
    ["核实", "确认"],
    ["基准", "标准"],
    ["标准", "基准"],
    ["关键", "核心"],
    ["核心", "关键"],
    ["成本", "费用"],
    ["费用", "成本"],
    ["采购", "采买"],
    ["进度", "进展"],
  ];
  const candidates = pairs.filter(([from]) => raw.includes(from));
  if (candidates.length === 0) return null;
  const [from, to] = rng.pick(candidates);
  // Avoid replacing inside `code` or $math$ or [kept:n]
  const idx = raw.indexOf(from);
  if (idx < 0) return null;
  const before = raw.slice(0, idx);
  if ((before.split("`").length - 1) % 2 === 1) return null;
  if ((before.split("$").length - 1) % 2 === 1) return null;
  return `${raw.slice(0, idx)}${to}${raw.slice(idx + from.length)}`;
}

function applyModelHabits(
  text: string,
  rng: Rng,
  opts: { allowWholeBold: boolean; allowWhitespace: boolean; allowBulletStar: boolean },
): { text: string; habits: string[] } {
  let out = text;
  const habits: string[] = [];

  if (rng.next() < 0.25) {
    // Straight <-> curly quotes outside code/math
    if (out.includes('"')) {
      let open = true;
      out = out.replace(/"/g, () => {
        const ch = open ? "“" : "”";
        open = !open;
        return ch;
      });
      habits.push("curly_quotes");
    } else if (out.includes("“") && out.includes("”")) {
      out = out.replace(/[“”]/g, '"');
      habits.push("straight_quotes");
    }
  }

  if (opts.allowBulletStar && rng.next() < 0.35 && /^- /m.test(out)) {
    out = out.replace(/^- (?!\[[ xX]\])/gm, "* ");
    habits.push("star_bullet");
  }

  if (opts.allowWholeBold && rng.next() < 0.35) {
    if (out.includes("re**view**")) {
      out = out.replace("re**view**", "**review**");
      habits.push("whole_bold_en");
    } else if (out.includes("**预**算")) {
      out = out.replace("**预**算", "**预算**");
      habits.push("whole_bold_zh");
    }
  }

  if (opts.allowWhitespace && rng.next() < 0.25) {
    out = out
      .split("\n")
      .map((line, i) => (i === 0 && line.trim() !== "" ? `${line} ` : line))
      .join("\n");
    habits.push("trailing_space");
  }

  if (opts.allowWhitespace && rng.next() < 0.2 && out.includes("\n\n")) {
    out = out.replace("\n\n", "\n\n\n");
    habits.push("extra_blank_line");
  }

  return { text: out, habits };
}

function extraSentence(lang: WalkLang, rng: Rng): string {
  const useZh = lang === "zh" || (lang === "mixed" && rng.next() < 0.5);
  return useZh
    ? rng.pick([
        "请在下周五前同步最新进展。",
        "后续安排将在例会上进一步确认。",
        "相关凭证需与财务团队核对一致。",
      ])
    : rng.pick([
        "Share the updated timeline before Friday.",
        "Finance will confirm the final ledger on Monday.",
        "Keep the signed addendum attached for audit.",
      ]);
}

function stripLeadingMarker(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s+/, "")
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .trim();
}

const ALL_EDIT_KINDS: readonly EditKind[] = [
  "one_word",
  "add_sentence",
  "reword",
  "shorten",
  "split_two",
  "merge_two",
  "to_bullets",
  "to_table",
  "to_quote",
  "to_heading",
  "from_structure_to_para",
  "summary_under_title",
  "move_section",
  "split_list_item",
  "table_add_sort_row",
  "replace_all_names",
  "same_text",
  "remove_bold",
  "list_kind_convert",
  "swap_paragraphs",
];

/** Plans one realistic model edit from the current `read_mind` snapshot. */
export function planModelEdit(
  parsed: readonly ParsedBlock[],
  rng: Rng,
  lang: WalkLang,
  preferredKind?: EditKind,
  freshCiteToken?: string,
): PlannedEdit | null {
  const editable = parsed.filter((b) => !b.held && b.kind !== "tableCell");
  const plainParas = editable.filter((b) => b.kind === "paragraph" && b.raw.trim() !== "");
  const multiSentenceParas = plainParas.filter((b) => splitSentences(b.raw).length >= 2);
  const tables = editable.filter((b) => b.kind === "table" && (b.tableRows?.length ?? 0) >= 2);
  const listItems = editable.filter((b) => b.kind === "listItem" || b.kind === "taskItem");
  const structured = editable.filter(
    (b) => b.kind === "heading" || b.kind === "blockquote" || b.kind === "listItem",
  );
  const boldParas = plainParas.filter((b) => /\*\*[^*]+\*\*/.test(b.raw));

  const tryKind = (kind: EditKind): PlannedEdit | null => {
    switch (kind) {
      case "one_word": {
        const candidates = plainParas.filter((p) => replaceOneWord(p.raw, rng) !== null);
        if (candidates.length === 0) return null;
        const target = rng.pick(candidates);
        const updated = replaceOneWord(target.raw, rng);
        if (!updated) return null;
        const styled = applyModelHabits(updated, rng, {
          allowWholeBold: true,
          allowWhitespace: true,
          allowBulletStar: false,
        });
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "add_sentence": {
        if (plainParas.length === 0) return null;
        const target = rng.pick(plainParas);
        const added = extraSentence(lang, rng);
        const sep = /[\u4e00-\u9fff。！？]$/.test(target.raw.trim()) ? "" : " ";
        const styled = applyModelHabits(`${target.raw.trimEnd()}${sep}${added}`, rng, {
          allowWholeBold: true,
          allowWhitespace: true,
          allowBulletStar: false,
        });
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "reword": {
        if (plainParas.length === 0) return null;
        const target = rng.pick(plainParas);
        const sents = splitSentences(target.raw);
        if (sents.length === 0) return null;
        // Light reword (~35%) keeps most User words so Check 3 applies; occasionally heavy (~25% of rewords)
        const heavy = rng.next() < 0.25;
        let nextText: string;
        if (!heavy && sents.length >= 2) {
          const updatedFirst = replaceOneWord(sents[0] ?? "", rng) ?? `${sents[0]} (updated)`;
          nextText = [updatedFirst, ...sents.slice(1)].join(" ");
        } else if (!heavy) {
          const replaced = replaceOneWord(target.raw, rng);
          nextText = replaced
            ? `${replaced} ${extraSentence(lang, rng)}`
            : `Updated: ${target.raw}`;
        } else {
          // Keep any [kept:n] / [note:n] / $math$ handles while rewording prose (avoid currency $9.4 ... $48.2)
          const handles = [
            ...(target.raw.match(/\[(?:kept|note):\d+\]/g) ?? []),
            ...(target.raw.match(
              /\$(?:E = mc\^2|\\frac\{a\}\{b\}|r = 0\.115|\\sum_\{i=1\}\^\{n\} x_i)\$/g,
            ) ?? []),
            ...(target.raw.match(/!\[[^\]]*\]\([^)]+\)/g) ?? []),
          ];
          const useZh = detectOwnLanguage(target.raw) === "Chinese";
          const base = useZh
            ? "本次调整重新梳理了执行节奏与预算边界，并将重点事项汇总供团队审核。"
            : "This revision reframes the operating schedule and summarizes key items for review.";
          nextText = handles.length > 0 ? `${base} ${handles.join(" ")}` : base;
        }
        const styled = applyModelHabits(nextText, rng, {
          allowWholeBold: true,
          allowWhitespace: true,
          allowBulletStar: false,
        });
        const origSents = splitSentences(
          target.raw
            .replace(/\[(?:kept|note):\d+\]/g, " ")
            .replace(/!\[[^\]\n]*\]\([^)\n]+\)/g, " ")
            .replace(
              /\$(?:E = mc\^2|\\frac\{a\}\{b\}|r = 0\.115|\\sum_\{i=1\}\^\{n\} x_i)\$/g,
              " ",
            ),
        );
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: heavy && origSents.length > 1 ? origSents : [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: heavy,
          expectedNoOp: false,
        };
      }

      case "shorten": {
        if (multiSentenceParas.length === 0) return null;
        const target = rng.pick(multiSentenceParas);
        const sents = splitSentences(target.raw);
        if (sents.length < 2) return null;
        // Drop the last sentence (avoid dropping one with [kept:n]/[note:n] if another exists)
        const dropIdx =
          sents.length >= 2 &&
          !/\[(?:kept|note):\d+\]|\$[^$]+\$|!\[/.test(sents[sents.length - 1] ?? "")
            ? sents.length - 1
            : 0;
        const dropped = sents[dropIdx] ?? "";
        const kept = sents.filter((_, i) => i !== dropIdx).join(" ");
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: kept }],
          droppedSentences: [dropped],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "split_two": {
        if (multiSentenceParas.length === 0) return null;
        const target = rng.pick(multiSentenceParas);
        const sents = splitSentences(target.raw);
        if (sents.length < 2) return null;
        const mid = Math.max(1, Math.floor(sents.length / 2));
        const text = `${sents.slice(0, mid).join(" ")}\n\n${sents.slice(mid).join(" ")}`;
        const styled = applyModelHabits(text, rng, {
          allowWholeBold: true,
          allowWhitespace: true,
          allowBulletStar: false,
        });
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "merge_two": {
        const pairs: [ParsedBlock, ParsedBlock][] = [];
        for (let i = 0; i + 1 < editable.length; i++) {
          const a = editable[i];
          const b = editable[i + 1];
          if (
            a &&
            b &&
            a.kind === "paragraph" &&
            b.kind === "paragraph" &&
            b.index === a.index + 1
          ) {
            pairs.push([a, b]);
          }
        }
        if (pairs.length === 0) return null;
        const [a, b] = rng.pick(pairs);
        let merged = `${a.raw.trimEnd()} ${b.raw.trimStart()}`;
        let expectedAddedCitations: number | undefined;
        if (freshCiteToken && /\[kept:\d+\]/.test(b.raw) && rng.next() < 0.7) {
          const freshBit =
            lang === "zh" ? `补充核对见${freshCiteToken}。` : `Cross-check ${freshCiteToken}.`;
          merged =
            rng.next() < 0.5
              ? `${a.raw.trimEnd()} ${freshBit} ${b.raw.trimStart()}`
              : `${a.raw.trimEnd()} ${b.raw.trimStart()} ${freshBit}`;
          expectedAddedCitations = 1;
        }
        return {
          kind,
          habits: [],
          changes: [
            { paragraph: a.name, text: merged },
            { paragraph: b.name, remove: true },
          ],
          droppedSentences: [],
          intentionalRemovals: [b.name],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
          ...(expectedAddedCitations ? { expectedAddedCitations } : {}),
        };
      }

      case "to_bullets": {
        if (multiSentenceParas.length === 0) return null;
        const target = rng.pick(multiSentenceParas);
        const sents = splitSentences(target.raw);
        const raw = sents.map((s) => `- ${s}`).join("\n");
        const styled = applyModelHabits(raw, rng, {
          allowWholeBold: true,
          allowWhitespace: true,
          allowBulletStar: true,
        });
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "to_table": {
        if (multiSentenceParas.length === 0) return null;
        const target = rng.pick(multiSentenceParas);
        const sents = splitSentences(target.raw).map((s) => s.replace(/\|/g, "\\|"));
        const rows = [
          lang === "zh" ? ["序号", "内容"] : ["No.", "Detail"],
          ...sents.map((s, idx) => [String(idx + 1), s]),
        ];
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: formatMarkdownTable(rows) }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "to_quote": {
        if (plainParas.length === 0) return null;
        const target = rng.pick(plainParas);
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: `> ${target.raw}` }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "to_heading": {
        const shortParas = plainParas.filter(
          (p) => p.raw.length < 180 && !/\[(?:kept|note):\d+\]|!\[/.test(p.raw),
        );
        if (shortParas.length === 0) return null;
        const target = rng.pick(shortParas);
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: `## ${target.raw}` }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "from_structure_to_para": {
        if (structured.length === 0) return null;
        const target = rng.pick(structured);
        const plain = stripLeadingMarker(target.raw);
        if (!plain) return null;
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: plain }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "summary_under_title": {
        const title = editable.find((b) => b.index === 0);
        if (!title) return null;
        const summary =
          lang === "zh"
            ? "摘要：本笔记汇总预算金额、关键节点与责任分工。"
            : "Summary: This note tracks budget figures, milestones, and ownership.";
        return {
          kind,
          habits: [],
          changes: [{ paragraph: "¶0+", text: summary }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "move_section": {
        // Find a level-2 heading followed immediately by a plain paragraph, and move both elsewhere
        const sections: [ParsedBlock, ParsedBlock][] = [];
        for (let i = 0; i + 1 < editable.length; i++) {
          const h = editable[i];
          const p = editable[i + 1];
          if (h && p && h.kind === "heading" && p.kind === "paragraph" && p.index === h.index + 1) {
            sections.push([h, p]);
          }
        }
        if (sections.length === 0) return null;
        const [h, p] = rng.pick(sections);
        const anchorCandidates = editable.filter(
          (b) =>
            b.name !== h.name &&
            b.name !== p.name &&
            b.kind !== "table" &&
            b.kind !== "listItem" &&
            b.kind !== "taskItem",
        );
        if (anchorCandidates.length === 0) return null;
        const anchor = rng.pick(anchorCandidates);
        let movedPara = p.raw;
        let expectedAddedCitations: number | undefined;
        if (freshCiteToken && /\[kept:\d+\]/.test(p.raw) && rng.next() < 0.7) {
          const freshBit =
            lang === "zh" ? `补充核对见${freshCiteToken}。` : `Cross-check ${freshCiteToken}.`;
          movedPara =
            rng.next() < 0.5
              ? `${freshBit} ${p.raw.trimStart()}`
              : `${p.raw.trimEnd()} ${freshBit}`;
          expectedAddedCitations = 1;
        }
        return {
          kind,
          habits: [],
          changes: [
            { paragraph: h.name, remove: true },
            { paragraph: p.name, remove: true },
            { paragraph: `${anchor.name}+`, text: `${h.raw}\n\n${movedPara}` },
          ],
          droppedSentences: [],
          intentionalRemovals: [h.name, p.name],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
          ...(expectedAddedCitations ? { expectedAddedCitations } : {}),
        };
      }

      case "split_list_item": {
        if (listItems.length === 0) return null;
        const target = rng.pick(listItems);
        const prefix =
          target.kind === "taskItem"
            ? (target.raw.match(/^\s*[-*]\s+\[[ xX]\]\s+/)?.[0] ?? "- [ ] ")
            : (target.raw.match(/^\s*(?:[-*+]|\d+\.)\s+/)?.[0] ?? "- ");
        const body = stripLeadingMarker(target.raw);
        const sents = splitSentences(body);
        const partA = sents.length >= 2 ? (sents[0] ?? body) : body;
        const partB =
          sents.length >= 2
            ? sents.slice(1).join(" ")
            : lang === "zh"
              ? "补充跟进项"
              : "Follow-up item";
        const raw = `${prefix}${partA}\n${prefix}${partB}`;
        const styled = applyModelHabits(raw, rng, {
          allowWholeBold: false,
          allowWhitespace: true,
          allowBulletStar: target.kind !== "taskItem",
        });
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "table_add_sort_row": {
        if (tables.length === 0) return null;
        const table = rng.pick(tables);
        const rows = table.tableRows ?? [];
        if (rows.length < 2) return null;
        const header = rows[0] ?? [];
        const dataRows = rows.slice(1).map((r) => [...r]);
        const cols = header.length;
        // Either add a row, sort data rows, or both
        const mode = rng.pick(["add", "sort", "both"] as const);
        if (mode === "add" || mode === "both") {
          const newRow =
            lang === "zh"
              ? ["分项Z", "1,200 万元", "周远"].slice(0, cols)
              : ["Track Z", "$640", "Nora Grant"].slice(0, cols);
          while (newRow.length < cols) newRow.push("—");
          dataRows.push(newRow);
        }
        if (mode === "sort" || mode === "both") {
          dataRows.sort((a, b) => (b[0] ?? "").localeCompare(a[0] ?? ""));
        }
        return {
          kind,
          habits: [],
          changes: [{ paragraph: table.name, text: formatMarkdownTable([header, ...dataRows]) }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "replace_all_names": {
        const allNames = [...EN_NAMES, ...ZH_NAMES];
        const matchingNames = allNames.filter((n) => plainParas.some((p) => p.raw.includes(n)));
        if (matchingNames.length === 0) return null;
        const fromName = rng.pick(matchingNames);
        const isZh = ZH_NAMES.includes(fromName);
        const toName = isZh ? "高明" : "Claire Wu";
        const changes: ProposeChange[] = [];
        for (const p of plainParas) {
          if (!p.raw.includes(fromName)) continue;
          changes.push({ paragraph: p.name, text: p.raw.replaceAll(fromName, toName) });
        }
        if (changes.length === 0) return null;
        return {
          kind,
          habits: [],
          changes,
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "same_text": {
        const pool = [...plainParas, ...structured];
        if (pool.length === 0) return null;
        const target = rng.pick(pool);
        const withHabit = rng.next() < 0.4;
        const styled = withHabit
          ? applyModelHabits(target.raw, rng, {
              allowWholeBold: false,
              allowWhitespace: true,
              allowBulletStar: true,
            })
          : { text: target.raw, habits: [] };
        return {
          kind,
          habits: styled.habits,
          changes: [{ paragraph: target.name, text: styled.text }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: styled.habits.length === 0,
        };
      }

      case "remove_bold": {
        if (boldParas.length === 0) return null;
        const target = rng.pick(boldParas);
        const unbolded = target.raw.replace(/\*\*([^*]+)\*\*/g, "$1");
        if (unbolded === target.raw) return null;
        return {
          kind,
          habits: [],
          changes: [{ paragraph: target.name, text: unbolded }],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: true,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "list_kind_convert": {
        // Find a contiguous run of list items (`listItem` or `taskItem`) and convert whole or 1 item.
        const runs: ParsedBlock[][] = [];
        let cur: ParsedBlock[] = [];
        for (const b of editable) {
          if (b.kind === "listItem" || b.kind === "taskItem") {
            const prev = cur.at(-1);
            if (prev && b.index === prev.index + 1) cur.push(b);
            else {
              if (cur.length >= 2) runs.push(cur);
              cur = [b];
            }
          } else {
            if (cur.length >= 2) runs.push(cur);
            cur = [];
          }
        }
        if (cur.length >= 2) runs.push(cur);
        if (runs.length === 0) return null;
        const run = rng.pick(runs);
        const firstRaw = run[0]?.raw.trimStart() ?? "";
        const isOrdered = /^\d+[.)]\s/.test(firstRaw);
        const isTask = /^[-*]\s+\[[ xX]\]\s/.test(firstRaw);
        const targets: ("ordered" | "bullet" | "task")[] = isOrdered
          ? ["bullet", "task"]
          : isTask
            ? ["ordered", "bullet"]
            : ["ordered", "task"];
        const targetKind = rng.pick(targets);
        const partial = run.length >= 3 && rng.next() < 0.35;
        const slice = partial ? [run[1] as ParsedBlock] : run;
        const changes: ProposeChange[] = slice.map((item, idx) => {
          const body = stripLeadingMarker(item.raw);
          const prefix =
            targetKind === "ordered"
              ? `${idx + 1}. `
              : targetKind === "task"
                ? idx % 2 === 0
                  ? "- [ ] "
                  : "- [x] "
                : "- ";
          return { paragraph: item.name, text: `${prefix}${body}` };
        });
        return {
          kind,
          habits: [],
          changes,
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }

      case "swap_paragraphs": {
        const swappable = plainParas.filter((p) => !/!\[/.test(p.raw));
        if (swappable.length < 2) return null;
        // Prefer pairing a bold/styled paragraph with a distinct plain paragraph.
        const swappableBold = swappable.filter((p) => /\*\*[^*]+\*\*/.test(p.raw));
        const first = swappableBold.length > 0 ? rng.pick(swappableBold) : rng.pick(swappable);
        const others = swappable.filter(
          (p) => p.name !== first.name && p.raw.trim() !== first.raw.trim(),
        );
        if (others.length === 0) return null;
        const second = rng.pick(others);
        return {
          kind,
          habits: [],
          changes: [
            { paragraph: first.name, text: second.raw },
            { paragraph: second.name, text: first.raw },
          ],
          droppedSentences: [],
          intentionalRemovals: [],
          boldRemoved: false,
          heavyRewrite: false,
          expectedNoOp: false,
        };
      }
    }
  };

  if (preferredKind) {
    const direct = tryKind(preferredKind);
    if (direct) return direct;
  }

  // Shuffle order deterministically and pick first viable edit
  const order = [...ALL_EDIT_KINDS];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = order[i];
    order[i] = order[j] as EditKind;
    order[j] = tmp as EditKind;
  }
  for (const kind of order) {
    const planned = tryKind(kind);
    if (planned) return planned;
  }
  return null;
}
