import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { DOMParser } from "@xmldom/xmldom";
import * as Y from "yjs";
import { type ClaimCheckAttributes, type CoreBridge, MIND_CONTENT_FIELD } from "../../src/core/api";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { isCheckKey } from "../../src/shared/markKeys";
import { part, unzip } from "../../tests/helpers/docx";
import type { TruthSentence } from "./fixtures";

export interface SentenceMark {
  text: string;
  markId: string;
  state: string;
  says: string | null;
  reason: string | null;
  evidence: ClaimCheckAttributes["evidence"];
  unsupported: ClaimCheckAttributes["unsupported"];
  change: ClaimCheckAttributes["change"];
  checkedAt: string | null;
  inlineCitations: { documentId: string; quote: string; pageFrom: number | null; check: string }[];
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

export function expectedStateOf(expected: TruthSentence["expected"]): string {
  return expected === "not-found" ? "unsupported" : expected;
}

/**
 * Reads every Check mark stored in a Mind's Yjs document (Note or verified file),
 * including its full reason, evidence, unsupported detail, change, timestamp, and
 * any inline Citations in that block.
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
    const byId = new Map<string, { state: string; text: string; parsed: ClaimCheckAttributes }>();
    const inlineCitations: SentenceMark["inlineCitations"] = [];
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === "citation") {
        const rawPage: unknown = child.getAttribute("pageFrom");
        inlineCitations.push({
          documentId: String(child.getAttribute("documentId") ?? ""),
          quote: String(child.getAttribute("quote") ?? ""),
          pageFrom: typeof rawPage === "number" ? rawPage : null,
          check: String(child.getAttribute("check") ?? ""),
        });
        continue;
      }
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
            byId.set(parsed.id, { state: shownState, text: piece, parsed });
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
          says: info.parsed.says ?? null,
          reason: info.parsed.reason ?? null,
          evidence: info.parsed.evidence,
          unsupported: info.parsed.unsupported,
          change: info.parsed.change,
          checkedAt: info.parsed.checkedAt ?? null,
          inlineCitations,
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
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      const cells = row.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const rowLabel = cells[0] ? textOfXml(cells[0]) : "";
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (!cell) continue;
        const colHeading = headers[c] ?? "";
        const prefix =
          r > 0 && c > 0 && rowLabel && colHeading ? `${rowLabel} — ${colHeading}: ` : "";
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
 * Asserts sentence-by-sentence that EVERY fixture truth sentence has a stored mark whose
 * verdict equals the fixture's expected verdict.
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

/**
 * Asserts ON-SCREEN mark placement in a Note editor: each paragraph's rendered vertical position
 * in `[data-testid="mind-editor"]` is paired with the `[data-testid="claim-mark"]` drawn beside it
 * in the margin, and that button's `data-check` must match the fixture truth for that sentence.
 * Shifting any mark onto a neighbouring sentence on screen turns this assertion red.
 */
export async function assertOnScreenNoteMarks(
  window: Page,
  truth: readonly TruthSentence[],
  label: string,
): Promise<void> {
  const placed = await window.evaluate(() => {
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!editor) return { paragraphs: [], marks: [] };
    const paragraphs = Array.from(editor.querySelectorAll<HTMLElement>(":scope > p")).map((p) => {
      const r = p.getBoundingClientRect();
      return {
        text: (p.textContent ?? "").replace(/\s+/g, " ").trim(),
        top: r.top,
        bottom: r.bottom,
      };
    });
    const marks = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="claim-mark"]'),
    ).map((m) => {
      const r = m.getBoundingClientRect();
      return {
        claimId: m.getAttribute("data-claim") ?? "",
        state: m.getAttribute("data-check") ?? "",
        midY: r.top + r.height / 2,
      };
    });
    return { paragraphs, marks };
  });

  const mismatches: string[] = [];
  for (const item of truth) {
    const needle = normalize(item.text);
    const expected = expectedStateOf(item.expected);
    const para = placed.paragraphs.find((p) => p.text.includes(needle));
    if (!para) {
      mismatches.push(`MISSING DOM paragraph [${item.index}]: "${needle.slice(0, 60)}"`);
      continue;
    }
    const candidates = placed.marks.filter(
      (m) => m.midY >= para.top - 8 && m.midY <= para.bottom + 8,
    );
    if (candidates.length === 0) {
      mismatches.push(
        `NO ON-SCREEN MARK aligned with paragraph [${item.index}] (${Math.round(para.top)}..${Math.round(para.bottom)}): "${needle.slice(0, 60)}"`,
      );
      continue;
    }
    const paraMid = (para.top + para.bottom) / 2;
    candidates.sort((a, b) => Math.abs(a.midY - paraMid) - Math.abs(b.midY - paraMid));
    const best = candidates[0]!;
    if (best.state !== expected) {
      mismatches.push(
        `WRONG ON-SCREEN MARK [${item.index}] expected=${expected} actual=${best.state} for "${needle.slice(0, 60)}"`,
      );
    }
  }
  expect(
    mismatches,
    `${label} on-screen Note mark mismatches (${mismatches.length}/${truth.length}):\n${mismatches.slice(0, 10).join("\n")}`,
  ).toEqual([]);
}

