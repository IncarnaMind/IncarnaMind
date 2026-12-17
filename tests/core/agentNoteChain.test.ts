import type { JSONContent } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { type AgentAccessDeps, forgetTold, MAX_DRAFT_CHARS } from "../../src/core/agents/access";
import type { ToldVersionsState } from "../../src/core/agents/namedNotePlaces";
import {
  citeSpansOf,
  createPassageCiteRegistry,
  passageTextHash,
} from "../../src/core/agents/passageCites";
import { namedNote } from "../../src/core/agents/proposals";
import { AgentRefusedError } from "../../src/core/agents/refusals";
import { createConversationSessions } from "../../src/core/agents/sessionState";
import { SHORT_CITE_BIGRAMS, shortCiteCheck } from "../../src/core/agents/shortCiteHandles";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
} from "../../src/core/api";
import { migrate, openDatabase } from "../../src/core/storage";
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
  citations: { cite: string; check: string; text?: string }[];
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
    const handles = [...(read.passages[0]?.text ?? "").matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map(
      (m) => m[0],
    );
    const h1 = handles[0] ?? "";
    const h2 = handles[1] ?? "";
    expect(h1).toMatch(/^\[:/);
    expect(h2).toMatch(/^\[:/);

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
            changes: [{ paragraph: "¶4", text: "Should refuse." }],
          },
        }),
      ),
    ).toMatch(/User changed|用户/);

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

  it("reads a local range between exact unique Markdown headings", async () => {
    const { agent, mind } = await setup([
      heading(1, "Weekly report"),
      heading(2, "Earlier work"),
      note("Repaired the pump."),
      heading(2, "Incidents"),
      note("No injuries were reported."),
      heading(2, "Staffing"),
      note("Hired two operators."),
      heading(2, "Other"),
      heading(2, "Other"),
    ]);
    const range = await readNamed(agent, mind.id, { from: "## Incidents", to: "## Staffing" });
    const byNumber = await readNamed(agent, mind.id, { from: "¶3", to: "¶5" });
    expect(range.markdown).toBe(byNumber.markdown);
    expect(range.markdown).toContain("No injuries were reported.");
    expect(range.markdown).toContain("## Staffing");
    expect(range.markdown).not.toContain("Repaired the pump.");
    expect(range.markdown).not.toContain("Hired two operators.");
    expect(range.version).toBe(byNumber.version);

    for (const from of ["## Other", "## Incident", "No injuries were reported."]) {
      expect(
        refusal(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: mind.id, named: true, from },
          }),
        ),
      ).toMatch(/unique Markdown heading/);
    }
  });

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
    const h1 = readDoc.passages[0]?.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? "";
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

    const slice = await readNamed(agent, mind.id, { from: "¶10", to: "¶12" });
    expect(slice.markdown).toContain("¶10 Paragraph 10:");
    expect(slice.markdown).toContain("¶12 Paragraph 12:");
    expect(slice.markdown).not.toContain("¶9 ");
    expect(slice.markdown).not.toContain("¶13 ");
    expect(slice.nextFrom).toBeUndefined();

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

    const byOff = await readNamed(agent, mind.id, { offset: 60 });
    expect(byOff.markdown).toMatch(/^¶1 Paragraph 1:/);
    expect(byOff.left).toMatch(/starts at ¶1/);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const byOffZh = await readNamed(agent, mind.id, { offset: 60 });
    expect(byOffZh.left).toContain("¶1");
    await core.updateSettings({ user: { language: "en" } });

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
    const handles = [...(readDoc.passages[0]?.text ?? "").matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map(
      (m) => m[0],
    );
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
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: read it first with read_mind (named: true), or use ¶0+ at the top or ¶end+ at the end.",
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
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: read it first with read_mind (named: true), or use ¶0+ at the top or ¶end+ at the end.",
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
          "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: read it first with read_mind (named: true), or use ¶0+ at the top or ¶end+ at the end.",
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
        message: "Names after ¶5 moved with your change: read there first (from: ¶6, to: ¶6).",
      },
    },
    {
      name: "add 3 after ¶2, send ¶6+ without reading: refused",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶6+", text: "After Q6?" }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶6, to: ¶6).",
      },
    },
    {
      name: "add 3 after ¶2, send ¶9 (guessing shifted Q6) without reading: refused",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      second: [{ paragraph: "¶9", text: "Guessed Q6." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶5 moved with your change: read there first (from: ¶9, to: ¶9).",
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
      name: "add 3 after ¶2, ranged read from ¶6 to ¶8, then ¶10 (still unseen) is refused for ¶10",
      first: [{ paragraph: "¶2+", text: "Added A.\n\nAdded B.\n\nAdded C." }],
      between: async (agent, mindId) =>
        (await readNamed(agent, mindId, { from: "¶6", to: "¶8" })).version ?? "",
      second: [{ paragraph: "¶10", text: "Unseen Q7." }],
      expectedLines: [Q1, Q2, "Added A.", "Added B.", "Added C.", ...Q.slice(2)],
      expectedTold: {
        kind: "refused",
        message: "Names after ¶8 moved with your change: read there first (from: ¶10, to: ¶10).",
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
        message: "Names after ¶5 moved with your change: read there first (from: ¶6, to: ¶6).",
      },
    },
    {
      name: "remove ¶1 in untitled Note (shifts all down), send ¶2: refused for ¶2",
      first: [{ paragraph: "¶1", remove: true }],
      second: [{ paragraph: "¶2", text: "Wrong target." }],
      expectedLines: Q.slice(1),
      expectedTold: {
        kind: "refused",
        message: "Names from ¶1 moved with your change: read there first (from: ¶2, to: ¶2).",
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
      expect(page.markdown.trimEnd()).not.toMatch(/```tab\n[^\n]+\n```$/);
      for (const tab of tabNames) {
        const fence = `\`\`\`tab\n${tab}\n\`\`\``;
        const hits = page.markdown.split(fence).length - 1;
        if (hits > 0) {
          seenTabs.set(tab, (seenTabs.get(tab) ?? 0) + hits);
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
    const handles = [...(readDoc.passages[0]?.text ?? "").matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map(
      (m) => m[0],
    );
    expect(handles.length).toBeGreaterThanOrEqual(2);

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

    const giantMind = await core.createMind({ folderId: folder.id });
    const giantClient = await connectToMind(core, giantMind.id);
    writeMind(giantClient, [note("Long sentence with figures. ".repeat(900))]);
    await giantClient.settled();
    const mid = await readNamed(agent, giantMind.id, { offset: 5000 });
    expect(mid.left).toContain("inside ¶1");
    expect(mid.left).toContain("mid-paragraph");
    expect(mid.left).not.toContain("starts at ¶1");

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

    const ranged = await readNamed(agent, mind.id, { from: "¶8", to: "¶9" });
    expect(ranged.markdown).toContain("¶8 Q7 line.");
    expect(ranged.markdown).toContain("¶9 Q8 line.");
    const vRanged = ranged.version ?? "";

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
      {
        kind: "conversation",
        tools: ["read_mind", "propose_changes"],
        front: { mindId: "m-front", words: "edit", selection: null, folder: "coast" },
      },
    );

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
    ).rejects.toMatchObject({
      writeProblem: "declined",
      message: expect.stringMatching(/declined/i),
    });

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
          expect(part.markdown.trim()).not.toMatch(/^```tab\n[^\n]+\n```$/);
          expect(part.markdown.trimEnd()).not.toMatch(/```tab\n[^\n]+\n```$/);
          if (part.markdown.includes("```tab\nDeep Log\n```")) {
            expect(part.markdown).toMatch(/```tab\nDeep Log\n```\n\n¶25 /);
          }
          if (part.markdown.includes("```tab\nClosing\n```")) {
            expect(part.markdown).toMatch(/```tab\nClosing\n```\n\n¶26 Final short closing/);
          }
          if (part.nextOffset === null) break;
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

  // protects=replacing a paragraph with a horizontal rule keeps it named so ¶+ lands after it (#4033), while a lost endedAt block id still hits the bareAddUnknown refusal truthfully instead of misplacing; fails_when=a rule stays unnamed or the bareAddUnknown refusal path is dead
  it("F5: continues with ¶+ after an applied rule and reaches bareAddUnknown when endedAt is missing", async () => {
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
    const versions = new Map<string, ToldVersionsState>();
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
        versions,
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

    doc.transact(() => {
      decideProposals(fragment, () => true, "accept");
    });

    // The horizontal rule keeps ¶2 after window apply, so ¶+ lands right after it as ¶3 (#4033).
    const afterRule = await access.proposeChanges({
      mindId: "m-f5",
      version: step1.version,
      changes: [{ paragraph: "¶+", text: "After rule." }],
    });
    expect(afterRule.status).toBe("applied");
    expect(afterRule.wrote).toBe("¶3");

    // When the recorded endedAt block id is absent from the Note, ¶+ still refuses with bareAddUnknown.
    for (const state of versions.values()) {
      for (const entry of state.told) {
        if (entry.version === afterRule.version) entry.endedAt = "missing-block-id";
      }
    }
    await expect(
      access.proposeChanges({
        mindId: "m-f5",
        version: afterRule.version,
        changes: [{ paragraph: "¶+", text: "Lost anchor." }],
      }),
    ).rejects.toThrow(translate("en", "agents.propose.bareAddUnknown"));

    const step2 = await access.proposeChanges({
      mindId: "m-f5",
      version: afterRule.version,
      changes: [{ paragraph: "¶end+", text: "At end." }],
    });
    expect(step2.status).toBe("applied");
    doc.destroy();
  });

  // protects=F7 & F8 wording: restart after a READ never claims "last change"; another AI's applied or waiting edit says "Another AI" instead of "The User"; EN placedAtEndWaiting mentions waiting; ZH movedUnknown uses 段落名称 instead of 段落编号
  it("F7 & F8: truthful words for restart-after-read and other-AI edits, EN placedAtEndWaiting, and ZH 段落名称", async () => {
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
          changes: [{ paragraph: "¶1", text: "Rewritten by Agent B." }],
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
      const zh = translate("zh-CN", key, {
        after: "¶5",
        startFrom: "¶6",
        from: "¶6",
        to: "¶6",
      });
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

  // protects=W1 per-name moved vs unread refusal reasons and smallest covering read range in EN and ZH; fails_when=unmoved unread paragraphs are called moved or suggested from ¶0
  it("W1: distinguishes moved vs unread names per paragraph and suggests the smallest covering read in EN and ZH", async () => {
    const Q = Array.from({ length: 8 }, (_, i) => `Q${i + 1} content.`);
    const { core, agent, mind } = await setup([note("Report"), ...Q.map((text) => note(text))]);

    const r34 = await readNamed(agent, mind.id, { from: "¶3", to: "¶4" });
    const add4 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: r34.version ?? "",
          changes: [{ paragraph: "¶4+", text: "Inserted after Q4." }],
        },
      }),
    );
    expect(add4.wrote).toBe("¶5");

    const enUnread1 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add4.version,
          changes: [{ paragraph: "¶1", text: "Unseen Q1." }],
        },
      }),
    );
    expect(enUnread1).toBe(
      "You haven’t read ¶1 at this version yet: read there first (from: ¶1, to: ¶1).",
    );
    expect(enUnread1).not.toContain("moved");

    const enMoved7 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add4.version,
          changes: [{ paragraph: "¶7", text: "Moved Q6." }],
        },
      }),
    );
    expect(enMoved7).toBe(
      "Names after ¶5 moved with your change: read there first (from: ¶7, to: ¶7).",
    );

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhUnread1 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add4.version,
          changes: [{ paragraph: "¶1", text: "Unseen Q1." }],
        },
      }),
    );
    expect(zhUnread1).toBe("你还没有读取过这一版中的 ¶1：请先读取此处（from: ¶1，to: ¶1）。");
    expect(zhUnread1).not.toContain("变动");

    const zhMoved7 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add4.version,
          changes: [{ paragraph: "¶7", text: "Moved Q6." }],
        },
      }),
    );
    expect(zhMoved7).toBe(
      "¶5 之后的段落名称已随刚才的修改变动：请先读取此处（from: ¶7，to: ¶7）。",
    );
    await core.updateSettings({ user: { language: "en" } });

    const r68 = await readNamed(agent, mind.id, { from: "¶6", to: "¶8" });
    const add6 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: r68.version ?? "",
          changes: [{ paragraph: "¶6+", text: "Inserted after ¶6." }],
        },
      }),
    );
    expect(add6.wrote).toBe("¶7");
    const unread2 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add6.version,
          changes: [{ paragraph: "¶2", text: "Unseen ¶2." }],
        },
      }),
    );
    expect(unread2).toBe(
      "You haven’t read ¶2 at this version yet: read there first (from: ¶2, to: ¶2).",
    );
    const moved8 = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: add6.version,
          changes: [{ paragraph: "¶8", text: "Moved ¶8." }],
        },
      }),
    );
    expect(moved8).toBe(
      "Names after ¶7 moved with your change: read there first (from: ¶8, to: ¶8).",
    );
  }, 120_000);

  // protects=W2 blames Another AI (never The User) whenever another pairing made the version refused on, even while this AI has a waiting or accepted change; fails_when=settled-version comparison misattributes another AI's edit to The User
  it("W2: blames another AI when another pairing edits while this AI has a waiting or accepted change", async () => {
    const {
      core,
      agent: agentA,
      mind,
      folder,
      client,
    } = await setup([
      note("First user paragraph with enough text to matter."),
      note("Second user paragraph with enough text to matter."),
      note("Third user paragraph with enough text to matter."),
    ]);
    const second = await core.connectAgent({
      name: "Codex",
      folderIds: [folder.id],
      propose: true,
    });
    const agentB = await connectLegacyAgent(second.launch);

    const vA0 = (await readNamed(agentA, mind.id)).version ?? "";
    const waitingA = structured<Proposed>(
      await agentA.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: vA0,
          changes: [
            { paragraph: "¶1", text: "Agent A waiting rewrite of first paragraph." },
            { paragraph: "¶2", text: "Agent A waiting rewrite of second paragraph." },
          ],
        },
      }),
    );
    expect(waitingA.status).toBe("waiting");

    const vB0 = (await readNamed(agentB, mind.id)).version ?? "";
    const appliedB = structured<Proposed>(
      await agentB.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: vB0,
          changes: [{ paragraph: "¶3", text: "Agent B rewrote this while A waits." }],
        },
      }),
    );
    expect(appliedB.status).toBe("applied");

    const refusedWhileWaiting = refusal(
      await agentA.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: waitingA.version,
          changes: [{ paragraph: "¶3", text: "Stale from A while A waited." }],
        },
      }),
    );
    expect(refusedWhileWaiting).toBe(translate("en", "agents.problem.changedByAnotherAgent"));

    decideProposals(client.blocks, () => true, "accept");
    await client.settled();

    const vA1 = (await readNamed(agentA, mind.id)).version ?? "";
    const vB1 = (await readNamed(agentB, mind.id)).version ?? "";
    const appliedB2 = structured<Proposed>(
      await agentB.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: vB1,
          changes: [{ paragraph: "¶1", text: "Agent B rewrote this after A accepted." }],
        },
      }),
    );
    expect(appliedB2.status).toBe("applied");

    const refusedAfterAccept = refusal(
      await agentA.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: vA1,
          changes: [{ paragraph: "¶1", text: "Stale from A after accept." }],
        },
      }),
    );
    expect(refusedAfterAccept).toBe(translate("en", "agents.problem.changedByAnotherAgent"));

    await agentB.close();
  }, 120_000);

  // protects=W3 bareAddNoRecord after restart offers a read that lands instead of ¶N+, and W4 reports out-of-range names after restart as out of range instead of asking to read first; fails_when=restart refusals mislead the agent
  it("W3 and W4: after restart bare ¶+ directs to read_mind or ¶0+/¶end+, and out-of-range names report out of range", async () => {
    const ctx = await setup([note("One."), note("Two."), note("Three.")]);
    const v0 = (await readNamed(ctx.agent, ctx.mind.id)).version ?? "";
    await ctx.agent.close();
    await ctx.core.close();

    const restarted = startCore(ctx.dataDir, {
      keychain: ctx.keychain,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const freshAgent = await connectLegacyAgent(ctx.launch);

    const bareMsgEn = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: v0,
          changes: [{ paragraph: "¶+", text: "After restart." }],
        },
      }),
    );
    expect(bareMsgEn).toContain("read_mind (named: true)");
    expect(bareMsgEn).not.toContain("¶N+");

    const oorEn = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: v0,
          changes: [{ paragraph: "¶99", text: "Way past end." }],
        },
      }),
    );
    expect(oorEn).toContain("¶99");
    expect(oorEn).not.toContain("no record");

    await restarted.updateSettings({ user: { language: "zh-CN" } });
    const bareMsgZh = refusal(
      await freshAgent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: ctx.mind.id,
          version: v0,
          changes: [{ paragraph: "¶+", text: "After restart." }],
        },
      }),
    );
    expect(bareMsgZh).toContain("read_mind");
    expect(bareMsgZh).not.toContain("¶N+");

    await freshAgent.close();
    await restarted.close();
  }, 120_000);

  // protects=R1 ranged reads across a 30k or 45k paragraph preserve their "to" bound across mid-paragraph offset pages and stop at the range end in EN and ZH; fails_when=following read-on lines leaks into later tabs past "to"
  it("R1: ranged read across 30,000- and 45,000-char paragraphs preserves to across offset pages in EN and ZH", async () => {
    for (const lang of ["en", "zh-CN"] as const) {
      for (const bigChars of [30_000, 45_000]) {
        const blocks: JSONContent[] = [
          note("Tab 1 intro."),
          ...Array.from({ length: 27 }, (_, i) => note(`Tab 1 item ${i + 2}.`)),
          { type: NOTE_TAB_NODE, attrs: { id: "tab-2", [NOTE_TAB_TITLE_ATTRIBUTE]: "Tab 2" } },
          note("Tab 2 para 29."),
          note("Tab 2 para 30."),
          note(
            lang === "zh-CN"
              ? `${"海港码头年度统计记录与泊位调度详情。".repeat(Math.ceil(bigChars / 18)).slice(0, bigChars)}`
              : `${"Harbour terminal operational log entry. ".repeat(Math.ceil(bigChars / 40)).slice(0, bigChars)}`,
          ),
          note("Tab 2 para 32."),
          note("Tab 2 para 33."),
          { type: NOTE_TAB_NODE, attrs: { id: "tab-3", [NOTE_TAB_TITLE_ATTRIBUTE]: "Tab 3" } },
          ...Array.from({ length: 20 }, (_, i) =>
            note(`Tab 3 sentinel ${i + 1}: ${"sentinel ".repeat(60)}`),
          ),
        ];
        const { core, agent, mind } = await setup(blocks);
        if (lang === "zh-CN") await core.updateSettings({ user: { language: "zh-CN" } });

        let args: Record<string, unknown> = {
          mindId: mind.id,
          named: true,
          from: "¶29",
          to: "¶33",
        };
        let pages = 0;
        let combined = "";
        while (pages < 12) {
          pages += 1;
          const part = structured<ReadResult>(
            await agent.callTool({ name: "read_mind", arguments: args }),
          );
          combined += `\n${part.markdown}`;
          expect(part.markdown).not.toContain("Tab 3 sentinel");
          if (part.nextOffset === null) {
            expect(part.left).toBeUndefined();
            break;
          }
          expect(part.left).toBeDefined();
          const leftText = part.left ?? "";
          expect(leftText).toContain("¶33");
          if (part.nextFrom !== undefined) {
            const toMatch = /to(?:\s*设为)?\s*[“"](¶\d+)[”"]/.exec(leftText);
            expect(toMatch?.[1]).toBe("¶33");
            args = { mindId: mind.id, named: true, from: part.nextFrom, to: toMatch?.[1] };
          } else {
            const offMatches = [...leftText.matchAll(/offset\s+(\d+)/g)];
            const readOnOff = offMatches.at(-1)?.[1];
            const toMatch = /to(?:\s*设为)?\s*[“"](¶\d+)[”"]/.exec(leftText);
            expect(readOnOff).toBe(String(part.nextOffset));
            expect(toMatch?.[1]).toBe("¶33");
            args = {
              mindId: mind.id,
              named: true,
              offset: Number(readOnOff),
              to: toMatch?.[1],
            };
          }
        }
        expect(pages).toBeGreaterThanOrEqual(3);
        expect(pages).toBeLessThan(12);
        expect(combined).toContain("¶29 Tab 2 para 29.");
        expect(combined).toContain("¶32 Tab 2 para 32.");
        expect(combined).toContain("¶33 Tab 2 para 33.");
        expect(combined).not.toContain("Tab 3 sentinel");
      }
    }
  }, 180_000);

  // protects=R2 read-on and offset notices inside an oversized pipe-table cell after a tab name that cell's paragraph (¶13) instead of the header cell (¶11); fails_when=notices report unit.firstName instead of the paragraph at the offset
  it("R2: oversized table cell after a tab names that cell paragraph on read-on and offset lines", async () => {
    const giantCell = "Giant table cell payload for harbour ledger. ".repeat(700).trim();
    const { agent, mind } = await setup([
      ...Array.from({ length: 10 }, (_, i) => note(`Lead paragraph ${i + 1}.`)),
      { type: NOTE_TAB_NODE, attrs: { id: "tab-tables", [NOTE_TAB_TITLE_ATTRIBUTE]: "Tables" } },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [note("Header A")] },
              { type: "tableHeader", content: [note("Header B")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [note(giantCell)] },
              { type: "tableCell", content: [note("Small cell")] },
            ],
          },
        ],
      },
      note("After table."),
    ]);

    const lead = await readNamed(agent, mind.id, { from: "¶10" });
    expect(lead.nextFrom).toBe("¶11");

    const first = await readNamed(agent, mind.id, { from: "¶11" });
    expect(first.nextOffset).not.toBeNull();
    expect(first.left).toContain("inside ¶13");
    expect(first.left).not.toContain("inside ¶11");

    const second = structured<ReadResult>(
      await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true, offset: first.nextOffset ?? 0 },
      }),
    );
    expect(second.left).toContain("inside ¶13");
    expect(second.left).not.toContain("inside ¶11");
    if (second.nextOffset !== null && second.nextFrom === undefined) {
      const third = structured<ReadResult>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true, offset: second.nextOffset },
        }),
      );
      expect(third.left ?? "").not.toContain("inside ¶11");
      expect(third.left ?? "").toContain("inside ¶13");
    }
  }, 120_000);

  // protects=T3 mergeReadKnown carries a prior known number across versions ONLY when the exact same Block still sits at that number; fails_when=accepting a waiting top insert leaks a shifted number as known
  it("T3: ranged read after an accepted waiting insert never carries over a number whose Block changed", async () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const versions = new Map<string, ToldVersionsState>();
    let ids = 0;
    const nextId = () => `carry-${++ids}`;
    const mk = (text: string) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, nextId());
      p.insert(0, [new Y.XmlText(text)]);
      return p;
    };
    for (const line of ["Alpha.", "Beta.", "Gamma.", "Delta."]) fragment.push([mk(line)]);
    const mind = {
      id: "m-carry",
      title: "",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const sharedDeps: Partial<AgentAccessDeps> = {
      minds: () => [mind],
      mindBlocks: (_id, look) => look(fragment),
      editMind: (_id, change) => change(fragment),
      editOwnMind: (_id, change) => ({ value: change(fragment), step: nextId() }),
      admit: () => ({
        id: "pairing",
        name: "PrimaryAI",
        folderIds: ["coast"],
        createdAt: "2026-11-01T00:00:00.000Z",
        propose: true,
      }),
      reachOf: () => ({
        id: "pairing",
        name: "PrimaryAI",
        folderIds: ["coast"],
        createdAt: "2026-11-01T00:00:00.000Z",
        propose: true,
      }),
      versions,
      newId: nextId,
    };
    const agent = accessAnswering({ asked: false, reason: "not-ready" }, sharedDeps);
    const waitingAgent = accessAnswering({ asked: false, reason: "not-ready" }, sharedDeps, {
      kind: "conversation",
      tools: ["read_mind", "propose_changes"],
      front: { mindId: "other-front", words: "edit", selection: null, folder: "coast" },
    });

    const r12 = await agent.readMind({ mindId: mind.id, named: true, from: "¶1", to: "¶2" });
    const w = await waitingAgent.proposeChanges({
      mindId: mind.id,
      version: r12.version ?? "",
      changes: [{ paragraph: "¶0+", text: "Inserted at top." }],
    });
    expect(w.status).toBe("waiting");
    doc.transact(() => {
      decideProposals(fragment, () => true, "accept");
    });

    const r4 = await agent.readMind({ mindId: mind.id, named: true, from: "¶4", to: "¶4" });
    await expect(
      agent.proposeChanges({
        mindId: mind.id,
        version: r4.version ?? "",
        changes: [{ paragraph: "¶2", text: "Must be refused because ¶2 is now Alpha, not Beta." }],
      }),
    ).rejects.toThrow(/¶2/);
    doc.destroy();
  }, 60_000);

  // protects=THE INVARIANT across 5 fixed seeds (including 4064 and 20261202) with an independent black-box text oracle: every applied change (¶N, ¶N+, ¶+, ¶0+, ¶end+) lands on the exact paragraph THIS AI was shown, another AI can edit while this AI waits, waiting and changed refusals recover cleanly; fails_when=any branch edits an unseen/shifted paragraph or misattributes a refusal
  it.each([4064, 20261202, 1337, 9001, 77777])(
    "invariant guard (seed %i): 100 random sequences with independent Tool-output oracle",
    async (SEED) => {
      const SEQUENCES = 100;
      const rand = random(SEED);
      const failures: string[] = [];
      let totalCalls = 0;
      let totalApplied = 0;
      let totalRefused = 0;
      let totalRecovered = 0;
      let totalWaitingRecovered = 0;
      let totalBareChecked = 0;
      let totalEdgeChecked = 0;
      let totalOtherAi = 0;

      const words = {
        citation: () => null,
        waiting: "(changes waiting)",
        busy: "(being written)",
      };

      const readLive = (fragment: Y.XmlFragment) =>
        namedNote(fragment, words, { title: true }).paragraphs.map((p) => ({
          n: Number(p.name.slice(1)),
          text: p.text,
          held: p.held,
          id: p.blockId,
        }));

      const stripStatusPrefix = (raw: string) =>
        raw
          .replace(/^\(changes waiting\)\s*/, "")
          .replace(/^\(being written\)\s*/, "")
          .trim();

      const parseShownFromMarkdown = (markdown: string) => {
        const shown = new Map<number, string>();
        for (const line of markdown.split("\n")) {
          const m = /^¶(\d+)[✓✗]?\s+(.*)$/.exec(line);
          if (m?.[1] !== undefined && m[2] !== undefined) {
            shown.set(Number(m[1]), stripStatusPrefix(m[2]));
          }
        }
        return shown;
      };

      const parseWroteNums = (
        wrote: string | undefined,
        outline: readonly string[] | undefined,
      ) => {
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
        const nextId = () => `s${SEED}-${seq}-id-${++idCounter}`;
        const makePara = (text: string) => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(BLOCK_ID_ATTRIBUTE, nextId());
          p.insert(0, [new Y.XmlText(text)]);
          return p;
        };
        for (let i = 1; i <= 7; i += 1) {
          fragment.push([makePara(`Seed ${SEED}-${seq} para ${i}.`)]);
        }

        const mind = {
          id: `m-${SEED}-${seq}`,
          title: "",
          autoTitle: "",
          folderId: "coast",
          kind: "note" as const,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        };
        let noteAlive = true;
        const sharedDeps: Partial<AgentAccessDeps> = {
          minds: () => (noteAlive ? [mind] : []),
          mindBlocks: (_id, look) => look(fragment),
          editMind: (_id, change) => change(fragment),
          editOwnMind: (_id, change) => ({ value: change(fragment), step: nextId() }),
          versions,
          newId: nextId,
        };

        const makeAccess = (pairingId: string, grant?: Parameters<typeof accessAnswering>[2]) =>
          accessAnswering(
            { asked: false, reason: "not-ready" },
            {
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
            },
            grant,
          );

        const agentA = makeAccess("pairing");
        const agentAWaiting = makeAccess("pairing", {
          kind: "conversation",
          tools: ["read_mind", "propose_changes"],
          front: { mindId: "other-front", words: "edit", selection: null, folder: "coast" },
        });
        const agentB = makeAccess("pairing-b");

        const shownByVersion = new Map<string, Map<number, string>>();
        // Which Block each name stood for at a version: a write follows it wherever it is now (#4392).
        const idsByVersion = new Map<string, Map<number, string>>();
        let acceptedWaitingShown: Map<number, string> | null = null;
        const pendingWaitRewrites = new Map<number, string>();
        let currentVersion = "";
        let lastExternalChange: "none" | "user" | "otherAi" = "none";
        let expectedBare:
          | { kind: "read" }
          | { kind: "afterText"; text: string }
          | { kind: "top" }
          | { kind: "none" } = { kind: "none" };
        let pendingWaitingAnchor: { kind: "afterText"; text: string } | { kind: "top" } | null =
          null;
        const knownGuesses = new Set<number>([1, 2, 3, 4, 5, 6, 7]);
        const trace: string[] = [];

        const fail = (step: string, msg: string) => {
          failures.push(`seed=${SEED} seq=${seq} ${step}: ${msg} | trace: ${trace.join(" -> ")}`);
        };

        const recordReadResult = (r: { version?: string; markdown: string }) => {
          const v = r.version ?? "";
          const parsed = parseShownFromMarkdown(r.markdown);
          const existing = new Map(shownByVersion.get(v) ?? []);
          if (existing.size === 0 && acceptedWaitingShown !== null) {
            const liveNow = new Map(readLive(fragment).map((p) => [p.n, p.text]));
            for (const [n, txt] of acceptedWaitingShown) {
              if (liveNow.get(n) === txt) existing.set(n, txt);
            }
          }
          for (const [n, txt] of parsed) {
            existing.set(n, txt);
            knownGuesses.add(n);
          }
          shownByVersion.set(v, existing);
          idsByVersion.set(v, new Map(readLive(fragment).map((p) => [p.n, p.id])));
          acceptedWaitingShown = null;
          currentVersion = v;
          lastExternalChange = "none";
          expectedBare = { kind: "read" };
        };

        const doWholeRead = async () => {
          const r = await agentA.readMind({ mindId: mind.id, named: true });
          recordReadResult(r);
          trace.push(`wholeRead(${currentVersion.slice(0, 6)})`);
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
          recordReadResult(r);
          trace.push(`rangedRead(¶${f}..¶${Math.max(f, t)}->${currentVersion.slice(0, 6)})`);
        };

        const recordWriteResult = (
          prevVersion: string,
          nextVersion: string,
          beforeTexts: readonly { n: number; text: string }[],
          afterTexts: readonly { n: number; text: string; id: string }[],
          wrote: string | undefined,
          outline: readonly string[] | undefined,
          wasNoRecord: boolean,
        ) => {
          const prevShown = wasNoRecord
            ? new Map<number, string>()
            : (shownByVersion.get(prevVersion) ?? new Map<number, string>());
          const wroteNums = parseWroteNums(wrote, outline);
          const nextShown = new Map<number, string>();
          for (const p of afterTexts) {
            if (wroteNums.has(p.n)) {
              nextShown.set(p.n, p.text);
              knownGuesses.add(p.n);
            }
          }
          const sameLength = beforeTexts.length === afterTexts.length;
          const allOtherIndicesMatch =
            sameLength &&
            beforeTexts.every((b, i) => wroteNums.has(b.n) || afterTexts[i]?.text === b.text);
          if (allOtherIndicesMatch) {
            for (const p of afterTexts) {
              if (!wroteNums.has(p.n) && prevShown.has(p.n)) {
                nextShown.set(p.n, p.text);
              }
            }
          } else {
            const limit = Math.min(beforeTexts.length, afterTexts.length);
            for (let i = 0; i < limit; i += 1) {
              const b = beforeTexts[i];
              const a = afterTexts[i];
              if (!b || !a || b.n !== a.n) break;
              if (b.text === a.text) {
                if (prevShown.has(a.n)) nextShown.set(a.n, a.text);
                continue;
              }
              if (wroteNums.has(a.n)) continue;
              break;
            }
          }
          shownByVersion.set(nextVersion, nextShown);
          idsByVersion.set(nextVersion, new Map(afterTexts.map((p) => [p.n, p.id])));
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
              fragment.insert(0, [makePara(`User typed at ${SEED}-${seq}-${stepIdx}.`)]);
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
            acceptedWaitingShown = null;
            continue;
          }
          if (act === "restart") {
            versions.clear();
            shownByVersion.clear();
            acceptedWaitingShown = null;
            expectedBare = { kind: "none" };
            pendingWaitingAnchor = null;
            trace.push("restart");
            continue;
          }
          if (act === "deleteRestore") {
            noteAlive = false;
            forgetTold(versions, (_, id) => id === mind.id);
            shownByVersion.clear();
            acceptedWaitingShown = null;
            expectedBare = { kind: "none" };
            pendingWaitingAnchor = null;
            noteAlive = true;
            trace.push("deleteRestore");
            continue;
          }
          if (act === "otherAi") {
            const rb = await agentB.readMind({ mindId: mind.id, named: true });
            const liveB = readLive(fragment);
            if (liveB.length === 0) continue;
            const bOp = rand.pick(["addTop", "editLast"] as const);
            try {
              const bRes = await agentB.proposeChanges({
                mindId: mind.id,
                version: rb.version ?? "",
                changes: [
                  bOp === "addTop"
                    ? { paragraph: "¶0+", text: `OtherAI top ${SEED}-${seq}-${stepIdx}.` }
                    : {
                        paragraph: `¶${liveB.at(-1)?.n ?? 1}`,
                        text: `OtherAI edit ${SEED}-${seq}-${stepIdx}.`,
                      },
                ],
              });
              if (bRes.status === "applied" || bRes.status === "waiting") {
                lastExternalChange = "otherAi";
                acceptedWaitingShown = null;
                totalOtherAi += 1;
                trace.push(`otherAi(${bOp}:${bRes.status})`);
              }
            } catch {
              continue;
            }
            continue;
          }
          if (act === "waitingThenDecide") {
            const live = readLive(fragment);
            if (live.length === 0) continue;
            const shown = shownByVersion.get(currentVersion);
            const pickN =
              shown && shown.size > 0 ? rand.pick([...shown.keys()]) : (live[0]?.n ?? 1);
            const waitOp = rand.pick(["addAfter", "rewrite"] as const);
            const waitLastText =
              waitOp === "addAfter"
                ? `Waiting B ${SEED}-${seq}-${stepIdx}.`
                : `Waiting rewrite ${SEED}-${seq}-${stepIdx}.`;
            const change =
              waitOp === "addAfter"
                ? {
                    paragraph: `¶${pickN}+`,
                    text: `Waiting A ${SEED}-${seq}-${stepIdx}.\n\n${waitLastText}`,
                  }
                : { paragraph: `¶${pickN}`, text: waitLastText };
            try {
              const wRes = await agentAWaiting.proposeChanges({
                mindId: mind.id,
                version: currentVersion,
                changes: [change],
              });
              if (wRes.status === "waiting") {
                const liveAfterW = readLive(fragment);
                recordWriteResult(
                  currentVersion,
                  wRes.version,
                  live,
                  liveAfterW,
                  wRes.wrote,
                  wRes.outline,
                  false,
                );
                currentVersion = wRes.version;
                pendingWaitingAnchor = { kind: "afterText", text: waitLastText };
                if (waitOp === "rewrite") pendingWaitRewrites.set(pickN, waitLastText);
                const decision = rand.pick(["accept", "reject", "leave"] as const);
                if (decision === "accept") {
                  doc.transact(() => {
                    decideProposals(fragment, () => true, "accept");
                  });
                  const liveAccepted = new Map(readLive(fragment).map((p) => [p.n, p.text]));
                  const vShown = shownByVersion.get(wRes.version);
                  for (const [wn, wtxt] of pendingWaitRewrites) {
                    if (liveAccepted.get(wn) === wtxt) vShown?.set(wn, wtxt);
                  }
                  pendingWaitRewrites.clear();
                  acceptedWaitingShown = new Map(vShown ?? []);
                  expectedBare = pendingWaitingAnchor;
                  pendingWaitingAnchor = null;
                  trace.push(`waiting(${waitOp} ¶${pickN})->accept`);
                } else if (decision === "reject") {
                  doc.transact(() => {
                    decideProposals(fragment, () => true, "reject");
                  });
                  pendingWaitRewrites.clear();
                  acceptedWaitingShown = null;
                  expectedBare = { kind: "none" };
                  pendingWaitingAnchor = null;
                  trace.push(`waiting(${waitOp} ¶${pickN})->reject`);
                } else {
                  expectedBare = { kind: "none" };
                  trace.push(`waiting(${waitOp} ¶${pickN})->leave`);
                }
              }
            } catch {
              continue;
            }
            continue;
          }

          const liveBefore = readLive(fragment);
          const candidates = [...new Set([...knownGuesses, ...liveBefore.map((p) => p.n)])].filter(
            (n) => n >= 1,
          );
          const pickN = candidates.length > 0 ? rand.pick(candidates) : 1;
          let change: { paragraph: string; text?: string; remove?: boolean };
          let explicitTargetN: number | null = null;
          let addedFirstText = "";
          let addedLastText = "";
          if (act === "rewrite") {
            explicitTargetN = pickN;
            addedFirstText = `Rewrite ${SEED}-${seq}-${stepIdx}.`;
            addedLastText = addedFirstText;
            change = { paragraph: `¶${pickN}`, text: addedFirstText };
          } else if (act === "addAfter") {
            explicitTargetN = pickN;
            const count = rand.pick([1, 2, 3] as const);
            const parts = Array.from(
              { length: count },
              (_, i) => `Add ${SEED}-${seq}-${stepIdx}-${i}.`,
            );
            addedFirstText = parts[0] ?? "";
            addedLastText = parts.at(-1) ?? "";
            change = { paragraph: `¶${pickN}+`, text: parts.join("\n\n") };
          } else if (act === "remove") {
            explicitTargetN = pickN;
            change = { paragraph: `¶${pickN}`, remove: true };
          } else if (act === "addTopOrEnd") {
            const where = rand.pick(["¶0+", "¶end+"] as const);
            const side = where === "¶0+" ? "top" : "end";
            addedFirstText = `Edge ${side} ${SEED}-${seq}-${stepIdx}.`;
            addedLastText = addedFirstText;
            change = { paragraph: where, text: addedFirstText };
          } else {
            addedFirstText = `Bare ${SEED}-${seq}-${stepIdx}.`;
            addedLastText = addedFirstText;
            change = { paragraph: "¶+", text: addedFirstText };
          }

          const shownForV = shownByVersion.get(currentVersion);
          const hadRecord = shownForV !== undefined;
          totalCalls += 1;

          const verifyLanding = (
            stepLabel: string,
            before: readonly { n: number; text: string; id: string }[],
            after: readonly { n: number; text: string; id: string }[],
            targetText: string | null,
            placed: string | undefined,
          ) => {
            const beforeTexts = before.map((p) => p.text);
            const afterTexts = after.map((p) => p.text);
            if (explicitTargetN !== null && targetText !== null) {
              const directIdx = before.findIndex((p) => p.n === explicitTargetN);
              const shownId = idsByVersion.get(currentVersion)?.get(explicitTargetN);
              const byId = before.findIndex((p) => p.id === shownId);
              const targetIdx =
                byId !== -1
                  ? byId
                  : acceptedWaitingShown !== null && before[directIdx]?.text !== targetText
                    ? before.findIndex((p) => p.text === targetText)
                    : directIdx;
              // Adding after a paragraph needs only that paragraph, whatever its words now.
              if (
                targetIdx === -1 ||
                (act !== "addAfter" && before[targetIdx]?.text !== targetText)
              ) {
                fail(
                  stepLabel,
                  `target ¶${explicitTargetN} text "${before[directIdx]?.text}" !== shown "${targetText}"`,
                );
                return;
              }
              if (act === "rewrite") {
                const expected = [...beforeTexts];
                expected[targetIdx] = addedFirstText;
                if (JSON.stringify(afterTexts) !== JSON.stringify(expected)) {
                  fail(stepLabel, `rewrite ¶${explicitTargetN} disturbed unexpected paragraph`);
                }
              } else if (act === "remove") {
                const expected = beforeTexts.filter((_, i) => i !== targetIdx);
                if (JSON.stringify(afterTexts) !== JSON.stringify(expected)) {
                  fail(stepLabel, `remove ¶${explicitTargetN} disturbed unexpected paragraph`);
                }
              } else if (act === "addAfter") {
                if (
                  after[targetIdx]?.id !== before[targetIdx]?.id ||
                  afterTexts[targetIdx + 1] !== addedFirstText
                ) {
                  fail(
                    stepLabel,
                    `addAfter ¶${explicitTargetN} did not land immediately after "${targetText}"`,
                  );
                }
              }
            } else if (act === "addTopOrEnd") {
              totalEdgeChecked += 1;
              if (change.paragraph === "¶0+") {
                if (
                  afterTexts[0] !== addedFirstText ||
                  JSON.stringify(afterTexts.slice(1)) !== JSON.stringify(beforeTexts)
                ) {
                  fail(stepLabel, "¶0+ did not land at index 0 keeping prior paragraphs intact");
                }
              } else if (
                afterTexts.at(-1) !== addedFirstText ||
                JSON.stringify(afterTexts.slice(0, -1)) !== JSON.stringify(beforeTexts)
              ) {
                fail(stepLabel, "¶end+ did not land at the end keeping prior paragraphs intact");
              }
            } else if (act === "bareAdd") {
              totalBareChecked += 1;
              if (expectedBare.kind === "read") {
                if (afterTexts.at(-1) !== addedFirstText || !placed) {
                  fail(stepLabel, "bare ¶+ after read did not land at end with placed note");
                }
              } else if (expectedBare.kind === "top") {
                if (afterTexts[0] !== addedFirstText) {
                  fail(stepLabel, "bare ¶+ after top removal did not land at index 0");
                }
              } else if (expectedBare.kind === "afterText") {
                const landedIdx = afterTexts.indexOf(addedFirstText);
                // Another writer may have changed the words of the paragraph it goes on after.
                const anchorKept = beforeTexts.includes(expectedBare.text);
                if (
                  landedIdx <= 0 ||
                  (anchorKept && afterTexts[landedIdx - 1] !== expectedBare.text)
                ) {
                  fail(
                    stepLabel,
                    `bare ¶+ landed after "${afterTexts[landedIdx - 1] ?? "TOP"}" instead of "${expectedBare.text}"`,
                  );
                }
              }
            }
          };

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

            if (explicitTargetN !== null) {
              const expectedText = shownForV?.get(explicitTargetN);
              if (expectedText === undefined) {
                fail(
                  stepLabel,
                  `applied for ¶${explicitTargetN} without THIS AI having been shown ¶${explicitTargetN} at version ${currentVersion.slice(0, 6)}`,
                );
              } else if (res.status === "applied") {
                verifyLanding(stepLabel, liveBefore, liveAfter, expectedText, res.placed);
              }
            } else if (res.status === "applied") {
              verifyLanding(stepLabel, liveBefore, liveAfter, null, res.placed);
            }

            if (res.status === "applied") {
              if (act === "remove" && explicitTargetN !== null) {
                const idx = liveBefore.findIndex((p) => p.n === explicitTargetN);
                const prevText = idx > 0 ? liveBefore[idx - 1]?.text : undefined;
                expectedBare =
                  prevText !== undefined ? { kind: "afterText", text: prevText } : { kind: "top" };
              } else {
                expectedBare = { kind: "afterText", text: addedLastText };
              }
            }
            recordWriteResult(
              currentVersion,
              res.version,
              liveBefore,
              liveAfter,
              res.wrote,
              res.outline,
              !hadRecord,
            );
            currentVersion = res.version;
            acceptedWaitingShown = null;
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
            if (!hadRecord && act === "bareAdd" && /last change/i.test(msg)) {
              fail(`${act}(${change.paragraph})`, `false "last change" after no-record: ${msg}`);
            }
            if (
              err.problem === "changed" &&
              lastExternalChange === "otherAi" &&
              msg.includes("The User changed this note")
            ) {
              fail(`${act}(${change.paragraph})`, `blamed User after otherAi change: ${msg}`);
            }

            if (err.problem === "waiting" && explicitTargetN !== null) {
              doc.transact(() => {
                decideProposals(fragment, () => true, rand.pick(["accept", "reject"] as const));
              });
              pendingWaitRewrites.clear();
              await doWholeRead();
              const liveNow = readLive(fragment);
              const targetNow = liveNow.find((p) => p.n === explicitTargetN);
              if (targetNow && targetNow.held === null) {
                try {
                  const retryW = await agentA.proposeChanges({
                    mindId: mind.id,
                    version: currentVersion,
                    changes: [change],
                  });
                  totalWaitingRecovered += 1;
                  const afterW = readLive(fragment);
                  if (retryW.status === "applied") {
                    verifyLanding(
                      `wait-retry-${act}(${change.paragraph})`,
                      liveNow,
                      afterW,
                      targetNow.text,
                      retryW.placed,
                    );
                    if (act === "remove") {
                      const idx = liveNow.findIndex((p) => p.n === explicitTargetN);
                      const prevText = idx > 0 ? liveNow[idx - 1]?.text : undefined;
                      expectedBare =
                        prevText !== undefined
                          ? { kind: "afterText", text: prevText }
                          : { kind: "top" };
                    } else {
                      expectedBare = { kind: "afterText", text: addedLastText };
                    }
                  }
                  recordWriteResult(
                    currentVersion,
                    retryW.version,
                    liveNow,
                    afterW,
                    retryW.wrote,
                    retryW.outline,
                    false,
                  );
                  currentVersion = retryW.version;
                  acceptedWaitingShown = null;
                } catch (waitRetryErr) {
                  fail(
                    `wait-retry-${act}(${change.paragraph})`,
                    `after resolving waiting proposal and reading, retry failed: ${String(waitRetryErr)}`,
                  );
                }
              }
            } else if (err.problem === "changed" && explicitTargetN !== null) {
              const fromMatch = /from:\s*¶(\d+)/.exec(msg);
              const toMatch = /to:\s*¶(\d+)/.exec(msg);
              if (fromMatch?.[1] !== undefined) {
                const r = await agentA.readMind({
                  mindId: mind.id,
                  named: true,
                  from: `¶${fromMatch[1]}`,
                  ...(toMatch?.[1] !== undefined && { to: `¶${toMatch[1]}` }),
                });
                recordReadResult(r);
                // Beside other edits the paragraph to read is named as the Note is now (#4392).
                if (fromMatch[1] === toMatch?.[1] && msg.includes("haven’t read")) {
                  explicitTargetN = Number(fromMatch[1]);
                  change = { ...change, paragraph: change.paragraph.replace(/\d+/, fromMatch[1]) };
                }
              } else {
                await doWholeRead();
              }

              const liveNow = readLive(fragment);
              const targetNow = liveNow.find((p) => p.n === explicitTargetN);
              if (targetNow && targetNow.held === null) {
                try {
                  const retry = await agentA.proposeChanges({
                    mindId: mind.id,
                    version: currentVersion,
                    changes: [change],
                  });
                  totalRecovered += 1;
                  const retryAfter = readLive(fragment);
                  if (retry.status === "applied") {
                    verifyLanding(
                      `retry-${act}(${change.paragraph})`,
                      liveNow,
                      retryAfter,
                      targetNow.text,
                      retry.placed,
                    );
                    if (act === "remove") {
                      const idx = liveNow.findIndex((p) => p.n === explicitTargetN);
                      const prevText = idx > 0 ? liveNow[idx - 1]?.text : undefined;
                      expectedBare =
                        prevText !== undefined
                          ? { kind: "afterText", text: prevText }
                          : { kind: "top" };
                    } else {
                      expectedBare = { kind: "afterText", text: addedLastText };
                    }
                  }
                  recordWriteResult(
                    currentVersion,
                    retry.version,
                    liveNow,
                    retryAfter,
                    retry.wrote,
                    retry.outline,
                    false,
                  );
                  currentVersion = retry.version;
                } catch (retryErr) {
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
      expect(totalCalls).toBeGreaterThan(350);
      expect(totalApplied).toBeGreaterThan(80);
      expect(totalRefused).toBeGreaterThan(50);
      expect(totalRecovered).toBeGreaterThan(30);
      expect(totalBareChecked).toBeGreaterThan(10);
      expect(totalEdgeChecked).toBeGreaterThan(15);
      expect(totalOtherAi).toBeGreaterThan(20);
      expect(totalWaitingRecovered).toBeGreaterThanOrEqual(0);
    },
    180_000,
  );

  // protects=following nextOffset through read_mind(named: true) always advances past a paragraph sized between the solo page budget and the budget with a continuation line, terminating and reproducing the whole Note without duplicating text across a mid-paragraph cut (#4064); fails_when=fittedNamedPage probes [unit] alone instead of rangedUnits and serveSlice falls back to pageOversizedUnit without fromPos, looping on the same nextOffset forever
  it("offset paging advances past a paragraph that fits a page alone but not beside its continuation line, joining pages into the whole Note with no duplicate across a cut", async () => {
    const { core, agent, folder } = await setup();
    const tail1 = "Tail paragraph alpha confirming the walk moved past the boundary paragraph.";
    const tail2 = "Tail paragraph omega closing the Note cleanly.";

    // Binary-search the largest paragraph length (using 2-byte "é" runs so we hit the byte bound
    // well below MIND_PAGE_CHARS) that fits a solo page even with offsetUsed; adding trailing
    // paragraphs adds the continuation line (~140 bytes), placing it squarely in the bug window.
    const makeBoundary = (n: number) => {
      const words = Math.floor(n / 6);
      const rem = n % 6;
      return `BOUNDARY-START ${"ééééé ".repeat(words)}${"é".repeat(rem)} BOUNDARY-END`;
    };
    let lo = 15_000;
    let hi = 18_500;
    const solo = await core.createMind({ folderId: folder.id });
    const soloClient = await connectToMind(core, solo.id);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      writeMind(soloClient, [heading(1, "Boundary"), note(makeBoundary(mid))]);
      await soloClient.settled();
      const page = await readNamed(agent, solo.id, { offset: 30 });
      if (page.nextOffset === null) lo = mid;
      else hi = mid - 1;
    }

    // Back off 10 chars (~20 bytes) so solo fits even with a 5-digit offset in offsetUsed, while
    // adding trailing paragraphs and their continuation line (~140 bytes) still overflows.
    const boundaryText = makeBoundary(lo - 10);
    writeMind(soloClient, [heading(1, "Boundary"), note(boundaryText)]);
    await soloClient.settled();
    expect((await readNamed(agent, solo.id, { offset: 15_000 })).nextOffset).toBeNull();

    const withTail = await core.createMind({ folderId: folder.id });
    const tailClient = await connectToMind(core, withTail.id);
    writeMind(tailClient, [heading(1, "Boundary"), note(boundaryText), note(tail1), note(tail2)]);
    await tailClient.settled();

    const firstPage = await readNamed(agent, withTail.id);
    expect(firstPage.nextOffset).not.toBeNull();

    // Walk from 0 strictly by nextOffset until null.
    const pages: ReadResult[] = [firstPage];
    let asked = 0;
    let next = firstPage.nextOffset;
    while (next !== null) {
      expect(next, `nextOffset must strictly advance past asked=${asked}`).toBeGreaterThan(asked);
      expect(pages.length, "offset walk must terminate without looping").toBeLessThan(12);
      asked = next;
      const page = await readNamed(agent, withTail.id, { offset: asked });
      pages.push(page);
      next = page.nextOffset;
    }
    expect(pages.some((p) => p.nextOffset !== null && p.nextFrom === undefined)).toBe(true);
    // Joining the mid-paragraph pages reproduces ¶1 verbatim with nothing duplicated across the cut.
    const bodyPages = pages.map((p) => p.markdown);
    const startIdx = bodyPages.findIndex((m) => m.includes("BOUNDARY-START"));
    const midIdx = bodyPages.findIndex((m) => m.includes("BOUNDARY-END"));
    expect(startIdx).toBeGreaterThanOrEqual(0);
    expect(midIdx).toBeGreaterThan(startIdx);
    const reassembledP1 = bodyPages
      .slice(startIdx, midIdx + 1)
      .join("")
      .replace(/^# Boundary\n\n/, "");
    const expectedP1 = `¶1 ${boundaryText}`;
    expect(reassembledP1.slice(0, expectedP1.length)).toBe(expectedP1);
    const fullJoined = bodyPages.join("\n\n");
    expect(fullJoined).toContain("BOUNDARY-START");
    expect(fullJoined).toContain("BOUNDARY-END");
    expect(fullJoined).toContain(tail1);
    expect(fullJoined).toContain(tail2);
    expect(fullJoined.split("BOUNDARY-START").length - 1).toBe(1);
    expect(fullJoined.split("BOUNDARY-END").length - 1).toBe(1);
  });

  // protects=every seeded Note walked by nextOffset through read_mind(named: true) — including paragraphs near the page budget, multi-row tables, and to: bounds — strictly advances and ends without looping (#4064); fails_when=any offset read returns a nextOffset <= the offset asked or fails to terminate
  it("seeded property: walking named reads by nextOffset always advances and terminates across budget-edge paragraphs, tables, and to: bounds", async () => {
    const rng = random(406401);
    const randInt = (n: number) => Math.floor(rng.next() * n);
    const bounds = [
      { tokens: 350, bytes: 1_100 },
      { tokens: 500, bytes: 1_500 },
      { tokens: 700, bytes: 2_100 },
    ] as const;

    const makeText = (tag: string, targetBytes: number): string => {
      const chunks: string[] = [`[${tag}:S]`];
      let len = chunks[0]?.length ?? 0;
      let idx = 0;
      while (len + 20 < targetBytes) {
        const piece = `${idx % 5 === 0 ? "éé" : "ab"}${idx} `;
        chunks.push(piece);
        len += Buffer.byteLength(piece, "utf8");
        idx += 1;
      }
      chunks.push(`[${tag}:E]`);
      return chunks.join("");
    };

    let seq = 0;
    const makePara = (text: string): Y.XmlElement => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, `prop-${++seq}`);
      p.insert(0, [new Y.XmlText(text)]);
      return p;
    };

    const makeTable = (tag: string, rows: number, cellBytes: number): Y.XmlElement => {
      const table = new Y.XmlElement("table");
      table.setAttribute(BLOCK_ID_ATTRIBUTE, `prop-${++seq}`);
      for (let r = 0; r <= rows; r++) {
        const row = new Y.XmlElement("tableRow");
        for (let c = 0; c < 2; c++) {
          const cell = new Y.XmlElement(r === 0 ? "tableHeader" : "tableCell");
          cell.push([
            makePara(
              r === 0
                ? `Col ${c + 1} ${tag}`
                : makeText(`${tag}r${r}c${c}`, Math.max(18, cellBytes)),
            ),
          ]);
          row.push([cell]);
        }
        table.push([row]);
      }
      return table;
    };

    for (let trial = 0; trial < 36; trial++) {
      const bound = bounds[trial % bounds.length] ?? bounds[0];
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const h = new Y.XmlElement("heading");
      h.setAttribute(BLOCK_ID_ATTRIBUTE, `prop-${++seq}`);
      h.setAttribute("level", "1");
      h.insert(0, [new Y.XmlText(`Seeded ${trial}`)]);
      fragment.push([h]);

      const paraCount = 3 + randInt(5);
      const tags: string[] = [];
      for (let i = 0; i < paraCount; i++) {
        const tag = `t${trial}p${i}`;
        const kindRoll = randInt(10);
        if (kindRoll < 2) {
          const cellBytes = kindRoll === 0 ? Math.floor(bound.bytes * 0.25) : 40;
          fragment.push([makeTable(tag, 2 + randInt(3), cellBytes)]);
        } else {
          const budgetTarget =
            kindRoll < 6
              ? bound.bytes - 550 + randInt(500)
              : kindRoll < 8
                ? bound.bytes + randInt(600)
                : 40 + randInt(220);
          fragment.push([makePara(makeText(tag, Math.max(24, budgetTarget)))]);
          tags.push(tag);
        }
      }

      const mind = {
        id: `m-prop-${trial}`,
        title: `Seeded ${trial}`,
        autoTitle: "",
        folderId: "coast",
        kind: "note" as const,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      };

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
          resultBound: () => bound,
        },
        {
          kind: "conversation",
          tools: ["read_mind"],
          front: { mindId: mind.id, words: "read", selection: null, folder: "coast" },
        },
      );

      // Walk 1: full Note by nextOffset from 0.
      const walkedPages: string[] = [];
      let asked = 0;
      let first = true;
      let steps = 0;
      for (;;) {
        steps += 1;
        expect(steps, `trial=${trial} full walk looped at offset=${asked}`).toBeLessThanOrEqual(80);
        const page = await access.readMind({
          mindId: mind.id,
          named: true,
          ...(first ? {} : { offset: asked }),
        });
        first = false;
        walkedPages.push(page.markdown);
        if (page.nextOffset === null) break;
        expect(
          page.nextOffset,
          `trial=${trial} full walk nextOffset=${page.nextOffset} did not advance past asked=${asked}`,
        ).toBeGreaterThan(asked);
        asked = page.nextOffset;
      }
      const joined = walkedPages.join("\n");
      for (const tag of tags) {
        expect(joined, `trial=${trial} missing start of ${tag}`).toContain(`[${tag}:S]`);
        expect(joined, `trial=${trial} missing end of ${tag}`).toContain(`[${tag}:E]`);
      }

      // Walk 2: bounded by a `to:` paragraph name, walking strictly by nextOffset from 0.
      const toNum = 1 + randInt(Math.max(1, paraCount));
      const toLabel = `¶${toNum}`;
      asked = 0;
      first = true;
      steps = 0;
      for (;;) {
        steps += 1;
        expect(
          steps,
          `trial=${trial} to=${toLabel} walk looped at offset=${asked}`,
        ).toBeLessThanOrEqual(80);
        const page = await access.readMind({
          mindId: mind.id,
          named: true,
          to: toLabel,
          ...(first ? {} : { offset: asked }),
        });
        first = false;
        if (page.nextOffset === null) break;
        expect(
          page.nextOffset,
          `trial=${trial} to=${toLabel} nextOffset=${page.nextOffset} did not advance past asked=${asked}`,
        ).toBeGreaterThan(asked);
        asked = page.nextOffset;
      }

      doc.destroy();
    }
  });
});

