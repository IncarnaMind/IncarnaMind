/**
 * Keep as my view pressed while its sentence is being checked (#5185): once the result is there
 * the sentence is kept, whichever AI checks it and however the check was started.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import { takeViewsBack, withViewsKept } from "../../src/core/answers/checks/landingKeep";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkWithParts, keepCheckAsView, pendingPart } from "../../src/shared/claimParts";
import { buildAgentShim } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import { rewriteChecks } from "../helpers/claimMarks";
import { createTempDataFolder } from "../helpers/core";
import type { MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import {
  type Agent,
  called,
  citeOf,
  gate,
  LOG,
  mindIdOf,
  runner,
  written,
} from "../helpers/ownRunShared";

const FERRY = "The ferry carries 412 passengers each day.";
const MARKET = "The market has 63 stalls on the quay.";
const LINES = [FERRY, MARKET];

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** Keep as my view on the sentence, as its card and the command write it. */
async function keep(client: MindClient, sentence: string) {
  rewriteChecks(client, (check) => (check.text === sentence ? keepCheckAsView(check) : check));
  await client.settled();
}

/** Each sentence that carries a check: "kept", or what the check found. */
async function checksIn(client: MindClient) {
  await client.settled();
  return Object.fromEntries(
    claimSpans(readMind(client), null).map(({ sentence, check }) => [
      sentence.text,
      check.kept ? "kept" : check.state,
    ]),
  );
}

const sentenceAt = (client: MindClient, sentence: string) => {
  const span = claimSpans(readMind(client), null).find((each) => each.sentence.text === sentence);
  const block = client.blocks
    .toArray()
    .find((each) => each.toString().includes(sentence.slice(0, 12)));
  const blockId = (block as { getAttribute(name: string): string } | undefined)?.getAttribute("id");
  if (!blockId) throw new Error(`No Block reads "${sentence}" (${span?.check.state}).`);
  return {
    from: { blockId, offset: 0 },
    to: { blockId, offset: sentence.length },
  };
};

/** The User's own AI reports every sentence it is given, after `pressed`, with `verdict`. */
async function reportsAll(
  agent: Agent,
  mindId: string,
  again: boolean,
  verdict: string,
  pressed?: () => Promise<void>,
) {
  let { given } = await called(agent, "check_mind_yourself", { mindId, ...(again && { again }) });
  await pressed?.();
  while (given.task && given.sentences?.length) {
    const reported = await called(agent, "report_check", {
      mindId,
      task: given.task,
      results: given.sentences.map(({ n }) => ({ n, verdict })),
    });
    expect(reported.refused, reported.text).toBe(false);
    given = reported.given;
  }
}

/** A Note its User's own AI checked once, none of its sentences found; each later check is `next`. */
async function checkedByOwnAi(lines = LINES) {
  let first = true;
  let next: (agent: Agent, mindId: string) => Promise<void> = async () => undefined;
  const run = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    if (first) await reportsAll(agent, mindId, false, "not found");
    else await next(agent, mindId);
    return { kind: "finished", reply: "" };
  });
  const it = await written(run.adapter, lines);
  const check = async () => {
    const ended = new Promise((resolve) => it.core.on("agents.ownCheck", resolve));
    await it.core.checkWithOwnAi(it.mindId);
    await ended;
  };
  await check();
  first = false;
  expect(await checksIn(it.client)).toEqual(
    Object.fromEntries(lines.map((line) => [line, "unsupported"])),
  );
  return {
    ...it,
    check,
    next: (act: typeof next) => {
      next = act;
    },
    checkOne: (sentence: string) =>
      it.core.checkSentences({
        requestId: randomUUID(),
        mindId: it.mindId,
        action: "check-against-documents",
        ...sentenceAt(it.client, sentence),
      }),
  };
}

