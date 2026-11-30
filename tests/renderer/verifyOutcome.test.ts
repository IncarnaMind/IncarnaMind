import { beforeEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { ChatReadiness, FindClaimsResult, VerifyClaimsResult } from "../../src/core/api";

/*
 * How a Note from "Check someone else's file…" (#97) keeps its last run's end, which its check
 * card says. A find of the file's claims with no model set up leaves nothing: the User's own AI
 * checks every sentence instead, and the card says what that needs from the AIs connected now
 * (#3956). Every other end is kept, so the card says it.
 */

const ran = vi.hoisted(() => ({
  found: { kind: "found", claims: 0 } as FindClaimsResult,
  checked: { kind: "nothing" } as VerifyClaimsResult,
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    findClaims: () => Promise.resolve(ran.found),
    verifyClaims: () => Promise.resolve(ran.checked),
  },
  files: {},
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ minds: [], layout: null }) },
}));
vi.mock("../../src/renderer/src/i18n", () => ({ translateNow: (key: string) => key }));
vi.mock("../../src/renderer/src/layoutSlice", () => ({ currentMindIdOf: () => null }));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: () => null }));
vi.mock("../../src/renderer/src/wordImport", () => ({ refusalKey: () => "" }));

import { checkClaims, findClaims, useVerify } from "../../src/renderer/src/verify";

const MIND = "mind-1";
const NO_MODEL: Extract<ChatReadiness, { ready: false }> = { ready: false, reason: "no-provider" };
const KEY_GONE: Extract<ChatReadiness, { ready: false }> = {
  ready: false,
  reason: "missing-api-key",
  provider: {
    id: "provider-1",
    kind: "anthropic",
    catalogId: "anthropic",
    endpoint: null,
    baseUrl: null,
    hasApiKey: false,
    service: null,
  },
  modelId: "claude-haiku-5-5",
};

beforeEach(() => {
  useVerify.setState({ running: null, outcomes: {}, choosing: null });
});

// protects=#3956: a find with no model set up leaves no "not ready" behind, so no line to connect an AI outlives the check by the User's own AI; fails_when=the card keeps that find's end
test("a find with no model set up leaves nothing for the card to say, and clears what an earlier run left", async () => {
  useVerify.setState({ outcomes: { [MIND]: { kind: "error", error: new Error("earlier") } } });
  ran.found = { kind: "not-ready", readiness: NO_MODEL };
  await findClaims(MIND, null);
  expect(useVerify.getState().running).toBeNull();
  expect(useVerify.getState().outcomes[MIND]).toBeUndefined();
});

// protects=a model that is set up but can't be used keeps its own line, on the built-in path; fails_when=its find ends with nothing said
test("a find whose model can't be used, or that Local mode holds back, says so", async () => {
  ran.found = { kind: "not-ready", readiness: KEY_GONE };
  await findClaims(MIND, null);
  expect(useVerify.getState().outcomes[MIND]).toEqual(ran.found);
  ran.found = { kind: "local-mode" };
  await findClaims(MIND, null);
  expect(useVerify.getState().outcomes[MIND]).toEqual({ kind: "local-mode" });
});

// protects=a check the User pressed always says how it ended, whatever stopped it; fails_when=a press of Check ends with nothing said
test("a check pressed with no model set up says so", async () => {
  ran.checked = { kind: "not-ready", readiness: NO_MODEL };
  await checkClaims(MIND, new Y.Doc());
  expect(useVerify.getState().outcomes[MIND]).toEqual(ran.checked);
});
