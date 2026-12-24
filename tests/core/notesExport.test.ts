/**
 * Exporting several Notes at once (#5078): one file for each in a new folder, their Folders as
 * folders in it.
 */
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { type Core, NotFoundError } from "../../src/core";
import { MIND_COMMENTS_FIELD, type NotesExportRequest } from "../../src/core/api";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

async function setUp(shell?: NonNullable<Parameters<typeof startCore>[1]>["shell"]) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { now: manualClock().now, ...(shell && { shell }) });
  const folder = (name: string, parentId: string | null = null) =>
    core.createLibraryGroup({ name, description: "", parentId }).then((made) => made.id);
  const mind = async (title: string, folderId: string | null = null, text = `About ${title}.`) => {
    const { id } = await core.createMind({ title });
    writeMind(await connectToMind(core, id), [note(text)]);
    if (folderId) await core.moveToFolder({ mindIds: [id], documentIds: [], folderId });
    return id;
  };
  return { core, folder, mind };
}

const exportNotes = async (core: Core, request: Partial<NotesExportRequest>) => {
  const result = await core.exportNotes({
    exportId: "one",
    mindIds: [],
    format: "markdown",
    folderId: null,
    ...request,
  });
  if (result.status !== "saved") throw new Error(`Not saved: ${result.status}`);
  return result;
};

/** Every file and folder in `folder`, folders ending in "/", sorted. */
async function listed(folder: string): Promise<string[]> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  return found
    .map(
      (each) =>
        relative(folder, join(each.parentPath, each.name)).split(sep).join("/") +
        (each.isDirectory() ? "/" : ""),
    )
    .sort();
}

