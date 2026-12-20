import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import type {
  
  
  Connector,
  Core,
  
  Keychain,
} from "../../src/core";
import {
  logFileIn,
  
  
  testProcesses,
  tideServer,
  waitForState,
} from "../helpers/connectors";
import {
  createMemoryKeychain,
  createTempDataFolder,
  nextEvent,
  queryDatabase,
  startCore,
} from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { importSkill, simpleSkillMd, writeFolder } from "../helpers/skills";

const BOOK = "tides__book_boat";

/**
 * A model that calls one of the Connector's Tools once (`book_boat` unless
 * told otherwise), then answers with what the call gave back.
 */
function toolModel(tool = BOOK): MockLanguageModelV4 {
  return scriptedModel((call: ModelCall) => {
    const result = call.results.find((each) => each.tool === tool);
    if (!result) return { text: "One moment.", calls: [{ tool, input: { place: "Dover" } }] };
    return { text: `The Connector said: ${result.text}` };
  });
}

interface SetUpOptions {
  dataDir?: string;
  keychain?: Keychain;
  logFile?: string;
}

/**
 * A core with a local chat model, the tiny server as a ready Connector whose
 * data flow the User accepts whenever asked, and a Mind with a client.
 */
async function setUp(model: MockLanguageModelV4, options: SetUpOptions = {}) {
  const dataDir = options.dataDir ?? (await createTempDataFolder());
  const core = startCore(dataDir, {
    keychain: options.keychain ?? createMemoryKeychain(),
    createChatModel: scriptedModels(model).createChatModel,
    processes: testProcesses(),
  });
  acceptConsent(core);
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const logFile = options.logFile ?? logFileIn(dataDir);
  const connector = await core.addConnector(tideServer(logFile));
  await waitForState(core, connector.id, "ready");
  const mind = await core.createMind({ title: "Boats" });
  const client = await connectToMind(core, mind.id);
  return { core, dataDir, connector, logFile, mind, client };
}

/** Accepts every consent request: these tests are about approvals, not consent. */
function acceptConsent(core: Core) {
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
}






describe("Approval policies", { timeout: 30_000 }, () => {


  test("policies follow the sync-ready rules: UUIDs, timestamps and soft deletes", async () => {
    const { core, dataDir, connector } = await setUp(toolModel());
    const subject = { kind: "tool", connectorId: connector.id, tool: "book_boat" } as const;
    const policy = await core.setApprovalPolicy({ subject, policy: "always" });
    await core.setApprovalPolicy({ subject, policy: "ask" });

    const rows = () =>
      queryDatabase<Record<string, string | null>>(
        dataDir,
        "SELECT id, subject_kind, subject_id, policy, created_at, updated_at, deleted_at FROM approval_policies",
      );
    // Changing the policy updates the one row.
    expect(rows()).toEqual([
      {
        id: policy?.id,
        subject_kind: "tool",
        subject_id: `${connector.id}:book_boat`,
        policy: "ask",
        created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
        updated_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
        deleted_at: null,
      },
    ]);
    expect(policy?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    await core.revokeApprovalPolicy(policy?.id as string);
    expect(rows()).toMatchObject([{ id: policy?.id, deleted_at: expect.any(String) }]);
  });

  test("deleting a Connector removes its policies; added again, it is a new Connector that asks again", async () => {
    const { core, connector, logFile } = await setUp(toolModel());
    await core.setApprovalPolicy({
      subject: { kind: "tool", connectorId: connector.id, tool: "book_boat" },
      policy: "always",
    });

    const changed = nextEvent(core, "approvals.changed");
    await core.deleteConnector(connector.id);

    expect(await changed).toEqual([]);
    expect(await core.listApprovalPolicies()).toEqual([]);
    const again: Connector = await core.addConnector(tideServer(logFile));
    expect(await core.listApprovalPolicies()).toEqual([]);
    expect(again.id).not.toBe(connector.id);
  });

  test("a policy needs a subject that exists, and a valid value", async () => {
    const { core, connector } = await setUp(toolModel());
    const tool = { kind: "tool", connectorId: connector.id, tool: "book_boat" } as const;

    await expect(
      core.setApprovalPolicy({
        subject: { kind: "tool", connectorId: "no-such-connector", tool: "book_boat" },
        policy: "always",
      }),
    ).rejects.toThrow(/Connector doesn’t exist/);
    await expect(
      core.setApprovalPolicy({ subject: tool, policy: "sometimes" as never }),
    ).rejects.toThrow(/policy must be/);
    await expect(
      core.setApprovalPolicy({ subject: { kind: "plugin" } as never, policy: "always" }),
    ).rejects.toThrow(/subject.kind/);
    await expect(core.respondToApproval("no-such-request", "maybe" as never)).rejects.toThrow(
      /decision must be/,
    );
    // Answering a request that isn't waiting does nothing.
    await core.respondToApproval("no-such-request", "deny");
  });

  test("the policy model also covers a Skill's scripts (#41): always run, once the risk is accepted, listed under the Skill's name", async () => {
    const { core } = await setUp(toolModel());
    const sources = await createTempDataFolder();
    const skill = await importSkill(
      core,
      await writeFolder(sources, "tide-tables", {
        "SKILL.md": simpleSkillMd("tide-tables", "Read tide tables."),
      }),
    );
    const subject = { kind: "skill-script", skillId: skill.id } as const;

    await expect(core.setApprovalPolicy({ subject, policy: "ask" })).rejects.toThrow(/always ask/);
    // "Always run" only after the User has confirmed the warning.
    await expect(core.setApprovalPolicy({ subject, policy: "always" })).rejects.toThrow(
      /Confirm the risk warning/,
    );
    expect(await core.listApprovalPolicies()).toEqual([]);
    expect(
      await core.setApprovalPolicy({ subject, policy: "always", riskAccepted: true }),
    ).toMatchObject({
      subject,
      policy: "always",
      ownerName: "tide-tables",
    });

    await core.removeSkill(skill.id);
    expect(await core.listApprovalPolicies()).toEqual([]);
  });
});
