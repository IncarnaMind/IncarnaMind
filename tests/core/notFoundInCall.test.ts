/** A sentence of a meeting's notes found nowhere says the call was searched too (#5036). */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  createSearchedTranscripts,
  type NoteTranscript,
} from "../../src/core/answers/checks/searchedTranscripts";
import type { ClaimCheckAttributes, OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim } from "../helpers/agents";
import {
  editNote,
  type MeetingCore,
  press,
  scriptedAi,
  stoppedOwnAiMeeting,
} from "../helpers/meetingOwnAi";

async function checksIn(core: MeetingCore, mindId: string): Promise<ClaimCheckAttributes[]> {
  const ends: OwnAiCheckEnd[] = [];
  const stop = core.on("agents.ownCheck", (each) => ends.push(each));
  try {
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(ends).toHaveLength(1));
  } finally {
    stop();
  }
  const checks: ClaimCheckAttributes[] = [];
  await editNote(core, mindId, (blocks) => {
    const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
      for (const child of parent.toArray()) {
        if (child instanceof Y.XmlElement) visit(child);
        else if (child instanceof Y.XmlText) {
          for (const { attributes } of child.toDelta() as {
            attributes?: Record<string, ClaimCheckAttributes>;
          }[]) {
            for (const [name, check] of Object.entries(attributes ?? {})) {
              if (name.startsWith("claimCheck")) checks.push(check);
            }
          }
        }
      }
    };
    visit(blocks);
  });
  return checks;
}

describe("a sentence of a meeting's notes that was found nowhere (#5036)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence the check found nowhere keeps that the Note's Transcript was searched for it, at the version searched (#5036); fails_when=its card names the Documents alone, as if the call hadn't been looked at
  test("keeps the Transcript that was searched for it", { timeout: 60_000 }, async () => {
    const ai = scriptedAi();
    const { core, meeting } = await stoppedOwnAiMeeting(ai.runner.adapter, [
      "The launch is on Friday.",
    ]);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Notes\n\n- The budget is 40,000 euros." }]),
      );
      await press(core, meeting.mindId);
      const checks = await checksIn(core, meeting.mindId);
      const documentId = (await core.listMeetings())[0]?.transcript?.documentId;
      expect(checks).toMatchObject([
        { state: "unsupported", evidence: null, unsupported: { word: "not-found" } },
      ]);
      expect(checks[0]?.versions).toEqual([{ documentId, contentHash: expect.any(String) }]);
      expect(await core.planMindCheck(meeting.mindId, "changed", false)).toMatchObject({
        kind: "unchanged",
      });
    } finally {
      core.close();
    }
  });

  // protects=a Transcript is named only where it was searched for the task and is still as it was then (#5036); fails_when=a sentence judged without a search, one of another Note, or one whose Transcript was out of the check's scope or changed during the search or since says the Transcript was searched
  test("names no Transcript that wasn't searched for it", () => {
    let hash = "v1";
    let recording = false;
    const now: Record<string, () => NoteTranscript[]> = {
      call: () => [{ documentId: "transcript", contentHash: hash, recording }],
      plain: () => [],
    };
    const held = createSearchedTranscripts((mindId) => now[mindId]?.() ?? []);
    const judged = [{ n: 1, verdict: "not-found" as const, evidence: [], explanation: null }];
    const named = (mindId: string, task: string) =>
      held.withSearched(mindId, task, judged)[0]?.transcripts;

    held.searching("call", "in-scope", new Set(["offer", "transcript"]))();
    held.searching("call", "out-of-scope", new Set(["offer"]))();
    held.searching("plain", "no-call", new Set(["offer"]))();
    held.searching("call", "never-given", new Set(["transcript"]));
    const slow = held.searching("call", "changed-meanwhile", new Set(["transcript"]));
    expect(named("call", "in-scope")).toEqual([{ documentId: "transcript", contentHash: "v1" }]);
    expect(named("call", "never-searched")).toBeUndefined();
    expect(named("call", "out-of-scope")).toBeUndefined();
    expect(named("plain", "no-call")).toBeUndefined();
    expect(named("call", "never-given")).toBeUndefined();
    hash = "v2";
    slow();
    expect(named("call", "in-scope")).toBeUndefined();
    expect(named("call", "changed-meanwhile")).toBeUndefined();
    recording = true;
    expect(named("call", "in-scope")).toEqual([{ documentId: "transcript", contentHash: "v1" }]);
  });
});
