/**
 * Records one take of the README film of an agent writing into IncarnaMind (#1812): the built
 * app's window, frame by frame at twice the pixel density, and beside it on the same clock what
 * Claude Code did. No AI model is set up in the app, as a User with only their own agent has it:
 * Claude Code writes a credit memo on Northwind Retail from the User's files and checks it
 * sentence by sentence against the Documents. The User opens the note and asks Claude Code to
 * fix a marked sentence from the mark's card through the Note's own conversation. Test Documents
 * only. Build the test app first (`npx electron-vite build --mode test`), then:
 *
 *   DEMO_OUT=<folder> DEMO_LANGUAGE=en DEMO_REHEARSE=1 npx playwright test \
 *     -c e2e/demo/playwright.demo.config.ts agentFilm
 */
import { test } from "@playwright/test";
import { runAgentFilm } from "./agentFilmRun";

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

test(`records a take of the agent film in ${language}`, async () => {
  test.setTimeout(60 * 60_000);
  await runAgentFilm({
    language,
    outDir: OUT,
    writer: WRITER,
    rehearse: REHEARSAL,
    recordFilm: Boolean(OUT),
  });
});
