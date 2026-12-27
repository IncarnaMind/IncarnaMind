import { expect, test } from "vitest";
import {
  clearRefusedDraft,
  keepRefusedDraft,
  refusedDraft,
} from "../../src/renderer/src/refusedDraft";

test("a refused rename is kept, and a later save or Escape clears it", async () => {
  const key = "test-document";
  await keepRefusedDraft(key, "typed words", Promise.resolve(false));
  expect(refusedDraft(key)).toBe("typed words");
  await keepRefusedDraft(key, "corrected", Promise.resolve(true));
  expect(refusedDraft(key)).toBeUndefined();
  await keepRefusedDraft(key, "other words", Promise.resolve(false));
  clearRefusedDraft(key);
  expect(refusedDraft(key)).toBeUndefined();
});

test("an older refusal cannot replace a newer successful save", async () => {
  const key = "test-order";
  let refuse: (value: boolean) => void = () => undefined;
  const first = keepRefusedDraft(
    key,
    "old",
    new Promise<boolean>((resolve) => {
      refuse = resolve;
    }),
  );
  await keepRefusedDraft(key, "new", Promise.resolve(true));
  refuse(false);
  await first;
  expect(refusedDraft(key)).toBeUndefined();
});
