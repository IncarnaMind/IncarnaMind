/**
 * What the card of a result that found nothing says of a picture no check reads (#5038): which
 * Document and slide the check was given for the sentence hold one, asked when the card opens.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../helpers/pptx";

const WORDS = {
  en: {
    report: "Report.md",
    deck: "Customer service Q4.pptx",
    claim: "Customers waited 42 seconds on average for an answer in Q4.",
    first: "Customer service in the fourth quarter",
    second: "Average wait for an answer, by month, Q4",
  },
  "zh-CN": {
    report: "报告.md",
    deck: "客服第四季度.pptx",
    claim: "第四季度客户平均等待 42 秒才有人接听。",
    first: "客服中心第四季度回顾",
    second: "第四季度客户平均等待时间（按月）",
  },
} as const;
type Language = keyof typeof WORDS;

const picture = (part: string, width: number, height: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${part}"/></p:blipFill><p:spPr>${xfrm(500_000, 1_500_000, width, height)}</p:spPr></p:pic>`;
type Size = readonly [number, number];
const CHART: Size = [6_000_000, 3_000_000];
const LOGO: Size = [700_000, 300_000];

/** A deck of two titled slides, the second holding a picture of this size. */
const deckOf = (words: (typeof WORDS)[Language], [width, height]: Size) =>
  pptxOf({
    slides: [words.first, words.second].map((title, at) => ({
      shapes: `${sp({ id: 2, name: "Title", ph: `<p:ph type="title"/>`, body: txBody(para(title)) })}${at === 1 ? picture("rImage", width, height) : ""}`,
      ...(at === 1 && { rels: rel("rImage", "image", "../media/image1.png") }),
    })),
    parts: [{ name: "ppt/media/image1.png", data: Buffer.from("not really a picture") }],
  });

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

async function checkedReport(
  language: Language,
  { size = CHART, walled = false, late = false } = {},
) {
  const words = WORDS[language];
  const { core } = await startAgentsCore(
    checkingModel({ [words.claim]: { verdict: "unsupported" } }),
  );
  await core.updateSettings({ user: { language } });
  const files = await createSourceFolder();
  const [report, other] = await addAndProcess(core, [
    await writeSourceFile(files, words.report, `${words.claim}\n`),
    await writeSourceFile(files, "Tides.md", "Spring tides come at new moon and at full moon.\n"),
  ]);
  if (!report || !other) throw new Error("not added");
  const addDeck = async () => {
    const path = await writeSourceFile(files, words.deck, deckOf(words, size));
    const [deck] = await addAndProcess(core, [path]);
    if (!deck) throw new Error("not added");
    if (walled) {
      const folder = await core.createLibraryGroup({ name: "Private", description: "" });
      await core.assignDocumentGroup(deck.id, folder.id);
      await core.updateLibraryGroup(folder.id, {
        name: folder.name,
        description: folder.description,
        keepInside: true,
      });
    }
    return deck;
  };
  const before = late ? null : await addDeck();
  const item = { kind: "file", documentId: report.id } as const;
  await core.checkItem({ item });
  const deck = before ?? (await addDeck());
  const checkDoc = await core.readCheckDoc(item);
  if (!checkDoc) throw new Error("No check.");
  const { evaluation } = evaluateFileCheck(checkDoc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId: null,
  });
  const claim = evaluation.claims.find((each) => each.sentence.text.includes(words.claim));
  expect(claim?.check.state).toBe("unsupported");
  const found = await core.pictureNotRead({
    targetId: checkDoc.targetId,
    checkId: claim?.check.id ?? "",
  });
  return { words, deck, found };
}

describe("a picture no check reads, where nothing was found (#5038)", { timeout: 60_000 }, () => {
  // protects=a result that found nothing names the slide whose chart picture wasn't read, in a Document its check was given, in EN and ZH (#5038); fails_when=it names no slide, the wrong one, or another Document; no_claim=what the picture holds.
  test.each(["en", "zh-CN"] as const)("names the Document and the slide (%s)", async (language) => {
    const { words, deck, found } = await checkedReport(language);
    expect(found).toMatchObject({
      documentId: deck.id,
      name: words.deck.replace(".pptx", ""),
      kind: "pptx",
      page: 2,
    });
  });

  // protects=the line shows only for a picture that could hold a chart, in a Document the check could reach and had when it ran (#5038); fails_when=a logo, a Document kept inside another Folder or one added since is named; no_claim=the Document's own card.
  test.each([
    { of: "a logo", options: { size: LOGO } },
    { of: "a Document kept inside another Folder", options: { walled: true } },
    { of: "a Document added since", options: { late: true } },
  ])("says nothing of $of", async ({ options }) => {
    expect((await checkedReport("en", options)).found).toBeNull();
  });
});
