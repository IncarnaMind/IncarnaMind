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
import {
  findInlineQuoteTags,
  type InlineScanOptions,
  rewriteInlineQuoteTags,
  trimIncompleteCitationTail,
} from "../../src/core/agents/inlineCitations";
import { SHORT_CITE_BIGRAMS, shortCiteCheck } from "../../src/core/agents/shortCiteHandles";
import { translate } from "../../src/shared/i18n";
import { withoutInertBrackets } from "../../src/shared/inertBrackets";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { handOver, started as startedHanded } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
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
});
