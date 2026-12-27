/** What a corrected file says of itself outside its pages, as whoever receives it can read. */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { applyShapeEdits } from "../../src/core/exports/pptxPatch/edits";
import { createTempDataFolder, startCore } from "../helpers/core";
import { checkWellFormed, unzip } from "../helpers/docx";
import { fileProperties, readFileProperties } from "../helpers/fileProperties";
import { editMind, resolveChanges } from "../helpers/minds";
import { para, pptxOf, sp, txBody } from "../helpers/pptx";
import { field, paragraph, run, STYLES, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const WORDS = {
  en: {
    title: "Budget of 4.2 million",
    titleNow: "Budget of 4.8 million",
    heading: "Revenue reaches 4.2 million",
    headingNow: "Revenue reaches 4.8 million",
    kept: "Costs & staff",
    body: "The year in short.",
  },
  zh: {
    title: "预算共4.2亿元",
    titleNow: "预算共4.8亿元",
    heading: "收入达到4.2亿元",
    headingNow: "收入达到4.8亿元",
    kept: "成本与人员",
    body: "本年概要。",
  },
} as const;
type Words = (typeof WORDS)[keyof typeof WORDS];

const PACKAGE_RELS = (relationships: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>${relationships}</Relationships>`;

/** Word's own Title control, bound to the file's title. */
const titleControl = (inner: string) =>
  `<w:sdt><w:sdtPr><w:alias w:val="Title"/><w:id w:val="99"/><w:dataBinding w:prefixMappings="xmlns:ns0='http://purl.org/dc/elements/1.1/' xmlns:ns1='http://schemas.openxmlformats.org/package/2006/metadata/core-properties' " w:xpath="/ns1:coreProperties[1]/ns0:title[1]" w:storeItemID="{6C3C8BC8-F283-45AE-878A-BAB7291924A1}"/><w:text/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

function report(words: Words, title: string = words.title): Buffer {
  const { parts, relationships } = fileProperties(title, [words.title, words.heading, words.kept]);
  return wordFile({
    styles: STYLES,
    body: [
      paragraph(words.title, { style: "Title" }),
      paragraph(words.heading, { style: "Heading1" }),
      paragraph(words.body),
      paragraph(words.kept, { style: "Heading1" }),
    ].join(""),
    headers: {
      rIdH1:
        paragraph(field('STYLEREF "heading 1"', words.heading)) +
        paragraph(field("STYLEREF 1 \\n", "4.2")) +
        paragraph(titleControl(run(words.title))),
    },
    footers: { rIdF1: paragraph(field("TITLE \\* MERGEFORMAT", words.title)) },
    sectPr:
      '<w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/><w:pgSz w:w="11906" w:h="16838"/>',
    parts,
    packageRels: relationships,
  });
}

/** Two headings that read the same, the first shown in the header. */
const twins = (words: Words): Buffer => {
  const { parts, relationships } = fileProperties(words.title, [words.heading, words.heading]);
  return wordFile({
    styles: STYLES,
    body: [1, 2].map((level) => paragraph(words.heading, { style: `Heading${level}` })).join(""),
    headers: { rIdH1: paragraph(field('STYLEREF "heading 1"', words.heading)) },
    sectPr: '<w:headerReference w:type="default" r:id="rIdH1"/>',
    parts,
    packageRels: relationships,
  });
};

const corrected = (node: JSONContent): JSONContent => ({
  ...node,
  ...(node.text !== undefined && { text: node.text.replaceAll("4.2", "4.8") }),
  ...(node.content && { content: node.content.map(corrected) }),
});

async function exported(
  bytes: Buffer,
  edit: ((blocks: JSONContent[]) => JSONContent[]) | null,
  trackChanges = false,
) {
  const core = startCore(await createTempDataFolder());
  const { mindId, client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
    name: "Report.docx",
    origin: "own",
  });
  if (edit) editMind(client, edit);
  await client.settled();
  const files = unzip((await core.exportMind(mindId, { format: "docx", trackChanges })).data);
  core.close();
  const text = (name: string) => files.get(name)?.toString("utf8") ?? "";
  for (const name of ["docProps/core.xml", "docProps/app.xml", "_rels/.rels", "word/header1.xml"])
    checkWellFormed(text(name));
  return { files, header: text("word/header1.xml"), footer: text("word/footer1.xml") };
}

describe.each(Object.entries(WORDS))("a corrected file's own properties, %s", (_, words) => {
  test("a Word file's title, headings, header and picture follow the correction", async () => {
    const { files, header, footer } = await exported(report(words), (blocks) =>
      blocks.map(corrected),
    );
    expect(readFileProperties(files)).toEqual({
      title: words.titleNow,
      titles: [words.titleNow, words.headingNow, words.kept.replace("&", "&amp;")],
      picture: false,
    });
    expect(header).toContain(words.headingNow);
    expect(header).toContain(words.titleNow);
    expect(footer).toContain(words.titleNow);
    expect(`${header}${footer}`).not.toContain(words.title);
    expect(`${header}${footer}`).not.toContain(words.heading);
    // A field that shows the heading's number isn't its words.
    expect(header).toContain(">4.2<");
  });

  test("a title the author wrote differently from the page stays as they wrote it", async () => {
    const own = `${words.title} (Dana)`;
    const { files } = await exported(report(words, own), (blocks) => blocks.map(corrected));
    expect(readFileProperties(files).title).toBe(own);
  });

  test("one of two headings that read the same never gets the other's words", async () => {
    const other = words.heading.replace("4.2", "5.1");
    const { files, header } = await exported(twins(words), ([first, second, ...rest]) => [
      ...(first ? [corrected(first)] : []),
      ...(second ? [JSON.parse(JSON.stringify(second).replace("4.2", "5.1"))] : []),
      ...rest,
    ]);
    expect(files.get("word/document.xml")?.toString("utf8")).toContain(other);
    expect(readFileProperties(files).titles).toEqual([words.heading, words.heading]);
    expect(header).toContain(words.heading);
  });

  test("with the changes tracked the file still reads both, and only the picture goes", async () => {
    const { files, header } = await exported(
      report(words),
      (blocks) => blocks.map(corrected),
      true,
    );
    expect(readFileProperties(files)).toMatchObject({ title: words.title, picture: false });
    expect(header).toContain(words.title);
  });

  test("a heading taken out leaves its words nowhere", async () => {
    const { files } = await exported(report(words), (blocks) =>
      blocks.filter((each) => !JSON.stringify(each).includes(words.heading)),
    );
    expect(readFileProperties(files).titles).toEqual([
      words.title,
      "",
      words.kept.replace("&", "&amp;"),
    ]);
  });

  test("a file sent on as it came keeps everything", async () => {
    const { files, header } = await exported(report(words), null);
    expect(readFileProperties(files)).toMatchObject({ title: words.title, picture: true });
    expect(header).toContain(words.heading);
  });

  test("properties follow a title or heading whose tracked change came from an earlier export", async () => {
    // First export with tracked changes: docProps still holds the pre-change title and heading.
    const first = startCore(await createTempDataFolder());
    let trackedBytes: Buffer;
    try {
      const { mindId, client } = await importWordBytes(
        first,
        await createTempDataFolder(),
        report(words),
        { name: "Report.docx", origin: "own" },
      );
      editMind(client, (blocks) => blocks.map(corrected));
      await client.settled();
      trackedBytes = Buffer.from(
        (await first.exportMind(mindId, { format: "docx", trackChanges: true })).data,
      );
    } finally {
      first.close();
    }

    // Re-import and delete the title and heading: both core.xml and app.xml must clear them.
    const deleted = await exported(trackedBytes, (blocks) =>
      blocks.filter(
        (each) => !JSON.stringify(each).includes("4.2") && !JSON.stringify(each).includes("4.8"),
      ),
    );
    expect(readFileProperties(deleted.files)).toEqual({
      title: "",
      titles: ["", "", words.kept.replace("&", "&amp;")],
      picture: false,
    });

    // Re-import and accept the tracked changes: properties update to the accepted wording.
    const acceptedCore = startCore(await createTempDataFolder());
    try {
      const { mindId, client } = await importWordBytes(
        acceptedCore,
        await createTempDataFolder(),
        trackedBytes,
        { name: "Report.docx", origin: "own" },
      );
      await resolveChanges(client, "accept");
      const files = unzip((await acceptedCore.exportMind(mindId, { format: "docx" })).data);
      expect(readFileProperties(files)).toEqual({
        title: words.titleNow,
        titles: [words.titleNow, words.headingNow, words.kept.replace("&", "&amp;")],
        picture: false,
      });
    } finally {
      acceptedCore.close();
    }

    // Re-import and edit only the body while tracked title/heading still wait: properties stay.
    const untouched = await exported(trackedBytes, (blocks) =>
      blocks.map((each) =>
        JSON.stringify(each).includes(words.body)
          ? { ...each, content: [{ type: "text", text: `${words.body} Revised.` }] }
          : each,
      ),
    );
    expect(readFileProperties(untouched.files)).toEqual({
      title: words.title,
      titles: [words.title, words.heading, words.kept.replace("&", "&amp;")],
      picture: false,
    });
  });

  test("a deck's title, slide titles and picture follow the correction", async () => {
    const title = (text: string) => sp({ ph: '<p:ph type="title"/>', body: txBody(para(text)) });
    const { parts, relationships } = fileProperties(words.title, [
      "Office Theme",
      words.title,
      words.heading,
    ]);
    const deck = pptxOf({
      slides: [{ shapes: title(words.title) }, { shapes: title(words.heading) }],
      parts: [...parts, { name: "_rels/.rels", data: PACKAGE_RELS(relationships) }],
    });
    const files = unzip(
      await applyShapeEdits(new Uint8Array(deck), [
        {
          kind: "text",
          slide: 1,
          shape: "2",
          paragraphs: [
            { source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text: words.titleNow }] },
          ],
        },
      ]),
    );
    expect(readFileProperties(files)).toEqual({
      title: words.titleNow,
      titles: ["Office Theme", words.titleNow, words.heading],
      picture: false,
    });
  });
});
