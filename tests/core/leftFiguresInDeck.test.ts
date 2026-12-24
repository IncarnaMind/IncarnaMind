/**
 * A deck corrected on its slides says where the old figure still stands (#5062): in the speaker
 * notes, a chart, a picture's description or the title in its properties, none of which a slide
 * lets the User correct. Through the core's API, as the viewer calls it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import type { LeftFigures } from "../../src/core/api";
import { createDeckCorrections } from "../../src/core/decks/corrections";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { started, structured } from "../helpers/handedFiles";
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
  /** Those numbers are typed into the chart, which has no data sheet. */
  typedIn?: boolean;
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

const chartPart = (at: number, values: number[], typedIn = false): ZipInput => {
  const points = values
    .map((value, idx) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`)
    .join("");
  const held = typedIn
    ? `<c:numLit>${points}</c:numLit>`
    : `<c:numRef><c:f>S!A1</c:f><c:numCache>${points}</c:numCache></c:numRef>`;
  return {
    name: `ppt/charts/chart${at}.xml`,
    data: `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${NS}><c:chart><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:val>${held}</c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
  };
};

const deckOf = (...pages: Page[]) =>
  new Uint8Array(
    pptxOf({
      slides: pages.map(({ text, notes, chart, description, more }, index) => ({
        shapes:
          sp({ id: 3, name: "Body", spPr: xfrm(0, 0, 4572000, 914400), body: txBody(para(text)) }) +
          (more
            ? sp({
                id: 5,
                name: "More",
                spPr: xfrm(0, 1828800, 4572000, 914400),
                body: txBody(para(more)),
              })
            : "") +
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
        ...pages.flatMap(({ notes, chart, typedIn }, index) => [
          ...(notes ? [notesPart(index + 1, notes)] : []),
          ...(chart ? [chartPart(index + 1, chart, typedIn)] : []),
        ]),
      ],
    }),
  );

/** What is left once the first slide's text reads `now`. */
const left = (now: string, first: Page, ...others: Page[]): Promise<LeftFigures | null> =>
  createDeckCorrections().wrote(
    deckOf(first, ...others),
    deckOf({ ...first, text: now }, ...others),
  );

const REVENUE = "Revenue was 4.2 million in Q3.";
const CORRECTED = "Revenue was 4.8 million in Q3.";

describe("a figure corrected on a slide", () => {
  // protects=the line names the old figure as it was written and each place that keeps it; fails_when=a place is missed or named wrongly.
  test.each([
    ["the notes", { notes: "Say that 4.2 million is a record." }, "notes"],
    ["its chart", { chart: [3.1, 4.2] }, "chart"],
    ["a chart with no data sheet", { chart: [3.1, 4.2], typedIn: true }, "chart"],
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

  test("isn't named in its chart when only its currency changed", async () => {
    const page = { text: "Revenue was $4.2 million in Q3.", chart: [3.1, 4.2] };
    expect(await left("Revenue was €4.2 million in Q3.", page)).toBeNull();
  });

  test("isn't looked for among the bare numbers of another slide's chart", async () => {
    expect(await left(CORRECTED, { text: REVENUE }, { text: "Costs", chart: [4.2, 9] })).toBeNull();
  });
});

const EDITED = {
  en: {
    was: REVENUE,
    half: "Revenue was 4.5 million in Q3.",
    now: CORRECTED,
    cut: "Revenue was in Q3.",
    reworded: "Revenue was 4.8 million in the third quarter.",
    notes: (figure: string) => `${figure}, and 12% up.`,
    figures: ["4.2 million", "4.5 million", "4.8 million"],
    other: ["Costs held.", "Costs held in Q3."],
  },
  zh: {
    was: "第三季度营业收入为 4.2 亿元。",
    half: "第三季度营业收入为 4.5 亿元。",
    now: "第三季度营业收入为 4.8 亿元。",
    cut: "第三季度营业收入为。",
    reworded: "三季度营业收入为 4.8 亿元。",
    notes: (figure: string) => `请强调${figure}，同比增长 12%。`,
    figures: ["4.2 亿元", "4.5 亿元", "4.8 亿元"],
    other: ["成本持平。", "第三季度成本持平。"],
  },
} as const;

describe.each(Object.entries(EDITED))("a deck corrected in the app, %s", (_, words) => {
  const [first, between] = words.figures;
  beforeAll(() => buildAgentShim(), 60_000);
  const inNotes = (figure: string) => ({ figures: [figure], places: ["notes"] });

  /** The deck added, with what each kind of edit of it does. */
  async function opened(notes: string) {
    const path = join(await createSourceFolder(), "Review.pptx");
    await writeFile(path, deckOf({ text: words.was, more: words.other[0], notes }));
    const { core: running, coast, writer } = await started();
    const [document] = await addAndProcess(running, [path]);
    if (!document) throw new Error("not added");
    await running.assignDocumentGroup(document.id, coast.id);
    const agent = await connectLegacyAgent(writer.launch);
    let shown = document.contentHash;
    const typed = async (text: string, sittingId: string | null, shape = "3") => {
      const edit = await running.editDeck({
        documentId: document.id,
        sittingId,
        shown,
        edits: [
          {
            kind: "text",
            slide: 1,
            shape,
            paragraphs: [{ source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text }] }],
          },
        ],
      });
      if (edit.kind !== "saved") throw new Error("Not saved");
      shown = edit.contentHash;
      return edit;
    };
    /** An AI's change, confirmed by the User. */
    const confirmed = async (change: Record<string, unknown>) => {
      const documentId = document.id;
      const { version } = structured<{ version: string }>(
        await agent.callTool({ name: "read_deck", arguments: { documentId } }),
      );
      const { proposalId } = structured<{ proposalId: string }>(
        await agent.callTool({
          name: "propose_deck_changes",
          arguments: { documentId, version, summary: "One change", changes: [change] },
        }),
      );
      return running.acceptDeckProposal(proposalId);
    };
    return { running, typed, confirmed };
  }

  // protects=each correction by hand says what the deck still says, its Undo no longer does, and a later correction in the sitting keeps the earlier one's; fails_when=the result of an edit leaves it out or an Undo keeps it.
  test("by hand, taken back and corrected again", async () => {
    const { running, typed } = await opened(words.notes(first));
    const once = await typed(words.now, null);
    expect(once.leftFigures).toEqual(inNotes(first));
    const undone = await running.undoDeckEdit(once.sittingId, once.stepId);
    expect(undone).toMatchObject({ kind: "saved" });
    expect(undone).not.toHaveProperty("leftFigures");
    const again = await typed(words.now, once.sittingId);
    const more = await typed(words.reworded, again.sittingId);
    expect(more.leftFigures).toEqual(inNotes(first));
  });

  // protects=a figure corrected in two goes is looked for as it stood at each; fails_when=only the deck as the sitting began is compared, so notes brought to the first correction are passed over.
  test("twice in one go, the notes holding the figure in between", async () => {
    const { running, typed } = await opened(words.notes(between));
    const half = await typed(words.half, null);
    expect(half).not.toHaveProperty("leftFigures");
    const full = await typed(words.now, half.sittingId);
    expect(full.leftFigures).toEqual(inNotes(between));
    expect(await running.undoDeckEdit(full.sittingId, full.stepId)).not.toHaveProperty(
      "leftFigures",
    );
    const redone = await running.redoDeckEdit(full.sittingId, full.stepId);
    expect(redone).toMatchObject({ leftFigures: inNotes(between) });
  });

  test("taken out in one go and written in the next", async () => {
    const { typed } = await opened(words.notes(first));
    const cut = await typed(words.cut, null);
    expect(cut).not.toHaveProperty("leftFigures");
    expect((await typed(words.now, cut.sittingId)).leftFigures).toEqual(inNotes(first));
  });

  // protects=the line stays through a new sitting about something else; fails_when=what the deck still says is read against that sitting's start alone.
  test("then opened again and edited about something else", async () => {
    const { running, typed } = await opened(words.notes(first));
    const once = await typed(words.now, null);
    await running.closeDeckSitting(once.sittingId);
    const later = await typed(words.other[1], null, "5");
    expect(later.sittingId).not.toBe(once.sittingId);
    expect(later.leftFigures).toEqual(inNotes(first));
  });

  // protects=an AI's change of something else keeps the line, its change of the notes ends it, and that change's Undo brings it back; fails_when=a confirmed change is read against itself alone, or its Undo says nothing.
  test("then changed by an AI, and that taken back", async () => {
    const { running, typed, confirmed } = await opened(words.notes(first));
    await typed(words.now, null);
    const elsewhere = await confirmed({
      kind: "text",
      slide: 1,
      shape: "5",
      paragraphs: [words.other[1]],
    });
    expect(elsewhere.leftFigures).toEqual(inNotes(first));
    const notes = await confirmed({
      kind: "notes",
      slide: 1,
      paragraphs: [words.notes(words.figures[2])],
    });
    expect(notes).not.toHaveProperty("leftFigures");
    const undone = await running.undoDeckProposal(notes.undoId);
    expect(undone.leftFigures).toEqual(inNotes(first));
  });

  test("by an AI, and taken back", async () => {
    const { running, confirmed } = await opened(words.notes(first));
    const accepted = await confirmed({
      kind: "text",
      slide: 1,
      shape: "3",
      paragraphs: [words.now],
    });
    expect(accepted.leftFigures).toEqual(inNotes(first));
    expect(await running.undoDeckProposal(accepted.undoId)).not.toHaveProperty("leftFigures");
  });
});
