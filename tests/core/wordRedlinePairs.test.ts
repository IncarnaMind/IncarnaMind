import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { random } from "../helpers/random";
import { decidedCopy, importDrafts, noteOf, shownOf, unmarkedOf } from "../helpers/redlines";
import { randomDrafts } from "../helpers/wordDrafts";

/** The Blocks two drafts have in common, or null where some of them changed places. */
function unmoved(before: readonly string[], after: readonly string[]): string[] | null {
  const kept = before.filter((block) => after.includes(block));
  const stayed = after.filter((block) => before.includes(block));
  return kept.join("\n") === stayed.join("\n") ? kept : null;
}

const SEEDS = Array.from({ length: 300 }, (_, at) => at + 1);
const AT_ONCE = 20;

test.each(SEEDS.filter((seed) => seed % AT_ONCE === 1))(
  "random drafts from seed %i on: accept all is draft 2, reject all is draft 1",
  async (from) => {
    const core = startCore(await createTempDataFolder());
    const wrong: string[] = [];
    for (const seed of SEEDS.slice(from - 1, from - 1 + AT_ONCE)) {
      const { one, two, edits } = randomDrafts(random(seed));
      if (one.equals(two)) continue;
      const drafts = await importDrafts(core, one, two);
      const { mind } = await core.compareWordVersions(drafts.document.id);
      const redline = await noteOf(core, mind.id);
      const [before, after] = [shownOf(drafts.first), shownOf(drafts.second)];
      const accepted = shownOf(decidedCopy(redline, "accept"));
      const rejected = shownOf(decidedCopy(redline, "reject"));
      const kept = unmoved(before, after);
      const which = `seed ${seed} (${edits.join(", ")})`;
      if (accepted.join("\n") !== after.join("\n")) wrong.push(`${which}: accept all`);
      if (rejected.join("\n") !== before.join("\n")) wrong.push(`${which}: reject all`);
      if (kept && unmarkedOf(redline).join("\n") !== kept.join("\n"))
        wrong.push(`${which}: an unchanged Block is marked`);
    }
    core.close();
    expect(wrong).toEqual([]);
  },
  60_000,
);
