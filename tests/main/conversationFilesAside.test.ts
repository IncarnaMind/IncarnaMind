import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UnverifiedConversationFolderError } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import {
  type AsideBin,
  createAsideBin,
  foldersToMoveAside,
  REMOVING_DIR,
} from "../../src/main/conversationFilesAside";

const MANIFEST = ".incarnamind-library-manifest.json";
const made: string[] = [];
const held: ChildProcess[] = [];

afterEach(async () => {
  for (const child of held.splice(0)) child.kill();
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A bin whose deletions wait until `release`, as an app that quits before them would leave. */
function heldBin() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bin = createAsideBin({
    remove: async (path) => {
      await gate;
      await rm(path, { recursive: true, force: true });
    },
  });
  return { bin, release };
}

const GAMMA = ["Gamma/One.txt", "Gamma/Two.txt", "Gamma/Deep/Three.txt"];

async function laidOut(aside: AsideBin) {
  const root = await mkdtemp(join(tmpdir(), "incarnamind-aside-"));
  made.push(root);
  const folder = join(root, "conversation");
  await mkdir(folder);
  const store = createConversationFilesStore({
    folderOf: () => folder,
    conversationsRoot: () => root,
    stateFile: join(root, "state.json"),
    aside,
  });
  const item = (relPath: string) => ({
    relPath,
    contentKey: relPath,
    readContent: () => `text of ${relPath}`,
  });
  await store.sync("c1", ["Alpha/Kept.txt", ...GAMMA].map(item), "index before");
  return { store, root, folder, library: join(folder, "library") };
}

const binOf = (root: string) => join(root, REMOVING_DIR);
const waitFor = async (done: () => Promise<boolean>) => {
  for (let at = Date.now(); !(await done()); ) {
    if (Date.now() - at > 10_000) throw new Error("Still waiting after 10 s");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("which folders go aside whole (#4392)", () => {
  it.each([
    ["a Folder whose copies all go", ["A/1.txt", "A/2.txt"], ["B/1.txt"], ["A"]],
    ["one copy alone, deleted as before", ["A/1.txt"], ["B/1.txt"], []],
    ["a Folder that keeps a copy", ["A/1.txt", "A/2.txt"], ["A/3.txt"], []],
    ["a Folder that keeps its listing", ["A/1.txt", "A/2.txt"], ["A/INDEX.txt"], []],
    ["the outermost Folder only", ["A/B/1.txt", "A/B/2.txt", "A/3.txt"], [], ["A"]],
    ["an inner Folder when the outer keeps", ["A/B/1.txt", "A/B/2.txt"], ["A/3.txt"], ["A/B"]],
    ["a kept copy spelled in another case", ["Work/1.txt", "Work/2.txt"], ["WORK/3.txt"], []],
  ])("%s", (_, gone, kept, moved) => {
    expect(foldersToMoveAside(gone, kept)).toEqual(moved);
  });
});

describe("moving copies aside (#4392)", () => {
  it("takes a Folder out of reach in one rename before its deletion ends", async () => {
    const { bin, release } = heldBin();
    const { store, root, folder, library } = await laidOut(bin);
    const kept = await lstat(join(library, "Alpha", "Kept.txt"), { bigint: true });

    await store.remove?.("c1", GAMMA, [], () => "index after", "library");

    expect(existsSync(join(library, "Gamma"))).toBe(false);
    expect(await readdir(binOf(root))).toHaveLength(1);
    const keptNow = await lstat(join(library, "Alpha", "Kept.txt"), { bigint: true });
    expect([keptNow.ino, keptNow.mtimeNs]).toEqual([kept.ino, kept.mtimeNs]);
    expect(await readFile(join(library, "Alpha", "Kept.txt"), "utf8")).toBe(
      "text of Alpha/Kept.txt",
    );
    expect(await readFile(join(library, "INDEX.txt"), "utf8")).toBe("index after");
    const record = JSON.parse(await readFile(join(folder, MANIFEST), "utf8"));
    expect(Object.keys(record.files)).toEqual(["Alpha/Kept.txt"]);

    release();
    await bin.settled();
    expect(await readdir(binOf(root))).toEqual([]);
  });

  it("finishes at the next start what a quit left moved aside", async () => {
    const { bin } = heldBin();
    const { store, root } = await laidOut(bin);
    await store.remove?.("c1", GAMMA, [], () => "index after", "library");
    await store.clear("c1");
    expect(await readdir(binOf(root))).toHaveLength(2);

    const next = createConversationFilesStore({
      folderOf: () => join(root, "conversation"),
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
    });
    await next.evict?.({ nowMs: Date.now(), idleMs: 60 * 60_000 });
    await waitFor(async () => (await readdir(binOf(root))).length === 0);
  });

  it("clearing and sweeping everything leave what waits in the bin to it", async () => {
    const { bin, release } = heldBin();
    const { root } = await laidOut(bin);
    const warned: string[] = [];
    const store = createConversationFilesStore({
      folderOf: () => join(root, "conversation"),
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
      aside: bin,
      log: { info: () => undefined, warn: (event) => warned.push(event), error: () => undefined },
    });
    await store.remove?.("c1", GAMMA, [], () => "index after", "library");
    const waiting = await readdir(binOf(root));

    await store.evict?.({ nowMs: Date.now(), idleMs: 60 * 60_000 });
    await store.clearAll();

    expect(await readdir(binOf(root))).toEqual(expect.arrayContaining(waiting));
    expect(warned).toEqual([]);
    release();
    await bin.settled();
    expect(await readdir(binOf(root))).toEqual([]);
  });

  it("revoking the program takes the whole library aside", async () => {
    const { bin, release } = heldBin();
    const { store, root, folder } = await laidOut(bin);

    await store.clear("c1");

    expect(existsSync(join(folder, "library"))).toBe(false);
    expect(existsSync(join(folder, MANIFEST))).toBe(false);
    expect(await readdir(binOf(root))).toHaveLength(1);
    release();
    await bin.settled();
    expect(await readdir(binOf(root))).toEqual([]);
  });

  it("never moves into, nor empties, a link put where the bin goes", async () => {
    const bin = createAsideBin();
    const { store, root, library } = await laidOut(bin);
    const elsewhere = await mkdtemp(join(tmpdir(), "incarnamind-elsewhere-"));
    made.push(elsewhere);
    await writeFile(join(elsewhere, "keep.txt"), "the User's own file");
    await symlink(elsewhere, binOf(root), "junction");

    await store.remove?.("c1", GAMMA, [], () => "index after", "library");
    await bin.finish(root);

    expect(existsSync(join(library, "Gamma"))).toBe(false);
    expect(await readdir(elsewhere)).toEqual(["keep.txt"]);
    expect(await readFile(join(elsewhere, "keep.txt"), "utf8")).toBe("the User's own file");
  });

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "tells the User where copies it cannot delete stay, and removes them once it can",
    async () => {
      const refuses: AsideBin = {
        moveAside: async () => false,
        finish: async () => undefined,
        settled: async () => undefined,
      };
      const { store, folder, library } = await laidOut(refuses);
      const gamma = join(library, "Gamma");
      await chmod(gamma, 0o500);
      try {
        await expect(
          store.remove?.("c1", GAMMA, [], () => "index after", "library"),
        ).rejects.toThrow();
        const cleared = await store.clear("c1").then(
          () => null,
          (error: unknown) => error,
        );
        expect(cleared).toBeInstanceOf(UnverifiedConversationFolderError);
        expect((cleared as UnverifiedConversationFolderError).folderPath).toBe(folder);
        expect(existsSync(join(gamma, "One.txt"))).toBe(true);
      } finally {
        await chmod(gamma, 0o700);
      }
      await store.clear("c1");
      expect(existsSync(join(gamma, "One.txt"))).toBe(false);
    },
  );

  it.runIf(process.platform === "win32")(
    "tells the User where a copy a program holds open stays",
    async () => {
      const bin = createAsideBin();
      const { store, folder, library } = await laidOut(bin);
      const open = join(library, "Gamma", "One.txt");
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `$f = [System.IO.File]::Open('${open}', 'Open', 'Read', 'None'); Write-Output held; Start-Sleep -Seconds 120`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      held.push(child);
      await new Promise<void>((resolve) => child.stdout?.once("data", () => resolve()));

      await expect(
        store.remove?.("c1", GAMMA, [], () => "index after", "library"),
      ).rejects.toThrow();
      const cleared = await store.clear("c1").then(
        () => null,
        (error: unknown) => error,
      );

      const stays = existsSync(open);
      console.info(
        `held open: copy ${stays ? "stays" : "gone"}, others ${GAMMA.filter((rel) =>
          existsSync(join(library, ...rel.split("/"))),
        ).join(", ")}`,
      );
      if (stays) {
        expect(cleared).toBeInstanceOf(UnverifiedConversationFolderError);
        expect((cleared as UnverifiedConversationFolderError).folderPath).toBe(folder);
      }
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
      await store.clear("c1");
      expect(existsSync(open)).toBe(false);
      await bin.settled();
    },
  );
});
