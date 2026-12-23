/** Whose document the import screen starts on, for a file the User has worked on before (#4978). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { commented, paragraph, run, tracked, wordFile } from "../helpers/word";

const TEXT = "Revenue was 4.2 million.";
const wordWith = (parts: ReturnType<typeof commented>[], change = "") =>
  wordFile({
    body: parts.map((part) => paragraph(part.inline)).join("") + paragraph(change || run("End.")),
    comments: parts.map((part) => part.comment).join(""),
  });
const ours = commented(0, "IncarnaMind", "Not supported by your Documents.", run(TEXT));
const theirs = commented(1, "Dana Kim", "Please confirm.", run("Costs fell."));

async function setUp() {
  const files = await createTempDataFolder();
  const core = startCore(await createTempDataFolder());
  const save = async (name: string, bytes: Buffer) => {
    const path = join(files, name);
    await writeFile(path, bytes);
    return path;
  };
  return { core, save };
}

describe("whose document", () => {
  test("a check's own comments don't make a file someone else's, and aren't named", async () => {
    const { core, save } = await setUp();
    expect(await core.checkWordFile(await save("A.docx", wordWith([ours])))).toMatchObject({
      origin: "own",
      authors: [],
      comments: 1,
    });
    expect(await core.checkWordFile(await save("B.docx", wordWith([ours, theirs])))).toMatchObject({
      origin: "someone-else",
      authors: ["Dana Kim"],
      comments: 2,
    });
    const change = tracked("ins", 5, "Dana Kim", "New.");
    expect(await core.checkWordFile(await save("C.docx", wordWith([ours], change)))).toMatchObject({
      origin: "someone-else",
      authors: ["Dana Kim"],
      changes: 1,
    });
  });

  test("a file the User's own Note has comes back as theirs, whoever commented on it", async () => {
    const { core, save } = await setUp();
    const folder = await core.createLibraryGroup({
      name: "Q2",
      description: "The second quarter.",
    });
    const path = await save("Report.docx", wordWith([]));
    const made = await core.importWordFile({ path, origin: "own", folderId: folder.id });
    if (!made.ok) throw new Error(made.refusal);
    await save("Report.docx", wordWith([theirs]));
    expect(await core.checkWordFile(path, folder.id)).toMatchObject({
      origin: "own",
      authors: ["Dana Kim"],
    });
    expect(await core.checkWordFile(path)).toMatchObject({ origin: "someone-else" });
    await core.deleteMind(made.mind.id);
    expect(await core.checkWordFile(path, folder.id)).toMatchObject({ origin: "someone-else" });
  });

  test("a file someone else's Note was made from stays theirs", async () => {
    const { core, save } = await setUp();
    const path = await save("Offer.docx", wordWith([theirs]));
    const made = await core.importWordFile({ path, origin: "someone-else" });
    if (!made.ok) throw new Error(made.refusal);
    expect(await core.checkWordFile(path)).toMatchObject({ origin: "someone-else" });
  });
});
