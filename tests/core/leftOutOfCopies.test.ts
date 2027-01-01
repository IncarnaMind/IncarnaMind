/**
 * What the User left out of what an AI is given (ADR-0022), in what IncarnaMind makes of a Note and
 * keeps as a Document any AI may read: its copy as a source, and the name of its Transcript.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type Mind, type NoteTurnEvent } from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { conversationFilesOn, filesFolderOf } from "../helpers/conversationFilesOn";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { waitForProcessing } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES, until } from "../helpers/transcription";

const SECRETS = {
  first: "Zephyrfirst",
  paragraph: "Zephyrpara",
  item: "Zephyritem",
  quote: "Zephyrquote",
  cell: "Zephyrcell",
  table: "Zephyrtable",
  formula: "Zephyrmath",
};
const secretsIn = (text: string) =>
  Object.entries(SECRETS).flatMap(([kind, word]) => (text.includes(word) ? [kind] : []));

const LANGUAGES = [
  {
    language: "en",
    kept: "The ferry carried 218,600 people in 2025.",
    line: "Night crossings stopped in winter.",
    says: (word: string) => `The offer from ${word} is still open.`,
    untitled: "Untitled",
    transcript: (name: string) => `Transcript · ${name}`,
    alone: "Transcript",
  },
  {
    language: "zh-CN",
    kept: "2025年渡轮共运送乘客218,600人次。",
    line: "冬季停开夜航。",
    says: (word: string) => `${word}的报价仍然有效。`,
    untitled: "未命名",
    transcript: (name: string) => `转写稿 · ${name}`,
    alone: "转写稿",
  },
] as const;
type Words = (typeof LANGUAGES)[number];

const left = (block: JSONContent, isOff = true): JSONContent => ({
  ...block,
  attrs: { ...block.attrs, ...(isOff && { includeInContext: false }) },
});
const table = (...cells: JSONContent[]): JSONContent => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: [
    {
      type: "tableRow",
      content: cells.map((cell) => ({ type: "tableCell", content: [cell] })),
    },
  ],
});

/** Seven Blocks left out: the first line, a paragraph, a list's item, a quote's, a cell's, a table and a formula. */
const noteOf = ({ kept, line, says }: Words, isOff: boolean): JSONContent[] => [
  left(note(says(SECRETS.first)), isOff),
  note(kept),
  left(note(says(SECRETS.paragraph)), isOff),
  {
    type: "bulletList",
    attrs: { id: randomUUID() },
    content: [note(line), left(note(says(SECRETS.item)), isOff)].map((each) => ({
      type: "listItem",
      content: [each],
    })),
  },
  {
    type: "blockquote",
    attrs: { id: randomUUID() },
    content: [note(line), left(note(says(SECRETS.quote)), isOff)],
  },
  table(note("12"), left(note(says(SECRETS.cell)), isOff)),
  left(table(note(says(SECRETS.table)), note("7")), isOff),
  left({ type: "blockMath", attrs: { id: randomUUID(), latex: SECRETS.formula } }, isOff),
  // One left out with nothing in it leaves nothing out.
  left({ type: "paragraph", attrs: { id: randomUUID() } }, isOff),
];

