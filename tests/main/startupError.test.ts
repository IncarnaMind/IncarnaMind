import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DataFromNewerVersionError } from "../../src/core/errors";
import {
  folderRefused,
  quitAfterStartupProblem,
  startupDialog,
  startupProblem,
  updateStartupDialog,
} from "../../src/main/startupError";
import { DatabaseHeldError } from "../../src/main/storageStart";

describe("startupDialog", () => {
  const newer = new DataFromNewerVersionError(58);

  it("tells English users to update, with no schema number", () => {
    const dialog = startupDialog(newer, "en");
    expect(dialog.title).toBe("Update IncarnaMind to open your data");
    expect(dialog.detail).toBe(
      "A newer IncarnaMind saved this data. Update to open it; nothing changed.",
    );
    expect(dialog.buttons).toEqual(["Download the latest version", "Quit"]);
    expect(`${dialog.message}${dialog.detail}`).not.toMatch(/58|migration/);
  });

  it("tells Chinese users to update, with no schema number", () => {
    const dialog = startupDialog(newer, "zh-CN");
    expect(dialog.title).toBe("更新 IncarnaMind 才能打开你的数据");
    expect(dialog.detail).toBe(
      "较新版本的 IncarnaMind 保存了这些数据。更新后即可打开，数据未改动。",
    );
    expect(dialog.buttons).toEqual(["下载最新版本", "退出"]);
    expect(`${dialog.message}${dialog.detail}`).not.toMatch(/58|migration/);
  });

  it.each(["en", "zh-CN"] as const)(
    "offers Relaunch and Quit with native detail (%s)",
    (language) => {
      const dialog = startupDialog(new Error("disk I/O error"), language);
      expect(dialog.title).toBe(
        language === "en" ? "IncarnaMind couldn’t start" : "IncarnaMind 无法启动",
      );
      expect(dialog.detail).toBe(
        language === "en"
          ? "Your data folder couldn’t be opened.\n\ndisk I/O error"
          : "无法打开你的数据文件夹。\n\ndisk I/O error",
      );
      expect(dialog.buttons).toEqual(
        language === "en"
          ? ["Relaunch", "Quit", "Save a problem report…"]
          : ["重新启动", "退出", "保存问题报告…"],
      );
      expect(dialog.defaultId).toBe(0);
      expect(dialog.cancelId).toBe(1);
    },
  );

  const sqliteError = (errcode: number, message: string) =>
    Object.assign(new Error(message), { code: "ERR_SQLITE_ERROR", errcode });
  const native = (message: string) => `Your data folder couldn’t be opened.\n\n${message}`;
  const onPlatform = (value: NodeJS.Platform, run: () => void) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("The test could not read the native platform.");
    Object.defineProperty(process, "platform", { configurable: true, value });
    try {
      run();
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  };

  it.each([
    ["a lock SQLite met", sqliteError(5, "database is locked")],
    ["a lock the migration worker met", new DatabaseHeldError(sqliteError(517, "x"))],
  ])("says another program holds the data, and that it is safe, for %s", (_name, error) => {
    onPlatform("win32", () => {
      expect(startupDialog(error, "en")).toMatchObject({
        detail: "Another program is using IncarnaMind’s data. Nothing is lost.",
        buttons: ["Relaunch", "Quit", "Save a problem report…"],
      });
      expect(startupDialog(error, "zh-CN")).toMatchObject({
        detail: "另一个程序正在使用 IncarnaMind 的数据。数据不会丢失。",
        buttons: ["重新启动", "退出", "保存问题报告…"],
      });
    });
  });

  it("keeps SQLite's words for a disk or truncate failure on every platform, in both languages", () => {
    for (const host of ["win32", "darwin", "linux"] as const) {
      onPlatform(host, () => {
        for (const errcode of [10, 1546]) {
          expect(startupDialog(sqliteError(errcode, "disk I/O error"), "en").detail).toBe(
            native("disk I/O error"),
          );
          expect(startupDialog(sqliteError(errcode, "disk I/O error"), "zh-CN").detail).toBe(
            "无法打开你的数据文件夹。\n\ndisk I/O error",
          );
        }
        expect(startupDialog(sqliteError(5, "database is locked"), "en").detail).toBe(
          "Another program is using IncarnaMind’s data. Nothing is lost.",
        );
      });
    }
  });

  it("says in plain words that the folder can't be written, or its disk is full, in both languages", async () => {
    const folder = await mkdtemp(join(tmpdir(), "incarnamind-startup-"));
    try {
      const readOnly = sqliteError(8, "attempt to write a readonly database");
      expect(startupDialog(readOnly, "en", folder).detail).toBe(
        `IncarnaMind can’t write to its data folder:\n\n${folder}\n\nAllow that, then reopen it. Nothing is lost.`,
      );
      expect(startupDialog(readOnly, "zh-CN", folder).detail).toBe(
        `IncarnaMind 无法修改数据文件夹里的文件：\n\n${folder}\n\n请允许修改，再重新打开。数据不会丢失。`,
      );
      const full = sqliteError(13, "database or disk is full");
      expect(startupDialog(full, "en", folder).detail).toBe(
        "The disk is full. Free up some space, then open IncarnaMind again. Nothing is lost.",
      );
      expect(startupDialog(full, "zh-CN", folder).detail).toBe(
        "磁盘已满。请先腾出一些空间，再重新打开 IncarnaMind。数据不会丢失。",
      );
      const io = sqliteError(10, "disk I/O error");
      expect(folderRefused(io, "en", folder, () => 100 * 1024)).toBe(
        startupDialog(full, "en", folder).detail,
      );
      expect(folderRefused(io, "en", folder, () => 10 ** 9)).toBeNull();
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "knows a folder it may not write to from the folder, whatever SQLite says",
    async () => {
      const folder = await mkdtemp(join(tmpdir(), "incarnamind-startup-"));
      try {
        await chmod(folder, 0o555);
        expect(
          folderRefused(sqliteError(14, "unable to open database file"), "en", folder),
        ).toContain("can’t write to its data folder");
      } finally {
        await chmod(folder, 0o755);
        await rm(folder, { recursive: true });
      }
    },
  );

  it("says in plain words that another copy may still be starting, in both languages", () => {
    expect(startupProblem("en", "busy").detail).toBe(
      "Another copy may still be starting. Try again in a moment.",
    );
    expect(startupProblem("zh-CN", "busy").detail).toBe("可能另一个副本仍在启动，请稍后再试。");
  });

  it("says in plain words that another copy was quitting and the data is safe, in both languages", () => {
    expect(startupProblem("en", "stalled")).toEqual({
      title: "IncarnaMind couldn’t start",
      detail: "Another copy was quitting. Open IncarnaMind again; your data is unchanged.",
    });
    expect(startupProblem("zh-CN", "stalled")).toEqual({
      title: "IncarnaMind 无法启动",
      detail: "另一个副本正在退出。请重新打开 IncarnaMind，数据未改动。",
    });
  });
});

describe("an update that has not produced the expected version", () => {
  it("gives the versions and the next step in English", () => {
    const dialog = updateStartupDialog("en", "1.9.0", "1.10.0");
    expect(dialog.title).toBe("IncarnaMind needs the latest version");
    expect(dialog.detail).toBe(
      "The update to 1.10.0 may not have finished, so this copy (1.9.0) won’t open your data.",
    );
    expect(dialog.buttons).toEqual(["Download the latest version", "Quit"]);
  });

  it("gives the same next step in Chinese", () => {
    const dialog = updateStartupDialog("zh-CN", "1.9.0", "1.10.0");
    expect(dialog.title).toBe("需要安装最新版本");
    expect(dialog.detail).toBe("更新到 1.10.0 可能没有完成，当前版本（1.9.0）不会打开你的数据。");
    expect(dialog.buttons).toEqual(["下载最新版本", "退出"]);
  });

  for (const language of ["en", "zh-CN"] as const) {
    it(`omits unknown versions without losing the action (${language})`, () => {
      const withoutTarget = updateStartupDialog(language, "1.9.0");
      const withoutCurrent = updateStartupDialog(language, undefined, "1.10.0");
      const withoutBoth = updateStartupDialog(language);
      expect(withoutTarget.detail).toContain("1.9.0");
      expect(withoutTarget.detail).not.toContain("1.10.0");
      expect(withoutCurrent.detail).toContain("1.10.0");
      expect(withoutCurrent.detail).not.toContain("1.9.0");
      expect(withoutBoth.detail).not.toMatch(/1\.9\.0|1\.10\.0|undefined|\{old\}|\{new\}/);
      for (const dialog of [withoutTarget, withoutCurrent, withoutBoth]) {
        expect(dialog.buttons).toEqual(
          language === "en" ? ["Download the latest version", "Quit"] : ["下载最新版本", "退出"],
        );
        expect(dialog.defaultId).toBe(0);
        expect(dialog.cancelId).toBe(1);
      }
    });
  }
});

describe("quitAfterStartupProblem", () => {
  it("waits for ready, shows the problem, and quits through app.quit()", async () => {
    const ready = Promise.withResolvers<void>();
    const order: string[] = [];
    const app = {
      whenReady: () => ready.promise,
      quit: vi.fn(() => order.push("quit")),
    };
    const onError = vi.fn();
    quitAfterStartupProblem(
      app,
      async () => {
        order.push("show");
      },
      onError,
    );
    await Promise.resolve();
    expect(order).toEqual([]);
    ready.resolve();
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["show", "quit"]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("logs and still calls app.quit() when showing the problem throws or rejects", async () => {
    for (const show of [
      () => {
        throw new Error("sync failure");
      },
      async () => {
        throw new Error("async failure");
      },
    ]) {
      const app = { whenReady: () => Promise.resolve(), quit: vi.fn() };
      const onError = vi.fn();
      quitAfterStartupProblem(app, show, onError);
      await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(1));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    }
  });
});
