import { describe, expect, it } from "vitest";
import type { AgentClient, AgentClientId, AgentPairing } from "../../src/core/api";
import {
  blocksContinue,
  firstTicked,
  foundApps,
  hasOptionalWindowSetup,
  monogram,
  shownApps,
  stillNeedsUser,
} from "../../src/renderer/src/components/firstRun/yourAiList";

/**
 * First run's Your AI list (#3791): the apps found on this computer in the order the step shows
 * them, the one ticked as it opens, and when an app connected still needs the User.
 */

const client = (
  id: AgentClientId,
  installed = true,
  extra: Partial<AgentClient> = {},
): AgentClient => ({
  id,
  name: id,
  otherNames: [],
  chat: false,
  installed,
  setup: "file",
  skillPath: null,
  ...extra,
});

const pairing = (client: string, lastUsedAt: string | null = null): AgentPairing => ({
  id: `pairing-${client}`,
  name: client,
  folderIds: [],
  client,
  propose: true,
  lastUsedAt,
  createdAt: "2026-11-25T00:00:00.000Z",
});

describe("the apps found", () => {
  // protects=the step leads with the apps whose definition enables Note conversations, then chat apps, then the rest in catalog order; fails_when=the list's own order or an app not found leads or a noteConversation CLI is left behind non-chat apps
  it("leads with noteConversation apps, then chat apps, then the rest in the list's order", () => {
    const clients = [
      client("claude-desktop", true, { chat: true }),
      client("cursor"),
      client("claude-code", true, { noteConversation: true }),
      client("zed", false),
      client("codex", true, { chat: true, noteConversation: true }),
      client("vscode"),
      client("opencode", true, { noteConversation: true }),
      client("other"),
    ];
    expect(foundApps(clients, false).map((each) => each.id)).toEqual([
      "claude-code",
      "codex",
      "opencode",
      "claude-desktop",
      "cursor",
      "vscode",
    ]);
  });

  // protects=any client with noteConversation leads in first run without being hardcoded in yourAiList.ts (#4049); fails_when=a new noteConversation client stays folded behind chat or editor apps
  it("leads with any app whose definition sets noteConversation", () => {
    const clients = [
      client("claude-desktop", true, { chat: true }),
      client("cursor"),
      client("vscode"),
      client("gemini-cli", true, { noteConversation: true }),
    ];
    expect(foundApps(clients, false).map((each) => each.id)).toEqual([
      "gemini-cli",
      "claude-desktop",
      "cursor",
      "vscode",
    ]);
  });

  // protects=Claude Code counts as found once the one-press install put it here, before the apps are read again; fails_when=the installed Claude Code is missing from the list
  it("counts Claude Code once it is installed here, though the list hasn't found it yet", () => {
    const clients = [
      client("claude-desktop", true, { chat: true }),
      client("claude-code", false, { noteConversation: true }),
    ];
    expect(foundApps(clients, false).map((each) => each.id)).toEqual(["claude-desktop"]);
    expect(foundApps(clients, true).map((each) => each.id)).toEqual([
      "claude-code",
      "claude-desktop",
    ]);
  });

  // protects=an app Connect would connect is always in sight: a ticked app the list re-read past the first three stays shown, not folded under "N more found"; fails_when=a ticked row is folded out of sight and still connected
  it("never folds a ticked app out of sight", () => {
    const clients = [
      client("claude-desktop", true, { chat: true }),
      client("claude-code", true, { noteConversation: true }),
      client("codex", true, { chat: true, noteConversation: true }),
      client("cursor"),
      client("zed"),
    ];
    const found = foundApps(clients, false);
    expect(shownApps(found, new Set(), false).map((each) => each.id)).toEqual([
      "claude-code",
      "codex",
      "claude-desktop",
    ]);
    expect(shownApps(found, new Set(["zed"]), false).map((each) => each.id)).toEqual([
      "claude-code",
      "codex",
      "claude-desktop",
      "zed",
    ]);
    expect(shownApps(found, new Set(), true)).toHaveLength(5);
  });

  // protects=only one app is ticked as the step opens, and none for a User who came back with one connected; fails_when=every app starts ticked, or a connected app is ticked again
  it("ticks the first not yet connected, and none once one is connected", () => {
    const found = foundApps(
      [
        client("claude-desktop", true, { chat: true }),
        client("claude-code", true, { noteConversation: true }),
      ],
      false,
    );
    expect(firstTicked(found, [])).toBe("claude-code");
    expect(firstTicked(found, [pairing("claude-code")])).toBeNull();
    expect(firstTicked([], [])).toBeNull();
  });
});

