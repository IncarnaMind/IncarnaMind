/** Which lines that needed a look a later version of a file fixed or took out (#5002). */
import { describe, expect, test } from "vitest";
import { type FileLine, fixedAmong } from "../../src/core/answers/checks/fixedSince";

const look = (text: string, cell?: FileLine["cell"]): FileLine => ({
  text,
  state: "look",
  ...(cell && { cell }),
});
const ok = (text: string, cell?: FileLine["cell"]): FileLine => ({
  ...look(text, cell),
  state: "supported",
});
const plain = (text: string): FileLine => ({ text, state: null });
const at = (row: string, column = "2025", sheet = "Plan") => ({ sheet, row, column });

const TITLE = plain("Harbour review");
const NORTH = ok("The north quay holds 40 boats.");
const OFFICE = ok("The office opens at nine.");

describe("a file's lines that needed a look, in its next checked version (#5002)", () => {
  // protects=#5002: a corrected line that its Documents now support counts as fixed, one still wrong doesn't; fails_when=the count follows the number of results that need a look
  test("a line rewritten in its place is fixed only when it is supported", () => {
    const before = [TITLE, look("The market is worth £4bn."), NORTH, look("It has 60 berths.")];
    const after = [
      TITLE,
      ok("According to the survey the market was worth £2.1bn."),
      NORTH,
      look("It has 50 berths."),
    ];
    expect(fixedAmong(before, after)).toEqual({ fixed: 1, removed: 0 });
  });

  // protects=#5002: a result that changed on a line nobody touched isn't a fix; fails_when=a line that reads the same is counted
  test("a line that reads as it did is never fixed", () => {
    expect(fixedAmong([look("It has 60 berths.")], [ok("It has 60 berths.")])).toEqual({
      fixed: 0,
      removed: 0,
    });
  });

  // protects=#5002: a line taken out is said to be removed; fails_when=it counts as fixed
  test("a line that is gone is removed, one moved elsewhere is neither", () => {
    const berths = look("The harbour has 60 berths.");
    expect(fixedAmong([NORTH, berths, OFFICE], [NORTH, OFFICE])).toEqual({ fixed: 0, removed: 1 });
    expect(fixedAmong([NORTH, berths, OFFICE], [NORTH, OFFICE, look(berths.text)])).toEqual({
      fixed: 0,
      removed: 0,
    });
    // Made part of a line elsewhere.
    expect(
      fixedAmong(
        [NORTH, berths, OFFICE],
        [NORTH, OFFICE, ok("In all, the harbour has 14 berths and the office nine staff.")],
      ),
    ).toEqual({ fixed: 0, removed: 0 });
  });

  // protects=#5002: a line is never called fixed or removed when its follower is a guess; fails_when=any new line in the same place takes the old one's
  test("where it isn't known which line follows which, neither is counted", () => {
    const wrong = look("The harbour has 60 berths.");
    expect(
      fixedAmong(
        [NORTH, wrong, OFFICE],
        [NORTH, ok("Fees rose twice."), ok("Ferries run daily."), OFFICE],
      ),
    ).toEqual({ fixed: 0, removed: 0 });
    // Two lines that read as much like it.
    expect(
      fixedAmong(
        [NORTH, wrong, OFFICE],
        [NORTH, ok("The harbour has 14 berths."), ok("The harbour has 15 berths."), OFFICE],
      ),
    ).toEqual({ fixed: 0, removed: 0 });
  });

  // protects=#5002: lines written anew side by side each keep their own follower; fails_when=one fix is counted for its neighbour
  test("neighbours corrected together are told apart", () => {
    expect(
      fixedAmong(
        [look("Staff costs rose 12% in 2025."), look("Berth fees fell 3% in 2025.")],
        [ok("Staff costs rose 9% in 2025."), look("Berth fees fell 5% in 2025.")],
      ),
    ).toEqual({ fixed: 1, removed: 0 });
  });

  // protects=#5002: Chinese lines are followed by their words; fails_when=a language without spaces reads as one word
  test("a Chinese line corrected is fixed", () => {
    expect(fixedAmong([look("港口共有60个泊位。")], [ok("港口共有14个泊位。")])).toEqual({
      fixed: 1,
      removed: 0,
    });
  });

  // protects=#5002: a sheet's figure is followed by its row and column, wherever the row went; fails_when=an inserted row makes the figure above it count
  test("a sheet's figure is followed by its row and column", () => {
    const before = [look("60", at("Berths")), look("12", at("Staff")), ok("100", at("Boats"))];
    expect(
      fixedAmong(before, [
        ok("12", at("Ferries")),
        ok("14", at("Berths")),
        look("11", at("Staff")),
      ]),
    ).toEqual({ fixed: 1, removed: 0 });
    // The row is gone and no other took a new name.
    expect(fixedAmong(before, [ok("14", at("Berths")), ok("100", at("Boats"))])).toEqual({
      fixed: 1,
      removed: 1,
    });
    // "Staff" may be "Crew" now.
    expect(
      fixedAmong(before, [look("60", at("Berths")), ok("9", at("Crew")), ok("100", at("Boats"))]),
    ).toEqual({ fixed: 0, removed: 0 });
    // Two rows of one name.
    expect(
      fixedAmong(before, [ok("14", at("Berths")), ok("15", at("Berths")), look("12", at("Staff"))]),
    ).toEqual({ fixed: 0, removed: 0 });
    // One of two rows of one name is gone.
    const twice = [look("60", at("Berths")), look("60", at("Berths")), ok("100", at("Boats"))];
    expect(fixedAmong(twice, twice.slice(1))).toEqual({ fixed: 0, removed: 1 });
    // Only the names changed: "Berths" is "Crew" now, and "Ferries", twice, is "Berths".
    expect(
      fixedAmong(
        [look("60", at("Berths")), ok("14", at("Ferries")), ok("15", at("Ferries"))],
        [look("60", at("Crew")), ok("14", at("Berths")), ok("15", at("Berths"))],
      ),
    ).toEqual({ fixed: 0, removed: 0 });
  });
});
