import { beforeAll, expect, test } from "vitest";
import * as Y from "yjs";
import { readRecord } from "../../src/core/checkRecord/read";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { xlsxOf } from "../helpers/office";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const DUES = "Harbour dues rose to 9 pounds in May.";

/** Checks a file with an AI that gives `DUES` as supported and each other line it is asked `verdict`. */
async function checkOf(
  name: string,
  bytes: Uint8Array,
  verdict = "own view",
  options?: { oneRunAtATime: boolean },
) {
  const started = await checkedFilesCore(
    `# Dues\n\n${DUES}\n`,
    (text) => (text === DUES ? "supported" : verdict),
    options,
  );
  const { core, files, coast, checked, asked } = started;
  const { check } = await checked(await writeSourceFile(files, name, bytes));
  return {
    asked: asked.sentences,
    pages: asked.how.length,
    check,
    /** What the window and the check's record count. */
    counted: async () => {
      const { health } = await countsOf(core, check, check.targetId, coast.id);
      const record = readRecord({
        fragment: check.blocks,
        language: "en",
        documents: await core.listDocuments(),
        kept: [],
        folderId: coast.id,
        title: "",
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: ({ quote }) => quote ?? null,
        personId: null,
      });
      return { health, toCheck: health.toCheck.length, notChecked: record.notChecked, record };
    },
  };
}
const sheetOf = (rows: string[][]) => xlsxOf([{ name: "Dues", rows }]);

// protects=a sheet's dash among figures only says there is none, so the User's AI isn't asked about it and neither the window nor the record counts it, while one that can say something is asked about and counted (#1741); fails_when=a ledger's empty cells are sent one by one, a dash in a checklist goes unchecked, or the counts say more or fewer lines than were asked
test.each([
  {
    held: "figures",
    rows: [
      ["Item", "Amount", "Change"],
      ["Berths", "1,200", "-"],
      ["Tugs", "—", "5%"],
      ["Fuel", "300", "−"],
    ],
    asked: ["1,200", "5%", "300"],
  },
  {
    held: "dashes only",
    rows: [
      ["Item", "Amount", "Note"],
      ["Berths", "1,200", "-"],
      ["Tugs", "300", "-"],
    ],
    asked: ["1,200", "300"],
  },
  {
    held: "ticks",
    rows: [
      ["Item", "Held"],
      ["Berths", "✓"],
      ["Tugs", "—"],
    ],
    asked: ["✓", "—"],
  },
  {
    held: "words",
    rows: [
      ["Item", "Held"],
      ["Berths", "Yes"],
      ["Tugs", "—"],
    ],
    asked: ["Yes", "—"],
  },
])("a dash in a column of $held", async ({ rows, asked: cells }) => {
  const { asked, counted } = await checkOf("Dues.xlsx", sheetOf(rows));
  expect(asked).toEqual(["Dues", ...cells]);
  expect(await counted()).toMatchObject({ toCheck: 0, notChecked: 0 });
});

test("a sheet with a column of dashes is asked about in as few pages as without them", async () => {
  const figures = Array.from({ length: 60 }, (_, at) => String(1200 + at));
  const [dashes, empty] = await Promise.all(
    ["-", ""].map((change) =>
      checkOf(
        "Dues.xlsx",
        sheetOf([["Item", "Change", "Amount"], ...figures.map((each) => ["Berth", change, each])]),
        "own view",
        { oneRunAtATime: true },
      ),
    ),
  );
  expect([...(dashes?.asked ?? [])].sort()).toEqual([...figures, "Dues"]);
  // The runs of a check split its pages as they come, one more or fewer: asked about, each dash
  // would be an item, and twice as many pages.
  expect(dashes?.pages).toBeLessThan((empty?.pages ?? 0) * 1.6);
});

// protects=a file checked before dashes were left out opens with the same results, a dash's among them (#1741); fails_when=the window or the record drops a result a dash already has
test("a result a dash has from an earlier check is still counted", async () => {
  const { check, counted } = await checkOf(
    "Dues.xlsx",
    sheetOf([
      ["Item", "Amount"],
      ["Berths", "none"],
      ["Tugs", "—"],
    ]),
  );
  const words = [...check.blocks.createTreeWalker((node) => node instanceof Y.XmlText)].find(
    (node) => node instanceof Y.XmlText && node.toString().includes("none"),
  );
  if (!(words instanceof Y.XmlText)) throw new Error("No such cell.");
  words.insert(4, "1,200", words.toDelta()[0]?.attributes);
  words.delete(0, 4);
  const { health, record } = await counted();
  expect(health.checkable).toBe(3);
  expect(record.sentences.map(({ text }) => text)).toEqual(["Dues", "1,200", "—"]);
});
