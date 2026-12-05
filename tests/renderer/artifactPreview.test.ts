/**
 * ArtifactPreview Note version previews: a numbered version always renders its saved snapshot,
 * never the live Note, and says so plainly when a version has no saved snapshot.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type AiOutput, type AiOutputVersion, MIND_CONTENT_FIELD } from "../../src/core/api";
import { DEFAULT_MIND_STYLE } from "../../src/shared/mindStyle";

function noteSnapshotBytes(text: string): Uint8Array {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "blk-1");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  fragment.insert(0, [paragraph]);
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}

function makeNoteItem(versions: AiOutputVersion[]): AiOutput {
  const latest = versions.at(-1);
  if (!latest?.note) throw new Error("expected at least one Note version");
  return {
    id: `note:${latest.note.mindId}`,
    kind: "note",
    name: "Ferry timetable",
    pairingId: "pairing-1",
    client: "claude-code",
    program: "Claude Code",
    model: "claude-sonnet-5-5",
    createdAt: latest.createdAt,
    conversation: null,
    deleted: false,
    versions,
    note: latest.note,
  };
}

function makeVersion(
  version: number,
  overrides: Partial<NonNullable<AiOutputVersion["note"]>> = {},
): AiOutputVersion {
  return {
    id: `out-v${version}`,
    version,
    name: "Ferry timetable",
    createdAt: `2026-12-05T0${version}:00:00.000Z`,
    pairingId: "pairing-1",
    client: "claude-code",
    program: "Claude Code",
    model: "claude-sonnet-5-5",
    conversation: null,
    turnId: `turn-${version}`,
    note: {
      mindId: "mind-timetable",
      turnId: `turn-${version}`,
      created: version === 1,
      changedCount: 1,
      waitingCount: 0,
      firstBlockId: "blk-1",
      requests: [],
      hasSnapshot: true,
      ...overrides,
    },
  };
}

async function mountPreview(options: {
  readSnapshot: (versionId: string) => Promise<Uint8Array | null>;
}) {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const openMind = vi.fn(async () => ({
    state: noteSnapshotBytes("LIVE USER EDIT THAT MUST NEVER APPEAR UNDER A NUMBERED VERSION"),
    access: "edit" as const,
  }));
  const readAiOutputNoteSnapshot = vi.fn(options.readSnapshot);
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      openMind,
      readAiOutputNoteSnapshot,
      getMindStyle: async () => DEFAULT_MIND_STYLE,
      getMindSettings: async () => ({}),
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : vi.fn(async () => []),
    },
  );
  const emptySelection = () => ({
    rangeCount: 0,
    isCollapsed: true,
    anchorNode: null,
    focusNode: null,
    removeAllRanges: () => undefined,
    addRange: () => undefined,
  });
  const window = Object.assign(document.defaultView, {
    incarnamind: bridge,
    incarnamindFiles: {},
    getSelection: emptySelection,
    reportError: () => undefined,
    matchMedia: () => ({ matches: false }),
    CSS: { escape: (value: string) => value },
  });
  Object.defineProperty(document, "getSelection", { value: emptySelection, configurable: true });
  for (const [key, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    CSS: window.CSS,
    requestAnimationFrame: (): number => 0,
    cancelAnimationFrame: (): void => undefined,
    navigator: {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 0,
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(key, value);
  }

  vi.resetModules();
  const previewPath = "../../src/renderer/src/components/artifacts/ArtifactPreview";
  const { ArtifactPreview } = (await import(previewPath)) as {
    ArtifactPreview: ComponentType<{ item: AiOutput; version: AiOutputVersion | null }>;
  };
  const { useAppStore } = await import("../../src/renderer/src/store");
  const setLanguage = (language: "en" | "zh-CN") => {
    useAppStore.setState(
      (state) =>
        ({
          settings: { ...state.settings, language },
          minds: [{ id: "mind-timetable", title: "Ferry timetable", autoTitle: "" }],
        }) as never,
    );
  };
  setLanguage("en");

  const container = document.createElement("div", {});
  document.body.appendChild(container);
  const root = createRoot(container);

  const render = async (item: AiOutput, version: AiOutputVersion | null) => {
    await act(async () => {
      root.render(createElement(ArtifactPreview, { item, version }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
  };

  return { container, render, unmount, setLanguage, openMind, readAiOutputNoteSnapshot };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("ArtifactPreview Note version snapshots", () => {
  // protects=a numbered Note version (including the latest version, e.g. 3 of 3) renders ONLY its saved snapshot and saved version title (even after the live Note is renamed) and never loads the live Note; fails_when=the latest numbered version calls openMind, displays live text, or shows the post-turn renamed live Note title under 3 of 3
  test("renders the latest numbered version from its saved snapshot with its saved title after the live Note is renamed, and never loads the live Note", async () => {
    const v1 = makeVersion(1);
    const v2 = makeVersion(2);
    const v3 = makeVersion(3);
    const item: AiOutput = {
      ...makeNoteItem([v1, v2, v3]),
      name: "Renamed live timetable",
    };
    const mounted = await mountPreview({
      readSnapshot: async (id) =>
        id === "out-v3" ? noteSnapshotBytes("Saved version 3 snapshot text.") : null,
    });
    try {
      await mounted.render(item, v3);
      expect(mounted.readAiOutputNoteSnapshot).toHaveBeenCalledWith("out-v3");
      expect(mounted.openMind).not.toHaveBeenCalled();
      expect(mounted.container.querySelector("h1")?.textContent).toBe("Ferry timetable");
      expect(mounted.container.textContent).not.toContain("Renamed live timetable");
      expect(mounted.container.textContent).toContain("Saved version 3 snapshot text.");
      expect(mounted.container.textContent).not.toContain("LIVE USER EDIT");
    } finally {
      await mounted.unmount();
    }
  });

  // protects=a Note version with no saved snapshot (hasSnapshot false or null bytes from core) shows a plain missing-snapshot message in English and Chinese instead of silently falling back to the live Note; fails_when=a missing snapshot calls openMind and shows live text under a numbered version
  test("shows a plain missing-snapshot message instead of live text when a version has no snapshot", async () => {
    const legacyV1 = makeVersion(1, { hasSnapshot: false });
    const legacyItem = makeNoteItem([legacyV1]);
    const missingBytesV1 = makeVersion(1, { hasSnapshot: true });
    const missingBytesItem = makeNoteItem([missingBytesV1]);
    const mounted = await mountPreview({
      readSnapshot: async () => null,
    });
    try {
      await mounted.render(legacyItem, legacyV1);
      expect(mounted.openMind).not.toHaveBeenCalled();
      expect(mounted.readAiOutputNoteSnapshot).not.toHaveBeenCalled();
      const notice = mounted.container.querySelector(
        '[data-testid="artifact-preview-note-no-snapshot"]',
      );
      expect(notice?.textContent).toBe(
        "No saved snapshot for this version. Open the note to read its current text.",
      );

      await act(async () => mounted.setLanguage("zh-CN"));
      await mounted.render(legacyItem, legacyV1);
      expect(
        mounted.container.querySelector('[data-testid="artifact-preview-note-no-snapshot"]')
          ?.textContent,
      ).toBe("这一版没有保存快照。打开笔记可查看当前内容。");

      await act(async () => mounted.setLanguage("en"));
      await mounted.render(missingBytesItem, missingBytesV1);
      expect(mounted.readAiOutputNoteSnapshot).toHaveBeenCalledWith("out-v1");
      expect(mounted.openMind).not.toHaveBeenCalled();
      expect(
        mounted.container.querySelector('[data-testid="artifact-preview-note-no-snapshot"]')
          ?.textContent,
      ).toBe("No saved snapshot for this version. Open the note to read its current text.");
    } finally {
      await mounted.unmount();
    }
  });
});
