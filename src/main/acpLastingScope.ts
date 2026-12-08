/**
 * Maps each ACP program's lasting permission options to their measured plain-words scope key
 * (#4049), so approval cards state what a lasting answer covers and where it is kept without
 * exposing raw rule syntax.
 */
import {
  isLastingOptionKind,
  type NoteAskOption,
  type NoteAskOptionScope,
} from "../core/agents/noteAskOptions";
import type { NoteAction } from "../core/api";
import { isQwenWebFetchTool, qwenProjectRulesFromChoice } from "./qwenProjectRules";

export type AcpScopeProgram =
  | "goose"
  | "opencode"
  | "kimi"
  | "qwen"
  | "gemini"
  | "antigravity"
  | "copilot"
  | "custom";

const isFileWrite = (action: NoteAction): boolean =>
  action.kind === "write" || action.kind === "change";

const copilotAskKindOf = (mergedToolCall?: Record<string, unknown>): string => {
  const meta = mergedToolCall?._meta;
  if (typeof meta !== "object" || meta === null) return "";
  const askKind = (meta as Record<string, unknown>).copilotAskKind;
  return typeof askKind === "string" ? askKind : "";
};

export function lastingScopeOf(
  program: AcpScopeProgram,
  option: NoteAskOption,
  action: NoteAction,
  mergedToolCall?: Record<string, unknown>,
): NoteAskOptionScope | undefined {
  if (!isLastingOptionKind(option.kind)) return undefined;
  if (program === "goose") {
    const deny = option.kind === "reject_always";
    if (action.kind === "command") return deny ? "goose-command-deny" : "goose-command";
    if (action.kind === "write") return deny ? "goose-file-deny" : "goose-file";
    if (action.kind === "change") return deny ? "goose-edit-deny" : "goose-edit";
    return deny ? "goose-tool-deny" : "goose-tool";
  }
  if (program === "opencode") {
    if (option.kind !== "allow_always") return "program-settings";
    if (isFileWrite(action)) return "opencode-file";
    if (action.kind === "command") return "opencode-command";
    return "opencode-action";
  }
  if (program === "kimi") {
    if (option.kind !== "allow_always") return "program-settings";
    if (action.kind === "command") return "kimi-command";
    if (isFileWrite(action) || action.kind === "read") return "kimi-path";
    return "kimi-action";
  }
  if (program === "qwen") {
    if (option.id === "proceed_always_project") {
      if (action.kind === "command") {
        return qwenProjectRulesFromChoice(option, action, mergedToolCall).length > 0
          ? "qwen-project-command"
          : "qwen-project-command-once";
      }
      if (action.kind === "web" && isQwenWebFetchTool(mergedToolCall)) return "qwen-project-web";
      return "qwen-project";
    }
    if (option.id === "proceed_always_user") {
      if (action.kind === "command") return "qwen-user-command";
      if (action.kind === "web" && isQwenWebFetchTool(mergedToolCall)) return "qwen-user-web";
      return "qwen-user";
    }
    if (option.id === "proceed_always") {
      return isFileWrite(action) ? "qwen-session-file" : "session-memory";
    }
    return "program-settings";
  }
  if (program === "gemini") {
    if (option.id === "proceed_always_and_save") {
      if (action.kind === "command") return "gemini-saved-command";
      if (isFileWrite(action)) return "gemini-saved-file";
      return "gemini-saved-tool";
    }
    if (option.id === "proceed_always_server") return "gemini-session-server";
    if (option.id === "proceed_always" || option.id === "proceed_always_tool") {
      if (action.kind === "command") return "gemini-session-command";
      if (isFileWrite(action)) return "gemini-session-file";
      return "gemini-session-tool";
    }
    return "program-settings";
  }
  if (program === "copilot") {
    if (option.kind !== "allow_always") return "program-settings";
    const askKind = copilotAskKindOf(mergedToolCall);
    if (askKind === "read") return "copilot-path";
    if (askKind === "fetch") return "copilot-web";
    if (askKind === "extension") return "copilot-extension";
    if (isFileWrite(action)) return action.inFolder === false ? "copilot-path" : "copilot-file";
    if (action.kind === "command") return "copilot-command";
    if (action.kind === "read") return "copilot-path";
    if (action.kind === "web") return "copilot-web";
    if (action.kind === "tool") return "copilot-tool";
    return "copilot-action";
  }
  return "program-settings";
}

export function withLastingScopes(
  options: readonly NoteAskOption[],
  program: AcpScopeProgram,
  action: NoteAction,
  mergedToolCall?: Record<string, unknown>,
): NoteAskOption[] {
  return options.map((option) => {
    const scope = lastingScopeOf(program, option, action, mergedToolCall);
    return scope === undefined ? option : { ...option, scope };
  });
}
