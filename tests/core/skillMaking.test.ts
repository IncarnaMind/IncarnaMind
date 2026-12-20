import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core, Skill, SkillDraft } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { BUILT_IN_SKILLS_DIR, previewOk, simpleSkillMd, writeFolder } from "../helpers/skills";

const DRAFT: SkillDraft = {
  name: "Supplier contract review",
  description: "Checks a supplier contract and cites each finding. Use when asked to review one.",
  steps: "1. Note the parties and the term.\n2. Check the liability cap.\n3. Cite the page.",
};

async function setUp() {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  return { dataDir, core };
}

async function created(core: Core, draft: SkillDraft = DRAFT): Promise<Skill> {
  const result = await core.createSkill(draft);
  if (!result.ok) throw new Error(`Not saved: ${result.problem}`);
  return result.skill;
}

describe("Writing a meeting template", () => {
  test("a new template is written in the format, turned on, and listed", async () => {
    const { core } = await setUp();

    const skill = await created(core);

    expect(skill).toMatchObject({
      name: "supplier-contract-review",
      description: DRAFT.description,
      enabled: true,
      builtIn: false,
      meetingTemplate: true,
    });
    expect(skill.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect((await core.listSkills()).map((each) => each.name)).toContain(
      "supplier-contract-review",
    );
    expect(await core.getSkillDraft(skill.id)).toEqual({
      name: "supplier-contract-review",
      description: DRAFT.description,
      steps: DRAFT.steps,
    });
  });

  test("a name another template has isn't taken, built-in or the User's; an empty field says which", async () => {
    const { core } = await setUp();
    await created(core);

    expect(await core.createSkill(DRAFT)).toEqual({ ok: false, problem: "name-taken" });
    expect(await core.createSkill({ ...DRAFT, name: "Supplier Contract Review!" })).toEqual({
      ok: false,
      problem: "name-taken",
    });
    expect(await core.createSkill({ ...DRAFT, name: "  " })).toEqual({
      ok: false,
      problem: "invalid-name",
    });
    expect(await core.createSkill({ ...DRAFT, name: "合同审查" })).toEqual({
      ok: false,
      problem: "invalid-name",
    });
    expect(await core.createSkill({ ...DRAFT, name: "other", description: " " })).toEqual({
      ok: false,
      problem: "no-description",
    });
    expect(
      await core.createSkill({ ...DRAFT, name: "other", description: "x".repeat(1025) }),
    ).toEqual({ ok: false, problem: "description-too-long" });
    expect(await core.createSkill({ ...DRAFT, name: "other", steps: "\n" })).toEqual({
      ok: false,
      problem: "no-steps",
    });
  });

  test("a description with quotes, colons and a line break is kept as typed on one line", async () => {
    const { core } = await setUp();
    const skill = await created(core, {
      name: "quotes",
      description: 'Use when told "go": then\nstop. 注意 # not a comment',
      steps: "1. Go.",
    });

    expect(skill.description).toBe('Use when told "go": then stop. 注意 # not a comment');
  });

  test("editing keeps the other files, the licence and whether it's on; a rename is checked", async () => {
    const { core } = await setUp();
    const sources = await createTempDataFolder();
    const folder = await writeFolder(sources, "tides", {
      "SKILL.md": `---\nname: tides\ndescription: Reads tides.\nlicense: MIT\nmetadata:\n  incarnamind-kind: meeting-template\n---\n\nRead references/ports.md.\n`,
      "references/ports.md": "Brest.",
    });
    const preview = await previewOk(core, folder);
    const tides = await core.importSkill(preview.importId);
    await core.setSkillEnabled(tides.id, false);
    await created(core);

    expect(
      await core.updateSkill(tides.id, {
        name: "Supplier Contract Review",
        description: "d",
        steps: "s",
      }),
    ).toEqual({ ok: false, problem: "name-taken" });
    const result = await core.updateSkill(tides.id, {
      name: "tide-tables",
      description: "Reads tide tables.",
      steps: "1. Read the ports.",
    });

    expect(result.ok).toBe(true);
    const skill = (await core.listSkills()).find((each) => each.id === tides.id);
    expect(skill).toMatchObject({
      name: "tide-tables",
      description: "Reads tide tables.",
      license: "MIT",
      enabled: false,
    });
    expect(skill?.files.map((file) => file.path)).toEqual(["SKILL.md", "references/ports.md"]);
    expect(await core.getSkillDraft(tides.id)).toMatchObject({ steps: "1. Read the ports." });
  });

  test("editing keeps every frontmatter field this app doesn't know, as written and in place", async () => {
    const { core, dataDir } = await setUp();
    const sources = await createTempDataFolder();
    const frontmatter = [
      "name: legal-review",
      "description: >",
      "  Reviews a contract.",
      "  Use for legal questions.",
      "allowed-tools: Read",
      "x-team: legal",
      "license: MIT",
      "metadata:",
      '  author: "Dana"',
      "  incarnamind-kind: meeting-template",
    ].join("\n");
    const folder = await writeFolder(sources, "legal", {
      "SKILL.md": `---\n${frontmatter}\n---\n\nOld steps.\n`,
    });
    const skill = await core.importSkill((await previewOk(core, folder)).importId);

    const result = await core.updateSkill(skill.id, {
      name: "legal-review",
      description: "Reviews a supplier contract.",
      steps: "1. New step.",
    });

    expect(result.ok).toBe(true);
    const text = await readFile(join(dataDir, "skills", skill.id, "SKILL.md"), "utf8");
    expect(text).toBe(
      `---\nname: legal-review\ndescription: "Reviews a supplier contract."\nallowed-tools: Read\nx-team: legal\nlicense: MIT\nmetadata:\n  author: "Dana"\n  incarnamind-kind: meeting-template\n---\n\n1. New step.\n`,
    );
  });

  test("a rename and an unchanged description leave the other lines alone", async () => {
    const { core, dataDir } = await setUp();
    const sources = await createTempDataFolder();
    const folder = await writeFolder(sources, "legal", {
      "SKILL.md": `---\nname: legal-review\ndescription: Reviews a contract.\nx-team: legal\nmetadata:\n  incarnamind-kind: meeting-template\n---\n\nSteps.\n`,
    });
    const skill = await core.importSkill((await previewOk(core, folder)).importId);

    await core.updateSkill(skill.id, {
      name: "Contract Review",
      description: "Reviews a contract.",
      steps: "Steps.",
    });

    const text = await readFile(join(dataDir, "skills", skill.id, "SKILL.md"), "utf8");
    expect(text).toBe(
      `---\nname: contract-review\ndescription: Reviews a contract.\nx-team: legal\nmetadata:\n  incarnamind-kind: meeting-template\n---\n\nSteps.\n`,
    );
  });

  test("a built-in template can't be edited", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { paths: { dataDir, builtInSkills: BUILT_IN_SKILLS_DIR } });
    const builtIn = (await core.listSkills()).find((each) => each.builtIn);

    await expect(core.updateSkill(builtIn?.id ?? "", DRAFT)).rejects.toThrow(/built-in/);
  });
});

