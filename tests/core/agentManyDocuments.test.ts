/**
 * Writing from many Documents in few rounds (#3970), through the Tools Claude Code calls. A request
 * that needs the same facts from each Document finds them with one search of a few phrases: every
 * sentence that holds one, grouped by Document, with its handle, and each phrase a Document lacks
 * named for it. A request that needs their whole text reads a Folder in parts, which `list_minds`
 * counts, so every part is asked for at once. Both stay within what the program keeps in its
 * model's view.
 */
import { describe, expect, it } from "vitest";
import { RESULT_BYTES } from "../../src/core/agents/resultBound";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  createSourceFolder,
  linkWithoutFolderAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Passage {
  passageId: string;
  location: string | null;
  text: string;
}
interface Read {
  passages: Passage[];
  next: string | null;
}
interface Part {
  part: number;
  parts: number;
  documents: { documentId: string; document: string; passages: Passage[]; next?: string }[];
  left?: string;
}
interface Found {
  phrases: { phrase: string; documents: number; without: number }[];
  documents: {
    documentId: string;
    document: string;
    sentences?: { cite?: string; quote: string; location?: string }[];
    more?: number;
    missing?: string[];
  }[];
  more: boolean;
  nextFrom?: number;
}
interface Listed {
  folders: { id: string; documents: number; parts?: number }[];
}

const PLACES = [
  "Larkmoor",
  "Pellin",
  "Ashby",
  "Corvane",
  "Dunmere",
  "Eastwick",
  "Fenholm",
  "Garrow",
  "Halbeck",
  "Ivelmouth",
  "Juniper",
  "Kestrel",
  "Lowmarsh",
];
const THINGS = ["delays", "inspections", "refunds", "berth checks", "fog holds", "repairs"];
const PHRASES = ["passengers in 2025", "left on time", "safety incidents"];
/** The fifth report has no count of safety incidents; the tenth has no key figures at all. */
const NO_INCIDENTS = 4;
const NO_FIGURES = 9;

/** A made-up harbour report: three key figures, then paragraphs of other counts. */
function report(index: number) {
  const place = PLACES[index % PLACES.length] ?? "";
  const name = `Terminal report ${String(index + 1).padStart(2, "0")} ${place}`;
  const figures = [
    `The ${place} terminal carried ${(21_000 + ((index * 7_919) % 77_000)).toLocaleString("en")} passengers in 2025.`,
    `${(71 + ((index * 37) % 275) / 10).toFixed(1)} percent of its sailings left on time.`,
    `It logged ${3 + ((index * 13) % 59)} safety incidents in the year.`,
  ].filter((_, at) => index !== NO_FIGURES && (at < 2 || index !== NO_INCIDENTS));
  // The first report runs long, past what one part holds.
  const paragraphs = Array.from({ length: index === 0 ? 70 : 5 }, (_, at) =>
    Array.from({ length: 4 }, (_, n) => {
      const k = index * 31 + at * 7 + n;
      return `The harbour office counted ${100 + ((k * 53) % 8_900)} ${THINGS[k % THINGS.length]}, which is ${3 + (k % 94)} percent of the ${40 + ((k * 17) % 4_960)} planned. The duty manager noted that the figure had moved by ${2 + (k % 398)} since the spring review.`;
    }).join(" "),
  );
  const text = [
    `# ${name}`,
    "",
    ...(figures.length > 0 ? [`Key figures. ${figures.join(" ")}`, ""] : []),
    "## Operations",
    "",
    ...paragraphs.flatMap((paragraph) => [paragraph, ""]),
  ].join("\n");
  return { name, figures, text };
}

/** `count` reports in the Folder "Reports", shared with Claude Code. */
async function reports(count: number) {
  const { core } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  const written = Array.from({ length: count }, (_, index) => report(index));
  for (const each of written) await writeSourceFile(source, `${each.name}.md`, each.text);
  const documents = await linkWithoutFolderAndProcess(core, source);
  const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
  for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const byName = new Map(written.map((each) => [each.name, each]));
  return { agent, folder, documents, byName };
}

interface Called<T> {
  out: T;
  text: string;
}

