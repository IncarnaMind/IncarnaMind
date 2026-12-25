import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { buildPdf } from "./pdf";

const SCANS = join(import.meta.dirname, "../fixtures/scans");
export const picture = readFileSync(join(SCANS, "en-clean.jpg"));
const set = JSON.parse(readFileSync(join(SCANS, "set.json"), "utf8")) as {
  pages: { id: string; lines: string[] }[];
};
const lines = set.pages.find((page) => page.id === "en-clean")?.lines ?? [];

/** The model, slowed: no page is read until `release`. It counts the pages it was asked for. */
export function slowRecognizer() {
  const fake = createFakeTextRecognizer({
    script: { pages: { 1: { lines }, 2: { lines } } },
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked = { pages: 0 };
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    async read(page, number) {
      asked.pages++;
      await released;
      return fake.read(page, number);
    },
    readFile: (file, number) => fake.readFile(file, number),
    close: () => fake.close(),
  };
  return { recognizer, release, asked };
}

export const scanPdf = () => buildPdf([{ scan: picture }, { scan: picture }]);