describe("Exporting a meeting template as a zip", () => {
  test("the zip imports again with the same preview", async () => {
    const { core } = await setUp();
    const sources = await createTempDataFolder();
    const folder = await writeFolder(sources, "tides", {
      "SKILL.md": simpleSkillMd("tide-tables", "Reads tide tables.", "Read references/ports.md."),
      "references/ports.md": "Brest, Plymouth and Saint-Malo.",
    });
    const original = await previewOk(core, folder);
    const skill = await core.importSkill(original.importId);
    const output = join(await createTempDataFolder(), "out");
    await mkdir(output);
    await core.setOutputLocation(output);

    const saved = await core.saveSkillExport(skill.id);

    expect(saved).toMatchObject({ status: "saved", file: { name: "tide-tables.zip" } });
    if (saved.status !== "saved") return;
    expect((await readFile(saved.file.path)).length).toBeGreaterThan(0);
    const again = await previewOk(core, saved.file.path);
    expect({ ...again, importId: "", source: "", replaces: null }).toEqual({
      ...original,
      importId: "",
      source: "",
      replaces: null,
    });
    expect(again.replaces?.id).toBe(skill.id);
  });

  test("a second export takes the next free name", async () => {
    const { core } = await setUp();
    const skill = await created(core);
    const output = join(await createTempDataFolder(), "out");
    await mkdir(output);
    await core.setOutputLocation(output);

    await core.saveSkillExport(skill.id);
    const second = await core.saveSkillExport(skill.id);

    expect(second).toMatchObject({
      status: "saved",
      file: { name: "supplier-contract-review 2.zip" },
    });
  });
});
