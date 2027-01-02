/**
 * Connected AI edit tests for moved inline pieces (Word fields, equations, pictures):
 * - English paragraph turned into a table moving a field into a cell
 * - Chinese paragraph in place moving a field past unchanged words (same Yjs node kept)
 * - Swapped pair of references (one held, neither lost nor duplicated)
 * - Duplicate label with one left out while words move around the remaining one
 * - Moved Word equation and inline picture (same Yjs nodes kept in place)
 * - Accept & Reject where the change waits, and one-step Undo for every case
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, WORD_ATOM_NODE } from "../../src/core/api";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { readWordAtom, wordAtomText } from "../../src/shared/wordFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createSourceFolder } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { boundEditor } from "../helpers/editor";
import { replyingModel } from "../helpers/models";
import { field, PNG, paragraph, picture, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface ToolAnswer {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const ATOM_EQUATION =
  "<m:oMath><m:phant><m:e><m:r><m:t>E=mc2</m:t></m:r></m:e></m:phant></m:oMath>";

const ANCHOR_PARAGRAPHS = [
  paragraph(
    "Alpha harbour authority overview paragraph with substantial User text covering northern channels, pilot schedules, and seasonal maintenance windows.",
  ),
  paragraph(
    "Beta vessel operator manifest policy paragraph with additional User notes explaining deep berth allocation and customs clearance rules.",
  ),
  paragraph(
    "Gamma meteorological office bulletin paragraph recording barometric pressure, offshore gusts, and autumn swell observations.",
  ),
];

function collectNodes(root: Y.XmlFragment | Y.XmlElement, name: string): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === name) out.push(child);
        walk(child);
      } else if (child instanceof Y.XmlText) {
        for (const op of child.toDelta() as { insert?: unknown }[]) {
          if (op.insert instanceof Y.XmlElement) {
            if (op.insert.nodeName === name) out.push(op.insert);
            walk(op.insert);
          }
        }
      }
    }
  };
  walk(root);
  return out;
}

function wordAtomsIn(
  doc: Y.Doc,
): { element: Y.XmlElement; text: string; kind: string; source: string }[] {
  return collectNodes(doc.getXmlFragment("blocks"), WORD_ATOM_NODE).map((element) => {
    const atom = readWordAtom(element.getAttributes() as Record<string, unknown>);
    return { element, text: wordAtomText(atom), kind: atom.kind, source: atom.source ?? "" };
  });
}

function imagesIn(doc: Y.Doc): Y.XmlElement[] {
  return collectNodes(doc.getXmlFragment("blocks"), "image");
}

function hasProposalMark(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasProposalMark);
  const rec = node as Record<string, unknown>;
  const attrs = rec.attrs as Record<string, unknown> | undefined;
  if (attrs && attrs[PROPOSAL_ATTRIBUTE] != null) return true;
  if (rec.type === "proposalAdd" || rec.type === "proposalRemove") return true;
  return Object.values(rec).some(hasProposalMark);
}

async function withAgent<T>(
  fn: (ctx: {
    core: Awaited<ReturnType<typeof startAgentsCore>>["core"];
    sources: string;
    coastId: string;
    agent: Awaited<ReturnType<typeof connectLegacyAgent>>;
    steps: string[];
  }) => Promise<T>,
): Promise<T> {
  const { core } = await startAgentsCore(replyingModel());
  const sources = await createSourceFolder();
  const coast = await core.createLibraryGroup({ name: "MovedCoast", description: "Moved pieces" });
  await core.setAgentsEnabled(true);
  const agent = await connectLegacyAgent(
    (await core.connectAgent({ name: "MovedAgent", folderIds: [coast.id], propose: true })).launch,
  );
  const steps: string[] = [];
  core.on("agents.noteChanged", (ev) => {
    if (ev.kind === "changed" && ev.step) steps.push(ev.step);
  });
  try {
    return await fn({ core, sources, coastId: coast.id, agent, steps });
  } finally {
    await agent.close();
    core.close();
  }
}

describe("Moved inline pieces through propose_changes", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  it("duplicate displayed labels with distinct instructions keep the plain-diff match when another piece moves", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${field("REF rent", "Clause 7.4")}${run(" sets out rent. Then ")}${field("REF repairs", "Clause 7.4")}${run(" governs repairs. See also the ")}${field("REF schedule91", "Clause 9.1")}${run(" schedule.")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "DuplicateTieBreak.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeAtoms = wordAtomsIn(client.doc);
      expect(beforeAtoms).toHaveLength(3);
      const [rentAtom, repairsAtom, c91Atom] = beforeAtoms;
      expect(rentAtom?.text).toBe("Clause 7.4");
      expect(repairsAtom?.text).toBe("Clause 7.4");
      expect(c91Atom?.text).toBe("Clause 9.1");
      expect(rentAtom?.source).not.toBe(repairsAtom?.source);

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "Then Clause 7.4 governs repairs. Clause 9.1 See also the schedule.",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.stayed).toBe(
        "Kept in the note (Clause 7.4): only the User can delete it.",
      );

      if (prop.structuredContent?.status === "waiting") {
        resolveInEditor(editor, "all", "accept");
        await client.settled();
      }
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      // The repairs field (second Clause 7.4) stays right before "governs repairs.",
      // not swapped with the omitted rent field; Clause 9.1 moved cleanly in place.
      const afterAtoms = wordAtomsIn(client.doc);
      expect(afterAtoms.find((a) => a.source === rentAtom?.source)?.element).toBe(
        rentAtom?.element,
      );
      expect(afterAtoms.find((a) => a.source === repairsAtom?.source)?.element).toBe(
        repairsAtom?.element,
      );
      expect(afterAtoms.find((a) => a.source === c91Atom?.source)?.element).toBe(c91Atom?.element);

      const paraContent = editor.getJSON().content?.[0]?.content ?? [];
      const repairsIdx = paraContent.findIndex((n) => {
        if (n.type !== WORD_ATOM_NODE || !("attrs" in n) || !n.attrs) return false;
        const atom = readWordAtom(n.attrs as Record<string, unknown>);
        return atom.source === repairsAtom?.source;
      });
      expect(repairsIdx).toBeGreaterThanOrEqual(0);
      const afterRepairs = paraContent[repairsIdx + 1];
      expect(afterRepairs?.type).toBe("text");
      expect(afterRepairs && "text" in afterRepairs ? afterRepairs.text : "").toContain(
        "governs repairs.",
      );

      const exported = await core.exportMind(mindId, { format: "docx" });
      const docXml =
        unzip(Buffer.from(exported.data)).get("word/document.xml")?.toString("utf8") ?? "";
      const repairsPos = docXml.indexOf("REF repairs");
      const governsPos = docXml.indexOf("governs repairs.");
      expect(repairsPos).toBeGreaterThan(-1);
      expect(governsPos).toBeGreaterThan(repairsPos);
      expect(docXml.indexOf("REF rent")).toBeLessThan(repairsPos);

      const readAfter = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const md = String(readAfter.structuredContent?.markdown ?? "");
      expect(md.match(/Clause 9\.1/g)).toHaveLength(1);
      expect(md).toContain("Then Clause 7.4 governs repairs. Clause 9.1 See also the schedule.");

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("English paragraph turned into a table moves Clause 7.4 into the cell without duplication", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${run("Both parties agree on repairs and under ")}${field("REF c74", "Clause 7.4")}${run(" both share the cost of the heating.")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "Clause74Table.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeJson = JSON.stringify(editor.getJSON());
      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;

      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "| Party | Terms |\n| --- | --- |\n| Both | Landlord and tenant share the cost (Clause 7.4) |",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.status).toBe("waiting");
      expect(prop.structuredContent?.stayed).toBeUndefined();

      // Reject restores the exact original Note.
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

      // Re-propose, Accept, and read back from the Note.
      const read2 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop2 = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read2.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "| Party | Terms |\n| --- | --- |\n| Both | Landlord and tenant share the cost (Clause 7.4) |",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop2.isError ?? false).toBe(false);
      expect(prop2.structuredContent?.stayed).toBeUndefined();

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      const topNodes = editor.getJSON().content ?? [];
      expect(topNodes.map((n) => n.type)).toEqual(["table"]);
      const atoms = wordAtomsIn(client.doc).filter((a) => a.text === "Clause 7.4");
      expect(atoms).toHaveLength(1);

      const readAfter = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const md = String(readAfter.structuredContent?.markdown ?? "");
      expect(md).toContain("Landlord and tenant share the cost (Clause 7.4)");
      expect(md.match(/Clause 7\.4/g)).toHaveLength(1);

      // Undo of Accept restores waiting state, then Reject restores exact original Note.
      editor.commands.undo();
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(true);
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("Chinese paragraph in place moves Clause 9.1 keeping the exact same Yjs node", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${run("本协议项下租金按 ")}${field("REF c91", "Clause 9.1")}${run(" 于三年期限届满后审查。")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "Clause91Zh.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeJson = JSON.stringify(editor.getJSON());
      const atomBefore = wordAtomsIn(client.doc).find((a) => a.text === "Clause 9.1")?.element;
      expect(atomBefore).toBeDefined();

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", text: "三年期限届满后按 Clause 9.1 再次审查。" }],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.status).toBe("waiting");
      expect(prop.structuredContent?.stayed).toBeUndefined();

      // Exact same Yjs node stays in place while waiting.
      const atomsWaiting = wordAtomsIn(client.doc).filter((a) => a.text === "Clause 9.1");
      expect(atomsWaiting).toHaveLength(1);
      expect(atomsWaiting[0]?.element).toBe(atomBefore);

      // Reject restores exact original Note and node.
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);
      expect(wordAtomsIn(client.doc).find((a) => a.text === "Clause 9.1")?.element).toBe(
        atomBefore,
      );

      // Re-propose, Accept -> same Yjs node, single Clause 9.1, exact Chinese wording.
      const read2 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop2 = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read2.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", text: "三年期限届满后按 Clause 9.1 再次审查。" }],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop2.isError ?? false).toBe(false);
      expect(prop2.structuredContent?.stayed).toBeUndefined();

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      const atomsAccepted = wordAtomsIn(client.doc).filter((a) => a.text === "Clause 9.1");
      expect(atomsAccepted).toHaveLength(1);
      expect(atomsAccepted[0]?.element).toBe(atomBefore);

      const readAfter = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const md = String(readAfter.structuredContent?.markdown ?? "");
      expect(md).toContain("三年期限届满后按 Clause 9.1 再次审查。");
      expect(md.match(/Clause 9\.1/g)).toHaveLength(1);

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("swapping two references holds one, loses neither, and duplicates neither", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${run("Under ")}${field("REF c74", "Clause 7.4")}${run(" and ")}${field("REF c91", "Clause 9.1")}${run(" both parties share heating costs.")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "SwapRefs.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeJson = JSON.stringify(editor.getJSON());
      const atom74Before = wordAtomsIn(client.doc).find((a) => a.text === "Clause 7.4")?.element;
      const atom91Before = wordAtomsIn(client.doc).find((a) => a.text === "Clause 9.1")?.element;
      expect(atom74Before).toBeDefined();
      expect(atom91Before).toBeDefined();

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "Shared heating responsibilities follow Clause 9.1 before Clause 7.4.",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.status).toBe("waiting");
      const stayedText = String(prop.structuredContent?.stayed ?? "");
      const stayed74 = stayedText.includes("Clause 7.4");
      const stayed91 = stayedText.includes("Clause 9.1");
      expect(
        stayed74 !== stayed91,
        `expected exactly one swapped ref in stayed, got: ${stayedText}`,
      ).toBe(true);

      // Both real nodes remain intact (never lost, never copied a second time).
      const atomsWaiting = wordAtomsIn(client.doc);
      expect(atomsWaiting.filter((a) => a.text === "Clause 7.4")).toHaveLength(1);
      expect(atomsWaiting.filter((a) => a.text === "Clause 9.1")).toHaveLength(1);
      expect(atomsWaiting.find((a) => a.text === "Clause 7.4")?.element).toBe(atom74Before);
      expect(atomsWaiting.find((a) => a.text === "Clause 9.1")?.element).toBe(atom91Before);

      // Reject restores exact original Note.
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

      // Re-propose, Accept -> exactly one real node of each, never lost, never doubled.
      const read2 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop2 = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read2.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "Shared heating responsibilities follow Clause 9.1 before Clause 7.4.",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop2.isError ?? false).toBe(false);

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      const atomsAccepted = wordAtomsIn(client.doc);
      expect(atomsAccepted.filter((a) => a.text === "Clause 7.4")).toHaveLength(1);
      expect(atomsAccepted.filter((a) => a.text === "Clause 9.1")).toHaveLength(1);
      expect(atomsAccepted.find((a) => a.text === "Clause 7.4")?.element).toBe(atom74Before);
      expect(atomsAccepted.find((a) => a.text === "Clause 9.1")?.element).toBe(atom91Before);

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("same label twice with one left out while words move holds one and keeps the other in stayed", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${run("Under ")}${field("REF c74a", "Clause 7.4")}${run(" and ")}${field("REF c74b", "Clause 7.4")}${run(" the parties share the cost of heating.")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "DuplicateLabelOneOmitted.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeJson = JSON.stringify(editor.getJSON());
      const beforeAtoms = wordAtomsIn(client.doc).filter((a) => a.text === "Clause 7.4");
      expect(beforeAtoms).toHaveLength(2);

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "The parties share the cost of heating under Clause 7.4.",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.status).toBe("waiting");
      expect(prop.structuredContent?.stayed).toBe(
        "Kept in the note (Clause 7.4): only the User can delete it.",
      );

      // Reject restores exact original Note.
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

      // Re-propose, Accept -> exactly the two original real nodes remain, never 1 and never 3.
      const read2 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop2 = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read2.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "The parties share the cost of heating under Clause 7.4.",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop2.isError ?? false).toBe(false);

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      const acceptedAtoms = wordAtomsIn(client.doc).filter((a) => a.text === "Clause 7.4");
      expect(acceptedAtoms).toHaveLength(2);
      expect(acceptedAtoms.map((a) => a.element)).toEqual(beforeAtoms.map((a) => a.element));

      const readAfter = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const md = String(readAfter.structuredContent?.markdown ?? "");
      expect(md.match(/Clause 7\.4/g)).toHaveLength(2);

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("moved Word equation and inline picture stay the exact same Yjs nodes in place", async () => {
    await withAgent(async ({ core, sources, coastId, agent }) => {
      const docx = wordFile({
        body: paragraph(
          `${run("Under ")}${ATOM_EQUATION}${run(" and ")}${picture("rIdImg1", "Harbour map")}${run(" the parties share the cost of heating.")}`,
        ),
        media: {
          rIdImg1: { name: "media/image1.png", data: PNG },
        },
      });
      const { mindId, client } = await importWordBytes(core, sources, docx, {
        name: "MovedEquationPicture.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const beforeJson = JSON.stringify(editor.getJSON());
      const eqBefore = wordAtomsIn(client.doc).find((a) => a.kind === "equation")?.element;
      const imgBefore = imagesIn(client.doc)[0];
      expect(eqBefore).toBeDefined();
      expect(imgBefore).toBeDefined();

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "The parties share the cost of heating under E=mc2 and ![Harbour map](picture-in-note).",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();

      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.status).toBe("waiting");
      expect(prop.structuredContent?.stayed).toBeUndefined();

      // Exact same equation and image Yjs nodes remain in place while waiting.
      const eqsWaiting = wordAtomsIn(client.doc).filter((a) => a.kind === "equation");
      expect(eqsWaiting).toHaveLength(1);
      expect(eqsWaiting[0]?.element).toBe(eqBefore);
      const imgsWaiting = imagesIn(client.doc);
      expect(imgsWaiting).toHaveLength(1);
      expect(imgsWaiting[0]).toBe(imgBefore);

      // Reject restores exact original Note.
      resolveInEditor(editor, "all", "reject");
      await client.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

      // Re-propose, Accept -> same Yjs nodes, single equation & picture in new order.
      const read2 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const prop2 = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(read2.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "The parties share the cost of heating under E=mc2 and ![Harbour map](picture-in-note).",
            },
          ],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop2.isError ?? false).toBe(false);
      expect(prop2.structuredContent?.stayed).toBeUndefined();

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      expect(hasProposalMark(editor.getJSON())).toBe(false);

      const eqsAccepted = wordAtomsIn(client.doc).filter((a) => a.kind === "equation");
      expect(eqsAccepted).toHaveLength(1);
      expect(eqsAccepted[0]?.element).toBe(eqBefore);
      const imgsAccepted = imagesIn(client.doc);
      expect(imgsAccepted).toHaveLength(1);
      expect(imgsAccepted[0]).toBe(imgBefore);

      const readAfter = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const md = String(readAfter.structuredContent?.markdown ?? "");
      expect(md).toContain(
        "The parties share the cost of heating under E=mc2 and ![Harbour map](picture-in-note).",
      );
      expect(md.match(/E=mc2/g)).toHaveLength(1);
      expect(md.match(/Harbour map/g)).toHaveLength(1);

      editor.destroy();
      client.doc.destroy();
      await core.closeMind(mindId);
    });
  });

  it("one-step Undo restores every moved-piece case cleanly", async () => {
    const cases: readonly {
      name: string;
      targetPara: string;
      replacement: string;
      media?: Record<string, { name: string; data: Buffer }>;
    }[] = [
      {
        name: "en-table",
        targetPara: paragraph(
          `${run("Both parties agree on repairs and under ")}${field("REF c74", "Clause 7.4")}${run(" both share the cost of the heating.")}`,
        ),
        replacement:
          "| Party | Terms |\n| --- | --- |\n| Both | Landlord and tenant share the cost (Clause 7.4) |",
      },
      {
        name: "zh-in-place",
        targetPara: paragraph(
          `${run("本协议项下租金按 ")}${field("REF c91", "Clause 9.1")}${run(" 于三年期限届满后审查。")}`,
        ),
        replacement: "三年期限届满后按 Clause 9.1 再次审查。",
      },
      {
        name: "swap-two",
        targetPara: paragraph(
          `${run("Under ")}${field("REF c74", "Clause 7.4")}${run(" and ")}${field("REF c91", "Clause 9.1")}${run(" both parties share heating costs.")}`,
        ),
        replacement: "Under Clause 9.1 and Clause 7.4 both parties share heating costs.",
      },
      {
        name: "dup-one-omitted",
        targetPara: paragraph(
          `${run("Under ")}${field("REF c74a", "Clause 7.4")}${run(" and ")}${field("REF c74b", "Clause 7.4")}${run(" the parties share the cost of heating.")}`,
        ),
        replacement: "The parties share the cost of heating under Clause 7.4.",
      },
      {
        name: "eq-and-picture",
        targetPara: paragraph(
          `${run("Under ")}${ATOM_EQUATION}${run(" and ")}${picture("rIdImg1", "Harbour map")}${run(" the parties share the cost of heating.")}`,
        ),
        replacement:
          "The parties share the cost of heating under E=mc2 and ![Harbour map](picture-in-note).",
        media: { rIdImg1: { name: "media/image1.png", data: PNG } },
      },
    ];

    await withAgent(async ({ core, sources, coastId, agent, steps }) => {
      for (const tc of cases) {
        const docx = wordFile({
          body: [ANCHOR_PARAGRAPHS[0], tc.targetPara, ...ANCHOR_PARAGRAPHS.slice(1)].join(""),
          ...(tc.media && { media: tc.media }),
        });
        const { mindId, client } = await importWordBytes(core, sources, docx, {
          name: `Undo-${tc.name}.docx`,
          origin: "own",
          addOriginal: false,
        });
        await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
        const editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        const beforeJson = JSON.stringify(editor.getJSON());
        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;

        const beforeSteps = steps.length;
        const prop = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: String(read.structuredContent?.version ?? ""),
            changes: [{ paragraph: "¶2", text: tc.replacement }],
          },
        })) as ToolAnswer;
        await client.settled();

        expect(prop.isError ?? false, tc.name).toBe(false);
        expect(prop.structuredContent?.status, tc.name).toBe("applied");
        if (tc.name === "swap-two") {
          const s = String(prop.structuredContent?.stayed ?? "");
          expect(s.includes("Clause 7.4") !== s.includes("Clause 9.1"), s).toBe(true);
          expect(wordAtomsIn(client.doc).filter((a) => a.text === "Clause 7.4")).toHaveLength(1);
          expect(wordAtomsIn(client.doc).filter((a) => a.text === "Clause 9.1")).toHaveLength(1);
        } else if (tc.name === "dup-one-omitted") {
          expect(prop.structuredContent?.stayed).toBe(
            "Kept in the note (Clause 7.4): only the User can delete it.",
          );
        } else {
          expect(prop.structuredContent?.stayed, tc.name).toBeUndefined();
        }
        const afterJson = JSON.stringify(editor.getJSON());
        expect(afterJson, tc.name).not.toBe(beforeJson);

        const stepId = steps.length > beforeSteps ? steps.at(-1) : undefined;
        expect(stepId, tc.name).toBeTruthy();
        if (!stepId) throw new Error(`Missing step id for ${tc.name}`);

        expect(await core.undoAgentChange(stepId), tc.name).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON()), `${tc.name} after undo`).toBe(beforeJson);

        expect(await core.redoAgentChange(stepId), tc.name).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON()), `${tc.name} after redo`).toBe(afterJson);

        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mindId);
      }
    });
  });
});
