import type { Language } from "../../core/language";
import { gap } from "./join";
import type { MessageParams } from "./types";

export { gap };

/**
 * Values that can be Chinese or Latin, so a space beside one depends on the value
 * (docs/agents/zh-CN.md): "文档写的是 2万美元，不是人民币两万元。", "已花 $0.38 后停止",
 * "已花不到 $0.01 后停止".
 */
const NAMES: ReadonlySet<string> = new Set([
  "agent",
  "provider",
  "format",
  "names",
  "person",
  "label",
  "amount",
  "spent",
  "cost",
  "figure",
  "measure",
  "claimed",
  "host",
  "connector",
  "page",
  "region",
  "first",
  "second",
]);

// A space only where the template's own Chinese meets a value: "约 ¥{amount}" stays "约 ¥0.12".
const HAN_END = /\p{Script=Han}$/u;
const HAN_START = /^\p{Script=Han}/u;

export function formatMessage(
  language: Language,
  template: string,
  params?: MessageParams,
): string {
  if (!params) return template;
  let text = "";
  let literal = "";
  let spaced = false;
  for (const [at, part] of template.split(/(\{\w+\})/).entries()) {
    const name = at % 2 === 1 ? part.slice(1, -1) : null;
    const filled = name !== null && Object.hasOwn(params, name);
    const piece = filled ? String(params[name]) : part;
    const named = filled && language === "zh-CN" && NAMES.has(name);
    const beside = named ? HAN_END.test(literal) : spaced && HAN_START.test(piece);
    text += (beside ? gap(language, text, piece) : "") + piece;
    literal = named ? "" : piece;
    spaced = named;
  }
  return text;
}
