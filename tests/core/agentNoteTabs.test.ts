/**
 * An outside agent reads and writes a Note with tabs (#3414). A tab starts at a ```tab block of its
 * title, as `read_mind` shows it, whole or by named paragraph, and as `create_mind` and
 * `propose_changes` take it: the agent writes what it reads. A `# Title` stays a heading.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { namedNote, settledOf } from "../../src/core/agents/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { waitingChanges } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { paragraphsOf, part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

/** A PNG of one pixel, as an agent gives a picture inline. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const tab = (title: string): JSONContent => ({
  type: "noteTab",
  attrs: { id: randomUUID(), title },
});

const fence = (title: string) => `\`\`\`tab\n${title}\n\`\`\``;

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

function refusal(result: unknown): string {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
}

/** A core with agents on, the User's Note of two tabs in "Harbour" and an agent that may write there. */
async function paired() {
  const { core } = await startAgentsCore(replyingModel());
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "Ferries." });
  const mind = await core.createMind({ title: "Harbourline Ferries", folderId: harbour.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    tab("Summary"),
    heading(1, "Harbourline Ferries"),
    note("Sailings ran on time on most days."),
    tab("Fleet"),
    note("Two ferries were refitted over the winter."),
  ]);
  await client.settled();
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [harbour.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent, mind, harbour };
}

/** Each top-level Block of a Note: a tab by its title, any other by its kind. */
async function shapeOf(core: Awaited<ReturnType<typeof paired>>["core"], mindId: string) {
  const shape: string[] = [];
  readMind(await connectToMind(core, mindId)).forEach((block) => {
    shape.push(
      block.type.name === NOTE_TAB_NODE
        ? `tab ${String(block.attrs[NOTE_TAB_TITLE_ATTRIBUTE])}`
        : block.type.name,
    );
  });
  return shape;
}

const SUMMARY_AND_FLEET = [
  fence("Summary"),
  "Sailings ran on time on most days.",
  fence("Fleet"),
  "Two ferries were refitted over the winter.",
].join("\n\n");

