import { describe, expect, test } from "vitest";
import type { LayoutChange, TabItem, WindowLayout } from "../../src/core/api";
import { createLayouts } from "../../src/core/layout";
import { isSourceBeside, predictSourceBeside } from "../../src/shared/sidebarFold";

const WINDOW = "main";

const MINDS = new Set(["m-1", "m-2", "m-3"]);
const DOCS = new Set(["d-1", "d-2", "d-3"]);
const CANVASES = new Set(["c-1"]);

/** Exhaustive guard: adding a new LayoutChange type fails typecheck until this parity suite tests it. */
const TESTED_CHANGE_TYPES: Record<LayoutChange["type"], true> = {
  open: true,
  show: true,
  close: true,
  closeOthers: true,
  closeToTheRight: true,
  closeGroup: true,
  reopen: true,
  move: true,
  split: true,
  keep: true,
  pin: true,
  looked: true,
  focus: true,
  resize: true,
  equalize: true,
  assistant: true,
  conversation: true,
  sidebar: true,
};
void TESTED_CHANGE_TYPES;

function makeCoreLayouts(setup: (apply: (change: LayoutChange) => WindowLayout) => void) {
  const store = new Map<string, unknown>();
  let seq = 0;
  const layouts = createLayouts({
    readValue: (key) => store.get(key),
    writeValue: (key, value) => store.set(key, structuredClone(value)),
    deleteValue: (key) => store.delete(key),
    mindExists: (id) => MINDS.has(id),
    documentExists: (id) => DOCS.has(id),
    canvasExists: (id) => CANVASES.has(id),
    changed: () => undefined,
    newId: () => `id-${++seq}`,
  });
  const apply = (change: LayoutChange) => layouts.change(WINDOW, change);
  setup(apply);
  return { layouts, snapshot: layouts.get(WINDOW) };
}

interface StartingFixture {
  name: string;
  build: () => ReturnType<typeof makeCoreLayouts>;
}

const STARTING_LAYOUTS: StartingFixture[] = [
  {
    name: "1 group: empty",
    build: () => makeCoreLayouts(() => undefined),
  },
  {
    name: "1 group: Note active",
    build: () =>
      makeCoreLayouts((apply) => {
        apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
      }),
  },
  {
    name: "1 group: Document active",
    build: () =>
      makeCoreLayouts((apply) => {
        apply({ type: "open", item: { kind: "document", documentId: "d-1" } });
      }),
  },
  {
    name: "1 group: Note active with Document behind",
    build: () =>
      makeCoreLayouts((apply) => {
        apply({ type: "open", item: { kind: "document", documentId: "d-1" }, preview: true });
        apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
      }),
  },
  {
    name: "1 group: Pinned Note + preview Document active",
    build: () =>
      makeCoreLayouts((apply) => {
        const afterNote = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        const noteTab = afterNote.groups[0]?.tabs[0]?.id as string;
        apply({ type: "pin", tabId: noteTab, pinned: true });
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          preview: true,
          where: { in: "place" },
        });
      }),
  },
  {
    name: "2 groups: Document left, Note right (Note focused)",
    build: () =>
      makeCoreLayouts((apply) => {
        const afterNote = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        const noteGroup = afterNote.focusedGroupId;
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          preview: true,
          where: { in: "side", from: noteGroup },
          focus: false,
        });
      }),
  },
  {
    name: "2 groups: a source left, the checked Document right",
    build: () =>
      makeCoreLayouts((apply) => {
        const checked = apply({ type: "open", item: { kind: "document", documentId: "d-2" } });
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          preview: true,
          where: { in: "side", from: checked.focusedGroupId },
          focus: false,
        });
      }),
  },
  {
    name: "2 groups: Document left, Note right (Document focused)",
    build: () =>
      makeCoreLayouts((apply) => {
        const afterNote = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        const noteGroup = afterNote.focusedGroupId;
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          preview: true,
          where: { in: "side", from: noteGroup },
          focus: true,
        });
      }),
  },
  {
    name: "2 groups: multi-tab with pinned + unpinned tabs",
    build: () =>
      makeCoreLayouts((apply) => {
        const g1 = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-2" },
          where: { in: "place" },
          behind: true,
        });
        const g2 = apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          where: { in: "side", from: g1.focusedGroupId },
        });
        const docGroup = g2.groups[0]?.id as string;
        const docTab = g2.groups[0]?.tabs[0]?.id as string;
        apply({ type: "pin", tabId: docTab, pinned: true });
        apply({
          type: "open",
          item: { kind: "library" },
          where: { in: "group", groupId: docGroup },
        });
      }),
  },
  {
    name: "2 groups: Note left, Note right",
    build: () =>
      makeCoreLayouts((apply) => {
        const g1 = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        apply({
          type: "open",
          item: { kind: "mind", mindId: "m-2" },
          where: { in: "side", from: g1.focusedGroupId },
        });
      }),
  },
  {
    name: "3 groups: Document | Note | Library (focused on Note)",
    build: () =>
      makeCoreLayouts((apply) => {
        const g1 = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        const noteGroup = g1.focusedGroupId;
        apply({
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          where: { in: "side", from: noteGroup },
          focus: false,
        });
        apply({
          type: "open",
          item: { kind: "library" },
          where: { in: "side", from: noteGroup },
          focus: false,
        });
      }),
  },
  {
    name: "3 groups: Note | Library | Home (focused on leftmost Note at 3-group cap)",
    build: () =>
      makeCoreLayouts((apply) => {
        const g1 = apply({ type: "open", item: { kind: "mind", mindId: "m-1" } });
        const noteGroup = g1.focusedGroupId;
        const g2 = apply({
          type: "open",
          item: { kind: "library" },
          where: { in: "side", from: noteGroup },
        });
        apply({
          type: "open",
          item: { kind: "home" },
          where: { in: "side", from: g2.focusedGroupId },
        });
        apply({ type: "focus", groupId: noteGroup });
      }),
  },
  {
    name: "3 groups: Library | Note | Home (focused on middle Note at 3-group cap)",
    build: () =>
      makeCoreLayouts((apply) => {
        const g1 = apply({ type: "open", item: { kind: "library" } });
        const g2 = apply({
          type: "open",
          item: { kind: "mind", mindId: "m-1" },
          where: { in: "side", from: g1.focusedGroupId },
        });
        const noteGroup = g2.focusedGroupId;
        apply({
          type: "open",
          item: { kind: "home" },
          where: { in: "side", from: noteGroup },
        });
        apply({ type: "focus", groupId: noteGroup });
      }),
  },
];

