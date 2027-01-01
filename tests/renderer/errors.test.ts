import { describe, expect, test } from "vitest";
import {
  InvalidInputError,
  NotFoundError,
  SecretsFileDamagedError,
  TranslatableError,
} from "../../src/core/errors";
import type { Language } from "../../src/core/language";
import {
  describeError,
  errorMessage,
  providerErrorText,
  saveErrorMessage,
  settingSaveMessage,
} from "../../src/renderer/src/errors";
import { errorForWindow } from "../../src/shared/errorWording";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

/*
 * What a failed call to the core says (#157). Electron rejects it with the error written out,
 * "Error invoking remote method 'core:x': InvalidInputError: …"; no line the User reads shows that
 * wrapping or a stack, and "Details" says it in plain words (`errorDetails`) while the technical
 * text goes to the log.
 */

const ipc = (method: string, name: string, message: string) =>
  new Error(`Error invoking remote method '${method}': ${name}: ${message}`);

const words = (language: Language) => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);
const english = words("en");

describe("an error from the core", () => {
  test("says the core's own sentence, without Electron's wrapping or the class's name", () => {
    const failure = ipc(
      "core:renameDocument",
      "InvalidInputError",
      "A Document’s name can’t be empty.",
    );
    expect(errorMessage(failure, english)).toBe("A Document’s name can’t be empty.");
    expect(describeError(failure).reason).toBeNull();
  });

  test("keeps the call for the Details' words, and the call and the class for the log, not the wrapping", () => {
    const { call, log } = describeError(
      ipc("core:renameDocument", "InvalidInputError", "A Document’s name can’t be empty."),
    );
    expect(call).toBe("renameDocument");
    expect(log).toBe("core:renameDocument\nInvalidInputError: A Document’s name can’t be empty.");
    expect(log).not.toContain("Error invoking remote method");
  });

  test("a failure that never crossed the bridge has no call", () => {
    expect(describeError(new TypeError("Cannot read properties of undefined")).call).toBeNull();
  });

  test("a programming failure of this window's is marked for the plain words, its stack for the log", () => {
    const failure = new TypeError("core.startOrganize is not a function");
    const { programError, stale, message, log } = describeError(failure);
    expect(programError).toBe(true);
    expect(stale).toBe(true);
    expect(message).toBe("core.startOrganize is not a function");
    expect(log).toContain("core.startOrganize is not a function");
    expect(log).toMatch(/\n\s+at /);
  });

  test("a TypeError with no missing method asks a plain try again, not a restart", () => {
    const { programError, stale } = describeError(new TypeError("Cannot read properties of null"));
    expect(programError).toBe(true);
    expect(stale).toBe(false);
  });

  test("a plain error of this window's, and one the core worded, stay as they are", () => {
    expect(describeError(new Error("The picture wasn’t drawn.")).programError).toBe(false);
    const worded = new TranslatableError({ key: "mindCheck.nothingToCheck" });
    expect(describeError(worded).programError).toBe(false);
    expect(describeError(ipc("core:x", "TypeError", "It can’t be done.")).programError).toBe(false);
  });

  test("keeps the cause of a wrapped failure for the log, not the line", () => {
    const failure = new Error("The area couldn’t be captured. Try it again.", {
      cause: new Error("The area came out empty."),
    });
    expect(errorMessage(failure, english)).toBe("The area couldn’t be captured. Try it again.");
    const { log } = describeError(failure);
    expect(log).toContain("Caused by: The area came out empty.");
  });

  test("is as readable in Chinese", () => {
    const failure = ipc("core:moveToFolder", "NotFoundError", "这个文件夹已被删除。");
    expect(errorMessage(failure, english)).toBe("这个文件夹已被删除。");
  });

  test("never shows a stack, even one written into the message", () => {
    const failure = ipc(
      "core:addDocuments",
      "Error",
      "Couldn’t read it.\n    at read (/app/core.js:10:5)\n    at async run (/app/core.js:20:3)",
    );
    const { message, log } = describeError(failure);
    expect(message).toBe("Couldn’t read it.");
    expect(log).not.toMatch(/\n\s+at /);
  });

  test("keeps a message that runs over several lines", () => {
    const failure = ipc("core:x", "InvalidInputError", "First line.\nSecond line.");
    expect(errorMessage(failure, english)).toBe("First line.\nSecond line.");
  });
});

