import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { MAX_DRAFT_CHARS } from "../../src/core/agents/access";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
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
  outline?: string[];
  moved?: string;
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
  const { core } = await startAgentsCore(replyingModel());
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
  return { core, folder, documents, agent, mind, client };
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
