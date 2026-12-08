import { expect, type Page } from "@playwright/test";
import { DOMParser } from "@xmldom/xmldom";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../../src/core/api";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { isCheckKey } from "../../src/shared/markKeys";
import { part, unzip } from "../../tests/helpers/docx";
import type { TruthSentence } from "./fixtures";

export interface SentenceMark {
  text: string;
  markId: string;
  state: string;
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

export function expectedStateOf(expected: TruthSentence["expected"]): string {
  return expected === "not-found" ? "unsupported" : expected;
}

/**
 * Reads every Check mark stored in a Mind's Yjs document (Note or verified file),
 * walking paragraphs, headings, and table cells.
 */
export async function readMindSentenceMarks(window: Page, mindId: string): Promise<SentenceMark[]> {
  const bytes = await window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    if (id.startsWith("file:")) {
      const checkDoc = await bridge.readCheckDoc({ kind: "file", documentId: id.slice(5) });
      return checkDoc ? Array.from(checkDoc.state) : null;
    }
    const snapshots = await bridge.readMindContents([id]);
    const snap = snapshots[0];
    return snap ? Array.from(snap.state) : null;
  }, mindId);
  expect(bytes, `Expected Yjs snapshot for mind ${mindId}`).not.toBeNull();

  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(bytes ?? []));
  const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const marks: SentenceMark[] = [];

  const textOfXml = (el: Y.XmlElement): string => {
    let out = "";
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        const deltas = child.toDelta() as Array<{ insert?: unknown }>;
        for (const d of deltas) if (typeof d.insert === "string") out += d.insert;
      } else if (child instanceof Y.XmlElement) {
        out += textOfXml(child);
      }
    }
    return normalize(out);
  };

  const collectBlock = (el: Y.XmlElement, prefix = "") => {
    let blockText = "";
    const byId = new Map<string, { state: string; text: string }>();
    for (const child of el.toArray()) {
      if (!(child instanceof Y.XmlText)) continue;
      const deltas = child.toDelta() as Array<{
        insert?: unknown;
        attributes?: Record<string, unknown>;
      }>;
      for (const delta of deltas) {
        const piece = typeof delta.insert === "string" ? delta.insert : "";
        blockText += piece;
        if (!delta.attributes) continue;
        for (const [key, value] of Object.entries(delta.attributes)) {
          if (!isCheckKey(key)) continue;
          const parsed = readClaimCheck(value);
          if (!parsed) continue;
          const shownState =
            parsed.state === "unsupported" && parsed.unsupported?.word === "own-view"
              ? "own-view"
              : parsed.state;
          const prev = byId.get(parsed.id);
          if (prev) {
            prev.text += piece;
          } else {
            byId.set(parsed.id, { state: shownState, text: piece });
          }
        }
      }
    }
    for (const [markId, info] of byId.entries()) {
      const sentenceText = normalize(info.text) || normalize(blockText);
      if (sentenceText) {
        marks.push({
          text: prefix ? `${prefix}${sentenceText}` : sentenceText,
          markId,
          state: info.state,
        });
      }
    }
  };

  const walkTable = (tableEl: Y.XmlElement) => {
    const rows = tableEl.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
    const headerRow = rows[0];
    const headers = headerRow
      ? headerRow
          .toArray()
          .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
          .map((cell) => textOfXml(cell))
      : [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      const cells = row.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const rowLabel = cells[0] ? textOfXml(cells[0]) : "";
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (!cell) continue;
        const colHeading = headers[c] ?? "";
        const prefix = c > 0 && rowLabel && colHeading ? `${rowLabel} — ${colHeading}: ` : "";
        for (const child of cell.toArray()) {
          if (child instanceof Y.XmlElement && child.nodeName === "paragraph") {
            collectBlock(child, prefix);
          }
        }
      }
    }
  };

  const walk = (node: unknown) => {
    if (!(node instanceof Y.XmlElement)) return;
    if (node.nodeName === "table") {
      walkTable(node);
      return;
    }
    if (node.nodeName === "paragraph" || node.nodeName === "heading") {
      collectBlock(node);
      return;
    }
    for (const child of node.toArray()) walk(child);
  };

  for (const child of frag.toArray()) walk(child);
  doc.destroy();
  return marks;
}

