import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { createFakeCalendars, type FakeCalendarTokens } from "../../tests/helpers/fakeCalendars";
import { createDataFolder, removeDataFolder } from "../app";
import { copyTree } from "../upgrade/restore";
import {
  calendarsOf,
  FREEZE_LIMIT_MS,
  formatTimingComparison,
  type Language,
  languageOf,
  makeLibrary,
  type Places,
  SHORTEN_FOR_MS,
  STEP_LIMIT_MS,
  type Step,
  shorten,
  summarizeTimings,
  Walk,
} from "./walkEngine";
import { type LargeLibraryCounts, makeLargeLibrary } from "./walkLargeLibrary";

/*
 * A seeded random User (#5175): presses, types and quits its way through the whole app and looks
 * for what is wrong after each step, whatever was pressed. A seed always walks on the same system
 * and in the same language (`.github/workflows/stress.yml`), and a fault says how to walk it again:
 *
 *   gh workflow run stress.yml --ref <branch> -f suite=walk -f seed=17 -f steps=300
 *   gh workflow run stress.yml --ref <branch> -f suite=walk -f size=large -f os=linux -f seed=1 -f steps=200
 */

const SEEDS = (process.env.WALK_SEEDS || "1").split(",").map(Number);
const STEPS = Number(process.env.WALK_STEPS || 300);
const SIZE = process.env.WALK_SIZE === "large" ? "large" : "small";
const KEYBOARD_ONLY = process.env.WALK_KEYBOARD === "1";

interface CachedProfile {
  root: string;
  snapshot: string;
  linked: string;
  dirs: Omit<Places, "calendars">;
  counts: LargeLibraryCounts | null;
  tokens: FakeCalendarTokens | null;
}

const cacheBaseDir = (size: "large" | "small", language: Language) =>
  join(
    tmpdir(),
    "incarnamind-walk-profiles",
    `${process.env.GITHUB_RUN_ID || "local"}-${size}-${language}`,
  );

async function ensureProfile(size: "large" | "small", language: Language): Promise<CachedProfile> {
  const base = cacheBaseDir(size, language);
  await mkdir(base, { recursive: true });
  const root = await realpath(base);
  const work = join(root, "work");
  const snapshot = join(root, "snapshot");
  const linked = join(work, "linked");
  const dirs: Omit<Places, "calendars"> = {
    data: join(work, "data"),
    sources: join(work, "sources"),
    home: join(work, "home"),
    bin: join(work, "bin"),
    script: join(work, "script"),
    out: join(work, "out"),
  };
  const readyFile = join(root, "ready.json");
  if (existsSync(readyFile)) {
    const saved = JSON.parse(readFileSync(readyFile, "utf8")) as {
      counts: LargeLibraryCounts | null;
      tokens?: FakeCalendarTokens | null;
    };
    return { root, snapshot, linked, dirs, counts: saved.counts, tokens: saved.tokens ?? null };
  }

  for (const dir of [...Object.values(dirs), linked, snapshot]) {
    await mkdir(dir, { recursive: true });
  }
  const fake = await createFakeCalendars(calendarsOf());
  let counts: LargeLibraryCounts | null = null;
  let tokens: FakeCalendarTokens | null = null;
  try {
    const places: Places = { ...dirs, calendars: fake.origin };
    if (size === "large") {
      counts = await makeLargeLibrary(places, linked, language);
    } else {
      await makeLibrary(places, language);
    }
    tokens = fake.exportTokens();
  } finally {
    await fake.close();
  }
  const keep = ["data", "sources", "home", "out", ...(size === "large" ? ["linked"] : [])] as const;
  for (const name of keep) {
    await rm(join(snapshot, name), { recursive: true, force: true });
    await copyTree(join(work, name), join(snapshot, name));
  }
  writeFileSync(readyFile, JSON.stringify({ counts, tokens }, null, 1));
  if (counts) {
    console.log(
      `  built large ${language} profile once in ${(counts.buildMs / 1000).toFixed(1)}s: ${counts.documents} Docs (${counts.linkedDocuments} linked, ${counts.keepInsideDocuments} kept-inside), ${counts.notes} Notes, ${counts.folders} Folders (${counts.keepInsideFolders} kept-inside), ${counts.tags} Tags (${counts.documentTagLinks} links), ${counts.citations} Citations, ${counts.checkMarks} checks, ${counts.longNoteSentences} sentences, ${counts.largeTableRows} table rows, ${counts.transcriptCues} transcript cues, ${counts.conversationTurns} turns`,
    );
  }
  return { root, snapshot, linked, dirs, counts, tokens };
}

