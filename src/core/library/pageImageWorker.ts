import { parentPort, workerData } from "node:worker_threads";
import { drawPdfPages } from "./pdfImages";

const { file, contentHash, pages, password } = workerData as {
  file: string;
  contentHash: string;
  /** A Citation's pages to draw (#133). */
  pages: number[];
  /** What opens a locked PDF (#763). */
  password?: string;
};
void drawPdfPages(file, contentHash, pages, password).then(
  (page) => parentPort?.postMessage({ page }),
  (error) =>
    parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) }),
);
