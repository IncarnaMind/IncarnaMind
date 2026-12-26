import { readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CLAIM_CHECK_MARK, MIND_CONTENT_FIELD, NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { plainText } from "../../src/core/mindText";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readClaimCheck, storedCheck } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { statesUnitOrScale } from "../../src/shared/unitLines";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, checkReply, type Plan } from "../helpers/checks";
import type { startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { gate, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { paragraph, wordFile } from "../helpers/word";

const verdict = (kind: NonNullable<Plan["verdict"]>, rest: Omit<Plan, "verdict"> = {}): Plan => ({
  verdict: kind,
  ...rest,
});

async function startWithChecks(plans: Record<string, Plan>) {
  return startAgentsCore(checkingModel(plans, []));
}

function retype(client: MindClient, kind: "paragraph" | "heading", from: string, to: string) {
  const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  const walk = (el: Y.XmlElement): boolean => {
    if (el.nodeName === kind && plainText(el).trim() === from) {
      const text = el.toArray().find((node): node is Y.XmlText => node instanceof Y.XmlText);
      if (!text) return false;
      const raw = text.toString();
      const idx = raw.indexOf(from);
      if (idx >= 0) {
        text.delete(idx, from.length);
        text.insert(idx, to);
      } else {
        text.delete(0, text.length);
        text.insert(0, to);
      }
      return true;
    }
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlElement && walk(child)) return true;
    }
    return false;
  };
  client.doc.transact(() => {
    for (const child of fragment.toArray()) {
      if (child instanceof Y.XmlElement && walk(child)) return;
    }
    throw new Error(`No ${kind} reads ${JSON.stringify(from)}.`);
  });
}

function insertParagraphAt(client: MindClient, index: number, text: string) {
  const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  client.doc.transact(() => {
    const el = new Y.XmlElement("paragraph");
    el.setAttribute("id", crypto.randomUUID());
    const t = new Y.XmlText();
    t.insert(0, text);
    el.insert(0, [t]);
    fragment.insert(index, [el]);
  });
}

function deleteParagraphMatching(client: MindClient, match: string) {
  const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  client.doc.transact(() => {
    const items = fragment.toArray();
    for (let i = 0; i < items.length; i++) {
      const child = items[i];
      if (child instanceof Y.XmlElement && plainText(child).trim() === match) {
        fragment.delete(i, 1);
        return;
      }
    }
    throw new Error(`No paragraph reads ${JSON.stringify(match)}.`);
  });
}

/** Strips `judgedWith.units` from every stored mark to simulate a Note saved before this change. */
function stripStoredUnits(client: MindClient) {
  const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  const walk = (el: Y.XmlElement) => {
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlElement) {
        walk(child);
        continue;
      }
      if (!(child instanceof Y.XmlText)) continue;
      let offset = 0;
      for (const op of child.toDelta() as Array<{
        insert?: string | object;
        attributes?: Record<string, unknown>;
      }>) {
        const len = typeof op.insert === "string" ? op.insert.length : 1;
        const raw = op.attributes?.[CLAIM_CHECK_MARK];
        const parsed = readClaimCheck(raw);
        if (parsed?.judgedWith?.units !== undefined) {
          const { units: _units, ...rest } = parsed.judgedWith;
          const next = {
            ...parsed,
            judgedWith: Object.keys(rest).length > 0 ? rest : undefined,
          };
          child.format(offset, len, { [CLAIM_CHECK_MARK]: storedCheck(next) });
        }
        offset += len;
      }
    }
  };
  client.doc.transact(() => {
    for (const child of fragment.toArray()) {
      if (child instanceof Y.XmlElement) walk(child);
    }
  });
}

async function shownStates(core: ReturnType<typeof startCore>, mindId: string) {
  const reasons = await liveMarkReasons(core, mindId);
  const out: Record<string, string> = {};
  for (const r of reasons) {
    out[r.text] = r.why ? `${r.state} (${r.why})` : r.state;
  }
  return out;
}

async function liveMarkReasons(core: ReturnType<typeof startCore>, mindId: string) {
  const client = await connectToMind(core, mindId);
  const blocks = readMind(client);
  const results: Array<{ text: string; state: string; why?: string }> = [];
  const { claimCheckShown } = await import("../../src/shared/claimChecks");
  const { versionsNow } = await import("../../src/shared/readAlike");
  const docs = await core.listDocuments();
  const versions = versionsNow(docs);
  const mind = (await core.listMinds()).find((m) => m.id === mindId);
  const judged = await core.judgedWithNow(mindId);
  for (const span of claimSpans(blocks, null)) {
    const shown = claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: mind?.folderId ?? null,
      scope: null,
      judgedWith: () => judged.lines[span.check.id] ?? null,
    });
    results.push({
      text: span.sentence.text,
      state: shown.state,
      ...(shown.state === "needs-recheck" && { why: shown.why }),
    });
  }
  return results;
}

