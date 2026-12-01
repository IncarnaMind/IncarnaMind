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
import { turnOnEmbeddings } from "../helpers/embedding";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Searched {
  passages: {
    passageId: string;
    documentId: string;
    document: string;
    location?: string | null;
    text: string;
    more?: number;
  }[];
  page: number;
  more: boolean;
  nextFrom?: number;
  matched?: { passages: number; documents: number };
  unmatched?: string[];
  note?: string;
  left?: string;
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

/**
 * Notes on crossings, one Passage saying ferry four times and three once each, and six Pier logs
 * saying it twice in one Passage, all as long.
 */
const crossing = () => {
  const dense = "the ferry, the night ferry and the cargo ferry waited for the ferry pilot";
  const notes = [
    "# Crossing notes",
    "",
    ...Array.from({ length: 34 }, (_, index) =>
      index === 0
        ? `${FILLER} On day 1 ${dense}. ${FILLER}`
        : index % 10 === 0
          ? `${FILLER} On day ${index + 1} a ferry came. ${FILLER} ${FILLER}`
          : `${FILLER} ${FILLER} ${FILLER}`,
    ).flatMap((paragraph) => [paragraph, ""]),
  ].join("\n");
  const pier = (index: number) =>
    [
      `# Pier log ${index}`,
      "",
      ...Array.from({ length: 6 }, (_, at) =>
        at === 0
          ? `${FILLER} On day ${index} the ferry and the ferry pilot ran late. ${FILLER}`
          : `${FILLER} ${FILLER} ${FILLER}`,
      ).flatMap((paragraph) => [paragraph, ""]),
    ].join("\n");
  return {
    "Crossing notes.md": notes,
    ...Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [`Pier log ${index + 1}.md`, pier(index + 1)]),
    ),
  };
};

