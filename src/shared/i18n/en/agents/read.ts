export const messages = {
  "agents.read.alone.other":
    "Plan {plan} reads other Documents: this is part {part} of {parts} of “{document}”, by its own plan {own}. Read on with that plan.",
  "agents.read.ambiguousName":
    "More than one readable Document has that exact name ({count}). Pass the id you want: {candidates}.",
  "agents.read.examplesNotShared":
    "Built-in example Documents are in the Library, but only shared inside the example note.",
  "agents.read.folderOrIds":
    "folderId and documentIds each say what to read: send read_passages with one of them and part.",
  "agents.read.gone":
    "Not in this part: {names}, deleted, moved or no longer shared since the parts were counted.",
  "agents.read.goneAsked":
    "Deleted or no longer shared since these parts were counted: {names}. Read part 1 again with documentIds that leave them out, and no plan.",
  "agents.read.goneAskedAll":
    "Deleted or no longer shared since these parts were counted: {names}. Nothing asked for is left to read.",
  "agents.read.handles.with":
    "This plan was made with cited, so its parts carry [:…] handles. To read them without, read part 1 again with cited: false and no plan, then each later part with the plan it gives.",
  "agents.read.handles.without":
    "This plan was made without cited, so its parts carry no [:…] handles. For Citations, read part 1 again with cited: true and no plan, then each later part with the plan it gives.",
  "agents.read.left.one":
    "Not the whole Document: its last passage of {total} is still to read, and a summary or a quote needs each passage’s full text, so read on with from set to next before you write about it.",
  "agents.read.left.other":
    "Not the whole Document: {count} of its {total} passages are still to read, and a summary or a quote needs each passage’s full text, so read on with from set to next before you write about it.",
  "agents.read.leftOutOfCheck":
    "“{document}” is left out of this check: it is the file being checked, a copy or an earlier draft of it, or a file IncarnaMind wrote. Read another Document.",
  "agents.read.moreCandidates.one": "{candidates}, and 1 more (call list_minds to browse)",
  "agents.read.moreCandidates.other": "{candidates}, and {count} more (call list_minds to browse)",
  "agents.read.morePart.one":
    "{count} more Document from this part didn’t fit: call read_passages with plan {plan} for {parts}.",
  "agents.read.morePart.other":
    "{count} more Documents from this part didn’t fit: call read_passages with plan {plan} for {parts}.",
  "agents.read.noSuchPart": "There is no part {part}: these Documents take {parts}.",
  "agents.read.notInPart":
    "Part {part} of plan {plan} holds none of “{document}”: it is in {parts}.",
  "agents.read.oneOrMany":
    "documentId names one Document, and folderId or documentIds names others with it: send read_passages with documentId and part to read that one, or with folderId or documentIds and part, and no documentId, to read them all.",
  "agents.read.partOfWhat":
    "part is a part of what folderId, documentIds or documentId names: send read_passages with one of them and part.",
  "agents.read.parts.one": "part {from}",
  "agents.read.parts.other": "parts {from} to {to}",
  "agents.read.partsOrOne":
    "from and passageId read on in one Document from a passage, and part reads a counted part: not both in one call. Send read_passages with documentId and from or passageId, or with folderId, documentIds or documentId and part.",
  "agents.read.partsTooMuch":
    "There is too much in these Documents to read whole: search them with phrases, or read fewer at once.",
  "agents.read.passageUnknown":
    "There’s no passage “{passageId}” in that Document. Leave passageId out to read the Document from its start, or give a passageId search or read_passages returned.",
  "agents.read.passageIdOrList":
    "Send either passageId for one passage or passageIds for a list of passages, not both.",
  "agents.read.emptyPassageIds":
    "passageIds must list at least one passageId from search or read_passages.",
  "agents.read.passageIdsLeft.one":
    "1 more requested passage didn’t fit in this answer: call read_passages with its passageId.",
  "agents.read.passageIdsLeft.other":
    "{count} more requested passages didn’t fit in this answer: call read_passages with the remaining passageIds.",
  "agents.read.fromInvalid":
    "“{from}” isn’t a next cursor from read_passages. Pass documentId without from to read a Document from its start, pass a previous call’s next as from to read on, or use search to find a section or words.",
  "agents.read.fromTooLong": "from can’t be longer than {max} characters.",
  "agents.read.missingTarget":
    "Tell read_passages what to read: pass documentId for a Document, passageId or passageIds for specific passages, from set to a previous call’s next, or folderId or documentIds with part.",
  "agents.read.selectedPassages.one":
    "Selected passage shown; read_passages with documentId reads the whole Document.",
  "agents.read.selectedPassages.other":
    "{count} selected passages shown; read_passages with documentId reads the whole Document.",
  "agents.read.planGone":
    "There’s no plan for part {part} of these Documents: it wasn’t given, or isn’t kept any more. Read part 1 again without plan, then each later part with the plan it gives.",
  "agents.read.reread":
    "Changed before this part after their earlier parts were read: {names}. read_passages with documentIds set to rereadIds, from part 1, reads them again.",
  "agents.read.since.again":
    "read every part again from part 1 without plan, which counts them all.",
  "agents.read.since.line":
    "Read after these parts were counted, so not in them: {names}. read_passages with documentIds set to sinceIds, from part 1, reads them.",
  "agents.read.since.many":
    "{count} Documents were read after these parts were counted, so aren’t in them: {restart}",
  "agents.read.since.relist": "call list_minds again, then read every part it counts.",
  "agents.read.state.end": "This reaches its end.",
  "agents.read.state.endAfter": "This reaches its end; {parts} gave what comes before.",
  "agents.read.state.endAfterBeyond":
    "This reaches its end; {parts} hold what comes before. If you answer without them, say which parts you didn’t read.",
  "agents.read.state.later":
    "Not the whole Document: the rest of it is in {parts} of plan {plan}, so read that before you write about it.",
  "agents.read.state.laterBeyond":
    "Not the whole Document: later text is in {parts} of plan {plan}. If you answer without every part, say which parts you didn’t read.",
  "agents.read.state.nextLater":
    "Not the whole Document: next leads to {count} more of its passages and the rest is in {parts} of plan {plan}, so read both before you write about it.",
  "agents.read.state.nextLaterBeyond":
    "Not the whole Document: next leads to {count} more of its passages and later text is in {parts} of plan {plan}. If you answer without every part, say what you didn’t read.",
  "agents.read.state.whole": "All of it is here.",
  "agents.read.unchecked":
    "{count} sentences of this note hold no check result yet: to tell the User whether they are right, check them with check_mind_yourself, which gives them.",
  "agents.read.unchecked.one":
    "1 sentence of this note holds no check result yet: to tell the User whether it is right, check it with check_mind_yourself, which gives it.",
  "agents.read.unknownName":
    "No readable Document matches that exact name. Readable Documents: {candidates}.",
  "agents.read.unread": "Not read: “{document}” ({why}).",
} as const satisfies Record<string, string>;
