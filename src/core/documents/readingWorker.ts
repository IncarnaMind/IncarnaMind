import startDocumentWorker from "./worker?nodeWorker";

/**
 * The most memory a reading worker's objects may take. Past it the worker alone stops and its file
 * fails; with no limit of its own, running out closes the app. A 300 MB text file reads within it.
 */
const WORKER_MEMORY_MB = 2048;

/** A worker thread that reads files for the processor. */
export const startReadingWorker = () =>
  startDocumentWorker({
    name: "incarnamind-documents",
    resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
  });
