/** A sentence that links to a web page is judged by that page once it is among the Documents (#5152). */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import * as Y from "yjs";
import { linksGiven, linksNow } from "../../src/core/answers/checks/linkedDocuments";
import { checkedSentences, wordsOf } from "../../src/core/answers/checks/sentences";
import type { PageFetch } from "../../src/core/documents/web/fetch";
import { textBlocks } from "../../src/core/proposals/write";
import { pagesNotAdded } from "../../src/renderer/src/editor/linkedPages";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";
import { buildAgentShim } from "../helpers/agents";
import { checkingCore } from "../helpers/checkedFiles";
import { addAndProcess, createSourceFolder, waitForProcessing } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { pageHtml, type SiteLanguage } from "../helpers/linkedBriefing";
import { connectToMind } from "../helpers/mindClient";
import { NUMBERING, note, noteMark, paragraph, run, table, wordFile } from "../helpers/word";

const SITE = "https://www.kestrelbay.example";
const HYPERLINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";

const PAD = {
  en: "The council publishes this page for residents, visitors and the press, and keeps it up to date while the timetable changes. Questions about it go to the transport desk at the town hall, which answers on weekdays.",
  "zh-CN":
    "市政府为市民、游客和媒体发布本页，并在时刻表变动期间持续更新。如有疑问，请联系市政厅交通处，工作日上午九点至下午四点接受咨询，工作人员会尽快回复，并在三个工作日内给出书面答复。",
} as const;

const SAID = {
  en: {
    fare: ["The single fare is £4.20 since April."],
    fares: [
      "Fares from April",
      "The new tickets are sold on both piers, at the gates and on board.",
    ],
    berths: ["Berths at the harbour", "Kestrel Bay opened 40 berths in May."],
    night: ["The night service", "The night service carries 86 passengers on an average evening."],
    staff: ["Ferry staff", "Ferry staff grew to 57 people."],
    paper: "The single fare is £4.20 since April, the minutes of the council say.",
    both: "The night service carries 86 passengers and ferry staff grew to 57 people.",
    name: "Kestrel Bay opened 40 berths in May.",
    footnoted: "The night service carries 86 passengers on an average evening.",
    numbered: "Ferry staff grew to 57 people [2].",
    unsaved: "The council held 12 public meetings.",
    row: ["Night passengers", "86"],
    list: "Sources",
    entries: [
      "[1] Kestrel Bay Council. The night service. 2025.",
      "[2] Ferry staff, the council's page",
    ],
    words: {
      fare: "single fare",
      night: "night service",
      staff: "ferry staff",
      name: "Kestrel Bay",
    },
  },
  "zh-CN": {
    fare: ["四月起单程票价为4.20元。"],
    fares: ["四月起的票价", "新票在两个码头的闸口和船上均有出售。"],
    berths: ["港口泊位", "星港五月启用了40个泊位。"],
    night: ["夜间航班", "夜间航班平均每晚运送86名乘客。"],
    staff: ["渡轮员工", "渡轮员工增加到57人。"],
    paper: "市议会会议纪要写明，四月起单程票价为4.20元。",
    both: "夜间航班运送86名乘客，渡轮员工增加到57人。",
    name: "星港五月启用了40个泊位。",
    footnoted: "夜间航班平均每晚运送86名乘客。",
    numbered: "渡轮员工增加到57人[2]。",
    unsaved: "市政府召开了12次公开会议。",
    row: ["夜间乘客", "86"],
    list: "资料来源",
    entries: ["[1] 星港市政府. 夜间航班. 2025.", "[2] 渡轮员工，市政府网页"],
    words: { fare: "单程票价", night: "夜间航班", staff: "渡轮员工", name: "星港" },
  },
} as const;

