import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  helpersOn,
  killCopies,
  listedCopies,
  namesDataFolder,
  waitForHelpersToEnd,
} from "../../e2e/lifecycle";

const children: ChildProcess[] = [];
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const gone = once(child, "exit");
    child.kill("SIGKILL");
    await gone;
  }
});

async function start(tag: string): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ["-e", 'process.stdout.write("ready"); process.stdin.resume()', "--", tag],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  children.push(child);
  if (!child.stdout) throw new Error("The process inventory control has no stdout.");
  await once(child.stdout, "data");
  return child;
}

test("inventory and cleanup affect only the tagged run, preserving another live process", async () => {
  const tag = `--incarnamind-smoke-copy=${randomUUID()}`;
  const otherTag = `--incarnamind-smoke-copy=${randomUUID()}`;
  const first = await start(tag);
  const other = await start(otherTag);
  const similar = await start(`${tag}-other`);
  expect(listedCopies(tag, process.execPath).map(({ pid }) => pid)).toEqual([first.pid]);
  expect(listedCopies(otherTag, process.execPath).map(({ pid }) => pid)).toEqual([other.pid]);
  const gone = once(first, "exit");
  killCopies(tag, process.execPath);
  await gone;
  expect(listedCopies(tag, process.execPath)).toEqual([]);
  expect(other.kill(0)).toBe(true);
  expect(similar.kill(0)).toBe(true);
  expect(listedCopies(otherTag, process.execPath).map(({ pid }) => pid)).toEqual([other.pid]);
});

test("an absent or multiword tag cannot select processes for cleanup", () => {
  expect(() => killCopies("", process.execPath)).toThrow("one nonempty argument");
  expect(() => killCopies("two arguments", process.execPath)).toThrow("one nonempty argument");
});

/** A data folder whose path has a space, as a Windows account name or a contributor's TMPDIR gives. */
function spacedDataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "incarnamind helpers "));
  folders.push(folder);
  return join(folder, "data");
}

test("helpers on a data folder whose path has a space are found until they end", async () => {
  const data = spacedDataFolder();
  const helper = await start(`--user-data-dir=${data}`);
  const other = await start(`--user-data-dir=${data}-other`);
  expect(helpersOn(data, process.execPath)).toEqual([
    { pid: helper.pid, args: expect.stringContaining(`--user-data-dir=${data}`) },
  ]);
  const gone = once(helper, "exit");
  helper.kill("SIGKILL");
  await gone;
  expect(helpersOn(data, process.execPath)).toEqual([]);
  expect(other.kill(0)).toBe(true);
});

test("a helper that outlives the wait fails naming its pid and command", async () => {
  const data = spacedDataFolder();
  const helper = await start(`--user-data-dir=${data}`);
  await expect(
    waitForHelpersToEnd(data, { timeout: 300, executable: process.execPath }),
  ).rejects.toThrow(new RegExp(`^${helper.pid} .+--user-data-dir=`, "m"));
});

test("a data folder is matched as Windows prints a path with a space", () => {
  const data = "C:\\Users\\Ada Lovelace\\AppData\\Local\\Temp\\incarnamind-data";
  const app = "C:\\app\\IncarnaMind.exe";
  expect(namesDataFolder(`${app} "--user-data-dir=${data}" --remote-debugging-port=0`, data)).toBe(
    true,
  );
  expect(
    namesDataFolder(`${app} --type=gpu-process --user-data-dir="${data}" --lang=en`, data),
  ).toBe(true);
  expect(namesDataFolder(`${app} --type=renderer --user-data-dir="${data}-other"`, data)).toBe(
    false,
  );
  expect(namesDataFolder(`${app} --type=renderer "--user-data-dir=${data}2"`, data)).toBe(false);
});
