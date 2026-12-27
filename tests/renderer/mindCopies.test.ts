import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type Core, DATABASE_FILE, MIND_CONTENT_FIELD } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { errorForWindow } from "../../src/shared/errorWording";
import { createTempDataFolder, startCore } from "../helpers/core";

/*
 * A window's copy of a Mind after a change the core couldn't take (#1119): the
 * real core behind the bridge, its errors as the window gets them, the window's
 * own copy, and a restart to see what was stored.
 */

const bridge = vi.hoisted(() => ({
  core: null as Core | null,
  /** Calls of applyMindUpdate, and how many to drop before or after they reach the core. */
  calls: 0,
  droppedBefore: 0,
  droppedAfter: 0,
  /** Optional custom interceptor for deterministic concurrency / close-race tests. */
  intercept: null as
    | ((mindId: string, update: Uint8Array, next: () => Promise<void>) => Promise<void>)
    | null,
}));

const coreOf = () => {
  if (!bridge.core) throw new Error("No core.");
  return bridge.core;
};

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (...args: Parameters<Core["on"]>) => coreOf().on(...args),
    openMind: (mindId: string) => coreOf().openMind(mindId),
    closeMind: (mindId: string) => coreOf().closeMind(mindId),
    applyMindUpdate: async (mindId: string, update: Uint8Array) => {
      bridge.calls += 1;
      const runCore = async () => {
        try {
          await coreOf().applyMindUpdate(mindId, update);
        } catch (error) {
          throw errorForWindow(error);
        }
      };
      if (bridge.intercept) {
        await bridge.intercept(mindId, update, runCore);
        return;
      }
      if (bridge.droppedBefore > 0) {
        bridge.droppedBefore -= 1;
        throw new Error("The message was lost.");
      }
      await runCore();
      if (bridge.droppedAfter > 0) {
        bridge.droppedAfter -= 1;
        throw new Error("The reply was lost.");
      }
    },
  },
}));

const { asOneMindUpdate, flushMindUpdates, openMindCopy, setComposingGate } = await import(
  "../../src/renderer/src/mindCopies"
);

const textOf = (state: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
};

/** A Mind open in a window's copy, holding "BASE" once stored, and a way to type at its end. */
async function openCopy(dataDir: string, options?: { onRecovered?: () => void }) {
  const core = startCore(dataDir);
  bridge.core = core;
  const mind = await core.createMind({ title: "Notes" });
  const failures: unknown[] = [];
  let closeCopy: (() => void) | null = null;
  const doc = await new Promise<Y.Doc>((resolve, reject) => {
    closeCopy = openMindCopy(
      mind.id,
      (copy) => (copy.doc ? resolve(copy.doc) : reject(new Error("No copy."))),
      (error) => failures.push(error),
      options,
    );
  });
  const held = () => core.openMind(mind.id).then(({ state }) => textOf(state));
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("BASE");
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  await vi.waitFor(async () => expect(await held()).toBe("<paragraph>BASE</paragraph>"));
  bridge.calls = 0;
  return {
    core,
    doc,
    mindId: mind.id,
    failures,
    held,
    closeCopy: () => closeCopy?.(),
    localText: () => doc.getXmlFragment(MIND_CONTENT_FIELD).toString(),
    type: (words: string) => text.insert(text.length, words),
    erase: (count: number) => text.delete(Math.max(0, text.length - count), count),
  };
}

async function afterRestart(dataDir: string, mindId: string): Promise<string> {
  return textOf((await startCore(dataDir).openMind(mindId)).state);
}

