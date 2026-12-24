import { DOMParser } from "linkedom";
import { vi } from "vitest";
import type { Core, CoreEventName } from "../../src/core";
import type { DocumentGroupAssignment, LibraryGroup, Mind } from "../../src/core/api";

const EVENTS = [
  "minds.changed",
  "documents.removed",
  "documents.moved",
  "documents.renamed",
  "library.assignments",
  "library.changed",
  "document.status",
  "canvases.changed",
] as const satisfies readonly CoreEventName[];

type Call = (...args: unknown[]) => unknown;

/** Longer than the store gathers the Documents' events for, so nothing it was told is still to be shown. */
const QUIET_MS = 130;

/** One app window over the test's core: its own store and Undo, and the wire its calls go over. */
export interface LibraryWindow {
  store: typeof import("../../src/renderer/src/store")["useAppStore"];
  undo: typeof import("../../src/renderer/src/undo")["useUndo"];
  deleted: typeof import("../../src/renderer/src/recentlyDeleted");
  problems: typeof import("../../src/renderer/src/mutate")["useActionProblems"];
  /** Holds this window's calls of a method until the function it returns is called. */
  hold(method: string): () => void;
  /** Refuses this window's next calls of a method, before the core sees them. */
  refuse(method: string, times?: number): void;
  refuseNothing(): void;
  /** Answers every call still held. */
  letGo(): void;
  /** How often this window called a method. */
  calls(method: string): number;
}

/**
 * The windows of one core, as the app wires them: each window's calls reach the core in the order
 * they were made, and what the core says and answers reaches it in the order it was sent.
 */
