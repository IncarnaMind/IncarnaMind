import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ALL_SHARED_ID, type CitedSelection } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { scriptedModel } from "../helpers/models";

const FIXTURE_VAULT = join(__dirname, "..", "fixtures", "obsidian-vault");

const UPGRADE_NOTE = [
  "---",
  "title: Harbour Upgrade",
  "aliases:",
  "  - Harbour Memo",
  "secret_note: upgradefrontmattertoken",
  "---",
  "",
  "# Harbour Upgrade",
  "",
  "The [[People/Alice|Alice Smith]] plan keeps the ==core reserve rule== intact. %%inline comment token%%",
  "",
  "%%",
  "block comment token",
  "%%",
  "",
  "> [!note] Callout Heading",
  "> Callout body stays readable after upgrade.",
  "",
  "| Item | Picture |",
  "| --- | --- |",
  "| Sensor | ![[diagram.png]] |",
].join("\n");

describe("Obsidian vaults (#576)", () => {
  test("upgrade lifecycle: adding .obsidian, editing, and removing .obsidian preserves every Citation, highlight, Canvas Citation, and undo", async () => {
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "" })),
      { canvasFiles },
    );
    const sources = await createSourceFolder();
    const folder = join(sources, "notes");
    await writeSourceFile(folder, "Harbour.md", UPGRADE_NOTE);
    await writeSourceFile(
      folder,
      "diagram.png",
      await readFile(join(FIXTURE_VAULT, "diagram.png")),
    );

    // 1. Link WITHOUT .obsidian.
    const docsBefore = await linkAndProcess(core, folder);
    const noteBefore = docsBefore.find((d) => d.name === "Harbour");
    if (!noteBefore) throw new Error("Harbour note missing");
    expect(noteBefore.obsidianVault).toBeUndefined();
    expect(noteBefore.aliases).toBeUndefined();
    const textBefore = await core.readDocumentText(noteBefore.id);
    const u1 = textBefore.pages[0]?.page ?? 1;
    const u2 = textBefore.pages[1]?.page ?? u1;

    // Create Citations and highlights covering every required target before .obsidian exists.
    const targets = [
      { label: "front matter", page: u1, quote: "secret_note: upgradefrontmattertoken" },
      { label: "comment", page: u2, quote: "inline comment token" },
      { label: "callout from title", page: u2, quote: "[!note] Callout Heading\n> Callout body" },
      { label: "callout title", page: u2, quote: "Callout Heading" },
      { label: "inside link", page: u2, quote: "Alice|Alice Smith]] plan" },
      { label: "inside highlight", page: u2, quote: "the ==core reserve" },
      { label: "table with picture", page: u2, quote: "| Sensor | ![[diagram.png]] |" },
    ];
    const cited: { label: string; citation: CitedSelection }[] = [];
    const anns: {
      label: string;
      id: string;
      quote: string;
      pageFrom: number | null;
      pageTo: number | null;
    }[] = [];
    for (const t of targets) {
      const sel = await core.citeSelection({
        documentId: noteBefore.id,
        parts: [{ unit: t.page, text: t.quote }],
      });
      expect(sel.check, t.label).toBe("found");
      cited.push({ label: t.label, citation: sel });
      const ann = await core.createAnnotation({
        documentId: noteBefore.id,
        parts: [{ unit: t.page, text: t.quote }],
        colour: "yellow",
      });
      anns.push({
        label: t.label,
        id: ann.id,
        quote: ann.quote,
        pageFrom: ann.pageFrom,
        pageTo: ann.pageTo,
      });
    }

    // Canvas Citation created before .obsidian exists.
    const group = await core.createLibraryGroup({ name: "Harbour", description: "Upgrade test" });
    await core.assignDocumentGroup(noteBefore.id, group.id);
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [group.id], propose: true }))
        .launch,
    );
    const searchRes = await agent.callTool({
      name: "search",
      arguments: { query: "core reserve rule" },
    });
    const passages = (searchRes as { structuredContent?: { passages?: { passageId: string }[] } })
      .structuredContent?.passages;
    const passageId = passages?.[0]?.passageId ?? "";
    const citeRes = await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId, quote: "keeps the ==core reserve rule== intact" }] },
    });
    const citeTokenFull =
      (citeRes as { structuredContent?: { citations?: { cite: string | null }[] } })
        .structuredContent?.citations?.[0]?.cite ?? "";
    expect(citeTokenFull).toMatch(/^\[cite:[a-z0-9]+\]$/);
    const token = citeTokenFull.slice(6, -1);
    const pub = await agent.callTool({
      name: "publish_canvas",
      arguments: {
        title: "Harbour Canvas",
        html: `<p>Reserve rule ${citeTokenFull}.</p>`,
        folderId: group.id,
      },
    });
    const canvasId =
      (pub as { structuredContent?: { canvasId?: string } }).structuredContent?.canvasId ?? "";
    const shownCanvas = await core.showCanvas(canvasId);
    const canvasCiteBefore = await core.canvasCitation(shownCanvas.url, token);
    expect(canvasCiteBefore?.check).toBe("found");

    // 2. Add .obsidian and sweep: NO file re-read, NO status/text change, vault_root + aliases populated.
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    const noteAfterVault = (await core.listDocuments()).find((d) => d.id === noteBefore.id);
    if (!noteAfterVault) throw new Error("Harbour note gone after vault sweep");
    expect(noteAfterVault.obsidianVault).toBe(true);
    expect(noteAfterVault.aliases).toEqual(["Harbour Memo"]);
    expect(noteAfterVault.contentHash).toBe(noteBefore.contentHash);
    expect(noteAfterVault.status).toBe(noteBefore.status);
    expect((await core.readDocumentText(noteAfterVault.id)).pages).toEqual(textBefore.pages);

    const assertAllHold = async (phase: string) => {
      for (const { label, citation } of cited) {
        const rechecked = await core.recheckCitation({
          documentId: noteBefore.id,
          quote: citation.quote,
          pageFrom: citation.pageFrom,
          pageTo: citation.pageTo,
          location: citation.location,
          contentHash: citation.contentHash ?? noteBefore.contentHash,
          mindId: null,
        });
        if (!("check" in rechecked)) throw new Error(`${phase} ${label} kept inside`);
        expect(rechecked.check, `${phase} ${label}`).toBe("found");
        expect(rechecked.pageFrom, `${phase} ${label}`).toBe(citation.pageFrom);
        expect(rechecked.pageTo, `${phase} ${label}`).toBe(citation.pageTo);
        expect(rechecked.location, `${phase} ${label}`).toEqual(citation.location);
      }
      const listed = await core.listAnnotations(noteBefore.id);
      for (const prev of anns) {
        const cur = listed.find((a) => a.id === prev.id);
        expect(cur?.quote, `${phase} ann ${prev.label}`).toBe(prev.quote);
        expect(cur?.pageFrom, `${phase} ann ${prev.label}`).toBe(prev.pageFrom);
        expect(cur?.pageTo, `${phase} ann ${prev.label}`).toBe(prev.pageTo);
        expect(cur?.missing, `${phase} ann ${prev.label}`).toBe(false);
      }
      const canvasCite = await core.canvasCitation(shownCanvas.url, token);
      expect(canvasCite?.check, `${phase} canvas`).toBe("found");
      expect(canvasCite?.pageFrom, `${phase} canvas`).toBe(canvasCiteBefore?.pageFrom);
    };

    await assertAllHold("after .obsidian");

    // Cut then Undo on an annotation after upgrade.
    const firstAnn = anns[0];
    if (!firstAnn) throw new Error("Expected annotation");
    await core.deleteAnnotation(firstAnn.id);
    expect((await core.listAnnotations(noteBefore.id)).some((a) => a.id === firstAnn.id)).toBe(
      false,
    );
    await core.restoreAnnotation(firstAnn.id);
    expect((await core.listAnnotations(noteBefore.id)).some((a) => a.id === firstAnn.id)).toBe(
      true,
    );

    // 3. Edit the note after upgrade and re-check everything.
    await writeSourceFile(folder, "Harbour.md", `${UPGRADE_NOTE}\n\nAppended follow-up line.\n`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [noteBefore.id]);
    await assertAllHold("after edit");

    // 4. Remove .obsidian and sweep: clears obsidianVault & aliases without changing stored text.
    await rm(join(folder, ".obsidian"), { recursive: true, force: true });
    await core.reconcileDocuments();
    const noteAfterRemove = (await core.listDocuments()).find((d) => d.id === noteBefore.id);
    expect(noteAfterRemove?.obsidianVault).toBeUndefined();
    expect(noteAfterRemove?.aliases).toBeUndefined();
    await assertAllHold("after removing .obsidian");
  });

  test("fixture vault: links, Obsidian attachment-folder images, security, shown-words quote recovery, search, and plain Markdown isolation", async () => {
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "" })));
    const sources = await createSourceFolder();
    const vault = join(sources, "vault");
    await cp(FIXTURE_VAULT, vault, { recursive: true });
    // Put an image inside an attachment folder and an outside symlink to verify attachment rules + security.
    const pngBytes = await readFile(join(FIXTURE_VAULT, "diagram.png"));
    await writeSourceFile(vault, "attachments/attached.png", pngBytes);
    await writeSourceFile(vault, "sub/local.png", pngBytes);
    await writeSourceFile(vault, "unrelated/hidden.png", pngBytes);
    const outsidePng = await writeSourceFile(sources, "outside-secret.png", pngBytes);
    await symlink(outsidePng, join(vault, "outside-symlink.png"));
    await writeFile(
      join(vault, ".obsidian", "app.json"),
      JSON.stringify({ attachmentFolderPath: "attachments" }),
    );

    const plainPath = await writeSourceFile(
      sources,
      "Plain.md",
      "Plain [[People/Alice|Alice Smith]] ==mark== stays raw outside a vault.\n",
    );

    const vaultDocs = await linkAndProcess(core, vault);
    const [plainDoc] = await addAndProcess(core, [plainPath]);
    if (!plainDoc) throw new Error("Plain doc missing");
    const byName = (name: string) => {
      const found = vaultDocs.find((d) => d.name === name);
      if (!found) throw new Error(`Missing doc ${name}`);
      return found;
    };
    const byPath = (rel: string) => {
      const found = vaultDocs.find((d) => d.path === join(vault, rel));
      if (!found) throw new Error(`Missing doc at ${rel}`);
      return found;
    };
    const overview = byName("Overview");
    const reference = byName("Reference Note");
    const report = byName("report");
    const zhPlan = byName("项目计划");
    const zhRef = byName("参考资料");
    const subCaller = byName("Caller");
    const otherCaller = byName("OtherCaller");
    const rootShared = byPath("Shared.md");
    const subShared = byPath(join("sub", "Shared.md"));

    expect(overview.obsidianVault).toBe(true);
    expect(overview.aliases).toEqual(["Field Handbook", "Launch Brief"]);
    expect(zhPlan.aliases).toEqual(["季度路线图", "核心目标"]);
    expect(byName("Broken Front Matter").aliases).toBeUndefined();
    expect(plainDoc?.obsidianVault).toBeUndefined();

    // Shortest-path link resolution, headings, PDF pages, attachmentFolderPath images, and security refusals.
    const resolved = await core.resolveVaultLinks(overview.id, [
      { target: "Reference Note" },
      { target: "Reference Note", subpath: "Budget" },
      { target: "report.pdf", subpath: "page=2", embed: true },
      { target: "diagram.png", embed: true },
      { target: "attached.png", embed: true },
      { target: "hidden.png", embed: true },
      { target: "Missing Note" },
      { target: "../../secret" },
      { target: "../../secret.pdf", embed: true },
      { target: "file:///etc/passwd" },
      { target: "C:\\Windows\\system.ini" },
      { target: "outside-symlink.png", embed: true },
    ]);
    expect(resolved).toEqual([
      { kind: "document", documentId: reference.id },
      { kind: "document", documentId: reference.id, heading: "Budget" },
      { kind: "document", documentId: report.id, page: 2 },
      { kind: "image", vaultPath: "diagram.png" },
      { kind: "image", vaultPath: "attachments/attached.png" },
      { kind: "unresolved" },
      { kind: "unresolved" },
      { kind: "unresolved" },
      { kind: "unresolved" },
      { kind: "unresolved" },
      { kind: "unresolved" },
      { kind: "unresolved" },
    ]);

    // Subfolder local preference vs vault shortest-path preference, plus beside-note image.
    expect(
      await core.resolveVaultLinks(subCaller.id, [
        { target: "Shared" },
        { target: "local.png", embed: true },
      ]),
    ).toEqual([
      { kind: "document", documentId: subShared.id },
      { kind: "image", vaultPath: "sub/local.png" },
    ]);
    expect(await core.resolveVaultLinks(otherCaller.id, [{ target: "Shared" }])).toEqual([
      { kind: "document", documentId: rootShared.id },
    ]);
    expect(
      await core.resolveVaultLinks(zhPlan.id, [{ target: "参考资料", subpath: "预算评估" }]),
    ).toEqual([{ kind: "document", documentId: zhRef.id, heading: "预算评估" }]);

    // Image opening allows vault images inside the vault and rejects traversal / outside symlinks.
    const okImg = await core.openDocumentImage(overview.id, "vault:attachments/attached.png");
    expect(okImg.type).toBe("image/png");
    await okImg.stream.cancel();
    await expect(
      core.openDocumentImage(overview.id, "vault:../outside-secret.png"),
    ).rejects.toThrow();
    await expect(
      core.openDocumentImage(overview.id, "vault:outside-symlink.png"),
    ).rejects.toThrow();

    // Search finds words in properties, in comments, and by alias (EN & zh-CN).
    const hitProp = await core.searchPassages("frontmatteronlytoken");
    expect(hitProp.some((p) => p.documentId === overview.id)).toBe(true);
    const hitComment = await core.searchPassages("hiddencommenttoken");
    expect(hitComment.some((p) => p.documentId === overview.id)).toBe(true);
    const hitAlias = await core.searchPassages("Field Handbook");
    expect(hitAlias.some((p) => p.documentId === overview.id)).toBe(true);
    const hitZhAlias = await core.searchPassages("季度路线图");
    expect(hitZhAlias.some((p) => p.documentId === zhPlan.id)).toBe(true);

    // Shown-words quote recovery via `cite` keeps the file's raw characters; readableQuote strips marks.
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] })).launch,
    );
    const hits = await core.searchPassages("supplier schedule", { documentIds: [overview.id] });
    const firstHit = hits[0];
    if (!firstHit) throw new Error("Expected passage hit");
    const citeRes = await agent.callTool({
      name: "cite",
      arguments: {
        citations: [
          {
            passageId: firstHit.passageId,
            quote: "Review the supplier schedule before signing the vendor order.",
          },
        ],
      },
    });
    const foundCite = (
      citeRes as {
        structuredContent?: {
          citations?: {
            check: string;
            quote: string;
            units: { from: number; to: number } | null;
          }[];
        };
      }
    ).structuredContent?.citations?.[0];
    expect(foundCite?.check).toBe("found");
    expect(foundCite?.quote).toBe(
      "Review the [[Reference Note|supplier schedule]] before signing the vendor order.",
    );
    expect(
      await core.readableQuote({
        documentId: overview.id,
        contentHash: overview.contentHash,
        pageFrom: firstHit.pageFrom,
        pageTo: firstHit.pageTo,
        quote: foundCite?.quote ?? "",
      }),
    ).toBe("Review the supplier schedule before signing the vendor order.");

    // Plain Markdown outside a vault keeps [[...]] and ==...== verbatim in readableQuote.
    expect(
      await core.readableQuote({
        documentId: plainDoc.id,
        contentHash: plainDoc.contentHash,
        pageFrom: 1,
        pageTo: 1,
        quote: "Plain [[People/Alice|Alice Smith]] ==mark== stays raw outside a vault.",
      }),
    ).toBe("Plain [[People/Alice|Alice Smith]] ==mark== stays raw outside a vault.");
  });
});
