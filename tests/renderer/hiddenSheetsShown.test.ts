import { expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { documentOf } from "../helpers/storeDocuments";

const workbook = (readHiddenSheets: boolean): Document =>
  documentOf("w", { name: "Budget", kind: "xlsx", readHiddenSheets });
const readHiddenSheets = vi.fn(async (_id: string, read: boolean) => workbook(read));

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, readHiddenSheets },
}));

const pushed: {
  said: (t: typeof en) => string;
  name: (t: typeof en) => string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}[] = [];
vi.mock("../../src/renderer/src/undo", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUndo: { getState: () => ({ push: (entry: (typeof pushed)[number]) => pushed.push(entry) }) },
}));

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

// protects=turning a workbook's hidden sheets off keeps Undo, as turning them on has (#2338); fails_when=turning them off can't be undone; no_claim=the re-read, tested in the core.
test("turning hidden sheets off can be undone, and redone", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ documents: [workbook(true)] });

  await useAppStore.getState().readHiddenSheets("w", false);
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", false);
  const [entry] = pushed;
  if (!entry) throw new Error("Nothing was pushed to Undo.");
  expect(entry.said(en)).toBe("Stopped reading the hidden sheets of “Budget”");
  expect(entry.name(en)).toBe("Stop reading hidden sheets");
  expect(entry.said(zh)).toBe("已不再读取“Budget”的隐藏工作表");
  expect(entry.name(zh)).toBe("不再读取隐藏工作表");

  await entry.undo();
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", true);
  expect(useAppStore.getState().documents[0]?.readHiddenSheets).toBe(true);
  await entry.redo();
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", false);
});

// protects=Undo of turning a workbook's hidden sheets on leaves them off again (#2338); fails_when=Undo reads them whichever way they were turned
test("turning hidden sheets on can be undone, and redone", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ documents: [workbook(false)] });
  pushed.length = 0;

  await useAppStore.getState().readHiddenSheets("w", true);
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", true);
  const [entry] = pushed;
  if (!entry) throw new Error("Nothing was pushed to Undo.");

  await entry.undo();
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", false);
  expect(useAppStore.getState().documents[0]?.readHiddenSheets).toBe(false);
  await entry.redo();
  expect(readHiddenSheets).toHaveBeenLastCalledWith("w", true);
  expect(useAppStore.getState().documents[0]?.readHiddenSheets).toBe(true);
});

// protects=a workbook's details say it is read with its hidden sheets, only while a version with hidden sheets is (#2338); fails_when=the line is missing, or shows for a version with none or one left out; no_claim=where the panel puts it, in the window spec.
test("the details say a workbook is read with its hidden sheets", async () => {
  const { readWithHiddenSheets } = await import("../../src/renderer/src/documentFacts");
  const sheets = (hidden: number) => ({
    properties: { created: null, modified: null, author: null, sheets: { count: 3, hidden } },
  });
  const unread = { hiddenSheets: ["Q3 raw"], rowsCut: [], sheetsNotRead: [] };
  expect(readWithHiddenSheets({ ...workbook(true), ...sheets(1) })).toBe(true);
  expect(readWithHiddenSheets({ ...workbook(false), ...sheets(1), unreadParts: unread })).toBe(
    false,
  );
  expect(readWithHiddenSheets({ ...workbook(true), ...sheets(0) })).toBe(false);
  // A version read before the file's sheets were counted still says it.
  expect(readWithHiddenSheets({ ...workbook(true), properties: null })).toBe(true);
  expect(translate("en", "info.hiddenSheetsRead")).toBe("Read with its hidden sheets");
  expect(translate("zh-CN", "info.hiddenSheetsRead")).toBe("已连同隐藏工作表一起读取");
});
