import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import { CHAT_FLOW_SENDS } from "../../src/core/providers/chat";
import {
  logFileIn,
  
  testProcesses,
  tideServer,
  waitForState,
} from "../helpers/connectors";
import {  createTempDataFolder, nextEvent, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import {  scriptedModel, scriptedModels } from "../helpers/models";
import { importSkill, simpleSkillMd, writeFolder } from "../helpers/skills";



/**
 * A core with a local chat model (no chat consent), the tiny server as a
 * ready Connector, and a Mind. Connecting it allows its Tool calls
 * (ADR-0022); `unasked`, it is as one connected before that left it.
 */
async function setUp(model: MockLanguageModelV4, { unasked = false } = {}) {
  const dataDir = await createTempDataFolder();
  const models = scriptedModels(model);
  const core = startCore(dataDir, {
    createChatModel: models.createChatModel,
    processes: testProcesses(),
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const logFile = logFileIn(dataDir);
  const connector = await core.addConnector(tideServer(logFile));
  if (unasked) await core.revokeConsent("connectors", `connector:${connector.id}`);
  await waitForState(core, connector.id, "ready");
  const mind = await core.createMind({ title: "Tides" });
  const client = await connectToMind(core, mind.id);
  return { core, models, connector, logFile, mind, client };
}



describe("Answers use Connector Tools", { timeout: 30_000 }, () => {

  test("connecting it tells the Privacy page at once", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { processes: testProcesses() });
    const changed = nextEvent(core, "dataFlows.changed");

    const connector = await core.addConnector(tideServer(logFileIn(dataDir)));

    const connectors = (await changed).find((flow) => flow.id === "connectors");
    expect(connectors?.services).toEqual([
      expect.objectContaining({
        flow: expect.objectContaining({
          service: { id: `connector:${connector.id}`, name: "Tides" },
        }),
        consent: "accepted",
        chosen: true,
      }),
    ]);
  });







  test("a Skill's scripts can't be turned off: they ask, or always run", async () => {
    const { core } = await setUp(scriptedModel(() => ({ text: "No Tools needed." })));
    const skill = await importSkill(
      core,
      await writeFolder(await createTempDataFolder(), "tide-tables", {
        "SKILL.md": simpleSkillMd("tide-tables", "Read tide tables."),
      }),
    );

    await expect(
      core.setApprovalPolicy({
        subject: { kind: "skill-script", skillId: skill.id },
        policy: "off",
      }),
    ).rejects.toThrow('A Skill\'s scripts always ask unless set to "always".');
  });

});

describe("The chat flow with Connectors", { timeout: 30_000 }, () => {
  test("with a Connector on, a cloud chat provider is asked again, for Tool results", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "OK" }))).createChatModel,
      processes: testProcesses(),
    });
    await core.saveChatProvider({ kind: "openai", apiKey: "sk-test", modelId: "gpt-5.4-mini" });
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });

    const connector = await core.addConnector({ name: "Mine", command: "tide-cli-not-installed" });

    expect(await core.getChatReadiness()).toMatchObject({ ready: true, consent: "needed" });
    const chat = (await core.listDataFlows()).find((status) => status.flow.id === "chat");
    expect(chat?.flow.sends).toEqual([...CHAT_FLOW_SENDS, "tool-results"]);

    // Off again, chat sends what the User accepted.
    await core.setConnectorEnabled(connector.id, false);
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });
  });

  test("choosing a cloud provider with a Connector on doesn't allow Tool results, which its line doesn't name: the first Question asks", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "OK" }))).createChatModel,
      processes: testProcesses(),
    });
    await core.addConnector({ name: "Mine", command: "tide-cli-not-installed" });

    await core.saveChatProvider({ kind: "openai", apiKey: "sk-test", modelId: "gpt-5.4-mini" });

    expect(await core.getChatReadiness()).toMatchObject({ ready: true, consent: "needed" });
    const requested = nextEvent(core, "consent.requested");
    const prepared = core.prepareChatModel();
    const request = await requested;
    expect(request.newKinds).toEqual(["tool-results"]);
    await core.respondToConsent(request.requestId, true);
    await prepared;
    expect(await core.getChatReadiness()).toMatchObject({ consent: "accepted" });
  });

  test("Skills alone don't make it ask again: their Tools return only the Skills' own text", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "OK" }))).createChatModel,
    });
    await core.saveChatProvider({ kind: "openai", apiKey: "sk-test", modelId: "gpt-5.4-mini" });

    const sources = await createTempDataFolder();
    await importSkill(
      core,
      await writeFolder(sources, "tide-tables", {
        "SKILL.md": simpleSkillMd("tide-tables", "Read tide tables."),
      }),
    );

    expect(await core.getChatReadiness()).toMatchObject({ ready: true, consent: "accepted" });
    const chat = (await core.listDataFlows()).find((status) => status.flow.id === "chat");
    expect(chat?.flow.sends).toEqual([...CHAT_FLOW_SENDS]);
  });
});
