import { writeFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { translate } from "../../src/shared/i18n";
import {  setUpWithDocuments } from "../helpers/citations";
import { waitForProcessing } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type ModelCall, type ScriptedReply, scriptedModel } from "../helpers/models";

/**
 * What the assistant makes in a walled turn is filed in that wall, or not made (#1934), and an
 * earlier turn is left out only when it is on the other side of a wall, never for being outside
 * this turn's Search scope.
 */

const FILES = [
  { name: "Client A lease.txt", contents: "Client A notice: 90 days.\n" },
  { name: "Client B lease.txt", contents: "Client B notice: 45 days.\n" },
  {
    name: "Memo one.txt",
    contents: "Memo one says the fee is 2 percent, with a notice of 30 days.\n",
  },
  { name: "Memo two.txt", contents: "Memo two says the fee is 3 percent.\n" },
];

const searched = (call: ModelCall) => call.results.some((each) => each.tool === "search_documents");

/** Adds or moves when asked to; else searches, then makes a note when asked to, else says `token`. */
function script(token: string) {
  return (call: ModelCall): ScriptedReply => {
    const adding = /Add the files in (\S+)/.exec(call.prompt);
    if (adding && !call.results.some((each) => each.tool === "run_command")) {
      const input = { command: "documents.addFromFolder", folder: adding[1], kinds: ["md"] };
      return { calls: [{ tool: "run_command", input }] };
    }
    if (adding) return { text: token };
    const moving = /Move (mind|document) ([0-9a-f-]{36}) to (\w+)/.exec(call.prompt);
    if (moving && !call.results.some((each) => each.tool === "run_command")) {
      const input = { command: `${moving[1]}.moveTo`, ids: [moving[2]], folder: moving[3] };
      return { calls: [{ tool: "run_command", input }] };
    }
    if (moving) return { text: token };
    if (!searched(call))
      return { calls: [{ tool: "search_documents", input: { query: "notice" } }] };
    const asked = call.prompt.trimEnd().split("\n\n").at(-1) ?? "";
    if (/make a note/i.test(asked) && !call.results.some((each) => each.tool === "create_mind")) {
      return { calls: [{ tool: "create_mind", input: { title: "Lease summary" } }] };
    }
    if (
      /answer in a new note/i.test(asked) &&
      !call.results.some((r) => r.tool === "create_mind")
    ) {
      return { calls: [{ tool: "create_mind", input: { title: "Notice answer", answer: true } }] };
    }
    return { text: token };
  };
}

async function setUp(walls: { a?: boolean; b?: boolean } = { a: true, b: true }) {
  const calls: ModelCall[] = [];
  const answer = script("Previous turn token");
  const model = scriptedModel((call) => {
    calls.push(call);
    return answer(call);
  });
  const setup = await setUpWithDocuments(model, FILES);
  const { core } = setup;
  const named = (part: string) => {
    const found = setup.documents.find((each) => each.name.includes(part));
    if (!found) throw new Error(`No Document named ${part}.`);
    return found;
  };
  const folder = async (name: string, keepInside: boolean) => {
    const made = await core.createLibraryGroup({ name, description: "" });
    if (keepInside) await core.updateLibraryGroup(made.id, { name, description: "", keepInside });
    return made;
  };
  const folderA = await folder("Client A", walls.a === true);
  const folderB = await folder("Client B", walls.b === true);
  const folderX = await folder("General", false);
  await core.assignDocumentGroup(named("Client A").id, folderA.id);
  await core.assignDocumentGroup(named("Client B").id, folderB.id);
  await core.assignDocumentGroup(named("Memo one").id, folderX.id);
  await core.assignDocumentGroup(named("Memo two").id, folderX.id);
  const noteA = await core.createMind({ title: "Client A note", folderId: folderA.id });
  const noteB = await core.createMind({ title: "Client B note", folderId: folderB.id });
  const noteX = await core.createMind({ title: "General note", folderId: folderX.id });
  return {
    ...setup,
    calls,
    leaseA: named("Client A"),
    memoOne: named("Memo one"),
    memoTwo: named("Memo two"),
    folderA,
    folderX,
    noteA,
    noteB,
    noteX,
  };
}




describe("an Answer's Citations copied out of a wall", () => {
  /** A paragraph citing the lease A with a quote it doesn't hold, checked found when cited. */
  const cited = (s: Setup) => [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "The notice is 90 days." },
        {
          type: "citation",
          attrs: {
            passageId: "passage-1",
            documentId: s.leaseA.id,
            documentName: s.leaseA.name,
            contentHash: s.leaseA.contentHash,
            pageFrom: null,
            pageTo: null,
            quote: "Words that aren't in the lease.",
            check: "found",
            checkReason: null,
          },
        },
      ],
    },
  ];

  const checksIn = async (s: Setup, mindId: string) => {
    const checks: unknown[] = [];
    readMind(await connectToMind(s.core, mindId)).descendants((node) => {
      if (node.type.name === "citation") checks.push(node.attrs.check);
    });
    return checks;
  };

  test("keep the check they were made with in a Note outside it, and are read again inside", async () => {
    const s = await setUp();
    await s.core.addToNote({ mindId: s.noteX.id, blocks: cited(s), origin: null, model: null });
    expect(await checksIn(s, s.noteX.id)).toEqual(["found"]);
    const outside = await s.core.recheckCitation({
      documentId: s.leaseA.id,
      quote: "Words that aren't in the lease.",
      pageFrom: null,
      pageTo: null,
      mindId: s.noteX.id,
    });
    expect(outside).toEqual({ keptInside: "Client A" });

    await s.core.addToNote({ mindId: s.noteA.id, blocks: cited(s), origin: null, model: null });
    expect(await checksIn(s, s.noteA.id)).toEqual(["not-found"]);
  });
});

