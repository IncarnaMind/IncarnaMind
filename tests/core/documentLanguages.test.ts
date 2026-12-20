import { describe, expect, test } from "vitest";
import { searchToolDescription } from "../../src/core/answers/engine";




describe("The languages of the Documents, in the search Tool", { timeout: 30_000 }, () => {


  test("says nothing of languages it can't tell", () => {
    expect(searchToolDescription([])).not.toContain("The Documents are in");
    expect(
      searchToolDescription([
        { language: "English", documents: 4 },
        { language: "Chinese", documents: 2 },
        { language: "French", documents: 1 },
      ]),
    ).toContain("The Documents are in English (4), Chinese (2) and French (1).");
  });
});
