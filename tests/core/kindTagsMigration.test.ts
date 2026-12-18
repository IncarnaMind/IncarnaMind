/**
 * Migration 140 (#2339): a preset Tag of a kind becomes that kind's Tag, shown in the interface's
 * language unless the User changed it; a Tag tagging made under a kind's name is merged into it;
 * the User's own Tags stay as they are; and an uncertain Tag waits in the Review instead of on
 * its Document. Through the core's public interface once migrated.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createTempDataFolder, enableBackgroundTaggingForTests, startCore } from "../helpers/core";

enableBackgroundTaggingForTests();

const AT = "2026-11-01T09:00:00.000Z";

describe("Migration 140: kinds and uncertain Tags", () => {
  // protects=two Tags merged into one kind on one Document leave one link to it, the User's where one is theirs, and a kind's Tag the User took off a Document stays off; fails_when=the migration stops on two links to the kind (and the app can't start), or tagging's link puts back what the User took off; no_claim=which Tags count as a kind's.
  test("two merged into one kind leave one link, and one the User took off stays off", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((each) => each.version <= 139),
    );
    const id = () => randomUUID();
    const tag = { report: id(), reports: id(), chineseReport: id() };
    for (const [tagId, name, description, preset, at] of [
      [
        tag.report,
        "Report",
        "A report of findings, analysis or progress, such as a business, technical, financial or government report.",
        "report",
        AT,
      ],
      [tag.reports, "Reports", "", null, AT],
      [tag.chineseReport, "报告", "", null, "2026-11-02T09:00:00.000Z"],
    ] as const)
      db.run(
        `INSERT INTO tags (id, name, description, preset, made_by_user, colour, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'blue', ?, ?)`,
        [tagId, name, description, preset, at, at],
      );
    const doc = { both: id(), mine: id(), off: id() };
    for (const [docId, name] of [
      [doc.both, "Q1 report"],
      [doc.mine, "Q2 report"],
      [doc.off, "Q3 report"],
    ] as const)
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, tagging_status, created_at, updated_at)
         VALUES (?, ?, ?, 'markdown', 10, 'ready', 'tagged', ?, ?)`,
        [docId, `hash-${name}`, name, AT, AT],
      );
    const links: [string, string, string, string | null, string][] = [
      // document, Tag, source, deleted_at, created_at
      [doc.both, tag.reports, "automatic", null, "2026-11-03T09:00:00.000Z"],
      [doc.both, tag.chineseReport, "automatic", null, "2026-11-02T09:00:00.000Z"],
      [doc.mine, tag.reports, "automatic", null, AT],
      [doc.mine, tag.chineseReport, "user", null, "2026-11-04T09:00:00.000Z"],
      [doc.off, tag.report, "user", "2026-11-05T09:00:00.000Z", AT],
      [doc.off, tag.reports, "automatic", null, AT],
    ];
    for (const [documentId, tagId, source, deletedAt, at] of links)
      db.run(
        `INSERT INTO document_tags (id, document_id, tag_id, source, needs_review, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
        [randomUUID(), documentId, tagId, source, at, at, deletedAt],
      );
    db.close();

    const core = startCore(dataDir);
    const linksOf = async (documentId: string) =>
      (await core.listDocuments())
        .find((each) => each.id === documentId)
        ?.tags.map((link) => [link.tagId, link.source]);

    expect(await linksOf(doc.both)).toEqual([[tag.report, "automatic"]]);
    expect(await linksOf(doc.mine)).toEqual([[tag.report, "user"]]);
    expect(await linksOf(doc.off)).toEqual([]);
    expect((await core.listTags()).filter((each) => each.kind === "report")).toHaveLength(1);
  });

  // protects=the User's own Tag under any of a kind's names, a plural or another word for it, in either language, is that kind's Tag before tagging's, which merges into it; fails_when=the User's "Contracts" is passed over while tagging's "agreements" becomes the kind; no_claim=the kinds' words.
  test("the User's own Tag under any of a kind's names is the kind's Tag: Contracts, 信件", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((each) => each.version <= 139),
    );
    const id = () => randomUUID();
    const tag = { contracts: id(), agreements: id(), letters: id() };
    for (const [tagId, name, byUser, at] of [
      [tag.agreements, "agreements", 0, AT],
      [tag.contracts, "Contracts", 1, "2026-11-02T09:00:00.000Z"],
      [tag.letters, "信件", 1, AT],
    ] as const)
      db.run(
        `INSERT INTO tags (id, name, description, preset, made_by_user, colour, created_at, updated_at)
         VALUES (?, ?, '', NULL, ?, 'green', ?, ?)`,
        [tagId, name, byUser, at, at],
      );
    db.close();

    const listed = await startCore(dataDir).listTags();

    expect(listed.find((each) => each.id === tag.contracts)).toMatchObject({
      kind: "contract",
      name: "Contracts",
    });
    expect(listed.find((each) => each.id === tag.letters)).toMatchObject({
      kind: "letter",
      name: "信件",
    });
    expect(listed.find((each) => each.id === tag.agreements)).toBeUndefined();
  });

  // protects=a Document deleted before the update comes back from Recently deleted with one link to each kind's Tag, its tagging's included, and none to a merged Tag; fails_when=its restore fails on two links to one kind's Tag, or brings back a link to a merged Tag; no_claim=which Tags count as a kind's.
  test("a Document deleted before the update comes back with one link to the kind's Tag", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((each) => each.version <= 139),
    );
    const id = () => randomUUID();
    const tag = { report: id(), reports: id(), chineseReport: id() };
    for (const [tagId, name, description, preset] of [
      [
        tag.report,
        "Report",
        "A report of findings, analysis or progress, such as a business, technical, financial or government report.",
        "report",
      ],
      [tag.reports, "Reports", "", null],
      [tag.chineseReport, "报告", "", null],
    ] as const)
      db.run(
        `INSERT INTO tags (id, name, description, preset, made_by_user, colour, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'blue', ?, ?)`,
        [tagId, name, description, preset, AT, AT],
      );
    const deletedAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const doc = { mine: id(), tagged: id() };
    for (const [docId, name] of [
      [doc.mine, "Q1 report"],
      [doc.tagged, "Q2 report"],
    ] as const)
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, tagging_status, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, 'markdown', 10, 'ready', 'tagged', ?, ?, ?)`,
        [docId, `hash-${name}`, name, AT, deletedAt, deletedAt],
      );
    for (const [documentId, tagId, source] of [
      [doc.mine, tag.reports, "user"],
      [doc.mine, tag.chineseReport, "user"],
      [doc.tagged, tag.reports, "automatic"],
    ] as const)
      db.run(
        `INSERT INTO document_tags (id, document_id, tag_id, source, needs_review, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
        [randomUUID(), documentId, tagId, source, AT, deletedAt, deletedAt],
      );
    db.close();

    const core = startCore(dataDir);
    await core.restore([
      { kind: "document", id: doc.mine },
      { kind: "document", id: doc.tagged },
    ]);

    const linksOf = async (documentId: string) =>
      (await core.listDocuments())
        .find((each) => each.id === documentId)
        ?.tags.map((link) => [link.tagId, link.source]);
    expect(await linksOf(doc.mine)).toEqual([[tag.report, "user"]]);
    expect(await linksOf(doc.tagged)).toEqual([[tag.report, "automatic"]]);
  });

  // protects=the User's own Tag named as a kind becomes that kind's Tag, keeping their words, and what tagging made under the kind's name merges into it, so the Library never shows two Tags of that name; fails_when=tagging's Tag becomes the kind's and the User's stays beside it; no_claim=the kinds' words.
  test("the User's own Tag named as a kind is the kind's Tag, and tagging's merges into it", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((each) => each.version <= 139),
    );
    const mine = randomUUID();
    const made = randomUUID();
    for (const [tagId, name, description, byUser, at] of [
      [made, "letters", "Made by tagging.", 0, AT],
      [mine, "Letter", "Letters I keep.", 1, "2026-11-02T09:00:00.000Z"],
    ] as const)
      db.run(
        `INSERT INTO tags (id, name, description, preset, made_by_user, colour, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, 'green', ?, ?)`,
        [tagId, name, description, byUser, at, at],
      );
    db.close();

    const core = startCore(dataDir);
    const listed = await core.listTags();

    expect(listed.filter((each) => each.kind === "letter")).toEqual([
      expect.objectContaining({ id: mine, name: "Letter", description: "Letters I keep." }),
    ]);
    expect(listed.find((each) => each.id === made)).toBeUndefined();
  });
});
