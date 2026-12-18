import type { Core, Tag } from "../../src/core";

/** The Tag with this name. */
export async function tagNamed(core: Core, name: string): Promise<Tag> {
  const tag = (await core.listTags()).find((each) => each.name === name);
  if (!tag) throw new Error(`There is no Tag named ${name}.`);
  return tag;
}
