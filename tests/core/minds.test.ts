import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { InvalidInputError, MIND_SETTINGS_FIELD, type Mind, NotFoundError } from "../../src/core";
import { EDIT_TOUCH_INTERVAL_MS } from "../../src/core/minds";
import {
  createTempDataFolder,
  manualClock,
  queryDatabase,
  startCore,
  tickingClock,
} from "../helpers/core";
import { appendParagraph, connectToMind } from "../helpers/mindClient";
import { heading, readMind, writeMind } from "../helpers/minds";

const titles = (minds: Mind[]) => minds.map((mind) => mind.title);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("Minds", () => {
  test("a new data folder has no Minds", async () => {
    const core = startCore(await createTempDataFolder());

    expect(await core.listMinds()).toEqual([]);
  });

  test("creating a Mind returns it with a random UUID and timestamps", async () => {
    const core = startCore(await createTempDataFolder(), {
      now: () => new Date("2026-10-06T12:00:00Z"),
    });

    const mind = await core.createMind({ title: "  Reading list  " });

    expect(mind).toEqual({
      id: expect.stringMatching(UUID_V4),
      title: "Reading list",
      autoTitle: "",
      kind: "mind",
      createdAt: "2026-10-06T12:00:00.000Z",
      updatedAt: "2026-10-06T12:00:00.000Z",
      // Not in a Folder.
      folderId: null,
    });
    expect(await core.listMinds()).toEqual([mind]);
  });

  test("a Mind created without a title has an empty title", async () => {
    const core = startCore(await createTempDataFolder());

    const mind = await core.createMind();

    expect(mind.title).toBe("");
    expect(await core.listMinds()).toEqual([mind]);
  });

  test("a Mind made with its name, headed, starts with it as a Heading 1 and an empty line under it (#908)", async () => {
    const core = startCore(await createTempDataFolder());

    const mind = await core.createMind({ title: "Fieldwork plan", headed: true });
    const plain = await core.createMind({ title: "Plain" });

    const headed = await connectToMind(core, mind.id);
    expect(readMind(headed).toJSON().content).toEqual([
      expect.objectContaining({
        type: "heading",
        attrs: expect.objectContaining({ level: 1 }),
        content: [{ type: "text", text: "Fieldwork plan" }],
      }),
      expect.objectContaining({ type: "paragraph" }),
    ]);
    expect(readMind(await connectToMind(core, plain.id)).textContent).toBe("");
  });

  test("a new Mind to write in, headed with no name, starts with an empty Heading 1, its title to be typed, and is named Untitled (#1088)", async () => {
    const core = startCore(await createTempDataFolder());

    const mind = await core.createMind({ headed: true });

    expect(readMind(await connectToMind(core, mind.id)).toJSON().content).toEqual([
      expect.objectContaining({ type: "heading", attrs: expect.objectContaining({ level: 1 }) }),
    ]);
    expect(mind.title).toBe("");
  });

  test("every Mind gets its own id", async () => {
    const core = startCore(await createTempDataFolder());

    const minds = await Promise.all([core.createMind(), core.createMind(), core.createMind()]);

    expect(new Set(minds.map((mind) => mind.id)).size).toBe(3);
  });

  test("Minds are listed most recently updated first", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });

    const first = await core.createMind({ title: "First" });
    const second = await core.createMind({ title: "Second" });
    const third = await core.createMind({ title: "Third" });

    expect(await core.listMinds()).toEqual([third, second, first]);
  });

  test("Minds created before a restart are still there after it", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir, { now: tickingClock() });
    const papers = await before.createMind({ title: "Papers" });
    const contracts = await before.createMind({ title: "Contracts" });
    before.close();

    const after = startCore(dataDir);

    expect(await after.listMinds()).toEqual([contracts, papers]);
  });

  test("the data folder is created if it doesn't exist yet", async () => {
    const dataDir = join(await createTempDataFolder(), "nested", "IncarnaMind");
    const core = startCore(dataDir);

    const mind = await core.createMind({ title: "Fresh start" });

    expect(await core.listMinds()).toEqual([mind]);
  });

  test("a title that isn't text is rejected", async () => {
    const core = startCore(await createTempDataFolder());

    await expect(core.createMind({ title: 42 } as never)).rejects.toThrow(InvalidInputError);
    expect(await core.listMinds()).toEqual([]);
  });
});

