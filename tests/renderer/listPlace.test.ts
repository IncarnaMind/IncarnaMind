import { beforeAll, expect, test } from "vitest";
import { DEFAULT_ASSISTANT, type Examples, type WindowLayout } from "../../src/core/api";

let listPlace: typeof import("../../src/renderer/src/listPlace").listPlace;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: { on: () => () => undefined },
    incarnamindFiles: { titleBar: "inset" },
  };
  ({ listPlace } = await import("../../src/renderer/src/listPlace"));
});

const showing = (mindId: string): WindowLayout => ({
  groups: [
    {
      id: "group",
      tabs: [
        {
          id: "tab",
          item: { kind: "mind", mindId },
          preview: false,
          pinned: false,
          place: null,
          opened: 0,
        },
      ],
      activeTabId: "tab",
      width: 1,
    },
  ],
  focusedGroupId: "group",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
});

// protects=a Document opened from a list takes the example's place and stands beside a Note of the User's own, and one opened at a place in it stands beside the example too; fails_when=the User's first file gets half the window beside the example, their own Note is covered, or a source covers the example it is a source of
test.each([
  { shown: "example", placed: false, where: "place" },
  { shown: "second example", placed: false, where: "place" },
  { shown: "example", placed: true, where: "beside" },
  { shown: "own", placed: false, where: "beside" },
])("with $shown in front, placed $placed, a Document opens in $where", (each) => {
  const state = {
    layout: showing(each.shown),
    examples: { mindId: "example" } as Examples,
    otherExamples: [{ mindId: "second example" } as Examples],
  };
  expect(listPlace(state, each.placed)).toEqual({ in: each.where });
});