describe("A window's copy after a change the core couldn't take (#1119)", () => {
  test("an interrupted acceptance restores the Note before saving and later typing still saves", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);
    const blocks = copy.doc.getXmlFragment(MIND_CONTENT_FIELD);
    const aside = {};
    expect(() =>
      asOneMindUpdate(copy.doc, [aside], () => {
        copy.doc.transact(() => blocks.delete(0, 1), aside);
        throw new Error("Cannot write the accepted text");
      }),
    ).toThrow("Cannot write the accepted text");
    expect(await flushMindUpdates(copy.mindId)).toBe(true);
    expect(await copy.held()).toBe("<paragraph>BASE</paragraph>");
    expect(copy.localText()).toBe("<paragraph>BASE</paragraph>");
    const first = blocks.get(0);
    const text = first instanceof Y.XmlElement ? first.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("Missing restored text");
    text.insert(text.length, " AFTER");
    expect(await flushMindUpdates(copy.mindId)).toBe(true);
    expect(copy.failures).toEqual([]);
    copy.core.close();
    expect(await afterRestart(dataDir, copy.mindId)).toBe("<paragraph>BASE AFTER</paragraph>");
  });

  // protects=the issue's case: storage refuses a write, comes back, and the typing after it is stored with the refused change, there after a restart; the window isn't told a change failed, as the core keeps it; fails_when=the later typing shows in the window but is gone after a restart; no_claim=a real full disk.
  test("typing after a refused write is stored with it", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.exec(
      "CREATE TRIGGER fail_writes BEFORE INSERT ON mind_updates BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
    );

    copy.type(" LOST");
    await vi.waitFor(async () => expect(await copy.core.unsavedChanges()).not.toBeNull());
    db.exec("DROP TRIGGER fail_writes");
    db.close();
    copy.type(" AFTER");
    await vi.waitFor(async () => expect(await copy.core.unsavedChanges()).toBeNull());
    copy.core.close();

    expect(copy.failures).toEqual([]);
    expect(await afterRestart(dataDir, copy.mindId)).toBe("<paragraph>BASE LOST AFTER</paragraph>");
  });

  // protects=a change that never reached the core goes again inside the whole copy once the core says a later one builds on it, so all of it is stored; fails_when=the lost change, and every change after it, never reach storage; no_claim=none beyond protects.
  test("a change that never reached the core goes again in the whole copy", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);

    bridge.droppedBefore = 1;
    copy.type(" ONE");
    await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
    copy.type(" TWO");
    await vi.waitFor(async () =>
      expect(await copy.held()).toBe("<paragraph>BASE ONE TWO</paragraph>"),
    );
    copy.core.close();

    expect(await afterRestart(dataDir, copy.mindId)).toBe("<paragraph>BASE ONE TWO</paragraph>");
  });

  // protects=a failure that isn't a missed change doesn't send the whole copy again: the core already holds the change; fails_when=every refusal sends the whole Mind (100 keystrokes of a 1 MB Mind: 100 MB); no_claim=none beyond protects.
  test("any other failure sends nothing again", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);

    bridge.droppedAfter = 1;
    copy.type(" ONE");
    await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
    copy.type(" TWO");
    await vi.waitFor(async () =>
      expect(await copy.held()).toBe("<paragraph>BASE ONE TWO</paragraph>"),
    );

    expect(bridge.calls).toBe(2);
  });

  test("a missed deletion is sent in the whole copy on the next edit and recovers by itself", async () => {
    const dataDir = await createTempDataFolder();
    let recovered = 0;
    const copy = await openCopy(dataDir, { onRecovered: () => (recovered += 1) });

    bridge.droppedBefore = 1;
    copy.erase(2);
    await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
    expect(await flushMindUpdates(copy.mindId)).toBe(false);
    // Without another edit, it retries on its own and clears the problem once it lands.
    await vi.waitFor(async () => expect(await copy.held()).toBe("<paragraph>BA</paragraph>"), {
      timeout: 3_000,
    });
    expect(await flushMindUpdates(copy.mindId)).toBe(true);
    expect(copy.failures).toHaveLength(1);
    expect(recovered).toBe(1);
    copy.core.close();

    expect(await afterRestart(dataDir, copy.mindId)).toBe("<paragraph>BA</paragraph>");
  });

  test("a failed last edit is retried once before closeMind so it survives restart", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);

    bridge.droppedBefore = 1;
    copy.type(" LAST");
    await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
    expect(await flushMindUpdates(copy.mindId)).toBe(false);

    copy.closeCopy();
    await vi.waitFor(async () =>
      expect(await copy.held()).toBe("<paragraph>BASE LAST</paragraph>"),
    );
    copy.core.close();

    expect(await afterRestart(dataDir, copy.mindId)).toBe("<paragraph>BASE LAST</paragraph>");
  });

  test("a permanent failure does not retry forever and reports only once", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);

    await copy.core.deleteMind(copy.mindId);
    copy.type(" GONE");
    await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
    const callsAfterFailure = bridge.calls;
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(bridge.calls).toBe(callsAfterFailure);
    copy.closeCopy();
    copy.core.close();
  });

  test("a concurrent delta that succeeds after an earlier deletion fails does not clear recovery", async () => {
    const dataDir = await createTempDataFolder();
    let recovered = 0;
    const copy = await openCopy(dataDir, {
      onRecovered: () => {
        recovered += 1;
      },
    });
    copy.type(" ALPHA BETA");
    await vi.waitFor(async () =>
      expect(await copy.held()).toBe("<paragraph>BASE ALPHA BETA</paragraph>"),
    );
    bridge.calls = 0;

    let failFirst!: (err: Error) => void;
    let resolveSecond!: () => void;
    let call = 0;
    bridge.intercept = async (_id, _update, next) => {
      call += 1;
      if (call === 1) {
        await new Promise<void>((_, reject) => {
          failFirst = reject;
        });
      }
      if (call === 2) {
        await new Promise<void>((resolve) => {
          resolveSecond = resolve;
        });
        await next();
        return;
      }
      await next();
    };
    try {
      // Two concurrent deletion deltas dispatched before either settles.
      copy.erase(5); // deletes " BETA"
      copy.erase(6); // deletes " ALPHA"
      await vi.waitFor(() => expect(call).toBe(2));

      // First deletion fails, then second delta succeeds without carrying the first deletion.
      failFirst(new Error("database is locked"));
      await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
      resolveSecond();

      // Recovery must remain active until a covering whole-copy retry lands.
      await vi.waitFor(async () => expect(await copy.held()).toBe("<paragraph>BASE</paragraph>"), {
        timeout: 3_000,
      });
      expect(recovered).toBe(1);
    } finally {
      bridge.intercept = null;
      copy.closeCopy();
      copy.core.close();
    }
  });

  test("an in-flight save rejection arriving after close does not leave the Mind stuck behind", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);
    let rejectPending!: (err: Error) => void;
    let call = 0;
    bridge.intercept = async (_id, _update, next) => {
      call += 1;
      if (call === 1) {
        await new Promise<void>((_, reject) => {
          rejectPending = reject;
        });
      }
      await next();
    };
    try {
      copy.type(" PENDING");
      await vi.waitFor(() => expect(call).toBe(1));
      copy.closeCopy();
      rejectPending(new Error("database is locked"));
      await vi.waitFor(() => expect(copy.failures).toHaveLength(1));
      expect(await flushMindUpdates(copy.mindId)).toBe(true);
    } finally {
      bridge.intercept = null;
      copy.core.close();
    }
  });

  // protects=a throwing beforeApply hook logs a warning and still applies live and deferred mind.update packets (#3839); fails_when=an exception in beforeApply drops core updates or strands queued updates
  test("a throwing beforeApply logs a warning and still applies live and deferred updates", async () => {
    const dataDir = await createTempDataFolder();
    const copy = await openCopy(dataDir);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let composing = false;
    let resume: (() => void) | null = null;
    try {
      setComposingGate({
        isComposing: () => composing,
        onceNotComposing: (_id, run) => {
          resume = run;
          return () => {
            if (resume === run) resume = null;
          };
        },
        beforeApply: () => {
          throw new Error("detached view");
        },
      });

      const remote = new Y.Doc();
      Y.applyUpdate(remote, (await copy.core.openMind(copy.mindId)).state);
      const appendRemote = async (suffix: string) => {
        const before = Y.encodeStateVector(remote);
        const para = remote.getXmlFragment(MIND_CONTENT_FIELD).get(0);
        if (!(para instanceof Y.XmlElement)) throw new Error("Missing paragraph.");
        const text = para.get(0);
        if (!(text instanceof Y.XmlText)) throw new Error("Missing text.");
        text.insert(text.length, suffix);
        await copy.core.applyMindUpdate(copy.mindId, Y.encodeStateAsUpdate(remote, before));
      };

      // Live mind.update: beforeApply throws, warning is logged, update still lands in local copy.
      await appendRemote(" LIVE");
      await vi.waitFor(() => expect(copy.localText()).toBe("<paragraph>BASE LIVE</paragraph>"));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(copy.mindId),
        expect.objectContaining({ message: "detached view" }),
      );

      // Deferred drain after composition ends: beforeApply throws, queued update still lands.
      composing = true;
      await appendRemote(" DEFERRED");
      expect(copy.localText()).toBe("<paragraph>BASE LIVE</paragraph>");
      composing = false;
      const drain = resume as (() => void) | null;
      if (!drain) throw new Error("Expected composition resume callback.");
      drain();
      await vi.waitFor(() =>
        expect(copy.localText()).toBe("<paragraph>BASE LIVE DEFERRED</paragraph>"),
      );
      expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2);
      remote.destroy();
    } finally {
      setComposingGate(null);
      warn.mockRestore();
      copy.core.close();
    }
  });
});
