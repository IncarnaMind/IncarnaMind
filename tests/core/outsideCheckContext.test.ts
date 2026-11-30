/**
 * Structural framing carried into outside checks (`check_mind_yourself`, #3973):
 * enclosing heading chain, list lead-ins (paragraph before a list and parent list-item lead-ins),
 * table captions and mid-table section rows, clipping and byte-budget fit, exact 0-byte identity
 * for Notes without framing, and 90-sentence bullet-under-heading payload checks.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE, type OwnAiCheckEnd } from "../../src/core";
import { howToJudge } from "../../src/core/agents/ownCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { called, citeOf, mindIdOf, type RunEnd, runner } from "../helpers/ownRunShared";

interface FramedSentence {
  n: number;
  text: string;
  heading?: string;
  lead?: string;
  table?: string;
  cell?: string;
  row?: string;
  column?: string;
  passages?: string[];
  cited?: string[];
}

interface FramedPassage {
  ref: string;
  passageId: string;
  documentId: string;
  document: string;
  text: string;
}

interface FramedTask {
  mindId: string;
  title: string;
  task: string;
  how: string;
  sentences: FramedSentence[];
  passages?: FramedPassage[];
  left?: number;
}

const structured = <T>(result: unknown): T =>
  (result as { structuredContent: T }).structuredContent;

const utf8Bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

describe("outside check structural context (#3973)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a 90-sentence Note of figure bullets under 30 headings carries every bullet's heading in its first check_mind_yourself payload, searches Passages with that heading, and keeps drawn payloads inside DRAWN_RESULT_BYTES; fails_when=bullets reach the judge without their terminal heading, cross-terminal Passages swamp pre-search, or payload bytes exceed the draw limit
  it("carries every bullet's heading in the 90-sentence Note's first payload, keeps drawn payloads under 36,000 bytes, and measures bytes added", async () => {
    const firstDraws: { bytes: number; given: FramedTask }[] = [];
    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      let call = await called(agent, "check_mind_yourself", { mindId });
      expect(call.refused).toBe(false);
      let given = call.given as unknown as FramedTask;
      firstDraws.push({ bytes: call.bytes, given });
      while ((given.sentences ?? []).length > 0 && given.task) {
        const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
        const results = given.sentences.map((sentence) => {
          const firstPassage =
            (sentence.passages ?? []).map((ref) => passages.get(ref) ?? "")[0] ?? "";
          const cite = citeOf(firstPassage, "Key figures.");
          return {
            n: sentence.n,
            verdict: cite ? "supported" : "not found",
            cites: cite ? [cite] : [],
            explanation: "Stated in report.",
          };
        });
        call = await called(agent, "report_check", { mindId, task: given.task, results });
        expect(call.refused).toBe(false);
        expect(call.bytes).toBeLessThanOrEqual(36_000);
        given = call.given as unknown as FramedTask;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi: run.adapter });
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const terminals = Array.from({ length: 30 }, (_, index) => {
        const num = String(index + 1).padStart(2, "0");
        const name = `Terminal report ${num} Port${num}`;
        const passengers = (20_000 + index * 1_111).toLocaleString("en-US");
        const onTime = (75 + (index % 20) * 0.6).toFixed(1);
        const incidents = 10 + index;
        return { num, name, passengers, onTime, incidents };
      });
      const files = await Promise.all(
        terminals.map((term) =>
          writeSourceFile(
            sources,
            `${term.name}.md`,
            [
              `# ${term.name}`,
              "",
              `Key figures. The Port${term.num} terminal carried ${term.passengers} passengers in 2025. ${term.onTime} percent of its sailings left on time. It logged ${term.incidents} safety incidents in the year.`,
            ].join("\n"),
          ),
        ),
      );
      const added = await addAndProcess(core, files);
      const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
      for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);

      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const sections = terminals.map((term) =>
          [
            `## ${term.name}`,
            `- 2025年共载客${term.passengers}人次`,
            `- ${term.onTime}%的航次准点离港`,
            `- 全年共记录${term.incidents}起安全事件`,
          ].join("\n"),
        );
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "30个码头关键数据",
              folderId: folder.id,
              markdown: sections.join("\n\n"),
            },
          }),
        );

        // Un-drawn direct MCP task: all 90 bullets carry their exact heading.
        const direct = await called(agent, "check_mind_yourself", { mindId });
        expect(direct.refused).toBe(false);
        const directTask = direct.given as unknown as FramedTask;
        expect(directTask.sentences).toHaveLength(90);
        expect(directTask.how).toContain("When an item includes `heading`, `lead`, `table`");
        for (let i = 0; i < 90; i++) {
          const term = terminals[Math.floor(i / 3)];
          expect(directTask.sentences[i]?.heading).toBe(term?.name);
          expect(directTask.sentences[i]?.lead).toBeUndefined();
          expect(directTask.sentences[i]?.table).toBeUndefined();
        }
        // Measure exact bytes added across all 90 sentences (heading fields + framed how line).
        const strippedDirect = {
          ...directTask,
          how: howToJudge(folder.id, false, false),
          sentences: directTask.sentences.map(({ heading: _h, ...rest }) => rest),
        };
        const addedAll90Bytes = utf8Bytes(directTask) - utf8Bytes(strippedDirect);
        const headingFieldsOnlyBytes =
          utf8Bytes(directTask.sentences) - utf8Bytes(strippedDirect.sentences);
        // 90 headings of ~26 chars (`"heading":"Terminal report 01 Port01",`) ≈ 3,510 bytes + ~267 byte how line.
        expect(headingFieldsOnlyBytes).toBeGreaterThan(3_000);
        expect(headingFieldsOnlyBytes).toBeLessThan(4_200);
        expect(addedAll90Bytes).toBeGreaterThan(headingFieldsOnlyBytes);
        expect(addedAll90Bytes).toBeLessThan(4_600);

        // Drawn shared check (as IncarnaMind's own-AI check starts it): first payload carries headings,
        // stays inside DRAWN_RESULT_BYTES (36,000), and pre-searches each bullet's own terminal.
        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkWithOwnAi(mindId, pairing.id);
        expect(started.kind).toBe("started");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

        expect(firstDraws.length).toBeGreaterThan(0);
        for (const draw of firstDraws) {
          expect(draw.bytes).toBeLessThanOrEqual(36_000);
          expect(draw.given.sentences.length).toBeGreaterThan(0);
          expect(draw.given.how).toContain("When an item includes `heading`, `lead`, `table`");
          const byRef = new Map((draw.given.passages ?? []).map((p) => [p.ref, p]));
          for (const sentence of draw.given.sentences) {
            const expectedTerm = terminals[Math.floor((sentence.n - 1) / 3)];
            expect(sentence.heading).toBe(expectedTerm?.name);
            const docs = (sentence.passages ?? []).map((ref) => byRef.get(ref)?.document);
            // Searching with the heading finds the bullet's own terminal report, not Terminal 10/11/15.
            expect(docs).toContain(expectedTerm?.name);
          }
        }
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=a Note with no headings, list lead-ins or table captions stays byte-for-byte identical in check_mind_yourself on both direct and drawn paths; fails_when=any new key or instruction text appears when a Note has no structural framing
  it("keeps a Note without headings byte-for-byte unchanged on both direct and drawn check_mind_yourself payloads", async () => {
    const drawnPayloads: FramedTask[] = [];
    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const first = await called(agent, "check_mind_yourself", { mindId });
      expect(first.refused).toBe(false);
      const given = first.given as unknown as FramedTask;
      drawnPayloads.push(given);
      if (given.sentences.length > 0 && given.task) {
        const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
        const rep = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: given.sentences.map((sentence) => {
            const cite = (sentence.passages ?? [])
              .map((ref) => citeOf(passages.get(ref) ?? "", sentence.text))
              .find((each): each is string => each !== null);
            return {
              n: sentence.n,
              verdict: cite ? "supported" : "not found",
              cites: cite ? [cite] : [],
              explanation: "Stated in Tides.",
            };
          }),
        });
        expect(rep.refused).toBe(false);
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi: run.adapter });
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Tides.md",
          "Spring tides happen twice a month. Neap tides are smaller.",
        ),
      ]);
      const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);

      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Plain notes",
              folderId: folder.id,
              markdown: "Spring tides happen twice a month.\n\nNeap tides are smaller.",
            },
          }),
        );

        const direct = await called(agent, "check_mind_yourself", { mindId });
        const directTask = direct.given as unknown as FramedTask;
        const expectedDirect = {
          mindId,
          title: "Plain notes",
          task: directTask.task,
          sentences: [
            { n: 1, text: "Spring tides happen twice a month." },
            { n: 2, text: "Neap tides are smaller." },
          ],
          how: howToJudge(folder.id, false, false),
        };
        expect(JSON.stringify(directTask)).toBe(JSON.stringify(expectedDirect));

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkWithOwnAi(mindId, pairing.id);
        expect(started.kind).toBe("started");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

        expect(drawnPayloads).toHaveLength(1);
        const drawn = drawnPayloads[0];
        expect(drawn?.how).toBe(howToJudge(folder.id, true, false));
        for (const sentence of drawn?.sentences ?? []) {
          expect(Object.keys(sentence).sort()).toEqual(["n", "passages", "text"]);
        }
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=nested heading chains, list lead-ins (paragraph before list and nested list item), table captions, mid-table sections, includeInContext:false suppression, and 200-char clipping all match the built-in framing rules; fails_when=any framing source is dropped, duplicated, leaked across sibling/left-out sections, or left unclipped past 200 chars
  it("closes heading chains, list lead-ins, table captions and sections, respects left-out headings, and clips long headings within 200 chars", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Facts.md", "Harbour facts for 2025."),
      ]);
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);

      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const longParent = "P".repeat(260);
        const longOnly = "H".repeat(300);
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Structured note",
              folderId: folder.id,
              markdown: [
                "# 2025 Annual Review",
                "",
                "## South Region",
                "",
                "South had 10 sailings.",
                "",
                "## North Region",
                "",
                "### Corvane Terminal",
                "",
                "- Carried 61,941 passengers in 2025.",
                "",
                "Key safety notes for Corvane:",
                "",
                "- Logged 17 safety incidents in the year.",
                "  - Sub-item: 3 fog holds in winter.",
                "",
                "Table 1: Key traffic figures (in thousands)",
                "",
                "| Port | Passengers |",
                "| --- | --- |",
                "| Northern Ports | |",
                "| Corvane | 61.9 |",
                "",
                `# ${longParent}`,
                "",
                "## Short Child",
                "",
                "- Child figure is 42.",
                "",
                `# ${longOnly}`,
                "",
                "- Solo long heading figure is 99.",
              ].join("\n"),
            },
          }),
        );

        // Mark "## North Region" as left out of AI context: it must disappear from the heading chain
        // while keeping "# 2025 Annual Review" and "### Corvane Terminal", matching built-in readAbove.
        const client = await connectToMind(core, mindId);
        client.doc.transact(() => {
          for (const node of client.blocks.toArray()) {
            if (
              node instanceof Y.XmlElement &&
              node.nodeName === "heading" &&
              node.toString().includes("North Region")
            ) {
              (node as unknown as Y.XmlElement<Record<string, boolean>>).setAttribute(
                INCLUDE_IN_CONTEXT_ATTRIBUTE,
                false,
              );
            }
          }
        });
        await client.settled();

        const direct = await called(agent, "check_mind_yourself", { mindId });
        expect(direct.refused).toBe(false);
        const { sentences } = direct.given as unknown as FramedTask;
        const find = (needle: string) => {
          const hit = sentences.find((each) => each.text.includes(needle));
          expect(hit, `sentence containing "${needle}"`).toBeDefined();
          return hit;
        };

        // 1. Sibling section "## South Region" does not bleed into Corvane; left-out "## North Region" is skipped.
        expect(find("Carried 61,941 passengers")).toMatchObject({
          heading: "2025 Annual Review › Corvane Terminal",
        });
        expect(find("Carried 61,941 passengers")?.lead).toBeUndefined();

        // 2. Paragraph before a list becomes `lead`, alongside the heading chain.
        expect(find("Logged 17 safety incidents")).toMatchObject({
          heading: "2025 Annual Review › Corvane Terminal",
          lead: "Key safety notes for Corvane:",
        });

        // 3. Nested sub-bullet carries BOTH the list's lead-in paragraph AND the parent list-item lead-in.
        expect(find("3 fog holds in winter")).toMatchObject({
          heading: "2025 Annual Review › Corvane Terminal",
          lead: "Key safety notes for Corvane: › Logged 17 safety incidents in the year.",
        });

        // 4. Table cell carries enclosing heading chain, non-heading table caption, mid-table section + row, and column.
        expect(find("61.9")).toMatchObject({
          heading: "2025 Annual Review › Corvane Terminal",
          table: "Table 1: Key traffic figures (in thousands)",
          row: "Northern Ports · Corvane",
          column: "Passengers",
        });

        // 5. Long parent + short child clips parent and keeps child intact within 200 chars.
        const child = find("Child figure is 42.");
        expect(child?.heading?.endsWith("… › Short Child")).toBe(true);
        expect(child?.heading?.length).toBeLessThanOrEqual(200);

        // 6. Single over-long heading is clipped to <= 200 chars ending with ellipsis.
        const solo = find("Solo long heading figure is 99.");
        expect(solo?.heading?.endsWith("…")).toBe(true);
        expect(solo?.heading?.length).toBe(200);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3973: editing a heading, list lead-in, or table label after check_mind_yourself drew a task refuses the stale report as changed instead of landing a verdict judged under the old context; fails_when=a verdict judged under the old heading lands under the edited heading
  it("refuses report_check as changed when an enclosing heading changes between draw and report", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Terminal report 01 Larkmoor.md",
          "The Larkmoor terminal carried 84,871 passengers in 2025.",
        ),
      ]);
      if (!doc) throw new Error("Document missing.");
      const folder = await core.createLibraryGroup({ name: "HeadingGuard", description: "" });
      await core.assignDocumentGroup(doc.id, folder.id);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Terminal Summary",
              folderId: folder.id,
              markdown: "## Terminal report 01 Larkmoor\n- Carried 84,871 passengers in 2025.",
            },
          }),
        );
        const first = await called(agent, "check_mind_yourself", { mindId });
        expect(first.refused).toBe(false);
        const firstTask = first.given as unknown as FramedTask;
        expect(firstTask.sentences[0]?.heading).toBe("Terminal report 01 Larkmoor");

        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "Larkmoor 84,871" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [
                {
                  passageId: passages[0]?.passageId ?? "",
                  quote: "The Larkmoor terminal carried 84,871 passengers in 2025.",
                },
              ],
            },
          }),
        );

        // User edits the enclosing heading before report_check lands.
        const client = await connectToMind(core, mindId);
        client.doc.transact(() => {
          for (const node of client.blocks.toArray()) {
            if (node instanceof Y.XmlElement && node.nodeName === "heading") {
              const firstText = node.get(0);
              if (firstText instanceof Y.XmlText && firstText.toString().includes("Larkmoor")) {
                firstText.delete(0, firstText.length);
                firstText.insert(0, "Terminal report 02 Pellin");
              }
            }
          }
        });
        await client.settled();

        // Stale report judged under Larkmoor must be refused, not landed under Pellin.
        const stale = await called(agent, "report_check", {
          mindId,
          task: firstTask.task,
          results: [
            {
              n: firstTask.sentences[0]?.n,
              verdict: "supported",
              cites: [citations[0]?.cite ?? ""],
              explanation: "Stated in Larkmoor report.",
            },
          ],
        });
        expect(stale.refused).toBe(true);

        // Re-drawing gives the bullet under the new heading.
        const refreshed = await called(agent, "check_mind_yourself", { mindId });
        expect(refreshed.refused).toBe(false);
        const refreshedTask = refreshed.given as unknown as FramedTask;
        expect(refreshedTask.sentences[0]?.heading).toBe("Terminal report 02 Pellin");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });
});
