export const messages = {
  "agents.search.clipped":
    "This passage was clipped to fit: call read_passages with passageId “{passageId}” to read it in parts.",
  "agents.search.emptyScope": "Nothing to search here: the Folders searched hold no Documents.",
  "agents.search.fromPastEnd.one":
    "There is nothing from {from}: this search has 1 result, numbered from 0.",
  "agents.search.fromPastEnd.other":
    "There is nothing from {from}: this search has {count} results, numbered from 0.",
  "agents.search.left.one":
    "1 more result on this page didn’t fit: call search with from {from}, or narrow the query / read the Document with read_passages.",
  "agents.search.left.other":
    "{count} more results on this page didn’t fit: call search with from {from}, or narrow the query / read the Document with read_passages.",
  "agents.search.pastEnd": "Page {page} is past the last page of results, page {last}.",
  "agents.search.phraseInPart":
    "Only the first {sentences} sentences of phrase {phrase} were searched: one call searches {sentences} sentences in all. Search the rest of it in another call.",
  "agents.search.phrasesClipped":
    "Not every sentence found in “{document}” fit: more counts the rest; longer phrases find fewer.",
  "agents.search.phrasesForgotten":
    "The pages before this one aren’t kept any more, as after many other searches: call search with the same phrases from 0 again.",
  "agents.search.phrasesLeft":
    "{count} more Documents to show: call search with the same phrases and from {from}.",
  "agents.search.phrasesNone":
    "No sentence in these Documents holds {phrases}: send fewer words, only those every such sentence shares, without the names and figures that change.",
  "agents.search.phrasesTooMuch":
    "There is too much to look through at once: pass folderIds for fewer Folders.",
  "agents.search.phrasesUnsearched.one":
    "Phrase {first} of the {given} given was not searched: one call searches {phrases} phrases, {sentences} sentences in all. Search it in another call.",
  "agents.search.phrasesUnsearched.other":
    "Phrases {first} to {last} of the {given} given were not searched: one call searches {phrases} phrases, {sentences} sentences in all. Search them in another call.",
  "agents.search.stopped": "The search was stopped before it finished.",
} as const satisfies Record<string, string>;