function changesFor(layout: WindowLayout): LayoutChange[] {
  const items: TabItem[] = [
    { kind: "document", documentId: "d-1" },
    { kind: "document", documentId: "d-2" },
    { kind: "document", documentId: "d-3" },
    { kind: "mind", mindId: "m-1" },
    { kind: "mind", mindId: "m-3" },
    { kind: "figures", mindId: "m-1" },
    { kind: "library" },
    { kind: "home" },
    { kind: "canvas", canvasId: "c-1" },
  ];
  const changes: LayoutChange[] = [];

  for (const item of items) {
    for (const behind of [false, true]) {
      for (const preview of item.kind === "document" ? [false, true] : [false]) {
        changes.push({ type: "open", item, behind, preview });
        changes.push({ type: "open", item, behind, preview, where: { in: "place" } });
        changes.push({ type: "open", item, behind, preview, where: { in: "beside" } });
        changes.push({ type: "open", item, behind, preview, where: { in: "side" } });
        changes.push({ type: "open", item, behind, preview, where: { in: "group" } });
        for (const group of layout.groups) {
          changes.push({
            type: "open",
            item,
            behind,
            preview,
            where: { in: "side", from: group.id },
          });
          changes.push({
            type: "open",
            item,
            behind,
            preview,
            where: { in: "group", groupId: group.id },
          });
        }
      }
    }
  }

  for (const group of layout.groups) {
    changes.push({ type: "closeGroup", groupId: group.id });
    changes.push({ type: "focus", groupId: group.id });
    for (const tab of group.tabs) {
      changes.push({ type: "show", tabId: tab.id });
      changes.push({ type: "close", tabId: tab.id });
      changes.push({ type: "closeOthers", tabId: tab.id });
      changes.push({ type: "closeToTheRight", tabId: tab.id });
      changes.push({ type: "keep", tabId: tab.id });
      changes.push({ type: "pin", tabId: tab.id, pinned: !tab.pinned });
      changes.push({ type: "looked", tabId: tab.id, looked: { checkId: "c-1", rank: 0, at: 2 } });
      for (const target of layout.groups) {
        changes.push({ type: "move", tabId: tab.id, groupId: target.id, before: null });
        if (target.tabs[0]) {
          changes.push({
            type: "move",
            tabId: tab.id,
            groupId: target.id,
            before: target.tabs[0].id,
          });
        }
        for (const side of ["left", "right"] as const) {
          for (const copy of [false, true]) {
            changes.push({ type: "split", tabId: tab.id, side, copy, groupId: target.id });
          }
        }
      }
      changes.push({ type: "split", tabId: tab.id, side: "left", copy: false });
      changes.push({ type: "split", tabId: tab.id, side: "right", copy: true });
    }
  }

  changes.push({ type: "resize", widths: layout.groups.map(() => 1) });
  changes.push({ type: "equalize" });
  changes.push({ type: "assistant", place: { folded: true } });
  changes.push({ type: "conversation", conversationId: "conv-1" });
  changes.push({ type: "sidebar", hidden: true, width: 260 });

  return changes;
}

