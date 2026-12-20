/**
 * What help during a call and a call's notes send the model, word for word (#4689): every request
 * of a button, of a question typed in the call's panel and of the notes filled in after Stop, each
 * with its system prompt, messages, Tool definitions and Tool results, against the requests
 * recorded on main. A change that means to alter what they send records them again in the same
 * pull request: `npx vitest run tests/core/callRequests.test.ts -u`.
 */
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import type { ConversationAskResult, Core, Meeting, MeetingHelpKind } from "../../src/core";
import {
  answerEnded,
  answerJudged,
  shownPassages,
  transcriptCitations,
} from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { type ModelCall, type ScriptedReply, scriptedModel } from "../helpers/models";
import { normalised, requestsSent, withHaiku } from "../helpers/sentRequests";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;
const PRICE = "Enterprise plan: $45 per seat a month, single sign-on included.";
const LAUNCH = "The launch moves to the eighteenth of November.";

const block = (text: string, tag: string) =>
  new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? "";

/** A call's notes, one fact under its first heading and an overview, citing the launch line. */
function notesReply(call: ModelCall): ScriptedReply {
  const citations = transcriptCitations(
    call,
    shownPassages(block(call.prompt, "live-transcript")),
    {
      1: LAUNCH,
    },
  );
  if (citations) return citations;
  return {
    text: [
      "HEADINGS: H1=NONE",
      "### FACT P1_F1",
      "```json",
      '{"topic":"launch","citations":[1],"lines":["L1"],"sections":[],"claim":false,"supersedes":[]}',
      "```",
      "The launch moves to the eighteenth of November [^1].",
      "### END P1_F1",
      "### OVERVIEW",
      "```json",
      '{"citations":[1]}',
      "```",
      "The call set the launch date [^1].",
      "### END OVERVIEW",
    ].join("\n"),
  };
}

/**
 * A model that helps in a call as a careful one does: it cites the first Passage found ahead in
 * the User's Documents, or else the launch line of the call, then writes two options to say; and
 * it fills a call's notes in.
 */
const callModel = () =>
  scriptedModel(
    (call): ScriptedReply => {
      if (call.prompt.includes("Fill them in from the transcript")) return notesReply(call);
      const cited = call.results.some((result) => result.tool === "cite");
      const [found] = shownPassages(block(call.prompt, "found-in-documents"));
      const heard = shownPassages(block(call.prompt, "live-transcript")).find((passage) =>
        passage.text.includes(LAUNCH),
      );
      const source = found
        ? { passage: found.id, quote: PRICE }
        : heard && { passage: heard.id, quote: LAUNCH };
      if (source && !cited) {
        return { calls: [{ tool: "cite", input: { citations: [{ marker: 1, ...source }] } }] };
      }
      if (found) {
        return {
          text: "★ Yes, Enterprise is $45 a seat [^1]\n→ answers at once\n\nI'll send the price sheet\n→ buys time",
        };
      }
      return {
        text: source
          ? "★ The launch is the eighteenth of November [^1]\n→ settles the date\n\nShall I confirm it in writing?\n→ keeps it moving"
          : "★ Let me confirm by Friday\n→ keeps it moving\n\nWhat matters most to you?\n→ learns their priority",
      };
    },
    { judgesItsAnswers: true },
  );

async function addPriceSheet(core: Core) {
  const added = await core.addDocuments([
    await writeSourceFile(
      await createSourceFolder(),
      "Price sheet.txt",
      `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\n${LAUNCH}`,
    ),
  ]);
  await waitForProcessing(
    core,
    added.documents.map((document) => document.id),
  );
}

/**
 * A call with both sides heard, on a local model or, with `hosted`, on Claude Haiku 5.5; `before`
 * runs first, and with `said`, nine seconds of it are spoken: four lines from each side.
 */
async function inCall({
  before,
  said = true,
  hosted = false,
}: {
  before?: (core: Core) => Promise<void>;
  said?: boolean;
  hosted?: boolean;
} = {}) {
  const model = callModel();
  const { core, record } = await transcribingCore(await createTempDataFolder(), { model });
  if (hosted) await withHaiku(core);
  else await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  await before?.(core);
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  if (said) {
    record(9 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 8);
  } else {
    await until(core, meeting.id, (transcript) => transcript.state === "live");
  }
  return { core, meeting, model, record };
}

/** Every request so far that isn't streamed: what each sent the model to read and how. */
const requestsGenerated = (model: MockLanguageModelV4, from = 0) =>
  model.doGenerateCalls
    .slice(from)
    .map(({ prompt, tools, toolChoice, temperature, responseFormat, providerOptions }) => ({
      prompt,
      tools,
      toolChoice,
      temperature,
      responseFormat,
      providerOptions,
    }));

