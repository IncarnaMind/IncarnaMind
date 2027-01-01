import type { Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  type CoreBridge,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  PAGE_BREAK_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { frontMind } from "../app";

export interface ProposalMarkSummary {
  id: string;
  request: string;
  kind: "delete-mark" | "insert-mark" | "block-insert" | "block-delete";
  blockIndex: number;
  text: string;
}

export interface ClaimCheckSummary {
  id: string;
  state: string;
  text: string;
}

export interface CitationSummary {
  id: string;
  quote: string;
}

export interface FootnoteSummary {
  id: string;
  text: string;
}

export interface CommentSummary {
  id: string;
  text: string;
}

export interface EditorSnapshot {
  docJson: unknown;
  visibleDomText: string;
  /** Visible text excluding struck waiting-change `<del class="proposal-delete">` spans. */
  visibleOrdinaryText: string;
  visibleBlocks: string[];
  domProposalDeletes: { proposalId: string; text: string; visible: boolean }[];
  proposals: ProposalMarkSummary[];
  duplicateProposalIds: string[];
  claimChecks: ClaimCheckSummary[];
  citations: CitationSummary[];
  footnotes: FootnoteSummary[];
  comments: CommentSummary[];
  storedText: string;
  editorRawText: string;
}

export interface CaseResult {
  id: string;
  action: string;
  content: string;
  language: "en" | "zh-CN";
  passed: boolean;
  violations: string[];
  details?: Record<string, unknown>;
}

const TEXTBLOCK_NAMES = new Set(["paragraph", "heading", "codeBlock", "question"]);
const SKIP_INLINE_Y = new Set([
  CITATION_NODE,
  PAGE_BREAK_NODE,
  DOCUMENT_CHIP_NODE,
  CALCULATED_FIGURE_NODE,
]);

function yInlineText(node: Y.XmlElement): string {
  const parts: string[] = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as Array<{ insert?: unknown }>) {
        if (typeof op.insert === "string") parts.push(op.insert);
      }
    } else if (child instanceof Y.XmlElement) {
      if (SKIP_INLINE_Y.has(child.nodeName)) continue;
      parts.push(yInlineText(child));
    }
  }
  return parts.join("");
}

function collectYTextblocks(node: Y.XmlElement | Y.XmlFragment, out: string[]): void {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === NOTE_TAB_NODE) continue;
    if (TEXTBLOCK_NAMES.has(child.nodeName)) {
      out.push(yInlineText(child));
    } else {
      collectYTextblocks(child, out);
    }
  }
}

function yBlocksRawText(bytes: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  const out: string[] = [];
  collectYTextblocks(doc.getXmlFragment(MIND_CONTENT_FIELD), out);
  doc.destroy();
  return out.join("\n");
}

export async function readStoredBytes(window: Page, mindId: string): Promise<Uint8Array> {
  const arr = await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [snap] = await core.readMindContents([id]);
    return snap ? Array.from(snap.state) : [];
  }, mindId);
  return new Uint8Array(arr);
}

