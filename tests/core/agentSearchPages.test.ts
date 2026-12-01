/**
 * Searching a large Library through the Tools Claude Code calls (#3989): a search says what it
 * matched and never ends silently, gives a result for each Document when it chooses among many,
 * and a result for each Passage inside a few; a phrase search finds through the keyword index
 * what reading every Document would; and every Document name in a Folder can be listed, page by
 * page.
 */
import { describe, expect, it } from "vitest";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolderAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Searched {
  passages: { passageId: string; documentId: string; document: string; more?: number }[];
  page: number;
  more: boolean;
  matched?: { passages: number; documents: number };
  unmatched?: string[];
  note?: string;
}
interface Found {
  phrases: { phrase: string; documents: number; without: number }[];
  documents: { documentId: string; document: string; sentences?: { quote: string }[] }[];
}
interface Listed {
  folders: {
    id: string;
    documents: number;
    documentList: { id: string; name: string }[];
    documentsAfter?: string;
  }[];
  left?: string;
}

const FILLER =
  "The harbour office keeps its records in the long room above the quay, where the clerks file each week's papers by date.";

/** A Document whose paragraphs at `at` (of `paragraphs`) say `word`; long enough for a few Passages. */
const written = (title: string, paragraphs: number, at: readonly number[], word: string) =>
  [
    `# ${title}`,
    "",
    ...Array.from({ length: paragraphs }, (_, index) =>
      at.includes(index)
        ? `${FILLER} On day ${index + 1} the ${word} ran late twice. ${FILLER} ${FILLER}`
        : `${FILLER} ${FILLER} ${FILLER}`,
    ).flatMap((paragraph) => [paragraph, ""]),
  ].join("\n");

/** `files` in the Folder "Harbour", shared with Claude Code with an empty Folder; `outside` in none. */
async function harbour(files: Record<string, string>, outside: Record<string, string> = {}) {
  const { core } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  for (const [name, text] of Object.entries(files)) await writeSourceFile(source, name, text);
  const documents = await linkWithoutFolderAndProcess(core, source);
  if (Object.keys(outside).length > 0) {
    const elsewhere = await createSourceFolder();
    for (const [name, text] of Object.entries(outside)) {
      await writeSourceFile(elsewhere, name, text);
    }
    await linkWithoutFolderAndProcess(core, elsewhere);
  }
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const empty = await core.createLibraryGroup({ name: "Empty", description: "" });
  for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id, empty.id],
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent, folder, empty, documents };
}

const search = async (agent: Agent, args: Record<string, unknown>) => {
  const result = await agent.callTool({ name: "search", arguments: args });
  expect(result.isError, resultText(result)).toBeFalsy();
  return { out: result.structuredContent as Searched, text: resultText(result) };
};

/** Every page of a search, until one says there is no more. */
async function everyPage(agent: Agent, args: Record<string, unknown>) {
  const pages: Searched[] = [];
  for (let page = 1; ; page += 1) {
    const { out } = await search(agent, { ...args, page });
    pages.push(out);
    if (!out.more) return pages;
  }
}

