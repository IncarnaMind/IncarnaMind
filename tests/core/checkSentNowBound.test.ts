/**
 * A Check sent with Send now into a running conversation keeps under what its program takes whole,
 * as a first request does (#4341): its check data goes only while the request fits, and otherwise
 * the program reads the Note through its Tools.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiPrompt } from "../../src/core/adapters";
import { buildAgentShim } from "../helpers/agents";
import {
  type Agent,
  gate,
  makeRunner,
  offerInPrompt,
  type RunRequest,
  reportSupported,
  sentQueue,
  setup,
  startedIn,
  structured,
} from "../helpers/checkInConversation";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { fileCitation, filesFolderOf } from "../helpers/conversationFilesOn";

const limits = vi.hoisted(() => new Map<string, number>());

// A limit set here stands in for the program's own, so the request can sit either side of it.
vi.mock("../../src/core/agents/hostResultLimits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/agents/hostResultLimits")>();
  return {
    ...actual,
    requestBytesFor: (client: string | null | undefined) =>
      limits.get(client ?? "") ?? actual.requestBytesFor(client),
  };
});

const SECONDS = { timeout: 30_000 };
const CHECK_DATA = /<preloaded-check-data>\n[\s\S]*?\n<\/preloaded-check-data>/;
const utf8 = new TextEncoder();
const bytes = (text: string) => utf8.encode(text).length;
const textOf = (prompt: OwnAiPrompt) => (typeof prompt === "function" ? prompt() : prompt);

/**
 * Checks the Note as a program given no check data does: each page drawn, each sentence found in
 * the conversation's files when `folder` holds them (#4392) or else searched, then reported.
 */
async function checkByTools(agent: Agent, mindId: string, folder: string | null): Promise<number> {
  let draws = 0;
  const draw = async (task: string | undefined) => {
    draws += 1;
    return structured<{ task: string; sentences: { n: number; text: string }[]; more?: string }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId, ...(task && { task }) },
      }),
    );
  };
  let { page } = await drawPastRuleParts(draw);
  while (page.sentences.length > 0) {
    const results = [];
    for (const sentence of page.sentences) {
      if (folder) {
        const cite = await fileCitation(folder, sentence.text);
        if (!cite) throw new Error(`No laid-out file holds “${sentence.text}”.`);
        results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
        continue;
      }
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: sentence.text } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: passages.map(({ passageId }) => ({ passageId, quote: sentence.text })),
          },
        }),
      );
      results.push({ n: sentence.n, verdict: "supported", cites: [citations[0]?.cite ?? ""] });
    }
    const next = structured<{ task?: string; sentences?: { n: number; text: string }[] }>(
      await agent.callTool({
        name: "report_check",
        arguments: { mindId, task: page.task, results },
      }),
    );
    page = { ...page, task: next.task ?? "", sentences: next.sentences ?? [] };
  }
  return draws;
}

/**
 * A typed request running, then the Note's Check sent into it with Send now: the program takes the
 * Check and checks with the check data it was given, or through its Tools when it was given none.
 */
async function sendNowCheck(most: number | undefined, files: boolean) {
  if (most === undefined) limits.delete("antigravity");
  else limits.set("antigravity", most);
  const sent: string[] = [];
  let toolDraws = 0;
  const note = { mindId: "" };
  const run = makeRunner(async (agent, request: RunRequest) => {
    const next = await sentQueue(request).next();
    const text = textOf(next.prompt);
    sent.push(text);
    request.progress?.({ kind: "taken", id: next.id });
    const offer = offerInPrompt(text);
    if (offer) await reportSupported(agent, offer, request);
    else toolDraws = await checkByTools(agent, note.mindId, filesFolderOf(request));
    return { kind: "finished", reply: "Both sentences are backed." };
  });
  const core = await setup(run.adapter, { files });
  note.mindId = core.mindId;
  expect(
    (await core.core.askInNote({ mindId: core.mindId, words: "Summarise this note." })).kind,
  ).toBe("started");
  await expect.poll(() => run.runs.length, SECONDS).toBe(1);
  const started = startedIn(await core.press());
  await core.core.sendNowInNote(started.conversationId, started.turnId);
  await expect.poll(() => core.ends.length, SECONDS).toBe(1);
  const preloadRows = async () =>
    (await core.core.listAgentActivity(started.pairing.id)).filter(
      (row) => row.tool === "check_mind_yourself",
    ).length - toolDraws;
  return { ...core, sent, preloadRows };
}