describe("Duplicating Minds", () => {
  const citation = {
    type: "citation",
    attrs: {
      passageId: "passage-1",
      documentId: "document-1",
      documentName: "Tides",
      contentHash: "hash",
      pageFrom: 1,
      pageTo: 1,
      quote: "Spring tides happen at new moon.",
      check: "found",
    },
  };
  const sample = () => [
    heading(1, "Spring tides"),
    {
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: [
        { type: "text", text: "At new moon " },
        citation,
        { type: "text", text: " the range is widest." },
      ],
    },
  ];

  test("a copy is named “{name} (copy)”, in the same Folder, with its Blocks, Citations and checks", async () => {
    const core = startCore(await createTempDataFolder());
    const folder = await core.createLibraryGroup({ name: "Tides", description: "" });
    const mind = await core.createMind({ title: "Tides", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, sample());
    await client.settled();

    const copy = await core.duplicateMind(mind.id);

    expect(copy.id).not.toBe(mind.id);
    expect(copy.title).toBe("Tides (copy)");
    expect(copy.folderId).toBe(folder.id);
    const source = readMind(client).toJSON().content;
    const copyClient = await connectToMind(core, copy.id);
    const duplicated = readMind(copyClient).toJSON().content;
    expect(duplicated).toEqual(source);
    expect(duplicated?.[1]?.content?.[1]?.attrs).toMatchObject({
      check: "found",
      quote: "Spring tides happen at new moon.",
    });

    // The copy is the User's own to change: editing it leaves the Mind it came from as it was.
    appendParagraph(copyClient, "Only in the copy.");
    await copyClient.settled();
    expect(readMind(client).textContent).not.toContain("Only in the copy");
    expect(readMind(copyClient).textContent).toContain("Only in the copy");
  });

  test("the copy's name follows the interface language", async () => {
    const core = startCore(await createTempDataFolder());
    await core.updateSettings({ user: { language: "zh-CN" } });
    const mind = await core.createMind({ title: "潮汐" });

    expect((await core.duplicateMind(mind.id)).title).toBe("潮汐（副本）");
  });

  test("an untitled Mind's copy is untitled too", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind();

    expect((await core.duplicateMind(mind.id)).title).toBe("Untitled (copy)");
  });

  test("duplicating a Mind does not copy its persisted applied-change marker", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Tides" });
    const client = await connectToMind(core, mind.id);
    client.doc.transact(() => {
      client.doc.getMap(MIND_SETTINGS_FIELD).set("appliedChange", {
        id: "rec-1",
        agent: "Claude Code",
        appliedAt: "2026-12-06T10:00:00.000Z",
        blockIds: ["blk-1"],
        changed: 1,
        added: 0,
        tables: 0,
        checkpointId: null,
      });
    });
    await client.settled();

    const copy = await core.duplicateMind(mind.id);
    const copyClient = await connectToMind(core, copy.id);
    expect(copyClient.doc.getMap(MIND_SETTINGS_FIELD).get("appliedChange")).toBeUndefined();
  });
});

describe("Renaming Minds", () => {
  test("renaming a Mind changes its title, trimmed, and moves it to the top", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const first = await core.createMind({ title: "First" });
    const second = await core.createMind({ title: "Second" });

    const renamed = await core.renameMind(first.id, "  Literature review  ");

    expect(renamed).toEqual({ ...first, title: "Literature review", updatedAt: renamed.updatedAt });
    expect(renamed.updatedAt > second.updatedAt).toBe(true);
    expect(await core.listMinds()).toEqual([renamed, second]);
  });

  test("an empty title leaves the Mind untitled", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Draft" });

    expect((await core.renameMind(mind.id, "   ")).title).toBe("");
  });

  test("a new title survives a restart", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    const renamed = await before.renameMind((await before.createMind()).id, "Contracts");
    before.close();

    expect(await startCore(dataDir).listMinds()).toEqual([renamed]);
  });

  test("a title that isn't text, or a Mind that doesn't exist, is rejected", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Kept" });

    await expect(core.renameMind(mind.id, 42 as never)).rejects.toThrow(InvalidInputError);
    await expect(core.renameMind(randomUUID(), "Lost")).rejects.toThrow(NotFoundError);
    expect(await core.listMinds()).toEqual([mind]);
  });
});

describe("Deleting Minds", () => {
  test("a deleted Mind leaves the list but stays stored, marked deleted with its content", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: tickingClock() });
    const kept = await core.createMind({ title: "Kept" });
    const deleted = await core.createMind({ title: "Deleted" });
    const writer = await connectToMind(core, deleted.id);
    appendParagraph(writer, "Soon gone from the list");
    await writer.settled();

    await core.deleteMind(deleted.id);

    expect(await core.listMinds()).toEqual([kept]);
    const [row] = queryDatabase<{ title: string; deleted_at: string | null }>(
      dataDir,
      "SELECT title, deleted_at FROM minds WHERE id = ?",
      [deleted.id],
    );
    expect(row).toEqual({ title: "Deleted", deleted_at: expect.any(String) });
    const content = queryDatabase<{ deleted_at: string | null }>(
      dataDir,
      "SELECT deleted_at FROM mind_updates WHERE mind_id = ?",
      [deleted.id],
    );
    expect(content).not.toHaveLength(0);
    expect(content).toEqual(content.map(() => ({ deleted_at: row?.deleted_at })));
  });

  test("a deleted Mind can't be opened, edited, renamed or deleted again", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind();
    await core.deleteMind(mind.id);

    await expect(core.openMind(mind.id)).rejects.toThrow(NotFoundError);
    await expect(core.applyMindUpdate(mind.id, new Uint8Array([0, 0]))).rejects.toThrow(
      NotFoundError,
    );
    await expect(core.renameMind(mind.id, "Back")).rejects.toThrow(NotFoundError);
    await expect(core.deleteMind(mind.id)).rejects.toThrow(NotFoundError);
  });

  test("a deleted Mind stays out of the list after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir, { now: tickingClock() });
    const kept = await before.createMind({ title: "Kept" });
    await before.deleteMind((await before.createMind({ title: "Deleted" })).id);
    before.close();

    expect(await startCore(dataDir).listMinds()).toEqual([kept]);
  });
});

