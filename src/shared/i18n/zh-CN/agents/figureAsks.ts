import type { messages as english } from "../../en/agents/figureAsks";

export const messages = {
  "agents.check.figureAsks.quoted":
    "引文中也写着 {figure}，与这一项是同一个数。判为矛盾，需要引用给出另一个数值的原文：请改引那一处，或按这段引文对这一项的说法重新交回。",
  "agents.check.figureAsks.working":
    "{figure} 正是这一项的 `workings` {id} 算出的结果：{working}。如果你确定它本来就应当等于这个结果，请在 `worksOut` 中填上 {id} 重新交回；如果不确定，照原样重新交回。",
} satisfies Record<keyof typeof english, string>;