/**
 * Asserts sentence-by-sentence that EVERY fixture truth sentence has a mark whose
 * drawn verdict equals the fixture's expected verdict. Flipping any single fixture
 * sentence causes this assertion to fail with the exact sentence and mismatch.
 */
export function assertTruthSentenceBySentence(
  marks: readonly SentenceMark[],
  truth: readonly TruthSentence[],
  label: string,
): void {
  const mismatches: string[] = [];
  for (const item of truth) {
    const needle = normalize(item.text);
    const shortNeedle = needle.slice(0, Math.min(needle.length, 48));
    const matched = marks.find(
      (m) =>
        m.text.includes(needle) ||
        (m.text.length >= Math.min(needle.length, 32) && needle.includes(m.text)) ||
        (shortNeedle.length >= 12 && m.text.includes(shortNeedle)),
    );
    const expected = expectedStateOf(item.expected);
    if (!matched) {
      mismatches.push(`MISSING [${item.index}] expected=${expected}: "${needle.slice(0, 70)}"`);
    } else if (matched.state !== expected) {
      mismatches.push(
        `WRONG [${item.index}] expected=${expected} actual=${matched.state} matched="${matched.text.slice(0, 70)}" for "${needle.slice(0, 70)}"`,
      );
    }
  }
  expect(
    mismatches,
    `${label}: ${mismatches.length}/${truth.length} sentence truth mismatches (total marks=${marks.length}, sample=${JSON.stringify(marks.slice(0, 5).map((m) => `${m.state}:${m.text.slice(0, 50)}`))} ):\n${mismatches.slice(0, 10).join("\n")}`,
  ).toEqual([]);
}

export interface DocxCommentAnchor {
  id: string;
  anchoredText: string;
  commentText: string;
}

/**
 * Parses word/document.xml and word/comments.xml to extract every Word comment paired
 * with the exact sentence text wrapped between its commentRangeStart and commentRangeEnd.
 */
export function extractDocxCommentsBySentence(buffer: Buffer): DocxCommentAnchor[] {
  const parts = unzip(buffer);
  if (!parts.has("word/document.xml") || !parts.has("word/comments.xml")) return [];

  const parser = new DOMParser();
  const docXml = parser.parseFromString(part(parts, "word/document.xml"), "application/xml");
  const cmtXml = parser.parseFromString(part(parts, "word/comments.xml"), "application/xml");

  const commentTextById = new Map<string, string>();
  const cmtNodes = cmtXml.getElementsByTagName("w:comment");
  for (let i = 0; i < cmtNodes.length; i++) {
    const node = cmtNodes.item(i);
    if (!node) continue;
    const id = node.getAttribute("w:id");
    if (!id) continue;
    const texts: string[] = [];
    const tNodes = node.getElementsByTagName("w:t");
    for (let j = 0; j < tNodes.length; j++) {
      texts.push(tNodes.item(j)?.textContent ?? "");
    }
    commentTextById.set(id, normalize(texts.join(" ")));
  }

  const active = new Set<string>();
  const anchoredById = new Map<string, string[]>();
  const walk = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.tagName;
      if (tag === "w:commentRangeStart") {
        const id = el.getAttribute("w:id");
        if (id) {
          active.add(id);
          if (!anchoredById.has(id)) anchoredById.set(id, []);
        }
        return;
      }
      if (tag === "w:commentRangeEnd") {
        const id = el.getAttribute("w:id");
        if (id) active.delete(id);
        return;
      }
      if (tag === "w:t" && active.size > 0) {
        const text = el.textContent ?? "";
        for (const id of active) anchoredById.get(id)?.push(text);
        return;
      }
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children.item(i);
      if (child) walk(child);
    }
  };
  walk(docXml as unknown as Node);

  const result: DocxCommentAnchor[] = [];
  for (const [id, commentText] of commentTextById.entries()) {
    const anchoredText = normalize((anchoredById.get(id) ?? []).join(""));
    result.push({ id, anchoredText, commentText });
  }
  return result;
}

/** Returns every word/media/* binary buffer inside a .docx package. */
export function extractDocxMediaBuffers(buffer: Buffer): Buffer[] {
  const parts = unzip(buffer);
  const media: Buffer[] = [];
  for (const [name, bytes] of parts.entries()) {
    if (name.startsWith("word/media/")) media.push(bytes);
  }
  return media;
}
