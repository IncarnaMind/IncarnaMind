/** What the User's own Notes and their check records say once somebody else has them (#5062). */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import type { Verdict } from "../helpers/checkedFiles";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { createTempDataFolder } from "../helpers/core";
import { parseCsv } from "../helpers/csv";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";
import { paragraph, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

beforeAll(buildAgentShim, 60_000);

const WORDS = {
  en: {
    facts: "The ferry carried 412,000 passengers in 2025.\n\nThe harbour has 42 moorings.",
    wrong: "The ferry carried 421,000 passengers in 2025.",
    right: "The harbour has 42 moorings.",
    head: ["Pier", "2024", "2025"],
    row: ["North pier", "390,000", "412,000"],
    cells: ["North pier — 2024: 390,000", "North pier — 2025: 412,000"],
    whole: "North pier — 2024: 390,000; 2025: 412,000",
    author: "The author’s own text",
    see: "See the plan",
    checkedLine: "Citations checked with IncarnaMind",
    body: "Revenue rose to 4.2 million in 2025.",
    from: "4.2 million",
    to: "4.8 million",
  },
  "zh-CN": {
    facts: "2025年渡轮共运送旅客41.2万人次。\n\n港口共有42个泊位。",
    wrong: "2025年渡轮共运送旅客42.1万人次。",
    right: "港口共有42个泊位。",
    head: ["码头", "2024年", "2025年"],
    row: ["北码头", "390,000", "412,000"],
    cells: ["北码头 — 2024年: 390,000", "北码头 — 2025年: 412,000"],
    whole: "北码头 — 2024年: 390,000; 2025年: 412,000",
    author: "作者自己的文字",
    see: "见计划",
    checkedLine: "引用已由 IncarnaMind 核对",
    body: "2025年收入增至4.2亿元。",
    from: "4.2亿元",
    to: "4.8亿元",
  },
} as const;

const HEADER = {
  sectPr: '<w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="11906" w:h="16838"/>',
};

const replaced =
  (from: string, to: string) =>
  (node: JSONContent): JSONContent => ({
    ...node,
    ...(node.text !== undefined && { text: node.text.replaceAll(from, to) }),
    ...(node.content && { content: node.content.map(replaced(from, to)) }),
  });

const tableOf = (head: readonly string[], row: readonly string[]): JSONContent => {
  const cells = (type: string, texts: readonly string[]) => ({
    type: "tableRow",
    content: texts.map((text) => ({
      type,
      attrs: { colspan: 1, rowspan: 1 },
      content: [note(text)],
    })),
  });
  return {
    type: "table",
    attrs: { id: randomUUID() },
    content: [cells("tableHeader", head), cells("tableCell", row)],
  };
};

describe.each(["en", "zh-CN"] as const)("somebody else reads, %s", (language) => {
  const words = WORDS[language];
  const setUp = async (verdict: Verdict = () => "not found") => {
    const files = await checkedFilesCore(words.facts, verdict);
    const { core, coast } = files;
    await core.updateSettings({ user: { language } });
    await core.setOutputLocation(await createTempDataFolder());
    const noteOf = async (title: string, blocks: JSONContent[]) => {
      const { id } = await core.createMind({ title });
      const client = await connectToMind(core, id);
      writeMind(client, blocks);
      await core.moveToFolder({ mindIds: [id], documentIds: [], folderId: coast.id });
      await client.settled();
      return id;
    };
    const recordOf = async (targetId: string) => {
      const out = await createTempDataFolder();
      await core.setOutputLocation(out);
      const record = await core.saveCheckRecord(targetId);
      if (record.status !== "saved") throw new Error(record.status);
      const csv = readdirSync(out).find((name) => name.endsWith(".csv"));
      if (!csv) throw new Error("No record was saved.");
      return parseCsv(readFileSync(join(out, csv), "utf8")).filter((row) => row.length > 2);
    };
    return { ...files, noteOf, recordOf };
  };

  // protects=whoever gets a check record finds the cell a result is about, and the figure (#5062); fails_when=a table's row or cell is named without its row, its column or its figure
  test("which cell of a table each result is about, in a Note's record and a file's", async () => {
    const { core, checked, files, noteOf, press, recordOf } = await setUp();
    const mindId = await noteOf("Memo", [tableOf(words.head, words.row), note(words.wrong)]);
    await press({ kind: "note", mindId });
    const said = (await recordOf(mindId)).map((row) => row[1]);
    expect(said).toEqual(expect.arrayContaining([...words.cells, words.wrong]));

    const { check } = await checked(
      await writeSourceFile(
        files,
        "Report.docx",
        wordFile({
          body: table([words.head, words.row]).replace(
            "<w:tr>",
            "<w:tr><w:trPr><w:tblHeader/></w:trPr>",
          ),
        }),
      ),
    );
    expect((await recordOf(check.targetId)).map((row) => row[1])).toContain(words.whole);
    core.close();
  });

  // protects=the receiver never takes the author's words for their own (#5062); fails_when=a check record calls them "your text"
  test("whose words a check record lists", async () => {
    const { core, noteOf, press, recordOf } = await setUp();
    const mindId = await noteOf("Memo", [note(words.wrong)]);
    await press({ kind: "note", mindId });
    const [row] = (await recordOf(mindId)).filter((each) => each[1] === words.wrong);
    expect(row).toContain(words.author);
    core.close();
  });

  // protects=no link in an exported file opens nothing (#5062); fails_when=a Markdown file keeps the app's own link to another Note, or loses a web page's
  test("a link to another Note as its words, and a web page's as a link", async () => {
    const { core, noteOf } = await setUp();
    const plan = await noteOf("Plan", [note(words.right)]);
    const linked = (text: string, href: string): JSONContent => ({
      type: "paragraph",
      content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }],
    });
    const mindId = await noteOf("Memo", [
      linked(words.see, `incarnamind://note/${plan}`),
      linked(words.right, "https://example.com/"),
    ]);
    const { data } = await core.exportMind(mindId, { format: "markdown" });
    const lines = new TextDecoder().decode(data).split("\n");
    expect(lines).toContain(words.see);
    expect(lines).toContain(`[${words.right}](https://example.com/)`);
    core.close();
  });

  // protects=a page says its Citations were checked only when it has one (#5062); fails_when=the line is on a page without a Citation, or the switch moves
  test("nothing of checked Citations on a page that has none", async () => {
    const { core, noteOf } = await setUp();
    const mindId = await noteOf("Memo", [note(words.right)]);
    const { data } = await core.exportMind(mindId, { format: "share-page", checkedLine: true });
    expect(new TextDecoder().decode(data)).not.toContain(words.checkedLine);
    core.close();
  });

  // protects=whoever exports several Notes is told what their files say, as with one (#5062); fails_when=names in check comments, a source left unnamed or an old figure still there goes unsaid, or a source in two files counts twice
  test("what the files of several Notes tell, summed, and only what is true", async () => {
    const { core, coast, files, noteOf, press } = await setUp((text) =>
      text.includes(words.wrong) ? "contradicted" : "nothing to check",
    );
    const memo = await noteOf("Memo", [note(words.wrong)]);
    const second = await noteOf("Second", [note(words.wrong)]);
    for (const mindId of [memo, second]) await press({ kind: "note", mindId });

    const { mindId: report, client } = await importWordBytes(
      core,
      await createTempDataFolder(),
      wordFile({
        body: paragraph(words.body),
        headers: { rIdH1: paragraph(words.from) },
        ...HEADER,
      }),
      { name: "Report.docx", origin: "own" },
    );
    editMind(client, (blocks) => blocks.map(replaced(words.from, words.to)));
    await client.settled();
    await core.moveToFolder({ mindIds: [report], documentIds: [], folderId: coast.id });

    const [secret] = await addAndProcess(core, [
      await writeSourceFile(files, "Ledger.txt", words.right),
    ]);
    if (!secret) throw new Error("The source wasn't added.");
    const walled = await core.createLibraryGroup({ name: "Client", description: "" });
    await core.updateLibraryGroup(walled.id, {
      name: "Client",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(secret.id, walled.id);
    const citing: JSONContent = {
      type: "paragraph",
      content: [
        { type: "text", text: words.right },
        {
          type: "citation",
          attrs: {
            passageId: "p",
            documentId: secret.id,
            documentName: secret.name,
            contentHash: secret.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: words.right,
            check: "found",
            checkReason: null,
          },
        },
      ],
    };
    const cited = [await noteOf("Cites", [citing]), await noteOf("Cites too", [citing])];

    // One alone says the same to the window, and keeps which Documents went unnamed to itself.
    const alone = async (mindId: string) => {
      const options = { format: "docx", commentFailedChecks: true } as const;
      const saved = await core.saveMindExport(mindId, options);
      if (saved.status !== "saved") throw new Error(saved.status);
      const again = await core.rewriteMindExport(mindId, options, saved.file.path);
      const made = await core.exportMind(mindId, options);
      return [saved, again, made].map((result) => ({
        tells: "commentsTell" in result ? result.commentsTell : undefined,
        unnamed: "unnamedSources" in result ? result.unnamedSources?.count : undefined,
        kept: !("unnamedDocuments" in result),
      }));
    };
    const [cites] = cited;
    if (!cites) throw new Error("No Note cites the source.");
    expect(await alone(memo)).toEqual(
      Array(3).fill({ tells: { names: ["Harbour facts"] }, unnamed: undefined, kept: true }),
    );
    expect(await alone(cites)).toEqual(Array(3).fill({ tells: undefined, unnamed: 1, kept: true }));

    const exported = async (mindIds: string[], format: "docx" | "markdown" = "docx") => {
      const result = await core.exportNotes({ exportId: "one", mindIds, format, folderId: null });
      if (result.status !== "saved") throw new Error(result.status);
      expect(result.failures).toEqual([]);
      const { leftFigures, tells, unnamedSources } = result;
      return { leftFigures, tells, unnamedSources };
    };
    expect(await exported([memo, second, report, ...cited])).toEqual({
      tells: { names: ["Harbour facts"] },
      leftFigures: { figures: [words.from], files: [["Coast", "Report.docx"]] },
      unnamedSources: { count: 1, folders: ["Client"] },
    });
    expect(await exported([memo, second, report], "markdown")).toEqual({
      tells: undefined,
      leftFigures: undefined,
      unnamedSources: undefined,
    });
    core.close();
  });
});
