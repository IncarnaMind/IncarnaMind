import { citedPageMigrations } from "./citedPageMigrations";
import { indexMigrations } from "./indexMigrations";
import type { Migration } from "./migrations";
import { noteMigrations } from "./noteMigrations";
import { ownAiMigrations } from "./ownAiMigrations";
import { taskMigrations } from "./taskMigrations";

export const laterMigrations: readonly Migration[] = [
  ...indexMigrations,
  ...ownAiMigrations,
  ...noteMigrations,
  ...taskMigrations,
  ...citedPageMigrations,
];
