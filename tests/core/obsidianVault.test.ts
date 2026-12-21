import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { NotFoundError } from "../../src/core";
import { formatDocumentUnitsText } from "../../src/core/agents/conversationFilesFormat";
import { markdownUnits } from "../../src/core/documents/formats/text";
import { openDatabase } from "../../src/core/storage";
import { citationState } from "../../src/shared/citations";
import { parseObsidianNote } from "../../src/shared/obsidian";
import { checkingModel } from "../helpers/checks";
import { checkedResult } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

const FIXTURE_VAULT = resolve(__dirname, "../fixtures/obsidian-vault");

async function snapshotDir(root: string): Promise<string[]> {
  const rows: string[] = [];
  const walk = async (dir: string, rel: string) => {
    for (const name of (await readdir(dir)).sort()) {
      const full = join(dir, name);
      const nextRel = rel ? `${rel}/${name}` : name;
      const info = await stat(full);
      if (info.isDirectory()) {
        rows.push(`d:${nextRel}`);
        await walk(full, nextRel);
      } else {
        const bytes = await readFile(full);
        rows.push(`f:${nextRel}:${bytes.length}:${sha256(bytes)}`);
      }
    }
  };
  await walk(root, "");
  return rows;
}

describe("Obsidian vault support (#576)", () => {
  test("links, indexes, searches, lays out, and answers from the fixture vault without modifying files", async () => {
    const vault = await createSourceFolder();
    await cp(FIXTURE_VAULT, vault, { recursive: true });
    const beforeSnapshot = await snapshotDir(vault);

    const dataDir = await createTempDataFolder();
    const claim = "Review the supplier schedule before signing the vendor order.";
    const model = checkingModel({
      [claim]: {
        verdict: "supported",
        quote: claim,
        says: "Overview instructs reviewing the supplier schedule before signing.",
      },
    });

    const core = await startCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const documents = await linkAndProcess(core, vault);
    const byName = new Map(documents.map((doc) => [doc.name, doc]));

    const overview = byName.get("Overview");
    const reference = byName.get("Reference Note");
    const zhPlan = byName.get("项目计划");
    const zhRef = byName.get("参考资料");
    const broken = byName.get("Broken Front Matter");
    const propsOnly = byName.get("Properties Only");
    const report = byName.get("report");
    expect(overview?.obsidianVault).toBe(true);
    expect(overview?.aliases).toEqual(["Field Handbook", "Launch Brief"]);
    expect(reference?.aliases).toEqual(["Supplier Guide"]);
    expect(zhPlan?.aliases).toEqual(["季度路线图", "核心目标"]);
    expect(propsOnly?.status).toBe("no-text");
    expect(propsOnly?.aliases).toEqual(["Only Meta Alias"]);
    expect(report?.kind).toBe("pdf");
    expect(report?.obsidianVault).toBeUndefined();

    // Readable text in Passages, readDocumentText, and laid-out library/ copies has no clutter.
    const overviewRead = await core.readDocumentText(overview?.id ?? "");
    const overviewText = overviewRead.pages.map((p) => p.text).join("\n");
    expect(overviewText).toContain("Review the supplier schedule before signing the vendor order.");
    expect(overviewText).toContain("core milestone");
    expect(overviewText).toContain("Key Takeaway");
    expect(overviewText).toContain("diagram.png");
    expect(overviewText).not.toContain("frontmatteronlytoken");
    expect(overviewText).not.toContain("hiddencommenttoken");
    expect(overviewText).not.toContain("multilinehidden");
    expect(overviewText).not.toContain("[[");
    expect(overviewText).not.toContain("==");
    // Embedded note text is not duplicated into Overview.
    expect(overviewText).not.toContain("Total vendor cap is $48,000");

    const laidOut = formatDocumentUnitsText(
      overviewRead.pages.map((p) => ({
        page: p.page,
        text: p.text,
        kind: p.kind,
        label: null,
        anchors: [],
      })),
    );
    expect(laidOut).toContain("supplier schedule");
    expect(laidOut).not.toContain("frontmatteronlytoken");
    expect(laidOut).not.toContain("hiddencommenttoken");
    expect(laidOut).not.toContain("[[");

    // Search excludes front matter, broken YAML, and comments, and finds aliases (EN & ZH).
    expect(await core.searchPassages("frontmatteronlytoken")).toEqual([]);
    expect(await core.searchPassages("hiddencommenttoken")).toEqual([]);
    expect(await core.searchPassages("multilinehidden")).toEqual([]);
    expect(await core.searchPassages("属性密语词")).toEqual([]);
    expect(await core.searchPassages("中文隐藏注释词")).toEqual([]);
    expect(await core.searchPassages("broken_yaml_token")).toEqual([]);
    expect(
      (await core.searchPassages("Visible paragraph after broken properties")).map(
        (hit) => hit.documentId,
      ),
    ).toContain(broken?.id);

    const byEnAlias = await core.searchPassages("Field Handbook");
    expect(byEnAlias.map((hit) => hit.documentId)).toContain(overview?.id);
    const byZhAlias = await core.searchPassages("季度路线图");
    expect(byZhAlias.map((hit) => hit.documentId)).toContain(zhPlan?.id);

    // Citation check of a sentence containing [[Reference Note|supplier schedule]] quotes "supplier schedule" and passes.
    // Front matter occupies blank Unit 1, so # Overview starts at Unit 2 (Rule 1).
    const cited = await core.citeSelection({
      documentId: overview?.id ?? "",
      parts: [{ unit: 2, text: "Review the supplier schedule before signing the vendor order." }],
    });
    expect(cited.check).toBe("found");
    expect(cited.quote).toContain("supplier schedule");
    expect(cited.quote).not.toContain("[[");
    const rechecked = checkedResult(
      await core.recheckCitation({
        mindId: null,
        documentId: overview?.id ?? "",
        contentHash: cited.contentHash ?? overview?.contentHash ?? "",
        pageFrom: cited.pageFrom,
        pageTo: cited.pageTo,
        quote: cited.quote,
        location: cited.location,
      }),
    );
    expect(rechecked.check).toBe("found");

    // Check / Answer through the public interface reads clean text and verifies the Citation.
    const checked = await core.checkClaim({ claim });
    expect(checked).toMatchObject({
      verdict: "supported",
      evidence: {
        documentId: overview?.id,
        documentName: "Overview",
        quote: claim,
      },
    });
    const toolText = JSON.stringify(
      model.doStreamCalls.flatMap((call) =>
        call.prompt.filter((message) => message.role === "tool"),
      ),
    );
    expect(toolText).toContain("supplier schedule");
    expect(toolText).not.toContain("frontmatteronlytoken");
    expect(toolText).not.toContain("hiddencommenttoken");
    expect(toolText).not.toContain("[[");

    // Link resolution: same folder, unique, shortest path, heading, PDF page, Chinese, dead link.
    const overviewSpans = parseObsidianNote(
      await readFile(join(vault, "Overview.md"), "utf8"),
    ).spans;
    const overviewReqs = overviewSpans.map((span) =>
      span.kind === "highlight"
        ? { target: "", embed: false }
        : {
            target: span.target ?? "",
            ...(span.subpath !== undefined && { subpath: span.subpath }),
            embed: span.kind === "embed",
          },
    );
    const resolvedOverview = await core.resolveVaultLinks(overview?.id ?? "", overviewReqs);
    expect(
      resolvedOverview.some(
        (res) =>
          res.kind === "document" && res.documentId === reference?.id && res.heading === "Budget",
      ),
    ).toBe(true);
    expect(
      resolvedOverview.some(
        (res) => res.kind === "document" && res.documentId === report?.id && res.page === 2,
      ),
    ).toBe(true);
    expect(
      resolvedOverview.some((res) => res.kind === "image" && res.vaultPath === "diagram.png"),
    ).toBe(true);
    const missingIdx = overviewReqs.findIndex((req) => req.target === "Missing Note");
    expect(resolvedOverview[missingIdx]).toEqual({ kind: "unresolved" });
    const escapePdfIdx = overviewReqs.findIndex((req) => req.target === "../../secret.pdf");
    expect(resolvedOverview[escapePdfIdx]).toEqual({ kind: "unresolved" });

    // Same-folder-first vs shortest-path resolution for Shared.md vs sub/Shared.md.
    const subShared = documents.find((doc) => doc.path.endsWith(join("sub", "Shared.md")));
    const rootShared = documents.find(
      (doc) => doc.name === "Shared" && !doc.path.endsWith(join("sub", "Shared.md")),
    );
    const subCaller = byName.get("Caller");
    const otherCaller = byName.get("OtherCaller");
    const [subRes] = await core.resolveVaultLinks(subCaller?.id ?? "", [
      { target: "Shared", embed: false },
    ]);
    const [otherRes] = await core.resolveVaultLinks(otherCaller?.id ?? "", [
      { target: "Shared", embed: false },
    ]);
    expect(subRes).toEqual({ kind: "document", documentId: subShared?.id });
    expect(otherRes).toEqual({ kind: "document", documentId: rootShared?.id });

    // Chinese heading link resolves.
    const [zhResolved] = await core.resolveVaultLinks(zhPlan?.id ?? "", [
      { target: "参考资料", subpath: "预算评估", embed: false },
    ]);
    expect(zhResolved).toEqual({
      kind: "document",
      documentId: zhRef?.id,
      heading: "预算评估",
    });

    // Vault remains untouched on disk (read-only).
    expect(await snapshotDir(vault)).toEqual(beforeSnapshot);
  });

  test("preserves pre-upgrade Citations when an already-linked vault re-reads cleanly", async () => {
    const vault = await createSourceFolder();
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(join(vault, ".obsidian", "app.json"), "{}");
    const noteBody = [
      "---",
      "title: Pre-upgrade Note",
      "aliases: [Legacy Alias]",
      "---",
      "",
      "# Section One",
      "",
      "Review the [[Target|clean words]] before approval.",
    ].join("\n");
    const notePath = await writeSourceFile(vault, "PreUpgrade.md", noteBody);
    await writeSourceFile(vault, "Target.md", "# Target\n\nDetails.\n");

    const dataDir = await createTempDataFolder();
    const first = await startCore(dataDir);
    const documents = await linkAndProcess(first, vault);
    const preDoc = documents.find((doc) => doc.path === notePath);
    expect(preDoc).toBeDefined();
    if (!preDoc) return;

    // Simulate a pre-#576 database: vault_root = NULL, raw markdown units in document_pages,
    // and an existing Mind holding a Citation that quoted the raw [[Target|clean words]] text.
    const rawUnits = markdownUnits(noteBody);
    const rawQuote = "Review the [[Target|clean words]] before approval.";
    const quotedUnit = rawUnits.find((unit) => unit.text.includes(rawQuote));
    expect(quotedUnit).toBeDefined();
    if (!quotedUnit) return;

    const mind = await first.createMind({ title: "Pre-upgrade Mind" });
    const client = await connectToMind(first, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Pre-upgrade claim " },
          {
            type: "citation",
            attrs: {
              number: 1,
              documentId: preDoc.id,
              documentName: preDoc.name,
              contentHash: preDoc.contentHash,
              passageId: null,
              pageFrom: quotedUnit.page,
              pageTo: quotedUnit.page,
              quote: rawQuote,
              location: { kind: "section", heading: "Section One" },
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();
    await first.close();

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    const at = new Date().toISOString();
    db.transaction(() => {
      db.run("UPDATE documents SET vault_root = NULL, aliases = NULL WHERE id = ?", [preDoc.id]);
      db.run("DELETE FROM document_pages WHERE document_id = ?", [preDoc.id]);
      for (const unit of rawUnits) {
        db.run(
          `INSERT INTO document_pages
             (id, document_id, content_hash, page, text, kind, label, anchors, version_at, prior_reading, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            crypto.randomUUID(),
            preDoc.id,
            preDoc.contentHash,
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

    // Reopen core: reconcile detects vault_root NULL -> "" and re-reads cleanly in the background.
    const reopened = await startCore(dataDir);
    await reopened.reconcileDocuments();
    await waitForProcessing(reopened, [preDoc.id]);

    const upgraded = (await reopened.listDocuments()).find((doc) => doc.id === preDoc.id);
    expect(upgraded?.obsidianVault).toBe(true);
    expect(upgraded?.aliases).toEqual(["Legacy Alias"]);

    // New Passages / readDocumentText are clean.
    const cleanText = (await reopened.readDocumentText(preDoc.id)).pages
      .map((page) => page.text)
      .join("\n");
    expect(cleanText).toContain("Review the clean words before approval.");
    expect(cleanText).not.toContain("[[Target|clean words]]");

    // Existing pre-upgrade Citation STILL checks as "found" with its original quote & place!
    const rechecked = checkedResult(
      await reopened.recheckCitation({
        mindId: mind.id,
        documentId: preDoc.id,
        contentHash: preDoc.contentHash,
        pageFrom: quotedUnit.page,
        pageTo: quotedUnit.page,
        quote: rawQuote,
        location: { kind: "section", heading: "Section One" },
      }),
    );
    expect(rechecked.check).toBe("found");
  });

  test("handles .obsidian appearing and disappearing later", async () => {
    const folder = await createSourceFolder();
    const notePath = await writeSourceFile(
      folder,
      "Note.md",
      "---\naliases: [Secret Alias]\n---\n\nSee [[Other|plain words]] and %%hidden%%.",
    );

    const core = await startCore(await createTempDataFolder());
    const documents = await linkAndProcess(core, folder);
    const doc = documents.find((each) => each.path === notePath);
    expect(doc?.obsidianVault).toBeUndefined();
    expect(
      (await core.readDocumentText(doc?.id ?? "")).pages.map((p) => p.text).join("\n"),
    ).toContain("[[Other|plain words]]");

    // Add .obsidian -> re-reads cleanly.
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc?.id ?? ""]);
    const afterAdd = (await core.listDocuments()).find((each) => each.id === doc?.id);
    expect(afterAdd?.obsidianVault).toBe(true);
    expect(afterAdd?.aliases).toEqual(["Secret Alias"]);
    const cleanText = (await core.readDocumentText(doc?.id ?? "")).pages
      .map((p) => p.text)
      .join("\n");
    expect(cleanText).toContain("plain words");
    expect(cleanText).not.toContain("%%hidden%%");

    // Remove .obsidian -> reverts to raw Markdown.
    await rm(join(folder, ".obsidian"), { recursive: true, force: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc?.id ?? ""]);
    const afterRemove = (await core.listDocuments()).find((each) => each.id === doc?.id);
    expect(afterRemove?.obsidianVault).toBeUndefined();
    expect(afterRemove?.aliases).toBeUndefined();
    expect(
      (await core.readDocumentText(doc?.id ?? "")).pages.map((p) => p.text).join("\n"),
    ).toContain("[[Other|plain words]]");
  });

  test("distinguishes a vault inside a bigger Linked folder from a vault subfolder linked alone", async () => {
    const outer = await createSourceFolder();
    await mkdir(join(outer, "my-vault", ".obsidian"), { recursive: true });
    const insidePath = await writeSourceFile(
      outer,
      join("my-vault", "sub", "Inside.md"),
      "---\ntitle: Inside\n---\n\nSee [[Target|inside link]].",
    );
    const outsidePath = await writeSourceFile(
      outer,
      "Outside.md",
      "---\ntitle: Outside\n---\n\nSee [[Target|outside raw]].",
    );

    // 1. Linking the bigger folder: vault notes read cleanly, sibling note outside reads raw.
    const core1 = await startCore(await createTempDataFolder());
    const docs1 = await linkAndProcess(core1, outer);
    const insideDoc = docs1.find((doc) => doc.path === insidePath);
    const outsideDoc = docs1.find((doc) => doc.path === outsidePath);
    expect(insideDoc?.obsidianVault).toBe(true);
    expect(outsideDoc?.obsidianVault).toBeUndefined();
    expect(
      (await core1.readDocumentText(insideDoc?.id ?? "")).pages.map((p) => p.text).join("\n"),
    ).not.toContain("[[");
    expect(
      (await core1.readDocumentText(outsideDoc?.id ?? "")).pages.map((p) => p.text).join("\n"),
    ).toContain("[[Target|outside raw]]");

    // 2. Linking only the subfolder of the vault: no .obsidian inside Linked folder -> reads raw.
    const core2 = await startCore(await createTempDataFolder());
    const docs2 = await linkAndProcess(core2, join(outer, "my-vault", "sub"));
    const subDoc = docs2.find((doc) => doc.path === insidePath);
    expect(subDoc?.obsidianVault).toBeUndefined();
    expect(
      (await core2.readDocumentText(subDoc?.id ?? "")).pages.map((p) => p.text).join("\n"),
    ).toContain("[[Target|inside link]]");
  });

  test("non-vault Markdown fixtures read byte-for-byte identically to markdownUnits", async () => {
    const fixtures = [
      resolve(__dirname, "../fixtures/answers/resume/Sample resume.md"),
      resolve(__dirname, "../fixtures/answers/resume/示例简历.md"),
      resolve(__dirname, "../fixtures/organize/files/Recipes.md"),
      resolve(__dirname, "../fixtures/organize/files/reading notes.md"),
    ];
    const folder = await createSourceFolder();
    const expected = new Map<string, string[]>();
    for (const src of fixtures) {
      const text = await readFile(src, "utf8");
      const name = src.split(/[\\/]/).at(-1) ?? "note.md";
      const dest = await writeSourceFile(folder, name, text);
      expected.set(
        dest,
        markdownUnits(text).map((unit) => unit.text),
      );
    }

    const core = await startCore(await createTempDataFolder());
    const documents = await linkAndProcess(core, folder);
    for (const doc of documents) {
      expect(doc.obsidianVault).toBeUndefined();
      const got = (await core.readDocumentText(doc.id)).pages.map((page) => page.text);
      expect(got).toEqual(expected.get(doc.path));
    }
  });

  test("matches Unicode NFC/NFD and case-insensitive link names and blocks paths and symlinks outside the Linked folder", async () => {
    const parent = await createSourceFolder();
    const vault = join(parent, "vault");
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    const secretPdf = await writeSourceFile(parent, "secret.pdf", "%PDF-1.4\n%%EOF\n");
    const secretPng = await writeSourceFile(
      parent,
      "secret.png",
      await readFile(join(FIXTURE_VAULT, "diagram.png")),
    );

    const callerPath = await writeSourceFile(vault, "Caller.md", "# Caller\n\nBody.\n");
    const cafePath = await writeSourceFile(vault, "Cafe\u0301.md", "# Café\n\nEspresso.\n");
    await symlink(secretPng, join(vault, "escape-link.png"));
    await symlink(secretPdf, join(vault, "escape-link.pdf"));

    const core = await startCore(await createTempDataFolder());
    const documents = await linkAndProcess(core, vault);
    const caller = documents.find((doc) => doc.path === callerPath);
    const cafe = documents.find((doc) => doc.path === cafePath);
    expect(caller && cafe).toBeTruthy();
    if (!caller || !cafe) return;

    const resolved = await core.resolveVaultLinks(caller.id, [
      { target: "caf\u00e9", embed: false },
      { target: "CAFE\u0301", embed: false },
      { target: "../../secret.pdf", embed: true },
      { target: "/etc/passwd", embed: false },
      { target: "escape-link.png", embed: true },
      { target: "escape-link.pdf", embed: true },
    ]);
    expect(resolved[0]).toEqual({ kind: "document", documentId: cafe.id });
    expect(resolved[1]).toEqual({ kind: "document", documentId: cafe.id });
    expect(resolved[2]).toEqual({ kind: "unresolved" });
    expect(resolved[3]).toEqual({ kind: "unresolved" });
    expect(resolved[4]).toEqual({ kind: "unresolved" });
    expect(resolved[5]).toEqual({ kind: "unresolved" });

    await expect(core.openDocumentImage(caller.id, "vault:../secret.png")).rejects.toThrow(
      NotFoundError,
    );
    await expect(core.openDocumentImage(caller.id, "vault:../secret.png")).rejects.toMatchObject({
      wording: { key: "error.document.noSuchPicture" },
    });
    await expect(core.openDocumentImage(caller.id, "vault:escape-link.png")).rejects.toThrow(
      NotFoundError,
    );
    await expect(core.openDocumentImage(caller.id, "vault:escape-link.png")).rejects.toMatchObject({
      wording: { key: "error.document.noSuchPicture" },
    });
  });

  test("keeps Citations on both raw and clean readings across off, on, off, on and after unlinking", async () => {
    const folder = await createSourceFolder();
    const noteBody = [
      "---",
      "title: Toggle Note",
      "---",
      "",
      "# Section One",
      "",
      "Review the [[Target|clean words]] before approval.",
    ].join("\n");
    const notePath = await writeSourceFile(folder, "Toggle.md", noteBody);
    await writeSourceFile(folder, "Target.md", "# Target\n\nDetails.\n");

    const core = await startCore(await createTempDataFolder());
    const docs = await linkAndProcess(core, folder);
    const doc = docs.find((each) => each.path === notePath);
    expect(doc).toBeDefined();
    if (!doc) return;

    const rawPages = (await core.readDocumentText(doc.id)).pages;
    const rawUnit = rawPages.find((p) => p.text.includes("[[Target|clean words]]"))?.page;
    expect(rawUnit).toBeDefined();
    if (rawUnit === undefined) return;
    const rawCited = await core.citeSelection({
      documentId: doc.id,
      parts: [{ unit: rawUnit, text: "Review the [[Target|clean words]] before approval." }],
    });
    expect(rawCited.check).toBe("found");

    const mind = await core.createMind({ title: "Toggle Mind" });
    const client = await connectToMind(core, mind.id);
    const rawAttrs = {
      number: 1,
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      passageId: null,
      pageFrom: rawCited.pageFrom,
      pageTo: rawCited.pageTo,
      quote: rawCited.quote,
      location: rawCited.location,
      check: "found" as const,
      checkReason: null,
    };
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Raw " },
          { type: "citation", attrs: rawAttrs },
        ],
      },
    ]);
    await client.settled();

    // Off -> On: .obsidian added.
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);

    const cleanCited = await core.citeSelection({
      documentId: doc.id,
      parts: [{ unit: rawUnit, text: "Review the clean words before approval." }],
    });
    expect(cleanCited.check).toBe("found");
    const cleanAttrs = {
      ...rawAttrs,
      number: 2,
      pageFrom: cleanCited.pageFrom,
      pageTo: cleanCited.pageTo,
      quote: cleanCited.quote,
      location: cleanCited.location,
    };
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Raw " },
          { type: "citation", attrs: rawAttrs },
          { type: "text", text: " and clean " },
          { type: "citation", attrs: cleanAttrs },
        ],
      },
    ]);
    await client.settled();

    const checkBothFound = async () => {
      for (const attrs of [rawAttrs, cleanAttrs]) {
        const result = checkedResult(
          await core.recheckCitation({
            mindId: mind.id,
            documentId: doc.id,
            contentHash: doc.contentHash,
            pageFrom: attrs.pageFrom,
            pageTo: attrs.pageTo,
            quote: attrs.quote,
            location: attrs.location,
          }),
        );
        expect(result.check).toBe("found");
      }
    };
    await checkBothFound();

    // On -> Off: .obsidian removed; both readings stay available by swapping.
    await rm(join(folder, ".obsidian"), { recursive: true, force: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);
    await checkBothFound();

    // Off -> On again: .obsidian re-added; both quotes stay found.
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);
    await checkBothFound();

    // Unlink folder: kept citation text lists each page once (never [1, 1]), and both Citations stay standing.
    const linked = (await core.listLinkedFolders())[0];
    expect(linked).toBeDefined();
    if (!linked) return;
    await core.removeLinkedFolder(linked.id);
    const kept = await core.listKeptCitationTexts();
    const docKept = kept.find((entry) => entry.documentId === doc.id);
    expect(docKept).toBeDefined();
    expect(docKept?.units).toEqual([...new Set(docKept?.units ?? [])]);
    expect(citationState(rawAttrs, [], kept)).toEqual({
      check: "found",
      reason: null,
      documentId: null,
      changedAfterCited: false,
    });
    expect(citationState(cleanAttrs, [], kept)).toEqual({
      check: "found",
      reason: null,
      documentId: null,
      changedAfterCited: false,
    });
  });

  test("lists each page once in listKeptCitationTexts when raw and clean readings share unit 1", async () => {
    const folder = await createSourceFolder();
    const notePath = await writeSourceFile(
      folder,
      "SameUnit.md",
      "Review the [[Target|clean words]] before approval.",
    );
    const core = await startCore(await createTempDataFolder());
    const [doc] = await linkAndProcess(core, folder);
    expect(doc?.path).toBe(notePath);
    if (!doc) return;

    const rawCited = await core.citeSelection({
      documentId: doc.id,
      parts: [{ unit: 1, text: "Review the [[Target|clean words]] before approval." }],
    });
    const mind = await core.createMind({ title: "Same Unit Mind" });
    const client = await connectToMind(core, mind.id);
    const rawAttrs = {
      number: 1,
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      passageId: null,
      pageFrom: 1,
      pageTo: 1,
      quote: rawCited.quote,
      location: rawCited.location,
      check: "found" as const,
      checkReason: null,
    };
    writeMind(client, [{ type: "paragraph", content: [{ type: "citation", attrs: rawAttrs }] }]);
    await client.settled();

    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);

    const linked = (await core.listLinkedFolders())[0];
    if (!linked) return;
    await core.removeLinkedFolder(linked.id);
    const kept = await core.listKeptCitationTexts();
    expect(kept).toEqual([{ documentId: doc.id, contentHash: doc.contentHash, units: [1] }]);
    expect(citationState(rawAttrs, [], kept)).toEqual({
      check: "found",
      reason: null,
      documentId: null,
      changedAfterCited: false,
    });
  });

  test("preserves a Citation written to a Mind after the cited-versions index is already warm", async () => {
    const folderA = await createSourceFolder();
    const folderB = await createSourceFolder();
    const noteAPath = await writeSourceFile(folderA, "A.md", "See [[X|alpha]] text.");
    const noteBPath = await writeSourceFile(folderB, "B.md", "See [[Y|beta]] text.");

    const core = await startCore(await createTempDataFolder());
    const [docA] = await linkAndProcess(core, folderA);
    const [docB] = await linkAndProcess(core, folderB);
    expect(docA?.path).toBe(noteAPath);
    expect(docB?.path).toBe(noteBPath);
    if (!docA || !docB) return;

    // Transition folderA first so the incremental cited-versions index warms up with zero Citations.
    await mkdir(join(folderA, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [docA.id]);

    // Write a new Citation to docB while the index is already warm, then transition folderB.
    const citedB = await core.citeSelection({
      documentId: docB.id,
      parts: [{ unit: 1, text: "See [[Y|beta]] text." }],
    });
    const mind = await core.createMind({ title: "Live Citation Mind" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          {
            type: "citation",
            attrs: {
              number: 1,
              documentId: docB.id,
              documentName: docB.name,
              contentHash: docB.contentHash,
              passageId: null,
              pageFrom: citedB.pageFrom,
              pageTo: citedB.pageTo,
              quote: citedB.quote,
              location: citedB.location,
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();

    await mkdir(join(folderB, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [docB.id]);

    const rechecked = checkedResult(
      await core.recheckCitation({
        mindId: mind.id,
        documentId: docB.id,
        contentHash: docB.contentHash,
        pageFrom: citedB.pageFrom,
        pageTo: citedB.pageTo,
        quote: citedB.quote,
        location: citedB.location,
      }),
    );
    expect(rechecked.check).toBe("found");
  });

  test("caches vault image listing and refreshes when a non-Document image is added or removed", async () => {
    const vault = await createSourceFolder();
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    const svgBytes = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>';
    await writeFile(join(vault, "first.svg"), svgBytes);
    const notePath = await writeSourceFile(vault, "Images.md", "![[first.svg]]\n![[second.svg]]\n");

    const core = await startCore(await createTempDataFolder());
    const docs = await linkAndProcess(core, vault);
    const doc = docs.find((each) => each.path === notePath);
    expect(doc).toBeDefined();
    if (!doc) return;

    const reqs = [
      { target: "first.svg", embed: true },
      { target: "second.svg", embed: true },
    ];
    expect(await core.resolveVaultLinks(doc.id, reqs)).toEqual([
      { kind: "image", vaultPath: "first.svg" },
      { kind: "image-missing" },
    ]);

    // Add second.svg and reconcile -> cache invalidates and finds the new image.
    await writeFile(join(vault, "second.svg"), svgBytes);
    await core.reconcileDocuments();
    expect(await core.resolveVaultLinks(doc.id, reqs)).toEqual([
      { kind: "image", vaultPath: "first.svg" },
      { kind: "image", vaultPath: "second.svg" },
    ]);

    // Remove second.svg on disk -> realpath guard detects removal even before reconcile.
    await rm(join(vault, "second.svg"), { force: true });
    expect(await core.resolveVaultLinks(doc.id, reqs)).toEqual([
      { kind: "image", vaultPath: "first.svg" },
      { kind: "unresolved" },
    ]);
  });
});
