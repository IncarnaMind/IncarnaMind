/**
 * A Word file whose import stops the app (#5195): the third start is a normal one, and the Note says
 * that the file couldn't be imported until the User tries again or removes that. A stop is a copy of
 * the data folder taken while the kept package is open, and a new start from there.
 */
import { cpSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { WORD_PACKAGES_FOLDER } from "../../src/core/wordImports";
import { wordImportProgressOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, nextTurn, queryDatabase, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { recordingLog } from "../helpers/log";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";

const PARAGRAPHS = 260;
const CASES = [
  { language: "English", name: "Lease.docx", line: (n: number) => `Clause ${n}: the rent is due.` },
  { language: "Chinese", name: "租约.docx", line: (n: number) => `第${n}条：租金按季支付。` },
];

const cores: Core[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
});
const start = (dataDir: string) => {
  const core = startCore(dataDir);
  cores.push(core);
  return core;
};

/** Taken at once, so nothing goes on between the start, or the import's first Blocks, and the stop. */
function stop(core: Core, dataDir: string, next: string): string {
  cpSync(dataDir, next, { recursive: true, filter: (each) => !each.endsWith("-shm") });
  core.close();
  return next;
}

const linesOf = (client: MindClient) =>
  (readMind(client).toJSON().content ?? []).map((block: { content?: { text?: string }[] }) =>
    (block.content ?? []).map(({ text }) => text ?? "").join(""),
  );
const progressOf = async (core: Core, mindId: string) =>
  wordImportProgressOf((await connectToMind(core, mindId)).doc);
const turns = async () => {
  for (let turn = 0; turn < 30; turn++) await nextTurn();
};

/** An import that stopped the app as it was made and at the next start. */
async function stoppedTwice({ name, line }: (typeof CASES)[number]) {
  const files = await createTempDataFolder();
  const path = join(files, name);
  const written = Array.from({ length: PARAGRAPHS }, (_, at) => line(at + 1));
  const bytes = wordFile({ body: written.map((each) => paragraph(each)).join("") });
  await writeFile(path, bytes);
  let dataDir = await createTempDataFolder();
  const places = [await createTempDataFolder(), await createTempDataFolder()] as const;
  const first = start(dataDir);
  const result = await first.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(result.refusal);
  dataDir = stop(first, dataDir, places[0]);
  dataDir = stop(start(dataDir), dataDir, places[1]);
  return { dataDir, mindId: result.mind.id, written, path, bytes };
}

describe.each(CASES)("a Word file whose import stops the app, in $language", (each) => {
  // protects=after the second stop the Note says its file couldn't be imported, at every start until the User answers, and Retry brings in the rest once and in order; fails_when=the Note keeps saying the import goes on, the package is opened by itself again, or Retry writes a paragraph twice
  test("the Note says so until Retry brings in the rest", async () => {
    const { dataDir, mindId, written } = await stoppedTwice(each);
    for (let again = 0; again < 2; again++) {
      const core = start(dataDir);
      await turns();
      expect(await progressOf(core, mindId)).toEqual({
        done: 200,
        total: PARAGRAPHS,
        stopped: true,
      });
      core.close();
    }
    const core = start(dataDir);
    const client = await connectToMind(core, mindId);
    await core.retryWordImport(mindId);
    await expect.poll(() => wordImportProgressOf(client.doc)).toBeNull();
    expect(linesOf(client)).toEqual(written);
    core.close();
    expect(queryDatabase(dataDir, "SELECT openings FROM word_packages")).toEqual([{ openings: 0 }]);
  });

  // protects=Remove takes the line away for good and leaves the Note with what it has, free to edit, and the User's file as it was; fails_when=the import goes on at a later start, words of the Note go, the file changes, or an export holds what the Note doesn't
  test("Remove leaves the Note as it is", async () => {
    const { dataDir, mindId, written, path, bytes } = await stoppedTwice(each);
    const core = start(dataDir);
    await core.removeWordImport(mindId);
    expect(await progressOf(core, mindId)).toBeNull();
    core.close();
    const later = start(dataDir);
    await turns();
    const client = await connectToMind(later, mindId);
    expect(wordImportProgressOf(client.doc)).toBeNull();
    expect(linesOf(client)).toEqual(written.slice(0, 200));
    expect((await readFile(path)).equals(bytes)).toBe(true);
    const exported = unzip((await later.exportMind(mindId, { format: "docx" })).data);
    const xml = exported.get("word/document.xml")?.toString("utf8") ?? "";
    expect(written.filter((line) => xml.includes(line))).toEqual(written.slice(0, 200));
  });
});

// protects=an import that fails without stopping the app, its kept copy gone, says so in the Note too, and Retry says it again; fails_when=the Note says for good that the import goes on
test("an import whose kept copy is gone says so", async () => {
  const [each] = CASES;
  if (!each) throw new Error("No case.");
  const { dataDir, mindId } = await stoppedTwice(each);
  await rm(join(dataDir, WORD_PACKAGES_FOLDER), { recursive: true });
  const core = start(dataDir);
  const client = await connectToMind(core, mindId);
  await core.retryWordImport(mindId);
  await expect.poll(() => wordImportProgressOf(client.doc)?.stopped).toBe(true);
  expect(linesOf(client)).toHaveLength(200);
});

// protects=a shutdown of the computer while a Note is being imported isn't taken for a stop, however often; fails_when=the import is left alone though its file stopped nothing
test("a shutdown doesn't count", async () => {
  const [each] = CASES;
  if (!each) throw new Error("No case.");
  const files = await createTempDataFolder();
  const path = join(files, each.name);
  const body = Array.from({ length: PARAGRAPHS }, (_, at) => paragraph(each.line(at + 1)));
  await writeFile(path, wordFile({ body: body.join("") }));
  const places = await Promise.all(Array.from({ length: 3 }, createTempDataFolder));
  let dataDir = await createTempDataFolder();
  let core = start(dataDir);
  const result = await core.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(result.refusal);
  for (const next of places) {
    core.sessionEnding();
    dataDir = stop(core, dataDir, next);
    core = start(dataDir);
  }
  const client = await connectToMind(core, result.mind.id);
  await expect.poll(() => wordImportProgressOf(client.doc)).toBeNull();
  expect(linesOf(client)).toHaveLength(PARAGRAPHS);
});

// protects=a Note imported long ago whose kept package stops the app as its look is read isn't opened by that at a third start, and one stop costs it nothing; fails_when=the look is read at every start whatever came of it, or one stop leaves the Note without its look for good
test("a kept package that stopped the app twice isn't read for its look", async () => {
  const [each] = CASES;
  if (!each) throw new Error("No case.");
  const path = join(await createTempDataFolder(), each.name);
  await writeFile(path, wordFile({ body: paragraph(each.line(1)) }));
  const dataDir = await createTempDataFolder();
  const first = start(dataDir);
  const result = await first.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(result.refusal);
  await expect.poll(() => progressOf(first, result.mind.id)).toBeNull();
  first.close();
  const lookAfter = async (stops: number) => {
    queryDatabase(dataDir, "UPDATE word_packages SET look_version = 0, openings = ?", [
      BigInt(stops),
    ]);
    const { log, entries } = recordingLog();
    const core = startCore(dataDir, { log });
    await vi.waitFor(() =>
      expect(entries).toContainEqual(expect.objectContaining({ event: "word.look.done" })),
    );
    core.close();
    return queryDatabase(dataDir, "SELECT look_version > 0 AS had, openings FROM word_packages");
  };
  expect(await lookAfter(2)).toEqual([{ had: 0, openings: 2 }]);
  expect(await lookAfter(1)).toEqual([{ had: 1, openings: 0 }]);
});
