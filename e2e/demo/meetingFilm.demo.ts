/**
 * Records one take of the README film's meeting part (#1812): a call recorded and transcribed on
 * this computer, its cited notes written by the User's own AI through the Note's own conversation,
 * and one citation opened to show the transcript words it rests on. Test Documents and synthetic
 * speech only. Build the test app first (`npx electron-vite build --mode test`), then:
 *
 *   DEMO_OUT=<folder>/meeting DEMO_LANGUAGE=en DEMO_REHEARSE=0 npx playwright test \
 *     -c e2e/demo/playwright.demo.config.ts meetingFilm
 */
import { test } from "@playwright/test";
import { runMeetingFilm } from "./meetingFilmRun";

const language = (process.env.DEMO_LANGUAGE ?? "en") as "en" | "zh-CN";
const OUT = process.env.DEMO_OUT ?? "";
const WRITER = process.env.DEMO_WRITER ?? "claude-haiku-5-5";
const REHEARSAL =
  process.env.DEMO_REHEARSE === "1"
    ? true
    : process.env.DEMO_REHEARSE === "0"
      ? false
      : !process.env.ANTHROPIC_API_KEY;

test.describe.configure({ mode: "serial" });

test(`records a take of the film's meeting part in ${language}`, async () => {
  test.setTimeout(60 * 60_000);
  await runMeetingFilm({
    language,
    outDir: OUT,
    writer: WRITER,
    rehearse: REHEARSAL,
    recordFilm: Boolean(OUT),
  });
});