describe("a search of a large Library (#3989)", () => {
  // protects=a search over more Documents than a page gives a result for each Document, each saying how many more of its Passages matched, pages on past the fifth with none repeated, says on every page what it matched, and answers a page past the last in plain words; fails_when=one Document's Passages fill the pages, a matched Passage is neither shown nor counted, the pages stop at five or repeat a Document, or a page past the end is a validation error
  it("gives each Document once, with how many more of its Passages matched", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 27 }, (_, index) => [
        `Harbour log ${String(index + 1).padStart(2, "0")}.md`,
        written(
          `Harbour log ${index + 1}`,
          index === 0 ? 30 : 6,
          index === 0 ? Array.from({ length: 30 }, (_, at) => at) : [index % 6],
          "ferry",
        ),
      ]),
    );
    const { agent, folder, documents } = await harbour(files);
    const pages = await everyPage(agent, { query: "ferry", folderIds: [folder.id] });
    expect(pages).toHaveLength(6);
    const results = pages.flatMap((page) => page.passages);
    expect(results.map((each) => each.documentId).sort()).toEqual(
      documents.map((each) => each.id).sort(),
    );
    const matched = pages[0]?.matched;
    expect(pages.every((page) => JSON.stringify(page.matched) === JSON.stringify(matched))).toBe(
      true,
    );
    expect(matched?.documents).toBe(27);
    expect(results.reduce((sum, each) => sum + 1 + (each.more ?? 0), 0)).toBe(matched?.passages);
    const longest = results.find((each) => each.document === "Harbour log 01");
    expect(longest?.more).toBeGreaterThan(3);
    expect(pages.at(-1)?.more).toBe(false);

    const past = await search(agent, { query: "ferry", folderIds: [folder.id], page: 9 });
    expect(past.out.passages).toEqual([]);
    expect(past.out.more).toBe(false);
    expect(past.out.note).toBe("Page 9 is past the last page of results, page 6.");
    await agent.close();
  });

  // protects=a search inside a page of Documents or fewer gives every matching Passage, ranked, with no count of more, and one of two copies of a file never both (#3989); fails_when=the AI reading inside a Document gets only its best Passage, a matched Passage is skipped, or a file's copies are told twice
  it("gives every matching Passage inside a few Documents, a file's copies once", async () => {
    const tides = written("Tide table", 12, [0, 3, 6, 9, 11], "tide");
    const { agent, folder, documents } = await harbour({
      "Tide table.md": tides,
      "Tide table copy.md": tides,
      "Pier log.md": written("Pier log", 6, [2], "tide"),
    });
    const pages = await everyPage(agent, { query: "tide", folderIds: [folder.id] });
    const results = pages.flatMap((page) => page.passages);
    expect(results.every((each) => each.more === undefined)).toBe(true);
    expect(results).toHaveLength(pages[0]?.matched?.passages ?? -1);
    expect(new Set(results.map((each) => each.passageId)).size).toBe(results.length);
    expect(pages[0]?.matched?.documents).toBe(2);
    const copies = documents
      .filter((each) => each.name.startsWith("Tide table"))
      .map((each) => each.id);
    expect(copies).toHaveLength(2);
    const told = new Set(results.map((each) => each.documentId));
    expect(copies.filter((id) => told.has(id))).toHaveLength(1);
    expect(results.filter((each) => each.document === "Pier log").length).toBeGreaterThan(0);
    await agent.close();
  });

  // protects=a search says which of its words no Document searched holds, counting only what the agent was given, and a Folder with nothing in it is said to be empty (#3989); fails_when=a question with no answer comes back as ordinary results with nothing said, a word held only outside the share is reported as held or the Document holding it is named, or an empty Folder's search says nothing
  it("says which words nothing holds, and that an empty Folder is empty", async () => {
    const { agent, folder, empty } = await harbour(
      {
        "Ferry times.md": written("Ferry times", 4, [1], "ferry"),
        "Quay works.md": written("Quay works", 4, [2], "crane"),
      },
      { "Plover notes.md": written("Plover notes", 4, [0], "plover") },
    );
    const found = await search(agent, { query: "ferry zebra plover", folderIds: [folder.id] });
    expect(found.out.unmatched).toEqual(["zebra", "plover"]);
    expect(found.out.matched?.documents).toBe(1);
    expect(found.text).not.toContain("Plover notes");

    const nothing = await search(agent, { query: "zebra", folderIds: [folder.id] });
    expect(nothing.out.passages).toEqual([]);
    expect(nothing.out.matched).toEqual({ passages: 0, documents: 0 });
    expect(nothing.out.unmatched).toEqual(["zebra"]);

    const emptied = await search(agent, { query: "ferry", folderIds: [empty.id] });
    expect(emptied.out.passages).toEqual([]);
    expect(emptied.out.note).toBe(
      "Nothing to search here: the Folders searched hold no Documents.",
    );
    await agent.close();
  });
});

