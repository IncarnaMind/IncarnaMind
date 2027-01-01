/**
 * After Stop, a Meeting's notes filled in from its Transcript (#142), through the core's public
 * interface as the meeting bar uses it: under each of the User's lines, or in sections when there
 * are none, every retained addition AI text citing the Transcript, one Undo, and nothing written
 * when no safe item survives, a quit cuts it short, or Local mode keeps it off the cloud.
 */

import { randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { wrapLanguageModel } from "ai";
import { describe, expect, test, vi } from "vitest";
import type {
  ChatModelChoice,
  ChatModelFactory,
  CitationLocation,
  Core,
  CoreAdapters,
  Meeting,
  MeetingFill,
  SpeakerSeparator,
} from "../../src/core";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  DATABASE_FILE,
  type Document,
  type RetainedFigureAnalysis,
} from "../../src/core";
import { CITE_RETRY_INSTRUCTIONS, QUOTE_RETRY_INSTRUCTIONS } from "../../src/core/answers/prompt";
import type { WindowedPassage } from "../../src/core/documents/search";
import type { FakeCaptureOptions } from "../../src/core/meetings/fakeCapture";
import {
  evenParts,
  FILL_PART_TOKENS,
  halved,
  orStopped,
  resized,
  transcriptParts,
} from "../../src/core/meetings/fill";
import type { FillSection } from "../../src/core/meetings/fillPrompt";
import { openDatabase } from "../../src/core/storage";
import { createFakeChatModel } from "../../src/main/fakeChat";
import { citationAttributesOf } from "../../src/shared/citations";
import { clockTime } from "../../src/shared/clock";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { formatLocation } from "../../src/shared/locations";
import { mindModelOf, setMindModel } from "../../src/shared/mindModel";
import { setMindScope } from "../../src/shared/mindScope";
import { pendingProposals } from "../../src/shared/proposals";
import { folderScope } from "../../src/shared/searchScope";
import { checkReply, isCheckRun, type Plan } from "../helpers/checks";
import { mindCitations, shownPassages, transcriptCitations } from "../helpers/citations";
import { createMemoryKeychain, createTempDataFolder, saveProviderUnasked } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import {
  editMind,
  exactly,
  heading,
  note,
  readMind,
  shownWithAiText,
  writeMind,
} from "../helpers/minds";
import {
  type GenerateCall,
  type GeneratedReply,
  judgesNothing,
  type ModelCall,
  questionOf,
  scriptedModel,
} from "../helpers/models";
import {
  fakeSeparator,
  savedCues,
  toldCues,
  transcribingCore,
  until,
} from "../helpers/transcription";

const SECOND = 1000;
const MY_LINES = [
  "We agreed the enterprise price is 45 dollars a seat",
  "Dana will send the contract by Friday",
  "The rollout starts in the second quarter",
] as const;
const THEIR_LINES = ["The budget is approved for this year", "We still need the security review"];
/** A call held in Chinese: what the microphone and the computer's sound say in turn. */
const CHINESE_LINES = {
  mine: ["我们同意企业版每个席位 45 美元", "周五之前我把合同寄过去", "第二季度开始上线"],
  theirs: ["今年的预算已经批了", "安全审查还没做"],
} as const;

const block = (text: string, tag: string) =>
  new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? null;

const isFill = (call: ModelCall) =>
  call.prompt.includes("Fill them in from the transcript") || call.prompt.includes("took no notes");

/** A fill's first request, before its records: one per time the notes are made. */
const fillRun = (call: ModelCall) =>
  isFill(call) && !call.results.some((result) => result.tool === "cite");

function fact(
  id: string,
  topic: string,
  body: string,
  {
    heading,
    lines = [],
    sections = [],
    claim = false,
    citations = [...body.matchAll(/\[\^(\d+)\]/g)].map((match) => Number(match[1])),
  }: {
    heading?: string;
    lines?: string[];
    sections?: FillSection[];
    claim?: boolean;
    citations?: number[];
  } = {},
): string {
  return [
    `### FACT ${id}`,
    "```json",
    JSON.stringify({
      topic,
      ...(heading !== undefined && { heading }),
      citations: [...new Set(citations)],
      lines,
      sections,
      claim,
      supersedes: [],
    }),
    "```",
    body,
    `### END ${id}`,
  ].join("\n");
}

function overview(body: string, citations?: number[]): string {
  return [
    "### OVERVIEW",
    "```json",
    JSON.stringify({
      citations: citations ?? [...body.matchAll(/\[\^(\d+)\]/g)].map((match) => Number(match[1])),
    }),
    "```",
    body,
    "### END OVERVIEW",
  ].join("\n");
}

const lineFact = (line: string, topic: string, body: string) =>
  fact(`P1_${line}`, topic, body, { lines: [line] });

function expectNoCitationRepair(model: ReturnType<typeof scriptedModel>): void {
  const calls = [...model.doStreamCalls, ...model.doGenerateCalls];
  for (const instructions of [CITE_RETRY_INSTRUCTIONS, QUOTE_RETRY_INSTRUCTIONS]) {
    expect(
      calls.filter((call) => JSON.stringify(call.prompt).includes(instructions.slice(0, 80))),
    ).toEqual([]);
  }
}

/**
 * A model that fills notes in as `reply` says, citing the transcript lines `quotes` names by
 * marker, and checks claims as `plans` say.
 */
function fillingModel(
  reply: string | ((prompt: string) => string),
  quotes: Record<number, string>,
  plans: Record<string, Plan> = {},
  {
    failing = () => false,
    error = { status: 500, message: "The model is overloaded." },
    held,
    pauseAfter = 0,
    reached,
    seen,
    generate,
  }: {
    failing?: () => boolean;
    /** What a failing fill request gets back. */
    error?: { status: number; message: string };
    held?: Promise<void>;
    pauseAfter?: number;
    reached?: () => void;
    seen?: (call: ModelCall) => void;
    generate?: (call: GenerateCall) => GeneratedReply;
  } = {},
) {
  return scriptedModel(
    (call) => {
      seen?.(call);
      if (isCheckRun(call)) return checkReply(call, plans);
      if (!isFill(call)) return { text: "OK" };
      if (failing()) return { error };
      const shown = shownPassages(block(call.prompt, "live-transcript") ?? "");
      const citations = transcriptCitations(call, shown, quotes);
      if (citations) return citations;
      const text = typeof reply === "string" ? reply : reply(call.prompt);
      return { text, ...(held && { pause: { after: pauseAfter, until: held, reached } }) };
    },
    { ...(generate && { generate }) },
  );
}

/**
 * A Meeting with notes `notes` (none: an empty Mind), recorded for 12 seconds and stopped; the
 * microphone says `lines.mine` in turn and the computer's sound `lines.theirs`.
 */
async function recorded(
  model: ReturnType<typeof scriptedModel>,
  notes: Parameters<typeof writeMind>[1] | null,
  before?: (core: Core) => Promise<void>,
  inMind?: (client: MindClient) => void,
  {
    speakerSeparator,
    lines = { mine: MY_LINES, theirs: THEIR_LINES },
    createChatModel,
    stop = (core, meetingId) => core.stopMeeting(meetingId),
    capture,
    cloud = false,
    keychain,
    notesBeforeSpeakers,
    folder,
    ollamaModels,
  }: {
    speakerSeparator?: SpeakerSeparator;
    /** What the Ollama on this computer says of its models: none, no window. */
    ollamaModels?: CoreAdapters["ollamaModels"];
    /** The Folder the Meeting's Note is made in, once `before` has run: none, no Folder. */
    folder?: () => string | undefined;
    /** How Stop is pressed. */
    stop?: (core: Core, meetingId: string) => Promise<unknown>;
    /**
     * Claude Haiku 5.5 on its service, allowed, as the Answers model: a model off this computer.
     * "openai": GPT-5.4 mini, whose input limit leaves its window more room for a reply than any
     * call asks.
     */
    cloud?: boolean | "openai";
    /** The keychain its key is kept with, for a start after this one that reads it. */
    keychain?: ReturnType<typeof createMemoryKeychain>;
    /** What the fake capture does: the computer's sound silent, for a recording of a room. */
    capture?: FakeCaptureOptions;
    /** Whether a call's notes start before its speakers are told apart: unset, the default. */
    notesBeforeSpeakers?: () => boolean;
    lines?: { mine: readonly string[]; theirs: readonly string[] };
    /** Models made from each spec, around `model`. */
    createChatModel?: ChatModelFactory;
  } = {},
) {
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, {
    model,
    engine: { lines: lines.mine, theirLines: lines.theirs },
    ...(speakerSeparator && { speakerSeparator }),
    ...(createChatModel && { createChatModel }),
    ...(capture && { capture }),
    ...(keychain && { keychain }),
    ...(notesBeforeSpeakers && { notesBeforeSpeakers }),
    ...(ollamaModels && { ollamaModels }),
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  if (cloud) {
    const kind = cloud === "openai" ? "openai" : "anthropic";
    const modelId = cloud === "openai" ? "gpt-5.4-mini" : "claude-haiku-5-5";
    const saved = await core.saveChatProvider({ kind, apiKey: "sk-test", modelId });
    for (const flow of ["chat", "checks"] as const) {
      if (saved.service) await core.allowDataFlow(flow, saved.service.id);
    }
    await core.updateSettings({ user: { chatModel: { providerId: saved.id, modelId } } });
  }
  await before?.(core);
  const folderId = folder?.();
  const meeting = await core.createMeeting(folderId ? { folderId } : undefined);
  const client = await connectToMind(core, meeting.mindId);
  if (notes) writeMind(client, notes);
  inMind?.(client);
  await client.settled();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  record(12 * SECOND);
  await until(core, meeting.id, (live) => live.lines >= 5);
  await stop(core, meeting.id);
  return { core, meeting, client, dataDir, record };
}

async function fillOf(core: Core, meetingId: string): Promise<MeetingFill | null> {
  return (await core.listMeetings()).find((each) => each.id === meetingId)?.fill ?? null;
}

const waitFor = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 20_000, interval: 20 });

async function settledFill(core: Core, meeting: Meeting): Promise<MeetingFill> {
  return waitFor(async () => {
    const fill = await fillOf(core, meeting.id);
    if (!fill || fill.state === "waiting" || fill.state === "filling") {
      throw new Error(`Not yet: ${JSON.stringify(fill)}`);
    }
    return fill;
  });
}

/** A Folder holding `files` (name: text): a Note in it has its claims checked there (#2306). */
async function callFolder(core: Core, files: Record<string, string>): Promise<string> {
  const sources = await createSourceFolder();
  const added = await addAndProcess(
    core,
    await Promise.all(
      Object.entries(files).map(([name, text]) => writeSourceFile(sources, name, text)),
    ),
  );
  const folder = await core.createLibraryGroup({ name: "Call documents", description: "" });
  await core.moveToFolder({ documentIds: added.map((each) => each.id), folderId: folder.id });
  return folder.id;
}

/** The Mind's lines as shown, AI text in «», a Citation as \uFFFC. */
/** The Note's top-level Blocks as read: a heading with ##, a bullet with -, AI text in «». */
const outline = (client: MindClient) => {
  const lines: string[] = [];
  readMind(client).forEach((block) => {
    if (block.type.name === "heading") lines.push(`## ${shownWithAiText(block)}`);
    else if (block.type.name === "bulletList") {
      block.forEach((item) => {
        lines.push(`- ${item.firstChild ? shownWithAiText(item.firstChild) : ""}`);
      });
    } else lines.push(shownWithAiText(block));
  });
  return lines;
};

const shown = (client: MindClient) => {
  const lines: string[] = [];
  readMind(client).descendants((node) => {
    if (node.type.name === "paragraph" || node.type.name === "heading") {
      lines.push(shownWithAiText(node));
      return false;
    }
    return true;
  });
  return lines;
};

const citationsShownAs = (client: MindClient, text: string) => {
  const found: ReturnType<typeof citationAttributesOf>[][] = [];
  readMind(client).descendants((node) => {
    if (node.type.name !== "paragraph") return true;
    if (shownWithAiText(node) === text) {
      const citations: ReturnType<typeof citationAttributesOf>[] = [];
      node.descendants((child) => {
        if (child.type.name === "citation") citations.push(citationAttributesOf(child.attrs));
      });
      found.push(citations);
    }
    return false;
  });
  return found;
};

/** A reply that fills the first of `NOTES`' lines in, with its overview. */
const PRICING_REPLY = [
  lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
  overview("The call covered pricing [^1]."),
].join("\n\n");

const NOTES = [
  heading(2, "Pricing"),
  note("price → Q2?"),
  note("contract"),
  heading(2, "Rollout"),
  note("start date"),
];

