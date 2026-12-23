/**
 * A file the User's own AI made, read again where the AI keeps it (#5002): saved in PowerPoint or
 * written once more, it is the item's next version, which nobody handed over; it opens where it is,
 * and any version is saved as a copy.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import type { CanvasFiles, OwnAiRunner } from "../../src/core/adapters";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { hashBytes } from "../../src/core/documents/files";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkReply, type Plan } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { checkFile, connectToFileCheck } from "../helpers/fileChecks";
import {
  DECK,
  gate,
  type Handed,
  handOver,
  NEVER_CLOSES,
  NORTH,
  OFFICE,
  PLANS,
  SOUTH,
  started,
  structured,
} from "../helpers/handedFiles";
import type { ModelCall } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";

const NEW_LINE = "The north quay holds 42 boats in winter.";
/** The deck with its second line written anew, as PowerPoint saves it. */
const CHANGED = plainDeck([
  { title: "Harbour review" },
  { lines: [NORTH, NEW_LINE] },
  { lines: [OFFICE, NEVER_CLOSES] },
]);
const DECK_AGAIN = plainDeck([{ title: "Harbour review" }, { lines: [NORTH, OFFICE] }]);
const PLANS_NOW: Record<string, Plan> = {
  ...PLANS,
  [NEW_LINE]: { ...PLANS[NORTH] },
};
const GONE = translate("en", "error.handedFile.notThere");

const PDF = (line: string) => Buffer.from(buildPdf([{ lines: [line] }]));

