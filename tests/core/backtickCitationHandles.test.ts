/**
 * Citation handles wrapped in Markdown inline code spans (#4380, #4383):
 * - A code span counts as a Citation tag only when its entire CommonMark content is a sentence
 *   handle, handle list/range with a given handle, or given passage quote tag (in Note writes,
 *   deck changes, and Note replies; check_citations stays literal).
 * - Everything else (never-given wrapped handles, revoked/not-cited handles, code spans with any
 *   other text or interior backticks, touching pairs, fenced code blocks) stays literal.
 * - Streaming replies hold back an unclosed wrapped-tag prefix until it closes or non-tag text
 *   arrives, and trim cut-off wrapped tails on landing so no stray backtick appears.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  findInlineQuoteTags,
  type InlineScanOptions,
  rewriteInlineQuoteTags,
  trimIncompleteCitationTail,
} from "../../src/core/agents/inlineCitations";
import {
  buildCodeSpanScanOptions,
  previewScopeStamp,
  rememberPreviewResult,
  syncPreviewCache,
} from "../../src/core/agents/previewCitationCache";
import { SHORT_CITE_BIGRAMS, shortCiteCheck } from "../../src/core/agents/shortCiteHandles";
import type { Citation, NoteTurnEvent } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { withoutInertBrackets } from "../../src/shared/inertBrackets";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { handOver, started as startedHanded } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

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

/**
 * Picks a valid check bigram absent from `handles` and from the exact check letters of every
 * sentence index in `indices` on the same Passage(s), so made-up handles cannot match either live
 * or out-of-range checks (#1741). `shortCiteCheck` shifts by `5 * S (mod 422)` per sentence.
 */
