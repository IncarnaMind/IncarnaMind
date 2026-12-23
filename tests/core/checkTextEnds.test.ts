/**
 * A check is told how the text it judges begins and ends, so it knows the day "last month" counts
 * from and who "we" is.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { textEndsIn } from "../../src/core/answers/checks/textEnds";
import { checkMailThread } from "../../src/shared/mailThread";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import {
  checkEvery,
  makeRunner,
  type Offer,
  offerIn,
  setup,
  startedIn,
} from "../helpers/checkInConversation";
import { checkingModel, isCheckRun } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import { writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { xlsxOf } from "../helpers/office";
import { called } from "../helpers/ownRunShared";
import { plainDeck } from "../helpers/pptx";
import { commented, paragraph, run, tracked, wordFile } from "../helpers/word";

const EN = Array.from(
  { length: 30 },
  (_, at) => `Pier ${at + 1} took ${at + 41} boats last month.`,
);
const ZH = Array.from({ length: 30 }, (_, at) => `${at + 1}号码头上月停靠了${at + 41}艘船。`);

type Ends = ReturnType<typeof textEndsIn>;

function endsOf(blocks: JSONContent[], set?: (doc: Y.Doc) => void): Ends {
  const doc = new Y.Doc();
  const client = { doc, blocks: doc.getXmlFragment("prosemirror") };
  writeMind(client, blocks);
  set?.(doc);
  return textEndsIn(client.blocks);
}

const all = (ends: Ends | undefined) => `${ends?.begins ?? ""}\n${ends?.ends ?? ""}`;

describe("how a text begins and ends", () => {
  it.each([
    {
      language: "en",
      lines: EN,
      title: "Harbour report",
      date: "5 January 2026",
      signed: "Kestrel Bay Harbour Office",
    },
    {
      language: "zh-CN",
      lines: ZH,
      title: "港口情况汇报",
      date: "2026年1月5日",
      signed: "红隼湾港务局",
    },
  ])("is its first and its last lines, in $language", ({ lines, title, date, signed }) => {
    const ends = endsOf([
      heading(1, title),
      note(date),
      ...lines.map((l) => note(l)),
      note(signed),
    ]);
    expect(ends?.begins.startsWith(`${title}\n${date}\n${lines[0]}`)).toBe(true);
    expect(ends?.begins.endsWith("…")).toBe(true);
    expect(ends?.begins.length).toBeLessThanOrEqual(301);
    expect(ends?.ends?.startsWith("…")).toBe(true);
    expect(ends?.ends?.endsWith(`${lines.at(-1)}\n${signed}`)).toBe(true);
    expect(ends?.ends?.length).toBeLessThanOrEqual(101);
  });

  it("is the whole of a short text, once", () => {
    expect(endsOf([heading(1, "Memo"), note("We moved in last month.")])).toEqual({
      begins: "Memo\nWe moved in last month.",
    });
    expect(endsOf([])).toBeNull();
  });

  it("never cuts a figure into another", () => {
    const long = `${"The quay is open to everyone all day. ".repeat(8).slice(0, 296)}12,800 boats${" came in".repeat(30)} and paid 45,600 pounds for ${"the year ".repeat(9)}`;
    const ends = endsOf([note(long)]);
    expect(ends?.begins).not.toMatch(/12/u);
    const zh = `${"码头全天开放欢迎大家前来参观".repeat(30).slice(0, 298)}12800艘船${"进港".repeat(60)}收费45600元${"谢谢".repeat(48)}`;
    expect(endsOf([note(zh)])?.begins).not.toMatch(/1/u);
    expect(endsOf([note(zh)])?.ends).not.toMatch(/\d/u);
  });

  it("leaves out what the check doesn't read", () => {
    const reply = [
      note("The ferry was late last month."),
      note("On Mon, 15 Dec 2025 at 09:12, Ada Okafor wrote:"),
      { ...note("x"), type: "blockquote", content: [note("It was late in 2019 too.")] },
    ];
    expect(endsOf(reply)).toEqual({ begins: "The ferry was late last month." });
    expect(all(endsOf(reply, checkMailThread))).toContain("2019");
    expect(endsOf([note("Private, 1 May 2024", { off: true }), note("We grew.")])).toEqual({
      begins: "We grew.",
    });
  });

  it("is none for a Note of several tabs, whose dates may differ", () => {
    const tab = (title: string): JSONContent => ({
      type: "noteTab",
      attrs: { id: randomUUID(), title },
    });
    const one = [tab("March"), note("3 March 2026"), note("Sales rose last month.")];
    expect(all(endsOf(one))).toContain("3 March 2026");
    expect(endsOf([...one, tab("April"), note("7 April 2026")])).toBeNull();
  });
});

const FACTS = "Every pier took more boats last month than the month before.";
const supported = () => "supported";

describe("a Check on the User's own AI", () => {
  beforeAll(buildAgentShim, 60_000);

  it("is told with every part of a file's check, never a deletion or a comment", async () => {
    const { files, checked, asked } = await checkedFilesCore(FACTS, supported);
    const { inline, comment } = commented(1, "Ada", "Sent on 9 May 2019?", run("5 January 2026"));
    const { check } = await checked(
      await writeSourceFile(
        files,
        "report.docx",
        wordFile({
          body: [
            paragraph("Harbour report", { style: "Heading1" }),
            paragraph(`${inline}${tracked("del", 2, "Ada", " (was 3 March 2018)")}`),
            ...EN.map((line) => paragraph(line)),
            paragraph("Kestrel Bay Harbour Office"),
          ].join(""),
          comments: comment,
        }),
      ),
    );
    await check.settled();
    expect(asked.textEnds.length).toBeGreaterThan(1);
    for (const ends of asked.textEnds) {
      expect(ends).toEqual(asked.textEnds[0]);
      expect(ends?.begins).toContain("Harbour report\n5 January 2026\nPier 1");
      expect(ends?.ends).toMatch(/Kestrel Bay Harbour Office$/u);
      expect(JSON.stringify(ends)).not.toMatch(/2018|2019/u);
    }
  }, 60_000);

  it("is told of a deck and of pasted text, and of no workbook", async () => {
    const { core, coast, files, checked, press, asked } = await checkedFilesCore(FACTS, supported);
    await checked(
      await writeSourceFile(
        files,
        "deck.pptx",
        plainDeck([
          { title: "Harbour update, 5 January 2026", lines: [EN[0] ?? ""] },
          { title: "Next", lines: EN.slice(1, 12) },
        ]),
      ),
    );
    expect(asked.textEnds.at(-1)?.begins).toContain("Harbour update, 5 January 2026");

    const pasted = await core.saveTextAsDocument({
      name: "Pasted text",
      text: `${EN[0]}\n\nSent on 6 January 2026`,
      mindId: null,
      conversationId: null,
    });
    await core.assignDocumentGroup(pasted.id, coast.id);
    await expect
      .poll(async () => (await core.listDocuments()).find(({ id }) => id === pasted.id)?.status)
      .toBe("ready");
    await press({ kind: "file", documentId: pasted.id });
    expect(asked.textEnds.at(-1)).toEqual({ begins: `${EN[0]}\nSent on 6 January 2026` });

    const before = asked.textEnds.length;
    await checked(
      await writeSourceFile(
        files,
        "boats.xlsx",
        xlsxOf([
          {
            name: "Boats",
            rows: [
              ["Pier", "Boats"],
              ["Pier 1", 41],
              ["Pier 2", 42],
            ],
          },
        ]),
      ),
    );
    expect(asked.textEnds.length).toBeGreaterThan(before);
    expect(asked.textEnds.slice(before).every((ends) => ends === undefined)).toBe(true);
  }, 90_000);

  it("is told again when only a changed sentence of a Note is checked", async () => {
    const { core, coast, press, asked } = await checkedFilesCore(FACTS, supported);
    const mind = await core.createMind({ title: "Harbour, 5 January 2026", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Our piers"), ...EN.slice(0, 20).map((line) => note(line))]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(asked.textEnds[0]?.begins).toMatch(/^Harbour, 5 January 2026\nOur piers\nPier 1 /u);

    const before = asked.sentences.length;
    const changed = "Pier 10 took 99 boats last month.";
    editMind(client, (blocks) => blocks.map((each, at) => (at === 10 ? note(changed) : each)));
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(asked.sentences.slice(before)).toEqual([changed]);
    expect(asked.textEnds.at(-1)).toEqual(asked.textEnds[0]);
  }, 90_000);

  it("is told in a Note's conversation", async () => {
    const offers: (Offer | null)[] = [];
    const own = makeRunner(async (agent, request) => {
      offers.push(offerIn(request));
      return checkEvery(agent, request);
    });
    const { ends, press } = await setup(own.adapter);
    startedIn(await press());
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(offers[0]).toMatchObject({
      textEnds: { begins: expect.stringMatching(/^Kestrel notes\nThe 07:40 crossing/u) },
    });
  }, 60_000);

  it("is told by a connected AI's own check, page after page", async () => {
    const { core, coast } = await checkedFilesCore(FACTS, supported);
    const { launch } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [coast.id],
      propose: true,
    });
    const lines = Array.from({ length: 700 }, (_, at) => `Berth ${at + 1} took ${at + 9} boats.`);
    const agent = await connectLegacyAgent(launch);
    const markdown = ["5 January 2026", ...lines].join("\n\n");
    const made = await called(agent, "create_mind", {
      title: "Harbour",
      folderId: coast.id,
      markdown,
    });
    const { mindId } = made.given as { mindId?: string };
    const first = await called(agent, "check_mind_yourself", { mindId });
    expect(first.given.textEnds?.begins).toMatch(/^Harbour\n5 January 2026\nBerth 1 /u);
    expect(first.given.textEnds?.ends).toMatch(/Berth 700 took 708 boats\.$/u);
    const next = await called(agent, "report_check", {
      mindId,
      task: first.given.task,
      results: (first.given.sentences ?? []).map(({ n }) => ({ n, verdict: "nothing to check" })),
    });
    expect(next.given.sentences?.length).toBeGreaterThan(0);
    expect(next.given.textEnds).toEqual(first.given.textEnds);
    await agent.close();
  }, 90_000);
});

describe("a check with IncarnaMind's own model", () => {
  it("is told in a check of the whole Note, and not in one of a sentence", async () => {
    const calls: ModelCall[] = [];
    const { core, client, mind } = await setUpWithDocuments(checkingModel({}, calls), [
      { name: "Piers.md", contents: EN.join("\n") },
    ]);
    const blocks = [heading(1, "Harbour"), note("5 January 2026"), ...EN.map((line) => note(line))];
    writeMind(client, blocks);
    await client.settled();
    const last = blocks.at(-1)?.attrs?.id as string;
    await core.checkSentences({
      requestId: randomUUID(),
      mindId: mind.id,
      action: "check-against-documents",
      from: { blockId: last, offset: 0 },
      to: { blockId: last, offset: 5 },
    });
    expect(calls.find(isCheckRun)?.prompt).not.toContain("text-ends>");

    calls.length = 0;
    await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "all" });
    const sent = calls.find(isCheckRun)?.prompt ?? "";
    const told = sent.match(/<text-ends>\n([\s\S]*?)\n<\/text-ends>/u)?.[1];
    expect(told).toMatch(/^Harbour\n5 January 2026\nPier 1 /u);
    expect(told?.endsWith(EN.at(-1) ?? "")).toBe(true);
  }, 60_000);
});
