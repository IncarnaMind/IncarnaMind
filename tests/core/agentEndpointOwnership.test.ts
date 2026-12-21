import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentEndpointError, agentSocketPath, listenForAgents } from "../../src/core/agents/socket";
import { ALL_SHARED_ID } from "../../src/core/api";
import { openPackage } from "../../src/core/documents/formats/zip";
import {
  AGENT_HANDSHAKE_MAX_BYTES,
  AGENT_SOCKET_ENV,
  AGENT_TOKEN_ENV,
  challengeLine,
  clientProofInput,
  clientProofLine,
  handshakeLine,
  keyIdInput,
  parseOpeningLine,
  parseServerChallenge,
  serverChallengeLine,
  serverProofInput,
  serverUnknownPairingLine,
} from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";
import { agentSocketAnswers, legacyAgentClient } from "../helpers/agentClients";
import { agentsAdapter, buildAgentShim, connectedTwice, startAgentsCore } from "../helpers/agents";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { scriptedModel } from "../helpers/models";

const isUnix = process.platform !== "win32";
const hasPasswordlessSudo =
  process.platform === "linux" &&
  spawnSync("sudo", ["-n", "true"], { stdio: "ignore" }).status === 0 &&
  spawnSync("sudo", ["-n", "-u", "nobody", "true"], { stdio: "ignore" }).status === 0;

