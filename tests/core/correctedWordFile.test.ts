/** What a corrected Word file held wrong before the walks in sentFiles.test.ts (#5189), one case each. */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  COMMENT_MARK,
  type ExportMindOptions,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
} from "../../src/core/api";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, fieldsOf, rejectedParagraphs, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import {
  commented,
  field,
  paragraph,
  run,
  table,
  tracked,
  type WordFileInput,
  wordFile,
} from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const USER = "Robin Vale";

/** The file with a change of the User's, as it is written out. */
async function sent(
  file: WordFileInput,
  change: (client: MindClient) => void,
  options: Partial<ExportMindOptions> = {},
) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile(file),
    { name: "Report.docx", origin: "own" },
  );
  change(client);
  await client.settled();
  const { data, word } = await core.exportMind(mindId, { format: "docx", ...options });
  core.close();
  const parts = unzip(data);
  return { parts, word, document: parts.get("word/document.xml")?.toString("utf8") ?? "" };
}

const mapped = (node: JSONContent, change: (node: JSONContent) => JSONContent): JSONContent => ({
  ...change(node),
  ...(node.content && { content: node.content.map((each) => mapped(each, change)) }),
});
const reworded = (from: string, to: string) => (client: MindClient) =>
  editMind(client, (blocks) =>
    blocks.map((block) =>
      mapped(block, (node) =>
        node.text === undefined ? node : { ...node, text: node.text.replace(from, to) },
      ),
    ),
  );

const plain = (xml: string) => xml.replace(/<[^>]+>/g, "");

