/**
 * The core interface outside agents use (#351), on its own: how `ask` says
 * why IncarnaMind's Answer wasn't written. Local mode can come on between
 * the pairing's check and the chat model's, and then `ask` is paused like
 * every Tool, never "no chat model".
 */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentAccessDeps,
  type AgentPartResult,
  AgentRefusedError,
  lentExamples,
  MAX_CHECKED_CLAIMS,
  MAX_CHECKS_AN_HOUR,
} from "../../src/core/agents/access";
import {
  CHECK_RUN_TOOLS,
  CONVERSATION_TOOLS,
  type RunGrant,
} from "../../src/core/agents/askedChecks";
import type { AgentCitation } from "../../src/core/agents/citations";
import type { OwnAiNoteCheckEnd } from "../../src/core/agents/ownRun";
import { createPassageCiteRegistry } from "../../src/core/agents/passageCites";
import { MAX_PARTED_CHARS } from "../../src/core/agents/readParts";
import type { KeptRequest } from "../../src/core/agents/requests";
import { partBoundFor, resultSize } from "../../src/core/agents/resultBound";
import {
  jsonResultSize,
  SHEET_RESULT_MAX_BYTES,
  SHEET_RESULT_MAX_TOKENS,
} from "../../src/core/agents/sheetParts";
import { createElement } from "../../src/core/answers/blocks";
import {
  createSheetDeliveryStore,
  newCheckShare,
  type SheetDeliveryRecord,
} from "../../src/core/answers/checks/judgedOutside";
import type { OutsideCheck } from "../../src/core/answers/checks/mindCheck";
import { recheckCitation } from "../../src/core/answers/citations";
import {
  ALL_SHARED_ID,
  type CitationLocation,
  type MarkedCitation,
  MIND_CONTENT_FIELD,
  type Mind,
  NOT_IN_A_FOLDER_ID,
} from "../../src/core/api";
import { transcriptUnits } from "../../src/core/documents/formats/vtt";
import { buildPassages } from "../../src/core/documents/passages";
import type { WindowedPassage } from "../../src/core/documents/search";
import { libraryLists, libraryVersion } from "../../src/core/library/lists";
import { translate } from "../../src/shared/i18n";
import { LIBRARY_FACTS } from "../../src/shared/libraryFacts";
import { recordNoteWriter } from "../../src/shared/noteWriter";
import { accessAnswering } from "../helpers/fakeAgentAccess";

const AT = "2026-11-01T00:00:00.000Z";

describe("refreshing a shared live Transcript", () => {
  // protects=a Folder withdrawn during indexing stays private; fails_when=the pending read returns words or the search consults the withdrawn Transcript
  it.each(["search", "read"] as const)("checks the grant again before a %s", async (tool) => {
    let shared = ["tides"];
    const refresh = Promise.withResolvers<readonly string[] | undefined>();
    const search = vi.fn(async () => []);
    const passagesBetween = vi.fn(() => []);
    const refreshLiveTranscripts = vi.fn(() => refresh.promise);
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => shared,
        refreshLiveTranscripts,
        search,
        passagesBetween,
      },
    );
    const reading =
      tool === "read"
        ? access.readPassages({ documentId: "tides" })
        : access.search({ query: "delivery" });
    expect(refreshLiveTranscripts).toHaveBeenCalledWith(["tides"]);
    shared = [];
    refresh.resolve(undefined);
    if (tool === "read") await expect(reading).rejects.toMatchObject({ problem: "outside-scope" });
    else await expect(reading).resolves.toMatchObject({ passages: [] });
    expect(search).not.toHaveBeenCalled();
    expect(passagesBetween).not.toHaveBeenCalled();
  });
});

describe("ask, when IncarnaMind's Answer isn't written", () => {
  it("is paused in Local mode, as every Tool is", async () => {
    await expect(
      accessAnswering({ asked: false, reason: "local-mode" }).ask({ question: "When?" }),
    ).rejects.toMatchObject({ problem: "local-mode", message: /Agents are paused/ });
  });

  it("says when no chat model is ready, or it isn't allowed yet", async () => {
    await expect(
      accessAnswering({ asked: false, reason: "not-ready" }).ask({ question: "When?" }),
    ).rejects.toMatchObject({ problem: "chat-not-ready", message: /no chat model ready/ });
    await expect(
      accessAnswering({ asked: false, reason: "consent-needed" }).ask({ question: "When?" }),
    ).rejects.toMatchObject({ problem: "chat-not-ready", message: /isn’t allowed yet/ });
  });
});

/** An agent that may write, with one Note of its own in its Folder, whose Check `checkNote` runs. */
function accessChecking(
  checkNote: AgentAccessDeps["checkNote"],
  clock: () => number = () => 0,
  overrides: Partial<AgentAccessDeps> = {},
  grant?: RunGrant,
) {
  const doc = new Y.Doc();
  recordNoteWriter(doc, {
    source: "outside-agent",
    agent: "Codex",
    pairingId: "pairing",
    createdAt: "2026-11-01T09:00:00.000Z",
  });
  const mind: Mind = {
    id: "note",
    title: "Tide notes",
    autoTitle: "",
    kind: "note",
    createdAt: AT,
    updatedAt: AT,
    folderId: "coast",
  };
  return accessAnswering(
    { asked: false, reason: "not-ready" },
    {
      admit: (pairingId) => ({
        id: pairingId,
        name: "Codex",
        folderIds: ["coast"],
        createdAt: AT,
        propose: true,
      }),
      minds: () => [mind],
      mindBlocks: (_mindId, look) => look(doc.getXmlFragment(MIND_CONTENT_FIELD)),
      libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
        libraryLists({
          source,
          documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
          folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
          folderOf: new Map(),
          tagNames: new Map(),
          notes: mindIds.map((id) => ({ name: id, folderId: null })),
        }),
      checkNote,
      checkWaitMs: 20,
      clock,
      ...overrides,
    },
    grant,
  );
}

describe("check_this_note (#4036)", () => {
  it.each([
    ["stopped", "stopped"],
    ["link", "unavailable"],
  ] as const)("gives progress, then reports a %s run as %s", async (kind, status) => {
    const run = Promise.withResolvers<OwnAiNoteCheckEnd>();
    const check = {
      startedBy: "conversation" as const,
      userJoined: false,
      joinByUser: () => undefined,
      result: run.promise,
      progress: () => ({ done: 120, total: 500 }),
      watch: () => () => undefined,
      stop: () => undefined,
    };
    const access = accessChecking(
      vi.fn(),
      () => 0,
      {},
      {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "note", selection: null, words: "Check this Note.", folder: null },
        calling: () => ({
          own: new Set(),
          asked: () => undefined,
          called: () => undefined,
          stopped: () => false,
          ended: () => undefined,
          checkThisNote: () => check,
        }),
      },
    );
    await expect(access.checkThisNote()).resolves.toEqual({
      status: "running",
      progress: { done: 120, total: 500 },
    });
    run.resolve({ kind });
    await expect(access.checkThisNote()).resolves.toMatchObject({ status });
  });

  it("refuses the conversation tool on a standing connection", async () => {
    const access = accessChecking(vi.fn());
    await expect(access.checkThisNote()).rejects.toMatchObject({ problem: "invalid" });
  });

  it("appends the omission notice on landed check_this_note only when chosen Documents were omitted (#4292)", async () => {
    let omitted = { deleted: 1, walled: 0 };
    const landed = {
      kind: "complete" as const,
      pairing: {
        id: "pairing",
        name: "Codex",
        client: "codex" as const,
        folderIds: ["coast"],
        createdAt: AT,
        lastUsedAt: null,
        propose: true,
      },
      end: { mindId: "note", pairingId: "pairing", outcome: "landed" as const, problem: null },
    };
    const makeCheck = () => ({
      startedBy: "conversation" as const,
      userJoined: false,
      joinByUser: () => undefined,
      result: Promise.resolve(landed),
      progress: () => undefined,
      watch: () => () => undefined,
      stop: () => undefined,
    });
    const access = accessChecking(
      vi.fn(),
      () => 0,
      { chosenScopeOmitted: () => omitted },
      {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "note", selection: null, words: "Check this Note.", folder: null },
        calling: () => ({
          own: new Set(),
          asked: () => undefined,
          called: () => undefined,
          stopped: () => false,
          ended: () => undefined,
          checkThisNote: makeCheck,
        }),
      },
    );
    const withOmitted = await access.checkThisNote();
    expect(withOmitted).toMatchObject({
      status: "checked",
      message: "Some Documents in this note’s Search scope weren’t searched.",
    });
    omitted = { deleted: 0, walled: 0 };
    const withoutOmitted = await access.checkThisNote();
    expect(withoutOmitted.status).toBe("checked");
    expect("message" in withoutOmitted ? withoutOmitted.message : undefined).toBeUndefined();
  });
});

const CHECKED: OutsideCheck = {
  asked: true,
  result: { kind: "checked", sentences: 3, checked: 3, smallModel: false, stop: null },
};