describe("an agent and a Note with tabs", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("reads each tab's start as a ```tab block of its title, whole and by named paragraph", async () => {
    const { agent, mind } = await paired();

    const whole = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id } }),
    );
    expect(whole.markdown).toContain(
      [
        fence("Summary"),
        "# Harbourline Ferries",
        "Sailings ran on time on most days.",
        fence("Fleet"),
        "Two ferries were refitted over the winter.",
      ].join("\n\n"),
    );
    expect(whole.markdown.match(/# Harbourline Ferries/g)).toHaveLength(1);

    const named = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    expect(named.markdown.split("\n\n")).toEqual([
      fence("Summary"),
      "¶0 # Harbourline Ferries",
      "¶1 Sailings ran on time on most days.",
      fence("Fleet"),
      "¶2 Two ferries were refitted over the winter.",
    ]);
  });

  it("writes a Note in tabs, its title heading in the first, and reads it back as it wrote it", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string; title: string; uncited: string[] }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Harbourline Ferries", markdown: SUMMARY_AND_FLEET },
      }),
    );
    expect(made.title).toBe("Harbourline Ferries");
    // A tab's title makes no claim to cite.
    expect(made.uncited.join(" ")).not.toMatch(/Summary|Fleet/);
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
    ]);
    const ids = new Set<string>();
    readMind(await connectToMind(core, made.mindId)).forEach((block) => {
      if (block.type.name === NOTE_TAB_NODE) ids.add(String(block.attrs.id ?? ""));
    });
    expect([...ids].filter((id) => id !== "")).toHaveLength(2);

    const whole = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
    );
    expect(whole.markdown).toContain(
      [
        fence("Summary"),
        "# Harbourline Ferries",
        "Sailings ran on time on most days.",
        fence("Fleet"),
        "Two ferries were refitted over the winter.",
      ].join("\n\n"),
    );
    // What it reads, written again, is the same Note.
    const again = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Harbourline Ferries", markdown: whole.markdown },
      }),
    );
    expect(await shapeOf(core, again.mindId)).toEqual(await shapeOf(core, made.mindId));
  });

  it("keeps a title heading written above the first tab in that tab, as the window does", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string; title: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Ferries",
          markdown: `# Harbourline Ferries\n\n${SUMMARY_AND_FLEET}`,
        },
      }),
    );
    expect(made.title).toBe("Harbourline Ferries");
    // The panel shows the two tabs asked for, with no tab before them.
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
    ]);
  });

  // protects=a Note an agent writes in tabs, each opening on a section's heading, shows its title at the top, in the window and in the Word file; fails_when=the title is only the Note's name, so the page and the export start at the first tab's section heading
  it("puts the title heading above a first tab that opens on a section's heading (#3466)", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string; title: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbourline Ferries",
          markdown: [
            fence("Summary"),
            "## Sailings",
            "Sailings ran on time on most days.",
            fence("Fleet"),
            "## Refits",
            "Two ferries were refitted over the winter.",
          ].join("\n\n"),
        },
      }),
    );
    expect(made.title).toBe("Harbourline Ferries");
    const headings: string[] = [];
    readMind(await connectToMind(core, made.mindId)).forEach((block) => {
      if (block.type.name === "heading") headings.push(`${block.attrs.level} ${block.textContent}`);
    });
    expect(headings).toEqual(["1 Harbourline Ferries", "2 Sailings", "2 Refits"]);
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Summary",
      "heading",
      "heading",
      "paragraph",
      "tab Fleet",
      "heading",
      "paragraph",
    ]);
    // The Word file opens with the title, above the first tab's section.
    const document = part(
      unzip((await core.exportMind(made.mindId, { format: "docx" })).data),
      "word/document.xml",
    );
    expect(
      paragraphsOf(document)
        .slice(0, 3)
        .map((paragraph) => paragraph.text),
    ).toEqual(["Harbourline Ferries", "Summary", "Sailings"]);
  });

  it("reads a tab written as one block holding its Markdown, its title on the fence or inside", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string; uncited: string[] }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbourline Ferries",
          markdown: [
            "```tab Fleet",
            "Six ferries ran in 2026.",
            "",
            "```python",
            "print(6)",
            "```",
            "```",
            "",
            "```tab",
            "Costs",
            "Fuel cost 3.1 million in 2026.",
            "```",
          ].join("\n"),
        },
      }),
    );
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Fleet",
      "heading",
      "paragraph",
      "codeBlock",
      "tab Costs",
      "paragraph",
    ]);
    // Its words are a claim like any other.
    expect(made.uncited).toEqual(["Six ferries ran in 2026.", "Fuel cost 3.1 million in 2026."]);
  });

  it("makes no tab of a heading, nor of a ```tab block inside a list", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbourline Ferries",
          markdown: [
            "# Summary",
            "Sailings ran on time.",
            "# Fleet",
            `- Refits:\n\n  ${fence("Fleet").replaceAll("\n", "\n  ")}`,
          ].join("\n\n"),
        },
      }),
    );
    expect(await shapeOf(core, made.mindId)).toEqual([
      "heading",
      "paragraph",
      "heading",
      "bulletList",
    ]);
  });

  it("adds a tab after a paragraph of a Note it wrote, at once", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Harbourline Ferries", markdown: SUMMARY_AND_FLEET },
      }),
    );
    const read = structured<{ version: string; markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    const changed = structured<{ status: string; markdown: string }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: made.mindId,
          version: read.version,
          changes: [
            { paragraph: "¶2+", text: `${fence("Costs")}\n\nFuel cost more in the winter.` },
            // A tab it means to fill later: in its own Note, there at once.
            { paragraph: "¶+", text: fence("Notes") },
          ],
        },
      }),
    );
    expect(changed.status).toBe("applied");
    const afterTab = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    expect(afterTab.markdown.split("\n\n").slice(3)).toEqual([
      fence("Fleet"),
      "¶2 Two ferries were refitted over the winter.",
      fence("Costs"),
      "¶3 Fuel cost more in the winter.",
      fence("Notes"),
    ]);
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
      "tab Costs",
      "paragraph",
      "tab Notes",
    ]);
  });

  it("proposes a tab in the User's Note with the first Block it holds, one change to decide", async () => {
    const { core, agent, mind } = await paired();
    const read = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    const propose = (text: string) =>
      agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read.version,
          changes: [{ paragraph: "¶2+", text }],
        },
      });
    const proposed = structured<{ status: string; waiting: number }>(
      await propose(`${fence("Costs")}\n\nFuel cost more in the winter.`),
    );
    expect(proposed).toMatchObject({ status: "applied", waiting: 0 });
    const afterUserTab = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    expect(afterUserTab.markdown).toContain("Costs");
    expect(await shapeOf(core, mind.id)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
      "tab Costs",
      "paragraph",
    ]);

    const client = await connectToMind(core, mind.id);
    expect(waitingChanges(client.blocks)).toBe(0);
    const now = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    expect(now.markdown.split("\n\n").slice(-2)).toEqual([
      fence("Costs"),
      "¶3 Fuel cost more in the winter.",
    ]);
  });

  it("applies a tab holding only a picture and Undo takes it out with the picture", async () => {
    const { core, agent, mind } = await paired();
    const steps: string[] = [];
    core.on("agents.noteChanged", (change) => {
      if (change.kind === "changed" && change.step) steps.push(change.step);
    });
    const read = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    const proposed = structured<{ status: string; waiting: number }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read.version,
          changes: [
            {
              paragraph: "¶2+",
              text: `${fence("Plan")}\n\n![Deck plan](data:image/png;base64,${PNG})`,
            },
          ],
        },
      }),
    );
    expect(proposed).toMatchObject({ status: "applied", waiting: 0 });
    const client = await connectToMind(core, mind.id);
    const [tabBlock, picture] = client.blocks.toArray().slice(-2) as Y.XmlElement[];
    expect([tabBlock?.nodeName, picture?.nodeName]).toEqual([NOTE_TAB_NODE, PICTURE_NODE]);
    expect(steps).toHaveLength(1);
    expect(await core.undoAgentChange(steps[0] ?? "")).toBe("done");
    await client.settled();
    expect(await shapeOf(core, mind.id)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
    ]);
  });

  it("undoing an applied tab takes it out with what it held", async () => {
    const { core, agent, mind } = await paired();
    const steps: string[] = [];
    core.on("agents.noteChanged", (change) => {
      if (change.kind === "changed" && change.step) steps.push(change.step);
    });
    const read = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    // Its words may come in the change after it.
    const proposed = structured<{ status: string; waiting: number }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read.version,
          changes: [
            { paragraph: "¶1+", text: fence("Routes") },
            { paragraph: "¶+", text: "The island route ran daily." },
          ],
        },
      }),
    );
    expect(proposed).toMatchObject({ status: "applied", waiting: 0 });
    expect(steps).toHaveLength(1);
    expect(await core.undoAgentChange(steps[0] ?? "")).toBe("done");
    expect(await shapeOf(core, mind.id)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
    ]);
  });

  it("refuses a tab in a paragraph's rewrite: a tab is added after it", async () => {
    const { agent, mind } = await paired();
    const read = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    const refused = refusal(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read.version,
          changes: [{ paragraph: "¶1", text: `${fence("Costs")}\n\nFuel cost more.` }],
        },
      }),
    );
    expect(refused).toContain("¶1+");
  });

  it("keeps a picture an agent adds to a Note with tabs in the tab it adds it to", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbourline Ferries",
          markdown: "Sailings ran on time.\n\nTwo ferries were refitted.",
        },
      }),
    );
    // The User makes the Note two tabs, as the panel's New tab does.
    const client = await connectToMind(core, made.mindId);
    const tabBlock = (title: string) => {
      const block = new Y.XmlElement(NOTE_TAB_NODE);
      block.setAttribute("id", randomUUID());
      block.setAttribute(NOTE_TAB_TITLE_ATTRIBUTE, title);
      return block;
    };
    client.doc.transact(() => {
      client.blocks.insert(client.blocks.length - 1, [tabBlock("Fleet")]);
      client.blocks.insert(0, [tabBlock("Summary")]);
    });
    await client.settled();

    const read = structured<{ version: string; markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    expect(read.markdown.split("\n\n")).toEqual([
      fence("Summary"),
      "¶0 # Harbourline Ferries",
      "¶1 Sailings ran on time.",
      fence("Fleet"),
      "¶2 Two ferries were refitted.",
    ]);
    const changed = structured<{ status: string; markdown: string }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: made.mindId,
          version: read.version,
          changes: [{ paragraph: "¶2+", text: `![Refit](data:image/png;base64,${PNG})` }],
        },
      }),
    );
    expect(changed.status).toBe("applied");
    const afterPic = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    expect(afterPic.markdown.split("\n\n").slice(3)).toEqual([
      fence("Fleet"),
      "¶2 Two ferries were refitted.",
      "¶3 ![Refit](shown in the Note; its data is left out here)",
    ]);
    expect(await shapeOf(core, made.mindId)).toEqual([
      "tab Summary",
      "heading",
      "paragraph",
      "tab Fleet",
      "paragraph",
      PICTURE_NODE,
    ]);

    // Read whole, the picture stands in Fleet's tab.
    const whole = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
    );
    expect(whole.markdown).toContain(
      `${fence("Fleet")}\n\nTwo ferries were refitted.\n\n![Refit](shown in the Note; its data is left out here)`,
    );
  });

  it("names a tab without a title as the panel does, and keeps the title in a Note's first tab", async () => {
    const { core, agent, harbour } = await paired();
    const mind = await core.createMind({ title: "Harbour log", folderId: harbour.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [tab(""), note("Sailings ran on time."), tab(""), note("Refits.")]);
    await client.settled();
    const whole = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id } }),
    );
    expect(whole.markdown).toContain(
      [fence("Tab 1"), "# Harbour log", "Sailings ran on time.", fence("Tab 2"), "Refits."].join(
        "\n\n",
      ),
    );
  });

  it("numbers untitled tabs without a tab still waiting for the User", async () => {
    const { core, agent, harbour } = await paired();
    const mind = await core.createMind({ title: "Harbour log", folderId: harbour.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [tab(""), note("Sailings ran on time."), tab(""), note("Refits.")]);
    await client.settled();
    const before = structured<{ version: string; markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    // A >50% rewrite with a new tab waits for the User, so untitled tab numbering ignores the waiting tab.
    const held = structured<{ status: string }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: before.version,
          changes: [
            { paragraph: "¶1", text: "Winter ferries crossed the sound hourly." },
            { paragraph: "¶1+", text: `${fence("Costs")}\n\nFuel cost more.` },
          ],
        },
      }),
    );
    expect(held.status).toBe("waiting");
    const waiting = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );
    expect(waiting.markdown).not.toContain(fence("Costs"));
    expect(waiting.markdown).toContain(fence("Tab 2"));
  });

  it("reads a title that looks like a fence as the title, as read_mind writes it", async () => {
    const { core, agent } = await paired();
    const made = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Snippets",
          markdown: ["````tab", "```js", "````", "", "Run it daily."].join("\n"),
        },
      }),
    );
    expect(await shapeOf(core, made.mindId)).toEqual(["tab ```js", "heading", "paragraph"]);
  });

  // protects=an in-Note run reading its own held changes sees the Note tabs it added (while hiding other agents' held tabs and its own deleted tabs), and tab changes update both namedNote.version and settledOf.version; fails_when=tabLines filters out ownPending NOTE_TAB_NODEs so agents think tab creation failed
  it("shows a run's own held tab additions in namedNote while hiding others' and updates version", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const makeParagraph = (id: string, text: string, proposal?: Record<string, unknown>) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      if (proposal) p.setAttribute(PROPOSAL_ATTRIBUTE, proposal as never);
      const t = new Y.XmlText();
      t.insert(0, text);
      p.insert(0, [t]);
      return p;
    };
    const makeTab = (id: string, title: string, proposal?: Record<string, unknown>) => {
      const el = new Y.XmlElement(NOTE_TAB_NODE);
      el.setAttribute("id", id);
      el.setAttribute(NOTE_TAB_TITLE_ATTRIBUTE, title);
      if (proposal) el.setAttribute(PROPOSAL_ATTRIBUTE, proposal as never);
      return el;
    };

    const words = {
      waiting: "[waiting]",
      busy: "[busy]",
      yours: "*",
      untitledTab: (n: number) => `Tab ${n}`,
      citation: () => null,
    };

    doc.transact(() => {
      blocks.insert(0, [
        makeParagraph("p1", "Existing overview paragraph."),
        makeTab("tab-own", "Risk Register", { id: "prop-1", kind: "insert", request: "req-own" }),
        makeParagraph("p2", "FX volatility risk.", {
          id: "prop-1",
          kind: "insert",
          request: "req-own",
        }),
        makeTab("tab-other", "Other Draft", {
          id: "prop-2",
          kind: "insert",
          request: "req-other",
        }),
        makeParagraph("p3", "Other agent paragraph.", {
          id: "prop-2",
          kind: "insert",
          request: "req-other",
        }),
        makeTab("tab-deleted", "Old Tab", {
          id: "prop-3",
          kind: "delete",
          request: "req-own",
        }),
      ]);
    });

    const ownRead = namedNote(blocks, words, { ownPending: new Set(["req-own"]) });
    expect(ownRead.text).toContain(fence("Risk Register"));
    expect(ownRead.text).toContain("¶2* FX volatility risk.");
    expect(ownRead.text).not.toContain(fence("Other Draft"));
    expect(ownRead.text).not.toContain(fence("Old Tab"));
    expect(ownRead.text.indexOf(fence("Risk Register"))).toBeLessThan(
      ownRead.text.indexOf("¶2* FX volatility risk."),
    );

    const otherRead = namedNote(blocks, words);
    expect(otherRead.text).not.toContain(fence("Risk Register"));
    expect(otherRead.text).not.toContain(fence("Other Draft"));
    expect(otherRead.text).toContain(fence("Old Tab"));

    const settledBefore = settledOf(blocks, "pairing-1", () => false).version;
    const versionBefore = ownRead.version;
    doc.transact(() => {
      const ownTab = blocks.get(1) as Y.XmlElement;
      ownTab.setAttribute(NOTE_TAB_TITLE_ATTRIBUTE, "Risk Log");
    });
    const ownAfterRename = namedNote(blocks, words, { ownPending: new Set(["req-own"]) });
    const settledAfter = settledOf(blocks, "pairing-1", () => false).version;
    expect(ownAfterRename.version).not.toBe(versionBefore);
    expect(settledAfter).not.toBe(settledBefore);
  });
});
