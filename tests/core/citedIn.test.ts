/**
 * Which Notes cite a Document (#345), as Get info and the delete line read it: kept current as
 * Citations are written, taken out, put back and pasted elsewhere, through a Note's deletion and
 * restore, a Document's new version and move, and a restart.
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type { Core, CoreEvents, NoteCitations } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";

const SOON = { timeout: 10_000, interval: 50 };

const cite = (documentId: string): JSONContent => ({
  type: "citation",
  attrs: { documentId, documentName: "Lease.md", passageId: randomUUID(), contentHash: "h" },
});

const citing = (text: string, ...documentIds: string[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text }, ...documentIds.map(cite)],
});

async function mindWith(core: Core, blocks: JSONContent[]): Promise<[string, MindClient]> {
  const { id } = await core.createMind();
  const client = await connectToMind(core, id);
  writeMind(client, blocks);
  await client.settled();
  return [id, client];
}

/** Each Note citing the Document, with the Block of its first Citation of it. */
async function notesCiting(core: Core, documentId: string) {
  const notes = await core.listCitedIn();
  return notes.flatMap(({ mindId, cited }) => {
    const place = cited.find((each) => each.documentId === documentId);
    return place ? [{ mindId, blockId: place.blockId }] : [];
  });
}

const blockIdOf = (block: JSONContent) => block.attrs?.id as string;

describe("which Notes cite a Document", () => {
  test("a Note lists the Documents it cites, each at its first Citation, charts and all", async () => {
    const core = startCore(await createTempDataFolder());
    const told: NoteCitations[] = [];
    core.on("citations.changed", ({ notes }: CoreEvents["citations.changed"]) =>
      told.push(...notes),
    );
    const first = citing("The rent is £1,200.", "lease");
    const second = citing("Both agree.", "lease", "deposit");
    const [id] = await mindWith(core, [note("Flat"), first, second]);
    await mindWith(core, [note("Nothing cited here.")]);

    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual([{ mindId: id, blockId: blockIdOf(first) }]);
    }, SOON);
    expect(await notesCiting(core, "deposit")).toEqual([
      { mindId: id, blockId: blockIdOf(second) },
    ]);
    expect(told.map((each) => each.mindId)).toContain(id);
    expect(await core.listCitedIn()).toHaveLength(1);
  });

  test("a Citation taken out, put back, and pasted into a second Note", async () => {
    const core = startCore(await createTempDataFolder());
    const cited = citing("The rent is £1,200.", "lease");
    const [id, client] = await mindWith(core, [cited]);
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toHaveLength(1), SOON);

    editMind(client, () => [note("The rent is £1,200.")]);
    await client.settled();
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toEqual([]), SOON);

    editMind(client, () => [cited]);
    await client.settled();
    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual([{ mindId: id, blockId: blockIdOf(cited) }]);
    }, SOON);

    const pasted = citing("Rent, from the flat note.", "lease");
    const [other] = await mindWith(core, [note("Budget"), pasted]);
    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual(
        expect.arrayContaining([
          { mindId: id, blockId: blockIdOf(cited) },
          { mindId: other, blockId: blockIdOf(pasted) },
        ]),
      );
    }, SOON);
  });

  test("a Note deleted keeps its Citations for when it is restored, and is read again after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [id] = await mindWith(core, [citing("The rent is £1,200.", "lease")]);
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toHaveLength(1), SOON);

    await core.deleteMind(id);
    expect((await core.listMinds()).map((mind) => mind.id)).not.toContain(id);
    expect(await notesCiting(core, "lease")).toHaveLength(1);
    await core.restore([{ kind: "mind", id }]);
    expect((await core.listMinds()).map((mind) => mind.id)).toContain(id);
    expect(await notesCiting(core, "lease")).toHaveLength(1);
    core.close();

    const later = startCore(dataDir);
    await vi.waitFor(async () => {
      expect((await notesCiting(later, "lease")).map((each) => each.mindId)).toEqual([id]);
    }, SOON);
  });

  test("a Document's new version, its move to a Folder and the same file added again keep the Notes citing it", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "Lease.md", "# Lease\n\nThe rent is £1,200.\n");
    const [document] = await addAndProcess(core, [path]);
    const documentId = document?.id ?? "";
    const [id] = await mindWith(core, [citing("The rent is £1,200.", documentId)]);
    await vi.waitFor(async () => expect(await notesCiting(core, documentId)).toHaveLength(1), SOON);

    await writeFile(path, "# Lease\n\nThe rent is £1,300.\n");
    await core.reconcileDocuments();
    await waitForProcessing(core, [documentId]);
    const folder = await core.createLibraryGroup({ name: "Flat", description: "" });
    await core.moveToFolder({ documentIds: [documentId], folderId: folder.id });
    const { documents } = await core.addDocuments([path]);

    expect(documents.map((each) => each.id)).toEqual([documentId]);
    expect((await notesCiting(core, documentId)).map((each) => each.mindId)).toEqual([id]);
  });
});
