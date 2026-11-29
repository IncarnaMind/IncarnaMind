/**
 * A Tool result Claude Code saved to read back, as a command on Windows names it (#3947): Claude
 * Code runs its Bash tool in Git Bash there, which finds the file by C:\… in quotes, C:/… and
 * /c/…, and reads an unquoted backslash as an escape; and the lookups the guard makes on its way to
 * one, by Windows's and a POSIX system's paths. The system and its disk are given to the guard, so
 * this runs on every system.
 */

import * as fs from "node:fs";
import { posix, win32 } from "node:path";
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
const SAVED = [
  ".claude",
  "projects",
  FOLDER,
  SESSION,
  "tool-results",
  "call_00_y8pcviAzBOD9oy2svuGK3730.txt",
];

/**
 * A disk as lstat tells it from `home`: what each path is, and how many names a file has. The
 * folder `linked` names is a link, with what it leads to still found below it.
 */
function fakeDisk(paths: typeof win32 = win32, home = HOME, linked = ""): void {
  const at = (...parts: string[]) => paths.join(home, ...parts);
  const project = [".claude", "projects", FOLDER];
  const results = [...project, SESSION, "tool-results"];
  const folder = { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
  const file = (nlink: number) => ({
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    nlink,
  });
  const link = { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true };
  const disk = new Map<string, unknown>([
    [at(".claude"), folder],
    [at(".claude", "projects"), folder],
    [at(...project), folder],
    [at(...project, SESSION), folder],
    [at(...results), folder],
    [at(...SAVED), file(1)],
    [at(...results, "hard.txt"), file(2)],
    [at(...results, "linked.txt"), link],
    [at(...project, LINKED), folder],
    // A junction, which lstat tells as a link.
    [at(...project, LINKED, "tool-results"), link],
    [at(...project, LINKED, "tool-results", "MEMORY.md"), file(1)],
  ]);
  if (linked) disk.set(at(...linked.split("/")), link);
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
    fakeDisk();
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

  // protects=the guard looks at each folder of a saved result's path from the home down, ~/.claude first, before anything below it, so no lookup goes through a link, which on Windows may lead to another computer before the User answers; a linked ~/.claude or project folder asks as on main, and an ordinary read by Windows's and a POSIX system's paths still goes on (#3947); fails_when=a lookup passes through a folder not yet seen as a plain one, or a read through a linked folder goes on unasked
  it("looks at each folder from the home down before anything below it, and asks through a link", () => {
    const ON = { win32: [win32, HOME], linux: [posix, "/home/ada"] } as const;
    const windows = `cat "${HOME}\\${SAVED.join("\\")}"`;
    const fromHome = `cat ~/${SAVED.join("/")}`;
    const project = `.claude/projects/${FOLDER}`;
    const cases: [
      name: string,
      system: keyof typeof ON,
      command: string,
      linked: string,
      said: string,
      lookups: number,
    ][] = [
      ["Windows, an ordinary read", "win32", windows, "", "goes on", 6],
      ["Windows, a linked project folder", "win32", windows, project, "ask", 3],
      ["Windows, a linked .claude", "win32", windows, ".claude", "ask", 1],
      ["POSIX, an ordinary read", "linux", `cat /home/ada/${SAVED.join("/")}`, "", "goes on", 6],
      ["POSIX, an ordinary read from ~", "linux", fromHome, "", "goes on", 6],
      ["POSIX, a linked project folder", "linux", fromHome, project, "ask", 3],
      ["POSIX, a linked .claude", "linux", fromHome, ".claude", "ask", 1],
    ];
    expect(
      cases.map(([name, system, command, linked]) => {
        const [paths, home] = ON[system];
        Object.defineProperty(process, "platform", { value: system });
        fakeDisk(paths, home, linked);
        const steering = agentSteering({ folders: [], home });
        vi.mocked(fs.lstatSync).mockClear();
        const said = steering.names(command, true) === null ? "goes on" : "ask";
        return [name, said, vi.mocked(fs.lstatSync).mock.calls.map(([path]) => String(path))];
      }),
    ).toEqual(
      cases.map(([name, system, , , said, count]) => {
        const [paths, home] = ON[system];
        const looked = SAVED.slice(0, count).map((_, at) =>
          paths.join(home, ...SAVED.slice(0, at + 1)),
        );
        return [name, said, looked];
      }),
    );
  });
});