describe("Note chain tables, unknown Citations, and named non-prose Blocks (#4033)", () => {
  // protects=heading, paragraph, list, colon lead-in, full-width pipes, multiple tables, and money+Citation cells sent together in one propose_changes call become real headings, paragraphs, lists, and tables on both untitled and titled empty Notes while mismatched delimiter widths stay refused; fails_when=a valid table following other text is refused as unmade rows, swallowed into a list item, or downgraded to plain pipe paragraphs
  it("writes mixed heading, paragraph, list, colon, full-width pipe, and multi-table changes into empty and titled Notes", async () => {
    const { core, agent, folder, documents } = await setup(
      [],
      [
        {
          name: "Audit-A.md",
          text: "Cedarbrook operating budget reached $5,840,200 with 93.8% fleet availability.",
        },
        {
          name: "Audit-B.md",
          text: "Redstone operating budget reached $7,120,400 with 89.2% crane availability.",
        },
      ],
    );
    const readA = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[0]?.id, cited: true },
      }),
    );
    const readB = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: documents[1]?.id, cited: true },
      }),
    );
    const citeA = /\[:\d+\.\d+[a-z]{2}\]/.exec(readA.passages[0]?.text ?? "")?.[0] ?? "";
    const citeB = /\[:\d+\.\d+[a-z]{2}\]/.exec(readB.passages[0]?.text ?? "")?.[0] ?? "";
    expect(citeA).not.toBe("");
    expect(citeB).not.toBe("");

    async function freshNote(initial: JSONContent[]) {
      const m = await core.createMind({ folderId: folder.id });
      const c = await connectToMind(core, m.id);
      writeMind(c, initial);
      await c.settled();
      const v = (await readNamed(agent, m.id)).version ?? "";
      return { mind: m, client: c, version: v };
    }

    const shapes: {
      name: string;
      text: string;
      expectedTypes: string[];
      expectedCitations?: number;
    }[] = [
      {
        name: "heading + paragraph + table with blank line above header",
        text: "## Comparison\n\nTwo ports side by side.\n\n| Port | Budget |\n| --- | --- |\n| Cedarbrook | $5,840,200 |\n| Redstone | $7,120,400 |",
        expectedTypes: ["heading", "paragraph", "table"],
      },
      {
        name: "heading + paragraph + table without blank line above header",
        text: "## Comparison\nTwo ports side by side.\n| Port | Budget |\n| --- | --- |\n| Cedarbrook | $5,840,200 |\n| Redstone | $7,120,400 |",
        expectedTypes: ["heading", "paragraph", "table"],
      },
      {
        name: "English colon sentence directly above header row (no blank line)",
        text: "## Summary\nKey audited figures:\n| Port | Availability |\n| --- | --- |\n| Cedarbrook | 93.8% |\n| Redstone | 89.2% |",
        expectedTypes: ["heading", "paragraph", "table"],
      },
      {
        name: "Chinese full-width colon directly above header row (no blank line)",
        text: "## 对比结论\n两份报告的核心数据如下：\n| 港口 | 预算 |\n| --- | --- |\n| Cedarbrook | $5,840,200 |\n| Redstone | $7,120,400 |",
        expectedTypes: ["heading", "paragraph", "table"],
      },
      {
        name: "list item directly above header row (no blank line)",
        text: "## Notes\n- Cedarbrook has higher availability\n- Redstone has the larger budget\n| Port | Budget |\n| --- | --- |\n| Cedarbrook | $5,840,200 |\n| Redstone | $7,120,400 |",
        expectedTypes: ["heading", "bulletList", "table"],
      },
      {
        name: "two tables in one change",
        text: "## Budgets\n\n| Port | Budget |\n| --- | --- |\n| Cedarbrook | $5,840,200 |\n\n## Availability\n\n| Port | Rate |\n| --- | --- |\n| Redstone | 89.2% |",
        expectedTypes: ["heading", "table", "heading", "table"],
      },
      {
        name: "full-width pipes (｜) in Chinese comparison table",
        text: "## 港口对比\n\n以下是两份审计报告的对比：\n｜指标｜Cedarbrook｜Redstone｜\n｜---｜---｜---｜\n｜预算｜$5,840,200｜$7,120,400｜\n｜可用率｜93.8%｜89.2%｜",
        expectedTypes: ["heading", "paragraph", "table"],
      },
      {
        name: "table cells holding both money amounts and Citation tokens",
        text: `## Cited comparison\n\nVerified figures from both audits.\n\n| Port | Budget | Availability |\n| --- | --- | --- |\n| Cedarbrook | $5,840,200 ${citeA} | 93.8% ${citeA} |\n| Redstone | $7,120,400 ${citeB} | 89.2% ${citeB} |`,
        expectedTypes: ["heading", "paragraph", "table"],
        expectedCitations: 2,
      },
    ];

    for (const kind of ["untitled", "titled"] as const) {
      for (const shape of shapes) {
        const initial =
          kind === "untitled" ? [note("")] : [heading(1, "FY2025 Audit Comparison"), note("")];
        const { mind: m, client: c, version } = await freshNote(initial);
        const res = structured<Proposed>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: m.id,
              version,
              changes: [{ paragraph: "¶0+", text: shape.text }],
            },
          }),
        );
        expect(res.status, `${kind} / ${shape.name}`).toBe("applied");
        if (shape.expectedCitations !== undefined) {
          expect(res.found, `${kind} / ${shape.name} citations`).toBe(shape.expectedCitations);
        }
        await c.settled();
        const docJson = readMind(c).toJSON() as JSONContent;
        const blockTypes = (docJson.content ?? [])
          .filter(
            (node) =>
              !(
                node.type === "paragraph" &&
                (node.content ?? []).every((child) => (child.text ?? "").trim() === "")
              ),
          )
          .map((node) => node.type);
        const expected =
          kind === "titled" ? ["heading", ...shape.expectedTypes] : shape.expectedTypes;
        expect(blockTypes, `${kind} / ${shape.name}`).toEqual(expected);
      }
    }

    // A delimiter row with the wrong number of columns stays refused (both ASCII and full-width pipes).
    for (const bad of [
      "## Bad width\n\n| A | B | C |\n| --- | --- |\n| 1 | 2 | 3 |",
      "## 宽竖线列数不匹配\n\n｜甲｜乙｜丙｜\n｜---｜---｜\n｜1｜2｜3｜",
    ]) {
      const { mind: m, version } = await freshNote([note("")]);
      const msg = refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: m.id,
            version,
            changes: [{ paragraph: "¶0+", text: bad }],
          },
        }),
      );
      expect(msg).toContain("make no table");
    }
  }, 120_000);

  // protects=unknown Citation tokens and handles answer with exact paragraph name and either out-of-range sentence bounds or a unique distance-1 in-scope candidate (never auto-substituted, never leaking walled/unshared/other-pairing/workings Citations, and never suggesting at distance >= 2); fails_when=an agent has to re-read the whole Note to find or fix an unknown Citation, a near match is auto-substituted, or a walled/other-pairing Citation leaks
  it("answers unknown Citation handles and tokens with exact fixes, paragraph names, and strict distance-1 / scope limits", async () => {
    const { core, agent, folder, documents } = await setup(
      [],
      [
        {
          name: "Harbour.md",
          text: [
            "North pier handles twelve cargo ferries each morning.",
            "South pier closes whenever gale warnings exceed forty knots.",
            "East slipway opens at dawn for pilot launches.",
          ].join(" "),
        },
        {
          name: "Solo.md",
          text: "Beacon light flashes green every four seconds.",
        },
        {
          name: "Workings.md",
          text: "Internal scratch estimate says twelve ferries run daily.",
        },
      ],
    );
    const harbourDoc = documents[0];
    const soloDoc = documents[1];
    const workingsDoc = documents[2];
    if (!harbourDoc || !soloDoc || !workingsDoc) throw new Error("Expected three test documents.");
    await core.setNotCited(workingsDoc.id, true);

    // A second Folder outside this agent's reach, and a second pairing that CAN reach it.
    const secretFolder = await core.createLibraryGroup({ name: "Walled", description: "Private." });
    const secretSource = await createSourceFolder();
    const secretPath = await writeSourceFile(
      secretSource,
      "Secret.md",
      "Private merger price is ninety million dollars.",
    );
    const [secretDoc] = await addAndProcess(core, [secretPath]);
    if (!secretDoc) throw new Error("Expected secret document.");
    await core.assignDocumentGroup(secretDoc.id, secretFolder.id);
    const otherPairing = await core.connectAgent({
      name: "OtherAgent",
      folderIds: [secretFolder.id],
      propose: true,
    });
    const otherAgent = await connectLegacyAgent(otherPairing.launch);

    const readHarbour = structured<{ passages: { passageId: string; text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: harbourDoc.id, cited: true },
      }),
    );
    const readSolo = structured<{ passages: { passageId: string; text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: soloDoc.id, cited: true },
      }),
    );
    const readWorkings = structured<{ passages: { passageId: string; text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: workingsDoc.id, cited: true },
      }),
    );
    const readSecretOther = structured<{ passages: { passageId: string; text: string }[] }>(
      await otherAgent.callTool({
        name: "read_passages",
        arguments: { documentId: secretDoc.id, cited: true },
      }),
    );
    const harbourText = readHarbour.passages[0]?.text ?? "";
    const harbour1 = /\[:(\d+)\.1([a-z]{2})\]/.exec(harbourText);
    const harbour2 = /\[:(\d+)\.2([a-z]{2})\]/.exec(harbourText);
    const harbour3 = /\[:(\d+)\.3([a-z]{2})\]/.exec(harbourText);
    const solo1 = /\[:(\d+)\.1([a-z]{2})\]/.exec(readSolo.passages[0]?.text ?? "");
    const workings1 = /\[:(\d+)\.1([a-z]{2})\]/.exec(readWorkings.passages[0]?.text ?? "");
    const secret1 = /\[:(\d+)\.1([a-z]{2})\]/.exec(readSecretOther.passages[0]?.text ?? "");
    const harbourTag1 = harbour1?.[0] ?? "";
    const harbourTag2 = harbour2?.[0] ?? "";
    const harbourTag3 = harbour3?.[0] ?? "";
    const harbourNum = harbour1?.[1] ?? "";
    const harbour2Check = harbour2?.[2] ?? "";
    const soloTag1 = solo1?.[0] ?? "";
    const soloNum = solo1?.[1] ?? "";
    const solo1Check = solo1?.[2] ?? "";
    const workingsNum = workings1?.[1] ?? "";
    const workings1Check = workings1?.[2] ?? "";
    const secretTag1 = secret1?.[0] ?? "";
    const secretNum = secret1?.[1] ?? "";
    const secret1Check = secret1?.[2] ?? "";
    expect(harbourTag1).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);
    expect(harbourTag2).toMatch(/^\[:\d+\.2[a-z]{2}\]$/);
    expect(harbourTag3).toMatch(/^\[:\d+\.3[a-z]{2}\]$/);
    expect(soloTag1).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);
    expect(secretTag1).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);

    const mintedOut = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: readHarbour.passages[0]?.passageId ?? "",
              quote: "North pier handles twelve cargo ferries each morning.",
            },
          ],
        },
      }),
    );
    const mintedTag = mintedOut.citations[0]?.cite ?? "";
    const mintedToken = /^\[cite:([a-z2-9]{8})\]$/.exec(mintedTag)?.[1] ?? "";
    expect(mintedToken).toHaveLength(8);

    const secretMintedOut = structured<{ citations: { cite: string | null }[] }>(
      await otherAgent.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: readSecretOther.passages[0]?.passageId ?? "",
              quote: "Private merger price is ninety million dollars.",
            },
          ],
        },
      }),
    );
    const secretToken =
      /^\[cite:([a-z2-9]{8})\]$/.exec(secretMintedOut.citations[0]?.cite ?? "")?.[1] ?? "";
    expect(secretToken).toHaveLength(8);

    const flipChar = (ch: string) => (ch === "a" ? "b" : "a");
    const subOne = (s: string) => flipChar(s[0] ?? "a") + s.slice(1);
    const transposeEnd = (s: string) => {
      for (let i = s.length - 2; i >= 0; i -= 1) {
        if (s[i] !== s[i + 1]) return `${s.slice(0, i)}${s[i + 1]}${s[i]}${s.slice(i + 2)}`;
      }
      throw new Error(`Expected non-constant token to transpose: ${s}`);
    };
    const takenChecks = new Set([
      harbour1?.[2] ?? "",
      harbour2Check,
      harbour3?.[2] ?? "",
      solo1Check,
      workings1Check,
      secret1Check,
    ]);
    const subBigram = (target: string) =>
      SHORT_CITE_BIGRAMS.find(
        (b) =>
          !takenChecks.has(b) &&
          ((b[0] === target[0] && b[1] !== target[1]) ||
            (b[0] !== target[0] && b[1] === target[1])),
      ) ?? "aa";
    // Two edits from `target` and more from the Passage's other sentences, so a slip on it has one
    // closest given handle whatever check letters the random ids give.
    const otherSentenceChecks = [harbour1?.[2] ?? "", harbour3?.[2] ?? ""];
    const dist2Bigram = (target: string) =>
      SHORT_CITE_BIGRAMS.find(
        (b) =>
          !takenChecks.has(b) &&
          b[0] !== target[0] &&
          b[1] !== target[1] &&
          !(b[0] === target[1] && b[1] === target[0]) &&
          otherSentenceChecks.every(
            (check) =>
              check[0] !== b[0] && check[1] !== b[1] && !(check[0] === b[1] && check[1] === b[0]),
          ),
      ) ?? "zz";

    const harbour2SubCheck = subBigram(harbour2Check);
    const harbour2Dist2Check = dist2Bigram(harbour2Check);
    const typoHandleSub = `[:${harbourNum}.2${harbour2SubCheck}]`;
    const typoHandleDel = `[:${harbourNum}.2${harbour2Check.slice(0, 1)}]`;
    const typoHandleIns = `[:${harbourNum}.2${harbour2Check}z]`;
    const typoHandleDropDot = `[:${harbourNum}2${harbour2Check}]`;
    const typoHandleSep = `[:${harbourNum}-2${harbour2Check}]`;
    const typoHandleDist2 = `[:${harbourNum}.2${harbour2Dist2Check}]`;
    const typoTokenSub = `[cite:${subOne(mintedToken)}]`;
    const typoTokenTranspose = `[cite:${transposeEnd(mintedToken)}]`;
    const typoTokenDel = `[cite:${mintedToken.slice(0, -1)}]`;
    const typoTokenIns = `[cite:${mintedToken}z]`;
    // Flip non-adjacent positions (0 and 2) so "ab"/"ba" prefixes cannot become a distance-1 transposition.
    const typoTokenDist2 = `[cite:${flipChar(mintedToken[0] ?? "a")}${mintedToken[1] ?? "a"}${flipChar(mintedToken[2] ?? "a")}${mintedToken.slice(3)}]`;
    const otherPairingNearHandle = `[:9${secretNum}.1${subBigram(secret1Check)}]`;
    const otherPairingNearToken = `[cite:${subOne(secretToken)}]`;
    const outOfRangeMulti = `[:${harbourNum}.7${harbour2Dist2Check}]`;
    // Use sentence 9 (not 2) so this single-digit out-of-range typo stays distance 1 from Solo's
    // `[:2.1xx]` without colliding with Harbour's `[:1.2xx]` when their check bigrams match (1/422).
    const outOfRangeOne = `[:${soloNum}.9${solo1Check}]`;

    // 1. Multi-paragraph + table propose_changes: paragraph names pinpoint each broken Citation,
    //    allowing a one-shot targeted fix on ¶3 without re-reading the Note.
    const m = await core.createMind({ folderId: folder.id });
    const c = await connectToMind(core, m.id);
    writeMind(c, [note("")]);
    await c.settled();
    const initialRead = await readNamed(agent, m.id);

    const firstWrite = structured<
      Proposed & { citations: { cite: string; check: string; text?: string }[] }
    >(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: initialRead.version,
          changes: [
            {
              paragraph: "¶0+",
              text: [
                "## Harbour Briefing",
                "",
                `North pier handles twelve ferries ${harbourTag1}.`,
                "",
                `South pier closes during severe gales ${typoHandleSub}.`,
                "",
                `East slipway opens early ${outOfRangeMulti}.`,
                "",
                "| Pier | Note |",
                "| --- | --- |",
                `| Beacon | Green flash ${outOfRangeOne} |`,
                `| Cargo | Morning schedule ${typoTokenSub} |`,
              ].join("\n"),
            },
          ],
        },
      }),
    );
    expect(firstWrite.status).toBe("applied");
    expect(firstWrite.found).toBe(1);

    const byCite = new Map(firstWrite.citations.map((item) => [item.cite, item]));
    const subReport = byCite.get(typoHandleSub);
    expect(subReport?.check).toBe("unknown");
    expect(subReport?.text).toContain("In ¶2:");
    expect(subReport?.text).toContain(harbourTag2);
    expect(subReport?.text).toContain(
      "South pier closes whenever gale warnings exceed forty knots.",
    );
    expect(subReport?.text).toContain("Closest given:");

    const rangeMultiReport = byCite.get(outOfRangeMulti);
    expect(rangeMultiReport?.check).toBe("unknown");
    expect(rangeMultiReport?.text).toContain("In ¶3:");
    expect(rangeMultiReport?.text).toContain("1–3");
    expect(rangeMultiReport?.text).not.toContain(harbourTag1);
    expect(rangeMultiReport?.text).not.toContain(harbourTag3);
    expect(rangeMultiReport?.text).toContain("Harbour");

    const rangeOneReport = byCite.get(outOfRangeOne);
    expect(rangeOneReport?.check).toBe("unknown");
    expect(rangeOneReport?.text).toContain(soloTag1);
    expect(rangeOneReport?.text).toContain("Beacon light flashes green every four seconds.");
    expect(rangeOneReport?.text).toContain("Closest given:");
    expect(rangeOneReport?.text).toMatch(/^In ¶\d+:/);

    const tokenSubReport = byCite.get(typoTokenSub);
    expect(tokenSubReport?.check).toBe("unknown");
    expect(tokenSubReport?.text).toContain(mintedTag);
    expect(tokenSubReport?.text).toContain("North pier handles twelve cargo ferries each morning.");
    expect(tokenSubReport?.text).toContain(
      "If this is not the sentence you meant, read that paragraph",
    );
    expect(tokenSubReport?.text).toMatch(/^In ¶\d+:/);

    // Never auto-substituted: only the 1 valid Citation landed on the Note.
    await c.settled();
    const afterFirst = readMind(c).toJSON() as JSONContent;
    const countCitations = (node: JSONContent): number =>
      (node.type === "citation" ? 1 : 0) +
      (node.content ?? []).reduce((sum, child) => sum + countCitations(child), 0);
    expect(countCitations(afterFirst)).toBe(1);

    // Targeted fix on ¶2 ONLY using the version returned by firstWrite (NO read_mind call!).
    const fixedP2 = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: firstWrite.version,
          changes: [
            {
              paragraph: "¶2",
              text: `South pier closes during severe gales ${harbourTag2}.`,
            },
          ],
        },
      }),
    );
    expect(fixedP2.status).toBe("applied");
    expect(fixedP2.found).toBe(1);
    await c.settled();
    expect(countCitations(readMind(c).toJSON() as JSONContent)).toBe(2);

    // 2. All other distance-1 forms (del, ins, drop-dot, wrong-sep, transpose) + distance >= 2 + other pairing isolation.
    const m2 = await core.createMind({ folderId: folder.id });
    const c2 = await connectToMind(core, m2.id);
    writeMind(c2, [note("")]);
    await c2.settled();
    const r2 = await readNamed(agent, m2.id);
    const secondWrite = structured<
      Proposed & { citations: { cite: string; check: string; text?: string }[] }
    >(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m2.id,
          version: r2.version,
          changes: [
            {
              paragraph: "¶0+",
              text: [
                `Del handle ${typoHandleDel}.`,
                `Ins handle ${typoHandleIns}.`,
                `Drop dot ${typoHandleDropDot}.`,
                `Wrong sep ${typoHandleSep}.`,
                `Dist2 handle ${typoHandleDist2}.`,
                `Transpose token ${typoTokenTranspose}.`,
                `Del token ${typoTokenDel}.`,
                `Ins token ${typoTokenIns}.`,
                `Dist2 token ${typoTokenDist2}.`,
                `Other handle ${otherPairingNearHandle}.`,
                `Other token ${otherPairingNearToken}.`,
              ].join("\n\n"),
            },
          ],
        },
      }),
    );
    const byCite2 = new Map(secondWrite.citations.map((item) => [item.cite, item]));
    for (const tag of [typoHandleDel, typoHandleIns, typoHandleDropDot, typoHandleSep]) {
      expect(byCite2.get(tag)?.text, tag).toContain(harbourTag2);
      expect(byCite2.get(tag)?.text, tag).toContain(
        "South pier closes whenever gale warnings exceed forty knots.",
      );
    }
    for (const tag of [typoTokenTranspose, typoTokenDel, typoTokenIns]) {
      expect(byCite2.get(tag)?.text, tag).toContain(mintedTag);
    }
    // Two edits away: not read, but named as the closest given handle (#4131).
    expect(byCite2.get(typoHandleDist2)?.text).toContain(`Closest given: ${harbourTag2}`);
    expect(byCite2.get(typoTokenDist2)?.text).not.toContain(mintedToken);
    expect(byCite2.get(otherPairingNearHandle)?.text).not.toContain(secretTag1);
    expect(byCite2.get(otherPairingNearHandle)?.text).not.toContain("Private merger");
    expect(byCite2.get(otherPairingNearToken)?.text).not.toContain(secretToken);
    expect(byCite2.get(otherPairingNearToken)?.text).not.toContain("Private merger");

    // 3. check_citations also gives near advice on unknown tokens/handles.
    const checked = structured<{ citations: { cite: string; check: string; text?: string }[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: { text: `Draft claim ${typoTokenSub} and ${typoHandleSub}.` },
      }),
    );
    expect(checked.citations.find((each) => each.cite === typoTokenSub)?.text).toContain(mintedTag);
    expect(checked.citations.find((each) => each.cite === typoHandleSub)?.text).toContain(
      harbourTag2,
    );

    // 4. Move Solo.md into the walled Folder: neither exact handle/token nor distance-1 typo may leak it.
    await core.assignDocumentGroup(soloDoc.id, secretFolder.id);
    const walledTypo = `[:${soloNum}.1${subBigram(solo1Check)}]`;
    const workingsTypo = workingsNum ? `[:${workingsNum}.1${subBigram(workings1Check)}]` : "";
    const walledChecked = structured<{
      citations: { cite: string; check: string; text?: string }[];
    }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          text: `Walled near ${walledTypo} and range ${outOfRangeOne}${workingsTypo ? ` and ${workingsTypo}` : ""}.`,
        },
      }),
    );
    for (const item of walledChecked.citations) {
      expect(item.text ?? "").not.toContain(soloTag1);
      expect(item.text ?? "").not.toContain("Beacon light");
      expect(item.text ?? "").not.toContain("Solo");
      expect(item.text ?? "").not.toContain("Internal scratch estimate");
    }

    // 5. Chinese wording (zh-CN): near suggestion, out-of-range, and paragraph prefix.
    await core.updateSettings({ user: { language: "zh-CN" } });
    const mZh = await core.createMind({ folderId: folder.id });
    const cZh = await connectToMind(core, mZh.id);
    writeMind(cZh, [note("")]);
    await cZh.settled();
    const rZh = await readNamed(agent, mZh.id);
    const zhWrite = structured<
      Proposed & { citations: { cite: string; check: string; text?: string }[] }
    >(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mZh.id,
          version: rZh.version,
          changes: [
            {
              paragraph: "¶0+",
              text: `第一段内容。\n\n第二段有错别标识 ${typoHandleSub}。\n\n第三段越界 ${outOfRangeMulti}。`,
            },
          ],
        },
      }),
    );
    const zhSub = zhWrite.citations.find((item) => item.cite === typoHandleSub);
    expect(zhSub?.text).toContain("在 ¶2 中：");
    expect(zhSub?.text).toContain(harbourTag2);
    expect(zhSub?.text).toContain("最接近的是：");
    const zhRange = zhWrite.citations.find((item) => item.cite === outOfRangeMulti);
    expect(zhRange?.text).toContain("在 ¶3 中：");
    expect(zhRange?.text).toContain("共 3 句（编号 1–3）");

    await otherAgent.close();
  }, 120_000);

  // protects=near Citation advice is strictly suppressed when 2+ in-scope candidates are at distance 1, or when the exact token belongs to a walled/unshared Document; fails_when=an ambiguous typo suggests one of two candidates or a walled token leaks a neighbor
  it("suggests no near Citation when two in-scope candidates sit at distance 1, or when the exact token is walled", async () => {
    const inScopeQuote1 = "Cedarbrook berth depth is twelve metres.";
    const inScopeQuote2 = "Redstone berth depth is fourteen metres.";
    const walledQuote = "Confidential reserve is eighty million.";
    const keptByToken = new Map([
      [
        "ab23cd4e",
        {
          token: "ab23cd4e",
          pairingId: "pairing",
          passageId: "p-1",
          documentId: "doc-in",
          documentName: "Port A",
          contentHash: "h1",
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: inScopeQuote1,
        },
      ],
      [
        "ab23cd4f",
        {
          token: "ab23cd4f",
          pairingId: "pairing",
          passageId: "p-2",
          documentId: "doc-in",
          documentName: "Port A",
          contentHash: "h1",
          pageFrom: 2,
          pageTo: 2,
          location: null,
          quote: inScopeQuote2,
        },
      ],
      [
        "ab23cd4g",
        {
          token: "ab23cd4g",
          pairingId: "pairing",
          passageId: "p-wall",
          documentId: "doc-walled",
          documentName: "Secret",
          contentHash: "h2",
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: walledQuote,
        },
      ],
    ]);

    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["doc-in"],
        liveDocuments: () => [
          { id: "doc-in", name: "Port A", contentHash: "h1", folderId: "coast", kind: "markdown" },
          {
            id: "doc-walled",
            name: "Secret",
            contentHash: "h2",
            folderId: "walled",
            kind: "markdown",
          },
        ],
        recheck: (input) => ({
          check: "found",
          checkReason: null,
          contentHash: input.documentId === "doc-in" ? "h1" : "h2",
          passageId: input.quote === inScopeQuote1 ? "p-1" : "p-2",
          pageFrom: input.pageFrom,
          pageTo: input.pageTo,
          location: input.location ?? null,
        }),
        citations: {
          documentsOf: () => new Set(["doc-in"]),
          find: (_pairingId, token) => keptByToken.get(token) ?? null,
          near: (_pairingId, token) =>
            [...keptByToken.values()].filter(
              (each) => each.token !== token && each.token.slice(0, 7) === token.slice(0, 7),
            ),
          mint: () => {
            throw new Error("unused");
          },
        },
      },
    );

    // 2 in-scope candidates (`ab23cd4e` and `ab23cd4f`) at distance 1 from `ab23cd4h`: suggest NEITHER.
    const ambiguous = await access.checkCitations({ text: "Ambiguous [cite:ab23cd4h]." });
    const ambReport = ambiguous.citations[0];
    expect(ambReport?.check).toBe("unknown");
    expect(ambReport?.text).not.toContain("ab23cd4e");
    expect(ambReport?.text).not.toContain("ab23cd4f");
    expect(ambReport?.text).not.toContain("Cedarbrook");

    // Exact walled token `ab23cd4g` even if only 1 in-scope token were near: never suggest anything or leak Secret.
    keptByToken.delete("ab23cd4f");
    const walledExact = await access.checkCitations({ text: "Walled exact [cite:ab23cd4g]." });
    expect(walledExact.citations[0]?.text).not.toContain("ab23cd4e");
    expect(walledExact.citations[0]?.text).not.toContain("Confidential");
    expect(walledExact.citations[0]?.text).not.toContain("Secret");

    // Now with ONLY 1 in-scope candidate (`ab23cd4e`) and `ab23cd4g` walled (excluded): `ab23cd4h` uniquely suggests `ab23cd4e`!
    const unique = await access.checkCitations({ text: "Unique [cite:ab23cd4h]." });
    expect(unique.citations[0]?.text).toContain("[cite:ab23cd4e]");
    expect(unique.citations[0]?.text).toContain(inScopeQuote1);
  });

  // protects=when two in-scope short sentence handles share a check bigram so a mistyped out-of-range handle sits at edit distance 1 from both, near advice is suppressed and out-of-range bounds are reported instead of guessing (#3000); fails_when=the ambiguous handle guesses either candidate
  it("names both instead of guessing when two given short handles sit at distance 1", async () => {
    const harbourText = [
      "North pier handles twelve cargo ferries each morning.",
      "South pier closes whenever gale warnings exceed forty knots.",
      "East slipway opens at dawn for pilot launches.",
    ].join(" ");
    const soloText = "Beacon light flashes green every four seconds.";
    const harbourPassageId = "p-harbour";
    const harbourCheck2 = shortCiteCheck("pairing", harbourPassageId, "h-harbour", 2);
    let soloPassageId = "";
    for (let i = 1; i < 5_000; i += 1) {
      const candidate = `p-solo-${i}`;
      if (shortCiteCheck("pairing", candidate, "h-solo", 1) === harbourCheck2) {
        soloPassageId = candidate;
        break;
      }
    }
    expect(soloPassageId).not.toBe("");

    const passages = [
      {
        seq: 1,
        passageId: harbourPassageId,
        documentId: "doc-harbour",
        documentName: "Harbour",
        documentKind: "markdown" as const,
        contentHash: "h-harbour",
        position: 0,
        windowFrom: 0,
        windowTo: 0,
        text: harbourText,
        pageFrom: null,
        pageTo: null,
        location: null,
        headings: [],
      },
      {
        seq: 2,
        passageId: soloPassageId,
        documentId: "doc-solo",
        documentName: "Solo",
        documentKind: "markdown" as const,
        contentHash: "h-solo",
        position: 0,
        windowFrom: 0,
        windowTo: 0,
        text: soloText,
        pageFrom: null,
        pageTo: null,
        location: null,
        headings: [],
      },
    ];
    const byId = new Map(passages.map((each) => [each.passageId, each]));
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["doc-harbour", "doc-solo"],
        documentsNamed: (ids) =>
          passages
            .filter((each) => ids.includes(each.documentId))
            .map((each) => ({ id: each.documentId, name: each.documentName, kind: "markdown" })),
        liveDocuments: () => [
          {
            id: "doc-harbour",
            name: "Harbour",
            contentHash: "h-harbour",
            folderId: "coast",
            kind: "markdown",
          },
          {
            id: "doc-solo",
            name: "Solo",
            contentHash: "h-solo",
            folderId: "coast",
            kind: "markdown",
          },
        ],
        passage: (id) => byId.get(id) ?? null,
        passagesBetween: (documentId, from, to) =>
          passages.filter(
            (each) =>
              each.documentId === documentId && each.position >= from && each.position <= to,
          ),
        citing: {
          citeQuote: (passageId, quote) => {
            const p = byId.get(passageId);
            if (!p?.text.includes(quote)) return null;
            return {
              passageId: p.passageId,
              documentId: p.documentId,
              documentName: p.documentName,
              contentHash: p.contentHash,
              pageFrom: p.pageFrom,
              pageTo: p.pageTo,
              location: p.location,
              quote,
              check: "found",
              checkReason: null,
            };
          },
          locate: () => null,
        },
        passageCites: createPassageCiteRegistry(),
      },
    );

    const harbourRead = await access.readPassages({ documentId: "doc-harbour", cited: true });
    const soloRead = await access.readPassages({ documentId: "doc-solo", cited: true });
    // As the Tool server does with every result it sends (#4131).
    access.shown?.(JSON.stringify([harbourRead, soloRead]));
    const harbourTag2 = /\[:1\.2[a-z]{2}\]/.exec(harbourRead.passages[0]?.text ?? "")?.[0] ?? "";
    const soloTag1 = /\[:2\.1[a-z]{2}\]/.exec(soloRead.passages[0]?.text ?? "")?.[0] ?? "";
    expect(harbourTag2).toBe(`[:1.2${harbourCheck2}]`);
    expect(soloTag1).toBe(`[:2.1${harbourCheck2}]`);

    // `[:2.2xx]` is edit distance 1 from both `[:1.2xx]` and `[:2.1xx]`: refuse to guess and name both (#4131).
    const ambiguous = await access.checkCitations({ text: `Ambiguous [:2.2${harbourCheck2}].` });
    expect(ambiguous.citations[0]?.check).toBe("unknown");
    const ambiguousText = ambiguous.citations[0]?.text ?? "";
    expect(ambiguousText).toContain(harbourTag2);
    expect(ambiguousText).toContain(soloTag1);

    // `[:2.9xx]` stays uniquely distance 1 from `[:2.1xx]` even with matching check bigrams.
    const unique = await access.checkCitations({ text: `Unique [:2.9${harbourCheck2}].` });
    expect(unique.citations[0]?.text).toContain(soloTag1);
    expect(unique.citations[0]?.text).toContain(soloText);
  });

  // protects=near Citation advice never leaks an unshared Document admitted only via citedOutside on any Tool that prints advice (check_citations, propose_changes, create_mind, save_as_word) with no run grant; fails_when=a typo near an outside-cited token prints the unshared Document's name or quote
  it("never suggests a cited-outside unshared Document on check_citations, propose_changes, create_mind, or save_as_word", async () => {
    const secretQuote = "Private acquisition price is ninety million dollars.";
    const outsideKept = {
      token: "ab23cd4e",
      pairingId: "pairing",
      passageId: "p-secret",
      documentId: "doc-outside",
      documentName: "Secret",
      contentHash: "h-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: secretQuote,
    };
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const createdDoc = new Y.Doc();
    const createdFragment = createdDoc.getXmlFragment(MIND_CONTENT_FIELD);
    let ids = 0;
    const nextId = () => `leak-${++ids}`;
    const noteRow = {
      id: "m-scope",
      title: "",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const createdRow = {
      id: "m-created",
      title: "Draft",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const fragOf = (id: string) => (id === createdRow.id ? createdFragment : fragment);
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
        documentsIn: () => ["doc-in"],
        citedOutside: (documentId) => documentId === "doc-outside",
        citedFiles: () => ["doc-outside"],
        liveDocuments: () => [
          { id: "doc-in", name: "Port A", contentHash: "h1", folderId: "coast", kind: "markdown" },
          {
            id: "doc-outside",
            name: "Secret",
            contentHash: "h-secret",
            folderId: null,
            kind: "markdown",
          },
        ],
        recheck: () => ({
          check: "found",
          checkReason: null,
          contentHash: "h-secret",
          passageId: "p-secret",
          pageFrom: 1,
          pageTo: 1,
          location: null,
        }),
        citations: {
          documentsOf: () => new Set(["doc-outside"]),
          find: (_pairingId, token) => (token === outsideKept.token ? outsideKept : null),
          near: (_pairingId, token) =>
            token === "ab23cd4f" || token === "ab23cd4" ? [outsideKept] : [],
          mint: () => {
            throw new Error("unused");
          },
        },
        minds: () => [noteRow, createdRow],
        mindBlocks: (id, look) => look(fragOf(id)),
        editMind: (id, change) => change(fragOf(id)),
        editOwnMind: (id, change) => ({ value: change(fragOf(id)), step: nextId() }),
        createMind: () => createdRow,
        newId: nextId,
        wordFile: async () => ({
          kind: "made",
          data: new Uint8Array([1, 2, 3]),
          fileName: "Draft.docx",
          unreached: () => null,
        }),
        saveWordFile: async () => ({
          kind: "saved",
          file: { path: "/output/Draft.docx", name: "Draft.docx" },
        }),
        handOver: async () => ({
          file: {
            id: "word-1",
            pairingId: "pairing",
            agent: "Codex",
            title: "Draft",
            kind: "docx",
            folderId: "coast",
            documentId: null,
            version: 1,
            createdAt: "2026-11-01T09:00:00.000Z",
            updatedAt: "2026-11-01T09:00:00.000Z",
          },
          version: 1,
          mindId: null,
          unread: null,
          undo: async () => undefined,
          settle: () => undefined,
        }),
      },
    );

    const assertNoSecretLeak = (
      label: string,
      reports: readonly { cite: string; check: string; text?: string }[],
      expectedCites: readonly string[] = ["[cite:ab23cd4f]"],
    ) => {
      for (const expected of expectedCites) {
        const report = reports.find((each) => each.cite === expected);
        expect(report?.check, `${label} ${expected}`).toBe("unknown");
        expect(report?.text ?? "", `${label} ${expected}`).not.toContain("ab23cd4e");
        expect(report?.text ?? "", `${label} ${expected}`).not.toContain("Secret");
        expect(report?.text ?? "", `${label} ${expected}`).not.toContain("Private acquisition");
      }
    };

    const checked = await access.checkCitations({ text: "Claim [cite:ab23cd4f]." });
    assertNoSecretLeak("check_citations", checked.citations);

    const initialRead = await access.readMind({ mindId: noteRow.id, named: true });
    const proposed = await access.proposeChanges({
      mindId: noteRow.id,
      version: initialRead.version ?? "",
      changes: [{ paragraph: "¶0+", text: "Claim [cite:ab23cd4f] and [cite:ab23cd4]." }],
    });
    assertNoSecretLeak("propose_changes", proposed.citations, [
      "[cite:ab23cd4f]",
      "[cite:ab23cd4]",
    ]);

    const created = await access.createMind({
      title: "Draft",
      markdown: "Claim [cite:ab23cd4f] and [cite:ab23cd4].",
      folderId: "coast",
    });
    assertNoSecretLeak("create_mind", created.citations, ["[cite:ab23cd4f]", "[cite:ab23cd4]"]);

    const savedWord = await access.saveAsWord({
      title: "Draft",
      markdown: "Claim [cite:ab23cd4f] and [cite:ab23cd4].",
      folderId: "coast",
    });
    assertNoSecretLeak("save_as_word", savedWord.citations, ["[cite:ab23cd4f]", "[cite:ab23cd4]"]);

    // Also verify post-wait revocation on save_as_word: a Document that WAS in scope during
    // draftBlocks (so Citation advice suggested it) is redacted before kept() returns if revoked
    // during handOver/saveWordFile.
    let scopeNow = ["doc-revoked"];
    const revokedKept = {
      token: "cd45ef6a",
      pairingId: "pairing",
      passageId: "p-revoked",
      documentId: "doc-revoked",
      documentName: "Confidential Brief",
      contentHash: "h-revoked",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Confidential brief salary is four hundred thousand.",
    };
    const revokeAccess = accessAnswering(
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
        documentsIn: () => scopeNow,
        liveDocuments: () => [
          {
            id: "doc-revoked",
            name: "Confidential Brief",
            contentHash: "h-revoked",
            folderId: "coast",
            kind: "markdown",
          },
        ],
        recheck: () => ({
          check: "found",
          checkReason: null,
          contentHash: "h-revoked",
          passageId: "p-revoked",
          pageFrom: 1,
          pageTo: 1,
          location: null,
        }),
        citations: {
          documentsOf: () => new Set(["doc-revoked"]),
          find: (_pairingId, token) => (token === revokedKept.token ? revokedKept : null),
          near: (_pairingId, token) => (token === "cd45ef6b" ? [revokedKept] : []),
          mint: () => {
            throw new Error("unused");
          },
        },
        wordFile: async () => ({
          kind: "made",
          data: new Uint8Array([1, 2, 3]),
          fileName: "Revoked.docx",
          unreached: () => null,
        }),
        saveWordFile: async () => {
          scopeNow = [];
          return {
            kind: "saved",
            file: { path: "/output/Revoked.docx", name: "Revoked.docx" },
          };
        },
        handOver: async () => ({
          file: {
            id: "word-2",
            pairingId: "pairing",
            agent: "Codex",
            title: "Revoked",
            kind: "docx",
            folderId: "coast",
            documentId: null,
            version: 1,
            createdAt: "2026-11-01T09:00:00.000Z",
            updatedAt: "2026-11-01T09:00:00.000Z",
          },
          version: 1,
          mindId: null,
          unread: null,
          undo: async () => undefined,
          settle: () => undefined,
        }),
      },
    );
    const revokedWord = await revokeAccess.saveAsWord({
      title: "Revoked",
      markdown: "Claim [cite:cd45ef6b].",
      folderId: "coast",
    });
    const revokedReport = revokedWord.citations.find((each) => each.cite === "[cite:cd45ef6b]");
    expect(revokedReport?.check).toBe("unknown");
    expect(revokedReport?.text ?? "").not.toContain("cd45ef6a");
    expect(revokedReport?.text ?? "").not.toContain("Confidential Brief");
    expect(revokedReport?.text ?? "").not.toContain("four hundred thousand");

    doc.destroy();
    createdDoc.destroy();
  });

  // protects=save_as_word computes Citation advice once after saveWordFile completes against live scope and records only what it actually discloses; fails_when=scope growing during saveWordFile still emits a stale single suggestion, computes advice twice, or misreports disclosed Document ids
  it("computes save_as_word Citation advice once after saveWordFile against live scope when scope grows during the save", async () => {
    const quoteA = "Cedarbrook berth depth is twelve metres.";
    const quoteB = "Redstone berth depth is fourteen metres.";
    const keptA = {
      token: "ab23cd4e",
      pairingId: "pairing",
      passageId: "p-a",
      documentId: "doc-a",
      documentName: "Port A",
      contentHash: "h-a",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: quoteA,
    };
    const keptB = {
      token: "ab23cd4f",
      pairingId: "pairing",
      passageId: "p-b",
      documentId: "doc-b",
      documentName: "Port B",
      contentHash: "h-b",
      pageFrom: 2,
      pageTo: 2,
      location: null,
      quote: quoteB,
    };

    const runGrowCase = async (initialScope: string[], afterSaveScope: string[]) => {
      let scopeNow = [...initialScope];
      let savedReached = false;
      const nearCalls: boolean[] = [];
      const sessions = createConversationSessions();
      sessions.begin("conv-save", false);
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
          documentsIn: () => scopeNow,
          liveDocuments: () => [
            {
              id: "doc-a",
              name: "Port A",
              contentHash: "h-a",
              folderId: "coast",
              kind: "markdown",
            },
            {
              id: "doc-b",
              name: "Port B",
              contentHash: "h-b",
              folderId: "coast",
              kind: "markdown",
            },
          ],
          recheck: (input) => ({
            check: "found",
            checkReason: null,
            contentHash: input.documentId === "doc-a" ? "h-a" : "h-b",
            passageId: input.documentId === "doc-a" ? "p-a" : "p-b",
            pageFrom: input.pageFrom,
            pageTo: input.pageTo,
            location: null,
          }),
          citations: {
            documentsOf: () => new Set(["doc-a", "doc-b"]),
            find: (_pairingId, token) =>
              token === keptA.token ? keptA : token === keptB.token ? keptB : null,
            near: (_pairingId, token) => {
              nearCalls.push(savedReached);
              return token === "ab23cd4h" ? [keptA, keptB] : [];
            },
            mint: () => {
              throw new Error("unused");
            },
          },
          wordFile: async () => ({
            kind: "made",
            data: new Uint8Array([1, 2, 3]),
            fileName: "Grow.docx",
            unreached: () => null,
          }),
          saveWordFile: async () => {
            scopeNow = [...afterSaveScope];
            savedReached = true;
            return {
              kind: "saved",
              file: { path: "/output/Grow.docx", name: "Grow.docx" },
            };
          },
          handOver: async () => ({
            file: {
              id: "word-grow",
              pairingId: "pairing",
              agent: "Codex",
              title: "Grow",
              kind: "docx",
              folderId: "coast",
              documentId: null,
              version: 1,
              createdAt: "2026-11-01T09:00:00.000Z",
              updatedAt: "2026-11-01T09:00:00.000Z",
            },
            version: 1,
            mindId: null,
            unread: null,
            undo: async () => undefined,
            settle: () => undefined,
          }),
        },
        {
          kind: "conversation",
          tools: ["save_as_word"],
          front: { mindId: "mind-1", selection: null, words: "save", folder: "/conv" },
          noteDocumentsRead: (ids) => sessions.noteRead("conv-save", ids),
          markReadsUnknown: () => sessions.markUnknown("conv-save"),
          sessionReads: () => sessions.reads("conv-save"),
        },
      );
      const saved = await access.saveAsWord({
        title: "Grow",
        markdown: "Claim [cite:ab23cd4h].",
        folderId: "coast",
      });
      return {
        report: saved.citations.find((each) => each.cite === "[cite:ab23cd4h]"),
        nearCalls,
        reads: sessions.reads("conv-save"),
      };
    };

    // 1. Scope grows from 1 candidate (`doc-a`) to 2 candidates (`doc-a`, `doc-b`) during saveWordFile:
    //    advice is computed once after save, sees 2 candidates, suggests NEITHER, and discloses NEITHER.
    const grewToTwo = await runGrowCase(["doc-a"], ["doc-a", "doc-b"]);
    expect(grewToTwo.nearCalls).toEqual([true]);
    expect(grewToTwo.report?.check).toBe("unknown");
    expect(grewToTwo.report?.text ?? "").not.toContain("ab23cd4e");
    expect(grewToTwo.report?.text ?? "").not.toContain("ab23cd4f");
    expect(grewToTwo.report?.text ?? "").not.toContain("Port A");
    expect(grewToTwo.report?.text ?? "").not.toContain("Port B");
    expect(grewToTwo.reads).toEqual([]);

    // 2. Scope grows from 0 candidates to 1 candidate (`doc-a`) during saveWordFile:
    //    advice is computed once after save, uniquely suggests `doc-a`, and discloses `doc-a`.
    const grewToOne = await runGrowCase([], ["doc-a"]);
    expect(grewToOne.nearCalls).toEqual([true]);
    expect(grewToOne.report?.text).toContain("[cite:ab23cd4e]");
    expect(grewToOne.report?.text).toContain(quoteA);
    expect(grewToOne.reads).toEqual(["doc-a"]);

    // 3. Out-of-range handle (`k3x9a2.2` on 1-sentence Solo.md): near handle `k3x9a3.2` (Harbour.md)
    //    becomes shared during saveWordFile -> collapses from single suggestion to out-of-range without
    //    naming either candidate, disclosing only `doc-solo`.
    const soloQuote = "Beacon light flashes green every four seconds.";
    const multiText =
      "North pier handles twelve cargo ferries each morning. South pier closes whenever gale warnings exceed forty knots.";
    const passages = new Map([
      [
        "p-solo",
        {
          passageId: "p-solo",
          documentId: "doc-solo",
          documentName: "Solo.md",
          documentKind: "markdown" as const,
          contentHash: "h-solo",
          position: 0,
          seq: 1,
          pageFrom: 1,
          pageTo: 1,
          windowFrom: 0,
          windowTo: 0,
          location: null,
          text: soloQuote,
        },
      ],
      [
        "p-multi",
        {
          passageId: "p-multi",
          documentId: "doc-multi",
          documentName: "Harbour.md",
          documentKind: "markdown" as const,
          contentHash: "h-multi",
          position: 0,
          seq: 2,
          pageFrom: 2,
          pageTo: 2,
          windowFrom: 0,
          windowTo: 0,
          location: null,
          text: multiText,
        },
      ],
    ]);
    const db = openDatabase(":memory:");
    migrate(db);
    let seq = 0;
    const seed = (handle: string, passageId: string) => {
      const p = passages.get(passageId);
      if (!p) throw new Error("Expected passage.");
      const spans = citeSpansOf(p.text);
      db.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `wg-${++seq}`,
          "pairing",
          handle,
          p.passageId,
          p.contentHash,
          passageTextHash(p.text, spans),
          p.documentId,
          0n,
          null,
          BigInt(seq),
          "2026-11-01T09:00:00.000Z",
          "2026-11-01T09:00:00.000Z",
        ],
      );
    };
    seed("k3x9a2", "p-solo");
    seed("k3x9a3", "p-multi");
    const passageCites = createPassageCiteRegistry({
      storage: { db, now: () => "2026-11-01T09:00:00.000Z", newId: () => `wgi-${++seq}` },
    });
    const handleSessions = createConversationSessions();
    handleSessions.begin("conv-handle", false);
    let handleScope = ["doc-solo"];
    try {
      const handleAccess = accessAnswering(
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
          documentsIn: () => handleScope,
          liveDocuments: () => [
            {
              id: "doc-solo",
              name: "Solo.md",
              contentHash: "h-solo",
              folderId: "coast",
              kind: "markdown",
            },
            {
              id: "doc-multi",
              name: "Harbour.md",
              contentHash: "h-multi",
              folderId: "coast",
              kind: "markdown",
            },
          ],
          passage: (id) => passages.get(id) ?? null,
          passagesBetween: (docId) =>
            [...passages.values()].filter((each) => each.documentId === docId),
          passageCites,
          citing: {
            citeQuote: (passageId, quote) => {
              const p = passages.get(passageId);
              if (!p?.text.includes(quote)) return null;
              return {
                passageId: p.passageId,
                documentId: p.documentId,
                documentName: p.documentName,
                contentHash: p.contentHash,
                pageFrom: p.pageFrom,
                pageTo: p.pageTo,
                location: p.location,
                quote,
                check: "found",
                checkReason: null,
              };
            },
            locate: () => null,
          },
          wordFile: async () => ({
            kind: "made",
            data: new Uint8Array([1, 2, 3]),
            fileName: "HandleGrow.docx",
            unreached: () => null,
          }),
          saveWordFile: async () => {
            handleScope = ["doc-solo", "doc-multi"];
            return {
              kind: "saved",
              file: { path: "/output/HandleGrow.docx", name: "HandleGrow.docx" },
            };
          },
          handOver: async () => ({
            file: {
              id: "word-handle",
              pairingId: "pairing",
              agent: "Codex",
              title: "HandleGrow",
              kind: "docx",
              folderId: "coast",
              documentId: null,
              version: 1,
              createdAt: "2026-11-01T09:00:00.000Z",
              updatedAt: "2026-11-01T09:00:00.000Z",
            },
            version: 1,
            mindId: null,
            unread: null,
            undo: async () => undefined,
            settle: () => undefined,
          }),
        },
        {
          kind: "conversation",
          tools: ["save_as_word"],
          front: { mindId: "mind-1", selection: null, words: "save", folder: "/conv" },
          noteDocumentsRead: (ids) => handleSessions.noteRead("conv-handle", ids),
          markReadsUnknown: () => handleSessions.markUnknown("conv-handle"),
          sessionReads: () => handleSessions.reads("conv-handle"),
        },
      );
      const savedHandle = await handleAccess.saveAsWord({
        title: "HandleGrow",
        markdown: "Beacon [cite:k3x9a2.2].",
        folderId: "coast",
      });
      const report = savedHandle.citations.find((each) => each.cite === "[cite:k3x9a2.2]");
      expect(report?.check).toBe("unknown");
      expect(report?.text).toContain("only 1 sentence");
      expect(report?.text ?? "").not.toContain("[cite:k3x9a2.1]");
      expect(report?.text ?? "").not.toContain("[cite:k3x9a3.2]");
      expect(report?.text ?? "").not.toContain(soloQuote);
      expect(handleSessions.reads("conv-handle")).toEqual(["doc-solo"]);
    } finally {
      db.close();
    }
  });

  // protects=out-of-range sentence handles apply the same unique distance-1 candidate rule across both own sentences and near handles: suggest only when exactly 1 in-scope candidate matches (with its quote and read-again fallback), otherwise state the range without naming a candidate; fails_when=a one-sentence handle suggests [cite:h.1] without its quote, ignores a colliding near handle h'.2, or suggests on distance >= 2
  it("gives only out-of-range advice for sentence handles this connection was never given", async () => {
    const soloQuote = "Beacon light flashes green every four seconds.";
    const multiS1 = "North pier handles twelve cargo ferries each morning.";
    const multiS2 = "South pier closes whenever gale warnings exceed forty knots.";
    const multiS3 = "East slipway opens at dawn for pilot launches.";
    const longSentences = Array.from(
      { length: 25 },
      (_, idx) => `Berth report entry number ${idx + 1} recorded steady tidal clearance.`,
    );
    const passagesById = new Map([
      [
        "p-solo",
        {
          passageId: "p-solo",
          documentId: "doc-solo",
          documentName: "Solo.md",
          documentKind: "markdown" as const,
          contentHash: "h-solo",
          position: 0,
          seq: 1,
          pageFrom: 1,
          pageTo: 1,
          windowFrom: 0,
          windowTo: 0,
          location: null,
          text: soloQuote,
        },
      ],
      [
        "p-multi",
        {
          passageId: "p-multi",
          documentId: "doc-multi",
          documentName: "Harbour.md",
          documentKind: "markdown" as const,
          contentHash: "h-multi",
          position: 0,
          seq: 2,
          pageFrom: 2,
          pageTo: 2,
          windowFrom: 0,
          windowTo: 0,
          location: null,
          text: `${multiS1} ${multiS2} ${multiS3}`,
        },
      ],
      [
        "p-long",
        {
          passageId: "p-long",
          documentId: "doc-long",
          documentName: "Long.md",
          documentKind: "markdown" as const,
          contentHash: "h-long",
          position: 0,
          seq: 3,
          pageFrom: 3,
          pageTo: 3,
          windowFrom: 0,
          windowTo: 0,
          location: null,
          text: longSentences.join(" "),
        },
      ],
    ]);
    let inScopeIds = ["doc-solo"];
    const db = openDatabase(":memory:");
    migrate(db);
    let seq = 0;
    const seedHandle = (
      handle: string,
      passage: { passageId: string; documentId: string; contentHash: string; text: string },
    ) => {
      const spans = citeSpansOf(passage.text);
      const hash = passageTextHash(passage.text, spans);
      db.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `h-${++seq}`,
          "pairing",
          handle,
          passage.passageId,
          passage.contentHash,
          hash,
          passage.documentId,
          0n,
          null,
          BigInt(seq),
          "2026-11-01T09:00:00.000Z",
          "2026-11-01T09:00:00.000Z",
        ],
      );
    };
    const soloHandle = "k3x9a2";
    const multiHandle = "k3x9a3";
    const longHandle = "k3x9a4";
    const soloPassage = passagesById.get("p-solo");
    const multiPassage = passagesById.get("p-multi");
    const longPassage = passagesById.get("p-long");
    if (!soloPassage || !multiPassage || !longPassage) throw new Error("Expected test passages.");
    seedHandle(soloHandle, soloPassage);
    seedHandle(multiHandle, multiPassage);
    seedHandle(longHandle, longPassage);

    const passageCites = createPassageCiteRegistry({
      storage: { db, now: () => "2026-11-01T09:00:00.000Z", newId: () => `id-${++seq}` },
    });
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const noteRow = {
      id: "m-oor",
      title: "",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };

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
        documentsIn: () => inScopeIds,
        liveDocuments: () => [
          {
            id: "doc-solo",
            name: "Solo.md",
            contentHash: "h-solo",
            folderId: "coast",
            kind: "markdown",
          },
          {
            id: "doc-multi",
            name: "Harbour.md",
            contentHash: "h-multi",
            folderId: "coast",
            kind: "markdown",
          },
          {
            id: "doc-long",
            name: "Long.md",
            contentHash: "h-long",
            folderId: "coast",
            kind: "markdown",
          },
        ],
        passage: (id) => passagesById.get(id) ?? null,
        passagesBetween: (docId) =>
          [...passagesById.values()].filter((each) => each.documentId === docId),
        passageCites,
        minds: () => [noteRow],
        mindBlocks: (_id, look) => look(fragment),
        editMind: (_id, change) => change(fragment),
        editOwnMind: (_id, change) => ({ value: change(fragment), step: `step-${++seq}` }),
        newId: () => `oor-${++seq}`,
        citing: {
          citeQuote: (passageId, quote) => {
            const p = passagesById.get(passageId);
            if (!p?.text.includes(quote)) return null;
            return {
              passageId: p.passageId,
              documentId: p.documentId,
              documentName: p.documentName,
              contentHash: p.contentHash,
              pageFrom: p.pageFrom,
              pageTo: p.pageTo,
              location: p.location,
              quote,
              check: "found",
              checkReason: null,
            };
          },
          locate: () => null,
        },
      },
    );

    try {
      // The handles were given in an earlier session, never in this connection, so no sentence of
      // theirs is named, even one edit away (#4131); only the Passage's range is.
      // Case 1: Only Solo.md (1 sentence) in scope — [cite:solo.2] is one edit from [cite:solo.1].
      const uniqueOne = await access.checkCitations({ text: `Beacon [cite:${soloHandle}.2].` });
      expect(uniqueOne.citations[0]?.text).toContain("only 1 sentence");
      expect(uniqueOne.citations[0]?.text).not.toContain(`[cite:${soloHandle}.1]`);
      expect(uniqueOne.citations[0]?.text).not.toContain(soloQuote);
      expect(uniqueOne.citations[0]?.text).not.toContain(multiHandle);
      expect(uniqueOne.citations[0]?.text).not.toContain("Harbour");

      const initialRead = await access.readMind({ mindId: noteRow.id, named: true });
      const proposedUnique = await access.proposeChanges({
        mindId: noteRow.id,
        version: initialRead.version ?? "",
        changes: [{ paragraph: "¶0+", text: `Beacon [cite:${soloHandle}.2].` }],
      });
      expect(proposedUnique.citations[0]?.text).toContain("only 1 sentence");
      expect(proposedUnique.citations[0]?.text).not.toContain(`[cite:${soloHandle}.1]`);

      // Case 2: Solo.md (1 sentence) alone with distance >= 2 index ([cite:solo.25]) -> 0 distance-1 candidates
      //         -> out-of-range WITHOUT naming [cite:solo.1]!
      const farOne = await access.checkCitations({ text: `Far [cite:${soloHandle}.25].` });
      expect(farOne.citations[0]?.text).toContain("only 1 sentence");
      expect(farOne.citations[0]?.text).not.toContain(`[cite:${soloHandle}.1]`);
      expect(farOne.citations[0]?.text).not.toContain(soloQuote);

      // Case 3: Solo.md (1 sentence) + near in-scope Multi.md (3 sentences, 1 edit away) -> [cite:solo.2] has
      //         TWO distance-1 candidates (`solo.1` and `multi.2`): MUST NOT suggest either one!
      inScopeIds = ["doc-solo", "doc-multi"];
      const collided = await access.checkCitations({ text: `Collided [cite:${soloHandle}.2].` });
      expect(collided.citations[0]?.text).toContain("only 1 sentence");
      expect(collided.citations[0]?.text).not.toContain(`[cite:${soloHandle}.1]`);
      expect(collided.citations[0]?.text).not.toContain(`[cite:${multiHandle}.2]`);
      expect(collided.citations[0]?.text).not.toContain(soloQuote);
      expect(collided.citations[0]?.text).not.toContain(multiS2);

      // Case 4: Multi.md (3 sentences) with [cite:multi.5] -> distance 1 from 1, 2, 3 (multiple candidates)
      //         -> out-of-range WITHOUT naming any [cite:...] candidate!
      const multiAmbig = await access.checkCitations({ text: `Multi [cite:${multiHandle}.5].` });
      expect(multiAmbig.citations[0]?.text).toContain("1–3");
      expect(multiAmbig.citations[0]?.text).not.toContain(`[cite:${multiHandle}.1]`);
      expect(multiAmbig.citations[0]?.text).not.toContain(`[cite:${multiHandle}.3]`);

      // Case 5: Multi.md (3 sentences) with [cite:multi.30] -> only sentence 3 is distance 1 ("3" vs "30").
      const multiUnique = await access.checkCitations({
        text: `Unique3 [cite:${multiHandle}.30].`,
      });
      expect(multiUnique.citations[0]?.text).toContain("1–3");
      expect(multiUnique.citations[0]?.text).not.toContain(`[cite:${multiHandle}.3]`);
      expect(multiUnique.citations[0]?.text).not.toContain(multiS3);

      // Case 6: Long.md (25 sentences, 1 edit from soloHandle) in scope: [cite:solo.25] is one edit from long.25.
      inScopeIds = ["doc-solo", "doc-multi", "doc-long"];
      const crossNear = await access.checkCitations({ text: `Cross [cite:${soloHandle}.25].` });
      expect(crossNear.citations[0]?.text).toContain("only 1 sentence");
      expect(crossNear.citations[0]?.text).not.toContain(`[cite:${longHandle}.25]`);
      expect(crossNear.citations[0]?.text).not.toContain(longSentences[24] ?? "");
    } finally {
      doc.destroy();
      db.close();
    }
  });

  // protects=code blocks (with language, blank lines, and literal ¶), display formulas, and horizontal rules take ¶N names in named reads (both top-level and inside quotes/lists), stay whole across ranged reads and paging, can be rewritten, added after, or removed cleanly, and invalidate stale versions when edited by the User; fails_when=a code block, formula, or rule takes no name, splits at blank lines in from/to paging, cannot be edited/removed, or leaves an empty blockquote behind
  it("names code blocks, display formulas, and horizontal rules so the AI can read, page, rewrite, add after, and remove them", async () => {
    const { core, agent, folder } = await setup();
    const m = await core.createMind({ folderId: folder.id });
    const c = await connectToMind(core, m.id);
    writeMind(c, [heading(1, "Technical Spec"), note("")]);
    await c.settled();
    const initial = await readNamed(agent, m.id);

    const wrote = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: initial.version,
          changes: [
            {
              paragraph: "¶0+",
              text: [
                "Lead paragraph.",
                "",
                "```ts",
                'const marker = "¶2";',
                "",
                "export const rate = 1.25;",
                "```",
                "",
                "$$",
                "a^2 + b^2 = c^2 \\\\",
                "E = mc^2",
                "$$",
                "",
                "---",
                "",
                "> ```py",
                "> print('in quote')",
                "> ```",
                "",
                "- List lead.",
                "",
                "  ```sh",
                "  echo ok",
                "  ```",
                "",
                "Closing paragraph.",
              ].join("\n"),
            },
          ],
        },
      }),
    );
    expect(wrote.status).toBe("applied");

    // 1. Named read gives every codeBlock, blockMath, and horizontalRule its own ¶N name.
    const named = await readNamed(agent, m.id);
    expect(named.markdown).toContain("¶0 # Technical Spec");
    expect(named.markdown).toContain("¶1 Lead paragraph.");
    expect(named.markdown).toContain(
      '¶2 ```typescript\nconst marker = "\\¶2";\n\nexport const rate = 1.25;\n```',
    );
    expect(named.markdown).toContain("¶3 $$\na^2 + b^2 = c^2 \\\\\nE = mc^2\n$$");
    expect(named.markdown).toContain("¶4 ---");
    expect(named.markdown).toContain("¶5 ```python\nprint('in quote')\n```");
    expect(named.markdown).toContain("¶6 - List lead.");
    expect(named.markdown).toContain("¶7 ```bash\necho ok\n```");
    expect(named.markdown).toContain("¶8 Closing paragraph.");

    // 2. Ranged reads across multi-blank-line codeBlock and multi-line blockMath keep each as ONE unit.
    const onlyCode = await readNamed(agent, m.id, { from: "¶2", to: "¶2" });
    expect(onlyCode.markdown).toBe(
      '¶2 ```typescript\nconst marker = "\\¶2";\n\nexport const rate = 1.25;\n```',
    );
    expect(onlyCode.nextFrom).toBeUndefined();

    const onlyMath = await readNamed(agent, m.id, { from: "¶3", to: "¶3" });
    expect(onlyMath.markdown).toBe("¶3 $$\na^2 + b^2 = c^2 \\\\\nE = mc^2\n$$");

    const codeThroughRule = await readNamed(agent, m.id, { from: "¶2", to: "¶4" });
    expect(codeThroughRule.markdown).toContain("export const rate = 1.25;");
    expect(codeThroughRule.markdown).toContain("E = mc^2");
    expect(codeThroughRule.markdown).toContain("¶4 ---");
    expect(codeThroughRule.markdown).not.toContain("¶5");

    // 3. Rewrite codeBlock (changing language + keeping unescaped ¶2!), blockMath, nested codeBlock,
    //    and add after horizontalRule (¶4+).
    const updated = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: named.version,
          changes: [
            {
              paragraph: "¶2",
              text: '```js\nconst marker = "\\¶2";\nexport const rate = 2.5;\n```',
            },
            { paragraph: "¶3", text: "$$\nF = ma\n$$" },
            { paragraph: "¶4+", text: "Added right after the rule." },
            { paragraph: "¶7", text: "```bash\necho updated\n```" },
          ],
        },
      }),
    );
    expect(updated.status).toBe("applied");

    await c.settled();
    const afterUpdate = readMind(c).toJSON() as JSONContent;
    const codeNode = afterUpdate.content?.find((n) => n.type === "codeBlock");
    expect(codeNode?.attrs?.language).toBe("javascript");
    expect(codeNode?.content?.[0]?.text).toBe('const marker = "¶2";\nexport const rate = 2.5;');
    const mathNode = afterUpdate.content?.find((n) => n.type === "blockMath");
    expect(mathNode?.attrs?.latex).toBe("F = ma");

    const reread = await readNamed(agent, m.id);
    expect(reread.markdown).toContain(
      '¶2 ```javascript\nconst marker = "\\¶2";\nexport const rate = 2.5;\n```',
    );
    expect(reread.markdown).toContain("¶3 $$\nF = ma\n$$");
    expect(reread.markdown).toContain("¶4 ---");
    expect(reread.markdown).toContain("¶5 Added right after the rule.");
    expect(reread.markdown).toContain("¶6 ```python\nprint('in quote')\n```");
    expect(reread.markdown).toContain("¶7 - List lead.");
    expect(reread.markdown).toContain("¶8 ```bash\necho updated\n```");
    expect(reread.markdown).toContain("¶9 Closing paragraph.");

    // 4. Stale version is refused if the User edits the code block directly.
    const staleVersion = reread.version ?? "";
    const editedDoc: JSONContent = {
      ...afterUpdate,
      content: (afterUpdate.content ?? []).map((n) =>
        n.type === "codeBlock" ? { ...n, content: [{ type: "text", text: "userEdit();" }] } : n,
      ),
    };
    writeMind(c, editedDoc.content ?? []);
    await c.settled();
    const conflict = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: staleVersion,
          changes: [{ paragraph: "¶2", text: "```js\noverwritten();\n```" }],
        },
      }),
    );
    expect(conflict).toBeTruthy();

    // 5. Remove codeBlock (¶2), blockMath (¶3), horizontalRule (¶4), sole codeBlock inside blockquote (¶6),
    //    and nested codeBlock inside listItem (¶8) while keeping the listItem's paragraph (¶7)!
    const freshRead = await readNamed(agent, m.id);
    const removedAll = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: m.id,
          version: freshRead.version,
          changes: [
            { paragraph: "¶2", remove: true },
            { paragraph: "¶3", remove: true },
            { paragraph: "¶4", remove: true },
            { paragraph: "¶6", remove: true },
            { paragraph: "¶8", remove: true },
          ],
        },
      }),
    );
    expect(removedAll.status).toBe("applied");

    await c.settled();
    const finalDoc = readMind(c).toJSON() as JSONContent;
    const finalTypes = (finalDoc.content ?? [])
      .filter(
        (n) =>
          !(
            n.type === "paragraph" &&
            (n.content ?? []).every((child) => (child.text ?? "").trim() === "")
          ),
      )
      .map((n) => n.type);
    expect(finalTypes).toEqual(["heading", "paragraph", "paragraph", "bulletList", "paragraph"]);
    const finalRead = await readNamed(agent, m.id);
    expect(finalRead.markdown).toContain("¶1 Lead paragraph.");
    expect(finalRead.markdown).toContain("¶2 Added right after the rule.");
    expect(finalRead.markdown).toContain("¶3 - List lead.");
    expect(finalRead.markdown).toContain("¶4 Closing paragraph.");
    expect(finalRead.markdown).not.toContain("```");
    expect(finalRead.markdown).not.toContain("$$");
    expect(finalRead.markdown).not.toContain("---");

    // 6. Ranged reads keep a 4-backtick codeBlock (holding inner ``` + blank line) and a blockMath
    //    holding an internal blank line whole as single ¶N units.
    const mEdge = await core.createMind({ folderId: folder.id });
    const cEdge = await connectToMind(core, mEdge.id);
    writeMind(cEdge, [
      {
        type: "codeBlock",
        attrs: { id: "edge-code-1", language: "markdown" },
        content: [{ type: "text", text: "```js\nhi()\n```\n\nmore()" }],
      },
      { type: "blockMath", attrs: { id: "edge-math-1", latex: "x = 1\n\ny = 2" } },
      note("Tail."),
    ]);
    await cEdge.settled();
    const edgeCode = await readNamed(agent, mEdge.id, { from: "¶1", to: "¶1" });
    expect(edgeCode.markdown).toBe("¶1 ````markdown\n```js\nhi()\n```\n\nmore()\n````");
    const edgeMath = await readNamed(agent, mEdge.id, { from: "¶2", to: "¶2" });
    expect(edgeMath.markdown).toBe("¶2 $$\nx = 1\n\ny = 2\n$$");
    const edgeTail = await readNamed(agent, mEdge.id, { from: "¶3", to: "¶3" });
    expect(edgeTail.markdown).toBe("¶3 Tail.");
  }, 120_000);

  // protects=writing into an untitled or titled empty Note lands directly with ¶0+ without read_mind or version and chains into follow-up calls; fails_when=first write into an empty Note still requires a prior read_mind or breaks chaining
  it("writes directly into untitled and titled empty Notes without reading first and chains cleanly", async () => {
    const { core, folder, agent } = await setup();

    // 1. Untitled empty Note ([heading(""), note("")]): omit version, land with ¶0+, then chain with ¶+ and rewrite ¶0.
    const untitled = await core.createMind({ folderId: folder.id });
    const untitledClient = await connectToMind(core, untitled.id);
    writeMind(untitledClient, [heading(1, ""), note("")]);
    await untitledClient.settled();

    const first = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: untitled.id,
          changes: [{ paragraph: "¶0+", text: "# Coast Brief\n\nOpening paragraph." }],
        },
      }),
    );
    expect(first.status).toBe("applied");
    expect(first.version).toBeTruthy();
    expect(first.wrote).toBe("¶0 to ¶1");
    expect(first.lastParagraph).toBe("¶1");

    const chained = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: untitled.id,
          version: first.version,
          changes: [{ paragraph: "¶+", text: "Second paragraph." }],
        },
      }),
    );
    expect(chained.status).toBe("applied");
    expect(chained.wrote).toBe("¶2");

    const rewroteOwnTitle = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: untitled.id,
          version: chained.version,
          changes: [{ paragraph: "¶0", text: "# Coast Brief Revised" }],
        },
      }),
    );
    expect(rewroteOwnTitle.status).toBe("applied");
    await untitledClient.settled();
    expect(lines(readMind(untitledClient).toJSON() as JSONContent)).toEqual([
      "Coast Brief Revised",
      "Opening paragraph.",
      "Second paragraph.",
    ]);

    // 2. Untitled empty Note ([note("")]): multi-change add (¶0+ then ¶+) without version.
    const blank = await core.createMind({ folderId: folder.id });
    const blankClient = await connectToMind(core, blank.id);
    writeMind(blankClient, [note("")]);
    await blankClient.settled();

    const multi = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: blank.id,
          changes: [
            { paragraph: "¶0+", text: "First line." },
            { paragraph: "¶+", text: "Second line." },
          ],
        },
      }),
    );
    expect(multi.status).toBe("applied");
    await blankClient.settled();
    expect(lines(readMind(blankClient).toJSON() as JSONContent)).toEqual([
      "First line.",
      "Second line.",
    ]);

    // 3. Untitled empty heading only ([heading("")]) with explicit empty version and ¶end+.
    const emptyHeadingOnly = await core.createMind({ folderId: folder.id });
    const emptyHeadingClient = await connectToMind(core, emptyHeadingOnly.id);
    writeMind(emptyHeadingClient, [heading(1, "")]);
    await emptyHeadingClient.settled();

    const addedEnd = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: emptyHeadingOnly.id,
          version: "",
          changes: [{ paragraph: "¶end+", text: "Added into empty heading note." }],
        },
      }),
    );
    expect(addedEnd.status).toBe("applied");
    await emptyHeadingClient.settled();
    expect(lines(readMind(emptyHeadingClient).toJSON() as JSONContent)).toEqual([
      "Added into empty heading note.",
    ]);

    // 4. Titled empty Note ([heading("Q3 Review"), note("")]): preserve title ¶0, insert body at ¶1,
    //    chain ¶+ at ¶2, and still refuse rewriting unread User title ¶0 without reading first (#4161).
    const titled = await core.createMind({ folderId: folder.id, title: "Q3 Review" });
    const titledClient = await connectToMind(core, titled.id);
    writeMind(titledClient, [heading(1, "Q3 Review"), note("")]);
    await titledClient.settled();

    const titledFirst = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: titled.id,
          changes: [{ paragraph: "¶0+", text: "First body paragraph." }],
        },
      }),
    );
    expect(titledFirst.status).toBe("applied");
    expect(titledFirst.wrote).toBe("¶1");
    expect(titledFirst.lastParagraph).toBe("¶1");

    const titledSecond = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: titled.id,
          version: titledFirst.version,
          changes: [{ paragraph: "¶+", text: "Second body paragraph." }],
        },
      }),
    );
    expect(titledSecond.status).toBe("applied");
    expect(titledSecond.wrote).toBe("¶2");

    const unreadTitleRefusal = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: titled.id,
          version: titledSecond.version,
          changes: [{ paragraph: "¶0", text: "# Overwritten Title" }],
        },
      }),
    );
    expect(unreadTitleRefusal).toContain("¶0");

    await titledClient.settled();
    expect(
      lines(readMind(titledClient).toJSON() as JSONContent).filter((line) => line !== ""),
    ).toEqual(["Q3 Review", "First body paragraph.", "Second body paragraph."]);

    // 5. Title stored apart from the body (metadata title "Q3 Review", body blocks blank) -> lands on first try.
    const storedTitle = await core.createMind({ folderId: folder.id, title: "Q3 Review" });
    const storedTitleClient = await connectToMind(core, storedTitle.id);
    writeMind(storedTitleClient, [note("")]);
    await storedTitleClient.settled();

    const storedFirst = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: storedTitle.id,
          changes: [{ paragraph: "¶0+", text: "Body under stored title." }],
        },
      }),
    );
    expect(storedFirst.status).toBe("applied");
    await storedTitleClient.settled();
    expect(lines(readMind(storedTitleClient).toJSON() as JSONContent)).toEqual([
      "Body under stored title.",
    ]);
  }, 120_000);

  // protects=versionless propose_changes refuses Notes with real content (body text, a second heading, non-prose blocks), waiting proposals, non-add changes (including rewriting ¶0 on a titled empty Note), stale versions, and write-time races (#4033, #4161); fails_when=a Note with content skips version protection or a versionless call rewrites ¶0
  it("refuses versionless propose_changes on non-empty Notes, waiting proposals, non-add changes, stale versions, and write-time races", async () => {
    const { core, folder, agent } = await setup();

    // 1. Body text present -> refused with versionNotEmpty (EN and zh-CN), and stale version refused.
    const withBody = await core.createMind({ folderId: folder.id, title: "Q3 Review" });
    const bodyClient = await connectToMind(core, withBody.id);
    writeMind(bodyClient, [heading(1, "Q3 Review"), note("Existing paragraph.")]);
    await bodyClient.settled();

    const enRefusal = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: withBody.id,
          changes: [{ paragraph: "¶0+", text: "Should not land." }],
        },
      }),
    );
    expect(enRefusal).toBe(translate("en", "agents.propose.versionNotEmpty"));

    const staleRefusal = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: withBody.id,
          version: "stale-version",
          changes: [{ paragraph: "¶end+", text: "Should not land with stale version." }],
        },
      }),
    );
    expect(staleRefusal).toBe(translate("en", "agents.problem.versionOutOfDate"));

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhRefusal = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: withBody.id,
          changes: [{ paragraph: "¶0+", text: "不应写入。" }],
        },
      }),
    );
    expect(zhRefusal).toBe(translate("zh-CN", "agents.propose.versionNotEmpty"));
    await core.updateSettings({ user: { language: "en" } });

    // 2. Second heading present ([heading("Q3 Review"), heading("Section 1")]) -> NOT empty, refused.
    const twoHeadings = await core.createMind({ folderId: folder.id, title: "Q3 Review" });
    const twoHeadingsClient = await connectToMind(core, twoHeadings.id);
    writeMind(twoHeadingsClient, [heading(1, "Q3 Review"), heading(2, "Section 1")]);
    await twoHeadingsClient.settled();

    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: twoHeadings.id,
            changes: [{ paragraph: "¶0+", text: "Must not bypass second heading." }],
          },
        }),
      ),
    ).toBe(translate("en", "agents.propose.versionNotEmpty"));

    // 3. Non-prose block only (codeBlock, horizontalRule) -> NOT empty, refused.
    const withCode = await core.createMind({ folderId: folder.id });
    const codeClient = await connectToMind(core, withCode.id);
    writeMind(codeClient, [
      {
        type: "codeBlock",
        attrs: { id: "guard-code-1", language: "ts" },
        content: [{ type: "text", text: "export const n = 1;" }],
      },
    ]);
    await codeClient.settled();
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: withCode.id,
            changes: [{ paragraph: "¶0+", text: "Must not land." }],
          },
        }),
      ),
    ).toBe(translate("en", "agents.propose.versionNotEmpty"));

    const withRule = await core.createMind({ folderId: folder.id });
    const ruleClient = await connectToMind(core, withRule.id);
    writeMind(ruleClient, [{ type: "horizontalRule", attrs: { id: "guard-rule-1" } }]);
    await ruleClient.settled();
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: withRule.id,
            changes: [{ paragraph: "¶0+", text: "Must not land." }],
          },
        }),
      ),
    ).toBe(translate("en", "agents.propose.versionNotEmpty"));

    // 4. Non-add changes or named anchors (¶0, ¶1, remove, ¶1+) without version -> refused with agents.propose.version
    //    on both untitled and titled empty Notes.
    const empty = await core.createMind({ folderId: folder.id });
    const emptyClient = await connectToMind(core, empty.id);
    writeMind(emptyClient, [heading(1, ""), note("")]);
    await emptyClient.settled();

    const titledGuard = await core.createMind({ folderId: folder.id, title: "Q3 Review" });
    const titledGuardClient = await connectToMind(core, titledGuard.id);
    writeMind(titledGuardClient, [heading(1, "Q3 Review"), note("")]);
    await titledGuardClient.settled();

    for (const targetId of [empty.id, titledGuard.id]) {
      for (const badChanges of [
        [{ paragraph: "¶0", text: "# Renamed" }],
        [{ paragraph: "¶1", text: "Rewrite" }],
        [{ paragraph: "¶0", remove: true }],
        [{ paragraph: "¶1+", text: "After ¶1" }],
        [
          { paragraph: "¶0+", text: "Add" },
          { paragraph: "¶0", text: "# Renamed" },
        ],
      ]) {
        expect(
          refusal(
            await agent.callTool({
              name: "propose_changes",
              arguments: { mindId: targetId, changes: badChanges },
            }),
          ),
        ).toBe(translate("en", "agents.propose.version"));
      }
    }

    // 5. Second write omitting version after first write succeeded -> refused as non-empty.
    const first = structured<Proposed>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: empty.id,
          changes: [{ paragraph: "¶0+", text: "First write." }],
        },
      }),
    );
    expect(first.status).toBe("applied");
    expect(
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: empty.id,
            changes: [{ paragraph: "¶0+", text: "Second write without version." }],
          },
        }),
      ),
    ).toBe(translate("en", "agents.propose.versionNotEmpty"));

    // 6. Waiting proposal in an otherwise empty Note -> refused as non-empty.
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const versions = new Map<string, ToldVersionsState>();
    let ids = 0;
    const nextId = () => `guard-${++ids}`;
    const emptyP = new Y.XmlElement("paragraph");
    emptyP.setAttribute(BLOCK_ID_ATTRIBUTE, nextId());
    fragment.push([emptyP]);
    const mind = {
      id: "m-guard",
      title: "",
      autoTitle: "",
      folderId: "coast",
      kind: "note" as const,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const sharedDeps: Partial<AgentAccessDeps> = {
      minds: () => [mind],
      mindBlocks: (_id, look) => look(fragment),
      editMind: (_id, change) => change(fragment),
      editOwnMind: (_id, change) => ({ value: change(fragment), step: nextId() }),
      admit: () => ({
        id: "pairing",
        name: "PrimaryAI",
        folderIds: ["coast"],
        createdAt: "2026-11-01T00:00:00.000Z",
        propose: true,
      }),
      reachOf: () => ({
        id: "pairing",
        name: "PrimaryAI",
        folderIds: ["coast"],
        createdAt: "2026-11-01T00:00:00.000Z",
        propose: true,
      }),
      versions,
      newId: nextId,
    };
    const waitingAgent = accessAnswering({ asked: false, reason: "not-ready" }, sharedDeps, {
      kind: "conversation",
      tools: ["read_mind", "propose_changes"],
      front: { mindId: "other-note", words: "edit", selection: null, folder: "coast" },
    });
    const stagedWaiting = await waitingAgent.proposeChanges({
      mindId: mind.id,
      changes: [{ paragraph: "¶0+", text: "Waiting change." }],
    });
    expect(stagedWaiting.status).toBe("waiting");
    expect(pendingProposals(fragment).length).toBeGreaterThan(0);

    await expect(
      waitingAgent.proposeChanges({
        mindId: mind.id,
        changes: [{ paragraph: "¶0+", text: "Second versionless write while waiting." }],
      }),
    ).rejects.toThrow(translate("en", "agents.propose.versionNotEmpty"));
    doc.destroy();

    // 7. Write-time race (prose typed right before write stages): refused and leaves User text intact.
    const raceDoc = new Y.Doc();
    const raceFragment = raceDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const raceEmpty = new Y.XmlElement("paragraph");
    raceEmpty.setAttribute(BLOCK_ID_ATTRIBUTE, "race-empty");
    raceFragment.push([raceEmpty]);
    const raceAgent = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        ...sharedDeps,
        mindBlocks: (_id, look) => look(raceFragment),
        editMind: (_id, change) => change(raceFragment),
        editOwnMind: (_id, change) => ({ value: change(raceFragment), step: nextId() }),
        versions: new Map(),
        openNoteEditor: {
          prepareWrite: async () => {
            raceDoc.transact(() => {
              const userP = new Y.XmlElement("paragraph");
              userP.setAttribute(BLOCK_ID_ATTRIBUTE, "user-race");
              userP.insert(0, [new Y.XmlText("User typed this right before write.")]);
              raceFragment.push([userP]);
            });
            return { open: true, busy: false, token: "race-tok" };
          },
          acceptInEditor: async () => "applied",
        },
      },
    );
    await expect(
      raceAgent.proposeChanges({
        mindId: mind.id,
        changes: [{ paragraph: "¶0+", text: "Must be refused by write-time guard." }],
      }),
    ).rejects.toMatchObject({
      problem: "changed",
      message: translate("en", "agents.propose.versionNotEmpty"),
    });
    const afterRaceText = raceFragment
      .toArray()
      .map((child) => (child instanceof Y.XmlElement ? child.toString() : ""))
      .join("\n");
    expect(afterRaceText).toContain("User typed this right before write.");
    expect(afterRaceText).not.toContain("Must be refused by write-time guard.");
    raceDoc.destroy();
  }, 120_000);
});
