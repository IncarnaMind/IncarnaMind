import { expect, test } from "vitest";
import { ANALYSIS_TABLE_ATTRIBUTE, type RetainedFigureAnalysis } from "../../src/core/api";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";
import { sourceInMemo } from "../helpers/voiceWall";

test.each([
  ["chip", false],
  ["figure", false],
  ["chart", false],
  ["analysis", false],
  ["chip", true],
  ["figure", true],
  ["chart", true],
  ["analysis", true],
] as const)(
  "call help reads a %s with the Note inside its Folder: %s",
  { timeout: 60_000 },
  async (kind, inside) => {
    const calls: ModelCall[] = [];
    const model = scriptedModel((call) => {
      calls.push(call);
      return { text: "I can help." };
    });
    const { core, record } = await transcribingCore(await createTempDataFolder(), { model });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const root = await createTempDataFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(root, "Secret ledger.md", "Figure 987654."),
      ]);
      if (!doc) throw new Error("missing Document");
      const folder = await core.createLibraryGroup({
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(doc.id, folder.id);
      const meeting = await core.createMeeting();
      const client = await connectToMind(core, meeting.mindId);
      const binding = { id: "help-wall-run", table: { result: "exposure" } };
      const secretNodes =
        kind === "analysis"
          ? [
              {
                type: "heading",
                attrs: { id: "heading", level: 1 },
                content: [{ type: "text", text: "Existing heading" }],
              },
              {
                type: "table",
                attrs: { id: "private-table", [ANALYSIS_TABLE_ATTRIBUTE]: binding },
                content: [
                  {
                    type: "tableRow",
                    content: [
                      {
                        type: "tableCell",
                        content: [
                          {
                            type: "paragraph",
                            content: [{ type: "text", text: "Private amount 987654" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ]
          : sourceInMemo(kind, doc);
      writeMind(client, [
        ...secretNodes,
        {
          type: "paragraph",
          attrs: { id: "public" },
          content: [{ type: "text", text: "Public direction remains." }],
        },
      ]);
      if (kind === "analysis") {
        const run: RetainedFigureAnalysis = {
          id: binding.id,
          language: "python",
          title: "Exposure",
          code: "return 987654",
          codeSha256: "a".repeat(64),
          ranAt: "2026-10-12T14:30:00.000Z",
          inputs: [
            {
              kind: "range",
              name: "ledger",
              sha256: "b".repeat(64),
              range: "A1:B2",
              rows: 1,
              columns: 2,
              rowCount: 1,
              cut: false,
              citation: {
                passageId: `p-${doc.id}`,
                documentId: doc.id,
                documentName: doc.name,
                contentHash: doc.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: { kind: "page", from: 1, to: 1 },
                quote: "Figure 987654.",
                check: "found",
                checkReason: null,
              },
            },
          ],
          versions: null,
          values: [],
          tables: [
            {
              key: binding.table,
              label: "Exposure",
              table: { columns: ["Amount"], rows: [[987654]], rowCount: 1, columnCount: 1 },
              columns: [],
            },
          ],
        };
        client.doc.transact(() => installFigureRuns(client.doc, [run]));
      }
      await client.settled();
      await core.renameMind(meeting.mindId, "");
      if (inside) await core.moveToFolder({ mindIds: [meeting.mindId], folderId: folder.id });
      await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
      record(6000);
      await until(core, meeting.id, (transcript) => transcript.lines >= 2);
      if (kind === "chip") {
        const current = (await core.listMeetings()).find((item) => item.id === meeting.id);
        const transcript = (await core.listDocuments()).find(
          (item) => item.id === current?.transcript?.documentId,
        );
        expect(transcript?.name).toContain(inside ? doc.name : "Kept inside its Folder");
      }
      const result = await core.askMeetingQuestion({ meetingId: meeting.id, text: "What next?" });
      if (!result.asked) throw new Error(`Not asked: ${JSON.stringify(result)}`);
      await answerEnded(core, result.answerId);
      expect(calls.length).toBeGreaterThan(0);
      const sent = JSON.stringify(calls);
      expect(sent).toContain("Existing heading");
      expect(sent).toContain("Public direction remains");
      if (inside) {
        expect(sent).toContain(kind === "chip" ? doc.name : "987654");
        expect(sent).not.toContain("Kept inside its Folder");
      } else {
        expect(sent).not.toContain(doc.name);
        expect(sent).not.toContain("987654");
        expect(sent).not.toContain("Secret chart");
        expect(sent).not.toContain("Vault");
        expect(sent).toContain("Kept inside its Folder");
      }
    } finally {
      await core.close();
    }
  },
);
