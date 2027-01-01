import { join } from "node:path";
import { test } from "@playwright/test";
import { generateMeetingAudio } from "./generateAudio";

test("generate the meeting speech artifact", async () => {
  await generateMeetingAudio(join(process.cwd(), "eval/results/meeting-real-audio"));
});