describe("predictSourceBeside parity with core createLayouts", () => {
  for (const fixture of STARTING_LAYOUTS) {
    test(`matches core layout result for every LayoutChange on [${fixture.name}]`, () => {
      const { snapshot } = fixture.build();
      const changes = changesFor(snapshot);
      let checked = 0;

      for (const change of changes) {
        const { layouts } = fixture.build();
        const before = layouts.get(WINDOW);
        const after = layouts.change(WINDOW, change);

        for (const merged of [false, true]) {
          const predicted = predictSourceBeside(before, change, merged);
          const actual = isSourceBeside(after, merged);
          expect(
            predicted,
            `mismatch on [${fixture.name}] merged=${merged} change=${JSON.stringify(change)}`,
          ).toBe(actual);
          checked += 1;
        }
      }

      expect(checked).toBeGreaterThan(0);
    });
  }

  test("returns null (never guesses) for reopen and changes the core refuses", () => {
    for (const fixture of STARTING_LAYOUTS) {
      const { layouts } = fixture.build();
      const before = layouts.get(WINDOW);
      const refused: LayoutChange[] = [
        {
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          where: { in: "side", from: "no-such-group" },
        },
        {
          type: "open",
          item: { kind: "document", documentId: "d-1" },
          where: { in: "group", groupId: "no-such-group" },
        },
        { type: "show", tabId: "no-such-tab" },
        { type: "close", tabId: "no-such-tab" },
        { type: "closeOthers", tabId: "no-such-tab" },
        { type: "closeToTheRight", tabId: "no-such-tab" },
        { type: "closeGroup", groupId: "no-such-group" },
        { type: "move", tabId: "no-such-tab", groupId: before.focusedGroupId, before: null },
        {
          type: "move",
          tabId: before.groups[0]?.tabs[0]?.id ?? "no-such-tab",
          groupId: "no-such-group",
          before: null,
        },
        { type: "keep", tabId: "no-such-tab" },
        { type: "pin", tabId: "no-such-tab", pinned: true },
        { type: "looked", tabId: "no-such-tab", looked: { checkId: "c-1", rank: 0, at: 2 } },
        { type: "focus", groupId: "no-such-group" },
        { type: "resize", widths: [...before.groups.map(() => 1), 1] },
        { type: "resize", widths: before.groups.map(() => 0) },
      ];
      if (before.groups.length < 3) {
        refused.push({ type: "split", tabId: "no-such-tab", side: "left", copy: false });
        if (before.groups[0]?.tabs[0]) {
          refused.push({
            type: "split",
            tabId: before.groups[0].tabs[0].id,
            side: "left",
            copy: false,
            groupId: "no-such-group",
          });
        }
      }

      for (const change of refused) {
        expect(() => layouts.change(WINDOW, change)).toThrow();
        for (const merged of [false, true]) {
          expect(
            predictSourceBeside(before, change, merged),
            `refused change must predict null on [${fixture.name}] merged=${merged}: ${JSON.stringify(change)}`,
          ).toBeNull();
        }
      }

      // Reopen depends on core's private closed-tab stack: prediction must always be null.
      for (const merged of [false, true]) {
        expect(predictSourceBeside(before, { type: "reopen" }, merged)).toBeNull();
      }
    }
  });
});
