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
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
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
  folders: { id: string; documents: number; parts?: number; documentList: unknown[] }[];
  left?: string;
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
  return { core, agent, folder, documents, byName };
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

/** Every page of a phrase search, each kept whole. */
async function searchAll(agent: Agent, args: Record<string, unknown>) {
  const pages: Found[] = [];
  const texts: string[] = [];
  for (let from: number | undefined = 0; from !== undefined; ) {
    const page: Called<Found> = await call<Found>(agent, "search", { ...args, from });
    expectKeptWhole(page.text);
    pages.push(page.out);
    texts.push(page.text);
    from = page.out.nextFrom;
  }
  return { pages, texts, found: pages.flatMap((page) => page.documents) };
}

/** Each Document in no Folder, by file name and text, shared with Claude Code. */
async function inNoFolder(files: Record<string, string>) {
  const { core } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  for (const [name, text] of Object.entries(files)) await writeSourceFile(source, name, text);
  await linkWithoutFolderAndProcess(core, source);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [NOT_IN_A_FOLDER_ID],
  });
  return connectLegacyAgent(launch);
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

  // protects=a read by part number reads the parts list_minds counted, or is refused once the Folder changed, and reads again after a new listing; fails_when=a Document moved out of the Folder shifts the parts and a part the agent asked for by its old number comes back as another
  it("refuses a part once its Folder changed after list_minds counted its parts", async () => {
    const { core, agent, folder, documents } = await reports(37);
    const listed = await call<Listed>(agent, "list_minds", {});
    const parts = listed.out.folders.find((each) => each.id === folder.id)?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    const moved = documents[0];
    if (!moved) throw new Error("No Document to move.");
    await core.assignDocumentGroup(moved.id, null);
    for (const part of [1, parts]) {
      const stale = await agent.callTool({
        name: "read_passages",
        arguments: { folderId: folder.id, part, cited: true },
      });
      expect(stale.isError).toBe(true);
      expect(resultText(stale)).toContain("call list_minds again");
    }
    const again = await call<Listed>(agent, "list_minds", {});
    const now = again.out.folders.find((each) => each.id === folder.id)?.parts ?? 0;
    const read = await call<Part>(agent, "read_passages", {
      folderId: folder.id,
      part: 1,
      cited: true,
    });
    expect(read.out.parts).toBe(now);
    expect(read.out.documents.map((each) => each.documentId)).not.toContain(moved.id);
    await agent.close();
  });

  // protects=a phrase search resumed from a page is refused once the Documents before that page changed, never skipping one; fails_when=a Document leaving the scope moves the next one before nextFrom and the next page leaves it out
  it("refuses the next page of a phrase search once the Documents before it changed", async () => {
    const { core, agent, folder } = await reports(37);
    const phrases = ["the harbour office counted", "the duty manager noted"];
    const first = await call<Found>(agent, "search", { phrases, folderIds: [folder.id] });
    expect(first.out.nextFrom).toBeDefined();
    const left = first.out.documents[0];
    if (!left) throw new Error("No Document on the first page.");
    await core.assignDocumentGroup(left.documentId, null);
    const next = await agent.callTool({
      name: "search",
      arguments: { phrases, folderIds: [folder.id], from: first.out.nextFrom },
    });
    expect(next.isError).toBe(true);
    expect(resultText(next)).toContain("from 0 again");
    await agent.close();
  });

  // protects=a sentence too long for a handle still counts as holding its phrase: the Document is not said to lack it, and the sentence is counted, not shown; fails_when=a phrase in a sentence over 1,000 characters is reported missing
  it("counts a phrase in a sentence too long for a handle, without showing it", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    const long = `The safety incidents this year were ${"minor and quickly resolved, ".repeat(45)}all of them.`;
    expect(long.length).toBeGreaterThan(1_000);
    await writeSourceFile(
      source,
      "Long report.md",
      `# Long report\n\n${long}\n\nThe fleet left on time.`,
    );
    await linkWithoutFolderAndProcess(core, source);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [NOT_IN_A_FOLDER_ID],
    });
    const agent = await connectLegacyAgent(launch);
    const found = await call<Found>(agent, "search", {
      phrases: ["safety incidents", "left on time"],
    });
    expect(found.out.phrases).toEqual([
      { phrase: "safety incidents", documents: 1, without: 0 },
      { phrase: "left on time", documents: 1, without: 0 },
    ]);
    const entry = found.out.documents[0];
    expect(entry?.missing).toBeUndefined();
    expect(entry?.more).toBe(1);
    expect((entry?.sentences ?? []).map((each) => each.quote)).toEqual(["The fleet left on time."]);
    await agent.close();
  });

  // protects=a phrase written as a model writes it, a sentence with its figures and names left out or several such sentences in one, finds every such sentence word for word; fails_when=a figure or a name between the phrase's words hides the sentence, so the search finds nothing and the model searches each Document by name
  it.each([37, 67])(
    "finds sentences in %i Documents with figures and names between a phrase's words",
    async (count) => {
      const { agent, folder, byName } = await reports(count);
      const written = Array.from({ length: count }, (_, index) => report(index));
      const all = await searchAll(agent, {
        phrases: [
          "Key figures. The terminal carried passengers in 2025. percent of its sailings left on time. It logged safety incidents in the year.",
        ],
        folderIds: [folder.id],
      });
      expect(all.pages.length).toBeLessThanOrEqual(2);
      const parts = [
        "Key figures",
        "The terminal carried passengers in 2025",
        "percent of its sailings left on time",
        "It logged safety incidents in the year",
      ];
      expect(all.pages[0]?.phrases).toEqual([
        { phrase: parts[0], documents: count - 1, without: 1 },
        { phrase: parts[1], documents: count - 1, without: 1 },
        { phrase: parts[2], documents: count - 1, without: 1 },
        { phrase: parts[3], documents: count - 2, without: 2 },
      ]);
      expect(all.found).toHaveLength(count);
      for (const entry of all.found) {
        const each = byName.get(entry.document);
        if (!each) throw new Error(`No report ${entry.document}.`);
        const quotes = (entry.sentences ?? []).map((sentence) => sentence.quote);
        expect(quotes).toEqual(each.figures.length > 0 ? ["Key figures.", ...each.figures] : []);
        expect(entry.missing).toEqual(
          each.figures.length === 3 ? undefined : each.figures.length === 2 ? [parts[3]] : parts,
        );
      }

      const one = await searchAll(agent, {
        phrases: ["terminal carried passengers in 2025"],
        folderIds: [folder.id],
      });
      expect(one.pages).toHaveLength(1);
      expect(one.found).toHaveLength(count);
      for (const entry of one.found) {
        const figures = byName.get(entry.document)?.figures ?? [];
        expect((entry.sentences ?? []).map((sentence) => sentence.quote)).toEqual(
          figures.slice(0, 1),
        );
      }

      const named = await searchAll(agent, {
        phrases: [
          "The Larkmoor terminal carried passengers in 2025",
          "The Pellin terminal carried passengers in 2025",
        ],
        folderIds: [folder.id],
      });
      const holding = (place: string) =>
        written.filter((each) => each.figures[0]?.startsWith(`The ${place} terminal`));
      expect(named.pages[0]?.phrases.map((each) => each.documents)).toEqual([
        holding("Larkmoor").length,
        holding("Pellin").length,
      ]);
      for (const place of ["Larkmoor", "Pellin"]) {
        for (const each of holding(place)) {
          const entry = named.found.find((found) => found.document === each.name);
          expect((entry?.sentences ?? []).map((sentence) => sentence.quote)).toEqual([
            each.figures[0],
          ]);
        }
      }
      await agent.close();
    },
  );

  // protects=a phrase no Document holds is said once, with what to send instead, never as missing from every Document; fails_when=the answer lists every Document as missing it, or says nothing of what to send
  it("says once that no Document holds a phrase, and what to send instead", async () => {
    const { agent, folder } = await reports(67);
    const none = await searchAll(agent, {
      phrases: ["harbour office planned"],
      folderIds: [folder.id],
    });
    expect(none.pages).toHaveLength(1);
    expect(none.pages[0]?.phrases).toEqual([
      { phrase: "harbour office planned", documents: 0, without: 67 },
    ]);
    expect(none.found).toEqual([]);
    expect(none.texts[0]).toContain(
      "No sentence in these Documents holds “harbour office planned”: send fewer words",
    );

    const some = await searchAll(agent, {
      phrases: ["passengers in 2025", "harbour office planned"],
      folderIds: [folder.id],
    });
    expect(some.found).toHaveLength(67);
    expect(some.found.flatMap((each) => each.missing ?? [])).toEqual(["passengers in 2025"]);
    expect(some.texts.join("").split("harbour office planned").length - 1).toBe(2);
    await agent.close();
  });

  // protects=for each phrase the sentences that hold its words in a row are shown before those with words between, and Chinese is matched by characters with the same gap; fails_when=three sentences with figures between push out the one that says the phrase as written, or a Chinese phrase finds nothing for a figure between its characters
  it("shows a phrase's own words first, and matches Chinese the same way", async () => {
    const agent = await inNoFolder({
      "Counts.md": [
        "# Counts",
        "",
        "The terminal carried 11 passengers in 2025. The terminal carried 12 passengers in 2025. The terminal carried 13 passengers in 2025. The terminal carried 14 passengers in 2025. The terminal carried passengers in 2025 on every route.",
      ].join("\n"),
      "长湾报告.md": "# 长湾报告\n\n长湾码头在 2025 年运送了 84,871 名旅客。全年准点率为 79.6%。",
      "北岭报告.md": "# 北岭报告\n\n北岭码头在 2025 年共运送旅客 61,020 人次。",
      "南湾报告.md": "# 南湾报告\n\n南湾码头全年停航。",
    });
    const english = await call<Found>(agent, "search", {
      phrases: ["terminal carried passengers in 2025"],
    });
    const counts = english.out.documents.find((each) => each.document === "Counts");
    expect((counts?.sentences ?? []).map((each) => each.quote)).toEqual([
      "The terminal carried 11 passengers in 2025.",
      "The terminal carried 12 passengers in 2025.",
      "The terminal carried passengers in 2025 on every route.",
    ]);
    expect(counts?.more).toBe(2);

    const chinese = await call<Found>(agent, "search", { phrases: ["码头在 2025 年运送旅客"] });
    expect(chinese.out.phrases).toEqual([
      { phrase: "码头在 2025 年运送旅客", documents: 2, without: 2 },
    ]);
    const quotes = new Map(
      chinese.out.documents.map((each) => [
        each.document,
        (each.sentences ?? []).map((sentence) => sentence.quote),
      ]),
    );
    expect(quotes.get("长湾报告")).toEqual(["长湾码头在 2025 年运送了 84,871 名旅客。"]);
    expect(quotes.get("北岭报告")).toEqual(["北岭码头在 2025 年共运送旅客 61,020 人次。"]);
    expect(chinese.out.documents.find((each) => each.document === "南湾报告")?.missing).toEqual([
      "码头在 2025 年运送旅客",
    ]);
    await agent.close();
  });

  // protects=a listing of a Folder with more Documents than it names says how to reach the rest and offers no cursor, and read_passages refuses a mix of the one-Document and many-Document forms by saying what to send; fails_when=the model reads 50 of 67 names as a first page and calls list_minds with a Document's id as after, or a part is read from the wrong Documents
  it("says how to reach a Folder's unlisted Documents, and what read_passages takes", async () => {
    const { agent, folder, documents } = await reports(67);
    const listed = await call<Listed>(agent, "list_minds", {});
    const reports67 = listed.out.folders.find((each) => each.id === folder.id);
    expect(reports67?.documents).toBe(67);
    expect(reports67?.documentList.length).toBeLessThan(67);
    expect(listed.out.left).toContain("list_minds lists no more of them");
    expect(listed.out.left).not.toContain("after");

    const first = documents[0];
    if (!first) throw new Error("No Document.");
    for (const args of [
      { folderId: folder.id, documentId: first.id, part: 1 },
      { folderId: folder.id, documentIds: [first.id], part: 1 },
      { documentId: first.id, part: 2 },
      { folderId: folder.id, from: "x", part: 1 },
    ]) {
      const refused = await agent.callTool({ name: "read_passages", arguments: args });
      expect(refused.isError, JSON.stringify(args)).toBe(true);
      expect(resultText(refused)).toContain(
        "Read many Documents with folderId or documentIds and part, or one Document with documentId, from or passageId",
      );
    }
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
