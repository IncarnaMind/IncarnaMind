import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOMParser } from "linkedom";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LibraryGroup, LinkedFolder } from "../../src/core/api";
import {
  MiniPage,
  MiniSheet,
  MiniSlide,
  PdfPagePicture,
  sheetPreviewRows,
} from "../../src/renderer/src/components/all/AllPreviewPage";
import {
  createFirstPagePictureQueue,
  type FirstPagePictureDeps,
  MAX_CACHED_PICTURES,
  pickPreviewPage,
} from "../../src/renderer/src/components/all/firstPagePicture";
import { ClaimMarkIcon } from "../../src/renderer/src/components/icons";
import { showTurnNoteLabel } from "../../src/renderer/src/components/noteAsk/turnAgent";
import type { PdfJs } from "../../src/renderer/src/viewer/pdfjs";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

const bridgeOverrides: Record<string, (...args: never[]) => unknown> = {};

const BRIDGE_STUB = {
  incarnamind: new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) => {
        if (typeof name === "string" && name in bridgeOverrides) return bridgeOverrides[name];
        return name in each ? each[name as keyof typeof each] : () => Promise.resolve([]);
      },
    },
  ),
  incarnamindFiles: new Proxy({}, { get: () => () => Promise.resolve(null) }),
  incarnamindShell: new Proxy({}, { get: () => () => Promise.resolve(null) }),
};