describe("check_mind, on a Note the agent wrote (#3317)", () => {
  // protects=a long Note's check outlasts an agent's Tool time limit without a second check being started or paid for; fails_when=a call still waiting blocks past the bound, or a second call starts another check
  it("answers running while the check goes on, and a second call joins it", async () => {
    let finish: (outcome: OutsideCheck) => void = () => undefined;
    const checkNote = vi.fn(
      () =>
        new Promise<OutsideCheck>((resolve) => {
          finish = resolve;
        }),
    );
    const access = accessChecking(checkNote, () => 0, {
      chosenScopeOmitted: () => ({ deleted: 1, walled: 0 }),
    });
    const running = await access.checkMind({ mindId: "note" });
    expect(running).toMatchObject({ status: "running" });
    // Running guard (#4292): never emit the omission notice while the check is still running.
    expect(running.message).toBeUndefined();
    const second = access.checkMind({ mindId: "note" });
    finish(CHECKED);
    expect(await second).toMatchObject({
      status: "checked",
      stopped: null,
      message: "Some Documents in this note’s Search scope weren’t searched.",
    });
    expect(checkNote).toHaveBeenCalledTimes(1);
    // Once it has ended, the next call starts a check of what changed since.
    await access.checkMind({ mindId: "note" });
    expect(checkNote).toHaveBeenCalledTimes(2);
  });

  // protects=an agent that stopped waiting still learns the User stopped the check, and doesn't start it again by asking; fails_when=a check that ended between two calls is forgotten and the next call runs a new one
  it("tells how a check ended to the call after it, once", async () => {
    let finish: (outcome: OutsideCheck) => void = () => undefined;
    const checkNote = vi.fn(
      () =>
        new Promise<OutsideCheck>((resolve) => {
          finish = resolve;
        }),
    );
    const access = accessChecking(checkNote);
    expect(await access.checkMind({ mindId: "note" })).toMatchObject({ status: "running" });
    finish({ asked: true, result: { kind: "cancelled" } });
    expect(await access.checkMind({ mindId: "note" })).toMatchObject({
      status: "stopped",
      stopped: "It was stopped in IncarnaMind before it finished.",
    });
    expect(checkNote).toHaveBeenCalledTimes(1);
    void access.checkMind({ mindId: "note" });
    expect(checkNote).toHaveBeenCalledTimes(2);
  });

  // protects=what the User took from an agent while a check ran isn't handed to it when the check ends, and a verdict from the User's own wider check says nothing of Documents the agent can't read; fails_when=the reply is built on the grant as it was before the wait, or lists a widened mark's verdict
  it("gives back only what the agent may read when the check ends", async () => {
    let admitted = 0;
    const gone = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        admit: (pairingId) => {
          if (admitted++ > 0)
            throw new AgentRefusedError("unpaired", "This agent isn’t connected.");
          return {
            id: pairingId,
            name: "Codex",
            folderIds: ["coast"],
            createdAt: AT,
            propose: true,
          };
        },
      },
    );
    await expect(gone.checkMind({ mindId: "note" })).rejects.toMatchObject({ problem: "unpaired" });

    const item = {
      kind: "sentence" as const,
      text: "Spring tides come twice a month.",
      origin: "other" as const,
      reason: null,
      row: "supported" as const,
      says: "Rivers says so.",
      evidence: null,
      judgedOn: null,
      toCite: null,
    };
    const checkedAt = { model: null, at: "2026-11-01T09:00:00.000Z" };
    const wider = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: [
            {
              ...item,
              result: "supported",
              check: { ...checkedAt, scope: { folderId: "coast", widened: true } },
              scope: { folderId: "coast", widened: true },
            },
            {
              ...item,
              result: "supported",
              check: { ...checkedAt, scope: { folderId: "coast", widened: false } },
              scope: { folderId: "coast", widened: false },
            },
          ],
        }),
      },
    );
    expect(await wider.checkMind({ mindId: "note" })).toMatchObject({
      supported: 1,
      needLook: 0,
      notChecked: 1,
      canBeCited: 0,
      claims: [
        {
          sentence: "Spring tides come twice a month.",
          group: "notChecked",
          result: "not-checked",
          reason: "beyond-reach",
          says: null,
          cite: null,
        },
      ],
    });
  });

  // protects=the report that ends a check says its counts are the results this AI may see, and that the User's page shows the result of a sentence the User checked against Documents the AI can't read, which counts has as not checked (#3465); fails_when=the line says the counts are the page's while the page shows a result they count as not checked
  it("says which results the counts leave out when the User checked a sentence against Documents the AI can't read", async () => {
    const item = {
      kind: "sentence" as const,
      text: "Spring tides come twice a month.",
      origin: "other" as const,
      reason: null,
      row: "supported" as const,
      result: "supported" as const,
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
    };
    const checkedAt = { model: null, at: "2026-11-01T09:00:00.000Z" };
    const scoped = (widened: boolean) => ({
      ...item,
      check: { ...checkedAt, scope: { folderId: "coast", widened } },
      scope: { folderId: "coast", widened },
    });
    const landed = {
      marked: 1,
      unconfirmed: [],
      unreported: [],
      unknown: [],
      changed: [],
      changesNotKept: [],
      explainIn: null,
      evidenceUnkept: [],
      results: new Map(),
    };
    const ending = (sentences: ReturnType<typeof scoped>[]) =>
      accessChecking(
        async () => CHECKED,
        () => 0,
        {
          checkTask: (_mindId, _reach, _every, _version, _draw, peek) => ({
            ok: true,
            value: {
              task: "t1",
              sentences: peek ? [] : [{ n: 1, text: item.text, id: "s1" }],
            },
          }),
          landJudged: () => ({ ok: true, value: landed }),
          checkRecord: async () => ({ models: [], sentences }),
        },
      );
    const reportOn = async (access: ReturnType<typeof ending>) => {
      const { task } = await access.checkMindYourself({ mindId: "note" });
      return access.reportCheck({
        mindId: "note",
        task,
        results: [{ n: 1, verdict: "supported", cites: [] }],
      });
    };

    const wider = await reportOn(ending([scoped(true), scoped(false)]));
    expect(wider.counts).toEqual({
      supported: 1,
      needLook: 0,
      notChecked: 1,
      canBeCited: 0,
      ownViews: 0,
    });
    expect(wider.next).toBe(translate("en", "agents.check.countedUnseen.one"));

    const own = await reportOn(ending([scoped(false)]));
    expect(own.counts).toMatchObject({ supported: 1, notChecked: 0 });
    expect(own.next).toBe(translate("en", "agents.check.counted"));
  });

  // protects=chosen-scope check marks are counted as supported when chosenScopeWithin confirms the AI reaches every Document in the chosen scope, and masked as notChecked/beyond-reach with countedUnseen when it does not (#4275); fails_when=chosen-scope marks are unconditionally masked as beyond-reach or unconditionally revealed
  it("counts chosen-scope marks when within reach and masks them when beyond reach", async () => {
    const chosen = { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b"] };
    const item = {
      kind: "sentence" as const,
      text: "Spring tides come twice a month.",
      origin: "other" as const,
      reason: null,
      row: "supported" as const,
      result: "supported" as const,
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
      check: {
        model: null,
        at: "2026-11-01T09:00:00.000Z",
        scope: { folderId: null, widened: false, chosen },
      },
      scope: { folderId: null, widened: false, chosen },
    };
    const landed = {
      marked: 2,
      unconfirmed: [],
      unreported: [],
      unknown: [],
      changed: [],
      changesNotKept: [],
      explainIn: null,
      evidenceUnkept: [],
      results: new Map(),
    };
    const makeAccess = (covered: boolean) =>
      accessChecking(
        async () => CHECKED,
        () => 0,
        {
          chosenScopeWithin: () => covered,
          checkTask: (_mindId, _reach, _every, _version, _draw, peek) => ({
            ok: true,
            value: {
              task: "t1",
              sentences: peek ? [] : [{ n: 1, text: item.text, id: "s1" }],
            },
          }),
          landJudged: () => ({ ok: true, value: landed }),
          checkRecord: async () => ({
            models: [],
            sentences: [item, { ...item, text: "Neap tides are smaller." }],
          }),
        },
      );

    const within = makeAccess(true);
    const { task: t1 } = await within.checkMindYourself({ mindId: "note" });
    const reportedWithin = await within.reportCheck({
      mindId: "note",
      task: t1,
      results: [{ n: 1, verdict: "supported", cites: [] }],
    });
    expect(reportedWithin.counts).toEqual({
      supported: 2,
      needLook: 0,
      notChecked: 0,
      canBeCited: 0,
      ownViews: 0,
    });
    expect(reportedWithin.next).toBe(translate("en", "agents.check.counted"));
    expect(await within.checkMind({ mindId: "note" })).toMatchObject({
      supported: 2,
      notChecked: 0,
    });

    const outside = makeAccess(false);
    const { task: t2 } = await outside.checkMindYourself({ mindId: "note" });
    const reportedOutside = await outside.reportCheck({
      mindId: "note",
      task: t2,
      results: [{ n: 1, verdict: "supported", cites: [] }],
    });
    expect(reportedOutside.counts).toEqual({
      supported: 0,
      needLook: 0,
      notChecked: 2,
      canBeCited: 0,
      ownViews: 0,
    });
    expect(reportedOutside.next).toBe(
      translate("en", "agents.check.countedUnseen.other", { count: 2 }),
    );
    expect(await outside.checkMind({ mindId: "note" })).toMatchObject({
      supported: 0,
      notChecked: 2,
      claims: expect.arrayContaining([
        expect.objectContaining({
          group: "notChecked",
          result: "not-checked",
          reason: "beyond-reach",
        }),
      ]),
    });
  });

  // protects=a sentence the check found to be the writer's own view is counted as one, never as supported and never as a claim that needs a look (#3322); fails_when=it is listed among the claims to fix or counted as supported
  it("counts the writer's own views apart, never as needing a look", async () => {
    const item = {
      kind: "sentence" as const,
      origin: "other" as const,
      reason: null,
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
      check: {
        model: null,
        at: "2026-11-18T09:00:00.000Z",
        scope: { folderId: "coast", widened: false },
      },
      scope: { folderId: "coast", widened: false },
    };
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: [
            {
              ...item,
              text: "Spring tides come twice a month.",
              result: "supported",
              row: "supported" as const,
            },
            {
              ...item,
              text: "We should survey at the spring tides.",
              result: "ownView",
              row: "ownViews" as const,
            },
            {
              ...item,
              text: "Neap tides are twice as strong.",
              result: "unsupported",
              row: "look" as const,
            },
          ],
        }),
      },
    );
    const checked = await access.checkMind({ mindId: "note" });
    expect(checked).toMatchObject({ supported: 1, needLook: 1, ownViews: 1 });
    expect(checked.claims.map((claim) => claim.sentence)).toEqual([
      "Neap tides are twice as strong.",
    ]);
  });

  // protects=each sentence of a checked Note is told in the group its row of the page's check card puts it in, with the words the page uses: Supported, not yet cited reads Supported and counts as one that can be cited, a supported sentence whose Citation isn't found is one that needs a look, and one counted in no row is told nowhere (#3453); fails_when=a group is counted from the check's verdict instead of the card's row, or a result the groups now list has no words
  it("tells each sentence in the group the page counts it in", async () => {
    const item = {
      kind: "sentence" as const,
      origin: "other" as const,
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
      check: {
        model: null,
        at: "2026-11-18T09:00:00.000Z",
        scope: { folderId: "coast", widened: false },
      },
      scope: { folderId: "coast", widened: false },
    };
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: [
            { ...item, text: "Cited.", result: "supported", reason: null, row: "supported" },
            { ...item, text: "Own view.", result: "ownView", reason: null, row: "ownViews" },
            {
              ...item,
              text: "Quote gone.",
              result: "supported",
              reason: null,
              row: "look",
            },
            {
              ...item,
              text: "Elsewhere.",
              result: "notChecked",
              reason: "found-elsewhere",
              row: "notYetCited",
            },
            {
              ...item,
              text: "Stopped.",
              result: "notChecked",
              reason: "rate-limit",
              row: "toCheck",
            },
            {
              ...item,
              text: "Conclusion.",
              result: "notChecked",
              reason: "assistant-conclusion",
              row: null,
            },
          ],
        }),
      },
    );
    const checked = await access.checkMind({ mindId: "note" });
    expect(checked).toMatchObject({
      supported: 1,
      needLook: 1,
      notChecked: 1,
      canBeCited: 1,
      ownViews: 1,
    });
    expect(
      checked.claims.map(({ sentence, group, result, reason }) => [
        sentence,
        group,
        result,
        reason,
      ]),
    ).toEqual([
      ["Quote gone.", "needLook", "citation-not-found", null],
      ["Stopped.", "notChecked", "not-checked", "rate-limit"],
      ["Elsewhere.", "canBeCited", "supported", null],
    ]);
  });

  // protects=a sentence the User's wider check left a mark on is told as not checked whatever row of the page's check card counts it in, also when the record keeps no check for it (a sentence with no verdict, as one found supported elsewhere or one the check couldn't read), so nothing of what a Document beyond the agent's Folders holds is passed on (#3453); fails_when=a row's sentence is told with its own result, reason, quote or cite, or counted outside not checked
  it("tells every sentence of a wider check as not checked, whatever row it is in", async () => {
    const item = {
      kind: "sentence" as const,
      origin: "other" as const,
      says: "Rivers says so.",
      evidence: {
        name: "Rivers",
        file: "Rivers.md",
        deleted: false,
        size: null,
        sha256: null,
        location: "§ Rivers",
        quote: "Gulls nest on the cliffs.",
      },
      judgedOn: null,
      toCite: null,
      check: null,
      scope: { folderId: "coast", widened: true },
    };
    const rows = [
      ["Elsewhere.", "notYetCited", "found-elsewhere"],
      ["Stopped.", "toCheck", "rate-limit"],
      ["Quote gone.", "look", "found-elsewhere"],
      ["Conclusion.", null, "assistant-conclusion"],
    ] as const;
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: rows.map(([text, row, reason]) => ({
            ...item,
            text,
            result: "notChecked" as const,
            reason,
            row,
          })),
        }),
      },
    );
    const checked = await access.checkMind({ mindId: "note" });
    expect(checked).toMatchObject({
      supported: 0,
      needLook: 0,
      notChecked: rows.length,
      canBeCited: 0,
      ownViews: 0,
    });
    expect(
      checked.claims.map(({ group, result, reason, says, document, quote, cite }) => [
        group,
        result,
        reason,
        says,
        document,
        quote,
        cite,
      ]),
    ).toEqual(
      rows.map(() => ["notChecked", "not-checked", "beyond-reach", null, null, null, null]),
    );
  });

  // protects=a sentence whose check is stale or not-checked (such as after a grant change invalidates its Library count even while its deciding quote is from a still-granted Document) never returns the stale explanation or evidence to the agent (#2525); fails_when=checkedNote returns says, document, quote or cite for a notChecked sentence.
  it("strips stored explanation and evidence when a sentence is notChecked after a grant change", async () => {
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: [
            {
              kind: "sentence" as const,
              origin: "other" as const,
              text: "Tides confirms all 3 files across Coast and Harbour.",
              result: "notChecked" as const,
              reason: null,
              row: "toCheck" as const,
              says: "Harbour and Coast hold 3 Documents and Tides mentions spring tides.",
              evidence: {
                name: "Tides",
                file: "Tides.md",
                deleted: false,
                size: 100,
                sha256: "abc",
                location: "§ Tides",
                quote: "Spring tides happen twice a month",
              },
              judgedOn: {
                passageId: "p-tides",
                documentId: "tides",
                documentName: "Tides",
                contentHash: "abc",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "Spring tides happen twice a month",
                check: "found" as const,
                checkReason: null,
              },
              toCite: null,
              check: null,
              scope: { folderId: "coast", widened: false },
            },
          ],
        }),
      },
    );

    const checked = await access.checkMind({ mindId: "note" });

    expect(checked).toMatchObject({ supported: 0, needLook: 0, notChecked: 1 });
    expect(checked.claims).toEqual([
      {
        sentence: "Tides confirms all 3 files across Coast and Harbour.",
        group: "notChecked",
        result: "not-checked",
        reason: null,
        says: null,
        document: null,
        location: null,
        quote: null,
        cite: null,
      },
    ]);
  });

  // protects=the claims an agent is given list what needs a look first, then what isn't checked, then what can be cited, each in the Note's order, so the cap on them never hides a sentence that needs a look behind sentences that can be cited (#3453); fails_when=claims keeps the Note's order across the groups, and a long Note's unsupported sentence is counted in needLook but not listed
  it("lists what needs a look before what can be cited, whatever the Note's order", async () => {
    const item = {
      kind: "sentence" as const,
      origin: "other" as const,
      reason: null,
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
      check: {
        model: null,
        at: "2026-11-18T09:00:00.000Z",
        scope: { folderId: "coast", widened: false },
      },
      scope: { folderId: "coast", widened: false },
    };
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        checkRecord: async () => ({
          models: [],
          sentences: [
            ...Array.from({ length: MAX_CHECKED_CLAIMS + 1 }, (_, index) => ({
              ...item,
              text: `Uncited ${index + 1}.`,
              result: "supported" as const,
              row: "notYetCited" as const,
            })),
            { ...item, text: "Not found.", result: "unsupported" as const, row: "look" as const },
            {
              ...item,
              text: "Stopped.",
              result: "notChecked" as const,
              reason: "rate-limit" as const,
              row: "toCheck" as const,
            },
          ],
        }),
      },
    );
    const checked = await access.checkMind({ mindId: "note" });
    expect(checked).toMatchObject({
      needLook: 1,
      notChecked: 1,
      canBeCited: MAX_CHECKED_CLAIMS + 1,
    });
    expect(checked.claims).toHaveLength(MAX_CHECKED_CLAIMS);
    expect(checked.claims.slice(0, 3).map(({ sentence, group }) => [sentence, group])).toEqual([
      ["Not found.", "needLook"],
      ["Stopped.", "notChecked"],
      ["Uncited 1.", "canBeCited"],
    ]);
  });

  // protects=a check an agent starts never raises a dialog, and what stopped it is said in plain words; fails_when=a model not allowed yet is asked about, or a stop at the cap reads as a finished check
  it("says why nothing was sent, and why a check stopped early", async () => {
    const refusedWith = (outcome: OutsideCheck) =>
      accessChecking(async () => outcome).checkMind({ mindId: "note" });
    await expect(refusedWith({ asked: false, reason: "consent-needed" })).rejects.toMatchObject({
      problem: "chat-not-ready",
      message: /isn’t allowed to check yet/,
    });
    await expect(refusedWith({ asked: false, reason: "not-ready" })).rejects.toMatchObject({
      problem: "chat-not-ready",
    });
    await expect(refusedWith({ asked: false, reason: "local-mode" })).rejects.toMatchObject({
      problem: "local-mode",
    });
    await expect(
      refusedWith({ asked: true, result: { kind: "no-documents", folderId: "coast" } }),
    ).rejects.toMatchObject({ message: "The note’s Folder has no Documents to check it against." });
    await expect(refusedWith({ asked: false, reason: "no-documents" })).rejects.toMatchObject({
      message: "The note’s Folder has no Documents to check it against.",
    });
    await expect(refusedWith({ asked: false, reason: "beyond-reach" })).rejects.toMatchObject({
      problem: "outside-scope",
      message: /outside the Folders shared with this agent/,
    });
    expect(
      await refusedWith({
        asked: true,
        result: {
          kind: "checked",
          sentences: 3,
          checked: 1,
          smallModel: false,
          stop: { reason: "cost-cap" },
        },
      }),
    ).toMatchObject({
      status: "stopped",
      stopped: "It stopped at the monthly spending cap set in IncarnaMind.",
    });
    expect(await refusedWith({ asked: true, result: { kind: "cancelled" } })).toMatchObject({
      status: "stopped",
      stopped: "It was stopped in IncarnaMind before it finished.",
    });
  });

  // protects=a connected agent can't run the User's model without end; fails_when=more checks than the hour's limit are started
  it("starts no more checks in an hour than the limit, and again an hour on", async () => {
    let now = 0;
    const access = accessChecking(
      async () => CHECKED,
      () => now,
    );
    for (let started = 0; started < MAX_CHECKS_AN_HOUR; started++) {
      await access.checkMind({ mindId: "note" });
    }
    await expect(access.checkMind({ mindId: "note" })).rejects.toMatchObject({
      problem: "too-many",
      message: `This agent has started ${MAX_CHECKS_AN_HOUR} checks in the last hour, which is the most it may. Try again later.`,
    });
    now = 3_600_001;
    expect(await access.checkMind({ mindId: "note" })).toMatchObject({ status: "checked" });

    // A call that sent nothing, as while the window's own Check holds the Note, isn't counted.
    const waiting = accessChecking(async () => ({ asked: true, result: { kind: "running" } }));
    for (let asked = 0; asked <= MAX_CHECKS_AN_HOUR; asked++) {
      expect(await waiting.checkMind({ mindId: "note" })).toMatchObject({ status: "running" });
    }
  });
});

for (const language of ["en", "zh-CN"] as const) {
  const quote = language === "en" ? "We agreed to review the plan." : "我们同意重新审阅计划。";
  const first = language === "en" ? "Alex" : "王芳";
  const second = language === "en" ? "Dana" : "李明";
  const units = transcriptUnits({
    cues: [
      { startMs: 0, endMs: 2000, text: quote, speaker: first },
      {
        startMs: 4000,
        endMs: 6000,
        text: language === "en" ? "Other words." : "其他内容。",
        speaker: second,
      },
      { startMs: 7000, endMs: 10_000, text: quote, speaker: second },
    ],
    gaps: [],
  });
  const cases = [
    {
      name: "the selected second cue",
      location: { kind: "time", from: 7000, to: 10_000, speaker: second },
      check: "found",
      label: `${second} · 0:07`,
    },
    {
      name: "a wrong selected time without falling back to a duplicate",
      location: { kind: "time", from: 4000, to: 6000, speaker: second },
      check: "not-found",
      label: `${second} · 0:04`,
    },
    {
      name: "legacy matching without a stored Location",
      location: null,
      check: "found",
      label: `${first} · 0:00`,
    },
  ] satisfies {
    name: string;
    location: CitationLocation | null;
    check: "found" | "not-found";
    label: string;
  }[];

  function transcriptAccess(
    location: CitationLocation | null,
    more: Partial<AgentAccessDeps> = {},
  ) {
    const kept: AgentCitation = {
      token: "k3x9a2b7",
      pairingId: "pairing",
      passageId: "review",
      documentId: "tides",
      documentName: "Review",
      contentHash: "v1",
      pageFrom: 1,
      pageTo: 1,
      location,
      quote,
    };
    const documents = {
      currentVersion: () => "v2",
      documentName: () => "Review",
      pageTexts: () => units,
      passagesCovering: () => [{ id: "review", text: units.map((unit) => unit.text).join("\n") }],
    };
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [
      createElement({ type: "paragraph", content: [{ type: "text", text: "Review" }] }),
    ]);
    const show = vi.fn<AgentAccessDeps["show"]>();
    let id = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: AT,
          propose: true,
        }),
        citations: {
          find: (pairingId, token) =>
            pairingId === kept.pairingId && token === kept.token ? kept : null,
          near: () => [],
          mint: () => kept,
          documentsOf: () => new Set(),
        },
        recheck: (input) => recheckCitation(documents, input),
        minds: () => [
          {
            id: "review-note",
            title: "Review",
            autoTitle: "",
            kind: "mind",
            folderId: "coast",
            createdAt: "2026-11-01T09:00:00.000Z",
            updatedAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        mindBlocks: (_mindId, look) => look(blocks),
        editMind: (_mindId, change) => doc.transact(() => change(blocks)),
        editOwnMind: (_mindId, change) => ({
          value: doc.transact(() => change(blocks)),
          step: `step-${++id}`,
        }),
        show,
        say: (key, params) => translate(language, key, params),
        newId: () => `id-${++id}`,
        ...more,
      },
    );
    return { access, show, cite: `[cite:${kept.token}]` };
  }

  describe(`outside-agent Transcript Citation rechecks, ${language}`, () => {
    // protects=a reply's Citation is checked against its Document as a change's is, and the look records no use of the connection (no last-used time, no change told) (#3677); fails_when=reading a conversation reorders the connections or tells every window they changed
    it.each(cases)(
      "citationsNow checks $name as a change does, admitting nothing",
      ({ location, check, label }) => {
        const { access, cite } = transcriptAccess(location, {
          admit: () => {
            throw new Error("A reply's Citation is looked at without admitting a call.");
          },
        });
        const [now] = access.citationsNow([cite.slice("[cite:".length, -1)]);
        expect(now?.report).toEqual({
          cite,
          check,
          document: "Review",
          location: label,
          quote,
          changed: true,
        });
        // Found or not-found, citationsNow keeps the Citation so a reply's chip shows its live
        // state rather than silently dropping (#3765, #3889); found carries the live location.
        expect(now?.citation?.quote ?? null).toBe(quote);
        expect(now?.citation?.check ?? null).toBe(check);
        expect(
          now?.citation
            ? {
                documentId: now.citation.documentId,
                passageId: now.citation.passageId,
                contentHash: now.citation.contentHash,
                pageFrom: now.citation.pageFrom,
                pageTo: now.citation.pageTo,
                location: now.citation.location,
              }
            : null,
        ).toEqual(
          check === "found"
            ? {
                documentId: "tides",
                passageId: "review",
                contentHash: "v2",
                pageFrom: 1,
                pageTo: 1,
                location: expect.objectContaining({ kind: "time" }),
              }
            : expect.objectContaining({
                documentId: "tides",
              }),
        );
      },
    );

    it.each(cases)("checkCitations preserves $name", async ({ location, check, label }) => {
      const { access, cite } = transcriptAccess(location);
      const result = await access.checkCitations({ text: `${quote} ${cite}` });
      expect(result.citations).toEqual([
        { cite, check, document: "Review", location: label, quote, changed: true },
      ]);
    });

    it.each(cases)("showCitation preserves $name", async ({ location, check, label }) => {
      const { access, show, cite } = transcriptAccess(location);
      expect(await access.showCitation({ cite })).toMatchObject({ shown: true, location: label });
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({
          quote,
          citation: expect.objectContaining({
            check,
            label,
            location: location ?? { kind: "time", from: 0, to: 2000, speaker: first },
          }),
        }),
      );
    });

    it.each(cases)("proposeChanges preserves $name", async ({ location, check, label }) => {
      const { access, cite } = transcriptAccess(location);
      const note = await access.readMind({ mindId: "review-note", named: true });
      if (!note.version) throw new Error("The named Note has no version.");
      const proposed = await access.proposeChanges({
        mindId: note.mindId,
        version: note.version,
        changes: [{ paragraph: "¶1+", text: `${quote} ${cite}` }],
      });
      expect(proposed.status).toBe("applied");
      expect(proposed.waiting).toBe(0);
      expect(proposed.citations).toEqual([
        { cite, check, document: "Review", location: label, quote, changed: true },
      ]);
    });
  });
}

/** A Passage of `documentId` a search finds. */
const passageOf = (documentId: string, documentName: string): WindowedPassage => ({
  passageId: `${documentId}-1`,
  documentId,
  documentName,
  documentKind: "markdown",
  contentHash: "v1",
  pageFrom: null,
  pageTo: null,
  position: 0,
  seq: 0,
  windowFrom: 0,
  windowTo: 0,
  text: "Spring tides come twice a month.",
});

