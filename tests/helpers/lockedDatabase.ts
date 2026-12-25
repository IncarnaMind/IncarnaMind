import { DatabaseSync } from "node:sqlite";
import { onTestFinished } from "vitest";

/** Holds the database locked, as another program does, until the answer is called. */
export function lock(file: string): () => void {
  const other = new DatabaseSync(file);
  onTestFinished(() => {
    if (other.isOpen) other.close();
  });
  other.exec("BEGIN IMMEDIATE");
  return () => other.close();
}

/** The longest the app has given nothing else a turn, in milliseconds. */
export function standing(): () => number {
  let last = performance.now();
  let longest = 0;
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 20);
  onTestFinished(() => clearInterval(beat));
  return () => longest;
}
