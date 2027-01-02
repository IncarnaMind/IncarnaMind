import { inflateRawSync } from "node:zlib";
import * as Y from "yjs";
import {
  type Citation,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  MIND_COMMENTS_FIELD,
} from "../../src/core/api";
import { markKeyOf } from "../../src/shared/markKeys";
import { paragraph, run, table, wordFile } from "../../tests/helpers/word";
import { zipFingerprint } from "../../tests/helpers/zip";
import { CHECK_STATES, type NoteRead } from "./notes";

export const ROUNDTRIP_PROFILE = "roundtrip";

export interface RoundtripSeedRecord {
  from: string;
  folderId: string;
  linkedFolderPath: string;
  changedFilePath: string;
  changedFileId: string;
  changedFileName: string;
  waitingMindId: string;
  waitingMindTitle: string;
  waitingReadBefore: NoteRead;
  checkedMarksMindId: string;
  checkedMarksMindTitle: string;
  checkedMarksReadBefore: NoteRead;
  halfCheckedMindId: string;
  halfCheckedMindTitle: string;
  halfCheckedDoneBefore: number;
  halfCheckedTotal: number;
  wordMindId: string;
  wordMindTitle: string;
  wordEditEn: string;
  wordEditZh: string;
  meetingId: string;
  meetingMindId: string | null;
  meetingTranscriptSnippet: string;
  claudeMindId: string;
  claudeMindTitle: string;
  codexMindId: string;
  codexMindTitle: string;
  claudePairingId: string;
  codexPairingId: string;
}

export interface RoundtripAfterMainRecord {
  seed: RoundtripSeedRecord;
  waitingReadAfterMain: NoteRead;
  checkedMarksReadAfterMain: NoteRead;
  mainWaitingMindId: string;
  mainWaitingMindTitle: string;
  wordReadAfterMain: NoteRead;
  wordEditMain: string;
  halfCheckedMarksAfterMain: number;
  changedFileTextAfterMain: string;
  claudeTurnsAfterMain: number;
  codexTurnsAfterMain: number;
  mainWaitingAddedText: string;
}

/**
 * Builds a Word (.docx) file with English and Chinese paragraphs plus a table holding Word
 * tracked changes (<w:ins>/<w:del>), so upgrading from alpha.14 exercises wordTableChangesUpgrade
 * as well as editing and exporting back to .docx.
 */
export function buildRoundtripWordDocx(): Buffer {
  const trackedInsert =
    '<w:ins w:id="1" w:author="Alex" w:date="2026-12-01T10:00:00Z">' +
    run("18,500 EUR") +
    "</w:ins>";
  const trackedDelete =
    '<w:del w:id="2" w:author="Alex" w:date="2026-12-01T10:00:00Z">' +
    '<w:r><w:delText xml:space="preserve">16,000 EUR</w:delText></w:r>' +
    "</w:del>";
  const body = [
    paragraph("Harbour Berth Supply Agreement", { style: "Heading1" }),
    paragraph("Clause 1. Delivery to the North Quay occurs within 14 calendar days."),
    paragraph("条款二：港口泊位维护费用按季度结算。"),
    table([
      ["Quarter", "Fee", "Notes"],
      ["Q1 2026", `${trackedDelete}${trackedInsert}`, "North Quay"],
      ["Q2 2026", "19,200 EUR", "South Quay"],
    ]),
  ].join("");
  return wordFile({ body });
}

/** Validates a .docx zip archive and returns its word/document.xml text. */
export function readDocxDocumentXml(bytes: Uint8Array): string {
  zipFingerprint(bytes);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    if (name === "word/document.xml") {
      return (method === 8 ? inflateRawSync(raw) : raw).toString("utf8");
    }
    offset = dataStart + compressedSize;
  }
  throw new Error("Exported .docx did not contain word/document.xml");
}

function appendTextParagraph(parent: Y.XmlElement | Y.XmlFragment, text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  parent.push([p]);
  p.setAttribute("id", crypto.randomUUID());
  p.insert(0, [new Y.XmlText(text)]);
  return p;
}

/**
 * Builds the initial Note for waiting AI changes of every kind plus comments.
 * Kept compact so `propose_changes` rewrites most of the Note and always enters `waiting` (#3839).
 */
