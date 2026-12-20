/**
 * Records the README's demo of the built app, once in English and once in Chinese, on the Note's
 * own conversation with the scripted stand-in for the User's own AI (`connectOwnAiStandIn`), and
 * test Documents only. Build the test app first (`npx electron-vite build --mode test`), then:
 *
 *   npm run demo:record
 *
 * `DEMO_LANGUAGE` records one language, `DEMO_OUT` is where the film's files go (docs/images by
 * default), `DEMO_STILLS` where the feature pictures go (docs/images by default), `DEMO_CONTACT`
 * where the contact sheet goes (a temporary folder), `DEMO_SCENES` films only the scenes it
 * lists, and `DEMO_DRY_RUN=1` runs every scene to its end without encoding video or stills.
 * `INCARNAMIND_MODEL_CACHE` is the folder whose `models/` hold the speech and search models when
 * filming (`DEMO_DRY_RUN` unset).
 */
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "@playwright/test";
import { contactSheet } from "./features";
import { encodeGif, encodeMp4 } from "./film";
import { cutOf, runReadmeDemo } from "./readmeRun";
import { SCRIPTS } from "./script";

const repository = resolve(__dirname, "../..");
const NAME = "demo-tour-2026-10-25";
const OUT = process.env.DEMO_OUT ?? join(repository, "docs", "images");
const STILLS = process.env.DEMO_STILLS ?? join(repository, "docs", "images");
const CONTACT = process.env.DEMO_CONTACT ?? join(tmpdir(), "readme-features-contact.png");
const DRY_RUN = process.env.DEMO_DRY_RUN === "1";
const LANGUAGES = process.env.DEMO_LANGUAGE
  ? [process.env.DEMO_LANGUAGE as "en" | "zh-CN"]
  : (["en", "zh-CN"] as const);
const ONLY = process.env.DEMO_SCENES?.split(",");

test.describe.configure({ mode: "serial" });

for (const language of process.env.DEMO_REENCODE ? [] : LANGUAGES) {
  test(`records the README demo in ${language}`, async () => {
    await runReadmeDemo(SCRIPTS[language], {
      recordFilm: !DRY_RUN,
      only: ONLY,
      outDir: OUT,
      stillsDir: STILLS,
      masterPath: process.env.DEMO_MASTER,
    });
  });
}

if (!process.env.DEMO_REENCODE && !DRY_RUN) {
  test("puts every take's feature pictures on one contact sheet", async () => {
    if (ONLY) return;
    await contactSheet(STILLS, LANGUAGES, CONTACT);
    console.log(`contact sheet: ${CONTACT}`);
  });
}

const REENCODE = process.env.DEMO_REENCODE;
if (REENCODE) {
  test("makes the GIF and the MP4 again from a master", async () => {
    const marks = JSON.parse(await readFile(`${REENCODE}.marks.json`, "utf8")) as Record<
      string,
      number
    >;
    const language = LANGUAGES[0];
    const stem = join(OUT, `${NAME}-${language}`);
    await mkdir(OUT, { recursive: true });
    const crf = Number(process.env.DEMO_CRF ?? 20);
    const mp4 = await encodeMp4(REENCODE, `${stem}.mp4`, crf);
    const gif = await encodeGif(REENCODE, `${stem}.gif`, cutOf(marks), {
      fps: 12,
      width: 1100,
      colors: Number(process.env.DEMO_COLORS ?? 128),
    });
    console.log(
      `${stem}.gif ${(gif / 1e6).toFixed(2)} MB, ${stem}.mp4 ${(mp4 / 1e6).toFixed(2)} MB`,
    );
  });
}
