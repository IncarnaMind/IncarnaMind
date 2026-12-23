import { expect, test } from "vitest";
import { checkingMark } from "../../src/core/answers/checks/checkingMark";

test("a checking mark has the shared fields and keeps the caller's extra fields", () => {
  const input = {
    id: "mark",
    request: "request",
    action: "check-against-documents" as const,
    providerId: null,
    modelId: "model",
    text: "Sentence.",
    raised: undefined,
    scope: { folderId: null, widened: false },
    checkedAt: "2026-01-01T00:00:00.000Z",
    agent: "Program",
    outside: true as const,
    judgedWith: { framing: "frame" },
  };
  const first = checkingMark(input);
  expect(first).toEqual({
    ...input,
    state: "checking",
    reason: null,
    detail: null,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    versions: [],
    excluded: [],
  });
  const second = checkingMark(input);
  expect(first.versions).not.toBe(second.versions);
  expect(first.excluded).not.toBe(second.excluded);
});
