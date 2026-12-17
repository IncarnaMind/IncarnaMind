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
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostedDescendantResult, OwnAiRunner } from "../../src/core/adapters";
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
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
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
const tool = process.env.TEST_TOOL_JSON
  ? JSON.parse(process.env.TEST_TOOL_JSON)
  : { name: "list_minds", arguments: {} };

const childEnv = { ...process.env, ...launch.env };
delete childEnv.INCARNAMIND_HOSTED_RUN;
delete childEnv.TEST_LAUNCH_JSON;
delete childEnv.TEST_VIA_SHELL;
delete childEnv.TEST_TOOL_JSON;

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
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: tool });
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
  options: {
    hosted: boolean;
    viaShell?: boolean;
    tool?: { name: string; arguments: Record<string, unknown> };
  },
): Promise<Record<string, unknown>> {
  const child = await launcher.spawn(process.execPath, ["-e", STRIPPING_HOST_SCRIPT], {
    env: {
      TEST_LAUNCH_JSON: JSON.stringify(launch),
      ...(options.viaShell && { TEST_VIA_SHELL: "1" }),
      ...(options.hosted && { [HOSTED_RUN_ENV]: "1" }),
      ...(options.tool && { TEST_TOOL_JSON: JSON.stringify(options.tool) }),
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
    // In a succeeded snapshot, an exited parent (999 absent from snapshot) ends the chain as "outside".
    expect(
      classifyHostedAncestor(500, (pid) => table.get(pid) ?? null, new Set([100]), 999999),
    ).toBe("outside");
    // Windows-shaped desktop chain where explorer's parent exited after logon (450 absent): outside.
    const windowsTable = parseProcessParentTable(
      "600 500\n500 450\n700 600\n800 700\n900 800\n1234 4\n4 0\n",
    );
    expect(
      classifyHostedAncestor(800, (pid) => windowsTable.get(pid) ?? null, new Set([1234]), 999999),
    ).toBe("outside");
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

  it("drops a hosted child PID as soon as it exits, before inherited streams close", async () => {
    if (process.platform === "win32") return;
    const launcher = createProcessLauncher(
      async () => ({ ...process.env }) as Record<string, string>,
    );
    const child = await launcher.spawn("/bin/sh", ["-c", "sleep 2 & exit 0"], {
      env: { [HOSTED_RUN_ENV]: "1" },
    });
    const pid = child.pid;
    expect(typeof pid).toBe("number");
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    await exited;
    // PID is already unregistered on exit even though the background sleep still holds stdio open.
    expect(pid !== undefined && hostedProcessTreeForTests.has(pid)).toBe(false);
    expect(hostedProcessTreeForTests.size()).toBe(0);
    child.stdout?.destroy();
    child.stderr?.destroy();
    await closed;
  });

  it("recovers an indeterminate standing connection when re-check confirms outside, removing the key-bearing install bundle and notifying listeners once", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const adapter = await agentsAdapter(dataDir);
    const shimScript = await buildAgentShim();

    let nextVerdict: HostedDescendantResult = "indeterminate";
    let pendingCheck: {
      started: Promise<void>;
      release: (verdict: HostedDescendantResult) => void;
    } | null = null;
    let checks = 0;

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      agents: {
        ...adapter,
        shimScript,
        applications: [tempDir],
        isHostedDescendant: async () => {
          checks += 1;
          if (pendingCheck) {
            const gate = pendingCheck;
            pendingCheck = null;
            let resolveGate = (_v: HostedDescendantResult) => {};
            const p = new Promise<HostedDescendantResult>((resolve) => {
              resolveGate = resolve;
            });
            gate.release = resolveGate;
            markGateStarted();
            return p;
          }
          return nextVerdict;
        },
      },
      shell: {
        openPath: async () => undefined,
        showItemInFolder: () => undefined,
      },
    });
    let markGateStarted = () => {};

    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Deal Room", description: "" });
      await core.createMind({ title: "Board Memo", folderId: folder.id });
      const { pairing } = await core.setUpAgent({
        client: "claude-desktop",
        folderIds: [folder.id],
      });
      const bundleName = `incarnamind-agent-${pairing.id}`;
      expect(await readdir(tempDir)).toContain(bundleName);

      const launch = await core.getAgentLaunch(pairing.id);
      const client = await legacyAgentClient(launch);
      try {
        // Handshake was indeterminate: bundle stays on disk and Tool calls refuse with the "couldn't tell" text.
        expect(checks).toBe(1);
        const refused = await client.callTool({ name: "list_minds", arguments: {} });
        expect(JSON.stringify(refused)).toMatch(/couldn’t tell where this request came from/i);
        expect(JSON.stringify(refused)).not.toMatch(/came from a chat or check/i);
        expect(JSON.stringify(refused)).not.toContain("Board Memo");
        expect(await readdir(tempDir)).toContain(bundleName);

        let changeEvents = 0;
        core.on("agents.changed", () => {
          changeEvents += 1;
        });

        // Two overlapping Tool calls share one serialized re-check that confirms "outside".
        const checksBefore = checks;
        const gateStarted = new Promise<void>((resolve) => {
          markGateStarted = resolve;
        });
        const gate = {
          started: gateStarted,
          release: (_verdict: HostedDescendantResult) => {},
        };
        pendingCheck = gate;
        const first = client.callTool({ name: "list_minds", arguments: {} });
        const second = client.callTool({ name: "list_minds", arguments: {} });
        await gateStarted;
        nextVerdict = "outside";
        gate.release("outside");

        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(JSON.stringify(firstResult)).toContain("Board Memo");
        expect(JSON.stringify(secondResult)).toContain("Board Memo");
        expect(checks - checksBefore).toBe(1);
        expect(changeEvents).toBeGreaterThanOrEqual(1);

        // Recovery fires watcher.connected so the setup watcher removes the key-bearing bundle.
        await vi.waitFor(async () => {
          expect(await readdir(tempDir)).not.toContain(bundleName);
        });
        expect((await core.getAgents()).awaitingInstall).not.toContain(pairing.id);
      } finally {
        await client.close();
      }
    } finally {
      await core.close();
    }
  });

  it("serializes overlapping re-checks after an indeterminate handshake and keeps hosted refusal final", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const adapter = await agentsAdapter(dataDir);
    const shimScript = await buildAgentShim();

    let nextVerdict: HostedDescendantResult = "indeterminate";
    let gateRelease: (verdict: HostedDescendantResult) => void = () => {};
    let markGateStarted = () => {};
    let gateNext = false;
    let checks = 0;

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      agents: {
        ...adapter,
        shimScript,
        applications: [tempDir],
        isHostedDescendant: async () => {
          checks += 1;
          if (gateNext) {
            gateNext = false;
            return new Promise<HostedDescendantResult>((resolve) => {
              gateRelease = resolve;
              markGateStarted();
            });
          }
          return nextVerdict;
        },
      },
      shell: {
        openPath: async () => undefined,
        showItemInFolder: () => undefined,
      },
    });

    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Deal Room", description: "" });
      await core.createMind({ title: "Board Memo", folderId: folder.id });
      const { pairing } = await core.setUpAgent({
        client: "claude-desktop",
        folderIds: [folder.id],
      });
      const bundleName = `incarnamind-agent-${pairing.id}`;
      expect(await readdir(tempDir)).toContain(bundleName);

      const launch = await core.getAgentLaunch(pairing.id);
      const client = await legacyAgentClient(launch);
      try {
        expect(checks).toBe(1);
        const gateStarted = new Promise<void>((resolve) => {
          markGateStarted = resolve;
        });
        gateNext = true;
        const checksBefore = checks;
        const first = client.callTool({ name: "list_minds", arguments: {} });
        const second = client.callTool({ name: "list_minds", arguments: {} });
        await gateStarted;
        nextVerdict = "outside";
        gateRelease("hosted");

        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(JSON.stringify(firstResult)).toMatch(/came from a chat or check/i);
        expect(JSON.stringify(secondResult)).toMatch(/came from a chat or check/i);
        expect(JSON.stringify(firstResult)).not.toContain("Board Memo");
        expect(JSON.stringify(secondResult)).not.toContain("Board Memo");
        expect(checks - checksBefore).toBe(1);

        // Hosted is final: a later Tool call stays refused without re-checking even though state is now "outside".
        const thirdResult = await client.callTool({ name: "list_minds", arguments: {} });
        expect(JSON.stringify(thirdResult)).toMatch(/came from a chat or check/i);
        expect(JSON.stringify(thirdResult)).not.toContain("Board Memo");
        expect(checks - checksBefore).toBe(1);
        expect(await readdir(tempDir)).toContain(bundleName);
      } finally {
        await client.close();
      }
    } finally {
      await core.close();
    }
  });

  it.each([false, true])(
    "refuses standing-token calls from a hosted run's process tree (even when env is scrubbed) while allowing its session server and a separate User window (conversation files %s)",
    async (files) => {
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
        ...(await ownAiWithFiles(runner, files)),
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
        expect(JSON.stringify(directHosted)).toMatch(/came from a chat or check/i);
        expect(JSON.stringify(directHosted)).not.toContain("Board Memo");

        // 2. Grandchild through a shell wrapper inside a hosted run (env stripped): also refused.
        if (process.platform !== "win32") {
          const nestedHosted = await runStrippingHost(launcher, standingLaunch, {
            hosted: true,
            viaShell: true,
          });
          expect(JSON.stringify(nestedHosted)).toMatch(/came from a chat or check/i);
          expect(JSON.stringify(nestedHosted)).not.toContain("Board Memo");
        }

        // 3. The hosted run's own per-session grant server inside the same hosted tree still works.
        const hostedGrant = await runStrippingHost(launcher, sessionServer, {
          hosted: true,
          ...(files && { tool: { name: "read_mind", arguments: { mindId: mind.id } } }),
        });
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
    },
  );
});
