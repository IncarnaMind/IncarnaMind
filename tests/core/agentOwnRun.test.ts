/**
 * A Check pressed with no model set up, run on the User's own Claude Code in the background
 * (ADR-0032, #3606). The runner here stands in for the command line: it connects through the shim
 * with the launch IncarnaMind gave it, as `claude` would, and calls the Tools. The grant reaches
 * only the check's Tools, for that Note; its marks land as they do from the link route; the windows
 * hear how it ended; and a User the background can't serve keeps the link.
 */

import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { CHECK_RUN_TOOLS } from "../../src/core/agents/askedChecks";
import type { AgentLaunch, OwnAiCheckEnd } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { HOSTED_SESSION_ARG } from "../../src/shared/agentSocket";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { setMindScope } from "../../src/shared/mindScope";
import { folderScope } from "../../src/shared/searchScope";
import { agentSocketAnswers } from "../helpers/agentClients";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");
const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

/** The agent the command line would be: the Note's id from the prompt, then the check's Tools. */
async function checks(agent: Agent, request: RunRequest): Promise<RunEnd> {
  const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "spring tides range" } }),
  );
  const cite = async (quote: string) => {
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    return citations.find((each) => each.cite !== null)?.cite ?? "";
  };
  const n = (text: string) => given.sentences.find((each) => each.text === text)?.n;
  structured(
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: given.task,
        results: [
          {
            n: n(SPRING),
            verdict: "supported",
            cites: [await cite("Spring tides happen twice a month")],
          },
          {
            n: n(NEAP),
            verdict: "contradicted",
            cites: [await cite("The range of a spring tide is the largest of the month.")],
          },
        ],
      },
    }),
  );
  return { kind: "finished", reply: "" };
}

/** A command line that works until it is stopped, as a long check does. */
const untilStopped = (_agent: Agent, request: RunRequest) =>
  new Promise<RunEnd>((resolve) => {
    if (request.signal.aborted) resolve({ kind: "finished", reply: "" });
    request.signal.addEventListener("abort", () => resolve({ kind: "finished", reply: "" }), {
      once: true,
    });
  });

/**
 * A runner whose command line is `act`, or `status` without one; `installed`: whether `claude` is
 * found at all, or which of the command lines are.
 */
function runner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd> = checks,
  status: OwnAiStatus = { kind: "ready" },
  installed: boolean | readonly OwnAiClient[] = true,
) {
  const runs: RunRequest[] = [];
  const launches: AgentLaunch[] = [];
  const statuses: OwnAiClient[] = [];
  const adapter: OwnAiRunner = {
    installed: async (client) =>
      typeof installed === "boolean" ? installed : installed.includes(client),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async status(client) {
      statuses.push(client);
      return status;
    },
    async run(request) {
      runs.push(request);
      launches.push(request.server);
      // As the command line does, once the request is on its way to the model.
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs, launches, statuses };
}

/** A connection made before the background existed: no decision on it at all. */
function madeBefore(dataDir: string) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("DELETE FROM data_flow_consents WHERE flow = 'hosted-agents'");
  } finally {
    db.close();
  }
}

/** The Note's sentences the agent is given, by a Tool call on `agent`. */
async function sentencesOf(agent: Agent, mindId: string) {
  return structured<{ task: string; sentences: { n: number; text: string }[] }>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
}

/**
 * A User with no model set up, Tides in "Coast", a Note they wrote there, Claude Code and VS Code,
 * on a desktop app that reads a file an agent names by its path.
 */
async function written(ownAi?: OwnAiRunner, { codex = false }: { codex?: boolean } = {}) {
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const started = await startAgentsCore(
    checkingModel({}, []),
    { canvasFiles, ...(ownAi && { ownAi }) },
    { modelSetUp: false },
  );
  const { core } = started;
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  if (!tides) throw new Error("Tides wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.setAgentsEnabled(true);
  const claude = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const vscode = await core.connectAgent({
    name: "VS Code",
    client: "vscode",
    folderIds: [coast.id],
  });
  // Connected last, so asked first.
  const chatgpt = codex
    ? await core.connectAgent({
        name: "ChatGPT app and Codex",
        client: "codex",
        folderIds: [coast.id],
        propose: false,
      })
    : null;
  const mind = await core.createMind({ title: "Tide notes", folderId: coast.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(SPRING), note(NEAP)]);
  await client.settled();
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const ended = () =>
    expect
      .poll(() => ends.length)
      .toBeGreaterThan(0)
      .then(() => ends[0]);
  const marks = async () => {
    await client.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    return claimSpans(readMind(client), null).map((span) => [
      span.sentence.text,
      claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId: coast.id,
        scope: null,
      }).state,
    ]);
  };
  return { ...started, core, mindId: mind.id, coast, claude, vscode, chatgpt, ends, ended, marks };
}

