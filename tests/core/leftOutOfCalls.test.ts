/**
 * What the User left out of what an AI is given, during a call (ADR-0022): looked for in the names a
 * cloud transcription service is told and in every request a Question about the Note sends.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { CloudConnect } from "../../src/core/transcription/cloud/socket";
import { createFakeCloud, createFakeCloudFetch } from "../../src/core/transcription/fakeCloud";
import { answerEnded } from "../helpers/citations";
import { createMemoryKeychain, createTempDataFolder } from "../helpers/core";
import { waitForProcessing } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

const WORDS = [
  {
    language: "en",
    title: "Renewal call",
    kept: "Halvard Finch leads the renewal.",
    keptName: "Halvard Finch",
    names: {
      paragraph: "Ottoline Brask",
      item: "Perrin Oakhollow",
      quote: "Isolde Varga",
      cell: "Tamsin Roe",
      table: "Corwin Slate",
    },
    says: (name: string) => `The price was agreed with ${name} last week.`,
    question: "Who leads the renewal and what was agreed?",
  },
  {
    language: "zh-CN",
    title: "续约电话",
    kept: "续约由 Halvard Finch 负责。",
    keptName: "Halvard Finch",
    names: {
      paragraph: "Ottoline Brask",
      item: "Perrin Oakhollow",
      quote: "Isolde Varga",
      cell: "Tamsin Roe",
      table: "Corwin Slate",
    },
    says: (name: string) => `上周与 ${name} 谈定了价格。`,
    question: "续约由谁负责，谈定了什么？",
  },
] as const;
type Words = (typeof WORDS)[number];

const left = (block: JSONContent, isOff: boolean): JSONContent => ({
  ...block,
  attrs: { ...block.attrs, ...(isOff && { includeInContext: false }) },
});
const cellOf = (block: JSONContent): JSONContent => ({ type: "tableCell", content: [block] });
const table = (...cells: JSONContent[]): JSONContent => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: [{ type: "tableRow", content: cells.map(cellOf) }],
});

/** A paragraph and a table left out whole, and a list's item, a quote's paragraph and a cell. */
const noteOf = ({ kept, names, says }: Words, isOff: boolean): JSONContent[] => [
  note(kept),
  left(note(says(names.paragraph)), isOff),
  {
    type: "bulletList",
    attrs: { id: randomUUID() },
    content: [note(kept), left(note(says(names.item)), isOff)].map((each) => ({
      type: "listItem",
      content: [each],
    })),
  },
  {
    type: "blockquote",
    attrs: { id: randomUUID() },
    content: [note(kept), left(note(says(names.quote)), isOff)],
  },
  table(note(kept), left(note(says(names.cell)), isOff)),
  left(table(note(says(names.table)), note("12")), isOff),
];

/** What a call on a cloud service sends that service, and what a typed Question sends the model. */
async function call(words: Words, isOff: boolean) {
  const told: string[] = [];
  const fake = createFakeCloud();
  const cloud: CloudConnect = (url, key, events, auth) => {
    told.push(decodeURIComponent(url));
    const socket = fake(url, key, events, auth);
    return {
      ...socket,
      send(data) {
        if (typeof data === "string") told.push(data);
        socket.send(data);
      },
    };
  };
  // A model that can't call Tools has its search question rewritten from the Note.
  const model = scriptedModel(
    ({ tools }) =>
      tools.length > 0
        ? { error: { status: 400, message: "this model does not support tools" } }
        : { text: words.kept },
    { generate: () => ({ text: "renewal" }) },
  );
  const { core, record } = await transcribingCore(await createTempDataFolder(), {
    model,
    cloud,
    cloudFetch: createFakeCloudFetch(),
    keychain: createMemoryKeychain(),
  });
  core.on("consent.requested", ({ requestId }) => void core.respondToConsent(requestId, true));
  await core.updateSettings({ user: { language: words.language } });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key" });
  await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
  const mind = await core.createMind({ title: words.title });
  const client = await connectToMind(core, mind.id);
  writeMind(client, noteOf(words, isOff));
  await client.settled();
  await core.searchMinds("read");
  const meeting = await core.createMeeting({ mindId: mind.id });
  await core.startMeeting({ meetingId: meeting.id });
  await until(core, meeting.id, (each) => each.cloud === "soniox");
  record(3000);
  await expect.poll(() => told.join("\n"), { timeout: 20_000 }).toContain(words.keptName);
  const transcript = await until(
    core,
    meeting.id,
    (each) => each.lines >= 1 && each.documentId !== null,
  );
  if (!transcript.documentId) throw new Error("Transcript Document not created.");
  await waitForProcessing(core, [transcript.documentId]);
  const asked = [];
  for (const text of [words.question, words.question]) {
    const result = await core.askMeetingQuestion({ meetingId: meeting.id, text });
    if (!result.asked) throw new Error("Not asked.");
    asked.push((await answerEnded(core, result.answerId)).event);
  }
  expect(asked).toEqual(["finished", "finished"]);
  await core.stopMeeting(meeting.id);
  const namesIn = (sent: string) =>
    Object.entries(words.names).flatMap(([kind, name]) => (sent.includes(name) ? [kind] : []));
  const answers = model.doStreamCalls.map(({ prompt }) => JSON.stringify(prompt)).join("\n");
  const rewrites = model.doGenerateCalls.map(({ prompt }) => JSON.stringify(prompt));
  expect(answers).toContain(words.kept);
  expect(rewrites.join("\n")).toContain(words.kept);
  return {
    service: namesIn(told.join("\n")),
    question: namesIn(answers),
    rewrite: namesIn(rewrites.join("\n")),
  };
}

describe.each(WORDS)("Words left out of what an AI is given, in a call ($language)", (words) => {
  // protects=ADR-0022: no name in a paragraph, a list's item, a quote, a cell or a table the User left out is told to a cloud transcription service, nor is its text in the request of a Question about the Note or of the search question rewritten from it, while with the switches on each holds them; fails_when=one is sent, or none is with the switches on; no_claim=which names the engine on this computer is told
  test("reach neither a cloud transcription service nor a Question's requests", async () => {
    const all = Object.keys(words.names);
    expect(await call(words, true)).toEqual({ service: [], question: [], rewrite: [] });
    expect(await call(words, false)).toEqual({ service: all, question: all, rewrite: all });
  }, 120_000);
});
