import type { JSONContent } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { type AgentAccessDeps, forgetTold, MAX_DRAFT_CHARS } from "../../src/core/agents/access";
import type { ToldVersionsState } from "../../src/core/agents/namedNotePlaces";
import { namedNote } from "../../src/core/agents/proposals";
import { AgentRefusedError } from "../../src/core/agents/refusals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
} from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { decideProposals, pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { agentsAdapter, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createMemoryKeychain, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { random } from "../helpers/random";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Proposed {
  status: "applied" | "waiting";
  version: string;
  lastParagraph: string | null;
  wrote?: string;
  placed?: string;
  outline?: string[];
  outlineLeft?: string;
  found: number;
  citations: { cite: string; check: string }[];
}

interface ReadResult {
  markdown: string;
  offset: number;
  nextOffset: number | null;
  nextFrom?: string;
  left?: string;
  version?: string;
}

const lines = (json: JSONContent): string[] =>
  (json.content ?? []).map((node) =>
    (node.content ?? []).map((each) => (each.type === "text" ? (each.text ?? "") : "")).join(""),
  );

function refusal(result: unknown): string {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
}

async function readNamed(
  agent: Agent,
  mindId: string,
  extra: Record<string, unknown> = {},
): Promise<ReadResult> {
  return structured<ReadResult>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true, ...extra } }),
  );
}

async function setup(blocks: JSONContent[] = [], docs: { name: string; text: string }[] = []) {
  const keychain = createMemoryKeychain();
  const { core, dataDir } = await startAgentsCore(replyingModel(), { keychain });
  const folder = await core.createLibraryGroup({ name: "Reports", description: "Field reports." });
  const source = await createSourceFolder();
  const files = [];
  for (const doc of docs) {
    files.push(await writeSourceFile(source, doc.name, doc.text));
  }
  const documents = files.length > 0 ? await addAndProcess(core, files) : [];
  for (const doc of documents) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  if (blocks.length > 0) {
    writeMind(client, blocks);
    await client.settled();
  }
  return { core, dataDir, keychain, launch, folder, documents, agent, mind, client };
}

describe("long Note chains and read_mind/propose_changes bounds (#4033)", () => {
  // protects=a single propose_changes call accepts up to 100,000 characters in one place or across 120+ changes, and refuses past 100,000; fails_when=20,000 per change or 50 changes rejects a long summary after it was written
  it("takes a 100,000-char single change and a 120-change call, and refuses past 100,000 chars", async () => {
    const { core, agent, mind, client } = await setup([heading(1, ""), note("")]);
    const v0 = (await readNamed(agent, mind.id)).version ?? "";

    // Over 20,000 chars in one place (60,000 chars) succeeds instead of refusing at 20,000.
    const unit = "Quarterly throughput reached 84,871 tonnes across all coastal berths. ";
    const text60k = Array.from({ length: 150 }, (_, i) => `Section ${i + 1}. ${unit.repeat(5)}`)
      .join("\n\n")
      .slice(0, 60_000);
    const wrote60k = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: mind.id, version: v0, changes: [{ paragraph: "¶0+", text: text60k }] },
      }),
    );
    expect(wrote60k.status).toBe("applied");
    expect(wrote60k.wrote).toMatch(/^¶1 to ¶/);

    // Exactly 100,000 chars in one change on a fresh Note succeeds; 100,001 is refused in EN and zh-CN.
    const fresh = await core.createMind({ folderId: mind.folderId });
    const freshClient = await connectToMind(core, fresh.id);
    writeMind(freshClient, [heading(1, ""), note("")]);
    await freshClient.settled();
    const vFresh = (await readNamed(agent, fresh.id)).version ?? "";
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: fresh.id,
            version: vFresh,
            changes: [{ paragraph: "¶0+", text: "a".repeat(MAX_DRAFT_CHARS + 1) }],
          },
        }),
      ),
    ).toContain("100000");
    await core.updateSettings({ user: { language: "zh-CN" } });
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: fresh.id,
            version: vFresh,
            changes: [
              { paragraph: "¶0+", text: "a".repeat(60_000) },
              { paragraph: "¶+", text: "b".repeat(40_001) },
            ],
          },
        }),
      ),
    ).toContain("100000");
    await core.updateSettings({ user: { language: "en" } });

    const exact100k = Array.from({ length: 200 }, (_, i) => `P${i + 1}: ${"x".repeat(490)}`)
      .join("\n\n")
      .slice(0, MAX_DRAFT_CHARS);
    const wrote100k = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: fresh.id,
          version: vFresh,
          changes: [{ paragraph: "¶0+", text: exact100k }],
        },
      }),
    );
    expect(wrote100k.status).toBe("applied");

    // 120 changes in one call through the Tool succeed and land in order.
    const many = await core.createMind({ folderId: mind.folderId });
    const manyClient = await connectToMind(core, many.id);
    writeMind(manyClient, [heading(1, ""), note("")]);
    await manyClient.settled();
    const vMany = (await readNamed(agent, many.id)).version ?? "";
    const changes120 = Array.from({ length: 120 }, (_, i) => ({
      paragraph: i === 0 ? "¶0+" : "¶+",
      text: `Report item ${i + 1}.`,
    }));
    const wrote120 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: many.id, version: vMany, changes: changes120 },
      }),
    );
    expect(wrote120.status).toBe("applied");
    expect(wrote120.wrote).toBe("¶1 to ¶120");
    expect(wrote120.lastParagraph).toBe("¶120");
    await manyClient.settled();
    const manyLines = lines(readMind(manyClient).toJSON());
    expect(manyLines).toHaveLength(120);
    expect(manyLines[0]).toBe("Report item 1.");
    expect(manyLines[119]).toBe("Report item 120.");

    // 120 rewrites in one waiting batch resolve cleanly through resolveProposals.
    const v120 = (await readNamed(agent, many.id)).version ?? "";
    const rewrites120 = Array.from({ length: 120 }, (_, i) => ({
      paragraph: `¶${i + 1}`,
      text: `Updated item ${i + 1}.`,
    }));
    const rewritten120 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: many.id, version: v120, changes: rewrites120 },
      }),
    );
    expect(rewritten120.wrote).toBe("¶1 to ¶120");
    await manyClient.settled();
    if (pendingProposals(manyClient.blocks).length > 0) {
      resolveProposals(manyClient.blocks, () => true, "accept");
      await manyClient.settled();
    }
    expect(lines(readMind(manyClient).toJSON())[119]).toBe("Updated item 120.");
    await client.settled();
  }, 120_000);

  // protects=dollar figures around a Citation are money, never a formula, while real formulas swallowing a Citation are still refused; fails_when="$328,523 [cite:…] … $…" is refused as a formula or loses its Citation
  it("treats $ followed by digits as money around Citations in rewrites, adds and create_mind", async () => {
    const { agent, mind, client, documents } = await setup(
      [
        heading(1, ""),
        {
          type: "paragraph",
          attrs: { id: "math-p1" },
          content: [
            { type: "text", text: "Existing formula " },
            { type: "inlineMath", attrs: { latex: "F = ma" } },
            { type: "text", text: " and costs." },
          ],
        },
      ],
      [
        {
          name: "Budget.md",
          text: "Total remediation reached $328,523 across twelve sites. Kestrel invoice totaled $84,600.",
        },
      ],
    );
    const read = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[0]?.id, cited: true },
      }),
    );
    const handles = [...(read.passages[0]?.text ?? "").matchAll(/\[cite:[a-z2-9]{6}\.\d+\]/g)].map(
      (m) => m[0],
    );
    const h1 = handles[0] ?? "";
    const h2 = handles[1] ?? "";
    expect(h1).toMatch(/^\[cite:/);
    expect(h2).toMatch(/^\[cite:/);

    const v1 = (await readNamed(agent, mind.id)).version ?? "";
    const res = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v1,
          changes: [
            {
              paragraph: "¶1",
              text: `Formula $F = ma$ held while spend hit $328,523 ${h1} versus $84,600 ${h2}.`,
            },
            {
              paragraph: "¶1+",
              text: `The peak invoice was $84,600 ${h2} ($328,523 total ${h1}).`,
            },
          ],
        },
      }),
    );
    expect(res.status).toBe("waiting");
    expect(res.found).toBe(2);
    await client.settled();
    resolveProposals(client.blocks, () => true, "accept");
    await client.settled();
    const json = readMind(client).toJSON();
    const mathNodes = (json.content ?? []).flatMap((block: JSONContent) =>
      (block.content ?? []).filter((node: JSONContent) => node.type === "inlineMath"),
    );
    expect(mathNodes).toMatchObject([{ type: "inlineMath", attrs: { latex: "F = ma" } }]);
    const citeNodes = (json.content ?? []).flatMap((block: JSONContent) =>
      (block.content ?? []).filter((node: JSONContent) => node.type === "citation"),
    );
    expect(citeNodes).toHaveLength(4);

    // Real formula in add and create_mind is still refused when swallowing a Citation.
    const afterAcceptV = (await readNamed(agent, mind.id)).version ?? "";
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: afterAcceptV,
            changes: [{ paragraph: "¶+", text: `Check $x ${h1} y$.` }],
          },
        }),
      ),
    ).toMatch(/formula|公式/);

    const created = structured<{ mindId: string; found: number }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Costs",
          markdown: `Total spend was $328,523 ${h1} and Kestrel billed $84,600 ${h2}.`,
        },
      }),
    );
    expect(created.found).toBe(2);
  }, 120_000);

  // protects=¶+ continues after the agent's last change (add, rewrite, or removal) or appends at the end when the agent made no change to this Note, while ¶end+ always appends after the last paragraph and refuses stale versions; fails_when=¶end+ lands in the middle or bypasses stale checks, or bare ¶+ misplaces after a mid-Note edit
  it("keeps ¶+ after last change (or end when unchanged) and adds ¶end+ for end of Note", async () => {
    const { core, agent, folder, mind, client } = await setup([
      note("One."),
      note("Two."),
      note("Three."),
    ]);

    // (c) Bare ¶+ on a Note this agent has made no change to lands at the end.
    const untouched = await core.createMind({ title: "Fresh", folderId: folder.id });
    const untouchedClient = await connectToMind(core, untouched.id);
    writeMind(untouchedClient, [note("Alpha."), note("Beta.")]);
    await untouchedClient.settled();
    const untouchedV = (await readNamed(agent, untouched.id)).version ?? "";
    const freshAppend = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: untouched.id,
          version: untouchedV,
          changes: [{ paragraph: "¶+", text: "Gamma." }],
        },
      }),
    );
    expect(freshAppend.wrote).toBe("¶3");
    expect(freshAppend.placed).toBe(
      "Added at the end (after ¶2), because your last call on this note was a read.",
    );
    await untouchedClient.settled();
    expect(lines(readMind(untouchedClient).toJSON())).toEqual(["Alpha.", "Beta.", "Gamma."]);

    // (b) After a rewrite of ¶2 in the middle: bare ¶+ lands right after ¶2 (before Three.).
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const rw = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [{ paragraph: "¶2", text: "Two revised." }],
        },
      }),
    );
    expect(rw.wrote).toBe("¶2");
    const afterRw = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: rw.version,
          changes: [{ paragraph: "¶+", text: "After two." }],
        },
      }),
    );
    expect(afterRw.wrote).toBe("¶3");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "One.",
      "Two revised.",
      "After two.",
      "Three.",
    ]);

    // (a) After a change in the middle (¶2): ¶end+ in a later call lands after the last paragraph.
    const mid = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: afterRw.version,
          changes: [{ paragraph: "¶2", text: "Two again." }],
        },
      }),
    );
    const atEnd = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: mid.version,
          changes: [{ paragraph: "¶end+", text: "Tail line." }],
        },
      }),
    );
    expect(atEnd.wrote).toBe("¶5");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "One.",
      "Two again.",
      "After two.",
      "Three.",
      "Tail line.",
    ]);

    // After removing ¶3 ("After two."): bare ¶+ lands where ¶3 was removed.
    const rm = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: atEnd.version,
          changes: [{ paragraph: "¶3", remove: true }],
        },
      }),
    );
    expect(rm.wrote).toBeUndefined();
    const afterRm = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: rm.version,
          changes: [{ paragraph: "¶+", text: "In place of three." }],
        },
      }),
    );
    expect(afterRm.wrote).toBe("¶3");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "One.",
      "Two again.",
      "In place of three.",
      "Three.",
      "Tail line.",
    ]);

    // After removing ¶1 (first paragraph of untitled Note): bare ¶+ lands at top (¶1).
    const rmFirst = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: afterRm.version,
          changes: [{ paragraph: "¶1", remove: true }],
        },
      }),
    );
    const afterRmFirst = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: rmFirst.version,
          changes: [{ paragraph: "¶+", text: "New first." }],
        },
      }),
    );
    expect(afterRmFirst.wrote).toBe("¶1");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "New first.",
      "Two again.",
      "In place of three.",
      "Three.",
      "Tail line.",
    ]);

    // (d) ¶end+ on a Note changed by the User since the version is refused as stale.
    const staleVersion = afterRmFirst.version;
    writeMind(client, [
      note("New first."),
      note("Two again."),
      note("In place of three."),
      note("Three edited by User."),
      note("Tail line."),
    ]);
    await client.settled();
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: staleVersion,
            changes: [{ paragraph: "¶end+", text: "Should refuse." }],
          },
        }),
      ),
    ).toMatch(/User changed|用户/);

    // ¶end+ with remove: true is refused.
    const latestV = (await readNamed(agent, mind.id)).version ?? "";
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: latestV,
            changes: [{ paragraph: "¶end+", remove: true }],
          },
        }),
      ),
    ).toMatch(/remove|删除/);
  }, 120_000);

  // protects=propose_changes returns wrote stretches and outline (headings and tables capped at 12) in named-read form; fails_when=next step lacks paragraph names for sections/tables it just wrote
  it("returns wrote stretches and outline (headings + tables, capped at 12)", async () => {
    const { agent, mind } = await setup([heading(1, "Summary"), note("")]);
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const sections = Array.from(
      { length: 13 },
      (_, i) => `## Section ${i + 1}\n\nBody paragraph ${i + 1}.`,
    ).join("\n\n");
    const table = "| Port | Tons |\n| --- | --- |\n| Larkmoor | 120 |";
    const res = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [{ paragraph: "¶0+", text: `${sections}\n\n${table}` }],
        },
      }),
    );
    expect(res.wrote).toBe("¶1 to ¶31");
    expect(res.outline).toHaveLength(12);
    expect(res.outline?.[0]).toBe("¶1 ## Section 1");
    expect(res.outline?.[11]).toBe("¶23 ## Section 12");
    expect(res.outlineLeft).toBe(
      "12 of 14 headings and tables: use read_mind with named: true and from/to to see the rest.",
    );

    // Writing a heading and a table alone returns both in outline, matching read_mind (named).
    const more = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: res.version,
          changes: [
            {
              paragraph: "¶+",
              text: "## Figures\n\n| Site | Cost |\n| --- | --- |\n| North | 50 |",
            },
          ],
        },
      }),
    );
    expect(more.outline).toEqual(["¶32 ## Figures", "¶33 (table, 2 rows)"]);
    const check = await readNamed(agent, mind.id, { from: "¶32", to: "¶33" });
    expect(check.markdown).toContain("¶32 ## Figures");
    expect(check.markdown).toContain("¶33 (table, 2 rows)");
    expect(check.markdown).toContain("North");
  }, 120_000);

  // protects=read_mind (named) supports from/to ranges, nextFrom paging with safe breaks, graceful offset notice, and rejects unknown arguments; fails_when=parts cut inside words/Citations, offset fails or loops, or limit is silently ignored
  it("pages named read_mind by from/to and nextFrom, answers offset gracefully, and rejects unknown args", async () => {
    const { core, agent, mind, documents } = await setup(
      [heading(1, ""), note("")],
      [
        {
          name: "Ops.md",
          text: "Larkmoor sailed 120 voyages in spring. Pellin sailed 95 voyages in summer.",
        },
      ],
    );
    const readDoc = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[0]?.id, cited: true },
      }),
    );
    const h1 = readDoc.passages[0]?.text.match(/\[cite:[a-z2-9]{6}\.\d+\]/)?.[0] ?? "";
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const body = Array.from({ length: 90 }, (_, i) =>
      `Paragraph ${i + 1}: Larkmoor terminal maintained steady operations across seasonal cycles ${h1}. `.repeat(
        4,
      ),
    ).join("\n\n");
    await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: mind.id, version: v0, changes: [{ paragraph: "¶0+", text: body }] },
    });

    // Range from/to
    const slice = await readNamed(agent, mind.id, { from: "¶10", to: "¶12" });
    expect(slice.markdown).toContain("¶10 Paragraph 10:");
    expect(slice.markdown).toContain("¶12 Paragraph 12:");
    expect(slice.markdown).not.toContain("¶9 ");
    expect(slice.markdown).not.toContain("¶13 ");
    expect(slice.nextFrom).toBeUndefined();

    // Full paging via nextFrom: every part starts/ends cleanly on whole paragraphs, never cuts [cite:...] or words.
    let from: string | undefined;
    let pages = 0;
    const seen = new Set<number>();
    for (;;) {
      const part = await readNamed(agent, mind.id, from ? { from } : {});
      pages += 1;
      expect(part.markdown).toMatch(/^¶\d+ /);
      expect(part.markdown).toMatch(/\.$/);
      expect(part.markdown).not.toMatch(/\[cite:[^\]]*$/);
      for (const m of part.markdown.matchAll(/^¶(\d+) /gm)) seen.add(Number(m[1]));
      if (!part.nextFrom) break;
      from = part.nextFrom;
    }
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(seen.size).toBe(90);

    // Passing offset: 1 or offset: 60 with named: true is NOT refused, starts at holding paragraph, and includes a notice.
    const byOff = await readNamed(agent, mind.id, { offset: 60 });
    expect(byOff.markdown).toMatch(/^¶1 Paragraph 1:/);
    expect(byOff.left).toMatch(/starts at ¶1/);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const byOffZh = await readNamed(agent, mind.id, { offset: 60 });
    expect(byOffZh.left).toContain("¶1");
    await core.updateSettings({ user: { language: "en" } });

    // Refusals: from without named, from + offset, to < from, unknown argument (limit).
    expect(
      refusal(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, from: "¶1" } }),
      ),
    ).toMatch(/named: true/);
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, from: "¶1", offset: 10 },
        }),
      ),
    ).toMatch(/either from or offset/);
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, from: "¶10", to: "¶5" },
        }),
      ),
    ).toMatch(/comes after/);
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, limit: 20 },
        }),
      ),
    ).toMatch(/limit|Unrecognized/i);
  }, 120_000);

  // protects=plain read_mind keeps [cite:…] inline and deduplicates footnotes by source; fails_when=plain read repeats one footnote per Citation
  it("deduplicates source footnotes in plain read_mind while keeping [cite:…] inline", async () => {
    const { agent, documents } = await setup(
      [],
      [
        {
          name: "Terminal.md",
          text: "Alpha berth handled 40 vessels. Beta berth handled 55 vessels. Gamma berth handled 70 vessels.",
        },
      ],
    );
    const readDoc = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[0]?.id, cited: true },
      }),
    );
    const handles = [
      ...(readDoc.passages[0]?.text ?? "").matchAll(/\[cite:[a-z2-9]{6}\.\d+\]/g),
    ].map((m) => m[0]);
    expect(handles.length).toBeGreaterThanOrEqual(3);
    const created = structured<{ mindId: string; found: number }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Berths",
          markdown: `Alpha handled 40 ${handles[0]}. Beta handled 55 ${handles[1]}. Gamma handled 70 ${handles[2]}.`,
        },
      }),
    );
    expect(created.found).toBe(3);

    const plain = structured<ReadResult>(
      await agent.callTool({
        name: "read_mind",
        arguments: { mindId: created.mindId, named: false },
      }),
    );
    const footnoteLines = plain.markdown.split("\n").filter((line) => /^\[\^\d+\]:/.test(line));
    expect(footnoteLines).toHaveLength(1);
    expect([...plain.markdown.matchAll(/\[cite:[a-z0-9]+\]\[\^1\]/g)]).toHaveLength(3);

    // Named read still uses inline [cite:…] without footnotes.
    const named = await readNamed(agent, created.mindId);
    expect([...named.markdown.matchAll(/\[cite:[a-z0-9]+\]/g)]).toHaveLength(3);
    expect(named.markdown).not.toContain("[^1]");
  }, 120_000);
});

