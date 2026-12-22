import { cp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ALL_SHARED_ID, type CitedSelection } from "../../src/core/api";
import { targetInVault } from "../../src/core/documents/obsidianVaultImages";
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
    const inVault = (target: string) =>
      `vault:${JSON.stringify([overview.linkedFolderId, "", target])}`;
    expect(resolved).toEqual([
      { kind: "document", documentId: reference.id },
      { kind: "document", documentId: reference.id, heading: "Budget" },
      { kind: "document", documentId: report.id, page: 2 },
      { kind: "image", picture: inVault("diagram.png") },
      { kind: "image", picture: inVault("attached.png") },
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
      { kind: "image", picture: inVault("local.png") },
    ]);
    expect(await core.resolveVaultLinks(otherCaller.id, [{ target: "Shared" }])).toEqual([
      { kind: "document", documentId: rootShared.id },
    ]);
    expect(
      await core.resolveVaultLinks(zhPlan.id, [{ target: "参考资料", subpath: "预算评估" }]),
    ).toEqual([{ kind: "document", documentId: zhRef.id, heading: "预算评估" }]);

    // Image opening allows vault images inside the vault and rejects traversal / outside symlinks.
    const okImg = await core.openDocumentImage(overview.id, inVault("attached.png"));
    expect(okImg.type).toBe("image/png");
    await okImg.stream.cancel();
    for (const refused of [
      inVault("../outside-secret.png"),
      inVault("outside-symlink.png"),
      inVault("hidden.png"),
      inVault("Shared.md"),
      "vault:unrelated/hidden.png",
      "vault:[]",
      "../attachments/attached.png",
    ]) {
      await expect(core.openDocumentImage(subCaller.id, refused), refused).rejects.toThrow(
        "no such picture",
      );
    }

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

  async function linkedVault(files: Record<string, string>) {
    const folder = await createSourceFolder();
    for (const [path, text] of Object.entries(files)) await writeSourceFile(folder, path, text);
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "" })));
    const documents = await linkAndProcess(core, folder);
    const idOf = (name: string) => {
      const found = documents.find((each) => each.name === name);
      if (!found) throw new Error(`Missing ${name}`);
      return found.id;
    };
    const picture = async (documentId: string, target: string) => {
      const [found] = await core.resolveVaultLinks(documentId, [{ target, embed: true }]);
      return found?.kind === "image" ? found.picture : null;
    };
    const bytes = async (documentId: string, opened: string) =>
      new Response((await core.openDocumentImage(documentId, opened)).stream).text();
    const foundBy = async (words: string) =>
      (await core.searchPassages(words)).map((each) => each.documentId);
    return { core, folder, documents, idOf, picture, bytes, foundBy };
  }

  test("a vault that comes or goes is told of once for its Linked folder, however many notes it has", async () => {
    const notes = Object.fromEntries(
      Array.from({ length: 210 }, (_, n) => [
        `part ${n % 9}/Note ${n}.md`,
        n % 10 === 0 ? `---\naliases: Harbour${n}\n---\nWords.\n` : "Words.\n",
      ]),
    );
    const { core, folder } = await linkedVault(notes);
    const aliasesNow = async () =>
      (await core.listDocuments()).flatMap((each) => each.aliases ?? []);
    const told = { "document.status": 0, "linkedFolders.changed": 0 };
    const vaults: number[] = [];
    core.on("document.status", () => told["document.status"]++);
    core.on("linkedFolders.changed", () => told["linkedFolders.changed"]++);
    core.on("documents.moved", (moved) =>
      vaults.push(moved.filter((each) => each.obsidianVault).length, moved.length),
    );
    await core.reconcileDocuments();
    const idle = { ...told };
    expect(idle["document.status"]).toBe(0);

    await mkdir(join(folder, ".obsidian"));
    await core.reconcileDocuments();
    expect(vaults.splice(0)).toEqual([210, 210]);
    expect(told["document.status"]).toBe(0);
    expect(told["linkedFolders.changed"]).toBe(2 * idle["linkedFolders.changed"]);
    expect(await aliasesNow()).toHaveLength(21);

    await rm(join(folder, ".obsidian"), { recursive: true });
    await core.reconcileDocuments();
    expect(vaults.splice(0)).toEqual([0, 210]);
    expect(told["document.status"]).toBe(0);
    expect(told["linkedFolders.changed"]).toBe(3 * idle["linkedFolders.changed"]);
    expect(await aliasesNow()).toEqual([]);
    await core.reconcileDocuments();
    expect(vaults).toEqual([]);
  });

  test("aliases leave the search with the vault, though the note changed or moved in the same sweep", async () => {
    const note = (alias: string) => `---\naliases: ${alias}\n---\nWords.\n`;
    const { core, folder, foundBy, idOf } = await linkedVault({
      "vault/.obsidian/app.json": "{}",
      "vault/Changed.md": note("Lighthouse"),
      "vault/Moved.md": note("Breakwater"),
    });
    expect(await foundBy("Lighthouse")).toContain(idOf("Changed"));
    await mkdir(join(folder, "plain"));
    await rename(join(folder, "vault/Moved.md"), join(folder, "plain/Moved.md"));
    await core.reconcileDocuments();
    const moved = (await core.listDocuments()).find((each) => each.id === idOf("Moved"));
    expect(moved?.obsidianVault).toBeUndefined();
    expect(moved?.aliases).toBeUndefined();

    await writeSourceFile(folder, "vault/Changed.md", "No aliases now.\n");
    await rm(join(folder, "vault/.obsidian"), { recursive: true });
    await core.reconcileDocuments();
    await waitForProcessing(core, [idOf("Changed")]);
    expect(await foundBy("Lighthouse")).toEqual([]);
  });

  test("a note nobody touched is no longer found by its alias once the vault's marker goes", async () => {
    // YAML reads the alias as one word, which the note's own text doesn't hold.
    const { core, folder, foundBy, idOf } = await linkedVault({
      "vault/.obsidian/app.json": "{}",
      "vault/Coast.md": '---\naliases: "Light\\house"\n---\nWords.\n',
    });
    expect(await foundBy("Lighthouse")).toEqual([idOf("Coast")]);
    await rm(join(folder, "vault/.obsidian"), { recursive: true });
    await core.reconcileDocuments();
    expect(await foundBy("Lighthouse")).toEqual([]);
    expect(await foundBy("Coast")).toEqual([idOf("Coast")]);
  });

  test("a picture resolved in one vault isn't the other vault's once the note has moved there", async () => {
    const { core, folder, idOf, picture, bytes } = await linkedVault({
      "one/.obsidian/app.json": "{}",
      "one/pic.png": "one",
      "one/notes/Note.md": "![[pic.png]]\n",
      "two/.obsidian/app.json": "{}",
      "two/pic.png": "two",
    });
    const id = idOf("Note");
    const inOne = (await picture(id, "pic.png")) ?? "";
    expect(await bytes(id, inOne)).toBe("one");
    await rename(join(folder, "one/notes"), join(folder, "two/notes"));
    await core.reconcileDocuments();
    await expect(core.openDocumentImage(id, inOne)).rejects.toThrow("no such picture");
    expect(await bytes(id, (await picture(id, "pic.png")) ?? "")).toBe("two");
  });

  test("the attachment folder is read from the vault's own app.json as it is now", async () => {
    const { folder, idOf, picture, bytes } = await linkedVault({
      ".obsidian/app.json": "{}",
      "notes/Note.md": "![[pic.png]]\n",
      "files/pic.png": "files",
      "notes/own/pic.png": "own",
    });
    const id = idOf("Note");
    const settings = join(folder, ".obsidian/app.json");
    const shown = async () => {
      const found = await picture(id, "pic.png");
      return found && (await bytes(id, found));
    };
    expect(await shown()).toBeNull();
    await writeFile(settings, JSON.stringify({ attachmentFolderPath: "/files/" }));
    expect(await shown()).toBe("files");
    await writeFile(settings, JSON.stringify({ attachmentFolderPath: "./own" }));
    expect(await shown()).toBe("own");
    for (const attachmentFolderPath of ["../files", 7]) {
      await writeFile(settings, JSON.stringify({ attachmentFolderPath }));
      expect(await shown()).toBeNull();
    }
    const padding = " ".repeat(64 * 1024);
    await writeFile(settings, JSON.stringify({ attachmentFolderPath: "files", padding }));
    expect(await shown()).toBeNull();

    const outside = await writeSourceFile(
      await createSourceFolder(),
      "app.json",
      JSON.stringify({ attachmentFolderPath: "files" }),
    );
    await rm(settings);
    await symlink(outside, settings);
    expect(await shown()).toBeNull();
  });

  test("a link takes the note nearest the vault's top, and nothing through a vault turned into a link", async () => {
    const { core, folder, idOf, documents } = await linkedVault({
      "vault/.obsidian/app.json": "{}",
      "vault/Start.md": "[[Same]]\n",
      "vault/a/b/Same.md": "Deeper, by a shorter path.\n",
      "vault/a longer folder name/Same.md": "Nearer the top.\n",
      "vault/pic.png": "inside",
    });
    const near = documents.find((each) => each.path?.includes("longer"));
    const links = [{ target: "Same" }, { target: "pic.png", embed: true }];
    expect(await core.resolveVaultLinks(idOf("Start"), links)).toMatchObject([
      { kind: "document", documentId: near?.id },
      { kind: "image" },
    ]);
    const elsewhere = join(await createSourceFolder(), "vault");
    await rename(join(folder, "vault"), elsewhere);
    await symlink(elsewhere, join(folder, "vault"));
    expect(await core.resolveVaultLinks(idOf("Start"), links)).toEqual([
      { kind: "unresolved" },
      { kind: "unresolved" },
    ]);
  });

  test("a target names something inside its vault, or nothing", () => {
    expect(targetInVault("notes/sub", "../pic.png")).toBe("notes/pic.png");
    expect(targetInVault("notes", "a\\b.png")).toBe("notes/a/b.png");
    for (const target of [
      "../../pic.png",
      "",
      "..",
      "/pic.png",
      "\\\\server\\pic.png",
      "C:\\pic.png",
      "C:/pic.png",
      "file:pic.png",
      "https://example.com/pic.png",
      "pic\0.png",
    ]) {
      expect(targetInVault("notes", target), target).toBeNull();
    }
  });
});