/*
 * An error the core gave a wording (#627) crosses as the main process throws it to the window:
 * Electron writes the error out with `toString()`, which is all the window receives.
 */
const crossed = (method: string, error: Error) =>
  new Error(`Error invoking remote method '${method}': ${String(errorForWindow(error))}`);

const TOO_LONG = "A Document’s name can’t be longer than 500 characters.";
const tooLong = () =>
  new InvalidInputError({ key: "error.document.nameTooLong", values: { max: 500 } });

describe("an error the core gave a wording", () => {
  test("says it in the interface language, and keeps the English sentence for the log", () => {
    const failure = crossed("core:renameDocument", tooLong());
    expect(errorMessage(failure, words("zh-CN"))).toBe("文档名称不能超过 500 个字符。");
    expect(errorMessage(failure, english)).toBe(TOO_LONG);
    const { message, wording, log } = describeError(failure);
    expect(message).toBe(TOO_LONG);
    expect(wording).toEqual({ key: "error.document.nameTooLong", values: { max: 500 } });
    expect(log).toBe(`core:renameDocument\nInvalidInputError: ${TOO_LONG}`);
  });

  test("leaves the log its class, its English sentence on the first line, and its stack", () => {
    const error = tooLong();
    const thrown = errorForWindow(error);
    if (!(thrown instanceof Error)) throw new Error("No error was thrown.");
    expect(thrown.name).toBe("InvalidInputError");
    expect(thrown.message.split("\n")[0]).toBe(TOO_LONG);
    expect(thrown.stack).toBe(error.stack);
  });

  test("falls back to the sentence when this window's dictionary doesn't know its key", () => {
    const text = crossed("core:renameDocument", tooLong()).message;
    const unknown = new Error(text.replace("error.document.nameTooLong", "error.document.newer"));
    expect(errorMessage(unknown, words("zh-CN"))).toBe(TOO_LONG);
    expect(describeError(unknown).wording).toBeNull();
    const broken = new Error(text.replace('{"key"', "{key"));
    expect(errorMessage(broken, words("zh-CN"))).toBe(TOO_LONG);
    expect(describeError(broken).log).toBe(`core:renameDocument\nInvalidInputError: ${TOO_LONG}`);
  });

  test("an error with no wording crosses as it is, in its own words", () => {
    const error = new NotFoundError("It was deleted.");
    expect(errorForWindow(error)).toBe(error);
    expect(errorMessage(crossed("core:x", error), words("zh-CN"))).toBe("It was deleted.");
  });
});

describe("an error that did not cross the bridge", () => {
  test("says its wording in the interface language when this window threw it", () => {
    const thrown = new TranslatableError({ key: "mindCheck.nothingToCheck" });
    expect(errorMessage(thrown, words("zh-CN"))).toBe("没有需要核对的内容");
    expect(errorMessage(thrown, english)).toBe("Nothing to check");
    expect(describeError(thrown).message).toBe("Nothing to check");
  });

  test("loses its class's name in its message, and keeps it, with its stack, for the log", () => {
    const { message, log } = describeError(new TypeError("Cannot read properties of undefined"));
    expect(message).toBe("Cannot read properties of undefined");
    expect(log.split("\n")[0]).toBe("TypeError: Cannot read properties of undefined");
    expect(log).toMatch(/\n\s+at /);
  });

  test("is made of what it is given when it isn't an Error", () => {
    expect(errorMessage("The disk went away", english)).toBe("The disk went away");
    expect(describeError(42).message).toBe("42");
  });

  test("reads a class's name from its text, as Electron writes it", () => {
    expect(describeError(new Error("NotFoundError: It was deleted.")).message).toBe(
      "It was deleted.",
    );
  });
});

