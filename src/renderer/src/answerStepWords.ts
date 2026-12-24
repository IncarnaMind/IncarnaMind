import type { AnswerToolCall } from "../../core/api";
import { problemText } from "./changeProblems";
import type { Translate } from "./objects";

export function documentReadText(t: Translate, call: AnswerToolCall, live = false): string {
  const field = (name: string) => {
    const value: unknown = call.input?.[name];
    return typeof value === "string" ? value : "";
  };
  const params = { document: field("document"), pages: field("pages"), passage: field("passage") };
  if (call.status === "done" && call.resultCount === 0) {
    return t("steps.readDocument.none", params);
  }
  const shape = params.pages ? "pages" : params.passage ? "around" : "opening";
  if (live) {
    if (shape === "pages") return t("steps.live.readDocument.pages", params);
    if (shape === "around") return t("steps.live.readDocument.around", params);
    return t("steps.live.readDocument.opening", params);
  }
  if (shape === "pages") return t("steps.readDocument.pages", params);
  if (shape === "around") return t("steps.readDocument.around", params);
  return t("steps.readDocument.opening", params);
}

/** What a call of a Minds' Tool is doing, or did, in its row's words. */
export function mindCallText(t: Translate, call: AnswerToolCall, mind: string): string {
  const change = call.mindChange;
  if (call.status === "running") {
    if (call.tool === "read_mind") return t("mindCall.reading", { mind });
    if (call.tool === "create_mind") {
      return mind ? t("mindCall.creating", { mind }) : t("mindCall.creating.new");
    }
    return t(call.tool === "add_to_mind" ? "mindCall.adding" : "mindCall.editing", { mind });
  }
  // A write the User stopped halfway keeps what it wrote: its row says that, not that it failed.
  if (call.status === "failed" && (call.mindProblem || !change)) {
    const why = call.mindProblem && problemText(t, call.mindProblem, mind);
    if (why) return why;
    if (call.tool === "read_mind") return t("mindCall.readFailed", { mind });
    return t(call.tool === "create_mind" ? "mindCall.createFailed" : "mindCall.failed", { mind });
  }
  if (call.tool === "read_mind") return t("mindCall.read", { mind });
  const count = change?.proposals ?? 0;
  if (change?.created) {
    if (count === 0) return t("mindCall.created", { mind });
    return t(count === 1 ? "mindCall.created.one" : "mindCall.created.changes", { mind, count });
  }
  if (!change) return t("mindCall.unchanged", { mind });
  if (change.revised) {
    if (count === 0) return t("mindCall.revised.none", { mind });
    return t(count === 1 ? "mindCall.revised.one" : "mindCall.revised", { mind, count });
  }
  return t(count === 1 ? "mindCall.edited.one" : "mindCall.edited", { mind, count });
}
