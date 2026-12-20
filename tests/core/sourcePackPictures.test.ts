/**
 * Source pack page pictures (#134): exporting a Note with saved cited-page pictures draws each
 * cited page once, highlights found quotes at their box coordinates (`packPages`, `placed`),
 * numbers them with badges (`pictureHtml`), and prints a problem note when a quote isn't found in
 * the saved page's text.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { CapturePage, CitationAttributes } from "../../src/core";
import { CITATION_NODE } from "../../src/core/api";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { PNG, savedPage } from "../helpers/citedPages";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { fakePrinter } from "../helpers/printer";

const WIDTH = 800;
const HEIGHT = 600;
const CHARACTER = 10;
const LINE = 30;
const SPRING = "Spring tides happen at new moon and at full moon.";
const PDF = buildPdf([
  { lines: ["Tides and the Moon", SPRING, "Neap tides fall at the quarter moons."] },
]);

const viewer: CapturePage = async () => ({
  data: PNG,
  type: "image/png",
  width: WIDTH,
  height: HEIGHT,
  text: [
    {
      text: "Tides and the Moon",
      breakAfter: true,
      box: { x: 40, y: 40, width: 18 * CHARACTER, height: 20 },
    },
    {
      text: SPRING,
      breakAfter: true,
      box: { x: 40, y: 40 + LINE, width: SPRING.length * CHARACTER, height: 20 },
    },
  ],
});

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("Source pack page pictures (#134)", { timeout: 60_000 }, () => {
  test("draws saved cited page pictures with positioned quote marks, badges, and a problem note when a quote isn't on the picture", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(replyingModel(), {
      capturePage: viewer,
      printer,
      quotesAsGiven: () => true,
    });
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.pdf", PDF)]);
      if (!doc) throw new Error("PDF wasn't added.");
      const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const found = structured<{
          passages: { passageId: string; text: string }[];
        }>(await agent.callTool({ name: "search", arguments: { query: "spring tides" } }));
        const passageId = found.passages[0]?.passageId;
        if (!passageId) throw new Error("No passage found.");
        const cited = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId, quote: SPRING }] },
          }),
        );
        const token = cited.citations[0]?.cite;
        if (!token) throw new Error("Citation wasn't issued.");
        const made = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Tide notes",
              folderId: folder.id,
              markdown: `Spring tides occur twice a month ${token}.`,
            },
          }),
        );

        const client = await connectToMind(core, made.mindId);
        const citations: CitationAttributes[] = [];
        readMind(client).descendants((node) => {
          if (node.type.name === CITATION_NODE) citations.push(node.attrs as CitationAttributes);
        });
        const first = citations[0];
        if (!first) throw new Error("No citation written.");
        await savedPage(core, first);

        // Add a second citation to the same page with a quote not present in the picture's text
        // so pictureHtml emits both positioned highlights and a pack-problem note.
        const missing: JSONContent = {
          type: CITATION_NODE,
          attrs: {
            ...first,
            quote: "Words not printed on this picture.",
            check: "not-found",
          },
        };
        writeMind(client, [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Found quote " },
              { type: CITATION_NODE, attrs: first },
              { type: "text", text: " and missing quote " },
              missing,
              { type: "text", text: "." },
            ],
          },
        ]);
        await client.settled();

        const exported = await core.exportMind(made.mindId, { format: "source-pack" });
        expect(exported.data.byteLength).toBeGreaterThan(0);
        const html = printed.at(-1)?.body ?? "";
        expect(html).toContain('<img src="data:image/jpeg;base64,');
        expect(html).toMatch(
          /<span class="pack-mark" style="left:[\d.]+%;top:[\d.]+%;width:[\d.]+%;height:[\d.]+%"><\/span>/,
        );
        expect(html).toMatch(/<span class="pack-badge" style="top:[\d.]+%">1<\/span>/);
        expect(html).toContain('class="pack-note pack-problem"');
        expect(html).toContain("Words not printed on this picture.");
      } finally {
        await agent.close();
      }
    } finally {
      core.close();
    }
  });
});
