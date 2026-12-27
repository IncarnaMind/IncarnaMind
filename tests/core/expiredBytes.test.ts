import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import { libraryCopiesIn, libraryCopyPath, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import { connectToMind, typeInto } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

test("a Note's words leave the database after its deletion expires", async () => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock();
  const core = startCore(dataDir, { now: clock.now });
  const mind = await core.createMind({ title: "Agreement" });
  const client = await connectToMind(core, mind.id);
  const marker = "Retention-unquoted-words-of-agreement-826473192";
  writeMind(client, [note(marker)]);
  await client.settled();
  await core.closeMind(mind.id);
  await core.deleteMind(mind.id);
  await core.close();
  const path = join(dataDir, DATABASE_FILE);
  expect((await readFile(path)).includes(Buffer.from(marker))).toBe(true);
  clock.advance(31 * 24 * 60 * 60 * 1000);
  const reopened = startCore(dataDir, { now: clock.now });
  expect(queryDatabase(dataDir, "SELECT 1 FROM mind_updates WHERE mind_id = ?", [mind.id])).toEqual(
    [],
  );
  await reopened.close();
  expect((await readFile(path)).includes(Buffer.from(marker))).toBe(false);
  const wal = `${path}-wal`;
  if (existsSync(wal)) expect((await readFile(wal)).includes(Buffer.from(marker))).toBe(false);
  expect(makeLibraryCopy(dataDir, { replacing: true }).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("Missing Library copy");
  expect((await readFile(libraryCopyPath(dataDir, copy))).includes(Buffer.from(marker))).toBe(
    false,
  );
});

test("folding a Note's updates clears words removed from its text", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const mind = await core.createMind({ title: "Agreement" });
  const client = await connectToMind(core, mind.id);
  const marker = "Retention-unquoted-folded-words-184639275";
  writeMind(client, [note(Array.from({ length: 800 }, () => marker).join(" "))]);
  await client.settled();
  const block = client.blocks.get(0);
  const text = block instanceof Y.XmlElement ? block.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
  client.doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, "Revised agreement.");
  });
  await client.settled();
  for (let at = 0; at < 500; at++) {
    typeInto(client, 0, 0, "x");
    await client.settled();
  }
  const rows = queryDatabase<{ count: number }>(
    dataDir,
    "SELECT count(*) AS count FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL",
    [mind.id],
  );
  expect(Number(rows[0]?.count)).toBeLessThan(100);
  await core.close();
  expect((await readFile(join(dataDir, DATABASE_FILE))).includes(Buffer.from(marker))).toBe(false);
}, 30_000);
