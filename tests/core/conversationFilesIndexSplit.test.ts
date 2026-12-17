/**
 * A long INDEX.txt is split by Folder (#4392): above CONVERSATION_INDEX_SPLIT_BYTES it lists
 * Folders with their counts and sizes, and each Folder has its own INDEX.txt.
 */

import { describe, expect, it } from "vitest";
import { utf8BytesOf } from "../../src/core/agents/conversationFilesFormat";
import { CONVERSATION_INDEX_SPLIT_BYTES } from "../../src/core/agents/conversationFilesIndex";
import {
  type ConversationFileDocMeta,
  planConversationFiles,
} from "../../src/core/agents/conversationFilesPlan";

const folders = [
  { id: "f-a", name: "Interviews", parentId: null },
  { id: "f-b", name: "合同", parentId: null },
  { id: "f-c", name: "Drafts", parentId: "f-a" },
];

function docs(count: number, folderOf: (i: number) => string | null): ConversationFileDocMeta[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `doc-${i}`,
    name: i % 2 === 0 ? `Interview transcript ${i}.pdf` : `采访记录 ${i}.docx`,
    kind: "pdf" as const,
    folderId: folderOf(i),
    contentHash: `h${i}`,
    contentKey: `k${i}`,
    size: 0,
  }));
}

const note = { id: "mind-2", title: "Plan", folderId: "f-a", contentKey: "n", size: 120 };