describe.each(LANGUAGES)("A Note's copy as a source ($language)", (words) => {
  const setUp = async () => {
    const core = startCore(await createTempDataFolder());
    await core.updateSettings({ user: { language: words.language } });
    const mind = await core.createMind({});
    const client = await connectToMind(core, mind.id);
    const write = async (blocks: JSONContent[]) => {
      writeMind(client, blocks);
      await client.settled();
    };
    const copy = async (documentId: string) => {
      const [document] = await waitForProcessing(core, [documentId]);
      if (!document) throw new Error("No copy.");
      expect(
        document.status,
        `Copy ${document.name} (${document.id}) finished with status=${document.status} ` +
          `fileStatus=${document.fileStatus} failure=${JSON.stringify(document.failure)}`,
      ).toBe("ready");
      const { pages } = await core.readDocumentText(documentId);
      return { document, text: pages.map((page) => page.text).join("\n") };
    };
    return { core, mind, write, copy };
  };

  // protects=ADR-0022: the copy an AI reads as a Document holds no Block the User left out, nested or not, isn't named after one, and says how many it left out, while one with every switch on holds all and says none; fails_when=a word of one is in the copy or its name, or the count is wrong
  test("holds nothing left out, in its words or its name, and says how many Blocks", async () => {
    const { core, mind, write, copy } = await setUp();
    await write(noteOf(words, true));
    const saved = await core.saveMindAsSource(mind.id);
    expect(saved.leftOut).toBe(7);
    const { document, text } = await copy(saved.id);
    expect(secretsIn(`${document.name}\n${text}`)).toEqual([]);
    expect(document.name).toBe(words.kept.replace(/[.。]$/u, ""));
    expect(text).toContain(words.kept);
    expect(text).toContain(words.line);

    await write(noteOf(words, false));
    const updated = await core.updateMindSourceSnapshot(mind.id);
    expect(updated.leftOut).toBe(0);
    expect(secretsIn(updated.snapshotText)).toEqual(Object.keys(SECRETS));
    expect((await copy(saved.id)).document.name).toContain(SECRETS.first);
    await core.close();
  });

  // protects=a copy an earlier version made keeps its words until the User updates it, and then loses what they left out; a copy just made is the Document's one version, so nothing cited in it reads as changed; fails_when=opening or listing rewrites a copy, Update leaves the words in, or a new copy already has a second version
  test("changes when the User updates it, and is one version until then", async () => {
    const { core, mind, write, copy } = await setUp();
    await write(noteOf(words, false));
    const { id } = await core.saveMindAsSource(mind.id);
    const before = await copy(id);
    await write(noteOf(words, true));
    const kept = await copy(id);
    expect(kept.document.contentHash).toBe(before.document.contentHash);
    expect(secretsIn(kept.text)).toEqual(Object.keys(SECRETS));

    const { leftOut, previousText } = await core.updateMindSourceSnapshot(mind.id);
    expect(leftOut).toBe(7);
    expect(secretsIn(previousText)).toEqual(Object.keys(SECRETS));
    const after = await copy(id);
    expect(secretsIn(`${after.document.name}\n${after.text}`)).toEqual([]);
    expect(
      await core.recheckCitation({
        documentId: id,
        contentHash: after.document.contentHash,
        pageFrom: null,
        pageTo: null,
        quote: words.kept,
        mindId: null,
      }),
    ).toMatchObject({ check: "found", contentHash: after.document.contentHash });
    await core.close();
  });

  test("of a Note with everything left out has the name of a Note with no text", async () => {
    const { core, mind, write, copy } = await setUp();
    await write([left(heading(1, words.says(SECRETS.first)))]);
    const saved = await core.saveMindAsSource(mind.id);
    expect(saved.leftOut).toBe(1);
    const { document, text } = await copy(saved.id);
    expect(document.name).toBe(words.untitled);
    expect(secretsIn(text)).toEqual([]);
    await core.close();
  });
});