function nonMatchingCheckLetters(
  handles: readonly string[],
  indices: readonly number[] = [1, 2],
): string {
  const mod = SHORT_CITE_BIGRAMS.length;
  const used = new Set<string>();
  for (const handle of handles) {
    const match = /^\[:\d+\.(\d+)([a-z]{2})\]$/.exec(handle);
    if (!match?.[1] || !match[2]) continue;
    const baseIndex = Number(match[1]);
    const basePos = SHORT_CITE_BIGRAMS.indexOf(match[2]);
    used.add(match[2]);
    if (basePos < 0) continue;
    for (const targetIndex of indices) {
      const targetPos = (((basePos + 5 * (targetIndex - baseIndex)) % mod) + mod) % mod;
      const targetBigram = SHORT_CITE_BIGRAMS[targetPos];
      if (targetBigram) used.add(targetBigram);
    }
  }
  const picked = SHORT_CITE_BIGRAMS.find((bigram) => !used.has(bigram));
  if (!picked) throw new Error("No unused check bigram");
  return picked;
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
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy]", { landed: true })).toBe(
      "Revenue rose `[:1.2fy]",
    );
    expect(trimIncompleteCitationTail("Revenue rose `[", { landed: true })).toBe("Revenue rose `[");
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy, 1.3")).toBe("Revenue rose");
    expect(trimIncompleteCitationTail("Revenue rose `[cite:p-1: quote")).toBe("Revenue rose");
    expect(trimIncompleteCitationTail("Revenue rose `[:1.2fy] + x")).toBe(
      "Revenue rose `[:1.2fy] + x",
    );
    expect(trimIncompleteCitationTail("Revenue rose `a[:1]")).toBe("Revenue rose `a[:1]");
    expect(trimIncompleteCitationTail("Line one  `[:1.2f")).toBe("Line one  ");
    // Unclosed complete given handle at tail drops only the backtick and resolves the Citation.
    expect(rewrite(`Revenue rose \`${given1}`)).toBe("Revenue rose [cite:mint0001]");
    expect(rewrite(`Revenue rose \`\` ${given1} \``)).toBe("Revenue rose [cite:mint0001]");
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

      const unknown = `[:999.1${nonMatchingCheckLetters([...enHandles, ...zhHandles, revokeHandle, notCitedHandle], [1])}]`;
      const wrongLetters = hEn1.replace(
        /[a-z]{2}\]$/,
        `${nonMatchingCheckLetters(enHandles, [1])}]`,
      );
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
        `Code lookalikes \`a[:1]\`, \`[:1.2]\`, \`[:P.Sxx]\`, \`${unknown} + x\`, \`${hEn1} + x\`, \`\` \`${hEn1}\` \`\`, and touching \`${hEn1}\`\`${hEn2}\`.`,
        "",
        `Never given \`${unknown}\` or \`${wrongLetters}\`, revoked \`${revokeHandle}\`, not-cited \`${notCitedHandle}\`.`,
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
      const bareUnknown = structured<{ citations: unknown[] }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Bare unknown",
            folderId: shared.id,
            markdown: `Never given ${unknown} or ${wrongLetters}.`,
          },
        }),
      );
      expect(bareUnknown.citations).toEqual([
        expect.objectContaining({ cite: unknown, check: "unknown" }),
        expect.objectContaining({ cite: wrongLetters, check: "unknown" }),
      ]);
      expect(created.citations).toEqual(bareUnknown.citations);
      const litInspected = await inspectNoteCitations(core, created.mindId);
      expect(litInspected.cites).toHaveLength(1);
      expect(litInspected.text).toContain("a[:1]");
      expect(litInspected.text).toContain(`${hEn1} + x`);
      expect(litInspected.text).toContain(`\`${hEn1}\``);
      expect(litInspected.text).toContain(`${hEn1}\`\`${hEn2}`);
      expect(litInspected.text).toContain(unknown);
      expect(litInspected.text).toContain(wrongLetters);
      expect(litInspected.text).toContain(revokeHandle);
      expect(litInspected.text).toContain(notCitedHandle);
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("streams English and Simplified Chinese replies with backtick-wrapped handles cleanly into real Citations without raw handles or empty code spans (conversation files switch off)", async () => {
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

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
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

  // protects=preview cache remembers code-span handle ownership across streaming previews so a 40 KB reply with 500 wrapped handles does not re-resolve handles on every chunk, while invalidating on notCited and stamp changes (#4383); fails_when=previewCache misses repeat resolveHandle across chunks or fails to drop cached entries after revocation/notCited
  it("caches code-span handle ownership across streaming previews and invalidates on notCited or scope/version changes (#4383)", () => {
    const cache = new Map<string, Citation | null>();
    const handles = Array.from({ length: 40 }, (_, i) => `[:1.${i + 1}fy]`);
    const base = Array.from(
      { length: 500 },
      (_, i) => `Finding ${i + 1}: harbour sector throughput held steady \`${handles[i % 40]}\`.`,
    ).join(" ");

    let resolveCalls = 0;
    const notCitedIds = new Set<string>();
    const makeOpts = (inScope: ReadonlySet<string>) =>
      buildCodeSpanScanOptions({
        pairingId: "p1",
        inScope,
        previewCache: cache,
        passageCites: {
          inspectNumber: () => null,
          inspectHandle: () => null,
          ownsExactShortHandle: () => false,
        },
        resolveHandle: (ref) => {
          resolveCalls++;
          return {
            status: "ok",
            passageId: `psg-${ref.index}`,
            contentHash: "h1",
            textHash: "t1",
            quote: "q",
            leading: ["q"],
            place: { documentId: "doc-1", position: 0 },
          };
        },
        handledPassage: (looked) => ({ passageId: looked.passageId }),
        snapshot: () => null,
        findPassageInScope: (id) => (inScope.has("doc-1") ? { passageId: id } : null),
        isNotCitedPlace: (id) => notCitedIds.has(id),
        notCited: (id) => notCitedIds.has(id),
      });

    const scope = new Set(["doc-1"]);
    const stamp1 = previewScopeStamp(["doc-1"], [], 1);
    for (let i = 0; i < 30; i++) {
      const text = `${base} token${i}`;
      syncPreviewCache(cache, stamp1, text, (id) => notCitedIds.has(id));
      const rewritten = rewriteInlineQuoteTags([text], () => "[cite:s1]", makeOpts(scope))[0] ?? "";
      expect(rewritten).not.toContain("`");
      rememberPreviewResult(cache, stamp1, text, { reply: rewritten, citations: [] });
    }
    // Only the 40 unique handles are resolved once on the first preview; previews 2..30 hit the cache.
    expect(resolveCalls).toBe(40);

    // Marking one Passage notCited invalidates only that Passage's cached code-span decision.
    notCitedIds.add("psg-1");
    syncPreviewCache(cache, stamp1, `${base} after-not-cited`, (id) => notCitedIds.has(id));
    const afterNotCited =
      rewriteInlineQuoteTags(
        ["Keep `[:1.1fy]` and `[:1.2fy]`."],
        () => "[cite:s1]",
        makeOpts(scope),
      )[0] ?? "";
    expect(afterNotCited).toBe("Keep `[:1.1fy]` and [cite:s1].");
    expect(resolveCalls).toBe(41);

    // Clearing notCited (cite-again) re-enables the previously blocked wrapped handle cleanly.
    notCitedIds.delete("psg-1");
    syncPreviewCache(cache, stamp1, `${base} after-cite-again`, (id) => notCitedIds.has(id));
    const afterCiteAgain =
      rewriteInlineQuoteTags(
        ["Keep `[:1.1fy]` and `[:1.2fy]`."],
        () => "[cite:s1]",
        makeOpts(scope),
      )[0] ?? "";
    expect(afterCiteAgain).toBe("Keep [cite:s1] and [cite:s1].");
    expect(resolveCalls).toBe(42);

    // Scope or issuedVersion change clears the code-span cache cleanly.
    const stamp2 = previewScopeStamp(["doc-1"], [], 2);
    syncPreviewCache(cache, stamp2, "Fresh `[:1.2fy]`.", (id) => notCitedIds.has(id));
    rewriteInlineQuoteTags(["Fresh `[:1.2fy]`."], () => "[cite:s1]", makeOpts(scope));
    expect(resolveCalls).toBe(43);
  });

  // protects=wrapped handles whose Passage changed or whose sentence index is out of range on a given live Passage are removed and reported with the same reason as bare handles, while wrapped lists and wrapped passage quote tags resolve identically to bare (#4383); fails_when=a changed or out-of-range wrapped handle stays as literal code or a wrapped list/quote tag is skipped
  it("reports changed and out-of-range wrapped handles and resolves wrapped lists and passage quote tags (#4383)", async () => {
    const { core } = await startAgentsCore(replyingModel("OK"));
    const sources = await createSourceFolder();
    const harbourPath = await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nNorth pier holds 14 boats every summer. South pier holds 9 boats every winter.\n",
    );
    const zhPath = await writeSourceFile(
      sources,
      "青湾冷库.md",
      "# 青湾冷库\n\n青湾保税冷库累计发生27次温控偏差。全年电费同比上升28.7%。\n",
    );
    const [harbour, zhDoc] = await addAndProcess(core, [harbourPath, zhPath]);
    if (!harbour || !zhDoc) throw new Error("Documents missing");

    const shared = await core.createLibraryGroup({ name: "Shared4383", description: "" });
    await core.assignDocumentGroup(harbour.id, shared.id);
    await core.assignDocumentGroup(zhDoc.id, shared.id);
    await core.setAgentsEnabled(true);
    const { launch, pairing } = await core.connectAgent({
      name: "Agent 4383",
      folderIds: [shared.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const readEn = await agent.callTool({
        name: "read_passages",
        arguments: { documentId: harbour.id, cited: true },
      });
      const readZh = await agent.callTool({
        name: "read_passages",
        arguments: { documentId: zhDoc.id, cited: true },
      });
      const enHandles = extractHandles(readEn);
      const zhHandles = extractHandles(readZh);
      const [h1, h2] = enHandles;
      const [z1] = zhHandles;
      if (!h1 || !h2 || !z1) throw new Error("Missing handles");

      // A second pairing can hash to h1's check bigram (1 in 422); pick one whose handle differs (#1741).
      let otherH1 = "";
      for (let attempt = 0; attempt < 10; attempt++) {
        const { launch: otherLaunch } = await core.connectAgent({
          name: `Other Agent 4383 ${attempt}`,
          folderIds: [shared.id],
          propose: true,
        });
        const otherAgent = await connectLegacyAgent(otherLaunch);
        try {
          const readOther = await otherAgent.callTool({
            name: "read_passages",
            arguments: { documentId: harbour.id, cited: true },
          });
          otherH1 = extractHandles(readOther)[0] ?? "";
        } finally {
          await otherAgent.close();
        }
        if (otherH1 !== "" && otherH1 !== h1) break;
      }
      expect(otherH1).toBeTruthy();
      expect(otherH1).not.toBe(h1);

      const enPassageId =
        structured<{ passages: { passageId: string }[] }>(readEn).passages[0]?.passageId ?? "";
      const zhPassageId =
        structured<{ passages: { passageId: string }[] }>(readZh).passages[0]?.passageId ?? "";
      expect(enPassageId).toBeTruthy();
      expect(zhPassageId).toBeTruthy();

      // 1. Wrapped list (short + shorthand + double-backtick) and wrapped passage quote tags (EN + ZH) resolve identically to bare.
      const h1Inner = h1.slice(2, -1);
      const h2Inner = h2.slice(2, -1);
      const h2Short = `.${h2Inner.split(".")[1]}`;
      const passageNum = h1Inner.split(".")[0] ?? "1";
      const wrongLetters = nonMatchingCheckLetters([...enHandles, ...zhHandles], [1, 2]);
      const wrongSameNum = `[:${passageNum}.1${wrongLetters}]`;
      const exampleHandle = `[:${passageNum}.2${wrongLetters}]`;
      const listAndQuoteNote = await core.createMind({
        title: "Lists and quotes",
        folderId: shared.id,
      });
      const res3 = structured<{
        found: number;
        uncited: unknown[];
        citations: { cite: string; check: string }[];
      }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: listAndQuoteNote.id,
            changes: [
              {
                paragraph: "¶0+",
                text: [
                  `Both piers \`[:${h1Inner}, ${h2Inner}]\`.`,
                  "",
                  `Shorthand list \`\` [:${h1Inner}, ${h2Short}] \`\`.`,
                  "",
                  `Exact quote \`[cite:${enPassageId}: North pier holds 14 boats every summer.]\`.`,
                  "",
                  `中文引文\`[cite:${zhPassageId}：青湾保税冷库累计发生27次温控偏差。]\`。`,
                  "",
                  `Mixed list \`[:${h1Inner}, 999.99zz]\` and unknown quote \`[cite:no-such-passage: text]\`.`,
                  `Wrong first \`[:999.99zz, ${h1Inner}]\`.`,
                  "",
                  `Handles look like \`[:P.Sxx]\`; for example \`${exampleHandle}\` or \`[:12.3]\`.`,
                  "",
                  `Wrong check letters \`${wrongSameNum}\` and other pairing \`${otherH1}\` stay literal.`,
                ].join("\n"),
              },
            ],
          },
        }),
      );
      expect(res3.found).toBeGreaterThanOrEqual(3);
      expect(res3.citations).toContainEqual(
        expect.objectContaining({ cite: "[:999.99zz]", check: "unknown" }),
      );
      const inspected3 = await inspectNoteCitations(core, listAndQuoteNote.id);
      expect(inspected3.cites).toHaveLength(8);
      expect(inspected3.text).not.toContain(`[:${h1Inner}, 999.99zz]`);
      expect(inspected3.text).not.toContain(`[:999.99zz, ${h1Inner}]`);
      expect(inspected3.text).toContain("[cite:no-such-passage: text]");
      expect(inspected3.text).toContain(
        `Handles look like [:P.Sxx]; for example ${exampleHandle} or [:12.3].`,
      );
      expect(inspected3.text).toContain(wrongSameNum);
      expect(inspected3.text).toContain(otherH1);
      expect(inspected3.text).not.toContain(enPassageId);
      expect(inspected3.text).not.toContain(zhPassageId);

      // 2. Out-of-range wrapped handle with this pairing's exact check letters is removed and reported (same as bare), while bogus check letters stay literal.
      const exactOorCheck = shortCiteCheck(pairing.id, enPassageId, harbour.contentHash, 99);
      const outOfRangeHandle = `[:${passageNum}.99${exactOorCheck}]`;
      const oorBare = await core.createMind({ title: "OOR Bare", folderId: shared.id });
      const oorWrapped = await core.createMind({ title: "OOR Wrapped", folderId: shared.id });
      const oorBareRes = structured<{ citations: { cite: string; check: string; text: string }[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: oorBare.id,
            changes: [{ paragraph: "¶0+", text: `Extra pier ${outOfRangeHandle}.` }],
          },
        }),
      );
      const oorWrappedRes = structured<{
        citations: { cite: string; check: string; text: string }[];
      }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: oorWrapped.id,
            changes: [{ paragraph: "¶0+", text: `Extra pier \`${outOfRangeHandle}\`.` }],
          },
        }),
      );
      expect(oorWrappedRes.citations).toEqual(oorBareRes.citations);
      expect(oorWrappedRes.citations[0]?.cite).toBe(outOfRangeHandle);
      expect(oorWrappedRes.citations[0]?.text).toContain("Harbour");
      const oorInspected = await inspectNoteCitations(core, oorWrapped.id);
      expect(oorInspected.text).not.toContain(outOfRangeHandle);
      expect(oorInspected.text).not.toContain("`");

      // 3. Changed Passage: edit Harbour.md so its contentHash changes while staying in scope.
      // Wrapped handle MUST be removed from the Note and reported as changed (identical to bare).
      await writeFile(
        harbourPath,
        "# Harbour\n\nNorth pier holds 28 boats every summer after the expansion.\n",
        "utf8",
      );
      await core.reconcileDocuments();
      await expect
        .poll(async () => {
          const docs = await core.listDocuments();
          const updated = docs.find((each) => each.id === harbour.id);
          return updated?.status === "ready" && updated.contentHash !== harbour.contentHash;
        })
        .toBe(true);

      const changedBareNote = await core.createMind({ title: "Changed Bare", folderId: shared.id });
      const changedBareRes = structured<{
        citations: { cite: string; check: string; text: string }[];
      }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: changedBareNote.id,
            changes: [{ paragraph: "¶0+", text: `North pier holds 14 boats ${h1}.` }],
          },
        }),
      );
      const changedNote = await core.createMind({ title: "Changed Wrapped", folderId: shared.id });
      const changedRes = structured<{ citations: { cite: string; check: string; text: string }[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: changedNote.id,
            changes: [{ paragraph: "¶0+", text: `North pier holds 14 boats \`${h1}\`.` }],
          },
        }),
      );
      expect(changedRes.citations).toEqual(changedBareRes.citations);
      const changedReport = changedRes.citations.find((each) => each.cite === h1);
      expect(changedReport?.check).toBe("not-found");
      expect(changedReport?.text).toContain(
        translate("en", "agents.propose.citationHandleChangedNamed", { document: "Harbour" }),
      );
      const changedInspected = await inspectNoteCitations(core, changedNote.id);
      expect(changedInspected.cites).toHaveLength(0);
      expect(changedInspected.text).not.toContain(h1);
      expect(changedInspected.text).not.toContain("`");
    } finally {
      await agent.close();
    }
  }, 60_000);

  // protects=propose_deck_changes resolves wrapped handles and wrapped handle lists into deck Citations with clean slide text while leaving never-given wrapped handles literal (#4383); fails_when=wrapped handles stay in deck text as code or produce no Citations
  it("resolves wrapped handles and wrapped lists in propose_deck_changes (#4383)", async () => {
    const { core, coast, writer, files, added } = await startedHanded();
    const survey = added[0];
    if (!survey) throw new Error("Survey missing");
    const agent = await connectLegacyAgent(writer.launch);
    try {
      const readSurvey = await agent.callTool({
        name: "read_passages",
        arguments: { documentId: survey.id, cited: true },
      });
      const handles = extractHandles(readSurvey);
      const h1 = handles[0];
      if (!h1) throw new Error("Missing handle");

      const deckPath = join(files, "WrappedHarbour.pptx");
      const slideXml = sp({
        id: 2,
        name: "Summary Box",
        spPr: xfrm(457_200, 914_400, 5_000_000, 914_400),
        body: txBody(para("South quay holds 17 boats.")),
      });
      await writeFile(deckPath, new Uint8Array(pptxOf({ slides: [{ shapes: slideXml }] })));
      const handed = structured<{ fileId: string }>(
        await handOver(agent, { path: deckPath, folderId: coast.id }),
      );
      const readDeck = structured<{ version: string }>(
        await agent.callTool({ name: "read_deck", arguments: { documentId: handed.fileId } }),
      );
      const h1Num = h1.slice(2, -1).split(".")[0] ?? "1";
      const wrongDeckLetters = nonMatchingCheckLetters(handles, [1, 2]);
      const deckExample1 = `[:${h1Num}.2${wrongDeckLetters}]`;
      const deckExample2 = `[:${h1Num}.1${wrongDeckLetters}]`;
      const deckProp = structured<{
        proposalId: string;
        status: string;
        unfoundCitations?: string[];
      }>(
        await agent.callTool({
          name: "propose_deck_changes",
          arguments: {
            documentId: handed.fileId,
            version: readDeck.version,
            summary: "Update with wrapped handle",
            changes: [
              {
                kind: "text",
                slide: 1,
                shape: "2",
                paragraphs: [
                  `North quay holds 42 boats \`${h1}\` and literal \`[:999.99zz]\`.`,
                  `Doc example \`${deckExample1}\` and \`${deckExample2}\`.`,
                  `Mixed citations \`[:999.99zz, ${h1.slice(2, -1)}]\`.`,
                ],
              },
            ],
          },
        }),
      );
      expect(deckProp.status).toBe("waiting");
      expect(deckProp.unfoundCitations ?? []).toEqual(["999.99zz"]);
      await core.acceptDeckProposal(deckProp.proposalId);
      const readAfter = structured<{
        slides: {
          shapes: { shapeId: string; paragraphs?: string[]; citations?: { quote: string }[] }[];
        }[];
      }>(await agent.callTool({ name: "read_deck", arguments: { documentId: handed.fileId } }));
      const shape = readAfter.slides[0]?.shapes.find((each) => each.shapeId === "2");
      expect(shape?.paragraphs).toEqual([
        "North quay holds 42 boats and literal `[:999.99zz]`.",
        `Doc example \`${deckExample1}\` and \`${deckExample2}\`.`,
        "Mixed citations.",
      ]);
      expect(shape?.citations).toHaveLength(1);
    } finally {
      await agent.close();
    }
  }, 60_000);

  // protects=on landing, an unclosed complete given handle drops only the backtick and keeps its Citation, while non-given unclosed spans and wrong-letter examples on held passage numbers stay literal while streaming and on landing (#4383); fails_when=a given handle loses its Citation, a stray backtick lands, or literal code examples are stripped
  it("keeps Citation on unclosed given handle and preserves literal code examples in streamed and landed replies (#4383, conversation files switch off)", async () => {
    let mode: "complete-no-close" | "literal-tail" | "wrong-letters" = "complete-no-close";
    let issuedHandle = "";
    let issuedBad = "";
    let otherPairingHandle = "";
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
            arguments: { query: "Harborview excursions", cited: true },
          });
          const foundHandles = extractHandles(found);
          const handle = foundHandles[0];
          if (!handle) throw new Error("Missing handle");
          issuedHandle = handle;
          const pNum = handle.slice(2, -1).split(".")[0] ?? "1";
          const bad = nonMatchingCheckLetters(foundHandles, [1, 2]);
          issuedBad = bad;
          let reply: string;
          if (mode === "complete-no-close") {
            reply = `Harborview recorded 19 excursions \`${handle}`;
          } else if (mode === "literal-tail") {
            reply = "Python slices like `[:3";
          } else {
            reply = `Handles look like \`[:P.Sxx]\`; for example \`[:${pNum}.2${bad}]\` or \`[:12.3]\`. Wrong \`[:${pNum}.1${bad}]\` and other \`${otherPairingHandle}\`.`;
            request.progress?.({ kind: "said", text: `Example \`[:${pNum}.2${bad}]\`` });
            await new Promise<void>((resolve) => setTimeout(resolve, 150));
          }
          request.progress?.({ kind: "said", text: reply });
          return { kind: "finished", reply };
        } finally {
          await agent.close();
        }
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview depot recorded 19 cold-room excursions in 2025.\n",
      ),
    ]);
    if (!doc) throw new Error("Document missing");
    const folder = await core.createLibraryGroup({ name: "UnclosedReply", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Unclosed Test", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Draft.")]);
    await client.settled();

    const runTurn = async (nextMode: typeof mode) => {
      mode = nextMode;
      const events: NoteTurnEvent[] = [];
      const off = core.on("agents.noteTurn", (ev) => events.push(ev));
      try {
        const asked = await core.askInNote({
          mindId: mind.id,
          words: `Report (${nextMode})`,
          pairingId: pairing.id,
          conversationId: null,
        });
        if (asked.kind !== "started") throw new Error("Expected started");
        await expect
          .poll(() => events.find((ev) => ev.turnId === asked.turnId && ev.state === "landed"), {
            timeout: 30_000,
          })
          .toBeDefined();
        return {
          streaming: events.filter((ev) => ev.turnId === asked.turnId && ev.state === "working"),
          landed: events.find((ev) => ev.turnId === asked.turnId && ev.state === "landed"),
        };
      } finally {
        off();
      }
    };

    try {
      const complete = await runTurn("complete-no-close");
      expect(complete.landed?.citations).toHaveLength(1);
      expect(complete.landed?.reply).not.toContain("`");
      expect(complete.landed?.reply).toMatch(
        /^Harborview recorded 19 excursions \[cite:[a-z0-9]{8}\]$/,
      );

      const literal = await runTurn("literal-tail");
      expect(literal.landed?.reply).toBe("Python slices like `[:3");
      expect(literal.landed?.citations ?? []).toHaveLength(0);

      for (let attempt = 0; attempt < 10; attempt++) {
        const { launch: otherLaunch } = await core.connectAgent({
          name: `Other Peer ${attempt}`,
          folderIds: [folder.id],
          propose: true,
        });
        const otherPeer = await connectLegacyAgent(otherLaunch);
        try {
          const otherRead = await otherPeer.callTool({
            name: "read_passages",
            arguments: { documentId: doc.id, cited: true },
          });
          otherPairingHandle = extractHandles(otherRead)[0] ?? "";
        } finally {
          await otherPeer.close();
        }
        if (
          otherPairingHandle !== "" &&
          otherPairingHandle.slice(-3, -1) !== issuedHandle.slice(-3, -1)
        ) {
          break;
        }
      }
      expect(otherPairingHandle).toBeTruthy();
      expect(otherPairingHandle).not.toBe(issuedHandle);

      const wrong = await runTurn("wrong-letters");
      const pNum = issuedHandle.slice(2, -1).split(".")[0] ?? "1";
      expect(
        wrong.streaming.some((event) => event.reply === `Example \`[:${pNum}.2${issuedBad}]\``),
      ).toBe(true);
      const expectedLiteral = `Handles look like \`[:P.Sxx]\`; for example \`[:${pNum}.2${issuedBad}]\` or \`[:12.3]\`. Wrong \`[:${pNum}.1${issuedBad}]\` and other \`${otherPairingHandle}\`.`;
      const streamedWithText = wrong.streaming.find((ev) =>
        (ev.reply ?? "").includes("Handles look like"),
      );
      expect(streamedWithText?.reply).toBe(expectedLiteral);
      expect(wrong.landed?.reply).toBe(expectedLiteral);
      expect(wrong.landed?.citations ?? []).toHaveLength(0);
    } finally {
      client.doc.destroy();
    }
  }, 60_000);

  // protects=real streaming preview cache reflects mid-stream not-cited, cite-again, newly issued handle, and folder revoke for both wrapped and bare handles (#4383); fails_when=cite-again stays raw code, not-cited/revoke keeps stale Citations, or newly issued wrapped handle stays raw code
  it("handles mid-stream not-cited, cite-again, newly issued handle, and revoke in real previews (#4383, conversation files switch off)", async () => {
    let stepGate: ((step: string) => Promise<void>) | null = null;
    let h1 = "";
    let h2 = "";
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
          const r1 = await agent.callTool({
            name: "read_passages",
            arguments: { documentId: doc1Id, cited: true },
          });
          h1 = extractHandles(r1)[0] ?? "";
          if (!h1) throw new Error("Missing h1");
          // Phase 1: initial wrapped + bare handles (cited).
          request.progress?.({ kind: "said", text: `P1 wrapped \`${h1}\` bare ${h1}` });
          await stepGate?.("after-p1");
          // Phase 2: doc1 marked not-cited mid-stream.
          request.progress?.({ kind: "said", text: `P2 wrapped \`${h1}\` bare ${h1}` });
          await stepGate?.("after-p2");
          // Phase 3: doc1 marked cited again mid-stream.
          request.progress?.({ kind: "said", text: `P3 wrapped \`${h1}\` bare ${h1}` });
          await stepGate?.("after-p3");
          // Phase 4: new handle issued mid-stream for doc2.
          const r2 = await agent.callTool({
            name: "read_passages",
            arguments: { documentId: doc2Id, cited: true },
          });
          h2 = extractHandles(r2)[0] ?? "";
          if (!h2) throw new Error("Missing h2");
          request.progress?.({ kind: "said", text: `P4 wrapped \`${h1}\` new \`${h2}\`` });
          await stepGate?.("after-p4");
          // Phase 5: doc1's folder revoked mid-stream while doc2 stays in scope.
          request.progress?.({ kind: "said", text: `P5 wrapped \`${h1}\` new \`${h2}\`` });
          await stepGate?.("after-p5");
          return { kind: "finished", reply: `Final \`${h1}\` and \`${h2}\`.` };
        } finally {
          await agent.close();
        }
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc1, doc2] = await addAndProcess(core, [
      await writeSourceFile(sources, "Alpha.md", "# Alpha\n\nAlpha pier handled 12 barges.\n"),
      await writeSourceFile(sources, "Beta.md", "# Beta\n\nBeta pier handled 34 barges.\n"),
    ]);
    if (!doc1 || !doc2) throw new Error("Documents missing");
    const doc1Id = doc1.id;
    const doc2Id = doc2.id;
    const folder1 = await core.createLibraryGroup({ name: "PreviewF1", description: "" });
    const folder2 = await core.createLibraryGroup({ name: "PreviewF2", description: "" });
    await core.assignDocumentGroup(doc1.id, folder1.id);
    await core.assignDocumentGroup(doc2.id, folder2.id);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder1.id, folder2.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Preview Live", folderId: folder2.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Draft.")]);
    await client.settled();

    const previews = new Map<string, NoteTurnEvent>();
    let turnId = "";
    const off = core.on("agents.noteTurn", (ev) => {
      if (turnId && ev.turnId !== turnId) return;
      if (ev.state === "working" && ev.reply) {
        const tag = ev.reply.slice(0, 2);
        if (/^P[1-5]$/.test(tag) && !previews.has(tag)) previews.set(tag, ev);
      }
    });

    const waitPreview = async (tag: string): Promise<NoteTurnEvent> => {
      await expect.poll(() => previews.get(tag), { timeout: 15_000 }).toBeDefined();
      const ev = previews.get(tag);
      if (!ev) throw new Error(`Missing preview ${tag}`);
      return ev;
    };

    stepGate = async (step) => {
      if (step === "after-p1") {
        await waitPreview("P1");
        await core.setNotCited(doc1.id, true);
      } else if (step === "after-p2") {
        await waitPreview("P2");
        await core.setNotCited(doc1.id, false);
      } else if (step === "after-p3") {
        await waitPreview("P3");
      } else if (step === "after-p4") {
        await waitPreview("P4");
        await core.updateAgent(pairing.id, { folderIds: [folder2.id] });
      } else if (step === "after-p5") {
        await waitPreview("P5");
      }
    };

    try {
      let landed: NoteTurnEvent | undefined;
      const offLand = core.on("agents.noteTurn", (ev) => {
        if (ev.turnId === turnId && ev.state === "landed") landed = ev;
      });
      try {
        const asked = await core.askInNote({
          mindId: mind.id,
          words: "Stream with mid-stream changes",
          pairingId: pairing.id,
          conversationId: null,
        });
        if (asked.kind !== "started") throw new Error("Expected started");
        turnId = asked.turnId;
        await expect.poll(() => landed, { timeout: 30_000 }).toBeDefined();

        const p1 = previews.get("P1");
        expect(p1?.reply).not.toContain("`");
        expect(p1?.reply).toContain("[cite:");
        expect(p1?.citations?.some((c) => c.citation.documentId === doc1.id)).toBe(true);

        const p2 = previews.get("P2");
        expect(p2?.reply).toContain(`\`${h1}\``);
        expect(p2?.citations?.filter((c) => c.citation.documentId === doc1.id) ?? []).toHaveLength(
          0,
        );

        const p3 = previews.get("P3");
        expect(p3?.reply).not.toContain("`");
        expect(p3?.reply).toMatch(/^P3 wrapped \[cite:s\d+\] bare \[cite:s\d+\]$/);
        expect(p3?.citations?.some((c) => c.citation.documentId === doc1.id)).toBe(true);

        const p4 = previews.get("P4");
        expect(p4?.reply).not.toContain("`");
        expect(p4?.citations?.some((c) => c.citation.documentId === doc1.id)).toBe(true);
        expect(p4?.citations?.some((c) => c.citation.documentId === doc2.id)).toBe(true);

        const p5 = previews.get("P5");
        expect(p5?.reply).toContain(`\`${h1}\``);
        expect(p5?.reply).not.toContain(`\`${h2}\``);
        expect(p5?.citations?.some((c) => c.citation.documentId === doc1.id)).toBe(false);
        expect(p5?.citations?.some((c) => c.citation.documentId === doc2.id)).toBe(true);
      } finally {
        offLand();
      }
    } finally {
      off();
      client.doc.destroy();
    }
  }, 60_000);
});
