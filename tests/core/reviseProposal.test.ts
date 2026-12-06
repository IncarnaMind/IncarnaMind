import { describe, expect, test } from "vitest";
import {
  parseReviseProposal,
  reviseRequestFor,
  withReviseRequest,
} from "../../src/core/agents/reviseProposal";
import { InvalidInputError } from "../../src/core/errors";

describe("Change Card follow-up revision helpers", () => {
  test("validates reviseProposal payloads", () => {
    expect(parseReviseProposal(undefined)).toBeUndefined();
    expect(parseReviseProposal({ request: "req-1", ids: ["p1", "p2"] })).toEqual({
      request: "req-1",
      ids: ["p1", "p2"],
    });
    expect(() => parseReviseProposal({ request: "", ids: ["p1"] })).toThrow(InvalidInputError);
    expect(() => parseReviseProposal({ request: "req-1", ids: [] })).toThrow(InvalidInputError);
    expect(() => parseReviseProposal("bad")).toThrow(InvalidInputError);
  });

  test("extracts reviseProposal request only for a matching conversation grant and Note", () => {
    const grant = {
      kind: "conversation" as const,
      front: {
        mindId: "mind-1",
        reviseProposal: { request: "req-9", ids: ["p1"] },
      },
    };
    expect(reviseRequestFor(grant, "mind-1")).toBe("req-9");
    expect(reviseRequestFor(grant, "mind-other")).toBeUndefined();
    expect(reviseRequestFor({ kind: "check" }, "mind-1")).toBeUndefined();
    expect(reviseRequestFor(undefined, "mind-1")).toBeUndefined();

    const base = new Set(["a"]);
    const joined = withReviseRequest(base, "req-9");
    expect([...joined]).toEqual(["a", "req-9"]);
    expect([...base]).toEqual(["a"]);
    expect(withReviseRequest(base, undefined)).toBe(base);
  });
});
