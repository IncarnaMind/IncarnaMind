/**
 * Word equation patching helpers (#1037):
 * - Preserves original `<m:oMath>` XML byte-for-byte when unedited inline equations are moved,
 *   merged, copied, or duplicated across paragraphs, and when unedited display equations are
 *   duplicated (`MathCatalog`).
 * - Matches stored `wordAtom` equations from Notes imported by earlier versions against the
 *   base `inlineMath` / `blockMath` nodes produced from the same OMML element.
 * - Preserves `<w:pPr>` and `<m:oMathParaPr>` when a display equation (`blockMath`) is edited,
 *   tracking the old `<m:oMathPara>` in `<w:del>` and the new one in `<w:ins>` when Track
 *   changes is on.
 */
import type { WordDocument } from "../../documents/formats/docxImport";
import { child, type XmlElement } from "../../documents/formats/xml";
import { latexToOmml } from "../math";
import { type Namespaces, openTag, rescoped, scopeOf, sliceOf } from "../packagePatch/text";
import { escapeXml, type WordIds } from "../wordml";
import { type Review, trackInline } from "../wordReview";
import type { Counterpart } from "./mind";
import { special, type Token } from "./paragraph";
import { withWordChanges } from "./wholeChanges";

interface BasedRef {
  counterpart: Counterpart;
  element: XmlElement;
}

/** Tracks imported OMML elements for byte-exact reuse and old-Note atom matching. */
export class MathCatalog {
  /** Base `source` ("m:oMath#1", "m:oMathPara#2") → token key ("\u0001math:...") of base maths. */
  private readonly keyBySource = new Map<string, string>();
  /** All imported inline `<m:oMath>` elements by LaTeX (for copying or duplicating). */
  private readonly inlineByLatex = new Map<string, XmlElement[]>();
  /** Imported inline `<m:oMath>` elements no longer matched in their home paragraph (for move/merge). */
  private readonly unmatchedByLatex = new Map<string, XmlElement[]>();
  /** Imported display `<w:p>` elements by LaTeX (for duplicating a `blockMath` paragraph). */
  private readonly blockByLatex = new Map<string, XmlElement[]>();

  constructor(
    private readonly text: string,
    private readonly parents: ReadonlyMap<XmlElement, XmlElement>,
    base: WordDocument,
    based: ReadonlyMap<string, BasedRef>,
    current: readonly Counterpart[],
  ) {
    // Count how many inlineMath of each LaTeX remain in each home paragraph.
    const currentInlineCount = new Map<string, Map<string, number>>();
    for (const cp of current) {
      if (cp.kind !== "paragraph" || !cp.key) continue;
      const counts = currentInlineCount.get(cp.key) ?? new Map<string, number>();
      for (const node of cp.node.content ?? []) {
        if (node.type !== "inlineMath") continue;
        const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
        counts.set(latex, (counts.get(latex) ?? 0) + 1);
      }
      currentInlineCount.set(cp.key, counts);
    }

    for (const [key, { counterpart, element }] of based) {
      if (counterpart.kind === "paragraph") {
        const remaining = new Map(currentInlineCount.get(key) ?? []);
        for (const node of counterpart.node.content ?? []) {
          if (node.type !== "inlineMath") continue;
          const run = base.origins.get(node);
          if (!run) continue;
          const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
          const place = base.places.placeOf(run);
          if (place) this.keyBySource.set(place, `\u0001math:${latex}`);
          const all = this.inlineByLatex.get(latex) ?? [];
          all.push(run);
          this.inlineByLatex.set(latex, all);
          const left = remaining.get(latex) ?? 0;
          if (left > 0) {
            remaining.set(latex, left - 1);
          } else {
            const unmatched = this.unmatchedByLatex.get(latex) ?? [];
            unmatched.push(run);
            this.unmatchedByLatex.set(latex, unmatched);
          }
        }
      } else if (counterpart.node.type === "blockMath") {
        const oMathPara = child(element, "m:oMathPara");
        const latex =
          typeof counterpart.node.attrs?.latex === "string" ? counterpart.node.attrs.latex : "";
        if (oMathPara) {
          const place = base.places.placeOf(oMathPara);
          if (place) this.keyBySource.set(place, `\u0001math:${latex}`);
        }
        const list = this.blockByLatex.get(latex) ?? [];
        list.push(element);
        this.blockByLatex.set(latex, list);
      }
    }
  }

  /** Returns the base math token key for a stored `wordAtom` equation from an earlier import. */
  keyForAtom(source: string): string | undefined {
    return this.keyBySource.get(source);
  }

