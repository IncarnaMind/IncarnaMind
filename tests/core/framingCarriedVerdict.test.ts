/**
 * A check's record of what frames its sentence is written with a judgement and only with one
 * (#3986). A verdict a check keeps without judging it again, because the Document it rests on is
 * behind another Folder's wall (#1934) or outside the Note's Search scope (#3087), keeps the record
 * it was judged with: after a heading edit the sentence asks for a new check until a check can
 * read the Document again. Read as the editor shows the mark, on each way of checking it.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { ClaimCheckAttributes, Core, LibraryGroup } from "../../src/core";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { countingCheckOf } from "../../src/shared/markKeys";
import { mindScopeOf, setMindScope } from "../../src/shared/mindScope";
import { folderScope } from "../../src/shared/searchScope";
import { checkingModel, type Plan } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";

const NOTICE = "Termination notice: 90 days.";
const SAID = "The notice is 90 days.";
const PLANS: Record<string, Plan> = { [SAID]: { verdict: "supported", quote: NOTICE } };

/** A Note of the User's with one heading over one sentence that cites the lease. */
async function leaseNote() {
  const { core, documents } = await setUpWithDocuments(checkingModel(PLANS), [
    { name: "Client A lease.txt", contents: `${NOTICE} Rent 5000 alpha.\n` },
    { name: "Board memo.txt", contents: "The memo was approved by the board.\n" },
  ]);
  const [lease, memo] = documents;
  if (!lease || !memo) throw new Error("The Documents weren't added.");
  const clientA = await core.createLibraryGroup({ name: "Client A", description: "" });
  const memos = await core.createLibraryGroup({ name: "Memos", description: "" });
  await core.assignDocumentGroup(lease.id, clientA.id);
  await core.assignDocumentGroup(memo.id, memos.id);
  const selected = await core.citeSelection({
    documentId: lease.id,
    parts: [{ unit: 1, text: NOTICE }],
  });
  const mind = await core.createMind({ title: "Lease notes" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "heading",
      attrs: { id: "heading", level: 2 },
      content: [{ type: "text", text: "Larkmoor lease" }],
    },
    {
      type: "paragraph",
      attrs: { id: "said" },
      content: [
        { type: "text", text: SAID },
        {
          type: "citation",
          attrs: {
            passageId: selected.passageId,
            documentId: lease.id,
            documentName: lease.name,
            contentHash: selected.contentHash,
            quote: NOTICE,
            pageFrom: selected.pageFrom,
            pageTo: selected.pageTo,
            location: selected.location,
            check: "found",
          },
        },
      ],
    },
  ]);
  await client.settled();
  return { core, mindId: mind.id, client, clientA, memos };
}

type Lease = Awaited<ReturnType<typeof leaseNote>>;

/** The sentence's stored check. */
function storedCheck(client: MindClient): ClaimCheckAttributes {
  const [span] = claimSpans(readMind(client), null);
  if (!span) throw new Error("The sentence has no check.");
  return span.check;
}

/** The sentence's mark as the editor shows it. */
async function shown({ core, mindId, client }: Lease): Promise<string> {
  await client.settled();
  const documents = await core.listDocuments();
  const { lines } = await core.judgedWithNow(mindId);
  const { claims } = claimsOf(readMind(client), {
    footing: "not-yet-known",
    versions: new Map(documents.map((each) => [each.id, each.contentHash])),
    folderId: null,
    scope: mindScopeOf(client.doc),
    judgedNow: new Map(Object.entries(lines)),
  });
  const [claim] = claims;
  if (!claim) throw new Error("The sentence shows no mark.");
  return claim.shown.state === "needs-recheck"
    ? `needs-recheck (${claim.shown.why})`
    : claim.shown.state;
}

/** One way of checking the sentence again. */
interface Way {
  name: string;
  check(on: Lease, first: boolean): Promise<void>;
}

const sentenceCheck = async ({ core, mindId, client }: Lease, part?: { id: string }) => {
  const one = part && storedCheck(client).parts?.[0];
  await core.checkSentences({
    requestId: randomUUID(),
    mindId,
    action: "check-against-documents",
    from: { blockId: "said", offset: 0 },
    to: { blockId: "said", offset: SAID.length + 1 },
    ...(part && one && { part: { id: part.id, span: one.span } }),
  });
  await client.settled();
};

