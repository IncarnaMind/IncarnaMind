/**
 * Asked-in-chat check UI state (#3961 item 5): when the core ends an ask made of the User's AI in
 * its own chat (whether cleanly, with unkept sentences, or after a repeated refusal), the Note's
 * asked line stops saying working immediately and shows plain non-blaming wording with Try again.
 */
import { join } from "node:path";
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { type AgentPairing, ALL_SHARED_ID, ASKED_CHECK_MS } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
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
const { heardOwnAiStart, rememberAsked, useAgentAsked } = await import(
  "../../src/renderer/src/askedAgent"
);
const { useAskable } = await import("../../src/renderer/src/askYourAiStore");
const { setCheckProblem } = await import("../../src/renderer/src/checks");
const { setMotionPreference } = await import("../../src/renderer/src/motion");
setMotionPreference("off");

const editor = "../../src/renderer/src/editor";
const { AskedCheckLine }: { AskedCheckLine: ComponentType<{ mindId: string }> } = await import(
  `${editor}/AskedCheckLine.tsx`
);

let unmount: (() => Promise<void>) | null = null;
let closeAgent: (() => Promise<void>) | null = null;

async function setup(lines: readonly string[] = ["Revenue was $100."]) {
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
  writeMind(
    client,
    lines.map((line) => note(line)),
  );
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

  return { core: real, pairing: pairing as AgentPairing, mind, agent, host, dataDir };
}

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
interface Part {
  task: string;
  sentences: { n: number; text: string }[];
  more?: string;
}

/** More sentences than one check result holds (#3972), so a check hands them out in parts. */
const ROUTES = Array.from(
  { length: 240 },
  (_, i) =>
    `Route ${i + 1} carried ${1_000 + i} passengers in 2025 on the summer timetable that the harbour board agreed with the crews, the pier staff and the ticket office for every crossing of the estuary between the north landing and the old town quay.`,
);
const KEPT_QUOTE = "The ferry carried 212,000 passengers in 2025.";
const LOST_QUOTE = "The second ramp opens in 2027.";
const REFUSED_QUOTE = "The night crossing ended in 2024.";

/**
 * A Note of `ROUTES`, a Document to cite, one whose evidence IncarnaMind can't keep, and a cite
 * whose Units a report is refused for.
 */
async function setupParts() {
  const ctx = await setup(ROUTES);
  const sources = await createSourceFolder();
  const [kept, lost, refused] = await addAndProcess(ctx.core, [
    await writeSourceFile(sources, "kept.md", KEPT_QUOTE),
    await writeSourceFile(sources, "lost.md", LOST_QUOTE),
    await writeSourceFile(sources, "refused.md", REFUSED_QUOTE),
  ]);
  if (!kept || !lost || !refused) throw new Error("Documents missing.");
  const db = openDatabase(join(ctx.dataDir, DATABASE_FILE));
  try {
    db.run(
      `CREATE TRIGGER lose_evidence BEFORE INSERT ON retained_versions
       WHEN NEW.document_id = '${lost.id}'
       BEGIN SELECT RAISE(ABORT, 'Evidence not kept'); END`,
    );
  } finally {
    db.close();
  }
  const citeOf = async (query: string, quote: string) => {
    const { passages } = (await ctx.agent.callTool({ name: "search", arguments: { query } }))
      .structuredContent as { passages: { passageId: string }[] };
    const { citations } = (
      await ctx.agent.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote }] },
      })
    ).structuredContent as { citations: { cite: string }[] };
    return citations[0]?.cite ?? "";
  };
  const cites = {
    kept: await citeOf("ferry passengers 2025", KEPT_QUOTE),
    lost: await citeOf("second ramp 2027", LOST_QUOTE),
    refused: await citeOf("night crossing 2024", REFUSED_QUOTE),
  };
  expect(Object.values(cites)).not.toContain("");
  const damage = openDatabase(join(ctx.dataDir, DATABASE_FILE));
  try {
    damage.run("UPDATE agent_citations SET page_from = 3, page_to = NULL WHERE token = ?", [
      /^\[cite:([a-z0-9]+)\]$/.exec(cites.refused)?.[1] ?? cites.refused,
    ]);
  } finally {
    damage.close();
  }
  return { ...ctx, cites };
}