describe("a phrase search through the keyword index (#3989)", () => {
  // protects=a phrase with Chinese finds every Document reading them all would: a phrase of Chinese alone, one the index's words cut differently from the text, one a Document writes with a Kangxi radical, figures against Chinese characters with no space, and a Latin word against them with or without one; a Document holding none is counted, not listed; fails_when=the index leaves out a Document whose text holds the phrase, or lists one that holds nothing asked
  it("finds Chinese phrases as reading every Document would", async () => {
    const { agent, folder } = await harbour({
      "长湾报告.md": "# 长湾报告\n\n长湾码头在2025年运送了84,871名旅客。",
      "北岭报告.md": "# 北岭报告\n\n北岭码头在 2025 年共运送旅客 61,020 人次。",
      "大桥简介.md": "# 大桥简介\n\n南京市长江大桥于1968年建成通车。",
      "图册.md": "# 图册\n\n南京市长江⼤桥的图片。",
      "费用表.md": "# 费用表\n\n这份Excel表格列出了全年费用。",
      "费用说明.md": "# 费用说明\n\n这份 Excel 表格列出了维修费用。",
      "南湾报告.md": "# 南湾报告\n\n南湾码头全年停航。",
      "旅客中心.md": "# 旅客中心\n\n旅客中心的运营方送来了新的客运时刻表。",
    });
    const names = async (phrases: string[]) => {
      const result = await agent.callTool({
        name: "search",
        arguments: { phrases, folderIds: [folder.id] },
      });
      const out = result.structuredContent as Found;
      return { counts: out.phrases, named: out.documents.map((each) => each.document).sort() };
    };
    expect(await names(["码头在2025年"])).toEqual({
      counts: [{ phrase: "码头在2025年", documents: 2, without: 6 }],
      named: ["北岭报告", "长湾报告"],
    });
    expect(await names(["运送旅客"])).toEqual({
      counts: [{ phrase: "运送旅客", documents: 2, without: 6 }],
      named: ["北岭报告", "长湾报告"],
    });
    expect(await names(["南京长江大桥"])).toEqual({
      counts: [{ phrase: "南京长江大桥", documents: 2, without: 6 }],
      named: ["图册", "大桥简介"],
    });
    expect(await names(["南京长江大桥 1968"])).toEqual({
      counts: [{ phrase: "南京长江大桥 1968", documents: 1, without: 7 }],
      named: ["大桥简介"],
    });
    expect(await names(["Excel表格"])).toEqual({
      counts: [{ phrase: "Excel表格", documents: 2, without: 6 }],
      named: ["费用表", "费用说明"],
    });
    await agent.close();
  });
});

describe("listing a Folder's Documents (#3989)", () => {
  // protects=a Folder with more Documents than a listing names lists the rest by its documentsAfter, each once, a Document moved out after its page not named again and one added meanwhile named, and a cursor never given is refused with what to send; fails_when=a Document is named twice or never, or an unknown cursor lists something
  it("names each Document once while the Folder changes between pages", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 55 }, (_, index) => [
        `Berth ${String(index + 1).padStart(2, "0")}.md`,
        `# Berth ${index + 1}\n\nA berth on the north quay.`,
      ]),
    );
    const { core, agent, folder, documents } = await harbour(files);
    const first = (await agent.callTool({ name: "list_minds", arguments: {} }))
      .structuredContent as Listed;
    const entry = first.folders.find((each) => each.id === folder.id);
    expect(entry?.documentList).toHaveLength(50);
    expect(entry?.documentsAfter).toBe(`fd:${folder.id}|50`);
    const moved = entry?.documentList[0]?.id ?? "";
    await core.assignDocumentGroup(moved, null);
    const [arrived] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "Anchorage.md", "# Anchorage\n\nAt sea."),
    ]);
    if (!arrived) throw new Error("The Document wasn't read.");
    await core.assignDocumentGroup(arrived.id, folder.id);

    const next = (
      await agent.callTool({ name: "list_minds", arguments: { after: entry?.documentsAfter } })
    ).structuredContent as Listed;
    const rest = next.folders.find((each) => each.id === folder.id);
    expect(rest?.documents).toBe(55);
    expect(rest?.documentsAfter).toBeUndefined();
    expect(next.left).toBe("That is the last of this Folder’s Documents.");
    const named = [...(entry?.documentList ?? []), ...(rest?.documentList ?? [])].map(
      (each) => each.id,
    );
    expect(new Set(named).size).toBe(named.length);
    expect(named.sort()).toEqual([...documents.map((each) => each.id), arrived.id].sort());
    expect(rest?.documentList.map((each) => each.id)).not.toContain(moved);

    const unknown = await agent.callTool({
      name: "list_minds",
      arguments: { after: `fd:${folder.id}|60` },
    });
    expect(unknown.isError).toBe(true);
    expect(resultText(unknown)).toContain("call list_minds without after");
    await agent.close();
  });
});
