/**
 * A Document's Tags footer (#4649): while Organize is frozen it shows no "Suggested Tags to
 * confirm" line, no Review button and no Re-tag automatically, since nothing opens Suggestions;
 * Manage Tags… stays. With Organize back, all three show again.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  vi.unstubAllGlobals();
  vi.resetModules();
});

const DOCUMENT = {
  id: "lease",
  name: "Lease",
  status: "ready",
  tagging: "tagged",
  tags: [],
  updatedAt: "2026-12-01T00:00:00.000Z",
};

/** The footer under the Tag picker of a Document whose suggested Tags wait in Suggestions. */
async function footer(frozen: boolean) {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  Object.defineProperty(document, "styleSheets", { value: [] });
  const window = document.defaultView;
  const asked: string[] = [];
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each
          ? each[name as keyof typeof each]
          : () => {
              asked.push(String(name));
              return Promise.resolve(undefined);
            },
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useOrganizeReview } = await import("../../src/renderer/src/organizeReview");
  useAppStore.setState({
    settings: { language: "en", user: { personId: "person" } },
    tags: [{ id: "t1", name: "Lease", createdAt: "2026-01-01T00:00:00.000Z" }],
    library: {
      groups: [],
      deletedGroups: [],
      assignments: [],
      settings: { automatic: false },
      asksFor: [],
      reviewCount: 1,
      ...(frozen && { organizeFrozen: true }),
    },
  } as never);
  useOrganizeReview.setState({
    review: { items: [{ documentId: DOCUMENT.id, tags: [{ name: "Lease" }] }] },
  } as never);
  const container = document.createElement("div", {});
  document.body.append(container);
  const root = createRoot(container);
  cleanup = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  // Loaded by path, as the other component tests are: the node typecheck reads no JSX.
  const path = "../../src/renderer/src/components/DocumentTags.tsx";
  const { DocumentTagFooter }: { DocumentTagFooter: ComponentType<Record<string, unknown>> } =
    await import(path);
  await act(() =>
    root.render(createElement(DocumentTagFooter, { item: DOCUMENT, close: () => undefined })),
  );
  const shown = (id: string) => container.querySelector(`[data-testid="${id}"]`) !== null;
  return {
    why: container.querySelector('[data-testid="document-tagging-why"]')?.textContent ?? null,
    review: shown("document-tagging-review"),
    retag: shown("retag-document"),
    manage: shown("open-tags-dialog"),
    asked,
  };
}

describe("a Document's Tags footer while Organize is frozen (#4649)", () => {
  // protects=while Organize is frozen the footer sends nobody to Suggestions: no waiting line, no Review button, no Re-tag automatically, and Suggestions aren't read; Manage Tags… stays; fails_when=any of the three shows or the footer reads Suggestions
  test("shows no way into Suggestions while frozen", async () => {
    const seen = await footer(true);
    expect(seen).toMatchObject({ review: false, retag: false, manage: true });
    expect(seen.why).not.toContain("Suggested Tags");
    expect(seen.asked).not.toContain("getOrganizeReview");
  });

  // protects=with Organize back the waiting line, its Review button and Re-tag automatically show as before; fails_when=the switch hides them for good
  test("shows the waiting line, Review and Re-tag automatically with Organize on", async () => {
    const seen = await footer(false);
    expect(seen).toMatchObject({ review: true, retag: true, manage: true });
    expect(seen.why).toContain("Suggested Tags to confirm");
  });
});
