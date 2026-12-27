/**
 * Structural framing carried into outside checks (`check_mind_yourself`, #3973):
 * deduplicated `frames` table, enclosing heading chains (dropping a heading only when equal to the
 * Note's title), multi-paragraph lead-ins before lists/tables cut from the end at `ABOVE_CHARACTERS`,
 * lines before the first heading, table captions + header row + full current row + mid-table
 * sections, exact 0-byte identity on unframed Notes, and per-sentence framing-change refusal.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE, type OwnAiCheckEnd } from "../../src/core";
import { howToJudge } from "../../src/core/agents/ownCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import {
  called,
  citeOf,
  mindIdOf,
  pagedRulesRunner,
  type RunEnd,
  runner,
} from "../helpers/ownRunShared";

interface FramedEntry {
  id: number;
  heading?: string;
  opening?: string;
  above?: string;
  table?: string;
  headers?: string;
  rowLine?: string;
}

interface FramedSentence {
  n: number;
  text: string;
  frame?: number;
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
  frames?: FramedEntry[];
  sentences: FramedSentence[];
  passages?: FramedPassage[];
  left?: number;
  textEnds?: { begins: string; ends?: string };
}

interface ReportedResult {
  mindId: string;
  title: string;
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  changed?: number[];
  next: string | null;
}

const structured = <T>(result: unknown): T =>
  (result as { structuredContent: T }).structuredContent;

const utf8Bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

const frameOf = (
  task: FramedTask,
  sentence: FramedSentence | undefined,
): FramedEntry | undefined =>
  sentence?.frame !== undefined
    ? (task.frames ?? []).find((entry) => entry.id === sentence.frame)
    : undefined;

/**
 * An agent's own Note written from `markdown` under its headings, the Citation of the one quote its
 * sentences state, and an edit that renames a heading and may add one at the end.
 */
async function headedNote(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  title: string,
  markdown: string,
) {
  await core.setAgentsEnabled(true);
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Terminals.md",
      "Every terminal carried 84,871 passengers in 2025.",
    ),
  ]);
  if (!doc) throw new Error("Document missing.");
  const folder = await core.createLibraryGroup({ name: title, description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await agent.callTool({
      name: "create_mind",
      arguments: { title, folderId: folder.id, markdown },
    }),
  );
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "84,871 passengers" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: [
          {
            passageId: passages[0]?.passageId ?? "",
            quote: "Every terminal carried 84,871 passengers in 2025.",
          },
        ],
      },
    }),
  );
  const cite = citations[0]?.cite ?? "";
  const editHeadings = async (from: string, to: string, added?: string) => {
    const client = await connectToMind(core, mindId);
    let edited = false;
    client.doc.transact(() => {
      for (const node of client.blocks.toArray()) {
        if (node instanceof Y.XmlElement && node.nodeName === "heading") {
          const firstText = node.get(0);
          if (firstText instanceof Y.XmlText && firstText.toString().includes(from)) {
            firstText.delete(0, firstText.length);
            firstText.insert(0, to);
            edited = true;
          }
        }
      }
      if (added !== undefined) {
        const extra = new Y.XmlElement("heading");
        extra.setAttribute("level", 1 as unknown as string);
        extra.insert(0, [new Y.XmlText(added)]);
        client.blocks.insert(client.blocks.length, [extra]);
      }
    });
    expect(edited).toBe(true);
    await client.settled();
  };
  return { agent, mindId, cite, editHeadings };
}

