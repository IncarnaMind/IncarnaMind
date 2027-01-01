import { wrapLanguageModel } from "ai";
import type { WindowedPassage } from "../../documents/search";
import { pendingModelLoad } from "../../providers/lazyModel";
import type { ChatLanguageModel } from "../../providers/models";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import type { DecisionReader } from "./decisionFirst";
import { noteRequestChanged } from "./liveCheckNote";
import { readableNow, scopeNarrowed } from "./liveCheckScope";

export function guardedCheckModel(model: ChatLanguageModel, check: () => void): ChatLanguageModel {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate }) => {
        check();
        const loading = pendingModelLoad(model);
        if (loading) {
          await loading;
          check();
        }
        return doGenerate();
      },
      wrapStream: async ({ doStream }) => {
        check();
        const loading = pendingModelLoad(model);
        if (loading) {
          await loading;
          check();
        }
        return doStream();
      },
    },
  });
}

export function guardedDecisionReader(
  reader: DecisionReader,
  deps: ClaimCheckDependencies,
  request: ClaimCheckRequest,
  passages: readonly WindowedPassage[],
): DecisionReader {
  const ask = reader.ask.bind(reader);
  const stillReadable = () => {
    const note = deps.refreshNote?.(request);
    return (
      !scopeNarrowed(deps, request) &&
      (note === undefined || !noteRequestChanged(request, note)) &&
      passages.every((each) => readableNow(deps, request.mindId, each.documentId))
    );
  };
  reader = {
    ...reader,
    ask: (state, questions, stop) => {
      if (!stillReadable()) return Promise.resolve(null);
      return ask(state, questions, stop, () => {
        if (!stillReadable()) throw new Error("A Document is no longer available to this check.");
      });
    },
  };
  return reader;
}