/** Documents as Passages by position, each its own version, that a test can change in place. */
function partedLibrary(
  texts: Record<string, string[]>,
  deps: Partial<AgentAccessDeps> = {},
  kind: WindowedPassage["documentKind"] = "markdown",
) {
  const held = new Map(
    Object.entries(texts).map(([documentId, each]) => [
      documentId,
      { version: 1, ids: each.map((_, at) => `${documentId}-${at}`), texts: [...each] },
    ]),
  );
  const names = new Map(Object.keys(texts).map((id) => [id, `Report ${id}`]));
  const nameOf = (id: string) => names.get(id) ?? `Report ${id}`;
  const indexed = new Set<string>();
  const registry = createPassageCiteRegistry();
  const passageCites: typeof registry = {
    ...registry,
    indexPassage: (pairingId, passageId, contentHash, fullText, place) => {
      indexed.add(passageId);
      return registry.indexPassage(pairingId, passageId, contentHash, fullText, place);
    },
  };
  let asked = 0;
  const access = accessAnswering(
    { asked: false, reason: "not-ready" },
    {
      documentsIn: () => [...held.keys()],
      documentsNamed: (ids) => ids.map((id) => ({ id, name: nameOf(id), kind: "markdown" })),
      passageCites,
      // A Passage of an earlier version is still found, as the store keeps it for Citations.
      citationSource: (passageId) => {
        const documentId = passageId.split("-")[0] ?? "";
        return held.has(documentId)
          ? {
              passageId,
              text: "",
              pageFrom: null,
              pageTo: null,
              documentId,
              documentName: nameOf(documentId),
              documentKind: "markdown",
              contentHash: "",
              documentDeleted: false,
              notCited: false,
              citedBy: null,
              yourNoteAt: null,
            }
          : null;
      },
      passagesBetween: (documentId, from, to) => {
        const document = held.get(documentId);
        if (!document) return [];
        const last = Math.min(to, document.texts.length - 1);
        asked += Math.max(0, last - from + 1);
        return document.texts.slice(from, last + 1).map((text, at) => ({
          ...passageOf(documentId, nameOf(documentId)),
          documentKind: kind,
          passageId: document.ids[from + at] ?? "",
          contentHash: `v${document.version}`,
          position: from + at,
          seq: from + at,
          text,
        }));
      },
      ...deps,
    },
  );
  // As the Library stores a new version: every Passage again, under a new id.
  const change = (documentId: string, edit: (texts: string[]) => void) => {
    const document = held.get(documentId);
    if (!document) throw new Error("No such Document.");
    document.version += 1;
    edit(document.texts);
    document.ids = document.texts.map((_, at) => `${documentId}-v${document.version}-${at}`);
  };
  const insert = (documentId: string, at: number, text: string) =>
    change(documentId, (texts) => texts.splice(at, 0, text));
  const append = (documentId: string, texts: string[]) =>
    change(documentId, (held) => held.push(...texts));
  const cut = (documentId: string, keep: number) =>
    change(documentId, (texts) => texts.splice(keep));
  const rename = (documentId: string, name: string) => names.set(documentId, name);
  /** As a Document deleted or moved out of the Folder: out of reach. */
  const remove = (documentId: string) => held.delete(documentId);
  /** The Passages a part's one text with handles gives, by the handle before each sentence. */
  const handled = (text: string | undefined) => [
    ...new Set(
      [...(text ?? "").matchAll(/\[:(\d+)\.(\d+)([a-z]{2})\]/g)].flatMap((found) => {
        const resolved = registry.resolveShort(
          "pairing",
          Number(found[1]),
          Number(found[2]),
          found[3] ?? "",
        );
        return resolved.status === "ok" ? [resolved.passageId] : [];
      }),
    ),
  ];
  return {
    access,
    indexed,
    insert,
    append,
    cut,
    rename,
    remove,
    handled,
    passagesRead: () => asked,
  };
}

const paragraph = (at: number) =>
  `Paragraph ${at}: the harbour office counted ${100 + at} sailings, and the duty manager noted each one. `.repeat(
    12,
  );

describe("a read by parts while its Documents change (#3970)", () => {
  // protects=a Document that grew by 500 Passages since its parts were counted is read in its part only as far as the part has room, with where to read on, and only the Passages the part returns take a handle; fails_when=the part reads and indexes the whole grown end, spending handles on Passages it never returns
  it("reads a grown end only as far as the part has room, and gives handles only to what it returns", async () => {
    const library = partedLibrary({
      a: Array.from({ length: 30 }, (_, at) => paragraph(at)),
      b: [paragraph(100)],
    });
    const first = await library.access.readParts({ documentIds: ["a", "b"], part: 1, cited: true });
    const parts = first.parts;
    expect(parts).toBeGreaterThan(1);
    library.append(
      "b",
      Array.from({ length: 500 }, (_, at) => paragraph(200 + at)),
    );
    library.indexed.clear();
    const readBefore = library.passagesRead();
    const last = await library.access.readParts({
      documentIds: ["a", "b"],
      part: parts,
      plan: first.plan,
    });
    const returned = last.documents.flatMap((each) => library.handled(each.text));
    const grown = last.documents.find((each) => each.documentId === "b");
    expect(grown?.next).toBeDefined();
    expect(library.handled(grown?.text).length).toBeGreaterThan(1);
    expect([...library.indexed].sort()).toEqual([...returned].sort());
    expect(library.passagesRead() - readBefore).toBeLessThan(100);
  });

  // protects=a Document grown since the count by Passages that repeat each other word for word is read in its part only a few parts' worth, with where to read on and how much is left, though what repeats shows nothing (#3970); fails_when=the part reads the whole grown end, as each repeat adds nothing to what it shows
  it("reads a grown end of Passages that repeat each other only a few parts' worth", async () => {
    const library = partedLibrary({
      a: Array.from({ length: 30 }, (_, at) => paragraph(at)),
      b: [paragraph(100)],
    });
    const first = await library.access.readParts({ documentIds: ["a", "b"], part: 1 });
    library.append(
      "b",
      Array.from({ length: 2_000 }, () => paragraph(200)),
    );
    const readBefore = library.passagesRead();
    const last = await library.access.readParts({
      documentIds: ["a", "b"],
      part: first.parts,
      plan: first.plan,
    });
    const grown = last.documents.find((each) => each.documentId === "b");
    const at = Number(grown?.next?.split("-").at(-1));
    expect(at).toBeGreaterThan(1);
    expect(grown?.state).toBe(
      translate("en", "agents.read.left.other", { count: 2_001 - at, total: 2_001 }),
    );
    expect(library.passagesRead() - readBefore).toBeLessThan(300);
  });

  // protects=Documents grown since list_minds counted the parts say so in their part, with where to read on, in room the count kept for them, so the planned segment after them in the part comes whole (#3970); fails_when=the grown Documents' longer lines and their next take the room of the next Document's planned segment, cutting it
  it("keeps room for grown Documents' lines out of the segment after them", async () => {
    const library = partedLibrary({
      a1: [paragraph(0)],
      a2: [paragraph(1)],
      b: Array.from({ length: 2_000 }, (_, at) => `Line ${at} logged at the outer pier.`),
    });
    // Ids of one length across versions, as the store's are.
    for (const id of ["a1", "a2"]) library.append(id, []);
    const listed = await library.access.listMinds({});
    expect(listed.folders[0]?.parts).toBeGreaterThan(1);
    for (const id of ["a1", "a2"]) library.append(id, [paragraph(2), paragraph(3)]);
    const part = await library.access.readParts({
      folderId: "coast",
      part: 1,
      plan: listed.folders[0]?.plan,
    });
    const [one, two, after] = part.documents;
    expect([one?.documentId, two?.documentId]).toEqual(["a1", "a2"]);
    expect(two?.next).toBeDefined();
    expect(after?.documentId).toBe("b");
    expect(after?.next).toBeUndefined();
    expect(after?.state).toBe(
      translate("en", "agents.read.state.later", {
        parts: translate("en", "agents.read.parts.other", { from: 2, to: part.parts }),
        plan: part.plan,
      }),
    );
  });

  // protects=a follow from a planned segment a change cut reads on in a new version only while the words at its place and at its segment's end both stand, so a Passage added inside the segment after its parts were read is refused as changed (#3970); fails_when=the follow reads to the segment's old end in the new version, one Passage short, and no later part gives that Passage
  it("refuses a follow once a Passage is added inside its segment", async () => {
    const library = partedLibrary({ a: Array.from({ length: 60 }, (_, at) => paragraph(at)) });
    const first = await library.access.readParts({ documentIds: ["a"], part: 1, cited: true });
    expect(first.parts).toBeGreaterThan(2);
    library.rename("a", `Report a ${"with a much longer name ".repeat(250)}`);
    const second = await library.access.readParts({
      documentIds: ["a"],
      part: 2,
      plan: first.plan,
    });
    const from = second.documents[0]?.next ?? "";
    const at = Number(from.split("~")[0]?.split("-").at(-1));
    const until = Number(from.split("~")[2]);
    expect(until - at).toBeGreaterThan(1);
    library.insert("a", at + 1, paragraph(999));
    await expect(library.access.readPassages({ from })).rejects.toMatchObject({
      problem: "changed",
    });
  });

  // protects=a later part of a Document split over parts, served after the Document was edited before that part's start, is still served and names the Document once, by id, to read again from part 1, while an end added since names nothing though each version stores every Passage under a new id (#3970); fails_when=text inserted near the start makes the later part repeat or drop a Passage without a word, or an appended end, as a Meeting being recorded adds, is named as a change
  it("names a split Document edited before a later part, once, and not one that only grew", async () => {
    const edited = partedLibrary({ a: Array.from({ length: 60 }, (_, at) => paragraph(at)) });
    const first = await edited.access.readParts({ documentIds: ["a"], part: 1 });
    expect(first.parts).toBeGreaterThan(2);
    edited.insert("a", 1, paragraph(999));
    const second = await edited.access.readParts({ documentIds: ["a"], part: 2, plan: first.plan });
    expect(second.documents[0]?.passages?.length).toBeGreaterThan(0);
    expect(second.rereadIds).toEqual(["a"]);
    expect(second.reread).toContain("“Report a”");
    const third = await edited.access.readParts({ documentIds: ["a"], part: 3, plan: first.plan });
    expect(third.rereadIds).toBeUndefined();
    const again = await edited.access.readParts({ documentIds: ["a"], part: 1 });
    expect(again.rereadIds).toBeUndefined();

    const grown = partedLibrary({ a: Array.from({ length: 60 }, (_, at) => paragraph(at)) });
    const counted = await grown.access.readParts({ documentIds: ["a"], part: 1 });
    for (let part = 2; part <= counted.parts; part += 1) {
      grown.append("a", [paragraph(500 + part)]);
      const read = await grown.access.readParts({ documentIds: ["a"], part, plan: counted.plan });
      expect(read.rereadIds).toBeUndefined();
    }
  });

  // protects=a follow from a part's planned segment that isn't its Document's last reads to that segment's end and no further, also in a version of the Document that only grew since, so the later parts never give a Passage twice (#3970); fails_when=the follow reads on to the Document's end and the next parts repeat it, or it is refused as changed once the Document grew
  it("stops a follow from a part at its segment's end, also once its Document grew", async () => {
    const texts = [
      paragraph(0),
      paragraph(1).repeat(40),
      ...Array.from({ length: 30 }, (_, at) => paragraph(at + 2)),
    ];
    const library = partedLibrary({ a: texts });
    const read: string[] = [];
    const grown: string[] = [];
    let parts = 1;
    let plan: string | undefined;
    for (let part = 1; part <= parts; part += 1) {
      const got = await library.access.readParts({ documentIds: ["a"], part, plan });
      parts = got.parts;
      plan = got.plan;
      for (const document of got.documents) {
        read.push(...(document.passages ?? []).map((each) => each.text));
        if (document.next) {
          grown.push(paragraph(500 + part));
          library.append("a", grown.slice(-1));
        }
        for (let from = document.next ?? null; from !== null; ) {
          const on = await library.access.readPassages({ from });
          read.push(...on.passages.map((each) => each.text));
          from = on.next;
        }
      }
    }
    expect(parts).toBeGreaterThan(2);
    expect(grown).toHaveLength(1);
    expect(read.join("")).toBe([...texts, ...grown].join(""));
  });

  // protects=what each part and each follow says of a split Document of short quoted sentences read with handles is true, by Documents named and by Folder: no part cuts what the count gave it but the Passage longer than a part, each part names the parts that give the rest, a follow says how many Passages its next leads to and, at its segment's end, which parts give the rest, and every Passage comes once (#3970); fails_when=handles the count didn't weigh cut a part, a line counts what is left of a segment as what is left of the Document, or a follow stops at its segment's end with no word
  it.each([{ documentIds: ["x"] }, { folderId: "coast" }])(
    "says of a split Document of quoted sentences only what is true, read by %o",
    async (asked) => {
      const line = (tag: string, at: number) =>
        `${tag}-${String(at).padStart(4, "0")} "Ok." "No." "Yes." "Sure." "Fine." "Right." "Go." "Stop."`;
      const lines = (tag: string, from: number, count: number) =>
        Array.from({ length: count }, (_, at) => line(tag, from + at)).join("\n");
      const texts = Array.from({ length: 25 }, (_, at) => `${lines("Q", at * 20, 20)}\n`);
      texts.splice(12, 0, `${lines("L", 0, 200)}\n`);
      const library = partedLibrary({ x: texts });
      const named = (from: number, to: number) =>
        from === to
          ? translate("en", "agents.read.parts.one", { from })
          : translate("en", "agents.read.parts.other", { from, to });
      const read: string[] = [];
      const first = await library.access.readParts({ ...asked, part: 1, cited: true });
      const parts = first.parts;
      expect(parts).toBeGreaterThan(3);
      let follows = 0;
      for (let part = 1; part <= parts; part += 1) {
        const got =
          part === 1 ? first : await library.access.readParts({ ...asked, part, plan: first.plan });
        expect(got.documents).toHaveLength(1);
        const [document] = got.documents;
        if (!document) continue;
        read.push(document.text ?? "");
        const rest = named(part + 1, parts);
        if (part === parts) {
          expect(document.state).toBe(
            translate("en", "agents.read.state.endAfter", { parts: named(1, part - 1) }),
          );
        } else if (!document.next) {
          expect(document.state).toBe(
            translate("en", "agents.read.state.later", { parts: rest, plan: first.plan }),
          );
        } else {
          expect(document.text).toBe("");
          for (let from: string | null = document.next, said = document.state; from !== null; ) {
            expect(said).toBe(
              translate("en", "agents.read.state.nextLater", {
                count: 1,
                parts: rest,
                plan: first.plan,
              }),
            );
            const on = await library.access.readPassages({ from, cited: true });
            follows += 1;
            read.push(...on.passages.map((each) => each.text));
            from = on.next;
            said = on.state;
            if (from === null) {
              expect(said).toBe(
                translate("en", "agents.read.state.later", { parts: rest, plan: first.plan }),
              );
            }
          }
        }
      }
      expect(follows).toBeGreaterThan(1);
      const words = (text: string) =>
        text
          .replace(/(?:\[:\d+\.\d+[a-z]{2}\]|\[cite:[a-z2-9]{5,6}\.\d+\]) /g, "")
          .replace(/\s+/g, "");
      expect(words(read.join(""))).toBe(words(texts.join("")));
    },
  );

  // protects=a later part whose plan was pushed out by many other reads by part, or sent without its plan or with another Documents' plan, is refused with what is true and what to do, and the read from part 1 it names goes through to the end (#3970); fails_when=the later part is counted again in silence and joins parts read from another plan
  it("refuses a later part whose plan isn't kept, and reads on from part 1", async () => {
    const library = partedLibrary({
      a: Array.from({ length: 60 }, (_, at) => paragraph(at)),
      ...Object.fromEntries(Array.from({ length: 16 }, (_, at) => [`x${at}`, [paragraph(at)]])),
    });
    const refused = (part: number) => translate("en", "agents.read.planGone", { part });
    const first = await library.access.readParts({ documentIds: ["a"], part: 1 });
    expect(first.parts).toBeGreaterThan(1);
    expect(first.plan).toMatch(/^[a-z0-9]{6}$/);
    await expect(library.access.readParts({ documentIds: ["a"], part: 2 })).rejects.toThrow(
      refused(2),
    );
    const other = await library.access.readParts({ documentIds: ["x0"], part: 1 });
    await expect(
      library.access.readParts({ documentIds: ["a"], part: 2, plan: other.plan }),
    ).rejects.toThrow(refused(2));
    for (let at = 1; at < 16; at += 1) {
      await library.access.readParts({ documentIds: [`x${at}`], part: 1 });
    }
    await expect(
      library.access.readParts({ documentIds: ["a"], part: 2, plan: first.plan }),
    ).rejects.toThrow(refused(2));
    const again = await library.access.readParts({ documentIds: ["a"], part: 1 });
    const seen = again.documents.flatMap((each) => (each.passages ?? []).map((at) => at.passageId));
    for (let part = 2; part <= again.parts; part += 1) {
      const read = await library.access.readParts({ part, plan: again.plan });
      seen.push(
        ...read.documents.flatMap((each) => (each.passages ?? []).map((at) => at.passageId)),
      );
    }
    expect(seen).toEqual(Array.from({ length: 60 }, (_, at) => `a-${at}`));
  });

  // protects=a later part is served only from the plan its own part 1 gave: another part 1 of the same Documents, by a second reader or a retry, after one was cut or grew, counts a plan of its own, and each reader's parts give every Document once, the one after the changed one whole, each line naming its own plan (#3970); fails_when=the second count serves the first reader's later parts, which then drop the Document after the changed one or repeat the one before it without a word
  it.each([
    ["cut", (library: ReturnType<typeof partedLibrary>) => library.cut("b", 12)],
    [
      "grown",
      (library: ReturnType<typeof partedLibrary>) =>
        library.append(
          "a",
          Array.from({ length: 24 }, (_, at) => paragraph(300 + at)),
        ),
    ],
  ])(
    "serves each reader's later parts from its own plan once a Document was %s",
    async (_, change) => {
      const texts = {
        a: Array.from({ length: 40 }, (_, at) => paragraph(at)),
        b: Array.from({ length: 60 }, (_, at) => paragraph(100 + at)),
        c: Array.from({ length: 40 }, (_, at) => paragraph(200 + at)),
      };
      const library = partedLibrary(texts);
      // Ids of one length across versions, as the store's are.
      for (const id of ["a", "b", "c"]) library.append(id, []);
      const asked = { documentIds: ["a", "b", "c"] };
      const first = await library.access.readParts({ ...asked, part: 1 });
      expect(first.parts).toBeGreaterThan(3);
      const reads = [
        first,
        await library.access.readParts({ ...asked, part: 2, plan: first.plan }),
      ];
      change(library);
      const other = await library.access.readParts({ ...asked, part: 1 });
      expect(other.plan).not.toBe(first.plan);
      for (let part = 3; part <= first.parts; part += 1) {
        reads.push(await library.access.readParts({ ...asked, part, plan: first.plan }));
      }
      const others = [other];
      for (let part = 2; part <= other.parts; part += 1) {
        others.push(await library.access.readParts({ ...asked, part, plan: other.plan }));
      }
      const textOf = (parts: AgentPartResult[], documentId: string) =>
        parts
          .flatMap((part) => part.documents.filter((each) => each.documentId === documentId))
          .flatMap((each) => (each.passages ?? []).map((passage) => passage.text))
          .join("");
      expect(textOf(reads, "c")).toBe(texts.c.join(""));
      expect(textOf(others, "c")).toBe(texts.c.join(""));
      for (const [parts, plan] of [
        [reads, first.plan],
        [others, other.plan],
      ] as const) {
        for (const part of parts) {
          expect(part.plan).toBe(plan);
          for (const each of part.documents) {
            if (each.state.includes("plan")) expect(each.state).toContain(`plan ${plan}`);
          }
        }
      }
    },
  );

  // protects=a later part asked with a cited other than its plan's says in one line which way its parts come and how to read them the other way, and is served in its plan's cited all the same; a call asking as the plan was made, or not saying, gets no line (#3970); fails_when=text without handles is given in silence to a call that asked for them, or the other way round
  it.each([true, false])(
    "says when a later part comes in its plan's cited, not the call's (plan made with cited: %s)",
    async (made) => {
      const library = partedLibrary({
        a: Array.from({ length: 40 }, (_, at) => paragraph(at)),
        b: Array.from({ length: 40 }, (_, at) => paragraph(100 + at)),
      });
      const asked = { documentIds: ["a", "b"] };
      const first = await library.access.readParts({ ...asked, part: 1, cited: made });
      expect(first.parts).toBeGreaterThan(2);
      expect(first.handles).toBeUndefined();
      const other = await library.access.readParts({
        part: 2,
        plan: first.plan,
        cited: !made,
      });
      expect(other.handles).toBe(
        translate("en", made ? "agents.read.handles.with" : "agents.read.handles.without"),
      );
      for (const document of other.documents) {
        expect(document.text !== undefined).toBe(made);
        expect(document.passages !== undefined).toBe(!made);
      }
      for (const cited of [made, undefined]) {
        const same = await library.access.readParts({ part: 3, plan: first.plan, cited });
        expect(same.handles).toBeUndefined();
      }
    },
  );

  // protects=a Document deleted or moved out of reach after a Folder's parts were counted is named in each part that would have held it, and a part that held nothing else says so by name rather than giving no Documents and no word; a plan by documentIds with one gone names it in its refusal (#3970); fails_when=a part comes back with documents: [] and no line, or the refusal says only that something wasn't found
  it("names a Document gone since the parts were counted, in its part or in the refusal", async () => {
    const texts = {
      a: Array.from({ length: 30 }, (_, at) => paragraph(at)),
      b: Array.from({ length: 30 }, (_, at) => paragraph(100 + at)),
      c: Array.from({ length: 30 }, (_, at) => paragraph(200 + at)),
    };
    const byFolder = partedLibrary(texts);
    const first = await byFolder.access.readParts({ folderId: "coast", part: 1, cited: true });
    expect(first.parts).toBeGreaterThan(3);
    byFolder.remove("b");
    const gone = translate("en", "agents.read.gone", { names: "“Report b”" });
    let named = 0;
    for (let part = 2; part <= first.parts; part += 1) {
      const read = await byFolder.access.readParts({ folderId: "coast", part, plan: first.plan });
      expect(read.documents.map((each) => each.documentId)).not.toContain("b");
      if (read.gone !== undefined) {
        expect(read.gone).toBe(gone);
        named += 1;
      } else {
        expect(read.documents.length).toBeGreaterThan(0);
      }
    }
    expect(named).toBeGreaterThan(0);

    const byIds = partedLibrary(texts);
    const asked = { documentIds: ["a", "b", "c"] };
    const counted = await byIds.access.readParts({ ...asked, part: 1, cited: true });
    byIds.remove("b");
    await expect(byIds.access.readParts({ ...asked, part: 2, plan: counted.plan })).rejects.toThrow(
      translate("en", "agents.read.goneAsked", { names: "“Report b”" }),
    );
  });

  // protects=read_passages with a documentId and a passageId it never gave says to leave passageId out to read the Document from its start, as an AI that made one up otherwise falls back to a search (#3970); fails_when=the refusal says only that nothing was found
  it("says to leave out a passageId it never gave to read the Document from its start", async () => {
    const library = partedLibrary({ a: [paragraph(1), paragraph(2)] });
    await expect(
      library.access.readPassages({ documentId: "a", passageId: "p-made-up" }),
    ).rejects.toThrow(translate("en", "agents.read.passageUnknown", { passageId: "p-made-up" }));
    const read = await library.access.readPassages({ documentId: "a" });
    expect(read.passages.map((each) => each.passageId)).toEqual(["a-0", "a-1"]);
  });

  // protects=every part of a plan read with handles for Claude Code fits what it keeps whole, its 48,000 bytes and 24,000 tokens counted at their most, in English, Chinese and Hindi, each part filled toward it, and gives every Document's words once (#3970); fails_when=a part in a script of more tokens or bytes a character than English passes the host's limit and is saved to a file the model can't read
  it.each([
    ["English", (at: number) => paragraph(at)],
    [
      "Chinese",
      (at: number) => `第 ${at} 段：港务处统计了 ${100 + at} 次航班，值班经理逐一记录。`.repeat(14),
    ],
    [
      "Hindi",
      (at: number) =>
        `अनुच्छेद ${at}: बंदरगाह कार्यालय ने ${100 + at} यात्राएँ गिनीं, और ड्यूटी प्रबंधक ने हर एक दर्ज की। `.repeat(
          10,
        ),
    ],
  ])("fits each part read for Claude Code in %s within its bound", async (_, line) => {
    const bound = partBoundFor("claude-code");
    const texts = Object.fromEntries(
      ["a", "b", "c", "d"].map((id, document) => [
        id,
        Array.from({ length: 60 }, (_, at) => line(document * 100 + at)),
      ]),
    );
    const library = partedLibrary(texts, { partBound: () => bound });
    const first = await library.access.readParts({ folderId: "coast", part: 1, cited: true });
    const parts = [first];
    for (let part = 2; part <= first.parts; part += 1) {
      parts.push(await library.access.readParts({ folderId: "coast", part, plan: first.plan }));
    }
    const joined = new Map<string, string[]>();
    for (const part of parts) {
      const size = resultSize(part, bound);
      expect(size.bytes).toBeLessThanOrEqual(bound.bytes);
      expect(size.tokens).toBeLessThanOrEqual(bound.tokens);
      for (const each of part.documents) {
        expect(each.next).toBeUndefined();
        joined.set(each.documentId, [...(joined.get(each.documentId) ?? []), each.text ?? ""]);
      }
    }
    const fullest = Math.max(...parts.map((part) => resultSize(part, bound).tokens));
    expect(fullest).toBeGreaterThan(bound.tokens * 0.8);
    const words = (text: string) => text.replace(/\[:\d+\.\d+[a-z]{2}\] /g, "").replace(/\s+/g, "");
    for (const [id, each] of Object.entries(texts)) {
      expect(words((joined.get(id) ?? []).join(""))).toBe(words(each.join("")));
    }
  });
});

