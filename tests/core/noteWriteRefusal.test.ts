import { describe, expect, test } from "vitest";
import {
  InvalidNoteWrite,
  noteWriteProblem,
  refusedChangeProblem,
} from "../../src/core/agents/noteWriteRefusal";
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
});
