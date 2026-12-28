export const messages = {
  "claim.recheck.context": "The surrounding context has changed since it was checked.",
  "claim.recheck.document-not-cited": "A Document it was checked against is marked Not cited.",
  "claim.recheck.document-removed": "A Document it was checked against was deleted.",
  "claim.recheck.edited": "The sentence has changed since it was checked.",
  "claim.recheck.figures":
    "It was checked before each of its figures was checked with its own source.",
  "claim.recheck.library": "Your Library has changed since this was checked.",
  "claim.recheck.linked-page": "It links to a page that is new since it was checked.",
  "claim.recheck.new-version": "A Document it was checked against has a new version.",
  "claim.recheck.reach": "It rests on a Document outside the Folders your AI reads.",
  "claim.recheck.referent": "The record cite its Id. or supra refers back to has changed.",
  "claim.recheck.scope":
    "The note is in another Folder now, and this result rested on the whole Folder.",
  "claim.recheck.search-scope": "The note’s Search scope has changed since.",
} as const satisfies Record<string, string>;