describe("a handle read from a Transcript stored again since (#3970)", () => {
  /** A Transcript of pilots' requests and the "Yes." after each, four to a Passage. */
  const said = (at: number) => `Pilot ${at} asks for berth ${at % 9}.\nYes.`;
  const transcript = () => {
    const attached: string[] = [];
    const library = partedLibrary(
      {
        meeting: Array.from({ length: 6 }, (_, passage) =>
          Array.from({ length: 4 }, (_, line) => said(passage * 4 + line)).join("\n"),
        ),
      },
      {
        citing: {
          citeQuote: (passageId, quote) => {
            attached.push(`${passageId}: ${quote}`);
            return {
              passageId,
              documentId: "meeting",
              documentName: "Report meeting",
              contentHash: "",
              pageFrom: null,
              pageTo: null,
              location: null,
              quote,
              check: "found",
              checkReason: null,
            };
          },
          locate: () => null,
        },
      },
      "transcript",
    );
    return { ...library, attached };
  };
  /** Each Passage's last "Yes." by its handle, as read with cited: true. */
  const lastYes = async (library: ReturnType<typeof transcript>) => {
    const read = await library.access.readPassages({ documentId: "meeting", cited: true });
    return read.passages.map(
      (each) => [...each.text.matchAll(/(\[:\d+\.\d+[a-z]{2}\]) Yes\./g)].at(-1)?.[1] ?? "",
    );
  };

  // protects=a Transcript stored again as more is said keeps its handles: each attaches to its own "Yes." at its place in the new version; fails_when=a handle dies with the version it was read in
  it("attaches each handle to its own sentence once more is said", async () => {
    const library = transcript();
    const handles = await lastYes(library);
    library.append("meeting", [said(24)]);
    await library.access.checkCitations({ text: handles.map((each) => `Yes ${each}.`).join(" ") });
    expect(library.attached).toEqual(handles.map((_, at) => `meeting-v2-${at}: Yes.`));
  });

  // protects=a remark laid out above a handle's sentence, as a late one is, moves another "Yes." into its place, and the handle is refused rather than attached to it; those above the change still attach (#3970); fails_when=a handle after the added remark attaches to the "Yes." the shift put at its place
  it("refuses a handle whose place a remark added above it moved", async () => {
    const library = transcript();
    const handles = await lastYes(library);
    library.insert("meeting", 2, said(99));
    const checked = await library.access.checkCitations({
      text: handles.map((each) => `Yes ${each}.`).join(" "),
    });
    expect(library.attached).toEqual(["meeting-v2-0: Yes.", "meeting-v2-1: Yes."]);
    expect(
      checked.citations.filter((each) => each.check !== "found").map((each) => each.cite),
    ).toEqual(handles.slice(2));
  });
});

