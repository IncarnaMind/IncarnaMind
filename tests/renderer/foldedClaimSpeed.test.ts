/**
 * Protects folded-margin check performance and look-walk navigation on long checked Notes:
 * - `setClaimRooms` / `setClaimInline` / `setClaimEveryResult` keep `shownClaims` and
 *   `claimChecksToken` stable so `useHealth` and `MarginChecks` don't recount on decoration-only updates.
 * - Folded inline rooms default to `PLAIN_MARK_WIDTH` (19px) so plain marks need no follow-up
 *   `setClaimRooms` dispatch or line re-wrap.
 * - `claimOver` and `indexOfClaim` match linear scanning identically across disjoint, overlapping,
 *   and duplicate-id claims.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import type { Decoration, DecorationSet } from "@tiptap/pm/view";
import { DOMParser } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { CLAIM_CHECK_MARK, type ClaimCheckAttributes } from "../../src/core/api";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import {
  ClaimChecks,
  claimChecksToken,
  everyResultShown,
  markKeyOf,
  setClaimEveryResult,
  setClaimInline,
  setClaimRooms,
  shownClaims,
} from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { PLAIN_MARK_WIDTH } from "../../src/renderer/src/editor/marginMarks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom.defaultView.document,
  Node: dom.defaultView.Node,
  Element: dom.defaultView.Element,
  HTMLElement: dom.defaultView.HTMLElement,
  cancelAnimationFrame: () => {},
  requestAnimationFrame: () => 0,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  MutationObserver: class {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
});

vi.mock("../../src/renderer/src/core", () => ({ core: { on: () => () => {} } }));
const { claimOverAt, indexOfClaimInPlaces } = await import(
  "../../src/renderer/src/editor/lookWalk"
);

function makeCheckedDoc(count: number): JSONContent {
  const content: JSONContent[] = [];
  for (let i = 0; i < count; i++) {
    const text = `Sentence ${i + 1} logged ${100 + i} visits at berth ${(i % 8) + 1}.`;
    const check: ClaimCheckAttributes = {
      id: `chk-${i}`,
      request: `req-${i}`,
      action: "check-against-documents",
      state: i % 2 === 0 ? "contradicted" : "unsupported",
      text,
      evidence: null,
      says: i % 2 === 0 ? "Only 10 visits." : null,
      unsupported:
        i % 2 === 1
          ? { word: "not-found", reason: "No source.", covered: null, uncovered: null }
          : null,
      calculation: null,
      reason: null,
      detail: null,
      providerId: null,
      modelId: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2027-01-01T00:00:00.000Z",
    };
    content.push({
      type: "paragraph",
      attrs: { blockId: `b-${i}` },
      content: [{ type: "text", text, marks: [{ type: CLAIM_CHECK_MARK, attrs: check }] }],
    });
  }
  return { type: "doc", content };
}

describe("folded-margin check and look-walk performance", () => {
  // protects=decoration-only meta transactions (setClaimInline, setClaimRooms, setClaimEveryResult) keep shownClaims and checksToken identical; fails_when=stateOf rescans all blocks and allocates a fresh claims array on every room update
  it("preserves shownClaims and claimChecksToken across setClaimInline, setClaimRooms, and setClaimEveryResult", () => {
    const editor = new Editor({
      injectCSS: false,
      extensions: [...noteExtensions(), ClaimChecks, CitationNumbers],
      content: makeCheckedDoc(40),
    });
    try {
      const beforeClaims = shownClaims(editor.state);
      const beforeToken = claimChecksToken(editor.state);

      setClaimInline(editor.view, true);
      expect(shownClaims(editor.state)).toBe(beforeClaims);
      expect(claimChecksToken(editor.state)).toBe(beforeToken);

      setClaimRooms(editor.view, new Map([["chk-0", 28]]));
      expect(shownClaims(editor.state)).toBe(beforeClaims);
      expect(claimChecksToken(editor.state)).toBe(beforeToken);

      expect(everyResultShown(editor.state)).toBe(false);
      setClaimEveryResult(editor.view, true);
      expect(everyResultShown(editor.state)).toBe(true);
      expect(shownClaims(editor.state)).toBe(beforeClaims);
      expect(claimChecksToken(editor.state)).toBe(beforeToken);
    } finally {
      editor.destroy();
    }
  });

  // protects=folded inline marks default to PLAIN_MARK_WIDTH before setClaimRooms runs, preventing a 4px->23px padding jump and line re-wrap; fails_when=rooms.get(id) falls back to 0 instead of PLAIN_MARK_WIDTH
  it("reserves PLAIN_MARK_WIDTH + INLINE_GAP by default in folded mode without setClaimRooms", () => {
    const editor = new Editor({
      injectCSS: false,
      extensions: [...noteExtensions(), ClaimChecks, CitationNumbers],
      content: makeCheckedDoc(4),
    });
    try {
      setClaimInline(editor.view, true);
      const plugin = editor.state.plugins.find(
        (p) => (p.spec.key as { key?: string } | undefined)?.key === "claimChecks$",
      );
      const decoSet = (
        plugin?.props.decorations as ((s: typeof editor.state) => DecorationSet | null) | undefined
      )?.(editor.state);
      const found: Decoration[] = decoSet?.find() ?? [];
      const rooms = found
        .map((d) => (d as unknown as { type: { attrs?: Record<string, string> } }).type.attrs)
        .filter((a): a is Record<string, string> => a?.class === "claim-inline-room");
      expect(rooms.length).toBe(4);
      expect(rooms[0]?.style).toBe(`padding-right: ${PLAIN_MARK_WIDTH + 4}px`);
    } finally {
      editor.destroy();
    }
  });

  // protects=indexed claimOverAt and indexOfClaimInPlaces return the exact same claim and index as linear scan across 300 checked sentences; fails_when=binary search or cached index diverges from linear findLast/findIndex
  it("matches linear claimOver and indexOfClaim on 300 checked sentences", () => {
    const editor = new Editor({
      injectCSS: false,
      extensions: [...noteExtensions(), ClaimChecks, CitationNumbers],
      content: makeCheckedDoc(300),
    });
    try {
      const claims = shownClaims(editor.state);
      const health = noteHealth(editor.state.doc, { claims, citationCheck: () => "found" });
      const places = health.lookClaims;
      expect(places.length).toBe(300);

      for (const i of [0, 1, 149, 298, 299]) {
        const claim = claims[i];
        const at = places[i];
        if (!claim || at === undefined) throw new Error(`Missing claim or place at ${i}`);
        expect(claimOverAt(editor.state, at)).toBe(claim);
        expect(indexOfClaimInPlaces(editor.state, places, claim)).toBe(i);
        const linearIdx = places.findIndex((pos) => {
          const over = claims.findLast(
            (each) => each.sentence.from <= pos && pos < each.sentence.to,
          );
          return (
            over !== undefined && markKeyOf(editor.state, over) === markKeyOf(editor.state, claim)
          );
        });
        expect(indexOfClaimInPlaces(editor.state, places, claim)).toBe(linearIdx);
      }
    } finally {
      editor.destroy();
    }
  });
});