describe("R1: where bare ¶+ lands (#4033)", () => {
  type R1Case = {
    name: string;
    initial: JSONContent[];
    prepare: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<{
      agent: Agent;
      mindId: string;
      version: string;
      readLines: () => Promise<string[]>;
    }>;
    expectedLines: string[];
    expectedTold:
      | { kind: "applied"; wrote: string; placed?: RegExp | null }
      | { kind: "refused"; message: string | RegExp };
    afterCheck?: (ctx: { agent: Agent; mindId: string; version: string }) => Promise<void>;
  };

  const cases: R1Case[] = [
    {
      name: "after own applied add: lands right after the added paragraph",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const added = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶1+", text: "Added." }],
            },
          }),
        );
        return {
          agent,
          mindId: mind.id,
          version: added.version,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Added.", "Next.", "Two.", "Three."],
      expectedTold: { kind: "applied", wrote: "¶3", placed: null },
    },
    {
      name: "after own applied rewrite: lands right after the rewritten paragraph",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rw = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶2", text: "Two revised." }],
            },
          }),
        );
        return {
          agent,
          mindId: mind.id,
          version: rw.version,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Next.", "Three."],
      expectedTold: { kind: "applied", wrote: "¶3", placed: null },
    },
    {
      name: "after own applied removal in middle: lands where the paragraph was removed",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rm = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶2", remove: true }],
            },
          }),
        );
        return {
          agent,
          mindId: mind.id,
          version: rm.version,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Next.", "Three."],
      expectedTold: { kind: "applied", wrote: "¶2", placed: null },
    },
    {
      name: "after own applied removal at top of untitled Note: lands at top (¶1)",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rm = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶1", remove: true }],
            },
          }),
        );
        return {
          agent,
          mindId: mind.id,
          version: rm.version,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["Next.", "Two.", "Three."],
      expectedTold: { kind: "applied", wrote: "¶1", placed: null },
    },
    {
      name: "after fresh whole read (no change since): lands at the end and says so",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        return {
          agent,
          mindId: mind.id,
          version: v0,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two.", "Three.", "Next."],
      expectedTold: {
        kind: "applied",
        wrote: "¶4",
        placed: /Added at the end \(after ¶3\), because your last call on this note was a read\./,
      },
    },
    {
      name: "after rewrite of ¶2 then whole read at same version: read resets it to the end",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v0,
            changes: [{ paragraph: "¶2", text: "Two revised." }],
          },
        });
        const reread = (await readNamed(agent, mind.id)).version ?? "";
        return {
          agent,
          mindId: mind.id,
          version: reread,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three.", "Next."],
      expectedTold: {
        kind: "applied",
        wrote: "¶4",
        placed: /Added at the end \(after ¶3\), because your last call on this note was a read\./,
      },
    },
    {
      name: "after rewrite of ¶2 then ranged read at same version: ranged read resets it to the end",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v0,
            changes: [{ paragraph: "¶2", text: "Two revised." }],
          },
        });
        const ranged = (await readNamed(agent, mind.id, { from: "¶1", to: "¶2" })).version ?? "";
        return {
          agent,
          mindId: mind.id,
          version: ranged,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three.", "Next."],
      expectedTold: {
        kind: "applied",
        wrote: "¶4",
        placed: /Added at the end \(after ¶3\), because your last call on this note was a read\./,
      },
    },
    {
      name: "second conversation of same pairing reads after first rewrote ¶2: lands at the end",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ agent, launch, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v0,
            changes: [{ paragraph: "¶2", text: "Two revised." }],
          },
        });
        const secondConversation = await connectLegacyAgent(launch);
        const vRead = (await readNamed(secondConversation, mind.id)).version ?? "";
        return {
          agent: secondConversation,
          mindId: mind.id,
          version: vRead,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three.", "Next."],
      expectedTold: {
        kind: "applied",
        wrote: "¶4",
        placed: /Added at the end \(after ¶3\), because your last call on this note was a read\./,
      },
    },
    {
      name: "after own change still waiting for the User: refused with why",
      initial: [note("User one."), note("User two."), note("User three.")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const held = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [
                { paragraph: "¶1", text: "Rewritten one." },
                { paragraph: "¶2", text: "Rewritten two." },
                { paragraph: "¶3", text: "Rewritten three." },
              ],
            },
          }),
        );
        expect(held.status).toBe("waiting");
        return {
          agent,
          mindId: mind.id,
          version: held.version,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["UserRewritten one.", "UserRewritten two.", "UserRewritten three."],
      expectedTold: {
        kind: "refused",
        message:
          "Your last change on this note is still waiting for the User, so ¶+ can’t continue after it: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
      },
    },
    {
      name: "after restart (current version not held in this run): refused with explicit-place way out",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ core, dataDir, keychain, launch, agent, mind }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rw = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶2", text: "Two revised." }],
            },
          }),
        );
        await agent.close();
        await core.close();
        const restarted = startCore(dataDir, { keychain, agents: await agentsAdapter(dataDir) });
        const freshAgent = await connectLegacyAgent(launch);
        const freshClient = await connectToMind(restarted, mind.id);
        await freshClient.settled();
        return {
          agent: freshAgent,
          mindId: mind.id,
          version: rw.version,
          readLines: async () => {
            await freshClient.settled();
            return lines(readMind(freshClient).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three."],
      expectedTold: {
        kind: "refused",
        message:
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
      },
      afterCheck: async ({ agent, mindId, version }) => {
        const ok = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version,
              changes: [{ paragraph: "¶end+", text: "Explicit end." }],
            },
          }),
        );
        expect(ok.status).toBe("applied");
        expect(ok.wrote).toBe("¶4");
      },
    },
    {
      name: "after delete-and-restore WITH another read between: refused",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ core, folder, agent, mind }) => {
        const other = await core.createMind({ title: "Other", folderId: folder.id });
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rw = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶2", text: "Two revised." }],
            },
          }),
        );
        await core.deleteMind(mind.id);
        await readNamed(agent, other.id);
        await core.restore([{ kind: "mind", id: mind.id }]);
        const restoredClient = await connectToMind(core, mind.id);
        return {
          agent,
          mindId: mind.id,
          version: rw.version,
          readLines: async () => {
            await restoredClient.settled();
            return lines(readMind(restoredClient).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three."],
      expectedTold: {
        kind: "refused",
        message:
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
      },
    },
    {
      name: "after delete-and-restore with NO read between: gives the exact same refusal",
      initial: [note("One."), note("Two."), note("Three.")],
      prepare: async ({ core, agent, mind }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        const rw = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: v0,
              changes: [{ paragraph: "¶2", text: "Two revised." }],
            },
          }),
        );
        await core.deleteMind(mind.id);
        await core.restore([{ kind: "mind", id: mind.id }]);
        const restoredClient = await connectToMind(core, mind.id);
        return {
          agent,
          mindId: mind.id,
          version: rw.version,
          readLines: async () => {
            await restoredClient.settled();
            return lines(readMind(restoredClient).toJSON());
          },
        };
      },
      expectedLines: ["One.", "Two revised.", "Three."],
      expectedTold: {
        kind: "refused",
        message:
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
      },
    },
    {
      name: "after fresh read of an empty Note: writes into it and says so",
      initial: [note("")],
      prepare: async ({ agent, mind, client }) => {
        const v0 = (await readNamed(agent, mind.id)).version ?? "";
        return {
          agent,
          mindId: mind.id,
          version: v0,
          readLines: async () => {
            await client.settled();
            return lines(readMind(client).toJSON());
          },
        };
      },
      expectedLines: ["Next."],
      expectedTold: {
        kind: "applied",
        wrote: "¶1",
        placed:
          /Added at the end of this empty note, because your last call on this note was a read\./,
      },
    },
  ];

  // protects=bare ¶+ lands where R1 specifies (after own applied change; at end with plain-language note after any read; refused after waiting, restart, or delete-and-restore with or without an intervening read); fails_when=bare ¶+ lands in the wrong place or silently appends after restart/restore
  it.each(cases)(
    "$name",
    async ({ initial, prepare, expectedLines, expectedTold, afterCheck }) => {
      const ctx = await setup(initial);
      const prepared = await prepare(ctx);
      const raw = await prepared.agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: prepared.mindId,
          version: prepared.version,
          changes: [{ paragraph: "¶+", text: "Next." }],
        },
      });
      if (expectedTold.kind === "refused") {
        const msg = refusal(raw);
        if (typeof expectedTold.message === "string") expect(msg).toBe(expectedTold.message);
        else expect(msg).toMatch(expectedTold.message);
      } else {
        const res = structured<Proposed>(raw);
        expect(res.status).toBe("applied");
        expect(res.wrote).toBe(expectedTold.wrote);
        if (expectedTold.placed === null) expect(res.placed).toBeUndefined();
        else if (expectedTold.placed) expect(res.placed).toMatch(expectedTold.placed);
      }
      expect(await prepared.readLines()).toEqual(expectedLines);
      if (afterCheck) await afterCheck(prepared);
    },
    120_000,
  );
});

