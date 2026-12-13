import type { messages as english } from "../../en/claim/courtDecision";

export const messages = {
  "claim.courtDecision.body":
    "IncarnaMind 无法核对该判决是否存在、是否这样说。依赖前请在你的法律数据库中查证。",
  "claim.courtDecision.held":
    "已在你保存的判决书中找到引文（{document}，{location}）。未核对是否已被推翻或修改。依赖前请在你的法律数据库中查证。",
  "claim.courtDecision.title": "本句引用了法院判决。",
} satisfies Record<keyof typeof english, string>;
