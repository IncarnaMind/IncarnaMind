import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const picture = (alt: string): JSONContent => ({
  type: "picture",
  attrs: { src: pixel, width: 100, height: 100, alt },
});
const paragraph = (word: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text: word }],
});

test("pictures inside a table cell and list item keep their places in Word and Markdown", async () => {
  const core = startCore(await createTempDataFolder());
  try {
    const mind = await core.createMind({ title: "Pictures" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  paragraph("Cell text"),
                  picture("Table picture"),
                  paragraph("After cell picture"),
                ],
              },
            ],
          },
        ],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              paragraph("List text"),
              picture("List picture"),
              paragraph("After list picture"),
            ],
          },
        ],
      },
    ]);
    await client.settled();
    const markdown = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    expect(markdown).toMatch(
      /\| Cell text<br>!\[Table picture\]\([^)]+\)<br>After cell picture \|/,
    );
    expect(markdown).toMatch(
      /- List text\n\n {2}!\[List picture\]\([^)]+\)\n\n {2}After list picture/,
    );
    const xml = part(
      unzip((await core.exportMind(mind.id, { format: "docx" })).data),
      "word/document.xml",
    );
    const cell = /<w:tc>[\s\S]*?<\/w:tc>/.exec(xml)?.[0] ?? "";
    expect(cell).toMatch(/Cell text[\s\S]*<w:drawing>[\s\S]*After cell picture/);
    const afterTable = xml.slice(xml.indexOf("</w:tbl>") + "</w:tbl>".length);
    expect(afterTable).toMatch(/List text[\s\S]*<w:drawing>[\s\S]*After list picture/);
    const listPicture =
      [...afterTable.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)]
        .map((match) => match[0])
        .find((paragraph) => paragraph.includes("<w:drawing>")) ?? "";
    expect(listPicture).toContain('<w:pStyle w:val="ListParagraph"/>');
    expect(listPicture).toMatch(/<w:ind w:left="[1-9]\d*"/);
    expect(xml.match(/<w:drawing>/g)).toHaveLength(2);
  } finally {
    core.close();
  }
});