/** A deck Claude Code handed over, from `path` or the agent's own folder. */
async function handed(
  options: Parameters<typeof started>[1] & {
    name?: string;
    bytes?: Uint8Array;
    folder?: string;
  } = {},
) {
  const { name = "Review.pptx", bytes = DECK, folder, ...rest } = options;
  const calls: ModelCall[] = [];
  const shown: string[] = [];
  const all = await started(calls, {
    asItLands: false,
    plans: PLANS_NOW,
    ...rest,
    adapters: {
      shell: {
        openPath: async (path) => void shown.push(path),
        showItemInFolder: (path) => void shown.push(path),
      },
      ...rest.adapters,
    },
  });
  const { core } = all;
  const agent = await connectLegacyAgent(all.writer.launch);
  const path = join(folder ?? all.files, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  const give = async () => structured<Handed>(await handOver(agent, { path }));
  const first = await give();
  const documentId = (await core.listDocuments()).find((each) => each.handedBy !== null)?.id ?? "";
  const documentNow = async () => {
    const found = (await core.listDocuments()).find((each) => each.id === documentId);
    if (!found) throw new Error("The file's Document is gone.");
    return found;
  };
  const hashNow = async () => (await documentNow()).contentHash;
  const versions = async () =>
    (await core.listVersions({ kind: "document", id: documentId })).versions
      .map(({ number, actor }) => `${number} ${actor.kind}`)
      .reverse();
  return {
    ...all,
    agent,
    calls,
    shown,
    path,
    give,
    first,
    documentId,
    documentNow,
    hashNow,
    versions,
  };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("a file an agent handed over, read again where it is (#5002)", () => {
  // protects=#5002: a file saved in its own app is the next version, by nobody and unchecked, its unchanged lines keeping their results; fails_when=the card shows the results of the text before, a model is asked unasked, or the version is called the AI's or the User's
  test("other bytes are the next version, never checked unasked", async () => {
    const { core, path, documentId, documentNow, hashNow, versions, calls } = await handed({
      asItLands: true,
    });
    await expect
      .poll(async () => (await core.checkStates([{ kind: "file", documentId }]))[0]?.kind)
      .toBe("checked");
    const asked = calls.length;
    await writeFile(path, CHANGED);
    expect(await core.readHandedFile(documentId)).toEqual({
      onDisk: hashBytes(CHANGED),
      replacedEdit: null,
    });
    expect(await hashNow()).toBe(hashBytes(CHANGED));
    expect(await versions()).toEqual(["1 ai", "2 disk"]);
    await expect
      .poll(() => core.readCheckDoc({ kind: "file", documentId }), { timeout: 10_000 })
      .not.toBeNull();
    const { blocks } = await connectToFileCheck(core, documentId);
    // The changed slide's other line is read with its slide, so it waits too.
    expect(markedSentences(blocks).map(({ check }) => [check.text, check.state])).toEqual([
      [OFFICE, "supported"],
      [NEVER_CLOSES, "unsupported"],
    ]);
    expect(calls.length).toBe(asked);
    // It isn't something an AI made.
    const made = (await core.listAiOutputs()).find((each) => each.kind === "file");
    expect(made?.versions.map((each) => each.version)).toEqual([1]);
    expect((await documentNow()).handedBy).toBe("Claude Code");
  }, 60_000);

  // protects=#5002: the bytes read from the disk and then handed over are one version, checked when hand-overs are; fails_when=the same file twice in Versions, or a hand-over that checks nothing
  test("the same bytes handed over later are the same version", async () => {
    const { core, path, documentId, versions, give } = await handed();
    await writeFile(path, CHANGED);
    await core.readHandedFile(documentId);
    await core.updateSettings({ user: { checkAssistantWrites: true } });
    expect(await give()).toMatchObject({ version: 2, status: "checked" });
    expect(await versions()).toEqual(["1 ai", "2 disk"]);
  }, 60_000);

  // protects=#5002: coming back to the window costs nothing while the file is as it was; fails_when=every look reads the whole file
  test("a file whose size and time are the same isn't read", async () => {
    const read: string[] = [];
    const kept = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const settled = async (path: string) => {
      const found = await kept.lookNamed(path);
      return found && { ...found, settled: true };
    };
    const canvasFiles: CanvasFiles = {
      ...kept,
      lookNamed: settled,
      readNamed: (path, most) => {
        read.push(path);
        return kept.readNamed(path, most);
      },
    };
    const { core, path, documentId } = await handed({ adapters: { canvasFiles } });
    await core.readHandedFile(documentId);
    read.length = 0;
    expect(await core.readHandedFile(documentId)).toEqual({
      onDisk: hashBytes(DECK),
      replacedEdit: null,
    });
    expect(read).toEqual([]);
    await writeFile(path, CHANGED);
    await core.readHandedFile(documentId);
    expect(read).toEqual([path]);
  }, 60_000);

  // protects=#5002: a file its sync app keeps online only isn't downloaded by a look at the window; fails_when=its bytes are read
  test("a file kept online only isn't read", async () => {
    let online = false;
    const { core, path, documentId, versions } = await handed({
      adapters: { deckFiles: { isCloudPlaceholder: async () => online } },
    });
    await writeFile(path, CHANGED);
    online = true;
    expect(await core.readHandedFile(documentId)).toEqual({ onDisk: null, replacedEdit: null });
    expect(await versions()).toEqual(["1 ai"]);
    online = false;
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai", "2 disk"]);
  }, 60_000);

  // protects=#5002: a file gone, half written, of another kind or reached through a link replaces nothing; fails_when=the version the User is reading is lost to a file that doesn't open
  test("a file that isn't whole and plain replaces nothing", async () => {
    const { core, path, documentId, documentNow, hashNow, versions } = await handed();
    const unchanged = async () => {
      expect(await hashNow()).toBe(hashBytes(DECK));
      expect(await versions()).toEqual(["1 ai"]);
      expect((await documentNow()).status).toBe("ready");
    };
    for (const bytes of [
      CHANGED.subarray(0, CHANGED.length / 2),
      Buffer.from(""),
      PDF("The harbour."),
      Buffer.from("PK\u0003\u0004 not a deck"),
    ]) {
      await writeFile(path, bytes);
      await core.readHandedFile(documentId);
      await unchanged();
    }
    await rm(path);
    expect(await core.readHandedFile(documentId)).toEqual({ onDisk: null, replacedEdit: null });
    await unchanged();
    const elsewhere = join(await createSourceFolder(), "Other.pptx");
    await writeFile(elsewhere, CHANGED);
    if (process.platform !== "win32") {
      await symlink(elsewhere, path);
      expect(await core.readHandedFile(documentId)).toEqual({ onDisk: null, replacedEdit: null });
      await unchanged();
      await rm(path);
    }
    await rename(elsewhere, path);
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai", "2 disk"]);
  }, 60_000);

  // protects=#5002: a half-written PDF replaces nothing; fails_when=a PDF cut off as it is written is the version shown
  test("a PDF without its end waits", async () => {
    const { core, path, documentId, versions } = await handed({
      name: "Review.pdf",
      bytes: PDF(NORTH),
    });
    const next = PDF(OFFICE);
    await writeFile(path, next.subarray(0, next.length - 40));
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai"]);
    await writeFile(path, next);
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai", "2 disk"]);
  }, 60_000);

  // protects=#5002: a file on the disk that didn't change never comes back over a version the User put back; fails_when=putting back a version is undone by the next look
  test("an older version put back stays", async () => {
    const { core, path, documentId, versions, hashNow } = await handed();
    await writeFile(path, CHANGED);
    await core.readHandedFile(documentId);
    await core.putBackVersion({ kind: "document", id: documentId }, "v1");
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai", "2 disk", "3 restore"]);
    await expect.poll(hashNow).toBe(hashBytes(DECK));
    await expect(core.openDocumentInApp(documentId)).rejects.toThrow(GONE);
  }, 60_000);

  // protects=#5002: a check reads the file as it is now and is of that; fails_when=the User saves in PowerPoint, presses Check and gets results of the text before
  test("a press of Check reads the file first", async () => {
    const { core, path, documentId } = await handed();
    await writeFile(path, CHANGED);
    const { start, client } = await checkFile(core, documentId);
    // The window shows the version before until it hears of this one.
    expect(start).toMatchObject({ contentHash: hashBytes(CHANGED) });
    const lines = client ? markedSentences(client.blocks).map(({ check }) => check.text) : [];
    expect(lines).toContain(NEW_LINE);
    expect(lines).not.toContain(SOUTH);
  }, 60_000);

  // protects=#5002: a line asked about is one the file still has: a file changed on disk is shown first; fails_when=the AI is asked to fix words the file no longer has
  test("asking to fix a file that changed on disk waits until the User has seen it", async () => {
    const { core, path, documentId, hashNow } = await handed();
    await checkFile(core, documentId);
    const mindId = (await core.readCheckDoc({ kind: "file", documentId }))?.targetId ?? "";
    const [agent] = await core.listAgentsToAsk(mindId);
    const ask = () =>
      core.askAgent({
        pairingId: agent?.id ?? "",
        mindId,
        ask: { kind: "fix", sentences: [{ sentence: NEVER_CLOSES, verdict: "not-found" }] },
      });
    await writeFile(path, CHANGED);
    await expect(ask()).rejects.toThrow(translate("en", "error.handedFile.changed"));
    expect(await hashNow()).toBe(hashBytes(CHANGED));
    const next = (await core.readCheckDoc({ kind: "file", documentId }))?.targetId ?? "";
    expect(next).not.toBe(mindId);
  }, 60_000);

  // protects=#5002: an ask that names the file, not its check, is of the file as it is now; fails_when=the User saves in PowerPoint, asks from the file or its slide, and the AI is pointed at the version before
  test("an ask that names the file reads it first", async () => {
    const { core, path, documentId, hashNow, writer } = await handed();
    const to = { pairingId: writer.pairing.id, mindId: null };
    await writeFile(path, CHANGED);
    await core.askAgent({
      ...to,
      ask: { kind: "question", text: "" },
      onScreen: [documentId],
    });
    expect(await hashNow()).toBe(hashBytes(CHANGED));
    await writeFile(path, DECK_AGAIN);
    const onSlide = () =>
      core.askAgent({
        ...to,
        ask: { kind: "deck-edit", documentId, slide: 2, instruction: "Shorten it" },
      });
    await expect(onSlide()).rejects.toThrow(translate("en", "error.handedFile.changed"));
    expect(await hashNow()).toBe(hashBytes(DECK_AGAIN));
    expect(await onSlide()).toMatchObject({ kind: "copy" });
  }, 60_000);

  // protects=#5002: the User's own save of an agent's file is still that agent's item, for one given only what is in no Folder too; fails_when=the agent can't be asked about or check the version read from the disk, or is told to leave the file alone
  test("the agent that made the file is still asked to fix it", async () => {
    const { core, agent, path, documentId, writer } = await handed();
    await core.assignDocumentGroup(documentId, null);
    await core.updateAgent(writer.pairing.id, { folderIds: [NOT_IN_A_FOLDER_ID] });
    await checkFile(core, documentId);
    await writeFile(path, CHANGED);
    await core.readHandedFile(documentId);
    await checkFile(core, documentId);
    const mindId = (await core.readCheckDoc({ kind: "file", documentId }))?.targetId ?? "";
    expect(await core.handedFileOf(mindId)).toMatchObject({ version: 2 });
    expect((await core.listAgentsToAsk(mindId)).map(({ id }) => id)).toEqual([writer.pairing.id]);
    await core.askAgent({
      pairingId: writer.pairing.id,
      mindId,
      ask: { kind: "fix", sentences: [{ sentence: NEVER_CLOSES, verdict: "not-found" }] },
    });
    const asked = await agent.callTool({ name: "read_request", arguments: {} });
    expect(structured<{ request: string }>(asked).request).toContain("hand_over_file");
  }, 60_000);

  // protects=#5002: the version being checked stays until its check ends, as in a Linked folder; fails_when=a save while a check runs drops its results or stops it
  test("a change waits for the check that is running", async () => {
    const held = gate();
    const plans: Record<string, Plan> = {
      ...PLANS,
      [NORTH]: {
        ...PLANS[NORTH],
        reply: (call: ModelCall) => ({
          ...checkReply(call, PLANS),
          pause: { after: 0, until: held.shut, reached: held.reached },
        }),
      },
    };
    const { core, path, documentId, versions } = await handed({ plans });
    const pressed = checkFile(core, documentId);
    await held.at;
    await writeFile(path, CHANGED);
    await core.readHandedFile(documentId);
    expect(await versions()).toEqual(["1 ai"]);
    held.open();
    await pressed;
    await expect.poll(versions, { timeout: 15_000 }).toEqual(["1 ai", "2 disk"]);
  }, 60_000);

  // protects=#5002: a Folder that keeps its work inside is a wall for this read as for a hand-over; fails_when=an agent's file goes on flowing into a Folder the agent no longer reaches
  test("a file in a Folder the agent no longer reaches isn't read", async () => {
    const { core, path, documentId, versions } = await handed();
    const legal = await core.createLibraryGroup({
      name: "Legal",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(documentId, legal.id);
    await writeFile(path, CHANGED);
    expect(await core.readHandedFile(documentId)).toEqual({ onDisk: null, replacedEdit: null });
    expect(await versions()).toEqual(["1 ai"]);
  }, 60_000);
});

describe("the User's own slide edit, once another version stands over it (#5002)", () => {
  const edited = async (set: Awaited<ReturnType<typeof handed>>, south: string) => {
    const edit = await set.core.editDeck({
      documentId: set.documentId,
      sittingId: null,
      shown: await set.hashNow(),
      edits: [
        {
          kind: "text",
          slide: 2,
          shape: "3",
          paragraphs: [
            { source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text: NORTH }] },
            { source: 1, runs: [{ source: { paragraph: 1, run: 0 }, text: south }] },
          ],
        },
      ],
    });
    if (edit.kind !== "saved") throw new Error(`Not saved: ${edit.why}`);
    await expect.poll(set.hashNow).toBe(hashBytes(edit.bytes));
    return edit;
  };
  const bytesOf = async ({ core, documentId }: Awaited<ReturnType<typeof handed>>, n: number) => {
    await core.setOutputLocation(await createSourceFolder());
    const saved = await core.saveHandedFileCopy({ documentId, version: { number: n } });
    return hashBytes(await readFile(saved.path));
  };
  const replaced = async ({ core, documentId }: Awaited<ReturnType<typeof handed>>) =>
    (await core.readHandedFile(documentId)).replacedEdit;

  // protects=#5002: a slide the User corrected here never goes out of view without a word; fails_when=the file saved from Finder replaces their edit and the read says nothing, says it again once seen, or the edit's bytes are lost
  test("a file changed on the disk says which version the edit is in, until it was seen", async () => {
    const set = await handed();
    const { core, path, documentId, hashNow, versions } = set;
    const edit = await edited(set, "The south quay holds 19 boats.");
    expect(await replaced(set)).toBeNull();
    await writeFile(path, CHANGED);
    expect(await core.readHandedFile(documentId)).toEqual({
      onDisk: hashBytes(CHANGED),
      replacedEdit: 2,
    });
    expect(await versions()).toEqual(["1 ai", "2 user", "3 disk"]);
    expect(await hashNow()).toBe(hashBytes(CHANGED));
    expect(await bytesOf(set, 2)).toBe(hashBytes(edit.bytes));
    // Another version after it: the edit is where it was, and still not told of.
    await writeFile(path, plainDeck([{ title: "Harbour review" }, { lines: [NORTH] }]));
    expect(await replaced(set)).toBe(2);
    await core.seenReplacedEdit(documentId);
    expect(await replaced(set)).toBeNull();
    // Nor is a version replaced that wasn't the User's.
    await writeFile(path, CHANGED);
    expect(await replaced(set)).toBeNull();
    expect(await versions()).toHaveLength(5);
  }, 60_000);

  // protects=#5002: a new version handed over says it too; fails_when=the AI's next version takes the User's edit out of view in silence
  test("a new version handed over says it too", async () => {
    const set = await handed();
    const edit = await edited(set, "The south quay holds 19 boats.");
    await writeFile(set.path, CHANGED);
    expect(await set.give()).toMatchObject({ version: 3 });
    expect(await replaced(set)).toBe(2);
    expect(await bytesOf(set, 2)).toBe(hashBytes(edit.bytes));
  }, 60_000);

  // protects=#5002: only an edit is told of; fails_when=the line names a version that holds what the AI made
  test("an edit undone is no edit", async () => {
    const set = await handed();
    const edit = await edited(set, "The south quay holds 19 boats.");
    const undone = await set.core.undoDeckEdit(edit.sittingId, edit.stepId);
    expect(undone.kind).toBe("saved");
    await expect.poll(set.hashNow).toBe(hashBytes(DECK));
    await writeFile(set.path, CHANGED);
    expect(await replaced(set)).toBeNull();
    expect(await set.versions()).toEqual(["1 ai", "2 user", "3 disk"]);
  }, 60_000);
});

describe("taking an agent's file out (#5002)", () => {
  // protects=#5002: Open and Show reach the AI's own file, never IncarnaMind's copy, and say so once it is gone; fails_when=PowerPoint opens a file inside the data folder, where a save changes nothing the User can find
  test("opens and shows the file where the agent keeps it", async () => {
    const { core, path, documentId, shown } = await handed();
    await core.openDocumentInApp(documentId);
    await core.showDocumentInFolder(documentId);
    expect(shown).toEqual([path, path]);
    await rm(path);
    await expect(core.openDocumentInApp(documentId)).rejects.toThrow(GONE);
    await expect(core.showDocumentInFolder(documentId)).rejects.toThrow(GONE);
    expect(shown).toHaveLength(2);
  }, 60_000);

  // protects=#5002: the User is never sent into a folder of IncarnaMind's; fails_when=Show in Finder opens a conversation's working folder
  test("a file in a conversation's folder counts as not there", async () => {
    const root = await realpath(await createTempDataFolder());
    const key = randomUUID();
    const ownAi = {
      folder: async (each: string) => join(root, each),
    } as unknown as OwnAiRunner;
    const { core, path, documentId } = await handed({
      folder: join(root, key),
      adapters: { ownAi },
    });
    await writeFile(path, CHANGED);
    expect(await core.readHandedFile(documentId)).toEqual({ onDisk: null, replacedEdit: null });
    await expect(core.showDocumentInFolder(documentId)).rejects.toThrow(GONE);
    await core.setOutputLocation(await createSourceFolder());
    const saved = await core.saveHandedFileCopy({ documentId, version: null });
    expect(hashBytes(await readFile(saved.path))).toBe(hashBytes(DECK));
  }, 60_000);

  // protects=#5002: a copy is the version shown, byte for byte, the User's to keep, and never evidence for the file's own check; fails_when=a copy of another version, one with our marks in it, or a file that proves itself
  test("any version is saved as a copy, and the copy is no evidence", async () => {
    const { core, path, documentId, documentNow, first } = await handed({
      name: "Harbour plan.pptx",
    });
    const output = await createSourceFolder();
    await core.setOutputLocation(output);
    await writeFile(path, CHANGED);
    const now = await core.saveHandedFileCopy({ documentId, version: null });
    expect(now.name).toBe("Harbour plan.pptx");
    expect(hashBytes(await readFile(now.path))).toBe(hashBytes(CHANGED));
    const old = await core.saveHandedFileCopy({
      documentId,
      version: { contentHash: hashBytes(DECK) },
    });
    expect(hashBytes(await readFile(old.path))).toBe(hashBytes(DECK));
    expect(old.path).not.toBe(now.path);
    await expect(
      core.saveHandedFileCopy({ documentId, version: { contentHash: "0".repeat(64) } }),
    ).rejects.toThrow();

    const document = await documentNow();
    expect(document).toMatchObject({ handedBy: "Claude Code", ownFile: null });
    const [copy] = await addAndProcess(core, [old.path]);
    expect(copy?.ownFile).not.toBeNull();
    expect(first.title).toBe("Harbour plan");
  }, 60_000);
});
