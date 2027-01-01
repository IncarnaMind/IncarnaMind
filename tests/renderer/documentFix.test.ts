import { describe, expect, test } from "vitest";
import type { Document, DocumentFailure } from "../../src/core/api";
import { canOpenFix, documentFix, fixReason } from "../../src/renderer/src/documentFix";
import { documentStatusText } from "../../src/renderer/src/documentStatus";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

let next = 0;
/** A ready Document whose file is where it was, unless said otherwise. */
const doc = (changes: Partial<Document> = {}): Document =>
  ({
    id: `doc-${++next}`,
    name: `Document ${next}`,
    kind: "pdf",
    status: "ready",
    fileStatus: "available",
    size: 2048,
    failure: null,
    web: null,
    keptByApp: false,
    ...changes,
  }) as Document;

const failed = (reason: DocumentFailure["reason"], changes: Partial<Document> = {}) =>
  doc({ status: "failed", failure: { reason, message: "" }, ...changes });

describe("A Document's fix (#763)", () => {
  test("a damaged PDF says so in its PDF app's words, with both ways on", () => {
    const fix = documentFix(failed("unreadable"));
    expect(fix).toEqual({ reason: "library.fix.damaged.pdf", open: true, retry: "retry" });
    expect(en(fix?.reason as MessageKey)).toBe(
      "Damaged file: save a copy from your PDF app, then add it",
    );
    expect(zh(fix?.reason as MessageKey)).toBe("文件已损坏：用 PDF 应用另存一份，再添加副本");
    expect(en("library.fix.open")).toBe("Open in default app");
    expect(en("library.fix.retry")).toBe("Retry");
  });

  test("a scan with no text offers Read it again, an empty file says it is empty", () => {
    expect(documentFix(doc({ status: "no-text" }))).toEqual({
      reason: "library.fix.scan",
      open: true,
      retry: "readAgain",
    });
    expect(en("library.fix.readAgain")).toBe("Read it again");
    expect(documentFix(doc({ size: 0 }))).toMatchObject({ reason: "library.fix.empty" });
    expect(en("library.fix.empty")).toBe("This file is empty");
    const emptyDocx = failed("unreadable", {
      kind: "docx",
      size: 0,
      failure: { reason: "unreadable", message: "Not a ZIP package: no end record." },
    });
    expect(documentStatusText(emptyDocx, en, "en", null)).toBe("Failed: the file is empty");
    expect(documentStatusText(emptyDocx, zh, "zh-CN", null)).toBe("失败：文件是空的");
  });

  test("a picture says it is a picture, not a scan, and one that couldn't be read offers Read it again (#762)", () => {
    expect(documentFix(doc({ kind: "image", status: "no-text" }))).toEqual({
      reason: "library.fix.pictureNoText",
      open: true,
      retry: "readAgain",
    });
    expect(en("library.fix.pictureNoText")).toBe("No text was found in the picture");
    expect(zh("library.fix.pictureNoText")).toBe("图片中没有找到文字");
    expect(documentFix(failed("pages-unread", { kind: "image" }))).toEqual({
      reason: "library.fix.picture",
      open: true,
      retry: "readAgain",
    });
    expect(en("library.fix.picture")).toBe("The picture couldn’t be read");
    expect(zh("library.fix.picture")).toBe("图片无法读取");
  });

  test("a picture refused as unreadable says so and offers no Retry that cannot succeed", () => {
    expect(documentFix(failed("picture-unreadable", { kind: "image" }))).toEqual({
      reason: "library.fix.pictureUnreadable",
      open: true,
      retry: null,
    });
    expect(en("library.fix.pictureUnreadable")).toBe("This picture can’t be read");
    expect(zh("library.fix.pictureUnreadable")).toBe("无法读取这张图片");
  });

  test("a form that can't be read offers Print to PDF, a crash its Retry", () => {
    expect(documentFix(failed("forms-unread"))).toEqual({
      reason: "library.fix.forms",
      open: true,
      retry: "print",
    });
    expect(en("documents.printToPdfAction")).toBe("Open to print to PDF…");
  });

  test("a too-large file keeps its Open in default app, a failed read its Retry", () => {
    expect(documentFix(failed("too-large"))).toEqual({
      reason: "library.fix.tooLarge",
      open: true,
      retry: null,
    });
    // A part over its limit, or parts together: no number the file's size would show.
    expect(en("library.fix.tooLarge")).toBe(
      "This file is too large to open: split it into smaller files",
    );
    expect(zh("library.fix.tooLarge")).toBe("这个文件太大，无法打开：请把它拆分成几个较小的文件");
    expect(documentStatusText(failed("too-large"), en, "en", null)).toBe(
      "Failed: the file is too large to open",
    );
    expect(documentFix(failed("processing-error"))).toMatchObject({
      reason: "library.fix.processing",
      open: false,
      retry: "retry",
    });
  });

  test("a file over a reading limit names the limit and says to split it, in both languages", () => {
    const over = (limit: number, kind: Document["kind"]) =>
      doc({ kind, status: "failed", failure: { reason: "too-large", message: "", limit } });
    const words = (item: Document, t: typeof en) => {
      const fix = documentFix(item);
      if (!fix) throw new Error("No fix.");
      return fixReason(fix, t);
    };

    expect(documentFix(over(150, "text"))).toEqual({
      reason: "library.fix.tooLargeLimit",
      limit: 150,
      open: true,
      retry: null,
    });
    expect(words(over(150, "text"), en)).toBe(
      "This file is too large to open (limit 150 MB): split it into smaller files",
    );
    expect(words(over(150, "markdown"), zh)).toBe(
      "这个文件太大，无法打开（上限 150 MB）：请把它拆分成几个较小的文件",
    );
    expect(words(over(500, "pptx"), en)).toContain("(limit 500 MB)");
    expect(documentStatusText(over(64, "html"), en, "en", null)).toBe(
      "Failed: the file is too large to open (limit 64 MB)",
    );
    expect(documentStatusText(over(64, "html"), zh, "zh-CN", null)).toBe(
      "失败：文件太大，无法打开（上限 64 MB）",
    );
  });

  test("a file that is not where it was keeps its reason and loses the ways on", () => {
    expect(documentFix(failed("unreadable", { fileStatus: "missing" }))).toEqual({
      reason: "library.fix.damaged.pdf",
      open: false,
      retry: null,
    });
  });

  test("a Document that read, or whose failure is unknown, has no fix: the viewer says its own words", () => {
    expect(documentFix(doc())).toBeNull();
    expect(documentFix(failed("file-missing"))).toBeNull();
  });

  test("Open in default app is offered only where the file is the User's to open (#763)", () => {
    // A saved web page's snapshot and a Meeting's Transcript are kept by IncarnaMind; a .vtt
    // the User added is theirs, and keeps its Open.
    const web = { address: "https://x.test" } as Document["web"];
    expect(canOpenFix(failed("unreadable", { kind: "web", web, keptByApp: true }))).toBe(false);
    expect(canOpenFix(failed("unreadable", { kind: "transcript", keptByApp: true }))).toBe(false);
    expect(canOpenFix(failed("unreadable", { kind: "transcript", keptByApp: false }))).toBe(true);
    expect(canOpenFix(failed("unreadable"))).toBe(true);
    expect(canOpenFix(doc())).toBe(false);
  });
});

