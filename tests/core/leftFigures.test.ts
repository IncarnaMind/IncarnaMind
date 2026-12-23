/** Figures corrected in a Word file's text that the file still says where the Note doesn't show them. */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { LeftFigures } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { fileProperties } from "../helpers/fileProperties";
import { editMind } from "../helpers/minds";
import {
  field,
  PNG,
  paragraph,
  picture,
  run,
  textBox,
  tracked,
  type WordFileInput,
  wordFile,
} from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const WORDS = {
  en: {
    body: "Revenue rose to 4.2 million in 2025.",
    also: "The 4.2 million includes grants.",
    figure: "4.2 million",
    now: "4.8 million",
    said: (figure: string) => `Draft: ${figure}`,
    others: ["14.2 million", "4.25 million", "4.2%", "4.2 billion", "4.2"],
    currency: {
      body: "Revenue rose to $4.2 million in 2025.",
      from: "$4.2 million",
      to: "€4.2 million",
    },
    wide: { body: "Margin was １２％ in the year.", from: "１２％", to: "１５％" },
    both: "Revenue was 4.2 million, against a plan of 4.8 million.",
  },
  zh: {
    body: "2025年收入增至4.2亿元。",
    also: "其中4.2亿元包括补贴。",
    figure: "4.2亿元",
    now: "4.8亿元",
    said: (figure: string) => `草稿：${figure}`,
    others: ["14.2亿元", "4.25亿元", "4.2%", "4.2万元", "4.2"],
    currency: { body: "2025年收入增至4.2亿美元。", from: "4.2亿美元", to: "4.2亿欧元" },
    wide: { body: "全年毛利率为１２％。", from: "１２％", to: "１５％" },
    both: "收入为4.2亿元，计划为4.8亿元。",
  },
} as const;

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SECTION =
  '<w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="11906" w:h="16838"/>';
const CHART = {
  frame:
    '<w:r><w:drawing><wp:inline><wp:extent cx="1" cy="1"/><wp:docPr id="5" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>',
  rels: `<Relationship Id="rIdChart" Type="${REL}/chart" Target="charts/chart1.xml"/>`,
  part: (values: readonly string[]) => ({
    name: "word/charts/chart1.xml",
    data: `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Sheet1!$B$2:$B$3</c:f><c:numCache>${values.map((each, at) => `<c:pt idx="${at}"><c:v>${each}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
  }),
};

const corrected =
  (from: string, to: string) =>
  (node: JSONContent): JSONContent => ({
    ...node,
    ...(node.text !== undefined && { text: node.text.replaceAll(from, to) }),
    ...(node.content && { content: node.content.map(corrected(from, to)) }),
  });

async function leftIn(
  file: WordFileInput,
  edit: (blocks: JSONContent[]) => JSONContent[],
  trackChanges = false,
): Promise<LeftFigures | undefined> {
  const core = startCore(await createTempDataFolder());
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile(file),
    { name: "Report.docx", origin: "own" },
  );
  editMind(client, edit);
  await client.settled();
  const { word } = await core.exportMind(mindId, { format: "docx", trackChanges });
  core.close();
  return word?.leftFigures;
}

describe.each(Object.entries(WORDS))("a corrected figure left in a Word file, %s", (_, words) => {
  const { figure, now, said } = words;
  const correct = (blocks: JSONContent[]) => blocks.map(corrected(figure, now));
  const withHeader = (header: string): WordFileInput => ({
    body: paragraph(words.body),
    headers: { rIdH1: paragraph(header) },
    sectPr: SECTION,
  });

  test("is named with each place that still says it", async () => {
    const { parts, relationships } = fileProperties(said(figure), [], said(figure));
    const left = await leftIn(
      {
        body: [
          paragraph(words.body),
          paragraph(textBox([said(figure)])),
          paragraph(picture("rIdPic", said(figure))),
          paragraph(CHART.frame),
        ].join(""),
        headers: { rIdH1: paragraph(said(figure)) },
        media: { rIdPic: { name: "media/image1.png", data: PNG } },
        sectPr: SECTION,
        rels: CHART.rels,
        parts: [...parts, CHART.part(["3.9", "4.2"])],
        packageRels: relationships,
      },
      correct,
    );
    expect(left?.figures).toEqual([figure]);
    expect(new Set(left?.places)).toEqual(
      new Set([
        "header",
        "textBox",
        "description",
        "chart",
        "title",
        "subject",
        "keywords",
        "comments",
      ]),
    );
  });

  test("isn't found in a longer figure, or in one with another unit or sign", async () => {
    for (const other of words.others)
      expect(await leftIn(withHeader(said(other)), correct), other).toBeUndefined();
  });

  test("isn't found in what a field works out, nor in words a change took out", async () => {
    expect(await leftIn(withHeader(field("DOCPROPERTY Total", figure)), correct)).toBeUndefined();
    const removed = `${run(said(now))}${tracked("del", 60, "Dana Kim", figure)}`;
    expect(await leftIn(withHeader(removed), correct)).toBeUndefined();
  });

  test("isn't said while the text still says it, or once its sentence is cut", async () => {
    const twice = {
      ...withHeader(said(figure)),
      body: `${paragraph(words.body)}${paragraph(words.also)}`,
    };
    expect(
      await leftIn(twice, (blocks) =>
        blocks.map((each, at) => (at === 0 ? corrected(figure, now)(each) : each)),
      ),
    ).toBeUndefined();
    expect(await leftIn(twice, correct)).toEqual({ figures: [figure], places: ["header"] });
    expect(
      await leftIn(withHeader(said(figure)), (blocks) => blocks.map(corrected(figure, ""))),
    ).toBeUndefined();
  });

  // protects=a figure is corrected where only its currency changed, where its digits are full-width, and where the new figure stood in its paragraph already; fails_when=the header keeps the old one and the Saved line says nothing.
  test("is named when only its currency changed, in full-width digits, or beside the new figure", async () => {
    const { currency, wide, both } = words;
    for (const [body, from, to, left] of [
      [currency.body, currency.from, currency.to, currency.from],
      [wide.body, wide.from, wide.to, wide.from],
      [both, figure, now, figure],
    ] as const)
      expect(
        await leftIn({ ...withHeader(said(from)), body: paragraph(body) }, (blocks) =>
          blocks.map(corrected(from, to)),
        ),
        body,
      ).toEqual({ figures: [left], places: ["header"] });
  });

  test("isn't said where its sentence is cut beside the new figure, or for another currency's", async () => {
    const { currency, both } = words;
    expect(
      await leftIn({ ...withHeader(said(figure)), body: paragraph(both) }, (blocks) =>
        blocks.map(corrected(figure, "")),
      ),
    ).toBeUndefined();
    expect(
      await leftIn({ ...withHeader(said(currency.to)), body: paragraph(currency.body) }, (blocks) =>
        blocks.map(corrected(currency.from, currency.to)),
      ),
    ).toBeUndefined();
  });

  test("is said of a file with the edit tracked, which accepting it leaves in the header", async () => {
    const left = { figures: [figure], places: ["header"] };
    expect(await leftIn(withHeader(said(figure)), correct, true)).toEqual(left);
    expect(await leftIn(withHeader(said(now)), correct, true)).toBeUndefined();
  });
});