describe("the conversation's index by Folder (#4392)", () => {
  it("keeps one list while it is short", () => {
    const plan = planConversationFiles({
      folders,
      documents: docs(20, (i) => (i % 2 === 0 ? "f-a" : "f-b")),
      unreadyDocuments: [],
      notes: [note],
      notSharedCount: 3,
      nothingShared: false,
    });
    expect(plan.listings).toEqual([]);
    expect(plan.indexText).toContain("Documents (20):");
    expect(utf8BytesOf(plan.indexText)).toBeLessThanOrEqual(CONVERSATION_INDEX_SPLIT_BYTES);
  });

  it("lists Folders with counts and sizes, each with its own list, once the list is long", () => {
    const folderOf = (i: number) =>
      i % 4 === 0 ? "f-a" : i % 4 === 1 ? "f-b" : i % 4 === 2 ? "f-c" : null;
    const documents = docs(400, folderOf);
    documents.push({
      id: "doc-named-index",
      name: "INDEX.txt",
      kind: "pdf",
      folderId: "f-a",
      contentHash: "hi",
      contentKey: "ki",
      size: 0,
    });
    const plan = planConversationFiles({
      folders,
      documents,
      unreadyDocuments: [
        { id: "u1", name: "Scan.pdf", kind: "pdf", folderId: "f-b", reason: "reading" },
        { id: "u2", name: "Old.pdf", kind: "pdf", folderId: "f-b", reason: "failed" },
      ],
      notes: [note],
      notSharedCount: 3,
      nothingShared: false,
    });

    const listingPaths = plan.listings.map((each) => each.fullRelPath).sort();
    expect(listingPaths).toEqual([
      "library/Interviews/Drafts/INDEX.txt",
      "library/Interviews/INDEX.txt",
      "library/Unfiled/INDEX.txt",
      "library/合同/INDEX.txt",
    ]);

    const sizes = new Map<string, number>();
    for (const entry of plan.entries) sizes.set(entry.relPath, 2048);
    const root = plan.renderIndex(sizes);
    expect(utf8BytesOf(root)).toBeLessThanOrEqual(CONVERSATION_INDEX_SPLIT_BYTES);
    expect(root).toContain("Documents (401), listed in each Folder's own INDEX.txt:");
    expect(root).toContain(
      "- library/Interviews/INDEX.txt | Folder: Interviews | 101 Documents | 202.0 KB",
    );
    expect(root).toContain(
      "- library/合同/INDEX.txt | Folder: 合同 | 100 Documents | 200.0 KB | 2 not ready yet",
    );
    expect(root).toContain("Not shared: 3 Documents");
    expect(root).toContain("mindId: mind-2");
    expect(root).not.toContain("Interview transcript 0.pdf");

    const contracts = plan.listings.find((each) => each.relPath === "合同/INDEX.txt");
    const contractsText = contracts?.render(sizes) ?? "";
    expect(contractsText).toContain("Documents (100):");
    expect(contractsText).toContain("采访记录 1.docx | pdf | Folder: 合同 | 2.0 KB");
    expect(contractsText).toContain("Not ready yet (2):");
    expect(contractsText).not.toContain("Interview transcript");

    const named = plan.entries.find(
      (entry) => entry.kind === "document" && entry.documentId === "doc-named-index",
    );
    expect(named?.relPath).toBe("Interviews/INDEX (2).txt");
    for (const path of listingPaths) {
      expect(plan.byPath.get(path)).toEqual({ kind: "index", fullRelPath: path });
    }
  });

  it("keeps a not-ready Document in no Folder apart from a Folder the User named Unfiled", () => {
    const plan = planConversationFiles({
      folders: [{ id: "f-u", name: "Unfiled", parentId: null }],
      documents: docs(400, () => "f-u"),
      unreadyDocuments: [
        { id: "u-loose", name: "Loose scan.pdf", kind: "pdf", folderId: null, reason: "reading" },
      ],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });

    const userFolder = plan.listings.find((each) => each.relPath === "Unfiled/INDEX.txt");
    const loose = plan.listings.find((each) => each.relPath === "Unfiled (2)/INDEX.txt");
    expect(userFolder?.render(new Map())).not.toContain("Loose scan.pdf");
    expect(loose?.render(new Map())).toContain("Loose scan.pdf");
  });

  it("gives no Documents heading when only Notes make the list long", () => {
    const notes = Array.from({ length: 400 }, (_, i) => ({
      id: `mind-${i}`,
      title: `Meeting with the regional team, week ${i}`,
      folderId: null,
      contentKey: `n${i}`,
      size: 900,
    }));
    const plan = planConversationFiles({
      folders: [],
      documents: [],
      unreadyDocuments: [],
      notes,
      notSharedCount: 0,
      nothingShared: false,
    });

    const root = plan.renderIndex(new Map());
    expect(root).toContain("mindId: mind-399");
    expect(root).not.toContain("Documents (");
  });

  // protects=split top INDEX.txt keeps the Scope line and "This meeting's Transcript:" section while excluding the own Transcript from Folder sub-indexes (#4392); fails_when=split index drops scopeNotice or ownTranscript or double-lists the Transcript inside a Folder's INDEX.txt
  it("carries the Scope line and This meeting's Transcript into the split top index", () => {
    const documents = docs(400, (i) => (i % 2 === 0 ? "f-a" : "f-b"));
    documents.push({
      id: "doc-own-transcript",
      name: "Transcript · Harbour sync",
      kind: "transcript",
      folderId: "f-a",
      contentHash: "ht",
      contentKey: "kt",
      size: 0,
    });
    const plan = planConversationFiles({
      folders,
      documents,
      unreadyDocuments: [],
      notes: [note],
      notSharedCount: 0,
      nothingShared: false,
      scopeNotice: { kind: "narrow", label: "Folder “Interviews”", language: "en" },
      ownTranscriptId: "doc-own-transcript",
    });

    expect(plan.listings.length).toBeGreaterThan(0);
    const sizes = new Map<string, number>();
    for (const entry of plan.entries) {
      sizes.set(
        entry.relPath,
        entry.kind === "document" && entry.documentId === "doc-own-transcript" ? 4096 : 1024,
      );
    }
    const root = plan.renderIndex(sizes);
    expect(root).toContain(
      "Scope: Folder “Interviews” (only these files are laid out here; the User can widen the scope in the Note’s box).",
    );
    expect(root).toContain("This meeting's Transcript:");
    expect(root).toContain("Transcript · Harbour sync | transcript | Folder: Interviews | 4.0 KB");
    expect(root).toContain("Documents (400), listed in each Folder's own INDEX.txt:");

    const interviews = plan.listings.find((each) => each.relPath === "Interviews/INDEX.txt");
    const interviewsText = interviews?.render(sizes) ?? "";
    expect(interviewsText).toContain("Documents (200):");
    expect(interviewsText).not.toContain("Transcript · Harbour sync");
    expect(interviewsText).not.toContain("This meeting's Transcript:");
    expect(interviewsText).not.toContain("Scope:");
  });
});
