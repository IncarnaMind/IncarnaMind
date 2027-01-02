import { truncate, writeFile } from "node:fs/promises";
import { describe, expect, test, vi } from "vitest";
import { NotFoundError } from "../../src/core";
import { ExtractionError } from "../../src/core/documents/formats/errors";
import {
  assertPreviewableFile,
  MAX_PREVIEW_FILE_BYTES,
} from "../../src/core/documents/previewFile";
import {
  documentFileUrl,
  documentPreviewUrl,
  documentRequestFromUrl,
} from "../../src/shared/documentViewer";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

describe("PDF card preview gate in the main process", { timeout: 30_000 }, () => {
  test("documentPreviewUrl marks preview requests separately from normal viewer opens", () => {
    const preview = documentRequestFromUrl(documentPreviewUrl("doc-123"));
    expect(preview).toEqual({ documentId: "doc-123", preview: true });
    expect(documentRequestFromUrl(documentFileUrl("doc-123"))).toEqual({
      documentId: "doc-123",
      preview: false,
    });
  });

  test("refuses cloud placeholders (macOS dataless and Windows placeholder) and files over 40 MB without opening them", async () => {
    const macCloud = vi.fn(async () => ({
      size: 2048,
      blocks: 0,
      isFile: () => true,
    }));
    await expect(
      assertPreviewableFile("/cloud/report.pdf", {
        detectDataless: true,
        statFile: macCloud,
      }),
    ).rejects.toThrow(NotFoundError);
    expect(macCloud).toHaveBeenCalledTimes(1);

    const winCloud = vi.fn(async () => true);
    await expect(
      assertPreviewableFile("C:\\OneDrive\\report.pdf", {
        detectDataless: false,
        isCloudPlaceholder: winCloud,
        statFile: async () => ({ size: 2048, blocks: 0, isFile: () => true }),
      }),
    ).rejects.toThrow(NotFoundError);
    expect(winCloud).toHaveBeenCalledTimes(1);

    await expect(
      assertPreviewableFile("/local/huge.pdf", {
        detectDataless: true,
        statFile: async () => ({
          size: MAX_PREVIEW_FILE_BYTES + 1,
          blocks: 81920,
          isFile: () => true,
        }),
      }),
    ).rejects.toMatchObject({ reason: "too-large" });

    await expect(
      assertPreviewableFile("/local/ok.pdf", {
        detectDataless: true,
        statFile: async () => ({
          size: MAX_PREVIEW_FILE_BYTES,
          blocks: 81920,
          isFile: () => true,
        }),
      }),
    ).resolves.toBeUndefined();
  });

  test("core.openDocumentFile refuses files over 40 MB for preview while opening by hand still works", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir);
    const pdf = buildPdf([{ lines: ["Harbour tide table", "High water at noon."] }]);
    const smallPath = await writeSourceFile(sources, "Small.pdf", pdf);
    const bigPath = await writeSourceFile(sources, "Big.pdf", pdf);
    const [smallDoc, bigDoc] = await addAndProcess(core, [smallPath, bigPath]);
    if (!smallDoc || !bigDoc) throw new Error("Documents were not added.");

    // Grow Big.pdf past 40 MB as a sparse file (only metadata changes, no 40 MB write).
    await truncate(bigPath, MAX_PREVIEW_FILE_BYTES + 1);

    // Normal local PDF opens for preview.
    const smallPreview = await core.openDocumentFile(smallDoc.id, { preview: true });
    expect(smallPreview.size).toBe(pdf.byteLength);
    await smallPreview.stream.cancel();

    // Over 40 MB: preview is refused with too-large, while opening by hand works as today.
    await expect(core.openDocumentFile(bigDoc.id, { preview: true })).rejects.toSatisfy(
      (err: unknown) => err instanceof ExtractionError && err.reason === "too-large",
    );
    const manual = await core.openDocumentFile(bigDoc.id);
    expect(manual.size).toBe(MAX_PREVIEW_FILE_BYTES + 1);
    await manual.stream.cancel();
  });

  test("core.openDocumentFile refuses online-only or missing files for preview without hydrating", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir);
    const missingPath = await writeSourceFile(sources, "Gone.pdf", buildPdf([{ lines: ["Gone"] }]));
    const [doc] = await addAndProcess(core, [missingPath]);
    if (!doc) throw new Error("Document was not added.");

    await writeFile(missingPath, "");
    const { unlink } = await import("node:fs/promises");
    await unlink(missingPath);

    await expect(core.openDocumentFile(doc.id, { preview: true })).rejects.toThrow(NotFoundError);
  });
});

describe("on-demand Note card previews keep Home's single line unchanged", {
  timeout: 30_000,
}, () => {
  test("listMindSnippets stays one line while readMindPreviews returns up to 8 lines for requested Notes", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const noteA = await core.createMind({ title: "Harbour plan" });
    const noteB = await core.createMind({ title: "Other note" });
    const clientA = await connectToMind(core, noteA.id);
    const clientB = await connectToMind(core, noteB.id);

    writeMind(clientA, [
      heading(1, "Harbour plan"),
      note("First line of the plan."),
      note("Second line with details."),
      note("Third line covering dates."),
      note("Fourth line about ships."),
      note("Fifth line on crew."),
      note("Sixth line on fuel."),
      note("Seventh line on tides."),
      note("Eighth line past the cap."),
    ]);
    await clientA.settled();
    writeMind(clientB, [heading(1, "Other note"), note("Only one body line.")]);
    await clientB.settled();

    // Home's snippet stays a single line under the Note's name (LEADING_LINES unchanged).
    const snippets = await core.listMindSnippets();
    expect(snippets).toEqual(
      expect.arrayContaining([
        { mindId: noteA.id, text: "First line of the plan." },
        { mindId: noteB.id, text: "Only one body line." },
      ]),
    );

    // Card preview reads up to 8 lines on demand, only for the requested Mind ids.
    const previews = await core.readMindPreviews([noteA.id]);
    expect(previews.map((each) => each.mindId)).toEqual([noteA.id]);
    const previewLines = (previews[0]?.text ?? "").split("\n");
    expect(previewLines).toHaveLength(7);
    expect(previewLines[0]).toBe("First line of the plan.");
    expect(previewLines[6]).toBe("Seventh line on tides.");
    expect(previews[0]?.text).not.toContain("Eighth line past the cap.");
    expect(previews[0]?.text).not.toContain("Harbour plan");

    // Empty request returns empty list without work.
    expect(await core.readMindPreviews([])).toEqual([]);
  });
});
