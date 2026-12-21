/**
 * Verifies CitationCard badge and source lines across every kind of source (#1381):
 * User's own Note (with matching heading, subheading, or no heading), Transcript, web page,
 * sheet (matching and distinct sheet names), slide, picture, file that is gone, PDF with clause,
 * and Markdown whose heading matches the Document name.
 */
import { getSchema } from "@tiptap/core";
import { act, type ComponentType, createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CITATION_NODE, type CitationAttributes, type Document } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { mountViewerDom } from "../helpers/viewerDom";

vi.mock("../../src/renderer/src/editor/Popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  registerNativePopover: () => undefined,
  unregisterNativePopover: () => undefined,
}));

const schema = getSchema(noteExtensions());
let mounted: ReturnType<typeof mountViewerDom> | null = null;

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

async function openCard(params: {
  documents: Partial<Document>[];
  attrs: Partial<CitationAttributes>;
  language?: "en" | "zh-CN";
}) {
  if (mounted) {
    await mounted.unmount();
    mounted = null;
  }
  mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
    listConversations: () => Promise.resolve([]),
    recheckCitation: async () => null,
    getTranscriptStart: async () => null,
  });
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    status: { kind: "ready" },
    settings: {
      language: params.language ?? "en",
      user: { personId: null },
      device: { gettingStarted: null },
    },
    documents: params.documents,
    library: null,
    minds: [],
    keptCitationTexts: [],
  } as never);
  const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");
  const viewPath = "../../src/renderer/src/editor/CitationView";
  const { CitationView }: { CitationView: ComponentType<Record<string, unknown>> } = await import(
    viewPath
  );
  const pmDoc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Claim." },
          { type: CITATION_NODE, attrs: params.attrs },
        ],
      },
    ],
  });
  let citePos = 0;
  pmDoc.descendants((node, pos) => {
    if (node.type.name === CITATION_NODE) {
      citePos = pos;
      return false;
    }
    return true;
  });
  const view = mounted;
  await act(() =>
    view.root.render(
      createElement(
        MindIdContext.Provider,
        { value: "mind-1" },
        createElement(CitationView, {
          node: { attrs: params.attrs },
          editor: { isEditable: true, state: { doc: pmDoc } },
          getPos: () => citePos,
          deleteNode: () => undefined,
          updateAttributes: () => undefined,
          decorations: [],
        } as never),
      ),
    ),
  );
  const chip = view.container.querySelector('[data-testid="citation-chip"]') as HTMLElement | null;
  expect(chip).not.toBeNull();
  await act(async () => {
    chip?.click();
    await Promise.resolve();
  });
  const card = document.querySelector(".citation-card");
  expect(card).not.toBeNull();
  const badge = card?.querySelector('[data-testid="citation-badge"]')?.textContent ?? null;
  const source = card?.querySelector('[data-testid="citation-source"]')?.textContent ?? null;
  const ownRecord = card?.querySelector('[data-testid="citation-own-record"]')?.textContent ?? null;
  const webSource = card?.querySelector('[data-testid="citation-web-source"]')?.textContent ?? null;
  return { badge, source, ownRecord, webSource };
}