describe("a phrase search the agent stops (#3970)", () => {
  // protects=a phrase search ends when the agent's request is stopped, between one Document and the next, as a search does; fails_when=a Stop is ignored and every Document is still read
  it("ends between Documents once its request is stopped", async () => {
    const stop = new AbortController();
    const read: string[] = [];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["tides", "rivers"],
        documentsNamed: (ids) => ids.map((id) => ({ id, name: id, kind: "markdown" })),
        passagesBetween: (documentId) => {
          read.push(documentId);
          stop.abort();
          return [passageOf(documentId, documentId)];
        },
      },
    );
    await expect(access.searchPhrases({ phrases: ["spring tides"] }, stop.signal)).rejects.toThrow(
      "The search was stopped before it finished.",
    );
    expect(read).toEqual(["rivers"]);
  });

  // protects=a phrase search tells only Documents the agent still reaches once its scan ends, as a search does; fails_when=a Folder taken back while the scan ran still has its Documents' names and sentences told
  it("tells only what the agent reaches once its scan ends", async () => {
    let reached = ["tides", "rivers"];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        documentsNamed: (ids) => ids.map((id) => ({ id, name: id, kind: "markdown" })),
        passagesBetween: (documentId) => {
          reached = ["tides"];
          return [passageOf(documentId, documentId)];
        },
      },
    );
    const found = await access.searchPhrases({ phrases: ["spring tides"] });
    expect(found.documents.map((each) => each.documentId)).toEqual(["tides"]);
    expect(found.phrases).toEqual([{ phrase: "spring tides", documents: 1, without: 0 }]);
  });

  // protects=a phrase search pages on by whole Document while those before the next page change, leave or arrive, telling each once; only a next page whose earlier pages aren't kept is refused, and the search from 0 it names then pages on (#3970); fails_when=a Document that keeps changing, as a Meeting being recorded, makes every next page refused, or one is told twice or skipped
  it("pages on while Documents before the next page change, telling each once", async () => {
    const ids = Array.from({ length: 420 }, (_, at) => `report-${String(at).padStart(3, "0")}`);
    const versions = new Map(ids.map((id) => [id, "v1"]));
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ids,
        documentsNamed: (asked) => asked.map((id) => ({ id, name: id, kind: "markdown" })),
        passagesBetween: (documentId) => [
          { ...passageOf(documentId, documentId), contentHash: versions.get(documentId) ?? "" },
        ],
      },
    );
    const told: string[] = [];
    let pages = 0;
    for (let from: number | undefined = 0; from !== undefined; pages += 1) {
      const page = await access.searchPhrases({ phrases: ["spring tides"], from });
      told.push(...page.documents.map((each) => each.documentId));
      versions.set(ids[0] ?? "", `v${pages + 2}`);
      if (pages === 0) ids.splice(1, 1);
      if (pages === 0) ids.push("report-999");
      from = page.nextFrom;
    }
    expect(pages).toBeGreaterThan(1);
    expect(new Set(told).size).toBe(told.length);
    expect([...told].sort()).toEqual([...ids, "report-001"].sort((a, b) => a.localeCompare(b)));

    await expect(access.searchPhrases({ phrases: ["twice a month"], from: 3 })).rejects.toThrow(
      "aren’t kept any more",
    );
    const again = await access.searchPhrases({ phrases: ["twice a month"] });
    expect(again.nextFrom).toBeGreaterThan(0);
    const next = await access.searchPhrases({ phrases: ["twice a month"], from: again.nextFrom });
    expect(next.documents.length).toBeGreaterThan(0);
  });

  // protects=a phrase search reads a candidate Document in bounded batches and counts every Passage read against its text budget, not only Passages matching the phrase, so one very large Document holding two matches stops at the budget rather than reading whole (#3989); fails_when=all Passages of the Document are loaded at once or non-matching Passages are excluded from the budget
  it("refuses a very large candidate Document once the text read passes the budget", async () => {
    const total = 30_000;
    const filler =
      "Along the northern pier, cargo barges unload timber, coal, and stone slabs before dusk while the watchmen check the lanterns. ".repeat(
        8,
      );
    const matching = `${filler} 码头在春季启用了新的电子站牌系统。`;
    const hits = new Set([1, total - 2]);
    let passagesRead = 0;
    let charsRead = 0;
    let maxSpan = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["ledger"],
        documentsNamed: (ids) =>
          ids.map((id) => ({ id, name: "Harbour ledger", kind: "markdown" })),
        phraseDocuments: () => new Set(["ledger"]),
        passagesBetween: (documentId, from, to) => {
          maxSpan = Math.max(maxSpan, to - from + 1);
          const start = Math.max(0, from);
          const end = Math.min(total - 1, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const text = hits.has(position) ? matching : filler;
            batch.push({
              ...passageOf(documentId, "Harbour ledger"),
              passageId: `p-${position}`,
              position,
              text,
            });
          }
          passagesRead += batch.length;
          for (const each of batch) charsRead += each.text.length;
          return batch;
        },
      },
    );
    await expect(access.searchPhrases({ phrases: ["电子站牌系统"] })).rejects.toThrow(
      "too much to look through at once",
    );
    expect(maxSpan).toBeLessThanOrEqual(64);
    expect(charsRead).toBeGreaterThan(MAX_PARTED_CHARS);
    expect(charsRead).toBeLessThanOrEqual(MAX_PARTED_CHARS + 64 * matching.length);
    expect(passagesRead).toBeLessThan(total);
  });

  // protects=a phrase search over many Documents whose total text passes MAX_PARTED_CHARS answers for the Documents read up to the limit, says how many were read of how many and which Documents the per-phrase counts cover, and continues from the next Document on subsequent calls without re-reading earlier ones, even with no Folders and even when the first wave holds zero matches or a Document leaves scope between waves (#3989); fails_when=a multi-Document search over MAX_PARTED_CHARS refuses whole, re-reads earlier Documents, claims no Document holds a phrase before reading them all, or leaks an unshared Document into later counts
  it("pages a phrase search across a large Library past MAX_PARTED_CHARS instead of refusing", async () => {
    const docCount = 24;
    const passagesPerDoc = 100;
    const filler =
      "Along the northern pier, cargo barges unload timber, coal, and stone slabs before dusk while the watchmen check the lanterns. ".repeat(
        80,
      );
    // ~10,000 chars per Passage * 100 Passages = ~1,000,000 chars per Document (~24M total > 16M).
    const ids = Array.from({ length: docCount }, (_, i) => `doc-${String(i).padStart(2, "0")}`);
    const matchingDocs = new Set(["doc-01", "doc-05", "doc-20", "doc-22"]);
    const readCount = new Map<string, number>();
    let reached = [...ids];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        documentsNamed: (asked) =>
          asked.map((id) => ({ id, name: `Harbour ${id}`, kind: "markdown" })),
        phraseDocuments: () => new Set(ids),
        passagesBetween: (documentId, from, to) => {
          if (from === 0) readCount.set(documentId, (readCount.get(documentId) ?? 0) + 1);
          const start = Math.max(0, from);
          const end = Math.min(passagesPerDoc - 1, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const text =
              position === 0 && matchingDocs.has(documentId)
                ? `The spring tides reached berth ${documentId}. ${filler}`
                : filler;
            batch.push({
              ...passageOf(documentId, `Harbour ${documentId}`),
              passageId: `${documentId}-p${position}`,
              position,
              text,
            });
          }
          return batch;
        },
      },
    );

    const first = await access.searchPhrases({ phrases: ["spring tides", "rare lantern"] });
    expect(first.more).toBe(true);
    expect(first.nextFrom).toBeGreaterThan(0);
    expect(first.documents.map((each) => each.documentId)).toEqual(["doc-01", "doc-05"]);
    const coveredFirst = (first.phrases[0]?.documents ?? 0) + (first.phrases[0]?.without ?? 0);
    expect(coveredFirst).toBeGreaterThan(5);
    expect(coveredFirst).toBeLessThan(docCount);
    expect(first.phrases).toEqual([
      { phrase: "spring tides", documents: 2, without: coveredFirst - 2 },
      { phrase: "rare lantern", documents: 0, without: coveredFirst },
    ]);
    expect(first.left).toContain(`Read ${coveredFirst} of ${docCount} Documents so far`);
    expect(first.left).toContain(`from ${first.nextFrom}`);
    // Never claim "No sentence in these Documents holds..." while unscanned Documents remain.
    expect(first.left).not.toContain("No sentence in these Documents holds");

    // Unshare one already-matched Document ("doc-01") before wave 2: wave 2 counts must exclude it.
    reached = reached.filter((id) => id !== "doc-01");
    const second = await access.searchPhrases({
      phrases: ["spring tides", "rare lantern"],
      from: first.nextFrom,
    });
    expect(second.more).toBe(false);
    expect(second.nextFrom).toBeUndefined();
    expect(second.documents.map((each) => each.documentId)).toEqual(["doc-20", "doc-22"]);
    // All remaining 23 reached Documents are now covered: doc-05, doc-20, doc-22 hold "spring tides".
    expect(second.phrases).toEqual([
      { phrase: "spring tides", documents: 3, without: 20 },
      { phrase: "rare lantern", documents: 0, without: 23 },
    ]);
    expect(second.left).toContain("No sentence in these Documents holds “rare lantern”");
    // Already-scanned wave-1 Documents were never re-read from start on wave 2.
    expect(readCount.get("doc-00")).toBe(1);
    expect(readCount.get("doc-05")).toBe(1);

    // Wave 1 with zero matching Documents still advances nextFrom > 0 and finds wave-2 matches.
    const lateOnly = new Set(["doc-22"]);
    const lateAccess = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ids,
        documentsNamed: (asked) =>
          asked.map((id) => ({ id, name: `Harbour ${id}`, kind: "markdown" })),
        phraseDocuments: () => new Set(ids),
        passagesBetween: (documentId, from, to) => {
          const start = Math.max(0, from);
          const end = Math.min(passagesPerDoc - 1, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const text =
              position === 0 && lateOnly.has(documentId)
                ? "The spring tides reached berth 22."
                : filler;
            batch.push({
              ...passageOf(documentId, `Harbour ${documentId}`),
              passageId: `${documentId}-p${position}`,
              position,
              text,
            });
          }
          return batch;
        },
      },
    );
    const wave1 = await lateAccess.searchPhrases({ phrases: ["spring tides"] });
    expect(wave1.documents).toEqual([]);
    expect(wave1.more).toBe(true);
    expect(wave1.nextFrom).toBeGreaterThan(0);
    expect(wave1.left).not.toContain("No sentence in these Documents holds");
    const wave2 = await lateAccess.searchPhrases({
      phrases: ["spring tides"],
      from: wave1.nextFrom,
    });
    expect(wave2.documents.map((each) => each.documentId)).toEqual(["doc-22"]);
    expect(wave2.more).toBe(false);
    expect(wave2.phrases).toEqual([{ phrase: "spring tides", documents: 1, without: 23 }]);

    // Folder-scoped continuation instructs repeating folderIds, unchanged live transcripts don't
    // stall wave progression, and edited Documents drop stale counts without duplicate listings.
    const hashes = new Map(ids.map((id) => [id, "v1"]));
    const editedMatches = new Set(["doc-01", "doc-05", "doc-22"]);
    const liveReads = new Map<string, number>();
    const liveAccess = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ids,
        documentsNamed: (asked) =>
          asked.map((id) => ({
            id,
            name: `Harbour ${id}`,
            kind: "markdown",
            contentHash: hashes.get(id) ?? "v1",
          })),
        refreshLiveTranscripts: () => Promise.resolve([]),
        phraseDocuments: () => new Set(ids),
        passagesBetween: (documentId, from, to) => {
          if (from === 0) liveReads.set(documentId, (liveReads.get(documentId) ?? 0) + 1);
          const start = Math.max(0, from);
          const end = Math.min(passagesPerDoc - 1, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const text =
              position === 0 && editedMatches.has(documentId)
                ? `The spring tides rose at ${documentId}.`
                : filler;
            batch.push({
              ...passageOf(documentId, `Harbour ${documentId}`),
              passageId: `${documentId}-p${position}`,
              position,
              text,
            });
          }
          return batch;
        },
      },
    );
    const p1 = await liveAccess.searchPhrases({
      phrases: ["spring tides"],
      folderIds: ["coast"],
    });
    expect(p1.more).toBe(true);
    expect(p1.left).toContain("folderIds");
    expect(p1.documents.map((each) => each.documentId)).toEqual(["doc-01", "doc-05"]);
    expect(p1.phrases).toEqual([
      {
        phrase: "spring tides",
        documents: 2,
        without: (p1.phrases[0]?.documents ?? 0) + (p1.phrases[0]?.without ?? 0) - 2,
      },
    ]);
    // Edit doc-01 to remove the phrase and edit doc-05 while keeping the phrase.
    editedMatches.delete("doc-01");
    hashes.set("doc-01", "v2");
    hashes.set("doc-05", "v2");
    const p2 = await liveAccess.searchPhrases({
      phrases: ["spring tides"],
      folderIds: ["coast"],
      from: p1.nextFrom,
    });
    expect(p2.more).toBe(false);
    // doc-05 was already told on page 1 so it isn't listed twice; only doc-22 is newly listed.
    expect(p2.documents.map((each) => each.documentId)).toEqual(["doc-22"]);
    // doc-01's removed phrase is no longer counted (only doc-05 and doc-22 hold it now).
    expect(p2.phrases).toEqual([{ phrase: "spring tides", documents: 2, without: 22 }]);
    // Unchanged non-matching doc-00 was not re-read despite refreshLiveTranscripts returning a promise.
    expect(liveReads.get("doc-00")).toBe(1);
  });

  // protects=batched phrase scanning keeps overlap deduplication across batch boundaries so a matching sentence repeated at the end of batch 1 and the start of batch 2 is counted and shown once (#3989); fails_when=a sentence repeated across consecutive batches is reported twice
  it("deduplicates an overlapping matching sentence across a batch boundary", async () => {
    const shared = "The spring tides reached the upper mark.";
    const plain =
      "Cargo barges unloaded timber, coal, and stone slabs along the northern pier before dusk while watchmen checked the moorings.";
    // Build real overlapping Passages so `repeatedStart` sees a genuine boundary overlap.
    const built = buildPassages([
      {
        page: null,
        text: Array.from({ length: 40 }, (_, i) =>
          i === 18 ? `${plain} ${shared}` : `${plain} Entry ${i + 1}.`,
        ).join("\n\n"),
      },
    ]);
    const pairAt = built.findIndex(
      (each, i) => each.text.includes(shared) && (built[i + 1]?.text.includes(shared) ?? false),
    );
    expect(pairAt).toBeGreaterThanOrEqual(0);
    const left = built[pairAt]?.text ?? "";
    const right = built[pairAt + 1]?.text ?? "";
    const total = 70;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["ledger"],
        documentsNamed: (ids) =>
          ids.map((id) => ({ id, name: "Harbour ledger", kind: "markdown" })),
        phraseDocuments: () => new Set(["ledger"]),
        passagesBetween: (documentId, from, to) => {
          const start = Math.max(0, from);
          const end = Math.min(total - 1, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const text = position === 63 ? left : position === 64 ? right : plain;
            batch.push({
              ...passageOf(documentId, "Harbour ledger"),
              passageId: `p-${position}`,
              position,
              text,
            });
          }
          return batch;
        },
      },
    );
    const found = await access.searchPhrases({ phrases: ["spring tides"] });
    expect(found.documents).toHaveLength(1);
    expect(found.documents[0]?.sentences).toHaveLength(1);
    expect(found.documents[0]?.sentences?.[0]?.quote).toBe(shared);
    expect(found.documents[0]?.more).toBeUndefined();
  });

  // protects=a phrase search ends a Document only on an empty batch, so a Document whose Passage positions have gaps is still read to its end rather than stopping on the first short batch (#3989); fails_when=a short batch caused by a gap stops the scan before later matching Passages
  it("reads a Document whose Passage positions have gaps to its end", async () => {
    const stored = [
      { position: 0, text: "Opening harbour log with no match." },
      { position: 1, text: "Second entry with routine mooring notes." },
      { position: 5, text: "Entry after a small gap with routine notes." },
      { position: 65, text: "Late entry: the spring tides crested at dawn." },
      { position: 68, text: "Final entry: the spring tides ebbed before noon." },
    ];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["gapped"],
        documentsNamed: (ids) => ids.map((id) => ({ id, name: "Gapped log", kind: "markdown" })),
        phraseDocuments: () => new Set(["gapped"]),
        passagesBetween: (documentId, from, to) =>
          stored
            .filter((each) => each.position >= from && each.position <= to)
            .map((each) => ({
              ...passageOf(documentId, "Gapped log"),
              passageId: `p-${each.position}`,
              position: each.position,
              text: each.text,
            })),
      },
    );
    const found = await access.searchPhrases({ phrases: ["spring tides"] });
    expect(found.documents).toHaveLength(1);
    expect(found.documents[0]?.sentences?.map((each) => each.quote)).toEqual([
      "Late entry: the spring tides crested at dawn.",
      "Final entry: the spring tides ebbed before noon.",
    ]);
  });

  // protects=a search names as not read only the Documents it searched, never one filed in its Folder while it ran; fails_when=a Document added during the search is counted and named as one it couldn't read
  it("names as not read only the Documents a search searched", async () => {
    let reached = ["tides"];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        withoutPassages: (ids) =>
          ids.flatMap((id) =>
            id === "late" ? [{ id, name: "Late", status: "queued" as const }] : [],
          ),
        search: async () => {
          reached = ["tides", "late"];
          return [passageOf("tides", "Tides")];
        },
      },
    );
    const found = await access.search({ query: "spring tides" });
    expect(found.passages.map((each) => each.documentId)).toEqual(["tides"]);
    expect(found.unread).toBeUndefined();
  });

  // protects=a search computes scope only once when reachVersion is unchanged across searchPage, and recomputes and excludes unshared Documents as soon as reachVersion advances (#3989, #3412); fails_when=scopeOf always runs twice even when nothing changed, or stale Documents leak after reachVersion changes
  it("skips redundant scope recompute when reachVersion is unchanged and recomputes when it changes", async () => {
    let version = 1;
    let reached = ["tides", "rivers"];
    let scopeCalls = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        reachVersion: () => version,
        documentsIn: (folderIds) => {
          if (folderIds.length === 1 && folderIds[0] === NOT_IN_A_FOLDER_ID) return [];
          scopeCalls += 1;
          return reached;
        },
        searchPage: async (_query, documentIds) => {
          const ids = documentIds();
          return {
            passages: ids.map((id) => ({ ...passageOf(id, id), matched: 1, matches: true })),
            results: ids.length,
            matchedPassages: ids.length,
            matchedDocuments: ids.length,
            unmatched: [],
          };
        },
      },
    );

    const steady = await access.search({ query: "spring tides" });
    expect(steady.passages.map((each) => each.documentId)).toEqual(["tides", "rivers"]);
    expect(scopeCalls).toBe(1);

    scopeCalls = 0;
    let mutateDuringSearch = true;
    const changing = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        reachVersion: () => version,
        documentsIn: (folderIds) => {
          if (folderIds.length === 1 && folderIds[0] === NOT_IN_A_FOLDER_ID) return [];
          scopeCalls += 1;
          return reached;
        },
        searchPage: async (_query, documentIds) => {
          if (mutateDuringSearch) {
            mutateDuringSearch = false;
            reached = ["tides"];
            version += 1;
          }
          const ids = documentIds();
          return {
            passages: ids.map((id) => ({ ...passageOf(id, id), matched: 1, matches: true })),
            results: ids.length,
            matchedPassages: ids.length,
            matchedDocuments: ids.length,
            unmatched: [],
          };
        },
      },
    );

    const narrowed = await changing.search({ query: "spring tides" });
    expect(narrowed.passages.map((each) => each.documentId)).toEqual(["tides"]);
    expect(scopeCalls).toBe(2);
  });
});

describe("a call that waits while what the agent reaches changes (#3458 review)", () => {
  // protects=a search tells only Passages of Documents the agent still reaches once it ends: one the User filed elsewhere during it isn't given; fails_when=the results are read with the grant as it was when the search began
  it("tells search results only from what the agent reaches once the search ends", async () => {
    let reached = ["tides", "rivers"];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        search: async () => {
          reached = ["tides"];
          return [passageOf("tides", "Tides"), passageOf("rivers", "Rivers")];
        },
      },
    );
    const found = await access.search({ query: "spring tides" });
    expect(found.passages.map((each) => each.documentId)).toEqual(["tides"]);
  });

  // protects=a share of everything narrowed to one Folder while a search waits gives nothing from outside the new share, and its line says there is more as the share is now (#3544); fails_when=the results or the line are read with the share as it was when the search began
  it("tells, of all narrowed during the search, only what the new share reaches", async () => {
    let share = [ALL_SHARED_ID];
    let narrows = false;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: share,
          createdAt: AT,
          propose: false,
        }),
        folders: () => [
          { id: "coast", name: "Coast", parentId: null, keepInside: false },
          { id: "finance", name: "Finance", parentId: null, keepInside: false },
        ],
        documentsIn: (folderIds) => [
          ...(folderIds.includes("coast") ? ["tides"] : []),
          ...(folderIds.includes("finance") ? ["budget"] : []),
        ],
        search: async () => {
          if (narrows) share = ["coast"];
          return [passageOf("tides", "Tides"), passageOf("budget", "Budget")];
        },
      },
    );
    const before = await access.search({ query: "spring tides" });
    expect(before.passages.map((each) => each.documentId)).toEqual(["tides", "budget"]);
    expect(before.notShared).toBeUndefined();
    narrows = true;
    const found = await access.search({ query: "spring tides" });
    expect(found.passages.map((each) => each.documentId)).toEqual(["tides"]);
    expect(found.notShared).toBe(translate("en", "agents.notShared"));
    expect(JSON.stringify(found)).not.toMatch(/Budget|Finance/);
  });

  // protects=an Answer written from a Document the User took from the agent while it was written isn't given to the agent; fails_when=the Answer and its quotes are handed over with the grant as it was when the Question was asked
  it("gives no Answer that read a Document the agent no longer reaches once it is written", async () => {
    let reached = ["tides", "rivers"];
    const quoted: MarkedCitation = {
      marker: 1,
      passageId: "rivers-1",
      documentId: "rivers",
      documentName: "Rivers",
      contentHash: "v1",
      pageFrom: null,
      pageTo: null,
      location: null,
      quote: "Gulls nest on the cliffs.",
      check: "found",
      checkReason: null,
    };
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        answer: async () => {
          reached = ["tides"];
          return {
            asked: true,
            status: "done",
            markdown: "Gulls nest on the cliffs [^1].",
            citations: [quoted],
            read: ["rivers"],
            error: null,
            service: null,
          };
        },
      },
    );
    await expect(access.ask({ question: "Where do gulls nest?" })).rejects.toMatchObject({
      problem: "outside-scope",
      message: translate("en", "agents.problem.reachChanged"),
    });
  });

  // protects=an Answer is given only while the agent reaches every Document it read, cited or not: its text can say what a Passage it read but didn't cite holds (#3458 review); fails_when=the reach is checked against its Citations alone, and an Answer that read an uncited Document the User took away is handed over
  it("gives no Answer that read, uncited, a Document the agent no longer reaches", async () => {
    let reached = ["tides", "rivers"];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => reached,
        answer: async () => {
          reached = ["tides"];
          return {
            asked: true,
            status: "done",
            markdown: "Gulls nest on the cliffs.",
            citations: [],
            read: ["tides", "rivers"],
            error: null,
            service: null,
          };
        },
      },
    );
    await expect(access.ask({ question: "Where do gulls nest?" })).rejects.toMatchObject({
      problem: "outside-scope",
      message: translate("en", "agents.problem.reachChanged"),
    });
  });

  // protects=check_mind tells what a Document says only while the agent reaches it once the Note's record is read: one the User filed elsewhere while the record was read is read again without it, and none of its words go out (#3458 review); fails_when=the quotes and says of the record are handed over with the reach the agent had before the record was read
  it("reads the check's record again when what the agent reaches changed while it was read", async () => {
    let reached = ["tides"];
    const reads: string[][] = [];
    const contradicted = {
      kind: "sentence" as const,
      text: "Neap tides have the largest range.",
      origin: "other" as const,
      result: "contradicted" as const,
      reason: null,
      row: "look" as const,
      says: "Tides says the spring tide's range is the largest.",
      evidence: {
        name: "Tides",
        file: "Tides.md",
        deleted: false,
        size: null,
        sha256: null,
        location: "§ Tides",
        quote: null,
      },
      judgedOn: {
        passageId: "tides-1",
        documentId: "tides",
        quote: "The range of a spring tide is the largest of the month.",
      },
      toCite: null,
      check: { model: null, at: AT, scope: { folderId: "coast", widened: false } },
      scope: { folderId: "coast", widened: false },
    };
    const dropping = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        documentsIn: () => reached,
        checkRecord: async (_mindId, reach) => {
          reads.push([...reach]);
          // Read as the agent reaches now: Tides moves out of Coast as the first read ends.
          const sentences = reach.has("tides") ? [contradicted] : [];
          reached = ["harbour"];
          return { models: [], sentences };
        },
      },
    );
    const checked = await dropping.checkMind({ mindId: "note" });
    expect(reads).toEqual([["tides"], ["harbour"]]);
    expect(checked).toMatchObject({ needLook: 0, claims: [] });
    expect(JSON.stringify(checked)).not.toContain("Tides says");
  });

  // protects=checkedNote formats matching scoped Library evidence with sourceWords/libraryRow and strips any Library evidence whose version mismatches the current grant or whose source is not scoped (#2525); fails_when=the version or source guard on LIBRARY_FACTS evidence is removed or raw "library-facts" leaks
  it("formats matching scoped Library evidence and strips mismatched or non-scoped Library evidence", async () => {
    const lists = libraryLists({
      source: { kind: "scope", name: "Coast", more: 0 },
      documents: [],
      folders: [{ id: "coast", name: "Coast", parentId: null }],
      folderOf: new Map(),
      tagNames: new Map(),
      notes: [],
    });
    const version = libraryVersion(lists);
    const makeSentence = (
      text: string,
      contentHash: string,
      source:
        | { kind: "scope"; name: string; more: number }
        | { kind: "library" }
        | { kind: "left-out"; folders: number },
    ) => ({
      kind: "sentence" as const,
      text,
      origin: "other" as const,
      result: "contradicted" as const,
      reason: null,
      row: "look" as const,
      says: `Explanation for ${text}`,
      evidence: {
        name: LIBRARY_FACTS,
        file: null,
        deleted: true,
        size: null,
        sha256: contentHash,
        location: "Your Library",
        quote: null,
      },
      judgedOn: {
        passageId: null,
        documentId: LIBRARY_FACTS,
        documentName: LIBRARY_FACTS,
        contentHash,
        pageFrom: null,
        pageTo: null,
        location: {
          kind: "library" as const,
          source,
          fact: { kind: "documents" as const, count: 1 },
        },
        quote: "",
      },
      toCite: null,
      check: { model: null, at: AT, scope: { folderId: "coast", widened: false } },
      scope: { folderId: "coast", widened: false },
    });

    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        libraryLists: () => lists,
        checkRecord: async () => ({
          models: [],
          sentences: [
            makeSentence("Scoped current.", version, { kind: "scope", name: "Coast", more: 0 }),
            makeSentence("Scoped stale.", "different-version", {
              kind: "scope",
              name: "Coast",
              more: 0,
            }),
            makeSentence("Whole library.", version, { kind: "library" }),
            makeSentence("Left-out wall.", version, { kind: "left-out", folders: 1 }),
          ],
        }),
      },
    );

    const checked = await access.checkMind({ mindId: "note" });
    expect(checked.claims).toEqual([
      {
        sentence: "Scoped current.",
        group: "needLook",
        result: "contradicted",
        reason: null,
        says: "Explanation for Scoped current.",
        document: "“Coast”",
        location: "“Coast”: 1 Document",
        quote: null,
        cite: null,
      },
      {
        sentence: "Scoped stale.",
        group: "needLook",
        result: "contradicted",
        reason: null,
        says: null,
        document: null,
        location: null,
        quote: null,
        cite: null,
      },
      {
        sentence: "Whole library.",
        group: "needLook",
        result: "contradicted",
        reason: null,
        says: null,
        document: null,
        location: null,
        quote: null,
        cite: null,
      },
      {
        sentence: "Left-out wall.",
        group: "needLook",
        result: "contradicted",
        reason: null,
        says: null,
        document: null,
        location: null,
        quote: null,
        cite: null,
      },
    ]);
  });

  // protects=checkedNote re-reads the check record when the agent's Library lists version changes mid-read even while document reach (`checkReach`) stays identical (#2525); fails_when=the `nowLib === libVersion` loop condition is removed
  it("reads the check's record again when Library lists change while document reach stays the same", async () => {
    const listsA = libraryLists({
      source: { kind: "scope", name: "Coast", more: 0 },
      documents: [],
      folders: [{ id: "coast", name: "Coast", parentId: null }],
      folderOf: new Map(),
      tagNames: new Map(),
      notes: [{ name: "Before", folderId: "coast" }],
    });
    const listsB = libraryLists({
      source: { kind: "scope", name: "Coast", more: 0 },
      documents: [],
      folders: [{ id: "coast", name: "Coast", parentId: null }],
      folderOf: new Map(),
      tagNames: new Map(),
      notes: [{ name: "After", folderId: "coast" }],
    });
    const versionA = libraryVersion(listsA);
    const versionB = libraryVersion(listsB);
    expect(versionA).not.toBe(versionB);

    let current = listsA;
    const seenLibVersions: (string | null | undefined)[] = [];
    const access = accessChecking(
      async () => CHECKED,
      () => 0,
      {
        // Document reach stays identical across every read.
        documentsIn: () => ["tides"],
        libraryLists: () => current,
        checkRecord: async (_mindId, _reach, libVersion) => {
          seenLibVersions.push(libVersion);
          // Mutate only the granted Library lists during the first read; document reach never changes.
          const firstRead = current === listsA;
          current = listsB;
          return {
            models: [],
            sentences: firstRead
              ? [
                  {
                    kind: "sentence" as const,
                    text: "There is 1 other Note.",
                    origin: "other" as const,
                    result: "contradicted" as const,
                    reason: null,
                    row: "look" as const,
                    says: "Old count from Before.",
                    evidence: null,
                    judgedOn: null,
                    toCite: null,
                    check: { model: null, at: AT, scope: { folderId: "coast", widened: false } },
                    scope: { folderId: "coast", widened: false },
                  },
                ]
              : [],
          };
        },
      },
    );

    const checked = await access.checkMind({ mindId: "note" });
    expect(seenLibVersions).toEqual([versionA, versionB]);
    expect(checked).toMatchObject({ needLook: 0, claims: [] });
    expect(JSON.stringify(checked)).not.toContain("Old count from Before");
  });
});