type Setup = Awaited<ReturnType<typeof setUp>>;

describe("a Citation checked again names the Note it is for", () => {
  const lease = (s: Setup, mindId: string | null) => ({
    documentId: s.leaseA.id,
    quote: "Client A notice: 90 days.",
    pageFrom: null,
    pageTo: null,
    contentHash: s.leaseA.contentHash,
    mindId,
  });

  test("a walled Note's own Citation is still found after its Document gets a new version", async () => {
    const s = await setUp();
    await writeFile(s.leaseA.path, "Client A notice: 90 days.\nRenewal: yearly.\n");
    await s.core.reconcileDocuments();
    const [changed] = await waitForProcessing(s.core, [s.leaseA.id]);
    expect(changed?.contentHash).not.toBe(s.leaseA.contentHash);
    expect(await s.core.recheckCitation(lease(s, s.noteA.id))).toMatchObject({
      check: "found",
      contentHash: changed?.contentHash,
    });
    // In no Note and no conversation (the Document's viewer) it is read as browsing is, never as outside.
    expect(await s.core.recheckCitation(lease(s, null))).toMatchObject({ check: "found" });
    // From a Note outside the wall, nothing is read: the answer is "kept inside", never a check.
    expect(await s.core.recheckCitation(lease(s, s.noteX.id))).toEqual({ keptInside: "Client A" });
  });

  test("a re-check that leaves the Note out is refused", async () => {
    const s = await setUp();
    const { mindId: _left, ...withoutNote } = lease(s, null);
    // @ts-expect-error: every re-check says which Note it is for, or null for none.
    await expect(s.core.recheckCitation(withoutNote)).rejects.toThrow(
      translate("en", "error.citation.recheckNote"),
    );
  });
});



describe("a long paste saved as a Document from a Note's composer", () => {
  const OFFER = "The notice of the settlement offer zeta: 4 million omega.";


  test("from a Note outside every wall, it is in no Folder, as before", async () => {
    const s = await setUp();
    const saved = await s.core.saveTextAsDocument({
      name: "Pasted",
      text: OFFER,
      mindId: s.noteX.id,
      conversationId: null,
    });
    const { assignments } = await s.core.getLibrary();
    expect(assignments.find((each) => each.documentId === saved.id)?.groupId ?? null).toBeNull();
  });

  /** The paste pasted into the General Note and saved with its Folder keeping its work as `keepInside` has it then. */
  async function pasteAfterFolderGainsWall(keepInside: boolean) {
    const s = await setUp({});
    // The paste waits in the composer: nothing is saved until Save, and the Folder's wall is switched meanwhile.
    await s.core.updateLibraryGroup(s.folderX.id, {
      name: "General",
      description: "",
      keepInside,
    });
    const saved = await s.core.saveTextAsDocument({
      name: "Pasted offer",
      text: OFFER,
      mindId: s.noteX.id,
      conversationId: null,
    });
    const { assignments } = await s.core.getLibrary();
    const filed = assignments.find((each) => each.documentId === saved.id)?.groupId ?? null;
    return {
      filed: filed === s.folderX.id ? "General" : (filed ?? "no Folder"),
    };
  }

  test("a Folder that gains a wall between the paste and the Save files the paste by the wall at Save", async () => {
    expect(await pasteAfterFolderGainsWall(true)).toEqual({ filed: "General" });
  });

  test("control: the same paste with no wall switched is filed in no Folder", async () => {
    expect(await pasteAfterFolderGainsWall(false)).toEqual({ filed: "no Folder" });
  });

  test("a paste whose Note is deleted while it is written is saved and filed nowhere", async () => {
    const s = await setUp();
    // The Note is deleted after the paste's own wall was read, while its text is written.
    const saving = s.core.saveTextAsDocument({
      name: "Pasted offer",
      text: OFFER,
      mindId: s.noteA.id,
      conversationId: null,
    });
    await s.core.deleteMind(s.noteA.id);
    const saved = await saving;
    const { assignments } = await s.core.getLibrary();
    expect(assignments.find((each) => each.documentId === saved.id)?.groupId ?? null).toBeNull();
  });
});


describe("a long paste saved after its Note or conversation was deleted", () => {
  const OFFER = "The notice of the settlement offer zeta: 4 million omega.";
  const said = (key: Parameters<typeof translate>[1]) => ({
    message: translate("en", key),
    wording: { key },
  });


  test("in a walled Note deleted meanwhile, nothing is saved, not even outside the wall", async () => {
    const s = await setUp();
    const before = (await s.core.listDocuments()).length;
    await s.core.deleteMind(s.noteA.id);

    await expect(
      s.core.saveTextAsDocument({
        name: "Pasted",
        text: OFFER,
        mindId: s.noteA.id,
        conversationId: null,
      }),
    ).rejects.toMatchObject(said("error.paste.noteGone"));
    expect(await s.core.listDocuments()).toHaveLength(before);
  });
});
