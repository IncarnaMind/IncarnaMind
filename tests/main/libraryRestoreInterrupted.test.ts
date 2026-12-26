import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

const failure = vi.hoisted(() => ({
  finalRename: false,
  databaseMove: false,
  meetingMove: false,
  link: false,
  copy: false,
  failAfterInstall: false,
  installed: false,
  failWithdrawal: false,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync(from: Parameters<typeof fs.linkSync>[0], to: Parameters<typeof fs.linkSync>[1]) {
      if (failure.link) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      const result = fs.linkSync(from, to);
      if (
        String(from).endsWith("incarnamind.db.installing") &&
        String(to).endsWith("/incarnamind.db")
      )
        failure.installed = true;
      return result;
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
    fsyncSync(fd: number) {
      if (failure.failAfterInstall && failure.installed)
        throw Object.assign(new Error("EIO: flush failed"), { code: "EIO" });
      return fs.fsyncSync(fd);
    },
    rmSync(path: Parameters<typeof fs.rmSync>[0], options?: Parameters<typeof fs.rmSync>[1]) {
      if (failure.failWithdrawal && failure.installed && String(path).endsWith("/incarnamind.db"))
        throw Object.assign(new Error("EBUSY: withdrawal failed"), { code: "EBUSY" });
      return fs.rmSync(path, options);
    },
    renameSync(from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) {
      if (
        failure.meetingMove &&
        String(from).includes("/Transcripts/") &&
        String(from).endsWith(".json")
      )
        throw Object.assign(new Error("EBUSY: Transcript is busy"), { code: "EBUSY" });
      if (
        failure.databaseMove &&
        String(from).endsWith("/incarnamind.db") &&
        String(to).includes("Old data")
      ) {
        throw Object.assign(new Error("EBUSY: file is busy"), { code: "EBUSY" });
      }
      if (
        failure.failWithdrawal &&
        failure.installed &&
        String(to).endsWith("incarnamind.db.restored")
      )
        throw Object.assign(new Error("EBUSY: withdrawal failed"), { code: "EBUSY" });
      if (
        failure.finalRename &&
        (String(from).endsWith("incarnamind.db.restored") ||
          String(from).endsWith("incarnamind.db.installing"))
      ) {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
      const result = fs.renameSync(from, to);
      if (
        String(from).endsWith("incarnamind.db.installing") &&
        String(to).endsWith("/incarnamind.db")
      )
        failure.installed = true;
      return result;
    },
  };
});

import { DATABASE_FILE } from "../../src/core";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { openDatabase } from "../../src/core/storage";
import {
  cancelLibraryRestore,
  moveLibraryAside,
  RestorePendingError,
  restoreLibraryCopy,
} from "../../src/main/libraryAside";
import {
  COPIES_FOLDER,
  libraryCopiesIn,
  libraryCopyPath,
  makeLibraryCopy,
} from "../../src/main/libraryCopyFiles";
import { migrateOffThread } from "../../src/main/storageStart";
import { createTempDataFolder, startCore } from "../helpers/core";

test.each(["databaseMove", "meetingMove", "finalRename"] as const)(
  "a restore refused at %s leaves the later Meeting and Notes",
  async (phase) => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { audioCapture: createFakeCapture() });
    await core.createMind({ title: "Before copy" });
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    const meeting = await core.createMeeting();
    await core.close();
    const audio = join(dataDir, "meetings", meeting.id, "microphone-0000000000.wav");
    mkdirSync(join(dataDir, "meetings", meeting.id), { recursive: true });
    writeFileSync(audio, "audio");
    const vtt = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    const state = join(dataDir, "Transcripts", `${meeting.id}.json`);
    mkdirSync(join(dataDir, "Transcripts"), { recursive: true });
    writeFileSync(vtt, "WEBVTT\n");
    writeFileSync(state, JSON.stringify({ savedPath: vtt }));
    failure[phase] = true;
    try {
      expect(() => restoreLibraryCopy(dataDir, copy)).toThrow(
        phase === "finalRename" ? "ENOSPC" : "EBUSY",
      );
    } finally {
      failure[phase] = false;
    }
    expect(existsSync(audio)).toBe(true);
    expect(existsSync(vtt)).toBe(true);
    expect(JSON.parse(readFileSync(state, "utf8")).savedPath).toBe(vtt);
    expect(existsSync(join(dataDir, DATABASE_FILE))).toBe(true);
    const asIs = startCore(dataDir);
    await asIs.createMind({ title: "Written after refusal" });
    await asIs.close();
    await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
    const reopened = startCore(dataDir);
    try {
      expect((await reopened.listMinds()).map((note) => note.title)).toContain(
        "Written after refusal",
      );
      expect(existsSync(audio)).toBe(true);
    } finally {
      await reopened.close();
    }
  },
);

