import { join } from "node:path";
import vm from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import {
  canvasStorageScript,
  escapeInlineJson,
  storageScriptOffset,
  withCanvasStorage,
} from "../../src/core/canvases/storageShim";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { CANVAS_STORAGE_EVENT, CANVAS_STORAGE_LIMIT_CHARS } from "../../src/shared/canvases";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import { replyingModel } from "../helpers/models";

const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>V1</p></body></html>';
const PAGE_V2 =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>V2</p></body></html>';

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

async function setupCanvas() {
  const clock = manualClock();
  const canvasFilesDir = join(await createTempDataFolder(), "Canvases");
  const { core, dataDir } = await startAgentsCore(replyingModel(), {
    canvasFiles: createCanvasFiles(canvasFilesDir),
    now: clock.now,
  });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [NOT_IN_A_FOLDER_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const published = structured<{ canvasId: string }>(
    await agent.callTool({ name: "publish_canvas", arguments: { title: "Tool", html: PAGE } }),
  );
  return { core, dataDir, canvasFilesDir, agent, canvasId: published.canvasId, clock };
}

describe("Canvas localStorage in the core", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("keeps values per Canvas across showings, updates, versions, and reopen, and never exposes them to read_canvas", async () => {
    const { core, dataDir, canvasFilesDir, agent, canvasId, clock } = await setupCanvas();
    const showing1 = await core.showCanvas(canvasId);
    const host1 = new URL(showing1.url).hostname;

    const saved = core.writeCanvasStorage(host1, {
      clear: false,
      changes: [
        ["records", '[{"amount":12}]'],
        ["theme", "warm"],
      ],
    });
    expect(saved).toEqual({
      ok: true,
      written: 2,
      removed: 0,
      totalChars: "records".length + '[{"amount":12}]'.length + "theme".length + "warm".length,
    });

    // Served HTML hydrates the saved values; doctype stays first; read_canvas never sees them.
    const served1 = new TextDecoder().decode((await core.serveCanvas(host1, "/"))?.bytes);
    expect(served1.startsWith("<!doctype html>")).toBe(true);
    expect(served1).toContain("records");
    expect(served1).toContain("warm");

    const read = structured<{ html: string }>(
      await agent.callTool({ name: "read_canvas", arguments: { canvasId } }),
    );
    expect(read.html).toBe(PAGE);
    expect(read.html).not.toContain("records");

    // Updating the Canvas to v2 keeps what the User entered.
    await agent.callTool({
      name: "update_canvas",
      arguments: { canvasId, version: 1, html: PAGE_V2 },
    });
    const showing2 = await core.showCanvas(canvasId);
    expect(showing2.version).toBe(2);
    const host2 = new URL(showing2.url).hostname;
    const served2 = new TextDecoder().decode((await core.serveCanvas(host2, "/"))?.bytes);
    expect(served2).toContain("<p>V2</p>");
    expect(served2).toContain("warm");

    // Opening an earlier version from the version list shows saved values and saves nothing.
    const earlier = await core.showCanvas(canvasId, 1);
    const earlierHost = new URL(earlier.url).hostname;
    const servedEarlier = new TextDecoder().decode(
      (await core.serveCanvas(earlierHost, "/"))?.bytes,
    );
    expect(servedEarlier).toContain("<p>V1</p>");
    expect(servedEarlier).toContain("warm");
    expect(servedEarlier).toContain("WRITABLE=false");
    expect(
      core.writeCanvasStorage(earlierHost, { clear: false, changes: [["theme", "hijacked"]] }),
    ).toBeNull();

    // Closing and reopening the core keeps everything in SQLite.
    await agent.close();
    await core.close();
    const reopened = startCore(dataDir, {
      now: clock.now,
      canvasFiles: createCanvasFiles(canvasFilesDir),
    });
    const showing3 = await reopened.showCanvas(canvasId);
    const served3 = new TextDecoder().decode(
      (await reopened.serveCanvas(new URL(showing3.url).hostname, "/"))?.bytes,
    );
    expect(served3).toContain("warm");
    expect(served3).not.toContain("hijacked");
    await reopened.close();
  });

  it("enforces the 5,000,000-character limit and supports two concurrent showings by last write per key", async () => {
    const { core, agent, canvasId } = await setupCanvas();
    const hostA = new URL((await core.showCanvas(canvasId)).url).hostname;
    const hostB = new URL((await core.showCanvas(canvasId)).url).hostname;

    expect(
      core.writeCanvasStorage(hostA, {
        clear: false,
        changes: [
          ["a", "from-A"],
          ["shared", "first"],
        ],
      }),
    ).toMatchObject({ ok: true });
    expect(
      core.writeCanvasStorage(hostB, {
        clear: false,
        changes: [
          ["b", "from-B"],
          ["shared", "second"],
        ],
      }),
    ).toMatchObject({ ok: true });

    const served = new TextDecoder().decode(
      (await core.serveCanvas(new URL((await core.showCanvas(canvasId)).url).hostname, "/"))?.bytes,
    );
    expect(served).toContain("from-A");
    expect(served).toContain("from-B");
    expect(served).toContain("second");
    expect(served).not.toContain("first");

    // Exact 5,000,000 characters succeeds; 1 character past fails with quota and preserves prior state.
    expect(core.writeCanvasStorage(hostA, { clear: true, changes: [] })).toMatchObject({
      ok: true,
      totalChars: 0,
    });
    const exact = "x".repeat(CANVAS_STORAGE_LIMIT_CHARS - 1);
    expect(core.writeCanvasStorage(hostA, { clear: false, changes: [["k", exact]] })).toEqual({
      ok: true,
      written: 1,
      removed: 0,
      totalChars: CANVAS_STORAGE_LIMIT_CHARS,
    });
    expect(core.writeCanvasStorage(hostA, { clear: false, changes: [["z", "1"]] })).toEqual({
      ok: false,
      reason: "quota",
    });
    // Replacing the existing key with a shorter value succeeds.
    expect(core.writeCanvasStorage(hostA, { clear: false, changes: [["k", "ok"]] })).toEqual({
      ok: true,
      written: 1,
      removed: 0,
      totalChars: 3,
    });

    await agent.close();
    await core.close();
  });

  it("soft-deletes removed keys with empty values, keeps storage in Recently deleted, and removes rows on permanent delete", async () => {
    const { core, dataDir, agent, canvasId, clock } = await setupCanvas();
    const host = new URL((await core.showCanvas(canvasId)).url).hostname;

    core.writeCanvasStorage(host, {
      clear: false,
      changes: [
        ["keep", "secret-val"],
        ["drop", "gone-val"],
      ],
    });
    clock.advance(1000);
    core.writeCanvasStorage(host, { clear: false, changes: [["drop", null]] });

    const rows = queryDatabase<{
      id: string;
      key: string;
      value: string;
      created_at: string;
      updated_at: string;
      deleted_at: string | null;
    }>(
      dataDir,
      "SELECT id, key, value, created_at, updated_at, deleted_at FROM canvas_storage WHERE canvas_id = ? ORDER BY key",
      [canvasId],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: "drop", value: "" });
    expect(rows[0]?.deleted_at).not.toBeNull();
    expect(rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[1]).toMatchObject({ key: "keep", value: "secret-val", deleted_at: null });

    // Recently deleted keeps it; restore brings it back.
    await core.deleteCanvas(canvasId);
    expect(
      queryDatabase(
        dataDir,
        "SELECT key, value FROM canvas_storage WHERE canvas_id = ? AND deleted_at IS NULL",
        [canvasId],
      ),
    ).toEqual([{ key: "keep", value: "secret-val" }]);
    await core.restore([{ kind: "canvas", id: canvasId }]);
    const afterRestore = new TextDecoder().decode(
      (await core.serveCanvas(new URL((await core.showCanvas(canvasId)).url).hostname, "/"))?.bytes,
    );
    expect(afterRestore).toContain("secret-val");

    // Permanent delete removes every row for that Canvas.
    await core.deleteCanvas(canvasId);
    await core.deletePermanently([{ kind: "canvas", id: canvasId }]);
    expect(
      queryDatabase(dataDir, "SELECT 1 FROM canvas_storage WHERE canvas_id = ?", [canvasId]),
    ).toEqual([]);

    await agent.close();
    await core.close();
  });

  // protects=repeated clear() or removeItem() with large keys cannot grow canvas_storage without bound; fails_when=soft-deleted rows retain unbounded key text or unbounded tombstone count
  it("compacts large deleted keys on clear and removeItem and caps retained tombstones", async () => {
    const { core, dataDir, agent, canvasId, clock } = await setupCanvas();
    const host = new URL((await core.showCanvas(canvasId)).url).hostname;

    for (let i = 0; i < 8; i++) {
      clock.advance(1000);
      // Include leading NUL bytes so SQLite's NUL-terminated length(text) cannot bypass compaction.
      const bigKey = `${i % 2 === 0 ? "\0" : ""}k${i}-${"x".repeat(250_000)}`;
      expect(
        core.writeCanvasStorage(host, { clear: false, changes: [[bigKey, "v"]] }),
      ).toMatchObject({ ok: true });
      clock.advance(1000);
      core.writeCanvasStorage(host, {
        clear: i % 2 === 0,
        changes: i % 2 === 0 ? [] : [[bigKey, null]],
      });
    }

    const stats = queryDatabase<{ rows: number; keyBytes: number }>(
      dataDir,
      `SELECT COUNT(*) AS rows, COALESCE(SUM(length(CAST(key AS BLOB))), 0) AS keyBytes
       FROM canvas_storage WHERE canvas_id = ? AND deleted_at IS NOT NULL`,
      [canvasId],
    );
    expect(stats[0]?.rows).toBe(8);
    expect(stats[0]?.keyBytes).toBeLessThan(1_000);

    // Tombstone row count is also capped so short-key churn stays bounded.
    const batch: [string, string][] = Array.from({ length: 520 }, (_, i) => [`k${i}`, "v"]);
    expect(core.writeCanvasStorage(host, { clear: false, changes: batch })).toMatchObject({
      ok: true,
    });
    clock.advance(1000);
    core.writeCanvasStorage(host, { clear: true, changes: [] });
    const capped = queryDatabase<{ rows: number }>(
      dataDir,
      "SELECT COUNT(*) AS rows FROM canvas_storage WHERE canvas_id = ? AND deleted_at IS NOT NULL",
      [canvasId],
    );
    expect(capped[0]?.rows).toBe(500);

    await agent.close();
    await core.close();
  });
});