/** Records what each step of a call sent the model, a step ending once its Answer is judged. */
function recorder(core: Core, model: MockLanguageModelV4) {
  const steps: Record<string, unknown> = {};
  let streamed = 0;
  let generated = 0;
  const keep = (name: string) => {
    steps[name] = {
      streamed: requestsSent(model, streamed),
      generated: requestsGenerated(model, generated),
    };
    streamed = model.doStreamCalls.length;
    generated = model.doGenerateCalls.length;
  };
  const answered = async (name: string, result: ConversationAskResult) => {
    if (!result.asked) throw new Error(`Not asked: ${JSON.stringify(result)}`);
    expect((await answerEnded(core, result.answerId)).event).toBe("finished");
    await answerJudged(core, result.conversation.id, result.answerId);
    keep(name);
  };
  return {
    steps,
    keep,
    /** Closes the core: a request no step recorded would be one that came late, in a run but not the next. */
    close: () => {
      expect([model.doStreamCalls.length, model.doGenerateCalls.length]).toEqual([
        streamed,
        generated,
      ]);
      core.close();
    },
    press: async (meeting: Meeting, kind: MeetingHelpKind) =>
      answered(`button ${kind}`, await core.askMeetingHelp({ meetingId: meeting.id, kind })),
    type: async (meeting: Meeting, text: string) =>
      answered(`typed: ${text}`, await core.askMeetingQuestion({ meetingId: meeting.id, text })),
  };
}

describe("Help during a call and a call's notes", { timeout: 120_000 }, () => {
  test("send main's requests, word for word", async () => {
    const withDocument = await inCall({ before: addPriceSheet });
    const found = recorder(withDocument.core, withDocument.model);
    for (const kind of ["say", "want", "sum", "check"] as const) {
      await found.press(withDocument.meeting, kind);
    }
    await found.type(withDocument.meeting, "What did they say about the launch date?");
    await found.type(withDocument.meeting, "And what is the Enterprise price?");
    found.close();

    const sales = await inCall({ before: addPriceSheet });
    await sales.core.setMeetingTemplate({ meetingId: sales.meeting.id, template: "sales" });
    const selling = recorder(sales.core, sales.model);
    await selling.press(sales.meeting, "objection");
    await selling.press(sales.meeting, "facts");
    selling.close();

    const quiet = await inCall({ said: false });
    const unsaid = recorder(quiet.core, quiet.model);
    await unsaid.press(quiet.meeting, "say");
    await unsaid.type(quiet.meeting, "Recap");
    unsaid.close();

    const chinese = await inCall({
      before: (core) => core.updateSettings({ user: { language: "zh-CN" } }).then(() => undefined),
    });
    const inChinese = recorder(chinese.core, chinese.model);
    await inChinese.press(chinese.meeting, "say");
    await inChinese.type(chinese.meeting, "他们说上线日期是哪天？");
    inChinese.close();

    const haiku = await inCall({ before: addPriceSheet, hosted: true });
    const onHaiku = recorder(haiku.core, haiku.model);
    await onHaiku.press(haiku.meeting, "say");
    await onHaiku.type(haiku.meeting, "What did they say about the launch date?");
    onHaiku.close();

    const noted = await inCall({ said: false, hosted: true });
    const client = await connectToMind(noted.core, noted.meeting.mindId);
    writeMind(client, [heading(2, "Launch"), note("date"), heading(2, "Next steps")]);
    await client.settled();
    noted.record(12 * SECOND);
    await until(noted.core, noted.meeting.id, (transcript) => transcript.lines > 2);
    const notes = recorder(noted.core, noted.model);
    await noted.core.stopMeeting(noted.meeting.id);
    const now = async () =>
      (await noted.core.listMeetings()).find((each) => each.id === noted.meeting.id);
    await vi.waitFor(async () => expect((await now())?.fill?.state).toBe("filled"), {
      timeout: 20_000,
    });
    notes.keep("notes after Stop");
    notes.close();

    await expect(
      normalised({
        withADocumentThatMatches: found.steps,
        salesTemplate: selling.steps,
        beforeAnythingIsSaid: unsaid.steps,
        inChinese: inChinese.steps,
        onClaudeHaiku: onHaiku.steps,
        notes: notes.steps,
      }),
    ).toMatchFileSnapshot("../fixtures/answers/call-requests.json.snap");
  });
});