describe("an app connected", () => {
  // protects=the step moves on only once every app chosen works, and stays while one waits for its own Install or a line to paste; fails_when=an app waiting for the User reads as ready, or one written to its settings reads as waiting
  it("still needs the User until its Install is pressed or its line is pasted", () => {
    const waiting = pairing("claude-desktop");
    expect(stillNeedsUser({ kind: "wrote", path: "/home/.claude.json" }, undefined, [])).toBe(
      false,
    );
    expect(stillNeedsUser({ kind: "opened", how: "bundle" }, waiting, [waiting.id])).toBe(true);
    expect(stillNeedsUser({ kind: "opened", how: "bundle" }, waiting, [])).toBe(false);
    const pasted = {
      kind: "copy",
      how: "command",
      text: "claude mcp add",
      shown: "claude mcp add",
      skill: "",
    } as const;
    expect(stillNeedsUser(pasted, pairing("opencode"), [])).toBe(true);
    expect(stillNeedsUser(pasted, pairing("opencode", "2026-11-25T01:00:00.000Z"), [])).toBe(false);
  });

  // protects=every command-line AI whose Note conversation needs no set-up leaves Continue on once its command is installed, while command-line AIs without Note-conversation support (or an uninstalled CLI) still block Continue (#3968); fails_when=OpenCode/Claude Code/Codex CLI stay blocked on copy, an uninstalled CLI or ChatGPT.app-only Codex unblocks Continue, or Gemini CLI / OpenClaw / Qwen Code unblock Continue
  it("treats copy setup as optional only for installed Note-conversation CLIs", () => {
    const commandCopy = {
      kind: "copy",
      how: "command",
      text: "opencode mcp add",
      shown: "opencode mcp add",
      skill: "",
    } as const;
    const settingsCopy = {
      kind: "copy",
      how: "settings",
      text: "[mcp_servers.incarnamind]",
      shown: "[mcp_servers.incarnamind]",
      skill: "",
    } as const;

    // Installed Note-conversation CLIs: optional own-window setup, Continue ON.
    for (const [id, result] of [
      ["opencode", commandCopy],
      ["claude-code", commandCopy],
      ["codex", settingsCopy],
    ] as const) {
      const ready = client(id, true, { noteConversation: true, noteConversationReady: true });
      const fresh = pairing(id, null);
      expect(hasOptionalWindowSetup(ready, result, fresh, []), id).toBe(true);
      expect(blocksContinue(ready, result, fresh, []), id).toBe(false);

      // Once the external window has connected, neither optional nor blocking remains.
      const used = pairing(id, "2026-11-29T00:00:00.000Z");
      expect(hasOptionalWindowSetup(ready, result, used, []), `${id} used`).toBe(false);
      expect(blocksContinue(ready, result, used, []), `${id} used`).toBe(false);
    }

    // Uninstalled Note-conversation CLI (or ChatGPT.app without codex CLI): blocks Continue.
    const uninstalledOpenCode = client("opencode", false, {
      setup: "command",
      noteConversation: true,
      noteConversationReady: false,
    });
    expect(hasOptionalWindowSetup(uninstalledOpenCode, commandCopy, pairing("opencode"), [])).toBe(
      false,
    );
    expect(blocksContinue(uninstalledOpenCode, commandCopy, pairing("opencode"), [])).toBe(true);

    const chatGptAppOnly = client("codex", true, {
      noteConversation: true,
      noteConversationReady: false,
    });
    expect(hasOptionalWindowSetup(chatGptAppOnly, settingsCopy, pairing("codex"), [])).toBe(false);
    expect(blocksContinue(chatGptAppOnly, settingsCopy, pairing("codex"), [])).toBe(true);

    // Other command-line AIs without direct Note conversations still block Continue.
    for (const id of ["openclaw", "gemini-cli", "qwen-code"] as const) {
      const otherCli = client(id, true, { setup: "command" });
      expect(hasOptionalWindowSetup(otherCli, commandCopy, pairing(id), []), id).toBe(false);
      expect(blocksContinue(otherCli, commandCopy, pairing(id), []), id).toBe(true);
    }

    // One-press installed Claude Code counts as noteConversationReady before the next client list read.
    const [promoted] = foundApps(
      [client("claude-code", false, { noteConversation: true, noteConversationReady: false })],
      true,
    );
    expect(promoted?.installed).toBe(true);
    expect(promoted?.noteConversationReady).toBe(true);
  });
});

describe("an app's mark", () => {
  it("takes the first letters of its name, two at most", () => {
    expect(monogram("Claude Code")).toBe("CC");
    expect(monogram("Claude")).toBe("C");
    expect(monogram("ChatGPT app and Codex")).toBe("C");
    expect(monogram("VS Code")).toBe("VC");
  });
});
