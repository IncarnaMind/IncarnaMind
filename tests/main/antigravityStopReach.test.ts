/**
 * A warm Antigravity run whose Note leaves the program's reach, after the User's Stop or without
 * one, while the program ignores the cancel and the request to set its own mode back: ended at
 * once, not after the grace period or that wait (#4144).
 */
import { appendFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOwnAi } from "../../src/main/ownAi";
import { startAgentsCore } from "../helpers/agents";
import { replyingModel } from "../helpers/models";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("a warm Antigravity run, then out of reach (#4144)", () => {
  // protects=a Note leaving the program's reach, during the User's Stop or without one, ends an Antigravity run in a mode of its own at once, without the graceful cancel's wait or the wait to set its own mode back; fails_when=the program lives on through either wait in a Note it no longer reaches
  it.each([
    ["during the User's Stop", true],
    ["without a Stop", false],
  ])("ends the program at once when its Note leaves reach %s", async (_when, pressStop) => {
    const dir = await mkdtemp(join(tmpdir(), "incarnamind-agy-reach-"));
    tempDirs.push(dir);
    const logFile = join(dir, "events.jsonl");
    await writeFile(logFile, "");
    const cli = join(dir, "fake-agy.mjs");
    await writeFile(
      cli,
      `#!${process.execPath}
      import { spawn } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      const log = (e) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...e }) + "\\n");
      log({ event: "spawn" });
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const modes = (current) => ({ currentModeId: current, availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] });
      let stopped = false;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method) log({ event: msg.method, ...(msg.params?.modeId && { modeId: msg.params.modeId }) });
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } } } });
        } else if (msg.method === "session/new") {
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "agy-reach-1", modes: modes("plan") } });
        } else if (msg.method === "session/set_mode") {
          if (!stopped) send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reading the ferry plan." } } } });
        } else if (msg.method === "session/cancel") {
          stopped = true;
        }
      });
      `,
      { mode: 0o755 },
    );
    await chmod(cli, 0o755);
    const conversations = join(dir, "conversations");
    await mkdir(conversations, { recursive: true });
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: cli,
      conversations,
      acpScratchRoot: dir,
      stopGraceMs: 5_000,
    });
    const { core } = await startAgentsCore(replyingModel("ok"), { ownAi: runner });
    const events = async () =>
      (await readFile(logFile, "utf8"))
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as { pid: number; event: string; modeId?: string });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const mind = await core.createMind({ title: "Ferry plan", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });
      await core.chooseNoteMode(mind.id, null, "default");
      const start = await core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: null,
        words: "Sum up the ferry plan",
      });
      if (start.kind !== "started") throw new Error(start.kind);
      await expect
        .poll(async () => (await events()).some((e) => e.event === "session/prompt"), {
          timeout: 10_000,
        })
        .toBe(true);
      expect((await events()).some((e) => e.modeId === "default")).toBe(true);
      if (pressStop) {
        await core.stopInNote(start.conversationId);
        await expect
          .poll(async () => (await events()).some((e) => e.event === "session/cancel"), {
            timeout: 4_000,
          })
          .toBe(true);
      }
      const pid = (await events()).find((e) => e.event === "session/prompt")?.pid ?? 0;
      expect(alive(pid)).toBe(true);
      const elsewhere = await core.createLibraryGroup({ name: "Kept", description: "" });
      await core.moveToFolder({ mindIds: [mind.id], folderId: elsewhere.id });
      const movedAt = performance.now();
      while (alive(pid) && performance.now() - movedAt < 1_000) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      appendFileSync(logFile, "");
      expect(alive(pid), "the program outlived its Note's reach by a second").toBe(false);
    } finally {
      core.close();
      await runner.closeWarm?.();
    }
  });
});
