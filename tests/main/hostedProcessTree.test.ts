/**
 * Core-side process-tree standing-server defence (#4049):
 * When a hosted AI program (such as Codex 0.170.0 or Cursor CLI) strips `INCARNAMIND_HOSTED_RUN=1`
 * from the MCP servers it starts, a standing `agentShim` inside that hosted child's process tree
 * reports its `pid`/`ppid` in the v2 handshake; the host checks ancestry against active hosted
 * child PIDs registered by `processes.spawn`, and the core refuses every Tool call on that standing
 * connection with a plain reason while:
 * 1. Keeping the hosted session's own `--hosted-session` grant server working normally.
 * 2. Keeping a separate window of the same program opened by the User (outside the hosted child's
 *    process tree) working normally on the exact same standing pairing token.
 */
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import type { HostedDescendantResult, OwnAiRunner } from "../../src/core/adapters";
import type { AgentAccess } from "../../src/core/agents/access";
import { createRecheckingHostedStandingAccess } from "../../src/core/agents/turnGatedAccess";
import type { AgentLaunch } from "../../src/core/api";
import {
  classifyHostedAncestor,
  hasHostedAncestor,
  hostedProcessTreeForTests,
  isInHostedProcessTree,
  parseLinuxProcStatPpid,
  parseProcessParentTable,
} from "../../src/main/hostedProcessTree";
import { createProcessLauncher } from "../../src/main/processes";
import { HOSTED_RUN_ENV, HOSTED_SESSION_ARG } from "../../src/shared/agentSocket";
import { legacyAgentClient } from "../helpers/agentClients";
import { agentsAdapter } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

afterEach(() => {
  hostedProcessTreeForTests.clear();
});

/**
 * Node script simulating a host CLI (like Codex 0.170.0) that strips `INCARNAMIND_HOSTED_RUN` when
 * spawning an MCP stdio server — optionally through an intermediate shell wrapper — then runs MCP
 * `initialize` + `tools/call` (`list_minds`) against `agentShim.js` and prints the JSON response.
 */
const STRIPPING_HOST_SCRIPT = `
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

const launch = JSON.parse(process.env.TEST_LAUNCH_JSON);
const viaShell = process.env.TEST_VIA_SHELL === "1";

const childEnv = { ...process.env, ...launch.env };
delete childEnv.INCARNAMIND_HOSTED_RUN;
delete childEnv.TEST_LAUNCH_JSON;
delete childEnv.TEST_VIA_SHELL;

let child;
if (viaShell && process.platform !== "win32") {
  const quote = (s) => "'" + s.replace(/'/g, "'\\\\''") + "'";
  const cmd = [launch.command, ...launch.args].map(quote).join(" ");
  child = spawn("/bin/sh", ["-c", cmd], { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
} else {
  child = spawn(launch.command, launch.args, { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
}

const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\\n");
const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === 1) {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_minds", arguments: {} } });
    return;
  }
  if (msg.id === 2) {
    process.stdout.write(JSON.stringify(msg) + "\\n");
    child.stdin.end();
    child.kill();
    process.exit(0);
  }
});

send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "probe", version: "1" } },
});
`;

async function runStrippingHost(
  launcher: ReturnType<typeof createProcessLauncher>,
  launch: AgentLaunch,
  options: { hosted: boolean; viaShell?: boolean },
): Promise<Record<string, unknown>> {
  const child = await launcher.spawn(process.execPath, ["-e", STRIPPING_HOST_SCRIPT], {
    env: {
      TEST_LAUNCH_JSON: JSON.stringify(launch),
      ...(options.viaShell && { TEST_VIA_SHELL: "1" }),
      ...(options.hosted && { [HOSTED_RUN_ENV]: "1" }),
    },
  });
  if (!child.stdout) throw new Error("Stripping host has no stdout.");
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let parsed: Record<string, unknown> | null = null;
  for await (const line of lines) {
    if (!line.trim()) continue;
    parsed = JSON.parse(line) as Record<string, unknown>;
    break;
  }
  await closed;
  if (!parsed) throw new Error("Stripping host exited without printing a JSON-RPC reply.");
  return parsed;
}

