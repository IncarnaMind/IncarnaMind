export const messages = {
  "claim.reason.absence-other-document":
    "Verdict hidden: the model’s quote is from another Document than the sentence’s.",
  "claim.reason.absence-read-limit":
    "A sentence that says something is absent needs its Document read whole.",
  "claim.reason.absence-unconfirmed":
    "Verdict hidden: the quote the model gave doesn’t show what the sentence says is absent.",
  "claim.reason.analysis": "From the Analysis · not recalculated",
  "claim.reason.analysis-gone": "The Analysis it came from is no longer available",
  "claim.reason.analysis-unnamed": "The sentence doesn’t clearly say this figure is {detail}",
  "claim.reason.answer-failed": "The Answer stopped with an error before this was checked.",
  "claim.reason.assistant-conclusion":
    "The assistant’s own conclusion wasn’t checked. The rest of the sentence is supported.",
  "claim.reason.beyond-reach":
    "{detail} can’t read every Document in this search. Share the Folder in Settings › AI, or Move to…",
  "claim.reason.beyond-reach.unnamed":
    "Your AI can’t read every Document in this search. Share the Folder in Settings › AI, or Move to…",
  "claim.reason.cites-itself":
    "Your AI gave the text being checked as its own source. Check it again.",
  "claim.reason.consent-revoked": "Not checked: you turned off sending to this service.",
  "claim.reason.consent-widened": "Checks now send more than when you allowed them",
  "claim.reason.cost-cap": "Nothing was sent: checking it could go over your monthly cap.",
  "claim.reason.cut-short": "The model’s reply reached its length limit and was cut short.",
  "claim.reason.document-removed": "The Document has been deleted.",
  "claim.reason.empty": "The model gave an empty reply.",
  "claim.reason.evidence-unkept":
    "IncarnaMind couldn’t keep the evidence for this sentence. Try again.",
  "claim.reason.failed": "The check failed: {detail}",
  "claim.reason.failed.unknown": "The check couldn’t be completed. Check again in a moment.",
  "claim.reason.figures-not-read": "The figures in “{document}”, {location}, couldn’t be read.",
  "claim.reason.figures-not-read.unknown": "The figures in a Document couldn’t be read.",
  "claim.reason.figures-not-read.whole": "The figures in “{document}” couldn’t be read.",
  "claim.reason.found-elsewhere":
    "Verdict hidden: the backing quote isn’t among its Citations. Cite it, then check again.",
  "claim.reason.kept-inside": "Kept inside {detail}",
  "claim.reason.library-unsettled": "Only your Library’s counts, names and kinds can be checked.",
  "claim.reason.local-mode": "Not checked: everything stays on this computer.",
  "claim.reason.malformed": "The model’s reply couldn’t be read.",
  "claim.reason.no-evidence": "Verdict hidden: the model’s quote isn’t in that Document.",
  "claim.reason.no-quote": "Verdict hidden: the model gave no quote.",
  "claim.reason.no-text": "The cited place has no text, e.g. a scan.",
  "claim.reason.number-not-worked-out":
    "Verdict hidden: no quote gives this number, and it couldn’t be worked out. Check your Document.",
  "claim.reason.number-unquoted":
    "Verdict hidden: no quote found gives this number, and this model can’t work it out from the Documents’ numbers. Compare it with your Document.",
  "claim.reason.other-cell":
    "Verdict hidden: the model named another row or column of the table for this number.",
  "claim.reason.out-of-credit": "The model’s service says the credit balance is too low.",
  "claim.reason.outside-scope": "“{detail}” is outside the Search scope.",
  "claim.reason.outside-scope.unnamed": "A Document is outside the Search scope.",
  "claim.reason.pages-reading": "Not checked yet: pages of “{detail}” are still being read.",
  "claim.reason.pages-reading-many":
    "Not checked yet: pages of {detail} Documents are still being read.",
  "claim.reason.plan-limit": "Your plan’s usage limit is reached.",
  "claim.reason.rate-limit": "The model’s service is busy for now. Check again in a moment.",
  "claim.reason.read-budget": "Stopped · {spent} spent",
  "claim.reason.read-budget.unknown": "Stopped at the most this read may spend.",
  "claim.reason.readings-unsettled": "“{detail}” could be read several ways, so it wasn’t checked.",
  "claim.reason.refused": "The model declined to check it.",
  "claim.reason.rows-cut":
    "Not checked: “{detail}” is over 200,000 rows. Split into smaller sheets or files and check again.",
  "claim.reason.rows-run-failed":
    "Not checked: working it out from “{detail}” failed. Check again to retry.",
  "claim.reason.rows-run-timed-out":
    "Not checked: working this out from “{detail}” took longer than a minute.",
  "claim.reason.rows-unavailable":
    "Not checked: Python couldn’t run here to work this out from “{detail}”.",
  "claim.reason.sentence-figures-not-read": "The figures in this sentence couldn’t be read.",
  "claim.reason.sign-unclear":
    "The Document doesn’t settle this bracketed amount’s sign, so it wasn’t checked.",
  "claim.reason.sign-word":
    "“{amount}” may be negative because of “{word}” nearby, so it wasn’t checked.",
  "claim.reason.sign-word.unknown":
    "A word nearby may make an amount here negative, so it wasn’t checked.",
  "claim.reason.signed-out": "{detail} isn’t signed in on this computer.",
  "claim.reason.signed-out.unnamed": "Your AI isn’t signed in on this computer.",
  "claim.reason.stopped": "Stopped before it was checked.",
  "claim.reason.timed-out": "The model didn’t reply within {detail} seconds.",
  "claim.reason.too-long": "Too long to check in one piece.",
  "claim.reason.too-many":
    "Not checked yet: only the first {cap} cited sentences are checked as they’re written",
  "claim.reason.two-readings": "“{shown}” could mean {first} or {second}, so it wasn’t checked.",
  "claim.reason.two-readings.unknown":
    "A figure here could be read more than one way, so it wasn’t checked.",
  "claim.reason.unread": "Verdict hidden: the model didn’t read your Documents.",
  "claim.reason.unsure-word":
    "Can’t check this quote: “{detail}” was read from a scan or picture. Compare it with the original.",
  "claim.reason.unsure-word.unnamed":
    "Can’t check this quote: it was read from a scan or picture. Compare it with the original.",
  "claim.reason.workbook-changed":
    "The workbook no longer gives this figure: ask again to work it out from it now.",
  "claim.reason.workbook-circular":
    "Its formulas refer to each other, so this figure can’t be checked.",
  "claim.reason.workbook-differs":
    "Excel’s saved value differs from the formulas: open and save the workbook in Excel.",
  "claim.reason.workbook-external":
    "Can’t be checked: it links to another file, which IncarnaMind can’t read.",
  "claim.reason.workbook-no-saved-value":
    "A formula it uses has no value saved by Excel, so this figure can’t be checked.",
  "claim.reason.workbook-not-read":
    "It uses a hidden sheet, or rows, that weren’t read, so this figure can’t be checked.",
  "claim.reason.workbook-text":
    "It’s a text result, such as “OK” or “Breach”, so it isn’t checked against a number.",
  "claim.reason.workbook-unsupported":
    "It uses a formula IncarnaMind can’t work out, so this figure can’t be checked.",
  "claim.reason.workbook-volatile":
    "Can’t be checked: it uses a value that changes on every recalculation.",
  "claim.reason.working-not-sent":
    "Checked when you run Check: the background check doesn’t send its working.",
} as const satisfies Record<string, string>;
