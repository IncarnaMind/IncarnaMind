import { describe, expect, test } from "vitest";
import { answerBlocks } from "../../src/shared/answerBlocks";

/**
 * Add to note (#201) through the core's public interface, as the assistant
 * uses it for a Mind that isn't open in the editor: an Answer of a
 * conversation, as Blocks, goes into a Mind with its Citations checked again
 * there and a link back to the Answer, and Undo takes it out.
 */







describe("An Answer as Blocks", () => {
  test("while written, a marker whose Citation hasn't come shows as being checked; once ended, it is left out", () => {
    const streaming = answerBlocks({
      text: "Tides [^1] and moons [^2] too",
      citations: [],
      figures: [],
      status: "streaming",
    });
    const markers: unknown[] = [];
    const visit = (node: {
      type: string;
      attrs?: Record<string, unknown>;
      content?: unknown[];
    }) => {
      if (node.type === "citation") markers.push(node.attrs?.check);
      for (const child of (node.content ?? []) as (typeof node)[]) visit(child);
    };
    streaming.forEach(visit);
    expect(markers).toEqual(["checking", "checking"]);

    const ended = answerBlocks({
      text: "Tides [^1].",
      citations: [],
      figures: [],
      status: "done",
    });
    expect(ended).toEqual([
      {
        type: "paragraph",
        content: [{ type: "text", text: "Tides.", marks: [{ type: "generated" }] }],
      },
    ]);
  });
});
