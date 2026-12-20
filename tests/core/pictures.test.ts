/**
 * Pictures in a Note (#1937): a Block kept in the Note's data, exported with it
 * to Word, PDF, Markdown and a shared page, read as nothing by a Question's
 * context, and sent to a model only when the User selected the picture to ask
 * about and that model reads images.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type {  CoreAdapters } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { checkWellFormed, part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

/** One pixel, as the PNG an editor keeps. */
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PIXEL_BYTES = Buffer.from(PIXEL.split(",")[1] as string, "base64");
/** A second picture of its own: a 2 × 1 PNG, so its file is a file of its own. */
const OTHER_PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC";

function picture(alt = "A chart", src = PIXEL): { type: string; attrs: Record<string, unknown> } {
  return { type: "picture", attrs: { id: randomUUID(), src, alt, width: 1, height: 1 } };
}

async function setUp(adapters: Partial<CoreAdapters> = {}) {
  const core = startCore(await createTempDataFolder(), adapters);
  const mind = await core.createMind({ title: "Tides" });
  const client = await connectToMind(core, mind.id);
  return { core, mind, client };
}

const decode = (data: Uint8Array) => new TextDecoder().decode(data);






describe("A picture's exports", () => {
  test("Word holds the picture as its own part, with the User's description", async () => {
    const { core, mind, client } = await setUp();
    writeMind(client, [note("Spring tides."), picture()]);
    await client.settled();

    const exported = await core.exportMind(mind.id, { format: "docx" });
    const files = unzip(exported.data);
    const document = part(files, "word/document.xml");
    checkWellFormed(document);
    expect(files.get("word/media/image1.png")).toEqual(PIXEL_BYTES);
    expect(document).toContain('<a:blip r:embed="rIdImage1"/>');
    expect(document).toContain('descr="A chart"');
  });

  test("PDF draws the picture where it stands, and HTML and a shared page keep it", async () => {
    const { printed, printer } = fakePrinter();
    const { core, mind, client } = await setUp({ printer });
    writeMind(client, [note("Spring tides."), picture()]);
    await client.settled();

    await core.exportMind(mind.id, { format: "pdf" });
    expect(printed[0]?.body).toContain("<img");
    expect(printed[0]?.body).toContain(PIXEL);

    const html = decode((await core.exportMind(mind.id, { format: "html" })).data);
    expect(html).toContain(PIXEL);

    const shared = decode(
      (await core.exportMind(mind.id, { format: "share-page", citationCards: true })).data,
    );
    expect(shared).toContain(PIXEL);
  });

  test("Markdown links a file written beside it, never a data URL in the text", async () => {
    const { core, mind, client } = await setUp();
    writeMind(client, [note("Spring tides."), picture()]);
    await client.settled();

    const exported = await core.exportMind(mind.id, { format: "markdown" });
    const [file] = exported.files ?? [];
    expect(file?.name).toMatch(/^picture-[0-9a-f]{12}\.png$/);
    expect(Buffer.from(file?.data ?? [])).toEqual(PIXEL_BYTES);
    const markdown = decode(exported.data);
    expect(markdown).toContain(`![A chart](${file?.name})`);
    expect(markdown).not.toContain("data:image");
  });

  test("saving the Markdown writes the picture in the same folder, and writing it again the new one", async () => {
    const { core, mind, client } = await setUp();
    writeMind(client, [note("Spring tides."), picture()]);
    await client.settled();

    const saved = await core.saveMindExport(mind.id, { format: "markdown" });
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const first = (await readdir(saved.file.folder)).sort();
    expect(first).toEqual([saved.file.name, expect.stringMatching(/^picture-[0-9a-f]{12}\.png$/)]);

    // A second picture, and the export written again into the same file: both files are beside it.
    const other = picture("A second chart", OTHER_PIXEL);
    writeMind(client, [note("Spring tides."), picture(), other]);
    await client.settled();
    await core.rewriteMindExport(mind.id, { format: "markdown" }, saved.file.path);
    const markdown = await readFile(saved.file.path, "utf8");
    const linked = [
      ...new Set(Array.from(markdown.matchAll(/picture-[0-9a-f]{12}\.png/g), (match) => match[0])),
    ];
    expect(linked).toHaveLength(2);
    const second = (await readdir(saved.file.folder)).sort();
    expect(second).toEqual([saved.file.name, ...linked].sort());

    // Written again with nothing changed: the files there hold the pictures, so none is copied again.
    await core.rewriteMindExport(mind.id, { format: "markdown" }, saved.file.path);
    expect((await readdir(saved.file.folder)).sort()).toEqual(second);
  });

  // protects=a Change saves the pictures before it writes the file, so a Markdown export whose pictures can't be saved stays as it was and never links pictures that aren't there, and the same Change writes both once they can be; fails_when=the file is written first and keeps links to pictures that were never saved; no_claim=a folder made read-only, where the file can't be written either, and what the window says of the refusal.
  test("a Markdown export whose pictures can't be saved is left as it was", async () => {
    const { core, mind, client } = await setUp();
    const linked = await createSourceFolder();
    await writeSourceFile(linked, "Lease.txt", "Rent is due monthly.");
    await linkAndProcess(core, linked);
    const [folder] = await core.listLinkedFolders();
    if (!folder) throw new Error("The folder wasn't linked.");
    const out = join(linked, "Exports");
    await mkdir(out);
    await core.setOutputLocation(out);
    await core.setLinkedFolderWriting(folder.id, true);
    writeMind(client, [note("Spring tides."), picture()]);
    await client.settled();
    const saved = await core.saveMindExport(mind.id, { format: "markdown" });
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const before = await readFile(saved.file.path, "utf8");
    const held = (await readdir(out)).sort();
    expect(held).toHaveLength(2);

    // A second picture, and new files stopped in the folder: the file can still be written, the picture can't.
    writeMind(client, [note("Spring tides."), picture(), picture("A second chart", OTHER_PIXEL)]);
    await client.settled();
    await core.setLinkedFolderWriting(folder.id, false);
    await expect(
      core.rewriteMindExport(mind.id, { format: "markdown" }, saved.file.path),
    ).rejects.toThrow("You didn’t allow new files in this Linked folder, so nothing was saved.");
    expect(await readFile(saved.file.path, "utf8")).toBe(before);
    expect((await readdir(out)).sort()).toEqual(held);

    // The same Change once the folder takes new files: it is the pictures that held it back.
    await core.setLinkedFolderWriting(folder.id, true);
    await core.rewriteMindExport(mind.id, { format: "markdown" }, saved.file.path);
    const after = await readFile(saved.file.path, "utf8");
    expect(after).toContain("![A second chart](picture-");
    const names = new Set(Array.from(after.matchAll(/picture-[0-9a-f]{12}\.png/g), (m) => m[0]));
    expect(names.size).toBe(2);
    expect((await readdir(out)).sort()).toEqual([saved.file.name, ...names].sort());
  });
});