export interface OnScreenDomMark {
  claimId: string;
  state: string;
  text: string;
  aligned: boolean;
}

/**
 * Reads every on-screen File check mark currently rendered in the viewer DOM by pairing each
 * `<mark data-file-check="id">` text span with its `[data-testid="file-check-marks"] [data-testid="claim-mark"][data-claim="id"]`
 * button and verifying they sit on the same vertical line.
 */
export async function readOnScreenFileDomMarks(window: Page): Promise<OnScreenDomMark[]> {
  return window.evaluate(() => {
    const textById = new Map<string, { parts: string[]; top: number; bottom: number }>();
    for (const el of document.querySelectorAll<HTMLElement>("mark[data-file-check]")) {
      const id = el.getAttribute("data-file-check");
      if (!id) continue;
      const r = el.getBoundingClientRect();
      const prev = textById.get(id);
      if (prev) {
        prev.parts.push(el.textContent ?? "");
        prev.top = Math.min(prev.top, r.top);
        prev.bottom = Math.max(prev.bottom, r.bottom);
      } else {
        textById.set(id, { parts: [el.textContent ?? ""], top: r.top, bottom: r.bottom });
      }
    }
    const out: OnScreenDomMark[] = [];
    for (const btn of document.querySelectorAll<HTMLElement>(
      '[data-testid="file-check-marks"] [data-testid="claim-mark"]',
    )) {
      const id = btn.getAttribute("data-claim") ?? "";
      const state = btn.getAttribute("data-check") ?? "";
      const span = textById.get(id);
      if (!span) continue;
      const br = btn.getBoundingClientRect();
      const bMid = br.top + br.height / 2;
      const aligned = bMid >= span.top - 10 && bMid <= span.bottom + 10;
      out.push({
        claimId: id,
        state,
        text: span.parts.join("").replace(/\s+/g, " ").trim(),
        aligned,
      });
    }
    return out;
  });
}

/**
 * Asserts on-screen DOM marks in a Word or PDF viewer match every truth sentence in both
 * anchored text, vertical alignment, and rendered `data-check` verdict.
 */
