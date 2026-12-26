import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

const failure = vi.hoisted(() => ({ finalRename: false, link: false, copy: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync(from: Parameters<typeof fs.linkSync>[0], to: Parameters<typeof fs.linkSync>[1]) {
      if (failure.link) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      return fs.linkSync(from, to);
    },
    copyFileSync(
      from: Parameters<typeof fs.copyFileSync>[0],
      to: Parameters<typeof fs.copyFileSync>[1],
      ...options: Parameters<typeof fs.copyFileSync> extends [unknown, unknown, ...infer Rest]
        ? Rest
        : never
    ) {
      if (failure.copy && String(to).includes("SKILL.md")) {
        fs.writeFileSync(to, "partial");
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      }
      return fs.copyFileSync(from, to, ...options);
    },
    renameSync(from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) {
      if (failure.finalRename && String(from).endsWith("incarnamind.db.restored")) {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
      return fs.renameSync(from, to);
    },
  };
});

import { DATABASE_FILE } from "../../src/core";
import { assertLibraryThere, restoreLibraryCopy } from "../../src/main/libraryAside";
import { COPIES_FOLDER, libraryCopiesIn, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { migrateOffThread } from "../../src/main/storageStart";
import { createTempDataFolder, startCore } from "../helpers/core";

test.each(["restart", "press again"])(
  "a restore cut off at the final rename finishes on %s",
  async (how) => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.createMind({ title: "First Note" });
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy");
    await core.createMind({ title: "Later Note" });
    await core.close();
    failure.finalRename = true;
    try {
      expect(() => restoreLibraryCopy(dataDir, copy)).toThrow("ENOSPC");
    } finally {
      failure.finalRename = false;
    }
    const asideName = readdirSync(dataDir).find((name) => name.startsWith("Old data"));
    if (!asideName) throw new Error("No Old data");
    const aside = join(dataDir, asideName);
    expect(existsSync(join(aside, DATABASE_FILE))).toBe(true);
    const original = startCore(aside);
    try {
      expect((await original.listMinds()).map((note) => note.title)).toContain("Later Note");
    } finally {
      await original.close();
    }
    if (how === "restart")
      await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
    else expect(restoreLibraryCopy(dataDir, { id: "not-the-copy.db" })).toBe(aside);
    expect(readdirSync(dataDir).filter((name) => name.startsWith("Old data"))).toHaveLength(1);
    expect(() => assertLibraryThere(dataDir)).not.toThrow();
    const restored = startCore(dataDir);
    try {
      expect((await restored.listMinds()).map((note) => note.title)).toEqual(["First Note"]);
    } finally {
      await restored.close();
    }
  },
);

test("a failed copy of a kept file is completed on the next start", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "First Note" });
  await core.close();
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  const file = join(dataDir, "skills", "user", "SKILL.md");
  mkdirSync(join(dataDir, "skills", "user"), { recursive: true });
  writeFileSync(file, "The User's complete steps");
  failure.link = true;
  failure.copy = true;
  try {
    expect(() => restoreLibraryCopy(dataDir, copy)).toThrow("ENOSPC");
  } finally {
    failure.link = false;
    failure.copy = false;
  }
  await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
  const aside = readdirSync(dataDir).find((name) => name.startsWith("Old data"));
  if (!aside) throw new Error("No Old data.");
  expect(readFileSync(join(dataDir, aside, "skills", "user", "SKILL.md"), "utf8")).toBe(
    "The User's complete steps",
  );
});

test.each(["prepared", "flushed", "marked", "linked", "main", "shm", "wal", "installed"])(
  "recovers a restore interrupted at %s",
  async (phase) => {
    const source = await createTempDataFolder();
    const first = startCore(source);
    await first.createMind({ title: "Older Note" });
    await first.close();
    expect(makeLibraryCopy(source).outcome).toBe("made");
    const [copy] = libraryCopiesIn(source);
    if (!copy) throw new Error("No copy.");
    const open = startCore(source);
    await open.createMind({ title: "Later Note" });
    const database = join(source, DATABASE_FILE);
    expect(statSync(`${database}-wal`).size).toBeGreaterThan(0);
    const dataDir = await createTempDataFolder();
    mkdirSync(join(dataDir, COPIES_FOLDER));
    mkdirSync(join(dataDir, "skills", "test"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "test", "SKILL.md"), "The User's steps");
    for (const ending of ["", "-wal", "-shm"]) {
      if (existsSync(`${database}${ending}`))
        copyFileSync(`${database}${ending}`, join(dataDir, `${DATABASE_FILE}${ending}`));
    }
    copyFileSync(join(source, COPIES_FOLDER, copy.id), join(dataDir, COPIES_FOLDER, copy.id));
    await open.close();
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "./scripts/tsResolve.mjs",
        "tests/helpers/libraryRestoreCrash.mjs",
        dataDir,
        copy.id,
        phase,
      ],
      { cwd: process.cwd(), timeout: 30_000, encoding: "utf8" },
    );
    expect(child.signal, child.stderr).toBe("SIGKILL");
    await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
    const restored = startCore(dataDir);
    try {
      const titles = (await restored.listMinds()).map((mind) => mind.title).sort();
      expect(titles).toEqual(
        phase === "prepared" || phase === "flushed" ? ["Later Note", "Older Note"] : ["Older Note"],
      );
    } finally {
      await restored.close();
    }
    if (phase !== "prepared" && phase !== "flushed") {
      const folders = readdirSync(dataDir).filter((name) => name.startsWith("Old data"));
      expect(folders).toHaveLength(1);
      const aside = join(dataDir, folders[0] ?? "");
      expect(existsSync(join(aside, `${DATABASE_FILE}-wal`))).toBe(true);
      const old = startCore(aside);
      try {
        expect((await old.listMinds()).map((mind) => mind.title)).toContain("Later Note");
      } finally {
        await old.close();
      }
    }
  },
  30_000,
);