describe("a Check run on the User's own Claude Code in the background (#3606)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=one press with no model set up checks a Note the User wrote on their Claude Code, with no app opened, its marks landing and the windows told; the run is given only the check's Tools and IncarnaMind's own instructions, the Note's text never in its prompt; fails_when=the press falls back to the link, the marks don't land, or the run is given more than the check needs
  it("checks the Note in the background, its marks landing, on a connection that may only read", async () => {
    const run = runner();
    const { core, mindId, claude, ended, marks } = await written(run.adapter);

    const started = await core.checkWithOwnAi(mindId);
    expect(started).toEqual({
      kind: "started",
      pairing: expect.objectContaining({ id: claude.pairing.id }),
    });
    expect(await ended()).toEqual({
      mindId,
      pairingId: claude.pairing.id,
      outcome: "landed",
      problem: null,
    });
    expect(await marks()).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
    ]);
    const [request] = run.runs;
    expect(request?.tools).toEqual([
      "check_mind_yourself",
      "search",
      "read_passages",
      "cite",
      "run_analysis",
      "report_check",
    ]);
    expect(request?.prompt).toBe(
      `The User pressed Check on their note “Tide notes” (mindId: ${mindId}). Check it.`,
    );
    expect(request?.prompt).not.toContain(SPRING);
    // The same launcher as a written connection's (from an AppImage, the script in the data folder),
    // tagged with --hosted-session so it stays active when INCARNAMIND_HOSTED_RUN=1 suppresses standing shims,
    // with a grant of its own in place of the pairing's token.
    expect(request?.server.command).toBe(claude.launch.command);
    expect(request?.server.args).toEqual([...claude.launch.args, HOSTED_SESSION_ARG]);
    expect(request?.server.env.INCARNAMIND_AGENT_SOCKET).toBe(
      claude.launch.env.INCARNAMIND_AGENT_SOCKET,
    );
    expect(request?.server.env.INCARNAMIND_AGENT_TOKEN).not.toBe(
      claude.launch.env.INCARNAMIND_AGENT_TOKEN,
    );
  });

  // protects=the run's grant lists and reaches only the check's Tools, for that Note, and dies with the run; fails_when=tools/list advertises non-check Tools, the background run can read or write other Notes, call other Tools, or its launch still works afterwards
  it("lists only CHECK_RUN_TOOLS, refuses every other Tool and Note, and kills its launch once ended", async () => {
    let listedTools: string[] = [];
    let rejected: string[] = [];
    let elsewhereRefusal = "";
    const run = runner(async (agent, request) => {
      listedTools = (await agent.listTools()).tools.map((tool) => tool.name).sort();
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const disallowed: [string, Record<string, unknown>][] = [
        ["list_minds", {}],
        ["read_mind", { mindId }],
        ["create_mind", { title: "Planted", markdown: "Planted." }],
        // It would open the Note in the User's window: never one of a run's Tools.
        ["show_citation", { note: mindId }],
      ];
      rejected = [];
      for (const [name, args] of disallowed) {
        try {
          const res = await agent.callTool({ name, arguments: args });
          rejected.push(refusal(res));
        } catch (error) {
          rejected.push(error instanceof Error ? error.message : String(error));
        }
      }
      const elsewhere = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: "another-note" },
      });
      elsewhereRefusal = refusal(elsewhere);
      return checks(agent, request);
    });
    const { core, mindId, ended } = await written(run.adapter);
    await core.checkWithOwnAi(mindId);
    expect((await ended())?.outcome).toBe("landed");
    expect(listedTools).toEqual([...CHECK_RUN_TOOLS].sort());
    for (const message of rejected) {
      expect(message).toMatch(/not found/i);
    }
    expect(elsewhereRefusal).toBe(
      "This check can only check its own note, with check_mind_yourself, search, read_passages, cite, run_analysis and report_check.",
    );
    expect((await core.listMinds()).map((mind) => mind.title)).not.toContain("Planted");

    const [launch] = run.launches;
    if (!launch) throw new Error("No run was started.");
    await expect(connectLegacyAgent(launch)).rejects.toThrow(/no longer connected/);
  });

  // protects=every sealed-Check program's check grant advertises exactly CHECK_RUN_TOOLS in tools/list; fails_when=any sealed-Check client sees non-check tools such as read_mind or propose_changes
  it("advertises exactly CHECK_RUN_TOOLS in tools/list for every sealed-Check program", async () => {
    const clients: OwnAiClient[] = ["claude-code", "codex", "opencode", "qwen-code"];
    for (const client of clients) {
      let listed: string[] = [];
      const run = runner(async (agent, request) => {
        listed = (await agent.listTools()).tools.map((tool) => tool.name).sort();
        return checks(agent, request);
      });
      const started = await startAgentsCore(
        checkingModel({}, []),
        { ownAi: run.adapter },
        { modelSetUp: false },
      );
      const { core } = started;
      try {
        core.on("consent.requested", (request) => {
          void core.respondToConsent(request.requestId, true);
        });
        const sources = await createSourceFolder();
        const [tides] = await addAndProcess(core, [
          await writeSourceFile(sources, "Tides.md", TIDES),
        ]);
        if (!tides) throw new Error("Tides wasn't added.");
        const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
        await core.assignDocumentGroup(tides.id, coast.id);
        await core.setAgentsEnabled(true);
        const connected = await core.connectAgent({
          name: client,
          client,
          folderIds: [coast.id],
          propose: false,
        });
        const mind = await core.createMind({ title: "Tide notes", folderId: coast.id });
        const mindClient = await connectToMind(core, mind.id);
        writeMind(mindClient, [note(SPRING), note(NEAP)]);
        await mindClient.settled();
        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const res = await core.checkWithOwnAi(mind.id, connected.pairing.id);
        expect(res.kind, `client ${client}`).toBe("started");
        await expect.poll(() => ends.length).toBeGreaterThan(0);
        expect(ends[0]?.outcome, `client ${client}`).toBe("landed");
        expect(listed, `client ${client}`).toEqual([...CHECK_RUN_TOOLS].sort());
        mindClient.doc.destroy();
      } finally {
        core.close();
      }
    }
  });

  // protects=a User the background can't serve keeps today's link: no runner on this host, only an agent that runs in its own app, or Claude Code not installed, which on a connection made before asks no consent for a run that can't happen; fails_when=the press does nothing, starts a run that can't work, or asks the User to allow an agent that isn't there
  it("keeps the link where no agent can run it in the background", async () => {
    const none = await written();
    expect(await none.core.checkWithOwnAi(none.mindId)).toEqual({ kind: "link" });

    const installedButBroken = await written(runner(checks, { kind: "missing" }).adapter);
    expect(await installedButBroken.core.checkWithOwnAi(installedButBroken.mindId)).toMatchObject({
      kind: "problem",
      problem: "unreachable",
    });

    const absent = runner(checks, { kind: "missing" }, false);
    const older = await written(absent.adapter);
    madeBefore(older.dataDir);
    const asked: string[] = [];
    older.core.on("consent.requested", (request) => asked.push(request.flow.id));
    expect(await older.core.checkWithOwnAi(older.mindId)).toEqual({ kind: "link" });
    expect(asked).toEqual([]);
    expect(absent.statuses).toEqual([]);

    const run = runner();
    const vscodeOnly = await written(run.adapter);
    expect(
      await vscodeOnly.core.checkWithOwnAi(vscodeOnly.mindId, vscodeOnly.vscode.pairing.id),
    ).toEqual({ kind: "link" });
    expect(run.runs).toEqual([]);
  });

  // protects=Claude Code installed but not signed in, or too old, is said in a line, with nothing run; fails_when=a run starts that can only fail, or nothing says why
  it("says when Claude Code isn't signed in or is too old, and runs nothing", async () => {
    const signedOut = runner(checks, { kind: "signed-out" });
    const out = await written(signedOut.adapter);
    expect(await out.core.checkWithOwnAi(out.mindId)).toMatchObject({
      kind: "problem",
      problem: "signed-out",
    });
    const old = runner(checks, { kind: "too-old", found: "2.1.100", lowest: "2.1.248" });
    const aged = await written(old.adapter);
    expect(await aged.core.checkWithOwnAi(aged.mindId)).toMatchObject({
      kind: "problem",
      problem: "too-old",
      versions: { found: "2.1.100", lowest: "2.1.248" },
    });
    expect([...signedOut.runs, ...old.runs]).toEqual([]);
  });

  // protects=a connection made before the background existed asks once, in the consent dialog, before anything of the User's agent starts, its --version included; no keeps the link and isn't asked again; yes runs it; fails_when=IncarnaMind starts the User's agent before the consent, or asks at every press
  it("asks once for a connection without the consent, before anything starts, and keeps the link on no", async () => {
    const run = runner();
    const refused = await written(run.adapter);
    madeBefore(refused.dataDir);
    const asked: string[] = [];
    const off = refused.core.on("consent.requested", (request) => {
      asked.push(request.flow.id);
      void refused.core.respondToConsent(request.requestId, false);
    });
    expect(await refused.core.checkWithOwnAi(refused.mindId)).toEqual({ kind: "link" });
    expect(await refused.core.checkWithOwnAi(refused.mindId)).toEqual({ kind: "link" });
    off();
    expect(asked).toEqual(["hosted-agents"]);
    expect(run.statuses).toEqual([]);
    expect(run.runs).toEqual([]);

    const allowed = await written(runner().adapter);
    madeBefore(allowed.dataDir);
    allowed.core.on(
      "consent.requested",
      (request) => void allowed.core.respondToConsent(request.requestId, true),
    );
    expect((await allowed.core.checkWithOwnAi(allowed.mindId)).kind).toBe("started");
    expect((await allowed.ended())?.outcome).toBe("landed");
  });

  // protects=a run stopped by Local mode or by the consent taken back in Settings › Privacy says so, not that the agent can't read the Note; after the take-back Check goes by the link with no dialog, as the record says; fails_when=the line gives the wrong reason, or the next press asks again
  it("says why a run stopped when Local mode or a take-back ended it, and keeps the link after a take-back", async () => {
    const local = await written(runner(untilStopped).adapter);
    await local.core.checkWithOwnAi(local.mindId);
    await local.core.setLocalOnly(true);
    expect(await local.ended()).toMatchObject({ outcome: "failed", problem: "local-mode" });

    const run = runner(untilStopped);
    const back = await written(run.adapter);
    await back.core.checkWithOwnAi(back.mindId);
    await back.core.revokeConsent("hosted-agents", `agent:${back.claude.pairing.id}`);
    expect(await back.ended()).toMatchObject({ outcome: "failed", problem: "taken-back" });
    const asked: string[] = [];
    back.core.on("consent.requested", (request) => asked.push(request.flow.id));
    expect(await back.core.checkWithOwnAi(back.mindId)).toEqual({ kind: "link" });
    expect(asked).toEqual([]);
    expect(run.runs).toHaveLength(1);
  });

  // protects=Stop ends the run and lands nothing; a run that ends with no report says so; one whose Note left the agent's reach stops; fails_when=a stopped or broken run leaves the line checking for ever, or lands marks after Stop
  it("stops on Stop, says when nothing landed, and stops when the Note leaves the agent's reach", async () => {
    const stopped = await written(runner(untilStopped).adapter);
    await stopped.core.checkWithOwnAi(stopped.mindId);
    await stopped.core.stopOwnAiCheck(stopped.mindId);
    expect((await stopped.ended())?.outcome).toBe("stopped");
    expect(await stopped.marks()).toEqual([]);

    const silent = await written(runner(async () => ({ kind: "finished", reply: "" })).adapter);
    await silent.core.checkWithOwnAi(silent.mindId);
    expect(await silent.ended()).toMatchObject({ outcome: "failed", problem: "no-marks" });

    const limited = await written(
      runner(async () => ({ kind: "failed", reason: "plan-limit" })).adapter,
    );
    await limited.core.checkWithOwnAi(limited.mindId);
    expect(await limited.ended()).toMatchObject({ outcome: "failed", problem: "plan-limit" });

    const away = await written(runner(untilStopped).adapter);
    await away.core.checkWithOwnAi(away.mindId);
    await away.core.disconnectAgent(away.claude.pairing.id);
    expect(await away.ended()).toMatchObject({ outcome: "failed", problem: "access" });
  });

  // protects=a run stopped because its Note left the agent's shared Folders, or because its check came to need a Document not shared, tells its AI so on its next call, and lands nothing; fails_when=the AI is told "The User stopped this request" though the User stopped nothing
  it("tells the run's AI what it lost when its Note or a Document leaves its reach mid-run", async () => {
    const UNSHARED = translate("en", "agents.problem.checkUnshared");
    const told: string[] = [];
    let lose: () => Promise<void> = async () => undefined;
    const losing = async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = await sentencesOf(agent, mindId);
      await lose();
      const results = given.sentences.map(({ n }) => ({ n, verdict: "not found" }));
      told.push(
        refusal(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: given.task, results },
          }),
        ),
      );
      return { kind: "finished", reply: "" };
    };

    const moved = await written(runner(losing).adapter);
    const elsewhere = await moved.core.createLibraryGroup({ name: "Kept", description: "" });
    lose = async () => {
      await moved.core.moveToFolder({ mindIds: [moved.mindId], folderId: elsewhere.id });
    };
    await moved.core.checkWithOwnAi(moved.mindId);
    expect(await moved.ended()).toMatchObject({ outcome: "failed", problem: "access" });
    expect(told).toEqual([UNSHARED]);
    expect(await moved.marks()).toEqual([]);

    told.length = 0;
    const widened = await written(
      runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const given = await sentencesOf(agent, mindId);
        await lose();
        refusal(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
        const results = given.sentences.map(({ n }) => ({ n, verdict: "not found" }));
        told.push(
          refusal(
            await agent.callTool({
              name: "report_check",
              arguments: { mindId, task: given.task, results },
            }),
          ),
        );
        return { kind: "finished", reply: "" };
      }).adapter,
    );
    const hidden = await widened.core.createLibraryGroup({ name: "Private", description: "" });
    const [secret] = await addAndProcess(widened.core, [
      await writeSourceFile(
        await createSourceFolder(),
        "Secret.md",
        "# Secret\n\nPrivate tides.\n",
      ),
    ]);
    if (!secret) throw new Error("Secret wasn't added.");
    await widened.core.assignDocumentGroup(secret.id, hidden.id);
    const client = await connectToMind(widened.core, widened.mindId);
    lose = async () => {
      setMindScope(client.doc, folderScope(hidden.id));
      await client.settled();
    };
    await widened.core.checkWithOwnAi(widened.mindId);
    expect(await widened.ended()).toMatchObject({ outcome: "failed", problem: "beyond-reach" });
    expect(told).toEqual([UNSHARED]);
    expect(await widened.marks()).toEqual([]);
  });

  // protects=a check whose every sentence got its mark before a limit stopped the run is done, and says so; one stopped part way, a check of every sentence again among them, keeps the marks that landed and is told so with why it stopped; one that marked nothing is told only why it stopped (#3955); fails_when=a complete check reads "Claude Code stopped before it finished", or a partial one hides that its marks stay
  it("lands a check done before a limit stopped it, and keeps the marks of one stopped part way", async () => {
    const complete = await written(
      runner(async (agent, request) => {
        await checks(agent, request);
        return { kind: "failed", reason: "too-much" };
      }).adapter,
    );
    await complete.core.checkWithOwnAi(complete.mindId);
    expect(await complete.ended()).toEqual({
      mindId: complete.mindId,
      pairingId: complete.claude.pairing.id,
      outcome: "landed",
      problem: null,
    });
    expect(await complete.marks()).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
    ]);

    const partial = await written(
      runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const given = await sentencesOf(agent, mindId);
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "spring tides" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: passages.map(({ passageId }) => ({
                passageId,
                quote: "Spring tides happen twice a month",
              })),
            },
          }),
        );
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: [
                {
                  n: given.sentences.find((each) => each.text === SPRING)?.n,
                  verdict: "supported",
                  cites: [citations.find((each) => each.cite !== null)?.cite ?? ""],
                },
              ],
            },
          }),
        );
        return { kind: "failed", reason: "timeout" };
      }).adapter,
    );
    await partial.core.checkWithOwnAi(partial.mindId);
    expect(await partial.ended()).toMatchObject({
      outcome: "failed",
      problem: "timeout",
      marked: true,
    });
    expect(await partial.marks()).toEqual([[SPRING, "supported"]]);

    // Asked to judge every sentence again, it judged one before the limit: the other's older
    // mark doesn't make the check done.
    let presses = 0;
    const again = await written(
      runner(async (agent, request) => {
        presses++;
        if (presses === 1) return checks(agent, request);
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
        );
        expect(given.sentences.map((each) => each.text)).toEqual([SPRING, NEAP]);
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "spring tides" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: passages.map(({ passageId }) => ({
                passageId,
                quote: "Spring tides happen twice a month",
              })),
            },
          }),
        );
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: [
                {
                  n: given.sentences.find((each) => each.text === SPRING)?.n,
                  verdict: "supported",
                  cites: [citations.find((each) => each.cite !== null)?.cite ?? ""],
                },
              ],
            },
          }),
        );
        return { kind: "failed", reason: "too-much" };
      }).adapter,
    );
    await again.core.checkWithOwnAi(again.mindId);
    expect(await again.ended()).toMatchObject({ outcome: "landed" });
    await again.core.checkWithOwnAi(again.mindId);
    await expect.poll(() => again.ends.length).toBe(2);
    expect(again.ends[1]).toMatchObject({ outcome: "failed", problem: "too-much", marked: true });

    // A report that marked nothing, then the limit: nothing stays to speak of.
    const none = await written(
      runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const given = await sentencesOf(agent, mindId);
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: given.task, results: [] },
          }),
        );
        return { kind: "failed", reason: "too-much" };
      }).adapter,
    );
    await none.core.checkWithOwnAi(none.mindId);
    const ended = await none.ended();
    expect(ended).toMatchObject({ outcome: "failed", problem: "too-much" });
    expect(ended).not.toHaveProperty("marked");
  });

  // protects=a check cut by a limit before its own runs judged anything is told why it stopped, with no word of marks, while the User's own session of the same AI checks part of the Note meanwhile; fails_when=another connection's report makes the check read done, or says its marks stay (#3955)
  it("counts no other connection's report for a check cut before it judged anything", async () => {
    const holder: { outside: Agent | null } = { outside: null };
    const run = runner(async (_agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const outside = holder.outside;
      if (!outside) throw new Error("no outside connection");
      const given = await sentencesOf(outside, mindId);
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await outside.callTool({ name: "search", arguments: { query: "spring tides" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await outside.callTool({
          name: "cite",
          arguments: {
            citations: passages.map(({ passageId }) => ({
              passageId,
              quote: "Spring tides happen twice a month",
            })),
          },
        }),
      );
      structured(
        await outside.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: given.sentences.find((each) => each.text === SPRING)?.n,
                verdict: "supported",
                cites: [citations.find((each) => each.cite !== null)?.cite ?? ""],
              },
            ],
          },
        }),
      );
      return { kind: "failed", reason: "too-much" };
    });
    const ctx = await written(run.adapter);
    await ctx.core.updateAgent(ctx.claude.pairing.id, { propose: true });
    const outside = await connectLegacyAgent(ctx.claude.launch);
    const made = structured<{ mindId: string }>(
      await outside.callTool({
        name: "create_mind",
        arguments: { title: "Tide notes, by Claude", markdown: `${SPRING}\n\n${NEAP}` },
      }),
    );
    holder.outside = outside;
    await ctx.core.checkWithOwnAi(made.mindId);
    const end = await ctx.ended();
    expect(end).toMatchObject({ outcome: "failed", problem: "too-much" });
    expect(end).not.toHaveProperty("marked");
    const left = structured<{ sentences: { n: number; text: string }[] }>(
      await outside.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
    );
    expect(left.sentences.map((each) => each.text)).toContain(NEAP);
  }, 60_000);

  // protects=a check run reads only the pairing's Folders: it cites no file by its path, so nothing on the computer is opened or added, and a Citation the agent got for a file by its path on its own connection marks nothing in the run; fails_when=a check run opens any file the User's account can read, or rests a mark on one outside the Folders
  it("cites no file by its path, and rests no mark on a file cited elsewhere", async () => {
    const elsewhere = await createSourceFolder();
    const path = await writeSourceFile(
      elsewhere,
      "Diary.md",
      "# Diary\n\nSpring tides happen twice a month, my diary says.",
    );
    const unread = await writeSourceFile(
      elsewhere,
      "Letters.md",
      "# Letters\n\nSpring tides happen twice a month, a letter says.",
    );
    const quote = "Spring tides happen twice a month";
    let refused = "";
    let unconfirmed: number[] = [];
    let token = "";
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      refused = refusal(
        await agent.callTool({ name: "cite", arguments: { citations: [{ path: unread, quote }] } }),
      );
      const given = await sentencesOf(agent, mindId);
      const n = given.sentences.find((each) => each.text === SPRING)?.n;
      ({ unconfirmed } = structured<{ unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n, verdict: "supported", cites: [token] }],
          },
        }),
      ));
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, claude, ended, marks } = await written(run.adapter);
    const own = await connectLegacyAgent(claude.launch);
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await own.callTool({ name: "cite", arguments: { citations: [{ path, quote }] } }),
    );
    token = citations[0]?.cite ?? "";
    expect(token).not.toBe("");
    const documents = (await core.listDocuments()).length;

    await core.checkWithOwnAi(mindId);
    await ended();
    expect(refused).toBe(translate("en", "agents.problem.checkRunPath"));
    expect(unconfirmed).toHaveLength(1);
    expect(await marks()).not.toContainEqual([SPRING, "supported"]);
    expect((await core.listDocuments()).length).toBe(documents);
  });

  // protects=the grant's connections close when the run ends: one the agent keeps open can't call a Tool afterwards; fails_when=a connection opened with the grant goes on working after the run ended
  it("closes the run's connections when it ends", async () => {
    const kept: Agent[] = [];
    const { core, mindId, ended } = await written(
      runner(async (agent) => {
        kept.push(agent);
        return { kind: "finished", reply: "" };
      }).adapter,
    );
    await core.checkWithOwnAi(mindId);
    expect((await ended())?.problem).toBe("no-marks");
    await expect(
      kept[0]?.callTool({ name: "search", arguments: { query: "tides" } }),
    ).rejects.toThrow();
  });

  // protects=a run IncarnaMind starts leaves the agent's own connections nothing: they can't take a Note the User wrote while it runs, after Stop or after it fails, and the press takes back another agent's earlier ask, as asking another agent does; fails_when=the agent's own token reads the Note or lands marks for half an hour after a background press
  it("gives the agent's own connections nothing, while it runs and after it ends", async () => {
    // Both may only read: a Note the User wrote is theirs to check only while an ask stands.
    const readOnly = translate("en", "agents.problem.read-only");
    const take = async (agent: Agent, mindId: string) =>
      refusal(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));

    const stopped = await written(runner(untilStopped).adapter);
    const { core, mindId, claude, vscode } = stopped;
    await core.askAgent({ pairingId: vscode.pairing.id, mindId, ask: { kind: "check" } });
    const editor = await connectLegacyAgent(vscode.launch);
    await sentencesOf(editor, mindId);
    const own = await connectLegacyAgent(claude.launch);
    await core.checkWithOwnAi(mindId);
    expect(await take(own, mindId)).toBe(readOnly);
    expect(await take(editor, mindId)).toBe(readOnly);
    await core.stopOwnAiCheck(mindId);
    expect((await stopped.ended())?.outcome).toBe("stopped");
    expect(await take(own, mindId)).toBe(readOnly);

    const failed = await written(runner(async () => ({ kind: "failed", reason: "other" })).adapter);
    await failed.core.checkWithOwnAi(failed.mindId);
    expect((await failed.ended())?.problem).toBe("failed");
    const theirs = await connectLegacyAgent(failed.claude.launch);
    expect(await take(theirs, failed.mindId)).toBe(readOnly);
  });

  // protects=two presses at once on one Note, each naming another Claude Code connection, start one run, and both are told the agent that runs it, so the line that hears its end is the one showing Stop; fails_when=a press is told it started a run of an agent that isn't running, and its line shows Stop for ever
  it("tells a second press the agent already running", async () => {
    const run = runner(untilStopped);
    const { core, mindId, claude, coast, ended } = await written(run.adapter);
    const other = await core.connectAgent({
      name: "Claude Code, work",
      client: "claude-code",
      folderIds: [coast.id],
      propose: false,
    });
    const [first, second] = await Promise.all([
      core.checkWithOwnAi(mindId, claude.pairing.id),
      core.checkWithOwnAi(mindId, other.pairing.id),
    ]);
    const runs = (start: typeof first) =>
      start.kind === "started" ? start.pairing.id : start.kind;
    expect(runs(second)).toBe(runs(first));
    expect(run.runs).toHaveLength(1);
    await core.stopOwnAiCheck(mindId);
    expect((await ended())?.pairingId).toBe(runs(first));
  });

  // protects=what the press found is checked again once the consent is answered, which may take as long as the User does: the Note gone from the agent's reach meanwhile starts nothing and keeps the link (Local mode turned on meanwhile already ends the dialog with its own line); fails_when=Claude Code starts with the Note's title for an agent that may no longer read it
  it("starts nothing when the Note left the agent's reach while the consent waited", async () => {
    const run = runner(untilStopped);
    const { core, mindId, claude, dataDir } = await written(run.adapter);
    madeBefore(dataDir);
    const inland = await core.createLibraryGroup({ name: "Inland", description: "Rivers." });
    core.on("consent.requested", (request) => {
      void (async () => {
        await core.updateAgent(claude.pairing.id, { folderIds: [inland.id] });
        await core.respondToConsent(request.requestId, true);
      })();
    });
    expect(await core.checkWithOwnAi(mindId)).toEqual({ kind: "link" });
    expect(run.runs).toEqual([]);
  });
});