describe("After Stop, the notes are filled in from the Transcript (#142)", {
  timeout: 60_000,
}, () => {
  test.each([false, true])(
    "a kept-inside Analysis table in notes fill, inside its Folder: %s",
    async (inside) => {
      const prompts: string[] = [];
      const model = fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        {
          seen: (call) => {
            if (isFill(call)) prompts.push(call.prompt);
          },
        },
      );
      let secret: Document | undefined;
      let vaultId: string | undefined;
      const binding = { id: "meeting-wall-run", table: { result: "exposure" } };
      const { core, meeting } = await recorded(
        model,
        null,
        async (started) => {
          const source = await createSourceFolder();
          [secret] = await addAndProcess(started, [
            await writeSourceFile(source, "Private Ledger.md", "Confidential 987654."),
          ]);
          if (!secret) throw new Error("missing Document");
          const vault = await started.createLibraryGroup({ name: "Vault", description: "" });
          vaultId = vault.id;
          await started.updateLibraryGroup(vault.id, {
            name: "Vault",
            description: "",
            keepInside: true,
          });
          await started.assignDocumentGroup(secret.id, vault.id);
        },
        (client) => {
          if (!secret) throw new Error("missing Document");
          const citation = {
            passageId: "p-secret",
            documentId: secret.id,
            documentName: secret.name,
            contentHash: secret.contentHash ?? "h",
            pageFrom: 1,
            pageTo: 1,
            location: { kind: "page" as const, from: 1, to: 1 },
            quote: "Confidential 987654.",
            check: "found" as const,
            checkReason: null,
          };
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
                citation,
              },
            ],
            versions: null,
            values: [],
            tables: [
              {
                key: binding.table,
                label: "Exposure",
                table: {
                  columns: ["Deal", "Amount"],
                  rows: [["Private", 987654]],
                  rowCount: 1,
                  columnCount: 2,
                },
                columns: [],
              },
            ],
          };
          const p = (value: string) => ({
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [{ type: "text", text: value }],
          });
          writeMind(client, [
            p("Price for 40 seats?"),
            {
              type: "table",
              attrs: { id: randomUUID(), [ANALYSIS_TABLE_ATTRIBUTE]: binding },
              content: [
                {
                  type: "tableRow",
                  content: [{ type: "tableHeader", content: [p("Private heading")] }],
                },
                {
                  type: "tableRow",
                  content: [{ type: "tableCell", content: [p("Confidential 987654")] }],
                },
              ],
            },
            {
              type: "table",
              attrs: { id: randomUUID() },
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: randomUUID() },
                          content: [
                            { type: "text", text: "Ordinary private cell " },
                            {
                              type: "documentChip",
                              attrs: { documentId: secret.id, name: secret.name },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ]);
          client.doc.transact(() => installFigureRuns(client.doc, [run]));
        },
        { folder: () => (inside ? vaultId : undefined) },
      );
      try {
        await settledFill(core, meeting);
        expect(prompts.length).toBeGreaterThan(0);
        if (inside) {
          expect(JSON.stringify(prompts)).toContain("987654");
          expect(JSON.stringify(prompts)).toContain("Private heading");
          expect(JSON.stringify(prompts)).toContain("Ordinary private cell");
        } else {
          expect(JSON.stringify(prompts)).not.toContain("987654");
          expect(JSON.stringify(prompts)).not.toContain("Private heading");
          expect(JSON.stringify(prompts)).not.toContain("Ordinary private cell");
          expect(JSON.stringify(prompts)).toContain("Kept inside");
        }
      } finally {
        await core.close();
      }
    },
  );
  // protects=in a call, the notes start from the saved Transcript while its speakers are told apart (#2773), and are written as soon as they are ready, the pass still running, once (#2839); fails_when=the fill waits for the pass before its request or before writing, or is made twice; no_claim=the pass's labels, which tests/core/speakerPass.test.ts covers.
  test("a call's notes are written as soon as they are ready, while its speakers are still told apart", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let passing = true;
    const asked: boolean[] = [];
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && asked.push(passing) },
    );
    const { separator, waitForRequest } = fakeSeparator({ holds, voiceOf: () => 0 });
    const writtenWhile: boolean[] = [];
    const { core, meeting, client } = await recorded(
      model,
      NOTES,
      async (core) => {
        core.on("meetings.changed", (meetings) => {
          const fill = meetings.find((each) => each.kind === "meeting")?.fill;
          if (fill?.state === "filled" && writtenWhile.length === 0) writtenWhile.push(passing);
        });
      },
      undefined,
      { speakerSeparator: separator, cloud: true },
    );
    await waitForRequest();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    expect(writtenWhile).toEqual([true]);
    expect((await until(core, meeting.id, (each) => each.state === "saved")).separating).toBe(true);
    await client.settled();
    expect(shown(client)).toContain("«The enterprise price is 45 dollars a seat »\uFFFC«.»");
    passing = false;
    release();
    await until(core, meeting.id, (each) => !each.separating);
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled" });
    expect(asked).toEqual([true]);
    core.close();
  });

  // protects=with the notes held until the speakers are told apart, as before #2773 and as the evaluation's baseline arm runs, a call's fill sends nothing while the pass runs; fails_when=the switch is ignored and the request goes out during the pass; no_claim=which way the app ships, which the default covers.
  test("with the notes held for the speakers, a call's fill waits for the pass", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let passing = true;
    const asked: boolean[] = [];
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && asked.push(passing) },
    );
    const { separator, waitForRequest } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
      notesBeforeSpeakers: () => false,
    });
    await waitForRequest();
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    expect((await fillOf(core, meeting.id))?.state).toBe("waiting");
    passing = false;
    release();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    expect(asked).toEqual([false]);
    core.close();
  });

  // protects=a model on this computer, which the pass would share it with, waits for the speakers to be told apart before its request, as before (#2773); fails_when=its request goes out while the pass runs; no_claim=the pass's labels.
  test("on a model on this computer, a call's notes wait for its speakers to be told apart", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let passing = true;
    const asked: boolean[] = [];
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && asked.push(passing) },
    );
    const { separator, waitForRequest } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
    });
    await waitForRequest();
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    expect((await fillOf(core, meeting.id))?.state).toBe("waiting");
    passing = false;
    release();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    expect(asked).toEqual([false]);
    core.close();
  });

  // protects=when the speaker pass renames who spoke a line after a call's notes are in, the notes stay as written, made once, and each of their Citations names the new speaker, read from the Transcript's who's who, with no new version for them to be checked against; one Undo takes them all back (#2839, #138); fails_when=the notes are made again, a Citation shows the old speaker, the Transcript's version changes under them, or Undo leaves some; no_claim=the pass's accuracy.
  test("a call whose pass renames a line keeps its notes, and their Citations name the new speaker", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let passing = true;
    const asked: boolean[] = [];
    const said = THEIR_LINES[0] as string;
    const marks: string[] = [];
    const model = scriptedModel((call) => {
      if (isCheckRun(call)) return checkReply(call, {});
      if (!isFill(call)) return { text: "OK" };
      if (fillRun(call)) {
        asked.push(passing);
        const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
          each.text.includes(said),
        );
        const mark = passage?.text
          .match(/\[(\d{1,2}:\d{2}) ([^\]]+)\] /g)
          ?.find((each) => passage.text.includes(`${each}${said}`));
        const location = mark?.slice(1, -2) ?? "";
        marks.push(location);
        const citations = [{ marker: 1, passage: passage?.id, location, quote: said }];
        return { calls: [{ tool: "cite", input: { citations } }] };
      }
      return {
        text: [
          overview("The call covered the budget [^1]."),
          fact("P1_budget", "budget", "The budget is approved for this year [^1].", {
            sections: ["decisions"],
          }),
        ].join("\n\n"),
      };
    });
    const { separator, waitForRequest } = fakeSeparator({ holds });
    const { core, meeting, client } = await recorded(model, null, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
    });
    const before = shown(client);
    await waitForRequest();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    const written = mindCitations(client).filter((each) => each.quote === said);
    expect(written.length).toBeGreaterThan(0);
    passing = false;
    release();
    const final = (await toldCues(core, meeting.id)).find((cue) => cue.text === said);
    expect(final?.speaker).toBe("Speaker 1");
    expect(asked).toEqual([true]);
    expect(marks).toEqual(["0:00 Them"]);
    const transcriptId = (await core.listMeetings()).find((each) => each.id === meeting.id)
      ?.transcript?.documentId;
    const transcript = (await core.listDocuments()).find((each) => each.id === transcriptId);
    const cited = mindCitations(client).filter((each) => each.quote === said);
    expect(cited).toEqual(written);
    const t = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
    for (const citation of cited) {
      expect(citation.contentHash).toBe(transcript?.contentHash);
      const location = citation.location as CitationLocation;
      expect(formatLocation(location, t, { speakers: transcript?.speakers ?? null })).toBe(
        "Speaker 1 · 0:00",
      );
    }
    await core.undoMeetingFill(meeting.id);
    await client.settled();
    expect(shown(client)).toEqual(before);
    core.close();
  });

  // protects=a call's notes whose reply is still out when the speaker pass ends are checked against who's who as their model read it, so their records of "Them" lines are found and written, and their Citations then name the new speaker; without a rename the same holds (#2839); fails_when=a record is checked against who's who changed while its reply was out, so the notes fail or lose items; no_claim=the pass's accuracy.
  test.each([
    ["renames", undefined, "Speaker 1"],
    ["renames no one", () => 0, "Them"],
  ] as const)(
    "notes whose reply is out when the pass %s are found and written",
    async (_, voiceOf, speaker) => {
      let release = () => {};
      const holds = new Promise<void>((resolve) => {
        release = resolve;
      });
      let answer = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let asked = 0;
      const said = THEIR_LINES[0] as string;
      const model = scriptedModel((call) => {
        if (isCheckRun(call)) return checkReply(call, {});
        if (!isFill(call)) return { text: "OK" };
        if (fillRun(call)) {
          asked++;
          const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
            each.text.includes(said),
          );
          const mark = passage?.text
            .match(/\[(\d{1,2}:\d{2}) ([^\]]+)\] /g)
            ?.find((each) => passage.text.includes(`${each}${said}`));
          const citations = [
            { marker: 1, passage: passage?.id, location: mark?.slice(1, -2) ?? "", quote: said },
          ];
          return {
            calls: [{ tool: "cite", input: { citations } }],
            pause: { after: 0, until: held },
          };
        }
        return {
          text: [
            overview("The call covered the budget [^1]."),
            fact("P1_budget", "budget", "The budget is approved for this year [^1].", {
              sections: ["decisions"],
            }),
          ].join("\n\n"),
        };
      });
      const { separator, waitForRequest } = fakeSeparator({ holds, ...(voiceOf && { voiceOf }) });
      const { core, meeting, client } = await recorded(model, null, undefined, undefined, {
        speakerSeparator: separator,
        cloud: true,
      });
      await waitForRequest();
      await waitFor(() => expect(asked).toBe(1));
      release();
      await until(core, meeting.id, (each) => !each.separating);
      answer();
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
      expect(asked).toBe(1);
      const transcriptId = (await core.listMeetings()).find((each) => each.id === meeting.id)
        ?.transcript?.documentId;
      const transcript = (await core.listDocuments()).find((each) => each.id === transcriptId);
      const cited = mindCitations(client).filter((each) => each.quote === said);
      expect(cited.length).toBeGreaterThan(0);
      const t = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
      for (const citation of cited) {
        expect(citation.check).toBe("found");
        expect(
          formatLocation(citation.location as CitationLocation, t, {
            speakers: transcript?.speakers ?? null,
          }),
        ).toBe(`${speaker} · 0:00`);
      }
      core.close();
    },
  );

  // protects=a call's claims are checked while its speakers are told apart, the fill says how many while the checks run, and a pass that renames a line meanwhile leaves the checks and the notes as they are, made once (#2839); fails_when=the notes are made again, the checks are stopped, or no count is said while they run or one is left after; no_claim=what the checks say.
  test("a call's claims are counted while they are checked, and a rename meanwhile doesn't make the notes again", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answer = () => {};
    const checksHeld = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let checks = 0;
    let passing = true;
    const asked: boolean[] = [];
    const said = THEIR_LINES[0] as string;
    const model = scriptedModel((call) => {
      if (isCheckRun(call)) {
        checks++;
        return { text: "unsupported", pause: { after: 0, until: checksHeld } };
      }
      if (!isFill(call)) return { text: "OK" };
      if (fillRun(call)) {
        asked.push(passing);
        const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
          each.text.includes(said),
        );
        const mark = passage?.text
          .match(/\[(\d{1,2}:\d{2}) ([^\]]+)\] /g)
          ?.find((each) => passage.text.includes(`${each}${said}`));
        const citations = [
          { marker: 1, passage: passage?.id, location: mark?.slice(1, -2) ?? "", quote: said },
        ];
        return { calls: [{ tool: "cite", input: { citations } }] };
      }
      return {
        text: [
          overview("The call covered the budget [^1]."),
          fact("P1_budget", "budget", "The budget is approved for this year [^1].", {
            claim: true,
          }),
        ].join("\n\n"),
      };
    });
    const { separator } = fakeSeparator({ holds });
    let folderId: string | undefined;
    const { core, meeting } = await recorded(
      model,
      null,
      async (core) => {
        folderId = await callFolder(core, {
          "Budget.md": "Next year's budget is still under review.\n",
        });
      },
      undefined,
      { speakerSeparator: separator, cloud: true, folder: () => folderId },
    );
    await waitFor(() => expect(checks).toBeGreaterThan(0));
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling", checking: 1 });
    passing = false;
    release();
    await until(core, meeting.id, (each) => !each.separating);
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling", checking: 1 });
    answer();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", checking: 0 });
    expect(asked).toEqual([true]);
    core.close();
  });

  // protects=a recording of a room, whose pass always names its voices, sends nothing for its notes until its speakers are told apart, then fills them in (#138, #2773); fails_when=a fill request goes out while the pass runs, or none after it; no_claim=the pass's labels.
  test("a room's notes wait for its speakers to be told apart, then are filled in", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let passing = true;
    const asked: boolean[] = [];
    const model = fillingModel(
      lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && asked.push(passing) },
    );
    const { separator, waitForRequest } = fakeSeparator({ holds });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      capture: { system: "silent" },
    });
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    await waitForRequest();
    expect((await fillOf(core, meeting.id))?.state).toBe("waiting");
    passing = false;
    release();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    expect(asked).toEqual([false]);
    core.close();
  });

  test("after a quit the unwritten call notes resume once during the speaker pass", async () => {
    let made = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { held: new Promise<void>(() => {}), seen: (call) => fillRun(call) && made++ },
    );
    const { separator } = fakeSeparator({ holds: new Promise<void>(() => {}), voiceOf: () => 0 });
    const keychain = createMemoryKeychain();
    const { core, meeting, dataDir } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
      keychain,
    });
    await waitFor(() => expect(made).toBe(1));
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" });
    core.close();

    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked: number[] = [];
    const { separator: again, waitForRequest } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core: reopened } = await transcribingCore(dataDir, {
      model: fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        { seen: (call) => fillRun(call) && asked.push(1) },
      ),
      speakerSeparator: again,
      keychain,
    });
    const shownAgain = await connectToMind(reopened, meeting.mindId);
    await waitForRequest();
    expect(await settledFill(reopened, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    release();
    await until(reopened, meeting.id, (each) => !each.separating);
    expect(asked).toHaveLength(1);
    expect(
      shown(shownAgain).filter(
        (line) => line === "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      ),
    ).toHaveLength(1);
    reopened.close();
  });

  // protects=a speaker pass that fails releases the notes: they are filled in with the labels the Transcript has, and the Transcript says its speakers couldn't be told apart; fails_when=the fill waits for the rest of the session, or the failure says nothing; no_claim=why the pass failed, which only the log says.
  test("a speaker pass that fails doesn't hold up the notes", async () => {
    const model = fillingModel(
      lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      {
        1: MY_LINES[0] as string,
      },
    );
    const { separator } = fakeSeparator({ fails: "The speaker process stopped." });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
    });
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    const transcript = await until(core, meeting.id, (each) => !each.separating);
    expect(transcript.problem?.kind).toBe("speakers");
    core.close();
  });

  // protects=a fill after the User named a Speaker reads the name in its marks, brackets made spaces, and the Citations it writes back with that name, a digit first, brackets or Chinese punctuation, are kept and store the line's own label; fails_when=the fill drops the cited item or stores a name; no_claim=a real model's wording, which tests/live/speakerNames.live.test.ts covers.
  test("names the User gave reach the fill's Citations, a digit, brackets or Chinese punctuation in them", async () => {
    const said = THEIR_LINES[0] as string;
    let speaker = "";
    const model = scriptedModel((call) => {
      if (isCheckRun(call)) return checkReply(call, {});
      if (!isFill(call)) return { text: "OK" };
      if (!call.results.some((result) => result.tool === "cite")) {
        const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
          each.text.includes(said),
        );
        const mark = passage?.text
          .match(/\[(\d{1,2}:\d{2}) ([^\]]+)\] /g)
          ?.find((each) => passage.text.includes(`${each}${said}`));
        speaker = mark?.slice(1, -2) ?? "";
        const citations = [{ marker: 1, passage: passage?.id, location: speaker, quote: said }];
        return { calls: [{ tool: "cite", input: { citations } }] };
      }
      return {
        text: fact("P1_budget", "budget", "The budget is approved [^1].", {
          sections: ["summary"],
        }),
      };
    });
    const { core, meeting, client } = await recorded(model, null);
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    const documentId = (await core.listMeetings()).find((each) => each.id === meeting.id)
      ?.transcript?.documentId as string;
    const line = (await savedCues(core, meeting.id)).find((cue) => cue.text === said);
    const label = line?.speaker as string;
    for (const name of ["3M rep", "(Client) Dana", "Dana [CFO]", "王总（客户）"]) {
      await core.setTranscriptSpeakers({
        documentId,
        speakers: { labels: { [label]: name }, lines: {} },
      });
      await core.undoMeetingFill(meeting.id);
      await core.fillMeetingNotes(meeting.id);
      await waitFor(async () => expect((await fillOf(core, meeting.id))?.state).toBe("filled"));
      expect(speaker).toBe(
        `${clockTime(line?.startMs ?? 0)} ${name.replace(/[[\]]/g, " ").replace(/\s+/g, " ").trim()}`,
      );
      const cited = mindCitations(client).filter((each) => each.quote === said);
      expect(cited).toHaveLength(1);
      expect(cited[0]?.location).toMatchObject({ kind: "time", speaker: label });
    }
    core.close();
  });

  // protects=each of the User's lines gets what the call said about it right under it, as AI text citing the Transcript, in their order and under their headings, the User's own text unchanged, with no Proposal and a Checkpoint before; Undo leaves the notes as the User left them; fails_when=a line moves or changes, an addition isn't AI text or uncited, a Proposal is made, or Undo leaves anything; no_claim=a real model's wording.
  test("under each of the User's lines, in place, cited, with one Undo", async () => {
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE H2=NONE",
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        lineFact("L2", "contract delivery", "Dana sends the contract by Friday [^2]."),
        lineFact("L3", "rollout", "The rollout starts in the second quarter [^3]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string, 2: MY_LINES[1] as string, 3: MY_LINES[2] as string },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = shown(client);

    const fill = await settledFill(core, meeting);
    expect(fill).toMatchObject({ state: "filled", mode: "notes", local: true, problem: null });
    await waitFor(() => expect(shown(client)).toHaveLength(before.length + 3));
    expect(shown(client)).toEqual([
      "Pricing",
      "price → Q2?",
      "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      "contract",
      "«Dana sends the contract by Friday »\uFFFC«.»",
      "Rollout",
      "start date",
      "«The rollout starts in the second quarter »\uFFFC«.»",
    ]);
    // The User's own lines, byte for byte, in their order.
    expect(shown(client).filter((line) => !line.includes("«"))).toEqual(before);
    expect(pendingProposals(client.blocks)).toEqual([]);
    const { checkpoints } = await core.listCheckpoints(meeting.mindId);
    expect(checkpoints.some((each) => each.reason === "enhance")).toBe(true);

    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(shown(client)).toEqual(before));
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "undone" });
    core.close();
  });

  // protects=a typed line the model lists as one the call doesn't answer gets "Not mentioned in the call." under it, AI-marked, with no Citation, in the fill's one Undo; a listed line the model also wrote a fact under keeps the fact only, and the model is asked for the list only when the User typed lines; fails_when=the sentence is missing under the listed empty line, appears under a line with a fact, carries a Citation, outlives Undo, or the list is asked for with nothing typed
  test("a typed line the model says the call doesn't answer says so, once, with the fill's Undo", async () => {
    const prompts: string[] = [];
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE H2=NONE",
        "UNANSWERED: L1 L2",
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        lineFact("L3", "rollout", "The rollout starts in the second quarter [^2]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string, 2: MY_LINES[2] as string },
      {},
      {
        seen: (call) => {
          if (isFill(call)) prompts.push(call.prompt);
        },
      },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = shown(client);

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", problem: null });
    await waitFor(() => expect(shown(client)).toHaveLength(before.length + 3));
    expect(shown(client)).toEqual([
      "Pricing",
      "price → Q2?",
      "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      "contract",
      "«Not mentioned in the call.»",
      "Rollout",
      "start date",
      "«The rollout starts in the second quarter »\uFFFC«.»",
    ]);
    expect(citationsShownAs(client, "«Not mentioned in the call.»")).toEqual([[]]);
    expect(prompts.at(-1)).toContain("UNANSWERED: NONE");

    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(shown(client)).toEqual(before));
    core.close();

    const untyped = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      {
        seen: (call) => {
          if (isFill(call)) prompts.push(call.prompt);
        },
      },
    );
    const second = await recorded(untyped, null);
    await settledFill(second.core, second.meeting);
    expect(prompts.at(-1)).not.toContain("UNANSWERED");
    second.core.close();
  });

  // protects=a quick note from the call-help panel's field (#2925) is one of the User's lines to the fill: kept as typed and filled in under; fails_when=it goes in as AI text, the fill rewrites or drops it, or reads the Note as having no notes; no_claim=My notes' view, which the panel's spec covers.
  test("a quick note from the call-help panel is the User's own line: the fill keeps it as typed and fills in under it", async () => {
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE H2=NONE",
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const { core, meeting, client } = await recorded(model, null, undefined, undefined, {
      stop: async (core, meetingId) => {
        await core.addQuickNote({ meetingId, text: "Price for 40 seats?", atMs: 2 * SECOND });
        return core.stopMeeting(meetingId);
      },
    });

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
    await waitFor(() =>
      expect(shown(client).filter(Boolean)).toEqual([
        "Price for 40 seats?",
        "«The enterprise price is 45 dollars a seat »￼«.»",
      ]),
    );
    core.close();
  });

  // protects=a line typed in the call-help panel's field and not sent when Stop is pressed (#2925) goes into the Note before the write-up reads it, as the User's line; fails_when=Stop drops it, or it lands after the fill or as AI text; no_claim=the panel's own keeping of the line, which tests/renderer/askBar.test.ts covers.
  test.each([
    { language: "English", line: "Price for 40 seats?" },
    { language: "Chinese", line: "40 个席位的价格？" },
  ])(
    "a line left unsent in the call-help panel when Stop is pressed is the User's own line, kept as typed and filled in under ($language)",
    async ({ line }) => {
      const model = fillingModel(
        [
          "HEADINGS: H1=NONE H2=NONE",
          lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        ].join("\n\n"),
        { 1: MY_LINES[0] as string },
      );
      const { core, meeting, client } = await recorded(model, null, undefined, undefined, {
        stop: async (core, meetingId) => {
          await core.setQuickNoteDraft({ meetingId, text: line, atMs: 2 * SECOND });
          return core.stopMeeting(meetingId);
        },
      });

      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client).filter(Boolean)).toEqual([
          line,
          "«The enterprise price is 45 dollars a seat »￼«.»",
        ]),
      );
      core.close();
    },
  );

  // protects=the fill reaches the window as one update named for its meeting, so the editor showing the Note takes it as one step of its own Undo and ⌘Z there takes back the fill, not the User's earlier typing (#2527); fails_when=the fill's update has no cause, another update carries it, or it comes in more than one; no_claim=the editor's own history, which the window test covers.
  test("the fill comes to the window as one update with its meeting's cause", async () => {
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE H2=NONE",
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const updates: { mindId: string; cause: string | null }[] = [];
    const { core, meeting } = await recorded(model, NOTES, async (listening) => {
      listening.on("mind.update", (event) => {
        updates.push({ mindId: event.mindId, cause: event.cause?.requestId ?? null });
      });
    });
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    const causes = updates.filter((each) => each.mindId === meeting.mindId && each.cause !== null);
    expect(causes.map((each) => each.cause)).toEqual([`meeting-fill:${meeting.id}`]);
    core.close();
  });

  // protects=a fill the editor took back with its own Undo is recorded as undone, so Try again fills anew and a reopened Note offers it; its Redo makes it filled again with the same Blocks, and the Note itself is never touched by either (#2527); fails_when=the state stays filled after the editor's Undo, Redo loses the Blocks, or following changes the Note; no_claim=the editor's history, which the window test covers.
  test("an Undo or Redo of the fill in the editor is followed by its state, and nothing in the Note changes", async () => {
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE H2=NONE",
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const filled = await settledFill(core, meeting);
    expect(filled).toMatchObject({ state: "filled" });
    await waitFor(() => expect(shown(client).some((line) => line.includes("«"))).toBe(true));
    const withFill = shown(client);

    const undone = await core.followMeetingFillUndo({ meetingId: meeting.id, undone: true });
    expect(undone.fill).toMatchObject({ state: "undone", addedBlockIds: filled.addedBlockIds });
    expect(shown(client)).toEqual(withFill);
    // Taken back in the editor, the core's own Undo has nothing left to do.
    expect((await core.undoMeetingFill(meeting.id)).fill?.state).toBe("undone");

    const redone = await core.followMeetingFillUndo({ meetingId: meeting.id, undone: false });
    expect(redone.fill).toMatchObject({ state: "filled", addedBlockIds: filled.addedBlockIds });
    expect(shown(client)).toEqual(withFill);

    // Only true or false is followed: a string "false" would have marked it taken back.
    const asked = (input: unknown) =>
      core.followMeetingFillUndo(input as Parameters<typeof core.followMeetingFillUndo>[0]);
    await expect(asked({ meetingId: meeting.id, undone: "false" })).rejects.toThrow(
      "The fill-in can only be taken back or put back.",
    );
    await expect(asked(meeting.id)).rejects.toThrow(
      "The fill-in can only be taken back or put back.",
    );
    expect((await core.listMeetings()).find((each) => each.id === meeting.id)?.fill?.state).toBe(
      "filled",
    );
    core.close();
  });

  // protects=with no notes, the sections are filled in, each citing the Transcript, and "Said in the call, not in your Documents" keeps only the statements the User's Documents don't support, moved there whole, never a decision, task or open question, which is the call's own and isn't checked (#2306); fails_when=a section is missing, uncited, a decision is checked or listed, or a claim is written twice; no_claim=the template's sections (#688).
  test("with no notes, the sections, and only the claims the Documents don't support, written there once", async () => {
    const decided = "The enterprise price is 45 dollars a seat";
    const checks: string[] = [];
    const model = fillingModel(
      [
        overview("The call covered pricing and the contract [^1]."),
        fact("P1_price", "pricing", `${decided} [^1].`, {
          sections: ["decisions"],
          claim: true,
        }),
        fact("P1_delivery", "contract delivery", "Dana sends the contract by Friday — Me [^2].", {
          sections: ["actions"],
        }),
        fact("P1_security", "security review", "The security review is still open [^3].", {
          sections: ["questions"],
        }),
        fact("P1_budget", "budget approval", "The budget is approved for this year [^4].", {
          sections: ["summary"],
          claim: true,
        }),
      ].join("\n"),
      {
        1: MY_LINES[0] as string,
        2: MY_LINES[1] as string,
        3: THEIR_LINES[1] as string,
        4: THEIR_LINES[0] as string,
      },
      {},
      {
        seen: (call) => {
          if (isCheckRun(call)) checks.push(call.prompt);
        },
      },
    );
    let folderId: string | undefined;
    const { core, meeting, client } = await recorded(
      model,
      null,
      async (core) => {
        folderId = await callFolder(core, { "Price list.md": "Team plan: 30 dollars a seat.\n" });
      },
      undefined,
      { folder: () => folderId },
    );

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "sections" });
    await waitFor(() => expect(shown(client).length).toBeGreaterThan(5));
    expect(shown(client)).toEqual([
      "«Summary»",
      "«The call covered pricing and the contract »\uFFFC«.»",
      "«Decisions»",
      "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      "«Action items»",
      "«Dana sends the contract by Friday — Me »\uFFFC«.»",
      "«Open questions»",
      "«The security review is still open »\uFFFC«.»",
      "«Said in the call, not in your Documents»",
      "«The budget is approved for this year »\uFFFC«.»",
    ]);
    expect(checks.some((prompt) => prompt.includes("The budget is approved"))).toBe(true);
    expect(checks.some((prompt) => prompt.includes(decided))).toBe(false);
    core.close();
  });

  // protects=with no notes, the Summary leads with the overview alone, then a heading for each of the call's topics, in its order, with its facts as cited bullets, then only the sections the call had, each as bullets; a claim is checked only when a Document other than the Transcript is in scope, and only one the Documents don't back is listed, moved there whole; one Undo restores the Note (#2306); fails_when=facts are paragraphs under Summary, a topic repeats, an empty section or claims list shows, a check is sent with nothing to check against, or a claim is written twice; no_claim=a real model's topics, which tests/live/meetingFillSections.live.test.ts measures.
  test.each([
    ["en", "no Documents"],
    ["en", "a Document"],
    ["zh-CN", "no Documents"],
    ["zh-CN", "a Document"],
  ] as const)(
    "with no notes in %s and %s, Summary leads, each topic is a heading with cited bullets, and only unbacked claims are listed",
    async (language, documents) => {
      const chinese = language === "zh-CN";
      const said = chinese ? CHINESE_LINES : { mine: MY_LINES, theirs: THEIR_LINES };
      const [price = "", , rollout = ""] = said.mine;
      const [budget = "", security = ""] = said.theirs;
      const stop = chinese ? "。" : ".";
      const topics = chinese ? ["价格与预算", "上线"] : ["Price and budget", "Rollout"];
      const checks: string[] = [];
      const model = fillingModel(
        [
          overview(
            `${chinese ? "通话谈了价格和上线" : "The call went through price and rollout"} [^1]${stop}`,
          ),
          fact("P1_price", "price", `${price} [^1]${stop}`, { heading: topics[0], claim: true }),
          fact("P1_budget", "budget", `${budget} [^2]${stop}`, {
            heading: ` ${topics[0]?.toUpperCase()} `,
            claim: true,
          }),
          fact("P1_rollout", "rollout", `${rollout} [^3]${stop}`, { heading: topics[1] }),
          fact("P1_security", "security", `${security} [^4]${stop}`, {
            heading: topics[1],
            sections: ["questions"],
          }),
        ].join("\n"),
        { 1: price, 2: budget, 3: rollout, 4: security },
        { [`${price}${stop}`]: { verdict: "supported", quote: price } },
        {
          seen: (call) => {
            if (isCheckRun(call)) checks.push(call.prompt);
          },
        },
      );
      let folderId: string | undefined;
      const { core, meeting, client } = await recorded(
        model,
        null,
        async (core) => {
          if (documents === "a Document") {
            folderId = await callFolder(core, { "Price list.md": `${price}\n` });
          }
        },
        undefined,
        { lines: said, folder: () => folderId },
      );
      const before = exactly(client);

      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "sections" });
      const ai = (text: string) => `- «${text} »\uFFFC«${stop}»`;
      const title = (key: "summary" | "questions" | "claims") =>
        `## «${translate(language, `meetings.fill.section.${key}`)}»`;
      await waitFor(() =>
        expect(outline(client)).toEqual([
          title("summary"),
          `«${chinese ? "通话谈了价格和上线" : "The call went through price and rollout"} »\uFFFC«${stop}»`,
          `## «${topics[0]}»`,
          ai(price),
          ...(documents === "a Document" ? [] : [ai(budget)]),
          `## «${topics[1]}»`,
          ai(rollout),
          title("questions"),
          ai(security),
          ...(documents === "a Document" ? [title("claims"), ai(budget)] : []),
        ]),
      );
      expect(checks.length > 0).toBe(documents === "a Document");
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    },
  );

  // protects=a reply whose facts after the first leave their json fence open, or one that puts a blank line before each closing fence, still fills every fact in, each cited, as real models' replies did (#2306); fails_when=the facts after the first are read as code, or a closed fence gets a second one that swallows the next fact; no_claim=how often a model does either.
  test.each(["left open", "closed after a blank line"] as const)(
    "facts whose metadata fence the model %s are all filled in",
    async (shape) => {
      const closedFence = /(\{"topic"[^\n]*\})\n```\n/g;
      const facts = [
        fact("P1_price", "price", "We agreed the enterprise price is 45 dollars a seat [^1].", {
          heading: "Pricing",
        }),
        fact("P1_contract", "contract", "Dana will send the contract by Friday [^2].", {
          heading: "Contract",
        }),
        fact("P1_rollout", "rollout", "The rollout starts in the second quarter [^3].", {
          heading: "Rollout",
        }),
      ];
      const [first = "", ...rest] = facts;
      const written =
        shape === "left open"
          ? [first, ...rest.map((each) => each.replace(closedFence, "$1\n"))]
          : facts.map((each) => each.replace(closedFence, "$1\n\n```\n"));
      const model = fillingModel(
        [overview("The call covered price, contract and rollout [^1]."), ...written].join("\n\n"),
        { 1: MY_LINES[0] as string, 2: MY_LINES[1] as string, 3: MY_LINES[2] as string },
      );
      const { core, meeting, client } = await recorded(model, null);

      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
      await waitFor(() =>
        expect(outline(client)).toEqual([
          "## «Summary»",
          "«The call covered price, contract and rollout »\uFFFC«.»",
          "## «Pricing»",
          "- «We agreed the enterprise price is 45 dollars a seat »\uFFFC«.»",
          "## «Contract»",
          "- «Dana will send the contract by Friday »\uFFFC«.»",
          "## «Rollout»",
          "- «The rollout starts in the second quarter »\uFFFC«.»",
        ]),
      );
      core.close();
    },
  );

  // protects=a fill's request has room for 32,000 tokens, its thinking included, so a reply that thinks past 16,000 fits in one request, where two were made and the first thrown away (#2839); a reply cut off at that room before it wrote anything isn't asked again: the fill ends on the model's problem and writes nothing; fails_when=the request asks for another room, a cut-off reply is asked again, or the Note changes; no_claim=how often a real model's thinking reaches the room.
  test("a fill's one request has room for 32,000 tokens, and a reply cut off there isn't asked again", async () => {
    const limits: (number | undefined)[] = [];
    const model = scriptedModel((call) => {
      if (isCheckRun(call)) return checkReply(call, {});
      if (!isFill(call)) return { text: "OK" };
      limits.push(call.options.maxOutputTokens);
      return { text: "", cutOff: true };
    });
    const { core, meeting, client } = await recorded(model, null);
    const before = shown(client);

    expect(await settledFill(core, meeting)).toMatchObject({
      state: "failed",
      problem: { kind: "model", error: "cut-short" },
    });
    expect(limits).toEqual([32_000]);
    expect(shown(client)).toEqual(before);
    core.close();
  });

  // protects=on a model on this computer whose window can't hold a Transcript part beside the whole output cap, the part is sent with the cap lowered, never below its floor of 1,024, where main failed it as too long (#3045); a reply cut at that cap is asked again as two smaller parts, which leave the reply more room, never with a cap above the model's own, and when a part at the floor is cut too the fill ends on the model's problem, never a window line, and writes nothing (#3151); fails_when=nothing is sent, the cap isn't lowered or goes below the floor, the cut part is asked again whole or with a cap above the model's, the problem is of another kind, or the Note changes; no_claim=how often a real model's reply reaches the lowered cap.
  test("at a small window, a fill cut at its lowered cap is asked again in smaller parts, then ends on the model's problem", async () => {
    const limits: (number | undefined)[] = [];
    const model = scriptedModel((call) => {
      if (isCheckRun(call)) return checkReply(call, {});
      if (!isFill(call)) return { text: "OK" };
      limits.push(call.options.maxOutputTokens);
      return { text: "", cutOff: true };
    });
    // A Transcript whose one part fits beside the instructions only with the cap lowered.
    const long = (line: string) =>
      `${line}, ${"and we went through each of the figures again ".repeat(44)}`.trim();
    const { core, meeting, client } = await recorded(model, NOTES, undefined, undefined, {
      lines: { mine: MY_LINES.map(long), theirs: THEIR_LINES.map(long) },
      // A 12k window and an output cap of 4,096: at the app's 16k pick a part fits beside the cap.
      ollamaModels: {
        describe: async () => ({
          digest: null,
          capabilities: ["completion", "tools"],
          contextLength: 262_144,
          parameters: null,
          support: "tools",
          chat: true,
          remote: false,
          settings: { numCtx: 12_288, outputTokens: 4_096, keepAlive: "5m", think: false },
        }),
        loaded: async () => true,
        running: async () => true,
      },
    });
    const before = shown(client);

    const fill = await settledFill(core, meeting);

    expect(fill).toMatchObject({ state: "failed", problem: { kind: "model" } });
    const [first = 0, ...later] = limits.map((limit) => limit ?? 0);
    expect(first).toBeGreaterThanOrEqual(1_024);
    expect(first).toBeLessThan(4_096);
    expect(later.length).toBeGreaterThan(0);
    for (const limit of later) {
      expect(limit).toBeGreaterThan(first);
      expect(limit).toBeLessThanOrEqual(4_096);
    }
    expect(shown(client)).toEqual(before);
    core.close();
  });

  test("a fill runs under a small monthly cap that has room for its one request", async () => {
    const model = fillingModel(
      [
        overview("The call settled the price [^1]."),
        fact("P1_price", "price", "We agreed the enterprise price is 45 dollars a seat [^1].", {
          heading: "Pricing",
        }),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    // Claude Haiku 5.5 sets aside about $0.016 for 32,000 tokens out.
    const { core, meeting, client } = await recorded(
      model,
      null,
      async (core) => {
        await core.updateSettings({ user: { monthlyCap: { amount: 0.02, currency: "USD" } } });
      },
      undefined,
      { cloud: true },
    );

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", problem: null });
    await waitFor(() => expect(outline(client)).toContain("## «Pricing»"));
    core.close();
  });

  // protects=on a cloud model whose own output limit is known, the notes' request has room for 64,000 tokens, so a long call's thinking and its facts fit one request (#3251); under a monthly cap that can't set three such replies aside it keeps the 32,000 every call has, and the fill still runs, also on a model whose window already keeps more than 64,000 for a reply; fails_when=the wider room is asked under the small cap, where the meter refuses the request, or isn't asked with no cap
  test.each([
    [true, null, 64_000],
    [true, 0.02, 32_000],
    ["openai", null, 64_000],
    // GPT-5.4 mini's reply costs nine times Haiku's: 0.2 holds one of 32,000, not one of 64,000.
    ["openai", 0.2, 32_000],
  ] as const)(
    "on a cloud model (%j) with a monthly cap of %j, the notes' request has room for %i tokens",
    async (cloud, cap, room) => {
      const limits: (number | undefined)[] = [];
      const model = fillingModel(
        [
          overview("The call settled the price [^1]."),
          fact("P1_price", "price", "We agreed the enterprise price is 45 dollars a seat [^1].", {
            heading: "Pricing",
          }),
        ].join("\n\n"),
        { 1: MY_LINES[0] as string },
        {},
        {
          seen: (call) => {
            if (isFill(call)) limits.push(call.options.maxOutputTokens);
          },
        },
      );
      const { core, meeting } = await recorded(
        model,
        null,
        async (core) => {
          if (cap !== null) {
            await core.updateSettings({ user: { monthlyCap: { amount: cap, currency: "USD" } } });
          }
        },
        undefined,
        { cloud },
      );

      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", problem: null });
      expect(limits.length).toBeGreaterThan(0);
      expect(new Set(limits)).toEqual(new Set([room]));
      core.close();
    },
  );

  // protects=a topic heading drops only this fill's own addresses: "H1" when the User typed a first heading, while "H2" as a half-year stays, in English and Chinese (#2306); fails_when=a finance "H2" is dropped, or an address the prompt listed shows as a heading; no_claim=which headings a model writes.
  test.each([
    ["H2 targets", "H2 targets"],
    ["下半年 H2 目标", "下半年 H2 目标"],
    ["H1 targets", "targets"],
  ])("with a typed heading, a topic headed %j is shown as %j", async (title, shown) => {
    const model = fillingModel(
      [
        "HEADINGS: H1=NONE",
        overview("The call set the targets [^1]."),
        fact("P1_targets", "targets", "We agreed the enterprise price is 45 dollars a seat [^1].", {
          heading: title,
        }),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const { core, meeting, client } = await recorded(model, [heading(2, "Goals"), note("plan")]);

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    await waitFor(() => expect(outline(client)).toContain(`## «${shown}»`));
    core.close();
  });

  // protects=a meeting's claims are checked only against the Search scope the User chose for its Note, else the Note's Folder, never the whole Library by default: a Note in no Folder with none chosen sends no check and shows no "Said in the call, not in your Documents", a Note in a Folder checks there, and a chosen scope wins over the Folder either way, in English and Chinese (#2306); fails_when=a check goes out for a Note in no Folder, a Folder's Note isn't checked, or the Folder is read instead of the chosen scope; no_claim=a check's verdict, which the claim-check tests cover.
  test.each(
    (["en", "zh-CN"] as const).flatMap((language) =>
      (
        [
          ["in no Folder", false],
          ["in a Folder that holds a Document", true],
          ["in a Folder, with a chosen scope that holds none", false],
          ["in no Folder, with a chosen scope that holds a Document", true],
        ] as const
      ).map(([where, checked]) => [language, where, checked] as const),
    ),
  )("in %s, a Note %s has its claims checked: %s", async (language, where, checked) => {
    const chinese = language === "zh-CN";
    const said = chinese ? CHINESE_LINES : { mine: MY_LINES, theirs: THEIR_LINES };
    const [budget = ""] = said.theirs;
    const stop = chinese ? "。" : ".";
    const topic = chinese ? "预算" : "Budget";
    const review = chinese
      ? "明年的预算还在审核中。\n"
      : "Next year's budget is still under review.\n";
    const checks: string[] = [];
    const model = fillingModel(
      [
        overview(`${chinese ? "通话谈了预算" : "The call went through the budget"} [^1]${stop}`),
        fact("P1_budget", "budget", `${budget} [^1]${stop}`, { heading: topic, claim: true }),
      ].join("\n\n"),
      { 1: budget },
      {},
      {
        seen: (call) => {
          if (isCheckRun(call)) checks.push(call.prompt);
        },
        generate: judgesNothing,
      },
    );
    let noteFolder: string | undefined;
    let chosen: string | undefined;
    const { core, meeting, client } = await recorded(
      model,
      null,
      async (core) => {
        if (where === "in no Folder") {
          const sources = await createSourceFolder();
          await addAndProcess(core, [await writeSourceFile(sources, "Budget.md", review)]);
        } else if (where === "in a Folder that holds a Document") {
          noteFolder = await callFolder(core, { "Budget.md": review });
        } else if (where === "in a Folder, with a chosen scope that holds none") {
          noteFolder = await callFolder(core, { "Budget.md": review });
          chosen = (await core.createLibraryGroup({ name: "Empty", description: "" })).id;
        } else chosen = await callFolder(core, { "Budget.md": review });
      },
      (client) => {
        if (chosen) setMindScope(client.doc, folderScope(chosen));
      },
      { lines: said, folder: () => noteFolder },
    );

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    const claims = `## «${translate(language, "meetings.fill.section.claims")}»`;
    const bullet = `- «${budget} »\uFFFC«${stop}»`;
    await waitFor(() => expect(outline(client)).toContain(bullet));
    expect(checks.length > 0).toBe(checked);
    expect(outline(client).includes(claims)).toBe(checked);
    expect(outline(client).indexOf(bullet)).toBe(
      checked ? outline(client).indexOf(claims) + 1 : outline(client).indexOf(`## «${topic}»`) + 1,
    );
    core.close();
  });

  // protects=in Simplified Chinese, with no notes taken, the sections start the Note where its blank lines were, with none above them, and the model is told the Transcript's own Chinese words for who spoke, so it writes 我 and 对方 rather than Me, Them or 用户 (#2305); fails_when=a blank line is left above the first section, or the model is shown only the English marks; no_claim=a real model's wording, which tests/live/meetingNotes.live.test.ts measures.
  test("in Simplified Chinese, the sections start the Note with no blank line above, and the model is told the Transcript's words for who spoke", async () => {
    const prompts: string[] = [];
    const model = fillingModel(
      [
        overview("通话谈了价格和合同 [^1]。"),
        fact("P1_delivery", "合同交付", "周五之前寄出合同 — 我 [^2]。", { sections: ["actions"] }),
      ].join("\n"),
      { 1: CHINESE_LINES.mine[0], 2: CHINESE_LINES.mine[1] },
      {},
      {
        seen: (call) => {
          if (isFill(call)) prompts.push(call.prompt);
        },
      },
    );
    const { core, meeting, client } = await recorded(
      model,
      [note(""), note("")],
      async (core) => {
        await core.updateSettings({ user: { language: "zh-CN" } });
      },
      undefined,
      { lines: CHINESE_LINES },
    );
    const before = exactly(client);
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "sections" });
    await waitFor(() => expect(shown(client).length).toBeGreaterThan(2));
    expect(shown(client)).toEqual([
      "«摘要»",
      "«通话谈了价格和合同 »\uFFFC«。»",
      "«待办事项»",
      "«周五之前寄出合同 — 我 »\uFFFC«。»",
      "",
      "",
    ]);
    expect(prompts.at(-1)).toContain("in Simplified Chinese Me is 我, Them is 对方");
    expect(prompts.at(-1)).toContain('Never call the User "the User" or 用户');
    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(exactly(client)).toEqual(before));
    core.close();
  });

  // protects=a call's notes, their section titles and the pointers between them are in the language the call was held in, whatever the interface's, and the model is asked in it and told it (#2770); fails_when=the titles or pointers follow the interface, or the request asks in the interface's language; no_claim=a real model's wording, which the PR's real-model runs cover.
  test.each([
    {
      call: "Chinese",
      interfaceLanguage: "en",
      lines: CHINESE_LINES,
      reply: [
        overview("通话谈了价格和合同 [^1]。"),
        fact("P1_price", "价格", "企业版每个席位 45 美元 [^1]。", {
          sections: ["decisions", "questions"],
        }),
      ].join("\n"),
      asked: "写出这次通话的笔记。",
      notes: [
        "«摘要»",
        "«通话谈了价格和合同 »\uFFFC«。»",
        "«决定»",
        "«企业版每个席位 45 美元 »\uFFFC«。»",
        "«待定问题»",
        "«价格，详见上文 »\uFFFC",
      ],
    },
    {
      call: "English",
      interfaceLanguage: "zh-CN",
      lines: { mine: MY_LINES, theirs: THEIR_LINES },
      reply: [
        overview("The call covered pricing and the contract [^1]."),
        fact("P1_price", "pricing", "The enterprise price is 45 dollars a seat [^1].", {
          sections: ["decisions", "questions"],
        }),
      ].join("\n"),
      asked: "Write the notes of this call.",
      notes: [
        "«Summary»",
        "«The call covered pricing and the contract »\uFFFC«.»",
        "«Decisions»",
        "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
        "«Open questions»",
        "«pricing — see above »\uFFFC",
      ],
    },
  ] as const)(
    "the notes of a call held in $call are in $call, section titles too, with the interface in $interfaceLanguage",
    async ({ call, interfaceLanguage, lines, reply, asked, notes }) => {
      const prompts: string[] = [];
      const model = fillingModel(
        reply,
        { 1: lines.mine[0] },
        {},
        {
          seen: (each) => {
            if (isFill(each)) prompts.push(each.prompt);
          },
        },
      );
      const { core, meeting, client } = await recorded(
        model,
        null,
        async (core) => {
          await core.updateSettings({ user: { language: interfaceLanguage } });
        },
        undefined,
        { lines },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "sections" });
      await waitFor(() => expect(shown(client)).toEqual(notes));
      expect(prompts.at(-1)).toContain(`- Write in ${call}, the language of the call.`);
      expect(prompts.at(-1)).toContain(asked);
      core.close();
    },
  );

  test("uncited facts are omitted once while cited siblings remain undoable", async () => {
    const model = fillingModel(
      [
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        lineFact("L2", "contract delivery", "Dana sends the contract by Friday."),
        lineFact("L3", "rollout", "The rollout starts in the second quarter [^1]."),
        fact("P1_uncited", "agreement", "Everyone agreed.", { sections: ["decisions"] }),
        overview("The call covered commercial planning [^1]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = exactly(client);
    const fill = await settledFill(core, meeting);
    expect(fill).toMatchObject({ state: "filled", omitted: 2 });
    expect(shown(client)).toContain("«The enterprise price is 45 dollars a seat »\uFFFC«.»");
    expect(shown(client).join("\n")).not.toMatch(/Dana sends|Everyone agreed/);
    expectNoCitationRepair(model);
    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(exactly(client)).toEqual(before));
    core.close();
  });

  test.each([
    { language: "en", attribute: "citations='{records}'" },
    { language: "zh-CN", attribute: 'records="{records}"' },
  ] as const)(
    "Citations written inside a cite tag's attribute are recorded as its call's would be ($language)",
    async ({ language, attribute }) => {
      const body = [
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        overview("The call covered commercial planning [^1]."),
      ].join("\n\n");
      const model = scriptedModel((call) => {
        if (isCheckRun(call)) return checkReply(call, {});
        if (!isFill(call)) return { text: "OK" };
        const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
          each.text.includes(MY_LINES[0] as string),
        );
        const line = passage?.text.split("\n").find((each) => each.includes(MY_LINES[0] as string));
        const location = /^\[([\d:]+)/.exec(line ?? "")?.[1];
        const records = JSON.stringify([
          { marker: 1, passage: passage?.id, location, quote: MY_LINES[0] },
        ]);
        return { text: `${body}\n\n<cite ${attribute.replace("{records}", records)}></cite>` };
      });
      const { core, meeting, client } = await recorded(
        model,
        [note("price"), note("rollout")],
        async (core) => {
          await core.updateSettings({ user: { language } });
        },
      );
      const before = exactly(client);
      const fill = await settledFill(core, meeting);
      expect(fill).toMatchObject({ state: "filled", omitted: 0 });
      expect(shown(client)).toContain("«The enterprise price is 45 dollars a seat »￼«.»");
      expect(shown(client).join("\n")).not.toMatch(/cite|records/);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    },
  );

  test.each([
    { language: "en", reason: "the model found nothing to add." },
    { language: "zh-CN", reason: "模型没有找到可补充的内容。" },
  ] as const)(
    "a fill whose model wrote no items at all still says it found nothing to add ($language)",
    async ({ language, reason }) => {
      const model = scriptedModel((call) => {
        if (isCheckRun(call)) return checkReply(call, {});
        if (!isFill(call)) return { text: "OK" };
        return { text: "Nothing came up worth noting." };
      });
      const { core, meeting } = await recorded(
        model,
        [note("price"), note("rollout")],
        async (core) => {
          await core.updateSettings({ user: { language } });
        },
      );
      const fill = await settledFill(core, meeting);
      expect(fill).toMatchObject({ state: "failed", problem: { kind: "empty", message: reason } });
      core.close();
    },
  );

  test.each([
    {
      language: "en",
      reason: "none of what the model wrote could be checked against the transcript.",
    },
    { language: "zh-CN", reason: "模型写的内容都没能在转写稿中核对上。" },
  ] as const)(
    "a fill whose every item is left out says it couldn't check them, not that there was nothing to add ($language)",
    async ({ language, reason }) => {
      const model = scriptedModel((call) => {
        if (isCheckRun(call)) return checkReply(call, {});
        if (!isFill(call)) return { text: "OK" };
        return {
          text: [
            lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
            overview("The call covered commercial planning [^1]."),
          ].join("\n\n"),
        };
      });
      const { core, meeting, client } = await recorded(
        model,
        [note("price"), note("rollout")],
        async (core) => {
          await core.updateSettings({ user: { language } });
        },
      );
      const before = exactly(client);
      const fill = await settledFill(core, meeting);
      expect(fill).toMatchObject({
        state: "failed",
        omitted: 2,
        problem: { kind: "unchecked", message: reason },
      });
      expect(exactly(client)).toEqual(before);
      core.close();
    },
  );

  test.each(
    (["en", "zh-CN"] as const).flatMap((language) =>
      [false, true].flatMap((withValid) =>
        ["L1", "L99"].map((target) => ({ language, withValid, target })),
      ),
    ),
  )(
    "a failed Transcript Citation omits only its fact ($language, $target, valid sibling: $withValid)",
    async ({ language, withValid, target }) => {
      const feedback: string[] = [];
      let selectedTime = 0;
      const model = scriptedModel((call) => {
        if (!isFill(call)) return { text: "OK" };
        const cited = call.results.filter((result) => result.tool === "cite").at(-1);
        if (cited) {
          feedback.push(cited.text);
          return {
            text: [
              lineFact(target, "pricing", "The enterprise price is 45 dollars a seat [^1]."),
              ...(withValid
                ? [lineFact("L2", "rollout", "The rollout starts in the second quarter [^2].")]
                : []),
            ].join("\n\n"),
          };
        }
        const passage = shownPassages(block(call.prompt, "live-transcript") ?? "").find((each) =>
          each.text.includes(MY_LINES[0] as string),
        );
        if (!passage) throw new Error("The Transcript's pricing line was not shown.");
        const rollout = passage.text
          .split("\n")
          .find((line) => line.includes(MY_LINES[2] as string));
        const location = /^\[([\d:]+)/.exec(rollout ?? "")?.[1];
        if (!location) throw new Error("The Transcript's rollout line was not shown.");
        selectedTime =
          location.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * SECOND;
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  {
                    marker: 1,
                    passage: passage.id,
                    location,
                    quote: MY_LINES[0],
                  },
                  ...(withValid
                    ? [{ marker: 2, passage: passage.id, location, quote: MY_LINES[2] }]
                    : []),
                ],
              },
            },
          ],
        };
      });
      const { core, meeting, client } = await recorded(
        model,
        [note("price"), note("rollout")],
        async (core) => {
          await core.updateSettings({ user: { language } });
        },
      );
      const before = exactly(client);
      const fill = await settledFill(core, meeting);
      expect(feedback).toEqual(
        expect.arrayContaining([
          expect.stringContaining("Recorded [^1]"),
          expect.stringContaining("Fix these"),
        ]),
      );
      expect(fill).toMatchObject({ state: withValid ? "filled" : "failed", omitted: 2 });
      expect(shown(client).join("\n")).not.toContain("enterprise price");
      expectNoCitationRepair(model);
      if (withValid) {
        expect(shown(client)).toContain("«The rollout starts in the second quarter »\uFFFC«.»");
        const citations: ReturnType<typeof citationAttributesOf>[] = [];
        readMind(client).descendants((node) => {
          if (node.type.name === "citation") citations.push(citationAttributesOf(node.attrs));
        });
        expect(citations).toEqual([
          expect.objectContaining({
            check: "found",
            quote: MY_LINES[2],
            contentHash: expect.any(String),
            location: expect.objectContaining({ kind: "time", speaker: "Me" }),
          }),
        ]);
        for (const citation of citations) {
          if (citation.location?.kind !== "time") throw new Error("Missing Transcript time");
          expect(citation.location.from).toBeGreaterThanOrEqual(selectedTime);
          expect(citation.location.from).toBeLessThan(selectedTime + SECOND);
        }
        await core.undoMeetingFill(meeting.id);
      }
      await waitFor(() => expect(exactly(client)).toEqual(before));
      const { checkpoints } = await core.listCheckpoints(meeting.mindId);
      expect(checkpoints.filter((each) => each.reason === "enhance")).toHaveLength(
        withValid ? 1 : 0,
      );
      core.close();
    },
  );

  // protects=a model that fails leaves the Mind as it was and says why, and Try again fills it in; fails_when=anything is written on a failure, or Try again does nothing; no_claim=which provider error it was.
  test("a failing model writes nothing and says why; Try again fills the notes in", async () => {
    let failing = true;
    const model = fillingModel(
      lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      { 1: MY_LINES[0] as string },
      {},
      { failing: () => failing },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = shown(client);

    const failed = await settledFill(core, meeting);
    expect(failed).toMatchObject({ state: "failed", problem: { kind: "model" } });
    expect(failed.problem?.message).not.toBe("");
    expect(shown(client)).toEqual(before);

    failing = false;
    await core.fillMeetingNotes(meeting.id);
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled" }),
    );
    await waitFor(() => expect(shown(client)).toHaveLength(before.length + 1));
    core.close();
  });

  // protects=a key refused while the notes are made writes nothing and says why in the fill's line, and Try again once it works fills them in once (#2773); fails_when=a refused key leaves the fill waiting, writes part of the notes, or Try again writes them twice; no_claim=the provider's own wording of the refusal.
  test("a key refused while the notes are made writes nothing and says so; Try again fills them in once", async () => {
    let refused = true;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { failing: () => refused, error: { status: 401, message: "invalid x-api-key" } },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = shown(client);
    const failed = await settledFill(core, meeting);
    // The refusal's kind and the model asked are kept, for the line to say it as an Answer does (#3099).
    expect(failed).toMatchObject({
      state: "failed",
      problem: { kind: "model", error: "auth", model: { modelId: "local-model" } },
      addedBlockIds: [],
    });
    expect(failed.problem?.message).not.toBe("");
    expect(shown(client)).toEqual(before);

    refused = false;
    await core.fillMeetingNotes(meeting.id);
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled", omitted: 0 }),
    );
    expect(
      shown(client).filter(
        (line) => line === "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      ),
    ).toHaveLength(1);
    core.close();
  });

  // protects=Stop pressed again on a stopped call is refused and leaves one set of notes (#2773); fails_when=the second Stop starts a second fill or writes the notes twice; no_claim=the bar's own button, which goes at Stop.
  test("Stop pressed twice leaves one set of notes", async () => {
    let fills = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && fills++ },
    );
    let stops: PromiseSettledResult<unknown>[] = [];
    const { core, meeting, client } = await recorded(model, NOTES, undefined, undefined, {
      stop: async (core, meetingId) => {
        stops = await Promise.allSettled([
          core.stopMeeting(meetingId),
          core.stopMeeting(meetingId),
        ]);
      },
    });
    expect(stops.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      stops.flatMap((each) => (each.status === "rejected" ? [String(each.reason)] : [])),
    ).toEqual([expect.stringContaining("That Meeting isn’t being recorded.")]);
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    expect(fills).toBe(1);
    expect(
      shown(client).filter(
        (line) => line === "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      ),
    ).toHaveLength(1);
    core.close();
  });

  // protects=a call resumed after its notes were written, and stopped again, gets notes of the whole call in place of the first ones, the User's lines kept as typed and nothing written while it records, and Undo brings the first notes back as they were (#3762); fails_when=the second Stop adds a second set beside the first, a fill runs during the recording, or Undo can't bring the first notes back; no_claim=the sheet's Resume button, which the window's spec covers.
  test("a call resumed and stopped again gets notes of the whole call in place of the first, and Undo brings those back", async () => {
    const FIRST = "«The enterprise price is 45 dollars a seat »￼«.»";
    const LATER = "«The enterprise price of 45 dollars a seat holds for the year »￼«.»";
    let fills = 0;
    const model = fillingModel(
      () =>
        fills > 1
          ? [
              lineFact(
                "L1",
                "pricing",
                "The enterprise price of 45 dollars a seat holds for the year [^1].",
              ),
              overview("The call covered pricing [^1]."),
            ].join("\n\n")
          : PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && fills++ },
    );
    const { core, meeting, client, record } = await recorded(model, NOTES);
    const first = await settledFill(core, meeting);
    expect(first.state).toBe("filled");
    await waitFor(() => expect(shown(client)).toContain(FIRST));
    await client.settled();
    const firstShown = shown(client);
    const linesAtStop =
      (await core.listMeetings()).find((each) => each.id === meeting.id)?.transcript?.lines ?? 0;

    const resumed = await core.resumeMeeting(meeting.id);
    expect(resumed.fill).toMatchObject({ state: "filled", addedBlockIds: first.addedBlockIds });
    record(6 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= linesAtStop + 2);
    expect(fills).toBe(1);
    expect(shown(client)).toEqual(firstShown);

    await core.stopMeeting(meeting.id);
    const second = await settledFill(core, meeting);
    expect(second).toMatchObject({ state: "filled", mode: "notes", problem: null });
    expect(fills).toBe(2);
    const firstIds = new Set(first.addedBlockIds ?? []);
    expect(firstIds.size).toBeGreaterThan(0);
    expect(second.addedBlockIds?.length).toBeGreaterThan(0);
    expect(second.addedBlockIds?.filter((id) => firstIds.has(id))).toEqual([]);
    await waitFor(() =>
      expect(shown(client)).toEqual(firstShown.map((line) => (line === FIRST ? LATER : line))),
    );

    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(shown(client)).toEqual(firstShown));
    expect(await fillOf(core, meeting.id)).toMatchObject({
      state: "filled",
      addedBlockIds: first.addedBlockIds,
    });
    core.close();
  });

  // protects=a call in which nothing was said gets no notes and no request, and says why (#2773); fails_when=a fill request goes out, or the line waits for ever; no_claim=the Transcript's own line, which the transcript tests cover.
  test("a call in which nothing was said sends nothing and says there is nothing to fill in from", async () => {
    let fills = 0;
    const model = fillingModel(PRICING_REPLY, {}, {}, { seen: (call) => isFill(call) && fills++ });
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, {
      model,
      engine: { lines: [], theirLines: [] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(12 * SECOND);
    await core.stopMeeting(meeting.id);
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "off",
      problem: { kind: "no-transcript" },
    });
    expect(fills).toBe(0);
    core.close();
  });

  test("a deleted target's fact goes under the User's heading for its topic instead of a stale line", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = fillingModel(
      [
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        lineFact("L2", "contract delivery", "Dana sends the contract by Friday [^2]."),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string, 2: MY_LINES[1] as string },
      {},
      { held },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" }),
    );
    // The User deletes "price → Q2?" and types a new line at the end meanwhile.
    writeMind(client, [NOTES[0], NOTES[2], NOTES[3], NOTES[4], note("Who signs?")] as Parameters<
      typeof writeMind
    >[1]);
    await client.settled();
    const typed = shown(client);
    const before = exactly(client);
    release();

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    await waitFor(() => expect(shown(client)).toHaveLength(typed.length + 2));
    expect(shown(client)).toEqual([
      "Pricing",
      "contract",
      "«Dana sends the contract by Friday »\uFFFC«.»",
      "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      "Rollout",
      "start date",
      "Who signs?",
    ]);
    await core.undoMeetingFill(meeting.id);
    await waitFor(() => expect(exactly(client)).toEqual(before));
    core.close();
  });

  test.each(["edit target", "move target"] as const)(
    "concurrent User text survives a fill and exact Undo (%s)",
    async (change) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const model = fillingModel(
        [
          lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
          overview("The call covered commercial planning. [^1]"),
        ].join("\n\n"),
        { 1: MY_LINES[0] as string },
        {},
        { held },
      );
      const { core, meeting, client } = await recorded(model, [note("price"), note("contract")]);
      await waitFor(async () =>
        expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" }),
      );
      editMind(client, (blocks) => {
        const first = blocks[0];
        if (!first) throw new Error("Missing User line");
        const added = note("Typed during the fill");
        return change === "edit target"
          ? [
              { ...first, content: [{ type: "text", text: "revised pricing question" }] },
              ...blocks.slice(1),
              added,
            ]
          : [...blocks.slice(1), first, added];
      });
      await client.settled();
      const before = exactly(client);
      release();
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      const full = "«The enterprise price is 45 dollars a seat »\uFFFC«.»";
      await waitFor(() => expect(shown(client)).toContain(full));
      expect(shown(client)).toContain("Typed during the fill");
      if (change === "move target") {
        expect(shown(client).indexOf(full)).toBe(shown(client).indexOf("price") + 1);
      } else {
        expect(shown(client).indexOf(full)).toBeGreaterThan(shown(client).indexOf("«Summary»"));
        expect(shown(client)).toContain("revised pricing question");
      }
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    },
  );

  test("restoring a note resumes the interrupted fill and writes it once", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = fillingModel(
      lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      { 1: MY_LINES[0] as string },
      {},
      { held },
    );
    const { core, meeting, client } = await recorded(model, NOTES);
    const before = shown(client);
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" }),
    );

    await core.deleteMind(meeting.mindId);
    release();
    await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });

    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    const written = shown(await connectToMind(core, meeting.mindId));
    expect(written).not.toEqual(before);
    expect(written.filter((line) => line.includes("45 dollars a seat"))).toHaveLength(1);
    core.close();
  });

  test("restoring unwritten call notes during the speaker pass resumes them once", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reply = () => {};
    const held = new Promise<void>((resolve) => {
      reply = resolve;
    });
    let runs = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { held, seen: (call) => fillRun(call) && runs++ },
    );
    const { separator } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
    });
    await waitFor(() => expect(runs).toBe(1));
    await core.deleteMind(meeting.mindId);
    reply();
    await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled", omitted: 0 }),
    );
    release();
    await until(core, meeting.id, (each) => !each.separating);
    expect(
      shown(await connectToMind(core, meeting.mindId)).filter(
        (line) => line === "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      ),
    ).toHaveLength(1);
    expect(runs).toBe(2);
    core.close();
  });

  // protects=a call's note deleted and brought back after its notes are in, its speakers still told apart, keeps one set of notes, and a second delete and Undo leaves them as they are (#2839, #1253); fails_when=the notes are made again or written twice; no_claim=the pass's labels.
  test("a call's note deleted and brought back after its notes are in keeps them once", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { seen: (call) => fillRun(call) && runs++ },
    );
    const { separator } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core, meeting } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
    });
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    const line = "«The enterprise price is 45 dollars a seat »\uFFFC«.»";
    for (let round = 0; round < 2; round++) {
      await core.deleteMind(meeting.mindId);
      await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
      if (round === 0) release();
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled" });
      expect(
        shown(await connectToMind(core, meeting.mindId)).filter((each) => each === line),
      ).toHaveLength(1);
    }
    await until(core, meeting.id, (each) => !each.separating);
    expect(runs).toBe(1);
    core.close();
  });

  test("restoring unwritten notes after the speaker pass resumes them", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reply = () => {};
    const held = new Promise<void>((resolve) => {
      reply = resolve;
    });
    let made = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { held, seen: (call) => fillRun(call) && made++ },
    );
    const { separator } = fakeSeparator({ holds, voiceOf: () => 0 });
    const { core, meeting, client } = await recorded(model, NOTES, undefined, undefined, {
      speakerSeparator: separator,
      cloud: true,
    });
    const before = shown(client);
    await waitFor(() => expect(made).toBe(1));
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" });
    release();
    await until(core, meeting.id, (each) => !each.separating);

    await core.deleteMind(meeting.mindId);
    reply();
    await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    expect(shown(await connectToMind(core, meeting.mindId))).not.toEqual(before);
    expect(made).toBe(2);
    core.close();
  });

  // protects=Try again pressed while a call's speakers are still told apart, after its notes failed, says at once that the notes are under way again, and they are written once, as soon as they are ready, as at Stop (#2773, #2839); fails_when=the line keeps the old problem until the notes land, or they wait for the pass, or are written twice; no_claim=which provider error it was.
  test("Try again during the speaker pass, after a call's notes failed, fills them in at once", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    let failing = true;
    let passing = true;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      { failing: () => failing },
    );
    const { separator } = fakeSeparator({ holds, voiceOf: () => 0 });
    const writtenWhile: boolean[] = [];
    const { core, meeting, client } = await recorded(
      model,
      NOTES,
      async (core) => {
        core.on("meetings.changed", (meetings) => {
          const fill = meetings.find((each) => each.kind === "meeting")?.fill;
          if (fill?.state === "filled" && writtenWhile.length === 0) writtenWhile.push(passing);
        });
      },
      undefined,
      { speakerSeparator: separator, cloud: true },
    );
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "failed",
      problem: { kind: "model" },
    });
    failing = false;
    expect((await core.fillMeetingNotes(meeting.id)).fill).toMatchObject({
      state: "waiting",
      problem: null,
    });
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
    expect(writtenWhile).toEqual([true]);
    passing = false;
    release();
    await until(core, meeting.id, (each) => !each.separating);
    expect(
      shown(client).filter(
        (line) => line === "«The enterprise price is 45 dollars a seat »\uFFFC«.»",
      ),
    ).toHaveLength(1);
    core.close();
  });

  test("an older interrupted fill without evidence it was unwritten leaves existing notes untouched", async () => {
    const { core, meeting, client, dataDir } = await recorded(
      fillingModel(PRICING_REPLY, { 1: MY_LINES[0] as string }),
      NOTES,
    );
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    const before = shown(client);
    core.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        "UPDATE meetings SET fill = json_remove(json_set(fill, '$.state', 'filling', '$.blocks', json('[]')), '$.unwritten') WHERE id = ?",
        [meeting.id],
      );
    } finally {
      db.close();
    }
    const calls: ModelCall[] = [];
    const { core: reopened } = await transcribingCore(dataDir, {
      model: fillingModel(PRICING_REPLY, {}, {}, { seen: (call) => calls.push(call) }),
    });
    expect(await fillOf(reopened, meeting.id)).toMatchObject({
      state: "failed",
      problem: { kind: "stopped" },
    });
    expect(shown(await connectToMind(reopened, meeting.mindId))).toEqual(before);
    expect(calls.filter(isFill)).toHaveLength(0);
    reopened.close();
  });

  test("stopping a resumed fill keeps the Note unchanged after another restart", async () => {
    const held = new Promise<void>(() => {});
    const model = fillingModel(
      lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
      { 1: MY_LINES[0] as string },
      {},
      { held },
    );
    const { core, meeting, client, dataDir } = await recorded(model, NOTES);
    const before = shown(client);
    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filling" }),
    );
    core.close();

    let resume = () => {};
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let requests = 0;
    const { core: again } = await transcribingCore(dataDir, {
      model: fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        {
          held: pending,
          seen: (call) => {
            if (fillRun(call)) requests++;
          },
        },
      ),
    });
    const reopened = await connectToMind(again, meeting.mindId);
    await waitFor(() => expect(requests).toBe(1));
    expect(await fillOf(again, meeting.id)).toMatchObject({ state: "filling" });
    await again.stopMeetingNotes(meeting.id);
    resume();
    expect(await settledFill(again, meeting)).toMatchObject({
      state: "failed",
      problem: { kind: "user-stopped" },
    });
    expect(shown(reopened)).toEqual(before);
    again.close();
    const { core: third } = await transcribingCore(dataDir, { model: fillingModel("", {}) });
    expect(await fillOf(third, meeting.id)).toMatchObject({
      state: "failed",
      problem: { kind: "user-stopped" },
    });
    third.close();
  });

  test("a retry immediately after Stop writes only the new run", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    const { core, meeting, client } = await recorded(
      fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        {
          held,
          seen: (call) => {
            if (fillRun(call)) requests++;
          },
        },
      ),
      NOTES,
    );
    await waitFor(() => expect(requests).toBe(1));
    await core.stopMeetingNotes(meeting.id);
    await core.fillMeetingNotes(meeting.id);
    release();
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    expect(requests).toBe(2);
    expect(shown(client).filter((line) => line.includes("45 dollars a seat"))).toHaveLength(1);
    core.close();
  });

  test("stopping a partially streamed reply and asking again writes the result once", async () => {
    let release = () => {};
    let reached = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const partial = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let requests = 0;
    const { core, meeting, client } = await recorded(
      fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        {
          held,
          pauseAfter: 30,
          reached,
          seen: (call) => {
            if (fillRun(call)) requests++;
          },
        },
      ),
      NOTES,
    );
    try {
      await partial;
      await core.stopMeetingNotes(meeting.id);
      await core.fillMeetingNotes(meeting.id);
      release();
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      expect(requests).toBe(2);
      expect(shown(client).filter((line) => line.includes("45 dollars a seat"))).toHaveLength(1);
    } finally {
      release();
      core.close();
    }
  });

  test("a restored meeting still waiting on its transcript honors a newly chosen AI", async () => {
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { separator } = fakeSeparator({ holds, voiceOf: () => 0 });
    let folderId = "";
    let requests = 0;
    const model = fillingModel(
      PRICING_REPLY,
      { 1: MY_LINES[0] as string },
      {},
      {
        seen: (call) => {
          if (fillRun(call)) requests++;
        },
      },
    );
    const { core, meeting } = await recorded(
      model,
      NOTES,
      async (core) => {
        folderId = (await core.createLibraryGroup({ name: "Project", description: "" })).id;
      },
      undefined,
      {
        cloud: true,
        folder: () => folderId,
        speakerSeparator: separator,
        notesBeforeSpeakers: () => false,
      },
    );
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    expect(await fillOf(core, meeting.id)).toMatchObject({ state: "waiting" });
    await core.deleteMind(meeting.mindId);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folderId],
      propose: false,
    });
    await core.updateSettings({ device: { meetingNotesAgentId: pairing.id } });
    await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
    release();
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "own-ai",
      agentId: pairing.id,
    });
    expect(requests).toBe(0);
    core.close();
  });

  test("revoking checks while a meeting reply is pending sends no claims and opens no consent dialog", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: ModelCall[] = [];
    const said = THEIR_LINES[0] as string;
    const reply = [
      overview("The call covered the budget [^1]."),
      fact("P1_budget", "budget", "The budget is approved for this year [^1].", { claim: true }),
    ].join("\n\n");
    let folderId: string | undefined;
    const { core, meeting, client } = await recorded(
      fillingModel(
        reply,
        { 1: said },
        {},
        {
          held,
          seen: (call) => calls.push(call),
        },
      ),
      null,
      async (core) => {
        folderId = await callFolder(core, { "Budget.md": "The budget is approved for this year." });
      },
      undefined,
      { cloud: true, folder: () => folderId },
    );
    const before = shown(client);
    await waitFor(() => expect(calls.some(fillRun)).toBe(true));
    const service = (await core.listChatProviders()).find(
      (provider) => provider.kind === "anthropic",
    )?.service;
    if (!service) throw new Error("Expected Anthropic to be configured");
    await core.revokeConsent("checks", service.id);
    release();
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "failed",
      problem: { kind: "not-allowed", serviceId: service.id, flow: "checks" },
    });
    expect(await core.listConsentRequests()).toEqual([]);
    expect(calls.filter(isCheckRun)).toHaveLength(0);
    expect(shown(client)).toEqual(before);
    core.close();
  });

  test.each(["revoked", "local-mode", "own-ai"] as const)(
    "restoring unwritten notes respects the current %s setting without another model request",
    async (change) => {
      let calls = 0;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const model = fillingModel(
        PRICING_REPLY,
        { 1: MY_LINES[0] as string },
        {},
        {
          held,
          seen: (call) => {
            if (fillRun(call)) calls++;
          },
        },
      );
      let folderId = "";
      const { core, meeting } = await recorded(
        model,
        NOTES,
        async (core) => {
          folderId = (await core.createLibraryGroup({ name: "Project", description: "" })).id;
        },
        undefined,
        { cloud: true, folder: () => folderId },
      );
      await waitFor(() => expect(calls).toBe(1));
      await core.deleteMind(meeting.mindId);
      if (change === "revoked") {
        const provider = (await core.listChatProviders()).find((item) => item.kind === "anthropic");
        if (!provider?.service) throw new Error("Expected a cloud service");
        await core.revokeConsent("chat", provider.service.id);
      } else if (change === "local-mode") {
        await core.setLocalOnly(true);
      } else {
        await core.setAgentsEnabled(true);
        const { pairing } = await core.connectAgent({
          name: "Codex",
          client: "codex",
          folderIds: [folderId],
          propose: false,
        });
        await core.updateSettings({ device: { meetingNotesAgentId: pairing.id } });
      }
      await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
      release();
      const fill = await settledFill(core, meeting);
      expect(fill).toMatchObject(
        change === "own-ai"
          ? { state: "own-ai" }
          : {
              state: "off",
              problem: { kind: change === "revoked" ? "not-allowed" : "local-mode" },
            },
      );
      expect(calls).toBe(1);
      expect(await core.listConsentRequests()).toEqual([]);
      core.close();
    },
  );

  // protects=the notes are filled in with the model the meeting's Mind uses (its own pick, #1379), not the Answers default; a service not allowed yet is said as that, with its name, not as no model; fails_when=the default model writes them, or the line says to choose a model; no_claim=the device's last pick, which #1379's tests cover.
  test("the Mind's own model fills them in, and a service not allowed yet says so", async () => {
    let cloudId = "";
    const { core, meeting } = await recorded(
      fillingModel(lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."), {
        1: MY_LINES[0] as string,
      }),
      NOTES,
      async (core) => {
        const answers = (await core.getSettings()).user.chatModel;
        cloudId = (
          await saveProviderUnasked(core, {
            kind: "openai",
            apiKey: "sk-test",
            modelId: "gpt-test",
          })
        ).id;
        await core.updateSettings({ user: { chatModel: answers } });
      },
      (client) => setMindModel(client.doc, { providerId: cloudId, modelId: "gpt-test" }),
    );
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "off",
      problem: {
        kind: "not-allowed",
        service: "OpenAI",
        serviceId: "https://api.openai.com",
        flow: "chat",
      },
    });
    expect((await core.getSettings()).user.chatModel?.providerId).not.toBe(cloudId);
    core.close();
  });

  // protects=a Meeting's Note whose own model on this computer was removed is not filled in on a cloud default after Stop (nothing is sent, and the line names the model Try again uses); pressing Try again forgets the removed pick and fills in on the named model, following the same consent path as any other Note (#2853, #4891); fails_when=the Transcript goes to the cloud default after Stop, the line omits the model, or Try again stays refused.
  test("a Note whose model on this computer was removed waits after Stop naming the Settings model, and Try again fills in on that model", async () => {
    const calls: ModelCall[] = [];
    let gone: ChatModelChoice | null = null;
    let cloudId = "";
    const { core, meeting, client } = await recorded(
      fillingModel(
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        { 1: MY_LINES[0] as string },
        {},
        { seen: (call) => calls.push(call) },
      ),
      NOTES,
      async (core) => {
        gone = (await core.getSettings()).user.chatModel;
        const cloud = await core.saveChatProvider({
          kind: "openai",
          apiKey: "sk-test",
          modelId: "gpt-test",
        });
        cloudId = cloud.id;
        if (gone) await core.deleteChatProvider(gone.providerId);
      },
      (client) => setMindModel(client.doc, gone),
    );

    const stopped = await settledFill(core, meeting);
    expect(stopped).toMatchObject({
      state: "off",
      problem: {
        kind: "model-removed",
        model: { providerId: cloudId, modelId: "gpt-test" },
      },
    });
    expect(stopped?.problem?.message).toBe(
      "this note’s model was removed. Try again uses gpt-test.",
    );
    expect(calls.filter(isFill)).toEqual([]);

    // Try again forgets the Note's removed pick and fills in on the model in Settings.
    await core.fillMeetingNotes(meeting.id);

    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "filled" }),
    );
    expect(mindModelOf(client.doc)).toBeNull();
    expect(calls.filter(isFill).length).toBeGreaterThan(0);
    core.close();
  });

  // protects=Try again on a removed-model Note follows the same consent path as any other Note: when the cloud service in Settings isn't allowed yet, Try again forgets the removed pick and asks for consent instead of sending (#4891); fails_when=Try again sends to an unallowed cloud service.
  test("Try again on a removed-model Note follows the consent path when the Settings cloud service isn't allowed yet", async () => {
    const calls: ModelCall[] = [];
    let gone: ChatModelChoice | null = null;
    const { core, meeting, client } = await recorded(
      fillingModel(
        lineFact("L1", "pricing", "The enterprise price is 45 dollars a seat [^1]."),
        { 1: MY_LINES[0] as string },
        {},
        { seen: (call) => calls.push(call) },
      ),
      NOTES,
      async (core) => {
        gone = (await core.getSettings()).user.chatModel;
        const cloud = await core.saveChatProvider({
          kind: "openai",
          apiKey: "sk-test",
          modelId: "gpt-test",
        });
        if (gone) await core.deleteChatProvider(gone.providerId);
        // Revoke chat consent so the cloud service is not allowed yet.
        if (cloud.service) await core.revokeConsent("chat", cloud.service.id);
      },
      (client) => setMindModel(client.doc, gone),
    );

    expect(await settledFill(core, meeting)).toMatchObject({
      state: "off",
      problem: { kind: "model-removed" },
    });
    expect(calls.filter(isFill)).toEqual([]);

    await core.fillMeetingNotes(meeting.id);

    await waitFor(async () =>
      expect(await fillOf(core, meeting.id)).toMatchObject({
        state: "off",
        problem: { kind: "not-allowed" },
      }),
    );
    expect(mindModelOf(client.doc)).toBeNull();
    expect(calls.filter(isFill)).toEqual([]);
    core.close();
  });

  // protects=with "Keep everything on this computer" on and a cloud Answers model, nothing is filled in or sent, and the Meeting says why; fails_when=it runs on the cloud model, or says nothing; no_claim=a model on this computer, which the other tests use.
  test("in Local mode with a cloud Answers model, it doesn't run, and says why", async () => {
    const calls: ModelCall[] = [];
    const model = scriptedModel((call) => {
      calls.push(call);
      return { text: "OK" };
    });
    const { core, meeting, client } = await recorded(model, NOTES, async (core) => {
      const cloud = await core.saveChatProvider({
        kind: "openai",
        apiKey: "sk-test",
        modelId: "gpt-test",
      });
      await core.updateSettings({
        user: { chatModel: { providerId: cloud.id, modelId: "gpt-test" } },
      });
      await core.setLocalOnly(true);
    });
    const before = shown(client);
    expect(await settledFill(core, meeting)).toMatchObject({
      state: "off",
      problem: { kind: "local-mode" },
    });
    expect(calls.filter(isFill)).toEqual([]);
    expect(shown(client)).toEqual(before);
    core.close();
  });
});

