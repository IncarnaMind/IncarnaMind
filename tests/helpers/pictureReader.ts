/** The text reader's stand-in for the pictures in files (#5038): counted, and slowed or held back. */
import { vi } from "vitest";
import type { TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer, type FakeScanLine } from "../../src/core/documents/scan/fake";
import { NO_MODEL_FILES } from "./core";

/** Reads `lines` on every picture, once `held` resolves. */
export function pictureReader(
  lines: readonly FakeScanLine[],
  { held = async () => {} }: { held?: () => Promise<void> } = {},
) {
  const pages = Object.fromEntries(
    Array.from({ length: 12 }, (_, page) => [String(page + 1), { lines: [...lines] }]),
  );
  const fake = createFakeTextRecognizer({ script: { pages } });
  const load = vi.fn(fake.load);
  const asked = vi.fn();
  const recognizer: TextRecognizer = {
    load,
    async read(picture, page) {
      asked(page);
      await held();
      return fake.read(picture, page);
    },
    async readFile(file, page) {
      asked(page);
      await held();
      return fake.readFile(file, page);
    },
    close: () => fake.close(),
  };
  return {
    adapters: { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    load,
    asked,
  };
}
