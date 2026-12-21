import { migration as m0201 } from "./0201-keep-own-ai-question-our-tool";
import { migration as m0202 } from "./0202-obsidian-vault-notes";
import type { Migration } from "./types";

export const migrations0201To0300: readonly Migration[] = [m0201, m0202];
