/**
 * Records one take of the README film's credit-memo part (#1812):
 * (a) side by side: Claude Code writes the Northwind Retail credit memo with its leverage chart
 *     into the app, streaming real `claude -p` output (or MCP rehearsal calls when DEMO_REHEARSE=1);
 * (b) app alone: press Check in the Note, inspect the flagged sentence, open its source Document
 *     at the highlighted place, return to the Note, and have Claude Code correct it;
 * (c) save the memo as a Word file and show where it landed.
 *
 * Build the test app first (`npx electron-vite build --mode test`), then:
 *
 *   DEMO_OUT=<folder>/agent DEMO_LANGUAGE=en DEMO_REHEARSE=0 npx playwright test \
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
