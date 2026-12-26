/**
 * Hidden runs inside Word equations (`m:oMath`, `m:oMathPara`) follow the same `w:vanish` and
 * style rules as other Word runs: hidden terms aren't indexed or sent to checks, an all-hidden
 * equation leaves nothing behind, and the file says hidden text wasn't read.
 */
import { join } from "node:path";
import { afterEach, beforeAll, expect, test } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { METADATA_VERSION } from "../../src/core/documents/metadataVersion";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { noteStateParts } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { unreadOfParts, unreadPartsText } from "../../src/shared/unreadFiles";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { paragraph, run, STYLES, wordFile } from "../helpers/word";

const HIDDEN_STYLES = `${STYLES}<w:style w:type="paragraph" w:styleId="Remark"><w:name w:val="Remark"/><w:basedOn w:val="Normal"/><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="character" w:styleId="Aside"><w:name w:val="Aside"/><w:rPr><w:vanish/></w:rPr></w:style>`;

const open: Core[] = [];
const opened = (dataDir: string) => {
  const core = startCore(dataDir);
  open.push(core);
  return core;
};
afterEach(() => {
  for (const core of open.splice(0)) core.close();
});

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

// protects=hidden words in a Word equation are not indexed and the file reports unread hidden text; fails_when=a hidden equation run is indexed, an all-hidden equation leaves stray symbols behind, or hidden text goes unreported
test("hidden words in a Word equation are not indexed", async () => {
  const core = opened(await createTempDataFolder());
  const hiddenTerm = "<m:r><w:rPr><w:vanish/></w:rPr><m:t>secret offer 3500</m:t></m:r>";
  const equation = `<m:oMath>${hiddenTerm}</m:oMath>`;
  const partial =
    "<m:oMath><m:r><m:t>x + </m:t></m:r><m:r><w:rPr><w:vanish/></w:rPr><m:t>999</m:t></m:r><m:r><m:t>1</m:t></m:r></m:oMath>";
  const allHiddenFraction =
    "<m:oMath><m:f><m:num><m:r><w:rPr><w:vanish/></w:rPr><m:t>a</m:t></m:r></m:num><m:den><m:r><w:rPr><w:vanish/></w:rPr><m:t>b</m:t></m:r></m:den></m:f></m:oMath>";
  const allHiddenRad =
    "<m:oMath><m:rad><m:deg/><m:e><m:r><w:rPr><w:vanish/></w:rPr><m:t>c</m:t></m:r></m:e></m:rad></m:oMath>";
  const allHiddenDelim =
    "<m:oMath><m:d><m:e><m:r><w:rPr><w:vanish/></w:rPr><m:t>d</m:t></m:r></m:e></m:d></m:oMath>";
  const styledChar =
    '<m:oMath><m:r><w:rPr><w:rStyle w:val="Aside"/></w:rPr><m:t>aside 777</m:t></m:r></m:oMath>';
  const styledPara = "<m:oMath><m:r><m:t>para hidden 888</m:t></m:r></m:oMath>";
  const shownInHiddenPara =
    '<m:oMath><m:r><w:rPr><w:vanish w:val="0"/></w:rPr><m:t>visible 42</m:t></m:r></m:oMath>';
  const path = await writeSourceFile(
    await createSourceFolder(),
    "Offer.docx",
    wordFile({
      styles: HIDDEN_STYLES,
      body: [
        paragraph(run("The offer is public. ") + equation),
        paragraph(partial),
        paragraph(allHiddenFraction + allHiddenRad + allHiddenDelim),
        paragraph(run("After aside. ") + styledChar),
        paragraph(styledPara, { style: "Remark" }),
        paragraph(shownInHiddenPara, { style: "Remark" }),
      ].join(""),
    }),
  );
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("Document was not added");
  const text = (await core.readDocumentText(document.id)).pages.map(({ text }) => text).join("\n");
  expect(text).toContain("The offer is public.");
  expect(text).toContain("x + 1");
  expect(text).toContain("After aside.");
  expect(text).toContain("visible 42");
  for (const secret of ["secret offer 3500", "999", "aside 777", "para hidden 888"])
    expect(text).not.toContain(secret);
  expect(text).not.toContain("/");
  expect(text).not.toContain("√");
  expect(text).not.toContain("()");
  if (!document.unreadParts) throw new Error("Nothing says it hides text.");
  expect(unreadPartsText(document.unreadParts, (key, params) => translate("en", key, params))).toBe(
    "hidden text wasn’t read",
  );
  expect(unreadOfParts(document.unreadParts)).toBe(true);
});

