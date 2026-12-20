# Uncited sentences beside a Passage

The pair set of #3410: an Answer's sentence with no Citation, beside a Passage of a Document, in English and Chinese. Some say what the Passage says, in its words (`same-words`) or in others (`paraphrase`): a Citation of the Passage is right on them. The rest are near-twins that change one thing that matters: the party, may, must or shall, where a negation sits, a number's unit or period, a condition, a direction, or the claim around words quoted from the Passage. A Citation of the Passage is wrong on them. Every Document, name and figure in `pairs.ts` is made up.

A third of the pairs are held out: reports count them and never print them, so a change can't be fitted to them.

## The rules alone, no model

```sh
npx vitest run --config eval/uncited/vitest.config.ts eval/uncited/rules.uncited.ts
```

Each pair's sentence goes through the end of an Answer's citing step (`citeUnmarked` in `src/core/answers/unmarkedQuotes.ts`), as an Answer of one sentence beside its Document's text, the one Passage shown, the one request for Citations not sent. It prints, by kind and language, how many got a Citation code added by itself, and of those that didn't, how many would make the Answer ask the model once for its Citations. Until #3410 two rules there cited an uncited sentence by its words: 46 of the 48 twins, and 6 of the 12 sentences that say the same; since, none. `eval/results/uncited/rules.json` holds each pair's result.