describe("exporting several Notes", () => {
  // protects=each Note is a file of its own where it is filed, and two of one name are both kept (#5078); fails_when=a Note is missing from the folder, or one took another's place.
  it("writes each in its Folder, with two Notes of one name and two Folders that read the same", async () => {
    const { core, folder, mind } = await setUp();
    const reports = await folder("Reports");
    const quarter = await folder("Q3", reports);
    const [slash, colon] = [await folder("Rent/2026"), await folder("Rent:2026")];
    const ids = [
      await mind("Loose"),
      await mind("Summary", reports, "The first summary."),
      await mind("Summary", reports, "The second summary."),
      await mind("Leases", quarter),
      await mind("Harbour", slash),
      await mind("Station", colon),
    ];
    expect(await core.notesExportFolderName(null)).toBe("Notes 2026-10-06");

    const result = await exportNotes(core, { mindIds: ids });
    expect(result).toMatchObject({ written: 6, failures: [], stopped: false });
    expect(result.file.name).toBe("Notes 2026-10-06");
    expect(await listed(result.file.path)).toEqual([
      "Loose.md",
      "Rent 2026 2/",
      "Rent 2026 2/Station.md",
      "Rent 2026/",
      "Rent 2026/Harbour.md",
      "Reports/",
      "Reports/Q3/",
      "Reports/Q3/Leases.md",
      "Reports/Summary 2.md",
      "Reports/Summary.md",
    ]);
    const both = await Promise.all(
      ["Summary.md", "Summary 2.md"].map((name) =>
        readFile(join(result.file.path, "Reports", name), "utf8"),
      ),
    );
    expect(both[0]).toContain("The first summary.");
    expect(both[1]).toContain("The second summary.");
    core.close();
  });

  // protects=a second export is never mixed into the first, and the window names the folder it will make (#5078); fails_when=files are added to a folder that was there.
  it("makes a new folder each time, named after the Folder exported", async () => {
    const { core, folder, mind } = await setUp();
    const reports = await folder("Reports v1.2");
    const inside = await folder("Drafts", reports);
    const mindIds = [await mind("Summary", reports), await mind("First", inside)];
    const first = await exportNotes(core, { mindIds, folderId: reports });
    expect(first.file.name).toBe("Reports v1.2");
    expect(await listed(first.file.path)).toEqual(["Drafts/", "Drafts/First.md", "Summary.md"]);

    expect(await core.notesExportFolderName(reports)).toBe("Reports v1.2 2");
    const second = await exportNotes(core, { mindIds, folderId: reports });
    expect(second.file.name).toBe("Reports v1.2 2");
    expect(await listed(first.file.path)).toHaveLength(3);
    core.close();
  });

  // protects=a Note that fails is named and the others are written (#5078); fails_when=one failure ends the export, or goes unsaid.
  it("names a Note that fails and writes the others, and leaves no empty folder", async () => {
    const { core, mind } = await setUp();
    const mindIds = [await mind("Before"), "no-such-note", await mind("After")];
    const result = await exportNotes(core, { mindIds });
    expect(result.written).toBe(2);
    expect(result.failures.map((each) => each.mindId)).toEqual(["no-such-note"]);
    expect(await listed(result.file.path)).toEqual(["After.md", "Before.md"]);

    const none = await exportNotes(core, { mindIds: ["no-such-note"] });
    expect(none.written).toBe(0);
    expect(await readdir(none.file.folder)).not.toContain(none.file.name);
    core.close();
  });

  // protects=Stop ends the export after the Note being written, and what is written stays (#5078); fails_when=the rest is written anyway, or the files are taken back.
  it("stops when asked, and keeps what is written", async () => {
    const { core, mind } = await setUp();
    const mindIds = [await mind("One"), await mind("Two"), await mind("Three")];
    const seen: number[] = [];
    core.on("notesExport.progress", ({ exportId, done, total }) => {
      expect(total).toBe(3);
      seen.push(done);
      if (done === 1) void core.stopNotesExport(exportId);
    });
    const result = await exportNotes(core, { mindIds });
    expect(seen).toEqual([1]);
    expect(result).toMatchObject({ written: 1, failures: [], stopped: true });
    expect(await listed(result.file.path)).toEqual(["One.md"]);
    core.close();
  });

  // protects=the User's own comments stay out of the Word files, as in the export of one Note (#328, #5078); fails_when=a comment is in the file though never asked for.
  it("leaves the User's comments out of the Word files", async () => {
    const { core, mind } = await setUp();
    const id = await mind("Commented");
    const client = await connectToMind(core, id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Rent.", marks: [{ type: "comment", attrs: { id: "mine" } }] },
        ],
      },
    ]);
    client.doc.getMap(MIND_COMMENTS_FIELD).set("mine", {
      id: "mine",
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "Not for them.",
      resolvedAt: null,
      replies: [],
    });
    await client.settled();
    expect((await core.exportMind(id, { format: "docx" })).myComments).toBe(1);

    const result = await exportNotes(core, { mindIds: [id], format: "docx" });
    const parts = unzip(await readFile(join(result.file.path, "Commented.docx")));
    expect([...parts.values()].join("\n")).toContain("Rent.");
    expect([...parts.values()].join("\n")).not.toContain("Not for them.");
    core.close();
  });

  // protects=nothing is written into a Linked folder that takes no new files (ADR-0010, #5078); fails_when=the export makes its folder there.
  it("writes nothing where the Output location is in a Linked folder that takes no files", async () => {
    const { core, mind } = await setUp();
    const linked = await createTempDataFolder();
    const out = join(linked, "Out");
    await mkdir(out);
    const { id } = await core.addLinkedFolder(linked);
    await core.setLinkedFolderWriting(id, false);
    await core.setOutputLocation(out);
    const mindIds = [await mind("Summary")];
    expect(
      await core.exportNotes({ exportId: "one", mindIds, format: "docx", folderId: null }),
    ).toMatchObject({ status: "not-allowed", linkedFolderId: id });
    expect(await readdir(out)).toEqual([]);
    core.close();
  });

  // protects=after exporting several Notes, their new folder is shown in the file manager, and said to be gone once it is (#5078); fails_when=the button says the export was moved or deleted while it is there.
  it("shows the new folder", async () => {
    const shown: string[] = [];
    const { core, mind } = await setUp({
      openPath: async () => undefined,
      showItemInFolder: (path) => {
        shown.push(path);
      },
    });
    const { file } = await exportNotes(core, { mindIds: [await mind("Summary")] });
    await core.showSavedFile(file.path);
    expect(shown).toEqual([file.path]);
    await rm(file.path, { recursive: true });
    await expect(core.showSavedFile(file.path)).rejects.toThrow(NotFoundError);
    core.close();
  });
});
