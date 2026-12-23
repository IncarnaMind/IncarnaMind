/** What the window keeps of an agent's file read again while the User goes on (#5002). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { documentOf } from "../helpers/storeDocuments";
import { mountViewerDom } from "../helpers/viewerDom";

const answers = {
  readHandedFile: vi.fn(),
  checkItem: vi.fn(),
};
let dom: ReturnType<typeof mountViewerDom>;
beforeEach(() => {
  vi.resetModules();
  dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }), answers);
});
afterEach(() => dom.unmount());

// protects=#5002: a line the User closed stays closed; fails_when=a read begun before it was closed puts it back
test("a read under way doesn't bring back a line that was closed", async () => {
  const { readHandedAgain, seenReplacedEdit, useHandedOnDisk } = await import(
    "../../src/renderer/src/handedOnDisk"
  );
  const line = () => useHandedOnDisk.getState().replacedEdit.a;
  answers.readHandedFile.mockResolvedValue({ onDisk: "now", replacedEdit: 2 });
  await readHandedAgain("a");
  expect(line()).toBe(2);
  const reading = readHandedAgain("a");
  await seenReplacedEdit("a");
  await reading;
  expect(line()).toBeNull();
  // Another edit, replaced later, is said.
  answers.readHandedFile.mockResolvedValue({ onDisk: "later", replacedEdit: 4 });
  await readHandedAgain("a");
  expect(line()).toBe(4);
  // One replaced while the line before it was being closed is said too.
  answers.readHandedFile.mockResolvedValue({ onDisk: "latest", replacedEdit: 6 });
  const next = readHandedAgain("a");
  await seenReplacedEdit("a");
  await next;
  expect(line()).toBe(6);
});

// protects=#5002: why a check gave nothing is said on the version it checked; fails_when=the file changed on disk, Check reads it again, and the card of the new version is empty
test("a check's outcome is the version's it read", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { itemKey, pressCheck, useItemChecks } = await import("../../src/renderer/src/itemCheck");
  useAppStore.setState({ documents: [documentOf("a", { kind: "docx", contentHash: "shown" })] });
  const item = { kind: "file", documentId: "a" } as const;
  const start = { kind: "app", targetId: "t", result: { kind: "nothing" } };
  const outcomeOf = async (given: object) => {
    answers.checkItem.mockResolvedValue(given);
    await pressCheck(item);
    return useItemChecks.getState().outcomeHashes[itemKey(item)];
  };
  expect(await outcomeOf(start)).toBe("shown");
  expect(await outcomeOf({ ...start, contentHash: "read" })).toBe("read");
});

// protects=#5002: a press on a tab held to one version always says why it checked nothing; fails_when=the file changed on disk and the reason shows nowhere, or what was found of the new text shows on the old
test("a tab held to a version says why its check gave nothing", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { itemKey, pressCheck, useItemChecks } = await import("../../src/renderer/src/itemCheck");
  useAppStore.setState({ documents: [documentOf("a", { kind: "docx", contentHash: "shown" })] });
  const file = { kind: "file", documentId: "a" } as const;
  const held = { ...file, contentHash: "shown" };
  const outcomesOf = async (result: object) => {
    useItemChecks.setState({ outcomes: {}, outcomeHashes: {} });
    answers.checkItem.mockResolvedValue({
      kind: "app",
      targetId: "t",
      result,
      contentHash: "read",
    });
    await pressCheck(held);
    return useItemChecks.getState().outcomeHashes;
  };
  expect(await outcomesOf({ kind: "no-folder" })).toEqual({ [itemKey(held)]: "shown" });
  expect(await outcomesOf({ kind: "nothing" })).toEqual({ [itemKey(file)]: "read" });
});
