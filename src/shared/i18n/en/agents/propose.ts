export const messages = {
  "agents.propose.alsoTakesOutWaits.one":
    "Once the User applies this change, it also takes out {names}, which you didn’t name.",
  "agents.propose.alsoTakesOutWaits.other":
    "Once the User applies this change, it also takes out {count} paragraphs you didn’t name: {names}.",
  "agents.propose.alsoTookOut.one": "This also took out {names}, which you didn’t name.",
  "agents.propose.alsoTookOut.other":
    "This also took out {count} paragraphs you didn’t name: {names}.",
  "agents.propose.bareAddAcceptedUnknown":
    "IncarnaMind can’t tell where your accepted change ended: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
  "agents.propose.bareAddChanged":
    "The note changed after your last change, so ¶+ can’t continue after it: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
  "agents.propose.bareAddDeclined":
    "Your last change on this note was declined, so ¶+ can’t continue after it: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
  "agents.propose.bareAddNoRecord":
    "IncarnaMind has no record of your last call on this note, so ¶+ has no place to continue from: read it first with read_mind (named: true), or use ¶0+ at the top or ¶end+ at the end.",
  "agents.propose.bareAddUnknown":
    "IncarnaMind can’t find the paragraph where your last change ended: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
  "agents.propose.bareAddWaiting":
    "Your last change on this note is still waiting for the User, so ¶+ can’t continue after it: name the place (¶N+), use ¶0+ at the top, or use ¶end+ at the end.",
  "agents.propose.chartKeptInside": "{name} can’t be changed here.",
  "agents.propose.chartOwnFigures":
    "{name} holds its own figures and can’t be changed by a rewrite. To change a figure, take {name} out (remove: true) and add a table of the figures with a new chart right under it ({name}+), or say so to the User.",
  "agents.propose.citationClosest":
    "Not attached: {typed} isn’t a handle given here. Closest given: {closest}. Put the right one in its place; no search is needed.",
  "agents.propose.citationClosestItem": "{cite} (“{quote}”, “{document}”)",
  "agents.propose.citationCantCheck":
    "Not attached: this quote couldn’t be checked in that passage. Copy a longer exact phrase from the passage below and update the note:",
  "agents.propose.citationCantCheckShort":
    "Not attached: this quote couldn’t be checked in that passage.",
  "agents.propose.citationHandleChanged":
    "Not attached: the Document changed since it was read, and this sentence is no longer where it was. Read it again with cited: true.",
  "agents.propose.citationHandleChangedNamed":
    "Not attached: that passage in “{document}” changed since it was read. Read “{document}” again with cited: true.",
  "agents.propose.citationInParagraph": "In {where}: {text}",
  "agents.propose.citationMalformed":
    "Not attached: malformed citation tag. Use a [:…] sentence handle from cited: true, [cite:passageId: exact quote], or a [cite:…] token from cite.",
  "agents.propose.citationNear":
    "Not attached: unknown citation. Did you mean {near} (“{quote}”, “{document}”)? If this is not the sentence you meant, read that paragraph again with cited: true.",
  "agents.propose.citationNearLocated":
    "Not attached: unknown citation. Did you mean {near} (“{quote}”, “{document}”, {location})? If this is not the sentence you meant, read that paragraph again with cited: true.",
  "agents.propose.citationNotFound":
    "Not attached: this quote wasn’t found word for word in that passage. Copy the exact words from the passage below and update the note:",
  "agents.propose.citationNotFoundFile":
    "Not attached: this quote wasn’t found word for word in that file.",
  "agents.propose.citationNotFoundShort":
    "Not attached: this quote wasn’t found word for word in that passage.",
  "agents.propose.citationSentenceOutOfRange":
    "Not attached: sentence {index} is out of range for “{document}”, which has sentences 1–{count}. Read that paragraph again with cited: true to get the right sentence handle.",
  "agents.propose.citationSentenceOutOfRangeLocated":
    "Not attached: sentence {index} is out of range for “{document}” ({location}), which has sentences 1–{count}. Read that paragraph again with cited: true to get the right sentence handle.",
  "agents.propose.citationSentenceOutOfRangeOne":
    "Not attached: sentence {index} is out of range for “{document}”, which has only 1 sentence. Read that paragraph again with cited: true to get the right sentence handle.",
  "agents.propose.citationSentenceOutOfRangeOneLocated":
    "Not attached: sentence {index} is out of range for “{document}” ({location}), which has only 1 sentence. Read that paragraph again with cited: true to get the right sentence handle.",
  "agents.propose.citationTooManyFiles":
    "Not attached: at most {max} file citations are checked in one call. Cite the rest in a follow-up call.",
  "agents.propose.citationUnknownFilesPath":
    "Not attached: quote the Document’s own words in plain Markdown; Citations come from a Check.",
  "agents.propose.citationUnknownHandle":
    "Not attached: unknown or expired sentence handle. Read the passage again with cited: true.",
  "agents.propose.citationUnknownPassage":
    "Not attached: there is no passage “{passageId}” in the Folders shared with this agent. Give the passageId exactly as search or read_passages returned it.",
  "agents.propose.citationUnknownToken":
    "Not attached: unknown citation token — it was not issued in this session or is outside your shared folders. Read the passage with cited: true and use its sentence handle, or call cite.",
  "agents.propose.doneApplied":
    "The changes are in the note. If nothing else was asked, reply with one sentence of what was written or changed and where, naming the note by its title or “this note”.",
  "agents.propose.doneUnchanged":
    "Nothing in the note changed: the text sent already matched what is there. Do not tell the User a change was made.",
  "agents.propose.doneWaiting":
    "The changes are waiting on the note for the User to accept. If nothing else was asked, reply with one sentence of what was written or changed and where, naming the note by its title or “this note”, and saying it is waiting.",
  "agents.propose.elsewhere.agent":
    "Another AI changed other parts of this note after you read it; read them again if you need them.",
  "agents.propose.elsewhere.user":
    "The User changed other parts of this note after you read it; read them again if you need them.",
  "agents.propose.keptTyping":
    "A paragraph your last change took out of this note is back: the User was typing in it. Don’t tell them it was removed.",
  "agents.propose.checklist":
    "{name} is one item of a list, and a list becomes a checklist whole: send every item of it as - [ ] or - [x] in one call, or each item without a box.",
  "agents.propose.emptyTab":
    "In {name}, a tab holds nothing: write what it holds after its ```tab block, so the User sees it to decide on.",
  "agents.propose.figureHandle":
    "In {name}, {handle} isn’t a calculated figure this paragraph or table holds, or comes twice: keep each [figure:n] once, where read_mind gave it, or leave it out to take the figure out.",
  "agents.propose.figureShown":
    "In {name}, {handle} shows another figure than the calculated figure it names: keep it as {kept}, as read_mind gave it, or leave it out to take the figure out.",
  "agents.propose.figureWords":
    "In {name}, {figure} is a calculated figure: keep its {handle} where read_mind gave it, or leave both out to take it out. Written as words, it would no longer be calculated.",
  "agents.propose.firstWaiting":
    "The first paragraphs are already waiting for review. Let the user review them before proposing more.",
  "agents.propose.formula":
    "In {name}, a Citation sits between two dollar signs, which read as a formula: write it outside them.",
  "agents.propose.handle":
    "In {name}, {handle} isn’t a Citation or footnote kept from this call: keep each Citation’s and footnote’s handle once where it belongs, or leave it out.",
  "agents.propose.handleDuplicate":
    "In {name}, {handle} is named twice: keep each Citation’s and footnote’s handle once where it belongs, or leave it out.",
  "agents.propose.heldMostText":
    "It waits for the User in the note: it rewrites most of their own text, so they can choose Apply or Discard.",
  "agents.propose.heldMostTextWithEarlier":
    "It waits for the User in the note, and so do your earlier changes in this request: together they rewrite most of their own text, so they can choose Apply or Discard.",
  "agents.propose.hint":
    "Its notes and note changes appear at once. Changes to a deck wait until you confirm them. IncarnaMind reads only the files it names or hands over, and a handed-over file again when you come back to it.",
  "agents.propose.label": "Let it write and edit notes in these Folders",
  "agents.propose.label.all": "Let it write and edit notes",
  // Why an outside agent's proposed changes couldn't be read (#352), for it to put right.
  "agents.propose.list":
    "List 1 to {max} changes. Send the rest in another propose_changes call, on the version this one returns.",
  "agents.propose.lost":
    "In {name}, a Citation sits where it can’t stay one, such as in a formula or a link’s address: write it after the words it cites.",
  "agents.propose.meetingKeepUser.one":
    "Nothing was written: {name} isn’t part of the earlier meeting notes (it is the User’s, or another request wrote it) and can’t be removed or replaced when writing meeting notes. Keep {name} intact and resend only changes to the earlier notes, the paragraphs with no such mark, or additions.",
  "agents.propose.meetingKeepUser.other":
    "Nothing was written: {names} aren’t part of the earlier meeting notes (they are the User’s, or another request wrote them) and can’t be removed or replaced when writing meeting notes. Keep them intact and resend only changes to the earlier notes, the paragraphs with no such mark, or additions.",
  "agents.propose.meetingKeepUserTable":
    "Nothing was written: the changes to {names} would also take out or write over the User’s writing in the table {table}, in a row, column or cell they replace, which can’t be removed when writing meeting notes. Keep what the User wrote there: change only the AI-written cells’ own words, or add rows, and resend.",
  "agents.propose.misnamed":
    "The text for {name} doesn’t say clearly which paragraph it replaces, so nothing was written.",
  "agents.propose.missingNumber":
    "The text for {name} leaves out [number missing], which marks a number that couldn’t be calculated, so nothing was written. Keep [number missing] exactly as the paragraph has it.",
  "agents.propose.movedUnknown":
    "Names after {after} moved with your change: read there first (from: {from}, to: {to}).",
  "agents.propose.movedUnknown.start":
    "Names from {startFrom} moved with your change: read there first (from: {from}, to: {to}).",
  "agents.propose.name":
    "“{name}” isn’t a paragraph’s name. Use ¶3 for a paragraph read_mind named, ¶3+ to add after it, ¶end+ to add at the end, or ¶+ to add after the change before.",
  "agents.propose.name.last":
    "“{name}” isn’t a paragraph’s name. Use ¶3 for a paragraph read_mind named, ¶3+ to add after it (the last in this note is {last}), ¶end+ to add at the end, or ¶+ to add after the change before.",
  "agents.propose.replyFallbackChanged":
    "Could not place this in the note because the note changed while it was being written. You can copy it in from here:",
  "agents.propose.replyFallbackOther":
    "Could not place this in the note. You can copy it in from here:",
  "agents.propose.replyFallbackTooLong":
    "Could not place this in the note because it is too long. You can copy it in from here:",
  "agents.propose.previousWritingNotPlaced":
    "Your previous writing was not placed in the note: {reason} This {tool} call did not run; call it again if you still need it.",
  "agents.propose.previousWritingTimedOut":
    "Your previous writing was not placed in the note in time; it was kept in the reply for the User to copy, so do not write it again. This {tool} call did not run; call it again if you still need it.",
  "agents.propose.previousWritingTimedOutNoTool":
    "Your previous writing was not placed in the note in time; it was kept in the reply for the User to copy, so do not write it again.",
  "agents.propose.namesFromTo": "{from} to {to}",
  "agents.propose.namesJoin": ", ",
  "agents.propose.namesMore": "{count} more",
  "agents.propose.removedShown.one":
    "{names} is removed from the note. read_mind still gives it under that name until your reply ends; don’t tell the User about that.",
  "agents.propose.removedShown.other":
    "{names} are removed from the note. read_mind still gives them under those names until your reply ends; don’t tell the User about that.",
  "agents.propose.namesNoRecord":
    "IncarnaMind has no record of which paragraph names you read on this note: read it first with read_mind (named: true).",
  "agents.propose.namesNoRecordFrom":
    "IncarnaMind has no record of which paragraph names you read on this note: read there first with read_mind (named: true, from: {from}, to: {to}).",
  "agents.propose.noParagraphs":
    "{name} isn’t in the note: it has no paragraphs to name. Write into it with ¶0+.",
  "agents.propose.leftOut":
    "The User left {name} out of what an AI is given, so it can’t be changed here. Leave it where it is. If they want it changed, they can turn on “{command}” in the paragraph’s menu, or select the words and ask.",
  "agents.propose.outOfRange": "{name} isn’t in the note: its paragraphs are ¶1 to ¶{count}.",
  "agents.propose.outOfRange.titleOnly":
    "{name} isn’t in the note: ¶0 is its title (the last name), and it has no paragraphs yet. Write after it with ¶0+.",
  "agents.propose.outOfRange.titled":
    "{name} isn’t in the note: ¶0 is its title, and its paragraphs are ¶1 to ¶{count}.",
  "agents.propose.outlineLeft.both":
    "{shown} of {total} headings and tables: use read_mind with named: true and from/to to see the rest.",
  "agents.propose.outlineLeft.headings":
    "{shown} of {total} headings: use read_mind with named: true and from/to to see the rest.",
  "agents.propose.outlineLeft.tables":
    "{shown} of {total} tables: use read_mind with named: true and from/to to see the rest.",
  "agents.propose.droppedOutsideSelection":
    "It waits for the User in the note, and it takes out words they did not select: “{quote}”. If they did not ask for that, send {paragraph} again whole, with those words in it.",
  "agents.propose.droppedOutsideSelection.one":
    "It waits for the User in the note, and it takes out words they did not select: “{quote}” (and 1 more sentence). If they did not ask for that, send {paragraph} again whole, with those words in it.",
  "agents.propose.droppedOutsideSelection.other":
    "It waits for the User in the note, and it takes out words they did not select: “{quote}” (and {count} more sentences). If they did not ask for that, send {paragraph} again whole, with those words in it.",
  "agents.propose.droppedSentence":
    "This took the sentence “{quote}” out of {paragraph}. If the User didn’t ask for that, put it back now, word for word, with propose_changes; if they did, tell them it is gone.",
  "agents.propose.droppedSentence.one":
    "This took the sentence “{quote}” (and 1 more sentence) out of {paragraph}. If the User didn’t ask for that, put them back now, word for word, with propose_changes; if they did, tell them they are gone.",
  "agents.propose.droppedSentence.other":
    "This took the sentence “{quote}” (and {count} more sentences) out of {paragraph}. If the User didn’t ask for that, put them back now, word for word, with propose_changes; if they did, tell them they are gone.",
  "agents.propose.revisesWaiting":
    "It replaces the suggestion they selected, and like that one it waits for the User to accept it.",
  "agents.propose.outsideSelection":
    "It waits for the User in the note: it changes more than the words they selected. A change to those words alone, sent in a call of its own, applies at once.",
  "agents.propose.ownOutsideSelection":
    "{paragraph} has your change from this request to the words the User selected, in the note once the request ends. A change beyond those words waits for the User, so it can’t replace yours there: change only the selected words, in a call of its own.",
  "agents.propose.placedAfterAccepted": "Added after your accepted change (after {after}).",
  "agents.propose.placedAfterAccepted.top": "Added at the top, after your accepted change.",
  "agents.propose.placedAfterAcceptedWaiting":
    "Placed after your accepted change (after {after}), waiting for the User.",
  "agents.propose.placedAfterAcceptedWaiting.top":
    "Placed at the top, after your accepted change, waiting for the User.",
  "agents.propose.placedAtEnd":
    "Added at the end (after {last}), because your last call on this note was a read.",
  "agents.propose.placedAtEnd.empty":
    "Added at the end of this empty note, because your last call on this note was a read.",
  "agents.propose.placedAtEndWaiting":
    "Placed at the end (after {last}), waiting for the User, because your last call on this note was a read.",
  "agents.propose.placedAtEndWaiting.empty":
    "Placed at the end of this empty note, waiting for the User, because your last call on this note was a read.",
  "agents.propose.removeChoice": "remove must be true or false.",
  "agents.propose.removeOnly": "To take {name} out, give remove and no text.",
  "agents.propose.table":
    "The text for {name} has lines that read as a table’s rows but make no table: send a table with its heading row and a | --- | row under it, or rows alone after one of a table’s cells.",
  "agents.propose.tableAlign":
    "In {name}, only the table’s alignment differs from what read_mind gave, and propose_changes doesn’t write alignment: the User sets it in the table. Send --- under each heading, as read_mind gave it.",
  "agents.propose.tableAndText":
    "{name} is in a table: send one table alone, which replaces it there, and other text as a change of its own after the table.",
  "agents.propose.tableFigureHandle":
    "In {name}, {handle} isn’t a calculated figure this table or cell holds, or comes twice: keep each [figure:n] once, in its cell, as read_mind gave it, or leave it out to take the figure out. To move one to another cell, send the table whole to its name.",
  "agents.propose.tableGone":
    "{name} is in a table, row or column you took out, so it is gone: read the note again with named before you change that table.",
  "agents.propose.tableHandle":
    "In {name}, {handle} isn’t a footnote or Citation this table or cell holds, or comes twice: keep each footnote’s and Citation’s handle once, in its cell, as read_mind gave it. To move one to another cell, send the table whole to its name.",
  "agents.propose.tableHeading":
    "{name} is in the table’s heading row, which a table keeps: change its cells’ words by their names, or send the table whole to its name with the heading row it should have.",
  "agents.propose.tableLarge":
    "So many rows of the table {name} is in change at once that they can’t be told apart: change its rows or cells by their names, or send new rows after a cell.",
  "agents.propose.tableMerged":
    "The table {name} is in has merged cells, so its rows and columns stay as they are: change its cells’ words by their names.",
  "agents.propose.tableParagraphs":
    "{names} are one cell’s paragraphs: send that cell with each paragraph’s name before its words, as read_mind gave them, or change each paragraph by its name.",
  "agents.propose.tableRowTwice":
    "{name} is a cell of a table’s row, and the rows sent to it take that row’s place, yet one of them is a row the table has already: send only the rows that take that row’s place, or the table whole to its name.",
  "agents.propose.tableTakenOut": "The table {name} is taken out, with its {rows}.",
  "agents.propose.tableTakenOutWaits":
    "The table {name}, with its {rows}, goes once the User applies this change.",
  "agents.propose.tableTwice":
    "{name} changes a table another change in this call changes too: send the table once, whole, to its name.",
  "agents.propose.tableWidth":
    "In {name}, a row has {sent} cells and the table has {expected} columns: send each row with {expected} cells, an empty one as | |.",
  "agents.propose.tableWords":
    "{name} is a table of {rows}: text that is no table would take its place. To add the text before it, send it to {before}; to change the table, send it whole as a table; to take it out, send {name} with remove.",
  "agents.propose.tableWordsWithTable":
    "{name} is a table of {rows}: text that is no table would take its place. To add the text before it, send the text and then the table, whole, to {name}; to change the table, send it whole as a table; to take it out, send {name} with remove.",
  "agents.propose.text": "Give the text for {name}.",
  "agents.propose.updateCitationEmpty":
    "Updating a citation can’t delete the sentence or leave it empty. Rewrite only that sentence to match the new version.",
  "agents.propose.updateCitationNeedNewCite":
    "The rewritten sentence must cite the Document’s new version and replace the old Citation. Read or search the new version with cited: true and put its [:…] handle on this sentence.",
  "agents.propose.updateCitationOtherNote":
    "This request can only update the note whose citation was pressed. Change only that note.",
  "agents.propose.updateCitationOutside":
    "This change altered text or formatting outside the cited sentence. Keep every other paragraph, sentence, and Citation in the note unchanged and rewrite only the cited sentence.",
  "agents.propose.updateCitationTargetGone":
    "The User changed or removed the cited sentence since Update was pressed, so this rewrite wasn’t applied. Read the note again with read_mind (named: true) or tell the User.",
  "agents.propose.updateCitationUnchanged":
    "The cited sentence’s words didn’t change. Rewrite its words to match the new version instead of only updating the Citation.",
  "agents.propose.textTooLong":
    "The text in this call is longer than {max} characters. Send at most {max} characters a call, and the rest in another propose_changes call on the version this one returns.",
  "agents.propose.twice": "{name} is named twice: change each paragraph once.",
  "agents.propose.typedTag":
    "The text for {name} leaves out a <removed> tag the User typed there, which would take their words out, so nothing was written. Keep each tag as the paragraph has it.",
  "agents.propose.unchanged":
    "Nothing in the note changed: the text sent already matched what is there.",
  "agents.propose.unchecked":
    "{count} sentences of the note hold no check result now: check them before you finish, with check_mind_yourself, which gives only those.",
  // After an agent's change to a note it wrote, what is left to check (#3378).
  "agents.propose.unchecked.one":
    "1 sentence of the note holds no check result now: check it before you finish, with check_mind_yourself, which gives only that one.",
  "agents.propose.keptMoved":
    "{handle} belongs to the sentence it stands on. Keep it with that sentence’s words, then send the changes again.",
  "agents.propose.stayedInPlace.one": "Kept in the note ({items}): only the User can delete it.",
  "agents.propose.stayedInPlace.other":
    "Kept in the note ({items}): only the User can delete them.",
  "agents.propose.formattingStayed":
    "Existing formatting stayed because the rewritten text had no formatting marks.",
  "agents.propose.unplaced":
    "These changes would add a Citation, footnote or figure IncarnaMind didn’t place, so nothing was written. Cite only with [:…] handles or [cite:…] tokens.",
  "agents.propose.unreadName":
    "You haven’t read {names} at this version yet: read there first (from: {from}, to: {to}).",
  "agents.propose.version":
    "Give the version read_mind (named: true) or your last propose_changes returned. You can omit version only for a first add (¶0+) into an empty note.",
  "agents.propose.versionNotEmpty":
    "This note is not empty, so a version is required. Read it with read_mind (named: true) and pass its version.",
  "agents.propose.visualAdded":
    "{name} is rewritten in words alone: a picture, a chart or a tab goes in a paragraph of its own. Add it with {name}+.",
  "agents.propose.visualKept": "{name} is kept as it is. {line}",
  "agents.propose.windowGone":
    "It waits for the User in the note: the window they asked from has closed or reloaded, so they accept or reject it there.",
  "agents.propose.windowGoneWithEarlier":
    "It waits for the User in the note, and so do your earlier changes in this request: the window they asked from has closed or reloaded, so they accept or reject them there.",
  "agents.propose.wroteWaiting": "Waiting for the User ({names})",
} as const satisfies Record<string, string>;
