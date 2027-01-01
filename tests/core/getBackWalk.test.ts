import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { DataFromNewerVersionError } from "../../src/core/errors";
import { migrate, openDatabase } from "../../src/core/storage";
import { assertLibraryThere, libraryLoss, restoreLibraryCopy } from "../../src/main/libraryAside";
import { libraryCopyPath, makeLibraryCopy, newestGoodCopy } from "../../src/main/libraryCopyFiles";
import { libraryDialog } from "../../src/main/startupError";
import { formatShortDateTime } from "../../src/shared/dates";
import { pendingProposals } from "../../src/shared/proposals";
import { startCore } from "../helpers/core";
import { getBackReading, makeGetBackLibrary } from "../helpers/getBackWalk";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, resolveChanges, writeMind } from "../helpers/minds";
import { random } from "../helpers/random";
import { differences } from "../helpers/stoppedApp/compare";

const [first = 1, count = 1] = (process.env.GET_BACK_WALK ?? "1:1").split(":").map(Number);
if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) || count < 1)
  throw new Error('GET_BACK_WALK must be "<first seed>:<count>"');

const indexed = (value: unknown): unknown => {
  if (Array.isArray(value))
    return Object.fromEntries(value.map((item, index) => [index, indexed(item)]));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, indexed(item)]));
  return value;
};