describe("a long Note's draw while what its check reaches changes (#3946)", () => {
  const NOTE: Mind = {
    id: "note",
    title: "Station notes",
    autoTitle: "",
    kind: "note",
    createdAt: AT,
    updatedAt: AT,
    folderId: "coast",
  };
  const rivers = { ...passageOf("rivers", "Rivers"), text: "Gulls nest on the river cliffs." };
  /**
   * A check's draw of one sentence citing Rivers, with what the agent reaches as `reach` gives it
   * when the draw's search ends.
   */
  async function drawn(reach: () => { folderIds: string[]; documents: string[] }) {
    let searching = false;
    const now = () =>
      searching ? reach() : { folderIds: ["coast"], documents: ["tides", "rivers"] };
    const givenBack: string[] = [];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Claude Code",
          folderIds: now().folderIds,
          createdAt: AT,
          propose: false,
        }),
        documentsIn: () => now().documents,
        minds: () => [NOTE],
        libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
          libraryLists({
            source,
            documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
            folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
            folderOf: new Map(),
            tagNames: new Map(),
            notes: mindIds.map((id) => ({ name: id, folderId: null })),
          }),
        checkTask: () => ({
          ok: true,
          value: {
            task: "stations.1",
            sentences: [{ n: 1, text: "Gulls nest on the river cliffs." }],
            drawn: {
              cited: [
                [
                  {
                    documentName: "Rivers",
                    documentId: "rivers",
                    passageId: "rivers-1",
                    quote: rivers.text,
                  },
                ],
              ],
              documentIds: ["tides", "rivers"],
            },
          },
        }),
        passage: (passageId) => (passageId === "rivers-1" ? rivers : null),
        citing: {
          citeQuote: (passageId, quote) => ({
            passageId,
            documentId: "rivers",
            documentName: "Rivers",
            contentHash: "v1",
            pageFrom: null,
            pageTo: null,
            location: null,
            quote,
            check: "found",
            checkReason: null,
          }),
          locate: () => null,
        },
        citations: {
          find: () => null,
          near: () => [],
          mint: (pairingId) => ({
            token: "rv1",
            pairingId,
            passageId: "rivers-1",
            documentId: "rivers",
            documentName: "Rivers",
            contentHash: "v1",
            pageFrom: null,
            pageTo: null,
            location: null,
            quote: rivers.text,
          }),
          documentsOf: () => new Set(),
        },
        search: async () => {
          searching = true;
          return [passageOf("tides", "Tides"), rivers];
        },
        giveBack: (task) => {
          givenBack.push(task);
        },
      },
      { kind: "check", mindId: NOTE.id, tools: CHECK_RUN_TOOLS, share: newCheckShare() },
    );
    const result = await access.checkMindYourself({ mindId: NOTE.id }).then(
      (task) => ({ task, refused: null }),
      (error: unknown) => ({ task: null, refused: error }),
    );
    return { ...result, givenBack };
  }

  // protects=a draw sends only Passages, and the [cite:…] of quotes in them, of Documents the agent reaches once its search ends, the sentence keeping its place with fewer, and as before when nothing changed; fails_when=a Document the User took from the agent during the search is still sent, or its quote's [cite:…]
  it("sends nothing of a Document the agent stopped reaching during the draw's search", async () => {
    const before = await drawn(() => ({ folderIds: ["coast"], documents: ["tides", "rivers"] }));
    expect(before.task?.passages?.map((each) => each.documentId)).toEqual(["rivers", "tides"]);
    expect(before.task?.sentences[0]?.cited).toHaveLength(1);

    const after = await drawn(() => ({ folderIds: ["coast"], documents: ["tides"] }));
    expect(after.refused).toBeNull();
    expect(after.task?.sentences.map((each) => each.n)).toEqual([1]);
    expect(after.task?.passages?.map((each) => each.documentId)).toEqual(["tides"]);
    expect(after.task?.sentences[0]?.cited).toBeUndefined();
    expect(JSON.stringify(after.task)).not.toMatch(/Rivers|rivers-1|rv1/);
    expect(after.givenBack).toEqual([]);
  });

  // protects=a draw whose Note the agent no longer reaches once its search ends is refused as any Tool refuses, and gives its sentences back for another run; fails_when=the draw is sent, or its sentences stay with a run that was refused them
  it("refuses a draw of a Note the agent stopped reaching during its search, and gives it back", async () => {
    const after = await drawn(() => ({ folderIds: [], documents: [] }));
    expect(after.task).toBeNull();
    expect(after.refused).toBeInstanceOf(AgentRefusedError);
    expect(after.givenBack).toEqual(["stations.1"]);
  });
});

describe("a check pressed on something in no Folder (#4292)", () => {
  async function pressed(checksAFile: boolean) {
    const target: Mind = {
      id: "harbor",
      title: "Harbor",
      autoTitle: "",
      kind: "note",
      createdAt: AT,
      updatedAt: AT,
      folderId: null,
    };
    const checkTask = vi.fn(() => {
      throw new Error("drawn");
    });
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        minds: () => [],
        fileCheckTarget: (id) => (id === target.id ? target : undefined),
        checksAFile: () => checksAFile,
        libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
          libraryLists({
            source,
            documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
            folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
            folderOf: new Map(),
            tagNames: new Map(),
            notes: mindIds.map((id) => ({ name: id, folderId: null })),
          }),
        checkTask,
      },
      { kind: "check", mindId: target.id, tools: CHECK_RUN_TOOLS, share: newCheckShare() },
    );
    const refused = await access.checkMindYourself({ mindId: target.id }).then(
      () => null,
      (error: unknown) => error,
    );
    return { refused, drawn: checkTask.mock.calls.length };
  }

  // protects=a check run's own grant admits a Note pressed in no Folder, never a file in none, whose check would send a Document never given; fails_when=the file is drawn for the AI
  it("refuses a file in no Folder the AI doesn't reach, and draws a Note in none", async () => {
    const file = await pressed(true);
    expect(file.refused).toMatchObject({ problem: "not-found" });
    expect(file.drawn).toBe(0);

    const note = await pressed(false);
    expect(note.drawn).toBe(1);
  });
});