/** Waits briefly for Yjs persistence flush, then takes a full snapshot of DOM + ProseMirror + core Y.Doc. */
export async function takeSnapshot(window: Page, mindId: string): Promise<EditorSnapshot> {
  const editorLoc = frontMind(window).getByTestId("mind-editor");
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80))),
      ),
  );
  const inPage = await editorLoc.evaluate(
    (dom, names) => {
      const ed = (dom as unknown as { editor?: Editor }).editor;
      if (!ed) throw new Error("Missing TipTap editor instance on mind-editor");
      const { doc } = ed.state;

      const visibleTextOf = (root: Element, skipStruckProposal: boolean): string => {
        const parts: string[] = [];
        const walk = (el: Node) => {
          if (el.nodeType === Node.TEXT_NODE) {
            parts.push(el.textContent ?? "");
            return;
          }
          if (!(el instanceof Element)) return;
          if (
            el.classList.contains("change-was") ||
            el.classList.contains("change-section") ||
            el.classList.contains("applied-line") ||
            el.classList.contains("note-tab-hidden") ||
            el.classList.contains("answer-folded")
          ) {
            return;
          }
          if (skipStruckProposal && el.matches("del.proposal-delete")) return;
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") return;
          for (const child of Array.from(el.childNodes)) walk(child);
        };
        walk(root);
        return parts.join("");
      };

      const visibleBlocks: string[] = [];
      const ordinaryBlocks: string[] = [];
      for (const child of Array.from(dom.children)) {
        if (
          child.classList.contains("change-was") ||
          child.classList.contains("change-section") ||
          child.classList.contains("applied-line") ||
          child.classList.contains("note-tab-hidden") ||
          child.classList.contains("answer-folded")
        ) {
          continue;
        }
        const style = getComputedStyle(child);
        if (style.display === "none" || style.visibility === "hidden") continue;
        visibleBlocks.push(visibleTextOf(child, false));
        ordinaryBlocks.push(visibleTextOf(child, true));
      }

      const domProposalDeletes = Array.from(dom.querySelectorAll("del.proposal-delete")).map(
        (el) => ({
          proposalId: el.getAttribute("data-proposal-id") ?? "",
          text: el.textContent ?? "",
          visible: getComputedStyle(el).display !== "none",
        }),
      );

      const proposals: ProposalMarkSummary[] = [];
      const proposalBlocksById = new Map<string, Set<number>>();
      const claimChecks = new Map<string, ClaimCheckSummary>();
      const citations: CitationSummary[] = [];
      const footnotes: FootnoteSummary[] = [];
      const comments = new Map<string, CommentSummary>();

      const recordProposalBlock = (id: string, blockIndex: number) => {
        let set = proposalBlocksById.get(id);
        if (!set) {
          set = new Set();
          proposalBlocksById.set(id, set);
        }
        set.add(blockIndex);
      };

      let topIndex = -1;
      doc.forEach((topNode) => {
        topIndex++;
        const blockIdx = topIndex;
        const visit = (node: typeof topNode) => {
          const propAttr = node.attrs[names.proposalAttr] as
            | { id?: string; request?: string; kind?: "insert" | "delete" }
            | null
            | undefined;
          if (propAttr?.id && (propAttr.kind === "insert" || propAttr.kind === "delete")) {
            proposals.push({
              id: propAttr.id,
              request: propAttr.request ?? "",
              kind: propAttr.kind === "insert" ? "block-insert" : "block-delete",
              blockIndex: blockIdx,
              text: node.textContent,
            });
            recordProposalBlock(propAttr.id, blockIdx);
          }
          if (node.type.name === names.citationNode) {
            citations.push({
              id: String(node.attrs.id ?? ""),
              quote: String(node.attrs.quote ?? ""),
            });
          } else if (node.type.name === names.footnoteNode) {
            footnotes.push({
              id: String(node.attrs[names.blockIdAttr] ?? ""),
              text: node.textContent,
            });
          }
          if (node.isText && node.text) {
            for (const mark of node.marks) {
              if (
                mark.type.name === names.proposalDeleteMark ||
                mark.type.name === names.proposalInsertMark
              ) {
                const id = String(mark.attrs.id ?? "");
                proposals.push({
                  id,
                  request: String(mark.attrs.request ?? ""),
                  kind: mark.type.name === names.proposalDeleteMark ? "delete-mark" : "insert-mark",
                  blockIndex: blockIdx,
                  text: node.text,
                });
                if (id) recordProposalBlock(id, blockIdx);
              } else if (mark.type.name === names.claimCheckMark) {
                const id = String(mark.attrs.id ?? "");
                const existing = claimChecks.get(id);
                if (existing) existing.text += node.text;
                else {
                  claimChecks.set(id, {
                    id,
                    state: String(mark.attrs.state ?? ""),
                    text: node.text,
                  });
                }
              } else if (mark.type.name === names.commentMark) {
                const id = String(mark.attrs.id ?? "");
                const existing = comments.get(id);
                if (existing) existing.text += node.text;
                else comments.set(id, { id, text: node.text });
              }
            }
          }
          node.forEach((child) => {
            visit(child);
          });
        };
        visit(topNode);
      });

      const duplicateProposalIds = Array.from(proposalBlocksById.entries())
        .filter(([, blocks]) => blocks.size > 1)
        .map(([id]) => id);

      const pmTextblocks: string[] = [];
      doc.descendants((node) => {
        if (node.type.name === names.noteTabNode) return false;
        if (node.isTextblock) {
          pmTextblocks.push(node.textContent);
          return false;
        }
        return true;
      });

      return {
        docJson: doc.toJSON(),
        visibleDomText: visibleBlocks.join("\n"),
        visibleOrdinaryText: ordinaryBlocks.join("\n"),
        visibleBlocks,
        domProposalDeletes,
        proposals,
        duplicateProposalIds,
        claimChecks: Array.from(claimChecks.values()),
        citations,
        footnotes,
        comments: Array.from(comments.values()),
        editorRawText: pmTextblocks.join("\n"),
      };
    },
    {
      proposalAttr: PROPOSAL_ATTRIBUTE,
      proposalDeleteMark: PROPOSAL_DELETE_MARK,
      proposalInsertMark: PROPOSAL_INSERT_MARK,
      claimCheckMark: CLAIM_CHECK_MARK,
      citationNode: CITATION_NODE,
      footnoteNode: FOOTNOTE_NODE,
      commentMark: COMMENT_MARK,
      blockIdAttr: BLOCK_ID_ATTRIBUTE,
      noteTabNode: NOTE_TAB_NODE,
    },
  );

  let storedText = "";
  for (let attempt = 0; attempt < 15; attempt++) {
    const bytes = await readStoredBytes(window, mindId);
    storedText = yBlocksRawText(bytes);
    if (storedText === inPage.editorRawText) break;
    await window.waitForTimeout(80);
  }

  return {
    ...inPage,
    storedText,
  };
}