async function restoreProfile(profile: CachedProfile, withLinked: boolean): Promise<void> {
  const names = ["data", "sources", "home", "out", ...(withLinked ? ["linked"] : [])] as const;
  const work = join(profile.root, "work");
  for (const name of names) {
    await rm(join(work, name), { recursive: true, force: true });
    await copyTree(join(profile.snapshot, name), join(work, name));
  }
  await rm(profile.dirs.script, { recursive: true, force: true });
  await mkdir(profile.dirs.script, { recursive: true });
  await mkdir(profile.dirs.bin, { recursive: true });
}

for (const seed of SEEDS) {
  const language = languageOf(seed);
  test(`walk ${seed} (${language}, ${SIZE}, ${STEPS} steps)`, async () => {
    if (SIZE === "large") {
      test.setTimeout(35 * 60_000 + STEPS * 6_000);
      const results = join(__dirname, "../../test-results/walk");
      mkdirSync(results, { recursive: true });

      const largeProfile = await ensureProfile("large", language);
      const smallProfile = await ensureProfile("small", language);
      const fake = await createFakeCalendars(calendarsOf());
      if (largeProfile.tokens) fake.importTokens(largeProfile.tokens);
      if (smallProfile.tokens) fake.importTokens(smallProfile.tokens);
      try {
        const largePlaces: Places = { ...largeProfile.dirs, calendars: fake.origin };
        const smallPlaces: Places = { ...smallProfile.dirs, calendars: fake.origin };

        await restoreProfile(largeProfile, true);
        const largeWalk = new Walk(largePlaces, language, `seed-${seed}-large`, results, {
          largeWeights: true,
        });
        await largeWalk.random(seed, STEPS);

        await restoreProfile(smallProfile, false);
        const smallWalk = new Walk(smallPlaces, language, `seed-${seed}-small`, null, {
          largeWeights: true,
        });
        await smallWalk.random(seed, STEPS);

        const largeSummary = summarizeTimings(largeWalk.timings);
        const smallSummary = summarizeTimings(smallWalk.timings);
        const slowSteps = largeWalk.timings
          .filter((item) => item.slow)
          .sort(
            (a, b) =>
              Math.max(b.freezeMs, b.ipcMs, b.answerMs) - Math.max(a.freezeMs, a.ipcMs, a.answerMs),
          );
        const smallSlowSteps = smallWalk.timings
          .filter((item) => item.slow)
          .sort(
            (a, b) =>
              Math.max(b.freezeMs, b.ipcMs, b.answerMs) - Math.max(a.freezeMs, a.ipcMs, a.answerMs),
          );

        const table = formatTimingComparison(largeSummary, smallSummary);
        console.log(
          `\n=== Seed ${seed} (${language}, ${STEPS} steps) large vs small ===\n${table}`,
        );
        if (slowSteps.length > 0) {
          console.log(
            `Slow/freeze steps on large (${slowSteps.length}):\n${slowSteps
              .slice(0, 15)
              .map(
                (s) =>
                  `  step ${s.step} (${s.kind}): answer=${s.answerMs}ms ipc=${s.ipcMs}ms freeze=${s.freezeMs}ms — ${s.detail}`,
              )
              .join("\n")}`,
          );
        }

        const until = Date.now() + SHORTEN_FOR_MS;
        let tries = 0;
        const replay = async (steps: readonly Step[], key: string) => {
          tries += 1;
          await restoreProfile(largeProfile, true);
          const again = new Walk(largePlaces, language, `try-${tries}`, null, {
            largeWeights: true,
          });
          return (await again.again(steps, key).catch(() => null)) !== null;
        };
        for (const [key, fault] of largeWalk.faults) {
          if (Date.now() < until)
            fault.shortest = await shorten(largeWalk, key, fault, replay, until);
        }

        const faults = [...largeWalk.faults].map(([key, fault]) => ({ key, ...fault }));
        const smallFaults = [...smallWalk.faults].map(([key, fault]) => ({ key, ...fault }));
        const { platform } = process;
        writeFileSync(
          join(results, `seed-${seed}.json`),
          JSON.stringify(
            {
              seed,
              size: "large",
              platform,
              language,
              steps: STEPS,
              largeCounts: largeProfile.counts,
              faults,
              smallFaults,
              largeSummary,
              smallSummary,
              slowSteps,
              smallSlowSteps,
              timings: largeWalk.timings,
              smallTimings: smallWalk.timings,
              pressed: Object.fromEntries(largeWalk.pressed),
              walked: largeWalk.said,
            },
            null,
            1,
          ),
        );

        const problems: string[] = [];
        for (const each of faults) {
          problems.push(
            [
              `Seed ${seed} (large), step ${each.step}: ${each.key}`,
              `  ${each.text}`,
              `  Picture: ${basename(each.picture)}`,
              each.shortest?.length
                ? `  The shortest way to it:\n    ${each.shortest.join("\n    ")}`
                : `  Its last steps:\n    ${each.said.join("\n    ")}`,
            ].join("\n"),
          );
        }
        for (const s of slowSteps) {
          problems.push(
            `Seed ${seed} (large), step ${s.step} slow/freeze (limit ${STEP_LIMIT_MS}ms step / ${FREEZE_LIMIT_MS}ms unresponsive): answer=${s.answerMs}ms ipc=${s.ipcMs}ms freeze=${s.freezeMs}ms — ${s.detail}`,
          );
        }
        expect(problems.length, `\n${table}\n\n${problems.join("\n\n")}\n`).toBe(0);
      } finally {
        await fake.close();
      }
      return;
    }

    test.setTimeout(20 * 60_000 + STEPS * 5_000);
    const [data, sources, home, bin, script, out, kept] = await Promise.all(
      Array.from({ length: 7 }, async () => realpath(await createDataFolder())),
    );
    if (!data || !sources || !home || !bin || !script || !out || !kept)
      throw new Error("No folder.");
    const fake = await createFakeCalendars(calendarsOf());
    const places: Places = { data, sources, home, bin, script, out, calendars: fake.origin };
    const results = join(__dirname, "../../test-results/walk");
    mkdirSync(results, { recursive: true });
    try {
      await makeLibrary(places, language);
      const pristine = ["data", "sources", "home", "out"] as const;
      for (const each of pristine) cpSync(places[each], join(kept, each), { recursive: true });
      const walk = new Walk(places, language, `seed-${seed}`, results, {
        ...(KEYBOARD_ONLY && { keyboardOnly: true }),
      });
      await walk.random(seed, STEPS);

      const until = Date.now() + SHORTEN_FOR_MS;
      let tries = 0;
      const replay = async (steps: readonly Step[], key: string) => {
        tries += 1;
        // Back where they were: the Library keeps the whole path of where exports go.
        for (const each of pristine) {
          await removeDataFolder(places[each]).catch(() => undefined);
          cpSync(join(kept, each), places[each], { recursive: true });
        }
        const again = new Walk(places, language, `try-${tries}`, null, {
          ...(KEYBOARD_ONLY && { keyboardOnly: true }),
        });
        return (await again.again(steps, key).catch(() => null)) !== null;
      };
      for (const [key, fault] of walk.faults)
        if (Date.now() < until) fault.shortest = await shorten(walk, key, fault, replay, until);

      const faults = [...walk.faults].map(([key, fault]) => ({ key, ...fault }));
      const { platform } = process;
      writeFileSync(
        join(results, `seed-${seed}.json`),
        JSON.stringify({
          seed,
          size: "small",
          platform,
          language,
          steps: STEPS,
          faults,
          summary: summarizeTimings(walk.timings),
          timings: walk.timings,
          pressed: Object.fromEntries(walk.pressed),
          walked: walk.said,
        }),
      );
      const told = faults.map((each) =>
        [
          `Seed ${seed}, step ${each.step}: ${each.key}`,
          `  ${each.text}`,
          `  Picture: ${basename(each.picture)}`,
          each.shortest?.length
            ? `  The shortest way to it:\n    ${each.shortest.join("\n    ")}`
            : `  Its last steps:\n    ${each.said.join("\n    ")}`,
        ].join("\n"),
      );
      expect(faults.length, `\n${told.join("\n\n")}\n`).toBe(0);
    } finally {
      await fake.close();
      const atTheEnd: string[] = [];
      for (const each of [data, sources, home, bin, script, out, kept])
        await removeDataFolder(each).catch((error) => atTheEnd.push(String(error)));
      expect.soft(atTheEnd, "errors nobody caught, or a folder that stayed").toEqual([]);
    }
  });
}
