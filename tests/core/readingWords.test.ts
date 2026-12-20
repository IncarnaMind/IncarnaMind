import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { Document } from "../../src/core";
import { setUpWithDocuments } from "../helpers/citations";
import { wholeMind } from "../helpers/editing";
import { resolveChanges, shownWithChanges, writeMind } from "../helpers/minds";
import {
  judgesNothing,
  type ModelCall,
  type ScriptedReply,
  scriptedModel,
} from "../helpers/models";

/*
 * How an edit reads the User's words against the reply's (#2589): a space or a line break parts
 * two words only where there is one, never where another inline node stands between two letters;
 * and a character is read whole, as Unicode composes it, whatever UTF-16 units or marks it is typed
 * with. So a line the reply writes as it was, with its Citation, formula, footnote or line break,
 * reads the same, and a quote that joins or parts other words, or cuts a character, takes nothing out.
 */

const NOTES = {
  name: "Fees.md",
  contents: ["# Fees", "", "Fees and rates are paid every month by card."].join("\n"),
};

let ids = 0;
const text = (value: string): JSONContent => ({ type: "text", text: value });
const block = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: `block-${++ids}` },
  content,
});

/** A Citation of the Fees Document, as a Note holds one copied from an Answer. */
const citation = (fees: Document): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: "passage-1",
    documentId: fees.id,
    documentName: "Fees",
    contentHash: fees.contentHash,
    pageFrom: null,
    pageTo: null,
    quote: "Fees and rates are paid every month by card",
    check: "found",
    checkReason: null,
  },
});

interface Atom {
  name: string;
  node: (fees: Document) => JSONContent;
  /** How the passage shows it, and the reply writes it back. */
  shown: string;
}

const ATOMS: readonly Atom[] = [
  { name: "a Citation", node: citation, shown: "[1]" },
  {
    name: "a footnote",
    node: () => ({ type: "footnote", attrs: { id: "fn-1" }, content: [text("Paid by card.")] }),
    shown: "[^1]",
  },
  { name: "a formula", node: () => ({ type: "inlineMath", attrs: { latex: "x" } }), shown: "$x$" },
  { name: "a line break", node: () => ({ type: "hardBreak" }), shown: "\n" },
];

/** A Note whose second line has `atom` between two Latin letters, and a reply that keeps or rewrites that line. */
const LINES = {
  en: {
    first: "Rates are monthly.",
    around: ["Fees and rates are", "monthly."],
    rewritten: "paid monthly.",
    last: "Fees are monthly.",
    added: "Gym fees are monthly.",
    asked: "Add a line on gym fees at the top; keep the existing lines.",
  },
  zh: {
    first: "税费按月支付。",
    around: ["费用和税费按 VAT", "tax 月付。"],
    rewritten: "tax 每月付。",
    last: "费用按月支付。",
    added: "保险费按月支付。",
    asked: "在最上面加一行保险费，原有的各行都保留。",
  },
} as const;

function replyFor(language: "en" | "zh", atom: Atom, keeps: boolean): string {
  const lines = LINES[language];
  const second = `${lines.around[0]}${atom.shown}${keeps ? lines.around[1] : lines.rewritten}`;
  return [lines.added, second, lines.last].join("\n\n");
}

async function onNote(
  language: "en" | "zh",
  atom: Atom,
  reply: (call: ModelCall) => ScriptedReply,
) {
  const set = await setUpWithDocuments(scriptedModel(reply, { generate: judgesNothing }), [NOTES]);
  const fees = set.documents[0] as Document;
  const lines = LINES[language];
  writeMind(set.client, [
    block(text(lines.first)),
    block(text(lines.around[0]), atom.node(fees), text(lines.around[1])),
    block(text(lines.last)),
  ]);
  await set.client.settled();
  return set;
}

const CASES = (["en", "zh"] as const).flatMap((language) =>
  ATOMS.flatMap((atom) =>
    [true, false].map((keeps) => ({
      language,
      atom,
      keeps,
      name: atom.name,
      how: keeps ? "writes as it was" : "rewrites",
    })),
  ),
);

describe("An inline node between two letters reads the same in the Note and the reply (#2589)", {
  timeout: 30_000,
}, () => {
  test.each(CASES)(
    "$language, $name in a line the reply $how, through Edit with AI",
    async ({ language, atom, keeps }) => {
      const reply = replyFor(language, atom, keeps);
      const { core, mind, client } = await onNote(language, atom, (call) =>
        /<passage>\n/.test(call.prompt) ? { text: `${reply}\n<why>Done.</why>` } : { text: "OK." },
      );

      await core.editWithAi(wholeMind(client, mind.id, LINES[language].asked));
      await client.settled();
      await resolveChanges(client, "accept");

      // Kept as it was, the line after says nothing of the first, which stays; rewritten, it reads
      // as a rename, and the first takes the reply's first (the residue of a rename's shape).
      expect(shownWithChanges(client).includes(LINES[language].first)).toBe(keeps);
    },
  );

});










/** A line with no words of its own between two kept ones, written again by the reply in other Unicode forms. */
const RETYPED = [
  {
    case: "en, composed accents written again decomposed",
    lines: ["The résumé fees are due.", "The résumé is due.", "The résumé fees and forms are due."],
    changed: "The résumé fees and forms are due in May.",
  },
  {
    case: "ko, Hangul syllables written again as their letters",
    lines: ["열쇠 비용은 매달 낸다.", "열쇠는 매달 낸다.", "열쇠 비용과 열쇠는 매달 낸다."],
    changed: "열쇠 비용과 열쇠는 오월부터 매달 낸다.",
  },
] as const;

describe("A line the reply writes as it was reads the same, however its characters are typed (#2589)", {
  timeout: 30_000,
}, () => {
  test.each(RETYPED)("$case, through Edit with AI", async (each) => {
    const reply = [each.lines[0], each.lines[1].normalize("NFD"), each.changed].join("\n\n");
    const { core, mind, client } = await setUpWithDocuments(
      scriptedModel(
        (call: ModelCall): ScriptedReply =>
          /<passage>\n/.test(call.prompt)
            ? { text: `${reply}\n<why>Done.</why>` }
            : { text: "OK." },
        { generate: judgesNothing },
      ),
      [],
    );
    writeMind(
      client,
      each.lines.map((line) => block(text(line))),
    );
    await client.settled();

    await core.editWithAi(wholeMind(client, mind.id, "Change the last line."));
    await client.settled();
    await resolveChanges(client, "accept");

    expect(shownWithChanges(client).map((line) => line.normalize("NFC"))).toEqual([
      each.lines[0],
      each.lines[1],
      each.changed,
    ]);
  });
});
