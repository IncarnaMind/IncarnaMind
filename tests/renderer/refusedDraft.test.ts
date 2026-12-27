import { expect, test } from "vitest";
import {
  clearRefusedDraft,
  keepRefusedDraft,
  refusedDraft,
} from "../../src/renderer/src/refusedDraft";

test("a refused rename is kept, and a later save or Escape clears it", async () => {
  const key = "test-document";
  await keepRefusedDraft(key, "typed words", "saved", Promise.resolve(false));
  expect(refusedDraft(key, "saved")).toBe("typed words");
  await keepRefusedDraft(key, "corrected", "saved", Promise.resolve(true));
  expect(refusedDraft(key, "saved")).toBeUndefined();
  await keepRefusedDraft(key, "other words", "saved", Promise.resolve(false));
  clearRefusedDraft(key);
  expect(refusedDraft(key, "saved")).toBeUndefined();
});

test("an older refusal cannot replace a newer successful save", async () => {
  const key = "test-order";
  let refuse: (value: boolean) => void = () => undefined;
  const first = keepRefusedDraft(
    key,
    "old",
    "saved",
    new Promise<boolean>((resolve) => {
      refuse = resolve;
    }),
  );
  await keepRefusedDraft(key, "new", "saved", Promise.resolve(true));
  refuse(false);
  await first;
  expect(refusedDraft(key, "saved")).toBeUndefined();
});

test("refused words are out of date once something else was saved", async () => {
  const key = "test-saved-since";
  await keepRefusedDraft(key, "typed words", "Old name", Promise.resolve(false));
  expect(refusedDraft(key, "Name saved since")).toBeUndefined();
  expect(refusedDraft(key, "Old name")).toBe("typed words");
});