describe("a corrected Word file", () => {
  const quarters = (formula: string, total: string) => ({
    body: `${table([
      ["North", "1,200"],
      ["South", "800"],
      ["Total", "TOTAL"],
    ]).replace(run("TOTAL"), field(formula, total))}${paragraph("After the table.")}`,
  });

  // protects=a table's total adds the figures the User corrected, or the result says it is old (#5189); fails_when=the total stays as saved with no word
  test.each([false, true])("adds a table's total again, tracked %s", async (trackChanges) => {
    const change = reworded("1,200", "1,500");
    const summed = await sent(quarters("=SUM(ABOVE)", "2,000"), change, { trackChanges });
    const [total] = fieldsOf(summed.document);
    expect(JSON.stringify(total)).toContain("2,300");
    expect(summed.word?.leftFigures).toBeUndefined();

    const averaged = await sent(quarters("=AVERAGE(ABOVE)", "1,000"), change, { trackChanges });
    expect(averaged.word?.leftFigures).toMatchObject({ figures: ["1,000"], places: ["total"] });
  });

  // protects=a sentence's total that adds a table's cells by the table's name is said when a cell is corrected (#5192); fails_when=it stays old with no word, or is said when only a label changed
  test.each([false, true])("says a total outside its table, tracked %s", async (trackChanges) => {
    const costs = table([
      ["North", "1,200"],
      ["South", "800"],
    ]).replace(run("North"), `<w:bookmarkStart w:id="7" w:name="Costs"/>${run("North")}`);
    const file = {
      body: `${costs}${paragraph(`<w:bookmarkEnd w:id="7"/>${run("Costs came to ")}${field("=SUM(Costs B1:B2)", "2,000")}${run(" in all.")}`)}`,
    };
    const corrected = await sent(file, reworded("1,200", "1,500"), { trackChanges });
    expect(corrected.word?.leftFigures).toMatchObject({ figures: ["2,000"], places: ["total"] });
    const renamed = await sent(file, reworded("North", "West"), { trackChanges });
    expect(renamed.word?.leftFigures).toBeUndefined();
  });

  // protects=a total adds the column it stands under where rows begin further in (#5189); fails_when=it adds the column beside it, which came to the same before
  test("adds the column above a total where rows are set in", async () => {
    const [first, second, total] = [
      ["100", "170"],
      ["200", "130"],
      ["Total", "TOTAL"],
    ].map((row) => table([row]).match(/<w:tr>.*<\/w:tr>/s)?.[0] ?? "");
    const setIn = [first, second].map((row) =>
      row?.replace("<w:tr>", '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>'),
    );
    const body = table([["", "", ""]]).replace(
      /<w:tr>.*<\/w:tr>/s,
      setIn.join("") + total?.replace(run("TOTAL"), field("=SUM(ABOVE)", "300")),
    );
    const { document } = await sent({ body }, reworded("170", "220"));
    expect(document).toContain("220");
    expect(JSON.stringify(fieldsOf(document)[0])).toContain("300");
  });

  // protects=a total written with units, in brackets or as European files write figures is added again when that is certain, and said when not (#5189); fails_when=an old total stays with no word, or a wrong one is written
  test.each([
    { cells: ["1,200 元", "800 元"], saved: "2,000 元", to: "1,500 元", now: "2,300 元" },
    { cells: ["1.2万", "0.8万"], saved: "2万", to: "1.5万", now: "2.3万" },
    { cells: ["(1,200)", "(800)"], saved: "(2,000)", to: "(1,500)", now: "(2,300)" },
    { cells: ["(1,200)", "800"], saved: "(400)", to: "(100)", now: "700" },
    { cells: ["1.234", "2.500"], saved: "3.734", to: "1.334", now: "3.834" },
    { cells: ["1.234", "2.500"], saved: "3.734", to: "998.234" },
    { cells: ["1.234", "2.500"], saved: "3.734", to: "900" },
    { cells: ["1.234,50", "765,50"], saved: "2.000,00", to: "1.534,50" },
    { cells: ["1,50", "2,50"], saved: "4,00", to: "1,75" },
    { cells: ["1 200", "800"], saved: "2 000", to: "1 500" },
    { cells: ["1.2万", "0.8万"], saved: "2万", to: "15,000" },
    { cells: ["1,200", "800"], saved: "2,000", to: "1,500", locked: true },
  ])("adds $saved again from $to, or says it is old", async ({ cells, saved, to, now, locked }) => {
    const [north = "", south = ""] = cells;
    const total = field("=SUM(ABOVE)", saved);
    const body = `${table([
      ["Quay", "Income"],
      ["North", north],
      ["South", south],
      ["Total", "TOTAL"],
    ]).replace(
      run("TOTAL"),
      locked ? total.replace('"begin"', '"begin" w:fldLock="1"') : total,
    )}${paragraph("After the table.")}`;
    const { document, word } = await sent({ body }, reworded(north, to));
    const [shown] = fieldsOf(document);
    expect(JSON.stringify(shown)).toContain(JSON.stringify(now ?? saved));
    expect(word?.leftFigures?.figures ?? []).toEqual(now ? [] : [saved]);
    expect(document.includes("w:dirty=")).toBe(!now && !locked);
  });

  // protects=a grand total never adds an old subtotal (#5189); fails_when=it is written from a subtotal that couldn't be
  test("says a grand total above an average that couldn't be worked out", async () => {
    const body = `${table([
      ["North", "1,200"],
      ["Average", "AVERAGE"],
      ["Total", "TOTAL"],
    ])
      .replace(run("AVERAGE"), field("=AVERAGE(ABOVE)", "1,200"))
      .replace(run("TOTAL"), field("=SUM(ABOVE)", "2,400"))}${paragraph("After the table.")}`;
    const { word } = await sent({ body }, reworded("1,200", "1,500"));
    expect(word?.leftFigures?.figures).toEqual(["1,200", "2,400"]);
  });

  // protects=an untouched column's SUM total keeps its exact saved figure and formatting with no tracked change, while a non-SUM formula in another column is still marked for Word; fails_when=an untouched rounded SUM total is rewritten or tracked
  test.each([false, true])(
    "keeps an untouched column's rounded total as saved, tracked %s",
    async (trackChanges) => {
      const body = `${table([
        ["Region", "First", "Second", "Third"],
        ["North", "100", "1,000.4", "10"],
        ["South", "200", "1,000.4", "30"],
        ["Total", "TOTAL_FIRST", "TOTAL_SECOND", "AVG_THIRD"],
      ])
        .replace(run("TOTAL_FIRST"), field("=SUM(ABOVE)", "300"))
        .replace(run("TOTAL_SECOND"), field("=SUM(ABOVE)", "2,001"))
        .replace(
          run("AVG_THIRD"),
          field("=AVERAGE(ABOVE)", "20"),
        )}${paragraph("After the table.")}`;
      const { document, word } = await sent({ body }, reworded("100", "150"), { trackChanges });
      const [firstTotal, secondTotal, avgThird] = fieldsOf(document);
      expect(JSON.stringify(firstTotal)).toContain("350");
      expect(secondTotal).toMatchObject({ result: "2,001", dirty: false });
      expect(document).not.toContain("2,000.8");
      expect(document).not.toMatch(/w:author="Robin Vale"[^>]*>(?:(?!<\/w:(?:ins|del)>).)*2,001/);
      expect(avgThird).toMatchObject({ result: "20", dirty: true });
      expect(word?.leftFigures?.figures).toEqual(["20"]);
    },
  );

  // protects=a grand total recomputes when a subtotal it sums changed, while an untouched row's rounded subtotal stays as saved; fails_when=the grand total stays stale or the untouched subtotal is rewritten
  test("recomputes a grand total from a changed subtotal while keeping an untouched subtotal", async () => {
    const body = `${table([
      ["Section", "Q1", "Q2", "Total"],
      ["North", "100", "200", "SUB_A"],
      ["South", "1,000.4", "1,000.4", "SUB_B"],
      ["Grand total", "", "", "GRAND"],
    ])
      .replace(run("SUB_A"), field("=SUM(LEFT)", "300"))
      .replace(run("SUB_B"), field("=SUM(LEFT)", "2,001"))
      .replace(run("GRAND"), field("=SUM(ABOVE)", "2,301"))}${paragraph("After the table.")}`;
    const { document, word } = await sent({ body }, reworded("100", "150"), {
      trackChanges: false,
    });
    const [subA, subB, grand] = fieldsOf(document);
    expect(subA).toMatchObject({ result: "350", dirty: false });
    expect(subB).toMatchObject({ result: "2,001", dirty: false });
    expect(grand).toMatchObject({ result: "2,351", dirty: false });
    expect(word?.leftFigures).toBeUndefined();
  });

  // protects=words the User types in a paragraph a colleague added are the User's own tracked change (#5189); fails_when=they carry the colleague's name, or no name
  test("signs words typed in a colleague's paragraph as the User's", async () => {
    const body = `${paragraph("Terms.")}<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Lars Berg" w:date="2026-10-05T16:20:00Z"/></w:rPr></w:pPr>${tracked("ins", 2, "Lars Berg", "The Landlord insures the building.")}</w:p>${paragraph("End.")}`;
    const { document } = await sent(
      { body },
      (client) =>
        editMind(client, (blocks) =>
          blocks.map((block) =>
            JSON.stringify(block).includes("insures")
              ? {
                  ...block,
                  content: [...(block.content ?? []), { type: "text", text: " So does Dana." }],
                }
              : block,
          ),
        ),
      { trackChanges: true },
    );
    expect(document).toMatch(/w:author="Robin Vale"[^>]*>(?:(?!<\/w:ins>).)*So does Dana/);
    expect(document).toMatch(/w:author="Lars Berg"[^>]*>(?:(?!<\/w:ins>).)*insures/);
  });

  // protects=a sentence the User took out comes back whole on Reject, though a colleague's beside it starts alike (#5189); fails_when=the words both share are taken for the colleague's
  test("gives a sentence taken out beside a colleague's back on Reject", async () => {
    const body = paragraph(
      run("The fee was agreed in March.") +
        tracked("ins", 1, "Dana Kim", "The fee was agreed in June."),
    );
    const { document } = await sent(
      { body },
      (client) =>
        editMind(client, (blocks) =>
          blocks.map((block) => ({ ...block, content: block.content?.slice(1) })),
        ),
      { trackChanges: true },
    );
    expect(rejectedParagraphs(document)).toEqual(["The fee was agreed in March."]);
  });

  // protects=a file with the User's comments in it opens in Word when the original had no part for replies (#5189); fails_when=a part has no content type or relationship
  test("is sound with the User's comment beside a colleague's", async () => {
    const { inline, comment } = commented(1, "Priya Nair", "Which year?", run("Sales rose 12%."));
    const { parts } = await sent(
      { body: paragraph(inline) + paragraph("Costs fell."), comments: comment },
      (client) => {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            mapped(block, (node) =>
              node.text === "Costs fell."
                ? { ...node, marks: [{ type: COMMENT_MARK, attrs: { id: "mine" } }] }
                : node,
            ),
          ),
        );
        client.doc.getMap(MIND_COMMENTS_FIELD).set("mine", {
          id: "mine",
          author: null,
          createdAt: "2026-12-01T09:00:00.000Z",
          text: "By how much?",
          resolvedAt: "2026-12-02T09:00:00.000Z",
          replies: [],
        });
      },
      { includeMyComments: true },
    );
    expect(parts.get("word/comments.xml")?.toString("utf8")).toContain("By how much?");
    expect(parts.get("word/commentsExtended.xml")?.toString("utf8")).toContain('w15:done="1"');
    expect(packageFaults(parts)).toEqual([]);
  });

  const contents = ["Scope", "Fees"].map((line, at) => {
    const fieldRun = (inside: string) => `<w:r>${inside}</w:r>`;
    const begin = `${fieldRun('<w:fldChar w:fldCharType="begin"/>')}${fieldRun('<w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText>')}${fieldRun('<w:fldChar w:fldCharType="separate"/>')}`;
    const end = fieldRun('<w:fldChar w:fldCharType="end"/>');
    return paragraph(`${at === 0 ? begin : ""}${run(line)}${at === 1 ? end : ""}`, {
      style: "TOC1",
    });
  });

  // protects=taking a line out of a contents list leaves its field whole, before and after the change is decided (#5189); fails_when=a field begins and never ends, or ends and never began
  test.each(["Scope", "Fees"])(
    "keeps the contents list whole without its line %s",
    async (line) => {
      const { document } = await sent(
        { body: contents.join("") + paragraph("The scope is narrow.") },
        (client) =>
          editMind(client, (blocks) =>
            blocks.filter((block) => !JSON.stringify(block).includes(`"${line}"`)),
          ),
        { trackChanges: true },
      );
      const withoutDeleted = document.replace(/<w:del [^>]*[^/]>[\s\S]*?<\/w:del>/g, "");
      for (const each of [document, withoutDeleted]) {
        expect(each.match(/w:fldCharType="begin"/g)?.length ?? 0).toBe(
          each.match(/w:fldCharType="end"/g)?.length ?? 0,
        );
      }
    },
  );

  // protects=a sentence typed beside a line taken out of a contents list stays when Word updates the list (#5189); fails_when=it stands inside the list's field
  test("puts a sentence typed in a contents list after it", async () => {
    const typed = { type: "paragraph", content: [{ type: "text", text: "Fees are fixed." }] };
    const { document } = await sent(
      { body: contents.join("") + paragraph("The scope is narrow.") },
      (client) =>
        editMind(client, ([scope, , ...rest]) => [...(scope ? [scope] : []), typed, ...rest]),
      { trackChanges: true },
    );
    expect(document.indexOf("Fees are fixed.")).toBeGreaterThan(
      document.indexOf('w:fldCharType="end"'),
    );
    expect(document.indexOf("Fees are fixed.")).toBeLessThan(document.indexOf("The scope is"));
  });

  const amount = `<w:sdt><w:sdtPr><w:id w:val="77"/><w:text/></w:sdtPr><w:sdtContent>${run("12")}</w:sdtContent></w:sdt>`;
  const toItsOwnLine = ([block, ...rest]: JSONContent[]) => {
    const [label, ...moved] = block?.content ?? [];
    if (!block || !label) return rest;
    return [{ ...block, content: [label] }, { type: "paragraph", content: moved }, ...rest];
  };
  const toTheEnd = ([block, ...rest]: JSONContent[]) => (block ? [...rest, block] : rest);

  // protects=a caption's number or a form's field that moved with its line comes back when the change is rejected, and its id stays unique (#5189, #5192); fails_when=the original's words, read with every change rejected, miss it, or the file has the id twice or not at all
  test.each([
    ["caption number", "a line of its own", field("SEQ Table", "12"), toItsOwnLine],
    ["caption number", "the end", field("SEQ Table", "12"), toTheEnd],
    ["form field", "a line of its own", amount, toItsOwnLine],
    ["form field", "the end", amount, toTheEnd],
  ])("gives a %s moved to %s back on Reject", async (_, __, atom, move) => {
    const body = [
      paragraph(`${run("Table ")}${atom}${run(" by quay")}`),
      paragraph("After."),
      paragraph("Then."),
    ];
    const { document, parts } = await sent(
      { body: body.join("") },
      (client) => editMind(client, move),
      { trackChanges: true },
    );
    expect(rejectedParagraphs(document).filter(Boolean)).toEqual([
      "Table 12 by quay",
      "After.",
      "Then.",
    ]);
    expect(document.match(/<w:id w:val="77"/g) ?? []).toHaveLength(atom === amount ? 1 : 0);
    expect(packageFaults(parts)).toEqual([]);
  });

  const SUGGESTED = `Codex says ten berths.

- Codex lists ten cranes.

> Codex quotes ten pilots.

| Quay | Codex |
| --- | --- |
| North | Codex counts ten tugs |`;

  /** Codex's changes, still waiting. */
  const suggested = (client: MindClient, changes: NamedChange[]) => {
    const { blocks, doc } = client;
    const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const request = crypto.randomUUID();
    doc.transact(() => {
      doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
        source: "outside-agent",
        agent: "Codex",
        pairingId: "pairing",
        createdAt: "2026-12-01T09:00:00Z",
      });
      proposeNamed(blocks, note, changes, {
        ...optionsWith(() => crypto.randomUUID()),
        request,
      });
    });
  };
  /** Codex's suggestion after the first paragraph, its "ten" changed to "twelve" by the User. */
  const suggestedThenCorrected = (client: MindClient) => {
    suggested(client, [{ kind: "add", after: 0, text: SUGGESTED }]);
    const typedOver = (node: JSONContent): JSONContent[] => {
      if (node.content) return [{ ...node, content: node.content.flatMap(typedOver) }];
      const [before, after] = node.text?.split("ten ") ?? [];
      if (!before || after === undefined) return [node];
      const marks = node.marks?.filter(({ type }) => type !== GENERATED_MARK);
      return [
        { ...node, text: before },
        { ...node, text: "twelve ", marks },
        { ...node, text: after },
      ];
    };
    editMind(client, (json) => json.flatMap(typedOver));
  };
  const signed = (document: string, author: string) =>
    plain(
      (
        document.match(
          new RegExp(`<w:ins\\b[^>]*w:author="${author}"[^>]*[^/]>.*?</w:ins>`, "gs"),
        ) ?? []
      ).join(" "),
    );

  // protects=the words the User typed in an AI program's waiting suggestion aren't signed with its name (#5192); fails_when=they stand in the suggestion's tracked insertion, or its own words are left out of it
  test.each([false, true])(
    "keeps the User's words in a waiting suggestion theirs, tracked %s",
    async (trackChanges) => {
      const { document } = await sent(
        { body: paragraph("The harbour report.") },
        suggestedThenCorrected,
        { trackChanges },
      );
      expect(document.match(/twelve /g)).toHaveLength(4);
      const codex = signed(document, "Codex");
      expect(codex).not.toContain("twelve");
      for (const words of ["berths", "cranes", "pilots", "tugs", "North"])
        expect(codex).toContain(words);
      expect(signed(document, USER).match(/twelve/g) ?? []).toHaveLength(trackChanges ? 4 : 0);
      expect(document).not.toContain("w:typed");
    },
  );

  // protects=the same in a Note that never was a Word file (#5192); fails_when=the User's words stand in the suggestion's tracked insertion
  test("keeps the User's words in a waiting suggestion theirs in a Note's own Word file", async () => {
    const core = startCore(await createTempDataFolder());
    const { id } = await core.createMind();
    const client = await connectToMind(core, id);
    editMind(client, () => [
      {
        type: "paragraph",
        attrs: { id: crypto.randomUUID() },
        content: [{ type: "text", text: "The harbour report." }],
      },
    ]);
    suggestedThenCorrected(client);
    await client.settled();
    const { data } = await core.exportMind(id, { format: "docx" });
    core.close();
    const document = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
    expect(document.match(/twelve /g)).toHaveLength(4);
    expect(signed(document, "Codex")).not.toContain("twelve");
    expect(signed(document, "Codex")).toContain("tugs");
    expect(document).not.toContain("w:typed");
  });

  const QUAYS = [
    ["Quay", "Cost"],
    ["North", "1,200"],
    ["South", "800"],
  ];
  const markdownOf = ([head = [], ...rows]: string[][]) =>
    [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
  const rowOf = (document: string, words: string) =>
    document.match(/<w:tr>.*?<\/w:tr>/gs)?.find((row) => plain(row).includes(words)) ?? "";
  const withEast = markdownOf([...QUAYS.slice(0, 2), ["East", "55"], ["South", "800"]]);
  const withoutSouth = markdownOf(QUAYS.slice(0, 2));

  // protects=a table row an AI program suggests adding or taking out is its waiting change in the Word file, and in no other export until it is accepted (#5192); fails_when=the row is in the file as if accepted, or under the User's name
  test.each([false, true])(
    "keeps a suggested row a suggestion, tracked %s",
    async (trackChanges) => {
      const body = table(QUAYS) + paragraph("After.");
      const rewrite = (text: string) => (client: MindClient) =>
        suggested(client, [{ kind: "rewrite", at: 0, text }]);
      const added = await sent({ body }, rewrite(withEast), { trackChanges });
      const east = rowOf(added.document, "East");
      expect(east).toMatch(/<w:trPr>.*?<w:ins [^>]*w:author="Codex"/s);
      expect(plain(signed(east, "Codex"))).toBe("East 55");
      expect(added.document).not.toContain(`w:author="${USER}"`);
      const gone = await sent({ body }, rewrite(withoutSouth), { trackChanges });
      const south = rowOf(gone.document, "South");
      expect(south).toMatch(/<w:trPr>.*?<w:del [^>]*w:author="Codex"/s);
      expect(south.match(/<w:delText/g)).toHaveLength(2);
      expect(gone.document.replace(south, "")).not.toContain("w:author=");
    },
  );

  // protects=a row the User made taller while an AI program's removal of it waits goes out with both (#5192); fails_when=the Word file can't be written, or the row has two sets of properties
  test.each(["", "<w:trPr><w:cantSplit/></w:trPr>"])(
    "keeps the new height of a row suggested to go, its properties %s",
    async (trPr) => {
      const body = table(QUAYS).replaceAll("<w:tr>", `<w:tr>${trPr}`) + paragraph("After.");
      const { document, parts } = await sent({ body }, (client) => {
        suggested(client, [{ kind: "rewrite", at: 0, text: withoutSouth }]);
        editMind(client, (blocks) =>
          blocks.map((block) =>
            mapped(block, (node) =>
              node.type === "tableRow" ? { ...node, attrs: { ...node.attrs, height: 80 } } : node,
            ),
          ),
        );
      });
      const south = rowOf(document, "South");
      expect(south).toMatch(/<w:trHeight [^>]*w:val="1200".*?<w:del [^>]*w:author="Codex"/s);
      expect(south.match(/<w:trPr>/g)).toHaveLength(1);
      expect(packageFaults(parts)).toEqual([]);
    },
  );

  /** The User's comment on the words with `on` in them. */
  const remarked = (client: MindClient, on: string) => {
    editMind(client, (blocks) =>
      blocks.map((block) =>
        mapped(block, (node) =>
          node.text?.includes(on)
            ? {
                ...node,
                marks: [...(node.marks ?? []), { type: COMMENT_MARK, attrs: { id: "remark" } }],
              }
            : node,
        ),
      ),
    );
    client.doc.getMap(MIND_COMMENTS_FIELD).set("remark", {
      id: "remark",
      author: null,
      createdAt: "2026-12-01T09:00:00.000Z",
      text: "Ask finance.",
      resolvedAt: null,
      replies: [],
    });
  };

  // protects=the User's comment on words an AI program suggested goes out on them (#5192); fails_when=the file has the comment and no place for it
  test.each([
    ["a list", "cranes"],
    ["a table", "tugs"],
    ["a paragraph", "berths"],
    ["a row", "55"],
  ])("keeps the User's comment on %s Codex suggested", async (_, on) => {
    const { document, parts } = await sent(
      { body: table(QUAYS) + paragraph("After.") },
      (client) => {
        suggested(client, [
          on === "55"
            ? { kind: "rewrite", at: 0, text: withEast }
            : { kind: "add", after: 1, text: SUGGESTED },
        ]);
        remarked(client, on);
      },
      { includeMyComments: true },
    );
    const [, held = ""] =
      document.match(/<w:commentRangeStart [^>]*>(.*?)<w:commentRangeEnd/s) ?? [];
    expect(plain(held)).toContain(on);
    expect(packageFaults(parts)).toEqual([]);
  });

  // protects=splitting a colleague's waiting insertion into a new paragraph and typing similar words in the first leaves Reject All with the original text, not a broken sentence without its figure (#5192); fails_when=the split-out insertion is taken for accepted in the first paragraph so typed words go out untracked
  test("keeps typed words tracked after splitting a colleague's insertion into a new paragraph", async () => {
    const body = paragraph(
      run("港口人工成本核定为26,631万元。") +
        tracked("ins", 101, "王丽", "货运收入核定为94,142万元。"),
    );
    const { document } = await sent(
      { body },
      (client) =>
        editMind(client, (blocks) => {
          const [first] = blocks;
          if (!first?.content) return blocks;
          const [own, ...theirs] = first.content;
          if (!own || theirs.length === 0) return blocks;
          return [
            {
              ...first,
              content: [{ ...own, text: `${own.text ?? ""} 货运收入核定为32,594万元。` }],
            },
            { type: "paragraph", attrs: { id: crypto.randomUUID() }, content: theirs },
            ...blocks.slice(1),
          ];
        }),
      { trackChanges: true },
    );
    expect(rejectedParagraphs(document).filter(Boolean)).toEqual([
      "港口人工成本核定为26,631万元。",
    ]);
  });

  // protects=a row the User adds to a table with an open suggested column has the same cell count as the other rows in a clean copy and Markdown (#5192); fails_when=the User's added row keeps an extra cell in a clean copy
  test.each([
    [
      "an added column",
      [
        ["Quay", "Cost", "Depth"],
        ["North", "1,200", "9m"],
        ["South", "800", "7m"],
      ],
    ],
    [
      "a wider table replacement",
      [
        ["Quay", "Berths", "Depth"],
        ["North", "12", "9m"],
        ["South", "8", "7m"],
      ],
    ],
  ])("drops cells in %s from rows the User added in a clean copy", async (_, nextTable) => {
    const withColumn = markdownOf(nextTable);
    const addRow = (client: MindClient) =>
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: [
                  ...(block.content ?? []),
                  {
                    type: "tableRow",
                    content: Array.from(
                      { length: block.content?.[0]?.content?.length ?? 3 },
                      (_, at) => (at === 0 ? "East" : at === 1 ? "15" : ""),
                    ).map((text) => ({
                      type: "tableCell",
                      attrs: { colspan: 1, rowspan: 1 },
                      content: [
                        { type: "paragraph", content: text ? [{ type: "text", text }] : [] },
                      ],
                    })),
                  },
                ],
              }
            : block,
        ),
      );
    const cellCounts = (xml: string) =>
      (xml.match(/<w:tr\b[^>]*>.*?<\/w:tr>/gs) ?? []).map(
        (row) => (row.match(/<w:tc\b/g) ?? []).length,
      );

    // Imported Word file clean copy:
    const { document, parts } = await sent(
      { body: table(QUAYS) + paragraph("After.") },
      (client) => {
        suggested(client, [{ kind: "rewrite", at: 0, text: withColumn }]);
        addRow(client);
      },
      { cleanCopy: true },
    );
    expect(cellCounts(document)).toEqual([2, 2, 2, 2]);
    expect(document).toContain("East");
    expect(document).not.toContain("Depth");
    expect(packageFaults(parts)).toEqual([]);

    // Native Note clean copy and Markdown:
    const core = startCore(await createTempDataFolder());
    const { id } = await core.createMind();
    const client = await connectToMind(core, id);
    writeMind(
      client,
      (markdownToBlocks(markdownOf(QUAYS)) as JSONContent[]).map((block) =>
        mapped(block, (node) =>
          /^(?:table|paragraph)$/.test(node.type ?? "")
            ? { ...node, attrs: { ...node.attrs, id: crypto.randomUUID() } }
            : node,
        ),
      ),
    );
    suggested(client, [{ kind: "rewrite", at: 0, text: withColumn }]);
    addRow(client);
    await client.settled();
    const clean =
      unzip((await core.exportMind(id, { format: "docx", cleanCopy: true })).data)
        .get("word/document.xml")
        ?.toString("utf8") ?? "";
    const markdown = new TextDecoder().decode(
      (await core.exportMind(id, { format: "markdown" })).data,
    );
    core.close();
    expect(cellCounts(clean)).toEqual([2, 2, 2, 2]);
    expect(clean).toContain("East");
    expect(clean).not.toContain("Depth");
    expect(markdown).toContain("| East | 15 |");
    expect(markdown).not.toContain("Depth");
  });

  // protects=the same in a Note that never was a Word file (#5192); fails_when=the suggested row is in the clean copy or the Markdown, or in the Word file with no change on it
  test("leaves a suggested row out of a clean copy and Markdown", async () => {
    const core = startCore(await createTempDataFolder());
    const { id } = await core.createMind();
    const client = await connectToMind(core, id);
    writeMind(
      client,
      (markdownToBlocks(markdownOf(QUAYS)) as JSONContent[]).map((block) =>
        mapped(block, (node) =>
          /^(?:table|paragraph)$/.test(node.type ?? "")
            ? { ...node, attrs: { ...node.attrs, id: crypto.randomUUID() } }
            : node,
        ),
      ),
    );
    suggested(client, [{ kind: "rewrite", at: 0, text: withEast }]);
    remarked(client, "55");
    await client.settled();
    const word = async (options: Partial<ExportMindOptions>) => {
      const { data } = await core.exportMind(id, { format: "docx", ...options });
      return unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
    };
    const reviewed = await word({ includeMyComments: true });
    const clean = await word({ cleanCopy: true });
    const markdown = Buffer.from((await core.exportMind(id, { format: "markdown" })).data);
    core.close();
    expect(rowOf(reviewed, "East")).toMatch(/<w:trPr>.*?<w:ins [^>]*w:author="Codex"/s);
    expect(rowOf(reviewed, "East")).toContain("<w:commentReference ");
    expect(clean).not.toContain("East");
    expect(clean).toContain("South");
    expect(markdown.toString("utf8")).not.toContain("East");
    expect(markdown.toString("utf8")).toContain("South");
  });

  // protects=typing into a deleted Word column whose cell held an empty revision mark strips w:cellDel so the typed figure stays in accepted Word view, while an untouched deleted column stays deleted and rejects back whole without doubling (seed 15321396); fails_when=the typed figure vanishes under w:cellDel, or an untouched deleted column loses w:cellDel or doubles on Reject
  test("typing over an empty revision mark in a deleted column keeps the figure, while untouched cells stay deleted", async () => {
    const deletedColBody = (nested: boolean) => {
      const delCell = (text: string, idBase: number) =>
        nested
          ? `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:cellDel w:id="${idBase}" w:author="Codex" w:date="2026-11-02T09:00:00Z"/></w:tcPr><w:p><w:ins w:id="${idBase + 1}" w:author="${USER}" w:date="2026-12-28T06:00:00Z"><w:del w:id="${idBase + 2}" w:author="Codex" w:date="2026-11-02T09:00:00Z"><w:r><w:delText>${text}</w:delText></w:r></w:del></w:ins></w:p></w:tc>`
          : `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:cellDel w:id="${idBase}" w:author="Codex" w:date="2026-11-02T09:00:00Z"/></w:tcPr><w:p><w:del w:id="${idBase + 1}" w:author="Codex" w:date="2026-11-02T09:00:00Z"><w:r><w:delText>${text}</w:delText></w:r></w:del></w:p></w:tc>`;
      return `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Quay</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc>${delCell("Notes", 10)}</w:tr><w:tr><w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>1,200</w:t></w:r></w:p></w:tc>${delCell("87,305", 20)}</w:tr></w:tbl>`;
    };

    // (1) User types "79,976" into Row 0 Col 2 over the nested revision wordAtom: w:cellDel is stripped so 79,976 stays.
    const typed = await sent({ body: deletedColBody(true) }, (client) =>
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.type !== "table"
            ? block
            : {
                ...block,
                content: (block.content ?? []).map((row, r) =>
                  r !== 0
                    ? row
                    : {
                        ...row,
                        content: (row.content ?? []).map((cell, c) =>
                          c !== 2
                            ? cell
                            : {
                                ...cell,
                                content: [
                                  {
                                    type: "paragraph",
                                    attrs: cell.content?.[0]?.attrs,
                                    content: [{ type: "text", text: "79,976" }],
                                  },
                                ],
                              },
                        ),
                      },
                ),
              },
        ),
      ),
    );
    expect(packageFaults(typed.parts)).toEqual([]);
    expect(typed.document).not.toContain("<w:cellDel");
    expect(acceptedParagraphs(typed.document)).toContain("79,976");
    expect(
      (typed.document.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) ?? []).map(
        (tr) => (tr.match(/<w:tc\b/g) ?? []).length,
      ),
    ).toEqual([3, 3]);

    // (2) Nobody types in the deleted column (nested or plain w:del): w:cellDel stays, and rejecting in Word restores the old column once.
    const untouchedNested = await sent({ body: deletedColBody(true) }, reworded("1,200", "1,300"));
    expect(packageFaults(untouchedNested.parts)).toEqual([]);
    expect(untouchedNested.document).toContain("<w:cellDel");
    expect(acceptedParagraphs(untouchedNested.document)).toEqual([
      "Quay",
      "Cost",
      "North",
      "1,300",
    ]);

    const untouchedPlain = await sent({ body: deletedColBody(false) }, reworded("1,200", "1,300"));
    expect(packageFaults(untouchedPlain.parts)).toEqual([]);
    expect(untouchedPlain.document).toContain("<w:cellDel");
    expect(acceptedParagraphs(untouchedPlain.document)).toEqual(["Quay", "Cost", "North", "1,300"]);
    expect(rejectedParagraphs(untouchedPlain.document)).toEqual([
      "Quay",
      "Cost",
      "Notes",
      "North",
      "1,300",
      "87,305",
    ]);
  });

  // protects=a figure typed into a deleted Word column (replacing or following plain text, bookmark, page break, field, line break, nested revision, or empty cell) or into a deleted Word row strips w:cellDel/w:del so the typed figure stays in accepted Word view, while every untouched kind keeps its deletion mark; fails_when=any kind loses 79,976 under w:cellDel/w:del, or an untouched cell drops w:cellDel
  const delRun = (t: string, i: number) =>
    `<w:del w:id="${i}" w:author="Codex" w:date="2026-11-02T09:00:00Z"><w:r><w:delText>${t}</w:delText></w:r></w:del>`;
  test.each([
    ["plain", (t: string) => run(t)],
    [
      "bookmark",
      (t: string, i: number) =>
        `<w:bookmarkStart w:id="77" w:name="q"/>${delRun(t, i)}<w:bookmarkEnd w:id="77"/>`,
    ],
    ["pageBreak", (t: string, i: number) => `${delRun(t, i)}<w:r><w:lastRenderedPageBreak/></w:r>`],
    ["field", (t: string, i: number) => `${delRun(t, i)}${field("REF q", "see")}`],
    ["break", (t: string, i: number) => `${delRun(t, i)}<w:r><w:br/></w:r>`],
    [
      "nested",
      (t: string, i: number) =>
        `<w:ins w:id="${i + 5}" w:author="${USER}" w:date="2026-12-28T06:00:00Z">${delRun(t, i)}</w:ins>`,
    ],
    ["empty", () => ""],
  ] as [string, (t: string, i: number) => string][])(
    "keeps a figure typed in a deleted column cell (%s) and keeps w:cellDel when untouched",
    async (_, inner) => {
      const tc = (p: string, x = "") =>
        `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/>${x}</w:tcPr><w:p>${p}</w:p></w:tc>`;
      const cd = (i: number) =>
        `<w:cellDel w:id="${i}" w:author="Codex" w:date="2026-11-02T09:00:00Z"/>`;
      const body = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid><w:tr>${tc(run("Quay"))}${tc(inner("Notes", 11), cd(10))}</w:tr><w:tr>${tc(run("North"))}${tc(delRun("87,305", 31), cd(30))}</w:tr></w:tbl>`;

      for (const mode of ["replace", "append"] as const) {
        const out = await sent({ body }, (client) =>
          editMind(client, (blocks) =>
            blocks.map((b) =>
              b.type !== "table"
                ? b
                : {
                    ...b,
                    content: (b.content ?? []).map((row, ri) =>
                      ri !== 0
                        ? row
                        : {
                            ...row,
                            content: (row.content ?? []).map((cell, c) => {
                              if (c !== 1) return cell;
                              const p0 = cell.content?.[0];
                              const add = { type: "text", text: "79,976" };
                              return {
                                ...cell,
                                content: [
                                  {
                                    type: "paragraph",
                                    attrs: p0?.attrs,
                                    content:
                                      mode === "replace" ? [add] : [...(p0?.content ?? []), add],
                                  },
                                ],
                              };
                            }),
                          },
                    ),
                  },
            ),
          ),
        );
        expect(packageFaults(out.parts), mode).toEqual([]);
        expect(out.document, mode).not.toContain("<w:cellDel");
        expect(acceptedParagraphs(out.document).join("|"), mode).toContain("79,976");
      }

      const untouched = await sent({ body }, reworded("North", "South"));
      expect(packageFaults(untouched.parts)).toEqual([]);
      expect(untouched.document).toContain("<w:cellDel");
      expect(acceptedParagraphs(untouched.document)).toEqual(["Quay", "South"]);
    },
  );

  test("keeps a figure typed in a deleted Word row while keeping an untouched deleted row deleted", async () => {
    const body = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc><w:p>${run("Quay")}</w:p></w:tc><w:tc><w:p>${run("Cost")}</w:p></w:tc></w:tr><w:tr><w:trPr><w:del w:id="40" w:author="Codex" w:date="2026-11-02T09:00:00Z"/></w:trPr><w:tc><w:p>${delRun("North", 41)}</w:p></w:tc><w:tc><w:p>${delRun("1,200", 42)}</w:p></w:tc></w:tr></w:tbl>`;

    const typed = await sent({ body }, (client) =>
      editMind(client, (blocks) =>
        blocks.map((b) =>
          b.type !== "table"
            ? b
            : {
                ...b,
                content: (b.content ?? []).map((row, ri) =>
                  ri !== 1
                    ? row
                    : {
                        ...row,
                        content: (row.content ?? []).map((cell, c) =>
                          c !== 1
                            ? cell
                            : {
                                ...cell,
                                content: [
                                  {
                                    type: "paragraph",
                                    attrs: cell.content?.[0]?.attrs,
                                    content: [
                                      ...(cell.content?.[0]?.content ?? []),
                                      { type: "text", text: "79,976" },
                                    ],
                                  },
                                ],
                              },
                        ),
                      },
                ),
              },
        ),
      ),
    );
    expect(packageFaults(typed.parts)).toEqual([]);
    expect(typed.document).not.toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
    expect(acceptedParagraphs(typed.document)).toContain("79,976");

    const untouched = await sent({ body }, reworded("Quay", "Berth"));
    expect(packageFaults(untouched.parts)).toEqual([]);
    expect(untouched.document).toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
    expect(acceptedParagraphs(untouched.document)).toEqual(["Berth", "Cost"]);
  });
});
