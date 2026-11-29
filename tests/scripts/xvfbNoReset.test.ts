import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(__dirname, "..", "..");

function workflowFiles(): string[] {
  const workflowsDir = join(ROOT, ".github", "workflows");
  const actionsDir = join(ROOT, ".github", "actions");
  const workflows = readdirSync(workflowsDir)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => join(".github", "workflows", name));
  const actions = readdirSync(actionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      readdirSync(join(actionsDir, entry.name))
        .filter((name) => name === "action.yml" || name === "action.yaml")
        .map((name) => join(".github", "actions", entry.name, name)),
    );
  return [...workflows, ...actions].sort();
}

describe("Linux virtual display configuration (#3905)", () => {
  test("every Xvfb and xvfb-run invocation in CI passes -noreset", () => {
    const invocations: Array<{ file: string; line: number; text: string }> = [];
    for (const relative of workflowFiles()) {
      const lines = readFileSync(join(ROOT, relative), "utf8").split("\n");
      for (const [index, raw] of lines.entries()) {
        const trimmed = raw.trim();
        if (trimmed.startsWith("#")) continue;
        if (/\b(?:Xvfb|xvfb-run)\b/.test(trimmed)) {
          invocations.push({ file: relative, line: index + 1, text: trimmed });
        }
      }
    }
    expect(invocations.length).toBeGreaterThan(0);
    for (const invocation of invocations) {
      expect(
        invocation.text,
        `${invocation.file}:${invocation.line} must pass -noreset so Xvfb does not reset when the sole Electron client disconnects`,
      ).toContain("-noreset");
    }
  });
});
