import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { buildId } from "../../scripts/buildId";
import type { buildIdentity } from "../../src/main/buildIdentity";
import { bundle } from "../helpers/bundle";

const VERSION = "0.1.0-alpha.8";

/** A folder of its own, and a main-process folder in it holding one file. */
async function folders() {
  const folder = await mkdtemp(join(tmpdir(), "build-identity-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const main = join(folder, "main");
  await mkdir(main);
  await writeFile(join(main, "index.js"), "the code as built");
  return { folder, main };
}

/** The identity as a build told `id` gives it (#3986). */
async function builtWith(folder: string, id: string): Promise<typeof buildIdentity> {
  const file = join(folder, `identity-${id}.mjs`);
  await writeFile(
    file,
    await bundle("src/main/buildIdentity.ts", { __BUILD_ID__: JSON.stringify(id) }),
  );
  const built: { buildIdentity: typeof buildIdentity } = await import(pathToFileURL(file).href);
  return built.buildIdentity;
}

describe("A build's identity, what Home's kept answers stand for (#3986)", () => {
  // protects=two builds of one version, released or run from their folder, never share what Home kept; fails_when=a packaged build is known by its version alone
  test("is another for each build of one version, released or not", async () => {
    const { folder, main } = await folders();
    const morning = await builtWith(folder, "1a2b3c4.20261201T090000Z");
    const evening = await builtWith(folder, "1a2b3c4.20261201T180000Z");

    expect(morning(VERSION, true, main)).not.toBe(VERSION);
    expect(morning(VERSION, true, main)).toBe(`${VERSION}+1a2b3c4.20261201T090000Z`);
    expect(morning(VERSION, true, main)).not.toBe(evening(VERSION, true, main));
    expect(morning(VERSION, false, main)).not.toBe(evening(VERSION, false, main));
  });

  // protects=a build run from its folder and built again in place, as dev --watch does, keeps no answer of the code before; fails_when=only the build's time tells builds apart
  test("run from its folder, is another once its code is built again there", async () => {
    const { folder, main } = await folders();
    const identity = await builtWith(folder, "1a2b3c4.20261201T090000Z");
    const before = identity(VERSION, false, main);

    await writeFile(join(main, "index.js"), "the code as built again, changed");
    expect(identity(VERSION, false, main)).not.toBe(before);
  });

  // protects=what a build is told of itself is a commit and a time, never a path or anything else of the machine; fails_when=the build id holds more than those
  test("holds the build's commit and time, and the time alone without git", async () => {
    const at = new Date("2026-12-01T10:15:00.123Z");
    expect(buildId(fileURLToPath(new URL("../..", import.meta.url)), at)).toMatch(
      /^([0-9a-f]{4,40}\.)?20261201T101500Z$/,
    );

    const { folder } = await folders();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());
    expect(buildId(folder, at)).toBe("20261201T101500Z");
    expect(warned).toHaveBeenCalledOnce();
  });
});
