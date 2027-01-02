import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { canvasExportPolicy, canvasPolicy } from "../../src/shared/canvasPolicy";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { replyingModel } from "../helpers/models";

const PNG_PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SVG_SAMPLE = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>';

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

async function setupEnv() {
  const clock = manualClock();
  const root = await createTempDataFolder();
  const canvasFilesDir = join(root, "Canvases");
  const outDir = join(root, "Output");
  const assetsDir = join(root, "Assets");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(outDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  const { core, dataDir } = await startAgentsCore(replyingModel(), {
    canvasFiles: createCanvasFiles(canvasFilesDir),
    now: clock.now,
  });
  await core.setOutputLocation(outDir);
  await core.setAgentsEnabled(true);
  return { core, dataDir, outDir, assetsDir, clock };
}

describe("Canvas HTML export", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("shares CSP directives between live canvasPolicy and exported canvasExportPolicy", () => {
    const live = canvasPolicy("abc123").split("; ");
    const exported = canvasExportPolicy().split("; ");
    expect(live[0]).toMatch(/^sandbox /);
    expect(exported.some((d) => d.startsWith("sandbox"))).toBe(false);
    for (const directive of [
      "default-src 'none'",
      "connect-src 'none'",
      "frame-src 'none'",
      "child-src 'none'",
      "worker-src 'none'",
      "object-src 'none'",
      "manifest-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
    ]) {
      expect(live).toContain(directive);
      expect(exported).toContain(directive);
    }
    expect(exported).toContain("script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data:");
    expect(exported).toContain("style-src 'unsafe-inline' data:");
  });

  it("inlines companion files from src, srcset, CSS url(), companion CSS/JS, and names with spaces, quotes, and Chinese", async () => {
    const { core, assetsDir } = await setupEnv();
    try {
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [NOT_IN_A_FOLDER_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const spaceFile = join(assetsDir, "hero image.png");
        const quoteFile = join(assetsDir, `it's "ok".png`);
        const zhFile = join(assetsDir, "图表.svg");
        const cssFile = join(assetsDir, "theme.css");
        const jsFile = join(assetsDir, "helper.js");
        await writeFile(spaceFile, PNG_PIXEL);
        await writeFile(quoteFile, PNG_PIXEL);
        await writeFile(zhFile, SVG_SAMPLE);
        await writeFile(
          cssFile,
          `body { background-image: url("hero image.png"); } .zh { background: url('./图表.svg'); }`,
        );
        await writeFile(
          jsFile,
          `window.LOADED_ZH = "图表.svg"; window.LOADED_Q = 'it\\'s "ok".png';`,
        );

        const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="theme.css">
  <style>.inline-bg { background: url("hero%20image.png"); }</style>
  <script src="helper.js"></script>
</head>
<body>
  <img id="a" src="hero image.png">
  <img id="b" srcset="hero image.png 1x, it&#39;s &quot;ok&quot;.png 2x">
  <img id="c" src="图表.svg">
  <script>
    const p1 = "hero image.png";
    const p2 = './图表.svg';
    const keep = "https://example.com/nope.png";
  </script>
</body>
</html>`;
        const published = structured<{ canvasId: string }>(
          await agent.callTool({
            name: "publish_canvas",
            arguments: {
              title: "Visual Report",
              html,
              files: [spaceFile, quoteFile, zhFile, cssFile, jsFile],
            },
          }),
        );

        const saved = await core.saveCanvasHtmlExport(published.canvasId);
        expect(saved.status).toBe("saved");
        if (saved.status !== "saved") return;
        expect(saved.file.name).toBe("Visual Report.html");
        expect(saved.enteredDataOmitted).toBeUndefined();

        const out = await readFile(saved.file.path, "utf8");
        const pngData = `data:image/png;base64,${PNG_PIXEL.toString("base64")}`;
        const svgData = `data:image/svg+xml;base64,${Buffer.from(SVG_SAMPLE).toString("base64")}`;

        // CSP meta is first inside <head>.
        expect(out).toMatch(
          /<head><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]+">/i,
        );
        // Companion CSS and JS are inlined as data URIs, and their internal refs were inlined first.
        expect(out).toContain('href="data:text/css;charset=utf-8;base64,');
        expect(out).toContain('src="data:text/javascript;charset=utf-8;base64,');
        const cssHrefMatch = /href="data:text\/css;charset=utf-8;base64,([^"]+)"/.exec(out);
        expect(cssHrefMatch?.[1]).toBeTruthy();
        const decodedCss = Buffer.from(cssHrefMatch?.[1] ?? "", "base64").toString("utf8");
        expect(decodedCss).toContain(pngData);
        expect(decodedCss).toContain(svgData);

        const jsSrcMatch = /src="data:text\/javascript;charset=utf-8;base64,([^"]+)"/.exec(out);
        expect(jsSrcMatch?.[1]).toBeTruthy();
        const decodedJs = Buffer.from(jsSrcMatch?.[1] ?? "", "base64").toString("utf8");
        expect(decodedJs).toContain(svgData);
        expect(decodedJs).toContain(pngData);

        // Inline <style>, src, srcset, and inline <script> references are all inlined.
        expect(out).toContain(`background: url("${pngData}")`);
        expect(out).toContain(`id="a" src="${pngData}"`);
        expect(out).toContain(`srcset="${pngData} 1x, ${pngData} 2x"`);
        expect(out).toContain(`id="c" src="${svgData}"`);
        expect(out).toContain(`const p1 = "${pngData}"`);
        expect(out).toContain(`const p2 = '${svgData}'`);
        // External URL untouched.
        expect(out).toContain('const keep = "https://example.com/nope.png"');
        // No Sources list when nothing is cited.
        expect(out).not.toContain("incarnamind-sources");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  it("numbers Citations as links to an isolated Sources list, handles repeated/missing/walled tokens, and omits entered data", async () => {
    const { core, assetsDir } = await setupEnv();
    try {
      const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
      const walledFolder = await core.createLibraryGroup({ name: "Secret", description: "" });

      const docOpenPath = join(assetsDir, "Annual Report.txt");
      const docWalledPath = join(assetsDir, "Confidential Memo.txt");
      await writeFile(docOpenPath, "Revenue rose 14% in Q4.");
      await writeFile(docWalledPath, "Secret merger price is 99 million.");
      const addedOpen = await core.addDocuments([docOpenPath], { groupId: openFolder.id });
      const addedWalled = await core.addDocuments([docWalledPath], { groupId: walledFolder.id });
      const openDocId = addedOpen.documents[0]?.id ?? "";
      const walledDocId = addedWalled.documents[0]?.id ?? "";

      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [openFolder.id, walledFolder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const openPassages = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "read_passages", arguments: { documentId: openDocId } }),
        );
        const walledPassages = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "read_passages", arguments: { documentId: walledDocId } }),
        );
        const cited = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [
                {
                  passageId: openPassages.passages[0]?.passageId,
                  quote: "Revenue rose 14% in Q4.",
                },
                {
                  passageId: walledPassages.passages[0]?.passageId,
                  quote: "Secret merger price is 99 million.",
                },
              ],
            },
          }),
        );
        const citeOpen = cited.citations[0]?.cite ?? "";
        const citeWalled = cited.citations[1]?.cite ?? "";
        expect(citeOpen).toMatch(/^\[cite:[a-z0-9]+\]$/);
        expect(citeWalled).toMatch(/^\[cite:[a-z0-9]+\]$/);

        const html = `<!doctype html><html><head><title>Brief</title></head><body>
<p>First ${citeOpen}, again ${citeOpen}, walled ${citeWalled}, missing [cite:notreal0].</p>
</body></html>`;
        const published = structured<{ canvasId: string }>(
          await agent.callTool({
            name: "publish_canvas",
            arguments: { title: "Brief", html, folderId: openFolder.id },
          }),
        );

        // Turn on keep-inside on Secret after publish so its Citation is walled when exporting from Open.
        await core.updateLibraryGroup(walledFolder.id, {
          name: "Secret",
          description: "",
          keepInside: true,
        });

        // Simulate User entering data into the Canvas's localStorage.
        const shown = await core.showCanvas(published.canvasId);
        const host = new URL(shown.url).hostname;
        core.writeCanvasStorage(host, {
          clear: false,
          changes: [["entries", '[{"note":"Private user row"}]']],
        });

        const saved = await core.saveCanvasHtmlExport(published.canvasId);
        expect(saved.status).toBe("saved");
        if (saved.status !== "saved") return;

        // Entered data is omitted and reported on the result; walled source is reported unnamed.
        expect(saved.enteredDataOmitted).toBe(true);
        expect(saved.unnamedSources).toEqual({ count: 1, folders: ["Secret"] });

        const out = await readFile(saved.file.path, "utf8");
        expect(out).not.toContain("Private user row");
        expect(out).not.toContain("WRITABLE=");
        expect(out).not.toContain("Confidential Memo");
        expect(out).not.toContain("Secret");

        // Repeated token gets [1] twice and appears once in Sources; walled token gets [2] withheld; unknown stays [citation not found].
        const linksTo1 = out.match(/href="#incarnamind-source-1"/g) ?? [];
        expect(linksTo1).toHaveLength(2);
        expect(out).toContain('href="#incarnamind-source-2"');
        expect(out).toContain("[citation not found]");
        expect(out).not.toContain('href="#incarnamind-source-3"');

        // Sources list has isolated styles and exactly two items.
        expect(out).toContain('id="incarnamind-sources"');
        expect(out).toContain("all: initial");
        expect(out).toContain('id="incarnamind-source-1"');
        expect(out).toContain("Annual Report");
        expect(out).toContain('id="incarnamind-source-2"');
        expect(out).toContain("Kept inside its Folder");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  it("keeps pages without files or Citations byte-for-byte with only the policy meta, across doctype/head shapes, invalid titles, and older versions", async () => {
    const { core } = await setupEnv();
    try {
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [NOT_IN_A_FOLDER_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const policyMeta = `<meta http-equiv="Content-Security-Policy" content="${canvasExportPolicy()}">`;
        const cases: { name: string; input: string; expected: string }[] = [
          {
            name: "with doctype and head",
            input: "<!doctype html><html><head><title>A</title></head><body><p>A</p></body></html>",
            expected: `<!doctype html><html><head>${policyMeta}<title>A</title></head><body><p>A</p></body></html>`,
          },
          {
            name: "without doctype, with head",
            input: "<html><head><title>B</title></head><body><p>B</p></body></html>",
            expected: `<html><head>${policyMeta}<title>B</title></head><body><p>B</p></body></html>`,
          },
          {
            name: "with doctype, without head",
            input: "<!doctype html><html><body><p>C</p></body></html>",
            expected: `<!doctype html><html><head>${policyMeta}</head><body><p>C</p></body></html>`,
          },
          {
            name: "without doctype, without head",
            input: "<p>D</p>",
            expected: `<head>${policyMeta}</head><p>D</p>`,
          },
        ];

        for (const item of cases) {
          const pub = structured<{ canvasId: string }>(
            await agent.callTool({
              name: "publish_canvas",
              arguments: { title: item.name, html: item.input },
            }),
          );
          const saved = await core.saveCanvasHtmlExport(pub.canvasId);
          expect(saved.status, item.name).toBe("saved");
          if (saved.status === "saved") {
            expect(await readFile(saved.file.path, "utf8"), item.name).toBe(item.expected);
          }
        }

        // Invalid filename title falls back cleanly, and older version exports v1 not v2.
        const badTitle = structured<{ canvasId: string }>(
          await agent.callTool({
            name: "publish_canvas",
            arguments: { title: "///:::**?", html: "<!doctype html><head></head><p>V1 body</p>" },
          }),
        );
        await agent.callTool({
          name: "update_canvas",
          arguments: {
            canvasId: badTitle.canvasId,
            version: 1,
            title: "Updated Title",
            html: "<!doctype html><head></head><p>V2 body</p>",
          },
        });
        const savedV1 = await core.saveCanvasHtmlExport(badTitle.canvasId, 1);
        expect(savedV1.status).toBe("saved");
        if (savedV1.status === "saved") {
          expect(savedV1.file.name).toBe("Canvas.html");
          const v1Html = await readFile(savedV1.file.path, "utf8");
          expect(v1Html).toContain("V1 body");
          expect(v1Html).not.toContain("V2 body");
        }
        const savedV2 = await core.saveCanvasHtmlExport(badTitle.canvasId);
        expect(savedV2.status).toBe("saved");
        if (savedV2.status === "saved") {
          expect(savedV2.file.name).toBe("Updated Title.html");
          expect(await readFile(savedV2.file.path, "utf8")).toContain("V2 body");
        }
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });
});
