import { join } from "node:path";
import { expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

async function library(files: Record<string, string>) {
  const core = startCore(await createTempDataFolder());
  const folder = join(await createTempDataFolder(), "files");
  const documents = await addAndProcess(
    core,
    await Promise.all(
      Object.entries(files).map(([name, text]) => writeSourceFile(folder, name, text)),
    ),
  );
  return { core, names: new Map(documents.map((each) => [each.id, each.name])) };
}

async function noteCalled(core: Core, title: string, ...text: string[]): Promise<string> {
  const { id } = await core.createMind({ title });
  const client = await connectToMind(core, id);
  writeMind(
    client,
    text.map((line) => note(line)),
  );
  await client.settled();
  return id;
}

/** What "Closest matches" lists, by name. */
async function closest(core: Core, names: ReadonlyMap<string, string>, query: string) {
  return (await core.searchClosest(query)).map((match) =>
    names.get(match.kind === "note" ? match.mindId : match.documentId),
  );
}

// protects=a file is found from a sentence about it, by the most of its words (#5129); fails_when=the words are not found, a file with one of them is listed, or small words count.
test("a sentence about a file finds what holds the most of its words", async () => {
  const { core, names } = await library({
    "Monthly report November.md": "Prepared for Lin. Revenue was flat.",
    "Report template.md": "How a report is laid out.",
    "Team list.md": "Lin, Osei and Park. Lin sent the last one.",
    "十一月月报.md": "这是十一月的报告，请林工审阅。",
  });
  names.set(await noteCalled(core, "Lin", "The November numbers came late."), "note Lin");

  expect(await core.searchDocumentText("the report I sent Lin in November about pricing")).toEqual(
    [],
  );
  expect(await closest(core, names, "the report I sent Lin in November about pricing")).toEqual([
    "Monthly report November",
    "note Lin",
  ]);
  expect(await closest(core, names, "上次发给林工的十一月报告和预算")).toEqual(["十一月月报"]);

  expect(await closest(core, names, "sent the Lin")).toEqual([]);
  expect(await closest(core, names, "pricing November")).toEqual([]);
  expect(await closest(core, names, "")).toEqual([]);

  const [first] = await core.searchClosest("November numbers for Osei late");
  if (first?.kind !== "note" || !first.found) throw new Error("The Note isn't first.");
  const { excerpt, highlights } = first.found;
  expect(highlights.map((range) => excerpt.slice(range.start, range.end))).toEqual([
    "November",
    "numbers",
    "late",
  ]);
});

// protects=what the User deleted is not offered as a closest match; fails_when=a deleted Note or Document is listed.
test("nothing deleted is a closest match", async () => {
  const { core, names } = await library({ "Lease draft.md": "The harbour lease, clause nine." });
  const id = await noteCalled(core, "Harbour", "The lease ends in May.");
  names.set(id, "note Harbour");
  expect((await closest(core, names, "harbour lease pricing")).sort()).toEqual([
    "Lease draft",
    "note Harbour",
  ]);
  await core.deleteMind(id);
  await core.deleteDocument([...names.keys()][0] ?? "");
  expect(await closest(core, names, "harbour lease pricing")).toEqual([]);
});

// protects=a number is found with or without its commas, and only that number (#5129); fails_when=41250 misses 41,250 or finds 141,250 or 41,250,000.
test("a number is found with or without its commas, whole", async () => {
  const { core, names } = await library({
    "commas.md": "The invoice comes to £41,250.",
    "decimals.md": "The invoice comes to 41,250.50 in all.",
    "plain.md": "Invoice total 41250 paid.",
    "larger.md": "The budget is 141,250.",
    "millions.md": "The fund holds 41,250,000.",
    "apart.md": "Rows 41 and 250 differ; see 41 250.",
  });
  const id = await noteCalled(core, "Fees", "They asked for 41,250 at first.");
  await noteCalled(core, "Other", "They asked for 141,250 at first.");
  const found = async (query: string) =>
    (await core.searchDocumentText(query)).map((match) => names.get(match.documentId)).sort();

  for (const query of ["41250", "41,250"]) {
    expect(await found(query), query).toEqual(["commas", "decimals", "plain"]);
    expect(
      (await core.searchMinds(query)).map((match) => match.mindId),
      query,
    ).toEqual([id]);
  }
  const [match] = await core.searchDocumentText("invoice 41250 comes");
  expect(match?.excerpt).toContain("41,250");
  expect(match?.highlights.length).toBe(3);
});
