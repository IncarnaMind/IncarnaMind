import { mkdir, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { type CoreApi, NotFoundError } from "../../src/core";
import { createCitedVersionsIndex } from "../../src/core/answers/citedVersionsIndex";
import { markdownUnits } from "../../src/core/documents/formats/text";
import { MAX_IMAGE_BYTES } from "../../src/core/documents/obsidianVaultImages";
import { migrate, openDatabase } from "../../src/core/storage";
import { checkedResult } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const FIXTURE_PNG = resolve(__dirname, "../fixtures/obsidian-vault/diagram.png");

/** Rewrites a Document's stored state in SQLite to look as `main` (pre-#576) stored it. */
function rewriteAsPreUpgradeMain(
  dataDir: string,
  documentId: string,
  contentHash: string,
  rawNote: string,
): ReturnType<typeof markdownUnits> {
  const rawUnits = markdownUnits(rawNote);
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  const at = new Date().toISOString();
  db.transaction(() => {
    db.run("UPDATE documents SET vault_root = NULL, aliases = NULL WHERE id = ?", [documentId]);
    db.run("DELETE FROM document_pages WHERE document_id = ?", [documentId]);
    for (const unit of rawUnits) {
      db.run(
        `INSERT INTO document_pages
           (id, document_id, content_hash, page, text, kind, label, anchors, version_at, prior_reading, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          crypto.randomUUID(),
          documentId,
          contentHash,
          BigInt(unit.page),
          unit.text,
          unit.kind,
          unit.label ? JSON.stringify(unit.label) : null,
          unit.anchors ? JSON.stringify(unit.anchors) : null,
          at,
          at,
          at,
        ],
      );
    }
  });
  db.close();
  return rawUnits;
}

describe("Obsidian upgrade lifecycle, guards and edge cases (#576)", () => {
  test("carries pre-upgrade Citations and highlights across upgrade, restart+cleanup, edit, revert, and .obsidian off/on", async () => {
    const vault = await createSourceFolder();
    await writeFile(join(vault, "diagram.png"), await readFile(FIXTURE_PNG));
    await writeSourceFile(vault, "Alice Smith.md", "# Alice Smith\n\nBio.\n");
    await writeSourceFile(vault, "Target Note.md", "# Target Note\n\nBudget.\n");

    const rawNote = [
      "---",
      "title: Secret Plan",
      "aliases: [Lifecycle Alias]",
      "---",
      "",
      "# Acme",
      "",
      "The invoice was paid in full on time.",
      "The decision with [[Alice Smith]] about the budget was final.",
      "Review the [[Target Note|quarterly budget]] before approval.",
      "Keep the ==approved cap== in every draft.",
      "See ![[diagram.png|100]] below.",
      "%%internal audit note%%",
      "",
      "> [!note] Key Rule",
      "> Follow this rule strictly.",
      "",
      "| Picture | Name | Count |",
      "| --- | --- | --- |",
      "| ![[diagram.png\\|80]] | Whiskers | 42 |",
      "",
      "# Bolt",
      "",
      "The invoice was paid in full on time.",
      "Bolt keeps separate ledgers.",
      "",
      "# Meeting with [[Alice Smith]]",
      "",
      "Agenda finalized for next Tuesday.",
    ].join("\n");
    const notePath = await writeSourceFile(vault, "Lifecycle.md", rawNote);

    // Step 0: Build a Library with main's reading (no .obsidian yet -> vault_root NULL, raw units).
    const dataDir = await createTempDataFolder();
    const initial = await startCore(dataDir);
    const docs = await linkAndProcess(initial, vault);
    const doc = docs.find((d) => d.path === notePath);
    expect(doc).toBeDefined();
    if (!doc) return;
    const v1Hash = doc.contentHash;
    const rawUnits = markdownUnits(rawNote);
    expect(rawUnits.map((u) => u.page)).toEqual([1, 2, 3, 4]);

    // Make 11 Citations covering every construct, including the repeated sentence in FIRST section (# Acme, Unit 2).
    interface Spec {
      id: string;
      unit: number;
      quote: string;
      hiddenAfterEdit: boolean;
      quotedWords?: string;
    }
    const specs: readonly Spec[] = [
      {
        id: "frontMatter",
        unit: 1,
        quote: "title: Secret Plan",
        hiddenAfterEdit: true,
        quotedWords: "Secret Plan",
      },
      {
        id: "repeatedInAcme",
        unit: 2,
        quote: "The invoice was paid in full on time.",
        hiddenAfterEdit: false,
      },
      {
        id: "link",
        unit: 2,
        quote: "The decision with [[Alice Smith]] about the budget was final.",
        hiddenAfterEdit: false,
        quotedWords: "[[Alice Smith]]",
      },
      {
        id: "aliasLink",
        unit: 2,
        quote: "Review the [[Target Note|quarterly budget]] before approval.",
        hiddenAfterEdit: false,
      },
      { id: "aliasTarget", unit: 2, quote: "Target Note|quarterly budget", hiddenAfterEdit: true },
      {
        id: "highlight",
        unit: 2,
        quote: "Keep the ==approved cap== in every draft.",
        hiddenAfterEdit: false,
      },
      { id: "embed", unit: 2, quote: "See ![[diagram.png|100]] below.", hiddenAfterEdit: false },
      {
        id: "comment",
        unit: 2,
        quote: "%%internal audit note%%",
        hiddenAfterEdit: true,
        quotedWords: "internal audit note",
      },
      { id: "callout", unit: 2, quote: "> [!note] Key Rule", hiddenAfterEdit: false },
      {
        id: "tablePic",
        unit: 2,
        quote: "| ![[diagram.png\\|80]] | Whiskers | 42 |",
        hiddenAfterEdit: false,
      },
      { id: "boltPlain", unit: 3, quote: "Bolt keeps separate ledgers.", hiddenAfterEdit: false },
      {
        id: "linkedHeading",
        unit: 4,
        quote: "Agenda finalized for next Tuesday.",
        hiddenAfterEdit: false,
      },
    ];

    const citedList: {
      spec: Spec;
      attrs: {
        number: number;
        documentId: string;
        documentName: string;
        contentHash: string;
        passageId: string | null;
        pageFrom: number | null;
        pageTo: number | null;
        quote: string;
        location: Awaited<ReturnType<CoreApi["citeSelection"]>>["location"];
        check: "found";
        checkReason: null;
        quotedWords?: { answer: { text: string; found: boolean }[]; closest: null };
      };
    }[] = [];
    for (const [idx, spec] of specs.entries()) {
      const cited = await initial.citeSelection({
        documentId: doc.id,
        parts: [{ unit: spec.unit, text: spec.quote }],
      });
      expect(cited.check, `initial cite ${spec.id}`).toBe("found");
      expect(cited.pageFrom).toBe(spec.unit);
      citedList.push({
        spec,
        attrs: {
          number: idx + 1,
          documentId: doc.id,
          documentName: doc.name,
          contentHash: v1Hash,
          passageId: cited.passageId,
          pageFrom: cited.pageFrom,
          pageTo: cited.pageTo,
          quote: cited.quote,
          location: cited.location,
          check: "found" as const,
          checkReason: null,
          ...(spec.quotedWords
            ? { quotedWords: { answer: [{ text: spec.quotedWords, found: true }], closest: null } }
            : {}),
        },
      });
    }

    const mind = await initial.createMind({ title: "Lifecycle Mind" });
    const client = await connectToMind(initial, mind.id);
    writeMind(
      client,
      citedList.map(({ attrs }) => ({
        type: "paragraph",
        content: [
          { type: "text", text: "Claim " },
          { type: "citation", attrs },
        ],
      })),
    );
    await client.settled();

    // Two highlights created on main: one with [[Alice Smith]] + note, one on the repeated sentence in # Acme.
    const annLink = await initial.createAnnotation({
      documentId: doc.id,
      colour: "yellow",
      parts: [{ unit: 2, text: "The decision with [[Alice Smith]] about the budget was final." }],
      note: "Final budget decision",
    });
    const annAcme = await initial.createAnnotation({
      documentId: doc.id,
      colour: "blue",
      parts: [{ unit: 2, text: "The invoice was paid in full on time." }],
      note: "Acme invoice",
    });
    expect(annLink.pageFrom).toBe(2);
    expect(annAcme.pageFrom).toBe(2);
    await initial.close();

    // Add .obsidian while closed, simulating an already-linked vault upgraded to #576.
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(join(vault, ".obsidian", "app.json"), "{}");

    const headingFor = (unit: number, vaultMode: boolean): string | undefined => {
      if (unit === 1) return undefined;
      if (unit === 2) return "Acme";
      if (unit === 3) return "Bolt";
      return vaultMode ? "Meeting with Alice Smith" : "Meeting with [[Alice Smith]]";
    };

    const assertStep = async (
      core: CoreApi,
      label: string,
      opts: { vaultMode: boolean; edited: boolean },
    ) => {
      for (const { spec, attrs } of citedList) {
        const res = checkedResult(
          await core.recheckCitation({
            mindId: mind.id,
            documentId: doc.id,
            contentHash: v1Hash,
            pageFrom: attrs.pageFrom,
            pageTo: attrs.pageTo,
            quote: attrs.quote,
            location: attrs.location,
            ...(attrs.quotedWords ? { quotedWords: attrs.quotedWords } : {}),
          }),
        );
        if (opts.edited && opts.vaultMode && spec.hiddenAfterEdit) {
          expect(res.check, `${label}:${spec.id} current`).toBe("not-found");
          expect(res.inQuotedVersion?.check, `${label}:${spec.id} inQuotedVersion`).toBe("found");
        } else {
          expect(res.check, `${label}:${spec.id} check`).toBe("found");
          expect(res.pageFrom, `${label}:${spec.id} page`).toBe(spec.unit);
          const expectedHeading = headingFor(spec.unit, opts.vaultMode && !spec.hiddenAfterEdit);
          if (expectedHeading) {
            expect(res.location, `${label}:${spec.id} location`).toMatchObject({
              kind: "section",
              heading: expectedHeading,
            });
          }
        }
      }

      const anns = await core.listAnnotations(doc.id);
      const gotLink = anns.find((a) => a.id === annLink.id);
      const gotAcme = anns.find((a) => a.id === annAcme.id);
      expect(gotLink?.missing, `${label}:annLink missing`).toBe(false);
      expect(gotLink?.pageFrom, `${label}:annLink page`).toBe(2);
      expect(gotLink?.location, `${label}:annLink location`).toMatchObject({
        kind: "section",
        heading: "Acme",
      });
      expect(gotLink?.quote, `${label}:annLink quote`).toBe(
        opts.vaultMode
          ? "The decision with Alice Smith about the budget was final."
          : "The decision with [[Alice Smith]] about the budget was final.",
      );
      expect(gotAcme?.missing, `${label}:annAcme missing`).toBe(false);
      expect(gotAcme?.pageFrom, `${label}:annAcme page`).toBe(2);
      expect(gotAcme?.location, `${label}:annAcme location`).toMatchObject({
        kind: "section",
        heading: "Acme",
      });
    };

    // Step 1: Upgrade.
    const step1 = await startCore(dataDir);
    await step1.reconcileDocuments();
    await waitForProcessing(step1, [doc.id]);
    await assertStep(step1, "1-upgrade", { vaultMode: true, edited: false });
    await step1.close();

    // Step 2: Restart with clean-up (startCore runs collectOldVersions & collectUnusedPriorPages).
    const step2 = await startCore(dataDir);
    await assertStep(step2, "2-restart-cleanup", { vaultMode: true, edited: false });

    // Step 3: Add a new section at the end of the file (new content_hash).
    const editedNote = `${rawNote}\n\n# Appendix\n\nAdditional notes appended later.\n`;
    await writeFile(notePath, editedNote);
    await step2.reconcileDocuments();
    await waitForProcessing(step2, [doc.id]);
    await assertStep(step2, "3-edited", { vaultMode: true, edited: true });

    // Step 4: Put the file back to original v1 (Blocker 4: kept reading must survive returning to v1).
    await writeFile(notePath, rawNote);
    await step2.reconcileDocuments();
    await waitForProcessing(step2, [doc.id]);
    await assertStep(step2, "4-reverted", { vaultMode: true, edited: false });

    // Step 5: Remove .obsidian.
    await rm(join(vault, ".obsidian"), { recursive: true, force: true });
    await step2.reconcileDocuments();
    await waitForProcessing(step2, [doc.id]);
    await assertStep(step2, "5-obsidian-removed", { vaultMode: false, edited: false });

    // Step 6: Put .obsidian back.
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await step2.reconcileDocuments();
    await waitForProcessing(step2, [doc.id]);
    await assertStep(step2, "6-obsidian-back", { vaultMode: true, edited: false });

    await step2.close();
  });

  test("preserves an older Citation on a front-matter-only note after upgrade (Blocker 5)", async () => {
    const vault = await createSourceFolder();
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    const rawNote = "---\ntitle: Secret Plan\n---\n";
    const notePath = await writeSourceFile(vault, "MetaOnly.md", rawNote);

    const dataDir = await createTempDataFolder();
    const first = await startCore(dataDir);
    const [doc] = await linkAndProcess(first, vault);
    expect(doc?.path).toBe(notePath);
    if (!doc) return;

    const mind = await first.createMind({ title: "Meta Mind" });
    const client = await connectToMind(first, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          {
            type: "citation",
            attrs: {
              number: 1,
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              passageId: null,
              pageFrom: 1,
              pageTo: 1,
              quote: "title: Secret Plan",
              location: { kind: "section", heading: null },
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();
    await first.close();

    rewriteAsPreUpgradeMain(dataDir, doc.id, doc.contentHash, rawNote);

    const upgraded = await startCore(dataDir);
    await upgraded.reconcileDocuments();
    await waitForProcessing(upgraded, [doc.id]);

    const res = checkedResult(
      await upgraded.recheckCitation({
        mindId: mind.id,
        documentId: doc.id,
        contentHash: doc.contentHash,
        pageFrom: 1,
        pageTo: 1,
        quote: "title: Secret Plan",
        location: { kind: "section", heading: null },
        quotedWords: { answer: [{ text: "Secret Plan", found: true }], closest: null },
      }),
    );
    expect(res.check).toBe("found");
    expect(res.pageFrom).toBe(1);
    await upgraded.close();
  });

  test("addDocuments on a note inside a linked vault reads it as a vault note, and colon note names resolve safely", async () => {
    const vault = await createSourceFolder();
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    const core = await startCore(await createTempDataFolder());
    await linkAndProcess(core, vault);

    const manualPath = await writeSourceFile(
      vault,
      "Manual.md",
      "---\naliases: [Manual Alias]\n---\n\nSee [[Re: Budget]] and [[C: notes]] and %%secret%%.",
    );
    const reBudgetPath = await writeSourceFile(
      vault,
      "Re: Budget.md",
      "# Re: Budget\n\nNumbers.\n",
    );
    const cNotesPath = await writeSourceFile(vault, "C: notes.md", "# C: notes\n\nItems.\n");

    const added = await core.addDocuments([manualPath, reBudgetPath, cNotesPath]);
    expect(added.added).toHaveLength(3);
    await waitForProcessing(core, added.added);
    const docs = await core.listDocuments();
    const manual = docs.find((d) => d.path === manualPath);
    const reBudget = docs.find((d) => d.path === reBudgetPath);
    const cNotes = docs.find((d) => d.path === cNotesPath);
    expect(manual?.obsidianVault).toBe(true);
    expect(manual?.aliases).toEqual(["Manual Alias"]);
    const manualText = (await core.readDocumentText(manual?.id ?? "")).pages
      .map((p) => p.text)
      .join("\n");
    expect(manualText).not.toContain("%%secret%%");

    const resolved = await core.resolveVaultLinks(manual?.id ?? "", [
      { target: "Re: Budget", embed: false },
      { target: "C: notes", embed: false },
      { target: "https://example.com/note.md", embed: false },
      { target: "C:\\Windows\\win.ini", embed: false },
      { target: "C:/Windows/win.ini", embed: false },
      { target: "file:///etc/passwd", embed: false },
    ]);
    expect(resolved[0]).toEqual({ kind: "document", documentId: reBudget?.id });
    expect(resolved[1]).toEqual({ kind: "document", documentId: cNotes?.id });
    expect(resolved[2]).toEqual({ kind: "unresolved" });
    expect(resolved[3]).toEqual({ kind: "unresolved" });
    expect(resolved[4]).toEqual({ kind: "unresolved" });
    expect(resolved[5]).toEqual({ kind: "unresolved" });
    await core.close();
  });

  test("enforces all three image guards: outside Linked folder, absolute/drive/scheme paths, and 20 MB size cap", async () => {
    const outer = await createSourceFolder();
    const linkedDir = join(outer, "linked");
    const externalVault = join(outer, "external-vault");
    await mkdir(linkedDir, { recursive: true });
    await mkdir(join(externalVault, ".obsidian"), { recursive: true });
    const pngBytes = await readFile(FIXTURE_PNG);
    await writeFile(join(externalVault, "outside.png"), pngBytes);

    // 1. Picture inside a symlinked vault whose realpath lies outside the Linked folder.
    await symlink(externalVault, join(linkedDir, "sym-vault"));
    const realVault = join(linkedDir, "real-vault");
    await mkdir(join(realVault, ".obsidian"), { recursive: true });
    await writeFile(join(realVault, "ok.png"), pngBytes);
    const bigPngPath = join(realVault, "huge.png");
    await writeFile(bigPngPath, pngBytes);
    await truncate(bigPngPath, MAX_IMAGE_BYTES + 1);
    const notePath = await writeSourceFile(realVault, "Note.md", "# Pics\n\n![[ok.png]]\n");
    const symNotePath = await writeSourceFile(
      externalVault,
      "SymNote.md",
      "# Sym\n\n![[outside.png]]\n",
    );

    const dataDir = await createTempDataFolder();
    const core = await startCore(dataDir);
    const docs = await linkAndProcess(core, linkedDir);
    const note = docs.find((d) => d.path === notePath);
    expect(note).toBeDefined();
    if (!note) return;

    // Sanity: valid small picture inside vault opens.
    const ok = await core.openDocumentImage(note.id, "vault:ok.png");
    await ok.stream.cancel();

    // Guard 1: picture inside a vault symlinked outside the Linked folder is refused.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    const linkedRow = db.get<{ id: string }>("SELECT id FROM linked_folders LIMIT 1");
    const symId = crypto.randomUUID();
    const at = new Date().toISOString();
    db.run(
      `INSERT INTO documents (id, name, kind, path, content_hash, size, status, linked_folder_id, source_kind, relative_path, vault_root, file_status, created_at, updated_at)
       VALUES (?, 'SymNote', 'markdown', ?, 'h-sym', 10, 'ready', ?, 'linked-folder', 'sym-vault/SymNote.md', 'sym-vault', 'available', ?, ?)`,
      [symId, symNotePath, linkedRow?.id ?? null, at, at],
    );
    db.close();
    await expect(core.openDocumentImage(symId, "vault:outside.png")).rejects.toThrow(NotFoundError);

    // Guard 2: absolute path, Windows drive path, and URI schemes are refused.
    for (const bad of [
      `vault:${join(realVault, "ok.png")}`,
      "vault:/etc/passwd.png",
      "vault:C:\\Windows\\ok.png",
      "vault:C:/Windows/ok.png",
      "vault:https://example.com/ok.png",
      "vault:file:///tmp/ok.png",
    ]) {
      await expect(core.openDocumentImage(note.id, bad), bad).rejects.toThrow(NotFoundError);
    }

    // Guard 3: picture larger than 20 MB (MAX_IMAGE_BYTES) is refused.
    await expect(core.openDocumentImage(note.id, "vault:huge.png")).rejects.toThrow(NotFoundError);
    await core.close();
  });

  test("citedVersionsIndex retries cleanly when the first build throws instead of caching an empty index", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(db);
    let attempts = 0;
    const index = createCitedVersionsIndex({
      db,
      content: {
        peek: <T>() => undefined as T,
        peekDeleted: <T>() => undefined as T,
      },
      eachCitingMind: () => {
        attempts++;
        if (attempts === 1) throw new Error("transient read failure");
      },
      conversations: { addCitedVersions: () => {} },
    });
    expect(() => index.isCited("doc-1", "hash-1")).toThrow("transient read failure");
    // Second call must re-run eachCitingMind (not treat the failed first attempt as an empty warm index).
    expect(index.isCited("doc-1", "hash-1")).toBe(false);
    expect(attempts).toBe(2);
    db.close();
  });

  test("a conversation scan or a changed Note that fails once is read again, so the version it cites stays cited", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(db);
    db.run(
      `INSERT INTO minds (id, title, created_at, updated_at)
       VALUES ('mind-1', 'Harbour', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    );
    let failing = true;
    let peeked = 0;
    const once = () => {
      if (!failing) return;
      failing = false;
      throw new Error("transient read failure");
    };
    const index = createCitedVersionsIndex({
      db,
      content: {
        peek: <T>() => {
          peeked++;
          once();
          return undefined as T;
        },
        peekDeleted: <T>() => undefined as T,
      },
      eachCitingMind: () => {},
      conversations: {
        addCitedVersions: (cited) => {
          once();
          cited.set("doc-1", new Set(["hash-1"]));
        },
      },
    });
    expect(() => index.isCited("doc-1", "hash-1")).toThrow("transient read failure");
    expect(index.isCited("doc-1", "hash-1")).toBe(true);

    failing = true;
    index.mindChanged("mind-1");
    expect(() => index.isCited("doc-1", "hash-1")).toThrow("transient read failure");
    index.isCited("doc-1", "hash-1");
    expect(peeked).toBe(2);
    db.close();
  });
});