test.each(Array.from({ length: count }, (_, at) => first + at))(
  "Recently deleted puts the Library back, seed %i",
  async (seed) => {
    const made = await makeGetBackLibrary(seed);
    const folder = made.world.folders.get("openFolder");
    if (!folder) throw new Error(`seed ${seed}: missing Folder`);
    await made.core.assignDocumentGroup(made.pdf, folder.id);
    await made.core.close();
    const firstStart = startCore(made.dataDir);
    const before = await getBackReading(firstStart);
    if (seed % 5 === 0) {
      const parent = await firstStart.createLibraryGroup({
        name: `Temporary parent ${seed}`,
        description: "",
      });
      await firstStart.moveLibraryGroups([{ id: folder.id, parentId: parent.id }]);
      await firstStart.deleteLibraryGroup(folder.id);
      await firstStart.deleteLibraryGroup(parent.id);
      await firstStart.restore([{ kind: "folder", id: folder.id }]);
      expect(
        (await firstStart.getLibrary()).groups.find((item) => item.id === folder.id)?.parentId,
      ).toBeNull();
      await firstStart.restore([{ kind: "folder", id: parent.id }]);
      await firstStart.deleteLibraryGroup(parent.id);
      await firstStart.deletePermanently([{ kind: "folder", id: parent.id }]);
    }
    const actions = random(seed).pick([
      ["note", "document", "folder", "conversation"],
      ["folder", "conversation", "note", "document"],
      ["document", "folder", "conversation", "note"],
      ["note"],
      ["document"],
      ["folder"],
      ["conversation"],
      ["folder", "document"],
      ["folder", "note", "document"],
    ] as const);
    for (const action of actions) {
      if (action === "note") await firstStart.deleteMind(made.target);
      else if (action === "document") await firstStart.deleteDocument(made.pdf);
      else if (action === "conversation") await firstStart.deleteConversation(made.conversation);
      else await firstStart.deleteLibraryGroup(folder.id);
    }
    const later = await firstStart.createMind({ title: `Continued ${seed}` });
    const continued = await connectToMind(firstStart, later.id);
    writeMind(continued, [note(`Work after deletion ${seed}.`)]);
    await continued.settled();
    if (
      seed % 3 === 0 &&
      actions.some((action) => action === "folder") &&
      actions.some((action) => action === "note")
    ) {
      const taken = await firstStart.createLibraryGroup({
        name: folder.name,
        description: "",
        parentId: folder.parentId,
      });
      await expect(
        firstStart.restore([
          { kind: "folder", id: folder.id },
          { kind: "mind", id: made.target },
        ]),
      ).rejects.toThrow();
      expect((await firstStart.listDeleted()).some((item) => item.id === made.target)).toBe(true);
      await firstStart.deleteLibraryGroup(taken.id);
      await firstStart.deletePermanently([{ kind: "folder", id: taken.id }]);
    }
    await firstStart.close();
    const reopened = startCore(made.dataDir);
    const refs: Parameters<typeof reopened.restore>[0] = [...actions].reverse().map((action) => ({
      kind: action === "note" ? "mind" : action,
      id:
        action === "note"
          ? made.target
          : action === "document"
            ? made.pdf
            : action === "conversation"
              ? made.conversation
              : folder.id,
    }));
    if (seed % 2 === 0) await reopened.restore(refs);
    else for (const ref of refs) await reopened.restore([ref]);
    const after = await getBackReading(reopened);
    const laterNote = after.notes.find((item) => item.id === later.id);
    expect(JSON.stringify(laterNote)).toContain(`Work after deletion ${seed}.`);
    after.notes = after.notes.filter((item) => item.id !== later.id);
    after.mindOrder = after.mindOrder.filter((id) => id !== later.id);
    expect(
      differences(indexed(after), indexed(before)),
      `seed ${seed}, order ${actions.join(", ")}`,
    ).toEqual([]);

    const client = await connectToMind(reopened, made.target);
    expect(pendingProposals(client.blocks)).toHaveLength(2);
    await resolveChanges(client, "accept", (_id, index) => index === 0);
    await resolveChanges(client, "reject");
    const old = await reopened.saveCheckpoint(made.target, "accept");
    const selected = (await getBackReading(reopened)).notes.find((item) => item.id === made.target);
    if (!selected) throw new Error(`seed ${seed}: Note missing before Checkpoint`);
    const writing = random(seed ^ 0x474554);
    editMind(client, (blocks) => {
      const position = Math.floor(writing.next() * (blocks.length + 1));
      return blocks.toSpliced(position, 0, note(`Before restore ${seed}.`));
    });
    await client.settled();
    const { before: undo } = await reopened.restoreCheckpoint(made.target, old.id);
    await client.settled();
    const restored = (await getBackReading(reopened)).notes.find((item) => item.id === made.target);
    expect(restored?.blocks).toEqual(selected.blocks);
    expect(restored?.comments).toEqual(selected.comments);
    expect(restored?.figureRuns).toEqual(selected.figureRuns);
    expect(restored?.citations).toEqual(selected.citations);
    editMind(client, (blocks) => {
      const position = Math.floor(writing.next() * (blocks.length + 1));
      return blocks.toSpliced(position, 0, note(`After restore ${seed}.`));
    });
    await client.settled();
    const { before: afterRestore } = await reopened.restoreCheckpoint(made.target, undo.id);
    await client.settled();
    expect(
      JSON.stringify(
        (await getBackReading(reopened)).notes.find((item) => item.id === made.target)?.blocks,
      ),
    ).toContain(`Before restore ${seed}.`);
    const history = await reopened.compareCheckpoints({
      mindId: made.target,
      from: afterRestore.id,
      to: null,
    });
    expect(
      history.rows
        .flatMap((row) => row.left?.parts ?? [])
        .map((part) => (part.kind === "text" ? part.text : ""))
        .join(""),
    ).toContain(`After restore ${seed}.`);
    await reopened.restoreCheckpoint(made.target, old.id);
    await reopened.close();
    const final = startCore(made.dataDir);
    const again = (await getBackReading(final)).notes.find((item) => item.id === made.target);
    expect(again?.blocks).toEqual(selected.blocks);
    expect(again?.comments).toEqual(selected.comments);
    expect(again?.figureRuns).toEqual(selected.figureRuns);
    expect(again?.citations).toEqual(selected.citations);
    expect((await final.listCheckpoints(made.target)).checkpoints.map((item) => item.id)).toEqual(
      expect.arrayContaining([old.id, undo.id, afterRestore.id]),
    );
    const atCopy = await getBackReading(final);
    expect(makeLibraryCopy(made.dataDir, { now: new Date("2026-12-24T18:40:12Z") }).outcome).toBe(
      "made",
    );
    const copy = newestGoodCopy(made.dataDir);
    expect(copy?.madeAt).toBe("2026-12-24T18:40:12.000Z");
    if (!copy) throw new Error("No good Library copy");
    for (const language of ["en", "zh-CN"] as const) {
      const dialog = libraryDialog("damaged", language, made.dataDir, copy.madeAt);
      expect(dialog.buttons[0]).toContain(formatShortDateTime(copy.madeAt, language));
      expect(dialog.choices[0]).toBe("restore");
    }
    const laterMind = await final.createMind({ title: `After copy ${seed}` });
    const laterClient = await connectToMind(final, laterMind.id);
    writeMind(laterClient, [note(`New work after copy ${seed}.`)]);
    await laterClient.settled();
    await final.close();
    const database = join(made.dataDir, DATABASE_FILE);
    const damaged = join(made.dataDir, "Library copies", "incarnamind-2026-12-25T184012Z.db");
    await copyFile(libraryCopyPath(made.dataDir, copy), damaged);
    const copyMode = seed % 4;
    if (copyMode === 0) {
      const bytes = await readFile(damaged);
      await writeFile(damaged, bytes.subarray(0, Math.floor(bytes.length / 2)));
    } else if (copyMode === 1) await writeFile(damaged, "");
    else if (copyMode === 2) {
      const db = new DatabaseSync(damaged);
      db.exec("PRAGMA user_version = 99999");
      db.close();
    } else {
      const bytes = await readFile(damaged);
      bytes.fill(7, 0, Math.min(128, bytes.length));
      await writeFile(damaged, bytes);
    }
    expect(newestGoodCopy(made.dataDir)).toEqual(copy);
    const bytes = await readFile(database);
    const mode = seed % 6;
    let wal: Buffer | null = null;
    if (mode === 0) await writeFile(database, bytes.subarray(0, Math.floor(bytes.length / 2)));
    else if (mode === 1) await writeFile(database, Buffer.alloc(0));
    else if (mode === 2) {
      const db = new DatabaseSync(database, { readOnly: true });
      const root = Number(
        db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'mind_updates'").get()
          ?.rootpage,
      );
      const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
      db.close();
      const damage = random(seed);
      for (let at = (root - 1) * size; at < root * size; at += 1) {
        bytes[at] = Math.floor(damage.next() * 256);
      }
      await writeFile(database, bytes);
    } else if (mode === 3) await rm(database);
    else if (mode === 4) {
      const db = new DatabaseSync(database);
      db.exec(
        "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE later_work (words TEXT); INSERT INTO later_work VALUES ('Later work')",
      );
      wal = await readFile(`${database}-wal`);
      db.close();
      await rm(database);
      await writeFile(`${database}-wal`, wal);
    } else {
      const db = new DatabaseSync(database);
      db.exec(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (99999, '2026-12-26T00:00:00.000Z'); PRAGMA user_version = 99999",
      );
      db.close();
      const newer = openDatabase(database);
      try {
        expect(() => migrate(newer)).toThrow(DataFromNewerVersionError);
      } finally {
        newer.close();
      }
    }
    if (mode === 0 || mode === 2) {
      let failure: unknown;
      try {
        const attempted = startCore(made.dataDir);
        try {
          await getBackReading(attempted);
        } finally {
          await attempted.close();
        }
      } catch (error) {
        failure = error;
      }
      expect(libraryLoss(failure)).toBe("damaged");
    }
    const broken = mode === 3 || mode === 4 ? null : await readFile(database);
    if (mode === 1 || mode === 3 || mode === 4)
      expect(() => assertLibraryThere(made.dataDir)).toThrow();
    const aside = restoreLibraryCopy(made.dataDir, copy);
    if (broken) expect(await readFile(join(aside, DATABASE_FILE))).toEqual(broken);
    if (wal) expect(await readFile(join(aside, `${DATABASE_FILE}-wal`))).toEqual(wal);
    const recovered = startCore(made.dataDir);
    expect(
      differences(indexed(await getBackReading(recovered)), indexed(atCopy)),
      `copy seed ${seed}, damage ${mode}`,
    ).toEqual([]);
    expect(await readFile(libraryCopyPath(made.dataDir, copy))).not.toEqual(Buffer.alloc(0));
    await recovered.close();
  },
  120_000,
);