describe("outside check structural context (#3973)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a 90-sentence Note of figure bullets under 30 headings sends each heading once in frames, searches Passages with that heading, and keeps drawn payloads inside DRAWN_RESULT_BYTES; fails_when=bullets reach the judge without their terminal heading, headings repeat per sentence, cross-terminal Passages swamp pre-search, or payload bytes exceed the draw limit
  it("deduplicates headings in frames on the 90-sentence Note, keeps drawn payloads under 36,000 bytes, and measures bytes added", async () => {
    const firstDraws: { bytes: number; given: FramedTask }[] = [];
    const run = pagedRulesRunner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      let call = await called(agent, "check_mind_yourself", { mindId });
      expect(call.refused).toBe(false);
      let given = call.given as unknown as FramedTask;
      firstDraws.push({ bytes: call.bytes, given });
      while ((given.sentences ?? []).length > 0 && given.task) {
        const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
        const results = given.sentences.map((sentence) => {
          if (
            sentence.text === "30个码头关键数据" ||
            sentence.text.startsWith("Terminal report ")
          ) {
            return { n: sentence.n, verdict: "nothing to check" };
          }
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

        const direct = await called(agent, "check_mind_yourself", { mindId });
        expect(direct.refused).toBe(false);
        const directTask = direct.given as unknown as FramedTask;
        const body = directTask.sentences.filter(
          (sentence) => /^[\d.]+[%年]/.test(sentence.text) || sentence.text.startsWith("全年"),
        );
        expect(body).toHaveLength(90);
        expect(directTask.sentences).toHaveLength(121);
        expect(directTask.frames).toHaveLength(30);
        expect(directTask.how).toContain("When `frames` is included");
        for (let i = 0; i < 90; i++) {
          const term = terminals[Math.floor(i / 3)];
          const frame = frameOf(directTask, body[i]);
          expect(frame?.heading).toBe(term?.name);
          expect(frame?.above).toBeUndefined();
          expect(frame?.table).toBeUndefined();
        }
        const strippedDirect = {
          mindId: directTask.mindId,
          title: directTask.title,
          task: directTask.task,
          sentences: directTask.sentences.map(({ frame: _f, ...rest }) => rest),
          how: howToJudge(folder.id, false, false, { languages: "English" }),
          textEnds: directTask.textEnds,
        };
        const addedAll90Bytes = utf8Bytes(directTask) - utf8Bytes(strippedDirect);
        // 30 deduplicated frames + 90 integer frame refs + framed how sentence ≈ 2,600 bytes (down from ~3,800 repeated).
        expect(addedAll90Bytes).toBeGreaterThan(2_000);
        expect(addedAll90Bytes).toBeLessThan(3_200);

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkWithOwnAi(mindId, pairing.id);
        expect(started.kind).toBe("started");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

        expect(firstDraws.length).toBeGreaterThan(0);
        for (const draw of firstDraws) {
          expect(draw.bytes).toBeLessThanOrEqual(36_000);
          expect(draw.given.sentences.length).toBeGreaterThan(0);
          expect(draw.given.how).toContain("When `frames` is included");
          const byRef = new Map((draw.given.passages ?? []).map((p) => [p.ref, p]));
          for (const sentence of draw.given.sentences) {
            if (
              sentence.text === "30个码头关键数据" ||
              sentence.text.startsWith("Terminal report ")
            )
              continue;
            const expectedTerm = terminals[Math.floor((sentence.n - 3) / 4)];
            expect(frameOf(draw.given, sentence)?.heading).toBe(expectedTerm?.name);
            const docs = (sentence.passages ?? []).map((ref) => byRef.get(ref)?.document);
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

  // protects=a Note without headings or with only a # heading matching its title stays byte-for-byte identical in check_mind_yourself on both direct and drawn paths; fails_when=any new key or instruction text appears when a Note has no structural framing
  it("keeps an unframed Note byte-for-byte unchanged on both direct and drawn paths", async () => {
    const drawnPayloads: FramedTask[] = [];
    const run = pagedRulesRunner(async (agent, request): Promise<RunEnd> => {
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
            if (sentence.text === "Plain notes") {
              return { n: sentence.n, verdict: "nothing to check" };
            }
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
          how: howToJudge(folder.id, false, false),
          sentences: [
            { n: 1, text: "Plain notes" },
            { n: 2, text: "Spring tides happen twice a month." },
            { n: 3, text: "Neap tides are smaller." },
          ],
          textEnds: {
            begins: "Plain notes\nSpring tides happen twice a month.\nNeap tides are smaller.",
          },
        };
        expect(JSON.stringify(directTask)).toBe(JSON.stringify(expectedDirect));

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkWithOwnAi(mindId, pairing.id);
        expect(started.kind).toBe("started");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

        expect(drawnPayloads).toHaveLength(1);
        const drawn = drawnPayloads[0];
        expect(drawn?.frames).toBeUndefined();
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

  // protects=all built-in framing shapes reach outside checks from the same helpers: 2,105-char lead-in cut from the end, 3-paragraph lead-in before a list, line before the first heading, table caption/header row/full row/mid-table section, # heading dropped only when equal to title, and left-out suppression; fails_when=any shape is missing, clipped from the start instead of end, or dropped when the # heading differs from the Note's title
  it("matches built-in framing shapes: tail-cut 2,105-char lead-in, 3-paragraph lead-in, pre-heading line, table header and full row, and # heading title rule", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Facts.md", "Harbour facts for 2025."),
      ]);
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);

      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        // 2,105-character lead-in naming Terminal B at the start and Terminal A at the end.
        const longLeadPrefix = "Terminal B background overview: ";
        const longLeadSuffix = " Terminal A's own figures:";
        const fillerLen = 2_105 - longLeadPrefix.length - longLeadSuffix.length;
        const longLead = `${longLeadPrefix}${"x".repeat(fillerLen)}${longLeadSuffix}`;
        expect(longLead.length).toBe(2_105);

        const longParent = "P".repeat(260);
        const longOnly = "H".repeat(300);

        // Note 1: line before first heading, 3-paragraph lead-in, 2,105-char tail-cut lead-in,
        // nested list, table with header row + full row + mid-table section, left-out heading, long headings.
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "2025 Annual Review",
              folderId: folder.id,
              markdown: [
                "# 2025 Annual Review",
                "",
                "All amounts below are in thousands.",
                "",
                "## South Region",
                "",
                "South had 10 sailings.",
                "",
                "## North Region",
                "",
                "### Corvane Terminal",
                "",
                "Lead paragraph one names Corvane Harbour.",
                "",
                "Lead paragraph two covers scheduled sailings only.",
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
                "## Tail Cut Section",
                "",
                longLead,
                "",
                "- Carried 84,871 passengers in 2025.",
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

        // Mark "## North Region" as left out of AI context.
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
        const task = direct.given as unknown as FramedTask;
        const find = (needle: string) => {
          const hit = task.sentences.find((each) => each.text.includes(needle));
          expect(hit, `sentence containing "${needle}"`).toBeDefined();
          return hit;
        };

        // 1. Pre-heading line ("All amounts below are in thousands.") sits in `opening`;
        //    "# 2025 Annual Review" matches Note title so it is dropped even though multiple # headings exist;
        //    left-out "## North Region" is skipped; 3-paragraph lead-in before list stays in `above`.
        const incidents = find("Logged 17 safety incidents");
        const incidentsFrame = frameOf(task, incidents);
        expect(incidentsFrame?.heading).toBe("Corvane Terminal");
        expect(incidentsFrame?.opening).toContain("All amounts below are in thousands.");
        expect(incidentsFrame?.above).toContain("Lead paragraph one names Corvane Harbour.");
        expect(incidentsFrame?.above).toContain(
          "Lead paragraph two covers scheduled sailings only.",
        );
        expect(incidentsFrame?.above).toContain("Key safety notes for Corvane:");

        // 2. Nested sub-bullet carries the 3-paragraph lead-in plus its parent list item.
        const subItem = find("3 fog holds in winter");
        const subFrame = frameOf(task, subItem);
        expect(subFrame?.heading).toBe("Corvane Terminal");
        expect(subFrame?.above).toContain("Lead paragraph one names Corvane Harbour.");
        expect(subFrame?.above).toContain("Logged 17 safety incidents in the year.");

        // 3. Table cell carries caption, header row, full current row, mid-table section + row, and column.
        const cell = find("61.9");
        const cellFrame = frameOf(task, cell);
        expect(cellFrame?.heading).toBe("Corvane Terminal");
        expect(cellFrame?.opening).toContain("All amounts below are in thousands.");
        expect(cellFrame?.table).toBe("Table 1: Key traffic figures (in thousands)");
        expect(cellFrame?.headers).toBe("| Port | Passengers |");
        expect(cellFrame?.rowLine).toBe("| Corvane | 61.9 |");
        expect(cell?.row).toBe("Northern Ports · Corvane");
        expect(cell?.column).toBe("Passengers");

        // 4. 2,105-character lead-in is cut from the END: Terminal B at start is dropped, Terminal A at end is kept.
        const tailBullet = find("Carried 84,871 passengers");
        const tailFrame = frameOf(task, tailBullet);
        expect(tailFrame?.heading).toBe("Tail Cut Section");
        expect(tailFrame?.above).toContain("Terminal A's own figures:");
        expect(tailFrame?.above).not.toContain("Terminal B");
        expect((tailFrame?.above ?? "").length).toBeLessThanOrEqual(2_000);

        // 5. Long parent + short child clips parent and keeps child intact within 200 chars.
        const childFrame = frameOf(task, find("Child figure is 42."));
        expect(childFrame?.heading?.endsWith("… › Short Child")).toBe(true);
        expect(childFrame?.heading?.length).toBeLessThanOrEqual(200);

        // 6. Single over-long heading is clipped to <= 200 chars ending with ellipsis.
        const soloFrame = frameOf(task, find("Solo long heading figure is 99."));
        expect(soloFrame?.heading?.endsWith("…")).toBe(true);
        expect(soloFrame?.heading?.length).toBe(200);

        // 7. A Note's ONLY # heading is KEPT when the User's Note title differs from that heading.
        const titledDifferently = await core.createMind({
          title: "Q4 Board Memo",
          folderId: folder.id,
        });
        const diffClient = await connectToMind(core, titledDifferently.id);
        diffClient.doc.transact(() => {
          const h1 = new Y.XmlElement("heading");
          h1.setAttribute("id", "diff-h1");
          h1.setAttribute("level", 1 as unknown as string);
          h1.insert(0, [new Y.XmlText("Terminal A")]);
          const list = new Y.XmlElement("bulletList");
          const item = new Y.XmlElement("listItem");
          const p = new Y.XmlElement("paragraph");
          p.setAttribute("id", "diff-p1");
          p.insert(0, [new Y.XmlText("Carried 84,871 passengers in 2025.")]);
          item.insert(0, [p]);
          list.insert(0, [item]);
          diffClient.blocks.insert(0, [h1, list]);
        });
        await diffClient.settled();
        await core.askAgent({
          pairingId: pairing.id,
          mindId: titledDifferently.id,
          ask: { kind: "check" },
        });
        const diffCheck = await called(agent, "check_mind_yourself", {
          mindId: titledDifferently.id,
        });
        expect(diffCheck.refused).toBe(false);
        const diffTask = diffCheck.given as unknown as FramedTask;
        expect(
          frameOf(
            diffTask,
            diffTask.sentences.find((each) => each.text.includes("84,871")),
          )?.heading,
        ).toBe("Terminal A");

        // 8. A Note with a line literally before its very first heading (written directly, no # title
        //    heading above it) also carries that pre-heading line into sentences under headings.
        const preHeadMind = await core.createMind({
          title: "Pre-heading Note",
          folderId: folder.id,
        });
        const preHeadClient = await connectToMind(core, preHeadMind.id);
        preHeadClient.doc.transact(() => {
          const intro = new Y.XmlElement("paragraph");
          intro.setAttribute("id", "pre-1");
          intro.insert(0, [new Y.XmlText("All figures below are in thousands.")]);
          const h2 = new Y.XmlElement("heading");
          h2.setAttribute("id", "pre-2");
          h2.setAttribute("level", 2 as unknown as string);
          h2.insert(0, [new Y.XmlText("Corvane Terminal")]);
          const p = new Y.XmlElement("paragraph");
          p.setAttribute("id", "pre-3");
          p.insert(0, [new Y.XmlText("Carried 61.9 passengers in 2025.")]);
          preHeadClient.blocks.insert(0, [intro, h2, p]);
        });
        await preHeadClient.settled();
        await core.askAgent({
          pairingId: pairing.id,
          mindId: preHeadMind.id,
          ask: { kind: "check" },
        });
        const preHeadTask = (await called(agent, "check_mind_yourself", { mindId: preHeadMind.id }))
          .given as unknown as FramedTask;
        const preHeadSentence = preHeadTask.sentences.find((each) => each.text.includes("61.9"));
        const preHeadFrame = frameOf(preHeadTask, preHeadSentence);
        expect(preHeadFrame?.heading).toBe("Corvane Terminal");
        expect(preHeadFrame?.opening).toContain("All figures below are in thousands.");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3973: deduplicating frames sends a shared 186-char heading + long lead-in once for 200 bullets instead of 200 times, keeping both direct and drawn payloads compact; fails_when=framing repeats on every sentence and blows up payload size
  it("deduplicates framing on a 200-bullet Note under a 186-char heading and long lead-in on both direct and drawn paths", async () => {
    const drawnBytes: number[] = [];
    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const first = await called(agent, "check_mind_yourself", { mindId });
      expect(first.refused).toBe(false);
      drawnBytes.push(first.bytes);
      const given = first.given as unknown as FramedTask;
      expect(given.frames?.length).toBeGreaterThanOrEqual(1);
      expect(given.frames?.length).toBeLessThanOrEqual(2);
      expect(first.bytes).toBeLessThanOrEqual(36_000);
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi: run.adapter });
    try {
      await core.setAgentsEnabled(true);
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Bulk.md", "Terminal metrics for all 200 items."),
      ]);
      const folder = await core.createLibraryGroup({ name: "Bulk", description: "" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      const { launch, pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const heading186 = `Long section heading ${"A".repeat(165)}`;
        expect(heading186.length).toBe(186);
        const longLead = `Operational metrics lead-in ${"L".repeat(950)} end of lead-in:`;
        const bullets = Array.from(
          { length: 200 },
          (_, i) => `- Route ${i + 1} recorded ${1_000 + i} scheduled crossings in 2025.`,
        );
        const { mindId } = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "200 Bullets",
              folderId: folder.id,
              markdown: [`## ${heading186}`, "", longLead, "", ...bullets].join("\n"),
            },
          }),
        );

        const direct = await called(agent, "check_mind_yourself", { mindId });
        expect(direct.refused).toBe(false);
        const directTask = direct.given as unknown as FramedTask;
        // 1 lead-in paragraph + 200 bullets = 201 sentences, handed out in parts that fit the result
        // bound (#3972); every bullet a part holds shares 1 deduplicated frame.
        const bulletSentences = directTask.sentences.filter((s) => s.text.startsWith("Route "));
        expect(bulletSentences.length).toBeGreaterThan(100);
        const bulletFrames = new Set(bulletSentences.map((s) => s.frame));
        expect(bulletFrames.size).toBe(1);
        expect(directTask.frames?.length).toBeLessThanOrEqual(2);

        const unframedBytes = utf8Bytes({
          mindId: directTask.mindId,
          title: directTask.title,
          task: directTask.task,
          sentences: directTask.sentences.map(({ frame: _f, ...rest }) => rest),
          how: howToJudge(folder.id, false, false),
        });
        const dedupedBytes = utf8Bytes(directTask);
        // Repeated framing on every sentence would add > 230 KB; deduplicated adds < 4 KB total.
        expect(dedupedBytes - unframedBytes).toBeLessThan(4_500);

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkWithOwnAi(mindId, pairing.id);
        expect(started.kind).toBe("started");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);
        expect(drawnBytes.length).toBeGreaterThan(0);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3973: editing heading 3 in a 90-sentence Note with 6 headings refuses only the 15 sentences under heading 3 while landing the other 75 verdicts, and adding a second # heading elsewhere refuses 0 earlier sentences; fails_when=a single heading edit discards verdicts for unaffected sections or adding an unrelated # heading invalidates earlier sentences
  it("refuses only sentences under an edited heading (15 of 90) and keeps unaffected verdicts and unrelated # heading additions", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    try {
      const blocks: string[] = [];
      for (let h = 1; h <= 6; h++) {
        blocks.push(`## Region ${h} Report`);
        for (let b = 1; b <= 15; b++) {
          blocks.push(`- Metric ${h}.${b}: carried 84,871 passengers in 2025.`);
        }
      }
      const { agent, mindId, cite, editHeadings } = await headedNote(
        core,
        "Regional Summary",
        blocks.join("\n"),
      );
      try {
        const first = await called(agent, "check_mind_yourself", { mindId });
        expect(first.refused).toBe(false);
        const firstTask = first.given as unknown as FramedTask;
        expect(firstTask.sentences.filter((s) => s.text.startsWith("Metric "))).toHaveLength(90);
        expect(firstTask.sentences).toHaveLength(97);
        expect(firstTask.frames).toHaveLength(6);

        // One-word edit to heading 3 (sentences 31..45) AND append an unrelated # heading at end.
        await editHeadings("Region 3 Report", "Region 3 Revised", "Appendix");

        // Submit verdicts for all 90 sentences: 75 unaffected sentences land, only 31..45 are refused.
        const reported = await called(agent, "report_check", {
          mindId,
          task: firstTask.task,
          results: firstTask.sentences.map((s) =>
            s.text.startsWith("Metric ")
              ? { n: s.n, verdict: "supported", cites: [cite], explanation: "Stated in Terminals." }
              : { n: s.n, verdict: "nothing to check" },
          ),
        });
        expect(reported.refused, JSON.stringify(reported)).toBe(false);
        const body = reported.given as unknown as ReportedResult;
        const affected = firstTask.sentences.filter((s) => s.text.startsWith("Metric 3."));
        const affectedNumbers = affected.map((s) => s.n);
        expect(body.marked).toBe(75);
        // The edited heading is a line of the task too.
        expect(body.changed).toEqual([(affectedNumbers[0] ?? 0) - 1, ...affectedNumbers]);
        expect(body.unreported).toEqual([]);
        expect(body.next).toContain(String(affectedNumbers[0]));
        expect(body.next).toContain(String(affectedNumbers.at(-1)));

        // Re-drawing returns ONLY the 15 sentences under heading 3 with its updated heading.
        const refreshed = await called(agent, "check_mind_yourself", { mindId });
        expect(refreshed.refused).toBe(false);
        const refreshedTask = refreshed.given as unknown as FramedTask;
        expect(refreshedTask.sentences.filter((s) => s.text.startsWith("Metric "))).toHaveLength(
          15,
        );
        expect(refreshedTask.frames).toEqual([{ id: 1, heading: "Region 3 Revised" }]);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=#3973 & PR review 6119791451: in a check again that comes in pages, a sentence refused because its heading changed is given again in a later page, never counted as judged; fails_when=the next page of the check again leaves out the sentences under the edited heading
  it("gives a check again's sentences refused for an edited heading in its next page", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    try {
      const gates = " counted at every gate of the terminal through the whole year".repeat(4);
      const blocks = ["## North Report"];
      for (let b = 1; b <= 20; b++) blocks.push(`- North ${b}: carried 84,871 passengers${gates}.`);
      blocks.push("## South Report");
      for (let b = 1; b <= 100; b++)
        blocks.push(`- South ${b}: carried 84,871 passengers${gates}.`);
      const { agent, mindId, cite, editHeadings } = await headedNote(
        core,
        "Paged again",
        blocks.join("\n"),
      );
      try {
        const first = await called(agent, "check_mind_yourself", { mindId, again: true });
        expect(first.refused).toBe(false);
        const firstTask = first.given as unknown as FramedTask;
        const north = firstTask.sentences.filter((each) => /^North \d+:/.test(each.text));
        expect(north).toHaveLength(20);
        expect(firstTask.sentences.length).toBeLessThan(120);

        await editHeadings("North Report", "North Revised");
        const reported = await called(agent, "report_check", {
          mindId,
          task: firstTask.task,
          results: firstTask.sentences.map((each) =>
            /^(North|South) \d+:/.test(each.text)
              ? {
                  n: each.n,
                  verdict: "supported",
                  cites: [cite],
                  explanation: "Stated in Terminals.",
                }
              : { n: each.n, verdict: "nothing to check" },
          ),
        });
        expect(reported.refused, JSON.stringify(reported)).toBe(false);
        const northNumbers = north.map((each) => each.n);
        expect((reported.given as unknown as ReportedResult).changed).toEqual([
          (northNumbers[0] ?? 0) - 1,
          ...northNumbers,
        ]);

        const next = await called(agent, "check_mind_yourself", { mindId, again: true });
        expect(next.refused).toBe(false);
        const nextTask = next.given as unknown as FramedTask;
        expect(
          nextTask.sentences
            .filter((each) => /^North \d+:/.test(each.text))
            .map((each) => each.text),
        ).toEqual(north.map((each) => each.text));
        expect(nextTask.frames).toContainEqual(
          expect.objectContaining({ heading: "North Revised" }),
        );
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });
});
