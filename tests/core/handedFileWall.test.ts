/**
 * A file the User's own AI hands over is filed by the walls as they are when it is filed (#2250):
 * a Folder that starts keeping its work inside while the file is read is no longer reached, so
 * nothing lands in it. Through an outside agent's Tools, as the app serves them.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { CanvasFiles } from "../../src/core/adapters";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

/** Holds the agent's file while it is read, until `release`. */
function heldReading() {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const reading = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { released, release: () => release(), reading, reached: () => reached() };
}

async function handingOver(switchWall: boolean) {
  const held = heldReading();
  const keptFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const canvasFiles: CanvasFiles = {
    ...keptFiles,
    readNamed: async (path, maxBytes) => {
      held.reached();
      await held.released;
      return keptFiles.readNamed(path, maxBytes);
    },
  };
  const { core } = await startAgentsCore(replyingModel(), { canvasFiles });
  const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
  const legal = await core.createLibraryGroup({
    name: "Legal",
    description: "",
    parentId: coast.id,
  });
  await core.setAgentsEnabled(true);
  const writer = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(writer.launch);
  const files = await createSourceFolder();
  const path = await writeSourceFile(files, "Lease.pdf", buildPdf([{ lines: ["The lease."] }]));

  const asked = agent.callTool({
    name: "hand_over_file",
    arguments: { path, folderId: legal.id },
  });
  await held.reading;
  if (switchWall) {
    await core.updateLibraryGroup(legal.id, {
      name: "Legal",
      description: "",
      parentId: coast.id,
      keepInside: true,
    });
  }
  held.release();
  const result = (await asked) as { isError?: boolean; content?: { text?: string }[] };
  const all = await core.listDocuments();
  const { assignments } = await core.getLibrary();
  const inLegal = all.filter((each) =>
    assignments.some((at) => at.documentId === each.id && at.groupId === legal.id),
  );
  return { result, inLegal, all };
}

describe("a file the User's own AI hands over", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("lands in no Folder that started keeping its work inside while the file was read", async () => {
    const { result, inLegal, all } = await handingOver(true);
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toBe(translate("en", "agents.handOver.notFound"));
    expect(inLegal).toEqual([]);
    expect(all).toEqual([]);
  });

  it("control: with no wall switched on, it lands in the Folder it was handed to", async () => {
    const { result, inLegal } = await handingOver(false);
    expect(result.isError).not.toBe(true);
    expect(inLegal.map((each) => each.name)).toEqual(["Lease"]);
  });
});
