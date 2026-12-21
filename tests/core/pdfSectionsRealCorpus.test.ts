import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extractText } from "../../src/core/documents/extract";
import { locationOf, quoteInUnits } from "../../src/shared/locations";
import { indexPdfSections } from "../../src/shared/pdfSections";

interface CorpusCase {
  page: number;
  quote: string;
  expected: string | null;
}

interface CorpusDocument {
  file: string;
  cases: CorpusCase[];
}

interface CorpusFixture {
  documents: CorpusDocument[];
}

const fixture: CorpusFixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/pdfSectionsCorpus.json"), "utf8"),
);

describe("real PDF clause and section detection corpus (#1381)", () => {
  for (const doc of fixture.documents) {
    test(`${doc.file} (20 spread sentences, 0 wrong)`, async () => {
      expect(doc.cases).toHaveLength(20);
      const bytes = new Uint8Array(readFileSync(resolve(__dirname, "../..", doc.file)));
      const extracted = await extractText("pdf", bytes);
      const units = extracted.units;
      const index = indexPdfSections(units);

      let wrong = 0;
      const failures: string[] = [];
      for (const item of doc.cases) {
        const unit = units.find((u) => u.page === item.page);
        expect(unit, `page ${item.page} missing in ${doc.file}`).toBeDefined();
        const ranges = unit ? quoteInUnits([unit], item.quote, { lostLigatures: true }) : null;
        expect(ranges, `quote not found on p.${item.page}: "${item.quote}"`).not.toBeNull();
        const loc = unit ? locationOf([unit], ranges, null, index) : null;
        const actual = loc?.kind === "page" ? (loc.section ?? null) : null;
        if (actual !== item.expected) {
          wrong++;
          failures.push(
            `p.${item.page} "${item.quote.slice(0, 50)}": expected ${JSON.stringify(item.expected)}, got ${JSON.stringify(actual)}`,
          );
        }
      }
      expect(failures, `${doc.file} had ${wrong} mismatches`).toEqual([]);
    }, 30_000);
  }
});
