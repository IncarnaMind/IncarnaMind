import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core, WindowLayout } from "../../src/core";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { appendParagraph, connectToMind } from "../helpers/mindClient";

/*
 * A Note made by New note and closed with nothing put in it is discarded: listed nowhere,
 * Recently deleted included, purged at the next start; ⇧⌘T brings it back (#1337).
 */

const tabOf = (layout: WindowLayout, mindId: string) => {
  const tab = layout.groups
    .flatMap((group) => group.tabs)
    .find((each) => each.item.kind === "mind" && each.item.mindId === mindId);
  if (!tab) throw new Error("The Note has no tab.");
  return tab;
};

async function newNote(core: Core, windowId = "main") {
  const mind = await core.createMind({ headed: true, discardIfLeftEmpty: true });
  const layout = await core.changeLayout(windowId, {
    type: "open",
    item: { kind: "mind", mindId: mind.id },
    where: { in: "group" },
  });
  return { mind, tabId: tabOf(layout, mind.id).id };
}

const close = (core: Core, tabId: string, windowId = "main") =>
  core.changeLayout(windowId, { type: "close", tabId });

const listed = async (core: Core, mindId: string) => ({
  minds: (await core.listMinds()).some((mind) => mind.id === mindId),
  deleted: (await core.listDeleted()).some((item) => item.id === mindId),
});

describe("A Note New note made and left empty", () => {
  // protects=a Note made by New note and closed without anything put in it is listed nowhere and is gone after a restart (#1337); fails_when=it is left in the lists, waits in Recently deleted, or comes back at the next start; no_claim=the window's lists, which read the same calls.
  test("is discarded when its tab closes, and purged at the next start", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const { mind, tabId } = await newNote(core);
    // The editor turns its empty title line into body text, as the User's Backspace does.
    const client = await connectToMind(core, mind.id);
    client.doc.transact(() => {
      client.blocks.delete(0, client.blocks.length);
      client.blocks.push([new Y.XmlElement("paragraph")]);
    });
    await client.settled();

    await close(core, tabId);
    expect(await listed(core, mind.id)).toEqual({ minds: false, deleted: false });
    core.close();

    const again = startCore(dataDir);
    try {
      expect(await listed(again, mind.id)).toEqual({ minds: false, deleted: false });
      const [row] = queryDatabase<{ purged_at: string | null }>(
        dataDir,
        "SELECT purged_at FROM minds WHERE id = ?",
        [mind.id],
      );
      expect(row?.purged_at).not.toBeNull();
    } finally {
      again.close();
    }
  });

  // protects=⇧⌘T after the close shows the same Note, listed again while open, and closing it again empty discards it again (#1337); fails_when=the reopen skips it, opens another, or it stays unlisted; no_claim=none beyond protects.
  test("comes back with ⇧⌘T, the same Note, and goes again when closed empty", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const { mind, tabId } = await newNote(core);
      await close(core, tabId);
      const layout = await core.changeLayout("main", { type: "reopen" });
      const back = tabOf(layout, mind.id);
      expect(await listed(core, mind.id)).toEqual({ minds: true, deleted: false });

      await close(core, back.id);
      expect(await listed(core, mind.id)).toEqual({ minds: false, deleted: false });
    } finally {
      core.close();
    }
  });

  // protects=quitting and closing its window discard it as closing its tab does (#1337); fails_when=it is listed after the next start; no_claim=a crash, after which it is kept.
  test.each(["quit", "window"] as const)(
    "is discarded when the app quits or its window closes (%s)",
    async (how) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      const windowId = how === "window" ? "second" : "main";
      const { mind } = await newNote(core, windowId);
      if (how === "window") {
        core.dropLayout(windowId);
        expect(await listed(core, mind.id)).toEqual({ minds: false, deleted: false });
      }
      core.close();
      const again = startCore(dataDir);
      try {
        expect(await listed(again, mind.id)).toEqual({ minds: false, deleted: false });
      } finally {
        again.close();
      }
    },
  );

  // protects=a pinned Note is kept for good, also when the app quits or its window closes with its tab open (#1337); fails_when=it is discarded at quit or window close because its pinned tab was never closed; no_claim=none beyond protects.
  test.each(["quit", "window"] as const)(
    "is kept, pinned, when the app quits or its window closes (%s)",
    async (how) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      await newNote(core, "main");
      const windowId = how === "window" ? "second" : "main";
      const { mind, tabId } = await newNote(core, windowId);
      await core.changeLayout(windowId, { type: "pin", tabId, pinned: true });
      if (how === "window") {
        core.dropLayout(windowId);
        expect(await listed(core, mind.id)).toEqual({ minds: true, deleted: false });
      }
      core.close();
      const again = startCore(dataDir);
      try {
        expect(await listed(again, mind.id)).toEqual({ minds: true, deleted: false });
      } finally {
        again.close();
      }
    },
  );

  // protects=a keystroke that reaches the core just after its tab closed or its window went is kept, and so is its Note (#1337); fails_when=the late keystroke is refused or the Note is gone after a restart; no_claim=a keystroke the window never sent.
  test.each(["tab", "window"] as const)(
    "comes back, kept, when a keystroke reaches it after it went (%s)",
    async (how) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      const { mind, tabId } = await newNote(core);
      const client = await connectToMind(core, mind.id);
      if (how === "tab") await close(core, tabId);
      else core.dropLayout("main");
      expect(await listed(core, mind.id)).toEqual({ minds: false, deleted: false });

      appendParagraph(client, "x");
      await client.settled();
      expect(await listed(core, mind.id)).toEqual({ minds: true, deleted: false });
      core.close();

      const again = startCore(dataDir);
      try {
        const kept = (await again.listMinds()).find((each) => each.id === mind.id);
        expect(kept?.autoTitle).toBe("x");
      } finally {
        again.close();
      }
    },
  );

  // protects=a change that leaves it empty, as a closing editor may send, doesn't keep it (#1337); fails_when=it is listed again after such a change; no_claim=none beyond protects.
  test("stays discarded when a change that leaves it empty reaches it after it went", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const { mind, tabId } = await newNote(core);
      const client = await connectToMind(core, mind.id);
      await close(core, tabId);
      client.doc.transact(() => {
        client.blocks.delete(0, client.blocks.length);
        client.blocks.push([new Y.XmlElement("paragraph")]);
      });
      await client.settled();
      expect(await listed(core, mind.id)).toEqual({ minds: false, deleted: false });
    } finally {
      core.close();
    }
  });
});

