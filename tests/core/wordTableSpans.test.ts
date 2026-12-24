import { expect, test } from "vitest";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { paragraph, run, wordFile } from "../helpers/word";

// protects=a Word file whose table says a cell is millions of columns wide opens as a Note with a table Word could hold; fails_when=the width is taken as written, which fills the memory and stays in the Note
test.each([
  ["gridSpan", "tcPr"],
  ["gridBefore", "trPr"],
])("a table's damaged %s is no wider than Word's widest", async (named, holder) => {
  const damaged = `<w:${holder}><w:${named} w:val="30000000"/></w:${holder}>`;
  const cell = `<w:tc>${holder === "tcPr" ? damaged : ""}${paragraph(run("Depth"))}</w:tc>`;
  const row = `<w:tr>${holder === "trPr" ? damaged : ""}${cell}</w:tr>`;
  const pkg = await openWordPackage(
    new Uint8Array(wordFile({ body: `<w:tbl><w:tblPr/>${row}${row}</w:tbl>` })),
  );
  const { structure } = await readWordDocument(pkg, await reviewOf(pkg));
  const cells = structure.blocks[0]?.content?.flatMap((each) => each.content ?? []) ?? [];
  expect(JSON.stringify(cells)).toContain("Depth");
  expect(Math.max(...cells.map(({ attrs }) => Number(attrs?.colspan)))).toBe(63);
});
