import { describe, expect, test } from "vitest";
import {
  InvalidNoteWrite,
  noteWriteProblem,
  refusedChangeProblem,
} from "../../src/core/agents/noteWriteRefusal";
import { parseTurnSteps, persistedStepsOf } from "../../src/core/agents/persistedSteps";
import { AgentRefusedError } from "../../src/core/agents/refusals";

describe("Note write refusal reasons", () => {
  test("a table alignment has its own reason while other table edits keep theirs", () => {
    expect(refusedChangeProblem("agents.propose.tableAlign")).toBe("table-align");
    expect(refusedChangeProblem("agents.propose.tableWidth")).toBe("table");
    expect(refusedChangeProblem("agents.propose.figureShown")).toBe("figure");
  });
  test("a connected AI without Folders has a sharing reason", () => {
    expect(noteWriteProblem(new AgentRefusedError("no-folders", "no folders"))).toBe("no-folders");
    expect(noteWriteProblem(new AgentRefusedError("read-only", "read only"))).toBe("read-only");
    expect(noteWriteProblem(new AgentRefusedError("changed", "changed"))).toBe("reread");
    expect(noteWriteProblem(new AgentRefusedError("too-many", "limit"))).toBe("too-many");
    expect(noteWriteProblem(new AgentRefusedError("failed", "failed"))).toBe("failed");
    expect(noteWriteProblem(new Error("failed"))).toBe("failed");
    expect(noteWriteProblem(new InvalidNoteWrite("declined", "declined"))).toBe("declined");
  });
  test("saved steps keep old and new reasons, and ignore an unknown future reason", () => {
    const steps = ["table", "table-align", "no-folders", "declined"].map((writeProblem) => ({
      kind: "call" as const,
      tool: "propose_changes" as const,
      summary: "",
      done: false,
      writeProblem: writeProblem as "table" | "table-align" | "no-folders" | "declined",
    }));
    expect(parseTurnSteps(JSON.stringify(persistedStepsOf(steps)))).toEqual(steps);
    expect(
      parseTurnSteps(JSON.stringify([{ ...steps[0], writeProblem: "future-reason" }])),
    ).toEqual([{ kind: "call", tool: "propose_changes", summary: "", done: false }]);
  });
});
