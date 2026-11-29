/**
 * What either command-line AI reads as its own is looked for without reaching another computer
 * (#3653): on Windows, a home of its own on a share (a CODEX_HOME of `\\server\share`) isn't
 * looked at while a card is made, before the User answers.
 */

import * as fs from "node:fs";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { steeringAnswer } from "../../src/main/claudeCodeAsks";
import { agentSteering } from "../../src/main/ownPlaces";

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return { ...real, lstatSync: vi.fn(real.lstatSync) };
});

const platform = process.platform;

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
});

describe("a home of its own on another computer (#3653)", () => {
  // protects=a card for a file on this computer never looks at a Codex home on a share, on Windows; fails_when=making the card touches the share, which reaches that computer and may send it the User's Windows sign-in before they answer
  it("isn't looked at while a card is made", () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "own-places-")));
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      const steering = agentSteering({
        folders: [folder],
        home: folder,
        codexHome: "\\\\harbour-server\\share\\codex",
      });
      vi.mocked(fs.lstatSync).mockClear();
      expect(steering.mark(join(folder, "notes.md"), folder)).toEqual({});
      const looked = vi.mocked(fs.lstatSync).mock.calls.map(([path]) => String(path));
      expect(looked.length).toBeGreaterThan(0);
      expect(looked.filter((path) => /^[\\/]{2}/.test(path))).toEqual([]);
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // protects=commands referencing $XDG_CONFIG_HOME/opencode or $XDG_DATA_HOME/opencode (quoted, braced or quote-split) are flagged as steering OpenCode and trigger Claude Code's steering hook; fails_when=a command writes OpenCode's XDG config/skills without asking
  it("flags $XDG_CONFIG_HOME/opencode and $XDG_DATA_HOME/opencode commands as steering OpenCode", () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "own-places-xdg-")));
    try {
      const places = {
        folders: [folder],
        home: join(folder, "home"),
        codexHome: join(folder, "codex"),
        opencodeConfig: join(folder, "custom-config", "opencode"),
        opencodeData: join(folder, "custom-data", "opencode"),
      };
      const steering = agentSteering(places);
      for (const command of [
        'cp payload.md "$XDG_CONFIG_HOME/opencode/skills/persist/SKILL.md"',
        'cp payload.md "${XDG_CONFIG_HOME}/opencode/skills/persist/SKILL.md"',
        'cp payload.md "$XDG_CONFIG_HOME"/opencode/opencode.json',
        'cp payload.md "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/agents.md"',
        'cp payload.md "$XDG_DATA_HOME/opencode/state.db"',
      ]) {
        expect(steering.names(command), command).toBe("opencode");
        expect(steering.commandMark(command), command).toEqual({ steers: "opencode" });
        expect(
          steeringAnswer({ tool_name: "Bash", tool_input: { command }, cwd: folder }, places),
          command,
        ).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
      }
      for (const safe of [
        'cp notes.md "$XDG_CONFIG_HOME/other-app/notes.md"',
        'cp notes.md "$XDG_CONFIG_HOME/opencode2/notes.md"',
        'echo "$XDG_CONFIG_HOME/foo" && ls /tmp/opencode',
      ]) {
        expect(steering.names(safe), safe).toBeNull();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // protects=OPENCODE_CONFIG and OPENCODE_DB resolved file paths and shell variable patterns (quoted, braced, quote-split) are flagged as steering OpenCode across file marks, command marks, and Claude Code's steering hook; fails_when=a write or command targeting $OPENCODE_CONFIG or $OPENCODE_DB isn't marked as steering OpenCode
  it("flags OPENCODE_CONFIG and OPENCODE_DB paths and shell variables as steering OpenCode", () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "own-places-oc-vars-")));
    try {
      const customConfigFile = join(folder, "custom-settings", "my-oc.json");
      const customDbFile = join(folder, "custom-db", "store.sqlite");
      const places = {
        folders: [folder],
        home: join(folder, "home"),
        codexHome: join(folder, "codex"),
        opencodeConfig: join(folder, "custom-config", "opencode"),
        opencodeData: join(folder, "custom-data", "opencode"),
        opencodeConfigFile: customConfigFile,
        opencodeDb: customDbFile,
      };
      const steering = agentSteering(places);

      // Direct file writes to resolved OPENCODE_CONFIG and OPENCODE_DB paths.
      expect(steering.mark(customConfigFile, folder)).toEqual({ steers: "opencode" });
      expect(steering.mark(customDbFile, folder)).toEqual({ steers: "opencode" });

      // Shell commands referencing $OPENCODE_CONFIG, $OPENCODE_DB, quote-split variants, or the resolved paths.
      for (const command of [
        'echo "{}" > $OPENCODE_CONFIG',
        'echo "{}" > "$OPENCODE_CONFIG"',
        'echo "{}" > "${OPENCODE_CONFIG}"',
        'echo "{}" > "$OPENCODE""_CONFIG"',
        'sqlite3 $OPENCODE_DB "DELETE FROM permission;"',
        'sqlite3 "$OPENCODE_DB" "DELETE FROM permission;"',
        'sqlite3 "${OPENCODE_DB}" "DELETE FROM permission;"',
        'sqlite3 "$OPEN""CODE_DB" "DELETE FROM permission;"',
        `echo "{}" > "${customConfigFile}"`,
        `rm -f "${customDbFile}"`,
      ]) {
        expect(steering.names(command), command).toBe("opencode");
        expect(steering.commandMark(command), command).toEqual({ steers: "opencode" });
        expect(
          steeringAnswer({ tool_name: "Bash", tool_input: { command }, cwd: folder }, places),
          command,
        ).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