describe("an example the User asks their AI in (#3791)", () => {
  const EXAMPLE = "credit-paper";
  const askedIn = (pairingId: string): KeptRequest => ({
    id: "request",
    pairingId,
    mindId: EXAMPLE,
    title: "Draft: credit committee paper",
    sentences: [],
    text: "",
    named: null,
    createdAt: AT,
    readAt: null,
  });
  const exampleAccess = (
    asked: readonly KeptRequest[],
    grant?: RunGrant,
    overrides: Partial<AgentAccessDeps> = {},
  ) =>
    accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        exampleNotes: () => [EXAMPLE],
        exampleDocuments: (mindId) => (mindId === EXAMPLE ? ["credit-results"] : null),
        requests: {
          ofPairing: () => [],
          markRead: () => null,
          forMind: (mindId) => (mindId === EXAMPLE ? [...asked] : []),
        },
        search: async (_query, documentIds) =>
          documentIds.map((documentId) => passageOf(documentId, documentId)),
        ...overrides,
      },
      grant,
    );
  /** A Folder that keeps its work inside it, which the User filed the example's `what` in. */
  const behindAWall = (what: "note" | "documents"): Partial<AgentAccessDeps> => ({
    folders: () => [
      { id: "coast", name: "Coast", parentId: null, keepInside: false },
      { id: "vault", name: "Vault", parentId: null, keepInside: true },
    ],
    wallOf: (folderId) => (folderId === "vault" ? "vault" : null),
    documentsIn: (folderIds) =>
      folderIds.includes("vault") ? (what === "documents" ? ["credit-results"] : []) : ["tides"],
    minds: () => [exampleMind(what === "note" ? "vault" : null)],
  });
  const exampleMind = (folderId: string | null): Mind => ({
    id: EXAMPLE,
    title: "Draft: credit committee paper",
    autoTitle: "",
    kind: "note",
    createdAt: AT,
    updatedAt: AT,
    folderId,
  });
  const searched = async (access: ReturnType<typeof exampleAccess>) =>
    (await access.search({ query: "gross margin" })).passages.map((each) => each.documentId);

  // protects=a connection the User shared no Folders with reads nothing, the example included, so it is never offered in the example only to refuse there; fails_when=a lend reaches a connection given no Folders
  it("lends nothing to a connection given no Folders", () => {
    const deps = {
      exampleNotes: () => [EXAMPLE],
      exampleDocuments: () => ["credit-results"],
      requests: { forMind: () => [askedIn("pairing")], ofPairing: () => [], markRead: () => null },
      minds: () => [exampleMind(null)],
      folders: () => [],
      wallOf: () => null,
      documentsIn: () => [],
    };
    expect(lentExamples(deps, { id: "pairing", folderIds: [] }).mindIds.size).toBe(0);
    const lent = lentExamples(deps, { id: "pairing", folderIds: [ALL_SHARED_ID] });
    expect([...lent.mindIds]).toEqual([EXAMPLE]);
    expect(lent.documentIds).toEqual(["credit-results"]);
    // About to be asked in it, the example is lent before any request is kept.
    const ahead = { ...deps, requests: { ...deps.requests, forMind: () => [] } };
    expect([...lentExamples(ahead, { id: "pairing", folderIds: [ALL_SHARED_ID] }).mindIds]).toEqual(
      [],
    );
    expect([
      ...lentExamples(ahead, { id: "pairing", folderIds: [ALL_SHARED_ID] }, { askedIn: EXAMPLE })
        .mindIds,
    ]).toEqual([EXAMPLE]);
  });

  // protects=a call reads what is lent once, not once per Note or Transcript it weighs: a Library of many Notes stays as quick to list with the examples kept as without; fails_when=the examples' requests are read again for every Note a call lists
  it("reads what is lent once a call, however many Notes it lists", async () => {
    // Given all, the connection weighs each Note in no Folder, the User's and the example's.
    const notes = (count: number): Mind[] => [
      exampleMind(null),
      ...Array.from({ length: count }, (_, at) => ({
        ...exampleMind(null),
        id: `note-${at}`,
        title: `Tide note ${at}`,
      })),
    ];
    const readsFor = async (count: number) => {
      let reads = 0;
      const access = exampleAccess([askedIn("pairing")], undefined, {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: [ALL_SHARED_ID],
          createdAt: AT,
          propose: false,
        }),
        folders: () => [{ id: "coast", name: "Coast", parentId: null, keepInside: false }],
        minds: () => notes(count),
        mindBlocks: (_mindId, look) => look(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
        requests: {
          ofPairing: () => [],
          markRead: () => null,
          forMind: (mindId) => {
            reads += 1;
            return mindId === EXAMPLE ? [askedIn("pairing")] : [];
          },
        },
      });
      await access.listMinds();
      return reads;
    };
    expect(await readsFor(2)).toBe(1);
    expect(await readsFor(200)).toBe(1);
  });

  // protects=a lend is the example's Note and its own Documents: a meeting the User recorded in the example is theirs, so no lend sends its Transcript, and no background summary of it can reach an agent through the example; fails_when=asking in the example makes the Transcript of a meeting recorded there readable
  it("never lends the Transcript of a meeting recorded in the example", async () => {
    const access = exampleAccess([askedIn("pairing")], undefined, {
      admit: (pairingId) => ({
        id: pairingId,
        name: "Codex",
        folderIds: [ALL_SHARED_ID],
        createdAt: AT,
        propose: false,
      }),
      minds: () => [exampleMind(null)],
      documentsIn: () => ["tides", "example-call"],
      noteTranscripts: () => [
        { mindId: EXAMPLE, documentId: "example-call", kind: null, startedAt: null },
      ],
    });
    expect(await searched(access)).toEqual(["tides", "credit-results"]);
  });

  // protects=the examples reach no connection the User didn't ask in one of them, so a search of their own Library never brings the app's examples; fails_when=an example's Documents are searched with no request from it
  it("lends nothing to a connection never asked in one", async () => {
    expect(await searched(exampleAccess([]))).toEqual(["tides"]);
    expect(await searched(exampleAccess([askedIn("another")]))).toEqual(["tides"]);
  });

  // protects=asking from the example's own input reaches the example's Note and Documents, as its first answer needs; fails_when=the example stays out of reach for the request the User typed there
  it("lends the example to a connection asked there, by a request or a run started from it", async () => {
    expect(await searched(exampleAccess([askedIn("pairing")]))).toEqual([
      "tides",
      "credit-results",
    ]);
    const run: RunGrant = {
      kind: "conversation",
      tools: CONVERSATION_TOOLS,
      front: { mindId: EXAMPLE, selection: null, words: "What was the margin?", folder: null },
    };
    expect(await searched(exampleAccess([], run))).toEqual(["tides", "credit-results"]);
  });

  // protects=a Folder that keeps its work inside it is shared only on its own: an example the User filed behind one, or its Documents, is never lent by a request made in it before; fails_when=the example's Note or Documents are read through the wall
  it("lends nothing the User filed behind a work wall", async () => {
    const asked = [askedIn("pairing")];
    expect(await searched(exampleAccess(asked, undefined, behindAWall("documents")))).toEqual([
      "tides",
    ]);
    const walledNote = exampleAccess(asked, undefined, behindAWall("note"));
    expect(await searched(walledNote)).toEqual(["tides"]);
  });

  // protects=a reply in a fresh example Note persists and re-hydrates its example Document Citations without polluting grantless access, and a reply check grant lends the example Note (#3889); fails_when=example Note reply citations drop to not-found or leak into grantless access
  it("persists and hydrates reply Citations for a fresh example Note via askedIn and lends on reply check grant (#3889)", async () => {
    const examplePassage = passageOf("credit-results", "credit-results");
    const exampleQuote = examplePassage.text;
    const sharedCites = new Map<string, AgentCitation>();
    const passageCites = createPassageCiteRegistry();
    const overrides: Partial<AgentAccessDeps> = {
      exampleNotes: () => [EXAMPLE],
      exampleDocuments: (mindId) => (mindId === EXAMPLE ? ["credit-results"] : null),
      requests: { ofPairing: () => [], markRead: () => null, forMind: () => [] },
      search: async (_query, documentIds) =>
        documentIds.map((documentId) => passageOf(documentId, documentId)),
      passage: (id) => (id === examplePassage.passageId ? examplePassage : null),
      liveDocuments: () => [
        { id: "tides", name: "Tides", contentHash: "h-tides" },
        { id: "credit-results", name: "Credit Results", contentHash: examplePassage.contentHash },
      ],
      citing: {
        locate: () => null,
        citeQuote: (passageId, quote) =>
          passageId === examplePassage.passageId && quote === exampleQuote
            ? {
                passageId: examplePassage.passageId,
                documentId: "credit-results",
                documentName: "Credit Results",
                contentHash: examplePassage.contentHash,
                pageFrom: examplePassage.pageFrom,
                pageTo: examplePassage.pageTo,
                location: null,
                quote,
                check: "found",
                checkReason: null,
              }
            : null,
      },
      recheck: ({ documentId, quote }) => ({
        check: documentId === "credit-results" && quote === exampleQuote ? "found" : "not-found",
        checkReason: null,
        passageId: examplePassage.passageId,
        contentHash: examplePassage.contentHash,
        pageFrom: examplePassage.pageFrom,
        pageTo: examplePassage.pageTo,
        location: null,
      }),
      citations: {
        documentsOf: () => new Set(),
        find: (_pairingId, token) => sharedCites.get(token) ?? null,
        near: () => [],
        mint: (pairingId, citation) => {
          const minted: AgentCitation = {
            token: "ex9k2m4p",
            pairingId,
            passageId: citation.passageId,
            documentId: citation.documentId,
            documentName: citation.documentName,
            contentHash: citation.contentHash,
            pageFrom: citation.pageFrom,
            pageTo: citation.pageTo,
            location: citation.location,
            quote: citation.quote,
          };
          sharedCites.set(minted.token, minted);
          return minted;
        },
      },
      passageCites,
    };

    const runGrant: RunGrant = {
      kind: "conversation",
      tools: CONVERSATION_TOOLS,
      front: { mindId: EXAMPLE, selection: null, words: "What was the margin?", folder: null },
    };
    const runAccess = accessAnswering({ asked: false, reason: "not-ready" }, overrides, runGrant);
    const found = await runAccess.search({ query: "gross margin", cited: true });
    const creditPassage = found.passages.find((each) => each.documentId === "credit-results");
    const handle = creditPassage?.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? "";
    expect(handle).not.toBe("");

    // Persisting and hydrating with askedIn: EXAMPLE resolves the example Document Citation.
    const scopedAccess = accessAnswering(
      { asked: false, reason: "not-ready" },
      overrides,
      undefined,
      EXAMPLE,
    );
    const persisted = scopedAccess.persistReplyCitations(`Revenue rose. ${handle}`);
    expect(persisted.reply).toBe("Revenue rose. [cite:ex9k2m4p]");
    expect(persisted.citations).toEqual([]);
    const hydrated = scopedAccess.citationsNow(["ex9k2m4p"]);
    expect(hydrated[0]?.citation).toMatchObject({
      check: "found",
      documentId: "credit-results",
    });

    // Grantless access without askedIn keeps the example Document outside reach on both persist and hydrate,
    // stripping the out-of-scope handle without storing a synthetic not-found Citation (#4065).
    const grantlessAccess = accessAnswering({ asked: false, reason: "not-ready" }, overrides);
    const grantlessPersisted = grantlessAccess.persistReplyCitations(`Revenue rose. ${handle}`);
    expect(grantlessPersisted.reply).toBe("Revenue rose.");
    expect(grantlessPersisted.citations).toEqual([]);
    const grantlessHydrated = grantlessAccess.citationsNow(["ex9k2m4p"]);
    expect(grantlessHydrated[0]).toMatchObject({
      report: { check: "unknown" },
      citation: null,
    });

    // Reply check grant lends the example Note through grant.reply.scopeMindId.
    const checkGrant: RunGrant = {
      kind: "check",
      mindId: "reply:turn-1",
      reply: { turnId: "turn-1", scopeMindId: EXAMPLE },
      tools: CHECK_RUN_TOOLS,
    };
    const lentForReplyCheck = lentExamples(
      {
        exampleNotes: () => [EXAMPLE],
        exampleDocuments: (mindId) => (mindId === EXAMPLE ? ["credit-results"] : null),
        requests: { ofPairing: () => [], markRead: () => null, forMind: () => [] },
        minds: () => [exampleMind(null)],
        folders: () => [],
        wallOf: () => null,
        documentsIn: () => [],
      },
      { id: "pairing", folderIds: [ALL_SHARED_ID] },
      { grant: checkGrant },
    );
    expect([...lentForReplyCheck.mindIds]).toEqual([EXAMPLE]);
    expect(lentForReplyCheck.documentIds).toEqual(["credit-results"]);
  });

  // protects=#3961 item 2: a search failure while drawing the next shared batch after landJudged wrote marks returns the committed report with the search failure named, and never counts toward report_check refusals; fails_when=drawShared rethrows after marks landed or increments report refusal count
  it("returns the committed report and names the search failure when drawShared fails after marks land", async () => {
    const note: Mind = {
      id: "note-draw-fail",
      title: "Draw fail note",
      autoTitle: "",
      kind: "note",
      createdAt: AT,
      updatedAt: AT,
      folderId: "coast",
    };
    const share = {
      ...newCheckShare(),
      all: new Set(["s1", "s2"]),
      left: 2,
    };
    let searchCalls = 0;
    let drawCalls = 0;
    let refusalCalls = 0;
    const reportedErrors: unknown[] = [];
    const onRepeated = vi.fn();
    const checkGrant: RunGrant = {
      kind: "check",
      mindId: note.id,
      tools: CHECK_RUN_TOOLS,
      share,
      onRepeated,
    };
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        minds: () => [note],
        documentsIn: () => ["doc-1"],
        libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
          libraryLists({
            source,
            documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
            folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
            folderOf: new Map(),
            tagNames: new Map(),
            notes: mindIds.map((id) => ({ name: id, folderId: null })),
          }),
        search: async () => {
          searchCalls += 1;
          if (searchCalls >= 2) throw new Error("Search index failed.");
          return [];
        },
        checkTask: (_mindId, _reach, _every, _lib, draw) => {
          drawCalls += 1;
          if (drawCalls === 1) {
            draw?.share.tasks.set("t1", { numbers: [1], lines: ["s1"], givenBack: false });
            draw?.share.held.set("s1", "t1");
            if (draw) draw.share.left = 1;
            return {
              ok: true,
              value: {
                task: "t1",
                sentences: [{ n: 1, text: "First sentence." }],
                drawn: { cited: [[]], documentIds: ["doc-1"] },
              },
            };
          }
          draw?.share.tasks.set("t2", { numbers: [2], lines: ["s2"], givenBack: false });
          draw?.share.held.set("s2", "t2");
          if (draw) draw.share.left = 0;
          return {
            ok: true,
            value: {
              task: "t2",
              sentences: [{ n: 2, text: "Second sentence." }],
              drawn: { cited: [[]], documentIds: ["doc-1"] },
            },
          };
        },
        giveBack: (task, currentShare) => {
          const entry = currentShare.tasks.get(task);
          if (entry) entry.givenBack = true;
          for (const [line, holder] of currentShare.held) {
            if (holder === task) {
              currentShare.held.delete(line);
              currentShare.left += 1;
            }
          }
        },
        landJudged: () => ({
          ok: true,
          value: {
            marked: 1,
            unconfirmed: [],
            unreported: [],
            unknown: [],
            changed: [],
            changesNotKept: [],
            explainIn: null,
            evidenceUnkept: [],
            results: new Map(),
          },
        }),
        askedChecks: {
          holds: () => false,
          end: () => undefined,
          recordReportRefusal: () => ++refusalCalls,
          clearReportRefusals: () => undefined,
        },
        reportError: (error) => {
          reportedErrors.push(error);
        },
      },
      checkGrant,
    );

    const drawn = await access.checkMindYourself({ mindId: note.id });
    expect(drawn.task).toBe("t1");

    // Batch 1 lands cleanly, then drawing batch 2 fails in search: the report must succeed with
    // marked: 1, name the search failure in `next`, give back t2, and never count as a refusal.
    const reported = await access.reportCheck({
      mindId: note.id,
      task: "t1",
      results: [{ n: 1, verdict: "not found", explanation: "Not in source." }],
    });
    expect(reported.marked).toBe(1);
    expect(reported.unconfirmed).toEqual([]);
    expect(reported.unreported).toEqual([]);
    expect(reported.next).toContain(translate("en", "agents.check.nextDrawFailed"));
    expect(refusalCalls).toBe(0);
    expect(onRepeated).not.toHaveBeenCalled();
    expect(reportedErrors).toHaveLength(1);
    expect(share.tasks.get("t2")?.givenBack).toBe(true);
  });

  // protects=#4036: on the default shared Check path, a Passage-search failure on draw 0 still counts the draw so the retry takes a full page (10), matching main; with checkFirstDrawFirstSessionOnly enabled, firstDrawClaimed rolls back so the first delivered draw stays small; fails_when=default decrements draws back to 0 on search error or first-session-only loses the small first draw
  it("keeps default draw count after a Passage-search error and rolls back firstDrawClaimed only when first-session-only is enabled (#4036)", async () => {
    const run = async (firstSessionOnly: boolean) => {
      const note: Mind = {
        id: `note-search-err-${firstSessionOnly ? "first" : "default"}`,
        title: "Search error note",
        autoTitle: "",
        kind: "note",
        createdAt: AT,
        updatedAt: AT,
        folderId: "coast",
      };
      const share = {
        ...newCheckShare(),
        all: new Set(["s1", "s2", "s3", "s4"]),
        left: 4,
      };
      const seenMost: number[] = [];
      let searchCalls = 0;
      let taskSeq = 0;
      const checkGrant: RunGrant = {
        kind: "check",
        mindId: note.id,
        tools: CHECK_RUN_TOOLS,
        share,
      };
      const access = accessAnswering(
        { asked: false, reason: "not-ready" },
        {
          minds: () => [note],
          documentsIn: () => ["doc-1"],
          ...(firstSessionOnly && { checkFirstDrawFirstSessionOnly: true }),
          libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
            libraryLists({
              source,
              documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
              folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
              folderOf: new Map(),
              tagNames: new Map(),
              notes: mindIds.map((id) => ({ name: id, folderId: null })),
            }),
          search: async () => {
            searchCalls += 1;
            if (searchCalls === 1) throw new Error("Transient search failure.");
            return [];
          },
          checkTask: (_mindId, _reach, _every, _lib, draw) => {
            seenMost.push(draw?.most ?? -1);
            taskSeq += 1;
            const id = `t${taskSeq}`;
            draw?.share.tasks.set(id, { numbers: [1], lines: ["s1"], givenBack: false });
            draw?.share.held.set("s1", id);
            if (draw) draw.share.left = 3;
            return {
              ok: true,
              value: {
                task: id,
                sentences: [{ n: 1, text: "First sentence." }],
                drawn: { cited: [[]], documentIds: ["doc-1"] },
              },
            };
          },
          giveBack: (task, currentShare) => {
            const entry = currentShare.tasks.get(task);
            if (entry) entry.givenBack = true;
            for (const [line, holder] of currentShare.held) {
              if (holder === task) {
                currentShare.held.delete(line);
                currentShare.left += 1;
              }
            }
          },
        },
        checkGrant,
      );

      await expect(access.checkMindYourself({ mindId: note.id })).rejects.toMatchObject({
        problem: "failed",
      });
      expect(searchCalls).toBe(1);
      const retry = await access.checkMindYourself({ mindId: note.id });
      expect(retry.sentences).toHaveLength(1);
      return seenMost;
    };

    expect(await run(false)).toEqual([3, 10]);
    expect(await run(true)).toEqual([3, 3]);
  });

  // protects=checkMindYourself rejects invalid sheetsFrom (-1, 1.5, NaN) without falling through, and an already-checked workbook's result gives no sheets, so nothing points to a sheetsFrom that is refused (#3974, #4339); fails_when=invalid sheetsFrom is coerced to undefined, or a nothing-left result carries sheetsNext while sheetsFrom on its task is refused, a loop for a model that obeys both
  it("rejects invalid sheetsFrom and gives no sheets on already-checked workbooks (#3974, #4339)", async () => {
    const hugeSheets = Array.from({ length: 15 }, (_, i) =>
      [
        `Sheet "Notes ${i + 1}":`,
        ...Array.from(
          { length: 50 },
          (_, r) => `Row ${r + 1}: Note ${i + 1}.${r + 1} ${"x".repeat(60)}`,
        ),
      ].join("\n"),
    );
    const access = accessChecking(vi.fn(), undefined, {
      checkTask: () => ({
        ok: true,
        value: {
          task: "wb-done",
          sentences: [],
          sheets: hugeSheets,
          framingSheets: hugeSheets,
        },
      }),
      checkRecord: async () => ({
        models: [],
        sentences: [],
      }),
    });

    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(
        access.checkMindYourself({ mindId: "note", sheetsFrom: bad }),
      ).rejects.toMatchObject({ problem: "invalid" });
    }

    const done = await access.checkMindYourself({ mindId: "note" });
    const size = jsonResultSize(done);
    expect(size.tokens).toBeLessThanOrEqual(SHEET_RESULT_MAX_TOKENS);
    expect(size.bytes).toBeLessThanOrEqual(SHEET_RESULT_MAX_BYTES);
    expect(done.sheets).toBeUndefined();
    expect(done.sheetsNext).toBeUndefined();
    expect(done.how).toBe(translate("en", "agents.check.noSentences"));

    // Holding no active task for the Note (already checked, sentences = []) refuses sheetsFrom in plain words.
    await expect(access.checkMindYourself({ mindId: "note", sheetsFrom: 0 })).rejects.toMatchObject(
      {
        problem: "invalid",
      },
    );
  });

  // protects=reportCheck fails closed when pendingSheets.mindId !== mind.id AND when !deps.sheetDelivery sees an unknown/undelivered task (#3974); fails_when=a mismatched mindId skips the framing gate or an absent sheetDelivery store lands a workbook verdict ungated
  it("fails closed on sheetDelivery mindId mismatch and absent sheetDelivery store (#3974)", async () => {
    const landJudged = vi.fn(() => ({
      ok: true as const,
      value: {
        marked: 1,
        unconfirmed: [],
        unreported: [],
        unknown: [],
        changed: [],
        changesNotKept: [],
        explainIn: null,
        evidenceUnkept: [],
        results: new Map(),
      },
    }));
    const noteA: Mind = {
      id: "note-a",
      title: "Note A",
      autoTitle: "",
      kind: "note",
      createdAt: AT,
      updatedAt: AT,
      folderId: "coast",
    };
    const noteB: Mind = { ...noteA, id: "note-b", title: "Note B" };
    const deliveries = new Map<string, SheetDeliveryRecord>([
      [
        "task-a",
        {
          mindId: "note-a",
          task: "task-a",
          connection: "connection",
          pairingId: "pairing",
          framingSheets: ['Sheet "PL":\nRow 1: Item | Amount'],
          sheetsKey: "k",
          requiredEnd: 10,
          totalEntries: 10,
          covered: [[0, 1]],
          stale: false,
        },
      ],
    ]);
    const accessMismatch = accessChecking(vi.fn(), undefined, {
      minds: () => [noteA, noteB],
      landJudged,
      sheetDelivery: {
        isWorkbookTask: (task) => deliveries.has(task),
        record: (entry) => {
          deliveries.set(entry.task, entry);
        },
        forTask: (_connection, task) => deliveries.get(task),
      },
    });
    await expect(
      accessMismatch.reportCheck({
        mindId: "note-b",
        task: "task-a",
        results: [{ n: 1, verdict: "not found" }],
      }),
    ).rejects.toMatchObject({ problem: "invalid" });
    expect(landJudged).not.toHaveBeenCalled();

    // Without deps.sheetDelivery, an unknown/undelivered task MUST fail closed (never land ungated).
    const accessNoStore = accessChecking(vi.fn(), undefined, {
      landJudged,
      checkTask: () => ({
        ok: true,
        value: {
          task: "plain-task",
          sentences: [{ n: 1, text: "Revenue was 100." }],
        },
      }),
    });
    const blocked = await accessNoStore.reportCheck({
      mindId: "note",
      task: "undelivered-wb-task",
      results: [{ n: 1, verdict: "not found" }],
    });
    expect(blocked.marked).toBe(0);
    expect(blocked.next).toContain("sheetsFrom: 0");
    expect(landJudged).not.toHaveBeenCalled();

    // A non-workbook task drawn on that same connection still lands normally.
    const drawnPlain = await accessNoStore.checkMindYourself({ mindId: "note" });
    const landedPlain = await accessNoStore.reportCheck({
      mindId: "note",
      task: drawnPlain.task,
      results: [{ n: 1, verdict: "not found" }],
    });
    expect(landedPlain.marked).toBe(1);
    expect(landJudged).toHaveBeenCalledTimes(1);

    // After a core restart (empty sheetDelivery + isWorkbookTask = false), a workbook Note refuses
    // a reconstructed task as "changed" while a plain prose Note still reconstructs and lands.
    const emptyStore = {
      isWorkbookTask: () => false,
      record: () => undefined,
      forTask: () => undefined,
    };
    const restartWorkbook = accessChecking(vi.fn(), undefined, {
      landJudged,
      sheetDelivery: emptyStore,
      checkSheets: () => ({
        ok: true,
        value: {
          sheets: ['Sheet "PL":\nRow 1: Item | Amount'],
          framingSheets: ['Sheet "PL":\nRow 1: Item | Amount'],
          sheetFraming: [],
        },
      }),
    });
    await expect(
      restartWorkbook.reportCheck({
        mindId: "note",
        task: "reconstructed-wb-task",
        results: [{ n: 1, verdict: "not found" }],
      }),
    ).rejects.toMatchObject({ problem: "changed" });
    expect(landJudged).toHaveBeenCalledTimes(1);

    const restartPlain = accessChecking(vi.fn(), undefined, {
      landJudged,
      checkTask: () => ({ ok: true, value: { task: "nothing-left", sentences: [] } }),
      sheetDelivery: emptyStore,
      checkSheets: () => ({
        ok: true,
        value: { sheets: [], framingSheets: [], sheetFraming: [] },
      }),
    });
    const plainAfterRestart = await restartPlain.reportCheck({
      mindId: "note",
      task: "reconstructed-plain-task",
      results: [{ n: 1, verdict: "not found" }],
    });
    expect(plainAfterRestart.marked).toBe(1);
    expect(landJudged).toHaveBeenCalledTimes(2);
  });

  // protects=the task a connection holds keeps its sheet delivery record while other connections fill the store past its size (#3974); fails_when=the held record is evicted and sheetsFrom is refused, leaving its report no way to read the sheets
  it("keeps a held workbook task's sheet parts readable while other connections draw past the store's size (#3974)", async () => {
    const sheets = Array.from({ length: 12 }, (_, i) =>
      [
        `Sheet "Notes ${i + 1}":`,
        ...Array.from(
          { length: 50 },
          (_, r) => `Row ${r + 1}: Note ${i + 1}.${r + 1} ${"x".repeat(60)}`,
        ),
      ].join("\n"),
    );
    const store = createSheetDeliveryStore(new Set(["held-task"]));
    const landJudged = vi.fn(() => ({
      ok: true as const,
      value: {
        marked: 1,
        unconfirmed: [],
        unreported: [],
        unknown: [],
        changed: [],
        changesNotKept: [],
        explainIn: null,
        evidenceUnkept: [],
        results: new Map(),
      },
    }));
    const access = accessChecking(vi.fn(), undefined, {
      sheetDelivery: store,
      landJudged,
      checkTask: () => ({
        ok: true,
        value: {
          task: "held-task",
          sentences: [{ n: 1, text: "Revenue was 100.", cell: "Notes 1!B2" }],
          sheets,
          framingSheets: sheets,
        },
      }),
      checkSheets: () => ({ ok: true, value: { sheets, framingSheets: sheets, sheetFraming: [] } }),
    });
    const held = await access.checkMindYourself({ mindId: "note" });
    expect(held.task).toBe("held-task");
    expect(held.sheetsNext).toBeDefined();

    for (let i = 0; i < 250; i++) {
      store.record({
        mindId: "note",
        task: `other-${i}`,
        connection: "other",
        pairingId: "other",
        framingSheets: [],
        sheetsKey: "",
        requiredEnd: 0,
        totalEntries: 0,
        covered: [],
        stale: false,
      });
    }
    expect(store.forTask("other", "other-0")).toBeUndefined();

    let cursor = held.sheetsNext;
    while (cursor !== undefined) {
      cursor = (await access.checkMindYourself({ mindId: "note", sheetsFrom: cursor })).sheetsNext;
    }
    const landed = await access.reportCheck({
      mindId: "note",
      task: "held-task",
      results: [{ n: 1, verdict: "not found" }],
    });
    expect(landed.marked).toBe(1);
    expect(landJudged).toHaveBeenCalledTimes(1);
  });

  // protects=citationsNow never calls deps.recheck on an empty-quote saved Citation (such as one persisted for a changed Passage), keeping it not-found while in reach, hidden while live outside reach, and cant-check/document-removed once deleted (#4040); fails_when=a permissive recheck flips an empty-quote changed Citation to found or leaks its Document name outside reach
  it("never rechecks an empty-quote changed-Passage saved Citation into found and enforces reach (#4040)", async () => {
    const passageCites = createPassageCiteRegistry();
    const tidePassage = passageOf("tides", "tides");
    let currentPassage = tidePassage;
    let folderDocs = ["tides"];
    let liveDocs = [{ id: "tides", name: "Tides", contentHash: tidePassage.contentHash }];
    const recheck = vi.fn(() => ({
      check: "found" as const,
      checkReason: null,
      passageId: currentPassage.passageId,
      contentHash: currentPassage.contentHash,
      pageFrom: currentPassage.pageFrom,
      pageTo: currentPassage.pageTo,
      location: null,
    }));

    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        passageCites,
        documentsIn: () => folderDocs,
        liveDocuments: () => liveDocs,
        documentsNamed: (ids) =>
          ids.flatMap((id) => {
            const live = liveDocs.find((each) => each.id === id);
            return live ? [{ id: live.id, name: live.name, kind: "markdown" }] : [];
          }),
        search: async () => [currentPassage],
        passage: (id) => (id === currentPassage.passageId ? currentPassage : null),
        passagesBetween: (docId) => (docId === "tides" ? [currentPassage] : []),
        recheck,
      },
    );

    const found = await access.search({ query: "tides", cited: true });
    const handle = found.passages[0]?.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? "";
    expect(handle).not.toBe("");

    // Change the Passage before persisting the reply.
    currentPassage = {
      ...tidePassage,
      contentHash: "h-tides-v2",
      text: "Completely rewritten tides passage.",
    };
    liveDocs = [{ id: "tides", name: "Tides", contentHash: "h-tides-v2" }];

    const persisted = access.persistReplyCitations(`Spring tides rose ${handle}.`);
    expect(persisted.citations).toHaveLength(1);
    const saved = persisted.citations[0];
    if (!saved) throw new Error("Expected saved citation.");
    expect(saved.citation).toMatchObject({
      documentId: "tides",
      documentName: "Tides",
      quote: "",
      check: "not-found",
      checkReason: null,
    });
    const stored = new Map([[saved.token, saved]]);

    // In reach: keeps not-found and shows Document name without calling deps.recheck.
    const inReach = access.citationsNow([saved.token], stored);
    expect(recheck).not.toHaveBeenCalled();
    expect(inReach[0]).toMatchObject({
      report: { check: "not-found", document: "Tides", quote: null, changed: true },
      citation: { documentId: "tides", documentName: "Tides", check: "not-found", quote: "" },
    });

    // Live outside reach: hidden (unknown / null citation).
    folderDocs = [];
    const outsideReach = access.citationsNow([saved.token], stored);
    expect(outsideReach[0]).toMatchObject({
      report: { check: "unknown", document: null, quote: null },
      citation: null,
    });

    // Deleted: shows Document name as cant-check / document-removed.
    liveDocs = [];
    const deleted = access.citationsNow([saved.token], stored);
    expect(deleted[0]).toMatchObject({
      report: { check: "cant-check", document: "Tides" },
      citation: {
        documentId: "tides",
        documentName: "Tides",
        check: "cant-check",
        checkReason: "document-removed",
      },
    });
    expect(recheck).not.toHaveBeenCalled();
  });

  // protects=persistReplyCitations strips wrong-check, unknown, and out-of-scope short handles without storing synthetic not-found Citations (#4065); fails_when=a slipped or out-of-scope handle persists a synthetic not-found citation row or leaves raw handle text in the reply
  it("strips wrong-check, unknown, and out-of-scope short handles in persistReplyCitations without storing synthetic citations", async () => {
    const passageCites = createPassageCiteRegistry();
    const tidePassage = passageOf("tides", "tides");
    let folderDocs = ["tides"];
    let notCitedIds = new Set<string>();
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        passageCites,
        documentsIn: () => folderDocs,
        liveDocuments: () => [{ id: "tides", name: "Tides", contentHash: tidePassage.contentHash }],
        documentsNamed: (ids) =>
          ids.includes("tides") ? [{ id: "tides", name: "Tides", kind: "markdown" }] : [],
        search: async () => [tidePassage],
        passage: (id) => (id === tidePassage.passageId ? tidePassage : null),
        passagesBetween: (docId) => (docId === "tides" ? [tidePassage] : []),
        notCited: (passageId) => notCitedIds.has(passageId),
        citing: {
          locate: () => null,
          citeQuote: (passageId, quote) =>
            passageId === tidePassage.passageId
              ? {
                  passageId: tidePassage.passageId,
                  documentId: "tides",
                  documentName: "Tides",
                  contentHash: tidePassage.contentHash,
                  pageFrom: tidePassage.pageFrom,
                  pageTo: tidePassage.pageTo,
                  location: null,
                  quote,
                  check: "found",
                  checkReason: null,
                }
              : null,
        },
        citations: {
          documentsOf: () => new Set(),
          find: () => null,
          near: () => [],
          mint: (pairingId, citation) => ({
            token: "ok123456",
            pairingId,
            passageId: citation.passageId,
            documentId: citation.documentId,
            documentName: citation.documentName,
            contentHash: citation.contentHash,
            pageFrom: citation.pageFrom,
            pageTo: citation.pageTo,
            location: citation.location,
            quote: citation.quote,
          }),
        },
      },
    );

    const found = await access.search({ query: "tides", cited: true });
    const match = found.passages[0]?.text.match(/\[:(\d+)\.(\d+)([a-z]{2})\]/);
    const goodHandle = match?.[0] ?? "";
    expect(goodHandle).not.toBe("");
    const wrongCheck = `[:${match?.[1]}.${match?.[2]}${match?.[3] === "aa" ? "ab" : "aa"}]`;
    const unknownHandle = "[:999.1aa]";

    const persisted = access.persistReplyCitations(
      `Wrong check ${wrongCheck}. Unknown ${unknownHandle}. Bad list [:999.1aa, .2ab]. Good ${goodHandle}.`,
    );
    expect(persisted.reply).not.toContain(wrongCheck);
    expect(persisted.reply).not.toContain(unknownHandle);
    expect(persisted.reply).not.toContain("[:999.1aa");
    expect(persisted.reply).toMatch(/Good \[cite:[a-z0-9]{8}\]\.$/);
    expect(persisted.citations).toEqual([]);

    // Mixed list keeps the valid handle and silently drops the wrong-check sibling without synthetic citations.
    const mixedList = access.persistReplyCitations(
      `Mixed [:1.${match?.[2]}${match?.[3]}, .${match?.[2]}${match?.[3] === "aa" ? "ab" : "aa"}].`,
    );
    expect(mixedList.reply).toMatch(/^Mixed \[cite:[a-z0-9]{8}\]\.$/);
    expect(mixedList.citations).toEqual([]);

    // Not-cited Document handle and revoked Document handle are both stripped with zero synthetic citations.
    notCitedIds = new Set([tidePassage.passageId]);
    const notCitedPersisted = access.persistReplyCitations(`Working ${goodHandle}.`);
    expect(notCitedPersisted.reply).toBe("Working.");
    expect(notCitedPersisted.citations).toEqual([]);

    notCitedIds = new Set();
    folderDocs = [];
    const revokedPersisted = access.persistReplyCitations(`Unshared ${goodHandle}.`);
    expect(revokedPersisted.reply).toBe("Unshared.");
    expect(revokedPersisted.citations).toEqual([]);
  });
});