/** A call in each language: what each side says, the User's two lines, and what the model writes. */
const CALLS = [
  {
    language: "en",
    mine: MY_LINES,
    theirs: THEIR_LINES,
    typed: ["price", "contract"],
    launchLine: "launch date",
    actionsHeading: "Action items",
    titles: ["Summary", "Decisions", "Action items", "Open questions"],
    stop: ".",
    written: {
      L1: "The enterprise price is 45 dollars a seat ",
      L2: "Dana will send the contract by Friday ",
      SUMMARY: "The call covered pricing, delivery and launch planning ",
      DECISIONS: "The rollout starts in the second quarter ",
      ACTIONS: "Finish the security review — Them ",
      QUESTIONS: "Whether the security review is done in time ",
    },
    budget: "The budget for this year is approved ",
    topics: {
      price: "pricing",
      contract: "contract delivery",
      rollout: "rollout",
      security: "security review",
      question: "review timing",
      term: "price duration",
      budget: "budget approval",
    },
    // What a model may write again in a section, and what it may say beside it from the same line.
    again: {
      L1: "The enterprise price is 45 dollars a seat ",
      L2: "Send the contract by Friday — Dana ",
      beside: "The price holds for two years ",
      kept: false,
    },
    probe: {
      line: "The hall is booked and Felix travel is covered for the meetup ",
      bullet: "12 November meetup hall booked Felix travel covered ",
      other: "The hall costs 2,100 euros without catering ",
      fact: "12 November",
    },
    sameAction: "Send the venue contract by Monday — Nadia ",
    ownHeading: "Who owns the follow-through?",
    otherHeadings: ["What did we discuss?", "Where we landed", "Still to resolve"],
    claimsHeading: "What needs checking against our files?",
    repeatedActions:
      "Dana will send the contract by Friday, Nadia will send the venue contract by Monday, and the other side will finish the security review",
  },
  {
    language: "zh-CN",
    mine: ["我们同意企业版每个席位 45 美元", "Dana 周五前把合同发过来", "第二季度开始上线"],
    theirs: ["今年的预算已经批了", "安全审查还没做"],
    typed: ["价格", "合同"],
    launchLine: "上线日期",
    actionsHeading: "待办",
    titles: ["摘要", "决定", "待办事项", "待定问题"],
    stop: "。",
    written: {
      L1: "企业版每个席位 45 美元",
      L2: "Dana 周五前把合同发过来",
      SUMMARY: "通话讨论了价格、交付和上线安排",
      DECISIONS: "第二季度开始上线",
      ACTIONS: "完成安全审查 — 对方",
      QUESTIONS: "安全审查能否按时完成",
    },
    budget: "今年的预算已经批了",
    topics: {
      price: "价格",
      contract: "合同交付",
      rollout: "上线",
      security: "安全审查",
      question: "审查时间",
      term: "价格有效期",
      budget: "预算审批",
    },
    again: {
      L1: "企业版每个席位 45 美元，已定",
      L2: "把合同发过来 — Dana，周五前",
      beside: "价格两年不变",
      kept: true,
    },
    probe: {
      line: "场地已经订好 Felix 差旅报销 ",
      bullet: "11 月 12 日场地已经订好 Felix 差旅报销 ",
      other: "场地两千一百欧元，不含餐饮 ",
      fact: "11 月 12 日",
    },
    sameAction: "周一前发出场地合同 — Nadia ",
    ownHeading: "这通电话之后要做什么？",
    otherHeadings: ["这次谈了什么？", "最后定了哪些事？", "哪些还没解决？"],
    claimsHeading: "哪些说法还要核对？",
    repeatedActions: "Dana 周五前发合同，Nadia 周一前发场地合同，对方完成安全审查",
  },
] as const;

