import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "@playwright/test";
import { createDataFolder } from "./app";

test("probe mkdir", async () => {
  const a = await createDataFolder();
  const b = await mkdtemp(join(tmpdir(), "probe-"));
  for (const base of [a, b]) {
    const target = join(base, "Kept decks", "doc-id", "kept.pptx");
    const made = await mkdir(dirname(target), { recursive: true });
    const walk: string[] = [];
    for (let folder = dirname(target); folder !== dirname(folder) && walk.length < 20; folder = dirname(folder)) walk.push(folder);
    console.log(`PROBE ${JSON.stringify({ base, tmp: tmpdir(), target, made, dirnameMade: made && dirname(made), walk, node: process.version })}`);
  }
});
