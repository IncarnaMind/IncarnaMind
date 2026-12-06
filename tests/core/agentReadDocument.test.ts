/**
 * An agent reads a whole Document (#3573): through the same interface Claude Code or Codex use,
 * one within `READ_PART_TOKENS` comes back whole in one call, and a longer one in parts that join
 * with no gap and no overlap, each Passage with its id and place so it is cited as before. What the
 * agent may read is what it read before; a Document changed between two parts says so.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { READ_PART_TOKENS } from "../../src/core/agents/access";
import { estimateTokens } from "../../src/core/answers/context";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { MAX_NAME_LENGTH } from "../../src/core/documents";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolderAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

interface Read {
  documentId: string;
  document: string;
  passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
  previous: string | null;
  next: string | null;
  state: string;
}

const PLACES = ["Kendal", "Leeds", "Preston", "Bristol", "Inverness", "Lancaster"];

/** An interview of `turns` turns, each said once: no two lines of it are alike. */
const interview = (turns: number, said = "said") =>
  Array.from({ length: turns }, (_, at) =>
    at % 2 === 0
      ? `Imogen Hale: Question ${at + 1}, about the shop in ${PLACES[at % PLACES.length]}: what happened in week ${at + 3}?`
      : `Dorothy Pennick: In week ${at + 2} we ${said} ${at * 7 + 11} tents came back from ${PLACES[(at * 5) % PLACES.length]}, and ${at + 4} of them had a torn pole sleeve.`,
  ).join("\n");

const words = (text: string) => text.replace(/\s+/g, " ").trim();

/** Two transcripts, short and long, in "Interviews", and one in "Private": the agent may read "Interviews". */
async function library() {
  const { core } = await startAgentsCore(replyingModel());
  const source = await createSourceFolder();
  const shortText = interview(60);
  const longText = interview(800);
  await writeSourceFile(source, "Short interview.txt", shortText);
  const longPath = await writeSourceFile(source, "Long interview.txt", longText);
  await writeSourceFile(source, "Private interview.txt", interview(40, "counted"));
  const documents = await linkWithoutFolderAndProcess(core, source);
  const named = (name: string) => {
    const found = documents.find((each) => each.name === name);
    if (!found) throw new Error(`No Document ${name}.`);
    return found;
  };
  const [short, long, own] = [
    named("Short interview"),
    named("Long interview"),
    named("Private interview"),
  ];
  const shared = await core.createLibraryGroup({ name: "Interviews", description: "" });
  const kept = await core.createLibraryGroup({ name: "Private", description: "" });
  for (const each of [short, long]) await core.assignDocumentGroup(each.id, shared.id);
  await core.assignDocumentGroup(own.id, kept.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [shared.id] });
  const agent = await connectLegacyAgent(launch);
  const read = async (args: Record<string, unknown>) => {
    const result = await agent.callTool({ name: "read_passages", arguments: args });
    return { result, read: result.structuredContent as Read, text: resultText(result) };
  };
  /** Every part of a Document, from its start to its end. */
  const parts = async (documentId: string) => {
    const all = [await read({ documentId })];
    for (let last = all[0]; last?.read.next; last = all.at(-1)) {
      all.push(await read({ from: last.read.next }));
    }
    return all;
  };
  return {
    core,
    agent,
    read,
    parts,
    source,
    longPath,
    shortText,
    longText,
    short,
    long,
    own,
    kept,
  };
}

