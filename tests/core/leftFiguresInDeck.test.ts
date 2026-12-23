/**
 * A deck corrected on its slides says where the old figure still stands (#5062): in the speaker
 * notes, a chart, a picture's description or the title in its properties, none of which a slide
 * lets the User correct. Through the core's API, as the viewer calls it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import type { LeftFigures } from "../../src/core/api";
import { leftInDeck } from "../../src/core/exports/pptxPatch/leftFigures";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";
import type { ZipInput } from "../helpers/zip";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const relation = (id: string, kind: string, target: string) =>
  `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"/>`;

interface Page {
  text: string;
  notes?: string;
  /** The numbers a chart on the slide draws. */
  chart?: number[];
  description?: string;
  /** A second text box. */
  more?: string;
}

function notesPart(at: number, text: string): ZipInput {
  const shape = (id: number, ph: string, body: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="N${id}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
  return {
    name: `ppt/notesSlides/notesSlide${at}.xml`,
    data: `<p:notes ${NS}><p:cSld><p:spTree>${shape(2, '<p:ph type="body" idx="1"/>', para(text))}${shape(3, '<p:ph type="sldNum" idx="2"/>', `<a:p><a:fld id="{1}" type="slidenum"><a:t>${at}</a:t></a:fld></a:p>`)}</p:spTree></p:cSld></p:notes>`,
  };
}

const chartPart = (at: number, values: number[]): ZipInput => ({
  name: `ppt/charts/chart${at}.xml`,
  data: `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${NS}><c:chart><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>S!A1</c:f><c:numCache>${values.map((value, idx) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
});

const deckOf = (...pages: Page[]) =>
  new Uint8Array(
    pptxOf({
      slides: pages.map(({ text, notes, chart, description, more }, index) => ({
        shapes:
          sp({ id: 3, name: "Body", spPr: xfrm(0, 0, 4572000, 914400), body: txBody(para(text)) }) +
          (more ? sp({ id: 5, name: "More", body: txBody(para(more)) }) : "") +
          (description
            ? `<p:pic><p:nvPicPr><p:cNvPr id="6" name="Picture" descr="${description}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill/><p:spPr/></p:pic>`
            : ""),
        rels:
          (notes ? relation("rN", "notesSlide", `../notesSlides/notesSlide${index + 1}.xml`) : "") +
          (chart ? relation("rC", "chart", `../charts/chart${index + 1}.xml`) : ""),
      })),
      parts: [
        {
          name: "_rels/.rels",
          data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relation("rId1", "officeDocument", "ppt/presentation.xml")}</Relationships>`,
        },
        ...pages.flatMap(({ notes, chart }, index) => [
          ...(notes ? [notesPart(index + 1, notes)] : []),
          ...(chart ? [chartPart(index + 1, chart)] : []),
        ]),
      ],
    }),
  );

/** What is left once the first slide's text reads `now`. */
const left = (now: string, first: Page, ...others: Page[]): Promise<LeftFigures | null> =>
  leftInDeck(deckOf(first, ...others), deckOf({ ...first, text: now }, ...others));

const REVENUE = "Revenue was 4.2 million in Q3.";
const CORRECTED = "Revenue was 4.8 million in Q3.";

describe("a figure corrected on a slide", () => {
  // protects=the line names the old figure as it was written and each place that keeps it; fails_when=a place is missed or named wrongly.
  test.each([
    ["the notes", { notes: "Say that 4.2 million is a record." }, "notes"],
    ["its chart", { chart: [3.1, 4.2] }, "chart"],
    ["a picture's description", { description: "A bar at 4.2 million" }, "description"],
  ] as const)("is named where %s still says it", async (_, page, place) => {
    const held = { text: REVENUE, ...page } as Page;
    expect(await left(CORRECTED, held)).toEqual({ figures: ["4.2 million"], places: [place] });
  });

  test("is named in another slide's notes, and in Chinese", async () => {
    expect(
      await left(CORRECTED, { text: REVENUE }, { text: "Outlook", notes: "Up from 4.2 million." }),
    ).toEqual({ figures: ["4.2 million"], places: ["notes"] });
    expect(
      await left("营业收入为 4.8 亿元。", {
        text: "营业收入为 4.2 亿元。",
        notes: "营业收入 4.2 亿元，创新高。",
      }),
    ).toEqual({ figures: ["4.2 亿元"], places: ["notes"] });
  });

  // protects=no line where nothing is left, or where the figure is another one; fails_when=the line is shown over a deck that says the right thing.
  test.each([
    ["the notes say the new figure", CORRECTED, { notes: "4.8 million, a record." }],
    ["only the words changed", "Revenue was 4.2 million, a record.", { notes: "4.2 million" }],
    ["the sentence was taken out", "In Q3.", { notes: "4.2 million" }],
    ["another box on a slide still says it", CORRECTED, { notes: "4.2 million", more: REVENUE }],
    ["the slide's number is the old figure", "We won 2 deals.", { notes: "Pause here." }],
  ] as const)("is not named when %s", async (_, now, page) => {
    const text = now === "We won 2 deals." ? "We won 1 deals." : REVENUE;
    expect(await left(now, { text, ...page })).toBeNull();
  });

  test("isn't looked for among the bare numbers of another slide's chart", async () => {
    expect(await left(CORRECTED, { text: REVENUE }, { text: "Costs", chart: [4.2, 9] })).toBeNull();
  });
});

let core: Core | null = null;
afterEach(() => {
  core?.close();
  core = null;
});

// protects=each correction by hand says what the deck still says, its Undo no longer does, and a later correction in the sitting keeps the earlier one's; fails_when=the result of an edit leaves it out or an Undo keeps it.
test("a deck corrected by hand, taken back and corrected again", async () => {
  const path = join(await createSourceFolder(), "Review.pptx");
  await writeFile(path, deckOf({ text: REVENUE, notes: "4.2 million, and 12% up." }));
  core = startCore(await createTempDataFolder());
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("not added");
  const typed = async (text: string, sittingId: string | null) => {
    const edit = await core?.editDeck({
      documentId: document.id,
      sittingId,
      shown: document.contentHash,
      edits: [
        {
          kind: "text",
          slide: 1,
          shape: "3",
          paragraphs: [{ source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text }] }],
        },
      ],
    });
    if (edit?.kind !== "saved") throw new Error("Not saved");
    return edit;
  };
  const first = await typed(CORRECTED, null);
  expect(first.leftFigures).toEqual({ figures: ["4.2 million"], places: ["notes"] });
  const undone = await core.undoDeckEdit(first.sittingId, first.stepId);
  expect(undone).toMatchObject({ kind: "saved" });
  expect(undone).not.toHaveProperty("leftFigures");
  const again = await typed(CORRECTED, first.sittingId);
  const more = await typed("Revenue was 4.8 million in the third quarter.", again.sittingId);
  expect(more.leftFigures).toEqual({ figures: ["4.2 million"], places: ["notes"] });
});
