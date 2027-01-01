/**
 * Choosing Folders on a switched-on (ticked-only) CLI program through the core's public API:
 * - reads nothing of a kept-inside Folder while on "all";
 * - choosing a kept-inside Folder changes only what the program reads: tickedOnly, both consents,
 *   ~/.claude.json, and Skills stay identical before and after;
 * - after choosing Matter Alpha, the program reads Matter Alpha while a second kept-inside Folder
 *   (Matter Beta) stays unread;
 * - switching the program off and back on keeps the chosen Folders.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const CLAUDE_SETTINGS_BEFORE = '{"theme":"dark"}\n';

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function fakeRunner(): OwnAiRunner {
  return {
    choosesModes: (client: OwnAiClient) => client === "claude-code",
    installed: async (client: OwnAiClient) => client === "claude-code",
    preflightFresh: async () => true,
    status: async (client: OwnAiClient) =>
      client === "claude-code" ? { kind: "ready" } : { kind: "missing" },
    run: async () => ({ kind: "finished", reply: "Done." }),
    purge: async () => true,
  };
}

describe("switched-on CLI program Folder choices and kept-inside walls", () => {
  it("grants a kept-inside Folder without changing tickedOnly, consents, or files, keeps another wall unread, and survives off/on", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const shim = await buildAgentShim();

    await mkdir(join(home, ".claude"), { recursive: true });
    const claudeSettings = join(home, ".claude.json");
    await writeFile(claudeSettings, CLAUDE_SETTINGS_BEFORE);
    const skillFile = join(home, ".agents", "skills", "incarnamind", "SKILL.md");

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: fakeRunner(),
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });

    const alpha = await core.createLibraryGroup({
      name: "Matter Alpha",
      description: "",
      keepInside: true,
    });
    const beta = await core.createLibraryGroup({
      name: "Matter Beta",
      description: "",
      keepInside: true,
    });

    const alphaDraftPath = await writeSourceFile(
      sources,
      "Motion Draft.md",
      "Termination requires 60 days written notice delivered by courier.",
    );
    const alphaExhibitPath = await writeSourceFile(
      sources,
      "Exhibit A.md",
      "Clause 14.2 states that termination requires 60 days written notice delivered by courier.",
    );
    const betaMemoPath = await writeSourceFile(
      sources,
      "Beta Memo.md",
      "Private Matter Beta settlement figure.",
    );

    const [alphaDraft, alphaExhibit, betaMemo] = await addAndProcess(core, [
      alphaDraftPath,
      alphaExhibitPath,
      betaMemoPath,
    ]);
    if (!alphaDraft || !alphaExhibit || !betaMemo) {
      throw new Error("Expected all three test documents to be added.");
    }
    await core.assignDocumentGroup(alphaDraft.id, alpha.id);
    await core.assignDocumentGroup(alphaExhibit.id, alpha.id);
    await core.assignDocumentGroup(betaMemo.id, beta.id);
    const alphaNote = await core.createMind({ title: "Alpha Note", folderId: alpha.id });
    const betaNote = await core.createMind({ title: "Beta Note", folderId: beta.id });

    // Switch Claude Code on: starts on ALL_SHARED_ID ("all"), ticked-only, hosted consent only.
    const ticked = await core.setOwnAiProgram("claude-code", true);
    const pairing = ticked.pairings.find((each) => each.client === "claude-code");
    expect(pairing).toBeDefined();
    const pairingId = pairing?.id ?? "";
    expect(pairing?.folderIds).toEqual([ALL_SHARED_ID]);
    expect(ticked.tickedOnly).toEqual([pairingId]);
    expect(ticked.skills).toEqual([]);

    const consentSnapshot = async () =>
      (await core.listDataFlows())
        .filter((each) => each.flow.id === "agents" || each.flow.id === "hosted-agents")
        .map((each) => ({
          flow: each.flow.id,
          service: each.flow.service.id,
          consent: each.consent,
        }))
        .sort((a, b) => `${a.flow}:${a.service}`.localeCompare(`${b.flow}:${b.service}`));

    const consentsBefore = await consentSnapshot();
    expect(
      consentsBefore.some((each) => each.flow === "hosted-agents" && each.consent === "accepted"),
    ).toBe(true);
    expect(
      consentsBefore.some((each) => each.flow === "agents" && each.consent === "accepted"),
    ).toBe(false);

    // Before Matter Alpha is chosen, Claude Code reads nothing inside Matter Alpha or Matter Beta.
    expect(await core.listNoteAgents(alphaNote.id)).toEqual([]);
    expect(await core.listNoteAgents(betaNote.id)).toEqual([]);
    const beforeCheck = await core.checkItem({
      item: { kind: "file", documentId: alphaDraft.id },
    });
    expect(beforeCheck.kind).toBe("ask");

    // Choose Matter Alpha only via updateAgent (the same call Settings › AI Folders… makes).
    const updated = await core.updateAgent(pairingId, { folderIds: [alpha.id] });
    expect(updated.folderIds).toEqual([alpha.id]);

    // Choosing a Folder keeps tickedOnly, both consents, ~/.claude.json, and Skills unchanged.
    const afterUpdate = await core.getAgents();
    expect(afterUpdate.tickedOnly).toEqual([pairingId]);
    expect(afterUpdate.enabled).toBe(false);
    expect(afterUpdate.skills).toEqual([]);
    expect(await consentSnapshot()).toEqual(consentsBefore);
    expect(await readFile(claudeSettings, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // Now Claude Code reads Matter Alpha (its Note and its files), while Matter Beta stays unread.
    expect((await core.listNoteAgents(alphaNote.id)).map((each) => each.id)).toEqual([pairingId]);
    expect(await core.listNoteAgents(betaNote.id)).toEqual([]);
    expect(alphaExhibit.id).toBeTruthy();

    const alphaCheck = await core.checkItem({
      item: { kind: "file", documentId: alphaDraft.id },
    });
    expect(alphaCheck.kind).toBe("own-ai");

    const betaCheck = await core.checkItem({
      item: { kind: "file", documentId: betaMemo.id },
    });
    expect(betaCheck.kind).toBe("ask");

    // Switched off, then on again: the chosen Folder (Matter Alpha) stays.
    const off = await core.setOwnAiProgram("claude-code", false);
    expect(off.hostedEnabled).toEqual([]);
    expect(off.pairings.find((each) => each.id === pairingId)?.folderIds).toEqual([alpha.id]);

    const onAgain = await core.setOwnAiProgram("claude-code", true);
    expect(onAgain.hostedEnabled).toEqual(["claude-code"]);
    expect(onAgain.tickedOnly).toEqual([pairingId]);
    expect(onAgain.pairings.find((each) => each.id === pairingId)?.folderIds).toEqual([alpha.id]);
    expect((await core.listNoteAgents(alphaNote.id)).map((each) => each.id)).toEqual([pairingId]);
    expect(await core.listNoteAgents(betaNote.id)).toEqual([]);
  });
});
