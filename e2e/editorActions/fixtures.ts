import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  type CoreBridge,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { markKeyOf } from "../../src/shared/markKeys";
import { targetHash } from "../../src/shared/proposals";

export function setProposalRequest(
  doc: Y.Doc,
  request: string,
  options: { wordChange?: boolean } = {},
): void {
  doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(
    request,
    options.wordChange
      ? {
          source: "word-change",
          author: "Reviewer",
          date: "2026-12-08T12:00:00.000Z",
        }
      : {
          source: "edit-with-ai",
          action: "instruction",
          reason: "Clarify wording",
          createdAt: "2026-12-08T12:00:00.000Z",
        },
  );
}

export function plainParagraph(text: string, id: string = randomUUID()): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (text.length > 0) {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  return p;
}

export function headingBlock(text: string, level = 2, id: string = randomUUID()): Y.XmlElement {
  const h = new Y.XmlElement("heading");
  h.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  h.setAttribute("level", level as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, text);
  h.insert(0, [t]);
  return h;
}

/** A rewritten paragraph or heading whose original text is hidden behind `.change-rewritten` by default. */
export function rewrittenBlock(
  doc: Y.Doc,
  oldText: string,
  newText: string,
  options: {
    nodeName?: "paragraph" | "heading";
    level?: number;
    id?: string;
    proposalId?: string;
    request?: string;
    wordChange?: boolean;
  } = {},
): Y.XmlElement {
  const proposalId =
    options.proposalId ?? `${options.wordChange ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const request = options.request ?? `req-${randomUUID()}`;
  setProposalRequest(doc, request, { wordChange: options.wordChange });
  const ref = { id: proposalId, request, target: targetHash(oldText) };
  const el = new Y.XmlElement(options.nodeName ?? "paragraph");
  el.setAttribute(BLOCK_ID_ATTRIBUTE, options.id ?? randomUUID());
  if (options.nodeName === "heading") {
    el.setAttribute("level", (options.level ?? 2) as unknown as string);
  }
  const t = new Y.XmlText();
  t.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, proposalId)]: ref });
  t.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, proposalId)]: ref,
    ...(options.wordChange ? {} : { [GENERATED_MARK]: {} }),
  });
  el.insert(0, [t]);
  return el;
}

export function rewrittenParagraph(
  doc: Y.Doc,
  oldText: string,
  newText: string,
  options: { id?: string; proposalId?: string; request?: string; wordChange?: boolean } = {},
): Y.XmlElement {
  return rewrittenBlock(doc, oldText, newText, { ...options, nodeName: "paragraph" });
}

/** A whole paragraph added or removed by a Proposal (`PROPOSAL_ATTRIBUTE`). */
export function blockProposalParagraph(
  doc: Y.Doc,
  text: string,
  kind: "insert" | "delete",
  options: { id?: string; proposalId?: string; request?: string; wordChange?: boolean } = {},
): Y.XmlElement {
  const proposalId =
    options.proposalId ?? `${options.wordChange ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const request = options.request ?? `req-${randomUUID()}`;
  setProposalRequest(doc, request, { wordChange: options.wordChange });
  const attr = {
    id: proposalId,
    request,
    kind,
    target: targetHash(kind === "delete" ? text : ""),
  };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, options.id ?? randomUUID());
  p.setAttribute(PROPOSAL_ATTRIBUTE, attr as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, text, kind === "insert" && !options.wordChange ? { [GENERATED_MARK]: {} } : {});
  p.insert(0, [t]);
  return p;
}

export function makeClaimCheck(sentence: string, state = "supported"): Record<string, unknown> {
  return {
    id: randomUUID(),
    request: "check-1",
    action: "check-against-documents",
    state,
    text: sentence,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-08T12:00:00.000Z",
  };
}

export function makeCitationNode(
  documentId: string,
  quote: string,
  documentName = "Harbour Report.txt",
  contentHash = "",
): Y.XmlElement {
  const node = new Y.XmlElement(CITATION_NODE);
  node.setAttribute("id", randomUUID());
  node.setAttribute("passageId", `passage-${documentId}`);
  node.setAttribute("documentId", documentId);
  node.setAttribute("documentName", documentName);
  node.setAttribute("contentHash", contentHash);
  node.setAttribute("location", {
    kind: "text",
    offset: 0,
    length: quote.length,
  } as unknown as string);
  node.setAttribute("quote", quote);
  node.setAttribute("check", "found");
  return node;
}

export function makeFootnoteNode(text: string): Y.XmlElement {
  const node = new Y.XmlElement(FOOTNOTE_NODE);
  node.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, text);
  node.insert(0, [t]);
  return node;
}

