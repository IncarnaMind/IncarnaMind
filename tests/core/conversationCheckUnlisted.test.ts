/**
 * What a Note's Check card counts with no result of its own sentence to list: an Analysis's table,
 * and a Citation whose words aren't found. The conversation counts them by the same reading (#4138
 * box 2), in English and Chinese.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE, type Document } from "../../src/core";
import type { AgentThisNoteCheck } from "../../src/core/agents/access";
import { updateCheck } from "../../src/core/answers/checks/sentences";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readNoteState } from "../../src/renderer/src/noteState";
import { type CheckRow, checkRows } from "../../src/shared/noteHealth";
import { buildAgentShim } from "../helpers/agents";
import { boundTableBlocks, retainedRun } from "../helpers/boundTables";
import {
  HARBOUR,
  judgeAllSentences,
  makeRunner,
  setupHarbour,
  structured,
} from "../helpers/conversationCheck";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { editMind, note, readMind } from "../helpers/minds";

const CITED = {
  en: { pointer: "See the berth figures below", quote: "Berth 9 handled 900 vessels." },
  "zh-CN": { pointer: "泊位数字见下表", quote: "九号泊位停靠了 900 艘船。" },
} as const;

const countsOf = (check: AgentThisNoteCheck | undefined) =>
  check && "counts" in check ? check.counts : undefined;

describe.each(["en", "zh-CN"] as const)(
  "the conversation and the card count alike (%s)",
  (language) => {
    beforeAll(buildAgentShim);
    const { about, s1 } = HARBOUR[language];
    const { pointer, quote } = CITED[language];

    const setupCounts = async () => {
      const target = { id: "" };
      const told: AgentThisNoteCheck[] = [];
      const setup = await setupHarbour(
        makeRunner(async (agent, request) => {
          if (!request.conversation) {
            await judgeAllSentences(agent, target.id, [], undefined, about);
            return { kind: "finished", reply: "Checked." };
          }
          told.push(structured(await agent.callTool({ name: "check_this_note", arguments: {} })));
          return { kind: "finished", reply: "Done." };
        }),
        { language },
      );
      const { core, mind, client, folder } = setup;
      target.id = mind.id;
      const [log] = await core.listDocuments();
      if (!log) throw new Error("No Document.");

      const cardCounts = async () => {
        await client.settled();
        const [read] = await core.readMindContents([mind.id]);
        const { health } = readNoteState({
          doc: client.doc,
          cellFigures: read?.cellFigures ?? [],
          footing: read?.footing ?? [],
          judged: read?.judged ?? undefined,
          documents: await core.listDocuments(),
          keptCitationTexts: [],
          folderId: folder.id,
        });
        const rows = new Map(checkRows(health).map(({ row, places }) => [row, places.length]));
        const count = (...names: CheckRow[]) =>
          names.reduce((sum, name) => sum + (rows.get(name) ?? 0), 0);
        return Object.fromEntries(
          Object.entries({
            supported: count("supported"),
            needLook: count("look"),
            notChecked: count("toCheck", "cantCheck"),
            canBeCited: count("notYetCited"),
            ownViews: count("ownViews"),
          }).filter(([, value]) => value > 0),
        );
      };
      const askForCounts = async (conversationId?: string) => {
        const before = told.length;
        const start = await core.askInNote({
          mindId: mind.id,
          words: "Check this note.",
          ...(conversationId && { conversationId }),
        });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        await expect
          .poll(async () => (await core.noteConversation(start.conversationId)).at(-1)?.outcome)
          .not.toBe("working");
        expect(told).toHaveLength(before + 1);
        const last = told.at(-1);
        return { conversationId: start.conversationId, last };
      };

      const brokenOn = (log: Document) => ({
        type: CITATION_NODE,
        attrs: {
          id: "broken",
          documentId: log.id,
          documentName: log.name,
          passageId: "gone",
          quote,
          page: 1,
          check: "not-found",
          contentHash: log.contentHash,
        },
      });
      /** Adds a table and a Citation not found, both resting on `log`. */
      const addPlacesOn = async (log: Document) => {
        editMind(client, (blocks) => [
          ...blocks,
          {
            ...note(pointer),
            content: [
              { type: "text", text: pointer },
              brokenOn(log),
              { type: "text", text: language === "en" ? "." : "。" },
            ],
          },
        ]);
        await client.settled();
        const binding = { id: "run-1", table: { chart: 0 as const } };
        await core.addToNote({
          mindId: mind.id,
          blocks: boundTableBlocks(binding),
          origin: null,
          model: null,
          figureRuns: [retainedRun(log)],
        });
      };
      return { ...setup, log, cardCounts, askForCounts, brokenOn, addPlacesOn };
    };

    // protects=check_this_note counts an Analysis's own table and a Citation not found as the Note's Check card does, whether its sentence has a result, is kept as written or has nothing to check (#4138 box 2); fails_when=the conversation says fewer are supported or need a look than the card shows
    it("counts Analysis tables and Citations not found", async () => {
      const { client, log, cardCounts, askForCounts, brokenOn, addPlacesOn } = await setupCounts();
      await addPlacesOn(log);

      const first = await askForCounts();
      const withoutKept = { supported: 1, needLook: 1, canBeCited: 3 };
      expect(await cardCounts()).toEqual(withoutKept);
      expect(first.last).toMatchObject({ counts: withoutKept, toLook: [], toLookMore: 1 });

      const kept = claimSpans(readMind(client), null).find(({ sentence }) => sentence.text === s1);
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.content?.[0]?.text === s1
            ? { ...block, content: [...(block.content ?? []), brokenOn(log)] }
            : block,
        ),
      );
      client.doc.transact(() => {
        updateCheck(client.blocks, kept?.check.id ?? "", (check) => ({ ...check, kept: true }));
      }, "editor");
      const withKept = { supported: 1, needLook: 2, canBeCited: 2 };
      expect(await cardCounts()).toEqual(withKept);
      const second = await askForCounts(first.conversationId);
      expect(second.last).toMatchObject({ counts: withKept, toLook: [], toLookMore: 2 });
    });

    // protects=an Analysis's table and a Citation not found that rest on a Document the conversation's AI doesn't reach are told as not checked, while the User's card keeps its counts (#4275, #4138 box 2); fails_when=check_this_note tells that AI a result on a Document it may not read
    it("tells what rests on a Document beyond the AI's reach as not checked", async () => {
      const { core, folder, pairings, cardCounts, askForCounts, addPlacesOn } = await setupCounts();
      const [ledger] = await addAndProcess(core, [
        await writeSourceFile(await createSourceFolder(), "Ledger.md", "# Ledger\n\nPrivate."),
      ]);
      if (!ledger) throw new Error("No Document.");
      const elsewhere = await core.createLibraryGroup({ name: "Accounts", description: "" });
      await core.assignDocumentGroup(ledger.id, elsewhere.id);
      await addPlacesOn(ledger);

      const onCard = { supported: 1, needLook: 1, canBeCited: 3 };
      const withheld = { notChecked: 2, canBeCited: 3 };
      const beyond = await askForCounts();
      expect(await cardCounts()).toEqual(onCard);
      expect(countsOf(beyond.last)).toEqual(withheld);
      expect(beyond.last).not.toHaveProperty("toLookMore");

      const { id } = pairings["claude-code"] ?? { id: "" };
      await core.updateAgent(id, { folderIds: [folder.id, elsewhere.id] });
      const reached = await askForCounts(beyond.conversationId);
      expect(countsOf(reached.last)).toEqual(onCard);

      await core.updateLibraryGroup(elsewhere.id, {
        name: "Accounts",
        description: "",
        keepInside: true,
      });
      await core.updateAgent(id, { folderIds: [folder.id] });
      const keptInside = await askForCounts(beyond.conversationId);
      expect(countsOf(keptInside.last)).toEqual(withheld);
    });
  },
);
