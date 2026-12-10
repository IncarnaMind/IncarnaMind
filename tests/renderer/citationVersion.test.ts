import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CitationRecheck, RecheckResult } from "../../src/core/api";

const recheckCitation = vi.fn<(...args: unknown[]) => Promise<RecheckResult>>();

vi.mock("../../src/renderer/src/core", () => ({
  core: { recheckCitation },
}));

const { resetCitationRecheckCache, useCitationRecheck, useQuoteLook } = await import(
  "../../src/renderer/src/citationVersion"
);

const cleanups: (() => void)[] = [];

function mount<P extends object>(Component: (props: P) => null, props: P) {
  const doc = new DOMParser().parseFromString(
    "<html><body><div id='r'></div></body></html>",
    "text/html",
  );
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", doc.defaultView);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = doc.getElementById("r");
  if (!container) throw new Error("Missing container");
  const root = createRoot(container);
  act(() => {
    root.render(createElement(Component, props));
  });
  const unmount = () => {
    act(() => root.unmount());
  };
  cleanups.push(unmount);
  return {
    rerender: (next: P) => {
      act(() => {
        root.render(createElement(Component, next));
      });
    },
    unmount,
  };
}

beforeEach(() => {
  recheckCitation.mockReset();
  resetCitationRecheckCache();
});

afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.unstubAllGlobals();
});

const sampleCite = {
  documentId: "doc-1",
  contentHash: "v1",
  pageFrom: 1,
  pageTo: 1,
  quote: "The Supplier gives sixty days notice.",
};

const notAtPlace: CitationRecheck = {
  check: "not-found",
  checkReason: "quote-not-on-pages",
  contentHash: "v2",
  pageFrom: 1,
  pageTo: 1,
  location: null,
  passageId: null,
  changed: null,
};

describe("citationVersion cache, deduplication, and lazy whole-version looks (#4292)", () => {
  test("skips whole-version lookElsewhere IPC while card is closed, caches once opened, and keeps cached moved result when closed", async () => {
    const movedResult: CitationRecheck = {
      ...notAtPlace,
      elsewhere: { location: { kind: "page", from: 2, to: 2 } },
    };
    recheckCitation.mockResolvedValue(movedResult);
    let latest: RecheckResult | "failed" | null = null;
    const Probe = ({ open }: { open: boolean }) => {
      latest = useQuoteLook(sampleCite, notAtPlace, "mind-1", null, open);
      return null;
    };

    // Card closed on Note open -> 0 lookElsewhere IPC calls.
    const view = mount(Probe, { open: false });
    await act(async () => {});
    expect(recheckCitation).toHaveBeenCalledTimes(0);
    expect(latest).toBeNull();

    // Open card -> runs lookElsewhere once and resolves to moved.
    view.rerender({ open: true });
    await act(async () => {});
    expect(recheckCitation).toHaveBeenCalledTimes(1);
    expect(latest).toEqual(movedResult);

    // Close card -> keeps the cached moved result synchronously with 0 new IPC calls.
    view.rerender({ open: false });
    await act(async () => {});
    expect(recheckCitation).toHaveBeenCalledTimes(1);
    expect(latest).toEqual(movedResult);

    // Remounting Note with card closed still reads cache synchronously -> 0 new IPC calls.
    view.unmount();
    latest = null;
    mount(Probe, { open: false });
    expect(recheckCitation).toHaveBeenCalledTimes(1);
    expect(latest).toEqual(movedResult);
  });

  test("deduplicates concurrent recheckCitation calls and does not cache failures", async () => {
    let resolveFirst: ((r: RecheckResult) => void) | undefined;
    recheckCitation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const seen: (RecheckResult | "failed" | null)[] = [null, null];
    const Two = () => {
      seen[0] = useCitationRecheck(sampleCite, true, "v2", "mind-1", null);
      seen[1] = useCitationRecheck(sampleCite, true, "v2", "mind-1", null);
      return null;
    };
    const v1 = mount(Two, {});
    expect(recheckCitation).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst?.(notAtPlace);
    });
    expect(seen).toEqual([notAtPlace, notAtPlace]);
    v1.unmount();

    // Failed call is NOT cached, so a subsequent mount retries.
    resetCitationRecheckCache();
    recheckCitation.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(notAtPlace);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let result: RecheckResult | "failed" | null = null;
      const One = () => {
        result = useCitationRecheck(sampleCite, true, "v2", "mind-1", null);
        return null;
      };
      const firstMount = mount(One, {});
      await act(async () => {});
      expect(result).toBe("failed");
      firstMount.unmount();

      mount(One, {});
      await act(async () => {});
      expect(result).toEqual(notAtPlace);
      expect(recheckCitation).toHaveBeenCalledTimes(3);
    } finally {
      errSpy.mockRestore();
    }

    // Temporary cant-check / no-text result is NOT cached so an OCR retry with the same hash is picked up.
    resetCitationRecheckCache();
    const noText: RecheckResult = {
      check: "cant-check",
      checkReason: "no-text",
      contentHash: "v2",
      passageId: null,
      pageFrom: null,
      pageTo: null,
      location: null,
      changed: null,
      elsewhere: null,
    };
    recheckCitation.mockResolvedValueOnce(noText).mockResolvedValueOnce(notAtPlace);
    let ocrResult: RecheckResult | "failed" | null = null;
    const OcrProbe = () => {
      ocrResult = useCitationRecheck(sampleCite, true, "v2", "mind-1", null);
      return null;
    };
    const m1 = mount(OcrProbe, {});
    await act(async () => {});
    expect(ocrResult).toEqual(noText);
    m1.unmount();
    const m2 = mount(OcrProbe, {});
    await act(async () => {});
    expect(ocrResult).toEqual(notAtPlace);
    expect(recheckCitation).toHaveBeenCalledTimes(5);
    m2.unmount();
  });
});
