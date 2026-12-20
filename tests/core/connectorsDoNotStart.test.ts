import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { openDatabase } from "../../src/core/storage";
import {
  createMemoryKeychain,
  createTempDataFolder,
  queryDatabase,
  startCore,
} from "../helpers/core";
import { BUILT_IN_SKILLS_DIR, generalSkillMd } from "../helpers/skills";

describe("A data folder from an earlier version with Connectors and general Skills", () => {
  test("opens with every Document, Note and meeting template intact, general Skills unlisted, and legacy rows and secrets untouched", async () => {
    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const errors: { event: string; fields: unknown }[] = [];
    const log: Logger = {
      info: () => {},
      warn: () => {},
      error: (event, fields) => errors.push({ event, fields }),
    };

    // Seed a Document, a Note, and built-in meeting templates through the current core.
    const first = startCore(dataDir, {
      keychain,
      paths: { dataDir, builtInSkills: BUILT_IN_SKILLS_DIR },
      log,
    });
    const docPath = join(await createTempDataFolder(), "harbour.txt");
    await writeFile(docPath, "High tide at Brest is 06:14 UTC.\n");
    const added = await first.addDocuments([docPath]);
    const documentId = added.documents[0]?.id ?? "";
    expect(documentId).not.toBe("");
    const mind = await first.createMind({ title: "Harbour notes" });
    const createdTemplate = await first.createSkill({
      name: "harbour-sync",
      description: "Weekly harbour sync template.",
      steps: "- **Tides**\n- **Berths**",
    });
    expect(createdTemplate.ok).toBe(true);
    first.close();

    // Seed rows an earlier version would have left: enabled local and remote Connectors,
    // their keychain secret, a user-made general Skill and a removed built-in general Skill,
    // plus the general Skill's files on disk.
    const now = "2026-09-01T10:00:00.000Z";
    const localConnectorId = "11111111-1111-4111-8111-111111111111";
    const remoteConnectorId = "22222222-2222-4222-8222-222222222222";
    const generalSkillId = "33333333-3333-4333-8333-333333333333";
    const oldBuiltInSkillId = "44444444-4444-4444-8444-444444444444";

    await keychain.set(`connector:${remoteConnectorId}:token`, "legacy-remote-token");
    const generalSkillMdText = generalSkillMd(
      "weekly-harbour-summary",
      "Summarises the week at the harbour.",
      "1. Check berth logs.",
    );
    const generalSkillDir = join(dataDir, "skills", generalSkillId);
    await mkdir(generalSkillDir, { recursive: true });
    await writeFile(join(generalSkillDir, "SKILL.md"), generalSkillMdText);

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run(
        `INSERT INTO connectors (id, name, transport, config, enabled, created_at, updated_at)
         VALUES (?, ?, 'stdio', ?, 1, ?, ?), (?, ?, 'http', ?, 1, ?, ?)`,
        [
          localConnectorId,
          "Local Tides",
          JSON.stringify({ command: "nonexistent-command", args: [] }),
          now,
          now,
          remoteConnectorId,
          "Remote Tides",
          JSON.stringify({ url: "https://tides.example.test/mcp" }),
          now,
          now,
        ],
      );
      db.run(
        `INSERT INTO skills (id, name, description, license, compatibility, files, enabled,
           built_in, built_in_digest, meeting_template, created_at, updated_at)
         VALUES (?, ?, ?, NULL, NULL, ?, 1, 0, NULL, 0, ?, ?),
                (?, ?, ?, 'Apache-2.0', NULL, ?, 1, 1, 'old-digest', 0, ?, ?)`,
        [
          generalSkillId,
          "weekly-harbour-summary",
          "Summarises the week at the harbour.",
          JSON.stringify([
            { path: "SKILL.md", size: Buffer.byteLength(generalSkillMdText), script: false },
          ]),
          now,
          now,
          oldBuiltInSkillId,
          "summarise-document",
          "Summarizes a Document.",
          JSON.stringify([{ path: "SKILL.md", size: 42, script: false }]),
          now,
          now,
        ],
      );
    } finally {
      db.close();
    }

    // Reopen on the legacy data folder: nothing errors, no Connector starts, and all
    // Documents, Notes and meeting templates stay available while general Skills are unlisted.
    const reopened = startCore(dataDir, {
      keychain,
      paths: { dataDir, builtInSkills: BUILT_IN_SKILLS_DIR },
      log,
    });
    try {
      expect(errors).toEqual([]);
      const docs = await reopened.listDocuments();
      expect(docs.map((doc) => doc.id)).toContain(documentId);
      const minds = await reopened.listMinds();
      expect(minds.map((item) => item.id)).toContain(mind.id);
      const listedSkills = await reopened.listSkills();
      expect(listedSkills.every((skill) => skill.meetingTemplate)).toBe(true);
      expect(listedSkills.map((skill) => skill.name)).toContain("harbour-sync");
      expect(listedSkills.map((skill) => skill.name)).toContain("meeting-team");
      expect(listedSkills.map((skill) => skill.name)).not.toContain("weekly-harbour-summary");
      expect(listedSkills.map((skill) => skill.name)).not.toContain("summarise-document");
    } finally {
      reopened.close();
    }

    // Legacy rows, files and secrets remain untouched in the data folder.
    expect(
      queryDatabase<{ id: string; enabled: number }>(
        dataDir,
        "SELECT id, enabled FROM connectors WHERE deleted_at IS NULL ORDER BY id",
      ),
    ).toEqual([
      { id: localConnectorId, enabled: 1 },
      { id: remoteConnectorId, enabled: 1 },
    ]);
    expect(
      queryDatabase<{ id: string; name: string; meeting_template: number }>(
        dataDir,
        "SELECT id, name, meeting_template FROM skills WHERE id IN (?, ?) AND deleted_at IS NULL ORDER BY id",
        [generalSkillId, oldBuiltInSkillId],
      ),
    ).toEqual([
      { id: generalSkillId, name: "weekly-harbour-summary", meeting_template: 0 },
      { id: oldBuiltInSkillId, name: "summarise-document", meeting_template: 0 },
    ]);
    expect(existsSync(join(generalSkillDir, "SKILL.md"))).toBe(true);
    expect(await readFile(join(generalSkillDir, "SKILL.md"), "utf8")).toBe(generalSkillMdText);
    expect(await keychain.get(`connector:${remoteConnectorId}:token`)).toBe("legacy-remote-token");
  });
});
