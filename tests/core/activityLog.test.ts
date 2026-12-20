import { describe, expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { recordingLog } from "../helpers/log";

// The User's content and secrets: none of it may reach the log.
const DOCUMENT_NAME = "Merger plan for Northwind";
const DOCUMENT_TEXT = "The codeword for the merger is zanzibar-lantern.";


describe("the log the core writes", { timeout: 30_000 }, () => {
  test("follows a Document's processing status by status, and a failure by its reason", async () => {
    const { log, entries } = recordingLog();
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, { log });
    const [notes, broken] = await addAndProcess(core, [
      await writeSourceFile(sources, `${DOCUMENT_NAME}.txt`, DOCUMENT_TEXT),
      await writeSourceFile(sources, "Broken.pdf", "This isn't a PDF."),
    ]);
    if (!notes || !broken) throw new Error("Not everything was added.");
    await core.deleteDocument(notes.id);

    const about = (documentId: string) =>
      entries.filter((entry) => entry.fields?.documentId === documentId);
    const statuses = about(notes.id).map((entry) => entry.fields?.status ?? entry.event);
    expect(statuses[0]).toBe("queued");
    expect(statuses).toContain("extracting");
    expect(statuses.slice(-2)).toEqual(["ready", "document.deleted"]);
    // Each change once, however often the Document's progress was reported.
    expect(statuses.filter((status, index) => status === statuses[index - 1])).toEqual([]);
    expect(about(notes.id)[0]).toEqual({
      level: "info",
      event: "document.status",
      fields: { documentId: notes.id, kind: "text", status: "queued", bytes: notes.size },
    });

    expect(about(broken.id).at(-1)).toEqual({
      level: "warn",
      event: "document.failed",
      fields: { documentId: broken.id, kind: "pdf", reason: "unreadable" },
    });
    expect(JSON.stringify(entries)).not.toContain(DOCUMENT_NAME);
  });

});