describe("A Note New note made is kept when", () => {
  const keptWhen: [string, (core: Core, mindId: string) => Promise<void>][] = [
    [
      "one character is typed",
      async (core, mindId) => {
        const client = await connectToMind(core, mindId);
        appendParagraph(client, "a");
        await client.settled();
      },
    ],
    [
      "it is given a name",
      (core, mindId) => core.renameMind(mindId, "Tides").then(() => undefined),
    ],
    [
      "it is moved into a Folder",
      async (core, mindId) => {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
        await core.moveToFolder({ mindIds: [mindId], folderId: folder.id });
      },
    ],
    [
      "its History has a version",
      (core, mindId) => core.saveCheckpoint(mindId, "idle").then(() => undefined),
    ],
    [
      "something is chosen for it, kept beside its Blocks",
      async (core, mindId) => {
        const client = await connectToMind(core, mindId);
        client.doc.getMap(MIND_SETTINGS_FIELD).set("pageSize", "a5");
        await client.settled();
      },
    ],
    [
      "a footnote is written on its title",
      async (core, mindId) => {
        const client = await connectToMind(core, mindId);
        const heading = client.blocks.get(0);
        if (!(heading instanceof Y.XmlElement)) throw new Error("The Note has no heading.");
        const footnote = new Y.XmlElement("footnote");
        footnote.insert(0, [new Y.XmlText("Tide tables from the harbour office.")]);
        heading.insert(0, [footnote]);
        await client.settled();
      },
    ],
    ["its box holds words", (core, mindId) => core.setNotesInUse("main", [mindId])],
    [
      "a meeting is made in it",
      (core, mindId) => core.createMeeting({ mindId }).then(() => undefined),
    ],
    [
      "its tab was pinned",
      async (core, mindId) => {
        const tabId = tabOf(await core.getLayout("main"), mindId).id;
        await core.changeLayout("main", { type: "pin", tabId, pinned: true });
      },
    ],
    [
      "another window still shows it",
      async (core, mindId) => {
        await core.changeLayout("second", {
          type: "open",
          item: { kind: "mind", mindId },
          where: { in: "group" },
        });
      },
    ],
  ];

  // protects=each way a Note is used keeps it when its tab closes (#1337); fails_when=a Note with any of them is discarded; no_claim=the renderer's own reasons, which reach the core as `setNotesInUse`.
  test.each(keptWhen)("%s", async (_what, use) => {
    const core = startCore(await createTempDataFolder(), {
      audioCapture: createFakeCapture({ now: () => Date.now() }),
    });
    try {
      const { mind, tabId } = await newNote(core);
      await use(core, mind.id);
      await close(core, tabId);
      expect(await listed(core, mind.id)).toEqual({ minds: true, deleted: false });
    } finally {
      core.close();
    }
  });

  // protects=only New note's Notes are discarded: one made any other way, from a Document, a Meeting, a template or a program, is kept (#1337); fails_when=a Note made without the flag goes when its tab closes; no_claim=none beyond protects.
  test("it was made any other way", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ headed: true });
      const layout = await core.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: mind.id },
        where: { in: "group" },
      });
      await close(core, tabOf(layout, mind.id).id);
      expect(await listed(core, mind.id)).toEqual({ minds: true, deleted: false });
    } finally {
      core.close();
    }
  });
});