export function buildWaitingSeedNoteUpdate(): Uint8Array {
  const doc = new Y.Doc();
  const comments = doc.getMap(MIND_COMMENTS_FIELD);
  const blocks = doc.getXmlFragment("blocks");

  // ¶1: small inline rewrite target
  appendTextParagraph(blocks, "Tides rise twice a day at Kestrel Bay.");
  // ¶2: full replacement target
  appendTextParagraph(blocks, "The harbour master posts the printed schedule every Tuesday.");
  // ¶3: whole Block removal target
  appendTextParagraph(blocks, "Obsolete winter notice scheduled for complete removal.");

  // ¶4: checklist (taskList)
  const taskList = new Y.XmlElement("taskList");
  blocks.push([taskList]);
  taskList.setAttribute("id", crypto.randomUUID());
  for (const [checked, label] of [
    [false, "Inspect north buoy"],
    [true, "Log morning soundings"],
  ] as const) {
    const item = new Y.XmlElement("taskItem");
    taskList.push([item]);
    item.setAttribute("id", crypto.randomUUID());
    item.setAttribute("checked", checked as unknown as string);
    appendTextParagraph(item, label);
  }

  // ¶5: table
  const tbl = new Y.XmlElement("table");
  blocks.push([tbl]);
  tbl.setAttribute("id", crypto.randomUUID());
  const rows = [
    ["Year", "Calls"],
    ["2024", "110"],
    ["2025", "124"],
    ["2026", "140"],
  ];
  for (const [rowIndex, cells] of rows.entries()) {
    const tr = new Y.XmlElement("tableRow");
    tbl.push([tr]);
    for (const value of cells) {
      const cell = new Y.XmlElement(rowIndex === 0 ? "tableHeader" : "tableCell");
      tr.push([cell]);
      cell.setAttribute("colspan", 1 as unknown as string);
      cell.setAttribute("rowspan", 1 as unknown as string);
      appendTextParagraph(cell, value);
    }
  }

  // Short comment paragraph with one open and one resolved comment.
  const commentP = new Y.XmlElement("paragraph");
  blocks.push([commentP]);
  commentP.setAttribute("id", crypto.randomUUID());
  const commentText = new Y.XmlText();
  commentP.push([commentText]);
  commentText.insert(0, "Check ");
  commentText.insert(commentText.length, "berth depth", {
    [markKeyOf(COMMENT_MARK, "rt-comment-open")]: { id: "rt-comment-open" },
  });
  commentText.insert(commentText.length, " & ");
  commentText.insert(commentText.length, "pilot roster", {
    [markKeyOf(COMMENT_MARK, "rt-comment-resolved")]: { id: "rt-comment-resolved" },
  });
  commentText.insert(commentText.length, ".");
  comments.set("rt-comment-open", {
    id: "rt-comment-open",
    author: null,
    createdAt: "2026-12-02T09:00:00.000Z",
    text: "Confirm latest sounding chart.",
    resolvedAt: null,
    replies: [
      {
        id: "rt-reply-1",
        author: null,
        createdAt: "2026-12-02T09:05:00.000Z",
        text: "Checking now.",
      },
    ],
  });
  comments.set("rt-comment-resolved", {
    id: "rt-comment-resolved",
    author: null,
    createdAt: "2026-12-02T08:00:00.000Z",
    text: "Signed off by harbour office.",
    resolvedAt: "2026-12-02T08:30:00.000Z",
    replies: [],
  });

  return Y.encodeStateAsUpdate(doc);
}

/** Builds a Note holding all four check-mark states (supported, unsupported, contradicted, not-checked). */
export function buildCheckedMarksNoteUpdate(evidence: Citation | null): Uint8Array {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("blocks");
  for (const [index, state] of CHECK_STATES.entries()) {
    const p = new Y.XmlElement("paragraph");
    blocks.push([p]);
    p.setAttribute("id", crypto.randomUUID());
    const t = new Y.XmlText();
    p.push([t]);
    const sentence =
      state === "supported" && evidence
        ? evidence.quote
        : `Roundtrip claim ${index + 1}: East pier holds ${20 + index} cranes.`;
    t.insert(0, sentence, {
      [markKeyOf(CLAIM_CHECK_MARK, `rt-check-${index}`)]: {
        id: `rt-check-${index}`,
        request: `rt-check-${index}`,
        action: "check-against-documents",
        state,
        reason: state === "not-checked" ? "absence-read-limit" : null,
        providerId: null,
        modelId: "stand-in",
        text: sentence,
        evidence: state === "not-checked" ? null : evidence,
        says: null,
        unsupported:
          state === "unsupported"
            ? { word: "not-found", reason: "No Document says so.", covered: null, uncovered: null }
            : null,
        calculation: null,
        detail: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: false },
        versions: evidence
          ? [{ documentId: evidence.documentId, contentHash: evidence.contentHash }]
          : [],
        excluded: [],
        checkedAt: "2026-12-02T09:00:00.000Z",
      },
    });
  }
  return Y.encodeStateAsUpdate(doc);
}