/** `files` in the Folder "Harbour", shared with Claude Code with an empty Folder; `outside` in none. */
async function harbour(
  files: Record<string, string>,
  outside: Record<string, string> = {},
  { embeddings = false } = {},
) {
  const { core } = await startAgentsCore(replyingModel());
  if (embeddings) await turnOnEmbeddings(core);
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

/** A search's results: each Document's Passages, one after another, as one result. */
const resultsOf = (passages: Searched["passages"]) =>
  passages.reduce<Searched["passages"][]>((results, passage) => {
    const last = results.at(-1);
    if (last?.[0]?.documentId === passage.documentId) last.push(passage);
    else results.push([passage]);
    return results;
  }, []);

/** The Passages of a Document in its order, read from its start. */
async function readOrder(agent: Agent, documentId: string) {
  const ids: string[] = [];
  let from: string | null | undefined;
  do {
    const result = await agent.callTool({
      name: "read_passages",
      arguments: from ? { from } : { documentId },
    });
    expect(result.isError, resultText(result)).toBeFalsy();
    const out = result.structuredContent as {
      passages: { passageId: string }[];
      next: string | null;
    };
    ids.push(...out.passages.map((each) => each.passageId));
    from = out.next;
  } while (from);
  return ids;
}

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
  // protects=a search over more Documents than a page gives a result for each Document, up to three of its Passages and how many more matched, pages on past the fifth with none repeated, says on every page what it matched, and answers a page past the last in plain words; fails_when=one Document's Passages fill the pages, a matched Passage is neither shown nor counted, the pages stop at five or repeat a Document, or a page past the end is a validation error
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
    expect(pages.every((page) => resultsOf(page.passages).length <= 5)).toBe(true);
    const results = pages.flatMap((page) => resultsOf(page.passages));
    expect(results.map((each) => each[0]?.documentId).sort()).toEqual(
      documents.map((each) => each.id).sort(),
    );
    const matched = pages[0]?.matched;
    expect(pages.every((page) => JSON.stringify(page.matched) === JSON.stringify(matched))).toBe(
      true,
    );
    expect(matched?.documents).toBe(27);
    const passages = results.flat();
    expect(new Set(passages.map((each) => each.passageId)).size).toBe(passages.length);
    expect(passages.reduce((sum, each) => sum + 1 + (each.more ?? 0), 0)).toBe(matched?.passages);
    const longest = results.find((each) => each[0]?.document === "Harbour log 01") ?? [];
    expect(longest).toHaveLength(3);
    expect(longest.slice(0, -1).every((each) => each.more === undefined)).toBe(true);
    expect(longest.at(-1)?.more).toBeGreaterThan(3);
    expect(pages.at(-1)?.more).toBe(false);

    const past = await search(agent, { query: "ferry", folderIds: [folder.id], page: 9 });
    expect(past.out.passages).toEqual([]);
    expect(past.out.more).toBe(false);
    expect(past.out.note).toBe("Page 9 is past the last page of results, page 6.");
    await agent.close();
  });

  // protects=a Document's result shows the Passages that match best, as a search inside it alone ranks them, in the Document's order, and counts the rest it matched (#3989); fails_when=a result shows its Document's first matching Passages rather than its best, shows them out of the Document's order, or counts a shown one again as more
  it("shows a Document's best Passages in its result, in the Document's order", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    for (let index = 1; index <= 6; index += 1) {
      await writeSourceFile(
        source,
        `Pier log ${index}.md`,
        written(`Pier log ${index}`, 6, [index - 1], "ferry"),
      );
    }
    const pier = await linkWithoutFolderAndProcess(core, source);
    const dense = "the ferry, the night ferry and the cargo ferry waited for the ferry pilot";
    const report = [
      "# Ferry report",
      "",
      ...Array.from({ length: 40 }, (_, index) =>
        index === 1 || index === 9
          ? `${FILLER} On day ${index + 1} the ferry ran late. ${FILLER}`
          : index === 28 || index === 29 || index === 31
            ? `${FILLER} On day ${index + 1} ${dense}. ${FILLER}`
            : `${FILLER} ${FILLER} ${FILLER}`,
      ).flatMap((paragraph) => [paragraph, ""]),
    ].join("\n");
    const reports = await createSourceFolder();
    await writeSourceFile(reports, "Ferry report.md", report);
    const [reportDocument] = await linkWithoutFolderAndProcess(core, reports);
    if (!reportDocument) throw new Error("Ferry report missing");
    const harbourFolder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const reportFolder = await core.createLibraryGroup({ name: "Reports", description: "" });
    for (const each of pier) await core.assignDocumentGroup(each.id, harbourFolder.id);
    await core.assignDocumentGroup(reportDocument.id, reportFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [harbourFolder.id, reportFolder.id],
    });
    const agent = await connectLegacyAgent(launch);

    const inside = await everyPage(agent, { query: "ferry", folderIds: [reportFolder.id] });
    const ranked = inside.flatMap((page) => page.passages).map((each) => each.passageId);
    expect(ranked.length).toBeGreaterThan(4);
    const order = await readOrder(agent, reportDocument.id);
    const firstMatching = order.filter((id) => ranked.includes(id)).slice(0, 3);
    const best = ranked.slice(0, 3);
    expect(firstMatching).not.toEqual(
      [...best].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );

    const { out } = await search(agent, {
      query: "ferry",
      folderIds: [harbourFolder.id, reportFolder.id],
    });
    const shown = resultsOf(out.passages).find((each) => each[0]?.document === "Ferry report");
    expect(shown?.map((each) => each.passageId)).toEqual(
      [...best].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );
    expect(shown?.slice(0, -1).every((each) => each.more === undefined)).toBe(true);
    expect(shown?.at(-1)?.more).toBe(ranked.length - 3);
    await agent.close();
  });

  // protects=a Document's further Passages join its result only when they rank before the first Document the page leaves out, so a page grows only by Passages that match about as well (#3989); fails_when=a result shows a Document's further Passages that rank below a Document left off the page
  it("shows a Document's further Passages only when they rank before a Document left out", async () => {
    const { agent, folder } = await harbour(crossing());
    const { out } = await search(agent, { query: "ferry", folderIds: [folder.id] });
    const results = resultsOf(out.passages);
    expect(results.length).toBe(5);
    const shown = results[0] ?? [];
    expect(shown[0]?.document).toBe("Crossing notes");
    expect(shown.every((each) => each.text.includes("cargo ferry"))).toBe(true);
    expect(shown.at(-1)?.more).toBeGreaterThan(0);
    await agent.close();
  });

  // protects=with embeddings on, hybrid search's order still gives each Document once, with at most three of its Passages, each further one holding a word of the query and ranked before the first Document left out (#3989); fails_when=a page by hybrid search repeats a Document or a Passage, shows more than three of one Document's Passages, or shows a further Passage the keyword index didn't match or hybrid search ranks after a Document left off the page
  it("gives each Document once with embeddings on", async () => {
    const { agent, folder } = await harbour(crossing(), {}, { embeddings: true });
    const pages = await everyPage(agent, { query: "ferry", folderIds: [folder.id] });
    const results = pages.flatMap((page) => resultsOf(page.passages));
    expect(results.map((each) => each[0]?.document).sort()).toEqual(
      [
        "Crossing notes",
        ...Array.from({ length: 6 }, (_, index) => `Pier log ${index + 1}`),
      ].sort(),
    );
    const ids = results.flat().map((each) => each.passageId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(results.every((each) => each.length <= 3)).toBe(true);
    const notes = results.find((each) => each[0]?.document === "Crossing notes") ?? [];
    expect(notes.every((each) => each.text.includes("cargo ferry"))).toBe(true);
    expect(
      results.every((each) => each.slice(1).every((passage) => /ferry/i.test(passage.text))),
    ).toBe(true);
    await agent.close();
  });

  // protects=a page too big for what the AI program keeps whole gives fewer Documents, each with all the Passages its result shows, before it cuts one Document's Passages, and says from where the rest goes on, every Document given once (#3989); fails_when=a page cuts a Document's Passages while it still gives several Documents, or a Document is left out or given twice across the pages
  it("gives fewer Documents on a page before it cuts one Document's Passages", async () => {
    const line = (index: number, mine: string) =>
      `${mine}矿第${index + 1}号采区的记录显示，这一周的产量比上一周多了一些，运输车辆按时进出，仓库里的${mine}样品已经分类保存，检验员逐一核对了编号和重量，没有发现差错。`;
    // The last two say it once: the first five's Passages all rank before them.
    const files = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [
        `石英采区报告${index + 1}.md`,
        [
          `# 石英采区报告${index + 1}`,
          "",
          ...Array.from({ length: 30 }, (_, at) =>
            line(at, index < 5 || at === 0 ? "石英" : "长石"),
          ),
        ].join("\n\n"),
      ]),
    );
    const { agent, folder } = await harbour(files);
    const pages: Searched[] = [];
    let from: number | undefined;
    do {
      const { out } = await search(agent, {
        query: "石英",
        folderIds: [folder.id],
        ...(from !== undefined && { from }),
      });
      pages.push(out);
      from = out.nextFrom;
    } while (from !== undefined && pages.length < 10);
    const first = pages[0];
    const firstResults = resultsOf(first?.passages ?? []);
    expect(firstResults.length).toBeGreaterThan(0);
    expect(firstResults.length).toBeLessThan(5);
    expect(firstResults.every((each) => each.length === 3)).toBe(true);
    expect(first?.nextFrom).toBe(firstResults.length);
    expect(first?.left).toContain(`from ${firstResults.length}`);
    const results = pages.flatMap((page) => resultsOf(page.passages));
    expect(results.map((each) => each[0]?.document).sort()).toEqual(
      Object.keys(files)
        .map((name) => name.replace(/\.md$/, ""))
        .sort(),
    );
    const passages = results.flat();
    expect(passages.reduce((sum, each) => sum + 1 + (each.more ?? 0), 0)).toBe(
      first?.matched?.passages,
    );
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

  // protects=a search inside a few Documents gives their matching Passages best first across the Documents, one Document's best before another's and its weakest after it (#3989); fails_when=the Passages come grouped by Document rather than ranked
  it("ranks the Passages inside a few Documents across them, best first", async () => {
    const paragraphs = (at: Record<number, string>) =>
      Array.from({ length: 20 }, (_, index) => at[index] ?? `${FILLER} ${FILLER} ${FILLER}`)
        .flatMap((paragraph) => [paragraph, ""])
        .join("\n");
    const { agent, folder } = await harbour({
      "Ferry notes.md": `# Ferry notes\n\n${paragraphs({
        0: `${FILLER} The ferry, the night ferry, the cargo ferry and the island ferry sailed. ${FILLER}`,
        19: `${FILLER} A ferry was mentioned once. ${FILLER}`,
      })}`,
      "Quay notes.md": `# Quay notes\n\n${paragraphs({
        10: `${FILLER} The ferry and the night ferry tied up. ${FILLER}`,
      })}`,
    });
    const pages = await everyPage(agent, { query: "ferry", folderIds: [folder.id] });
    const told = pages.flatMap((page) => page.passages).map((each) => each.document);
    expect(told[0]).toBe("Ferry notes");
    expect(told.at(-1)).toBe("Ferry notes");
    expect(told.slice(1, -1)).toContain("Quay notes");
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

describe("where a phrase search says a sentence is (#3989)", () => {
  // protects=a phrase search gives a sentence the Location it is at, as search and cite give it, though its Passage begins under the heading before; fails_when=the sentence is placed at its Passage's first heading
  it("places a sentence under the heading it is under, not its Passage's first", async () => {
    const sections = Array.from({ length: 12 }, (_, index) =>
      index === 11
        ? "## Section 12\n\nThe tide gauge at Wrenfield read four metres on the last day."
        : `## Section ${index + 1}\n\n${FILLER} ${FILLER}\n\n${FILLER} ${FILLER}`,
    );
    const { agent, folder } = await harbour({
      "Gauge log.md": ["# Gauge log", ...sections].join("\n\n"),
      "Pier log.md": written("Pier log", 4, [1], "ferry"),
    });
    const result = await agent.callTool({
      name: "search",
      arguments: { phrases: ["tide gauge at Wrenfield"], folderIds: [folder.id] },
    });
    expect(result.isError, resultText(result)).toBeFalsy();
    const out = result.structuredContent as {
      documents: { sentences?: { quote: string; location?: string }[] }[];
    };
    const sentence = out.documents[0]?.sentences?.[0];
    expect(sentence?.quote).toContain("tide gauge at Wrenfield");
    const { out: searched } = await search(agent, {
      query: "tide gauge Wrenfield",
      folderIds: [folder.id],
    });
    const plain = searched.passages.find((each) => each.document === "Gauge log");
    expect(plain?.location).toBe("§ Section 12");
    expect(sentence?.location).toBe("§ Section 12");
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
