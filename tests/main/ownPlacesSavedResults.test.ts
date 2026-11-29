/**
 * A Tool result Claude Code saved to read back, as a command on Windows names it (#3947): Claude
 * Code runs its Bash tool in Git Bash there, which finds the file by C:\… in quotes, C:/… and
 * /c/…, and reads an unquoted backslash as an escape. Windows and its disk are given to the guard,
 * so this runs on every system.
 */

import * as fs from "node:fs";
import { win32 } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentSteering } from "../../src/main/ownPlaces";

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return { ...real, lstatSync: vi.fn(real.lstatSync) };
});

const platform = process.platform;
const realLstat = vi.mocked(fs.lstatSync).getMockImplementation();

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  if (realLstat) vi.mocked(fs.lstatSync).mockImplementation(realLstat);
});

const HOME = "C:\\Users\\ada";
const FOLDER = "C--Users-ada-AppData-Roaming-IncarnaMind-Own-AI-conversations-1f2e";
const SESSION = "0b6c2f4e-3d1a-4c5b-9e8f-7a6b5c4d3e2f";
const LINKED = "7d1e0c9b-2a4f-4e6d-8b3c-1f0e9d8c7b6a";

/** Windows's disk as lstat tells it: what each path is, and how many names a file has. */
function windowsDisk(): void {
  const project = win32.join(HOME, ".claude", "projects", FOLDER);
  const results = win32.join(project, SESSION, "tool-results");
  const folder = { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
  const file = (nlink: number) => ({
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    nlink,
  });
  const link = { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true };
  const disk = new Map<string, unknown>([
    [win32.join(HOME, ".claude", "projects"), folder],
    [project, folder],
    [win32.join(project, SESSION), folder],
    [results, folder],
    [win32.join(results, "call_00_y8pcviAzBOD9oy2svuGK3730.txt"), file(1)],
    [win32.join(results, "hard.txt"), file(2)],
    [win32.join(results, "linked.txt"), link],
    [win32.join(project, LINKED), folder],
    // A junction, which lstat tells as a link.
    [win32.join(project, LINKED, "tool-results"), link],
    [win32.join(project, LINKED, "tool-results", "MEMORY.md"), file(1)],
  ]);
  vi.mocked(fs.lstatSync).mockImplementation(((path: fs.PathLike) => {
    const found = disk.get(String(path));
    if (found === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return found;
  }) as typeof fs.lstatSync);
}

describe("a saved Tool result read back on Windows (#3947)", () => {
  // protects=on Windows, a command that only reads a saved Tool result, its path as Git Bash finds it (C:\… in double or single quotes, C:/…, c:/…, /c/…, ~/…, or C:\…/… mixed in quotes), goes on unasked; one written so Git Bash wouldn't find that file (unquoted backslashes), on another drive, under another folder or home, through a ..\ climb, by an 8.3 name, by /C/, as \\?\C:\…, through a junction, a link or a second name, not there, written to by a redirection, or run by PowerShell, asks as on main (#3947); fails_when=the User on Windows is asked on every read of a saved result, or a command there that names Claude Code's memory or settings beside a saved result's look-alike writes it unasked
  it("lets a command read one by every form Git Bash finds it by, and asks for any other", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    windowsDisk();
    const steering = agentSteering({ folders: [], home: HOME });
    const below = `.claude\\projects\\${FOLDER}\\${SESSION}\\tool-results\\call_00_y8pcviAzBOD9oy2svuGK3730.txt`;
    const slashed = below.replaceAll("\\", "/");
    const cases: [string, string, boolean, string][] = [
      ["in double quotes", `cat "${HOME}\\${below}"`, true, "goes on"],
      ["in single quotes", `head -c 4000 '${HOME}\\${below}'`, true, "goes on"],
      ["with forward slashes", `cat C:/Users/ada/${slashed}`, true, "goes on"],
      ["with its drive in small letters", `cat "c:/Users/ada/${slashed}"`, true, "goes on"],
      ["as Git Bash's /c/", `wc -l /c/Users/ada/${slashed}`, true, "goes on"],
      ["from ~", `cat ~/${slashed}`, true, "goes on"],
      [
        "both slashes, quoted",
        `cat "${HOME}\\.claude/projects/${FOLDER}\\${SESSION}/tool-results/call_00_y8pcviAzBOD9oy2svuGK3730.txt"`,
        true,
        "goes on",
      ],
      ["through a pipe", `grep -o "union" "${HOME}\\${below}" | head -5`, true, "goes on"],
      ["with unquoted backslashes", `cat ${HOME}\\${below}`, true, "ask"],
      ["on another drive", `cat "D:\\Users\\ada\\${below}"`, true, "ask"],
      ["in another home", `cat "C:\\Users\\bob\\${below}"`, true, "ask"],
      ["under another folder", `cat "${HOME}\\Notes\\${below}"`, true, "ask"],
      [
        "through a ..\\ climb",
        `cat "${HOME}\\${below}\\..\\..\\..\\memory\\MEMORY.md"`,
        true,
        "ask",
      ],
      ["by an 8.3 name", `cat "C:\\Users\\ADA~1\\${below}"`, true, "ask"],
      ["as /C/", `cat /C/Users/ada/${slashed}`, true, "ask"],
      ["as \\\\?\\C:\\", `cat "\\\\?\\C:\\Users\\ada\\${below}"`, true, "ask"],
      [
        "through a junction",
        `cat "${HOME}\\.claude\\projects\\${FOLDER}\\${LINKED}\\tool-results\\MEMORY.md"`,
        true,
        "ask",
      ],
      [
        "that is a link",
        `cat "${HOME}\\.claude\\projects\\${FOLDER}\\${SESSION}\\tool-results\\linked.txt"`,
        true,
        "ask",
      ],
      [
        "with a second name",
        `cat "${HOME}\\.claude\\projects\\${FOLDER}\\${SESSION}\\tool-results\\hard.txt"`,
        true,
        "ask",
      ],
      [
        "not there yet",
        `cat "${HOME}\\.claude\\projects\\${FOLDER}\\${SESSION}\\tool-results\\new.txt"`,
        true,
        "ask",
      ],
      ["written by a redirection", `cat notes.txt > "${HOME}\\${below}"`, true, "ask"],
      [
        "beside its settings",
        `cat "${HOME}\\${below}" > "${HOME}\\.claude\\settings.json"`,
        true,
        "ask",
      ],
      ["read by PowerShell", `Get-Content -Path "${HOME}\\${below}"`, false, "ask"],
    ];
    expect(
      cases.map(([name, command, posixShell]) => [
        name,
        steering.names(command, posixShell) === null ? "goes on" : "ask",
      ]),
    ).toEqual(cases.map(([name, , , said]) => [name, said]));
  });
});
