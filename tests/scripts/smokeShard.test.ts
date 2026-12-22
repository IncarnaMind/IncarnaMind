import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const SCRIPT = join(__dirname, "..", "..", "scripts", "smoke-shard.mjs");
const EVERY_SPEC = readdirSync(join(__dirname, "..", "..", "e2e"))
  .filter((file) => file.endsWith(".spec.ts"))
  .map((file) => `e2e/${file}`);

/** What CI's plan step writes to $GITHUB_OUTPUT for a pull request with these changed files. */
function planFor(changed: string[] | "all") {
  const result = spawnSync(
    process.execPath,
    changed === "all" ? [SCRIPT, "plan", "--all"] : [SCRIPT, "plan"],
    { encoding: "utf8", input: changed === "all" ? "" : changed.join("\n") },
  );
  expect(result.status, result.stderr).toBe(0);
  const [specs, count, shards] = result.stdout.trim().split("\n");
  expect(specs).toMatch(/^specs=/);
  expect(count).toMatch(/^count=\d+$/);
  expect(shards).toMatch(/^shards=\[/);
  const shardCount = Number(count?.slice("count=".length));
  expect(JSON.parse(shards?.slice("shards=".length) ?? "")).toEqual(
    Array.from({ length: shardCount }, (_, index) => index + 1),
  );
  const named = specs?.slice("specs=".length) ?? "";
  return { specs: named ? named.split(" ") : [], count: shardCount };
}

function shardOf(specs: string[], current: number, total: number): string[] {
  const result = spawnSync(process.execPath, [SCRIPT, String(current), String(total)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, SMOKE_SPECS: specs.join(" ") },
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim().split(" ").filter(Boolean);
}

describe("the smoke specs a pull request runs", () => {
  test("a changed spec runs, on its own shard, and the app code beside it adds none", () => {
    expect(planFor(["e2e/tabNames.spec.ts", "src/renderer/src/App.tsx"])).toEqual({
      specs: ["e2e/tabNames.spec.ts"],
      count: 1,
    });
  });

  test("a change to app code alone, the timing table, the packaged tests or a note runs no spec", () => {
    expect(planFor(["src/core/core.ts", "src/renderer/src/styles.css"])).toEqual({
      specs: [],
      count: 0,
    });
    expect(planFor(["e2e/durations.json", "e2e/packaged/app.ts"])).toEqual({ specs: [], count: 0 });
    expect(planFor(["e2e/demo/README.md", "e2e/audit/README.md"])).toEqual({ specs: [], count: 0 });
  });

  test("a deleted spec runs nothing", () => {
    expect(planFor(["e2e/noSuchSpec.spec.ts"])).toEqual({ specs: [], count: 0 });
  });

  test.each([
    ["a helper", "e2e/app.ts"],
    ["a fixture", "e2e/fixtures/opinions.ts"],
    ["the Playwright config", "playwright.config.ts"],
    ["the dependencies", "package-lock.json"],
    ["the workflow", ".github/workflows/ci.yml"],
  ])("a change to %s runs only the specs the pull request changes", (_, file) => {
    expect(planFor([file])).toEqual({ specs: [], count: 0 });
    expect(planFor([file, "e2e/tabNames.spec.ts"])).toEqual({
      specs: ["e2e/tabNames.spec.ts"],
      count: 1,
    });
  });

  test("a single long spec file over one shard budget gets one shard, never an empty second shard", () => {
    expect(planFor(["e2e/noteQuestions.spec.ts"])).toEqual({
      specs: ["e2e/noteQuestions.spec.ts"],
      count: 1,
    });
    expect(shardOf(["e2e/noteQuestions.spec.ts"], 1, 1)).toEqual(["e2e/noteQuestions.spec.ts"]);
  });

  test("two spec files where one is over a shard budget get two non-empty shards", () => {
    const planned = planFor(["e2e/noteQuestions.spec.ts", "e2e/tabNames.spec.ts"]);
    expect(planned).toEqual({
      specs: ["e2e/noteQuestions.spec.ts", "e2e/tabNames.spec.ts"],
      count: 2,
    });
    const first = shardOf(planned.specs, 1, planned.count);
    const second = shardOf(planned.specs, 2, planned.count);
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    expect([...first, ...second].sort()).toEqual(planned.specs);
  });

  test("the nightly run and a release run every spec in ten shards", () => {
    const { specs, count } = planFor("all");
    expect(specs.sort()).toEqual([...EVERY_SPEC].sort());
    expect(count).toBe(10);
  });
});

describe("the shards", () => {
  test("every spec runs in exactly one of ten non-empty shards", () => {
    const perShard = Array.from({ length: 10 }, (_, index) => shardOf(EVERY_SPEC, index + 1, 10));
    for (const items of perShard) expect(items.length).toBeGreaterThan(0);
    expect(perShard.flat().sort()).toEqual([...EVERY_SPEC].sort());
  });

  test("fewer heavy files than shards still leaves no shard empty", () => {
    const specs = ["e2e/noteQuestions.spec.ts", "e2e/tabNames.spec.ts", "e2e/titleBar.spec.ts"];
    const perShard = [1, 2, 3].map((n) => shardOf(specs, n, 3));
    for (const items of perShard) expect(items.length).toBeGreaterThan(0);
    expect(perShard.flat().sort()).toEqual([...specs].sort());
  });

  // protects=the Windows sweep before a release runs every spec, each once; fails_when=a spec is in no batch or in two, or a batch is empty
  test("the Windows sweep's batches hold every spec once", () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, "batches", "20"], {
      encoding: "utf8",
    });
    expect(status, stderr).toBe(0);
    const batches: { number: number; specs: string }[] = JSON.parse(
      stdout.trim().slice("batches=".length),
    );
    expect(batches.map(({ number }) => number)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    for (const { specs } of batches) expect(specs).not.toBe("");
    expect(batches.flatMap(({ specs }) => specs.split(" ")).sort()).toEqual([...EVERY_SPEC].sort());
  });

  test("a pull request's specs go only to its shards", () => {
    expect(shardOf(["e2e/tabNames.spec.ts", "e2e/titleBar.spec.ts"], 1, 1)).toEqual([
      "e2e/tabNames.spec.ts",
      "e2e/titleBar.spec.ts",
    ]);
  });
});
