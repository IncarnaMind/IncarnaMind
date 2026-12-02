/**
 * Writing from many Documents in few rounds (#3970), through the Tools Claude Code calls. A request
 * that needs the same facts from each Document finds them with one search of a few phrases: every
 * sentence that holds one, grouped by Document, with its handle, and each phrase a Document lacks
 * named for it. A request that needs their whole text reads a Folder in parts, which `list_minds`
 * counts, so every part is asked for at once. Both stay within what the program keeps in its
 * model's view.
 */
import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { partBoundFor, RESULT_BYTES } from "../../src/core/agents/resultBound";
import { ALL_SHARED_ID, NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  connectLegacyAgent,
  resultText,
  startAgentsCore,
  startMeetingAgentsCore,
} from "../helpers/agents";
import { checkedResult, mindCitations } from "../helpers/citations";
import { startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolderAndProcess,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { replyingModel } from "../helpers/models";
import { until } from "../helpers/transcription";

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
  plan: string;
  documents: {
    documentId: string;
    document: string;
    passages?: Passage[];
    text?: string;
    next?: string;
    state: string;
  }[];
  unread?: string;
  since?: string;
  sinceIds?: string[];
  rereadIds?: string[];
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
  unread?: string;
  left?: string;
}
interface Listed {
  folders: {
    id: string;
    documents: number;
    parts?: number;
    tokens?: number;
    plan?: string;
    noParts?: string;
    documentList: { id: string; name: string }[];
    documentsAfter?: string;
    unread?: string;
  }[];
  reading?: string;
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
/** A part's words of one Document: its one text with handles, or its Passages. */
const partText = (document: Part["documents"][number]) =>
  withoutHandles(
    document.text ?? (document.passages ?? []).map((passage) => passage.text).join(""),
  );
/** What a part gives of one Document: its Passages, or the handles its one text holds, one each. */
const partHeld = (document: Part["documents"][number]) =>
  document.text === undefined
    ? (document.passages ?? []).map((passage) => passage.passageId)
    : [
        ...new Set(
          [...document.text.matchAll(/\[cite:([a-z0-9]+)\.\d+\]/g)].map((at) => at[1] ?? ""),
        ),
      ];

/**
 * What Claude Code keeps whole in its model's view: up to 50,000 characters, never written to a
 * file; and it counts tokens only once its own estimate, a quarter of the characters, passes half
 * its 25,000-token cap. A ceiling from the text holds too: a token for every two ASCII characters
 * and two for any other, Chinese, emoji and accented letters alike. A part of a Folder's whole text
 * may fill more of that than any other result's bound.
 */
function expectKeptWhole(text: string, bytes = RESULT_BYTES) {
  const ascii = [...text].filter((each) => (each.codePointAt(0) ?? 0) < 128).length;
  expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(bytes);
  expect(text.length).toBeLessThanOrEqual(50_000);
  expect(Math.round(text.length / 4)).toBeLessThanOrEqual(12_500);
  expect(ascii / 2 + (text.length - ascii) * 2).toBeLessThanOrEqual(25_000);
}

const PART_BYTES = partBoundFor("claude-code").bytes;

const NOT_A_PDF = "This is not a PDF at all.";

/**
 * The first `ready` reports read in the Folder "Reports", then the rest and a broken PDF added to
 * it while reading waits, shared with Claude Code; `release` lets them be read.
 */
async function partlyRead(ready: number, count: number) {
  const { core: first, dataDir, models } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  const written = Array.from({ length: count }, (_, index) => report(index));
  const file = (each: (typeof written)[number]) =>
    writeSourceFile(source, `${each.name}.md`, each.text);
  const folder = await first.createLibraryGroup({ name: "Reports", description: "" });
  const read = await addAndProcess(first, await Promise.all(written.slice(0, ready).map(file)));
  for (const each of read) await first.assignDocumentGroup(each.id, folder.id);
  first.close();
  const hold = Promise.withResolvers<void>();
  const core = startCore(dataDir, {
    createChatModel: models.createChatModel,
    readingHeldUntil: hold.promise,
    agents: await agentsAdapter(dataDir),
  });
  const later = [
    ...(await Promise.all(written.slice(ready).map(file))),
    await writeSourceFile(source, "Broken report.pdf", NOT_A_PDF),
  ];
  const { documents: waiting } = await core.addDocuments(later, { groupId: folder.id });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
  });
  const agent = await connectLegacyAgent(launch);
  const release = async () => {
    hold.resolve();
    await waitForProcessing(
      core,
      waiting.map((each) => each.id),
    );
  };
  return { core, agent, folder, read, waiting, release };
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

/** A log line of about 130 characters, numbered so each line can be counted. */
const logLine = (n: number) =>
  `Line ${String(n).padStart(4, "0")} of the grow log: the gauge at berth ${n % 17} read ${(n * 37) % 900} centimetres, as the night watch wrote it down.`;
const growLog = (lines: number) =>
  `${Array.from({ length: lines }, (_, at) => logLine(at + 1)).join("\n\n")}\n`;
const logLines = (text: string) =>
  [...text.matchAll(/Line (\d{4}) of the grow log/g)].map((each) => Number(each[1]));
const lines = (count: number) => Array.from({ length: count }, (_, at) => at + 1);

/**
 * grow.md, a log of 20 lines alone in the Folder "Log", and the long report in "Reports", shared
 * with Claude Code; `grow` saves the log as 1,500 lines, the first 20 unchanged, and waits until
 * the new version is read.
 */
async function growingLog() {
  const { core } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  const path = await writeSourceFile(source, "grow.md", growLog(20));
  const long = report(0);
  await writeSourceFile(source, `${long.name}.md`, long.text);
  const documents = await linkWithoutFolderAndProcess(core, source);
  const log = documents.find((each) => each.path === path);
  const longReport = documents.find((each) => each.path !== path);
  if (!log || !longReport) throw new Error("The log or the report wasn't read.");
  const folder = await core.createLibraryGroup({ name: "Log", description: "" });
  const reportsFolder = await core.createLibraryGroup({ name: "Reports", description: "" });
  await core.assignDocumentGroup(log.id, folder.id);
  await core.assignDocumentGroup(longReport.id, reportsFolder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id, reportsFolder.id],
  });
  const agent = await connectLegacyAgent(launch);
  const grow = async () => {
    await writeFile(path, growLog(1500));
    await core.reconcileDocuments();
    await waitForDocuments(core, (all) => {
      const now = all.find((each) => each.id === log.id);
      expect(now?.contentHash).not.toBe(log.contentHash);
      expect(now?.status).toBe("ready");
    });
  };
  return { agent, folder, log, longReport, grow };
}

/** A part's text of one Document, then the rest of it read on from its `next`, each read kept whole. */
async function readOnToEnd(
  agent: Agent,
  read: Part["documents"][number],
  cited: boolean,
): Promise<string> {
  const texts = [partText(read)];
  for (let from = read.next ?? null; from !== null; ) {
    const on: Called<Read> = await call<Read>(agent, "read_passages", {
      from,
      ...(cited && { cited }),
    });
    expectKeptWhole(on.text);
    texts.push(...on.out.passages.map((each) => withoutHandles(each.text)));
    from = on.out.next;
  }
  return texts.join("");
}

