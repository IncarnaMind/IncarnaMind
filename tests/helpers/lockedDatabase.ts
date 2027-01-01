import { spawn } from "node:child_process";
import { once } from "node:events";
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
  return () => Math.max(longest, performance.now() - last);
}

/** Has another process hold the database locked for `ms`; resolves once it does. */
export async function lockFor(file: string, ms: number): Promise<void> {
  const holder = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 10000");
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("held");
    setTimeout(() => db.close(), ${ms});
  `;
  const child = spawn(process.execPath, ["-e", holder, file], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  onTestFinished(() => {
    child.kill();
  });
  await once(child.stdout, "data");
}
