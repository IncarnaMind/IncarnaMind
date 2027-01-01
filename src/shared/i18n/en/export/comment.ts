export const messages = {
  "export.comment.aiText": "Written by IncarnaMind",
  "export.comment.contradicted": "Contradicted by the Documents checked ({source})",
  "export.comment.notFound": "Quote not found in {source}: “{quote}”",
  "export.comment.notFound.noQuote": "Quote not found in {source}",
  "export.comment.recordCite.candidates": "Documents to choose from: {candidates}",
  "export.comment.recordCite.nearby": "Nearby suggestion: {source}\n{passage}",
  "export.comment.recordCite.passage": "Passage: {passage}",
  "export.comment.recordCite.result": "{raw}: {outcome}",
  "export.comment.sentence.citedCaseUnchecked": "Cited case not checked: not in the Documents.",
  "export.comment.sentence.contradicted": "Contradicted: {says}",
  "export.comment.sentence.contradicted.plain": "Contradicted by the Documents checked.",
  "export.comment.sentence.contradicted.worked":
    "Contradicted: the Documents checked give {shown}, and the sentence says {stated}.",
  "export.comment.sentence.contradicted.worked.at least":
    "Contradicted: the Documents checked give {shown}, and the sentence says at least {stated}.",
  "export.comment.sentence.contradicted.worked.at most":
    "Contradicted: the Documents checked give {shown}, and the sentence says at most {stated}.",
  "export.comment.sentence.documentsCover":
    "The Documents checked support {covered}, not the parts about {uncovered}.",
  "export.comment.sentence.needs-recheck.context":
    "Needs re-check: the surrounding context has changed since it was checked.",
  "export.comment.sentence.needs-recheck.document-not-cited":
    "Needs re-check: a Document it was checked against is marked Not cited.",
  "export.comment.sentence.needs-recheck.document-removed":
    "Needs re-check: a Document it was checked against was deleted.",
  "export.comment.sentence.needs-recheck.edited": "Needs re-check: changed since it was checked.",
  "export.comment.sentence.needs-recheck.figures":
    "Needs re-check: checked before each of its figures was checked with its own source.",
  "export.comment.sentence.needs-recheck.library":
    "Needs re-check: the Documents have changed since it was checked.",
  "export.comment.sentence.needs-recheck.linked-page":
    "Needs re-check: it links to a page that is new since it was checked.",
  "export.comment.sentence.needs-recheck.new-version":
    "Needs re-check: a Document it was checked against has a new version.",
  "export.comment.sentence.needs-recheck.reach":
    "Needs re-check: it rests on a Document outside the Folders the AI reads.",
  "export.comment.sentence.needs-recheck.referent":
    "Needs re-check: the record cite its Id. or supra refers back to has changed.",
  "export.comment.sentence.needs-recheck.scope":
    "Needs re-check: the note is in another Folder now, and this result rested on the whole Folder.",
  "export.comment.sentence.needs-recheck.search-scope":
    "Needs re-check: the note’s Search scope has changed since.",
  "export.comment.sentence.notFound": "Not found in the Documents checked.",
  "export.comment.sentence.inNote": "In this footnote: “{sentence}”",
  "export.comment.sentence.inEndnote": "In this endnote: “{sentence}”",
  "export.comment.sentence.ownWorkings":
    "Unsupported: only the author’s own working file says this.",
  "export.comment.sentence.placed": "{said} ({source}).",
  "export.comment.sentence.quoted": "{said} (“{quote}”, {source}).",
  "export.comment.sentence.unsupported.citation":
    "Unsupported: the Citation supports {covered}, not the parts about {uncovered}.",
  "export.comment.sentence.unsupported.citations":
    "Unsupported: the Citations support {covered}, not the parts about {uncovered}.",
  "export.comment.sentence.unsupported.covers":
    "Unsupported: the Documents support {covered}, not the parts about {uncovered} (“{quote}”, {source}).",
  "export.comment.sentence.unsupported.differs":
    "Unsupported: the Documents checked say something different (“{quote}”, {source}).",
  "export.comment.sentence.unsupported.notConfirmed":
    "Unsupported: a passage may say otherwise, but the check couldn’t confirm it.",
  "export.comment.sentence.unsupported.notConfirmed.reason":
    "Unsupported: a passage may say otherwise, but the check couldn’t confirm it. {reason}",
  "export.comment.sentence.unsupported.plain": "Unsupported by the Documents checked.",
  "export.comment.sentence.unsupported.reason": "Unsupported: {reason}",
  "export.comment.sentence.verdict": "{verdict}: {reason}",
  "export.comment.unsupported": "Unsupported by the Documents checked ({source})",
} as const satisfies Record<string, string>;
