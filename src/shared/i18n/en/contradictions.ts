export const messages = {
  "contradictions.after": "After “{document}” changed: {result}",
  "contradictions.ask": "Check {count} cited sentences against this Folder’s other Documents?",
  "contradictions.ask.one": "Check 1 cited sentence against this Folder’s other Documents?",
  "contradictions.cancel": "Not now",
  "contradictions.check": "Check",
  "contradictions.command": "Check for contradictions",
  "contradictions.command.keywords":
    "contradictions conflict contradicted cited claims Folder watch",
  "contradictions.command.purpose": "Where your Documents disagree with this note’s Citations",
  "contradictions.found": "{contradicted} of {count} cited sentences contradicted",
  "contradictions.none": "No contradictions in {count} cited sentences",
  "contradictions.none.one": "No contradiction in 1 cited sentence",
  "contradictions.noneChecked": "None of the {count} cited sentences could be checked",
  "contradictions.noneChecked.one": "The cited sentence couldn’t be checked",
  "contradictions.notChecked": "{count} not checked",
} as const satisfies Record<string, string>;