for (const call of CALLS) {
  const { written, stop, titles } = call;
  const ai = (text: string) => `«${text}»￼«${stop}»`;
  const reference = (topic: string, direction: "above" | "below" = "above") =>
    `«${call.language === "en" ? `${topic} — see ${direction}` : `${topic}，详见${direction === "above" ? "上" : "下"}文`} »￼`;
  const purpose = () => overview(`${written.SUMMARY}[^4]${stop}`);
  const item = (
    id: string,
    topic: string,
    text: string,
    marker: number,
    options: Parameters<typeof fact>[3],
  ) => fact(id, topic, `${text}[^${marker}]${stop}`, options);
  const asked: string[] = [];
  const limits: (number | undefined)[] = [];
  const quotes = {
    1: call.mine[0] as string,
    2: call.mine[1] as string,
    3: call.mine[2] as string,
    4: call.theirs[0] as string,
    5: call.theirs[1] as string,
  };
  const model = ({
    repeats = false,
    reply,
    citations = quotes,
    plans = {},
  }: {
    repeats?: boolean;
    reply?: (prompt: string) => string;
    citations?: Record<number, string>;
    plans?: Record<string, Plan>;
  } = {}) =>
    fillingModel(
      (prompt) => {
        const atHeading = [...prompt.matchAll(/^(H\d+) \(heading\): (.+)$/gm)].find(
          (match) => match[2] === call.actionsHeading,
        )?.[1];
        const lines = new Set([...prompt.matchAll(/^(L\d+): /gm)].map((match) => match[1]));
        const price = item("P1_price", call.topics.price, written.L1, 1, {
          lines: ["L1"],
          sections: repeats ? ["decisions"] : [],
        });
        const contract = item("P1_contract", call.topics.contract, written.L2, 2, {
          lines: ["L2"],
          sections: repeats ? ["actions"] : [],
        });
        const text =
          reply?.(prompt) ??
          [
            lines.has("L1") && price,
            lines.has("L2") && contract,
            item("P1_rollout", call.topics.rollout, written.DECISIONS, 3, {
              sections: ["decisions"],
            }),
            item("P1_security", call.topics.security, written.ACTIONS, 5, {
              sections: ["actions"],
            }),
            item("P1_question", call.topics.question, written.QUESTIONS, 5, {
              sections: ["questions"],
            }),
            ...(repeats
              ? [
                  price,
                  contract,
                  item("P1_term", call.topics.term, call.again.beside, 1, {
                    sections: ["decisions"],
                  }),
                ]
              : []),
            purpose(),
          ]
            .filter((part) => part !== false)
            .join("\n\n");
        if (reply) return text;
        const routes = [...prompt.matchAll(/^(H\d+) \(heading\): /gm)].map(
          (match) => `${match[1]}=${match[1] === atHeading ? "ACTIONS" : "NONE"}`,
        );
        return routes.length > 0 ? `HEADINGS: ${routes.join(" ")}\n\n${text}` : text;
      },
      citations,
      plans,
      {
        seen: (each) => {
          if (!isFill(each)) return;
          asked.push(each.prompt);
          limits.push(each.options.maxOutputTokens);
        },
      },
    );
  const recordedWith = (
    notes: Parameters<typeof writeMind>[1],
    /** Makes what the call needs, and gives the Folder for the Note to be made in, if any. */
    folderFor?: (core: Core) => Promise<string>,
    options: Parameters<typeof model>[0] = {},
  ) => {
    asked.length = 0;
    limits.length = 0;
    let folderId: string | undefined;
    return recorded(
      model(options),
      notes,
      async (core) => {
        await core.updateSettings({ user: { language: call.language } });
        folderId = await folderFor?.(core);
      },
      undefined,
      { lines: { mine: call.mine, theirs: call.theirs }, folder: () => folderId },
    );
  };
  const typedLines = () => [note(call.typed[0]), note(call.typed[1])];
  const sectionsBelow = [
    `«${titles[0]}»`,
    ai(written.SUMMARY),
    `«${titles[1]}»`,
    ai(written.DECISIONS),
    `«${titles[2]}»`,
    ai(written.ACTIONS),
    `«${titles[3]}»`,
    ai(written.QUESTIONS),
  ];

  describe(`With notes typed in the call, the sections they don't cover follow them (#2306, ${call.language})`, {
    timeout: 60_000,
  }, () => {
    // protects=after a call with two typed lines, each line is filled out in place and then the template's sections follow, as AI text citing the Transcript, the User's lines unchanged, in a reply given room for both; fails_when=only the typed lines are filled out, a section is missing or uncited, a typed line changes, or the reply has only an Answer's room; no_claim=a real model's wording, which the PR's real-model run covers.
    test("two typed lines are filled out in place, then the sections follow, each cited", async () => {
      const { core, meeting, client } = await recordedWith(typedLines());
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() => expect(shown(client)).toHaveLength(4 + sectionsBelow.length));
      expect(shown(client)).toEqual([
        call.typed[0],
        ai(written.L1),
        call.typed[1],
        ai(written.L2),
        ...sectionsBelow,
      ]);
      expect(asked.at(-1)).toContain("### FACT P1_F1");
      expect(asked.at(-1)).toContain("Always include one separately cited overview");
      const prompt = asked.at(-1) ?? "";
      expect(prompt).toContain(`L1: ${call.typed[0]}`);
      expect(prompt).toContain("final choices and work assignments");
      expect(prompt).toContain("topic-only references");
      expect(prompt).toContain("do not write a second CLAIMS inventory");
      expect(prompt.indexOf("### OVERVIEW")).toBeGreaterThan(prompt.indexOf("### END P1_F1"));
      // The lines and the sections, with the thinking before them, get four times an Answer's room.
      expect(limits.length).toBeGreaterThan(0);
      expect(new Set(limits)).toEqual(new Set([32_000]));
      core.close();
    });

    test.each(["L1", "L99"] as const)(
      "a %s address attaches to its line or keeps the fact in its category fallback",
      async (marker) => {
        const { core, meeting, client } = await recordedWith(
          [note(call.launchLine), note(call.typed[0])],
          undefined,
          {
            reply: () =>
              [
                purpose(),
                item("P1_launch", call.topics.rollout, written.DECISIONS, 3, {
                  lines: [marker],
                  sections: marker === "L1" ? [] : ["decisions"],
                }),
              ].join("\n\n"),
            citations: { 3: quotes[3], 4: quotes[4] },
          },
        );
        const before = exactly(client);
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
        await waitFor(() =>
          expect(shown(client)).toEqual([
            call.launchLine,
            ...(marker === "L1" ? [ai(written.DECISIONS)] : []),
            call.typed[0],
            `«${titles[0]}»`,
            ai(written.SUMMARY),
            ...(marker === "L99" ? [`«${titles[1]}»`, ai(written.DECISIONS)] : []),
          ]),
        );
        expect(asked.at(-1)).toContain(`L1: ${call.launchLine}`);
        await core.undoMeetingFill(meeting.id);
        await waitFor(() => expect(exactly(client)).toEqual(before));
        expect(await fillOf(core, meeting.id)).toMatchObject({ state: "undone" });
        core.close();
      },
    );

    // protects=a heading the User typed for a section ("Action items", "待办") is that section's place: its items go under it, after the User's own lines there, and the section isn't written again below; fails_when=the action items are missing under the heading, or a second Action items heading follows; no_claim=a real model's choice of heading.
    test(`a typed "${call.actionsHeading}" heading is filled in place, not repeated below`, async () => {
      const { core, meeting, client } = await recordedWith([
        note(call.typed[0]),
        heading(2, call.actionsHeading),
        note(call.typed[1]),
      ]);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() => expect(shown(client)).toHaveLength(12));
      expect(shown(client)).toEqual([
        call.typed[0],
        ai(written.L1),
        call.actionsHeading,
        call.typed[1],
        ai(written.L2),
        ai(written.ACTIONS),
        `«${titles[0]}»`,
        ai(written.SUMMARY),
        `«${titles[1]}»`,
        ai(written.DECISIONS),
        `«${titles[3]}»`,
        ai(written.QUESTIONS),
      ]);
      core.close();
    });

    // protects=an item the model gives no section but names after the User's own "Action items" / "待办" heading is written under that heading with the section's items; the heading's words are never written a second time as a heading of the notes' own
    test(`an item named after a typed "${call.actionsHeading}" heading goes under it, not under a second one`, async () => {
      const { core, meeting, client } = await recordedWith(
        [heading(2, call.actionsHeading)],
        undefined,
        {
          reply: () =>
            [
              "HEADINGS: H1=ACTIONS",
              item("P1_security", call.topics.security, written.ACTIONS, 5, {
                sections: ["actions"],
              }),
              item("P1_contract", call.topics.contract, written.L2, 2, {
                heading: call.actionsHeading,
              }),
            ].join("\n\n"),
          citations: { 2: quotes[2], 5: quotes[5] },
        },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([call.actionsHeading, ai(written.ACTIONS), ai(written.L2)]),
      );
      core.close();
    });

    test(`an action answering a typed line is written whole under a typed "${call.actionsHeading}" heading, and the line points to it`, async () => {
      const { core, meeting, client } = await recordedWith(
        [note(call.typed[1]), heading(2, call.actionsHeading)],
        undefined,
        {
          reply: () =>
            [
              "HEADINGS: H1=ACTIONS",
              item("P1_contract", call.topics.contract, written.L2, 2, {
                lines: ["L1"],
                sections: ["actions"],
              }),
            ].join("\n\n"),
          citations: { 2: quotes[2] },
        },
      );
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.typed[1],
          reference(call.topics.contract, "below"),
          call.actionsHeading,
          ai(written.L2),
        ]),
      );
      const [pointer] = citationsShownAs(client, reference(call.topics.contract, "below"));
      expect(pointer).toEqual([
        expect.objectContaining({ check: "found", quote: expect.stringContaining(call.mine[1]) }),
      ]);
      expect(pointer).toEqual(citationsShownAs(client, ai(written.L2))[0]);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    test("same-reply heading routes place a section whose marker omits the destination", async () => {
      const { core, meeting, client } = await recorded(
        fillingModel(
          `HEADINGS: H1=ACTIONS\n\n${item("P1_security", call.topics.security, written.ACTIONS, 5, { sections: ["actions"] })}`,
          {
            5: quotes[5],
          },
        ),
        [heading(2, call.actionsHeading), note(call.typed[0])],
        async (core) => {
          await core.updateSettings({ user: { language: call.language } });
        },
        undefined,
        { lines: { mine: call.mine, theirs: call.theirs } },
      );
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      await waitFor(() =>
        expect(shown(client)).toEqual([call.actionsHeading, call.typed[0], ai(written.ACTIONS)]),
      );
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    test.each(["missing", "shared", "conflicting"] as const)(
      "an invalid %s heading route uses generated sections without dropping good facts",
      async (kind) => {
        const control =
          kind === "missing"
            ? ""
            : kind === "shared"
              ? "HEADINGS: H1=SUMMARY H1=ACTIONS"
              : "HEADINGS: H1=ACTIONS H2=ACTIONS";
        const reply = [
          control,
          purpose(),
          item("P1_security", call.topics.security, written.ACTIONS, 5, { sections: ["actions"] }),
          ...(kind === "conflicting"
            ? [item("P1_contract", call.topics.contract, written.L2, 2, { sections: ["actions"] })]
            : []),
        ].join("\n\n");
        const { core, meeting, client } = await recorded(
          fillingModel(reply, { 2: quotes[2], 4: quotes[4], 5: quotes[5] }),
          [
            heading(2, call.actionsHeading),
            ...(kind === "conflicting" ? [heading(2, call.ownHeading)] : []),
            note(call.typed[0]),
          ],
          async (core) => {
            await core.updateSettings({ user: { language: call.language } });
          },
          undefined,
          { lines: { mine: call.mine, theirs: call.theirs } },
        );
        const before = exactly(client);
        const fill = await settledFill(core, meeting);
        expect(fill).toMatchObject({
          state: "filled",
          omitted: 0,
          unfinishedParts: 0,
          problem: null,
        });
        await waitFor(() => expect(shown(client)).toContain(ai(written.ACTIONS)));
        expect(shown(client).filter((line) => line === ai(written.ACTIONS))).toHaveLength(1);
        expect(shown(client)).toContain(`«${titles[2]}»`);
        if (kind === "conflicting") expect(shown(client)).toContain(ai(written.L2));
        await core.undoMeetingFill(meeting.id);
        await waitFor(() => expect(exactly(client)).toEqual(before));
        core.close();
      },
    );

    test(`a paragraph named "${call.actionsHeading}" does not cover the section`, async () => {
      const { core, meeting, client } = await recordedWith([
        note(call.typed[0]),
        note(call.actionsHeading),
        note(call.typed[1]),
      ]);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() => expect(shown(client)).toHaveLength(13));
      expect(shown(client)).toEqual([
        call.typed[0],
        ai(written.L1),
        call.actionsHeading,
        ai(written.L2),
        call.typed[1],
        `«${titles[0]}»`,
        ai(written.SUMMARY),
        `«${titles[1]}»`,
        ai(written.DECISIONS),
        `«${titles[2]}»`,
        ai(written.ACTIONS),
        `«${titles[3]}»`,
        ai(written.QUESTIONS),
      ]);
      expect(asked.at(-1)).toContain(`L2: ${call.actionsHeading}`);
      core.close();
    });

    test("the model can place a section under a heading outside a fixed list", async () => {
      const { core, meeting, client } = await recordedWith(
        [note(call.typed[0]), heading(2, call.ownHeading), note(call.typed[1])],
        undefined,
        {
          reply: () =>
            `HEADINGS: H1=ACTIONS\n\n${item("P1_security", call.topics.security, written.ACTIONS, 5, { sections: ["actions"] })}`,
          citations: { 5: quotes[5] },
        },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.typed[0],
          call.ownHeading,
          call.typed[1],
          ai(written.ACTIONS),
        ]),
      );
      expect(asked.at(-1)).toContain(`H1 (heading): ${call.ownHeading}`);
      expect(asked.at(-1)).toContain(`L2: ${call.typed[1]}`);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() =>
        expect(shown(client)).toEqual([call.typed[0], call.ownHeading, call.typed[1]]),
      );
      core.close();
    });

    test.each(["forward routes", "reverse routes"])(
      "a note containing only arbitrary headings receives every routed section in place (%s)",
      async (order) => {
        const headings = [
          call.otherHeadings[0],
          call.otherHeadings[1],
          call.ownHeading,
          call.otherHeadings[2],
        ];
        const routes = ["H1=SUMMARY", "H2=DECISIONS", "H3=ACTIONS", "H4=QUESTIONS"];
        if (order === "reverse routes") routes.reverse();
        const { core, meeting, client } = await recordedWith(
          headings.map((text) => heading(2, text)),
          undefined,
          {
            reply: () =>
              [
                `HEADINGS: ${routes.join(" ")}`,
                purpose(),
                item("P1_rollout", call.topics.rollout, written.DECISIONS, 3, {
                  sections: ["decisions"],
                }),
                item("P1_security", call.topics.security, written.ACTIONS, 5, {
                  sections: ["actions"],
                }),
                item("P1_question", call.topics.question, written.QUESTIONS, 5, {
                  sections: ["questions"],
                }),
              ].join("\n\n"),
            citations: { 3: quotes[3], 4: quotes[4], 5: quotes[5] },
          },
        );
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
        await waitFor(() =>
          expect(shown(client)).toEqual([
            headings[0],
            ai(written.SUMMARY),
            headings[1],
            ai(written.DECISIONS),
            headings[2],
            ai(written.ACTIONS),
            headings[3],
            ai(written.QUESTIONS),
          ]),
        );
        for (const [index, text] of headings.entries()) {
          expect(asked.at(-1)).toContain(`H${index + 1} (heading): ${text}`);
        }
        expect(asked.at(-1)).not.toMatch(/^L\d+:/m);
        core.close();
      },
    );

    test.each(["claims first", "claims last"])(
      "claims routed with %s list only the unsupported fact, whole and once, under that heading",
      async (order) => {
        const supported = `${written.L1.trim()}${stop}`;
        const { core, meeting, client } = await recordedWith(
          [heading(2, call.claimsHeading)],
          (core) => callFolder(core, { "Price list.md": `${supported}\n` }),
          {
            reply: () => {
              const facts = [
                item("P1_price", call.topics.price, written.L1, 1, {
                  sections: ["summary"],
                  claim: true,
                }),
                item("P1_budget", call.topics.budget, call.budget, 4, {
                  sections: ["summary"],
                  claim: true,
                }),
              ];
              if (order === "claims last") facts.reverse();
              return ["HEADINGS: H1=CLAIMS", ...facts].join("\n\n");
            },
            citations: { 1: quotes[1], 4: quotes[4] },
            plans: { [supported]: { verdict: "supported", quote: supported } },
          },
        );
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
        await waitFor(() => expect(shown(client)).toContain(ai(call.budget)));
        const lines = shown(client);
        expect(lines.indexOf(ai(call.budget))).toBe(lines.indexOf(call.claimsHeading) + 1);
        for (const topic of [call.topics.budget, call.topics.price]) {
          for (const direction of ["above", "below"] as const) {
            expect(lines).not.toContain(reference(topic, direction));
          }
        }
        expect(lines.filter((line) => line === ai(written.L1))).toHaveLength(1);
        expect(lines.filter((line) => line === ai(call.budget))).toHaveLength(1);
        core.close();
      },
    );

    test("an unrecognized heading address cannot leak its content into the previous line", async () => {
      const { core, meeting, client } = await recordedWith(
        [heading(2, call.ownHeading), note(call.typed[0])],
        undefined,
        {
          reply: () =>
            [
              "HEADINGS: H1=ACTIONS",
              item("P1_price", call.topics.price, written.L1, 1, { lines: ["L1"] }),
              item("P1_bad", "unrecognized", written.SUMMARY, 4, { sections: ["summary"] }).replace(
                "### END P1_bad",
                "### H1 UNRECOGNIZED\nDiscard this body.",
              ),
              item("P1_security", call.topics.security, written.ACTIONS, 5, {
                sections: ["actions"],
              }),
            ].join("\n\n"),
          citations: { 1: quotes[1], 4: quotes[4], 5: quotes[5] },
        },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.ownHeading,
          call.typed[0],
          ai(written.L1),
          ai(written.ACTIONS),
        ]),
      );
      core.close();
    });

    test.each(["H1", "H99"])(
      "a section targeting %s without a structural heading falls back without losing its facts",
      async (target) => {
        const { core, meeting, client } = await recordedWith(
          [note(call.actionsHeading)],
          undefined,
          {
            reply: () =>
              `HEADINGS: ${target}=ACTIONS\n\n${item("P1_security", call.topics.security, written.ACTIONS, 5, { sections: ["actions"] })}`,
            citations: { 5: quotes[5] },
          },
        );
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
        await waitFor(() =>
          expect(shown(client)).toEqual([
            call.actionsHeading,
            `«${titles[2]}»`,
            ai(written.ACTIONS),
          ]),
        );
        expect(asked.at(-1)).toContain(`L1: ${call.actionsHeading}`);
        expect(asked.at(-1)).not.toContain("H1 (heading):");
        core.close();
      },
    );

    test.each(["H1", "L99"])(
      "a bare %s target cannot suppress a section's facts or add a second copy",
      async (target) => {
        const { core, meeting, client } = await recordedWith(
          [heading(2, call.ownHeading), note(call.typed[0])],
          undefined,
          {
            reply: () =>
              [
                "HEADINGS: H1=NONE",
                item("P1_rollout", call.topics.rollout, written.DECISIONS, 3, {
                  sections: ["decisions"],
                }),
                ...(target === "H1"
                  ? [item("P1_bad", call.topics.price, written.L1, 1, { lines: [target] })]
                  : []),
                item("P1_price", call.topics.price, written.L1, 1, {
                  lines: target === "L99" ? [target] : [],
                  sections: ["decisions"],
                }),
              ].join("\n\n"),
            citations: { 1: quotes[1], 3: quotes[3] },
          },
        );
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
        await waitFor(() =>
          expect(shown(client)).toEqual([
            call.ownHeading,
            call.typed[0],
            `«${titles[1]}»`,
            ai(written.DECISIONS),
            ai(written.L1),
          ]),
        );
        core.close();
      },
    );

    test.each(["H1", "L99"])(
      "a reply with only %s omits an invalid address or falls back to the fact's own topic",
      async (target) => {
        const { core, meeting, client } = await recordedWith(
          [heading(2, call.ownHeading), note(call.typed[0])],
          undefined,
          {
            reply: () =>
              [
                "HEADINGS: H1=NONE",
                item("P1_price", call.topics.price, written.L1, 1, { lines: [target] }),
              ].join("\n\n"),
            citations: { 1: quotes[1] },
          },
        );
        const before = exactly(client);
        const fill = await settledFill(core, meeting);
        expect(fill).toMatchObject({
          state: target === "H1" ? "failed" : "filled",
          mode: "notes",
        });
        if (target === "H1") expect(fill.problem?.kind).toBe("unchecked");
        else {
          const lines = shown(client);
          expect(lines.indexOf(ai(written.L1))).toBe(lines.indexOf(`«${call.topics.price}»`) + 1);
          expect(lines).not.toContain(`«${titles[0]}»`);
          await core.undoMeetingFill(meeting.id);
        }
        await waitFor(() => expect(exactly(client)).toEqual(before));
        core.close();
      },
    );

    test("a repeated decision answering a line under its routed heading is written whole once, in place", async () => {
      const { core, meeting, client } = await recordedWith(
        [heading(2, call.otherHeadings[1]), note(call.typed[0])],
        undefined,
        {
          reply: () =>
            [
              "HEADINGS: H1=DECISIONS",
              item("P1_price", call.topics.price, written.L1, 1, {
                lines: ["L1"],
                sections: ["decisions"],
              }),
              item("P1_rollout", call.topics.rollout, written.DECISIONS, 3, {
                sections: ["decisions"],
              }),
              item("P1_price", call.topics.price, written.L1, 1, {
                lines: ["L1"],
                sections: ["decisions"],
              }),
            ].join("\n\n"),
          citations: { 1: quotes[1], 3: quotes[3] },
        },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.otherHeadings[1],
          call.typed[0],
          ai(written.L1),
          ai(written.DECISIONS),
        ]),
      );
      core.close();
    });

    test("repeated Transcript lines keep distinct actions sharing the same Citation", async () => {
      const { core, meeting, client } = await recorded(
        fillingModel(
          [
            "HEADINGS: H1=ACTIONS",
            item("P1_contract", call.topics.contract, written.L2, 1, { sections: ["actions"] }),
            item(
              "P1_venue",
              call.language === "en" ? "venue contract" : "场地合同",
              call.sameAction,
              1,
              { sections: ["actions"] },
            ),
            item("P1_security", call.topics.security, written.ACTIONS, 1, {
              sections: ["actions"],
            }),
          ].join("\n"),
          { 1: call.repeatedActions },
        ),
        [heading(2, call.ownHeading)],
        async (core) => {
          await core.updateSettings({ user: { language: call.language } });
        },
        undefined,
        {
          lines: {
            mine: [call.repeatedActions, call.repeatedActions, call.repeatedActions],
            theirs: call.theirs,
          },
        },
      );
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.ownHeading,
          ai(written.L2),
          ai(call.sameAction),
          ai(written.ACTIONS),
        ]),
      );
      core.close();
    });

    test.each(["opposite owners", "case-sensitive paths"])(
      "a shared Citation cannot erase distinct actions with %s",
      async (kind) => {
        const first =
          kind === "case-sensitive paths"
            ? call.language === "en"
              ? "Send Plan.md on Friday"
              : "周五发送 Plan.md"
            : call.language === "en"
              ? "Alex briefs Bo on Friday"
              : "Alex 周五向 Bo 说明情况";
        const second =
          kind === "case-sensitive paths"
            ? call.language === "en"
              ? "Send plan.md on Friday"
              : "周五发送 plan.md"
            : call.language === "en"
              ? "Bo briefs Alex on Friday"
              : "Bo 周五向 Alex 说明情况";
        const speech = `${first}${stop} ${second}${stop}`;
        const { core, meeting, client } = await recorded(
          fillingModel(
            [
              "HEADINGS: H1=ACTIONS",
              item("P1_first", "first assignment", first, 1, { lines: ["L1"] }),
              item("P1_second", "second assignment", second, 1, { sections: ["actions"] }),
              item("P1_contract", call.topics.contract, written.L2, 2, { sections: ["actions"] }),
            ].join("\n\n"),
            { 1: speech, 2: quotes[2] },
          ),
          [note(call.typed[0]), heading(2, call.actionsHeading)],
          async (core) => {
            await core.updateSettings({ user: { language: call.language } });
          },
          undefined,
          { lines: { mine: [speech, call.mine[1], call.mine[2]], theirs: call.theirs } },
        );
        const before = exactly(client);
        expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
        await waitFor(() =>
          expect(shown(client)).toEqual([
            call.typed[0],
            ai(first),
            call.actionsHeading,
            ai(second),
            ai(written.L2),
          ]),
        );
        await core.undoMeetingFill(meeting.id);
        await waitFor(() => expect(exactly(client)).toEqual(before));
        core.close();
      },
    );

    test.each([false, true])(
      "an uncited overview is counted while good additions survive (existing Summary heading: %s)",
      async (withHeading) => {
        const uncited =
          call.language === "en"
            ? "An overview of the conversation and its follow-through"
            : "这次交流的概况和后续安排";
        const { core, meeting, client } = await recordedWith(
          [...(withHeading ? [heading(2, titles[0])] : []), note(call.typed[0])],
          undefined,
          {
            reply: () =>
              [
                ...(withHeading ? ["HEADINGS: H1=SUMMARY"] : []),
                overview(`${uncited}${stop}`, [4]),
                item("P1_price", call.topics.price, written.L1, 1, { lines: ["L1"] }),
                item("P1_security", call.topics.security, written.ACTIONS, 5, {
                  sections: ["actions"],
                }),
              ].join("\n\n"),
            citations: { 1: quotes[1], 5: quotes[5] },
          },
        );
        const before = exactly(client);
        const fill = await settledFill(core, meeting);
        expect(fill).toMatchObject({ state: "filled", omitted: 1 });
        await waitFor(() => expect(shown(client)).toContain(ai(written.ACTIONS)));
        expect(shown(client).join("\n")).not.toContain(uncited);
        expect(shown(client)).toContain(ai(written.L1));
        await core.undoMeetingFill(meeting.id);
        await waitFor(() => expect(exactly(client)).toEqual(before));
        core.close();
      },
    );

    // protects=a fact whose record has a stray line under it, inside its block, is placed like any other, and one whose record isn't whole on its first line is left out and counted; fails_when=the stray line loses the fact, or a broken record is placed; no_claim=how often a real model writes a stray line: one of four fills on Claude Haiku 5.5 (#3145).
    test.each([
      { record: "whole on its first line", placed: true },
      { record: "split over lines", placed: false },
    ])("a stray line under a fact's record, $record: placed $placed", async ({ placed }) => {
      const security = item("P1_security", call.topics.security, written.ACTIONS, 5, {
        sections: ["actions"],
      }).replace("}\n```", "}\n500\n```");
      const { core, meeting, client } = await recordedWith([note(call.typed[0])], undefined, {
        reply: () =>
          [
            purpose(),
            item("P1_price", call.topics.price, written.L1, 1, { lines: ["L1"] }),
            placed ? security : security.replace(',"citations"', ',\n"citations"'),
          ].join("\n\n"),
      });
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({
        state: "filled",
        omitted: placed ? 0 : 1,
      });
      await waitFor(() => expect(shown(client)).toContain(ai(written.L1)));
      expect(shown(client).includes(ai(written.ACTIONS))).toBe(placed);
      expect(shown(client).join("\n")).not.toContain("500");
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    // protects=a Decisions bullet with a date the filled-out lines don't say stays, so the date is in the note and not only in a bullet that says it; fails_when=the bullet goes because most of its words are above; no_claim=a bullet that says only what is above, which the test below covers.
    test("a Decisions bullet with a date the filled-out lines don't say stays", async () => {
      const { core, meeting, client } = await recordedWith([note(call.typed[0])], undefined, {
        reply: () =>
          [
            item("P1_background", "venue arrangements", call.probe.line, 1, { lines: ["L1"] }),
            item("P1_date", "meeting date", call.probe.bullet, 1, { sections: ["decisions"] }),
            item("P1_cost", "venue cost", call.probe.other, 1, { sections: ["decisions"] }),
          ].join("\n\n"),
      });
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() => expect(shown(client)).toContain(`«${titles[1]}»`));
      expect(shown(client).filter((line) => line.includes(call.probe.fact))).toEqual([
        ai(call.probe.bullet),
      ]);
      core.close();
    });

    test.each([false, true])(
      "a redundant identity is silent and does not resurrect a full Actions item (combined paragraph: %s)",
      async (combined) => {
        const { core, meeting, client } = await recordedWith(
          [note(call.typed[0]), heading(2, call.actionsHeading), note(call.typed[1])],
          undefined,
          {
            reply: () => {
              const commitment = combined
                ? fact(
                    "P1_combined",
                    call.topics.contract,
                    `${written.L1}[^1]${stop} ${written.L2}[^2]${stop}`,
                    { lines: ["L1"], sections: ["actions"] },
                  )
                : item("P1_contract", call.topics.contract, written.L2, 2, {
                    lines: ["L2"],
                    sections: ["actions"],
                  });
              return [
                "HEADINGS: H1=ACTIONS",
                ...(combined
                  ? []
                  : [item("P1_price", call.topics.price, written.L1, 1, { lines: ["L1"] })]),
                commitment,
                commitment,
                purpose(),
              ].join("\n\n");
            },
          },
        );
        const before = exactly(client);
        const fill = await settledFill(core, meeting);
        expect(fill).toMatchObject({ state: "filled", mode: "notes", omitted: 0 });
        const lines = shown(client);
        const full = lines.filter((line) => line.includes(written.L2.trim()));
        expect(full).toHaveLength(1);
        expect(lines.indexOf(full[0] ?? "")).toBeGreaterThan(lines.indexOf(call.actionsHeading));
        if (combined) {
          const pointer = `${reference(call.topics.contract, "below")}\uFFFC`;
          expect(lines.filter((line) => line === pointer)).toHaveLength(1);
          expect(lines[lines.indexOf(call.typed[0]) + 1]).toBe(pointer);
        } else {
          // Its line is already under Action items, so it is filled out there, with no pointer.
          expect(lines[lines.indexOf(call.typed[1]) + 1]).toBe(full[0]);
          expect(
            lines.filter((line) => line.includes(reference(call.topics.contract, "below"))),
          ).toEqual([]);
        }
        expect(lines).not.toContain(`«${titles[2]}»`);
        await core.undoMeetingFill(meeting.id);
        await waitFor(() => expect(exactly(client)).toEqual(before));
        core.close();
      },
    );

    test("an action answering a typed line is written whole in Action items, and the line points to it with the same Citation", async () => {
      const { core, meeting, client } = await recordedWith(typedLines(), undefined, {
        reply: () =>
          [
            item("P1_price", call.topics.price, written.L1, 1, { lines: ["L1"] }),
            item("P1_contract", call.topics.contract, written.L2, 2, {
              lines: ["L2"],
              sections: ["actions"],
            }),
            item("P1_rollout", call.topics.rollout, written.DECISIONS, 3, {
              sections: ["decisions"],
            }),
            purpose(),
          ].join("\n\n"),
        citations: { 1: quotes[1], 2: quotes[2], 3: quotes[3], 4: quotes[4] },
      });
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      await waitFor(() =>
        expect(shown(client)).toEqual([
          call.typed[0],
          ai(written.L1),
          call.typed[1],
          reference(call.topics.contract, "below"),
          `«${titles[0]}»`,
          ai(written.SUMMARY),
          `«${titles[1]}»`,
          ai(written.DECISIONS),
          `«${titles[2]}»`,
          ai(written.L2),
        ]),
      );
      const [pointer] = citationsShownAs(client, reference(call.topics.contract, "below"));
      expect(pointer).toEqual([
        expect.objectContaining({ check: "found", quote: expect.stringContaining(call.mine[1]) }),
      ]);
      expect(pointer).toEqual(citationsShownAs(client, ai(written.L2))[0]);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    test("the built smoke model follows the same section and heading contract", async () => {
      const { core, meeting, client } = await recorded(
        scriptedModel(() => ({ text: "unused" })),
        [...typedLines(), heading(2, call.actionsHeading)],
        async (core) => {
          await core.updateSettings({ user: { language: call.language } });
        },
        undefined,
        {
          lines: { mine: call.mine, theirs: call.theirs },
          createChatModel: createFakeChatModel,
        },
      );
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      await waitFor(() => expect(shown(client)).toContain(`«${titles[0]}»`));
      expect(shown(client)).toContain(`«${titles[1]}»`);
      expect(shown(client).filter((line) => line === call.actionsHeading)).toHaveLength(1);
      expect(shown(client)).not.toContain(`«${titles[2]}»`);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    test("identical identity declarations disappear silently while a distinct term sharing its cue stays", async () => {
      const { core, meeting, client } = await recordedWith(typedLines(), undefined, {
        repeats: true,
      });
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", mode: "notes" });
      await waitFor(() => expect(shown(client)).toHaveLength(15));
      expect(shown(client)).toEqual([
        call.typed[0],
        reference(call.topics.price, "below"),
        call.typed[1],
        reference(call.topics.contract, "below"),
        `«${titles[0]}»`,
        ai(written.SUMMARY),
        `«${titles[1]}»`,
        ai(written.L1),
        ai(written.DECISIONS),
        ai(call.again.beside),
        `«${titles[2]}»`,
        ai(written.L2),
        ai(written.ACTIONS),
        `«${titles[3]}»`,
        ai(written.QUESTIONS),
      ]);
      core.close();
    });

    test("one decision/action fact has one complete occurrence and a topic-only reference", async () => {
      const { core, meeting, client } = await recordedWith(typedLines(), undefined, {
        reply: () => {
          const commitment = item("P1_contract", call.topics.contract, written.L2, 2, {
            sections: ["decisions", "actions"],
          });
          return [commitment, commitment, purpose()].join("\n\n");
        },
      });
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 0 });
      await waitFor(() =>
        expect(shown(client)).toContain(reference(call.topics.contract, "below")),
      );
      expect(shown(client).filter((line) => line === ai(written.L2))).toHaveLength(1);
      expect(
        shown(client).filter((line) => line === reference(call.topics.contract, "below")),
      ).toHaveLength(1);
      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      core.close();
    });

    // protects=one Undo takes back the filled-out lines and the sections below them together, leaving the notes exactly as typed; fails_when=a section or an addition stays after Undo, or a typed line changes; no_claim=⌘Z in the editor, which the smoke test covers.
    test("one Undo restores the notes exactly as typed", async () => {
      const { core, meeting, client } = await recordedWith([
        heading(1, call.otherHeadings[0]),
        note(call.typed[0]),
        heading(3, call.actionsHeading),
        note(call.typed[1]),
        note(""),
      ]);
      const before = exactly(client);
      expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
      await waitFor(() => expect(shown(client)).toContain(`«${titles[0]}»`));
      expect(shown(client)).toContain(ai(written.ACTIONS));

      await core.undoMeetingFill(meeting.id);
      await waitFor(() => expect(exactly(client)).toEqual(before));
      expect(await fillOf(core, meeting.id)).toMatchObject({ state: "undone" });
      core.close();
    });
  });
}