describe("Keep as my view, pressed while the User's own AI checks the sentence", () => {
  // protects=#5185: a sentence kept while the Note is being checked again is kept once its result is there, and only that one; fails_when=the result takes the keep off, or another sentence is kept
  test("in a check of the whole Note", async () => {
    const it = await checkedByOwnAi();
    it.next((agent, mindId) =>
      reportsAll(agent, mindId, true, "not found", () => keep(it.client, FERRY)),
    );
    await it.check();
    expect(await checksIn(it.client)).toEqual({
      [FERRY]: "kept",
      [MARKET]: "unsupported",
    });
  }, 60_000);

  // protects=#5185: a sentence kept while it is being checked stays kept when the AI finds nothing in it to check; fails_when=its mark goes, and the keep with it
  test("which finds nothing to check in it", async () => {
    const it = await checkedByOwnAi();
    it.next((agent, mindId) =>
      reportsAll(agent, mindId, true, "nothing to check", () => keep(it.client, FERRY)),
    );
    await it.check();
    expect(await checksIn(it.client)).toEqual({ [FERRY]: "kept" });
  }, 60_000);

  // protects=#5185: Check again on a kept sentence takes the keep away, and one pressed while it runs stands; fails_when=the first keep outlives Check again, or the second goes when the result lands
  test("in a check of that sentence, which took an earlier keep away", async () => {
    const it = await checkedByOwnAi();
    await keep(it.client, FERRY);
    it.next((agent, mindId) => reportsAll(agent, mindId, false, "not found"));
    expect(await it.checkOne(FERRY)).toMatchObject({ kind: "checked", checked: 1 });
    expect((await checksIn(it.client))[FERRY]).toBe("unsupported");

    it.next((agent, mindId) =>
      reportsAll(agent, mindId, false, "not found", () => keep(it.client, FERRY)),
    );
    expect(await it.checkOne(FERRY)).toMatchObject({ kind: "checked", checked: 1 });
    expect((await checksIn(it.client))[FERRY]).toBe("kept");
  }, 60_000);

  // protects=#5185: Check again on a kept figure, which the User's own AI answers with a check of the whole Note, shows what it finds, and what else they keep stays kept; fails_when=the figure stays kept whatever the check finds, or the other keep goes
  test("in a check asked again for one figure", async () => {
    const it = await checkedByOwnAi();
    await keep(it.client, FERRY);
    await keep(it.client, MARKET);
    const figure = figuresInMind(it.client.blocks).find((each) => each.reading.chars === "412");
    if (!figure) throw new Error("The Note has no figure of the ferry's.");
    it.next((agent, mindId) => reportsAll(agent, mindId, true, "not found"));
    const ended = new Promise((resolve) => it.core.on("agents.ownCheck", resolve));
    await it.core.checkItem({
      item: { kind: "note", mindId: it.mindId },
      again: true,
      figureIds: [figure.id],
    });
    await ended;
    expect(await checksIn(it.client)).toEqual({ [FERRY]: "unsupported", [MARKET]: "kept" });
  }, 60_000);

  // protects=#5185: a check that ends with no result leaves the sentence kept if it was kept meanwhile; fails_when=the sentence reads Not checked
  test("in a check that ends without a result", async () => {
    const it = await checkedByOwnAi();
    it.next(() => keep(it.client, FERRY));
    await it.checkOne(FERRY);
    expect((await checksIn(it.client))[FERRY]).toBe("kept");
  }, 60_000);

  // protects=#5185: a kept sentence that a later check finds contradicted stays kept, and the check record says what that newest check found; fails_when=the record gives the earlier result, or leaves the sentence out
  test("whose newest finding is in the check record", async () => {
    const wrong = "Station 1 logged 99 high tides in March.";
    const it = await checkedByOwnAi([wrong]);
    await keep(it.client, wrong);
    it.next(async (agent, mindId) => {
      const { given } = await called(agent, "check_mind_yourself", { mindId, again: true });
      const cite = (given.passages ?? [])
        .map((each) => citeOf(each.text, LOG[0] ?? ""))
        .find(Boolean);
      const reported = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: [{ n: 1, verdict: "contradicted", cites: [cite], explanation: "It logged 11." }],
      });
      expect(reported.refused, reported.text).toBe(false);
    });
    await it.check();
    expect(await checksIn(it.client)).toEqual({ [wrong]: "kept" });
    const out = await createTempDataFolder();
    await it.core.setOutputLocation(out);
    const saved = await it.core.saveCheckRecord(it.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const record = readFileSync(join(out, saved.file.name.replace(/\.pdf$/, ".csv")), "utf8");
    expect(record).toContain("Contradicted, kept by the author");
    expect(record).toContain(LOG[0]);
  }, 60_000);

  // protects=#5185: a keep stands for the words it was pressed on; fails_when=a sentence edited after the keep still reads kept once its new words are checked
  test("does not stand for words written since", async () => {
    const it = await checkedByOwnAi();
    await keep(it.client, FERRY);
    const edited = FERRY.replace("412", "214");
    writeMind(it.client, [note(edited), note(MARKET)]);
    await it.client.settled();
    it.next((agent, mindId) => reportsAll(agent, mindId, true, "not found"));
    await it.check();
    expect(await checksIn(it.client)).toEqual({
      [edited]: "unsupported",
      [MARKET]: "unsupported",
    });
  }, 60_000);
});