describe("a Check run on the User's own Codex in the background (#3639)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a press with Codex connected first and its command line on this computer runs the check on Codex, with the check's Tools and a grant of its own, and connecting it was the consent, so nothing asks; its marks land; fails_when=Codex keeps the link, another agent runs in its place, or the press asks a dialog the connect sheet already answered
  it("checks the Note on Codex, whose connection was its consent", async () => {
    const run = runner();
    const { core, mindId, chatgpt, ended, marks } = await written(run.adapter, { codex: true });
    const asked: string[] = [];
    core.on("consent.requested", (request) => asked.push(request.flow.id));
    expect(await core.checkWithOwnAi(mindId)).toEqual({
      kind: "started",
      pairing: expect.objectContaining({ id: chatgpt?.pairing.id }),
    });
    expect(await ended()).toMatchObject({ pairingId: chatgpt?.pairing.id, outcome: "landed" });
    expect(await marks()).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
    ]);
    expect(run.runs.map((each) => each.client)).toEqual(["codex"]);
    expect(run.runs[0]?.tools).toEqual(
      expect.arrayContaining(["check_mind_yourself", "report_check"]),
    );
    expect(asked).toEqual([]);
  });

  // protects=a Codex that can't be held to the check's Tools here (its preflight listed something else, or it ended before its turn) leaves the check to the link with no line and no end said; a Codex too old, signed out or not answering does the same, with nothing run; fails_when=the User sees an error for the fallback, the line says checking for a run that never started, or a run starts
  it("leaves the check to the link when Codex can't run it here, saying nothing", async () => {
    // Its preflight lists something else: the run ends before it tells its start.
    const launches: AgentLaunch[] = [];
    const preflight: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      async run(request) {
        launches.push(request.server);
        return { kind: "failed", reason: "unsupported" };
      },
    };
    const refused = await written(preflight, { codex: true });
    expect(await refused.core.checkWithOwnAi(refused.mindId)).toEqual({ kind: "link" });
    expect(refused.ends).toEqual([]);
    const [launch] = launches;
    if (!launch) throw new Error("No run was started.");
    await expect(connectLegacyAgent(launch)).rejects.toThrow(/no longer connected/);

    const signedOut = runner(checks, { kind: "unsupported" }, ["codex"]);
    const out = await written(signedOut.adapter, { codex: true });
    expect(await out.core.checkWithOwnAi(out.mindId)).toEqual({ kind: "link" });
    expect(signedOut.statuses).toEqual(["codex"]);
    expect(signedOut.runs).toEqual([]);
  });

  // protects=a run stopped by its watch says why in the press's own line when nothing had reached the model yet, and otherwise ends as any run does; fails_when=the line says checking for a run that already failed, or a watch's stop reads as the check's own failure
  it("says why a Codex run its watch stopped, before or after its turn began", async () => {
    const early = await written(
      runner(async () => ({ kind: "failed", reason: "outside" })).adapter,
      { codex: true },
    );
    // The stand-in tells its start before it acts, so this one ended after the start.
    expect((await early.core.checkWithOwnAi(early.mindId)).kind).toBe("started");
    expect(await early.ended()).toMatchObject({ outcome: "failed", problem: "outside" });

    const before: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      run: async () => ({ kind: "failed", reason: "unreadable" }),
    };
    const unread = await written(before, { codex: true });
    expect(await unread.core.checkWithOwnAi(unread.mindId)).toMatchObject({
      kind: "problem",
      problem: "unreadable",
    });
    expect(unread.ends).toEqual([]);
  });

  // protects=a User with only the ChatGPT app (no `codex` command here) is asked nothing about it, and the press goes on to the next agent that can run in the background; fails_when=the press stops at Codex and keeps the link where Claude Code could have run it, or asks consent for a command that isn't there
  it("goes on to Claude Code when Codex isn't on this computer", async () => {
    const run = runner(checks, { kind: "ready" }, ["claude-code"]);
    const { core, mindId, claude, dataDir, ended } = await written(run.adapter, { codex: true });
    madeBefore(dataDir);
    const asked: string[] = [];
    core.on("consent.requested", (request) => {
      asked.push(request.flow.service.name);
      void core.respondToConsent(request.requestId, true);
    });
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({
      kind: "started",
      pairing: { id: claude.pairing.id },
    });
    expect((await ended())?.outcome).toBe("landed");
    expect(asked).toEqual(["Claude Code"]);
    expect(run.statuses).toEqual(["claude-code"]);
  });

  /** Claude Code runs the check; Codex ends before its start, once `gate` lets it, as a failed preflight does. */
  const preflightFails = (
    installed: readonly OwnAiClient[],
    gate: Promise<void> = Promise.resolve(),
  ) => {
    const runs: OwnAiClient[] = [];
    const adapter: OwnAiRunner = {
      installed: async (client) => installed.includes(client),
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      async run(request) {
        runs.push(request.client);
        if (request.client === "codex") {
          await gate;
          return { kind: "failed", reason: "unsupported" };
        }
        request.started?.();
        return checks(await connectLegacyAgent(request.server), request);
      },
    };
    return { adapter, runs };
  };

  // protects=a Codex whose preflight fails gives way to the next agent that can run the check in the background, as one not on this computer does; fails_when=the press goes by the link though Claude Code would have run it
  it("goes on to Claude Code when Codex's preflight fails", async () => {
    const run = preflightFails(["codex", "claude-code"]);
    const { core, mindId, claude, ended } = await written(run.adapter, { codex: true });
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({
      kind: "started",
      pairing: { id: claude.pairing.id },
    });
    expect((await ended())?.outcome).toBe("landed");
    expect(run.runs).toEqual(["codex", "claude-code"]);
  });

  // protects=a second press while the first still waits on Codex's start gets the first press's answer, so a line never says checking for a run that went by the link, as the card's Check again would press it; fails_when=the second press is told a run started and its line waits for an end that never comes
  it("gives a second press the first one's answer while Codex starts", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const run = preflightFails(["codex"], gate);
    const { core, mindId, ends } = await written(run.adapter, { codex: true });
    const first = core.checkWithOwnAi(mindId);
    await expect.poll(() => run.runs.length).toBe(1);
    const second = core.checkWithOwnAi(mindId);
    open();
    expect(await Promise.all([first, second])).toEqual([{ kind: "link" }, { kind: "link" }]);
    expect(run.runs).toEqual(["codex"]);
    expect(ends).toEqual([]);
  });

  // protects=the consent asked for a Codex connection made before names the client, so the dialog shows the sentence on the User's own instructions file with the rest, never after it; fails_when=the dialog can be answered before it says what Codex reads
  it("asks consent for a Codex connection naming its client", async () => {
    const { core, mindId, dataDir } = await written(runner().adapter, { codex: true });
    madeBefore(dataDir);
    const asked: (string | undefined)[] = [];
    core.on("consent.requested", (request) => {
      asked.push(request.flow.service.agentClient);
      void core.respondToConsent(request.requestId, false);
    });
    await core.checkWithOwnAi(mindId);
    expect(asked[0]).toBe("codex");
  });

  // protects=connecting Codex agrees to its check alone, as its connect sheet says: the check runs with no dialog, and a request typed at a Note's foot would still ask; fails_when=connecting Codex counts as the consent to kinds its sheet never named
  it("takes connecting Codex as the consent to its check, and no more", async () => {
    const { core, chatgpt } = await written(runner().adapter, { codex: true });
    const hosted = (await core.listDataFlows()).find(
      ({ flow }) =>
        flow.id === "hosted-agents" && flow.service.id === `agent:${chatgpt?.pairing.id}`,
    );
    expect(hosted).toMatchObject({
      consent: "not-asked",
      added: ["note-requests", "selection", "own-ai-context"],
    });
  });
});