describe("A fill's wait on a claim check or the speaker pass (#2773)", () => {
  // protects=a fill waits on each of its claims' checks with an abort listener on its one signal, and lets go of each once that check settles, so a fill checking dozens of claims holds no more listeners than checks in flight; fails_when=every listener stays on the signal until the fill is dropped; no_claim=Node's own warning, which it no longer prints for an AbortSignal.
  test("a dozen waits on one signal leave no abort listener once each settles", async () => {
    const fill = new AbortController();
    const settled = await Promise.all(
      Array.from({ length: 12 }, (_, at) => orStopped(Promise.resolve(at), fill.signal, -1)),
    );
    expect(settled).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(getEventListeners(fill.signal, "abort")).toHaveLength(0);
  });

  // protects=a wait stopped before its promise settles gives the stopped value at once, and a promise that rejects passes its rejection on, each letting go of its listener; fails_when=a stop waits for the promise, a rejection is swallowed, or a listener stays; no_claim=none beyond protects.
  test("stopped first it gives the stopped value at once; a rejection passes through", async () => {
    const fill = new AbortController();
    const waiting = orStopped(new Promise<number>(() => {}), fill.signal, -1);
    fill.abort();
    await expect(waiting).resolves.toBe(-1);
    const other = new AbortController();
    await expect(orStopped(Promise.reject(new Error("refused")), other.signal, -1)).rejects.toThrow(
      "refused",
    );
    expect(getEventListeners(other.signal, "abort")).toHaveLength(0);
  });
});

