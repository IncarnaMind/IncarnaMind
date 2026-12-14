/**
 * Citation handles wrapped in Markdown inline code spans (#4380):
 * - A code span counts as a Citation handle only when its entire CommonMark content is one
 *   sentence handle that this conversation was given (in writes, check_citations, and replies).
 * - Everything else (never-given wrapped handles, revoked/not-cited handles, code spans with any
 *   other text or interior backticks, touching pairs, fenced code blocks) stays literal.
 * - Streaming replies hold back an unclosed wrapped-handle prefix until it closes or non-handle
 *   text arrives, releasing literal on landing.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  findInlineQuoteTags,
  type InlineScanOptions,
  rewriteInlineQuoteTags,
  trimIncompleteCitationTail,
} from "../../src/core/agents/inlineCitations";
import type { NoteTurnEvent } from "../../src/core/api";
import { withoutInertBrackets } from "../../src/shared/inertBrackets";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

function structured<T>(result: unknown): T {
  const res = result as {
    structuredContent?: T;
    content?: Array<{ type: string; text?: string }>;
  };
  if (res.structuredContent !== undefined) return res.structuredContent;
  const text = res.content?.find((each) => each.type === "text")?.text ?? "";
  return JSON.parse(text) as T;
}

function extractHandles(result: unknown): string[] {
  const text = JSON.stringify(result);
  return [...new Set([...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map((m) => m[0]))];
}

async function inspectNoteCitations(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  mindId: string,
) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const doc = readMind(client);
  const cites: Array<{ quote: string; documentName: string; location: string }> = [];
  doc.descendants((each) => {
    if (each.type.name === CITATION_NODE) {
      cites.push({
        quote: String(each.attrs.quote ?? ""),
        documentName: String(each.attrs.documentName ?? ""),
        location: String(each.attrs.location ?? ""),
      });
    }
  });
  const text = withoutInertBrackets(doc.textBetween(0, doc.content.size, "\n"));
  client.doc.destroy();
  return { cites, text };
}

describe("Citation handles in inline code spans (#4380)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("enforces the single code-span rule across every case-table row and streaming cut", () => {
    const given1 = "[:1.2fy]";
    const given2 = "[:1.3ab]";
    const unknown = "[:99.1zz]";
    const opts: InlineScanOptions = {
      isGivenCodeSpanHandle: (ref) =>
        ref.passageNumber === 1 &&
        ((ref.index === 2 && ref.check === "fy") || (ref.index === 3 && ref.check === "ab")),
    };
    const rewrite = (text: string) =>
      rewriteInlineQuoteTags(
        [text],
        (tag) =>
          tag.kind === "sentence" && tag.raw === given1
            ? "[cite:mint0001]"
            : tag.kind === "sentence" && tag.raw === given2
              ? "[cite:mint0002]"
              : null,
        opts,
      )[0];

    expect(rewrite(`Revenue rose ${given1}.`)).toBe("Revenue rose [cite:mint0001].");
    expect(rewrite(`Revenue rose \`${given1}\`.`)).toBe("Revenue rose [cite:mint0001].");
    expect(rewrite(`Revenue rose \`${given1}\` \`${given2}\`.`)).toBe(
      "Revenue rose [cite:mint0001] [cite:mint0002].",
    );
    expect(rewrite(`Revenue rose \`${given1}\`\`${given2}\`.`)).toBe(
      `Revenue rose \`${given1}\`\`${given2}\`.`,
    );
    expect(rewrite(`Revenue rose \`${unknown}\`.`)).toBe(`Revenue rose \`${unknown}\`.`);
    expect(findInlineQuoteTags([`Revenue rose \`${unknown}\`.`], opts)).toEqual([]);
    expect(rewrite(`Check \`a[:1]\` and \`${given1} + x\`.`)).toBe(
      `Check \`a[:1]\` and \`${given1} + x\`.`,
    );
    const fenced = `\`\`\`md\n${given1}\n\`\`\``;
    expect(rewrite(fenced)).toBe(fenced);
    expect(rewrite(`Revenue rose \`\`${given1}\`\` and \`\` ${given1} \`\`.`)).toBe(
      "Revenue rose [cite:mint0001] and [cite:mint0001].",
    );
    expect(rewrite(`Revenue rose \`\` \`${given1}\` \`\`.`)).toBe(
      `Revenue rose \`\` \`${given1}\` \`\`.`,
    );
    expect(rewrite(`| Rev | 42 \`${given1}\` |`)).toBe("| Rev | 42 [cite:mint0001] |");
    expect(rewrite(`- Revenue rose \`${given1}\`.`)).toBe("- Revenue rose [cite:mint0001].");
    expect(rewrite(`## Summary \`${given1}\``)).toBe("## Summary [cite:mint0001]");
    expect(rewrite(`Revenue was 42 \`${given1}\`；营收为42\`${given1}\`。`)).toBe(
      "Revenue was 42 [cite:mint0001]；营收为42[cite:mint0001]。",
    );

    // Streaming cuts on wrapped handles: hold back while still possible, release on non-handle or landing.
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2f")).toBe("Revenue rose");
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy]")).toBe("Revenue rose");
    expect(trimIncompleteCitationTail("Revenue rose `` [:1.2fy] `")).toBe("Revenue rose");
    expect(trimIncompleteCitationTail("营收为42`[:1.2f")).toBe("营收为42");
    expect(trimIncompleteCitationTail("营收为42`[:1.2fy]")).toBe("营收为42");
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy]` and `[:1.3")).toBe(
      "Revenue rose `[:1.2fy]` and",
    );
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2f", { landed: true })).toBe(
      "Revenue rose `[:1.2f",
    );
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy] + x")).toBe(
      "Revenue rose `[:1.2fy] + x",
    );
    expect(trimIncompleteCitationTail("Revenue rose `a[:1]")).toBe("Revenue rose `a[:1]");
    expect(trimIncompleteCitationTail("Line one  `[:1.2f")).toBe("Line one  ");
  });

  it("lands identical Citations for backtick-wrapped and bare handles in propose_changes and create_mind (EN and ZH)", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    const sources = await createSourceFolder();
    const [enDoc, zhDoc, revokeDoc, notCitedDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        [
          "# Harborview Report",
          "",
          "Harborview depot recorded 19 cold-room excursions in 2025. Electricity costs rose 14.5 percent year on year.",
        ].join("\n"),
      ),
      await writeSourceFile(
        sources,
        "青湾冷库.md",
        ["# 青湾保税冷库报告", "", "青湾保税冷库累计发生27次温控偏差。电费同比上升28.7%。"].join(
          "\n",
        ),
      ),
      await writeSourceFile(
        sources,
        "Revoked.md",
        "# Revoked\n\nTemporary figures were 77 units in Q1.\n",
      ),
      await writeSourceFile(
        sources,
        "NotCited.md",
        "# NotCited\n\nInternal draft note says 88 units in Q2.\n",
      ),
    ]);
    if (!enDoc || !zhDoc || !revokeDoc || !notCitedDoc) throw new Error("Documents missing");

    const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
    const privateFolder = await core.createLibraryGroup({ name: "Private", description: "" });
    for (const d of [enDoc, zhDoc, revokeDoc, notCitedDoc]) {
      await core.assignDocumentGroup(d.id, shared.id);
    }
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Writer",
      client: "claude-code",
      folderIds: [shared.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const enHandles = extractHandles(
        await agent.callTool({
          name: "search",
          arguments: { query: "Harborview excursions Electricity", cited: true },
        }),
      );
      const zhHandles = extractHandles(
        await agent.callTool({
          name: "search",
          arguments: { query: "青湾保税冷库 电费", cited: true },
        }),
      );
      const revokeHandle = extractHandles(
        await agent.callTool({
          name: "search",
          arguments: { query: "Temporary figures 77 units", cited: true },
        }),
      )[0];
      const notCitedHandle = extractHandles(
        await agent.callTool({
          name: "search",
          arguments: { query: "Internal draft note 88 units", cited: true },
        }),
      )[0];
      const [hEn1, hEn2] = enHandles;
      const [hZh1, hZh2] = zhHandles;
      if (!hEn1 || !hEn2 || !hZh1 || !hZh2 || !revokeHandle || !notCitedHandle) {
        throw new Error("Expected sentence handles from search");
      }

      // Revoke revokeDoc and mark notCitedDoc not-cited: wrapped handles for both must stay literal.
      await core.assignDocumentGroup(revokeDoc.id, privateFolder.id);
      await core.setNotCited(notCitedDoc.id, true);

      const unknown = "[:999.1aa]";
      const buildMarkdown = (wrap: boolean) => {
        const w = (h: string) => (wrap ? `\`${h}\`` : h);
        return [
          `## Summary ${w(hEn1)}`,
          "",
          `Harborview recorded 19 excursions ${w(hEn1)} and costs rose 14.5 percent ${w(hEn2)}.`,
          "",
          `Combined facts ${w(hEn1)} ${w(hEn2)} and mixed bare ${hEn1} with wrapped \`${hEn2}\`.`,
          "",
          `Double backticks ${wrap ? `\`\`${hEn1}\`\`` : hEn1} and spaced ${wrap ? `\`\` ${hEn2} \`\`` : hEn2}.`,
          "",
          `- Cold-room excursions totaled 19 ${w(hEn1)}.`,
          `- 青湾保税冷库累计发生27次温控偏差${w(hZh1)}，电费同比上升28.7%${w(hZh2)}。`,
          "",
          "| Metric | Figure |",
          "|---|---|",
          `| Excursions | 19 ${w(hEn1)} |`,
          `| 电费同比 | 28.7% ${w(hZh2)} |`,
        ].join("\n");
      };

      const bareMd = buildMarkdown(false);
      const wrappedMd = buildMarkdown(true);

      // 1. propose_changes: wrapped handles land with exact same Citations as bare handles in one call.
      const bareNote = await core.createMind({ title: "Bare", folderId: shared.id });
      const wrappedNote = await core.createMind({ title: "Wrapped", folderId: shared.id });

      const bareRes = structured<{ found: number; uncited: unknown[]; citations: unknown[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: bareNote.id, changes: [{ paragraph: "¶0+", text: bareMd }] },
        }),
      );
      const wrappedRes = structured<{ found: number; uncited: unknown[]; citations: unknown[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: wrappedNote.id, changes: [{ paragraph: "¶0+", text: wrappedMd }] },
        }),
      );

      expect(wrappedRes.found).toBe(bareRes.found);
      expect(wrappedRes.found).toBe(4);
      expect(wrappedRes.uncited).toEqual([]);
      expect(wrappedRes.citations).toEqual([]);

      const bareInspected = await inspectNoteCitations(core, bareNote.id);
      const wrappedInspected = await inspectNoteCitations(core, wrappedNote.id);
      expect(wrappedInspected.cites).toEqual(bareInspected.cites);
      expect(wrappedInspected.cites.length).toBeGreaterThanOrEqual(11);
      expect(wrappedInspected.text).toBe(bareInspected.text);
      expect(wrappedInspected.text).not.toContain("`");
      expect(wrappedInspected.text).not.toContain(hEn1);
      expect(wrappedInspected.text).not.toContain(hZh1);

      // 2. create_mind: literal code spans, fenced blocks, touching pairs, interior backticks,
      // never-given handles, revoked handles, and not-cited handles stay literal code.
      const literalMd = [
        `Valid wrapped handle \`${hEn1}\`.`,
        "",
        `Code lookalikes \`a[:1]\`, \`${hEn1} + x\`, \`\` \`${hEn1}\` \`\`, and touching \`${hEn1}\`\`${hEn2}\`.`,
        "",
        `Never given \`${unknown}\`, revoked \`${revokeHandle}\`, not-cited \`${notCitedHandle}\`.`,
        "",
        "```md",
        `${hEn1}`,
        "```",
      ].join("\n");

      const created = structured<{ mindId: string; found: number; citations: unknown[] }>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Literal Code Safety", folderId: shared.id, markdown: literalMd },
        }),
      );
      expect(created.found).toBe(1);
      expect(created.citations).toEqual([]);
      const litInspected = await inspectNoteCitations(core, created.mindId);
      expect(litInspected.cites).toHaveLength(1);
      expect(litInspected.text).toContain("a[:1]");
      expect(litInspected.text).toContain(`${hEn1} + x`);
      expect(litInspected.text).toContain(`\`${hEn1}\``);
      expect(litInspected.text).toContain(`${hEn1}\`\`${hEn2}`);
      expect(litInspected.text).toContain(unknown);
      expect(litInspected.text).toContain(revokeHandle);
      expect(litInspected.text).toContain(notCitedHandle);
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("streams English and Simplified Chinese replies with backtick-wrapped handles cleanly into real Citations without raw handles or empty code spans", async () => {
    let language: "en" | "zh" = "en";
    const ticks = () => new Promise<void>((resolve) => setTimeout(resolve, 60));

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const found = await agent.callTool({
            name: "search",
            arguments: {
              query: language === "en" ? "Harborview excursions" : "青湾保税冷库",
              cited: true,
            },
          });
          const goodHandle = extractHandles(found)[0];
          if (!goodHandle) throw new Error("Missing handle");
          const unknown = "[:999.99zz]";

          const chunks =
            language === "en"
              ? [
                  "Harborview recorded 19 excursions ",
                  `\`${goodHandle.slice(0, 4)}`,
                  goodHandle.slice(4),
                  "`. ",
                  `Literal \`${goodHandle} + x\` and \`${unknown}\`.`,
                ]
              : [
                  "青湾保税冷库累计发生27次温控偏差",
                  `\`${goodHandle.slice(0, 4)}`,
                  goodHandle.slice(4),
                  "`。",
                  `代码 \`${goodHandle} + x\` 与 \`${unknown}\`。`,
                ];

          let acc = "";
          for (const chunk of chunks) {
            acc += chunk;
            request.progress?.({ kind: "said", text: acc });
            await ticks();
          }
          return { kind: "finished", reply: acc };
        } finally {
          await agent.close();
        }
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const [enDoc, zhDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview depot recorded 19 cold-room excursions in 2025.\n",
      ),
      await writeSourceFile(
        sources,
        "青湾冷库.md",
        "# 青湾保税冷库\n\n青湾保税冷库累计发生27次温控偏差，电费同比上升28.7%。\n",
      ),
    ]);
    if (!enDoc || !zhDoc) throw new Error("Documents missing");

    const folder = await core.createLibraryGroup({ name: "ReplyStream", description: "" });
    await core.assignDocumentGroup(enDoc.id, folder.id);
    await core.assignDocumentGroup(zhDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Reply Test", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Draft.")]);
    await client.settled();

    try {
      for (const lang of ["en", "zh"] as const) {
        language = lang;
        const events: NoteTurnEvent[] = [];
        const off = core.on("agents.noteTurn", (ev) => events.push(ev));
        try {
          const asked = await core.askInNote({
            mindId: mind.id,
            words: lang === "en" ? "Report excursions" : "汇报偏差",
            pairingId: pairing.id,
            conversationId: null,
          });
          expect(asked.kind).toBe("started");
          if (asked.kind !== "started") throw new Error("Expected started");
          await expect
            .poll(() => events.find((ev) => ev.turnId === asked.turnId && ev.state === "landed"), {
              timeout: 30_000,
            })
            .toBeDefined();

          const turnEvents = events.filter((ev) => ev.turnId === asked.turnId);
          const working = turnEvents.filter(
            (ev) => ev.state === "working" && ev.reply.trim() !== "",
          );
          const landed = turnEvents.find((ev) => ev.state === "landed");
          expect(working.length).toBeGreaterThan(0);
          expect(landed).toBeDefined();

          for (const ev of working) {
            expect(ev.reply, `${lang} working: ${ev.reply}`).not.toContain("``");
            expect(ev.reply, `${lang} working: ${ev.reply}`).not.toMatch(
              /`\[:\d+\.\d[a-z]{0,2}\]?$/,
            );
          }

          expect(landed?.reply.match(/\[cite:[a-z0-9]{8}\]/g)).toHaveLength(1);
          expect(landed?.reply).not.toContain("``");
          expect(landed?.reply).toContain("+ x`");
          expect(landed?.reply).toContain("`[:999.99zz]`");

          if (landed) {
            const landedBlocks = replyBlocks(landed.reply, landed.citations);
            const renderedCites: Record<string, unknown>[] = [];
            const codeTexts: string[] = [];
            const walk = (
              nodes: readonly {
                type?: string;
                text?: string;
                attrs?: Record<string, unknown>;
                marks?: readonly { type: string }[];
                content?: readonly unknown[];
              }[],
            ) => {
              for (const n of nodes) {
                if (n.type === "citation" && n.attrs) renderedCites.push(n.attrs);
                if (n.type === "text" && n.text && n.marks?.some((m) => m.type === "code")) {
                  codeTexts.push(n.text);
                }
                if (Array.isArray(n.content)) {
                  walk(n.content as typeof nodes);
                }
              }
            };
            walk(landedBlocks as Parameters<typeof walk>[0]);
            expect(renderedCites).toHaveLength(1);
            expect(renderedCites[0]?.check).toBe("found");
            expect(codeTexts.some((t) => t.endsWith(" + x"))).toBe(true);
            expect(codeTexts).toContain("[:999.99zz]");

            const lastStreamed = working.at(-1);
            if (lastStreamed) {
              const streamedBlocks = replyBlocks(lastStreamed.reply, lastStreamed.citations, {
                streaming: true,
              });
              expect(streamedBlocks).toEqual(landedBlocks);
            }
          }
        } finally {
          off();
        }
      }
    } finally {
      client.doc.destroy();
    }
  }, 60_000);
});