describe("R2: names used only where seen at current numbering (#4033)", () => {
  const Q = [
    "Q1 stays here.",
    "Q2 stays here.",
    "Q3 stays here.",
    "Q4 stays here.",
    "Q5 stays here.",
    "Q6 stays here.",
    "Q7 stays here.",
    "Q8 stays here.",
  ] as const;
  const [Q1, Q2, , Q4, Q5, , Q7, Q8] = Q;

  type R2Case = {
    name: string;
    first: { paragraph: string; text?: string; remove?: true }[];
    between?: (agent: Agent, mindId: string, version: string) => Promise<string>;
    second: { paragraph: string; text?: string; remove?: true }[];
    expectedLines: string[];
    expectedTold: { kind: "applied"; wrote: string } | { kind: "refused"; message: string };
  };

  const cases: R2Case[] = [
    {
      name: "add 3 after ¶2, send ¶6 without reading: refused (Q3 untouched)",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶6", text: "Replaced Q6?" }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶6).",
      },
    },
    {
      name: "add 3 after ¶2, send ¶6+ without reading: refused",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶6+", text: "After Q6?" }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶6).",
      },
    },
    {
      name: "add 3 after ¶2, send ¶9 (guessing shifted Q6) without reading: refused",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶9", text: "Guessed Q6." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶6).",
      },
    },
    {
      name: "add 3 after ¶2, send ¶2 (before first place touched): applied",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶2", text: "Q2 edited." }],
      expectedLines: [Q1, "Q2 edited.", "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: { kind: "applied", wrote: "¶2" },
    },
    {
      name: "add 3 after ¶2, send ¶4 (inside wrote): applied",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶4", text: "Added B edited." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B edited.", "Added C.", ...Q.slice(2)],
      expectedTold: { kind: "applied", wrote: "¶4" },
    },
    {
      name: "add heading + 2 paras after ¶2, send ¶3 (in outline): applied",
      first: [{ paragraph: "¶2+", text: "## Inserted\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶3", text: "## Renamed" }],
      expectedLines: [Q1, Q2, "Renamed", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: { kind: "applied", wrote: "¶3" },
    },
    {
      name: "add 3 after ¶2, send ¶5+ (after known wrote paragraph): applied",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶5+", text: "Added D." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", "Added D.", ...Q.slice(2)],
      expectedTold: { kind: "applied", wrote: "¶6" },
    },
    {
      name: "add 3 after ¶2, send ¶end+: applied at the end",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶end+", text: "Tail." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2), "Tail."],
      expectedTold: { kind: "applied", wrote: "¶12" },
    },
    {
      name: "add 3 after ¶2, send ¶+: continues right after ¶5",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶+", text: "Added D." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", "Added D.", ...Q.slice(2)],
      expectedTold: { kind: "applied", wrote: "¶6" },
    },
    {
      name: "add 3 after ¶2, ranged read from ¶6 to ¶8, then ¶6 is seen and applied",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      between: async (agent, mindId) =>
        (await readNamed(agent, mindId, { from: "¶6", to: "¶8" })).version ?? "",
      second: [{ paragraph: "¶6", text: "Q3 updated." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", "Q3 updated.", ...Q.slice(3)],
      expectedTold: { kind: "applied", wrote: "¶6" },
    },
    {
      name: "add 3 after ¶2, ranged read from ¶6 to ¶8, then ¶10 (still unseen) is refused from ¶9",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      between: async (agent, mindId) =>
        (await readNamed(agent, mindId, { from: "¶6", to: "¶8" })).version ?? "",
      second: [{ paragraph: "¶10", text: "Unseen Q7." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶8 moved with your change: read there first (from: ¶9).",
      },
    },
    {
      name: "rewrite ¶3 in place (no shift), send ¶6 without re-reading: applied",
      first: [{ paragraph: "¶3", text: "Q3 rewritten." }],
      second: [{ paragraph: "¶6", text: "Q6 rewritten." }],
      expectedLines: [Q1, Q2, "Q3 rewritten.", Q4, Q5, "Q6 rewritten.", Q7, Q8],
      expectedTold: { kind: "applied", wrote: "¶6" },
    },
    {
      name: "add 3 after ¶2, then rewrite ¶2 in place (no second shift), send ¶6: still refused",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      between: async (agent, mindId, version) =>
        structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId, version, changes: [{ paragraph: "¶2", text: "Q2 edited." }] },
          }),
        ).version,
      second: [{ paragraph: "¶6", text: "Still unseen." }],
      expectedLines: [Q1, "Q2 edited.", "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶6).",
      },
    },
    {
      name: "remove ¶1 in untitled Note (shifts all down), send ¶2: refused from ¶1",
      first: [{ paragraph: "¶1", remove: true }],
      second: [{ paragraph: "¶2", text: "Wrong target." }],
      expectedLines: Q.slice(1),
      expectedTold: {
        kind: "refused",
        message: "Names from ¶1 moved with your change: read there first (from: ¶1).",
      },
    },
  ];

  // protects=after a change shifts paragraph numbering, names below the change are refused until read, while untouched names before it, wrote, outline, ¶+, and ¶end+ keep working, and no moved arithmetic line is returned; fails_when=a stale name silently replaces a shifted paragraph
  it.each(cases)(
    "$name",
    async ({ first, between, second, expectedLines, expectedTold }) => {
      const { agent, mind, client } = await setup(Q.map((text) => note(text)));
      const v0 = (await readNamed(agent, mind.id)).version ?? "";
      const step1 = structured<Proposed & { moved?: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: mind.id, version: v0, changes: first },
        }),
      );
      expect(step1.status).toBe("applied");
      expect(step1.moved).toBeUndefined();
      const nextVersion = between ? await between(agent, mind.id, step1.version) : step1.version;
      const raw = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: mind.id, version: nextVersion, changes: second },
      });
      if (expectedTold.kind === "refused") {
        expect(refusal(raw)).toBe(expectedTold.message);
      } else {
        const res = structured<Proposed>(raw);
        expect(res.status).toBe("applied");
        expect(res.wrote).toBe(expectedTold.wrote);
      }
      await client.settled();
      expect(lines(readMind(client).toJSON())).toEqual(expectedLines);
    },
    120_000,
  );
});

