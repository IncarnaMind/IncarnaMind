/**
 * Copies of the same words in one paragraph of a long Note checked on the User's own Claude Code
 * (#3946): a copy's identity counts the copies before it, so deleting or adding one mid-check gives
 * another copy a judged copy's place; each copy still ends with its own result.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { buildAgentShim } from "../helpers/agents";
import type { MindClient } from "../helpers/mindClient";
import { noteCheckView } from "../helpers/noteCheckView";
import {
  called,
  type Given,
  judging,
  LOG,
  mindIdOf,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

const COPY = LOG[0] ?? "";
const REST = LOG.slice(1, 5);

const textOf = (client: MindClient, at: number) => {
  const paragraph = client.blocks.get(at);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("The paragraph has no text.");
  return text;
};

/**
 * A Note of `lines` whose check's first run reports its first draw but for the numbers in `held`,
 * lets `edit` change the Note as the User would, then judges what it is given until none is left,
 * as any further run does.
 */
async function editedMidCheck(
  lines: readonly string[],
  held: readonly number[],
  edit: (text: Y.XmlText) => void,
) {
  const log = { drawn: [] as string[][], bytes: [] as number[] };
  let first: Given = {};
  let editing = async () => undefined;
  const run = runner(async (agent, request) => {
    if (request !== run.runs[0]) return judging(log)(agent, request);
    const mindId = mindIdOf(request);
    first = (await called(agent, "check_mind_yourself", { mindId })).given;
    const results = supportedFrom(first).filter((each) => !held.includes(each.n));
    await called(agent, "report_check", { mindId, task: first.task, results });
    await editing();
    return judging(log)(agent, request);
  });
  const note = await written(run.adapter, lines);
  editing = async () => {
    note.client.doc.transact(() => edit(textOf(note.client, 0)));
    await note.client.settled();
  };
  await note.core.checkWithOwnAi(note.mindId);
  expect((await note.ended())[0]?.outcome).toBe("landed");
  const view = await noteCheckView(note.core, note.mindId);
  return {
    runs: run.runs.length,
    first: (first.sentences ?? []).map((each) => each.text),
    drawnAfter: log.drawn.flat(),
    marks: await note.marks(),
    button: view.button,
  };
}

describe("copies of the same words in a long Note's check on the User's own Claude Code (#3946)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=deleting a judged copy of a sentence before its other copy is judged leaves that copy to be judged, not counted as judged; fails_when=the copy left takes the deleted copy's place, is never drawn again, and ends with no result
  it("judges the copy left when a judged copy before it is deleted", async () => {
    const after = await editedMidCheck([`${COPY} ${COPY}`, ...REST], [2], (text) =>
      text.delete(0, COPY.length + 1),
    );
    expect(after.first).toEqual([COPY, COPY, REST[0]]);
    expect(after.drawnAfter).toContain(COPY);
    expect(after.marks).toEqual([COPY, ...REST].map((line) => [line, "supported"]));
    expect(after.button).toMatchObject({ kind: "checked" });
  });

  // protects=deleting the unjudged copy after a judged copy before it leaves the judged one as it is, drawn no more; fails_when=the judged copy is drawn again or loses its result
  it("keeps the judged copy when the copy after it is deleted", async () => {
    const after = await editedMidCheck([`${COPY} ${COPY}`, ...REST], [2], (text) =>
      text.delete(COPY.length, COPY.length + 1),
    );
    expect(after.first).toEqual([COPY, COPY, REST[0]]);
    expect(after.drawnAfter).not.toContain(COPY);
    expect(after.marks).toEqual([COPY, ...REST].map((line) => [line, "supported"]));
    expect(after.button).toMatchObject({ kind: "checked" });
  });

  // protects=a copy added before a judged sentence of the same words is judged in its own right; fails_when=the added copy takes the judged one's place, is never drawn, and ends with no result
  it("judges a copy added before a judged one", async () => {
    const after = await editedMidCheck([COPY, ...REST], [], (text) => text.insert(0, `${COPY} `));
    expect(after.first).toEqual([COPY, ...REST.slice(0, 2)]);
    expect(after.drawnAfter).toContain(COPY);
    expect(after.marks).toEqual([COPY, COPY, ...REST].map((line) => [line, "supported"]));
    expect(after.button).toMatchObject({ kind: "checked" });
  });
});
