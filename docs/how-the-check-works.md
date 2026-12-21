# How the check works

**English** · [简体中文](how-the-check-works.zh-CN.md)

IncarnaMind checks in two ways. Quotes are checked locally, word for word, against the Document where they point (no model). Claims are checked by a model: your own AI program, or an in-app model (with a decision model first when `Checking sentences` is on). Results show as a Mark beside the sentence or on the Citation's card.

## A Citation's quote

`Quote found on p. 68` means the words appear there; `Quote not found on p. 68` means they do not (words and place only, not truth). Other results: `Can’t check` (Document gone or unreadable), `Picture, not checked` (points at a picture), `Check the page` (OCR may have misread a word).

Quoted spans in a cited sentence (4+ words, or 6+ Chinese/Japanese characters) are checked too. A Document's name in quotes isn't a quote: `This is the Document’s name, not a quote from its pages`.

## A sentence's claim

The model reads the sentence with its paragraph, headings and section so far (context only) and its Passages. IncarnaMind confirms only that quotes behind `Supported` or `Needs a look · Contradicted` appear in their Document.

`Check against Documents` and `Check` on a Note, file or Canvas give one verdict:

- `Supported`: the Passages establish every figure, date, name, party, obligation and outcome stated (not that it is true).
- `Supported · worked out`: follows for certain from the Documents' facts (sum, difference, comparison or logic), with quotes and one line of working.
- `Writer’s own view`: the writer's advice, plan, evaluation, forecast or likely cause that the Documents can't settle (no warning colour). Fact-settled conclusions or a Document's own forecast check as facts.
- `Needs a look · Overstated`: Documents state less (dropped condition, certain for possible, whole for part, ceiling as figure, cause for correlation). Saying less isn't overstated.
- `Needs a look · Partly supported`: multiple claims; at least one stated, another not.
- `Needs a look · Unsupported`: no Passage states it either way; not a finding that it is wrong.
- `Needs a look · Not found`: uncited, nothing matched after a second search (`I didn’t find this in “Leases”.`). Distinct from `Quote not found`.
- `Needs a look · Contradicted`: a Passage conflicts on a figure, date, party, place, outcome or obligation. With your AI, disagreeing Documents also mark `Needs a look · Contradicted` unless a newer dated Document updates an older one.
- `Not checked`: no verdict, with reason (declined, unreadable reply, unconfirmed quote, 180 s timeout, cap, sending off, local mode). Rate limits retry after 1, 2, 4, 8 and 16 seconds.
- `Needs a look · Needs re-check`: sentence, Document, scope or record cite changed; `Check again` re-runs it.

Multi-part sentences show their worst factual Mark (one card row per part). Opinions beside facts read `Left out as an opinion` (`Check anyway` checks them alone); record cites keep `Needs a look · Record cite`. Unclear sentences without figures or citations are counted (`Couldn’t tell whether 1 sentence needs checking`) and retried next Check. Table cells use their row label and column heading.

### Figures, Library counts and Analysis tables

- **Data file rows:** checks you start recalculate sheet/CSV figures locally over the whole file (up to 200,000 rows), with `Show how it was worked out`; this confirms the code ran, not that its formula is right. Failures stay `Not checked`, never ✓. Background checks never run code over rows.
- **Library facts:** checks you start, or on what your AI writes, count Library items, names, kinds, Folders or Notes locally; only numbers reach the model. Walled Folders count only for Notes inside them; later changes mark `Needs a look · Needs re-check`. Contradiction checks or runs without Python read `Needs a look · Not found`.
- **Analysis tables and figures:** cells aren't checked against Documents; a column recalculates when one sum, average, min or max reproduces every cell, and edited cells read `Differs from the Analysis`. Analysis or Calculated figures check against their own record.

## What the check never promises

- `“Quote found” means the words are there, not that they support the sentence.`
- Checks search only their scope and readable text.
- A file can't support itself: checking a file excludes it, earlier versions and Documents sharing 90%+ of its text (under ~200 words/characters: identical bytes only).
- `Can miss a change of obligation, such as should for may`.
- `Small model: its verdicts may be wrong. A larger one is more reliable.`
- `IncarnaMind can’t check that this case exists or says this. Check it in your legal research service before you rely on it.` Court opinion quotes also note overruling wasn't checked.
- Calculated figure checks test inputs and formula, not whether the right numbers were chosen.