describe("An odd file's fix says what it is and what to do (#4032)", () => {
  const misnamed = (contentKind: DocumentFailure["contentKind"], kind: Document["kind"]) =>
    doc({
      kind,
      status: "failed",
      failure: { reason: "misnamed", message: "", contentKind },
    });

  test("a file with no text says so in the words true of its kind, and only a scan or picture offers Read it again", () => {
    const noText = (kind: Document["kind"]) => documentFix(doc({ kind, status: "no-text" }));
    expect(noText("text")).toEqual({ reason: "library.fix.noText", open: true, retry: null });
    expect(noText("markdown")).toMatchObject({ reason: "library.fix.noText", retry: null });
    expect(noText("xlsx")).toEqual({ reason: "library.fix.emptySheets", open: true, retry: null });
    expect(noText("pptx")).toEqual({
      reason: "library.fix.emptyPictures",
      open: true,
      retry: null,
    });
    expect(noText("pdf")).toMatchObject({ reason: "library.fix.scan", retry: "readAgain" });
    expect(noText("image")).toMatchObject({ reason: "library.fix.pictureNoText" });
    expect(en("library.fix.noText")).toBe("There’s no text in it");
    expect(zh("library.fix.noText")).toBe("里面没有文字");
    expect(en("library.fix.emptySheets")).toBe("Its sheets have no cells with anything in them");
    expect(zh("library.fix.emptySheets")).toBe("工作表中没有任何内容");
    expect(en("library.fix.emptyPictures")).toBe("No text in it; pictures alone aren’t read");
    expect(zh("library.fix.emptyPictures")).toBe("里面没有文字；只有图片的文件不会识别");
  });

  test("a file of another kind under its name says which kind and the name to give it", () => {
    const fix = documentFix(misnamed("pdf", "markdown"));
    expect(fix).toEqual({
      reason: "library.fix.misnamed",
      params: { kind: "PDF", extension: ".pdf" },
      open: false,
      retry: null,
    });
    expect(en("library.fix.misnamed", fix?.params)).toBe(
      "It’s a PDF file: rename it to end in .pdf, then add it",
    );
    expect(zh("library.fix.misnamed", fix?.params)).toBe(
      "这是 PDF 文件：请把扩展名改为 .pdf，然后再添加",
    );
    expect(documentFix(misnamed("docx", "xlsx"))?.params).toEqual({
      kind: "Word",
      extension: ".docx",
    });
  });

  test("an older Office file under a newer name offers to save it as the newer format", () => {
    expect(documentFix(misnamed("doc", "docx"))).toEqual({
      reason: "skipped.next.docx",
      open: true,
      retry: null,
      convert: "docx",
    });
    expect(documentFix(misnamed("xls", "xlsx"))).toMatchObject({ convert: "xlsx" });
    expect(documentFix(misnamed("ppt", "pptx"))).toMatchObject({ convert: "pptx" });
  });

  test("binary data under a text name, and a text whose characters may be wrong", () => {
    expect(documentFix(failed("binary", { kind: "text" }))).toEqual({
      reason: "library.fix.binary",
      open: true,
      retry: null,
    });
    expect(en("library.fix.binary")).toBe("This file holds binary data, not text");
    expect(zh("library.fix.binary")).toBe("这个文件是二进制数据，不是文字");
    const unsure = doc({
      kind: "text",
      linkedFolderId: null,
      textEncoding: "windows-1252",
      unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], characters: true },
    });
    expect(documentFix(unsure)).toEqual({
      reason: "library.fix.characters",
      open: false,
      retry: null,
    });
    expect(en("library.fix.characters")).toBe(
      "Some characters couldn’t be read: save it as UTF-8 and add it again",
    );
    expect(zh("library.fix.characters")).toBe(
      "有些字符未能读取：请另存为 UTF-8 编码，然后重新添加",
    );
    const linkedUnsure = doc({
      kind: "text",
      linkedFolderId: "linked-folder-1",
      textEncoding: "windows-1252",
      unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], characters: true },
    });
    expect(documentFix(linkedUnsure)).toEqual({
      reason: "library.fix.charactersLinked",
      open: false,
      retry: null,
    });
    expect(en("library.fix.charactersLinked")).toBe(
      "Some characters couldn’t be read: save it as UTF-8",
    );
    expect(zh("library.fix.charactersLinked")).toBe("有些字符未能读取：请另存为 UTF-8 编码");
    const utf8Damaged = doc({
      kind: "text",
      linkedFolderId: null,
      textEncoding: "utf-8",
      unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], characters: true },
    });
    expect(documentFix(utf8Damaged)).toEqual({
      reason: "library.fix.characters",
      open: false,
      retry: null,
    });
    const guessedAdded = doc({
      kind: "text",
      linkedFolderId: null,
      textEncoding: "windows-1252",
      unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], encoding: "windows-1252" },
    });
    expect(documentFix(guessedAdded)).toEqual({
      reason: "library.fix.encoding",
      params: { encoding: "Windows-1252" },
      open: false,
      retry: null,
    });
    expect(en("library.fix.encoding", { encoding: "Windows-1252" })).toBe(
      "Read as Windows-1252. If the letters look wrong, save it as UTF-8 and add it again.",
    );
    expect(zh("library.fix.encoding", { encoding: "Windows-1252" })).toBe(
      "已按 Windows-1252 读取，如果文字显示有误，请另存为 UTF-8 编码，然后重新添加",
    );
    const guessedLinked = doc({
      kind: "text",
      linkedFolderId: "linked-folder-1",
      textEncoding: "windows-1251",
      unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], encoding: "windows-1251" },
    });
    expect(documentFix(guessedLinked)).toEqual({
      reason: "library.fix.encodingLinked",
      params: { encoding: "Windows-1251" },
      open: false,
      retry: null,
    });
    expect(en("library.fix.encodingLinked", { encoding: "Windows-1251" })).toBe(
      "Read as Windows-1251. If the letters look wrong, save it as UTF-8.",
    );
    expect(zh("library.fix.encodingLinked", { encoding: "Windows-1251" })).toBe(
      "已按 Windows-1251 读取，如果文字显示有误，请另存为 UTF-8 编码",
    );
  });
});