describe("an agent reading a Document", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Document within the size comes back whole in one call, each Passage with its id and place; fails_when=a Document from its start gives only its first few Passages
  it("reads one within the size whole, in one call, each Passage with its id and place", async () => {
    const { agent, read, short, shortText } = await library();
    const whole = await read({ documentId: short.id });
    expect(whole.result.isError ?? false).toBe(false);
    expect(estimateTokens(whole.text)).toBeLessThanOrEqual(READ_PART_TOKENS);
    expect(whole.read).toMatchObject({ documentId: short.id, previous: null, next: null });
    expect(whole.read.state).toBe(translate("en", "agents.read.state.whole"));
    expect(whole.read.passages.length).toBeGreaterThan(4);
    expect(words(whole.read.passages.map((each) => each.text).join("\n"))).toBe(words(shortText));

    // Each Passage is the one read around it, at the same place, and holds the text it shows.
    for (const passage of whole.read.passages) {
      const [around] = (await read({ passageId: passage.passageId })).read.passages;
      expect(around?.location).toBe(passage.location);
      expect(around?.text).toContain(passage.text);
    }
    const last = whole.read.passages.at(-1);
    const quote = last?.text.split("\n").at(-1) ?? "";
    const cited = await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId: last?.passageId, quote }] },
    });
    expect((cited.structuredContent as { citations: { check: string }[] }).citations).toEqual([
      expect.objectContaining({ check: "found", cite: expect.stringMatching(/^\[cite:/) }),
    ]);
  });

  // protects=a longer Document comes in parts within the size that join with no gap and no overlap, each read on from the part before's next; fails_when=a part repeats what the one before ended with, leaves a Passage out, or grows past the size
  it("reads a longer one in parts within the size that join with no gap and no overlap", async () => {
    const { parts, long, longText, agent } = await library();
    const read = await parts(long.id);
    expect(read.length).toBeGreaterThanOrEqual(3);
    expect(read.length).toBeLessThanOrEqual(
      Math.ceil(estimateTokens(longText) / READ_PART_TOKENS) + 1,
    );
    for (const part of read) {
      expect(part.result.isError ?? false).toBe(false);
      expect(estimateTokens(part.text)).toBeLessThanOrEqual(READ_PART_TOKENS);
      expect(part.read.document).toBe("Long interview");
    }
    for (const [at, part] of read.entries()) {
      const before = read[at - 1]?.read;
      expect(part.read.previous).toBe(before?.passages.at(-1)?.passageId ?? null);
      if (before) expect(part.read.passages[0]?.passageId).toBe(before.next);
    }
    expect(read.at(-1)?.read.next).toBeNull();
    const ids = read.flatMap((part) => part.read.passages.map((each) => each.passageId));
    expect(new Set(ids).size).toBe(ids.length);
    // Each part before the last says it isn't the whole Document and how much is left (#3586).
    let seen = 0;
    for (const part of read) {
      seen += part.read.passages.length;
      expect(part.read.state).toBe(
        part.read.next === null
          ? translate("en", "agents.read.state.end")
          : translate("en", "agents.read.left.other", {
              count: ids.length - seen,
              total: ids.length,
            }),
      );
    }
    const joined = read.flatMap((part) => part.read.passages.map((each) => each.text)).join("\n");
    expect(words(joined)).toBe(words(longText));

    // A Passage of a later part is cited as any Passage is.
    const middle = read[1]?.read.passages[2];
    const quote = middle?.text.split("\n").find((line) => line.startsWith("Dorothy")) ?? "";
    const cited = await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId: middle?.passageId, quote }] },
    });
    expect(
      (cited.structuredContent as { citations: { check: string }[] }).citations[0]?.check,
    ).toBe("found");
  });

  // protects=each part of a long Document, English or Chinese, read with its Citation tokens, reaches a Codex of the User's own whole when its script prints one part: within the 10,000 tokens Codex 0.170.0 keeps of what one script prints when nothing raises it, counted as Codex counts (UTF-8 bytes / 4 of the structuredContent), and still within the part size Claude Code is given (#3948); fails_when=a part grows past what Codex keeps of it
  it("reads every part within what Codex keeps of one script's output, in English and Chinese", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const source = await createSourceFolder();
    await writeSourceFile(source, "Long interview.txt", interview(800));
    await writeSourceFile(
      source,
      "长访谈.txt",
      Array.from({ length: 800 }, (_, at) =>
        at % 2 === 0
          ? `林晓：第${at + 1}个问题，关于${PLACES[at % PLACES.length]}的门店：第${at + 3}周发生了什么？`
          : `周敏：第${at + 2}周我们从${PLACES[(at * 5) % PLACES.length]}收回了${at * 7 + 11}顶帐篷，其中${at + 4}顶的撑杆套破了。`,
      ).join("\n"),
    );
    const documents = await linkWithoutFolderAndProcess(core, source);
    const shared = await core.createLibraryGroup({ name: "Interviews", description: "" });
    for (const each of documents) await core.assignDocumentGroup(each.id, shared.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Codex", folderIds: [shared.id] });
    const agent = await connectLegacyAgent(launch);
    const codexTokens = (value: unknown) =>
      Math.ceil(Buffer.byteLength(JSON.stringify(value), "utf8") / 4);
    for (const document of documents) {
      let parts = 0;
      let from: string | null = null;
      let args: Record<string, unknown> = { documentId: document.id, cited: true };
      do {
        const result = await agent.callTool({ name: "read_passages", arguments: args });
        expect(result.isError ?? false).toBe(false);
        expect(estimateTokens(resultText(result))).toBeLessThanOrEqual(READ_PART_TOKENS);
        expect(codexTokens(result.structuredContent)).toBeLessThanOrEqual(10_000);
        parts++;
        from = (result.structuredContent as Read).next;
        args = { from, cited: true };
      } while (from !== null);
      expect(parts).toBeGreaterThanOrEqual(2);
    }
  });

  // protects=reading on reaches only what reading around a Passage does: a Document outside the share is refused as before, from its start or from one of its Passages, and one unshared between two parts stops there; fails_when=reading on from a Passage passes over the pairing's Folders
  it("reads nothing more than before: outside the share is refused, from its start or from any Passage of it", async () => {
    const { core, read, own, long, kept } = await library();
    const other = await connectLegacyAgent(
      (await core.connectAgent({ name: "Codex", folderIds: [kept.id] })).launch,
    );
    const ownPassage = (
      (await other.callTool({ name: "read_passages", arguments: { documentId: own.id } }))
        .structuredContent as Read
    ).passages[0]?.passageId;
    for (const args of [{ documentId: own.id }, { from: ownPassage }, { passageId: ownPassage }]) {
      const refused = await read(args);
      expect(refused.result.isError).toBe(true);
      expect(refused.text).toMatch(/No such passage, Document, note or Citation/);
      expect(refused.text).not.toContain("Private");
    }

    const first = await read({ documentId: long.id });
    await core.assignDocumentGroup(long.id, kept.id);
    const after = await read({ from: first.read.next });
    expect(after.result.isError).toBe(true);
    expect(after.text).toMatch(/No such passage, Document, note or Citation/);
  });

  // protects=a Document whose file changed between two parts says so, and reads again from its start; fails_when=reading on from a Passage of the version before reads on in the new one, or answers as if the Document weren't there
  it("says a Document changed between two parts, and reads it again from its start", async () => {
    const { core, read, long, longPath } = await library();
    const first = await read({ documentId: long.id });
    expect(first.read.next).not.toBeNull();

    const revised = interview(800, "reckoned");
    await writeSourceFile(
      longPath.slice(0, longPath.lastIndexOf("/")),
      "Long interview.txt",
      revised,
    );
    await core.reconcileDocuments();
    await waitForDocuments(core, (documents) => {
      const now = documents.find((each) => each.id === long.id);
      expect(now?.status).toBe("ready");
      expect(now?.contentHash).not.toBe(long.contentHash);
    });

    const on = await read({ from: first.read.next });
    expect(on.result.isError).toBe(true);
    expect(on.text).toBe(
      "“Long interview” changed since you began reading it. Read it again from its start.",
    );
    const again = await read({ documentId: long.id });
    expect(again.read.passages[0]?.text).toContain("we reckoned");
  });

  // protects=reading around a Passage is as it was: up to three before and after it, each Passage whole; fails_when=a passageId read takes a part's size or leaves out a Passage's overlap
  it("reads around a Passage as before: at most three before and three after, each whole", async () => {
    const { read, long } = await library();
    const part = await read({ documentId: long.id });
    const middle = part.read.passages[10];
    const around = await read({ passageId: middle?.passageId, before: 3, after: 3 });
    expect(around.read.passages.map((each) => each.passageId)).toEqual(
      part.read.passages.slice(7, 14).map((each) => each.passageId),
    );
    for (const [at, passage] of around.read.passages.entries()) {
      expect(passage.text).toContain(part.read.passages[7 + at]?.text ?? "");
    }
    expect(around.read.passages[1]?.text.length).toBeGreaterThan(
      part.read.passages[8]?.text.length ?? 0,
    );
    expect(around.read.previous).toBe(part.read.passages[6]?.passageId);
    expect(around.read.next).toBe(part.read.passages[14]?.passageId);
  });

  // protects=an input a read doesn't use, or asks for more than it gives, is answered, not refused (#3586); fails_when=after or before with a documentId or from, or more than three around a Passage, is refused
  it("answers before and after it doesn't use, and gives three around a Passage when asked for more", async () => {
    const { read, long, parts } = await library();
    const first = await read({ documentId: long.id });
    for (const args of [
      { documentId: long.id, after: 50 },
      { documentId: long.id, before: 9, after: 9 },
    ]) {
      const again = await read(args);
      expect(again.result.isError ?? false).toBe(false);
      expect(again.read).toEqual(first.read);
    }
    const second = await read({ from: first.read.next });
    expect((await read({ from: first.read.next, after: 50 })).read).toEqual(second.read);

    const middle = first.read.passages[10];
    const asked = await read({ passageId: middle?.passageId, before: 7, after: 50 });
    expect(asked.result.isError ?? false).toBe(false);
    expect(asked.read).toEqual(
      (await read({ passageId: middle?.passageId, before: 3, after: 3 })).read,
    );
    expect(asked.read.passages).toHaveLength(7);
    const total = (await parts(long.id)).flatMap((part) => part.read.passages).length;
    expect(asked.read.state).toBe(
      translate("en", "agents.read.left.other", { count: total - 14, total }),
    );
  });

  // protects=an agent citing what it read gets the good quotes cited and is told which Passage it named that it doesn't have (#3573, #3597); fails_when=one unknown passageId refuses the whole call or hides which passageId wasn't found
  it("tells an agent citing what it read which Passage it doesn't have without losing the good quotes", async () => {
    const { agent, read, short } = await library();
    const whole = await read({ documentId: short.id });
    const quotes = whole.read.passages.flatMap((passage) =>
      passage.text
        .split("\n")
        .filter((line) => line.startsWith("Dorothy"))
        .map((quote) => ({ passageId: passage.passageId, quote })),
    );
    const cite = (citations: unknown[]) =>
      agent.callTool({ name: "cite", arguments: { citations } });

    const madeUp = "0001da17-5c2f-463f-a18d-5ee8be66219e";
    const named = await cite([quotes[0], { passageId: madeUp, quote: quotes[1]?.quote }]);
    expect(named.isError ?? false).toBe(false);
    const cited = named.structuredContent as {
      citations: {
        passageId: string | null;
        check: string;
        cite: string | null;
        document: string | null;
        location: string | null;
        text: string | null;
      }[];
    };
    expect(cited.citations).toHaveLength(2);
    expect(cited.citations[0]).toMatchObject({
      passageId: quotes[0]?.passageId,
      check: "found",
      text: null,
    });
    expect(cited.citations[0]?.cite).toMatch(/^\[cite:[a-z0-9]{8}\]$/);
    // The User has a Folder this agent wasn't given, so the not-found note says that too (#3544).
    expect(cited.citations[1]).toMatchObject({
      passageId: madeUp,
      check: "not-found",
      cite: null,
      document: null,
      location: null,
      text: `${translate("en", "agents.problem.citeNotFound", { passageId: madeUp })} ${translate("en", "agents.notShared")}`,
    });
  });

  // protects=a Transcript read whole, in parts, keeps every turn's time and speaker, in the interface's words as reading around a Passage gives them (#3582); fails_when=a part leaves out a turn's speaker mark where it leaves out the overlap, or names its speaker as the file does
  it("reads a long Transcript in parts with every turn's time and speaker, in the User's language", async () => {
    const { core } = await startAgentsCore(replyingModel());
    await core.updateSettings({ user: { language: "zh-CN" } });
    const speakers = ["Me", "Them", "Bob Treloar"];
    const turns = Array.from({ length: 400 }, (_, at) => ({
      speaker: speakers[at % 3] ?? "",
      text: `Turn ${at + 1}: the ferry to ${PLACES[at % PLACES.length]} leaves at ${(at % 12) + 1} o'clock.`,
    }));
    const clock = (seconds: number) =>
      `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.000`;
    const vtt = [
      "WEBVTT",
      "",
      ...turns.flatMap((turn, at) => [
        `${clock(at * 5)} --> ${clock(at * 5 + 4)}`,
        `<v ${turn.speaker}>${turn.text}`,
        "",
      ]),
    ].join("\n");
    const source = await createSourceFolder();
    await writeSourceFile(source, "Ferry call.vtt", vtt);
    const [call] = await linkWithoutFolderAndProcess(core, source);
    expect(call?.kind).toBe("transcript");
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [NOT_IN_A_FOLDER_ID] })).launch,
    );
    const parts: { read: Read; text: string }[] = [];
    for (let args: Record<string, unknown> = { documentId: call?.id }; ; ) {
      const result = await agent.callTool({ name: "read_passages", arguments: args });
      const part = { read: result.structuredContent as Read, text: resultText(result) };
      expect(estimateTokens(part.text)).toBeLessThanOrEqual(READ_PART_TOKENS);
      parts.push(part);
      if (!part.read.next) break;
      args = { from: part.read.next };
    }
    expect(parts.length).toBeGreaterThan(1);
    const said = parts
      .flatMap((part) => part.read.passages.map((each) => each.timedText ?? ""))
      .join("\n");
    const shown: Record<string, string> = {
      Me: translate("zh-CN", "transcript.speaker.me"),
      Them: translate("zh-CN", "transcript.speaker.them"),
    };
    for (const [at, turn] of turns.entries()) {
      const time = `${Math.floor((at * 5) / 60)}:${String((at * 5) % 60).padStart(2, "0")}`;
      expect(said).toContain(`[${time} ${shown[turn.speaker] ?? turn.speaker}] ${turn.text}`);
    }
  });

  // protects=read_passages takes a list of Passage ids (within one Document or across Documents, bounded and scope-checked) and handles text starts or invalid from/empty calls in plain words rather than raw validation or misleading "No such passage" errors (#3989); fails_when=passageIds is refused with "passageId or documentId must be text", a start given as text returns "No such passage", or an unshared Passage id leaks its existence
  it("reads a list of Passage ids and handles text starts with plain guidance (#3989)", async () => {
    const { core, read, short, long, own, kept } = await library();
    const shortWhole = await read({ documentId: short.id });
    const longPart = await read({ documentId: long.id });
    const s0 = shortWhole.read.passages[0]?.passageId ?? "";
    const s2 = shortWhole.read.passages[2]?.passageId ?? "";
    const l5 = longPart.read.passages[5]?.passageId ?? "";

    // 1. Multiple Passage ids from one Document: returns them in order, with cited handles when asked.
    const sameDoc = await read({ passageIds: [s2, s0, s2], cited: true });
    expect(sameDoc.result.isError ?? false).toBe(false);
    expect(sameDoc.read.documentId).toBe(short.id);
    expect(sameDoc.read.passages.map((each) => each.passageId)).toEqual([s0, s2]);
    expect(sameDoc.read.passages[0]?.text).toMatch(/\[:\d+\.1[a-z]{2}\]/);

    // 2. Multiple Passage ids spanning two Documents: returns grouped documents shape.
    const across = await read({ passageIds: [s0, l5] });
    expect(across.result.isError ?? false).toBe(false);
    const multi = across.result.structuredContent as {
      documents: {
        documentId: string;
        document: string;
        passages: { passageId: string; text: string }[];
      }[];
    };
    expect(multi.documents.map((doc) => doc.documentId)).toEqual([short.id, long.id]);
    expect(multi.documents[0]?.passages.map((p) => p.passageId)).toEqual([s0]);
    expect(multi.documents[1]?.passages.map((p) => p.passageId)).toEqual([l5]);

    // 3. Unshared Passage id inside passageIds: refused without leaking Private.
    const other = await connectLegacyAgent(
      (await core.connectAgent({ name: "Codex", folderIds: [kept.id] })).launch,
    );
    const ownPassage = (
      (await other.callTool({ name: "read_passages", arguments: { documentId: own.id } }))
        .structuredContent as Read
    ).passages[0]?.passageId;
    const leaked = await read({ passageIds: [s0, ownPassage] });
    expect(leaked.result.isError).toBe(true);
    expect(leaked.text).toMatch(/No such passage, Document, note or Citation/);
    expect(leaked.text).not.toContain("Private");
    await other.close();

    // 4. Empty passageIds or empty call: plain guidance, never "passageId or documentId must be text".
    const emptyList = await read({ passageIds: [] });
    expect(emptyList.result.isError).toBe(true);
    expect(emptyList.text).not.toContain("must be text");
    expect(emptyList.text).toContain("passageIds");

    const emptyCall = await read({});
    expect(emptyCall.result.isError).toBe(true);
    expect(emptyCall.text).not.toContain("must be text");
    expect(emptyCall.text).toContain("documentId");

    // 5. Text start with documentId ("0" / "start"): reads from start cleanly!
    for (const start of ["0", "start", "beginning"]) {
      const fromStart = await read({ documentId: short.id, from: start });
      expect(fromStart.result.isError ?? false, start).toBe(false);
      expect(fromStart.read).toEqual(shortWhole.read);
    }

    // 6. Text start that isn't a valid next cursor: plain actionable guidance, NOT "No such passage".
    for (const args of [
      { from: "0" },
      { from: "start" },
      { from: "Chapter 2" },
      { documentId: short.id, from: "Section 3" },
    ]) {
      const bad = await read(args);
      expect(bad.result.isError).toBe(true);
      expect(bad.text).not.toMatch(/No such passage/);
      expect(bad.text).toContain("next");
    }

    // 7. MCP schema accepts array `passageId` and numeric `from` directly (#3989).
    const arrayOneDoc = await read({ passageId: [s2, s0], cited: true });
    expect(arrayOneDoc.result.isError ?? false).toBe(false);
    expect(arrayOneDoc.read.documentId).toBe(short.id);
    expect(arrayOneDoc.read.passages.map((each) => each.passageId)).toEqual([s0, s2]);

    const arrayAcross = await read({ passageId: [s0, l5] });
    expect(arrayAcross.result.isError ?? false).toBe(false);
    const arrayMulti = arrayAcross.result.structuredContent as {
      documents: { documentId: string; passages: { passageId: string }[] }[];
    };
    expect(arrayMulti.documents.map((doc) => doc.documentId)).toEqual([short.id, long.id]);

    const numStart = await read({ documentId: short.id, from: 0 });
    expect(numStart.result.isError ?? false).toBe(false);
    expect(numStart.read).toEqual(shortWhole.read);

    const numBad = await read({ documentId: short.id, from: 42 });
    expect(numBad.result.isError).toBe(true);
    expect(numBad.text).not.toMatch(/Invalid arguments|No such passage/);
    expect(numBad.text).toContain("next");
  });

  // protects=read_passages resolves exact Document names (display name or unrenamed filename) on documentId and documentIds without list_minds on both claude-code and opencode clients, treats UUID-shaped strings strictly as ids even if a Document is named like a UUID, refuses ambiguous names with readable candidates only, refuses unknown and walled names with byte-identical messages leaking nothing about walled Documents, and preserves case and surrounding spaces (#4043); fails_when=a named read needs list_minds, guesses a closest match, leaks a walled Document, or resolves a UUID string as a name
  it("resolves exact Document names in read_passages without leaking walled Documents or guessing (#4043)", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const folderA = await core.createLibraryGroup({ name: "Operations", description: "" });
    const folderB = await core.createLibraryGroup({ name: "Archive", description: "" });
    const walled = await core.createLibraryGroup({ name: "Board Wall", description: "" });
    await core.updateLibraryGroup(walled.id, {
      name: walled.name,
      description: walled.description,
      keepInside: true,
    });

    const srcA = await createSourceFolder();
    const srcB = await createSourceFolder();
    const srcWalled = await createSourceFolder();

    const [harbour, auditTwo, dupA, uuidNamed, renamedDoc, longNamedDoc] = await addAndProcess(
      core,
      [
        await writeSourceFile(
          srcA,
          "Harbour report.md",
          "# Harbour report\n\nBudget is 5,840,200.\n",
        ),
        await writeSourceFile(
          srcA,
          "Second audit.md",
          "# Second audit\n\nCrane uptime is 89.2%.\n",
        ),
        await writeSourceFile(srcA, "Shared brief.md", "# Shared brief A\n\nFrom operations.\n"),
        await writeSourceFile(srcA, "Uuid host.md", "# UUID host\n\nNamed like a UUID.\n"),
        await writeSourceFile(srcA, "old-draft.md", "# Board Pack\n\nRenamed document text.\n"),
        await writeSourceFile(
          srcA,
          "long-title.md",
          "# Long Title\n\nExact 500-char Document name.\n",
        ),
      ],
    );
    const [dupB] = await addAndProcess(core, [
      await writeSourceFile(srcB, "Shared brief.md", "# Shared brief B\n\nFrom archive.\n"),
    ]);
    const [walledSecret, walledDup] = await addAndProcess(core, [
      await writeSourceFile(srcWalled, "Secret Budget.md", "# Secret Budget\n\nPrivate figures.\n"),
      await writeSourceFile(srcWalled, "Shared brief.md", "# Walled brief\n\nMust never leak.\n"),
    ]);
    if (
      !harbour ||
      !auditTwo ||
      !dupA ||
      !dupB ||
      !uuidNamed ||
      !renamedDoc ||
      !longNamedDoc ||
      !walledSecret ||
      !walledDup
    ) {
      throw new Error("Expected all fixture Documents to be processed.");
    }

    const fakeUuidName = "22222222-2222-4222-8222-222222222222";
    const maxLengthName = `Harbour ${"x".repeat(MAX_NAME_LENGTH - "Harbour ".length)}`;
    expect(maxLengthName).toHaveLength(MAX_NAME_LENGTH);
    await core.renameDocument(uuidNamed.id, fakeUuidName);
    await core.renameDocument(renamedDoc.id, "Board Pack");
    await core.renameDocument(longNamedDoc.id, maxLengthName);

    for (const doc of [harbour, auditTwo, dupA, uuidNamed, renamedDoc, longNamedDoc]) {
      await core.assignDocumentGroup(doc.id, folderA.id);
    }
    await core.assignDocumentGroup(dupB.id, folderB.id);
    await core.assignDocumentGroup(walledSecret.id, walled.id);
    await core.assignDocumentGroup(walledDup.id, walled.id);

    await core.setAgentsEnabled(true);

    for (const client of ["claude-code", "opencode"] as const) {
      const conn = await core.connectAgent({
        name: client === "claude-code" ? "Claude Code" : "OpenCode",
        client,
        folderIds: [folderA.id, folderB.id],
      });
      const agent = await connectLegacyAgent(conn.launch);
      try {
        // 1. Single Document by exact display name and by exact unrenamed filename, no list_minds.
        const byDisplay = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Harbour report", cited: true },
        });
        expect(byDisplay.isError).toBeFalsy();
        expect((byDisplay.structuredContent as Read).documentId).toBe(harbour.id);
        expect(resultText(byDisplay)).toContain("5,840,200");

        const byFile = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Harbour report.md", cited: true },
        });
        expect(byFile.isError).toBeFalsy();
        expect((byFile.structuredContent as Read).documentId).toBe(harbour.id);

        // 1b. Exact Document name with from: "start" / "0" reads from start instead of fromInvalid,
        // and walled/unknown names with from: "start" still return byte-identical not-found refusals.
        for (const args of [
          { documentId: "Harbour report", from: "start" },
          { documentId: "Harbour report.md", from: "0" },
        ]) {
          const namedStart = await agent.callTool({ name: "read_passages", arguments: args });
          expect(namedStart.isError).toBeFalsy();
          expect((namedStart.structuredContent as Read).documentId).toBe(harbour.id);
        }
        const walledStart = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Secret Budget", from: "start" },
        });
        const unknownStart = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Does Not Exist", from: "start" },
        });
        expect(walledStart.isError).toBe(true);
        expect(unknownStart.isError).toBe(true);
        expect(resultText(walledStart)).toBe(resultText(unknownStart));
        expect(resultText(walledStart)).not.toContain("Secret Budget");

        // 2. Two named Documents in one call via documentIds (display name + unrenamed filename).
        const pair = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: ["Harbour report", "Second audit.md"], cited: true },
        });
        expect(pair.isError).toBeFalsy();
        const pairBody = pair.structuredContent as { documents: { documentId: string }[] };
        expect(pairBody.documents.map((d) => d.documentId)).toEqual([harbour.id, auditTwo.id]);
        expect(resultText(pair)).toContain("5,840,200");
        expect(resultText(pair)).toContain("89.2%");

        // 3. Real UUID ids keep working as today.
        const byId = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: auditTwo.id },
        });
        expect(byId.isError).toBeFalsy();
        expect((byId.structuredContent as Read).documentId).toBe(auditTwo.id);

        // 4. UUID-shaped name is strictly treated as an id, never resolved by name.
        const uuidAsName = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: fakeUuidName },
        });
        expect(uuidAsName.isError).toBe(true);
        expect(resultText(uuidAsName)).toMatch(/No such passage, Document, note or Citation/);
        expect(resultText(uuidAsName)).not.toContain(uuidNamed.id);

        // 5. Ambiguous exact name refuses and lists ONLY the 2 readable candidates (never the 3rd walled one).
        const ambiguous = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Shared brief" },
        });
        expect(ambiguous.isError).toBe(true);
        const ambText = resultText(ambiguous);
        expect(ambText).toContain(dupA.id);
        expect(ambText).toContain(dupB.id);
        expect(ambText).not.toContain(walledDup.id);
        expect(ambText).not.toContain("Walled brief");

        // 6. Unknown name and walled Document name return BYTE-FOR-BYTE identical refusals (zero leak).
        const walledSingle = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Secret Budget" },
        });
        const unknownSingle = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Does Not Exist" },
        });
        expect(walledSingle.isError).toBe(true);
        expect(unknownSingle.isError).toBe(true);
        expect(resultText(walledSingle)).toBe(resultText(unknownSingle));
        expect(resultText(walledSingle)).not.toContain("Secret Budget");
        expect(resultText(walledSingle)).not.toContain(walledSecret.id);
        expect(resultText(walledSingle)).toContain(harbour.id);

        const walledMany = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: ["Harbour report", "Secret Budget.md"] },
        });
        const unknownMany = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: ["Harbour report", "No Such File.md"] },
        });
        expect(walledMany.isError).toBe(true);
        expect(unknownMany.isError).toBe(true);
        expect(resultText(walledMany)).toBe(resultText(unknownMany));
        expect(resultText(walledMany)).not.toContain(walledSecret.id);

        // 7. Exact case and surrounding spaces required (no closest guess).
        for (const wrong of ["harbour report", " Harbour report ", "Harbour report ", "Harbour"]) {
          const miss = await agent.callTool({
            name: "read_passages",
            arguments: { documentId: wrong },
          });
          expect(miss.isError).toBe(true);
          expect(resultText(miss)).toBe(resultText(unknownSingle));
        }

        // 7b. Two everyday non-matching names in documentIds return one refusal listing every
        // readable candidate with its id, so the immediate next read_passages call succeeds.
        const everydayMiss = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: ["the harbour report", "the second audit"], cited: true },
        });
        expect(everydayMiss.isError).toBe(true);
        const everydayText = resultText(everydayMiss);
        expect(everydayText).toContain(`“Harbour report” (${harbour.id})`);
        expect(everydayText).toContain(`“Second audit” (${auditTwo.id})`);
        expect(everydayText).not.toContain(walledSecret.id);
        const retryPair = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: [harbour.id, auditTwo.id], cited: true },
        });
        expect(retryPair.isError).toBeFalsy();
        expect(resultText(retryPair)).toContain("5,840,200");
        expect(resultText(retryPair)).toContain("89.2%");

        // 8. Renamed Document matches its new display name and never its old disk filename.
        const byNewName = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "Board Pack" },
        });
        expect(byNewName.isError).toBeFalsy();
        expect((byNewName.structuredContent as Read).documentId).toBe(renamedDoc.id);

        const byOldFile = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: "old-draft.md" },
        });
        expect(byOldFile.isError).toBe(true);
        expect(resultText(byOldFile)).toBe(resultText(unknownSingle));

        // 9. Exact name at MAX_NAME_LENGTH (500 chars) succeeds; MAX_NAME_LENGTH + 1 is refused.
        const atMaxSingle = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: maxLengthName },
        });
        expect(atMaxSingle.isError).toBeFalsy();
        expect((atMaxSingle.structuredContent as Read).documentId).toBe(longNamedDoc.id);
        expect(resultText(atMaxSingle)).toContain("Exact 500-char Document name.");

        const atMaxMany = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: [maxLengthName, "Harbour report"] },
        });
        expect(atMaxMany.isError).toBeFalsy();
        const atMaxManyBody = atMaxMany.structuredContent as {
          documents: { documentId: string }[];
        };
        expect(atMaxManyBody.documents.map((d) => d.documentId)).toEqual([
          longNamedDoc.id,
          harbour.id,
        ]);

        const overMax = `${maxLengthName}x`;
        expect(overMax).toHaveLength(MAX_NAME_LENGTH + 1);
        const overMaxSingle = await agent.callTool({
          name: "read_passages",
          arguments: { documentId: overMax },
        });
        expect(overMaxSingle.isError).toBe(true);
        expect(resultText(overMaxSingle)).toContain(`longer than ${MAX_NAME_LENGTH} characters`);

        const overMaxMany = await agent.callTool({
          name: "read_passages",
          arguments: { documentIds: [overMax] },
        });
        expect(overMaxMany.isError).toBe(true);
        expect(resultText(overMaxMany)).toContain(`longer than ${MAX_NAME_LENGTH} characters`);
      } finally {
        await agent.close();
      }
    }
  });
});
