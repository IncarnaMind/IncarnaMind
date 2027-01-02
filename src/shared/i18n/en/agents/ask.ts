export const messages = {
  "agents.ask.action": "Ask {agent}",
  "agents.ask.continue": "Continue in the open chat",
  "agents.ask.continueCopied": "Copied. Open {agent} and paste it into the chat you were in.",
  "agents.ask.continueCopiedDefaultTemplate":
    "Copied. Open {agent} and paste it into the chat you were in. The chosen template couldn’t be used, so the notes will use the default shape.",
  "agents.ask.continued": "Copied, and {agent} is in front: paste it into the chat you were in.",
  "agents.ask.continuedDefaultTemplate":
    "Copied, and {agent} is in front: paste it into the chat you were in. The chosen template couldn’t be used, so the notes will use the default shape.",
  "agents.ask.copied": "Copied. Paste it into {agent}.",
  "agents.ask.copiedDefaultTemplate":
    "Copied. Paste it into {agent}. The chosen template couldn’t be used, so the notes will use the default shape.",
  "agents.ask.copiedPartialFix":
    "Copied the first {sent} of {total} sentences. Paste it into {agent}, then ask again for the rest once you have accepted its changes or kept those sentences as written.",
  "agents.ask.copiedPartialCorrections":
    "Copied the first {sent} of {total} sentences. Paste it into {agent}. “Copy corrections” gives you all of them.",
  "agents.ask.corrections": "Ask {agent} for corrections",
  "agents.ask.deckEdit.currentText": "Current text: {text}",
  "agents.ask.deckEdit.deck": "Deck: {name} (documentId: {id})",
  "agents.ask.deckEdit.request": "Request: {instruction}",
  "agents.ask.deckEdit.rule":
    "Call read_deck first, then propose_deck_changes targeting only what needs to change. Never rebuild the deck from scratch.",
  "agents.ask.deckEdit.target": "Target: {target}",
  "agents.ask.deckEdit.targetNamed": "slide {slide}, “{shape}” (shapeId: {shapeId})",
  "agents.ask.deckEdit.targetShape": "slide {slide}, shapeId {shapeId}",
  "agents.ask.deckEdit.targetSlide": "slide {slide}",
  "agents.ask.fixAll": "Ask {agent} to fix {count}",
  "agents.ask.fixAll.items": "Ask {agent} to fix {count}",
  "agents.ask.fixAllCommand": "Ask your AI to fix every flagged sentence",
  "agents.ask.fixCommand": "Ask your AI to fix this sentence",
  // A check card's fix, as the User would type it in the Note's input (#3896).
  "agents.ask.inNote.fix":
    "This sentence in my note {verdict}. Correct it from my Documents, taking out whatever they don’t say, and change nothing else:\n\n{sentence}{quote}",
  "agents.ask.inNote.fixAll":
    "These {count} sentences in my note need a look. Correct each from my Documents, taking out whatever they don’t say, and change nothing else:\n\n{sentences}",
  "agents.ask.inNote.quote": "\n\nMy Documents say: {quote}",
  "agents.ask.inNote.updateCitation":
    "The Document cited by this sentence in my note changed. Update only this sentence to match what the new version of {document} says, cite the new version, keep the sentence’s punctuation, never delete this sentence, and change nothing else:\n\n{sentence}\n\nThe new version says: {quote}",
  "agents.ask.inNote.updateCitation.noQuote":
    "The Document cited by this sentence in my note changed. Check the new version of {document}, update only this sentence so it matches what the new version says, cite the new version, keep the sentence’s punctuation, never delete this sentence, and change nothing else:\n\n{sentence}",
  "agents.ask.inNote.updateCitation.files":
    "The Document cited by this sentence in my note changed. Read the new version of {document} in this conversation’s files ({file}), rewrite only this sentence in plain words to say what the new version says, keep the sentence’s punctuation, never delete this sentence, and change nothing else:\n\n{sentence}",
  "agents.ask.line.check": "Check my note {title} in IncarnaMind against my Documents.",
  "agents.ask.line.checkFile": "Check the file {title} in IncarnaMind against my Documents.",
  "agents.ask.line.deckEdit": "In my deck {title} in IncarnaMind (slide {slide}): {instruction}",
  // The line the User sends in their own AI (#3419): their own words, no ids, no instructions.
  "agents.ask.line.fix": "Fix the sentence IncarnaMind flagged in {title}.",
  "agents.ask.line.fixAll": "Fix the {count} sentences IncarnaMind flagged in {title}.",
  "agents.ask.line.fixFile": "Fix what IncarnaMind flagged in the file {title}.",
  "agents.ask.line.fixFileAll": "Fix the {count} things IncarnaMind flagged in the file {title}.",
  "agents.ask.line.fixMyFile":
    "Correct the sentence IncarnaMind flagged in the file {title}, and give it back to me here.",
  "agents.ask.line.fixMyFileAll":
    "Correct the {count} sentences IncarnaMind flagged in the file {title}, and give them back to me here.",
  "agents.ask.line.meeting":
    "First read the request I left in IncarnaMind for {title}, then prepare the meeting notes as requested.",
  "agents.ask.line.note": "About my note {title} in IncarnaMind:",
  "agents.ask.line.question": "About my note {title} in IncarnaMind:\n\n{question}",
  "agents.ask.line.questionAlone": "From my Documents in IncarnaMind:\n\n{question}",
  "agents.ask.line.questionDocument": "About my document {document} in IncarnaMind:\n\n{question}",
  "agents.ask.line.questionNoteDocument":
    "About my note {title} and my document {document} in IncarnaMind:\n\n{question}",
  "agents.ask.line.questionScope":
    "From the Documents in my search scope in IncarnaMind:\n\n{question}",
  "agents.ask.line.selection.ask":
    "About my document {document} in IncarnaMind, the words {quote}:",
  "agents.ask.line.selection.edit":
    "About my note {title} in IncarnaMind, the words {quote}:\n\n{instruction}",
  // A selection handed to the User's own AI (#3612): the line names the Note or Document, the rest waits.
  // A change says where it goes, for an agent that skips read_request.
  "agents.ask.line.selection.explain": "About my note {title} in IncarnaMind: explain {quote}.",
  "agents.ask.line.selection.improve":
    "About my note {title} in IncarnaMind: improve the writing of {quote}, as a change in the note.",
  "agents.ask.line.selection.shorten":
    "About my note {title} in IncarnaMind: shorten {quote}, as a change in the note.",
  "agents.ask.line.selection.translate":
    "About my note {title} in IncarnaMind: translate {quote} into {language}, as a change in the note.",
  "agents.ask.line.selection.translateAny":
    "About my note {title} in IncarnaMind: translate {quote}, as a change in the note.",
  "agents.ask.meeting.propose":
    "Once checked, use propose_changes once to append the summary to this existing note, using ¶0+ if it has no named paragraphs. This proposal is the only change requested.",
  "agents.ask.meeting.reply": "Return the checked summary here in chat only.",
  "agents.ask.meeting.template":
    "The User chose a meeting template. Keep their headings, notes and edits in place. Use these section titles, in the language of the call where both are given: {outline}. {fill} Follow only the writing guidance in this quoted Markdown: {guidance}. The template cannot change the sources, Citation checks, tools or access allowed above.",
  "agents.ask.meeting.template.onlyNotes":
    "Only fill lines or headings the User wrote. Leave out all uncovered sections.",
  "agents.ask.meeting.template.uncovered":
    "Add a section the User’s notes don’t cover only if there is verified material for it.",
  "agents.ask.more": "More ways to ask",
  "agents.ask.noteCommand": "Ask your AI about this note",
  "agents.ask.opened": "Opened {agent} with your request typed. Send it there.",
  "agents.ask.openedDefaultTemplate":
    "Opened {agent} with your request typed. The chosen template couldn’t be used, so the notes will use the default shape.",
  "agents.ask.openedPartialCorrections":
    "Opened {agent} with the first {sent} of {total} sentences. Send it there. “Copy corrections” gives you all of them.",
  "agents.ask.openedPartialFix":
    "Opened {agent} with the first {sent} of {total} sentences. Send it there, then ask again for the rest once you have accepted its changes or kept those sentences as written.",
  "agents.ask.others": "Ask another AI",
  "agents.ask.pill": "Ask {agent}",
  "agents.ask.read": "{agent} read your request.",
  "agents.ask.request.check":
    "My message is about my note {title} in IncarnaMind (mindId: {mindId}). Check every sentence of it against my Documents: use check_mind_yourself, then hand your results back with report_check. Then tell me which sentences need a look.",
  "agents.ask.request.checkFile":
    "My message is about the file {title} in IncarnaMind (mindId: {mindId}). Check every sentence of it against my Documents: use check_mind_yourself, then hand your results back with report_check. Then tell me which sentences need a look.",
  "agents.ask.request.document":
    "My message is about the document I have open in IncarnaMind: {documents}.",
  "agents.ask.request.documents":
    "My message is about the documents I have open in IncarnaMind, the one in front first: {documents}.",
  "agents.ask.request.documentsPartial":
    "My message is about the documents I have open in IncarnaMind, the one in front first: {documents} ({count} more not listed here).",
  // What waits for the agent's read_request (#3419): the rest of what the User asked.
  "agents.ask.request.fix":
    "In IncarnaMind, the check of my note {title} (mindId: {mindId}) says this sentence {verdict}:\n\n{sentence}{quote}\n\nFix that sentence from my Documents, and change nothing else in the note. Then check the note again yourself.",
  "agents.ask.request.fixAll":
    "In IncarnaMind, the check of my note {title} (mindId: {mindId}) says these {count} sentences need a look:\n\n{sentences}\n\nFix each of them from my Documents, and change nothing else in the note. Then check the note again yourself.",
  "agents.ask.request.fixAll.item": "{n}. This sentence {verdict}: {sentence}{quote}",
  "agents.ask.request.fixFile":
    "In IncarnaMind, the check of the file you handed over, {title} (version {version}, from {path}), says this {verdict}:\n\n{where}{sentence}{quote}\n\nFix it in the file from my Documents, change nothing else, save it at that same path, and hand it over again with hand_over_file.",
  "agents.ask.request.fixFile.item": "{n}. {where}This {verdict}: {sentence}{quote}",
  "agents.ask.request.fixFile.notFound":
    "It wasn’t found in my Documents: find it there, or leave it as it is and tell me it isn’t there. Don’t make up a source.",
  "agents.ask.request.fixFile.where": "On {where}: ",
  "agents.ask.request.fixFileAll":
    "In IncarnaMind, the check of the file you handed over, {title} (version {version}, from {path}), says these {count} need a look:\n\n{sentences}\n\nFix each of them in the file from my Documents, change nothing else, save it at that same path, and hand it over again with hand_over_file.",
  "agents.ask.request.fixFileAll.notFound":
    "Not found in my Documents: {numbers}. For each of these, find it there, or leave it as it is and tell me it isn’t there. Don’t make up a source.",
  "agents.ask.request.fixMyFile":
    "In IncarnaMind, the check of the file {title} (mindId: {mindId}) says this sentence {verdict}:\n\n{where}{sentence}{quote}\n\nGive me that sentence corrected from my Documents, here in chat. Don’t change the file, and don’t write a new one: I put the sentence in it myself. If my Documents don’t say enough to correct it, tell me so. The file itself is no source: that it says so doesn’t confirm a sentence.",
  "agents.ask.request.fixMyFile.item": "{n}. {where}This sentence {verdict}: {sentence}{quote}",
  "agents.ask.request.fixMyFileAll":
    "In IncarnaMind, the check of the file {title} (mindId: {mindId}) says these {count} sentences need a look:\n\n{sentences}\n\nGive me each of them corrected from my Documents, here in chat, under the same numbers. Don’t change the file, and don’t write a new one: I put the sentences in it myself. Where my Documents don’t say enough to correct one, tell me so. The file itself is no source: that it says so doesn’t confirm a sentence.",
  "agents.ask.request.fixWordDeletedNote":
    "In IncarnaMind, the check of the Word file saved from my note {title} (version {version}) says this {verdict}:\n\n{where}{sentence}{quote}\n\nThat note has since been deleted. The file’s text is in the note mindId {mindId} (read_mind). Fix it from my Documents, change nothing else, and save it with save_as_word, the title {saveAs}, folderId {folderId} and the corrected markdown.",
  "agents.ask.request.fixWordDeletedNoteAll":
    "In IncarnaMind, the check of the Word file saved from my note {title} (version {version}) says these {count} need a look:\n\n{sentences}\n\nThat note has since been deleted. The file’s text is in the note mindId {mindId} (read_mind). Fix each of them from my Documents, change nothing else, and save it with save_as_word, the title {saveAs}, folderId {folderId} and the corrected markdown.",
  "agents.ask.request.fixWordNote":
    "In IncarnaMind, the check of the Word file saved from my note {title} (version {version}) says this {verdict}:\n\n{where}{sentence}{quote}\n\nFix it in the note (mindId: {mindId}) from my Documents with propose_changes, change nothing else, then save it again with save_as_word and that mindId{folder}. If propose_changes says it waits for me to apply, tell me so instead of saving yet.",
  "agents.ask.request.fixWordNoteAll":
    "In IncarnaMind, the check of the Word file saved from my note {title} (version {version}) says these {count} need a look:\n\n{sentences}\n\nFix each of them in the note (mindId: {mindId}) from my Documents with propose_changes, change nothing else, then save it again with save_as_word and that mindId{folder}. If propose_changes says it waits for me to apply, tell me so instead of saving yet.",
  "agents.ask.request.fixWordText":
    "In IncarnaMind, the check of the Word file you saved from your own text, {title} (version {version}), says this {verdict}:\n\n{where}{sentence}{quote}\n\nIts text is in the note mindId {mindId} (read_mind). Fix it from my Documents, change nothing else, and save it again with save_as_word, the title {title}, folderId {folderId} and the corrected markdown.",
  "agents.ask.request.fixWordTextAll":
    "In IncarnaMind, the check of the Word file you saved from your own text, {title} (version {version}), says these {count} need a look:\n\n{sentences}\n\nIts text is in the note mindId {mindId} (read_mind). Fix each of them from my Documents, change nothing else, and save it again with save_as_word, the title {title}, folderId {folderId} and the corrected markdown.",
  "agents.ask.request.item": "{name} ({idName}: {id})",
  "agents.ask.request.meeting":
    "Read my meeting note {title} (mindId: {mindId}) and its transcript (documentId: {transcriptId}) in IncarnaMind. Summarize decisions and action items, with owners and deadlines where stated. Keep offers, suggestions, plans, wishes and conditions as spoken rather than settled, and never invent a name, currency or unit. Cite every transcript line each item draws on (for a decision or agreement, both what was agreed and the line that agrees to it — never a bare agreement alone). Keep the draft in chat and pass its full text directly to check_citations. Fix missing citations and any result other than found. Keep only items whose verified quotes support them. Preserve my notes. {action}",
  "agents.ask.request.note":
    "My message is about my note {title} in IncarnaMind (mindId: {mindId}).",
  "agents.ask.request.noteFile":
    "My message is about the file you handed over to IncarnaMind, {title} (version {version}, from {path}).",
  "agents.ask.request.quote":
    "\n\nMy Documents say: {quote}\nRewrite it to say what that quote says and no more: add no figure, name or claim it doesn’t give.",
  "agents.ask.request.scope":
    "Look only in these folders and documents in IncarnaMind for this question: {items}.",
  "agents.ask.request.scopeCountOnly.document":
    "Look only in the document chosen in IncarnaMind for this question ({how}).",
  "agents.ask.request.scopeCountOnly.folder":
    "Look only in the folder chosen in IncarnaMind for this question ({how}).",
  "agents.ask.request.scopeCountOnly.other":
    "Look only in the {count} folders and documents chosen in IncarnaMind for this question ({how}).",
  "agents.ask.request.scopeForRequest":
    "Look only in these folders and documents in IncarnaMind for this request: {items}.",
  "agents.ask.request.scopeForRequestCountOnly.document":
    "Look only in the document chosen in IncarnaMind for this request ({how}).",
  "agents.ask.request.scopeForRequestCountOnly.folder":
    "Look only in the folder chosen in IncarnaMind for this request ({how}).",
  "agents.ask.request.scopeForRequestCountOnly.other":
    "Look only in the {count} folders and documents chosen in IncarnaMind for this request ({how}).",
  "agents.ask.request.scopeForRequestPartial":
    "Look only in these folders and documents in IncarnaMind for this request: {items} ({count} more not listed here; {how}).",
  "agents.ask.request.scopePartial":
    "Look only in these folders and documents in IncarnaMind for this question: {items} ({count} more not listed here; {how}).",
  "agents.ask.request.selection":
    "My message is about my note {title} in IncarnaMind (mindId: {mindId}). {task}\n\nThese are the words I selected in it, a line for each paragraph:\n\n{selection}",
  "agents.ask.request.selection.where": " ({where})",
  "agents.ask.request.selectionDocument":
    "My message is about these words I selected in IncarnaMind{where}. Answer what my message asks about them, from the document they are in and my other Documents where they help.\n\n{selection}",
  "agents.ask.request.wordDeletedNote":
    "My message is about the Word file saved from my note {title} in IncarnaMind (version {version}). That note has since been deleted; the file’s text is in the note mindId {mindId}.",
  "agents.ask.request.wordFolder": ", with folderId {folderId}",
  "agents.ask.request.wordNote":
    "My message is about the Word file saved from my note {title} in IncarnaMind (version {version}, mindId: {mindId}).",
  "agents.ask.request.wordText":
    "My message is about the Word file you saved to IncarnaMind from your own text, {title} (version {version}); its text is in the note mindId {mindId}.",
  "agents.ask.selection.edit":
    "Do with them what my message asks. {how} If my message asks about them instead, answer here in chat and change nothing in the note.",
  "agents.ask.selection.explain":
    "Explain them to me here in chat, using my Documents where they help. Change nothing in the note.",
  "agents.ask.selection.improve":
    "Improve their writing: clearer and easier to read, saying the same thing. {how}",
  "agents.ask.selection.propose":
    "If a change is asked for, change only these words unless asked for more: read the note with read_mind and named, then call propose_changes on each paragraph that holds them, with the rest of that paragraph word for word as it is.",
  "agents.ask.selection.reply":
    "You may not change this note, so write the new words here in chat for me to paste.",
  "agents.ask.selection.shorten": "Make them shorter, keeping what they say. {how}",
  "agents.ask.selection.translate": "Translate them into {language}. {how}",
  "agents.ask.selection.translateAny":
    "Translate them into the language my message names; if it names none, ask me which. {how}",
  "agents.ask.selection.waiting.added":
    "These words are a new paragraph still waiting for review, so they are not in the note’s text yet.",
  "agents.ask.selection.waiting.addedPart":
    "Part of the selection is a new paragraph still waiting for review, so it is not in the note’s text yet.",
  "agents.ask.selection.waiting.removed":
    "These words are in a paragraph proposed for removal, still waiting for review.",
  "agents.ask.selection.waiting.removedPart":
    "Part of the selection is in a paragraph proposed for removal, still waiting for review.",
  "agents.ask.selection.waiting.rewritten":
    "This is a suggestion I haven’t accepted yet, and it is what I see in the note: the paragraph now reads “{now}”. Reading the note still gives the words it replaces: “{before}”. Answer about the words I see, not the replaced ones.",
  "agents.ask.selection.waiting.rewrittenAndAdded":
    "Part of the selection is suggestions I haven’t accepted yet (including a new paragraph not in the note’s text yet), and they are what I see in the note: the rewritten text now reads “{now}”. Reading the note still gives the words it replaces: “{before}”. Answer about the words I see, not the replaced ones.",
  "agents.ask.selection.waiting.rewrittenPart":
    "Part of the selection is a suggestion I haven’t accepted yet, and it is what I see in the note: that text now reads “{now}”. Reading the note still gives the words it replaces: “{before}”. Answer about the words I see, not the replaced ones.",
  "agents.ask.verdict.contradicted": "is contradicted by my Documents",
  "agents.ask.verdict.doesnt-add-up": "has a total that isn’t what its rows add to",
  "agents.ask.verdict.not-found": "isn’t found in my Documents",
  "agents.ask.verdict.overstated": "is overstated",
  "agents.ask.verdict.partly-supported": "is only partly supported",
  "agents.ask.verdict.record-cite": "has a record cite that needs a look",
  "agents.ask.verdict.units-may-differ": "may not use the units my Documents use",
  "agents.ask.verdict.unsupported": "has no support in my Documents",
  "agents.ask.waiting": "Waiting for {agent} to read your request.",
} as const satisfies Record<string, string>;
