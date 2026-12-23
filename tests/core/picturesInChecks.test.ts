/** What a check does with the words read from a picture in a file (#5038). */
import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { READ_FROM_PICTURE } from "../../src/core/answers/readFromPicture";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import type { ModelCall } from "../helpers/models";
import {
  PICTURED_FORMATS,
  type PicturedFormat,
  picturedFile,
  tableLines,
} from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";

const OWN = [
  "The harbour office publishes its fees for quarterly storage and crane hire every spring.",
  "The fees for quarterly storage and crane hire this year are in the table below.",
] as const;
const ROWS = [
  ["Fee", "Amount"],
  ["Quarterly storage", "$1,240"],
  ["Crane hire", "$315"],
] as const;
const RIGHT = "Quarterly storage costs $1,240.";
const WRONG = "Crane hire costs $350.";
const ABSENT = "Penguins nest on the cliffs above the harbour.";
const PLANS: Record<string, Plan> = {
  [RIGHT]: { verdict: "supported", quote: "Quarterly storage $1,240", says: "The table says so." },
  [WRONG]: {
    verdict: "contradicted",
    quote: "Crane hire $315",
    says: "The table says $315.",
    change: { from: "$350", to: "$315" },
  },
  [ABSENT]: { verdict: "unsupported" },
};

/** The words read as the model is shown them: a row on one line. */
const row = (words: string, amount: string) => new RegExp(`${words}[\\s|]*\\${amount}`);

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

async function checked(
  format: PicturedFormat,
  { unsure = [], reading = true }: { unsure?: string[]; reading?: boolean } = {},
) {
  const calls: ModelCall[] = [];
  const { adapters } = pictureReader(tableLines(ROWS, unsure), {
    held: reading ? undefined : () => new Promise(() => {}),
  });
  const { core } = await startAgentsCore(checkingModel(PLANS, calls), adapters);
  const files = await createSourceFolder();
  const [draft, fees] = await addAndProcess(core, [
    await writeSourceFile(files, "Draft.md", `${RIGHT}\n\n${WRONG}\n\n${ABSENT}\n`),
    await writeSourceFile(files, `Fees.${format}`, picturedFile(format, OWN)),
  ]);
  if (!draft || !fees) throw new Error("not added");
  const pictured = () => core.readScannedText(fees.id).then(({ pages }) => pages);
  if (reading) await vi.waitFor(async () => expect(await pictured()).toHaveLength(1), 15_000);
  const item = { kind: "file", documentId: draft.id } as const;
  await core.checkItem({ item });
  const checkDoc = await core.readCheckDoc(item);
  if (!checkDoc) throw new Error("No check.");
  const { evaluation } = evaluateFileCheck(checkDoc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId: null,
  });
  const claimOf = (words: string) =>
    evaluation.claims.find(({ sentence }) => sentence.text.includes(words));
  return { core, fees, calls, claimOf, targetId: checkDoc.targetId };
}

describe("a table in a picture", { timeout: 90_000 }, () => {
  test.each(PICTURED_FORMATS)(
    "in a %s supports the right figure and contradicts the wrong one",
    async (format) => {
      const { core, fees, calls, claimOf } = await checked(format);
      expect(claimOf(RIGHT)?.shown).toMatchObject({ state: "supported" });
      expect(claimOf(WRONG)?.shown).toMatchObject({ state: "contradicted" });
      const evidence = claimOf(RIGHT)?.check.evidence;
      expect(evidence).toMatchObject({ documentId: fees.id, pageFrom: format === "docx" ? 1 : 2 });
      expect(
        await core.readScannedQuote({
          documentId: fees.id,
          contentHash: fees.contentHash,
          pageFrom: evidence?.pageFrom ?? null,
          pageTo: evidence?.pageTo ?? null,
          quote: evidence?.quote ?? "",
        }),
      ).toEqual({ from: "picture", unsure: [] });

      const shown = shownPassages(
        calls.flatMap((call) => [call.prompt, ...call.results.map(({ text }) => text)]).join("\n"),
      );
      const ofPicture = shown.filter(({ text }) => row("Quarterly storage", "$1,240").test(text));
      expect(ofPicture.length).toBeGreaterThan(0);
      for (const { text } of ofPicture) {
        expect(text.startsWith(READ_FROM_PICTURE)).toBe(true);
        expect(text).toMatch(row("Crane hire", "$315"));
      }
      const own = shown.filter((passage) => !ofPicture.includes(passage));
      expect(own.some(({ text }) => text.includes("every spring"))).toBe(true);
      expect(own.some(({ text }) => text.includes(READ_FROM_PICTURE))).toBe(false);
    },
  );

  test("never contradicts on a digit the reader isn't sure of", async () => {
    const { claimOf } = await checked("pdf", { unsure: ["315"] });
    expect(claimOf(WRONG)?.shown).toMatchObject({ state: "not-checked", reason: "unsure-word" });
    expect(claimOf(RIGHT)?.shown).toMatchObject({ state: "supported" });
  });

  test.each(PICTURED_FORMATS)(
    "in a %s isn't said to be unread once it was read, and is until then",
    async (format) => {
      const [read, unread] = await Promise.all([
        checked(format),
        checked(format, { reading: false }),
      ]);
      const said = ({ core, claimOf, targetId }: typeof read) =>
        core.pictureNotRead({ targetId, checkId: claimOf(ABSENT)?.check.id ?? "" });
      expect(await said(read)).toBeNull();
      expect(await said(unread)).toMatchObject({ documentId: unread.fees.id });
    },
  );

  test("waits while a check runs, and is read after it", async () => {
    let finish = () => {};
    let started = () => {};
    const [until, running] = [
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
      new Promise<void>((resolve) => {
        started = resolve;
      }),
    ];
    const plan: Plan = {
      reply: {
        text: "The verdict is not found.",
        pause: { after: 0, until, reached: () => started() },
      },
    };
    const { adapters, asked } = pictureReader(tableLines(ROWS));
    const { core } = await startAgentsCore(checkingModel({ [ABSENT]: plan }), adapters);
    const files = await createSourceFolder();
    const [draft] = await addAndProcess(core, [
      await writeSourceFile(files, "Draft.md", `${ABSENT}\n`),
      await writeSourceFile(files, "Tides.md", "Spring tides come at new moon.\n"),
    ]);
    if (!draft) throw new Error("not added");
    const check = core.checkItem({ item: { kind: "file", documentId: draft.id } });
    await running;
    await addAndProcess(core, [await writeSourceFile(files, "Fees.pdf", picturedFile("pdf", OWN))]);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(asked).not.toHaveBeenCalled();
    finish();
    await check;
    await vi.waitFor(() => expect(asked).toHaveBeenCalled(), 15_000);
  });
});