/** The Send now request's size with its check data, and the size of that data, on no limit. */
async function measured(files: boolean) {
  const { sent } = await sendNowCheck(undefined, files);
  const text = sent[0] ?? "";
  const data = text.match(CHECK_DATA)?.[0] ?? "";
  expect(data).not.toBe("");
  return { whole: bytes(text), data: bytes(data) };
}

describe("a Check sent with Send now, under what its program takes whole (#4341)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Check sent with Send now into a running conversation on a program whose request bound its check data would pass goes without it, under the bound, and still lands its marks through check_mind_yourself, with no record of check data that never went (#4341); fails_when=the Send now request carries check data past what the program takes whole, or the Check can't finish by the tool path
  it.each([false, true])(
    "sends a Check with Send now without its check data when that would pass the limit, conversation files %s",
    async (files) => {
      const size = await measured(files);
      const most = size.whole - Math.floor(size.data / 2);
      try {
        const { mindId, sent, ends, states, preloadRows } = await sendNowCheck(most, files);
        const text = sent[0] ?? "";
        expect(offerInPrompt(text)).toBeNull();
        expect(bytes(text)).toBeLessThan(most);
        expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
        expect(await states()).toEqual(["checked 2/2"]);
        expect(await preloadRows()).toBe(0);
      } finally {
        limits.clear();
      }
    },
    180_000,
  );

  // protects=a Check sent with Send now whose check data fits the program's request bound still carries it and lands 2/2 (#4341, #4343); fails_when=the bound leaves out check data that fits
  it.each([false, true])(
    "still sends the check data with Send now when the request fits the limit, conversation files %s",
    async (files) => {
      const size = await measured(files);
      const most = size.whole + Math.floor(size.data / 2);
      try {
        const { mindId, sent, ends, states, preloadRows } = await sendNowCheck(most, files);
        const text = sent[0] ?? "";
        expect(offerInPrompt(text)?.sentences).toHaveLength(2);
        expect(bytes(text)).toBeLessThan(most);
        expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
        expect(await states()).toEqual(["checked 2/2"]);
        expect(await preloadRows()).toBe(1);
      } finally {
        limits.clear();
      }
    },
    180_000,
  );

  // protects=Stop after Send now takes back a Check whose request goes without its check data because of the program's bound, before the program takes it, and the typed request goes on (#4341, #4343); fails_when=Stop does nothing for such a request, or the queued request carries check data past the bound
  it("takes back with Stop a Check sent with Send now that goes without its check data", async () => {
    const size = await measured(false);
    const most = size.whole - Math.floor(size.data / 2);
    limits.set("antigravity", most);
    try {
      const typed = gate();
      let queue: ReturnType<typeof sentQueue> | undefined;
      const run = makeRunner(async (_agent, request) => {
        queue = sentQueue(request);
        await typed.opened;
        return { kind: "finished", reply: "A summary." };
      });
      const { core, mindId, ends, press, states } = await setup(run.adapter);

      const first = await core.askInNote({ mindId, words: "Summarise this note." });
      if (first.kind !== "started") throw new Error("The typed request did not start.");
      await expect.poll(() => run.runs.length, SECONDS).toBe(1);
      const { conversationId, turnId } = startedIn(await press());
      await core.sendNowInNote(conversationId, turnId);
      await expect.poll(() => queue?.queued.length, SECONDS).toBe(1);
      const waiting = textOf(queue?.queued[0]?.prompt ?? "");
      expect(offerInPrompt(waiting)).toBeNull();
      expect(bytes(waiting)).toBeLessThan(most);

      await core.stopItemCheck({ kind: "note", mindId });
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
      expect(queue?.queued).toEqual([]);
      expect((await states())[0]).not.toMatch(/^checking/);

      typed.open();
      await expect
        .poll(
          async () =>
            (await core.noteTurnsForMind(mindId)).find((each) => each.id === first.turnId)?.outcome,
          SECONDS,
        )
        .toBe("landed");
      expect((await core.noteTurnsForMind(mindId)).some((each) => each.id === turnId)).toBe(false);
      expect(run.runs).toHaveLength(1);
    } finally {
      limits.clear();
    }
  }, 180_000);
});
