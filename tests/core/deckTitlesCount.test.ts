import { expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { readRecord } from "../../src/core/checkRecord/read";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { translate } from "../../src/shared/i18n";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { plainDeck } from "../helpers/pptx";

// protects=#4972: a deck of three titles and three claims says 3 not checked before its check and none after, in its tab and in the record an agent reads; fails_when=its titles are promised a result, or stay "not checked" once its claims are checked
test("a deck's titles are never counted as not checked", async () => {
  const claims = [
    "The harbour has 14 berths.",
    "Tides peak at 6 metres.",
    "Dredging cost 2 million pounds.",
  ];
  const { core } = await startAgentsCore(
    checkingModel(Object.fromEntries(claims.map((each) => [each, { verdict: "unsupported" }]))),
  );
  const folder = await createSourceFolder();
  const slides = ["Harbour plan", "Tides", "Dredging"].map((title, at) => ({
    title,
    lines: [claims[at] ?? ""],
  }));
  const [deck] = await addAndProcess(core, [
    await writeSourceFile(folder, "Harbour plan.pptx", plainDeck(slides)),
  ]);
  if (!deck) throw new Error("The deck was not added.");
  const counted = async () => {
    await checkFile(core, deck.id);
    const checkDoc = await core.readCheckDoc({ kind: "file", documentId: deck.id });
    if (!checkDoc) throw new Error("The deck has no check.");
    const documents = await core.listDocuments();
    const { state } = evaluateFileCheck(checkDoc, {
      documents,
      keptCitationTexts: [],
      folderId: null,
      keptInside: null,
    }).evaluation;
    const { blocks } = await connectToFileCheck(core, deck.id);
    const record = readRecord({
      fragment: blocks,
      language: "en",
      documents,
      kept: [],
      folderId: null,
      title: "",
      t: (key, params) => translate("en", key, params),
      model: () => null,
      readQuote: ({ quote }) => quote ?? null,
      personId: null,
    });
    return { look: state?.look, notChecked: state?.notChecked, record: record.notChecked };
  };

  // With no other Document its lines are read, and none can be checked yet.
  expect(await counted()).toEqual({ look: 0, notChecked: 3, record: 3 });
  await addAndProcess(core, [
    await writeSourceFile(folder, "Harbour survey.md", "The harbour has 12 berths."),
  ]);
  expect(await counted()).toEqual({ look: 3, notChecked: 0, record: 0 });
}, 60_000);
