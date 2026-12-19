import type { MockLanguageModelV4 } from "ai/test";
import type { Core } from "../../src/core";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Claude Haiku 5.5, saved as the User saves it, its service allowed. */
export async function withHaiku(core: Core) {
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("chat", saved.service.id);
}

/** The requests a model streamed, from the `from`th on: what each sent it to read and how. */
export const requestsSent = (model: MockLanguageModelV4, from = 0) =>
  model.doStreamCalls
    .slice(from)
    .map(({ prompt, tools, toolChoice, temperature, providerOptions }) => ({
      prompt,
      tools,
      toolChoice,
      temperature,
      providerOptions,
    }));

/**
 * A recording as its snapshot file holds it, without what changes from run to run or with the
 * computer's time zone: ids, hashes, file dates and the hour a call began.
 */
export const normalised = (value: unknown) =>
  `${JSON.stringify(value, null, 1)
    .replace(UUID, "<id>")
    .replace(/("promptCacheKey": )"[0-9a-f]+"/g, '$1"<hash>"')
    .replace(/(file-(?:created|modified)=\\")\d{4}-\d{2}-\d{2}/g, "$1<date>")
    .replace(/(file (?:created|modified) )\d{4}-\d{2}-\d{2}/g, "$1<date>")
    .replace(/(started=\\"\d+ \w+ \d{4}, )\d{1,2}:\d{2} [ap]m/g, "$1<time>")}\n`;