describe("How a fill asks its model (#2306)", { timeout: 60_000 }, () => {
  test("the notes think as an Answer does without a post-final Citation repair request", async () => {
    const asked: {
      fill: boolean;
      cites: boolean;
      thinking: string | undefined;
      limit: number | undefined;
    }[] = [];
    const sentence = "The enterprise price is 45 dollars a seat";
    const scripted = fillingModel(
      [
        lineFact("L1", "pricing", `${sentence} [^1].`),
        fact("P1_missing", "unrecorded detail", "The amber lantern arrives tomorrow. [^99]", {
          sections: ["summary"],
        }),
        overview("The call covered commercial planning. [^1]"),
      ].join("\n\n"),
      { 1: MY_LINES[0] as string },
    );
    const createChatModel: ChatModelFactory = (spec) =>
      wrapLanguageModel({
        model: scripted,
        middleware: {
          specificationVersion: "v4",
          transformParams: async ({ params }) => {
            const said = JSON.stringify(params.prompt);
            asked.push({
              fill: said.includes("Fill them in from the transcript"),
              cites: questionOf(params) === "unmarked-quotes",
              thinking: spec.thinking,
              limit: params.maxOutputTokens,
            });
            return params;
          },
        },
      });
    const { core, meeting, client } = await recorded(
      scripted,
      [note("price")],
      // A model that thinks, as Claude does: one that can't is never asked to.
      async (core) => {
        const claude = await core.saveChatProvider({
          kind: "anthropic",
          apiKey: "sk-ant-test",
          modelId: "claude-haiku-5-5",
        });
        await core.updateSettings({
          user: { chatModel: { providerId: claude.id, modelId: "claude-haiku-5-5" } },
        });
      },
      undefined,
      { createChatModel },
    );
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled", omitted: 1 });
    await waitFor(() => expect(shown(client)).toContain(`«${sentence} »\uFFFC«.»`));
    expect(shown(client).join("\n")).not.toContain("amber lantern");
    expect(asked.filter((each) => each.fill).length).toBeGreaterThan(0);
    expect(new Set(asked.filter((each) => each.fill).map((each) => each.thinking))).toEqual(
      new Set(["answer"]),
    );
    expect(asked.filter((each) => each.cites)).toEqual([]);
    expectNoCitationRepair(scripted);
    core.close();
  });
});

