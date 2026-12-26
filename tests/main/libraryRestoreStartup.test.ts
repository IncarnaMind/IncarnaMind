import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

const ui = vi.hoisted(() => ({
  folder: "",
  code: "EBUSY",
  failUndo: false,
  copy: null as { id: string; madeAt: string; bytes: number; beforeUpdate: boolean } | null,
  error: vi.fn(),
  createCore: vi.fn(() => ({})),
  dialog: vi.fn(async () => ({ response: 1 })),
  quit: vi.fn(),
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => ui.folder,
    getPreferredSystemLanguages: () => ["en"],
    releaseSingleInstanceLock() {},
    relaunch() {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox: ui.dialog, showErrorBox: ui.error },
  shell: { openPath: vi.fn() },
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync(from: Parameters<typeof fs.linkSync>[0], to: Parameters<typeof fs.linkSync>[1]) {
      return fs.linkSync(from, to);
    },
    renameSync(from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) {
      if (
        ui.failUndo &&
        String(from).includes("Old data") &&
        String(from).endsWith("/incarnamind.db") &&
        String(to) === join(ui.folder, "incarnamind.db")
      )
        throw Object.assign(new Error("EBUSY: cannot withdraw"), { code: "EBUSY" });
      if (String(from).endsWith("incarnamind.db.installing"))
        throw Object.assign(new Error(`${ui.code}: restore is refused`), { code: ui.code });
      return fs.renameSync(from, to);
    },
  };
});
vi.mock("../../src/core", async (original) => ({
  ...(await original<typeof import("../../src/core")>()),
  createCore: ui.createCore,
}));
vi.mock("../../src/main/libraryCopyStore", () => ({
  createLibraryCopiesAdapter: () => ({ store: { newestGood: async () => ui.copy } }),
}));
vi.mock("../../src/main/openNoteEditor", () => ({ createOpenNoteEditor: () => ({}) }));
vi.mock("../../src/main/notifications", () => ({ createSystemNotifications: () => ({}) }));
vi.mock("../../src/main/platform", () => ({
  chooseExecutor: async () => ({}),
  createElectronAdapters: async () => ({}),
  systemBrowser: { open: vi.fn() },
}));

import { DATABASE_FILE } from "../../src/core";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { startMainCore } from "../../src/main/coreHostSetup";
import { LibraryGoneError, RestorePendingError } from "../../src/main/libraryAside";
import { libraryCopiesIn, libraryCopyPath, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { askAboutLibrary } from "../../src/main/startupScreen";
import { migrateOffThread, storageFailure } from "../../src/main/storageStart";
import { createTempDataFolder } from "../helpers/core";

const log = { exception: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

test.each(["EBUSY", "ENOSPC"])(
  "a restore refused with %s at startup shows a problem and never opens a blank Library",
  async (code) => {
    ui.code = code;
    ui.createCore.mockClear();
    ui.dialog.mockClear();
    ui.quit.mockClear();
    const dataDir = await createTempDataFolder();
    ui.folder = dataDir;
    const file = join(dataDir, DATABASE_FILE);
    const db = openDatabase(file);
    migrate(db, migrations);
    db.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
      "1",
      "Before",
      "2026-01-01",
      "2026-01-01",
    ]);
    db.close();
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    const aside = join(dataDir, "Old data 2026-12-26");
    mkdirSync(aside);
    copyFileSync(libraryCopyPath(dataDir, copy), join(aside, `${DATABASE_FILE}.restored`));
    renameSync(file, join(aside, DATABASE_FILE));
    const storage = migrateOffThread(dataDir, log, () => {}).then(() => undefined, storageFailure);
    const result = await startMainCore({
      logger: log,
      appEnd: { quit: ui.quit },
      storage,
      appWindows: () => [],
    } as unknown as Parameters<typeof startMainCore>[0]);
    expect(result).toBeNull();
    expect(ui.createCore).not.toHaveBeenCalled();
    expect(ui.quit).toHaveBeenCalledWith("startFailed");
    expect(ui.dialog).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.stringContaining(code === "ENOSPC" ? "The disk is full." : "EBUSY"),
        buttons: ["Relaunch", "Quit", "Save a problem report…"],
      }),
    );
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(aside, `${DATABASE_FILE}.restored`))).toBe(true);
  },
);