/** Strips volatile block `id` attributes so Undo/Redo compares all visible content, structure, marks, and Proposals. */
function normalizeDoc(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeDoc);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "id" && typeof v === "string") continue;
      out[k] = normalizeDoc(v);
    }
    return out;
  }
  return value;
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeDoc(a)) === JSON.stringify(normalizeDoc(b));
}

/** Checks Rule 3 (screen == stored Note) and Rule 5 (one Undo restores before, Redo restores after). */
export async function checkUndoRedoAndStored(
  window: Page,
  mindId: string,
  before: EditorSnapshot,
  after: EditorSnapshot,
  violations: string[],
): Promise<void> {
  if (after.storedText !== after.editorRawText) {
    violations.push(
      `Rule 3 (screen vs stored): editor="${after.editorRawText.slice(0, 120)}" stored="${after.storedText.slice(0, 120)}"`,
    );
  }
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.focus();
  await window.keyboard.press("ControlOrMeta+z");
  const afterUndo = await takeSnapshot(window, mindId);
  if (!jsonEqual(afterUndo.docJson, before.docJson)) {
    violations.push(
      `Rule 5 (1-step Undo mismatch): expected visible="${before.visibleDomText.slice(0, 100)}" got="${afterUndo.visibleDomText.slice(0, 100)}"`,
    );
  }
  await window.keyboard.press("ControlOrMeta+Shift+z");
  const afterRedo = await takeSnapshot(window, mindId);
  if (!jsonEqual(afterRedo.docJson, after.docJson)) {
    violations.push(
      `Rule 5 (1-step Redo mismatch): expected visible="${after.visibleDomText.slice(0, 100)}" got="${afterRedo.visibleDomText.slice(0, 100)}"`,
    );
  }
}

/** Checks Accept and Refuse on the first visible Proposal in the active Note. */
export async function checkAcceptAndRefuse(
  window: Page,
  mindId: string,
  expectedOnAccept: string,
  expectedOnRefuse: string,
  violations: string[],
  label: string,
): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  const mark = editor
    .locator("ins.proposal-insert:visible, del.proposal-delete:visible, [data-proposal]:visible")
    .first();
  if ((await mark.count()) === 0) {
    violations.push(`Rule 2 (${label}): no visible Proposal mark to open change card`);
    return;
  }
  await mark.click();
  const card = frontMind(window).getByTestId("change-card").first();
  if ((await card.count()) === 0) {
    violations.push(`Rule 2 (${label}): no change-card rendered to Accept/Refuse`);
    return;
  }
  await card.getByTestId("change-accept").click();
  const accepted = await takeSnapshot(window, mindId);
  if (expectedOnAccept !== "" && !accepted.visibleDomText.includes(expectedOnAccept)) {
    violations.push(
      `Rule 2 (${label} Accept): expected "${expectedOnAccept}" in visible="${accepted.visibleDomText.slice(0, 140)}"`,
    );
  }
  if (expectedOnRefuse !== "" && accepted.visibleDomText.includes(expectedOnRefuse)) {
    violations.push(
      `Rule 2 (${label} Accept leaked old): "${expectedOnRefuse}" still visible in "${accepted.visibleDomText.slice(0, 140)}"`,
    );
  }
  await editor.focus();
  await window.keyboard.press("ControlOrMeta+z");
  await window.waitForTimeout(120);

  const markAgain = editor
    .locator("ins.proposal-insert:visible, del.proposal-delete:visible, [data-proposal]:visible")
    .first();
  if ((await markAgain.count()) === 0) {
    violations.push(`Rule 2 (${label} Refuse): Proposal did not return after Undo of Accept`);
    return;
  }
  await markAgain.click();
  const cardAgain = frontMind(window).getByTestId("change-card").first();
  if ((await cardAgain.count()) === 0) {
    violations.push(`Rule 2 (${label} Refuse): change-card did not return after Undo of Accept`);
    return;
  }
  await cardAgain.getByTestId("change-reject").click();
  const refused = await takeSnapshot(window, mindId);
  if (expectedOnRefuse !== "" && !refused.visibleDomText.includes(expectedOnRefuse)) {
    violations.push(
      `Rule 2 (${label} Refuse): expected "${expectedOnRefuse}" in visible="${refused.visibleDomText.slice(0, 140)}"`,
    );
  }
  if (expectedOnAccept !== "" && refused.visibleDomText.includes(expectedOnAccept)) {
    violations.push(
      `Rule 2 (${label} Refuse leaked new): "${expectedOnAccept}" still visible in "${refused.visibleDomText.slice(0, 140)}"`,
    );
  }
  await editor.focus();
  await window.keyboard.press("ControlOrMeta+z");
  await window.waitForTimeout(120);
}
