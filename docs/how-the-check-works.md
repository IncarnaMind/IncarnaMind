# How the check works

**English** · [简体中文](how-the-check-works.zh-CN.md)

Quotes are checked locally, word for word, against the Document where they point (no model). Claims are checked by a model: your own AI program, or an in-app model (with a decision model first when `Checking sentences` is on). Results show beside the sentence or on the Citation's card.

## A Citation's quote

`Quote found on p. 68` means the words appear there; `Quote not found on p. 68` means they do not (words and place, not truth). Others: `Can’t check` (Document gone or unreadable), `Picture, not checked`, `Check the page` (OCR may have misread a word).

Pictures in PDF, PowerPoint and Word files are read on this computer; small or repeated ones aren't.

Quotes in a cited sentence (4+ words, 6+ Chinese or Japanese characters) are checked too. A Document's name isn't a quote: `This is the Document’s name, not a quote from its pages`.

## A sentence's claim

The model reads the sentence with its Passages and nearby context: its paragraph, headings, leading table rows, table notes, footnotes, slide notes and the preceding sentence. IncarnaMind confirms only that quotes behind `Supported` or `Needs a look · Contradicted` appear in their Document.

`Check against Documents` and `Check` on a Note, file or Canvas give one verdict:

- `Supported`: the Passages establish every figure, date, name, party, obligation and outcome stated (not that it is true).
- `Supported · worked out`: follows for certain from the Documents' facts, with quotes and one line of working.
- `Writer’s own view`: advice, a plan, evaluation, forecast or likely cause that the Documents can't settle (no warning).
- `Adds up`: no Document states the figure, but its table works it out (quantity times price, a percentage of a total) and the judge confirmed it.
- `Needs a look · Overstated`: Documents state less (dropped condition, certain for possible, whole for part).
- `Needs a look · Partly supported`: at least one claim stated, another not.
- `Needs a look · Unsupported`: no Passage states it either way; not a finding that it is wrong. `Units may differ` or `Doesn’t add up` (a figure against its own table) can stand in its place.
- `Needs a look · Not found`: uncited, nothing matched after a second search (`I didn’t find this in “Leases”.`).
- `Needs a look · Contradicted`: a Passage conflicts on a figure, date, party, place, outcome or obligation. With your AI, disagreeing Documents also mark it, unless a newer dated Document updates an older one.
- `Not checked`: no verdict, with the reason.
- `Needs a look · Needs re-check`: the sentence, what stands above it, a Document, scope or record cite changed; `Check again` re-runs it.

Multi-part sentences show their worst factual Mark. Opinions beside facts read `Left out as an opinion` (`Check anyway` checks them alone); record cites keep `Needs a look · Record cite`. Unclear sentences are counted (`Couldn’t tell whether 1 sentence needs checking`) and retried next Check.

### Figures, Library counts and Analysis tables

- **Data file rows:** checks you start recalculate sheet and CSV figures on this computer over the whole file (up to 200,000 rows, 2,000,000 cells or 100 MB), with `Show how it was worked out`. This confirms the code ran, not its formula. Background checks never run code over rows.
- **Library facts:** checks you start, or a check on what your AI writes, count Library items, names, kinds, Folders or Notes on this computer; only the numbers reach the model.
- **Analysis tables and figures:** cells aren't checked against Documents; edited cells read `Differs from the Analysis`.

## After a check

- `Partly checked`: ended early. Results stand; `Check the rest with Claude Code` goes on.
- `What Check didn’t read`: places passed over, such as page headers, page footers, hidden sheets, text boxes, equations, unworked formulas and pictures.
- **Correcting a Word file:** a check never changes it. Use `Edit as a note`, then export; a line says where an old figure still stands.
- `Export to Word with comments`: a comment on each sentence that needs a look; `Save without quotes and names` leaves those out.

## What the check never promises

- `“Quote found” means the words are there, not that they support the sentence.`
- Checks search only their scope and readable text.
- A file can't support itself: checking a file excludes it, earlier versions, Documents holding 90%+ of its text (under ~200 words/characters: identical bytes only) and files you checked before that hold a third of it. Files IncarnaMind exported don't count unless you say so.
- `Can miss a change of obligation, such as should for may`.
- `Small model: its verdicts may be wrong. A larger one is more reliable.`
- `IncarnaMind can’t check that this case exists or says this. Check it in your legal research service before you rely on it.`
- Calculated figure checks test inputs and formula, not whether the right numbers were chosen.