describe("F1–F5 regressions (#4033)", () => {
  // protects=writes of 500, 501, and 700 Blocks (short paragraphs, list items, and one large table) succeed and record AI use in batches without failing after the Note changed; fails_when=recordAiUse throws at 500 and hides the committed write behind "Something went wrong"
  it.each([
    { shape: "paragraphs", count: 500 },
    { shape: "paragraphs", count: 501 },
    { shape: "paragraphs", count: 700 },
    { shape: "list", count: 500 },
    { shape: "list", count: 501 },
    { shape: "list", count: 700 },
    { shape: "table", count: 500 },
    { shape: "table", count: 501 },
    { shape: "table", count: 700 },
  ] as const)(
    "F1: writes $count $shape Blocks cleanly and records AI use",
    async ({ shape, count }) => {
      const { core, agent, mind } = await setup([note("")]);
      const v0 = (await readNamed(agent, mind.id)).version ?? "";
      const text =
        shape === "paragraphs"
          ? Array.from({ length: count }, (_, i) => `P${i + 1}.`).join("\n\n")
          : shape === "list"
            ? Array.from({ length: count }, (_, i) => `- Item ${i + 1}.`).join("\n")
            : [
                "| Cell |",
                "| --- |",
                ...Array.from({ length: count - 1 }, (_, i) => `| R${i + 1} |`),
              ].join("\n");
      const res = structured<Proposed>(
        await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: mind.id, version: v0, changes: [{ paragraph: "¶0+", text }] },
        }),
      );
      expect(res.status).toBe("applied");
      expect(res.wrote).toBeDefined();
      const after = await readNamed(agent, mind.id, { from: "¶1", to: "¶5" });
      expect(after.version).toBe(res.version);
      const recorded = await core.listAiUse(mind.id);
      expect(recorded.length).toBeGreaterThan(0);
    },
    120_000,
  );

  // protects=a failure in post-write hooks (recordAiUse, noteChanged, checkTask) never replaces a committed Note write's true answer with "Something went wrong"; fails_when=a post-write throw makes the agent retry and write twice
  it("F1: still returns the true applied answer when post-write hooks throw", async () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    p.setAttribute("id", "b-1");
    p.insert(0, [new Y.XmlText("Opening.")]);
    fragment.insert(0, [p]);
    const mind = {
      id: "m-1",
      title: "Draft",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const reportError = vi.fn();
    let seq = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        reachOf: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        minds: () => [mind],
        mindBlocks: (_id, look) => look(fragment),
        editOwnMind: (_id, change) => ({ value: change(fragment), step: "step-1" }),
        recordAiUse: () => {
          throw new Error("ai_use disk error");
        },
        noteChanged: () => {
          throw new Error("listener error");
        },
        checkTask: () => {
          throw new Error("checkTask error");
        },
        newId: () => `id-${++seq}`,
        reportError,
      },
    );
    const read = await access.readMind({ mindId: "m-1", named: true });
    const res = await access.proposeChanges({
      mindId: "m-1",
      version: read.version ?? "",
      changes: [{ paragraph: "¶1+", text: "Added safely." }],
    });
    expect(res.status).toBe("applied");
    expect(res.wrote).toBe("¶2");
    expect(reportError).toHaveBeenCalledTimes(2);
    const loggedMessages = reportError.mock.calls.map(([err]) =>
      err instanceof Error ? err.message : String(err),
    );
    expect(loggedMessages).toEqual([
      "Post-commit hook recordAiUse failed for Mind m-1 (pairing pairing)",
      "Post-commit hook noteChanged failed for Mind m-1 (pairing pairing)",
    ]);
    for (const [err] of reportError.mock.calls) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).cause).toBeInstanceOf(Error);
    }

    // Also verify create_mind logs Note id, pairing, and hook name for noteChanged, opened, checkTask.
    reportError.mockClear();
    const createdDoc = new Y.Doc();
    const createdFrag = createdDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const createdMind = { ...mind, id: "m-created" };
    const createAccess = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        reachOf: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        minds: () => [createdMind],
        createMind: () => createdMind,
        mindBlocks: (_id, look) => look(createdFrag),
        editMind: (_id, change) => change(createdFrag),
        noteChanged: () => {
          throw new Error("noteChanged boom");
        },
        opened: () => {
          throw new Error("opened boom");
        },
        checkTask: () => {
          throw new Error("checkTask boom");
        },
        newId: () => `cid-${++seq}`,
        reportError,
      },
    );
    const made = await createAccess.createMind({
      title: "New Draft",
      folderId: "coast",
      markdown: "Initial note text.",
    });
    expect(made.mindId).toBe("m-created");
    expect(
      reportError.mock.calls.map(([err]) => (err instanceof Error ? err.message : String(err))),
    ).toEqual([
      "Post-commit hook noteChanged failed for Mind m-created (pairing pairing)",
      "Post-commit hook opened failed for Mind m-created (pairing pairing)",
      "Post-commit hook checkTask failed for Mind m-created (pairing pairing)",
    ]);
    createdDoc.destroy();
  });

  // protects=every tab divider in a four-tab Note appears once at the top of its tab's paragraphs across every nextFrom page boundary (never dropped, never orphaned on the previous page); fails_when=nextFrom skips a nameless tab unit so page 2 starts at ¶31 with no tab line
  it("F2: preserves every tab line across every page boundary of a four-tab Note", async () => {
    const tabNames = ["North", "South", "East", "West"];
    const blocks: JSONContent[] = [];
    // Size each tab to ~19,200 chars so every tab boundary sits right near the 20,000-char page edge.
    const filler =
      "Operational readiness across all coastal berths remained steady throughout the reporting cycle. ";
    for (let t = 0; t < tabNames.length; t++) {
      blocks.push({
        type: NOTE_TAB_NODE,
        attrs: { id: `tab-${t + 1}`, [NOTE_TAB_TITLE_ATTRIBUTE]: tabNames[t] },
      });
      for (let i = 1; i <= 30; i++) {
        blocks.push(note(`${tabNames[t]} item ${i}: ${filler.repeat(6)}`));
      }
    }
    const { agent, mind } = await setup(blocks);
    const pages: ReadResult[] = [];
    let from: string | undefined;
    for (;;) {
      const part = await readNamed(agent, mind.id, from ? { from } : {});
      pages.push(part);
      if (!part.nextFrom) break;
      from = part.nextFrom;
    }
    expect(pages.length).toBeGreaterThanOrEqual(4);
    const seenTabs = new Map<string, number>();
    const seenParas = new Set<number>();
    for (const page of pages) {
      // Never orphan a tab fence at the bottom of a page.
      expect(page.markdown.trimEnd()).not.toMatch(/```tab\n[^\n]+\n```$/);
      for (const tab of tabNames) {
        const fence = `\`\`\`tab\n${tab}\n\`\`\``;
        const hits = page.markdown.split(fence).length - 1;
        if (hits > 0) {
          seenTabs.set(tab, (seenTabs.get(tab) ?? 0) + hits);
          // Tab fence must be immediately followed by that tab's first paragraph on the SAME page.
          expect(page.markdown).toContain(`${fence}\n\n¶`);
          const afterFence = page.markdown.slice(page.markdown.indexOf(fence) + fence.length);
          expect(afterFence).toMatch(new RegExp(`^\\n\\n¶\\d+ ${tab} item 1:`));
        }
      }
      for (const m of page.markdown.matchAll(/^¶(\d+) /gm)) seenParas.add(Number(m[1]));
    }
    for (const tab of tabNames) {
      expect(seenTabs.get(tab), `tab ${tab} count`).toBe(1);
    }
    expect(seenParas.size).toBe(120);
  }, 120_000);

  // protects=digit-leading inline formulas ($2\pi r^2$, $1/r^3$, $3 \times 4 = 12$) stay inlineMath everywhere Markdown becomes Blocks, while two money amounts with a Citation between are never parsed as a formula; fails_when=digit-leading formulas render as plain dollar text or money+Citation triggers a formula error
  it("F3: keeps digit-leading formulas as inlineMath and keeps money amounts with a Citation as plain text", async () => {
    const formulaText =
      "Surface area is $2\\pi r^2$, field falls as $1/r^3$, and product is $3 \\times 4 = 12$.";
    const mathNodes = (nodes: readonly JSONContent[]): string[] => {
      const out: string[] = [];
      const walk = (node: JSONContent) => {
        if (node.type === "inlineMath" && typeof node.attrs?.latex === "string") {
          out.push(node.attrs.latex);
        }
        for (const child of node.content ?? []) walk(child);
      };
      for (const node of nodes) walk(node);
      return out;
    };
    expect(mathNodes(markdownToBlocks(formulaText))).toEqual([
      "2\\pi r^2",
      "1/r^3",
      "3 \\times 4 = 12",
    ]);

    const { core, agent, mind, client, documents } = await setup(
      [note("")],
      [
        {
          name: "Budget.md",
          text: "Revenue reached $328,523 in fiscal 2025. Operating costs totaled $84,600 for the year.",
        },
      ],
    );
    const readDoc = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[0]?.id, cited: true },
      }),
    );
    const handles = [
      ...(readDoc.passages[0]?.text ?? "").matchAll(/\[cite:[a-z2-9]{6}\.\d+\]/g),
    ].map((m) => m[0]);
    expect(handles.length).toBeGreaterThanOrEqual(2);

    // create_mind: formulas stay inlineMath; money + Citation stays plain text.
    const created = structured<{ mindId: string; found: number }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Formulas and Budget",
          markdown: `${formulaText}\n\nRevenue was $328,523 ${handles[0]} and costs were $84,600 ${handles[1]}.`,
        },
      }),
    );
    expect(created.found).toBe(2);
    const createdClient = await connectToMind(core, created.mindId);
    await createdClient.settled();
    const createdJson = readMind(createdClient).toJSON();
    expect(mathNodes(createdJson.content ?? [])).toEqual([
      "2\\pi r^2",
      "1/r^3",
      "3 \\times 4 = 12",
    ]);

    // propose_changes: both adding formulas and rewriting money + Citation succeed cleanly.
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const step1 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [
            {
              paragraph: "¶0+",
              text: `${formulaText}\n\nRevenue was $328,523 ${handles[0]} and costs were $84,600 ${handles[1]}.`,
            },
          ],
        },
      }),
    );
    expect(step1.status).toBe("applied");
    expect(step1.found).toBe(2);
    const step2 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: step1.version,
          changes: [
            {
              paragraph: "¶2",
              text: `Confirmed: revenue was $328,523 ${handles[0]} and costs were $84,600 ${handles[1]}.`,
            },
          ],
        },
      }),
    );
    expect(step2.status).toBe("applied");
    expect(step2.found).toBe(2);
    await client.settled();
    expect(mathNodes(readMind(client).toJSON().content ?? [])).toEqual([
      "2\\pi r^2",
      "1/r^3",
      "3 \\times 4 = 12",
    ]);
  }, 120_000);

  // protects=F4+F5 small fixes: outline reports "12 of N headings" and how to see the rest; waiting wrote says waiting; mid-paragraph offset says inside/mid-paragraph; Note A version on Note B says it belongs to another Note; ¶end+ beside another change in one call lands at the true end; rangeOrder and fromOutOfRange wording is clear in EN and ZH; fails_when=any of these messages is misleading or ¶end+ behaves like ¶+
  it("F4 & F5: outline count, waiting wrote, mid-paragraph offset, wrong-Note version, ¶end+ beside edits, and EN/ZH strings", async () => {
    const { core, folder, agent, mind, client } = await setup([
      note("One."),
      note("Two."),
      note("Three."),
      note("Four."),
    ]);

    // (5) ¶end+ beside another change in ONE call lands at the very end, NOT after ¶1.
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const mixed = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [
            { paragraph: "¶1", text: "One edited." },
            { paragraph: "¶end+", text: "At the very end." },
          ],
        },
      }),
    );
    expect(mixed.status).toBe("applied");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "One edited.",
      "Two.",
      "Three.",
      "Four.",
      "At the very end.",
    ]);

    // (4) Version from Note A used on Note B says it is from another Note (EN and ZH).
    const noteB = await core.createMind({ title: "Note B", folderId: folder.id });
    const clientB = await connectToMind(core, noteB.id);
    writeMind(clientB, [note("Beta content.")]);
    await clientB.settled();
    const versionA = (await readNamed(agent, mind.id)).version ?? "";
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: noteB.id,
            version: versionA,
            changes: [{ paragraph: "¶1", text: "Wrong note." }],
          },
        }),
      ),
    ).toBe(
      "That version is from another note. Read this note with read_mind (named: true) first, then pass the version it returns.",
    );
    await core.updateSettings({ user: { language: "zh-CN" } });
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: noteB.id,
            version: versionA,
            changes: [{ paragraph: "¶1", text: "Wrong note." }],
          },
        }),
      ),
    ).toContain("另一篇笔记");
    await core.updateSettings({ user: { language: "en" } });

    // (1) Outline stops at 12 and says "12 of 15 headings" + how to see the rest (EN & ZH).
    const outlineMind = await core.createMind({ title: "Headings", folderId: folder.id });
    const outlineV = (await readNamed(agent, outlineMind.id)).version ?? "";
    const fifteen = Array.from(
      { length: 15 },
      (_, i) => `## Heading ${i + 1}\n\nBody ${i + 1}.`,
    ).join("\n\n");
    const outRes = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: outlineMind.id,
          version: outlineV,
          changes: [{ paragraph: "¶0+", text: fifteen }],
        },
      }),
    );
    expect(outRes.outline).toHaveLength(12);
    expect(outRes.outlineLeft).toBe(
      "12 of 15 headings: use read_mind with named: true and from/to to see the rest.",
    );

    // (2) "wrote" on a change waiting for the User says waiting (EN & ZH).
    const waitV = (await readNamed(agent, noteB.id)).version ?? "";
    const waitRes = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: noteB.id,
          version: waitV,
          changes: [{ paragraph: "¶1", text: "Completely rewritten beta text." }],
        },
      }),
    );
    expect(waitRes.status).toBe("waiting");
    expect(waitRes.wrote).toBe("Waiting for the User (¶1)");

    // (3) Mid-paragraph offset on a single >20,000-char paragraph says inside/mid-paragraph, never "starts at ¶1".
    const giantMind = await core.createMind({ folderId: folder.id });
    const giantClient = await connectToMind(core, giantMind.id);
    writeMind(giantClient, [note("Long sentence with figures. ".repeat(900))]);
    await giantClient.settled();
    const mid = await readNamed(agent, giantMind.id, { offset: 5000 });
    expect(mid.left).toContain("inside ¶1");
    expect(mid.left).toContain("mid-paragraph");
    expect(mid.left).not.toContain("starts at ¶1");

    // F5 string checks: rangeOrder tells what to do; ZH fromOutOfRange omits "它的".
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, from: "¶4", to: "¶2" },
        }),
      ),
    ).toContain("pass the earlier paragraph in from");
    await core.updateSettings({ user: { language: "zh-CN" } });
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, from: "¶99" },
        }),
      ),
    ).not.toContain("它的");
    expect(
      refusal(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, from: "¶4", to: "¶2" },
        }),
      ),
    ).toContain("请把靠前的段落传入 from");
    await core.updateSettings({ user: { language: "en" } });
  }, 120_000);
});