describe("Ordering Minds by last edited", () => {
  test("editing a Mind's content moves it to the top, also after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const minds: Record<string, Mind> = {};
    for (const title of ["Oldest", "Middle", "Newest"]) {
      minds[title] = await core.createMind({ title });
      clock.advance(1000);
    }
    const edit = async (title: string, text: string) => {
      const client = await connectToMind(core, `${minds[title]?.id}`);
      appendParagraph(client, text);
      await client.settled();
      clock.advance(1000);
    };

    await edit("Oldest", "Back to the oldest");
    expect(titles(await core.listMinds())).toEqual(["Oldest", "Newest", "Middle"]);

    await edit("Middle", "Now the middle one");
    expect(titles(await core.listMinds())).toEqual(["Middle", "Oldest", "Newest"]);

    core.close();
    expect(titles(await startCore(dataDir).listMinds())).toEqual(["Middle", "Oldest", "Newest"]);
  });

  // protects=tidying up never changes the date a Note goes by, so what was written last stays on top (#5078); fails_when=filing, deleting, restoring or deleting its Folder makes it "just now".
  test("filing a Mind, deleting and restoring it, or its Folder, leave its date; renaming moves it", async () => {
    const clock = manualClock();
    const core = startCore(await createTempDataFolder(), { now: clock.now });
    const old = await core.createMind({ title: "Old" });
    clock.advance(60_000);
    const recent = await core.createMind({ title: "Recent" });
    const order = async () => (await core.listMinds()).map((each) => [each.id, each.updatedAt]);
    const before = await order();
    expect(before.map(([id]) => id)).toEqual([recent.id, old.id]);
    clock.advance(60_000);
    const folder = await core.createLibraryGroup({ name: "Finance", description: "" });
    await core.moveToFolder({ mindIds: [old.id], folderId: folder.id });
    expect(await order()).toEqual(before);
    await core.deleteLibraryGroup(folder.id);
    expect(await order()).toEqual(before);
    await core.restore([{ kind: "folder", id: folder.id }]);
    await core.deleteMind(old.id);
    await core.restore([{ kind: "mind", id: old.id }]);
    expect(await order()).toEqual(before);
    await core.renameMind(old.id, "Old, renamed");
    expect((await order())[0]).toEqual([old.id, clock.now().toISOString()]);
  });

  test("typing moves a Mind's updatedAt at most once per interval, unless another Mind was edited in between", async () => {
    const clock = manualClock("2026-10-06T09:00:00.000Z");
    const core = startCore(await createTempDataFolder(), { now: clock.now });
    const notes = await core.createMind({ title: "Notes" });
    const other = await core.createMind({ title: "Other" });
    const writer = await connectToMind(core, notes.id);
    const otherWriter = await connectToMind(core, other.id);
    const typeAt = async (ms: number) => {
      clock.advance(ms);
      appendParagraph(writer, "typing");
      await writer.settled();
      return (await core.listMinds()).find((mind) => mind.id === notes.id)?.updatedAt;
    };

    expect(await typeAt(1000)).toBe("2026-10-06T09:00:01.000Z");
    expect(await typeAt(1000)).toBe("2026-10-06T09:00:01.000Z");
    expect(await typeAt(EDIT_TOUCH_INTERVAL_MS - 1000)).toBe("2026-10-06T09:00:11.000Z");

    appendParagraph(otherWriter, "an edit elsewhere");
    await otherWriter.settled();
    expect(await typeAt(1000)).toBe("2026-10-06T09:00:12.000Z");
  });

  test("the core pushes the list of Minds whenever it changes", async () => {
    const clock = manualClock();
    const core = startCore(await createTempDataFolder(), { now: clock.now });
    const listener = vi.fn();
    core.on("minds.changed", listener);

    const mind = await core.createMind({ title: "Pushed" });
    expect(listener).toHaveBeenLastCalledWith([mind]);

    const renamed = await core.renameMind(mind.id, "Renamed");
    expect(listener).toHaveBeenLastCalledWith([renamed]);

    clock.advance(EDIT_TOUCH_INTERVAL_MS);
    const writer = await connectToMind(core, mind.id);
    appendParagraph(writer, "An edit");
    await writer.settled();
    expect(listener).toHaveBeenLastCalledWith(await core.listMinds());
    expect(listener.mock.lastCall?.[0][0].updatedAt).toBe(clock.now().toISOString());

    await core.deleteMind(mind.id);
    expect(listener).toHaveBeenLastCalledWith([]);
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