describe("hosted process-tree standing-server defence (#4049)", () => {
  it("parses Linux /proc/<pid>/stat, ps/PowerShell tables, and walks ancestors safely", () => {
    expect(parseLinuxProcStatPpid("4201 (node (worker) 1) S 1050 4201 1050 0 -1")).toBe(1050);
    expect(parseLinuxProcStatPpid("invalid")).toBeNull();

    const table = parseProcessParentTable("  100 1\n  200 100\n  300 200\n  400 1\n  500 999\n");
    expect(table.get(300)).toBe(200);
    expect(
      classifyHostedAncestor(300, (pid) => table.get(pid) ?? null, new Set([100]), 999999),
    ).toBe("hosted");
    expect(
      classifyHostedAncestor(400, (pid) => table.get(pid) ?? null, new Set([100]), 999999),
    ).toBe("outside");
    // Missing intermediate parent (999 absent from snapshot) is indeterminate while hosted runs exist.
    expect(
      classifyHostedAncestor(500, (pid) => table.get(pid) ?? null, new Set([100]), 999999),
    ).toBe("indeterminate");
    expect(hasHostedAncestor(300, (pid) => table.get(pid) ?? null, new Set([100]), 999999)).toBe(
      true,
    );
    expect(hasHostedAncestor(400, (pid) => table.get(pid) ?? null, new Set([100]), 999999)).toBe(
      false,
    );
    // Cycle-safe walk terminates cleanly as indeterminate while hosted runs are active.
    const cyclic = new Map<number, number>([
      [10, 20],
      [20, 10],
    ]);
    expect(
      classifyHostedAncestor(10, (pid) => cyclic.get(pid) ?? null, new Set([99]), 999999),
    ).toBe("indeterminate");
    expect(classifyHostedAncestor(10, (pid) => cyclic.get(pid) ?? null, new Set(), 999999)).toBe(
      "outside",
    );
  });

  it("refuses indeterminate standing connections until re-check confirms outside, and locks refusal once confirmed hosted", async () => {
    const base = {
      resultBound: () => ({ maxBytes: 1024, maxItems: 10 }),
      partBound: () => ({ maxBytes: 1024 }),
      listMinds: async () => [{ id: "m1", title: "Note" }],
    } as unknown as AgentAccess;

    let state: HostedDescendantResult = "indeterminate";
    const guarded = createRecheckingHostedStandingAccess(
      base,
      async () => state,
      () => "Use this session's own IncarnaMind server.",
    );
    await expect(guarded.listMinds()).rejects.toThrow("session's own IncarnaMind server");

    // Once ancestry lookup succeeds and confirms a separate User window, the connection unlocks.
    state = "outside";
    await expect(guarded.listMinds()).resolves.toEqual([{ id: "m1", title: "Note" }]);

    // Once a re-check confirms a hosted descendant, refusal stays locked even if state changes later.
    let hostedState: HostedDescendantResult = "hosted";
    const locked = createRecheckingHostedStandingAccess(
      base,
      async () => hostedState,
      () => "Use this session's own IncarnaMind server.",
    );
    await expect(locked.listMinds()).rejects.toThrow("session's own IncarnaMind server");
    hostedState = "outside";
    await expect(locked.listMinds()).rejects.toThrow("session's own IncarnaMind server");
  });

  it("refuses standing-token calls from a hosted run's process tree (even when env is scrubbed) while allowing its session server and a separate User window", async () => {
    const dataDir = await createTempDataFolder();
    const agents = await agentsAdapter(dataDir);
    let capturedServer: AgentLaunch | null = null;
    let releaseTurn = () => {};
    const turnStarted = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let finishTurn = () => {};
    const waitToFinish = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      async run(request) {
        capturedServer = request.server;
        releaseTurn();
        await waitToFinish;
        return { kind: "finished", reply: "Done." };
      },
    };
    const core = await startCore(dataDir, {
      agents: { ...agents, isHostedDescendant: isInHostedProcessTree },
      ownAi: runner,
    });
    const launcher = createProcessLauncher(
      async () => ({ ...process.env }) as Record<string, string>,
    );
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Deal Room", description: "" });
      const mind = await core.createMind({ title: "Board Memo", folderId: folder.id });
      const { launch: standingLaunch } = await core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [folder.id],
      });
      core.on("consent.requested", (req) => {
        void core.respondToConsent(req.requestId, true);
      });

      const started = await core.askInNote({ mindId: mind.id, words: "Summarize" });
      expect(started.kind).toBe("started");
      await turnStarted;
      const sessionServer = capturedServer as AgentLaunch | null;
      if (!sessionServer) throw new Error("Expected session server launch");
      expect(sessionServer.args).toContain(HOSTED_SESSION_ARG);

      // 1. Direct child of a hosted run (env marker stripped): standing token is refused.
      const directHosted = await runStrippingHost(launcher, standingLaunch, { hosted: true });
      expect(JSON.stringify(directHosted)).toMatch(/standing connection inside a hosted/i);
      expect(JSON.stringify(directHosted)).not.toContain("Board Memo");

      // 2. Grandchild through a shell wrapper inside a hosted run (env stripped): also refused.
      if (process.platform !== "win32") {
        const nestedHosted = await runStrippingHost(launcher, standingLaunch, {
          hosted: true,
          viaShell: true,
        });
        expect(JSON.stringify(nestedHosted)).toMatch(/standing connection inside a hosted/i);
        expect(JSON.stringify(nestedHosted)).not.toContain("Board Memo");
      }

      // 3. The hosted run's own per-session grant server inside the same hosted tree still works.
      const hostedGrant = await runStrippingHost(launcher, sessionServer, { hosted: true });
      expect(JSON.stringify(hostedGrant)).toContain("Board Memo");

      // 4. A separate User window (outside any hosted child's process tree) using the exact same
      //    standing token works uninterrupted even while a hosted child is actively running!
      const liveHosted = await launcher.spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        {
          env: { [HOSTED_RUN_ENV]: "1" },
        },
      );
      try {
        expect(hostedProcessTreeForTests.size()).toBeGreaterThanOrEqual(1);
        const separateWindow = await legacyAgentClient(standingLaunch);
        try {
          const result = await separateWindow.callTool({ name: "list_minds", arguments: {} });
          expect(JSON.stringify(result)).toContain("Board Memo");
        } finally {
          await separateWindow.close();
        }
      } finally {
        const closed = new Promise<void>((resolve) => liveHosted.once("close", () => resolve()));
        liveHosted.kill();
        await closed;
      }

      // Active hosted PIDs clean up once hosted children exit.
      expect(hostedProcessTreeForTests.size()).toBe(0);
    } finally {
      finishTurn();
      await core.close();
    }
  });
});