describe("A long reply's recorded Citations (#2306)", { timeout: 60_000 }, () => {
  test("every marker of a long framed reply keeps its actual checked Citation without repair", async () => {
    const points = Array.from(
      { length: 14 },
      (_, index) => `Point ${index + 1} of the call is noted here`,
    );
    const sentence = "The enterprise price is 45 dollars a seat";
    const model = fillingModel(
      [
        lineFact("L1", "pricing", `${sentence} [^1].`),
        ...points.map((point, index) =>
          fact(`P1_point${index + 1}`, `call detail ${index + 1}`, `${point} [^${index + 2}].`, {
            sections: ["decisions"],
          }),
        ),
        overview("The call covered commercial planning. [^1]"),
      ].join("\n\n"),
      Object.fromEntries(
        Array.from({ length: 15 }, (_, index) => [index + 1, MY_LINES[0] as string]),
      ),
    );
    const { core, meeting, client } = await recorded(model, [note("price")]);
    expect(await settledFill(core, meeting)).toMatchObject({ state: "filled" });
    await waitFor(() => expect(shown(client)).toHaveLength(19));
    const cited = shown(client).filter((line) => line.includes("\uFFFC"));
    expect(cited).toHaveLength(16);
    expect(cited.at(-1)).toBe("«Point 14 of the call is noted here »\uFFFC«.»");
    expectNoCitationRepair(model);
    core.close();
  });
});

