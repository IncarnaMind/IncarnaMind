import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import { documentPreviewUrl } from "../../../../shared/documentViewer";
import { loadPdfJs, openPdf, type PdfJs } from "../../viewer/pdfjs";

export const MAX_CACHED_PICTURES = 120;
const MIN_VISIBLE_CHARS = 40;
const CARD_TOP_RATIO = 0.55;
const MAX_SCAN_PAGES = 4;
const ABORTED = Symbol("aborted");

/** Resolves to `ABORTED` as soon as `signal` fires, even if `promise` never settles after destroy. */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.resolve(ABORTED);
  }
  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => {});
      resolve(ABORTED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) resolve(ABORTED);
        else reject(error);
      },
    );
  });
}

interface CacheEntry {
  url: string | null;
}

interface QueuedJob {
  key: string;
  documentId: string;
  width: number;
  signal?: AbortSignal;
  resolve: (url: string | null) => void;
  onAbort?: () => void;
}

export interface FirstPagePictureDeps {
  loadPdfJs: () => Promise<PdfJs>;
  openPdf: (pdfjs: PdfJs, documentId: string, url: string) => PDFDocumentLoadingTask;
  renderPage: (
    page: Awaited<ReturnType<Awaited<PDFDocumentLoadingTask["promise"]>["getPage"]>>,
    width: number,
    signal?: AbortSignal,
  ) => Promise<string | null>;
  revokeObjectURL: (url: string) => void;
}

async function renderPdfPageToUrl(
  page: Awaited<ReturnType<Awaited<PDFDocumentLoadingTask["promise"]>["getPage"]>>,
  width: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return null;
  const size = page.getViewport({ scale: 1 });
  if (size.width <= 0 || size.height <= 0) return null;
  const viewport = page.getViewport({ scale: (width * 2) / size.width });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.min(Math.round(viewport.height), canvas.width));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const renderTask = page.render({ canvas, canvasContext: context, viewport } as never);
  const onAbort = () => {
    try {
      renderTask.cancel();
    } catch {
      // Ignore cancellation races when pdf.js already finished or closed.
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await renderTask.promise;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  if (signal?.aborted) return null;
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.85));
  if (!blob || signal?.aborted) return null;
  return URL.createObjectURL(blob);
}

/**
 * Picks the first of pages 1..4 with at least 40 characters in the top strip the card shows
 * (skipping plain covers), or page 1 if none has that much text.
 */
export async function pickPreviewPage(
  pdf: Awaited<PDFDocumentLoadingTask["promise"]>,
  signal?: AbortSignal,
) {
  let picked = await pdf.getPage(1);
  const limit = Math.min(MAX_SCAN_PAGES, pdf.numPages);
  for (let n = 1; n <= limit; n++) {
    if (signal?.aborted) return null;
    const each = n === 1 ? picked : await pdf.getPage(n);
    const { items } = await each.getTextContent();
    if (signal?.aborted) return null;
    const { width: pageWidth, height } = each.getViewport({ scale: 1 });
    const cutoff = height - pageWidth * CARD_TOP_RATIO;
    let chars = 0;
    for (const item of items) {
      if ("str" in item && Array.isArray(item.transform) && Number(item.transform[5]) > cutoff) {
        chars += item.str.trim().length;
        if (chars >= MIN_VISIBLE_CHARS) {
          picked = each;
          return picked;
        }
      }
    }
  }
  return picked;
}

/**
 * Serial, cancellable, memory-only LRU cache for PDF card first-page pictures.
 * Draws one visible card at a time, stops immediately if a card scrolls away, re-draws when the
 * Document's contentHash changes, keeps at most `maxEntries` URLs in memory, and revokes every
 * dropped URL. Never writes to disk and never surfaces errors.
 */
