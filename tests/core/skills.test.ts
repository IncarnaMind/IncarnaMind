import { existsSync } from "node:fs";
import { lstat, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { InvalidInputError, NotFoundError, SKILL_LIMITS } from "../../src/core";
import { createTempDataFolder, nextEvent, queryDatabase, startCore } from "../helpers/core";
import {
  generalSkillMd,
  importSkill,
  previewOk,
  previewRefused,
  simpleSkillMd,
  skillMd,
  writeFolder,
} from "../helpers/skills";
import { buildZip } from "../helpers/zip";

const BODY_MARKER = "TIDE-SKILL-BODY-7f3a";

/** A meeting template about tide tables: instructions and a reference. */
const TIDES_SKILL = {
  "SKILL.md": skillMd(
    [
      "name: tide-tables",
      "description: Reads tide tables and explains high and low water. Use for questions about tides.",
      "license: Apache-2.0",
      "compatibility: Works anywhere",
      "metadata:",
      "  author: harbour-office",
      '  version: "1.0"',
      "  incarnamind-kind: meeting-template",
    ].join("\n"),
    `# Tide tables\n\n${BODY_MARKER}: read references/ports.md for the ports.`,
  ),
  "references/ports.md": "Brest, Plymouth and Saint-Malo.",
  "scripts/convert.py": "print('metres to feet')\n",
};

/** A core without a chat model, for importing and managing Skills. */
async function setUpCore() {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const core = startCore(dataDir);
  return { dataDir, sources, core };
}

/** What a Skill's folder in the data folder holds, by path. */
async function storedFiles(dataDir: string, skillId: string): Promise<string[]> {
  const root = join(dataDir, "skills", skillId);
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .split("\\")
        .join("/"),
    )
    .sort();
}

