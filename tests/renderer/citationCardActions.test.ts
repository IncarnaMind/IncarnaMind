import { describe, expect, test } from "vitest";
import { citationCardActions } from "../../src/renderer/src/editor/citationCardActions";

const base = {
  wording: false,
  update: false,
  checkAgain: false,
  keep: false,
  pageChecked: false,
  open: true,
  remove: false,
  signOff: true,
  signed: false,
};

describe("Citation card actions", () => {
  test("a found quote offers Open and Checked by me without repeating them in the menu", () => {
    const shown = citationCardActions(base);
    expect([shown.open, shown.signOff]).toEqual([true, true]);
    expect(shown.without).toEqual(["citation.open", "citation.signOff"]);
  });

  test("a missing quote offers Open anyway and Remove; the wording fix takes Remove's place", () => {
    const missing = { ...base, signOff: false, remove: true };
    const shown = citationCardActions(missing);
    expect([shown.open, shown.remove]).toEqual([true, true]);
    const wording = citationCardActions({ ...missing, wording: true });
    expect([wording.open, wording.remove]).toEqual([true, false]);
    expect(wording.without).not.toContain("citation.remove");
  });

  test("Update and Keep stay together; other actions remain in the menu", () => {
    const shown = citationCardActions({ ...base, update: true, keep: true });
    expect([shown.update, shown.keep, shown.open, shown.signOff]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(shown.without).toEqual(["citation.update", "citation.keepOld"]);
  });

  test("a page check or Check again keeps its answer beside it", () => {
    const page = citationCardActions({ ...base, pageChecked: true });
    expect([page.pageChecked, page.open, page.signOff]).toEqual([true, true, false]);
    const again = citationCardActions({ ...base, checkAgain: true });
    expect([again.checkAgain, again.open, again.signOff]).toEqual([true, true, false]);
  });
});
