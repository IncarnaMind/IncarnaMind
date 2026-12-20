/**
 * What a model reads of a Citation names its Document as the Document is named now (#710), as
 * the screen does (#532): a rename shows in the Question context, and the name stored when the
 * Citation was made is read only once the Document is gone. The Mind never changes, and History
 * keeps each Checkpoint's own names.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import {  type Document } from "../../src/core";
import {
  
  
  
  
  setUpWithDocuments,
} from "../helpers/citations";
import { writeMind } from "../helpers/minds";
import {  streamingModel } from "../helpers/models";

const FERRY = { name: "Ferry.txt", contents: "The ferry leaves at nine." };
const QUOTE = "The ferry leaves at nine.";

/** A paragraph that cites the Document, with the name it has stored. */
const citing = (document: Document, storedName: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [
    { type: "text", text: "It leaves early " },
    {
      type: "citation",
      attrs: {
        passageId: "passage-1",
        documentId: document.id,
        documentName: storedName,
        contentHash: document.contentHash,
        pageFrom: 2,
        pageTo: 2,
        location: { kind: "page", from: 2, to: 2 },
        quote: QUOTE,
        check: "found",
      },
    },
  ],
});

const documentNamed = (documents: readonly Document[], name: string) => {
  const found = documents.find((each) => each.name === name);
  if (!found) throw new Error(`No Document ${name}.`);
  return found;
};



describe("History", () => {
  test("shows each Checkpoint's own names after a Document is renamed", async () => {
    const { core, client, mind, documents } = await setUpWithDocuments(streamingModel("Noted."), [
      FERRY,
    ]);
    const ferry = documentNamed(documents, "Ferry");
    writeMind(client, [citing(ferry, "Ferry")]);
    await client.settled();
    const earlier = await core.saveCheckpoint(mind.id, "accept");

    await core.renameDocument(ferry.id, "Ferry timetable");
    writeMind(client, [citing(ferry, "Ferry timetable")]);
    await client.settled();

    const { rows } = await core.compareCheckpoints({ mindId: mind.id, from: earlier.id, to: null });
    const cited = (side: "left" | "right") =>
      rows[0]?.[side]?.parts.flatMap((part) => (part.kind === "citation" ? [part.work] : []));
    expect(cited("left")).toEqual([expect.objectContaining({ documentName: "Ferry" })]);
    expect(cited("right")).toEqual([expect.objectContaining({ documentName: "Ferry timetable" })]);
  });
});
