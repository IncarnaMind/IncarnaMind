export const messages = {
  "agents.deck.fromShape": "fromShape must be a non-negative integer.",
  "agents.deck.left.one":
    "Not the whole deck: 1 of {total} slides remains (slide {first}). Call read_deck with slides [{first}].",
  "agents.deck.left.other":
    "Not the whole deck: {count} of {total} slides remain (slides {first}–{last}). Call read_deck with slides set to the next ones from nextSlides.",
  "agents.deck.notADeck": "That Document isn’t a PowerPoint deck.",
  "agents.deck.notAvailable": "Deck editing isn’t available here.",
  "agents.deck.proposeLeft.one":
    "1 more warning wasn’t listed, to keep this answer short ({overflow} overflow, {unfound} unfound Citations): review the pending deck change in IncarnaMind or propose fewer slides at once.",
  "agents.deck.proposeLeft.other":
    "{count} more warnings weren’t listed, to keep this answer short ({overflow} overflow, {unfound} unfound Citations): review the pending deck change in IncarnaMind or propose fewer slides at once.",
  "agents.deck.shapeClipped":
    "A shape or speaker note on slide {slide} was clipped to fit: read_passages reads the deck’s full text.",
  "agents.deck.shapesLeft.one":
    "1 more shape on slide {slide} didn’t fit: call read_deck with slides [{slide}] and fromShape {fromShape}.",
  "agents.deck.shapesLeft.other":
    "{count} more shapes on slide {slide} didn’t fit: call read_deck with slides [{slide}] and fromShape {fromShape}.",
  "agents.deck.unavailable": "That deck can’t be read right now.",
} as const satisfies Record<string, string>;
