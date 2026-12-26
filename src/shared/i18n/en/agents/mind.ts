export const messages = {
  "agents.mind.afterUnknown":
    "No page in this list matches that cursor: call list_minds without after, then pass the cursor its left line names.",
  "agents.mind.busy": "(being written)",
  "agents.mind.emptyRange": "This note is empty: it has no paragraphs to read from {from}.",
  "agents.mind.fromOrOffset": "Pass either from or offset, not both.",
  "agents.mind.fromOutOfRange": "{from} isn’t in this note: its paragraphs are {first} to {last}.",
  "agents.mind.left":
    "Not the whole note: {count} of its {total} characters are still to read. Read on with offset {offset}.",
  "agents.mind.leftOut":
    "(the User’s own paragraph stands here, complete, but switched off for AI, so you aren’t given its text; leave it, and don’t call it empty or a placeholder)",
  "agents.mind.leftOutChosen":
    "(the User’s own paragraph stands here, complete, but switched off for AI: you’re given only the words they chose in it, and a change here replaces only them)",
  "agents.mind.leftOutMany":
    "(the User’s own paragraphs stand here, complete, but switched off for AI, so you aren’t given their text; leave them, and don’t call them empty or placeholders)",
  "agents.mind.leftNamed":
    "Not the whole note: {count} of its {total} characters remain from {from}. Read on with named: true and from “{from}”.",
  "agents.mind.leftNamedMid":
    "Not the whole note: {count} of its {total} characters remain inside {paragraph}. Read on with named: true and offset {offset} (without from or to).",
  "agents.mind.leftNamedMidTo":
    "Not the whole range: {count} characters remain inside {paragraph}. Read on with named: true, offset {offset} and to “{to}” (without from).",
  "agents.mind.leftNamedOffset":
    "Not the whole note: {count} of its {total} characters remain. Read on with named: true and offset {offset} (without from or to).",
  "agents.mind.leftNamedTo":
    "Not the whole range: read on with named: true, from “{from}” and to “{to}”.",
  "agents.mind.listCantFit.one":
    "One note couldn’t fit in this result size limit even shortened: open it in IncarnaMind or read it by mindId with read_mind.",
  "agents.mind.listCantFit.other":
    "{count} notes couldn’t fit in this result size limit even shortened: see them in IncarnaMind or read by mindId with read_mind.",
  "agents.mind.listCanvasesCantFit.one":
    "One Canvas couldn’t fit in this result size limit even shortened: see it in IncarnaMind or read it by canvasId with read_canvas.",
  "agents.mind.listCanvasesCantFit.other":
    "{count} Canvases couldn’t fit in this result size limit even shortened: see them in IncarnaMind or read by canvasId with read_canvas.",
  "agents.mind.listCanvasesLeft.one":
    "1 more Canvas isn’t listed, to keep this answer short: list_minds with after “{after}” lists it.",
  "agents.mind.listCanvasesLeft.other":
    "{count} more Canvases aren’t listed, to keep this answer short: list_minds with after “{after}” lists them.",
  "agents.mind.listDocsEnd": "That is the last of this Folder’s Documents.",
  "agents.mind.listDocsLeft.one":
    "1 more Document in this Folder: pass its documentsAfter as after to list it.",
  "agents.mind.listDocsLeft.other":
    "{count} more Documents in this Folder: pass its documentsAfter as after to list the next.",
  "agents.mind.listDocsTrimmed":
    "Some Folders hold more Documents than are listed here: pass a Folder’s documentsAfter as after to list the next. search with phrases, or read_passages by folderId, reaches them all.",
  "agents.mind.listFoldersLeft.one":
    "1 more Folder didn’t fit in this list: list_minds with after “{after}” lists it.",
  "agents.mind.listFoldersLeft.other":
    "{count} more Folders didn’t fit in this list: list_minds with after “{after}” lists them.",
  "agents.mind.listFoldersNotesLeft.one":
    "1 more Folder ({minds} notes) didn’t fit in this list: list_minds with after “{after}” lists it.",
  "agents.mind.listFoldersNotesLeft.other":
    "{count} more Folders ({minds} notes) didn’t fit in this list: list_minds with after “{after}” lists them.",
  "agents.mind.listLeft.one":
    "One more note isn’t listed, to keep this answer short: list_minds with after “{after}” lists it.",
  "agents.mind.listLeft.other":
    "{count} more notes aren’t listed, to keep this answer short: list_minds with after “{after}” lists them.",
  "agents.mind.namedChoice": "named must be true or false.",
  "agents.mind.offsetUsed":
    "offset {offset} is a character position, so this starts at {paragraph}: with named: true, pass paragraph names in from and to.",
  "agents.mind.offsetUsedEnd":
    "offset {offset} is past the end of the note ({last} is its last paragraph): with named: true, pass paragraph names in from and to.",
  "agents.mind.offsetUsedMid":
    "offset {offset} is a character position inside {paragraph}, so this starts mid-paragraph (with named: true, use from and to for whole paragraphs, or offset alone to continue inside a long paragraph).",
  "agents.mind.outsideCitation": "a Document in a Folder not shared with this agent",
  "agents.mind.paragraphName":
    "{field} must be a paragraph name such as ¶12 or the exact text of a unique Markdown heading in this note.",
  // Before a Block of a meeting's Note that another request wrote, which writing the meeting notes
  // again keeps (#4319).
  "agents.mind.othersWrote": "(another request wrote this)",
  "agents.mind.rangeNeedsNamed": "from and to name paragraphs, so pass named: true with them.",
  "agents.mind.rangeOrder":
    "from ({from}) comes after to ({to}): pass the earlier paragraph in from and the later one in to.",
  "agents.mind.rows.one": "1 row",
  "agents.mind.rows.other": "{rows} rows",
  "agents.mind.table": "(table, {rows})",
  "agents.mind.usersChanged": "(the User changed this)",
  // Before a paragraph of a note the agent wrote that holds the User's own words (#3371).
  "agents.mind.usersWrote": "(the User wrote this)",
  // Before a paragraph an agent reads by name that it can't change now (#352).
  "agents.mind.waiting": "(changes waiting)",
  "agents.mind.waitingNotInText": "A change is waiting and is not in this text.",
  // On the name of a paragraph this run changed or added from the box at the Note's foot, which the
  // window that asked puts in once the request ends (ADR-0034), or took out: one mark in every
  // language, as read_mind's description names it (#3753).
  "agents.mind.yours": "✓",
  "agents.mind.yoursRemoved": "✗",
} as const satisfies Record<string, string>;
