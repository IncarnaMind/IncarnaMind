/**
 * A workbook that was read cleanly with one hidden sheet left out must not turn the Check button
 * into a "1 file couldn't be read" warning; its unread parts appear in the Document's own details,
 * while files with nothing readable in them (hidden-only, empty, password-locked, picture-only)
 * keep the warning.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Document, UnreadFile } from "../../src/core/api";
import { MIND_CONTENT_FIELD } from "../../src/core/api";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, readDocumentText: async () => ({ pages: [] }) },
  files: {},
}));

import { DocumentStatusLines } from "../../src/renderer/src/components/DocumentStatusLines";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { useAppStore } from "../../src/renderer/src/store";
import { unreadInChecks } from "../../src/renderer/src/unreadInChecks";
import { emptyHealth } from "../../src/shared/emptyHealth";
import { translate } from "../../src/shared/i18n";
import { recordCheckUnread } from "../../src/shared/unreadFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { encryptedOfficeFile } from "../helpers/office";
import { gradientPng } from "../helpers/png";
import { buildZip } from "../helpers/zip";

const zipOf = (files: Record<string, string | Uint8Array>): Buffer =>
  buildZip(
    Object.entries(files).map(([name, data]) => ({
      name,
      data: typeof data === "string" ? data : Buffer.from(data),
    })),
  );

function workbookWithHiddenSheet(visibleValue: number): Buffer {
  const book = new WorkbookBuilder();
  book
    .sheet("Readings")
    .text("A1", "Location")
    .text("B1", "Value")
    .text("A2", "BH-04")
    .number("B2", visibleValue);
  const hidden = book.sheet("Calibration Scratch");
  hidden.text("A1", "Offset").number("B1", 999);
  hidden.state = "hidden";
  return book.xlsx();
}

function workbookWithOnlyHiddenSheet(): Buffer {
  const book = new WorkbookBuilder();
  const hidden = book.sheet("Hidden Only");
  hidden.text("A1", "Secret").number("B1", 42);
  hidden.state = "hidden";
  return book.xlsx();
}

function emptyWorkbook(): Buffer {
  const book = new WorkbookBuilder();
  book.sheet("Blank");
  return book.xlsx();
}

function sheetProtectedWorkbook(): Buffer {
  // Valid .xlsx with <sheetProtection> on a readable sheet (unencrypted OOXML).
  return zipOf({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      "</Types>",
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      "</Relationships>",
    "xl/workbook.xml":
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Protected" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      "</Relationships>",
    "xl/worksheets/sheet1.xml":
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Bearing limit</t></is></c><c r="B1"><v>450</v></c></row></sheetData>' +
      '<sheetProtection sheet="1" objects="1" scenarios="1"/>' +
      "</worksheet>",
  });
}

function pictureOnlyWorkbook(): Buffer {
  return zipOf({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' +
      "</Types>",
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      "</Relationships>",
    "xl/workbook.xml":
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="PhotoSheet" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      "</Relationships>",
    "xl/worksheets/sheet1.xml":
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheetData/><drawing r:id="rIdDraw1"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdDraw1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>' +
      "</Relationships>",
    "xl/drawings/drawing1.xml":
      '<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      "<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>" +
      "<xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>" +
      '<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="ChartPhoto"/><xdr:cNvPicPr/></xdr:nvPicPr>' +
      '<xdr:blipFill><a:blip r:embed="rIdImg1"/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>',
    "xl/drawings/_rels/drawing1.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>' +
      "</Relationships>",
    "xl/media/image1.png": gradientPng(64, 40),
  });
}

function buttonForUnread(
  files: readonly UnreadFile[],
  documents?: readonly Pick<Document, "id" | "status">[] | null,
) {
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD);
  const reqId = "req-narrow-1";
  recordCheckUnread(doc, reqId, files, new Set([reqId]));
  const claims = [
    {
      from: 1,
      to: 20,
      text: "Borehole BH-04 settled 11.4 mm.",
      check: {
        verdict: "supported" as const,
        request: reqId,
        scope: { folderIds: ["folder-1"], tagIds: [], documentIds: [] },
        versions: [],
        checkedAt: "2026-12-27T00:00:00.000Z",
      },
      shown: { kind: "supported" as const },
    },
  ] as unknown as Parameters<typeof unreadInChecks>[1];
  const { unread, narrowUnread } = unreadInChecks(doc, claims, documents);
  const health = {
    ...emptyHealth(),
    checkable: 1,
    supported: 1,
    supportedAt: [1],
    checkedAt: "2026-12-27T00:00:00.000Z",
  };
  const state = noteStateOf(health, unread.length, narrowUnread.length);
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params);
  return {
    unread,
    narrowUnread,
    state,
    button: checkButtonOf(
      {
        state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: true,
        ranToEnd: true,
      },
      t,
      "en",
    ),
  };
}

describe("workbook unread sheets vs Check button warning", () => {
  test("readable workbook with one hidden sheet gives no Check button warning and names hidden sheet in details", async () => {
    const library = await createSourceFolder();
    await writeSourceFile(library, "Site Readings.xlsx", workbookWithHiddenSheet(11.4));
    const core = startCore(await createTempDataFolder());
    await linkAndProcess(core, library);

    const [doc] = await core.listDocuments();
    expect(doc?.status).toBe("ready");
    expect(doc?.unreadParts?.hiddenSheets).toEqual(["Calibration Scratch"]);

    const unread = await core.listUnreadFiles(null);
    expect(unread).toHaveLength(1);
    expect(unread[0]).toMatchObject({ reason: "parts" });
    expect(unread[0]?.partial).toBeUndefined();

    const { state, button } = buttonForUnread(unread, doc ? [doc] : null);
    expect(state?.kind).toBe("checked");
    expect(state?.unreadMatters).toBe(false);
    expect(button?.kind).toBe("checked");
    expect(button?.tone).toBe("success");
    expect(button?.words).toBe("Checked");

    // Document's own details (DocumentStatusLines) says what was left out.
    const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
    const view = page.defaultView;
    Object.assign(globalThis, {
      window: view,
      document: page,
      Node: view.Node,
      Element: view.Element,
      HTMLElement: view.HTMLElement,
    });
    const host = page.createElement("div", undefined);
    page.body.appendChild(host);
    const root = createRoot(host);
    if (!doc) throw new Error("Expected workbook document");
    await act(async () => {
      root.render(createElement(DocumentStatusLines, { document: doc, status: "Ready" }));
    });
    expect(host.textContent).toContain("Calibration Scratch");
    await act(async () => {
      root.unmount();
    });
  });

  test("only hidden-only parts stay calm; hidden + rowsCut, damagedSheets, characters, and unknown stay amber", () => {
    const base = {
      id: "doc-1",
      name: "Budget.xlsx",
      reason: "parts" as const,
      extension: null,
      documentId: "doc-1",
      pages: [],
    };
    const cases: { label: string; file: UnreadFile; calm: boolean }[] = [
      {
        label: "hiddenSheets only",
        file: { ...base, parts: { hiddenSheets: ["Scratch"], rowsCut: [], sheetsNotRead: [] } },
        calm: true,
      },
      {
        label: "hidden + rowsCut",
        file: {
          ...base,
          parts: {
            hiddenSheets: ["Scratch"],
            rowsCut: [{ sheet: "Main", from: 20000 }],
            sheetsNotRead: [],
          },
        },
        calm: false,
      },
      {
        label: "hidden + damagedSheets",
        file: {
          ...base,
          parts: {
            hiddenSheets: ["Scratch"],
            rowsCut: [],
            sheetsNotRead: [],
            damagedSheets: ["Broken"],
          },
        },
        calm: false,
      },
      {
        label: "hidden + characters",
        file: {
          ...base,
          parts: {
            hiddenSheets: ["Scratch"],
            rowsCut: [],
            sheetsNotRead: [],
            characters: true,
          },
        },
        calm: false,
      },
      {
        label: "unknown parts (no parts payload)",
        file: { ...base },
        calm: false,
      },
    ];

    for (const each of cases) {
      const { state, button } = buttonForUnread([each.file]);
      if (each.calm) {
        expect(state?.unreadMatters, each.label).toBe(false);
        expect(button?.kind, each.label).toBe("checked");
        expect(button?.tone, each.label).toBe("success");
      } else {
        expect(state?.unreadMatters, each.label).toBe(true);
        expect(button?.tone, each.label).toBe("warning");
        expect(button?.words, each.label).toBe("1 file couldn’t be read");
      }
    }
  });

  test("an earlier hidden-only record for a Document never hides a later password failure for the same Document", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment(MIND_CONTENT_FIELD);
    const req1 = "req-earlier";
    const req2 = "req-later";
    recordCheckUnread(
      doc,
      req1,
      [
        {
          id: "doc-1",
          name: "Readings.xlsx",
          reason: "parts",
          extension: null,
          documentId: "doc-1",
          pages: [],
          parts: { hiddenSheets: ["Scratch"], rowsCut: [], sheetsNotRead: [] },
        },
      ],
      new Set([req1, req2]),
    );
    recordCheckUnread(
      doc,
      req2,
      [
        {
          id: "doc-1",
          name: "Readings.xlsx",
          reason: "password",
          extension: null,
          documentId: "doc-1",
          pages: [],
        },
      ],
      new Set([req1, req2]),
    );
    const claims = [req1, req2].map((request, i) => ({
      from: i * 10 + 1,
      to: i * 10 + 9,
      text: `Claim ${i + 1}.`,
      check: {
        verdict: "supported" as const,
        request,
        scope: { folderIds: ["folder-1"], tagIds: [], documentIds: [] },
        versions: [],
        checkedAt: "2026-12-27T00:00:00.000Z",
      },
      shown: { kind: "supported" as const },
    })) as unknown as Parameters<typeof unreadInChecks>[1];
    const { narrowUnread } = unreadInChecks(doc, claims);
    expect(narrowUnread).toHaveLength(1);
    expect(narrowUnread[0]?.reason).toBe("password");
  });

  test("a stale source (changed since read) stays amber even when an earlier request recorded hidden sheets for the same Document", () => {
    const cases = [
      ["hidden-first", ["req-hidden", "req-stale"]] as const,
      ["stale-first", ["req-stale", "req-hidden"]] as const,
    ];
    for (const [label, order] of cases) {
      const doc = new Y.Doc();
      doc.getXmlFragment(MIND_CONTENT_FIELD);
      const hiddenFile: UnreadFile = {
        id: "doc-1",
        name: "Readings.xlsx",
        reason: "parts",
        extension: null,
        documentId: "doc-1",
        pages: [],
        parts: { hiddenSheets: ["Scratch"], rowsCut: [], sheetsNotRead: [] },
      };
      const staleFile: UnreadFile = {
        id: "doc-1",
        name: "Readings.xlsx",
        reason: "changed",
        extension: null,
        documentId: "doc-1",
        pages: [],
      };
      const byReq: Record<string, UnreadFile[]> = {
        "req-hidden": [hiddenFile],
        "req-stale": [staleFile],
      };
      const allReqs = new Set(order);
      for (const req of order) recordCheckUnread(doc, req, byReq[req] ?? [], allReqs);

      const claims = order.map((request, i) => ({
        from: i * 10 + 1,
        to: i * 10 + 9,
        text: `Claim ${i + 1}.`,
        check: {
          verdict: "supported" as const,
          request,
          // Wide scope ("All Documents"): only a stale source resting on doc-1 keeps it amber.
          scope: { widened: true, folderIds: [], tagIds: [], documentIds: [] },
          versions: [{ documentId: "doc-1", contentHash: "hash-v1" }],
          checkedAt: "2026-12-27T00:00:00.000Z",
        },
        shown: { kind: "supported" as const },
      })) as unknown as Parameters<typeof unreadInChecks>[1];

      const { unread, narrowUnread } = unreadInChecks(doc, claims);
      expect(narrowUnread, label).toHaveLength(1);
      expect(narrowUnread[0]?.reason, label).toBe("changed");
      const health = {
        ...emptyHealth(),
        checkable: 2,
        supported: 2,
        supportedAt: [1, 11],
        checkedAt: "2026-12-27T00:00:00.000Z",
      };
      const state = noteStateOf(health, unread.length, narrowUnread.length);
      expect(state?.unreadMatters, label).toBe(true);
      for (const lang of ["en", "zh-CN"] as const) {
        const t = (
          key: Parameters<typeof translate>[1],
          params?: Parameters<typeof translate>[2],
        ) => translate(lang, key, params);
        const button = checkButtonOf(
          {
            state,
            running: null,
            asked: null,
            waiting: false,
            justChecked: false,
            wholeCheck: true,
            ranToEnd: true,
          },
          t,
          lang,
        );
        expect(button?.tone, `${label}:${lang}`).toBe("warning");
      }
    }
  });

  test("ready Document with unreadPartsUnknown shows the unread-parts wording in its details (en & zh-CN)", async () => {
    const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
    const view = page.defaultView;
    Object.assign(globalThis, {
      window: view,
      document: page,
      Node: view.Node,
      Element: view.Element,
      HTMLElement: view.HTMLElement,
    });
    const doc = {
      id: "doc-unknown",
      name: "Readings",
      kind: "xlsx",
      path: "/tmp/Readings.xlsx",
      status: "ready",
      fileStatus: "available",
      linkedFolderId: null,
      unreadParts: null,
      unreadPartsUnknown: true,
      failure: null,
    } as unknown as Document;

    for (const [language, expected] of [
      ["en", "Some of it hasn’t been read."],
      ["zh-CN", "部分内容还没有读取。"],
    ] as const) {
      useAppStore.setState({
        settings: { ...(useAppStore.getState().settings ?? {}), language } as ReturnType<
          typeof useAppStore.getState
        >["settings"],
      });
      const host = page.createElement("div", undefined);
      page.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(createElement(DocumentStatusLines, { document: doc, status: "Ready" }));
      });
      expect(host.querySelector('[data-testid="info-unread-parts"]')?.textContent).toBe(expected);
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("workbook with nothing readable (hidden-only, empty, password-locked, picture-only) keeps the warning", async () => {
    for (const [name, bytes] of [
      ["HiddenOnly.xlsx", workbookWithOnlyHiddenSheet()],
      ["Empty.xlsx", emptyWorkbook()],
      ["Encrypted.xlsx", encryptedOfficeFile()],
      ["PictureOnly.xlsx", pictureOnlyWorkbook()],
    ] as const) {
      const library = await createSourceFolder();
      await writeSourceFile(library, name, bytes);
      const core = startCore(await createTempDataFolder());
      await linkAndProcess(core, library);
      const docs = await core.listDocuments();
      const unread = await core.listUnreadFiles(null);
      expect(unread, name).toHaveLength(1);
      expect(unread[0]?.partial, name).toBeUndefined();
      const { state, button } = buttonForUnread(unread, docs);
      expect(state?.kind, name).toBe("needs-look");
      expect(state?.unreadMatters, name).toBe(true);
      expect(button?.tone, name).toBe("warning");
      expect(button?.words, name).toBe("1 file couldn’t be read");
    }
  });

  test("sheet-protected (unencrypted) workbook reads cleanly with no warning", async () => {
    const library = await createSourceFolder();
    await writeSourceFile(library, "Protected.xlsx", sheetProtectedWorkbook());
    const core = startCore(await createTempDataFolder());
    await linkAndProcess(core, library);
    const [doc] = await core.listDocuments();
    expect(doc?.status).toBe("ready");
    expect(await core.listUnreadFiles(null)).toEqual([]);
  });
});
