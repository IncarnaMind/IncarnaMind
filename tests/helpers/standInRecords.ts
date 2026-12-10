import { readFile } from "node:fs/promises";
import { vi } from "vitest";

/**
 * The top of a stand-in program that records what the host sent it last. The host ends a program
 * with SIGTERM as soon as it has said its last word (a refused permission ask, a Stop) and returns
 * without waiting for it, so a plain `writeFileSync` after that word is cut off before it starts
 * or after it made the file and before it wrote it (#1741). `record` holds that signal off until
 * the file is whole: it writes under another name and moves it into place, and the program ends
 * once it has both the signal and the record.
 */
export const RECORDS_BEFORE_ENDING = `
import { renameSync as moveRecord, writeFileSync as saveRecord } from "node:fs";
let endAsked = false;
let recorded = false;
process.on("SIGTERM", () => {
  endAsked = true;
  if (recorded) process.exit(0);
});
const record = (file, text) => {
  saveRecord(file + ".part", text);
  moveRecord(file + ".part", file);
  recorded = true;
  if (endAsked) process.exit(0);
};
`;

/** What a stand-in recorded after the host's last word: the host returns before it is written. */
export const recordedBy = (file: string): Promise<string> =>
  vi.waitFor(() => readFile(file, "utf8"));