describe("Undo of a second press on Claude Code puts its check's consent back as it stood", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  type Started = Awaited<ReturnType<typeof written>>;

  /** The check's decision for Claude Code's connection, as the Privacy page lists it. */
  const hosted = async ({ core, claude }: Started) => {
    const found = (await core.listDataFlows()).find(
      ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${claude.pairing.id}`,
    );
    return found && { ...found, flow: undefined };
  };

  /** Claude Code pressed again in the setup, which allows its check, then its Undo pressed. */
  const pressedAndUndone = async (started: Started) => {
    const again = await started.core.setUpAgent({
      client: "claude-code",
      folderIds: [started.coast.id],
    });
    expect(again.pairing.id).toBe(started.claude.pairing.id);
    expect((await hosted(started))?.consent).toBe("accepted");
    await started.core.undoAgentSetup(again.pairing.id);
  };

  it("declined before the press: declined again after its Undo, and the check keeps the link without asking", async () => {
    const run = runner();
    const started = await written(run.adapter);
    madeBefore(started.dataDir);
    const off = started.core.on(
      "consent.requested",
      (request) => void started.core.respondToConsent(request.requestId, false),
    );
    expect(await started.core.checkWithOwnAi(started.mindId)).toEqual({ kind: "link" });
    off();
    const before = await hosted(started);
    expect(before?.consent).toBe("declined");

    await pressedAndUndone(started);
    expect(await hosted(started)).toEqual(before);
    const asked: string[] = [];
    started.core.on("consent.requested", (request) => asked.push(request.flow.id));
    expect(await started.core.checkWithOwnAi(started.mindId)).toEqual({ kind: "link" });
    expect(asked).toEqual([]);
    expect(run.runs).toEqual([]);
  });

  it("never asked before the press: taken back after its Undo, so the check keeps the link without asking, until a new press allows it", async () => {
    const run = runner();
    const started = await written(run.adapter);
    madeBefore(started.dataDir);
    expect(await hosted(started)).toMatchObject({ consent: "not-asked", decidedAt: null });

    await pressedAndUndone(started);
    expect((await hosted(started))?.consent).not.toBe("accepted");
    const asked: string[] = [];
    started.core.on("consent.requested", (request) => asked.push(request.flow.id));
    expect(await started.core.checkWithOwnAi(started.mindId)).toEqual({ kind: "link" });
    expect(asked).toEqual([]);
    expect(run.runs).toEqual([]);

    await started.core.setUpAgent({ client: "claude-code", folderIds: [started.coast.id] });
    expect((await hosted(started))?.consent).toBe("accepted");
    expect((await started.core.checkWithOwnAi(started.mindId)).kind).toBe("started");
    expect(asked).toEqual([]);
  });

  it("accepted for fewer kinds before the press, as before the check sent more: the same kinds after its Undo", async () => {
    const started = await written(runner().adapter);
    const db = openDatabase(join(started.dataDir, DATABASE_FILE));
    try {
      db.run(
        `UPDATE data_flow_consents SET data_kinds = '["scoped-passages","scoped-minds"]'
         WHERE flow = 'hosted-agents' AND service_id = ? AND deleted_at IS NULL`,
        [`agent:${started.claude.pairing.id}`],
      );
    } finally {
      db.close();
    }
    const before = await hosted(started);
    expect(before).toMatchObject({
      consent: "not-asked",
      added: ["note-requests", "selection", "own-ai-context"],
    });

    await pressedAndUndone(started);
    expect(await hosted(started)).toEqual(before);
  });
});

describe("example Notes and outside-scope refusals on the User's own Claude Code (#3819)", () => {
  // protects=checking any example Note when other examples also exist stays within the agent's lent reach rather than failing beyond-reach (#3819); fails_when=unscopedDocuments includes another unlent example's Documents so check_mind_yourself refuses outside-scope
  it("checks every example Note with Claude Code connected to all Folders even when multiple examples exist (#3819)", async () => {
    const errors: unknown[] = [];
    const run = runner(async (agent, request) => {
      try {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const given = await sentencesOf(agent, mindId);
        expect(given.sentences.length).toBeGreaterThan(0);
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: given.sentences.map(({ n }) => ({ n, verdict: "not found" })),
            },
          }),
        );
        return { kind: "finished", reply: "Checked." };
      } catch (error) {
        errors.push(error);
        throw error;
      }
    });
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      paths: { dataDir, examples: resolve(__dirname, "../../resources/examples") },
      agents: await agentsAdapter(dataDir),
      ownAi: run.adapter,
    });
    try {
      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const groups = ["credit", "contracts", "papers", "reports", "meetings"] as const;
      const created: { mindId: string; linkedFolderId: string }[] = [];
      for (const group of groups) {
        const made = await core.createExamples(group);
        if (!made.mindId || !made.linkedFolderId) {
          throw new Error(`Example ${group} was not created.`);
        }
        created.push({ mindId: made.mindId, linkedFolderId: made.linkedFolderId });
      }
      await vi.waitFor(
        async () => {
          for (const made of created) {
            const docs = await core.listDocuments({ linkedFolderId: made.linkedFolderId });
            expect(docs.length).toBeGreaterThan(0);
            expect(docs.every((doc) => doc.status === "ready")).toBe(true);
          }
        },
        { timeout: 30_000 },
      );
      for (const [index, made] of created.entries()) {
        const start = await core.checkWithOwnAi(made.mindId);
        expect(start.kind).toBe("started");
        await vi.waitFor(() => expect(ends).toHaveLength(index + 1), { timeout: 15_000 });
        expect(errors).toEqual([]);
        expect(ends[index]).toMatchObject({
          mindId: made.mindId,
          outcome: "landed",
          problem: null,
        });
      }
    } finally {
      core.close();
    }
  });

  // protects=when check_mind_yourself refuses outside-scope (beyond-reach), ownRun ends with problem "beyond-reach" rather than generic "failed" or "no-marks" (#3819); fails_when=the refusal surfaces as "stopped before it finished"
  it("reports beyond-reach when check_mind_yourself refuses a Note whose check scope includes unshared Documents (#3819)", async () => {
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const res = await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
      expect((res as { isError?: boolean }).isError).toBe(true);
      return { kind: "failed", reason: "other" };
    });
    const started = await written(run.adapter);
    const otherDir = await createSourceFolder();
    const otherFolder = await started.core.createLibraryGroup({ name: "Private", description: "" });
    const [otherDoc] = await addAndProcess(started.core, [
      await writeSourceFile(otherDir, "Secret.md", "# Secret\n\nPrivate tides.\n"),
    ]);
    if (!otherDoc) throw new Error("Secret document wasn't added.");
    await started.core.assignDocumentGroup(otherDoc.id, otherFolder.id);
    // Point the Note's own check scope at the unshared Folder so check_mind_yourself refuses beyond-reach.
    const client = await connectToMind(started.core, started.mindId);
    setMindScope(client.doc, folderScope(otherFolder.id));
    await client.settled();
    const checkStart = await started.core.checkWithOwnAi(started.mindId);
    expect(checkStart.kind).toBe("started");
    expect(await started.ended()).toMatchObject({ outcome: "failed", problem: "beyond-reach" });
  });

  // protects=checkWithOwnAi waits for the local agent socket listener to finish binding and securing before launching the runner right after startup or restart (#1741); fails_when=runner.run is called before the socket answers or a just-closed core still holds the socket on restart
  it("waits for the local agent socket to finish listening before starting a check right after startup", async () => {
    const socketReadyAtStart: boolean[] = [];
    const socketPrivateAtStart: boolean[] = [];
    const baseRun = runner(checks);
    const started = await written(baseRun.adapter);
    started.core.close();

    const probeRun = runner(checks);
    const originalRun = probeRun.adapter.run;
    probeRun.adapter.run = async (request) => {
      const socketPath = request.server.env.INCARNAMIND_AGENT_SOCKET ?? "";
      socketReadyAtStart.push(await agentSocketAnswers(socketPath));
      if (process.platform !== "win32") {
        const info = lstatSync(socketPath);
        socketPrivateAtStart.push(info.isSocket() && (info.mode & 0o077) === 0);
      }
      return originalRun(request);
    };

    const again = startCore(started.dataDir, {
      agents: await agentsAdapter(started.dataDir),
      ownAi: probeRun.adapter,
    });
    const ends: OwnAiCheckEnd[] = [];
    again.on("agents.ownCheck", (end) => ends.push(end));
    try {
      const checkStart = await again.checkWithOwnAi(started.mindId);
      expect(checkStart.kind).toBe("started");
      await vi.waitFor(() => expect(ends).toHaveLength(1));
      expect(ends[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(socketReadyAtStart).toEqual([true]);
      if (process.platform !== "win32") expect(socketPrivateAtStart).toEqual([true]);
    } finally {
      again.close();
    }
  });

  // protects=when the local agent socket cannot open during checkWithOwnAi startup, the error is logged with its path and socket problem before falling back to link (#1741); fails_when=the unreachable-socket failure is silently swallowed with no log entry
  it("logs the socket problem when checkWithOwnAi falls back to link on an unreachable agent socket", async () => {
    const baseRun = runner(checks);
    const started = await written(baseRun.adapter);
    started.core.close();

    const warnings: { event: string; fields: Record<string, unknown> | undefined }[] = [];
    const unusableSocket =
      process.platform === "win32"
        ? "\\\\.\\pipe\\bad name with spaces"
        : join(started.dataDir, "a".repeat(120), "agents.sock");
    const baseAgents = await agentsAdapter(started.dataDir);
    const probeRun = runner(checks);
    const again = startCore(started.dataDir, {
      agents: { ...baseAgents, socketPath: unusableSocket },
      ownAi: probeRun.adapter,
      log: {
        info: () => undefined,
        warn: (event, fields) =>
          warnings.push({ event, fields: fields as Record<string, unknown> }),
        error: () => undefined,
      },
    });
    try {
      const checkStart = await again.checkWithOwnAi(started.mindId);
      expect(checkStart).toEqual({ kind: "link" });
      expect(probeRun.runs).toHaveLength(0);
      expect(warnings).toContainEqual({
        event: "agents.ownCheck.socketUnreachable",
        fields: {
          path: "check",
          problem:
            process.platform === "win32"
              ? "error.agent.socketUntrusted"
              : "error.agent.socketTooLong",
          error: "InvalidInputError",
        },
      });
    } finally {
      again.close();
    }
  });

  // protects=starting a background own-AI check emits agents.ownCheckStarted and appears in listRunningChecks until stopped, so a second window shows it and can stop it cleanly (#3937); fails_when=ownCheckStarted is not emitted or listRunningChecks stays empty/stale
  it("emits agents.ownCheckStarted and reports active own-AI checks in listRunningChecks until stopped (#3937)", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = runner(async (_agent, request) => {
      if (!request.signal.aborted) {
        await Promise.race([
          held,
          new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
      }
      return { kind: "finished" as const, reply: "Done." };
    });
    const { core, mindId, claude } = await written(run.adapter);
    const { pairing } = claude;
    const startedEvents: Array<{ mindId: string; pairingId: string }> = [];
    const endedEvents: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheckStarted", (event) =>
      startedEvents.push({ mindId: event.mindId, pairingId: event.pairing.id }),
    );
    core.on("agents.ownCheck", (event) => endedEvents.push(event));
    try {
      const start = await core.checkWithOwnAi(mindId, pairing.id);
      expect(start.kind).toBe("started");
      expect(startedEvents).toEqual([{ mindId, pairingId: pairing.id }]);

      const active = await core.listRunningChecks();
      expect(active.ownAi).toHaveLength(1);
      expect(active.ownAi[0]?.mindId).toBe(mindId);
      expect(active.ownAi[0]?.pairing.id).toBe(pairing.id);

      // Stopping from a second window (or twice) ends it once.
      await core.stopOwnAiCheck(mindId);
      await core.stopOwnAiCheck(mindId);
      await vi.waitFor(() => expect(endedEvents).toHaveLength(1));
      expect(endedEvents[0]).toMatchObject({ mindId, pairingId: pairing.id, outcome: "stopped" });
      expect((await core.listRunningChecks()).ownAi).toEqual([]);
    } finally {
      release();
      core.close();
    }
  });

  // protects=OpenCode runs sealed background Checks once consented, waits for tools/list, and reports plain-word problems instead of falling back to a linkless "Asked OpenCode" state when unsupported; fails_when=OpenCode Check returns link on unsupported or skips consent/waitForToolsListed
  it("runs sealed background Checks on OpenCode and reports plain-word problems when unsupported", async () => {
    const receivedWait: boolean[] = [];
    let status: OwnAiStatus = { kind: "ready" };
    const adapter: OwnAiRunner = {
      installed: async () => true,
      status: async () => status,
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      async run(request) {
        receivedWait.push(typeof request.waitForToolsListed === "function");
        request.started?.();
        return checks(await connectLegacyAgent(request.server), request);
      },
    };
    const started = await written(adapter);
    const asked: string[] = [];
    started.core.on("consent.requested", (request) => {
      asked.push(request.flow.id);
      void started.core.respondToConsent(request.requestId, true);
    });
    const oc = await started.core.connectAgent({
      name: "OpenCode",
      client: "opencode",
      folderIds: [started.coast.id],
      propose: false,
    });

    expect(await started.core.checkWithOwnAi(started.mindId, oc.pairing.id)).toEqual({
      kind: "started",
      pairing: oc.pairing,
    });
    expect((await started.ended())?.outcome).toBe("landed");
    expect(receivedWait).toEqual([true]);
    expect(asked.length).toBeGreaterThan(0);

    // Unsupported OpenCode never falls back to a link (OpenCode has no prompt link); it reports check-unsupported.
    status = { kind: "unsupported" };
    expect(await started.core.checkWithOwnAi(started.mindId, oc.pairing.id)).toMatchObject({
      kind: "problem",
      pairing: { id: oc.pairing.id },
      problem: "check-unsupported",
    });

    // Too-old OpenCode reports too-old with versions.
    status = { kind: "too-old", found: "2.4.1", lowest: "2.4.2" };
    expect(await started.core.checkWithOwnAi(started.mindId, oc.pairing.id)).toMatchObject({
      kind: "problem",
      pairing: { id: oc.pairing.id },
      problem: "too-old",
      versions: { found: "2.4.1", lowest: "2.4.2" },
    });
  });

  // protects=waitForToolsListed is scoped strictly to Qwen Code (0 overhead for Claude Code & Codex), tools-unavailable surfaces as its own problem, and an unverified Qwen Code version reports check-unsupported in plain words (#4049); fails_when=Claude Code or Codex receives waitForToolsListed, tools-unavailable degrades to generic failed, or Qwen 0.29.2 fails silently
  it("scopes waitForToolsListed to Qwen, surfaces tools-unavailable, and reports Qwen check-unsupported in plain words", async () => {
    const receivedWait: { client: OwnAiClient; hasWait: boolean }[] = [];
    let qwenCall = 0;
    const adapter: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      async run(request) {
        receivedWait.push({
          client: request.client,
          hasWait: typeof request.waitForToolsListed === "function",
        });
        if (request.client === "qwen-code") {
          qwenCall += 1;
          return {
            kind: "failed",
            reason: qwenCall === 1 ? "check-unsupported" : "tools-unavailable",
          };
        }
        request.started?.();
        return checks(await connectLegacyAgent(request.server), request);
      },
    };
    const started = await written(adapter, { codex: true });
    started.core.on("consent.requested", (request) => {
      void started.core.respondToConsent(request.requestId, true);
    });
    const qwen = await started.core.connectAgent({
      name: "Qwen Code",
      client: "qwen-code",
      folderIds: [started.coast.id],
      propose: false,
    });

    // Explicitly choosing Qwen on an unverified version reports check-unsupported in plain words.
    expect(await started.core.checkWithOwnAi(started.mindId, qwen.pairing.id)).toMatchObject({
      kind: "problem",
      pairing: { id: qwen.pairing.id },
      problem: "check-unsupported",
    });

    // tools-unavailable surfaces as its own plain-words problem.
    expect(await started.core.checkWithOwnAi(started.mindId, qwen.pairing.id)).toMatchObject({
      kind: "problem",
      pairing: { id: qwen.pairing.id },
      problem: "tools-unavailable",
    });

    // Claude Code and Codex do NOT receive waitForToolsListed.
    expect(
      (await started.core.checkWithOwnAi(started.mindId, started.claude.pairing.id)).kind,
    ).toBe("started");
    expect((await started.ended())?.outcome).toBe("landed");

    expect(receivedWait).toEqual([
      { client: "qwen-code", hasWait: true },
      { client: "qwen-code", hasWait: true },
      { client: "claude-code", hasWait: false },
    ]);
  });

  // protects=when checkWithOwnAi runs on a Note whose sentences are already checked and check_mind_yourself returns nothing left to judge, finishing without report_check lands cleanly instead of failing with no-marks; fails_when=ownRun treats nothing-left check_mind_yourself as no-marks
  it("lands cleanly when check_mind_yourself finds nothing left to check", async () => {
    let calls = 0;
    const { core, mindId } = await written(
      runner(async (agent, request) => {
        calls += 1;
        if (calls === 1) return checks(agent, request);
        const given = await sentencesOf(agent, mindId);
        expect(given.sentences).toEqual([]);
        return { kind: "finished", reply: "Already checked." };
      }).adapter,
    );
    const nextEnd = () =>
      new Promise<OwnAiCheckEnd>((resolve) => {
        const off = core.on("agents.ownCheck", (end) => {
          off();
          resolve(end);
        });
      });

    const first = nextEnd();
    await core.checkWithOwnAi(mindId);
    expect(await first).toMatchObject({ outcome: "landed", problem: null });

    const second = nextEnd();
    await core.checkWithOwnAi(mindId);
    expect(await second).toMatchObject({ outcome: "landed", problem: null });
    expect(calls).toBe(2);
  });
});
