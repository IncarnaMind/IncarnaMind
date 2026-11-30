/**
 * Asked-in-chat check UI state (#3961 item 5): when the core ends an ask made of the User's AI in
 * its own chat (whether cleanly, with unkept sentences, or after a repeated refusal), the Note's
 * asked line stops saying working immediately and shows plain non-blaming wording with Try again.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { type AgentPairing, ALL_SHARED_ID, ASKED_CHECK_MS } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

let real: Core | null = null;
const stillToCome = () => Promise.resolve(undefined);
const listening = new Set<{
  event: string;
  listener: (value: never) => void;
  stop: (() => void) | undefined;
}>();
const bridge = new Proxy(
  {},
  {
    get: (_each, name: string) => {
      if (name === "listApprovalRequests" || name === "listUserQuestions") return async () => [];
      if (name === "on")
        return (event: string, listener: (value: never) => void) => {
          const each = { event, listener, stop: real?.on(event as never, listener) };
          listening.add(each);
          return () => {
            each.stop?.();
            listening.delete(each);
          };
        };
      const method: unknown = real && Reflect.get(real, name);
      return typeof method === "function" ? method.bind(real) : stillToCome;
    },
  },
);
Object.assign(view, {
  incarnamind: bridge,
  incarnamindFiles: bridge,
  matchMedia: () => ({ matches: false }),
});

const kept = new Map<string, string>();
const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  IntersectionObserver: class {
    observe() {}
    disconnect() {}
  },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  },
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", {
  userAgent: "node",
  languages: ["en"],
  clipboard: { writeText: async () => undefined },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const { rememberAsked, useAgentAsked } = await import("../../src/renderer/src/askedAgent");
const { setMotionPreference } = await import("../../src/renderer/src/motion");
setMotionPreference("off");

const editor = "../../src/renderer/src/editor";
const { AskedCheckLine }: { AskedCheckLine: ComponentType<{ mindId: string }> } = await import(
  `${editor}/CheckNotReady.tsx`
);

let unmount: (() => Promise<void>) | null = null;
let closeAgent: (() => Promise<void>) | null = null;

async function setup() {
  const dataDir = await createTempDataFolder();
  real = startCore(dataDir, {
    agents: {
      ...(await agentsAdapter(dataDir)),
      openLink: async () => undefined,
    },
  });
  for (const each of listening) each.stop = real.on(each.event as never, each.listener);
  await real.setAgentsEnabled(true);
  const { pairing, launch } = await real.connectAgent({
    name: "Claude Desktop",
    client: "claude-desktop",
    folderIds: [ALL_SHARED_ID],
  });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(real, [
    await writeSourceFile(sources, "fact.md", "Revenue was $100."),
  ]);
  if (!doc) throw new Error("Document missing.");
  const mind = await real.createMind({ title: "Asked check", folderId: null });
  const client = await connectToMind(real, mind.id);
  writeMind(client, [note("Revenue was $100.")]);
  await client.settled();

  useAppStore.setState({
    chatReadiness: { ready: false, reason: "no-provider" },
  });

  const host = page.createElement("div", {});
  page.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(AskedCheckLine, { mindId: mind.id }));
  });
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };

  const agent = await connectLegacyAgent(launch);
  closeAgent = async () => {
    await agent.close();
  };

  return { core: real, pairing: pairing as AgentPairing, mind, agent, host };
}

describe("asked-in-chat check stops showing working when the core ends the ask (#3961)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  beforeEach(() => {
    kept.clear();
    useAgentAsked.setState({ byKey: {} });
  });

  afterEach(async () => {
    if (closeAgent) await closeAgent();
    closeAgent = null;
    if (unmount) await unmount();
    unmount = null;
    for (const each of listening) {
      each.stop?.();
      each.stop = undefined;
    }
    if (real) await real.close();
    real = null;
  });

  // protects=#3961 item 5: when the core ends an asked-in-chat check after a repeated refusal, the asked line immediately stops saying working and shows the plain problem message with Try again; fails_when=the line stays in state="working" after the ask ends
  test("stops saying working and shows Try again when the core ends the ask after a repeated refusal", async () => {
    const { core, pairing, mind, agent, host } = await setup();
    const at = new Date().toISOString();
    await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
    await act(async () => {
      rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at });
    });

    // First tool call moves the line to "working".
    await act(async () => {
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } });
    });
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    // Two identical refusals on report_check end the ask in core.
    await act(async () => {
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: mind.id,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      });
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: mind.id,
          task: "stale-task",
          results: [{ n: 1, verdict: "supported", cites: [] }],
        },
      });
    });

    const line = host.querySelector('[data-testid="checks-asked"]');
    expect(line?.getAttribute("data-state")).toBe("failed");
    expect(line?.textContent).toBe(
      translate("en", "agents.ownCheck.problem.changed", { agent: "Claude Desktop" }),
    );
    expect(line?.textContent).not.toContain("evidence");
    expect(host.textContent).toContain(translate("en", "agents.asked.tryAgain"));

    // Both languages give a repeated stale-task refusal (and a generic repeated refusal) their own
    // true words rather than "couldn't keep the evidence".
    for (const lang of ["en", "zh-CN"] as const) {
      const changed = translate(lang, "agents.ownCheck.problem.changed", {
        agent: "Claude Desktop",
      });
      const refused = translate(lang, "agents.ownCheck.problem.refused");
      expect(changed).not.toContain(lang === "en" ? "evidence" : "依据");
      expect(refused).not.toContain(lang === "en" ? "evidence" : "依据");
    }

    // Even when a repeated stale-task refusal also finalizes an unkept sentence from an earlier
    // batch, the visible line reports the stale-task cause (in both EN and ZH), not evidence-unkept.
    await act(async () => {
      rememberAsked(
        pairing,
        { kind: "check", mindId: mind.id },
        { copied: false, at: new Date().toISOString() },
      );
      for (const each of listening) {
        if (each.event === "agents.askedCheckEnded") {
          each.listener({
            pairingId: pairing.id,
            mindId: mind.id,
            reason: "refused",
            cause: "changed",
            unkept: 1,
          } as never);
        }
      }
    });
    const changedLine = host.querySelector('[data-testid="checks-asked"]');
    expect(changedLine?.getAttribute("data-state")).toBe("failed");
    expect(changedLine?.textContent).toBe(
      translate("en", "agents.ownCheck.problem.changed", { agent: "Claude Desktop" }),
    );
    expect(changedLine?.textContent).not.toContain("evidence");

    // Verify Simplified Chinese visible text on the rendered line as well.
    const currentSettings = await core.getSettings();
    await act(async () => {
      useAppStore.setState({ settings: { ...currentSettings, language: "zh-CN" } });
    });
    const zhLine = host.querySelector('[data-testid="checks-asked"]');
    expect(zhLine?.textContent).toBe(
      translate("zh-CN", "agents.ownCheck.problem.changed", { agent: "Claude Desktop" }),
    );
    expect(zhLine?.textContent).not.toContain("依据");
    await act(async () => {
      useAppStore.setState({ settings: { ...currentSettings, language: "en" } });
    });
  });

  // protects=#3961 item 7: when a link check passes its 30-minute ask limit before the last batch lands, the asked line leaves working and shows the 30-minute timeout words with Try again; fails_when=the line stays working forever after 30 minutes
  test("stops showing working with 30-minute timeout wording when the ask limit passes before the last batch", async () => {
    const { core, pairing, mind, agent, host } = await setup();
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Revenue was $100. Costs were $40.")]);
    await client.settled();

    const at = new Date().toISOString();
    await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
    await act(async () => {
      rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at });
    });

    await act(async () => {
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } });
    });
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    // Core ends the ask on timeout (e.g. when the 30-minute limit passes).
    await act(async () => {
      for (const each of listening) {
        if (each.event === "agents.askedCheckEnded") {
          each.listener({
            pairingId: pairing.id,
            mindId: mind.id,
            reason: "timeout",
          } as never);
        }
      }
    });

    const line = host.querySelector('[data-testid="checks-asked"]');
    expect(line?.getAttribute("data-state")).toBe("failed");
    expect(line?.textContent).toBe(
      translate("en", "agents.asked.problem.timeout", { agent: "Claude Desktop" }),
    );
    expect(host.textContent).toContain(translate("en", "agents.asked.tryAgain"));

    // Also verify the renderer's own 30-minute deadline timer ends an active working ask even if
    // the AI never calls another tool.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const startIso = new Date().toISOString();
      await act(async () => {
        rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at: startIso });
      });
      await act(async () => {
        for (const each of listening) {
          if (each.event === "agents.activity") {
            each.listener({
              id: "act-limit-1",
              pairingId: pairing.id,
              tool: "check_mind_yourself",
              summary: "Asked check",
              outcome: "done",
              problem: null,
              count: 2,
              request: null,
              documentIds: [],
              effects: [{ action: "read", scope: { kind: "mind", mindId: mind.id } }],
              durationMs: 5,
              at: new Date(Date.now() + 1_000).toISOString(),
            } as never);
          }
        }
      });
      expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
        "working",
      );
      await act(async () => {
        vi.advanceTimersByTime(ASKED_CHECK_MS + 1);
      });
      const timedOut = host.querySelector('[data-testid="checks-asked"]');
      expect(timedOut?.getAttribute("data-state")).toBe("failed");
      expect(timedOut?.textContent).toBe(
        translate("en", "agents.asked.problem.timeout", { agent: "Claude Desktop" }),
      );
      expect(host.textContent).toContain(translate("en", "agents.asked.tryAgain"));
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=#3961 item 5: when an asked-in-chat check finishes cleanly, the asked line clears immediately; fails_when=the line stays working after report_check ends the ask
  test("clears the asked line when an asked-in-chat check lands cleanly", async () => {
    const { core, pairing, mind, agent, host } = await setup();
    const at = new Date().toISOString();
    await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
    await act(async () => {
      rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at });
    });

    const given = (
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } })
    ).structuredContent as { task: string; sentences: { n: number }[] };
    await act(async () => Promise.resolve());
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    const { passages } = (
      await agent.callTool({ name: "search", arguments: { query: "Revenue $100" } })
    ).structuredContent as { passages: { passageId: string }[] };
    const { citations } = (
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [{ passageId: passages[0]?.passageId ?? "", quote: "Revenue was $100." }],
        },
      })
    ).structuredContent as { citations: { cite: string }[] };

    await act(async () => {
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: mind.id,
          task: given.task,
          results: [
            { n: given.sentences[0]?.n, verdict: "supported", cites: [citations[0]?.cite] },
          ],
        },
      });
    });

    expect(host.querySelector('[data-testid="checks-asked"]')).toBeNull();
  });

  // protects=#3961 items 4 & 5: when askedCheckEnded reports unkept sentences right before report_check's done activity fires, the asked line stays in failed state with the exact count and Try again instead of staying working or vanishing; fails_when=heard(activity) clobbers the unkept problem or stays working
  test("shows unkept sentence count with Try again when askedCheckEnded fires with unkept > 0", async () => {
    const { pairing, mind, host } = await setup();
    const at = new Date().toISOString();
    await act(async () => {
      rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at });
    });

    const emit = (event: string, payload: unknown) => {
      for (const each of listening) {
        if (each.event === event) each.listener(payload as never);
      }
    };

    await act(async () => {
      emit("agents.activity", {
        id: "act-1",
        pairingId: pairing.id,
        tool: "check_mind_yourself",
        summary: "Asked check",
        outcome: "done",
        problem: null,
        count: 3,
        request: null,
        documentIds: [],
        effects: [{ action: "read", scope: { kind: "mind", mindId: mind.id } }],
        durationMs: 5,
        at: new Date(Date.now() + 1000).toISOString(),
      });
    });
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    await act(async () => {
      emit("agents.askedCheckEnded", { pairingId: pairing.id, mindId: mind.id, unkept: 2 });
      emit("agents.activity", {
        id: "act-2",
        pairingId: pairing.id,
        tool: "report_check",
        summary: "Asked check",
        outcome: "done",
        problem: null,
        count: 1,
        request: null,
        documentIds: [],
        effects: [{ action: "write", scope: { kind: "mind", mindId: mind.id } }],
        durationMs: 5,
        at: new Date(Date.now() + 2000).toISOString(),
      });
    });

    const line = host.querySelector('[data-testid="checks-asked"]');
    expect(line?.getAttribute("data-state")).toBe("failed");
    expect(line?.textContent).toBe(
      translate("en", "agents.ownCheck.problem.evidence-unkept.many", { count: "2" }),
    );
    expect(host.textContent).toContain(translate("en", "agents.asked.tryAgain"));
  });

  // protects=#3961: a partial first batch of report_check leaves an asked-in-chat check working until the final batch triggers agents.askedCheckEnded; fails_when=batch 1 clears the asked line prematurely
  test("stays working across a partial report_check batch and clears only once the check ends", async () => {
    const { core, pairing, mind, agent, host } = await setup();
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Revenue was $100. Costs were $40.")]);
    await client.settled();

    const at = new Date().toISOString();
    await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
    await act(async () => {
      rememberAsked(pairing, { kind: "check", mindId: mind.id }, { copied: false, at });
    });

    const given = (
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } })
    ).structuredContent as { task: string; sentences: { n: number }[] };
    expect(given.sentences).toHaveLength(2);
    await act(async () => Promise.resolve());
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    const { passages } = (
      await agent.callTool({ name: "search", arguments: { query: "Revenue $100" } })
    ).structuredContent as { passages: { passageId: string }[] };
    const { citations } = (
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [{ passageId: passages[0]?.passageId ?? "", quote: "Revenue was $100." }],
        },
      })
    ).structuredContent as { citations: { cite: string }[] };

    // Batch 1 reports only sentence 1: sentence 2 stays unreported, so the asked line must stay working.
    await act(async () => {
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: mind.id,
          task: given.task,
          results: [
            { n: given.sentences[0]?.n, verdict: "supported", cites: [citations[0]?.cite] },
          ],
        },
      });
    });
    expect(host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state")).toBe(
      "working",
    );

    // Batch 2 reports sentence 2: the core ends the ask and the asked line clears.
    await act(async () => {
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: mind.id,
          task: given.task,
          results: [{ n: given.sentences[1]?.n, verdict: "not found", says: "Not in the source." }],
        },
      });
    });
    expect(host.querySelector('[data-testid="checks-asked"]')).toBeNull();
  });
});