// protects=#5185: a sentence kept while a model set up in the app checks it is kept once its result is there; fails_when=the result takes the keep off
test("Keep as my view, pressed while the app's own model checks the sentence", async () => {
  const reading = gate();
  const held = gate();
  const model = checkingModel({
    [FERRY]: {
      reply: {
        text: "Verdict: not found",
        pause: { after: 1, until: held.shut, reached: reading.open },
      },
    },
  });
  const { core, client, mind } = await setUpWithDocuments(model, [
    { name: "Harbour.md", contents: "The harbour has a lighthouse." },
  ]);
  writeMind(client, [note(FERRY)]);
  await client.settled();
  const checking = core.checkSentences({
    requestId: randomUUID(),
    mindId: mind.id,
    action: "check-against-documents",
    ...sentenceAt(client, FERRY),
  });
  await reading.shut;
  expect(await checksIn(client)).toEqual({ [FERRY]: "checking" });
  await keep(client, FERRY);
  held.open();
  await checking;
  expect((await checksIn(client))[FERRY]).toBe("kept");
});

// protects=#5185: figures kept while their sentence is checked are kept in a result for the whole sentence only when they were all kept; fails_when=a keep of one figure hides what the check found of the others
test("a keep of one figure doesn't hide a result on the whole sentence", async () => {
  const it = await checkedByOwnAi();
  const landed = claimSpans(readMind(it.client), null)[0]?.check;
  if (!landed) throw new Error("The Note holds no check.");
  const figures = (kept: readonly boolean[]) =>
    kept.map((each, at) => ({
      ...landed,
      id: `figure-${at}`,
      ...(each && { kept: true as const }),
    }));
  const onto = (kept: readonly boolean[]) =>
    withViewsKept({ ...landed, figures: figures(kept) as never }, landed).kept === true;
  expect([onto([true, true]), onto([true, false]), onto([false])]).toEqual([true, false, false]);
}, 60_000);

// protects=#5185: a sentence judged in parts, checked again for a figure of it, shows what those parts found; fails_when=a part, or the sentence, still reads as kept
test("taking a view back leaves what each part of the sentence found", async () => {
  const it = await checkedByOwnAi([FERRY]);
  const figures = figuresInMind(it.client.blocks).map((each) => each.id);
  rewriteChecks(it.client, (check) =>
    checkWithParts(check, [
      {
        ...pendingPart({ span: { start: 0, end: FERRY.length }, kind: "fact" }),
        verdict: "unsupported",
      },
    ]),
  );
  const found = await checksIn(it.client);
  expect(found).toEqual({ [FERRY]: "unsupported" });
  await keep(it.client, FERRY);
  expect(await checksIn(it.client)).toEqual({ [FERRY]: "kept" });
  it.client.doc.transact(() => takeViewsBack(it.client.blocks, figures));
  expect(await checksIn(it.client)).toEqual(found);
  expect(JSON.stringify(claimSpans(readMind(it.client), null)[0]?.check)).not.toContain('"kept"');
}, 60_000);