function setupDom(): { container: HTMLElement; teardown: () => void } {
  const doc = new DOMParser().parseFromString(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    "text/html",
  );
  const win = doc.defaultView;
  Object.assign(win, BRIDGE_STUB);
  const globals: Record<string, unknown> = {
    window: win,
    document: doc,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLSelectElement: win.HTMLSelectElement,
    Node: win.Node,
    Element: win.Element,
    SVGElement: win.SVGElement,
    Event: win.Event,
    navigator: { platform: "MacIntel", userAgent: "Mac", languages: ["en"] },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  return {
    container: doc.getElementById("root") as HTMLElement,
    teardown: () => vi.unstubAllGlobals(),
  };
}

function withDom<T>(run: (container: HTMLElement) => T): T {
  const { container, teardown } = setupDom();
  try {
    return run(container);
  } finally {
    teardown();
  }
}

async function withDomAsync<T>(run: (container: HTMLElement) => Promise<T>): Promise<T> {
  const { container, teardown } = setupDom();
  try {
    return await run(container);
  } finally {
    teardown();
  }
}

function renderHtml(element: ReturnType<typeof createElement>): string {
  return withDom((container) => {
    const root = createRoot(container);
    act(() => {
      root.render(element);
    });
    const html = container.innerHTML;
    act(() => {
      root.unmount();
    });
    return html;
  });
}

function fakePage(
  pageNumber: number,
  items: { str: string; y: number }[],
  width = 600,
  height = 800,
) {
  return {
    pageNumber,
    getViewport: () => ({ width, height }),
    getTextContent: async () => ({
      items: items.map((each) => ({ str: each.str, transform: [1, 0, 0, 1, 40, each.y] })),
    }),
  };
}

function fakeTask(
  pages: ReturnType<typeof fakePage>[],
  options?: { fail?: Error; gate?: Promise<void>; onDestroy?: () => void },
): PDFDocumentLoadingTask {
  const destroy = vi.fn(async () => {
    options?.onDestroy?.();
  });
  const promise = (async () => {
    if (options?.gate) await options.gate;
    if (options?.fail) throw options.fail;
    return {
      numPages: pages.length,
      getPage: async (n: number) => {
        const found = pages[n - 1];
        if (!found) throw new Error(`Missing page ${n}`);
        return found;
      },
    };
  })();
  return { promise, destroy } as unknown as PDFDocumentLoadingTask;
}

describe("PDF first-page picture queue rules", () => {
  test("picks the first of pages 1..4 with >= 40 chars in the top strip, else falls back to page 1", async () => {
    // Page width 600, height 800 -> top strip cutoff is 800 - 600 * 0.55 = 470.
    const blankCover = fakePage(1, [{ str: "Title", y: 200 }]); // below cutoff + too short
    const sparsePage2 = fakePage(2, [{ str: "Short header", y: 700 }]); // < 40 chars
    const densePage3 = fakePage(3, [
      { str: "Quarterly financial summary covering revenue and costs.", y: 700 },
    ]);
    const pdf = await fakeTask([blankCover, sparsePage2, densePage3]).promise;
    const picked = await pickPreviewPage(pdf);
    expect((picked as unknown as { pageNumber: number }).pageNumber).toBe(3);

    // If pages 1..4 all lack 40 visible chars (even if page 5 has plenty), falls back to page 1.
    const pages = [
      fakePage(1, [{ str: "Cover", y: 700 }]),
      fakePage(2, [{ str: "TOC", y: 700 }]),
      fakePage(3, [{ str: "Bottom only text that is long enough but below the fold.", y: 100 }]),
      fakePage(4, [{ str: "Blank", y: 700 }]),
      fakePage(5, [
        { str: "Page five has more than forty visible characters in the top.", y: 700 },
      ]),
    ];
    const fallback = await pickPreviewPage(await fakeTask(pages).promise);
    expect((fallback as unknown as { pageNumber: number }).pageNumber).toBe(1);
  });

  test("draws strictly one card at a time, stops aborted cards immediately, and never caches aborted work", async () => {
    let inFlight = 0;
    let peak = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const destroyed: string[] = [];
    const opened: string[] = [];
    const revoked: string[] = [];

    const deps: FirstPagePictureDeps = {
      loadPdfJs: async () => ({}) as PdfJs,
      openPdf: (_pdfjs, documentId) => {
        opened.push(documentId);
        return fakeTask(
          [
            fakePage(1, [
              { str: "Enough characters to pass the forty character threshold here.", y: 700 },
            ]),
          ],
          {
            gate: documentId === "doc-1" ? firstGate : undefined,
            onDestroy: () => destroyed.push(documentId),
          },
        );
      },
      renderPage: async (_page, _width, signal) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return signal?.aborted ? null : `blob:preview-${opened.at(-1)}`;
      },
      revokeObjectURL: (url) => revoked.push(url),
    };

    const queue = createFirstPagePictureQueue(deps);
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = queue.request("doc-1", "h1", 240, ac1.signal);
    const p2 = queue.request("doc-2", "h2", 240, ac2.signal);
    const p3 = queue.request("doc-3", "h3", 240);

    // Abort doc-2 while still queued: it resolves immediately and never calls openPdf.
    ac2.abort();
    expect(await p2).toBeNull();
    await Promise.resolve();
    expect(opened).toEqual(["doc-1"]);

    // Abort doc-1 while in flight: destroys its loading task and does not cache null.
    ac1.abort();
    releaseFirst();
    expect(await p1).toBeNull();
    expect(destroyed).toContain("doc-1");
    expect(queue.peek("doc-1", "h1")).toBeUndefined();

    // doc-3 runs next and succeeds; concurrency never exceeded 1.
    expect(await p3).toBe("blob:preview-doc-3");
    expect(opened).toEqual(["doc-1", "doc-3"]);
    expect(peak).toBe(1);
    expect(revoked).toEqual([]);
  });

  test("an aborted load whose pdf.js task.promise never settles after destroy() does not stall later cards", async () => {
    const destroyed: string[] = [];
    const deps: FirstPagePictureDeps = {
      loadPdfJs: async () => ({}) as PdfJs,
      openPdf: (_pdfjs, documentId) => {
        if (documentId === "stalled") {
          return {
            promise: new Promise(() => {}),
            destroy: vi.fn(async () => {
              destroyed.push(documentId);
            }),
          } as unknown as PDFDocumentLoadingTask;
        }
        return fakeTask([
          fakePage(1, [
            { str: "Enough characters to pass the forty character threshold here.", y: 700 },
          ]),
        ]);
      },
      renderPage: async () => "blob:after-stall",
      revokeObjectURL: () => {},
    };

    const queue = createFirstPagePictureQueue(deps);
    const ac = new AbortController();
    const first = queue.request("stalled", "h1", 240, ac.signal);
    const next = queue.request("next", "h2", 240);

    // Let pump start loading "stalled", then abort it while task.promise never resolves.
    await Promise.resolve();
    await Promise.resolve();
    ac.abort();

    expect(await first).toBeNull();
    expect(await next).toBe("blob:after-stall");
    expect(destroyed).toContain("stalled");
    expect(queue.peek("stalled", "h1")).toBeUndefined();
  });

  test("enforces memory-only LRU cap (120 default), revokes evicted URLs, and redraws on contentHash change", async () => {
    expect(MAX_CACHED_PICTURES).toBe(120);
    let seq = 0;
    const revoked: string[] = [];
    const deps: FirstPagePictureDeps = {
      loadPdfJs: async () => ({}) as PdfJs,
      openPdf: () =>
        fakeTask([
          fakePage(1, [
            { str: "Enough characters to pass the forty character threshold here.", y: 700 },
          ]),
        ]),
      renderPage: async () => `blob:img-${++seq}`,
      revokeObjectURL: (url) => revoked.push(url),
    };

    const queue = createFirstPagePictureQueue(deps, 2);
    const u1 = await queue.request("d1", "hash-a", 240);
    const u2 = await queue.request("d2", "hash-b", 240);
    expect(u1).toBe("blob:img-1");
    expect(u2).toBe("blob:img-2");
    // Touch d1 so d2 becomes least-recently-used.
    expect(queue.peek("d1", "hash-a")).toBe("blob:img-1");

    // Adding d3 evicts d2 and revokes its blob URL.
    const u3 = await queue.request("d3", "hash-c", 240);
    expect(u3).toBe("blob:img-3");
    expect(queue.size()).toBe(2);
    expect(revoked).toEqual(["blob:img-2"]);

    // Changing d1's contentHash redraws and revokes the old hash's URL.
    const u1v2 = await queue.request("d1", "hash-a2", 240);
    expect(u1v2).toBe("blob:img-4");
    expect(queue.peek("d1", "hash-a")).toBeUndefined();
    expect(revoked).toEqual(["blob:img-2", "blob:img-1"]);

    queue.clear();
    expect(revoked).toContain("blob:img-3");
    expect(revoked).toContain("blob:img-4");
    expect(queue.size()).toBe(0);
  });

  test("silently falls back to null on locked, broken, or missing PDFs without throwing, and retries transient failures", async () => {
    let attempts = 0;
    const deps: FirstPagePictureDeps = {
      loadPdfJs: async () => ({}) as PdfJs,
      openPdf: (_pdfjs, documentId) => {
        if (documentId === "locked") {
          return fakeTask([], { fail: new Error("PasswordException") });
        }
        attempts += 1;
        if (attempts === 1) {
          return fakeTask([], { fail: new Error("Unexpected server response (404)") });
        }
        return fakeTask([
          fakePage(1, [
            { str: "Recovered PDF preview content with more than forty characters.", y: 700 },
          ]),
        ]);
      },
      renderPage: async () => "blob:recovered",
      revokeObjectURL: () => {},
    };

    const queue = createFirstPagePictureQueue(deps);
    await expect(queue.request("locked", "h1", 240)).resolves.toBeNull();
    expect(queue.peek("locked", "h1")).toBeNull();

    // A transient refusal or missing file is not cached as permanently empty: the next request retries.
    await expect(queue.request("missing", "h2", 240)).resolves.toBeNull();
    expect(queue.peek("missing", "h2")).toBeUndefined();
    await expect(queue.request("missing", "h2", 240)).resolves.toBe("blob:recovered");
    expect(queue.peek("missing", "h2")).toBe("blob:recovered");
  });
});

