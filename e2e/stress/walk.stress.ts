import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { createFakeCalendars } from "../../tests/helpers/fakeCalendars";
import { createDataFolder, removeDataFolder } from "../app";
import {
  calendarsOf,
  languageOf,
  makeLibrary,
  type Places,
  SHORTEN_FOR_MS,
  type Step,
  shorten,
  Walk,
} from "./walkEngine";

/*
 * A seeded random User (#5175): presses, types and quits its way through the whole app and looks
 * for what is wrong after each step, whatever was pressed. A seed always walks on the same system
 * and in the same language (`.github/workflows/stress.yml`), and a fault says how to walk it again:
 *
 *   gh workflow run stress.yml --ref <branch> -f suite=walk -f seed=17 -f steps=300
 */

const SEEDS = (process.env.WALK_SEEDS || "1").split(",").map(Number);
const STEPS = Number(process.env.WALK_STEPS || 300);

for (const seed of SEEDS) {
  const language = languageOf(seed);
  test(`walk ${seed} (${language}, ${STEPS} steps)`, async () => {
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
      const walk = new Walk(places, language, `seed-${seed}`, results);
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
        const again = new Walk(places, language, `try-${tries}`, null);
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
          platform,
          language,
          steps: STEPS,
          faults,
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