export function assertOnScreenFileDomMarks(
  onScreen: readonly OnScreenDomMark[],
  truth: readonly TruthSentence[],
  label: string,
): void {
  const mismatches: string[] = [];
  for (const item of truth) {
    const needle = normalize(item.text);
    const shortNeedle = needle.slice(0, Math.min(needle.length, 44));
    const expected = expectedStateOf(item.expected);
    const hit = onScreen.find(
      (m) =>
        m.text.includes(needle) ||
        (shortNeedle.length >= 16 && m.text.includes(shortNeedle)) ||
        (m.text.length >= 24 && needle.includes(m.text)),
    );
    if (!hit) {
      mismatches.push(`MISSING ON-SCREEN FILE MARK [${item.index}]: "${needle.slice(0, 60)}"`);
    } else if (!hit.aligned) {
      mismatches.push(
        `MISALIGNED ON-SCREEN FILE MARK [${item.index}] (${hit.claimId}): "${needle.slice(0, 60)}"`,
      );
    } else if (hit.state !== expected) {
      mismatches.push(
        `WRONG ON-SCREEN FILE MARK [${item.index}] expected=${expected} actual=${hit.state} on "${hit.text.slice(0, 60)}"`,
      );
    }
  }
  expect(
    mismatches,
    `${label} on-screen file mark mismatches (${mismatches.length}/${truth.length}, rendered=${onScreen.length}):\n${mismatches.slice(0, 10).join("\n")}`,
  ).toEqual([]);
}

export interface FileListRowPlacement {
  index: number;
  expected: TruthSentence["expected"];
  location: "flagged" | "not-found" | "both" | "missing";
  actualState: string | null;
}

/**
 * Asserts on-screen rows in a Deck or Workbook File Check card match every truth sentence in both
 * rendered text, `data-state` verdict, and list placement (`[data-testid="file-check-item"]` vs
 * the separated `[data-testid="file-check-not-found-item"]` list for mostly-uncovered workbooks).
 */
