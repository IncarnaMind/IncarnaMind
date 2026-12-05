import type { messages as english } from "../en/signInRoute";

export const messages = {
  "signInRoute.wayBack.signInAgain": "重新登录",
  "signInRoute.wayBack.tryAgain": "重试",
  "signInRoute.wayBack.useAnotherModel": "换一个模型",
} satisfies Record<keyof typeof english, string>;
