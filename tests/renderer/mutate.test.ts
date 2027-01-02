import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "../../src/core/errors";
import { ActionProblemLine } from "../../src/renderer/src/components/ActionProblemLine";
import { dismissNewest } from "../../src/renderer/src/escapeDismiss";
import {
  activeActionPlace,
  createMutationControl,
  mutate,
  mutationProblem,
  reapplyPendingOverlays,
  useActionProblems,
  withOverlay,
} from "../../src/renderer/src/mutate";
import { useNotices } from "../../src/renderer/src/notices";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) => translate("en", key, params),
}));

const tEn = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const tZh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let container: HTMLElement | null = null;
let root: Root | null = null;

function installDom() {
  const doc = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const win = doc.defaultView;
  for (const [name, value] of Object.entries({
    document: doc,
    window: win,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    Node: win.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }
  return { doc, win };
}

beforeEach(() => {
  useActionProblems.getState().reset();
  useNotices.setState({ errors: [], confirmation: null });
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});

describe("mutate", () => {
  test("applies immediately, clears prior problem in its place, and resolves ok on success", async () => {
    const unmount = useActionProblems.getState().showPlace("library");
    useActionProblems.getState().show({
      place: "library",
      message: () => "Prior problem",
      action: { label: () => "Dismiss", run: () => undefined },
    });
    expect(useActionProblems.getState().problems).toHaveLength(1);

    let value = "Before";
    const call = deferred<string>();
    const pending = mutate({
      place: "library",
      apply: () => {
        value = "After";
      },
      revert: () => {
        value = "Before";
      },
      call: () => call.promise,
    });

    // Applied synchronously before the core answers, and cleared the old problem line.
    expect(value).toBe("After");
    expect(useActionProblems.getState().problems).toHaveLength(0);

    call.resolve("Confirmed");
    const result = await pending;
    expect(result).toEqual({ ok: true, value: "Confirmed" });
    expect(value).toBe("After");
    expect(useActionProblems.getState().problems).toHaveLength(0);
    expect(useNotices.getState().errors).toHaveLength(0);
    unmount();
  });

  test("reverts and shows one in-place problem line (not corner notice) when the core refuses", async () => {
    const unmount = useActionProblems.getState().showPlace("library");
    let value = "Original";
    let refused = false;
    const control = createMutationControl();
    control.onRefused = () => {
      refused = true;
    };
    const retry = vi.fn();

    const result = await mutate({
      place: "library",
      control,
      apply: () => {
        value = "Changed";
      },
      revert: () => {
        value = "Original";
      },
      call: () => Promise.reject(new Error("disk busy")),
      problem: (error) => mutationProblem("library", error, retry),
    });

    expect(result.ok).toBe(false);
    expect(value).toBe("Original");
    expect(refused).toBe(true);
    expect(await control.settled).toBe(false);
    expect(useNotices.getState().errors).toHaveLength(0);
    const [shown] = useActionProblems.getState().problems;
    expect(shown?.place).toBe("library");
    expect(shown?.action.label(tEn)).toBe("Try again");
    expect(shown?.action.label(tZh)).toBe("重试");
    unmount();
  });

  test("a failure said in the User's language keeps no English copy in its tooltip", () => {
    const taken = new InvalidInputError({ key: "error.folder.nameTaken" });
    expect(mutationProblem("sidebar", taken).title).toBeUndefined();
    expect(mutationProblem("sidebar", new Error("disk busy")).title).toBe("disk busy");
  });

  test("refusal arriving after the User already undid does not revert again or overwrite newer state", async () => {
    const unmount = useActionProblems.getState().showPlace("library");
    let value = "Original";
    let revertCount = 0;
    let withdrawn = false;
    const control = createMutationControl();
    control.onRefused = () => {
      withdrawn = true;
    };
    const call = deferred<void>();

    const pending = mutate({
      place: "library",
      control,
      apply: () => {
        value = "First edit";
      },
      overlay: () => {
        value = "First edit";
      },
      revert: () => {
        revertCount += 1;
        value = "Original";
      },
      call: () => call.promise,
    });

    expect(value).toBe("First edit");

    // User undoes while in flight, then makes a newer edit before the first call rejects.
    control.undone = true;
    control.stopOverlay();
    value = "Original";
    value = "Newer edit";

    // The overlay was stopped, so incoming core snapshots do not re-apply the undone edit.
    reapplyPendingOverlays();
    expect(value).toBe("Newer edit");

    // Now the first call refuses: must NOT re-revert or show a problem line.
    call.reject(new Error("refused late"));
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(revertCount).toBe(0);
    expect(value).toBe("Newer edit");
    expect(withdrawn).toBe(true);
    expect(useActionProblems.getState().problems).toHaveLength(0);
    expect(useNotices.getState().errors).toHaveLength(0);
    unmount();
  });

  test("keeps in-flight overlay over incoming snapshots and stops it once settled", async () => {
    let items = ["Alpha", "Beta"];
    const call = deferred<void>();

    const pending = mutate({
      place: "library",
      apply: () => {
        items = items.filter((each) => each !== "Alpha");
      },
      overlay: () => {
        items = items.filter((each) => each !== "Alpha");
      },
      revert: () => {
        items = ["Alpha", "Beta"];
      },
      call: () => call.promise,
    });

    expect(items).toEqual(["Beta"]);

    // Background snapshot arrives with stale "Alpha" still in it: overlay prevents flicker.
    items = ["Alpha", "Beta", "Gamma"];
    reapplyPendingOverlays();
    expect(items).toEqual(["Beta", "Gamma"]);

    call.resolve(undefined);
    await pending;

    // Once settled, the overlay is gone so a later restore snapshot keeps "Alpha".
    items = ["Alpha", "Beta", "Gamma"];
    reapplyPendingOverlays();
    expect(items).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  test("withOverlay protects Undo against racing core events while in flight", async () => {
    let name = "Before";
    const restore = deferred<void>();
    const running = withOverlay(
      () => {
        name = "Before";
      },
      async () => {
        await restore.promise;
      },
    );

    // Stale event from the original rename arrives before Undo finishes.
    name = "Renamed";
    reapplyPendingOverlays();
    expect(name).toBe("Before");

    restore.resolve(undefined);
    await running;

    name = "Updated later";
    reapplyPendingOverlays();
    expect(name).toBe("Updated later");
  });

  test("scoped reapplyPendingOverlays skips overlays for unrelated lists", async () => {
    const docOverlay = vi.fn();
    const delOverlay = vi.fn();
    const call1 = deferred<void>();
    const call2 = deferred<void>();
    const p1 = mutate({
      apply: () => undefined,
      overlay: docOverlay,
      overlayScopes: ["documents"],
      revert: () => undefined,
      call: () => call1.promise,
    });
    const p2 = mutate({
      apply: () => undefined,
      overlay: delOverlay,
      overlayScopes: ["deleted"],
      revert: () => undefined,
      call: () => call2.promise,
    });

    reapplyPendingOverlays("deleted");
    expect(docOverlay).not.toHaveBeenCalled();
    expect(delOverlay).toHaveBeenCalledTimes(1);

    reapplyPendingOverlays("documents");
    expect(docOverlay).toHaveBeenCalledTimes(1);
    expect(delOverlay).toHaveBeenCalledTimes(1);

    call1.resolve(undefined);
    call2.resolve(undefined);
    await Promise.all([p1, p2]);
  });

  test("scoped reapplyPendingOverlays preserves order when a matched overlay writes another list", async () => {
    const order: string[] = [];
    const call1 = deferred<void>();
    const call2 = deferred<void>();
    const p1 = mutate({
      apply: () => undefined,
      overlay: () => order.push("mixed"),
      overlayScopes: ["minds", "library"],
      revert: () => undefined,
      call: () => call1.promise,
    });
    const p2 = mutate({
      apply: () => undefined,
      overlay: () => order.push("minds-only"),
      overlayScopes: ["minds"],
      revert: () => undefined,
      call: () => call2.promise,
    });

    reapplyPendingOverlays("library");
    expect(order).toEqual(["mixed", "minds-only"]);

    call1.resolve(undefined);
    call2.resolve(undefined);
    await Promise.all([p1, p2]);
  });

  test("non-retryable InvalidInputError offers Dismiss instead of Try again", () => {
    const err = Object.assign(new Error("A Document’s name can’t be longer than 500 characters."), {
      name: "InvalidInputError",
    });
    const problem = mutationProblem("library", err, () => undefined);
    expect(problem.action.label(tEn)).toBe("Dismiss");
    expect(problem.action.label(tZh)).toBe("关闭");
  });

  test("falls back to sidebar when the originating place is unmounted, and to corner notice when none is mounted", () => {
    const unmountSidebar = useActionProblems.getState().showPlace("sidebar");
    useActionProblems.getState().show(
      {
        place: "library",
        message: () => "Move failed",
        action: { label: () => "Dismiss", run: () => undefined },
      },
      new Error("Move failed"),
    );
    expect(useActionProblems.getState().problems[0]?.place).toBe("sidebar");
    expect(useNotices.getState().errors).toHaveLength(0);

    unmountSidebar();
    useActionProblems.getState().show(
      {
        place: "library",
        message: () => "Fallback",
        action: { label: () => "Dismiss", run: () => undefined },
      },
      new Error("Fallback"),
    );
    expect(useNotices.getState().errors).toHaveLength(1);
  });

  test("activeActionPlace reads the focused data-surface ancestor", () => {
    const { doc } = installDom();
    const div = doc.createElement("div", {});
    div.setAttribute("data-surface", "deleted");
    const button = doc.createElement("button", {});
    div.appendChild(button);
    doc.body.appendChild(div);
    Object.defineProperty(doc, "activeElement", { value: button, configurable: true });
    expect(activeActionPlace("library")).toBe("deleted");
    Object.defineProperty(doc, "activeElement", { value: doc.body, configurable: true });
    expect(activeActionPlace("sidebar")).toBe("sidebar");
  });
});

describe("ActionProblemLine", () => {
  test("renders the problem in place, runs its action, and dismisses on Esc", async () => {
    const { doc } = installDom();
    const retry = vi.fn();
    const host = doc.createElement("div", {});
    container = host;
    doc.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(createElement(ActionProblemLine, { place: "library" }));
    });
    expect(host.querySelector('[data-testid="action-problem"]')).toBeNull();

    await act(async () => {
      useActionProblems.getState().show({
        place: "library",
        message: () => "Couldn’t move that Document.",
        action: { label: () => "Try again", testId: "action-problem-action", run: retry },
      });
    });

    expect(host.querySelector('[data-testid="action-problem-message"]')?.textContent).toBe(
      "Couldn’t move that Document.",
    );

    await act(async () => {
      const btn = host.querySelector(
        '[data-testid="action-problem-action"]',
      ) as HTMLButtonElement | null;
      btn?.click();
    });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="action-problem"]')).toBeNull();

    // Esc dismisses it too.
    await act(async () => {
      useActionProblems.getState().show({
        place: "library",
        message: () => "Name is too long.",
        action: { label: () => "Dismiss", testId: "action-problem-action", run: () => undefined },
      });
    });
    expect(host.querySelector('[data-testid="action-problem"]')).not.toBeNull();

    await act(async () => {
      expect(dismissNewest()).toBe(true);
    });
    expect(host.querySelector('[data-testid="action-problem"]')).toBeNull();
  });
});
