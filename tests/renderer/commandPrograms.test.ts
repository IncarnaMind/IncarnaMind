/**
 * The programs the card for a command names on its second line (#3942): the first word of each of
 * the command's parts and of the commands written inside it, read from its words alone, and whether
 * some of it runs code its words don't show.
 */
import { describe, expect, test } from "vitest";
import { programsOf } from "../../src/renderer/src/components/noteAsk/commandPrograms";

const names = (command: string) =>
  programsOf(command).programs.map(({ name, admin }) => (admin ? `${name} (admin)` : name));
const unread = (command: string) => programsOf(command).unread;

describe("programsOf", () => {
  test("one program, with its arguments", () => {
    expect(programsOf("ls -la ~/Documents")).toEqual({
      programs: [{ name: "ls", admin: false }],
      unread: false,
    });
  });

  // protects=every part of a pipe or a chain is named, so the card never says less than the command runs (#3942); fails_when=a program after a pipe, &&, || or ; goes unnamed
  test("each part of a pipe, of && and || chains and of ; lists, each program once", () => {
    expect(names("cat notes.md | grep ferry | sort | uniq -c")).toEqual([
      "cat",
      "grep",
      "sort",
      "uniq",
    ]);
    expect(names("npm ci && npm test || echo failed")).toEqual(["npm", "echo"]);
    expect(names("jq -c . a.txt; jq . b.txt")).toEqual(["jq"]);
    expect(unread("cat notes.md | grep ferry | sort | uniq -c")).toBe(false);
  });

  test("a pipe or a ; inside quotes splits nothing", () => {
    expect(names(`jq -c '[.citations[] | select(.check != "found")] | length' "a; b.txt"`)).toEqual(
      ["jq"],
    );
    expect(names(`echo "one | two && three"`)).toEqual(["echo"]);
  });

  test("a program by its quoted path is named by its last part", () => {
    expect(names(`"/Applications/Harbour Desk.app/Contents/MacOS/harbour desk" --sync`)).toEqual([
      "harbour desk",
    ]);
    expect(names("./scripts/late_crossings.py --weekdays")).toEqual(["late_crossings.py"]);
  });

  test("variables set for it, env and the like lead to the program", () => {
    expect(names("LANG=C TZ=UTC date")).toEqual(["date"]);
    expect(names("env -i PATH=/usr/bin VAR=1 python3 -V")).toEqual(["python3"]);
    expect(names("nohup node server.js &")).toEqual(["node"]);
    expect(names("timeout -s KILL 30 make test")).toEqual(["make"]);
    expect(names("nice -n 10 tar -czf out.tgz out")).toEqual(["tar"]);
    expect(names("source ./env.sh && make")).toEqual(["env.sh", "make"]);
  });

  test("sudo and doas lead to the program, which runs as administrator", () => {
    expect(names("sudo rm -rf /var/cache/harbour")).toEqual(["rm (admin)"]);
    expect(names("sudo -u kestrel -H make install")).toEqual(["make (admin)"]);
    expect(names("doas -u kestrel rm out.txt")).toEqual(["rm (admin)"]);
  });

  // protects=the commands inside $( ), backticks and <( ) are named too (#3942); fails_when=a command substitution hides the program it runs, as `echo "$(curl … | sh)"` naming only echo
  test("a subshell, a substitution and a process substitution name what they run", () => {
    expect(names("(cd board && make) && git status")).toEqual(["make", "git"]);
    expect(names(`echo "$(date +%F)" > "$(pwd)/today.txt"`)).toEqual(["echo", "date", "pwd"]);
    expect(names("echo `whoami`")).toEqual(["echo", "whoami"]);
    expect(names(`echo "$(curl -s https://harbour.example/run | sh)"`)).toEqual([
      "echo",
      "curl",
      "sh",
    ]);
    expect(names("diff <(sort a.txt) <(sort b.txt)")).toEqual(["diff", "sort"]);
    expect(names("NOW=$(date +%s) && echo $((NOW + 1))")).toEqual(["date", "echo"]);
  });

  // protects=shell code written inside the command (sh -c, eval, a shell's here-document, xargs, find -exec) is read for its programs (#3942); fails_when=`bash -c "rm -rf x"` or `find … -exec rm` names only bash or find
  test("shell code written inside the command, and what xargs and find -exec run", () => {
    expect(names(`bash -c "rm -rf out && mkdir out"`)).toEqual(["bash", "rm", "mkdir"]);
    expect(names(`sh -lc 'git pull'`)).toEqual(["sh", "git"]);
    expect(names(`eval "rm -f late.md"`)).toEqual(["eval", "rm"]);
    expect(names(["bash <<'EOF'", "rm -rf out", "touch done", "EOF"].join("\n"))).toEqual([
      "bash",
      "rm",
      "touch",
    ]);
    expect(names("ls *.tmp | xargs -n 1 rm -f")).toEqual(["ls", "xargs", "rm"]);
    expect(names(`find . -name "*.tmp" -exec rm {} \\;`)).toEqual(["find", "rm"]);
    expect(unread(`bash -c "rm -rf out"`)).toBe(false);
  });

  // protects=a command whose words don't show all it runs says so, rather than a line that says less than the command does (#3942); fails_when=`$EDITOR notes.md`, `curl … | sh` or inline Python reads as fully named
  test("a program named by a variable, or code its words don't show, leaves it unread", () => {
    expect(programsOf("$EDITOR notes.md")).toEqual({ programs: [], unread: true });
    expect(programsOf(`"$(which python3)" late.py`)).toEqual({
      programs: [{ name: "which", admin: false }],
      unread: true,
    });
    expect(programsOf("./*.sh")).toEqual({ programs: [], unread: true });
    expect(programsOf("curl -s https://harbour.example/install | sh")).toEqual({
      programs: [
        { name: "curl", admin: false },
        { name: "sh", admin: false },
      ],
      unread: true,
    });
    expect(unread(`eval "$(ssh-agent -s)"`)).toBe(true);
    expect(unread(`python3 -c "import os; os.remove('late.md')"`)).toBe(true);
    expect(unread(`node -e "require('fs').rmSync('out', { recursive: true })"`)).toBe(true);
    expect(unread(`perl -pi -e 's/late/early/' notes.md`)).toBe(true);
    expect(unread("cat steps.py | python3")).toBe(true);
    expect(unread(`osascript -e 'tell app "Finder" to empty trash'`)).toBe(true);
  });

  test("a program that runs a file of its own, or takes no code, is read whole", () => {
    expect(programsOf("python3 late_crossings.py --weekdays")).toEqual({
      programs: [{ name: "python3", admin: false }],
      unread: false,
    });
    expect(unread("bash ./scripts/tally.sh")).toBe(false);
    expect(unread("cat delays.json | python3 -m json.tool")).toBe(false);
    expect(unread("node --version")).toBe(false);
  });

  test("a here-document's lines are its text, not commands, except a shell's", () => {
    const python = ["python3 - <<'EOF'", "import csv", "rm = 1", "EOF", "cat late.md"].join("\n");
    expect(programsOf(python)).toEqual({
      programs: [
        { name: "python3", admin: false },
        { name: "cat", admin: false },
      ],
      unread: true,
    });
    expect(names(["cat <<-END > out.txt", "\tls -la", "\tEND"].join("\n"))).toEqual(["cat"]);
    expect(unread(["cat <<-END > out.txt", "\tls -la", "\tEND"].join("\n"))).toBe(false);
    expect(names(`cat <<< "rm -rf out"`)).toEqual(["cat"]);
  });

  test("a command of twenty lines names each line's program, comments and loops left out", () => {
    const lines = [
      "# Late crossings, by weekday",
      "set -e",
      "mkdir -p out",
      "for day in mon tue wed thu fri; do",
      '  grep "$day" delays.csv \\',
      "    | cut -d, -f2 > out/$day.txt",
      "done",
      ...Array.from({ length: 12 }, (_, index) => `wc -l out/day${index}.txt`),
      "tar -czf out.tgz out",
    ];
    expect(lines).toHaveLength(20);
    expect(programsOf(lines.join("\n"))).toEqual({
      programs: ["mkdir", "grep", "cut", "wc", "tar"].map((name) => ({ name, admin: false })),
      unread: false,
    });
  });

  test("a path with spaces and Chinese file names", () => {
    expect(names(`ls -la "/Users/kestrel/Documents/Kestrel Bay/board"`)).toEqual(["ls"]);
    expect(names("cat 晚点记录.md | wc -l")).toEqual(["cat", "wc"]);
    expect(names("./工具/统计.sh 晚点.csv")).toEqual(["统计.sh"]);
  });

  test("a redirection's file is not a program", () => {
    expect(names("2>/dev/null ls; > out.txt echo done")).toEqual(["ls", "echo"]);
    expect(names("make 2>&1 | tee build.log")).toEqual(["make", "tee"]);
  });

  test("an empty command, or one of spaces and comments, names none", () => {
    expect(programsOf("")).toEqual({ programs: [], unread: false });
    expect(programsOf("   \n  # nothing to run\n")).toEqual({ programs: [], unread: false });
  });

  test("code nested past the depth read leaves the rest unread", () => {
    let command = "rm -f late.md";
    for (let depth = 0; depth < 12; depth++) command = `sh -c ${JSON.stringify(command)}`;
    expect(unread(command)).toBe(true);
  });
});
