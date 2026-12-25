/** What a User does next once the app is open again after a stop (#5195): it all has to work. */
import { join } from "node:path";
import { connectToMind } from "../mindClient";
import { editMind, note } from "../minds";
import { untouched } from "./faults";
import { settled, viewOf, wrongIn } from "./view";
import type { World } from "./world";

const NEXT = "Written after the stop.";

/** Ends the call a stop left waiting, writes a Note and adds a file; what didn't work, in words. */
export async function goOn(world: World): Promise<string[]> {
  const { core, places } = world;
  const problems: string[] = [];
  const cutOff = (await core.listMeetings()).filter((each) => each.status === "paused");
  for (const { id } of cutOff) {
    const call = async () => (await core.listMeetings()).find((each) => each.id === id);
    const before = (await call())?.transcript?.lines ?? 0;
    await core.resumeMeeting(id);
    world.talk(12_000);
    await core.stopMeeting(id);
    problems.push(...(await settled(core)));
    const ended = await call();
    const heard = ended?.transcript?.lines ?? 0;
    if (ended?.status !== "stopped") problems.push(`the call is ${ended?.status}`);
    if (heard <= before) {
      problems.push(`the call resumed heard nothing: ${heard} lines, ${ended?.transcript?.state}`);
    }
  }
  const mind = await core.createMind({ title: "After" });
  const client = await connectToMind(core, mind.id);
  editMind(client, (blocks) => [...blocks, note(NEXT)]);
  await client.settled();
  const file = join(places.files, "After.md");
  untouched.writeFileSync(file, `# After\n\n${NEXT}`);
  await core.addDocuments([file], {});
  problems.push(...(await settled(core)));
  const view = await viewOf(world);
  if (!JSON.stringify(view.notes.After ?? null).includes(NEXT)) problems.push("a new Note is lost");
  if (!view.documents.After?.text.includes(NEXT)) problems.push("a new file isn't read");
  return [...problems, ...wrongIn(world)].map((each) => `going on: ${each}`);
}
