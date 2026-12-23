import { describe, expect, it } from "vitest";
import { steeringAnswer } from "../../src/main/claudeCodeAsks";

const answer = (command: string) =>
  steeringAnswer(
    { tool_name: "Bash", tool_input: { command }, cwd: "/data/conversations/c1" },
    { folders: ["/data/conversations/c1"], home: "/Users/someone" },
  );

describe("a search of the whole disk in a Note's conversation (#5080)", () => {
  it.each([
    'find / -name "Budget.txt" 2>/dev/null | head -5',
    "cd library; find / -type f -path '*library*'",
    "find -L '/' -iname '*.txt'",
  ])("is refused: %s", (command) => {
    expect(answer(command)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it.each([
    'find . -name "Budget.txt"',
    "find library/ -name '*.txt'",
    "find /Users/someone/Reports -name '*.pdf'",
    "find / -maxdepth 1 -type d",
    "ls / && grep -rn find library",
  ])("leaves any other command: %s", (command) => {
    expect(answer(command)).toEqual({});
  });
});