describe("a failure of the system's", () => {
  test.each([
    ["EACCES: permission denied, rename '/a/b.pdf' -> '/a/c.pdf'", "error.system.notAllowed"],
    ["EROFS: read-only file system, open '/a/b.pdf'", "error.system.notAllowed"],
    ["ENOSPC: no space left on device, write", "error.system.full"],
    ["ENOENT: no such file or directory, open '/a/b.pdf'", "error.system.gone"],
    ["ENAMETOOLONG: name too long, rename '/a/b.pdf' -> '/a/c'", "error.system.nameTooLong"],
    ["EEXIST: file already exists, mkdir '/a/b'", "error.system.exists"],
    ["database or disk is full", "error.system.full"],
    ["disk I/O error", "error.system.diskError"],
    ["attempt to write a readonly database", "error.system.notAllowed"],
    ["database is locked", "error.system.busy"],
  ])("%s gets plain words", (text, reason) => {
    const description = describeError(ipc("core:renameDocument", "Error", text));
    expect(description.reason).toBe(reason);
    // The system's own text, with the path in it, stays for the log.
    expect(description.log).toContain(text);
  });

  test("a sentence of the core's that names no code keeps its own words", () => {
    expect(describeError(new Error("Choose the folder that holds them now.")).reason).toBeNull();
  });

  test("saveErrorMessage keeps the short save reason while errorMessage keeps the system sentence", () => {
    const gone = ipc(
      "core:saveMindExport",
      "Error",
      "ENOENT: no such file or directory, open '/gone/Tides.pdf'",
    );
    expect(errorMessage(gone, english)).toBe("That file or folder isn’t there any more.");
    expect(saveErrorMessage(gone, english)).toBe("the folder isn’t there any more");
    expect(saveErrorMessage(gone, words("zh-CN"))).toBe("这个文件夹已不存在");

    const readOnly = ipc(
      "core:saveMindExport",
      "Error",
      "EACCES: permission denied, open '/ro/Tides.docx'",
    );
    expect(errorMessage(readOnly, english)).toBe(
      "IncarnaMind isn’t allowed to change that file or folder.",
    );
    expect(saveErrorMessage(readOnly, english)).toBe("the folder is read-only");
    expect(saveErrorMessage(readOnly, words("zh-CN"))).toBe("这个文件夹是只读的");

    const busy = ipc(
      "core:saveMindExport",
      "Error",
      "EBUSY: resource busy or locked, open '/Exports/Tides.docx'",
    );
    expect(saveErrorMessage(busy, english)).toBe(
      "“Tides.docx” is open in another program, so close it and try again",
    );

    expect(saveErrorMessage(crossed("core:saveMindExport", tooLong()), words("zh-CN"))).toBe(
      "文档名称不能超过 500 个字符。",
    );
    expect(saveErrorMessage(new TypeError("Cannot read properties of undefined"), english)).toBe(
      translate("en", "error.action.plain"),
    );
    expect(saveErrorMessage(new Error("Something else happened."), english)).toBe(
      "Something else happened.",
    );
  });
});

describe("a provider's error", () => {
  test("says its wording in the interface language, and localizes by kind when the core gave none", () => {
    const worded = {
      kind: "unknown",
      message: "Enter a model name.",
      wording: { key: "error.provider.modelMissing" },
    } as const;
    expect(providerErrorText(worded, words("zh-CN"))).toBe("输入模型名称。");
    expect(providerErrorText(worded, english)).toBe(worded.message);
    const plain = { kind: "rate-limit", message: "Too many requests" } as const;
    expect(providerErrorText(plain, words("zh-CN"))).toBe(
      translate("zh-CN", "providers.test.rate-limit"),
    );
    expect(providerErrorText(plain, english)).toBe(translate("en", "providers.test.rate-limit"));
    const unknown = { kind: "unknown", message: "Unexpected upstream body" } as const;
    expect(providerErrorText(unknown, words("zh-CN"))).toBe(
      translate("zh-CN", "error.action.plain"),
    );
    const retention = { kind: "data-retention", message: "ZDR required" } as const;
    expect(providerErrorText(retention, english)).toBe(translate("en", "error.action.plain"));
    expect(providerErrorText(retention, words("zh-CN"))).toBe(
      translate("zh-CN", "error.action.plain"),
    );
  });
});

