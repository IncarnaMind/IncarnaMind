import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { readFirstPage } from "../../src/core/referenceRecords/firstPage";
import { parseWrittenNames } from "../../src/shared/references";
test("x", async () => {
  const l = (text: string, size = 11, top = 0.2) => ({ text, size, top }) as never;
  for (const by of ["Julia Brandt, Tobias Meyer and Inés Castellanos", "Julia Brandt, Tobias Meyer and Ine\u0301s Castellanos", "Julia Brandt, Tobias Meyer and Ines Castellanos"])
    console.log(JSON.stringify(by), JSON.stringify(readFirstPage([l("Energy Behaviour Review 8(1), 2019", 9, 0.05), l("A winter trial of live electricity feedback", 19), l(by, 12), l("Abstract", 12.5), l("We gave a kitchen display to homes in Bremen and followed 268 households for 5 months. Electricity use fell by 14%.")])));
});
