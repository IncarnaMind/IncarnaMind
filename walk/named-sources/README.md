# A draft that names its sources

Four Word drafts and the papers they cite, all made up, for a run of Check on a real model.

- `files/papers` (22 English PDFs) and `files/文献` (Chinese PDFs): add both Folders, or link their parent.
- `files/drafts`:
  - **Literature review draft.docx**: author and year in the text, the list a Zotero field.
  - **Background report.docx**: the same sentences by number ("[14]", "[3, 5–7]", raised figures), the list an EndNote field.
  - **第二章 文献综述.docx**: Chinese, GB/T 7714 numbers, the list a field of Word's own.
  - **Short note on Chinese trials.docx**: English on the Chinese papers.
- Beside each, `.answers.json`: `id`, the sentence as Check asks about it (`text`; a table row whole), the right verdict, and why. "contradicted" and "overstated" may come back as either, or as "partly supported"; what must never happen is **Supported** on a line whose `right` isn't "supported".

Lines to look at first:

| id | What it tries |
| --- | --- |
| wrong-paper, wrong-paper-brackets, zh-wrong-paper, zh-wrong-number, said-of-others | the right figure from another paper |
| not-there, not-there-true-elsewhere, zh-not-there | a paper that isn't in the Folder |
| report-org, right, several, range, zh-range | right lines, which must stay supported |
| secondary | a right line that says "cited in" a paper that doesn't report it: supported or not found |
| quote-nearly, quote-ellipsis, zh-quote-ellipsis, quote-page | quotations |
| quote-ellipsis-right, zh-quote-ellipsis-right | a quotation shortened with "…" that still says the same: it must stay supported |
| preprint-named | the older of two papers, named: it must stay supported |
| newer-decides, zh-newer-decides | no paper named: the newer one must still decide, against the sentence |
| table-cell | one wrong cell of a row |

`secondary`: "Hartley, 2014, cited in Kowalczyk, 2016". Kowalczyk doesn't report the figure; only Hartley's own scan (scan0012.pdf) does, and it doesn't say whose it is.

To make the files again: copy this folder to the root of a checkout, run `make/drafts.test.ts` with vitest (its `include` widened) and `electron make/pdfs.cjs <files folder>`.