describe("writing from many Documents in few rounds (#3970)", () => {
  // protects=a Folder's whole text comes in parts list_minds counts, each asked for at once, joining with no gap or overlap; fails_when=a part is missing, repeated, past the bound, or reading takes more than one round after the list
  it.each([37, 67])("reads %i Documents' whole text in one round of parts", async (count) => {
    const { agent, folder, documents } = await reports(count);
    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    const plan = row?.plan;
    expect(parts).toBeGreaterThan(1);
    expect(plan).toMatch(/^[a-z0-9]{6}$/);
    expect(row?.unread).toBeUndefined();

    const read = await Promise.all(
      Array.from({ length: parts }, (_, at) =>
        call<Part>(agent, "read_passages", { folderId: folder.id, part: at + 1, plan }),
      ),
    );
    const joined = new Map<string, string[]>();
    for (const [at, each] of read.entries()) {
      expectKeptWhole(each.text, PART_BYTES);
      expect(each.out).toMatchObject({ part: at + 1, parts, plan });
      expect(each.out.unread).toBeUndefined();
      for (const document of each.out.documents) {
        expect(document.next).toBeUndefined();
        expect(document.state).not.toContain("next");
        const texts = joined.get(document.documentId) ?? [];
        texts.push(partText(document));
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
      arguments: { folderId: folder.id, part: parts + 1, plan },
    });
    expect(past.isError).toBe(true);
    expect(resultText(past)).toContain(
      `There is no part ${parts + 1}: these Documents take ${parts}.`,
    );
    await agent.close();
  });

  // protects=one search with a few phrases gives every Document's matching sentences, word for word, with handles, and names the phrases a Document lacks; one holding none of them is counted, not listed (#3989); fails_when=a Document holding one is left out, a quote isn't the Document's own sentence, an absent phrase goes unsaid, it takes a call per Document, or a Document holding none fills the pages
  it.each([37, 67])("finds the same facts in %i Documents with one search", async (count) => {
    const { agent, folder, documents, byName } = await reports(count);
    const pages: Found[] = [];
    const texts: string[] = [];
    let from: number | undefined = 0;
    while (from !== undefined) {
      const page: Called<Found> = await call<Found>(agent, "search", {
        phrases: PHRASES,
        folderIds: [folder.id],
        from,
      });
      expectKeptWhole(page.text);
      pages.push(page.out);
      texts.push(page.text);
      from = page.out.nextFrom;
    }
    expect(pages.length).toBeLessThanOrEqual(count > 40 ? 2 : 1);
    expect(pages.every((page) => page.unread === undefined)).toBe(true);
    const found = pages.flatMap((page) => page.documents);
    const holding = documents.filter((each) => (byName.get(each.name)?.figures.length ?? 0) > 0);
    expect(holding).toHaveLength(count - 1);
    expect(found.map((each) => each.documentId).sort()).toEqual(
      holding.map((each) => each.id).sort(),
    );
    expect(texts.join("")).not.toContain(report(NO_FIGURES).name);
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
      expect(entry.missing).toEqual(written.figures.length === 3 ? undefined : [PHRASES[2]]);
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

  // protects=a Folder read by the parts list_minds counted while Documents finish reading one by one, and one leaves, ends in the parts plus one read of those read since: no part is refused, none is told twice, the one that left is in none, and each part names the Documents read since by id (#3970); fails_when=a part is refused on every round in which a Document finished, so an honest run never ends during an import
  // protects=a part read with handles gives each Document's text as one string, and a Note written from 40 sentences spread over every part and Document, each with the handle before it, attaches each Citation to those exact words in that Document, its Passage holding them and its Location checked as found (#3970); fails_when=a handle in the one string resolves to the Passage before or after its sentence, to another Document, or attaches nothing
  it("attaches every handle in a part's one text to its own words, Passage and Location", async () => {
    const { core, agent, folder, documents } = await reports(37);
    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    const handed: { handle: string; sentence: string; documentId: string }[] = [];
    for (let part = 1; part <= parts; part += 1) {
      const read = await call<Part>(agent, "read_passages", {
        folderId: folder.id,
        part,
        plan: row?.plan,
      });
      for (const document of read.out.documents) {
        expect(document.passages).toBeUndefined();
        for (const found of (document.text ?? "").matchAll(
          /(\[cite:[a-z0-9]+\.\d+\]) ([^[\n]+)/g,
        )) {
          const sentence = (found[2] ?? "").trim();
          if (sentence.length > 40) {
            handed.push({ handle: found[1] ?? "", sentence, documentId: document.documentId });
          }
        }
      }
    }
    const cited = Array.from(
      { length: 40 },
      (_, at) => handed[Math.floor((at * handed.length) / 40)],
    ).flatMap((each) => each ?? []);
    expect(new Set(cited.map((each) => each.documentId)).size).toBeGreaterThan(20);
    const created = await call<{ mindId: string; found: number; uncited: string[] }>(
      agent,
      "create_mind",
      {
        title: "Terminal figures",
        markdown: cited.map((each) => `- ${each.sentence} ${each.handle}`).join("\n"),
      },
    );
    expect(created.out).toMatchObject({ found: cited.length, uncited: [] });
    const attached = mindCitations(await connectToMind(core, created.out.mindId));
    expect(attached).toHaveLength(cited.length);
    for (const [at, citation] of attached.entries()) {
      const asked = cited[at];
      expect(citation.documentId).toBe(asked?.documentId);
      expect(citation.quote).toBe(asked?.sentence);
      const passage = await call<Read>(agent, "read_passages", {
        passageId: citation.passageId,
      });
      expect(passage.out.passages[0]?.text).toContain(asked?.sentence);
      const rechecked = checkedResult(
        await core.recheckCitation({
          mindId: created.out.mindId,
          documentId: citation.documentId ?? "",
          quote: citation.quote ?? "",
          pageFrom: citation.pageFrom,
          pageTo: citation.pageTo,
          location: citation.location,
        }),
      );
      expect(rechecked.check).toBe("found");
    }
    expect(documents.length).toBe(37);
    await agent.close();
  });

  it("reads every counted part while Documents finish one by one, naming those read since", async () => {
    const { core, agent, folder, documents } = await reports(37);
    const source = await createSourceFolder();
    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    const left = documents[1];
    if (!left) throw new Error("No Document to move.");
    await core.assignDocumentGroup(left.id, null);
    const finished: string[] = [];
    const told: string[] = [];
    const passages: string[] = [];
    let calls = 0;
    let last: Part | undefined;
    for (let part = 1; part <= parts; part += 1) {
      const written = report(100 + part);
      const [done] = await addAndProcess(core, [
        await writeSourceFile(source, `${written.name}.md`, written.text),
      ]);
      if (!done) throw new Error("The Document wasn't read.");
      await core.assignDocumentGroup(done.id, folder.id);
      finished.push(done.id);
      last = (
        await call<Part>(agent, "read_passages", { folderId: folder.id, part, plan: row?.plan })
      ).out;
      calls += 1;
      expect(last.parts).toBe(parts);
      expect(last.sinceIds).toEqual(finished);
      expect(last.since).toContain(`“${written.name}”`);
      told.push(...last.documents.map((each) => each.documentId));
      passages.push(...last.documents.flatMap(partHeld));
    }
    for (let part = 1, of = 1, plan: string | undefined; part <= of; part += 1) {
      const since = await call<Part>(agent, "read_passages", {
        documentIds: last?.sinceIds,
        part,
        plan,
      });
      calls += 1;
      of = since.out.parts;
      plan = since.out.plan;
      expect(since.out.since).toBeUndefined();
      told.push(...since.out.documents.map((each) => each.documentId));
      passages.push(...since.out.documents.flatMap(partHeld));
    }
    expect(calls).toBeLessThanOrEqual(parts + 2);
    const whole = documents.filter((each) => each.id !== left.id).map((each) => each.id);
    expect(new Set(told)).toEqual(new Set([...whole, ...finished]));
    expect(new Set(passages).size).toBe(passages.length);
    await agent.close();
  });

  // protects=a fresh list_minds in the middle of a read counts a Folder's parts again under a new plan once they changed, and under the same plan while they didn't, while a later part asked with the plan its part 1 came from is still served from that plan and names what was read since (#3970); fails_when=a later part comes from a newer count than its part 1's, which can repeat or skip Documents without a word
  it("serves a later part from its own plan when list_minds counts the parts again", async () => {
    const { core, agent, folder } = await reports(37);
    const listing = async () =>
      (await call<Listed>(agent, "list_minds", {})).out.folders.find(
        (each) => each.id === folder.id,
      );
    const read = async (part: number, plan: string | undefined) =>
      (await call<Part>(agent, "read_passages", { folderId: folder.id, part, plan })).out;
    const held = (part: Part) => part.documents.map((each) => [each.documentId, partHeld(each)]);
    const counted = await listing();
    const plan = counted?.plan;
    expect(counted?.parts).toBeGreaterThan(1);
    expect((await read(1, plan)).plan).toBe(plan);
    expect((await listing())?.plan).toBe(plan);
    const second = await read(2, plan);
    const written = report(150);
    const [added] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), `${written.name}.md`, written.text),
    ]);
    if (!added) throw new Error("The Document wasn't read.");
    await core.assignDocumentGroup(added.id, folder.id);
    expect((await listing())?.plan).not.toBe(plan);
    const again = await read(2, plan);
    expect(again.plan).toBe(plan);
    expect(held(again)).toEqual(held(second));
    expect(again.sinceIds).toEqual([added.id]);
    await agent.close();
  });

  // protects=a Folder's only Document, grown from 20 lines to 1,500 after list_minds counted one part, is counted again by part 1, as a listing of one part gives no plan, and its parts and every next give every line once to its end (#3970); fails_when=the part is served from the listing's count of 20 lines and ends where its fetched text fits, with no next and no line saying more is left, so the AI writes from 14% of the Document as if from all of it
  it.each([false, true])(
    "reads a Folder's only Document whole once it grew past its one counted part (cited: %s)",
    async (cited) => {
      const { agent, folder, log, grow } = await growingLog();
      const listed = await call<Listed>(agent, "list_minds", {});
      const row = listed.out.folders.find((each) => each.id === folder.id);
      expect(row?.parts).toBe(1);
      expect(row?.plan).toBeUndefined();
      await grow();
      const texts: string[] = [];
      let parts = 1;
      let plan: string | undefined;
      for (let part = 1; part <= parts; part += 1) {
        const read: Called<Part> = await call<Part>(agent, "read_passages", {
          folderId: folder.id,
          part,
          plan,
          ...(cited && { cited }),
        });
        expectKeptWhole(read.text, PART_BYTES);
        parts = read.out.parts;
        plan = read.out.plan;
        const document = read.out.documents.find((each) => each.documentId === log.id);
        if (document) texts.push(await readOnToEnd(agent, document, cited));
      }
      expect(parts).toBeGreaterThan(1);
      expect(logLines(texts.join(""))).toEqual(lines(1500));
      await agent.close();
    },
  );

  // protects=a Document that grew after list_minds counted its Folder's parts takes only the room the planned segments leave: the split Document after it in its part comes as planned, and reading every part and every next gives each line of each Document once (#3970); fails_when=the grown end cuts the planned segment after it, whose next reads to its Document's end, and the later parts repeat what it read without a word
  it("reads the Document after a grown one once, every part and next read", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    const entry = (tag: string, n: number) =>
      `${tag} line ${String(n).padStart(4, "0")}: the gauge at berth ${n % 17} read ${(n * 37) % 900} centimetres, as the night watch wrote it down.`;
    const log = (tag: string, count: number) =>
      `${Array.from({ length: count }, (_, at) => entry(tag, at + 1)).join("\n\n")}\n`;
    const grows = await writeSourceFile(source, "a-grow.md", log("Grow", 20));
    const big = await writeSourceFile(source, "b-big.md", log("Big", 400));
    const small = await writeSourceFile(source, "c-small.md", log("Small", 30));
    const documents = await linkWithoutFolderAndProcess(core, source);
    const folder = await core.createLibraryGroup({ name: "Logs", description: "" });
    for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
    });
    const agent = await connectLegacyAgent(launch);
    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    const grown = documents.find((each) => each.path === grows);
    await writeFile(grows, log("Grow", 150));
    await core.reconcileDocuments();
    await waitForDocuments(core, (all) => {
      const now = all.find((each) => each.id === grown?.id);
      expect(now?.contentHash).not.toBe(grown?.contentHash);
      expect(now?.status).toBe("ready");
    });
    const texts = new Map<string, string>();
    for (let part = 1; part <= parts; part += 1) {
      const read = await call<Part>(agent, "read_passages", {
        folderId: folder.id,
        part,
        plan: row?.plan,
      });
      expectKeptWhole(read.text, PART_BYTES);
      for (const document of read.out.documents) {
        const before = texts.get(document.documentId) ?? "";
        texts.set(document.documentId, before + (await readOnToEnd(agent, document, false)));
      }
    }
    const numbers = (path: string, tag: string) => {
      const id = documents.find((each) => each.path === path)?.id ?? "";
      return [...(texts.get(id) ?? "").matchAll(new RegExp(`${tag} line (\\d{4})`, "g"))].map(
        (each) => Number(each[1]),
      );
    };
    expect(numbers(grows, "Grow")).toEqual(lines(150));
    expect(numbers(big, "Big")).toEqual(lines(400));
    expect(numbers(small, "Small")).toEqual(lines(30));
    await agent.close();
  });

  // protects=a Document read by documentIds whose last part comes after it grew: part 2 gives what fits and where to read on, and reading on gives every line once to its end (#3970); fails_when=a part after part 1 drops the grown end in silence
  it("says where to read on in a later part when its Document grew", async () => {
    const { agent, log, longReport, grow } = await growingLog();
    const documentIds = [longReport.id, log.id];
    const first = await call<Part>(agent, "read_passages", { documentIds, part: 1 });
    const parts = first.out.parts;
    expect(parts).toBeGreaterThan(1);
    expect(first.out.documents.map((each) => each.documentId)).not.toContain(log.id);
    await grow();
    const last = await call<Part>(agent, "read_passages", {
      documentIds,
      part: parts,
      plan: first.out.plan,
    });
    expectKeptWhole(last.text, PART_BYTES);
    const read = last.out.documents.find((each) => each.documentId === log.id);
    if (!read) throw new Error("The last part doesn't hold the log.");
    expect(read.next).toBeDefined();
    expect(read.state).toMatch(/^Not the whole Document: .* passages are still to read/);
    expect(logLines(await readOnToEnd(agent, read, false))).toEqual(lines(1500));
    await agent.close();
  });

  // protects=a Meeting's Transcript that grows by 40,000 characters between the count of its parts and its last part comes in that part with where to read on, and reading on gives every remark once to the last one said (#3970); fails_when=the last part stops where its fetched text fits and says nothing more is left while the Meeting records
  it("says where to read on in a live Transcript's part after more is said", async () => {
    // Lines of everyday length, so each Passage holds several and repeats the last of the one before.
    const remarks = Array.from({ length: 200 }, (_, at) =>
      Array.from(
        { length: 6 },
        (_, k) =>
          `${k === 0 ? `Remark ${String(at + 1).padStart(3, "0")}.` : `In remark ${at + 1}`} the harbour master read figure ${(at + 1) * 97 + k * 13} at berth ${k + 1}.`,
      ).join(" "),
    );
    const { core, hear } = await startMeetingAgentsCore({ mine: remarks, theirs: remarks });
    const source = await createSourceFolder();
    const long = report(0);
    await writeSourceFile(source, `${long.name}.md`, long.text);
    const [longReport] = await linkWithoutFolderAndProcess(core, source);
    if (!longReport) throw new Error("The report wasn't read.");
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);
    const meeting = await core.createMeeting({ folderId: null });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    let said = 0;
    let transcriptId: string | null = null;
    const speak = async () => {
      hear(2000, "microphone");
      hear(1000, null);
      const transcript = await until(core, meeting.id, (now) => now.lines > said);
      said = transcript.lines;
      transcriptId = transcript.documentId;
    };
    for (let at = 0; at < 2; at += 1) await speak();
    if (transcriptId === null) throw new Error("The Transcript has no Document.");
    const documentIds = [longReport.id, transcriptId];
    const first = await call<Part>(agent, "read_passages", { documentIds, part: 1 });
    const parts = first.out.parts;
    expect(parts).toBeGreaterThan(1);
    const before = said;
    const grown = () => remarks.slice(before, said).join("").length;
    while (grown() < 40_000) await speak();
    const last = await call<Part>(agent, "read_passages", {
      documentIds,
      part: parts,
      plan: first.out.plan,
    });
    expectKeptWhole(last.text, PART_BYTES);
    const read = last.out.documents.find((each) => each.documentId === transcriptId);
    if (!read) throw new Error("The last part doesn't hold the Transcript.");
    expect(read.next).toBeDefined();
    expect(read.state).toMatch(/^Not the whole Document: .* passages are still to read/);
    const text = await readOnToEnd(agent, read, false);
    expect([...text.matchAll(/Remark (\d{3})\./g)].map((each) => Number(each[1]))).toEqual(
      lines(said),
    );
    await core.stopMeeting(meeting.id);
    await agent.close();
  });

  // protects=a Meeting's Transcript split over parts and said on before every part, each version storing every Passage under a new id, is read part by part without being named to read again, and its parts and the rest read on give every remark once to the last one said (#3970); fails_when=a later part compares Passage ids, or the text before its start that only grew, and names the Transcript as changed, or a part repeats or drops a remark
  it("reads a live Transcript split over parts while more is said before each", async () => {
    const remarks = Array.from({ length: 200 }, (_, at) =>
      Array.from(
        { length: 6 },
        (_, k) =>
          `${k === 0 ? `Remark ${String(at + 1).padStart(3, "0")}.` : `In remark ${at + 1}`} the harbour master read figure ${(at + 1) * 97 + k * 13} at berth ${k + 1}.`,
      ).join(" "),
    );
    const { core, hear } = await startMeetingAgentsCore({ mine: remarks, theirs: remarks });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);
    const meeting = await core.createMeeting({ folderId: null });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    let said = 0;
    let transcriptId: string | null = null;
    const speak = async () => {
      hear(2000, "microphone");
      hear(1000, null);
      const transcript = await until(core, meeting.id, (now) => now.lines > said);
      said = transcript.lines;
      transcriptId = transcript.documentId;
    };
    while (remarks.slice(0, said).join("").length < 45_000) await speak();
    if (transcriptId === null) throw new Error("The Transcript has no Document.");
    const documentIds = [transcriptId];
    const first = await call<Part>(agent, "read_passages", { documentIds, part: 1 });
    const parts = first.out.parts;
    expect(parts).toBeGreaterThan(1);
    const read = [first];
    for (let part = 2; part <= parts; part += 1) {
      await speak();
      read.push(
        await call<Part>(agent, "read_passages", { documentIds, part, plan: first.out.plan }),
      );
    }
    const texts: string[] = [];
    for (const each of read) {
      expectKeptWhole(each.text, PART_BYTES);
      expect(each.out.rereadIds).toBeUndefined();
      const [transcript] = each.out.documents;
      if (!transcript) throw new Error(`Part ${each.out.part} doesn't hold the Transcript.`);
      texts.push(
        each === read.at(-1) ? await readOnToEnd(agent, transcript, false) : partText(transcript),
      );
    }
    expect(
      [...texts.join("").matchAll(/Remark (\d{3})\./g)].map((each) => Number(each[1])),
    ).toEqual(lines(said));
    await core.stopMeeting(meeting.id);
    await agent.close();
  });

  // protects=a phrase search over 67 reports and a Meeting being recorded, shared as all Folders, pages on while someone speaks before every page, the Transcript sorting before the next page and found through the keyword index as it grows: no page is refused and each Document is told once (#3970, #3989); fails_when=each search reads the live Transcript again, its text changes, and every next page is refused while anyone talks, or the index misses the words just said
  it("pages a phrase search on while a Meeting before the next page is being recorded", async () => {
    const said = Array.from(
      { length: 8 },
      (_, at) => `The duty manager noted the ferry timetable, item ${at + 1}.`,
    );
    const { core, hear } = await startMeetingAgentsCore({ mine: said, theirs: said });
    const source = await createSourceFolder();
    const written = Array.from({ length: 67 }, (_, index) => report(index));
    for (const each of written) await writeSourceFile(source, `Yearly ${each.name}.md`, each.text);
    const documents = await linkWithoutFolderAndProcess(core, source);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);
    const meeting = await core.createMeeting({ folderId: null });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    let lines = 0;
    const speak = async () => {
      hear(2000, "microphone");
      hear(1000, null);
      lines = (await until(core, meeting.id, (transcript) => transcript.lines > lines)).lines;
    };
    await speak();
    const phrases = ["the harbour office counted", "the duty manager noted", "safety incidents"];
    const told: string[] = [];
    const named: string[] = [];
    let pages = 0;
    for (let from: number | undefined = 0; from !== undefined; pages += 1) {
      if (pages > 0) await speak();
      const page: Called<Found> = await call<Found>(agent, "search", { phrases, from });
      expectKeptWhole(page.text);
      told.push(...page.out.documents.map((each) => each.documentId));
      named.push(...page.out.documents.map((each) => each.document));
      from = page.out.nextFrom;
    }
    expect(pages).toBeGreaterThan(1);
    expect(lines).toBeGreaterThanOrEqual(pages);
    expect(named[0]).toMatch(/^Transcript · /);
    expect(new Set(told).size).toBe(told.length);
    expect(told).toEqual(expect.arrayContaining(documents.map((each) => each.id)));
    expect(told).toHaveLength(68);
    await core.stopMeeting(meeting.id);
    await agent.close();
  });

  // protects=a phrase search pages on by whole Document while a Document on an earlier page leaves and another arrives: no next page is refused, none is told twice, the one that arrived is told (#3970); fails_when=the next page is refused once the Documents before it changed, or a Document is skipped or repeated
  it("pages a phrase search on while Documents before the next page leave or arrive", async () => {
    const { core, agent, folder } = await reports(37);
    const phrases = ["the harbour office counted", "the duty manager noted"];
    const first = await call<Found>(agent, "search", { phrases, folderIds: [folder.id] });
    expect(first.out.nextFrom).toBeDefined();
    const told = first.out.documents.map((each) => each.documentId);
    const gone = told[0];
    if (!gone) throw new Error("No Document on the first page.");
    await core.assignDocumentGroup(gone, null);
    const written = report(150);
    const [arrived] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), `${written.name}.md`, written.text),
    ]);
    if (!arrived) throw new Error("The Document wasn't read.");
    await core.assignDocumentGroup(arrived.id, folder.id);
    for (let from = first.out.nextFrom; from !== undefined; ) {
      const page = await call<Found>(agent, "search", { phrases, folderIds: [folder.id], from });
      expectKeptWhole(page.text);
      told.push(...page.out.documents.map((each) => each.documentId));
      from = page.out.nextFrom;
    }
    expect(new Set(told).size).toBe(told.length);
    expect(told).toContain(arrived.id);
    expect(told).toHaveLength(38);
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
      expect(all.found).toHaveLength(count - 1);
      for (const entry of all.found) {
        const each = byName.get(entry.document);
        if (!each) throw new Error(`No report ${entry.document}.`);
        const quotes = (entry.sentences ?? []).map((sentence) => sentence.quote);
        expect(quotes).toEqual(["Key figures.", ...each.figures]);
        expect(entry.missing).toEqual(each.figures.length === 3 ? undefined : [parts[3]]);
      }

      const one = await searchAll(agent, {
        phrases: ["terminal carried passengers in 2025"],
        folderIds: [folder.id],
      });
      expect(one.pages).toHaveLength(1);
      expect(one.found).toHaveLength(count - 1);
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

  // protects=Documents not read yet when list_minds counts a Folder's parts are named as not read, with why, in the listing and in every part, never silently left out; once they are read, a part counted before is still served and names them as read since, by id, and part 1 asked again counts them in, a Document that failed meanwhile named as one that could not be read (#3970); fails_when=a summary from the parts leaves reports out and nothing says so, or a part counted before is refused
  it("names the Documents not read yet, and those read after the parts were counted", async () => {
    const { agent, folder, read, waiting, release } = await partlyRead(7, 11);
    const listed = await call<Listed>(agent, "list_minds", {});
    const entry = listed.out.folders.find((each) => each.id === folder.id);
    expect(entry?.documents).toBe(12);
    expect(entry?.unread).toContain("Read 7 of 12 Documents.");
    expect(entry?.unread).toContain("(still being read)");
    expect(entry?.unread).toContain("a part names any read after it was counted");
    const parts = entry?.parts ?? 0;
    expect(parts).toBeGreaterThan(0);
    const before = await Promise.all(
      Array.from({ length: parts }, (_, at) =>
        call<Part>(agent, "read_passages", {
          folderId: folder.id,
          part: at + 1,
          plan: entry?.plan,
        }),
      ),
    );
    expect(
      new Set(before.flatMap((each) => each.out.documents.map((document) => document.documentId))),
    ).toEqual(new Set(read.map((each) => each.id)));
    for (const each of before) expect(each.out.unread).toContain("Read 7 of 12 Documents.");

    const asked = { documentIds: [...read, ...waiting].map((each) => each.id) };
    const byIds = await call<Part>(agent, "read_passages", { ...asked, part: 1 });
    expect(byIds.out.unread).toContain("Read 7 of 12 Documents.");

    await release();
    const readSince = waiting.slice(0, -1).map((each) => each.id);
    const later = await call<Part>(agent, "read_passages", {
      ...asked,
      part: 2,
      plan: byIds.out.plan,
    });
    expect(later.out.sinceIds).toEqual(readSince);
    expect(later.out.unread).toBe(
      "Read 11 of 12 Documents. Not read: “Broken report” (could not be read).",
    );
    const restarted = await call<Part>(agent, "read_passages", { ...asked, part: 1 });
    expect(restarted.out.since).toBeUndefined();
    expect(restarted.out.unread).toBe(
      "Read 11 of 12 Documents. Not read: “Broken report” (could not be read).",
    );
    const counted = await Promise.all(
      Array.from({ length: parts }, (_, at) =>
        call<Part>(agent, "read_passages", {
          folderId: folder.id,
          part: at + 1,
          plan: entry?.plan,
        }),
      ),
    );
    for (const each of counted) {
      expect(each.out.parts).toBe(parts);
      expect(each.out.sinceIds).toEqual(readSince);
    }
    expect(
      new Set(counted.flatMap((each) => each.out.documents.map((document) => document.documentId))),
    ).toEqual(new Set(read.map((each) => each.id)));
    const sinceRead = await call<Part>(agent, "read_passages", {
      documentIds: counted[0]?.out.sinceIds,
      part: 1,
    });
    expect(new Set(sinceRead.out.documents.map((each) => each.documentId))).toEqual(
      new Set(readSince),
    );
    const again = await call<Listed>(agent, "list_minds", {});
    const now = again.out.folders.find((each) => each.id === folder.id);
    expect(now?.unread).toBe(
      "Read 11 of 12 Documents. Not read: “Broken report” (could not be read).",
    );
    const after = await Promise.all(
      Array.from({ length: now?.parts ?? 0 }, (_, at) =>
        call<Part>(agent, "read_passages", { folderId: folder.id, part: at + 1, plan: now?.plan }),
      ),
    );
    expect(after.every((each) => each.out.since === undefined)).toBe(true);
    expect(
      new Set(after.flatMap((each) => each.out.documents.map((document) => document.documentId))),
    ).toEqual(new Set([...read.map((each) => each.id), ...readSince]));
    await agent.close();
  });

  // protects=a Document not read, still being read or failed, is never counted as lacking a phrase and never makes "no sentence holds it", and a search and a read of one say it isn't read and why; fails_when=the AI writes that a report gives no figure when the app never read the report
  it("never counts a Document not read as lacking a phrase, in a phrase search, a search or a read", async () => {
    const { agent, folder, waiting, release } = await partlyRead(0, 12);
    const queued = await call<Found>(agent, "search", {
      phrases: ["safety incidents"],
      folderIds: [folder.id],
    });
    expect(queued.out.phrases).toEqual([{ phrase: "safety incidents", documents: 0, without: 0 }]);
    expect(queued.out.documents).toEqual([]);
    expect(queued.out.unread).toContain("Read 0 of 13 Documents.");
    expect(queued.out.unread).toContain("(still being read)");
    expect(queued.text).not.toContain("send fewer words");
    const plain = await call<{ unread?: string }>(agent, "search", {
      query: "safety incidents",
      folderIds: [folder.id],
    });
    expect(plain.out.unread).toContain("Read 0 of 13 Documents.");
    const first = waiting[0];
    if (!first) throw new Error("No Document.");
    const one = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: first.id },
    });
    expect(one.isError).toBe(true);
    expect(resultText(one)).toContain("still being read");
    const whole = await agent.callTool({
      name: "read_passages",
      arguments: { folderId: folder.id, part: 1 },
    });
    expect(whole.isError).toBe(true);
    expect(resultText(whole)).toContain("Read 0 of 13 Documents.");

    await release();
    const found = await call<Found>(agent, "search", {
      phrases: ["safety incidents"],
      folderIds: [folder.id],
    });
    expect(found.out.phrases).toEqual([{ phrase: "safety incidents", documents: 10, without: 2 }]);
    expect(found.out.documents.map((each) => each.document)).not.toContain("Broken report");
    expect(found.out.unread).toBe(
      "Read 12 of 13 Documents. Not read: “Broken report” (could not be read).",
    );
    const after = await call<{ unread?: string }>(agent, "search", {
      query: "safety incidents",
      folderIds: [folder.id],
    });
    expect(after.out.unread).toBe(found.out.unread);
    const firstPart = await call<Part>(agent, "read_passages", { folderId: folder.id, part: 1 });
    expect(firstPart.out.documents.length).toBeGreaterThan(0);
    const broken = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: waiting.at(-1)?.id },
    });
    expect(broken.isError).toBe(true);
    expect(resultText(broken)).toContain("could not be read");
    await agent.close();
  });

  // protects=each sentence counts by its place: one whose words sit inside another's is its own sentence, the same words at two places are two, and the Passages' overlap repeats none, however many short sentences it holds; fails_when="200 passengers." inside "4,200 passengers." is hidden and its phrase reported missing, a repeat is shown once and not counted, or a sentence the overlap repeats is counted twice
  it("counts each sentence by its place", async () => {
    const written = Array.from({ length: 900 }, (_, at) => `Ferry ${at + 1} ran late.`);
    const agent = await inNoFolder({
      "Ferries.md": `# Ferries\n\n${written.join(" ")}`,
      "Piers.md":
        "# Piers\n\n4,200 passengers.\n\n200 passengers.\n\nThe pier was closed.\n\nThe pier was closed.",
    });
    const found = await call<Found>(agent, "search", { phrases: ["passengers", "pier closed"] });
    const piers = found.out.documents.find((each) => each.document === "Piers");
    expect((piers?.sentences ?? []).map((each) => each.quote)).toEqual([
      "4,200 passengers.",
      "200 passengers.",
      "The pier was closed.",
      "The pier was closed.",
    ]);
    expect(piers?.more).toBeUndefined();
    expect(piers?.missing).toBeUndefined();

    const late = await call<Found>(agent, "search", { phrases: ["ran late"] });
    const ferries = late.out.documents.find((each) => each.document === "Ferries");
    let passages = 0;
    for (let next: string | null = null, first = true; first || next; first = false) {
      const part: Called<Read> = await call<Read>(
        agent,
        "read_passages",
        next ? { from: next } : { documentId: ferries?.documentId },
      );
      passages += part.out.passages.length;
      next = part.out.next;
    }
    expect(passages).toBeGreaterThan(2);
    expect((ferries?.sentences ?? []).map((each) => each.quote)).toEqual(written.slice(0, 3));
    expect(ferries?.more).toBe(written.length - 3);
    await agent.close();
  });

  // protects=a short line two Passages share is counted once, as it was written once; fails_when=the line that ends one Passage and starts the next, shorter than the overlap is looked for by, is counted twice
  it("counts a short line two Passages share once", async () => {
    const agent = await inNoFolder({
      "Gates.md": `# Gates\n\n${"Ferries ran late in the fog, ".repeat(50)}and on.\n\nThe gate closed.\n\n${"Buses waited by the quay, ".repeat(50)}and on.`,
    });
    const found = await call<Found>(agent, "search", { phrases: ["gate closed"] });
    const gates = found.out.documents.find((each) => each.document === "Gates");
    expect((gates?.sentences ?? []).map((each) => each.quote)).toEqual(["The gate closed."]);
    expect(gates?.more).toBeUndefined();
    await agent.close();
  });

  // protects=a phrase finds a sentence written with other apostrophes, quote marks or full-width forms, folded as quotes are checked, and the quote stays word for word from the Document (#3970); fails_when="o'brien" misses "O’Brien" or "2025" misses "２０２５", and a Document that holds them is said to lack them
  it("finds a phrase past other apostrophes, quote marks and full-width forms", async () => {
    const agent = await inNoFolder({
      "Crew.md":
        "# Crew\n\nCaptain O’Brien took the night sailing.\n\nThe harbour plan for ２０２５ was signed.\n\nThe mate said “all clear” at dawn.",
    });
    const found = await call<Found>(agent, "search", {
      phrases: ["o'brien took", "plan for 2025", 'said "all clear"'],
    });
    const crew = found.out.documents.find((each) => each.document === "Crew");
    expect(crew?.missing).toBeUndefined();
    expect((crew?.sentences ?? []).map((each) => each.quote)).toEqual([
      "Captain O’Brien took the night sailing.",
      "The harbour plan for ２０２５ was signed.",
      "The mate said “all clear” at dawn.",
    ]);
    await agent.close();
  });

  // protects=a phrase's words are found as whole words, as the words are read, and a sentence too long to quote never takes the place of one that can be quoted; fails_when="cat" finds "concatenate", "200 passengers" finds "4,200 passengers", or three long sentences leave the phrase with no quote at all
  it("finds whole words, and quotes a short sentence past long ones", async () => {
    const long = (at: number) =>
      `The harbour fee rose in district ${at} ${Array.from({ length: 70 }, (_, each) => `berth ${each + 1} paid more`).join(", ")}.`;
    const agent = await inNoFolder({
      "Fees.md": `# Fees\n\n${long(1)}\n\n${long(2)}\n\n${long(3)}\n\nThe harbour fee was 40 pounds.\n\nA cat sleeps. We concatenate records.\n\nThe hall held 4,200 passengers. The ferry held 200 passengers.\n\nThe toll was 12,345. The toll was 12.`,
    });
    const found = await call<Found>(agent, "search", {
      phrases: ["harbour fee", "cat", "200 passengers", "toll was 12"],
    });
    const fees = found.out.documents.find((each) => each.document === "Fees");
    expect((fees?.sentences ?? []).map((each) => each.quote)).toEqual([
      "The harbour fee was 40 pounds.",
      "A cat sleeps.",
      "The ferry held 200 passengers.",
      "The toll was 12.",
    ]);
    expect(fees?.sentences?.every((each) => each.cite !== undefined)).toBe(true);
    expect(fees?.more).toBe(3);
    await agent.close();
  });

  // protects=a phrase no Document holds is said once, with what to send instead, never as missing from every Document, and a Document holding none of the phrases is counted, not listed (#3989); fails_when=the answer lists every Document as missing it, says nothing of what to send, or lists a Document that holds nothing asked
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
    expect(some.found).toHaveLength(66);
    expect(some.pages[0]?.phrases).toEqual([
      { phrase: "passengers in 2025", documents: 66, without: 1 },
      { phrase: "harbour office planned", documents: 0, without: 67 },
    ]);
    expect(some.found.flatMap((each) => each.missing ?? [])).toEqual([]);
    expect(some.texts.join("").split("harbour office planned").length - 1).toBe(2);
    await agent.close();
  });

  // protects=a search given more phrases than one call takes searches the first 8 and names the rest by place on every page, each page within its bound, and another call with those finds them (#4033); fails_when=the call is refused whole after the AI waited to write it, a phrase past the eighth is searched or left unsaid, or the phrases left grow the answer past its bound
  it("searches the first 8 of 9 or 20 phrases and names the rest by place", async () => {
    const { agent, folder } = await reports(37);
    const first = [
      "passengers in 2025",
      "left on time",
      "harbour office counted",
      "duty manager noted",
      "since the spring review",
      "percent of the planned",
      "Key figures",
      "terminal carried",
    ];
    const quotes = (pages: Awaited<ReturnType<typeof searchAll>>) =>
      pages.found.map((each) => [
        each.document,
        (each.sentences ?? []).map((sentence) => sentence.quote),
      ]);

    const nine = await searchAll(agent, {
      phrases: [...first, "safety incidents"],
      folderIds: [folder.id],
    });
    expect(nine.pages.length).toBeGreaterThan(1);
    for (const page of nine.pages) {
      expect(page.phrases.map((each) => each.phrase)).toEqual(first);
      expect(page.left).toContain(
        "Phrase 9 of the 9 given was not searched: one call searches 8 phrases, 16 sentences in all. Search it in another call.",
      );
    }
    expect(nine.found).toHaveLength(37);
    expect(nine.texts.join("")).not.toContain("safety incidents");

    const long = Array.from(
      { length: 11 },
      (_, at) => `${"the harbour office counted berth checks and fog holds ".repeat(7)}${at}`,
    );
    const twenty = await searchAll(agent, {
      phrases: [...first, "safety incidents", ...long],
      folderIds: [folder.id],
    });
    for (const page of twenty.pages) {
      expect(page.phrases.map((each) => each.phrase)).toEqual(first);
      expect(page.left).toContain(
        "Phrases 9 to 20 of the 20 given were not searched: one call searches 8 phrases, 16 sentences in all. Search them in another call.",
      );
    }
    expect(quotes(twenty)).toEqual(quotes(nine));
    expect(twenty.texts.join("")).not.toContain("fog holds the harbour");

    const left = await call<Found>(agent, "search", {
      phrases: ["safety incidents"],
      folderIds: [folder.id],
    });
    expect(left.out.phrases).toEqual([{ phrase: "safety incidents", documents: 35, without: 2 }]);
    expect(left.out.left).toBeUndefined();
    await agent.close();
  });

  // protects=phrases that come apart into more than 16 sentences are searched whole up to 16 sentences, and of a first phrase that alone has more, its first 16; the rest is named by place (#4033); fails_when=the call is refused whole, or a phrase is searched in part without saying so
  it("searches phrases up to 16 sentences in all, and names what is left", async () => {
    const gauges = Array.from({ length: 20 }, (_, at) => `Gauge ${at + 1} read steady.`);
    const agent = await inNoFolder({ "Gauges.md": `# Gauges\n\n${gauges.join(" ")}` });
    const sentences = (from: number, to: number) =>
      gauges.slice(from, to).map((each) => each.slice(0, -1));
    const shown = (found: Found) =>
      found.documents.flatMap((each) => (each.sentences ?? []).map((sentence) => sentence.quote));

    const five = await call<Found>(agent, "search", {
      phrases: [0, 4, 8, 12, 16].map((from) => gauges.slice(from, from + 4).join(" ")),
    });
    expect(five.out.phrases.map((each) => each.phrase)).toEqual(sentences(0, 16));
    expect(shown(five.out)).toEqual(gauges.slice(0, 16));
    expect(five.out.left).toBe(
      "Phrase 5 of the 5 given was not searched: one call searches 8 phrases, 16 sentences in all. Search it in another call.",
    );

    const long = await call<Found>(agent, "search", {
      phrases: [gauges.slice(0, 18).join(" "), "Gauge 20 read steady"],
    });
    expect(long.out.phrases.map((each) => each.phrase)).toEqual(sentences(0, 16));
    expect(shown(long.out)).toEqual(gauges.slice(0, 16));
    expect(long.out.left).toBe(
      [
        "Only the first 16 sentences of phrase 1 were searched: one call searches 16 sentences in all. Search the rest of it in another call.",
        "Phrase 2 of the 2 given was not searched: one call searches 8 phrases, 16 sentences in all. Search it in another call.",
      ].join("\n"),
    );
    await agent.close();
  });

  // protects=for each phrase the sentences that hold its words in a row are shown before those with words between, and Chinese is matched by characters with the same gap, a Document holding it not counted as one without (#3989); fails_when=three sentences with figures between push out the one that says the phrase as written, or a Chinese phrase finds nothing for a figure between its characters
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
    expect(chinese.out.documents.map((each) => each.document)).not.toContain("南湾报告");
    await agent.close();
  });

  // protects=a listing of a Folder with more Documents than it names lists the rest by the Folder's documentsAfter, each once, with a count of what is left and a last page that says so, and refuses a Document's id as after by saying what to send (#3989); read_passages refuses only what has no answer (a Document with its Folder of others, a Folder with ids, a part with from or passageId, a part of nothing) by saying the call to make; fails_when=a Folder's names past the first 50 can't be listed, one is listed twice or skipped, a Document's id as after lists something, or a part is read from the wrong Documents
  it("lists a Folder's other Documents by its cursor, and says what read_passages takes", async () => {
    const { agent, folder, documents } = await reports(67);
    const listed = await call<Listed>(agent, "list_minds", {});
    const reports67 = listed.out.folders.find((each) => each.id === folder.id);
    expect(reports67?.documents).toBe(67);
    expect(reports67?.documentList.length).toBeLessThan(67);
    expect(listed.out.left).toContain("pass a Folder’s documentsAfter as after");
    const names = [...(reports67?.documentList ?? [])];
    let after = reports67?.documentsAfter;
    let lastLeft = "";
    while (after !== undefined) {
      const next = await call<Listed>(agent, "list_minds", { after });
      const entry = next.out.folders.find((each) => each.id === folder.id);
      if (!entry) throw new Error("The next page has no entry for the Folder.");
      expect(entry.documentList.length).toBeGreaterThan(0);
      names.push(...entry.documentList);
      if (entry.documentsAfter !== undefined) {
        expect(next.out.left).toBe(
          `${67 - names.length} more Documents in this Folder: pass its documentsAfter as after to list the next.`,
        );
      }
      after = entry.documentsAfter;
      lastLeft = next.out.left ?? "";
    }
    expect(lastLeft).toBe("That is the last of this Folder’s Documents.");
    expect(names.map((each) => each.id).sort()).toEqual(documents.map((each) => each.id).sort());
    const byId = await agent.callTool({
      name: "list_minds",
      arguments: { after: documents[0]?.id ?? "" },
    });
    expect(byId.isError).toBe(true);
    expect(resultText(byId)).toContain("call list_minds without after");

    const first = documents[0];
    if (!first) throw new Error("No Document.");
    for (const [args, key] of [
      [{ folderId: folder.id, documentId: first.id, part: 1 }, "agents.read.oneOrMany"],
      [{ folderId: folder.id, documentIds: [first.id], part: 1 }, "agents.read.folderOrIds"],
      [{ folderId: folder.id, from: "x", part: 1 }, "agents.read.partsOrOne"],
      [{ documentId: first.id, from: "x", part: 1 }, "agents.read.partsOrOne"],
      [{ documentId: first.id, passageId: "x", part: 1 }, "agents.read.partsOrOne"],
      [{ from: "x", part: 1 }, "agents.read.partsOrOne"],
      [{ passageId: "x", part: 1 }, "agents.read.partsOrOne"],
      [{ part: 1 }, "agents.read.partOfWhat"],
    ] as const) {
      const refused = await agent.callTool({ name: "read_passages", arguments: args });
      expect(refused.isError, JSON.stringify(args)).toBe(true);
      expect(resultText(refused)).toContain(translate("en", key));
    }
    const unplanned = await agent.callTool({
      name: "read_passages",
      arguments: { folderId: folder.id, part: 2 },
    });
    expect(unplanned.isError).toBe(true);
    expect(resultText(unplanned)).toContain(
      "There’s no plan for part 2 of these Documents: it wasn’t given, or isn’t kept any more. Read part 1 again without plan, then each later part with the plan it gives.",
    );
    await agent.close();
  });

  // protects=a call that took a Folder's only Document's id from a listing and sent it with the part and the plan the Folder's line gave reads that part, as the Folder's read does (#3970); fails_when=it is refused as mixing one Document and many, and the AI loses a round or two to find the call that works
  it("reads one Document's part by its id with its Folder's plan", async () => {
    const { agent, folder, log, grow } = await growingLog();
    await grow();
    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    const byFolder = await call<Part>(agent, "read_passages", {
      folderId: folder.id,
      part: parts,
      plan: row?.plan,
    });
    const byDocument = await call<Part & { alone?: string }>(agent, "read_passages", {
      documentId: log.id,
      part: parts,
      plan: row?.plan,
    });
    expect(byDocument.out).toEqual(byFolder.out);
    expect(byDocument.out.alone).toBeUndefined();
    const first = await call<Part>(agent, "read_passages", { documentId: log.id, part: 1 });
    expect(first.out.part).toBe(1);
    expect(first.out.documents.map((each) => each.documentId)).toEqual([log.id]);
    expect(
      await call<Part>(agent, "read_passages", {
        documentId: log.id,
        documentIds: [log.id],
        part: 1,
      }).then((each) => each.out.documents.map((document) => document.documentId)),
    ).toEqual([log.id]);
    const unplanned = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: log.id, part: 2 },
    });
    expect(unplanned.isError).toBe(true);
    expect(resultText(unplanned)).toContain(translate("en", "agents.read.planGone", { part: 2 }));
    await agent.close();
  });

  // protects=asking read_passages for one Document (by documentId or one-item documentIds) with a wider plan that holds it serves that plan's part narrowed to that Document, with the same plan and numbering, says which parts hold it on an empty part, refuses parts past the plan's end, and falls back to the Document's own plan only when the wider plan does not hold it (#3970); fails_when=a wider-plan read creates a new plan with shifted part boundaries, serves parts past the end, or refuses documentIds: [B] with planGone
  it("narrows a wider plan to one Document for documentId and documentIds, and uses its own plan only when outside that plan", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    const docA = "# Short A\n\nOpening harbour memo with berth schedules for Monday.\n";
    const docB = [
      "# Long Ledger B",
      "",
      ...Array.from(
        { length: 2_400 },
        (_, at) =>
          `Sentence ${String(at + 1).padStart(4, "0")}: Berth ${(at % 12) + 1} logged ${(at + 1) * 19} containers and tide depth ${(8 + (at % 7) * 0.4).toFixed(1)} metres during shift ${(at % 3) + 1}.`,
      ),
    ].join("\n\n");
    const docC = [
      "# Closing C",
      "",
      ...Array.from(
        { length: 320 },
        (_, at) =>
          `Appendix item ${at + 1}: Wharf crew cleared gate ${(at % 8) + 1} with ${(at + 1) * 7} pallets inspected before dusk.`,
      ),
    ].join("\n\n");
    const docOutside = "# Outside D\n\nSeparate folder summary of crane maintenance for Friday.\n";
    const added = await addAndProcess(core, [
      await writeSourceFile(source, "A Short.md", docA),
      await writeSourceFile(source, "B Ledger.md", docB),
      await writeSourceFile(source, "C Closing.md", docC),
      await writeSourceFile(source, "D Outside.md", docOutside),
    ]);
    const [aDoc, bDoc, cDoc, outsideDoc] = added;
    if (!aDoc || !bDoc || !cDoc || !outsideDoc) throw new Error("Documents weren't added.");
    const mainFolder = await core.createLibraryGroup({ name: "Harbour", description: "Main." });
    const otherFolder = await core.createLibraryGroup({ name: "Yard", description: "Other." });
    for (const each of [aDoc, bDoc, cDoc]) await core.assignDocumentGroup(each.id, mainFolder.id);
    await core.assignDocumentGroup(outsideDoc.id, otherFolder.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [mainFolder.id, otherFolder.id],
    });
    const agent = await connectLegacyAgent(launch);

    const listed = await call<Listed>(agent, "list_minds", {});
    const row = listed.out.folders.find((each) => each.id === mainFolder.id);
    const plan = row?.plan;
    const totalParts = row?.parts ?? 0;
    expect(plan).toBeDefined();
    expect(totalParts).toBeGreaterThanOrEqual(4);

    const folderParts: Part[] = [];
    for (let part = 1; part <= totalParts; part += 1) {
      folderParts.push(
        (await call<Part>(agent, "read_passages", { folderId: mainFolder.id, part, plan })).out,
      );
    }
    const bParts = folderParts
      .filter((each) => each.documents.some((doc) => doc.documentId === bDoc.id))
      .map((each) => each.part);
    const emptyPart = folderParts.find(
      (each) => !each.documents.some((doc) => doc.documentId === bDoc.id),
    )?.part;
    expect(bParts.length).toBeGreaterThanOrEqual(3);
    expect(emptyPart).toBeDefined();

    const midPart = bParts[1];
    const bFirst = bParts[0];
    const bLast = bParts.at(-1);
    if (!midPart || !bFirst || !bLast || !emptyPart || !plan) {
      throw new Error("Expected B across >=3 parts plus an empty part.");
    }
    const folderMidB = folderParts[midPart - 1]?.documents.find(
      (each) => each.documentId === bDoc.id,
    );
    if (!folderMidB) throw new Error("Missing B in middle part.");

    for (const target of [{ documentId: bDoc.id }, { documentIds: [bDoc.id] }] as const) {
      const mid = await call<Part & { alone?: string }>(agent, "read_passages", {
        ...target,
        part: midPart,
        plan,
      });
      expect(mid.out.plan).toBe(plan);
      expect(mid.out.part).toBe(midPart);
      expect(mid.out.parts).toBe(totalParts);
      expect(mid.out.alone).toBeUndefined();
      expect(mid.out.documents.map((each) => each.documentId)).toEqual([bDoc.id]);
      expect(mid.out.documents[0]).toEqual(folderMidB);
      expect(mid.out.documents[0]?.state).toContain(`plan ${plan}`);

      const collected: number[] = [];
      for (const part of bParts) {
        const res = await call<Part & { alone?: string }>(agent, "read_passages", {
          ...target,
          part,
          plan,
        });
        expect(res.out.plan).toBe(plan);
        expect(res.out.parts).toBe(totalParts);
        expect(res.out.documents.map((each) => each.documentId)).toEqual([bDoc.id]);
        const text = partText(res.out.documents[0] ?? folderMidB);
        collected.push(...[...text.matchAll(/Sentence (\d{4}):/g)].map((m) => Number(m[1])));
      }
      expect(collected).toEqual(Array.from({ length: 2_400 }, (_, i) => i + 1));

      const none = await call<Part & { alone?: string }>(agent, "read_passages", {
        ...target,
        part: emptyPart,
        plan,
      });
      expect(none.out.plan).toBe(plan);
      expect(none.out.part).toBe(emptyPart);
      expect(none.out.parts).toBe(totalParts);
      expect(none.out.documents).toEqual([]);
      expect(none.out.alone).toBe(
        translate("en", "agents.read.notInPart", {
          part: emptyPart,
          plan,
          document: bDoc.name,
          parts: translate("en", "agents.read.parts.other", { from: bFirst, to: bLast }),
        }),
      );

      for (const beyond of [totalParts + 1, 999]) {
        const refused = await agent.callTool({
          name: "read_passages",
          arguments: { ...target, part: beyond, plan },
        });
        expect(refused.isError, JSON.stringify({ target, beyond })).toBe(true);
        expect(resultText(refused)).toContain(
          translate("en", "agents.read.noSuchPart", { part: beyond, parts: totalParts }),
        );
      }
    }

    for (const target of [
      { documentId: outsideDoc.id },
      { documentIds: [outsideDoc.id] },
    ] as const) {
      const own = await call<Part & { alone?: string }>(agent, "read_passages", {
        ...target,
        part: 1,
        plan,
      });
      expect(own.out.plan).not.toBe(plan);
      expect(own.out.documents.map((each) => each.documentId)).toEqual([outsideDoc.id]);
      expect(own.out.alone).toBe(
        translate("en", "agents.read.alone.other", {
          plan,
          part: own.out.part,
          parts: own.out.parts,
          document: outsideDoc.name,
          own: own.out.plan,
        }),
      );
    }

    const privateFolder = await core.createLibraryGroup({
      name: "Private",
      description: "Closed.",
    });
    await core.assignDocumentGroup(bDoc.id, privateFolder.id);
    for (const lang of ["en", "zh-CN"] as const) {
      await core.updateSettings({ user: { language: lang } });
      for (const target of [{ documentId: bDoc.id }, { documentIds: [bDoc.id] }] as const) {
        const gone = await agent.callTool({
          name: "read_passages",
          arguments: { ...target, part: midPart, plan },
        });
        expect(gone.isError, JSON.stringify({ lang, target })).toBe(true);
        expect(resultText(gone)).toContain(
          translate(lang, "agents.read.goneAskedAll", { names: `“${bDoc.name}”` }),
        );
        expect(resultText(gone)).not.toContain("documentIds");
      }
    }

    await agent.close();
  }, 120_000);

  // protects=list_minds says a Folder is too large to count only when that Folder itself exceeds the cap; a small Folder listed after it when only the listing ran out of room gets the honest not-counted line in English and Chinese and still reads whole in one part (#3970); fails_when=the small Folder gets the "too much to count into parts here: search them" line
  it("distinguishes a Folder too large to count from a small Folder skipped when the listing ran out of room", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    const bigLine = `${"Harbour log entry recording tide depth, berth allocation and crane hours across the pier. ".repeat(6)}\n`;
    const [bigDoc, smallDoc] = await addAndProcess(core, [
      await writeSourceFile(source, "Big Ledger.md", `# Big Ledger\n\n${bigLine.repeat(8_200)}`),
      await writeSourceFile(
        source,
        "Small Note.md",
        "# Small Note\n\nBerth 4 cleared inspection on Tuesday. Crane 2 needs grease on Thursday. Fuel barges arrive at 07:00.\n",
      ),
    ]);
    if (!bigDoc || !smallDoc) throw new Error("Documents weren't added.");
    // Names sort alphabetically so Big is counted first and exhausts the listing's room before Small.
    const bigFolder = await core.createLibraryGroup({ name: "Alpha Huge", description: "Huge." });
    const smallFolder = await core.createLibraryGroup({ name: "Zeta Small", description: "Tiny." });
    await core.assignDocumentGroup(bigDoc.id, bigFolder.id);
    await core.assignDocumentGroup(smallDoc.id, smallFolder.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [bigFolder.id, smallFolder.id],
    });
    const agent = await connectLegacyAgent(launch);

    const listedEn = await call<Listed>(agent, "list_minds", {});
    const bigEn = listedEn.out.folders.find((each) => each.id === bigFolder.id);
    const smallEn = listedEn.out.folders.find((each) => each.id === smallFolder.id);
    expect(bigEn?.noParts).toBe(translate("en", "agents.list.noParts"));
    expect(smallEn?.noParts).toBe(translate("en", "agents.list.notCounted"));

    const smallPart = await call<Part>(agent, "read_passages", {
      folderId: smallFolder.id,
      part: 1,
    });
    expect(smallPart.out.parts).toBe(1);
    expect(smallPart.out.documents.map((each) => each.documentId)).toEqual([smallDoc.id]);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const listedZh = await call<Listed>(agent, "list_minds", {});
    expect(listedZh.out.folders.find((each) => each.id === bigFolder.id)?.noParts).toBe(
      translate("zh-CN", "agents.list.noParts"),
    );
    expect(listedZh.out.folders.find((each) => each.id === smallFolder.id)?.noParts).toBe(
      translate("zh-CN", "agents.list.notCounted"),
    );

    await agent.close();
  }, 120_000);

  // protects=a listing too long for one answer, cut to fit, still gives each Folder's parts and its Documents not read, and its next page keeps the count the first page gave, which a part read serves without a Document that left meanwhile (#3970); fails_when=the Folder comes without parts once its Notes don't all fit, or a part is read from a plan the agent was never given
  it("keeps a Folder's parts in a listing cut to fit", async () => {
    const { core, agent, folder, documents } = await reports(37);
    for (let at = 0; at < 300; at += 1) {
      await core.createMind({
        title: `Harbour review ${at} ${"of the terminal's sailings, staff and costs ".repeat(3)}`,
        folderId: folder.id,
      });
    }
    const listed = await call<Listed>(agent, "list_minds", {});
    expect(listed.out.left).toBeDefined();
    expect(listed.out.folders.find((each) => each.id === folder.id)?.parts).toBeGreaterThan(0);

    const after = listed.out.left?.match(/after “([^”]+)”/)?.[1];
    expect(after).toBeDefined();
    const moved = documents[0];
    if (!moved) throw new Error("No Document.");
    await core.assignDocumentGroup(moved.id, null);
    const next = await call<Listed>(agent, "list_minds", { after });
    const counted = listed.out.folders.find((each) => each.id === folder.id);
    const kept = next.out.folders.find((each) => each.id === folder.id);
    if (kept?.parts !== undefined) {
      expect(kept.parts).toBe(counted?.parts);
      expect(kept.plan).toBe(counted?.plan);
    }
    const read = await call<Part>(agent, "read_passages", {
      folderId: folder.id,
      part: 1,
      plan: counted?.plan,
    });
    expect(read.out.parts).toBe(counted?.parts);
    expect(read.out.documents.map((each) => each.documentId)).not.toContain(moved.id);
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
    const row = listed.out.folders.find((each) => each.id === folder.id);
    const parts = row?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    for (let part = 1; part <= parts; part += 1) {
      const read = await call<Part>(agent, "read_passages", {
        folderId: folder.id,
        part,
        plan: row?.plan,
      });
      for (const document of read.out.documents) expect(document.next).toBeUndefined();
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
    for (const [tool, text] of largest) {
      expectKeptWhole(text, tool === "read_passages by Folder" ? PART_BYTES : RESULT_BYTES);
    }
    // A part is filled toward the bound, not left half empty.
    expect(Buffer.byteLength(largest.get("read_passages by Folder") ?? "")).toBeGreaterThan(
      PART_BYTES / 2,
    );
    await agent.close();
  });
});