describe.each(LANGUAGES)("A Transcript's name, of an untitled Note ($language)", (words) => {
  const FIRST = words.says(SECRETS.first);
  const setUp = async () => {
    const seen: string[] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => true,
      async run(request) {
        seen.push(request.instructions, request.prompt);
        const folder = filesFolderOf(request);
        if (!folder) throw new Error("No files.");
        for (const [path, text] of await filesUnder(folder, folder)) seen.push(path, text);
        return { kind: "finished", reply: "Done." };
      },
    };
    const files = await conversationFilesOn(runner);
    const clock = manualClock();
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const { transcriber } = inProcessTranscriber();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: clock.now,
      ownAi: files.ownAi,
      conversationFilesStore: files.conversationFilesStore,
      audioCapture: capture,
      transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
    });
    core.on("consent.requested", ({ requestId }) => void core.respondToConsent(requestId, true));
    await core.updateSettings({
      user: { language: words.language },
      device: { meetingNoticeAccepted: true },
    });
    const record = async (mind: Mind) => {
      const meeting = await core.createMeeting({ mindId: mind.id });
      await core.startMeeting({ meetingId: meeting.id });
      for (let at = 0; at < 9_000; at += 500) {
        clock.advance(500);
        for (const source of ["microphone", "system"] as const) capture.push(source, 500);
      }
      await until(core, meeting.id, (transcript) => transcript.lines >= 2);
      return meeting.id;
    };
    const stop = async (meetingId: string) => {
      await core.stopMeeting(meetingId);
      const { documentId } = await until(core, meetingId, (each) => each.documentId !== null);
      if (!documentId) throw new Error("No Transcript.");
      await waitForProcessing(core, [documentId]);
      return documentId;
    };
    const nameOf = async (documentId: string) =>
      (await core.listDocuments()).find((each) => each.id === documentId)?.name;
    /** All the User's own AI is given for a request in another Note. */
    const given = async () => {
      const asked = await core.createMind({ title: "Asked in" });
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const ends: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (turn) => {
        if (turn.state !== "working") ends.push(turn);
      });
      await core.askInNote({ mindId: asked.id, pairingId: pairing.id, words: words.line });
      await expect
        .poll(() => ends.map((turn) => turn.state), { timeout: 20_000 })
        .toEqual(["landed"]);
      return seen.join("\n");
    };
    const untitled = async (blocks: JSONContent[]) => {
      const mind = await core.createMind({});
      const client = await connectToMind(core, mind.id);
      const write = async (written: JSONContent[]) => {
        writeMind(client, written);
        await client.settled();
      };
      await write(blocks);
      return { mind, write };
    };
    return { core, record, stop, nameOf, given, untitled };
  };

  // protects=ADR-0022: a new Transcript is named after the first line an AI may be given, once saved and when that line changes, and nothing its files show an AI holds the line left out; fails_when=the line left out is in the Transcript's name or in the conversation's files
  test("is the first line an AI may be given, and its files never show the one left out", async () => {
    const { core, record, stop, nameOf, given, untitled } = await setUp();
    const { mind, write } = await untitled([left(note(FIRST)), note(words.kept)]);
    const documentId = await stop(await record(mind));
    expect(await nameOf(documentId)).toBe(words.transcript(words.kept.replace(/[.。]$/u, "")));
    const sent = await given();
    expect(sent).toContain(words.kept.replace(/[.。]$/u, ""));
    expect(secretsIn(sent)).toEqual([]);
    await write([left(note(words.says(`${SECRETS.first} Two`))), note(words.line)]);
    expect(await nameOf(documentId)).toBe(words.transcript(words.line.replace(/[.。]$/u, "")));
    await core.close();
  }, 60_000);

  // protects=a Note with no line to give names its Transcript as one with no text does, a name the User typed stays the Transcript's, and a Transcript already named keeps its name when its line is left out later; fails_when=one of the three is named otherwise
  test("is none with no such line, a typed title's as typed, and one already named stays", async () => {
    const { core, record, stop, nameOf, untitled } = await setUp();
    const empty = await untitled([left(note(FIRST))]);
    expect(await nameOf(await stop(await record(empty.mind)))).toBe(words.alone);

    const titled = await untitled([left(note(FIRST)), note(words.kept)]);
    await core.renameMind(titled.mind.id, words.line);
    expect(await nameOf(await stop(await record(titled.mind)))).toBe(words.transcript(words.line));

    const named = await untitled([note(FIRST), note(words.kept)]);
    const documentId = await stop(await record(named.mind));
    const before = await nameOf(documentId);
    expect(before).toContain(SECRETS.first);
    await named.write([left(note(FIRST)), note(words.kept)]);
    expect(await nameOf(documentId)).toBe(before);
    await core.close();
  }, 60_000);
});
