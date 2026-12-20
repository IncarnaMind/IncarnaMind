/**
 * Adding Blocks to a Note and undoing it through `core.addToNote` and `core.undoAddToNote`:
 * input validation, replacing a trailing empty line, carrying a call help Answer's Search scope
 * onto a Note with none (and taking it back on Undo), recording `answer-added` proposals, and
 * parsing calculated figure nodes in added Blocks.
 */
import { describe, expect, onTestFinished, test } from "vitest";
import { CALCULATED_FIGURE_NODE, InvalidInputError, messageReference } from "../../src/core";
import { mindScopeOf } from "../../src/shared/mindScope";
import { proposalRequestOf } from "../../src/shared/proposals";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;

describe("core.addToNote and core.undoAddToNote", () => {
  test("rejects invalid blocks and invalid origins", async () => {
    const core = startCore(await createTempDataFolder());
    onTestFinished(() => core.close());
    const mind = await core.createMind({ title: "Draft" });

    await expect(
      core.addToNote({
        mindId: mind.id,
        blocks: "not-an-array" as unknown as [],
        origin: null,
        model: null,
      }),
    ).rejects.toThrow(InvalidInputError);

    await expect(
      core.addToNote({
        mindId: mind.id,
        blocks: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
        origin: { from: "not-a-reference", question: "q" } as unknown as never,
        model: null,
      }),
    ).rejects.toThrow(InvalidInputError);
  });

  test("replaces a trailing empty line, preserves calculated figures, records proposed answer-added and carries/undoes scope from call help", async () => {
    const model = scriptedModel(() => ({ text: "Revenue was 420." }));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: () => model,
    });
    onTestFinished(() => core.close());
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const provider = await core.saveChatProvider({
      kind: "ollama",
      modelId: "local-model",
    });

    const folder = await core.createLibraryGroup({ name: "Deals", description: "" });
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Deal.md", "# Deal\n\nRevenue was 420.\n"),
    ]);
    if (!doc) throw new Error("Document was not added.");
    await core.assignDocumentGroup(doc.id, folder.id);

    const meeting = await core.createMeeting({ folderId: folder.id });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(6 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What was revenue?",
    });
    if (!asked.asked) throw new Error("Call question was not asked.");
    await answerEnded(core, asked.answerId);

    // Target Note in no Folder, with no scope yet, ending with an empty paragraph.
    const target = await core.createMind({ title: "Summary" });
    const writer = await connectToMind(core, target.id);
    writeMind(writer, [note("Intro"), note("")]);
    await writer.settled();

    const origin = {
      from: messageReference(asked.conversation.id, asked.answerId),
      question: "What was revenue?",
    };
    const figureAttrs = {
      id: "fig-1",
      analysisId: "run-1",
      figure: {
        label: "Total",
        formula: "",
        inputs: [],
        value: 420,
        unit: { kind: "plain" as const },
        approximate: false,
        shown: "420",
        show: { language: "en" as const, as: "number" as const, decimals: 0, scale: null },
        literals: [],
        engine: 1,
        written: null,
        analysis: { analysis: 1, result: "total" },
      },
    };

    const added = await core.addToNote({
      mindId: target.id,
      blocks: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Total: " },
            { type: CALCULATED_FIGURE_NODE, attrs: figureAttrs },
          ],
        },
      ],
      figureRuns: [
        {
          id: "run-1",
          title: "Total",
          language: "python",
          code: 'result("total", 420)',
          inputs: [],
          versions: null,
          codeSha256: "a".repeat(64),
          ranAt: "2026-11-01T10:00:00.000Z",
          values: [{ kind: "figure", name: "total", label: "Total", unit: null, value: 420 }],
        },
      ],
      origin,
      model: { providerId: provider.id, modelId: "local-model" },
      proposed: true,
      generated: false,
    });
    expect(added.blockIds).toHaveLength(1);

    const reader = await connectToMind(core, target.id);
    const read = readMind(reader);
    // Trailing empty line was replaced, so only Intro + added paragraph remain.
    expect(read.childCount).toBe(2);
    expect(read.child(0).textContent).toBe("Intro");
    const figureNodes: Record<string, unknown>[] = [];
    read.child(1).descendants((node) => {
      if (node.type.name === CALCULATED_FIGURE_NODE) figureNodes.push(node.attrs);
    });
    expect(figureNodes).toHaveLength(1);
    expect((figureNodes[0]?.figure as { shown?: string } | undefined)?.shown).toBe("420");

    // Scope from the call's Folder was carried onto the Note.
    expect(mindScopeOf(reader.doc)).toEqual({
      folderIds: [folder.id],
      tagIds: [],
      documentIds: [],
    });

    // Proposed add recorded an answer-added proposal request.
    const proposalAttr = read.child(1).attrs.proposal as { request?: string } | null;
    expect(proposalAttr?.request).toBeTruthy();
    expect(proposalRequestOf(reader.doc, proposalAttr?.request ?? "")).toMatchObject({
      source: "answer-added",
      providerId: provider.id,
      modelId: "local-model",
    });

    // Undo removes both the added Block and the carried scope.
    await core.undoAddToNote({ mindId: target.id, blockIds: added.blockIds });
    const afterUndo = await connectToMind(core, target.id);
    expect(readMind(afterUndo).childCount).toBe(1);
    expect(mindScopeOf(afterUndo.doc)).toBeNull();
  });
});