async function readyLibrary() {
  const dataDir = await createTempDataFolder();
  ui.folder = dataDir;
  ui.code = "EBUSY";
  ui.failUndo = false;
  ui.dialog.mockReset();
  ui.error.mockClear();
  const file = join(dataDir, DATABASE_FILE);
  const db = openDatabase(file);
  migrate(db, migrations);
  db.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    "1",
    "Before",
    "2026-01-01",
    "2026-01-01",
  ]);
  db.close();
  expect(makeLibraryCopy(dataDir).outcome).toBe("made");
  const [copy] = libraryCopiesIn(dataDir);
  if (!copy) throw new Error("No copy.");
  ui.copy = copy;
  const later = openDatabase(file);
  later.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    "2",
    "Later",
    "2026-01-01",
    "2026-01-01",
  ]);
  later.close();
  return { dataDir, file };
}

test.each(["openAnyway", "startEmpty"])(
  "after a refused restore, %s has its intended result",
  async (choice) => {
    const { dataDir, file } = await readyLibrary();
    ui.dialog.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 4 });
    const result = await askAboutLibrary(
      log as unknown as Parameters<typeof askAboutLibrary>[0],
      choice === "openAnyway" ? "asked" : "damaged",
    );
    expect(ui.error).toHaveBeenCalled();
    expect(result).toBe(choice === "openAnyway");
    if (choice === "openAnyway") {
      const original = openDatabase(file);
      original.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
        "3",
        "Written after refusal",
        "2026-01-01",
        "2026-01-01",
      ]);
      original.close();
    }
    await migrateOffThread(dataDir, log, () => {});
    const next = openDatabase(file);
    try {
      const names = next
        .all<{ title: string }>("SELECT title FROM minds WHERE deleted_at IS NULL ORDER BY title")
        .map((row) => row.title);
      expect(names).toEqual(
        choice === "openAnyway" ? ["Before", "Later", "Written after refusal"] : [],
      );
    } finally {
      next.close();
    }
  },
);

test("a restore that cannot be withdrawn does not return to Open anyway or Start empty", async () => {
  const { dataDir, file } = await readyLibrary();
  ui.failUndo = true;
  ui.dialog.mockResolvedValueOnce({ response: 0 });
  try {
    await expect(
      askAboutLibrary(log as unknown as Parameters<typeof askAboutLibrary>[0], "asked"),
    ).rejects.toBeInstanceOf(RestorePendingError);
    expect(ui.dialog).toHaveBeenCalledTimes(1);
    expect(existsSync(file)).toBe(false);
    const aside = readdirSync(dataDir).find((name) => name.startsWith("Old data"));
    if (!aside) throw new Error("No Old data.");
    expect(existsSync(join(dataDir, aside, `${DATABASE_FILE}.restored`))).toBe(true);
  } finally {
    ui.failUndo = false;
  }
});

test("a damaged-library dialog cannot strand startup when withdrawal is refused", async () => {
  const { file } = await readyLibrary();
  ui.failUndo = true;
  ui.createCore.mockClear();
  ui.quit.mockClear();
  ui.dialog.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
  try {
    const result = await startMainCore({
      logger: log,
      appEnd: { quit: ui.quit },
      storage: Promise.resolve(new LibraryGoneError("missing")),
      appWindows: () => [],
    } as unknown as Parameters<typeof startMainCore>[0]);
    expect(result).toBeNull();
    expect(ui.createCore).not.toHaveBeenCalled();
    expect(ui.quit).toHaveBeenCalledWith("startFailed");
    expect(ui.dialog).toHaveBeenCalledTimes(2);
    expect(ui.dialog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detail: expect.stringContaining("EBUSY"),
        buttons: ["Relaunch", "Quit", "Save a problem report…"],
      }),
    );
    expect(existsSync(file)).toBe(false);
  } finally {
    ui.failUndo = false;
  }
});
