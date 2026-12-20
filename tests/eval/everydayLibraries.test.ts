import { expect, test } from "vitest";
import { importWord } from "../../eval/everyday/asking";
import { CASES, everydayLibraries } from "../../eval/everyday/cases";
import { openLibrary } from "../../eval/lib/library";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { createTempDataFolder } from "../helpers/core";
import { writeSourceFile } from "../helpers/documents";

test.each([
  ["word-shorten-zh", "owner-lib-empty-zh", "供货协议"],
  ["word-shorten", "owner-lib-empty-en", "Supply agreement"],
])("the Word original in %s stays out of %s", async (word, summary, title) => {
  const path = await writeSourceFile(await createTempDataFolder(), "Report.md", "Sales grew.");
  const cases = CASES.filter((each) => each.id === word || each.id === summary);
  const asked: string[] = [];
  for (const { name, wanted } of everydayLibraries(cases, ["reports"])) {
    const library = await openLibrary({
      name,
      documents: [{ key: "report", path }],
      embedder: createFakeEmbedder(),
      embeddings: false,
      keep: false,
      log: () => undefined,
    });
    try {
      const scoped = new Set([...library.documents.values()].map((document) => document.id));
      for (const each of wanted) {
        asked.push(each.id);
        if (each.word) await importWord(library, each.word);
        const documents = await library.core.listDocuments();
        const extra = documents.filter((document) => !scoped.has(document.id));
        expect(extra.map((document) => document.name)).toEqual(each.id === word ? [title] : []);
      }
    } finally {
      await library.close();
    }
  }
  expect(asked).toEqual([word, summary]);
});

test("the example is shared only for the same language and Word original", () => {
  const ids = ["example-own", "example-own-zh", "example-main", "example-word", "example-word-zh"];
  const cases = CASES.filter((each) => ids.includes(each.id));
  const groups = everydayLibraries(cases, ["papers"]);
  expect(groups.map(({ wanted }) => wanted.map((each) => each.id))).toEqual([
    ["example-own", "example-main"],
    ["example-own-zh"],
    ["example-word"],
    ["example-word-zh"],
  ]);
});
