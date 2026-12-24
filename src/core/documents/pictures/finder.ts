import { closeWorkerThread } from "../../workerClose";
import type { PicturesRequest, PicturesResponse } from "./filePicturesWorker";
import startPictureWorker from "./filePicturesWorker?nodeWorker";

/** As the reading worker's (see ../readingWorker): past it the worker alone stops. */
const WORKER_MEMORY_MB = 2048;

/** A worker thread that finds the pictures of one file after another. */
export function startPictureFinder() {
  const thread = startPictureWorker({
    name: "incarnamind-pictures",
    resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
  });
  let lost: Error | null = null;
  let waiting: { resolve(response: PicturesResponse): void; reject(error: Error): void } | null =
    null;
  const lose = (error: Error) => {
    lost ??= error;
    waiting?.reject(lost);
    waiting = null;
  };
  thread.on("message", (response: PicturesResponse) => {
    const asked = waiting;
    waiting = null;
    asked?.resolve(response);
  });
  thread.on("error", lose);
  thread.on("exit", (code) => lose(new Error(`The picture worker stopped (exit code ${code}).`)));
  const post = (message: PicturesRequest) => thread.postMessage(message);
  return {
    open: (file: Extract<PicturesRequest, { open: unknown }>["open"]) => post({ open: file }),
    /** The next of the file opened last, one call at a time. Rejects once the worker stopped. */
    next: () =>
      new Promise<PicturesResponse>((resolve, reject) => {
        if (lost) {
          reject(lost);
          return;
        }
        waiting = { resolve, reject };
        post({ next: true });
      }),
    close: () => closeWorkerThread(thread),
  };
}

export type PictureFinder = ReturnType<typeof startPictureFinder>;
