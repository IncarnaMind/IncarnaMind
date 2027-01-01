export const messages = {
  "agents.check.figureAsks.quoted":
    "its quote states {figure} too, the same number as the item. A contradiction needs the quote that gives another value: cite that one, or report again what this quote says of the item.",
  "agents.check.figureAsks.working":
    "{figure} is what the item’s own `workings` {id} comes to: {working}. If you are sure it is meant to be exactly that, report it again with {id} in `worksOut`. If not, report it again as you did.",
} as const satisfies Record<string, string>;