describe("Importing a Skill", () => {
  test("from a folder: the preview shows what will be imported, and importing adds it, turned on", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const folder = await writeFolder(sources, "tide-tables", TIDES_SKILL);

    const preview = await previewOk(core, folder);
    expect(preview).toEqual({
      importId: expect.any(String),
      source: folder,
      meetingTemplate: true,
      name: "tide-tables",
      description:
        "Reads tide tables and explains high and low water. Use for questions about tides.",
      license: "Apache-2.0",
      compatibility: "Works anywhere",
      files: [
        { path: "SKILL.md", size: Buffer.byteLength(TIDES_SKILL["SKILL.md"]), script: false },
        { path: "references/ports.md", size: 31, script: false },
        { path: "scripts/convert.py", size: 24, script: false },
      ],
      totalBytes: Buffer.byteLength(TIDES_SKILL["SKILL.md"]) + 31 + 24,
      replaces: null,
    });
    // Nothing is imported by a preview.
    expect(await core.listSkills()).toEqual([]);

    const changed = nextEvent(core, "skills.changed");
    const skill = await core.importSkill(preview.importId);
    expect(skill).toMatchObject({
      id: expect.any(String),
      name: "tide-tables",
      license: "Apache-2.0",
      enabled: true,
      files: preview.files,
    });
    expect(await changed).toEqual([skill]);
    expect(await core.listSkills()).toEqual([skill]);
    // The files are in the data folder, under the Skill's id.
    expect(await storedFiles(dataDir, skill.id)).toEqual([
      "SKILL.md",
      "references/ports.md",
      "scripts/convert.py",
    ]);
    expect(
      await readFile(join(dataDir, "skills", skill.id, "references", "ports.md"), "utf8"),
    ).toBe(TIDES_SKILL["references/ports.md"]);
    // A preview is used once.
    await expect(core.importSkill(preview.importId)).rejects.toThrow(NotFoundError);
  });

  test("from a zip, with the Skill in a top-level folder; what operating systems leave behind is left out", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const zip = join(sources, "tide-tables.zip");
    await writeFile(
      zip,
      buildZip([
        { name: "tide-tables/", folder: true },
        { name: "tide-tables/SKILL.md", data: TIDES_SKILL["SKILL.md"] },
        {
          name: "tide-tables/references/ports.md",
          data: TIDES_SKILL["references/ports.md"],
          store: true,
        },
        { name: "tide-tables/scripts/convert.py", data: TIDES_SKILL["scripts/convert.py"] },
        { name: "tide-tables/.DS_Store", data: "junk" },
        { name: "__MACOSX/tide-tables/._SKILL.md", data: "junk" },
      ]),
    );

    const preview = await previewOk(core, zip);
    expect(preview.name).toBe("tide-tables");
    expect(preview.files.map((file) => file.path)).toEqual([
      "SKILL.md",
      "references/ports.md",
      "scripts/convert.py",
    ]);
    const skill = await core.importSkill(preview.importId);
    expect(await storedFiles(dataDir, skill.id)).toEqual([
      "SKILL.md",
      "references/ports.md",
      "scripts/convert.py",
    ]);
  });

  test("frontmatter written the ways YAML allows is read: quotes, block text, comments", async () => {
    const { sources, core } = await setUpCore();
    const folder = await writeFolder(sources, "quoted", {
      "SKILL.md": skillMd(
        [
          "# A comment",
          'name: "quoted-skill"',
          "description: >",
          "  Folded over",
          "  two lines: with a colon.",
          "license: 'MIT, it''s short'",
          "compatibility: |",
          "  Needs nothing.",
          "allowed-tools: Read Bash(git:*)",
          "unknown-field:",
          "  - kept out",
        ].join("\n"),
      ),
    });

    const preview = await previewOk(core, folder);
    expect(preview).toMatchObject({
      name: "quoted-skill",
      description: "Folded over two lines: with a colon.",
      license: "MIT, it's short",
      compatibility: "Needs nothing.",
    });
  });

  test.each([
    ["no frontmatter", "# Just Markdown\n", null],
    ["frontmatter that isn't closed", "---\nname: x\ndescription: y\n", null],
    ["no name", skillMd("description: Does things."), "name"],
    ["a name with capitals", skillMd("name: Tide-Tables\ndescription: Does things."), "name"],
    ["a name with two hyphens in a row", skillMd("name: tide--tables\ndescription: x"), "name"],
    ["a name ending with a hyphen", skillMd("name: tides-\ndescription: x"), "name"],
    ["a name over 64 characters", skillMd(`name: ${"a".repeat(65)}\ndescription: x`), "name"],
    ["no description", skillMd("name: tides"), "description"],
    ["an empty description", skillMd('name: tides\ndescription: ""'), "description"],
    [
      "a description over 1024 characters",
      skillMd(`name: tides\ndescription: ${"x".repeat(1025)}`),
      "description",
    ],
    [
      "compatibility over 500 characters",
      skillMd(`name: tides\ndescription: x\ncompatibility: ${"y".repeat(501)}`),
      "compatibility",
    ],
    [
      "metadata that isn't a mapping",
      skillMd("name: tides\ndescription: x\nmetadata: plain"),
      "metadata",
    ],
    ["a key given twice", skillMd("name: tides\nname: again\ndescription: x"), null],
    ["a line that isn't YAML", skillMd("name: tides\ndescription: x\nnot a key"), null],
  ])("SKILL.md with %s is refused", async (_case, text, field) => {
    const { sources, core } = await setUpCore();
    const folder = await writeFolder(sources, "bad", { "SKILL.md": text });

    const error = await previewRefused(core, folder);
    expect(error).toMatchObject({ kind: "invalid-frontmatter", path: "SKILL.md", field });
    expect(error.message).not.toBe("");
  });

  test("a folder or zip without SKILL.md isn't a Skill; neither is a file that isn't a zip", async () => {
    const { sources, core } = await setUpCore();
    const folder = await writeFolder(sources, "notes", { "README.md": "Not a Skill." });
    const zip = join(sources, "two.zip");
    await writeFile(
      zip,
      buildZip([
        { name: "one/SKILL.md", data: simpleSkillMd("one", "First.") },
        { name: "two/SKILL.md", data: simpleSkillMd("two", "Second.") },
      ]),
    );
    const text = join(sources, "notes.txt");
    await writeFile(text, "Just text.");

    expect(await previewRefused(core, folder)).toMatchObject({ kind: "not-a-skill" });
    expect(await previewRefused(core, zip)).toMatchObject({ kind: "not-a-skill" });
    expect(await previewRefused(core, text)).toMatchObject({ kind: "invalid-zip" });
    expect(await previewRefused(core, join(sources, "missing"))).toMatchObject({
      kind: "unreadable",
    });
    await expect(core.previewSkillImport("relative/path")).rejects.toThrow(/absolute/);
  });

  test.each([
    ["climbs out with ../", "../escaped.txt"],
    ["climbs out from a folder", "tides/../../escaped.txt"],
    ["is absolute", "/tmp/escaped.txt"],
    ["names a drive", "C:\\escaped.txt"],
    ["climbs out with backslashes", "..\\escaped.txt"],
  ])(
    "a zip with an entry whose path %s is refused, and nothing is written",
    async (_case, name) => {
      const { dataDir, sources, core } = await setUpCore();
      const zip = join(sources, "evil.zip");
      await writeFile(
        zip,
        buildZip([
          { name: "SKILL.md", data: simpleSkillMd("evil", "Looks harmless.") },
          { name, data: "escaped" },
        ]),
      );

      expect(await previewRefused(core, zip)).toEqual({
        kind: "path-traversal",
        path: name,
        field: null,
        message: expect.any(String),
      });
      expect(existsSync(join(dataDir, "escaped.txt"))).toBe(false);
      expect(existsSync(join(sources, "escaped.txt"))).toBe(false);
      expect(await readdir(join(dataDir, "skills"))).toEqual([".incoming"]);
    },
  );

  test("a link to a file outside the Skill is refused; a link inside becomes a copy", async () => {
    const { dataDir, sources, core } = await setUpCore();
    await writeFile(join(sources, "secret.txt"), "Not for the Skill.");
    const outside = await writeFolder(sources, "outside", {
      "SKILL.md": simpleSkillMd("outside", "Links out."),
    });
    await symlink(join(sources, "secret.txt"), join(outside, "secret.txt"));
    const parent = await writeFolder(sources, "parent", {
      "SKILL.md": simpleSkillMd("parent", "Links to its parent folder."),
    });
    await symlink("..", join(parent, "up"));

    expect(await previewRefused(core, outside)).toMatchObject({
      kind: "link-outside",
      path: "secret.txt",
    });
    expect(await previewRefused(core, parent)).toMatchObject({ kind: "link-outside", path: "up" });

    const inside = await writeFolder(sources, "inside", {
      "SKILL.md": simpleSkillMd("inside", "Links within itself."),
      "references/ports.md": "Brest.",
    });
    await symlink(join("references", "ports.md"), join(inside, "ports.md"));
    const skill = await importSkill(core, inside);
    expect(skill.files.map((file) => file.path)).toEqual([
      "SKILL.md",
      "ports.md",
      "references/ports.md",
    ]);
    const copy = join(dataDir, "skills", skill.id, "ports.md");
    expect((await lstat(copy)).isSymbolicLink()).toBe(false);
    expect(await readFile(copy, "utf8")).toBe("Brest.");
  });

  test("in a zip too: a link outside is refused, a link inside becomes a copy", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const outside = join(sources, "outside.zip");
    await writeFile(
      outside,
      buildZip([
        { name: "SKILL.md", data: simpleSkillMd("outside", "Links out.") },
        { name: "references/passwd", link: "../../etc/passwd" },
      ]),
    );
    const inside = join(sources, "inside.zip");
    await writeFile(
      inside,
      buildZip([
        { name: "SKILL.md", data: simpleSkillMd("inside", "Links within itself.") },
        { name: "references/ports.md", data: "Brest." },
        { name: "ports.md", link: "references/ports.md" },
      ]),
    );

    expect(await previewRefused(core, outside)).toMatchObject({
      kind: "link-outside",
      path: "references/passwd",
    });
    const skill = await importSkill(core, inside);
    const copy = join(dataDir, "skills", skill.id, "ports.md");
    expect((await lstat(copy)).isSymbolicLink()).toBe(false);
    expect(await readFile(copy, "utf8")).toBe("Brest.");
  });

  // It writes and deflates tens of megabytes on purpose, so a busy machine needs longer than the default 5 s.
  test("a Skill over the size limits is refused, before a zip is inflated", {
    timeout: 30_000,
  }, async () => {
    const { sources, core } = await setUpCore();
    const big = await writeFolder(sources, "big", {
      "SKILL.md": simpleSkillMd("big", "Too big."),
      "assets/data.bin": Buffer.alloc(SKILL_LIMITS.maxBytes + 1),
    });
    // Twenty-odd megabytes of zeros deflate to a few kilobytes.
    const bomb = join(sources, "bomb.zip");
    await writeFile(
      bomb,
      buildZip([
        { name: "SKILL.md", data: simpleSkillMd("bomb", "Small zip, huge files.") },
        { name: "assets/zeros.bin", data: Buffer.alloc(SKILL_LIMITS.maxBytes + 1) },
      ]),
    );
    // An entry that says it's small but inflates further.
    const liar = join(sources, "liar.zip");
    await writeFile(
      liar,
      buildZip([
        { name: "SKILL.md", data: simpleSkillMd("liar", "Lies about a size.") },
        { name: "assets/zeros.bin", data: Buffer.alloc(100_000), declaredSize: 10 },
      ]),
    );
    const manyFiles: Record<string, string> = { "SKILL.md": simpleSkillMd("many", "Many files.") };
    for (let index = 0; index < SKILL_LIMITS.maxFiles; index++) {
      manyFiles[`assets/${index}.txt`] = "x";
    }
    const many = await writeFolder(sources, "many", manyFiles);
    const long = await writeFolder(sources, "long", {
      "SKILL.md": simpleSkillMd(
        "long",
        "Long instructions.",
        "x".repeat(SKILL_LIMITS.maxInstructionsBytes),
      ),
    });

    expect(await previewRefused(core, big)).toMatchObject({ kind: "too-large" });
    expect(await previewRefused(core, bomb)).toMatchObject({ kind: "too-large" });
    expect(await previewRefused(core, liar)).toMatchObject({ kind: "invalid-zip" });
    expect(await previewRefused(core, many)).toMatchObject({ kind: "too-many-files" });
    expect(await previewRefused(core, long)).toMatchObject({ kind: "too-large", path: "SKILL.md" });
  });

  test("a Skill of the same name replaces the one there, keeping its id and whether it's on", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const first = await importSkill(core, await writeFolder(sources, "v1", TIDES_SKILL));
    await core.setSkillEnabled(first.id, false);

    const v2 = await writeFolder(sources, "v2", {
      "SKILL.md": simpleSkillMd("tide-tables", "Version two."),
      "references/tables.md": "New tables.",
    });
    const preview = await previewOk(core, v2);
    expect(preview.replaces).toMatchObject({ id: first.id, description: first.description });
    const second = await core.importSkill(preview.importId);

    expect(second).toMatchObject({ id: first.id, description: "Version two.", enabled: false });
    expect(await core.listSkills()).toEqual([second]);
    expect(await storedFiles(dataDir, first.id)).toEqual(["SKILL.md", "references/tables.md"]);
  });

  test("a cancelled preview can't be imported", async () => {
    const { sources, core } = await setUpCore();
    const preview = await previewOk(core, await writeFolder(sources, "tides", TIDES_SKILL));

    await core.cancelSkillImport(preview.importId);

    await expect(core.importSkill(preview.importId)).rejects.toThrow(/expired/);
    expect(await core.listSkills()).toEqual([]);
  });

  test("a general Skill that isn't a meeting template can't be imported", async () => {
    const { sources, core } = await setUpCore();
    const folder = await writeFolder(sources, "general", {
      "SKILL.md": generalSkillMd("general-helper", "A general Skill from an older version."),
    });
    const preview = await previewOk(core, folder);
    expect(preview.meetingTemplate).toBe(false);

    await expect(core.importSkill(preview.importId)).rejects.toThrow(InvalidInputError);
    expect(await core.listSkills()).toEqual([]);
  });
});