const siteFetch =
  (language: SiteLanguage, heard: string[]): PageFetch =>
  async (address) => {
    heard.push(address);
    const { pathname } = new URL(address);
    const said = SAID[language];
    const page = {
      "/fares": said.fares,
      "/berths": said.berths,
      "/night": said.night,
      "/staff": said.staff,
    }[pathname];
    const [title = "", text = ""] = page ?? [];
    const body = page
      ? pageHtml({ title, paragraphs: [PAD[language], text, PAD[language]] }, language)
      : "Not found";
    const response = new Response(body, {
      status: page ? 200 : 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
    Object.defineProperty(response, "url", { value: address });
    return response as Awaited<ReturnType<PageFetch>>;
  };

/** The draft in Word: links on words, in a footnote and in its numbered list. */
function draft(language: SiteLanguage): Buffer {
  const said = SAID[language];
  const rels: string[] = [];
  const link = (path: string, words: string) => {
    const id = `rIdLink${rels.length + 1}`;
    rels.push(
      `<Relationship Id="${id}" Type="${HYPERLINK}" Target="${SITE}${path}" TargetMode="External"/>`,
    );
    return `<w:hyperlink r:id="${id}">${run(words, { u: true })}</w:hyperlink>`;
  };
  /** `text` with each of `linked` a link. */
  const line = (text: string, linked: readonly (readonly [string, string])[]) => {
    let rest = text;
    const parts = linked.flatMap(([words, path]) => {
      const at = rest.indexOf(words);
      const before = rest.slice(0, at);
      rest = rest.slice(at + words.length);
      return [before ? run(before) : "", link(path, words)];
    });
    return paragraph(`${parts.join("")}${run(rest)}`);
  };
  const { words } = said;
  return wordFile({
    body: [
      line(said.fare[0], [[words.fare, "/fares?from=draft"]]),
      line(said.both, [
        [words.night, "/night"],
        [words.staff, "/staff/"],
      ]),
      line(said.name, [[words.name, "/berths"]]),
      paragraph(`${run(said.footnoted)}${noteMark("footnote", 1)}`),
      paragraph(said.numbered),
      line(said.unsaved, [[said.unsaved.slice(0, 4), "/meetings"]]),
      table([[said.row[0], line(said.row[1], [[said.row[1], "/night"]])]]),
      paragraph(said.list, { style: "Heading1" }),
      paragraph(said.entries[0]),
      line(said.entries[1], [[said.entries[1].slice(4), "/staff"]]),
    ].join(""),
    footnotes: note("footnote", 1, [`${SITE}/night`]),
    rels: rels.join(""),
  });
}

async function setUp(language: SiteLanguage) {
  const heard: string[] = [];
  const started = await checkingCore(() => "supported", undefined, {
    webPages: { fetch: siteFetch(language, heard) },
  });
  const { core } = started;
  const folder = await core.createLibraryGroup({ name: "Ferries", description: "" });
  const other = await core.createLibraryGroup({ name: "Other", description: "" });
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const add = async (name: string, bytes: Buffer | string) => {
    const path = join(await createSourceFolder(), name);
    await writeFile(path, bytes);
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Not added.");
    await core.assignDocumentGroup(document.id, folder.id);
    return document;
  };
  const save = async (path: string, folderId = folder.id) => {
    const saved = await core.saveWebPage({ address: `${SITE}${path}`, folderId });
    if (saved.outcome !== "saved") throw new Error(`${path} wasn't saved.`);
    await waitForProcessing(core, [saved.document.id], 60_000);
    return saved.document;
  };
  await add("Minutes.md", `${SAID[language].paper}\n\n${PAD[language]}`);
  const file = await add("Draft.docx", draft(language));
  const press = () => started.press({ kind: "file", documentId: file.id });
  /** How each sentence shows, read with the Documents as they are now, as the window reads it. */
  const shown = async () => {
    const { blocks, targetId } = await connectToFileCheck(core, file.id);
    const versions = versionsNow(await core.listDocuments());
    const { lines } = await core.judgedWithNow(targetId);
    return new Map(
      checkedSentences(blocks).map(({ sentence, check }) => [
        sentence.replace("\uFFFC", "").trim(),
        {
          check,
          shown: claimCheckShown(check, {
            footing: "not-yet-known",
            text: check.text,
            versions,
            folderId: folder.id,
            scope: null,
            judgedWith: () => lines[check.id] ?? null,
          }),
        },
      ]),
    );
  };
  return {
    ...started,
    pressItem: started.press,
    file,
    folder,
    other,
    add,
    save,
    press,
    shown,
    heard,
  };
}

beforeAll(buildAgentShim, 60_000);

// protects=each link of a sentence is told with the Document it leads to and the words it stands on, that Document's Passages come first, and no address goes along; fails_when=a link in a footnote or a numbered list is lost, a page outside the Folder or not saved is told, or the address is sent
test.each(["en", "zh-CN"] as const)(
  "a check is told which Document each link leads to, by name (%s)",
  async (language) => {
    const said = SAID[language];
    const { core, asked, other, save, press, shown } = await setUp(language);
    const fares = await save("/fares?from=draft");
    const night = await save("/night");
    const staff = await save("/staff");
    const berths = await save("/berths");
    await core.assignDocumentGroup(berths.id, other.id);
    await press();

    const linksOf = (text: string) => asked.given.find((each) => each.text.startsWith(text))?.links;
    expect(linksOf(said.fare[0])).toEqual([{ on: said.words.fare, document: fares.name }]);
    expect(linksOf(said.both)).toEqual([
      { on: said.words.night, document: night.name },
      { on: said.words.staff, document: staff.name },
    ]);
    expect(linksOf(said.footnoted)).toEqual([{ on: "footnote", document: night.name }]);
    expect(linksOf(said.numbered)).toEqual([{ on: "[2]", document: staff.name }]);
    expect(linksOf(said.row[0])).toEqual([{ on: said.row[1], document: night.name }]);
    expect(linksOf(said.name)).toBeUndefined();
    expect(linksOf(said.unsaved)).toBeUndefined();
    expect(JSON.stringify(asked.given.map(({ links }) => links))).not.toContain("kestrelbay");
    expect(asked.how.join("\n")).toContain("An item's `links` say");

    // The minutes state the fare word for word; the page it links to says nothing of it.
    const fare = (await shown()).get(said.fare[0]);
    expect(fare?.check.evidence?.documentId).toBe(fares.id);
    for (const [sentence, each] of await shown())
      expect(each.shown.state, sentence).not.toBe("needs-recheck");
  },
  60_000,
);

// protects=a result stands no longer once the page its sentence links to comes in, until it is checked again; fails_when=the old result goes on showing, one that links to no new page is asked again too, or the new result is out of date at once
test.each(["en", "zh-CN"] as const)(
  "a page added after the check asks for its sentences again, and only for them (%s)",
  async (language) => {
    const said = SAID[language];
    const { asked, save, press, shown } = await setUp(language);
    await save("/night");
    await press();
    const before = await shown();
    expect(before.get(said.fare[0])?.shown).toEqual({ state: "supported" });

    await save("/fares?from=draft");
    const after = await shown();
    expect(after.get(said.fare[0])?.shown).toEqual({
      state: "needs-recheck",
      why: "linked-page",
    });
    expect(after.get(said.footnoted)?.shown).toEqual({ state: "supported" });

    asked.sentences.length = 0;
    await press();
    expect(asked.sentences).toEqual([said.fare[0]]);
    expect((await shown()).get(said.fare[0])?.shown).toEqual({ state: "supported" });
  },
  60_000,
);

test("a check with no linked page among its Documents is told nothing of links", async () => {
  const { asked, press } = await setUp("en");
  await press();
  expect(asked.given.every(({ links }) => links === undefined)).toBe(true);
  expect(asked.how.join("\n")).not.toContain("`links`");
}, 60_000);

// protects=a row's result stands no longer once a link in any of its cells leads to another page, or is taken out; fails_when=only the first cell's links are compared, so the row keeps a result from a page it no longer links to
test("a row is asked again once a link in one of its cells changes or comes in", () => {
  const words = "Night service 86 passengers";
  const rowOf = (path: string | null) => {
    const blocks = new Y.Doc().getXmlFragment("content");
    const cells = ["Night service", "86 passengers"].map((text, index) => {
      const cell = new Y.XmlElement("tableCell");
      const line = new Y.XmlElement("paragraph");
      line.setAttribute("id", `cell-${index}`);
      const said = new Y.XmlText();
      said.insert(0, text, index === 1 && path ? { link: { href: `${SITE}${path}` } } : {});
      line.insert(0, [said]);
      cell.insert(0, [line]);
      return { cell, line };
    });
    const row = new Y.XmlElement("tableRow");
    row.insert(
      0,
      cells.map(({ cell }) => cell),
    );
    const table = new Y.XmlElement("table");
    table.insert(0, [row]);
    blocks.insert(0, [table]);
    const element = cells[0]?.line;
    if (!element) throw new Error("No cell.");
    return { element, from: 0, to: "Night service".length, text: words };
  };
  const given = linksGiven(
    rowOf("/night"),
    () => words,
    () => ["night-page"],
  );
  expect(given.links).toContain("night-page");
  const now = (path: string | null) => linksNow(given, rowOf(path), () => words);
  expect(now("/night")).toEqual(given);
  expect(now("/staff")).not.toEqual(given);
  expect(now(null)).not.toEqual(given);

  const without = linksGiven(
    rowOf(null),
    () => words,
    () => [],
  );
  expect(linksNow(without, rowOf(null), () => words)).toEqual(without);
  expect(linksNow(without, rowOf("/night"), () => words)).not.toEqual(without);
  // One from before results kept their links says nothing of them.
  expect(linksNow({ frame: "a" }, rowOf("/night"), () => words)).toEqual({});
});

// protects=a number that stands for an item of a list Word numbers leads to the page that item links to, its title alone being enough, also where the number is typed too; fails_when=only a number typed before the item is read, or an item with both is lost
test.each([
  ["en", ""],
  ["zh-CN", ""],
  ["en", ", typed too"],
] as const)(
  "a number leads to the page of an item in a list Word numbers (%s%s)",
  async (language, typed) => {
    const said = SAID[language];
    const { asked, save, add, pressItem } = await setUp(language);
    const staff = await save("/staff");
    const items = [
      [said.night[0], "/night"],
      [said.staff[0], "/staff"],
    ] as const;
    const file = await add(
      "Numbered.docx",
      wordFile({
        body: [
          paragraph(said.numbered),
          paragraph(said.list, { style: "Heading1" }),
          ...items.map(([title], index) =>
            paragraph(
              `${typed && run(`[${index + 1}] `)}<w:hyperlink r:id="link${index}">${run(title)}</w:hyperlink>`,
              { numId: 2 },
            ),
          ),
        ].join(""),
        numbering: NUMBERING,
        rels: items
          .map(
            ([, path], index) =>
              `<Relationship Id="link${index}" Type="${HYPERLINK}" Target="${SITE}${path}" TargetMode="External"/>`,
          )
          .join(""),
      }),
    );
    await pressItem({ kind: "file", documentId: file.id });
    expect(asked.given.find(({ text }) => text === said.numbered)?.links).toEqual([
      { on: "[2]", document: staff.name },
    ]);
  },
  60_000,
);

/** An open Note, whose links the User writes and takes out, and how its results show. */
async function openNote({ core, folder }: Awaited<ReturnType<typeof setUp>>, mindId: string) {
  const client = await connectToMind(core, mindId);
  const link = (text: string, words: string, path: string | null) => {
    let found = 0;
    for (const { element } of textBlocks(client.blocks))
      for (const each of element.toArray())
        if (each instanceof Y.XmlText && wordsOf(element) === text) {
          each.format(text.indexOf(words), words.length, {
            link: path === null ? null : { href: `${SITE}${path}` },
          });
          found++;
        }
    if (found !== 1) throw new Error(`${text} is in the Note ${found} times.`);
  };
  const shown = async () => {
    await client.settled();
    const { lines: judged } = await core.judgedWithNow(mindId);
    const versions = versionsNow(await core.listDocuments());
    return checkedSentences(client.blocks).map(({ sentence, check }) => {
      const { state, ...rest } = claimCheckShown(check, {
        footing: "not-yet-known",
        text: check.text,
        versions,
        folderId: folder.id,
        scope: null,
        judgedWith: () => judged[check.id] ?? null,
      });
      return [
        sentence.replace("\uFFFC", "").trim(),
        "why" in rest ? `${state} (${rest.why})` : state,
      ];
    });
  };
  return { client, link, shown };
}

/** A Note of `lines`, in the ferry folder. */
async function noteOf(language: SiteLanguage, lines: readonly string[]) {
  const started = await setUp(language);
  const { core, folder } = started;
  const mind = await core.createMind({ title: "Notes", folderId: folder.id });
  const note = await openNote(started, mind.id);
  note.client.doc.transact(() => {
    note.client.blocks.insert(
      0,
      lines.map((text) => {
        const block = new Y.XmlElement("paragraph");
        block.setAttribute("id", randomUUID());
        const said = new Y.XmlText();
        said.insert(0, text);
        block.insert(0, [said]);
        return block;
      }),
    );
  });
  await note.client.settled();
  return {
    ...started,
    ...note,
    press: () => started.pressItem({ kind: "note", mindId: mind.id }),
  };
}

// protects=a link the User adds to a sentence that had none asks for that sentence again, and only it, and a result is not out of date for a link taken out again; fails_when=the old result goes on standing though the page it now links to never judged it
test.each(["en", "zh-CN"] as const)(
  "a link added after the check asks for its sentence again (%s)",
  async (language) => {
    const said = SAID[language];
    const { asked, save, link, shown, press } = await noteOf(language, [
      said.fare[0],
      said.footnoted,
    ]);
    await save("/night");
    await press();
    const stands = [
      [said.fare[0], "supported"],
      [said.footnoted, "supported"],
    ];
    expect(await shown()).toEqual(stands);

    link(said.fare[0], said.words.fare, "/night");
    expect(await shown()).toEqual([
      [said.fare[0], "needs-recheck (linked-page)"],
      [said.footnoted, "supported"],
    ]);
    link(said.fare[0], said.words.fare, null);
    expect(await shown()).toEqual(stands);

    link(said.fare[0], said.words.fare, "/night");
    await shown();
    asked.sentences.length = 0;
    await press();
    expect(asked.sentences).toEqual([said.fare[0]]);
    expect(await shown()).toEqual(stands);
  },
  60_000,
);

// protects=a page the User saved in the browser and added as a file is the page a sentence links to, told by the address the file itself names, with nothing fetched; fails_when=it stays missing, or the site is asked
test.each(["en", "zh-CN"] as const)(
  "a page saved by the browser is the page a sentence links to (%s)",
  async (language) => {
    const said = SAID[language];
    const { core, asked, add, press, shown, heard } = await setUp(language);
    const html = pageHtml(
      { title: said.fares[0], paragraphs: [PAD[language], said.fares[1], PAD[language]] },
      language,
    ).replace("<html", `<!-- saved from url=(0040)${SITE}/fares?from=draft#top -->\n<html`);
    await press();
    expect((await shown()).get(said.fare[0])?.shown).toEqual({ state: "supported" });

    const file = await add("Fares.html", html);
    expect(pagesNotAdded([`${SITE}/fares?from=draft`], await core.listDocuments())).toEqual([]);
    expect((await shown()).get(said.fare[0])?.shown).toEqual({
      state: "needs-recheck",
      why: "linked-page",
    });
    await press();
    expect(asked.given.findLast(({ text }) => text === said.fare[0])?.links).toEqual([
      { on: said.words.fare, document: file.name },
    ]);
    expect(heard).toEqual([]);
  },
  60_000,
);

// protects=a row's result from a file's check stands in the Note made from the file, whichever of its cells holds the link, until that link changes; fails_when=the row is asked again as soon as the file is opened as a Note, or a changed link goes unnoticed there
test.each(["en", "zh-CN"] as const)(
  "a file's row keeps its result in the Note made from it until its link changes (%s)",
  async (language) => {
    const said = SAID[language];
    const started = await setUp(language);
    await started.save("/night");
    await started.press();
    const made = await started.core.editFileAsNote({ kind: "file", documentId: started.file.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const { link, shown } = await openNote(started, made.mind.id);
    const row = async () =>
      (await shown()).filter(([sentence]) => sentence === said.row[0]).map(([, state]) => state);
    expect(await row()).toEqual(["supported"]);

    link(said.row[1], said.row[1], "/staff");
    expect(await row()).toEqual(["needs-recheck (linked-page)"]);
    link(said.row[1], said.row[1], "/night");
    expect(await row()).toEqual(["supported"]);
    link(said.row[1], said.row[1], null);
    expect(await row()).toEqual(["needs-recheck (linked-page)"]);
  },
  60_000,
);
