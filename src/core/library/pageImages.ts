import type { DrawnPage } from "../../shared/citedPage";
import startWorker from "./pageImageWorker?nodeWorker";

/** A Citation's cited pages of a PDF, drawn as one picture to save (#133), on a disposable worker thread, off Electron's main thread, within a minute; cancellable. */
export function documentCitedPages(
  file: string,
  contentHash: string,
  pages: readonly number[],
  signal: AbortSignal,
  password?: string,
): Promise<DrawnPage> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = startWorker({
      name: "incarnamind-page-images",
      workerData: {
        file,
        contentHash,
        pages: [...pages],
        ...(password !== undefined && { password }),
      },
    });
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      void worker.terminate();
    };
    const abort = () => {
      stop();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error("Drawing the cited PDF pages took too long."));
    }, 60_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", (result: { page?: DrawnPage; error?: string; code?: string }) => {
      stop();
      if (result.error || !result.page) {
        const err = new Error(result.error ?? "The worker gave nothing back.");
        reject(result.code ? Object.assign(err, { code: result.code }) : err);
      } else resolve(result.page);
    });
    worker.once("error", (error) => {
      stop();
      reject(error);
    });
    worker.once("exit", () => {
      stop();
      reject(new Error("PDF page worker stopped."));
    });
  });
}
