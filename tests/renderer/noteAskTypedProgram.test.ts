/**
 * The Note box lays out, as the request is typed, the files of the program the Send would use:
 * the one the User picked for this Note, not the Note's default, before its conversation exists,
 * and nothing when that program's consent is taken back (#4392). Driven through the box's hook
 * on a real core.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import { startTypedNote } from "../helpers/conversationFilesCore";

const running = vi.hoisted(() => ({ core: null as Core | null }));
vi.mock("../../src/renderer/src/core", () => ({
  core: new Proxy(
    {},
    {
      get: (_each, name) => {
        const core = running.core;
        if (!core) return () => Promise.resolve(undefined);
        const value = core[name as keyof Core];
        return typeof value === "function" ? value.bind(core) : value;
      },
    },
  ),
}));

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
for (const [key, value] of Object.entries({
  document: page,
  window: page.defaultView,
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { setNoteDraft } = await import("../../src/renderer/src/noteConversations");
const { useTypedLayout } = await import("../../src/renderer/src/components/noteAsk/useTypedLayout");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let root: Root | null = null;
let env: Awaited<ReturnType<typeof startTypedNote>> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  await env?.core.close();
  env = null;
  running.core = null;
});

/**
 * A Note in the first Folder and two programs that both reach it: the first, and the second,
 * connected last and so the Note's default.
 */
async function twoPrograms() {
  env = await startTypedNote();
  running.core = env.core;
  const { pairing: second } = await env.core.connectAgent({
    name: "Second program",
    client: "claude-code",
    folderIds: [env.folders[0] ?? ""],
    propose: true,
  });
  expect(env.pairing.id).not.toBe(second.id);
  const mind = await env.core.createMind({ title: "Picked program", folderId: env.folders[0] });
  return { env, first: env.pairing, second, mindId: mind.id };
}

/** The box with `pairingId` picked and no conversation yet; the User types its first characters. */
async function typeInBox(mindId: string, pairingId: string) {
  let input: (typed: string) => void = () => undefined;
  function Box() {
    input = useTypedLayout(mindId, null, true, pairingId, null);
    return null;
  }
  await act(async () => {
    root ??= createRoot(page.createElement("div", {}));
    root.render(createElement(Box));
  });
  await act(async () => {
    input("W");
    setNoteDraft(mindId, "W");
  });
}

async function until(check: () => Promise<boolean>, ms = 10_000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (await check()) return true;
    await sleep(20);
  }
  return false;
}

describe("the Note box lays out the picked program's files as the request is typed (#4392)", () => {
  it("a program picked that is not the Note's default lays out files it owns: disconnecting it removes them", async () => {
    const { env, first, mindId } = await twoPrograms();
    await typeInBox(mindId, first.id);

    expect(await until(async () => (await env.laidOut()).length === 1)).toBe(true);

    await env.core.disconnectAgent(first.id);
    expect(await until(async () => (await env.laidOut()).length === 0)).toBe(true);
  }, 60_000);

  it("the picked program's consent taken back: nothing is laid out, not the default program's files", async () => {
    const { env, second, mindId } = await twoPrograms();
    await env.core.revokeConsent("hosted-agents", `agent:${second.id}`);
    await typeInBox(mindId, second.id);
    await sleep(1_500);

    expect(await env.laidOut()).toEqual([]);
    expect(env.counts.syncs).toBe(0);
  }, 60_000);
});
