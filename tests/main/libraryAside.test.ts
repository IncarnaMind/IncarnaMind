import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { EXAMPLE_SETS } from "../../src/core/exampleSets";
import { FORMER_CONVERSATIONS } from "../../src/main/conversationsFolder";
import { LIBRARY_ENTRIES, libraryLoss, moveLibraryAside } from "../../src/main/libraryAside";
import { SECRETS_FILE } from "../../src/main/secretsFile";
import { libraryDialog } from "../../src/main/startupError";
import { migrateOffThread } from "../../src/main/storageStart";
import { createTempDataFolder, startCore } from "../helpers/core";

const quiet = { info() {}, warn() {}, error() {} };
const start = (dataDir: string) => migrateOffThread(dataDir, quiet, () => undefined);

async function usedFolder(): Promise<string> {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.createMind({ title: "Harbour" });
  await core.close();
  return dataDir;
}

const titles = async (dataDir: string) => {
  const core = startCore(dataDir);
  try {
    return (await core.listMinds()).map((mind) => mind.title);
  } finally {
    await core.close();
  }
};

describe("a data folder whose database is gone", () => {
  it.each(["missing", "empty"] as const)("is never opened as a new one (%s)", async (loss) => {
    const dataDir = await usedFolder();
    const file = join(dataDir, DATABASE_FILE);
    await rename(file, `${file}.elsewhere`);
    if (loss === "empty") await writeFile(file, "");
    await writeFile(`${file}-wal`, "changes not yet in the database");
    const before = (await readdir(dataDir)).sort();

    const error = await start(dataDir).catch((each: unknown) => each);

    expect(libraryLoss(error)).toBe(loss);
    expect((await readdir(dataDir)).sort()).toEqual(before);
    expect(await readFile(`${file}-wal`, "utf8")).toBe("changes not yet in the database");

    await rm(`${file}-wal`);
    await rename(`${file}.elsewhere`, file);
    await expect(start(dataDir)).resolves.toBe("current");
    expect(await titles(dataDir)).toEqual(["Harbour"]);
  });

  it("starts as new when nothing of the User's is there, also after a first start that was cut off", async () => {
    const dataDir = await createTempDataFolder();
    await writeFile(join(dataDir, DATABASE_FILE), "");
    await writeFile(join(dataDir, "window.json"), "{}");
    await mkdir(join(dataDir, "logs"));
    await expect(start(dataDir)).resolves.toBe("migrated");
  });

  it("starts empty by moving every file of the Library aside, where they open again", async () => {
    const dataDir = await usedFolder();
    await mkdir(join(dataDir, "Kept decks"), { recursive: true });
    await writeFile(join(dataDir, "Kept decks", "original.pptx"), "deck");
    await mkdir(join(dataDir, "models"));
    const day = new Date("2026-12-24T15:00:00.000Z");
    await mkdir(join(dataDir, "Old data 2026-12-24"));

    const aside = moveLibraryAside(dataDir, day);

    expect(aside).toBe(join(dataDir, "Old data 2026-12-24 (2)"));
    expect(await readFile(join(aside, "Kept decks", "original.pptx"), "utf8")).toBe("deck");
    expect(await readdir(dataDir)).toContain("models");
    await expect(start(dataDir)).resolves.toBe("migrated");
    expect(await titles(dataDir)).toEqual([]);
    expect(await titles(aside)).toEqual(["Harbour"]);
  });

  it("knows everything the core puts in the data folder", async () => {
    const sources = await Promise.all(
      (await readdir("src/core", { recursive: true }))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => readFile(join("src/core", name), "utf8")),
    );
    const constants = new Map(
      sources.flatMap((source) =>
        [...source.matchAll(/const ([A-Z_]+) = "([^"]+)"/g)].map(([, name, value]) => [
          name,
          value,
        ]),
      ),
    );
    const named = sources.flatMap((source) =>
      [...source.matchAll(/join\(\s*(?:\w+\.)?dataDir,\s*(?:"([^"]+)"|([A-Z_]+)\b)/g)].map(
        ([, literal, constant]) => literal ?? constants.get(constant) ?? constant,
      ),
    );
    expect(named).toEqual(expect.arrayContaining(["skills", "Kept decks", "Transcripts"]));
    const others = new Set([DATABASE_FILE, "agents.sock", "models"]);
    expect(
      [
        ...named,
        FORMER_CONVERSATIONS,
        SECRETS_FILE,
        ...Object.values(EXAMPLE_SETS).flatMap((set) =>
          Object.values(set).map((each) => each.folder),
        ),
      ].filter((name) => !LIBRARY_ENTRIES.has(name ?? "") && !others.has(name ?? "")),
    ).toEqual([]);
  });

  it("says what was found and what to do, in both languages", async () => {
    const dataDir = await usedFolder();
    await writeFile(join(dataDir, DATABASE_FILE), "not a database at all ".repeat(500));
    const damaged = await start(dataDir).catch((each: unknown) => each);
    expect(libraryLoss(damaged)).toBe("damaged");
    const english = libraryDialog("damaged", "en", "/data");
    expect(english.detail).toMatch(
      /^The file that holds your notes, incarnamind\.db, is damaged\./,
    );
    expect(english.detail).not.toContain("database");
    expect(english.buttons).toEqual([
      "Show the folder",
      "Quit",
      "Save a problem report…",
      "Start empty",
    ]);
    const chinese = libraryDialog("damaged", "zh-CN", "/data");
    expect(chinese.detail).toMatch(/^存放笔记的文件 incarnamind\.db 已损坏。/);
    expect(chinese.buttons).toEqual(["显示文件夹", "退出", "保存问题报告…", "从空白开始"]);
  });

  it("puts restoring first when there is a copy, and says what it doesn't hold", () => {
    const madeAt = new Date(new Date().getFullYear(), 11, 23, 18, 40).toISOString();
    const english = libraryDialog("missing", "en", "/data", madeAt);
    expect(english.buttons[0]).toMatch(/^Restore the copy of 23 Dec, (18:40|6:40 pm)$/);
    expect(english.buttons.slice(1)).toEqual([
      "Quit",
      "Save a problem report…",
      "Show the folder",
      "Start empty",
    ]);
    expect(english.detail).toContain(
      "Notes, settings and what each AI may read go back to that day.",
    );
    expect(english.detail).toContain("a folder named “Old data”");
    expect(english.detail).toContain(
      "Audio from Meetings made since the copy moves there and stays until you remove it.",
    );
    const asked = libraryDialog("asked", "zh-CN", "/data", madeAt);
    expect(asked.title).toBe("从副本恢复笔记");
    expect(asked.detail).toContain(
      "副本之后创建的会议，其录音会移到其中并一直保留，直到你将其删除。",
    );
    expect(asked.buttons[0]).toMatch(/^恢复 12月23日 .*的副本$/);
    expect(asked.buttons.at(-1)).toBe("仍然打开");
    expect(asked.choices.at(-1)).toBe("openAnyway");
    expect(asked.detail).not.toContain("从空白开始");
  });
});
