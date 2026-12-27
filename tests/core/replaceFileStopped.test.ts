import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { replaceFile } from "../../src/core/meetings/replaceFile";
import { createTempDataFolder } from "../helpers/core";

const fault = vi.hoisted(() => ({ where: "" as "" | "write" | "truncate", rollback: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      if (fault.where === "write" && typeof args[0] === "number") {
        fault.where = "";
        fs.writeSync(args[0], "NEW");
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      }
      return fs.writeFileSync(...args);
    },
    writeSync: (...args: Parameters<typeof fs.writeSync>) => {
      if (fault.rollback) throw Object.assign(new Error("EIO"), { code: "EIO" });
      return fs.writeSync(...args);
    },
    ftruncateSync: (fd: number, length?: number) => {
      if (fault.where === "truncate") {
        fault.where = "";
        fs.ftruncateSync(fd, length);
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      }
      return fs.ftruncateSync(fd, length);
    },
  };
});

test("a held Transcript with a full disk keeps its earlier words", async () => {
  const path = join(await createTempDataFolder(), "meeting.vtt");
  writeFileSync(path, "OLD transcript words");
  const locked = () => {
    throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  };
  fault.where = "write";
  try {
    expect(() => replaceFile(path, Buffer.from("NEW transcript words"), locked)).toThrow("ENOSPC");
  } finally {
    fault.where = "";
  }
  expect(readFileSync(path, "utf8")).toBe("OLD transcript words");
});

test("a failed shortening of a held Transcript keeps the longer text", async () => {
  const path = join(await createTempDataFolder(), "meeting.vtt");
  writeFileSync(path, "OLD longer transcript words");
  const locked = () => {
    throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  };
  fault.where = "truncate";
  try {
    expect(() => replaceFile(path, Buffer.from("NEW"), locked)).toThrow("ENOSPC");
  } finally {
    fault.where = "";
  }
  expect(readFileSync(path, "utf8")).toBe("OLD longer transcript words");
});

test("a failed restore is reported beside the original write failure", async () => {
  const path = join(await createTempDataFolder(), "meeting.vtt");
  writeFileSync(path, "OLD transcript words");
  const locked = () => {
    throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  };
  const reported = vi.spyOn(console, "error").mockImplementation(() => {});
  fault.where = "write";
  fault.rollback = true;
  try {
    expect(() => replaceFile(path, Buffer.from("NEW transcript words"), locked)).toThrow("ENOSPC");
    expect(reported).toHaveBeenCalledWith(
      expect.stringContaining("Restoring"),
      expect.objectContaining({ code: "EIO" }),
    );
  } finally {
    fault.where = "";
    fault.rollback = false;
    reported.mockRestore();
  }
});