const CHECK_THIS_NOTE: Way = {
  name: "Check this Note",
  async check({ core, mindId, client }, first) {
    await core.checkMind({ requestId: randomUUID(), mindId, mode: first ? "all" : "changed" });
    await client.settled();
  },
};

const WAYS: Way[] = [
  { name: "a check of the sentence", check: (on) => sentenceCheck(on) },
  {
    name: "a check of one part of it",
    check: (on, first) => sentenceCheck(on, first ? undefined : storedCheck(on.client)),
  },
  CHECK_THIS_NOTE,
];

const setWall = async (core: Core, folder: LibraryGroup, keepInside: boolean) =>
  core.updateLibraryGroup(folder.id, { name: folder.name, description: "", keepInside });

const WALL = {
  name: "behind another Folder's wall",
  shut: ({ core, clientA }: Lease) => setWall(core, clientA, true),
  open: ({ core, clientA }: Lease) => setWall(core, clientA, false),
};

/** What keeps a check from reading the lease, and how it is lifted. */
const OUT_OF_REACH = [
  WALL,
  {
    name: "outside the Note's Search scope",
    shut: async ({ client, memos }: Lease) => setMindScope(client.doc, folderScope(memos.id)),
    open: async ({ client }: Lease) => setMindScope(client.doc, null),
  },
];

function renameHeading(client: MindClient, words: string) {
  client.doc.transact(() => {
    const heading = client.blocks.get(0);
    const text = heading instanceof Y.XmlElement ? heading.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("The Note has no heading.");
    text.delete(0, text.length);
    text.insert(0, words);
  });
}

/** Takes the record off the sentence's check, as a build from before the record wrote it. */
function withoutRecord(client: MindClient) {
  client.doc.transact(() => {
    const paragraph = client.blocks.get(1);
    const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("The Note has no sentence.");
    let offset = 0;
    for (const run of text.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const key = countingCheckOf(run.attributes)?.key;
      const check = key ? readClaimCheck(run.attributes?.[key]) : null;
      if (key && check) {
        const { judgedWith: _, ...kept } = check;
        text.format(offset, length, { [key]: kept });
      }
      offset += length;
    }
  });
}

describe.each(OUT_OF_REACH)("a verdict kept with its Document $name", (reach) => {
  // protects=a verdict a check keeps without judging it again keeps the framing record it was judged with, so after a heading edit the mark still asks for a new check, on every way of checking, and a check that reads the Document again clears it (#3986, #1934, #3087); fails_when=the kept verdict gains the new framing record and reads Supported under a heading no check judged it under, or a check that reads it again leaves it asking
  test.each(WAYS)(
    "$name after its heading changed still asks for a new check, until the Document can be read",
    async (way) => {
      const on = await leaseNote();
      await way.check(on, true);
      expect(await shown(on)).toBe("supported");
      const judged = storedCheck(on.client).judgedWith;
      expect(judged).toEqual({ framing: expect.any(String) });

      renameHeading(on.client, "Pellin lease");
      expect(await shown(on)).toBe("needs-recheck (context)");

      await reach.shut(on);
      await way.check(on, false);
      if (way === CHECK_THIS_NOTE && reach === WALL) {
        // Check this Note leaves a sentence behind another Folder's wall Not checked where a check
        // of the sentence keeps its verdict (#1934): neither reads Supported.
        expect(await shown(on)).toBe("not-checked");
      } else {
        expect(await shown(on)).toBe("needs-recheck (context)");
        expect(storedCheck(on.client).judgedWith).toEqual(judged);
      }

      await reach.open(on);
      await way.check(on, false);
      expect(await shown(on)).toBe("supported");
      expect(storedCheck(on.client).judgedWith).not.toEqual(judged);
      on.core.close();
    },
  );

  // protects=a mark from before the record that a check keeps without judging it again keeps no record, as it was (#3986); fails_when=the kept mark gains a record it was never judged with
  test.each(WAYS)("$name keeps a mark with no record as it was", async (way) => {
    const on = await leaseNote();
    await way.check(on, true);
    withoutRecord(on.client);
    renameHeading(on.client, "Pellin lease");
    expect(await shown(on)).toBe("supported");

    await reach.shut(on);
    await way.check(on, false);
    expect(await shown(on)).toBe("supported");
    expect(storedCheck(on.client).judgedWith).toBeUndefined();
    on.core.close();
  });
});