async function askCheck(core: Core, pairing: AgentPairing, mindId: string) {
  await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
  await act(async () => {
    rememberAsked(
      pairing,
      { kind: "check", mindId },
      { copied: false, at: new Date().toISOString() },
    );
  });
}

const partOf = (agent: Agent, mindId: string) =>
  act(async () => {
    const result = await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
    return result.structuredContent as Part;
  });

/** Reports every sentence of `part` Supported, those numbered in `lost` on the evidence lost. */
const reportPart = (
  agent: Agent,
  mindId: string,
  part: Part,
  lost: ReadonlySet<number>,
  cites: { kept: string; lost: string },
) =>
  act(async () => {
    const result = await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: part.task,
        results: part.sentences.map(({ n }) => ({
          n,
          verdict: "supported",
          cites: [lost.has(n) ? cites.lost : cites.kept],
        })),
      },
    });
    return result.structuredContent as { unconfirmed: number[]; next: string | null };
  });

/**
 * Checks the Note part by part until its last part, citing the evidence lost for the first
 * sentence of the first part and the last of the last: the sentences each part held, in order.
 */
async function checkInParts(
  agent: Agent,
  mindId: string,
  cites: { kept: string; lost: string },
  host: HTMLElement,
  first?: Part,
) {
  const parts: Part[] = [];
  for (;;) {
    const part = parts.length === 0 && first ? first : await partOf(agent, mindId);
    parts.push(part);
    const last = part.more === undefined;
    const lost = new Set([
      ...(parts.length === 1 ? [part.sentences[0]?.n ?? 0] : []),
      ...(last ? [part.sentences.at(-1)?.n ?? 0] : []),
    ]);
    const reported = await reportPart(agent, mindId, part, lost, cites);
    expect(reported.unconfirmed).toEqual([]);
    if (last) return parts;
    expect(stateOf(host)).toBe("working");
  }
}

const stateOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="checks-asked"]')?.getAttribute("data-state") ?? null;
const timesHanded = (parts: readonly Part[]) => {
  const times = new Map<string, number>();
  for (const { text } of parts.flatMap((part) => part.sentences)) {
    times.set(text, (times.get(text) ?? 0) + 1);
  }
  return times;
};
const unkeptWords = (count: number) =>
  translate("en", "agents.ownCheck.problem.evidence-unkept.many", { count: String(count) });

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

  // protects=an AI that can no longer read the Note isn't offered to go on with its check (#5175); fails_when=its line still asks it again, which the core refuses
  test("says that the AI asked can't read the Note once its Folders changed", async () => {
    const { core, pairing, mind, host } = await setup();
    const elsewhere = await core.createLibraryGroup({ name: "Elsewhere", description: "" });
    await askCheck(core, pairing, mind.id);
    expect(host.querySelector('[data-testid="checks-asked-line-others"]')).not.toBeNull();

    await act(async () => {
      await core.updateAgent(pairing.id, { folderIds: [elsewhere.id] });
    });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-asked-cant-read"]')?.textContent).toContain(
        "Claude Desktop can’t read this note",
      ),
    );
    expect(host.querySelector('[data-testid="checks-asked-line"]')).toBeNull();
  });

  // protects=an AI that can no longer read the Note isn't asked again while another can (#5175); fails_when=its card still offers Ask again for it
  test("offers another AI, not the one asked, once the one asked can't read the Note", async () => {
    const { core, pairing, mind, host } = await setup();
    const elsewhere = await core.createLibraryGroup({ name: "Elsewhere", description: "" });
    await core.connectAgent({ name: "Cursor", client: "cursor", folderIds: [ALL_SHARED_ID] });
    await askCheck(core, pairing, mind.id);

    await act(async () => {
      await core.updateAgent(pairing.id, { folderIds: [elsewhere.id] });
    });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-asked-line-ask"]')?.textContent).toBe(
        translate("en", "agents.ask.action", { agent: "Cursor" }),
      ),
    );
    expect(host.querySelector('[data-testid="checks-asked-cant-read"]')).toBeNull();
    expect(host.querySelector('[data-testid="checks-asked-line-others"]')).toBeNull();
  });

  // protects=an AI the User disconnected isn't asked to go on with its check (#5175); fails_when=its card still offers Ask again for it, which the core refuses, or leaves the User no way on
  test("says how to connect an AI, not to ask again, once the one asked is disconnected", async () => {
    const { core, pairing, mind, host } = await setup();
    await askCheck(core, pairing, mind.id);
    expect(host.querySelector('[data-testid="checks-asked-line-ask"]')).not.toBeNull();

    await act(async () => {
      await core.disconnectAgent(pairing.id);
    });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-connect-ai"]')).not.toBeNull(),
    );
    expect(host.querySelector('[data-testid="checks-asked-line-ask"]')).toBeNull();

    // A Check pressed now says so in the card itself: never twice.
    await act(async () =>
      setCheckProblem(mind.id, {
        kind: "not-ready",
        readiness: { ready: false, reason: "no-provider" },
      }),
    );
    expect(host.querySelector('[data-testid="checks-connect-ai"]')).toBeNull();
  });

  // protects=a check whose program is gone from the computer says so on the Note's card and leads to Settings while that AI is connected, and once it isn't, how to connect one (#5185); fails_when=the card takes a program that is gone for an AI the User disconnected, or the other way round
  test("says the program of the AI asked is gone, until that AI is disconnected", async () => {
    const { core, mind, host } = await setup();
    vi.spyOn(core, "listAgentsToAsk").mockResolvedValue([]);
    vi.spyOn(core, "listNoteAgents").mockResolvedValue([]);
    const { pairing } = await act(() =>
      core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      }),
    );
    await vi.waitFor(() => expect(useAskable.getState().connectedByMind[mind.id]).toEqual([]));
    await act(async () => {
      heardOwnAiStart(mind.id, { kind: "problem", pairing, problem: "missing" });
    });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-asked"]')?.textContent).toBe(
        translate("en", "noteAsk.problem.missing", { agent: "Claude Code" }),
      ),
    );
    expect(host.querySelector('[data-testid="checks-asked-open-settings"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="checks-connect-ai"]')).toBeNull();

    await act(async () => {
      await core.disconnectAgent(pairing.id);
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-connect-ai"]')).not.toBeNull(),
    );
    expect(host.querySelector('[data-testid="checks-asked"]')).toBeNull();
  });

  // protects=another AI goes on with the check of one the User disconnected (#5175); fails_when=the card still asks the disconnected one, or offers none
  test("offers another AI once the one asked is disconnected", async () => {
    const { core, pairing, mind, host } = await setup();
    await core.connectAgent({ name: "Cursor", client: "cursor", folderIds: [ALL_SHARED_ID] });
    await askCheck(core, pairing, mind.id);

    await act(async () => {
      await core.disconnectAgent(pairing.id);
    });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="checks-asked-line-ask"]')?.textContent).toBe(
        translate("en", "agents.ask.action", { agent: "Cursor" }),
      ),
    );
    expect(host.querySelector('[data-testid="checks-asked-line-others"]')).toBeNull();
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
  // protects=#3961 with #3972's bound: a check handed out in three or more parts leaves each sentence whose evidence couldn't be kept out of its later parts, ends once the rest are judged with the count of every part, and the asked line leaves working; fails_when=the line stays working, an unkept sentence is handed out twice, or the count covers one part only
  test("ends a check handed out in three or more parts, counting every part's unkept sentences and handing none out twice", async () => {
    const { core, pairing, mind, agent, host, cites } = await setupParts();
    await askCheck(core, pairing, mind.id);

    const parts = await checkInParts(agent, mind.id, cites, host);

    expect(parts.length).toBeGreaterThanOrEqual(3);
    const times = timesHanded(parts);
    expect(times.size).toBe(ROUTES.length);
    expect([...times.values()].every((each) => each === 1)).toBe(true);
    expect(stateOf(host)).toBe("failed");
    expect(host.querySelector('[data-testid="checks-asked"]')?.textContent).toBe(unkeptWords(2));
  }, 120_000);

  // protects=#3961: a sentence a check ended with its evidence unkept is done for that check only: Try again starts the next check, whose check_mind_yourself hands it out again, checks it and leaves working; fails_when=the next check leaves those sentences out or the line stays working
  test("hands the unkept sentences out again when Try again starts the next check", async () => {
    const { core, pairing, mind, agent, host, cites } = await setupParts();
    await askCheck(core, pairing, mind.id);
    const parts = await checkInParts(agent, mind.id, cites, host);
    const unkept = [parts[0]?.sentences[0]?.text, parts.at(-1)?.sentences.at(-1)?.text];
    expect(stateOf(host)).toBe("failed");

    await askCheck(core, pairing, mind.id);
    const again = await partOf(agent, mind.id);
    expect(again.sentences.map(({ text }) => text)).toEqual(unkept);
    expect(stateOf(host)).toBe("working");
    const reported = await reportPart(agent, mind.id, again, new Set(), cites);
    expect(reported.unconfirmed).toEqual([]);
    expect(host.querySelector('[data-testid="checks-asked"]')).toBeNull();
  }, 120_000);

  // protects=#3961: an agent that starts over with check_mind_yourself in the middle of a part, while the asked check holds, goes on in the same run: earlier marks stand, the run's unkept sentence isn't handed out again, and the check ends counting every unkept sentence of the run, so the asked line leaves working; fails_when=the check never ends, stays working, hands out a sentence already marked or the unkept one again, or the count leaves one out
  test("ends the check when the agent starts over in the middle of a part, in the same run", async () => {
    const { core, pairing, mind, agent, host, cites } = await setupParts();
    await askCheck(core, pairing, mind.id);
    const first = await partOf(agent, mind.id);
    const firstLost = first.sentences[0];
    await reportPart(agent, mind.id, first, new Set([firstLost?.n ?? 0]), cites);
    const second = await partOf(agent, mind.id);
    const firstTexts = first.sentences.map(({ text }) => text);
    expect(second.sentences.map(({ text }) => text)).not.toContain(firstLost?.text);

    const restarted = await partOf(agent, mind.id);
    expect(restarted.sentences[0]?.text).toBe(second.sentences[0]?.text);
    expect(restarted.sentences.filter(({ text }) => firstTexts.includes(text))).toEqual([]);
    const parts = await checkInParts(agent, mind.id, cites, host, restarted);

    const times = timesHanded(parts);
    expect([...times.values()].every((each) => each === 1)).toBe(true);
    expect(times.size).toBe(ROUTES.length - first.sentences.length);
    expect(stateOf(host)).toBe("failed");
    expect(host.querySelector('[data-testid="checks-asked"]')?.textContent).toBe(unkeptWords(3));
  }, 120_000);
  // protects=#3961: when a report is refused for every sentence of its part and the agent draws again as the report tells it to, the asked check stays one run: each sentence is handed out at most twice, its second identical refusal ends it Not checked, and the check ends counting all of them, so the asked line leaves working; fails_when=each draw starts a new run that hands the same sentences out again until the time limit
  test("ends a check whose every report is refused, handing each sentence out at most twice", async () => {
    const { core, pairing, mind, agent, host, cites } = await setupParts();
    await askCheck(core, pairing, mind.id);
    const parts: Part[] = [];
    while (parts.length < 4 * ROUTES.length) {
      const part = await partOf(agent, mind.id);
      parts.push(part);
      await act(async () => {
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: mind.id,
            task: part.task,
            results: part.sentences.map(({ n }) => ({
              n,
              verdict: "supported",
              cites: [cites.refused],
            })),
          },
        });
      });
      if (stateOf(host) !== "working") break;
    }

    const times = timesHanded(parts);
    expect(times.size).toBe(ROUTES.length);
    expect(Math.max(...times.values())).toBe(2);
    expect(stateOf(host)).toBe("failed");
    expect(host.querySelector('[data-testid="checks-asked"]')?.textContent).toBe(
      unkeptWords(ROUTES.length),
    );
  }, 120_000);
});
