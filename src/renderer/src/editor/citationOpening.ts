import type { EditorState } from "@tiptap/pm/state";
import type { CitationAttributes, CitationCheck } from "../../../core/api";
import { citationsOf } from "./alreadyCited";
import type { CitationLook } from "./citationLooks";
import { shownClaims } from "./claimChecks";
import { evidenceCheck } from "./quoteGroups";

export function citationOpening(
  state: EditorState,
  pos: number | undefined,
  citation: CitationAttributes,
  checked: CitationCheck,
  group: readonly CitationLook[],
  at: CitationLook | null,
) {
  const claim =
    checked === "found" && pos !== undefined
      ? shownClaims(state).findLast(({ sentence }) => sentence.from <= pos && pos < sentence.to)
      : undefined;
  if (group.length < 2)
    return {
      quote: citation.quote,
      pages: { pageFrom: citation.pageFrom, pageTo: citation.pageTo },
      check: evidenceCheck(claim, citation, checked),
    };

  // A viewer gives every quote opened together one tone. A mixed chip keeps both sets
  // in its card, and opens only the ones that agree with the selected quote.
  let members = group;
  let check = checked;
  if (claim?.shown.state === "contradicted") {
    const conflicts = new Set(
      citationsOf(state, claim)
        .filter(({ attributes }) => evidenceCheck(claim, attributes, checked) === "contradicted")
        .map(({ key }) => key),
    );
    const selected = at ?? group[0];
    const otherwise = selected !== undefined && conflicts.has(selected.key);
    if (otherwise) check = "contradicted";
    members = group.filter(({ key }) => conflicts.has(key) === otherwise);
  }
  const froms = members.flatMap((member) => member.pageFrom ?? []);
  const tos = members.flatMap((member) => member.pageTo ?? member.pageFrom ?? []);
  return {
    quote: at?.quote ?? members[0]?.quote ?? citation.quote,
    quotes: members.map((member) => member.quote),
    check,
    pages:
      froms.length > 0
        ? { pageFrom: Math.min(...froms), pageTo: Math.max(...tos) }
        : { pageFrom: citation.pageFrom, pageTo: citation.pageTo },
  };
}
