import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { PROPOSAL_INSERT_MARK } from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { pendingProposals, proposalParts } from "../../src/shared/proposals";

const cell = (words: string) => {
  const element = new Y.XmlElement("tableCell");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(words)]);
  element.insert(0, [paragraph]);
  return element;
};

describe("the parts of a change waiting in a Note (#3958)", () => {
  // protects=a change with parts in several places counts each part, so a decision that should take only the parts inside one row or cell can tell when the change has parts outside it, while the list of waiting changes still gives each change once; fails_when=parts are counted once per change, and a change with a cell in the User's rows reads as wholly inside the run's row
  it("lists a column's cell in each row and each run of marked text, and each change once", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("content");
    const table = new Y.XmlElement("table");
    const rows = ["a1", "a2"].map((words) => {
      const row = new Y.XmlElement("tableRow");
      const added = cell("new");
      setProposal(added, blockProposal({ id: "column", request: "run" }, "insert", ""));
      row.insert(0, [cell(words), added]);
      return row;
    });
    const rowAdded = new Y.XmlElement("tableRow");
    rowAdded.insert(0, [cell("a3"), cell("b3")]);
    setProposal(rowAdded, blockProposal({ id: "row", request: "run" }, "insert", ""));
    table.insert(0, [...rows, rowAdded]);
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    const mark = { [PROPOSAL_INSERT_MARK]: { id: "words", request: "run" } };
    text.insert(0, "new ", mark);
    text.insert(4, "words", { ...mark, bold: true });
    paragraph.insert(0, [text]);
    blocks.insert(0, [table, paragraph]);

    expect(proposalParts(blocks).map((ref) => ref.id)).toEqual([
      "column",
      "column",
      "row",
      "words",
      "words",
    ]);
    expect(proposalParts(rows[0] as Y.XmlElement).map((ref) => ref.id)).toEqual(["column"]);
    expect(pendingProposals(blocks).map((ref) => ref.id)).toEqual(["column", "row", "words"]);
  });
});
