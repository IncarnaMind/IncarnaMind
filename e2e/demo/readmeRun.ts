import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  removeDataFolder,
  useOutputLocation as saveFilesIn,
  setLanguage,
  setWindowSize,
} from "../app";
import { ENGINES } from "../launchEnvironment";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { connectCall, speech } from "./call";
import { assertCaptionsAtScenes } from "./captionGuard";
import { captureFeature, writeFeatures } from "./features";
import {
  encodeGif,
  encodeMp4,
  FILMED,
  Film,
  Hand,
  installOverlay,
  probeDuration,
  renderPills,
} from "./film";
import { paperCheckTruth, SCENES, type Scene, type Take } from "./scenes";
import { SCENE_TABLE } from "./sceneTable";
import type { DemoScript } from "./script";
import { checkTheMind, openMind, snap } from "./steps";
import { FEATURE_SCREEN_PIXELS, type Feature } from "./stills";
import { buildWorkspace, seedModels, spent, writeDraft } from "./workspace";

const repository = resolve(__dirname, "../..");
const NAME = "demo-tour-2026-10-25";
/** The GIF is the README's fallback and must stay under 10 MB: try the sharpest, then lighter. */
const GIF_QUALITIES = [
  { fps: 12, width: 1100, colors: 128 },
  { fps: 10, width: 1000, colors: 96 },
  { fps: 8, width: 960, colors: 64 },
  { fps: 8, width: 900, colors: 48 },
];
/** Where the pointer waits at the start of a scene: over nothing, so no card opens under it. */
const PARK = { x: 640, y: 600 };

export interface ReadmeDemoOptions {
  /** Keep screencast frames, feature stills, MP4, and GIF; false runs every scene to its end without producing film files. */
  recordFilm?: boolean;
  /** Only run the named scenes when set. */
  only?: readonly string[];
  outDir?: string;
  stillsDir?: string;
  masterPath?: string;
}

