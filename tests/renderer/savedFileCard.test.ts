/**
 * The card of a file the User's AI saved or handed over (#3751, #3653): unified action order
 * across every file card (Open, then quiet outlined Check when unchecked text exists, then
 * Show in Finder/folder inside its menu). Only the newest press's problem shows under the card.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentProps, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";

/** A press's answer, held until the test settles it. */
function held() {
  let fail: (error: Error) => void = () => {};
  let done: () => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  return { promise, fail, done };
}

/** The card in a DOM with no layout, the system's Open and Show answered as each test says. */
async function mounted(
  open: () => Promise<void>,
  show: () => Promise<void>,
  showDocument: (documentId: string) => Promise<void> = () => Promise.resolve(),
  calls: Record<string, unknown> = {},
) {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const bridge = new Proxy(
    { on: () => () => undefined, ...calls } as Record<string | symbol, unknown>,
    { get: (target, name) => target[name] ?? vi.fn(async () => []) },
  );
  const window = Object.assign(document.defaultView, {
    incarnamind: bridge,
    incarnamindFiles: {
      openSavedFile: open,
      showSavedFile: show,
      showDocumentInFolder: showDocument,
    },
    reportError: () => undefined,
    matchMedia: () => ({ matches: true }),
  });
  for (const [key, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    navigator: { platform: "MacIntel" },
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(key, value);
  }
  const path = "../../src/renderer/src/components/noteAsk/SavedFileCard.tsx";
  const { SavedFileCard } = (await import(path)) as {
    SavedFileCard: ComponentType<{
      file?: { path: string; name: string };
      handed?: {
        fileId: string;
        documentId: string | null;
        mindId: string | null;
        kind: "pptx" | "xlsx" | "docx" | "pdf";
        title: string;
        version: number;
        status: "checked" | "running" | "not-checked";
        why: string | null;
      };
    }>;
  };
  const { useAppStore } = await import("../../src/renderer/src/store");
  const openDocument = vi.fn(async () => null);
  const openMind = vi.fn();
  const setLanguage = (language: "en" | "zh-CN") => {
    useAppStore.setState({
      settings: { language, user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
    } as never);
  };
  useAppStore.setState({ openDocument, openMind, documents: [], minds: [] });
  setLanguage("en");
  const container = document.createElement("div", {});
  document.body.append(container);
  const root = createRoot(container);
  const file = {
    path: "/Users/ada/Documents/IncarnaMind/Harbour brief.docx",
    name: "Harbour brief.docx",
  };
  await act(async () => root.render(createElement(SavedFileCard, { file })));
  const press = (testId: string) =>
    act(async () => {
      (container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null)?.click();
    });
  const openMenu = () =>
    act(async () => {
      const menu = container.querySelector('[data-testid="note-column-saved-menu"]');
      if (!menu) return;
      Object.assign(menu, {
        hidePopover: () => undefined,
        showPopover: () => undefined,
        matches: () => false,
      });
      const ev = Object.assign(new window.Event("beforetoggle"), { newState: "open" });
      menu.dispatchEvent(ev);
    });
  const showFromMenu = async () => {
    await openMenu();
    await press("note-column-saved-show");
  };
  return {
    container,
    SavedFileCard,
    root,
    setLanguage,
    useAppStore,
    openDocument,
    openMind,
    open: () => press("note-column-saved-open"),
    pressCard: () => press("note-column-saved-main"),
    cardButton: () =>
      container.querySelector('[data-testid="note-column-saved-main"]') as HTMLButtonElement | null,
    openMenu,
    show: showFromMenu,
    check: () => press("note-column-saved-check"),
    problem: () =>
      container.querySelector('[data-testid="note-column-saved-problem"]')?.textContent ?? null,
    why: () =>
      container.querySelector('[data-testid="note-column-saved-why"]')?.textContent ?? null,
    unmount: () => act(async () => root.unmount()),
  };
}

describe("the card of a file the User's AI saved or handed over", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // protects=an Open that fails after a newer Show has said why it failed leaves the Show's line, the newest press's, under the card (#3751); fails_when=the older Open's late failure replaces the newer Show's line
  test("an older press that fails late keeps the newer press's problem", async () => {
    const opening = held();
    const card = await mounted(
      () => opening.promise,
      () => Promise.reject(new Error("The folder can't be shown.")),
    );
    await card.open();
    await card.show();
    expect(card.problem()).toContain("The folder can't be shown.");

    await act(async () => opening.fail(new Error("The file is open elsewhere.")));
    expect(card.problem()).toContain("The folder can't be shown.");
    expect(card.problem()).not.toContain("open elsewhere");
    await card.unmount();
  });

  // protects=an Open that fails after a newer Show worked shows no problem line at all: the newest press went well (#3751); fails_when=the older Open's late failure puts a line under the card
  test("an older press that fails after a newer one worked shows no problem", async () => {
    const opening = held();
    const card = await mounted(
      () => opening.promise,
      () => Promise.resolve(),
    );
    await card.open();
    await card.show();
    await act(async () => opening.fail(new Error("The file is open elsewhere.")));
    expect(card.problem()).toBeNull();
    await card.unmount();
  });

  // protects=a handed-over file with unchecked text renders real kind icon/label, Open then Check then menu (with Show in Finder) in order, accessible names in EN and zh-CN, and shows User why when present (#3653); fails_when=actions differ in order, Check lacks tick/class, or Show in Finder is missing from the menu
  test("handed-over file with unchecked mindId renders real kind, Open -> Check -> More menu with Show in Finder, and User why", async () => {
    const showDocument = vi.fn(async () => undefined);
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
      showDocument,
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-deck", name: "Board review" }] as never,
      minds: [{ id: "mind-check", title: "Board review" }] as never,
    });
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "not-checked",
            why: null,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-kind="pptx"]')).not.toBeNull();
    expect(
      card.container.querySelector('[data-testid="note-column-saved-kind"]')?.textContent,
    ).toBe("PowerPoint");

    const actionButtons = [
      ...card.container.querySelectorAll(".note-column-saved-actions > button"),
    ].map((el) => el.getAttribute("data-testid"));
    expect(actionButtons).toEqual([
      "note-column-saved-open",
      "note-column-saved-check",
      "note-column-saved-more",
    ]);

    const openBtn = card.container.querySelector('[data-testid="note-column-saved-open"]');
    const checkBtn = card.container.querySelector('[data-testid="note-column-saved-check"]');
    expect(openBtn?.textContent).toBe("Open");
    expect(openBtn?.getAttribute("aria-label")).toBe("Open “Board review”");
    expect(checkBtn?.textContent).toBe("Check");
    expect(checkBtn?.getAttribute("aria-label")).toBe("Check “Board review”");
    expect(checkBtn?.className).toContain("note-column-saved-check");
    expect(checkBtn?.querySelector("svg")).not.toBeNull();
    expect(card.why()).toBeNull();

    // Show in Finder is inside the More menu and calls showDocumentInFolder for handed files.
    await card.show();
    expect(showDocument).toHaveBeenCalledWith("doc-deck");

    // User-facing why shows even when mindId is non-null (e.g. local-mode, no-documents, failed).
    const localWhy = "Not checked: “Keep everything on this computer” is on.";
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "not-checked",
            why: localWhy,
          },
        }),
      ),
    );
    expect(card.why()).toBe(localWhy);

    await card.open();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-deck" });
    await card.check();
    expect(card.openMind).toHaveBeenCalledWith("mind-check");

    await act(async () => card.setLanguage("zh-CN"));
    expect(
      card.container.querySelector('[data-testid="note-column-saved-open"]')?.textContent,
    ).toBe("打开");
    expect(
      card.container
        .querySelector('[data-testid="note-column-saved-open"]')
        ?.getAttribute("aria-label"),
    ).toBe("打开“Board review”");
    expect(
      card.container.querySelector('[data-testid="note-column-saved-check"]')?.textContent,
    ).toBe("核对");
    expect(
      card.container
        .querySelector('[data-testid="note-column-saved-check"]')
        ?.getAttribute("aria-label"),
    ).toBe("核对“Board review”");
    await card.unmount();
  });

  // protects=a save_as_word card strips its .docx extension and puts Show in Finder inside its More menu in EN and zh-CN, matching every other file card (#3653); fails_when=.docx still shows on the card title or Show in Finder is missing from the menu
  test("strips .docx extension and puts Show in Finder inside the card menu in EN and zh-CN", async () => {
    const show = vi.fn(async () => undefined);
    const card = await mounted(() => Promise.resolve(), show);
    expect(card.container.querySelector(".note-column-made-title")?.textContent).toBe(
      "Harbour brief",
    );
    const openBtn = card.container.querySelector('[data-testid="note-column-saved-open"]');
    const moreBtn = card.container.querySelector('[data-testid="note-column-saved-more"]');
    expect(openBtn?.getAttribute("aria-label")).toBe("Open “Harbour brief”");
    expect(moreBtn).not.toBeNull();

    await card.openMenu();
    const showItem = card.container.querySelector('[data-testid="note-column-saved-show"]');
    expect(showItem?.textContent).toBe("Show in Finder");
    expect(showItem?.getAttribute("aria-label")).toBe("Show “Harbour brief” in Finder");

    await act(async () => card.setLanguage("zh-CN"));
    const zhItem = card.container.querySelector('[data-testid="note-column-saved-show"]');
    expect(zhItem?.textContent).toBe("在访达中显示");
    expect(zhItem?.getAttribute("aria-label")).toBe("在访达中显示“Harbour brief”");

    await card.show();
    expect(show).toHaveBeenCalledTimes(1);
    await card.unmount();
  });

  // protects=a handed-over file with mindId null (e.g. workbook over 1,000 typed numbers) offers Open and More menu (no Check) and shows plain-words why in one line (#3653, #3963); fails_when=Check button shows for null mindId or why line is missing
  test("handed-over file without mindId renders Open and menu (no Check) and shows why in plain words", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-wb", name: "Large model" }] as never,
    });
    const why = "Not checked: more than 1,000 typed numbers.";
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-wb",
            documentId: "doc-wb",
            mindId: null,
            kind: "xlsx",
            title: "Large model",
            version: 1,
            status: "not-checked",
            why,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-kind="xlsx"]')).not.toBeNull();
    expect(
      card.container.querySelector('[data-testid="note-column-saved-kind"]')?.textContent,
    ).toBe("Excel");
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).not.toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-more"]')).not.toBeNull();
    expect(card.why()).toBe(why);
    await card.open();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-wb" });
    await card.unmount();
  });

  // protects=pressing a file's card goes to its tab; a Word file's Open still opens Word, and only a file with no Document yet opens there from its card (#4154); fails_when=a press opens Word for a file that has a tab, or does nothing for one still on disk
  test("pressing a file's card opens its tab, or does what Open does when it has none", async () => {
    const openSaved = vi.fn(async () => undefined);
    const card = await mounted(openSaved, () => Promise.resolve());
    const file = { path: "/Users/ada/Documents/IncarnaMind/Tides.docx", name: "Tides.docx" };
    const handed = (documentId: string | null, kind: "pptx" | "docx") => ({
      fileId: `file-${kind}`,
      documentId,
      mindId: null,
      kind,
      title: "Tides",
      version: 1,
      status: "checked" as const,
      why: null,
    });
    const render = (props: ComponentProps<typeof card.SavedFileCard>) =>
      act(async () => card.root.render(createElement(card.SavedFileCard, props)));
    card.useAppStore.setState({
      documents: [
        { id: "doc-deck", name: "Tides" },
        { id: "doc-word", name: "Tides" },
      ] as never,
    });

    await render({ handed: handed("doc-deck", "pptx") });
    await card.pressCard();
    expect(card.openDocument).toHaveBeenLastCalledWith({ documentId: "doc-deck" });

    card.openDocument.mockClear();
    await render({ file, handed: handed("doc-word", "docx") });
    await card.pressCard();
    expect(card.openDocument).toHaveBeenLastCalledWith({ documentId: "doc-word" });
    expect(openSaved).not.toHaveBeenCalled();
    card.openDocument.mockClear();
    await card.open();
    expect(openSaved).toHaveBeenCalledWith(file.path);
    expect(card.openDocument).not.toHaveBeenCalled();

    // While Made by AI hasn't loaded yet, a saved Word file whose Library entry is on the way
    // never opens Word on card press (its Open button still opens Word).
    const { useAiOutputsStore } = await import("../../src/renderer/src/aiOutputsStore");
    await act(async () => {
      useAiOutputsStore.setState({ items: [], loaded: false, failed: false });
      card.useAppStore.setState({ status: { kind: "ready" }, documents: [] } as never);
    });
    openSaved.mockClear();
    await render({ file, handed: handed(null, "docx") });
    expect(card.cardButton()?.disabled).toBe(true);
    await card.pressCard();
    expect(openSaved).not.toHaveBeenCalled();
    expect(card.openDocument).not.toHaveBeenCalled();
    await card.open();
    expect(openSaved).toHaveBeenCalledWith(file.path);

    // Same when the step already names a Document that hasn't arrived in the Library store yet.
    openSaved.mockClear();
    await act(async () => {
      useAiOutputsStore.setState({ items: [], loaded: true, failed: false });
    });
    await render({ file, handed: handed("doc-word", "docx") });
    expect(card.cardButton()?.disabled).toBe(true);
    await card.pressCard();
    expect(openSaved).not.toHaveBeenCalled();
    expect(card.openDocument).not.toHaveBeenCalled();

    // Once the Library entry arrives, pressing the card opens its tab.
    await act(async () =>
      card.useAppStore.setState({ documents: [{ id: "doc-word", name: "Tides" }] as never }),
    );
    await card.pressCard();
    expect(card.openDocument).toHaveBeenLastCalledWith({ documentId: "doc-word" });
    expect(openSaved).not.toHaveBeenCalled();

    // Truly no Library entry after Made by AI loaded: card falls back to Word on disk.
    openSaved.mockClear();
    card.openDocument.mockClear();
    await act(async () => {
      useAiOutputsStore.setState({ items: [], loaded: true, failed: false });
    });
    await render({ file, handed: handed(null, "docx") });
    await card.pressCard();
    expect(openSaved).toHaveBeenCalledWith(file.path);
    expect(card.openDocument).not.toHaveBeenCalled();

    // Removed from the Library: a deck has nowhere to go, a Word file is still on disk.
    await act(async () => {
      card.useAppStore.setState({ documents: [] });
      useAiOutputsStore.setState({
        loaded: true,
        failed: false,
        items: [
          {
            id: "word:file-docx",
            deleted: true,
            versions: [{ version: 1, file: { documentId: "doc-word", mindId: null } }],
          },
        ] as never,
      });
    });
    await render({ handed: handed("doc-deck", "pptx") });
    expect(card.cardButton()?.disabled).toBe(true);
    openSaved.mockClear();
    await render({ file, handed: handed("doc-word", "docx") });
    await card.pressCard();
    expect(openSaved).toHaveBeenCalledWith(file.path);
    expect(card.openDocument).not.toHaveBeenCalled();
    await act(async () => {
      useAiOutputsStore.setState({ items: [], loaded: false, failed: false });
    });
    await card.unmount();
  });

  // protects=a stale Made by AI cache naming a deleted Document doesn't hide a re-handed file's live Document; fails_when=the card shows deleted instead of opening the live Document
  test("prefers the live Document over a stale Made by AI entry naming a deleted one", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    const { useAiOutputsStore } = await import("../../src/renderer/src/aiOutputsStore");
    await act(async () => {
      card.useAppStore.setState({ documents: [{ id: "doc-live", name: "Tides" }] as never });
      useAiOutputsStore.setState({
        loaded: true,
        failed: false,
        items: [
          {
            id: "file:file-deck",
            deleted: true,
            versions: [{ version: 1, file: { documentId: "doc-deleted", mindId: null } }],
          },
        ] as never,
      });
    });
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-live",
            mindId: null,
            kind: "pptx",
            title: "Tides",
            version: 1,
            status: "checked",
            why: null,
          },
        }),
      ),
    );
    await card.pressCard();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-live" });
    expect(card.why()).toBeNull();
    await act(async () => {
      useAiOutputsStore.setState({ items: [], loaded: false, failed: false });
    });
    await card.unmount();
  });

  // protects=a card goes to the Document Made by AI has for the file now: one read after the step, or a new one made once the User deleted the step's (#4154); fails_when=the card keeps what its step named, which was no Document or a deleted one
  test.each([
    ["none yet", null],
    ["one since deleted", "doc-deleted"],
  ])("goes to the file's Document of now when its step named %s", async (_, named) => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    const { useAiOutputsStore } = await import("../../src/renderer/src/aiOutputsStore");
    card.useAppStore.setState({ documents: [{ id: "doc-deck", name: "Tides" }] as never });
    await act(async () => {
      useAiOutputsStore.setState({
        items: [
          {
            id: "file:file-deck",
            deleted: false,
            versions: [{ version: 1, file: { documentId: "doc-deck", mindId: null } }],
          },
        ] as never,
      });
    });
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: named,
            mindId: null,
            kind: "pptx",
            title: "Tides",
            version: 1,
            status: "checked",
            why: null,
          },
        }),
      ),
    );
    await card.pressCard();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-deck" });
    expect(card.why()).toBeNull();
    await card.unmount();
  });

  // protects=Check shows only when a file has text not yet checked (hidden when already checked or running, and hidden when its Check Note is deleted) and a deleted Library Document hides Open and menu (#3653); fails_when=Check renders on an already-checked file or Open stays active for a deleted Document
  test("hides Check once checked and hides Open/menu when a handed-over Document is removed from Library", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-deck", name: "Board review" }] as never,
      minds: [{ id: "mind-check", title: "Board review" }] as never,
    });
    // Already checked -> Check button does NOT render.
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "checked",
            why: null,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).not.toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-more"]')).not.toBeNull();
    expect(card.why()).toBeNull();

    // Not yet checked -> Check button renders until the check Note is deleted.
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "not-checked",
            why: null,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).not.toBeNull();

    // Document deleted (Recently deleted or permanent delete): Open and menu disappear, deleted line shows.
    await act(async () => {
      card.useAppStore.setState({ documents: [] });
    });
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-more"]')).toBeNull();
    expect(card.why()).toBe("Deleted from your Library.");

    // Check Note deleted too: Check button disappears as well.
    await act(async () => {
      card.useAppStore.setState({ minds: [] });
    });
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();

    await act(async () => card.setLanguage("zh-CN"));
    expect(card.why()).toBe("已从资料库删除。");
    await card.unmount();
  });

  // protects=#5002: a file made inside a conversation, which is in our own folder, is still taken out from its card; fails_when=the card's menu offers to show a file that isn't there, or offers nothing
  test("a handed-over file saves a copy, and is shown only where its AI still keeps it", async () => {
    const copied = vi.fn(async () => {
      throw new Error("The disk is full.");
    });
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
      undefined,
      {
        saveHandedFileCopy: copied,
        readHandedFile: async () => ({ onDisk: "now", replacedEdit: null }),
      },
    );
    const { documentOf } = await import("../helpers/storeDocuments");
    const { useHandedOnDisk } = await import("../../src/renderer/src/handedOnDisk");
    const row = (id: string) =>
      card.container.querySelector(`[data-testid="note-column-saved-${id}"]`);
    await act(async () => {
      card.useAppStore.setState({
        documents: [
          documentOf("doc-1", {
            kind: "pptx",
            contentHash: "now",
            keptByApp: true,
            handedBy: "Claude",
          }),
        ],
      });
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "f-1",
            documentId: "doc-1",
            mindId: null,
            kind: "pptx",
            title: "Harbour plan",
            version: 2,
            status: "checked",
            why: null,
          },
        }),
      );
    });
    await act(async () => useHandedOnDisk.setState({ byDocument: { "doc-1": null } }));
    await card.openMenu();
    // Read again as the menu opens, it is there after all.
    await vi.waitFor(() => expect(row("show")).not.toBeNull());
    await act(async () => useHandedOnDisk.setState({ byDocument: { "doc-1": null } }));
    expect(row("show")).toBeNull();
    await act(async () => (row("copy") as HTMLButtonElement | null)?.click());
    expect(copied).toHaveBeenCalledExactlyOnceWith({ documentId: "doc-1", version: { number: 2 } });
    await card.unmount();
  });
});
