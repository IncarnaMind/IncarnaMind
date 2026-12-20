import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { removeLeftoverPython, scheduleLeftoverPythonCleanup } from "../../src/main/leftoverPython";

const roots: string[] = [];
const DIR_LINK = process.platform === "win32" ? "junction" : "dir";

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "incarnamind-leftover-python-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of roots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function fakeLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe("removeLeftoverPython", () => {
  test("removes only python-<hex> folders under runtimes/, never follows links outside, and keeps siblings", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    const runtimes = join(dataDir, "runtimes");
    const pythonDir = join(runtimes, "python-0123456789abcdef");
    const outsideInner = join(root, "outside-inner");
    const outsideDirect = join(root, "outside-direct");

    await mkdir(join(pythonDir, "files", "python", "bin"), { recursive: true });
    await writeFile(join(pythonDir, "ready.json"), '{"ready":true}');
    await writeFile(join(pythonDir, "files", "python", "bin", "python3"), "binary");

    await mkdir(outsideInner, { recursive: true });
    await writeFile(join(outsideInner, "keep-inner.txt"), "safe inner");
    await symlink(outsideInner, join(pythonDir, "escape-link"), DIR_LINK);

    await mkdir(outsideDirect, { recursive: true });
    await writeFile(join(outsideDirect, "keep-direct.txt"), "safe direct");
    await symlink(outsideDirect, join(runtimes, "python-fedcba9876543210"), DIR_LINK);

    await writeFile(join(runtimes, "sibling.txt"), "keep sibling");
    await mkdir(join(runtimes, "other-runtime"), { recursive: true });
    await writeFile(join(runtimes, "other-runtime", "data.txt"), "keep other");
    await writeFile(join(runtimes, "python-not-hex.txt"), "keep file");
    await writeFile(join(runtimes, "python-deadbeef"), "not a folder");

    const log = fakeLog();
    await removeLeftoverPython(dataDir, log);

    expect(existsSync(pythonDir)).toBe(false);
    expect(await readFile(join(outsideInner, "keep-inner.txt"), "utf8")).toBe("safe inner");
    expect(await readFile(join(outsideDirect, "keep-direct.txt"), "utf8")).toBe("safe direct");
    expect((await lstat(join(runtimes, "python-fedcba9876543210"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(runtimes, "sibling.txt"), "utf8")).toBe("keep sibling");
    expect(await readFile(join(runtimes, "other-runtime", "data.txt"), "utf8")).toBe("keep other");
    expect(await readFile(join(runtimes, "python-not-hex.txt"), "utf8")).toBe("keep file");
    expect(await readFile(join(runtimes, "python-deadbeef"), "utf8")).toBe("not a folder");
    expect(existsSync(runtimes)).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  test("removes runtimes/ itself when removing python-<hex> leaves it empty", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    const runtimes = join(dataDir, "runtimes");
    const pythonDir = join(runtimes, "python-abcdef0123456789");

    await mkdir(join(pythonDir, "matplotlib"), { recursive: true });
    await writeFile(join(pythonDir, "matplotlib", "fontlist.json"), "{}");

    const log = fakeLog();
    await removeLeftoverPython(dataDir, log);

    expect(existsSync(pythonDir)).toBe(false);
    expect(existsSync(runtimes)).toBe(false);
    expect(existsSync(dataDir)).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  test("never follows a runtimes symlink pointing outside the data folder", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    const outsideRuntimes = join(root, "outside-runtimes");
    const outsidePython = join(outsideRuntimes, "python-0123456789abcdef");

    await mkdir(dataDir, { recursive: true });
    await mkdir(outsidePython, { recursive: true });
    await writeFile(join(outsidePython, "keep.txt"), "must stay");
    await symlink(outsideRuntimes, join(dataDir, "runtimes"), DIR_LINK);

    const log = fakeLog();
    await removeLeftoverPython(dataDir, log);

    expect((await lstat(join(dataDir, "runtimes"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(outsidePython, "keep.txt"), "utf8")).toBe("must stay");
    expect(log.warn).not.toHaveBeenCalled();
  });

  test("does nothing and logs nothing when runtimes/ does not exist", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    await mkdir(dataDir, { recursive: true });

    const log = fakeLog();
    await removeLeftoverPython(dataDir, log);

    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "logs the path and error when removal fails without throwing",
    async () => {
      const root = await tempRoot();
      const dataDir = join(root, "data");
      const runtimes = join(dataDir, "runtimes");
      const pythonDir = join(runtimes, "python-0123456789abcdef");
      const locked = join(pythonDir, "locked");

      await mkdir(locked, { recursive: true });
      await writeFile(join(locked, "file.txt"), "cannot remove");
      await chmod(locked, 0o555);
      await chmod(pythonDir, 0o555);

      const log = fakeLog();
      try {
        await expect(removeLeftoverPython(dataDir, log)).resolves.toBeUndefined();
        expect(log.warn).toHaveBeenCalledWith(
          "leftoverPython.removeFailed",
          expect.objectContaining({
            path: pythonDir,
            error: expect.any(String),
          }),
        );
      } finally {
        await chmod(pythonDir, 0o755);
        await chmod(locked, 0o755);
      }
    },
  );

  test("scheduleLeftoverPythonCleanup runs in the background after returning", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    const runtimes = join(dataDir, "runtimes");
    const pythonDir = join(runtimes, "python-1234abcd");

    await mkdir(pythonDir, { recursive: true });
    await writeFile(join(pythonDir, "ready.json"), "{}");

    const log = fakeLog();
    scheduleLeftoverPythonCleanup(dataDir, log);
    // Synchronous return: removal has not blocked the caller.
    expect(existsSync(pythonDir)).toBe(true);

    await vi.waitFor(() => {
      expect(existsSync(runtimes)).toBe(false);
    });
    expect(log.warn).not.toHaveBeenCalled();
  });
});
