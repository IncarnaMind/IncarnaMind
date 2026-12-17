import { expect, test } from "vitest";
import { messageOf } from "../../src/shared/errorMessage";
import { isRecord } from "../../src/shared/record";

test("record checks accept objects and reject arrays, null and primitives", () => {
  for (const value of [{}, { value: 1 }, new Date(0), new Error("made up")]) {
    expect(isRecord(value)).toBe(true);
  }
  for (const value of [null, undefined, [], [1], "text", 0, true]) {
    expect(isRecord(value)).toBe(false);
  }
});

test("error messages preserve Error messages and stringify other values", () => {
  expect(messageOf(new Error("example"))).toBe("example");
  expect(messageOf(new TypeError("bad type"))).toBe("bad type");
  expect(messageOf("text")).toBe("text");
  expect(messageOf(null)).toBe("null");
  expect(messageOf({})).toBe("[object Object]");
});