export function richAnnotatedParagraph(
  doc: Y.Doc,
  options: {
    sentence: string;
    boldWord: string;
    commentWord: string;
    commentText: string;
    documentId: string;
    documentName?: string;
    contentHash?: string;
    citationQuote: string;
    footnoteText?: string;
  },
): Y.XmlElement {
  const commentId = randomUUID();
  doc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
    id: commentId,
    author: "Reviewer",
    createdAt: "2026-12-08T12:00:00.000Z",
    text: options.commentText,
    resolvedAt: null,
    replies: [],
  });
  const check = makeClaimCheck(options.sentence);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, options.sentence, { [CLAIM_CHECK_MARK]: check });
  const boldAt = options.sentence.indexOf(options.boldWord);
  if (boldAt >= 0) t.format(boldAt, options.boldWord.length, { bold: {} });
  const commentAt = options.sentence.indexOf(options.commentWord);
  if (commentAt >= 0) {
    t.format(commentAt, options.commentWord.length, {
      [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
    });
  }
  const children: (Y.XmlText | Y.XmlElement)[] = [
    t,
    makeCitationNode(
      options.documentId,
      options.citationQuote,
      options.documentName,
      options.contentHash,
    ),
  ];
  if (options.footnoteText) children.push(makeFootnoteNode(options.footnoteText));
  p.insert(0, children);
  return p;
}

export function noteTabBlock(title: string, id: string = randomUUID()): Y.XmlElement {
  const tab = new Y.XmlElement(NOTE_TAB_NODE);
  tab.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  tab.setAttribute(NOTE_TAB_TITLE_ATTRIBUTE, title);
  return tab;
}

export function questionAndAnswerBlocks(
  questionText: string,
  answerBlocks: Y.XmlElement[],
): [Y.XmlElement, Y.XmlElement] {
  const qId = randomUUID();
  const q = new Y.XmlElement(QUESTION_BLOCK);
  q.setAttribute(BLOCK_ID_ATTRIBUTE, qId);
  const qt = new Y.XmlText();
  qt.insert(0, questionText);
  q.insert(0, [qt]);

  const a = new Y.XmlElement(ANSWER_BLOCK);
  a.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  a.setAttribute("questionId", qId);
  a.setAttribute("state", "done");
  a.insert(0, answerBlocks);
  return [q, a];
}

/** A table with a merged header cell, a checked cell, a rewritten cell, and a removed row Proposal. */
export function tableWithMergedAndProposal(
  doc: Y.Doc,
  options: {
    mergedHeading: string;
    row1: [string, string];
    rewrittenCell?: { oldText: string; newText: string };
    removedRow: [string, string];
    checkedCell: string;
    row3Right: string;
  },
): Y.XmlElement {
  const proposalId = `prop-${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setProposalRequest(doc, request);
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());

  const r0 = new Y.XmlElement("tableRow");
  const h0 = new Y.XmlElement("tableHeader");
  h0.setAttribute("colspan", 2 as unknown as string);
  h0.setAttribute("rowspan", 1 as unknown as string);
  h0.insert(0, [plainParagraph(options.mergedHeading)]);
  r0.insert(0, [h0]);

  const r1 = new Y.XmlElement("tableRow");
  options.row1.forEach((value, idx) => {
    const c = new Y.XmlElement("tableCell");
    c.setAttribute("colspan", 1 as unknown as string);
    c.setAttribute("rowspan", 1 as unknown as string);
    c.insert(0, [
      idx === 0 && options.rewrittenCell
        ? rewrittenParagraph(doc, options.rewrittenCell.oldText, options.rewrittenCell.newText)
        : plainParagraph(value),
    ]);
    r1.insert(idx, [c]);
  });

  const r2 = new Y.XmlElement("tableRow");
  r2.setAttribute(PROPOSAL_ATTRIBUTE, {
    id: proposalId,
    request,
    kind: "delete",
    target: targetHash(options.removedRow.join("")),
  } as unknown as string);
  options.removedRow.forEach((value, idx) => {
    const c = new Y.XmlElement("tableCell");
    c.setAttribute("colspan", 1 as unknown as string);
    c.setAttribute("rowspan", 1 as unknown as string);
    c.insert(0, [plainParagraph(value)]);
    r2.insert(idx, [c]);
  });

  const r3 = new Y.XmlElement("tableRow");
  const c30 = new Y.XmlElement("tableCell");
  c30.setAttribute("colspan", 1 as unknown as string);
  c30.setAttribute("rowspan", 1 as unknown as string);
  const checkedP = new Y.XmlElement("paragraph");
  checkedP.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const ct = new Y.XmlText();
  ct.insert(0, options.checkedCell, {
    [CLAIM_CHECK_MARK]: makeClaimCheck(options.checkedCell),
  });
  checkedP.insert(0, [ct]);
  c30.insert(0, [checkedP]);

  const c31 = new Y.XmlElement("tableCell");
  c31.setAttribute("colspan", 1 as unknown as string);
  c31.setAttribute("rowspan", 1 as unknown as string);
  c31.insert(0, [plainParagraph(options.row3Right)]);
  r3.insert(0, [c30, c31]);

  table.insert(0, [r0, r1, r2, r3]);
  return table;
}

export async function seedNote(
  window: Page,
  title: string,
  build: (doc: Y.Doc, blocks: Y.XmlFragment) => void,
): Promise<string> {
  const doc = new Y.Doc();
  build(doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  const update = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return window.evaluate(
    async ({ name, bytes }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
      await core.closeMind(mind.id);
      return mind.id;
    },
    { name: title, bytes: update },
  );
}

export async function deleteNote(window: Page, mindId: string): Promise<void> {
  await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.deleteMind(id);
  }, mindId);
}