export async function openLibraryWindows(count: number) {
  let core: Core;
  let busy = 0;
  let quietFor = 0;
  const heard = () => {
    quietFor = 0;
  };
  const told: ((event: string, payload: unknown) => void)[] = [];
  const windows: LibraryWindow[] = [];

  for (let at = 0; at < count; at += 1) {
    const listeners = new Set<{ event: string; run: Call }>();
    const holds = new Map<string, { answered: Promise<void>; answer: () => void }>();
    const refusals = new Map<string, number>();
    const called = new Map<string, number>();
    let wire: Promise<void> = Promise.resolve();
    const deliver = (run: () => void) => {
      wire = wire.then(
        () =>
          new Promise<void>((resolve) =>
            setImmediate(() => {
              heard();
              run();
              resolve();
            }),
          ),
      );
    };
    told.push((event, payload) => {
      const copy = structuredClone(payload);
      deliver(() => {
        for (const each of [...listeners]) if (each.event === event) each.run(copy);
      });
    });
    const call = async (method: string, args: unknown[]) => {
      called.set(method, (called.get(method) ?? 0) + 1);
      busy += 1;
      try {
        await holds.get(method)?.answered;
        await new Promise((resolve) => setImmediate(resolve));
        return await new Promise((resolve, reject) => {
          const left = refusals.get(method) ?? 0;
          if (left > 0) {
            refusals.set(method, left - 1);
            deliver(() => reject(new Error("database is busy")));
            return;
          }
          const run = (core as unknown as Record<string, Call | undefined>)[method];
          if (!run) {
            deliver(() => resolve(undefined));
            return;
          }
          Promise.resolve()
            .then(() => run.apply(core, args))
            .then(
              (value) => deliver(() => resolve(structuredClone(value))),
              (error: unknown) => deliver(() => reject(error)),
            );
        });
      } finally {
        busy -= 1;
        heard();
      }
    };
    const bridge = new Proxy(
      {},
      {
        get: (_target, name) => {
          if (name === "on") {
            return (event: string, run: Call) => {
              const listener = { event, run };
              listeners.add(listener);
              return () => listeners.delete(listener);
            };
          }
          return (...args: unknown[]) => call(String(name), args);
        },
      },
    );
    const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
    const kept = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
      clear: () => kept.clear(),
    };
    const view = page.defaultView;
    Object.assign(view, { incarnamind: bridge, incarnamindFiles: bridge, localStorage });
    vi.stubGlobal("window", view);
    vi.stubGlobal("document", page);
    vi.stubGlobal("navigator", { userAgent: "node", languages: ["en"] });
    vi.stubGlobal("localStorage", localStorage);
    vi.resetModules();
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useUndo } = await import("../../src/renderer/src/undo");
    const deleted = await import("../../src/renderer/src/recentlyDeleted");
    const { useActionProblems } = await import("../../src/renderer/src/mutate");
    // As the Recently deleted page does while it is open.
    deleted.watchDeleted(() => void deleted.useDeleted.getState().refresh());
    windows.push({
      store: useAppStore,
      undo: useUndo,
      deleted,
      problems: useActionProblems,
      hold(method) {
        const { promise, resolve } = Promise.withResolvers<void>();
        const answer = () => {
          holds.delete(method);
          resolve();
        };
        holds.set(method, { answered: promise, answer });
        return answer;
      },
      refuse: (method, times = 1) => refusals.set(method, times),
      refuseNothing: () => refusals.clear(),
      letGo: () => {
        for (const { answer } of [...holds.values()]) answer();
      },
      calls: (method) => called.get(method) ?? 0,
    });
  }

  /**
   * Until no call waits and the core has said nothing for a while. Counted in timers, not read off
   * the clock: on a machine that stood still the clock is past QUIET_MS before the store's own timer
   * has run (#4184).
   */
  const quiet = async () => {
    heard();
    while (busy > 0 || quietFor < QUIET_MS) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      quietFor += 10;
    }
  };

  /** Has the windows show this core, with nothing to undo. */
  const show = async (next: Core) => {
    core = next;
    for (const event of EVENTS) {
      core.on(event, (payload) => {
        heard();
        for (const tell of told) tell(event, payload);
      });
    }
    await read();
  };
  const read = async () => {
    await quiet();
    for (const { store, undo, problems, deleted } of windows) {
      store.setState({
        minds: structuredClone(await core.listMinds()),
        documents: structuredClone(await core.listDocuments()),
        library: structuredClone(await core.getLibrary()),
      });
      undo.setState({ done: [], undone: [], line: null, running: null, aside: [] });
      problems.setState({ problems: [], places: ["library", "sidebar", "deleted"] });
      await deleted.useDeleted.getState().refresh();
    }
  };

  const shown = ({ store, deleted }: LibraryWindow) => {
    const { minds, documents, library } = store.getState();
    return pictureOf({
      minds,
      documents,
      groups: library?.groups ?? [],
      assignments: library?.assignments ?? [],
      deleted: deleted.useDeleted.getState().items ?? [],
    });
  };
  const held = async () => {
    const { groups, assignments } = await core.getLibrary();
    return pictureOf({
      minds: await core.listMinds(),
      documents: await core.listDocuments(),
      groups,
      assignments,
      deleted: await core.listDeleted(),
    });
  };
  return { windows, show, read, quiet, shown, held };
}

interface Named {
  id: string;
  name: string;
}

/** What a User sees of the Library, by name, in an order of its own. */
function pictureOf(library: {
  minds: readonly Pick<Mind, "title" | "folderId">[];
  documents: readonly Named[];
  groups: readonly Pick<LibraryGroup, "id" | "name" | "parentId">[];
  assignments: readonly DocumentGroupAssignment[];
  deleted: readonly { kind: string; name: string }[];
}) {
  const folders = new Map(library.groups.map((group) => [group.id, group.name]));
  const inFolder = (id: string | null | undefined) =>
    id ? ` in ${folders.get(id) ?? "a Folder that isn't there"}` : "";
  const filed = new Map(library.assignments.map((each) => [each.documentId, each.groupId]));
  return {
    notes: library.minds.map((mind) => `${mind.title}${inFolder(mind.folderId)}`).sort(),
    documents: library.documents
      .map((each) => `${each.name}${inFolder(filed.get(each.id))}`)
      .sort(),
    folders: library.groups.map((group) => `${group.name}${inFolder(group.parentId)}`).sort(),
    recentlyDeleted: library.deleted.map((each) => `${each.kind} ${each.name}`).sort(),
  };
}