/** Runs the README demo scenes in order on the Note's own conversation with the User's own AI stand-in. */
export async function runReadmeDemo(
  script: DemoScript,
  options: ReadmeDemoOptions = {},
): Promise<string[]> {
  const recordFilm = options.recordFilm ?? false;
  const only = options.only;
  const outDir = options.outDir ?? join(repository, "docs", "images");
  const stillsDir = options.stillsDir ?? join(repository, "docs", "images");
  const dataDir = await createDataFolder();
  const home = await createDataFolder();
  const sources = await createDataFolder();
  const files = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const output = join(files, script.outputFolder);
  await mkdir(output, { recursive: true });
  if (recordFilm) {
    await mkdir(outDir, { recursive: true });
    await seedModels(dataDir);
  }
  const myLines = script.call.lines.filter((line) => line.side === "me").map((line) => line.text);
  const theirLines = script.call.lines
    .filter((line) => line.side === "them")
    .map((line) => line.text);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    ...(recordFilm
      ? { real: ENGINES, sandboxed: true }
      : { transcriber: { lines: myLines, theirLines } }),
  });
  let film: Film | undefined;
  let finished = false;
  const completed: string[] = [];
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, FILMED.width, FILMED.height);
    await window.emulateMedia({ colorScheme: "light" });
    if (recordFilm) {
      expect(await window.evaluate(() => devicePixelRatio)).toBe(FEATURE_SCREEN_PIXELS);
    }
    await app.evaluate(({ session }) => session.defaultSession.setSpellCheckerEnabled(false));
    if (script.language !== "en") await setLanguage(window, script.language);
    await connectOwnAiStandIn(window);
    await saveFilesIn(window, output);
    const workspace = await buildWorkspace(window, script, sources, app);

    // Seed the draft: its title, a cited covenant paragraph written by the Note's own AI, then the User's own text.
    await openMind(window, script.paper.title);
    await window.getByTestId("mind-editor").click();
    const zh = script.language === "zh-CN";
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      join: "inline",
      entries: [
        {
          docId: workspace.facilitiesId,
          quoteMatch: zh ? "3.5" : "3.5:1",
          text: zh
            ? "优先级贷款协议规定，合并净债务与 EBITDA 之比不得超过 3.5 倍 {{H}}。"
            : "The senior facilities agreement sets a maximum leverage ratio of 3.5:1 {{H}}. ",
        },
        {
          docId: workspace.q3Id,
          quoteMatch: zh ? "3.1" : "3.1 times",
          text: zh
            ? "第三季度末，Northwind 的净债务与 EBITDA 之比为 3.1 倍 {{H}}。"
            : "At the end of Q3, Northwind’s net debt to EBITDA was 3.1 times {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, script.seedQuestion);
    await expect(window.getByTestId("mind-editor").getByTestId("citation").nth(1)).toBeVisible();
    await writeDraft(window, script, workspace.paperId);
    const covered = script.paper.blocks[5]?.text ?? "";
    await expect(window.getByTestId("mind-editor")).toContainText(covered.slice(0, 30));

    const samples: number[][] = [];
    if (recordFilm) {
      const voices = join(files, "voices");
      for (const [index, line] of script.call.lines.entries()) {
        samples.push(
          await speech(
            voices,
            `${line.side}-${index}`,
            line.side === "them" ? script.call.voices.them : script.call.voices.me,
            line.text,
          ),
        );
      }
      await connectCall(app);
    }

    // The film opens on the paper as the first check left it: the film shows the payoff first.
    await writeOwnAiCheckConfig(scenarioDir, { truth: paperCheckTruth(script) });
    await checkTheMind(window, script);
    await expect(
      window.locator('[data-testid="claim-mark"][data-check="contradicted"]'),
    ).toHaveCount(1);

    await installOverlay(window);
    if (recordFilm) {
      const pills = await renderPills(Object.values(script.captions), join(files, "pills"));
      film = await Film.start(window, join(files, "frames"), pills);
    } else {
      film = Film.dryRun();
    }
    const hand = new Hand(window, film);
    const pictures = new Map<Feature, Buffer>();
    const take: Take = {
      window,
      hand,
      film,
      script,
      app,
      output,
      workspace,
      scenarioDir,
      call: { samples, voices: script.call.voices },
      async still(name, targets) {
        if (!SCENE_TABLE.some((row) => row.still === name)) {
          throw new Error(`The scene table has no picture “${name}”.`);
        }
        if (!recordFilm) {
          const list = Array.isArray(targets) ? targets : [targets];
          for (const target of list) await expect(target.first()).toBeVisible();
          pictures.set(name, Buffer.alloc(0));
          return;
        }
        await snap(window, `still-${name}`);
        pictures.set(name, await captureFeature(window, targets));
      },
    };
    await hand.place(PARK.x, PARK.y);
    await hand.begin();

    for (const scene of SCENES) {
      if (only && !only.includes(scene.name)) continue;
      const before = film.kept;
      film.mark(scene.name);
      film.picturesOnly(!scene.film);
      film.caption(scene.caption ? script.captions[scene.caption] : null);
      await runScene(scene, take);
      if (scene.still && !pictures.has(scene.still)) {
        throw new Error(`“${scene.name}” filmed without its ${scene.still} picture.`);
      }
      completed.push(scene.name);
      if (recordFilm) {
        console.log(`${script.language}: ${scene.name} ${(film.kept - before).toFixed(1)} s`);
      }
    }
    film.mark("end");
    film.picturesOnly(false);
    await film.stop();

    if (recordFilm) {
      if (!only) {
        await writeFeatures(pictures, join(files, "features"), stillsDir, script.language);
        console.log(
          `${script.language}: ${pictures.size} stills in ${join(stillsDir, "features", script.language)}`,
        );
      }

      const marks = film.markTimes();
      if (!only) {
        const expected = SCENES.flatMap((scene) => {
          if (!scene.film || !scene.caption) return [];
          return [
            {
              scene: scene.name,
              at: marks[scene.name] ?? 0,
              text: script.captions[scene.caption],
            },
          ];
        });
        assertCaptionsAtScenes(film.captionTimes(), marks, SCENES, expected, film.kept);
      }
      const master = options.masterPath ?? join(files, "master.mp4");
      await film.master(master);
      await writeFile(`${master}.marks.json`, JSON.stringify(marks, null, 2));
      const stem = join(outDir, `${NAME}-${script.language}`);
      const mp4 = await encodeMp4(master, `${stem}.mp4`);
      let gif = 0;
      let quality = { fps: 12, width: 1100, colors: 128 };
      for (const each of GIF_QUALITIES) {
        quality = each;
        gif = await encodeGif(master, `${stem}.gif`, cutOf(marks), each);
        if (gif <= 10_000_000) break;
      }
      if (gif > 10_000_000) {
        throw new Error(
          `The GIF is ${(gif / 1e6).toFixed(1)} MB, over the README's 10 MB fallback.`,
        );
      }
      const length = await probeDuration(`${stem}.mp4`);
      if (Math.abs(length - film.kept) > 1) {
        throw new Error(
          `The film file is ${length.toFixed(1)} s, not the ${film.kept.toFixed(1)} s its scenes made.`,
        );
      }
      console.log(
        `${script.language}: ${stem}.gif ${(gif / 1e6).toFixed(2)} MB (${quality.fps} fps, ${quality.width} px, ${quality.colors} colours), ${stem}.mp4 ${(mp4 / 1e6).toFixed(2)} MB, ${length.toFixed(1)} s on disk (scenes ${film.kept.toFixed(1)} s), spent $${(await spent(window)).toFixed(3)}`,
      );
    }
    finished = true;
    return completed;
  } finally {
    if (recordFilm && film && !finished) {
      await film.stop().catch(() => undefined);
      const unfinished = join(files, "master.mp4");
      await film.master(unfinished).catch(() => undefined);
      await encodeMp4(
        unfinished,
        join(outDir, `${NAME}-${script.language}-unfinished.mp4`),
        28,
      ).catch(() => undefined);
    }
    await app.close().catch(() => undefined);
    for (const folder of [dataDir, home, sources, files, scenarioDir]) {
      await removeDataFolder(folder);
    }
  }
}

async function runScene(scene: Scene, take: Take): Promise<void> {
  await scene.run(take);
  await take.hand.zoomOutIfIn();
}

/** The README's GIF is the whole film, from its first frame to its end card. */
export function cutOf(marks: Record<string, number>): [number, number][] {
  const end = marks.end;
  if (end === undefined || end <= 0) throw new Error("The recording has no end mark.");
  return [[marks.hook ?? 0, end]];
}