describe("A long Transcript is read in parts", () => {
  const passage = (index: number, words: number): WindowedPassage =>
    ({ text: "word ".repeat(words), seq: index }) as unknown as WindowedPassage;

  // protects=a Transcript of about an hour of loose talk fits one part, and a longer one or a small window is split, every Passage kept once in order (#3151); fails_when=a Passage is dropped or repeated, or a short Transcript is split; no_claim=the token estimate's accuracy.
  test("parts fit the budget and keep every Passage once, in order", () => {
    const anHour = Array.from({ length: 54 }, (_, index) => passage(index, 120));
    expect(transcriptParts(anHour, FILL_PART_TOKENS)).toHaveLength(1);
    const twoHours = Array.from({ length: 240 }, (_, index) => passage(index, 120));
    for (const parts of [
      transcriptParts(twoHours, FILL_PART_TOKENS),
      transcriptParts(twoHours, 2_000),
    ]) {
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.flat().map((each) => each.seq)).toEqual(twoHours.map((each) => each.seq));
    }
  });

  // protects=a Transcript read side by side is cut into the fewest parts of about the asked size, all of about the same size, every Passage kept once in order, and one that fits the size is one part (#3251); fails_when=a part is left much shorter than the others, so the longest sets the wait and the short one adds a request for little, a Passage is dropped or repeated, or a Transcript under the size is split; no_claim=the token estimate's accuracy.
  test("even parts are the fewest of about the size, alike in size, with every Passage once", () => {
    const sized = (parts: WindowedPassage[][]) => parts.map((part) => part.length);
    expect(evenParts([], 2_500)).toEqual([]);
    const short = Array.from({ length: 16 }, (_, index) => passage(index, 120));
    expect(sized(evenParts(short, 2_500))).toEqual([16]);
    const twentyMinutes = Array.from({ length: 26 }, (_, index) => passage(index, 120));
    expect(sized(transcriptParts(twentyMinutes, 2_500))).toEqual([16, 10]);
    expect(sized(evenParts(twentyMinutes, 2_500))).toEqual([13, 13]);
    const uneven = [
      passage(0, 2_000),
      ...Array.from({ length: 20 }, (_, i) => passage(i + 1, 120)),
    ];
    for (const passages of [twentyMinutes, uneven, [passage(0, 9_000), passage(1, 10)]]) {
      const parts = evenParts(passages, 2_500);
      expect(parts.every((part) => part.length > 0)).toBe(true);
      expect(parts.flat().map((each) => each.seq)).toEqual(passages.map((each) => each.seq));
    }
  });

  // protects=a part asked again is two parts of about the same size, every Passage once in order, and a part too small for either half to reach the floor isn't split (#3151); fails_when=a Passage is dropped or repeated, a half is empty, or a short part is split; no_claim=the floor's size in minutes.
  test("a part is halved with every Passage once, in order, and not below the floor", () => {
    const part = Array.from({ length: 20 }, (_, index) => passage(index, 120));
    const halves = halved(part);
    if (!halves) throw new Error("A full part wasn't halved.");
    expect(halves.flat().map((each) => each.seq)).toEqual(part.map((each) => each.seq));
    expect(Math.abs(halves[0].length - halves[1].length)).toBeLessThanOrEqual(1);
    expect(halved(part.slice(0, 9))).toBeNull();
    expect(halved(part.slice(0, 1))).toBeNull();
  });

  // protects=when a reply with no room makes the parts not yet asked smaller, a part waiting to be asked once more stays whole with its first reply, whose notes are the ones kept if the second request fails; the parts never asked are split, every Passage once in order (#3287); fails_when=the waiting part is split with the others and its first reply's notes are lost; no_claim=a part whose request is out, which stays as it is as before.
  test("parts never asked are split smaller, and a part waiting to be asked once more keeps its first reply", () => {
    const passages = Array.from({ length: 24 }, (_, index) => passage(index, 120));
    const out = { passages: passages.slice(0, 8), size: 1_000, out: Promise.resolve() };
    const waiting = { passages: passages.slice(8, 16), size: 1_000, first: "its first reply" };
    const unasked = { passages: passages.slice(16), size: 1_000 };
    const queue = resized([out, waiting, unasked], 500);
    expect(queue.slice(0, 2)).toEqual([out, waiting]);
    const rest = queue.slice(2);
    expect(rest.length).toBeGreaterThan(1);
    expect(rest.every((part) => part.size === 500 && !("first" in part))).toBe(true);
    expect(rest.flatMap((part) => part.passages.map((each) => each.seq))).toEqual(
      unasked.passages.map((each) => each.seq),
    );
  });
});

test("a selected Meeting template gives the empty Note its own checked write-up sections", async () => {
  const formatted = [
    fact("P1_F1", "Agreement", "The enterprise price is 45 dollars a seat. [^1]", {
      heading: "What we agreed",
      sections: ["decisions"],
    }),
    overview("We reached an agreement about the enterprise plan. [^1]"),
  ].join("\n\n");
  const model = fillingModel(formatted, { 1: MY_LINES[0] });
  let templateId: string | undefined;
  const { core, meeting, client } = await recorded(
    model,
    null,
    async (core) => {
      const template = await core.createSkill({
        name: "customer-review",
        description: "Write a checked account of customer reviews.",
        steps: "## Sections\n\n- What we agreed\n- What still needs attention",
        meetingTemplate: true,
      });
      if (!template.ok) throw new Error("Couldn't create the template.");
      templateId = template.skill.id;
    },
    undefined,
    {
      async stop(core, meetingId) {
        if (!templateId) throw new Error("Missing template.");
        await core.setMeetingWriteupTemplate(meetingId, templateId);
        await core.stopMeeting(meetingId);
      },
    },
  );
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();
  expect(outline(client).filter((row) => row.startsWith("## "))).toEqual(["## «What we agreed»"]);
  expect(mindCitations(client)).toHaveLength(1);
  expect(JSON.stringify(model.doStreamCalls)).toContain("What still needs attention");
});

test.each([
  {
    language: "en",
    keep: "Pricing",
    said: MY_LINES,
    others: THEIR_LINES,
    answer: "The enterprise price is 45 dollars a seat.",
    extra: "Action items",
  },
  {
    language: "zh-CN",
    keep: "价格",
    said: CHINESE_LINES.mine,
    others: CHINESE_LINES.theirs,
    answer: "企业版每个席位 45 美元。",
    extra: "行动事项",
  },
] as const)("the template's off switch fills the typed line only ($language)", async (fixture) => {
  const model = fillingModel(
    [
      fact("P1_F1", "Price", `${fixture.answer} [^1]`, {
        heading: fixture.keep,
        lines: ["L1"],
        sections: ["decisions"],
      }),
      fact("P1_F2", "Contract", `${fixture.said[1]}. [^2]`, {
        heading: fixture.extra,
        sections: ["actions"],
      }),
      overview(`${fixture.said[0]}. [^1]`),
    ].join("\n\n"),
    { 1: fixture.said[0], 2: fixture.said[1] },
  );
  let templateId: string | undefined;
  const { core, meeting, client } = await recorded(
    model,
    [note(fixture.keep)],
    async (core) => {
      await core.updateSettings({ user: { language: fixture.language } });
      const template = await core.createSkill({
        name: "typed-notes",
        description: "Use when writing up a meeting from the User's notes.",
        steps: `## Sections\n\n- ${fixture.keep}\n- ${fixture.extra}`,
        meetingTemplate: true,
      });
      if (!template.ok) throw new Error("Couldn't create the template.");
      templateId = template.skill.id;
      await core.setMeetingTemplateFillUncovered(templateId, false);
    },
    undefined,
    {
      lines: { mine: fixture.said, theirs: fixture.others },
      async stop(core, meetingId) {
        if (!templateId) throw new Error("Missing template.");
        await core.setMeetingWriteupTemplate(meetingId, templateId);
        await core.stopMeeting(meetingId);
      },
    },
  );
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();
  expect(outline(client).filter(Boolean)).toEqual([
    fixture.keep,
    `«${fixture.answer.slice(0, -1)}»\uFFFC«${fixture.answer.slice(-1)}»`,
  ]);
  expect(mindCitations(client)).toHaveLength(1);
});

test.each([
  {
    language: "en",
    said: { mine: MY_LINES, theirs: THEIR_LINES },
    title: "Pricing",
    fillUncovered: true,
  },
  { language: "zh-CN", said: CHINESE_LINES, title: "价格", fillUncovered: false },
] as const)(
  "a template fill keeps unchecked claims in their own review section ($language)",
  async (fixture) => {
    const [price, , rollout] = fixture.said.mine;
    const [budget] = fixture.said.theirs;
    const stop = fixture.language === "en" ? "." : "。";
    const model = fillingModel(
      [
        fact("P1_price", "Price", `${price} [^1]${stop}`, {
          heading: fixture.title,
          lines: ["L1"],
          claim: true,
        }),
        fact("P1_budget", "Budget", `${budget} [^2]${stop}`, {
          heading: fixture.title,
          lines: ["L1"],
          claim: true,
        }),
        fact("P1_rollout", "Rollout", `${rollout} [^3]${stop}`, {
          heading: fixture.title,
          claim: true,
        }),
      ].join("\n"),
      { 1: price, 2: budget, 3: rollout },
      { [`${price}${stop}`]: { verdict: "supported", quote: price } },
    );
    let templateId: string | undefined;
    let folderId: string | undefined;
    const { core, meeting, client } = await recorded(
      model,
      [note(fixture.title)],
      async (core) => {
        await core.updateSettings({ user: { language: fixture.language } });
        folderId = await callFolder(core, { "Price list.md": `${price}\n` });
        const template = await core.createSkill({
          name: "budget-review",
          description: "Write up a budget meeting.",
          steps: `## Sections\n\n- ${fixture.title}`,
          meetingTemplate: true,
        });
        if (!template.ok) throw new Error("Couldn't create the template.");
        templateId = template.skill.id;
        await core.setMeetingTemplateFillUncovered(templateId, fixture.fillUncovered);
      },
      undefined,
      {
        lines: fixture.said,
        folder: () => folderId,
        async stop(core, meetingId) {
          if (!templateId) throw new Error("Missing template.");
          await core.setMeetingWriteupTemplate(meetingId, templateId);
          await core.stopMeeting(meetingId);
        },
      },
    );
    expect((await settledFill(core, meeting)).state).toBe("filled");
    await client.settled();
    const heading = translate(fixture.language, "meetings.fill.section.claims");
    const pointer = translate(fixture.language, "meetings.fill.reference.below", {
      topic: "Budget",
    });
    expect(outline(client).filter(Boolean)).toEqual([
      fixture.title,
      `«${price} »\uFFFC«${stop}»`,
      `«${pointer} »\uFFFC`,
      `## «${heading}»`,
      `- «${budget} »\uFFFC«${stop}»`,
      `- «${rollout} »\uFFFC«${stop}»`,
    ]);
    expect(mindCitations(client)).toHaveLength(4);
  },
);

test("a different template refills a saved Note, keeps an edited AI heading, and restores the previous fill with Undo", async () => {
  const model = fillingModel(
    (prompt) =>
      [
        fact("P1_F1", "Agreement", "The enterprise price is 45 dollars a seat. [^1]", {
          heading: prompt.includes("Selected review sections") ? "What we agreed" : "Account",
          sections: ["decisions"],
        }),
        overview("We reached an agreement about the enterprise plan. [^1]"),
      ].join("\n\n"),
    { 1: MY_LINES[0] },
  );
  const { core, meeting, client } = await recorded(model, null);
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();
  editMind(client, (blocks) =>
    blocks.map((block) =>
      block.type === "heading" && block.content?.[0]?.text === "Summary"
        ? { ...block, content: [{ type: "text", text: "My edited summary" }] }
        : block,
    ),
  );
  await client.settled();
  const previous = outline(client);
  expect(previous).toContain("## My edited summary");
  expect(previous).toContain("## «Decisions»");

  const choice = await core.createSkill({
    name: "review-account",
    description: "Selected review sections.",
    steps: "Selected review sections\n\n## Sections\n\n- What we agreed",
    meetingTemplate: true,
  });
  if (!choice.ok) throw new Error("Couldn't create the template.");
  await core.setMeetingWriteupTemplate(meeting.id, choice.skill.id);
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();
  expect(outline(client)).toContain("## My edited summary");
  expect(outline(client)).toContain("## «What we agreed»");
  expect(outline(client)).not.toContain("## «Decisions»");

  const undone = await core.undoMeetingFill(meeting.id);
  expect(undone.writeupTemplateId).toBeUndefined();
  expect(undone.fill?.state).toBe("filled");
  await client.settled();
  expect(outline(client)).toEqual(previous);
});

test("a blank Note is left alone when the template fills only the User's notes", async () => {
  const model = fillingModel(
    (prompt) =>
      [
        fact("P1_F1", "Price", "The enterprise price is 45 dollars a seat. [^1]", {
          lines: prompt.includes("L1: Price?") ? ["L1"] : [],
          sections: ["decisions"],
        }),
        overview("We reached an agreement about the enterprise plan. [^1]"),
      ].join("\n\n"),
    { 1: MY_LINES[0] },
  );
  let templateId: string | undefined;
  const { core, meeting, client } = await recorded(
    model,
    null,
    async (core) => {
      const template = await core.createSkill({
        name: "my-notes-only",
        description: "Fill notes typed in the Meeting.",
        steps: "Keep the user's words.",
        meetingTemplate: true,
      });
      if (!template.ok) throw new Error("Couldn't create the template.");
      templateId = template.skill.id;
      await core.setMeetingTemplateFillUncovered(templateId, false);
    },
    undefined,
    {
      async stop(core, meetingId) {
        if (!templateId) throw new Error("Missing template.");
        await core.setMeetingWriteupTemplate(meetingId, templateId);
        await core.stopMeeting(meetingId);
      },
    },
  );
  expect((await settledFill(core, meeting)).problem?.kind).toBe("empty");
  await client.settled();
  expect(readMind(client).textContent).toBe("");
  expect(model.doStreamCalls).toHaveLength(0);

  await core.setMeetingWriteupTemplate(meeting.id, null);
  expect((await settledFill(core, meeting)).state).toBe("filled");
  const undone = await core.undoMeetingFill(meeting.id);
  expect(undone.writeupTemplateId).toBe(templateId);
  expect(undone.fill?.problem?.kind).toBe("empty");

  await client.settled();
  writeMind(client, [note("Price?")]);
  await client.settled();
  await core.fillMeetingNotes(meeting.id);
  await waitFor(async () => expect((await fillOf(core, meeting.id))?.state).toBe("filled"));
  await client.settled();
  expect(mindCitations(client)).toHaveLength(1);
});

test("refill and its Undo preserve a generated paragraph the User excluded from context", async () => {
  const previousText = "The enterprise price is 45 dollars a seat.";
  const nextText = "Enterprise seats cost 45 dollars each.";
  const model = fillingModel(
    (prompt) =>
      [
        fact(
          "P1_F1",
          "Agreement",
          `${prompt.includes("Renewal account") ? nextText : previousText} [^1]`,
          {
            heading: "What we agreed",
            sections: ["decisions"],
          },
        ),
        overview("We reached an agreement about the enterprise plan. [^1]"),
      ].join("\n\n"),
    { 1: MY_LINES[0] },
  );
  const { core, meeting, client } = await recorded(model, null);
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();

  const exclude = (text: string) => {
    const inContext = (node: JSONContent): JSONContent => {
      if (
        node.type === "paragraph" &&
        node.content
          ?.map((run) => run.text ?? "")
          .join("")
          .includes(text)
      ) {
        return { ...node, attrs: { ...node.attrs, includeInContext: false } };
      }
      return node.content ? { ...node, content: node.content.map(inContext) } : node;
    };
    editMind(client, (nodes) => nodes.map(inContext));
  };
  const excluded = () => {
    const found: string[] = [];
    readMind(client).descendants((node) => {
      if (node.type.name === "paragraph" && node.attrs.includeInContext === false) {
        found.push(node.textContent.trim());
      }
    });
    return found;
  };

  exclude(previousText);
  await client.settled();
  expect(excluded()).toEqual([previousText]);

  const chosen = await core.createSkill({
    name: "renewal-account",
    description: "Renewal account and verified agreement.",
    steps: "Renewal account\n\n## Sections\n\n- What we agreed",
    meetingTemplate: true,
  });
  if (!chosen.ok) throw new Error("Couldn't create the template.");
  await core.setMeetingWriteupTemplate(meeting.id, chosen.skill.id);
  expect((await settledFill(core, meeting)).state).toBe("filled");
  await client.settled();
  expect(excluded()).toEqual([previousText]);

  exclude(nextText);
  await client.settled();
  await core.undoMeetingFill(meeting.id);
  await client.settled();
  expect(excluded()).toEqual([previousText, nextText]);
});
