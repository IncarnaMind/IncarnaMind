export const messages = {
  "agents.check.againOver.one":
    "The check of this note in progress gave out 1 sentence under task {task} and holds its result, which stands. again: true, as in this call, judges every sentence again: it is for when the User asks for the note to be checked again. To carry on with the check in progress instead, call check_mind_yourself without again.",
  "agents.check.againOver.other":
    "The check of this note in progress gave out {given} sentences under task {task} and holds a result for {count} of them, which stand. again: true, as in this call, judges every sentence again: it is for when the User asks for the note to be checked again. To carry on with the check in progress instead, call check_mind_yourself without again.",
  "agents.check.againOverTasks":
    "The check of this note in progress gave out {given} sentences under {tasks} tasks, the last {task}, and holds a result for {count} of them, which stand. again: true, as in this call, judges every sentence again: it is for when the User asks for the note to be checked again. To carry on with the check in progress instead, call check_mind_yourself without again.",
  "agents.check.againStands":
    "Sentences {sentences} have results from the check of every sentence again, which began after this page was given: those results stand, and this report’s results for them weren’t kept.",
  "agents.check.againStands.one":
    "Sentence {sentences} has a result from the check of every sentence again, which began after this page was given: that result stands, and this report’s result for it wasn’t kept.",
  "agents.check.againUntracked":
    "IncarnaMind has no record of which sentences this check of every sentence again has judged, so it can’t say the check is done. Call check_mind_yourself with again: true to go on: it gives every sentence again.",
  "agents.check.allGiven":
    "Every sentence of this note is with the runs checking it beside you: nothing is left for you. Reply with one short line unless the User asked for more.",
  "agents.check.alreadyReported": "Sentences {sentences} were already reported in this check.",
  "agents.check.alreadyReported.one": "Sentence {sentences} was already reported in this check.",
  "agents.check.beyondReach":
    "This note is checked against Documents outside the Folders shared with this agent, so it can’t be checked for it. The User can check it in IncarnaMind.",
  "agents.check.changeCitation":
    "No change was kept for sentence {sentences}: it holds a citation handle or [cite:…] token. A change is the sentence’s words only, and its Citations stay where they are. To give one, report that sentence again with the same verdict and the change without the token.",
  "agents.check.changeLineBreak":
    "No change was kept for sentence {sentences}: it runs over a line break. A change is words of one sentence, on one line. To give one, report that sentence again with the same verdict and the change on one line.",
  "agents.check.changeNotOnce":
    "No change was kept for sentence {sentences}: its words to replace aren’t in the sentence exactly once. To give one, report that sentence again with the same verdict and replace copied exactly from the sentence’s words.",
  "agents.check.changeObject":
    "No change was kept for sentence {sentences}: it holds the character that stands for a Citation or figure in the sentence. To give one, report that sentence again with the same verdict and only the words around it.",
  "agents.check.changeSame":
    "No change was kept for sentence {sentences}: it writes the same words it replaces. Nothing more is needed for it.",
  // Why a change given with a sentence wasn't kept (#3715). One that its verdict takes none of asks
  // for nothing more, so that the line never reads as a reason to report a sentence otherwise.
  "agents.check.changeTakesNone":
    "No change was kept for sentence {sentences}: a sentence with that verdict takes none. Nothing more is needed for it.",
  "agents.check.changeTooLong":
    "No change was kept for sentence {sentences}: it is longer than one sentence can be ({max} characters). To give one, report that sentence again with the same verdict and a change of that sentence alone.",
  "agents.check.changedCites":
    "Sentences {sentences} weren’t marked because those passages in {documents} changed since they were read. Read {documents} again with cited: true, then report again.",
  "agents.check.changedCites.fallbackDocument": "that Document",
  "agents.check.changedCites.one":
    "Sentence {sentences} wasn’t marked because that passage in {documents} changed since it was read. Read {documents} again with cited: true, then report again.",
  "agents.check.changedFiles":
    "Sentences {sentences} weren’t marked because {documents} changed since they were read. Their new versions are in {files}: read those files again, then report again.",
  "agents.check.changedFiles.one":
    "Sentence {sentences} wasn’t marked because {documents} changed since it was read. Its new version is in {files}: read that file again, then report again.",
  "agents.check.chosenOmitted": "Some Documents in this note’s Search scope weren’t searched.",
  "agents.check.chosenOmitted.all":
    "None of the Documents in this note’s Search scope could be searched here.",
  "agents.check.citedDeleted":
    "Deleted while you worked: {documents}. Sentences {sentences} weren’t marked; cite another Document for them or leave them unmarked.",
  "agents.check.citedDeleted.one":
    "Deleted while you worked: {documents}. Sentence {sentences} wasn’t marked; cite another Document for it or leave it unmarked.",
  "agents.check.citedUnshared":
    "No longer shared with you: {documents}. Sentences {sentences} weren’t marked; cite another Document for them or leave them unmarked.",
  "agents.check.citedUnshared.one":
    "No longer shared with you: {documents}. Sentence {sentences} wasn’t marked; cite another Document for it or leave it unmarked.",
  "agents.check.citesItself":
    "Sentence {n} wasn’t marked: “{document}” is the file being checked, or a copy or an earlier draft of it, so it can’t support itself. Report sentence {n} again: cite another Document, or answer “partly supported” or “not found”.",
  "agents.check.citesItself.ended":
    "Sentence {n} was marked not checked: it was reported again on “{document}”, which can’t be its source. Continue with any remaining sentences.",
  "agents.check.citesItself.ownFile":
    "Sentence {n} wasn’t marked: IncarnaMind wrote “{document}” itself, so it is no source for a check. Report sentence {n} again: cite another Document, or answer “partly supported” or “not found”.",
  "agents.check.claimsLeft.one":
    "1 more checked claim didn’t fit here: read_mind reads the note’s marks.",
  "agents.check.claimsLeft.other":
    "{count} more checked claims didn’t fit here: read_mind reads the note’s marks.",
  "agents.check.consent":
    "IncarnaMind’s AI model isn’t allowed to check yet. Check the note with check_mind_yourself instead; for IncarnaMind’s own check, the User checks a note in IncarnaMind to allow it.",
  "agents.check.conversationOnly": "This check starts from the note’s conversation.",
  "agents.check.conversationUnavailable":
    "None of your connected AIs can run this check in the background.",
  "agents.check.counted":
    "This check is done: counts gives the note’s results as its page now counts them. Tell the User these numbers, not a count of your own. Its marks are on the note; reply in one short line with these numbers and anything that needs a look, unless the User asked for more.",
  "agents.check.countedStands":
    "Every result of this check stands, its earlier pages’ as much as its last: each was judged on sentences IncarnaMind gave, though they may no longer be in your context. Answer for the whole note.",
  "agents.check.countedUnseen.one":
    "This check is done: counts gives the note’s results as you may see them. The User checked 1 of its sentences against Documents you can’t read: counts has it as not checked, though the User’s page shows its result. Tell the User these numbers, and that their page shows that one’s result, not a count of your own. Reply in one short line unless the User asked for more.",
  "agents.check.countedUnseen.other":
    "This check is done: counts gives the note’s results as you may see them. The User checked {count} of its sentences against Documents you can’t read: counts has them as not checked, though the User’s page shows their results. Tell the User these numbers, and that their page shows those results, not a count of your own. Reply in one short line unless the User asked for more.",
  "agents.check.editedInConversation":
    "Sentences {sentences} or their context changed before this report. Their results weren’t kept.",
  "agents.check.editedInConversation.one":
    "Sentence {sentences} or its context changed before this report. Its result wasn’t kept.",
  "agents.check.evidenceCite.incomplete": "the citation on “{document}” (incomplete unit range)",
  "agents.check.evidenceCite.plain": "the citation on “{document}”",
  "agents.check.evidenceCite.unit": "the citation on “{document}” (unit {from})",
  "agents.check.evidenceCite.units": "the citation on “{document}” (units {from}–{to})",
  "agents.check.evidenceUnkept":
    "Sentence {n} wasn’t marked because {cite} couldn’t be kept; cite that passage again with cite or run_analysis, then report sentence {n} again.",
  "agents.check.evidenceUnkept.ended":
    "Sentence {n} was marked not checked because {cite} couldn’t be kept; continue with any remaining sentences.",
  "agents.check.explainInChinese":
    "Marked with an explanation in English, and the note is in Chinese: sentence {sentences}. Report the same task and results again to replace it, each explanation one plain sentence in Chinese; a quote, title or name can stay as its Document writes it.",
  "agents.check.explainInChineseToo":
    "Its explanation is in English: write it as one plain sentence in Chinese, the language of the text checked.",
  "agents.check.explainInEnglishToo":
    "Its explanation is in Chinese: write it as one plain sentence in English, the language of the text checked.",
  "agents.check.explainInEnglish":
    "Marked with an explanation in Chinese, and the note is in English: sentence {sentences}. Report the same task and results again to replace it, each explanation one plain sentence in English; a quote, title or name can stay as its Document writes it.",
  "agents.check.failed": "IncarnaMind couldn’t check the note: {message}",
  "agents.check.framingChanged":
    "Context above sentences {sentences} changed before this report, so those results weren’t kept. Call check_mind_yourself again for them.",
  "agents.check.framingChanged.one":
    "Context above sentence {sentences} changed before this report, so that result wasn’t kept. Call check_mind_yourself again for it.",
  "agents.check.framingChanged.shared":
    "Context above sentences {sentences} changed before this report, so those results weren’t kept; draw them again.",
  "agents.check.framingChanged.shared.one":
    "Context above sentence {sentences} changed before this report, so that result wasn’t kept; draw it again.",
  "agents.check.handleChanged":
    "That passage in “{document}” changed since it was read; read “{document}” again with cited: true.",
  "agents.check.holds.one": "IncarnaMind holds 1 result of this check, for sentence {sentences}.",
  "agents.check.holds.other":
    "IncarnaMind holds {count} results of this check, for sentences {sentences}.",
  "agents.check.holdsCountOfTask.one": "1 sentence of task {task}",
  "agents.check.holdsCountOfTask.other": "{count} sentences of task {task}",
  "agents.check.holdsCounted": "IncarnaMind holds {count} results of this check, for {sentences}.",
  "agents.check.holdsGiven.one":
    "IncarnaMind gave out that sentence in full in an earlier result of this check, which your program may since have cleared from view. If its result is supported or contradicted, it rests on a Citation whose quote IncarnaMind found in its Document, or on a run_analysis result or a working IncarnaMind confirmed. That result stands: don’t judge the sentence again or tell the User it is in doubt.",
  "agents.check.holdsGiven.other":
    "IncarnaMind gave out those sentences in full in earlier results of this check, which your program may since have cleared from view. Each of their results that is supported or contradicted rests on a Citation whose quote IncarnaMind found in its Document, or on a run_analysis result or a working IncarnaMind confirmed. Those results stand: don’t judge those sentences again or tell the User they are in doubt.",
  "agents.check.holdsOfTask": "{numbers} of task {task}",
  "agents.check.holdsOfTasks":
    "IncarnaMind holds {count} results of this check, for sentences of {tasks} of its tasks.",
  "agents.check.left.one":
    "One more Citation isn’t listed, to keep this answer short: call check_citations again with the same text and from {from}.",
  "agents.check.left.other":
    "{count} more Citations aren’t listed, to keep this answer short: call check_citations again with the same text and from {from}.",
  "agents.check.more":
    "More sentences of the note follow, with their task and passages: judge them the same way and hand them to report_check with this task.",
  "agents.check.nextDrawFailed":
    "Your report landed, but searching Documents for the next sentences failed; call check_mind_yourself to continue.",
  "agents.check.nextOfCheck.last.one":
    "Below is the last of this check’s {total} sentences, numbered {numbers} under its own task {task}: judge it and report it with report_check using this task before replying, and nothing is left after it.",
  "agents.check.nextOfCheck.last.other":
    "Below are the last {count} of this check’s {total} sentences, numbered {numbers} under their own task {task}: judge them and report them with report_check using this task before replying, and nothing is left after them.",
  "agents.check.nextOfCheck.more.one":
    "Below is the next of this check’s {total} sentences, numbered {numbers} under its own task {task} ({left} left after it): judge it and report it with report_check using this task.",
  "agents.check.nextOfCheck.more.other":
    "Below are the next {count} of this check’s {total} sentences, numbered {numbers} under their own task {task} ({left} left after them): judge them and report them with report_check using this task.",
  "agents.check.nextOfCheck.one":
    "Below is the next of this check’s {total} sentences, numbered {numbers} under its own task {task}.",
  "agents.check.nextOfCheck.other":
    "Below are the next {count} of this check’s {total} sentences, numbered {numbers} under their own task {task}.",
  "agents.check.nextOnCall":
    "The note’s next sentence is too long to come with this report. Call {call} for it.",
  "agents.check.nextPageFailed":
    "Your report landed, but the note’s next sentences couldn’t be given; call {call} to continue.",
  "agents.check.documentsDeleted":
    "Deleted while you worked: {documents}. This note has no Documents left to check it against; tell the User.",
  "agents.check.documentsUnshared":
    "No longer shared with you: {documents}. This note has no Documents left to check it against; tell the User.",
  "agents.check.monthMissing":
    "There is no workbook to read for {months}, so a figure of the whole period can’t be worked out from the other months, and they don’t show it to be wrong. If a Document states the period’s own figure, report it again with that quote alone; otherwise report it as not found, and name the missing month in the explanation.",
  "agents.check.monthUnread": "{month} (“{name}” is there but couldn’t be read)",
  "agents.check.noDocuments": "The note’s Folder has no Documents to check it against.",
  "agents.check.noDocuments.unfiled":
    "There are no Documents to check this note against yet. The User can add some in IncarnaMind.",
  "agents.check.noSentences": "This note has no sentences to check. Tell the User so.",
  "agents.check.notInTask":
    "Nothing of this report was kept: task {task} didn’t give sentence {sentences}. A sentence’s number is its own in the whole check: report each sentence with the task that gave it ({tasks}).",
  "agents.check.notReady":
    "No AI model is ready in IncarnaMind for its own check. Check the note with check_mind_yourself instead; for IncarnaMind’s own check, the User sets up a model in Settings › AI.",
  "agents.check.notYourTask":
    "Nothing of this report was kept: task {task} isn’t one this check gave you. Report each sentence with the task that gave it ({tasks}).",
  // An outside agent has a note it wrote checked (#3317).
  "agents.check.heldElsewhere":
    "Sentences {sentences} are being checked by another run, which marks them: nothing needs reporting for them.",
  "agents.check.heldElsewhere.one":
    "Sentence {sentences} is being checked by another run, which marks it: nothing needs reporting for it.",
  "agents.check.notYours":
    "Only a note this agent wrote with create_mind can be checked. It didn’t write this one.",
  "agents.check.nothingLeft":
    "Nothing is left to check: every sentence of this note that needs a result has one already, and checked gives them as the note’s page counts them. Answer the User from those. To judge the sentences again yourself, call check_mind_yourself with again: true and hand your results to report_check: a verdict only in your reply leaves the note’s marks as they are.",
  "agents.check.otherLanguage":
    "Documents here are also in {languages}, and a search finds only the language it is in: search with query, giving several words in {languages} for what this sentence says, not with phrases, which finds only those exact words. Then report it again.",
  "agents.check.restOfSource":
    "The lines given are only part of {documents}: read all of it with read_passages (cited: true) before you say what it leaves out, then report this sentence again.",
  "agents.check.runGives":
    "the run doesn’t give {figures}. Let a run give the figure that decides the sentence, and cites hold the quote of each number its code writes; or, if it does give it, in another unit, report it again as it is.",
  "agents.check.runShared":
    "a run that read more than one sheet backs one sentence, or several where the sheets are one kind (each month’s “Regions”), each result names the inputs it used with of=['jan', 'feb'], and the sentence’s report gives that result’s name as figure. Give each its own run, over only the sheets it needs, the one its figure comes from first, all sent together, or run it once more with of=. The run gives the figure that decides the sentence, and cites hold the quote of each number its code writes.",
  "agents.check.runMistaken":
    "the figure taken from the run, {given}, looks like another item’s: the run also gives {own}. Judge the sentence by its own figure and name that result in figure; or, if this is its own, report it again as it is.",
  "agents.check.runShared.too": "a run of its own, too.",
  "agents.check.offLatestPage":
    "Sentences {sentences} are no longer on this task’s latest page, so their results weren’t kept: report them when a page gives them again.",
  "agents.check.offLatestPage.one":
    "Sentence {sentences} is no longer on this task’s latest page, so its result wasn’t kept: report it when a page gives it again.",
  "agents.check.offerTaken":
    "These sentences are being checked or have already been checked by another run: nothing needs reporting.",
  "agents.check.onlyGone":
    "The sentences asked for with only are no longer in the note, so there is nothing to judge or report. Don’t check others unless the User asks.",
  "agents.check.onlyInvalid":
    "only must be a non-empty list of sentence texts copied from the note.",
  "agents.check.onlyNoMatch.one":
    "No sentence in this note matched only: {texts}. No page was given and nothing changed.",
  "agents.check.onlyNoMatch.other":
    "No sentences in this note matched these entries in only: {texts}. No page was given and nothing changed.",
  "agents.check.quotedRemoved":
    "The Document at {files} was removed; {index} lists the files there now, so quote the one that holds these words instead.",
  "agents.check.readSheetPartsFirst":
    "Read the remaining workbook sheet parts before reporting verdicts: call check_mind_yourself with mindId and sheetsFrom: {from} (and follow each sheetsNext), then call report_check again.",
  "agents.check.reading":
    "The Documents to check this note against are still being read. Try again in a minute.",
  "agents.check.reasonKeptInside": "The reason is kept inside a Folder this agent doesn’t reach.",
  "agents.check.redoUnconfirmed.one":
    "Sentence {sentences} comes first: IncarnaMind couldn’t take your report’s result for it. A supported or contradicted result needs a Citation from cite, a run_analysis result of this check, or a working whose numbers stand in their quotes and whose expression gives its figure, that IncarnaMind can confirm, and none from the User’s own working file.",
  "agents.check.redoUnconfirmed.other":
    "Sentences {sentences} come first: IncarnaMind couldn’t take your report’s results for them. A supported or contradicted result needs a Citation from cite, a run_analysis result of this check, or a working whose numbers stand in their quotes and whose expression gives its figure, that IncarnaMind can confirm, and none from the User’s own working file.",
  "agents.check.redoUnreported.one":
    "Sentence {sentences} comes first: your report gave it no result.",
  "agents.check.redoUnreported.other":
    "Sentences {sentences} come first: your report gave them no result.",
  "agents.check.references":
    "references lists paragraphs of the file’s reference list. In report_check, give references: the b of each that holds nothing but an entry, which says who wrote a work, its title and where it appeared, or part of one, such as a line that belongs to the entry above it, or [] for none. One that says what happened or what someone found is a sentence of the file, not an entry, even when it starts with a name and a year. Those are looked up as references; a sentence you are given is judged as usual, even one listed here.",
  "agents.check.replyExplainInChinese":
    "Marked with an explanation in English, and the reply is in Chinese: sentence {sentences}. Report the same task and results again to replace it, each explanation one plain sentence in Chinese; a quote, title or name can stay as its Document writes it.",
  "agents.check.replyExplainInEnglish":
    "Marked with an explanation in Chinese, and the reply is in English: sentence {sentences}. Report the same task and results again to replace it, each explanation one plain sentence in English; a quote, title or name can stay as its Document writes it.",
  "agents.check.reportAgain":
    "Some sentences still have no result. Call check_mind_yourself again for those left. A supported or contradicted result needs a Citation from cite, a run_analysis result of this check, or a working whose numbers stand in their quotes and whose expression gives its figure, that IncarnaMind can confirm, and none from the User’s own working file.",
  "agents.check.replacedOutsideScope":
    "Replaced quotes for sentences {sentences} weren’t kept because their Documents are outside this note’s Search scope. Nothing more is needed for them.",
  "agents.check.replacedOutsideScope.one":
    "A replaced quote for sentence {sentences} wasn’t kept because its Document is outside this note’s Search scope. Nothing more is needed for it.",
  // A check IncarnaMind started hands out the note's sentences a few at a time (#3946).
  "agents.check.reportAgain.shared":
    "Some sentences of task {task} still have no result: hand them to report_check again with task {task}. A supported or contradicted result needs a Citation from cite or from its passage, a run_analysis result of this check, or a working whose numbers stand in their quotes and whose expression gives its figure, that IncarnaMind can confirm, and none from the User’s own working file.",
  "agents.check.reportLeft":
    "This report was shortened ({count} more items not listed): call check_mind_yourself for any remaining sentences.",
  "agents.check.reportNothingLeft":
    "Nothing is left to check in this note: every sentence that needs a result has one. Answer the User.",
  "agents.check.reportPageFirst":
    "Report these sentences with report_check first (its result gives the next page), or pass only if the User asked about particular sentences.",
  "agents.check.results": "Give results: one result for each sentence, {max} at most.",
  "agents.check.rowsNotAnswered":
    "Not read in rows: {rows}. Give each row one answer, “all” or a list of the figures it applies to; until then, each counts for every figure.",
  "agents.check.rowsNotListed":
    "Not read in rows: {rows}, which the line above sheets doesn’t list as rows without figures. Answer only for the rows it lists, by the names it gives them.",
  "agents.check.rowsNotMap":
    "rows wasn’t read: send an object that gives each row the line above sheets lists “all” or the figures it applies to. Until then, each of those rows counts for every figure.",
  "agents.check.rowsNotRead":
    "Not read in rows: {rows}. Name a figure by its row as sheets names it, such as “{example}”, not by its label; a row whose answer isn’t read counts for every figure.",
  "agents.check.rulesAlone":
    "These are the rules to judge the note’s sentences by; its next sentence is too long to come with them. Call {call} with this task for it.",
  "agents.check.rulesOnlyTask":
    "Nothing of this report was kept: task {task} gave the rules only, no sentences. Call {call} with that task for the sentences.",
  "agents.check.rulesPart":
    "Part {part} of {total} of the rules to judge the note’s sentences by. Call {call} with this task for the next part before judging.",
  "agents.check.rulesPartLast":
    "Part {part} of {total} of the rules to judge the note’s sentences by (complete). Call {call} with this task for the sentences.",
  "agents.check.rulesRepeated":
    "These rules are the same as before, repeated here so they are in front of you.",
  "agents.check.rulesTooLarge":
    "The check rules are too long to fit this program’s tool-result size limit. Check this note in IncarnaMind instead.",
  "agents.check.sentenceHeld": "Sentence {n}: “{text}”",
  "agents.check.sentenceTooLong.one":
    "1 sentence was too long to check in one piece and was marked not checked.",
  "agents.check.sentenceTooLong.other":
    "{count} sentences were too long to check in one piece and were marked not checked.",
  "agents.check.sentencesLeft.one":
    "1 of {total} sentences remains: report these with report_check, whose result gives the next.",
  "agents.check.sentencesLeft.other":
    "{count} of {total} sentences remain: report these with report_check, whose result gives the next.",
  "agents.check.sentencesLeftAgain.one":
    "1 of {total} sentences remains: report these with report_check, whose result gives the next. Call check_mind_yourself in this check only with again: true.",
  "agents.check.sentencesLeftAgain.other":
    "{count} of {total} sentences remain: report these with report_check, whose result gives the next. Call check_mind_yourself in this check only with again: true.",
  "agents.check.sheetsDone":
    "All workbook sheet parts have been given; judge the sentences and call report_check.",
  "agents.check.sheetsFromInvalid": "sheetsFrom must be a non-negative integer.",
  "agents.check.sheetsFromNoTask":
    "You don’t hold an active workbook check task for this note: call check_mind_yourself without sheetsFrom first.",
  "agents.check.sheetsFromNotWorkbook":
    "This note isn’t a workbook, so it has no sheet parts: sheetsFrom is only for a workbook note, with the sheetsNext a result gave. Call check_mind_yourself without sheetsFrom for this note’s sentences; each report_check result gives the next ones.",
  "agents.check.sheetsMore":
    "Workbook sheets continue in more parts: call check_mind_yourself with mindId and sheetsFrom: {from} (and follow each sheetsNext) to read every remaining part before judging.",
  "agents.check.sheetsOmitted":
    "Sheet “{sheet}”: commentary rows {rows} not given (past the 4-part cap); call check_mind_yourself with mindId and sheetsFrom: {from} to read them.",
  "agents.check.sheetsOmittedMore.one":
    "1 more sheet has commentary rows not given (past the 4-part cap); call check_mind_yourself with mindId and sheetsFrom: {from} (and follow each sheetsNext) to read them.",
  "agents.check.sheetsOmittedMore.other":
    "{count} more sheets have commentary rows not given (past the 4-part cap); call check_mind_yourself with mindId and sheetsFrom: {from} (and follow each sheetsNext) to read them.",
  "agents.check.sheetsTaskMismatch":
    "Task {task} doesn’t belong to this note: call check_mind_yourself on this note to get its task.",
  "agents.check.stopped.cost-cap": "It stopped at the monthly spending cap set in IncarnaMind.",
  "agents.check.stopped.plan-limit": "It stopped at the limit of the AI model’s plan.",
  "agents.check.stopped.user": "It was stopped in IncarnaMind before it finished.",
  // An outside agent checks a note it wrote with its own model (#3342).
  "agents.check.taskChanged":
    "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.",
  "agents.check.taskHolds": "task {task} gave sentences {sentences}",
  "agents.check.taskHolds.one": "task {task} gave sentence {sentences}",
  "agents.check.taskUnknown":
    "IncarnaMind doesn’t hold this task now. Call check_mind_yourself for the sentences still to judge, with again: true if you were checking every sentence again, then report.",
  "agents.check.tooMany":
    "This agent has started {max} checks in the last hour, which is the most it may. Try again later.",
  "agents.check.uncitedLeft.one": "1 more uncited sentence wasn’t listed.",
  "agents.check.uncitedLeft.other": "{count} more uncited sentences weren’t listed.",
  "agents.check.unknownCites":
    "Sentences {sentences} weren’t marked because their Citations aren’t known. Call search or read_passages with cited: true for new handles, then report again.",
  "agents.check.unknownCites.one":
    "Sentence {sentences} wasn’t marked because its Citations aren’t known. Call search or read_passages with cited: true for new handles, then report again.",
  "agents.check.unknownSentence": "Sentences {sentences} are not in this check.",
  "agents.check.unknownSentence.one": "Sentence {sentences} is not in this check.",
} as const satisfies Record<string, string>;
