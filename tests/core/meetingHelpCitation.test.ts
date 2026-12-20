import { expect, test } from "vitest";
import { meetingHelpInstructions } from "../../src/core/answers/meetingHelp";
import { helpReply } from "../../src/main/fakeChat/meetingHelp";
import type { Prompt } from "../../src/main/fakeChat/prompt";

const WORDS = "How much is the Enterprise plan per seat, and does it include single sign-on?";
const HELP = meetingHelpInstructions("want", {
  found: false,
  language: "en",
  callLanguage: "English",
});
const prompt = (passage: string): Prompt => [
  {
    role: "user",
    content: [
      {
        type: "text",
        text: `<live-transcript>\n${passage}\n</live-transcript>\n\nWhat do they want?\n\n<help>\n${HELP}\n</help>`,
      },
    ],
  },
];

test.each([
  { time: "0:04 Them", words: WORDS },
  { time: "0:04 对方", words: "Enterprise 每个席位多少钱，包含单点登录吗？" },
  { time: "1:02:04 Dana", words: WORDS },
])("Call help's smoke record cites its selected cue at $time", ({ time, words }) => {
  const reply = helpReply(
    prompt(
      `<passage id="P1" document="Call" location="0:00">\n[0:00 Me] Yes.\n[${time}] ${words}\n</passage>`,
    ),
    ["cite"],
  );
  expect(reply).toMatchObject({
    tool: "cite",
    input: { citations: [{ marker: 1, passage: "P1", location: time, quote: words }] },
  });
});

