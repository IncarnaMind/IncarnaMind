import type { JSONContent } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { MAX_DRAFT_CHARS } from "../../src/core/agents/access";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { MIND_CONTENT_FIELD, NOTE_TAB_NODE, NOTE_TAB_TITLE_ATTRIBUTE } from "../../src/core/api";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { agentsAdapter, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createMemoryKeychain, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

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
          "IncarnaMind no longer holds where your last change ended: name the place (¶N+) or use ¶end+.",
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
          "IncarnaMind no longer holds where your last change ended: name the place (¶N+) or use ¶end+.",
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
          "IncarnaMind no longer holds where your last change ended: name the place (¶N+) or use ¶end+.",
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
    expect(reportError).toHaveBeenCalled();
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
