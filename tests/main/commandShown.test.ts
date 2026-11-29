/**
 * A command as the card shows it (#3942): the User's home folder written as "~" wherever the
 * command names it whole, for Claude Code, Codex and OpenCode alike, while the command answered is
 * the one the AI sent; and the path Claude Code's sandbox stopped, by its place.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionOf, questionOf } from "../../src/main/claudeCodeAsks";
import { type Asking, questionOf as codexQuestionOf } from "../../src/main/codexAsks";
import { questionOfOpenCode } from "../../src/main/opencodeAsks";
import { agentSteering, type Places, shownFromHome } from "../../src/main/ownPlaces";

const HOME = "/Users/kestrel";
const FOLDER = "/data/conversations/c1";
const places: Places = { folders: [FOLDER], home: HOME, codexHome: join(HOME, ".codex") };

describe("the home folder in a command the card shows", () => {
  // protects=the home folder reads as ~ wherever the command names it whole, and only there; fails_when=the card shows the User's whole home path, or turns another folder that starts with it into ~
  it("is ~ wherever the command names it whole", () => {
    expect(shownFromHome(`ls -la "${HOME}/Documents/Kestrel Bay"`, places)).toEqual({
      shown: `ls -la "~/Documents/Kestrel Bay"`,
    });
    expect(shownFromHome(`cp ${HOME}/a.md ${HOME}/b.md && cd ${HOME}`, places)).toEqual({
      shown: "cp ~/a.md ~/b.md && cd ~",
    });
    expect(shownFromHome(`NOTES=${HOME}/notes (cd ${HOME}/board)`, places)).toEqual({
      shown: "NOTES=~/notes (cd ~/board)",
    });
    for (const other of [
      `ls ${HOME}2/Documents`,
      `ls ${HOME}-old`,
      `ls /backup${HOME}/Documents`,
      "ls ~/Documents",
    ]) {
      expect(shownFromHome(other, places)).toEqual({});
    }
    expect(shownFromHome(`ls ${HOME}`, { ...places, home: "" })).toEqual({});
  });

  it("matches the home folder's case as the system does", () => {
    const shouted = shownFromHome("ls /USERS/KESTREL/Documents", places);
    expect(shouted).toEqual(process.platform === "linux" ? {} : { shown: "ls ~/Documents" });
  });

  // protects=each AI's command card carries the shortened command to show and the whole command it answers; fails_when=one of Claude Code, Codex or OpenCode shows the home path whole, or the value answered loses the home path
  it("is shown by Claude Code's, Codex's and OpenCode's cards alike", () => {
    const command = `grep -rn ferry ${HOME}/Documents/board`;
    const shown = "grep -rn ferry ~/Documents/board";
    expect(actionOf("Bash", { command }, places)).toMatchObject({ value: command, shown });
    const asking: Asking = {
      places,
      steering: agentSteering(places),
      files: () => undefined,
      sandboxed: true,
    };
    const codex = codexQuestionOf(
      "item/commandExecution/requestApproval",
      {
        kind: "command",
        itemId: "exec-1",
        command: `/bin/zsh -lc '${command}'`,
        cwd: FOLDER,
        availableDecisions: ["accept", "cancel"],
      },
      asking,
    );
    expect(codex?.action).toMatchObject({ value: command, shown });
    const opencode = questionOfOpenCode(
      { options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }] },
      { toolCallId: "call-1", name: "shell", kind: "execute", rawInput: { command } },
      places,
      agentSteering(places),
      "incarnamind_note",
    );
    expect(opencode?.action).toMatchObject({ value: command, shown });
  });
});

describe("the path Claude Code's sandbox stopped", () => {
  // protects=a blocked path reaches the card by its place from home, for the facts line to name (#3942); fails_when=Claude Code's blocked_path is dropped, or shown as the whole home path
  it("reaches the card by its place", () => {
    const asked = questionOf(
      {
        tool_name: "Bash",
        tool_use_id: "toolu-1",
        input: { command: "cat ~/Library/Mail/inbox", description: "Read the inbox" },
        blocked_path: join(HOME, "Library", "Mail"),
      },
      places,
    );
    expect(asked?.action).toMatchObject({
      kind: "command",
      value: "cat ~/Library/Mail/inbox",
      description: "Read the inbox",
      blocked: join("~", "Library", "Mail"),
    });
  });
});
