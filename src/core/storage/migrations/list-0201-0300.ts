import { migration as m0201 } from "./0201-keep-own-ai-question-our-tool";
import { migration as m0202 } from "./0202-word-package-copy-lineage";
import { migration as m0203 } from "./0203-second-embedding-slot";
import type { Migration } from "./types";

export const migrations0201To0300: readonly Migration[] = [m0201, m0202, m0203];
