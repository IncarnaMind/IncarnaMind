/**
 * The programs the card for a command names on its second line (#3942): the first word of each of
 * the command's parts, read from its words alone.
 */
import { describe, expect, test } from "vitest";
import { programsOf } from "../../src/renderer/src/components/noteAsk/commandPrograms";

const names = (command: string) =>
  programsOf(command).map(({ name, admin }) => (admin ? `${name} (admin)` : name));

describe("programsOf", () => {
  test("one program, with its arguments", () => {
    expect(names("ls -la ~/Documents")).toEqual(["ls"]);
  });

  test("each part of a pipe, of && and || chains and of ; lists, each program once", () => {
    expect(names("cat notes.md | grep ferry | sort | uniq -c")).toEqual([
      "cat",
      "grep",
      "sort",
      "uniq",
    ]);
    expect(names("npm ci && npm test || echo failed")).toEqual(["npm", "echo"]);
    expect(names("jq -c . a.txt; jq . b.txt")).toEqual(["jq"]);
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
  });

  test("sudo leads to the program, which runs as administrator", () => {
    expect(names("sudo rm -rf /var/cache/harbour")).toEqual(["rm (admin)"]);
    expect(names("sudo -u kestrel -H make install")).toEqual(["make (admin)"]);
  });

  test("a subshell and a command substitution", () => {
    expect(names("(cd board && make) && git status")).toEqual(["make", "git"]);
    expect(names(`echo "$(date +%F)" > "$(pwd)/today.txt"`)).toEqual(["echo"]);
  });

  test("a here-document's lines are its text, not commands", () => {
    expect(
      names(["python3 - <<'EOF'", "import csv", "rm = 1", "EOF", "cat late.md"].join("\n")),
    ).toEqual(["python3", "cat"]);
    expect(names(["cat <<-END > out.txt", "\tls -la", "\tEND"].join("\n"))).toEqual(["cat"]);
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
    expect(names(lines.join("\n"))).toEqual(["mkdir", "grep", "cut", "wc", "tar"]);
  });

  test("a path with spaces and Chinese file names", () => {
    expect(names(`ls -la "/Users/kestrel/Documents/Kestrel Bay/board"`)).toEqual(["ls"]);
    expect(names("cat 晚点记录.md | wc -l")).toEqual(["cat", "wc"]);
    expect(names("./工具/统计.sh 晚点.csv")).toEqual(["统计.sh"]);
  });

  test("a redirection's file is not a program", () => {
    expect(names("2>/dev/null ls; > out.txt echo done")).toEqual(["ls", "echo"]);
  });

  test("an empty command, or one of spaces and comments, names none", () => {
    expect(names("")).toEqual([]);
    expect(names("   \n  # nothing to run\n")).toEqual([]);
  });
});
