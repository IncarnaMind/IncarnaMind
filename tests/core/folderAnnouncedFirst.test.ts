/**
 * Every Document add path into a Folder announces the Folder assignment ("library.assignments")
 * before the Document's first status ("document.status"), so the window never shows a new Document
 * outside its Folder before moving it in (#1741, #2517).
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { writeSourceFile } from "../helpers/documents";
import { answerConsent, found, setUp, work } from "../helpers/findSourcesTesting";

const ARTICLE = readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8");

/** Records `"library.assignments"` and `"document.status"` events in the exact order emitted. */
function recordAnnouncements(core: Core) {
  const events: (
    | { kind: "folder"; documentId: string; groupId: string | null }
    | { kind: "status"; documentId: string; status: string }
  )[] = [];
  core.on("library.assignments", (list) => {
    for (const each of list) {
      events.push({ kind: "folder", documentId: each.documentId, groupId: each.groupId });
    }
  });
  core.on("document.status", (document) => {
    events.push({ kind: "status", documentId: document.id, status: document.status });
  });
  return {
    events,
    forDocument(documentId: string) {
      return events.filter((each) => each.documentId === documentId);
    },
  };
}

describe("Folder announcements precede the Document's first status (#1741)", () => {
  test("addDocuments into a Folder announces the Folder before the Document", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createTempDataFolder();
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const log = recordAnnouncements(core);

      const file = await writeSourceFile(sources, "Contract.md", "Supply contract.\n");
      const { documents } = await core.addDocuments([file], { groupId: folder.id });
      const [doc] = documents;
      if (!doc) throw new Error("Expected added Document.");

      const heard = log.forDocument(doc.id);
      expect(heard[0]).toEqual({ kind: "folder", documentId: doc.id, groupId: folder.id });
      expect(heard[1]).toEqual({ kind: "status", documentId: doc.id, status: "queued" });
    } finally {
      core.close();
    }
  });

  test("saveWebPage into a Folder announces the Folder before the Document", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const folder = await core.createLibraryGroup({ name: "Reading", description: "" });
      const log = recordAnnouncements(core);

      const saved = await core.saveWebPage({
        address: "https://example.org/tea",
        html: ARTICLE,
        folderId: folder.id,
      });
      if (saved.outcome !== "saved") throw new Error("Expected saved web page.");

      const heard = log.forDocument(saved.document.id);
      expect(heard[0]).toEqual({
        kind: "folder",
        documentId: saved.document.id,
        groupId: folder.id,
      });
      expect(heard[1]).toEqual({
        kind: "status",
        documentId: saved.document.id,
        status: "queued",
      });

      // Contrast: a web page saved outside any Folder announces status directly with no Folder event.
      const loose = await core.saveWebPage({
        address: "https://example.org/tea-loose",
        html: ARTICLE,
      });
      if (loose.outcome !== "saved") throw new Error("Expected loose saved web page.");
      const looseHeard = log.forDocument(loose.document.id);
      expect(looseHeard[0]).toEqual({
        kind: "status",
        documentId: loose.document.id,
        status: "queued",
      });
      expect(looseHeard.some((each) => each.kind === "folder")).toBe(false);
    } finally {
      core.close();
    }
  });

  test("saveTextAsDocument inside a walled Folder announces the Folder before the Document", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const folder = await core.createLibraryGroup({
        name: "Matter A",
        description: "",
        keepInside: true,
      });
      const mind = await core.createMind({ title: "Brief", folderId: folder.id });
      const log = recordAnnouncements(core);

      const saved = await core.saveTextAsDocument({
        mindId: mind.id,
        conversationId: null,
        name: "Pasted memo",
        text: "Key terms of the agreement.\n",
      });

      const heard = log.forDocument(saved.id);
      expect(heard[0]).toEqual({
        kind: "folder",
        documentId: saved.id,
        groupId: folder.id,
      });
      expect(heard[1]).toEqual({
        kind: "status",
        documentId: saved.id,
        status: "queued",
      });

      // Contrast: pasted text outside any walled Folder announces status with no Folder event.
      const loose = await core.saveTextAsDocument({
        mindId: null,
        conversationId: null,
        name: "Loose memo",
        text: "Unwalled note.\n",
      });
      const looseHeard = log.forDocument(loose.id);
      expect(looseHeard[0]).toEqual({
        kind: "status",
        documentId: loose.id,
        status: "queued",
      });
      expect(looseHeard.some((each) => each.kind === "folder")).toBe(false);
    } finally {
      core.close();
    }
  });

  test("addFoundSource into a Folder announces the Folder before the Document for both PDF and web-page copies", async () => {
    const { core } = await setUp();
    answerConsent(core);
    const folder = await core.createLibraryGroup({ name: "Thesis", description: "" });
    const search = found(await core.findSources({ query: "CRISPR off-target detection" }));

    // 1. Open-access PDF copy (documents.add path).
    const pdfWork = work(search.works, /^Improving the sensitivity of in vivo CRISPR/);
    const log = recordAnnouncements(core);
    const pdfAdded = await core.addFoundSource({ key: pdfWork.key, folderId: folder.id });
    if (pdfAdded.outcome !== "document") throw new Error("Expected PDF Document.");
    const pdfHeard = log.forDocument(pdfAdded.document.id);
    expect(pdfHeard[0]).toEqual({
      kind: "folder",
      documentId: pdfAdded.document.id,
      groupId: folder.id,
    });
    expect(pdfHeard[1]).toEqual({
      kind: "status",
      documentId: pdfAdded.document.id,
      status: "queued",
    });

    // 2. Open-access web-page copy (webPages.save path).
    const pageWork = work(search.works, /^CHOPOFF/);
    const pageAdded = await core.addFoundSource({ key: pageWork.key, folderId: folder.id });
    if (pageAdded.outcome !== "document") throw new Error("Expected web-page Document.");
    const pageHeard = log.forDocument(pageAdded.document.id);
    expect(pageHeard[0]).toEqual({
      kind: "folder",
      documentId: pageAdded.document.id,
      groupId: folder.id,
    });
    expect(pageHeard[1]).toEqual({
      kind: "status",
      documentId: pageAdded.document.id,
      status: "queued",
    });
  });
});