export function createFirstPagePictureQueue(
  deps: FirstPagePictureDeps,
  maxEntries = MAX_CACHED_PICTURES,
) {
  const cache = new Map<string, CacheEntry>();
  const queue: QueuedJob[] = [];
  let running = false;

  const revokeEntry = (key: string) => {
    const existing = cache.get(key);
    cache.delete(key);
    if (existing?.url) deps.revokeObjectURL(existing.url);
  };

  const evictStaleHash = (documentId: string, currentKey: string) => {
    const prefix = `${documentId}:`;
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix) && key !== currentKey) revokeEntry(key);
    }
  };

  const store = (key: string, documentId: string, url: string | null) => {
    evictStaleHash(documentId, key);
    if (cache.has(key)) revokeEntry(key);
    cache.set(key, { url });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      revokeEntry(oldest);
    }
  };

  const drawOne = async (job: QueuedJob): Promise<string | null> => {
    if (job.signal?.aborted) return null;
    const cached = cache.get(job.key);
    if (cached !== undefined) {
      cache.delete(job.key);
      cache.set(job.key, cached);
      return cached.url;
    }
    let task: PDFDocumentLoadingTask | null = null;
    const destroyTask = () => {
      if (!task) return;
      const toClose = task;
      task = null;
      void toClose.destroy().catch(() => {});
    };
    job.signal?.addEventListener("abort", destroyTask, { once: true });
    try {
      const pdfjs = await raceAbort(deps.loadPdfJs(), job.signal);
      if (pdfjs === ABORTED || job.signal?.aborted) return null;
      task = deps.openPdf(pdfjs, job.documentId, documentPreviewUrl(job.documentId));
      const pdf = await raceAbort(task.promise, job.signal);
      if (pdf === ABORTED || job.signal?.aborted) return null;
      const page = await raceAbort(pickPreviewPage(pdf, job.signal), job.signal);
      if (page === ABORTED || !page || job.signal?.aborted) return null;
      const renderPromise = deps.renderPage(page, job.width, job.signal);
      const url = await raceAbort(renderPromise, job.signal);
      if (url === ABORTED || job.signal?.aborted) {
        if (url !== ABORTED && url) deps.revokeObjectURL(url);
        else {
          void renderPromise.then(
            (lateUrl) => {
              if (lateUrl) deps.revokeObjectURL(lateUrl);
            },
            () => {},
          );
        }
        return null;
      }
      store(job.key, job.documentId, url);
      return url;
    } catch (error) {
      const locked =
        (error instanceof Error &&
          (error.name === "PasswordException" || /PasswordException/i.test(error.message))) ||
        /PasswordException/i.test(String(error));
      if (!job.signal?.aborted && locked) store(job.key, job.documentId, null);
      return null;
    } finally {
      job.signal?.removeEventListener("abort", destroyTask);
      destroyTask();
    }
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const job = queue.shift();
        if (!job) continue;
        if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
        if (job.signal?.aborted) {
          job.resolve(null);
          continue;
        }
        const url = await drawOne(job);
        job.resolve(url);
      }
    } finally {
      running = false;
      if (queue.length > 0) void pump();
    }
  };

  return {
    peek(documentId: string, contentHash: string): string | null | undefined {
      const key = `${documentId}:${contentHash}`;
      const entry = cache.get(key);
      if (!entry) return undefined;
      cache.delete(key);
      cache.set(key, entry);
      return entry.url;
    },

    request(
      documentId: string,
      contentHash: string,
      width: number,
      signal?: AbortSignal,
    ): Promise<string | null> {
      if (signal?.aborted) return Promise.resolve(null);
      const key = `${documentId}:${contentHash}`;
      const existing = cache.get(key);
      if (existing !== undefined) {
        cache.delete(key);
        cache.set(key, existing);
        return Promise.resolve(existing.url);
      }
      return new Promise((resolve) => {
        const job: QueuedJob = { key, documentId, width, signal, resolve };
        if (signal) {
          const onAbort = () => {
            const index = queue.indexOf(job);
            if (index >= 0) {
              queue.splice(index, 1);
              resolve(null);
            }
          };
          job.onAbort = onAbort;
          signal.addEventListener("abort", onAbort, { once: true });
        }
        queue.push(job);
        void pump();
      });
    },

    clear(): void {
      for (const key of [...cache.keys()]) revokeEntry(key);
      for (const job of queue.splice(0)) {
        if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
        job.resolve(null);
      }
    },

    size(): number {
      return cache.size;
    },
  };
}

const sharedQueue = createFirstPagePictureQueue({
  loadPdfJs,
  openPdf: (pdfjs, documentId, url) => openPdf(pdfjs, documentId, url),
  renderPage: renderPdfPageToUrl,
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
});

export function peekFirstPagePicture(
  documentId: string,
  contentHash: string,
): string | null | undefined {
  return sharedQueue.peek(documentId, contentHash);
}

export function firstPagePicture(
  documentId: string,
  contentHash: string,
  width: number,
  signal?: AbortSignal,
): Promise<string | null> {
  return sharedQueue.request(documentId, contentHash, width, signal);
}
