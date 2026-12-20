import { describe, expect, test } from "vitest";
import type { ClaimReadDocument } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { readsLine } from "../../src/renderer/src/components/agents/agentWords";
import { readDocumentsText } from "../../src/renderer/src/editor/readDocumentsText";
import {
  alreadyAddedLine,
  savedOutsideLine,
  skippedNamesLine,
} from "../../src/renderer/src/fileNoticeLines";
import { removedBuiltInsLine } from "../../src/renderer/src/skillText";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

/*
 * Lists of names the interface reads (#3048): English joins them with ", ", Chinese with 、
 * (docs/agents/zh-CN.md), each in the line the User reads.
 */

const sayIn =
  (language: Language) =>
  (key: MessageKey, params?: MessageParams): string =>
    translate(language, key, params);
const en = sayIn("en");
const zh = sayIn("zh-CN");

describe("The sidebar's status for an add", () => {
  test("names the files it skipped", () => {
    const files = [{ name: "租约.pages" }, { name: "Deck.key" }];
    expect(skippedNamesLine(files, "en")).toBe("租约.pages, Deck.key");
    expect(skippedNamesLine(files, "zh-CN")).toBe("租约.pages、Deck.key");
  });

  test("names the files that were Documents already", () => {
    const names = ["租约.pdf", "Notes.docx"];
    expect(alreadyAddedLine(en, "en", names)).toBe(
      "Already in IncarnaMind, so nothing new was added: 租约.pdf, Notes.docx",
    );
    expect(alreadyAddedLine(zh, "zh-CN", names)).toBe(
      "这些文件已在 IncarnaMind 中，未重复添加：租约.pdf、Notes.docx",
    );
  });

  test("names the pages saved outside the Folder, each with the Folder it went to", () => {
    const saved = [
      { name: "Tides", folder: "Contracts" },
      { name: "潮汐", folder: "" },
    ];
    expect(savedOutsideLine(en, "en", saved)).toBe(
      "These pages were saved, but not into the Folder you chose: Tides (Contracts), 潮汐",
    );
    expect(savedOutsideLine(zh, "zh-CN", saved)).toBe(
      "这些网页已保存，但没有存入你选择的文件夹：Tides（Contracts）、潮汐",
    );
  });
});

describe("The built-in meeting templates the User removed", () => {
  const names = ["meeting-board", "meeting-team"];

  test("the button that restores them lists their titles", () => {
    expect(removedBuiltInsLine(names, en, "en")).toBe("Removed: Board meeting, Team sync");
    expect(removedBuiltInsLine(names, zh, "zh-CN")).toBe("已移除：董事会会议、团队例会");
  });
});

describe("The Folders an agent reads", () => {
  test("its row lists them", () => {
    const names = ["Contracts", "董事会", "Not in a Folder"];
    expect(readsLine(names, en, "en")).toBe("Reads Contracts, 董事会, Not in a Folder");
    expect(readsLine(names, zh, "zh-CN")).toBe("可读取：Contracts、董事会、Not in a Folder");
  });

  test("an agent with none says so", () => {
    expect(readsLine([], en, "en")).toBe("Reads no Folders yet");
    expect(readsLine([], zh, "zh-CN")).toBe("还没有可读取的文件夹");
  });
});

describe("The places a check's card lists for a Document it read whole", () => {
  const read = (documentName: string, pages: number[]): ClaimReadDocument => ({
    documentId: documentName,
    documentName,
    contentHash: "hash",
    locations: pages.map((page) => ({ kind: "page" as const, from: page, to: page })),
  });

  test("lists the places of each Document, and the Documents apart", () => {
    const documents = [read("租约.pdf", [3, 5]), read("Notes.docx", [])];
    expect(readDocumentsText(documents, null, en, "en")).toBe("租约.pdf (p. 3, p. 5); Notes.docx");
    expect(readDocumentsText(documents, null, zh, "zh-CN")).toBe(
      "租约.pdf（第 3 页、第 5 页）；Notes.docx",
    );
  });

  test("a Document with one place has nothing to join", () => {
    expect(readDocumentsText([read("Lease.pdf", [3])], null, zh, "zh-CN")).toBe(
      "Lease.pdf（第 3 页）",
    );
  });
});