  /** Returns an original `<m:oMath>` for an unedited moved, merged, copied or duplicated equation. */
  inlineOrigin(latex: string): XmlElement | null {
    const unmatched = this.unmatchedByLatex.get(latex);
    if (unmatched && unmatched.length > 0) return unmatched.shift() ?? null;
    return this.inlineByLatex.get(latex)?.[0] ?? null;
  }

  /** Returns a rescoped copy of an original display equation paragraph for an unedited duplicate. */
  blockDuplicate(latex: string, scope: Namespaces): string | null {
    const orig = this.blockByLatex.get(latex)?.[0];
    if (!orig) return null;
    const from = scopeOf(this.parents.get(orig) ?? orig, this.parents);
    return rescoped(sliceOf(this.text, orig), from, scope).replace(
      /\s(?:w14:paraId|w14:textId)="[^"]*"/g,
      "",
    );
  }

  /** Writes an edited imported display equation, keeping `<w:pPr>`, `<m:oMathParaPr>`, and Track changes. */
  writeBlock(
    counterpart: Counterpart,
    based: BasedRef,
    scope: Namespaces,
    inPlace: boolean,
    review: Review,
    ids: WordIds,
    newXml: (xml: string, scope: Namespaces) => string,
  ): string {
    return writeBlockMath({
      text: this.text,
      parents: this.parents,
      counterpart,
      based,
      scope,
      inPlace,
      review,
      ids,
      newXml,
    });
  }
}

/**
 * Base tokens for a `<w:p>` imported as `blockMath`: a single token for its `<m:oMathPara>`
 * so a stored `paragraph` from an earlier version (holding the equation as a `wordAtom`) aligns
 * cleanly with it without duplicating or stranding the original equation.
 */
export function baseBlockMathTokens(based: BasedRef): Token[] {
  const oMathPara = child(based.element, "m:oMathPara");
  if (!oMathPara) return [];
  const latex =
    typeof based.counterpart.node.attrs?.latex === "string"
      ? based.counterpart.node.attrs.latex
      : "";
  return withWordChanges(
    [
      {
        ...special({ kind: "math", latex }),
        key: `\u0001math:${latex}`,
        run: oMathPara,
        pending: {},
      },
    ],
    based.counterpart.pending,
  );
}

/**
 * Writes an edited imported display equation (`blockMath`), keeping the original `<w:p>` tag,
 * `<w:pPr>` and `<m:oMathParaPr>`. When edited in place with Track changes on, wraps the old
 * `<m:oMathPara>` in `<w:del>` and the new one in `<w:ins>`.
 */
export function writeBlockMath(options: {
  text: string;
  parents: ReadonlyMap<XmlElement, XmlElement>;
  counterpart: Counterpart;
  based: BasedRef;
  scope: Namespaces;
  inPlace: boolean;
  review: Review;
  ids: WordIds;
  newXml: (xml: string, scope: Namespaces) => string;
}): string {
  const { text, parents, counterpart, based, scope, inPlace, review, ids, newXml } = options;
  const { element } = based;
  const open = openTag(text, element);
  const pPrEl = child(element, "w:pPr");
  const pPr = pPrEl ? sliceOf(text, pPrEl) : "";
  const origPara = child(element, "m:oMathPara");
  const oMathParaOpen = origPara ? openTag(text, origPara) : "<m:oMathPara>";
  const oMathParaPr = origPara ? child(origPara, "m:oMathParaPr") : undefined;
  const paraPrXml = oMathParaPr ? sliceOf(text, oMathParaPr) : "";
  const latex =
    typeof counterpart.node.attrs?.latex === "string" ? counterpart.node.attrs.latex : "";
  const empty = latex.trim() === "";
  const mathScope = scopeOf(origPara ?? element, parents);
  const oMath = empty ? null : latexToOmml(latex, true);
  const newContent = oMath
    ? `${oMathParaOpen}${paraPrXml}${newXml(oMath, mathScope)}</m:oMathPara>`
    : empty
      ? ""
      : `<w:r><w:t xml:space="preserve">$$${escapeXml(latex)}$$</w:t></w:r>`;
  const track = inPlace && !counterpart.pending.inserted;
  const userDelete = track ? review.user("delete") : null;
  const userInsert = track ? review.user("insert") : null;
  const body =
    userDelete && userInsert && origPara
      ? `${trackInline(sliceOf(text, origPara), userDelete, ids)}${newContent ? trackInline(newContent, userInsert, ids) : ""}`
      : newContent;
  const xml = `${open}${pPr}${body}</w:p>`;
  return inPlace ? xml : rescoped(xml, scopeOf(parents.get(element) ?? element, parents), scope);
}
