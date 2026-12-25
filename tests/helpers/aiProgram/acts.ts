/** The four things a User waits for from their own AI, as a program that behaves does them (#5179). */
import { supportedFrom } from "../ownRunShared";
import type { Act } from "./talk";

export const WORKS = ["question", "writing", "note check", "file check"] as const;
export type Work = (typeof WORKS)[number];

/** A word of the User's that no log may hold. */
export const SECRET = "Quillfeather";
export const LOG = Array.from(
  { length: 6 },
  (_, at) => `${SECRET} station ${at + 1} logged ${at + 11} high tides in March.`,
);
export const NEW_LINE = `${SECRET} station 2 logged a dozen tides in March, written anew.`;
export const REPLY = "Station 1 logged 11 high tides — 十一次。";

/** What one check's program said, over all its runs. */
export class Said {
  /** It has read the Note it is to change. */
  read = false;
  reports = 0;
  refusals = 0;
  /** The sentences it reported as supported, with a Citation. */
  readonly supported = new Set<string>();
  /** Those whose result IncarnaMind took. */
  readonly taken = new Set<string>();
}

const mindIdIn = (prompt: string) => prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";

const question = (): Act => async (talk) => {
  await talk.think();
  await talk.call("read_mind", { mindId: mindIdIn(talk.prompt), named: true });
  await talk.ask("ls");
  await talk.say(REPLY);
  await talk.end();
};

const writing =
  (said: Said): Act =>
  async (talk) => {
    const mindId = mindIdIn(talk.prompt);
    const { given } = await talk.call("read_mind", { mindId, named: true });
    said.read = true;
    const second = String(given.markdown ?? "")
      .split("\n")
      .find((line) => line.includes("station 2"));
    const paragraph = second?.match(/¶\d+/)?.[0] ?? "¶2";
    await talk.call("propose_changes", {
      mindId,
      version: given.version,
      changes: [{ paragraph, text: NEW_LINE }],
    });
    await talk.say(REPLY);
    await talk.end();
  };

const check =
  (said: Said): Act =>
  async (talk) => {
    const mindId = mindIdIn(talk.prompt);
    let { given } = await talk.call("check_mind_yourself", { mindId });
    while ((given.sentences ?? []).length > 0 && given.task) {
      // The first two alone, so the check has results in hand when it breaks, and one left over.
      const results = supportedFrom(given).slice(0, said.reports++ === 0 ? 2 : undefined);
      const texts = new Map(
        (given.sentences as { n: number; text: string }[]).map(({ n, text }) => [n, text]),
      );
      const got = await talk.call(
        "report_check",
        { mindId, task: given.task, results },
        ({ results: sent }) => {
          for (const { n, verdict } of Array.isArray(sent) ? (sent as typeof results) : [])
            if (verdict === "supported") said.supported.add(texts.get(n) ?? "");
        },
      );
      if (!got.refused) for (const { n } of results) said.taken.add(texts.get(n) ?? "");
      if (got.refused && ++said.refusals > 3) break;
      given = got.refused ? (await talk.call("check_mind_yourself", { mindId })).given : got.given;
    }
    await talk.say("Checked.");
    await talk.end();
  };

export const ACTS: Record<Work, (said: Said) => Act> = {
  question,
  writing,
  "note check": check,
  "file check": check,
};
