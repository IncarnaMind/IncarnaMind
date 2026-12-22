/**
 * A table inside a Word table's cell (#4978): the Note's own table, written back where it was, and
 * one deeper still, or in a Note imported before they opened, is kept as is.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { checkWellFormed, part, unzip } from "../helpers/docx";
import { editMind, readMind } from "../helpers/minds";
import { paragraph, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const DEEPER = table([["Van", "£4"]]);
const row = (season: string, trips: string) => [season, trips];
const trips = (...rows: string[][]) =>
  table([...rows, ["Tolls", `${paragraph("Paid on the ramp")}${DEEPER}${paragraph("")}`]]);
const TRIPS = trips(row("Spring", "120"), row("Summer", "142"));
const around = (inner: string) =>
  paragraph("Harbour report") +
  table([
    ["North pier", `${paragraph("Open")}${inner}${paragraph("Until May")}`],
    ["Berths", "12"],
  ]) +
  paragraph("End.");

async function imported() {
  const core = startCore(await createTempDataFolder());
  const bytes = wordFile({ body: around(TRIPS) });
  const { mindId, client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
    origin: "own",
  });
  return { core, mindId, client, before: part(unzip(bytes), "word/document.xml") };
}

async function written(core: Core, mindId: string): Promise<string> {
  const { data } = await core.exportMind(mindId, { format: "docx" });
  const xml = part(unzip(data), "word/document.xml");
  checkWellFormed(xml);
  return xml;
}

const wordsOf = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(wordsOf).join("");
/** The Blocks with each table in a cell as `change` gives it. */
const innerTables = (
  blocks: JSONContent[],
  change: (table: JSONContent) => JSONContent[],
  inCell = false,
): JSONContent[] =>
  blocks.flatMap((block) => {
    if (inCell && block.type === "table") return change(block);
    const within = inCell || block.type === "tableCell";
    return [
      { ...block, ...(block.content && { content: innerTables(block.content, change, within) }) },
    ];
  });

describe("a table inside a table's cell", () => {
  // protects=a table in a cell opens with its rows, one deeper in it is kept as is, and the Note as Markdown keeps the table around it whole with a line for each row inside (#4978); fails_when=its words stay closed, or its bars break the rows of the table around it
  test("opens as a table, and the one in it is kept", async () => {
    const { core, mindId, client } = await imported();
    const found: JSONContent[] = [];
    innerTables(readMind(client).toJSON().content ?? [], (inner) => {
      found.push(inner);
      return [inner];
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.content?.map((each) => each.content?.map(wordsOf))).toEqual([
      ["Spring", "120"],
      ["Summer", "142"],
      ["Tolls", "Paid on the ramp"],
    ]);
    expect(JSON.stringify(found[0])).toMatch(/"text":"Van\s*(?:\\n)?£4"/u);
    const { data } = await core.exportMind(mindId, { format: "markdown" });
    const lines = new TextDecoder().decode(data).split("\n");
    expect(lines).toContain(
      "| North pier | Open<br>Spring \\| 120<br>Summer \\| 142<br>Tolls \\| Paid on the ramp Van £4<br>Until May |",
    );
    expect(lines).toContain("| Berths | 12 |");
  });

  // protects=the file written back has the table in its cell as it was, with a word edited, a row added or the whole table taken out in its place and nowhere else (#4978); fails_when=the round trip through Word loses the table or a row, or writes an edit outside it
  test("goes back into its cell with what was edited in it", async () => {
    const { core, mindId, client, before } = await imported();
    expect(await written(core, mindId)).toBe(before);

    const said = (words: string): JSONContent => ({
      type: "tableCell",
      content: [
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [{ type: "text", text: words }],
        },
      ],
    });
    const json = (node: JSONContent) =>
      JSON.parse(JSON.stringify(node).replace('"142"', '"150"')) as JSONContent;
    editMind(client, (blocks) => innerTables(blocks, (inner) => [json(inner)]));
    await client.settled();
    expect(await written(core, mindId)).toBe(before.replace("142", "150"));

    editMind(client, (blocks) =>
      innerTables(blocks, (inner) => [
        {
          ...inner,
          content: [
            ...(inner.content ?? []).slice(0, 2),
            { type: "tableRow", content: [said("Autumn"), said("88")] },
            ...(inner.content ?? []).slice(2),
          ],
        },
      ]),
    );
    await client.settled();
    const added = await written(core, mindId);
    expect(added.match(/<w:tbl>/gu)).toHaveLength(3);
    expect(added).toMatch(
      /North pier.*Open.*Spring.*120.*Summer.*150.*Autumn.*88.*Tolls.*Paid on the ramp.*Van.*£4.*Until May.*Berths/su,
    );
    expect(added).toContain(DEEPER);

    editMind(client, (blocks) => innerTables(blocks, () => []));
    await client.settled();
    expect(await written(core, mindId)).toBe(before.replace(TRIPS, ""));
  });

  // protects=a Note imported while a table in a cell was one closed Block still writes its file back whole, and without that table once the Block is deleted (#4978); fails_when=exporting an older Note drops the table or writes it twice
  test("a Note that holds it closed writes it back as it was", async () => {
    const { core, mindId, client, before } = await imported();
    editMind(client, (blocks) =>
      innerTables(blocks, () => [
        {
          type: "wordBlock",
          attrs: {
            id: randomUUID(),
            kind: "table",
            label: "",
            text: "Spring\n120",
            source: "w:tbl#1",
          },
        },
      ]),
    );
    await client.settled();
    expect(await written(core, mindId)).toBe(before);
    editMind(client, (blocks) =>
      blocks.map((block) => ({
        ...block,
        content: block.content?.map((each) => ({
          ...each,
          content: each.content?.map((cell) => ({
            ...cell,
            content: cell.content?.filter((inner) => inner.type !== "wordBlock"),
          })),
        })),
      })),
    );
    await client.settled();
    expect(await written(core, mindId)).toBe(before.replace(TRIPS, ""));
  });
});
