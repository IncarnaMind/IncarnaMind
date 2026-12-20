import { describe, expect, test } from "vitest";
import type {
  ClaimCheckAttributes,
  ClaimCheckBasis,
  FigureCheckAttributes,
} from "../../src/core/api";
import { type ClaimCheckNow, claimCheckShown, readClaimCheck } from "../../src/shared/claimChecks";
import { checkWithParts, partWithResult, pendingPart } from "../../src/shared/claimParts";
import {
  aggregateFigureStates,
  emptyFigureFinding,
  readFigureFinding,
  settleFigureCheck,
} from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";

const sentence = "Revenue was 10 and profit was 2. / 收入10，利润2。";
function basis(state: ClaimCheckBasis["state"] = "supported"): ClaimCheckBasis {
  return {
    id: "sentence",
    request: "request",
    action: "check-against-documents",
    state,
    reason: null,
    detail: null,
    providerId: "provider",
    modelId: "model",
    text: sentence,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: true },
    versions: [],
    excluded: [],
    checkedAt: "2026-10-27T00:00:00.000Z",
  };
}
function figure(id: string, state: ClaimCheckBasis["state"] = "supported"): FigureCheckAttributes {
  const reading = readFigures("10", { language: "en" })[0];
  if (!reading) throw new Error("No fixture figure.");
  return {
    ...basis(state),
    id,
    locator: {
      kind: "text",
      from: { blockId: "block", offset: 12 },
      to: { blockId: "block", offset: 14 },
    },
    reading,
    calculated: null,
    sourceInput: null,
    roundedFrom: null,
    difference: null,
    footing: [],
  };
}
const now: ClaimCheckNow = {
  text: sentence,
  footing: "not-yet-known",
  versions: new Map(),
  folderId: null,
  scope: null,
};
const check = (
  figures: FigureCheckAttributes[],
  remainder?: ClaimCheckBasis | null,
): ClaimCheckAttributes => ({
  ...basis("contradicted"),
  figures,
  ...(remainder !== undefined && { remainder }),
});

describe("one sentence's numerical results", () => {
  test("one bad figure keeps its sentence needing a look", () => {
    expect(
      claimCheckShown(check([figure("revenue"), figure("profit", "contradicted")], null), now),
    ).toEqual({ state: "contradicted" });
  });
  test("keeping the bad figure does not carry the old whole-sentence contradiction into the rest", () => {
    expect(
      claimCheckShown(
        check([figure("revenue"), { ...figure("profit", "contradicted"), kept: true }], null),
        now,
      ),
    ).toEqual({ state: "supported" });
  });
  test("a separately unsupported qualitative assertion survives keeping every numerical problem", () => {
    expect(
      claimCheckShown(
        check([{ ...figure("profit", "contradicted"), kept: true }], basis("unsupported")),
        now,
      ),
    ).toEqual({ state: "unsupported" });
  });
  test("a missing remainder never becomes proof that there is no other assertion", () => {
    expect(claimCheckShown(check([figure("revenue")]), now)).toEqual({
      state: "not-checked",
      reason: "malformed",
    });
    expect(claimCheckShown(check([figure("revenue")], null), now)).toEqual({ state: "supported" });
    expect(aggregateFigureStates([], null)).toEqual({ state: "not-checked", reason: "malformed" });
  });
  test("an Analysis's figure not worked out again never stands for the rest of its sentence (#2378)", () => {
    const analysis = { state: "not-checked", reason: "analysis" } as const;
    expect(aggregateFigureStates([analysis], null)).toEqual(analysis);
    expect(aggregateFigureStates([analysis], { state: "not-checked", reason: "failed" })).toEqual({
      state: "not-checked",
      reason: "failed",
    });
    expect(aggregateFigureStates([analysis], undefined)).toEqual({
      state: "not-checked",
      reason: "malformed",
    });
  });
  test("checking one figure again leaves its kept sibling kept", () => {
    const sibling = { ...figure("revenue"), kept: true as const };
    const selected = figure("profit", "checking");
    const current = check([sibling, selected], null);
    expect(claimCheckShown(current, now)).toEqual({ state: "checking" });
    expect(current.figures?.[0]).toEqual(sibling);
  });
  test("source agreement and a failed footing remain independent facts", () => {
    const total = {
      ...figure("total"),
      footing: [
        {
          axis: "row" as const,
          id: "total",
          role: "total" as const,
          componentIds: ["revenue", "profit"],
          excludedIds: [],
          sum: 12,
          difference: 2,
          agrees: false,
        },
      ],
    };
    expect(claimCheckShown(check([total], null), now)).toEqual({ state: "unsupported" });
    expect(total.state).toBe("supported");
    expect(claimCheckShown(check([total], null), { ...now, text: "Changed / 已修改" })).toEqual({
      state: "needs-recheck",
      why: "edited",
    });
  });
  test("the same stored check survives decoding without losing child results or the explicit remainder", () => {
    const original = check([figure("revenue"), figure("profit", "contradicted")], null);
    expect(readClaimCheck(original)).toEqual(original);
    expect(readClaimCheck(check([figure("revenue")]))).not.toHaveProperty("remainder");
  });
  test("malformed, duplicate or non-finite children cannot leave a supported parent", () => {
    expect(readClaimCheck(check([figure("duplicate"), figure("duplicate")], null))).toBeNull();
    const malformed = figure("revenue");
    malformed.reading.value = Number.NaN;
    expect(readFigureFinding(malformed)).toBeNull();
    expect(readClaimCheck(check([malformed], null))).toBeNull();
  });
});

