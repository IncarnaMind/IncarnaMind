import { expect, test } from "vitest";
import * as Y from "yjs";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { ownSectionUnitLines } from "../../src/core/answers/checks/unitLinesAbove";
import { PROPOSAL_ATTRIBUTE, WORD_CHANGE_ID } from "../../src/core/api";

const el = (name: string, attrs: Record<string, unknown>, kids: (Y.XmlElement | Y.XmlText)[]) => {
  const made = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) made.setAttribute(k, v as string);
  made.insert(0, kids);
  return made;
};
const para = (id: string, text: string) => el("paragraph", { id }, [new Y.XmlText(text)]);
const removal = { id: `${WORD_CHANGE_ID}1`, kind: "delete", request: "w" };
const read = (doc: Y.Doc) => everySentence(doc.getXmlFragment("content")).map((s) => s.text);
const fresh = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return read(copy);
};

// protects=cached claimFrame and unitSpansInBlock reflect Word tracked deletions put on or taken back on ancestor holders; fails_when=a row or quote whose deletion toggles stays unread or keeps being checked
for (const holder of ["tableRow", "blockquote"]) {
  for (const first of [true, false]) {
    test(`${holder}: a removal ${first ? "taken back" : "put on"} is read at once`, () => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment("content");
      const inside = para("p1", "The harbour logged 412 vessel calls in the third quarter.");
      const held =
        holder === "tableRow"
          ? el("tableRow", {}, [
              el("tableCell", {}, [inside]),
              el("tableCell", {}, [para("p2", "Fees rose by nine percent over the same months.")]),
            ])
          : el("blockquote", { id: "q" }, [inside]);
      const set = (on: boolean) =>
        on
          ? held.setAttribute(PROPOSAL_ATTRIBUTE, removal as unknown as string)
          : held.removeAttribute(PROPOSAL_ATTRIBUTE);
      doc.transact(() => {
        blocks.insert(0, [
          holder === "tableRow"
            ? el("table", { id: "t" }, [
                el("tableRow", {}, [
                  el("tableCell", {}, [para("h1", "The berth was closed for repairs in May.")]),
                  el("tableCell", {}, [para("h2", "It opened again in the first week of June.")]),
                ]),
                held,
              ])
            : held,
          para("last", "A last line that is always here to read."),
        ]);
        set(first);
      });
      expect(read(doc)).toEqual(fresh(doc));
      set(!first);
      expect(read(doc)).toEqual(fresh(doc));
    });
  }
}

test("unitSpansInBlock reflects Word tracked deletions toggled on an ancestor blockquote", () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("content");
  const inside = para("u1", "All amounts in USD millions. Revenue reached 42.");
  const quote = el("blockquote", { id: "q" }, [inside]);
  const readUnits = (d: Y.Doc) => {
    const q = d.getXmlFragment("content").get(0) as Y.XmlElement;
    const p = q.get(0) as Y.XmlElement;
    return ownSectionUnitLines({ element: p, from: 30 });
  };
  const freshUnits = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return readUnits(copy);
  };
  doc.transact(() => {
    blocks.insert(0, [quote]);
  });
  expect(readUnits(doc)).toEqual(freshUnits());
  expect(readUnits(doc)).toEqual(["All amounts in USD millions."]);
  quote.setAttribute(PROPOSAL_ATTRIBUTE, removal as unknown as string);
  expect(readUnits(doc)).toEqual(freshUnits());
  expect(readUnits(doc)).toEqual([]);
  quote.removeAttribute(PROPOSAL_ATTRIBUTE);
  expect(readUnits(doc)).toEqual(freshUnits());
  expect(readUnits(doc)).toEqual(["All amounts in USD millions."]);
});
