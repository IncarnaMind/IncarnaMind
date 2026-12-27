/**
 * The conversation rewrites a sentence of a Note while that Note is being checked (#5048): the
 * check's correction is for the old words, so it is never offered on the new ones. The core's own
 * check and edit, read as the Note's page reads them, in English and Chinese.
 */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { ClaimChecks, shownClaims } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { changeToMake } from "../../src/renderer/src/ownChange";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { refusal, structured } from "../helpers/handedFiles";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";

vi.mock("../../src/renderer/src/core", () => ({ core: { on: () => () => {} } }));
vi.mock("../../src/renderer/src/editWithAi", () => ({
  useEdits: { getState: () => ({ pending: {} }) },
}));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: vi.fn() }));
vi.mock("../../src/renderer/src/handedFiles", () => ({ checksHandedFile: () => false }));

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const WORDS = {
  en: {
    source: "The north quay holds 42 boats.\n\nThe south quay holds 19 boats.",
    north: "The north quay holds 45 boats.",
    south: "The south quay holds 17 boats.",
    northNow: "The north quay holds 45 boats in summer.",
    southNow: "In winter the south quay holds 17 boats.",
    changes: [
      { replace: "45", with: "42" },
      { replace: "17", with: "19" },
    ],
    quotes: ["The north quay holds 42 boats.", "The south quay holds 19 boats."],
    query: "quay boats",
    explanation: "The survey gives another number.",
  },
  zh: {
    source: "北码头可停泊 42 艘船。\n\n南码头可停泊 19 艘船。",
    north: "北码头可停泊 45 艘船。",
    south: "南码头可停泊 17 艘船。",
    northNow: "夏季北码头可停泊 45 艘船。",
    southNow: "冬季南码头可停泊 17 艘船。",
    changes: [
      { replace: "45", with: "42" },
      { replace: "17", with: "19" },
    ],
    quotes: ["北码头可停泊 42 艘船。", "南码头可停泊 19 艘船。"],
    query: "码头 停泊",
    explanation: "调查报告里是另一个数。",
  },
} as const;

/** The sentences whose correction the Note's page offers now. */
function offered(doc: Y.Doc, mindId: string): string[] {
  const shown = new Y.Doc();
  Y.applyUpdate(shown, Y.encodeStateAsUpdate(doc));
  const editor = new Editor({
    extensions: [
      ...noteExtensions(),
      ClaimChecks,
      CitationNumbers,
      Collaboration.configure({ document: shown, field: MIND_CONTENT_FIELD }),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  const found = shownClaims(editor.state).flatMap((claim) =>
    changeToMake(editor, mindId, claim).ok ? [claim.sentence.text] : [],
  );
  editor.destroy();
  shown.destroy();
  return found;
}

describe.each(Object.entries(WORDS))("a sentence changed while its Note is checked, %s", (_, w) => {
  beforeAll(() => buildAgentShim(), 60_000);

  // protects=a correction is offered on the words it was made for and on no others, whether the sentence changes after its result or before it; fails_when=the page offers to change words the check never read.
  test("is offered no correction made for its old words", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []));
    onTestFinished(() => core.close());
    const [survey] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "Survey.md", w.source),
    ]);
    if (!survey) throw new Error("The survey wasn't added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(survey.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch, pairing } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = (name: string, args: Record<string, unknown>) =>
      agent.callTool({ name, arguments: args });
    const { mindId } = structured<{ mindId: string }>(
      await call("create_mind", { title: "Quays", markdown: `${w.north}\n\n${w.south}` }),
    );
    await removeCreatedTitle(core, mindId, "Quays");
    const client = await connectToMind(core, mindId);
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });

    const { passages } = structured<{ passages: { passageId: string }[] }>(
      await call("search", { query: w.query }),
    );
    const cites: string[] = [];
    for (const quote of w.quotes) {
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await call("cite", { citations: passages.map(({ passageId }) => ({ passageId, quote })) }),
      );
      cites.push(citations.find((each) => each.cite !== null)?.cite ?? "");
    }
    const drawn = structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await call("check_mind_yourself", { mindId }),
    );
    const report = (text: string, at: 0 | 1) =>
      call("report_check", {
        mindId,
        task: drawn.task,
        results: [
          {
            n: drawn.sentences.find((each) => each.text === text)?.n,
            verdict: "contradicted",
            cites: [cites[at]],
            explanation: w.explanation,
            change: w.changes[at],
          },
        ],
      });
    const rewrite = async (paragraph: string, text: string) => {
      const { version } = structured<{ version: string }>(
        await call("read_mind", { mindId, named: true }),
      );
      structured(
        await call("propose_changes", { mindId, version, changes: [{ paragraph, text }] }),
      );
      await client.settled();
    };

    structured(await report(w.north, 0));
    await client.settled();
    expect(offered(client.doc, mindId)).toEqual([w.north]);

    // Changed after its result, and changed before it: neither may be offered the old correction.
    await rewrite("¶1", w.northNow);
    expect(offered(client.doc, mindId)).toEqual([]);
    await rewrite("¶2", w.southNow);
    const late = await report(w.south, 1);
    await client.settled();
    expect(offered(client.doc, mindId)).toEqual([]);
    expect(refusal(late)).toMatch(/note changed/);

    const again = structured<{ sentences: { text: string }[] }>(
      await call("check_mind_yourself", { mindId }),
    );
    expect(again.sentences.map((each) => each.text)).toEqual([w.northNow, w.southNow]);
  });
});