describe("All card miniature previews: MiniPage, MiniSheet (<= 4 cols), MiniSlide, PdfPagePicture", () => {
  test("MiniPage uses the first short line as a heading and never repeats the item name", () => {
    const withHeading = renderHtml(
      createElement(MiniPage, {
        name: "Harbour report",
        text: "Executive summary\nRevenue grew 12% in Q3.\nCosts stayed flat.",
      }),
    );
    expect(withHeading).toContain("<b");
    expect(withHeading).toContain("Executive summary");
    expect(withHeading).toContain("Revenue grew 12% in Q3.");

    const repeated = renderHtml(
      createElement(MiniPage, {
        name: "Harbour report",
        text: "harbour report\nKey findings\nRevenue grew 12% in Q3.\nCosts stayed flat.",
      }),
    );
    expect(repeated).toContain("<b");
    expect(repeated).toContain("Key findings");
    expect(repeated).not.toContain("harbour report");
    expect(repeated).toContain("Revenue grew 12% in Q3.");
  });

  test("MiniSheet and formatPreviewText keep tab-separated cells in their own columns, capped at 4", async () => {
    const raw = "Region\tQ1\tQ2\tQ3\tQ4\tTotal\nNorth\t120\t135\t142\t150\t547";
    await withDomAsync(async () => {
      const { formatPreviewText, readPreviewWords } = await import(
        "../../src/renderer/src/components/all/AllPreview"
      );
      expect(formatPreviewText(raw, true)).toBe(raw);
      expect(formatPreviewText("Hello\tworld", false)).toBe("Hello world");

      const calls: { pageFrom: number | null; pageTo: number | null }[] = [];
      const units = [
        { page: 1, text: "North Channel Annual Review", kind: "section" as const, label: null },
        {
          page: 2,
          text: "1. Traffic\nPassenger volume reached 214,000.",
          kind: "section" as const,
          label: null,
        },
        {
          page: 3,
          text: "2. Lease\nRenewal due 30 June 2026.",
          kind: "section" as const,
          label: null,
        },
      ];
      const readVersionText = async (input: {
        documentId: string;
        contentHash: string;
        pageFrom: number | null;
        pageTo: number | null;
      }) => {
        calls.push({ pageFrom: input.pageFrom, pageTo: input.pageTo });
        const from = input.pageFrom ?? 1;
        const to = input.pageTo ?? units.length;
        return {
          documentId: input.documentId,
          contentHash: input.contentHash,
          versionAt: "2026-01-01T00:00:00Z",
          pages: units.filter((u) => u.page >= from && u.page <= to),
        };
      };
      const word = await readPreviewWords(readVersionText, "doc-1", "h1", {
        sheet: false,
        multiPart: true,
      });
      expect(word).toContain("North Channel Annual Review");
      expect(word).toContain("Passenger volume reached 214,000.");
      expect(word).toContain("Renewal due 30 June 2026.");
      expect(calls).toEqual([{ pageFrom: 1, pageTo: 8 }]);

      calls.length = 0;
      const single = await readPreviewWords(readVersionText, "doc-1", "h1", {
        sheet: false,
        multiPart: false,
      });
      expect(single).toBe("North Channel Annual Review");
      expect(calls).toEqual([{ pageFrom: 1, pageTo: 1 }]);
    });

    const parsed = sheetPreviewRows(raw);
    expect(parsed.columns).toBe(4);
    expect(parsed.rows[0]).toEqual(["Region", "Q1", "Q2", "Q3"]);
    expect(parsed.rows[1]).toEqual(["North", "120", "135", "142"]);

    const html = renderHtml(createElement(MiniSheet, { text: raw }));
    expect(html).toContain('data-columns="4"');
    expect(html).toContain("Region");
    expect(html).toContain("142");
    expect(html).not.toContain("547");
  });

  test("MiniSlide shows first line and PdfPagePicture stays paper-white without competing bg-sheet", () => {
    const slide = renderHtml(createElement(MiniSlide, { text: "\nQ4 Board Review\nSlide two" }));
    expect(slide).toContain("Q4 Board Review");

    const pic = renderHtml(createElement(PdfPagePicture, { src: "blob:page-1" }));
    expect(pic).toContain("bg-sheet");
    expect(pic).toContain("[color-scheme:light]");
  });

  test("empty or unreadable MiniPage, MiniSheet, and MiniSlide show their kind icon instead of an empty box", () => {
    const emptyPage = renderHtml(createElement(MiniPage, { name: "Note", text: "", kind: "note" }));
    expect(emptyPage).toContain('data-testid="all-preview-icon"');
    expect(emptyPage).toContain("<svg");

    const titleOnly = renderHtml(
      createElement(MiniPage, { name: "Harbour report", text: "Harbour report", kind: "docx" }),
    );
    expect(titleOnly).toContain('data-testid="all-preview-icon"');

    const emptySheet = renderHtml(createElement(MiniSheet, { text: "", kind: "xlsx" }));
    expect(emptySheet).toContain('data-testid="all-preview-icon"');
    expect(emptySheet).toContain("<svg");

    const emptySlide = renderHtml(createElement(MiniSlide, { text: "", kind: "pptx" }));
    expect(emptySlide).toContain('data-testid="all-preview-icon"');
    expect(emptySlide).toContain("<svg");
  });

  test("refused readMindPreviews and readVersionText stay quiet with an icon, then retry when All opens again", async () => {
    await withDomAsync(async (container) => {
      const [
        { useMindPreviews, clearMindPreviewCache },
        { AllPreview, clearFirstWordsCache },
        { useNotices },
      ] = await Promise.all([
        import("../../src/renderer/src/components/all/useMindPreviews"),
        import("../../src/renderer/src/components/all/AllPreview"),
        import("../../src/renderer/src/notices"),
      ]);
      clearMindPreviewCache();
      clearFirstWordsCache();
      const prevErrors = useNotices.getState().errors;
      useNotices.setState({ errors: [] });

      let mindCalls = 0;
      bridgeOverrides.readMindPreviews = async (ids: readonly string[]) => {
        mindCalls += 1;
        if (mindCalls === 1) throw new Error("ENOSPC: no space left on device");
        return ids.map((mindId) => ({ mindId, text: "Recovered note preview line" }));
      };
      let docCalls = 0;
      bridgeOverrides.readVersionText = async () => {
        docCalls += 1;
        if (docCalls === 1) throw new Error("EACCES: permission denied");
        return {
          documentId: "d1",
          contentHash: "hash-d1",
          versionAt: "2026-12-01T10:00:00Z",
          pages: [{ page: 1, text: "Region\tQ1\nNorth\t120", kind: "rows" as const, label: null }],
          totalPages: 1,
        };
      };

      const mindItem = {
        key: "mind:m1",
        ref: { kind: "mind" as const, id: "m1" },
        kind: "note" as const,
        name: "Harbour plan",
        changedAt: "2026-12-01T10:00:00Z",
        added: false,
        madeBy: null,
        folderId: null,
        linkedFolderId: null,
        placeId: null,
        status: null,
        contentHash: null,
        canvasVersion: 0,
        addedAt: "2026-12-01T10:00:00Z",
        meetingMs: null,
      };
      const sheetItem = {
        key: "document:d1",
        ref: { kind: "document" as const, id: "d1" },
        kind: "xlsx" as const,
        name: "Revenue",
        changedAt: "2026-12-01T10:00:00Z",
        added: true,
        madeBy: null,
        folderId: null,
        linkedFolderId: null,
        placeId: null,
        status: "ready" as const,
        contentHash: "hash-d1",
        canvasVersion: null,
        addedAt: "2026-12-01T10:00:00Z",
        meetingMs: null,
      };

      function Probe() {
        const previews = useMindPreviews([mindItem], true);
        return createElement(
          "div",
          null,
          createElement(AllPreview, {
            item: mindItem,
            snippet: previews.get("m1"),
            scroller: null,
          }),
          createElement(AllPreview, {
            item: sheetItem,
            snippet: undefined,
            scroller: null,
          }),
        );
      }

      const flush = () =>
        act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 200));
        });

      const root1 = createRoot(container);
      try {
        // First mount: both reads are refused, cards show their icons and no error banner.
        await act(async () => {
          root1.render(createElement(Probe));
        });
        await flush();
        expect(mindCalls).toBe(1);
        expect(docCalls).toBe(1);
        expect(container.querySelectorAll('[data-testid="all-preview-icon"]')).toHaveLength(2);
        expect(useNotices.getState().errors).toEqual([]);
        await act(async () => root1.unmount());

        // Next time All opens (remount): both refused previews ask again and render their content.
        const root2 = createRoot(container);
        try {
          await act(async () => root2.render(createElement(Probe)));
          await flush();
          expect(mindCalls).toBe(2);
          expect(docCalls).toBe(2);
          expect(container.innerHTML).toContain("Recovered note preview line");
          expect(container.innerHTML).toContain("Region");
          expect(container.querySelectorAll('[data-testid="all-preview-icon"]')).toHaveLength(0);
          await act(async () => root2.unmount());

          // A third open reuses the cached previews without extra IPC calls.
          const root3 = createRoot(container);
          try {
            await act(async () => root3.render(createElement(Probe)));
            await flush();
            expect(mindCalls).toBe(2);
            expect(docCalls).toBe(2);
          } finally {
            await act(async () => root3.unmount());
          }
        } finally {
          await act(async () => root2.unmount());
        }
      } finally {
        delete bridgeOverrides.readMindPreviews;
        delete bridgeOverrides.readVersionText;
        clearMindPreviewCache();
        clearFirstWordsCache();
        useNotices.setState({ errors: prevErrors });
        await act(async () => root1.unmount());
      }
    });
  });

  test("an in-flight PDF picture is not aborted when the store receives a new documents array", async () => {
    await withDomAsync(async (container) => {
      const [firstPageModule, { AllPreview, clearFirstWordsCache }, { useAppStore }] =
        await Promise.all([
          import("../../src/renderer/src/components/all/firstPagePicture"),
          import("../../src/renderer/src/components/all/AllPreview"),
          import("../../src/renderer/src/store"),
        ]);
      clearFirstWordsCache();
      const prevState = useAppStore.getState();

      let capturedSignal: AbortSignal | undefined;
      let finishRender: ((url: string | null) => void) | undefined;
      const pictureSpy = vi
        .spyOn(firstPageModule, "firstPagePicture")
        .mockImplementation((_id, _hash, _width, signal) => {
          capturedSignal = signal;
          return new Promise<string | null>((resolve) => {
            finishRender = resolve;
          });
        });

      const pdfItem = {
        key: "document:pdf-1",
        ref: { kind: "document" as const, id: "pdf-1" },
        kind: "pdf" as const,
        name: "Annual report",
        changedAt: "2026-12-01T10:00:00Z",
        added: true,
        madeBy: null,
        folderId: null,
        linkedFolderId: null,
        placeId: null,
        status: "ready" as const,
        contentHash: "hash-pdf-1",
        canvasVersion: null,
        addedAt: "2026-12-01T10:00:00Z",
        meetingMs: null,
      };

      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            createElement(AllPreview, { item: pdfItem, snippet: undefined, scroller: null }),
          );
        });
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 200));
        });
        expect(pictureSpy).toHaveBeenCalledTimes(1);
        expect(capturedSignal?.aborted).toBe(false);

        // Simulate store file events replacing `documents` while the PDF page is still drawing.
        await act(async () => {
          useAppStore.setState({ documents: [] });
          useAppStore.setState({ documents: [] });
        });
        expect(capturedSignal?.aborted).toBe(false);
        expect(pictureSpy).toHaveBeenCalledTimes(1);

        await act(async () => {
          finishRender?.("blob:pdf-drawn");
          await Promise.resolve();
        });
        expect(container.innerHTML).toContain("blob:pdf-drawn");
      } finally {
        pictureSpy.mockRestore();
        clearFirstWordsCache();
        useAppStore.setState(prevState, true);
        await act(async () => root.unmount());
      }
    });
  });
});

