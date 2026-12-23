import { holdsListNumber, withoutListNumbers } from "../../shared/listNumbers";
import type {
  ComparedBlock,
  ComparedChange,
  ComparedPart,
  ComparisonRow,
  DocumentVersionText,
  MindComparison,
} from "../api";
import { diffSteps, hunksOf, splitWords } from "../proposals/diff";

interface TextBlock {
  tokens: string[];
  key: string;
}

function paragraphsOf(pages: DocumentVersionText["pages"]): TextBlock[] {
  const blocks: TextBlock[] = [];
  for (const page of pages) {
    for (const raw of page.text.split(/\n{2,}/)) {
      const trimmed = raw.trim();
      if (trimmed === "") continue;
      const tokens = splitWords(trimmed);
      blocks.push({ tokens, key: trimmed });
    }
  }
  return blocks;
}

function partsOf(tokens: readonly string[], changes: readonly ComparedChange[]): ComparedPart[] {
  const parts: ComparedPart[] = [];
  tokens.forEach((word, index) => {
    const change = changes[index] ?? "same";
    const last = parts.at(-1);
    if (last?.kind === "text" && last.change === change) {
      last.text += word;
    } else {
      parts.push({ kind: "text", text: word, change });
    }
  });
  return parts;
}

const wholeBlock = (block: TextBlock, change: ComparedChange): ComparedBlock => ({
  kind: "paragraph",
  level: 0,
  marker: "",
  parts: partsOf(
    block.tokens,
    block.tokens.map(() => change),
  ),
});

function pairBlocks(left: TextBlock, right: TextBlock): ComparisonRow {
  const steps = diffSteps(left.tokens, right.tokens);
  const joined = hunksOf(steps, (from, to) => {
    const kept = left.tokens.slice(from, to).join("");
    return kept.replace(/\s+/g, "").length <= 3;
  });
  const leftChanges: ComparedChange[] = left.tokens.map(() => "same");
  const rightChanges: ComparedChange[] = right.tokens.map(() => "same");
  for (const change of joined) {
    leftChanges.fill("removed", change.oldFrom, change.oldTo);
    rightChanges.fill("added", change.newFrom, change.newTo);
  }
  return {
    left: { kind: "paragraph", level: 0, marker: "", parts: partsOf(left.tokens, leftChanges) },
    right: { kind: "paragraph", level: 0, marker: "", parts: partsOf(right.tokens, rightChanges) },
    changed: true,
  };
}

/**
 * Word-by-word comparison between two extracted text versions (Word files, plain text, Markdown,
 * saved web pages), producing the same `MindComparison` shape as Note comparisons.
 */
export function comparePlainTextVersions(
  earlier: DocumentVersionText["pages"],
  later: DocumentVersionText["pages"],
): MindComparison {
  // A version read before the numbers Word draws were (#5023) is compared by its words alone.
  const numbered = [earlier, later].every((pages) =>
    pages.some((page) => holdsListNumber(page.text)),
  );
  const wordsOf = (pages: DocumentVersionText["pages"]) =>
    numbered ? pages : pages.map((page) => ({ ...page, text: withoutListNumbers(page.text) }));
  const left = paragraphsOf(wordsOf(earlier));
  const right = paragraphsOf(wordsOf(later));
  const steps = diffSteps(
    left.map((each) => each.key),
    right.map((each) => each.key),
  );
  const rows: ComparisonRow[] = [];
  let removed: TextBlock[] = [];
  let added: TextBlock[] = [];
  const settle = () => {
    const paired = Math.min(removed.length, added.length);
    for (let index = 0; index < paired; index++) {
      const l = removed[index];
      const r = added[index];
      if (l && r) rows.push(pairBlocks(l, r));
    }
    for (const each of removed.slice(paired)) {
      rows.push({ left: wholeBlock(each, "removed"), right: null, changed: true });
    }
    for (const each of added.slice(paired)) {
      rows.push({ left: null, right: wholeBlock(each, "added"), changed: true });
    }
    removed = [];
    added = [];
  };
  let x = 0;
  let y = 0;
  for (const step of steps) {
    if (step === "delete") {
      const item = left[x++];
      if (item) removed.push(item);
    } else if (step === "insert") {
      const item = right[y++];
      if (item) added.push(item);
    } else {
      settle();
      const l = left[x++];
      const r = right[y++];
      if (l && r) {
        rows.push({
          left: wholeBlock(l, "same"),
          right: wholeBlock(r, "same"),
          changed: false,
        });
      }
    }
  }
  settle();
  return { rows, changes: rows.filter((row) => row.changed).length };
}