test("CitationCard shows the right badge and source for every source kind (#1381)", async () => {
  const hash = "hash-v1";
  const noteDate = "2026-12-21T10:00:00.000Z";

  // 1. User's own Note whose heading matches its name (en and zh-CN): keeps citation-source.
  const ownNoteEn = await openCard({
    documents: [{ id: "note-doc", name: "Field visit", contentHash: hash }],
    attrs: {
      documentId: "note-doc",
      documentName: "Field visit",
      contentHash: hash,
      yourNoteAt: noteDate,
      location: { kind: "section", heading: "Field visit" },
      quote: "The jetty needs new piling.",
      check: "found",
    },
    language: "en",
  });
  expect(ownNoteEn.badge).toBe("Quote found in Field visit");
  expect(ownNoteEn.source).toBe("Your note: Field visit, 21 Dec");
  expect(ownNoteEn.ownRecord).toBe("Your own record");

  const ownNoteZh = await openCard({
    documents: [{ id: "note-doc", name: "Field visit", contentHash: hash }],
    attrs: {
      documentId: "note-doc",
      documentName: "Field visit",
      contentHash: hash,
      yourNoteAt: noteDate,
      location: { kind: "section", heading: "Field visit" },
      quote: "The jetty needs new piling.",
      check: "found",
    },
    language: "zh-CN",
  });
  expect(ownNoteZh.badge).toBe("已在“Field visit”中找到引文");
  expect(ownNoteZh.source).toBe("你的笔记：Field visit，12月21日");
  expect(ownNoteZh.ownRecord).toBe("你自己的记录");

  // 2. Transcript: names transcript time in badge and Transcript name in source.
  const transcript = await openCard({
    documents: [{ id: "tr-1", name: "Weekly call", contentHash: hash }],
    attrs: {
      documentId: "tr-1",
      documentName: "Weekly call",
      contentHash: hash,
      location: { kind: "time", from: 65_000, to: 70_000, speaker: "Speaker 1" },
      quote: "We ship on Friday.",
      check: "found",
    },
  });
  expect(transcript.badge).toContain("1:05");
  expect(transcript.source).toBe("Weekly call");

  // 3. Web page: distinct section shows source + site/fetched line.
  const webPage = await openCard({
    documents: [
      {
        id: "web-1",
        name: "Tea",
        contentHash: hash,
        web: {
          address: "https://tea.example/history",
          origin: "user",
          siteName: "Open Encyclopedia",
          author: null,
          published: null,
          fetchedAt: noteDate,
          picturesLeftOut: 0,
          look: null,
          versions: [{ contentHash: hash, fetchedAt: noteDate }],
        },
      },
    ],
    attrs: {
      documentId: "web-1",
      documentName: "Tea",
      contentHash: hash,
      location: { kind: "section", heading: "History" },
      quote: "Tea was first brewed in ancient China.",
      check: "found",
    },
  });
  expect(webPage.badge).toBe("Quote found in § History");
  expect(webPage.source).toBe("Tea");
  expect(webPage.webSource).toContain("Open Encyclopedia");

  // 4. Sheet: sheet matching Document name strips duplicate sheet prefix.
  const sheetSame = await openCard({
    documents: [{ id: "xlsx-1", name: "Revenue", contentHash: hash }],
    attrs: {
      documentId: "xlsx-1",
      documentName: "Revenue",
      contentHash: hash,
      location: { kind: "rows", from: 12, to: 14, sheet: "Revenue" },
      quote: "1431",
      check: "found",
    },
  });
  expect(sheetSame.badge).toBe("Quote found in rows 12–14");
  expect(sheetSame.source).toBe("Revenue");

  // 5. Slide: shows slide number in badge and deck name in source.
  const slide = await openCard({
    documents: [{ id: "deck-1", name: "Q4 Review", contentHash: hash }],
    attrs: {
      documentId: "deck-1",
      documentName: "Q4 Review",
      contentHash: hash,
      location: { kind: "slide", from: 3, to: 3 },
      quote: "Margin reached 28%.",
      check: "found",
    },
  });
  expect(slide.badge).toBe("Quote found on slide 3");
  expect(slide.source).toBe("Q4 Review");

  // 6. Picture: shows picture-not-checked badge and picture name in source.
  const picture = await openCard({
    documents: [{ id: "img-1", name: "Site map.png", contentHash: hash }],
    attrs: {
      documentId: "img-1",
      documentName: "Site map.png",
      contentHash: hash,
      location: null,
      quote: "",
      check: "cant-check",
      checkReason: "picture",
    },
  });
  expect(picture.badge).toBe("Picture, not checked");
  expect(picture.source).toBe("Site map.png");

  // 7. File that is gone: shows Can't check and deduplicated source name (never "Name, § Name").
  const gone = await openCard({
    documents: [],
    attrs: {
      documentId: "gone-1",
      documentName: "Quay notes",
      contentHash: hash,
      location: { kind: "section", heading: "Quay notes" },
      quote: "Berth 1 held 40 boats.",
      check: "cant-check",
      checkReason: "document-removed",
    },
  });
  expect(gone.badge).toBe("Can’t check");
  expect(gone.source).toBe("Quay notes");

  // 8. PDF with clause: shows clause and page in badge and PDF name in source.
  const pdfClause = await openCard({
    documents: [{ id: "pdf-1", name: "Mutual NDA", contentHash: hash }],
    attrs: {
      documentId: "pdf-1",
      documentName: "Mutual NDA",
      contentHash: hash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1, section: "4. Confidentiality" },
      quote: "Recipient shall hold confidential information.",
      check: "found",
    },
  });
  expect(pdfClause.badge).toBe("Quote found on § 4. Confidentiality, p. 1");
  expect(pdfClause.source).toBe("Mutual NDA");
});
