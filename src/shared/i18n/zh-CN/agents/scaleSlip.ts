import type { messages as english } from "../../en/agents/scaleSlip";

export const messages = {
  "agents.check.scaleSlip.again":
    "句中的 {said} 是 {saidValue}，引文或你的说明中的 {stated} 是 {statedValue}。请重新读一遍两处，连同表头注明的单位，再重新交回这一句。",
  "agents.check.scaleSlip.ended": "第 {n} 句未核对：它的引文写的是另一个数额。",
  "agents.check.scaleSlip.stays":
    "句中的 {said} 仍是 {saidValue}，引文中的 {stated} 是 {statedValue}，所以这段引文不能支持这一句。请按引文实际写的内容交回结果，或引用确实写有 {said} 的原文，或用 working 给出它的算法。",
} satisfies Record<keyof typeof english, string>;