export async function assertOnScreenFileListMarks(
  window: Page,
  truth: readonly TruthSentence[],
  label: string,
  options?: { notFoundApart?: boolean },
): Promise<FileListRowPlacement[]> {
  const notFoundApart = options?.notFoundApart ?? false;
  const card = window.getByTestId("file-check-card");
  await expect(card).toBeVisible();
  const readRowsFrom = (selector: string) =>
    card.evaluate(
      (root, sel) =>
        Array.from(root.querySelectorAll<HTMLElement>(sel)).map((el) => {
          const placeEl = el.querySelector<HTMLElement>(".file-check-place");
          const place = (placeEl?.textContent ?? "").replace(/\s+/g, " ").trim();
          const textEl = el.querySelector<HTMLElement>(".check-row-text");
          const full = (textEl?.textContent ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
          const body = place && full.startsWith(place) ? full.slice(place.length).trim() : full;
          return {
            state: el.getAttribute("data-state") ?? "",
            place,
            body,
            text: place ? `${place.replace(" · ", " — ")}: ${body}` : body,
            raw: full,
          };
        }),
      selector,
    );

  const readNotFoundRows = async () => {
    const toggle = card.getByTestId("file-check-not-found-toggle");
    if (!notFoundApart) {
      await expect(toggle, `${label} unexpected separated not-found section`).toHaveCount(0);
      return [];
    }
    await expect(toggle, `${label} missing separated not-found toggle`).toBeVisible();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
      await expect(card.getByTestId("file-check-not-found-list")).toBeVisible();
    }
    const more = card.getByTestId("file-check-not-found-more");
    for (let page = 0; page < 200; page++) {
      if (!(await more.isVisible().catch(() => false))) break;
      const before = await card.getByTestId("file-check-not-found-item").count();
      await more.click();
      await expect
        .poll(async () => card.getByTestId("file-check-not-found-item").count())
        .toBeGreaterThan(before);
    }
    await expect(more, `${label} not-found list still has unloaded pages`).toHaveCount(0);
    return readRowsFrom('[data-testid="file-check-not-found-item"]');
  };

  const rowMatches = (
    r: { text: string; body: string; raw: string },
    needle: string,
    shortNeedle: string,
  ) =>
    r.text.includes(needle) ||
    r.body.includes(needle) ||
    r.raw.includes(needle) ||
    (shortNeedle.length >= 12 && (r.text.includes(shortNeedle) || r.body.includes(shortNeedle)));

  const listStateOf = (expected: TruthSentence["expected"]): string => {
    if (expected === "contradicted") return "contradicted";
    if (expected === "not-found") return "look";
    if (expected === "own-view") return "own-view";
    return "supported";
  };

  const checkRows = (
    items: readonly TruthSentence[],
    flaggedRows: Awaited<ReturnType<typeof readRowsFrom>>,
    notFoundRows: Awaited<ReturnType<typeof readRowsFrom>>,
    phase: string,
  ): { placements: FileListRowPlacement[]; mismatches: string[] } => {
    const placements: FileListRowPlacement[] = [];
    const mismatches: string[] = [];
    for (const item of items) {
      const needle = normalize(item.text);
      const shortNeedle = needle.slice(0, Math.min(needle.length, 32));
      const expectedState = listStateOf(item.expected);
      const expectedInNotFound = notFoundApart && item.expected === "not-found";
      const flaggedHit = flaggedRows.find((r) => rowMatches(r, needle, shortNeedle));
      const notFoundHit = notFoundRows.find((r) => rowMatches(r, needle, shortNeedle));
      const location: FileListRowPlacement["location"] =
        flaggedHit && notFoundHit
          ? "both"
          : flaggedHit
            ? "flagged"
            : notFoundHit
              ? "not-found"
              : "missing";
      const actualState =
        (expectedInNotFound ? notFoundHit : flaggedHit)?.state ??
        flaggedHit?.state ??
        notFoundHit?.state ??
        null;
      placements.push({ index: item.index, expected: item.expected, location, actualState });

      if (expectedInNotFound) {
        if (flaggedHit) {
          mismatches.push(
            `${phase} NOT-FOUND ROW IN FLAGGED LIST [${item.index}]: "${needle.slice(0, 60)}"`,
          );
        }
        if (!notFoundHit) {
          mismatches.push(
            `${phase} MISSING NOT-FOUND ROW [${item.index}] (location=${location}): "${needle.slice(0, 60)}"`,
          );
        } else if (notFoundHit.state !== expectedState) {
          mismatches.push(
            `${phase} WRONG NOT-FOUND ROW [${item.index}] expected=${expectedState} actual=${notFoundHit.state} text="${notFoundHit.text.slice(0, 60)}"`,
          );
        }
      } else {
        if (notFoundHit) {
          mismatches.push(
            `${phase} ${item.expected.toUpperCase()} ROW IN NOT-FOUND LIST [${item.index}]: "${needle.slice(0, 60)}"`,
          );
        }
        if (!flaggedHit) {
          mismatches.push(
            `${phase} MISSING FLAGGED ROW [${item.index}] (location=${location}): "${needle.slice(0, 60)}"`,
          );
        } else if (flaggedHit.state !== expectedState) {
          mismatches.push(
            `${phase} WRONG FLAGGED ROW [${item.index}] expected=${expectedState} actual=${flaggedHit.state} text="${flaggedHit.text.slice(0, 60)}"`,
          );
        }
      }
    }
    return { placements, mismatches };
  };

  // First check default (flagged-only) list + separated not-found list match every contradicted / not-found sentence
  const flaggedRows = await readRowsFrom('[data-testid="file-check-item"]');
  const notFoundRows = await readNotFoundRows();
  const flaggedTruth = truth.filter(
    (t) => t.expected === "contradicted" || t.expected === "not-found",
  );
  const defaultCheck = checkRows(flaggedTruth, flaggedRows, notFoundRows, "DEFAULT");
  expect(
    defaultCheck.mismatches,
    `${label} flagged/not-found card rows mismatch (flagged=${flaggedRows.length}, notFound=${notFoundRows.length}):\n${defaultCheck.mismatches.slice(0, 10).join("\n")}`,
  ).toEqual([]);

  // Toggle "Show every check result" and verify EVERY truth sentence is drawn in its expected list
  const toggle = card.getByRole("switch").first();
  if (await toggle.isVisible()) {
    const checked = await toggle.getAttribute("aria-checked");
    if (checked !== "true") {
      await toggle.click();
    }
    await expect
      .poll(
        async () =>
          (await readRowsFrom('[data-testid="file-check-item"]')).length +
          (notFoundApart ? (await readNotFoundRows()).length : 0),
      )
      .toBeGreaterThanOrEqual(truth.length);
    const allFlaggedRows = await readRowsFrom('[data-testid="file-check-item"]');
    const allNotFoundRows = await readNotFoundRows();
    const allCheck = checkRows(truth, allFlaggedRows, allNotFoundRows, "ALL");
    expect(
      allCheck.mismatches,
      `${label} all-results card rows mismatch (flagged=${allFlaggedRows.length}, notFound=${allNotFoundRows.length}):\n${allCheck.mismatches.slice(0, 10).join("\n")}`,
    ).toEqual([]);
    return allCheck.placements;
  }
  return defaultCheck.placements;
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

export type DocxBodyBlock =
  | {
      kind: "paragraph";
      headingLevel: number | null;
      text: string;
      imageHashes: string[];
      footnoteTexts: string[];
      endnoteTexts: string[];
      commentTexts: string[];
      insertedTexts: string[];
      deletedTexts: string[];
    }
  | {
      kind: "table";
      rows: string[][];
    };

/**
 * Parses a `.docx` package into an ordered list of body blocks preserving exact structure:
 * heading levels, paragraph text, image binary hashes in exact block order, anchored footnote
 * and endnote texts, anchored comments, tracked insertions/deletions, and exact 2D table cells.
 */
export function extractDocxStructure(buffer: Buffer): DocxBodyBlock[] {
  const parts = unzip(buffer);
  const parser = new DOMParser();
  const docXml = parser.parseFromString(part(parts, "word/document.xml"), "application/xml");
  const relsXml = parser.parseFromString(
    part(parts, "word/_rels/document.xml.rels"),
    "application/xml",
  );

  const relTargets = new Map<string, string>();
  const relNodes = relsXml.getElementsByTagName("Relationship");
  for (let i = 0; i < relNodes.length; i++) {
    const rel = relNodes.item(i);
    if (!rel) continue;
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (id && target) {
      relTargets.set(id, target.startsWith("/") ? target.slice(1) : `word/${target}`);
    }
  }

  const readNotesMap = (partName: string, tagName: string): Map<string, string> => {
    const map = new Map<string, string>();
    if (!parts.has(partName)) return map;
    const xml = parser.parseFromString(part(parts, partName), "application/xml");
    const nodes = xml.getElementsByTagName(tagName);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes.item(i);
      const id = n?.getAttribute("w:id");
      if (!n || !id) continue;
      const tNodes = n.getElementsByTagName("w:t");
      const pieces: string[] = [];
      for (let j = 0; j < tNodes.length; j++) pieces.push(tNodes.item(j)?.textContent ?? "");
      map.set(id, normalize(pieces.join("")));
    }
    return map;
  };

  const footnotes = readNotesMap("word/footnotes.xml", "w:footnote");
  const endnotes = readNotesMap("word/endnotes.xml", "w:endnote");
  const comments = readNotesMap("word/comments.xml", "w:comment");

  const headingLevelOf = (pEl: Element): number | null => {
    const pPr = pEl.getElementsByTagName("w:pPr").item(0);
    if (!pPr) return null;
    const pStyle = pPr.getElementsByTagName("w:pStyle").item(0)?.getAttribute("w:val") ?? "";
    const match = /^Heading(\d+)$/i.exec(pStyle);
    if (match) return Number(match[1]);
    const outline = pPr.getElementsByTagName("w:outlineLvl").item(0)?.getAttribute("w:val");
    if (outline !== null && outline !== undefined && /^\d+$/.test(outline)) {
      return Number(outline) + 1;
    }
    return null;
  };

  const textInside = (el: Element): string => {
    const tNodes = el.getElementsByTagName("w:t");
    const pieces: string[] = [];
    for (let i = 0; i < tNodes.length; i++) pieces.push(tNodes.item(i)?.textContent ?? "");
    return normalize(pieces.join(""));
  };

  const body = docXml.getElementsByTagName("w:body").item(0);
  if (!body) return [];

  const blocks: DocxBodyBlock[] = [];
  for (let i = 0; i < body.childNodes.length; i++) {
    const child = body.childNodes.item(i);
    if (!child || child.nodeType !== 1) continue;
    const el = child as unknown as Element;
    if (el.tagName === "w:tbl") {
      const rows: string[][] = [];
      for (let r = 0; r < el.childNodes.length; r++) {
        const rNode = el.childNodes.item(r);
        if (!rNode || rNode.nodeType !== 1 || (rNode as unknown as Element).tagName !== "w:tr") {
          continue;
        }
        const rowCells: string[] = [];
        const trEl = rNode as unknown as Element;
        for (let c = 0; c < trEl.childNodes.length; c++) {
          const cNode = trEl.childNodes.item(c);
          if (!cNode || cNode.nodeType !== 1 || (cNode as unknown as Element).tagName !== "w:tc") {
            continue;
          }
          rowCells.push(textInside(cNode as unknown as Element));
        }
        rows.push(rowCells);
      }
      blocks.push({ kind: "table", rows });
    } else if (el.tagName === "w:p") {
      const imageHashes: string[] = [];
      const blips = el.getElementsByTagName("a:blip");
      for (let b = 0; b < blips.length; b++) {
        const rId = blips.item(b)?.getAttribute("r:embed");
        const target = rId ? relTargets.get(rId) : undefined;
        const bytes = target ? parts.get(target) : undefined;
        if (bytes) {
          imageHashes.push(createHash("sha256").update(bytes).digest("hex"));
        }
      }
      const footnoteTexts: string[] = [];
      const fnRefs = el.getElementsByTagName("w:footnoteReference");
      for (let f = 0; f < fnRefs.length; f++) {
        const id = fnRefs.item(f)?.getAttribute("w:id");
        if (id) footnoteTexts.push(footnotes.get(id) ?? "");
      }
      const endnoteTexts: string[] = [];
      const enRefs = el.getElementsByTagName("w:endnoteReference");
      for (let e = 0; e < enRefs.length; e++) {
        const id = enRefs.item(e)?.getAttribute("w:id");
        if (id) endnoteTexts.push(endnotes.get(id) ?? "");
      }
      const commentTexts: string[] = [];
      const cmtStarts = el.getElementsByTagName("w:commentRangeStart");
      for (let c = 0; c < cmtStarts.length; c++) {
        const id = cmtStarts.item(c)?.getAttribute("w:id");
        if (id) commentTexts.push(comments.get(id) ?? "");
      }
      const insertedTexts: string[] = [];
      const insNodes = el.getElementsByTagName("w:ins");
      for (let j = 0; j < insNodes.length; j++) {
        const n = insNodes.item(j);
        if (n) insertedTexts.push(textInside(n));
      }
      const deletedTexts: string[] = [];
      const delNodes = el.getElementsByTagName("w:del");
      for (let j = 0; j < delNodes.length; j++) {
        const n = delNodes.item(j);
        if (!n) continue;
        const delTs = n.getElementsByTagName("w:delText");
        const pieces: string[] = [];
        for (let k = 0; k < delTs.length; k++) pieces.push(delTs.item(k)?.textContent ?? "");
        deletedTexts.push(normalize(pieces.join("")));
      }
      const text = textInside(el);
      if (text !== "" || imageHashes.length > 0 || footnoteTexts.length > 0) {
        blocks.push({
          kind: "paragraph",
          headingLevel: headingLevelOf(el),
          text,
          imageHashes,
          footnoteTexts,
          endnoteTexts,
          commentTexts,
          insertedTexts,
          deletedTexts,
        });
      }
    }
  }
  return blocks;
}