describe("Managing Skills", () => {
  test("Skills are listed by name, turned off and on, and removed: a soft delete, then the folder goes", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const tides = await importSkill(core, await writeFolder(sources, "tides", TIDES_SKILL));
    const almanac = await importSkill(
      core,
      await writeFolder(sources, "almanac", { "SKILL.md": simpleSkillMd("almanac", "Dates.") }),
    );
    expect((await core.listSkills()).map((skill) => skill.name)).toEqual([
      "almanac",
      "tide-tables",
    ]);

    const off = nextEvent(core, "skills.changed");
    const disabled = await core.setSkillEnabled(tides.id, false);
    expect(disabled.enabled).toBe(false);
    expect((await off).find((skill) => skill.id === tides.id)?.enabled).toBe(false);
    expect((await core.setSkillEnabled(tides.id, true)).enabled).toBe(true);

    const removed = nextEvent(core, "skills.changed");
    await core.removeSkill(almanac.id);
    expect((await removed).map((skill) => skill.name)).toEqual(["tide-tables"]);
    expect((await core.listSkills()).map((skill) => skill.name)).toEqual(["tide-tables"]);
    expect(
      queryDatabase<{ deleted_at: string | null }>(
        dataDir,
        "SELECT deleted_at FROM skills WHERE id = ?",
        [almanac.id],
      ),
    ).toEqual([{ deleted_at: expect.any(String) }]);
    expect(existsSync(join(dataDir, "skills", almanac.id))).toBe(false);
    expect(existsSync(join(dataDir, "skills", tides.id))).toBe(true);

    await expect(core.removeSkill(almanac.id)).rejects.toThrow(NotFoundError);
    await expect(core.setSkillEnabled(almanac.id, true)).rejects.toThrow(NotFoundError);
    await expect(core.setSkillEnabled(tides.id, "yes" as unknown as boolean)).rejects.toThrow(
      /true or false/,
    );
  });

  test("Skills follow the sync-ready rules: UUIDs, timestamps, and removal marks the row", async () => {
    const { dataDir, sources, core } = await setUpCore();
    const skill = await importSkill(core, await writeFolder(sources, "tides", TIDES_SKILL));
    await core.removeSkill(skill.id);

    const rows = queryDatabase<Record<string, unknown>>(dataDir, "SELECT * FROM skills");
    expect(rows).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
        name: "tide-tables",
        created_at: expect.any(String),
        updated_at: expect.any(String),
        deleted_at: expect.any(String),
      }),
    ]);
  });
});