const call = async <T>(
  agent: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<Called<T>> => {
  const result = await agent.callTool({ name, arguments: args });
  return { out: result.structuredContent as T, text: resultText(result) };
};

const words = (text: string) => text.replace(/\s+/g, " ").trim();
const withoutHandles = (text: string) => text.replace(/\[cite:[a-z0-9]+\.\d+\] /g, "");

/**
 * What Claude Code keeps whole in its model's view: up to 50,000 characters, never written to a
 * file; and it counts tokens only once its own estimate, a quarter of the characters, passes half
 * its 25,000-token cap. A ceiling from the text holds too: a token for every two ASCII characters
 * and two for any other, Chinese, emoji and accented letters alike.
 */
function expectKeptWhole(text: string) {
  const ascii = [...text].filter((each) => (each.codePointAt(0) ?? 0) < 128).length;
  expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(RESULT_BYTES);
  expect(text.length).toBeLessThanOrEqual(50_000);
  expect(Math.round(text.length / 4)).toBeLessThanOrEqual(12_500);
  expect(ascii / 2 + (text.length - ascii) * 2).toBeLessThanOrEqual(25_000);
}

/** Every Document read the way it was read before: from its start, part after part. */
async function readOneByOne(agent: Agent, documentIds: readonly string[]) {
  let calls = 0;
  let longest = 0;
  const texts = new Map<string, string>();
  for (const documentId of documentIds) {
    let read = await call<Read>(agent, "read_passages", { documentId });
    const passages = [...read.out.passages];
    let chain = 1;
    while (read.out.next) {
      read = await call<Read>(agent, "read_passages", { from: read.out.next });
      passages.push(...read.out.passages);
      chain += 1;
    }
    calls += chain;
    longest = Math.max(longest, chain);
    texts.set(documentId, words(passages.map((each) => each.text).join(" ")));
  }
  return { calls, rounds: longest, texts };
}

describe("writing from many Documents in few rounds (#3970)", () => {
  // protects=a Folder's whole text comes in parts list_minds counts, each asked for at once, joining with no gap or overlap; fails_when=a part is missing, repeated, past the bound, or reading takes more than one round after the list
  it.each([37, 67])("reads %i Documents' whole text in one round of parts", async (count) => {
    const { agent, folder, documents } = await reports(count);
    const listed = await call<Listed>(agent, "list_minds", {});
    const parts = listed.out.folders.find((each) => each.id === folder.id)?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);

    const read = await Promise.all(
      Array.from({ length: parts }, (_, at) =>
        call<Part>(agent, "read_passages", { folderId: folder.id, part: at + 1, cited: true }),
      ),
    );
    const joined = new Map<string, string[]>();
    for (const [at, each] of read.entries()) {
      expectKeptWhole(each.text);
      expect(each.out).toMatchObject({ part: at + 1, parts });
      expect(each.out.left).toBeUndefined();
      for (const document of each.out.documents) {
        expect(document.next).toBeUndefined();
        const texts = joined.get(document.documentId) ?? [];
        texts.push(...document.passages.map((passage) => withoutHandles(passage.text)));
        joined.set(document.documentId, texts);
      }
    }
    // The long report spans parts; the rest come whole, several to a part.
    const spans = documents.map(
      (document) =>
        read.filter((each) => each.out.documents.some((d) => d.documentId === document.id)).length,
    );
    expect(Math.max(...spans)).toBeGreaterThan(1);
    expect(parts).toBeLessThan(count);

    const before = await readOneByOne(
      agent,
      documents.map((each) => each.id),
    );
    expect([...joined.keys()].sort()).toEqual(documents.map((each) => each.id).sort());
    for (const document of documents) {
      expect(words((joined.get(document.id) ?? []).join(" "))).toBe(before.texts.get(document.id));
    }
    // Before: a call for each Document and each part of a long one, in rounds as long as its chain.
    expect(1 + parts).toBeLessThan(before.calls);
    expect(before.rounds).toBeGreaterThan(1);

    const past = await agent.callTool({
      name: "read_passages",
      arguments: { folderId: folder.id, part: parts + 1 },
    });
    expect(past.isError).toBe(true);
    expect(resultText(past)).toContain(
      `There is no part ${parts + 1}: these Documents take ${parts}.`,
    );
    await agent.close();
  });

  // protects=one search with a few phrases gives every Document's matching sentences, word for word, with handles, and names the phrases a Document lacks; fails_when=a Document is left out, a quote isn't the Document's own sentence, an absent phrase goes unsaid, or it takes a call per Document
  it.each([37, 67])("finds the same facts in %i Documents with one search", async (count) => {
    const { agent, folder, documents, byName } = await reports(count);
    const pages: Found[] = [];
    let from: number | undefined = 0;
    while (from !== undefined) {
      const page: Called<Found> = await call<Found>(agent, "search", {
        phrases: PHRASES,
        folderIds: [folder.id],
        from,
      });
      expectKeptWhole(page.text);
      pages.push(page.out);
      from = page.out.nextFrom;
    }
    expect(pages.length).toBeLessThanOrEqual(count > 40 ? 2 : 1);
    const found = pages.flatMap((page) => page.documents);
    expect(found.map((each) => each.documentId).sort()).toEqual(
      documents.map((each) => each.id).sort(),
    );
    expect(pages[0]?.phrases).toEqual([
      { phrase: PHRASES[0], documents: count - 1, without: 1 },
      { phrase: PHRASES[1], documents: count - 1, without: 1 },
      { phrase: PHRASES[2], documents: count - 2, without: 2 },
    ]);
    for (const entry of found) {
      const written = byName.get(entry.document);
      if (!written) throw new Error(`No report ${entry.document}.`);
      const quotes = (entry.sentences ?? []).map((each) => each.quote);
      expect(quotes).toEqual(written.figures);
      for (const quote of quotes) expect(written.text).toContain(quote);
      for (const sentence of entry.sentences ?? []) {
        expect(sentence.cite).toMatch(/^\[cite:[a-z0-9]{6}\.\d+\]$/);
      }
      expect(entry.missing).toEqual(
        written.figures.length === 3
          ? undefined
          : written.figures.length === 2
            ? [PHRASES[2]]
            : PHRASES,
      );
    }

    // The handles write a Note's Citations in one call.
    const first = found.find((each) => (each.sentences ?? []).length === 3);
    const cites = (first?.sentences ?? []).map((each) => each.cite ?? "");
    const created = await call<{ found: number; uncited: string[] }>(agent, "create_mind", {
      title: "Fleet summary",
      folderId: folder.id,
      markdown: [
        `- Passengers ${cites[0]}`,
        `- On time ${cites[1]}`,
        `- Incidents ${cites[2]}`,
      ].join("\n"),
    });
    expect(created.out).toMatchObject({ found: 3, uncited: [] });
    await agent.close();
  });

  // protects=pages of a phrase search join with no gap or repeat, each within the bound; fails_when=a Document is skipped or shown twice between pages
  it("pages a phrase search by Document when the sentences don't fit one answer", async () => {
    const { agent, folder, documents } = await reports(37);
    const shown: string[] = [];
    let pages = 0;
    for (let from: number | undefined = 0; from !== undefined; pages += 1) {
      const page: Called<Found> = await call<Found>(agent, "search", {
        phrases: ["the harbour office counted", "the duty manager noted"],
        folderIds: [folder.id],
        from,
      });
      expectKeptWhole(page.text);
      shown.push(...page.out.documents.map((each) => each.documentId));
      expect(page.out.documents.every((each) => (each.more ?? 0) > 0)).toBe(true);
      from = page.out.nextFrom;
    }
    expect(pages).toBeGreaterThan(1);
    expect(shown.sort()).toEqual(documents.map((each) => each.id).sort());
    await agent.close();
  });

  // protects=the largest result of every Tool that pages stays within what Claude Code keeps whole, in Chinese and in mixed scripts; fails_when=any result passes the bound, the program's character limit or its token cap
  it("keeps the largest answer of each paging Tool whole for Chinese and mixed Documents", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    const chinese = Array.from(
      { length: 400 },
      (_, at) =>
        `第 ${at + 1} 段：港务处统计了 ${at * 37 + 12} 次延误，其中 ${at % 90} 次当天解决。值班经理指出，与春季复核相比，这一数字变化了 ${at % 400} 次。`,
    ).join("\n\n");
    const mixed = Array.from(
      { length: 300 },
      (_, at) =>
        `Line ${at + 1}: 港口 Kestrel ⚓ проверка ${at * 3}, café crème — 安全事故 ${at % 50} 起 🚢. Отчёт готов.`,
    ).join("\n\n");
    await writeSourceFile(source, "港口报告.md", chinese);
    await writeSourceFile(source, "Mixed report.md", mixed);
    const documents = await linkWithoutFolderAndProcess(core, source);
    const folder = await core.createLibraryGroup({ name: "报告", description: "" });
    for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
    });
    const agent = await connectLegacyAgent(launch);
    const largest = new Map<string, string>();
    const keep = (tool: string, text: string) => {
      if (text.length > (largest.get(tool)?.length ?? -1)) largest.set(tool, text);
    };

    keep("list_minds", (await call(agent, "list_minds", {})).text);
    for (const document of documents) {
      let read = await call<Read>(agent, "read_passages", { documentId: document.id, cited: true });
      keep("read_passages by Document", read.text);
      while (read.out.next) {
        read = await call<Read>(agent, "read_passages", { from: read.out.next, cited: true });
        keep("read_passages by Document", read.text);
      }
    }
    const listed = await call<Listed>(agent, "list_minds", {});
    const parts = listed.out.folders.find((each) => each.id === folder.id)?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    for (let part = 1; part <= parts; part += 1) {
      const read = await call<Part>(agent, "read_passages", {
        folderId: folder.id,
        part,
        cited: true,
      });
      expect(read.out.left).toBeUndefined();
      keep("read_passages by Folder", read.text);
    }
    for (const query of ["港务处统计了延误", "安全事故 проверка"]) {
      for (let page = 1; page <= 5; page += 1) {
        keep("search", (await call(agent, "search", { query, page, cited: true })).text);
      }
    }
    keep(
      "search with phrases",
      (await call(agent, "search", { phrases: ["值班经理", "港口", "проверка", "⚓"] })).text,
    );

    expect([...largest.keys()].sort()).toEqual([
      "list_minds",
      "read_passages by Document",
      "read_passages by Folder",
      "search",
      "search with phrases",
    ]);
    for (const text of largest.values()) expectKeptWhole(text);
    // A part is filled toward the bound, not left half empty.
    expect(Buffer.byteLength(largest.get("read_passages by Folder") ?? "")).toBeGreaterThan(
      RESULT_BYTES / 2,
    );
    await agent.close();
  });
});
