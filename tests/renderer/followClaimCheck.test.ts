import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ClaimChecks, markKeyOf, shownClaims } from "../../src/renderer/src/editor/claimChecks";

vi.mock("../../src/renderer/src/core", () => ({ core: { on: () => () => undefined } }));

import { followClaimCard } from "../../src/renderer/src/editor/followClaimCheck";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

function makeClaimMark(
  id: string,
  request: string,
  text: string,
  state: "not-checked" | "checking",
) {
  return {
    type: "claimCheck",
    attrs: {
      id,
      request,
      action: "check-against-documents",
      state,
      reason: state === "not-checked" ? "too-many" : null,
      detail: null,
      providerId: null,
      modelId: null,
      text,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-10-18T09:00:00.000Z",
    },
  };
}

describe("followClaimCard", () => {
  beforeAll(() => {
    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    const win = doc.defaultView;
    if (!win) throw new Error("linkedom defaultView missing");
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    vi.stubGlobal("Node", win.Node);
    vi.stubGlobal("Element", win.Element);
    vi.stubGlobal("HTMLElement", win.HTMLElement);
    vi.stubGlobal("MutationObserver", win.MutationObserver);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  // protects=dismissing card 1 and opening card 2 while card 1's single-sentence check starts never reopens card 1 over card 2 or closes card 2 on failure; fails_when=followClaimCard overwrites or closes card 2
  it("never reopens card 1 over card 2 once the User opened another card", () => {
    const s1 = "First sentence checked alone.";
    const s2 = "Second sentence opened meanwhile.";
    const editor = new Editor({
      element: globalThis.document.createElement("div"),
      injectCSS: false,
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-1" },
            content: [
              { type: "text", text: s1, marks: [makeClaimMark("c-1", "old-1", s1, "not-checked")] },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "p-2" },
            content: [
              { type: "text", text: s2, marks: [makeClaimMark("c-2", "old-2", s2, "not-checked")] },
            ],
          },
        ],
      },
    });
    const [claim1, claim2] = shownClaims(editor.state);
    if (!claim1 || !claim2) throw new Error("Expected two initial claims.");
    const key1 = markKeyOf(editor.state, claim1);
    const key2 = markKeyOf(editor.state, claim2);

    let openId: string | null = key1;
    const listeners = new Set<(id: string | null) => void>();
    const setOpenCalls: Array<string | null> = [];
    const setOpen = (_place: string, next: string | null) => {
      setOpenCalls.push(next);
      openId = next;
      for (const listener of listeners) listener(next);
    };
    const watchOpen = {
      get: () => openId,
      subscribe: (listener: (id: string | null) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const done = followClaimCard(editor, "pane-1", "req-new-1", setOpen, watchOpen);

    // User dismisses card 1 and opens card 2 before the checking mark arrives.
    setOpen("pane-1", null);
    setOpen("pane-1", key2);
    setOpenCalls.length = 0;

    // Now the checking mark for req-new-1 lands on paragraph 1.
    editor.commands.setContent([
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: s1,
            marks: [makeClaimMark("c-1-new", "req-new-1", s1, "checking")],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-2" },
        content: [
          { type: "text", text: s2, marks: [makeClaimMark("c-2", "old-2", s2, "not-checked")] },
        ],
      },
    ]);

    expect(setOpenCalls).toEqual([]);
    expect(openId).toBe(key2);

    // Even if the check fails, card 2 must stay open.
    done(true);
    expect(setOpenCalls).toEqual([]);
    expect(openId).toBe(key2);
    editor.destroy();
  });

  // protects=staying on card 1 lets followClaimCard attach the open card to the new checking mark id; fails_when=card 1 detaches when its mark is replaced
  it("reattaches card 1 to the new checking mark when no other card was opened", () => {
    const s1 = "First sentence checked alone.";
    const editor = new Editor({
      element: globalThis.document.createElement("div"),
      injectCSS: false,
      extensions: [...noteExtensions(), ClaimChecks],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-1" },
            content: [
              { type: "text", text: s1, marks: [makeClaimMark("c-1", "old-1", s1, "not-checked")] },
            ],
          },
        ],
      },
    });
    const first = shownClaims(editor.state)[0];
    if (!first) throw new Error("Expected initial claim.");
    const key1 = markKeyOf(editor.state, first);
    let openId: string | null = key1;
    const listeners = new Set<(id: string | null) => void>();
    const setOpen = (_place: string, next: string | null) => {
      openId = next;
      for (const listener of listeners) listener(next);
    };
    const watchOpen = {
      get: () => openId,
      subscribe: (listener: (id: string | null) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const done = followClaimCard(editor, "pane-1", "req-new-1", setOpen, watchOpen);
    editor.commands.setContent([
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: s1,
            marks: [makeClaimMark("c-1-new", "req-new-1", s1, "checking")],
          },
        ],
      },
    ]);

    const updated = shownClaims(editor.state)[0];
    if (!updated) throw new Error("Expected updated claim.");
    const newKey = markKeyOf(editor.state, updated);
    expect(openId).toBe(newKey);
    done(false);
    editor.destroy();
  });

  // protects=opening the Note check card closes any open sentence card in the same pane, and opening a sentence card closes the Note check card so the two cards never overlap (#4278); fails_when=cardOpen and openClaim stay truthy at the same time in the same place
  it("keeps check-card and claim-card mutually exclusive within a pane (#4278)", async () => {
    const { setCheckCardOpen, setOpenClaim, useChecks } = await import(
      "../../src/renderer/src/checks"
    );
    const place = "pane-overlap-test";
    setOpenClaim(place, "claim-1");
    expect(useChecks.getState().openClaim[place]).toBe("claim-1");
    expect(useChecks.getState().cardOpen[place]).toBeFalsy();

    setCheckCardOpen(place, true);
    expect(useChecks.getState().cardOpen[place]).toBe(true);
    expect(useChecks.getState().openClaim[place]).toBeUndefined();

    setOpenClaim(place, "claim-2");
    expect(useChecks.getState().openClaim[place]).toBe("claim-2");
    expect(useChecks.getState().cardOpen[place]).toBeFalsy();

    setOpenClaim(place, null);
  });
});