// protects=a Word file with an equation hidden by vanish or style read before this version is re-read via metadata fill; fails_when=the earlier index keeps hidden equation words or plain Word files are re-processed
test("a Word file with a hidden equation read by version 45 is read again", async () => {
  const dataDir = await createTempDataFolder();
  const files = await createSourceFolder();
  const equation =
    "<m:oMath><m:r><w:rPr><w:vanish/></w:rPr><m:t>secret offer 3500</m:t></m:r></m:oMath>";
  const first = opened(dataDir);
  const [hiding, plain] = await addAndProcess(first, [
    await writeSourceFile(
      files,
      "Offer.docx",
      wordFile({ body: paragraph(run("The offer is public. ") + equation) }),
    ),
    await writeSourceFile(files, "Plain.docx", wordFile({ body: paragraph("Public only.") })),
  ]);
  if (!hiding || !plain) throw new Error("Not added.");
  first.close();

  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    for (const table of ["document_pages", "passages"]) {
      db.run(`UPDATE ${table} SET text = text || ' secret offer 3500' WHERE document_id = ?`, [
        hiding.id,
      ]);
    }
    db.run(
      "UPDATE documents SET processing_version = 45, metadata_version = 7, unread_parts = NULL",
    );
  } finally {
    db.close();
  }

  const second = opened(dataDir);
  await expect
    .poll(
      () =>
        [hiding, plain].map(
          ({ id }) =>
            queryDatabase<{ processing_version: number; metadata_version: number }>(
              dataDir,
              "SELECT processing_version, metadata_version FROM documents WHERE id = ?",
              [id],
            )[0],
        ),
      { timeout: 20_000 },
    )
    .toEqual([
      { processing_version: PROCESSING_VERSION, metadata_version: METADATA_VERSION },
      { processing_version: PROCESSING_VERSION, metadata_version: METADATA_VERSION },
    ]);
  await waitForProcessing(second, [hiding.id]);
  const text = (await second.readDocumentText(hiding.id)).pages.map(({ text }) => text).join("\n");
  expect(text).toContain("The offer is public.");
  expect(text).not.toContain("secret offer 3500");
});

// protects=a file check on a Word file leaves out hidden words inside an equation, names hidden text, and keeps the equation on export; fails_when=the hidden equation term is asked, hidden text goes unnamed, or export drops the equation
test("a checked Word file leaves out hidden runs in an equation and keeps them on export", async () => {
  const equation =
    "<m:oMath><m:r><m:t>x = </m:t></m:r><m:r><w:rPr><w:vanish/></w:rPr><m:t>3500</m:t></m:r><m:r><m:t>100</m:t></m:r></m:oMath>";
  const displayHidden =
    "<m:oMathPara><m:oMath><m:r><m:t>y = 777</m:t></m:r></m:oMath></m:oMathPara>";
  const made = await checkedFilesCore(
    "The ferry carried 412,000 passengers in 2025.",
    () => "supported",
  );
  const { check } = await made.checked(
    await writeSourceFile(
      made.files,
      "Formula.docx",
      wordFile({
        styles: HIDDEN_STYLES,
        body: [
          paragraph("The ferry carried 412,000 passengers in 2025."),
          paragraph(run("The total is ") + equation + run(".")),
          paragraph(displayHidden, { style: "Remark" }),
        ].join(""),
      }),
    ),
  );
  expect(made.asked.sentences).toEqual(["The ferry carried 412,000 passengers in 2025."]);
  expect(JSON.stringify(made.asked)).not.toContain("3500");
  expect(JSON.stringify(made.asked)).not.toContain("777");
  const { state } = await countsOf(made.core, check, check.targetId, made.coast.id);
  if (!state) throw new Error("Nothing was checked.");
  const parts = noteStateParts(state, (key, params) => translate("en", key, params), "en");
  expect(parts.some((each) => each.includes("hidden text"))).toBe(true);
  const { data } = await made.core.exportMind(check.targetId, {
    format: "docx",
    commentFailedChecks: true,
  });
  const xml = part(unzip(data), "word/document.xml");
  expect(xml).toContain(equation);
  expect(xml).toContain(displayHidden);
});