describe("Canvas storage HTML shim", () => {
  it("keeps the doctype first and escapes dangerous script sequences", () => {
    const html =
      '<!DOCTYPE html>\n<html lang="zh"><head><meta charset="utf-8"><script>1</script></head></html>';
    const injected = withCanvasStorage(
      html,
      [["danger", "</script><!--\u2028\u2029<script>alert(1)</script>"]],
      true,
    );
    expect(injected.startsWith('<!DOCTYPE html>\n<html lang="zh"><head><script>')).toBe(true);
    expect(injected).not.toContain("</script><!--");
    expect(injected).not.toContain("\u2028");
    expect(injected).not.toContain("\u2029");
    expect(escapeInlineJson("</script><!--\u2028\u2029")).not.toMatch(/<|>|\u2028|\u2029/);

    // Works with no <head> tag and leading BOM/comments.
    const bare = "\uFEFF<!-- note --><!doctype html><p>Hi</p>";
    expect(storageScriptOffset(bare)).toBe("\uFEFF<!-- note --><!doctype html>".length);

    // Quoted `>` inside <html> or <head> attributes does not split the opening tag.
    const quoted = '<!doctype html><html data-a="1 > 0"><head data-note="a > b"><p>Hi</p></head>';
    expect(storageScriptOffset(quoted)).toBe(
      '<!doctype html><html data-a="1 > 0"><head data-note="a > b">'.length,
    );
    expect(
      withCanvasStorage(bare, [], true).startsWith("\uFEFF<!-- note --><!doctype html><script>"),
    ).toBe(true);
  });

  it("implements Web Storage methods, property access, quota, sessionStorage, and delta flushing", async () => {
    const emitted: unknown[] = [];
    const scriptTag = canvasStorageScript(
      [
        ["saved", "</script><!--\u2028\u2029"],
        ["__proto__", "safe"],
      ],
      true,
    );
    const code = scriptTag.replace(/^<script>/, "").replace(/<\/script>$/, "");

    const head = {
      appendChild(node: { textContent: string }) {
        return node;
      },
    };
    const fakeEventTarget = {
      dispatchEvent(event: { type: string }) {
        if (event.type === CANVAS_STORAGE_EVENT) {
          emitted.push(JSON.parse((this as unknown as { textContent: string }).textContent));
        }
        return true;
      },
    };
    const fakeElement = {
      remove() {},
    };
    const sandbox: Record<string, unknown> = {
      Map,
      Error,
      TypeError,
      DOMException,
      JSON,
      Object,
      Array,
      String,
      Number,
      Reflect,
      Proxy,
      Promise,
      queueMicrotask,
      Event: class FakeEvent {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
      EventTarget: { prototype: fakeEventTarget },
      Node: { prototype: { appendChild: head.appendChild } },
      Element: { prototype: fakeElement },
      document: {
        head,
        documentElement: head,
        visibilityState: "visible",
        currentScript: { remove() {} },
        createElement() {
          return { style: {}, textContent: "" };
        },
        addEventListener() {},
      },
      window: {
        addEventListener() {},
      },
    };
    sandbox.window = Object.assign(sandbox.window as object, { addEventListener() {} });

    const ctx = vm.createContext(sandbox);
    vm.runInContext(code, ctx);
    const win = sandbox.window as {
      localStorage: Storage & Record<string, unknown>;
      sessionStorage: Storage & Record<string, unknown>;
    };
    const { localStorage: ls, sessionStorage: ss } = win;

    // Hydrated values (including escaped sequences and __proto__).
    expect(ls.getItem("saved")).toBe("</script><!--\u2028\u2029");
    expect(ls.getItem("__proto__")).toBe("safe");
    expect(ls.length).toBe(2);
    expect(ls.key(0)).toBe("saved");
    expect(ls.key(1)).toBe("__proto__");
    expect(ls.key(2)).toBeNull();
    expect(ls.key(-1)).toBeNull();

    // Property access, string coercion, `in`, `Object.keys`, `delete`.
    ls.foo = 1;
    expect(ls.getItem("foo")).toBe("1");
    expect(ls.foo).toBe("1");
    expect("foo" in ls).toBe(true);
    expect("missing" in ls).toBe(false);
    expect(Object.keys(ls)).toEqual(["saved", "__proto__", "foo"]);
    delete ls.foo;
    expect(ls.getItem("foo")).toBeNull();
    expect("foo" in ls).toBe(false);

    // QuotaExceededError past 5,000,000 characters.
    let quotaErr: unknown;
    try {
      ls.setItem("huge", "a".repeat(CANVAS_STORAGE_LIMIT_CHARS));
    } catch (error) {
      quotaErr = error;
    }
    expect((quotaErr as { name?: string })?.name).toBe("QuotaExceededError");

    // sessionStorage works independently and emits nothing.
    ss.setItem("tab", "only");
    expect(ss.tab).toBe("only");
    expect(ls.getItem("tab")).toBeNull();

    // Microtask flushes coalesced localStorage delta.
    ls.setItem("x", "10");
    ls.setItem("x", "20");
    await Promise.resolve();
    expect(emitted).toEqual([
      {
        kind: "storage",
        clear: false,
        changes: [
          ["foo", null],
          ["x", "20"],
        ],
      },
    ]);
  });
});
