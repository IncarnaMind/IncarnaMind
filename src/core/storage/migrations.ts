import { migrations0001To0100 } from "./migrations/list-0001-0100";
import { migrations0101To0200 } from "./migrations/list-0101-0200";
import { migrations0201To0300 } from "./migrations/list-0201-0300";
import type { Migration } from "./migrations/types";

export type { Migration } from "./migrations/types";

export const migrations: readonly Migration[] = [
  ...migrations0001To0100,
  ...migrations0101To0200,
  ...migrations0201To0300,
];
