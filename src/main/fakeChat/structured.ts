import { checksChangeClaims, fakeChangeClaims, fakeRemovalAsked, fakeRequestDone } from "./claims";
import type { GenerateOptions } from "./prompt";
import { fakeSuggestion } from "./suggestion";

/** The scripted model's reply to a request that asks for JSON. */
export function fakeStructuredOutput(options: GenerateOptions): string {
  if (checksChangeClaims(options))
    return fakeChangeClaims(options) ?? JSON.stringify({ claims: [] });
  const told = fakeRequestDone(options);
  if (told) return told;
  const removal = fakeRemovalAsked(options);
  if (removal) return removal;
  const format = options.responseFormat;
  const schema = format?.type === "json" ? format.schema : undefined;
  if (schema?.properties?.quote && schema.properties.passage) return fakeSuggestion(options);
  return JSON.stringify({});
}
