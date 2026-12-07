/**
 * Searching a large Library through the Tools Claude Code calls (#3989): a search says what it
 * matched and never ends silently, gives a result for each Document when it chooses among many,
 * and a result for each Passage inside a few; a phrase search finds through the keyword index
 * what reading every Document would; and every Document name in a Folder can be listed, page by
 * page.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, type Embedder } from "../../src/core";
import { SPLIT_CHECK_MAX_DOCS } from "../../src/core/documents/allTermsCheck";
import { buildPassages } from "../../src/core/documents/passages";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolderAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { turnOnEmbeddings } from "../helpers/embedding";
import { replyingModel } from "../helpers/models";
import { xlsxOf } from "../helpers/office";
import { plainDeck } from "../helpers/pptx";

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
  { embeddings = false, embedder }: { embeddings?: boolean; embedder?: Embedder } = {},
) {
  const { core } = await startAgentsCore(replyingModel(), embedder ? { embedder } : {});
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
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id, empty.id],
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent, pairing, folder, empty, documents };
}

/** The fake embedding model, which holds a text naming `words` until it is let go. */
function holdingEmbedder(words: string) {
  const fake = createFakeEmbedder();
  let asked = () => {};
  const reached = new Promise<void>((resolve) => {
    asked = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const embedder: Embedder = {
    ...fake,
    async embed(text) {
      if (text.includes(words)) {
        asked();
        await released;
      }
      return fake.embed(text);
    },
  };
  return { embedder, reached, release };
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
async function readWhole(agent: Agent, documentId: string) {
  const passages: { passageId: string; text: string }[] = [];
  let from: string | null | undefined;
  do {
    const result = await agent.callTool({
      name: "read_passages",
      arguments: from ? { from } : { documentId },
    });
    expect(result.isError, resultText(result)).toBeFalsy();
    const out = result.structuredContent as {
      passages: { passageId: string; text: string }[];
      next: string | null;
    };
    passages.push(...out.passages);
    from = out.next;
  } while (from);
  return passages;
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
  // protects=a search over more Documents than a page gives a result for each Document, up to two of its Passages and how many more matched, pages on past the fifth with none repeated, says on every page what it matched, and answers a page past the last in plain words; fails_when=one Document's Passages fill the pages, a matched Passage is neither shown nor counted, the pages stop at five or repeat a Document, or a page past the end is a validation error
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
    expect(longest).toHaveLength(2);
    expect(longest.slice(0, -1).every((each) => each.more === undefined)).toBe(true);
    expect(longest.at(-1)?.more).toBeGreaterThan(2);
    expect(pages.at(-1)?.more).toBe(false);

    const past = await search(agent, { query: "ferry", folderIds: [folder.id], page: 9 });
    expect(past.out.passages).toEqual([]);
    expect(past.out.more).toBe(false);
    expect(past.out.note).toBe("Page 9 is past the last page of results, page 6.");
    const pastFrom = await search(agent, { query: "ferry", folderIds: [folder.id], from: 40 });
    expect(pastFrom.out.passages).toEqual([]);
    expect(pastFrom.out.note).toBe(
      "There is nothing from 40: this search has 27 results, numbered from 0.",
    );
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
    expect(ranked.length).toBeGreaterThanOrEqual(4);
    const order = (await readWhole(agent, reportDocument.id)).map((each) => each.passageId);
    const firstMatching = order.filter((id) => ranked.includes(id)).slice(0, 2);
    const best = ranked.slice(0, 2);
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
    expect(shown?.at(-1)?.more).toBe(ranked.length - 2);
    await agent.close();
  });

  // protects=with embeddings on, hybrid search's order still gives each Document once, with at most two of its Passages, each further one holding a word of the query (#3989); fails_when=a page by hybrid search repeats a Document or a Passage, shows more than two of one Document's Passages, or shows a further Passage the keyword index didn't match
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
    expect(results.every((each) => each.length <= 2)).toBe(true);
    expect(
      results.every((each) => each.slice(1).every((passage) => /ferry/i.test(passage.text))),
    ).toBe(true);
    await agent.close();
  });

  // protects=with embeddings on, a Document's `more` counts its Passages holding a word of the query that its result doesn't show, a Passage shown for its meaning alone counted for nothing and one hybrid search ranks first that holds a word counted as shown, and read_passages with its documentId reads them; over all the pages these add up to what the search matched (#3989); fails_when=a Passage holding no word of the query is subtracted from the count, so a matching Passage is neither shown nor counted, or a shown Passage holding one is counted again as more
  it("counts as more only Passages holding a word of the query, with embeddings on", async () => {
    const blades = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [
        `Blade ${String(index + 1).padStart(2, "0")}.md`,
        `# Blade ${index + 1}\n\nThe quillon, the quillon guard and the quillon block of blade ${index + 1} were polished.`,
      ]),
    );
    // A long Document whose first Passage hybrid search finds by its meaning: in Target it holds
    // no word of the query, in Hilt one, below the Passages keyword search ranks best.
    const long = (title: string, opening: string, sentence: string) =>
      [
        `# ${title}`,
        "",
        `${Array.from({ length: 200 }, () => "quillon7").join(" ")}${opening}`,
        ...Array.from({ length: 4 }, (_, part) => [
          "",
          `## Part ${part + 1}`,
          "",
          ...Array.from({ length: 12 }, (_, at) =>
            at === 6 ? `${FILLER} ${sentence} ${FILLER}` : `${FILLER} ${FILLER} ${FILLER}`,
          ).flatMap((paragraph) => [paragraph, ""]),
        ]).flat(),
      ].join("\n");
    const { agent, folder } = await harbour(
      {
        ...blades,
        "Target.md": long("Target", "", "Under TGSk the quillon count rose."),
        "Hilt.md": long(
          "Hilt",
          " The quillon was bent.",
          "The quillon, the quillon guard and the quillon block were oiled.",
        ),
      },
      {},
      { embeddings: true },
    );
    const pages = await everyPage(agent, { query: "quillon", folderIds: [folder.id] });
    const results = pages.flatMap((page) => resultsOf(page.passages));
    expect(results).toHaveLength(62);
    const holds = (text: string) => /\bquillon\b/i.test(text);
    let counted = 0;
    for (const result of results) {
      // A whole read leaves out what each Passage repeats of the one before: search counts match it.
      const holding = new Set<string>();
      for (const { passageId, text } of await readWhole(agent, result[0]?.documentId ?? "")) {
        if (holds(text)) holding.add(passageId);
      }
      const shown = result.filter((each) => holding.has(each.passageId)).length;
      const more = result.at(-1)?.more ?? 0;
      expect(shown + more, result[0]?.document).toBe(holding.size);
      counted += shown + more;
    }
    expect(counted).toBe(pages[0]?.matched?.passages);
    const shownTarget = results.find((each) => each[0]?.document === "Target") ?? [];
    expect(shownTarget.some((each) => !holds(each.text))).toBe(true);
    expect(shownTarget.at(-1)?.more).toBeGreaterThan(0);
    await agent.close();
  });

  // protects=a Folder un-shared while a search waits for its query's meaning is neither searched nor counted: what the search matched and the words nothing holds are told as the agent reaches now (#3989); fails_when=the counts are taken with the share as it was when the search began
  it("counts only what the agent still reaches once the query's meaning is ready", async () => {
    const held = holdingEmbedder("quillon pauldron");
    const { core, agent, pairing, folder } = await harbour(
      Object.fromEntries(
        Array.from({ length: 6 }, (_, index) => [
          `Blade ${index + 1}.md`,
          `# Blade ${index + 1}\n\nThe quillon of blade ${index + 1} was polished.`,
        ]),
      ),
      {},
      { embeddings: true, embedder: held.embedder },
    );
    const armoury = await core.createLibraryGroup({ name: "Armoury", description: "" });
    const [plate] = await addAndProcess(core, [
      await writeSourceFile(
        await createSourceFolder(),
        "Plate.md",
        "# Plate\n\nThe quillon and the pauldron were cleaned.",
      ),
    ]);
    if (!plate) throw new Error("The Document wasn't read.");
    await core.assignDocumentGroup(plate.id, armoury.id);
    await core.updateAgent(pairing.id, { folderIds: [folder.id, armoury.id] });

    const pending = search(agent, { query: "quillon pauldron" });
    await held.reached;
    await core.updateAgent(pairing.id, { folderIds: [folder.id] });
    held.release();
    const { out, text } = await pending;
    expect(out.matched).toEqual({ passages: 6, documents: 6 });
    expect(out.unmatched).toEqual(["pauldron"]);
    expect(text).not.toContain("Plate");
    await agent.close();
  });

  // protects=a page too big for what the AI program keeps whole gives fewer Documents, each with all the Passages its result shows, before it cuts one Document's Passages, and says from where the rest goes on, every Document given once (#3989); fails_when=a page cuts a Document's Passages while it still gives several Documents, or a Document is left out or given twice across the pages
  it("gives fewer Documents on a page before it cuts one Document's Passages", async () => {
    const line = (index: number) =>
      `รายงานท่าเรือหมายเลข ${index + 1} บันทึกว่าเรือข้ามฟากแล่นตรงเวลาทุกวันและเจ้าหน้าที่ท่าเรือตรวจสอบรายการสินค้าและจำนวนผู้โดยสารครบถ้วนทุกรอบการเดินเรือโดยไม่มีข้อผิดพลาดในสมุดบันทึกประจำสัปดาห์ของสำนักงานท่าเรือ`;
    const files = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [
        `รายงานท่าเรือ${index + 1}.md`,
        [`# รายงานท่าเรือ${index + 1}`, "", ...Array.from({ length: 24 }, (_, at) => line(at))].join(
          "\n\n",
        ),
      ]),
    );
    const { agent, folder } = await harbour(files);
    const pages: Searched[] = [];
    let from: number | undefined;
    do {
      const { out } = await search(agent, {
        query: "รายงานท่าเรือ",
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
    expect(firstResults.every((each) => each.length === 2)).toBe(true);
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

  // protects=a sentence a Passage repeats of the one before (because Passages overlap) is counted once in matched and a result's more, and never shown twice across adjacent Passages of a Document (#3989); fails_when=a sentence in the overlap between Passage p and Passage p+1 counts as two Passages in matched/more or appears in two results for the same Document
  it("counts and shows an overlapping sentence once in search results", async () => {
    const overlapSentence =
      "The foghorn, the pier foghorn and the north foghorn sounded three times at dawn.";
    const laterSentence = "A single foghorn sounded at dusk near the south jetty.";
    // Place overlapSentence inside the overlap between two consecutive Passages.
    let overlapIndex = -1;
    let overlapPara = -1;
    let body = "";
    const adjacentSentence = "The south mole foghorn sounded once at midnight.";
    const makeFoghorn = (at: number, extraAt?: number) =>
      [
        "# Foghorn log",
        "",
        ...Array.from({ length: 30 }, (_, i) =>
          i === at
            ? `${FILLER} ${overlapSentence} ${FILLER}`
            : i === extraAt
              ? `${FILLER} Paragraph ${i + 1}: ${adjacentSentence} ${FILLER}`
              : i === 29
                ? `${FILLER} Paragraph ${i + 1}: ${laterSentence} ${FILLER}`
                : `${FILLER} Paragraph ${i + 1}. ${FILLER} ${FILLER}`,
        ).flatMap((p) => [p, ""]),
      ].join("\n");
    for (let at = 4; at < 25; at += 1) {
      const candidate = makeFoghorn(at);
      const built = buildPassages([{ page: null, text: candidate }]);
      const pair = built.findIndex(
        (each, i) =>
          each.text.includes(overlapSentence) &&
          (built[i + 1]?.text.includes(overlapSentence) ?? false) &&
          !(built[i + 1]?.text.includes(laterSentence) ?? false),
      );
      if (pair >= 0) {
        overlapIndex = pair;
        overlapPara = at;
        body = candidate;
        break;
      }
    }
    expect(overlapIndex).toBeGreaterThanOrEqual(0);

    // Also test the case where Passage p+1 holds its OWN weaker match right after the overlap!
    const bothBody = (() => {
      const built = buildPassages([{ page: null, text: body }]);
      const p0 = built[overlapIndex]?.text ?? "";
      const p1 = built[overlapIndex + 1]?.text ?? "";
      // Find a paragraph number that appears in p1's own text (not in p0).
      let extraAt = -1;
      for (let i = overlapPara + 1; i < 29; i += 1) {
        const tag = `Paragraph ${i + 1}.`;
        if (p1.includes(tag) && !p0.includes(tag)) {
          extraAt = i;
          break;
        }
      }
      expect(extraAt).toBeGreaterThan(overlapPara);
      return makeFoghorn(overlapPara, extraAt);
    })();
    expect(bothBody).not.toBe(body);

    const { core, agent, folder } = await harbour({
      "Foghorn single.md": body,
      "Foghorn adjacent.md": bothBody,
      ...Object.fromEntries(
        Array.from({ length: 5 }, (_, i) => [`Quiet ${i + 1}.md`, `# Quiet ${i + 1}\n\n${FILLER}`]),
      ),
    });

    // 1. Over > 5 Documents (byDocument = true):
    const across = await search(agent, { query: "foghorn", folderIds: [folder.id] });
    const singleResult = resultsOf(across.out.passages).find(
      (each) => each[0]?.document === "Foghorn single",
    );
    const adjacentResult = resultsOf(across.out.passages).find(
      (each) => each[0]?.document === "Foghorn adjacent",
    );
    // "Foghorn single" has 2 genuine matches (overlapSentence once in p, laterSentence once at end):
    // NOT 3 (p, p+1 overlap duplicate, end)!
    const singleWhole = await readWhole(agent, singleResult?.[0]?.documentId ?? "");
    const singleExpected = singleWhole.filter((each) => /foghorn/i.test(each.text)).length;
    expect(singleExpected).toBe(2);
    expect(singleResult).toHaveLength(2);
    expect(singleResult?.at(-1)?.more).toBeUndefined();
    expect(singleResult?.filter((each) => each.text.includes(overlapSentence))).toHaveLength(1);

    // "Foghorn adjacent" has 3 genuine matches (p has overlapSentence, p+1 has laterSentence, end has laterSentence).
    // Even though p+1 repeats the denser overlapSentence (3x "foghorn") from p, p+1's result must
    // NOT repeat overlapSentence — it must show its own sentence!
    const adjacentWhole = await readWhole(agent, adjacentResult?.[0]?.documentId ?? "");
    const adjacentExpected = adjacentWhole.filter((each) => /foghorn/i.test(each.text)).length;
    expect(adjacentExpected).toBe(3);
    expect((adjacentResult?.length ?? 0) + (adjacentResult?.at(-1)?.more ?? 0)).toBe(
      adjacentExpected,
    );
    expect(adjacentResult?.filter((each) => each.text.includes(overlapSentence))).toHaveLength(1);
    expect(across.out.matched).toEqual({
      passages: singleExpected + adjacentExpected,
      documents: 2,
    });

    // 2. Inside 1 Document (byDocument = false): searching Foghorn single alone returns 2 Passages, not 3,
    // and searching Foghorn adjacent alone returns p+1 with its own sentence rather than the repeated overlap sentence!
    const solo = await core.createLibraryGroup({ name: "Solo", description: "" });
    const soloAdjacent = await core.createLibraryGroup({ name: "Solo adjacent", description: "" });
    const singleId = singleResult?.[0]?.documentId ?? "";
    const adjacentId = adjacentResult?.[0]?.documentId ?? "";
    await core.assignDocumentGroup(singleId, solo.id);
    await core.assignDocumentGroup(adjacentId, soloAdjacent.id);
    const pairings = (await core.getAgents()).pairings;
    if (pairings[0]) {
      await core.updateAgent(pairings[0].id, {
        folderIds: [folder.id, solo.id, soloAdjacent.id],
      });
    }
    const inside = await everyPage(agent, { query: "foghorn", folderIds: [solo.id] });
    const insidePassages = inside.flatMap((page) => page.passages);
    expect(insidePassages).toHaveLength(2);
    expect(inside[0]?.matched).toEqual({ passages: 2, documents: 1 });
    expect(insidePassages.filter((each) => each.text.includes(overlapSentence))).toHaveLength(1);

    const adjacentPassageId = adjacentWhole.find((each) =>
      each.text.includes(adjacentSentence),
    )?.passageId;
    expect(adjacentPassageId).toBeDefined();
    const insideAdjacent = await everyPage(agent, {
      query: "foghorn",
      folderIds: [soloAdjacent.id],
    });
    const adjacentHits = insideAdjacent.flatMap((page) => page.passages);
    expect(adjacentHits).toHaveLength(3);
    const adjacentHit = adjacentHits.find((each) => each.passageId === adjacentPassageId);
    expect(adjacentHit?.text).toContain(adjacentSentence);
    expect(adjacentHit?.text).not.toContain(overlapSentence);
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

  // protects=a search word only a heading holds places its result under that heading (#3989); fails_when=the result is placed at the section before the heading, where its Passage begins
  it("places a result under the heading that alone holds the word", async () => {
    const { agent, folder } = await harbour({
      "Port book.md": [
        "# Port book",
        "## Moorings",
        "The moorings were laid in spring by the harbour crew from the north quay.",
        "## Wharf repairs",
        "The east berth was rebuilt with new timber piles over the winter months.",
      ].join("\n\n"),
      "Pier log.md": written("Pier log", 4, [1], "ferry"),
    });
    const { out } = await search(agent, { query: "wharf", folderIds: [folder.id] });
    expect(out.passages.map((each) => [each.document, each.location])).toEqual([
      ["Port book", "§ Wharf repairs"],
    ]);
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

describe("finding figures, workbooks, decks, and honest weak-match notes (#3989)", () => {
  // protects=distinct-word Document ranking and figure-Passage promotion surface English and Chinese figures, workbook cells, and deck slides on page 1 despite near-duplicate Document names and competing prose summaries (including Q4 labels); fails_when=prose summaries or near-duplicate names bury the figure Passage, workbook cell, or deck slide past page 1
  it("finds English and Chinese figures, workbook cells, and deck slides on page 1 amid near-duplicates", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const folder = await core.createLibraryGroup({ name: "Operations", description: "" });
    const dir = await createSourceFolder();
    const paths: string[] = [];

    for (let i = 0; i < 18; i += 1) {
      const name = `Wrenfield Quarterly Operating Report 2025 - District ${String(i + 1).padStart(2, "0")}.md`;
      const body = [
        `# ${name.replace(/\.md$/, "")}`,
        ...Array.from(
          { length: 6 },
          (_, s) =>
            `## Section ${s + 1}\n\nWrenfield quarterly operating report 2025 reviews Wrenfield operating margin and regional budget discipline. ${FILLER}`,
        ),
      ].join("\n\n");
      paths.push(await writeSourceFile(dir, name, body));
    }

    const enFigure = [
      "# Wrenfield Quarterly Operating Report 2025 - Sector E",
      ...Array.from({ length: 14 }, (_, s) => {
        if (s === 0 || s === 2 || s === 4) {
          return `## Summary ${s + 1}\n\nWrenfield Quarterly Operating Report 2025 reviews Wrenfield operating performance. Bridge toll rebate credit reconciliation finished in Q4. Bridge toll rebate credit policy stayed unchanged. ${FILLER}`;
        }
        if (s === 10) {
          return `## Financial Table\n\n| Metric | Value |\n| --- | --- |\n| Bridge toll rebate credit | $385,000 |\n\n${FILLER}`;
        }
        return `## Section ${s + 1}\n\n${FILLER} ${FILLER}`;
      }),
    ].join("\n\n");
    paths.push(
      await writeSourceFile(
        dir,
        "Wrenfield Quarterly Operating Report 2025 - Sector E.md",
        enFigure,
      ),
    );

    const zhFigure = [
      "# 华东港务 2025 运营报告 - 东区",
      ...Array.from({ length: 14 }, (_, s) => {
        if (s === 0 || s === 2 || s === 4) {
          return `## 运营摘要 ${s + 1}\n\n华东港务 2025 运营报告汇总了东区泊位岸电补贴核对进度。东区泊位岸电补贴审批流程在第3节说明。${FILLER}`;
        }
        if (s === 10) {
          return `## 财务指标明细\n\n| 指标名称 | 数值 |\n| --- | --- |\n| 东区泊位岸电补贴 | 362万元 |\n\n${FILLER}`;
        }
        return `## 章节 ${s + 1}\n\n${FILLER} ${FILLER}`;
      }),
    ].join("\n\n");
    paths.push(await writeSourceFile(dir, "华东港务 2025 运营报告 - 东区.md", zhFigure));

    const xlsxPath = join(dir, "Wrenfield Budget Sheet 2025.xlsx");
    await writeFile(
      xlsxPath,
      xlsxOf([
        {
          name: "Summary",
          rows: [
            ["Category", "2025 Budget"],
            ["Regional Bus Operations", 14200000],
            ["Trolleybus overhead wire repair", "$2,480,000"],
          ],
        },
      ]),
    );
    paths.push(xlsxPath);

    const pptxPath = join(dir, "Wrenfield Operations Deck 2025.pptx");
    await writeFile(
      pptxPath,
      plainDeck([
        {
          title: "Wrenfield Operations Deck 2025",
          lines: ["Wrenfield quarterly operating review and 2025 performance highlights."],
        },
        {
          title: "Key Technical Metric",
          lines: ["Automated wash bay water recycling achieved 84 percent recovery."],
        },
      ]),
    );
    paths.push(pptxPath);

    const docs = await addAndProcess(core, paths);
    for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    const enRes = await search(agent, {
      query: "Wrenfield operating report 2025 bridge toll rebate credit",
    });
    expect(enRes.out.passages.some((p) => p.text.includes("$385,000"))).toBe(true);

    const zhRes = await search(agent, {
      query: "华东港务 2025 运营报告 东区泊位岸电补贴",
    });
    expect(zhRes.out.passages.some((p) => p.text.includes("362万元"))).toBe(true);

    const sheetRes = await search(agent, {
      query: "Wrenfield Budget 2025 trolleybus overhead wire repair",
    });
    expect(sheetRes.out.passages.some((p) => p.text.includes("$2,480,000"))).toBe(true);

    const deckRes = await search(agent, {
      query: "Wrenfield Operations 2025 wash bay water recycling",
    });
    expect(deckRes.out.passages.some((p) => p.text.includes("84 percent"))).toBe(true);

    await agent.close();
  });

  // protects=a search with absent words or words split across Documents puts a factual note first naming the exact words, keeps partial results instead of hiding them behind a threshold, sets more:false on weak matches, and sets more:false once all full-match Documents have been shown (EN and zh-CN); fails_when=a weak match returns ordinary pages with more:true or hides partial results, or note is missing/late
  it("reports factual weak-match notes first with honest more in English and Chinese", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i += 1) {
      files[`Harbour full ${i + 1}.md`] =
        `# Harbour full ${i + 1}\n\nWrenfield harbour crane inspection passed in 2025.`;
    }
    for (let i = 0; i < 10; i += 1) {
      files[`Harbour partial ${i + 1}.md`] =
        `# Harbour partial ${i + 1}\n\nWrenfield harbour berth schedule for 2025.`;
    }
    files["Alpine note.md"] = "# Alpine note\n\nWrenfield alpine glaciology survey in 2025.";
    files["Beacon note.md"] = "# Beacon note\n\nWrenfield Fresnel lighthouse motor in 2025.";
    files["华东报告.md"] = "# 华东报告\n\n华东港务 2025 泊位运营总结。";
    files["太仓记录.md"] = "# 太仓记录\n\n华东港务 2025 激光雷达标定记录。";

    const { core, agent } = await harbour(files);

    // 1. Absent words: note first, names missing words, keeps partial results, and keeps `more: true` while more remain.
    const absentRaw = await agent.callTool({
      name: "search",
      arguments: { query: "Wrenfield zeppelin hangar 2025" },
    });
    const absentJson = JSON.parse(resultText(absentRaw)) as Searched;
    expect(Object.keys(absentJson)[0]).toBe("note");
    expect(absentJson.note).toContain("zeppelin");
    expect(absentJson.note).toContain("hangar");
    expect(absentJson.unmatched).toEqual(["zeppelin", "hangar"]);
    expect(absentJson.passages.length).toBeGreaterThan(0);
    expect(absentJson.more).toBe(true);

    // 2. Words held only in separate Documents: note first naming the words, partial results kept, `more` stays true while more remain.
    const splitRaw = await agent.callTool({
      name: "search",
      arguments: { query: "Wrenfield alpine glaciology Fresnel 2025" },
    });
    const splitJson = JSON.parse(resultText(splitRaw)) as Searched;
    expect(Object.keys(splitJson)[0]).toBe("note");
    expect(splitJson.note).toContain("alpine");
    expect(splitJson.note).toContain("fresnel");
    expect(splitJson.unmatched).toBeUndefined();
    expect(splitJson.passages.length).toBeGreaterThan(0);
    expect(splitJson.more).toBe(true);

    // 3. `more` goes false only when nothing is left (0 matches, or past the last matching Document).
    const noneRaw = await agent.callTool({
      name: "search",
      arguments: { query: "zeppelin hangar" },
    });
    const noneJson = JSON.parse(resultText(noneRaw)) as Searched;
    expect(Object.keys(noneJson)[0]).toBe("note");
    expect(noneJson.passages).toHaveLength(0);
    expect(noneJson.more).toBe(false);

    const lastPage = await search(agent, {
      query: "Wrenfield harbour crane inspection 2025",
      page: 5,
    });
    expect(lastPage.out.more).toBe(false);

    // 4. Simplified Chinese notes for absent and split-across-Documents queries.
    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhAbsentRaw = await agent.callTool({
      name: "search",
      arguments: { query: "华东港务 量子计算机 2025" },
    });
    const zhAbsent = JSON.parse(resultText(zhAbsentRaw)) as Searched;
    expect(Object.keys(zhAbsent)[0]).toBe("note");
    expect(zhAbsent.note).toContain("量子");
    expect(zhAbsent.passages.length).toBeGreaterThan(0);
    expect(zhAbsent.more).toBe(true);

    const zhSplitRaw = await agent.callTool({
      name: "search",
      arguments: { query: "华东港务 泊位 激光雷达 2025" },
    });
    const zhSplit = JSON.parse(resultText(zhSplitRaw)) as Searched;
    expect(Object.keys(zhSplit)[0]).toBe("note");
    expect(zhSplit.note).toContain("泊位");
    expect(zhSplit.note).toContain("激光");
    expect(zhSplit.passages.length).toBeGreaterThan(0);
    expect(zhSplit.more).toBe(true);

    await agent.close();
  });

  // protects=soft-deleted Documents in Recently deleted are never counted in matched.documents, named in results, or paged (#3989); fails_when=fts5vocab name counts include deleted Documents so matched.documents is inflated or more:true leads to an empty page 2
  it("never counts, names, or pages soft-deleted Documents in Recently deleted", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const open = await core.createLibraryGroup({ name: "Reports", description: "" });
    const dir = await createSourceFolder();
    const paths: string[] = [];
    for (let i = 1; i <= 6; i += 1) {
      paths.push(
        await writeSourceFile(
          dir,
          `Alpha report ${i}.md`,
          `# Alpha report ${i}\n\nAlpha report ${i} covers harbour operations in sector ${i}.`,
        ),
      );
    }
    for (let i = 1; i <= 3; i += 1) {
      paths.push(
        await writeSourceFile(
          dir,
          `Harbour log ${i}.md`,
          `# Harbour log ${i}\n\nDaily berth tally for pier ${i} with routine tide readings.`,
        ),
      );
    }
    const draftPaths: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      draftPaths.push(
        await writeSourceFile(
          dir,
          `Alpha draft ${i}.md`,
          `# Alpha draft ${i}\n\nSuperseded alpha notes for sector ${i}.`,
        ),
      );
    }
    const liveDocs = await addAndProcess(core, paths);
    const draftDocs = await addAndProcess(core, draftPaths);
    for (const doc of [...liveDocs, ...draftDocs]) {
      await core.assignDocumentGroup(doc.id, open.id);
    }
    for (const draft of draftDocs) {
      await core.deleteDocument(draft.id);
    }

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    const page1 = await search(agent, { query: "alpha report", page: 1 });
    expect(page1.out.matched?.documents).toBe(6);
    expect(new Set(page1.out.passages.map((p) => p.documentId)).size).toBe(5);
    expect(page1.out.passages.every((p) => !p.document.includes("draft"))).toBe(true);
    expect(page1.out.more).toBe(true);

    const page2 = await search(agent, { query: "alpha report", page: 2 });
    expect(page2.out.matched?.documents).toBe(6);
    expect(new Set(page2.out.passages.map((p) => p.documentId)).size).toBe(1);
    expect(page2.out.passages.every((p) => !p.document.includes("draft"))).toBe(true);
    expect(page2.out.more).toBe(false);

    await agent.close();
  });

  // protects=allOpenDocumentCount and PassageCatalog caches stay coherent when Documents are added, deleted, or moved behind a wall; fails_when=a stale cache returns a deleted/walled Document or misses a newly added Document
  it("invalidates search catalog and open-scope caches on Document add, delete, and wall changes", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const open = await core.createLibraryGroup({ name: "Open", description: "" });
    const dir = await createSourceFolder();
    const initial = await addAndProcess(core, [
      await writeSourceFile(dir, "Anchor.md", "# Anchor\n\nCopper anchor chain weighed 910 kg."),
    ]);
    for (const doc of initial) await core.assignDocumentGroup(doc.id, open.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    expect((await search(agent, { query: "copper anchor chain" })).out.passages).toHaveLength(1);
    expect((await search(agent, { query: "cobalt winch" })).out.passages).toHaveLength(0);

    // Add a new Document -> immediately visible.
    const [added] = await addAndProcess(core, [
      await writeSourceFile(dir, "Winch.md", "# Winch\n\nCobalt winch torque reached 480 Nm."),
    ]);
    if (!added) throw new Error("Expected added Document.");
    await core.assignDocumentGroup(added.id, open.id);
    expect((await search(agent, { query: "cobalt winch" })).out.passages).toHaveLength(1);

    // Move Document behind a walled Folder -> immediately hidden.
    const walled = await core.createLibraryGroup({ name: "Board Wall", description: "" });
    await core.updateLibraryGroup(walled.id, {
      name: walled.name,
      description: walled.description,
      keepInside: true,
    });
    await core.assignDocumentGroup(added.id, walled.id);
    expect((await search(agent, { query: "cobalt winch" })).out.passages).toHaveLength(0);

    // Delete original Document -> immediately gone.
    if (initial[0]) await core.deleteDocument(initial[0].id);
    expect((await search(agent, { query: "copper anchor chain" })).out.passages).toHaveLength(0);

    await agent.close();
  });

  // protects=bounded split-match check past SPLIT_CHECK_MAX_DOCS never emits an unproven claim; fails_when=split-match check walks unbounded candidates or falsely claims no single Document holds common words
  it("omits the split-match note once candidate Documents exceed SPLIT_CHECK_MAX_DOCS", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const open = await core.createLibraryGroup({ name: "Open", description: "" });
    const dir = await createSourceFolder();
    const overCap = SPLIT_CHECK_MAX_DOCS + 5;
    const paths: string[] = [];
    for (let i = 1; i <= overCap; i += 1) {
      paths.push(
        await writeSourceFile(dir, `Cobalt ${i}.md`, `# Cobalt ${i}\n\nCobalt entry ${i}.`),
      );
      paths.push(
        await writeSourceFile(dir, `Granite ${i}.md`, `# Granite ${i}\n\nGranite entry ${i}.`),
      );
    }
    paths.push(await writeSourceFile(dir, "Beryllium 1.md", "# Beryllium 1\n\nBeryllium entry 1."));
    const docs = await addAndProcess(core, paths);
    for (const doc of docs) await core.assignDocumentGroup(doc.id, open.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    const capped = await search(agent, { query: "cobalt granite" });
    expect(capped.out.matched?.documents).toBe(overCap * 2);
    expect(capped.out.more).toBe(true);
    expect(capped.out.note).toBeUndefined();

    const proven = await search(agent, { query: "cobalt beryllium" });
    expect(proven.out.matched?.documents).toBe(overCap + 1);
    expect(proven.out.more).toBe(true);
    expect(proven.out.note).toContain("No single Document holds");

    await agent.close();
  });

  // protects=figure Passage promotion keeps a most-specific word of the displaced Passage by word identity, never letting common words or a different equal-rarity word evict it; fails_when=selectBestWithFigures ignores term rarity or compares only scalar IDF
  it("promotes a figure Passage only when its line keeps a most-specific word of the displaced Passage", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const open = await core.createLibraryGroup({ name: "Open", description: "" });
    const dir = await createSourceFolder();
    const pad = Array.from(
      { length: 28 },
      () =>
        "Routine dockyard administration log covering daylight shifts and standard safety checks.",
    ).join(" ");

    const paths: string[] = [
      await writeSourceFile(
        dir,
        "Quillon Report.md",
        [
          "# Quillon Report",
          `## Overview\n\nQuillon harbour crane inspection reviewed every quillon joint on the harbour crane deck. ${pad}`,
          `## Quillon Notes\n\nDetailed quillon metallurgy assessment recorded the unique quillon sleeve condition without numeric totals. ${pad}`,
          `## General Figures\n\nHarbour crane capacity reached 420 tonnes during routine berth testing. ${pad}`,
        ].join("\n\n"),
      ),
      await writeSourceFile(
        dir,
        "Equal Rarity Spec.md",
        [
          "# Equal Rarity Spec",
          `## Overview\n\nTrellis pier review noted trellis pier fittings along the north dock. ${pad}`,
          `## Trellis Notes\n\nThe trellis pier anchorage inspection documented trellis pier alignment in prose only. ${pad}`,
          `## South Quay Figures\n\nBollard pier load reached 880 tonnes across the south quay. ${pad}`,
        ].join("\n\n"),
      ),
      await writeSourceFile(
        dir,
        "Quillon With Figure.md",
        [
          "# Quillon With Figure",
          `## Overview\n\nQuillon harbour crane review confirmed quillon readiness across the harbour crane bay. ${pad}`,
          `## Quillon Summary\n\nNarrative summary of quillon maintenance procedures. ${pad}`,
          `## Quillon Table\n\nQuillon harbour crane capacity reached 735 tonnes after overhaul. ${pad}`,
        ].join("\n\n"),
      ),
    ];
    // Extra Documents make "harbour", "crane", and "pier" common, while giving "bollard" the same
    // rarity as "trellis" (each in 2 Passages total across the Library).
    for (let i = 1; i <= 5; i += 1) {
      paths.push(
        await writeSourceFile(
          dir,
          `Harbour Log ${i}.md`,
          `# Harbour Log ${i}\n\nStandard harbour crane and pier schedule for berth ${i}.${i === 1 ? " Extra bollard check noted." : ""}`,
        ),
      );
    }

    const docs = await addAndProcess(core, paths);
    for (const doc of docs) await core.assignDocumentGroup(doc.id, open.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    // 1. Common-word figure line ("harbour crane ... 420 tonnes") must NOT displace the Passage holding rarer "quillon".
    const rareCheck = await search(agent, { query: "quillon harbour crane" });
    const quillonReportHits = rareCheck.out.passages.filter((p) => p.document === "Quillon Report");
    expect(quillonReportHits).toHaveLength(2);
    expect(quillonReportHits.some((p) => p.text.includes("quillon sleeve condition"))).toBe(true);
    expect(quillonReportHits.some((p) => p.text.includes("420 tonnes"))).toBe(false);

    // Positive case: figure line holding "quillon" ("Quillon harbour crane capacity reached 735 tonnes") IS promoted.
    const quillonWithFigureHits = rareCheck.out.passages.filter(
      (p) => p.document === "Quillon With Figure",
    );
    expect(quillonWithFigureHits).toHaveLength(2);
    expect(quillonWithFigureHits.some((p) => p.text.includes("735 tonnes"))).toBe(true);

    // 2. Different equal-rarity word ("bollard" vs "trellis") must NOT displace the Passage holding "trellis".
    const equalRarity = await search(agent, { query: "trellis bollard pier" });
    const specHits = equalRarity.out.passages.filter((p) => p.document === "Equal Rarity Spec");
    expect(specHits).toHaveLength(2);
    expect(specHits.some((p) => p.text.includes("trellis pier alignment"))).toBe(true);
    expect(specHits.some((p) => p.text.includes("880 tonnes"))).toBe(false);

    await agent.close();
  });
});
