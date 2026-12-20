/**
 * A model the lists beside the catalog don't name, and a listed one in a flow they don't admit it
 * to, is sent what main sends it, word for word (#489): a check whose record is fixed before the
 * model writes on, and Claude Haiku 5.5's in a Meeting's notes. Each with its system prompt,
 * messages, Tool definitions and Tool results, against the requests recorded on main: so its Runs
 * also end where main's do. A change meant for every model, a prompt's or a Tool description's,
 * records them again in the same pull request:
 * `npx vitest run tests/core/unlistedRequests.test.ts -u`.
 */
import { describe, expect, test, vi } from "vitest";
import { DRAFT_INSTRUCTIONS } from "../../src/core/skills/draft";
import { setUpWithDocuments, shownPassages, transcriptCitations } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { type ModelCall, type ScriptedReply, scriptedModel } from "../helpers/models";
import { normalised, requestsSent, withHaiku } from "../helpers/sentRequests";
import { transcribingCore } from "../helpers/transcription";

const SPRING = "Spring tides happen just after a new moon or a full moon.";
const NEAP = "Neap tides happen at the quarter moons.";
const TIDES = { name: "Tides.md", contents: ["# Tides", "", SPRING, "", NEAP].join("\n") };

/**
 * Writes `first` beside a record whose quote the Passage doesn't hold, fixes the record in a call
 * of its own, then writes `then`.
 */
const fixingModel = (first: string, then: string) =>
  scriptedModel(
    (call: ModelCall): ScriptedReply => {
      const searched = call.results.find((result) => result.tool === "search_documents");
      if (!searched) return { calls: [{ tool: "search_documents", input: { query: "tides" } }] };
      const passage = shownPassages(searched.text).find((each) => each.text.includes(SPRING))?.id;
      const cite = (quote: string) => ({
        tool: "cite",
        input: { citations: [{ marker: 1, passage, quote }] },
      });
      const cites = call.results.filter((result) => result.tool === "cite").length;
      if (cites === 0) return { text: first, calls: [cite("Spring tides happen every week.")] };
      return cites === 1 ? { calls: [cite(SPRING)] } : { text: then };
    },
    { judgesItsAnswers: true },
  );

const PRICE = "We agreed the enterprise price is 45 dollars a seat";

/** A Meeting's notes, one line under one heading, filled in by Claude Haiku 5.5 after Stop: every request it made. */
async function notesFilled() {
  const model = scriptedModel(
    (call): ScriptedReply => {
      if (!call.prompt.includes("Fill them in from the transcript")) return { text: "OK" };
      const transcript = /<live-transcript>\n([\s\S]*?)\n<\/live-transcript>/.exec(call.prompt);
      const citations = transcriptCitations(call, shownPassages(transcript?.[1] ?? ""), {
        1: PRICE,
      });
      if (citations) return citations;
      return {
        text: [
          "HEADINGS: H1=NONE",
          "### FACT P1_F1",
          "```json",
          '{"topic":"pricing","citations":[1],"lines":["L1"],"sections":[],"claim":false,"supersedes":[]}',
          "```",
          "The enterprise price is 45 dollars a seat [^1].",
          "### END P1_F1",
          "### OVERVIEW",
          "```json",
          '{"citations":[1]}',
          "```",
          "The call discussed enterprise pricing [^1].",
          "### END OVERVIEW",
        ].join("\n"),
      };
    },
    { judgesItsAnswers: true },
  );
  const { core, record } = await transcribingCore(await createTempDataFolder(), {
    model,
    engine: {
      lines: [PRICE, "Dana will send the contract by Friday"],
      theirLines: ["The budget is approved for this year"],
    },
  });
  await withHaiku(core);
  const meeting = await core.createMeeting();
  const client = await connectToMind(core, meeting.mindId);
  writeMind(client, [heading(2, "Pricing"), note("price")]);
  await client.settled();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  record(12_000);
  const now = async () => (await core.listMeetings()).find((each) => each.id === meeting.id);
  await vi.waitFor(async () => expect((await now())?.transcript?.lines ?? 0).toBeGreaterThan(2));
  await core.stopMeeting(meeting.id);
  await vi.waitFor(async () => expect((await now())?.fill?.state).toBe("filled"), {
    timeout: 20_000,
  });
  core.close();
  return requestsSent(model);
}

/**
 * What the interface calls a Note was once a Mind in what the model reads (#2312); the Chinese
 * text wrote it in Latin letters too, as in “已在新的 Mind 中整理好总结”.
 */
const OLD_WORDS = ["Mind", "Minds"] as const;