describe("settingSaveMessage (#2008)", () => {
  test("carries a real path across IPC without leaking tags into the log", () => {
    const dbPath = "/Users/alice/IncarnaMind/incarnamind.db";
    const sqlite = Object.assign(new Error("attempt to write a readonly database"), {
      path: dbPath,
    });
    const ipcError = crossed("core:updateSettings", sqlite);
    const described = describeError(ipcError);
    expect(described.path).toBe(dbPath);
    expect(described.message).toBe("attempt to write a readonly database");
    expect(described.log).toBe("core:updateSettings\nError: attempt to write a readonly database");
    expect(settingSaveMessage(ipcError, "Keep pages as they look", english)).toBe(
      `Couldn’t save “Keep pages as they look”: IncarnaMind isn’t allowed to change ${dbPath}.`,
    );
    expect(settingSaveMessage(ipcError, "保留网页原貌", words("zh-CN"))).toBe(
      `未能保存“保留网页原貌”：IncarnaMind 没有权限修改 ${dbPath}。`,
    );
  });

  test("extracts the real path (or rename destination) from Node fs errors and SecretsFileDamagedError", () => {
    const openErr = ipc(
      "core:setLocalOnly",
      "Error",
      "EACCES: permission denied, open '/tmp/O'Brien/secrets.json.tmp'",
    );
    expect(describeError(openErr).path).toBe("/tmp/O'Brien/secrets.json.tmp");
    expect(settingSaveMessage(openErr, "Keep everything on this computer", english)).toBe(
      "Couldn’t save “Keep everything on this computer”: IncarnaMind isn’t allowed to change /tmp/O'Brien/secrets.json.tmp.",
    );

    const renameErr = ipc(
      "core:setLocalOnly",
      "Error",
      "EACCES: permission denied, rename '/tmp/a/secrets.json.tmp' -> '/tmp/a/secrets.json'",
    );
    expect(describeError(renameErr).path).toBe("/tmp/a/secrets.json");

    const damaged = crossed(
      "core:setLocalOnly",
      new SecretsFileDamagedError("/tmp/a/secrets.json"),
    );
    expect(describeError(damaged).path).toBe("/tmp/a/secrets.json");
    expect(settingSaveMessage(damaged, "Keep everything on this computer", english)).toBe(
      "Couldn’t save “Keep everything on this computer”: /tmp/a/secrets.json is damaged.",
    );
    expect(settingSaveMessage(damaged, "所有内容都留在这台电脑上", words("zh-CN"))).toBe(
      "未能保存“所有内容都留在这台电脑上”：/tmp/a/secrets.json 已损坏。",
    );
  });

  test("names the setting only when the error carries no path", () => {
    const noPath = new Error("SQLITE_READONLY: attempt to write a readonly database");
    expect(describeError(noPath).path).toBeNull();
    expect(settingSaveMessage(noPath, "Appearance", english)).toBe(
      "Couldn’t save “Appearance”. IncarnaMind isn’t allowed to change that file or folder.",
    );
    expect(settingSaveMessage(noPath, "外观", words("zh-CN"))).toBe(
      "未能保存“外观”。IncarnaMind 没有权限修改这个文件或文件夹。",
    );

    const noPathFull = new Error("ENOSPC: no space left on device, write");
    expect(describeError(noPathFull).path).toBeNull();
    expect(settingSaveMessage(noPathFull, "Your name", english)).toBe(
      "Couldn’t save “Your name”. The disk is full.",
    );

    const empty = new Error("");
    expect(settingSaveMessage(empty, "Motion", english)).toBe("Couldn’t save “Motion”.");
    expect(settingSaveMessage(empty, "动效", words("zh-CN"))).toBe("未能保存“动效”。");
  });

  test("keeps TranslatableError wording as-is when the core already worded the problem", () => {
    const openAtLogin = crossed(
      "core:setOpenAtLogin",
      new TranslatableError({
        key: "error.openAtLogin.notWritten",
        values: { path: "/tmp/login-item.json" },
      }),
    );
    expect(settingSaveMessage(openAtLogin, "Open at login", english)).toBe(
      "Couldn’t change /tmp/login-item.json, which opens IncarnaMind at login. Check its permissions or remove it.",
    );
  });
});