describe("delta review F1–F8 and 500-sequence invariant (#4033)", () => {
  // protects=ranged read after a User edit makes ONLY the names shown in that ranged read usable (never all names); fails_when=mergeReadKnown returns null on a new version so ¶7 lands on Q6 or ¶1 overwrites the User's new line
  it("F1: ranged read after a User edit keeps only the names read, protecting the User's new line and Q1..Q7", async () => {
    const initial = [
      heading(1, "Report"),
      note("Q1 line."),
      note("Q2 line."),
      note("Q3 line."),
      note("Q4 line."),
      note("Q5 line."),
      note("Q6 line."),
      note("Q7 line."),
      note("Q8 line."),
    ];
    const { agent, mind, client } = await setup(initial);
    const v0 = (await readNamed(agent, mind.id)).version ?? "";

    // User types a new line at the top (under the title).
    const afterUser = [
      heading(1, "Report"),
      note("User new top line."),
      note("Q1 line."),
      note("Q2 line."),
      note("Q3 line."),
      note("Q4 line."),
      note("Q5 line."),
      note("Q6 line."),
      note("Q7 line."),
      note("Q8 line."),
    ];
    writeMind(client, afterUser);
    await client.settled();

    // First, propose ¶7 against stale v0 -> refused (User changed the note).
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v0,
            changes: [{ paragraph: "¶7", text: "Stale Q7." }],
          },
        }),
      ),
    ).toContain("The User changed this note");

    // Ranged read of ¶8..¶9 ONLY (which shows Q7 as ¶8 and Q8 as ¶9).
    const ranged = await readNamed(agent, mind.id, { from: "¶8", to: "¶9" });
    expect(ranged.markdown).toContain("¶8 Q7 line.");
    expect(ranged.markdown).toContain("¶9 Q8 line.");
    const vRanged = ranged.version ?? "";

    // Every name NOT in {¶8, ¶9} must be refused (including ¶7, ¶1, ¶4, ¶1+, ¶3+) and leave the Note untouched!
    for (const [paragraph, expectedFrom] of [
      ["¶7", "¶7"],
      ["¶1", "¶1"],
      ["¶4", "¶4"],
      ["¶1+", "¶1"],
      ["¶3+", "¶3"],
    ] as const) {
      const msg = refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: vRanged,
            changes: [{ paragraph, text: `Wrong target ${paragraph}.` }],
          },
        }),
      );
      expect(msg).toContain(`from: ${expectedFrom}`);
    }
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "Report",
      "User new top line.",
      "Q1 line.",
      "Q2 line.",
      "Q3 line.",
      "Q4 line.",
      "Q5 line.",
      "Q6 line.",
      "Q7 line.",
      "Q8 line.",
    ]);

    // Meanwhile ¶8 (which WAS shown in the ranged read) applies cleanly to Q7!
    const ok8 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: vRanged,
          changes: [{ paragraph: "¶8", text: "Q7 updated." }],
        },
      }),
    );
    expect(ok8.status).toBe("applied");
    expect(ok8.wrote).toBe("¶8");
    await client.settled();
    expect(lines(readMind(client).toJSON())[8]).toBe("Q7 updated.");
    expect(lines(readMind(client).toJSON())[1]).toBe("User new top line.");

    // Following the refusal's read (from: ¶7) makes ¶7 usable and lands on Q6.
    const read7 = await readNamed(agent, mind.id, { from: "¶7" });
    expect(read7.markdown).toContain("¶7 Q6 line.");
    const ok7 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read7.version ?? "",
          changes: [{ paragraph: "¶7", text: "Q6 updated." }],
        },
      }),
    );
    expect(ok7.status).toBe("applied");
    await client.settled();
    expect(lines(readMind(client).toJSON())[7]).toBe("Q6 updated.");
  }, 120_000);

  // protects=after a restart or delete-and-restore, every ¶N and ¶N+ is refused with the read to make while ¶0+ and ¶end+ stay usable (and only reveal what they wrote); fails_when=builtOnTold skips known-names check on !then so ¶7 lands on Q4 or ¶9 lands on Q6
  it("F2: after restart or delete-and-restore, refuses every ¶N and ¶N+ while keeping ¶0+ and ¶end+ usable", async () => {
    const Q = Array.from({ length: 8 }, (_, i) => `Q${i + 1} text.`);

    // Part A: Restart.
    const ctx = await setup(Q.map((text) => note(text)));
    const v0 = (await readNamed(ctx.agent, ctx.mind.id)).version ?? "";
    const shifted = structured<Proposed>(
      await ctx.agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: v0,
          changes: [{ paragraph: "¶2+", text: "Added 1.\n\nAdded 2.\n\nAdded 3." }],
        },
      }),
    );
    expect(shifted.status).toBe("applied");
    expect(shifted.wrote).toBe("¶3 to ¶5");
    await ctx.agent.close();
    await ctx.core.close();

    const restarted = startCore(ctx.dataDir, {
      keychain: ctx.keychain,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const freshAgent = await connectLegacyAgent(ctx.launch);
    const freshClient = await connectToMind(restarted, ctx.mind.id);
    await freshClient.settled();

    // ¶7 (would land on Q4), ¶9 (would land on Q6), and ¶2+ are ALL refused with the read to make.
    for (const [paragraph, expectedFrom] of [
      ["¶7", "¶7"],
      ["¶9", "¶9"],
      ["¶2+", "¶2"],
    ] as const) {
      const msg = refusal(
        await freshAgent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: ctx.mind.id,
            version: shifted.version,
            changes: [{ paragraph, text: `After restart ${paragraph}.` }],
          },
        }),
      );
      expect(msg).toContain("named: true");
      expect(msg).toContain(`from: ${expectedFrom}`);
    }
    await freshClient.settled();
    expect(lines(readMind(freshClient).toJSON())).toEqual([
      "Q1 text.",
      "Q2 text.",
      "Added 1.",
      "Added 2.",
      "Added 3.",
      ...Q.slice(2),
    ]);

    // ¶end+ stays usable after restart, and leaves unread paragraphs unknown!
    const atEnd = structured<Proposed>(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: shifted.version,
          changes: [{ paragraph: "¶end+", text: "Tail after restart." }],
        },
      }),
    );
    expect(atEnd.status).toBe("applied");
    expect(atEnd.wrote).toBe("¶12");
    expect(
      refusal(
        await freshAgent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: ctx.mind.id,
            version: atEnd.version,
            changes: [{ paragraph: "¶7", text: "Still unseen Q4." }],
          },
        }),
      ),
    ).toContain("from: ¶7");

    // Following the suggested read makes ¶7 usable and lands on the paragraph shown under ¶7.
    const readFrom7 = await readNamed(freshAgent, ctx.mind.id, { from: "¶7" });
    expect(readFrom7.markdown).toContain("¶7 Q4 text.");
    const okAfterRead = structured<Proposed>(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: readFrom7.version ?? "",
          changes: [{ paragraph: "¶7", text: "Q4 revised after read." }],
        },
      }),
    );
    expect(okAfterRead.status).toBe("applied");

    // Part B: Delete and restore.
    await restarted.deleteMind(ctx.mind.id);
    await restarted.restore([{ kind: "mind", id: ctx.mind.id }]);
    const restoredClient = await connectToMind(restarted, ctx.mind.id);
    await restoredClient.settled();

    expect(
      refusal(
        await freshAgent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: ctx.mind.id,
            version: okAfterRead.version,
            changes: [{ paragraph: "¶9", text: "After restore." }],
          },
        }),
      ),
    ).toContain("from: ¶9");

    // ¶0+ stays usable after delete-and-restore, and leaves ¶2..end unknown.
    const atTop = structured<Proposed>(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: okAfterRead.version,
          changes: [{ paragraph: "¶0+", text: "Top after restore." }],
        },
      }),
    );
    expect(atTop.status).toBe("applied");
    expect(atTop.wrote).toBe("¶1");
    expect(
      refusal(
        await freshAgent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: ctx.mind.id,
            version: atTop.version,
            changes: [{ paragraph: "¶2", text: "Still unseen after top add." }],
          },
        }),
      ),
    ).toContain("from: ¶2");

    await freshAgent.close();
    await restarted.close();
  }, 120_000);

  // protects=after a waiting change is accepted by the User, bare ¶+ lands right after it and says where; after it is declined, bare ¶+ refuses truthfully without saying "still waiting"; fails_when=accepted waiting change is refused as "still waiting"
  it("F3: bare ¶+ continues right after an accepted waiting change and refuses truthfully after decline", async () => {
    // Subcase 1: Waiting >50% rewrite accepted by the User -> bare ¶+ lands right after it.
    const { core, agent, mind, client } = await setup([
      note("User alpha."),
      note("User beta."),
      note("User gamma."),
    ]);
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    const held = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [
            { paragraph: "¶1", text: "Completely fresh first sentence." },
            { paragraph: "¶2", text: "Completely fresh second sentence." },
            { paragraph: "¶3", text: "Completely fresh third sentence." },
          ],
        },
      }),
    );
    expect(held.status).toBe("waiting");
    await client.settled();
    // User accepts the waiting change.
    client.doc.transact(() => {
      decideProposals(client.blocks, () => true, "accept");
    });
    await client.settled();
    const afterAccept = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: held.version,
          changes: [{ paragraph: "¶+", text: "Continued right after third." }],
        },
      }),
    );
    expect(afterAccept.status).toBe("applied");
    expect(afterAccept.wrote).toBe("¶4");
    expect(afterAccept.placed).toContain("accepted change");
    expect(afterAccept.placed).toContain("¶3");
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "Completely fresh first sentence.",
      "Completely fresh second sentence.",
      "Completely fresh third sentence.",
      "Continued right after third.",
    ]);

    // Subcase 2: Waiting add (standard User Note via in-app conversation grant) accepted vs declined.
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    for (const [id, text] of [
      ["u-1", "First."],
      ["u-2", "Second."],
      ["u-3", "Third."],
    ] as const) {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      p.insert(0, [new Y.XmlText(text)]);
      fragment.push([p]);
    }
    const otherMind = {
      id: "m-other",
      title: "Other",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    let seq = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        reachOf: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        minds: () => [otherMind],
        mindBlocks: (_id, look) => look(fragment),
        editMind: (_id, change) => change(fragment),
        newId: () => `req-${++seq}`,
      },
      // Conversation grant targeting a DIFFERENT Note forces standard waiting mode on m-other.
      {
        kind: "conversation",
        tools: ["read_mind", "propose_changes"],
        front: { mindId: "m-front", words: "edit", selection: null, folder: "coast" },
      },
    );

    // Waiting multi-paragraph add after ¶1 -> User accepts -> bare ¶+ lands right after Added B (¶4).
    const r0 = await access.readMind({ mindId: "m-other", named: true });
    const waitAdd = await access.proposeChanges({
      mindId: "m-other",
      version: r0.version ?? "",
      changes: [{ paragraph: "¶1+", text: "Added A.\n\nAdded B." }],
    });
    expect(waitAdd.status).toBe("waiting");
    doc.transact(() => {
      decideProposals(fragment, () => true, "accept");
    });
    const nextAfterAdd = await access.proposeChanges({
      mindId: "m-other",
      version: waitAdd.version,
      changes: [{ paragraph: "¶+", text: "After B." }],
    });
    expect(nextAfterAdd.status).toBe("waiting");
    expect(nextAfterAdd.placed).toContain("after ¶3");
    expect(nextAfterAdd.placed).toContain("waiting for the User");
    doc.transact(() => {
      decideProposals(fragment, () => true, "accept");
    });
    const textsNow = namedNote(fragment, {
      citation: () => null,
      waiting: "(waiting)",
      busy: "(busy)",
    }).paragraphs.map((p) => p.text);
    expect(textsNow).toEqual(["First.", "Added A.", "Added B.", "After B.", "Second.", "Third."]);

    // Waiting add declined by the User -> bare ¶+ refuses truthfully ("declined", NOT "still waiting").
    const r1 = await access.readMind({ mindId: "m-other", named: true });
    const waitDeclined = await access.proposeChanges({
      mindId: "m-other",
      version: r1.version ?? "",
      changes: [{ paragraph: "¶1+", text: "To be declined." }],
    });
    expect(waitDeclined.status).toBe("waiting");
    doc.transact(() => {
      decideProposals(fragment, () => true, "reject");
    });
    await expect(
      access.proposeChanges({
        mindId: "m-other",
        version: waitDeclined.version,
        changes: [{ paragraph: "¶+", text: "Should refuse." }],
      }),
    ).rejects.toThrow(/declined/i);

    await core.close();
    doc.destroy();
  }, 120_000);

  // protects=a tab divider before a 25,000, 30,000, or 45,000 char paragraph is never alone on a page, and every read-on line in named mode names a call that succeeds in named mode; fails_when=fittedPage cuts at \n\n after the divider or emits an offset line rejected in named mode
  it.each([25_000, 30_000, 45_000] as const)(
    "F4: never leaves a tab divider alone before a %d-char paragraph and every read-on call works in named mode",
    async (giantChars) => {
      const sentence = "Coastal berth throughput remained steady with verified cargo figures. ";
      const giantText = `${sentence.repeat(Math.ceil(giantChars / sentence.length)).slice(0, giantChars - 10)} GIANT-END.`;
      const leadFiller = "Early section operational summary for port terminal inspections. ".repeat(
        6,
      );
      const blocks: JSONContent[] = [
        { type: NOTE_TAB_NODE, attrs: { id: "tab-1", [NOTE_TAB_TITLE_ATTRIBUTE]: "Overview" } },
        ...Array.from({ length: 24 }, (_, i) => note(`Lead ${i + 1}: ${leadFiller}`)),
        { type: NOTE_TAB_NODE, attrs: { id: "tab-2", [NOTE_TAB_TITLE_ATTRIBUTE]: "Deep Log" } },
        note(giantText),
        { type: NOTE_TAB_NODE, attrs: { id: "tab-3", [NOTE_TAB_TITLE_ATTRIBUTE]: "Closing" } },
        note("Final short closing paragraph."),
      ];
      const { core, agent, mind } = await setup(blocks);

      for (const language of ["en", "zh-CN"] as const) {
        await core.updateSettings({ user: { language } });
        let args: Record<string, unknown> = { mindId: mind.id, named: true };
        const pages: ReadResult[] = [];
        for (let guard = 0; guard < 12; guard += 1) {
          const part = structured<ReadResult>(
            await agent.callTool({ name: "read_mind", arguments: args }),
          );
          pages.push(part);
          // No page may contain ONLY a tab divider, nor end with an orphaned tab divider.
          expect(part.markdown.trim()).not.toMatch(/^```tab\n[^\n]+\n```$/);
          expect(part.markdown.trimEnd()).not.toMatch(/```tab\n[^\n]+\n```$/);
          if (part.markdown.includes("```tab\nDeep Log\n```")) {
            expect(part.markdown).toMatch(/```tab\nDeep Log\n```\n\n¶25 /);
          }
          if (part.markdown.includes("```tab\nClosing\n```")) {
            expect(part.markdown).toMatch(/```tab\nClosing\n```\n\n¶26 Final short closing/);
          }
          if (part.nextOffset === null) break;
          // Every read-on line MUST tell the AI a working named: true call.
          expect(part.left).toBeDefined();
          expect(part.left).toContain("named: true");
          if (part.nextFrom !== undefined) {
            expect(part.left).toContain(part.nextFrom);
            args = { mindId: mind.id, named: true, from: part.nextFrom };
          } else {
            expect(part.left).toContain(String(part.nextOffset));
            expect(part.left).toMatch(/without from or to|不要传 from 或 to/);
            args = { mindId: mind.id, named: true, offset: part.nextOffset };
          }
        }
        const combined = pages.map((p) => p.markdown).join("\n\n");
        expect(combined).toContain("```tab\nOverview\n```");
        expect(combined).toContain("```tab\nDeep Log\n```");
        expect(combined).toContain("```tab\nClosing\n```");
        expect(combined).toContain("GIANT-END.");
        expect(combined).toContain("¶26 Final short closing paragraph.");
      }
      await core.updateSettings({ user: { language: "en" } });
    },
    120_000,
  );

  // protects=when an in-app run replaces a paragraph with an unnamed block (e.g. horizontal rule) and the window applies it, a bare ¶+ hits the second bareAddUnknown refusal truthfully instead of misplacing; fails_when=the second refusal path is dead or misplaces before the rule
  it("F5: reaches the second bareAddUnknown refusal when the last change's paragraph becomes unnamed after window apply", async () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    for (const [id, text] of [
      ["p-1", "Opening paragraph with enough User words so replacing the middle stays under half."],
      ["p-2", "Middle."],
      ["p-3", "Closing paragraph with enough User words so replacing the middle stays under half."],
    ] as const) {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      p.insert(0, [new Y.XmlText(text)]);
      fragment.push([p]);
    }
    const mind = {
      id: "m-f5",
      title: "Draft",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    let seq = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Claude Code",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        reachOf: (pairingId) => ({
          id: pairingId,
          name: "Claude Code",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        minds: () => [mind],
        mindBlocks: (_id, look) => look(fragment),
        editMind: (_id, change) => change(fragment),
        newId: () => `f5-${++seq}`,
      },
      {
        kind: "conversation",
        tools: ["read_mind", "propose_changes"],
        front: {
          mindId: "m-f5",
          words: "replace middle with rule",
          selection: null,
          folder: "coast",
        },
      },
    );

    const v0 = (await access.readMind({ mindId: "m-f5", named: true })).version ?? "";
    const step1 = await access.proposeChanges({
      mindId: "m-f5",
      version: v0,
      changes: [{ paragraph: "¶2", text: "---" }],
    });
    expect(step1.status).toBe("applied");

    // Window applies the run's pending proposals: p-2 is gone (replaced by horizontalRule), settled unchanged.
    doc.transact(() => {
      decideProposals(fragment, () => true, "accept");
    });

    // Bare ¶+ on step1.version now reaches the second bareAddUnknown refusal directly!
    await expect(
      access.proposeChanges({
        mindId: "m-f5",
        version: step1.version,
        changes: [{ paragraph: "¶+", text: "After rule." }],
      }),
    ).rejects.toThrow(translate("en", "agents.propose.bareAddUnknown"));

    // The suggested explicit place (¶end+) succeeds cleanly.
    const step2 = await access.proposeChanges({
      mindId: "m-f5",
      version: step1.version,
      changes: [{ paragraph: "¶end+", text: "After rule." }],
    });
    expect(step2.status).toBe("applied");
    doc.destroy();
  });

  // protects=F7 & F8 wording: restart after a READ never claims "last change"; another AI's applied or waiting edit says "Another AI" instead of "The User"; EN placedAtEndWaiting mentions waiting; ZH movedUnknown uses 段落名称 instead of 段落编号
  it("F7 & F8: truthful words for restart-after-read and other-AI edits, EN placedAtEndWaiting, and ZH 段落名称", async () => {
    // 1. Restart after a READ (never had a change) -> must NOT say "last change" in EN or ZH.
    const ctx = await setup([note("One."), note("Two.")]);
    const vRead = (await readNamed(ctx.agent, ctx.mind.id)).version ?? "";
    await ctx.agent.close();
    await ctx.core.close();

    const restarted = startCore(ctx.dataDir, {
      keychain: ctx.keychain,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const freshAgent = await connectLegacyAgent(ctx.launch);
    const enRestartRead = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vRead,
          changes: [{ paragraph: "¶+", text: "After read and restart." }],
        },
      }),
    );
    expect(enRestartRead).toContain("no record of your last call");
    expect(enRestartRead).not.toContain("last change");
    await restarted.updateSettings({ user: { language: "zh-CN" } });
    const zhRestartRead = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vRead,
          changes: [{ paragraph: "¶+", text: "After read and restart." }],
        },
      }),
    );
    expect(zhRestartRead).toContain("上一次调用");
    expect(zhRestartRead).not.toContain("上一处修改");
    await restarted.updateSettings({ user: { language: "en" } });

    // 2. Another AI's change (applied AND waiting) says "Another AI", not "The User" (EN & ZH).
    const second = await restarted.connectAgent({
      name: "Codex",
      folderIds: [ctx.folder.id],
      propose: true,
    });
    const agentB = await connectLegacyAgent(second.launch);
    const vA = (await readNamed(freshAgent, ctx.mind.id)).version ?? "";
    const vB = (await readNamed(agentB, ctx.mind.id)).version ?? "";
    const appliedB = structured<Proposed>(
      await agentB.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vB,
          changes: [{ paragraph: "¶2+", text: "Added by Agent B." }],
        },
      }),
    );
    expect(appliedB.status).toBe("applied");

    const enOtherApplied = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vA,
          changes: [{ paragraph: "¶1", text: "Stale from A." }],
        },
      }),
    );
    expect(enOtherApplied).toBe(translate("en", "agents.problem.changedByAnotherAgent"));
    await restarted.updateSettings({ user: { language: "zh-CN" } });
    const zhOtherApplied = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vA,
          changes: [{ paragraph: "¶1", text: "Stale from A." }],
        },
      }),
    );
    expect(zhOtherApplied).toBe(translate("zh-CN", "agents.problem.changedByAnotherAgent"));
    await restarted.updateSettings({ user: { language: "en" } });

    // Another AI's WAITING change (>50% rewrite) also says "Another AI".
    const vA2 = (await readNamed(freshAgent, ctx.mind.id)).version ?? "";
    const vB2 = (await readNamed(agentB, ctx.mind.id)).version ?? "";
    const waitingB = structured<Proposed>(
      await agentB.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: vB2,
          changes: [
            { paragraph: "¶1", text: "B rewrite 1." },
            { paragraph: "¶2", text: "B rewrite 2." },
          ],
        },
      }),
    );
    expect(waitingB.status).toBe("waiting");
    expect(
      refusal(
        await freshAgent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: ctx.mind.id,
            version: vA2,
            changes: [{ paragraph: "¶1", text: "Stale A over B waiting." }],
          },
        }),
      ),
    ).toBe(translate("en", "agents.problem.changedByAnotherAgent"));

    // 3. F8 strings: EN placedAtEndWaiting mentions waiting; ZH movedUnknown uses 段落名称.
    expect(translate("en", "agents.propose.placedAtEndWaiting", { last: "¶3" })).toContain(
      "waiting for the User",
    );
    expect(translate("en", "agents.propose.placedAtEndWaiting.empty")).toContain(
      "waiting for the User",
    );
    for (const key of [
      "agents.propose.movedUnknown",
      "agents.propose.movedUnknown.start",
    ] as const) {
      const zh = translate("zh-CN", key, { after: "¶5", from: "¶6" });
      expect(zh).toContain("段落名称");
      expect(zh).not.toContain("段落编号");
    }

    await agentB.close();
    await freshAgent.close();
    await restarted.close();
  }, 120_000);

  // protects=an everyday 4-step Note chain (write 4 sections -> rewrite section 3 -> add table at end -> change first bullet) hits at most 1 R2 refusal; fails_when=R2 adds unnecessary refusals to normal workflows
  it("R2 cost chain: everyday 4-step chain encounters 0 (at most 1) R2 refusals", async () => {
    const { agent, mind } = await setup([heading(1, "Port Summary"), note("")]);
    const v0 = (await readNamed(agent, mind.id)).version ?? "";
    let r2Refusals = 0;

    // Step 1: Write 4 sections with headings and bullets in one call.
    const step1 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v0,
          changes: [
            {
              paragraph: "¶0+",
              text: [
                "## Performance",
                "- Larkmoor carried 210,000 passengers in 2025.",
                "- Pellin reached 97.4% on-time sailings.",
                "## Operations",
                "- Berth turnaround averaged 28 minutes.",
                "## Incidents and Staffing",
                "- Three minor dockside incidents occurred.",
                "- Crew retention held at 94%.",
                "## Outlook",
                "- Expansion begins in Q3.",
              ].join("\n\n"),
            },
          ],
        },
      }),
    );
    expect(step1.status).toBe("applied");

    // Step 2: Rewrite section 3 (paragraphs from outline/wrote, no re-read needed!).
    const step2 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: step1.version,
          changes: [
            {
              paragraph: "¶7",
              text: "- Three minor dockside incidents; crew retention held at 94%.",
            },
            { paragraph: "¶8", remove: true },
          ],
        },
      }),
    );
    expect(step2.status).toBe("applied");

    // Step 3: Add comparison table at end with ¶end+ (no re-read needed!).
    const step3 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: step2.version,
          changes: [
            {
              paragraph: "¶end+",
              text: "| Terminal | Passengers |\n| --- | --- |\n| Larkmoor | 210,000 |",
            },
          ],
        },
      }),
    );
    expect(step3.status).toBe("applied");

    // Step 4: Edit first bullet under first section (¶2, before the shift at ¶8 -> 0 refusals!).
    const rawStep4 = await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version: step3.version,
        changes: [{ paragraph: "¶2", text: "- 210,000 passengers carried at Larkmoor in 2025." }],
      },
    });
    if ((rawStep4 as { isError?: boolean }).isError) {
      r2Refusals += 1;
      const reread = await readNamed(agent, mind.id, { from: "¶1", to: "¶3" });
      const retry = structured<Proposed>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: reread.version ?? "",
            changes: [
              { paragraph: "¶2", text: "- 210,000 passengers carried at Larkmoor in 2025." },
            ],
          },
        }),
      );
      expect(retry.status).toBe("applied");
    }
    expect(r2Refusals).toBeLessThanOrEqual(1);
    expect(r2Refusals).toBe(0);
    const finalRead = await readNamed(agent, mind.id);
    expect(finalRead.markdown).toContain("¶2 - 210,000 passengers carried at Larkmoor in 2025.");
  }, 120_000);

  // protects=THE INVARIANT across 500 seeded random sequences including User edits, ranged reads, restarts, delete-and-restore, another AI's edits, and accept/decline of waiting changes: every applied change lands on the exact paragraph THIS AI was shown under that name at that numbering, and every refusal gives a read that lets the same call land right; fails_when=any branch leaks an unseen/shifted name or refuses without a working read
  it("invariant guard: 500 seeded random sequences with User edits, ranged reads, restarts, delete-and-restore, another AI, and waiting accept/decline", async () => {
    const SEED = 4064;
    const SEQUENCES = 500;
    const rand = random(SEED);
    const failures: string[] = [];
    let totalCalls = 0;
    let totalApplied = 0;
    let totalRefused = 0;
    let totalRecovered = 0;
    let totalWaitingAccepted = 0;
    let totalWaitingDeclined = 0;
    let totalOtherAi = 0;
    let totalUserEdits = 0;
    let totalRestarts = 0;
    let totalDeleteRestores = 0;

    const words = {
      citation: () => null,
      waiting: "(changes waiting)",
      busy: "(being written)",
    };

    const readLive = (fragment: Y.XmlFragment) =>
      namedNote(fragment, words, { title: true }).paragraphs.map((p) => ({
        n: Number(p.name.slice(1)),
        blockId: p.blockId,
        text: p.text,
        held: p.held,
      }));

    const parseMarkdownShown = (
      markdown: string,
      live: readonly { n: number; blockId: string; text: string }[],
    ) => {
      const byNum = new Map(live.map((p) => [p.n, p]));
      const shown = new Map<number, { blockId: string; text: string }>();
      for (const m of markdown.matchAll(/^¶(\d+)/gm)) {
        const n = Number(m[1]);
        const item = byNum.get(n);
        if (item) shown.set(n, { blockId: item.blockId, text: item.text });
      }
      return shown;
    };

    const parseWroteNums = (wrote: string | undefined, outline: readonly string[] | undefined) => {
      const nums = new Set<number>();
      for (const m of String(wrote ?? "").matchAll(/¶(\d+)(?: to ¶(\d+))?/g)) {
        const start = Number(m[1]);
        const end = m[2] === undefined ? start : Number(m[2]);
        for (let i = start; i <= end; i += 1) nums.add(i);
      }
      for (const line of outline ?? []) {
        const m = /^¶(\d+)/.exec(line);
        if (m?.[1] !== undefined) nums.add(Number(m[1]));
      }
      return nums;
    };

    const ACTS = [
      "rewrite",
      "rewrite",
      "rewrite",
      "addAfter",
      "addAfter",
      "remove",
      "addTopOrEnd",
      "bareAdd",
      "rangedRead",
      "rangedRead",
      "wholeRead",
      "userEdit",
      "userEdit",
      "restart",
      "deleteRestore",
      "otherAi",
      "waitingThenDecide",
      "waitingThenDecide",
    ] as const;

    for (let seq = 0; seq < SEQUENCES; seq += 1) {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const versions = new Map<string, ToldVersionsState>();
      let idCounter = 0;
      const nextId = () => `s${seq}-id-${++idCounter}`;
      const makePara = (text: string) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, nextId());
        p.insert(0, [new Y.XmlText(text)]);
        return p;
      };
      for (let i = 1; i <= 7; i += 1) {
        fragment.push([makePara(`Seed ${seq} para ${i}.`)]);
      }

      const mind = {
        id: `m-${seq}`,
        title: "",
        autoTitle: "",
        folderId: "coast",
        kind: "note" as const,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      };
      let noteAlive = true;
      const sharedDeps: Partial<AgentAccessDeps> = {
        admit: (pairingId) => ({
          id: pairingId,
          name: pairingId === "pairing-b" ? "OtherAI" : "PrimaryAI",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        reachOf: (pairingId) => ({
          id: pairingId,
          name: pairingId === "pairing-b" ? "OtherAI" : "PrimaryAI",
          folderIds: ["coast"],
          createdAt: "2026-11-01T00:00:00.000Z",
          propose: true,
        }),
        minds: () => (noteAlive ? [mind] : []),
        mindBlocks: (_id, look) => look(fragment),
        editMind: (_id, change) => change(fragment),
        editOwnMind: (_id, change) => ({ value: change(fragment), step: nextId() }),
        versions,
        newId: nextId,
      };

      const makeAccess = (pairingId: string, grant?: Parameters<typeof accessAnswering>[2]) => {
        const depsWithId: Partial<AgentAccessDeps> = {
          ...sharedDeps,
          admit: () => ({
            id: pairingId,
            name: pairingId === "pairing-b" ? "OtherAI" : "PrimaryAI",
            folderIds: ["coast"],
            createdAt: "2026-11-01T00:00:00.000Z",
            propose: true,
          }),
          reachOf: () => ({
            id: pairingId,
            name: pairingId === "pairing-b" ? "OtherAI" : "PrimaryAI",
            folderIds: ["coast"],
            createdAt: "2026-11-01T00:00:00.000Z",
            propose: true,
          }),
        };
        // Wrap accessAnswering with matching pairingId via createAgentAccess on its constructed deps.
        const a = accessAnswering({ asked: false, reason: "not-ready" }, depsWithId, grant);
        return a;
      };

      // Primary AI uses pairingId "pairing" (from accessAnswering); waiting-mode primary AI uses same
      // pairingId with a conversation grant targeting another Note; Agent B uses its own pairingId!
      const agentA = makeAccess("pairing");
      const agentAWaiting = makeAccess("pairing", {
        kind: "conversation",
        tools: ["read_mind", "propose_changes"],
        front: { mindId: "other-front", words: "edit", selection: null, folder: "coast" },
      });
      const agentB = makeAccess("pairing-b");

      // Ground-truth tracker of what THIS AI ("pairing") was actually shown at each version.
      const shownAtVersion = new Map<string, Map<number, { blockId: string; text: string }>>();
      // Across same-settled versions (e.g. after User accepts THIS AI's waiting change), any paragraph
      // still at the same (n, blockId) that was already shown stays known; cleared on User/otherAI edit or restart.
      let shownContinuous = new Map<number, { blockId: string; text: string }>();
      let currentVersion = "";
      const knownGuesses = new Set<number>([1, 2, 3, 4, 5, 6, 7]);
      let lastExternalChange: "none" | "user" | "otherAi" = "none";
      const trace: string[] = [];

      const fail = (step: string, msg: string) => {
        failures.push(`seed=${SEED} seq=${seq} ${step}: ${msg} | trace: ${trace.join(" -> ")}`);
      };

      const doWholeRead = async () => {
        const r = await agentA.readMind({ mindId: mind.id, named: true });
        currentVersion = r.version ?? "";
        const live = readLive(fragment);
        const shown = parseMarkdownShown(r.markdown, live);
        shownAtVersion.set(currentVersion, shown);
        shownContinuous = new Map(shown);
        for (const n of shown.keys()) knownGuesses.add(n);
        lastExternalChange = "none";
        trace.push(`wholeRead(${currentVersion.slice(0, 6)}, n=${shown.size})`);
      };

      const doRangedRead = async (from?: number, to?: number) => {
        const live = readLive(fragment);
        if (live.length === 0) return doWholeRead();
        const f = from ?? live[Math.floor(rand.next() * live.length)]?.n ?? 1;
        const t = to ?? Math.min(live.at(-1)?.n ?? f, f + Math.floor(rand.next() * 3));
        const r = await agentA.readMind({
          mindId: mind.id,
          named: true,
          from: `¶${f}`,
          ...(to !== undefined || rand.next() < 0.7 ? { to: `¶${Math.max(f, t)}` } : {}),
        });
        const v = r.version ?? "";
        const liveNow = readLive(fragment);
        const merged = new Map<number, { blockId: string; text: string }>();
        // Carry over prior known names ONLY when no external edit happened and (n, blockId) still matches.
        if (lastExternalChange === "none") {
          const prevSource = shownAtVersion.get(v) ?? shownContinuous;
          for (const p of liveNow) {
            const prev = prevSource.get(p.n);
            if (prev && prev.blockId === p.blockId) merged.set(p.n, prev);
          }
        }
        for (const [n, entry] of parseMarkdownShown(r.markdown, liveNow)) {
          merged.set(n, entry);
          knownGuesses.add(n);
        }
        shownAtVersion.set(v, merged);
        shownContinuous = new Map(merged);
        currentVersion = v;
        lastExternalChange = "none";
        trace.push(`rangedRead(¶${f}..¶${Math.max(f, t)} -> ${v.slice(0, 6)})`);
      };

      const updateTruthAfterWrite = (
        prevVersion: string,
        nextVersion: string,
        liveBeforeWrite: readonly { n: number; blockId: string; text: string }[],
        wrote: string | undefined,
        outline: readonly string[] | undefined,
        wasNoRecord: boolean,
      ) => {
        const prevShown = wasNoRecord ? new Map() : (shownAtVersion.get(prevVersion) ?? new Map());
        const liveAfter = readLive(fragment);
        const wroteNums = parseWroteNums(wrote, outline);
        const nextShown = new Map<number, { blockId: string; text: string }>();
        // Detect if any paragraph in the Note shifted to a different number.
        const afterNumById = new Map(liveAfter.map((p) => [p.blockId, p.n]));
        const beforeByNum = new Map(liveBeforeWrite.map((p) => [p.n, p.blockId]));
        let shifted = false;
        for (const p of liveBeforeWrite) {
          const nowN = afterNumById.get(p.blockId);
          if (nowN !== undefined && nowN !== p.n) {
            shifted = true;
            break;
          }
        }
        for (const p of liveAfter) {
          if (wroteNums.has(p.n)) {
            nextShown.set(p.n, { blockId: p.blockId, text: p.text });
            knownGuesses.add(p.n);
          }
        }
        if (!shifted) {
          for (const p of liveAfter) {
            if (beforeByNum.get(p.n) === p.blockId && prevShown.has(p.n)) {
              nextShown.set(p.n, { blockId: p.blockId, text: p.text });
            }
          }
        } else {
          for (const p of liveAfter) {
            if (beforeByNum.get(p.n) === p.blockId) {
              if (prevShown.has(p.n)) {
                nextShown.set(p.n, { blockId: p.blockId, text: p.text });
              }
            } else if (!wroteNums.has(p.n)) {
              break;
            }
          }
        }
        shownAtVersion.set(nextVersion, nextShown);
        shownContinuous = new Map(nextShown);
      };

      await doWholeRead();

      for (let stepIdx = 0; stepIdx < 12; stepIdx += 1) {
        if (failures.length >= 5) break;
        const act = rand.pick(ACTS);

        if (act === "wholeRead") {
          await doWholeRead();
          continue;
        }
        if (act === "rangedRead") {
          await doRangedRead();
          continue;
        }
        if (act === "userEdit") {
          const live = readLive(fragment);
          const kind = rand.pick(["insertTop", "editMiddle", "deleteOne"] as const);
          if (kind === "insertTop" || live.length === 0) {
            fragment.insert(0, [makePara(`User typed at s${seq}-${stepIdx}.`)]);
            trace.push("userEdit(insertTop)");
          } else if (kind === "editMiddle") {
            const idx = Math.floor(rand.next() * fragment.length);
            const el = fragment.get(idx);
            if (el instanceof Y.XmlElement && pendingProposals(el).length === 0) {
              const t = el.get(0);
              if (t instanceof Y.XmlText) t.insert(t.length, ` [user-${stepIdx}]`);
              trace.push(`userEdit(edit#${idx})`);
            }
          } else if (fragment.length > 2) {
            const idx = Math.floor(rand.next() * fragment.length);
            const el = fragment.get(idx);
            if (el instanceof Y.XmlElement && pendingProposals(el).length === 0) {
              fragment.delete(idx, 1);
              trace.push(`userEdit(del#${idx})`);
            }
          }
          lastExternalChange = "user";
          shownContinuous = new Map();
          totalUserEdits += 1;
          continue;
        }
        if (act === "restart") {
          versions.clear();
          shownAtVersion.clear();
          shownContinuous = new Map();
          totalRestarts += 1;
          trace.push("restart");
          continue;
        }
        if (act === "deleteRestore") {
          noteAlive = false;
          forgetTold(versions, (_, id) => id === mind.id);
          shownAtVersion.clear();
          shownContinuous = new Map();
          noteAlive = true;
          totalDeleteRestores += 1;
          trace.push("deleteRestore");
          continue;
        }
        if (act === "otherAi") {
          if (pendingProposals(fragment).length > 0) continue;
          const rb = await agentB.readMind({ mindId: mind.id, named: true });
          const liveB = readLive(fragment);
          if (liveB.length === 0) continue;
          const bOp = rand.pick(["addTop", "editLast"] as const);
          try {
            await agentB.proposeChanges({
              mindId: mind.id,
              version: rb.version ?? "",
              changes: [
                bOp === "addTop"
                  ? { paragraph: "¶0+", text: `OtherAI top s${seq}-${stepIdx}.` }
                  : {
                      paragraph: `¶${liveB.at(-1)?.n ?? 1}`,
                      text: `OtherAI edit s${seq}-${stepIdx}.`,
                    },
              ],
            });
            lastExternalChange = "otherAi";
            shownContinuous = new Map();
            totalOtherAi += 1;
            trace.push(`otherAi(${bOp})`);
          } catch {
            // ignore if held/refused
          }
          continue;
        }
        if (act === "waitingThenDecide") {
          const live = readLive(fragment);
          if (live.length === 0) continue;
          const shown = shownAtVersion.get(currentVersion);
          const pickN = shown && shown.size > 0 ? rand.pick([...shown.keys()]) : (live[0]?.n ?? 1);
          const waitOp = rand.pick(["addAfter", "rewrite"] as const);
          const change =
            waitOp === "addAfter"
              ? {
                  paragraph: `¶${pickN}+`,
                  text: `Waiting A s${seq}-${stepIdx}.\n\nWaiting B s${seq}-${stepIdx}.`,
                }
              : { paragraph: `¶${pickN}`, text: `Waiting rewrite s${seq}-${stepIdx}.` };
          try {
            const wRes = await agentAWaiting.proposeChanges({
              mindId: mind.id,
              version: currentVersion,
              changes: [change],
            });
            if (wRes.status === "waiting") {
              updateTruthAfterWrite(
                currentVersion,
                wRes.version,
                live,
                wRes.wrote,
                wRes.outline,
                false,
              );
              currentVersion = wRes.version;
              const decision = rand.pick(["accept", "reject", "leave"] as const);
              if (decision === "accept") {
                doc.transact(() => {
                  decideProposals(fragment, () => true, "accept");
                });
                totalWaitingAccepted += 1;
                trace.push(`waiting(${waitOp} ¶${pickN})->accept`);
              } else if (decision === "reject") {
                doc.transact(() => {
                  decideProposals(fragment, () => true, "reject");
                });
                totalWaitingDeclined += 1;
                trace.push(`waiting(${waitOp} ¶${pickN})->reject`);
              } else {
                trace.push(`waiting(${waitOp} ¶${pickN})->leave`);
              }
            }
          } catch {
            // Stale/unseen before waiting call: expected and fine.
          }
          continue;
        }

        // Propose a change from agentA!
        const liveBefore = readLive(fragment);
        const candidates = [...new Set([...knownGuesses, ...liveBefore.map((p) => p.n)])].filter(
          (n) => n >= 1,
        );
        const pickN = candidates.length > 0 ? rand.pick(candidates) : 1;
        let change: { paragraph: string; text?: string; remove?: boolean };
        let explicitTargetN: number | null = null;
        if (act === "rewrite") {
          explicitTargetN = pickN;
          change = { paragraph: `¶${pickN}`, text: `Rewrite s${seq}-${stepIdx}.` };
        } else if (act === "addAfter") {
          explicitTargetN = pickN;
          const count = rand.pick([1, 2, 3] as const);
          const text = Array.from({ length: count }, (_, i) => `Add s${seq}-${stepIdx}-${i}.`).join(
            "\n\n",
          );
          change = { paragraph: `¶${pickN}+`, text };
        } else if (act === "remove") {
          explicitTargetN = pickN;
          change = { paragraph: `¶${pickN}`, remove: true };
        } else if (act === "addTopOrEnd") {
          const where = rand.pick(["¶0+", "¶end+"] as const);
          change = { paragraph: where, text: `Edge ${where} s${seq}-${stepIdx}.` };
        } else {
          change = { paragraph: "¶+", text: `Bare s${seq}-${stepIdx}.` };
        }

        const beforeMap = new Map(liveBefore.map((p) => [p.blockId, p.text]));
        const beforeOrder = liveBefore.map((p) => p.blockId);
        const hadRecord =
          versions.has(`pairing\u0000${mind.id}`) &&
          (versions
            .get(`pairing\u0000${mind.id}`)
            ?.told.some((e) => e.version === currentVersion) ??
            false);
        const shownForV = hadRecord ? shownAtVersion.get(currentVersion) : undefined;
        totalCalls += 1;

        try {
          const res = await agentA.proposeChanges({
            mindId: mind.id,
            version: currentVersion,
            changes: [change],
          });
          totalApplied += 1;
          const liveAfter = readLive(fragment);
          const stepLabel = `${act}(${change.paragraph})`;
          trace.push(`${stepLabel}=ok(${res.status}, wrote=${res.wrote ?? "-"})`);

          // PROPERTY 1: If explicit ¶N or ¶N+, THIS AI MUST have been shown ¶N at this version,
          // AND the change MUST have landed on that EXACT blockId (never any other paragraph!).
          if (explicitTargetN !== null) {
            const expectedTarget = shownForV?.get(explicitTargetN);
            if (!expectedTarget) {
              fail(
                stepLabel,
                `applied for ¶${explicitTargetN} without THIS AI having been shown ¶${explicitTargetN} at version ${currentVersion.slice(0, 6)}`,
              );
            } else if (res.status === "applied") {
              const afterMap = new Map(liveAfter.map((p) => [p.blockId, p.text]));
              const afterOrder = liveAfter.map((p) => p.blockId);
              if (act === "rewrite") {
                for (const [id, oldText] of beforeMap) {
                  if (id !== expectedTarget.blockId && afterMap.get(id) !== oldText) {
                    fail(
                      stepLabel,
                      `rewrite ¶${explicitTargetN} modified wrong block ${id} instead of ${expectedTarget.blockId}`,
                    );
                  }
                }
              } else if (act === "remove") {
                if (afterMap.has(expectedTarget.blockId)) {
                  fail(
                    stepLabel,
                    `remove ¶${explicitTargetN} left target block ${expectedTarget.blockId} intact`,
                  );
                }
                for (const [id, oldText] of beforeMap) {
                  if (id !== expectedTarget.blockId && afterMap.get(id) !== oldText) {
                    fail(stepLabel, `remove ¶${explicitTargetN} disturbed other block ${id}`);
                  }
                }
              } else if (act === "addAfter") {
                const targetIdx = afterOrder.indexOf(expectedTarget.blockId);
                const newIds = afterOrder.filter((id) => !beforeOrder.includes(id));
                if (
                  targetIdx === -1 ||
                  newIds.length === 0 ||
                  afterOrder[targetIdx + 1] !== newIds[0]
                ) {
                  fail(
                    stepLabel,
                    `addAfter ¶${explicitTargetN} did not land immediately after ${expectedTarget.blockId}`,
                  );
                }
              }
            }
          }

          updateTruthAfterWrite(
            currentVersion,
            res.version,
            liveBefore,
            res.wrote,
            res.outline,
            !hadRecord,
          );
          currentVersion = res.version;
          lastExternalChange = "none";
        } catch (err) {
          totalRefused += 1;
          if (!(err instanceof AgentRefusedError)) {
            fail(`${act}(${change.paragraph})`, `unexpected non-refusal error: ${String(err)}`);
            continue;
          }
          const msg = err.message;
          trace.push(`${act}(${change.paragraph})=refused(${err.problem})`);
          if (msg.trim() === "" || /\bat \S+:\d+/.test(msg)) {
            fail(`${act}(${change.paragraph})`, `refusal not plain words: ${msg}`);
          }
          // F7 truthfulness checks during random sequences!
          if (!hadRecord && act === "bareAdd" && /last change/i.test(msg)) {
            fail(`${act}(${change.paragraph})`, `false "last change" after no-record: ${msg}`);
          }
          if (
            err.problem === "changed" &&
            lastExternalChange === "otherAi" &&
            pendingProposals(fragment).length === 0 &&
            msg.includes("The User changed this note")
          ) {
            fail(`${act}(${change.paragraph})`, `blamed User after otherAi change: ${msg}`);
          }

          // PROPERTY 2: Every numbering/stale refusal ("changed") names a read that, once made,
          // lets the same call land right (when the target paragraph exists and is not waiting)!
          if (err.problem === "changed" && explicitTargetN !== null) {
            const fromMatch = /from:\s*¶(\d+)/.exec(msg);
            if (fromMatch?.[1] !== undefined) {
              const fromN = Number(fromMatch[1]);
              const r = await agentA.readMind({
                mindId: mind.id,
                named: true,
                from: `¶${fromN}`,
              });
              const v = r.version ?? "";
              const liveAfterRead = readLive(fragment);
              const merged = new Map<number, { blockId: string; text: string }>();
              if (lastExternalChange === "none") {
                const prevSource = shownAtVersion.get(v) ?? shownContinuous;
                for (const p of liveAfterRead) {
                  const prev = prevSource.get(p.n);
                  if (prev && prev.blockId === p.blockId) merged.set(p.n, prev);
                }
              }
              for (const [n, entry] of parseMarkdownShown(r.markdown, liveAfterRead)) {
                merged.set(n, entry);
                knownGuesses.add(n);
              }
              shownAtVersion.set(v, merged);
              shownContinuous = new Map(merged);
              currentVersion = v;
              lastExternalChange = "none";
            } else {
              await doWholeRead();
            }

            // If target ¶N exists in live Note and isn't waiting/held, the SAME call MUST now land
            // on the exact paragraph shown under ¶N!
            const liveNow = readLive(fragment);
            const targetNow = liveNow.find((p) => p.n === explicitTargetN);
            if (targetNow && targetNow.held === null) {
              const retryBeforeMap = new Map(liveNow.map((p) => [p.blockId, p.text]));
              const retryBeforeOrder = liveNow.map((p) => p.blockId);
              try {
                const retry = await agentA.proposeChanges({
                  mindId: mind.id,
                  version: currentVersion,
                  changes: [change],
                });
                totalRecovered += 1;
                if (retry.status === "applied") {
                  const retryAfter = readLive(fragment);
                  const retryAfterMap = new Map(retryAfter.map((p) => [p.blockId, p.text]));
                  const retryAfterOrder = retryAfter.map((p) => p.blockId);
                  if (act === "rewrite") {
                    for (const [id, oldText] of retryBeforeMap) {
                      if (id !== targetNow.blockId && retryAfterMap.get(id) !== oldText) {
                        fail(
                          `retry-${act}(${change.paragraph})`,
                          `retried rewrite modified wrong block ${id} instead of ${targetNow.blockId}`,
                        );
                      }
                    }
                  } else if (act === "remove" && retryAfterMap.has(targetNow.blockId)) {
                    fail(
                      `retry-${act}(${change.paragraph})`,
                      `retried remove left target block ${targetNow.blockId} intact`,
                    );
                  } else if (act === "addAfter") {
                    const idx = retryAfterOrder.indexOf(targetNow.blockId);
                    const newIds = retryAfterOrder.filter((id) => !retryBeforeOrder.includes(id));
                    if (
                      idx === -1 ||
                      newIds.length === 0 ||
                      retryAfterOrder[idx + 1] !== newIds[0]
                    ) {
                      fail(
                        `retry-${act}(${change.paragraph})`,
                        `retried addAfter did not land after ${targetNow.blockId}`,
                      );
                    }
                  }
                }
                updateTruthAfterWrite(
                  currentVersion,
                  retry.version,
                  liveNow,
                  retry.wrote,
                  retry.outline,
                  false,
                );
                currentVersion = retry.version;
              } catch (retryErr) {
                // Only acceptable if another waiting proposal blocks it (problem === "waiting").
                if (!(retryErr instanceof AgentRefusedError) || retryErr.problem !== "waiting") {
                  fail(
                    `retry-${act}(${change.paragraph})`,
                    `after following refusal read (${msg}), same call still failed: ${String(retryErr)}`,
                  );
                }
              }
            }
          }
        }
      }
      doc.destroy();
    }

    expect(failures.slice(0, 10), `seed=${SEED} failures`).toEqual([]);
    expect(totalCalls).toBeGreaterThan(2000);
    expect(totalApplied).toBeGreaterThan(500);
    expect(totalRefused).toBeGreaterThan(300);
    expect(totalRecovered).toBeGreaterThan(200);
    expect(totalWaitingAccepted).toBeGreaterThan(50);
    expect(totalWaitingDeclined).toBeGreaterThan(50);
    expect(totalOtherAi).toBeGreaterThan(100);
    expect(totalUserEdits).toBeGreaterThan(300);
    expect(totalRestarts).toBeGreaterThan(100);
    expect(totalDeleteRestores).toBeGreaterThan(100);
  }, 120_000);
});
