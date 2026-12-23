import type { messages as english } from "../../en/claim/noPassage";

export const messages = {
  "claim.noPassage": "未在“{scope}”中找到相关段落",
  "claim.noPassage.more": "未在“{scope}”等 {total} 项中找到相关段落",
  "claim.noPassage.transcript": "未在转写稿或“{scope}”中找到相关段落",
  "claim.noPassage.transcript.more": "未在转写稿或“{scope}”等 {total} 项中找到相关段落",
} satisfies Record<keyof typeof english, string>;