describe("readPassageList disclosure, live step, coverage, and phrase-scan re-entry (#3989)", () => {
  // protects=when read_passages with passageIds truncates to fit bound, omitted partial walled Documents are neither named in notRead nor left unrecorded in the session read set, live readStarting names every Document in passageIds, and fitting passageIds returns record coverage in reads (#3989); fails_when=notRead discloses an omitted walled Document without recording it, readStarting sees only passageIds[0], or fitting passageIds omits reads
  it("omits unshown walled Documents from notRead, reports all passageIds in readStarting, and records reads", async () => {
    const filler = "Harbour cargo log entry with weight and berth numbers. ".repeat(480);
    const open0 = {
      ...passageOf("doc-open", "Open Ledger"),
      passageId: "p-open-0",
      position: 0,
      text: filler,
    };
    const open1 = {
      ...passageOf("doc-open", "Open Ledger"),
      passageId: "p-open-1",
      position: 1,
      text: "Second short passage of Open Ledger.",
    };
    const walled0 = {
      ...passageOf("doc-walled", "Walled Secret"),
      passageId: "p-walled-0",
      position: 0,
      text: filler,
    };
    const byId = new Map([
      [open0.passageId, open0],
      [open1.passageId, open1],
      [walled0.passageId, walled0],
    ]);
    const sessionRead: string[] = [];
    const started: { summary?: string; documentIds?: readonly string[] }[] = [];
    const recordedReads: { documentId: string; totalParts: number; positions: number[] }[][] = [];
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ["doc-open", "doc-walled"],
        documentsNamed: (ids) =>
          ids.map((id) => ({
            id,
            name: id === "doc-walled" ? "Walled Secret" : "Open Ledger",
            kind: "pdf",
          })),
        unreadPartial: (ids) =>
          ids?.includes("doc-walled")
            ? [{ id: "doc-walled", name: "Walled Secret", notRead: "1 scanned page wasn't read" }]
            : [],
        passage: (id) => byId.get(id) ?? null,
        passagesBetween: (documentId, from, to) =>
          [open0, open1, walled0].filter(
            (p) => p.documentId === documentId && p.position >= from && p.position <= to,
          ),
      },
      {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "note", selection: null, words: "Read passages.", folder: null },
        calling: (_tool, initial) => {
          started.push({ summary: initial?.summary, documentIds: initial?.documentIds });
          return {
            own: new Set(),
            asked: () => undefined,
            called: (heard) => {
              recordedReads.push(
                (heard.reads ?? []).map((r) => ({
                  documentId: r.documentId,
                  totalParts: r.totalParts,
                  positions: (r.parts ?? []).map((p) => p.position),
                })),
              );
            },
            stopped: () => false,
            ended: () => undefined,
          };
        },
        noteDocumentsRead: (ids) => sessionRead.push(...ids),
      },
    );

    // 1. Walled partial Document does not fit in bound alongside doc-open: must not be named in notRead.
    const clipped = await access.readPassageList({ passageIds: ["p-open-0", "p-walled-0"] });
    expect("documents" in clipped).toBe(true);
    if ("documents" in clipped) {
      expect(clipped.documents.map((d) => d.documentId)).toEqual(["doc-open"]);
      expect(clipped.notRead).toBeUndefined();
      expect(JSON.stringify(clipped)).not.toContain("Walled Secret");
    }
    expect(sessionRead).toEqual(["doc-open"]);
    // Live starting step must see BOTH Documents in passageIds, not just passageIds[0].
    expect(started[0]?.documentIds).toEqual(["doc-open", "doc-walled"]);
    expect(started[0]?.summary).toContain("Open Ledger");
    expect(started[0]?.summary).toContain("Walled Secret");
    // Multi-Document fitting return records coverage for the delivered Passage.
    expect(recordedReads[0]).toEqual([{ documentId: "doc-open", totalParts: 2, positions: [0] }]);

    // 2. Single-Document multi-Passage fitting return records coverage for all delivered Passages.
    const sameDoc = await access.readPassageList({ passageIds: ["p-open-0", "p-open-1"] });
    expect("documentId" in sameDoc).toBe(true);
    expect(recordedReads[1]).toEqual([
      { documentId: "doc-open", totalParts: 2, positions: [0, 1] },
    ]);

    // 3. When the walled partial Document DOES fit, notRead names it AND sessionRead records it.
    sessionRead.length = 0;
    const fitsBoth = await access.readPassageList({ passageIds: ["p-open-1", "p-walled-0"] });
    expect("documents" in fitsBoth).toBe(true);
    if ("documents" in fitsBoth) {
      expect(fitsBoth.documents.map((d) => d.documentId)).toEqual(["doc-open", "doc-walled"]);
      expect(fitsBoth.notRead).toContain("Walled Secret");
    }
    expect(sessionRead).toEqual(["doc-open", "doc-walled"]);
    expect(recordedReads[2]).toEqual([
      { documentId: "doc-open", totalParts: 2, positions: [1] },
      { documentId: "doc-walled", totalParts: 1, positions: [0] },
    ]);
  });

  // protects=a Document that drops out of phraseDocuments between pages of a paged phrase scan is rescanned if it changes again and re-enters phraseDocuments on a later page (#3989); fails_when=leaving could stores { held: [] } with no version so planScan skips it forever after it changes
  it("rescans a Document that left phraseDocuments and later changed to re-enter it", async () => {
    const filler =
      "Along the northern pier, cargo barges unload timber, coal, and stone slabs before dusk while the watchmen check the lanterns. ".repeat(
        80,
      );
    const ids = Array.from({ length: 36 }, (_, i) => `doc-${String(i).padStart(2, "0")}`);
    const state = {
      doc02Version: "v1",
      doc02Matches: true,
      inCould: new Set(ids),
    };
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        documentsIn: () => ids,
        documentsNamed: (asked) =>
          asked.map((id) => ({
            id,
            name: `Harbour ${id}`,
            kind: "markdown",
            contentHash: id === "doc-02" ? state.doc02Version : "v1",
          })),
        phraseDocuments: () => new Set(state.inCould),
        passagesBetween: (documentId, from, to) => {
          const start = Math.max(0, from);
          const end = Math.min(99, to);
          const batch = [];
          for (let position = start; position <= end; position += 1) {
            const holds =
              position === 0 &&
              (documentId === "doc-00" ||
                documentId === "doc-20" ||
                documentId === "doc-34" ||
                (documentId === "doc-02" && state.doc02Matches));
            batch.push({
              ...passageOf(documentId, `Harbour ${documentId}`),
              passageId: `${documentId}-p${position}`,
              contentHash: documentId === "doc-02" ? state.doc02Version : "v1",
              position,
              text: holds ? `The spring tides reached berth ${documentId}. ${filler}` : filler,
            });
          }
          return batch;
        },
      },
    );

    const wave1 = await access.searchPhrases({ phrases: ["spring tides"] });
    expect(wave1.more).toBe(true);
    expect(wave1.documents.map((d) => d.documentId)).toEqual(["doc-00", "doc-02"]);
    expect(wave1.phrases[0]?.documents).toBe(2);

    // Before wave 2, doc-02 changes to v2 and leaves `could`.
    state.doc02Version = "v2";
    state.doc02Matches = false;
    state.inCould.delete("doc-02");
    const wave2 = await access.searchPhrases({ phrases: ["spring tides"], from: wave1.nextFrom });
    expect(wave2.more).toBe(true);
    expect(wave2.documents.map((d) => d.documentId)).toEqual(["doc-20"]);
    expect(wave2.phrases[0]?.documents).toBe(2);

    // Before wave 3, doc-02 changes to v3 and re-enters `could` holding the phrase again.
    state.doc02Version = "v3";
    state.doc02Matches = true;
    state.inCould.add("doc-02");
    const wave3 = await access.searchPhrases({ phrases: ["spring tides"], from: wave2.nextFrom });
    expect(wave3.more).toBe(false);
    expect(wave3.documents.map((d) => d.documentId)).toEqual(["doc-34"]);
    // All 4 matching Documents (doc-00, doc-02, doc-20, doc-34) are counted.
    expect(wave3.phrases[0]?.documents).toBe(4);
  });
});
