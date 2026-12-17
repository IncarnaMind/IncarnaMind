import { randomUUID } from "node:crypto";
import type { Core } from "../../src/core";
import type { AskedSentence, Document } from "../../src/core/api";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { writeMind } from "./minds";

export async function createFixQuoteDocument(
  core: Core,
  folderId: string,
  sentences: readonly AskedSentence[],
): Promise<Document> {
  const sources = await createSourceFolder();
  const [document] = await addAndProcess(core, [
    await writeSourceFile(sources, "Evidence.txt", sentences.map((each) => each.quote).join("\n")),
  ]);
  if (!document) throw new Error("Expected evidence Document");
  await core.assignDocumentGroup(document.id, folderId);
  return document;
}

export async function writeFixQuoteMarks(
  core: Core,
  mindId: string,
  document: Document,
  sentences: readonly AskedSentence[],
): Promise<void> {
  const client = await connectToMind(core, mindId);
  writeMind(
    client,
    sentences.map((each) => {
      if (!each.checkId) throw new Error("Expected check ID");
      return {
        type: "paragraph",
        attrs: { id: randomUUID() },
        content: [
          {
            type: "text",
            text: each.sentence,
            marks: [
              {
                type: "claimCheck",
                attrs: {
                  id: each.checkId,
                  request: `req-${each.checkId}`,
                  action: "check-against-documents",
                  state: each.quote ? "contradicted" : "unsupported",
                  reason: null,
                  detail: null,
                  text: each.sentence,
                  says: null,
                  calculation: null,
                  scope: { folderId: null, widened: false },
                  versions: [{ documentId: document.id, contentHash: document.contentHash }],
                  excluded: [],
                  checkedAt: "2026-12-16T08:00:00.000Z",
                  evidence: each.quote
                    ? {
                        documentId: document.id,
                        documentName: document.name,
                        quote: each.quote,
                        contentHash: document.contentHash,
                      }
                    : null,
                },
              },
            ],
          },
        ],
      };
    }),
  );
  await client.settled();
}