describe("Verdicts that outlive their basis", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  describe("Unit and scale statement recognition", () => {
    // protects=statesUnitOrScale recognises standalone and prose unit/scale statements in English and Chinese while ignoring claims that state figures or ordinary prose; fails_when=a unit statement is missed or a claim with figures is misclassified as a unit line
    it("recognises English and Chinese unit/scale statements and ignores prose claims", () => {
      expect(statesUnitOrScale("All amounts below are in USD thousands.")).toBe(true);
      expect(statesUnitOrScale("All amounts below are in USD millions.")).toBe(true);
      expect(statesUnitOrScale("单位：万元")).toBe(true);
      expect(statesUnitOrScale("以下金额单位为千美元")).toBe(true);
      expect(statesUnitOrScale("以下金额单位为百万美元。")).toBe(true);
      expect(statesUnitOrScale("(in thousands)")).toBe(true);
      expect(statesUnitOrScale("North berth revenue was 450.")).toBe(false);
      expect(statesUnitOrScale("North berth revenue was 450 in USD thousands.")).toBe(false);
      expect(statesUnitOrScale("The harbour is open all year.")).toBe(false);
      expect(statesUnitOrScale("Draft reviewed on Monday.")).toBe(false);
    });
  });

  describe("Unit/scale lines above figure-bearing sentences in Notes", () => {
    const CLAIM = "North berth revenue was 450.";
    const NON_FIGURE = "The harbour is open all year.";
    const ORDINARY = "Draft reviewed on Monday.";

    const setUpNote = async (unitLine: string, underHeading: boolean) => {
      const sources = await createSourceFolder();
      const plans: Record<string, Plan> = {
        [CLAIM]: verdict("supported", {
          quote: "North berth revenue was $450,000.",
          says: "Matches $450,000.",
        }),
        [NON_FIGURE]: verdict("supported", {
          quote: "The harbour is open all year.",
          says: "Matches the source.",
        }),
      };
      const { core } = await startWithChecks(plans);
      await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Harbour.txt",
          "North berth revenue was $450,000. The harbour is open all year.\n",
        ),
      ]);
      const mind = await core.createMind({ title: "Harbour report" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        ...(underHeading ? [heading(2, "Operations")] : []),
        note(ORDINARY),
        note(unitLine),
        note(CLAIM),
        note(NON_FIGURE),
      ]);
      await client.settled();
      const checked = await core.checkMind({
        requestId: crypto.randomUUID(),
        mindId: mind.id,
        mode: "all",
      });
      expect(checked.kind).toBe("checked");
      return { core, mind, client };
    };

    // protects=editing, deleting, or inserting a same-section or headingless unit/scale line in English or Chinese invalidates figure-bearing sentences below it while keeping non-figure sentences and ordinary prose edits valid; fails_when=a figure sentence stays Supported after a unit change or a non-figure sentence goes stale
    it("invalidates figure sentences (and keeps non-figure sentences) on English and Chinese unit-line edits", async () => {
      for (const { before, after, underHeading } of [
        {
          before: "All amounts below are in USD thousands.",
          after: "All amounts below are in USD millions.",
          underHeading: false,
        },
        {
          before: "All amounts below are in USD thousands.",
          after: "All amounts below are in USD millions.",
          underHeading: true,
        },
        { before: "单位：万元", after: "单位：亿元", underHeading: true },
        { before: "以下金额单位为千美元", after: "以下金额单位为百万美元", underHeading: false },
      ]) {
        const { core, mind, client } = await setUpNote(before, underHeading);
        try {
          // Editing an ordinary non-unit paragraph above keeps everything Supported.
          retype(client, "paragraph", ORDINARY, "Draft reviewed on Tuesday.");
          await client.settled();
          expect(await shownStates(core, mind.id)).toMatchObject({
            [CLAIM]: "supported",
            [NON_FIGURE]: "supported",
          });

          // Editing the unit/scale line invalidates CLAIM (has figure) but NOT NON_FIGURE.
          retype(client, "paragraph", before, after);
          await client.settled();
          const afterEdit = await liveMarkReasons(core, mind.id);
          expect(afterEdit.find((r) => r.text === CLAIM)).toMatchObject({
            state: "needs-recheck",
            why: "context",
          });
          expect(afterEdit.find((r) => r.text === NON_FIGURE)).toMatchObject({
            state: "supported",
          });

          // Reverting the unit line brings CLAIM back to Supported.
          retype(client, "paragraph", after, before);
          await client.settled();
          expect(await shownStates(core, mind.id)).toMatchObject({
            [CLAIM]: "supported",
            [NON_FIGURE]: "supported",
          });

          // Deleting the unit line invalidates CLAIM but NOT NON_FIGURE.
          deleteParagraphMatching(client, before);
          await client.settled();
          expect(
            (await liveMarkReasons(core, mind.id)).find((r) => r.text === CLAIM),
          ).toMatchObject({ state: "needs-recheck", why: "context" });
          expect(
            (await liveMarkReasons(core, mind.id)).find((r) => r.text === NON_FIGURE),
          ).toMatchObject({ state: "supported" });
        } finally {
          await core.close();
        }
      }
    }, 60_000);

    // protects=editing a unit statement in an earlier bullet list item invalidates a figure-bearing item below it in the same list; fails_when=scanning only before the outer list misses unit statements inside the list
    it("invalidates a figure sentence in a list when an earlier item's unit statement changes", async () => {
      const sources = await createSourceFolder();
      const { core } = await startWithChecks({
        [CLAIM]: verdict("supported", { quote: "North berth revenue was 450 thousand." }),
        [NON_FIGURE]: verdict("supported", { quote: "The harbour is open all year." }),
      });
      try {
        await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Harbour.txt",
            "North berth revenue was 450 thousand. The harbour is open all year.\n",
          ),
        ]);
        const mind = await core.createMind({ title: "List Units Note" });
        const client = await connectToMind(core, mind.id);
        const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
        client.doc.transact(() => {
          fragment.delete(0, fragment.length);
          const list = new Y.XmlElement("bulletList");
          fragment.insert(0, [list]);
          for (const line of ["All amounts below are in USD thousands.", CLAIM, NON_FIGURE]) {
            const item = new Y.XmlElement("listItem");
            const p = new Y.XmlElement("paragraph");
            p.setAttribute("id", crypto.randomUUID());
            p.insert(0, [new Y.XmlText(line)]);
            item.insert(0, [p]);
            list.insert(list.length, [item]);
          }
        });
        await client.settled();

        const checked = await core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
        });
        expect(checked.kind).toBe("checked");
        expect(await shownStates(core, mind.id)).toMatchObject({
          [CLAIM]: "supported",
          [NON_FIGURE]: "supported",
        });

        retype(
          client,
          "paragraph",
          "All amounts below are in USD thousands.",
          "All amounts below are in USD millions.",
        );
        await client.settled();

        const afterEdit = await liveMarkReasons(core, mind.id);
        expect(afterEdit.find((r) => r.text === CLAIM)).toMatchObject({
          state: "needs-recheck",
          why: "context",
        });
        expect(afterEdit.find((r) => r.text === NON_FIGURE)).toMatchObject({
          state: "supported",
        });
      } finally {
        await core.close();
      }
    }, 30_000);

    // protects=inserting a unit/scale line above a figure sentence checked with none invalidates the figure sentence without touching non-figure sentences; fails_when=adding a scale header above checked bare digits leaves them Supported
    it("invalidates a figure sentence when a unit line is added above it", async () => {
      const sources = await createSourceFolder();
      const { core } = await startWithChecks({
        [CLAIM]: verdict("supported", { quote: "North berth revenue was 450." }),
        [NON_FIGURE]: verdict("supported", { quote: "The harbour is open all year." }),
      });
      try {
        await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Harbour.txt",
            "North berth revenue was 450. The harbour is open all year.\n",
          ),
        ]);
        const mind = await core.createMind({ title: "Plain note" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(CLAIM), note(NON_FIGURE)]);
        await client.settled();
        await core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
        });
        expect(await shownStates(core, mind.id)).toMatchObject({
          [CLAIM]: "supported",
          [NON_FIGURE]: "supported",
        });

        insertParagraphAt(client, 0, "All amounts below are in USD millions.");
        await client.settled();
        const reasons = await liveMarkReasons(core, mind.id);
        expect(reasons.find((r) => r.text === CLAIM)).toMatchObject({
          state: "needs-recheck",
          why: "context",
        });
        expect(reasons.find((r) => r.text === NON_FIGURE)).toMatchObject({ state: "supported" });
      } finally {
        await core.close();
      }
    }, 60_000);

    // protects=results stored before this change (without judgedWith.units) stay valid across an update even in a Note containing a unit line; fails_when=upgrading invalidates previously stored Supported verdicts
    it("keeps results stored before this change valid across an update", async () => {
      const { core, mind, client } = await setUpNote(
        "All amounts below are in USD thousands.",
        false,
      );
      try {
        stripStoredUnits(client);
        await client.settled();
        expect(await shownStates(core, mind.id)).toMatchObject({
          [CLAIM]: "supported",
          [NON_FIGURE]: "supported",
        });
        expect((await core.planMindCheck(mind.id, "changed")).kind).toBe("unchanged");
      } finally {
        await core.close();
      }
    }, 60_000);

    // protects=an outside AI checking a Note receives a same-section unit/scale line in frame.above and its landed figure result invalidates when that unit line changes; fails_when=the outside AI misses the unit line or its result stays Supported after editing it
    it("sends same-section unit lines to outside AI checks and invalidates on edit", async () => {
      const { core } = await startAgentsCore(checkingModel({}, []), undefined, {
        modelSetUp: false,
      });
      try {
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Harbour.txt",
            "North berth revenue was $450,000. The harbour is open all year.\n",
          ),
        ]);
        if (!doc) throw new Error("Missing doc.");
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
        await core.assignDocumentGroup(doc.id, folder.id);
        await core.setAgentsEnabled(true);
        const { launch } = await core.connectAgent({
          name: "Claude Code",
          folderIds: [folder.id],
          propose: true,
        });
        const agent = await connectLegacyAgent(launch);
        const created = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Outside note",
              folderId: folder.id,
              markdown: `All amounts below are in USD thousands.\n\n${CLAIM}\n\n${NON_FIGURE}`,
            },
          }),
        );
        const mind = { id: created.mindId };
        const client = await connectToMind(core, mind.id);
        await client.settled();
        try {
          const { passages } = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({ name: "search", arguments: { query: "North berth revenue" } }),
          );
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: [
                  { passageId: passages[0]?.passageId, quote: "North berth revenue was $450,000." },
                  { passageId: passages[0]?.passageId, quote: "The harbour is open all year." },
                ],
              },
            }),
          );
          const task = structured<{
            task: string;
            frames?: Array<{ id: string; above?: string }>;
            sentences: Array<{ n: number; text: string; frame?: string }>;
          }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: mind.id },
            }),
          );
          const claimItem = task.sentences.find((s) => s.text === CLAIM);
          const nonFigItem = task.sentences.find((s) => s.text === NON_FIGURE);
          expect(claimItem).toBeDefined();
          expect(nonFigItem).toBeDefined();
          const claimFrame = task.frames?.find((f) => f.id === claimItem?.frame);
          expect(claimFrame?.above ?? "").toContain("All amounts below are in USD thousands.");
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: task.task,
              results: [
                {
                  n: claimItem?.n,
                  verdict: "supported",
                  says: "Matches $450,000.",
                  cites: [citations[0]?.cite],
                },
                {
                  n: nonFigItem?.n,
                  verdict: "supported",
                  says: "Matches source.",
                  cites: [citations[1]?.cite],
                },
              ],
            },
          });
          expect(await shownStates(core, mind.id)).toMatchObject({
            [CLAIM]: "supported",
            [NON_FIGURE]: "supported",
          });

          retype(
            client,
            "paragraph",
            "All amounts below are in USD thousands.",
            "All amounts below are in USD millions.",
          );
          await client.settled();
          const reasons = await liveMarkReasons(core, mind.id);
          expect(reasons.find((r) => r.text === CLAIM)).toMatchObject({
            state: "needs-recheck",
            why: "context",
          });
          expect(reasons.find((r) => r.text === NON_FIGURE)).toMatchObject({
            state: "supported",
          });
        } finally {
          await agent.close();
        }
      } finally {
        await core.close();
      }
    }, 60_000);
  });

  describe("New versions of checked files (Word, PDF, deck, workbook)", () => {
    const CLAIM = "North berth revenue was 450.";
    const NON_FIGURE = "The harbour is open all year.";

    const runFileCheck = async (
      core: ReturnType<typeof startCore>,
      documentId: string,
    ): Promise<string> => {
      const started = await core.checkItem({
        item: { kind: "file", documentId },
        requestId: crypto.randomUUID(),
      });
      if (started.kind !== "app") {
        throw new Error(`Unexpected checkItem result: ${JSON.stringify(started)}`);
      }
      return started.targetId;
    };

    const readCarried = async (
      core: ReturnType<typeof startCore>,
      documentId: string,
    ): Promise<Record<string, string>> => {
      const doc = await core.readCheckDoc({ kind: "file", documentId });
      if (!doc) return {};
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, doc.state);
      const client = { doc: ydoc, blocks: ydoc.getXmlFragment(MIND_CONTENT_FIELD) } as MindClient;
      const out: Record<string, string> = {};
      for (const span of claimSpans(readMind(client), null)) {
        out[span.sentence.text] = span.check.state;
      }
      ydoc.destroy();
      return out;
    };

    // protects=v2 of a checked Word file does not carry Supported for a figure sentence when a same-section unit line changes, while carrying non-figure sentences; fails_when=the figure sentence is carried onto v2 under a different scale
    it("does not carry figure verdicts across Word v2 when a same-section unit line changes", async () => {
      const sources = await createSourceFolder();
      let phase: "v1" | "v2" = "v1";
      const { core } = await startWithChecks({
        [CLAIM]: {
          reply: (call) =>
            checkReply(call, {
              [CLAIM]:
                phase === "v1"
                  ? verdict("supported", { quote: "North berth revenue was $450,000." })
                  : verdict("unsupported", { says: "Scale changed to millions." }),
            }),
        },
        [NON_FIGURE]: verdict("supported", { quote: "The harbour is open all year." }),
      });
      try {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
        const [source] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Source.txt",
            "North berth revenue was $450,000. The harbour is open all year.\n",
          ),
        ]);
        if (!source) throw new Error("Missing source.");
        await core.assignDocumentGroup(source.id, folder.id);

        const reportPath = join(sources, "Report.docx");
        await writeFile(
          reportPath,
          wordFile({
            body: [
              paragraph("All amounts below are in USD thousands."),
              paragraph(CLAIM),
              paragraph(NON_FIGURE),
            ].join(""),
          }),
        );
        const [report] = await addAndProcess(core, [reportPath]);
        if (!report) throw new Error("Missing report.");
        await core.assignDocumentGroup(report.id, folder.id);

        await runFileCheck(core, report.id);
        const v1States = await readCarried(core, report.id);
        expect(v1States[CLAIM]).toBe("supported");
        expect(v1States[NON_FIGURE]).toBe("supported");

        phase = "v2";
        await writeFile(
          reportPath,
          wordFile({
            body: [
              paragraph("All amounts below are in USD millions."),
              paragraph(CLAIM),
              paragraph(NON_FIGURE),
            ].join(""),
          }),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [report.id]);

        await runFileCheck(core, report.id);
        const v2States = await readCarried(core, report.id);
        expect(v2States[CLAIM]).toBe("unsupported");
        expect(v2States[NON_FIGURE]).toBe("supported");
      } finally {
        await core.close();
      }
    }, 60_000);

    // protects=v2 of a checked PDF file does not carry Supported for a figure sentence when a unit line above it changes, while carrying non-figure sentences; fails_when=a PDF figure verdict is carried across a scale change
    it("does not carry figure verdicts across PDF v2 when a unit line changes", async () => {
      const sources = await createSourceFolder();
      let phase: "v1" | "v2" = "v1";
      const { core } = await startWithChecks({
        [CLAIM]: {
          reply: (call) =>
            checkReply(call, {
              [CLAIM]:
                phase === "v1"
                  ? verdict("supported", { quote: "North berth revenue was $450,000." })
                  : verdict("unsupported", { says: "Scale changed to millions." }),
            }),
        },
        [NON_FIGURE]: verdict("supported", { quote: "The harbour is open all year." }),
      });
      try {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
        const [source] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Source.txt",
            "North berth revenue was $450,000. The harbour is open all year.\n",
          ),
        ]);
        if (!source) throw new Error("Missing source.");
        await core.assignDocumentGroup(source.id, folder.id);

        const pdfPath = join(sources, "Report.pdf");
        await writeFile(
          pdfPath,
          buildPdf([{ lines: ["All amounts below are in USD thousands.", CLAIM, NON_FIGURE] }]),
        );
        const [report] = await addAndProcess(core, [pdfPath]);
        if (!report) throw new Error("Missing PDF.");
        await core.assignDocumentGroup(report.id, folder.id);

        await runFileCheck(core, report.id);
        const v1States = await readCarried(core, report.id);
        expect(v1States[CLAIM]).toBe("supported");
        expect(v1States[NON_FIGURE]).toBe("supported");

        phase = "v2";
        await writeFile(
          pdfPath,
          buildPdf([{ lines: ["All amounts below are in USD millions.", CLAIM, NON_FIGURE] }]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [report.id]);

        await runFileCheck(core, report.id);
        const v2States = await readCarried(core, report.id);
        expect(v2States[CLAIM]).toBe("unsupported");
        expect(v2States[NON_FIGURE]).toBe("supported");
      } finally {
        await core.close();
      }
    }, 60_000);

    // protects=v2 of a checked deck and workbook do not carry Supported across a unit-line change on the slide or sheet; fails_when=a slide or workbook figure is carried onto v2 after its unit line changed
    it("does not carry figure verdicts across deck or workbook v2 when a unit line changes", async () => {
      const sources = await createSourceFolder();
      let phase: "v1" | "v2" = "v1";
      const { core } = await startWithChecks({
        [CLAIM]: {
          reply: (call) =>
            checkReply(call, {
              [CLAIM]:
                phase === "v1"
                  ? verdict("supported", { quote: "North berth revenue was $450,000." })
                  : verdict("unsupported", { says: "Scale changed to millions." }),
            }),
        },
        "North — Revenue: 450": {
          reply: (call) =>
            checkReply(call, {
              "North — Revenue: 450":
                phase === "v1"
                  ? verdict("supported", { quote: "North berth revenue was $450,000." })
                  : verdict("unsupported", { says: "Scale changed to millions." }),
            }),
        },
      });
      try {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
        const [source] = await addAndProcess(core, [
          await writeSourceFile(sources, "Source.txt", "North berth revenue was $450,000.\n"),
        ]);
        if (!source) throw new Error("Missing source.");
        await core.assignDocumentGroup(source.id, folder.id);

        const deckPath = join(sources, "Deck.pptx");
        await writeFile(
          deckPath,
          plainDeck([
            {
              title: "Summary",
              lines: ["All amounts below are in USD thousands.", CLAIM],
            },
          ]),
        );
        const [deck] = await addAndProcess(core, [deckPath]);
        if (!deck) throw new Error("Missing deck.");
        await core.assignDocumentGroup(deck.id, folder.id);
        await runFileCheck(core, deck.id);
        expect((await readCarried(core, deck.id))[CLAIM]).toBe("supported");

        phase = "v2";
        await writeFile(
          deckPath,
          plainDeck([
            {
              title: "Summary",
              lines: ["All amounts below are in USD millions.", CLAIM],
            },
          ]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [deck.id]);
        await runFileCheck(core, deck.id);
        expect((await readCarried(core, deck.id))[CLAIM]).toBe("unsupported");

        phase = "v1";
        const sheetPath = join(sources, "Model.xlsx");
        await writeFile(
          sheetPath,
          xlsxOf([
            {
              name: "Plan",
              rows: [
                ["All amounts below are in USD thousands."],
                ["Site", "Revenue"],
                ["North", 450],
              ],
            },
          ]),
        );
        const [sheet] = await addAndProcess(core, [sheetPath]);
        if (!sheet) throw new Error("Missing sheet.");
        await core.assignDocumentGroup(sheet.id, folder.id);
        await runFileCheck(core, sheet.id);
        expect(Object.values(await readCarried(core, sheet.id))).toContain("supported");

        phase = "v2";
        await writeFile(
          sheetPath,
          xlsxOf([
            {
              name: "Plan",
              rows: [
                ["All amounts below are in USD millions."],
                ["Site", "Revenue"],
                ["North", 450],
              ],
            },
          ]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [sheet.id]);
        await runFileCheck(core, sheet.id);
        expect(Object.values(await readCarried(core, sheet.id))).not.toContain("supported");
      } finally {
        await core.close();
      }
    }, 60_000);
  });

  describe("Don't cite this Document (setNotCited)", () => {
    const CLAIM = "North berth revenue was 450 in 2025.";

    // protects=marking a backing Document Not cited invalidates verdicts resting on it across Note, plan, Check record, and Word export with plain English/Chinese reasons, taking the mark off restores them, and marking a Document that was only read changes nothing; fails_when=any surface keeps Supported after setNotCited(true), fails to recover after setNotCited(false), or invalidates for an unrelated read-only Document
    it("invalidates resting verdicts across Note, plan, record, and export, recovers on unmark, and ignores read-only Documents", async () => {
      const sources = await createSourceFolder();
      const { core } = await startWithChecks({
        [CLAIM]: verdict("supported", { quote: CLAIM, says: "Matches Harbour." }),
      });
      try {
        const [backing, other] = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour.txt", `${CLAIM}\n`),
          await writeSourceFile(
            sources,
            "Weather.txt",
            "Winter fog reduced visibility on three mornings.\n",
          ),
        ]);
        if (!backing || !other) throw new Error("Missing source docs.");
        const mind = await core.createMind({ title: "Report" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(CLAIM)]);
        await client.settled();
        await core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
        });

        // Marking an unrelated Document (not relied on) Not cited changes nothing.
        await core.setNotCited(other.id, true);
        expect((await core.planMindCheck(mind.id, "changed")).kind).toBe("unchanged");
        expect(await shownStates(core, mind.id)).toMatchObject({ [CLAIM]: "supported" });

        // Restore other so the Library still has a citeable Document when backing becomes Not cited.
        await core.setNotCited(other.id, false);
        await core.setNotCited(backing.id, true);

        expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({
          state: "needs-recheck",
          why: "document-not-cited",
        });
        expect((await core.planMindCheck(mind.id, "changed")).kind).toBe("ready");
        const savedRecord = await core.saveCheckRecord(mind.id);
        if (savedRecord.status !== "saved") {
          throw new Error(`Expected saved check record, got ${savedRecord.status}.`);
        }
        const csvPath = savedRecord.file.path.endsWith(".csv")
          ? savedRecord.file.path
          : savedRecord.file.path.replace(/\.pdf$/i, ".csv");
        const csv = await readFile(csvPath, "utf8");
        expect(csv).not.toContain(",Supported,");
        expect(csv).toContain("Needs re-check");

        // Word export comment uses the English not-cited wording (not deleted).
        const enExport = await core.exportMind(mind.id, {
          format: "docx",
          commentFailedChecks: true,
        });
        expect(enExport.sentenceChecks?.needsRecheck).toBe(1);
        const enComments = unzip(enExport.data).get("word/comments.xml");
        expect(enComments?.toString("utf8")).toContain(
          translate("en", "export.comment.sentence.needs-recheck.document-not-cited"),
        );
        expect(enComments?.toString("utf8")).not.toContain("was deleted");

        // Chinese interface comment uses the Chinese not-cited wording.
        await core.updateSettings({ user: { language: "zh-CN" } });
        const zhExport = await core.exportMind(mind.id, {
          format: "docx",
          commentFailedChecks: true,
        });
        const zhComments = unzip(zhExport.data).get("word/comments.xml");
        expect(zhComments?.toString("utf8")).toContain(
          translate("zh-CN", "export.comment.sentence.needs-recheck.document-not-cited"),
        );

        // Taking the Not cited mark off brings the verdict back as it was.
        await core.updateSettings({ user: { language: "en" } });
        await core.setNotCited(backing.id, false);
        expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "supported" });
        expect((await core.planMindCheck(mind.id, "changed")).kind).toBe("unchanged");
        expect(await shownStates(core, mind.id)).toMatchObject({ [CLAIM]: "supported" });
      } finally {
        await core.close();
      }
    }, 60_000);

    // protects=when a Linked-folder Document that a Note verdict rests on is handed over by an AI (setting not_cited=1), the verdict asks to be checked again, and when the hand-over is refused (clearing not_cited back to 0), the verdict comes back as Supported; fails_when=refusal leaves the verdict stale or acceptance leaves it Supported
    it("invalidates while a Linked-folder file is handed over and restores when the hand-over is refused", async () => {
      const held = gate();
      const draftClaim = "The east beacon flashes every six seconds.";
      const plans: Record<string, Plan> = {
        [draftClaim]: {
          reply: (call: ModelCall) => ({
            ...checkReply(call, {
              [draftClaim]: verdict("supported", { quote: draftClaim }),
            }),
            pause: { after: 0, until: held.shut, reached: held.reached },
          }),
        },
        [CLAIM]: verdict("supported", { quote: CLAIM }),
      };
      const set = await started([], { plans, folders: ["Other"] });
      const { core, coast, writer, files, more } = set;
      try {
        const extraSources = await createSourceFolder();
        const [beaconDoc] = await addAndProcess(core, [
          await writeSourceFile(extraSources, "Beacon.txt", `${draftClaim}\n`),
        ]);
        if (!beaconDoc) throw new Error("Missing beacon source.");
        await core.assignDocumentGroup(beaconDoc.id, coast.id);
        await linkWithoutFolder(core, files);
        await core.updateAgent(writer.pairing.id, { folderIds: [coast.id, NOT_IN_A_FOLDER_ID] });
        const draftPath = join(files, "Harbour draft.docx");
        await writeFile(
          draftPath,
          wordFile({ body: [paragraph(CLAIM), paragraph(draftClaim)].join("") }),
        );
        await core.reconcileDocuments();
        const doc = (await core.listDocuments()).find((each) => each.name === "Harbour draft");
        if (!doc) throw new Error("Missing Linked-folder Document.");
        await waitForProcessing(core, [doc.id]);
        await core.assignDocumentGroup(doc.id, coast.id);

        const mind = await core.createMind({ title: "Note", folderId: coast.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(CLAIM)]);
        await client.settled();
        await core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
        });
        expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "supported" });

        const agent = await connectLegacyAgent(writer.launch);
        try {
          const afterConnect = new Date(Date.now() + 2_000);
          await utimes(draftPath, afterConnect, afterConnect);
          const asked = handOver(agent, { path: draftPath, folderId: coast.id });
          await Promise.race([
            held.at,
            asked.then((r) => {
              throw new Error(`handOver ended before pause: ${JSON.stringify(r)}`);
            }),
          ]);
          // While handed over, the Document is marked not_cited -> resting verdict asks to recheck.
          expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({
            state: "needs-recheck",
            why: "document-not-cited",
          });
          // Revoking Folder reach refuses the hand-over and restores not_cited = 0 -> verdict returns.
          await core.updateAgent(writer.pairing.id, { folderIds: more.map((each) => each.id) });
          held.open();
          const refused = await asked;
          expect(refused.isError).toBe(true);
          expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "supported" });
        } finally {
          await agent.close();
        }
      } finally {
        await core.close();
      }
    }, 60_000);
  });

  describe("Checkpoint restore mid-check", () => {
    // protects=restoring a Checkpoint saved while a check was in flight settles checking marks to stopped instead of leaving them stuck checking; fails_when=a restored Checkpoint leaves a mark in state "checking"
    it("settles checking marks left in a restored Checkpoint", async () => {
      const sources = await createSourceFolder();
      const CLAIM = "North berth revenue was 450 in 2025.";
      let release!: () => void;
      let notifyEntered!: () => void;
      const reached = new Promise<void>((resolve) => {
        notifyEntered = resolve;
      });
      const gatePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { core } = await startWithChecks({
        [CLAIM]: {
          reply: () => {
            notifyEntered();
            return {
              text: "Verdict: supported\nExplanation: Matches.\nEvidence: [1]",
              pause: { after: 0, until: gatePromise },
            };
          },
        },
      });
      try {
        await addAndProcess(core, [await writeSourceFile(sources, "Harbour.txt", `${CLAIM}\n`)]);
        const mind = await core.createMind({ title: "Mid-check" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(CLAIM)]);
        await client.settled();

        const running = core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
        });
        await reached;
        const cp = await core.saveCheckpoint(mind.id, "export");
        release();
        await running;

        await core.restoreCheckpoint(mind.id, cp.id);
        await client.settled();
        const reasons = await liveMarkReasons(core, mind.id);
        expect(reasons.some((r) => r.state === "checking")).toBe(false);
        expect(reasons[0]).toMatchObject({ state: "not-checked" });
      } finally {
        await core.close();
      }
    }, 60_000);
  });

  it("keeps a watched numeral verdict when an unsent unit line changes", async () => {
    const unit = "All amounts below are in USD thousands.";
    const sentence = "North berth revenue was 450.";
    const calls: ModelCall[] = [];
    const { core } = await startAgentsCore(
      checkingModel(
        {
          [sentence]: verdict("contradicted", {
            quote: "North berth revenue was 900.",
            says: "The source says 900.",
          }),
        },
        calls,
      ),
    );
    try {
      const sources = await createSourceFolder();
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
      const [cited, other] = await addAndProcess(core, [
        await writeSourceFile(sources, "A.txt", `${sentence}\n`),
        await writeSourceFile(sources, "B.txt", "North berth revenue was 900.\n"),
      ]);
      if (!cited || !other) throw new Error("Missing Documents.");
      await core.assignDocumentGroup(cited.id, folder.id);
      await core.assignDocumentGroup(other.id, folder.id);
      const found = await core.searchEvidence(sentence, {
        scope: { folderIds: [folder.id], tagIds: [], documentIds: [] },
      });
      const passage = found.passages.find((p) => p.documentId === cited.id);
      if (!passage) throw new Error("Missing passage.");
      const mind = await core.createMind({ title: "Watch", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(unit), note(sentence)]);
      client.doc.transact(() => {
        const p = client.blocks.get(1);
        if (!(p instanceof Y.XmlElement)) throw new Error("Missing paragraph.");
        const cite = new Y.XmlElement("citation");
        for (const [key, value] of Object.entries({
          id: crypto.randomUUID(),
          passageId: passage.passageId,
          documentId: cited.id,
          documentName: cited.name,
          contentHash: cited.contentHash,
          quote: sentence,
          check: "found",
        }))
          cite.setAttribute(key, value);
        p.push([cite]);
      });
      await client.settled();
      const watched = await core.checkContradictions({
        requestId: crypto.randomUUID(),
        mindId: mind.id,
      });
      expect(watched).toMatchObject({ kind: "checked", contradicted: 1 });
      expect(calls.some((call) => call.prompt.includes(unit))).toBe(false);
      expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "contradicted" });
      retype(client, "paragraph", unit, "All amounts below are in USD millions.");
      await client.settled();
      expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "contradicted" });
    } finally {
      await core.close();
    }
  }, 60_000);

  it("rechecks a watched numeral when the unit in its paragraph changes", async () => {
    const unit = "All amounts below are in USD thousands.";
    const sentence = "North berth revenue was 450.";
    const calls: ModelCall[] = [];
    const { core } = await startAgentsCore(
      checkingModel(
        {
          [sentence]: verdict("contradicted", {
            quote: "North berth revenue was 900.",
            says: "The source says 900.",
          }),
        },
        calls,
      ),
    );
    try {
      const sources = await createSourceFolder();
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
      const [cited, other] = await addAndProcess(core, [
        await writeSourceFile(sources, "A.txt", `${sentence}\n`),
        await writeSourceFile(sources, "B.txt", "North berth revenue was 900.\n"),
      ]);
      if (!cited || !other) throw new Error("Missing Documents.");
      await core.assignDocumentGroup(cited.id, folder.id);
      await core.assignDocumentGroup(other.id, folder.id);
      const found = await core.searchEvidence(sentence, {
        scope: { folderIds: [folder.id], tagIds: [], documentIds: [] },
      });
      const passage = found.passages.find((p) => p.documentId === cited.id);
      if (!passage) throw new Error("Missing passage.");
      const mind = await core.createMind({ title: "Watch", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(`${unit}\n${sentence}`)]);
      client.doc.transact(() => {
        const p = client.blocks.get(0);
        if (!(p instanceof Y.XmlElement)) throw new Error("Missing paragraph.");
        const cite = new Y.XmlElement("citation");
        for (const [key, value] of Object.entries({
          id: crypto.randomUUID(),
          passageId: passage.passageId,
          documentId: cited.id,
          documentName: cited.name,
          contentHash: cited.contentHash,
          quote: sentence,
          check: "found",
        }))
          cite.setAttribute(key, value);
        p.push([cite]);
      });
      await client.settled();
      const watched = await core.checkContradictions({
        requestId: crypto.randomUUID(),
        mindId: mind.id,
      });
      expect(watched).toMatchObject({ kind: "checked", contradicted: 1 });
      expect(calls.some((call) => call.prompt.includes(unit))).toBe(true);
      expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "contradicted" });
      client.doc.transact(() => {
        const paragraph = client.blocks.get(0);
        const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
        if (!(text instanceof Y.XmlText)) throw new Error("Missing paragraph text.");
        text.delete(0, unit.length);
        text.insert(0, "All amounts below are in USD millions.");
      });
      await client.settled();
      expect((await liveMarkReasons(core, mind.id))[0]).toMatchObject({ state: "needs-recheck" });
    } finally {
      await core.close();
    }
  }, 60_000);

  describe("Contradiction watch with repeated sentences", () => {
    // protects=watch.ts places a contradiction mark on the cited second occurrence when a paragraph repeats the same sentence twice; fails_when=the contradiction mark lands on the uncited first occurrence at offset 0
    it("marks the cited second occurrence when a paragraph repeats the same sentence", async () => {
      const sources = await createSourceFolder();
      const SENTENCE = "North berth revenue was 450.";
      const { core } = await startWithChecks({
        [SENTENCE]: verdict("contradicted", {
          quote: "North berth revenue was 900.",
          says: "The other document says 900.",
        }),
      });
      try {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "Harbour." });
        const [citedDoc, otherDoc] = await addAndProcess(core, [
          await writeSourceFile(sources, "A.txt", `${SENTENCE}\n`),
          await writeSourceFile(sources, "B.txt", "North berth revenue was 900.\n"),
        ]);
        if (!citedDoc || !otherDoc) throw new Error("Missing docs.");
        await core.assignDocumentGroup(citedDoc.id, folder.id);
        await core.assignDocumentGroup(otherDoc.id, folder.id);

        const found = await core.searchEvidence("North berth revenue was 450", {
          scope: { folderIds: [folder.id], tagIds: [], documentIds: [] },
        });
        const passage = found.passages.find((p) => p.documentId === citedDoc.id);
        if (!passage) throw new Error("Missing passage.");

        const mind = await core.createMind({ title: "Duplicate sentence", folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        client.doc.transact(() => {
          const fragment = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
          const p = new Y.XmlElement("paragraph");
          p.setAttribute("id", crypto.randomUUID());
          const t = new Y.XmlText();
          t.insert(0, `${SENTENCE} ${SENTENCE}`);
          const cite = new Y.XmlElement("citation");
          cite.setAttribute("id", crypto.randomUUID());
          cite.setAttribute("passageId", passage.passageId);
          cite.setAttribute("documentId", citedDoc.id);
          cite.setAttribute("documentName", citedDoc.name);
          cite.setAttribute("contentHash", citedDoc.contentHash);
          cite.setAttribute("quote", SENTENCE);
          cite.setAttribute("check", "found");
          p.insert(0, [t, cite]);
          fragment.insert(0, [p]);
        });
        await client.settled();

        const watched = await core.checkContradictions({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
        });
        expect(watched).toMatchObject({ kind: "checked", contradicted: 1 });

        const fresh = await connectToMind(core, mind.id);
        const spans = claimSpans(readMind(fresh), null);
        expect(spans).toHaveLength(1);
        expect(spans[0]?.check.state).toBe("contradicted");
        expect(spans[0]?.from).toBeGreaterThanOrEqual(1 + SENTENCE.length);
      } finally {
        await core.close();
      }
    }, 60_000);
  });
});
