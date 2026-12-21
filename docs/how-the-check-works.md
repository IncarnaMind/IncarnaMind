# How the check works

**English** · [简体中文](how-the-check-works.zh-CN.md)

IncarnaMind checks in two ways. A Citation's quote is checked on this computer, word for word, against the Document's text where it points: no model is involved. A sentence's claim is checked by a model: your own AI program when no AI model is set up in IncarnaMind, or the AI model you chose there (with a decision model reading first where `Checking sentences` is on). A result shows as a Mark beside the sentence, or on the Citation's card.

## A Citation's quote

`Quote found on p. 68` means the quoted words are in the text at that place; `Quote not found on p. 68` means they are not. This tests the words and their place, not whether the claim is true. Three other results: `Can’t check` (Document gone or no readable text), `Picture, not checked` (points at a picture), and `Check the page` (text recognition may have misread a word).

Quoted spans in a cited sentence (at least 4 words, or 6 characters in Chinese or Japanese) are checked against the cited places too. A cited Document's name in quotation marks is not a quote: `This is the Document’s name, not a quote from its pages`.

## A sentence's claim

The model reads the sentence whole, in its paragraph, under its headings and section so far (context only, never evidence), with the Passages its Citations quote. Nothing in IncarnaMind changes the verdict; IncarnaMind confirms only that the quote behind `Supported` or `Needs a look · Contradicted` is in its Document.

`Check against Documents` and `Check` on a Note, file or Canvas ask for one result:

- `Supported`: the checked Passages together establish every figure, date, name, party, obligation and outcome the sentence states. It means your Documents state it, not that it is true.
- `Supported · worked out`: no Passage states it as written, but it follows for certain from the Documents' facts (a sum, difference, comparison or plain step of logic). The card shows the quotes used and one line of working.
- `Writer’s own view`: wholly the writer's own thinking (advice, plan, evaluation, forecast or likely cause) that the Documents' facts can't settle. The card lists facts pointing for and against it, with no warning colour. A conclusion the facts settle, or a Document's own recommendation or forecast, is checked as a fact.
- `Needs a look · Overstated`: the Documents state less than the sentence does (dropped condition, certain for possible or forecast, whole for part, ceiling as figure, or cause where both merely happened). Saying less than the Document is not overstated.
- `Needs a look · Partly supported`: the sentence makes more than one factual claim; the Documents state at least one and say nothing of another.
- `Needs a look · Unsupported`: no Passage states it either way (wrong party, period or detail). Not a finding that the sentence is wrong.
- `Needs a look · Not found`: no Citation, and nothing in the check's search was about it after a second search. The card says where it looked (`I didn’t find this in “Leases”.`), never that the sentence is wrong, and not the same as `Quote not found`.
- `Needs a look · Contradicted`: a Passage gives another value for the same subject and detail (figure, date, party, place, outcome, reversed parties, or may for must), so both can't be true. When your own AI checks, two Documents disagreeing on the same subject is also `Needs a look · Contradicted` (citing both), unless a newer dated Document updates an older one, in which case the newer Document decides and the older quote is shown as replaced.
- `Not checked`: no result to show, with the reason (`The model declined to check it.`, `The model’s reply couldn’t be read.`, `Verdict hidden: the model’s quote isn’t in that Document.`, `The model didn’t reply within 180 seconds.`, a cap or limit, `Not checked: you turned off sending to this service.`, or `Not checked: everything stays on this computer.`). Rate limits retry after 1, 2, 4, 8 and 16 seconds before showing `The model’s service is busy for now. Check again in a moment.`.
- `Needs a look · Needs re-check`: the sentence, a checked Document, its Folder or Search scope, or a record cite changed since the check (`The sentence has changed since it was checked.`), and `Check again` runs it again.

A sentence keeps its parts in order under its one Mark (its worst factual part's result), and its card shows a row for each part. An opinion part beside a fact is `Left out as an opinion`, counted once in the Note's line (`3 opinions left out`), and `Check anyway` checks that part alone. A record cite inside a sentence keeps its own result (`Needs a look · Record cite`).

When the model can't tell whether a sentence makes a claim, one with a figure, Citation, record cite or court decision is checked all the same; others are counted (`Couldn’t tell whether 1 sentence needs checking`) and asked again next Check. In a table, a cell is judged with its row label and column heading; a figure after the row label (or the row's only filled cell) is always checked.

### A figure over a data file's rows

In a check you start, a figure worked out over many rows of a sheet or CSV file (a total, average, count, share or change) is worked out again by code run on this computer over the whole file, then compared with the sentence (`Supported` or `Needs a look · Contradicted`, with `Show how it was worked out`). IncarnaMind confirms only that the code finished on the whole file (up to 20,000 rows); failures leave it `Not checked`, never ✓. Open the code where the figure matters: the check doesn't judge whether the formula is the right one. Background checks (the check on what your own AI writes, or the contradiction check after a new version) never run code over a file's rows.

### A sentence about the Library itself

In a check you start, and in the check on what your own AI writes, a sentence about your Library's counts, names, kinds, Folders or Notes is counted by code run on this computer over IncarnaMind's own lists; only the resulting numbers go to the model (`Supported` or `Needs a look · Contradicted`, with `Show how it was worked out`). A Folder that keeps its work inside it is counted only for a Note inside it, and later Library changes mark it `Needs a look · Needs re-check`. Questions the lists can't settle read `Not checked` (“Only your Library’s counts, names and kinds can be checked.”). Contradiction checks, models that can't run code, or computers without Python read `Needs a look · Not found`.

### A table or figure from an Analysis

- An Analysis table's cells are never checked against Documents. A column is recalculated only when one sum, average, min or max over the named rows reproduces every cell (`Amount: sum of 40 rows, by Region · recalculated`); others read as `Share: from the Analysis · not recalculated`, and edited cells read `Differs from the Analysis`.
- A sentence about an Analysis or Calculated figure is judged against that figure's own record. Figures IncarnaMind can't recalculate read `From the Analysis · not recalculated` and count in `1 figure not recalculated`.

## What the check never promises

- A found quote is not support: `“Quote found” means the words are there, not that they support the sentence.`
- The check searches only its scope and only readable text.
- A file can't support itself: checking a file leaves out the file, earlier versions and any Document holding 90% or more of its text (`Also in “Services Agreement.pdf”, which holds nearly all of the checked document’s text: not counted`); files under about 200 words or 200 Chinese characters are left out only as the same bytes. An imported Note uses its kept imported file.
- It can miss a change of obligation: `Can miss a change of obligation, such as should for may`.
- A small model's verdicts can be wrong: `Small model: its verdicts may be wrong. A larger one is more reliable.`
- It doesn't check the law: `IncarnaMind can’t check that this case exists or says this. Check it in your legal research service before you rely on it.` Court opinion quotes also note that overruling or changes weren't checked.
- Calculation checks test a Calculated figure's Inputs and formula, not whether the right numbers were used, and never say a figure is correct.
