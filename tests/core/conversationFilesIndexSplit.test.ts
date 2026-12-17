/**
 * A long INDEX.txt is split by Folder (#4392): above CONVERSATION_INDEX_SPLIT_BYTES it lists
 * Folders with their counts and sizes, and each Folder has its own INDEX.txt.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { utf8BytesOf } from "../../src/core/agents/conversationFilesFormat";
import {
  readConversationSourceDocs,
  readFolderByDocument,
} from "../../src/core/agents/conversationFilesGather";
import { CONVERSATION_INDEX_SPLIT_BYTES } from "../../src/core/agents/conversationFilesIndex";
import {
  type ConversationFileDocMeta,
  planConversationFiles,
} from "../../src/core/agents/conversationFilesPlan";
import { migrate, openDatabase } from "../../src/core/storage";
import { createTempDataFolder } from "../helpers/core";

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

    const root = plan.renderIndex(new Map(plan.entries.map((entry) => [entry.relPath, 900])));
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

  // protects=an unfiled meeting Transcript is never listed under Unfiled or Not in a Folder (both as own Transcript and in a split index), and never collides with a Folder named Meetings (#4392); fails_when=an unfiled meeting Transcript lands under Unfiled or Folder: Not in a Folder or overwrites a Folder named Meetings
  it("gives unfiled meeting Transcripts their own Meetings label in flat and split indexes without colliding with a Meetings Folder", () => {
    const flatPlan = planConversationFiles({
      folders,
      documents: [
        {
          id: "doc-unfiled-meeting",
          name: "Transcript · Pricing call",
          kind: "transcript",
          folderId: null,
          meeting: { title: "Pricing call", kind: "meeting" },
          contentHash: "hm",
          contentKey: "km",
          size: 0,
        },
      ],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
      ownTranscriptId: "doc-unfiled-meeting",
    });
    expect(flatPlan.entries[0]?.relPath).toBe("Meetings/Transcript · Pricing call.txt");
    expect(flatPlan.indexText).toContain(
      "- library/Meetings/Transcript · Pricing call.txt | Transcript · Pricing call | transcript | Meeting: Pricing call |",
    );
    expect(flatPlan.indexText).not.toContain("Unfiled");
    expect(flatPlan.indexText).not.toContain("Not in a Folder");

    // Split index with another unfiled meeting Transcript + a real Folder literally named "Meetings".
    const foldersWithMeetings = [
      ...folders,
      { id: "f-meetings", name: "Meetings", parentId: null },
    ];
    const documents = docs(400, (i) => (i % 2 === 0 ? "f-a" : "f-meetings"));
    documents.push(
      {
        id: "doc-other-meeting",
        name: "Transcript · Board sync",
        kind: "transcript",
        folderId: null,
        meeting: { title: "Board sync", kind: "meeting" },
        contentHash: "ho",
        contentKey: "ko",
        size: 0,
      },
      {
        id: "doc-folder-meeting",
        name: "Transcript · Harbor review",
        kind: "transcript",
        folderId: "f-a",
        meeting: { title: "Harbor review", kind: "meeting" },
        contentHash: "hf",
        contentKey: "kf",
        size: 0,
      },
    );
    const splitPlan = planConversationFiles({
      folders: foldersWithMeetings,
      documents,
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });
    const sizes = new Map(splitPlan.entries.map((e) => [e.relPath, 1024]));
    const root = splitPlan.renderIndex(sizes);
    expect(root).not.toContain("Unfiled");
    expect(root).not.toContain("Not in a Folder");
    expect(root).toContain("- library/Meetings/INDEX.txt | Folder: Meetings | 200 Documents |");
    expect(root).toContain("- library/Meetings (2)/INDEX.txt | Meetings | 1 Document |");
    expect(root).toContain("- library/Interviews/INDEX.txt | Folder: Interviews | 201 Documents |");

    const meetingsSub = splitPlan.listings.find(
      (each) => each.relPath === "Meetings (2)/INDEX.txt",
    );
    expect(meetingsSub?.render(sizes)).toContain(
      "- library/Meetings (2)/Transcript · Board sync.txt | Transcript · Board sync | transcript | Meeting: Board sync | 1.0 KB",
    );
    const interviewsSub = splitPlan.listings.find(
      (each) => each.relPath === "Interviews/INDEX.txt",
    );
    expect(interviewsSub?.render(sizes)).toContain(
      "- library/Interviews/Transcript · Harbor review.txt | Transcript · Harbor review | transcript | Folder: Interviews | 1.0 KB",
    );
  });

  // protects=real SQLite rows for a meeting Transcript in a Folder and an unfiled meeting resolve through readFolderByDocument and readConversationSourceDocs so neither lands under Unfiled in a split index (#4392); fails_when=readFolderByDocument ignores documents.meeting_mind_id -> minds.folder_id or readConversationSourceDocs drops meeting metadata
  it("resolves real SQLite meeting Transcripts into their meeting Folder or Meetings in a split index", async () => {
    const dir = await createTempDataFolder();
    const db = openDatabase(join(dir, "test.db"));
    migrate(db);
    try {
      const now = "2026-12-16T10:00:00.000Z";
      db.run(
        "INSERT INTO library_groups (id, name, description, parent_id, created_at, updated_at) VALUES (?, ?, '', NULL, ?, ?)",
        ["g-harbor", "Harbor", now, now],
      );
      db.run(
        "INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, '', ?, ?, ?)",
        ["m-filed", "Dredging sync", "g-harbor", now, now],
      );
      db.run(
        "INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, '', NULL, ?, ?)",
        ["m-unfiled", "Pricing call", now, now],
      );
      db.run(
        `INSERT INTO documents (id, name, kind, content_hash, path, size, status, file_status, folder_id, meeting_mind_id, created_at, updated_at)
         VALUES (?, ?, 'transcript', 'h1', '/tmp/1.vtt', 100, 'ready', 'available', NULL, ?, ?, ?)`,
        ["d-filed-t", "Transcript · Dredging sync", "m-filed", now, now],
      );
      db.run(
        `INSERT INTO documents (id, name, kind, content_hash, path, size, status, file_status, folder_id, meeting_mind_id, created_at, updated_at)
         VALUES (?, ?, 'transcript', 'h2', '/tmp/2.vtt', 100, 'ready', 'available', NULL, ?, ?, ?)`,
        ["d-unfiled-t", "Transcript · Pricing call", "m-unfiled", now, now],
      );

      const folderMap = readFolderByDocument(db);
      expect(folderMap.get("d-filed-t")).toBe("g-harbor");
      expect(folderMap.has("d-unfiled-t")).toBe(false);

      const sourceDocs = readConversationSourceDocs(db, [
        {
          id: "d-filed-t",
          name: "Transcript · Dredging sync",
          kind: "transcript",
          contentHash: "h1",
          status: "ready",
          fileStatus: "available",
        },
        {
          id: "d-unfiled-t",
          name: "Transcript · Pricing call",
          kind: "transcript",
          contentHash: "h2",
          status: "ready",
          fileStatus: "available",
        },
      ]);
      const documents: ConversationFileDocMeta[] = [
        ...docs(400, () => "g-harbor"),
        ...sourceDocs.map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          folderId: folderMap.get(d.id) ?? d.folderId,
          ...(d.meeting && { meeting: d.meeting }),
          contentHash: d.contentHash,
          contentKey: d.contentHash,
          size: 0,
        })),
      ];
      const plan = planConversationFiles({
        folders: [{ id: "g-harbor", name: "Harbor", parentId: null }],
        documents,
        unreadyDocuments: [],
        notes: [],
        notSharedCount: 0,
        nothingShared: false,
      });
      const sizes = new Map(plan.entries.map((e) => [e.relPath, 1024]));
      const root = plan.renderIndex(sizes);
      expect(root).not.toContain("Unfiled");
      expect(root).not.toContain("Not in a Folder");
      expect(root).toContain("- library/Harbor/INDEX.txt | Folder: Harbor | 401 Documents |");
      expect(root).toContain("- library/Meetings/INDEX.txt | Meetings | 1 Document |");
      const harborList = plan.listings.find((l) => l.relPath === "Harbor/INDEX.txt");
      expect(harborList?.render(sizes)).toContain(
        "- library/Harbor/Transcript · Dredging sync.txt | Transcript · Dredging sync | transcript | Folder: Harbor | 1.0 KB",
      );
      const meetingsList = plan.listings.find((l) => l.relPath === "Meetings/INDEX.txt");
      expect(meetingsList?.render(sizes)).toContain(
        "- library/Meetings/Transcript · Pricing call.txt | Transcript · Pricing call | transcript | Meeting: Pricing call | 1.0 KB",
      );
    } finally {
      db.close();
    }
  });

  // protects=the index lists only the copies written, so a Document whose copy was withheld, as one taken away while it was read, is not named in it (#4392); fails_when=the index names a Document with no copy, as one of 0 B
  it("lists only the copies written", () => {
    for (const count of [20, 400]) {
      const plan = planConversationFiles({
        folders,
        documents: docs(count, (i) => (i % 2 === 0 ? "f-a" : "f-b")),
        unreadyDocuments: [],
        notes: [note],
        notSharedCount: 0,
        nothingShared: false,
      });
      const withheld = plan.entries.find(
        (entry) => entry.kind === "document" && entry.documentId === "doc-0",
      );
      if (!withheld) throw new Error("No copy of doc-0");
      const written = new Map(
        plan.entries
          .filter((entry) => entry !== withheld)
          .map((entry) => [entry.relPath, 1_000] as const),
      );
      const texts = [
        plan.renderIndex(written),
        ...plan.listings.map((listing) => listing.render(written)),
      ];
      expect(texts.join("\n")).not.toContain("Interview transcript 0.pdf");
      expect(texts.join("\n")).toContain("Interview transcript 2.pdf");
      expect(plan.renderIndex()).toContain(
        count === 20 ? "Interview transcript 0.pdf" : "Interviews",
      );
    }
  });

  // protects=the meeting's own Transcript whose copy was withheld, as one taken away while it was read, is not named in the index, one list or split (#4392); fails_when=the index lists the Transcript as one of 0 B
  it("does not name the meeting's own Transcript when its copy was withheld", () => {
    for (const count of [20, 400]) {
      const documents = docs(count, (i) => (i % 2 === 0 ? "f-a" : "f-b"));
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
        ownTranscriptId: "doc-own-transcript",
      });
      const written = new Map(
        plan.entries
          .filter((entry) => entry.kind !== "document" || entry.documentId !== "doc-own-transcript")
          .map((entry) => [entry.relPath, 1_000] as const),
      );
      const texts = [
        plan.renderIndex(written),
        ...plan.listings.map((listing) => listing.render(written)),
      ].join("\n");
      expect(texts).not.toContain("Harbour sync");
      expect(plan.renderIndex()).toContain("Harbour sync");
    }
  });
});