for (const context of ["Revenue | FY 2025 | £m", "收入 | 2025年 | 百万元"]) {
  test(`a header or unit edit invalidates its figure: ${context}`, () => {
    const child = { ...figure("revenue"), context };
    const marked = check([child], null);
    expect(
      claimCheckShown(marked, { ...now, figureContexts: new Map([[child.id, context]]) }),
    ).toEqual({ state: "supported" });
    expect(
      claimCheckShown(marked, {
        ...now,
        figureContexts: new Map([[child.id, `${context} changed`]]),
      }),
    ).toEqual({ state: "needs-recheck", why: "edited" });
    // A reader that hasn't read the note's figures yet doesn't call them edited.
    expect(claimCheckShown(marked, now)).toEqual({ state: "supported" });
    expect(claimCheckShown(check([{ ...child, kept: true }], null), now)).toEqual({
      state: "kept",
    });
  });
}

describe("settleFigureCheck", () => {
  const stop = (item: ClaimCheckBasis): ClaimCheckBasis => ({
    ...item,
    state: "not-checked",
    reason: "stopped",
    detail: "Run stopped",
    checkedAt: "2026-10-29T00:00:00.000Z",
  });

  test("settles a waiting check built without parts and leaves an already-settled one alone", () => {
    const waiting: ClaimCheckAttributes = { ...basis("checking"), request: "run-2" };
    expect(settleFigureCheck(waiting, stop)).toMatchObject({
      request: "run-2",
      state: "not-checked",
      reason: "stopped",
      detail: "Run stopped",
      checkedAt: "2026-10-29T00:00:00.000Z",
    });

    const finished = basis("supported");
    expect(settleFigureCheck(finished, stop)).toEqual(finished);
  });

  test("without parts, settles only pending children of the same request and keeps siblings and remainder", () => {
    const sibling = { ...figure("revenue"), kept: true as const };
    const selected = { ...figure("profit", "checking"), request: "run-2" };
    const otherRequest = { ...figure("other", "checking"), request: "run-1" };
    const settledRemainder = basis("unsupported");
    const waiting: ClaimCheckAttributes = {
      ...basis("checking"),
      request: "run-2",
      figures: [sibling, selected, otherRequest],
      remainder: settledRemainder,
    };

    const stopped = settleFigureCheck(waiting, stop);
    expect(stopped).toMatchObject({ state: "not-checked", reason: "stopped" });
    expect(stopped.figures?.[0]).toEqual(sibling);
    expect(stopped.figures?.[1]).toMatchObject({
      id: "profit",
      state: "not-checked",
      reason: "stopped",
      detail: "Run stopped",
    });
    expect(stopped.figures?.[2]).toEqual(otherRequest);
    expect(stopped.remainder).toEqual(settledRemainder);

    const waitingRemainder: ClaimCheckAttributes = {
      ...basis("checking"),
      request: "run-2",
      figures: [selected],
      remainder: { ...basis("checking"), id: "sentence:remainder", request: "run-2" },
    };
    const stoppedAll = settleFigureCheck(waitingRemainder, stop);
    expect(stoppedAll.remainder).toMatchObject({
      id: "sentence:remainder",
      state: "not-checked",
      reason: "stopped",
    });

    const nullRemainder: ClaimCheckAttributes = {
      ...basis("checking"),
      request: "run-2",
      figures: [selected],
      remainder: null,
    };
    expect(settleFigureCheck(nullRemainder, stop).remainder).toBeNull();
  });

  test("with parts, settles checking parts, figures and remainders while leaving settled parts unchanged", () => {
    const split = sentence.indexOf("and");
    const first = { kind: "fact" as const, span: { start: 0, end: split } };
    const second = { kind: "fact" as const, span: { start: split, end: sentence.length } };
    const rev = figure("revenue");
    const prof = figure("profit");
    const settledPart = partWithResult(first, {
      verdict: "supported",
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      versions: [],
      excluded: [],
      figures: [
        {
          ...emptyFigureFinding(rev),
          result: {
            verdict: "supported",
            kept: true,
            evidence: null,
            says: null,
            unsupported: null,
            calculation: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            versions: [],
            excluded: [],
          },
        },
      ],
      remainder: null,
    });
    const checkingPart = {
      ...pendingPart(second),
      verdict: "checking" as const,
      figures: [
        {
          ...emptyFigureFinding(prof),
          result: { verdict: "checking" as const, versions: [], excluded: [] },
        },
      ],
      remainder: { verdict: "checking" as const, versions: [], excluded: [] },
    };
    const waiting = checkWithParts({ ...basis("checking"), request: "run-2" }, [
      settledPart,
      checkingPart,
    ]);

    const stopped = settleFigureCheck(waiting, stop);
    expect(stopped.state).toBe("not-checked");
    expect(stopped.reason).toBe("stopped");
    expect(stopped.parts?.[0]?.verdict).toBe("supported");
    expect(stopped.parts?.[0]?.figures?.[0]?.result.kept).toBe(true);
    expect(stopped.parts?.[1]).toMatchObject({
      verdict: "not-checked",
      reason: "stopped",
      detail: "Run stopped",
    });
    expect(stopped.parts?.[1]?.figures?.[0]?.result).toMatchObject({
      verdict: "not-checked",
      reason: "stopped",
      detail: "Run stopped",
    });
    expect(stopped.parts?.[1]?.remainder).toMatchObject({
      verdict: "not-checked",
      reason: "stopped",
      detail: "Run stopped",
    });

    const alreadySettled = checkWithParts(basis("supported"), [settledPart]);
    expect(settleFigureCheck(alreadySettled, stop)).toBe(alreadySettled);
  });
});