describe("Folder page title, All crumb, and tab title", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("AllFolderLine and AllLinkedLine render All › crumb (all-folder-clear) and h1 folder title", async () => {
    const folder: LibraryGroup = {
      id: "grp-1",
      name: "Clients",
      description: "",
      parentId: null,
      keepInside: false,
      countsOwnFiles: false,
      boundFolderId: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const linked: LinkedFolder = {
      id: "lf-1",
      path: "/tmp/Research",
      folderId: "fg-1",
      status: "watching",
      layout: "flat",
      progress: { files: 4, indexed: 4 },
      onlineOnly: { files: 0, bytes: 0, downloading: false },
      unsupportedFiles: 0,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };

    await withDomAsync(async (container) => {
      const [{ AllFolderLine }, { AllLinkedLine }] = await Promise.all([
        import("../../src/renderer/src/components/all/AllFolderLine"),
        import("../../src/renderer/src/components/all/AllLinkedLine"),
      ]);
      const renderInto = (el: ReturnType<typeof createElement>) => {
        const root = createRoot(container);
        act(() => root.render(el));
        const html = container.innerHTML;
        act(() => root.unmount());
        return html;
      };
      const folderHtml = renderInto(createElement(AllFolderLine, { folder }));
      expect(folderHtml).toContain('data-testid="all-folder-clear"');
      expect(folderHtml).toContain("<h1");
      expect(folderHtml).toContain("Clients");

      const linkedHtml = renderInto(
        createElement(AllLinkedLine, { linked: { linked, name: "Research" } }),
      );
      expect(linkedHtml).toContain('data-testid="all-folder-clear"');
      expect(linkedHtml).toContain("<h1");
      expect(linkedHtml).toContain("Research");
    });
  });

  test("useTabTitle carries the active Folder or unbound Linked folder name on the All tab", async () => {
    const folder: LibraryGroup = {
      id: "grp-1",
      name: "Contracts",
      description: "",
      parentId: null,
      keepInside: false,
      countsOwnFiles: false,
      boundFolderId: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const linked: LinkedFolder = {
      id: "lf-2",
      path: "/Users/me/SharedDocs",
      folderId: "fg-unbound",
      status: "watching",
      layout: "flat",
      progress: { files: 1, indexed: 1 },
      onlineOnly: { files: 0, bytes: 0, downloading: false },
      unsupportedFiles: 0,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };

    await withDomAsync(async (container) => {
      const [{ useTabTitle }, { useAppStore }, { useAllView }] = await Promise.all([
        import("../../src/renderer/src/components/tabs/tabItems"),
        import("../../src/renderer/src/store"),
        import("../../src/renderer/src/allView"),
      ]);
      const prevState = useAppStore.getState();
      const prevView = useAllView.getState();
      try {
        useAppStore.setState({
          library: { groups: [folder], deletedGroups: [], assignments: [] },
          linkedFolders: [linked],
        });

        const readTitle = () => {
          let title = "";
          function Probe() {
            title = useTabTitle({ kind: "library" });
            return null;
          }
          const root = createRoot(container);
          act(() => root.render(createElement(Probe)));
          act(() => root.unmount());
          return title;
        };

        useAllView.setState({ folderIds: new Set() });
        expect(readTitle()).toBe("All");

        useAllView.setState({ folderIds: new Set(["grp-1"]) });
        expect(readTitle()).toBe("Contracts");

        useAllView.setState({ folderIds: new Set(["lf-2"]) });
        expect(readTitle()).toBe("SharedDocs");
      } finally {
        useAppStore.setState(prevState, true);
        useAllView.setState(prevView, true);
      }
    });
  });

  test("AllFilterMenu hides its blue dot for a titled Folder and shows it only for user-set filters", async () => {
    await withDomAsync(async (container) => {
      const [{ AllFilterMenu }, { useAllView }, { NO_FOLDER_FILTER }] = await Promise.all([
        import("../../src/renderer/src/components/all/AllFilterMenu"),
        import("../../src/renderer/src/allView"),
        import("../../src/renderer/src/allItems"),
      ]);
      const prevView = useAllView.getState();
      const renderMenu = (folderTitle: boolean) => {
        const root = createRoot(container);
        act(() =>
          root.render(
            createElement(AllFilterMenu, {
              folders: [],
              hasUnfiled: false,
              kinds: ["note", "pdf"],
              folderTitle,
            }),
          ),
        );
        const dot = container.querySelector('[data-testid="all-filter-dot"]') !== null;
        const label =
          container
            .querySelector('[data-testid="all-filter-button"]')
            ?.getAttribute("aria-label") ?? "";
        act(() => root.unmount());
        return { dot, label };
      };
      try {
        // Inside a Folder's page with no other filter: no blue dot.
        useAllView.setState({ folderIds: new Set(["grp-1"]), kinds: new Set() });
        expect(renderMenu(true)).toEqual({ dot: false, label: "Filter and sort" });

        // Adding a format filter inside that Folder's page shows the dot for that one filter.
        useAllView.setState({ folderIds: new Set(["grp-1"]), kinds: new Set(["pdf"]) });
        expect(renderMenu(true)).toEqual({ dot: true, label: "Filter and sort (1)" });

        // On All (no Folder title), "Not in a Folder" or multiple Folders still show the dot.
        useAllView.setState({ folderIds: new Set([NO_FOLDER_FILTER]), kinds: new Set() });
        expect(renderMenu(false)).toEqual({ dot: true, label: "Filter and sort (1)" });

        useAllView.setState({ folderIds: new Set(["grp-1", "grp-2"]), kinds: new Set() });
        expect(renderMenu(false)).toEqual({ dot: true, label: "Filter and sort (2)" });
      } finally {
        useAllView.setState(prevView, true);
      }
    });
  });
});

describe("Quiet check marks, conversation labels, and unified counts", () => {
  test("≠ and ! are distinct shapes without colour, and CSS drops their box/blue ring while keeping focus-visible", () => {
    const contradicted = renderHtml(createElement(ClaimMarkIcon, { state: "contradicted" }));
    const unsupported = renderHtml(createElement(ClaimMarkIcon, { state: "unsupported" }));
    expect(contradicted).not.toBe(unsupported);
    expect(contradicted).toContain("<svg");
    expect(unsupported).toContain("<svg");
    // Distinct path geometry so contradicted (≠) and unsupported (!) differ in greyscale / dark / light.
    const pathsOf = (html: string) =>
      [...html.matchAll(/<path[^>]*d="([^"]+)"|<circle[^>]*r="([^"]+)"/g)].map((m) => m[1] ?? m[2]);
    expect(pathsOf(contradicted)).not.toEqual(pathsOf(unsupported));

    const css = readFileSync(resolve(process.cwd(), "src/renderer/src/styles.css"), "utf8");
    expect(css).toContain("&[data-open] {\n      background: var(--check-wash);");
    expect(css).toContain("&:focus-visible {\n      outline: 2px solid var(--color-accent);");
    expect(css).toContain('&[data-check="contradicted"] {\n      background: color-mix(');
    expect(css).toContain('&[data-check="unsupported"] {\n      background: color-mix(');
  });

  test("showTurnNoteLabel hides the Note label for a single-Note conversation on screen, and shows it otherwise", () => {
    const single = [{ mindId: "m1" }, { mindId: "m1" }];
    expect(showTurnNoteLabel(single, 0, "m1")).toBe(false);
    expect(showTurnNoteLabel(single, 1, "m1")).toBe(false);
    // Viewing another Note: show the label on the first turn so the User knows which Note it is.
    expect(showTurnNoteLabel(single, 0, "m2")).toBe(true);
    expect(showTurnNoteLabel(single, 1, "m2")).toBe(false);

    // Multi-Note conversation: show on first turn and whenever the Note changes.
    const multi = [{ mindId: "m1" }, { mindId: "m1" }, { mindId: "m2" }];
    expect(showTurnNoteLabel(multi, 0, "m1")).toBe(true);
    expect(showTurnNoteLabel(multi, 1, "m1")).toBe(false);
    expect(showTurnNoteLabel(multi, 2, "m1")).toBe(true);
  });

  test("check count wording agrees across Home, All, and Versions in English and Chinese", () => {
    expect(en["all.check.look"]).toBe(en["health.state.look"]);
    expect(en["all.check.look.one"]).toBe(en["health.state.look.one"]);
    expect(en["versions.check.issues.other"]).toBe(en["health.state.look"]);
    expect(en["versions.check.issues.one"]).toBe(en["health.state.look.one"]);

    expect(zhCN["all.check.look"]).toBe(zhCN["health.state.look"]);
    expect(zhCN["all.check.look.one"]).toBe(zhCN["health.state.look.one"]);
    expect(zhCN["versions.check.issues.other"]).toBe(zhCN["health.state.look"]);
    expect(zhCN["versions.check.issues.one"]).toBe(zhCN["health.state.look.one"]);
  });
});
