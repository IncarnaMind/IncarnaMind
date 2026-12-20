/**
 * The first hand edit of a User's own deck keeps the deck as it was in a folder the write makes.
 * Node on Windows names a folder it made as `\\?\C:\…` while the path written to reads `C:\…`;
 * the edit still saves, as it does when both read alike.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import { openPackage } from "../../src/core/documents/formats/zip";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { pptxOf, sp, xfrm } from "../helpers/pptx";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    mkdir: async (folder: string, options?: { recursive?: boolean }) => {
      const made = await real.mkdir(folder, options);
      return typeof made === "string" ? `\\\\?\\${made}` : made;
    },
  };
});

const ROOT_RELS = {
  name: "_rels/.rels",
  data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
};

let core: Core | null = null;
afterEach(() => {
  core?.close();
  core = null;
});

describe("a deck's first hand edit when the system names a made folder another way", () => {
  it("saves the edit into the User's file", async () => {
    const files = await createSourceFolder();
    const path = join(files, "Plan.pptx");
    await writeFile(
      path,
      pptxOf({
        slides: [
          { shapes: sp({ id: 4, name: "Box", spPr: xfrm(914400, 914400, 1828800, 914400) }) },
        ],
        parts: [ROOT_RELS],
      }),
    );
    core = startCore(await createTempDataFolder());
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Document was not added.");

    const edit = await core.editDeck({
      documentId: document.id,
      sittingId: null,
      shown: document.contentHash,
      edits: [{ kind: "box", slide: 1, shape: "4", box: { x: 200, y: 96, w: 192, h: 96 } }],
    });

    expect(edit.kind).toBe("saved");
    const slide = await openPackage(new Uint8Array(await readFile(path))).readText(
      "ppt/slides/slide1.xml",
    );
    expect(slide).toContain(`<a:off x="${200 * 9525}" y="${96 * 9525}"/>`);
  });
});
