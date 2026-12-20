/**
 * A Mind's own Search scope in the assistant (#1359): its Folder while the
 * Folder holds a Document, else every Document, so a Mind filed into an empty
 * Folder still finds and cites what the User has. A scope the User chose stays
 * as chosen; with nothing in it, the model is told why it can't search.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import type {   SearchScope } from "../../src/core/api";
import { checkReply, isCheckRun } from "../helpers/checks";
import {  citingModel, setUpWithDocuments } from "../helpers/citations";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import {
  judgesNothing,
  type ModelCall,
  
  type ScriptedReply,
  scriptedModel,
} from "../helpers/models";

const DPA = {
  name: "DPA - Copperleaf.txt",
  contents:
    "Data Processing Agreement with Copperleaf.\nClause 3: Copperleaf processes personal data only on documented instructions.\n",
};
const CLAUSE = "Copperleaf processes personal data only on documented instructions.";

const citing = () =>
  citingModel({
    query: "Copperleaf clause 3",
    records: (passages) => [
      {
        marker: 1,
        passage: passages.find((each) => each.document === "DPA - Copperleaf")?.id,
        quote: CLAUSE,
      },
    ],
    answer: "Copperleaf processes personal data only on documented instructions [^1].",
  });

const folderScope = (folderId: string): SearchScope => ({
  folderIds: [folderId],
  tagIds: [],
  documentIds: [],
});





describe("A Mind's own Search scope everywhere else", { timeout: 30_000 }, () => {
  // protects=suggestions while writing take the same rule: a Mind in an empty Folder counts every Document; fails_when=it reports no Documents; no_claim=the suggestion itself.
  test("suggestions count every Document while the Mind's Folder holds none", async () => {
    const { core } = await setUpWithDocuments(citing(), [DPA]);
    const contracts = await core.createLibraryGroup({ name: "Contracts", description: "" });
    const mind = await core.createMind({ title: "Vendor notes", folderId: contracts.id });

    const outcome = await core.suggestNext({
      requestId: randomUUID(),
      mindId: mind.id,
      paragraph: "Copperleaf processes personal data. It does so only on instructions.",
      scope: folderScope(contracts.id),
    });

    expect(outcome).toEqual({ kind: "off", scopeHasDocuments: true });
  });

  // protects=Check against Documents takes the same rule: a Mind in an empty Folder checks against every Document, as its chip says (#1359); fails_when=it says there is nothing to check against; no_claim=the verdict.
  test("checks a sentence against every Document while the Mind's Folder holds none", async () => {
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply =>
        isCheckRun(call) ? checkReply(call, {}) : { text: "No." },
      { generate: judgesNothing },
    );
    const { core } = await setUpWithDocuments(model, [DPA]);
    const contracts = await core.createLibraryGroup({ name: "Contracts", description: "" });
    const mind = await core.createMind({ title: "Vendor notes", folderId: contracts.id });
    const client = await connectToMind(core, mind.id);
    const sentence = note(CLAUSE);
    writeMind(client, [sentence]);
    await client.settled();

    const result = await core.checkSentences({
      requestId: randomUUID(),
      mindId: mind.id,
      action: "check-against-documents",
      from: { blockId: String(sentence.attrs?.id), offset: 0 },
      to: { blockId: String(sentence.attrs?.id), offset: CLAUSE.length },
    });

    expect(result.kind).toBe("checked");
  });

});
