import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test, vi } from "vitest";
import {
  removeStalePartials,
  replaceFile,
  replaceStageOf,
  safeFileName,
  writeNewFile,
} from "../../src/core/fileNames";
import { createTempDataFolder } from "../helpers/core";

const ID = "0d9b5f4e-8a41-4c6e-9d3a-5b1f7a2c8e90";

/** What a hard link finds, as it is asked: what stood in the folder, and whether links work at all. */
const links = vi.hoisted(() => ({
  seen: [] as { finished: string | null; target: string; names: string[]; temporary: string }[],
  refuse: null as string | null,
  fail: false,
  full: false,
}));
/** How many renames find the file held open by a reader, as Windows refuses them, and the code. */
const held = vi.hoisted(() => ({ times: 0, code: "EPERM", asked: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (!links.full) return handle;
      return new Proxy(handle, {
        get(target, property) {
          if (property === "writeFile") {
            return () =>
              Promise.reject(
                Object.assign(new Error("no space left on device"), { code: "ENOSPC" }),
              );
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    rename: async (from: string, to: string) => {
      held.asked++;
      if (held.times > 0) {
        held.times--;
        throw Object.assign(new Error("operation not permitted, rename"), { code: held.code });
      }
      return actual.rename(from, to);
    },
    link: async (from: string, to: string) => {
      const folder = dirname(to);
      const names = await actual.readdir(folder);
      links.seen.push({
        finished: existsSync(to) ? "there" : null,
        target: to,
        names,
        temporary: await actual.readFile(from, "utf8"),
      });
      if (links.fail) throw new Error("The program stopped.");
      if (links.refuse !== null) {
        throw Object.assign(new Error("not supported"), { code: links.refuse });
      }
      return actual.link(from, to);
    },
  };
});

const bytes = (text: string) => new TextEncoder().encode(text);

describe("Writing a new file (#1388)", () => {
  // protects=a name is claimed only once the whole file is written: when it is, nothing is under the name, and the temporary file holds every byte; fails_when=the name is made empty first, or the file is linked before it is written; no_claim=power loss.
  test("the name is taken only when the file is whole, so a stop before it leaves no empty file under the name", async () => {
    links.seen.length = 0;
    links.refuse = null;
    links.fail = false;
    const folder = await createTempDataFolder();

    const used = await writeNewFile(folder, "Tides.docx", bytes("all of the bytes"));

    expect(used).toBe("Tides.docx");
    const [first] = links.seen;
    expect(first?.finished).toBeNull();
    expect(first?.temporary).toBe("all of the bytes");
    expect(first?.names.filter((each) => each === "Tides.docx")).toEqual([]);
    expect(await readFile(join(folder, "Tides.docx"), "utf8")).toBe("all of the bytes");
    expect(await readdir(folder)).toEqual(["Tides.docx"]);
  });

  test("a failure while the name is being claimed leaves no file under it and no temporary one", async () => {
    links.seen.length = 0;
    links.fail = true;
    const folder = await createTempDataFolder();
    await expect(writeNewFile(folder, "Tides.docx", bytes("bytes"))).rejects.toThrow(
      "The program stopped.",
    );
    links.fail = false;
    expect(existsSync(join(folder, "Tides.docx"))).toBe(false);
    expect(await readdir(folder)).toEqual([]);
  });

  test("a full disk leaves neither the name nor a temporary file", async () => {
    links.refuse = null;
    links.fail = false;
    links.full = true;
    const folder = await createTempDataFolder();
    await expect(writeNewFile(folder, "Tides.docx", bytes("bytes"))).rejects.toThrow(
      "no space left on device",
    );
    links.full = false;
    expect(await readdir(folder)).toEqual([]);
  });

  test("a name that is taken, a file or a link, gets the next free one and is never replaced", async () => {
    links.refuse = null;
    links.fail = false;
    const folder = await createTempDataFolder();
    await writeFile(join(folder, "Tides.docx"), "mine");
    expect(await writeNewFile(folder, "Tides.docx", bytes("one"))).toBe("Tides 2.docx");
    expect(await writeNewFile(folder, "Tides.docx", bytes("two"))).toBe("Tides 3.docx");
    expect(await readFile(join(folder, "Tides.docx"), "utf8")).toBe("mine");
    expect((await readdir(folder)).sort()).toEqual(["Tides 2.docx", "Tides 3.docx", "Tides.docx"]);
  });

  test("two saves at once under one name each get a name of their own, whole", async () => {
    links.refuse = null;
    links.fail = false;
    const folder = await createTempDataFolder();
    const names = await Promise.all(
      ["one", "two", "three", "four"].map((text) => writeNewFile(folder, "Tides.md", bytes(text))),
    );
    expect(new Set(names).size).toBe(4);
    const contents = await Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
    expect(contents.sort()).toEqual(["four", "one", "three", "two"]);
    expect((await readdir(folder)).filter((each) => each.endsWith(".partial"))).toEqual([]);
  });

  test.each(["EPERM", "ENOTSUP", "EISDIR", "EINVAL", "UNKNOWN"])(
    "a file system with no hard links (%s) gets the name made first and the finished file renamed onto it",
    async (code) => {
      links.refuse = code;
      links.fail = false;
      const folder = await createTempDataFolder();
      await writeFile(join(folder, "Tides.docx"), "mine");
      expect(await writeNewFile(folder, "Tides.docx", bytes("whole"))).toBe("Tides 2.docx");
      expect(await readFile(join(folder, "Tides 2.docx"), "utf8")).toBe("whole");
      expect(await readFile(join(folder, "Tides.docx"), "utf8")).toBe("mine");
      expect((await readdir(folder)).sort()).toEqual(["Tides 2.docx", "Tides.docx"]);
      links.refuse = null;
    },
  );
});

describe("Temporary files an earlier run left (#1388)", () => {
  const old = new Date(Date.now() - 3_600_000);

  test("are taken out of a folder the first time it is written to, and nothing else is", async () => {
    links.refuse = null;
    links.fail = false;
    const folder = await createTempDataFolder();
    await mkdir(join(folder, "Subfolder"));
    const stale = [`.${ID}.partial`, `.Tides.docx.${ID}.partial`];
    for (const name of stale) {
      await writeFile(join(folder, name), "half");
      await utimes(join(folder, name), old, old);
    }
    for (const name of ["Tides.docx", ".hidden", ".download.partial", `notes.${ID}.partial`]) {
      await writeFile(join(folder, name), "keep");
      await utimes(join(folder, name), old, old);
    }

    await writeNewFile(folder, "Report.md", bytes("new"));

    expect((await readdir(folder)).sort()).toEqual(
      [
        ".download.partial",
        ".hidden",
        "Report.md",
        "Subfolder",
        "Tides.docx",
        `notes.${ID}.partial`,
      ].sort(),
    );
  });

  test("one newer than this run is another save's still being written, and stays", async () => {
    const folder = await createTempDataFolder();
    await writeFile(join(folder, `.${ID}.partial`), "being written");
    await removeStalePartials(folder);
    expect(await readdir(folder)).toEqual([`.${ID}.partial`]);
  });
});

// protects=what a stop left between writing a file and naming it goes at the next start, wherever it is in the data folder (#5195); fails_when=a kind of temporary name isn't known, a folder inside isn't looked in, or a download's or this run's own file goes too
test("what an earlier run left unfinished in the data folder goes at the next start", async () => {
  const folder = await createTempDataFolder();
  const left = [
    `Transcripts/a.json.${ID}.part`,
    `converted/b/Draft.docx.${ID}.partial`,
    `window.json.4.${ID}.tmp`,
    "conversation-files/d/manifest.json.4711.2.tmp",
    "secrets.json.tmp",
  ];
  const kept = ["Transcripts/a.json", "Notes.tmp", `models/reader.onnx.${ID}.part`, "secrets.json"];
  const put = async (name: string) => {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), name);
  };
  for (const name of [...left, ...kept]) await put(name);
  await sleep(20);
  vi.resetModules();
  const next = await import("../../src/core/fileNames");
  await sleep(20);
  await put(`Transcripts/c.json.${ID}.part`);
  await next.removeUnfinished(folder);
  const there = await readdir(folder, { recursive: true, withFileTypes: true });
  expect(
    there
      .filter((each) => each.isFile())
      .map((each) => relative(folder, join(each.parentPath, each.name)).replaceAll("\\", "/"))
      .sort(),
  ).toEqual([...kept, `Transcripts/c.json.${ID}.part`].sort());
});

describe("Replacing a file another reader holds open, as Windows refuses (#1741)", () => {
  const replacing = async (times: number, code: string, stillSo = async () => true) => {
    const folder = await createTempDataFolder();
    const path = join(folder, "Plan.pptx");
    await writeFile(path, "before");
    Object.assign(held, { times, code, asked: 0 });
    try {
      const result = await replaceFile(path, bytes("after"), stillSo).catch((error) => error);
      return { result, on: await readFile(path, "utf8"), names: await readdir(folder) };
    } finally {
      held.times = 0;
    }
  };

  // protects=a save that meets a reader of the file (the window's own after the last save, a virus scan) waits for it and lands; fails_when=the first refusal is taken for another app's hold
  test.each(["EPERM", "EACCES", "EBUSY"])("a short hold (%s) is waited for", async (code) => {
    expect(await replacing(3, code)).toEqual({ result: true, on: "after", names: ["Plan.pptx"] });
    expect(held.asked).toBe(4);
  });

  // protects=a file changed by another program while the save waits is left as it is, and the save says it was refused, so its change is kept; fails_when=only the first rename asks whether the file is still the one read, or the wait ends as a file changed before it
  test("a file that changed meanwhile isn't written over, and the refusal is thrown", async () => {
    let asked = 0;
    const done = await replacing(3, "EPERM", async () => ++asked < 3);
    expect(done).toMatchObject({ on: "before", names: ["Plan.pptx"] });
    expect(done.result).toMatchObject({ code: "EPERM" });
    expect(replaceStageOf(done.result)).toBe("rename");
    expect(held.asked).toBe(2);
  });

  test("a file that changed before the first try is said as changed", async () => {
    const done = await replacing(0, "EPERM", async () => false);
    expect(done).toEqual({ result: false, on: "before", names: ["Plan.pptx"] });
  });

  // protects=a file an app keeps open is said so after a moment, and any other failure at once; fails_when=the save never ends, or a full disk is tried for two seconds
  test("a hold that stays, and any other failure, is thrown with nothing written", async () => {
    const stays = await replacing(Number.POSITIVE_INFINITY, "EBUSY");
    expect(stays.result).toMatchObject({ code: "EBUSY" });
    expect(replaceStageOf(stays.result)).toBe("rename");
    expect(stays).toMatchObject({ on: "before", names: ["Plan.pptx"] });
    const full = await replacing(1, "ENOSPC");
    expect(full.result).toMatchObject({ code: "ENOSPC" });
    expect(held.asked).toBe(1);
    expect(full).toMatchObject({ on: "before", names: ["Plan.pptx"] });
  });
});

// protects=Windows reserved device names are guarded before the first dot as well as bare, so exports like CON.draft.docx write cleanly on Windows; fails_when=CON.draft or AUX.2026 keeps its reserved stem
test("safeFileName guards Windows reserved device names with or without a dot in the stem", () => {
  expect(safeFileName("CON", "Untitled")).toBe("CON_");
  expect(safeFileName("CON.draft", "Untitled")).toBe("CON_.draft");
  expect(safeFileName("AUX.2026", "Untitled")).toBe("AUX_.2026");
  expect(safeFileName("NUL.v2", "Untitled")).toBe("NUL_.v2");
  expect(safeFileName("COM1.log", "Untitled")).toBe("COM1_.log");
  expect(safeFileName("CON .draft", "Untitled")).toBe("CON_ .draft");
  expect(safeFileName("console.txt", "Untitled")).toBe("console.txt");
  expect(safeFileName("My CON.draft", "Untitled")).toBe("My CON.draft");
});