test("a refused final install leaves the original Library and withdraws the restore", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "First Note" });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  await core.createMind({ title: "Later Note" });
  await core.close();
  failure.finalRename = true;
  try {
    expect(() => restoreLibraryCopy(dataDir, copy)).toThrow("ENOSPC");
  } finally {
    failure.finalRename = false;
  }
  await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
  const reopened = startCore(dataDir);
  try {
    expect((await reopened.listMinds()).map((note) => note.title).sort()).toEqual([
      "First Note",
      "Later Note",
    ]);
  } finally {
    await reopened.close();
  }
  const asides = readdirSync(dataDir).filter((name) => name.startsWith("Old data"));
  expect(asides.some((name) => existsSync(join(dataDir, name, `${DATABASE_FILE}.restored`)))).toBe(
    false,
  );
});

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  "an install that cannot be withdrawn keeps its marker (missing: %s, no hard links: %s)",
  async (missing, noLinks) => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.createMind({ title: "Before" });
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    await core.createMind({ title: "After" });
    await core.close();
    if (missing) renameSync(join(dataDir, DATABASE_FILE), join(dataDir, "original.db"));
    failure.link = noLinks;
    failure.installed = false;
    failure.failAfterInstall = true;
    failure.failWithdrawal = true;
    try {
      expect(() => restoreLibraryCopy(dataDir, copy)).toThrow("withdrawal failed");
    } finally {
      failure.failAfterInstall = false;
      failure.failWithdrawal = false;
      failure.installed = false;
      failure.link = false;
    }
    const aside = readdirSync(dataDir).find((name) => name.startsWith("Old data"));
    if (!aside) throw new Error("No Old data.");
    expect(existsSync(join(dataDir, aside, `${DATABASE_FILE}.restored`))).toBe(true);
    await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
    const restored = startCore(dataDir);
    try {
      expect((await restored.listMinds()).map((note) => note.title)).toEqual(["Before"]);
    } finally {
      await restored.close();
    }
  },
);

test("a failed copy of a kept file leaves the original on the next start", async () => {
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
  expect(readFileSync(file, "utf8")).toBe("The User's complete steps");
});

test("withdrawal never replaces a Library with newer writes in its WAL", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "Before" });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  await core.close();
  const aside = join(dataDir, "Old data 2026-12-25");
  mkdirSync(aside);
  copyFileSync(libraryCopyPath(dataDir, copy), join(aside, `${DATABASE_FILE}.restored`));
  renameSync(join(dataDir, DATABASE_FILE), join(aside, DATABASE_FILE));
  linkSync(join(aside, `${DATABASE_FILE}.restored`), join(dataDir, DATABASE_FILE));
  const current = openDatabase(join(dataDir, DATABASE_FILE));
  current.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    "newer",
    "Written later",
    "2026-01-01",
    "2026-01-01",
  ]);
  try {
    expect(() => cancelLibraryRestore(dataDir)).toThrow(RestorePendingError);
    expect(current.get("SELECT id FROM minds WHERE title = ?", ["Written later"])).toBeDefined();
    expect(existsSync(join(aside, `${DATABASE_FILE}.restored`))).toBe(true);
    expect(existsSync(join(dataDir, `${DATABASE_FILE}-wal`))).toBe(true);
  } finally {
    current.close();
  }
});

test("Start empty withdraws a pending restore before setting the Library aside", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "Before" });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  await core.createMind({ title: "Later" });
  await core.close();
  const pending = join(dataDir, "Old data 2026-12-25");
  mkdirSync(pending);
  copyFileSync(libraryCopyPath(dataDir, copy), join(pending, `${DATABASE_FILE}.restored`));
  renameSync(join(dataDir, DATABASE_FILE), join(pending, DATABASE_FILE));
  const old = moveLibraryAside(dataDir);
  expect(existsSync(join(pending, `${DATABASE_FILE}.restored`))).toBe(false);
  await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
  const empty = startCore(dataDir);
  try {
    expect(await empty.listMinds()).toEqual([]);
  } finally {
    await empty.close();
  }
  const original = startCore(old);
  try {
    expect((await original.listMinds()).map((note) => note.title).sort()).toEqual([
      "Before",
      "Later",
    ]);
  } finally {
    await original.close();
  }
});

test("a second unfinished restore is kept aside without blocking the first", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "Before" });
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  await core.close();
  const first = join(dataDir, "Old data 2026-12-25");
  const second = join(dataDir, "Old data 2026-12-26");
  mkdirSync(first);
  mkdirSync(second);
  copyFileSync(libraryCopyPath(dataDir, copy), join(first, `${DATABASE_FILE}.restored`));
  copyFileSync(libraryCopyPath(dataDir, copy), join(second, `${DATABASE_FILE}.restored`));
  renameSync(join(dataDir, DATABASE_FILE), join(first, DATABASE_FILE));
  await migrateOffThread(dataDir, { info() {}, warn() {}, error() {} }, () => {});
  expect(existsSync(join(second, `${DATABASE_FILE}.restore-unused`))).toBe(true);
  expect(existsSync(join(second, `${DATABASE_FILE}.restored`))).toBe(false);
  const restored = startCore(dataDir);
  try {
    expect((await restored.listMinds()).map((note) => note.title)).toEqual(["Before"]);
  } finally {
    await restored.close();
  }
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
