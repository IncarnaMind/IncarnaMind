import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { type Migration, migrations } from "../../src/core/storage/migrations";

const MIGRATIONS_DIR = join(process.cwd(), "src/core/storage/migrations");
const MIGRATION_FILE = /^(\d{4})-[a-z0-9-]+\.ts$/;
const SUPPORT_FILE = /^(?:types|helpers|list-\d{4}-\d{4})\.ts$/;

/** SHA-256 of `{ version, description, sql }[]` for shipped migrations 1..196 taken from main (#4145). */
const SHIPPED_THROUGH_VERSION = 196;
const SHIPPED_MIGRATIONS_SHA256 =
  "6739e12acb640be0b4c0a26efa5ca174bc5d30091b83fae604172c2785aa771a";

interface DiskMigrationFile {
  readonly file: string;
  readonly prefixVersion: number;
  readonly migration: Migration;
}

function validateMigrationLayout(
  files: readonly DiskMigrationFile[],
  orderedList: readonly Migration[],
): string[] {
  const problems: string[] = [];
  const byVersion = new Map<number, DiskMigrationFile>();

  for (const entry of files) {
    if (entry.migration.version !== entry.prefixVersion) {
      problems.push(
        `${entry.file}: filename prefix ${entry.prefixVersion} does not match migration.version ${entry.migration.version}`,
      );
    }
    const existing = byVersion.get(entry.migration.version);
    if (existing !== undefined) {
      problems.push(
        `duplicate migration version ${entry.migration.version} in ${existing.file} and ${entry.file}`,
      );
    } else {
      byVersion.set(entry.migration.version, entry);
    }
  }

  const listedVersions = new Set<number>();
  for (let i = 0; i < orderedList.length; i += 1) {
    const current = orderedList[i];
    if (!current) continue;
    const previous = orderedList[i - 1];
    if (previous && current.version <= previous.version) {
      problems.push(
        `list not strictly increasing: version ${current.version} follows ${previous.version}`,
      );
    }
    listedVersions.add(current.version);
    const diskEntry = byVersion.get(current.version);
    if (!diskEntry) {
      problems.push(
        `listed version ${current.version} has no file in src/core/storage/migrations/`,
      );
    } else if (diskEntry.migration !== current) {
      problems.push(
        `listed version ${current.version} does not match the migration exported by ${diskEntry.file}`,
      );
    }
  }

  for (const [version, entry] of byVersion) {
    if (!listedVersions.has(version)) {
      problems.push(`${entry.file} (version ${version}) is missing from migrations`);
    }
  }

  return problems;
}

describe("migration files layout (#4145)", () => {
  test("every file under src/core/storage/migrations/ matches its number, has a unique version, and is in strictly increasing order", async () => {
    const names = readdirSync(MIGRATIONS_DIR).sort();
    const diskFiles: DiskMigrationFile[] = [];

    for (const file of names) {
      if (SUPPORT_FILE.test(file)) continue;
      const match = MIGRATION_FILE.exec(file);
      expect(match, `unexpected file in src/core/storage/migrations/: ${file}`).not.toBeNull();
      if (!match?.[1]) continue;
      const mod = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as {
        migration?: Migration;
      };
      expect(mod.migration, `${file} must export migration`).toBeDefined();
      if (!mod.migration) continue;
      diskFiles.push({
        file,
        prefixVersion: Number(match[1]),
        migration: mod.migration,
      });
    }

    expect(diskFiles.length).toBeGreaterThanOrEqual(157);
    expect(validateMigrationLayout(diskFiles, migrations)).toEqual([]);
  });

  test("catches duplicate versions, omitted files, out-of-order lists, and filename/version mismatches", () => {
    const m1: Migration = { version: 1, description: "one", sql: "SELECT 1;" };
    const m2: Migration = { version: 2, description: "two", sql: "SELECT 2;" };
    const m2Dup: Migration = { version: 2, description: "two again", sql: "SELECT 2;" };
    const m3: Migration = { version: 3, description: "three", sql: "SELECT 3;" };

    expect(
      validateMigrationLayout(
        [
          { file: "0001-one.ts", prefixVersion: 1, migration: m1 },
          { file: "0002-two.ts", prefixVersion: 2, migration: m2 },
          { file: "0002-two-again.ts", prefixVersion: 2, migration: m2Dup },
        ],
        [m1, m2],
      ).some((msg) => msg.includes("duplicate migration version 2")),
    ).toBe(true);

    expect(
      validateMigrationLayout(
        [
          { file: "0001-one.ts", prefixVersion: 1, migration: m1 },
          { file: "0002-two.ts", prefixVersion: 2, migration: m2 },
          { file: "0003-three.ts", prefixVersion: 3, migration: m3 },
        ],
        [m1, m2],
      ).some((msg) => msg.includes("0003-three.ts") && msg.includes("missing from migrations")),
    ).toBe(true);

    expect(
      validateMigrationLayout(
        [
          { file: "0001-one.ts", prefixVersion: 1, migration: m1 },
          { file: "0002-two.ts", prefixVersion: 2, migration: m2 },
        ],
        [m2, m1],
      ).some((msg) => msg.includes("not strictly increasing")),
    ).toBe(true);

    expect(
      validateMigrationLayout(
        [{ file: "0001-wrong.ts", prefixVersion: 1, migration: m2 }],
        [m2],
      ).some((msg) => msg.includes("filename prefix 1 does not match migration.version 2")),
    ).toBe(true);
  });

  test("keeps every shipped migration through version 196 byte-for-byte identical to main", () => {
    const shipped = migrations
      .filter((m) => m.version <= SHIPPED_THROUGH_VERSION)
      .map(({ version, description, sql }) => ({ version, description, sql }));
    const actualHash = createHash("sha256").update(JSON.stringify(shipped), "utf8").digest("hex");
    expect(shipped.length).toBe(157);
    expect(actualHash).toBe(SHIPPED_MIGRATIONS_SHA256);
  });
});