/** Short Unix temp folder under /tmp so subpaths stay within macOS's 100-byte Unix socket limit. */
async function shortUnixTempDir(): Promise<string> {
  const dir = await mkdtemp(join("/tmp", "im-t-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Starts a real decoy server (Unix socket or Windows named pipe) that records every byte received. */
async function startDecoyServer(
  endpoint: string,
  options: {
    mode?: number;
    onLine?: (line: string, socket: Socket) => void;
  } = {},
) {
  let connections = 0;
  const received: string[] = [];
  const accepted = new Set<Socket>();
  const server = createServer((socket) => {
    connections += 1;
    accepted.add(socket);
    socket.once("close", () => accepted.delete(socket));
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      received.push(chunk);
      pending += chunk;
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        options.onLine?.(line, socket);
      }
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(endpoint, () => done());
  });
  if (isUnix && options.mode !== undefined) await chmod(endpoint, options.mode);
  return {
    get connections() {
      return connections;
    },
    get received() {
      return received.join("");
    },
    close: () =>
      new Promise<void>((done) => {
        for (const socket of accepted) socket.destroy();
        server.close(() => done());
      }),
  };
}

/** Runs the built agentShim with one JSON-RPC initialize request and captures stdout + stderr. */
async function probeBuiltShim(
  shimPath: string,
  env: Record<string, string>,
): Promise<{ stdout: string; stderr: string; reply: Record<string, unknown> | null }> {
  const child = spawn(process.execPath, [shimPath], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const initRequest = `${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.0" },
    },
  })}\n`;
  child.stdin.write(initRequest);
  const firstLine = await new Promise<string>((resolve) => {
    const check = () => {
      const nl = stdout.indexOf("\n");
      if (nl !== -1) {
        child.stdout.off("data", check);
        resolve(stdout.slice(0, nl));
      }
    };
    child.stdout.on("data", check);
    child.once("close", () => resolve(stdout.trim()));
    check();
  });
  child.stdin.end();
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once("close", () => resolve());
  });
  let reply: Record<string, unknown> | null = null;
  try {
    reply = JSON.parse(firstLine) as Record<string, unknown>;
  } catch {
    reply = null;
  }
  return { stdout, stderr, reply };
}

/** Sends a raw legacy v1 opening line + MCP initialize/tools request directly over the socket. */
async function callViaLegacyV1(
  socketPath: string,
  token: string,
  request: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const socket = createConnection(socketPath);
  await new Promise<void>((done, fail) => {
    socket.once("connect", () => done());
    socket.once("error", fail);
  });
  const lines: string[] = [];
  let pending = "";
  const waiters: Array<(line: string) => void> = [];
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      const next = waiters.shift();
      if (next) next(line);
      else lines.push(line);
    }
  });
  const nextLine = () =>
    lines.length > 0
      ? Promise.resolve(lines.shift() as string)
      : new Promise<string>((resolve, reject) => {
          waiters.push(resolve);
          socket.once("error", reject);
          socket.once("close", () => reject(new Error("Socket closed before reply.")));
        });
  try {
    socket.write(handshakeLine(token));
    socket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "legacy-v1-test", version: "0.0.0" },
        },
      })}\n`,
    );
    await nextLine();
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    socket.write(`${JSON.stringify(request)}\n`);
    return JSON.parse(await nextLine()) as Record<string, unknown>;
  } finally {
    socket.destroy();
  }
}

/** A fake net.Server for exercising Windows named pipe listen error handling on any OS. */
class FakePipeServer extends EventEmitter {
  listening = false;
  closed = false;

  constructor(
    private readonly onSocket: (socket: Socket) => void,
    private readonly onListen: (server: FakePipeServer, path: string) => void,
  ) {
    super();
  }

  listen(path: string) {
    this.listening = true;
    queueMicrotask(() => this.onListen(this, path));
    return this;
  }

  close(callback?: () => void) {
    this.listening = false;
    this.closed = true;
    callback?.();
    return this;
  }

  accept(socket: Socket) {
    this.onSocket(socket);
  }
}

describe("outside agent endpoint security and mutual HMAC handshake (#2049, ADR-0036)", () => {
  it("uses no PowerShell, child_process, or os.type in the shim or socket listener", async () => {
    const shimSource = await readFile(
      new URL("../../src/main/agentShim.ts", import.meta.url),
      "utf8",
    );
    const socketSource = await readFile(
      new URL("../../src/core/agents/socket.ts", import.meta.url),
      "utf8",
    );

    for (const source of [shimSource, socketSource]) {
      expect(source).not.toMatch(
        /from\s+["'](?:node:)?child_process["']|require\(["'](?:node:)?child_process["']\)/,
      );
      expect(source).not.toMatch(/powershell/i);
      expect(source).not.toMatch(/Add-Type|DllImport/);
      expect(source).not.toMatch(/\bos\.type\b|from "node:os".*\btype\b/);
    }
    expect(socketSource).not.toMatch(/process\.env/);

    const shimImports = [...shimSource.matchAll(/^import\s+.*?from\s+"([^"]+)";$/gm)].map(
      (match) => match[1],
    );
    expect(shimImports.sort()).toEqual(["node:crypto", "node:fs", "node:net", "node:path"]);
  });

  it("completes mutual HMAC-SHA256 end-to-end with the built shim without marking shimsOutOfDate", async () => {
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "ok" })));
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({ name: "Claude Code" });

    const client = await legacyAgentClient(launch);
    try {
      const listed = await client.listTools();
      expect(listed.tools.some((tool) => tool.name === "search")).toBe(true);
    } finally {
      await client.close();
    }

    expect((await core.getAgents()).shimsOutOfDate).toEqual([]);
    expect((await core.getAgents()).pairings.map((each) => each.id)).toContain(pairing.id);
  }, 60_000);

  it("refuses a decoy server (Unix socket or Windows named pipe) with 0 bytes of the pairing key sent", async () => {
    const shimPath = await buildAgentShim();
    const token = "im_secret_decoy_token_never_on_the_wire";
    const endpoint = isUnix
      ? join(await createTempDataFolder(), "decoy.sock")
      : `\\\\.\\pipe\\incarnamind-decoy-${randomBytes(8).toString("hex")}`;

    const decoy = await startDecoyServer(endpoint, {
      mode: 0o600,
      onLine: (_line, socket) => {
        socket.write(serverChallengeLine("forged_app_nonce_1234567890", ["0".repeat(64)]));
      },
    });
    try {
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: endpoint,
        [AGENT_TOKEN_ENV]: token,
      });

      expect(decoy.connections).toBe(1);
      expect(decoy.received).not.toContain(token);
      expect(decoy.received).not.toContain('"proof"');
      const opening = parseOpeningLine(decoy.received.trim());
      expect(opening?.version).toBe(2);

      const errorMessage = (result.reply?.error as { message?: string } | undefined)?.message ?? "";
      expect(errorMessage).toContain("Couldn't verify IncarnaMind");
      expect(errorMessage).toContain("no pairing key was sent");
      expect(errorMessage).toContain("未发送配对密钥");
      expect(result.stderr).toContain("server proof did not match pairing key");
      expect(result.stderr).not.toContain(token);
    } finally {
      await decoy.close();
    }
  }, 60_000);

  it("refuses a decoy that closes immediately or replays a stale proof, with 0 key bytes sent", async () => {
    const shimPath = await buildAgentShim();
    const token = "im_secret_replay_token_never_on_the_wire";
    const closeEndpoint = isUnix
      ? join(await createTempDataFolder(), "decoy-close.sock")
      : `\\\\.\\pipe\\incarnamind-decoy-close-${randomBytes(8).toString("hex")}`;

    const closingDecoy = await startDecoyServer(closeEndpoint, {
      mode: 0o600,
      onLine: (_line, socket) => socket.end(),
    });
    try {
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: closeEndpoint,
        [AGENT_TOKEN_ENV]: token,
      });

      expect(closingDecoy.received).not.toContain(token);
      expect(closingDecoy.received).not.toContain('"proof"');
      const errorMessage = (result.reply?.error as { message?: string } | undefined)?.message ?? "";
      expect(errorMessage).toContain("Couldn't verify IncarnaMind");
      expect(result.stderr).not.toContain(token);
    } finally {
      await closingDecoy.close();
    }

    // Replaying a genuine proof generated for a different (stale) shim nonce must also be rejected.
    const replayEndpoint = isUnix
      ? join(await createTempDataFolder(), "decoy-replay.sock")
      : `\\\\.\\pipe\\incarnamind-decoy-replay-${randomBytes(8).toString("hex")}`;
    const appNonce = "stale_app_nonce_1234567890";
    const staleProof = createHmac("sha256", token)
      .update(serverProofInput("previous_session_shim_nonce_123456", appNonce))
      .digest("hex");
    const replayDecoy = await startDecoyServer(replayEndpoint, {
      mode: 0o600,
      onLine: (_line, socket) => {
        socket.write(serverChallengeLine(appNonce, [staleProof]));
      },
    });
    try {
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: replayEndpoint,
        [AGENT_TOKEN_ENV]: token,
      });

      expect(replayDecoy.connections).toBe(1);
      expect(replayDecoy.received).not.toContain(token);
      expect(replayDecoy.received).not.toContain('"proof"');
      expect(replayDecoy.received).not.toContain("initialize");
      const errorMessage = (result.reply?.error as { message?: string } | undefined)?.message ?? "";
      expect(errorMessage).toContain("Couldn't verify IncarnaMind");
      expect(result.stderr).toContain("server proof did not match pairing key");
      expect(result.stderr).not.toContain(token);
    } finally {
      await replayDecoy.close();
    }

    // A decoy replying with { incarnamind: 2, unknown: true } receives only line 1 and 0 key/proof bytes.
    const unknownEndpoint = isUnix
      ? join(await shortUnixTempDir(), "decoy-unknown.sock")
      : `\\\\.\\pipe\\incarnamind-decoy-unknown-${randomBytes(8).toString("hex")}`;
    const unknownDecoy = await startDecoyServer(unknownEndpoint, {
      mode: 0o600,
      onLine: (_line, socket) => {
        socket.end(serverUnknownPairingLine());
      },
    });
    try {
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: unknownEndpoint,
        [AGENT_TOKEN_ENV]: token,
      });

      expect(unknownDecoy.connections).toBe(1);
      const lines = unknownDecoy.received.trim().split("\n").filter(Boolean);
      expect(lines).toHaveLength(1);
      expect(parseOpeningLine(lines[0] ?? "")?.version).toBe(2);
      expect(unknownDecoy.received).not.toContain(token);
      expect(unknownDecoy.received).not.toContain('"proof"');
      expect(unknownDecoy.received).not.toContain("initialize");
      const errorMessage = (result.reply?.error as { message?: string } | undefined)?.message ?? "";
      expect(errorMessage).toMatch(/no longer connected/);
      expect(result.stderr).not.toContain(token);
    } finally {
      await unknownDecoy.close();
    }
  }, 60_000);

  it("keeps accepting legacy v1 shims, rotates the key on reinstall revoking the old key, and clears after v2 upgrade", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const shimScript = await buildAgentShim();
    const openedBundles: string[] = [];
    const adapter = await agentsAdapter(dataDir);
    const makeCore = () =>
      startCore(dataDir, {
        keychain,
        paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
        agents: {
          ...adapter,
          shimScript,
          applications: [tempDir],
        },
        shell: {
          openPath: async (filePath) => {
            openedBundles.push(filePath);
          },
          showItemInFolder: () => undefined,
        },
      });

    const core = makeCore();
    await core.setAgentsEnabled(true);
    const { pairing, launch: oldLaunch } = await core.connectAgent({
      name: "Claude Desktop",
      client: "claude-desktop",
    });
    const oldToken = oldLaunch.env[AGENT_TOKEN_ENV] ?? "";
    const socketPath = oldLaunch.env[AGENT_SOCKET_ENV] ?? "";
    expect(oldToken).not.toBe("");
    expect(socketPath).not.toBe("");

    const v1Reply = await callViaLegacyV1(socketPath, oldToken, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect(Array.isArray((v1Reply.result as { tools?: unknown[] } | undefined)?.tools)).toBe(true);
    expect((await core.getAgents()).shimsOutOfDate).toEqual([pairing.id]);

    // Persists across restart; start an in-flight v2 handshake on oldToken, then rotate via openAgentInstallAgain.
    core.close();
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);
    const restarted = makeCore();
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(true);
    expect((await restarted.getAgents()).shimsOutOfDate).toEqual([pairing.id]);

    const inFlightShimNonce = "inflight_rotate_nonce_123456";
    const oldKeyId = createHash("sha256").update(keyIdInput(oldToken)).digest("hex").slice(0, 16);
    const inFlightSocket = createConnection(socketPath);
    await new Promise<void>((done, fail) => {
      inFlightSocket.once("connect", () => done());
      inFlightSocket.once("error", fail);
    });
    inFlightSocket.setEncoding("utf8");
    const inFlightLine2 = await new Promise<string>((resolve, reject) => {
      let buf = "";
      const onData = (chunk: string) => {
        buf += chunk;
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          inFlightSocket.off("data", onData);
          resolve(buf.slice(0, nl));
        }
      };
      inFlightSocket.on("data", onData);
      inFlightSocket.once("error", reject);
      inFlightSocket.write(challengeLine(inFlightShimNonce, oldKeyId));
    });
    const inFlightChallenge = parseServerChallenge(inFlightLine2);
    expect(inFlightChallenge?.kind).toBe("challenge");
    if (inFlightChallenge?.kind !== "challenge") throw new Error("Expected challenge");

    await restarted.openAgentInstallAgain(pairing.id);
    expect(openedBundles.length).toBe(1);

    // Finishing the in-flight v2 handshake with the now-revoked oldToken must be refused immediately.
    let inFlightReceived = "";
    inFlightSocket.on("data", (chunk: string) => {
      inFlightReceived += chunk;
    });
    const inFlightClosed = new Promise<void>((resolve) =>
      inFlightSocket.once("close", () => resolve()),
    );
    const oldClientProof = createHmac("sha256", oldToken)
      .update(clientProofInput(inFlightChallenge.nonce, inFlightShimNonce))
      .digest("hex");
    inFlightSocket.write(clientProofLine(oldClientProof));
    inFlightSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "inflight-old", version: "0.0.0" },
        },
      })}\n`,
    );
    await inFlightClosed;
    expect(inFlightReceived).toBe("");

    // The reopened bundle carries a brand-new key, and the old key is immediately revoked for both v1 and v2.
    const bundlePath = openedBundles[0] ?? "";
    const manifestBytes = await openPackage(await readFile(bundlePath)).read("manifest.json");
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as {
      server: { mcp_config: { env: Record<string, string> } };
    };
    const newToken = manifest.server.mcp_config.env[AGENT_TOKEN_ENV] ?? "";
    expect(newToken).not.toBe("");
    expect(newToken).not.toBe(oldToken);

    const oldV1AfterRotate = await callViaLegacyV1(socketPath, oldToken, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "search", arguments: { query: "test" } },
    });
    expect(JSON.stringify(oldV1AfterRotate)).toMatch(/no longer connected/);
    await expect(legacyAgentClient(oldLaunch)).rejects.toThrow(/no longer connected/);

    // Out-of-date mark remains set until a v2 shim proves itself with the new key.
    expect((await restarted.getAgents()).shimsOutOfDate).toEqual([pairing.id]);

    const newLaunch = await restarted.getAgentLaunch(pairing.id);
    expect(newLaunch.env[AGENT_TOKEN_ENV]).toBe(newToken);
    const v2Client = await legacyAgentClient(newLaunch);
    try {
      await v2Client.listTools();
    } finally {
      await v2Client.close();
    }
    expect((await restarted.getAgents()).shimsOutOfDate).toEqual([]);

    // After disconnect: both v1 and v2 cleanly report "no longer connected" (no impostor warning on intentional disconnect).
    await restarted.disconnectAgent(pairing.id);
    const disconnectedV1 = await callViaLegacyV1(socketPath, newToken, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "search", arguments: { query: "test" } },
    });
    expect(JSON.stringify(disconnectedV1)).toMatch(/no longer connected/);
    await expect(legacyAgentClient(newLaunch)).rejects.toThrow(/no longer connected/);
  }, 60_000);

  /** A core on folders of its own, with Claude's install files caught and a keychain the test holds. */
  async function claudeComputer() {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const shimScript = await buildAgentShim();
    const opened: string[] = [];
    /** While on, no app opens a file, as on a computer without Claude's app. */
    const opening = { refused: false };
    const adapter = await agentsAdapter(dataDir);
    const start = () =>
      startCore(dataDir, {
        keychain,
        paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
        agents: { ...adapter, shimScript, applications: [tempDir] },
        shell: {
          openPath: async (path) => {
            if (opening.refused) throw new Error("No app opens it.");
            opened.push(path);
          },
          showItemInFolder: () => undefined,
        },
      });
    const core = start();
    await core.setAgentsEnabled(true);
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const folderIds = [coast.id];
    /**
     * Once the install file a set-up opened has gone, as it goes when Claude's agent connects: its
     * removal runs in the background, and would take a file made after it in the same folder.
     */
    const installFileGone = (pairingId: string) =>
      vi.waitFor(async () =>
        expect(await readdir(tempDir)).not.toContain(`incarnamind-agent-${pairingId}`),
      );
    return { core, start, keychain, opened, opening, folderIds, dataDir, home, installFileGone };
  }

  const keyInBundle = async (path: string) =>
    (
      JSON.parse(
        new TextDecoder().decode(await openPackage(await readFile(path)).read("manifest.json")),
      ) as { server: { mcp_config: { env: Record<string, string> } } }
    ).server.mcp_config.env[AGENT_TOKEN_ENV] ?? "";

  it("set up again after its agent used an out-of-date shim, Claude's one connection gets a new key: the new one works, the old is refused", async () => {
    const { core, opened, folderIds, installFileGone } = await claudeComputer();
    const { pairing } = await core.setUpAgent({ client: "claude-desktop", folderIds });
    const oldLaunch = await core.getAgentLaunch(pairing.id);
    const oldToken = oldLaunch.env[AGENT_TOKEN_ENV] ?? "";
    const socketPath = oldLaunch.env[AGENT_SOCKET_ENV] ?? "";
    await callViaLegacyV1(socketPath, oldToken, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect((await core.getAgents()).shimsOutOfDate).toEqual([pairing.id]);
    await installFileGone(pairing.id);

    const again = await core.setUpAgent({ client: "claude-desktop", folderIds });
    expect(again.pairing.id).toBe(pairing.id);
    expect((await core.getAgents()).pairings).toHaveLength(1);
    const newLaunch = await core.getAgentLaunch(pairing.id);
    const newToken = newLaunch.env[AGENT_TOKEN_ENV] ?? "";
    expect(newToken !== "" && newToken !== oldToken).toBe(true);
    expect((await keyInBundle(opened[1] ?? "")) === newToken).toBe(true);
    await expect(legacyAgentClient(oldLaunch)).rejects.toThrow(/no longer connected/);
    const v2 = await legacyAgentClient(newLaunch);
    try {
      await v2.listTools();
    } finally {
      await v2.close();
    }
    expect((await core.getAgents()).shimsOutOfDate).toEqual([]);
  }, 60_000);

  /** Claude Code's own file, with the User's account in it and a server of theirs. */
  const CLAUDE_JSON = `${JSON.stringify({ userID: "b0ed6c26", mcpServers: { notes: { type: "stdio", command: "n", args: [], env: {} } } }, null, 2)}\n`;

  /**
   * An app connected, then IncarnaMind started again with that connection's key gone from the
   * keychain, as when the keyring changed. `also` runs before the restart, on the first core.
   */
  async function keyUnreadable<T>(
    client: "claude-desktop" | "claude-code" = "claude-desktop",
    also?: (core: ReturnType<typeof startCore>, folderIds: string[]) => Promise<T>,
  ) {
    const { core, start, keychain, folderIds, dataDir, home } = await claudeComputer();
    const claudeJson = join(home, ".claude.json");
    if (client === "claude-code") await writeFile(claudeJson, CLAUDE_JSON);
    const { pairing } = await core.setUpAgent({ client, folderIds });
    const oldLaunch = await core.getAgentLaunch(pairing.id);
    const others = await also?.(core, folderIds);
    core.close();
    const socketPath = oldLaunch.env[AGENT_SOCKET_ENV] ?? agentSocketPath(dataDir);
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);
    await keychain.delete(`agent-pairing:${pairing.id}`);
    const restarted = start();
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(true);
    await expect(restarted.getAgentLaunch(pairing.id)).rejects.toThrow(/can’t be read/);
    return { restarted, pairing, oldLaunch, folderIds, claudeJson, others };
  }

  const serversIn = async (path: string) =>
    Object.keys(JSON.parse(await readFile(path, "utf8")).mcpServers ?? {});

  it("set up again where its key can't be read, an app's one connection gets a new key: the new one works, the old is refused", async () => {
    const { restarted, pairing, oldLaunch, folderIds } = await keyUnreadable();
    const again = await restarted.setUpAgent({ client: "claude-desktop", folderIds });
    expect(again.pairing.id).toBe(pairing.id);
    expect((await restarted.getAgents()).pairings).toHaveLength(1);
    const newLaunch = await restarted.getAgentLaunch(pairing.id);
    expect(newLaunch.env[AGENT_TOKEN_ENV] === oldLaunch.env[AGENT_TOKEN_ENV]).toBe(false);
    await expect(legacyAgentClient(oldLaunch)).rejects.toThrow(/no longer connected/);
    const agent = await legacyAgentClient(newLaunch);
    try {
      await agent.listTools();
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("a connection whose key can't be read here still disconnects, its consent gone with it", async () => {
    const { restarted, pairing } = await keyUnreadable();
    const consent = async () =>
      (await restarted.listDataFlows()).find(
        (each) => each.flow.id === "agents" && each.flow.service.id === `agent:${pairing.id}`,
      )?.consent;
    expect(await consent()).toBe("accepted");
    await restarted.disconnectAgent(pairing.id);
    expect((await restarted.getAgents()).pairings).toEqual([]);
    expect(await consent()).not.toBe("accepted");
  }, 60_000);

  it("Claude Code's last connection whose key can't be read: Disconnect takes its entry out of the file, and the copy goes", async () => {
    const { restarted, pairing, claudeJson } = await keyUnreadable("claude-code");
    expect(await serversIn(claudeJson)).toEqual(["notes", "incarnamind"]);
    const left = await restarted.disconnectAgent(pairing.id);
    expect(left.settingsLeft).toBeUndefined();
    expect(await readFile(claudeJson, "utf8")).toBe(CLAUDE_JSON);
    await expect(stat(`${claudeJson}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
  }, 60_000);

  it("with another Claude Code connection left, one whose key can't be read leaves the entry it can't tell apart, and says where", async () => {
    const { restarted, pairing, claudeJson } = await keyUnreadable(
      "claude-code",
      (core, folderIds) =>
        core.connectAgent({ name: "Claude Code 2", client: "claude-code", folderIds }),
    );
    const left = await restarted.disconnectAgent(pairing.id);
    expect(left.settingsLeft?.map((each) => each.path)).toEqual([claudeJson]);
    expect(await serversIn(claudeJson)).toEqual(["notes", "incarnamind"]);
    expect(await readFile(`${claudeJson}.incarnamind-backup`, "utf8")).toBe(CLAUDE_JSON);
  }, 60_000);

  it("an entry holding another live connection's key is that one's: Disconnect of one whose key can't be read leaves it, and says nothing", async () => {
    const { restarted, pairing, claudeJson, others } = await keyUnreadable(
      "claude-code",
      (core, folderIds) => connectedTwice(core, "claude-code", "Claude Code 2", folderIds),
    );
    const left = await restarted.disconnectAgent(pairing.id);
    expect(left.settingsLeft).toBeUndefined();
    const entry = JSON.parse(await readFile(claudeJson, "utf8")).mcpServers.incarnamind;
    const theirs = await restarted.getAgentLaunch(others?.id ?? "");
    expect(entry.env[AGENT_TOKEN_ENV] === theirs.env[AGENT_TOKEN_ENV]).toBe(true);
  }, 60_000);

  it("an entry that starts IncarnaMind for another profile on this computer stays when a connection whose key can't be read leaves, and is said", async () => {
    const { restarted, pairing, claudeJson, oldLaunch } = await keyUnreadable("claude-code");
    // The same program, on another data folder's socket; this profile's socket named elsewhere in the file.
    const ours = oldLaunch.env[AGENT_SOCKET_ENV] ?? "";
    const settings = JSON.parse(await readFile(claudeJson, "utf8"));
    settings.mcpServers.incarnamind.env[AGENT_SOCKET_ENV] = "/elsewhere/agents.sock";
    settings.mcpServers.notes.args = ["--watch", ours];
    await writeFile(claudeJson, `${JSON.stringify(settings, null, 2)}\n`);
    const left = await restarted.disconnectAgent(pairing.id);
    expect(left.settingsLeft?.map((each) => each.path)).toEqual([claudeJson]);
    expect(await serversIn(claudeJson)).toEqual(["notes", "incarnamind"]);
    const entry = JSON.parse(await readFile(claudeJson, "utf8")).mcpServers.incarnamind;
    expect(entry.env[AGENT_SOCKET_ENV]).toBe("/elsewhere/agents.sock");
    expect((await restarted.getAgents()).pairings).toEqual([]);
  }, 60_000);

  it("an entry whose program can't be read stays when a connection whose key can't be read leaves, and is said, not counted as gone", async () => {
    const { restarted, pairing, claudeJson } = await keyUnreadable("claude-code");
    const settings = JSON.parse(await readFile(claudeJson, "utf8"));
    settings.mcpServers.incarnamind.command = 8;
    await writeFile(claudeJson, `${JSON.stringify(settings, null, 2)}\n`);
    const left = await restarted.disconnectAgent(pairing.id);
    expect(left.settingsLeft?.map((each) => each.path)).toEqual([claudeJson]);
    expect(await serversIn(claudeJson)).toEqual(["notes", "incarnamind"]);
    expect(await readFile(`${claudeJson}.incarnamind-backup`, "utf8")).toBe(CLAUDE_JSON);
    expect((await restarted.getAgents()).pairings).toEqual([]);
  }, 60_000);

  it("a second press whose install can't open keeps Claude's out-of-date mark, so install again finishes it with a key that works", async () => {
    const { core, opened, opening, folderIds, installFileGone } = await claudeComputer();
    const { pairing } = await core.setUpAgent({ client: "claude-desktop", folderIds });
    const oldLaunch = await core.getAgentLaunch(pairing.id);
    await callViaLegacyV1(
      oldLaunch.env[AGENT_SOCKET_ENV] ?? "",
      oldLaunch.env[AGENT_TOKEN_ENV] ?? "",
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    );
    await installFileGone(pairing.id);
    opening.refused = true;
    await expect(core.setUpAgent({ client: "claude-desktop", folderIds })).rejects.toThrow(
      /No app opens it/,
    );
    expect((await core.getAgents()).shimsOutOfDate).toEqual([pairing.id]);

    opening.refused = false;
    await core.openAgentInstallAgain(pairing.id);
    const now = await core.getAgentLaunch(pairing.id);
    expect((await keyInBundle(opened.at(-1) ?? "")) === now.env[AGENT_TOKEN_ENV]).toBe(true);
    const agent = await legacyAgentClient(now);
    try {
      await agent.listTools();
    } finally {
      await agent.close();
    }
    expect((await core.getAgents()).shimsOutOfDate).toEqual([]);
  }, 60_000);

  it("Undo after a second press that gave Claude Code a new key keeps the connection, the new key and the entry just written, and puts its consent back", async () => {
    const { restarted, pairing, oldLaunch, folderIds, claudeJson } =
      await keyUnreadable("claude-code");
    const hosted = async () =>
      (await restarted.listDataFlows()).find(
        (each) =>
          each.flow.id === "hosted-agents" && each.flow.service.id === `agent:${pairing.id}`,
      )?.consent;
    await restarted.revokeConsent("hosted-agents", `agent:${pairing.id}`);
    expect(await hosted()).not.toBe("accepted");
    const again = await restarted.setUpAgent({
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    expect(again.pairing.id).toBe(pairing.id);
    expect(await hosted()).toBe("accepted");
    const renewed = await restarted.getAgentLaunch(pairing.id);
    const written = await readFile(claudeJson, "utf8");
    expect(written.includes(renewed.env[AGENT_TOKEN_ENV] ?? "-")).toBe(true);

    await restarted.undoAgentSetup(pairing.id);
    expect((await restarted.getAgents()).pairings).toMatchObject([
      { id: pairing.id, folderIds, propose: false },
    ]);
    expect(await hosted()).not.toBe("accepted");
    expect((await readFile(claudeJson, "utf8")) === written).toBe(true);
    await expect(legacyAgentClient(oldLaunch)).rejects.toThrow(/no longer connected/);
    const agent = await legacyAgentClient(renewed);
    try {
      await agent.listTools();
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("install again and a second press of Claude take turns: the install opened last holds the key that works", async () => {
    const { core, opened, folderIds, installFileGone } = await claudeComputer();
    const { pairing } = await core.setUpAgent({ client: "claude-desktop", folderIds });
    const oldLaunch = await core.getAgentLaunch(pairing.id);
    await callViaLegacyV1(
      oldLaunch.env[AGENT_SOCKET_ENV] ?? "",
      oldLaunch.env[AGENT_TOKEN_ENV] ?? "",
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      },
    );
    expect((await core.getAgents()).shimsOutOfDate).toEqual([pairing.id]);
    await installFileGone(pairing.id);

    await Promise.all([
      core.setUpAgent({ client: "claude-desktop", folderIds }),
      core.openAgentInstallAgain(pairing.id),
    ]);
    const now = await core.getAgentLaunch(pairing.id);
    expect(opened).toHaveLength(3);
    expect((await keyInBundle(opened.at(-1) ?? "")) === now.env[AGENT_TOKEN_ENV]).toBe(true);
    await expect(legacyAgentClient(oldLaunch)).rejects.toThrow(/no longer connected/);
    const agent = await legacyAgentClient(now);
    try {
      await agent.listTools();
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("signs only the matching keyId, and the app refuses forged, reflected, and replayed line 3 proofs", async () => {
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "ok" })));
    await core.setAgentsEnabled(true);
    await core.connectAgent({ name: "Agent A" });
    const { launch: launchB } = await core.connectAgent({ name: "Agent B" });
    await core.connectAgent({ name: "Agent C" });

    const tokenB = launchB.env[AGENT_TOKEN_ENV] ?? "";
    const socketPath = launchB.env[AGENT_SOCKET_ENV] ?? "";
    const keyIdB = createHash("sha256").update(keyIdInput(tokenB)).digest("hex").slice(0, 16);

    const openRawHandshake = async (shimNonce: string, keyId: string) => {
      const sock = createConnection(socketPath);
      await new Promise<void>((done, fail) => {
        sock.once("connect", () => done());
        sock.once("error", fail);
      });
      sock.setEncoding("utf8");
      let buf = "";
      const line2 = await new Promise<string>((resolve, reject) => {
        const onData = (chunk: string) => {
          buf += chunk;
          const nl = buf.indexOf("\n");
          if (nl !== -1) {
            sock.off("data", onData);
            resolve(buf.slice(0, nl));
          }
        };
        sock.on("data", onData);
        sock.once("error", reject);
        sock.once("close", () => reject(new Error("Closed before line 2")));
        sock.write(challengeLine(shimNonce, keyId));
      });
      return { sock, reply: parseServerChallenge(line2) };
    };

    const expectRejectedAfterProof = async (sock: Socket, proofHex: string) => {
      let received = "";
      sock.on("data", (chunk: string) => {
        received += chunk;
      });
      const closed = new Promise<void>((resolve) => sock.once("close", () => resolve()));
      sock.write(clientProofLine(proofHex));
      sock.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "attacker", version: "0.0.0" },
          },
        })}\n`,
      );
      await closed;
      expect(received).toBe("");
    };

    // 1. App signs ONLY the matching pairing (proofs.length === 1 even with 3 pairings) and rejects forged line 3.
    const forged = await openRawHandshake("forged_shim_nonce_1234567890", keyIdB);
    expect(forged.reply?.kind).toBe("challenge");
    if (forged.reply?.kind !== "challenge") throw new Error("Expected challenge");
    expect(forged.reply.proofs).toHaveLength(1);
    await expectRejectedAfterProof(forged.sock, "0".repeat(64));

    // 2. Reflecting the app's own server proof back as line 3 is rejected (domain separation).
    const reflected = await openRawHandshake("reflected_shim_nonce_12345678", keyIdB);
    if (reflected.reply?.kind !== "challenge") throw new Error("Expected challenge");
    expect(reflected.reply.proofs).toHaveLength(1);
    await expectRejectedAfterProof(reflected.sock, reflected.reply.proofs[0] ?? "");

    // 3. Replaying a valid client proof from an earlier session is rejected (fresh appNonce).
    const reusedShimNonce = "replayed_shim_nonce_123456789";
    const first = await openRawHandshake(reusedShimNonce, keyIdB);
    if (first.reply?.kind !== "challenge") throw new Error("Expected challenge");
    const validProofFromFirst = createHmac("sha256", tokenB)
      .update(clientProofInput(first.reply.nonce, reusedShimNonce))
      .digest("hex");
    first.sock.destroy();

    const second = await openRawHandshake(reusedShimNonce, keyIdB);
    if (second.reply?.kind !== "challenge") throw new Error("Expected challenge");
    expect(second.reply.nonce).not.toBe(first.reply.nonce);
    await expectRejectedAfterProof(second.sock, validProofFromFirst);

    // 4. Unknown keyId gets { incarnamind: 2, unknown: true } and closes immediately.
    const unknownKeyId = createHash("sha256")
      .update(keyIdInput("im_unknown_pairing_key"))
      .digest("hex")
      .slice(0, 16);
    const unknown = await openRawHandshake("unknown_shim_nonce_123456789", unknownKeyId);
    expect(unknown.reply).toEqual({ kind: "unknown" });
    unknown.sock.destroy();
  }, 60_000);

  it("refuses an oversized server challenge and times out if a peer never answers (~5s)", async () => {
    const shimPath = await buildAgentShim();
    const token = "im_secret_timeout_and_size_token";

    // Oversized line 2 (> 16 KB) rejected immediately with 0 key bytes sent.
    const oversizedEndpoint = isUnix
      ? join(await shortUnixTempDir(), "oversized.sock")
      : `\\\\.\\pipe\\incarnamind-oversized-${randomBytes(8).toString("hex")}`;
    const oversizedDecoy = await startDecoyServer(oversizedEndpoint, {
      mode: 0o600,
      onLine: (_line, socket) => {
        socket.write(`${"x".repeat(AGENT_HANDSHAKE_MAX_BYTES + 256)}\n`);
      },
    });
    try {
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: oversizedEndpoint,
        [AGENT_TOKEN_ENV]: token,
      });
      expect(oversizedDecoy.received).not.toContain(token);
      expect(oversizedDecoy.received).not.toContain('"proof"');
      expect((result.reply?.error as { message?: string } | undefined)?.message ?? "").toContain(
        "Couldn't verify IncarnaMind",
      );
      expect(result.stderr).toContain("challenge exceeded size limit");
      expect(result.stderr).not.toContain(token);
    } finally {
      await oversizedDecoy.close();
    }

    // Silent peer that never responds: shim gives up at its 5 s handshake timeout instead of hanging.
    const shimSource = await readFile(
      new URL("../../src/main/agentShim.ts", import.meta.url),
      "utf8",
    );
    const handshakeTimeoutMs = Number(
      /const\s+HANDSHAKE_TIMEOUT_MS\s*=\s*([\d_]+)/.exec(shimSource)?.[1]?.replaceAll("_", "") ?? 0,
    );
    expect(handshakeTimeoutMs).toBeGreaterThanOrEqual(4_500);
    expect(handshakeTimeoutMs).toBeLessThanOrEqual(5_000);

    const silentEndpoint = isUnix
      ? join(await shortUnixTempDir(), "silent.sock")
      : `\\\\.\\pipe\\incarnamind-silent-${randomBytes(8).toString("hex")}`;
    const silentDecoy = await startDecoyServer(silentEndpoint, { mode: 0o600 });
    try {
      const started = Date.now();
      const result = await probeBuiltShim(shimPath, {
        [AGENT_SOCKET_ENV]: silentEndpoint,
        [AGENT_TOKEN_ENV]: token,
      });
      const elapsedMs = Date.now() - started;
      expect(elapsedMs).toBeGreaterThanOrEqual(4_500);
      expect(silentDecoy.received).not.toContain(token);
      expect(silentDecoy.received).not.toContain('"proof"');
      expect((result.reply?.error as { message?: string } | undefined)?.message ?? "").toContain(
        "Couldn't verify IncarnaMind",
      );
      expect(result.stderr).toContain("handshake timed out");
      expect(result.stderr).not.toContain(token);
    } finally {
      await silentDecoy.close();
    }
  }, 60_000);

  describe("Unix fallback paths, directory walk, and migration", () => {
    it.skipIf(!isUnix)(
      "prefers a private 0700 $XDG_RUNTIME_DIR over im-<uid>, and skips an unprivate runtime dir",
      async () => {
        const root = await shortUnixTempDir();
        const privateRuntime = join(root, "xdg-p");
        const openRuntime = join(root, "xdg-o");
        await mkdir(privateRuntime, { mode: 0o700 });
        await chmod(privateRuntime, 0o700);
        await mkdir(openRuntime, { mode: 0o755 });
        await chmod(openRuntime, 0o755);

        const longData = join(root, "a".repeat(95));
        const uid = process.getuid?.();

        const fromPrivate = agentSocketPath(longData, "linux", {
          runtimeDir: privateRuntime,
          tempDir: "/tmp",
          uid,
        });
        expect(dirname(fromPrivate)).toBe(privateRuntime);

        const fromOpen = agentSocketPath(longData, "linux", {
          runtimeDir: openRuntime,
          tempDir: "/tmp",
          uid,
        });
        expect(fromOpen).toMatch(new RegExp(`^/tmp/im-${uid}/incarnamind-[0-9a-f]{16}\\.sock$`));
      },
    );

    it.skipIf(!isUnix)(
      "accepts a group-writable (0775) parent directory and a user-owned symlinked data folder",
      async () => {
        const root = await shortUnixTempDir();
        const groupWritableParent = join(root, "cfg");
        await mkdir(groupWritableParent, { mode: 0o775 });
        await chmod(groupWritableParent, 0o775);

        const realData = join(groupWritableParent, "real");
        await mkdir(realData, { mode: 0o755 });
        const linkedData = join(groupWritableParent, "link");
        await symlink(realData, linkedData);

        const socketPath = join(linkedData, "agents.sock");
        const core = startCore(linkedData, {
          agents: {
            socketPath,
            launcher: { command: process.execPath, args: [await buildAgentShim()] },
            version: "0.0.0-test",
          },
        });
        await core.setAgentsEnabled(true);
        const { launch } = await core.connectAgent({ name: "Claude Code" });

        const client = await legacyAgentClient(launch);
        try {
          const listed = await client.listTools();
          expect(listed.tools.length).toBeGreaterThan(0);
        } finally {
          await client.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "creates a 0700 per-user directory and 0600 socket, and refuses symlink/file hijack naming the folder",
      async () => {
        const uid = process.getuid?.();
        expect(uid).toBeDefined();
        const root = await shortUnixTempDir();
        const goodPath = join(root, `im-${uid}`, "incarnamind-0123456789abcdef.sock");
        const listener = await listenForAgents(goodPath, () => undefined);
        try {
          const dirStat = await lstat(dirname(goodPath));
          const sockStat = await lstat(goodPath);
          expect(dirStat.mode & 0o777).toBe(0o700);
          expect(sockStat.mode & 0o777).toBe(0o600);
        } finally {
          await listener.close();
        }

        // Pre-created symlink where im-<uid> should be: rejected with folder path and no "Restart".
        const symlinkRoot = await shortUnixTempDir();
        const hijackTarget = await shortUnixTempDir();
        const symlinkDir = join(symlinkRoot, `im-${uid}`);
        await symlink(hijackTarget, symlinkDir);
        const hijackedPath = join(symlinkDir, "incarnamind-0123456789abcdef.sock");

        const core = startCore(await createTempDataFolder(), {
          agents: {
            socketPath: hijackedPath,
            launcher: { command: process.execPath, args: [await buildAgentShim()] },
            version: "0.0.0-test",
          },
        });
        let caught: unknown = null;
        try {
          await core.setAgentsEnabled(true);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        const message = (caught as Error).message;
        expect(message).toContain(symlinkDir);
        expect(message).not.toMatch(/restart/i);

        // Pre-created regular file where im-<uid> should be: also rejected.
        const fileRoot = await shortUnixTempDir();
        const blocker = join(fileRoot, `im-${uid}`);
        await writeFile(blocker, "occupied");
        await expect(
          listenForAgents(join(blocker, "incarnamind-0123456789abcdef.sock"), () => undefined),
        ).rejects.toMatchObject({ reason: "untrusted", path: blocker });
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "checks migrated per-user paths before a legacy flat fallback path so a flat decoy cannot shadow the app",
      async () => {
        const uid = process.getuid?.();
        const root = await shortUnixTempDir();
        const socketName = "incarnamind-0123456789abcdef.sock";
        const legacyFlatPath = join(root, socketName);
        const migratedPath = join(root, `im-${uid}`, socketName);

        // Start a decoy on the legacy flat path AND the real app on the migrated im-<uid> path.
        const decoy = await startDecoyServer(legacyFlatPath, { mode: 0o600 });
        const core = startCore(await createTempDataFolder(), {
          agents: {
            socketPath: migratedPath,
            launcher: { command: process.execPath, args: [await buildAgentShim()] },
            version: "0.0.0-test",
          },
        });
        try {
          await core.setAgentsEnabled(true);
          const { launch } = await core.connectAgent({ name: "Claude Code" });
          // Old client config still points at the flat path.
          const legacyLaunch = {
            ...launch,
            env: { ...launch.env, [AGENT_SOCKET_ENV]: legacyFlatPath },
          };

          const client = await legacyAgentClient(legacyLaunch);
          try {
            const listed = await client.listTools();
            expect(listed.tools.length).toBeGreaterThan(0);
          } finally {
            await client.close();
          }
          expect(decoy.connections).toBe(0);
          expect(decoy.received).toBe("");
        } finally {
          await decoy.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "preserves error cause and refuses another account's socket or world-writable non-sticky parent",
      async () => {
        const uid = process.getuid?.() ?? 1000;
        const otherUid = uid + 1;
        const root = await createTempDataFolder();
        const socketPath = join(root, "agents.sock");
        const underlying = Object.assign(new Error("permission denied"), { code: "EACCES" });

        let causeErr: unknown = null;
        try {
          await listenForAgents(socketPath, () => undefined, {
            unix: {
              uid,
              lstat: async () => {
                throw underlying;
              },
            },
          });
        } catch (error) {
          causeErr = error;
        }
        expect(causeErr).toBeInstanceOf(AgentEndpointError);
        expect((causeErr as AgentEndpointError).cause).toBe(underlying);

        await expect(
          listenForAgents(socketPath, () => undefined, {
            unix: {
              uid,
              lstat: async (target) => {
                if (target === socketPath) {
                  return {
                    isDirectory: () => false,
                    isSocket: () => true,
                    isSymbolicLink: () => false,
                    uid: otherUid,
                    gid: otherUid,
                    mode: 0o140600,
                  };
                }
                return {
                  isDirectory: () => true,
                  isSocket: () => false,
                  isSymbolicLink: () => false,
                  uid: target === root ? uid : 0,
                  gid: 0,
                  mode: target === root ? 0o40700 : 0o40755,
                };
              },
              realpath: async (target) => target,
            },
          }),
        ).rejects.toMatchObject({ reason: "untrusted" });

        await expect(
          listenForAgents(socketPath, () => undefined, {
            unix: {
              uid,
              lstat: async () => ({
                isDirectory: () => true,
                isSocket: () => false,
                isSymbolicLink: () => false,
                uid: 0,
                gid: 0,
                mode: 0o40777,
              }),
              realpath: async (target) => target,
            },
          }),
        ).rejects.toMatchObject({ reason: "untrusted" });
      },
    );
  });

  describe("Windows named pipe listener handling", () => {
    it("binds named pipes directly without spawning helpers and maps occupied/invalid errors", async () => {
      const pipePath = "\\\\.\\pipe\\incarnamind-agents-0123456789abcdef";
      const servers: FakePipeServer[] = [];
      const listener = await listenForAgents(pipePath, () => undefined, {
        createServer: vi.fn((onSocket) => {
          const srv = new FakePipeServer(onSocket as (socket: Socket) => void, (instance) =>
            instance.emit("listening"),
          );
          servers.push(srv);
          return srv as unknown as Server;
        }) as unknown as typeof createServer,
      });
      expect(listener.path).toBe(pipePath);
      await listener.close();
      expect(servers[0]?.closed).toBe(true);

      const busyErr = Object.assign(new Error("in use"), { code: "EADDRINUSE" });
      let occupied: unknown = null;
      try {
        await listenForAgents(pipePath, () => undefined, {
          createServer: vi.fn(
            (onSocket) =>
              new FakePipeServer(onSocket as (socket: Socket) => void, (srv) =>
                srv.emit("error", busyErr),
              ) as unknown as Server,
          ) as unknown as typeof createServer,
        });
      } catch (error) {
        occupied = error;
      }
      expect(occupied).toBeInstanceOf(AgentEndpointError);
      expect((occupied as AgentEndpointError).reason).toBe("occupied");
      expect((occupied as AgentEndpointError).cause).toBe(busyErr);

      await expect(
        listenForAgents("\\\\.\\pipe\\bad name with spaces", () => undefined),
      ).rejects.toMatchObject({ reason: "untrusted" });
    });

    it("provides EN and ZH socket error messages naming the endpoint with no Restart advice and not calling a pipe a folder", () => {
      for (const language of ["en", "zh-CN"] as const) {
        const untrusted = translate(language, "error.agent.socketUntrusted", {
          path: "/tmp/im-1000",
        });
        const unavailable = translate(language, "error.agent.socketUnavailable", {
          path: "\\\\.\\pipe\\incarnamind-agents-0123456789abcdef",
        });
        expect(untrusted).toContain("/tmp/im-1000");
        expect(unavailable).toContain("\\\\.\\pipe\\incarnamind-agents-0123456789abcdef");
        expect(untrusted).not.toMatch(/restart|重启/i);
        expect(unavailable).not.toMatch(/restart|重启|folder|文件夹/i);
      }
    });

    it.skipIf(process.platform === "win32")(
      "stops listening and unlinks the socket synchronously when aborted before or during chmod (#1741)",
      async () => {
        const root = await createTempDataFolder();
        const beforePath = join(root, "before.sock");
        const beforeAbort = new AbortController();
        const beforeListen = listenForAgents(beforePath, () => undefined, {
          signal: beforeAbort.signal,
          unix: {
            lstat: async (target) => {
              beforeAbort.abort();
              return lstat(target);
            },
          },
        });
        await expect(beforeListen).rejects.toMatchObject({ name: "AbortError" });
        expect(existsSync(beforePath)).toBe(false);

        const duringPath = join(root, "during.sock");
        const duringAbort = new AbortController();
        let releaseChmod: () => void = () => undefined;
        let inChmod: () => void = () => undefined;
        const reachedChmod = new Promise<void>((resolve) => {
          inChmod = resolve;
        });
        const holdChmod = new Promise<void>((resolve) => {
          releaseChmod = resolve;
        });
        const duringListen = listenForAgents(duringPath, () => undefined, {
          signal: duringAbort.signal,
          unix: {
            chmod: async (target, mode) => {
              inChmod();
              await holdChmod;
              return chmod(target, mode);
            },
          },
        });
        await reachedChmod;
        expect(existsSync(duringPath)).toBe(true);
        duringAbort.abort();
        // Socket is closed and unlinked synchronously on abort so an immediate restart never collides.
        expect(existsSync(duringPath)).toBe(false);
        releaseChmod();
        await expect(duringListen).rejects.toMatchObject({ name: "AbortError" });
      },
    );

    it("waits for a pending listen() to emit and finish closing when aborted before listening (#1741)", async () => {
      const pipePath = "\\\\.\\pipe\\incarnamind-agents-fedcba9876543210";
      const controller = new AbortController();
      const state: {
        emitListening: (() => void) | null;
        finishClose: (() => void) | null;
        server: FakePipeServer | null;
      } = {
        emitListening: null,
        finishClose: null,
        server: null,
      };
      let settled = false;

      const listening = listenForAgents(pipePath, () => undefined, {
        signal: controller.signal,
        createServer: ((onSocket: (socket: Socket) => void) => {
          const srv = new FakePipeServer(onSocket, () => undefined);
          srv.listen = () => {
            queueMicrotask(() => {
              state.emitListening = () => {
                srv.listening = true;
                srv.emit("listening");
              };
            });
            return srv;
          };
          srv.close = (callback?: () => void) => {
            srv.listening = false;
            srv.closed = true;
            state.finishClose = () => callback?.();
            return srv;
          };
          state.server = srv;
          return srv as unknown as Server;
        }) as unknown as typeof createServer,
      }).finally(() => {
        settled = true;
      });

      await vi.waitFor(() => expect(state.emitListening).not.toBeNull());
      controller.abort();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(state.server?.closed).toBe(false);

      state.emitListening?.();
      await vi.waitFor(() => expect(state.finishClose).not.toBeNull());
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(state.server?.closed).toBe(true);

      state.finishClose?.();
      await expect(listening).rejects.toMatchObject({ name: "AbortError" });
    });
  });

  describe("agent shim startup and restart retries (#1741)", () => {
    it("retries when the app starts shortly after the outside agent connects", async () => {
      const dataDir = await createTempDataFolder();
      const keychain = createMemoryKeychain();
      const adapter = await agentsAdapter(dataDir);
      const socketPath = agentSocketPath(dataDir);

      const first = startCore(dataDir, { keychain, agents: adapter });
      await first.setAgentsEnabled(true);
      const { launch } = await first.connectAgent({ name: "Claude Code" });
      first.close();
      await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);

      const connecting = legacyAgentClient(launch);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const reopened = startCore(dataDir, { keychain, agents: adapter });
      const client = await connecting;
      try {
        const listed = await client.listTools();
        expect(listed.tools.some((tool) => tool.name === "search")).toBe(true);
      } finally {
        await client.close();
        reopened.close();
      }
    }, 60_000);

    it.skipIf(!isUnix)(
      "retries past a stale 0600 Unix socket (ECONNREFUSED) until the restarted app rebinds it",
      async () => {
        const dataDir = await createTempDataFolder();
        const keychain = createMemoryKeychain();
        const adapter = await agentsAdapter(dataDir);
        const socketPath = agentSocketPath(dataDir);

        const first = startCore(dataDir, { keychain, agents: adapter });
        await first.setAgentsEnabled(true);
        const { launch } = await first.connectAgent({ name: "Claude Code" });
        first.close();
        await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);

        // Bind a 0600 Unix socket in a child process and exit without server.close() so it stays on disk stale.
        const stale = spawnSync(
          process.execPath,
          [
            "-e",
            `const net = require("node:net"), fs = require("node:fs"); const s = net.createServer(); s.listen(process.argv[1], () => { fs.chmodSync(process.argv[1], 0o600); process.exit(0); });`,
            socketPath,
          ],
          { encoding: "utf8" },
        );
        expect(stale.status).toBe(0);
        expect(existsSync(socketPath)).toBe(true);

        const connecting = legacyAgentClient(launch);
        await new Promise((resolve) => setTimeout(resolve, 150));
        const reopened = startCore(dataDir, { keychain, agents: adapter });
        const client = await connecting;
        try {
          const listed = await client.listTools();
          expect(listed.tools.some((tool) => tool.name === "search")).toBe(true);
        } finally {
          await client.close();
          reopened.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "retries past a pre-chmod connection destroy under umask 077 until the socket is ready",
      async () => {
        const shimPath = await buildAgentShim();
        const token = "im_secret_umask077_token_never_leaked";
        const sockPath = join(await shortUnixTempDir(), "umask077.sock");
        let reachedChmod: () => void = () => undefined;
        let releaseChmod: () => void = () => undefined;
        const atChmod = new Promise<void>((resolve) => {
          reachedChmod = resolve;
        });
        const holdChmod = new Promise<void>((resolve) => {
          releaseChmod = resolve;
        });

        const prevUmask = process.umask(0o077);
        let listener: Awaited<ReturnType<typeof listenForAgents>> | null = null;
        try {
          const listening = listenForAgents(
            sockPath,
            (socket) => {
              let buf = "";
              let stage = 0;
              let appNonce = "";
              let shimNonce = "";
              socket.setEncoding("utf8");
              socket.on("data", (chunk: string) => {
                buf += chunk;
                for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
                  const line = buf.slice(0, nl);
                  buf = buf.slice(nl + 1);
                  const msg = JSON.parse(line) as { id?: number; nonce?: string };
                  if (stage === 0) {
                    shimNonce = msg.nonce ?? "";
                    appNonce = randomBytes(32).toString("base64url");
                    const proof = createHmac("sha256", token)
                      .update(serverProofInput(shimNonce, appNonce))
                      .digest("hex");
                    socket.write(serverChallengeLine(appNonce, [proof]));
                    stage = 1;
                  } else if (stage === 1) {
                    stage = 2;
                  } else {
                    socket.write(
                      `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })}\n`,
                    );
                  }
                }
              });
            },
            {
              unix: {
                chmod: async (target, mode) => {
                  reachedChmod();
                  await holdChmod;
                  return chmod(target, mode);
                },
              },
            },
          );
          await atChmod;
          process.umask(prevUmask);
          expect((await lstat(sockPath)).mode & 0o077).toBe(0);

          const probing = probeBuiltShim(shimPath, {
            [AGENT_SOCKET_ENV]: sockPath,
            [AGENT_TOKEN_ENV]: token,
          });
          await new Promise((resolve) => setTimeout(resolve, 100));
          releaseChmod();
          listener = await listening;
          const res = await probing;
          expect(res.reply).toEqual({ jsonrpc: "2.0", id: 1, result: { ok: true } });
        } finally {
          process.umask(prevUmask);
          await listener?.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "refuses a same-account socket that stays 0644 with zero connections and zero key bytes sent",
      async () => {
        const shimPath = await buildAgentShim();
        const token = "im_secret_open_perm_token_never_leaked";
        const openEndpoint = join(await shortUnixTempDir(), "open-perm.sock");
        const openDecoy = await startDecoyServer(openEndpoint, { mode: 0o644 });
        try {
          const res = await probeBuiltShim(shimPath, {
            [AGENT_SOCKET_ENV]: openEndpoint,
            [AGENT_TOKEN_ENV]: token,
          });
          expect(openDecoy.connections).toBe(0);
          expect(openDecoy.received).toBe("");
          expect((res.reply?.error as { message?: string } | undefined)?.message ?? "").toContain(
            "Couldn't verify IncarnaMind",
          );
          expect(res.stderr).toContain("socket permissions too open");
          expect(res.stderr).not.toContain(token);
        } finally {
          await openDecoy.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "waits without connecting while our own socket is mid-chmod, then connects once 0600",
      async () => {
        const shimPath = await buildAgentShim();
        const token = "im_secret_mid_chmod_token_never_leaked";
        const midChmodEndpoint = join(await shortUnixTempDir(), "mid-chmod.sock");
        const midChmodServer = await startDecoyServer(midChmodEndpoint, {
          mode: 0o755,
          onLine: (_line, socket) => {
            socket.end(serverUnknownPairingLine());
          },
        });
        try {
          const probing = probeBuiltShim(shimPath, {
            [AGENT_SOCKET_ENV]: midChmodEndpoint,
            [AGENT_TOKEN_ENV]: token,
          });
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(midChmodServer.connections).toBe(0);
          await chmod(midChmodEndpoint, 0o600);
          const res = await probing;
          expect(midChmodServer.connections).toBe(1);
          expect((res.reply?.error as { message?: string } | undefined)?.message ?? "").toMatch(
            /no longer connected/,
          );
        } finally {
          await midChmodServer.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "refuses a non-socket file at the endpoint immediately without retrying",
      async () => {
        const shimPath = await buildAgentShim();
        const token = "im_secret_non_socket_token_never_leaked";
        const regularFile = join(await shortUnixTempDir(), "not-a-socket.sock");
        await writeFile(regularFile, "not a socket");
        const nonSocketRes = await probeBuiltShim(shimPath, {
          [AGENT_SOCKET_ENV]: regularFile,
          [AGENT_TOKEN_ENV]: token,
        });
        expect(
          (nonSocketRes.reply?.error as { message?: string } | undefined)?.message ?? "",
        ).toContain("Couldn't verify IncarnaMind");
        expect(nonSocketRes.stderr).toContain("endpoint is not a socket");
        expect(nonSocketRes.stderr.trim().split("\n")).toHaveLength(1);
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "stops retrying at once and connects nowhere if a retry finds an untrusted endpoint",
      async () => {
        const shimPath = await buildAgentShim();
        const token = "im_secret_late_untrusted_token_never_leaked";
        const root = await shortUnixTempDir();
        await chmod(root, 0o755);
        const untrustedDir = join(root, "open-dir");
        const untrustedSock = join(untrustedDir, "agents.sock");
        const probing = probeBuiltShim(shimPath, {
          [AGENT_SOCKET_ENV]: untrustedSock,
          [AGENT_TOKEN_ENV]: token,
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
        await mkdir(untrustedDir, { mode: 0o777 });
        await chmod(untrustedDir, 0o777);
        const decoy = await startDecoyServer(untrustedSock, { mode: 0o600 });
        try {
          const res = await probing;
          expect(decoy.connections).toBe(0);
          expect(decoy.received).toBe("");
          expect((res.reply?.error as { message?: string } | undefined)?.message ?? "").toContain(
            "Couldn't verify IncarnaMind",
          );
          expect(res.stderr).toContain("folder chain failed verification");
          expect(res.stderr.trim().split("\n")).toHaveLength(1);
          expect(res.stderr).not.toContain(token);
        } finally {
          await decoy.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "delivers a first line written before final lstat finishes even when onConnection attaches after setImmediate",
      async () => {
        const queuedPath = join(await shortUnixTempDir(), "queued.sock");
        let reachedBoundLstat: () => void = () => undefined;
        let releaseBoundLstat: () => void = () => undefined;
        const atBoundLstat = new Promise<void>((resolve) => {
          reachedBoundLstat = resolve;
        });
        const holdBoundLstat = new Promise<void>((resolve) => {
          releaseBoundLstat = resolve;
        });
        let chmodDone = false;
        let servedCount = 0;
        const queuedListenerPromise = listenForAgents(
          queuedPath,
          (socket) => {
            servedCount += 1;
            setImmediate(() => {
              let buf = "";
              socket.setEncoding("utf8");
              socket.on("data", (chunk: string) => {
                buf += chunk;
                const nl = buf.indexOf("\n");
                if (nl !== -1) socket.end(`ACK:${buf.slice(0, nl)}\n`);
              });
            });
          },
          {
            unix: {
              chmod: async (target, mode) => {
                await chmod(target, mode);
                chmodDone = true;
              },
              lstat: async (target) => {
                if (chmodDone && target === queuedPath) {
                  reachedBoundLstat();
                  await holdBoundLstat;
                }
                return lstat(target);
              },
            },
          },
        );
        await atBoundLstat;
        const clientSock = createConnection(queuedPath);
        await new Promise<void>((resolve, reject) => {
          clientSock.once("connect", () => resolve());
          clientSock.once("error", reject);
        });
        clientSock.write("first-line-before-ready\n");
        let received = "";
        clientSock.setEncoding("utf8");
        const clientDone = new Promise<void>((resolve, reject) => {
          clientSock.on("data", (chunk: string) => {
            received += chunk;
          });
          clientSock.once("end", () => resolve());
          clientSock.once("error", reject);
        });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(servedCount).toBe(0);
        releaseBoundLstat();
        const queuedListener = await queuedListenerPromise;
        try {
          await clientDone;
          expect(servedCount).toBe(1);
          expect(received).toBe("ACK:first-line-before-ready\n");
        } finally {
          clientSock.destroy();
          await queuedListener.close();
        }
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "destroys every connection held during final lstat when lstat rejects",
      async () => {
        const rejectedPath = join(await shortUnixTempDir(), "rejected.sock");
        let reachedRejectLstat: () => void = () => undefined;
        let releaseRejectLstat: () => void = () => undefined;
        const atRejectLstat = new Promise<void>((resolve) => {
          reachedRejectLstat = resolve;
        });
        const holdRejectLstat = new Promise<void>((resolve) => {
          releaseRejectLstat = resolve;
        });
        let rejectChmodDone = false;
        let rejectedServed = 0;
        const rejectedListenerPromise = listenForAgents(
          rejectedPath,
          () => {
            rejectedServed += 1;
          },
          {
            unix: {
              chmod: async (target, mode) => {
                await chmod(target, mode);
                rejectChmodDone = true;
              },
              lstat: async (target) => {
                if (rejectChmodDone && target === rejectedPath) {
                  reachedRejectLstat();
                  await holdRejectLstat;
                  return {
                    isDirectory: () => false,
                    isSocket: () => true,
                    isSymbolicLink: () => false,
                    uid: process.getuid?.() ?? 0,
                    gid: 0,
                    mode: 0o140644,
                  };
                }
                return lstat(target);
              },
            },
          },
        );
        await atRejectLstat;
        const doomedSock = createConnection(rejectedPath);
        await new Promise<void>((resolve, reject) => {
          doomedSock.once("connect", () => resolve());
          doomedSock.once("error", reject);
        });
        const doomedClosed = new Promise<void>((resolve) => {
          doomedSock.once("close", () => resolve());
          doomedSock.on("error", () => undefined);
        });
        releaseRejectLstat();
        await expect(rejectedListenerPromise).rejects.toMatchObject({ reason: "untrusted" });
        await doomedClosed;
        expect(rejectedServed).toBe(0);
      },
      60_000,
    );

    it.skipIf(!isUnix)(
      "destroys every connection held during final lstat when aborted",
      async () => {
        const abortedPath = join(await shortUnixTempDir(), "aborted-lstat.sock");
        const controller = new AbortController();
        let reachedLstat: () => void = () => undefined;
        let releaseLstat: () => void = () => undefined;
        const atLstat = new Promise<void>((resolve) => {
          reachedLstat = resolve;
        });
        const holdLstat = new Promise<void>((resolve) => {
          releaseLstat = resolve;
        });
        let chmodDone = false;
        let servedCount = 0;
        const listenerPromise = listenForAgents(
          abortedPath,
          () => {
            servedCount += 1;
          },
          {
            signal: controller.signal,
            unix: {
              chmod: async (target, mode) => {
                await chmod(target, mode);
                chmodDone = true;
              },
              lstat: async (target) => {
                if (chmodDone && target === abortedPath) {
                  reachedLstat();
                  await holdLstat;
                }
                return lstat(target);
              },
            },
          },
        );
        await atLstat;
        const first = createConnection(abortedPath);
        const second = createConnection(abortedPath);
        await Promise.all(
          [first, second].map(
            (sock) =>
              new Promise<void>((resolve, reject) => {
                sock.once("connect", () => resolve());
                sock.once("error", reject);
              }),
          ),
        );
        const closedAll = Promise.all(
          [first, second].map(
            (sock) =>
              new Promise<void>((resolve) => {
                sock.once("close", () => resolve());
                sock.on("error", () => undefined);
              }),
          ),
        );
        controller.abort();
        expect(existsSync(abortedPath)).toBe(false);
        await closedAll;
        releaseLstat();
        await expect(listenerPromise).rejects.toMatchObject({ name: "AbortError" });
        expect(servedCount).toBe(0);
      },
      60_000,
    );

    it("bounds the whole startup wait when the app stays closed and answers requests sent meanwhile", async () => {
      const shimSource = await readFile(
        new URL("../../src/main/agentShim.ts", import.meta.url),
        "utf8",
      );
      const retryBlock = /const\s+CONNECT_RETRY_MS\s*=\s*\[([^\]]+)\]/.exec(shimSource)?.[1];
      const retryDelays = (retryBlock?.match(/\d+/g) ?? []).map(Number);
      const retrySum = retryDelays.reduce((total, value) => total + value, 0);
      expect(retrySum).toBeGreaterThanOrEqual(500);
      expect(retrySum).toBeLessThanOrEqual(2_500);

      const shimPath = await buildAgentShim();
      const token = "im_secret_closed_wait_token_never_leaked";
      const missingEndpoint = isUnix
        ? join(await shortUnixTempDir(), "never-opens.sock")
        : `\\\\.\\pipe\\incarnamind-never-${randomBytes(8).toString("hex")}`;

      const startedAt = Date.now();
      const child = spawn(process.execPath, [shimPath], {
        env: {
          ...process.env,
          [AGENT_SOCKET_ENV]: missingEndpoint,
          [AGENT_TOKEN_ENV]: token,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
      );
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
      );
      const replies = await new Promise<Array<Record<string, unknown>>>((resolve) => {
        const check = () => {
          const lines = stdout.split("\n").filter(Boolean);
          if (lines.length >= 2) {
            child.stdout.off("data", check);
            resolve(lines.slice(0, 2).map((line) => JSON.parse(line) as Record<string, unknown>));
          }
        };
        child.stdout.on("data", check);
        child.once("close", () =>
          resolve(
            stdout
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as Record<string, unknown>),
          ),
        );
        check();
      });
      child.stdin.end();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once("close", () => resolve());
      });
      const elapsedMs = Date.now() - startedAt;

      expect(elapsedMs).toBeGreaterThanOrEqual(1_400);
      expect(replies).toHaveLength(2);
      expect(replies.map((each) => each.id)).toEqual([1, 2]);
      for (const reply of replies) {
        expect((reply.error as { message?: string } | undefined)?.message ?? "").toContain(
          "IncarnaMind isn't open",
        );
      }

      if (isUnix) {
        // Transitioning across retryable states (ENOENT -> 0644 -> 0-byte close) shares one bounded budget.
        const sharedEndpoint = join(await shortUnixTempDir(), "shared-budget.sock");
        const probing = probeBuiltShim(shimPath, {
          [AGENT_SOCKET_ENV]: sharedEndpoint,
          [AGENT_TOKEN_ENV]: token,
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        const decoy = await startDecoyServer(sharedEndpoint, {
          mode: 0o644,
          onLine: (_line, socket) => socket.end(),
        });
        try {
          await new Promise((resolve) => setTimeout(resolve, 150));
          await chmod(sharedEndpoint, 0o600);
          const res = await probing;
          // Total connects across all states stay within the single CONNECT_RETRY_MS budget (1 initial + N retries).
          expect(decoy.connections).toBeGreaterThanOrEqual(1);
          expect(decoy.connections).toBeLessThanOrEqual(retryDelays.length + 1);
          expect(decoy.received).not.toContain(token);
          expect(decoy.received).not.toContain('"proof"');
          expect((res.reply?.error as { message?: string } | undefined)?.message ?? "").toContain(
            "Couldn't verify IncarnaMind",
          );
        } finally {
          await decoy.close();
        }
      }
    }, 60_000);
  });

  describe.skipIf(!hasPasswordlessSudo)(
    "real second-account Unix isolation (Linux CI with nobody)",
    () => {
      it("blocks another account from hijacking im-<uid>, flat fallback, or connecting to our 0600 socket", async () => {
        const uid = process.getuid?.();
        expect(uid).toBeDefined();
        const shimPath = await buildAgentShim();
        const rootTmp = join("/tmp", `im-2acc-${randomBytes(6).toString("hex")}`);
        const token = "im_two_account_secret_never_leaked";
        expect(spawnSync("sudo", ["-n", "mkdir", "-m", "1777", rootTmp]).status).toBe(0);

        const spawnAsNobody = (script: string, args: string[]) =>
          spawn("sudo", ["-n", "-u", "nobody", process.execPath, "-e", script, ...args], {
            stdio: ["ignore", "pipe", "pipe"],
          });

        const children: Array<ReturnType<typeof spawn>> = [];
        try {
          // 1. nobody pre-creates im-<ourUid> with a decoy socket.
          const hijackedDir = join(rootTmp, `im-${uid}`);
          const hijackedSock = join(hijackedDir, "incarnamind-0123456789abcdef.sock");
          const decoyScript = `
            const fs = require("node:fs");
            const net = require("node:net");
            const path = require("node:path");
            const target = process.argv[1];
            const makeDir = process.argv[2] === "mkdir";
            if (makeDir) fs.mkdirSync(path.dirname(target), { mode: 0o755, recursive: true });
            const server = net.createServer((s) => {
              process.stdout.write("ACCEPTED\\n");
              s.on("data", (d) => process.stdout.write("RECEIVED:" + JSON.stringify(d.toString("utf8")) + "\\n"));
              s.end();
            });
            server.listen(target, () => {
              fs.chmodSync(target, 0o666);
              process.stdout.write("READY\\n");
            });
          `;
          let decoy1Out = "";
          const decoy1 = spawnAsNobody(decoyScript, [hijackedSock, "mkdir"]);
          children.push(decoy1);
          await new Promise<void>((resolve, reject) => {
            decoy1.stdout.on("data", (d: Buffer) => {
              decoy1Out += d.toString("utf8");
              if (decoy1Out.includes("READY")) resolve();
            });
            decoy1.once("exit", (code) => reject(new Error(`nobody decoy1 exited ${code}`)));
          });

          await expect(listenForAgents(hijackedSock, () => undefined)).rejects.toMatchObject({
            reason: "untrusted",
            path: hijackedDir,
          });
          const shimRes1 = await probeBuiltShim(shimPath, {
            [AGENT_SOCKET_ENV]: hijackedSock,
            [AGENT_TOKEN_ENV]: token,
          });
          expect(
            (shimRes1.reply?.error as { message?: string } | undefined)?.message ?? "",
          ).toContain("Couldn't verify IncarnaMind");
          expect(decoy1Out).not.toContain("ACCEPTED");
          expect(decoy1Out).not.toContain("RECEIVED:");
          expect(decoy1Out).not.toContain(token);
          decoy1.kill("SIGTERM");

          // 2. nobody binds a legacy flat socket when our app is not running.
          const flatSock = join(rootTmp, "incarnamind-fedcba9876543210.sock");
          let decoy2Out = "";
          const decoy2 = spawnAsNobody(decoyScript, [flatSock, "flat"]);
          children.push(decoy2);
          await new Promise<void>((resolve, reject) => {
            decoy2.stdout.on("data", (d: Buffer) => {
              decoy2Out += d.toString("utf8");
              if (decoy2Out.includes("READY")) resolve();
            });
            decoy2.once("exit", (code) => reject(new Error(`nobody decoy2 exited ${code}`)));
          });
          const shimRes2 = await probeBuiltShim(shimPath, {
            [AGENT_SOCKET_ENV]: flatSock,
            [AGENT_TOKEN_ENV]: token,
          });
          expect(
            (shimRes2.reply?.error as { message?: string } | undefined)?.message ?? "",
          ).toContain("Couldn't verify IncarnaMind");
          expect(decoy2Out).not.toContain("ACCEPTED");
          expect(decoy2Out).not.toContain("RECEIVED:");
          expect(decoy2Out).not.toContain(token);
          decoy2.kill("SIGTERM");

          // 3. Our own 0600 socket refuses connections from nobody with EACCES.
          const ourDir = join(rootTmp, "own");
          await mkdir(ourDir, { mode: 0o755 });
          await chmod(ourDir, 0o755);
          const ourSock = join(ourDir, "agents.sock");
          const listener = await listenForAgents(ourSock, () => undefined);
          try {
            const probe = spawnSync(
              "sudo",
              [
                "-n",
                "-u",
                "nobody",
                process.execPath,
                "-e",
                `const net = require("node:net"); const s = net.createConnection(process.argv[1]); s.on("error", (e) => { console.log(e.code); process.exit(0); }); s.on("connect", () => { console.log("CONNECTED"); process.exit(1); });`,
                ourSock,
              ],
              { encoding: "utf8" },
            );
            expect(probe.stdout.trim()).toBe("EACCES");
          } finally {
            await listener.close();
          }
        } finally {
          for (const child of children) child.kill("SIGKILL");
          spawnSync("sudo", ["-n", "rm", "-rf", rootTmp]);
          await rm(rootTmp, { recursive: true, force: true }).catch(() => undefined);
        }
      }, 60_000);
    },
  );
});