/** Each old word a text says as a word of its own, with the words round it: “IncarnaMind” and create_mind say none. */
const oldWordsIn = (text: string): string[] =>
  OLD_WORDS.flatMap((word) =>
    [...text.matchAll(new RegExp(`\\b${word}\\b`, "g"))].map(
      ({ index = 0 }) => `…${text.slice(Math.max(0, index - 40), index + word.length + 40)}…`,
    ),
  );

/** What a model reads of a request: its system prompt and messages, its Tools, the schema its reply follows, and its provider's options. */
const READ_PARTS = ["prompt", "tools", "responseFormat", "providerOptions"];

/** Every string in a value, decoded, with where it sits: "generate 0 › prompt › 0 › content". */
function stringsIn(value: unknown, place: string): { place: string; text: string }[] {
  if (typeof value === "string") return [{ place, text: value }];
  if (Array.isArray(value)) {
    return value.flatMap((each, index) => stringsIn(each, `${place} › ${index}`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, each]) => stringsIn(each, `${place} › ${key}`));
  }
  return [];
}

interface Sent {
  doStreamCalls: readonly object[];
  doGenerateCalls: readonly object[];
}

/** Every string a model was sent, streamed or not, by the request and the part it sits in. */
const stringsSent = (model: Sent) =>
  [
    ...model.doStreamCalls.map((call, index) => ({ call, name: `stream ${index}` })),
    ...model.doGenerateCalls.map((call, index) => ({ call, name: `generate ${index}` })),
  ].flatMap(({ call, name }) =>
    Object.entries(call)
      .filter(([part]) => READ_PARTS.includes(part))
      .flatMap(([part, value]) => stringsIn(value, `${name} › ${part}`)),
  );

/** Each old word a model was sent, as "where it sits: …the words round it…". */
const oldWordsSent = (model: Sent) =>
  stringsSent(model).flatMap(({ place, text }) =>
    oldWordsIn(text).map((said) => `${place}: ${said}`),
  );

describe("A model no list names, or one in a flow no list admits it to", {
  timeout: 60_000,
}, () => {
  test("is sent main's requests, word for word, for checks, as is Claude Haiku 5.5 for a Meeting's notes", async () => {
    const checked = fixingModel(
      "Tides says spring tides follow new and full moons [^1].",
      "Verdict: supported\nExplanation: The Document says so. [^1]\nEvidence: [1]",
    );
    const checking = await setUpWithDocuments(checked, [TIDES]);
    expect(
      await checking.core.checkClaim({ claim: "Spring tides come at new and full moon." }),
    ).toMatchObject({ verdict: "supported" });

    await expect(
      normalised({
        checkFixedThenVerdict: requestsSent(checked),
        haikuMeetingNotes: await notesFilled(),
      }),
    ).toMatchFileSnapshot("../fixtures/answers/unlisted-requests.json.snap");
  });

  test("the scan finds an old word anywhere a model reads it, a line's first word too, and says where", () => {
    const sent = {
      doStreamCalls: [
        {
          prompt: [{ role: "system", content: "Examples:\nMind here means a Note." }],
          tools: [
            { type: "function", name: "create_mind", description: "Makes a Note.\n\tMinds too." },
          ],
        },
      ],
      doGenerateCalls: [
        {
          prompt: [{ role: "system", content: "IncarnaMind calls create_mind for a Note." }],
          responseFormat: {
            type: "json",
            schema: { properties: { about: { description: "Mind when it is one" } } },
          },
        },
      ],
    };

    expect(oldWordsSent(sent)).toEqual([
      "stream 0 › prompt › 0 › content: …Examples:\nMind here means a Note.…",
      "stream 0 › tools › 0 › description: …Makes a Note.\n\tMinds too.…",
      "generate 0 › responseFormat › schema › properties › about › description: …Mind when it is one…",
    ]);
  });

  test.each(["en", "zh-CN"] as const)(
    "a check request and the draft instructions say Note, never Mind (%s)",
    async (language) => {
      const checked = fixingModel(
        "Tides says spring tides follow new and full moons [^1].",
        "Verdict: supported\nExplanation: The Document says so. [^1]\nEvidence: [1]",
      );
      const checking = await setUpWithDocuments(checked, [TIDES]);
      await checking.core.updateSettings({ user: { language } });
      expect(
        await checking.core.checkClaim({ claim: "Spring tides come at new and full moon." }),
      ).toMatchObject({ verdict: "supported" });

      expect(oldWordsSent(checked)).toEqual([]);
      expect(oldWordsIn(DRAFT_INSTRUCTIONS)).toEqual([]);
    },
  );
});
