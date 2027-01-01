import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "@playwright/test";
import { createDataFolder, removeDataFolder } from "../app";
import { runTypingDuringCheckStress } from "./typingDuringCheck";

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
  bin = join(home, "bin");
  scenarioDir = join(home, "scenarios");
  await mkdir(bin, { recursive: true });
  await mkdir(scenarioDir, { recursive: true });
});

test.afterEach(async () => {
  await Promise.all([
    removeDataFolder(dataDir),
    removeDataFolder(sources),
    rm(home, { recursive: true, force: true }),
  ]);
});

// protects=typing in a 500-sentence Note with Citations stays responsive while Check runs on that Note, in another Note during Check, and while AI streams into that Note; fails_when=Check or AI writing stalls per-key latency beyond the target
test("T1 — Typing in a 500-sentence Note stays responsive during Check and AI writing", async () => {
  test.setTimeout(360_000);
  await runTypingDuringCheckStress({ dataDir, sources, home, bin, scenarioDir });
});
